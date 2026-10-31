# PiMedia mobile v2 — review handoff

2026-10-31. **Work in progress. Do not merge or deploy yet.** Connor approved implementation of the updated v2 mock and now wants Claude to review and assist.

## Open it

- Worktree: `/Users/connor/Documents/homelab-mobile-v2`
- Branch: `codex/pimedia-mobile-v2`, based on `7d256a3`.
- Local preview: http://127.0.0.1:8012 (read-only demo with fixture data; not the live library).
- Restart preview if needed: `cd /Users/connor/Documents/homelab-mobile-v2` then `python3 demo/server.py --port 8012`.
- Use browser device mode at 393 × 852, and Android user agent at 412 × 892. Test light/dark from Account → Appearance. Main desktop layout is retained at 900/1100/1440 px.
- Approved reference: `/Users/connor/Documents/PiMedia-Mobile-Redesign/v2/index.html` and `v2/review-v2.md`.
- Shared memory: `/Users/connor/Documents/V0NOG/Projects/PiMedia Mobile Redesign.md` and `Projects/Homelab.md`.
- Main checkout `/Users/connor/Documents/homelab` stays on main. No deployment has happened.

## Implemented so far

New mobile presentation store, CSS and consistent SVG icons, mounted alongside existing Alpine feature controllers. Home / Watch / Music / Read with separate Search; grouped Account and Downloads sheets; light/dark system colours, safe areas, collapse title, pull refresh, Android tonal navigation and Downloads FAB. Existing workflows are reached through their retained controllers; secondary mobile navigation is moved into the page to avoid overlapping bottom bars. New native-style Watch details and episode picker; native audio controls use the existing preview player. YouTube Account form calls the existing download API. Admin/account routes retain role gates.

Authenticated user-scoped Jellyfin catalogue/detail/episodes routes, server pagination and sorting, and ranged original-file streaming. Upstream credentials and file paths are not returned. Direct video playback has a visible format-error state and **device-local resume only**; server/Jellyfin continue history remains separate. It does not implement transcoding, alternate audio selection or subtitle injection. Jellyfin fallback cannot resolve an internal Docker hostname to an externally published address automatically.

Homeport system Back integration added in MainActivity. Asset version and service-worker shell bumped to 465, with new assets precached. The old audio element remains mounted for playback.

## Validation already done

- JS syntax checks passed for mobile-v2, icons, app and API.
- 18 existing mobile/cache-related backend checks passed.
- Full backend suite before new tests: 420 passed, 2 HiveToons failures. Those same failures were reproduced on unchanged main (`test_hivetoons_source.py` expects one chapter but gap filling returns five / 188 total).
- Nine new tests in `backend/tests/test_mobile_v2_library.py` passed: signed-in user scope, pagination/sort, field projection, missing identity/auth, inaccessible titles, episode scope, streaming cookies/ranges, invalid ranges and upstream errors.
- Browser walkthrough exercised primary pages, details, Account/Downloads and retained Music/Manga/Books/Audiobooks/Files/Offline/Queue/Settings at phone width, plus desktop widths. No Alpine/page errors in the completed walkthrough.
- Local screenshots: `artifacts/mobile-v2/` (ignored). Temporary exploratory script: `/tmp/check-pimedia-v2.cjs`. Screenshots are demo fixtures, not production content. Latest CSS/navigation edits need another pass.
- Installed pinned Homeport npm dependencies and checked Capacitor BridgeActivity API. Android compilation/device testing is **not done**; no JDK is available in the current shell. PR CI can compile the APK.

## Review / assistance priorities

1. **Feature routing:** `mobile.feature()` currently tries generic `view.setSection` before `torrentMobileSetSection`. Torrent discover/search must select the correct mobile controller state; this needs correction and tests. Check every Account action, music collection, book/audio detail, manga resume and source picker by clicking the UI, not just setting stores.
2. **Back/navigation:** check nested reader/detail history and Android system Back at Home. Root `showTab()` history can fall through to old feature pages. Music's existing `pimedia:music-player-open` listener still opens its legacy expanded player; decide how to route this to the new Now Playing view without losing its actions.
3. **Visual parity:** deeper retained workflows are restyled, not fully replaced. Verify light/dark contrast, settings overlays, fixed-position utility pages, per-page navigation and reader chrome against the mock. Latest changes reset fixed utility-page positioning and expose the actual device-download controls.
4. **Rotation:** changed compact landscape breakpoint to max-width 1000 / max-height 599 after the browser harness reported pointer:fine on resize. Recheck real phone rotation and desktop regressions. Check iPhone/WebKit as well as Android/Chromium.
5. **Playback:** test actual supported media, failure fallback, seeking/resume, audio queue controls and reader persistence. Decide whether server-synced video progress and a configured public Jellyfin URL are needed before release; do not impersonate a user through an admin playback session.
6. **Regression tests:** turn the exploratory script into committed reproducible assertions; add stale-search/error/loading/non-admin/empty-state checks and focused screenshots. Run the complete suite again after fixes.
7. **Homeport:** compile the APK in CI and test hardware Back on a device. The server-picker/splash still uses its existing design; review whether to adapt it in this PR.
8. **Finish:** update vault logs with findings/fixes, reindex code appropriately, keep the PR draft until validation is complete. Do not merge or rebuild the live Mac/Pi/Dad deployment without Connor's direction.

Please start with a review and record concrete findings. If implementing assistance, use a separate worktree/branch based on this checkpoint and report commits, to avoid two agents editing the same files at once. Never read or copy secret files into review notes.
