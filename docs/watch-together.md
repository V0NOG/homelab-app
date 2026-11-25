# Watch Together

Open a YouTube video, movie or TV episode and choose **Watch Together → Start
with this video**. Other signed-in people on the same Atrium server open
**Watch → Watch Together** and tap **Join**. There are no invitation links.
Everyone can play, pause, seek, change speed and choose another video. Each
device controls its own quality and volume. Atrium saves each viewer's
explicit audio and subtitle choices per show on their account. The choices
carry across episodes and devices, including when a viewer turns subtitles
off. If a preferred track is missing, the episode can still play and Atrium
keeps the preference for later episodes.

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
  Each device gets its own Atrium playback token, resume position and subtitles.
  The backend shares a Jellyfin HLS encode within the room when viewers open the
  same media source and Jellyfin selects the same audio and video settings.
  Starting a room can reuse the host's already-playing stream. A shared encode
  stays available until its last viewer closes or switches streams.
- Direct playback still uses the original file. An audio change that requires
  a different HLS rendition uses Jellyfin's normal track selection. Text
  subtitles remain separate WebVTT tracks and never require another video encode.
- Rooms live in the application process, like existing video stream sessions.
  An Atrium restart ends them. Idle rooms expire after 30 minutes with no member
  requests; limits are 64 rooms, one hosted room per account and 32 accounts per
  room. Several tabs of one account share that account's membership.
- This follows the existing single-process deployment. Multiple independent
  application workers would require shared room storage and notification state.

## Poor Wi-Fi and synchronisation

If any viewer runs short of video, the room freezes its shared position. Each
player pauses and aligns once to that fixed point, keeping its existing stream
open to refill. The room starts with a 6-second buffer target, increasing to
12, 18 and then 20 seconds after starvation. After 15 seconds of preparation,
the target drops to 2 seconds of playable video. Larger reserves continue filling
during playback. Every viewer must still report ready and aligned.

Preparation, including the scheduled start lead, has a 30-second budget. If the
group cannot start within that time, it stays paused and shows an explicit
“Try again together” action. It never silently removes a viewer or lowers quality.
The client also stops its loading state at the deadline if the control connection
is unavailable. Transition logs record preparation time, member/ready counts and
minimum buffer, without usernames, media URLs or tokens.
Near the end, only the remaining video is required. Native file players can
suspend preloading at a browser-owned limit; after three stable seconds in
can-play-through state with fetching suspended, that measured ceiling is used
(minimum one second). This prevents waiting forever for an unreachable target.
The session sheet shows each viewer’s actual buffer and effective target.
The lead time accounts for the slowest recently measured round trip. A viewer
between 0.35 and 2.5 seconds ahead or behind can correct at a steady speed 8%
above or below the selected rate when both positions have three seconds of
playable video. The viewer returns to the selected speed once within 0.15
seconds of the shared clock. Drift beyond 750 ms in Safari or 2.5 seconds
elsewhere can trigger
a local seek when speed correction cannot help and the target is buffered.
For a slip over five seconds, a local seek requires
at least two seconds buffered at the destination and has a 15-second limit.
That correction is limited to
once every eight seconds per start. A brief decoder or timing signal can
settle locally for up to 750 ms when at least two seconds remain buffered at
both the local and shared positions.
Sustained problems and actual low buffers still pause the room together.
Timing-only recovery uses a two-second target without raising the buffer
reserve. Actual starvation can still increase the reserve. Timing and
buffering interruptions have separate retry limits. After three rapid failures
of the same type, the room stays paused and offers an explicit retry.
Interruption logs record the reason, available buffer and signed client clock
error for timing holds, without media or user identifiers.

Native file players can stop exposing buffer growth while paused. During preparation the
decoder is kept active at zero playback speed: the picture stays still,
audio does not advance, and the room’s buffer target applies. WebKit can
warm its decoder at zero speed during the shared countdown.
The selected playback speed is restored for the coordinated restart. A browser
that blocks this preparation shows the existing tap-to-enable button.
See [Apple's media guidance](https://developer.apple.com/documentation/webkit/delivering-video-content-for-safari)
and [WebKit's rate-change issue](https://bugs.webkit.org/show_bug.cgi?id=163433).

Clients estimate the server clock from short timing requests, retain the lowest
round-trip sample from the last minute, and reject old state responses. Actual
playback commands have a separate revision from readiness/membership changes;
a late readiness message cannot undo a newer pause or seek. A skip made while a
pause is queued or being sent keeps that pause and uses the pending position.
A retry after a failed preparation reopens a failed stream on either device and
reuses healthy streams. One viewer’s audio change keeps their subtitle selection
and aligns their new stream to the shared position. Loading and automatic
seek events are not treated as user commands.

The session sheet shows who is buffering or reconnecting and how much video
has loaded ahead. HLS.js aims to reserve 90 seconds and can load up to 150
seconds ahead with a 96 MiB buffer size target and a 15-second back buffer.
For streams that omit a bitrate, Atrium estimates one from downloaded segments
once playback starts. The download rate and browser determine how much video
actually accumulates.
Native players manage their own buffer size. The larger reserve fills during
playback and leaves the preparation deadline at 30 seconds. Atrium restores
the previous buffer settings on leaving. The host can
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

## HD quality and player controls

Joining YouTube reuses a still-valid, already-validated solo source when it
meets the requested HD quality, with a separate playback token for each viewer.
Explicit fresh/failed-source retries bypass that reuse. This avoids an extra
extraction request during the switch to a room; it cannot remove a YouTube
verification requirement when no usable cached source remains.
The local source error takes priority over the generic room timeout message.
The player's retry button restarts shared preparation after that deadline.

Watch Together does not automatically lower quality on poor Wi-Fi. YouTube
requests 1080p or the viewer’s higher selection and uses a separate strict
source cache: a failed HD source cannot silently fall back to a cached SD one.
Unavailable HD is reported clearly; lower-resolution source material cannot be
made genuinely 1080p. Library playback preserves original quality (including
direct play) instead of forcing extra Pi encoding work. Existing lower-quality
preferences are lifted to original quality when joining; low-resolution choices
are hidden during the room. Normal solo playback keeps its existing choices.

Keeping resolution is not a guarantee of uninterrupted playback: if sustained
throughput is below the video bitrate, viewers must wait for more data. A larger
buffer absorbs temporary outages but cannot create bandwidth. No new background
transcoder or full-video RAM cache is introduced.

The Watch Together button sits immediately to the left of Episodes in the player
header’s right-hand controls.
Opening its dialog reparents it inside the fullscreen player without exiting
fullscreen; closing restores its original location. Phone layout is preserved.
Play/pause, Skip Intro and Next Episode show immediate loading states plus
completion/error feedback in shared and solo playback. Preparation at zero speed
never advances the automatic next-episode countdown.

For the HD dropout check, generate 150 seconds of 1920×1080 video at 4 Mbit/s
(with `ffmpeg -f lavfi -i 'testsrc2=size=1920x1080:rate=24' -t 150 -c:v libx264
-preset ultrafast -b:v 4000k -minrate 4000k -maxrate 4000k -bufsize 8000k
-x264-params nal-hrd=cbr -g 48 -an -movflags +faststart /tmp/watch-hd.mp4`).
Set `ATRIUM_TEST_HD=1`, `ATRIUM_TEST_MEDIA=/tmp/watch-hd.mp4` and optionally
`ATRIUM_TEST_GUEST_BROWSER=webkit`. The test limits the slower media connection
to 5.2 Mbit/s, absorbs an eight-second total interruption, then exercises a
longer outage, shared hold and recovery. It verifies actual decoded 1080p
before and after recovery. To exercise HLS.js, remux the same file to a VOD
`index.m3u8` with `segment%03d.ts` files and set `ATRIUM_TEST_HLS` to that folder.
Add `ATRIUM_TEST_MOBILE_GUEST=1` with the WebKit guest to exercise native
iPhone-style HLS and the mobile fullscreen layout.

## Quiet movie audio

On supported computers, player settings → Sound → Dialogue boost raises quiet
audio with compression and makeup gain, then softens loud peaks. It is opt-in,
saved on this device and independent of the room: enabling it never changes a
partner’s volume or playback. It uses Web Audio on the viewing device, with no
extra server transcode. The ordinary volume and mute controls still apply.
iPhone/iPad retain their native audio path. Equal volume percentages do not imply
equal loudness across different music and film mixes; this is a playback aid,
not measured per-title loudness normalisation.

The November 20 session capture contained successful API requests and low server
CPU (0.79–4.48%), but no client buffer payloads, so it cannot establish the exact
cause of that session’s wait or measure its drift. The previous 20–60 second
startup gate and unbounded preparation were found in code. The new budget covers
room preparation, including the start countdown; media-source resolution before
joining a room can still take additional time. Thirty seconds is a wait limit,
not a guarantee that an unavailable or bandwidth-starved source can play.
