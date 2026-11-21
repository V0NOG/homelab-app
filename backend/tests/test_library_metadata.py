"""Real container tags survive provider outages; audio and peer files survive repair."""
import hashlib
import struct
import zlib
import os
import shutil
import subprocess
from types import SimpleNamespace

import pytest
from mutagen import File

from app.services.music import library_metadata as repair, tagger, hires_art
from app.services.media import navidrome


def png(size, color):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress((b'\0' + bytes(color) * size) * size)) + chunk(b'IEND', b'')


@pytest.fixture
def library(tmp_path, monkeypatch):
    root = tmp_path / 'Music'
    root.mkdir()
    settings = SimpleNamespace(app_user_data_dir=tmp_path / 'state', final_music_dir=root, music_private_root=None)
    monkeypatch.setattr(repair, 'get_settings', lambda: settings)
    monkeypatch.setattr(navidrome, 'get_settings', lambda: settings)
    monkeypatch.setattr(navidrome, '_COVER_DIRTY_UNTIL', 0.0)
    calls = []
    match = dict(artist='Test Artist', recording_title='Test Song', album='Test Album',
                 duration_seconds=2, genre='Electronic', track='3/12', disc='1/2', album_artist='Test Artist', release_date='2001-04-05', recording_mbid='recording-test', release_mbid='release-test')
    image = png(512, (0, 0, 255))
    async def lookup(*args, **kwargs):
        calls.append((args, kwargs))
        return dict(match)
    async def cover(*args, **kwargs):
        return image
    async def none(*args, **kwargs):
        return None
    scans = []
    async def scan():
        scans.append(True)
        return True
    monkeypatch.setattr(tagger, '_mb_lookup', lookup)
    monkeypatch.setattr(tagger, '_fetch_art', cover)
    monkeypatch.setattr(tagger, '_itunes_metadata', none)
    monkeypatch.setattr(tagger, '_deezer_metadata', none)
    monkeypatch.setattr(hires_art, 'album_art', none)
    monkeypatch.setattr(navidrome, 'start_scan', scan)
    return root, settings, calls, match, scans


def track(root, suffix='.mp3'):
    binary = shutil.which('ffmpeg')
    assert binary, 'Real audio verification needs ffmpeg'
    path = root / ('Test Artist - Test Song' + suffix)
    subprocess.run([binary, '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2',
                    '-metadata', 'artist=Test Artist', '-metadata', 'title=Test Song (Official Video)',
                    '-metadata', 'comment=Keep this custom note', str(path)], check=True, capture_output=True)
    return path


def pcm_digest(path):
    return subprocess.check_output([shutil.which('ffmpeg'), '-v', 'error', '-i', str(path), '-map', '0:a:0', '-f', 'hash', '-hash', 'sha256', '-']).strip()


@pytest.mark.asyncio
@pytest.mark.parametrize('suffix', ['.mp3', '.flac', '.m4a'])
async def test_catalogue_tags_and_art_are_embedded_and_audio_is_identical(library, suffix):
    root, settings, calls, match, scans = library
    path = track(root, suffix)
    original, sound = path.read_bytes(), pcm_digest(path)
    result = await repair.sync_once(pause=0)
    assert result == {'checked': 1, 'updated': 1, 'scan_requested': True}
    assert tagger._read_audio_metadata(path) == {'artist':'Test Artist', 'title':'Test Song', 'album':'Test Album'}
    assert tagger.has_embedded_cover(path)
    assert pcm_digest(path) == sound
    assert repair.content_matches(path, tagger._read_audio_metadata(path), match, None)
    assert b'Keep this custom note' in path.read_bytes()
    originals = list((settings.app_user_data_dir / '_system/music-metadata/originals').rglob('*.original'))
    assert len(originals) == 1 and originals[0].read_bytes() == original
    assert len(scans) == 1
    before = path.read_bytes()
    # No provider is consulted once the verified file revision has been saved.
    again = await repair.sync_once(pause=0)
    assert again['checked'] == 0 and len(calls) == 1 and len(scans) == 1
    assert path.read_bytes() == before
    # Simulate a browser/provider outage. The file itself remains authoritative.
    assert File(path).tags and tagger.has_embedded_cover(path)


@pytest.mark.asyncio
async def test_shared_files_use_copy_on_write_and_preserve_other_library(library, tmp_path):
    root, settings, *_ = library
    path = track(root)
    outside = tmp_path / 'other-user.mp3'
    os.link(path, outside)
    original = outside.read_bytes()
    assert (await repair.enrich(path, root))['updated']
    assert path.stat().st_ino != outside.stat().st_ino
    assert outside.read_bytes() == original
    assert not tagger.has_embedded_cover(outside)


@pytest.mark.asyncio
async def test_outage_does_not_mutate_files_and_is_retried_after_delay(library, monkeypatch):
    root, settings, calls, match, scans = library
    path = track(root)
    original = path.read_bytes()
    async def unavailable(*args, **kwargs):
        raise tagger.CatalogUnavailable('provider down')
    monkeypatch.setattr(tagger, '_mb_lookup', unavailable)
    assert (await repair.sync_once(pause=0))['updated'] == 0
    assert path.read_bytes() == original and not scans
    assert (await repair.sync_once(pause=0))['checked'] == 0
    assert not (repair.state_dir() / 'originals').exists()


@pytest.mark.asyncio
async def test_corrupt_or_unavailable_art_retains_existing_cover_and_does_not_rewrite_on_retry(library, monkeypatch):
    root, settings, *_ = library
    path = track(root)
    image = png(300, (255, 0, 0))
    assert tagger._embed(path, image)
    async def broken(*args, **kwargs): return b'<html>provider failed</html>'
    monkeypatch.setattr(tagger, '_fetch_art', broken)
    first = await repair.enrich(path, root)
    assert first['updated'] and first['status'] == 'retry'
    original_cover = File(path).tags.getall('APIC')[0].data
    revision = repair.revision(path)
    second = await repair.enrich(path, root)
    assert not second['updated'] and repair.revision(path) == revision
    assert File(path).tags.getall('APIC')[0].data == original_cover
    assert len(list((repair.state_dir() / 'originals').rglob('*.original'))) == 1


@pytest.mark.asyncio
async def test_conflicting_release_requires_review(library):
    root, *_ = library
    path = track(root)
    assert tagger._write_tags(path, '', '', 'Deluxe Live Edition')
    original = path.read_bytes()
    result = await repair.enrich(path, root)
    assert result['status'] == 'review' and path.read_bytes() == original


@pytest.mark.asyncio
async def test_concurrent_edit_and_symlinks_are_not_overwritten(library, monkeypatch, tmp_path):
    root, settings, calls, match, scans = library
    path = track(root)
    original = path.read_bytes()
    async def edited(*args, **kwargs):
        tagger._write_tags(path, '', 'User edited this title', '')
        return match
    monkeypatch.setattr(tagger, '_mb_lookup', edited)
    with pytest.raises(OSError, match='changed during'):
        await repair.enrich(path, root)
    assert tagger._read_audio_metadata(path)['title'] == 'User edited this title'
    link = root / 'linked.mp3'; link.symlink_to(path)
    nested = root / 'linked-folder'; nested.symlink_to(tmp_path, target_is_directory=True)
    assert list(repair.library_files(root)) == [path]
    assert not (repair.state_dir() / 'originals').exists()


@pytest.mark.asyncio
async def test_failed_scan_is_retried_even_when_no_files_need_repair(library, monkeypatch):
    root, settings, calls, match, scans = library
    track(root)
    async def failed(): return False
    monkeypatch.setattr(navidrome, 'start_scan', failed)
    assert not (await repair.sync_once(pause=0))['scan_requested']
    async def succeeded(): return True
    monkeypatch.setattr(navidrome, 'start_scan', succeeded)
    result = await repair.sync_once(pause=0)
    assert result['checked'] == 0 and result['scan_requested']


def test_cover_cache_is_invalidated_without_removing_unrelated_files(library):
    _, settings, *_ = library
    cache = settings.app_user_data_dir / 'cache/navidrome-covers-v1'; cache.mkdir(parents=True)
    (cache / 'old.img').write_bytes(b'old'); (cache / 'old.mime').write_text('image/jpeg')
    (cache / 'unrelated.txt').write_text('retain')
    navidrome._COVER_CACHE['old'] = (b'old', 'image/jpeg')
    navidrome._COVER_META['old'] = (0, {})
    navidrome.invalidate_cover_cache()
    assert not navidrome._COVER_CACHE and not navidrome._COVER_META
    assert not (cache / 'old.img').exists() and (cache / 'unrelated.txt').exists()


@pytest.mark.asyncio
async def test_unverified_duration_does_not_write(library):
    root, settings, calls, match, scans = library
    path = track(root)
    match['duration_seconds'] = 0
    original = path.read_bytes()
    result = await repair.enrich(path, root)
    assert result['status'] == 'review' and path.read_bytes() == original


@pytest.mark.asyncio
async def test_interrupted_write_keeps_scan_recovery_intent(library, monkeypatch):
    import asyncio
    root, *_ = library
    track(root)
    def interrupted(*args, **kwargs):
        raise asyncio.CancelledError()
    monkeypatch.setattr(repair, 'persist', interrupted)
    with pytest.raises(asyncio.CancelledError):
        await repair.sync_once(pause=0)
    # A restart still schedules a scan, even if no journal row was committed.
    result = await repair.sync_once(limit=0, pause=0)
    assert result['scan_requested']


@pytest.mark.asyncio
async def test_back_cover_is_preserved_when_front_cover_is_replaced(library):
    from mutagen.id3 import ID3, APIC
    root, *_ = library
    path = track(root)
    tags = ID3(path)
    back = png(300, (255, 0, 0))
    tags.add(APIC(encoding=3, mime='image/png', type=4, desc='Cover', data=back))
    tags.save(path)
    await repair.enrich(path, root)
    pictures = ID3(path).getall('APIC')
    assert any(pic.type == 4 and pic.data == back for pic in pictures)
    assert any(pic.type == 3 and pic.data != back for pic in pictures)


@pytest.mark.asyncio
async def test_background_worker_does_not_contact_providers_without_opt_in(library, monkeypatch):
    import asyncio
    calls = []
    async def wait(seconds):
        calls.append(seconds)
        if seconds == 60:
            raise asyncio.CancelledError()
    async def unexpected():
        pytest.fail('External repair must remain disabled until explicitly authorized')
    monkeypatch.setattr(repair.asyncio, 'sleep', wait)
    monkeypatch.setattr(repair, 'sync_once', unexpected)
    with pytest.raises(asyncio.CancelledError):
        await repair.sync_loop()
    assert calls == [15, 60]
