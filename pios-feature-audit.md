# pios feature audit — 2026-10-30

Checked on the living-room Bravia (Android TV app, `192.168.1.76`) and in TV emulation on the Mac (960×540 CSS at 2×, TV-app user agent, real backend on `:8000` with the real Jellyfin, Navidrome, Immich, Audiobookshelf and PiMedia setup). "Works" means it was opened and used through the UI, not only that an API answered.

## Summary

Everything a viewer reaches from the tab bar works: browsing, details, playback of every media kind, search, Find & download, Settings and all ten Apps tiles. Nothing on the production path is stubbed. The gaps are smaller: an older PiMedia page that the newer Find & download pages replaced, a stale update status, mock weather by default, leftover test data, and hardware acceptance that the roadmap still lists as deferred.

Fixed during the audit:
- Focused cards lost about 8px of their ring and glow at the top, and 2–3px at the first card's edge, on every page (rails clip because they scroll). Rails now leave room for it (`styles/glass-pages.css`, `--pios-rail-inset`). Verified on every tab, first and last card, top and lower rows; before/after TV screenshots in `.pitv/tv-cards/`.
- A mock-mode sample video (`youtube:sample-video-10`, "Sample · Walking the Volcanic Ridge") sat in Continue Watching on the real library and opened to a 404. Removed from the local library through `DELETE /api/library/history/youtube/sample-video-10`.

## Tabs

| Area | Supposed to do | Status |
|---|---|---|
| Home | Hero (Featured tonight, Play / More Info), rails from every app (Continue Watching, Next Up, Recently Added Movies/TV/Music, Continue on YouTube, Latest From Your Subscriptions, Recent Photos, Continue Listening) | Works. Every Home card opens its details page (46 cards checked). Rails refresh on revisit and every 2 min. |
| Movies | Find & download, download pills, Continue Watching, Recently Added, Collections, All Movies | Works. Movie plays in-page (HLS), resumes. |
| TV | Find & download, Featured, Next Up, Recently Added, Continue Watching, All Shows; show page with seasons/episodes | Works. Show opens its page, Play starts the next episode (resume position honoured). |
| Music | Find & download, Recently Added, Albums, Artists, Rediscover…; album/artist pages, Now Playing | Works. Album Play starts in-page audio; mini player appears. |
| YouTube | Search, Subscriptions, History, Queue, Playlists, library rails, feed; channel pages; SponsorBlock | Works (real YouTube mode). Video plays in-page. |
| Photos | Recent Photos, Favourites, Albums; viewer, slideshow, favourite toggle | Works (Immich). Viewer opens from Home and Photos. |
| Apps | Ten tiles (below) | All open. |
| Search | One query across Movies & TV, YouTube, Music, Photos, Audiobooks with the on-screen keyboard | Works ("dune" → Movies & TV + 24 YouTube results). |
| Settings | Appearance, Services, Playback, Display, Screensaver, System | All six sections open; Services shows Jellyfin, Navidrome, Immich, Audiobookshelf connected. |

## Apps

| Tile | Status / notes |
|---|---|
| Downloads | Opens the same page as PiMedia (see gaps). |
| Audiobooks | Works: library, author pages, book page, resume, playback (one book on the server). |
| Homelab | Works: all six services online. |
| PiMedia | Works but is the older flow (see gaps). |
| YouTube Account | Works: connected, subscriptions, pios Watch Later, Disconnect. |
| Profiles | Works: switch and add profiles, "For you". |
| Phone Remote | Works: create pairing code; no devices paired. |
| Updates | Opens; shows a stale "Rollback queued" (see gaps). |
| Notifications | Works: 16 recent items, Mark all read. |
| Ambient & SponsorBlock | Works: toggles for Ambient Mode, clock, weather, SponsorBlock categories. |

## Gaps

Small (worth doing next):
1. **Apps → Downloads and Apps → PiMedia open the same older page.** That page searches raw torrent releases (title, size, seeders) and lists downloads without the poster art, Recommended source, Clear/Archived and de-duplicated list the Find & download pages have. Suggest: Downloads tile opens a downloads list (the same jobs, Clear/Archived, Add to library), and the PiMedia tile points to the Find & download pages per category or is merged into them.
2. **Updates shows "Rollback queued" from 2026-09-30.** The request was written to `update-request.json` on the Mac, where no updater runs, so it never completes. Suggest: show requests older than a few minutes as "Waiting for the updater" with a Cancel, or clear the stale request; on the Pi the updater service handles it.
3. **Weather is mock by default** (`ambient_weather_mode = "mock"`, shows a fixed 24°). Real weather needs `PITV_AMBIENT_WEATHER_MODE=real`; the location is fixed to "Home" at 37.98, 23.73 (Athens) and cannot be changed from the TV. Suggest: a location picker in Ambient settings and `real` as the default when online.
4. **Legacy `frontend/src/screens/`** (Phase 1 Home/Catalog/Details/Search/Settings/Apps screens, including "Coming in a later phase" placeholders) is no longer imported by the app, only by its own tests. Suggest: delete with its tests.
5. **Tab pages are rebuilt on every visit** (~60–100 ms on the Bravia). Keeping them mounted needs the focus registry to handle ids shared across pages (e.g. `design-a-provider-retry`); a first attempt was reverted.
6. **Moving between on-screen keyboard keys** still takes ~90 ms per move on the Bravia: with the keyboard open, frames wait for the key-up (~200 ms with adb input). Not yet checked with the real remote.

Bigger (from the roadmap, not started):
- **Raspberry Pi 5 acceptance** (Phase 7C): the kiosk, backend services, mpv playback, HDMI-CEC/Bluetooth input have never run on the Pi. The Pi was not found on the LAN today.
- **Live provider acceptance on the target** (Phases 2C, 3B, 4B, 5B, 6B): working against the real servers from the Mac, but never validated on the Pi with mpv.
- **Authenticated YouTube** (OAuth account, gated videos): planned; today's account features are pios-local (Watch Later, subscriptions) plus public playback.
- **Universal ranking / voice-ready search, richer recommendations** ("Later premium work").

## Scaling and edges on the TV

- No focused element is clipped by a rail, panel or the screen edge on Home, Movies, TV, Music, YouTube, Photos or Apps (checked with a 20px allowance for the glow).
- Page titles slide under the floating logo when a lower row is focused (the page scrolls under the glass bar). Intended by the design, but it reads as an overlap on the TV; a fade under the bar would tidy it.
- Long titles end in an ellipsis on cards (e.g. "Triple J's Hottest 100, Vol…"), which is expected at card width.

## How it was checked

- Clipping: Playwright in TV emulation walked focus across every row (first to last card and back) on each tab, measuring the focused card's ring plus 20px against every clipping ancestor and the viewport.
- Pages and tiles: every Apps tile and Settings section opened by keyboard; headings, status text, buttons and failing API calls recorded.
- Playback: a movie, a TV episode, a YouTube video, a music album and an audiobook started from the UI; the media element's time advanced and `/api/player/state` reported `playing` for each. (This moved the resume points of those items by a few seconds.)
- APIs: search, YouTube search, PiMedia titles, profiles, notifications, updates, diagnostics, remote devices, ambient/weather all answered 200.
