"""
Anna's Archive search client — HTML scraping (no official API).

ISP-level DNS blocking bypass: socket.getaddrinfo is patched so httpx
connects to the DoH-resolved IP while the URL still contains the domain name.
Keeping the domain in the URL means SSL SNI is correct and Cloudflare routes
the request to the right origin — certificate verification still passes.
"""
import asyncio
import html as _html
import logging
import re
import socket
from dataclasses import dataclass

import httpx

logger = logging.getLogger("services.books.anna")

# Only real Anna's Archive mirrors — .li and .gs are parked/hijacked domains
_BASES = [
    "https://annas-archive.org",
    "https://annas-archive.se",
]
_TOR_PROXY = "socks5://127.0.0.1:9050"
_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/avif,image/webp,*/*;q=0.8"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    "Upgrade-Insecure-Requests": "1",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
}

# ---------------------------------------------------------------------------
# DoH-based DNS bypass
# Patch socket.getaddrinfo once so that any host in _DNS_OVERRIDE is silently
# redirected to its DoH-resolved IP.  The domain name stays in the httpx URL,
# so SSL SNI and certificate verification are unaffected.
# ---------------------------------------------------------------------------
_DNS_OVERRIDE: dict[str, str] = {}
_ORIG_GETADDRINFO = socket.getaddrinfo


def _patched_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
    ip = _DNS_OVERRIDE.get(host)
    if ip:
        return _ORIG_GETADDRINFO(ip, port, family, type, proto, flags)
    return _ORIG_GETADDRINFO(host, port, family, type, proto, flags)


socket.getaddrinfo = _patched_getaddrinfo


async def _resolve_doh(hostname: str) -> str | None:
    """Resolve a hostname via Cloudflare or Google DoH."""
    for url in ("https://cloudflare-dns.com/dns-query", "https://dns.google/resolve"):
        try:
            async with httpx.AsyncClient(timeout=5.0, trust_env=False) as c:
                r = await c.get(
                    url,
                    params={"name": hostname, "type": "A"},
                    headers={"Accept": "application/dns-json"},
                )
                for ans in r.json().get("Answer", []):
                    if ans.get("type") == 1:
                        ip = ans["data"]
                        logger.info("DoH resolved %s -> %s (via %s)", hostname, ip, url)
                        return ip
        except Exception as e:
            logger.debug("DoH %s failed for %s: %s", url, hostname, e)
    return None


async def _prefetch_dns() -> None:
    """Test each mirror's DNS; for blocked ones, resolve via DoH and cache the IP."""
    loop = asyncio.get_event_loop()
    for base in _BASES:
        host = re.sub(r"https?://", "", base)
        if host in _DNS_OVERRIDE:
            continue
        try:
            await loop.run_in_executor(None, _ORIG_GETADDRINFO, host, 443)
        except OSError:
            logger.info("DNS blocked for %s — resolving via DoH", host)
            ip = await _resolve_doh(host)
            if ip:
                _DNS_OVERRIDE[host] = ip
            else:
                logger.warning("DoH resolution also failed for %s", host)


# ---------------------------------------------------------------------------
# HTML parsing
# ---------------------------------------------------------------------------
_WS_RE = re.compile(r"[ \t]+")
_TAG_RE = re.compile(r"<[^>]+>")
_MD5_SEG_RE = re.compile(
    r"""href=["']/md5/([a-f0-9]{32})["'][^>]*>(.*?)(?=href=["']/md5/[a-f0-9]{32}|</main|<footer|$)""",
    re.IGNORECASE | re.DOTALL,
)
_EXT_RE = re.compile(r"\b(epub|pdf|mobi|azw3|djvu|fb2|cbz|cbr|txt|rtf)\b", re.IGNORECASE)
_SIZE_RE = re.compile(r"(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)\b", re.IGNORECASE)
_YEAR_RE = re.compile(r"\b(1[89]\d{2}|20[012]\d)\b")
_LANG_RE = re.compile(
    r"\b(English|German|French|Spanish|Russian|Chinese|Japanese|Italian|"
    r"Portuguese|Dutch|Arabic|Polish|Czech|Korean|Turkish|Hebrew|Ukrainian)\b",
    re.IGNORECASE,
)
_META_LINE_RE = re.compile(
    r"^(English|German|French|Spanish|Russian|Chinese|Japanese|Italian|"
    r"Portuguese|Dutch|Arabic|Polish|Czech|Korean|Turkish|Hebrew|Ukrainian|"
    r"Unknown|N/?A|\d{1,3})$",
    re.IGNORECASE,
)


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
    md5: str
    pages: str = "0"
    publisher: str = ""
    series: str = ""


def _to_lines(html_frag: str) -> list[str]:
    s = re.sub(r"</?(?:div|p|br|li|tr|td|th|h\d|span)\b[^>]*>", "\n", html_frag, flags=re.IGNORECASE)
    s = _TAG_RE.sub("", s)
    s = _html.unescape(s)
    lines = []
    for raw in s.splitlines():
        line = _WS_RE.sub(" ", raw).strip(" \t·•|,/")
        if len(line) > 1:
            lines.append(line)
    return lines


def _is_meta(line: str) -> bool:
    if _EXT_RE.search(line) or _SIZE_RE.search(line):
        return True
    return bool(_META_LINE_RE.match(line.strip()))


def _parse_size(num: str, unit: str) -> int:
    try:
        n = float(num.replace(",", "."))
    except ValueError:
        return 0
    return int(n * {"B": 1, "KB": 1_024, "MB": 1_048_576, "GB": 1_073_741_824}.get(unit.upper(), 1))


def _parse_result(md5: str, inner_html: str) -> "BookResult | None":
    lines = _to_lines(inner_html[:2000])
    if not lines:
        return None

    full = " ".join(lines)
    ext_m = _EXT_RE.search(full)
    size_m = _SIZE_RE.search(full)
    year_m = _YEAR_RE.search(full)
    lang_m = _LANG_RE.search(full)

    content = [l for l in lines if not _is_meta(l)]
    if not content:
        return None

    return BookResult(
        id=md5,
        title=content[0],
        author=content[1] if len(content) > 1 else "",
        year=year_m.group(1) if year_m else "",
        language=lang_m.group(1) if lang_m else "",
        size_bytes=_parse_size(size_m.group(1), size_m.group(2)) if size_m else 0,
        extension=ext_m.group(1).lower() if ext_m else "",
        md5=md5,
        download_url=f"https://annas-archive.org/md5/{md5}",
    )


async def _try_mirror(base: str, query: str, limit: int, proxy: str | None) -> "list[BookResult] | None":
    try:
        async with httpx.AsyncClient(
            headers=_HEADERS, timeout=12.0, proxy=proxy,
            trust_env=False, follow_redirects=True,
        ) as client:
            r = await client.get(f"{base}/search", params={"q": query})
            if r.status_code in (403, 429, 503):
                logger.warning("Anna's Archive %s → HTTP %s (proxy=%s)", base, r.status_code, proxy)
                return None
            r.raise_for_status()
    except Exception as e:
        logger.warning("Anna's Archive %s failed (proxy=%s): %s", base, proxy, e)
        return None

    md5_count = len(re.findall(r"/md5/[a-f0-9]{32}", r.text, re.IGNORECASE))
    logger.info("Anna's Archive %s: HTTP %s, %d bytes, %d /md5/ links", base, r.status_code, len(r.text), md5_count)

    if md5_count == 0:
        snippet = re.sub(r"\s+", " ", r.text[:300]).strip()
        logger.warning("Anna's Archive %s: no /md5/ links — snippet: %s", base, snippet)
        return None

    results: list[BookResult] = []
    seen: set[str] = set()
    for m in _MD5_SEG_RE.finditer(r.text):
        if len(results) >= limit:
            break
        md5 = m.group(1).lower()
        if md5 in seen:
            continue
        seen.add(md5)
        book = _parse_result(md5, m.group(2))
        if book and book.title:
            results.append(book)

    if not results:
        logger.warning("Anna's Archive %s: found %d /md5/ links but parsed 0 — HTML structure may have changed", base, md5_count)

    return results if results else None


async def search(query: str, limit: int = 25) -> list[BookResult]:
    await _prefetch_dns()
    for proxy in (None, _TOR_PROXY):
        tasks = [asyncio.create_task(_try_mirror(b, query, limit, proxy)) for b in _BASES]
        for coro in asyncio.as_completed(tasks):
            result = await coro
            if result is not None:
                for t in tasks:
                    t.cancel()
                return result
    return []
