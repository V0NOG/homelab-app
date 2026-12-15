# Bounded music metadata selection

2026-12-14 · Baseline `203e944` versus this working tree.
Raw samples: [2026-12-14-metadata-scan.json](2026-12-14-metadata-scan.json).

## Change

The opt-in metadata repair previously built a list of every audio pathname,
then checked file revisions and journal rows synchronously on the asyncio event
loop. Even a fully repaired library could block unrelated request handling while
doing that work. A fresh library was fully enumerated before repairing 12 tracks.

Selection now traverses lazily, checks at most 128 entries per thread batch and
returns no more candidates than the remaining repair budget. SQLite selection
connections are opened, used and closed in that thread. Roots and pre/post repair
revision reads also run off-loop. Existing per-track journal commits, original
backups, retry delays, opt-in setting and Navidrome scan recovery remain intact.

## Measurement

Three sequential baseline/current pairs, each in a fresh Linux ARM64 container
limited to 2 CPUs and 1,536 MiB, swap disabled. Docker Desktop on M4; the live
Mac workloads were left running. No competing test suite ran during the pairs.
Each fixture: 6,000 tiny synthetic MP3 pathnames in 100 directories, 12-track
repair budget, mocked enrichment, no external traffic. The same paths were
selected and the same result counts returned in every pair.

A synthetic 0.2 ms sleep is added to each revision read. Real sleep duration
depends on scheduling. This is a responsiveness experiment under metadata waits,
not an estimate of actual NFS latency. Heartbeat wakes every 5 ms; the table uses
the median of each run's **maximum** delay, not request p95.

| Scenario / metric | Baseline median | Updated median |
| --- | ---: | ---: |
| Fresh: Python stat calls | 12,127 | 152 |
| Fresh: traced Python peak | 5,094,322 B | 565,134 B |
| Fresh: elapsed | 790.87 ms | 49.28 ms |
| Fresh: maximum heartbeat delay | 47.16 ms | 6.02 ms |
| Completed: Python stat calls | 18,103 | 18,150 |
| Completed: loop-thread stat calls | 6,003 | 1 |
| Completed: traced Python peak | 3,121,122 B | 77,351 B |
| Completed: elapsed | 8,326.12 ms | 8,181.98 ms |
| Completed: maximum heartbeat delay | 7,680.91 ms | 121.28 ms |
| Retry cooldown: traced Python peak | 3,110,659 B | 77,552 B |
| Retry cooldown: elapsed | 7,109.61 ms | 7,973.69 ms |
| Retry cooldown: maximum heartbeat delay | 6,641.70 ms | 47.16 ms |

Fresh selection reduces metadata calls by 98.7%. Completed-library traced peak
falls about 97.5%. Completed and cooldown libraries still enumerate every track;
extra local state-directory probes account for the added stat calls. The remaining
loop-thread stat is local journal setup, not media traversal. Cooldown elapsed
time increased about 12.2% in these samples. Thread scheduling and opening one
SQLite connection per batch trade throughput for responsiveness and bounded memory.
The largest directory is still materialized by `os.walk`; this is not constant
memory for an arbitrarily large single directory.

Python allocations are not total RSS. Process maximum RSS in the JSON is a
high-water mark since process start, including imports and earlier modes. Docker
limits were read from cgroup files; they do not simulate Pi clocks, storage or
thermal throttling. Real NFS RPC counts and two-stream playback latency remain
hardware gates. A hung filesystem call still needs mount/service-level handling.

## Verification

- 46 baseline focused tests passed, including real loopback socket reuse.
- 53 focused tests after the change, including seven new regressions: early stop,
  completed/retry scan continuation, off-loop probes, zero-budget behavior,
  nested roots/symlinks, unavailable files and cancellation.
- Full backend: **834 passed** in 14.96 seconds in the isolated container.
  One existing Starlette/httpx deprecation warning remains.
- The first broad run's four installer failures were harness-only: `/tmp` was
  mounted `noexec`, so fake Docker scripts could not execute. Allowing execution
  on ephemeral `/tmp` fixed them without granting a real Docker socket.
- Existing real-audio tests verify unchanged decoded audio, embedded metadata,
  copy-on-write hard links, retained originals and interrupted scan recovery.

Reproduce with `python3 ops/pi-pilot/compare_metadata.py` after building the
runner in [its README](../../ops/pi-pilot/README.md). Use
`--revision-delay 0` to remove the synthetic wait. Results are not release approval.
