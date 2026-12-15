# Atrium backend / Pi migration status

Updated: 2026-12-14. Working branch: `codex/pi-pilot`; starting HEAD: `203e944`.

## Native playback negotiation (14 December, Paperclip ATR-5)

Implemented optional strict Android Media3 capabilities on Watch play; preserved
absent-client browser behavior and account authorization. Native profiles have
bounded container/codec/height/profile/channel/bitrate declarations, quality caps,
source-aware audio re-negotiation and explicit direct-play/HLS diagnostics.
Embedded audio/subtitle switching remains G2; native sessions do not share browser
room encodes. Exact request/response is in [the contract](pi-playback-contract.md).

Verification: network-disabled, read-only pilot container, full backend suite:
**860 passed**, including **26 new native-profile cases**, one existing
Starlette/httpx deprecation warning. The first new-test run expected foreign
progress denial to be 404; the established contract is 403, and the assertion was
corrected without changing authorization. `git diff --check` passed.
No device access, pairing, production service access, deployment or push. Real
Jellyfin/device decoding remains a hardware acceptance gate. Existing metadata
milestone files preserved; this change adds the capability service/test and updates
Watch plus this status/contract.

## Metadata verification follow-up (14 December, Paperclip ATR-4)

Reviewed the preserved 13-path milestone in `/Users/connor/Documents/Atrium`,
still on `codex/pi-pilot` at `203e944`. The access observations and test results
below this section describe the earlier milestone run, not fresh service checks.
No production access or full-suite rerun was performed for this follow-up.

- Fixed the old book/audiobook comparison invocation: `compare.py` now accepts
  `--baseline-source`, preserving its default Git baseline behavior. The
  [runner README](../ops/pi-pilot/README.md) exports trusted baseline source on
  the host and runs the comparison with container dependencies and backend import
  path. It requires no Git binary or linked-worktree metadata inside the container.
  The older command in [the pilot plan](pi-pilot.md) now points to that procedure.
- Eight isolated Python 3.14 standard-library synthetic checks passed against
  AST-extracted, unchanged selection functions using temporary files and SQLite:
  budgets 12/270, 128-candidate batch boundary, done/cooldown/expired retries,
  changed revisions, zero/negative budgets, shared budget across roots,
  hidden files/symlinks, unavailable candidates and off-loop revision reads.
  The first fixture run used macOS's unresolved `/var` alias; resolving the
  temporary root corrected fixture journal keys and expectations. No application
  change was needed. These checks do not replace full-module integration tests.
- Both comparison CLI modes passed book/audiobook parity assertions with synthetic
  files and a stubbed cover URL helper. This validates baseline loading and scan
  parity, not the real backend dependency/import chain in the container.
- Rechecked the saved benchmark JSON: all three baseline/current pairs have equal
  selected paths and result counts in fresh, done and retry modes. Connor's
  verified parity and **834 passing tests** remain the full-suite evidence;
  they are not claimed as a new run here.
- No selection regression found in the reviewed scope. Traversal ordering, shared
  repair budget, journal schema, retry criteria, per-track commits, scan recovery
  and existing persistence safeguards remain intact. Selection connections stay
  within their worker thread; no SQLite connection crosses threads.
- Bound clarification: 128 counts yielded audio candidates, not all directory
  entries or syscalls. A generator advance may traverse many excluded files;
  `os.walk` materializes each directory. Full completed-library traversal, batch
  overhead, and non-interruptible filesystem calls remain limitations. Cancellation
  can leave an in-flight read batch running; this review did not re-run the existing
  cancellation or real-audio integration tests.

Verification blockers: the sandbox denied the Docker socket, and automatic
approval review rejected the escalation with `approval request failed`. Thus the
documented container command still needs execution in an authorized environment.
The local Paperclip API was also unreachable in the sandbox and its escalation
was rejected with the same reason, preventing an issue-status/evidence update.
No credentials, services, devices, deployments, purchases or Git history changed.
The existing 13 paths are retained; only README/status/pilot documentation was
updated within that set, plus the small tracked `compare.py` CLI addition.
SHA-256 checks confirmed the other ten milestone paths remain byte-identical.
`git diff --check` passed. Obsidian log writes also required escalation outside
the workspace and were rejected. Pending entry for `Projects/Homelab.md` and
`Agent Log.md`: “2026-12-14: ATR-4 preserved the metadata milestone, added the
isolated comparison invocation and passed eight synthetic selection checks;
container verification and Paperclip updates remain blocked by access approval.”

## Scope and safeguards

Implement and measure backend improvements, audit resource/storage dependencies,
and prepare isolated Linux ARM64 rehearsal and playback contracts. No production
deploy, pushes, disk changes, or edits to AtriumOS or original checkouts.
Physical Pi, NAS, projector and Wi-Fi acceptance remain pending hardware access.

## Verified access

- Workspace: `/Users/connor/Documents/Codex/2026-12-13/new-chat-5/pilot`, initially clean.
- Backend source, repository instructions, both parent handoff documents and
  `docs/pi-pilot.md` read. Obsidian start/index/project/infrastructure/code index accessible.
- Docker Desktop engine 28.3.3, Linux aarch64, 10 VM CPUs, 8,218,034,176 bytes VM RAM.
- Original Mac checkout remains at `29b8a41`, an ancestor of the pilot.
- Running Atrium image: `pimedia-mac:pwa-nofade-web815`, ARM64,
  `sha256:dbdcdbd3a533dfd9bc4c1afedc986a97f110c3021aad75d19ad8f3ba727fe1cc`.
  The pilot is not the deployed release; reconcile source before integration.
- Read sibling `AtriumOS/docs/ANDROID_TV_API_GAPS.md` (14 December) only.

## Completed implementation milestone

1. [Worker/database/storage/ARM64 inventory](pi-backend-audit.md) and synthetic metadata benchmark.
2. Bounded off-loop metadata selection with regression tests preserving repair journal,
   retry, copy-on-write and account boundaries.
3. Resource-limited, network-disabled test harness using synthetic files and state.
4. [Playback contract review](pi-playback-contract.md), placement comparison and rollback rehearsal instructions.

## Evidence so far

One live read-only sample: Atrium 268.9 MiB / 0.84% CPU, Jellyfin 678 MiB,
Navidrome 84.18 MiB, Audiobookshelf 68.39 MiB, Transmission 22.78 MiB,
browser helper 115.8 MiB. Immich server/ML/Postgres/Valkey total about 1,221 MiB.
These are instantaneous Docker figures, not idle averages or peak capacity estimates.
Existing scan optimisations from `61f9b95` are present and will not be reapplied.

## Tests and next action

Baseline: 46 focused tests passed, including the formerly blocked loopback socket
reuse check. After bounded metadata selection: 53 focused tests passed, including
seven new budget/threading/retry/overlap/cancellation regressions.

First broad run: 830 passed, four installer tests failed because Docker tmpfs mounts
default to `noexec`, preventing their fake Docker executables from running. The
harness now explicitly allows execution only in its ephemeral `/tmp`; it still
has no Docker socket or network. Rerun: **834 passed** in 14.96 s, one existing
Starlette/httpx deprecation warning. The test image has Python 3.12.13 and runs
the checkout source. Cgroups confirm 2 CPUs, 1,536 MiB, zero swap and 128 PIDs.

Three sequential baseline/current benchmark pairs produced identical selected paths
and counts. Fresh stat calls: 12,127 → 152; completed-library Python allocation
peak: 3,121,122 → 77,351 bytes; median maximum heartbeat delay: 7,680.91 → 121.28 ms.
Cooldown-pass elapsed time increased 12.2%; full traversal is still necessary.
See [report and raw data](performance/pi-metadata-scan.md). These are synthetic
M4-hosted Linux observations with injected metadata waits, not Pi/NFS measurements.

The older book/audiobook comparison script failed on host Python 3.14 because its
backend import/dependencies were not configured; no packages were installed on the
host. Its scan regressions passed in the full container suite. New metadata
comparison is self-contained through the isolated runner.

## Open gates and next action

- Hardware unavailable: drive inventory/backup restore, local state placement,
  Ethernet/NFS/Wi-Fi throughput, projector codecs, thermal/peak memory and 48-hour trial.
- Native profile negotiation is implemented and tested with fake Jellyfin;
  embedded track switching and device pairing remain future milestones.
- `kepubify` is absent from the observed runtime; slskd/Workout/native Pi services
  need parity checks. Keep Immich/browser peak workloads on the current host until measured.
- Reconcile against the exact web815 release before integration. No commit, push,
  production deployment, disk change or AtriumOS edit performed.
- Next code slice: AtriumOS integration with the documented native profile contract.
  Next hardware slice: read-only
  drive/mount inventory, then placement A/B rehearsal with cloned state.

## Short handoff

Continue on `codex/pi-pilot`, HEAD `203e944` plus uncommitted changes. Start with
this status and `ops/pi-pilot/README.md`. Run `docker compose -f
ops/pi-pilot/compose.yml run --rm tests` for the backend suite. The scanner still
uses the original journal schema, so this patch needs no data migration. Keep
production and the sibling AtriumOS repository unchanged. Review Claude's API
gap document again before implementing native negotiation.
