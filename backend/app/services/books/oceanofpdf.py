"""
OceanofPDF scraper — search + signed CDN download resolution.

Inspired by github.com/Krishna-Sivakumar/opdf-scraper. That repo's plain
requests.get approach no longer bypasses oceanofpdf.com's Cloudflare
protection (the site now serves a Turnstile challenge), and the download
flow has changed since the repo was last updated.

We use curl_cffi to impersonate a real Chrome TLS+HTTP/2 fingerprint —
Cloudflare typically skips the Turnstile challenge entirely when the
handshake looks like a real browser. cloudscraper is NOT sufficient
because it spoofs HTTP headers but not the TLS handshake.

curl_cffi is sync, so call wrappers run inside asyncio.to_thread.
"""
import asyncio
import html as _html
import logging
import re
import threading
from dataclasses import dataclass
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from curl_cffi import requests as cffi_requests

logger = logging.getLogger("services.books.oceanofpdf")

_BASE = "https://oceanofpdf.com"
_SEARCH_URL = f"{_BASE}/"
_FETCH_RESOURCE = f"{_BASE}/Fetching_Resource.php"
_IMPERSONATE = "chrome124"
_CDN_HOST_RE = re.compile(r"^fs\d+\.oceanofpdf\.com$")
_CDN_URL_RE = re.compile(r'https?://fs\d+\.oceanofpdf\.com/[^"\'\s<>]+', re.IGNORECASE)
_AUTHOR_RE = re.compile(r"Author:\s*(.+?)(?=\s+(?:Language|Genre|\[|$))", re.IGNORECASE)
_LANG_RE = re.compile(r"Language:\s*([A-Za-z]+)", re.IGNORECASE)
_DATE_RE = re.compile(r"\b(20\d{2}|19\d{2})\b")
_FORMAT_TAG_RE = re.compile(r"\[(PDF|EPUB|MOBI)\]", re.IGNORECASE)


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
    publisher: str = "OceanofPDF"
    series: str = ""
    source_url: str = ""
    direct_download: bool = True


_session_local = threading.local()


def _session() -> "cffi_requests.Session":
    sess = getattr(_session_local, "value", None)
    if sess is None:
        sess = cffi_requests.Session(impersonate=_IMPERSONATE)
        _session_local.value = sess
    return sess


def _clean(value: str) -> str:
    return " ".join(_html.unescape(value or "").split())


def _is_book_link(href: str) -> bool:
    if not href:
        return False
    p = urlparse(href)
    if p.netloc and p.netloc != "oceanofpdf.com" and not p.netloc.endswith(".oceanofpdf.com"):
        return False
    return "/authors/" in p.path and p.path.endswith("/")


def _parse_search(html: str, limit: int) -> list[BookResult]:
    soup = BeautifulSoup(html, "html.parser")
    out: list[BookResult] = []
    seen: set[str] = set()
    for art in soup.find_all("article"):
        link = art.find("a", href=True)
        title_el = art.find(["h2", "h3"])
        if not link or not title_el:
            continue
        href = urljoin(_BASE, link["href"])
        if not _is_book_link(href) or href in seen:
            continue
        title = _clean(title_el.get_text())
        if not title:
            continue
        body = _clean(art.get_text(" "))
        m = _AUTHOR_RE.search(body)
        author = _clean(m.group(1)) if m else ""
        m = _LANG_RE.search(body)
        language = m.group(1).strip() if m else ""
        m = _DATE_RE.search(body)
        year = m.group(1) if m else ""
        formats = [f.lower() for f in _FORMAT_TAG_RE.findall(body)]
        extension = "epub" if "epub" in formats else (formats[0] if formats else "pdf")
        seen.add(href)
        out.append(BookResult(
            id=f"oceanofpdf:{href}",
            title=title,
            author=author,
            year=year,
            language=language,
            size_bytes=0,
            extension=extension,
            download_url=href,
            source_url=href,
            direct_download=True,
        ))
        if len(out) >= limit:
            break
    return out


def _search_sync(q: str, limit: int) -> list[BookResult]:
    sess = _session()
    try:
        r = sess.get(_SEARCH_URL, params={"s": q}, timeout=20)
        r.raise_for_status()
    except Exception as e:
        logger.warning("OceanofPDF search failed q=%r: %s", q, e)
        return []
    return _parse_search(r.text, limit)


async def search(q: str, limit: int = 25) -> list[BookResult]:
    q = (q or "").strip()
    if not q:
        return []
    return await asyncio.to_thread(_search_sync, q, max(1, min(limit, 50)))


def _pick_download_form(detail_html: str, preferred_ext: str) -> tuple[str, str]:
    """Find the Fetching_Resource form whose filename matches preferred_ext;
    fall back to the first available form. Returns (filename, server_id)."""
    soup = BeautifulSoup(detail_html, "html.parser")
    target = preferred_ext.lower().lstrip(".")
    fallback: tuple[str, str] | None = None
    for form in soup.find_all("form"):
        action = (form.get("action") or "").lower()
        if "fetching_resource.php" not in action:
            continue
        fname_input = form.find("input", attrs={"name": "filename"})
        sid_input = form.find("input", attrs={"name": "id"})
        if not fname_input or not sid_input:
            continue
        filename = fname_input.get("value") or ""
        server_id = sid_input.get("value") or ""
        if not filename or not server_id:
            continue
        if filename.lower().endswith("." + target):
            return filename, server_id
        if fallback is None:
            fallback = (filename, server_id)
    if fallback is None:
        raise RuntimeError("No download form found on OceanofPDF page")
    return fallback


def _follow_form_chain(sess, start_url: str, start_data: dict, referer: str, max_hops: int = 4) -> str:
    """POST start_data through the chain of auto-submitting forms until we
    find a signed fs<N>.oceanofpdf.com URL in a response body. With a real
    browser TLS fingerprint, the chain often collapses to a single hop."""
    action = start_url
    data = dict(start_data)
    seen_actions: set[str] = set()
    for _ in range(max_hops):
        r = sess.post(action, data=data, timeout=30, headers={"Referer": referer})
        r.raise_for_status()
        text = r.text or ""
        match = _CDN_URL_RE.search(text)
        if match:
            return _html.unescape(match.group(0))
        soup = BeautifulSoup(text, "html.parser")
        form = soup.find("form", id="my_form") or next(
            (f for f in soup.find_all("form") if "fetching_resource" not in (f.get("action") or "").lower()
             and (f.get("method") or "").lower() == "post"),
            None,
        )
        if not form or not form.get("action"):
            break
        next_action = form["action"]
        if next_action in seen_actions:
            break
        seen_actions.add(next_action)
        next_data: dict[str, str] = {}
        for inp in form.find_all("input"):
            name = inp.get("name")
            if name:
                next_data[name] = inp.get("value") or ""
        referer = action
        action = next_action
        data = next_data or data
    raise RuntimeError("Could not resolve OceanofPDF download URL")


def _resolve_sync(detail_url: str, preferred_ext: str) -> tuple[str, str]:
    if not _is_book_link(detail_url):
        raise ValueError("Detail URL must be an oceanofpdf.com /authors/ page")
    sess = _session()
    r = sess.get(detail_url, timeout=30)
    r.raise_for_status()
    filename, server_id = _pick_download_form(r.text, preferred_ext)
    signed = _follow_form_chain(
        sess,
        _FETCH_RESOURCE,
        {"id": server_id, "filename": filename},
        referer=detail_url,
    )
    host = (urlparse(signed).hostname or "").lower()
    if not _CDN_HOST_RE.match(host):
        raise RuntimeError(f"Unexpected download host: {host}")
    return signed, filename


def _download_sync(detail_url: str, preferred_ext: str, dest, max_bytes: int) -> tuple[int, str]:
    signed, filename = _resolve_sync(detail_url, preferred_ext)
    sess = _session()
    r = sess.get(signed, stream=True, timeout=60)
    try:
        r.raise_for_status()
        total = 0
        tmp = dest.with_suffix(dest.suffix + ".part")
        with tmp.open("wb") as fh:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise RuntimeError(f"OceanofPDF download exceeds {max_bytes} byte limit")
                fh.write(chunk)
        tmp.replace(dest)
    finally:
        r.close()
    return total, filename


async def download_to(detail_url: str, preferred_ext: str, dest, max_bytes: int) -> tuple[int, str]:
    return await asyncio.to_thread(_download_sync, detail_url, preferred_ext, dest, max_bytes)
