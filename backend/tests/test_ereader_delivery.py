"""
Tests for the corrected E-Readers backend: Kobo (Dropbox) provider, encrypted
credential storage, OAuth state safety, secret scrubbing, the concise Navidrome
badge, and queued Kobo delivery wiring.

Network calls to Dropbox are never made here — the failure paths we assert on
(unconfigured provider, missing token, bad OAuth state) all short-circuit
before any HTTP request.
"""
import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import ereader_credentials as cred
from app.auth import jwt, reading_destinations as rd
from app.routers import auth, books
from app.services.media import kobo_delivery, user_management


def _settings(tmp_path: Path, **over):
    base = dict(
        app_user_data_dir=tmp_path / "userdata",
        jwt_secret="test-secret",
        jwt_expire_minutes=60,
        final_books_dir=tmp_path / "Books",
        final_movies_dir=tmp_path / "Movies",
        final_tv_dir=tmp_path / "TV",
        final_music_dir=tmp_path / "Music",
        final_audiobooks_dir=tmp_path / "Audiobooks",
        youtube_base_dir=tmp_path / "YouTube",
        user_media_root=tmp_path / "Users",
        navidrome_url="",
        dropbox_app_key="",
        dropbox_app_secret="",
        dropbox_redirect_uri="",
        ereader_credential_encryption_key="",
        kindle_smtp_host="", kindle_smtp_port=587, kindle_smtp_user="",
        kindle_smtp_pass="", kindle_sender_email="",
    )
    base.update(over)
    (base["final_books_dir"]).mkdir(parents=True, exist_ok=True)
    return SimpleNamespace(**base)


def _token(jellyfin_id="abcd1234"):
    return jwt.create_token({"sub": "tester", "jellyfin_id": jellyfin_id, "role": "user", "display_name": "Tester"})


def _app():
    app = FastAPI()
    app.include_router(auth.router, prefix="/api/v1/auth")
    app.include_router(books.router, prefix="/api/v1/books")
    return app


def test_credential_store_encrypts_and_roundtrips(monkeypatch, tmp_path):
    if not cred.available():
        pytest.skip("cryptography not installed in this environment")
    settings = _settings(tmp_path)
    monkeypatch.setattr(cred, "get_settings", lambda: settings)
    cred.put("abcd1234", "kobo:dev1", {"refresh_token": "super-secret", "account_name": "Connor"})
    # On disk the token must NOT appear in plaintext.
    raw = (settings.app_user_data_dir / "abcd1234" / "ereader_credentials.json").read_text()
    assert "super-secret" not in raw
    got = cred.get("abcd1234", "kobo:dev1")
    assert got["refresh_token"] == "super-secret"
    cred.delete("abcd1234", "kobo:dev1")
    assert cred.get("abcd1234", "kobo:dev1") is None


def test_kobo_provider_status_unconfigured(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(kobo_delivery, "get_settings", lambda: settings)
    status = kobo_delivery.provider_status()
    assert status["configured"] is False
    assert status["ready"] is False
    assert "app key" in status["reason"].lower()


def test_kobo_start_oauth_requires_config(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(kobo_delivery, "get_settings", lambda: settings)
    with pytest.raises(ValueError):
        kobo_delivery.start_oauth("abcd1234", "dev1")


def test_kobo_oauth_rejects_unknown_state(monkeypatch, tmp_path):
    settings = _settings(tmp_path, dropbox_app_key="appkey", dropbox_redirect_uri="https://x/cb")
    monkeypatch.setattr(kobo_delivery, "get_settings", lambda: settings)
    with pytest.raises(ValueError):
        asyncio.run(kobo_delivery.complete_oauth("never-issued", "somecode"))


def test_kobo_start_oauth_issues_pkce_state(monkeypatch, tmp_path):
    if not cred.available():
        pytest.skip("cryptography not installed in this environment")
    settings = _settings(tmp_path, dropbox_app_key="appkey", dropbox_redirect_uri="https://x/cb")
    monkeypatch.setattr(kobo_delivery, "get_settings", lambda: settings)
    monkeypatch.setattr(cred, "get_settings", lambda: settings)
    flow = kobo_delivery.start_oauth("abcd1234", "dev1")
    assert "code_challenge=" in flow["authorize_url"]
    assert "token_access_type=offline" in flow["authorize_url"]
    assert kobo_delivery.peek_state(flow["state"])["dest_id"] == "dev1"


def test_reading_destinations_scrub_secrets(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    rd.add_destination("abcd1234", {"platform": "kobo", "delivery_method": "dropbox", "label": "Kobo"})
    # Inject a stray secret directly into the stored record.
    path = settings.app_user_data_dir / "abcd1234" / "reading_destinations.json"
    data = path.read_text().replace('"provider": "dropbox"', '"provider": "dropbox", "refresh_token": "LEAK"')
    path.write_text(data)
    for d in rd.list_destinations("abcd1234"):
        assert "refresh_token" not in d


def test_navidrome_badge_is_concise_and_not_repeated(monkeypatch, tmp_path):
    settings = _settings(tmp_path, navidrome_url="http://nav")
    monkeypatch.setattr(user_management, "get_settings", lambda: settings)
    badge = user_management._navidrome_user_badge("abcd1234")
    assert badge["label"] in ("linked", "not linked")
    caps = user_management.capabilities()
    assert caps["navidrome"]["supported"] is False
    # The long explanation lives once in the capability note, never per badge.
    assert "note" in caps["navidrome"]
    assert badge["label"] not in caps["navidrome"]["note"]


def test_send_to_device_kobo_dropbox_not_connected_is_actionable(monkeypatch, tmp_path):
    settings = _settings(tmp_path, dropbox_app_key="appkey", dropbox_redirect_uri="https://x/cb")
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(rd, "get_settings", lambda: settings)
    monkeypatch.setattr(books, "get_settings", lambda: settings)
    monkeypatch.setattr(kobo_delivery, "get_settings", lambda: settings)
    monkeypatch.setattr(cred, "get_settings", lambda: settings)
    book = settings.final_books_dir / "Book.epub"
    book.write_text("epub", encoding="utf-8")
    dest = rd.add_destination("abcd1234", {"platform": "kobo", "delivery_method": "dropbox", "label": "Kobo"})
    res = TestClient(_app()).post(
        "/api/v1/books/send-to-device",
        headers={"Authorization": f"Bearer {_token()}"},
        json={"path": str(book), "title": "Book", "destination_id": dest["id"]},
    )
    # No connected provider → a single failed delivery with a reconnect hint,
    # never a pretend success.
    assert res.status_code == 400
    body = res.json()
    assert "reconnect" in body["detail"].lower() or "connect" in body["detail"].lower()
