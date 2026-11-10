from types import SimpleNamespace

import httpx
import pytest

from app.services.books import ocean_browser, oceanofpdf as ocean


def response(status=200, text="<html>OK</html>", headers=None, url="https://oceanofpdf.com/"):
    return httpx.Response(status, text=text, headers=headers, request=httpx.Request("GET", url))


@pytest.fixture(autouse=True)
def isolate_transport(monkeypatch):
    monkeypatch.setattr(ocean, "_cooldowns", {})
    monkeypatch.setattr(ocean, "_search_cache", {})
    monkeypatch.setattr(ocean, "_last_request_at", 0)
    monkeypatch.setattr(ocean, "sleep", lambda _seconds: None)
    monkeypatch.setattr(ocean, "_read_session_config", lambda: {})
    monkeypatch.delenv("OCEANOFPDF_BROWSER_URL", raising=False)


def test_profile_headers_and_clearance_are_scoped(monkeypatch):
    monkeypatch.setattr(ocean, "_read_session_config", lambda: {"cookie": "cf_clearance=test"})
    primary = ocean._request_kwargs()["headers"]
    assert primary["Cookie"] == "cf_clearance=test"
    assert "User-Agent" not in primary
    assert "Sec-Ch-Ua" not in primary
    for url in ("https://editingfree.com/", "https://fs1.oceanofpdf.com/book"):
        assert "Cookie" not in ocean._request_kwargs(url=url)["headers"]


def test_background_cloudflare_script_is_not_a_challenge():
    assert not ocean._is_challenge_response(response(text='<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script><article>A book</article>'))
    assert ocean._is_challenge_response(response(403, headers={"CF-Mitigated": "challenge"}))
    assert ocean._is_challenge_response(response(text="<title>Just a moment...</title>"))


def test_challenge_uses_browser_once_and_cools_down(monkeypatch):
    calls = []
    def request(*args, **kwargs):
        calls.append("http")
        return response(403, headers={"cf-mitigated": "challenge"})
    def browser(*args, **kwargs):
        calls.append("browser")
        return None
    monkeypatch.setattr(ocean, "browser_request", browser)
    sess = SimpleNamespace(request=request)
    assert ocean._request_html(sess, "GET", ocean._BASE, timeout=8).status_code == 403
    with pytest.raises(RuntimeError, match="cooling down"):
        ocean._request_html(sess, "GET", ocean._BASE, timeout=8)
    assert calls == ["http", "browser"]


def test_browser_html_reaches_normal_search_parser(monkeypatch):
    html = '<article><h2><a href="/authors/author/book/">[EPUB] A Book</a></h2>Author: Author Language: English</article>'
    sess = SimpleNamespace(request=lambda *a, **kw: response(403, headers={"cf-mitigated": "challenge"}))
    monkeypatch.setattr(ocean, "_session", lambda: sess)
    monkeypatch.setattr(ocean, "browser_request", lambda *a, **kw: response(text=html))
    outcome = ocean._search_sync_outcome("A Book", 3)
    assert outcome.state == "ok"
    assert len(outcome.items) == 1
    assert outcome.items[0].extension == "epub"
    assert not ocean._cooldowns


def test_solver_failure_preserves_challenge_and_stale_results(monkeypatch):
    row = ocean.BookResult("id", "Book", "Author", "", "", 0, "epub", ocean._BASE)
    ocean._search_cache["book"] = (ocean.time() - 1000, [row])
    monkeypatch.setattr(ocean, "_session", lambda: SimpleNamespace(
        request=lambda *a, **kw: response(403, headers={"cf-mitigated": "challenge"})))
    def fail(*args, **kwargs):
        raise RuntimeError("private solver diagnostic")
    monkeypatch.setattr(ocean, "browser_request", fail)
    outcome = ocean._search_sync_outcome("book", 3)
    assert outcome.state == "stale"
    assert outcome.items == [row]
    assert "private" not in outcome.message
    assert ocean._cooldowns


def test_fresh_session_test_does_not_use_cached_search(monkeypatch):
    row = ocean.BookResult("id", "Book", "Author", "", "", 0, "epub", ocean._BASE)
    ocean._search_cache["book"] = (ocean.time(), [row])
    monkeypatch.setattr(ocean, "_session", lambda: SimpleNamespace(
        request=lambda *a, **kw: response(403, headers={"cf-mitigated": "challenge"})))
    assert ocean._search_sync_outcome("book", 3, use_cache=False).state == "challenge"


def test_download_form_chain_resolves_relative_actions(monkeypatch):
    pages = iter([
        response(text='<form id="my_form" method="post" action="/next"><input name="id" value="2"></form>', url="https://editingfree.com/start"),
        response(text='https://fs1.oceanofpdf.com/book.epub?md5=example&amp;expires=999'),
    ])
    calls = []
    def request(sess, method, url, **kwargs):
        calls.append((method, url, kwargs.get("data")))
        return next(pages)
    monkeypatch.setattr(ocean, "_request_html", request)
    signed = ocean._follow_form_chain(None, ocean._FETCH_RESOURCE, {"id": "1"}, ocean._BASE)
    assert calls[1] == ("POST", "https://editingfree.com/next", {"id": "2"})
    assert signed.endswith("md5=example&expires=999")


@pytest.mark.parametrize("separator", [r"\u0026", r"\x26", "&amp;", "&"])
def test_download_chain_decodes_javascript_signed_url(monkeypatch, separator):
    from urllib.parse import parse_qs, urlparse
    html = 'var downloadUrl = "https://fs4.oceanofpdf.com/book.epub?md5=signature' + separator + 'expires=1999999999";'
    monkeypatch.setattr(ocean, "_request_html", lambda *a, **kw: response(text=html))
    signed = ocean._follow_form_chain(None, ocean._FETCH_RESOURCE, {"id": "1"}, ocean._BASE)
    assert parse_qs(urlparse(signed).query) == {"md5": ["signature"], "expires": ["1999999999"]}


def test_429_respects_retry_after(monkeypatch):
    monkeypatch.setattr(ocean, "monotonic", lambda: 100)
    sess = SimpleNamespace(request=lambda *a, **kw: response(429, headers={"Retry-After": "180"}))
    ocean._request_html(sess, "GET", ocean._BASE, timeout=8)
    assert ocean._cooldowns["oceanofpdf.com"] == 280


def test_redirect_drops_cookie_and_rejects_private_target(monkeypatch):
    monkeypatch.setattr(ocean, "_read_session_config", lambda: {"cookie": "cf_clearance=test"})
    calls = []
    def request(method, url, **kwargs):
        calls.append((url, kwargs["headers"]))
        if len(calls) == 1:
            return response(302, headers={"Location": "https://editingfree.com/form"})
        return response(302, headers={"Location": "http://127.0.0.1/admin"})
    with pytest.raises(ValueError, match="public"):
        ocean._request_html(SimpleNamespace(request=request), "GET", ocean._BASE, timeout=8)
    assert len(calls) == 2
    assert "Cookie" in calls[0][1]
    assert "Cookie" not in calls[1][1]


def test_session_cookie_change_closes_worker_session(monkeypatch):
    closed = []
    old = SimpleNamespace(close=lambda: closed.append(True))
    monkeypatch.setattr(ocean._session_local, "value", old, raising=False)
    monkeypatch.setattr(ocean._session_local, "key", ("old", "", ocean._IMPERSONATE), raising=False)
    new = object()
    monkeypatch.setattr(ocean.cffi_requests, "Session", lambda **kw: new)
    assert ocean._session() is new
    assert closed == [True]


def test_session_test_reports_challenge_instead_of_no_results(monkeypatch):
    monkeypatch.setattr(ocean, "_search_sync_outcome", lambda *a, **kw: ocean.SearchOutcome([], "challenge", "Browser verification required"))
    monkeypatch.setattr(ocean, "_record_test", lambda *a: None)
    monkeypatch.setattr(ocean, "session_status", lambda: {})
    result = ocean.test_session()
    assert result["ok"] is False
    assert result["message"] == "Browser verification required"


def test_browser_adapter_encodes_post_and_keeps_cookies_private(monkeypatch):
    monkeypatch.setenv("OCEANOFPDF_BROWSER_URL", "http://ocean-browser:8191")
    payloads = []
    def handle(request):
        import json
        payloads.append(json.loads(request.content))
        return httpx.Response(200, json={"status": "ok", "solution": {
            "url": "https://oceanofpdf.com/", "status": 200, "response": "<article>Book</article>",
            "cookies": [{"name": "cf_clearance", "value": "new", "domain": ".oceanofpdf.com"},
                        {"name": "third_party", "value": "private", "domain": "other.example"}],
        }})
    client = httpx.Client(transport=httpx.MockTransport(handle))
    monkeypatch.setattr(ocean_browser.httpx, "Client", lambda **kw: client)
    result = ocean_browser.browser_request("POST", "https://oceanofpdf.com/Fetching_Resource.php", {"cookie": "cf_clearance=old"}, data={"filename": "a & b.epub", "id": "1"})
    assert result.status_code == 200
    assert payloads[0]["postData"] == "filename=a+%26+b.epub&id=1"
    assert payloads[0]["cookies"][0]["value"] == "old"
    assert [c["name"] for c in ocean_browser._local.cookies] == ["cf_clearance"]


def test_download_cleans_partial_file_on_failure(monkeypatch, tmp_path):
    signed = "https://fs1.oceanofpdf.com/book.epub"
    monkeypatch.setattr(ocean, "_resolve_sync", lambda *a: (signed, "book.epub"))
    closed = []
    r = SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None,
                        iter_content=lambda **kw: iter([b"too much"]), close=lambda: closed.append(True))
    monkeypatch.setattr(ocean, "_session", lambda: SimpleNamespace(get=lambda *a, **kw: r))
    dest = tmp_path / "book.epub"
    with pytest.raises(RuntimeError, match="byte limit"):
        ocean._download_sync("https://oceanofpdf.com/authors/a/book/", "epub", dest, 1)
    assert not dest.exists()
    assert not dest.with_suffix(".epub.part").exists()
    assert closed == [True]


@pytest.mark.parametrize("destination,allowed", [
    ("https://fs2.oceanofpdf.com/book.epub", True),
    ("http://127.0.0.1/admin", False),
])
def test_download_checks_each_redirect(monkeypatch, tmp_path, destination, allowed):
    monkeypatch.setattr(ocean, "_resolve_sync", lambda *a: ("https://fs1.oceanofpdf.com/book.epub", "book.epub"))
    calls = []
    closed = []
    def get(url, **kwargs):
        calls.append(url)
        if len(calls) == 1:
            return SimpleNamespace(status_code=302, headers={"Location": destination}, close=lambda: closed.append("redirect"))
        return SimpleNamespace(status_code=200, headers={}, raise_for_status=lambda: None,
                               iter_content=lambda **kw: iter([b"book"]), close=lambda: closed.append("file"))
    monkeypatch.setattr(ocean, "_session", lambda: SimpleNamespace(get=get))
    dest = tmp_path / "book.epub"
    if allowed:
        assert ocean._download_sync("https://oceanofpdf.com/authors/a/book/", "epub", dest, 100)[0] == 4
        assert dest.read_bytes() == b"book"
        assert closed == ["redirect", "file"]
    else:
        with pytest.raises(ValueError, match="public OceanofPDF"):
            ocean._download_sync("https://oceanofpdf.com/authors/a/book/", "epub", dest, 100)
        assert len(calls) == 1
        assert closed == ["redirect"]


def test_signed_url_with_escaped_slashes_is_decoded_before_matching(monkeypatch):
    page = response(text=r'var url = "https:\/\/fs3.oceanofpdf.com\/book.epub?md5=test\u0026expires=999";')
    monkeypatch.setattr(ocean, '_request_html', lambda *a, **kw: page)
    assert ocean._follow_form_chain(None, ocean._FETCH_RESOURCE, {'id': '1'}, ocean._BASE) == 'https://fs3.oceanofpdf.com/book.epub?md5=test&expires=999'


def test_form_chain_allows_same_action_with_progressing_payload(monkeypatch):
    pages = iter([
        response(text='<form id="my_form" action="/step" method="post"><input name="step" value="1"></form>'),
        response(text='<form id="my_form" action="/step" method="post"><input name="step" value="2"></form>'),
        response(text='//fs3.oceanofpdf.com/book.epub?md5=test&amp;expires=999'),
    ])
    calls = []
    def request(*args, **kwargs):
        calls.append(kwargs['data'].copy())
        return next(pages)
    monkeypatch.setattr(ocean, '_request_html', request)
    assert ocean._follow_form_chain(None, ocean._FETCH_RESOURCE, {'id': '1'}, ocean._BASE).startswith('https://fs3.')
    assert calls == [{'id': '1'}, {'step': '1'}, {'step': '2'}]


def test_repeated_form_payload_is_bounded(monkeypatch):
    calls = []
    def request(*a, **kw):
        calls.append(True)
        return response(text='<form id="my_form" action="/step" method="post"><input name="step" value="1"></form>')
    monkeypatch.setattr(ocean, '_request_html', request)
    with pytest.raises(ocean.DownloadError) as caught:
        ocean._follow_form_chain(None, ocean._FETCH_RESOURCE, {'id': '1'}, ocean._BASE)
    assert caught.value.code == 'link_resolution_failed'
    assert len(calls) == 2


def test_missing_link_restarts_resolution_once(monkeypatch, tmp_path):
    attempts = []
    monkeypatch.setattr(ocean, 'sleep', lambda _: None)
    def resolve(*a):
        attempts.append(True)
        if len(attempts) == 1:
            raise ocean.DownloadError('Missing link', code='link_resolution_failed', retryable=True)
        return 'https://fs3.oceanofpdf.com/book.epub', 'book.epub'
    monkeypatch.setattr(ocean, '_resolve_sync', resolve)
    stream = SimpleNamespace(status_code=200, headers={'Content-Length': '4'}, raise_for_status=lambda: None,
                             iter_content=lambda **kw: iter([b'book']), close=lambda: None)
    monkeypatch.setattr(ocean, '_session', lambda: SimpleNamespace(get=lambda *a, **kw: stream))
    dest = tmp_path / 'book.epub'
    assert ocean._download_sync(ocean._BASE + '/authors/a/book/', 'epub', dest, 100)[0] == 4
    assert len(attempts) == 2
    assert dest.read_bytes() == b'book'


@pytest.mark.parametrize('first', ['expired', 'truncated', 'timeout', 'html'])
def test_transient_transfer_failure_renews_link_and_discards_partial(monkeypatch, tmp_path, first):
    monkeypatch.setattr(ocean, 'sleep', lambda _: None)
    resolves = []
    def resolve(*a):
        resolves.append(True)
        return f'https://fs3.oceanofpdf.com/book.epub?attempt={len(resolves)}', 'book.epub'
    monkeypatch.setattr(ocean, '_resolve_sync', resolve)
    calls, closed = [], []
    def get(url, **kw):
        calls.append(url)
        attempt = len(calls)
        def check():
            if attempt == 1 and first == 'expired':
                response(403).raise_for_status()
        def chunks(**kw):
            if attempt == 1:
                yield b'bad'
                if first == 'timeout':
                    raise ocean.cffi_requests.exceptions.Timeout('private network diagnostic')
            else:
                yield b'book'
        headers = {'Content-Length': '4'}
        if attempt == 1 and first == 'html':
            headers['Content-Type'] = 'text/html'
        return SimpleNamespace(status_code=403 if attempt == 1 and first == 'expired' else 200,
            headers=headers, raise_for_status=check, iter_content=chunks, close=lambda: closed.append(attempt))
    monkeypatch.setattr(ocean, '_session', lambda: SimpleNamespace(get=get))
    dest = tmp_path / 'book.epub'
    ocean._download_sync(ocean._BASE + '/authors/a/book/', 'epub', dest, 100)
    assert len(resolves) == 2 and calls[0] != calls[1]
    assert dest.read_bytes() == b'book'
    assert closed == [1, 2]
    assert not dest.with_suffix('.epub.part').exists()


def test_provider_cooldown_is_not_retried(monkeypatch, tmp_path):
    calls = []
    def download(*a):
        calls.append(True)
        raise ocean.DownloadError('Wait', code='provider_cooldown', retry_after=120, status_code=503)
    monkeypatch.setattr(ocean, '_download_once', download)
    with pytest.raises(ocean.DownloadError) as caught:
        ocean._download_sync(ocean._BASE, 'epub', tmp_path/'book.epub', 100)
    assert caught.value.retry_after == 120
    assert len(calls) == 1


def test_recovery_is_bounded_and_does_not_expose_network_diagnostics(monkeypatch, tmp_path):
    calls = []
    monkeypatch.setattr(ocean, 'sleep', lambda _: None)
    def download(*a):
        calls.append(True)
        raise ocean.cffi_requests.exceptions.Timeout('private-cookie-or-signed-url')
    monkeypatch.setattr(ocean, '_download_once', download)
    with pytest.raises(ocean.DownloadError) as caught:
        ocean._download_sync(ocean._BASE, 'epub', tmp_path/'book.epub', 100)
    assert len(calls) == 2
    assert 'private' not in str(caught.value)


def test_rate_limit_preserves_retry_after_without_retrying(monkeypatch, tmp_path):
    calls = []
    def download(*args):
        calls.append(True)
        response(429, headers={'Retry-After': '180'}).raise_for_status()
    monkeypatch.setattr(ocean, '_download_once', download)
    with pytest.raises(ocean.DownloadError) as caught:
        ocean._download_sync(ocean._BASE, 'epub', tmp_path/'book.epub', 100)
    assert len(calls) == 1
    assert caught.value.retry_after == 180
    assert caught.value.code == 'provider_rate_limit'


def test_download_waits_for_active_provider_slot(monkeypatch):
    waits = []
    monkeypatch.setattr(ocean, '_request_lock', SimpleNamespace(
        acquire=lambda **kw: waits.append(kw['timeout']) or True, release=lambda: None))
    sess = SimpleNamespace(request=lambda *a, **kw: response())
    ocean._request_html(sess, 'GET', ocean._BASE, timeout=10, wait_for_slot=60)
    ocean._request_html(sess, 'GET', ocean._BASE, timeout=8)
    assert waits == [60, 2]
