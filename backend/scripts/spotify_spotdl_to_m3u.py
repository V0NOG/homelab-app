#!/usr/bin/env python3
import argparse
import json
import os
import shlex
import subprocess
import sys
from pathlib import Path

def run(cmd, check=True, capture=True, text=True):
    return subprocess.run(cmd, check=check, capture_output=capture, text=text)

def beet_find_path(beets_config: str, title: str, artists: list[str]) -> str | None:
    """
    Try to find a matching file path in beets by querying:
      artist:<artist> title:<title>
    Returns first match path or None.
    """
    # Try primary artist first, then others
    for artist in artists:
        # beets query syntax: artist:"X" title:"Y"
        query = [f'artist:{artist}', f'title:{title}']
        cmd = ["beet", "-c", beets_config, "ls", "-f", "$path"] + query
        try:
            p = run(cmd, check=False)
            if p.returncode == 0:
                out = (p.stdout or "").strip().splitlines()
                out = [x.strip() for x in out if x.strip()]
                if out:
                    return out[0]
        except Exception:
            continue
    return None

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spotdl-file", required=True, help="Input .spotdl file created by 'spotdl save'")
    ap.add_argument("--beets-config", required=True, help="Path to beets config.yaml")
    ap.add_argument("--out-m3u", required=True, help="Output .m3u8 path")
    ap.add_argument("--strict", action="store_true", help="Fail if any track cannot be matched")
    args = ap.parse_args()

    spotdl_path = Path(args.spotdl_file)
    out_path = Path(args.out_m3u)

    if not spotdl_path.exists():
        print(f"ERROR: spotdl file not found: {spotdl_path}", file=sys.stderr)
        sys.exit(2)

    data = json.loads(spotdl_path.read_text(encoding="utf-8"))

    # spotdl save can write either a dict or a list depending on version/settings.
    # We normalize to a list of track dicts.
    tracks = []
    if isinstance(data, list):
        tracks = data
    elif isinstance(data, dict):
        # common keys used by various spotdl outputs
        for k in ("songs", "tracks", "items"):
            if k in data and isinstance(data[k], list):
                tracks = data[k]
                break
        if not tracks:
            # maybe it's a single track dict
            tracks = [data]
    else:
        print("ERROR: Unrecognized .spotdl JSON structure", file=sys.stderr)
        sys.exit(2)

    matched = []
    missing = []

    for t in tracks:
        title = (t.get("name") or t.get("title") or "").strip()
        artists = t.get("artists") or t.get("artist") or []
        if isinstance(artists, str):
            artists = [artists]
        artists = [a.strip() for a in artists if isinstance(a, str) and a.strip()]

        if not title:
            continue

        path = beet_find_path(args.beets_config, title=title, artists=artists)
        if path:
            matched.append(path)
        else:
            missing.append({"title": title, "artists": artists})

    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Write M3U8 (UTF-8)
    lines = ["#EXTM3U"]
    for p in matched:
        # absolute paths are okay; relative is nicer but depends on your setup
        lines.append(p)

    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")

    # Write a companion "missing" report
    if missing:
        miss_path = out_path.with_suffix(out_path.suffix + ".missing.json")
        miss_path.write_text(json.dumps(missing, indent=2), encoding="utf-8")

    print(f"Matched: {len(matched)}")
    print(f"Missing: {len(missing)}")
    print(f"Wrote:   {out_path}")
    if missing:
        print(f"Missing report: {out_path.with_suffix(out_path.suffix + '.missing.json')}")

    if args.strict and missing:
        sys.exit(3)

if __name__ == "__main__":
    main()
