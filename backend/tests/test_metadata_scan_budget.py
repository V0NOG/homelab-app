import asyncio
from contextlib import closing
from pathlib import Path
import threading
import time
from types import SimpleNamespace

import pytest

from app.services.music import library_metadata as repair


@pytest.fixture
def library(tmp_path, monkeypatch):
    root = tmp_path / "music"
    root.mkdir()
    settings = SimpleNamespace(app_user_data_dir=tmp_path / "state", final_music_dir=root,
                               music_private_root=root / "private")
    monkeypatch.setattr(repair, "get_settings", lambda: settings)
    return root


@pytest.mark.asyncio
async def test_fresh_pass_stops_traversing_at_repair_budget(library, monkeypatch):
    paths = []
    for number in range(30):
        path = library / f"{number:03}.mp3"
        path.touch()
        paths.append(path)
    visited = []

    def files(root):
        for path in paths:
            visited.append(path)
            yield path

    monkeypatch.setattr(repair, "library_files", files)
    selected = [path async for _, path, _ in repair.pending_tracks(12)]
    assert selected == visited == paths[:12]


@pytest.mark.asyncio
async def test_completed_and_delayed_tracks_do_not_hide_later_work(library):
    with closing(repair.connect()) as db:
        for number in range(260):
            path = library / f"{number:03}.mp3"
            path.touch()
            status = "done" if number < 130 else "retry"
            db.execute("INSERT INTO tracks VALUES (?,?,?,?,?)",
                       (str(path), repair.revision(path), status, time.time() + 3600, "{}"))
        db.commit()
    changed = library / "010.mp3"
    changed.write_bytes(b"new revision")
    fresh = library / "999.mp3"
    fresh.touch()
    selected = [path async for _, path, _ in repair.pending_tracks(12)]
    assert selected == [changed, fresh]


@pytest.mark.asyncio
async def test_library_metadata_probes_run_off_event_loop(library, monkeypatch):
    path = library / "song.mp3"
    path.touch()
    loop_thread = threading.get_ident()
    original = Path.stat

    def stat(path, *args, **kwargs):
        if path.is_relative_to(library):
            assert threading.get_ident() != loop_thread
        return original(path, *args, **kwargs)

    async def enrich(*args):
        return {"status": "done", "updated": False}

    monkeypatch.setattr(Path, "stat", stat)
    monkeypatch.setattr(repair, "enrich", enrich)
    assert (await repair.sync_once(pause=0))["checked"] == 1
    assert (await repair.sync_once(pause=0))["checked"] == 0


@pytest.mark.asyncio
async def test_zero_budget_never_walks_media(library, monkeypatch):
    def unexpected():
        pytest.fail("No filesystem scan is needed for a zero repair budget")

    monkeypatch.setattr(repair, "roots", unexpected)
    assert await repair.sync_once(limit=0) == {"checked": 0, "updated": 0, "scan_requested": False}


@pytest.mark.asyncio
async def test_nested_roots_and_symlinks_are_not_scanned_twice(library, tmp_path):
    private = library / "private"
    private.mkdir()
    path = private / "song.mp3"
    path.touch()
    (library / "alias.mp3").symlink_to(path)
    (library / "alias-folder").symlink_to(private, target_is_directory=True)
    hidden = library / ".atrium-metadata-temporary"
    hidden.mkdir()
    (hidden / "copy.mp3").touch()
    selected = [candidate async for _, candidate, _ in repair.pending_tracks(12)]
    assert selected == [path]


@pytest.mark.asyncio
async def test_disappearing_or_unreadable_candidate_does_not_abort_scan(library, monkeypatch):
    missing, denied, valid = (library / name for name in ("missing.mp3", "denied.mp3", "valid.mp3"))
    valid.touch()
    original = repair.revision

    def revision(path):
        if path == denied:
            raise PermissionError()
        return original(path)

    monkeypatch.setattr(repair, "revision", revision)
    monkeypatch.setattr(repair, "library_files", lambda root: iter([missing, denied, valid]))
    selected = [path async for _, path, _ in repair.pending_tracks(12)]
    assert selected == [valid]


@pytest.mark.asyncio
async def test_cancellation_during_selection_never_starts_repair(library, monkeypatch):
    entered = threading.Event()
    release = threading.Event()

    def batch(paths, limit):
        entered.set()
        assert release.wait(5)
        return [], True

    async def unexpected(*args):
        pytest.fail("Cancelled selection must not begin a repair")

    monkeypatch.setattr(repair, "pending_batch", batch)
    monkeypatch.setattr(repair, "enrich", unexpected)
    task = asyncio.create_task(repair.sync_once())
    try:
        assert await asyncio.to_thread(entered.wait, 5)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    finally:
        release.set()
