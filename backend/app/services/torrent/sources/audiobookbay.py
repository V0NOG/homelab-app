"""
AudioBookBay scraper — tries multiple known domains in parallel.
Two-step: search page for post URLs → fetch each post for info hash.
Tries direct connections first; falls back to Tor if all direct attempts fail.
"""
import asyncio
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
_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"

_LINK_RE = re.compile(r'<a[^>]+href="([^"#?][^"]*)"[^>]*>([^<]{4,200})</a>', re.IGNORECASE)
_NAV_PATH_RE = re.compile(r'/(?:page|tag|category|author|feed|wp-|cdn-cgi|login|register|search|cart|shop|comment)/', re.IGNORECASE)
_HASH_RE = re.compile(r'(?:info[_\s-]?hash|hash|torrent\s+hash)[:\s]+([A-Fa-f0-9]{40})', re.IGNORECASE)
_MAGNET_HASH_RE = re.compile(r'magnet:\?xt=urn:btih:([A-Fa-f0-9]{40})', re.IGNORECASE)
_SIZE_RE = re.compile(r'(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b', re.IGNORECASE)
_SEEDS_RE = re.compile(r'[Ss]eeds?[:\s]+(\d+)')


def _parse_size(text: str) -> int:
    m = _SIZE_RE.search(text)
    if not m:
        return 0
    val, unit = float(m.group(1)), m.group(2).upper()
    return int(val * {'B': 1, 'KB': 1024, 'MB': 1024**2, 'GB': 1024**3}.get(unit, 1))


def _strip_html(s: str) -> str:
    return re.sub(r'<[^>]+>', '', s).strip()


async def _fetch_post(client: httpx.AsyncClient, url: str, title: str) -> TorrentResult | None:
    try:
        r = await client.get(url, headers={"User-Agent": _UA}, follow_redirects=True)
        r.raise_for_status()
        m = _HASH_RE.search(r.text) or _MAGNET_HASH_RE.search(r.text)
        if not m:
            logger.debug("ABB no hash found in %s", url)
            return None
        info_hash = m.group(1).lower()
        sm = _SEEDS_RE.search(r.text)
        clean_title = _strip_html(title)
        return TorrentResult(
            title=clean_title,
            info_hash=info_hash,
            magnet=build_magnet(info_hash, clean_title),
            size_bytes=_parse_size(r.text),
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


async def _try_one_base(base: str, query: str, page: int, proxy: str | None) -> tuple[str, list[tuple[str, str]]] | None:
    """Try one base domain. Returns (base, posts) or None on failure."""
    url = f"{base}/?s={quote_plus(query)}&paged={page}"
    try:
        async with httpx.AsyncClient(
            trust_env=False, timeout=12.0, follow_redirects=True, proxy=proxy
        ) as client:
            r = await client.get(url, headers={"User-Agent": _UA})
            r.raise_for_status()

        base_host = urlparse(base).netloc
        seen: set[str] = set()
        posts: list[tuple[str, str]] = []

        for href, raw_text in _LINK_RE.findall(r.text):
            href = href.strip()
            text = _strip_html(raw_text).strip()
            if not text or len(text) < 4:
                continue
            if href.startswith('/'):
                href = f"{base}{href}"
            elif not href.startswith('http'):
                continue
            parsed = urlparse(href)
            if parsed.netloc and parsed.netloc != base_host:
                continue
            if _NAV_PATH_RE.search(parsed.path):
                continue
            path_parts = [p for p in parsed.path.split('/') if p]
            if not path_parts:
                continue
            if href not in seen:
                seen.add(href)
                posts.append((href, text))

        logger.debug("ABB %s (proxy=%s): %d posts for %r", base, proxy, len(posts), query)
        return base, posts[:12]

    except Exception as e:
        logger.debug("ABB base %s (proxy=%s) failed: %s", base, proxy, e)
        return None


async def _search_parallel(query: str, page: int, proxy: str | None) -> tuple[str, list[tuple[str, str]], str | None] | None:
    """Try all bases in parallel with the given proxy. Returns (base, posts, proxy) for the first base with results, or None."""
    tasks = [asyncio.create_task(_try_one_base(base, query, page, proxy)) for base in _BASES]
    posts: list[tuple[str, str]] = []
    winning_base: str | None = None

    for coro in asyncio.as_completed(tasks):
        result = await coro
        if result is None:
            continue
        base, found_posts = result
        if found_posts:
            # Cancel remaining tasks
            for t in tasks:
                t.cancel()
            return base, found_posts, proxy
        # Connected but no posts — remember in case all fail
        if winning_base is None:
            winning_base = base
            posts = found_posts

    # All completed — return best effort (empty posts from a reachable base), or None if all failed
    if winning_base is not None:
        return winning_base, posts, proxy
    return None


class AudioBookBaySource(TorrentSource):
    categories = {"all": "all", "audiobooks": "audiobooks"}

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        working_base: str | None = None
        posts: list[tuple[str, str]] = []
        working_proxy: str | None = None

        # Try direct first (ABB blocks Tor exit nodes), fall back to Tor
        for proxy in (None, _TOR_PROXY):
            result = await _search_parallel(query, page, proxy)
            if result is not None:
                working_base, posts, working_proxy = result
                if posts:
                    break

        if working_base is None:
            logger.warning("AudioBookBay: all domains unreachable (direct and Tor)")
            return []

        if not posts:
            return []

        async with httpx.AsyncClient(
            trust_env=False, timeout=15.0, follow_redirects=True, proxy=working_proxy
        ) as client:
            results = await asyncio.gather(
                *[_fetch_post(client, post_url, title) for post_url, title in posts]
            )

        return [r for r in results if r is not None]
