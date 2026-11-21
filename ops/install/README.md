# Install Atrium

One command takes a computer with Docker to a working PiMedia, with Jellyfin
(video), Navidrome (music), Audiobookshelf (audiobooks) and Transmission
(downloads) set up for you.

```sh
mkdir -p ~/pimedia-installer && docker run --rm ghcr.io/v0nog/pimedia installer \
  | tar -xz -C ~/pimedia-installer && ~/pimedia-installer/install.sh
```

That needs nothing but Docker. From a source checkout you can run
`./ops/install/install.sh` instead, and add `--build` to build PiMedia from
your copy of the code.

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

## Clean install on Raspberry Pi 5

Use 64-bit Raspberry Pi OS with Docker and Docker Compose. For the original
`pimedia-homelab` container, use the [in-place update](../pimedia/README.md)
to keep its existing data and integrations. If you used this installer before,
use the normal update command below.

To install Atrium on a new system alongside a media stack you already run,
mount and verify your NAS at `/mnt/media`, then run:

```sh
mkdir -p ~/pimedia-installer
docker run --pull always --rm ghcr.io/v0nog/pimedia installer | tar -xz -C ~/pimedia-installer
~/pimedia-installer/install.sh --media /mnt/media --existing jellyfin,navidrome,audiobookshelf,transmission
```

Include only the services that already run. For services on the other Pi, enter
their LAN addresses in setup. Use the hostname or LAN address of that host,
since `localhost` inside a clean-install Atrium container points to Atrium
itself.

## Options

| Flag | What it does |
|---|---|
| `--dir DIR` | Where PiMedia keeps settings and app data |
| `--media DIR` | Your media library, for example a NAS mount |
| `--existing jellyfin,navidrome` | Don't start these; the wizard asks for their addresses |
| `--yes` | Don't ask questions; use the defaults and flags |
| `--no-start` | Write the settings but don't start anything |
| `--build` | Build PiMedia from a source checkout instead of downloading it |

If a port is taken, the bundled service moves to the next free port.
PiMedia itself uses 8009.

## Updating

```sh
~/pimedia/install.sh
```

This downloads the latest PiMedia and the latest installer files, keeps
your secrets, your service choices and any lines you added to
`~/pimedia/.env`, and restarts the containers. From a source checkout, run
`git pull && ./ops/install/install.sh` instead.

## Publishing (maintainers)

Pushes to `main` run **Atrium checks** once. When checks pass, publish a release
by pushing a `v*` version tag on that commit, or manually run **Publish PiMedia
image** on `main` from GitHub Actions. The release verifies the checks for its
exact commit, then builds the Homeport APK and `ghcr.io/v0nog/pimedia` for amd64
and arm64. The image gets a commit tag and version tags when applicable. A
release of the current `main` also updates `latest` and `dad-stable`. Keep the
package **Public** in GitHub → Packages → pimedia → Package settings so people
outside the repository can pull it.

## Ports

| Service | Port |
|---|---|
| PiMedia | 8009 |
| Jellyfin | 8096 |
| Navidrome | 4533 |
| Audiobookshelf | 13378 |
| Transmission web UI | 127.0.0.1:9091 (this computer only) |
| BitTorrent peers | 51413 |


## Automatic personal music

The installer mounts `PrivateMusic` into Atrium and Navidrome and enables
`MUSIC_PRIVATE_ROOT`. Once the wizard has the Navidrome administrator connection,
creating a user also creates and links an isolated listening account and library.
New users are not granted the shared catalogue. Administrator playback uses a
separate non-admin listener. Existing shared music is copied only to an explicitly
configured `MUSIC_LEGACY_OWNER`; leave it blank on fresh installs.

For transferring the current Mac system to separate PiNAS and pimedia hosts,
use [the portable transfer guide](../portable/README.md).
