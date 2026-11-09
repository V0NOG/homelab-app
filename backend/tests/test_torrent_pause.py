import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.deps import require_auth
from app.routers import torrents
from app.services.torrent import queue as tq

from test_torrent_queue import _entry, isolated_queue  # noqa: F401  (fixture)


def _fake_tx(monkeypatch):
    calls = []
    monkeypatch.setattr(tq.transmission, "stop", lambda tid: asyncio.sleep(0, calls.append(("stop", tid))))
    monkeypatch.setattr(tq.transmission, "start", lambda tid: asyncio.sleep(0, calls.append(("start", tid))))
    monkeypatch.setattr(tq.transmission, "reannounce", lambda tid: asyncio.sleep(0, calls.append(("reannounce", tid))))
    return calls


def test_pause_stops_torrent_and_marks_it_paused(isolated_queue, monkeypatch):
    calls = _fake_tx(monkeypatch)
    _entry("dl", isolated_queue.staging_base_dir / "dl", status="downloading", progress=42.0)

    item = asyncio.run(tq.pause("dl"))

    assert calls == [("stop", 15)]
    assert item["status"] == "paused"
    assert item["ui_state"] == "paused"
    assert item["ui_state_label"] == "Paused"
    assert item["queue_group"] == "active"
    assert item["primary_action"] == "resume"
    assert item["suggested_action"] == "resume"
    assert item["progress"] == 42.0


def test_poller_does_not_restart_a_user_paused_torrent(isolated_queue, monkeypatch):
    calls = _fake_tx(monkeypatch)
    _entry("dl", isolated_queue.staging_base_dir / "dl", status="downloading", progress=42.0)
    asyncio.run(tq.pause("dl"))
    calls.clear()
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "found": True, "id": tid, "percent_done": 42.0, "state": "stopped",
        "size_bytes": 100, "downloaded_bytes": 42,
    }))

    asyncio.run(tq.poll_once())
    asyncio.run(tq.reconcile_once())
    asyncio.run(tq._auto_resume_after_add("dl", delay=0))

    assert calls == []
    assert tq.get_item("dl")["status"] == "paused"


def test_resume_keeps_progress_and_clears_pause(isolated_queue, monkeypatch):
    calls = _fake_tx(monkeypatch)
    _entry("dl", isolated_queue.staging_base_dir / "dl", status="downloading", progress=42.0)
    asyncio.run(tq.pause("dl"))

    assert asyncio.run(tq.resume("dl")) is True

    item = tq.get_public_item("dl")
    assert ("start", 15) in calls
    assert item["status"] == "downloading"
    assert item["progress"] == 42.0
    assert not item["user_paused"]
    assert item["ui_state"] == "active"


def test_pause_rejects_finished_downloads(isolated_queue, monkeypatch):
    _fake_tx(monkeypatch)
    _entry("done", isolated_queue.staging_base_dir / "done", status="ready", progress=100.0)
    with pytest.raises(ValueError):
        asyncio.run(tq.pause("done"))


def test_pause_and_resume_routes(isolated_queue, monkeypatch):
    calls = _fake_tx(monkeypatch)
    monkeypatch.setattr(torrents.activity_router, "invalidate_alerts_cache", lambda: None)
    app = FastAPI()
    app.include_router(torrents.router, prefix="/api/v1/torrents")
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}
    _entry("dl", isolated_queue.staging_base_dir / "dl", status="downloading", progress=10.0)
    client = TestClient(app)

    r = client.post("/api/v1/torrents/queue/dl/pause")
    assert r.status_code == 200 and r.json()["item"]["ui_state"] == "paused"
    r = client.post("/api/v1/torrents/queue/dl/resume")
    assert r.status_code == 200 and r.json()["resumed"] is True
    assert r.json()["item"]["status"] == "downloading"
    assert client.post("/api/v1/torrents/queue/missing/pause").status_code == 404
    assert calls[0] == ("stop", 15)
