import ipaddress
import socket

import pytest

from app.services import net_safety

# Hostnames tests use on purpose to stand for a LAN or loopback service.
PRIVATE_TEST_HOSTS = {
    "internal.example": "10.0.0.5",
    "rebind.example": "127.0.0.1",
}
PUBLIC_TEST_IP = "93.184.216.34"


@pytest.fixture(autouse=True)
def offline_dns(monkeypatch):
    """Resolve hostnames without the network so URL safety checks are
    deterministic: IP literals resolve to themselves, the names above to
    private addresses, and everything else to a public address."""

    def fake_resolve(host, port):
        try:
            ip = str(ipaddress.ip_address(host))
        except ValueError:
            ip = PRIVATE_TEST_HOSTS.get(host, PUBLIC_TEST_IP)
        family = socket.AF_INET6 if ":" in ip else socket.AF_INET
        return [(family, socket.SOCK_STREAM, 6, "", (ip, port))]

    monkeypatch.setattr(net_safety, "_resolve", fake_resolve)


@pytest.fixture(autouse=True)
def isolated_book_source_index(monkeypatch, tmp_path):
    from app.services.books import source_index
    monkeypatch.setattr(source_index, "_path", lambda: tmp_path / "book-source-index.sqlite3")
