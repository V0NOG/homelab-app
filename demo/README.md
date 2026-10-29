# PiMedia local demo

Run the complete PiMedia interface on a Mac while the homelab is offline:

```bash
./demo/start.sh
```

The browser opens at `http://127.0.0.1:8009` already signed in as a demo
administrator. The demo includes seeded movies and TV, torrents, download and
review queues, music and playlists, books and audiobooks, e-readers, manga,
files, users, storage, and service health.

Everything is fictional and stays in memory. Buttons are safe to press: demo
downloads and music requests appear in the queue, but no network provider,
NAS, Docker service, or local media file is touched. Stop it with `Ctrl-C`; the
temporary state disappears.

Options:

```bash
./demo/start.sh --port 8010 --no-open
python3 demo/server.py --host 0.0.0.0  # share on trusted local Wi-Fi
```

Binding to `0.0.0.0` makes the demo reachable by other devices on the same
network. Keep the default `127.0.0.1` when only this Mac needs access.
