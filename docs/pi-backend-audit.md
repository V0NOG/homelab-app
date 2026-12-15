# Backend and migration audit

2026-12-14 · Isolated branch `codex/pi-pilot`, baseline `203e944`.
Read with [pilot plan](pi-pilot.md), [development status](DEVELOPMENT_STATUS.md)
and [playback contract](pi-playback-contract.md).

## Runtime inventory

Observed Docker Desktop: Linux aarch64, 10 VM CPUs, 7.65 GiB VM memory.
This is an M4-hosted VM, not Pi performance. The following running images were
inspected locally and all resolve to Linux ARM64, including Postgres and Valkey
inspected by their running image IDs. Tags alone are not architecture evidence.

| Component | Observed image | One memory sample | Placement constraint |
| --- | --- | ---: | --- |
| Atrium | `pimedia-mac:pwa-nofade-web815` | 268.9 MiB | One worker-owning process; local application state |
| Jellyfin | `jellyfin/jellyfin:12.4` | 678 MiB | Local config/cache/transcode scratch; media may be NFS |
| Navidrome | `deluan/navidrome:0.63.2` | 84.18 MiB | Local `/data`, shared/private path mapping must agree |
| Audiobookshelf | `ghcr.io/advplyr/audiobookshelf:2.36.0` | 68.39 MiB | Preserve config, metadata, user progress and library IDs |
| Transmission | `lscr.io/linuxserver/transmission:4.1.3` | 22.78 MiB | Preserve RPC path mappings, resume data and staging ownership |
| Browser helper | `ghcr.io/flaresolverr/flaresolverr:v3.5.2` | 115.8 MiB | Chromium peak demand unmeasured; optional overlay remains separate |
| Caddy | `caddy:2.8-alpine` | 26.85 MiB | Preserve routing, data/config, public Kobo host isolation |
| Immich server | `ghcr.io/immich-app/immich-server:v3.1.0` | 772.9 MiB | Preserve uploads, DB and library identity together |
| Immich ML | `ghcr.io/immich-app/immich-machine-learning:v3.1.0` | 318.2 MiB | Cold model load/inference peaks unmeasured |
| Immich Postgres | `14-vectorchord0.4.3-pgvectors0.2.0` | 110.7 MiB | Local database; version-compatible backup/restore |
| Immich Valkey | `valkey:9` | 19 MiB | Preserve version and queue consistency with Immich |

The main stack totals about 2.43 GiB in this one sample. This excludes OS/page
cache and does not establish peak RAM or safe Pi limits. Additional AtriumOS
test services and FreeLLMAPI run on the Mac; they are outside this migration.
No matching native media-service process names were observed with `ps -axo comm`.
That does not rule out stopped services, launch agents or generically named Python
processes. Native service inventory on the unavailable Pis is still required.

The test runtime has Python 3.12.13, SQLite 3.46.1, FFmpeg/ffprobe, Beets, Node
and yt-dlp. `kepubify` is absent: EPUB conversion must be verified or an ARM64
binary supplied before declaring Kobo parity. slskd is not in the active Docker
inventory. Its actual deployment and credentials/path mapping remain unresolved.
Workout images, mobile signing and release publication were not rebuilt here.
No image upgrade is implied by this audit.

## Workers and CPU / I/O demand

`backend/app/main.py::lifespan` starts these in every application process.
Do not increase Uvicorn workers or start another full stack against shared state.

| Worker | Trigger / cadence in source | Cost and migration concern |
| --- | --- | --- |
| Torrent recovery/reconciliation | Startup; polling every 5 s; recovery uses longer backoff | Queue writes, RPC, interrupted import handling; single writer |
| Music request worker | Startup dedup rebuild if stale, then 5 s inbox polling | Serial request pipeline; download/tagging subprocesses and library scans |
| Music metadata repair | Opt-in only; 15 s startup delay, pass then 60 s sleep | Revision scans; provider lookup; copy-on-write originals and fsync |
| Personal music reconciliation | Immediate, then 300 s | Account changes, library links, playlists; privacy-sensitive |
| Jam cleanup | 30 s | In-process rooms; no cross-process coordination |
| Jellyfin library cache | Startup and hourly | Library-sized in-memory set and remote enumeration |
| TV metadata watch | Every 20 s if configured | Fetches all series metadata and hashes snapshot; next profiling candidate |
| Kobo cleanup | Startup and every 300 s | Synchronous local filesystem work; transfer lifetime must persist |
| Activity automation | Every 60 s checks schedules | May trigger duplicate/storage scans and library refreshes |
| Manga updates | Configured interval, minimum 30 minutes, default 6 h | Per-owner library checks; network/provider waits |
| Auto-move | Import-ready event or interval | Media mutation, cross-filesystem copies, identity checks and rescans |

Memory is not wholly constant: Jellyfin's library set grows with library size;
many per-user caches and thumbnail/artwork stores depend on workload. Watch caps
sessions at 24, its transport at 100 connections/16 idle connections, request
metrics at 200 events and SSE subscriber queues at 100 each. Those are existing
bounds, not a complete global memory budget. Streaming chunks are already bounded;
socket reuse and disconnect cleanup pass the integration tests. No streaming
rewrite was needed for this milestone.

Startup cancels background tasks without awaiting all of them and does not retain
the initial Jellyfin refresh task. Shutdown/draining under real imports deserves
a separate lifecycle change and interruption tests before cutover. It was not
changed opportunistically in the scan optimisation.

## Databases and filesystem

| State | Current source location | Required handling |
| --- | --- | --- |
| Music dedup index | `MUSICREQ_BASE_DIR/master_index.sqlite` | Uses WAL; keep local to the service |
| Metadata repair journal + original files | `APP_USER_DATA_DIR/_system/music-metadata/` | Preserve journal and backups together; originals can grow substantially |
| Book source index | `APP_USER_DATA_DIR/_system/book-source-index.sqlite3` | Local SQLite; retain or deliberately rebuild cache |
| Manga | `APP_USER_DATA_DIR/manga/manga.sqlite3` | User reading/library state, backup and restore checks |
| Credentials, preferences, lists, queues | JSON/files below app user data and request paths | Preserve IDs, permissions and atomic replace semantics |
| Service databases | Jellyfin config, Navidrome data, ABS config, Immich Postgres | Consistent service-specific backups; never live-copy only a DB file |

SQLite WAL requires shared memory on one host and does not work over a network
filesystem. Keep app state local; putting only the large media files on NFS
avoids making database locking depend on the share. [SQLite WAL documentation](https://www.sqlite.org/wal.html)

The existing book/audiobook scan patch saves Python metadata calls; storage
category traversal still reads all nested entries with concurrency two. The new
metadata selection removes whole-library retention and offloads enumeration,
revision reads and selection queries. It stops early when enough work is found.
Completed libraries still require full traversal. Its per-batch SQLite connection
and thread handoff add overhead; the benchmark reports that trade-off.
Journal writes for at most the selected repair budget remain synchronous on local
storage. The repair remains off by default, preserves provider backoff and original
bytes, and does not weaken symlink or concurrent-edit checks in `persist`.
Cancellation stops further repair; an in-flight batch may finish reading up to
128 entries. A blocked NFS syscall itself cannot be cancelled by asyncio.

## Placement experiment

| Design | Benefit to test | Cost / unresolved constraint |
| --- | --- | --- |
| A: PiNAS files; PiMedia all media services | Simpler service ownership and one application host | Metadata-heavy scans traverse NFS; local PiMedia DB/scratch storage must be identified |
| B: PiNAS Jellyfin/Navidrome/ABS/Transmission; PiMedia Atrium | Media scans and imports use NAS-local files; service DBs can use existing NVMe if safe space exists | Competes with NAS I/O, RAM and cooling; stream bytes still cross Ethernet when Atrium proxies them |
| C: Move only Transmission initially | Reduces network copy/import work if staging and destination share a filesystem | Atrium must resolve the same paths and owners; cross-device moves still copy |

A is the initial topology to measure, not a declared winner. Run identical read-only
library subsets and synthetic queues for A/B; record directory latency, NFS RPCs,
peak RSS, CPU, first frame/seek p95 and import impact. Promote B/C only on measured
benefit and verified storage ownership. Existing NVMe contents/capacities are unknown;
no drive is spare until identified and backed up. Home Assistant retains the third Pi.

Do not assume Pi video encoding will meet household demand. Jellyfin's hardware
guidance specifically warns about Raspberry Pi 5 acceleration/performance. Measure
direct play, remux, audio conversion and video transcode separately; retain demanding
workloads on the Mac pending evidence. This does not require buying hardware.
[Jellyfin hardware guidance](https://jellyfin.org/docs/general/administration/hardware-selection/)

## Rehearsal and rollback gates

1. Reconcile this branch with the exact deployed source. Original checkout is
   `29b8a41`; running image is web815. In that image, `main.py` and `watch.py`
   match this branch byte-for-byte; the scan modules differ as expected. This
   selected comparison is not proof of full release equivalence.
2. Record image digests, mount UUID/source/type, UID/GID, service endpoints and
   setting names. Keep secret values only in protected configuration/backups.
3. Inventory all four drives read-only. Verify backups by restore into new isolated
   targets, SQLite integrity checks, service DB checks, file counts and sample hashes.
   Never initialise, repartition or replace the Home Assistant card without approval.
4. Choose local state/scratch storage. Require expected mount source/type/target
   before starting writers; use service mount dependencies plus a pre-start check.
   Test absent/wrong mounts and ensure startup refuses local fallback. The current
   test harness validates container isolation, not a production mount guard.
5. Rehearse on private endpoints with copied state, test accounts, read-only media
   and isolated destinations. Production credentials and live queues stay out.
   Enable background jobs one at a time using synthetic work. Never start cloned
   jobs against production URLs. Measure 15-minute idle and load peaks separately.
6. Pass the playback/privacy matrix and the existing pilot performance gates,
   including 30-minute concurrent playback and 48-hour scheduled-job observation.
   Test NFS outage, disk-full, service restart, cancelled download and client disconnect.
7. Only after explicit deployment approval: stop old writers, take final consistent
   backups/deltas, restore matched versions, verify accounts and cut over endpoints.
   Keep the previous image/config/data untouched and record the cutoff time.
8. Rollback: stop new writers first; preserve new progress, uploads and queue changes;
   reconcile them before restoring old endpoints. Never run both writers to catch up.
   Verify sign-in, two-user privacy, resume, download queues and library IDs before
   restarting scheduled jobs. No production step was executed in this session.
