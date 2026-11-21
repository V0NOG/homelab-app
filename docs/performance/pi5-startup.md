# Atrium startup cleanup — 18 November 2026

Target: a Raspberry Pi 5 serving phones, computers and tablets. The Pi serves
requests; client devices execute Alpine and render the UI. This work changes the
shared web frontend, without changing backend routes, media data or credentials.

## Findings and changes

- `x-show` hid unopened pages but still initialized their controls, templates and
  reactive effects. `PiMediaPanel` now keeps each view model available to phone,
  offline and reader bridges while deferring its direct-child UI with `x-if`.
  The first visit mounts a page once; subsequent navigation keeps its DOM, form
  state and readers. Global playback controls remain available independently.
- Desktop authentication scheduled Music, Watch and Books initialization after
  three seconds. The phone script separately fetched playlists, books, up to
  1,000 songs and torrents, even on desktop. Both unconditional warm-up loops
  are removed. Tab selection and sustained desktop hover still load on demand.
- The original Home cinema screen and two activity layouts were permanently
  hidden behind their replacements. Removed that markup and 22 unreferenced
  helpers. Retained the current Home sections, review/queue actions, services,
  shared readers, recommendations and Workout access through the current app
  switcher. Home search focus now targets the current desktop search input.
- Removed reviewed unreachable selector branches across the base and override
  stylesheets, regenerated the glass sweep, and removed the old canvas backdrop
  covered by the current opaque scenic backdrop. About 136 KB removed from the
  snapshotted source files. This is conservative dependency-based removal, not
  a CSS-coverage purge based only on the Home screen.
- Offline installation caches the entire existing shell in batches of four,
  rather than requesting all assets together. The dynamically loaded phone
  stylesheet is no longer cached twice under bare and versioned URLs. A failed
  asset still fails installation; the existing worker is not replaced by an
  incomplete shell. Offline media and artwork caches are unchanged.
- Visual review found a pre-existing 900px layout bug: a nested Home feature card
  became a single grid column because its parent uses `display: contents`.
  It now spans the grid on tablets; desktop compact-card rules still apply.

`app.css` is still a live dependency. `manga.js` supplies the current cinema
reader, and the phone shell uses shared book/manga/offline view models. Removing
those whole files would remove working features. Their names are not sufficient
evidence that they are obsolete.

## Measurements

Three fresh Chromium contexts per width, 4× CPU throttling, 10 seconds of
observation after navigation, read-only demo media. Service workers are blocked
in this benchmark to isolate page startup; precache behavior has separate tests.
External artwork/catalogue requests are blocked. Original edited-file snapshots
were replayed for the baseline. These are comparative browser measurements,
not Raspberry Pi hardware results or authenticated large-library latency tests.

| Median | Desktop before → after | Phone before → after |
|---|---:|---:|
| Alpine initialized | 1,033 → 370 ms | 900 → 368 ms |
| Total long-task time | 1,309 → 370 ms | 902 → 247 ms |
| Longest task | 756 → 220 ms | 763 → 247 ms |
| Live DOM elements | 13,952 → 2,267 | 13,956 → 2,271 |
| Selected Alpine bindings | 4,414 → 622 | 4,414 → 622 |
| API requests | 36 → 26 | 46 → 35 |

Raw samples: [2026-11-18-startup.json](2026-11-18-startup.json).
The binding metric counts `[x-text],[x-show],[x-effect],[x-for]` on live DOM nodes;
it is not a count of every internal Alpine effect. Phone Shadow DOM is not
included in that DOM count in either measurement.

A read-only spot check of the running Mac before deployment returned `/health`
in 3.5 ms and the compressed homepage in 25.8 ms (207,409 bytes). Atrium used
about 231 MiB and 3.5% CPU in one `docker stats` sample. That supports prioritizing
client startup and unnecessary request traffic, but does not characterize the
Pi/NAS under concurrent playback, scanning or downloads.

## Verification and maintenance

- 140 Node tests, including complete precache coverage and failed-install behavior.
- 46 targeted Python tests covering frontend/reader contracts and conservative CSS
  pruning (mixed selectors, nested conditions, literals and idempotence).
- 40 browser checks across Chromium/WebKit: responsive startup/navigation, phone
  reader handoff, state retention, artwork, player motion and Jam. The four
  responsive startup cases were rerun after the final Home focus/tablet fix.
- Checked layouts at 1440, 1100, 900 and 390 pixels; no JavaScript page errors in
  the startup suite or the twelve recorded benchmark runs.
- Mac development container rebuilt and healthy; served HTML/JS/CSS/SW match
  local source byte-for-byte. Android download returns 200. A fresh real browser
  installed all 76 shell assets (one phone stylesheet), then reloaded offline
  successfully with no JavaScript errors.
- Asset version 764; service worker `pimedia-shell-v781`. Native iOS46 was not rebuilt.

Reproduce with the read-only demo in a separate terminal:

```sh
python3 demo/server.py --host 127.0.0.1 --port 8010
PIMEDIA_BASE_URL=http://127.0.0.1:8010 node tools/measure-startup.cjs
PIMEDIA_BASE_URL=http://127.0.0.1:8010 npx playwright test tests/e2e/startup-performance.spec.js --workers=1
node --test tests/*.test.cjs
PYTHONPATH=backend .venv/bin/python -m pytest backend/tests/test_legacy_css_cleanup.py
```

`tools/prune_legacy_css.py` uses an explicit inventory of retired classes and
refuses to prune if those names appear in runtime HTML/JS. Do not expand that
inventory from one screen's coverage results. Run `python3
tools/build_glass_sweep.py` after changes to the base stylesheet. New pages must
use the `PiMediaPanel` wrapper and mount-on-first-visit templates if they should
stay out of startup.

## Pi validation still required

No Pi deployment was performed. Test a cold login and every media section on the
actual Pi with its real library/NAS, then repeat while downloads, scanning and
playback are active. Inspect Settings' request timing diagnostics and server
resource usage separately from client long tasks. Exercise seeking, reader
resume, queue review, offline reload and account changes on the actual client
devices. The browser fixture tests do not establish real playback or NAS latency.

## Music follow-up (web765 / SW782)

- Song rows support a deliberate rightward swipe to queue, with a temporary
  indicator, reduced-motion support, cancellation, scroll/edge-back protection
  and click suppression. The same gesture routes to Jam while joined, or uses
  saved audio when offline. No per-row listeners or persistent hidden cue nodes
  are added; background row updates wait for the gesture to end.
- Discover shares one exclusion rule across phone, tablet and desktop. Library
  recommendation sections stay available to other consumers, but never enter
  Discover. Completed imports override stale `missing` flags. This uses the
  server's existing per-viewer discovery matches and does not fetch a full
  library on startup. Already-open phone Discover refreshes on music changes.
- 144 Node tests and 48 focused Python tests pass. The 34 responsive startup,
  Jam and player browser checks pass; focused gestures also pass in WebKit and Firefox.
  Chromium's native touch-input check confirms vertical scrolling and exactly
  one queue addition. Physical Pi/NAS latency remains unmeasured.
- Release publishing keeps the signed APK on the build runner through image
  assembly; optional Actions artifact storage cannot block delivery. Frontend
  unit tests now run alongside backend tests before image publication.

## Watch stream connection reuse

The Watch proxy reuses a bounded pool of connections to Jellyfin for HLS
playlists and segments, direct-file ranges, and WebVTT subtitles. Each
request still has its own HTTPX client state, including headers, cookies and
redirect handling. The application closes the pool on shutdown and releases
each response when a viewer finishes, disconnects or seeks.

A local HTTP/1.1 integration test sends a playlist, segment, range request and
subtitle request. The four responses share one upstream TCP connection and
preserve media bytes, range status and cookie isolation. This reduces
connection setup on supporting servers. It does not change Jellyfin's
codec, bitrate or transcode decisions, and it has not been benchmarked on
the physical Pi.
