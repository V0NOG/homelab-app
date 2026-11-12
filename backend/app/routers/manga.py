from __future__ import annotations

import asyncio
from collections import OrderedDict
import hashlib
import json
from pathlib import Path
import time
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response

from app.auth.deps import require_admin, require_auth
from app.config import get_settings
from app.services import net_safety, user_lists
from app.services.manga import discover, store, updater
from app.services.manga.image_hosts import is_mgeko_image_cdn
from app.services.manga.sources import registry

router = APIRouter()

_IMAGE_CACHE_TTL_SECONDS = 60 * 60 * 24 * 7
_IMAGE_CACHE_MAX_ITEMS = 256
_IMAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024
_IMAGE_CACHE: OrderedDict[str, tuple[float, bytes, str]] = OrderedDict()
_IMAGE_CACHE_BYTES = 0


def _image_disk_paths(url: str) -> tuple[Path, Path]:
    digest = hashlib.sha256(url.encode("utf-8", errors="ignore")).hexdigest()
    root = get_settings().app_user_data_dir / "cache" / "manga-images-v1"
    return root / f"{digest}.img", root / f"{digest}.json"


async def _image_disk_read(url: str) -> tuple[bytes, str] | None:
    def read() -> tuple[bytes, str] | None:
        try:
            image_path, meta_path = _image_disk_paths(url)
            if not image_path.is_file() or time.time() - image_path.stat().st_mtime > _IMAGE_CACHE_TTL_SECONDS:
                return None
            payload = image_path.read_bytes()
            meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.is_file() else {}
            content_type = str(meta.get("content_type") or "image/jpeg")
            return (payload, content_type) if payload and content_type.startswith("image/") else None
        except Exception:
            return None
    return await asyncio.to_thread(read)


async def _image_disk_write(url: str, payload: bytes, content_type: str) -> None:
    def write() -> None:
        try:
            image_path, meta_path = _image_disk_paths(url)
            image_path.parent.mkdir(parents=True, exist_ok=True)
            image_tmp = image_path.with_suffix(".img.tmp")
            meta_tmp = meta_path.with_suffix(".json.tmp")
            image_tmp.write_bytes(payload)
            meta_tmp.write_text(json.dumps({"content_type": content_type}), encoding="utf-8")
            image_tmp.replace(image_path)
            meta_tmp.replace(meta_path)
        except Exception:
            pass
    await asyncio.to_thread(write)


def _remember_image(url: str, payload: bytes, content_type: str) -> None:
    global _IMAGE_CACHE_BYTES
    previous = _IMAGE_CACHE.pop(url, None)
    if previous:
        _IMAGE_CACHE_BYTES -= len(previous[1])
    _IMAGE_CACHE[url] = (time.monotonic(), payload, content_type)
    _IMAGE_CACHE_BYTES += len(payload)
    while len(_IMAGE_CACHE) > _IMAGE_CACHE_MAX_ITEMS or _IMAGE_CACHE_BYTES > _IMAGE_CACHE_MAX_BYTES:
        _old_url, (_old_ts, old_payload, _old_type) = _IMAGE_CACHE.popitem(last=False)
        _IMAGE_CACHE_BYTES -= len(old_payload)


def _owner(claims: dict) -> str:
    return user_lists.owner_key(claims)


def _allowed_image_host(hostname: str) -> bool:
    host = (hostname or "").lower().strip(".")
    if is_mgeko_image_cdn(host):
        return True
    suffixes = (
        "mgeko.cc",
        "mgekocdn.com",
        "mangageko.com",
        "hivetoons.org",
        "hivetoon.com",
        "storage.hivetoon.com",
        "asurascans.com",
        "mangakatana.com",
        "comick.pictures",
        "anilist.co",
    )
    return any(host == suffix or host.endswith(f".{suffix}") for suffix in suffixes)


def _image_referer(parsed) -> str:
    host = (parsed.hostname or "").lower().strip(".")
    if is_mgeko_image_cdn(host) or host == "mgeko.cc" or host.endswith(".mgeko.cc"):
        return "https://www.mgeko.cc/"
    if host == "hivetoons.org" or host.endswith(".hivetoons.org"):
        return "https://hivetoons.org/"
    if host == "asurascans.com" or host.endswith(".asurascans.com"):
        return "https://asurascans.com/"
    if host == "mangakatana.com" or host.endswith(".mangakatana.com"):
        return "https://mangakatana.com/"
    return f"{parsed.scheme}://{parsed.netloc}/"


def _image_headers(parsed) -> dict[str, str]:
    headers = {"Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8"}
    headers["Referer"] = _image_referer(parsed)
    headers["User-Agent"] = "Mozilla/5.0 PiMedia Manga Tracker/0.1 (+self-hosted)"
    return headers


def _image_content_type(parsed, header: str) -> str:
    content_type = (header or "").split(";", 1)[0].strip().lower()
    if content_type.startswith("image/"):
        return content_type
    ext = parsed.path.rsplit(".", 1)[-1].lower() if "." in parsed.path else ""
    fallback = {
        "avif": "image/avif",
        "webp": "image/webp",
        "jpg": "image/jpeg",
        "jpeg": "image/jpeg",
        "png": "image/png",
        "gif": "image/gif",
    }.get(ext)
    if fallback and content_type in {"application/octet-stream", "binary/octet-stream", ""}:
        return fallback
    return content_type


# SVG and other scriptable formats would run in PiMedia's origin if a user
# opened the proxied URL directly, so only plain raster types pass through.
_SAFE_IMAGE_TYPES = frozenset({"image/avif", "image/webp", "image/jpeg", "image/png", "image/gif", "image/bmp"})
_IMAGE_RESPONSE_HEADERS = {
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition": "inline",
}
_MAX_IMAGE_REDIRECTS = 3


def _image_url_allowed(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme in {"http", "https"} and _allowed_image_host(parsed.hostname or "")


async def _host_is_public(url: str) -> bool:
    return await net_safety.url_is_public_async(url)


def _image_response(content: bytes, media_type: str, cache_state: str) -> Response:
    return Response(
        content=content,
        media_type=media_type,
        headers={
            "Cache-Control": "public, max-age=604800, stale-while-revalidate=2592000",
            "X-PiMedia-Image-Cache": cache_state,
            **_IMAGE_RESPONSE_HEADERS,
        },
    )


# Manga page images are large (often 200 KB - 1 MB) and the Mac's link can be
# slow, so a 4.5 s budget turned ordinary pages into 502s and empty frames.
_IMAGE_TIMEOUT = httpx.Timeout(20.0, connect=6.0)


async def _fetch_image(url: str):
    """GET an image, retrying once on a timeout or dropped connection."""
    try:
        return await _fetch_image_once(url)
    except (httpx.TimeoutException, httpx.TransportError):
        return await _fetch_image_once(url)


async def _fetch_image_once(url: str):
    """GET an image, following redirects only to allow-listed public hosts."""
    async with httpx.AsyncClient(timeout=_IMAGE_TIMEOUT, follow_redirects=False, trust_env=False) as client:
        for _ in range(_MAX_IMAGE_REDIRECTS + 1):
            if not _image_url_allowed(url) or not await _host_is_public(url):
                raise HTTPException(status_code=400, detail="Unsupported manga image host")
            res = await client.get(url, headers=_image_headers(urlparse(url)))
            location = res.headers.get("location") if 300 <= getattr(res, "status_code", 200) < 400 else None
            if not location:
                res.raise_for_status()
                return res, urlparse(url)
            url = urljoin(url, location)
    raise HTTPException(status_code=502, detail="Image request redirected too many times")


@router.get("/image")
async def manga_image_proxy(url: str = Query("", max_length=2000)):
    global _IMAGE_CACHE_BYTES
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not _allowed_image_host(parsed.hostname or ""):
        raise HTTPException(status_code=400, detail="Unsupported manga image host")
    cached = _IMAGE_CACHE.get(url)
    if cached and time.monotonic() - cached[0] < _IMAGE_CACHE_TTL_SECONDS and cached[2] in _SAFE_IMAGE_TYPES:
        _IMAGE_CACHE.move_to_end(url)
        return _image_response(cached[1], cached[2], "HIT")
    if cached:
        _IMAGE_CACHE_BYTES -= len(cached[1])
        _IMAGE_CACHE.pop(url, None)
    disk = await _image_disk_read(url)
    if disk and disk[1] in _SAFE_IMAGE_TYPES:
        _remember_image(url, disk[0], disk[1])
        return _image_response(disk[0], disk[1], "DISK")
    try:
        res, final = await _fetch_image(url)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Image request failed: {type(exc).__name__}")
    content_type = _image_content_type(final, res.headers.get("content-type", ""))
    if content_type not in _SAFE_IMAGE_TYPES:
        raise HTTPException(status_code=502, detail="Provider returned a non-image response")
    payload = res.content
    if len(payload) <= 4 * 1024 * 1024:
        _remember_image(url, payload, content_type)
        await _image_disk_write(url, payload, content_type)
    return _image_response(payload, content_type, "MISS")

@router.get("/sources")
async def manga_sources(_claims=Depends(require_auth)):
    return {"sources": registry.list_sources()}


@router.post("/sources")
async def manga_save_sources(body: dict, _claims=Depends(require_admin)):
    rows = body.get("sources") if isinstance(body.get("sources"), list) else []
    store.set_source_settings(rows)
    return {"sources": registry.list_sources()}


@router.get("/search")
async def manga_search(
    q: str = Query("", max_length=200),
    limit: int = Query(24, ge=1, le=60),
    sources: str = Query(""),
    _claims=Depends(require_auth),
):
    query = q.strip()
    if not query:
        raise HTTPException(status_code=400, detail="Query required")
    source_keys = [s.strip().lower() for s in sources.split(",") if s.strip()] if sources else None
    return await registry.search_all(query, limit=limit, source_keys=source_keys)


@router.get("/series/{source}/{source_id}")
async def manga_series(source: str, source_id: str, refresh: bool = Query(False), _claims=Depends(require_auth)):
    try:
        return await registry.get_series_with_chapters(source, source_id, refresh=refresh, limit=2000)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Source request failed: {exc}")


@router.get("/series/{source}/{source_id}/sources")
async def manga_series_sources(
    source: str,
    source_id: str,
    title: str = Query("", max_length=300),
    refresh: bool = Query(False),
    _claims=Depends(require_auth),
):
    if source not in registry.SOURCES:
        raise HTTPException(status_code=404, detail=f"Unknown manga source: {source}")
    return {"sources": await registry.series_sources(source, source_id, title=title, refresh=refresh)}


@router.get("/series/{source}/{source_id}/chapters")
async def manga_chapters(
    source: str,
    source_id: str,
    refresh: bool = Query(False),
    limit: int = Query(200, ge=1, le=2000),
    _claims=Depends(require_auth),
):
    try:
        return await registry.get_chapters(source, source_id, refresh=refresh, limit=limit)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Source request failed: {exc}")


@router.get("/chapters/{source}/{chapter_id}/pages")
async def manga_chapter_pages(
    source: str,
    chapter_id: str,
    data_saver: bool = Query(True),
    _claims=Depends(require_auth),
):
    try:
        return await registry.get_chapter_pages(source, chapter_id, data_saver=data_saver)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except NotImplementedError as exc:
        raise HTTPException(status_code=501, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Source request failed: {exc}")


@router.get("/library")
async def manga_library(claims=Depends(require_auth)):
    owner = _owner(claims)
    items = store.list_library(owner)
    return {"items": items, "recent_updates": store.recent_updates(owner), "history": store.read_history(owner)}


@router.get("/history")
async def manga_history(limit: int = Query(30, ge=1, le=100), claims=Depends(require_auth)):
    return {"items": store.read_history(_owner(claims), limit=limit)}


@router.get("/history/duplicates")
async def manga_history_duplicates(claims=Depends(require_auth)):
    return {"groups": store.read_history_duplicate_groups(_owner(claims))}


@router.post("/history/compact")
async def manga_history_compact(claims=Depends(require_auth)):
    return store.compact_read_history_duplicates(_owner(claims))


@router.post("/history")
async def manga_record_history(body: dict, claims=Depends(require_auth)):
    series = body.get("series") if isinstance(body.get("series"), dict) else {}
    chapter = body.get("chapter") if isinstance(body.get("chapter"), dict) else {}
    if not series or not chapter:
        raise HTTPException(status_code=400, detail="series and chapter required")
    return {"item": store.record_read(_owner(claims), series, chapter, int(body.get("page_index") or 0))}


@router.post("/reader-reports")
async def manga_reader_report(body: dict, claims=Depends(require_auth)):
    issue_type = str(body.get("issue_type") or "other").strip().lower()
    allowed = {"missing_page", "wrong_order", "image_quality", "translation", "loading", "other"}
    if issue_type not in allowed:
        raise HTTPException(status_code=400, detail="Unsupported reader issue type")
    detail = str(body.get("detail") or "").strip()
    if len(detail) > 1000:
        raise HTTPException(status_code=400, detail="Report detail is too long")
    payload = {**body, "issue_type": issue_type, "detail": detail}
    return {"item": store.create_reader_report(_owner(claims), payload)}


@router.get("/reader-reports")
async def manga_reader_reports(limit: int = Query(50, ge=1, le=200), claims=Depends(require_auth)):
    return {"items": store.list_reader_reports(_owner(claims), limit=limit)}


@router.get("/recommendations")
async def manga_recommendations(
    limit: int = Query(16, ge=1, le=40),
    q: str = Query("", max_length=200),
    sources: str = Query(""),
    claims=Depends(require_auth),
):
    source_keys = [s.strip().lower() for s in sources.split(",") if s.strip()] if sources else None
    return registry.clean_covers(await registry.recommendations(
        store.list_library(_owner(claims)),
        limit=limit,
        query=q,
        source_keys=source_keys,
    ))


@router.get("/discover")
async def manga_discover(
    refresh: bool = Query(False),
    claims=Depends(require_auth),
):
    """Discovery rows (because you read, trending, popular, genres...) from AniList."""
    owner = _owner(claims)
    return await discover.discover(store.list_library(owner), refresh=refresh, owner=owner)


@router.get("/recommendations/seeds")
async def manga_recommendation_seeds(
    q: str = Query("", max_length=200),
    limit: int = Query(8, ge=1, le=20),
    sources: str = Query(""),
    _claims=Depends(require_auth),
):
    query = q.strip()
    if not query:
        return {"items": [], "errors": [], "query": query}
    source_keys = [s.strip().lower() for s in sources.split(",") if s.strip()] if sources else None
    return await registry.recommendation_seeds(query, limit=limit, source_keys=source_keys)


@router.post("/library")
async def manga_follow(body: dict, claims=Depends(require_auth)):
    owner = _owner(claims)
    source = str(body.get("source") or "").strip().lower()
    source_id = str(body.get("source_id") or body.get("id") or "").strip()
    if not source or not source_id:
        raise HTTPException(status_code=400, detail="source and source_id required")
    try:
        series = await registry.get_series(source, source_id, refresh=not bool(store.get_series(source, source_id)))
    except Exception:
        series = {
            "source": source,
            "source_id": source_id,
            "title": body.get("title") or "Untitled",
            "cover_url": body.get("cover_url") or body.get("coverUrl") or "",
            "latest_chapter": body.get("latest_chapter") or "",
        }
    return {"item": store.add_library_item(owner, series)}


@router.delete("/library/{library_id}")
async def manga_unfollow(library_id: int, claims=Depends(require_auth)):
    if not store.remove_library_item(_owner(claims), library_id):
        raise HTTPException(status_code=404, detail="Library item not found")
    return {"success": True}


@router.patch("/library/{library_id}")
async def manga_update_progress(library_id: int, body: dict, claims=Depends(require_auth)):
    item = store.update_progress(
        _owner(claims),
        library_id,
        str(body.get("current_chapter") or body.get("chapter") or ""),
        str(body.get("status") or "") or None,
    )
    if not item:
        raise HTTPException(status_code=404, detail="Library item not found")
    return {"item": item}


@router.post("/library/{library_id}/check")
async def manga_check_item(library_id: int, claims=Depends(require_auth)):
    try:
        return await updater.check_library_item(_owner(claims), library_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Library item not found")


@router.post("/check-updates")
async def manga_check_updates(claims=Depends(require_auth)):
    return await updater.check_owner_library(_owner(claims), stale_seconds=0)
