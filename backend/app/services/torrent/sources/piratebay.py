"""
The Pirate Bay via apibay.org (official JSON API, no scraping).
"""
import asyncio
import logging
import re
from datetime import datetime, timezone

import httpx

from .base import TorrentResult, TorrentSource, build_magnet

logger = logging.getLogger("sources.piratebay")

_BASE = "https://apibay.org"

# apibay category codes
_CATEGORIES: dict[str, str] = {
    "all": "0",
    "movies": "200",
    "movies_hd": "207",
    # Search the parent video category so both TV (205) and HD TV (208)
    # releases are returned. apibay does not include 208 when filtering by 205.
    "tv": "200",
    "tv_hd": "208",
    "music": "101",
    "audiobooks": "102",
    "ebooks": "601",
    "games": "400",
    "apps": "300",
    "anime": "200",  # TPB has no anime category; include HD TV releases too.
}

# apibay returns "0" seeders for no-data; "No results" sentinel has id "0"
_NO_RESULTS_ID = "0"
_EBOOK_QUERY_SUFFIXES = ("epub", "pdf", "ebook")
_EBOOK_TITLE_RE = re.compile(r"\b(epub|pdf|mobi|azw3|kindle|ebook|e-book|ebooks)\b", re.I)
_VIDEO_TITLE_RE = re.compile(
    r"\b(2160p|1080p|720p|480p|brrip|bluray|blu-?ray|web[- .]?dl|webrip|hdtv|x264|x265|h264|h265|hevc|yify|rarbg)\b",
    re.I,
)


def _parse_result(item: dict) -> TorrentResult | None:
    if str(item.get("id")) == _NO_RESULTS_ID and item.get("name") == "No results returned":
        return None
    info_hash = (item.get("info_hash") or "").strip()
    if not info_hash:
        return None
    name = item.get("name") or "Unknown"
    added = item.get("added")
    uploaded_at = datetime.fromtimestamp(int(added), tz=timezone.utc) if added else None
    status = item.get("status") or ""
    return TorrentResult(
        title=name,
        magnet=build_magnet(info_hash, name),
        info_hash=info_hash,
        seeders=int(item.get("seeders") or 0),
        leechers=int(item.get("leechers") or 0),
        size_bytes=int(item.get("size") or 0),
        source="piratebay",
        category=item.get("category") or "0",
        uploader=item.get("username") or "",
        uploaded_at=uploaded_at,
        is_trusted=status in ("vip", "trusted"),
    )


def _looks_like_ebook(result: TorrentResult) -> bool:
    title = result.title or ""
    if result.category == _CATEGORIES["ebooks"]:
        return True
    if _VIDEO_TITLE_RE.search(title):
        return False
    return bool(_EBOOK_TITLE_RE.search(title))


class PirateBaySource(TorrentSource):
    name = "piratebay"
    categories = _CATEGORIES

    async def _search_category(self, query: str, cat_code: str, timeout: float = 8.0) -> list[TorrentResult]:
        try:
            async with httpx.AsyncClient(timeout=timeout, trust_env=False) as client:
                r = await client.get(f"{_BASE}/q.php", params={"q": query, "cat": cat_code})
            r.raise_for_status()
            items = r.json()
        except Exception as e:
            logger.warning("PirateBay search failed q=%r cat=%s: %r", query, cat_code, e)
            return []

        results = []
        for item in items:
            parsed = _parse_result(item)
            if parsed:
                results.append(parsed)
        return results

    async def _ebook_fallback_search(self, query: str) -> list[TorrentResult]:
        """apibay's ebook category endpoint occasionally returns Cloudflare 522s.
        Retry unfiltered with ebook-specific query terms, then keep likely books.
        """
        seen: set[str] = set()
        results: list[TorrentResult] = []
        terms = []
        lowered = query.lower()
        for suffix in _EBOOK_QUERY_SUFFIXES:
            if suffix not in lowered:
                terms.append(f"{query} {suffix}")
        if not terms:
            terms = [query]
        batches = await asyncio.gather(
            *(self._search_category(term, "0", timeout=5.0) for term in terms),
            return_exceptions=True,
        )
        for rows in batches:
            if isinstance(rows, Exception):
                logger.warning("PirateBay ebook fallback failed: %r", rows)
                continue
            for row in rows:
                key = row.info_hash or row.magnet
                if key in seen or not _looks_like_ebook(row):
                    continue
                seen.add(key)
                results.append(row)
        results.sort(key=lambda row: (row.seeders, row.leechers), reverse=True)
        return results[:50]

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        if category == "ebooks":
            return await self._ebook_fallback_search(query)
        cat_code = _CATEGORIES.get(category, "0")
        return await self._search_category(query, cat_code)

    async def top(self, category: str = "all") -> list[TorrentResult]:
        # Top 100 all or per-category
        if category == "all":
            url_path = "/precompiled/data_top100_all.json"
        else:
            cat_code = _CATEGORIES.get(category, "0")
            url_path = f"/precompiled/data_top100_{cat_code}.json"
        try:
            async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
                r = await client.get(f"{_BASE}{url_path}")
            r.raise_for_status()
            items = r.json()
        except Exception as e:
            logger.warning("PirateBay top failed: %s", e)
            return []

        results = []
        for item in items:
            parsed = _parse_result(item)
            if parsed:
                results.append(parsed)
        return results

    async def trending(self, category: str = "all") -> list[TorrentResult]:
        # apibay doesn't have a dedicated trending — use top 100 as proxy
        return await self.top(category)
