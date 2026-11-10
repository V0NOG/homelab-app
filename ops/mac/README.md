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

## Optional OceanofPDF browser

OceanofPDF first uses `curl_cffi` with its bundled current Chrome profile and
matching headers. Set `OCEANOFPDF_IMPERSONATE` to select a specific supported
profile. HTTP 403 plus `cf-mitigated: challenge` indicates a browser challenge.
The optional local FlareSolverr service runs Selenium/Chromium for challenged
HTML requests, including the download form POST. Browsers close after each
request. The API stays inside the Docker network.

After this change is in the main checkout, run from the repository root

```sh
docker compose --env-file ops/mac/.env -f ops/mac/docker-compose.yml -f ops/mac/docker-compose.ocean-browser.yml up -d --build --no-deps pimedia ocean-browser
```

To stop the browser helper

```sh
docker compose --env-file ops/mac/.env -f ops/mac/docker-compose.yml -f ops/mac/docker-compose.ocean-browser.yml stop ocean-browser
```

To resume it, use the same command with `start`. To disable the fallback
entirely, recreate PiMedia using only the base Compose file with
`up -d --no-deps pimedia`. Other deployments can set `OCEANOFPDF_BROWSER_URL`
to their private FlareSolverr base URL.

Only one HTML request runs at a time. Requests are spaced by 0.5–1 second.
Failed challenges, 403, 429 and 503 responses pause further provider requests
for at least 60 seconds, honoring Retry-After up to one hour. Search retains
its existing successful-result cache and public-domain fallback. Browser
verification has a 60-second limit per request. Search allows up to 240 seconds
for the existing three query variants and public-domain fallback.

The existing optional `OCEANOFPDF_PROXY` remains available for a stable proxy
endpoint. Browser recovery supports a proxy URL without embedded credentials.
The local configuration uses the Mac's connection with no paid proxy service.
Clearance cookies stay on the browser transport and are scoped to OceanofPDF.
Interactive verification can still fail. Books → OceanofPDF session → Test
performs a fresh search and download-link resolution and reports failure.

The download resolver decodes JavaScript-escaped query separators in the
countdown page's signed CDN URL before streaming the file. An undecoded
separator merges `expires` into `md5`, causing a separate CDN 403 even when
search and browser verification succeed.

The opt-in live Playwright check searches for Kafka on the Shore, verifies the
exact OceanofPDF title/author on desktop and phone, and opens the desktop edition
without starting a download. Supply a short-lived test session in a private file:

```sh
PIMEDIA_TEST_TOKEN_FILE=/path/to/private-test-session npx playwright test tests/e2e/books-ocean-live.spec.js --workers=1
```

It skips unless the file is explicitly supplied. Traces and video are disabled to
avoid recording authenticated requests. Revoke the test session and remove its
file after testing. The isolated ranking/request tests run with
`node --test tests/books-search.test.cjs`.

### Shared book source catalog

Successful OceanofPDF searches now populate
`APP_USER_DATA_DIR/_system/book-source-index.sqlite3` on the persistent data
volume. All users of this PiMedia server share this catalog. Search checks it
first using title/author words (including reordered queries and “by author”),
returns matching saved editions as provider state `cached`, and contacts the
source only on a miss. New successful source searches add/update public editions.
The database stores metadata and stable book-page URLs, without user identities,
search histories, cookies, or expiring CDN links. Downloads still resolve a fresh
signed link from the saved book page; Cloudflare can still block that step.
Session → Test deliberately bypasses the catalog to check current connectivity.
Back up this SQLite file with the rest of PiMedia's user-data volume. Historical
searches from before this feature were not stored durably and are not backfilled.

OceanofPDF downloads make at most two full attempts. If an intermediate page
omits its link, a signed CDN link expires, or a stream is interrupted/truncated,
PiMedia resolves a fresh link once and discards the partial file. Downloads can
wait up to 60 seconds for an active provider request; searches keep the shorter
busy timeout. Repeated form URLs are allowed only while their payload advances,
and escaped/protocol-relative CDN links are supported. Destination restrictions,
size limits and provider cooldowns still apply. A challenge/rate limit returns
an actionable message and Retry-After instead of another immediate attempt.
