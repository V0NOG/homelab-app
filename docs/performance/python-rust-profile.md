# Python scan profiling for Rust feasibility

Completed 15 December 2026 for R1. Branch `codex/pi-pilot`, HEAD
`203e9442ca25159973d5b522ce602f92b3898ac8`, with pre-existing uncommitted changes.
No backend source or existing milestone implementation was changed for this task.

## Findings

The Docker run confirms the VM's two main findings: completed/cooldown scans
consume roughly one CPU while traversing all 6,000 files, and synchronous journal
SQLite work can block the asyncio loop under lock contention. It does **not**
reproduce the VM's expensive fresh-scan commits: Docker fixtures and journal live
on tmpfs. There is no measured Rust implementation or justified Rust speedup here.
Reduce repeated per-file work and address loop-blocking SQLite in R2 before using
these results to argue for a language rewrite.

## Docker results

Each value is the median of three independent child-process samples. Loop lag is
the median of each sample's **maximum** delay over a 5 ms heartbeat, not request
p95. RSS is process high-water including imports and fixture setup; MiB = 2^20 B.
Fresh means a 12-track budget. Done and retry mean a full 6,000-track completed or
unexpired retry-cooldown scan, selecting zero tracks.

| Condition | Mode | Wall ms | CPU ms | Max loop lag ms | Peak RSS MiB |
| --- | --- | ---: | ---: | ---: | ---: |
| Local tmpfs | fresh | 8.70 | 8.46 | 1.67 | 44.30 |
| Local tmpfs | done | 128.66 | 128.51 | 1.42 | 44.80 |
| Local tmpfs | retry | 124.14 | 124.09 | 1.41 | 44.82 |
| 0.2 ms revision sleep | fresh | 29.03 | 10.66 | 1.96 | 44.11 |
| 0.2 ms revision sleep | done | 6127.06 | 1139.79 | 2.90 | 44.70 |
| 0.2 ms revision sleep | retry | 6164.27 | 1151.40 | 8.17 | 44.69 |
| 100 ms SQLite lock | fresh | 126.70 | 6.49 | 118.45 | 44.44 |
| 100 ms SQLite lock | done | 252.70 | 135.19 | 116.77 | 44.81 |
| 100 ms SQLite lock | retry | 244.82 | 130.49 | 115.92 | 44.80 |

Separate allocation-traced processes (one per mode, excluded from RSS/timing
comparisons) peaked at 576,438 / 576,494 / 576,449 bytes for fresh/done/retry.
These are Python allocations, **not** total memory. Peak process RSS around
44–45 MiB describes this synthetic selection harness, not the running Atrium
service, media providers, transcoders or three-node capacity.

### Filesystem and SQLite breakdown

Completed no-delay scan, median of three. All timings below are inclusive and
instrumented: enumeration includes its stat calls, and revision includes stat.
Do not sum rows. CPU here uses the executing thread's clock; the table above uses
whole-process CPU time. Concurrent work can make CPU slightly exceed wall time.

| Operation | Calls | Wall ms | Thread CPU ms | Loop-thread calls |
| --- | ---: | ---: | ---: | ---: |
| path_stat | 18150 | 25.05 | 24.86 | 1 |
| sqlite_connect | 48 | 1.94 | 1.95 | 1 |
| sqlite_execute | 6097 | 26.62 | 26.70 | 3 |
| enumeration_next | 6001 | 51.37 | 51.41 | 0 |
| revision | 6000 | 14.09 | 14.07 | 0 |
| sqlite_fetchone | 6001 | 7.07 | 7.13 | 1 |
| sqlite_close | 48 | 0.58 | 0.58 | 1 |
| sqlite_commit | 1 | 0.00 | 0.00 | 1 |

The 18,150 stat calls comprise about three per file plus directory/state probes.
These are Python-level `Path.stat` calls, not kernel syscall or NFS RPC counts.
SQLite executes 6,000 per-path SELECTs plus schema/state queries (6,097 calls in
all), and opens 48 connections including the outer journal connection.
Fresh scans advance enumeration only 12 times and make 152 stat calls.

For fresh no-delay scans, all 13 commits run on the loop, but take only 0.166 ms
median total wall time on tmpfs (0.167 ms thread CPU). The injected exclusive lock
raises loop lag from 1–2 ms to 116–118 ms across the three modes. Initial journal
schema queries execute on the loop; this is a real blocking risk even though
selection queries run in worker threads. The exclusive lock is held for a nominal
100 ms; SQLite retry scheduling and OS scheduling explain longer elapsed waits.

Revision sleeps change completed scan wall time from 129 ms to 6.13 s while CPU
rises to 1.14 s; retry shows the same shape. A requested 0.2 ms sleep is not an
accurate simulated NFS latency: scheduler granularity and wakeup overhead matter.
Wall minus CPU is not a direct I/O wait counter. SQLite method timing includes
query execution and possible waits; this experiment isolates lock sensitivity,
not real production contention or disk fsync latency.

## Reused VM evidence and differences

Claude's 14 December report and all 30 checkpoint records were read from
`Atrium-Control/runs/claude-chat-r1-2026-12-14/`. Every checkpoint's result counts
and exact selected paths were revalidated. Its reported source/hash prefixes
match the full current source hashes saved with the Docker results.

The VM used Linux aarch64, 4 vCPU, Python 3.12.16 and SQLite 3.53.1 (as recorded by
that run). Its final summary failed on the absent cgroup `cpu.max` file; all 30
checkpoint measurements survived. The Docker suite completed normally, exit 0.

| No-delay metric | Claude VM | Docker tmpfs |
| --- | ---: | ---: |
| Fresh wall | 162 ms | 8.70 ms |
| Completed wall / CPU | 376 / 370 ms | 128.66 / 128.51 ms |
| Retry wall / CPU | 403 / 395 ms | 124.14 / 124.09 ms |
| Fresh commit total wall | 113 ms | 0.166 ms |
| Locked fresh / completed maximum loop lag | 121 / 130 ms | 118.45 / 116.77 ms |

Same workload shape does not imply matching absolute performance. Runtime,
filesystem, scheduling and host load differ. The VM's slow commit wall/CPU gap is
consistent with storage waits, but the harness does not trace fsync itself;
its report's fsync attribution and predictions for SD/NVMe/NFS are not directly
established by these measurements. Keep journal durability and recovery semantics
intact when evaluating batching or journal-mode changes.

Earlier baseline/current selection improvements remain documented in
[pi-metadata-scan.md](pi-metadata-scan.md); those traced timings were not rerun or
mixed with the new untraced samples.

## Reproduction and evidence

```sh
docker compose -f ops/pi-pilot/compose.yml run --rm --pull never --no-deps tests ops/pi-pilot/profile_metadata.py --suite > docs/performance/2026-12-15-python-profile.json 2> docs/performance/2026-12-15-python-profile.log
```

- [Raw results and exact package/runtime versions](2026-12-15-python-profile.json)
- [Per-sample checkpoints](2026-12-15-python-profile.log)
- [Command, source hashes and image identity](2026-12-15-python-profile-manifest.json)
- Harness: `ops/pi-pilot/profile_metadata.py`; unchanged from the successful
  12-sample smoke check and Claude VM run. Each child has a 60-second timeout;
  the suite checkpoints each completed sample to stderr.
- Runner image `atrium-pi-pilot-tests:local`, Linux ARM64,
  `sha256:47d1f25ce00f878e928c28f76f2601f5eb7a251d8996e8d17a47722dbe491d3b`.
- Python 3.12.13, GCC 14.2.0, SQLite 3.46.1;
  Linux 6.10.14-linuxkit-aarch64, glibc 2.41.
- Observed cgroup: CPU `200000 100000` (2 CPUs), memory `1610612736`
  (1,536 MiB), swap `0`. No network, non-root, read-only source/root,
  disposable tmpfs fixtures; no production mounts, devices or Docker socket.

Verification: all 30 Docker samples and 30 saved VM samples have expected result
counts and exact selected paths. Nine condition/mode groups each have three
untraced repetitions; three additional traced samples omit RSS. Runtime source
hashes match the checkout. Profiler AST parsing and `git diff --check` passed.
No backend regression suite rerun was needed because no backend code changed.

## Scope and next dependency

R1 measurement is complete; R2 ranking remains on its own task. Candidate work is
bounded query batching, fewer repeated stats, and a thread-owned SQLite journal
path that preserves recovery/durability. These are hypotheses to benchmark, not
speedup promises. Directory mtime alone cannot safely detect changes to existing
file contents; do not assume unchanged directory metadata means unchanged tracks.

No live services, device access, deployment, pushes, purchases or paid API calls.
The prior denied process-inspection attempt was stopped; after user approval,
this confirmation run needed no host process inspection or new permission.
The interrupted 14 December Docker run left three checkpoints and no combined
JSON; those files are preserved as partial historical evidence, not counted here.

Physical Pi 5 storage, thermals, NFS behavior and real application concurrency
remain unmeasured and outside this task. A synthetic CPU-bound scan is not proof
that the whole app is CPU-bound or that three Pi 5s need a Rust rewrite.

Pending vault entry (vault is outside writable roots): “2026-12-15: R1 Python
profiling completed with 30 isolated Docker samples; CPU-bound completed/retry
selection and SQLite lock-induced loop blocking confirmed. Raw results and
VM comparison: docs/performance/python-rust-profile.md. No backend changes.”
