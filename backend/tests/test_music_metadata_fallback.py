from app.services.music import tagger


def row(title='DARE', album='Demon Days', length=244307, artist='Gorillaz', date='2005-05-11'):
    return dict(trackName=title, collectionName=album, trackTimeMillis=length,
                artistName=artist, releaseDate=date)


def test_original_album_wins_over_compilation_for_same_audio():
    compilation = row(album='The Singles Collection', date='2001-01-01')
    match = tagger.select_itunes_recording([compilation, row()], 'Gorillaz', 'DARE', 244)
    assert match['album'] == 'Demon Days'


def test_radio_edit_groups_with_original_album_without_changing_recording():
    radio = row('DARE (Radio Edit)', 'The Singles Collection 2001-2011', 213173)
    match = tagger.select_itunes_recording([row(), radio], 'Gorillaz', 'DARE', 213)
    assert match['recording_title'] == 'DARE (Radio Edit)'
    assert match['album'] == 'Demon Days'
    assert match['duration_seconds'] == 213.173
    assert match['album_grouped'] is True
    assert tagger.select_itunes_recording([row()], 'Gorillaz', 'DARE', 213) is None


def test_remixes_live_and_other_artists_are_not_substituted():
    for candidate in [row(artist='Tribute Band'), row('DARE (Remix)', length=213000), row('DARE (Live)', length=213000)]:
        assert tagger.select_itunes_recording([candidate], 'Gorillaz', 'DARE', 213) is None
    assert tagger.select_itunes_recording([row()], 'Gorillaz', 'DARE (Radio Edit)', 244) is None


def test_feature_credit_is_not_a_different_recording():
    match = tagger.select_itunes_recording([row('DARE (feat. Shaun Ryder & Roses Gabor)')], 'Gorillaz', 'DARE', 244)
    assert match['album'] == 'Demon Days'


def test_firestarter_original_album_beats_earlier_singles_and_label_compilations():
    original = row('Firestarter', 'The Fat of the Land', 279800, 'The Prodigy', '1996-03-18')
    singles = row('Firestarter', 'Their Law the Singles 1990 - 2005', 279800, 'The Prodigy', '1996-03-17')
    various = {**row('Firestarter', 'PAY CLOSE ATTENTION: XL Recordings', 280547, 'The Prodigy', '1996-03-17'), 'collectionArtistName': 'Various Artists'}
    expanded = {**original, 'collectionName': 'The Fat of the Land (Expanded Edition)'}
    for candidates in [[singles, various, expanded, original], [various, original, singles]]:
        result = tagger.select_itunes_recording(candidates, 'The Prodigy', 'Firestarter', 279.84)
        assert result['album'] == 'The Fat of the Land'
        assert result['release_rank'] == 0


def test_small_duration_difference_still_prefers_original_artist_album():
    original = row('Firestarter', 'The Fat of the Land', 279800, 'The Prodigy', '1996-03-18')
    compilation = row('Firestarter', 'Their Law the Singles', 287000, 'The Prodigy', '1996-03-17')
    assert tagger.select_itunes_recording([compilation, original], 'The Prodigy', 'Firestarter', 287)['album'] == 'The Fat of the Land'


def test_explicit_radio_edit_keeps_version_but_uses_original_album():
    radio = row('DARE (Radio Edit)', 'DARE - Single', 213173)
    result = tagger.select_itunes_recording([radio, row()], 'Gorillaz', 'DARE (Radio Edit)', 213)
    assert result['album'] == 'Demon Days'
    assert result['recording_title'] == 'DARE (Radio Edit)'
    assert result['duration_seconds'] == 213.173


def test_remaster_qualifier_can_group_with_original_without_matching_live_or_remix():
    result = tagger.select_itunes_recording([row()], 'Gorillaz', 'DARE (2011 Remaster)', 247)
    assert result['album'] == 'Demon Days'
    assert result['recording_title'] == 'DARE (2011 Remaster)'
    assert tagger.select_itunes_recording([row()], 'Gorillaz', 'DARE (Live)', 244) is None


def test_compilation_artist_id_is_respected_even_without_artist_name():
    other = {**row(album='Festival 2005'), 'artistId': 1, 'collectionArtistId': 2}
    assert tagger.select_itunes_recording([other], 'Gorillaz', 'DARE', 244)['release_rank'] == 2


def test_original_preference_overrides_single_hint_in_musicbrainz():
    from test_music_duplicate_guard import _catalog_recording
    recording = _catalog_recording('firestarter', 'The Prodigy', 'Firestarter', 279, 'Firestarter')
    recording['releases'][0]['release-group']['primary-type'] = 'Single'
    album = _catalog_recording('firestarter', 'The Prodigy', 'Firestarter', 282, 'The Fat of the Land')
    result = tagger.select_recording([recording, album], 'The Prodigy', 'Firestarter', 'Firestarter', 279, prefer_original=True)
    assert result['album'] == 'The Fat of the Land'


import pytest


@pytest.mark.asyncio
async def test_import_replaces_provider_compilation_hint_and_reuses_original_album(tmp_path, monkeypatch):
    from mutagen.id3 import ID3, TIT2, TPE1
    from app.services.music import album_groups

    def track(name, album):
        path = tmp_path / name
        path.write_bytes((bytes.fromhex('fffb9064') + bytes(413)) * 4)
        tags = ID3()
        tags.add(TIT2(encoding=3, text=path.stem))
        tags.add(TPE1(encoding=3, text='The Prodigy'))
        tags.save(path)
        album_groups.write(path, album)
        return path

    original = album_groups.AlbumTags('The Fat of the Land', 'The Prodigy', release_date='1997')
    compilation = album_groups.AlbumTags('Their Law the Singles', 'The Prodigy', release_date='2005')
    track('Breathe.mp3', original)
    track('Other compilation track.mp3', compilation)
    incoming = track('Firestarter.mp3', compilation)

    async def catalog(*args, **kwargs):
        assert kwargs['prefer_original'] is True
        return dict(artist='The Prodigy', recording_title='Firestarter', album='The Fat of the Land',
                    album_artist='The Prodigy', recording_mbid='', release_mbid='', release_rank=0)

    async def art(*args, **kwargs):
        return None

    async def fallback_art(*args, **kwargs):
        return None, ''

    from app.services.music import hires_art
    monkeypatch.setattr(tagger, '_mb_lookup', catalog)
    monkeypatch.setattr(hires_art, 'album_art', art)
    monkeypatch.setattr(tagger, '_itunes_lookup_artwork', fallback_art)
    result = await tagger.prepare_youtube_audio(incoming, artist='The Prodigy', title='Firestarter',
                                               album='Their Law the Singles', album_library=album_groups.AlbumIndex(tmp_path))
    assert result['album'] == 'The Fat of the Land'
    assert album_groups.read(incoming) == original


@pytest.mark.asyncio
async def test_youtube_import_rejects_old_manual_artist_hint_and_matches_deezer(tmp_path, monkeypatch):
    from mutagen.id3 import ID3, TALB, TIT2, TPE1
    from app.services.music import catalog

    incoming = tmp_path / "Things We Never Did.mp3"
    incoming.write_bytes((bytes.fromhex("fffb9064") + bytes(413)) * 4)
    tags = ID3()
    tags.add(TPE1(encoding=3, text="Sad Lovers & Giants - Topic"))
    tags.add(TIT2(encoding=3, text="Things We Never Did"))
    tags.add(TALB(encoding=3, text="Epic Garden Music"))
    tags.save(incoming)

    async def unavailable(*args, **kwargs):
        return None

    async def deezer(_client, query, limit):
        assert query == "Sad Lovers & Giants Things We Never Did"
        artist = {"name": "Sad Lovers & Giants"}
        return [
            {"title": "Things We Never Did", "duration": 220, "artist": artist,
             "album": {"title": "Unrelated Release"}},
            {"title": "Things We Never Did (2016 Remix)", "duration": 248, "artist": artist,
             "album": {"title": "Remix Album"}},
            {"title": "Things We Never Did", "duration": 248, "artist": artist,
             "album": {"title": "Epic Garden Music", "cover_xl": "https://cdn.dzcdn.net/album.jpg"}},
        ]

    async def artwork(match):
        assert match["artwork_url"] == "https://cdn.dzcdn.net/album.jpg"
        assert match["match_kind"] == "deezer"
        return b"\xff\xd8verified-cover"

    monkeypatch.setattr(tagger, "_duration", lambda _path: 248.56)
    monkeypatch.setattr(tagger, "_mb_lookup", unavailable)
    monkeypatch.setattr(tagger, "_itunes_metadata", unavailable)
    monkeypatch.setattr(catalog, "deezer_rows", deezer)
    monkeypatch.setattr(tagger, "recording_artwork", artwork)
    result = await tagger.prepare_youtube_audio(
        incoming, artist="things we never did sad lovers & giant", title="Things We Never Did",
    )
    assert result["artwork"]
    assert tagger._read_audio_metadata(incoming) == {
        "artist": "Sad Lovers & Giants", "title": "Things We Never Did", "album": "Epic Garden Music",
    }
