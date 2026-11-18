import asyncio
from pathlib import Path
from types import SimpleNamespace

from app.services.media import navidrome_admin, user_management, workout_admin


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
        workout_admin_url="http://127.0.0.1:5050",
        workout_admin_timeout_seconds=10.0,
    )


def test_workout_uses_jellyfin_as_its_authentication_capability(monkeypatch):
    settings = _settings()
    monkeypatch.setattr(user_management, "get_settings", lambda: settings)
    monkeypatch.setattr(workout_admin, "get_settings", lambda: settings)
    monkeypatch.setattr(navidrome_admin, "get_settings", lambda: settings)

    capability = user_management.capabilities()["workout"]

    assert capability == {
        "supported": True,
        "configured": True,
        "list": True,
        "create": True,
        "password": False,
        "disable": False,
        "delete": True,
        "authentication": "jellyfin",
        "auto_provision": True,
    }


def test_create_user_links_workout_to_jellyfin_without_copying_password(monkeypatch):
    settings = _settings()
    monkeypatch.setattr(user_management, "get_settings", lambda: settings)
    monkeypatch.setattr(workout_admin, "get_settings", lambda: settings)
    monkeypatch.setattr(navidrome_admin, "get_settings", lambda: settings)
    calls = []

    async def fake_jellyfin_create(username, password):
        assert password == "MixedCase123"
        return {"Id": "jf-1", "Name": username}

    async def fake_create(username, jellyfin_id, display_name=""):
        calls.append((username, jellyfin_id, display_name))
        return {"id": "workout-1", "username": username, "enabled": True}

    monkeypatch.setattr(user_management.jf, "create_jellyfin_user", fake_jellyfin_create)
    monkeypatch.setattr(workout_admin, "create_user", fake_create)
    result = asyncio.run(user_management.create_user(
        "New.User",
        "MixedCase123",
        services={"jellyfin": True, "audiobookshelf": False, "navidrome": False, "workout": True},
    ))

    assert calls == [("new.user", "jf-1", "new.user")]
    assert result["success"] is True
    assert result["results"]["workout"]["ok"] is True


def test_sync_workout_users_provisions_central_shells_without_passwords(monkeypatch):
    settings = _settings()
    monkeypatch.setattr(user_management, "get_settings", lambda: settings)
    monkeypatch.setattr(workout_admin, "get_settings", lambda: settings)
    calls = []

    async def fake_jellyfin_users():
        return [
            {"Name": "Von", "Id": "jf-1", "Policy": {}},
            {"Name": "AOP", "Id": "jf-2", "Policy": {}},
        ]

    async def fake_sync(users):
        calls.append(users)
        return {"created": ["aop"], "existing": ["von"], "total": 2}

    monkeypatch.setattr(user_management.jf, "get_jellyfin_users", fake_jellyfin_users)
    monkeypatch.setattr(workout_admin, "sync_users", fake_sync)

    result = asyncio.run(user_management.sync_workout_users())

    assert calls == [[
        {"id": "jf-1", "username": "von", "display_name": "Von", "enabled": True, "admin": False, "last_seen": None},
        {"id": "jf-2", "username": "aop", "display_name": "AOP", "enabled": True, "admin": False, "last_seen": None},
    ]]
    assert result == {"success": True, "total": 2, "created": 1, "existing": 1}


def test_workout_password_and_status_follow_jellyfin_while_delete_cleans_data(monkeypatch):
    settings = _settings()
    monkeypatch.setattr(workout_admin, "get_settings", lambda: settings)
    monkeypatch.setattr(navidrome_admin, "configured", lambda: False)

    async def fake_list_users():
        return {
            "users": [{
                "username": "member",
                "services": {
                    "jellyfin": {},
                    "audiobookshelf": {},
                    "navidrome": {},
                    "workout": {"id": "workout-1", "ok": True},
                },
            }],
            "capabilities": {},
        }

    calls = []

    async def fake_delete(username):
        calls.append(("delete", username))

    monkeypatch.setattr(user_management, "list_users", fake_list_users)
    monkeypatch.setattr(workout_admin, "delete_user", fake_delete)

    password_result = asyncio.run(user_management.change_password("member", "ChangedPass123"))
    enabled_result = asyncio.run(user_management.set_enabled("member", False))
    delete_result = asyncio.run(user_management.delete_user("member", "current-admin", "member"))

    assert calls == [("delete", "member")]
    assert password_result["results"]["workout"]["ok"] is True
    assert password_result["results"]["workout"]["skipped"] is True
    assert enabled_result["results"]["workout"]["ok"] is True
    assert enabled_result["results"]["workout"]["skipped"] is True
    assert delete_result["results"]["workout"]["ok"] is True


def test_workout_bridge_is_loopback_only_and_public_proxy_blocks_admin_routes():
    compose = (ROOT / "ops/workout/docker-compose.yml").read_text()
    nginx = (ROOT / "ops/workout/nginx.conf").read_text()
    backend = (ROOT / "ops/workout/workout-backend/index.js").read_text()

    assert '"127.0.0.1:5050:5050"' in compose
    assert "location ^~ /api/internal/" in nginx
    assert "app.post('/internal/admin/users'" in backend
    assert "app.post('/internal/admin/users/sync'" in backend
    assert "app.delete('/internal/admin/users/:username'" in backend
    assert "authenticatePiMedia" in backend
    assert "ensureCentralWorkoutUser" in backend
    assert "jellyfinId" in backend
    assert "bcrypt" not in backend
    assert "PIMEDIA_AUTH_URL" in compose
    assert "PIMEDIA_ME_URL" in compose
    assert "app.post('/auth/pimedia-token'" in backend
    assert '"host.docker.internal:host-gateway"' in compose


def test_home_and_dad_compose_include_the_complete_workout_stack():
    home = (ROOT / "ops/pimedia/docker-compose.yml").read_text()
    dad = (ROOT / "ops/dad/docker-compose.yml").read_text()
    updater = (ROOT / "ops/dad/update-pimedia.sh").read_text()

    for compose in (home, dad):
        assert "workout-mongo:" in compose
        assert "workout-api:" in compose
        assert "workout-web:" in compose
        assert "workout-proxy:" in compose
        assert "PIMEDIA_AUTH_URL:" in compose
        assert "PIMEDIA_ME_URL:" in compose
    assert "WORKOUT_ADMIN_URL: http://127.0.0.1:5050" in home
    assert "WORKOUT_ADMIN_URL: http://workout-api:5050" in dad
    assert "workout-api workout-web" in updater
    assert "WORKOUT_HEALTH_URL" in updater
    assert "timeout --kill-after=2s 10s mkdir -p" in updater
    assert "timeout --kill-after=5s 120s git fetch" in updater
    assert "curl --connect-timeout 2 --max-time 5" in updater

    pimedia_image = (ROOT / "ops/pimedia/Dockerfile").read_text()
    assert "curl --connect-timeout 1 --max-time 3 -fsS" in pimedia_image


def test_frontend_uses_reliable_workout_navigation_and_shared_settings_icon():
    html = (ROOT / "frontend/index.html").read_text()
    app_js = (ROOT / "frontend/js/app.js").read_text()
    services_js = (ROOT / "frontend/js/views/services.js").read_text()
    torrents_js = (ROOT / "frontend/js/views/torrents.js").read_text()
    api_js = (ROOT / "frontend/js/api.js").read_text()
    workout_app = (ROOT / "ops/workout/workout-frontend/src/App.jsx").read_text()
    workout_proxy = (ROOT / "ops/workout/lan/Caddyfile").read_text()
    views = "\n".join(
        (ROOT / path).read_text()
        for path in (
            "frontend/js/views/offline-page.js",
            "frontend/js/views/files.js",
            "frontend/js/views/services.js",
            "frontend/js/views/books.js",
            "frontend/js/views/manga-cinema.js",
            "frontend/js/views/torrents.js",
        )
    )

    shared_gear = "M9.5 3.8 10 2h4l.5 1.8a8.5 8.5 0 0 1 1.7.7"
    assert "openWorkoutApp()" in app_js
    assert "window.location.assign(this.workoutAppUrl())" in app_js
    assert "#pimedia_token=${encodeURIComponent(token)}" in app_js
    assert ":8445" in workout_proxy
    assert "pimedia_token" in workout_app
    assert "piMediaUrl(destination)" in workout_app
    assert "if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();" in torrents_js
    assert "window.open('https://pimedia.local:8444/" not in views
    assert "homeMobileVisitApp(app.tab)" in html
    assert "if (tab === 'workout') { a.openWorkoutApp?.(); return; }" in (ROOT / "frontend/js/glass-shell.js").read_text()
    assert "adminUserForm.services.workout" in html
    assert "syncWorkoutUsers()" in html
    assert "adminWorkoutSync" in api_js
    assert "svcBadge(row,'workout','Workout')" in html
    assert "workout: !!caps.workout?.supported" in services_js
    assert html.count(shared_gear) >= 8
    assert shared_gear in app_js
    assert shared_gear in workout_app
