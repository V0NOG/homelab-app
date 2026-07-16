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
import json
import logging
import os
import re
import threading
from dataclasses import dataclass
from pathlib import Path
from time import time
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup
from curl_cffi import requests as cffi_requests

from app.config import get_settings

logger = logging.getLogger("services.books.oceanofpdf")

_BASE = "https://oceanofpdf.com"
_SEARCH_URL = f"{_BASE}/"
_FETCH_RESOURCE = f"{_BASE}/Fetching_Resource.php"
_IMPERSONATE = os.getenv("OCEANOFPDF_IMPERSONATE", "chrome124").strip() or "chrome124"
_CDN_HOST_RE = re.compile(r"^fs\d+\.oceanofpdf\.com$")
_CDN_URL_RE = re.compile(r'https?://fs\d+\.oceanofpdf\.com/[^"\'\s<>]+', re.IGNORECASE)
_AUTHOR_RE = re.compile(r"Author:\s*(.+?)(?=\s+(?:Language|Genre|\[|$))", re.IGNORECASE)
_LANG_RE = re.compile(r"Language:\s*([A-Za-z]+)", re.IGNORECASE)
_DATE_RE = re.compile(r"\b(20\d{2}|19\d{2})\b")
_FORMAT_TAG_RE = re.compile(r"\[(PDF|EPUB|MOBI)\]", re.IGNORECASE)
_CHALLENGE_MARKERS = (
    "cf-mitigated",
    "challenge-platform",
    "challenges.cloudflare.com",
    "turnstile",
    "/cdn-cgi/challenge-platform/",
)
_SEARCH_TIMEOUT_SECONDS = 8
_DETAIL_TIMEOUT_SECONDS = 10
_SEARCH_CACHE_TTL_SECONDS = 15 * 60
_SEARCH_STALE_SECONDS = 24 * 60 * 60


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
    source: str = "oceanofpdf"


@dataclass
class SearchOutcome:
    items: list[BookResult]
    state: str
    message: str = ""
    query: str = ""
    status_code: int | None = None


_session_local = threading.local()
_search_cache: dict[str, tuple[float, list[BookResult]]] = {}
_search_cache_lock = threading.Lock()


def _session() -> "cffi_requests.Session":
    sess = getattr(_session_local, "value", None)
    if sess is None:
        sess = cffi_requests.Session(impersonate=_IMPERSONATE)
        _session_local.value = sess
    return sess


def _session_path() -> Path:
    path = get_settings().app_user_data_dir / "settings" / "oceanofpdf_session.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def _read_session_config() -> dict[str, Any]:
    data: dict[str, Any] = {}
    try:
        fp = _session_path()
        if fp.exists():
            parsed = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                data.update(parsed)
    except Exception as e:
        logger.warning("OceanofPDF session config read failed: %s", e)
    env_cookie = os.getenv("OCEANOFPDF_COOKIE", "").strip()
    env_referer = os.getenv("OCEANOFPDF_REFERER", "").strip()
    env_proxy = os.getenv("OCEANOFPDF_PROXY", "").strip()
    if env_cookie:
        data["cookie"] = env_cookie
        data["cookie_source"] = "env"
    if env_referer:
        data["referer"] = env_referer
    if env_proxy:
        data["proxy"] = env_proxy
    return data


def session_status() -> dict[str, Any]:
    data = _read_session_config()
    cookie = str(data.get("cookie") or "").strip()
    return {
        "configured": bool(cookie),
        "cookie_source": data.get("cookie_source") or ("stored" if cookie else ""),
        "cookie_length": len(cookie),
        "has_cf_clearance": "cf_clearance=" in cookie,
        "referer": data.get("referer") or _BASE,
        "proxy_configured": bool(data.get("proxy")),
        "updated_at": data.get("updated_at"),
        "last_test_at": data.get("last_test_at"),
        "last_test_ok": data.get("last_test_ok"),
        "last_error": data.get("last_error") or "",
        "impersonate": _IMPERSONATE,
    }


def save_session(cookie: str, referer: str = "", proxy: str = "") -> dict[str, Any]:
    cookie = (cookie or "").strip()
    if not cookie:
        raise ValueError("cookie required")
    data = {
        "cookie": cookie,
        "referer": (referer or _BASE).strip() or _BASE,
        "proxy": (proxy or "").strip(),
        "updated_at": time(),
        "cookie_source": "stored",
    }
    _session_path().write_text(json.dumps(data, indent=2), encoding="utf-8")
    _session_local.value = None
    return session_status()


def clear_session() -> dict[str, Any]:
    try:
        _session_path().unlink(missing_ok=True)
    except Exception as e:
        logger.warning("OceanofPDF session config clear failed: %s", e)
    _session_local.value = None
    return session_status()


def _request_kwargs(extra_headers: dict[str, str] | None = None) -> dict[str, Any]:
    data = _read_session_config()
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        ),
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Cache-Control": "no-cache",
        "Upgrade-Insecure-Requests": "1",
    }
    cookie = str(data.get("cookie") or "").strip()
    referer = str(data.get("referer") or _BASE).strip()
    if cookie:
        headers["Cookie"] = cookie
    if referer:
        headers["Referer"] = referer
    if extra_headers:
        headers.update(extra_headers)
    kwargs: dict[str, Any] = {"headers": headers}
    proxy = str(data.get("proxy") or "").strip()
    if proxy:
        kwargs["proxies"] = {"http": proxy, "https": proxy}
    return kwargs


def _is_challenge_response(resp) -> bool:
    headers = {str(k).lower(): str(v).lower() for k, v in (getattr(resp, "headers", {}) or {}).items()}
    text = (getattr(resp, "text", "") or "")[:12000].lower()
    if headers.get("cf-mitigated") == "challenge":
        return True
    return any(marker in text for marker in _CHALLENGE_MARKERS)


def _record_test(ok: bool, error: str = "") -> None:
    try:
        fp = _session_path()
        data = {}
        if fp.exists():
            parsed = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(parsed, dict):
                data = parsed
        data["last_test_at"] = time()
        data["last_test_ok"] = bool(ok)
        data["last_error"] = error
        fp.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except Exception:
        pass


def test_session(q: str = "dune") -> dict[str, Any]:
    try:
        rows = _search_sync(q, 3)
        if not rows:
            raise RuntimeError("No search results returned")
        _resolve_sync(rows[0].download_url, rows[0].extension)
        ok = True
        message = f"Search and download access passed ({len(rows)} result(s))"
        _record_test(ok, "" if ok else message)
        return {"ok": ok, "message": message, "count": len(rows), "results": [r.__dict__ for r in rows[:3]], **session_status()}
    except Exception as e:
        _record_test(False, str(e))
        return {"ok": False, "message": str(e), "count": 0, "results": [], **session_status()}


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


def _search_sync_outcome(q: str, limit: int) -> SearchOutcome:
    cache_key = " ".join((q or "").casefold().split())
    now = time()
    with _search_cache_lock:
        cached = _search_cache.get(cache_key)
    if cached and now - cached[0] <= _SEARCH_CACHE_TTL_SECONDS:
        return SearchOutcome(cached[1][:limit], "ok", query=q)

    sess = _session()
    try:
        r = sess.get(_SEARCH_URL, params={"s": q}, timeout=_SEARCH_TIMEOUT_SECONDS, **_request_kwargs())
        if _is_challenge_response(r):
            message = "OceanofPDF is asking for a browser verification cookie. Update the OceanofPDF session to restore direct results."
            logger.warning("OceanofPDF search challenged q=%r status=%s", q, getattr(r, "status_code", None))
            if cached and now - cached[0] <= _SEARCH_STALE_SECONDS:
                return SearchOutcome(cached[1][:limit], "stale", message, q, getattr(r, "status_code", None))
            return SearchOutcome([], "challenge", message, q, getattr(r, "status_code", None))
        r.raise_for_status()
    except Exception as e:
        logger.warning("OceanofPDF search failed q=%r: %s", q, e)
        if cached and now - cached[0] <= _SEARCH_STALE_SECONDS:
            return SearchOutcome(cached[1][:limit], "stale", str(e), q, getattr(locals().get("r"), "status_code", None))
        return SearchOutcome([], "unavailable", "OceanofPDF search is temporarily unavailable.", q, getattr(locals().get("r"), "status_code", None))
    rows = _parse_search(r.text, max(limit, 50))
    if rows:
        with _search_cache_lock:
            _search_cache[cache_key] = (now, rows)
        return SearchOutcome(rows[:limit], "ok", query=q, status_code=r.status_code)
    return SearchOutcome([], "empty", "OceanofPDF returned no matching editions.", q, r.status_code)


def _search_sync(q: str, limit: int) -> list[BookResult]:
    return _search_sync_outcome(q, limit).items


def _query_variants(query: str) -> list[str]:
    original = " ".join(str(query or "").split()).strip()
    variants = [original] if original else []
    by_match = re.match(r"^(?P<title>.+?)\s+by\s+(?P<author>.+)$", original, flags=re.IGNORECASE)
    if by_match:
        title = " ".join(by_match.group("title").split()).strip()
        author = " ".join(by_match.group("author").split()).strip()
        variants.extend([f"{title} {author}".strip(), title])
    without_formats = re.sub(r"\b(?:pdf|epub|mobi|azw3?|ebook|download)\b", " ", original, flags=re.IGNORECASE)
    variants.append(" ".join(without_formats.split()).strip())
    out: list[str] = []
    seen: set[str] = set()
    for value in variants:
        key = value.casefold()
        if len(value) < 2 or key in seen:
            continue
        seen.add(key)
        out.append(value)
    return out[:3]


async def search(q: str, limit: int = 25) -> list[BookResult]:
    q = (q or "").strip()
    if not q:
        return []
    return (await search_with_status(q, limit))["items"]


async def search_with_status(q: str, limit: int = 25) -> dict[str, Any]:
    q = (q or "").strip()
    if not q:
        return {"items": [], "state": "empty", "message": "Query required", "queries": []}
    wanted = max(1, min(limit, 50))
    queries: list[str] = []
    last = SearchOutcome([], "empty", query=q)
    for candidate in _query_variants(q):
        queries.append(candidate)
        outcome = await asyncio.to_thread(_search_sync_outcome, candidate, wanted)
        last = outcome
        if outcome.items or outcome.state in {"challenge", "unavailable", "stale"}:
            break
    return {
        "items": last.items,
        "state": last.state,
        "message": last.message,
        "query": last.query,
        "queries": queries,
        "status_code": last.status_code,
    }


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
        r = sess.post(action, data=data, timeout=10, **_request_kwargs({"Referer": referer}))
        if _is_challenge_response(r):
            raise RuntimeError("OceanofPDF Cloudflare challenge during download resolution. Update the OceanofPDF session cookie.")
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
    r = sess.get(detail_url, timeout=_DETAIL_TIMEOUT_SECONDS, **_request_kwargs())
    if _is_challenge_response(r):
        raise RuntimeError("OceanofPDF Cloudflare challenge. Update the OceanofPDF session cookie.")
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
    # The fs<N>.oceanofpdf.com origin has hotlink protection that 403s when the
    # Referer is the bare https://oceanofpdf.com root (the default). Send the
    # detail page as Referer — matching a real browser's download click.
    r = sess.get(signed, stream=True, timeout=60, **_request_kwargs({"Referer": detail_url}))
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
