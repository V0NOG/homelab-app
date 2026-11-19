# Watch Together

Open a YouTube video, movie or TV episode and choose **Watch Together → Start
with this video**. Other signed-in people on the same Atrium server open
**Watch → Watch Together** and tap **Join**. There are no invitation links.
Everyone can play, pause, seek, change speed and choose another video. Subtitle,
audio-track, quality and volume choices remain local to each device.

The host's existing YouTube page/queue stays attached when they select another
video. Other viewers use the shared Atrium video player. Only the host runs the
automatic next-episode countdown, so several devices cannot advance the room
at once; everyone can still choose the next video manually.

Leaving displays feedback to that viewer and the remaining members. Closing
the player leaves the session; the host leaving ends it for everyone. Minimising
the player keeps the session. A browser that blocks autoplay shows **Tap to
watch together**. Everyone waits until that viewer enables playback. Reopen the session browser
and choose Rejoin after refreshing the app.

## Access and lifetime

- Room browsing, joining and controls require an Atrium sign-in. Playback and
  room state require membership; there is no anonymous playback or URL proxy.
- A library title is checked against the joining viewer's Jellyfin library.
  Each device requests its own playback session through the existing routes.
  A session never grants access to the host's credentials or private streams.
- Rooms live in the application process, like existing video stream sessions.
  An Atrium restart ends them. Idle rooms expire after 30 minutes with no member
  requests; limits are 64 rooms, one hosted room per account and 32 accounts per
  room. Several tabs of one account share that account's membership.
- This follows the existing single-process deployment. Multiple independent
  application workers would require shared room storage and notification state.

## Poor Wi-Fi and synchronisation

If any viewer runs short of video, the room freezes its shared position. Each
player pauses and aligns once to that fixed point, keeping its existing stream
open to refill. Everyone must report roughly five seconds buffered (or the
remaining video near its end) before the server schedules a common restart.
The lead time accounts for the slowest recently measured round trip. Small drift
is corrected with up to 3% playback-speed adjustment, without repeated seeks.
Safari keeps a stable selected speed because its native clock behaved poorly
with rate adjustments in the interrupted-stream test; drift over 750 ms starts
a shared alignment. Other browsers use a 2.5-second threshold.

Safari can stop exposing buffer growth while paused. During preparation its
native decoder is kept active at zero playback speed: the picture stays still,
audio does not advance, and the same five-second readiness target applies.
The selected playback speed is restored for the coordinated restart. A browser
that blocks this preparation shows the existing tap-to-enable button.
See [Apple's media guidance](https://developer.apple.com/documentation/webkit/delivering-video-content-for-safari)
and [WebKit's rate-change issue](https://bugs.webkit.org/show_bug.cgi?id=163433).

Clients estimate the server clock from short timing requests, retain the lowest
round-trip sample from the last minute, and reject old state responses. Actual
playback commands have a separate revision from readiness/membership changes;
a late readiness message cannot undo a newer pause or seek. Loading and automatic
seek events are not treated as user commands.

The session sheet shows who is buffering or reconnecting and offers **Use less
data on this device · 480p** through the existing quality selector. The host can
remove a waiting viewer; closing/leaving still works during an outage. A missing
readiness heartbeat pauses the room after about 12 seconds, plus polling and
network delay. It does not silently remove someone who lost Wi-Fi.

Sync is best effort, not frame-perfect: asymmetric network delays, browser
scheduling, decoding and a complete loss of the control connection impose
limits. A device cannot notify its partner instantly when it is offline. Both
must receive enough video to resume; pausing together cannot increase bandwidth.
Reopen/update both clients before using the new readiness protocol.

## Pi overhead

No room discovery or synchronisation requests run on ordinary app startup.
Discovery refreshes only while its sheet is open. A joined device keeps one
three-second long poll (woken early by state changes), reports readiness every
two seconds or when it changes, and measures the clock every ten seconds. A
250 ms local timer coordinates playback without sending a request each tick.
There is no server tick worker, database write per playback update, library
enumeration or separate transcoder for rooms. Existing media delivery still
costs bandwidth per viewer and may require Jellyfin transcoding per device.
Physical Pi load has not been benchmarked.

## Related phone changes

- Swipe a library song right to queue it locally or in Jam; swipe left to open
  the same compact sheet style as Users' three-dot menu, listing editable
  playlists. Both directions follow the finger, show threshold feedback and
  spring home. New playlist creation retains the selected song. Offline-only
  songs and another user's unimported songs explain that they must be available
  in the viewer's online library first.
- Focused Search redraws retain existing image elements and decoded pixels
  instead of replacing the cards around the text field.
- Jam reports member departures, leaving and ended sessions. Its local audio
  synchroniser yields while the video player is open.

## Checks

`backend/tests/test_watch_together.py` covers sign-in, membership, both viewers'
controls, clock progression, late joins, concurrent revision conflicts, library
access, room expiry/capacity and long-poll wakeups. Browser tests in
`tests/e2e/watch-together.spec.js` exercise the actual shared video player with
seekable fixture media and two clients, including stream reloads, autoplay
refusal, account changes and responsive dialogs. Provider availability is tested
by the existing YouTube and Jellyfin suites, not by live provider calls here.
`tests/e2e/music-swipe-discovery.spec.js` covers both swipe directions and
focused Search artwork retention. Full-app startup/navigation checks ensure
room discovery remains dormant on Home.

The browser fixture uses the real Python room routes/service with isolated fake
accounts and media authorization. Run with `ATRIUM_TEST_PYTHON` pointing to the
backend test environment. To include the interrupted-stream test, generate a
local video and set `ATRIUM_TEST_MEDIA` to its absolute path:

```sh
ffmpeg -f lavfi -i 'testsrc2=size=640x360:rate=24' -t 90 \
  -c:v libx264 -preset ultrafast -b:v 600k -minrate 600k -maxrate 600k \
  -bufsize 1200k -x264-params nal-hrd=cbr -an -movflags +faststart /tmp/watch-fixture.mp4
ATRIUM_TEST_MEDIA=/tmp/watch-fixture.mp4 ATRIUM_TEST_PYTHON="$PWD/.venv/bin/python" \
  npx playwright test tests/e2e/watch-together.spec.js --workers=1
```

The fixture throttles one viewer's media, adds control-message delay/jitter,
interrupts delivery completely, and checks a stable shared pause followed by
resumption without seek/command loops. It does not contact real providers or
simulate every home Wi-Fi, HLS, codec or mobile background behavior.

Set `ATRIUM_TEST_GUEST_BROWSER=webkit` with the default Chromium runner to test
a mixed desktop/Safari pair. The streamed test also checks rendered video frames
after recovery and stationary device positions throughout the pause.
