# PiMedia on a Mac (Docker Desktop)

Full stack: PiMedia, Jellyfin, Transmission, Navidrome, Audiobookshelf, Immich,
plus a Caddy proxy so LAN devices can use friendly names.

```sh
cp ops/mac/env.example ops/mac/.env      # fill in secrets
docker compose --env-file ops/mac/.env -f ops/mac/docker-compose.yml up -d --build
./ops/mac/install-mdns.sh                # keep the .local names published (LaunchAgent)
./ops/mac/configure-services.sh          # one-time Audiobookshelf + Immich admin/keys
```

| Name | Service | Direct port |
|---|---|---|
| http://pimedia.local | PiMedia | 8009 |
| http://jellyfin.local | Jellyfin | 8097 |
| http://navidrome.local | Navidrome | 4534 |
| http://audiobookshelf.local | Audiobookshelf | 13379 |
| http://immich.local | Immich | 2283 |
| (this Mac only) | Transmission web | 127.0.0.1:9091 |

Ports are shifted from the defaults so the stack can run next to the piTv
`octo-test` containers. The `.local` names come from `mdns-aliases.sh`
(`dns-sd -P`), which republishes when the Mac's IP changes; remove it with
`./ops/mac/install-mdns.sh --uninstall`. If a real Pi named `pimedia.local`
joins the same network the names will clash, so stop one of them.

Jellyfin note: Docker Desktop can make LAN requests look like they come from a
public IP, so `EnableRemoteAccess` must stay `true` in Jellyfin's
`network.xml`; and Jellyfin 12.1 needs `EnableLegacyAuthorization=true` in
`system.xml` because PiMedia sends `X-Emby-Token`.
