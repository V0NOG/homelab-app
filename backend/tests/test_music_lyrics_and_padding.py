from app.services.music import audio_padding, lyrics


def test_lyrics_match_the_recording_and_keep_plain_fallbacks():
    same = {"artistName": "Example Artist", "trackName": "Example Track", "albumName": "Album"}
    longer = {**same, "duration": 420, "syncedLyrics": "[00:02.50]Different performance"}
    same_length = {**same, "duration": 180, "syncedLyrics": "[00:08.1][00:12.100]Example line\n[00:05.00]First"}
    assert lyrics.select_lyrics([longer, same_length], "Example Artist", "Example Track", "Album", 180) == {
        "status": "synced", "lines": [
            {"time": 5, "text": "First"}, {"time": 8.1, "text": "Example line"}, {"time": 12.1, "text": "Example line"},
        ],
    }
    assert lyrics.select_lyrics([longer], "Example Artist", "Example Track", "Album", 180) == {"status": "missing"}
    plain = {**same_length, "syncedLyrics": "[ar:Example Artist]", "plainLyrics": "A line"}
    assert lyrics.select_lyrics([plain], "Example Artist", "Example Track", "Album", 180) == {"status": "plain", "text": "A line"}


def test_silence_has_to_reach_the_end_and_match_catalog_length(tmp_path, monkeypatch):
    from subprocess import CompletedProcess

    path = tmp_path / "Track.flac"
    monkeypatch.setattr(audio_padding.shutil, "which", lambda _: "/usr/bin/ffmpeg")
    monkeypatch.setattr(audio_padding.subprocess, "run", lambda *args, **kwargs:
                        CompletedProcess([], 0, stderr="silence_start: 43\nsilence_end: 85"))
    assert audio_padding.trailing_padding(path, 120) is None
    monkeypatch.setattr(audio_padding.subprocess, "run", lambda *args, **kwargs:
                        CompletedProcess([], 0, stderr="silence_start: 43\nsilence_end: 120"))
    assert audio_padding.trailing_padding(path, 120) == 43
    assert not audio_padding.trim_confirmed(path, 43, 70, lambda _: 43)


def test_navidrome_timestamped_lyrics_match_the_library_track():
    result = lyrics.library_lyrics({"lyricsList": {"structuredLyrics": [
        {"synced": False, "line": [{"value": "Plain version"}]},
        {"synced": True, "line": [{"start": 1500, "value": "Main version"}]},
        {"synced": True, "kind": "translation", "line": [{"start": 1500, "value": "Translation"}]},
    ]}})
    assert result == {"status": "synced", "lines": [{"time": 1.5, "text": "Main version"}]}


def test_lrc_service_failure_uses_plain_lyrics_fallback(monkeypatch):
    import asyncio
    import httpx

    requests = []

    async def fetch(_client, url, **kwargs):
        requests.append(url)
        if url == lyrics.SEARCH_URL:
            raise httpx.ConnectError("unavailable")
        return {"lyrics": "Fixture text"}

    monkeypatch.setattr(lyrics, "_fetch", fetch)
    assert asyncio.run(lyrics.lookup("Artist", "Artist - Song", "Album", 180)) == {
        "status": "plain", "text": "Fixture text",
    }
    assert requests == [lyrics.SEARCH_URL, "https://api.lyrics.ovh/v1/Artist/Song"]
