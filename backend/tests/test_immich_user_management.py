import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.services.media import immich_admin, navidrome_admin, user_management, workout_admin


ROOT = Path(__file__).resolve().parents[2]


def _settings():
    return SimpleNamespace(
        jellyfin_url="",
        jellyfin_api_key="",
        audiobookshelf_url="",
        audiobookshelf_api_token="",
        navidrome_url="",
        navidrome_admin_username="",
        navidrome_admin_password="",
        workout_admin_url="",
        immich_url="http://immich:2283",
        immich_api_key="scoped-test-key",
        immich_email_domain="pimedia.local",
        immich_admin_timeout_seconds=10.0,
    )


def _patch_settings(monkeypatch):
    settings = _settings()
    monkeypatch.setattr(user_management, "get_settings", lambda: settings)
    monkeypatch.setattr(immich_admin, "get_settings", lambda: settings)
    monkeypatch.setattr(workout_admin, "get_settings", lambda: settings)
    monkeypatch.setattr(navidrome_admin, "get_settings", lambda: settings)
    return settings


def test_immich_scoped_admin_capabilities_and_email_mapping(monkeypatch):
    _patch_settings(monkeypatch)

    assert immich_admin.capabilities() == {
        "supported": True,
        "configured": True,
        "list": True,
        "create": True,
        "password": True,
        "disable": False,
        "delete": False,
    }
    assert immich_admin.email_for_username("Von") == "von@pimedia.local"
    assert immich_admin.email_for_username("Von", "person@example.com") == "person@example.com"
    with pytest.raises(ValueError):
        immich_admin.email_for_username("Von", "not-an-email")


def test_list_users_matches_immich_name_to_jellyfin_username(monkeypatch):
    _patch_settings(monkeypatch)

    async def fake_jellyfin_users():
        return [{"Id": "jf-von", "Name": "Von", "Policy": {"IsAdministrator": True}}]

    async def fake_immich_users():
        return [{
            "id": "immich-von",
            "email": "connor@example.com",
            "name": "von",
            "isAdmin": True,
            "status": "active",
        }]

    monkeypatch.setattr(user_management.jf, "get_jellyfin_users", fake_jellyfin_users)
    monkeypatch.setattr(immich_admin, "list_users", fake_immich_users)

    result = asyncio.run(user_management.list_users())

    assert result["users"][0]["username"] == "von"
    assert result["users"][0]["services"]["immich"] == {
        "ok": True,
        "id": "immich-von",
        "username": "von",
        "email": "connor@example.com",
        "enabled": True,
        "admin": True,
        "created_at": "",
    }


def test_create_and_change_password_include_immich_without_deleting_photos(monkeypatch):
    _patch_settings(monkeypatch)
    calls = []

    async def fake_create(username, password, *, email="", is_admin=False):
        calls.append(("create", username, password, email, is_admin))
        return {"id": "immich-new", "name": username, "email": email}

    async def fake_change(user_id, password):
        calls.append(("password", user_id, password))
        return {"id": user_id}

    async def fake_list_users():
        return {
            "users": [{
                "username": "member",
                "is_admin": False,
                "services": {
                    "jellyfin": {},
                    "audiobookshelf": {},
                    "navidrome": {},
                    "workout": {},
                    "immich": {"id": "immich-member", "ok": True},
                },
            }],
            "capabilities": {},
        }

    monkeypatch.setattr(immich_admin, "create_user", fake_create)
    monkeypatch.setattr(immich_admin, "change_password", fake_change)
    monkeypatch.setattr(user_management, "list_users", fake_list_users)
    monkeypatch.setattr(navidrome_admin, "configured", lambda: False)

    created = asyncio.run(user_management.create_user(
        "New.User",
        "MixedCase123",
        services={"jellyfin": False, "audiobookshelf": False, "navidrome": False, "workout": False, "immich": True},
        immich_email="new.user@example.com",
    ))
    changed = asyncio.run(user_management.change_password("member", "ChangedPass123"))
    deleted = asyncio.run(user_management.delete_user("member", "current-admin", "member"))

    assert calls == [
        ("create", "new.user", "MixedCase123", "new.user@example.com", False),
        ("password", "immich-member", "ChangedPass123"),
    ]
    assert created["results"]["immich"]["ok"] is True
    assert changed["results"]["immich"]["message"] == "password updated"
    assert deleted["results"]["immich"]["message"] == "retained to protect photos"
    assert deleted["results"]["immich"]["skipped"] is True


def test_dad_transmission_has_persistent_incomplete_and_watch_mounts():
    compose = (ROOT / "ops/dad/docker-compose.yml").read_text()

    assert "Downloads/Torrents:/downloads" in compose
    assert "/srv/appdata/transmission/watch:/watch" in compose


def test_music_worker_reports_navidrome_scan_outcome_instead_of_permanent_pending():
    worker = (ROOT / "backend/app/services/music/worker.py").read_text()

    assert '"scan_requested" if ok else "scan_failed"' in worker
    assert "asyncio.create_task(nav.start_scan())" not in worker
