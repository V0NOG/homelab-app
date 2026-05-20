"""
Library Genesis search client.
Two-step: scrape search page for book IDs → call JSON API for metadata.
"""
import html as _html
import logging
import re
from dataclasses import dataclass

import httpx

logger = logging.getLogger("services.books.libgen")

_SEARCH_URL = "https://libgen.is/search.php"
_JSON_URL = "https://libgen.is/json.php"
_DOWNLOAD_BASE = "https://libgen.li/ads.php"
_FIELDS = "title,author,md5,extension,filesize,year,language,pages,publisher,series"

# IDs appear in title links: <a href="book/index.php?id=12345">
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


async def search(query: str, limit: int = 25) -> list[BookResult]:
    params = {
        "req": query,
        "res": str(min(limit, 100)),
        "view": "simple",
        "column": "def",
        "sort": "def",
        "sortmode": "ASC",
    }
    try:
        async with httpx.AsyncClient(trust_env=False, timeout=15.0) as client:
            r = await client.get(_SEARCH_URL, params=params)
            r.raise_for_status()
    except Exception as e:
        logger.warning("Libgen search page failed: %s", e)
        return []

    # Deduplicate IDs while preserving order
    seen: set[str] = set()
    unique_ids: list[str] = []
    for book_id in _ID_RE.findall(r.text):
        if book_id not in seen:
            seen.add(book_id)
            unique_ids.append(book_id)

    if not unique_ids:
        return []

    try:
        async with httpx.AsyncClient(trust_env=False, timeout=15.0) as client:
            jr = await client.get(
                _JSON_URL,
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
