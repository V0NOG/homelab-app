"""
yt-dlp subprocess wrapper — search and download.
All blocking operations are run via asyncio.to_thread.
"""
import asyncio
import json
import re
import subprocess
import time
from pathlib import Path
from typing import Any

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


def _download_sync(url: str, output_dir: Path, filename_template: str = "%(title)s.%(ext)s") -> tuple[bool, str]:
    """
    Download audio from URL to output_dir using yt-dlp.
    Retries up to 3 times with exponential backoff on transient errors.
    Returns (success, error_message).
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
        "-o", str(output_dir / filename_template),
        url,
    ]
    max_attempts = 3
    backoff_base = 2  # seconds

    for attempt in range(1, max_attempts + 1):
        try:
            p = subprocess.run(cmd, capture_output=True, text=True, timeout=300, check=False)
        except subprocess.TimeoutExpired:
            if attempt < max_attempts:
                time.sleep(backoff_base * (2 ** (attempt - 1)))
                continue
            return False, "Download timed out"

        if p.returncode == 0:
            return True, ""

        err = (p.stderr or p.stdout or "").strip()[-300:]
        if attempt < max_attempts and _RETRYABLE_RE.search(err):
            time.sleep(backoff_base * (2 ** (attempt - 1)))
            continue

        return False, err or "yt-dlp exited with non-zero status"

    return False, "Download failed after retries"


async def search(query: str, limit: int = 10) -> list[dict[str, Any]]:
    return await asyncio.to_thread(_search_sync, query, limit)


async def resolve_url(url: str) -> dict[str, Any]:
    return await asyncio.to_thread(_resolve_url_sync, url)


async def download(url: str, output_dir: Path, filename_template: str = "%(title)s.%(ext)s") -> tuple[bool, str]:
    return await asyncio.to_thread(_download_sync, url, output_dir, filename_template)
