"""
/api/v1/youtube/*

POST /download      — download video/audio to YouTube library
GET  /queue         — current download queue
GET  /check         — check if URL already downloaded
POST /playlist-info — get playlist title + entry list
GET  /folders       — list top-level YouTube directories
"""
import asyncio
import hashlib
import math
import json
import logging
import os
import re
import secrets
import time
import unicodedata
from collections import Counter, OrderedDict
from typing import Literal
from difflib import SequenceMatcher
import urllib.parse
from html import escape

import httpx
from pathlib import Path

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

from app.auth.deps import require_auth
from app.config import get_settings
from app.services import net_safety, youtube_account as account, youtube_playback as playback, youtube_profile, youtube_offline

logger = logging.getLogger("routers.youtube")
router = APIRouter()

_YT_QUEUE: list[dict] = []
_YT_QUEUE_LOCK = asyncio.Lock()
_YT_SEARCH_SLOTS = asyncio.Semaphore(2)
_YT_RECOMMENDATION_SLOTS = asyncio.Semaphore(1)
_YT_PUBLIC_CACHE = OrderedDict()
_YT_PUBLIC_TTL = 600
_YT_PUBLIC_REFRESH_INTERVAL = 45
_YT_PUBLIC_LOCKS = [asyncio.Lock() for _ in range(16)]
_CHANNEL_ID = re.compile(r"UC[A-Za-z0-9_-]{22}")
_DISCOVERY = {
    "featured": "short documentary films",
    "film": "filmmaking short films behind the scenes",
    "music": "live music sessions studio performance",
    "tech": "technology science video explainers",
}


def _ytdlp() -> str:
    import shutil
    return shutil.which("yt-dlp") or get_settings().musicreq_ytdlp


async def _validate_public_url(url: str) -> str:
    """Like _validate_url, but also refuses LAN, loopback and other private
    hosts so yt-dlp can't be pointed at the services beside Atrium."""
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


@router.get("/profile")
def youtube_profile_get(req: Request):
    user = account.user_key(require_auth(req))
    return JSONResponse(youtube_profile.update(user), headers={"Cache-Control": "no-store"})


@router.post("/profile")
def youtube_profile_change(req: Request, change: youtube_profile.Mutation):
    user = account.user_key(require_auth(req))
    return JSONResponse(youtube_profile.update(user, change), headers={"Cache-Control": "no-store"})


@router.get("/account")
def youtube_account_status(req: Request):
    user = account.user_key(require_auth(req))
    configured = account.settings() is not None
    return {"configured": configured, "connected": bool(configured and account.refresh_token(user))}


@router.post("/account/connect")
def youtube_account_connect(req: Request):
    user = account.user_key(require_auth(req))
    config = account.settings()
    if not config:
        raise HTTPException(503, "Ask your Atrium admin to configure Google OAuth.")
    callback = urllib.parse.urlsplit(config.youtube_oauth_redirect_uri)
    origin = f"{callback.scheme}://{callback.netloc}"
    if req.headers.get("origin") != origin:
        raise HTTPException(400, f"Open Atrium at {origin} to connect your account.")
    url, browser = account.start(user, config)
    result = JSONResponse({"url": url}, headers={"Cache-Control": "no-store"})
    result.set_cookie(account.COOKIE, browser, path=account.CALLBACK, max_age=600,
                      secure=True, httponly=True, samesite="lax")
    return result


@router.get("/account/callback", response_class=HTMLResponse)
async def youtube_account_callback(req: Request, state: str = "", code: str = "", error: str = ""):
    config = account.settings()
    pending = account.consume(state, req.cookies.get(account.COOKIE, "")) if config else None
    success = False
    if pending and code and not error:
        try:
            await account.connect(*pending, code, config)
            success = True
        except (HTTPException, httpx.HTTPError, ValueError):
            pass
    message = "YouTube connected" if success else "YouTube connection was not completed"
    destination = escape(config.youtube_oauth_redirect_uri.removesuffix(account.CALLBACK), quote=True) if config else ""
    response = HTMLResponse(
        f'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        f'<title>{message}</title><body style="font:18px system-ui;padding:2rem"><h1>{message}</h1>'
        f'<p>Return to the Atrium tab, or <a href="{destination}/?tab=torrent_cinema&amp;watch=youtube">open Atrium</a>.</p></body></html>',
        headers={"Cache-Control": "no-store"},
    )
    if pending:
        response.delete_cookie(account.COOKIE, path=account.CALLBACK, secure=True, httponly=True, samesite="lax")
    return response


@router.delete("/account")
async def youtube_account_disconnect(req: Request):
    await account.disconnect(account.user_key(require_auth(req)))
    return {"connected": False}


@router.get("/account/feed")
async def youtube_account_feed(req: Request, refresh: bool = False, channels_only: bool = False):
    user = account.user_key(require_auth(req))
    config = account.settings()
    if not config:
        raise HTTPException(503, "Ask your Atrium admin to configure Google OAuth.")
    try:
        data = await account.feed(user, config, refresh=refresh, channels_only=channels_only)
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        raise HTTPException(502, "YouTube could not load your subscriptions.") from exc
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


async def _public_catalog(target: str, limit: int, *, comments=False, start: int = 1) -> dict:
    options = ("--js-runtimes", "node", "--skip-download", "--get-comments", "--no-playlist",
               "--ignore-no-formats-error", "--extractor-args", f"youtube:max_comments={limit},{limit},0,0;comment_sort=top") if comments else (
                   "--flat-playlist", "--extractor-args", "youtubetab:approximate_date",
                   "--playlist-start", str(start), "--playlist-end", str(start + limit - 1))
    async with _YT_SEARCH_SLOTS:
        try:
            proc = await asyncio.create_subprocess_exec(
                _ytdlp(), "--ignore-config", "--dump-single-json", "--socket-timeout", "8", "--retries", "0",
                *options, "--", target,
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
    if not isinstance(data, dict):
        raise HTTPException(502, "YouTube returned invalid results")
    return data


def _catalog_channel(item: dict, parent: dict) -> tuple[str, str, str]:
    channel = ""
    channel_id = ""
    handle = ""
    for row in (item, parent):
        if not channel:
            channel = next((name for key in ("channel", "uploader")
                            if (name := str(row.get(key) or "").strip()) and name.casefold() != "youtube"), "")
        if not channel_id:
            channel_id = next((value for key in ("channel_id", "uploader_id")
                               if _CHANNEL_ID.fullmatch(value := str(row.get(key) or ""))), "")
        uploader = str(row.get("uploader_id") or "")
        if uploader.startswith("@") and not handle:
            handle = uploader
        for key in ("channel_url", "uploader_url"):
            try:
                path = urllib.parse.urlsplit(str(row.get(key) or "")).path.rstrip("/")
            except ValueError:
                continue
            if path.startswith("/@") and "/" not in path[1:] and not handle:
                handle = path[1:]
            if path.startswith("/channel/") and not channel_id:
                candidate = path.removeprefix("/channel/")
                if _CHANNEL_ID.fullmatch(candidate):
                    channel_id = candidate
    return channel, channel_id, handle


async def _public_upload_page(target: str, limit: int, *, start: int = 1) -> tuple[list[dict], bool]:
    data = await _public_catalog(target, limit, start=start)
    entries = data.get("entries") or []
    items = []
    for item in entries:
        if not isinstance(item, dict) or not re.fullmatch(r"[A-Za-z0-9_-]{11}", str(item.get("id", ""))):
            continue
        if item.get("availability") in playback.RESTRICTED_AVAILABILITY or item.get("live_status") in {"is_live", "is_upcoming"}:
            continue
        channel, channel_id, handle = _catalog_channel(item, data)
        items.append({
            "id": item["id"], "title": item.get("title") or "Untitled video",
            "channel": channel, "channel_id": channel_id, "channel_handle": handle,
            "duration": item.get("duration"), "upload_date": item.get("upload_date"),
            "published_at_estimate": item.get("timestamp"), "views": item.get("view_count"),
        })
    return items, len(entries) >= limit


async def _public_videos(target: str, limit: int, *, start: int = 1) -> list[dict]:
    items, _ = await _public_upload_page(target, limit, start=start)
    return items


async def _cached_public_data(target: str, load, *, refresh: bool = False):
    async with _YT_PUBLIC_LOCKS[hash(target) % len(_YT_PUBLIC_LOCKS)]:
        cached = _YT_PUBLIC_CACHE.get(target)
        if cached and time.monotonic() < cached[0] - (_YT_PUBLIC_TTL - _YT_PUBLIC_REFRESH_INTERVAL if refresh else 0):
            _YT_PUBLIC_CACHE.move_to_end(target)
            return cached[1]
        try:
            items = await load()
        except HTTPException:
            if cached:
                return cached[1]
            raise
        _YT_PUBLIC_CACHE[target] = (time.monotonic() + _YT_PUBLIC_TTL, items)
        _YT_PUBLIC_CACHE.move_to_end(target)
        if len(_YT_PUBLIC_CACHE) > 80:
            _YT_PUBLIC_CACHE.popitem(last=False)
        return items


async def _cached_public_videos(target: str, limit: int, *, refresh: bool = False) -> list[dict]:
    return await _cached_public_data(target, lambda: _public_videos(target, limit), refresh=refresh)


def _channel_matches(query: str, videos: list[dict]) -> list[dict]:
    def normalized(text):
        return "".join(char for char in unicodedata.normalize("NFKD", str(text or "").casefold()) if char.isalnum())

    key = normalized(query)
    if len(key) < 2:
        return []
    counts = Counter(row.get("channel_id") for row in videos)
    matches = {}
    for row in videos:
        ident = str(row.get("channel_id") or "")
        title = row.get("channel")
        handle = row.get("channel_handle") or ""
        if not _CHANNEL_ID.fullmatch(ident) or not (title or handle):
            continue
        best = 0.0
        for label in (title, handle):
            name = normalized(label)
            if not name:
                continue
            if name == key:
                best = 1.0
                break
            if len(key) >= 4 and name.startswith(key) and len(key) * 2 >= len(name):
                best = max(best, 0.9)
            # Short typos need stronger evidence that this account is the
            # creator the viewer meant to find.
            if min(len(key), len(name)) >= 4:
                similarity = SequenceMatcher(None, key, name, autojunk=False).ratio()
                minimum = 0.74 if counts[ident] >= 2 or query.startswith("@") else 0.82
                if similarity >= minimum:
                    best = max(best, similarity)
        if best and best > matches.get(ident, (0, {}))[0]:
            matches[ident] = (best, {"id": ident, "title": title or handle, "handle": handle})
    ranked = sorted(matches.values(), key=lambda row: (row[0], counts[row[1]["id"]]), reverse=True)
    return [info for _, info in ranked[:3]]


def _channel_art(value) -> str:
    try:
        parsed = urllib.parse.urlsplit(str(value or ""))
        if (parsed.scheme == "https" and parsed.hostname in {"yt3.googleusercontent.com", "yt3.ggpht.com", "i.ytimg.com"}
                and parsed.port in (None, 443) and not parsed.username):
            return parsed.geturl()
    except ValueError:
        pass
    return ""


async def _channel_details(channel_id: str) -> dict:
    data = await _public_catalog(f"https://www.youtube.com/channel/{channel_id}/videos", 1)
    thumbs = [row for row in data.get("thumbnails", []) if isinstance(row, dict)]
    avatar = next((row.get("url") for row in thumbs if row.get("id") == "avatar_uncropped"), None)
    if not avatar:
        avatar = next((row.get("url") for row in reversed(thumbs) if row.get("width") and row.get("width") == row.get("height")), None)
    banner = next((row.get("url") for row in thumbs if row.get("id") == "banner_uncropped"), None)
    count = data.get("channel_follower_count")
    return {
        "id": channel_id, "title": data.get("channel") or data.get("uploader") or "YouTube channel",
        "handle": data.get("uploader_id") or "", "subscribers": count if isinstance(count, int) and count >= 0 else None,
        "avatar": _channel_art(avatar), "banner": _channel_art(banner),
    }


@router.get("/search")
async def youtube_search(req: Request, q: str):
    require_auth(req)
    query = " ".join(q.split())
    if not query or len(q) > 200 or "\x00" in query:
        raise HTTPException(400, "Enter a search of 1 to 200 characters")

    async def load():
        if _YT_SEARCH_SLOTS.locked():
            raise HTTPException(503, "YouTube search is busy. Try again shortly.")
        return await _public_videos(f"ytsearch18:{query}", 18)

    videos = await _cached_public_data(f"search:{query.casefold()}", load)
    return {"items": videos, "channels": _channel_matches(query, videos)}


@router.get("/recommendation-candidates")
async def youtube_recommendation_candidates(req: Request, q: str = Query(min_length=1, max_length=160),
                                            limit: int = Query(12, ge=12, le=24)):
    require_auth(req)
    query = " ".join(q.split())
    if not query or "\x00" in query:
        raise HTTPException(400, "Enter a recommendation topic")
    async with _YT_RECOMMENDATION_SLOTS:
        return {"items": await _cached_public_videos(f"ytsearch{limit}:{query}", limit)}


@router.get("/discover")
async def youtube_discover(req: Request, topic: str = "featured", refresh: bool = False):
    require_auth(req)
    query = _DISCOVERY.get(topic)
    if not query:
        raise HTTPException(400, "Unknown YouTube topic")
    return {"items": await _cached_public_videos(f"ytsearch12:{query}", 12, refresh=refresh)}


@router.get("/channels/{channel_id}")
async def youtube_channel(req: Request, channel_id: str):
    require_auth(req)
    if not _CHANNEL_ID.fullmatch(channel_id):
        raise HTTPException(400, "Invalid YouTube channel")
    return await _cached_public_data(f"channel:{channel_id}", lambda: _channel_details(channel_id))


@router.get("/channels/{channel_id}/uploads")
async def youtube_channel_uploads(req: Request, channel_id: str, page: int = Query(1, ge=1, le=50),
                                  refresh: bool = False, sort: Literal["latest", "popular", "shorts"] = "latest"):
    require_auth(req)
    if not _CHANNEL_ID.fullmatch(channel_id):
        raise HTTPException(400, "Invalid YouTube channel")
    if sort == "popular":
        url = f"https://www.youtube.com/playlist?list=UULP{channel_id[2:]}"
    else:
        tab = "shorts" if sort == "shorts" else "videos"
        url = f"https://www.youtube.com/channel/{channel_id}/{tab}"
    limit = 12
    start = (page - 1) * limit + 1
    items, has_more = await _cached_public_data(
        f"uploads:{channel_id}:{sort}:{page}", lambda: _public_upload_page(url, limit, start=start),
        refresh=refresh,
    )
    return {"items": items, **({"next_page": page + 1} if has_more and page < 50 else {})}



async def _video_comments(video_id: str) -> dict:
    data = await _public_catalog(f"https://www.youtube.com/watch?v={video_id}", 12, comments=True)
    return {"items": [
        {"author": str(row.get("author") or "YouTube viewer")[:150],
         "avatar": _channel_art(row.get("author_thumbnail")),
         "text": str(row["text"])[:4000], "likes": row.get("like_count"),
         "date": str(row.get("_time_text") or "")[:100]}
        for row in (data.get("comments") or [])[:12] if isinstance(row, dict) and row.get("text")
    ]}


@router.get("/videos/{video_id}/segments")
async def youtube_video_segments(req: Request, video_id: str):
    require_auth(req)
    if not playback.VIDEO_ID.fullmatch(video_id):
        raise HTTPException(400, "Invalid YouTube video ID.")

    async def load():
        prefix = hashlib.sha256(video_id.encode("ascii")).hexdigest()[:4]
        url = f"https://sponsor.ajay.app/api/skipSegments/{prefix}"
        if not await net_safety.url_is_public_async(url):
            raise HTTPException(502, "Sponsor markers are temporarily unavailable.")
        try:
            async with httpx.AsyncClient(timeout=3, trust_env=False, follow_redirects=False) as client:
                response = await client.get(url, params={"categories": '["sponsor","selfpromo"]'})
            if response.status_code == 404:
                return []
            response.raise_for_status()
            rows = response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise HTTPException(502, "Sponsor markers are temporarily unavailable.") from exc
        segments = []
        for row in rows if isinstance(rows, list) else []:
            if not isinstance(row, dict) or row.get("videoID") != video_id:
                continue
            markers = row.get("segments")
            for marker in markers if isinstance(markers, list) else []:
                if not isinstance(marker, dict):
                    continue
                bounds = marker.get("segment")
                if (marker.get("category") in {"sponsor", "selfpromo"} and marker.get("actionType") == "skip"
                        and isinstance(bounds, list) and len(bounds) == 2
                        and all(type(value) in (float, int) and math.isfinite(value) for value in bounds)
                        and 0 <= bounds[0] < bounds[1]):
                    segments.append({"type": "commercial", "start": bounds[0], "end": bounds[1]})
        return sorted(segments, key=lambda segment: segment["start"])

    return {"segments": await _cached_public_data(f"sponsors:{video_id}", load)}


@router.get("/videos/{video_id}/comments")
async def youtube_comments(req: Request, video_id: str):
    require_auth(req)
    if not playback.VIDEO_ID.fullmatch(video_id):
        raise HTTPException(400, "Invalid YouTube video ID.")
    return await _cached_public_data(f"comments:{video_id}", lambda: _video_comments(video_id))


@router.post("/offline/{video_id}/prepare")
async def youtube_prepare_offline(req: Request, video_id: str, height: int = 1080):
    return youtube_offline.start(_ytdlp(), video_id, account.user_key(require_auth(req)), height)


@router.get("/offline/jobs/{token}")
async def youtube_offline_status(req: Request, token: str):
    return JSONResponse(youtube_offline.status(account.user_key(require_auth(req)), token),
                        headers={"Cache-Control": "no-store"})


@router.get("/offline/jobs/{token}/file")
async def youtube_offline_file(req: Request, token: str):
    return youtube_offline.take(account.user_key(require_auth(req)), token)


@router.delete("/offline/jobs/{token}", status_code=204)
async def youtube_offline_cancel(req: Request, token: str):
    await youtube_offline.cancel(account.user_key(require_auth(req)), token)


@router.get("/offline/{video_id}")
async def youtube_save_offline(req: Request, video_id: str, height: int = 1080):
    account.user_key(require_auth(req))
    return await youtube_offline.prepare(_ytdlp(), video_id, req, height)


@router.post("/playback/{video_id}")
async def youtube_play(req: Request, video_id: str, height: int = 1080, fresh: bool = False, strict: bool = False,
                       avoid: str = Query("", pattern=r"^(?:[a-f0-9]{24})?$")):
    owner = account.user_key(require_auth(req))
    data = await playback.open_session(_ytdlp(), video_id, owner, height, fresh=fresh, avoid=avoid, strict=strict)
    return JSONResponse(data, headers={"Cache-Control": "no-store"})


@router.delete("/playback/{token}")
async def youtube_playback_stop(req: Request, token: str):
    playback.close(token, account.user_key(require_auth(req)))
    return {"stopped": True}


@router.get("/playback/{token}/file")
async def youtube_playback_file(req: Request, token: str):
    try:
        return await playback.segment(token, "file", 0, req.headers.get("range", ""))
    except httpx.HTTPError as exc:
        raise HTTPException(502, "Could not reach the YouTube video source.") from exc


@router.get("/playback/{token}/index.m3u8")
async def youtube_playback_manifest(token: str):
    return Response(playback.session(token).playlist, media_type=playback.M3U,
                    headers={"Cache-Control": "private, no-store"})


@router.get("/playback/{token}/{track}.m3u8")
async def youtube_playback_track(token: str, track: str):
    playlist, _ = playback.track_data(playback.session(token), track)
    return Response(playlist, media_type=playback.M3U, headers={"Cache-Control": "private, no-store"})


@router.get("/playback/{token}/captions/{index}.vtt")
async def youtube_playback_caption(token: str, index: int):
    return await playback.caption(token, index)


@router.get("/playback/{token}/{track}/segments/{index}.{suffix}")
async def youtube_playback_segment(req: Request, token: str, track: str, index: int, suffix: str):
    if (track, suffix) not in {("video", "ts"), ("audio", "aac")}:
        raise HTTPException(404, "Unknown YouTube media track.")
    try:
        return await playback.segment(token, track, index, req.headers.get("range", ""))
    except httpx.HTTPError as exc:
        raise HTTPException(502, "Could not reach the YouTube video source.") from exc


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
