// Homeport: find a PiMedia server, remember it, then hand the whole screen
// to it. PiMedia itself runs in this web view; nothing is cached here except
// the list of server addresses.
(function () {
  'use strict';

  const STORE = 'homeport.servers';
  const DISCOVER = ['http://pimedia.local:8009', 'http://pimedia.local'];

  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let opening = null;

  function load() {
    try { return JSON.parse(localStorage.getItem(STORE) || '[]').filter(s => s && s.url); } catch (_) { return []; }
  }
  function save(list) {
    try { localStorage.setItem(STORE, JSON.stringify(list.slice(0, 6))); } catch (_) { /* private mode */ }
  }
  function remember(url) {
    const list = load().filter(s => s.url !== url);
    list.unshift({ url, at: Date.now() });
    save(list);
  }
  function forget(url) {
    save(load().filter(s => s.url !== url));
    render();
  }

  // Accepts what people actually type or scan: "192.168.1.20", "pimedia.local:8009",
  // a full URL, or a link with ?server=. Returns the addresses to try in order:
  // as typed first, then on PiMedia's own port when no port was given.
  function candidates(raw) {
    let text = String(raw || '').trim();
    if (!text) return [];
    const fromQr = text.match(/[?&]server=([^&]+)/);
    if (fromQr) text = decodeURIComponent(fromQr[1]);
    const typedScheme = /^https?:\/\//i.test(text);
    if (!typedScheme) text = 'http://' + text;
    let url;
    try { url = new URL(text); } catch (_) { return []; }
    if (!url.hostname) return [];
    const out = [url.origin];
    if (!url.port && url.protocol === 'http:') {
      const withPort = new URL(url.origin);
      withPort.port = '8009';
      // A bare address is most likely PiMedia's own port, so try that first.
      if (typedScheme) out.push(withPort.origin); else out.unshift(withPort.origin);
    }
    return out;
  }

  async function probe(url, timeoutMs = 6000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url + '/health', { signal: ctrl.signal, cache: 'no-store' });
      if (!r.ok) return { ok: false, why: `The server answered with an error (${r.status}).` };
      const data = await r.json().catch(() => ({}));
      if (data.app && data.app !== 'pimedia') return { ok: false, why: 'That address isn’t a PiMedia server.' };
      return { ok: true };
    } catch (e) {
      return { ok: false, why: e && e.name === 'AbortError'
        ? 'No answer. Check the address, and that this device is on the same network as PiMedia.'
        : 'Couldn’t reach that address. Check it, and that PiMedia is running.' };
    } finally {
      clearTimeout(timer);
    }
  }

  function show(id) {
    $('opening').hidden = id !== 'opening';
    $('connect').hidden = id !== 'connect';
  }

  function setError(msg) {
    $('error').textContent = msg || '';
    $('error').hidden = !msg;
  }

  async function open(target, { remembered = false } = {}) {
    const tries = Array.isArray(target) ? target : [target];
    const token = {};
    opening = token;
    show('opening');
    let result = { ok: false, why: '' };
    let url = tries[0];
    for (url of tries) {
      $('openingText').textContent = `Opening PiMedia at ${url.replace(/^https?:\/\//, '')}…`;
      result = await probe(url);
      if (opening !== token) return; // cancelled
      if (result.ok) break;
    }
    if (!result.ok) {
      show('connect');
      setError(remembered ? `Your server isn’t answering. ${result.why}` : result.why);
      $('address').value = tries[0].replace(/^http:\/\//, '');
      render();
      return;
    }
    remember(url);
    location.replace(url + '/?app=homeport');
  }

  function render() {
    const list = load();
    $('savedWrap').hidden = !list.length;
    const box = $('saved');
    box.textContent = '';
    for (const s of list) {
      const row = document.createElement('div');
      row.className = 'row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'server';
      btn.innerHTML = '<span><strong></strong><small></small></span><i aria-hidden="true">›</i>';
      btn.querySelector('strong').textContent = s.url.replace(/^https?:\/\//, '');
      btn.querySelector('small').textContent = 'Last used ' + new Date(s.at).toLocaleDateString();
      btn.addEventListener('click', () => open(s.url));
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'forget';
      del.textContent = 'Forget';
      del.setAttribute('aria-label', 'Forget ' + s.url);
      del.style.flex = '0 0 auto';
      del.addEventListener('click', () => forget(s.url));
      row.append(btn, del);
      box.append(row);
    }
  }

  async function discover() {
    for (const url of DISCOVER) {
      if (load().some(s => s.url === url)) continue;
      const r = await probe(url, 2500);
      if (r.ok) {
        $('foundUrl').textContent = url.replace(/^http:\/\//, '');
        $('found').hidden = false;
        $('useFound').onclick = () => open(url);
        return;
      }
    }
  }

  async function scan() {
    setError('');
    const scanner = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorBarcodeScanner;
    if (!scanner) { setError('Scanning needs the camera, which isn’t available here. Type the address instead.'); return; }
    try {
      // hint 0 = QR code
      const res = await scanner.scanBarcode({ hint: 0, scanInstructions: 'Point at the QR code in PiMedia → Settings → Connect the app', scanButton: false });
      const urls = candidates(res && res.ScanResult);
      if (!urls.length) { setError('That QR code isn’t a PiMedia address.'); return; }
      open(urls);
    } catch (e) {
      if (!/cancel/i.test(String(e && e.message))) setError('Couldn’t use the camera. Allow camera access in Settings, or type the address.');
    }
  }

  $('form').addEventListener('submit', e => {
    e.preventDefault();
    setError('');
    const urls = candidates($('address').value);
    if (!urls.length) { setError('Enter an address like 192.168.1.20:8009 or pimedia.local'); return; }
    open(urls);
  });
  $('scan').addEventListener('click', scan);
  $('cancelOpen').addEventListener('click', () => { opening = null; show('connect'); render(); });

  // PiMedia's "Switch server" comes back here with ?switch=1.
  const last = load()[0];
  if (last && !params.has('switch')) {
    open(last.url, { remembered: true });
  } else {
    show('connect');
    render();
  }
  discover();
})();
