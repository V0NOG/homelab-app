# Install PiMedia

One command takes a computer with Docker to a working PiMedia, with Jellyfin
(video), Navidrome (music), Audiobookshelf (audiobooks) and Transmission
(downloads) set up for you.

```sh
git clone https://github.com/V0NOG/homelab-app.git
cd homelab-app
./ops/install/install.sh
```

The installer:

1. checks that Docker is installed and running, and tells you how to install
   it if it isn't
2. asks where to keep PiMedia's data (default `~/pimedia`) and your media
   (default `~/pimedia/media`), and creates the Movies, TV, Music,
   Audiobooks and Books folders
3. asks which services you already run, so it only starts the ones you need
4. generates every secret and saves them in `~/pimedia/.env` (readable only
   by you)
5. builds and starts the containers, then prints the address and a one-time
   **setup code**

Open the address on any device on your network and enter the code. The
setup wizard then:

- creates your admin account, which is used for Jellyfin, Navidrome and
  Audiobookshelf too
- adds the Movies, Shows and Music libraries
- connects music and audiobooks
- optionally saves a TMDB key for posters

If you lose the code, `docker logs pimedia` shows it again until setup is
finished.

## Options

| Flag | What it does |
|---|---|
| `--dir DIR` | Where PiMedia keeps settings and app data |
| `--media DIR` | Your media library, for example a NAS mount |
| `--existing jellyfin,navidrome` | Don't start these; the wizard asks for their addresses |
| `--yes` | Don't ask questions; use the defaults and flags |
| `--no-start` | Write the settings but don't start anything |

If a port is taken, the bundled service moves to the next free port.
PiMedia itself uses 8009.

## Updating

```sh
git pull
./ops/install/install.sh
```

Re-running keeps your secrets, your service choices and any lines you added
to `~/pimedia/.env`, then rebuilds and restarts the containers.

## Ports

| Service | Port |
|---|---|
| PiMedia | 8009 |
| Jellyfin | 8096 |
| Navidrome | 4533 |
| Audiobookshelf | 13378 |
| Transmission web UI | 127.0.0.1:9091 (this computer only) |
| BitTorrent peers | 51413 |
