"""
yt-dlp subprocess wrapper — search and download.
All blocking operations are run via asyncio.to_thread.
"""
import asyncio
import json
import logging
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

logger = logging.getLogger("services.music.ytdlp")

_RETRYABLE_RE = re.compile(
    r"timed out|timeout|temporar|connection|network|TLS|SSL|"
    r"429|rate.?limit|Too Many Requests|503|502|504|"
    r"EOF|reset by peer|unable to download|HTTP Error",
    re.IGNORECASE,
)

from app.config import get_settings
from app.services.music.track_identity import clean_youtube_title

_SEARCH_CACHE: dict[str, tuple[float, list[dict]]] = {}
_SEARCH_CACHE_TTL = 45.0


def _ytdlp() -> str:
    return get_settings().musicreq_ytdlp


def _search_sync(query: str, limit: int = 10) -> list[dict[str, Any]]:
    # Reject empty, flag-injecting, or excessively long queries
    if not query or query.strip().startswith("-") or len(query) > 500 or "\x00" in query:
        return []

    now = time.time()
    cached = _SEARCH_CACHE.get(query)
    if cached:
        ts, results = cached
        if now - ts <= _SEARCH_CACHE_TTL:
            return results[:limit]

    cmd = [
        _ytdlp(),
        "--dump-single-json",
        "--flat-playlist",
        "--no-playlist",
        f"ytsearch{limit}:{query} audio",
    ]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=25, check=False)
    except subprocess.TimeoutExpired:
        return []

    if p.returncode != 0 or not (p.stdout or "").strip():
        return []

    try:
        data = json.loads(p.stdout)
    except Exception:
        return []

    results: list[dict[str, Any]] = []
    for e in (data.get("entries") or []):
        if not isinstance(e, dict):
            continue
        vid = e.get("id") or ""
        if not vid:
            continue
        raw_title = (e.get("title") or "").strip()
        results.append({
            "title": raw_title,
            "clean_title": clean_youtube_title(raw_title),
            "uploader": e.get("uploader") or e.get("channel") or "",
            "duration": e.get("duration"),
            "url": f"https://www.youtube.com/watch?v={vid}",
            "thumbnail": f"https://i.ytimg.com/vi/{vid}/mqdefault.jpg",
        })

    _SEARCH_CACHE[query] = (now, results)
    return results[:limit]


def _resolve_url_sync(url: str) -> dict[str, Any]:
    cmd = [_ytdlp(), "--dump-single-json", "--no-playlist", url]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=25, check=False)
    except subprocess.TimeoutExpired:
        return {}

    if p.returncode != 0 or not (p.stdout or "").strip():
        return {}

    try:
        data = json.loads(p.stdout)
    except Exception:
        return {}

    raw_title = (data.get("title") or "").strip()
    return {
        "title": raw_title,
        "clean_title": clean_youtube_title(raw_title),
        "uploader": (data.get("uploader") or data.get("channel") or "").strip(),
        "url": url,
    }


# Running yt-dlp downloads by key (the music request id), so Downloads can
# pause or cancel the one that is going right now.
_RUNNING: dict[str, subprocess.Popen] = {}
_STOPPED: set[str] = set()
_RUNNING_LOCK = threading.Lock()
_PROGRESS_RE = re.compile(r"\[download\]\s+(\d{1,3}(?:\.\d+)?)%")


def stop_download(key: str) -> bool:
    """Kill the yt-dlp process for `key`. Returns True if one was running."""
    with _RUNNING_LOCK:
        _STOPPED.add(key)
        proc = _RUNNING.get(key)
    if not proc:
        return False
    try:
        proc.kill()
    except Exception:
        pass
    return True


def _run_with_progress(cmd: list[str], key: str, on_progress: Optional[Callable[[float], None]], timeout: float) -> tuple[int, str]:
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    if key:
        with _RUNNING_LOCK:
            _RUNNING[key] = proc
            if key in _STOPPED:
                proc.kill()
    timed_out = threading.Event()

    def _expire() -> None:
        timed_out.set()
        try:
            proc.kill()
        except Exception:
            pass

    watchdog = threading.Timer(timeout, _expire)
    watchdog.daemon = True
    watchdog.start()
    tail: list[str] = []
    last_pct = -1.0
    last_report = 0.0
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip()
            if line:
                tail.append(line)
                del tail[:-20]
            m = _PROGRESS_RE.search(line)
            if m and on_progress:
                pct = min(100.0, float(m.group(1)))
                now = time.time()
                # Write at most once a second, plus the final 100%.
                if pct >= 100 or (pct - last_pct >= 1 and now - last_report >= 1):
                    last_pct, last_report = pct, now
                    try:
                        on_progress(pct)
                    except Exception:
                        pass
        proc.wait(timeout=30)
    finally:
        watchdog.cancel()
        if key:
            with _RUNNING_LOCK:
                if _RUNNING.get(key) is proc:
                    _RUNNING.pop(key, None)
    if timed_out.is_set():
        raise subprocess.TimeoutExpired(cmd, timeout)
    return proc.returncode, "\n".join(tail)


def _download_sync(url: str, output_dir: Path, filename_template: str = "%(title)s.%(ext)s",
                   key: str = "", on_progress: Optional[Callable[[float], None]] = None) -> tuple[bool, str]:
    """
    Download audio from URL to output_dir using yt-dlp.
    Retries up to 3 times with exponential backoff on transient errors.
    Returns (success, error_message). `key` lets stop_download() kill it;
    `on_progress(percent)` is called as the download moves.
    """
    output_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        _ytdlp(),
        "-x",
        "--audio-format", "mp3",
        "--audio-quality", "0",
        "--embed-thumbnail",
        "--add-metadata",
        "--no-playlist",
        "--newline",
        "-o", str(output_dir / filename_template),
        url,
    ]
    max_attempts = 3
    backoff_base = 2  # seconds
    if key:
        with _RUNNING_LOCK:
            _STOPPED.discard(key)

    try:
        for attempt in range(1, max_attempts + 1):
            try:
                code, out = _run_with_progress(cmd, key, on_progress, 300)
            except subprocess.TimeoutExpired:
                if attempt < max_attempts:
                    time.sleep(backoff_base * (2 ** (attempt - 1)))
                    continue
                return False, "Download timed out"

            if key and key in _STOPPED:
                return False, "Stopped"
            if code == 0:
                return True, ""

            lines = (out or "").splitlines()
            errors = [ln for ln in lines if "ERROR" in ln] or [ln for ln in lines if not ln.startswith("[download]")]
            err = "\n".join(errors).strip()[-300:]
            if attempt < max_attempts and _RETRYABLE_RE.search(err):
                time.sleep(backoff_base * (2 ** (attempt - 1)))
                continue

            return False, err or "yt-dlp exited with non-zero status"

        return False, "Download failed after retries"
    finally:
        if key:
            with _RUNNING_LOCK:
                _STOPPED.discard(key)


async def search(query: str, limit: int = 10) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_search_sync, query, limit)


async def resolve_url(url: str) -> dict[str, Any]:
    return await asyncio.to_thread(_resolve_url_sync, url)


def _audio_url_sync(url: str) -> dict[str, Any]:
    """Resolve a direct, browser-playable audio stream URL for previewing.
    Uses -g (get-url) which prints the resolved media URL directly — more
    reliable than parsing -j output, whose top-level `url` is version
    dependent. Prefers m4a/AAC (Safari-compatible), falls back to any audio."""
    # Force itag 140 (m4a/AAC) first: it carries a proper moov-atom duration
    # so the browser reports the correct length. Falling back to webm/opus
    # streams (no reliable duration header) makes <audio> show ~2x the real
    # time. m4a variants only, never webm, for the preview.
    cmd = [
        _ytdlp(),
        "-f", "140/bestaudio[ext=m4a]/bestaudio[acodec^=mp4a]",
        "-g", "--no-playlist", url,
    ]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=25, check=False)
    except subprocess.TimeoutExpired:
        logger.warning("preview resolve timed out url=%s", url)
        return {}
    if p.returncode != 0:
        logger.warning("preview resolve failed url=%s rc=%s err=%s",
                       url, p.returncode, (p.stderr or "").strip()[-200:])
        return {}
    audio_url = ""
    for line in (p.stdout or "").splitlines():
        line = line.strip()
        if line.startswith("http"):
            audio_url = line
            break
    if not audio_url:
        logger.warning("preview resolve produced no URL url=%s out=%r", url, (p.stdout or "")[:200])
        return {}
    return {"audio_url": audio_url}


# Resolved preview URLs are signed + expire (~hours); cache briefly so the
# browser's range/seek requests don't trigger a fresh yt-dlp call each time.
_PREVIEW_CACHE: dict[str, tuple[float, str]] = {}
_PREVIEW_CACHE_TTL = 3600.0
_PREVIEW_INFLIGHT: dict[str, asyncio.Task[dict[str, Any]]] = {}


async def resolve_audio_url(url: str) -> dict[str, Any]:
    now = time.time()
    cached = _PREVIEW_CACHE.get(url)
    if cached and (now - cached[0]) < _PREVIEW_CACHE_TTL:
        return {"audio_url": cached[1]}

    # The mobile client warms the preview as soon as source results arrive.
    # Coalesce that warm-up with a near-simultaneous <audio> request so yt-dlp
    # only resolves the signed stream once.
    task = _PREVIEW_INFLIGHT.get(url)
    if task is None:
        task = asyncio.create_task(asyncio.to_thread(_audio_url_sync, url))
        _PREVIEW_INFLIGHT[url] = task
    try:
        info = await asyncio.shield(task)
    finally:
        if task.done() and _PREVIEW_INFLIGHT.get(url) is task:
            _PREVIEW_INFLIGHT.pop(url, None)
    if info.get("audio_url"):
        _PREVIEW_CACHE[url] = (time.time(), info["audio_url"])
        # Bound cache size
        if len(_PREVIEW_CACHE) > 64:
            oldest = min(_PREVIEW_CACHE.items(), key=lambda kv: kv[1][0])[0]
            _PREVIEW_CACHE.pop(oldest, None)
    return info


async def download(url: str, output_dir: Path, filename_template: str = "%(title)s.%(ext)s",
                   key: str = "", on_progress: Optional[Callable[[float], None]] = None) -> tuple[bool, str]:
    return await asyncio.to_thread(_download_sync, url, output_dir, filename_template, key, on_progress)
