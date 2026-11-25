"""
Jellyfin HTTP client — library status, recently-added, now-playing, refresh.
"""
import asyncio
import logging
import os
import tempfile
import time
from pathlib import Path
from typing import Any, Optional
from xml.etree import ElementTree

import httpx

from app.config import get_settings

logger = logging.getLogger("services.jellyfin")

_LIBRARY_CACHE: set = set()
_LIBRARY_LOCK = asyncio.Lock()
_LIBRARY_LAST_FETCH: float = 0.0
_LIBRARY_TTL = 3600.0  # refresh library cache hourly

_EMBY_AUTH = 'MediaBrowser Client="Homelab", Device="Server", DeviceId="homelab-local", Version="1.0"'


def write_series_nfo(folder: Path, title: str, year: str, tmdb_id: int, imdb_id: str = "", *, update: bool = False) -> bool:
    """Keep the verified series identity beside the media for future scans."""
    path = folder / "tvshow.nfo"
    def can_write() -> bool:
        if path.is_symlink():
            return False
        if not update:
            return not path.exists()
        try:
            root = ElementTree.parse(path).getroot()
            return root.tag == "tvshow" and root.get("atrium") == "true"
        except (OSError, ElementTree.ParseError):
            return False

    if not can_write():
        return False
    root = ElementTree.Element("tvshow", {"atrium": "true"})
    ElementTree.SubElement(root, "title").text = title
    if year:
        ElementTree.SubElement(root, "year").text = year
    ElementTree.SubElement(root, "uniqueid", {"type": "tmdb", "default": "true"}).text = str(tmdb_id)
    if imdb_id:
        ElementTree.SubElement(root, "uniqueid", {"type": "imdb"}).text = imdb_id
    data = ElementTree.tostring(root, encoding="utf-8", xml_declaration=True)
    with tempfile.NamedTemporaryFile(dir=folder, prefix=".tvshow-", suffix=".tmp", delete=False) as file:
        pending = Path(file.name)
        try:
            file.write(data)
            file.flush()
            os.fchmod(file.fileno(), 0o644)
            if not can_write():
                return False
            pending.replace(path)
            return True
        finally:
            pending.unlink(missing_ok=True)


def _headers(token: Optional[str] = None) -> dict:
    settings = get_settings()
    key = token or settings.jellyfin_api_key
    if not key:
        return {"Authorization": _EMBY_AUTH}
    # Jellyfin 12 only honours X-Emby-Token with EnableLegacyAuthorization on;
    # the token inside the Authorization header works everywhere.
    return {"Authorization": f'{_EMBY_AUTH}, Token="{key}"', "X-Emby-Token": key}


def _base() -> str:
    return get_settings().jellyfin_url.rstrip("/")


async def _get(path: str, *, timeout: float = 10.0, **params) -> dict:
    try:
        async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
            r = await client.get(f"{_base()}{path}", headers=_headers(), params=params)
        return r.json() if r.status_code < 400 else {}
    except Exception as e:
        logger.debug("Jellyfin GET %s failed: %s", path, e)
        return {}


async def refresh_library(library_id: Optional[str] = None) -> bool:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return False
    try:
        if library_id:
            url = f"{_base()}/Library/VirtualFolders/Refresh"
        else:
            url = f"{_base()}/Library/Refresh"
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            r = await client.post(url, headers=_headers())
        return r.status_code < 400
    except Exception:
        return False


async def _scan_running() -> Optional[bool]:
    """Return True if the library-scan scheduled task is running, False if
    idle, or None if it can't be determined."""
    data = await _get("/ScheduledTasks")
    tasks = data if isinstance(data, list) else (data.get("Items") if isinstance(data, dict) else None)
    if not isinstance(tasks, list):
        return None
    for t in tasks:
        key = (t.get("Key") or "")
        name = (t.get("Name") or "").lower()
        if key == "RefreshLibrary" or "scan media library" in name or "scan all libraries" in name:
            state = (t.get("State") or "").lower()
            return state in ("running", "cancelling")
    return None


async def refresh_library_twice(initial_delay: float = 5.0,
                                poll_interval: float = 5.0,
                                max_wait: float = 900.0) -> bool:
    """Trigger a library scan, wait for it to finish, then scan again.

    Works around a Jellyfin quirk where freshly-moved media is detected by
    the first scan but seasons/playback info don't fully resolve until a
    second scan. Runs in the background (callers fire-and-forget)."""
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return False

    if not await refresh_library():
        logger.warning("double-rescan: first scan failed to start")
        return False

    # Give the scan a moment to register as Running, then poll until Idle.
    await asyncio.sleep(initial_delay)
    waited = 0.0
    while waited < max_wait:
        running = await _scan_running()
        if running is False:
            break          # idle — first scan done
        if running is None:
            break          # can't tell — proceed to second scan anyway
        await asyncio.sleep(poll_interval)
        waited += poll_interval

    ok = await refresh_library()
    logger.info("double-rescan: second scan triggered (waited %.0fs for first)", waited)
    return ok


async def get_virtual_folders() -> list:
    data = await _get("/Library/VirtualFolders")
    if isinstance(data, list):
        return data
    return []


async def recently_added(parent_id: Optional[str] = None, limit: int = 20) -> list:
    # The legacy /Items/Latest endpoint requires a UserId in modern Jellyfin
    # and returns 400 without one. Use /Items with explicit sort instead —
    # works with just the admin API key, no per-user resolution needed.
    params = {
        "Limit": limit,
        "Recursive": "true",
        "SortBy": "DateCreated",
        "SortOrder": "Descending",
        "IncludeItemTypes": "Movie,Series",
        "Fields": "Overview,Genres,PrimaryImageAspectRatio,ProductionYear",
        "ImageTypeLimit": 1,
        "EnableImageTypes": "Primary",
    }
    if parent_id:
        params["ParentId"] = parent_id
    data = await _get("/Items", **params)
    if isinstance(data, list):
        return data[:limit]
    return (data.get("Items") or [])[:limit]


async def played_items(user_id: str, limit: int = 30) -> list:
    """Return a user's most recently played movies and series-level episodes.

    The recommendation caller passes the Jellyfin id embedded in the PiMedia
    login token, so history never leaks between PiMedia users.
    """
    identity = str(user_id or "").strip()
    if not identity:
        return []
    data = await _get(
        f"/Users/{identity}/Items",
        timeout=3.0,
        Recursive="true",
        IsPlayed="true",
        IncludeItemTypes="Movie,Episode",
        SortBy="DatePlayed",
        SortOrder="Descending",
        Fields="Overview,Genres,ProductionYear,ProviderIds,DateLastMediaAdded,UserData",
        ImageTypeLimit=1,
        EnableImageTypes="Primary",
        Limit=max(1, min(int(limit or 30), 100)),
    )
    rows = data if isinstance(data, list) else (data.get("Items") or [])
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        is_episode = str(row.get("Type") or "").lower() == "episode"
        title = (row.get("SeriesName") if is_episode else row.get("Name")) or ""
        if not title:
            continue
        provider_ids = row.get("SeriesProviderIds") if is_episode else row.get("ProviderIds")
        provider_ids = provider_ids if isinstance(provider_ids, dict) else {}
        tmdb_id = provider_ids.get("Tmdb") or provider_ids.get("TMDB") or ""
        key = f"{'tv' if is_episode else 'movie'}:{_normalise_title(title)}"
        if key in seen:
            continue
        seen.add(key)
        result.append({
            "title": title,
            "type": "tv" if is_episode else "movie",
            "tmdbId": tmdb_id,
            "year": row.get("ProductionYear") or "",
            "genres": row.get("Genres") or [],
            "overview": row.get("Overview") or "",
            "source": "jellyfin_history",
        })
        if len(result) >= limit:
            break
    return result


def resume_ticks(row: dict) -> int:
    data = row.get("UserData") if isinstance(row.get("UserData"), dict) else {}
    ticks = int(data.get("PlaybackPositionTicks") or 0)
    duration = int(row.get("RunTimeTicks") or 0)
    return ticks if not data.get("Played") and ticks > 0 and (not duration or ticks < duration) else 0


def continuation_key(row: dict) -> str:
    return str(row.get("SeriesId") or row.get("Id") or "")


async def resume_rows(user_id: str, limit: int, *, fields: str, parent_id: str = "") -> list[dict]:
    """Read recent resume records for the viewer and keep the latest per show."""
    identity = str(user_id or "").strip()
    if not identity:
        return []
    limit = max(1, min(limit, 30))
    data = await _get(
        f"/Users/{identity}/Items/Resume",
        timeout=3.0,
        Recursive="true",
        IncludeItemTypes="Movie,Episode",
        Fields=fields,
        ImageTypeLimit=1,
        EnableUserData="true",
        Limit=min(90, limit * 3),
        **({"ParentId": parent_id} if parent_id else {}),
    )
    rows = data if isinstance(data, list) else (data or {}).get("Items") or []
    distinct = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        key = continuation_key(row)
        if key and key not in distinct and resume_ticks(row):
            distinct[key] = row
        if len(distinct) >= limit:
            break
    return list(distinct.values())


async def resume_items(user_id: str, limit: int = 6) -> list:
    rows = await resume_rows(user_id, limit, fields="Overview,ProductionYear,UserData,PrimaryImageAspectRatio")
    result: list[dict[str, Any]] = []
    for row in rows:
        position = resume_ticks(row)
        runtime = int(row.get("RunTimeTicks") or 0)
        is_episode = str(row.get("Type") or "").lower() == "episode"
        series = str(row.get("SeriesName") or "").strip()
        episode = str(row.get("Name") or "").strip()
        title = series if is_episode and series else episode
        if not title:
            continue
        season_number = row.get("ParentIndexNumber")
        episode_number = row.get("IndexNumber")
        episode_code = ""
        if is_episode and season_number is not None and episode_number is not None:
            episode_code = f"S{int(season_number):02d} E{int(episode_number):02d}"
        subtitle = " · ".join(part for part in (episode_code, episode if is_episode else "Movie") if part)
        result.append({
            "id": str(row.get("Id") or ""),
            "image_id": str(row.get("SeriesId") or row.get("Id") or ""),
            "title": title,
            "subtitle": subtitle,
            "type": "episode" if is_episode else "movie",
            "progress_pct": round((position / runtime) * 100, 1) if runtime else 0,
            "position_ticks": position,
            "runtime_ticks": runtime,
        })
    return result


async def favorite_items(user_id: str, limit: int = 30) -> list:
    """Return movies and series the signed-in Jellyfin user has favourited."""
    identity = str(user_id or "").strip()
    if not identity:
        return []
    data = await _get(
        f"/Users/{identity}/Items",
        timeout=3.0,
        Recursive="true",
        IsFavorite="true",
        IncludeItemTypes="Movie,Series",
        SortBy="SortName",
        Fields="Overview,Genres,ProductionYear,ProviderIds,UserData",
        ImageTypeLimit=1,
        EnableImageTypes="Primary",
        Limit=max(1, min(int(limit or 30), 100)),
    )
    rows = data if isinstance(data, list) else (data.get("Items") or [])
    result: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in rows:
        title = str(row.get("Name") or "").strip()
        if not title:
            continue
        kind = "movie" if str(row.get("Type") or "").lower() == "movie" else "tv"
        key = f"{kind}:{_normalise_title(title)}"
        if key in seen:
            continue
        seen.add(key)
        provider_ids = row.get("ProviderIds") if isinstance(row.get("ProviderIds"), dict) else {}
        result.append({
            "title": title,
            "type": kind,
            "tmdbId": provider_ids.get("Tmdb") or provider_ids.get("TMDB") or "",
            "year": row.get("ProductionYear") or "",
            "genres": row.get("Genres") or [],
            "overview": row.get("Overview") or "",
            "source": "jellyfin_favorite",
        })
        if len(result) >= limit:
            break
    return result


async def now_playing() -> list:
    # Home-screen playback is optional; avoid tying regular UI polling to an
    # unavailable Jellyfin instance for the default 10-second client timeout.
    data = await _get("/Sessions", timeout=1.5)
    sessions = data if isinstance(data, list) else []
    result = []
    for session in sessions:
        np = session.get("NowPlayingItem")
        if not np:
            continue
        result.append({
            "user": (session.get("UserName") or ""),
            "title": np.get("Name") or "",
            "type": np.get("Type") or "",
            "series": np.get("SeriesName") or "",
            "progress_pct": round(
                (session.get("PlayState", {}).get("PositionTicks", 0) /
                 max(np.get("RunTimeTicks", 1), 1)) * 100, 1
            ),
        })
    return result


def _normalise_title(s: str) -> str:
    import re
    s = s.lower().strip()
    s = re.sub(r"[^\w\s]", "", s)
    return re.sub(r"\s+", " ", s).strip()


async def refresh_library_cache() -> None:
    global _LIBRARY_CACHE, _LIBRARY_LAST_FETCH
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return
    try:
        data = await _get("/Items", IncludeItemTypes="Movie,Series", Recursive=True,
                          Fields="OriginalTitle,ProductionYear", Limit=10000)
        items = data.get("Items") or []
        new_set: set = set()
        for item in items:
            name = item.get("Name") or ""
            year = item.get("ProductionYear")
            orig = item.get("OriginalTitle") or ""
            if name:
                new_set.add(_normalise_title(name))
                if year:
                    new_set.add(_normalise_title(f"{name} {year}"))
            if orig and orig != name:
                new_set.add(_normalise_title(orig))
        async with _LIBRARY_LOCK:
            _LIBRARY_CACHE = new_set
            _LIBRARY_LAST_FETCH = time.time()
        logger.info("Jellyfin library cache: %d titles", len(new_set))
    except Exception as e:
        logger.warning("Library cache refresh failed: %s", e)


async def check_titles(titles: list[str]) -> dict[str, bool]:
    async with _LIBRARY_LOCK:
        cache = _LIBRARY_CACHE
    return {t: _normalise_title(t) in cache for t in titles}


async def _matching_series_id(title: str, *, exact: bool = False, year: str = "", tmdb_id: str = "") -> str:
    settings = get_settings()
    if not settings.jellyfin_url or not settings.jellyfin_api_key:
        return ""
    if not title.strip():
        return ""
    data = await _get(
        "/Items",
        IncludeItemTypes="Series",
        Recursive="true",
        SearchTerm=title.strip(),
        Fields="OriginalTitle,ProductionYear,ProviderIds",
        Limit=12,
    )
    items = data.get("Items") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    wanted = _normalise_title(title)
    candidates = []
    for item in items or []:
        if not item.get("Id"):
            continue
        stored_id = str((item.get("ProviderIds") or {}).get("Tmdb") or "")
        if exact and tmdb_id and stored_id:
            if stored_id == tmdb_id:
                return str(item["Id"])
            continue
        stored_year = str(item.get("ProductionYear") or "")
        if exact and year and stored_year and year != stored_year:
            continue
        names = [item.get("Name") or "", item.get("OriginalTitle") or ""]
        if any(_normalise_title(name) == wanted for name in names if name):
            candidates.append((bool(year and year == stored_year), item))
    if candidates:
        return str(max(candidates, key=lambda candidate: candidate[0])[1]["Id"])
    return str((items[0] or {}).get("Id") or "") if items and not exact else ""


async def series_has_season(title: str, season: int) -> bool:
    """Return whether Jellyfin already has a season for a matching series.

    Title-level duplicate checks are too broad for TV: a user can own one
    season and still legitimately request another. This queries Jellyfin
    directly so season requests are blocked only when that season exists.
    """
    season_num = int(season or 0)
    if not title.strip() or season_num <= 0:
        return False
    series_id = await _matching_series_id(title)
    if not series_id:
        return False
    seasons_data = await _get(f"/Shows/{series_id}/Seasons")
    seasons = seasons_data.get("Items") if isinstance(seasons_data, dict) else (seasons_data if isinstance(seasons_data, list) else [])
    for row in seasons or []:
        try:
            number = int(row.get("IndexNumber") or 0)
        except Exception:
            number = 0
        if number == season_num:
            return True
    return False


async def series_has_episode(title: str, season: int, episode: int) -> bool:
    """Return whether an exact TV episode is already present in Jellyfin.

    A season container can exist while one or more released episodes are
    missing. Episode downloads must therefore compare SxxExx, not merely the
    series or season title.
    """
    season_num = int(season or 0)
    episode_num = int(episode or 0)
    if not title.strip() or season_num <= 0 or episode_num <= 0:
        return False
    series_id = await _matching_series_id(title)
    if not series_id:
        return False
    data = await _get(
        f"/Shows/{series_id}/Episodes",
        Season=season_num,
        Fields="IndexNumber,ParentIndexNumber",
        Limit=500,
    )
    rows = data.get("Items") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    for row in rows or []:
        try:
            row_episode = int(row.get("IndexNumber") or 0)
            row_season = int(row.get("ParentIndexNumber") or season_num)
        except Exception:
            continue
        if row_season == season_num and row_episode == episode_num:
            return True
    return False


async def series_episode_numbers(title: str, *, exact: bool = False, year: str = "", tmdb_id: str = "") -> dict[int, list[int]]:
    """Return the exact episode numbers Jellyfin owns, grouped by season."""
    if not title.strip():
        return {}
    series_id = await (_matching_series_id(title, exact=True, year=year, tmdb_id=tmdb_id) if exact else _matching_series_id(title))
    if not series_id:
        return {}
    data = await _get(
        f"/Shows/{series_id}/Episodes",
        Fields="IndexNumber,IndexNumberEnd,ParentIndexNumber",
        Limit=2000,
    )
    rows = data.get("Items") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    grouped: dict[int, set[int]] = {}
    for row in rows or []:
        try:
            season = int(row["ParentIndexNumber"])
            episode = int(row["IndexNumber"])
        except (KeyError, TypeError, ValueError):
            continue
        if season < 0 or (season == 0 and not exact) or episode <= 0:
            continue
        numbers = grouped.setdefault(season, set())
        numbers.add(episode)
        last = row.get("IndexNumberEnd")
        if exact and type(last) is int and episode < last <= 999:
            numbers.update(range(episode + 1, last + 1))
    return {season: sorted(episodes) for season, episodes in grouped.items()}
