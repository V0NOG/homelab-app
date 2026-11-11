"""Music requests on the Downloads page: pause/resume, cancel while
downloading, retry failed requests, live progress, and the fields the rows
show (artist, album art lookup, YouTube id)."""
import asyncio
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers import music as music_router
from app.services.music import dedup
from app.services.music import queue as mq
from app.services.music import worker as music_worker
from app.services.music import ytdlp

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def client(tmp_path, monkeypatch):
    settings = SimpleNamespace(musicreq_base_dir=tmp_path / "musicreq")
    monkeypatch.setattr(dedup, "get_settings", lambda: settings)
    monkeypatch.setattr(mq, "get_settings", lambda: settings)
    mq.ensure_dirs()
    app = FastAPI()
    app.include_router(music_router.router, prefix="/api/v1/music")
    monkeypatch.setattr(music_router, "require_auth", lambda _request: {"sub": "tester"})
    return TestClient(app)


def _queue_request(rid: str, folder: str = "inbox", status: str = "QUEUED", **extra) -> Path:
    fp = mq._dirs()[folder] / f"{rid}.txt"
    fp.write_text("https://www.youtube.com/watch?v=abcdefghijk\nTITLE=Portishead - Roads\n", encoding="utf-8")
    mq.write_status(rid, {"request_id": rid, "status": status, "title": "Portishead - Roads", **extra})
    return fp


def test_waiting_request_pauses_resumes_and_shows_in_queue(client):
    _queue_request("req_a")

    assert client.post("/api/v1/music/queue/pause", json={"request_id": "req_a"}).json()["action"] == "paused"
    assert (mq._dirs()["paused"] / "req_a.txt").exists()
    assert not (mq._dirs()["inbox"] / "req_a.txt").exists()
    queued = client.get("/api/v1/music/queue").json()["queued"]
    assert [(i["request_id"], i["status"]) for i in queued] == [("req_a", "PAUSED")]

    assert client.post("/api/v1/music/queue/resume", json={"request_id": "req_a"}).json()["action"] == "resumed"
    assert (mq._dirs()["inbox"] / "req_a.txt").exists()
    assert mq.read_status("req_a")["status"] == "QUEUED"


def test_paused_request_can_be_cancelled(client):
    _queue_request("req_b", folder="paused", status="PAUSED")
    assert client.post("/api/v1/music/queue/cancel", json={"request_id": "req_b"}).json()["action"] == "cancelled"
    assert (mq._dirs()["failed"] / "req_b.txt").exists()
    assert mq.read_status("req_b")["message"] == "Cancelled by user."


def test_running_request_is_stopped_through_the_worker(client, monkeypatch):
    _queue_request("req_c", status="PROCESSING")
    (mq._dirs()["base"] / "current.json").write_text(json.dumps({"request_id": "req_c"}), encoding="utf-8")
    calls = []
    monkeypatch.setattr(music_worker, "stop_current", lambda rid, action: calls.append((rid, action)) or True)

    assert client.post("/api/v1/music/queue/cancel", json={"request_id": "req_c"}).status_code == 200
    assert client.post("/api/v1/music/queue/pause", json={"request_id": "req_c"}).status_code == 200
    assert calls == [("req_c", "cancel"), ("req_c", "pause")]


def test_failed_request_can_be_retried(client):
    _queue_request("req_d", folder="failed", status="FAILED", archived_at=123.0)
    assert client.post("/api/v1/music/retry", json={"request_id": "req_d"}).status_code == 200
    assert (mq._dirs()["inbox"] / "req_d.txt").exists()
    st = mq.read_status("req_d")
    assert st["status"] == "QUEUED" and "archived_at" not in st


def test_queue_items_carry_artist_and_youtube_id(client):
    _queue_request("req_e", requestIdentity={"clean_artist": "Portishead", "clean_title": "Roads"})
    item = client.get("/api/v1/music/queue").json()["queued"][0]
    assert item["artist"] == "Portishead"
    assert item["track"] == "Roads"
    assert item["youtube_id"] == "abcdefghijk"


def test_worker_pause_moves_running_request_to_paused(tmp_path, monkeypatch):
    settings = SimpleNamespace(musicreq_base_dir=tmp_path / "musicreq")
    monkeypatch.setattr(mq, "get_settings", lambda: settings)
    mq.ensure_dirs()
    inbox_file = _queue_request("req_f")

    async def slow_url_request(request_id, _inbox_file):
        await asyncio.sleep(30)
        return True

    monkeypatch.setattr(music_worker, "_process_url_request", slow_url_request)

    async def run():
        task = asyncio.create_task(music_worker._process_request("req_f", inbox_file))
        music_worker._CURRENT["req_f"] = task
        await asyncio.sleep(0.05)
        assert music_worker.stop_current("req_f", "pause")
        await task  # finishes normally: the stop was ours
        music_worker._CURRENT.pop("req_f", None)

    asyncio.run(run())
    assert (mq._dirs()["paused"] / "req_f.txt").exists()
    assert mq.read_status("req_f")["status"] == "PAUSED"


def test_ytdlp_reports_progress_and_can_be_stopped(tmp_path, monkeypatch):
    fake = tmp_path / "fake-ytdlp.py"
    fake.write_text(
        "import sys, time\n"
        "for p in (10, 55, 100):\n"
        "    print(f'[download]  {p}.0% of 3.85MiB', flush=True)\n"
        "    time.sleep(0.05)\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(ytdlp, "_ytdlp", lambda: sys.executable)
    seen = []
    orig = ytdlp._run_with_progress
    monkeypatch.setattr(ytdlp, "_run_with_progress",
                        lambda cmd, key, cb, timeout: orig([sys.executable, str(fake)], key, cb, timeout))
    ok, err = ytdlp._download_sync("https://www.youtube.com/watch?v=abcdefghijk", tmp_path / "out",
                                   key="k1", on_progress=seen.append)
    assert ok, err
    assert seen[-1] == 100.0 and seen[0] == 10.0

    sleeper = tmp_path / "sleep.py"
    sleeper.write_text("import time\nprint('[download]   1.0%', flush=True)\ntime.sleep(30)\n", encoding="utf-8")
    monkeypatch.setattr(ytdlp, "_run_with_progress",
                        lambda cmd, key, cb, timeout: orig([sys.executable, str(sleeper)], key, cb, timeout))

    import threading
    threading.Timer(0.5, lambda: ytdlp.stop_download("k2")).start()
    ok, err = ytdlp._download_sync("https://www.youtube.com/watch?v=abcdefghijk", tmp_path / "out2", key="k2")
    assert not ok and err == "Stopped"


def test_downloads_page_wires_music_controls():
    queue_js = (ROOT / "frontend/js/views/queue.js").read_text()
    pm3 = (ROOT / "frontend/js/phone/pm3.js").read_text()
    html = (ROOT / "frontend/index.html").read_text()
    api = (ROOT / "frontend/js/api.js").read_text()
    assert "toggleMusicPause(row)" in queue_js and "item.track || item.title" in queue_js
    assert "isBusy(lkPauseKey(row))" in html
    assert "musicPause:" in api and "musicResume:" in api
    # Phone Downloads mixes music into the same sections; retry really retries.
    assert "mNeeds.map(mreqRow)" in pm3 and "mActive.map(mreqRow)" in pm3
    assert "case 'mretry': API.musicRetry(" in pm3
    assert "{ h: 'Music requests' }" not in pm3
