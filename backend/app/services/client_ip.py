"""The address of the client behind a request, for rate limiting and logs.

Behind the Caddy proxy every request arrives from the proxy container, so the
real client is taken from X-Forwarded-For, but only when the direct peer is
one of the TRUSTED_PROXIES. Anyone else's X-Forwarded-For is ignored, so a
client talking to port 8009 directly can't pick its own address.
"""
import ipaddress
import socket
import time

from starlette.requests import Request

from app.config import get_settings

_CACHE_TTL_SECONDS = 60.0
_cache: dict = {"key": None, "at": 0.0, "ips": frozenset()}


def _resolve(name: str) -> set[str]:
    try:
        return {str(ipaddress.ip_address(name))}
    except ValueError:
        pass
    try:
        return {info[4][0] for info in socket.getaddrinfo(name, None, type=socket.SOCK_STREAM)}
    except OSError:
        return set()


def trusted_proxy_ips() -> frozenset[str]:
    raw = get_settings().trusted_proxies or ""
    now = time.monotonic()
    if _cache["key"] == raw and now - _cache["at"] < _CACHE_TTL_SECONDS:
        return _cache["ips"]
    ips: set[str] = set()
    for name in (part.strip() for part in raw.split(",")):
        if name:
            ips |= _resolve(name)
    _cache.update(key=raw, at=now, ips=frozenset(ips))
    return _cache["ips"]


def client_ip(req: Request) -> str:
    peer = req.client.host if req.client else "unknown"
    trusted = trusted_proxy_ips()
    if peer not in trusted:
        return peer
    # The right-most entry is the one the trusted proxy appended itself.
    forwarded = [p.strip() for p in (req.headers.get("x-forwarded-for") or "").split(",") if p.strip()]
    for candidate in reversed(forwarded):
        if candidate not in trusted:
            try:
                return str(ipaddress.ip_address(candidate))
            except ValueError:
                return peer
    return peer
