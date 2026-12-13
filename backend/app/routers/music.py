"""
/api/v1/music/*

GET  /queue         — full queue: processing + waiting + history
GET  /recent        — last 25 status entries
GET  /status        — status for one request_id
GET  /seen          — YouTube IDs already imported
GET  /health        — disk + worker state
POST /request       — submit a single URL for download
POST /requests/csv  — upload CSV playlist for bulk download
POST /queue/cancel  — cancel a queued request
POST /queue/restore — restore an archived terminal request
POST /queue/reorder — reorder the inbox queue
POST /retry         — move a retry-later request back to inbox
GET  /search        — YouTube search via yt-dlp
GET  /resolve       — resolve a YouTube URL to metadata
GET  /library/cover-issues — local artwork quality issues
"""
import asyncio
import json
import logging
import os
import re
import secrets
import shutil
import time
from math import isfinite
from pathlib import Path
from typing import Literal, Optional

import httpx
from fastapi import APIRouter, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse, RedirectResponse, Response, StreamingResponse

from app.auth.deps import require_admin, require_auth
from app.auth.jwt import verify_token
from app.auth.navidrome_store import get_credentials
from app.config import get_settings
from app.services import activity, events, net_safety, user_lists
from app.services.media import navidrome as nav
from app.services.music import lyrics, personal_library, queue as mq
from app.services.music import duplicates as music_dupes
from app.services.music import worker as music_worker
from app.services.music import recommendations as recs
from app.services.music import catalog, podcasts
from app.services.music import radio as music_radio
from app.services.music import csv_import
from app.services.music import dedup as music_dedup
from app.services.music import slskd, ytdlp
from app.services.music.providers import provider_public_list
from app.services.music.track_identity import canonicalize, clean_youtube_title

logger = logging.getLogger("routers.music")
router = APIRouter()
_SEED_CACHE: dict[str, tuple[float, list[dict]]] = {}
_SEED_CACHE_TTL_SECONDS = 180

_STOP_WORDS = {"the", "a", "an", "of", "in", "on", "at", "to", "for", "and", "&"}
_RID_RE = re.compile(r'^[a-zA-Z0-9_\-]{1,200}$')
_AUDIO_CONTENT_TYPES = {
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".aiff": "audio/aiff",
}
_REPAIR_LIBRARY_EXTS = {".mp3", ".flac", ".m4a"}


def _validate_rid(rid: str) -> str:
    """Validate a caller-supplied request_id to prevent path traversal."""
    rid = (rid or "").strip()
    if not rid or not _RID_RE.match(rid):
        raise HTTPException(status_code=400, detail="Invalid request_id format")
    return rid


def _require_preview_auth(req: Request) -> dict:
    try:
        return require_auth(req)
    except HTTPException as e:
        if e.status_code != 401:
            raise
    token = (req.cookies.get("hl_preview_token") or "").strip()
    claims = verify_token(token) if token else None
    if not claims:
        raise HTTPException(status_code=401, detail="Not authenticated")
    return claims


def _is_under(path: Path, root: Path) -> bool:
    try:
        p = path.resolve()
        r = root.resolve()
        return p == r or str(p).startswith(str(r) + os.sep)
    except Exception:
        return False


def _preview_safe_roots() -> list[Path]:
    settings = get_settings()
    return [
        settings.musicreq_base_dir / "staging",
        settings.final_music_dir,
        settings.user_media_root,
    ]


def _stream_file_range(path: Path, range_header: str = "") -> StreamingResponse:
    size = path.stat().st_size
    if size <= 0:
        raise HTTPException(status_code=404, detail="Preview is not available yet")
    media_type = _AUDIO_CONTENT_TYPES.get(path.suffix.lower(), "application/octet-stream")
    headers = {
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, max-age=60",
        "Content-Type": media_type,
    }

    start = 0
    end = size - 1
    status_code = 200

    if range_header:
        m = re.match(r"bytes=(\d*)-(\d*)$", range_header.strip())
        if not m:
            raise HTTPException(status_code=416, detail="Invalid range")
        start_s, end_s = m.groups()
        if start_s:
            start = int(start_s)
            end = int(end_s) if end_s else size - 1
        else:
            suffix_len = int(end_s or "0")
            if suffix_len <= 0:
                raise HTTPException(status_code=416, detail="Invalid range")
            start = max(0, size - suffix_len)
            end = size - 1
        if start >= size or end < start:
            raise HTTPException(status_code=416, detail="Range not satisfiable")
        end = min(end, size - 1)
        status_code = 206
        headers["Content-Range"] = f"bytes {start}-{end}/{size}"

    length = end - start + 1
    headers["Content-Length"] = str(length)

    def _iter_file():
        with path.open("rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    return StreamingResponse(_iter_file(), status_code=status_code, media_type=media_type, headers=headers)


def _match_confidence(artist: str, title: str, yt_title: str) -> bool:
    yt_low = yt_title.lower()
    art_low = artist.strip().lower()
    if art_low and art_low not in yt_low and art_low.split()[-1] not in yt_low:
        return False
    title_words = {w for w in re.sub(r"[^\w\s]", "", title.lower()).split()
                   if w not in _STOP_WORDS and len(w) > 1}
    if not title_words:
        return True
    return len(title_words & set(re.sub(r"[^\w\s]", "", yt_low).split())) / len(title_words) > 0.5


# ── Search / resolve ──────────────────────────────────────────────────────────

@router.get("/lyrics")
async def music_lyrics(req: Request, title: str = Query(max_length=200), artist: str = Query(max_length=200),
                       album: str = Query("", max_length=200), duration: float = Query(0, ge=0, le=86400),
                       track_id: str = Query("", max_length=128)):
    claims = require_auth(req)
    if not title.strip() or not artist.strip():
        return {"status": "missing"}
    if track_id:
        try:
            async with asyncio.timeout(2):
                user, password = await nav.viewer_credentials(claims)
                local = lyrics.library_lyrics(await nav.track_lyrics(track_id, user, password))
                if local["status"] != "missing":
                    return local
        except (TimeoutError, ValueError):
            pass
    try:
        return await lyrics.lookup(artist.strip(), title.strip(), album.strip(), duration)
    except (httpx.HTTPError, TimeoutError, ValueError) as error:
        logger.info("Lyrics lookup unavailable (%s)", type(error).__name__)
        raise HTTPException(503, detail="Lyrics are temporarily unavailable") from error


@router.get("/providers")
async def music_providers(req: Request):
    require_auth(req)
    return JSONResponse({"providers": provider_public_list()})


def _music_search_states(results, pending, library_songs):
    annotated = []
    for row in results:
        raw = row.get("title") or ""
        artist, track = row.get("artist") or "", row.get("track") or ""
        if not (artist or track) and (row.get("uploader") or "").endswith(" - Topic"):
            if not canonicalize(raw=raw)["canonical_artist"]:
                artist, track = row["uploader"].removesuffix(" - Topic"), raw
        identity = canonicalize(artist=artist, title=track, raw=raw)
        state = ""
        if library_songs is None:
            found = music_dedup.duplicate_lookup(artist=artist, title=track, raw=raw)
            path = found.get("matched_path")
            if found["status"] in ("exact_duplicate", "possible_duplicate") and (not path or Path(path).exists()):
                state = "in_library"
        elif music_dedup.in_viewer_library(identity, library_songs):
            state = "in_library"
        if not state:
            queued = music_dedup.pending_duplicate_lookup(
                artist=artist, title=track, raw=raw, url=row.get("url") or "", pending=pending,
            )
            if queued["status"] in ("exact_duplicate", "possible_duplicate"):
                state = "requested"
        annotated.append({**row, "artist": artist, "track": track, "request_state": state})
    return annotated


@router.get("/search")
async def music_search(req: Request, q: str = "", limit: int = 10, provider: str = "youtube"):
    claims = require_auth(req)
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="q is required")
    limit = max(1, min(25, limit))
    provider = (provider or "youtube").strip() or "youtube"
    if provider == "youtube":
        results = await ytdlp.search(q, limit)
    elif provider == slskd.PROVIDER_ID:
        if not slskd.is_enabled():
            raise HTTPException(status_code=400, detail="Soulseek/slskd provider is not configured")
        try:
            results = await slskd.SlskdClient().search(q, limit)
        except Exception as e:
            logger.warning("slskd search failed: %s", str(e)[:160])
            raise HTTPException(status_code=502, detail="Soulseek search failed")
    else:
        raise HTTPException(status_code=400, detail="Provider is not available")
    private = personal_library.enabled()
    songs = [] if private else None
    if not results:
        return JSONResponse({"results": []})
    if private:
        try:
            async with asyncio.timeout(2.5):
                user, password = await nav.viewer_credentials(claims)
                if user:
                    songs = await nav.search_tracks(q, user=user, password=password)
        except TimeoutError:
            pass
    else:
        await asyncio.to_thread(music_dedup.rebuild_index_if_needed)
    owner = str(claims.get("sub") or "") if private else None
    pending = await asyncio.to_thread(
        music_dedup.pending_identities, owner,
    ) if private else await asyncio.to_thread(music_dedup.pending_identities)
    return JSONResponse({"results": await asyncio.to_thread(_music_search_states, results, pending, songs)})


@router.get("/podcasts")
async def podcast_discovery(req: Request, q: str = Query("", max_length=120)):
    require_auth(req)
    try:
        return {"items": await podcasts.discover(" ".join(q.split()))}
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, "Could not load the podcast catalogue") from exc


@router.get("/podcasts/library")
def podcast_library(req: Request):
    owner = user_lists.owner_key(require_auth(req))
    return podcasts.library(owner)


@router.put("/podcasts/library/{collection}/{show_id}")
async def update_podcast_library(
    req: Request, collection: Literal["following", "saved", "favorites"], show_id: str,
    enabled: bool, episode_id: str = Query("", pattern=r"^(?:[0-9a-f]{32})?$"),
):
    owner = user_lists.owner_key(require_auth(req))
    if not re.fullmatch(r"[0-9]{1,16}", show_id) or bool(episode_id) != (collection != "following"):
        raise HTTPException(400, "Invalid podcast library item")
    key = f"{show_id}:{episode_id}" if episode_id else show_id
    item = None
    if enabled:
        show, episodes = await _podcast_show(show_id)
        item = {"show": show}
        if episode_id:
            episode = episodes.get(episode_id)
            if episode is None:
                raise HTTPException(404, "Podcast episode not found")
            item["episode"] = {key: value for key, value in episode.items() if key != "url"}
    return await asyncio.to_thread(podcasts.set_library_item, owner, collection, key, item)


@router.get("/podcasts/{show_id}")
async def podcast_episodes(req: Request, show_id: str, offset: int = Query(0, ge=0)):
    require_auth(req)
    show, episodes = await _podcast_show(show_id)
    page = list(episodes.values())[offset:offset + 40]
    return {
        "show": show,
        "episodes": [{key: value for key, value in episode.items() if key not in {"url", "description"}} for episode in page],
        "next_offset": offset + 40 if offset + 40 < len(episodes) else None,
    }


@router.get("/podcasts/{show_id}/episodes/{episode_id}")
async def podcast_episode(req: Request, show_id: str, episode_id: str):
    require_auth(req)
    if not re.fullmatch(r"[0-9a-f]{32}", episode_id):
        raise HTTPException(404, "Podcast episode not found")
    show, episodes = await _podcast_show(show_id)
    episode = episodes.get(episode_id)
    if episode is None:
        raise HTTPException(404, "Podcast episode not found")
    return {"show": show, "episode": {key: value for key, value in episode.items() if key != "url"}}


async def _podcast_show(show_id):
    if not re.fullmatch(r"[0-9]{1,16}", show_id):
        raise HTTPException(404, "Podcast not found")
    try:
        return await podcasts.load_show(show_id)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except (httpx.HTTPError, OSError, ValueError, podcasts.ElementTree.ParseError) as exc:
        raise HTTPException(502, "Could not load this podcast feed") from exc


@router.get("/podcasts/{show_id}/artwork")
@router.get("/podcasts/{show_id}/episodes/{episode_id}/artwork")
async def podcast_artwork(req: Request, show_id: str, episode_id: str = ""):
    _require_preview_auth(req)
    show, episodes = await _podcast_show(show_id)
    episode = episodes.get(episode_id)
    if episode_id and not episode:
        raise HTTPException(404, "Podcast episode not found")
    image = await podcasts.load_artwork(episode["artwork"] if episode else show["artwork"])
    if image:
        data, image_type = image
        return Response(data, media_type=image_type, headers={
            "Cache-Control": "private, max-age=86400",
            "Content-Security-Policy": "default-src 'none'; sandbox",
            "X-Content-Type-Options": "nosniff",
        })
    if episode:
        return RedirectResponse(f"/api/v1/music/podcasts/{show_id}/artwork", headers={
            "Cache-Control": "private, max-age=300",
        })
    raise HTTPException(404, "Podcast artwork unavailable")


@router.api_route("/podcasts/{show_id}/episodes/{episode_id}/stream", methods=["GET", "HEAD"])
async def podcast_stream(req: Request, show_id: str, episode_id: str):
    _require_preview_auth(req)
    _, episodes = await _podcast_show(show_id)
    episode = episodes.get(episode_id)
    if not episode:
        raise HTTPException(404, "Podcast episode not found")
    range_header = req.headers.get("range", "")
    if range_header and not re.fullmatch(r"bytes=(?:[0-9]{1,18}-[0-9]{0,18}|-[0-9]{1,18})", range_header):
        raise HTTPException(416, "Invalid audio range")
    upstream = podcasts.public_stream(episode["url"], method=req.method,
                                      headers={"Range": range_header} if range_header else {})
    try:
        async with asyncio.timeout(20):
            response = await upstream.__aenter__()
    except (httpx.HTTPError, OSError, ValueError) as exc:
        raise HTTPException(502, "Could not reach the episode audio") from exc
    allowed = {"content-length", "content-range", "accept-ranges"}
    headers = {key: value for key, value in response.headers.items() if key in allowed}
    headers["Cache-Control"] = "no-store"
    content_type = response.headers.get("content-type", "").split(";", 1)[0].lower()
    if response.status_code not in (200, 206) or not (content_type.startswith("audio/") or content_type == "application/octet-stream"):
        await upstream.__aexit__(None, None, None)
        if response.status_code == 416:
            return JSONResponse({"detail": "Audio range unavailable"}, status_code=416,
                                headers={key: value for key, value in headers.items() if key != "content-length"})
        raise HTTPException(502, "Podcast host did not return audio")
    async def chunks():
        try:
            if req.method != "HEAD":
                async for chunk in response.aiter_raw():
                    yield chunk
        finally:
            await upstream.__aexit__(None, None, None)
    headers["Content-Encoding"] = response.headers.get("content-encoding", "identity")
    return StreamingResponse(chunks(), status_code=response.status_code, headers=headers, media_type=content_type)


@router.get("/catalog/search")
async def music_catalog_search(req: Request, q: str = "", limit: int = 18):
    require_auth(req)
    q = q.strip()
    if not q:
        raise HTTPException(status_code=400, detail="q is required")
    try:
        results = await catalog.search(q, limit)
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("music catalog search failed: %s", str(e)[:160])
        raise HTTPException(status_code=502, detail="Music catalog search failed")
    return JSONResponse({"results": results, "provider": results[0].get("provider", "") if results else ""})


@router.get("/resolve")
async def music_resolve(req: Request, url: str = ""):
    require_auth(req)
    url = url.strip()
    import urllib.parse as _up
    _p = _up.urlparse(url)
    if _p.scheme not in ("http", "https") or not _p.netloc:
        raise HTTPException(status_code=400, detail="url must be an http/https URL")
    if not await net_safety.url_is_public_async(url):
        raise HTTPException(status_code=400, detail="url must point to a public website")
    info = await ytdlp.resolve_url(url)
    if not info:
        raise HTTPException(status_code=502, detail="Could not resolve URL")
    return JSONResponse(info)


_PREVIEW_HOSTS = ("youtube.com", "youtu.be", "music.youtube.com", "www.youtube.com")
_GOOGLEVIDEO_RE = re.compile(r"\.googlevideo\.com$", re.IGNORECASE)


def _is_youtube_url(url: str) -> bool:
    import urllib.parse as _up
    _p = _up.urlparse(url)
    host = (_p.hostname or "").lower()
    return _p.scheme in ("http", "https") and any(
        host == h or host.endswith("." + h) for h in _PREVIEW_HOSTS
    )


@router.get("/preview-stream")
async def music_preview_stream(req: Request, url: str = ""):
    """Proxy-stream a YouTube result's audio so it can be previewed in an
    <audio> element. We resolve the signed googlevideo URL with yt-dlp and
    pipe its bytes through the backend — this sidesteps the IP-lock on the
    stream URL (it's bound to the server's IP) and any CORS restrictions,
    so playback works on LAN and over Tailscale alike.

    Auth via cookie token (set by the frontend) since <audio> can't send
    an Authorization header. Host-locked to YouTube to prevent SSRF.
    """
    _require_preview_auth(req)
    url = (url or "").strip()
    if not _is_youtube_url(url):
        raise HTTPException(status_code=400, detail="Only YouTube URLs can be previewed")

    info = await ytdlp.resolve_audio_url(url)
    audio_url = info.get("audio_url") or ""
    if not audio_url:
        logger.warning("preview-stream: resolve produced no URL url=%s", url)
        raise HTTPException(status_code=502, detail="Could not resolve preview audio")

    # Safety: the resolved URL must be a googlevideo host.
    import urllib.parse as _up
    if not _GOOGLEVIDEO_RE.search((_up.urlparse(audio_url).hostname or "")):
        raise HTTPException(status_code=502, detail="Unexpected upstream host")

    upstream_headers = {}
    range_header = req.headers.get("range")
    if range_header:
        upstream_headers["Range"] = range_header

    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=10.0, read=60.0, write=10.0, pool=10.0),
        trust_env=False,
        follow_redirects=True,
    )
    try:
        upstream_req = client.build_request("GET", audio_url, headers=upstream_headers)
        upstream = await client.send(upstream_req, stream=True)
    except Exception as e:
        await client.aclose()
        logger.warning("preview-stream: upstream connect failed: %s", e)
        raise HTTPException(status_code=502, detail="Upstream audio fetch failed")

    if upstream.status_code >= 400:
        sc = upstream.status_code
        await upstream.aclose()
        await client.aclose()
        logger.warning("preview-stream: upstream status=%s url=%s", sc, url)
        raise HTTPException(status_code=502, detail="Upstream audio fetch failed")

    passthrough = {"Accept-Ranges": "bytes"}
    if "content-type" in upstream.headers:
        passthrough["Content-Type"] = upstream.headers["content-type"]
    if "content-length" in upstream.headers:
        passthrough["Content-Length"] = upstream.headers["content-length"]
    if "content-range" in upstream.headers:
        passthrough["Content-Range"] = upstream.headers["content-range"]

    async def _body():
        try:
            async for chunk in upstream.aiter_bytes(chunk_size=65536):
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        _body(),
        status_code=upstream.status_code,
        headers=passthrough,
        media_type=passthrough.get("Content-Type", "audio/mp4"),
    )


# ── Submit requests ───────────────────────────────────────────────────────────

@router.post("/request")
async def request_track(req: Request):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    username = claims.get("sub") or ""

    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    body = body or {}
    custom_title = (body.get("custom_title") or "").strip()
    filename = (body.get("filename") or "").strip()[:120]
    provider = (body.get("provider") or "youtube").strip() or "youtube"
    provider_fields: dict[str, str] = {}
    status_extra: dict = {}
    url = (body.get("url") or "").strip()
    recommendation_meta = body.get("recommendation") if isinstance(body.get("recommendation"), dict) else None
    identity_artist = str((body.get("artist") or (recommendation_meta or {}).get("artist") or "")).strip()
    identity_title = str((body.get("track") or body.get("title") or (recommendation_meta or {}).get("track") or "")).strip()
    identity_album = str((body.get("album") or (recommendation_meta or {}).get("album") or "")).strip()

    if provider == slskd.PROVIDER_ID:
        if not slskd.is_enabled():
            raise HTTPException(status_code=400, detail="Soulseek/slskd provider is not configured")
        source_ref = (body.get("sourceRef") or body.get("source_ref") or "").strip()
        try:
            ref = slskd.parse_source_ref(source_ref)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        source_username = ref["username"]
        source_file = ref["file"]
        source_filename = source_file.get("filename") or filename
        source_basename = Path(str(source_filename).replace("\\", "/")).name[:180]
        filename = filename or source_basename[:120]
        custom_title = custom_title or Path(source_basename).stem
        url = f"slskd://{source_username}/{source_basename}"
        provider_fields = {
            "SLSKD_SOURCE_REF": source_ref,
            "SLSKD_USERNAME": source_username,
            "SLSKD_FILENAME": source_basename,
        }
        status_extra = {
            "sourceType": "soulseek",
            "sourceFilename": source_basename,
            "sourceUsername": source_username,
            "downloadStatus": "queued",
            "downloadSize": source_file.get("size"),
        }
    elif provider == "youtube":
        import urllib.parse as _up
        _parsed = _up.urlparse(url)
        if _parsed.scheme not in ("http", "https") or not _parsed.netloc:
            raise HTTPException(status_code=400, detail="url must be an http/https URL")
        if not await net_safety.url_is_public_async(url):
            raise HTTPException(status_code=400, detail="url must point to a public website")
    else:
        raise HTTPException(status_code=400, detail="Provider is not available")

    private = personal_library.enabled()
    raw_identity = custom_title or Path(filename).stem
    if private:
        library_user, library_password = await nav.viewer_credentials(claims)
        if not library_user:
            raise HTTPException(409, "Link your personal Navidrome library before adding music")
        status_extra["libraryUser"] = library_user
        identity = canonicalize(artist=identity_artist, title=identity_title, raw=raw_identity)
        if identity["canonical_artist"] and identity["clean_title"]:
            try:
                async with asyncio.timeout(2.5):
                    songs = await nav.search_tracks(identity["clean_title"], user=library_user, password=library_password)
            except TimeoutError:
                songs = []
            if music_dedup.in_viewer_library(identity, songs):
                raise HTTPException(409, {
                    "message": "This song is already in your music library", "request_state": "in_library",
                })

    clean_ct = clean_youtube_title(custom_title) if custom_title else ""

    if not private:
        await asyncio.to_thread(music_dedup.rebuild_index_if_needed)
        dup = music_dedup.duplicate_lookup(artist=identity_artist, title=identity_title, raw=raw_identity)
        matched = dup.get("matched_path") or ""
        if dup["status"] in ("exact_duplicate", "possible_duplicate") and (not matched or Path(matched).exists()):
            raise HTTPException(status_code=409, detail={
                "message": "This song is already in your music library",
                "request_state": "in_library",
                "duplicate_status": dup["status"],
                "reason": dup.get("reason", ""),
                "matched_path": "" if provider == slskd.PROVIDER_ID else matched,
            })

    pending_dup = music_dedup.pending_duplicate_lookup(
        artist=identity_artist,
        title=identity_title,
        raw=raw_identity,
        url=url,
        owner=username if private else None,
    )
    if pending_dup["status"] in ("exact_duplicate", "possible_duplicate"):
        raise HTTPException(status_code=409, detail={
            "message": "This song is already queued or downloading",
            "request_state": "requested",
            "duplicate_status": pending_dup["status"],
            "reason": pending_dup.get("reason", ""),
            "matched_request_id": pending_dup.get("matched_request_id", ""),
            "matched_title": pending_dup.get("matched_title", ""),
        })

    request_identity = pending_dup.get("identity") or {}
    status_extra["requestIdentity"] = request_identity

    request_id, _ = mq.write_request_file(
        url, filename=filename, custom_title=clean_ct or custom_title, nav_user=username,
        provider=provider, provider_fields=provider_fields, status_extra=status_extra,
    )
    if recommendation_meta:
        st = mq.read_status(request_id) or {}
        safe_recommendation = {
            "id": str(recommendation_meta.get("id") or "")[:80],
            "source": str(recommendation_meta.get("source") or "")[:40],
            "reason": str(recommendation_meta.get("reason") or "")[:180],
            "section": str(recommendation_meta.get("section") or "")[:80],
            "requestType": str(recommendation_meta.get("requestType") or "")[:32],
            "artist": str(recommendation_meta.get("artist") or "")[:180],
            "album": str(recommendation_meta.get("album") or "")[:180],
            "track": str(recommendation_meta.get("track") or "")[:180],
            "previewVideoId": str(recommendation_meta.get("previewVideoId") or "")[:32],
            "user": username,
        }
        st["recommendation"] = safe_recommendation
        mq.write_status(request_id, st)
    elif any([identity_artist, identity_title, identity_album]):
        st = mq.read_status(request_id) or {}
        st["recommendation"] = {
            "artist": identity_artist[:180],
            "album": identity_album[:180],
            "track": identity_title[:180],
            "requestType": "track" if identity_title else "music",
            "user": username,
        }
        mq.write_status(request_id, st)
    logger.info("Track requested: %s by %s (id=%s provider=%s)", url[:80], username, request_id, provider)
    try:
        st = mq.read_status(request_id) or {}
        activity.link_media_request_to_queue(
            user_lists.owner_key(claims),
            kind="music",
            queue_kind="music",
            queue_item_id=request_id,
            title=st.get("title") or clean_ct or custom_title or filename,
            source_url=url,
            item={"request_id": request_id, **st},
        )
    except Exception:
        logger.debug("Request link skipped for music queue item %s", request_id, exc_info=True)
    events.publish("queue.changed", {"source": "music", "id": request_id, "status": "QUEUED", "reason": "created"})
    return JSONResponse({"request_id": request_id})


# ── Recommendations ──────────────────────────────────────────────────────────

@router.get("/recommendations")
async def music_recommendations(req: Request):
    claims = require_auth(req)
    try:
        payload = await recs.generate(claims)
    except Exception as e:
        logger.exception("music recommendations failed")
        payload = {
            "enabled": True,
            "sections": [],
            "provider": {"id": "unknown", "available": False, "message": "Recommendations are temporarily unavailable"},
            "errors": [{"scope": "recommendations", "message": "Recommendations are temporarily unavailable"}],
        }
    return JSONResponse(payload)


@router.post("/recommendations/listening")
async def music_recommendation_listening(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except ValueError as exc:
        raise HTTPException(400, "Invalid listening signal.") from exc
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid listening signal.")
    return {"recorded": recs.record_listening(recs.user_key_from_claims(claims),
                                               str(body.get("title") or ""), str(body.get("artist") or ""))}


@router.post("/recommendations/refresh")
async def music_recommendations_refresh(req: Request):
    claims = require_auth(req)
    try:
        payload = await recs.generate(claims, refresh=True)
    except Exception:
        logger.exception("music recommendation refresh failed")
        payload = {
            "enabled": True,
            "sections": [],
            "provider": {"id": "unknown", "available": False, "message": "Recommendations are temporarily unavailable"},
            "errors": [{"scope": "recommendations", "message": "Recommendations are temporarily unavailable"}],
        }
    return JSONResponse(payload)


@router.get("/recommendations/seeds")
async def music_recommendation_seeds(req: Request, q: str = "", limit: int = 8):
    claims = require_auth(req)
    q = (q or "").strip()
    limit = max(1, min(int(limit or 8), 20))
    cache_key = f"{claims.get('sub') or claims.get('jellyfin_id') or 'user'}:{q.lower()}:{limit}"
    cached = _SEED_CACHE.get(cache_key)
    if cached and time.time() - cached[0] < _SEED_CACHE_TTL_SECONDS:
        return JSONResponse({"seeds": cached[1], "cached": True})
    nav_user, nav_pass = await nav.viewer_credentials(claims)
    seeds = await recs.search_seed_candidates(q, user=nav_user, password=nav_pass, limit=limit)
    _SEED_CACHE[cache_key] = (time.time(), seeds)
    return JSONResponse({"seeds": seeds})


@router.post("/recommendations/seed")
async def music_recommendations_seed(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    seed = body.get("seed") if isinstance(body, dict) else None
    if not isinstance(seed, dict):
        raise HTTPException(status_code=400, detail="seed is required")
    payload = await recs.generate_from_seed(claims, seed, refresh=bool(body.get("refresh")))
    return JSONResponse(payload)


@router.get("/radio")
async def music_radio(req: Request, song_id: str = "", title: str = "", artist: str = "", album: str = "",
                      library: bool = False, refresh: bool = False, limit: int = 40):
    """Spotify-style "Start radio" from one song.

    New songs (never in the viewer's library) always make up the station.
    With library=true, similar songs the viewer already owns are mixed in
    roughly one for one, so the radio plays straight away while previews load.
    """
    claims = require_auth(req)
    limit = max(5, min(int(limit or 40), 60))
    song_id = (song_id or "").strip()
    seed = {"title": title.strip(), "artist": artist.strip(), "album": album.strip()}
    owned: list[dict] = []
    if song_id or seed["title"] or seed["artist"]:
        nav_user, nav_pass = await nav.viewer_credentials(claims)
        if song_id and not seed["artist"]:
            resp = await nav._get("/rest/getSong.view", {"id": song_id}, user=nav_user, password=nav_pass, timeout=4.0)
            raw = resp.get("song") if isinstance(resp, dict) else None
            if isinstance(raw, dict):
                song = nav._song_public(raw)
                seed = {"title": song.get("title") or "", "artist": song.get("artist") or "", "album": song.get("album") or ""}
        if library:
            from app.services.music import autoplay
            try:
                similar = await autoplay.similar_songs(song_id, limit=max(5, limit // 2), exclude={song_id} if song_id else set(),
                                                       title=seed["title"], artist=seed["artist"], album=seed["album"],
                                                       user=nav_user, password=nav_pass)
                owned = [{**row, "radioKind": "library"} for row in similar.get("items") or []]
            except Exception:
                logger.exception("radio library songs failed")
    if not seed["artist"]:
        raise HTTPException(status_code=400, detail="Choose a song with an artist to start a radio")
    fresh = await recs.generate_radio(claims, seed, limit=limit if not library else max(5, limit - len(owned)), refresh=refresh)
    new_items = [{**row, "radioKind": "new"} for row in fresh.get("items") or []]
    items: list[dict] = []
    # Interleave so a mixed station alternates library songs and new finds.
    for i in range(max(len(owned), len(new_items))):
        if i < len(new_items):
            items.append(new_items[i])
        if i < len(owned):
            items.append(owned[i])
    return JSONResponse({
        "seed": {"id": song_id, **seed},
        "includeLibrary": bool(library),
        "items": items[:limit],
        "newCount": len(new_items),
        "libraryCount": len(owned),
        "errors": fresh.get("errors") or [],
    })


@router.get("/recommendations/playlist/{playlist_id}")
async def music_recommendations_playlist(req: Request, playlist_id: str, refresh: bool = False):
    claims = require_auth(req)
    nav_user, nav_pass = await nav.viewer_credentials(claims)
    playlist = await nav.playlist_detail(playlist_id, user=nav_user, password=nav_pass)
    if not playlist:
        raise HTTPException(status_code=404, detail="Playlist not found")
    return JSONResponse(await recs.generate_from_playlist(claims, playlist, refresh=refresh))


@router.post("/recommendations/{recommendation_id}/feedback")
async def music_recommendation_feedback(req: Request, recommendation_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    action = (body or {}).get("action") or ""
    user_key = recs.user_key_from_claims(claims)
    payload = await recs.generate(claims)
    item = recs.find_item_for_user(user_key, payload, recommendation_id)
    if not item:
        raise HTTPException(status_code=404, detail="Recommendation not found")
    try:
        entry = recs.record_feedback(user_key, item, action)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return JSONResponse({"ok": True, "feedback": entry})


@router.get("/recommendations/{recommendation_id}/preview")
async def music_recommendation_preview(req: Request, recommendation_id: str):
    claims = require_auth(req)
    user_key = recs.user_key_from_claims(claims)
    payload = await recs.generate(claims)
    item = recs.find_item_for_user(user_key, payload, recommendation_id)
    if not item:
        raise HTTPException(status_code=404, detail="Recommendation not found")
    return JSONResponse({"preview": recs.preview_state_for_item(item)})


@router.post("/recommendations/{recommendation_id}/preview/search")
async def music_recommendation_preview_search(req: Request, recommendation_id: str):
    claims = require_auth(req)
    user_key = recs.user_key_from_claims(claims)
    payload = await recs.generate(claims)
    item = recs.find_item_for_user(user_key, payload, recommendation_id)
    if not item:
        raise HTTPException(status_code=404, detail="Recommendation not found")
    if item.get("type") != "track":
        raise HTTPException(status_code=400, detail="Only track recommendations support previews")
    preview = await recs.lookup_preview(item, force=True)
    return JSONResponse({"preview": preview})


@router.post("/recommendations/{recommendation_id}/preview/select")
async def music_recommendation_preview_select(req: Request, recommendation_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    result = (body or {}).get("result")
    if not isinstance(result, dict):
        raise HTTPException(status_code=400, detail="result is required")
    payload = await recs.generate(claims)
    item = recs.find_item_for_user(recs.user_key_from_claims(claims), payload, recommendation_id)
    if not item:
        raise HTTPException(status_code=404, detail="Recommendation not found")
    if item.get("type") != "track":
        raise HTTPException(status_code=400, detail="Only track recommendations support previews")
    preview = recs.confirm_preview(item, result)
    return JSONResponse({"preview": preview})


def _csv_key(artist: str, title: str) -> tuple[str, str]:
    return (" ".join(str(artist or "").lower().split()), " ".join(str(title or "").lower().split()))


async def _classify_csv(content: bytes, exclude: set[tuple[str, str]] | None = None):
    """Split a playlist CSV into (playlist_tracks, to_download, skipped).

    Nothing is written. Tracks in `exclude` (artist, title) are kept in the
    playlist but not downloaded, because the person said they already have
    them (for example a Navidrome song the local index doesn't know about).
    """
    exclude = exclude or set()
    # Normalize common Spotify and playlist-converter exports before queueing.
    # Match selection belongs in the sequential worker so a large playlist
    # cannot launch hundreds of yt-dlp subprocesses during one HTTP request.
    try:
        parsed_tracks = csv_import.parse_tracks(content)
    except Exception:
        parsed_tracks = []

    if not parsed_tracks:
        raise HTTPException(
            status_code=400,
            detail="CSV must contain a song/title/track column with at least one track",
        )

    skipped: list[dict] = []
    await asyncio.to_thread(music_dedup.rebuild_index_if_needed)
    pending = music_dedup.pending_identities()
    accepted: list[dict] = []
    playlist_tracks: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for track in parsed_tracks:
        a, t = str(track.get("artist") or ""), str(track.get("title") or "")
        identity = music_dedup.duplicate_lookup(artist=a, title=t)
        queued = music_dedup.pending_duplicate_lookup(artist=a, title=t, pending=pending)
        canonical = identity.get("identity") or queued.get("identity") or {}
        song_key = (str(canonical.get("canonical_artist") or ""), str(canonical.get("canonical_title") or ""))
        if song_key in seen:
            skipped.append({"artist": a, "title": t, "reason": "Duplicate entry in this playlist", "duplicate_status": "exact_duplicate"})
            continue
        seen.add(song_key)
        playlist_track = {**track, "download": "1"}
        matched_path = str(identity.get("matched_path") or "")
        if _csv_key(a, t) in exclude:
            skipped.append({"artist": a, "title": t, "reason": "Already in your music library", "duplicate_status": "exact_duplicate"})
            playlist_track["download"] = "0"
        elif not personal_library.enabled() and identity["status"] in ("exact_duplicate", "possible_duplicate") and (not matched_path or Path(matched_path).exists()):
            skipped.append({"artist": a, "title": t, "reason": "Already in your music library", "duplicate_status": identity["status"]})
            playlist_track["download"] = "0"
        elif not personal_library.enabled() and queued["status"] in ("exact_duplicate", "possible_duplicate"):
            skipped.append({"artist": a, "title": t, "reason": "Already queued or downloading", "duplicate_status": queued["status"]})
            playlist_track["download"] = "0"
        else:
            accepted.append(playlist_track)
        playlist_tracks.append(playlist_track)
    return playlist_tracks, accepted, skipped


def _parse_exclude(raw: Optional[str]) -> set[tuple[str, str]]:
    if not raw:
        return set()
    try:
        rows = json.loads(raw)
    except ValueError:
        raise HTTPException(status_code=400, detail="exclude must be a JSON list")
    if not isinstance(rows, list):
        raise HTTPException(status_code=400, detail="exclude must be a JSON list")
    return {_csv_key(r.get("artist", ""), r.get("title", "")) for r in rows[:5000] if isinstance(r, dict)}


@router.post("/requests/csv/preview")
async def preview_csv(req: Request, file: UploadFile = File(...)):
    """What an import would do, without queueing or creating anything."""
    require_auth(req)
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="empty file")
    playlist_tracks, accepted, skipped = await _classify_csv(content)
    return JSONResponse({
        "ok": True,
        "tracks": [{"artist": t.get("artist", ""), "title": t.get("title", ""), "album": t.get("album", ""),
                    "download": t.get("download") == "1"} for t in playlist_tracks],
        "to_download": len(accepted),
        "skipped": skipped,
    })


@router.post("/requests/csv")
async def upload_csv(
    req: Request,
    file: UploadFile = File(...),
    playlist_name: str = Form("Uploaded CSV Playlist"),
    make_navidrome_playlist: Optional[str] = Form(None),
    exclude: Optional[str] = Form(None),
    existing_playlist_id: str = Form(""),
):
    claims = require_auth(req)
    jellyfin_id = claims.get("jellyfin_id") or ""
    username = claims.get("sub") or ""

    mq.ensure_dirs()
    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="empty file")

    nav_user = nav_pass = ""
    if jellyfin_id:
        creds = get_credentials(jellyfin_id)
        if creds:
            nav_user, nav_pass = creds

    if personal_library.enabled():
        nav_user, nav_pass = await nav.viewer_credentials(claims)
        if not nav_user:
            raise HTTPException(409, "Link your personal Navidrome library before importing playlists")

    existing_playlist_id = existing_playlist_id.strip()
    if existing_playlist_id:
        if not nav_user or not nav_pass:
            raise HTTPException(409, "Link your Navidrome account before adding to a playlist")
        target = await nav.playlist_detail(existing_playlist_id, user=nav_user, password=nav_pass)
        if not target or str(target.get("owner") or "").casefold() != nav_user.casefold():
            raise HTTPException(403, "Only the playlist owner can add songs")

    rid = f"csv_{secrets.token_hex(6)}"
    pl_name = mq.safe_playlist_name(playlist_name)
    dirs = mq._dirs()

    playlist_tracks, accepted, skipped = await _classify_csv(content, _parse_exclude(exclude))

    content = csv_import.serialize_tracks(playlist_tracks)

    csv_path = dirs["uploads"] / f"{rid}.csv"
    csv_path.write_bytes(content)

    req_line = f"CSV:{csv_path}:{pl_name}\n"
    req_file = dirs["inbox"] / f"{rid}.txt"

    if nav_user and nav_pass:
        want_nd = bool(existing_playlist_id) or (make_navidrome_playlist or "").strip() in ("1", "true", "on", "yes", "")
        if want_nd:
            cred_fp = dirs["uploads"] / f"{rid}.nav.json"
            cred_fp.write_text(json.dumps({"nav_user": nav_user, "nav_pass": nav_pass, "playlist_id": existing_playlist_id}), encoding="utf-8")
            os.chmod(str(cred_fp), 0o600)

    mq.write_initial_status(
        rid,
        req_line.strip(),
        title=pl_name,
        nav_user=username,
        extra={
            "pendingTracks": [
                {"artist": track["artist"], "title": track["title"]}
                for track in accepted
            ],
            "playlistTrackCount": len(playlist_tracks),
            "csvTrackTotal": len(accepted),
            "libraryUser": nav_user if personal_library.enabled() else "",
        },
    )
    tmp = req_file.with_suffix(".tmp")
    tmp.write_text(req_line, encoding="utf-8")
    tmp.replace(req_file)
    logger.info("CSV uploaded: %s (%d bytes) by %s, skipped=%d", pl_name, len(content), username, len(skipped))
    queued = len(accepted)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": "QUEUED", "reason": "csv_created"})
    return JSONResponse({
        "ok": True, "request_id": rid, "playlist_name": pl_name,
        "nav_user": username, "queued_count": queued, "queued": queued, "skipped": skipped,
    })


# ── Queue management ──────────────────────────────────────────────────────────

@router.get("/queue")
def music_queue(req: Request):
    claims = require_auth(req)
    private = personal_library.enabled()
    username = claims.get("sub") or ""

    def mine(status: dict) -> bool:
        return not private or status.get("nav_user") == username
    mq.ensure_dirs()
    dirs = mq._dirs()

    cur = mq.read_current_processing()
    cur_rid = (cur.get("request_id") or "").strip()

    priority: list[str] = []
    try:
        pf = dirs["inbox"] / "priority.json"
        if pf.exists():
            priority = json.loads(pf.read_text())
    except Exception:
        pass

    def sort_key(fp: Path):
        stem = fp.stem
        try:
            return (0, priority.index(stem), fp.name)
        except ValueError:
            return (1, 0, fp.name)

    queued = []
    for fp in sorted(dirs["inbox"].glob("*.txt"), key=sort_key):
        rid = fp.stem
        if rid == cur_rid:
            continue
        status = mq.read_status(rid)
        if mine(status):
            queued.append(mq.to_item(rid, "QUEUED", fp.stat().st_mtime, status))

    for fp in sorted(dirs["paused"].glob("*.txt"), key=lambda p: p.stat().st_mtime):
        status = mq.read_status(fp.stem)
        if mine(status):
            queued.append(mq.to_item(fp.stem, "PAUSED", fp.stat().st_mtime, status))

    processing = None
    if cur_rid:
        inbox_fp = dirs["inbox"] / f"{cur_rid}.txt"
        mtime = inbox_fp.stat().st_mtime if inbox_fp.exists() else None
        status = mq.read_status(cur_rid)
        if mine(status):
            processing = mq.to_item(cur_rid, "PROCESSING", mtime, status)

    history = []
    for fp in sorted(dirs["status"].glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True):
        try:
            st = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        if not mine(st) or (st.get("status") or "") not in ("DONE", "IMPORTED", "FAILED", "RETRY_LATER"):
            continue
        rid = st.get("request_id") or fp.stem
        history.append(mq.to_item(rid, st["status"], fp.stat().st_mtime, st))
        if len(history) == 50:
            break

    return JSONResponse({
        "worker": {"running": bool(processing)},
        "processing": processing,
        "queued": queued,
        "history": history,
    })


_csv_review_lock = asyncio.Lock()


async def _csv_review_data(request_id: str, claims: dict):
    from app.services.music import worker

    row = mq.read_status(_validate_rid(request_id))
    if (not request_id.startswith("csv_") or not row or not row.get("nav_user")
            or row["nav_user"] != claims.get("sub")):
        raise HTTPException(404, "Playlist import not found")
    if row.get("status") not in ("DONE", "IMPORTED", "FAILED"):
        raise HTTPException(409, "Review is available when the import finishes")
    try:
        tracks = csv_import.parse_tracks((mq._dirs()["uploads"] / f"{request_id}.csv").read_bytes())
    except OSError as exc:
        raise HTTPException(404, "The CSV for this import is no longer available") from exc
    playlist = row.get("csvPlaylist") or {}
    review = row.get("csvReview")
    if not isinstance(review, dict):
        missing = set(playlist.get("missing") or ())
        review = {str(i): "Could not add this track to the playlist" for i, track in enumerate(tracks)
                  if worker._csv_track_label(track) in missing}
        if not review and (row.get("csvFailed") or playlist.get("error")):
            user, password = await nav.viewer_credentials(claims)
            if not user:
                raise HTTPException(409, "Link your Navidrome library to review this import")
            ids, _ = await worker._resolve_navidrome_playlist_ids(tracks, user, password)
            if playlist.get("playlistId"):
                current = await nav.playlist_detail(playlist["playlistId"], user=user, password=password)
                if not current:
                    raise HTTPException(502, "Could not read the imported playlist")
                added = {str(song["id"]) for song in current.get("tracks", [])}
            else:
                added = set(ids) - {""}
            review = {str(i): "No matching track in the imported playlist" for i, track_id in enumerate(ids)
                      if track_id not in added}
    return row, tracks, playlist, review


@router.get("/queue/{request_id}/csv-review")
async def csv_review(req: Request, request_id: str):
    row, tracks, playlist, review = await _csv_review_data(request_id, require_auth(req))
    resolved = row.get("csvReviewResolved") or {}
    title = row.get("title") or row.get("url", "").split(":", 2)[-1] or "Imported playlist"
    return {
        "title": title,
        "playlist_id": playlist.get("playlistId") or "",
        "items": [
            {**tracks[int(index)], "index": int(index), "reason": reason, "resolved": index in resolved}
            for index, reason in review.items()
            if index.isdecimal() and int(index) < len(tracks)
        ],
    }


@router.post("/queue/{request_id}/csv-review/{index}")
async def resolve_csv_review(req: Request, request_id: str, index: int):
    claims = require_auth(req)
    body = await req.json()
    track_id = body.get("track_id") if isinstance(body, dict) else None
    if not isinstance(track_id, str) or not 1 <= len(track_id) <= 128:
        raise HTTPException(400, "Choose a song from your library")
    async with _csv_review_lock:
        row, _, playlist, review = await _csv_review_data(request_id, claims)
        key = str(index)
        if key not in review:
            raise HTTPException(404, "Track not found in this review")
        resolved = row.get("csvReviewResolved") or {}
        if key in resolved:
            return {"ok": True}
        user, password = await nav.viewer_credentials(claims)
        if not user:
            raise HTTPException(409, "Link your Navidrome library before adding tracks")
        result = await nav._get("/rest/getSong.view", {"id": track_id}, user=user, password=password)
        if result.get("song", {}).get("id") != track_id:
            raise HTTPException(404, "This song is unavailable in your library")
        if playlist_id := playlist.get("playlistId"):
            current = await nav.playlist_detail(playlist_id, user=user, password=password)
            if not current or str(current.get("owner") or "").casefold() != user.casefold():
                raise HTTPException(409, "The original playlist is no longer editable")
            if not any(str(song.get("id")) == track_id for song in current.get("tracks", [])):
                if not await nav.update_playlist(playlist_id, add_track_ids=[track_id], user=user, password=password):
                    raise HTTPException(502, "Navidrome could not add the song")
        mq.write_status(request_id, {**row, "csvReview": review,
                                     "csvReviewResolved": {**resolved, key: track_id}, "updated_at": time.time()})
        events.publish("queue.changed", {"source": "music", "id": request_id, "reason": "csv_review_resolved"})
    return {"ok": True}


def request_audio_path(request_id: str, claims: dict) -> Path:
    request_id = _validate_rid(request_id)
    dirs = mq._dirs()
    st = mq.read_status(request_id)
    private = personal_library.enabled()
    if private and (not st or st.get("nav_user") != claims.get("sub")):
        raise HTTPException(status_code=404, detail="Request not found")
    request_exists = bool(st)
    if not request_exists:
        for folder in ("inbox", "done", "failed", "retry", "archive"):
            if (dirs[folder] / f"{request_id}.txt").exists():
                request_exists = True
                break
    if not request_exists:
        logger.info("music preview unavailable: request not found id=%s", request_id)
        raise HTTPException(status_code=404, detail="Request not found")

    candidate = mq.preview_audio_path(request_id, st or {})
    if not candidate:
        logger.info("music preview unavailable: no local audio id=%s", request_id)
        raise HTTPException(status_code=404, detail="Preview is not available yet")

    try:
        resolved = candidate.resolve()
    except Exception:
        logger.warning("music preview rejected: path resolve failed id=%s", request_id)
        raise HTTPException(status_code=404, detail="Preview is not available yet")

    roots = _preview_safe_roots()
    if private and st.get("libraryUser"):
        roots.append(personal_library.folder_for(st["libraryUser"]))
    if not any(_is_under(resolved, root) for root in roots):
        logger.warning("music preview rejected: unsafe path id=%s", request_id)
        raise HTTPException(status_code=403, detail="Preview path is not allowed")

    if resolved.suffix.lower() not in _AUDIO_CONTENT_TYPES:
        logger.info("music preview unavailable: unsupported type id=%s suffix=%s", request_id, resolved.suffix.lower())
        raise HTTPException(status_code=404, detail="Preview is not available yet")

    return resolved


@router.get("/preview/{request_id}")
def music_preview(req: Request, request_id: str):
    resolved = request_audio_path(request_id, _require_preview_auth(req))
    logger.info("music preview streaming id=%s range=%s", request_id, bool(req.headers.get("range")))
    return _stream_file_range(resolved, req.headers.get("range") or "")


@router.get("/duplicates")
def music_duplicates(req: Request, limit: int = 50, refresh: bool = False, cached_only: bool = False):
    require_auth(req)
    if refresh:
        music_dupes.start_background_scan()
        cached_only = True
    groups = music_dupes.duplicate_groups(limit, refresh=False, cached_only=cached_only)
    return JSONResponse({"groups": groups, "cache": music_dupes.cache_info()})


@router.get("/library/search")
def music_library_search(req: Request, q: str = "", limit: int = 40, refresh: bool = False):
    require_auth(req)
    if personal_library.enabled():
        # The desktop library enriches Navidrome results with this legacy
        # filesystem index. It is server-wide and must never enter a personal view.
        return JSONResponse({"items": []})
    return JSONResponse({"items": music_dupes.library_search(q, limit, refresh=refresh), "cache": music_dupes.cache_info()})


@router.get("/library/{file_id}/preview")
def music_library_preview(req: Request, file_id: str):
    claims = _require_preview_auth(req)
    if personal_library.enabled() and claims.get("role") != "admin":
        raise HTTPException(status_code=404, detail="Library file not found")
    path = music_dupes.resolve_file_id(file_id)
    if not path:
        raise HTTPException(status_code=404, detail="Library file not found")
    return _stream_file_range(path, req.headers.get("range") or "")


@router.get("/library/{file_id}/cover")
def music_library_cover(req: Request, file_id: str):
    claims = _require_preview_auth(req)
    if personal_library.enabled() and claims.get("role") != "admin":
        raise HTTPException(status_code=404, detail="Library file not found")
    try:
        data, mime, source = music_dupes.cover_blob_for_file(file_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return StreamingResponse(iter([data]), media_type=mime, headers={"X-Cover-Source": source})


@router.get("/library/cover-cache/{cover_hash}")
def music_library_cover_cache(req: Request, cover_hash: str, file_id: str = ""):
    claims = _require_preview_auth(req)
    if personal_library.enabled() and claims.get("role") != "admin":
        raise HTTPException(status_code=404, detail="Library file not found")
    try:
        data, mime, source = music_dupes.cover_blob_for_hash(cover_hash, file_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    return StreamingResponse(iter([data]), media_type=mime, headers={"X-Cover-Source": source})


@router.post("/library/{file_id}/repair")
async def music_library_repair(req: Request, file_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        result = music_dupes.queue_repair(file_id, title=str((body or {}).get("title") or "").strip())
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except FileExistsError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Music repair queued", result.get("title") or file_id, "ok")
    return JSONResponse(result)


@router.get("/library/{file_id}/repair")
def music_library_repair_status(req: Request, file_id: str):
    require_auth(req)
    return JSONResponse(music_dupes.repair_status(file_id))


@router.post("/library/{file_id}/metadata")
async def music_library_metadata(req: Request, file_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    artist = str((body or {}).get("artist") or "").strip()
    title = str((body or {}).get("title") or (body or {}).get("track") or "").strip()
    album = str((body or {}).get("album") or "").strip()
    try:
        result = await music_dupes.update_track_metadata(file_id, artist=artist, title=title, album=album)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Library metadata updated", result.get("item", {}).get("filename") or file_id, "ok")
    return JSONResponse(result)


@router.delete("/library/navidrome/{song_id}")
async def music_library_delete_song(req: Request, song_id: str):
    from app.services.music.library_removal import remove_song
    claims = require_auth(req)
    result = await remove_song(song_id, claims)
    activity.log_event(user_lists.owner_key(claims), "music", "Library song moved to quarantine", result.get("filename") or song_id, "warn")
    return JSONResponse(result)


@router.delete("/library/by-path")
async def music_library_delete_by_path(req: Request, path: str = ""):
    """Remove a Navidrome song PiMedia hasn't indexed, by its library path."""
    claims = require_admin(req)
    try:
        result = music_dupes.quarantine_library_path(path)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Library song moved to quarantine", result.get("filename") or path, "warn")
    from app.services.music.library_removal import rescan_after_removal
    return JSONResponse(await rescan_after_removal(result))


@router.delete("/library/{file_id}")
async def music_library_delete(req: Request, file_id: str):
    # Shared library: same rule as quarantining a duplicate.
    claims = require_admin(req)
    try:
        result = music_dupes.quarantine_duplicate(file_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Library song moved to quarantine", result.get("filename") or file_id, "warn")
    from app.services.music.library_removal import rescan_after_removal
    return JSONResponse(await rescan_after_removal(result))


@router.get("/library/cover-issues")
def music_library_cover_issues(req: Request, limit: int = 80, refresh: bool = False, include_ignored: bool = False):
    require_auth(req)
    return JSONResponse(music_dupes.cover_issues(limit, refresh=refresh, include_ignored=include_ignored))


@router.get("/library/artwork/history")
def music_library_artwork_history(req: Request, limit: int = 12):
    require_auth(req)
    return JSONResponse(music_dupes.artwork_history(limit=limit))


@router.post("/library/cover-issues/repair-all")
async def music_library_cover_issues_repair_all(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        body = {}
    limit = int((body or {}).get("limit") or 20)
    dry_run = bool((body or {}).get("dry_run") or (body or {}).get("dryRun") or False)
    result = await music_dupes.repair_cover_issues_bulk(limit=limit, dry_run=dry_run)
    activity.log_event(
        user_lists.owner_key(claims),
        "music",
        "Music repair all requested",
        f"{result.get('queued') or 0} queued, {result.get('updated') or 0} updated, {result.get('failed') or 0} failed",
        "ok" if not result.get("failed") else "warn",
    )
    return JSONResponse(result)


@router.post("/library/cover-issues/ignore")
async def music_library_cover_issue_ignore(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    issue_id = str((body or {}).get("id") or "").strip()
    ignored = bool((body or {}).get("ignored", True))
    try:
        return JSONResponse(music_dupes.set_cover_issue_ignored(issue_id, ignored))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/library/artwork/search")
async def music_library_artwork_search(req: Request, q: str = "", limit: int = 8):
    require_auth(req)
    try:
        return JSONResponse(await music_dupes.search_artwork(q, limit=limit))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/library/artwork/apply")
async def music_library_artwork_apply(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    image_url = str((body or {}).get("image_url") or (body or {}).get("imageUrl") or "").strip()
    target_file_ids_raw = (body or {}).get("target_file_ids") or (body or {}).get("targetFileIds") or []
    target_file_ids = [str(v).strip() for v in target_file_ids_raw if str(v).strip()] if isinstance(target_file_ids_raw, list) else []
    album = (body or {}).get("album") if isinstance((body or {}).get("album"), dict) else {}
    apply_scope = str((body or {}).get("apply_scope") or (body or {}).get("applyScope") or "").strip()
    artist_hint = str((body or {}).get("artist_hint") or (body or {}).get("artistHint") or "").strip()
    title_hint = str((body or {}).get("title_hint") or (body or {}).get("titleHint") or "").strip()
    album_hint = str((body or {}).get("album_hint") or (body or {}).get("albumHint") or "").strip()
    try:
        result = music_dupes.queue_artwork_url(
            image_url,
            target_file_ids,
            album=album,
            apply_scope=apply_scope,
            artist_hint=artist_hint,
            title_hint=title_hint,
            album_hint=album_hint,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Manual artwork update started", result.get("job_id") or "", "info")
    return JSONResponse(result)


@router.post("/library/album/normalize")
async def music_library_album_normalize(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    artist = str((body or {}).get("artist") or "").strip()
    target_album = str((body or {}).get("target_album") or (body or {}).get("targetAlbum") or "").strip()
    variants_raw = (body or {}).get("variants") or []
    variants = [str(v).strip() for v in variants_raw if str(v).strip()] if isinstance(variants_raw, list) else []
    try:
        result = await music_dupes.normalize_album_tags(artist, variants, target_album)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Album tags normalized", result.get("targetAlbum") or target_album, "ok")
    return JSONResponse(result)


@router.post("/library/album/cover")
async def music_library_album_cover(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    source_file_id = str((body or {}).get("source_file_id") or (body or {}).get("sourceFileId") or "").strip()
    target_file_ids_raw = (body or {}).get("target_file_ids") or (body or {}).get("targetFileIds") or []
    target_file_ids = [str(v).strip() for v in target_file_ids_raw if str(v).strip()] if isinstance(target_file_ids_raw, list) else []
    try:
        result = await music_dupes.apply_album_cover(source_file_id, target_file_ids)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Album cover unified", f"{result.get('updated') or 0} tracks", "ok")
    return JSONResponse(result)


@router.get("/duplicates/{file_id}/preview")
def music_duplicate_preview(req: Request, file_id: str):
    _require_preview_auth(req)
    path = music_dupes.resolve_file_id(file_id)
    if not path:
        raise HTTPException(status_code=404, detail="Duplicate file not found")
    return _stream_file_range(path, req.headers.get("range") or "")


@router.post("/duplicates/{file_id}/quarantine")
async def music_duplicate_quarantine(req: Request, file_id: str):
    claims = require_admin(req)
    try:
        result = music_dupes.quarantine_duplicate(file_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    try:
        from app.services.media import navidrome as nav
        asyncio.create_task(nav.start_scan())
    except Exception:
        pass
    activity.log_event(user_lists.owner_key(claims), "duplicates", "Duplicate song quarantined", result.get("filename") or file_id, "warn")
    return JSONResponse(result)


@router.post("/duplicates/{file_id}/repair")
async def music_duplicate_repair(req: Request, file_id: str):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        result = music_dupes.queue_repair(file_id, title=str((body or {}).get("title") or "").strip())
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except FileExistsError as e:
        raise HTTPException(status_code=409, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "music", "Duplicate song repair queued", result.get("title") or file_id, "ok")
    return JSONResponse(result)


@router.get("/duplicates/{file_id}/repair")
def music_duplicate_repair_status(req: Request, file_id: str):
    require_auth(req)
    return JSONResponse(music_dupes.repair_status(file_id))


@router.get("/quarantine")
def music_quarantine(req: Request):
    require_admin(req)
    items = music_dupes.quarantine_items()
    return JSONResponse({"items": items, "count": len(items)})


@router.delete("/quarantine/{file_id}")
def music_quarantine_delete(req: Request, file_id: str):
    claims = require_admin(req)
    try:
        result = music_dupes.delete_quarantine_file(file_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    activity.log_event(user_lists.owner_key(claims), "duplicates", "Quarantined song deleted", result.get("filename") or file_id, "warn")
    return JSONResponse(result)


@router.delete("/quarantine")
def music_quarantine_empty(req: Request):
    claims = require_admin(req)
    result = music_dupes.empty_quarantine()
    activity.log_event(user_lists.owner_key(claims), "duplicates", "Music quarantine emptied", f"{result.get('deleted', result.get('count', 0))} files", "warn")
    return JSONResponse(result)


@router.get("/repair/{request_id}")
def music_repair_info(req: Request, request_id: str):
    require_auth(req)
    request_id = _validate_rid(request_id)
    st = mq.read_status(request_id)
    staging_dir = mq._dirs()["staging"] / request_id
    files = []
    if staging_dir.exists():
        for p in staging_dir.rglob("*"):
            if p.is_file() and p.suffix.lower() in _AUDIO_CONTENT_TYPES:
                files.append({"name": p.name, "size": p.stat().st_size})
    library_files = []
    imported_paths = st.get("imported_paths") if isinstance(st, dict) else []
    if isinstance(imported_paths, list):
        for raw in imported_paths:
            try:
                p = Path(str(raw))
                if p.is_file() and p.suffix.lower() in _REPAIR_LIBRARY_EXTS:
                    library_files.append({"name": p.name, "size": p.stat().st_size})
            except Exception:
                pass
    return JSONResponse({
        "request_id": request_id,
        "status": st,
        "staging_files": files,
        "library_files": library_files,
        "can_rerun_beets": bool(files or library_files),
        "repair_mode": "staging" if files else ("library" if library_files else "unavailable"),
    })


@router.post("/repair/{request_id}")
async def music_repair(req: Request, request_id: str):
    require_auth(req)
    request_id = _validate_rid(request_id)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        result = await music_worker.repair_request(
            request_id,
            title=str((body or {}).get("title") or "").strip(),
            rerun_beets=bool((body or {}).get("rerun_beets", True)),
        )
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=409, detail=str(e))
    return JSONResponse(result)


@router.get("/recent")
def music_recent(req: Request):
    require_auth(req)
    mq.ensure_dirs()
    items = []
    for fp in sorted(mq._dirs()["status"].glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:25]:
        try:
            st = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        rid = st.get("request_id") or fp.stem
        import_path = mq.derive_import_path(st)
        title = (st.get("title") or "").strip()
        if not title and import_path:
            title = re.sub(r'^[0-9]+\s+', '', re.sub(r'\.mp3$', '', Path(import_path).name, flags=re.I)).strip()
        items.append({
            "request_id": rid, "status": st.get("status") or "",
            "message": st.get("message") or "", "import_path": import_path or "",
            "title": title, "updated_at": st.get("updated_at"),
            "nav_user": st.get("nav_user") or "", "type": "MUSIC",
        })
    return JSONResponse({"items": items})


@router.get("/queue/{request_id}/progress")
def music_download_progress(req: Request, request_id: str):
    claims = require_auth(req)
    row = mq.read_status(_validate_rid(request_id))
    if not isinstance(row, dict) or not row:
        raise HTTPException(404, "Download not found")
    owner = str(row.get("nav_user") or "").casefold()
    if claims.get("role") != "admin" and (not owner or owner != str(claims.get("sub") or "").casefold()):
        raise HTTPException(404, "Download not found")
    status = row.get("status")
    phase = row.get("downloadStatus")
    percent = row.get("downloadPercent")
    if status in ("DONE", "IMPORTED"):
        state = "done"
    elif phase == "cancelled":
        state = "cancelled"
    elif status in ("FAILED", "RETRY_LATER"):
        state = "failed"
    elif status == "PAUSED":
        state = "paused"
    elif status == "PROCESSING":
        state = "importing" if phase in ("converting", "tagging", "importing") else "active"
    else:
        state = "queued"
    percent = min(100, max(0, percent)) if isinstance(percent, (int, float)) and isfinite(percent) else 0
    return JSONResponse({"state": state, "percent": percent}, headers={"Cache-Control": "no-store"})


@router.get("/status")
def music_status(req: Request, request_id: str = ""):
    require_auth(req)
    request_id = _validate_rid(request_id)

    dirs = mq._dirs()
    st_json = mq.read_status(request_id)
    import_path = mq.derive_import_path(st_json)

    def base(status: str, path: Optional[Path] = None) -> dict:
        return {
            "status": status, "path": str(path) if path else None,
            "import_path": import_path, "worker_status": st_json.get("status"),
            "worker_message": st_json.get("message"), "title": st_json.get("title") or "",
        }

    done = dirs["done"] / f"{request_id}.txt"
    failed = dirs["failed"] / f"{request_id}.txt"
    retry = dirs["retry"] / f"{request_id}.txt"
    inbox = dirs["inbox"] / f"{request_id}.txt"

    if done.exists():
        return JSONResponse(base("DONE", done))
    if failed.exists():
        return JSONResponse(base("FAILED", failed))
    if retry.exists():
        return JSONResponse(base("RETRY_LATER", retry))
    if inbox.exists():
        s = (st_json.get("status") or "") == "PROCESSING"
        return JSONResponse(base("PROCESSING" if s else "QUEUED", inbox))
    if st_json:
        st = st_json.get("status") or "UNKNOWN"
        if st in ("RETRY_LATER", "DONE", "FAILED"):
            return JSONResponse(base(st))
    return JSONResponse(base("UNKNOWN"))


@router.get("/seen")
def music_seen(req: Request):
    require_auth(req)
    mq.ensure_dirs()
    seen: set[str] = set()
    for fp in mq._dirs()["status"].glob("*.json"):
        try:
            st = json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            continue
        if (st.get("status") or "").upper() != "DONE":
            continue
        import_path = mq.derive_import_path(st)
        if not (import_path and Path(import_path).exists()):
            continue
        yt_id = (st.get("youtube_id") or "").strip()
        if not yt_id:
            yt_id = mq.extract_youtube_id(st.get("url") or "")
        if yt_id:
            seen.add(yt_id)
    return JSONResponse({"seen": sorted(seen)})


@router.get("/health")
def music_health(req: Request):
    require_auth(req)
    mq.ensure_dirs()
    dirs = mq._dirs()
    settings = __import__("app.config", fromlist=["get_settings"]).get_settings()
    target = str(settings.final_music_dir) if settings.final_music_dir.exists() else "/"
    du = shutil.disk_usage(target)
    used_pct = round((du.used / du.total) * 100, 2) if du.total else 0.0
    return JSONResponse({
        "ok": True,
        "busy": (dirs["base"] / "current.json").exists(),
        "inbox_count": len(list(dirs["inbox"].glob("*.txt"))),
        "retry_count": len(list(dirs["retry"].glob("*.txt"))),
        "disk": {
            "path": target,
            "total_gb": round(du.total / 1e9, 1),
            "used_gb": round(du.used / 1e9, 1),
            "free_gb": round(du.free / 1e9, 1),
            "used_pct": used_pct,
        },
    })


@router.post("/queue/cancel")
async def cancel_request(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    # Accept both `request_id` (canonical) and `id` (frontend alias)
    rid = _validate_rid((body or {}).get("request_id") or (body or {}).get("id") or "")

    dirs = mq._dirs()
    cur = mq.read_current_processing()
    if (cur.get("request_id") or "").strip() == rid:
        # Stop the running download; the worker moves it to failed/.
        if not music_worker.stop_current(rid, "cancel"):
            raise HTTPException(status_code=409, detail="It is finishing up. Try again in a few seconds.")
        events.publish("queue.changed", {"source": "music", "id": rid, "status": "FAILED", "reason": "cancelled"})
        return JSONResponse({"ok": True, "request_id": rid, "action": "cancelled"})

    # Find which lifecycle folder owns this request.
    location = None
    for folder in ("inbox", "paused", "failed", "retry", "done", "archive"):
        candidate = dirs[folder] / f"{rid}.txt"
        if candidate.exists():
            location = (folder, candidate)
            break
    if location is None:
        raise HTTPException(status_code=404, detail="Request not found")

    folder, src = location
    if folder in ("inbox", "paused"):
        # Active cancel — move to failed and mark status.
        dirs["failed"].mkdir(parents=True, exist_ok=True)
        src.replace(dirs["failed"] / f"{rid}.txt")
        st = mq.read_status(rid) or {}
        st.update({"status": "FAILED", "message": "Cancelled by user.", "updated_at": time.time()})
        mq.write_status(rid, st)
        events.publish("queue.changed", {"source": "music", "id": rid, "status": "FAILED", "reason": "cancelled"})
        return JSONResponse({"ok": True, "request_id": rid, "action": "cancelled"})

    # Terminal state (failed / retry / done) — archive metadata so repair stays possible.
    if folder != "archive":
        dirs["archive"].mkdir(parents=True, exist_ok=True)
        try:
            src.replace(dirs["archive"] / f"{rid}.txt")
        except FileNotFoundError:
            pass
    st = mq.read_status(rid) or {}
    st.setdefault("request_id", rid)
    st.setdefault("status", "DONE" if folder == "done" else ("RETRY_LATER" if folder == "retry" else "FAILED"))
    st["archived_at"] = time.time()
    st["updated_at"] = st["archived_at"]
    mq.write_status(rid, st)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": st.get("status") or "archived", "reason": "archived"})
    return JSONResponse({"ok": True, "request_id": rid, "action": "archived"})


async def _request_id_from_body(req: Request) -> str:
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    return _validate_rid((body or {}).get("request_id") or (body or {}).get("id") or "")


@router.post("/queue/pause")
async def pause_request(req: Request):
    """Hold a waiting (or the running) music request until it is resumed."""
    require_auth(req)
    rid = await _request_id_from_body(req)
    dirs = mq._dirs()
    cur = mq.read_current_processing()
    if (cur.get("request_id") or "").strip() == rid:
        if not music_worker.stop_current(rid, "pause"):
            raise HTTPException(status_code=409, detail="It is finishing up. Try again in a few seconds.")
        events.publish("queue.changed", {"source": "music", "id": rid, "status": "PAUSED", "reason": "paused"})
        return JSONResponse({"ok": True, "request_id": rid, "action": "paused"})
    src = dirs["inbox"] / f"{rid}.txt"
    if not src.exists():
        if (dirs["paused"] / f"{rid}.txt").exists():
            return JSONResponse({"ok": True, "request_id": rid, "action": "paused"})
        raise HTTPException(status_code=404, detail="Only waiting or downloading music can be paused")
    dirs["paused"].mkdir(parents=True, exist_ok=True)
    src.replace(dirs["paused"] / f"{rid}.txt")
    st = mq.read_status(rid) or {}
    st.update({"request_id": rid, "status": "PAUSED", "message": "Paused", "updated_at": time.time(),
               "downloadStatus": "paused"})
    mq.write_status(rid, st)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": "PAUSED", "reason": "paused"})
    return JSONResponse({"ok": True, "request_id": rid, "action": "paused"})


@router.post("/queue/resume")
async def resume_request(req: Request):
    require_auth(req)
    rid = await _request_id_from_body(req)
    dirs = mq._dirs()
    src = dirs["paused"] / f"{rid}.txt"
    if not src.exists():
        if (dirs["inbox"] / f"{rid}.txt").exists():
            return JSONResponse({"ok": True, "request_id": rid, "action": "resumed"})
        raise HTTPException(status_code=404, detail="Paused request not found")
    dirs["inbox"].mkdir(parents=True, exist_ok=True)
    src.replace(dirs["inbox"] / f"{rid}.txt")
    st = mq.read_status(rid) or {}
    st.update({"request_id": rid, "status": "QUEUED", "message": "Waiting", "updated_at": time.time(),
               "downloadStatus": "queued", "downloadPercent": None})
    mq.write_status(rid, st)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": "QUEUED", "reason": "resumed"})
    return JSONResponse({"ok": True, "request_id": rid, "action": "resumed"})


@router.post("/queue/restore")
async def restore_request(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    rid = _validate_rid((body or {}).get("request_id") or (body or {}).get("id") or "")
    dirs = mq._dirs()
    src = dirs["archive"] / f"{rid}.txt"
    st = mq.read_status(rid) or {}
    if not src.exists() and not st.get("archived_at"):
        raise HTTPException(status_code=404, detail="Archived request not found")

    status = (st.get("status") or "DONE").upper()
    dest_folder = "done" if status in {"DONE", "IMPORTED"} else ("retry" if status == "RETRY_LATER" else "failed")
    dirs[dest_folder].mkdir(parents=True, exist_ok=True)
    if src.exists():
        src.replace(dirs[dest_folder] / f"{rid}.txt")
    st.pop("archived_at", None)
    st["updated_at"] = time.time()
    st.setdefault("request_id", rid)
    mq.write_status(rid, st)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": status, "reason": "restored"})
    return JSONResponse({"ok": True, "request_id": rid, "action": "restored"})


@router.post("/queue/reorder")
async def reorder_queue(req: Request):
    require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    request_id = _validate_rid((body or {}).get("request_id") or "")
    before_id = _validate_rid((body or {}).get("before_id") or "") if (body or {}).get("before_id") else ""

    dirs = mq._dirs()
    if not (dirs["inbox"] / f"{request_id}.txt").exists():
        raise HTTPException(status_code=404, detail="Request not found in inbox")

    priority_file = dirs["inbox"] / "priority.json"
    try:
        existing = json.loads(priority_file.read_text()) if priority_file.exists() else []
    except Exception:
        existing = []

    stems = [fp.stem for fp in sorted(dirs["inbox"].glob("*.txt"), key=lambda p: p.name)]
    merged = [r for r in existing if r in stems]
    for s in stems:
        if s not in merged:
            merged.append(s)

    merged = [r for r in merged if r != request_id]
    if before_id and before_id in merged:
        merged.insert(merged.index(before_id), request_id)
    else:
        merged.append(request_id)

    priority_file.write_text(json.dumps(merged))
    events.publish("queue.changed", {"source": "music", "id": request_id, "status": "QUEUED", "reason": "reordered"})
    return JSONResponse({"ok": True})


@router.post("/retry")
async def retry_request(req: Request):
    claims = require_auth(req)
    try:
        body = await req.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    # Accept both `request_id` (canonical) and `id` (frontend alias)
    rid = _validate_rid((body or {}).get("request_id") or (body or {}).get("id") or "")

    dirs = mq._dirs()
    src = None
    # Failed, cancelled and "retry later" requests can all be tried again.
    for folder in ("retry", "failed", "archive"):
        candidate = dirs[folder] / f"{rid}.txt"
        if candidate.exists():
            src = candidate
            break
    if src is None:
        raise HTTPException(status_code=404, detail="Request not found")

    dirs["inbox"].mkdir(parents=True, exist_ok=True)
    src.replace(dirs["inbox"] / f"{rid}.txt")
    st = mq.read_status(rid) or {}
    st.pop("archived_at", None)
    st.update({"request_id": rid, "status": "QUEUED", "message": "Waiting", "updated_at": time.time(),
               "downloadStatus": "queued", "downloadPercent": None})
    mq.write_status(rid, st)
    events.publish("queue.changed", {"source": "music", "id": rid, "status": "QUEUED", "reason": "retry"})
    return JSONResponse({"ok": True, "request_id": rid})
