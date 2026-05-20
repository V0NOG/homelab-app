"""
Nyaa.si (anime) via RSS feed — no library needed, pure stdlib XML.
"""
import logging
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime
from typing import Optional

import httpx

from .base import TorrentResult, TorrentSource, build_magnet

logger = logging.getLogger("sources.nyaa")

_BASE = "https://nyaa.si"
_NYAA_NS = "https://nyaa.si/xmlns/nyaa"

_CATEGORIES: dict[str, str] = {
    "all": "0_0",
    "anime": "1_0",
    "anime_english": "1_2",
    "anime_raw": "1_4",
    "manga": "2_0",
    "audio": "3_0",
    "literature": "4_0",
    "live_action": "5_0",
    "software": "6_0",
}


def _parse_date(s: Optional[str]) -> Optional[datetime]:
    if not s:
        return None
    try:
        return parsedate_to_datetime(s)
    except Exception:
        return None


def _parse_size(s: str) -> int:
    """Convert nyaa size string like '1.2 GiB' to bytes."""
    if not s:
        return 0
    s = s.strip()
    try:
        parts = s.split()
        if len(parts) != 2:
            return 0
        num = float(parts[0])
        unit = parts[1].upper()
        multipliers = {"B": 1, "KIB": 1024, "MIB": 1024**2, "GIB": 1024**3, "TIB": 1024**4,
                       "KB": 1000, "MB": 1000**2, "GB": 1000**3, "TB": 1000**4}
        return int(num * multipliers.get(unit, 1))
    except Exception:
        return 0


class NyaaSource(TorrentSource):
    name = "nyaa"
    categories = _CATEGORIES

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        cat_code = _CATEGORIES.get(category, "0_0")
        params = {
            "page": "rss",
            "q": query,
            "c": cat_code,
            "f": "0",
            "p": str(page),
        }
        try:
            async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
                r = await client.get(_BASE, params=params)
            r.raise_for_status()
            root = ET.fromstring(r.text)
        except Exception as e:
            logger.warning("Nyaa search failed: %s", e)
            return []

        results = []
        for item in root.findall(".//item"):
            title = item.findtext("title") or ""
            torrent_url = item.findtext("link") or None
            info_hash = item.findtext(f"{{{_NYAA_NS}}}infoHash") or ""
            if not info_hash:
                continue
            seeders = int(item.findtext(f"{{{_NYAA_NS}}}seeders") or 0)
            leechers = int(item.findtext(f"{{{_NYAA_NS}}}leechers") or 0)
            size_str = item.findtext(f"{{{_NYAA_NS}}}size") or ""
            cat = item.findtext(f"{{{_NYAA_NS}}}category") or ""
            trusted = item.findtext(f"{{{_NYAA_NS}}}trusted") or ""
            pub_date = item.findtext("pubDate")

            results.append(TorrentResult(
                title=title,
                magnet=build_magnet(info_hash, title),
                info_hash=info_hash,
                seeders=seeders,
                leechers=leechers,
                size_bytes=_parse_size(size_str),
                source="nyaa",
                category=cat,
                uploader="",
                uploaded_at=_parse_date(pub_date),
                is_trusted=(trusted == "Yes"),
                torrent_url=torrent_url,
            ))
        return results
