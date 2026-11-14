# Atrium

Atrium is the public name of the media app previously called PiMedia. Connor selected it on 2026-11-14. The folded architectural A represents one home for watching, listening and reading. The periwinkle/violet mark sits on midnight; existing workspace accent colors stay intact.

`atrium-icon-master.png` is the selected ImageGen master. Run `python3 tools/build_brand_icons.py` with Pillow installed to export the 256px site logo, tab favicons, 180px Apple icon, 192/512px PWA icons, and Homeport launcher and splash artwork. SVG aliases embed PNG artwork. The tab favicon uses a tighter crop, and maskable icons preserve the master’s padding for operating-system masks.

Branding appears in login/startup/setup, desktop sidebar and app switcher, browser and install icons, help, notifications, player messages and Kobo pages. Phone pages keep their navigation controls without a brand tile. The Android wrapper retains the Homeport name and uses the Atrium mark on its launcher, splash and connection screens.

Compatibility identifiers deliberately remain unchanged: `PiMedia*` JS globals, `PIMEDIA_ASSET_VERSION`, `X-PiMedia-*` HTTP headers, `hl_*` localStorage, `pimedia-*` offline databases/caches, `/health` app identifier, Docker service/image/container names, existing hosts, Jellyfin app key identity, package IDs and download URLs. Renaming these would risk installed clients or saved media. This is a product branding change, not an infrastructure migration.

Release: frontend 692, shell cache v709. New asset query versions refresh branding while preserving offline media/artwork caches. Existing iOS Home Screen installations may still show the prior system-managed icon. Native Android icon changes ship in the signed Homeport APK.
