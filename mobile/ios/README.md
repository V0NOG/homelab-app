# Atrium for iPhone

The iOS app bundles Atrium's existing mobile web interface in a SwiftUI
container. It uses the same Watch, YouTube, Music, Read, Manga, Downloads,
notifications and settings code as the site. Xcode copies the local
`frontend/` into the app bundle at build time.

The interface loads from a stable, private loopback address. Atrium sends API
and media requests to the server you select. Each server has its own WebKit
storage, including its sign-in session and saved media. Safari and earlier
iOS prototypes have separate storage. Download the media you want from inside
this app while connected.

## Preview on your Mac

1. Open `Atrium.xcodeproj`, select the **Atrium** scheme and choose an iPhone
   simulator.
2. Press **⌘R**. If Atrium is running on the Mac, enter `http://localhost:8009`
   in the simulator. On a physical iPhone, enter your HTTPS Atrium address
   or the server’s `.local` address. For a `.local` address, put the iPhone and
   Mac on the same network and allow local network access if prompted.
3. Sign in using your Jellyfin credentials. Use **Change server** if the
   saved address is unreachable. The Simulator also offers **Use Atrium on
   this Mac**, which connects to `http://localhost:8009`.

## Run on your iPhone

1. Connect and unlock your iPhone, then trust the Mac if prompted.
2. Sign in to your Apple Account in Xcode and select a team under
   **Signing & Capabilities** for the Atrium target.
3. Select your iPhone as the destination and press **⌘R**. Follow any Xcode
   prompts to enable Developer Mode.
4. Save media in the app, then enable airplane mode, force-quit, and reopen.
   Verify a saved video, an audiobook, a music queue and a manga chapter.
   Repeat with Wi-Fi on and the Atrium server unavailable.

Downloads use the existing mobile download flows. Native background transfers
and APNs push notifications need separate implementation. Test the iPhone
flows before archiving a signed TestFlight build.
