"""
OceanofPDF scraper — search + signed CDN download resolution.

Inspired by github.com/Krishna-Sivakumar/opdf-scraper. That repo's plain
requests.get approach no longer bypasses oceanofpdf.com's Cloudflare
protection (the site now serves a Turnstile challenge), and the download
flow has changed since the repo was last updated.

curl_cffi supplies a coherent Chrome TLS/HTTP profile and browser headers.
An optional local browser handles challenged HTML requests. Either client
can still be challenged; repeated failures trigger a bounded cooldown.

curl_cffi is sync, so call wrappers run inside asyncio.to_thread.
"""
import asyncio
import html as _html
import json
import logging
import os
import re
import threading
import random
import math
from email.utils import parsedate_to_datetime
from dataclasses import asdict, dataclass
from pathlib import Path
from time import monotonic, sleep, time
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup
from curl_cffi import requests as cffi_requests

from app.config import get_settings
from app.services.net_safety import url_is_public
from app.services.books.ocean_browser import browser_request
from app.services.books import source_index

logger = logging.getLogger("services.books.oceanofpdf")

_BASE = "https://oceanofpdf.com"
_SEARCH_URL = f"{_BASE}/"
_FETCH_RESOURCE = f"{_BASE}/Fetching_Resource.php"
_IMPERSONATE = os.getenv("OCEANOFPDF_IMPERSONATE", "chrome").strip() or "chrome"
_CDN_HOST_RE = re.compile(r"^fs\d+\.oceanofpdf\.com$")
_CDN_URL_RE = re.compile(r'(?:https?:)?//fs\d+\.oceanofpdf\.com/[^"\'\s<>]+', re.IGNORECASE)
_AUTHOR_RE = re.compile(r"Author:\s*(.+?)(?=\s+(?:Language|Genre|\[|$))", re.IGNORECASE)
_LANG_RE = re.compile(r"Language:\s*([A-Za-z]+)", re.IGNORECASE)
_DATE_RE = re.compile(r"\b(20\d{2}|19\d{2})\b")
_FORMAT_TAG_RE = re.compile(r"\[(PDF|EPUB|MOBI)\]", re.IGNORECASE)
_CHALLENGE_MARKERS = ("<title>just a moment", "<title>attention required", "cf_chl_opt", "cf-chl-")
_SEARCH_TIMEOUT_SECONDS = 8
_DETAIL_TIMEOUT_SECONDS = 10
_SEARCH_CACHE_TTL_SECONDS = 15 * 60
_SEARCH_STALE_SECONDS = 24 * 60 * 60


class DownloadError(RuntimeError):
    """Safe, actionable provider error; never include cookies or signed URLs."""

    def __init__(self, message: str, *, code: str, retryable: bool = False,
                 retry_after: int = 0, status_code: int = 502):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.retry_after = retry_after
        self.status_code = status_code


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
    cover_url: str = ""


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
_request_lock = threading.Lock()
_cooldowns: dict[str, float] = {}
_last_request_at = 0.0


def _session() -> "cffi_requests.Session":
    config = _read_session_config()
    key = (config.get("cookie", ""), config.get("proxy", ""), _IMPERSONATE)
    sess = getattr(_session_local, "value", None)
    if sess is None or getattr(_session_local, "key", None) != key:
        if sess is not None:
            sess.close()
        sess = cffi_requests.Session(impersonate=_IMPERSONATE)
        _session_local.value = sess
        _session_local.key = key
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
        "browser_configured": bool(os.getenv("OCEANOFPDF_BROWSER_URL", "").strip()),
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
    _cooldowns.clear()
    return session_status()


def clear_session() -> dict[str, Any]:
    try:
        _session_path().unlink(missing_ok=True)
    except Exception as e:
        logger.warning("OceanofPDF session config clear failed: %s", e)
    _cooldowns.clear()
    return session_status()


def _request_kwargs(extra_headers: dict[str, str] | None = None, *, url: str = _BASE) -> dict[str, Any]:
    data = _read_session_config()
    headers = {
        "Accept-Language": "en-US,en;q=0.9",
    }
    cookie = str(data.get("cookie") or "").strip()
    referer = str(data.get("referer") or _BASE).strip()
    # Let curl_cffi supply headers matching its TLS/HTTP profile. Scope the
    # manually supplied clearance cookie to the site that issued it.
    if cookie and urlparse(url).hostname == "oceanofpdf.com":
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


def _retry_delay(resp) -> float:
    value = resp.headers.get("Retry-After", "")
    try:
        seconds = float(value)
    except (ValueError, TypeError):
        try:
            seconds = parsedate_to_datetime(value).timestamp() - time()
        except (ValueError, TypeError, OverflowError):
            seconds = 60
    return max(60, min(seconds, 3600))


def _request_html(sess, method: str, url: str, *, timeout: float, wait_for_slot: float = 2, **kwargs):
    """Bound provider traffic and try an optional local browser on challenges."""
    global _last_request_at
    if not _request_lock.acquire(timeout=wait_for_slot):
        raise DownloadError("OceanofPDF is busy with another request. Please try again shortly.",
                            code="provider_busy", retry_after=5, status_code=503)
    try:
        host = urlparse(url).hostname or ""
        if _cooldowns.get(host, 0) > monotonic():
            remaining = max(1, math.ceil(_cooldowns[host] - monotonic()))
            raise DownloadError(f"OceanofPDF is cooling down after a blocked request. Try again in {remaining} seconds.",
                                code="provider_cooldown", retry_after=remaining, status_code=503)
        sleep(max(0, _last_request_at + random.uniform(0.5, 1.0) - monotonic()))
        headers = kwargs.pop("headers", None)
        for _ in range(6):
            if not url_is_public(url):
                raise ValueError("OceanofPDF request must target a public HTTP(S) address")
            r = sess.request(method, url, timeout=timeout, allow_redirects=False,
                             **_request_kwargs(headers, url=url), **kwargs)
            _last_request_at = monotonic()
            if r.status_code not in {301, 302, 303, 307, 308}:
                break
            location = r.headers.get("Location")
            r.close()
            if not location:
                raise RuntimeError("OceanofPDF returned a redirect without a location")
            url = urljoin(url, location)
            kwargs.pop("params", None)
            if r.status_code == 303 or (r.status_code in {301, 302} and method == "POST"):
                method = "GET"
                kwargs.pop("data", None)
        else:
            raise RuntimeError("Too many OceanofPDF redirects")
        if _is_challenge_response(r) and urlparse(url).hostname == "oceanofpdf.com":
            try:
                recovered = browser_request(method, url, _read_session_config(), **kwargs)
            except Exception:
                # Solver errors may contain cookies, proxy credentials or URLs.
                logger.warning("OceanofPDF browser recovery failed")
                recovered = None
            if recovered is not None:
                r.close()
                r = recovered
        if _is_challenge_response(r) or r.status_code in {403, 429, 503}:
            _cooldowns[host] = monotonic() + _retry_delay(r)
        return r
    finally:
        _last_request_at = monotonic()
        _request_lock.release()


def _is_challenge_response(resp) -> bool:
    headers = {str(k).lower(): str(v).lower() for k, v in (getattr(resp, "headers", {}) or {}).items()}
    text = (getattr(resp, "text", "") or "")[:12000].lower()
    if headers.get("cf-mitigated") == "challenge":
        return True
    if any(marker in text for marker in _CHALLENGE_MARKERS):
        return True
    return getattr(resp, "status_code", 0) in {403, 503} and any(
        marker in text for marker in ("challenge-platform", "challenges.cloudflare.com", "turnstile")
    )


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
        outcome = _search_sync_outcome(q, 3, use_cache=False)
        rows = outcome.items
        if not rows:
            raise RuntimeError(outcome.message or "No search results returned")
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
        # WordPress search cards can use lazy data-src and an empty src.
        cover = ""
        for image in art.select("img.wp-post-image, .post-thumbnail img, a[href] img"):
            cover = next((url for attr in ("data-src", "data-lazy-src", "src")
                          if (url := source_index.public_cover_url(image.get(attr) or ""))), "")
            if cover:
                break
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
            cover_url=cover,
        ))
        if len(out) >= limit:
            break
    return out


def _search_sync_outcome(q: str, limit: int, *, use_cache: bool = True) -> SearchOutcome:
    if use_cache:
        saved = source_index.lookup(q, limit)
        if saved:
            return SearchOutcome([BookResult(**row) for row in saved], "cached", query=q)
    cache_key = " ".join((q or "").casefold().split())
    now = time()
    with _search_cache_lock:
        cached = _search_cache.get(cache_key) if use_cache else None
    if use_cache and cached and now - cached[0] <= _SEARCH_CACHE_TTL_SECONDS:
        return SearchOutcome(cached[1][:limit], "ok", query=q)

    sess = _session()
    try:
        r = _request_html(sess, "GET", _SEARCH_URL, params={"s": q}, timeout=_SEARCH_TIMEOUT_SECONDS)
        if _is_challenge_response(r):
            message = "OceanofPDF requires browser verification. Automatic recovery has not restored access. Try again later or update the OceanofPDF session."
            logger.warning("OceanofPDF search challenged q=%r status=%s", q, getattr(r, "status_code", None))
            if cached and now - cached[0] <= _SEARCH_STALE_SECONDS:
                return SearchOutcome(cached[1][:limit], "stale", message, q, getattr(r, "status_code", None))
            return SearchOutcome([], "challenge", message, q, getattr(r, "status_code", None))
        r.raise_for_status()
    except Exception as e:
        logger.warning("OceanofPDF search failed (%s)", type(e).__name__)
        if cached and now - cached[0] <= _SEARCH_STALE_SECONDS:
            return SearchOutcome(cached[1][:limit], "stale", "OceanofPDF is unavailable; showing cached results.", q, getattr(locals().get("r"), "status_code", None))
        return SearchOutcome([], "unavailable", "OceanofPDF search is temporarily unavailable.", q, getattr(locals().get("r"), "status_code", None))
    rows = _parse_search(r.text, max(limit, 50))
    if rows:
        source_index.remember([asdict(row) for row in rows])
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
        raise DownloadError("OceanofPDF did not supply a download form for this edition.",
                            code="missing_download_form", retryable=True)
    return fallback


def _decode_cdn_url(value: str) -> str:
    # The countdown page embeds its URL in JavaScript, including escaped
    # ampersands. Leaving those escaped puts expires inside the md5 value.
    value = re.sub(
        r"\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2}))",
        lambda match: chr(int(match.group(1) or match.group(2), 16)),
        value,
    )
    return _html.unescape(value.replace(r"\/", "/"))


def _follow_form_chain(sess, start_url: str, start_data: dict, referer: str, max_hops: int = 6) -> str:
    """POST start_data through the chain of auto-submitting forms until we
    find a signed fs<N>.oceanofpdf.com URL in a response body. With a real
    browser TLS fingerprint, the chain often collapses to a single hop."""
    action = start_url
    data = dict(start_data)
    seen_requests: set[tuple] = set()
    for _ in range(max_hops):
        key = (action, tuple(sorted(data.items())))
        if key in seen_requests:
            break
        seen_requests.add(key)
        r = _request_html(sess, "POST", action, data=data, timeout=10, wait_for_slot=60,
                          headers={"Referer": referer})
        try:
            if _is_challenge_response(r):
                raise DownloadError("OceanofPDF requires browser verification. Please try again in a minute.",
                                    code="verification_required", retry_after=60, status_code=503)
            r.raise_for_status()
            text = r.text or ""
            response_url = str(r.url)
        finally:
            r.close()
        # Decode before matching: some pages escape the slashes as well as &.
        match = _CDN_URL_RE.search(_decode_cdn_url(text))
        if match:
            signed = match.group(0)
            return "https:" + signed if signed.startswith("//") else signed
        soup = BeautifulSoup(text, "html.parser")
        form = soup.find("form", id="my_form") or next(
            (f for f in soup.find_all("form") if "fetching_resource" not in (f.get("action") or "").lower()
             and (f.get("method") or "").lower() == "post"),
            None,
        )
        if not form or not form.get("action"):
            break
        next_action = urljoin(response_url, form["action"])
        next_data: dict[str, str] = {}
        for inp in form.find_all("input"):
            name = inp.get("name")
            if name:
                next_data[name] = inp.get("value") or ""
        referer = response_url
        action = next_action
        data = next_data or data
    raise DownloadError("OceanofPDF's intermediate pages did not provide a download link. Please try this edition again later.",
                        code="link_resolution_failed", retryable=True)


def _resolve_sync(detail_url: str, preferred_ext: str) -> tuple[str, str]:
    if not _is_book_link(detail_url):
        raise ValueError("Detail URL must be an oceanofpdf.com /authors/ page")
    sess = _session()
    r = _request_html(sess, "GET", detail_url, timeout=_DETAIL_TIMEOUT_SECONDS, wait_for_slot=60)
    try:
        if _is_challenge_response(r):
            raise DownloadError("OceanofPDF requires browser verification. Please try again in a minute.",
                                code="verification_required", retry_after=60, status_code=503)
        r.raise_for_status()
        filename, server_id = _pick_download_form(r.text, preferred_ext)
    finally:
        r.close()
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


def _download_once(detail_url: str, preferred_ext: str, dest, max_bytes: int) -> tuple[int, str]:
    signed, filename = _resolve_sync(detail_url, preferred_ext)
    sess = _session()
    # The fs<N>.oceanofpdf.com origin has hotlink protection that 403s when the
    # Referer is the bare https://oceanofpdf.com root (the default). Send the
    # detail page as Referer — matching a real browser's download click.
    for _ in range(6):
        host = (urlparse(signed).hostname or "").lower()
        if not _CDN_HOST_RE.fullmatch(host) or not url_is_public(signed):
            raise ValueError("OceanofPDF download must target a public OceanofPDF file server")
        r = sess.get(signed, stream=True, timeout=60, allow_redirects=False,
                     **_request_kwargs({"Referer": detail_url}, url=signed))
        if r.status_code not in {301, 302, 303, 307, 308}:
            break
        location = r.headers.get("Location")
        r.close()
        if not location:
            raise RuntimeError("OceanofPDF download redirect has no location")
        signed = urljoin(signed, location)
    else:
        raise RuntimeError("Too many OceanofPDF download redirects")
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        if r.headers.get("cf-mitigated", "").lower() == "challenge":
            raise DownloadError("OceanofPDF's file server requires browser verification. Please try again later.",
                                code="verification_required", retry_after=60, status_code=503)
        r.raise_for_status()
        if "text/html" in r.headers.get("Content-Type", "").lower():
            raise DownloadError("OceanofPDF returned a web page instead of the book. Please try again later.",
                                code="invalid_file_response", retryable=True)
        total = 0
        with tmp.open("wb") as fh:
            for chunk in r.iter_content(chunk_size=1024 * 256):
                if not chunk:
                    continue
                total += len(chunk)
                if total > max_bytes:
                    raise RuntimeError(f"OceanofPDF download exceeds {max_bytes} byte limit")
                fh.write(chunk)
        expected = r.headers.get("Content-Length", "")
        identity_encoding = r.headers.get("Content-Encoding", "identity").lower() == "identity"
        if not total or (identity_encoding and expected.isdigit() and total != int(expected)):
            raise DownloadError("The book download was interrupted before the complete file arrived. Please try again.",
                                code="incomplete_download", retryable=True)
        tmp.replace(dest)
    finally:
        r.close()
        tmp.unlink(missing_ok=True)
    return total, filename


def _download_sync(detail_url: str, preferred_ext: str, dest, max_bytes: int) -> tuple[int, str]:
    # One fresh resolution retry recovers transient interstitials, expired CDN
    # signatures and interrupted streams. Never retry local writes, unsafe
    # destinations, size limits, or a provider's challenge/rate-limit cooldown.
    for attempt in range(2):
        try:
            return _download_once(detail_url, preferred_ext, dest, max_bytes)
        except DownloadError as exc:
            failure = exc
        except (cffi_requests.RequestsError, httpx.HTTPError) as exc:
            response = getattr(exc, "response", None)
            status = getattr(response, "status_code", None)
            if status == 429 or (status == 503 and response.headers.get("Retry-After")):
                failure = DownloadError("OceanofPDF is limiting requests. Please wait before trying again.",
                                        code="provider_rate_limit", retry_after=math.ceil(_retry_delay(response)), status_code=503)
            elif status in {404, 410}:
                failure = DownloadError("This OceanofPDF edition is no longer available. Choose another edition.",
                                        code="edition_unavailable")
            else:
                failure = DownloadError("OceanofPDF could not finish the download after recovery. Please try again later.",
                                        code="provider_connection_failed",
                                        retryable=status is None or status in {403, 408, 500, 502, 503, 504})
        if not failure.retryable or attempt == 1:
            raise failure from None
        logger.info("Retrying OceanofPDF download with a fresh link reason=%s", failure.code)
        sleep(random.uniform(1, 2))


async def download_to(detail_url: str, preferred_ext: str, dest, max_bytes: int) -> tuple[int, str]:
    return await asyncio.to_thread(_download_sync, detail_url, preferred_ext, dest, max_bytes)
