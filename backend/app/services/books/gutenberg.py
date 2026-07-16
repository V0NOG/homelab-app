"""Project Gutenberg search and EPUB download fallback.

This uses Project Gutenberg's public search pages and canonical ebook download
URLs. It is intentionally a fallback for public-domain works when a primary
book provider is unavailable or returns no matching edition.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup


_BASE = "https://www.gutenberg.org"
_SEARCH_URL = f"{_BASE}/ebooks/search/"
_EBOOK_PATH_RE = re.compile(r"^/ebooks/(\d+)$")
_DOWNLOAD_PATH_RE = re.compile(r"^/ebooks/(\d+)\.epub3\.images$")


@dataclass
class BookResult:
    id: str
    title: str
    author: str
    year: str
    language: str
    size_bytes: int
    extension: str
    download_url: str
    md5: str = ""
    pages: str = "0"
    publisher: str = "Project Gutenberg"
    series: str = ""
    source_url: str = ""
    direct_download: bool = True
    source: str = "gutenberg"


def _clean(value: str) -> str:
    return " ".join(str(value or "").split())


def _parse_search(html: str, limit: int) -> list[BookResult]:
    soup = BeautifulSoup(html or "", "html.parser")
    rows: list[BookResult] = []
    seen: set[str] = set()
    for node in soup.select("li.booklink"):
        link = node.select_one("a.link[href]") or node.find("a", href=True)
        title_node = node.select_one(".title")
        author_node = node.select_one(".subtitle")
        if not link or not title_node:
            continue
        href = urlparse(urljoin(_BASE, str(link.get("href") or "")))
        match = _EBOOK_PATH_RE.match(href.path)
        if not match:
            continue
        ebook_id = match.group(1)
        if ebook_id in seen:
            continue
        title = _clean(title_node.get_text(" ", strip=True))
        if not title:
            continue
        seen.add(ebook_id)
        detail_url = f"{_BASE}/ebooks/{ebook_id}"
        rows.append(BookResult(
            id=f"gutenberg:{ebook_id}",
            title=title,
            author=_clean(author_node.get_text(" ", strip=True) if author_node else ""),
            year="",
            language="English",
            size_bytes=0,
            extension="epub",
            download_url=f"{_BASE}/ebooks/{ebook_id}.epub3.images",
            source_url=detail_url,
        ))
        if len(rows) >= limit:
            break
    return rows


async def search(query: str, limit: int = 10) -> list[BookResult]:
    query = _clean(query)
    if len(query) < 2:
        return []
    try:
        async with httpx.AsyncClient(timeout=8.0, trust_env=False, follow_redirects=True) as client:
            response = await client.get(_SEARCH_URL, params={"query": query})
        response.raise_for_status()
    except Exception:
        return []
    return _parse_search(response.text, max(1, min(int(limit or 10), 25)))


def valid_download_url(url: str) -> bool:
    parsed = urlparse(str(url or "").strip())
    return parsed.scheme == "https" and parsed.hostname == "www.gutenberg.org" and bool(_DOWNLOAD_PATH_RE.match(parsed.path))


async def download_to(url: str, dest: Path, max_bytes: int) -> tuple[int, str]:
    if not valid_download_url(url):
        raise ValueError("Unsupported Project Gutenberg download URL")
    tmp = dest.with_suffix(dest.suffix + ".part")
    total = 0
    first = b""
    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(connect=8.0, read=60.0, write=10.0, pool=5.0),
            trust_env=False,
            follow_redirects=True,
        ) as client:
            async with client.stream("GET", url, headers={"Accept": "application/epub+zip, application/octet-stream"}) as response:
                response.raise_for_status()
                with tmp.open("wb") as handle:
                    async for chunk in response.aiter_bytes(256 * 1024):
                        if not chunk:
                            continue
                        if not first:
                            first = chunk[:4]
                        total += len(chunk)
                        if total > max_bytes:
                            raise RuntimeError(f"Project Gutenberg download exceeds {max_bytes} byte limit")
                        handle.write(chunk)
        if total < 4 or not first.startswith(b"PK"):
            raise RuntimeError("Project Gutenberg did not return an EPUB file")
        tmp.replace(dest)
        return total, dest.name
    except Exception:
        tmp.unlink(missing_ok=True)
        raise
