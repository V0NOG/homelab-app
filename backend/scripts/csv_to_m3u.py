#!/usr/bin/env python3
import csv
import sys
import subprocess
import os
from pathlib import Path

def die(msg: str, code: int = 1):
    print(msg, file=sys.stderr)
    sys.exit(code)

def norm(s: str) -> str:
    return (s or "").strip()

def beet_find_path(beets_config: str, artist: str, title: str) -> str:
    """
    Best-effort match in beets:
    - Try artist + title
    - Fallback to title only
    Returns first matching path or "".
    """
    def run(query: str) -> str:
        try:
            p = subprocess.run(
                ["beet", "-c", beets_config, "ls", "-f", "$path", query],
                capture_output=True,
                text=True,
                check=False,
                timeout=20,
            )
        except Exception:
            return ""
        if p.returncode != 0:
            return ""
        line = (p.stdout or "").splitlines()
        return line[0].strip() if line else ""

    # Quote-safe query construction (beets handles quotes in query)
    artist = norm(artist)
    title = norm(title)
    if artist and title:
        q = f'artist:"{artist}" title:"{title}"'
        out = run(q)
        if out:
            return out

    if title:
        out = run(f'title:"{title}"')
        if out:
            return out

    return ""

def to_navidrome_path(p: str) -> str:
    host_root = os.getenv("MUSICREQ_HOST_MUSIC_ROOT", "/mnt/music/Music").rstrip("/")
    nav_root = os.getenv("MUSICREQ_NAVIDROME_MUSIC_ROOT", "/music").rstrip("/")
    p = (p or "").strip()
    if p.startswith(host_root + "/"):
        return nav_root + p[len(host_root):]
    return p

def main():
    if len(sys.argv) < 3:
        die("Usage: csv_to_m3u.py <csv_path> <out_m3u8> [playlist_name]")

    csv_path = Path(sys.argv[1])
    out_m3u = Path(sys.argv[2])
    playlist_name = sys.argv[3] if len(sys.argv) > 3 else "Uploaded CSV Playlist"

    beets_config = "/home/von/.config/beets/config.yaml"

    if not csv_path.exists():
        die(f"CSV not found: {csv_path}")

    # Read CSV (handle UTF-8 BOM)
    rows = []
    with csv_path.open("r", encoding="utf-8-sig", errors="replace", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames:
            die("CSV has no header row.")
        for r in reader:
            rows.append(r)

    if not rows:
        die("CSV has no rows.")

    # Detect columns (Spotify-export style)
    # Required: Track Name, Artist Name(s)
    def pick_col(*names):
        cols = {c.strip(): c for c in (rows[0].keys() if rows else []) if c}
        for n in names:
            if n in cols:
                return cols[n]
        return ""

    col_title = pick_col("Track Name", "Title", "track_name")
    col_artist = pick_col("Artist Name(s)", "Artist", "artist")

    if not col_title:
        die("CSV missing 'Track Name' column.")
    if not col_artist:
        die("CSV missing 'Artist Name(s)' column.")

    matched = 0
    missed = 0

    lines = ["#EXTM3U", f"#PLAYLIST:{playlist_name}"]

    for r in rows:
        title = norm(r.get(col_title, ""))
        artist_raw = norm(r.get(col_artist, ""))

        # Spotify export uses ";" between artists sometimes
        artist = artist_raw.split(";")[0].strip() if artist_raw else ""

        if not title:
            missed += 1
            continue

        path = beet_find_path(beets_config, artist, title)
        if not path:
            missed += 1
            continue

        lines.append(to_navidrome_path(path))
        matched += 1

    out_m3u.parent.mkdir(parents=True, exist_ok=True)
    out_m3u.write_text("\n".join(lines) + "\n", encoding="utf-8")

    print(f"Wrote playlist: {out_m3u}", file=sys.stderr)
    print(f"Matched: {matched}  Missed: {missed}", file=sys.stderr)

    # Exit non-zero if nothing matched (so UI shows failure)
    if matched == 0:
        sys.exit(2)

if __name__ == "__main__":
    main()
