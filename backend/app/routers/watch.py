"""Watch: browse the user's Jellyfin library and play it inside Atrium.

The page never talks to Jellyfin.  Library calls use the server's API key
scoped to the signed-in user's Jellyfin id, and playback runs through short
lived stream sessions: `/play` asks Jellyfin for a browser-playable source,
then the page's <video> fetches the playlist, segments, file and WebVTT
captions from `/stream/<token>/...`, which this module proxies with the API
key kept server-side.  Behaviour follows the pios web player: a file the
browser can decode is direct-played with Range support, anything else is an
H.264/AAC HLS transcode; another audio track is served as a new stream that
carries it, and text subtitles are converted to WebVTT and never burned in.
"""
from __future__ import annotations

import asyncio
from base64 import b64encode
import hashlib
import json
import logging
import math
import os
import re
import secrets
import shutil
import time
import uuid
from collections import OrderedDict
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, Literal, Optional
from urllib.parse import parse_qsl, quote, urlencode, urljoin, urlsplit, urlunsplit
from weakref import WeakValueDictionary

import anyio
import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, ValidationError
from starlette.background import BackgroundTask
from starlette.types import Receive, Scope, Send

from app.auth import user_preferences
from app.auth.deps import require_auth
from app.auth.jwt import verify_token
from app.config import get_settings
from app.services import events, watch_together
from app.services.media import jellyfin as jf
from app.services.media import subtitles as subtitle_matching
from app.services.media import tmdb
from app.services.media.playback_profile import NativeCapabilities

logger = logging.getLogger("routers.watch")


class _BorrowedStreamTransport(httpx.AsyncBaseTransport):
    """Share sockets while each request retains its own HTTPX client state."""

    def __init__(self, pool: httpx.AsyncHTTPTransport) -> None:
        self._pool = pool

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        return await self._pool.handle_async_request(request)


@asynccontextmanager
async def _stream_lifespan(_app: Any):
    limits = httpx.Limits(max_connections=100, max_keepalive_connections=16, keepalive_expiry=15)
    async with httpx.AsyncHTTPTransport(limits=limits, trust_env=False) as pool:
        yield {"watch_stream_transport": _BorrowedStreamTransport(pool)}


router = APIRouter(lifespan=_stream_lifespan)

TICKS = 10_000_000
SESSION_IDLE_SECONDS = 6 * 3600
MAX_SESSIONS = 24
_ID_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")
_IMAGE_TYPES = {"primary": "Primary", "backdrop": "Backdrop", "logo": "Logo", "thumb": "Thumb"}
TEXT_SUBTITLE_CODECS = {"subrip", "srt", "ass", "ssa", "webvtt", "vtt", "mov_text", "text"}
ASS_BRACES = re.compile(r"\{[^{}\n]*\}")
ITEM_FIELDS = "Overview,Genres,People,Taglines,OfficialRating,CommunityRating,ProductionYear,ChildCount,RecursiveItemCount,UserData,PrimaryImageAspectRatio,ImageTags,BackdropImageTags,ParentBackdropImageTags,SeriesPrimaryImageTag,MediaStreams"
RESUME_FIELDS = "Overview,Genres,OfficialRating,CommunityRating,ProductionYear,UserData,ImageTags,BackdropImageTags,ParentBackdropImageTags,SeriesPrimaryImageTag"

BROWSER_DEVICE_PROFILE = {
    "Name": "Atrium browser",
    "MaxStreamingBitrate": 120_000_000,
    "DirectPlayProfiles": [
        {"Container": "mp4,m4v", "Type": "Video", "VideoCodec": "h264", "AudioCodec": "aac,mp3"},
        {"Container": "webm", "Type": "Video", "VideoCodec": "vp8,vp9,av1", "AudioCodec": "opus,vorbis"},
    ],
    "TranscodingProfiles": [
        {
            "Container": "ts",
            "Type": "Video",
            "Protocol": "hls",
            "VideoCodec": "h264",
            "AudioCodec": "aac",
            "Context": "Streaming",
            "MaxAudioChannels": "2",
            "BreakOnNonKeyFrames": True,
        }
    ],
    "SubtitleProfiles": [{"Format": "vtt", "Method": "External"}],
}

QUALITY_BITRATES = {"auto": None, "1080p": 10_000_000, "720p": 4_000_000, "480p": 1_500_000}


# ── helpers ───────────────────────────────────────────────────────────────────

def _configured() -> bool:
    s = get_settings()
    return bool(s.jellyfin_url and s.jellyfin_api_key)


def _user(claims: dict) -> str:
    uid = str(claims.get("jellyfin_id") or "").strip()
    if not uid:
        raise HTTPException(status_code=403, detail="This account is not linked to Jellyfin")
    return uid


def _check_id(item_id: str) -> str:
    if not _ID_RE.match(item_id or ""):
        raise HTTPException(status_code=400, detail="Invalid item id")
    return item_id


async def _post(path: str, body: Optional[dict] = None, *, timeout: float = 15.0, **params) -> tuple[int, Any]:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.post(f"{jf._base()}{path}", headers=jf._headers(), params=params, json=body)
        try:
            data = r.json()
        except Exception:
            data = None
        return r.status_code, data
    except Exception as e:
        logger.debug("Jellyfin POST %s failed: %s", path, e)
        return 599, None


def _items(data: Any) -> list[dict]:
    if isinstance(data, list):
        return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        return [r for r in data.get("Items") or [] if isinstance(r, dict)]
    return []


def _watch_image_url(item_id: str, kind: str, tag: str = "") -> str | None:
    if not item_id:
        return None
    return f"/api/v1/watch/img/{item_id}/{kind}" + ("?" + urlencode({"v": tag}) if tag else "")


def _card(row: dict) -> dict:
    """The fields the Watch page needs for one Jellyfin item."""
    kind = str(row.get("Type") or "").lower()
    ud = row.get("UserData") if isinstance(row.get("UserData"), dict) else {}
    runtime = int(row.get("RunTimeTicks") or 0)
    position = jf.resume_ticks(row)
    tags = row.get("ImageTags") if isinstance(row.get("ImageTags"), dict) else {}
    backdrops = row.get("BackdropImageTags") or []
    parent_backdrops = row.get("ParentBackdropImageTags") or []
    item_id = str(row.get("Id") or "")
    series_id = str(row.get("SeriesId") or "")
    poster_id = item_id if tags.get("Primary") and kind != "episode" else (series_id or item_id)
    backdrop_id = item_id if backdrops else (str(row.get("ParentBackdropItemId") or "") or series_id or item_id)
    code = ""
    if kind == "episode" and row.get("ParentIndexNumber") is not None and row.get("IndexNumber") is not None:
        code = f"S{int(row['ParentIndexNumber'])} E{int(row['IndexNumber'])}"
    return {
        "id": item_id,
        "type": kind,
        "title": str(row.get("Name") or ""),
        "series_id": series_id or None,
        "series_title": str(row.get("SeriesName") or "") or None,
        "season_id": str(row.get("SeasonId") or "") or None,
        "code": code or None,
        "season": row.get("ParentIndexNumber"),
        "episode": row.get("IndexNumber"),
        "year": row.get("ProductionYear"),
        "overview": str(row.get("Overview") or "")[:900],
        "rating": row.get("OfficialRating"),
        "score": row.get("CommunityRating"),
        "genres": list(row.get("Genres") or [])[:4],
        "runtime_seconds": round(runtime / TICKS) if runtime else None,
        "position_seconds": round(position / TICKS) if position else 0,
        "progress_pct": round(position / runtime * 100, 1) if runtime and position else 0,
        "played": bool(ud.get("Played")),
        "favorite": bool(ud.get("IsFavorite")),
        "unplayed_count": ud.get("UnplayedItemCount"),
        "poster": _watch_image_url(poster_id, "primary", tags.get("Primary") if poster_id == item_id else row.get("SeriesPrimaryImageTag")),
        "thumb": _watch_image_url(item_id, "primary", tags["Primary"]) if kind == "episode" and tags.get("Primary") else None,
        "backdrop": _watch_image_url(backdrop_id, "backdrop", next(iter(backdrops or parent_backdrops), "")) if (backdrops or parent_backdrops or series_id) else None,
        "logo": _watch_image_url(item_id, "logo", tags["Logo"]) if tags.get("Logo") else None,
        "has_backdrop": bool(backdrops or parent_backdrops),
    }


def _one_per_series(rows: list[dict]) -> list[dict]:
    seen: set[str] = set()
    out = []
    for row in rows:
        key = jf.continuation_key(row)
        if key in seen:
            continue
        seen.add(key)
        out.append(row)
    return out


# ── library ───────────────────────────────────────────────────────────────────

@router.get("/resume")
async def watch_resume(req: Request):
    uid = _user(require_auth(req))
    return {"items": await jf.resume_items(uid) if _configured() else []}


async def _latest(uid: str, types: str, limit: int) -> list[dict]:
    data = await jf._get(
        f"/Users/{uid}/Items/Latest", IncludeItemTypes=types, Fields=ITEM_FIELDS,
        Limit=limit, EnableUserData="true", GroupItems="true",
    )
    return _items(data)


@router.get("/home")
async def watch_home(req: Request):
    uid = _user(require_auth(req))
    if not _configured():
        return JSONResponse({"configured": False, "rows": []})
    resume = await jf.resume_rows(uid, 16, fields=RESUME_FIELDS)
    next_up = _items(await jf._get(
        "/Shows/NextUp", UserId=uid, Fields=ITEM_FIELDS, Limit=16, EnableUserData="true",
    ))
    movies = await _latest(uid, "Movie", 24)
    shows = await _latest(uid, "Episode,Series", 24)
    favorites = _items(await jf._get(
        f"/Users/{uid}/Items", Recursive="true", IncludeItemTypes="Movie,Series",
        Filters="IsFavorite", Fields=ITEM_FIELDS, Limit=24, SortBy="SortName",
    ))
    top = _items(await jf._get(
        f"/Users/{uid}/Items", Recursive="true", IncludeItemTypes="Movie,Series",
        SortBy="CommunityRating,SortName", SortOrder="Descending", Fields=ITEM_FIELDS, Limit=10,
        HasOverview="true",
    ))
    # Latest episodes are folded into one card per show, pointing at the series.
    show_cards = []
    for row in _one_per_series(shows):
        if str(row.get("Type")) == "Episode" and row.get("SeriesId"):
            show_cards.append({**_card(row), "id": str(row["SeriesId"]), "type": "series",
                               "title": str(row.get("SeriesName") or row.get("Name") or ""),
                               "code": None, "poster": _watch_image_url(str(row["SeriesId"]), "primary", row.get("SeriesPrimaryImageTag"))})
        else:
            show_cards.append(_card(row))
    continue_rows = [_card(r) for r in _one_per_series(
        resume + [r for r in next_up if not (r.get("UserData") or {}).get("Played")]
    )]
    billboard_pool = [r for r in (movies + top) if r.get("BackdropImageTags")]
    billboard = _card(billboard_pool[0]) if billboard_pool else (_card(top[0]) if top else None)
    rows = [
        {"key": "continue", "title": "Continue watching", "kind": "wide", "items": continue_rows[:16]},
        {"key": "top", "title": "Top 10 in your library", "kind": "top", "items": [_card(r) for r in top]},
        {"key": "movies", "title": "New movies", "kind": "poster", "items": [_card(r) for r in movies]},
        {"key": "shows", "title": "New episodes", "kind": "poster", "items": show_cards},
        {"key": "favorites", "title": "My list", "kind": "poster", "items": [_card(r) for r in favorites]},
    ]
    return JSONResponse({"configured": True, "billboard": billboard,
                         "rows": [r for r in rows if r["items"]]})


@router.get("/library")
async def watch_library(req: Request, type: str = "movie", sort: str = "added", start: int = 0, limit: int = 60, q: str = ""):
    uid = _user(require_auth(req))
    if not _configured():
        return JSONResponse({"items": [], "total": 0})
    include = {"movie": "Movie", "series": "Series", "all": "Movie,Series"}.get(type, "Movie")
    sort_by, order = {
        "added": ("DateCreated,SortName", "Descending"),
        "name": ("SortName", "Ascending"),
        "year": ("ProductionYear,SortName", "Descending"),
        "rating": ("CommunityRating,SortName", "Descending"),
    }.get(sort, ("DateCreated,SortName", "Descending"))
    params: dict[str, Any] = {
        "Recursive": "true", "IncludeItemTypes": include, "SortBy": sort_by, "SortOrder": order,
        "Fields": ITEM_FIELDS, "StartIndex": max(0, int(start)), "Limit": max(1, min(int(limit), 120)),
        "EnableUserData": "true",
    }
    if q.strip():
        params["SearchTerm"] = q.strip()[:80]
    data = await jf._get(f"/Users/{uid}/Items", **params)
    total = data.get("TotalRecordCount", 0) if isinstance(data, dict) else 0
    return JSONResponse({"items": [_card(r) for r in _items(data)], "total": total})


@router.get("/items/{item_id}")
async def watch_item(item_id: str, req: Request, season: str = ""):
    uid = _user(require_auth(req))
    _check_id(item_id)
    if not _configured():
        raise HTTPException(status_code=503, detail="Jellyfin is not configured")
    row = await jf._get(f"/Users/{uid}/Items/{item_id}", Fields=ITEM_FIELDS + ",ProviderIds")
    if not isinstance(row, dict) or not row.get("Id"):
        raise HTTPException(status_code=404, detail="Title not found")
    card = _card(row)
    # The TMDB id lets the series page list seasons and episodes that are
    # not downloaded yet, next to the ones Jellyfin already has.
    providers = row.get("ProviderIds") if isinstance(row.get("ProviderIds"), dict) else {}
    tmdb_id = str(providers.get("Tmdb") or providers.get("tmdb") or "").strip()
    card["tmdb_id"] = int(tmdb_id) if tmdb_id.isdigit() else None
    card["cast"] = [
        {"name": p.get("Name"), "role": p.get("Role")}
        for p in (row.get("People") or [])[:12] if isinstance(p, dict) and p.get("Type") == "Actor"
    ]
    card["tagline"] = (row.get("Taglines") or [None])[0]
    streams = [s for s in row.get("MediaStreams") or [] if isinstance(s, dict)]
    card["has_subtitles"] = any(s.get("Type") == "Subtitle" for s in streams)
    card["audio_count"] = sum(1 for s in streams if s.get("Type") == "Audio")
    video = next((s for s in streams if s.get("Type") == "Video"), {})
    height = int(video.get("Height") or 0)
    card["quality"] = "4K" if height >= 2000 else "HD" if height >= 700 else ("SD" if height else None)
    result: dict[str, Any] = {"item": card}
    series_id = item_id if card["type"] == "series" else (card.get("series_id") if card["type"] in {"episode", "season"} else None)
    if series_id:
        seasons, next_up, resume = await asyncio.gather(
            jf._get(f"/Shows/{series_id}/Seasons", UserId=uid, Fields="UserData,ChildCount", EnableUserData="true"),
            jf._get("/Shows/NextUp", UserId=uid, SeriesId=series_id, Fields=ITEM_FIELDS, Limit=1),
            jf.resume_rows(uid, 1, fields=RESUME_FIELDS, parent_id=series_id),
        )
        seasons = _items(seasons)
        next_up = resume or [item for item in _items(next_up) if not (item.get("UserData") or {}).get("Played")]
        wanted = season or (card.get("season_id") if card["type"] == "episode" else "") or (
            str(next_up[0].get("SeasonId") or "") if next_up else "") or (str(seasons[0].get("Id")) if seasons else "")
        episodes = []
        if wanted:
            _check_id(wanted)
            episodes = _items(await jf._get(f"/Shows/{series_id}/Episodes", UserId=uid, SeasonId=wanted,
                                            Fields=ITEM_FIELDS, EnableUserData="true"))
        result.update({
            "seasons": [{"id": str(s.get("Id")), "title": s.get("Name"), "number": s.get("IndexNumber"),
                         "count": s.get("ChildCount")} for s in seasons],
            "season_id": wanted or None,
            "episodes": [_card(e) for e in episodes],
            "next_up": _card(next_up[0]) if next_up else None,
        })
    if card["type"] in {"movie", "series"}:
        similar = _items(await jf._get(f"/Items/{item_id}/Similar", UserId=uid, Fields=ITEM_FIELDS, Limit=12))
        result["similar"] = [_card(r) for r in similar]
    return JSONResponse(result)


async def _managed_series(item_id: str, claims: dict) -> dict:
    if not user_preferences.access_for(claims)["manage_series"]:
        raise HTTPException(status_code=403, detail="You do not have permission to manage TV series")
    uid = _user(claims)
    _check_id(item_id)
    if not _configured():
        raise HTTPException(status_code=503, detail="Jellyfin is not configured")
    item = await jf._get(f"/Users/{uid}/Items/{item_id}", Fields="Path")
    if (not isinstance(item, dict) or item.get("Type") != "Series"
            or str(item.get("Id", "")).replace("-", "").lower() != item_id.replace("-", "").lower()):
        raise HTTPException(status_code=404, detail="TV series not found")
    return item


# Only the results returned by a metadata provider can be applied. A choice belongs to
# the same account and series that made the search and expires after 10 minutes.
_series_matches: OrderedDict[str, tuple[str, str, float, dict]] = OrderedDict()


async def _tmdb_series_matches(name: str, year: int | None) -> list[dict]:
    rows, _ = await tmdb.search_tv(name, year=year)
    matches = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        title = row.get("name") or row.get("original_name")
        tmdb_id = str(row.get("id") or "")
        if not title or not re.fullmatch(r"[1-9][0-9]*", tmdb_id):
            continue
        first_year = str(row.get("first_air_date") or "")[:4]
        matches.append({
            "Name": title,
            "ProductionYear": int(first_year) if first_year.isascii() and first_year.isdecimal() else None,
            "Overview": row.get("overview") or "",
            "SearchProviderName": "TheMovieDb",
            "ProviderIds": {"Tmdb": tmdb_id},
        })
    # TMDB can rank a longer title above an exact one (e.g. Steins;Gate over Gate).
    query = " ".join(name.casefold().split())
    return sorted(matches, key=lambda match: " ".join(match["Name"].casefold().split()) != query)


@router.post("/items/{item_id}/series-matches")
async def watch_series_matches(item_id: str, req: Request):
    claims = require_auth(req)
    await _managed_series(item_id, claims)
    body = await _json_body(req)
    name = str(body.get("name") or "").strip()
    year = str(body.get("year") or "").strip()
    if not name or len(name) > 200 or (year and not re.fullmatch(r"[1-9][0-9]{3}", year)):
        raise HTTPException(status_code=400, detail="Enter a series name and an optional four-digit year")
    year_number = int(year) if year else None
    data = await _tmdb_series_matches(name, year_number)
    if not data:
        search_info: dict[str, Any] = {"Name": name}
        if year_number:
            search_info["Year"] = year_number
        status, data = await _post("/Items/RemoteSearch/Series", {"ItemId": item_id, "SearchInfo": search_info}, timeout=25)
        if not 200 <= status < 300 or not isinstance(data, list):
            raise HTTPException(status_code=502, detail="Could not search TMDB or Jellyfin for series matches")
    matches = []
    for result in data[:15]:
        if (not isinstance(result, dict) or not result.get("Name")
                or not isinstance(result.get("ProviderIds"), dict) or not result["ProviderIds"]):
            continue
        choice = secrets.token_urlsafe(18)
        _series_matches[choice] = (_user(claims), item_id, time.monotonic() + 600, result)
        matches.append({"id": choice, "name": result["Name"], "year": result.get("ProductionYear"),
                        "provider": result.get("SearchProviderName"), "overview": str(result.get("Overview") or "")[:360]})
    while len(_series_matches) > 512:
        _series_matches.popitem(last=False)
    return {"items": matches}


@router.post("/items/{item_id}/reidentify")
async def watch_reidentify_series(item_id: str, req: Request):
    claims = require_auth(req)
    item = await _managed_series(item_id, claims)
    body = await _json_body(req)
    key = str(body.get("choice") or "")
    selected = _series_matches.get(key)
    if not selected or selected[:2] != (_user(claims), item_id) or selected[2] < time.monotonic():
        raise HTTPException(status_code=409, detail="Search again to choose a current series match")
    _series_matches.pop(key)
    result = selected[3]
    provider_ids = {str(key).casefold(): value for key, value in result["ProviderIds"].items()}
    tmdb_id = str(provider_ids.get("tmdb") or "")
    if tmdb_id and not provider_ids.get("imdb"):
        imdb_id = await tmdb.tv_imdb_id(tmdb_id)
        if imdb_id:
            result = {**result, "ProviderIds": {**result["ProviderIds"], "Imdb": imdb_id}}
    persisted = False
    tv_root = getattr(get_settings(), "final_tv_dir", None)
    path = PurePosixPath(str(item.get("Path") or ""))
    if tv_root and path.is_absolute() and path.parent.name.casefold() == tv_root.name.casefold() and re.fullmatch(r"[1-9][0-9]*", tmdb_id):
        root = tv_root.resolve()
        folder = (root / path.name).resolve()
        if folder.parent == root and folder.is_dir():
            try:
                persisted = await asyncio.to_thread(
                    jf.write_series_nfo, folder, result["Name"], str(result.get("ProductionYear") or ""), int(tmdb_id),
                    str(next((value for key, value in result["ProviderIds"].items() if key.casefold() == "imdb"), "") or ""),
                    update=True,
                )
            except OSError:
                raise HTTPException(status_code=500, detail="Could not save the new match in the series metadata file")
    status, _ = await _post(f"/Items/RemoteSearch/Apply/{item_id}", result, timeout=110, replaceAllImages="true")
    if not 200 <= status < 300:
        detail = "The match was saved, but Jellyfin could not refresh the series yet" if persisted else "Jellyfin could not update the series"
        raise HTTPException(status_code=502, detail=detail)
    events.publish("watch.changed", {"id": item_id, "action": "reidentify"})
    return {"ok": True}


def _series_folder(jellyfin_path: str) -> Optional[Path]:
    """Atrium's own copy of a series folder that Jellyfin reports at
    jellyfin_path, only when it is a direct child of the TV library."""
    tv_root = getattr(get_settings(), "final_tv_dir", None)
    name = PurePosixPath(str(jellyfin_path or "").replace("\\", "/")).name
    if not tv_root or not name or name in {".", ".."}:
        return None
    root = Path(tv_root).resolve()
    folder = (root / name).resolve()
    if folder.parent != root or not folder.is_dir() or folder.is_symlink():
        return None
    return folder


@router.delete("/items/{item_id}/series")
async def watch_delete_series(item_id: str, req: Request):
    item = await _managed_series(item_id, require_auth(req))
    if not item.get("Path") or item.get("LocationType") in {"Virtual", "Remote"}:
        raise HTTPException(status_code=400, detail="This series has no local files to delete")
    status = await _send("DELETE", f"/Items/{item_id}", {}, timeout=60)
    if status == 404:
        raise HTTPException(status_code=404, detail="TV series not found")
    if not 200 <= status < 300:
        # Jellyfin usually mounts the media read-only, so it can't remove the
        # folder itself. Atrium has write access to the TV library: delete the
        # series folder here, then tell Jellyfin the folder is gone.
        folder = _series_folder(str(item["Path"]))
        if folder is None:
            raise HTTPException(status_code=502, detail="Jellyfin could not delete the series or its files")
        try:
            await asyncio.to_thread(shutil.rmtree, folder)
        except OSError:
            logger.warning("Could not delete series folder %s", folder, exc_info=True)
            raise HTTPException(status_code=500, detail="Atrium could not delete the series folder")
        await _post("/Library/Media/Updated", {"Updates": [{"Path": str(item["Path"]), "UpdateType": "Deleted"}]}, timeout=20)
        await _send("DELETE", f"/Items/{item_id}", {}, timeout=60)
    events.publish("watch.changed", {"id": item_id, "action": "delete"})
    events.publish("files.changed", {"root": "tv", "action": "delete"})
    return {"ok": True}


_series_revision = ""


@router.get("/series-revision")
async def watch_series_revision(req: Request):
    require_auth(req)
    return {"revision": _series_revision}


async def watch_series_changes() -> None:
    global _series_revision
    while True:
        if _configured():
            try:
                result = await jf._get("/Items", Recursive="true", IncludeItemTypes="Series",
                                       Fields="ProviderIds,Overview", EnableUserData="false")
                if isinstance(result, dict) and isinstance(result.get("Items"), list):
                    snapshot = {row["Id"]: tuple(row.get(field) for field in (
                        "Name", "ProductionYear", "ProviderIds", "Overview", "ImageTags", "BackdropImageTags"
                    )) for row in _items(result) if row.get("Id")}
                    revision = hashlib.sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()
                    previous, _series_revision = _series_revision, revision
                    if previous and revision != previous:
                        events.publish("watch.changed", {"action": "metadata"})
            except Exception:
                logger.debug("Could not check Jellyfin series for changes", exc_info=True)
        await asyncio.sleep(20)


def _library_file(jellyfin_path: str, roots: dict[str, Path]) -> Optional[tuple[str, str, Path]]:
    """Find Jellyfin's file inside Atrium's own Movies/TV folders.

    Jellyfin and Atrium mount the same library at different places (for
    example /media/Movies vs /mnt/media/Movies), so match the longest tail of
    Jellyfin's path that exists under one of Atrium's named roots.
    """
    parts = PurePosixPath(str(jellyfin_path or "").replace("\\", "/")).parts
    for name in ("movies", "tv", "media"):
        root = roots.get(name)
        if root is None:
            continue
        base = root.resolve()
        for start in range(1, len(parts)):
            candidate = (base / Path(*parts[start:])).resolve()
            if str(candidate).startswith(str(base) + os.sep) and candidate.is_file():
                return name, candidate.relative_to(base).as_posix(), candidate
    return None


@router.get("/items/{item_id}/offline-source")
async def watch_offline_source(item_id: str, req: Request):
    """Where a movie or episode lives in Atrium's Files roots, so the page
    can save it offline through the same browser-video copy as Files does."""
    row, (root, rel, target) = await _watch_offline_file(item_id, require_auth(req))
    card = _card(row)
    return JSONResponse({
        "root": root,
        "path": rel,
        "filename": target.name,
        "size": target.stat().st_size,
        "title": card.get("title"),
        "series_title": card.get("series_title"),
        "type": card.get("type"),
    })


async def _watch_offline_file(item_id: str, claims: dict) -> tuple[dict, tuple[str, str, Path]]:
    uid = _user(claims)
    _check_id(item_id)
    if not _configured():
        raise HTTPException(status_code=503, detail="Jellyfin is not configured")
    row = await jf._get(f"/Users/{uid}/Items/{item_id}", Fields="Path,MediaSources")
    if not isinstance(row, dict) or not row.get("Id"):
        raise HTTPException(status_code=404, detail="Title not found")
    if str(row.get("Type") or "") not in {"Movie", "Episode"}:
        raise HTTPException(status_code=400, detail="Choose a movie or an episode to download")
    sources = [s for s in row.get("MediaSources") or [] if isinstance(s, dict)]
    paths = [str(row.get("Path") or "")] + [str(s.get("Path") or "") for s in sources]
    from app.routers.files import _named_roots, _visible_file
    roots = _named_roots(claims, require_access=False)
    found = next((hit for hit in (_library_file(p, roots) for p in paths if p) if hit), None)
    if found is None or not _visible_file(claims, found[2], roots):
        raise HTTPException(status_code=404, detail="Atrium can't see this file in its Movies or TV folders")
    return row, found


@router.post("/items/{item_id}/favorite")
async def watch_favorite(item_id: str, req: Request):
    uid = _user(require_auth(req))
    _check_id(item_id)
    body = await _json_body(req)
    on = bool(body.get("favorite", True))
    for path, params in ((f"/UserFavoriteItems/{item_id}", {"userId": uid}), (f"/Users/{uid}/FavoriteItems/{item_id}", {})):
        status = await _send("POST" if on else "DELETE", path, params)
        if status < 400:
            return JSONResponse({"ok": True, "favorite": on})
    raise HTTPException(status_code=502, detail="Jellyfin did not save the change")


@router.post("/items/{item_id}/played")
async def watch_played(item_id: str, req: Request):
    uid = _user(require_auth(req))
    _check_id(item_id)
    body = await _json_body(req)
    async with _history_lock(uid, item_id):
        if not await _set_played(uid, item_id, bool(body.get("played", True))):
            raise HTTPException(status_code=502, detail="Jellyfin did not save the change")
        for session in _SESSIONS.values():
            if session.user == uid and item_id in (session.item_id, session.series_id):
                session.save_history = False
    return JSONResponse({"ok": True})


async def _json_body(req: Request) -> dict:
    try:
        body = await req.json()
    except Exception:
        return {}
    return body if isinstance(body, dict) else {}


async def _send(method: str, path: str, params: dict, body: Optional[dict] = None, *, timeout: float = 10.0) -> int:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.request(method, f"{jf._base()}{path}", headers=jf._headers(), params=params, json=body)
        return r.status_code
    except Exception:
        return 599


async def _set_played(uid: str, item_id: str, played: bool) -> bool:
    method = "POST" if played else "DELETE"
    for path, params in ((f"/UserPlayedItems/{item_id}", {"userId": uid}), (f"/Users/{uid}/PlayedItems/{item_id}", {})):
        if await _send(method, path, params) < 400:
            return True
    return False


async def _save_position(uid: str, item_id: str, seconds: float) -> bool:
    body = {"PlaybackPositionTicks": round(seconds * TICKS),
            "LastPlayedDate": datetime.now(timezone.utc).isoformat(timespec="milliseconds")}
    for path, params in ((f"/UserItems/{item_id}/UserData", {"userId": uid}), (f"/Users/{uid}/Items/{item_id}/UserData", {})):
        if await _send("POST", path, params, body) < 400:
            return True
    return False


# ── images ────────────────────────────────────────────────────────────────────

_PLACEHOLDER = (b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 3"><rect width="2" height="3" fill="#1c2230"/></svg>')


def _image_auth(req: Request) -> dict:
    try:
        return require_auth(req)
    except HTTPException:
        token = (req.cookies.get("hl_image_token") or "").strip()
        claims = verify_token(token) if token else None
        if not claims:
            raise HTTPException(status_code=401, detail="Not authenticated")
        return claims


@router.get("/img/{item_id}/{kind}")
async def watch_image(item_id: str, kind: str, req: Request, w: int = 0):
    _image_auth(req)
    _check_id(item_id)
    image_type = _IMAGE_TYPES.get(kind)
    if not image_type or not _configured():
        raise HTTPException(status_code=404, detail="No artwork")
    width = w or (1600 if image_type == "Backdrop" else 600 if image_type == "Logo" else 480)
    params = {"maxWidth": max(80, min(int(width), 2400)), "quality": 86}
    try:
        async with httpx.AsyncClient(timeout=10.0, follow_redirects=True, trust_env=False) as client:
            res = await client.get(f"{jf._base()}/Items/{item_id}/Images/{image_type}", headers=jf._headers(), params=params)
    except Exception:
        raise HTTPException(status_code=502, detail="Could not load artwork")
    if res.status_code >= 400:
        if image_type == "Logo":
            raise HTTPException(status_code=404, detail="No logo")
        return Response(_PLACEHOLDER, media_type="image/svg+xml", headers={"Cache-Control": "no-store"})
    return Response(res.content, media_type=res.headers.get("content-type") or "image/jpeg",
                    headers={"Cache-Control": "private, max-age=86400"})


# ── playback ──────────────────────────────────────────────────────────────────

@dataclass
class HlsEncoding:
    play_session_id: str
    device_id: str
    signature: str
    room_id: str = ""


@dataclass
class StreamSession:
    token: str
    user: str
    item_id: str
    media_source_id: str
    play_session_id: str
    kind: str                      # "hls" | "file" | "handoff"
    locator: str                   # upstream master playlist or file URL
    subtitles: dict[int, dict]
    audio_index: Optional[int]
    runtime_seconds: float
    touched: float = field(default_factory=time.monotonic)
    variant: Optional[str] = None
    segments: list[str] = field(default_factory=list)
    caption_text: dict[int, str] = field(default_factory=dict)
    last_position: float = 0.0
    trickplay_width: Optional[int] = None
    encoding: Optional[HlsEncoding] = None
    series_id: str = ""
    episode_audio: Optional[dict] = None
    episode_resume_key: str = ""
    reported_tracks: dict = field(default_factory=dict)
    started: float = field(default_factory=time.monotonic)
    save_history: bool = True
    has_history: bool = False
    was_played: bool = False
    last_report_sequence: int = 0
    outro_start: Optional[float] = None


_SESSIONS: "OrderedDict[str, StreamSession]" = OrderedDict()
_HISTORY_LOCKS: WeakValueDictionary = WeakValueDictionary()
_SUBTITLE_LOCKS: WeakValueDictionary = WeakValueDictionary()
_SUBTITLE_MISSES: OrderedDict[tuple[str, str, str], float] = OrderedDict()


def _history_lock(uid: str, item_id: str) -> asyncio.Lock:
    key = (uid, item_id)
    lock = _HISTORY_LOCKS.get(key)
    if lock is None:
        lock = _HISTORY_LOCKS[key] = asyncio.Lock()
    return lock


def _store(session: StreamSession) -> None:
    now = time.monotonic()
    for token in [t for t, s in _SESSIONS.items() if now - s.touched > SESSION_IDLE_SECONDS]:
        _SESSIONS.pop(token, None)
    _SESSIONS[session.token] = session
    while len(_SESSIONS) > MAX_SESSIONS:
        _SESSIONS.popitem(last=False)


def _session(token: str, *, allow_handoff: bool = False) -> StreamSession:
    session = _SESSIONS.get(token or "")
    if (session is None or time.monotonic() - session.touched > SESSION_IDLE_SECONDS
            or session.kind == "handoff" and not allow_handoff):
        raise HTTPException(status_code=404, detail="This stream has ended")
    session.touched = time.monotonic()
    return session


def _without_secrets(url: str) -> str:
    parts = urlsplit(url)
    query = urlencode([(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
                       if k.casefold() not in {"api_key", "apikey", "token", "access_token"}])
    return urlunsplit((parts.scheme, parts.netloc, parts.path, query, parts.fragment))


def _shareable_encoding(session: StreamSession, source: dict) -> Optional[HlsEncoding]:
    if session.kind != "hls" or not session.runtime_seconds or session.audio_index is None or source.get("LiveStreamId"):
        return None
    parts = urlsplit(session.locator)
    query = [(key.casefold(), value) for key, value in parse_qsl(parts.query, keep_blank_values=True)]
    options = dict(query)
    upstream_id = options.get("playsessionid")
    if (not upstream_id or len(options) != len(query) or "params" in options
            or options.get("livestreamid") or options.get("subtitlestreamindex", "-1") != "-1"):
        return None
    # Keep every negotiated output parameter, including bitrate and audio, in
    # the signature. Only the identifier of the individual Jellyfin job varies.
    rendition = sorted((key, value) for key, value in query if key != "playsessionid")
    signature = parts._replace(query=urlencode(rendition)).geturl()
    return HlsEncoding(upstream_id, options.get("deviceid") or "homelab-local", signature)


def adopt_room_stream(token: str, claims: dict, room_id: str, item_id: str) -> None:
    session = _SESSIONS.get(token)
    if (session and session.user == claims.get("jellyfin_id") and session.item_id == item_id
            and time.monotonic() - session.touched <= SESSION_IDLE_SECONDS
            and session.encoding and not session.encoding.room_id):
        session.encoding.room_id = room_id


def _use_room_encoding(session: StreamSession, room_id: str) -> None:
    encoding = session.encoding
    if encoding is None:
        return
    now = time.monotonic()
    for other in reversed(_SESSIONS.values()):
        current = other.encoding
        if (current and current.room_id == room_id and current.signature == encoding.signature
                and other.item_id == session.item_id and other.media_source_id == session.media_source_id
                and other.audio_index == session.audio_index and now - other.touched <= SESSION_IDLE_SECONDS):
            session.encoding = current
            session.locator = other.locator
            return
    encoding.room_id = room_id


def _audio_streams(source: dict) -> list[dict]:
    return [s for s in source.get("MediaStreams") or []
            if isinstance(s, dict) and s.get("Type") == "Audio" and isinstance(s.get("Index"), int)]


def _lang(value: Any) -> Optional[str]:
    return value if value not in (None, "", "und") else None


def _audio_role(stream: dict) -> str:
    label = f"{stream.get('Title') or ''} {stream.get('DisplayTitle') or ''}"
    if re.search(r"\bcommentary\b", label, re.I):
        return "commentary"
    if re.search(r"\b(?:audio description|descriptive audio|visually impaired|described video)\b", label, re.I):
        return "descriptive"
    return "main"


def _subtitle_role(stream: dict) -> str:
    label = f"{stream.get('Title') or ''} {stream.get('DisplayTitle') or ''}"
    signs_only = r"\b(?:signs?\s*(?:&|and|/|\+)\s*songs?|(?:signs?|songs?)\s*only)\b"
    return "signs" if re.search(signs_only, label, re.I) else "dialogue"


def _tracks(source: dict, selected_audio: Optional[int]) -> tuple[list[dict], dict[int, dict]]:
    audio = [{
        "index": s["Index"], "label": s.get("DisplayTitle") or s.get("Title") or _lang(s.get("Language")) or f"Track {n + 1}",
        "language": _lang(s.get("Language")), "title": s.get("Title"),
        "channels": s.get("Channels"), "codec": s.get("Codec"),
        "default": bool(s.get("IsDefault")), "selected": s["Index"] == selected_audio, "role": _audio_role(s),
    } for n, s in enumerate(_audio_streams(source))]
    subs: dict[int, dict] = {}
    for s in source.get("MediaStreams") or []:
        if not isinstance(s, dict) or s.get("Type") != "Subtitle" or not isinstance(s.get("Index"), int):
            continue
        codec = str(s.get("Codec") or "").lower()
        if codec not in TEXT_SUBTITLE_CODECS:
            continue  # image subtitles (PGS/VobSub) cannot become WebVTT
        subs[s["Index"]] = {
            "index": s["Index"], "codec": codec,
            "label": s.get("DisplayTitle") or s.get("Title") or _lang(s.get("Language")) or f"Subtitles {len(subs) + 1}",
            "language": _lang(s.get("Language")), "title": s.get("Title"),
            "default": bool(s.get("IsDefault")), "forced": bool(s.get("IsForced")), "role": _subtitle_role(s),
            "external": bool(s.get("IsExternal")),
            "hearing_impaired": bool(s.get("IsHearingImpaired") or re.search(
                r"\b(?:sdh|cc|closed captions|hearing impaired)\b",
                f"{s.get('Title') or ''} {s.get('DisplayTitle') or ''}", re.I,
            )),
        }
    return audio, subs


def _episode_track(tracks, preferred: Any, *, subtitles: bool = False) -> Optional[int]:
    if not isinstance(preferred, dict):
        return None
    language = str(preferred.get("language") or "").casefold()
    label = str(preferred.get("label") or "").casefold()
    title = str(preferred.get("title") or "").casefold()
    if not (language or title) and (not label or re.fullmatch(r"(?:track|subtitles) \d+", label)):
        return None
    candidates = []
    for track in tracks:
        same_label = str(track["label"]).casefold() == label
        same_title = bool(title and str(track.get("title") or "").casefold() == title)
        if language:
            if str(track["language"] or "").casefold() != language:
                continue
        elif not (same_label or same_title):
            continue
        if subtitles:
            if track["forced"] != bool(preferred.get("forced")):
                continue
            if preferred.get("role") and track["role"] != preferred["role"]:
                continue
            variant = track["hearing_impaired"] == bool(preferred.get("hearing_impaired"))
            secondary = track["external"] == bool(preferred.get("external"))
        else:
            if track["role"] != preferred.get("role", "main"):
                continue
            variant = track["channels"] == preferred.get("channels")
            secondary = track["codec"] == preferred.get("codec")
        same_codec = track["codec"] == preferred.get("codec")
        candidates.append(((same_title, variant, same_label, secondary, same_codec, track["default"]), track["index"]))
    return max(candidates, key=lambda candidate: candidate[0])[1] if candidates else None


class PlaybackPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timelinePreviews: StrictBool = False
    skipPreviews: StrictBool = False
    autoNextEpisode: StrictBool = True
    autoSkipIntro: StrictBool = False


def _playback_preferences_key(req: Request) -> str:
    uid = _user(require_auth(req))
    return "watch-playback-" + hashlib.sha256(uid.encode()).hexdigest()[:48]


@router.get("/playback-preferences")
async def watch_playback_preferences(req: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    prefs = user_preferences.get_preferences(_playback_preferences_key(req))
    return PlaybackPreferences(**prefs)


@router.patch("/playback-preferences")
async def watch_save_playback_preferences(req: Request, changes: PlaybackPreferences):
    prefs = user_preferences.update_preferences(_playback_preferences_key(req), changes.model_dump(exclude_unset=True))
    return PlaybackPreferences(**prefs)


def _series_track_key(uid: str, series_id: str) -> str:
    key = hashlib.sha256(f"{uid}:{series_id}".encode()).hexdigest()[:48]
    return f"watch-tracks-{key}"


def _resume_track_key(uid: str, item_id: str) -> str:
    return "watch-resume-" + hashlib.sha256(f"{uid}:{item_id}".encode()).hexdigest()[:48]


def _track_choice(track: dict) -> dict:
    choice = {key: track[key].strip()[:256] for key in ("label", "title", "language", "codec", "role")
              if isinstance(track.get(key), str)}
    choice.update({key: track[key] for key in ("forced", "hearing_impaired", "external")
                   if isinstance(track.get(key), bool)})
    if type(track.get("channels")) is int and 0 < track["channels"] <= 64:
        choice["channels"] = track["channels"]
    return choice


def _handoff_tracks(uid: str, item_id: str, series_id: str, *, resuming: bool) -> dict:
    choices = user_preferences.get_preferences(_series_track_key(uid, series_id)) if series_id else {}
    if resuming:
        for key, value in user_preferences.get_preferences(_resume_track_key(uid, item_id)).items():
            if key in {"audio", "subtitle"}:
                choices[key] = value.get("choice") if isinstance(value, dict) else None
    return choices


_HANDOFF_FIELDS = "ProviderIds,UserData,ProductionYear"


class HandoffItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    item_id: str = Field(pattern=_ID_RE.pattern)
    kind: Literal["Movie", "Episode"]
    title: str = Field(min_length=1, max_length=256)
    year: int | None = None
    series_title: str | None = Field(default=None, max_length=256)
    season: int | None = Field(default=None, ge=0)
    episode: int | None = Field(default=None, ge=0)
    providers: dict[str, str] = Field(default_factory=dict, max_length=16)
    duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    resume: bool = True


def _handoff_identity(row: dict) -> dict:
    return {
        "item_id": row.get("Id"),
        "kind": row.get("Type"),
        "title": row.get("Name") or "",
        "year": row.get("ProductionYear"),
        "series_title": row.get("SeriesName"),
        "season": row.get("ParentIndexNumber"),
        "episode": row.get("IndexNumber"),
        "providers": row.get("ProviderIds") or {},
        "duration": (row.get("RunTimeTicks") or 0) / TICKS or None,
    }


def _identity_text(value: Any) -> str:
    return " ".join(str(value or "").casefold().split())


def _identity_ids(values: dict) -> dict:
    return {key.casefold(): _identity_text(value) for key, value in values.items()
            if key.casefold() in {"imdb", "tmdb", "tvdb"} and value}


def _handoff_matches(item: HandoffItem, row: dict, *, same_id: bool = False) -> bool:
    if row.get("Type") != item.kind or not row.get("Id"):
        return False
    remote_ids = _identity_ids(row.get("ProviderIds") or {})
    local_ids = _identity_ids(item.providers)
    common = remote_ids.keys() & local_ids.keys()
    if common and any(remote_ids[key] != local_ids[key] for key in common):
        return False
    runtime = (row.get("RunTimeTicks") or 0) / TICKS
    if item.duration and runtime and abs(runtime - item.duration) > max(12, runtime * .025):
        return False  # Different edits need independent time lines.
    if item.kind == "Episode":
        if item.season is None or item.episode is None:
            return False
        if (item.season, item.episode) != (row.get("ParentIndexNumber"), row.get("IndexNumber")):
            return False
        if not common and not same_id:
            series = _identity_text(item.series_title)
            if not series or series != _identity_text(row.get("SeriesName")):
                return False
    elif item.year and row.get("ProductionYear") and abs(row["ProductionYear"] - item.year) > 1:
        return False
    return bool(common or (_identity_text(item.title) == _identity_text(row.get("Name"))
                            and (same_id or item.kind == "Episode" or item.year and row.get("ProductionYear"))))


async def _find_handoff_item(uid: str, item: HandoffItem) -> dict | None:
    item_path = f"/Users/{uid}/Items"
    exact = await jf._get(f"{item_path}/{item.item_id}", timeout=2, Fields=_HANDOFF_FIELDS)
    if isinstance(exact, dict) and exact.get("Id") == item.item_id and _handoff_matches(item, exact, same_id=True):
        return exact
    if item.kind == "Movie":
        rows = _items(await jf._get(item_path, timeout=2, SearchTerm=item.title, IncludeItemTypes="Movie",
                                   Recursive="true", Fields=_HANDOFF_FIELDS, Limit=20))
    elif item.series_title:
        shows = _items(await jf._get(item_path, timeout=2, SearchTerm=item.series_title, IncludeItemTypes="Series",
                                    Recursive="true", Limit=12))
        shows = [show for show in shows if _identity_text(show.get("Name")) == _identity_text(item.series_title)]
        if len(shows) != 1:
            return None
        series_id = _check_id(str(shows[0].get("Id") or ""))
        rows = _items(await jf._get(f"/Shows/{series_id}/Episodes", timeout=2,
                                   UserId=uid, Season=item.season, Fields=_HANDOFF_FIELDS, EnableUserData="true"))
    else:
        return None
    matches = [row for row in rows if _handoff_matches(item, row)]
    return matches[0] if len(matches) == 1 else None


@router.get("/handoff/resume")
async def watch_handoff_resume(req: Request, response: Response):
    uid = _user(require_auth(req))
    response.headers["Cache-Control"] = "private, no-store"
    rows = await jf.resume_rows(uid, 12, fields=_HANDOFF_FIELDS) if _configured() else []
    return {"items": [{**_handoff_identity(row), "position": jf.resume_ticks(row) / TICKS,
                       "last_played_at": (row.get("UserData") or {}).get("LastPlayedDate")}
                      for row in rows if row.get("Type") in {"Movie", "Episode"}]}


@router.post("/handoff")
async def watch_handoff(item: HandoffItem, req: Request, response: Response):
    uid = _user(require_auth(req))
    if not _configured():
        raise HTTPException(status_code=503, detail="Jellyfin is not configured")
    row = await _find_handoff_item(uid, item)
    if row is None:
        raise HTTPException(status_code=404, detail="No matching edition in your Atrium library")
    item_id = _check_id(str(row["Id"]))
    series_id = str(row.get("SeriesId") or "") if row.get("Type") == "Episode" else ""
    position = jf.resume_ticks(row) / TICKS if item.resume else 0.0
    played = bool((row.get("UserData") or {}).get("Played"))
    session = StreamSession(
        token=secrets.token_urlsafe(24), user=uid, item_id=item_id, media_source_id="",
        play_session_id="", kind="handoff", locator="", subtitles={}, audio_index=None,
        runtime_seconds=(row.get("RunTimeTicks") or 0) / TICKS, series_id=series_id,
        last_position=position, was_played=played, episode_resume_key=_resume_track_key(uid, item_id),
    )
    _store(session)
    response.headers["Cache-Control"] = "private, no-store"
    return {"token": session.token, "position": position, "played": played,
            "tracks": _handoff_tracks(uid, item_id, series_id, resuming=item.resume and position > 0)}


def _save_handoff_tracks(session: StreamSession, value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    choices = {}
    for key in ("audio", "subtitle"):
        track = value.get(key)
        if key == "subtitle" and key in value and track is None:
            choices[key] = None
        elif isinstance(track, dict):
            choice = _track_choice(track)
            if any(choice.get(name) for name in ("title", "label", "language")):
                choices[key] = choice
    if not choices:
        return False
    user_preferences.update_preferences(session.episode_resume_key, {
        key: {"choice": choice} if choice is not None else None for key, choice in choices.items()
    })
    if session.series_id:
        user_preferences.update_preferences(_series_track_key(session.user, session.series_id), choices)
    return True


def _resume_track(tracks, saved: Any, source_id: str, *, subtitles: bool = False) -> Optional[int]:
    if not isinstance(saved, dict):
        return None
    choice = saved.get("choice")
    if saved.get("source_id") == source_id:
        for track in tracks:
            if track["index"] == saved.get("index") and _track_choice(track) == choice:
                return track["index"]
    return _episode_track(tracks, choice, subtitles=subtitles)


def _save_episode_tracks(session: StreamSession, subtitle: Any) -> None:
    tracks = {}
    if session.episode_audio is not None:
        tracks["audio"] = {
            "source_id": session.media_source_id, "index": session.audio_index,
            "choice": session.episode_audio,
        }
    if type(subtitle) is int:
        if subtitle == -1:
            tracks["subtitle"] = None
        elif subtitle in session.subtitles:
            tracks["subtitle"] = {
                "source_id": session.media_source_id, "index": subtitle,
                "choice": _track_choice(session.subtitles[subtitle]),
            }
    changes = {key: value for key, value in tracks.items()
               if key not in session.reported_tracks or session.reported_tracks[key] != value}
    if not changes:
        return
    try:
        saved = user_preferences.get_preferences(session.episode_resume_key)
        updates = {key: value for key, value in changes.items() if key not in saved or saved[key] != value}
        if updates:
            user_preferences.update_preferences(session.episode_resume_key, updates)
        session.reported_tracks.update(changes)
    except OSError:
        logger.warning("Could not save Watch episode tracks", exc_info=True)


@router.post("/series/{series_id}/subtitle-preference")
async def watch_remember_subtitle(series_id: str, req: Request):
    uid = _user(require_auth(req))
    _check_id(series_id)
    body = await _json_body(req)
    if "subtitle" not in body or (body["subtitle"] is not None and not isinstance(body["subtitle"], dict)):
        raise HTTPException(status_code=400, detail="Choose a subtitle track or turn subtitles off")
    subtitle = _track_choice(body["subtitle"]) if body["subtitle"] is not None else None
    if subtitle is not None and not any(subtitle.get(key) for key in ("language", "title", "label")):
        raise HTTPException(status_code=400, detail="The subtitle track has no identifying information")
    user_preferences.update_preferences(_series_track_key(uid, series_id), {"subtitle": subtitle})
    token = body.get("stream_token")
    session = _SESSIONS.get(token) if isinstance(token, str) else None
    if (session and session.user == uid and session.series_id == series_id
            and time.monotonic() - session.touched <= SESSION_IDLE_SECONDS):
        _save_episode_tracks(session, body.get("subtitle_index"))
    return {"ok": True}


def _streamed_audio(source: dict) -> Optional[int]:
    streamed = dict(parse_qsl(urlsplit(str(source.get("TranscodingUrl") or "")).query)).get("AudioStreamIndex")
    return int(streamed) if streamed and streamed.lstrip("-").isdigit() else source.get("DefaultAudioStreamIndex")


async def _playback_info(uid: str, item_id: str, media_source_id: str, *, direct: bool,
                         audio: Optional[int], bitrate: Optional[int],
                         client: Optional[NativeCapabilities] = None) -> dict:
    profile = client.device_profile(BROWSER_DEVICE_PROFILE) if client else dict(BROWSER_DEVICE_PROFILE)
    if bitrate:
        profile["MaxStreamingBitrate"] = min(bitrate, profile["MaxStreamingBitrate"])
    status, data = await _post(f"/Items/{item_id}/PlaybackInfo", {
        "UserId": uid,
        "MediaSourceId": media_source_id,
        "StartTimeTicks": 0,
        **({"AudioStreamIndex": audio} if audio is not None else {}),
        "SubtitleStreamIndex": -1,
        "EnableDirectPlay": direct,
        "EnableDirectStream": False,
        "EnableTranscoding": True,
        "AllowVideoStreamCopy": True,
        "AllowAudioStreamCopy": True,
        "MaxStreamingBitrate": profile["MaxStreamingBitrate"],
        "DeviceProfile": profile,
    }, UserId=uid)
    if status >= 400 or not isinstance(data, dict):
        raise HTTPException(status_code=502, detail="Jellyfin could not prepare this title")
    return data


async def _segments(item_id: str, *, timeout: float = 4.0) -> list[dict]:
    data = await jf._get(f"/MediaSegments/{item_id}", timeout=timeout)
    out = []
    for seg in _items(data):
        kind = str(seg.get("Type") or "").lower()
        if kind not in {"intro", "outro", "recap", "preview", "commercial"}:
            continue
        start, end = (seg.get("StartTicks") or 0) / TICKS, (seg.get("EndTicks") or 0) / TICKS
        if end - start >= 3:
            out.append({"type": kind, "start": round(start, 2), "end": round(end, 2)})
    return out


def _outro_start(segments: list[dict], runtime: float) -> float | None:
    return max((segment["start"] for segment in segments if segment["type"] == "outro"
                and runtime / 2 <= segment["start"] < runtime
                and segment["end"] >= runtime - max(20, runtime * .03)), default=None)


TRICKPLAY_TARGET_WIDTH = 320


def _trickplay(row: dict, media_source_id: str) -> Optional[dict]:
    """Jellyfin's trickplay sheets for this source, closest to 320 px wide.

    `Trickplay` maps media source id -> width -> {Width, Height, TileWidth,
    TileHeight, ThumbnailCount, Interval (ms)}.  Each sheet is a grid of
    TileWidth x TileHeight thumbnails, one every Interval milliseconds.
    """
    data = row.get("Trickplay")
    if not isinstance(data, dict) or not data:
        return None
    by_width = data.get(media_source_id) or next((v for v in data.values() if isinstance(v, dict)), None)
    if not isinstance(by_width, dict):
        return None
    options = []
    for info in by_width.values():
        if not isinstance(info, dict):
            continue
        try:
            opt = {k: int(info.get(k) or 0) for k in ("Width", "Height", "TileWidth", "TileHeight", "ThumbnailCount", "Interval")}
        except (TypeError, ValueError):
            continue
        if all(opt.values()):
            options.append(opt)
    if not options:
        return None
    best = min(options, key=lambda o: abs(o["Width"] - TRICKPLAY_TARGET_WIDTH))
    return {"width": best["Width"], "height": best["Height"], "cols": best["TileWidth"], "rows": best["TileHeight"],
            "count": best["ThumbnailCount"], "interval": best["Interval"] / 1000}


async def _next_episode(uid: str, row: dict) -> Optional[dict]:
    if str(row.get("Type")) != "Episode" or not row.get("SeriesId"):
        return None
    def episode_number(item: dict) -> tuple[int, int]:
        return int(item.get("ParentIndexNumber") or 0), int(item.get("IndexNumber") or 0)

    season, number = episode_number(row)
    if not number:
        return None
    end = int(row.get("IndexNumberEnd") or number)
    episodes = _items(await jf._get(
        f"/Shows/{row['SeriesId']}/Episodes", UserId=uid, Fields=ITEM_FIELDS, EnableUserData="true",
    ))
    following = [
        item for item in episodes
        if item.get("Id") != row.get("Id")
        and episode_number(item) > (season, end)
        and episode_number(item)[1] > 0
    ]
    return _card(min(following, key=episode_number)) if following else None


@router.post("/items/{item_id}/play")
async def watch_play(item_id: str, req: Request):
    claims = require_auth(req)
    uid = _user(claims)
    _check_id(item_id)
    if not _configured():
        raise HTTPException(status_code=503, detail="Jellyfin is not configured")
    body = await _json_body(req)
    native = None
    if "client" in body:
        try:
            native = NativeCapabilities.model_validate(body["client"])
        except ValidationError:
            raise HTTPException(status_code=422, detail="Invalid Watch client capabilities") from None
    audio = body.get("audio_index")
    audio = int(audio) if isinstance(audio, (int, str)) and str(audio).lstrip("-").isdigit() else None
    quality = str(body.get("quality") or "auto")
    room_id = body.get("room_id")
    if not isinstance(room_id, str) or not watch_together.shares_library_title(room_id, claims, item_id):
        room_id = ""
    if room_id and quality in {"480p", "720p"}:
        quality = "auto"
    bitrate = QUALITY_BITRATES.get(quality)
    previous = body.get("replace_token")
    if isinstance(previous, str) and previous in _SESSIONS and _SESSIONS[previous].user == uid:
        await _stop_session(_SESSIONS.pop(previous))

    row = await jf._get(f"/Users/{uid}/Items/{item_id}", Fields=ITEM_FIELDS + ",MediaSources,Trickplay")
    if not isinstance(row, dict) or not row.get("Id"):
        raise HTTPException(status_code=404, detail="Title not found")
    kind = str(row.get("Type") or "")
    if kind in {"Series", "Season"}:
        raise HTTPException(status_code=400, detail="Choose an episode to play")
    series_id = str(row.get("SeriesId") or "") if kind == "Episode" else ""
    episode_tracks = {}
    if series_id:
        saved = user_preferences.get_preferences(_series_track_key(uid, series_id))
        prior = body.get("episode_tracks")
        if isinstance(prior, dict) and prior.get("series_id") == series_id:
            episode_tracks = {
                key: _track_choice(prior[key]) if isinstance(prior[key], dict) else None
                for key in ("audio", "subtitle") if key in prior
            }
            # A confirmed local choice may still be on its way to the server.
            if prior.get("subtitle_pending") is True and "subtitle" in episode_tracks:
                saved.pop("subtitle", None)
        episode_tracks.update(saved)
    known = [s for s in row.get("MediaSources") or [] if isinstance(s, dict) and s.get("Id")]
    media_source_id = str(known[0]["Id"]) if known else item_id
    ud = row.get("UserData") if isinstance(row.get("UserData"), dict) else {}
    position = jf.resume_ticks(row) / TICKS
    start = body.get("start_seconds")
    resume_key = _resume_track_key(uid, item_id)
    resume_tracks = {}
    if not isinstance(start, (int, float)) and position > 0:
        resume_tracks = user_preferences.get_preferences(resume_key)

    # A browser plays a file's first audio track only; any other track (chosen,
    # or Jellyfin's default for this user) needs a stream that carries it.
    payload = await _playback_info(uid, item_id, media_source_id, direct=audio is None and bitrate is None,
                                   audio=audio, bitrate=bitrate, **({"client": native} if native else {}))
    sources = [s for s in payload.get("MediaSources") or [] if isinstance(s, dict)]
    direct = next((s for s in sources if s.get("SupportsDirectPlay")), None)
    if native and (audio is not None or bitrate is not None):
        direct = None
    candidate = direct or next((s for s in sources if s.get("TranscodingUrl")), {})
    indexes = [s["Index"] for s in _audio_streams(candidate)]
    selected = (indexes[0] if indexes else None) if direct else _streamed_audio(candidate)
    wanted = None
    if audio is None and (resume_tracks or episode_tracks):
        available_audio, _ = _tracks(candidate, None)
        wanted = _resume_track(available_audio, resume_tracks.get("audio"), str(candidate.get("Id") or media_source_id))
        if wanted is None:
            wanted = _episode_track(available_audio, episode_tracks.get("audio"))
    if wanted is None and direct:
        wanted = direct.get("DefaultAudioStreamIndex")
    if wanted in indexes and wanted != selected:
        allow_direct = bitrate is None and wanted == indexes[0]
        # Keep a native re-negotiation on the source whose tracks we inspected.
        if native:
            media_source_id = str(candidate.get("Id") or media_source_id)
        payload = await _playback_info(uid, item_id, media_source_id, direct=allow_direct, audio=wanted, bitrate=bitrate,
                                       **({"client": native} if native else {}))
        sources = [s for s in payload.get("MediaSources") or [] if isinstance(s, dict)]
        direct = next((s for s in sources if s.get("SupportsDirectPlay")), None) if allow_direct else None
    play_session_id = str(payload.get("PlaySessionId") or uuid.uuid4().hex)
    if direct is not None:
        indexes = [s["Index"] for s in _audio_streams(direct)]
        selected = indexes[0] if indexes else None
        audio_tracks, subs = _tracks(direct, selected)
        query = urlencode({"Static": "true", "MediaSourceId": direct.get("Id") or media_source_id})
        session_kind, locator, source = "file", f"{jf._base()}/Videos/{item_id}/stream?{query}", direct
    else:
        source = next((s for s in sources if s.get("TranscodingUrl")), None)
        if source is None:
            raise HTTPException(status_code=502, detail="Jellyfin returned no browser-playable stream")
        locator = _without_secrets(urljoin(f"{jf._base()}/", str(source["TranscodingUrl"]).lstrip("/")))
        selected = _streamed_audio(source)
        audio_tracks, subs = _tracks(source, selected)
        session_kind = "hls"

    playing_audio = next((_track_choice(track) for track in audio_tracks if track["selected"]), None)
    remember_audio = bool(series_id and body.get("remember_audio") is True and audio is not None
                          and audio == selected and playing_audio)
    if remember_audio:
        episode_tracks["audio"] = playing_audio
        try:
            user_preferences.update_preferences(_series_track_key(uid, series_id), {"audio": playing_audio})
        except OSError:
            logger.warning("Could not save Watch audio preference", exc_info=True)

    runtime = (row.get("RunTimeTicks") or source.get("RunTimeTicks") or 0) / TICKS
    if isinstance(start, (int, float)) and math.isfinite(start):
        position = max(0, min(float(start), runtime or float(start)))
    segments = await _segments(item_id)
    outro = _outro_start(segments, runtime)
    session = StreamSession(
        token=secrets.token_urlsafe(24), user=uid, item_id=item_id,
        media_source_id=str(source.get("Id") or media_source_id), play_session_id=play_session_id,
        kind=session_kind, locator=locator, subtitles=subs, audio_index=selected, runtime_seconds=runtime,
        series_id=series_id, episode_resume_key=resume_key, episode_audio=playing_audio if resume_key else None,
        last_position=position, was_played=bool(ud.get("Played")), outro_start=outro,
    )
    trickplay = _trickplay(row, session.media_source_id) or _trickplay(row, media_source_id)
    session.trickplay_width = trickplay["width"] if trickplay else None
    # Browser room sharing predates capability negotiation. Do not adopt another
    # client's encode until room compatibility includes its device constraints.
    session.encoding = _shareable_encoding(session, source) if native is None else None
    # PlaybackInfo and the library access check both ran with this viewer's ID.
    # Recheck membership after those calls; the room may have changed meanwhile.
    if room_id and watch_together.shares_library_title(room_id, claims, item_id):
        _use_room_encoding(session, room_id)
    _store(session)
    base = f"/api/v1/watch/stream/{session.token}"
    if trickplay:
        trickplay["url"] = f"{base}/trickplay/{{index}}.jpg"
    if remember_audio or (body.get("remember_audio") is True and audio is not None and audio == selected):
        _save_episode_tracks(session, None)
    card = _card(row)
    await _report(session, "/Sessions/Playing", position, paused=False)
    carried_subtitle = {}
    if "subtitle" in resume_tracks:
        saved_subtitle = resume_tracks["subtitle"]
        sub_index = _resume_track(subs.values(), saved_subtitle, session.media_source_id, subtitles=True)
        subtitle_preference = saved_subtitle["choice"] if saved_subtitle else None
    else:
        subtitle_preference = episode_tracks.get("subtitle")
        sub_index = _episode_track(subs.values(), subtitle_preference, subtitles=True)
    if "subtitle" in resume_tracks or "subtitle" in episode_tracks:
        carried_subtitle = {
            "episode_subtitle_index": sub_index if sub_index is not None else -1,
            "subtitle_preference": subtitle_preference,
        }
    return JSONResponse({
        "token": session.token,
        "history_reports": True,
        "kind": session_kind,
        "url": f"{base}/master.m3u8" if session_kind == "hls" else f"{base}/file",
        "item": card,
        "start_seconds": position,
        "duration": round(runtime, 2),
        "audio": audio_tracks,
        "subtitles": [{**s, "url": f"{base}/subs/{i}.vtt"} for i, s in subs.items()],
        "segments": segments,
        "trickplay": trickplay,
        "can_fetch_subtitles": not subs,
        "next": await _next_episode(uid, row),
        "quality": quality,
        "episode_tracks": episode_tracks,
        **({"playback": {
            "client": "android-media3",
            "method": "direct_play" if session_kind == "file" else "hls",
            "reason": "jellyfin_direct_play" if session_kind == "file" else "jellyfin_hls_fallback",
            "switches_audio_in_file": False,
            "subtitle_delivery": "external_vtt",
        }} if native else {}),
        **carried_subtitle,
    })


async def _report(session: StreamSession, path: str, position: float, *, paused: bool,
                  subtitle: Optional[int] = None, omit_play_session_id: bool = False) -> None:
    encoding = session.encoding
    play_id = encoding.play_session_id if encoding and encoding.room_id else session.play_session_id
    await _post(path, {
        "ItemId": session.item_id, "MediaSourceId": session.media_source_id,
        **({} if omit_play_session_id else {"PlaySessionId": play_id}), "PositionTicks": int(max(0, position) * TICKS),
        "IsPaused": paused, "AudioStreamIndex": session.audio_index,
        "SubtitleStreamIndex": subtitle if subtitle is not None else -1,
        "PlayMethod": "DirectPlay" if session.kind == "file" else "Transcode",
    }, timeout=5.0)


async def _stop_session(session: StreamSession) -> None:
    if session.kind == "handoff":
        return
    encoding = session.encoding
    shared = bool(encoding and encoding.room_id)
    now = time.monotonic()
    has_viewers = shared and any(s.encoding is encoding and now - s.touched <= SESSION_IDLE_SECONDS
                                 for s in _SESSIONS.values())
    # Jellyfin stops the job identified by a Stopped event. For a room, release
    # the encoder explicitly once the last stream token has been removed.
    await _report(session, "/Sessions/Playing/Stopped", session.last_position, paused=True, omit_play_session_id=shared)
    if session.kind == "hls" and not has_viewers:
        await _send("DELETE", "/Videos/ActiveEncodings", {
            "DeviceId": encoding.device_id if encoding else "homelab-local",
            "PlaySessionId": encoding.play_session_id if encoding else session.play_session_id,
        })


@router.post("/progress")
async def watch_progress(req: Request):
    uid = _user(require_auth(req))
    body = await _json_body(req)
    session = _session(str(body.get("token") or ""), allow_handoff=True)
    if session.user != uid:
        raise HTTPException(status_code=403, detail="Not your stream")
    try:
        position = None if body.get("position") is None else float(body["position"])
        if position is not None:
            if not math.isfinite(position):
                raise ValueError
            position = max(0.0, min(position, session.runtime_seconds or position))
    except (TypeError, ValueError, OverflowError):
        raise HTTPException(status_code=400, detail="Invalid playback position")
    event = str(body.get("event") or "progress")
    if event not in {"progress", "pause", "checkpoint", "stop", "advance", "ended"}:
        raise HTTPException(status_code=400, detail="Invalid playback event")
    terminal = event in {"stop", "advance", "ended"}
    subtitle = body.get("subtitle_index")
    subtitle = int(subtitle) if isinstance(subtitle, int) else None
    changed = False
    saved = True
    async with _history_lock(uid, session.item_id):
        sequence = body.get("sequence")
        handoff = session.kind == "handoff"
        if _SESSIONS.get(session.token) is not session:
            return JSONResponse({"ok": True, "changed": False})
        if type(sequence) is int and sequence <= session.last_report_sequence:
            if terminal and not handoff:
                _SESSIONS.pop(session.token, None)
            return JSONResponse({"ok": True, "changed": False},
                                background=BackgroundTask(_stop_session, session) if terminal and not handoff else None)
        previous = session.last_position
        if not handoff:
            if type(sequence) is int:
                session.last_report_sequence = sequence
            if position is not None:
                session.last_position = position
            if terminal:
                _SESSIONS.pop(session.token, None)
        credits_at = session.outro_start
        if session.kind == "handoff" and event == "advance" and position is not None:
            segments = await _segments(session.item_id, timeout=1.5)
            credits_at = _outro_start(segments, session.runtime_seconds)
        if credits_at is None and session.runtime_seconds:
            credits_at = max(session.runtime_seconds - 20, session.runtime_seconds * .95)
        end_tolerance = max(2, min(12, session.runtime_seconds * .01))
        natural_end = event == "ended" and position is not None and (
            not session.runtime_seconds or position >= session.runtime_seconds - end_tolerance
        )
        finished = natural_end or (
            event == "advance" and position is not None and credits_at is not None and position >= credits_at
        )
        # Write viewer history before the transport report or encoder cleanup,
        # which can be slow and do not determine whether the viewer watched it.
        if session.save_history and not session.was_played:
            if finished:
                changed = saved = await _set_played(uid, session.item_id, True)
            elif position is not None and (position >= 1 or previous > 0 or session.has_history):
                changed = saved = await _save_position(uid, session.item_id, position)
        if session.save_history and session.kind == "handoff":
            try:
                changed = _save_handoff_tracks(session, body.get("tracks")) or changed
            except OSError:
                saved = False
        if changed and not session.has_history:
                session.has_history = True
                for other in _SESSIONS.values():
                    if (other.user, other.item_id) == (uid, session.item_id) and other.started < session.started:
                        other.save_history = False
        if (session.kind != "handoff" and session.save_history and session.episode_resume_key
                and position is not None and position > 5 and not finished):
            _save_episode_tracks(session, body.get("resume_subtitle_index"))
        # A dropped connection can leave the TV retrying the same final report.
        # Keep its session and sequence available until Jellyfin accepts the save.
        if handoff and saved:
            if type(sequence) is int:
                session.last_report_sequence = sequence
            if position is not None:
                session.last_position = position
            if terminal:
                _SESSIONS.pop(session.token, None)

    if (session.kind != "handoff" and not terminal and event != "checkpoint"
            and position is not None and _SESSIONS.get(session.token) is session):
        await _report(session, "/Sessions/Playing/Progress", position, paused=bool(body.get("paused")), subtitle=subtitle)
    cleanup = BackgroundTask(_stop_session, session) if terminal else None
    if not saved:
        return JSONResponse({"detail": "Jellyfin could not save your playback progress"}, status_code=502, background=cleanup)
    return JSONResponse({"ok": True, "changed": changed, "played": session.was_played or (finished and changed)},
                        background=cleanup)


# ── stream proxy (token in the path: <video> and <track> cannot send headers)

_SEGMENT_TIMEOUT = httpx.Timeout(60, connect=6)


def _stream_client(req: Request, timeout: float | httpx.Timeout) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=timeout, follow_redirects=True, trust_env=False,
                             transport=getattr(req.state, "watch_stream_transport", None))


async def _fetch_text(req: Request, url: str, what: str, timeout: float | httpx.Timeout = 20.0) -> httpx.Response:
    try:
        async with _stream_client(req, timeout) as client:
            r = await client.get(url, headers=jf._headers())
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="The video source could not be reached")
    if r.status_code >= 400:
        logger.warning("Watch %s failed with status %s", what, r.status_code)
        raise HTTPException(status_code=502, detail="The video source refused the request")
    return r


@router.get("/stream/{token}/master.m3u8")
async def stream_master(token: str):
    session = _session(token)
    if session.kind != "hls":
        raise HTTPException(status_code=404, detail="Not an HLS stream")
    text = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=8000000,CODECS=\"avc1.640028,mp4a.40.2\"\nmain.m3u8\n"
    return PlainTextResponse(text, media_type="application/vnd.apple.mpegurl", headers={"Cache-Control": "no-store"})


@router.get("/stream/{token}/main.m3u8")
async def stream_playlist(token: str, req: Request):
    session = _session(token)
    if session.kind != "hls":
        raise HTTPException(status_code=404, detail="Not an HLS stream")
    upstream = session.variant or session.locator
    r = await _fetch_text(req, upstream, "playlist")
    if "#EXT-X-STREAM-INF" in r.text:
        variant = next((ln.strip() for ln in r.text.splitlines() if ln.strip() and not ln.startswith("#")), None)
        if not variant:
            raise HTTPException(status_code=502, detail="The video source returned an empty playlist")
        session.variant = upstream = _without_secrets(str(r.url.join(variant)))
        r = await _fetch_text(req, upstream, "playlist")
    base = r.url
    lines, segments = [], []
    for raw in r.text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            if 'URI="' in line:
                raise HTTPException(status_code=502, detail="Unsupported playlist feature")
            lines.append(line)
            continue
        segments.append(_without_secrets(str(base.join(line))))
        lines.append(f"seg/{len(segments) - 1}.ts")
    session.segments = segments
    return PlainTextResponse("\n".join(lines) + "\n", media_type="application/vnd.apple.mpegurl",
                             headers={"Cache-Control": "no-store"})


class _WatchStreamResponse(StreamingResponse):
    def __init__(self, upstream: httpx.Response, client: httpx.AsyncClient, **kwargs) -> None:
        self._upstream = upstream
        self._client = client
        super().__init__(upstream.aiter_bytes(64 * 1024), **kwargs)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            # A seek or closed player can cancel delivery between chunks. Return
            # the upstream connection even if the iterator never resumes.
            with anyio.CancelScope(shield=True):
                try:
                    await self._upstream.aclose()
                finally:
                    await self._client.aclose()


async def _proxy_stream(req: Request, url: str, extra: dict, content_type: Optional[str] = None) -> StreamingResponse:
    client = _stream_client(req, _SEGMENT_TIMEOUT)
    try:
        upstream = await client.send(client.build_request("GET", url, headers={**jf._headers(), **extra}), stream=True)
    except BaseException as exc:
        with anyio.CancelScope(shield=True):
            await client.aclose()
        if isinstance(exc, httpx.HTTPError):
            raise HTTPException(status_code=502, detail="The video source could not be reached") from exc
        raise
    if upstream.status_code >= 400:
        status = 416 if upstream.status_code == 416 else 502
        with anyio.CancelScope(shield=True):
            try:
                await upstream.aclose()
            finally:
                await client.aclose()
        raise HTTPException(status_code=status, detail="The video source refused the request")
    headers = {k: upstream.headers[k] for k in ("content-length", "content-range", "accept-ranges") if k in upstream.headers}
    headers.setdefault("accept-ranges", "bytes")
    headers["Cache-Control"] = "no-store"
    return _WatchStreamResponse(upstream, client, status_code=upstream.status_code, headers=headers,
                                media_type=content_type or upstream.headers.get("content-type") or "application/octet-stream")


@router.get("/stream/{token}/seg/{index}.ts")
async def stream_segment(token: str, index: int, req: Request):
    session = _session(token)
    if session.kind != "hls":
        raise HTTPException(status_code=404, detail="Not an HLS stream")
    if not session.segments:
        await stream_playlist(token, req)
    if not 0 <= index < len(session.segments):
        raise HTTPException(status_code=404, detail="Unknown segment")
    return await _proxy_stream(req, session.segments[index], {}, "video/mp2t")


@router.get("/stream/{token}/file")
async def stream_file(token: str, req: Request):
    session = _session(token)
    if session.kind != "file":
        raise HTTPException(status_code=404, detail="Not a file stream")
    extra = {"Range": req.headers["range"]} if req.headers.get("range") else {}
    return await _proxy_stream(req, session.locator, extra)


@router.get("/stream/{token}/subs/{index}.vtt")
async def stream_subtitle(token: str, index: int, req: Request):
    session = _session(token)
    sub = session.subtitles.get(index)
    if sub is None:
        raise HTTPException(status_code=404, detail="Unknown subtitle track")
    text = session.caption_text.get(index)
    if text is None:
        url = f"{jf._base()}/Videos/{session.item_id}/{session.media_source_id}/Subtitles/{index}/0/Stream.vtt"
        text = (await _fetch_text(req, url, "subtitle", timeout=httpx.Timeout(120, connect=6))).text
        if sub.get("codec") in {"ass", "ssa"}:
            text = ASS_BRACES.sub("", text)
        session.caption_text[index] = text
    return PlainTextResponse(text, media_type="text/vtt", headers={"Cache-Control": "no-store"})


@router.get("/stream/{token}/trickplay/{index}.jpg")
async def stream_trickplay(token: str, index: int):
    """One trickplay sheet (a grid of scrub-preview thumbnails)."""
    session = _session(token)
    if not session.trickplay_width or not 0 <= index < 10_000:
        raise HTTPException(status_code=404, detail="No previews for this title")
    query = urlencode({"MediaSourceId": session.media_source_id})
    url = f"{jf._base()}/Videos/{session.item_id}/Trickplay/{session.trickplay_width}/{index}.jpg?{query}"
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(15, connect=6), trust_env=False) as client:
            r = await client.get(url, headers=jf._headers())
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Previews could not be reached")
    if r.status_code >= 400:
        raise HTTPException(status_code=404, detail="No preview sheet")
    return Response(r.content, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=3600"})


# ── missing subtitles: ask Jellyfin's subtitle providers (OpenSubtitles) ─────

_LANG_RE = re.compile(r"^[a-z]{3}$")
# Jellyfin answers the download request only after the plugin has signed in to
# opensubtitles.com, fetched a link and saved the file, which can take well over
# ten seconds. It answers 204 even when the download failed, so success is only
# known once the new track shows up on the item.
SUBTITLE_SEARCH_SECONDS = 25.0
SUBTITLE_DOWNLOAD_SECONDS = 45.0
SUBTITLE_WAIT_SECONDS = 15.0
SUBTITLE_BUDGET_SECONDS = 80.0   # the browser gives up on this request after 90 s
SUBTITLE_ATTEMPTS = 2            # each download counts against the daily opensubtitles quota


def _rank_subtitle(option: dict) -> tuple:
    return (bool(option.get("IsHashMatch")), not option.get("IsForced"), not option.get("HearingImpaired"),
            float(option.get("CommunityRating") or 0), int(option.get("DownloadCount") or 0))


async def _source_subtitles(uid: str, session: StreamSession) -> dict[int, dict]:
    row = await jf._get(f"/Users/{uid}/Items/{session.item_id}", Fields="MediaSources,MediaStreams")
    sources = [s for s in (row.get("MediaSources") if isinstance(row, dict) else None) or [] if isinstance(s, dict)]
    source = next((s for s in sources if str(s.get("Id")) == session.media_source_id), sources[0] if sources else None)
    if source is None:
        return {}
    return _tracks(source, session.audio_index)[1]


def _has_subtitle_language(tracks: dict[int, dict], language: str) -> bool:
    aliases = {"eng", "en", "en-us", "en-gb"} if language == "eng" else {language}
    return any(str(track.get("language") or "").casefold() in aliases for track in tracks.values())


async def _fetch_verified_episode_subtitle(uid: str, session: StreamSession, language: str,
                                           budget_end: float) -> dict[int, dict]:
    if not session.series_id or language != "eng" or time.monotonic() >= budget_end:
        return {}
    try:
        async with asyncio.timeout(max(0, budget_end - time.monotonic())):
            item = await jf._get(f"/Users/{uid}/Items/{session.item_id}", Fields="Path,MediaSources,MediaStreams")
            source = next((s for s in item.get("MediaSources") or [] if isinstance(s, dict)
                           and s.get("Id") == session.media_source_id), None)
            if not source or not item.get("Path") or source.get("Path") != item["Path"]:
                return {}
            tracks = _tracks(source, session.audio_index)[1]
            if _has_subtitle_language(tracks, language):
                return tracks
            references = [index for index, track in tracks.items() if not track["external"] and not track["forced"]
                          and track["role"] == "dialogue"]
            if not references:
                return {}
            options = await jf._get(f"/Items/{session.item_id}/RemoteSearch/Subtitles/{language}",
                                    timeout=SUBTITLE_SEARCH_SECONDS, isPerfectMatch="false")
            candidates = [option for option in _items(options) if subtitle_matching.episode_candidate(item, option, language)]
            verified = await subtitle_matching.verified_srt(
                item, source, sorted(candidates, key=_rank_subtitle, reverse=True), references, session.runtime_seconds,
            )
            if not verified:
                return {}
            tracks = await _source_subtitles(uid, session)
            if _has_subtitle_language(tracks, language):
                return tracks
            text, hearing_impaired = verified
            status = await _send("POST", f"/Videos/{session.item_id}/Subtitles", {}, {
                "Language": language, "Format": "srt", "Data": b64encode(text.encode("utf-8")).decode("ascii"),
                "IsForced": False, "IsHearingImpaired": hearing_impaired,
            })
            if status >= 400:
                return {}
            deadline = min(time.monotonic() + SUBTITLE_WAIT_SECONDS, budget_end)
            while time.monotonic() < deadline:
                tracks = await _source_subtitles(uid, session)
                if _has_subtitle_language(tracks, language):
                    return tracks
                await asyncio.sleep(1.5)
    except TimeoutError:
        return {}
    return {}


async def fetch_missing_subtitles(uid: str, session: StreamSession, language: str) -> dict[int, dict]:
    """Prefer exact file matches and verify timing before adding episode alternatives."""
    found = await _source_subtitles(uid, session)
    if _has_subtitle_language(found, language):
        return found
    budget_end = time.monotonic() + SUBTITLE_BUDGET_SECONDS
    options = await jf._get(f"/Items/{session.item_id}/RemoteSearch/Subtitles/{language}",
                            timeout=SUBTITLE_SEARCH_SECONDS, isPerfectMatch="true")
    options = [
        o for o in options if isinstance(o, dict) and o.get("Id") and o.get("IsHashMatch") is True
    ] if isinstance(options, list) else []
    for option in sorted(options, key=_rank_subtitle, reverse=True)[:SUBTITLE_ATTEMPTS]:
        left = budget_end - time.monotonic()
        if left < 5:
            break
        sub_id = quote(str(option["Id"]), safe="")
        status = await _send("POST", f"/Items/{session.item_id}/RemoteSearch/Subtitles/{sub_id}", {},
                             timeout=min(SUBTITLE_DOWNLOAD_SECONDS, left))
        if 400 <= status < 599:
            continue  # refused outright (not allowed, unknown id): nothing was downloaded
        # 204, or no answer yet (599): the file may still be on its way, so wait for it.
        deadline = min(time.monotonic() + SUBTITLE_WAIT_SECONDS, budget_end)
        while True:
            found = await _source_subtitles(uid, session)
            if _has_subtitle_language(found, language):
                return found
            if time.monotonic() >= deadline:
                break
            await asyncio.sleep(1.5)
        if status == 599:
            return {}  # Jellyfin is still busy with this download: don't start another
    return await _fetch_verified_episode_subtitle(uid, session, language, budget_end)


@router.post("/stream/{token}/subtitles/fetch")
async def stream_fetch_subtitles(token: str, req: Request):
    uid = _user(require_auth(req))
    session = _session(token)
    if session.user != uid:
        raise HTTPException(status_code=403, detail="Not your stream")
    body = await _json_body(req)
    language = str(body.get("language") or "eng").lower()
    if not _LANG_RE.match(language):
        language = "eng"
    lock = _SUBTITLE_LOCKS.setdefault(session.item_id, asyncio.Lock())
    async with lock:
        key = session.item_id, session.media_source_id, language
        cooling_down = _SUBTITLE_MISSES.get(key, 0) > time.monotonic()
        if cooling_down:
            subs = await _source_subtitles(uid, session)
        else:
            subs = await fetch_missing_subtitles(uid, session, language)
        if _has_subtitle_language(subs, language):
            _SUBTITLE_MISSES.pop(key, None)
        elif not cooling_down:
            _SUBTITLE_MISSES[key] = time.monotonic() + 300
            _SUBTITLE_MISSES.move_to_end(key)
            while len(_SUBTITLE_MISSES) > 128:
                _SUBTITLE_MISSES.popitem(last=False)
        if subs and subs != session.subtitles:
            session.subtitles = subs
            session.caption_text.clear()
    base = f"/api/v1/watch/stream/{session.token}"
    return JSONResponse({"subtitles": [{**s, "url": f"{base}/subs/{i}.vtt"} for i, s in session.subtitles.items()]})
