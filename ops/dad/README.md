# Dad media server

This Compose project is the production-specific entry point for Dad's Debian
VM. It intentionally uses a local placeholder media directory until the NAS
has finished synchronizing and its NFS share is mounted at `/mnt/media`.

## Bootstrap

Clone the repository to `/srv/compose/media-stack/homelab-app`, create
`/srv/compose/media-stack/.env` from `env.example`, and generate independent
values for `JWT_SECRET` and `TORRENT_API_KEY`.

Start Jellyfin first and complete its setup wizard:

```bash
docker compose -f ops/dad/docker-compose.yml up -d jellyfin
```

After creating a Jellyfin API key and adding it to the environment file, start
PiMedia:

```bash
docker compose -f ops/dad/docker-compose.yml up -d --build pimedia
```

## NAS cutover

Only after `/mnt/media` is a verified NFS mount, set:

```text
MEDIA_HOST_PATH=/mnt/media
```

Then recreate the containers:

```bash
docker compose -f ops/dad/docker-compose.yml up -d --force-recreate
```

## Updates

Dad's VM tracks the separate `dad-stable` branch rather than deploying every
push to `main`. Run the **Promote Dad deployment** workflow from the `main`
branch after the change has passed testing on the primary homelab. The workflow
runs the backend tests, verifies that the Docker image builds, and advances
`dad-stable` only when both checks succeed.

The VM checks that branch every 15 minutes. `update-pimedia.sh` builds the
promoted commit, checks `/health`, and rolls back to the previous commit when
the new container does not become healthy.
