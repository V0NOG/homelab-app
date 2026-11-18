import importlib.util
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace

import pytest

spec = importlib.util.spec_from_file_location('portable', Path(__file__).resolve().parents[2] / 'ops/portable/transfer.py')
portable = importlib.util.module_from_spec(spec)
spec.loader.exec_module(portable)


def test_source_package_includes_dirty_source_but_excludes_secrets(monkeypatch, tmp_path):
    repo = tmp_path / 'repo'
    files = ['backend/app.py', 'ops/mac/.env', 'mobile/signing.key', 'frontend/index.html', 'ops/portable/transfer.py']
    for name in files:
        p = repo / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text('current working copy')
    monkeypatch.setattr(portable, 'run', lambda *a, **kw: SimpleNamespace(stdout=('\0'.join(files)).encode()))
    target = portable.prepare(tmp_path / 'package', repo)
    assert (target / 'source/backend/app.py').read_text() == 'current working copy'
    assert not (target / 'source/ops/mac/.env').exists()
    assert not (target / 'source/mobile/signing.key').exists()
    with pytest.raises(ValueError): portable.prepare(target, repo)


def test_restore_refuses_incomplete_snapshot_and_unmounted_app_storage(tmp_path):
    (tmp_path / 'snapshot.json').write_text(json.dumps({'complete': False}))
    with pytest.raises(ValueError):
        portable.restore(tmp_path, tmp_path / 'dest', tmp_path / 'media', 'pinas.local', 'app', 1000, 1000)
    (tmp_path / 'snapshot.json').write_text(json.dumps({'version': 1, 'complete': True}))
    with pytest.raises(ValueError, match='Mount'):
        portable.restore(tmp_path, tmp_path / 'dest', tmp_path / 'media', 'pinas.local', 'app', 1000, 1000)
    assert not (tmp_path / 'dest').exists()


def test_export_restarts_every_stopped_service_after_copy_failure(monkeypatch, tmp_path):
    target = tmp_path / 'snapshot'
    target.mkdir()
    monkeypatch.setattr(portable, 'prepare', lambda *args: target)
    monkeypatch.setattr(portable, 'inspect', lambda name: {'Mounts': [{'Destination': '/data/user_data', 'Source': str(tmp_path)}],
        'Config': {'Env': ['POSTGRES_PASSWORD=private'], 'Image': 'immich:v3.1.0'}, 'State': {'Running': True}})
    calls = []
    monkeypatch.setattr(portable, 'run', lambda args, **kw: calls.append(args))
    def fail(*args): raise OSError('disk full')
    monkeypatch.setattr(portable, 'copy_tree', fail)
    with pytest.raises(OSError): portable.export(target)
    stopped = [args[-1] for args in calls if args[:2] == ['docker', 'stop']]
    started = [args[-1] for args in calls if args[:2] == ['docker', 'start']]
    assert started == list(reversed(stopped))
    assert not (target / 'snapshot.json').exists()


def test_env_preserves_backslashes_and_quotes_without_interpolation():
    assert portable.env_text({'SECRET': "test\\value'$literal"}) == "SECRET='test\\value\\'$literal'\n"


def test_snapshot_and_restore_preserve_shared_audio_without_linking_back_to_source(tmp_path):
    import os
    source = tmp_path / 'source'
    names = ['PrivateMusic/alice/song.flac', 'PrivateMusic/bob/song.flac', 'PrivateMusic/_recordings/source.flac']
    for name in names:
        path = source / name
        path.parent.mkdir(parents=True, exist_ok=True)
        if name == names[0]: path.write_bytes(b'audio')
        else: os.link(source / names[0], path)
    snapshot, restored = tmp_path / 'snapshot', tmp_path / 'restored'
    portable.copy_tree(source, snapshot)
    portable.copy_tree(snapshot, restored)
    for root in [snapshot, restored]:
        assert all((root / name).samefile(root / names[0]) for name in names)
        assert not (root / names[0]).samefile(source / names[0])
    assert not (restored / names[0]).samefile(snapshot / names[0])
