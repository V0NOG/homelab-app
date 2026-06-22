# OctaRep deployment

This directory is self-contained: it includes the workout frontend and backend used by the Compose build.

Run the app locally or on the host with:

```sh
docker compose up --build -d
```

The web app is available through the configured LAN proxy, with the web container also bound to `127.0.0.1:5210`.

## iPhone / iPad installation

Open the site in Safari over HTTPS, use **Share → Add to Home Screen**, then open OctaRep from the home-screen icon. The manifest, Apple touch icon, safe-area layout, standalone display metadata, and service worker are part of the web build. iOS does not show Chromium's install prompt; Add to Home Screen is the native install path. The bundled Caddy config uses an internal TLS certificate, so the Caddy root certificate must be trusted on the iPhone/iPad first; Safari will not enable service workers or installation on an untrusted certificate.

The production icon assets are in `assets/` and are copied to `workout-frontend/public/icons/` for the build.
