"""
Library Genesis search client.
Two-step: scrape search page for book IDs → call JSON API for metadata.
Tries all mirrors in parallel to avoid long serial timeouts.
"""
import asyncio
import html as _html
import logging
import re
from dataclasses import dataclass

import httpx

logger = logging.getLogger("services.books.libgen")

_MIRRORS = [
    "https://libgen.is",
    "https://libgen.rs",
    "https://libgen.st",
    "https://libgen.fun",
]
_TOR_PROXY = "socks5://127.0.0.1:9050"
_DOWNLOAD_BASE = "https://libgen.li/ads.php"
_FIELDS = "title,author,md5,extension,filesize,year,language,pages,publisher,series"

_ID_RE = re.compile(r'book/index\.php\?id=(\d+)', re.IGNORECASE)


@dataclass
class BookResult:
    id: str
    title: str
    author: str
    year: str
    pages: str
    language: str
    size_bytes: int
    extension: str
    publisher: str
    series: str
    md5: str
    download_url: str


async def _try_search(base: str, params: dict, proxy: str | None = None) -> tuple[list[str], str, str | None] | None:
    """Try one mirror. Returns (unique_ids, base, proxy) or None on failure."""
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=8.0, proxy=proxy) as client:
            r = await client.get(f"{base}/search.php", params=params)
            r.raise_for_status()
        seen: set[str] = set()
        unique_ids: list[str] = []
        for book_id in _ID_RE.findall(r.text):
            if book_id not in seen:
                seen.add(book_id)
                unique_ids.append(book_id)
        return unique_ids, base, proxy
    except Exception as e:
        logger.warning("Libgen mirror %s (proxy=%s) failed: %s", base, proxy, e)
        return None


async def _search_parallel(params: dict, proxy: str | None) -> tuple[list[str], str, str | None] | None:
    """Try all mirrors in parallel. Returns first successful result with results, or None."""
    tasks = [asyncio.create_task(_try_search(mirror, params, proxy)) for mirror in _MIRRORS]
    for coro in asyncio.as_completed(tasks):
        result = await coro
        if result is not None:
            unique_ids, base, prx = result
            if unique_ids:
                for t in tasks:
                    t.cancel()
                return unique_ids, base, prx
    return None


async def search(query: str, limit: int = 25) -> list[BookResult]:
    params = {
        "req": query,
        "res": str(min(limit, 100)),
        "view": "simple",
        "column": "def",
        "sort": "def",
        "sortmode": "ASC",
    }

    result = None
    # Try all mirrors in parallel directly first, then via Tor
    for proxy in (None, _TOR_PROXY):
        result = await _search_parallel(params, proxy)
        if result is not None:
            break

    if result is None:
        return []

    unique_ids, working_base, working_proxy = result

    try:
        async with httpx.AsyncClient(trust_env=False, timeout=10.0, proxy=working_proxy) as client:
            jr = await client.get(
                f"{working_base}/json.php",
                params={"ids": ",".join(unique_ids), "fields": _FIELDS},
            )
            jr.raise_for_status()
            items = jr.json()
    except Exception as e:
        logger.warning("Libgen JSON API failed: %s", e)
        return []

    results: list[BookResult] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        md5 = (item.get("md5") or "").lower().strip()
        raw_size = item.get("filesize") or "0"
        try:
            size_bytes = int(raw_size)
        except (ValueError, TypeError):
            size_bytes = 0
        results.append(BookResult(
            id=str(item.get("id") or ""),
            title=_html.unescape(item.get("title") or ""),
            author=_html.unescape(item.get("author") or ""),
            year=str(item.get("year") or ""),
            pages=str(item.get("pages") or ""),
            language=item.get("language") or "",
            size_bytes=size_bytes,
            extension=(item.get("extension") or "").lower(),
            publisher=_html.unescape(item.get("publisher") or ""),
            series=_html.unescape(item.get("series") or ""),
            md5=md5,
            download_url=f"{_DOWNLOAD_BASE}?md5={md5}" if md5 else "",
        ))
    return results
