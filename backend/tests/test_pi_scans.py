import os
import asyncio
import threading
from pathlib import Path
from types import SimpleNamespace
from app.services.media import library_scan as lib
from app.routers import services as svc


def test_ties_and_limit(tmp_path):
    for name in ['z.pdf', 'a.epub', 'b.PDF', 'x.jpg']:
        file = tmp_path / name
        file.write_bytes(b'abc')
        os.utime(file, (100, 100))
    (tmp_path / 'folder.pdf').mkdir()
    order = [p.name for p in tmp_path.rglob('*') if p.is_file() and p.suffix != '.jpg']
    assert [x['filename'] for x in lib.recent_books(tmp_path, 2)] == order[:2]
    assert lib.recent_books(tmp_path, 0) == []


def test_visible_tracks(tmp_path, monkeypatch):
    for name in ['one.mp3', 'two.mp3', 'cover.jpg']:
        (tmp_path / name).write_bytes(b'abc')
    calls = []
    orig = Path.stat
    def stat(path, **kw):
        if path.is_relative_to(tmp_path) and path != tmp_path:
            calls.append(path.name)
        return orig(path, **kw)
    monkeypatch.setattr(Path, 'stat', stat)
    rows = lib.audiobook_library(tmp_path, visible_paths={'two.mp3'})
    assert len(rows) == 1 and rows[0]['size'] == 3
    assert calls == ['two.mp3']


def test_category_counts(tmp_path):
    sub = tmp_path / 'sub'
    sub.mkdir()
    (sub / 'one').write_bytes(b'123')
    (tmp_path / 'file').write_bytes(b'45')
    (tmp_path / 'link').symlink_to(sub)
    assert svc._category_stats(tmp_path) == (3, 1, 2, 5)


def test_refresh(tmp_path, monkeypatch):
    settings = SimpleNamespace(final_movies_dir=tmp_path, final_tv_dir=None,
        final_music_dir=None, final_audiobooks_dir=None, final_books_dir=None,
        staging_base_dir=tmp_path / 'missing', musicreq_base_dir=tmp_path)
    monkeypatch.setattr(svc, 'get_settings', lambda: settings)
    monkeypatch.setattr(svc, '_CATS_CACHE', None)
    monkeypatch.setattr(svc, '_CATS_CACHE_TIME', 0)
    main = threading.get_ident()
    orig = Path.exists
    def exists(path):
        if path == tmp_path:
            assert threading.get_ident() != main
        return orig(path)
    monkeypatch.setattr(Path, 'exists', exists)
    result = asyncio.run(svc._build_storage_categories())
    assert result['disk']['total_bytes'] > 0
    assert [r['exists'] for r in result['categories']] == [True] + [False]*5 + [True]
    assert svc._read_storage_cache() == result
