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
watch together**, without pausing the other viewers. Reopen the session browser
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

## Pi overhead

No room discovery or synchronisation requests run on ordinary app startup.
Discovery refreshes only while its sheet is open. A joined device keeps one
20-second long poll, waking immediately when a member or playback changes; it
checks its own clock every 1.5 seconds. There is no server tick worker, database
write per playback update, library enumeration or separate transcoder for rooms.
Existing media delivery still costs bandwidth per viewer and may require
Jellyfin transcoding per device. Physical Pi load has not been benchmarked.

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
