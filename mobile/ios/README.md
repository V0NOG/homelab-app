# Atrium for iPhone and iPad

The iOS app bundles Atrium's existing mobile web interface in a SwiftUI
container. It uses the same Watch, YouTube, Music, Read, Manga, Downloads,
notifications and settings code as the site. Xcode copies the local
`frontend/` into the app bundle at build time.

**Updating the server does not update the native iOS interface.** Interface
changes require a new signed app build installed over the existing app. Do
not uninstall it: that removes its local data and saved media. Restarting or
reconnecting only refreshes server data, not the bundled HTML and JavaScript.

The interface loads from a stable, private loopback address. Atrium sends API
and media requests to the server you select. Each server has its own WebKit
storage, including its sign-in session and saved media. Safari and earlier
iOS prototypes have separate storage. Download the media you want from inside
this app while connected.

## Preview on your Mac

1. Open `Atrium.xcodeproj`, select the **Atrium** scheme and choose an iPhone
   or iPad simulator. On iPad, portrait starts with a compact sidebar and
   full-width landscape starts with an expanded sidebar. Floating windows
   that fit a navigation rail use it beside the content, and the smallest
   windows use the dock. To test the A16 in Xcode, run it in the floating
   window and at full width, then rotate the simulator.
2. Press **⌘R**. If Atrium is running on the Mac, enter `http://localhost:8009`
   in the simulator. On a physical iPhone, enter your HTTPS Atrium address
   or the server’s `.local` address. For a `.local` address, put the iPhone and
   Mac on the same network and allow local network access if prompted.
3. Sign in using your Jellyfin credentials. Use **Account → Settings → Server
   Connection** to change the address while signed in. The offline card also
   offers **Retry** and **Change server**. Swipe the card up or tap × to
   dismiss it. On Home, pull down from the top to check the server and
   refresh your library. The Simulator also offers **Use Atrium on this Mac**,
   which connects to `http://localhost:8009`.

## Run on your iPhone

1. Connect and unlock your iPhone, then trust the Mac if prompted.
2. Sign in to your Apple Account in Xcode and select a team under
   **Signing & Capabilities** for the Atrium target.
3. Select your iPhone as the destination and press **⌘R**. Follow any Xcode
   prompts to enable Developer Mode.
4. Save media in the app, then enable airplane mode, force-quit, and reopen.
   Verify a saved video, an audiobook, a music queue and a manga chapter.
   Repeat with Wi-Fi on and the Atrium server unavailable.

After the server supplies a playable video link, iOS handles the transfer for
Watch and YouTube. iOS also transfers individual songs in the background.
Open Notifications in Atrium and tap Allow device notifications to enable the
completion alert. Reopening Atrium imports files completed in the background.
On iOS 26, start a supported offline download or a new movie, TV, or song
request in Atrium, then lock the phone to check the system Live Activity. It
shows transfer progress while iOS grants the activity background time. A
completed download or import can appear as a regular alert in Notification
Center. Immediate alerts after iOS stops background monitoring require a remote
push service.
Bulk music saves queue songs one at a time, and books, manga and audiobooks
still save through the web interface. Test the iPhone flows before archiving
a signed TestFlight build.

## Song removal

In Music, open a song’s More menu and choose **Delete from library**. Confirm
to remove the server copy and request a Navidrome rescan. Atrium keeps the file
in server quarantine for administrator recovery. Regular users can remove their
own requests in the shared library or songs in their personal library; admins
can remove shared songs. Offline downloads remain on the device. This interface
is bundled in iOS build 4; rebuild and reinstall the app to update an existing
iPhone or iPad installation. Android and browser clients load the server update.


Build 6 bundles automatic Songs/Album refresh after import, removes the local
audio and artwork when deleting a library song, and reconciles saved songs on
reconnection. Remote changes cannot reach a disconnected device until it
reconnects. A replaced recording is downloaded again when its saved ID still
exists; a deleted or no-longer-accessible ID is removed from offline storage.

Build 7 removes per-file offline notifications and iOS continued-processing
cards. Downloads keep their progress in-app and produce one summary after
the queue settles; background summaries are passive with no sound. Automatic
music reconciliation is silent, including resumed native transfers.

Build 8 bundles web724: catalogue search followed by ranked sources on mobile,
Add to Library with catalogue identity, and the native-style NAS storage sheet
with Clear from Home. Shared recording reuse runs on the server.

Build 9 bundles web725: compact song actions, channel Play All, and more recent
YouTube recommendations with a 70% subscription target.

Build 27 bundles web747 and accepts `atrium://join` Jam invitations with a
server URL and invitation token in the query. A scanned QR remains a normal
Atrium web URL. The mobile invite page offers **Open in Atrium app** when the
native app is installed; the same URL works in a browser. Android Homeport
builds with the Jam invite intent filter also open this app link. The primary
Jam QR contains the native app link; the expandable Web / Home Screen QR
contains the HTTPS or local web invite. Shared web links offer a native app
button after opening in the browser.
Automatic Universal Link/App Link routing requires domain verification for
each HTTPS hostname, which is not configured for arbitrary Tailnet hosts.
An iOS Home Screen web app cannot claim the native `atrium://` scheme; open
the web invite in Safari or paste its link in the Home Screen app's Jam page.

Build 28 bundles web748 / SW765. Mobile Jam uses the normal music mini player,
expanded player and queue. Tap the Jam icon to start or leave/end; hold it for
people, invite QR/link and sound output. The active icon is blue. Lyrics sits
between Shuffle and Repeat. Shared queue hold-drag keeps the current song and
clock, and routine playback actions update controls without success toasts.
Device presence and explicitly contributed member-library songs require the
matching backend. Source prepared; signed build/install and physical device
playback, background handoff and touch feel remain to be verified.

Build 29 bundles web749 / SW766 and enables native selection haptics for the Jam sheet.

Build 30 bundles web750 / SW767 with the Jam output picker, artwork, and shared playback fixes.

Build 31 bundles web751 / SW768 with Jam selection prevention, output labels, separated Autoplay queue, and creator playback preferences.

Build 32 bundles web752 / SW769. Jam outputs group connections by account and device type and select one audio connection per group.


Build 33 bundles web754 / SW771. Signed-in users discover active Jams in the
compact Jam sheet, with host controls to lock joining and remove participants.
Removed users cannot rejoin the same Jam. Sound handoffs prepare the persistent
audio element during joining and publish destination playback acknowledgements;
blocked, failed, muted and connecting outputs are visible on controllers.

When the Jam plays on another device, the native app publishes a lock-screen /
Dynamic Island Live Activity with artwork, progress and previous/play/pause/next
controls. App Intents execute in the app process and authenticate using its
Keychain; the widget contains no credentials. It also publishes system Now
Playing metadata on a best-effort basis. The current Xcode 26.4 SDK cannot use
iOS 27's RemoteMediaSession framework. Ordinary lock-screen Now Playing / Control
Center placement for a non-audio app remains controlled by iOS. Live Activities
update from foreground Jam snapshots and when their controls are used. Automatic
track changes while the app is suspended need APNs Live Activity updates (not
configured); after the known song ends the card marks itself stale instead of
pretending its information is current. Physical lock-screen/Control Center,
background updates, audible Safari handoff and crossfade remain to be checked.


Build 38 bundles web759 / SW776. Fixed WebKit silently dropping the reactive
Jam session at the native bridge; messages now contain plain data. The real
remote card is confirmed active by iPhone ActivityKit and the user confirmed it
appears. It now uses Liquid Glass on iOS26+, native-style media spacing and
controls, decoded artwork with a bounded payload and retries, and a measured
output clock. Background suspension no longer marks the app offline; foreground
recovery checks and repairs the local relay on the same origin automatically.
Remote App Intent updates no longer masquerade as foreground events.

Jam transitions keep the player visible until setup/teardown completes. The host
can carry the existing playing media element into Jam without reloading it.
Joining-lock updates animate in place with optimistic state and rollback. The
QR/link disclosure retains its open state. Desktop/tablet output uses a themed
custom device menu, and artwork remains top-aligned with long queues.

Autoplay uses solo song radio plus library fallbacks, coalesces generation,
refills enabled-but-empty queues, and supports Next while requesting more songs.
Lyrics use the selected audio's measured clock and source-scoped recording
lyrics. Reconnect retains saved membership and can recover it server-side.
When all presence lapses for 90 seconds, Jam pauses at the last observed audio
position. It retains a five-minute reconnect grace window after that, resumes
when someone returns, then ends if nobody does. Locking a screen alone does not
leave a Jam while its playback device continues reporting.

APNs updates for remote track changes during full iOS suspension remain
unconfigured. The remote card marks known-track information stale after its
expected end; physical review of the new glass/art treatment, lyric alignment
for specific recordings and long background handoffs remains necessary.


Build39 restores the lock-screen card on the physical iPhone (user confirmed):
removed the whole-card glassEffect modifier from the WidgetKit remote view,
used the supported system activity background tint, explicit high-contrast
foregrounds, and kept the lock-screen layout within 160 points. Transport
controls retain real LiveActivityIntent actions. Web bundle stays web759/SW776.


Build40 aligns elapsed time to the leading edge and remaining time to the trailing
edge in both lock-screen and expanded Dynamic Island progress. The minus sign
is part of the same Text as the countdown, so the timer cannot center within a
separate expanding HStack. Web bundle remains web759/SW776.


Build41 fetches Live Activity artwork natively on every current-track change,
including Next/Previous App Intents while WKWebView is suspended. Commands keep
their background assertion until the artwork and ActivityKit update finish.
Requests are coalesced, bounded, cancelled on track/Jam changes and checked
against the current entry before committing. Existing failed requests retry on
later state updates. Web bundle remains web759/SW776. Fully suspended automatic
changes initiated by another device still need APNs updates.

Build41 also bundles web760/SW777: bounded non-MP3 tails decode on the same audio
clock, larger streamed tails accept stable WebKit timestamp jitter, and Join
prepares Web Audio within the actual gesture before remote settings arrive.


Build42 adds native 15-second backward/forward commands (clamped to the actual
current recording, preserving pause/play state) and a Refresh Jam action on the
card/expanded Island. Refresh fetches current server state without opening the
app; if Jam ended, native Activity dismissal finishes before the command releases
its background assertion. The custom Live Activity progress remains read-only;
drag scrubbing is available inside Atrium. Refresh is a manual fallback, not
automatic push delivery. Current seven-day profile has no aps-environment;
automatic remote Next/End while fully suspended requires enrolled push-enabled
signing and APNs, which the user does not currently have. Web stays760/SW777.


Build43 removes the ±15-second controls and their unused intent/seek code at the
user's request. The card returns to Previous / Play-Pause / Next, retaining
right-aligned countdown, native per-track artwork and the top-right Refresh
action. User accepted the current card as good enough with this removal.
Drag scrubbing remains inside Atrium. Automatic remote updates/End while fully
suspended remain unavailable without push-enabled signing/APNs. Web760/SW777.

Build 48 bundles web765: swipe a song to the right to add it to the local or
active Jam queue, with scrolling and cancellation preserved. Saved songs use
local audio. Discover filters library picks and recently imported songs with
the same rule as desktop and tablet.

Build 52 bundles web769 / SW786. Watch Together pauses the group while either viewer buffers, then schedules a shared restart. Native Safari prepares video at zero speed so it can refill without advancing. Reopen both clients after updating; the matching readiness-aware backend is required.

Build 53 bundles web770 / SW787: Watch Together prepares larger HD buffers, protects YouTube quality, keeps its controls inside fullscreen, and places its button at the right on desktop/tablet. Play/pause, Skip Intro and Next Episode give immediate loading and completion feedback.

Build 54 bundles web771 / SW788: responsive podcast episode pages with artwork, show notes, existing play/save/favorite/download actions, Back navigation, and show notes retained in new offline downloads.
