# Three-Pi homelab rehearsal

2026-12-14 · ATR-10 · Offline engineering rehearsal only

The three roles remain independent: **PiNAS stores media, PiMedia serves
Atrium, and the third Pi runs Home Assistant independently**. Keep the existing
Mac service and browser playback intact. Nothing here authorizes deployment,
device access, mounts, disk operations, credential copying or physical testing.

This document builds on [the backend audit](pi-backend-audit.md),
[the pilot study](pi-pilot.md), [the playback contract](pi-playback-contract.md)
and [the pairing proposal](pi-pairing-design.md). The older two-Pi title means
two media nodes, not permission to consume the Home Assistant node. The owner
notes report three 8 GB kits and shipped 64 GB cards; installed OS, available
RAM, cooling, storage health and contents still require later verification.
**Neither the 2 TB nor the 4 TB NVMe is assumed empty, spare or safely writable.**
Do not assign a mount, filesystem, backup destination or scratch volume to either.

## Evidence and limits

Inputs inspected were repository documents and Compose definitions only:
`ops/mac/docker-compose.yml`, its ocean-browser overlay, and
`ops/pimedia/docker-compose.yml`. No running service inventory was repeated.
The audit records ARM64 images and about 2.43 GiB aggregate memory in one
Mac Docker VM sample. That is historical evidence, not current image resolution,
Pi peak RAM, hardware acceleration or permission to connect to those services.
The audit's 834-test result and later milestone results belong to their original
runs; the checks below do not rerun or inherit them as new test results.

The existing Paperclip milestones cover metadata optimization, native playback
negotiation and pairing design. Pairing is a proposal, not an enabled feature.
Android TV integration, APK verification and migration QA have their own tasks.
This rehearsal does not close those tasks or claim Capsule decoder validation.

## Placement and complete service inventory

Placement A is the first **future** experiment: PiNAS files, PiMedia media
applications, Home Assistant alone. Existing services remain on the Mac until
their individual gates pass. Table entries are candidates, not a deployment file.

| Service / capability | Candidate placement and persistent state | ARM64 evidence / open gate |
| --- | --- | --- |
| Atrium (`pimedia` / `homelab`) | PiMedia; local user data, queues, runtime, music index, Beets state | Audit observed ARM64 web815; reconcile exact release and dependencies before building a candidate |
| Jellyfin | PiMedia; local config, DB, cache, artwork, transcode scratch; PiNAS media read-only | Audit: `jellyfin/jellyfin:12.4`; verify exact digest and direct/remux/encode modes separately |
| Navidrome | PiMedia; local `/data`; public/private music mappings on PiNAS | Audit: `deluan/navidrome:0.63.2`; retain IDs, playlists and two-user isolation |
| Audiobookshelf | PiMedia; local config/metadata; books/audio/podcasts on PiNAS | Audit: `ghcr.io/advplyr/audiobookshelf:2.36.0`; verify resume, library IDs and write ownership |
| Transmission | Initially PiMedia, compare PiNAS placement C | Audit: `lscr.io/linuxserver/transmission:4.1.3`; local config/resume, consistent staging/final paths and UID/GID |
| Caddy / LAN routing | PiMedia; local config/data; independently retain existing endpoints | Audit: `caddy:2.8-alpine`; validate proxy trust and Kobo public-host isolation; no DNS changes now |
| Ocean browser helper | Optional, isolated service; initially retain on Mac | Audit: `ghcr.io/flaresolverr/flaresolverr:v3.5.2`; measure Chromium peaks; unauthenticated API stays internal |
| Immich server | Retain Mac initially; later isolated PiMedia trial only if budget passes | Audit: `ghcr.io/immich-app/immich-server:v3.1.0`; uploads/library identity and DB must restore together |
| Immich ML | Retain Mac; not on Home Assistant | Audit: matching `immich-machine-learning:v3.1.0`; cold model load/inference and job concurrency unmeasured |
| Immich PostgreSQL | With the chosen Immich host, database on verified local storage | Audit: ARM64 `14-vectorchord0.4.3-pgvectors0.2.0`; Compose pins digest; extensions and restore version must match |
| Immich Valkey | With Immich, private network and compatible queue lifecycle | Audit: ARM64 Valkey 9; Compose pins digest; drain/reconcile jobs with DB snapshot |
| Workout MongoDB | Leave current location until separately inventoried; candidate PiMedia local DB | Pi Compose defines `mongo:8.0`; ARM64 execution and CPU compatibility unverified here |
| Workout API / web / proxy | Candidate PiMedia only after resource and login checks | Local API/web builds and Caddy defined in Pi Compose; build/run exact ARM64 release, verify SSO and data restore |
| slskd / Soulseek | Deployment unresolved; candidate near download storage with matched paths | Absent from audit's active inventory; do not silently drop capability or assume an image/version |
| Tor / provider proxy | Deployment unresolved; private optional dependency | Historical Pi host-network references are not running-service evidence; verify requirement/version later |
| Beets, yt-dlp, FFmpeg/ffprobe, Node | Atrium runtime dependencies, not extra application replicas | Audit reports runtime availability; verify ARM64 binaries, tagging and subprocess limits on exact candidate |
| kepubify | Optional e-reader conversion dependency | Absent in audited runtime; conversion parity remains blocked until supplied and tested |
| Books, manga, Kindle/Kobo, YouTube, files, Jam, Watch Together, lists/activity, admin/setup | Atrium capabilities; state local, large media on PiNAS | Preserve SMTP/provider and user isolation contracts; use fakes during rehearsal, never send real email/downloads |
| Home Assistant | Dedicated third Pi, independent local config/DB and backups | Installation/image/OS unknown; preserve card before any separately approved OS change; no media workloads |
| AtriumOS test stack / FreeLLMAPI / mobile wrappers | Outside this migration; leave untouched | Audit notes Mac test services; clients/build/signing are not Pi media services |

For every future image record source revision, immutable image digest, actual
`linux/arm64` resolution, dependency versions and isolated startup evidence.
A tag or `platform: linux/arm64` declaration alone is insufficient. No registry
queries, pulls, builds or daemon access were performed here. The old Pi Compose
uses host networking and localhost service URLs; it is not a portable recreation
of the Mac stack. Cross-host service addresses, private library paths, RPC paths,
UID/GID, trusted proxies and backup paths all need an explicit mapping.

Placement B moves Jellyfin/Navidrome/ABS/Transmission to PiNAS while Atrium stays
on PiMedia. This can reduce NFS metadata calls but adds NAS RAM/CPU/storage
contention; proxied streams still cross Ethernet. Placement C moves only
Transmission, potentially avoiding cross-filesystem imports. Compare A/B/C with
identical fixtures, media subset, users and release. Never run competing writers
against shared queues or DBs. Prefer same-filesystem staging/final placement when
verified; a cross-filesystem move is a copy and must preserve interrupted-import
recovery. Select B/C only from measured benefit, not assumed free NVMe space.

## RAM limits and workload admission

The following are **synthetic starting envelopes in MiB**, not safe production
limits or peak measurements. Confirm actual usable memory and container limit
enforcement before a future trial. Account for subprocesses, tmpfs, shared
memory, page cache and kernel/NFS buffers. Do not equate idle RSS with a limit.

| PiMedia candidate component | Trial limit MiB |
| --- | ---: |
| Atrium including subprocesses | 1024 |
| Jellyfin including scratch workload | 1536 |
| Navidrome | 384 |
| Audiobookshelf | 512 |
| Transmission | 256 |
| Caddy | 128 |
| Optional browser helper | 768 |
| Core subtotal including helper | 4608 |
| OS/cache/safety reserve | 2048 |
| Unallocated remainder in a fictional 8192 MiB host | 1536 |

Immich server 2048 + ML 1536 + Postgres 1024 + Valkey 256 adds a fictional
4864 MiB: **core + Immich + reserve = 11520 MiB, rejected**. These numbers are
admission examples, not measured Immich requirements. Workout, slskd and Tor
have no approved envelopes; do not hide them in the remainder. Allocate and
measure them before enabling. The all-services-on-PiMedia design is unproven.
PiNAS and HA each need their own measured budget and OS reserve; RAM on HA is
not overflow capacity for media. Apply the same sum-of-limits rule to B/C.

Future admission requires 15-minute idle and peak samples, followed by simultaneous
playback/scan/import tests: no OOM, sustained swapping, thermal throttling or
unbounded memory growth. A cap failure rejects the placement; raising limits
without rebalancing does not pass. Measure cold browser/ML startup separately.

## Exactly one owner per background job

One Atrium worker-owning process, one Uvicorn worker, no hot reload or second
replica against its state. `main.py` starts tasks per process, not per cluster.
The owner inventory must cover torrent recovery/polling, music requests,
optional metadata repair, personal music reconciliation, Jam cleanup,
Jellyfin library cache, TV metadata watch, Kobo cleanup, activity automation,
manga updates and auto-move. Keep optional metadata repair off initially.
Service-native scanners and Immich queues need separate concurrency controls.

In a future isolated trial, start jobs one at a time with fake queues/destinations
and no production endpoints. Record which instance owns every enabled job.
Before a handoff, drain/stop old writers and confirm they ended before starting
new writers. The audit identifies incomplete shutdown-await behavior; cancellation
alone is not proof an import or subprocess ended. Multi-worker deployment and
automatic takeover are excluded until real drain/interruption tests exist.

## Local state, backups and rollback

Keep **all SQLite files and WAL/SHM sidecars local to the service host**:
`MUSICREQ_BASE_DIR/master_index.sqlite`, book-source index, manga DB, metadata
repair journal, Beets database and service SQLite databases. Also keep JSON
queues, identities/preferences, artwork/indexes and scratch local where required.
Only large media belongs on NFS. Verify that a seemingly local directory is not
actually backed by a network mount; do not rely on its name. No production mount
guard is implemented by this task.

Future backup manifest: matched code/image versions, service DB snapshots, app
user data, request queues, Transmission resume/config, Beets state, metadata
repair originals+journal, Jellyfin/Navidrome/ABS users/library IDs/progress,
Immich uploads+DB+extension versions, Workout DB, proxy config and independent
HA backup. Protect secrets in the owner's approved backup mechanism; this task
copies none. A media directory or RAID mirror alone is not a backup.

1. Later, with separate authorization: identify storage read-only and approve
   backup targets without overwriting existing contents. Establish source/target,
   filesystem, free space and ownership; record capacity as observed, not inferred.
2. Quiesce writers and use service-supported consistent backup/export. For SQLite,
   use its backup API or an explicitly quiesced full state snapshot; do not copy
   only a live main DB while ignoring WAL. Do not copy a live PostgreSQL directory.
3. Restore into new isolated targets with matched versions, no external side
   effects and synthetic/test users. Check integrity, counts, sample hashes,
   permissions, library IDs, queues and user resume/privacy. Keep originals intact.
4. Approve a cutover only after physical and functional gates below pass. Record
   the last old-writer checkpoint and start the new writer only after verified stop.
5. On rollback, stop new writers first. Preserve and reconcile post-cutover
   progress, uploads, downloads and queue mutations before restoring old endpoints
   and version-compatible data. An old binary cannot safely read an arbitrarily
   migrated DB. Retain the old image/config/snapshot and a delta ledger.
6. Verify two-user sign-in, privacy, resume, service IDs and queues before restarting
   scheduled jobs. No concurrent catch-up writers. Home Assistant rollback remains
   independent; a media failure must not stop home automation.

## NFS throughput, bitrate and concurrent scans

Use decimal units: Mbps / 8 = MB/s. Two streams peaking at 100 Mbps each consume
25 MB/s NAS→PiMedia and approximately 25 MB/s PiMedia→clients when proxied.
Full duplex has separate directional budgets; do not add them into a single
half-duplex limit. Background reads of 40 MB/s in the inbound direction raise
that demand to 65 MB/s (520 Mbps). The proposed 1.5× headroom gate requires
**97.5 MB/s** in that direction. This is arithmetic, not a measured capability.
Imports writing NAS and scans reading NAS can stress different network directions
while sharing disk I/O. Model both directions and the switch/uplink/client path.

Measure sustained NFS throughput **with concurrent background work**, not just
iperf link speed or a warm-cache single-file read. Use measured short-window peak
bitrate; file-size/duration averages miss bursts. Record seek/open p50/p95,
metadata-operation latency, NFS retransmits, disk latency, CPU, RSS, pressure,
available RAM, swap and thermal behavior. A sequential bandwidth pass cannot
pass a small-file scan or database latency test.

Later compare quiet playback with Jellyfin/Navidrome/ABS scans, Atrium storage
category traversal and metadata repair, one import, and Immich jobs separately
then in the intended household mix. Completed metadata libraries still traverse
fully; fewer Python `stat` calls do not prove fewer NFS RPCs. Schedule/rate-limit
competing scans before changing streaming. Require sustained throughput ≥1.5×
simultaneous peak demand plus same-direction background traffic, zero buffering
over 30 minutes and p95 startup/seek no worse than 20% above matched Mac baseline.
Observe scheduled jobs for 48 hours. All of these remain physical gates.

## Playback and independent Home Assistant acceptance

Preserve current browser Auto/1080p behavior, authorization, range requests,
seeks, cancellation, subtitles, per-user progress, Watch Together and fallback.
Native TV negotiation is opt-in under its separate contract; it must not change
browser profiles. Measure direct play, container remux, audio conversion and
video transcode separately. Direct playback still has network, burst, decoder,
audio, subtitle and HDR constraints. Do not assume Pi 5 can sustain Plex-style
video conversion, multiple encodes or subtitle burn-in. Keep demanding conversions
on the existing host unless a measured trial passes; no purchase is justified here.

The later Capsule 3 Laser matrix needs H.264/AAC baseline, representative HEVC/MKV,
multichannel audio, text and image subtitles, HDR and quality changes where
actually present. Record native decoder and Jellyfin playback reason, first frame,
seek, resume, stalls, remote focus and recovery. Compare wired baseline with
actual projector Wi-Fi/mesh path. An APK build or synthetic capability response
does not validate physical decoding or Wi-Fi. Home Assistant must keep operating
with PiNAS and PiMedia unavailable, with its own local state and tested backup;
do not make its boot or DB depend on the NFS export. Preserve its shipped card.

## Safe synthetic acceptance checks

Run only this command from the repo root:

```sh
python3 -B ops/pi-pilot/three_pi_rehearsal.py
```

The script uses Python's standard library and fictional in-memory records. It
does not import Atrium, read configuration/env values, start workers, open sockets,
run Docker, inspect mounts/devices, or touch media. SQLite backup/restore uses
three `:memory:` databases. It accepts no target paths or endpoints. No packages
need installing. Successful execution exits zero; any failing assertion exits
nonzero. These are executable **policy models**, not installed production guards.

| Check | Assertion and deliberately rejected case |
| --- | --- |
| R01 | NFS headroom passes at 97.5 MB/s, fails just below |
| R02 | Slow link fails; adding concurrent scan demand turns a pass into a fail |
| R03 | Missing, negative, NaN or infinite capacity cannot certify readiness |
| R04 | Core RAM envelope fits with reserve; core+Immich overcommit fails |
| R05 | Exact synthetic mount source/target/type/mode match required; absent/wrong mount fails |
| R06 | SQLite state requires reviewed local filesystem type; network/unknown rejected |
| R07 | Each modeled job has exactly one owner; duplicate, missing and unknown jobs fail |
| R08 | Media/HA roles independent; media on HA rejected |
| R09 | ARM64, digest and tested exact release all required; tag-only/amd64 rejected |
| R10 | Rollback cannot pass until writers stop, deltas are preserved/reconciled, restore verified and old release retained |
| R11 | Actual SQLite memory backup/restore preserves two users' fixture progress; illustrates later-write loss without deltas |

R05 does not implement a pre-start mount check, R07 does not provide a distributed
lock, R09 trusts supplied fixture evidence, and R11 does not test WAL locking or
application-level privacy. Their purpose is to make the acceptance rules and
negative examples reproducible without accessing systems.

## Remaining gates and handoff

| Gate | Required future evidence | Status in this rehearsal |
| --- | --- | --- |
| Hardware/storage identity | Installed OS/RAM, cooling, all cards/drives, unknown NVMe contents, approved backup destination | Not measured |
| Exact service parity | Immutable ARM64 release matrix, optional/native services, version-matched binaries and two-user flows | Historical audit only; unresolved services listed above |
| Storage safety | Real fail-closed absent/wrong mount guard; NFS outage/disk-full/cancel/restart recovery; tested service restores | Synthetic rules only |
| Job lifecycle | Single owner and verified drain under import interruption | Model only; shutdown gap remains |
| Capacity | A/B/C RAM/CPU/I/O/thermal results, 30-minute playback and 48-hour jobs | Not measured |
| Playback | Browser regression plus real Capsule mode/decoder/Wi-Fi and concurrent streams | Physical testing deferred |
| Independent HA | Approved install approach, preserved card, separate backup and media-outage test | Not tested |
| Cutover/rollback | Owner approval, matched snapshots, stop-before-start and delta reconciliation evidence | Not authorized or executed |

Completion of this document and synthetic checks means the offline rehearsal
deliverables exist. It does **not** mean migration-ready. The existing Paperclip
QA milestone should review the evidence and keep physical gates open. Stop here
before physical testing; obtain a separate scoped authorization for that work.
