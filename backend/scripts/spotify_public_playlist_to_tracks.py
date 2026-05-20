import base64
import json
import os
import re
import sys
import time
import requests
from urllib.parse import urlparse

def extract_playlist_id(url: str) -> str:
    # Handles https://open.spotify.com/playlist/<ID>?...
    m = re.search(r"open\.spotify\.com/playlist/([a-zA-Z0-9]+)", url)
    if m:
        return m.group(1)
    # Handles spotify:playlist:<ID>
    m = re.search(r"spotify:playlist:([a-zA-Z0-9]+)", url)
    if m:
        return m.group(1)
    raise SystemExit("Could not parse playlist id from URL")

def get_client_credentials_token(client_id: str, client_secret: str) -> str:
    auth = base64.b64encode(f"{client_id}:{client_secret}".encode()).decode()
    r = requests.post(
        "https://accounts.spotify.com/api/token",
        headers={"Authorization": f"Basic {auth}"},
        data={"grant_type": "client_credentials"},
        timeout=30,
    )
    if r.status_code != 200:
        raise SystemExit(f"Token error: HTTP {r.status_code}: {r.text}")
    return r.json()["access_token"]

def spotify_get(url: str, token: str, params=None):
    r = requests.get(
        url,
        headers={"Authorization": f"Bearer {token}"},
        params=params or {},
        timeout=30,
    )
    return r

def main():
    if len(sys.argv) < 3:
        print("Usage: spotify_public_playlist_to_tracks.py <playlist_url> <cache_json_path>", file=sys.stderr)
        sys.exit(2)

    playlist_url = sys.argv[1]
    cache_path = sys.argv[2]

    client_id = os.getenv("SPOTIFY_CLIENT_ID") or os.getenv("SPOTIPY_CLIENT_ID")
    client_secret = os.getenv("SPOTIFY_CLIENT_SECRET") or os.getenv("SPOTIPY_CLIENT_SECRET")
    if not client_id or not client_secret:
        raise SystemExit("Missing SPOTIFY_CLIENT_ID/SPOTIFY_CLIENT_SECRET (or SPOTIPY_* fallback)")

    playlist_id = extract_playlist_id(playlist_url)
    token = get_client_credentials_token(client_id, client_secret)

    # Get playlist name
    p = spotify_get(f"https://api.spotify.com/v1/playlists/{playlist_id}", token, params={"fields": "name,tracks.total"})
    if p.status_code != 200:
        raise SystemExit(f"Spotify API error: HTTP {p.status_code}: {p.text}")
    playlist_name = p.json().get("name", f"spotify_{playlist_id}")

    tracks = []
    offset = 0
    limit = 100

    while True:
        r = spotify_get(
            f"https://api.spotify.com/v1/playlists/{playlist_id}/tracks",
            token,
            params={
                "limit": limit,
                "offset": offset,
                "fields": "items(track(name,artists(name))),next,total",
            },
        )

        if r.status_code == 429:
            retry_after = int(r.headers.get("Retry-After", "5"))
            time.sleep(retry_after)
            continue

        if r.status_code != 200:
            raise SystemExit(f"Spotify API error: HTTP {r.status_code}: {r.text}")

        data = r.json()
        for item in data.get("items", []):
            t = (item or {}).get("track") or {}
            name = t.get("name")
            artists = [a.get("name") for a in (t.get("artists") or []) if a.get("name")]
            if name and artists:
                tracks.append({"title": name, "artist": artists[0], "artists": artists})

        if not data.get("next"):
            break
        offset += limit

    out = {
        "source": "spotify_public_playlist",
        "playlist_id": playlist_id,
        "playlist_name": playlist_name,
        "track_count": len(tracks),
        "tracks": tracks,
        "fetched_at": time.time(),
    }

    os.makedirs(os.path.dirname(cache_path), exist_ok=True)
    with open(cache_path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)

    print(json.dumps(out, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    main()
