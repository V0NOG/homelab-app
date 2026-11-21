# Dad media server

This Compose project is the production-specific entry point for Dad's Debian
VM. It intentionally uses a local placeholder media directory until the NAS
has finished synchronizing and its NFS share is mounted at `/mnt/media`.

The completed stack contains PiMedia, Jellyfin, Transmission, Navidrome,
Audiobookshelf, Immich, and OctaRep (Workout). Application databases and caches
stay under `/srv/appdata` or named Docker volumes on the VM's SSD. Media and
Immich uploads use the verified NAS mounts under `/mnt`.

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
- OctaRep (Workout): `8445` (HTTPS through Caddy)

Transmission's RPC interface is intentionally available only to containers on
the Compose network. Its peer port `51413` is exposed for BitTorrent traffic.

OctaRep uses the same Jellyfin credentials as PiMedia. It does not store a
second password. Its MongoDB volume stores only workout accounts, plans,
history, and measurements, with each account linked to its stable Jellyfin ID.

## Service integrations

After creating the Navidrome administrator and the Audiobookshelf libraries,
run this interactively on Dad's VM:

```bash
/srv/compose/media-stack/homelab-app/ops/dad/configure-integrations.sh
```

The helper validates both local accounts, discovers the Audiobooks library ID,
updates the protected environment file without printing credentials, recreates
only PiMedia, and verifies its health endpoint.

To add Immich to Settings → Users, run the separate interactive helper once:

```bash
/srv/compose/media-stack/homelab-app/ops/dad/configure-immich-admin.sh
```

It signs in locally as an Immich administrator, creates a narrowly scoped API
key with only user read/create/update permissions, stores it in the protected
environment file, and restarts only PiMedia. PiMedia can then list Immich users,
create them alongside Jellyfin users, and update their passwords centrally.
PiMedia never deletes or disables Immich accounts, so a user-management action
cannot accidentally remove photographs.

Transmission uses the NAS `Downloads/Torrents` directory for both per-request
staging and its `/downloads/incomplete` directory. Keep that Docker mount in
place; without it Transmission can accept a torrent but cannot write payload
data.

## Updates

Dad's VM tracks the separate `dad-stable` branch. Ordinary pushes to `main`
run **Atrium checks**. To roll out a release, wait for those checks to pass
on `main`, then push a `v*` version tag on that commit or run **Publish PiMedia
image** on `main` from GitHub Actions. The release checks the exact commit's
result, validates both OctaRep images, and publishes PiMedia before moving
`dad-stable` forward. Tags on historical commits publish versioned images
without changing `latest` or `dad-stable`.

The VM checks that branch every 15 minutes. `update-pimedia.sh` builds and
deploys PiMedia and OctaRep, checks both APIs and the Workout web proxy, and
rolls back to the previous commit when the new deployment does not become
healthy.
