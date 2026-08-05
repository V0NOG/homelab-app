# Dockerized PiMedia Homelab

This runs the full PiMedia Homelab app in Docker while keeping the existing
host services in place: Jellyfin, Transmission, Navidrome, slskd, Tor, and the
NFS-mounted `/mnt/media`.

The container uses `network_mode: host` so existing service URLs such as
`http://localhost:9091` keep working on PiMedia.

## One-time setup on PiMedia

From `/home/von/homelab-app`:

```sh
chmod +x ops/pimedia/export-systemd-env.sh
./ops/pimedia/export-systemd-env.sh
mkdir -p /home/von/homelab-app/runtime/search_jobs
docker compose -f ops/pimedia/docker-compose.yml build
```

## Run

Stop the old systemd app first so port `8009` is free:

```sh
sudo systemctl stop torrent-api-py.service
docker compose -f ops/pimedia/docker-compose.yml up -d
```

Open:

```text
http://pimedia.local:8009
```

To add the local Immich users to Settings → Users, run this once and enter the
Immich administrator credentials when prompted:

```sh
./ops/pimedia/configure-immich-admin.sh
```

The helper creates a scoped Immich API key for user read/create/update only,
stores it in `.env.docker`, and recreates PiMedia. It does not grant asset or
photo-deletion permissions.

## Rollback

```sh
docker compose -f ops/pimedia/docker-compose.yml down
sudo systemctl start torrent-api-py.service
```

## Notes

- Secrets are loaded from `/home/von/homelab-app/.env.docker`.
- The `.env.docker` file is generated from the current systemd service
  environment by `export-systemd-env.sh`.

### Transmission recovery after a delayed NAS mount

Transmission intentionally depends on `/mnt/media` so downloads can never
spill onto the Pi's root disk. Install the recovery timer to start it once a
late NFS mount becomes available:

```bash
sudo cp ops/pimedia/systemd/pimedia-transmission-recovery.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pimedia-transmission-recovery.timer
```
- Runtime state remains on the host in `/home/von/homelab-app/user_data`,
  `/home/von/homelab-app/runtime`, `/home/von/music-requests`, and `/mnt/media`.
