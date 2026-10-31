# Music Download Pipeline Audit

Phase 1 scope: document the current system and add safe foundations for providers, preview streaming, and richer status metadata without changing the existing YouTube download, duplicate detection, beets import, or file movement behavior.

## Current Architecture

```mermaid
flowchart TD
  UI[Music page and Queue page] --> API[FastAPI /api/v1/music]
  API --> DEDUP[master_index.sqlite duplicate lookup]
  API --> Q[File queue: inbox/status/done/failed/retry]
  APP[FastAPI lifespan] --> WORKER[Python music worker]
  WORKER --> YTDLP[yt-dlp search/resolve/download]
  YTDLP --> STAGE[/home/von/music-requests/staging/:request_id]
  WORKER --> BEETS[beet import -q -A staging]
  BEETS --> LIB[/mnt/media/Music]
  WORKER --> FALLBACK[manual MP3 move plus tagger fallback]
  FALLBACK --> LIB
  FALLBACK --> MB[MusicBrainz plus Cover Art Archive]
  UI --> NAV[Navidrome recently added and now playing]
```

## Files Involved

- `frontend/index.html`: music page markup and queue markup.
- `frontend/js/views/music-cinema.js`: search, URL request, CSV playlist, and YouTube video form logic.
- `frontend/js/views/queue.js`: queue grouping, retry/cancel actions, and display helpers.
- `frontend/js/api.js`: frontend API wrapper.
- `backend/app/routers/music.py`: music API routes for search, resolve, request creation, queue, status, cancel, retry, and health.
- `backend/app/services/music/queue.py`: file-based request queue and status helpers.
- `backend/app/services/music/worker.py`: background worker that downloads, imports, records status, and updates the duplicate index.
- `backend/app/services/music/ytdlp.py`: yt-dlp subprocess wrapper.
- `backend/app/services/music/dedup.py`: SQLite duplicate index and canonical lookup.
- `backend/app/services/music/track_identity.py`: title cleanup and canonical track key generation.
- `backend/app/services/music/tagger.py`: fallback MusicBrainz/Cover Art Archive art embedding for files that bypass beets or beets fallback.
- `backend/app/services/media/navidrome.py`: Navidrome/Subsonic client used for recently added, now playing, and playlist creation.
- `backend/app/config.py`: configured media and music request paths.

## Current Download Flow

1. The music page searches YouTube through `GET /api/v1/music/search`.
2. The backend calls yt-dlp with `--dump-single-json --flat-playlist --no-playlist ytsearchN:<query> audio`.
3. The user requests a result or pastes a URL.
4. `POST /api/v1/music/request` validates the URL and optional title.
5. Duplicate lookup checks `master_index.sqlite` using the cleaned custom title or filename.
6. If no duplicate blocks the request, the backend writes an inbox request file and initial status JSON under `musicreq_base_dir`.
7. The FastAPI lifespan worker polls `inbox/`, picks the next `.txt`, and writes `current.json`.
8. The worker downloads with yt-dlp:

```bash
yt-dlp -x --audio-format mp3 --audio-quality 0 --embed-thumbnail --add-metadata --no-playlist -o "<staging>/%(title)s.%(ext)s" "<url>"
```

9. The standard import path runs beets. By default, Phase 2 preserves the original command:

```bash
beet import -q -A "<staging_dir>"
```

10. Imported paths are inferred by scanning the final music directory for recently modified audio files.
11. If beets fails, the fallback path moves staged MP3s to `/mnt/media/Music/<request_id>/` and calls the app tagger.
12. The worker records imported paths in status JSON, updates the duplicate index, and moves the request file to `done/` or `failed/`.

## Rename, Metadata, Beets, And Cover Art Audit

Artist/title extraction is split across several paths:

- Search and resolve expose raw `title`, `clean_title`, uploader/channel, duration, and URL from yt-dlp.
- `clean_youtube_title()` removes common YouTube noise such as official video/audio text, lyric/video labels, topic suffixes, featured artist bracket text, bitrate markers, live/acoustic/version text, remaster text, and "provided to YouTube" style text.
- `_split_artist_title()` only splits on separators like `Artist - Title`, `Artist - Title`, or `Artist - Title`.
- `canonicalize()` builds duplicate keys from cleaned artist/title/version fields.
- `dedup._parse_from_filename()` also infers artist/title from filenames and parent folders during index rebuild.

Beets behavior:

- The current worker command is exactly `beet import -q -A <path>`.
- `-A` means "do not autotag" in beets, so the README recommendation for automatic MusicBrainz tagging may not match actual runtime behavior.
- With `-A`, beets imports using the file's current tags instead of doing normal MusicBrainz autotag matching. For yt-dlp downloads, that means metadata and cover art quality depend heavily on yt-dlp's extracted title, uploader/channel, and embedded thumbnail.
- Without `-A`, beets can use MusicBrainz matching and configured plugins such as `fetchart` and `embedart`, but the import must remain non-interactive for the background worker.
- The README config recommends `import.move: yes`, `write: yes`, `fetchart`, `embedart`, `lastgenre`, and `scrub`.
- The app does not inspect the beets database after import. It infers imported files by modified time under `final_music_dir`.

Cover art behavior:

- yt-dlp embeds thumbnails for normal downloads using `--embed-thumbnail`.
- Beets may fetch and embed art if local beets config enables `fetchart` and `embedart`, but this is not verified by app code.
- The app fallback tagger queries MusicBrainz recording search, fetches Cover Art Archive front art, and embeds into MP3/M4A/FLAC.
- The fallback tagger replaces existing embedded art when it succeeds.
- The app does not currently write `folder.jpg` or `cover.jpg`.
- The UI does not currently expose cover art fields, cover thumbnails, or a cover art endpoint.

Duplicate detection:

- Request-time duplicate lookup runs before download for single URL requests.
- Worker startup rebuilds the duplicate index if the TTL has expired.
- Worker records imported tracks after import/fallback.
- CSV upload has a confidence pre-filter, but it is not a true duplicate check.

## Known Risks And Bugs

- CSV "skipped likely duplicates" text is inaccurate; skipped items are low-confidence search matches.
- CSV import may fail to record final imported paths because beets moves files before `track_staging.rglob("*.mp3")` runs.
- Imported path inference by mtime can misattribute files touched by unrelated library activity.
- UI retry is offered for failed jobs, but the backend retry endpoint only accepts files in `retry/`, not `failed/`.
- Processing jobs cannot be cancelled because there is no subprocess cancellation path.
- The music worker does not trigger a Navidrome scan after successful music imports.
- Queue items have no provider/source fields in old status JSON.
- Queue items have no real progress percentage; status is message-based.
- Preview playback does not exist.
- Cover art visibility in UI and Navidrome is not verified by app status.
- Admin file manager operations can rename/delete music folders if the admin selects them; protected-folder rules should be added before broader file management changes.
- A manually authored `USER_FOLDER` line can point at any existing directory. The current API does not expose this field, but future provider work must validate it.

## Safe To Change In Phase 1

- Add documentation.
- Add provider metadata scaffolding.
- Add a provider metadata endpoint.
- Add optional status JSON fields with defaults.
- Add a constrained preview endpoint that only streams known staged/imported local audio files.
- Add provider badges, cover placeholders, and preview UI states.
- Add logging that does not include secrets.

## Do Not Change Without Approval

- Do not change `beet import -q -A`.
- Do not change duplicate canonicalization.
- Do not move, delete, rename, or reorganize music library files.
- Do not touch protected folders such as `/mnt/media/Music/Liked Songs`, `/mnt/media/Music/JimD`, or configured protected folders.
- Do not implement active Lucida download automation.
- Do not enable Soulseek downloads without explicit config and a staging-to-beets path.

## Phase 2 Beets Import Mode

Phase 2 adds config-based beets import mode while preserving production behavior by default.

New settings:

- `MUSIC_BEETS_AUTOTAG=false` by default.
- `MUSIC_BEETS_QUIET=true` by default.
- `MUSIC_BEETS_DRY_RUN=false` by default.

Default command remains equivalent to:

```bash
beet import -q -A "<staging_dir>"
```

When autotagging is enabled:

```bash
MUSIC_BEETS_AUTOTAG=true
beet import -q "<staging_dir>"
```

When quiet mode is disabled:

```bash
MUSIC_BEETS_QUIET=false
beet import -A "<staging_dir>"   # if autotag remains false
beet import "<staging_dir>"      # if autotag is true
```

Safety notes:

- `MUSIC_BEETS_AUTOTAG=false` preserves current behavior.
- `MUSIC_BEETS_AUTOTAG=true` should only be enabled after confirming the PiMedia beets config imports non-interactively.
- The worker passes no stdin to beets and still has a timeout, so an interactive prompt cannot hang the service indefinitely.
- `MUSIC_BEETS_DRY_RUN=true` does not attempt to fake a beets dry run. The worker skips the beets import and marks the request failed without running fallback moves. This keeps files in staging and avoids accidental library changes.
- To test actual beets behavior, use a copied sample staging folder on PiMedia and run beets manually before enabling autotag in the service.

Beets status labels:

- `importing_no_autotag`
- `importing_autotag`
- `fallback`
- `failed`
- `done`

### Safe Beets Test Procedure On PiMedia

Check beets:

```bash
ssh von@pimedia.local 'which beet && beet version'
ssh von@pimedia.local 'beet config -p'
ssh von@pimedia.local 'beet config | sed -n "1,180p"'
```

Do not paste secrets into logs or issue reports. Beets config normally should not contain app secrets, but inspect before sharing output.

Test current no-autotag mode through the app:

```bash
curl -sS -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","custom_title":"Phase 2 No Autotag Test"}' \
  http://pimedia.local:8009/api/v1/music/request
```

Watch logs:

```bash
ssh von@pimedia.local 'sudo journalctl -u torrent-api-py -f'
```

Expected log mode:

```text
mode=no_autotag
cmd=beet import -q -A <staging_dir>
```

Manual autotag test before changing the service:

```bash
ssh von@pimedia.local '
  set -eu
  TEST_SRC=/home/von/music-requests/staging/<completed_or_sample_request_id>
  TEST_COPY=/home/von/music-requests/staging/manual-autotag-test
  rm -rf "$TEST_COPY"
  cp -a "$TEST_SRC" "$TEST_COPY"
  beet import -q "$TEST_COPY"
'
```

Only after that succeeds non-interactively, enable service autotag:

```bash
sudo systemctl edit torrent-api-py
```

Add:

```ini
[Service]
Environment="MUSIC_BEETS_AUTOTAG=true"
Environment="MUSIC_BEETS_QUIET=true"
```

Restart:

```bash
sudo systemctl daemon-reload
sudo systemctl restart torrent-api-py
```

Confirm metadata and cover art:

```bash
ssh von@pimedia.local 'beet ls -f "$artist - $album - $title" "Phase 2"'
```

Confirm Navidrome sees the import by checking the Music page recently added list or Navidrome UI after its scan.

Rollback autotag:

```bash
sudo systemctl edit torrent-api-py
```

Remove the `MUSIC_BEETS_AUTOTAG=true` override, then:

```bash
sudo systemctl daemon-reload
sudo systemctl restart torrent-api-py
```

## Recommended Target Architecture

```mermaid
flowchart TD
  UI[Music UI] --> PAPI[GET /music/providers]
  UI --> SEARCH[GET /music/search?provider=id]
  UI --> REQUEST[POST /music/request provider payload]
  REQUEST --> DEDUP[Duplicate lookup]
  REQUEST --> STATUS[Status JSON with provider/source/preview fields]
  WORKER[Music worker] --> ADAPTER[Provider adapter]
  ADAPTER --> STAGE[Provider download to staging]
  STAGE --> DEDUP2[Post-download duplicate verification]
  DEDUP2 --> BEETS[Beets import]
  BEETS --> LIB[Final music library]
  LIB --> SCAN[Navidrome scan]
  STATUS --> PREVIEW[Protected local preview endpoint]
```

Provider adapters should expose:

- `id`
- `displayName`
- `enabled`
- `requiresConfig`
- `supportsSearch`
- `supportsDownload`
- `supportsPreview`
- `supportsAlbum`
- `supportsPlaylist`
- `notes`
- later: config validation, search, download, progress mapping, and error normalization.

## Soulseek/slskd Integration Plan

Use slskd as the backend Soulseek client if configured. Do not store or bundle Soulseek credentials in the app. Read only explicit environment/config values:

- `SLSKD_URL`
- `SLSKD_API_KEY`
- `SLSKD_USERNAME` only if needed later
- `SLSKD_DOWNLOAD_DIR`

Phase 1 behavior:

- Provider exists as metadata only.
- Provider is disabled unless required config is present.
- No active search/download calls are made.
- No secrets are returned by the provider endpoint.

Future behavior:

- Search queries slskd.
- Results show filename, user, size, bitrate/format if available, duration if available, and availability/queue metadata if available.
- Download enqueues through slskd.
- Completed downloads enter existing staging/beets flow.
- Duplicate detection is not bypassed.
- Files are not imported directly into the final library.

Soulseek-specific risks:

- Incomplete files.
- Bad or misleading metadata.
- Duplicate tracks.
- Incorrect matches.
- Account/sharing requirements.
- Legal and rights responsibility remain with the user.
- Manual approval or confidence threshold may be needed before import.

References:

- https://github.com/slskd/slskd
- https://github.com/slskd/slskd/blob/master/docs/config.md
- https://slskd-api.readthedocs.io/en/v0.1.7/api.html

## Lucida Candidate Review

Lucida should remain disabled as a placeholder. Its public FAQ says there is no public/private API and asks users not to scrape or bot the service. It also describes service ripping/decryption behavior, which is not suitable as a default automation target.

Phase 1 behavior:

- Provider exists as metadata only.
- Provider is always disabled.
- No active download or search logic is implemented.
- UI notes should say it requires legal/API review.

Implementation requirements before any future Lucida work:

- Clear legal use case for user-owned or permitted downloads.
- No DRM or access-control bypass.
- Explicit configuration.
- Disabled by default.
- Clear warnings/comments in code.

Reference:

- https://lucida.to/faq

## Preview Endpoint Design

Endpoint:

```http
GET /api/v1/music/preview/{request_id}
```

Rules:

- Require authentication.
- Validate request ID format.
- Validate a status/request exists.
- Prefer `imported_paths[0]` if present and still exists.
- Otherwise allow staged audio under `musicreq_base_dir/staging/<request_id>/`.
- Never stream third-party URLs.
- Never expose absolute file paths to the frontend.
- Resolve real paths and require them to be under approved roots:
  - `musicreq_base_dir/staging`
  - `final_music_dir`
  - `user_media_root`
- Support HTTP Range requests for Safari and mobile playback.
- Support MP3, FLAC, M4A, WAV, OGG, OPUS, AAC, and AIFF where possible.
- Return clean JSON 404 when preview is not available yet.
- Log success/failure/rejection without secrets.

## Test Checklist

Backend syntax/import:

```bash
cd /home/von/homelab-app
.venv/bin/python -m compileall app
.venv/bin/python - <<'PY'
from app.main import app
print(app.title)
PY
```

Provider endpoint:

```bash
curl -s -H "Authorization: Bearer $TOKEN" http://localhost:8009/api/v1/music/providers
```

Expected:

- `youtube` is enabled.
- `soulseek_slskd` is disabled without complete slskd env/config.
- `lucida_candidate` is disabled.
- No API keys or secrets are returned.

Preview before download:

```bash
curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8009/api/v1/music/preview/<request_id>
```

Expected: JSON 404 with `Preview is not available yet`.

Preview after completed download:

```bash
curl -i -H "Authorization: Bearer $TOKEN" -H "Range: bytes=0-1023" http://localhost:8009/api/v1/music/preview/<completed_request_id>
```

Expected:

- HTTP `206 Partial Content`.
- `Accept-Ranges: bytes`.
- `Content-Range` header.
- Audio content type such as `audio/mpeg`.

Existing YouTube request:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ","custom_title":"Test Track"}' \
  http://localhost:8009/api/v1/music/request
```

Expected:

- Request is queued.
- Existing yt-dlp/beets worker behavior is unchanged.
- Duplicate detection still blocks known tracks.

Protected-folder safety:

- Verify no Phase 1 command moves, deletes, renames, or reorganizes anything under `/mnt/media/Music`.
- Verify preview path traversal attempts fail:

```bash
curl -i -H "Authorization: Bearer $TOKEN" http://localhost:8009/api/v1/music/preview/../../etc/passwd
```

Expected: 400 or 404, never a streamed file.

Deployment/restart:

```bash
rsync -av --exclude '.git' --exclude '.env*' /path/to/local/homelab/ von@pimedia.local:/home/von/homelab-app/
ssh von@pimedia.local 'sudo systemctl restart torrent-api-py && sudo journalctl -u torrent-api-py -n 80 --no-pager'
```
