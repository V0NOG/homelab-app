"""SQLite duplicate detection and master index management for music requests."""
import re
import sqlite3
import time
from pathlib import Path

from app.config import get_settings
from app.services.music.track_identity import canonicalize, clean_youtube_title

_AUDIO_EXTS = {".mp3", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wav", ".aiff"}


def _ensure_schema(db_path: Path) -> None:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("""
            CREATE TABLE IF NOT EXISTS tracks (
                canonical_track_key TEXT PRIMARY KEY,
                canonical_artist TEXT,
                canonical_title TEXT,
                canonical_version TEXT,
                path TEXT NOT NULL,
                source TEXT,
                added_at REAL
            )
        """)
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_tracks_artist_title "
            "ON tracks(canonical_artist, canonical_title)"
        )
        conn.execute("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)")
        conn.commit()
    finally:
        conn.close()


def duplicate_lookup(artist: str = '', title: str = '', raw: str = '') -> dict:
    """
    Returns dict with 'status' key:
      'exact_duplicate' — same canonical artist/title/version
      'possible_duplicate' — same base song, different version or title-only match
      'no_match'
    """
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"
    ident = canonicalize(artist=artist, title=title, raw=raw)

    if not db_path.exists():
        return {"status": "no_match", "identity": ident}

    try:
        conn = sqlite3.connect(str(db_path), timeout=5)
        try:
            row = conn.execute(
                "SELECT path, canonical_artist, canonical_title, canonical_version "
                "FROM tracks WHERE canonical_track_key=?",
                (ident["canonical_track_key"],)
            ).fetchone()
            if row:
                return {
                    "status": "exact_duplicate", "identity": ident,
                    "matched_path": row[0], "matched_artist": row[1],
                    "matched_title": row[2], "matched_version": row[3],
                    "reason": "Same canonical artist/title/version",
                }

            row = conn.execute(
                "SELECT path, canonical_artist, canonical_title, canonical_version "
                "FROM tracks WHERE canonical_artist=? AND canonical_title=? LIMIT 1",
                (ident["canonical_artist"], ident["canonical_title"])
            ).fetchone()
            if row:
                return {
                    "status": "possible_duplicate", "identity": ident,
                    "matched_path": row[0], "matched_artist": row[1],
                    "matched_title": row[2], "matched_version": row[3],
                    "reason": "Same base song, different version",
                }

            # Fuzzy: title-only match for tracks with no stored artist (e.g. "NA - Title" files)
            if ident["canonical_title"]:
                row = conn.execute(
                    "SELECT path, canonical_artist, canonical_title, canonical_version "
                    "FROM tracks WHERE canonical_title=? LIMIT 1",
                    (ident["canonical_title"],)
                ).fetchone()
                if row and not row[1]:
                    return {
                        "status": "possible_duplicate", "identity": ident,
                        "matched_path": row[0], "matched_artist": row[1],
                        "matched_title": row[2], "matched_version": row[3],
                        "reason": "Title match (no artist data)",
                    }
        finally:
            conn.close()
    except Exception:
        pass

    return {"status": "no_match", "identity": ident}


def add_track(artist: str, title: str, path: str, source: str = "import") -> None:
    """Record a newly imported track in the master index."""
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"

    clean_t = clean_youtube_title(title) if title else title
    clean_a = clean_youtube_title(artist) if artist else artist
    ident = canonicalize(artist=clean_a, title=clean_t)

    if not ident["canonical_track_key"] or not path:
        return

    _ensure_schema(db_path)
    try:
        conn = sqlite3.connect(str(db_path), timeout=30)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute(
                "INSERT OR REPLACE INTO tracks("
                "canonical_track_key, canonical_artist, canonical_title, "
                "canonical_version, path, source, added_at"
                ") VALUES (?,?,?,?,?,?,?)",
                (
                    ident["canonical_track_key"], ident["canonical_artist"],
                    ident["canonical_title"], ident["canonical_version"],
                    path, source, time.time()
                )
            )
            conn.commit()
        finally:
            conn.close()
    except Exception:
        pass


def _parse_from_filename(p: Path) -> tuple[str, str]:
    """Extract (artist, title) from file path using name then folder hierarchy."""
    name = p.stem
    name = re.sub(r"^\d+\s+", "", name).strip()
    name_clean = re.sub(r"^(?:NA|N/A|Unknown)\s*-\s*", "", name, flags=re.IGNORECASE).strip()

    parts_split = re.split(r"\s+-\s+", name, maxsplit=1)
    if len(parts_split) == 2:
        a, t = parts_split[0].strip(), parts_split[1].strip()
        if a.lower() not in ("na", "n/a", "unknown", ""):
            return a, t

    skip = {
        "liked songs", "library", "jimd", "users", "music", "playlists",
        "mnt", "media", "disc 1", "disc 2", "cd1", "cd2", "",
    }
    ancestors = list(reversed(list(p.parts[:-1])))
    artist = ""
    for i, folder in enumerate(ancestors):
        if folder.lower() in skip:
            continue
        if i + 1 < len(ancestors) and ancestors[i + 1].lower() not in skip:
            artist = ancestors[i + 1]
        else:
            artist = folder
        break

    return artist, name_clean


def _scan_root(conn, root: Path, source: str) -> None:
    if not root.exists():
        return
    for p in root.rglob("*"):
        try:
            if not p.is_file() or p.suffix.lower() not in _AUDIO_EXTS:
                continue
            artist, title = _parse_from_filename(p)
            ident = canonicalize(
                artist=clean_youtube_title(artist),
                title=clean_youtube_title(title),
            )
            if not ident["canonical_track_key"]:
                continue
            conn.execute(
                "INSERT OR REPLACE INTO tracks("
                "canonical_track_key, canonical_artist, canonical_title, "
                "canonical_version, path, source, added_at"
                ") VALUES (?,?,?,?,?,?,?)",
                (
                    ident["canonical_track_key"], ident["canonical_artist"],
                    ident["canonical_title"], ident["canonical_version"],
                    str(p), source, time.time()
                )
            )
        except Exception:
            continue


def rebuild_index_if_needed(ttl_hours: float = 6.0) -> None:
    """Rescan music library directories into SQLite if TTL has expired."""
    settings = get_settings()
    db_path = settings.musicreq_base_dir / "master_index.sqlite"
    _ensure_schema(db_path)

    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        row = conn.execute("SELECT v FROM meta WHERE k='last_scan'").fetchone()
        if row:
            try:
                if (time.time() - float(row[0])) <= ttl_hours * 3600:
                    return
            except Exception:
                pass

        conn.execute("DELETE FROM tracks")
        conn.commit()

        _scan_root(conn, settings.final_music_dir, "library")
        if settings.user_media_root.exists():
            for user_dir in settings.user_media_root.iterdir():
                if user_dir.is_dir():
                    _scan_root(conn, user_dir, f"user:{user_dir.name}")

        conn.execute(
            "INSERT OR REPLACE INTO meta(k,v) VALUES('last_scan',?)",
            (str(time.time()),)
        )
        conn.commit()
    except Exception:
        pass
    finally:
        conn.close()
