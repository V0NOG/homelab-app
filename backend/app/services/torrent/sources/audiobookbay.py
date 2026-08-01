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
import html as html_lib
import logging
import os
import re
import time
from urllib.parse import quote_plus, urlparse, urljoin
from urllib.parse import unquote

import httpx
try:
    from bs4 import BeautifulSoup
except Exception:  # pragma: no cover - optional parser enhancement
    BeautifulSoup = None

from .base import TorrentResult, TorrentSource, build_magnet

logger = logging.getLogger("services.torrent.sources.audiobookbay")

_BASES = [
    "https://audiobookbay.lu",
]
_TOR_PROXY = os.getenv("AUDIOBOOKBAY_PROXY", "").strip()
_DOMAIN_RACE_TIMEOUT = min(float(os.getenv("AUDIOBOOKBAY_DOMAIN_TIMEOUT", "20")), 20.0)
_POST_FETCH_TIMEOUT = min(float(os.getenv("AUDIOBOOKBAY_POST_TIMEOUT", "12")), 12.0)
_SEARCH_CACHE_TTL = 6 * 60 * 60
_SEARCH_CACHE: dict[str, tuple[float, list[TorrentResult]]] = {}


def _configured_bases() -> list[str]:
    raw = os.getenv("AUDIOBOOKBAY_BASES", "").strip()
    if not raw:
        return _BASES
    bases = []
    for item in raw.split(","):
        base = item.strip().rstrip("/")
        if base:
            bases.append(base if base.startswith(("http://", "https://")) else f"https://{base}")
    return bases or _BASES

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    # Do not advertise brotli unless brotli/brotlicffi is installed in the runtime.
    "Accept-Encoding": "gzip, deflate",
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


def _headers() -> dict[str, str]:
    headers = dict(_HEADERS)
    cookie = os.getenv("AUDIOBOOKBAY_COOKIE", "").strip()
    referer = os.getenv("AUDIOBOOKBAY_REFERER", "").strip()
    if cookie:
        headers["Cookie"] = cookie
    if referer:
        headers["Referer"] = referer
    return headers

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
_HREF_RE = re.compile(r'<a[^>]+href=["\']([^"\']+)["\'][^>]*>(.*?)</a>', re.IGNORECASE | re.DOTALL)
_NAV_PATH_RE = re.compile(
    r'/(?:page|tag|category|author|feed|wp-|cdn-cgi|login|register|search|cart|shop|comment)/',
    re.IGNORECASE,
)

_SIZE_RE = re.compile(r'(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)\b', re.IGNORECASE)
_SEEDS_RE = re.compile(r'[Ss]eeds?[:\s]+(\d+)')
_TITLE_RE = re.compile(r"<title[^>]*>(.*?)</title>", re.IGNORECASE | re.DOTALL)
_OG_IMAGE_RE = re.compile(r'<meta[^>]+(?:property|name)=["\'](?:og:image|twitter:image)["\'][^>]+content=["\']([^"\']+)', re.IGNORECASE)
_BLOCK_PAGE_MARKERS = (
    "window.cheqrequestid",
    "__resolvecheq",
    "sale_link",
    "domain for sale",
    "buy this domain",
)
_QUERY_STOPWORDS = {
    "the", "and", "for", "with", "audiobook", "audio", "book", "unabridged",
    "by", "read", "narrated", "narrator",
}


def _strip_html(s: str) -> str:
    s = re.sub(r'<[^>]+>', ' ', s)
    s = html_lib.unescape(s)
    return re.sub(r'\s+', ' ', s).strip()


def _extract_cover_url(html: str, page_url: str) -> str:
    if BeautifulSoup is not None:
        try:
            soup = BeautifulSoup(html, "html.parser")
            meta = soup.select_one('meta[property="og:image"], meta[name="twitter:image"], meta[property="twitter:image"]')
            candidate = (meta.get("content") if meta else "") or ""
            if not candidate:
                image = soup.select_one('article img[src], .post img[src], .entry-content img[src], img.wp-post-image[src]')
                candidate = (image.get("src") if image else "") or ""
            if candidate and not candidate.startswith("data:"):
                return urljoin(page_url, candidate)
        except Exception:
            pass
    match = _OG_IMAGE_RE.search(html)
    return urljoin(page_url, html_lib.unescape(match.group(1))) if match else ""


def _title_from_url(url: str) -> str:
    path_parts = [p for p in urlparse(url).path.split("/") if p]
    if not path_parts:
        return ""
    slug = unquote(path_parts[-1])
    slug = re.sub(r"[-_]+", " ", slug)
    return " ".join(slug.split()).strip()


def _query_tokens(query: str) -> set[str]:
    tokens = re.findall(r"[a-z0-9]{3,}", (query or "").lower())
    return {token for token in tokens if token not in _QUERY_STOPWORDS}


def _is_block_or_parking_page(html: str) -> bool:
    lower = html.lower()
    return any(marker in lower for marker in _BLOCK_PAGE_MARKERS)


def _filter_posts_for_query(posts: list[tuple[str, str]], query: str) -> list[tuple[str, str]]:
    tokens = _query_tokens(query)
    if not tokens:
        return posts
    filtered = []
    for href, title in posts:
        haystack = f"{title} {_title_from_url(href)}".lower()
        hits = sum(1 for token in tokens if token in haystack)
        required = 1 if len(tokens) == 1 else (2 if len(tokens) <= 4 else 3)
        if hits >= required:
            filtered.append((href, title))
    return filtered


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
    allowed_hosts = {urlparse(b).netloc for b in _configured_bases()}
    allowed_hosts.add(base_host)
    seen: set[str] = set()
    posts: list[tuple[str, str]] = []

    def _add(href: str, raw_text: str) -> None:
        href = href.strip()
        text = _strip_html(raw_text).strip()
        if href.startswith('/'):
            href = f"{base}{href}"
        elif not href.startswith('http'):
            return
        parsed = urlparse(href)
        if parsed.netloc and parsed.netloc not in allowed_hosts:
            return
        if _NAV_PATH_RE.search(parsed.path):
            return
        if not [p for p in parsed.path.split('/') if p]:
            return
        text = text or _title_from_url(href)
        if len(text) < 4:
            return
        if href not in seen:
            seen.add(href)
            posts.append((href, text))

    # Primary pass: heading-wrapped links (most specific to post titles on WordPress)
    for href, text in _HEADING_LINK_RE.findall(html):
        _add(href, text)

    # Structured pass: AudioBookBay is WordPress-like, but search result
    # markup changes often enough that regex-only parsing can miss nested
    # anchors or rel=bookmark links.
    if not posts and BeautifulSoup is not None:
        try:
            soup = BeautifulSoup(html, "html.parser")
            selectors = [
                "article h1 a", "article h2 a", "article h3 a",
                "h1.entry-title a", "h2.entry-title a", "h3.entry-title a",
                "a[rel='bookmark']",
            ]
            for selector in selectors:
                for link in soup.select(selector):
                    href = link.get("href") or ""
                    text = link.get_text(" ", strip=True)
                    _add(href, text)
        except Exception as e:
            logger.debug("ABB BeautifulSoup post extraction failed: %s", e)

    # Fallback: any link with enough plain text
    if not posts:
        for href, text in _LINK_RE.findall(html):
            _add(href, text)

    # Last resort: accept any internal AudioBookBay content link, including links
    # whose anchor text is nested markup or empty in the search result HTML.
    if not posts:
        for href, text in _HREF_RE.findall(html):
            _add(href, text)

    return posts[:12]


def _search_urls(base: str, query: str, page: int) -> list[str]:
    # AudioBookBay currently treats some uppercase search URLs as a redirect to
    # the home page, which looks like a valid 200 response with zero results.
    # Normalise the request query while preserving the original query for
    # filtering/log messages.
    q = quote_plus((query or "").casefold())
    urls = [f"{base}/?s={q}&paged={page}"]
    if page > 1:
        urls.append(f"{base}/page/{page}/?s={q}")
    urls.append(f"{base}/?s={q}")
    seen: set[str] = set()
    unique = []
    for url in urls:
        if url not in seen:
            seen.add(url)
            unique.append(url)
    return unique


async def _fetch_post(client: httpx.AsyncClient, url: str, title: str) -> TorrentResult | None:
    try:
        r = await client.get(url, timeout=_POST_FETCH_TIMEOUT)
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
            torrent_url=url,
            cover_url=_extract_cover_url(html, url) or None,
        )
    except Exception as e:
        logger.debug("ABB post %s: %s", url, e)
        return None


async def _try_base(client: httpx.AsyncClient, base: str, query: str, page: int) -> tuple[str, list[tuple[str, str]]] | None:
    first_empty: tuple[str, list[tuple[str, str]]] | None = None
    for url in _search_urls(base, query, page):
        try:
            r = await client.get(url, timeout=_DOMAIN_RACE_TIMEOUT)
            r.raise_for_status()
            if _is_block_or_parking_page(r.text):
                title_match = _TITLE_RE.search(r.text)
                title = _strip_html(title_match.group(1)) if title_match else ""
                logger.warning(
                    "AudioBookBay: ignored block/parking page from %s status=%s final=%s len=%d title=%r",
                    base,
                    r.status_code,
                    str(r.url),
                    len(r.text),
                    title,
                )
                continue
            posts = _extract_posts(r.text, base)
            posts = _filter_posts_for_query(posts, query)
            if posts:
                logger.info("AudioBookBay: %d candidate posts from %s for %r", len(posts), str(r.url), query)
                return base, posts
            if first_empty is None:
                first_empty = (base, posts)
            title_match = _TITLE_RE.search(r.text)
            title = _strip_html(title_match.group(1)) if title_match else ""
            sample = _strip_html(r.text[:500])
            logger.warning(
                "AudioBookBay: zero posts from %s status=%s final=%s len=%d title=%r links=%d abss=%d cloudflare=%s sample=%r",
                base,
                r.status_code,
                str(r.url),
                len(r.text),
                title,
                r.text.lower().count("<a "),
                r.text.lower().count("/abss/"),
                "cloudflare" in r.text.lower(),
                sample[:240],
            )
        except Exception as e:
            logger.debug("ABB base %s url=%s failed: %s", base, url, e)
    return first_empty


async def _try_domains(client: httpx.AsyncClient, query: str, page: int) -> tuple[str, list[tuple[str, str]]] | None:
    """Race all domains; return the first one that has posts."""
    bases = _configured_bases()
    tasks = [asyncio.create_task(_try_base(client, base, query, page)) for base in bases]
    best: tuple[str, list] | None = None
    deadline = asyncio.get_running_loop().time() + _DOMAIN_RACE_TIMEOUT
    try:
        for coro in asyncio.as_completed(tasks, timeout=_DOMAIN_RACE_TIMEOUT):
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                break
            result = await coro
            if result is None:
                continue
            base, posts = result
            if posts:
                return base, posts
            if best is None:
                best = result  # reachable but empty — keep as fallback
    except asyncio.TimeoutError:
        pending = sum(1 for t in tasks if not t.done())
        logger.warning("AudioBookBay: domain race timed out after %.1fs with %d pending domains", _DOMAIN_RACE_TIMEOUT, pending)
    finally:
        for t in tasks:
            t.cancel()
    return best  # reachable domain with no results, or None if all failed


class AudioBookBaySource(TorrentSource):
    categories = {"all": "all", "audiobooks": "audiobooks"}

    async def search(self, query: str, category: str = "all", page: int = 1) -> list[TorrentResult]:
        cache_key = f"{page}:{' '.join((query or '').casefold().split())}"
        cached = _SEARCH_CACHE.get(cache_key)
        if cached and time.time() - cached[0] < _SEARCH_CACHE_TTL:
            logger.info("AudioBookBay: returning %d cached results for %r", len(cached[1]), query)
            return list(cached[1])

        # The configured privacy proxy is a fallback. A stalled proxy used to
        # hold every search for two minutes even while the site was directly
        # reachable from PiMedia.
        proxies = [None]
        if _TOR_PROXY:
            proxies.append(_TOR_PROXY)

        for proxy in proxies:
            try:
                logger.info(
                    "AudioBookBay search start query=%r page=%s proxy=%s bases=%s",
                    query,
                    page,
                    "yes" if proxy else "no",
                    ",".join(_configured_bases()),
                )
                async with httpx.AsyncClient(
                    trust_env=False,
                    timeout=20.0,
                    follow_redirects=True,
                    proxy=proxy,
                    headers=_headers(),
                ) as client:
                    result = await _try_domains(client, query, page)
                    if result is None:
                        logger.warning("AudioBookBay: all configured domains failed (proxy=%s)", "yes" if proxy else "no")
                        continue
                    base, posts = result
                    if not posts:
                        logger.info("AudioBookBay: reachable but no posts from %s for %r", base, query)
                        continue
                    results = await asyncio.gather(
                        *[_fetch_post(client, url, title) for url, title in posts]
                    )
                    found = [r for r in results if r is not None]
                    if found:
                        _SEARCH_CACHE[cache_key] = (time.time(), found)
                        logger.info("AudioBookBay: %d results from %s for %r", len(found), base, query)
                        return found
                    logger.warning("AudioBookBay: found %d posts from %s but no hashes parsed", len(posts), base)
            except Exception as e:
                logger.warning("AudioBookBay outer error (proxy=%s): %s", "yes" if proxy else "no", e)

        logger.warning("AudioBookBay: no results from configured domains")
        return []
