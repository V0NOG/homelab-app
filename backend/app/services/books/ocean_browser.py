"""Optional on-demand Selenium browser through a private FlareSolverr service.

Cookies stay with the browser transport. They are never replayed using a
different curl TLS fingerprint or sent to the download redirect sites.
"""
import os
import threading
from http.cookies import SimpleCookie
from urllib.parse import urlencode, urlparse

import httpx

from app.services.net_safety import url_is_public

_local = threading.local()


def browser_request(method: str, url: str, config: dict, *, params=None, data=None):
    endpoint = os.getenv("OCEANOFPDF_BROWSER_URL", "").strip().rstrip("/")
    if not endpoint:
        return None
    if urlparse(url).hostname != "oceanofpdf.com" or not url_is_public(url):
        raise ValueError("Browser recovery only supports public OceanofPDF pages")
    if method not in {"GET", "POST"}:
        raise ValueError("Unsupported browser request method")
    request_url = str(httpx.URL(url).copy_merge_params(params or {}))
    key = (config.get("cookie", ""), config.get("proxy", ""), endpoint)
    if getattr(_local, "key", None) != key:
        cookies = SimpleCookie()
        cookies.load(config.get("cookie") or "")
        _local.cookies = [{"name": name, "value": item.value, "domain": "oceanofpdf.com", "path": "/"}
                          for name, item in cookies.items()]
        _local.key = key
    payload = {
        "cmd": "request." + method.lower(), "url": request_url,
        "maxTimeout": 30000, "cookies": _local.cookies,
    }
    if method == "POST":
        payload["postData"] = urlencode(data or {})
    # A deployment-controlled endpoint can be private. Never inherit shell
    # proxies for this internal API or forward the provider's Cookie header.
    with httpx.Client(timeout=35, trust_env=False) as client:
        proxy = str(config.get("proxy") or "").strip()
        if proxy:
            # Reusing the exact exit path is necessary for clearance. The local
            # configuration uses no proxy; stateless requests support no auth.
            parsed = urlparse(proxy)
            if parsed.username or parsed.password:
                raise ValueError("Browser recovery requires a proxy without URL credentials")
            payload["proxy"] = {"url": proxy}
        result = client.post(endpoint + "/v1", json=payload)
        result.raise_for_status()
        body = result.json()
    if body.get("status") != "ok":
        raise RuntimeError("Browser verification did not complete within 30 seconds")
    solution = body.get("solution") or {}
    final_url = str(solution.get("url") or request_url)
    if not url_is_public(final_url):
        raise ValueError("Browser returned an unsafe destination")
    # Browser profiles are temporary and destroyed by FlareSolverr when each
    # request finishes. Retain only the provider's cookies in worker memory.
    _local.cookies = [
        cookie for cookie in solution.get("cookies", [])
        if str(cookie.get("domain", "")).lstrip(".") == "oceanofpdf.com"
    ]
    return httpx.Response(
        int(solution.get("status") or 502),
        headers={"Content-Type": "text/html"},
        text=str(solution.get("response") or ""),
        request=httpx.Request(method, final_url),
    )
