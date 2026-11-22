import asyncio
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient


def repo_root() -> Path:
    current = Path(__file__).resolve()
    for parent in current.parents:
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent
    raise RuntimeError(f"Could not locate project root from {current}")


from app.auth.deps import require_auth, require_admin
from app.auth.jwt import create_token
from app.routers import activity as activity_router
from app.routers import events as events_router
from app.services import activity, events as event_service, user_lists
from app.services.music import queue as music_queue
from app.services.torrent import queue as torrent_queue
from app.services.media import jellyfin


def test_activity_alerts_use_stale_while_revalidate_on_cold_mount(monkeypatch):
    activity_router._alerts_snapshot = []
    activity_router._alerts_snapshot_at = 0.0
    activity_router._alerts_refresh_task = None
    monkeypatch.setattr(activity_router, "_ALERTS_COLD_WAIT_SECONDS", 0.005)

    async def slow_alerts():
        await asyncio.sleep(0.04)
        return [{"id": "ready", "title": "Ready"}]

    monkeypatch.setattr(activity_router, "_build_alerts", slow_alerts)

    async def run():
        first = await activity_router._alerts()
        await asyncio.sleep(0.05)
        second = await activity_router._alerts()
        return first, second

    first, second = asyncio.run(run())
    assert first == []
    assert second == [{"id": "ready", "title": "Ready"}]


def _settings(tmp_path: Path) -> SimpleNamespace:
    media = tmp_path / "media"
    for name in ("Movies", "TV", "Music", "Audiobooks", "Books", "YouTube", "staging"):
        (media / name).mkdir(parents=True, exist_ok=True)
    return SimpleNamespace(
        app_user_data_dir=tmp_path / "user_data",
        media_root_dir=media,
        staging_base_dir=media / "staging",
        final_movies_dir=media / "Movies",
        final_tv_dir=media / "TV",
        final_music_dir=media / "Music",
        final_audiobooks_dir=media / "Audiobooks",
        final_books_dir=media / "Books",
        youtube_base_dir=media / "YouTube",
        user_media_root=media / "Music" / "Users",
        musicreq_base_dir=tmp_path / "music-requests",
        min_free_gb=0,
        jellyfin_url="",
        jellyfin_api_key="",
        navidrome_url="",
        audiobookshelf_url="",
        audiobookshelf_api_token="",
        immich_url="",
        kindle_sender_email="",
        transmission_host="127.0.0.1",
        transmission_port=9091,
        jwt_secret="test-secret",
        jwt_expire_minutes=60,
    )


def _app(monkeypatch, tmp_path):
    settings = _settings(tmp_path)
    from app.auth import jwt as jwt_service
    monkeypatch.setattr(jwt_service, "get_settings", lambda: settings)
    monkeypatch.setattr(activity_router, "get_settings", lambda: settings)
    monkeypatch.setattr(activity, "get_settings", lambda: settings)
    monkeypatch.setattr(user_lists, "get_settings", lambda: settings)
    monkeypatch.setattr(torrent_queue, "get_settings", lambda: settings)
    monkeypatch.setattr(music_queue, "get_settings", lambda: settings)
    torrent_queue._queue = {}
    torrent_queue._order = []
    torrent_queue._btih_index = {}
    app = FastAPI()
    app.include_router(activity_router.router, prefix="/api/v1/activity")
    app.include_router(events_router.router, prefix="/api/v1/events")
    claims = {"sub": "tester", "jellyfin_id": "0123456789abcdef0123456789abcdef", "role": "admin"}
    app.dependency_overrides[require_auth] = lambda: claims
    app.dependency_overrides[require_admin] = lambda: claims
    return app


def test_event_stream_requires_valid_token(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)

    bad = client.get("/api/v1/events/stream")
    assert bad.status_code == 401

    token = create_token({"sub": "tester", "jellyfin_id": "0123456789abcdef0123456789abcdef", "role": "admin"}, expire_minutes=5)
    from starlette.requests import Request

    header_req = Request({
        "type": "http",
        "headers": [(b"authorization", f"Bearer {token}".encode())],
        "query_string": b"",
    })
    assert events_router._claims_from_request(header_req)["sub"] == "tester"

    query_req = Request({
        "type": "http",
        "headers": [],
        "query_string": f"token={token}".encode(),
    })
    assert events_router._claims_from_request(query_req)["jellyfin_id"] == "0123456789abcdef0123456789abcdef"

    hello = event_service.format_sse({"id": 0, "kind": "hello", "ts": 0, "payload": {"owner": "tester"}}, "hello")
    assert "id: 0\n" in hello
    assert "event: hello\n" in hello
    assert '"owner":"tester"' in hello


def test_activity_preferences_schedules_export_and_timeline(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)
    activity.log_event("0123456789abcdef0123456789abcdef", "kindle", "Book sent to Kindle", "Dune", "ok")

    prefs = client.post("/api/v1/activity/recommendation-preferences", json={
        "mode": "genre_mood",
        "genre_mood": "sci-fi",
        "hide_seen": False,
    })
    assert prefs.status_code == 200, prefs.text
    assert prefs.json()["mode"] == "genre_mood"
    assert prefs.json()["genre_mood"] == "sci-fi"
    assert prefs.json()["hide_seen"] is False

    schedules = client.post("/api/v1/activity/schedules", json={
        "storage_scan_hours": 12,
        "duplicate_scan_hours": 18,
    })
    assert schedules.status_code == 200, schedules.text
    assert schedules.json()["storage_scan_hours"] == 12

    timeline = client.get("/api/v1/activity/timeline")
    assert timeline.status_code == 200
    assert any(event["title"] == "Book sent to Kindle" for event in timeline.json()["events"])

    export = client.get("/api/v1/activity/export")
    assert export.status_code == 200
    body = export.json()
    assert body["recommendation_preferences"]["mode"] == "genre_mood"
    assert "jwt_secret" not in str(body).lower()
    assert "automation_schedules" in body


def test_activity_dashboard_setup_and_maintenance(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)

    async def fake_resume_items(user_id, limit=6):
        assert user_id == "0123456789abcdef0123456789abcdef"
        return [{"id": "movie-1", "title": "A real resume", "progress_pct": 42}]

    storage_alert = {
        "id": "storage-low", "title": "NAS storage is getting full",
        "message": "5 GB free", "severity": "bad", "target": "storage",
    }

    async def fake_alerts():
        return [storage_alert]

    monkeypatch.setattr(activity_router.jellyfin, "resume_items", fake_resume_items)
    monkeypatch.setattr(activity_router, "_alerts", fake_alerts)

    dashboard = client.get("/api/v1/activity/dashboard")
    assert dashboard.status_code == 200, dashboard.text
    checklist = dashboard.json()["setup_checklist"]
    assert any(item["id"] == "nas" and item["done"] for item in checklist)
    assert all({"id", "title", "done", "target"} <= set(item) for item in checklist)
    body = dashboard.json()
    assert body["continue_watching"][0]["title"] == "A real resume"
    assert body["continue_listening"] == []
    assert "lists" in body and "recommendation_shortcuts" in body
    assert "notification_preferences" in body
    assert "home_preferences" in body and "services" in body["home_preferences"]

    summary = client.get("/api/v1/activity/summary")
    assert summary.status_code == 200, summary.text
    assert summary.json() == {"alerts": 1, "alert_items": [storage_alert], "needs_review": 0,
                              "ready_to_move": 0, "music_attention": 0}

    home_prefs = client.post("/api/v1/activity/home-preferences", json={"services": False, "requests": True})
    assert home_prefs.status_code == 200, home_prefs.text
    assert home_prefs.json()["services"] is False
    assert client.get("/api/v1/activity/home-preferences").json()["services"] is False

    maintenance = client.post("/api/v1/activity/maintenance/run", json={"action": "recommendations_refresh"})
    assert maintenance.status_code == 200, maintenance.text
    assert maintenance.json()["ok"] is True

    notifications = client.post("/api/v1/activity/notification-preferences", json={"nas_warnings": False})
    assert notifications.status_code == 200, notifications.text
    assert notifications.json()["nas_warnings"] is False
    assert notifications.json()["browser_notifications"] is False


def test_jellyfin_resume_items_are_user_scoped_and_truly_in_progress(monkeypatch):
    requested = {}

    async def fake_get(path, **params):
        requested.update({"path": path, **params})
        return {"Items": [
            {
                "Id": "episode-1", "SeriesId": "series-1", "Type": "Episode",
                "SeriesName": "Only Mine", "Name": "The Return",
                "ParentIndexNumber": 2, "IndexNumber": 3,
                "RunTimeTicks": 1000,
                "UserData": {"PlaybackPositionTicks": 420, "Played": False},
            },
            {
                "Id": "unstarted", "Type": "Movie", "Name": "Never Watched",
                "RunTimeTicks": 1000,
                "UserData": {"PlaybackPositionTicks": 0, "Played": False},
            },
            {
                "Id": "finished", "Type": "Movie", "Name": "Already Done",
                "RunTimeTicks": 1000,
                "UserData": {"PlaybackPositionTicks": 980, "Played": True},
            },
            {
                "Id": "episode-older", "SeriesId": "series-1", "Type": "Episode",
                "SeriesName": "Only Mine", "Name": "Older Episode",
                "RunTimeTicks": 1000, "UserData": {"PlaybackPositionTicks": 300},
            },
            {
                "Id": "nearly-finished", "Type": "Movie", "Name": "Near the End",
                "RunTimeTicks": 1000, "UserData": {"PlaybackPositionTicks": 980},
            },
        ]}

    monkeypatch.setattr(jellyfin, "_get", fake_get)
    rows = asyncio.run(jellyfin.resume_items("user-123", 6))
    assert requested["path"] == "/Users/user-123/Items/Resume"
    assert [row["id"] for row in rows] == ["episode-1", "nearly-finished"]
    assert rows[0]["title"] == "Only Mine"
    assert rows[0]["subtitle"] == "S02 E03 · The Return"
    assert rows[0]["progress_pct"] == 42.0


def test_activity_attention_dismissal_is_per_user(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)

    async def fake_alerts():
        return [{"id": "storage-low", "severity": "bad", "title": "Storage low", "message": "1 GB free", "target": "storage"}]

    monkeypatch.setattr(activity_router, "_alerts", fake_alerts)
    before = client.get("/api/v1/activity/alerts")
    assert before.status_code == 200
    assert len(before.json()["alerts"]) == 1

    dismissed = client.post("/api/v1/activity/attention/dismiss", json={"id": "alert:storage-low"})
    assert dismissed.status_code == 200, dismissed.text
    assert dismissed.json()["ok"] is True

    after = client.get("/api/v1/activity/alerts")
    assert after.status_code == 200
    assert after.json()["alerts"] == []


def test_activity_requests_restore_and_assistants(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)

    created = client.post("/api/v1/activity/requests", json={
        "kind": "books",
        "title": "The Left Hand of Darkness",
        "artist": "Ursula K. Le Guin",
    })
    assert created.status_code == 200, created.text
    req_id = created.json()["id"]
    assert created.json()["statusLabel"] == "Requested"
    assert created.json()["stage"] == "open"
    assert created.json()["history"]

    requests = client.get("/api/v1/activity/requests?include_done=false")
    assert requests.status_code == 200
    assert any(row["id"] == req_id for row in requests.json()["items"])

    updated = client.post(f"/api/v1/activity/requests/{req_id}/status", json={
        "status": "approved",
        "notes": "Use a clean ebook source",
        "sourceUrl": "https://example.test/book",
    })
    assert updated.status_code == 200, updated.text
    assert updated.json()["status"] == "approved"
    assert updated.json()["notes"] == "Use a clean ebook source"
    assert updated.json()["sourceUrl"] == "https://example.test/book"

    actioned = client.post(f"/api/v1/activity/requests/{req_id}/action", json={"action": "search"})
    assert actioned.status_code == 200, actioned.text
    assert actioned.json()["status"] == "searching"
    assert actioned.json()["stage"] == "in_progress"

    summary = client.get("/api/v1/activity/requests/summary")
    assert summary.status_code == 200, summary.text
    assert summary.json()["counts"]["open"] == 1

    restore_payload = {
        "recommendation_preferences": {"mode": "rediscover", "hide_seen": True},
        "lists": {"books": [{"name": "Restored", "items": [{"title": "Dune", "author": "Frank Herbert"}]}]},
    }
    preview = client.post("/api/v1/activity/restore/preview", json=restore_payload)
    assert preview.status_code == 200, preview.text
    assert preview.json()["can_apply"] is True

    applied = client.post("/api/v1/activity/restore/apply", json=restore_payload)
    assert applied.status_code == 200, applied.text
    assert "recommendation_preferences" in applied.json()["applied"]

    notifications = client.get("/api/v1/activity/notifications")
    assert notifications.status_code == 200
    assert "items" in notifications.json()

    cleanup = client.get("/api/v1/activity/cleanup-suggestions")
    assert cleanup.status_code == 200
    assert cleanup.json()["items"]

    stuck = client.get("/api/v1/activity/stuck")
    assert stuck.status_code == 200
    assert "items" in stuck.json()


def test_activity_requests_sync_from_torrent_queue(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)
    owner = "0123456789abcdef0123456789abcdef"

    created = client.post("/api/v1/activity/requests", json={
        "kind": "books",
        "title": "The Left Hand of Darkness",
        "artist": "Ursula K. Le Guin",
    })
    assert created.status_code == 200, created.text

    staging = _settings(tmp_path).staging_base_dir / "book"
    entry = {
        "id": "book-qid",
        "title": "The Left Hand of Darkness",
        "original_title": "The Left Hand of Darkness",
        "magnet": "magnet:?xt=urn:btih:left-hand",
        "info_hash": "left-hand",
        "category": "books",
        "staging_dir": str(staging),
        "canonical_staging_dir": str(staging),
        "download_dir": str(staging),
        "transmission_id": 22,
        "status": "queued",
        "progress": 0.0,
        "requested_by": owner,
        "requested_by_users": [owner],
        "created_at": 1,
        "updated_at": 1,
    }
    torrent_queue._migrate_entry(entry)
    torrent_queue._queue = {"book-qid": entry}
    torrent_queue._order = ["book-qid"]
    torrent_queue._btih_index = {"left-hand": "book-qid"}

    queued = client.get("/api/v1/activity/requests?include_done=false")
    assert queued.status_code == 200, queued.text
    synced = next(row for row in queued.json()["items"] if row["id"] == created.json()["id"])
    assert synced["status"] == "queued"
    assert synced["queueKind"] == "torrent"
    assert synced["queueItemId"] == "book-qid"

    entry["status"] = "ready"
    entry["progress"] = 100.0
    entry["payload_files"] = ["book.epub"]
    ready = client.get("/api/v1/activity/requests?include_done=false").json()["items"][0]
    assert ready["status"] == "ready"

    entry["status"] = "moved"
    entry["final_destination_path"] = str(_settings(tmp_path).final_books_dir / "book.epub")
    done = client.get("/api/v1/activity/requests").json()["items"][0]
    assert done["status"] == "done"
    assert done["finalPath"].endswith("book.epub")
    assert any(event["actor"] == "queue" and event["status"] == "done" for event in done["history"])


def test_activity_stuck_uses_torrent_health_diagnostics(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    staging = _settings(tmp_path).staging_base_dir / "stuck"
    entry = {
        "id": "stuck",
        "title": "Shared Stuck Torrent",
        "original_title": "Shared Stuck Torrent",
        "magnet": "magnet:?xt=urn:btih:stuckhash",
        "info_hash": "stuckhash",
        "category": "tv",
        "staging_dir": str(staging),
        "canonical_staging_dir": str(staging),
        "download_dir": str(staging),
        "transmission_id": 7,
        "status": "staging_missing",
        "progress": 100.0,
        "requested_by_users": ["connor", "von"],
        "diagnostic": "Files unavailable after retry window.",
        "created_at": 1,
        "updated_at": 2,
    }
    torrent_queue._migrate_entry(entry)
    torrent_queue._queue[entry["id"]] = entry
    torrent_queue._order.append(entry["id"])
    torrent_queue._btih_index[entry["info_hash"]] = entry["id"]

    res = TestClient(app).get("/api/v1/activity/stuck")
    assert res.status_code == 200, res.text
    item = res.json()["items"][0]
    assert item["stage"] == "Completed but files are missing"
    assert item["reason"] == "Files unavailable after retry window."
    assert item["visibility"] == "Shared by connor, von"
    assert item["primary_action"] == "Recheck"
    assert item["suggested_action"] == "recheck"
    assert item["severity"] == "bad"
    assert any(row["label"] == "Suggested fix" and row["value"] == "Recheck" for row in item["facts"])


def test_activity_service_cards_and_audit(monkeypatch, tmp_path):
    app = _app(monkeypatch, tmp_path)
    client = TestClient(app)

    async def fake_services_health(_=None):
        from fastapi.responses import JSONResponse
        return JSONResponse({
            "ok": True,
            "services": {
                "transmission": {"ok": True, "status": 409},
                "jellyfin": {"ok": False, "status": None, "error": "not configured"},
                "navidrome": {"ok": True, "status": 200},
                "audiobookshelf": {"ok": True, "status": 200},
                "immich": {"ok": False, "status": None, "error": "not configured"},
            },
        })

    from app.routers import services as services_router

    monkeypatch.setattr(services_router, "services_health", fake_services_health)
    activity.log_event("system", "maintenance", "Storage cache refreshed", "manual", "ok")

    cards = client.get("/api/v1/activity/service-cards")
    assert cards.status_code == 200, cards.text
    assert any(card["id"] == "jellyfin" and card["ok"] is False for card in cards.json()["items"])

    audit = client.get("/api/v1/activity/audit")
    assert audit.status_code == 200, audit.text
    assert any(row["title"] == "Storage cache refreshed" for row in audit.json()["items"])


def test_frontend_activity_contract():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    api = (root / "frontend/js/api.js").read_text()
    app_js = (root / "frontend/js/app.js").read_text()
    activity_js = (root / "frontend/js/views/activity.js").read_text()
    services_js = (root / "frontend/js/views/services.js").read_text()
    css = (root / "frontend/css/app.css").read_text()
    sw = (root / "frontend/sw.js").read_text()

    assert "activeTab: pimediaInitialTab()" in app_js
    assert "localStorage.getItem('hl_active_tab')" in app_js
    assert 'x-init="$store.app.start()"' in html
    assert "Promise.resolve(view.lazyInit())" in app_js
    for view_name in (
        "activity.js", "torrents.js", "music-cinema.js",
        "queue.js", "files.js", "services.js", "manga-cinema.js",
        "manga.js", "books.js", "offline-page.js",
    ):
        view_js = (root / "frontend/js/views" / view_name).read_text()
        assert "lazyInit()" in view_js
        assert "async init()" not in view_js
    # The server summary is the only source of the Home badge count.
    assert "attentionCount" in app_js and "_refreshAttentionFromQueues" not in app_js
    assert 'id="loginUsername" name="username"' in html
    assert 'id="loginPassword" name="password"' in html
    assert 'autocomplete="current-password"' in html
    assert 'x-data="PiMediaPanel(activityView())"' in html
    assert "homeMobileV2QueueFlow" in html and "Active downloads" in html and "Recent activity" in html
    assert "Admin Controls" in html and "Recommendation Tuning" in html and "Backup / Export" in html
    assert "Schedules" in html and "Notifications" in html and "PWA notifications" in services_js
    assert "mediaDetailSheet" in html
    assert "activityMaintenanceRun" in api and "notificationPreferencesSave" in api
    assert "activityDismissAttention" in api
    assert "activityRequestCreate" in api and "settingsRestorePreview" in api
    assert "activityCleanupSuggestions" in api and "activityStuckItems" in api
    assert "activityDashboard" in api and "activitySummary" in api and "activityNeedsReview" in api
    assert "activityRequestSummary" in api
    assert "activityHomePreferencesSave" in api and "activityServiceCards" in api and "activityAudit" in api
    assert "activityRequestAction" in api
    assert "recommendationPreferencesSave" in api and "settingsExport" in api
    assert "open-review" in activity_js and "dismissAttention(item)" in activity_js
    assert "quickAction(action)" in activity_js and "attentionItems()" in activity_js
    assert "Requests" in html and "Service Health" in html
    assert "activeQueueItems" in html and "homeDesktopV2Timeline" in html
    assert "Service Health" in html and "Audit Log" in html
    assert "Mark Queued" in activity_js
    assert "Stuck Resolver" in html and "Restore" in html
    assert "Scan Navidrome" in (root / "frontend/js/palette.js").read_text()
    assert ".adminControlGrid" in css
    assert ".requestMediaForm" in css and ".restorePanel" in css and ".homeMobileV2Pulse" in css and ".activityAuditList" in css
    assert "window.PiMediaLists" in app_js
    assert "showBrowserNotification" in app_js and "SKIP_WAITING" in app_js
    assert "sidebar-collapsed" in html and "toggleSidebar" in app_js
    assert ".mediaDetailSheet" in css
    assert "item.visibility" in html
    assert "health_detail" in activity_js
    assert "realtimeStatus" in html and "EventSource" in app_js
    assert "queue.changed" in app_js and "activity.changed" in app_js and "files.changed" in app_js
    assert "pimedia:files-changed" in app_js and "handleFilesChanged" in (root / "frontend/js/views/files.js").read_text()
    queue_js = (root / "frontend/js/views/queue.js").read_text()
    assert "unifiedQueuePanel" in html and "Download Center" in html and "Stuck Resolver" in html and "unifiedItems" in queue_js
    assert "toggleUqSection" in queue_js and "hl_uq_collapsed" in queue_js
    assert "pimedia-shell-v" in sw


def test_download_activity_warns_only_when_review_is_needed(monkeypatch):
    from app.routers import torrents as torrents_router

    monkeypatch.setattr(torrent_queue, "all_items", lambda _state: [
        {"id": "auto", "status": "ready", "queue_group": "ready", "status_message": "Ready for review"},
        {"id": "manual", "status": "ready", "queue_group": "ready", "status_message": "Ready for review"},
        {"id": "missing", "status": "staging_missing", "queue_group": "ready"},
        {"id": "cancelled", "status": "cancelled", "queue_group": "failed"},
    ])
    monkeypatch.setattr(activity_router, "_queue_music_items", lambda: [])
    monkeypatch.setattr(torrents_router, "awaiting_auto_move", lambda qid: qid == "auto")
    monkeypatch.setattr(torrents_router, "auto_move_review_reason", lambda qid: "Library match needs confirmation")
    events = {row["id"]: row for row in activity_router._timeline_from_queues()}
    assert events["torrent-auto"]["severity"] == "info"
    assert "checking" in events["torrent-auto"]["message"]
    assert events["torrent-manual"]["severity"] == "warn"
    assert events["torrent-manual"]["message"] == "Library match needs confirmation"
    assert events["torrent-missing"]["severity"] == "warn"
    assert events["torrent-cancelled"]["severity"] == "info"


def test_needs_review_badge_counts_each_item_once(monkeypatch, tmp_path):
    from app.routers import torrents as torrents_router

    monkeypatch.setattr(activity_router, "get_settings", lambda: _settings(tmp_path))
    monkeypatch.setattr(activity, "get_settings", lambda: _settings(tmp_path), raising=False)
    ready = [{"id": "a", "title": "Unsure"}, {"id": "b", "title": "Auto"}]
    monkeypatch.setattr(torrent_queue, "all_items", lambda state="all": ready if state == "ready" else [])
    monkeypatch.setattr(activity_router, "_queue_music_items", lambda: [{"request_id": "m1", "status": "FAILED", "title": "Song"}])
    monkeypatch.setattr(torrents_router, "awaiting_auto_move", lambda qid: qid == "b")
    monkeypatch.setattr(activity, "attention_is_dismissed", lambda owner, item_id: False)
    monkeypatch.setattr(activity, "notification_preferences", lambda owner: {"failed_imports": True})

    ids = [item["id"] for item in activity_router._needs_review_items("alice")]
    assert ids.count("torrent:a") == 1 and "torrent:b" not in ids and "music:m1" in ids
    # The summary alerts no longer repeat the same torrents and music jobs.
    alert_ids = {alert["id"] for alert in activity_router._build_alerts_sync()}
    assert not alert_ids & {"torrent-review", "music-failed"}

    monkeypatch.setattr(activity, "notification_preferences", lambda owner: {"failed_imports": False})
    assert [item["id"] for item in activity_router._needs_review_items("alice")] == ["torrent:a"]


def test_personal_music_attention_excludes_other_users_and_archived(monkeypatch):
    from app.services.music import personal_library
    monkeypatch.setattr(personal_library, "enabled", lambda: True)
    monkeypatch.setattr(torrent_queue, "all_items", lambda state="all": [])
    monkeypatch.setattr(activity_router, "_queue_music_items", lambda: [
        {"request_id": "jenn", "status": "FAILED", "nav_user": "jennc"},
        {"request_id": "connor", "status": "FAILED", "nav_user": "connor"},
        {"request_id": "archived", "status": "FAILED", "nav_user": "jennc", "archived": True},
    ])
    monkeypatch.setattr(activity, "attention_is_dismissed", lambda owner, item_id: False)
    monkeypatch.setattr(activity, "notification_preferences", lambda owner: {"failed_imports": True})
    assert [item["id"] for item in activity_router._needs_review_items("jenn-id", "jennc")] == ["music:jenn"]
