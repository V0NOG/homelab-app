/* Atrium feedback layer (window.AtriumFX).
 *
 * Every toast in the app (desktop $store.app.toast and the phone layout's
 * own toast) asks this module how a message should be shown:
 *
 *   inline  – the control the person just pressed is still on screen: a small
 *             glass bubble above it, a ring pulse (or a shake for problems),
 *             a haptic tap and a quiet sound. Never goes into the bell.
 *   hud     – a quick result with nothing visible to point at (menu closed,
 *             page changed, "back online"): a small capsule above the dock /
 *             mini player for ~2 s. Never goes into the bell.
 *   banner  – background events (downloads finished, imports, failures) and
 *             anything carrying a button, progress or artwork: the full glass
 *             notification card. Problems and actionable items are recorded.
 *
 * "Just pressed" is tracked by following the last pointer/keyboard press and
 * any fetches it starts, so a slow API call still lands on its button.
 *
 * Sounds: five short synthesized glass tones in /sounds/. Settings: Off,
 * Alerts only, All (default). They never play while music, video, YouTube,
 * audiobooks or Jam are playing, while the page is hidden, or on top of each
 * other. Inside the iPhone app they are played natively as system sounds
 * (follow the silent switch, never interrupt other audio); older app builds
 * without that bridge stay silent rather than use Web Audio, because the
 * app's .playback audio session would stop other apps' audio.
 */
(function () {
  'use strict';

  const LS_SOUNDS = 'hl_fx_sounds';   // 'all' | 'alerts' | 'off'
  const LS_HAPTICS = 'hl_fx_haptics'; // '1' | '0'
  const read = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  const prefs = {
    sounds: ['all', 'alerts', 'off'].includes(read(LS_SOUNDS, 'all')) ? read(LS_SOUNDS, 'all') : 'all',
    haptics: read(LS_HAPTICS, '1') !== '0',
  };

  const RMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const COARSE = window.matchMedia ? window.matchMedia('(pointer: coarse)') : { matches: false };
  const nativeIOS = () => !!window.webkit?.messageHandlers?.atriumServerSettings;
  const nativeBridge = name => window.webkit?.messageHandlers?.[name] || null;

  /* ── "Just pressed" tracking ─────────────────────────────────────────── */
  const CONTROL = 'button, a[href], [role="button"], [role="switch"], [role="menuitem"], [role="tab"], [data-act], summary, input[type="checkbox"], input[type="submit"], input[type="radio"], select';
  const IGNORE = '.fxLayer, .toastHost, [data-floating-notice], .downloadNotice, .gsNotifLayer';
  let chain = null; // { el, sel, t, pending, settled }

  function controlFrom(target) {
    const el = target?.closest?.(CONTROL) || (target?.matches?.('input, textarea') ? target : null);
    if (!el || el.closest(IGNORE)) return null;
    return el;
  }

  function selectorFor(el) {
    // The phone layout redraws its pages, replacing the pressed node with an
    // identical one; remember how to find it again.
    try {
      const a = el.getAttribute('data-act');
      if (!a) return '';
      const p = el.getAttribute('data-p');
      return `[data-act="${CSS.escape(a)}"]` + (p ? `[data-p="${CSS.escape(p)}"]` : '');
    } catch { return ''; }
  }

  function mark(target) {
    const el = controlFrom(target);
    if (!el) return;
    chain = { el, root: el.getRootNode(), sel: selectorFor(el), t: Date.now(), pending: 0, settled: 0 };
    unlockAudio();
  }
  // The phone layout lives in a shadow root: use the real target, not the host.
  const realTarget = e => (e.composedPath ? e.composedPath()[0] : e.target);

  document.addEventListener('pointerdown', e => { if (e.button === 0 || e.pointerType !== 'mouse') mark(realTarget(e)); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') mark(realTarget(e)); }, true);
  document.addEventListener('submit', e => mark(e.submitter || realTarget(e)), true);

  function alive(c = chain) {
    if (!c) return false;
    const now = Date.now();
    if (now - c.t > 20000) return false;
    return now - c.t < 1600 || c.pending > 0 || (c.settled && now - c.settled < 1600);
  }

  // Requests started right after a press belong to it, so the answer to a
  // slow call ("Music queued") still finds the button that asked for it.
  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  if (nativeFetch) {
    window.fetch = function (...args) {
      const c = chain && Date.now() - chain.t < 1600 ? chain : null;
      const req = nativeFetch(...args);
      if (c) {
        c.pending++;
        req.then(() => {}, () => {}).then(() => { c.pending = Math.max(0, c.pending - 1); c.settled = Date.now(); });
      }
      return req;
    };
  }

  function visible(el) {
    if (!el || !el.isConnected) return false;
    try {
      if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    } catch {}
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return false;
    // Covered by a sheet or dialog that opened since the press?
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
    const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
    const root = el.getRootNode();
    const hit = (root && root.elementFromPoint ? root : document).elementFromPoint(x, y);
    return !hit || hit === el || el.contains(hit) || hit.contains(el) || !!hit.closest(IGNORE);
  }

  function anchor() {
    if (!alive()) return null;
    let el = chain.el;
    if (!el.isConnected && chain.sel) {
      const all = (chain.root && chain.root.querySelectorAll ? chain.root : document).querySelectorAll(chain.sel);
      el = all.length === 1 ? all[0] : null;
    }
    // Text fields: point at the form's submit button when there is one.
    if (el && el.matches?.('input:not([type="checkbox"]):not([type="radio"]):not([type="submit"]), textarea')) {
      const btn = el.form?.querySelector('button[type="submit"], button:not([type]), input[type="submit"]');
      if (btn && visible(btn)) el = btn;
    }
    return visible(el) ? el : null;
  }

  const userInitiated = () => alive();

  /* ── Deciding ────────────────────────────────────────────────────────── */
  const PROBLEM = /\b(couldn[’']?t|could not|can[’']?t|cannot|failed|fails|unable|error|didn[’']?t|not supported|unavailable|isn[’']?t|blocked|denied|not found|no longer|missing|invalid|offline)\b/i;
  const looksLikeProblem = text => PROBLEM.test(String(text || ''));

  function decide(type, opts = {}, text = '') {
    const actions = Array.isArray(opts.actions) ? opts.actions.length : opts.actions ? 1 : 0;
    if (opts.inline === false || opts.banner) return { mode: 'banner', user: userInitiated() };
    if (opts.hud) return { mode: 'hud', user: userInitiated() };
    const rich = actions || opts.key || opts.progress != null || opts.sticky || opts.thumb || opts.route || opts.record === true;
    const user = userInitiated();
    if (rich) return { mode: 'banner', user };
    const words = String(text || '').length + String(opts.detail || '').length;
    if (!user) {
      // Background: finished things and problems deserve the full card;
      // a short informational line is fine as a passing capsule.
      if (type === 'info' && words <= 70) return { mode: 'hud', user };
      return { mode: 'banner', user };
    }
    const el = opts.anchor || anchor();
    // Failures, and anything long enough that it needs reading, stay as a
    // card; the pressed control still shakes so the two are connected.
    if (type === 'bad' || words > 90 || (type === 'warn' && opts.detail)) return { mode: 'banner', user, el };
    if (el) return { mode: 'inline', user, el };
    return { mode: 'hud', user };
  }

  /* ── Drawing ─────────────────────────────────────────────────────────── */
  let layer = null, live = null, hudEl = null, hudTimer = 0;
  function ensureLayer() {
    if (layer && layer.isConnected) return layer;
    layer = document.createElement('div');
    layer.className = 'fxLayer';
    layer.setAttribute('aria-hidden', 'true');
    live = document.createElement('div');
    live.className = 'fxLive';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    document.body.append(layer, live);
    return layer;
  }

  const ICONS = {
    ok: '<path d="M20 6 9 17l-5-5"/>',
    info: '<path d="M20 6 9 17l-5-5"/>',
    warn: '<path d="M12 7v6M12 17h.01"/>',
    bad: '<path d="M18 6 6 18M6 6l12 12"/>',
  };
  const RING = { ok: 'rgba(48,209,88,', info: 'rgba(10,132,255,', warn: 'rgba(255,159,10,', bad: 'rgba(255,69,58,' };
  const icon = tone => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[tone] || ICONS.ok}</svg>`;
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toneOf = type => (type === 'bad' ? 'bad' : type === 'warn' ? 'warn' : type === 'info' ? 'info' : 'ok');

  function announce(text) {
    ensureLayer();
    live.textContent = '';
    setTimeout(() => { live.textContent = text; }, 30);
  }

  function holdFor(text) {
    return Math.min(2800, 1300 + String(text).length * 28);
  }

  function showInline(el, type, text) {
    const host = ensureLayer();
    const tone = toneOf(type);
    const r = el.getBoundingClientRect();
    const radius = getComputedStyle(el).borderRadius || '12px';

    // Ring pulse (or tinted flash) traced around the control.
    const ring = document.createElement('i');
    ring.className = `fxRing t-${tone}`;
    Object.assign(ring.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px', borderRadius: radius });
    host.append(ring);
    const pulse = RMQ.matches
      ? ring.animate([{ opacity: .9 }, { opacity: 0 }], { duration: 500, easing: 'ease-out' })
      : ring.animate([
        { opacity: 1, transform: 'scale(1)', boxShadow: `0 0 0 0 ${RING[tone]}.55)` },
        { opacity: 0, transform: 'scale(1.06)', boxShadow: `0 0 0 10px ${RING[tone]}0)` },
      ], { duration: 620, easing: 'cubic-bezier(.22,.8,.25,1)' });
    pulse.onfinish = () => ring.remove();

    if ((tone === 'warn' || tone === 'bad') && !RMQ.matches) shake(el);

    // Bubble above the control (below when there's no room).
    const bubble = document.createElement('div');
    bubble.className = `fxBubble t-${tone}`;
    bubble.innerHTML = `<span class="fxBubbleIcon">${icon(tone)}</span><span class="fxBubbleText">${esc(text)}</span>`;
    host.append(bubble);
    const b = bubble.getBoundingClientRect();
    const above = r.top - b.height - 10 > 8;
    const top = above ? r.top - b.height - 10 : Math.min(innerHeight - b.height - 8, r.bottom + 10);
    const left = Math.max(8, Math.min(innerWidth - b.width - 8, r.left + r.width / 2 - b.width / 2));
    Object.assign(bubble.style, { left: left + 'px', top: top + 'px' });
    const originX = Math.max(0, Math.min(b.width, r.left + r.width / 2 - left));
    bubble.style.transformOrigin = `${originX}px ${above ? '100%' : '0%'}`;
    const dy = above ? 6 : -6;
    const enter = RMQ.matches
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: `translateY(${dy}px) scale(.72)`, filter: 'blur(3px)' }, { opacity: 1, transform: 'none', filter: 'blur(0)' }];
    bubble.animate(enter, { duration: 340, easing: 'cubic-bezier(.34,1.4,.64,1)', fill: 'both' });
    setTimeout(() => {
      const exit = RMQ.matches
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateY(${-dy}px) scale(.96)` }];
      const a = bubble.animate(exit, { duration: 260, easing: 'ease-in', fill: 'forwards' });
      a.onfinish = () => bubble.remove();
    }, holdFor(text));
    announce(text);
  }

  function shake(el) {
    try {
      el.animate([
        { transform: 'translateX(0)' }, { transform: 'translateX(-5px)' }, { transform: 'translateX(4px)' },
        { transform: 'translateX(-3px)' }, { transform: 'translateX(2px)' }, { transform: 'translateX(0)' },
      ], { duration: 360, easing: 'ease-out', composite: 'add' });
    } catch {}
  }

  // Where the capsule should sit: just above whatever is pinned to the bottom
  // of the screen (phone dock, mini player, Now Playing bar).
  const BOTTOM_CHROME = '.tabbar, .anav, .mini, .amini, .fab, .mobileDock, .gsMobileDock, .nowPlayingBar, .mobileNowPlaying, .pmMiniPlayer';
  function bottomInset() {
    let top = innerHeight;
    const roots = [document, document.getElementById('pm3')?.shadowRoot].filter(Boolean);
    roots.flatMap(r => [...r.querySelectorAll(BOTTOM_CHROME)]).forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.height && r.width && r.bottom > innerHeight - 40 && r.top > innerHeight * .5 && visible(el)) top = Math.min(top, r.top);
    });
    return top < innerHeight ? `${Math.round(innerHeight - top + 12)}px` : 'calc(22px + env(safe-area-inset-bottom, 0px))';
  }

  function showHud(type, text) {
    const host = ensureLayer();
    const tone = toneOf(type);
    clearTimeout(hudTimer);
    const old = hudEl;
    if (old) {
      const a = old.animate([{ opacity: 1 }, { opacity: 0, transform: 'translate(-50%, -6px) scale(.96)' }], { duration: 160, fill: 'forwards' });
      a.onfinish = () => old.remove();
    }
    const el = document.createElement('div');
    el.className = `fxHud t-${tone}`;
    el.innerHTML = `<span class="fxBubbleIcon">${icon(tone)}</span><span class="fxBubbleText">${esc(text)}</span>`;
    el.style.bottom = bottomInset();
    // Centre over the content, not over the desktop sidebar.
    const side = document.querySelector('.gsSide');
    const sr = side && innerWidth > 760 ? side.getBoundingClientRect() : null;
    if (sr && sr.width && sr.left < 40 && sr.right < innerWidth / 2) el.style.left = `${Math.round((sr.right + innerWidth) / 2)}px`;
    host.append(el);
    hudEl = el;
    el.animate(RMQ.matches
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: 'translate(-50%, 14px) scale(.9)', filter: 'blur(4px)' }, { opacity: 1, transform: 'translate(-50%, 0) scale(1)', filter: 'blur(0)' }],
    { duration: 380, easing: 'cubic-bezier(.34,1.35,.64,1)', fill: 'both' });
    hudTimer = setTimeout(() => {
      const a = el.animate([{ opacity: 1 }, { opacity: 0, transform: 'translate(-50%, 8px) scale(.97)' }], { duration: 240, easing: 'ease-in', fill: 'forwards' });
      a.onfinish = () => { el.remove(); if (hudEl === el) hudEl = null; };
    }, holdFor(text) + 300);
    announce(text);
  }

  /* ── Haptics ─────────────────────────────────────────────────────────── */
  function haptic(kind) {
    if (!prefs.haptics) return;
    try {
      const h = nativeBridge('atriumHaptics');
      if (h) { h.postMessage(kind); return; }
      if (!COARSE.matches || !navigator.vibrate) return;
      navigator.vibrate({ success: 10, light: 8, selection: 6, warning: [12, 60, 12], error: [16, 50, 16, 50, 16] }[kind] || 8);
    } catch {}
  }

  /* ── Sounds ──────────────────────────────────────────────────────────── */
  // Generic tones, then one per kind of good news (opts.sound on a toast):
  // video = movie/TV/YouTube ready, music = songs imported, book = books and
  // audiobooks, offline = saved to this device, sent = delivered to Kindle/Kobo.
  const SOUNDS = ['confirm', 'warning', 'error', 'notify', 'done', 'video', 'music', 'book', 'offline', 'sent'];
  const KIND_SOUNDS = new Set(['video', 'music', 'book', 'offline', 'sent']);
  const ALERT_SOUNDS = new Set(['error', 'notify', 'done', 'video', 'music', 'book', 'offline']);
  let ctx = null, gain = null;
  const buffers = {};
  let lastAt = 0, lastName = '', idleTimer = 0;

  function mediaBusy() {
    try {
      for (const m of document.querySelectorAll('audio, video')) {
        if (!m.paused && !m.ended && !m.muted && m.volume > 0) return true;
      }
      const s = window.Alpine?.store;
      if (s) {
        if (s('previewPlayer')?.playing) return true;
        const jam = s('jam');
        if (jam?.session && (jam.player?.playing || jam.session.playing)) return true;
      }
      if (navigator.mediaSession?.playbackState === 'playing') return true;
    } catch {}
    return false;
  }

  function unlockAudio() {
    if (prefs.sounds === 'off' || nativeIOS() || ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
      gain = ctx.createGain();
      gain.gain.value = .55;
      gain.connect(ctx.destination);
      SOUNDS.forEach(load);
      scheduleIdle();
    } catch { ctx = null; }
  }

  function load(name) {
    if (!ctx || buffers[name]) return buffers[name];
    const get = nativeFetch || window.fetch.bind(window);
    buffers[name] = get(`/sounds/${name}.wav`)
      .then(r => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('missing'))))
      .then(data => new Promise((res, rej) => ctx.decodeAudioData(data, res, rej)))
      .catch(() => { delete buffers[name]; return null; });
    return buffers[name];
  }

  // Let the audio device go to sleep between sounds.
  function scheduleIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => { try { if (ctx?.state === 'running') ctx.suspend(); } catch {} }, 4000);
  }

  function play(name, { force = false } = {}) {
    if (!SOUNDS.includes(name)) return;
    if (!force) {
      if (prefs.sounds === 'off') return;
      if (prefs.sounds === 'alerts' && !ALERT_SOUNDS.has(name)) return;
      if (document.hidden || mediaBusy()) return;
      const now = Date.now();
      if (now - lastAt < 140 || (name === lastName && now - lastAt < 700)) return;
    }
    lastAt = Date.now(); lastName = name;
    const native = nativeBridge('atriumSound');
    if (native) { try { native.postMessage(name); } catch {} return; }
    if (nativeIOS()) return; // older iPhone app: no safe way to play
    if (!ctx) unlockAudio();
    if (!ctx) return;
    Promise.resolve(load(name)).then(buf => {
      if (!buf || !ctx) return;
      const start = () => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.connect(gain);
        src.start();
        scheduleIdle();
      };
      if (ctx.state === 'running') start();
      else ctx.resume().then(start, () => {});
    });
  }

  /* ── Cues (sound + haptic) per decision ──────────────────────────────── */
  function cue(decision, type, sound = '') {
    const tone = toneOf(type);
    const kind = (tone === 'ok' || tone === 'info') && KIND_SOUNDS.has(sound) ? sound : '';
    if (decision.mode === 'banner' && !decision.user) {
      play(kind || (tone === 'bad' ? 'error' : tone === 'warn' ? 'warning' : tone === 'ok' ? 'done' : 'notify'));
      haptic(tone === 'bad' ? 'error' : tone === 'warn' ? 'warning' : 'light');
      return;
    }
    if (tone === 'bad') { play('error'); haptic('error'); return; }
    if (tone === 'warn') { play('warning'); haptic('warning'); return; }
    play(kind || 'confirm');
    haptic('success');
  }

  /* ── Public API ──────────────────────────────────────────────────────── */
  // Called by the toast systems. Returns the decision; inline/hud are fully
  // handled here, a banner is left to the caller to draw.
  function present(type, title, opts = {}) {
    const text = String(title || '');
    const d = decide(type, opts, text);
    if (!opts.silent) cue(d, type, opts.sound);
    if (d.mode === 'banner' && d.el && (type === 'bad' || type === 'warn') && !RMQ.matches) shake(d.el);
    if (d.mode === 'inline') showInline(d.el, type, text);
    else if (d.mode === 'hud') showHud(type, text);
    return d;
  }

  const listeners = new Set();
  function setSounds(v) {
    if (!['all', 'alerts', 'off'].includes(v)) return;
    prefs.sounds = v;
    write(LS_SOUNDS, v);
    if (v !== 'off') { unlockAudio(); play(v === 'alerts' ? 'notify' : 'confirm', { force: true }); }
    listeners.forEach(fn => { try { fn(prefs); } catch {} });
    window.dispatchEvent(new CustomEvent('atrium:fx-prefs', { detail: { ...prefs } }));
  }
  function setHaptics(on) {
    prefs.haptics = !!on;
    write(LS_HAPTICS, on ? '1' : '0');
    if (on) haptic('success');
    window.dispatchEvent(new CustomEvent('atrium:fx-prefs', { detail: { ...prefs } }));
  }

  const SOUND_LABELS = [['video', 'Movies & TV ready'], ['music', 'Music imported'], ['book', 'Books & audiobooks ready'],
    ['offline', 'Saved to this device'], ['sent', 'Sent to Kindle or Kobo'], ['done', 'Other downloads done'],
    ['notify', 'General notice'], ['confirm', 'Something worked'], ['warning', 'Needs attention'], ['error', 'Something failed']];

  window.AtriumFX = {
    prefs, SOUND_LABELS,
    present, decide, cue, play, haptic,
    inline: (el, type, text) => { if (visible(el)) { cue({ mode: 'inline', user: true }, type); showInline(el, type, text); return true; } return false; },
    hud: (type, text) => { cue({ mode: 'hud', user: true }, type); showHud(type, text); },
    userInitiated, looksLikeProblem, mediaBusy,
    setSounds, setHaptics,
    hapticsAvailable: () => !!nativeBridge('atriumHaptics') || (COARSE.matches && !!navigator.vibrate),
    onChange: fn => { listeners.add(fn); return () => listeners.delete(fn); },
  };
})();
