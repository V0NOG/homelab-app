import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import jwt
from app.routers import books
from app.services.media import audiobook_chapters as ch


def _tracks(*names):
    return [{"rel": f"Book/{n}", "filename": n, "size": 1, "mtime": 1} for n in names]


def test_single_m4b_uses_embedded_chapters_in_book_time():
    probes = [{"duration": 300.0, "title": "Alice", "chapters": [
        {"start": 0.0, "end": 100.0, "title": "Down the Rabbit-Hole"},
        {"start": 100.0, "end": 300.0, "title": "The Pool of Tears"},
    ]}]
    source, rows = ch._from_files(_tracks("alice.m4b"), probes)
    assert source == "embedded"
    assert [(r["title"], r["start"], r["end"], r["track_index"], r["track_start"]) for r in rows] == [
        ("Down the Rabbit-Hole", 0.0, 100.0, 0, 0.0),
        ("The Pool of Tears", 100.0, 300.0, 0, 100.0),
    ]


def test_folder_of_files_gets_one_chapter_per_file_with_offsets():
    probes = [{"duration": 60.0, "title": "", "chapters": []}, {"duration": 90.0, "title": "Part Two", "chapters": []}]
    source, rows = ch._from_files(_tracks("01_part_one.mp3", "02.mp3"), probes)
    assert source == "files"
    assert [(r["title"], r["start"], r["end"], r["track_index"]) for r in rows] == [
        ("01 part one", 0.0, 60.0, 0),
        ("Part Two", 60.0, 150.0, 1),
    ]


def test_multi_file_book_with_embedded_chapters_offsets_each_file():
    probes = [
        {"duration": 100.0, "title": "", "chapters": [{"start": 0, "end": 40, "title": "A"}, {"start": 40, "end": 100, "title": "B"}]},
        {"duration": 50.0, "title": "", "chapters": [{"start": 0, "end": 20, "title": "C"}, {"start": 20, "end": 50, "title": "D"}]},
    ]
    _, rows = ch._from_files(_tracks("1.m4b", "2.m4b"), probes)
    assert [(r["title"], r["start"], r["track_index"], r["track_start"]) for r in rows] == [
        ("A", 0, 0, 0), ("B", 40, 0, 40), ("C", 100, 1, 0), ("D", 120, 1, 20),
    ]


def test_audiobookshelf_chapters_map_onto_files():
    item = {"media": {"chapters": [
        {"start": 0, "end": 70, "title": "One"},
        {"start": 70, "end": 150, "title": "Two"},
    ], "tracks": []}}
    probes = [{"duration": 60.0}, {"duration": 90.0}]
    rows = ch._from_abs(item, _tracks("a.mp3", "b.mp3"), probes)
    assert [(r["title"], r["track_index"], r["track_start"]) for r in rows] == [("One", 0, 0.0), ("Two", 1, 10.0)]


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="needs ffmpeg")
def test_chapters_endpoint_reads_real_m4b(monkeypatch, tmp_path):
    root = tmp_path / "Audiobooks"
    book = root / "Lewis Carroll" / "Alice"
    book.mkdir(parents=True)
    meta = tmp_path / "meta.txt"
    meta.write_text(";FFMETADATA1\ntitle=Alice\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=2000\ntitle=Rabbit Hole\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=2000\nEND=4000\ntitle=Pool of Tears\n")
    out = book / "alice.m4b"
    subprocess.run(["ffmpeg", "-v", "quiet", "-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono",
                    "-i", str(meta), "-t", "4", "-map_metadata", "1", "-map_chapters", "1", "-c:a", "aac", "-f", "mp4", str(out)], check=True)

    settings = SimpleNamespace(final_audiobooks_dir=root, jwt_secret="t", jwt_expire_minutes=60,
                               audiobookshelf_url="", audiobookshelf_api_token="", audiobookshelf_library_id="")
    monkeypatch.setattr(jwt, "get_settings", lambda: settings)
    monkeypatch.setattr(books, "get_settings", lambda: settings)
    monkeypatch.setattr(ch, "get_settings", lambda: settings)
    from app.services.media import audiobookshelf
    monkeypatch.setattr(audiobookshelf, "get_settings", lambda: settings)
    ch._CACHE.clear()
    app = FastAPI()
    app.include_router(books.router, prefix="/api/v1/books")
    token = jwt.create_token({"sub": "listener", "jellyfin_id": "l-1", "role": "admin"})
    client = TestClient(app)

    r = client.get("/api/v1/books/audiobook-chapters", params={"id": "Lewis Carroll/Alice"}, headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200, r.text
    data = r.json()
    assert data["source"] == "embedded"
    assert [c["title"] for c in data["chapters"]] == ["Rabbit Hole", "Pool of Tears"]
    assert data["chapters"][1]["track_start"] == pytest.approx(2.0, abs=0.1)
    assert data["tracks"][0]["rel"] == "Lewis Carroll/Alice/alice.m4b"

    assert client.get("/api/v1/books/audiobook-chapters", params={"id": "../etc"}, headers={"Authorization": f"Bearer {token}"}).status_code in (400, 404)
    assert client.get("/api/v1/books/audiobook-chapters", params={"id": "Lewis Carroll/Alice"}).status_code == 401
