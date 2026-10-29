"""
Kobo delivery routes.

Two routers:
  * receiver_router (no auth, mounted at root) — the lightweight page the Kobo's
    built-in browser opens, plus its poll/download endpoints. Identified by the
    `kobo_rx` (session) and `kobo_device` (persistent device) cookies.
  * router (auth, /api/v1/kobo) — the authenticated PiMedia UI: list/pair/rename/
    remove devices and check receiver status.

See app.services.media.kobo_receiver for the protocol + security model.
"""
from __future__ import annotations

import logging
import time
from html import escape
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote, urlparse

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

from app.services.client_ip import client_ip
from app.auth import kobo_store
from app.auth.deps import require_auth
from app.config import get_settings
from app.services.media import kepubify, kobo_receiver

logger = logging.getLogger("routers.kobo")

receiver_router = APIRouter()
router = APIRouter()

_RX_COOKIE = "kobo_rx"
_DEVICE_COOKIE = "kobo_device"


# ── receiver-side helpers ────────────────────────────────────────────────────
def _resolve(request: Request) -> tuple[dict[str, Any], Optional[str]]:
    """Resolve (or create) the receiver session for this Kobo request.

    Returns (session, device_cookie_to_set). The device cookie value is set
    when a freshly-paired session should be remembered on the Kobo."""
    device_token = request.cookies.get(_DEVICE_COOKIE) or ""
    if device_token:
        found = kobo_store.find_device_by_token(device_token)
        if found:
            uid, dev = found
            sess = kobo_receiver.ensure_session_for_device(uid, dev["id"])
            return sess, None
        # Device was removed — fall through and forget the cookie below.

    rx = request.cookies.get(_RX_COOKIE) or ""
    sess = kobo_receiver.touch(rx) if rx else None
    if sess:
        set_device = None
        if sess.get("device_id") and not device_token:
            set_device = kobo_store.get_receiver_token(sess["user_id"], sess["device_id"]) or None
        return sess, set_device

    sess = kobo_receiver.create_session()
    return sess, None


def _apply_cookies(resp: Response, sess: dict[str, Any], set_device: Optional[str],
                   clear_stale_device: bool = False) -> None:
    settings = get_settings()
    resp.set_cookie(
        _RX_COOKIE, sess["token"], max_age=int(settings.kobo_receiver_code_ttl_seconds or 1800),
        httponly=True, samesite="lax", path="/",
    )
    if set_device:
        resp.set_cookie(
            _DEVICE_COOKIE, set_device, max_age=60 * 60 * 24 * 365,
            httponly=True, samesite="lax", path="/",
        )
    elif clear_stale_device:
        resp.delete_cookie(_DEVICE_COOKIE, path="/")


def _status_payload(sess: dict[str, Any]) -> dict[str, Any]:
    paired = bool(sess.get("device_id"))
    label = ""
    if paired:
        dev = kobo_store.get_device(sess["user_id"], sess["device_id"])
        label = (dev or {}).get("label") or "Kobo"
    expires_in = max(0, int(sess["expires"] - time.time()))
    return {
        "paired": paired,
        "device_label": label,
        "code": sess.get("code") or "",
        "expires_in": expires_in,
        "transfers": kobo_receiver.pending_for_session(sess["token"]),
    }


# ── receiver page + endpoints (no auth) ──────────────────────────────────────
@receiver_router.get("/kobo", response_class=HTMLResponse)
async def kobo_receiver_page(request: Request):
    sess, set_device = _resolve(request)
    stale = bool(request.cookies.get(_DEVICE_COOKIE)) and not sess.get("device_id") and set_device is None
    resp = HTMLResponse(content=_RECEIVER_HTML)
    _apply_cookies(resp, sess, set_device, clear_stale_device=stale)
    return resp


@receiver_router.get("/kobo/poll")
async def kobo_poll(request: Request):
    sess, set_device = _resolve(request)
    resp = JSONResponse(_status_payload(sess))
    _apply_cookies(resp, sess, set_device)
    return resp


@receiver_router.post("/kobo/new-code")
async def kobo_new_code(request: Request):
    rx = request.cookies.get(_RX_COOKIE) or ""
    code = kobo_receiver.regenerate_code(rx)
    if not code:
        # No live session — make a fresh one.
        sess = kobo_receiver.create_session()
        resp = JSONResponse({"code": sess["code"]})
        _apply_cookies(resp, sess, None)
        return resp
    return JSONResponse({"code": code})


@receiver_router.get("/kobo/download/{transfer_id}")
async def kobo_download(transfer_id: str, request: Request):
    rx = request.cookies.get(_RX_COOKIE) or ""
    try:
        tr = kobo_receiver.authorize_download(transfer_id, rx)
    except kobo_receiver.KoboForbidden:
        raise HTTPException(status_code=403, detail="Not allowed")
    except kobo_receiver.KoboReceiverError as e:
        raise HTTPException(status_code=404, detail=str(e))
    path = Path(tr["file_path"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="This download has expired")
    kobo_receiver.mark_downloaded(transfer_id)
    return FileResponse(
        path, media_type=tr["mime"], filename=tr["filename"],
        headers={"Content-Disposition": f'attachment; filename="{_ascii_fn(tr["filename"])}"'},
    )


def _ascii_fn(name: str) -> str:
    return "".join(c if 32 <= ord(c) < 127 and c != '"' else "_" for c in name) or "book"


def _public_base() -> tuple[str, str]:
    raw = (get_settings().kobo_public_base_url or "").strip().rstrip("/")
    if not raw:
        return "", "missing"
    parsed = urlparse(raw)
    if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
        return "", "invalid"
    return raw, "ok"


def _friend_url(friend: dict[str, Any]) -> str:
    base, state = _public_base()
    if state != "ok":
        return ""
    return f"{base}/kobo/f/{quote(friend['id'])}?t={quote(friend.get('token') or '')}"


@receiver_router.get("/kobo/f/{friend_id}", response_class=HTMLResponse)
async def kobo_friend_page(friend_id: str, t: str = ""):
    try:
        tr = kobo_receiver.open_friend(friend_id, t)
    except kobo_receiver.KoboForbidden:
        return HTMLResponse(_FRIEND_HTML_ERROR("This Kobo link is not valid."), status_code=403)
    except kobo_receiver.KoboReceiverError as e:
        return HTMLResponse(_FRIEND_HTML_ERROR(str(e)), status_code=404)
    download = f"/kobo/f/{quote(friend_id)}/download?t={quote(t)}"
    return HTMLResponse(_FRIEND_HTML(tr, download))


@receiver_router.get("/kobo/f/{friend_id}/download")
async def kobo_friend_download(friend_id: str, t: str = ""):
    try:
        tr = kobo_receiver.authorize_friend_download(friend_id, t)
    except kobo_receiver.KoboForbidden:
        raise HTTPException(status_code=403, detail="Not allowed")
    except kobo_receiver.KoboReceiverError as e:
        raise HTTPException(status_code=404, detail=str(e))
    path = Path(tr["file_path"])
    if not path.is_file():
        raise HTTPException(status_code=404, detail="This download has expired")
    kobo_receiver.mark_friend_downloaded(friend_id)
    return FileResponse(
        path, media_type=tr["mime"], filename=tr["filename"],
        headers={"Content-Disposition": f'attachment; filename="{_ascii_fn(tr["filename"])}"'},
    )


# ── authenticated device management (/api/v1/kobo) ───────────────────────────
def _jid(request: Request) -> str:
    claims = require_auth(request)
    jid = claims.get("jellyfin_id") or ""
    if not jid:
        raise HTTPException(status_code=400, detail="JWT missing jellyfin_id claim")
    return jid


def _receiver_url(request: Request) -> str:
    public, state = _public_base()
    if state == "ok":
        return f"{public}/kobo"
    base = str(request.base_url).rstrip("/")
    return f"{base}/kobo"


def _public_status(request: Request) -> dict[str, Any]:
    public, state = _public_base()
    return {
        "public_enabled": state == "ok",
        "public_state": state,
        "public_base_url": public,
        "public_security_mode": "kobo_routes_only" if state == "ok" else "lan_only",
        "public_allowed_paths": ["/kobo"],
        "receiver_url": _receiver_url(request),
        "lan_receiver_url": f"{str(request.base_url).rstrip('/')}/kobo",
        "remote_message": "Remote delivery ready" if state == "ok"
        else ("Public receiver URL is invalid; set KOBO_PUBLIC_BASE_URL to an HTTPS URL" if state == "invalid"
              else "LAN only — public URL not configured"),
    }


def _device_view(jid: str, dev: dict[str, Any], request: Request) -> dict[str, Any]:
    online = kobo_receiver.device_online(jid, dev["id"])
    return {**dev, "online": online, "state": "online" if online else "offline"}


@router.get("/status")
async def kobo_status(request: Request):
    _jid(request)
    payload = {
        "kepubify_available": kepubify.available(),
        "code_ttl_seconds": int(get_settings().kobo_receiver_code_ttl_seconds or 1800),
        "transfer_ttl_seconds": int(get_settings().kobo_transfer_ttl_seconds or 1800),
        "friend_link_ttl_seconds": int(get_settings().kobo_friend_link_ttl_seconds or get_settings().kobo_transfer_ttl_seconds or 1800),
    }
    payload.update(_public_status(request))
    return JSONResponse(payload)


@router.get("/devices")
async def kobo_devices(request: Request):
    jid = _jid(request)
    devices = [_device_view(jid, d, request) for d in kobo_store.list_devices(jid)]
    payload = {
        "devices": devices,
        "kepubify_available": kepubify.available(),
    }
    payload.update(_public_status(request))
    return JSONResponse(payload)


@router.get("/friend/{friend_id}")
async def kobo_friend_status(friend_id: str, request: Request):
    jid = _jid(request)
    try:
        return JSONResponse(kobo_receiver.friend_status(friend_id, jid))
    except kobo_receiver.KoboForbidden:
        raise HTTPException(status_code=403, detail="Not allowed")
    except kobo_receiver.KoboReceiverError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/friend/{friend_id}/revoke")
async def kobo_friend_revoke(friend_id: str, request: Request):
    jid = _jid(request)
    try:
        return JSONResponse(kobo_receiver.revoke_friend(friend_id, jid))
    except kobo_receiver.KoboForbidden:
        raise HTTPException(status_code=403, detail="Not allowed")
    except kobo_receiver.KoboReceiverError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/pair")
async def kobo_pair(request: Request):
    jid = _jid(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    code = (body.get("code") or "").strip()
    label = (body.get("label") or "").strip() or "Kobo"
    fmt = (body.get("preferred_format") or "epub").strip().lower()
    want_kepub = bool(body.get("kepubify", False))
    if not code:
        raise HTTPException(status_code=400, detail="Enter the code shown on your Kobo")
    ip = client_ip(request)
    try:
        token = kobo_receiver.claim_code(code, ip)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    try:
        device = kobo_store.add_device(jid, label, preferred_format=fmt, kepubify=want_kepub)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    kobo_receiver.bind_session(token, jid, device["id"])
    logger.info("Kobo paired jellyfin_id=%s device=%s", jid, device["id"])
    return JSONResponse({"device": _device_view(jid, device, request),
                         "devices": [_device_view(jid, d, request) for d in kobo_store.list_devices(jid)]})


@router.patch("/devices/{device_id}")
async def kobo_update_device(device_id: str, request: Request):
    jid = _jid(request)
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")
    try:
        kobo_store.update_device(jid, device_id, body)
    except KeyError:
        raise HTTPException(status_code=404, detail="Device not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return JSONResponse({"devices": [_device_view(jid, d, request) for d in kobo_store.list_devices(jid)]})


@router.delete("/devices/{device_id}")
async def kobo_remove_device(device_id: str, request: Request):
    jid = _jid(request)
    if not kobo_store.remove_device(jid, device_id):
        raise HTTPException(status_code=404, detail="Device not found")
    logger.info("Kobo device removed jellyfin_id=%s device=%s", jid, device_id)
    return JSONResponse({"success": True,
                         "devices": [_device_view(jid, d, request) for d in kobo_store.list_devices(jid)]})


@router.post("/devices/{device_id}/test")
async def kobo_test_device(device_id: str, request: Request):
    jid = _jid(request)
    dev = kobo_store.get_device(jid, device_id)
    if not dev:
        raise HTTPException(status_code=404, detail="Device not found")
    online = kobo_receiver.device_online(jid, device_id)
    return JSONResponse({
        "online": online,
        "message": "Receiver is online" if online
        else "Receiver page is not open — open the PiMedia Kobo URL on your Kobo and keep it on screen.",
        "last_seen": dev.get("last_seen"),
    })


# ── the Kobo receiver page (ES5, XHR — works in the Kobo's old browser) ──────
def _FRIEND_HTML_ERROR(message: str) -> str:
    msg = escape(message or "This Kobo link is not available.")
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiMedia Kobo</title><style>body{{font-family:Georgia,"Times New Roman",serif;margin:0;padding:24px;color:#1a1a1a}}.card{{border:2px solid #1a1a1a;border-radius:10px;padding:18px;max-width:640px}}</style></head>
<body><div class="card"><h1>Kobo link unavailable</h1><p>{msg}</p><p>This link may have expired or been revoked by the sender.</p></div></body></html>"""


def _FRIEND_HTML(tr: dict[str, Any], download_url: str) -> str:
    title = escape(tr.get("title") or tr.get("filename") or "Book")
    filename = escape(tr.get("filename") or "book")
    code = escape(tr.get("code") or "")
    href = escape(download_url, quote=True)
    expires = max(0, int(float(tr.get("expires") or 0) - time.time()))
    mins = max(1, int(expires / 60)) if expires else 0
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiMedia &rarr; Kobo</title>
<style>
*{{box-sizing:border-box;-webkit-text-size-adjust:100%}}body{{font-family:Georgia,"Times New Roman",serif;margin:0;padding:18px;background:#fff;color:#1a1a1a;line-height:1.5}}
h1{{font-size:24px;margin:0 0 6px}}.sub{{color:#555;font-size:15px;margin:0 0 18px}}.card{{border:2px solid #1a1a1a;border-radius:10px;padding:18px;margin:0 0 16px;max-width:720px}}
.code{{font-family:monospace;font-size:28px;letter-spacing:4px;font-weight:bold}}a.dl{{display:block;border:3px solid #1a1a1a;border-radius:10px;padding:18px;margin:14px 0;font-size:20px;text-align:center;text-decoration:none;color:#1a1a1a;font-weight:bold;word-break:break-word}}
.muted{{color:#555;font-size:14px}}
</style>
</head>
<body>
<div class="card">
  <h1>Book from PiMedia</h1>
  <p class="sub">Temporary Kobo delivery link. It expires in about {mins} minute{'s' if mins != 1 else ''}.</p>
  <div class="muted">Reference code</div>
  <div class="code">{code}</div>
  <a class="dl" href="{href}">Download<br><span style="font-size:16px;font-weight:normal">{filename}</span></a>
  <p class="muted">After the download starts, open the file from your Kobo downloads. Ask the sender for a new link if this page expires.</p>
</div>
<div class="card"><div class="muted"><b>Title</b><br>{title}</div></div>
</body>
</html>"""


_RECEIVER_HTML = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PiMedia &rarr; Kobo</title>
<style>
* { box-sizing: border-box; -webkit-text-size-adjust: 100%; }
body { font-family: Georgia, "Times New Roman", serif; margin: 0; padding: 18px;
  background: #ffffff; color: #1a1a1a; line-height: 1.5; }
h1 { font-size: 22px; margin: 0 0 4px; }
.sub { color: #555; font-size: 14px; margin: 0 0 18px; }
.card { border: 2px solid #1a1a1a; border-radius: 10px; padding: 18px; margin: 0 0 16px; }
.code { font-family: monospace; font-size: 46px; letter-spacing: 6px; text-align: center;
  margin: 8px 0; font-weight: bold; }
.muted { color: #555; font-size: 14px; }
.status { font-size: 16px; font-weight: bold; }
.dot { display: inline-block; width: 12px; height: 12px; border-radius: 50%; background: #999; margin-right: 6px; vertical-align: middle; }
.dot.on { background: #1f8a1f; }
a.dl { display: block; border: 2px solid #1a1a1a; border-radius: 8px; padding: 16px;
  margin: 10px 0; font-size: 18px; text-decoration: none; color: #1a1a1a; text-align: center; }
a.dl .fn { font-weight: bold; word-break: break-word; }
a.dl .sz { color: #555; font-size: 14px; }
button { font-size: 16px; padding: 10px 16px; border: 2px solid #1a1a1a; background: #fff;
  border-radius: 8px; margin-top: 8px; }
ol { padding-left: 22px; }
li { margin: 4px 0; }
</style>
</head>
<body>
<h1>PiMedia &rarr; Kobo</h1>
<p class="sub">Keep this page open while you send books.</p>

<div class="card" id="pairCard">
  <div class="muted">Your pairing code</div>
  <div class="code" id="code">------</div>
  <div class="muted">In PiMedia, open <b>Settings &rarr; E-Readers &rarr; Kobo</b>, choose
  <b>Pair Kobo</b>, and enter this code. The code expires &mdash; tap below for a new one.</div>
  <button type="button" onclick="newCode()">New code</button>
</div>

<div class="card" id="pairedCard" style="display:none">
  <div class="status"><span class="dot on"></span><span id="devName">Paired</span></div>
  <div class="muted">This Kobo is paired. Send a book from PiMedia and it will appear below.</div>
</div>

<div class="card" id="dlCard" style="display:none">
  <div class="status">Ready to download</div>
  <div id="dls"></div>
  <div class="muted">Tap a title to download it to your Kobo. Links expire after a while.</div>
</div>

<div class="card">
  <div class="muted"><b>How to use</b></div>
  <ol class="muted">
    <li>Keep this page open and on Wi-Fi.</li>
    <li>Pair once using the code above.</li>
    <li>In PiMedia, search a book and choose <b>Send to Kobo</b>.</li>
    <li>Tap the download link that appears here.</li>
  </ol>
</div>

<script>
function $(id){ return document.getElementById(id); }
function xhrGet(url, cb){
  var x = new XMLHttpRequest();
  x.open('GET', url, true);
  x.onreadystatechange = function(){
    if (x.readyState === 4){
      if (x.status >= 200 && x.status < 300){
        try { cb(JSON.parse(x.responseText)); } catch(e){}
      }
    }
  };
  x.send();
}
function xhrPost(url, cb){
  var x = new XMLHttpRequest();
  x.open('POST', url, true);
  x.onreadystatechange = function(){
    if (x.readyState === 4 && x.status >= 200 && x.status < 300){
      try { cb(JSON.parse(x.responseText)); } catch(e){}
    }
  };
  x.send();
}
function fmtSize(n){
  if (!n) return '';
  if (n > 1048576) return (n/1048576).toFixed(1) + ' MB';
  if (n > 1024) return Math.round(n/1024) + ' KB';
  return n + ' B';
}
function render(d){
  if (d.paired){
    $('pairCard').style.display = 'none';
    $('pairedCard').style.display = 'block';
    $('devName').innerHTML = d.device_label ? ('Paired: ' + d.device_label) : 'Paired';
  } else {
    $('pairCard').style.display = 'block';
    $('pairedCard').style.display = 'none';
    $('code').innerHTML = d.code || '------';
  }
  var t = d.transfers || [];
  if (t.length){
    var h = '';
    for (var i=0; i<t.length; i++){
      h += '<a class="dl" href="' + t[i].url + '">'
        +  '<span class="fn">' + t[i].filename + '</span><br>'
        +  '<span class="sz">' + fmtSize(t[i].size) + '</span></a>';
    }
    $('dls').innerHTML = h;
    $('dlCard').style.display = 'block';
  } else {
    $('dlCard').style.display = 'none';
  }
}
function poll(){ xhrGet('/kobo/poll', render); }
function newCode(){ xhrPost('/kobo/new-code', function(d){ if (d.code) $('code').innerHTML = d.code; }); }
poll();
setInterval(poll, 3000);
</script>
</body>
</html>
"""
