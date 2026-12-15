# R2: ranked Python fixes and prototype validation

15 December 2026. Ranking and runner validation complete. **Rust no-go on present evidence. The supplied prototype is not accepted for integration:** performance gains reproduce, but cancellation during connection opening bypasses cleanup. No implementation was applied or committed in the shared checkout.

## Ranked evidence

1. **Batch pending-track SQLite lookups.** R1's completed scan executes 6,097 queries and 6,001 fetchone calls. The prototype reduces these to 613 executes and one fetchone using bounded IN queries. This reduces repeated query/row handling, not a heavy computation suitable for Rust. It retains 48 connections per full scan: connection reuse is still a separate candidate, not an achieved improvement.
2. **Reuse enumeration metadata.** R1 makes 18,150 Python Path.stat calls per completed scan. The prototype uses scandir and one cached DirEntry stat per audio candidate, keeping revision() fresh elsewhere. This removes redundant per-file work. The unchanged profiler only intercepts Path.stat; its new count of 50 excludes DirEntry.stat and is NOT the total syscall count. d_type availability depends on filesystem; one syscall per file is not guaranteed on every NFS implementation.
3. **Move journal work off the asyncio loop, preserving ownership and durability.** R1's nominal 100 ms SQLite lock yields 116–118 ms maximum loop lag. The prototype lowers this to about 2.5 ms in the synthetic harness. This addresses responsiveness under I/O waits, not CPU throughput. Connection acquisition must become cancellation-safe before integration (finding below).
4. **Defer commit batching and journal-mode changes.** Docker tmpfs commits were already cheap (0.166 ms total for fresh scans); the VM's 113 ms commit time is storage-sensitive evidence, not a direct fsync trace. Keep per-track recovery intent and commits. Production's 3.1-second pauses also reduce the relevance of optimizing this synthetic fresh-scan throughput. WAL/synchronous=NORMAL requires a separate durability decision and storage measurement.
5. **Do not use directory mtime alone to skip scans.** Editing existing file contents need not change its parent directory's mtime. A trustworthy change journal or another invalidation mechanism would be needed. No such optimization is justified now.

Ranks 1 and 2 form the strongest throughput candidate. They were measured together, so no individual speedup is established. Rank 3 is the strongest responsiveness candidate. There is no identified compute kernel that justifies Rust.

## Runner comparison

Same unchanged profile harness, 6,000 synthetic files, three untraced repetitions per condition/mode and three separate allocation-traced samples. Values are medians; loop lag is the median of sample maxima over a 5 ms heartbeat, not application request p95. Baseline is the saved, verified R1 run from this morning, not a newly interleaved A/B run.

| Condition | Mode | Wall ms before → after | CPU ms before → after | Maximum loop lag ms before → after |
| --- | --- | ---: | ---: | ---: |
| Local tmpfs | fresh, budget 12 | 8.70 → 5.08 | 8.46 → 4.97 | 1.67 → 2.53 |
| Local tmpfs | completed | 128.66 → 64.80 | 128.51 → 64.56 | 1.42 → 1.90 |
| Local tmpfs | retry cooldown | 124.14 → 52.65 | 124.09 → 52.44 | 1.41 → 1.05 |
| 100 ms lock | fresh | 126.70 → 128.53 | 6.49 → 7.87 | 118.45 → 2.56 |
| 100 ms lock | completed | 252.70 → 167.37 | 135.19 → 49.62 | 116.77 → 2.51 |
| 100 ms lock | retry cooldown | 244.82 → 168.23 | 130.49 → 48.62 | 115.92 → 2.51 |

Completed/retry no-delay CPU fell approximately 50%/58%. Peak process RSS increased from about 44–45 MiB to 47–48 MiB, rather than reproducing the VM claim of unchanged RSS; these high-water values include imports and fixtures and do not establish which code accounts for the difference.

All 30 new samples have exact expected selected paths and result counts: 12 checked for fresh, zero for completed/retry, no updated tracks or requested scans. Harness SHA-256 matches R1. The revision-delay samples are retained but **excluded from before/after speedup claims**: selection now bypasses revision(), so the old delay hook no longer represents selection filesystem latency. DirEntry-level injection or real approved storage measurements are needed.

No subprocess, tagger, provider or transcode work was measured: enrich is stubbed, network forbidden, local synthetic files only. Wall ≈ CPU for completed/retry local scans supports CPU-dominated per-file bookkeeping in this harness. Lock waits and injected sleeps are waits; wall−CPU is not a direct NFS/I/O counter. No Pi 5, NFS, SD-card or production-concurrency result is claimed.

Environment: existing local ARM64 test image, Python 3.12.13, SQLite 3.46.1, Linux 6.10.14-linuxkit-aarch64. Observed cgroup CPU quota 200000/100000 (2 CPUs), memory 1,610,612,736 bytes, swap 0. Network disabled, non-root, read-only source/root, disposable tmpfs fixtures. Exact packages, commands and hashes are in profile.json and manifest.json.

## Review and acceptance

- Full backend suite: **860 passed**, one existing Starlette/httpx warning. The first runner copy omitted tools/ and docs/brand/, causing collection/asset failures; adding those test inputs produced the clean full run. No backend changes were used to resolve those fixture-copy failures.
- Existing traversal-budget, retry, symlink, overlap, cancellation-during-selection and browser/native playback tests pass.
- **New cancellation reproduction fails.** In sync_once, `db = await asyncio.to_thread(locked, connect, False)` precedes the try/finally. Cancel while connect is blocked: the caller exits, then the worker returns an unowned connection. The explicit close is never called. `check_open_cancellation.py` deterministically demonstrates this with a tracked connection and threading events; cancellation.log records `connection_closed: False`. A guard around later operations does not cover acquisition. Fix by retaining ownership of the opening task and ensuring late results are explicitly closed; test cancellation during opening, writing and cleanup before integrating.
- **Recovery-intent commit still blocks the loop.** enrich calls before_write synchronously. prepare_scan acquires a threading lock and commits on that calling thread. The profile stub never invokes it, so ~2.5 ms measured lag cannot be generalized to actual audio repairs. Preserve the before-write durability ordering while evaluating off-loop execution separately.
- Broad test success does not override the new lifecycle failure. The prototype is retained as a reviewed candidate, not committed. The source checkout's pre-existing metadata/playback changes remain untouched.

## Reproduction and next dependency

Apply reviewed-prototype.patch to a disposable copy of the current uncommitted source (baseline module hash in manifest.json). Include backend/, frontend/, mobile/, tools/, docs/brand/ and ops/pi-pilot/ for full-suite parity. Run the exact commands in manifest.json sequentially. The compose file mounts that copy read-only and uses the existing local image with `--pull never --no-deps`; no rebuild, provider call or production service is needed.

R2 ranking and prototype acceptance decision are complete. Before any integration, Backend must repair the acquisition-cancellation lifetime and cover it with regression tests, then repeat validation for the revised candidate. R3 can establish a reproducible baseline using the preserved source and these explicit candidate limitations; hardware access remains a separate approval gate. R5 should retain Rust no-go until Python improvements are safely integrated and actual Pi storage/concurrency is measured with device approval.

Evidence: profile.json, profile.log, tests.log, cancellation.log, check_open_cancellation.py, reviewed-prototype.patch and manifest.json. R1 source evidence: docs/performance/2026-12-15-python-profile.json and the Paperclip R1 report. No production, hardware, real data, deployment, pushes or paid API usage.

Pending vault entry (outside writable roots): “2026-12-15: R2 ranked bounded SQLite batching, scandir stat reuse and off-loop journal work; isolated prototype reduced completed/retry CPU ~50–58%, 860 tests passed, but acquisition-cancellation cleanup repro failed. Prototype not integrated; Rust no-go. Evidence: docs/performance/r2-2026-12-15/report.md.”
