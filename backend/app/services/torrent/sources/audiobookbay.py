"""
AudioBookBay scraper — tries multiple known domains in parallel.
Two-step: search page for post URLs → fetch each post for info hash.
Uses a single shared client per attempt so Cloudflare cookies persist
between the search request and individual post fetches.
Falls back to Tor if all direct attempts fail.
"""
import asyncio
import base64
import binascii
import logging
import re
from urllib.parse import quote_plus, urlparse

import httpx

from .base import TorrentResult, TorrentSource, build_magnet

logger = logging.getLogger("services.torrent.sources.audiobookbay")

_BASES = [
    "https://audiobookbay.is",
    "https://audiobookbay.la",
    "https://audiobookbay.se",
    "https://audiobookbay.me",
    "https://audiobookbay.net",
]
_TOR_PROXY = "socks5://127.0.0.1:9050"

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Sec-Ch-Ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    "Sec-Ch-Ua-Mobile": "?0",
    "Sec-Ch-Ua-Platform": '"Windows"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
    "Cache-Control": "no-cache",
}

# Hash extraction — three patterns tried in order
_MAGNET_HEX_RE = re.compile(r'magnet:\?xt=urn:btih:([A-Fa-f0-9]{40})', re.IGNORECASE)
_MAGNET_B32_RE = re.compile(r'magnet:\?xt=urn:btih:([A-Z2-7]{32})', re.IGNORECASE)
_HASH_LABEL_RE = re.compile(r'(?:info[_\s-]?hash|torrent\s+hash)[:\s]+([A-Fa-f0-9]{40})', re.IGNORECASE)
_HEX40_RE = re.compile(r'\b([A-Fa-f0-9]{40})\b')

# Link extraction
_HEADING_LINK_RE = re.compile(
    r'<h[123][^>]*>\s*<a[^>]+href="([^"#][^"]*)"[^>]*>\s*([^<]{4,300})\s*</a>',
    re.IGNORECASE | re.DOTALL,
)
_LINK_RE = re.compile(r'<a[^>]+href="([^"#?][^"]*)"[^>]*>([^<]{4,200})</a>', re.IGNORECASE)
_NAV_PATH_RE = re.compile(
    r'/(?:page|tag|category|author|feed|wp-|cdn-cgi|login|register|search|cart|shop|comment)/',
    re.IGNORECASE,
)

_SIZE_RE = re.compile(r'(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b', re.IGNORECASE)
_SEEDS_RE = re.compile(r'[Ss]eeds?[:\s]+(\d+)')


def _strip_html(s: str) -> str:
    s = re.sub(r'<[^>]+>', ' ', s)
    s = s.replace('&amp;', '&').replace('&lt;', '<').replace('&gt;', '>') \
        .replace('&quot;', '"').replace('&#039;', "'").replace('&nbsp;', ' ')
    return re.sub(r'\s+', ' ', s).strip()


def _parse_size(text: str) -> int:
    m = _SIZE_RE.search(text)
    if not m:
        return 0
    val, unit = float(m.group(1)), m.group(2).upper()
    return int(val * {'B': 1, 'KB': 1024, 'MB': 1024**2, 'GB': 1024**3}.get(unit, 1))


def _extract_hash(html: str, stripped: str) -> str | None:
    """Try multiple strategies to extract a 40-char info hash."""
    # 1. Hex magnet link in raw HTML
    m = _MAGNET_HEX_RE.search(html)
    if m:
        return m.group(1).lower()

    # 2. Base32 magnet link → convert to hex
    m = _MAGNET_B32_RE.search(html)
    if m:
        try:
            return binascii.hexlify(base64.b32decode(m.group(1).upper())).decode().lower()
        except Exception:
            pass

    # 3. "Info Hash: XXXXXXXX" in stripped text (no HTML between label and value)
    m = _HASH_LABEL_RE.search(stripped)
    if m:
        return m.group(1).lower()

    # 4. Any 40-char hex string near the word "hash" in stripped text
    for hit in re.finditer(r'hash', stripped, re.IGNORECASE):
        ctx = stripped[max(0, hit.start() - 5):hit.start() + 120]
        m = _HEX40_RE.search(ctx)
        if m:
            return m.group(1).lower()

    # 5. Last resort: first 40-char hex string anywhere on the page
    m = _HEX40_RE.search(stripped)
    if m:
        return m.group(1).lower()

    return None


def _extract_posts(html: str, base: str) -> list[tuple[str, str]]:
    """Return (url, title) pairs from a search results page."""
    base_host = urlparse(base).netloc
    seen: set[str] = set()
    posts: list[tuple[str, str]] = []

    def _add(href: str, raw_text: str) -> None:
        href = href.strip()
        text = _strip_html(raw_text).strip()
        if not text or len(text) < 4:
            return
        if href.startswith('/'):
            href = f"{base}{href}"
        elif not href.startswith('http'):
            return
        parsed = urlparse(href)
        if parsed.netloc and parsed.netloc != base_host:
            return
        if _NAV_PATH_RE.search(parsed.path):
            return
        if not [p for p in parsed.path.split('/') if p]:
            return
        if href not in seen:
            seen.add(href)
            posts.append((href, text))

    # Primary pass: heading-wrapped links (most specific to post titles on WordPress)
    for href, text in _HEADING_LINK_RE.findall(html):
        _add(href, text)

    # Fallback: any link with enough plain text
    if not posts:
        for href, text in _LINK_RE.findall(html):
            _add(href, text)

    return posts[:12]


async def _fetch_post(client: httpx.AsyncClient, url: str, title: str) -> TorrentResult | None:
    try:
        r = await client.get(url)
        r.raise_for_status()
        html = r.text
        stripped = _strip_html(html)

        info_hash = _extract_hash(html, stripped)
        if not info_hash:
            logger.debug("ABB no hash found in %s", url)
            return None

        sm = _SEEDS_RE.search(stripped)
        clean_title = _strip_html(title)
        return TorrentResult(
            title=clean_title,
            info_hash=info_hash,
            magnet=build_magnet(info_hash, clean_title),
            size_bytes=_parse_size(stripped),
            seeders=int(sm.group(1)) if sm else 0,
            leechers=0,
            source="audiobookbay",
            category="audiobooks",
            uploader="",
            uploaded_at=None,
            is_trusted=False,
        )
    except Exception as e:
        logger.debug("ABB post %s: %s", url, e)
        return None


async def _try_base(client: httpx.AsyncClient, base: str, query: str, page: int) -> tuple[str, list[tuple[str, str]]] | None:
    url = f"{base}/?s={quote_plus(query)}&paged={page}"
    try:
        r = await client.get(url)
        r.raise_for_status()
        posts = _extract_posts(r.text, base)
        logger.debug("ABB %s: %d posts for %r", base, len(posts), query)
        return base, posts
    except Exception as e:
        logger.debug("ABB base %s failed: %s", base, e)
        return None


async def _try_domains(client: httpx.AsyncClient, query: str, page: int) -> tuple[str, list[tuple[str, str]]] | None:
    """Race all domains; return the first one that has posts."""
    tasks = [asyncio.create_task(_try_base(client, base, query, page)) for base in _BASES]
    best: tuple[str, list] | None = None
    try:
        for coro in asyncio.as_completed(tasks):
            result = await coro
            if result is None:
                continue
            base, posts = result
            if posts:
                return base, posts
            if best is None:
                best = result  # reachable but empty — keep as fallback
    finally:
        for t in tasks:
            t.cancel()
    return best  # reachable domain with no results, or None if all failed


class AudioBookBaySource(TorrentSource):
    categories = {"all": "all", "audiobooks": "audiobooks"}

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        for proxy in (None, _TOR_PROXY):
            try:
                async with httpx.AsyncClient(
                    trust_env=False,
                    timeout=20.0,
                    follow_redirects=True,
                    proxy=proxy,
                    headers=_HEADERS,
                ) as client:
                    result = await _try_domains(client, query, page)
                    if result is None:
                        logger.debug("ABB: all domains failed (proxy=%s)", proxy)
                        continue
                    base, posts = result
                    if not posts:
                        continue
                    results = await asyncio.gather(
                        *[_fetch_post(client, url, title) for url, title in posts]
                    )
                    found = [r for r in results if r is not None]
                    if found:
                        return found
            except Exception as e:
                logger.debug("ABB outer error (proxy=%s): %s", proxy, e)

        logger.warning("AudioBookBay: all domains unreachable (direct and Tor)")
        return []
