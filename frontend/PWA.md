# Atrium PWA — Quick Verification

## What ships
- `frontend/manifest.webmanifest` — name, theme/background `#070A10`, standalone.
- `frontend/sw.js` — static shell cache (current source: `pimedia-shell-v769`). `/api/*` and `/health` are excluded.
- `frontend/icons/`
  - `app-icon.svg` / `maskable-icon.svg` (SVG wrappers for the master artwork)
  - `apple-touch-icon.png` (180×180)
  - `pwa-192.png`, `pwa-512.png` (any)
  - `maskable-192.png`, `maskable-512.png` (maskable, safe-area-padded)
- `frontend/favicon.svg` and `frontend/favicon.ico`

## Verify in 30 seconds

Desktop Chrome / Safari devtools (on `http://pimedia.local:8009/`):

1. **Network tab** — confirm `manifest.webmanifest` returns 200.
2. **Application → Manifest** — name `Atrium`, theme `#070A10`, all icons resolve, no warnings.
3. **Application → Service Workers** — `sw.js` registered, status `activated and is running`.
4. **Application → Cache Storage** — `pimedia-shell-v769` is populated with the app shell after the server is rebuilt.
5. **DevTools console** — no Alpine warnings, no failed asset requests.

## iPhone (Safari → Add to Home Screen)

- Open `http://pimedia.local:8009/` in Safari (must be HTTPS or trusted local hostname for full PWA).
- Share sheet → **Add to Home Screen**.
- Launch from the home-screen icon — should open in standalone mode (no Safari chrome).
- After a server rebuild, reopening the Home Screen app checks for a waiting worker and applies it on a quiet launch. If it appears during use, use the visible **New Atrium version ready → Update** control. An app swipe alone cannot install source that the server has not deployed.
- `<html>` gains the `.is-standalone` class; CSS dock vertical offset switches to the home-indicator inset.
- If iPhone keeps showing the old icon, **delete** the home-screen app and re-add (iOS caches the icon aggressively).
- If CSS looks stale: Settings → Safari → Advanced → Website Data → search `pimedia` → clear.

## When you change shell assets

The shell cache (`sw.js`) is a static-list cache, so any change to the listed files **needs a cache bump**:

```diff
- const CACHE_NAME = 'pimedia-shell-vN';
+ const CACHE_NAME = 'pimedia-shell-v{N+1}';
```

Do **not** add `/api/` or `/health` to the cache list. Do **not** cache API responses. The fetch handler already skips those.

## Android Chrome

- `:` menu → Install app (or "Add to Home screen").
- After install, `display-mode: standalone` is on and the dock anchors to the home-indicator inset.

## What standalone mode changes

- `html.is-standalone` is added at load (and on display-mode `change`) — see `frontend/js/app.js`.
- Mobile dock bottom inset switches from `max(6px, safe-area-bottom)` to `safe-area-bottom` so it sits flush above the home indicator.
- iOS status bar uses `black-translucent`.
