"""Outbound URL checks shared by the routes that fetch user-supplied URLs.

PiMedia runs next to Jellyfin, Transmission, Navidrome and friends on the same
host or compose network, so any server-side fetch of a caller-chosen URL must
refuse loopback, private, link-local and other non-public addresses.
"""
import asyncio
import ipaddress
import socket
from urllib.parse import urlparse


def _resolve(host: str, port: int) -> list:
    return socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)


def _ip_is_public(value: str) -> bool:
    try:
        ip = ipaddress.ip_address(value.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def host_is_public(host: str, port: int | None = None) -> bool:
    """True only when every address the host resolves to is a public one."""
    host = (host or "").strip().strip("[]").rstrip(".").lower()
    if not host or host == "localhost" or host.endswith((".localhost", ".local", ".internal", ".lan", ".home.arpa")):
        return False
    try:
        infos = _resolve(host, port or 443)
    except (OSError, UnicodeError):
        return False
    addresses = {info[4][0] for info in infos}
    return bool(addresses) and all(_ip_is_public(addr) for addr in addresses)


def url_is_public(url: str) -> bool:
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    try:
        port = parsed.port
    except ValueError:
        return False
    return host_is_public(parsed.hostname, port or (443 if parsed.scheme == "https" else 80))


async def url_is_public_async(url: str) -> bool:
    return await asyncio.to_thread(url_is_public, url)
