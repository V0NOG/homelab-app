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

