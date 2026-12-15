# Isolated ARM64 backend rehearsal

Run from the repository root. This is a test runner, not a deployment Compose file.
It never starts the application's lifespan or real download workers as its entrypoint.
The existing tests mock integrations; the network namespace also blocks egress.

The default base is the locally available `pimedia-mac:pwa-nofade-web815` runtime.
Observed base image ID: `sha256:dbdcdbd3a533dfd9bc4c1afedc986a97f110c3021aad75d19ad8f3ba727fe1cc`.
The runner adds pinned pytest/pytest-asyncio; transitive packages and base image
contents still need version/digest capture for reproduction on another machine.
It runs the checkout's source via `PYTHONPATH`, not the source baked into the base.

```sh
docker compose -f ops/pi-pilot/compose.yml build tests
docker compose -f ops/pi-pilot/compose.yml config --quiet
docker compose -f ops/pi-pilot/compose.yml run --rm tests
python3 ops/pi-pilot/compare_metadata.py
```

If the base is unavailable, build a **separate local image** with
`docker build -t atrium-pilot-runtime:local -f ops/pimedia/Dockerfile .`, then set
`PILOT_BASE=atrium-pilot-runtime:local` for the runner build. Do not rebuild or
replace a production service. This does not package the signed Homeport APK.
The test build downloads test dependencies; test/benchmark execution has no network.

Runtime limits: 2 CPUs, 1,536 MiB memory, no swap, 128 PIDs, non-root UID 1000,
read-only root and repository, no Docker socket, no host ports, no devices,
no production data/config mounts, all capabilities dropped. `/tmp`, `/home/von`
and `/mnt/media` are size-limited disposable tmpfs. `/tmp` permits execution so
installer tests can run their fake Docker shell program; the real daemon is
never available inside the container. `--rm` removes each test container.
Do not add production env files, host networking, daemon sockets or media mounts.

`compare_metadata.py` reads the baseline module from Git, mounts that temporary
source read-only, and runs baseline/current sequentially three times. It asserts
identical selected paths and result counts. Fixtures are 6,000 tiny synthetic MP3
pathnames in 100 directories, not valid audio. Enrichment and Navidrome scanning
are replaced, so no provider or library bytes are involved. Each run has fresh
state for new files, completed files and delayed retries. The optional 0.2 ms
sleep per revision models a metadata wait; actual scheduler delays can be larger.
It is not a measured NFS latency. Use `--revision-delay 0` for an unmodified local
filesystem run. This measures Python stat calls, allocation peak and loop heartbeat,
not NFS RPCs, media quality, Pi thermals or production end-to-end response latency.

The host wrapper needs Docker socket access. In a sandbox, approve that specific
command rather than exposing the socket inside the test container. It writes
temporary baseline source only and emits JSON; redirect output to a chosen evidence
file if wanted. `metadata_benchmark.py --source` accepts trusted Python source only.

The existing `probe.sh` and `formats.py` are for later read-only Pi observations.
The older `compare.py` needs the backend import path and dependencies even though
its fixtures are synthetic: audiobook results import the cover URL helper. Do not
run it with an unconfigured host Python or install backend packages on the host.
After the runner image has been built, run this from the repository root:

```sh
pilot_baseline_dir=$(mktemp -d /tmp/atrium-book-baseline.XXXXXX)
git show 500ea6e:backend/app/services/media/library_scan.py > "$pilot_baseline_dir/library_scan.py"
docker compose -f ops/pi-pilot/compose.yml run --rm --pull never --volume "$pilot_baseline_dir:/baseline:ro" tests ops/pi-pilot/compare.py --baseline-source /baseline/library_scan.py
```

Stop if the Git export fails; the baseline commit must exist locally. The export
contains source only, not credentials or application state. The container uses
`PYTHONPATH=/workspace/backend` and the runner's installed dependencies. Git is
needed only for the host export, so this also works with a linked-worktree `.git`
file whose target is outside the repository mount. `--baseline-source` executes
trusted Python source; never supply an untrusted file. The temporary source
directory is left for inspection; fixtures and state disappear with the container.
The command does not build/pull an image or start the application. It inherits the
network, resource and mount restrictions above. Success is exit code zero after
four metric lines; both book and audiobook result lists must compare equal.
Python stat counts can vary by Python version; compare parity, not exact counts.
This command still needs a Docker-enabled verification run in the current agent
environment; the prior host import failure alone is not a parity failure.
Existing book/audiobook regression tests run in this harness.
Do not run a media path probe until hardware and mount identity are verified.
See `docs/pi-backend-audit.md` for backup/cutover/rollback gates and
`docs/pi-playback-contract.md` for native-client acceptance.
