# Atrium

Atrium is the public name of the media app previously called PiMedia. Connor selected it on 2026-11-14. The folded architectural A represents one home for watching, listening and reading. The periwinkle/violet mark sits on midnight; existing workspace accent colors stay intact.

`atrium-icon-master.png` is the ImageGen master. `node tools/build_brand_icons.cjs` exports the 512px site logo, 32px favicon, 180px Apple icon and 192/512px PWA and maskable icons on macOS. SVG aliases embed PNG artwork; these are not vector originals. The mark has generous padding for operating-system masks.

Branding appears in login/startup/setup, desktop sidebar and app switcher, phone headers, browser/install metadata, help, notifications, player messages and Kobo pages. Homeport remains the existing Android wrapper name until its native app is separately rebranded and released.

Compatibility identifiers deliberately remain unchanged: `PiMedia*` JS globals, `PIMEDIA_ASSET_VERSION`, `X-PiMedia-*` HTTP headers, `hl_*` localStorage, `pimedia-*` offline databases/caches, `/health` app identifier, Docker service/image/container names, existing hosts, Jellyfin app key identity, package IDs and download URLs. Renaming these would risk installed clients or saved media. This is a product branding change, not an infrastructure migration.

Release: frontend 689, shell cache v706. New asset query versions refresh branding while preserving offline media/artwork caches. Existing iOS Home Screen installations may need to be re-added to adopt their new OS-managed name/icon.
