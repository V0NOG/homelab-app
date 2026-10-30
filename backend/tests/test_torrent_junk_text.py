from pathlib import Path

from app.routers import torrents


def _actions(tmp_path: Path, names: list[str]) -> dict[str, str]:
    for name in names:
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    return {f["rel"]: f["default_action"] for f in torrents._collect_files(tmp_path)}


def test_text_beside_video_is_junk(tmp_path):
    actions = _actions(tmp_path, [
        "Movie.2024.1080p.mkv",
        "Movie.2024.1080p.en.srt",
        "Downloaded From XYZ.txt",
        "Visit Site.html",
        "RARBG.com.url",
        "setup.exe",
    ])
    assert actions["Movie.2024.1080p.mkv"] == "keep"
    assert actions["Movie.2024.1080p.en.srt"] == "keep"
    assert actions["Downloaded From XYZ.txt"] == "delete"
    assert actions["Visit Site.html"] == "delete"
    assert actions["RARBG.com.url"] == "delete"
    assert actions["setup.exe"] == "delete"


def test_text_beside_music_and_ebook_is_junk(tmp_path):
    actions = _actions(tmp_path, ["Album/01 Song.flac", "Album/info.txt", "Book.epub", "readme.txt"])
    assert actions["Album/01 Song.flac"] == "keep"
    assert actions["Book.epub"] == "keep"
    assert actions["Album/info.txt"] == "delete"
    assert actions["readme.txt"] == "delete"


def test_text_only_release_is_still_a_book(tmp_path):
    actions = _actions(tmp_path, ["Pride and Prejudice.txt", "cover.jpg"])
    assert actions["Pride and Prejudice.txt"] == "keep"
