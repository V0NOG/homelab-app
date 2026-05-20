"""
The Pirate Bay via apibay.org (official JSON API, no scraping).
"""
import logging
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
    "tv": "205",
    "tv_hd": "208",
    "music": "101",
    "audiobooks": "102",
    "ebooks": "601",
    "games": "400",
    "apps": "300",
    "anime": "205",  # TPB doesn't have a dedicated anime category
}

# apibay returns "0" seeders for no-data; "No results" sentinel has id "0"
_NO_RESULTS_ID = "0"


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


class PirateBaySource(TorrentSource):
    name = "piratebay"
    categories = _CATEGORIES

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        cat_code = _CATEGORIES.get(category, "0")
        try:
            async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
                r = await client.get(f"{_BASE}/q.php", params={"q": query, "cat": cat_code})
            r.raise_for_status()
            items = r.json()
        except Exception as e:
            logger.warning("PirateBay search failed: %s", e)
            return []

        results = []
        for item in items:
            parsed = _parse_result(item)
            if parsed:
                results.append(parsed)
        return results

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
