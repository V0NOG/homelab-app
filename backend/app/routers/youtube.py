"""
/api/v1/youtube/*

POST /download      — download video/audio to YouTube library
GET  /queue         — current download queue
GET  /check         — check if URL already downloaded
POST /playlist-info — get playlist title + entry list
GET  /folders       — list top-level YouTube directories
"""
import asyncio
import json
import logging
import os
import re
import secrets
import urllib.parse
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

from app.auth.deps import require_auth
from app.config import get_settings
from app.services import net_safety

logger = logging.getLogger("routers.youtube")
router = APIRouter()

_YT_QUEUE: list[dict] = []
_YT_QUEUE_LOCK = asyncio.Lock()
_YT_SEARCH_SLOTS = asyncio.Semaphore(2)


def _ytdlp() -> str:
    import shutil
    return shutil.which("yt-dlp") or get_settings().musicreq_ytdlp


async def _validate_public_url(url: str) -> str:
    """Like _validate_url, but also refuses LAN, loopback and other private
    hosts so yt-dlp can't be pointed at the services beside PiMedia."""
    url = _validate_url(url)
    if url and not await net_safety.url_is_public_async(url):
        raise HTTPException(status_code=400, detail="URL must point to a public website")
    return url


def _validate_url(url: str) -> str:
    """Allow only http/https URLs. Raises HTTPException on invalid input."""
    url = url.strip()
    try:
        parsed = urllib.parse.urlparse(url)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid URL")
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise HTTPException(status_code=400, detail="Only http/https URLs are allowed")
    return url


def _resolve_youtube_dest(base: Path, subfolder: str) -> Path:
    """Resolve subfolder under youtube_base_dir, rejecting path traversal."""
    sub = subfolder.strip().strip("/")
    if not sub:
        return base
    candidate = (base / sub).resolve()
    base_r = base.resolve()
    if not (str(candidate) == str(base_r) or str(candidate).startswith(str(base_r) + "/")):
        raise HTTPException(status_code=400, detail="Invalid subfolder path")
    return candidate


def _safe_output_title(title: str) -> str:
    """Strip path separators and other dangerous chars from a yt-dlp output title."""
    return re.sub(r'[/\\]', '_', title).strip(" .")[:200]


@router.get("/search")
async def youtube_search(req: Request, q: str):
    require_auth(req)
    query = q.strip()
    if not query or len(query) > 200 or "\x00" in query:
        raise HTTPException(400, "Enter a search of 1 to 200 characters")
    if _YT_SEARCH_SLOTS.locked():
        raise HTTPException(503, "YouTube search is busy. Try again shortly.")
    async with _YT_SEARCH_SLOTS:
        try:
            proc = await asyncio.create_subprocess_exec(
                _ytdlp(), "--ignore-config", "--dump-single-json", "--flat-playlist",
                "--socket-timeout", "8", "--retries", "0", "--", f"ytsearch18:{query}",
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
            )
        except OSError as exc:
            raise HTTPException(503, "YouTube search is unavailable") from exc
        try:
            output, _ = await asyncio.wait_for(proc.communicate(), timeout=18)
        except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
            if proc.returncode is None:
                proc.kill()
            await proc.communicate()
            if isinstance(exc, asyncio.TimeoutError):
                raise HTTPException(504, "YouTube search timed out") from exc
            raise
    if proc.returncode:
        raise HTTPException(502, "YouTube search failed. You can still open a video link.")
    try:
        data = json.loads(output)
    except ValueError as exc:
        raise HTTPException(502, "YouTube returned invalid results") from exc
    return {"items": [
        {"id": item["id"], "title": item.get("title") or "Untitled video",
         "channel": item.get("channel") or item.get("uploader") or "",
         "duration": item.get("duration")}
        for item in (data.get("entries") or [])
        if isinstance(item, dict) and re.fullmatch(r"[A-Za-z0-9_-]{11}", str(item.get("id", "")))
    ]}


@router.post("/download")
async def youtube_download(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    url = await _validate_public_url(body.get("url") or "")
    if not url:
        raise HTTPException(status_code=400, detail="url is required")

    title = _safe_output_title(body.get("title") or "")
    subfolder = (body.get("subfolder") or "").strip()
    jellyfin_rescan = bool(body.get("jellyfin_rescan", True))

    settings = get_settings()
    dest = _resolve_youtube_dest(settings.youtube_base_dir, subfolder)
    dest.mkdir(parents=True, exist_ok=True)

    # A literal % in the title would otherwise be read as a yt-dlp template field.
    safe_title = title.replace("%", "%%")
    output_tpl = str(dest / (f"{safe_title}.%(ext)s" if title else "%(title)s.%(ext)s"))
    cmd = [
        _ytdlp(),
        "--format", "bestvideo+bestaudio/best/mp4/m4a/bestaudio",
        "--merge-output-format", "mp4",
        "--output", output_tpl,
        url,
    ]

    entry_id = secrets.token_hex(6)
    entry: dict = {
        "id": entry_id, "url": url, "title": title, "subfolder": subfolder,
        "dest": str(dest), "status": "queued", "error": None,
    }

    async with _YT_QUEUE_LOCK:
        _YT_QUEUE.append(entry)
        if len(_YT_QUEUE) > 20:
            _YT_QUEUE.pop(0)

    async def _run():
        async with _YT_QUEUE_LOCK:
            entry["status"] = "downloading"
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            _, stderr = await proc.communicate()
            if proc.returncode == 0:
                async with _YT_QUEUE_LOCK:
                    entry["status"] = "done"
                if jellyfin_rescan:
                    from app.services.media import jellyfin
                    asyncio.create_task(jellyfin.refresh_library_twice())
            else:
                err = (stderr.decode(errors="replace") or "")[-400:].strip()
                async with _YT_QUEUE_LOCK:
                    entry["status"] = "failed"
                    entry["error"] = err
        except Exception as exc:
            async with _YT_QUEUE_LOCK:
                entry["status"] = "failed"
                entry["error"] = str(exc)

    asyncio.create_task(_run())
    return JSONResponse({"ok": True, "id": entry_id})


@router.get("/queue")
async def youtube_queue(req: Request):
    require_auth(req)
    async with _YT_QUEUE_LOCK:
        return JSONResponse(list(reversed(_YT_QUEUE)))


@router.get("/check")
async def youtube_check(req: Request, url: str = ""):
    require_auth(req)
    m = re.search(r'[?&]v=([a-zA-Z0-9_-]{11})', url)
    if not m:
        return JSONResponse({"exists": False, "path": None})
    needle = f"[{m.group(1)}]"
    settings = get_settings()
    if settings.youtube_base_dir.exists():
        for root, _dirs, files in os.walk(settings.youtube_base_dir):
            for fname in files:
                if needle in fname:
                    return JSONResponse({"exists": True, "path": str(Path(root) / fname)})
    return JSONResponse({"exists": False, "path": None})


@router.post("/playlist-info")
async def playlist_info(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    url = await _validate_public_url(body.get("url") or "")
    if not url:
        raise HTTPException(status_code=400, detail="url is required")

    cmd = [_ytdlp(), "--flat-playlist", "-j", "--no-warnings", "--no-progress", url]
    try:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL
        )
        stdout, _ = await asyncio.wait_for(proc.communicate(), timeout=30)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=408, detail="Playlist info timed out")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    import json
    entries = []
    playlist_title = ""
    for line in stdout.decode(errors="replace").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
            if not playlist_title:
                playlist_title = (data.get("playlist_title") or data.get("playlist") or "").strip()
            eid = (data.get("id") or "").strip()
            etitle = (data.get("title") or eid).strip()
            if eid:
                entries.append({"id": eid, "title": etitle})
        except Exception:
            continue

    return JSONResponse({"title": playlist_title, "count": len(entries), "entries": entries})


@router.get("/folders")
async def youtube_folders(req: Request):
    require_auth(req)
    settings = get_settings()
    base = settings.youtube_base_dir
    if not base.exists():
        return JSONResponse({"folders": []})
    folders = sorted(
        [{"name": p.name, "path": str(p.relative_to(base))}
         for p in base.iterdir() if p.is_dir()],
        key=lambda x: x["name"].lower()
    )
    return JSONResponse({"folders": folders})
