# Dad media server

This Compose project is the production-specific entry point for Dad's Debian
VM. It intentionally uses a local placeholder media directory until the NAS
has finished synchronizing and its NFS share is mounted at `/mnt/media`.

The completed stack contains PiMedia, Jellyfin, Transmission, Navidrome,
Audiobookshelf, and Immich. Application databases and caches stay under
`/srv/appdata` on the VM's SSD. Media and Immich uploads use the verified NAS
mounts under `/mnt`.

## Bootstrap

Clone the repository to `/srv/compose/media-stack/homelab-app`, create
`/srv/compose/media-stack/.env` from `env.example`, and generate independent
values for `JWT_SECRET` and `TORRENT_API_KEY`.

Start Jellyfin first and complete its setup wizard:

```bash
docker compose --env-file /srv/compose/media-stack/.env -f ops/dad/docker-compose.yml up -d jellyfin
```

After creating a Jellyfin API key and adding it to the environment file, start
PiMedia:

```bash
docker compose --env-file /srv/compose/media-stack/.env -f ops/dad/docker-compose.yml up -d --build pimedia
```

## NAS cutover

Only after `/mnt/media` is a verified NFS mount, set:

```text
MEDIA_HOST_PATH=/mnt/media
```

Then recreate the containers:

```bash
docker compose --env-file /srv/compose/media-stack/.env -f ops/dad/docker-compose.yml up -d --force-recreate
```

## Service ports

- PiMedia: `8009`
- Jellyfin: `8096`
- Navidrome: `4533`
- Audiobookshelf: `13378`
- Immich: `2283`

Transmission's RPC interface is intentionally available only to containers on
the Compose network. Its peer port `51413` is exposed for BitTorrent traffic.

## Service integrations

After creating the Navidrome administrator and the Audiobookshelf libraries,
run this interactively on Dad's VM:

```bash
/srv/compose/media-stack/homelab-app/ops/dad/configure-integrations.sh
```

The helper validates both local accounts, discovers the Audiobooks library ID,
updates the protected environment file without printing credentials, recreates
only PiMedia, and verifies its health endpoint.

## Updates

Dad's VM tracks the separate `dad-stable` branch rather than deploying an
untested commit directly. Every push to `main` starts the **Promote Dad
deployment** workflow automatically. The workflow runs the backend tests,
verifies that the Docker image builds, and advances `dad-stable` only when both
checks succeed. It can also be started manually from GitHub Actions if a rerun
is needed.

The VM checks that branch every 15 minutes. `update-pimedia.sh` builds the
promoted commit, checks `/health`, and rolls back to the previous commit when
the new container does not become healthy.
