import asyncio
import shutil
import time
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

def repo_root() -> Path:
    """Find the project root in both local and deployed layouts."""
    current = Path(__file__).resolve()

    for parent in current.parents:
        # Local layout: homelab/backend/app + homelab/frontend
        if (parent / "backend" / "app").is_dir() and (parent / "frontend").is_dir():
            return parent

        # PiMedia layout: homelab-app/app + homelab-app/frontend
        if (parent / "app").is_dir() and (parent / "frontend").is_dir():
            return parent

    raise RuntimeError(f"Could not locate project root from {current}")



from app.services.torrent import queue as tq
from app.auth.deps import require_auth
from app.routers import torrents


def _settings(tmp_path: Path) -> SimpleNamespace:
    staging = tmp_path / "staging"
    staging.mkdir()
    return SimpleNamespace(
        staging_base_dir=staging,
        final_movies_dir=tmp_path / "Movies",
        final_tv_dir=tmp_path / "TV",
        final_music_dir=tmp_path / "Music",
        final_audiobooks_dir=tmp_path / "Audiobooks",
        final_books_dir=tmp_path / "Books",
        youtube_base_dir=tmp_path / "YouTube",
        audiobookshelf_url="http://abs.example",
        audiobookshelf_api_token="token",
        audiobookshelf_library_id="lib1",
        audiobookshelf_scan_timeout_seconds=1.0,
        min_free_gb=0,
    )


@pytest.fixture(autouse=True)
def isolated_queue(tmp_path, monkeypatch):
    settings = _settings(tmp_path)
    monkeypatch.setattr(tq, "get_settings", lambda: settings)
    tq._queue = {}
    tq._order = []
    tq._history = {}
    tq._history_order = []
    tq._btih_index = {}
    settings.app_user_data_dir = settings.staging_base_dir.parent / "userdata"
    yield settings
    tq._queue = {}
    tq._order = []
    tq._history = {}
    tq._history_order = []
    tq._btih_index = {}


def _entry(qid: str, staging: Path, **overrides):
    entry = {
        "id": qid,
        "title": overrides.pop("title", "Display Title"),
        "original_title": overrides.pop("original_title", "Display Title"),
        "magnet": "magnet:?xt=urn:btih:abc",
        "info_hash": overrides.pop("info_hash", "abc"),
        "category": overrides.pop("category", "tv"),
        "staging_dir": str(staging),
        "canonical_staging_dir": str(staging),
        "download_dir": str(staging),
        "transmission_id": overrides.pop("transmission_id", 15),
        "status": overrides.pop("status", "downloading"),
        "progress": overrides.pop("progress", 100.0),
        "created_at": 1,
        "updated_at": 1,
    }
    entry.update(overrides)
    tq._migrate_entry(entry)
    tq._queue[qid] = entry
    tq._order.append(qid)
    tq._btih_index[entry["info_hash"]] = qid
    return entry


def _payload(path: Path, name: str = "episode.mkv") -> Path:
    path.mkdir(parents=True, exist_ok=True)
    fp = path / name
    fp.write_bytes(b"media")
    return fp


def test_anime_release_names_are_normalised_for_jellyfin():
    rel = "[SubsPlease] My Anime - 01 (1080p) [ABC123].mkv"
    subtitle = "[SubsPlease] My Anime - 01 (1080p) [ABC123].ass"

    assert torrents._media_episode_from_rel(rel, 1) == (1, 1)
    assert torrents._canonical_tv_filename(rel, 1, show_name="My Anime") == "My Anime S01E01.mkv"
    assert torrents._canonical_tv_filename(subtitle, 1, show_name="My Anime") == "My Anime S01E01.ass"


@pytest.mark.parametrize(
    ("rel", "expected"),
    [
        ("Season 2/Show S02E07.mkv", (2, 7)),
        ("Season 1/[Judas] KokoOre - S01E05v2.mkv", (1, 5)),
        ("[Judas] Rakudai - S02E011v3.en.ass", (2, 11)),
        ("Show S01E014v2extra.mkv", (None, None)),
        ("Show 2x08 WEB-DL.mkv", (2, 8)),
        ("Season 3/Show Episode 12.mkv", (3, 12)),
        ("Show - 09v2 [720p].mkv", (1, 9)),
    ],
)
def test_media_episode_parser_accepts_common_series_release_formats(rel, expected):
    assert torrents._media_episode_from_rel(rel, 1) == expected


def test_engine_outage_failures_retry_automatically_without_changing_source(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "engine-retry"
    entry = _entry(
        "engine-retry",
        root,
        status="failed",
        progress=0.0,
        transmission_id=None,
        error="Transmission: Unable to send request to 'http://localhost:9091/transmission/rpc/': Could not connect to server",
    )
    original_magnet = entry["magnet"]
    retried = []

    async def fake_retry(qid):
        retried.append(qid)
        tq._queue[qid]["status"] = "queued"
        return tq._queue[qid]

    monkeypatch.setattr(tq.transmission, "is_available", lambda: asyncio.sleep(0, True))
    monkeypatch.setattr(tq, "retry_existing", fake_retry)

    assert asyncio.run(tq.retry_engine_failures()) == 1
    assert retried == ["engine-retry"]
    assert tq.get_item("engine-retry")["magnet"] == original_magnet
    assert "restored" in tq.get_item("engine-retry")["status_message"].lower()


def test_source_failure_is_not_treated_as_download_engine_outage(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "source-failure"
    _entry("source-failure", root, status="failed", progress=0.0, transmission_id=None, error="No peers supplied metadata")
    monkeypatch.setattr(tq.transmission, "is_available", lambda: asyncio.sleep(0, True))

    assert asyncio.run(tq.retry_engine_failures()) == 0
    assert tq.get_item("source-failure")["status"] == "failed"


def test_only_engine_recovered_ready_books_are_dispatched_automatically(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "recovered-book"
    _entry(
        "recovered-book",
        root,
        status="ready",
        category="ebooks",
        engine_recovered_at=int(time.time()),
        book_auto_import=False,
    )
    _entry("ordinary-review", isolated_queue.staging_base_dir / "ordinary", status="ready", category="ebooks", book_auto_import=False)
    dispatched = []

    async def fake_dispatch(qid):
        dispatched.append(qid)

    monkeypatch.setattr(tq, "_auto_book_dispatch", fake_dispatch)

    async def run():
        count = await tq.dispatch_recovered_books()
        await asyncio.sleep(0)
        return count

    assert asyncio.run(run()) == 1
    assert dispatched == ["recovered-book"]
    assert tq.get_item("recovered-book")["book_auto_import"] is True
    assert tq.get_item("ordinary-review")["book_auto_import"] is False


def test_completed_torrent_with_nested_top_level_folder_becomes_ready(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "abc123_Supernatural (2005) Season 01 S01 (1080p BluRay x265 HEVC 10bit"
    _payload(root / "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]", "Supernatural.S01E01.mkv")
    _entry("abc123", root)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root),
        "name": "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]", "hash": "abc",
    }))
    result = asyncio.run(tq.reconcile_once())
    item = tq.get_item("abc123")
    assert result["recovered"] == 1
    assert item["status"] == "ready"
    assert item["payload_files"] == ["Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]/Supernatural.S01E01.mkv"]


@pytest.mark.parametrize("name", [
    "Show [Group] (2024) John's Cut  S01  1080p HEVC.mkv",
    "映画タイトル S01E01 2160p HDR.mkv",
    "Very Long Release Name With [Square] (Paren) Apostrophe's Unicode 雪 Multiple   Spaces x265 10bit.mkv",
])
def test_payload_detection_handles_release_name_characters(isolated_queue, name):
    root = isolated_queue.staging_base_dir / "qid_Title With Punctuation"
    fp = _payload(root / "Nested [Torrent] (Folder)", name)
    found = tq._find_payload_root({"id": "qid", "staging_dir": str(root), "canonical_staging_dir": str(root)})
    assert found is not None
    assert fp in found[1]


def test_display_title_can_differ_from_transmission_name(isolated_queue, monkeypatch):
    empty_display_dir = isolated_queue.staging_base_dir / "diff_Search Result Title"
    actual_dir = isolated_queue.staging_base_dir / "diff_Actual Transmission Folder"
    _payload(actual_dir / "Actual.Torrent.Name", "Actual.S01E01.mkv")
    _entry("diff", empty_display_dir, title="Search Result Title")
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "seeding", "download_dir": str(actual_dir),
        "name": "Actual.Torrent.Name", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    item = tq.get_item("diff")
    assert item["status"] == "ready"
    assert item["transmission_name"] == "Actual.Torrent.Name"
    assert item["staging_dir"] == str(actual_dir)


def test_completion_before_files_appear_recovers_later(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "race_Title"
    root.mkdir()
    _entry("race", root)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root),
        "name": "Race Torrent", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    assert tq.get_item("race")["status"] == "finalising"
    _payload(root / "Race Torrent", "Race.S01E01.mkv")
    asyncio.run(tq.reconcile_once())
    assert tq.get_item("race")["status"] == "ready"


def test_completed_torrent_enters_finalising_before_staging_missing(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "dig_Dig"
    root.mkdir()
    _entry("dig", root, category="audiobooks", progress=0.0)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(root),
        "name": "Dig - J.H. Markert",
        "hash": "abc",
        "eta": "0 seconds",
    }))

    asyncio.run(tq.poll_once())
    item = tq.get_item("dig")
    assert item["status"] == "finalising"
    assert item["progress"] == 100.0
    assert item["eta"] is None
    assert item["error"] is None
    assert item["diagnostic"] == ""
    assert "Checking for files" in item["status_message"]


def test_payload_appears_during_grace_period_becomes_ready_and_clears_diagnostic(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "recover_Dig"
    root.mkdir()
    _entry(
        "recover",
        root,
        category="audiobooks",
        status="finalising",
        ready_missing_count=2,
        error="old warning",
        diagnostic="old diagnostic",
    )
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(root),
        "name": "Dig - J.H. Markert",
        "hash": "abc",
    }))
    _payload(root, "Dig.m4b")

    asyncio.run(tq.poll_once())
    item = tq.get_item("recover")
    assert item["status"] == "ready"
    assert item["payload_files"] == ["Dig.m4b"]
    assert item["ready_missing_count"] == 0
    assert item["error"] is None
    assert item["diagnostic"] == ""


def test_single_file_dig_m4b_payload_works(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "digfile_Dig"
    _payload(root, "Dig.m4b")
    _entry("digfile", root, category="audiobooks")
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(root),
        "name": "Dig.m4b",
        "hash": "abc",
    }))

    asyncio.run(tq.poll_once())
    item = tq.get_item("digfile")
    assert item["status"] == "ready"
    assert item["payload_files"] == ["Dig.m4b"]


def test_idle_incomplete_torrent_waits_for_peers_without_resume(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "idle_Title"
    root.mkdir()
    _entry("idle", root, status="downloading", progress=12.0)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 12.0,
        "state": "idle",
        "download_dir": str(root),
        "name": "Idle Torrent",
        "hash": "abc",
    }))

    asyncio.run(tq.poll_once())
    item = tq.all_items("active")[0]
    assert item["status"] == "downloading"
    assert item["ui_state"] == "active"
    assert item["primary_action"] == "cancel"
    assert item["status_message"] == "Waiting for peers"


def test_active_torrent_health_includes_eta_speed_and_remaining(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "active_Title"
    root.mkdir()
    _entry("active", root, status="downloading", progress=0.0)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 25.0,
        "state": "downloading",
        "download_dir": str(root),
        "name": "Active Torrent",
        "hash": "abc",
        "rate_download_kib": 2048.0,
        "eta": "30m",
        "eta_seconds": 1800,
        "size_bytes": 8 * 1024**3,
        "downloaded_bytes": 2 * 1024**3,
        "remaining_bytes": 6 * 1024**3,
    }))

    asyncio.run(tq.poll_once())
    item = tq.all_items("all")[0]
    assert item["eta"] == "30m"
    assert item["eta_seconds"] == 1800
    assert item["size_bytes"] == 8 * 1024**3
    assert item["remaining_bytes"] == 6 * 1024**3
    assert "25%" in item["health_detail"]
    assert "2 MB/s" in item["health_detail"]
    assert "30m remaining" in item["health_detail"]
    assert "6 GB of 8 GB left" in item["health_detail"]


def test_recheck_verifying_torrent_recovers_from_staging_missing(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "verify_Title"
    root.mkdir()
    _entry("verify", root, status="staging_missing", progress=100.0, ready_missing_count=4)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 38.4,
        "state": "verifying (38%)",
        "download_dir": str(root),
        "name": "Verifying Torrent",
        "hash": "abc",
        "rate_download_kib": 0.0,
        "eta": None,
        "size_bytes": 10 * 1024**3,
        "downloaded_bytes": 4 * 1024**3,
        "remaining_bytes": 6 * 1024**3,
    }))

    asyncio.run(tq.poll_once())
    item = tq.all_items("all")[0]
    assert item["status"] == "downloading"
    assert item["ui_state"] == "active"
    assert item["progress"] == 38.4
    assert item["status_message"] == "Verifying local data"
    assert item["ready_missing_count"] == 0
    assert item["primary_action"] == "cancel"


def test_missing_transmission_torrent_becomes_retryable_failure(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "missing_tx_Title"
    root.mkdir()
    _entry("missingtx", root, status="finalising", progress=100.0, transmission_id=26)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {}))
    monkeypatch.setattr(tq.transmission, "find_id_by_hash", lambda info_hash: asyncio.sleep(0, None))

    asyncio.run(tq.poll_once())
    item = tq.all_items("all")[0]
    assert item["status"] == "failed"
    assert item["transmission_id"] is None
    assert item["progress"] == 0.0
    assert item["primary_action"] == "retry"
    assert item["health_reason"] == "Failed"
    assert "no longer in Transmission" in item["health_detail"]


def test_new_queue_item_waits_for_background_transmission_add(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "starting_Title"
    root.mkdir()
    _entry(
        "starting",
        root,
        status="queued",
        progress=0.0,
        transmission_id=None,
        created_at=int(time.time()),
        startup_grace_until=int(time.time()) + 30,
    )
    monkeypatch.setattr(tq.transmission, "find_id_by_hash", lambda info_hash: asyncio.sleep(0, None))

    asyncio.run(tq.poll_once())

    item = tq.get_item("starting")
    assert item["status"] == "queued"
    assert item["error"] is None
    assert item["status_message"] == "Starting in Transmission"
    assert "handing the magnet" in item["diagnostic"]


def test_stale_poll_update_does_not_override_cancelled_item(isolated_queue):
    root = isolated_queue.staging_base_dir / "cancelled_Title"
    root.mkdir()
    _entry("cancelled", root, status="cancelled", progress=12.0)

    asyncio.run(tq._update(
        "cancelled",
        "finalising",
        progress=100.0,
        extra={"status_message": "Transmission reports 100%. Checking for files..."},
    ))

    item = tq.get_item("cancelled")
    assert item["status"] == "cancelled"
    assert item["progress"] == 12.0


def test_migration_clears_stale_missing_transmission_progress(isolated_queue):
    root = isolated_queue.staging_base_dir / "stale_missing_Title"
    root.mkdir()
    _entry(
        "stale_missing",
        root,
        status="failed",
        progress=100.0,
        transmission_id=26,
        status_message="Torrent missing from Transmission",
        rate_download_kib=512,
        eta="10 minutes",
    )

    item = tq.all_items("all")[0]
    assert item["progress"] == 0.0
    assert item["transmission_id"] is None
    assert item["rate_download_kib"] is None
    assert item["eta"] is None
    assert item["primary_action"] == "retry"


def test_nested_anime_folder_payload_works(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "anime_God of High School"
    _payload(root / "[Group] The God of High School [1080p]", "[Group] The God of High School - 01 [1080p].mkv")
    _entry("anime", root, category="anime")
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "seeding",
        "download_dir": str(root),
        "name": "[Group] The God of High School [1080p]",
        "hash": "abc",
    }))

    asyncio.run(tq.poll_once())
    item = tq.get_item("anime")
    assert item["status"] == "ready"
    assert item["payload_files"] == ["[Group] The God of High School [1080p]/[Group] The God of High School - 01 [1080p].mkv"]


def test_genuinely_missing_files_eventually_become_staging_missing(isolated_queue, monkeypatch, caplog):
    root = isolated_queue.staging_base_dir / "missing_Title"
    root.mkdir()
    _entry("missing", root)
    monkeypatch.setattr(tq, "_READY_MISSING_GRACE_POLLS", 3)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(root),
        "name": "Missing Torrent",
        "hash": "abc",
    }))

    with caplog.at_level("WARNING", logger="torrent.queue"):
        asyncio.run(tq.poll_once())
        asyncio.run(tq.poll_once())
        assert tq.get_item("missing")["status"] == "finalising"
        assert "complete but payload files" not in caplog.text
        asyncio.run(tq.poll_once())

    item = tq.get_item("missing")
    assert item["status"] == "staging_missing"
    assert item["error"]
    assert item["diagnostic"] == item["error"]
    assert caplog.text.count("complete but payload files are still unavailable") == 1


def test_ready_transition_sets_completed_timestamp_once(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "once_Title"
    _payload(root / "Torrent", "one.mkv")
    _entry("once", root)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root), "name": "Torrent", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    first = tq.get_item("once")["completed_at"]
    asyncio.run(tq.reconcile_once())
    assert tq.get_item("once")["completed_at"] == first


def test_moved_torrent_remains_visible_after_staging_path_removed(isolated_queue):
    root = isolated_queue.staging_base_dir / "moved_Title"
    _payload(root, "movie.mkv")
    _entry("moved", root, status="ready")
    asyncio.run(tq.mark_moved("moved", "/media/TV/Show", ["/media/TV/Show/movie.mkv"]))
    shutil.rmtree(root)
    moved = tq.all_items("moved")
    assert len(moved) == 1
    assert moved[0]["final_destination_path"] == "/media/TV/Show"


def test_moved_torrent_remains_visible_after_removed_from_transmission(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "gone_Title"
    _entry("gone", root, status="moved", final_destination_path="/media/Movies/Gone")
    monkeypatch.setattr(tq.transmission, "find_id_by_hash", lambda info_hash: asyncio.sleep(0, None))
    asyncio.run(tq.reconcile_once())
    assert tq.all_items("moved")[0]["id"] == "gone"


@pytest.mark.parametrize("status", ["moved", "completed", "done"])
def test_moved_terminal_torrent_statuses_are_not_reactivated_by_reconcile(isolated_queue, monkeypatch, status):
    root = isolated_queue.staging_base_dir / f"terminal_{status}"
    _payload(root, "terminal.mkv")
    _entry(status, root, status=status)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root), "name": "Terminal", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    assert tq.get_item(status)["status"] == status


def test_moved_torrent_exposes_transmission_cleanup_action(isolated_queue):
    root = isolated_queue.staging_base_dir / "cleanup_Title"
    _entry("cleanup", root, status="moved", transmission_id=28, final_destination_path="/media/TV/Cleanup")

    item = tq.all_items("all")[0]
    assert item["transmission_cleanup_available"] is True
    assert item["suggested_action"] == "cleanup_transmission"
    assert item["suggested_action_label"] == "Clean Up"
    assert "Transmission still has the old torrent record" in item["health_detail"]


def test_cleanup_transmission_removes_client_record_without_deleting_data(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "cleanup_Title"
    _entry("cleanup", root, status="moved", transmission_id=28, final_destination_path="/media/TV/Cleanup")
    removed: list[tuple[int, bool]] = []
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))

    result = asyncio.run(tq.cleanup_transmission("cleanup"))
    item = tq.all_items("all")[0]

    assert result == "cleaned"
    assert removed == [(28, False)]
    assert item["status"] == "moved"
    assert item["transmission_id"] is None
    assert item["transmission_cleaned_at"]
    assert item["transmission_cleanup_available"] is False
    assert item["suggested_action"] == "open"


def test_moved_torrent_persists_in_recent_history_after_reload(isolated_queue):
    root = isolated_queue.staging_base_dir / "history_Title"
    _entry("history", root, status="ready", progress=100.0)

    asyncio.run(tq.mark_moved("history", "/media/TV/History", ["/media/TV/History/S01E01.mkv"]))
    tq._queue = {}
    tq._order = []
    tq._save_sync()
    tq._queue = {}
    tq._order = []
    tq._history = {}
    tq._history_order = []
    tq._btih_index = {}
    tq.load()

    rows = tq.all_items("all")
    assert [item["id"] for item in rows] == ["history"]
    assert rows[0]["history_entry"] is True
    assert rows[0]["status"] == "moved"
    assert rows[0]["final_destination_path"] == "/media/TV/History"


def test_archive_moved_torrent_hides_history_without_deleting_data(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "archive_Title"
    _entry("archive", root, status="moved", transmission_id=33, final_destination_path="/media/TV/Archive")
    removed: list[tuple[int, bool]] = []
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))

    ok = asyncio.run(tq.delete("archive"))

    assert ok is True
    assert tq.all_items("all") == []
    assert tq._history["archive"]["archived_at"]
    assert removed == [(33, False)]


def test_delete_ready_torrent_removes_managed_staging_files(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "ready_delete_Title"
    _payload(root, "episode.mkv")
    _entry("ready_delete", root, status="ready", transmission_id=None)

    assert root.exists()
    assert asyncio.run(tq.delete("ready_delete")) is True

    assert tq.get_item("ready_delete") is None
    assert not root.exists()


def test_restore_archived_torrent_returns_history_without_touching_transmission(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "restore_Title"
    _entry("restore", root, status="moved", transmission_id=44, final_destination_path="/media/TV/Restore")
    removed: list[tuple[int, bool]] = []
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))

    assert asyncio.run(tq.delete("restore")) is True
    assert tq.all_items("all") == []
    archived = tq.all_items("archived")
    assert [item["id"] for item in archived] == ["restore"]
    assert archived[0]["archived"] is True

    assert asyncio.run(tq.restore_history("restore")) is True

    rows = tq.all_items("all")
    assert [item["id"] for item in rows] == ["restore"]
    assert rows[0]["history_entry"] is True
    assert rows[0]["archived"] is False
    assert tq.all_items("archived") == []
    assert removed == [(44, False)]


def test_queue_items_include_timeline_profile_and_scan_status(isolated_queue):
    root = isolated_queue.staging_base_dir / "timeline_Title"
    _entry("timeline", root, status="ready", category="audiobooks", progress=100.0)

    asyncio.run(tq.mark_reviewed("timeline"))
    asyncio.run(tq.mark_moved("timeline", "/media/Audiobooks/Author/Book", ["/media/Audiobooks/Author/Book/book.m4b"]))
    asyncio.run(tq.record_audiobookshelf_scan("timeline", {"ok": True, "status": 200}))

    item = tq.all_items("all")[0]
    labels = [event["label"] for event in item["timeline"]]
    assert "Queued" in labels
    assert "Reviewed" in labels
    assert "Moved" in labels
    assert "Audiobookshelf scan" in labels
    assert item["download_profile_id"] == "audiobooks"
    assert item["library_scan_status"]["provider"] == "audiobookshelf"
    assert item["library_scan_status"]["state"] == "requested"


def test_archive_summary_and_queue_health_counts(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "archive_summary_Title"
    _entry("archive_summary", root, status="moved", category="movies", transmission_id=55)
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0))

    asyncio.run(tq.delete("archive_summary"))

    summary = tq.archive_summary()
    health = tq.queue_health_snapshot()
    assert summary["count"] == 1
    assert summary["by_category"]["movies"] == 1
    assert health["counts"]["archived"] == 1
    assert any(action["id"] == "archived" and action["count"] == 1 for action in health["actions"])


def test_auto_recover_reconnects_missing_transmission_id(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "reconnect_Title"
    _entry("reconnect", root, status="queued", transmission_id=None, info_hash="abc123")
    monkeypatch.setattr(tq.transmission, "find_id_by_hash", lambda info_hash: asyncio.sleep(0, 77))
    monkeypatch.setattr(tq.transmission, "list_all_info", lambda: asyncio.sleep(0, []))

    result = asyncio.run(tq.auto_recover({"resume_stalled": False, "recheck_completed": False, "cleanup_moved": False}))

    assert result["counts"]["fixed"] == 1
    assert tq.get_item("reconnect")["transmission_id"] == 77
    assert any(event["label"] == "Transmission reconnected" for event in tq.all_items("all")[0]["timeline"])


def test_auto_recover_resumes_stopped_torrent_once(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "resume_Title"
    _entry("resume", root, status="stopped", progress=20.0, transmission_id=12)
    started: list[int] = []
    monkeypatch.setattr(tq.transmission, "start", lambda tid: asyncio.sleep(0, started.append(tid)))
    monkeypatch.setattr(tq.transmission, "list_all_info", lambda: asyncio.sleep(0, []))

    result = asyncio.run(tq.auto_recover({"reconnect_missing": False, "recheck_completed": False, "cleanup_moved": False}))

    assert started == [12]
    assert result["counts"]["attempted"] == 1
    assert tq.get_item("resume")["status"] == "queued"
    assert any(event["label"] == "Auto-resume attempted" for event in tq.all_items("all")[0]["timeline"])


def test_auto_recover_rechecks_completed_missing_files(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "recheck_Title"
    _entry("recheck", root, status="staging_missing", progress=100.0, transmission_id=22)
    verified: list[int] = []
    monkeypatch.setattr(tq.transmission, "verify", lambda tid: asyncio.sleep(0, verified.append(tid)))
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "checking",
        "download_dir": str(root),
        "name": "Recheck Title",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "list_all_info", lambda: asyncio.sleep(0, []))

    result = asyncio.run(tq.auto_recover({"reconnect_missing": False, "resume_stalled": False, "cleanup_moved": False}))

    assert verified == [22]
    assert result["counts"]["attempted"] == 1
    assert any(event["label"] == "Recheck started" for event in tq.all_items("all")[0]["timeline"])


def test_auto_recover_cleans_moved_transmission_record(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "autocleanup_Title"
    _entry("autocleanup", root, status="moved", transmission_id=88, final_destination_path="/media/TV/Clean")
    removed: list[tuple[int, bool]] = []
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))

    result = asyncio.run(tq.auto_recover({"reconnect_missing": False, "resume_stalled": False, "recheck_completed": False}))

    assert removed == [(88, False)]
    assert result["counts"]["fixed"] == 1
    assert tq.get_item("autocleanup")["transmission_id"] is None
    assert any(event["label"] == "Auto-cleanup completed" for event in tq.all_items("all")[0]["timeline"])


def test_recovery_settings_persist_and_queue_events_include_timelines(isolated_queue):
    root = isolated_queue.staging_base_dir / "events_Title"
    _entry("events", root, status="ready", progress=100.0)
    asyncio.run(tq.mark_reviewed("events"))

    saved = tq.save_recovery_settings({"enabled": True, "interval_minutes": 3, "cleanup_moved": True})
    loaded = tq.recovery_settings()
    events = tq.queue_events(10)

    assert saved["enabled"] is True
    assert loaded["interval_minutes"] == 3
    assert loaded["cleanup_moved"] is True
    assert any(row["queue_id"] == "events" and row["label"] == "Reviewed" for row in events)


def test_download_profile_lookup_uses_category_aliases():
    profiles = tq.download_profiles()
    assert any(profile["id"] == "movies" for profile in profiles)
    assert tq.download_profile("movie", "")["id"] == "movies"
    assert tq.download_profile("", "tv")["auto_scan"] == "jellyfin"


def test_doctor_recommends_cleanup_for_moved_torrent_with_transmission_record(isolated_queue, monkeypatch):
    final = isolated_queue.final_tv_dir / "Doctor Show"
    _payload(final / "Season 01", "S01E01.mkv")
    root = isolated_queue.staging_base_dir / "doctor_Title"
    _entry("doctor", root, status="moved", transmission_id=28, final_destination_path=str(final))
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(root),
        "name": "Doctor Show",
        "hash": "abc",
    }))

    diagnosis = asyncio.run(tq.diagnose("doctor"))

    assert diagnosis["recommendation"]["action"] == "cleanup_transmission"
    assert diagnosis["recommendation"]["label"] == "Clean Up"
    assert diagnosis["transmission"]["found"] is True
    assert any(check["label"] == "Library path" and check["status"] == "ok" for check in diagnosis["checks"])
    assert any(check["label"] == "Cleanup" and check["value"] == "Available" for check in diagnosis["checks"])


def test_doctor_reports_missing_transmission_for_failed_torrent(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "missing_Title"
    _entry("missing", root, status="failed", transmission_id=99, error="old failure")
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {}))
    monkeypatch.setattr(tq.transmission, "find_id_by_hash", lambda info_hash: asyncio.sleep(0, None))

    diagnosis = asyncio.run(tq.diagnose("missing"))

    assert diagnosis["recommendation"]["action"] == "retry"
    assert diagnosis["transmission"]["found"] is False
    assert any(check["label"] == "Transmission" and check["status"] == "bad" for check in diagnosis["checks"])


@pytest.mark.parametrize("status", ["failed", "cancelled", "removed"])
def test_revivable_terminal_status_recovers_when_complete_payload_still_staged(isolated_queue, monkeypatch, status):
    root = isolated_queue.staging_base_dir / f"terminal_{status}"
    _payload(root, "terminal.mkv")
    _entry(status, root, status=status)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root), "name": "Terminal", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    item = tq.get_item(status)
    assert item["status"] == "ready"
    assert item["recovered_from_terminal_status"] == status


@pytest.mark.parametrize("status", ["downloading", "ready", "moving", "moved"])
def test_restart_preserves_lifecycle_statuses(isolated_queue, status):
    root = isolated_queue.staging_base_dir / f"restart_{status}"
    _entry(status, root, status=status)
    tq._save_sync()
    tq._queue = {}
    tq._order = []
    tq._btih_index = {}
    tq.load()
    assert tq.get_item(status)["status"] == status


def test_reconcile_existing_records_without_duplication(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "dedupe_Title"
    _payload(root, "dedupe.mkv")
    _entry("dedupe", root)
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 100.0, "state": "finished", "download_dir": str(root), "name": "Dedupe", "hash": "abc",
    }))
    asyncio.run(tq.reconcile_once())
    asyncio.run(tq.reconcile_once())
    assert tq._order == ["dedupe"]
    assert list(tq._queue) == ["dedupe"]


def test_retry_failed_torrent_reuses_existing_queue_item(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "retry_Title"
    root.mkdir()
    _entry("retry", root, status="failed", progress=24.0, error="old failure", failed_at=1234)
    removed = []
    started = []

    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))
    monkeypatch.setattr(tq, "_start_download", lambda qid: asyncio.sleep(0, started.append(qid)))

    item = asyncio.run(tq.retry_existing("retry"))
    assert item["id"] == "retry"
    assert item["status"] == "queued"
    assert item["error"] is None
    assert item["failed_at"] is None
    assert item["progress"] == 0.0
    assert tq._order == ["retry"]
    assert list(tq._queue) == ["retry"]
    assert removed == [(15, False)]
    assert started == ["retry"]


def test_automatic_retry_attempt_is_persisted(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "automatic_retry"
    root.mkdir()
    _entry("automatic-retry", root, status="failed", progress=12.0, error="temporary failure")
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0))
    monkeypatch.setattr(tq, "_start_download", lambda qid: asyncio.sleep(0))

    item = asyncio.run(tq.retry_existing("automatic-retry", automatic=True))

    assert item["status"] == "queued"
    assert item["automation_attempts"] == 1
    assert item["automation_state"] == "retrying"
    assert "1 of 3" in item["automation_message"]


def test_three_automatic_import_failures_remove_payload_and_leave_notice(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "exhausted_import"
    _payload(root, "broken.mkv")
    _entry("exhausted", root, status="ready", title="Broken Series")
    removed = []
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))

    first = asyncio.run(tq.record_automation_failure("exhausted", "Destination already exists"))
    second = asyncio.run(tq.record_automation_failure("exhausted", "Destination already exists"))
    third = asyncio.run(tq.record_automation_failure("exhausted", "Destination already exists"))

    assert first["attempts"] == 1 and not first["removed"]
    assert second["attempts"] == 2 and not second["removed"]
    assert third["attempts"] == 3 and third["removed"]
    assert tq.get_item("exhausted") is None
    assert not root.exists()
    assert removed == [(15, True)]
    assert tq.automation_notices()[0]["title"] == "Broken Series"
    assert tq.automation_notices()[0]["attempts"] == 3


def test_queue_state_filtering(isolated_queue):
    for status in ["downloading", "ready", "moved", "failed"]:
        _entry(status, isolated_queue.staging_base_dir / status, status=status)
    assert [i["id"] for i in tq.all_items("active")] == ["downloading"]
    assert [i["id"] for i in tq.all_items("ready")] == ["ready"]
    assert [i["id"] for i in tq.all_items("moved")] == ["moved"]
    assert [i["id"] for i in tq.all_items("failed")] == ["failed"]
    assert len(tq.all_items("all")) == 4


def test_stalled_queue_items_are_automatically_recovering(isolated_queue):
    _entry(
        "paused",
        isolated_queue.staging_base_dir / "paused",
        status="stalled",
        progress=42.0,
        requested_by="connor",
    )
    item = tq.all_items("all")[0]
    assert item["ui_state"] == "active"
    assert item["queue_group"] == "active"
    assert item["ui_state_label"] == "Restarting"
    assert item["primary_action"] == "cancel"
    assert item["ownership_label"] == "connor"
    assert item["health_level"] == "warn"
    assert item["health_reason"] == "Restarting automatically"
    assert item["suggested_action"] == "cancel"
    assert item["suggested_action_label"] == "Cancel"
    assert item["visibility_label"] == "Personal download"
    assert any(row["label"] == "Suggested fix" and row["value"] == "Cancel" for row in item["diagnostic_facts"])


def test_metadata_starved_torrent_is_started_and_reannounced_on_cooldown(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "metadata_Title"
    root.mkdir()
    _entry("metadata", root, status="stalled", progress=0.0, last_transfer_recovery_at=0)
    starts = []
    announces = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 0.0,
        "state": "idle",
        "size_bytes": None,
        "downloaded_bytes": None,
        "download_dir": str(root),
        "name": "Metadata Title",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "start", lambda tid: asyncio.sleep(0, starts.append(tid)))
    monkeypatch.setattr(tq.transmission, "reannounce", lambda tid: asyncio.sleep(0, announces.append(tid)))

    asyncio.run(tq.poll_once())
    item = tq.get_item("metadata")
    assert item["status"] == "downloading"
    assert item["status_message"] == "Finding torrent metadata and seeded peers"
    assert item["transfer_recovery_attempts"] == 1
    assert starts == [15]
    assert announces == [15]

    asyncio.run(tq.poll_once())
    assert starts == [15]
    assert announces == [15]


def test_metadata_starved_torrent_switches_to_next_fallback(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "fallback_Title"
    root.mkdir()
    fallback_hash = "b" * 40
    _entry(
        "fallback",
        root,
        status="downloading",
        progress=0.0,
        metadata_wait_started_at=int(time.time()) - 100,
        fallback_candidates=[{
            "magnet": f"magnet:?xt=urn:btih:{fallback_hash}",
            "title": "Display Title alternate",
            "seeders": 5,
        }],
        fallback_index=0,
    )
    removed = []
    started = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 0.0,
        "state": "idle",
        "size_bytes": None,
        "downloaded_bytes": None,
        "download_dir": str(root),
        "name": "Display Title",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))
    monkeypatch.setattr(tq, "_start_download", lambda qid: asyncio.sleep(0, started.append(qid)))

    async def run():
        await tq.poll_once()
        await asyncio.sleep(0)

    asyncio.run(run())
    item = tq.get_item("fallback")
    assert item["status"] == "queued"
    assert item["info_hash"] == fallback_hash
    assert item["fallback_index"] == 1
    assert item["transmission_id"] is None
    assert removed == [(15, True)]
    assert started == ["fallback"]


def test_exhausted_metadata_source_stops_instead_of_resuming_forever(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "unavailable_Title"
    root.mkdir()
    _entry(
        "unavailable",
        root,
        status="downloading",
        progress=0.0,
        metadata_wait_started_at=int(time.time()) - 301,
        fallback_candidates=[],
    )
    stopped = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": None,
        "state": "idle",
        "size_bytes": None,
        "downloaded_bytes": None,
        "download_dir": str(root),
        "name": "Unavailable Title",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "stop", lambda tid: asyncio.sleep(0, stopped.append(tid)))

    asyncio.run(tq.poll_once())
    item = tq.get_item("unavailable")
    assert item["status"] == "failed"
    assert item["source_unavailable"] is True
    assert tq.all_items("all")[0]["primary_action"] == "cancel"
    assert stopped == [15]


def test_low_progress_idle_torrent_rotates_after_five_minutes(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "peer_stall_Title"
    root.mkdir()
    fallback_hash = "c" * 40
    _entry(
        "peer_stall",
        root,
        status="downloading",
        progress=1.2,
        last_observed_progress=1.2,
        last_progress_at=int(time.time()) - 301,
        fallback_candidates=[{"magnet": f"magnet:?xt=urn:btih:{fallback_hash}"}],
    )
    removed = []
    started = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 1.2,
        "state": "idle",
        "size_bytes": 200 * 1024 * 1024,
        "downloaded_bytes": 2 * 1024 * 1024,
        "download_dir": str(root),
        "name": "Peer Stall",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))
    monkeypatch.setattr(tq, "_start_download", lambda qid: asyncio.sleep(0, started.append(qid)))

    async def run():
        await tq.poll_once()
        await asyncio.sleep(0)

    asyncio.run(run())
    item = tq.get_item("peer_stall")
    assert item["info_hash"] == fallback_hash
    assert item["fallback_index"] == 1
    assert removed == [(15, True)]
    assert started == ["peer_stall"]


def test_low_progress_idle_torrent_without_fallback_stops_after_fifteen_minutes(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "peer_exhausted_Title"
    root.mkdir()
    _entry(
        "peer_exhausted",
        root,
        status="downloading",
        progress=1.2,
        last_observed_progress=1.2,
        last_progress_at=int(time.time()) - 901,
        fallback_candidates=[],
    )
    stopped = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 1.2,
        "state": "idle",
        "size_bytes": 200 * 1024 * 1024,
        "downloaded_bytes": 2 * 1024 * 1024,
        "download_dir": str(root),
        "name": "Peer Exhausted",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "stop", lambda tid: asyncio.sleep(0, stopped.append(tid)))

    asyncio.run(tq.poll_once())
    item = tq.get_item("peer_exhausted")
    assert item["status"] == "failed"
    assert item["source_unavailable"] is True
    assert tq.all_items("all")[0]["primary_action"] == "cancel"
    assert stopped == [15]


def test_nearly_complete_dead_swarm_rotates_after_fifteen_minutes(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "near_complete_Title"
    root.mkdir()
    fallback_hash = "d" * 40
    _entry(
        "near_complete",
        root,
        status="downloading",
        progress=99.9,
        last_observed_progress=99.9,
        last_progress_at=int(time.time()) - 901,
        fallback_candidates=[{"magnet": f"magnet:?xt=urn:btih:{fallback_hash}"}],
    )
    removed = []
    started = []
    monkeypatch.setattr(tq.transmission, "get_info", lambda tid: asyncio.sleep(0, {
        "percent": 99.9,
        "state": "idle",
        "size_bytes": 200 * 1024 * 1024,
        "downloaded_bytes": 199 * 1024 * 1024,
        "download_dir": str(root),
        "name": "Near Complete",
        "hash": "abc",
    }))
    monkeypatch.setattr(tq.transmission, "remove", lambda tid, delete_data=False: asyncio.sleep(0, removed.append((tid, delete_data))))
    monkeypatch.setattr(tq, "_start_download", lambda qid: asyncio.sleep(0, started.append(qid)))

    async def run():
        await tq.poll_once()
        await asyncio.sleep(0)

    asyncio.run(run())
    item = tq.get_item("near_complete")
    assert item["info_hash"] == fallback_hash
    assert removed == [(15, True)]
    assert started == ["near_complete"]

def test_queue_diagnostics_explain_missing_completed_files_and_shared_visibility(isolated_queue):
    _entry(
        "missing",
        isolated_queue.staging_base_dir / "missing",
        status="staging_missing",
        progress=100.0,
        requested_by_users=["connor", "von"],
        diagnostic="Files unavailable after retry window.",
    )
    item = tq.all_items("all")[0]
    assert item["health_level"] == "bad"
    assert item["health_reason"] == "Completed but files are missing"
    assert item["health_detail"] == "Files unavailable after retry window."
    assert item["suggested_action"] == "recheck"
    assert item["visibility_label"] == "Shared by connor, von"
    assert item["shared_request"] is True


def test_duplicate_active_torrent_records_shared_requester(isolated_queue, monkeypatch):
    async def fake_start(_):
        return None

    _entry(
        "existing",
        isolated_queue.staging_base_dir / "existing",
        status="downloading",
        info_hash="sharedhash",
        requested_by="connor",
    )
    monkeypatch.setattr(tq, "_start_download", fake_start)
    entry = asyncio.run(tq.add("Same Torrent", "magnet:?xt=urn:btih:sharedhash", "sharedhash", "tv", requested_by="von"))
    assert entry["id"] == "existing"
    item = tq.all_items("all")[0]
    assert item["shared_request"] is True
    assert item["requested_by_users"] == ["connor", "von"]
    assert item["ownership_label"] == "connor, von"


def test_download_progress_reports_import_and_limits_visibility(isolated_queue, monkeypatch):
    _entry("tracked", isolated_queue.staging_base_dir / "tracked",
           status="ready", progress=100, requested_by_users=["von", "jenn"])
    monkeypatch.setattr(torrents, "awaiting_auto_move", lambda _qid: True)
    app = FastAPI()
    app.include_router(torrents.router, prefix="/api/v1/torrents")
    claims = {"sub": "jenn", "role": "user"}
    app.dependency_overrides[require_auth] = lambda: claims
    with TestClient(app) as client:
        url = "/api/v1/torrents/queue/tracked/progress"
        assert client.get(url).json() == {"state": "importing", "percent": 100}
        claims["sub"] = "someone-else"
        assert client.get(url).status_code == 404
        tq._queue["tracked"]["status"] = "moved"
        claims["role"] = "admin"
        assert client.get(url).json() == {"state": "done", "percent": 100}


def test_books_owned_safe_ebook_auto_imports(isolated_queue):
    root = isolated_queue.staging_base_dir / "ebook_The_Book"
    epub = _payload(root, "The Book.epub")
    (root / "cover.jpg").write_bytes(b"cover")
    _entry(
        "ebook",
        root,
        status="ready",
        category="ebooks",
        book_auto_import=True,
        workflow_owner="books",
        kindle_user_id="",
        kindle_requested=False,
    )
    # Legacy migration intentionally disables auto-import; a newly created
    # request receives this flag after migration through dl_queue.add().
    tq._queue["ebook"]["book_auto_import"] = True

    asyncio.run(tq._auto_book_dispatch("ebook"))

    item = tq.get_item("ebook")
    assert not epub.exists()
    assert item["status"] == "moved"
    assert item["workflow_owner"] == "books"
    assert item["book_auto_import"] is False
    assert (isolated_queue.final_books_dir / "The Book.epub").read_bytes() == b"media"


def test_books_owned_mixed_payload_stays_safe_and_needs_attention(isolated_queue):
    root = isolated_queue.staging_base_dir / "mixed_Book"
    epub = _payload(root, "Book.epub")
    _payload(root, "Not.A.Book.mkv")
    _entry(
        "mixed",
        root,
        status="ready",
        category="ebooks",
        book_auto_import=True,
        workflow_owner="books",
    )

    asyncio.run(tq._auto_book_dispatch("mixed"))

    item = tq.get_item("mixed")
    assert item["status"] == "ready"
    assert item["book_auto_import"] is False
    assert epub.exists()
    assert not isolated_queue.final_books_dir.exists()


def test_legacy_ebook_queue_entry_is_adopted_by_books():
    entry = {
        "id": "legacy-book",
        "title": "Legacy Book",
        "category": "ebooks",
        "status": "ready",
    }

    tq._migrate_entry(entry)

    assert entry["workflow_owner"] == "books"
    assert entry["book_auto_import"] is False


def test_reconcile_adopts_legacy_ready_ebook_for_books_review(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "legacy_Ready_Book"
    epub = _payload(root, "Ready Book.epub")
    entry = _entry("legacy-ready", root, status="ready", category="ebooks")
    entry.pop("book_auto_import")
    entry.pop("workflow_owner")
    tq._migrate_entry(entry)

    async def no_transmission_match(_info_hash):
        return None

    async def no_transmission_items():
        return []

    monkeypatch.setattr(tq.transmission, "find_id_by_hash", no_transmission_match)
    monkeypatch.setattr(tq.transmission, "list_all_info", no_transmission_items)

    asyncio.run(tq.reconcile_once())

    item = tq.get_item("legacy-ready")
    assert epub.exists()
    assert item["status"] == "ready"
    assert item["workflow_owner"] == "books"
    assert item["book_auto_import"] is False


def test_frontend_contains_moved_history_sections():
    repo = repo_root()
    html = (repo / "frontend/index.html").read_text()
    js = (repo / "frontend/js/views/queue.js").read_text()
    assert "Done / Moved" in js
    assert "groupedTorrent[section]" in html
    assert "final_destination_path" in js
    assert "ui_state" in js
    assert "primary_action" in html


def test_supernatural_regression_uses_qid_sibling_recovery(isolated_queue):
    persisted = isolated_queue.staging_base_dir / "2c89c7f908696e02_Supernatural"
    actual = isolated_queue.staging_base_dir / "2c89c7f908696e02_Supernatural (2005) Season 01 S01 (1080p BluRay x265 HEVC 10bit"
    _payload(actual / "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]", "Supernatural.S01E01.mkv")
    _entry("2c89c7f908696e02", persisted, transmission_id=None)
    found = tq._find_payload_root(tq.get_item("2c89c7f908696e02"))
    assert found is not None
    assert found[0] == actual


def test_orphaned_completed_supernatural_transmission_torrent_is_imported_ready(isolated_queue, monkeypatch):
    actual = isolated_queue.staging_base_dir / "2c89c7f908696e02_Supernatural (2005) Season 01 S01 (1080p BluRay x265 HEVC 10bit"
    _payload(actual / "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]", "Supernatural.S01E01.mkv")
    monkeypatch.setattr(tq.transmission, "list_all_info", lambda: asyncio.sleep(0, [{
        "id": 15,
        "percent": 100.0,
        "state": "finished",
        "download_dir": str(actual),
        "name": "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]",
        "hash": "feedfacefeedfacefeedfacefeedfacefeedface",
    }]))
    result = asyncio.run(tq.reconcile_once())
    item = tq.get_item("2c89c7f908696e02")
    assert result["orphaned"] == 1
    assert item["status"] == "ready"
    assert item["transmission_id"] == 15
    assert item["transmission_name"] == "Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]"
    assert item["payload_files"] == ["Supernatural Season 1 [1080p BD x265 10bit FS87 Joy]/Supernatural.S01E01.mkv"]


def _torrent_app(monkeypatch, settings, scan_results):
    app = FastAPI()
    app.include_router(torrents.router, prefix="/api/v1/torrents")
    app.dependency_overrides[require_auth] = lambda: {"sub": "tester", "role": "user"}
    monkeypatch.setattr(torrents, "get_settings", lambda: settings)

    async def fake_scan():
        scan_results.append("scan")
        return {"ok": True, "status": 200}

    monkeypatch.setattr(torrents.audiobookshelf, "scan_library", fake_scan)
    return app


def test_books_download_marks_queue_as_books_owned(monkeypatch, isolated_queue):
    captured = {}
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_add(title, magnet, info_hash, category, requested_by="", **kwargs):
        captured.update(
            title=title,
            magnet=magnet,
            info_hash=info_hash,
            category=category,
            requested_by=requested_by,
            **kwargs,
        )
        return {"id": "book-job", "status": "queued", "title": title}

    monkeypatch.setattr(torrents.dl_queue, "add", fake_add)
    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:bookhash",
        "title": "The Book EPUB",
        "category": "ebooks",
        "book_auto_import": True,
        "workflow_owner": "books",
    })

    assert response.status_code == 200, response.text
    assert captured["category"] == "ebooks"
    assert captured["requested_by"] == "tester"
    assert captured["book_auto_import"] is True
    assert captured["workflow_owner"] == "books"


def test_missing_episode_can_download_when_season_exists_in_jellyfin(monkeypatch, isolated_queue):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    captured = {}

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_episode(title, season, episode):
        assert (title, season, episode) == ("The Pitt", 2, 5)
        return False

    async def fake_add(title, magnet, info_hash, category, requested_by="", **kwargs):
        captured.update(title=title, category=category, **kwargs)
        return {"id": "the-pitt-s02e05", "status": "queued", "title": title}

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_episode", fake_has_episode)
    monkeypatch.setattr(torrents.dl_queue, "add", fake_add)

    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:pittmissingepisode",
        "title": "The Pitt S02E05 1080p WEB-DL",
        "category": "tv",
        "media_title": "The Pitt",
        "media_type": "tv",
        "season": 2,
        "episode": 5,
    })

    assert response.status_code == 200, response.text
    assert captured["title"] == "The Pitt S02E05 1080p WEB-DL"


def test_existing_exact_episode_is_still_blocked(monkeypatch, isolated_queue):
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_episode(title, season, episode):
        return True

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_episode", fake_has_episode)

    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:pittexistingepisode",
        "title": "The Pitt S02E04 1080p WEB-DL",
        "category": "tv",
        "media_title": "The Pitt",
        "media_type": "tv",
        "season": 2,
        "episode": 4,
    })

    assert response.status_code == 409
    assert "The Pitt S02E04 is already in Jellyfin" in response.json()["detail"]


def test_multi_season_bundle_is_allowed_when_any_included_season_is_missing(monkeypatch, isolated_queue):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    captured = {}

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_season(title, season):
        assert title == "Example Anime"
        return season in {1, 2}

    async def fake_add(title, magnet, info_hash, category, requested_by="", **kwargs):
        captured.update(title=title, category=category, **kwargs)
        return {"id": "anime-bundle", "status": "queued", "title": title}

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_season", fake_has_season)
    monkeypatch.setattr(torrents.dl_queue, "add", fake_add)

    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:three-season-anime",
        "title": "Example Anime Seasons 1-3 plus Movie",
        "category": "anime",
        "media_title": "Example Anime",
        "media_type": "anime",
        "season": 1,
        "seasons": [1, 2, 3],
    })

    assert response.status_code == 200, response.text
    assert captured["title"] == "Example Anime Seasons 1-3 plus Movie"


def test_multi_season_bundle_is_blocked_when_every_included_season_exists(monkeypatch, isolated_queue):
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_season(title, season):
        return True

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_season", fake_has_season)

    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:existing-three-season-anime",
        "title": "Example Anime Seasons 1-3 plus Movie",
        "category": "anime",
        "media_title": "Example Anime",
        "media_type": "anime",
        "season": 1,
        "seasons": [1, 2, 3],
    })

    assert response.status_code == 409
    assert "seasons 1, 2, 3 is already in Jellyfin" in response.json()["detail"]


def test_audiobook_download_marks_queue_as_books_owned(monkeypatch, isolated_queue):
    captured = {}
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_add(title, magnet, info_hash, category, requested_by="", **kwargs):
        captured.update(category=category, requested_by=requested_by, **kwargs)
        return {"id": "audio-job", "status": "queued", "title": title}

    monkeypatch.setattr(torrents.dl_queue, "add", fake_add)
    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:audiohash",
        "title": "Project Hail Mary Audiobook",
        "category": "audiobooks",
        "media_title": "Project Hail Mary",
        "media_author": "Andy Weir",
        "media_year": "2021",
        "media_cover_url": "https://books.google.com/books/content?id=phm&img=1",
    })

    assert response.status_code == 200, response.text
    assert captured["category"] == "audiobooks"
    assert captured["workflow_owner"] == "books"
    assert captured["book_auto_import"] is False
    assert captured["media_title"] == "Project Hail Mary"
    assert captured["media_author"] == "Andy Weir"
    assert captured["media_year"] == "2021"
    assert captured["media_cover_url"].startswith("https://books.google.com/")


def test_exact_episode_duplicate_override_is_scoped_and_saved(monkeypatch, isolated_queue):
    captured = {}
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_episode(title, season, episode):
        return True

    async def fake_add(title, magnet, info_hash, category, requested_by="", **kwargs):
        captured.update(title=title, category=category, **kwargs)
        return {"id": "episode-override", "status": "queued", "title": title}

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_episode", fake_has_episode)
    monkeypatch.setattr(torrents.dl_queue, "add", fake_add)
    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:exact-episode-override",
        "title": "Example Show S02E03",
        "category": "tv",
        "media_title": "Example Show",
        "media_type": "tv",
        "season": 2,
        "episode": 3,
        "allow_duplicate_episode": True,
    })

    assert response.status_code == 200, response.text
    assert captured["requested_season"] == 2
    assert captured["requested_episode"] == 3


def test_duplicate_override_does_not_bypass_whole_season_check(monkeypatch, isolated_queue):
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_check_titles(titles):
        return {title: True for title in titles}

    async def fake_has_season(title, season):
        return True

    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "series_has_season", fake_has_season)
    response = TestClient(app).post("/api/v1/torrents/download", json={
        "magnet": "magnet:?xt=urn:btih:season-override-not-allowed",
        "title": "Example Show S02",
        "category": "tv",
        "media_title": "Example Show",
        "media_type": "tv",
        "season": 2,
        "allow_duplicate_episode": True,
    })

    assert response.status_code == 409
    assert "already in Jellyfin" in response.json()["detail"]


def test_approved_ebook_move_uses_author_and_canonical_filename(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "ebook_release"
    _payload(root, "publisher.release.epub")
    _entry(
        "approved_ebook",
        root,
        status="ready",
        category="ebooks",
        workflow_owner="books",
        book_auto_import=False,
    )

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "approved_ebook",
        "dest_type": "books",
        "title": "Piranesi",
        "year": 2020,
        "book_author": "Susanna Clarke",
        "keep_files": ["publisher.release.epub"],
    })

    assert response.status_code == 200, response.text
    expected = isolated_queue.final_books_dir / "Susanna Clarke" / "Piranesi (2020).epub"
    assert response.json()["moved"] == [str(expected)]
    assert expected.read_bytes() == b"media"
    assert tq.get_item("approved_ebook")["status"] == "moved"


def test_approved_ebook_move_rejects_non_book_payload(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "unsafe_book"
    _payload(root, "not-a-book.mkv")
    _entry("unsafe_book", root, status="ready", category="ebooks", workflow_owner="books")

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "unsafe_book",
        "dest_type": "books",
        "title": "Unsafe",
        "keep_files": ["not-a-book.mkv"],
    })

    assert response.status_code == 400
    assert "Unsupported Books file" in response.json()["detail"]
    assert tq.get_item("unsafe_book")["status"] == "ready"


def test_frontend_books_queue_is_wired_to_review_and_move_actions():
    root = repo_root()
    html = (root / "frontend/index.html").read_text()
    js = (root / "frontend/js/views/books.js").read_text()

    assert "section==='queue'" in html
    assert "Transfers" in html
    assert '<span class="pill sm warn" x-show="bookQueueAttentionCount() > 0"' in html
    assert "booksQueueNavCount" not in html
    assert "booksQueueNavCount" not in (root / "frontend/css/app.css").read_text()
    assert "Import selected book" in html
    assert "booksTransferFilePicker" in html
    assert "Hidden from Torrent" in html
    assert "approveBookQueueItem()" in html
    assert "x-show=\"section==='delivery'\"" not in html
    assert "await API.torrentPrepare(item.id)" in js
    assert "await API.torrentProcess" in js
    assert "delivery_target" in js
    assert "suggested_cover_url" in js
    assert "bookQueueMetadataLabel" in js
    assert "handleBookQueueCoverError" in js
    assert "workflow_owner: 'books'" in js
    assert "book_auto_import: true" in js


def test_approved_ebook_library_target_clears_deferred_delivery(isolated_queue, monkeypatch):
    captured = {}
    app = _torrent_app(monkeypatch, isolated_queue, [])
    app.dependency_overrides[require_auth] = lambda: {
        "sub": "tester", "role": "user", "jellyfin_id": "jf-user",
    }
    root = isolated_queue.staging_base_dir / "library_only_book"
    _payload(root, "book.epub")
    _entry(
        "library_only_book",
        root,
        status="ready",
        category="ebooks",
        workflow_owner="books",
        kindle_user_id="jf-user",
        kindle_email="old@kindle.com",
        kindle_requested=True,
    )

    async def fake_delivery(qid, moved, *, delivery_override=None):
        captured.update(qid=qid, moved=moved, override=delivery_override)
        return {"kindle_sent": 0, "kobo_ready": 0}

    monkeypatch.setattr(torrents.dl_queue, "deliver_approved_book_files", fake_delivery)
    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "library_only_book",
        "dest_type": "books",
        "title": "Library Only",
        "keep_files": ["book.epub"],
        "delivery_target": "library",
    })

    assert response.status_code == 200, response.text
    assert response.json()["delivery_target"] == "library"
    assert captured["qid"] == "library_only_book"
    assert captured["override"] == {
        "kindle_user_id": "",
        "kindle_email": "",
        "kindle_requested": False,
        "kobo_device_ids": "",
    }


def test_approved_ebook_kindle_target_is_validated_and_forwarded(isolated_queue, monkeypatch):
    from app.auth import kindle_store

    captured = {}
    app = _torrent_app(monkeypatch, isolated_queue, [])
    app.dependency_overrides[require_auth] = lambda: {
        "sub": "tester", "role": "user", "jellyfin_id": "jf-user",
    }
    monkeypatch.setattr(kindle_store, "get_emails", lambda user_id: ["reader@kindle.com"] if user_id == "jf-user" else [])
    root = isolated_queue.staging_base_dir / "kindle_book"
    _payload(root, "book.epub")
    _entry("kindle_book", root, status="ready", category="ebooks", workflow_owner="books")

    async def fake_delivery(qid, moved, *, delivery_override=None):
        captured["override"] = delivery_override
        return {"kindle_sent": 1, "kobo_ready": 0}

    monkeypatch.setattr(torrents.dl_queue, "deliver_approved_book_files", fake_delivery)
    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "kindle_book",
        "dest_type": "books",
        "title": "Kindle Book",
        "keep_files": ["book.epub"],
        "delivery_target": "kindle",
        "kindle_send_all": True,
    })

    assert response.status_code == 200, response.text
    assert captured["override"] == {
        "kindle_user_id": "jf-user",
        "kindle_email": "__all__",
        "kindle_requested": True,
        "kobo_device_ids": "",
    }


def test_retry_active_torrent_is_idempotent(monkeypatch, isolated_queue):
    root = isolated_queue.staging_base_dir / "active_Title"
    root.mkdir()
    _entry("active", root, status="downloading", progress=0.0)
    app = _torrent_app(monkeypatch, isolated_queue, [])

    response = TestClient(app).post("/api/v1/torrents/queue/active/retry")

    assert response.status_code == 200, response.text
    assert response.json()["active"] is True
    assert tq.get_item("active")["status"] == "downloading"


def test_audiobook_move_uses_audiobookshelf_path_and_triggers_one_scan(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "abook_Title"
    _payload(root, "book.m4b")
    _entry("abook", root, status="ready", category="audiobooks", title="Book Title")

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "abook",
        "dest_type": "audiobooks",
        "title": "Book Title",
        "audiobook_author": "Author Name",
        "keep_files": ["book.m4b"],
    })
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["dest_dir"] == str(isolated_queue.final_audiobooks_dir / "Author Name" / "Book Title")
    assert "/Music/Audiobooks" not in body["dest_dir"]
    assert scans == ["scan"]
    item = tq.get_item("abook")
    assert item["status"] == "moved"
    assert item["final_destination_path"] == body["dest_dir"]
    assert item["audiobookshelf_scan"]["ok"] is True


def test_legacy_books_review_routes_mp3_payload_to_audiobooks(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "legacy_ebook_audio"
    _payload(root, "Bewitching Rhaego.mp3")
    _entry("legacy_audio", root, status="ready", category="ebooks", title="Bewitching Rhaego")

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "legacy_audio",
        "dest_type": "books",
        "title": "Bewitching Rhaego",
        "audiobook_author": "Victoria Aveline",
        "keep_files": ["Bewitching Rhaego.mp3"],
    })

    assert response.status_code == 200, response.text
    assert response.json()["dest_dir"] == str(isolated_queue.final_audiobooks_dir / "Victoria Aveline" / "Bewitching Rhaego")
    assert scans == ["scan"]


def test_queue_load_merges_duplicate_active_info_hash_rows(isolated_queue):
    root = isolated_queue.staging_base_dir / "shared"
    root.mkdir()
    _entry("original", root, status="ready", category="audiobooks", info_hash="samehash", created_at=10)
    duplicate = dict(tq._queue["original"])
    duplicate.update({"id": "duplicate", "category": "ebooks", "created_at": 20, "requested_by": "alex", "requested_by_users": ["alex"]})
    tq._queue["duplicate"] = duplicate
    tq._order.insert(0, "duplicate")
    tq._save_sync()
    tq._queue = {}
    tq._order = []
    tq._history = {}
    tq._history_order = []
    tq._btih_index = {}

    tq.load()

    assert tq.get_item("duplicate") is None
    assert tq.get_item("original")["category"] == "audiobooks"
    assert tq._btih_index["samehash"] == "original"


def test_audiobookshelf_scan_failure_preserves_moved_status(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)

    async def failed_scan():
        scans.append("scan")
        return {"ok": False, "status": 503, "error": "scan request failed"}

    monkeypatch.setattr(torrents.audiobookshelf, "scan_library", failed_scan)
    root = isolated_queue.staging_base_dir / "abook_fail_Title"
    _payload(root, "book.m4b")
    _entry("abook_fail", root, status="ready", category="audiobooks", title="Book Title")

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "abook_fail",
        "dest_type": "audiobooks",
        "title": "Book Title",
        "keep_files": ["book.m4b"],
    })
    assert res.status_code == 200, res.text
    item = tq.get_item("abook_fail")
    assert item["status"] == "moved"
    assert item["audiobookshelf_scan_warning"] == "Audiobook moved successfully, but Audiobookshelf scan failed."
    assert res.json()["warning"] == "Audiobook moved successfully, but Audiobookshelf scan failed."


def test_retry_audiobookshelf_scan_without_moving_files(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "moved_abook"
    _entry(
        "moved_abook",
        root,
        status="moved",
        category="audiobooks",
        final_destination_path=str(isolated_queue.final_audiobooks_dir / "Author" / "Book"),
    )
    res = TestClient(app).post("/api/v1/torrents/queue/moved_abook/audiobookshelf/scan")
    assert res.status_code == 200, res.text
    assert scans == ["scan"]
    assert tq.get_item("moved_abook")["audiobookshelf_scan"]["ok"] is True


def test_non_audiobook_move_does_not_trigger_audiobookshelf_scan(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "movie_Title"
    _payload(root, "movie.mkv")
    _entry("movie", root, status="ready", category="movies", title="Movie Title")
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "movie",
        "dest_type": "movies",
        "title": "Movie Title",
        "keep_files": ["movie.mkv"],
    })
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["item"]["id"] == "movie"
    assert body["item"]["status"] == "moved"
    assert scans == []


def test_movie_move_splits_year_out_of_title(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "movie_Year"
    _payload(root, "movie.mkv")
    _entry("movie_year", root, status="ready", category="movies", title="Example Movie 2026")
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "movie_year",
        "dest_type": "movies",
        "title": "Example Movie 2026",
        "keep_files": ["movie.mkv"],
    })
    assert res.status_code == 200, res.text
    body = res.json()
    expected = isolated_queue.final_movies_dir / "Example Movie (2026)"
    assert body["dest_dir"] == str(expected)
    assert (expected / "Example Movie (2026).mkv").is_file()


def test_tv_move_splits_year_out_of_show_title(isolated_queue, monkeypatch):
    scans = []
    app = _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / "show_Year"
    _payload(root, "Example.Show.S01E01.mkv")
    _entry("show_year", root, status="ready", category="tv", title="Example Show 2026")
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "show_year",
        "dest_type": "tv",
        "title": "Example Show 2026",
        "season": 1,
        "keep_files": ["Example.Show.S01E01.mkv"],
    })
    assert res.status_code == 200, res.text
    body = res.json()
    expected = isolated_queue.final_tv_dir / "Example Show (2026)"
    assert body["dest_dir"] == str(expected)
    assert (expected / "Season 01" / "Example Show S01E01.mkv").is_file()


def test_exact_episode_move_rejects_wrong_downloaded_episode(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "wrong_episode"
    payload = _payload(root, "The.Pitt.S02E01.1080p.WEB.mkv")
    _entry(
        "wrong_episode",
        root,
        status="ready",
        category="tv",
        title="The Pitt S02E03",
        requested_season=2,
        requested_episode=3,
    )

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "wrong_episode",
        "dest_type": "tv",
        "title": "The Pitt",
        "season": 2,
        "tv_auto_split": True,
        "keep_files": [payload.name],
    })

    assert response.status_code == 409
    assert "Downloaded payload is S02E01" in response.json()["detail"]
    assert "request is for S02E03" in response.json()["detail"]
    assert payload.is_file()
    assert tq.get_item("wrong_episode")["status"] == "ready"


def test_exact_episode_move_accepts_matching_download(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "correct_episode"
    payload = _payload(root, "The.Pitt.S02E03.1080p.WEB.mkv")
    _entry(
        "correct_episode",
        root,
        status="ready",
        category="tv",
        title="The Pitt S02E03",
        requested_season=2,
        requested_episode=3,
    )
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "correct_episode",
        "dest_type": "tv",
        "title": "The Pitt",
        "season": 2,
        "tv_auto_split": True,
        "keep_files": [payload.name],
    })

    assert response.status_code == 200, response.text
    expected = isolated_queue.final_tv_dir / "The Pitt" / "Season 02" / "The Pitt S02E03.mkv"
    assert expected.is_file()


def test_prepare_prefers_tv_when_movie_category_contains_episode_marker(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "episode_Title"
    _payload(root, "Example.Show.S01E09.mkv")
    _entry("episode_title", root, status="ready", category="movies", title="Example Show S01E09")

    async def fake_search_tv(query):
        assert query == "Example Show"
        return [{"id": 7, "name": "Example Show", "first_air_date": "2020-01-01"}], "ok"

    monkeypatch.setattr(torrents.tmdb, "search_tv", fake_search_tv)

    res = TestClient(app).get("/api/v1/torrents/prepare/episode_title")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["category"] == "tv"
    assert body["suggested_dest"] == "tv"
    assert body["suggested"]["season"] == 1
    assert body["suggested_title"] == "Example Show"
    assert body["suggested_year"] == "2020"


def test_tv_import_uses_exact_show_and_writes_verified_metadata(isolated_queue, monkeypatch):
    from xml.etree import ElementTree

    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "gate-release"
    _payload(root, "Gate.S01E01v2.mkv")
    _entry("gate-series", root, status="ready", category="anime", title="Gate S01E01v2", media_title="Gate", media_year="2015")

    async def search(query):
        assert query == "Gate"
        return [
            {"id": 42509, "name": "Steins;Gate", "first_air_date": "2011-04-06"},
            {"id": 63663, "name": "Gate", "first_air_date": "2015-07-04"},
        ], "ok"

    async def details(kind, match_id):
        assert (kind, match_id) == ("tv", 63663)
        return {"id": 63663, "name": "Gate", "first_air_date": "2015-07-04"}, "ok"

    monkeypatch.setattr(torrents.tmdb, "search_tv", search)
    monkeypatch.setattr(torrents.tmdb, "details", details)
    client = TestClient(app)
    response = client.get("/api/v1/torrents/prepare/gate-series")
    assert response.status_code == 200
    prep = response.json()
    assert (prep["suggested_title"], prep["suggested_year"]) == ("Gate", "2015")
    assert prep["suggested"]["tmdb_id"] == 63663
    entry = tq.get_item("gate-series")
    assert torrents._auto_move_plan(entry, {**prep, "candidates": prep["candidates"][1:]})[0] is None
    plan, _ = torrents._auto_move_plan(entry, prep)
    assert (plan["title"], plan["year"], plan["tmdb_id"]) == ("Gate", 2015, 63663)
    response = client.post("/api/v1/torrents/process", json=plan)
    assert response.status_code == 200, response.text
    folder = isolated_queue.final_tv_dir / "Gate (2015)"
    assert (folder / "Season 01" / "Gate S01E01.mkv").is_file()
    nfo = ElementTree.parse(folder / "tvshow.nfo")
    assert nfo.findtext("title") == "Gate" and nfo.findtext("year") == "2015"
    assert nfo.findtext("uniqueid[@type='tmdb']") == "63663"


def test_prepare_audiobook_prefills_openlibrary_metadata(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "audiobook_Title"
    _payload(root, "chapter-01.mp3")
    _entry("audiobook_metadata", root, status="ready", category="audiobooks", title="Andy Weir - Project Hail Mary Unabridged MP3")

    async def fake_seed_search(kind, query, limit=6):
        assert kind == "audiobooks"
        assert "Project Hail Mary" in query
        return {"items": [{
            "id": "ol-project-hail-mary",
            "title": "Project Hail Mary",
            "author": "Andy Weir",
            "year": 2021,
            "isbn": "9780593135204",
            "coverUrl": "https://covers.openlibrary.org/b/id/1-M.jpg",
        }]}

    monkeypatch.setattr(torrents.book_recommendations, "seed_search", fake_seed_search)

    response = TestClient(app).get("/api/v1/torrents/prepare/audiobook_metadata")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["category"] == "audiobooks"
    assert body["suggested_dest"] == "audiobooks"
    assert body["suggested_title"] == "Project Hail Mary"
    assert body["suggested_author"] == "Andy Weir"
    assert body["suggested_year"] == 2021
    assert body["candidates"][0]["source"] == "openlibrary"


def test_prepare_audiobook_preserves_selected_catalog_identity_and_cover(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "selected_audiobook"
    _payload(root, "Part 01.m4b")
    _entry(
        "selected_audiobook", root, status="ready", category="audiobooks",
        title="Fourth.Wing.Unabridged.64kbps",
        media_title="Fourth Wing", media_author="Rebecca Yarros", media_year="2023",
        media_cover_url="https://books.google.com/books/content?id=fourth-wing&img=1",
    )

    async def no_catalog_match(kind, query, limit=6):
        assert query == "Fourth Wing Rebecca Yarros"
        return {"items": []}

    monkeypatch.setattr(torrents.book_recommendations, "seed_search", no_catalog_match)
    response = TestClient(app).get("/api/v1/torrents/prepare/selected_audiobook")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["suggested_title"] == "Fourth Wing"
    assert body["suggested_author"] == "Rebecca Yarros"
    assert body["suggested_year"] == "2023"
    assert body["suggested_cover_url"].startswith("https://books.google.com/")
    assert body["metadata_query"] == "Fourth Wing Rebecca Yarros"


def test_audiobook_catalog_cover_is_saved_for_audiobookshelf(tmp_path, monkeypatch):
    class FakeResponse:
        headers = {"content-type": "image/jpeg"}
        content = b"\xff\xd8" + (b"cover" * 100)

        def raise_for_status(self):
            return None

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def get(self, *args, **kwargs):
            return FakeResponse()

    monkeypatch.setattr(torrents.httpx, "AsyncClient", FakeClient)
    saved = asyncio.run(torrents._save_audiobook_cover(
        "https://books.google.com/books/content?id=fourth-wing&img=1",
        tmp_path / "Rebecca Yarros" / "Fourth Wing",
    ))
    assert Path(saved).name == "cover.jpg"
    assert Path(saved).read_bytes().startswith(b"\xff\xd8")


def test_prepare_ebook_prefills_catalog_metadata_and_excludes_release_notes(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "ebook_Title"
    _payload(root, "The Pier Falls_ And Other Stories by Mark Haddon.epub")
    _payload(root, "free audiobook version.txt")
    _entry(
        "ebook_metadata",
        root,
        status="ready",
        category="ebooks",
        title="The Pier Falls: And Other Stories by Mark Haddon EPUB",
    )

    async def fake_seed_search(kind, query, limit=8):
        assert kind == "books"
        assert query == "The Pier Falls: And Other Stories Mark Haddon"
        return {"items": [{
            "id": "ol-the-pier-falls",
            "title": "The Pier Falls",
            "author": "Mark Haddon",
            "year": 2016,
            "isbn": "9780385544310",
            "coverUrl": "https://covers.openlibrary.org/b/id/8286964-M.jpg",
        }]}

    async def fake_find_cover(title, author="", isbn=""):
        assert (title, author) == ("The Pier Falls", "Mark Haddon")
        return "https://books.google.com/books/content?id=pier-falls&img=1"

    monkeypatch.setattr(torrents.book_recommendations, "seed_search", fake_seed_search)
    monkeypatch.setattr(torrents.book_recommendations, "find_cover", fake_find_cover)

    response = TestClient(app).get("/api/v1/torrents/prepare/ebook_metadata")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["category"] == "books"
    assert body["suggested_dest"] == "books"
    assert body["suggested_title"] == "The Pier Falls"
    assert body["suggested_author"] == "Mark Haddon"
    assert body["suggested_year"] == 2016
    assert body["suggested_isbn"] == "9780385544310"
    assert body["suggested_cover_url"].startswith("https://books.google.com/")
    assert body["metadata_provider"] == "Open Library metadata + Google Books cover"
    actions = {row["name"]: row["default_action"] for row in body["files"]}
    assert actions["The Pier Falls_ And Other Stories by Mark Haddon.epub"] == "keep"
    assert actions["free audiobook version.txt"] == "delete"


def test_prepare_detects_generic_audio_payload_as_audiobook_from_metadata(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "generic_audio_Title"
    _payload(root, "Part 01.mp3")
    _payload(root, "Part 02.mp3")
    _entry("generic_audiobook", root, status="ready", category="all", title="Andy Weir Project Hail Mary Unabridged")

    async def fake_seed_search(kind, query, limit=6):
        return {"items": [{"id": "ol-1", "title": "Project Hail Mary", "author": "Andy Weir", "year": 2021}]}

    monkeypatch.setattr(torrents.book_recommendations, "seed_search", fake_seed_search)

    response = TestClient(app).get("/api/v1/torrents/prepare/generic_audiobook")
    assert response.status_code == 200, response.text
    assert response.json()["suggested_dest"] == "audiobooks"
    assert response.json()["suggested_author"] == "Andy Weir"


def test_tv_move_renames_garbage_prefixed_episode_to_canonical_name(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "garbage_Title"
    _payload(root, "jibsadfjbnsajibf.S09E01.sjnwfjsk.mkv")
    _entry("garbage_ep", root, status="ready", category="tv", title="Real Show S09E01")
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "garbage_ep",
        "dest_type": "tv",
        "title": "Real Show",
        "year": 2018,
        "season": 9,
        "keep_files": ["jibsadfjbnsajibf.S09E01.sjnwfjsk.mkv"],
    })
    assert res.status_code == 200, res.text
    expected = isolated_queue.final_tv_dir / "Real Show (2018)" / "Season 09" / "Real Show S09E01.mkv"
    assert expected.is_file()


def test_tv_move_renames_single_unmarked_video_from_torrent_episode_marker(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "single_Title"
    _payload(root, "_info.mkv")
    _entry("single_ep", root, status="ready", category="tv", title="Real Show S09E05")
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0, True))

    res = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "single_ep",
        "dest_type": "tv",
        "title": "Real Show",
        "year": 2018,
        "season": 1,
        "keep_files": ["_info.mkv"],
    })
    assert res.status_code == 200, res.text
    expected = isolated_queue.final_tv_dir / "Real Show (2018)" / "Season 09" / "Real Show S09E05.mkv"
    assert expected.is_file()


def test_title_year_split_does_not_strip_far_future_title_year():
    title, year = torrents._split_title_year("Blade Runner 2049", None)
    assert title == "Blade Runner 2049"
    assert year is None


def test_frontend_torrent_queue_uses_music_queue_card_pattern():
    repo = repo_root()
    html = (repo / "frontend/index.html").read_text()
    js = (repo / "frontend/js/views/queue.js").read_text()
    assert "mqGroup" in html
    assert "toggleTqSection" in html
    assert "torrentDetailRows" in js
    assert "mqDetailToggle" in html
    assert "health_reason" in html
    assert "visibility_label" in html
    assert "runTorrentSuggestedAction" in js
    assert "suggested_action_label" in js


def test_frontend_torrent_collapsed_rows_keep_technical_details_expanded():
    repo = repo_root()
    html = (repo / "frontend/index.html").read_text()
    js = (repo / "frontend/js/views/queue.js").read_text()
    collapsed_start = html.index('<div class="mqRowMeta">', html.index('groupedTorrent[section]'))
    collapsed_end = html.index('<div class="mqPreview tqDetails"', collapsed_start)
    collapsed = html[collapsed_start:collapsed_end]
    assert "torrentStatusLine(item)" in collapsed
    assert "torrentShowProgress(item)" in collapsed
    assert "torrentPathLine" not in collapsed
    assert "staging_dir" not in collapsed
    assert "download_dir" not in collapsed
    assert "info_hash" not in collapsed
    assert "Transmission ID" in js
    assert "Staging path" in js
    assert "Download directory" in js


def test_torrent_recommendations_filter_existing_jellyfin_titles(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_trending(media_type="all", time_window="week", limit=12):
        return [
            {"id": 1, "media_type": "movie", "title": "Already There", "release_date": "2025-01-01", "vote_average": 7.7},
            {"id": 2, "media_type": "movie", "title": "Missing Movie", "release_date": "2026-02-02", "vote_average": 8.1},
            {"id": 3, "media_type": "tv", "name": "Missing Show", "first_air_date": "2024-03-03", "vote_average": 7.2},
        ], "ok"

    async def fake_popular(media_type="movie", limit=12):
        if media_type == "tv":
            return [{"id": 4, "name": "Another Missing Show", "first_air_date": "2023-01-01"}], "ok"
        return [{"id": 5, "title": "Another Missing Movie", "release_date": "2022-01-01"}], "ok"

    async def fake_check_titles(titles):
        return {title: title.startswith("Already There") for title in titles}

    async def fake_refresh_library_cache():
        return None

    searched = []

    async def fake_perform_search(*args, **kwargs):
        searched.append(args)
        return {"results": []}

    monkeypatch.setattr(torrents.tmdb, "trending", fake_trending)
    monkeypatch.setattr(torrents.tmdb, "popular", fake_popular)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_cache", fake_refresh_library_cache)
    monkeypatch.setattr(torrents.jellyfin, "_LIBRARY_LAST_FETCH", time.time())
    monkeypatch.setattr(torrents, "_perform_search", fake_perform_search)
    torrents._RECOMMENDATIONS_CACHE["payload"] = None
    torrents._RECOMMENDATIONS_CACHE["ts"] = 0.0

    res = TestClient(app).get("/api/v1/torrents/recommendations?refresh=true")
    assert res.status_code == 200, res.text
    titles = [item["title"] for section in res.json()["sections"] for item in section["items"]]
    assert "Already There" not in titles
    assert "Missing Movie" in titles
    assert "Missing Show" in titles
    assert searched == []


def test_torrent_seed_recommendations_use_tmdb_without_provider_search(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])

    async def fake_related(media_type, tmdb_id, relation="recommendations", limit=16):
        assert media_type == "movie"
        assert tmdb_id == 42
        return [
            {"id": 9, "media_type": "movie", "title": "Seed Match", "release_date": "2024-01-01", "poster_path": "/poster.jpg"},
            {"id": 10, "media_type": "movie", "title": "Already In Jellyfin", "release_date": "2023-01-01"},
        ], "ok"

    async def fake_check_titles(titles):
        return {title: title.startswith("Already In Jellyfin") for title in titles}

    searched = []

    async def fake_perform_search(*args, **kwargs):
        searched.append(args)
        return {"results": []}

    monkeypatch.setattr(torrents.tmdb, "related", fake_related)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents, "_perform_search", fake_perform_search)

    res = TestClient(app).post("/api/v1/torrents/recommendations/seed", json={
        "seed": {"type": "movie", "tmdbId": 42, "title": "Source Movie"},
    })
    assert res.status_code == 200, res.text
    titles = [item["title"] for section in res.json()["sections"] for item in section["items"]]
    assert "Seed Match" in titles
    assert "Already In Jellyfin" not in titles
    assert searched == []


def test_torrent_recommendations_use_saved_lists(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    monkeypatch.setattr(torrents.user_lists, "list_items", lambda owner, kind, limit=20: [
        {"title": "Source Movie", "tmdbId": 42, "type": "movie"}
    ])

    async def fake_related(media_type, tmdb_id, relation="recommendations", limit=8):
        assert media_type == "movie"
        assert tmdb_id == 42
        return [
            {"id": 99, "media_type": "movie", "title": "Tailored Match", "release_date": "2025-01-01", "poster_path": "/poster.jpg"},
        ], "ok"

    async def fake_trending(media_type="all", time_window="week", limit=20):
        return [], "ok"

    async def fake_popular(media_type="movie", limit=16):
        return [], "ok"

    async def fake_check_titles(titles):
        return {title: False for title in titles}

    searched = []

    async def fake_perform_search(*args, **kwargs):
        searched.append(args)
        return {"results": []}

    monkeypatch.setattr(torrents.tmdb, "related", fake_related)
    monkeypatch.setattr(torrents.tmdb, "trending", fake_trending)
    monkeypatch.setattr(torrents.tmdb, "popular", fake_popular)
    monkeypatch.setattr(torrents.jellyfin, "check_titles", fake_check_titles)
    monkeypatch.setattr(torrents.jellyfin, "_LIBRARY_LAST_FETCH", time.time())
    monkeypatch.setattr(torrents, "_perform_search", fake_perform_search)
    torrents._RECOMMENDATIONS_CACHE.clear()

    res = TestClient(app).get("/api/v1/torrents/recommendations?refresh=true")
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["sections"][0]["title"] == "Based on Your Lists"
    assert body["sections"][0]["items"][0]["title"] == "Tailored Match"
    assert searched == []


def test_frontend_torrent_recommendations_contract():
    repo = repo_root()
    html = (repo / "frontend/index.html").read_text()
    js = (repo / "frontend/js/views/torrents.js").read_text()
    api = (repo / "frontend/js/api.js").read_text()
    assert "torrentRecommendations" in api
    assert "torrentRecommendationSeeds" in api
    assert "torrentRecommendationsFromSeed" in api
    assert "searchRecommendation(item)" in js
    assert "setSection(name)" in js
    assert "this.setSection('search')" in js
    assert "findSimilarFromSeedInput()" in js
    assert "selectTorrentSeed(seed)" in js
    assert "torrentResults')?.scrollIntoView" not in js
    assert "const recommendations = this._loadRecommendations(false)" in js
    assert "Alpine.nextTick(resolve)" in js
    assert "result?.item?.id" in js
    assert "this.category = 'all'" in js
    assert "tmdbId: item.tmdbId" in js and "type: item.type" in js
    assert "deleteReviewItem()" in js
    assert "torrentDelete(this.reviewItem.id)" in js
    assert "section in torrentRecommendations" not in html
    assert "torrentSeedSkeleton" in html
    css = (repo / "frontend/css/app.css").read_text()
    assert ".torrentSeedDropdown" in css and "position: absolute" in css
    assert ".torrentSeedButton" in css and "align-self: end" in css


def test_frontend_manual_torrent_selection_is_pinned_and_seasons_stay_authoritative():
    repo = repo_root()
    html = (repo / "frontend/index.html").read_text()
    js = (repo / "frontend/js/views/torrents.js").read_text()

    assert "manualTorrentSelectionKey" in js
    assert "Automatic searches will not replace it" in js
    assert "this.manualTorrentSelectionKey ? 'Download selected release' : 'Choose a release'" in js
    assert "mobileTorrentManualMode && !manualTorrentSelectionKey ? 'Choose a source below'" in html
    assert "torrentReleaseFacts()" in html
    assert "mobileTorrentManualMode && !manualTorrentSelectionKey" in html
    assert "torrentMobileSourceDownload" in html
    assert "torrentMobileDownloadSummaryTitle()" in html
    assert "torrentMobileSourceDownloadLabel()" in html
    assert "Download selected release" in js
    assert "if (this.manualTorrentSelectionKey) return 'Download selected'" in js
    assert "@click=\"setTorrentManualMode(false)\"" in html
    assert "if (!pinned && (options.replaceSelected" in js
    assert "const maxSeason = official || current" in js
    assert "if (maxSeason > this.torrentDetailSeasonCount)" not in js
    assert "torrentSubtitleLabel" in js
    assert "English subtitles indicated" in js


def test_auto_review_runs_on_the_server_not_in_the_browser():
    js = (repo_root() / "frontend/js/views/torrents.js").read_text()
    main = (repo_root() / "backend/app/main.py").read_text()

    # Moves used to happen only while someone had the Torrents tab open.
    assert "autoProcessSafeTorrentReviews" not in js
    assert "torrents_router.auto_move_loop()" in main


def test_torrent_recommendation_builds_are_shared(monkeypatch):
    calls = 0

    async def fake_build(refresh=False, owner=""):
        nonlocal calls
        calls += 1
        await asyncio.sleep(0.01)
        return {"owner": owner, "sections": []}

    monkeypatch.setattr(torrents, "_build_torrent_recommendations", fake_build)
    torrents._RECOMMENDATIONS_INFLIGHT.clear()

    async def run_requests():
        return await asyncio.gather(
            torrents._torrent_recommendations_payload(refresh=True, owner="same-user"),
            torrents._torrent_recommendations_payload(refresh=True, owner="same-user"),
            torrents._torrent_recommendations_payload(refresh=True, owner="same-user"),
        )

    results = asyncio.run(run_requests())
    assert calls == 1
    assert all(result["owner"] == "same-user" for result in results)
    assert torrents._RECOMMENDATIONS_INFLIGHT == {}


def _cross_device_replace(real_replace):
    import errno as _errno

    def replace(src, dst):
        if Path(src).name == "publisher.release.epub":
            raise OSError(_errno.EXDEV, "Invalid cross-device link")
        return real_replace(src, dst)
    return replace


def test_process_copies_across_filesystems_when_rename_fails(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "cross_device_ebook"
    _payload(root, "publisher.release.epub")
    _entry("cross_device_ebook", root, status="ready", category="ebooks", workflow_owner="books", book_auto_import=False)
    monkeypatch.setattr(torrents.os, "replace", _cross_device_replace(torrents.os.replace))

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "cross_device_ebook", "dest_type": "books", "title": "Piranesi", "year": 2020,
        "book_author": "Susanna Clarke", "keep_files": ["publisher.release.epub"],
    })

    assert response.status_code == 200, response.text
    expected = isolated_queue.final_books_dir / "Susanna Clarke" / "Piranesi (2020).epub"
    assert expected.read_bytes() == b"media"
    assert not (root / "publisher.release.epub").exists()
    assert not list(expected.parent.glob(".atrium-import-*.part"))


def test_process_keeps_staging_when_nothing_could_be_moved(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "stuck_ebook"
    _payload(root, "publisher.release.epub")
    _entry("stuck_ebook", root, status="ready", category="ebooks", workflow_owner="books", book_auto_import=False)

    def refuse(src, dst):
        raise PermissionError("read-only library")
    monkeypatch.setattr(torrents, "_move_file", refuse)

    response = TestClient(app).post("/api/v1/torrents/process", json={
        "id": "stuck_ebook", "dest_type": "books", "title": "Piranesi", "year": 2020,
        "book_author": "Susanna Clarke", "keep_files": ["publisher.release.epub"],
    })

    assert response.status_code == 500
    assert (root / "publisher.release.epub").exists()
    assert tq.get_item("stuck_ebook")["status"] == "ready"


def test_server_imports_titled_m4b_without_catalog_or_open_browser(isolated_queue, monkeypatch):
    scans = []
    _torrent_app(monkeypatch, isolated_queue, scans)
    root = isolated_queue.staging_base_dir / 'white-nights'
    _payload(root, 'White Nights - Fyodor Dostoyevsky.m4b')
    _payload(root, 'White Nights.jpg')
    title = 'White Nights - Fyodor Dostoevsky, Ronald Meyer (Translator)'
    _entry('white-nights', root, status='ready', category='audiobooks',
           title=title, media_title=title, workflow_owner='books', completed_at=time.time())
    async def no_metadata(*args, **kwargs):
        return [], 0.0
    monkeypatch.setattr(torrents, '_audiobook_metadata', no_metadata)
    monkeypatch.setattr(torrents, '_AUTO_MOVE_SKIPPED', {})
    assert torrents.awaiting_auto_move('white-nights') is True
    assert asyncio.run(torrents.auto_move_once()) == 1
    dest = isolated_queue.final_audiobooks_dir / 'White Nights'
    assert (dest / 'White Nights - Fyodor Dostoyevsky.m4b').read_bytes() == b'media'
    assert (dest / 'White Nights.jpg').exists()
    assert tq.get_item('white-nights')['status'] == 'moved'
    assert scans == ['scan']
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert scans == ['scan']


def test_server_book_plan_keeps_ambiguous_payloads_for_review():
    entry = {'id': 'book', 'category': 'audiobooks', 'title': 'White Nights - Fyodor Dostoevsky'}
    audio = {'rel': 'White Nights.m4b', 'ext': '.m4b', 'default_action': 'keep'}
    prep = {'suggested_dest': 'audiobooks', 'suggested_title': 'White Nights', 'files': [audio]}
    assert torrents._auto_move_plan(entry, prep)[0]
    for files in [
        [audio, {'rel': 'installer.exe', 'ext': '.exe', 'default_action': 'delete'}],
        [audio, {'rel': 'Other Book.m4b', 'ext': '.m4b'}],
        [{'rel': 'Different Title.m4b', 'ext': '.m4b'}],
        [{'rel': '01.mp3', 'ext': '.mp3'}],
    ]:
        body, reason = torrents._auto_move_plan(entry, {**prep, 'files': files})
        assert body is None and reason
    assert torrents._auto_move_plan({**entry, 'title': 'Complete works collection'}, prep)[0] is None
    # A known book can consist of numbered MP3 chapters; metadata still matters.
    chapters = [{'rel': f'{n:02}.mp3', 'ext': '.mp3'} for n in range(1, 4)]
    body, _ = torrents._auto_move_plan(entry, {**prep, 'files': chapters, 'suggested_author': 'Fyodor Dostoevsky'})
    assert body['keep_files'] == ['01.mp3', '02.mp3', '03.mp3']
    assert 'delivery_target' not in body


def test_server_book_import_records_specific_review_reason(isolated_queue, monkeypatch):
    _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / 'uncertain'
    _payload(root, '01.mp3')
    _entry('uncertain', root, status='ready', category='audiobooks', title='Unknown book', completed_at=time.time())
    async def no_metadata(*args, **kwargs):
        return [], 0.0
    monkeypatch.setattr(torrents, '_audiobook_metadata', no_metadata)
    monkeypatch.setattr(torrents, '_AUTO_MOVE_SKIPPED', {})
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert 'metadata' in torrents.auto_move_review_reason('uncertain')
    assert torrents.awaiting_auto_move('uncertain') is False
    assert 'metadata' in tq.get_item('uncertain')['status_message']
    assert (root / '01.mp3').exists()


def test_restart_reports_interrupted_move_and_preserves_partial_library_import(isolated_queue, monkeypatch):
    app = _torrent_app(monkeypatch, isolated_queue, [])
    root = isolated_queue.staging_base_dir / "interrupted"
    stranded = isolated_queue.staging_base_dir / "missing"
    _payload(root, "Fixture S01E02.mkv")
    _payload(isolated_queue.final_tv_dir, "Fixture S01E01.mkv")
    _entry("interrupted", root, status="ready", category="anime", title="Fixture S01", completed_at=time.time())
    _entry("missing", stranded, status="moving", category="anime", title="Missing", completed_at=time.time())
    first_episode = str(isolated_queue.final_tv_dir / "Fixture S01E01.mkv")

    async def restart():
        await tq.mark_moving("interrupted", 2)
        await tq.record_moved_file("interrupted", first_episode)
        assert tq.get_item("interrupted")["move_file_count"] == 1
        assert await tq.recover_interrupted_moves() == 2
        assert await tq.recover_interrupted_moves() == 0
        assert await torrents.auto_move_once() == 0

    asyncio.run(restart())
    with TestClient(app) as client:
        rows = {item["id"]: item for item in client.get("/api/v1/torrents/queue").json()["queue"]}
        partial = rows["interrupted"]
        assert partial["status"] == "ready_for_review"
        assert partial["payload_files"] == ["Fixture S01E02.mkv"]
        assert partial["moved_paths"] == [first_episode]
        assert partial["auto_move_pending"] is False
        assert "stopped before it finished" in partial["review_reason"]
        assert rows["missing"]["status"] == "staging_missing"
        _payload(stranded, "Fixture S01E03.mkv")
        assert client.post("/api/v1/torrents/queue/missing/retry").status_code == 200
        assert tq.get_item("missing")["status"] == "ready_for_review"
    assert Path(first_episode).is_file()
    assert (root / "Fixture S01E02.mkv").is_file()


def test_server_ebook_plan_preserves_deferred_delivery_and_rejects_multiple_editions():
    entry = {'id': 'ebook', 'category': 'books', 'kindle_requested': True}
    prep = {'suggested_dest': 'books', 'suggested_title': 'A Book', 'suggested_author': 'An Author',
            'files': [{'rel': 'Book.epub', 'ext': '.epub'}]}
    body, _ = torrents._auto_move_plan(entry, prep)
    assert body['book_author'] == 'An Author'
    assert body['keep_files'] == ['Book.epub']
    assert 'delivery_target' not in body
    prep['files'].append({'rel': 'Book.pdf', 'ext': '.pdf'})
    assert torrents._auto_move_plan(entry, prep)[0] is None


def test_payload_ready_wakes_importer_before_interval(isolated_queue, monkeypatch):
    root = isolated_queue.staging_base_dir / "quick_import"
    _entry("quick_import", root, status="downloading", category="movies", progress=99.0)

    async def run():
        monkeypatch.setattr(tq, "_import_ready", asyncio.Event())
        check = asyncio.create_task(tq.wait_for_import_ready(60))
        await asyncio.sleep(0)
        assert not check.done()
        await tq._update("quick_import", "ready", progress=100.0)
        await asyncio.wait_for(check, timeout=1)
        assert not tq._import_ready.is_set()

    asyncio.run(run())


@pytest.fixture
def anime_pack(monkeypatch, isolated_queue):
    _torrent_app(monkeypatch, isolated_queue, [])
    title = "Example Anime"

    async def search(query):
        return [{"id": 42, "name": title, "first_air_date": "2024-01-01"}], "ok"

    async def details(kind, match_id):
        return {"id": 42, "name": title, "first_air_date": "2024-01-01"}, "ok"

    async def season_details(match_id, season):
        return {"episodes": [{"episode_number": episode} for episode in range(1, 13)]}, "ok"

    async def episodes(*args, **kwargs):
        return {}

    monkeypatch.setattr(torrents.tmdb, "search_tv", search)
    monkeypatch.setattr(torrents.tmdb, "details", details)
    monkeypatch.setattr(torrents.tmdb, "season_details", season_details)
    monkeypatch.setattr(torrents.jellyfin, "series_episode_numbers", episodes)
    monkeypatch.setattr(torrents.jellyfin, "refresh_library_twice", lambda: asyncio.sleep(0))
    monkeypatch.setattr(torrents, "_AUTO_MOVE_SKIPPED", {})
    return title


def _stage_anime(settings, title, files, qid="anime-job", **kwargs):
    root = settings.staging_base_dir / qid
    for name in files:
        rel = Path(name)
        _payload(root / rel.parent, rel.name)
    _entry(qid, root, status="ready", category="anime", title=title, media_title=title,
           media_year="2024", info_hash=qid, **kwargs)
    return root


def test_anime_auto_move_places_common_names_into_matching_seasons(isolated_queue, anime_pack):
    title = anime_pack
    files = [
        "Season 01/[Fansub] Example Anime - 01v2 [1080p].mkv",
        "Season 01/02 – Next story.mp4",
        "Example Anime 2x03v2.mkv",
        "Example Anime S02E06-E07.mkv",
        "S02 [tmdbid-42]/Example_Anime_Episode_04v2.mkv",
        "Specials/Example Anime S00E01.mkv",
    ]
    _stage_anime(isolated_queue, title, files)

    assert asyncio.run(torrents.auto_move_once()) == 1
    series = isolated_queue.final_tv_dir / f"{title} (2024)"
    assert {p.relative_to(series).as_posix() for p in series.rglob("*") if p.suffix in {".mp4", ".mkv"}} == {
        f"Season 00/{title} S00E01.mkv", f"Season 01/{title} S01E01.mkv",
        f"Season 01/{title} S01E02.mp4", f"Season 02/{title} S02E03.mkv",
        f"Season 02/{title} S02E04.mkv", f"Season 02/{title} S02E06-E07.mkv",
    }


@pytest.mark.parametrize(("files", "requested_season", "reason"), [
    (["Season 01/Show S02E03.mkv"], 0, "season folder and filename disagree"),
    (["Season 01/Show 2x03.mkv"], 0, "season folder and filename disagree"),
    (["Show S01E03.mkv"], 2, "different season than the request"),
    (["Show S01E03.mkv", "Show S01E03v2.mp4"], 0, "Two files claim the same episode"),
    (["Show - 25.mkv"], 2, "may be absolute"),
    (["Season 02/Show - 25.mkv"], 2, "Could not verify the unqualified episode numbers"),
    (["Show S01E01E03.mkv"], 1, "nonconsecutive"),
    (["Show S01E01-E02.mkv", "Show S01E02.mkv"], 1, "Two files claim the same episode"),
])
def test_anime_auto_move_holds_conflicts_with_all_files_preserved(isolated_queue, anime_pack, files, requested_season, reason):
    root = _stage_anime(isolated_queue, anime_pack, files, requested_season=requested_season)
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert reason in torrents.auto_move_review_reason("anime-job")
    assert all((root / name).read_bytes() == b"media" for name in files)
    assert not isolated_queue.final_tv_dir.exists()


def test_anime_auto_move_holds_existing_episode_in_a_differently_named_file(isolated_queue, anime_pack):
    title = anime_pack
    # A legacy folder without a year and a double episode stored out of season.
    existing = _payload(isolated_queue.final_tv_dir / title / "Season 01", "legacy S02E03-E04.mp4")
    root = _stage_anime(isolated_queue, title, ["revised S02E04v2.mkv", "new S02E05.mkv"])
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert "Already in your library: S02E04" in torrents.auto_move_review_reason("anime-job")
    assert existing.read_bytes() == b"media"
    assert (root / "revised S02E04v2.mkv").exists() and (root / "new S02E05.mkv").exists()
    assert not (isolated_queue.final_tv_dir / f"{title} (2024)").exists()


def test_anime_auto_move_matches_existing_provider_tagged_series(isolated_queue, anime_pack):
    existing = _payload(isolated_queue.final_tv_dir / "Original series title [tmdbid-42]" / "Season 02", "02x03.mp4")
    root = _stage_anime(isolated_queue, anime_pack, ["localized S02E03.mkv"])
    assert asyncio.run(torrents.auto_move_once()) == 0
    assert "Already in your library: S02E03" in torrents.auto_move_review_reason("anime-job")
    assert (root / "localized S02E03.mkv").exists() and existing.exists()


def test_anime_import_rechecks_for_duplicates_between_simultaneous_jobs(isolated_queue, anime_pack):
    title = anime_pack
    paths = [
        _stage_anime(isolated_queue, title, [f"episode S02E03.{ext}"], qid=f"anime-{ext}")
        for ext in ("mkv", "mp4")
    ]

    async def move_both():
        return await asyncio.gather(*(
            torrents._process_guarded({
                "id": f"anime-{ext}", "dest_type": "tv", "title": title,
                "year": 2024, "season": 2, "tv_auto_split": True, "keep_files": [f"episode S02E03.{ext}"],
            }, {"sub": "tester"}) for ext in ("mkv", "mp4")
        ), return_exceptions=True)

    responses = asyncio.run(move_both())
    assert sorted(response.status_code for response in responses) == [200, 409]
    assert len(list(isolated_queue.final_tv_dir.rglob(f"{title} S02E03.*"))) == 1
    assert sum(path.exists() for path in paths) == 1
