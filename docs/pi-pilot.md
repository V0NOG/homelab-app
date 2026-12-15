# Atrium on two Raspberry Pi 5s
2026-12-13 · Research and isolated development only · [[Homelab]]

Keep the Mac serving clients. Compare a wired two-Pi deployment against the same Mac release using copied state and read-only media before moving any users. Do not buy hardware on estimated RAM figures.

## 14 December implementation update

The local ARM64 Docker runner is now available in [ops/pi-pilot](../ops/pi-pilot/README.md).
The full backend suite passes: 834 tests. Bounded off-loop metadata selection
reduces fresh-library stat calls by 98.7% in the synthetic comparison and removes
multi-second loop blocking on completed libraries. Full traversal still occurs
when nothing needs repair; cooldown-pass elapsed time increased in the sample.
See [measurements](performance/pi-metadata-scan.md),
[backend/storage audit](pi-backend-audit.md),
[playback contract and Claude gap review](pi-playback-contract.md), and
[current status](DEVELOPMENT_STATUS.md). Physical Pi/NFS/projector gates remain open.
No production changes were made.

## Recommendation

Start with PiNAS serving files and PiMedia serving applications over wired gigabit. Both should connect to the same switch. Keep all existing features as acceptance criteria. Leave any unverified services on the Mac. The disk layout, link negotiation, live versions and concurrent playback mix are unknown. This is a feasibility study.

## Current state and dependencies

- The Dec 13 Homelab log records song radio web814/SW831. The quick start still mentions web810 and the main working directory was web812. Work is isolated against song-radio branch commit 500ea6e. Confirm the running image digest, overlays, migrations and active source before integrating.
- ops/mac/docker-compose.yml defines Jellyfin, Atrium, Transmission, Navidrome, Audiobookshelf, Caddy and Immich with ML, Valkey and PostgreSQL. The browser helper is a separate overlay. Defined services may be inactive. Inventory Docker and native services before assigning resources. Do not copy Mac container DNS names blindly.
- Historical Pi design already uses NFS at /mnt/media. ops/pimedia/docker-compose.yml uses host networking and supplies Atrium plus the workout stack. It does not reproduce the full Mac stack. Verify service endpoints, authentication, slskd, beets, FFmpeg, Node, browser fallback, mobile client discovery, Caddy and ARM64 images individually. Preserve internal paths and file ownership. Confirm all storage overrides against actual mounts.
- Jellyfin authentication underpins other services. Keep signing material out of notes and preserve user IDs, playback history, private libraries, queue state, playlists and sessions. Check account isolation with two test users.
- main.py starts download polling/recovery, music workers, metadata sync, account reconciliation, Jam, Jellyfin cache refresh, TV updates, Kobo cleanup, automation, manga and auto-move. Starting a second full instance against production could duplicate jobs or change media even with no incoming traffic. Keep one writer. Isolate test queues, credentials, destinations and outbound integrations.
- Watch already streams in 64 KiB chunks. Music preview and audiobook ranges read bounded chunks. Keep range requests, cancellation, client authorization and seeks intact. Do not rewrite streaming without a trace. Metadata sync is off by default. When enabled it can enumerate whole roots and check revisions on the event loop. Instrument this next, alongside torrent staging walks and browser peak memory. A 60-second loop interval does not prove a full scan every minute.

## Network and placement

PiNAS → NFS → PiMedia → client. A 100 Mbps direct play consumes about 12.5 MB/s incoming and 12.5 MB/s outgoing on PiMedia. Full duplex gives separate directions. Two such streams plus a 40 MB/s import in the same direction demand 520 Mbps before overhead. The 1,000 Mbps figure is a link ceiling. A 100 Mbps negotiated link, mesh backhaul, small-file lookups, seek latency or busy storage can change the result. Remote playback also depends on home upload speed.

Keep databases, indexes, artwork, cache, thumbnail generation scratch and transcode temp local to the service on reliable storage with free-space alarms. Keep large files on PiNAS. Check NFS mount identity before starting writers and refuse local fallback. Test an unavailable mount in isolation. Keep staging and final destinations on the same filesystem for atomic moves where possible. If imports compete with playback, schedule or limit them first. Test moving Transmission closer to storage only after checking path mapping and ownership. Moving Jellyfin to the NAS still sends video across Ethernet if Atrium proxies it.

## Changes and reproducible evidence

- Book scans now filter extensions first, take one stat snapshot per candidate and keep a bounded newest-first selection for positive limits. Audiobooks check viewer visibility before stat and reuse the same snapshot. A file removed mid-scan can remain listed until refresh. Streaming must still check access and existence.
- Storage refresh counts top-level entries during recursive traversal, moves filesystem probes off the event loop and limits concurrent category walks from six to two. The daily cache remains. Measure total refresh time because the lower concurrency can slow it. Traversal still touches nested files.
- Use the isolated `compare.py --baseline-source` invocation in [the runner README](../ops/pi-pilot/README.md), with baseline commit `500ea6e` available for the host export. A bare host invocation needs backend imports/dependencies and is not the reproduction command. Synthetic local fixture of 100 folders with 2,000 EPUBs, 2,000 MP3s and 2,000 images. Identical output at 500 books and 120 audiobooks. Previously recorded Path.stat calls fell from 8,603 to 2,002 and 10,103 to 2,002 respectively; counts depend on Python version. This does not measure NFS RPCs, service RAM or playback speed.
- 149 of 150 focused tests passed including four new checks. Rerun test_stream_proxy_reuses_connections_without_sharing_request_state where loopback binding is allowed. No service deployed.

## Measurement sequence

1. Record OS, architecture, RAM, swap, cooling, storage, actual running containers, active mounts, settings names and service versions. Run bash ops/pi-pilot/probe.sh on each Pi during idle, playback and imports. Inspect errors and throttling. On Mac record docker stats --no-stream and the Docker VM memory limit. Sample over 15 idle minutes, then during the same use cases. Keep raw logs private.
2. With iperf3 available on trusted LAN hosts, start iperf3 -s -1 on PiNAS for each run. On PiMedia use iperf3 -c pinas.local -t 30 and repeat with -R for NAS to server. Repeat three times at quiet hours. Test the wired path separately from a Wi-Fi client. Investigate sustained under 800 Mbps on a quiet gigabit path before blaming application code.
3. On PiMedia run bash ops/pi-pilot/probe.sh "/mnt/media/Movies/<existing large file>" with a real path. It reads up to 1 GiB twice without modifying media. Both passes may be cached. Compare multiple files, NFS client counters, disk latency and the actual highest-bitrate title. Time book browsing, seeks and library refresh under load. Do not clear production caches.
4. Compare unmodified and patched builds on the same hardware, data and client. Record p50/p95 opening and seek times over 20 attempts, first frame, stalls, CPU, RSS, available memory, swap activity, IO pressure and NFS retransmits. Include two simultaneous streams, subtitles, remote quality reduction, music and audiobook resume, imports, Jam, offline downloads, photos, workout and browser jobs. Confirm actual Jellyfin playback mode. Run one representative transcode separately.
5. Proposed gates: sustained NFS reads at least 1.5 times simultaneous peak media demand with background work active, no buffering over 30 minutes, p95 within 20% of Mac baseline, no OOM or sustained swapping, no thermal throttling and no feature regressions. Confirm overnight jobs during a 48-hour trial. Tune thresholds to household requirements. If only transcodes fail, retain that workload on Mac and evaluate Intel Quick Sync separately.

## Migration and rollback

- [ ] Verify backups by restoring to an isolated target. Compare counts, hashes, permissions and DB integrity. Never run two instances against one database.
- [ ] Build ARM64 images from the matched release. Test a read-only media subset with cloned local state, isolated network and no production side effects. Keep Immich, ML and other heavy workloads on their current host until individually profiled.
- [ ] Pilot one client on a separate endpoint, then test concurrent users and outage recovery. Do not change production DNS, DHCP or router settings during rehearsal.
- [ ] After approval and passing gates, pause writers, take final consistent backups, apply deltas, verify accounts and cut over. Keep the prior image, configuration and data available.
- [ ] If checks fail, stop new writers, preserve and reconcile post-cutover changes, restore prior endpoints and restart the previous stack. Verify sign-in, playback, queues and private access before resuming imports.

## References

[Pi 5 Ethernet](https://www.raspberrypi.com/news/introducing-raspberry-pi-5/) · [Jellyfin hardware guidance](https://jellyfin.org/docs/general/administration/hardware-selection/) · [SQLite WAL constraints](https://www.sqlite.org/wal.html)

## Confirmed home layout · 13 December update

All three iRasptek Pi 5 kits have 8 GB each and shipped with 64 GB Bookworm microSDs. Installed OS, card health, RAM in use and actual mounted storage still need checking. Preserve the third card before replacing Bookworm with Home Assistant OS. Dedicate that Pi to home automation. No production changes have been made.

Entrance router → in-wall Ethernet → study ES208GP → PiNAS, PiMedia and Home Assistant. Four ports remain. Keep USB-C supplies. Use the same LAN for the initial test. The NAS and server exchange traffic locally. The projector path also crosses the study uplink and living-room Wi-Fi. Test from the projector itself, particularly if a wireless mesh hop is involved. No change to the ISP package is required for local playback.

### First playback experiment

1. On PiNAS run python3 ops/pi-pilot/formats.py /path/to/Movies --limit 30 with an existing trusted folder and ffprobe. Repeat with TV. This sequential convenience sample is not a census. The highest file average is not the peak bitrate. Validate actual playback on the device.
2. On the Capsule 3 Laser test the same title on Auto and 1080p, original and alternate audio, captions off and on. Record direct play, remux, audio conversion or video conversion from Jellyfin, plus startup, stalls and CPU. Test one MP4 H.264/AAC baseline and common MKV, HEVC and multichannel examples if present.
3. Atrium browser Watch currently gives 1080p a 10 Mbps limit and disables direct stream negotiation. Auto with no explicit audio selection can request direct play. Do not change global browser profiles. Compare wired playback with projector playback. If both direct play but only Wi-Fi stalls, investigate radio placement. If CPU spikes during conversion, prioritise native playback.
4. Existing piTv Android TV app is a WebView. Preserve local changes and app.pios.tv. Add a native AndroidX Media3 player for Watch first. Authenticate via Atrium, negotiate device-specific codec, container, channel and HDR capabilities, keep range seeks and per-viewer progress. Select supported tracks and render text subtitles locally. Request remux or audio-only conversion where possible, retaining existing fallback. Verify decoder failures, remote control focus, resume, subtitles and session cleanup before enabling by default. Keep the existing web player for other clients. Do not expose NFS or Jellyfin credentials to the TV.
5. Keep Home Assistant independent. Monitor free space and write rates on SD cards. Retain Immich ML and demanding conversions on the current host until tested. Only reconsider hardware if measured requirements cannot be met.

[Android Media3 formats](https://developer.android.com/media/media3/exoplayer/supported-formats) · [Home Assistant OS](https://contributors.home-assistant.io/os/operating-system/raspberry-pi/)
