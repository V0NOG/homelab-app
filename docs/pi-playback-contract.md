# Atrium playback contract for the Pi / Android TV pilot

2026-12-14 · Observed Atrium backend at `203e944`; Watch source also matches the
running web815 image. Read-only review of sibling AtriumOS
`docs/ANDROID_TV_API_GAPS.md` dated 14 December. No AtriumOS files changed.

## Existing Atrium behavior

These are Atrium routes, not the AtriumOS `/api/player/*` bridge.

| Route / response | Contract to preserve |
| --- | --- |
| `/health` | `{"status":"ok","app":"pimedia"}`; Homeport compatibility identity |
| `POST /api/v1/auth/login`, `GET /api/v1/auth/me` | Jellyfin-backed account authentication; preserve user IDs |
| `GET /api/v1/watch/home`, `/resume`, `/library`, `/items/{id}` | Authenticated per-viewer library/resume queries |
| `POST /api/v1/watch/items/{id}/play` | Auth + viewer-authorised item lookup precede negotiation; body accepts quality/audio/resume/episode/room fields |
| Play response | `token`, `kind: file|hls`, same-origin `url`, `start_seconds`, `duration`, `audio`, `subtitles`, segments/next/episode preferences |
| `GET /api/v1/watch/stream/{token}/file` | Progressive bytes; forwards Range and upstream status/content-range; bounded streaming |
| `.../master.m3u8`, `.../seg/...` | HLS rewriting and proxy, upstream credentials kept server-side |
| `.../subs/{index}.vtt` | Text subtitle conversion to WebVTT; not proof of styled ASS/embedded bitmap support |
| `POST /api/v1/watch/progress` | Owner-only writes; progress/pause/checkpoint/stop/advance/ended events; preserves fractional resume and track choices |
| `GET/PATCH /api/v1/watch/playback-preferences` | Account-scoped; partial updates merge |
| Watch handoff routes | Existing TV/browser resume and portable track identities; preserve viewer checkpoint semantics |

Stream URLs are bearer capabilities: media requests rely on an unguessable,
live in-memory token, rather than a second JWT ownership check. Treat them as
credentials, never log or persist them in shared documents. They expire after
six idle hours, are bounded to 24 stored sessions, and disappear on restart.
Progress writes independently require the owning viewer. This is not a revocable
long-lived device session and does not implement device pairing.

The browser profile directly plays supported MP4/WebM combinations. `auto` may
allow direct play; 1080p sets 10 Mbps and requests conversion. Alternate audio
may require a fresh HLS stream even if a native player could switch inside the
file. `EnableDirectStream` is currently false. An HLS response is not enough to
infer whether Jellyfin copied video or encoded it. Existing reporting calls label
non-file playback `Transcode`; collect Jellyfin's actual job details for benchmarks.

## Claude gap review

| Gap | Backend disposition |
| --- | --- |
| G1 / G5 native device profile and chosen mode | Implemented for optional `android-media3` declarations below. Browser defaults preserved. Direct play is identified; HLS is reported without guessing remux versus encode. |
| G2 in-file track switching | Needs track-order mapping and progress/remembered-choice semantics together; do not infer container order from Jellyfin's global stream indexes. |
| G3 remove Mac hop | Atrium Pi endpoint can remove the Mac hop after migration; keep proxy authorization/ranges. Signed redirects require separate credential-leak and expiry review. |
| G4 pairing/device sessions | Separate auth milestone: expiry, polling limits, approval binding, refresh rotation, revocation and route scopes need tests and phone UI. No proposed endpoint exists yet. |
| G6 state push | AtriumOS-owned player WebSocket; report requirement without editing its repository. Atrium SSE is a different contract. |
| G7 sized artwork | Atrium Watch already accepts a clamped image width; the AtriumOS artwork route is separate. Align bucket/cache behavior when implementing client support. |
| G8 mock resume | Atrium cards expose `position_seconds` and `progress_pct` from Jellyfin UserData; play uses fractional `start_seconds`. The AtriumOS mock/provider path was not changed or independently verified. |
| G9 / G10 discovery | Preserve `/health` identity. Additive capability discovery must advertise only tested features, not these proposals. AtriumOS `/api/health` is a different endpoint. |

Suggested next implementation slice: validated optional `android-media3` profile,
supported containers/codecs with bounded bitrate/channel/height constraints, real
per-device codec declarations, explicit browser fallback, and track selection that
matches what actually plays. Do not copy the example Nebula codec list into server
defaults: neither decoder support nor speaker passthrough has been measured.

## Verification matrix

The current backend tests exercise real route behavior with fake Jellyfin and
loopback HTTP. They do not prove that the projector decodes a real title.

| Check | Current evidence | Hardware / future acceptance |
| --- | --- | --- |
| Auth, foreign progress, preferences | `test_watch_player.py` owner denial/account tests pass | Two real viewers cannot access each other's private library or change progress |
| MP4 direct play, resume, captions | Direct-file and track tests pass | First frame, seek, fractional resume, captions on Capsule 3 Laser |
| Alternate audio / next episode | HLS and portable-track identity tests pass | Switch language, stop/reopen, next episode without wrong audio |
| Range/HLS/caption proxy | Four requests reuse one HTTP/1.1 socket; request state isolated | Real large-file ranges, 206/416, repeated seeks and cancellation over Wi-Fi |
| Disconnect cleanup | Upstream/client close test passes | No orphan encode after Back, Wi-Fi loss or client termination |
| Shared room encode | Matching encode sharing and last-viewer cleanup tests pass | Two-user playback while importing, without privacy regressions |
| Native HEVC/MKV, remux, embedded tracks | Native negotiation covered by fake-Jellyfin tests; embedded selection and remux diagnostics remain deferred | Compare device profile against unchanged browser; verify actual Jellyfin mode |
| Device pairing/revocation | Absent | Approved viewer only, expiry, revoked token denial, no admin/files scope |

Record title format and test account aliases, actual playback mode, first-frame and
seek p50/p95 across 20 attempts, 30-minute stalls, server CPU/RSS and network rates.
Keep signed URLs, JWTs, API keys and private media titles out of shared results.

## G1 request and response (14 December implementation)

`POST /api/v1/watch/items/{id}/play` retains the existing Jellyfin-backed
Authorization header and all existing body fields. Omit `client` for exactly the
browser profile and existing response shape. A supplied `client` must be a valid
object; null, unknown kinds/fields, duplicate entries, unsupported names, type
coercions and out-of-bounds values return **422** before replacement-session
cleanup or any Jellyfin request. Authentication still runs first.

Example declarations (illustrative, **not measured projector capabilities**):

```json
{
  "quality": "auto",
  "start_seconds": 123.456,
  "client": {
    "kind": "android-media3",
    "containers": ["mkv", "mp4"],
    "video_codecs": [{"codec": "hevc", "max_height": 2160, "profiles": ["main10"]}],
    "audio_codecs": ["eac3", "aac"],
    "max_audio_channels": 6,
    "max_bitrate": 40000000,
    "subtitles": ["srt", "pgs"],
    "switches_audio_in_file": true
  }
}
```

All fields except `profiles`, `subtitles` and `switches_audio_in_file` are
required. Those three default to `[]`, `[]` and `false` respectively. Limits:

| Field | Accepted values / limits |
| --- | --- |
| `kind` | `android-media3` only |
| `containers` | 1–6 unique values: `mkv`, `mp4`, `m4v`, `webm`, `ts`, `m2ts` |
| `video_codecs` | 1–5 entries, unique codec: `h264`, `hevc`, `vp8`, `vp9`, `av1` |
| `max_height` | Required integer per codec, 144–4320 |
| `profiles` | Up to 8 unique names; h264: `baseline`, `constrained baseline`, `main`, `high`; hevc: `main`, `main10`, `main 10`; vp8: none; vp9: `profile 0`–`profile 3`; av1: `main`, `high`, `professional` |
| `audio_codecs` | 1–9 unique values: `aac`, `mp3`, `opus`, `vorbis`, `flac`, `ac3`, `eac3`, `dts`, `truehd` |
| `max_audio_channels` | Integer 1–8 |
| `max_bitrate` | Integer 64,000–120,000,000 bits/s |
| `subtitles` | Up to 5 unique values: `srt`, `ass`, `ssa`, `vtt`, `pgs` |
| `switches_audio_in_file` | Strict boolean |

A fresh Jellyfin DeviceProfile uses these direct-play container/codec declarations,
required height/profile/channel conditions, and streaming/static bitrate caps.
`main10` maps to Jellyfin's `main 10`. Omitted profiles impose no profile-name
restriction. Quality caps can only reduce the native bitrate cap. Jellyfin remains
responsible for validating a source against the profile; client declarations do
not bypass the viewer's library access check. The fallback stays H.264/AAC HLS
(up to stereo, or mono when declared); clients must support this established fallback.
The profile structure follows Jellyfin's
[DeviceProfile contract](https://github.com/jellyfin/jellyfin/blob/master/MediaBrowser.Model/Dlna/DeviceProfile.cs).

Native requests retain every existing response field and add exactly:

```json
{
  "playback": {
    "client": "android-media3",
    "method": "direct_play",
    "reason": "jellyfin_direct_play",
    "switches_audio_in_file": false,
    "subtitle_delivery": "external_vtt"
  }
}
```

When direct play is unavailable or quality/audio selection requires a new stream,
`method` is `hls` and `reason` is `jellyfin_hls_fallback`. This is a transport
classification, not a claim about whether Jellyfin copied or encoded video.
`EnableDirectStream` remains false. No remux/transcode diagnostic is fabricated.
`kind` remains `file` or `hls` and URLs remain same-origin tokenized Watch proxies.
No Jellyfin credentials, raw profile, or upstream locator is returned.

A compatible direct source is preferred over an earlier HLS source. Any default
or remembered alternate audio re-negotiation stays on the native source whose
tracks were inspected. Explicit audio selection still requests HLS. G2 is deferred:
`switches_audio_in_file` and `subtitles` are validated declarations, not enabled
embedded-track features. The response explicitly advertises switching as false;
clients must use the existing selected audio and external VTT paths. No container
order is inferred from Jellyfin indexes. Native sessions do not reuse browser room
encodes until shared-encode compatibility includes native capabilities.

Seek/resume uses the existing full media timeline: PlaybackInfo starts at zero,
`start_seconds` carries the clamped fractional position, and the client seeks to
that position. File Range proxying, HLS rewriting, stream-token expiry and
owner-only progress remain unchanged. Capability profiles are request-local;
one viewer cannot alter another viewer's or a later browser's profile.

`backend/tests/test_watch_native_profile.py` covers direct/native versus browser
fallback, source selection/default audio, explicit alternate audio, quality caps,
invalid declarations, auth/access denial, cross-account progress denial, profile
isolation, fractional seek position and text-only captions. Existing Watch tests
cover Range proxying, session cleanup, remembered tracks and room behavior.
Hardware decoding, passthrough, real Jellyfin compatibility and Wi-Fi performance
still require the separate device acceptance matrix above. No pairing or deployment.
