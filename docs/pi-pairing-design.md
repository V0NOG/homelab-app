# Atrium device pairing design

2026-12-14 · ATR-7 / G4 · **Proposal only; no endpoints or security guarantees
below are implemented by this document.** Implementation needs a separate task.

## Purpose and boundaries

Let a viewer approve an Android TV from an already signed-in phone without
typing their password on the TV. Grant that installation access only to that
viewer’s Watch library and playback. The grant is separately visible, expires,
and can be revoked without ending ordinary browser sessions or deleting data.

PiMedia hosts Atrium and pairing state. PiNAS supplies media through existing
server access; pairing never grants filesystem, NFS, mount or disk access.
Home Assistant remains independent: no shared identity, discovery authority,
network control or credentials. Discovery is a hint, never proof of server trust.
No assumptions about the 2 TB/4 TB drives, projector codecs, Wi-Fi, actual
decoding or transcoding cost. Those require later authorized measurement.

Existing browser login, native capability negotiation, progress and fallback
remain compatible. Pairing is off by default until the acceptance suite passes.
This proposal neither changes the current deployment nor authorizes physical tests.

## Observed starting point

Read alongside [the playback contract](pi-playback-contract.md) and
[the Pi pilot](pi-pilot.md). Source inspected in this checkout:

- `backend/app/auth/deps.py`: `require_auth` accepts ordinary sign-in JWTs;
  `require_admin` checks their role. There is no device permission middleware.
- `backend/app/auth/jwt.py`: unscoped sign-in tokens and explicitly scoped setup
  tokens are distinct. Preserve this distinction; never mint a full sign-in JWT
  or a setup token as a pairing result.
- `backend/app/auth/revocation.py`: existing logout and user cutoff behavior is
  not a persistent device-grant registry. An unreadable revocation file currently
  fails open; the proposed device registry must fail closed instead.
- `backend/app/routers/watch.py`: play resolves the viewer’s Jellyfin identity;
  progress checks stream ownership. Media paths use live in-memory bearer stream
  tokens. `StreamSession` has no device grant ID and `_session` has no device
  revocation check. Existing stream URLs can remain live for six idle hours.

An ordinary JWT with an extra device claim is insufficient: generic routes
would still admit it. A stream token alone is also insufficient: it has neither
the proposed device lifecycle nor a persistent revocation relationship.

## Principals and permission boundary

Use separate opaque random device credentials (256 bits) with a recognizable
type prefix. Store keyed digests, never their plaintext. A dedicated dependency
resolves them to `(instance_id, grant_id, immutable_jellyfin_user_id, scopes,
account_epoch)`. Ordinary JWT verification must reject these credentials, and
the device verifier must reject sign-in, setup, refresh and stream tokens.
Do not copy the approving viewer’s role, password, JWT, API keys or upstream
Jellyfin token to the TV. Even an admin pairs as a restricted viewer.

Authorization is the intersection of fixed device scopes, current account access,
and the viewer’s current Jellyfin item visibility. Client-supplied user IDs,
device labels, profiles, item IDs and library IDs never establish authority.
Bind grants to immutable user IDs; renaming an account must not rebind a grant.

| Scope | Explicit initial permission |
| --- | --- |
| `watch:read` | GET Watch home, resume, library, item details, series episodes and authorized item artwork |
| `watch:play` | POST Watch item play; read only media/captions/trickplay derived from its own stream |
| `watch:progress` | POST progress/stop for its own grant and viewer; validated timeline and event ordering |
| `device:self` | Read its minimal viewer/device identity and revoke itself |

Freeze a method-and-route allowlist when implementing. No wildcard
`/watch/*`: that namespace also contains deletion, reidentification and offline
download operations. All newly added routes default to deny for paired devices.
Existing account preferences may be read through a dedicated read-only adapter;
account-wide preference writes, favorites and manual watched-state changes are
outside v1. Track choices used by an owned playback retain existing semantics.

Explicitly deny admin, setup, environment, users, services, files, downloads,
torrents, music, books, YouTube, offline-source, subtitle-provider fetch/upload,
general SSE, device approval/listing, arbitrary URL fetching and API-key routes.
Handoff, Watch Together and cross-device remote control are outside v1. Reject
`room_id`, foreign `replace_token`, and attempts to adopt another device/browser
stream. Same viewer on two devices still has separate stream ownership.
No route may exchange a paired credential for an unrestricted session.

## Pairing protocol (proposed routes)

Require HTTPS with normal certificate and hostname validation on phone and TV.
Existing LAN HTTP playback is unaffected, but pairing must refuse insecure
transport. Trusted proxy configuration must establish HTTPS server-side; never
trust arbitrary forwarded headers. Private CA trust, if needed, is a separate
owner-managed setup step, not a certificate-warning bypass.

1. TV user explicitly selects **Pair device**. `POST /api/v1/device-pairing/requests`
   accepts a bounded display label and protocol version, not a user or scopes.
   It returns a public request ID, a 256-bit `device_secret`, an 8-character
   cryptographically random unambiguous base32 `user_code` (40 bits), a configured
   verification URI, expiry and a 5-second poll interval. Codes are unique among
   live requests; request IDs do not authorize any operation.
2. TV displays the code, server identity/origin and countdown. QR opens the
   configured HTTPS verification page with only the user code in the URL fragment.
   Never encode the device secret, a login token or an upstream address. The
   phone removes the fragment immediately; the page has no third-party content,
   analytics or referrer leakage. Never construct this URI from an untrusted Host.
3. Phone authenticates normally. A POST lookup with the code returns a short-lived
   confirmation nonce bound to this phone session, request and viewer. The page
   shows **which account**, server, device label (untrusted text), code, expiry
   and exact Watch-only access. Require fresh login within 5 minutes for approval.
   Code lookup or QR navigation alone must never approve anything.
4. Phone POSTs explicit approve or deny with that nonce. Validate origin, CSRF
   protection where cookie authentication is used, current account eligibility,
   and unchanged request/viewer binding. Approval atomically changes `pending`
   to `approved`; it cannot replace an existing approver. Recheck eligibility
   when issuing the grant. A second account cannot overwrite or collect it.
5. TV POSTs to `/api/v1/device-pairing/token` with request ID and device secret,
   no more often than instructed. Pending returns `authorization_pending`;
   too-fast polling returns `slow_down` plus Retry-After; denied/expired requests
   return a terminal generic failure. Neither user code nor request ID alone
   can poll successfully or collect credentials.
6. Successful collection atomically consumes the request and creates exactly one
   grant with a 5-minute access token and rotating refresh token. Response includes
   minimal viewer identity, fixed scopes and expiries; no other account data.
   A lost successful response requires a fresh pairing attempt; do not make
   consumed credentials retrievable. An unclaimed grant is pruned after 10 minutes.
7. TV stores the refresh token in platform-protected app storage, excluded from
   backups/logs; keep access tokens in memory. An untrusted WebView must not get
   refresh credentials through a generic JavaScript bridge. A future paired web
   fallback must use the same restricted identity and route checks. It may never
   silently promote the device to an ordinary browser login.

Request states: `pending → approved → consumed`, or `pending → denied`;
pending/approved can expire or be cancelled. Terminal states never reopen.
Approval, cancellation and collection race under database transactions. A TV can
cancel its request using its secret. Timeout, Back and denial display a clear
restart action; they never keep polling or approve in the background.

## Lifetimes, persistence and revocation

These are proposed conservative defaults, not measured capacity values.

| Object | Lifetime / rule |
| --- | --- |
| Pair request, user code and device secret | 5 minutes absolute, never extended by polling or approval |
| Phone confirmation nonce | 60 seconds, one use, cannot outlive request |
| Access token | 5 minutes; active grant/account lookup on every authorized request |
| Refresh family / grant | 30 days absolute and 7 days idle, whichever comes first; renewal requires new pairing |
| Paired media stream | 6 hours absolute, 15 minutes idle; cannot outlive grant or account validity |
| Revocation | Deny new work immediately after durable commit; terminate active media within 5 seconds |

`POST /api/v1/device-sessions/refresh` atomically consumes the refresh token and
returns a new access/refresh pair for the same viewer and scopes. Serialize client
refreshes. Replay of a used token revokes the family, including descendants and
streams; there is no grace window. A lost response forces re-pairing. Keep used
token digests until family expiry to detect replay. Refresh never extends the
absolute grant expiry and never adds scopes.

Phone account settings list only that viewer’s grants: label, creation, last use,
expiry and revoke action. `GET /api/v1/device-sessions` and
`DELETE /api/v1/device-sessions/{id}` require ordinary account auth and ownership;
foreign IDs produce indistinguishable not-found responses. Device self-revoke
uses a separate endpoint and derives its grant from the credential. Revocation
is idempotent and revokes access, refresh family and every derived stream.
Browser logout ends its browser session only; **Revoke device** and **Revoke all
devices** are distinct explicit actions. TV logout revokes its own grant before
clearing credentials; offline logout clears local state but must not claim remote
revocation succeeded.

Account disable/delete/password reset and explicit logout-everywhere increment
the immutable viewer’s device authorization epoch and revoke all its grants.
An account visibility/permission change is checked before each library/play
operation. Revalidate upstream account eligibility at least every 60 seconds
while serving media and on refresh; if the upstream authority is unavailable
once that lease expires, fail closed. Local revocation is immediate; externally
changed account permissions may take up to 60 seconds to detect, plus the
5-second transfer termination bound. Disclose that distinction in acceptance.

Use transactional SQLite on PiMedia local application storage, not a PiNAS/NFS
database. Proposed records: request (secret/code digests, state, expiry, attempt
counts, approver binding), grant (viewer ID, instance, scopes, epoch, times,
revocation), token family (digest, generation, used/revoked/expiry), and audit
events. No plaintext credentials or media URLs in these records. Database
unavailability/corruption denies paired requests; it never creates permissive
defaults. Keep the existing browser path independent.

Expiry uses server UTC; comparisons reject at `now >= expires_at`. Detect clock
rollback and invalidate pending requests/access leases rather than extending
them. Restart invalidates pending requests and in-memory streams; durable grant
revocations survive restart. Restore/import of a database must invalidate all
device grants using a fresh instance authorization epoch so backups cannot
resurrect revoked credentials. Enforce one serving process initially; multiple
workers require proven shared revocation and active-stream cancellation.

## Media isolation and cleanup

Add grant ID, viewer ID and account epoch to every paired `StreamSession`.
Media tokens remain narrow bearer capabilities for the exact authorized item and
stream; they are not device credentials. Every file, Range, HLS playlist/segment,
caption and trickplay request checks the live parent grant, expiry and viewer
eligibility before opening upstream resources. All rewritten child URLs remain
same-origin and under that session. Never expose upstream credentials or paths.

Already-open file/Range transfers need a cancellation signal plus a periodic
grant check no slower than every 5 seconds; an initial route check alone fails
revocation. Stop upstream work and release encoder references on cancellation,
but preserve another viewer’s stream/encoder. If sharing is added later, share
only encoding work after separate viewer authorization, never bearer URLs or
progress ownership. Revocation cannot retract bytes already buffered/downloaded;
the guarantee concerns future delivery, not remote deletion of viewed media.

All outbound access keeps existing `net_safety.py` protections and configured
service restrictions. No client-supplied URL, callback, redirect or network
address is fetched during pairing. Limit redirects in media proxies to existing
validated upstream rules. Keep tokens out of logs, exception payloads, referrers,
crash reports, history, shared caches and service-worker caches; sensitive JSON
and paired media responses use `Cache-Control: no-store`.

## Abuse controls and threat model

| Threat / trust boundary | Required control and residual risk |
| --- | --- |
| LAN observer or rogue discovered server | Validated HTTPS and configured origin; no pairing over HTTP or certificate bypass. A compromised trusted server remains outside protection. |
| Code guessing/enumeration | 40-bit code, 5-minute expiry, authenticated lookup, generic errors, combined account/network/global limits. Code is not a token. |
| QR phishing / approving an attacker’s TV | Fresh login, compare displayed code/server, explicit account/scope confirmation. Relayed codes/social engineering remain possible; notify viewer and expose immediate revoke. |
| Stolen refresh token or cloned app storage | Protected storage, rotation, reuse detection, absolute expiry and revoke. This bearer design cannot prove physical device identity or defeat a fully compromised TV. |
| Cross-viewer or cross-device object substitution | Immutable viewer/grant binding, per-item authorization, deny foreign stream IDs even for same viewer, isolated caches and progress writes. |
| Admin confusion / scope escalation | Fixed route allowlist and separate verifier; no inherited admin role or generic JWT exchange. Unknown methods/fields/scopes denied. |
| CSRF, XSS, hostile device label | Explicit POST approval, origin/session binding, CSRF controls, escaped bounded labels, restrictive page CSP. Compromised approver session remains a risk. |
| Resource exhaustion / polling flood | Bounded requests/tokens/sessions, server-enforced polling, distributed-guess limits, early rejection before Jellyfin work. Fail closed if limiter unavailable. |
| Stale cache, restart, backup rollback | Live registry check, durable tombstones/epoch, fail-closed storage, invalidate grants on restore; never rely only on JWT expiry. |
| Leaked stream URL / revoked active stream | Narrow parent-bound capability, no-store/redaction, per-request checks and transfer cancellation. Possession allows viewing until revoked/expired; buffered bytes cannot be recalled. |

Initial server-enforced limits: 5 starts per source IP per 10 minutes; 100 pending
requests globally; 10 code lookups per viewer per 10 minutes and 30 per IP per
10 minutes; 100 failed lookups globally per minute with a one-minute issuance
cooldown; 5 failed confirmations per request then invalidate it. IP derives only
from the trusted-proxy policy, not arbitrary forwarding headers. Layered limits
are needed for shared NAT and distributed guessing; do not lock the account’s
ordinary login because of pairing abuse.

Poll every 5 seconds initially; each violation increases the minimum interval
by 5 seconds up to 30. Ten violations invalidate the request. Cap 10 active grants
per viewer, 100 globally, and 2 active streams per grant within existing global
stream limits. Refresh: 6 attempts per grant per minute. Reject excess with 429
and Retry-After; no upstream call or unbounded allocation. Request bodies cap
at 2 KiB; labels cap at 64 characters, no control characters; reject unknown
protocol versions/fields. Limits live in shared transactional state, not per-IP
unbounded memory maps; expire limiter entries and delete terminal requests after
24 hours. Saturation fails closed and leaves existing browser auth operational.

Audit start/approve/deny/consume/expire/revoke/replay and rate-limit outcomes
using event IDs, grant IDs and minimal account attribution. Never log codes,
nonces, token digests, secrets, private titles or full IPs. Retain bounded audit
records for 30 days; aggregate counters for investigation. Display approval and
revocation notifications in the owning viewer’s account without notifying others.

## Acceptance tests required before implementation can ship

All checks below are **specified, not executed pairing tests**. Use fake clock,
temporary local database, two fake Jellyfin viewers A/B, two grants A1/A2, and
loopback upstream fixtures. No production service, device, mount or credential.

| ID | Scenario and observable pass criterion |
| --- | --- |
| P01 | Happy path: TV starts, phone A explicitly approves, only the matching secret collects one grant; returned scopes exactly match the allowlist and no upstream/login secret is present. |
| P02 | Code/request ID alone, wrong device secret, wrong origin/nonce/session and QR GET cannot approve or collect; no state transition or account disclosure. |
| P03 | Concurrent approve A/approve B, approve/deny, collect/collect and revoke/refresh: one transaction wins; no second viewer binding or duplicate credential family survives. |
| P04 | At each expiry boundary (one tick before, exactly at, after), polling/approval/refresh/media behave as specified; repeated use cannot extend absolute expiry. Clock rollback fails closed. |
| P05 | Fresh-login requirement, session switch after confirmation, cancelled request and lost collection response: no silent approval/retrieval; clear re-pair action. |
| P06 | A cannot list/play B’s private item or read B’s resume/art; substituted user IDs do not change authority. Caches include viewer identity and cannot return B’s data. |
| P07 | A1 cannot replace/stop/update A2 or browser streams; B cannot write A progress. Own progress preserves fractional position, ordering, tracks and timeline validation. |
| P08 | Exercise every route/method outside the explicit device allowlist, including admin-paired tokens, image-cookie fallback, setup, files, SSE, offline and room/handoff. Deny before side effects; no generic token exchange. |
| P09 | Rotate refresh, replay predecessor, race simultaneous refreshes and lose a response: family and derived streams revoked; no descendant remains usable and no expiry extension. |
| P10 | Revoke while file and Range responses are open and HLS/caption/trickplay requests run. New requests fail after commit; upstream byte delivery stops within 5 seconds, resources close, unrelated browser/B streams continue. |
| P11 | Revoke device/all devices, local account disable/delete/reset, external Jellyfin disable/visibility change: enforce documented immediate versus 60-second lease bounds; unavailable authority fails closed at lease expiry. |
| P12 | Restart/corrupt/unavailable database and restored backup: revoked credentials never revive, pending requests end, streams end, browser login remains compatible. |
| P13 | Flood starts, guesses, polls and refresh across accounts/IPs; limits hold across restarts/workers, counts stay bounded, responses give Retry-After, no premature upstream calls. NAT users receive recoverable errors rather than login lockout. |
| P14 | Capture logs/errors/network redirects/cache entries for all protocol/media paths: no codes, secrets, upstream URLs or credentials leak. Verify HTTPS/proxy-origin enforcement and rejection of arbitrary callback/URL inputs. |
| P15 | Lost network, Back, explicit cancellation, offline logout and device clock skew: polling stops at deadline; local logout does not claim remote success; server time controls expiry. |
| P16 | Existing browser and absent-client playback tests pass unchanged. Native-profile validation, direct/file/HLS fallback, Range 206/416, resume and subtitle behavior remain compatible. Paired fallback has no wider authority. |
| P17 | Device settings lists only owned grants; foreign revoke returns generic not-found; self-revoke cannot target another grant; duplicate revoke is safe; account rename retains immutable identity. |
| P18 | Revocation during stream creation/upstream open cannot publish an orphan capability; cleanup preserves another viewer’s encoder. Expiry/eviction also closes resources. |

Implementation evidence must include the exact revision, test commands, pass/fail
counts, negative authorization matrix and measured cancellation timings. Existing
native playback tests are baseline evidence only, not pairing acceptance. Phone
confirmation usability, real Android protected storage, browser fallback integration
and Capsule 3 Laser playback remain separate later acceptance work. Do not
advertise pairing in discovery or enable it by default until those relevant gates
are satisfied; disabling pairing must revoke its grants without touching existing
media, browser history or browser credentials.
