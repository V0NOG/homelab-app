# slskd on PiMedia

Phase 4A prepares PiMedia to run slskd as a future Soulseek backend. It does
not implement the Homelab app Soulseek provider.

## Setup Plan

- Docker is preferred. The setup script requires Docker plus either the Docker
  Compose plugin (`docker compose`) or `docker-compose`.
- slskd config lives at `/home/von/slskd/config`.
- slskd downloads live at `/home/von/slskd/downloads`.
- slskd incomplete downloads live at `/home/von/slskd/incomplete`.
- `/home/von/slskd/downloads` is staging only. It is not the final music
  library and should not be used directly by beets.
- The Homelab app will later read:
  - `SLSKD_URL=http://127.0.0.1:5030`
  - `SLSKD_API_KEY=<generated locally>`
  - `SLSKD_DOWNLOAD_DIR=/home/von/slskd/downloads`

Do not use these paths as `SLSKD_DOWNLOAD_DIR`:

- `/mnt/media/Music`
- `/mnt/media/Music/Library`
- `/mnt/media/Music/Users`
- `/mnt/media/Music/Liked Songs`
- `/mnt/media/Music/JimD`

## Files

- `docker-compose.yml.example`: compose template for slskd.
- `slskd.env.example`: non-secret environment template.
- `setup-slskd-pimedia.sh`: PiMedia setup helper.
- `.gitignore`: prevents local secrets from being committed.

## PiMedia Setup Commands

From this repo on your local machine:

```bash
rsync -av ops/slskd/ von@pimedia.local:/home/von/homelab-app/ops/slskd/
```

On PiMedia:

```bash
cd /home/von/homelab-app/ops/slskd
chmod +x setup-slskd-pimedia.sh
./setup-slskd-pimedia.sh
```

Then edit the generated env file on PiMedia:

```bash
nano /home/von/slskd/slskd.env
```

Enter these manually:

- `SLSKD_PASSWORD`
- `SLSKD_SLSK_USERNAME`
- `SLSKD_SLSK_PASSWORD`

Do not paste these secrets into ChatGPT, logs, tickets, or commits.

Start slskd:

```bash
cd /home/von/slskd/compose
docker compose up -d
```

If your Pi only has standalone compose:

```bash
cd /home/von/slskd/compose
docker-compose up -d
```

## LAN Access

The example binds the web UI to localhost only:

```yaml
ports:
  - "127.0.0.1:5030:5030"
```

This is preferred because the Homelab app will call slskd locally. To access
the slskd UI from your workstation without exposing it to the LAN, use SSH:

```bash
ssh -L 5030:127.0.0.1:5030 von@pimedia.local
```

Then open:

```text
http://127.0.0.1:5030
```

If you intentionally want LAN exposure, change the port mapping to
`"5030:5030"` in `/home/von/slskd/compose/docker-compose.yml` and restrict
access at the network/firewall level.

## Homelab App Systemd Override

Do not apply this until the Homelab app integration exists or you are ready to
test provider enablement. This command is documentation only:

```bash
sudo systemctl edit torrent-api-py
```

Add:

```ini
[Service]
Environment="SLSKD_URL=http://127.0.0.1:5030"
Environment="SLSKD_API_KEY=<generated key>"
Environment="SLSKD_DOWNLOAD_DIR=/home/von/slskd/downloads"
```

Then:

```bash
sudo systemctl daemon-reload
sudo systemctl restart torrent-api-py
```

## Verification

Container running:

```bash
docker ps --filter name=slskd
```

Compose status:

```bash
cd /home/von/slskd/compose
docker compose ps
```

Web UI reachable from PiMedia:

```bash
curl -I http://127.0.0.1:5030
```

API reachable with the generated key:

```bash
SLSKD_API_KEY="$(awk -F= '$1=="SLSKD_API_KEY"{print $2}' /home/von/slskd/slskd.env)"
curl -sS -H "X-API-Key: ${SLSKD_API_KEY}" http://127.0.0.1:5030/api/v0/server
```

After the Homelab app systemd override is applied and `torrent-api-py` is
restarted, verify provider state:

```bash
curl -sS -H "Authorization: Bearer <homelab token>" \
  http://127.0.0.1:8000/api/v1/music/providers
```

Expected: `soulseek_slskd` remains disabled until all three app environment
variables are set and the app service has restarted. Once set, the provider may
show configured/enabled according to the current Homelab provider scaffold, but
search/download still should not work until a later integration phase.

## Rollback

Stop slskd:

```bash
cd /home/von/slskd/compose
docker compose down
```

Remove the app systemd override variables if they were added:

```bash
sudo systemctl edit torrent-api-py
sudo systemctl daemon-reload
sudo systemctl restart torrent-api-py
```

Leave `/home/von/slskd/downloads` in place unless you have manually reviewed
its contents.
