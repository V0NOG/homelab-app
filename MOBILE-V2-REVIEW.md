# PiMedia mobile v2 — review handoff

2026-11-01. Implementation ready for review; keep PR #15 draft. Do not merge or deploy.

## Open it

- PR: https://github.com/V0NOG/homelab-app/pull/15
- Branch/worktree: `codex/pimedia-mobile-v2`, `/Users/connor/Documents/homelab-mobile-v2`.
- Preview: http://127.0.0.1:8012 — fixture data, not the live library.
- Start preview: `python3 demo/server.py --port 8012` from the worktree.
- Approved mock: `/Users/connor/Documents/PiMedia-Mobile-Redesign/v2/index.html` and `v2/review-v2.md`.
- Review at 393×852 iPhone and 412×892 Android/Homeport, plus tablet/desktop.
- Shared handoff: `/Users/connor/Documents/V0NOG/Projects/PiMedia Mobile Redesign.md`.

## Changes in this continuation

Merged Claude's review branch at `542b60d` normally. PR #16's fixes are included: feature routing, clean scoped search, readable downloads, Android search/avatar/FAB, detail actions and demo poster images.

Now Playing uses SVG icon actions, volume and lyrics/output/queue controls. Music's expanded-player event opens this view; existing queue, playlist, offline, recommendations and track-details actions remain reachable. iOS volume uses device buttons. Lyrics show when supplied by the track; output selection uses browser capabilities with a device-controls fallback.

Manga has the mock's two floating glass bars. Settings retains chapter/page navigation, scroll/paged modes, resume and visibility preferences, bookmarks, offline saves, reports and other reader tools. The once-only iOS install hint sits above the tab bar; toasts sit below the toolbar. Mobile JS/CSS and #pm2 markup are readable multiline code. Assets are version 472.

Homeport Back routes through `Alpine.store('app').goBackOrHome()`; Home root no longer revives stale legacy navigation. A native instrumentation test sends Android Back key events through MainActivity, with deterministic WebView state. Browser tests exercise actual Alpine navigation separately.

## Validation

- Committed Playwright suite: `npx playwright test --config playwright.mobile-v2.config.js` starts its own demo on 8013. **16 passed**, covering both phone profiles, tabs, Watch/detail/back, search chips, sheets, Android toolbar, reader, player, empty/error/non-admin states and no page errors.
- Full backend suite: **429 passed, 2 failed**. Both failures are existing HiveToons gap-fill expectations also reproduced on main. The previously intermittent empty-book-recommendations test passes in this run.
- Final player and reader screenshot inspection completed against the demo. Screenshots under ignored `artifacts/mobile-v2/`.
- CI workflow `mobile-v2-checks.yml` builds the debug APK and runs emulator Back-key instrumentation, plus browser regressions. APK compilation and both Homeport instrumentation tests passed in CI (run 41304605260). That run also attempted bundled plugin tests and failed on unrelated Cordova test dependencies; the workflow now explicitly runs `:app:assembleDebug :app:connectedDebugAndroidTest`. Check the latest Actions run for the final workflow status. Physical-device testing is still required.

## Review limits

No main merge, deployment, signing-key access or live-library mutation. Main checkout stays on main. Demo tests do not establish real-device WebKit playback, physical Android behavior, or availability of live services.

Direct Jellyfin video playback retains device-local resume and format-error fallback; transcoding, alternate audio and subtitle injection remain outside this implementation. Server history remains separate. Review real media playback and rotation on devices before release.

After Connor approves and merges, deployment is a separate explicit action: pull main in `/Users/connor/Documents/homelab` and rebuild mac-pimedia. Do not deploy as part of this review.
