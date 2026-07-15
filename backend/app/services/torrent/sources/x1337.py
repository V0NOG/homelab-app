"""
1337x via py1337x (sync library wrapped in asyncio.to_thread).
"""
import asyncio
import logging
from datetime import datetime, timezone
from typing import Optional

from .base import TorrentResult, TorrentSource

logger = logging.getLogger("sources.1337x")

_CATEGORIES: dict[str, str] = {
    "all": "All",
    "movies": "Movies",
    "tv": "TV",
    "music": "Music",
    "games": "Games",
    "apps": "Apps",
    "anime": "Anime",
    "documentaries": "Documentaries",
    "xxx": "XXX",
    "other": "Other",
}


def _import_py1337x():
    try:
        from py1337x import Py1337x
        return Py1337x
    except ImportError:
        try:
            # PyPI 0.3 installs a capitalized package directory.
            from Py1337x import Py1337x
            return Py1337x
        except ImportError:
            return None


def _parse_size(s: str) -> int:
    """Convert size string to bytes."""
    if not s:
        return 0
    s = s.strip().upper()
    try:
        for suffix, mult in [("TB", 10**12), ("GB", 10**9), ("MB", 10**6), ("KB", 10**3), ("B", 1)]:
            if suffix in s:
                return int(float(s.replace(suffix, "").strip()) * mult)
    except Exception:
        pass
    return 0


def _search_sync(query: str, category: str, page: int) -> list[dict]:
    """Run synchronous py1337x search — called via asyncio.to_thread."""
    Py1337x = _import_py1337x()
    if not Py1337x:
        return []
    try:
        p = Py1337x()
        cat = _CATEGORIES.get(category, "All")
        try:
            results = p.search(query, page=page, category=cat if cat != "All" else None)
        except TypeError:
            # PyPI 0.3 exposes a simpler API and returns fully populated dicts.
            legacy = p.search(query, removeZeroSeeds=False, smallToLargeTorrents=False)
            items = []
            for row in legacy or []:
                magnet = str(row.get("MagnetLink") or "")
                if not magnet:
                    continue
                import urllib.parse
                parsed = urllib.parse.parse_qs(urllib.parse.urlparse(magnet).query)
                xt = (parsed.get("xt") or [""])[0]
                items.append({
                    "title": str(row.get("title") or ""),
                    "magnet": magnet,
                    "info_hash": xt.split(":")[-1] if xt else "",
                    "seeders": int(row.get("Seeders") or 0),
                    "leechers": int(row.get("Leechers") or 0),
                    "size_bytes": int(float(row.get("Total_size_in_MB") or 0) * 1024 * 1024),
                    "uploader": str(row.get("Uploaded By") or ""),
                    "category": cat,
                })
            return items
        items = []
        for r in (results.items or []):
            try:
                info = p.info(r.link)
                magnet = info.magnet or ""
                if not magnet:
                    continue
                # Extract info_hash from magnet
                import urllib.parse
                parsed = urllib.parse.parse_qs(urllib.parse.urlparse(magnet).query)
                xt = (parsed.get("xt") or [""])[0]
                info_hash = xt.split(":")[-1] if xt else ""
                items.append({
                    "title": r.name or "",
                    "magnet": magnet,
                    "info_hash": info_hash,
                    "seeders": int(r.seeders or 0),
                    "leechers": int(r.leechers or 0),
                    "size_bytes": _parse_size(r.size or ""),
                    "uploader": r.uploader or "",
                    "category": r.category or cat,
                })
            except Exception as e:
                logger.debug("1337x info fetch failed for %s: %s", getattr(r, "link", "?"), e)
                continue
        return items
    except Exception as e:
        logger.warning("1337x search failed: %s", e)
        return []


class X1337Source(TorrentSource):
    name = "1337x"
    categories = _CATEGORIES

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        if not _import_py1337x():
            logger.warning("py1337x not installed — 1337x source unavailable")
            return []
        items = await asyncio.to_thread(_search_sync, query, category, page)
        results = []
        for item in items:
            results.append(TorrentResult(
                title=item["title"],
                magnet=item["magnet"],
                info_hash=item["info_hash"],
                seeders=item["seeders"],
                leechers=item["leechers"],
                size_bytes=item["size_bytes"],
                source="1337x",
                category=item["category"],
                uploader=item["uploader"],
                uploaded_at=None,
                is_trusted=False,
            ))
        return results
