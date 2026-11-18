# Atrium on the existing Raspberry Pi setup

This runs the full PiMedia Homelab app in Docker while keeping the existing
host services in place: Jellyfin, Transmission, Navidrome, slskd, Tor, and the
NFS-mounted `/mnt/media`.

The container uses `network_mode: host` so existing service URLs such as
`http://localhost:9091` keep working on PiMedia.

## Bringing the two Pi 5s back online

1. Start the NAS and media-service Pi first. On each Pi, join the new Wi-Fi network,
   set the Wi-Fi country to `GR` and the timezone to `Europe/Athens`, and check
   that the devices can reach each other. Give each device a reservation on the new
   router if your NFS or service settings use IP addresses.
2. On the Atrium Pi, verify that `/mnt/media` is mounted from the intended NAS
   export and contains the library. Update the NFS host and the NAS export’s
   allowed clients if either IP changed. Keep the same media mount paths on
   each service host so library imports still resolve after the move.
3. In `/home/von/homelab-app/.env.docker`, check the Jellyfin, Navidrome,
   Audiobookshelf and Transmission URLs. Use the new address of whichever
   Pi actually runs each service. Keep loopback URLs for services running
   on the Atrium Pi. Back up this file and `user_data` before the update.
4. Update Atrium on its Pi:

   ```sh
   cd /home/von/homelab-app
   git pull --ff-only
   ./ops/pimedia/update-atrium.sh
   ```

   If this checkout was originally populated with rsync, sync the current tree
   as before and skip the `git pull` step. To run an unpublished revision from
   that tree, use `./ops/pimedia/update-atrium.sh --build`.

   The Compose configuration preserves the old static aliases by default. If
   you use `pimedia.local` or `pinas.local` inside Atrium on the new network,
   supply the devices’ new IPs each time you run the updater, for example
   `PI_ATRIUM_HOST_IP=192.168.0.20 PI_NAS_HOST_IP=192.168.0.21 ./ops/pimedia/update-atrium.sh`.
   You can also use your new service addresses in `.env.docker`.
5. Open `http://pimedia.local:8009` if the hostname still resolves, or use the
   new Pi address in a browser. Check Settings → Server health and play one item
   from Jellyfin, Navidrome and Audiobookshelf. For iPhone access over Tailscale,
   run Tailscale Serve on the Atrium Pi against `http://127.0.0.1:8009` and enter
   its HTTPS address in **Settings → Server Connection**.

## Jam over Tailscale

Every participant must be signed in to the same Atrium server and connected to
its Tailnet. Expose that server's port 8009 with Tailscale Serve over HTTPS;
enter the resulting `https://…ts.net` address in the iPhone app's **Settings →
Server Connection**. Open **Music → Jam** to host, then share its invite link
or QR. Guests open the link in a browser on their Tailnet, or paste it into
**Music → Jam → Join a friend** in the Atrium app connected to that server.
Each phone plays the host's selected tracks through Atrium's authenticated Jam
stream. A track outside the host's library can join the queue and be previewed;
the host uses **Get** to request it before everyone can listen to the full song.

The updater uses the published ARM64 image on 64-bit Raspberry Pi OS and
recreates only the existing Atrium container. The existing data mounts and the
media-service containers stay in place. If you need to roll back a published
release, rerun the updater with `ATRIUM_IMAGE` set to a previously working tag or
digest. For a clean Atrium installation, see the
[installer guide](../install/README.md#clean-install-on-raspberry-pi-5).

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
