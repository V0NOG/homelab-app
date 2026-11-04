/* PiMedia phone layout (v3).
 *
 * On phones (width 700px or less) this draws the app's main pages itself:
 * Home, Watch, Music, Read (books, audiobooks, manga), Search, Downloads and
 * Account. iPhone gets iOS 26 Liquid Glass, Android gets Material 3
 * Expressive. Everything renders inside a shadow root (#pm3), so the app's
 * CSS cannot leak in and this CSS cannot leak out; desktop and tablet are
 * untouched.
 *
 * Anything not rebuilt here yet (readers, torrent review, settings, files,
 * offline) opens the existing page ("classic" mode) with a floating button
 * that comes back. Playback reuses the app's own players:
 * Alpine.store('player') for video, Alpine.store('previewPlayer') for audio.
 *
 * Opt out with ?pm3=0 (stored), back in with ?pm3=1.
 */
(() => {
  const { ic } = window.PM3Icons || { ic: () => '' };
  const MQ = window.matchMedia ? window.matchMedia('(max-width: 700px)') : { matches: false, addEventListener() {} };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('pm3.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pm3.' + k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  };
  try {
    const flag = new URLSearchParams(location.search).get('pm3');
    if (flag === '0' || flag === '1') LS.set('off', flag === '0');
  } catch { /* old browser */ }

  const UA = navigator.userAgent || '';
  const S = {
    on: false,
    classic: null,
    plat: LS.get('plat', /Android/i.test(UA) ? 'android' : 'ios'),
    glass: LS.get('glass', 'clear'),
    homeV: LS.get('homeV', 'billboard'),
    tab: 'home',
    prevTab: 'home',
    stacks: {},
    sheet: null,
    toast: null,
    ui: {},
    q: '',
  };
  const R = {}, SH = {};
  const D = {};
  let host = null, shadow = null, back$ = null;

  /* ---------- app bridges ---------- */
  const app = () => (window.Alpine && window.Alpine.store('app')) || null;
  const store = name => { try { return window.Alpine.store(name); } catch { return null; } };
  const admin = () => !!app()?.isAdmin;
  const theme = () => (app()?.theme === 'light' ? 'light' : 'dark');
  const view = sel => { try { const el = document.querySelector(sel); return el && window.Alpine.$data(el); } catch { return null; } };
  const ios = () => S.plat === 'ios';
  const phoneName = () => (ios() ? 'iPhone' : 'phone');

  /* ---------- small helpers ---------- */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = p => (p ? Object.entries(p).map(([k, v]) => k + ':' + encodeURIComponent(v)).join(';') : '');
  function dec(s) {
    const o = {};
    if (!s) return o;
    s.split(';').forEach(kv => { const i = kv.indexOf(':'); if (i > 0) o[kv.slice(0, i)] = decodeURIComponent(kv.slice(i + 1)); });
    return o;
  }
  const go = (r, p) => ` data-go="${r}"${p ? ` data-p="${esc(enc(p))}"` : ''}`;
  const sh = (n, p) => ` data-sheet="${n}"${p ? ` data-p="${esc(enc(p))}"` : ''}`;
  const act = (a, p) => ` data-act="${esc(a)}"${p ? ` data-p="${esc(enc(p))}"` : ''}`;
  function tap(o) {
    if (!o) return '';
    if (o.go) return go(o.go, o.p);
    if (o.sheet) return sh(o.sheet, o.p);
    if (o.act) return act(o.act, o.p);
    return '';
  }
  const ui = (k, d) => (S.ui[k] === undefined ? d : S.ui[k]);
  const B = ' role="button" tabindex="0"';
  const pct = v => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  function fmtDur(sec) {
    sec = Math.round(Number(sec) || 0);
    if (!sec) return '';
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
  }
  function ago(ts) {
    const t = Number(ts) > 1e12 ? Number(ts) : Number(ts) * 1000;
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'Just now';
    if (m < 60) return `${m} min ago`;
    if (m < 1440) return `${Math.round(m / 60)} h ago`;
    const d = Math.round(m / 1440);
    return d === 1 ? 'Yesterday' : `${d} days ago`;
  }
  function hue(seed) {
    let h = 0;
    for (const c of String(seed || 'PiMedia')) h = ((h << 5) - h + c.charCodeAt(0)) | 0;
    return Math.abs(h) % 360;
  }
  const fallbackArt = seed => `background:linear-gradient(145deg,hsl(${hue(seed)} 55% 46%),hsl(${(hue(seed) + 60) % 360} 50% 20%))`;

  /* ---------- data ---------- */
  // Each source loads once, stays fresh for a minute and re-renders the page
  // when it arrives. A failed load is shown as an error with Try again.
  const SOURCES = {
    watchHome: () => API.watchHome(),
    dash: () => API.activityDashboard(),
    naviAlbums: () => API.naviRecentlyAdded(),
    naviSongs: () => API.naviSongs(1000),
    naviPlaylists: () => API.naviPlaylists(),
    musicQueue: () => API.musicQueue(),
    books: () => API.booksRecentlyAdded(),
    audio: () => API.audiobooksLibrary(),
    manga: () => API.mangaLibrary(),
    torrents: () => API.torrentQueue(),
    notes: () => API.activityNotifications(40),
    recs: () => API.torrentRecommendations(),
  };
  function need(key, loader, maxAge = 60000) {
    let e = D[key];
    const stale = e && e.status === 'ok' && Date.now() - e.t > maxAge;
    if (!e || stale || e.status === 'retry') {
      const prev = e && e.v;
      e = D[key] = { status: prev ? 'ok' : 'loading', v: prev, t: Date.now(), p: null };
      const fn = loader || SOURCES[key];
      e.p = Promise.resolve().then(fn).then(v => {
        D[key] = { status: 'ok', v, t: Date.now() };
        if (S.on) render(true);
      }).catch(err => {
        D[key] = prev ? { status: 'ok', v: prev, t: Date.now() } : { status: 'error', err, t: Date.now() };
        if (S.on) render(true);
      });
    }
    return D[key];
  }
  const val = key => (D[key] && D[key].status === 'ok' ? D[key].v : null);
  const items = v => (Array.isArray(v) ? v : (v && (v.items || v.results || v.queue)) || []);
  function state(...keys) {
    const es = keys.map(k => need(k));
    if (es.some(e => e.status === 'loading')) return 'loading';
    if (es.every(e => e.status === 'error')) return 'error';
    return 'ok';
  }
  function retryAll() {
    Object.keys(D).forEach(k => { if (D[k].status === 'error') D[k].status = 'retry'; });
    render();
  }
  function refresh(...keys) { keys.forEach(k => { if (D[k]) D[k].t = 0; }); }

  /* ---------- components ---------- */
  function img(src, cls, alt) {
    if (!src) return `<span class="${cls || ''} noart" style="${fallbackArt(alt)}"></span>`;
    return `<img class="${cls || ''}" src="${esc(src)}" alt="${esc(alt || '')}" loading="lazy" decoding="async" referrerpolicy="no-referrer">`;
  }
  function H(title, o = {}) {
    const t = o.go || o.sheet || o.act;
    return `<div class="sh${t ? ' tap' : ''}"${t ? B + tap(o) : ''}><h2>${esc(title)}${t ? ic('chev', 'shc') : ''}</h2>${o.right || ''}</div>`;
  }
  const rail = (html, cls) => (html ? `<div class="rail ${cls || ''}">${html}</div>` : '');
  function wavy(p) {
    const w = 200, end = Math.max(4, (p / 100) * w), wl = 16, a = 2.6;
    let d = `M${-wl} 6`;
    for (let x = -wl; x <= end + wl; x += 2) d += ` L${x.toFixed(1)} ${(6 + a * Math.sin((x / wl) * Math.PI * 2)).toFixed(2)}`;
    const id = 'w' + Math.random().toString(36).slice(2, 8);
    return `<div class="wavy"><svg viewBox="0 0 ${w} 12" preserveAspectRatio="none"><defs><clipPath id="${id}"><rect x="0" y="0" width="${end}" height="12"/></clipPath></defs>` +
      `<g clip-path="url(#${id})"><path class="wv" d="${d}"/></g>` +
      (end < w - 8 ? `<path class="wt" d="M${end + 6} 6 H${w - 2}"/><circle class="wd" cx="${w - 2}" cy="6" r="2"/>` : '') + '</svg></div>';
  }
  function bar(p, o = {}) {
    if (!ios() && o.wavy) return wavy(p);
    return `<div class="bar${o.cls ? ' ' + o.cls : ''}"><i style="width:${pct(p)}%"></i></div>`;
  }
  function btn(label, o = {}) {
    const k = o.k || 'fill';
    return `<button class="btn b-${k}${o.full ? ' full' : ''}${o.sm ? ' sm' : ''}${o.cls ? ' ' + o.cls : ''}"${tap(o)}${o.dis ? ' disabled' : ''}>${o.ic ? ic(o.ic) : ''}${label ? `<span>${esc(label)}</span>` : ''}</button>`;
  }
  const softK = () => (ios() ? 'gray' : 'tonal');
  function seg(key, opts, cur) {
    if (ios()) return `<div class="seg">${opts.map(([v, l]) => `<button class="${v === cur ? 'on' : ''}"${act('ui:' + key + ':' + v)}>${esc(l)}</button>`).join('')}</div>`;
    return `<div class="cbg">${opts.map(([v, l]) => `<button class="${v === cur ? 'on' : ''}"${act('ui:' + key + ':' + v)}>${v === cur ? ic('check') : ''}${esc(l)}</button>`).join('')}</div>`;
  }
  function chips(opts, o = {}) {
    return `<div class="chips${o.cls ? ' ' + o.cls : ''}">${opts.map(c => `<button class="chip${c.on ? ' on' : ''}"${tap(c)}>${!ios() && c.on ? ic('check') : ''}${esc(c.l)}</button>`).join('')}</div>`;
  }
  function toggle(on) {
    return `<span class="sw${on ? ' on' : ''}" role="switch" aria-checked="${on ? 'true' : 'false'}"><i>${!ios() && on ? ic('check') : ''}</i></span>`;
  }
  function group(rows, o = {}) {
    rows = rows.filter(Boolean);
    if (!rows.length) return '';
    return `<section class="grp${o.cls ? ' ' + o.cls : ''}">${o.h ? `<div class="gh">${esc(o.h)}</div>` : ''}<div class="gl">${rows.join('')}</div>${o.f ? `<div class="gf">${esc(o.f)}</div>` : ''}</section>`;
  }
  function row(o) {
    const t = o.go || o.sheet || o.act;
    return `<div class="row${o.danger ? ' danger' : ''}${o.cls ? ' ' + o.cls : ''}${t ? ' tap' : ''}"${t ? B + tap(o) : ''}>` +
      (o.tile ? `<span class="tile" style="--c:${o.tile[1]}">${ic(o.tile[0])}</span>` : '') +
      (o.icon ? `<span class="ricon">${ic(o.icon)}</span>` : '') +
      (o.img !== undefined ? img(o.img, 'rimg ' + (o.imgc || ''), o.alt || o.t) : '') +
      (o.lead || '') +
      `<div class="rt"><div class="r1">${o.raw ? o.t : esc(o.t)}</div>${o.s ? `<div class="r2">${esc(o.s)}</div>` : ''}${o.x || ''}</div>` +
      (o.v != null ? `<div class="rv">${esc(o.v)}</div>` : '') +
      (o.right || '') +
      (o.toggle != null ? toggle(o.toggle) : '') +
      (o.chev ? ic('chev', 'rc') : '') + '</div>';
  }
  const LT = t => `<h1 class="lt">${esc(t)}</h1>`;
  function empty(o) {
    return `<div class="empty"><span class="eic">${ic(o.ic || 'tray')}</span><h3>${esc(o.t)}</h3><p>${esc(o.s || '')}</p>${o.b || ''}</div>`;
  }
  function banner(o) {
    return `<div class="banner ${o.k || ''}">${ic(o.ic || 'info')}<div class="bt"><b>${esc(o.t)}</b>${o.s ? `<span>${esc(o.s)}</span>` : ''}</div>${o.b || ''}</div>`;
  }
  const pill = (t, k) => `<span class="pill ${k || ''}">${esc(t)}</span>`;
  function avatar(cls) {
    const u = app()?.user || {};
    const name = String(u.display_name || u.username || 'P').trim();
    return `<span class="avt ${cls || ''}">${esc(name.charAt(0).toUpperCase() || 'P')}</span>`;
  }
  function skel(kind) {
    const L = (w, h, r) => `<i class="sk" style="width:${w};height:${h}px;border-radius:${r == null ? 8 : r}px"></i>`;
    const loader = ios() ? '<div class="spin"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div>' : '<div class="morph"><i></i></div>';
    let h;
    if (kind === 'feed') h = `<div class="skw">${L('100%', 210, ios() ? 0 : 28)}<div class="skp">${L('42%', 22)}<div class="skr">${L('70%', 120, 12)}${L('70%', 120, 12)}</div>${L('38%', 22)}<div class="skr">${L('31%', 170, 10)}${L('31%', 170, 10)}${L('31%', 170, 10)}</div></div></div>`;
    else if (kind === 'grid') h = `<div class="skp">${L('60%', 32, 16)}<div class="skg">${Array(9).fill(L('100%', 160, 10)).join('')}</div></div>`;
    else if (kind === 'detail') h = `<div class="skw">${L('100%', 300, 0)}<div class="skp">${L('70%', 26)}${L('45%', 16)}${L('100%', 48, 24)}${L('100%', 14)}${L('92%', 14)}${L('80%', 14)}</div></div>`;
    else h = `<div class="skp">${Array(8).fill(`<div class="skl">${L('44px', 44, 10)}<div>${L('70%', 14)}${L('45%', 12)}</div></div>`).join('')}</div>`;
    return `<div class="loading">${loader}${h}</div>`;
  }
  function errState(what) {
    return empty({ ic: 'wifix', t: `Can't load ${what || 'this page'}`, s: 'Check that this phone can reach PiMedia, then try again.', b: btn('Try again', { k: softK(), ic: 'retry', act: 'retry' }) });
  }
  // Loading / error wrapper: run body() only once the named sources are in.
  function gate(keys, kind, what, body) {
    const st = state(...keys);
    if (st === 'loading') return skel(kind);
    if (st === 'error') return errState(what);
    return body();
  }

  /* ---------- media pieces ---------- */
  const watchKind = it => (it.type === 'series' ? 'TV show' : it.type === 'episode' ? 'Episode' : 'Movie');
  function poster(it, o = {}) {
    const p = it.played ? 0 : pct(it.progress_pct);
    return `<div class="pc"${B + go('title', { id: it.id })}><div class="pw">${img(it.poster, 'po', it.title)}${p ? bar(p) : ''}${it.unplayed_count ? `<span class="badge">${esc(it.unplayed_count)}</span>` : ''}</div>` +
      (o.noText ? '' : `<div class="pt">${esc(it.series_title || it.title)}</div><div class="ps">${esc(o.sub || it.year || watchKind(it))}</div>`) + '</div>';
  }
  function contCard(it) {
    const left = it.runtime_seconds && it.position_seconds ? `${fmtDur(it.runtime_seconds - it.position_seconds)} left` : 'Up next';
    const sub = it.type === 'episode' ? [it.code, left].filter(Boolean).join(' · ') : left;
    return `<div class="cw"${B + act('playv', { id: it.id })}><div class="cwi">${img(it.thumb || it.backdrop || it.poster, '', it.title)}${it.progress_pct ? bar(it.progress_pct) : ''}<span class="cwp">${ic('play')}</span></div>` +
      `<div class="pt">${esc(it.series_title || it.title)}</div><div class="ps">${esc(sub)}</div></div>`;
  }
  function billboard(it, label) {
    if (!it) return '';
    const sub = [watchKind(it), (it.genres || [])[0], it.year, it.runtime_seconds && it.type === 'movie' ? fmtDur(it.runtime_seconds) : ''].filter(Boolean).join(' · ');
    const titleEl = it.logo ? img(it.logo, 'bbl', it.title) : `<h2 class="bbt">${esc(it.series_title || it.title)}</h2>`;
    return `<div class="bb"${B + go('title', { id: it.series_id || it.id })}>${img(it.backdrop || it.poster, 'bbi', '')}<div class="bbg"></div><div class="bbc">${titleEl}` +
      `<div class="bbm">${esc(sub)}</div><div class="bbb">${btn(label || (it.progress_pct ? 'Resume' : 'Play'), { k: ios() ? 'white' : 'fill', ic: 'play', act: 'playv', p: { id: it.id } })}</div></div></div>`;
  }
  function carousel(list) {
    return `<div class="car">${list.slice(0, 5).map((it, i) => `<div class="ci${i === 0 ? ' big' : ''}"${B + go('title', { id: it.series_id || it.id })}>${img(it.backdrop || it.poster, '', '')}<div class="cig"></div>` +
      `<div class="cit${i ? ' sm' : ''}"><b>${esc(it.series_title || it.title)}</b>${i ? '' : `<span>${esc([watchKind(it), it.year].filter(Boolean).join(' · '))}</span>`}</div></div>`).join('')}</div>`;
  }
  const naviCover = a => (a && (a.coverArt ? API.naviCoverUrl(a.coverArt) : a.coverUrl)) || '';
  function albumCard(a) {
    return `<div class="ac"${B + go('album', { id: a.id, name: a.name || a.album || '' })}>${img(naviCover(a), 'aci', a.name || a.album)}<div class="pt">${esc(a.name || a.album)}</div><div class="ps">${esc(a.artist || '')}</div></div>`;
  }
  const mosaicArt = urls => (urls.length >= 4 ? urls.slice(0, 4) : urls.slice(0, 1)).map(u => img(u, '', '')).join('') || noteTile();
  const noteTile = () => `<span class="ntile">${ic('note')}</span>`;
  const bookCover = it => {
    const v = view('.booksCinemaPage');
    try { if (v && typeof v.bookCoverUrl === 'function') return v.bookCoverUrl(it); } catch { /* fall back */ }
    return it.coverUrl || it.cover_url || it.cover || '';
  };
  function bookCard(it, o = {}) {
    return `<div class="bc"${B + act('openbook', { i: o.i })}><div class="bw">${img(bookCover(it), 'bci', it.title)}${o.badge ? `<span class="badge">${esc(o.badge)}</span>` : ''}</div>` +
      `<div class="pt">${esc(it.title || it.name)}</div><div class="ps">${esc(o.sub || it.author || '')}</div></div>`;
  }
  const audioTitle = it => { const v = view('.booksCinemaPage'); try { return v?.audioDisplayTitle?.(it) || it.title || it.name; } catch { return it.title || it.name; } };
  const audioAuthor = it => { const v = view('.booksCinemaPage'); try { return v?.audioDisplayAuthor?.(it) || it.author || ''; } catch { return it.author || ''; } };
  const audioPct = it => { const v = view('.booksCinemaPage'); try { return pct(v?.audiobookResumePercent?.(it) || it.progress || 0); } catch { return pct(it.progress); } };
  function sqart(src, cls, alt) {
    if (!src) return `<span class="sqart ${cls || ''} noart" style="${fallbackArt(alt)}"></span>`;
    return `<span class="sqart ${cls || ''}"><img class="sqb" src="${esc(src)}" alt="" loading="lazy"><img class="sqf" src="${esc(src)}" alt="${esc(alt || '')}" loading="lazy"></span>`;
  }
  function audioCard(it, i, o = {}) {
    const p = audioPct(it);
    return `<div class="ac"${B + go('abook', { i })}><div class="aw">${sqart(bookCover(it), 'aci', audioTitle(it))}${p && p < 100 ? bar(p) : ''}</div>` +
      `<div class="pt">${esc(audioTitle(it))}</div><div class="ps">${esc(o.sub || audioAuthor(it))}</div></div>`;
  }
  function mangaCard(m, i) {
    const unread = Number(m.unread_count) || 0;
    const sub = m.current_chapter ? (unread ? `Ch ${m.current_chapter} · ${unread} new` : `Ch ${m.current_chapter}`) : (m.author || '');
    return `<div class="bc"${B + act('openmanga', { i })}><div class="bw">${img(m.cover_url || m.coverUrl, 'bci', m.title)}${unread ? `<span class="badge new">${unread} new</span>` : ''}</div><div class="pt">${esc(m.title)}</div><div class="ps">${esc(sub)}</div></div>`;
  }

  /* ---------- classic pages ---------- */
  // Opens one of the existing app pages for features not rebuilt here yet.
  const TAB_SEL = {
    torrent_cinema: '.torrentCinemaPage', music_cinema: '.musicCinemaPage', books: '.booksCinemaPage', manga_cinema: '.mangaCinemaPage',
  };
  function classic(tab, after, label) {
    const a = app();
    if (!a) return;
    S.classic = { tab, label: label || 'PiMedia' };
    // An open sheet hands its history entry over instead of popping one and
    // pushing another (history.back() is async and would eat the new entry).
    if (S.sheet) S.sheet = null; else pushHist();
    setOn(false, true);
    bypass = true;
    try { a.showTab(tab); } catch { /* tab not allowed */ } finally { bypass = false; }
    if (after) {
      let tries = 0;
      const run = () => {
        tries += 1;
        const v = view(TAB_SEL[tab] || '');
        if ((v || !TAB_SEL[tab]) && after(v) !== false) return;
        if (tries < 12) setTimeout(run, 150 * tries);
      };
      setTimeout(run, 60);
    }
  }
  // Same hand-off the old Home search used: the target page picks it up.
  function classicOpen(target, item, query) {
    const tab = { torrents: 'torrent_cinema', music: 'music_cinema', books: 'books', audiobooks: 'books', manga: 'manga_cinema' }[target];
    const detail = { target, query: query || item?.title || '', item, result: item ? { raw: item, title: item.title } : null, openId: `pm3:${Date.now()}:${target}` };
    window.PiMediaPendingHomeOpen = detail;
    classic(tab, v => {
      try { window.dispatchEvent(new CustomEvent('pimedia:home-open', { detail })); } catch { /* old browser */ }
      if (target === 'books' && v?.openBookDetail && item) { v.openBookDetail(item, { resolve: true }); window.PiMediaPendingHomeOpen = null; }
      return true;
    });
  }
  function exitClassic(fromPop) {
    if (!S.classic) return;
    S.classic = null;
    if (!fromPop) popHist();
    sync(true);
  }
  // While an old page is open, its own back buttons and tab links come back
  // here instead of wandering into the old design.
  let bypass = false;
  const OLD_TO_NEW = { activity: ['home'], torrent_cinema: ['watch'], music_cinema: ['music'], books: ['read', 'books'], manga_cinema: ['read', 'manga'] };
  function hookStore(a) {
    if (a.__pm3Hooked) return;
    a.__pm3Hooked = true;
    const origShow = a.showTab, origBack = a.goBack;
    a.showTab = function (tab) {
      if (bypass || !S.classic || !MQ.matches) return origShow.call(this, tab);
      const t = { torrents: 'torrent_cinema', music: 'music_cinema', manga: 'manga_cinema', audiobooks: 'books' }[tab] || tab;
      if (t === this.activeTab) return origShow.call(this, tab);
      if (this._suppressNavPush) { exitClassic(); return undefined; }
      const m = OLD_TO_NEW[t];
      if (m) {
        exitClassic();
        if (m[1]) S.ui.rs = m[1];
        switchTab(m[0]);
        return undefined;
      }
      S.classic.tab = t;
      return origShow.call(this, tab);
    };
    a.goBack = function () {
      if (!S.classic || !MQ.matches) return origBack.call(this);
      const handled = origBack.call(this);
      if (!handled && S.classic) exitClassic();
      return true;
    };
  }

  /* ---------- history ---------- */
  // Every page or sheet opened here adds a browser history entry, so the
  // Android back button and browser back walk back through PiMedia instead of
  // leaving it. Back pressed inside the app consumes its entry quietly.
  let depth = 0, skipPop = 0;
  function pushHist() { try { history.pushState({ pm3: true }, ''); depth += 1; } catch { /* sandboxed */ } }
  function popHist() { if (depth > 0) { depth -= 1; skipPop += 1; try { history.back(); } catch { skipPop -= 1; } } }
  function onPop() {
    if (skipPop > 0) { skipPop -= 1; return; }
    depth = Math.max(0, depth - 1);
    if (S.classic) { exitClassic(true); return; }
    if (S.on) back(true);
  }

  /* ---------- navigation ---------- */
  const TABS = [['home', 'Home', 'home'], ['watch', 'Watch', 'tv'], ['music', 'Music', 'note'], ['read', 'Read', 'book']];
  const rootOf = t => ({ home: 'home', watch: 'watch', music: 'music', read: 'read', search: 'search' })[t] || 'home';
  function stack(t) {
    t = t || S.tab;
    if (!S.stacks[t]) S.stacks[t] = [{ r: rootOf(t), p: {}, y: 0 }];
    return S.stacks[t];
  }
  const cur = () => { const s = stack(); return s[s.length - 1]; };
  const scroller = () => shadow && shadow.querySelector('.scroll');
  function saveY() { const sc = scroller(); if (sc) cur().y = sc.scrollTop; }
  function navTo(r, p) {
    if (!R[r]) return;
    if (R[r].root) { switchTab(r === 'search' ? 'search' : R[r].tab, p); return; }
    saveY();
    stack().push({ r, p: p || {}, y: 0 });
    if (S.sheet) S.sheet = null; else pushHist();
    render();
  }
  function switchTab(t, p) {
    saveY();
    if (t === 'search' && S.tab !== 'search') S.prevTab = S.tab;
    if (S.tab === t && !p) {
      const s = stack(t);
      if (s.length > 1) s.length = 1; else s[0].y = 0;
    }
    S.tab = t;
    if (p) { const s = stack(); s.length = 1; s[0].p = Object.assign({}, s[0].p, p); }
    closeSheet();
    render();
    if (t === 'search') focusSearch();
  }
  function closeSheet() { if (S.sheet) { S.sheet = null; popHist(); } }
  function openSheet(n, p) { S.sheet = { n, p: p || {} }; pushHist(); render(true); }
  function back(fromPop) {
    if (S.sheet) { S.sheet = null; if (!fromPop) popHist(); render(true); return true; }
    const s = stack();
    if (s.length > 1) { s.pop(); if (!fromPop) popHist(); render(); return true; }
    if (S.tab === 'search') { S.tab = S.prevTab || 'home'; render(); return true; }
    return false;
  }

  /* ---------- playback ---------- */
  function playVideo(id) {
    const p = store('player');
    if (!p || !id) return;
    const it = findWatchItem(id);
    try { p.play(id, it ? { item: it } : {}); } catch { toast("Couldn't start playback"); }
  }
  function findWatchItem(id) {
    const w = val('watchHome');
    for (const r of (w && w.rows) || []) { const f = (r.items || []).find(x => x.id === id); if (f) return f; }
    for (const k of Object.keys(D)) {
      const v = D[k] && D[k].v;
      if (k.startsWith('witem:') && v) {
        if (v.item && v.item.id === id) return v.item;
        const e = (v.episodes || []).find(x => x.id === id);
        if (e) return e;
        if (v.next_up && v.next_up.id === id) return v.next_up;
      }
    }
    return null;
  }
  function trackTarget(s) {
    const cover = naviCover(s);
    return {
      key: 'pm3:' + s.id, id: s.id, title: s.title || 'Song', sub: [s.artist, s.album].filter(Boolean).join(' · '),
      artist: s.artist || '', album: s.album || '', streamUrl: API.naviTrackStreamUrl(s.id), provider: 'navidrome',
      artworkUrl: cover, coverUrl: cover, duration: s.duration || 0, sourceResult: { ...s },
    };
  }
  function playSongs(list, i, shuffle) {
    const pp = store('previewPlayer');
    if (!pp || !list || !list.length) return;
    const q = list.map(trackTarget);
    let start = q[i || 0] || q[0];
    if (shuffle) { start = q[Math.floor(Math.random() * q.length)]; if (!pp.shuffle) pp.toggleShuffle?.(); }
    pp.play(start, q);
    render(true);
  }
  function miniHTML() {
    const pp = store('previewPlayer');
    if (!pp || !pp.active || !pp.item) return '';
    const it = pp.item;
    const art = it.artworkUrl || it.coverUrl || it.thumbnail || '';
    const icn = pp.loading ? 'clock' : pp.playing ? 'pause' : 'play';
    const prog = pp.duration ? pct((pp.time / pp.duration) * 100) : 0;
    const inner = `${img(art, '', it.title)}<div class="mt"><b>${esc(it.title || 'Playing')}</b><span>${esc(it.sub || it.artist || '')}</span></div>` +
      `<button class="mb"${act('pp')} aria-label="Play or pause">${ic(icn)}</button><button class="mb"${act('nexttrack')} aria-label="Next">${ic('next')}</button>`;
    return ios() ? `<div class="mini glass"${B + act('expand')}>${inner}</div>` : `<div class="amini"${B + act('expand')}>${inner}<i class="mprog" style="width:${prog}%"></i></div>`;
  }

  /* ---------- chrome ---------- */
  function downloadsBadge() {
    const d = val('dash');
    const n = d && d.summary ? (Number(d.summary.needs_review) || 0) + (Number(d.summary.alerts) || 0) : 0;
    return n ? String(n) : '';
  }
  function rootActs(r) {
    const a = [];
    if (r === 'home') a.push({ ic: 'bell', go: 'bell', l: 'Notifications' });
    if (r === 'music') a.push({ ic: 'plus', act: 'musicreq', l: 'Request music' });
    a.push({ ic: 'dl', go: 'dl', l: 'Downloads', badge: downloadsBadge() });
    return a;
  }
  function iosNav(r, p, d, root) {
    const left = root ? '' : `<button class="gbtn glass"${act('back')} aria-label="Back">${ic('back')}</button>`;
    const acts = d.acts ? d.acts(p) : root ? rootActs(r) : [];
    const grp = acts.length ? `<div class="ggrp glass">${acts.map(a => `<button class="gi${a.txt ? ' txt' : ''}"${tap(a)} aria-label="${esc(a.l || a.txt || a.ic)}">${a.ic ? ic(a.ic) : ''}${a.txt ? `<span>${esc(a.txt)}</span>` : ''}${a.badge ? `<span class="nb">${esc(a.badge)}</span>` : ''}</button>`).join('')}</div>` : '';
    const av = root ? `<button class="gbtn glass avb"${go('account')} aria-label="Account">${avatar()}</button>` : '';
    const title = typeof d.title === 'function' ? d.title(p) : (d.title || '');
    return `<div class="edge"></div><header class="nav${d.large ? ' haslt' : ''}"><div class="nl">${left}</div><div class="nt">${esc(title)}</div><div class="nr">${grp}${av}</div></header>`;
  }
  function andHeader(r, p, d, root) {
    const title = typeof d.title === 'function' ? d.title(p) : (d.title || '');
    if (root && r === 'search') {
      return `<header class="asb"><div class="sbar">${ic('search', 'sbi0')}<input class="sinput" data-search type="search" enterkeyhint="search" autocomplete="off" placeholder="Search PiMedia" value="${esc(S.q)}">${S.q ? `<button class="ib"${act('q:')} aria-label="Clear">${ic('x')}</button>` : ''}<button class="aav"${go('account')} aria-label="Account">${avatar()}</button></div></header>`;
    }
    if (root) {
      const extra = rootActs(r).filter(a => a.ic !== 'dl').map(a => `<button class="ib"${tap(a)} aria-label="${esc(a.l)}">${ic(a.ic)}</button>`).join('');
      return `<header class="asb"><div class="sbar"${B + act('tab:search')}>${ic('search', 'sbi0')}<span class="sbp">Search PiMedia</span>${extra}<button class="aav"${go('account')} aria-label="Account">${avatar()}</button></div></header>`;
    }
    const acts = (d.acts ? d.acts(p) : []).map(a => (a.txt && !a.ic
      ? `<button class="btn b-text sm"${tap(a)}><span>${esc(a.txt)}</span></button>`
      : `<button class="ib"${tap(a)} aria-label="${esc(a.l || a.ic)}">${ic(a.ic === 'more' ? 'morev' : a.ic)}${a.badge ? `<span class="nb">${esc(a.badge)}</span>` : ''}</button>`)).join('');
    const hero = typeof d.hero === 'function' ? d.hero(p) : d.hero;
    return `<header class="atb${hero ? ' over' : ''}"><button class="ib"${act('back')} aria-label="Back">${ic('aback')}</button><div class="att">${esc(title)}</div><div class="aacts">${acts}</div></header>`;
  }
  function tabbar() {
    if (ios()) {
      if (S.tab === 'search') {
        const prev = TABS.find(t => t[0] === (S.prevTab || 'home')) || TABS[0];
        return `<nav class="tabbar searching"><button class="tsq glass"${act('back')} aria-label="${prev[1]}">${ic(prev[2])}</button>` +
          `<label class="sfield glass">${ic('search')}<input class="sinput" data-search type="search" enterkeyhint="search" autocomplete="off" placeholder="Movies, music, books, manga" value="${esc(S.q)}">${S.q ? `<button class="sx"${act('q:')} aria-label="Clear">${ic('x')}</button>` : ''}</label></nav>`;
      }
      return `<nav class="tabbar"><div class="tb glass n4">${TABS.map(([k, l, i]) => `<button class="${S.tab === k ? 'on' : ''}"${act('tab:' + k)}>${ic(S.tab === k ? i + '-f' : i)}<span>${l}</span></button>`).join('')}</div>` +
        `<button class="tsq glass"${act('tab:search')} aria-label="Search">${ic('search')}</button></nav>`;
    }
    return `<nav class="anav">${TABS.map(([k, l, i]) => `<button class="${S.tab === k ? 'on' : ''}"${act('tab:' + k)}><span class="ai">${ic(S.tab === k ? i + '-f' : i)}</span><span>${l}</span></button>`).join('')}</nav>`;
  }
  function sheetHTML(n, p) {
    const f = SH[n];
    if (!f) return '';
    const s = f(p || {});
    const head = ios()
      ? `<div class="shh"><button class="gbtn glass sm"${act('close')} aria-label="Close">${ic('x')}</button><div class="sht">${esc(s.title || '')}</div>${s.right || '<span class="gsp"></span>'}</div>`
      : `<div class="shh"><div class="sht">${esc(s.title || '')}</div>${s.right || ''}</div>`;
    return `<div class="shw"><div class="scrim"${act('close')}></div><div class="sheet ${s.size || 'med'}${s.cls ? ' ' + s.cls : ''}"><div class="grab"></div>${head}<div class="shb">${s.body}</div></div></div>`;
  }
  function toastHTML(t) {
    return `<div class="toast${ios() ? ' glass' : ''}">${ios() ? ic(t.ic || 'check') : ''}<span>${esc(t.m)}</span></div>`;
  }
  let toastTimer = 0;
  function toast(m, o = {}) {
    S.toast = Object.assign({ m }, o);
    render(true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { S.toast = null; render(true); }, 2600);
  }

  /* ---------- render ---------- */
  function appHTML(r, p) {
    const d = R[r] || R.home;
    const hero = typeof d.hero === 'function' ? d.hero(p) : d.hero;
    const root = !!d.root;
    let main;
    try { main = d.body(p); } catch (e) { console.error('[pm3]', r, e); main = errState(); }
    const large = typeof d.large === 'function' ? d.large(p) : d.large;
    const lt = ios() && large ? LT(large) : '';
    const off = app()?.browserOnline === false ? banner({ k: 'warn', ic: 'wifix', t: "You're offline", s: `Saved items still work. Open Saved on this ${phoneName()} from Account.` }) : '';
    const hideTabs = d.noTabs || (!ios() && S.tab === 'search');
    const m = d.noMini ? '' : miniHTML();
    const fab = !ios() && root && (r === 'home' || r === 'watch')
      ? `<button class="fab${m ? ' up' : ''}"${go('dl')}>${ic('dl')}<span>Downloads</span>${downloadsBadge() ? `<span class="nb">${downloadsBadge()}</span>` : ''}</button>` : '';
    const cls = ['app', S.plat, theme(), 'g-' + S.glass, hero ? 'hero' : '', hideTabs ? 'notabs' : '', m ? 'hasmini' : '', 'bare', d.cls || ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-r="${r}">` +
      `<div class="scroll"><div class="content">${lt}${off}${main}</div></div>` +
      (ios() ? iosNav(r, p, d, root) : andHeader(r, p, d, root)) +
      m + fab + (hideTabs ? '' : tabbar()) +
      (S.sheet ? sheetHTML(S.sheet.n, S.sheet.p) : '') +
      (S.toast ? toastHTML(S.toast) : '') + '</div>';
  }
  let renderQueued = false;
  function render(keep) {
    if (!S.on || !shadow) return;
    if (keep === true && renderQueued) return;
    const ph = shadow.getElementById('phone');
    const c = cur();
    const old = scroller();
    const y = keep && old ? old.scrollTop : (c.y || 0);
    const shb = ph.querySelector('.shb');
    const sheetY = keep && shb ? shb.scrollTop : 0;
    const focused = shadow.activeElement && shadow.activeElement.matches('[data-search],[data-k]') ? shadow.activeElement : null;
    const fsel = focused ? (focused.dataset.k ? `[data-k="${focused.dataset.k}"]` : '[data-search]') : '';
    const sel = focused ? [focused.selectionStart, focused.selectionEnd] : null;
    ph.innerHTML = appHTML(c.r, c.p);
    const sc = scroller();
    if (sc) {
      sc.scrollTop = y;
      sc.closest('.app').classList.toggle('scrolled', sc.scrollTop > 24);
      sc.addEventListener('scroll', () => sc.closest('.app').classList.toggle('scrolled', sc.scrollTop > 24), { passive: true });
    }
    const nb = ph.querySelector('.shb');
    if (nb) nb.scrollTop = sheetY;
    if (focused) {
      const inp = ph.querySelector(fsel);
      if (inp) { inp.focus({ preventScroll: true }); try { inp.setSelectionRange(sel[0], sel[1]); } catch { /* type=search */ } }
    }
    setThemeColor();
  }
  function focusSearch() {
    setTimeout(() => { const i = shadow && shadow.querySelector('[data-search]'); if (i && !S.q) i.focus(); }, 60);
  }
  function setThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const dark = theme() === 'dark' || (R[cur().r] || {}).dark;
    meta.content = ios() ? (dark ? '#000000' : '#ffffff') : (dark ? '#111418' : '#f8f9ff');
  }

  /* =====================================================================
     PAGES
     ===================================================================== */

  /* ---------- Home ---------- */
  function needsYou() {
    const d = val('dash');
    const list = (d && d.needs_review) || [];
    const alerts = (d && d.alerts) || [];
    const rows = [...alerts.slice(0, 3).map(a => row({ tile: ['warn', '#ff8d28'], t: a.title || 'Something needs a look', s: a.message || '', chev: 1, act: 'classic:queue' })),
      ...list.slice(0, 4).map(n => row({ tile: ['link', '#6155f5'], t: n.title || 'Download', s: n.message || 'Needs a quick check', chev: 1, ...(n.item && n.item.id ? { go: 'dlx', p: { id: n.item.id } } : { act: 'classic:queue' }) }))];
    return group(rows, { h: 'Needs you', cls: 'needs' });
  }
  function keepReading() {
    const d = val('dash');
    const cont = ((d && d.continue_items) || []).filter(x => x.kind === 'manga' || x.kind === 'book');
    if (!cont.length) return '';
    return H('Keep reading', { go: 'read' }) + rail(cont.map((it, i) =>
      `<div class="bc"${B + act('opencont', { i })}><div class="bw">${img(it.cover_url || it.coverUrl, 'bci', it.title)}</div><div class="pt">${esc(it.title)}</div><div class="ps">${esc(it.subtitle || (it.kind === 'manga' ? 'Manga' : 'Book'))}</div></div>`).join(''), 'books');
  }
  R.home = {
    tab: 'home', root: true, large: 'Home', title: 'Home',
    body() {
      need('dash');
      need('audio');
      need('naviAlbums');
      return gate(['watchHome'], 'feed', 'Home', () => {
        const w = val('watchHome') || {};
        const rowsBy = k => ((w.rows || []).find(x => x.key === k) || {}).items || [];
        const cont = rowsBy('continue');
        let h = '';
        const a = app();
        if (a?.installHintOpen) {
          h += `<div class="pad">${banner({ k: 'info', ic: 'phone', t: 'Add PiMedia to your Home Screen', s: 'Tap Share, then Add to Home Screen. It opens full screen like an app.', b: btn('OK', { sm: 1, k: softK(), act: 'dismisshint' }) })}</div>`;
        }
        if (S.homeV === 'billboard' && cont[0]) h += `<div class="pad">${billboard(cont[0], 'Resume')}</div>`;
        h += needsYou();
        const contRest = S.homeV === 'billboard' ? cont.slice(1) : cont;
        if (contRest.length) h += H('Continue watching', { go: 'watch' }) + rail(contRest.map(contCard).join(''), 'wide');
        h += keepReading();
        const audio = items(val('audio')).map((it, i) => [it, i]).filter(([it]) => { const p = audioPct(it); return p > 0 && p < 100; });
        if (audio.length) h += H('Continue listening', { go: 'read', p: { seg: 'audio' } }) + rail(audio.slice(0, 8).map(([it, i]) => audioCard(it, i, { sub: `${audioPct(it)}% listened` })).join(''), 'sq');
        const albums = items(val('naviAlbums'));
        if (albums.length) h += H('New in Music', { go: 'music' }) + rail(albums.slice(0, 10).map(albumCard).join(''), 'sq');
        const movies = rowsBy('movies'), shows = rowsBy('shows');
        if (movies.length) h += H('New movies', { go: 'watchlib', p: { kind: 'movie' } }) + rail(movies.slice(0, 12).map(x => poster(x)).join(''), 'posters');
        if (shows.length) h += H('New episodes', { go: 'watchlib', p: { kind: 'series' } }) + rail(shows.slice(0, 12).map(x => poster(x)).join(''), 'posters');
        const manga = items(val('manga')).map((m, i) => [m, i]).filter(([m]) => Number(m.unread_count) > 0);
        if (manga.length) h += H('New chapters', { go: 'read', p: { seg: 'manga' } }) + rail(manga.slice(0, 10).map(([m, i]) => mangaCard(m, i)).join(''), 'books');
        if (!h.replace(/<[^>]+>/g, '').trim()) {
          return empty({ ic: 'tv', t: 'Nothing here yet', s: 'When something is added to PiMedia, it shows up here. Start with a movie or show you want.', b: btn('Find something to watch', { go: 'find' }) });
        }
        return h;
      });
    },
  };
  R.bell = {
    tab: 'any', large: 'Notifications', title: 'Notifications',
    acts: () => [{ txt: 'Activity', act: 'classic:activity' }],
    body() {
      return gate(['notes'], 'list', 'notifications', () => {
        const list = items(val('notes'));
        if (!list.length) return empty({ ic: 'bell', t: 'No notifications', s: 'You get one when a download finishes, a new chapter is out, or something needs you.' });
        return group(list.slice(0, 40).map(n => row({ tile: [n.severity === 'bad' || n.severity === 'warn' ? 'warn' : 'bell', n.severity === 'bad' ? '#ff383c' : n.severity === 'warn' ? '#ff8d28' : '#0088ff'], t: n.title || 'Update', s: [n.message, ago(n.ts || n.created_at)].filter(Boolean).join(' · ') })));
      });
    },
  };

  /* ---------- Watch ---------- */
  R.watch = {
    tab: 'watch', root: true, title: 'Watch',
    large: () => (S.homeV === 'billboard' && ios() && (val('watchHome') || {}).billboard ? '' : 'Watch'),
    hero: () => S.homeV === 'billboard' && ios() && !!(val('watchHome') || {}).billboard,
    body() {
      return gate(['watchHome'], 'feed', 'Watch', () => {
        const w = val('watchHome') || {};
        if (w.configured === false) return empty({ ic: 'tv', t: 'Jellyfin is not set up', s: 'Ask the admin to connect Jellyfin in Settings.' });
        const rows = w.rows || [];
        if (!rows.length) return empty({ ic: 'tv', t: 'No movies or shows yet', s: 'Find something and PiMedia will download it to your server and add it here.', b: btn('Find new', { go: 'find' }) });
        let h = '';
        if (S.homeV === 'billboard' && w.billboard) {
          const top = ((rows.find(x => x.key === 'top') || {}).items || []).filter(x => x.backdrop && x.id !== w.billboard.id);
          h += ios() ? billboard(w.billboard) : `<div class="cpad">${carousel([w.billboard, ...top])}</div>`;
        }
        h += chips([{ l: 'Movies', go: 'watchlib', p: { kind: 'movie' } }, { l: 'TV shows', go: 'watchlib', p: { kind: 'series' } }, { l: 'Find new', go: 'find' }], { cls: 'pad' });
        rows.forEach(r => {
          const list = r.items || [];
          if (!list.length) return;
          if (r.kind === 'wide') h += H(r.title) + rail(list.map(contCard).join(''), 'wide');
          else h += H(r.title, r.key === 'movies' ? { go: 'watchlib', p: { kind: 'movie' } } : r.key === 'shows' ? { go: 'watchlib', p: { kind: 'series' } } : {}) + rail(list.map(x => poster(x)).join(''), 'posters');
        });
        h += group([row({ tile: ['plus', 'var(--tint)'], t: 'Get something new', s: 'Search for any movie or show', chev: 1, go: 'find' })]);
        return h;
      });
    },
  };
  const LIB_SORTS = [['added', 'Recently added'], ['name', 'Name'], ['year', 'Year'], ['rating', 'Rating']];
  R.watchlib = {
    tab: 'watch', title: p => (p.kind === 'series' ? 'TV shows' : 'Movies'), large: p => (p.kind === 'series' ? 'TV shows' : 'Movies'),
    acts: () => [{ ic: 'sort', sheet: 'sort', l: 'Sort' }],
    body(p) {
      const kind = ui('lib', p.kind || 'movie');
      const sort = ui('libsort', 'added');
      const key = `wlib:${kind}:${sort}`;
      need(key, () => API.watchLibrary({ type: kind, sort, limit: 120 }));
      const top = `<div class="pad">${seg('lib', [['movie', 'Movies'], ['series', 'TV shows']], kind)}</div>`;
      return top + gate([key], 'grid', 'your library', () => {
        const v = val(key) || {};
        const list = v.items || [];
        if (!list.length) return empty({ ic: 'film', t: kind === 'series' ? 'No TV shows yet' : 'No movies yet', s: 'Things you add show up here.', b: btn('Find new', { k: softK(), go: 'find' }) });
        const label = (LIB_SORTS.find(s => s[0] === sort) || LIB_SORTS[0])[1];
        return `<div class="count">${esc(v.total || list.length)} ${kind === 'series' ? 'shows' : 'movies'} · ${esc(label)}</div><div class="grid3">${list.map(x => poster(x)).join('')}</div>`;
      });
    },
  };
  function titleHero(t) {
    const meta = [watchKind(t), (t.genres || []).slice(0, 2).join(', '), t.year].filter(Boolean).join(' · ');
    return `<div class="dh">${img(t.backdrop || t.poster, 'dhi', '')}<div class="dhg"></div><div class="dhc">${t.logo ? img(t.logo, 'dhl', t.title) : `<h1 class="dht">${esc(t.series_title || t.title)}</h1>`}<div class="dhm">${esc(meta)}</div></div></div>`;
  }
  R.title = {
    tab: 'watch', hero: true, kind: 'detail',
    title: p => { const v = val('witem:' + p.id + ':' + ui('season_' + p.id, '')); return (v && v.item && (v.item.series_title || v.item.title)) || ''; },
    acts: p => [{ ic: 'more', sheet: 'titlemore', p: { id: p.id }, l: 'More' }],
    body(p) {
      const season = ui('season_' + p.id, '');
      const key = 'witem:' + p.id + ':' + season;
      need(key, () => API.watchItem(p.id, season));
      return gate([key], 'detail', 'this title', () => {
        const v = val(key) || {};
        const t = v.item || {};
        const series = t.type === 'series';
        const target = series ? v.next_up || (v.episodes || [])[0] : t;
        const resume = target && target.progress_pct && !target.played;
        const label = series && target ? `${resume ? 'Resume' : 'Play'} ${target.code ? target.code.replace(' ', ', ') : ''}`.trim() : (resume ? 'Resume' : 'Play');
        let h = titleHero(t) + '<div class="dbody">';
        h += target ? btn(label, { full: 1, ic: 'play', act: 'playv', p: { id: target.id }, cls: 'big' }) : btn('No episodes yet', { full: 1, dis: 1, cls: 'big', k: softK() });
        if (resume && target.runtime_seconds) h += `<div class="dprog">${bar(target.progress_pct)}<span>${esc(fmtDur(target.runtime_seconds - target.position_seconds))} left</span></div>`;
        const ia = [
          [t.played ? 'ccheck' : 'check', t.played ? 'Watched' : 'Mark watched', 'played', { id: t.id, v: t.played ? 0 : 1 }],
          [t.favorite ? 'heart' : 'plus', t.favorite ? 'In My list' : 'My list', 'fav', { id: t.id, v: t.favorite ? 0 : 1 }],
          ['get', series ? 'Get seasons' : 'Other versions', 'gettitle', { id: p.id }],
          ['more', 'More', null, null],
        ];
        h += `<div class="iacts">${ia.map(([i, l, a, pp]) => `<button class="ia"${a ? act(a, pp) : sh('titlemore', { id: p.id })}><span>${ic(i)}</span>${esc(l)}</button>`).join('')}</div>`;
        if (t.tagline) h += `<p class="ov"><b>${esc(t.tagline)}</b></p>`;
        if (t.overview) h += `<p class="ov">${esc(t.overview)}</p>`;
        h += `<div class="meta">${t.rating ? pill(t.rating) : ''}${t.quality ? pill(t.quality) : ''}${t.has_subtitles ? pill('CC') : ''}${t.score ? `<span class="score">${ic('star')} ${esc(Number(t.score).toFixed(1))}</span>` : ''}${t.runtime_seconds && !series ? `<span>${esc(fmtDur(t.runtime_seconds))}</span>` : ''}${series && v.seasons ? `<span>${v.seasons.length} season${v.seasons.length === 1 ? '' : 's'}</span>` : ''}</div></div>`;
        if (series) {
          const seasons = v.seasons || [];
          const curS = seasons.find(s => s.id === v.season_id) || seasons[0];
          const picker = ios()
            ? `<button class="smenu"${sh('seasons', { id: p.id })}>${esc((curS && curS.title) || 'Season')} ${ic('updown')}</button>`
            : `<div class="tabs">${seasons.map(s => `<button class="${s.id === v.season_id ? 'on' : ''}"${act('season', { id: p.id, s: s.id })}>${esc(s.title || 'Season ' + s.number)}</button>`).join('')}</div>`;
          const eps = (v.episodes || []).map(e => {
            const pr = e.played ? 100 : pct(e.progress_pct);
            const meta = [e.runtime_seconds ? fmtDur(e.runtime_seconds) : '', e.played ? 'Watched' : ''].filter(Boolean).join(' · ');
            return `<div class="ep"${B + act('playv', { id: e.id })}><div class="epi">${img(e.thumb || e.backdrop || t.backdrop, '', e.title)}${pr ? bar(pr) : ''}</div><div class="ept"><div class="r1">${esc(e.episode != null ? e.episode + '. ' : '')}${esc(e.title)}</div><div class="r2">${esc(meta)}</div>${e.overview ? `<p>${esc(e.overview.slice(0, 160))}</p>` : ''}</div></div>`;
          }).join('');
          h += seasons.length ? `<div class="pad">${picker}</div><div class="eps">${eps || empty({ ic: 'tv', t: 'No episodes in this season yet' })}</div>` : '';
          h += group([row({ icon: 'get', t: 'Get missing seasons', s: 'Find releases for seasons you don\'t have yet', chev: 1, act: 'gettitle', p: { id: p.id } })]);
        }
        const sim = v.similar || [];
        if (sim.length) h += H('More like this') + rail(sim.map(x => poster(x)).join(''), 'posters');
        if (t.cast && t.cast.length) h += group(t.cast.slice(0, 6).map(c => row({ icon: 'person', t: c.name || '', s: c.role || '' })), { h: 'Cast' });
        return h;
      });
    },
  };

  /* ---------- Search ---------- */
  let searchTimer = 0;
  function runSearch(q) {
    S.q = q;
    clearTimeout(searchTimer);
    if (!q.trim()) { render(true); return; }
    searchTimer = setTimeout(() => {
      need('wsearch:' + q, () => API.watchLibrary({ type: 'all', q, limit: 12 }));
      need('naviSongs');
      need('books');
      need('audio');
      need('manga');
      render(true);
    }, 280);
  }
  const has = (s, q) => String(s || '').toLowerCase().includes(q);
  R.search = {
    tab: 'search', root: true, large: 'Search', title: 'Search', noMini: true,
    body() {
      const q = S.q.trim();
      if (!q) {
        const tiles = [['Movies', 'watchlib', { kind: 'movie' }, 'film'], ['TV shows', 'watchlib', { kind: 'series' }, 'tv'], ['Music', 'music', null, 'note'], ['Books', 'read', { seg: 'books' }, 'book'], ['Audiobooks', 'read', { seg: 'audio' }, 'lyrics'], ['Manga', 'read', { seg: 'manga' }, 'manga']];
        const recent = LS.get('recent', []);
        return (recent.length ? group(recent.slice(0, 5).map(r => row({ icon: 'clock', t: r, act: 'q:' + r })), { h: 'Recent' }) : '') +
          H('Browse') + `<div class="tiles">${tiles.map(([l, r, pp, i]) => `<div class="tl tli" style="${fallbackArt(l)}"${B + go(r, pp)}>${ic(i)}<b>${esc(l)}</b></div>`).join('')}</div>`;
      }
      const lq = q.toLowerCase();
      const small = (l, o) => btn(l, Object.assign({ sm: 1, k: softK() }, o));
      let h = '';
      const wkey = 'wsearch:' + q;
      const w = D[wkey];
      const watch = (w && w.status === 'ok' && w.v && w.v.items) || [];
      const songs = items(val('naviSongs')).filter(s => has(s.title, lq) || has(s.artist, lq) || has(s.album, lq)).slice(0, 6);
      const books = items(val('books')).map((b, i) => [b, i]).filter(([b]) => has(b.title, lq) || has(b.author, lq)).slice(0, 4);
      const audio = items(val('audio')).map((b, i) => [b, i]).filter(([b]) => has(audioTitle(b), lq) || has(audioAuthor(b), lq)).slice(0, 4);
      const manga = items(val('manga')).map((m, i) => [m, i]).filter(([m]) => has(m.title, lq)).slice(0, 4);
      const lib = [
        ...watch.map(it => row({ img: it.poster, imgc: 'po', t: it.series_title || it.title, s: [watchKind(it), it.year].filter(Boolean).join(' · '), go: 'title', p: { id: it.id }, right: small('Play', { act: 'playv', p: { id: it.id } }) })),
        ...books.map(([b, i]) => row({ img: bookCover(b), imgc: 'po', t: b.title, s: ['Book', b.author].filter(Boolean).join(' · '), act: 'openbook', p: { i } })),
        ...audio.map(([b, i]) => row({ img: bookCover(b), imgc: 'sq', t: audioTitle(b), s: ['Audiobook', audioAuthor(b)].filter(Boolean).join(' · '), go: 'abook', p: { i } })),
        ...manga.map(([m, i]) => row({ img: m.cover_url || m.coverUrl, imgc: 'po', t: m.title, s: 'Manga' + (m.current_chapter ? ` · Chapter ${m.current_chapter}` : ''), act: 'openmanga', p: { i } })),
      ];
      if (w && w.status === 'loading' && !lib.length) h += skel('list');
      else h += group(lib, { h: 'In your library' });
      if (songs.length) h += group(songs.map((s, i) => row({ img: naviCover(s), imgc: 'sq', t: s.title, s: [s.artist, s.album].filter(Boolean).join(' · '), act: 'playsearch', p: { i } })), { h: 'Songs' });
      h += group([
        row({ tile: ['film', '#ff8d28'], t: `Movies & TV: “${q}”`, s: 'Search downloads from PirateBay, 1337x and Nyaa', chev: 1, act: 'findtorrent', p: { q } }),
        row({ tile: ['note', '#ff2d55'], t: `Music: “${q}”`, s: 'Request songs or albums', chev: 1, act: 'findmusic', p: { q } }),
        row({ tile: ['book', '#34c759'], t: `Books: “${q}”`, s: 'Find ebooks to download or send to your e-reader', chev: 1, act: 'findbooks', p: { q } }),
        row({ tile: ['manga', '#6155f5'], t: `Manga: “${q}”`, s: 'Search manga sources', chev: 1, act: 'findmanga', p: { q } }),
      ], { h: 'Get something new' });
      return h;
    },
  };

  /* ---------- Music ---------- */
  function songsByAlbum() {
    const map = new Map();
    for (const s of items(val('naviSongs'))) {
      const k = s.albumId || s.album;
      if (!k) continue;
      if (!map.has(k)) map.set(k, { id: k, name: s.album, artist: s.artist, coverArt: s.coverArt, year: s.year, songs: [] });
      map.get(k).songs.push(s);
    }
    for (const a of map.values()) a.songs.sort((x, y) => (x.disc - y.disc) || (x.track - y.track));
    return map;
  }
  function songRow(s, i, listKey, o = {}) {
    return row({ img: naviCover(s), imgc: 'sq', t: s.title, s: o.s || [s.artist, s.album].filter(Boolean).join(' · '), act: 'playlist', p: { k: listKey, i },
      right: `<button class="ib sm"${sh('trackmore', { k: listKey, i })} aria-label="More">${ic(ios() ? 'more' : 'morev')}</button>` });
  }
  // Song lists rendered on screen, so a tap can play the list in order.
  const LISTS = {};
  function musicRequests() {
    const q = val('musicQueue') || {};
    const rows = [];
    if (q.processing) rows.push(row({ lead: noteTile(), t: q.processing.title || 'Song', s: [q.processing.artist, q.processing.stage || 'Downloading'].filter(Boolean).join(' · '), x: bar(q.processing.progress || 5, { wavy: 1 }), go: 'musicreqs' }));
    (q.queued || []).slice(0, 3).forEach(x => rows.push(row({ lead: noteTile(), t: x.title || 'Song', s: [x.artist, 'Waiting'].filter(Boolean).join(' · '), right: pill('Queued'), go: 'musicreqs' })));
    (q.history || []).slice(0, 3).forEach(x => {
      const ok = /IMPORTED|DONE|COMPLETE/i.test(x.status || '');
      rows.push(row({ lead: noteTile(), t: x.title || 'Song', s: [x.artist, ago(x.finished_at)].filter(Boolean).join(' · '), right: pill(ok ? 'Added' : 'Failed', ok ? 'ok' : 'bad'), go: 'musicreqs' }));
    });
    return rows;
  }
  R.music = {
    tab: 'music', root: true, large: 'Music', title: 'Music',
    body() {
      need('musicQueue', null, 15000);
      return gate(['naviAlbums'], 'feed', 'Music', () => {
        const lib = [['queue', 'Playlists', 'playlists'], ['grid', 'Albums', 'albums'], ['note', 'Songs', 'songs'], ['get', 'Downloaded', 'downloaded']];
        let h = ios()
          ? group(lib.map(([i, t, k]) => row({ icon: i, t, chev: 1, go: 'musiclib', p: { kind: k } })), { cls: 'tintic' })
          : chips(lib.map(([, t, k]) => ({ l: t, go: 'musiclib', p: { kind: k } })), { cls: 'pad' });
        const albums = items(val('naviAlbums'));
        if (albums.length) h += H('Recently added', { go: 'musiclib', p: { kind: 'albums' } }) + `<div class="grid2">${albums.slice(0, 8).map(albumCard).join('')}</div>`;
        else h += empty({ ic: 'note', t: 'No music yet', s: 'Ask for a song and PiMedia finds it, downloads it and adds it here.', b: btn('Request music', { act: 'musicreq' }) });
        const req = musicRequests();
        h += req.length ? H('Your requests', { go: 'musicreqs' }) + group(req) : '';
        h += group([row({ tile: ['plus', '#ff2d55'], t: 'Request music', s: 'Find a song or album and add it to your library', chev: 1, act: 'musicreq' }), row({ tile: ['sparkle', '#6155f5'], t: 'Discover', s: 'Recommendations made from what you play', chev: 1, act: 'classic:music_cinema' })]);
        return h;
      });
    },
  };
  R.musiclib = {
    tab: 'music', kind: 'list',
    large: p => ({ playlists: 'Playlists', albums: 'Albums', songs: 'Songs', downloaded: 'Downloaded' })[p.kind || 'albums'],
    title: p => ({ playlists: 'Playlists', albums: 'Albums', songs: 'Songs', downloaded: 'Downloaded' })[p.kind || 'albums'],
    body(p) {
      const k = p.kind || 'albums';
      if (k === 'downloaded') {
        const n = (app()?.offlineMediaCounts || {}).music || 0;
        return group([row({ tile: ['phone', '#34c759'], t: `Saved on this ${phoneName()}`, s: n ? `${n} song${n === 1 ? '' : 's'}` : 'Nothing saved yet', chev: 1, act: 'classic:offline' })], { f: 'Songs you save play without a connection.' });
      }
      if (k === 'playlists') {
        return gate(['naviPlaylists'], 'list', 'playlists', () => {
          const list = items(val('naviPlaylists'));
          const rows = list.map(pl => row({ lead: `<span class="mosaic">${mosaicArt(pl.coverUrls || [])}</span>`, t: pl.name, s: `${pl.songCount || 0} songs${pl.duration ? ' · ' + fmtDur(pl.duration) : ''}`, chev: 1, go: 'playlist', p: { id: pl.id, name: pl.name } }));
          rows.push(row({ lead: `<span class="ntile big">${ic('plus')}</span>`, t: 'New or imported playlist', s: 'From Spotify or a CSV file', chev: 1, act: 'classic:music_cinema' }));
          return group(rows, { cls: 'flushl' });
        });
      }
      return gate(['naviSongs'], k === 'albums' ? 'grid' : 'list', 'your music', () => {
        if (k === 'albums') {
          const albums = [...songsByAlbum().values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
          if (!albums.length) return empty({ ic: 'note', t: 'No albums yet', s: 'Music you add shows up here.' });
          return `<div class="count">${albums.length} albums</div><div class="grid2">${albums.map(albumCard).join('')}</div>`;
        }
        const songs = items(val('naviSongs')).slice().sort((a, b) => String(a.title).localeCompare(String(b.title)));
        LISTS.all = songs;
        if (!songs.length) return empty({ ic: 'note', t: 'No songs yet', s: 'Music you add shows up here.' });
        return `<div class="pad">${btn('Shuffle all', { k: softK(), ic: 'shuffle', full: 1, act: 'shuffle', p: { k: 'all' } })}</div>` +
          group(songs.slice(0, ui('songsMore', 0) ? songs.length : 200).map((s, i) => songRow(s, i, 'all')), { cls: 'flushl' }) +
          (songs.length > 200 && !ui('songsMore', 0) ? `<div class="pad">${btn(`Show all ${songs.length} songs`, { k: softK(), full: 1, act: 'ui:songsMore:1' })}</div>` : '');
      });
    },
  };
  R.album = {
    tab: 'music', kind: 'detail', title: p => p.name || 'Album',
    body(p) {
      return gate(['naviSongs'], 'detail', 'this album', () => {
        const a = songsByAlbum().get(p.id) || [...songsByAlbum().values()].find(x => x.name === p.name);
        if (!a) return empty({ ic: 'note', t: 'Album not found', s: 'It may still be importing. Try again in a minute.' });
        const key = 'album:' + a.id;
        LISTS[key] = a.songs;
        const cover = naviCover(a);
        const total = a.songs.reduce((n, s) => n + (Number(s.duration) || 0), 0);
        const list = a.songs.map((s, i) => `<div class="trk"${B + act('playlist', { k: key, i })}><span class="tn">${esc(s.track || i + 1)}</span><span class="tt">${esc(s.title)}</span><span class="td">${esc(s.duration ? `${Math.floor(s.duration / 60)}:${String(s.duration % 60).padStart(2, '0')}` : '')}</span><button class="ib sm"${sh('trackmore', { k: key, i })} aria-label="More">${ic(ios() ? 'more' : 'morev')}</button></div>`).join('');
        return `<div class="alh">${cover ? `<div class="alg" style="background-image:url('${esc(cover)}')"></div>` : ''}${img(cover, 'ali', a.name)}<h1>${esc(a.name)}</h1><div class="ala">${esc(a.artist || '')}</div><div class="alm">${esc([a.year, `${a.songs.length} songs`, fmtDur(total)].filter(Boolean).join(' · '))}</div>` +
          `<div class="albtn">${btn('Play', { k: ios() ? 'gray' : 'fill', ic: 'play', act: 'playlist', p: { k: key, i: 0 } })}${btn('Shuffle', { k: softK(), ic: 'shuffle', act: 'shuffle', p: { k: key } })}</div></div>` +
          `<div class="trks">${list}</div>` +
          `<div class="pad">${btn('Request the rest of this album', { k: softK(), full: 1, ic: 'get', act: 'findmusic', p: { q: [a.name, a.artist].filter(Boolean).join(' ') } })}</div>`;
      });
    },
  };
  R.playlist = {
    tab: 'music', kind: 'detail', title: p => p.name || 'Playlist',
    body(p) {
      const key = 'pl:' + p.id;
      need(key, () => API.naviPlaylist(p.id));
      return gate([key], 'detail', 'this playlist', () => {
        const v = val(key) || {};
        const pl = v.item || v;
        const tracks = pl.tracks || [];
        LISTS[key] = tracks;
        const covers = [...new Set(tracks.map(naviCover).filter(Boolean))];
        return `<div class="alh"><span class="mosaic hero">${mosaicArt(covers)}</span><h1>${esc(pl.name || p.name)}</h1><div class="alm">${esc(`${tracks.length} songs`)}</div>` +
          `<div class="albtn">${btn('Play', { k: ios() ? 'gray' : 'fill', ic: 'play', act: 'playlist', p: { k: key, i: 0 }, dis: !tracks.length })}${btn('Shuffle', { k: softK(), ic: 'shuffle', act: 'shuffle', p: { k: key }, dis: !tracks.length })}</div></div>` +
          (tracks.length ? group(tracks.map((s, i) => songRow(s, i, key)), { cls: 'flushl' }) : empty({ ic: 'note', t: 'This playlist is empty', s: 'Add songs to it from the Music page.' })) +
          group([row({ icon: 'edit', t: 'Edit playlist', chev: 1, act: 'classic:music_cinema' })]);
      });
    },
  };

  /* ---------- Read: books, audiobooks, manga ---------- */
  R.read = {
    tab: 'read', root: true, large: 'Read', title: 'Read',
    body(p) {
      const s = ui('rs', p.seg || 'books');
      let h = `<div class="pad">${seg('rs', [['books', 'Books'], ['manga', 'Manga'], ['audio', 'Audiobooks']], s)}</div>`;
      if (s === 'books') {
        h += gate(['books'], 'grid', 'your books', () => {
          const list = items(val('books'));
          let b = '';
          if (list.length) b += H('Recently added') + `<div class="grid3">${list.map((it, i) => bookCard(it, { i })).join('')}</div>`;
          else b += empty({ ic: 'book', t: 'Your shelf is empty', s: 'Search for a book, or add files to the Books folder on the server.', b: btn('Find books', { k: softK(), act: 'findbooks', p: { q: '' } }) });
          b += group([
            row({ tile: ['search', '#34c759'], t: 'Find books', s: 'Download ebooks or send them to your e-reader', chev: 1, act: 'findbooks', p: { q: '' } }),
            row({ tile: ['book', '#0088ff'], t: 'Library, lists and downloads', chev: 1, act: 'booksec', p: { s: 'library' } }),
            row({ tile: ['tablet', '#ff8d28'], t: 'Kindle & Kobo', s: 'Send books to your e-readers', chev: 1, go: 'ereaders' }),
          ]);
          return b;
        });
      } else if (s === 'audio') {
        h += gate(['audio'], 'grid', 'audiobooks', () => {
          const list = items(val('audio'));
          if (!list.length) return empty({ ic: 'lyrics', t: 'No audiobooks yet', s: 'Put audiobook files in the Audiobooks folder on the server, or find one to download.', b: btn('Find audiobooks', { k: softK(), act: 'booksec', p: { s: 'audio' } }) });
          let b = '';
          const started = list.map((it, i) => [it, i]).filter(([it]) => { const q = audioPct(it); return q > 0 && q < 100; });
          if (started.length) {
            const [it, i] = started[0];
            const q = audioPct(it);
            b += `<div class="pad"><div class="cont"${B + go('abook', { i })}>${sqart(bookCover(it), 'cci sqc', audioTitle(it))}<div class="cct"><span class="ce">Continue listening</span><b>${esc(audioTitle(it))}</b><span>${esc(audioAuthor(it))}</span>${bar(q)}<span>${q}% listened</span>${btn('Play', { sm: 1, ic: 'play', act: 'playaudio', p: { i } })}</div></div></div>`;
          }
          b += H('Your audiobooks', { go: 'audiolib' }) + rail(list.slice(0, 12).map((it, i) => audioCard(it, i)).join(''), 'sq');
          b += group([row({ tile: ['search', '#ff8d28'], t: 'Find audiobooks', s: 'Search AudioBookBay', chev: 1, act: 'booksec', p: { s: 'audio' } }), row({ tile: ['info', '#8e8e93'], t: 'From your server', s: 'Add files to the Audiobooks folder on the server and they show up here.' })]);
          return b;
        });
      } else {
        h += gate(['manga'], 'grid', 'manga', () => {
          const list = items(val('manga'));
          if (!list.length) return empty({ ic: 'manga', t: 'No manga yet', s: 'Follow a series and new chapters show up here.', b: btn('Find manga', { k: softK(), act: 'findmanga', p: { q: '' } }) });
          const fresh = list.map((m, i) => [m, i]).filter(([m]) => Number(m.unread_count) > 0);
          let b = group(fresh.slice(0, 5).map(([m, i]) => row({ img: m.cover_url || m.coverUrl, imgc: 'po', t: m.title, s: `Chapter ${m.latest_chapter || '?'}${m.updated_at ? ' · ' + ago(m.updated_at) : ''}`, right: pill(`${m.unread_count} new`, 'new'), act: 'openmanga', p: { i } })), { h: 'New chapters' });
          b += H('Reading') + `<div class="grid3">${list.map((m, i) => mangaCard(m, i)).join('')}</div>`;
          b += group([row({ icon: 'search', t: 'Find manga', chev: 1, act: 'findmanga', p: { q: '' } }), row({ icon: 'get', t: 'Saved chapters', chev: 1, act: 'classic:offline' })]);
          return b;
        });
      }
      return h;
    },
  };
  R.audiolib = {
    tab: 'read', large: 'Audiobooks', title: 'Audiobooks', kind: 'grid',
    body() {
      return gate(['audio'], 'grid', 'audiobooks', () => {
        const list = items(val('audio'));
        return `<div class="count">${list.length} audiobooks</div><div class="grid2">${list.map((it, i) => audioCard(it, i)).join('')}</div>`;
      });
    },
  };
  R.abook = {
    tab: 'read', kind: 'detail', title: p => { const it = items(val('audio'))[+p.i]; return it ? audioTitle(it) : 'Audiobook'; },
    body(p) {
      return gate(['audio'], 'detail', 'this audiobook', () => {
        const it = items(val('audio'))[+p.i];
        if (!it) return empty({ ic: 'lyrics', t: 'Audiobook not found' });
        const q = audioPct(it);
        const tracks = it.tracks || [];
        const cover = bookCover(it);
        let h = `<div class="bkh">${cover ? `<div class="alg" style="background-image:url('${esc(cover)}')"></div>` : ''}${sqart(cover, 'bki sq', audioTitle(it))}<h1>${esc(audioTitle(it))}</h1><div class="ala">${esc(audioAuthor(it))}</div>` +
          `<div class="alm">${esc([tracks.length > 1 ? `${tracks.length} parts` : '', it.size ? `${Math.round(it.size / 1048576)} MB` : ''].filter(Boolean).join(' · '))}</div>` +
          (q > 0 && q < 100 ? `<div class="bkp">${bar(q)}<span>${q}% listened</span></div>` : '') + '</div>';
        h += `<div class="dbody">${btn(q > 0 && q < 100 ? 'Resume' : 'Play', { full: 1, ic: 'play', act: 'playaudio', p: { i: p.i }, cls: 'big' })}` +
          `<div class="iacts">${[['get', 'Save offline', 'abookclassic'], ['speed', 'Speed', 'expandaudio'], ['moon', 'Sleep timer', 'expandaudio'], ['list', 'Parts', 'expandaudio']].map(([i, l, a]) => `<button class="ia"${act(a, { i: p.i })}><span>${ic(i)}</span>${esc(l)}</button>`).join('')}</div></div>`;
        if (tracks.length > 1) {
          h += `<div class="chh"><b>Parts</b><span class="chc">${tracks.length}</span></div>` +
            group(tracks.slice(0, ui('abAll', 0) ? tracks.length : 12).map((t, n) => row({ lead: `<span class="chn">${n + 1}</span>`, t: t.title || t.filename || `Part ${n + 1}`, act: 'playaudio', p: { i: p.i, t: n } })), { cls: 'chl' }) +
            (tracks.length > 12 && !ui('abAll', 0) ? `<div class="pad">${btn(`Show all ${tracks.length} parts`, { k: ios() ? 'gray' : 'outline', full: 1, act: 'ui:abAll:1' })}</div>` : '');
        }
        h += group([row({ icon: 'book', t: 'More options', s: 'Download for offline, find the ebook, details', chev: 1, act: 'abookclassic', p: { i: p.i } })]);
        return h;
      });
    },
  };

  /* ---------- Downloads ---------- */
  function torrentRow(t) {
    const st = String(t.ui_state || t.status || '');
    const p = pct(t.progress);
    const speed = t.download_rate ? `${(t.download_rate / 1048576).toFixed(1)} MB/s` : '';
    const eta = t.eta > 0 ? `about ${fmtDur(t.eta)} left` : '';
    const s = st === 'active' ? [`${p}%`, speed, eta].filter(Boolean).join(' · ') : st === 'review' ? 'Finished. Confirm where it goes' : st === 'failed' ? (t.error || 'Failed') : ago(t.updated_at);
    return row({ tile: [st === 'review' ? 'link' : st === 'failed' ? 'warn' : st === 'active' ? 'dl' : 'ccheck', st === 'review' ? '#6155f5' : st === 'failed' ? '#ff383c' : st === 'active' ? '#0088ff' : '#34c759'], t: t.title || 'Download', s, x: st === 'active' ? bar(p, { wavy: 1 }) : '', chev: 1, go: 'dlx', p: { id: t.id } });
  }
  R.dl = {
    tab: 'any', large: 'Downloads', title: 'Downloads',
    body() {
      need('musicQueue', null, 10000);
      const k = ui('dl', 'server');
      let h = `<div class="pad">${seg('dl', [['server', 'Server'], ['phone', 'This ' + phoneName()]], k)}</div>`;
      if (k === 'phone') {
        const c = app()?.offlineMediaCounts || {};
        const r = [['film', '#0088ff', 'Movies & TV', c.files], ['note', '#ff2d55', 'Music', c.music], ['book', '#34c759', 'Books', c.books], ['lyrics', '#ff8d28', 'Audiobooks', c.audiobooks], ['manga', '#6155f5', 'Manga', c.manga]];
        return h + group(r.map(([i, col, t, n]) => row({ tile: [i, col], t, v: n ? String(n) : '', chev: 1, act: 'classic:offline' })), { f: `Everything saved on this ${phoneName()} plays without a connection.` });
      }
      return h + gate(['torrents'], 'list', 'downloads', () => {
        const q = items(val('torrents'));
        const by = s => q.filter(t => String(t.ui_state || '') === s);
        const needs = [...by('review'), ...by('failed')];
        const active = by('active');
        const done = q.filter(t => !['review', 'failed', 'active'].includes(String(t.ui_state || ''))).slice(0, 8);
        let b = group(needs.map(torrentRow), { h: 'Needs you' });
        b += group(active.map(torrentRow), { h: 'Downloading' });
        b += group(musicRequests(), { h: 'Music requests' });
        b += group(done.map(torrentRow), { h: 'Finished' });
        if (!needs.length && !active.length && !done.length) b += empty({ ic: 'dl', t: 'Nothing downloading', s: 'Things you get show up here until they are ready.' });
        b += group([row({ icon: 'list', t: 'Full download queue', s: 'Review, retry, history and recovery', chev: 1, act: 'classic:queue' })]);
        return b;
      });
    },
  };

  /* ---------- Account ---------- */
  R.account = {
    tab: 'any', large: 'Account', title: 'Account',
    body() {
      const u = app()?.user || {};
      const name = u.display_name || u.username || 'You';
      let h = `<div class="prof">${avatar('lg')}<div><b>${esc(name)}</b><span>${admin() ? 'Admin' : 'Member'} · ${esc(location.host)}</span></div></div>`;
      h += group([
        row({ tile: ['half', '#0088ff'], t: 'Appearance', chev: 1, go: 'appearance' }),
        row({ tile: ['tablet', '#ff8d28'], t: 'Kindle & Kobo', chev: 1, go: 'ereaders' }),
        row({ tile: ['phone', '#34c759'], t: `Saved on this ${phoneName()}`, chev: 1, act: 'classic:offline' }),
        row({ tile: ['note', '#ff2d55'], t: 'Navidrome account', chev: 1, act: 'settings:navidrome' }),
        row({ tile: ['apps', '#6155f5'], t: 'Apps', chev: 1, act: 'settings:apps' }),
        row({ tile: ['help', '#8e8e93'], t: 'Help', chev: 1, act: 'settings:help' }),
      ]);
      h += group([
        row({ tile: ['folder', '#0088ff'], t: admin() ? 'Files' : 'My files', chev: 1, act: 'classic:files' }),
        row({ tile: ['dl', '#34c759'], t: 'Downloads', chev: 1, go: 'dl' }),
        row({ tile: ['bell', '#ff8d28'], t: 'Activity', s: 'Requests, alerts and recommendations', chev: 1, act: 'classic:activity' }),
      ]);
      if (admin()) {
        h += group([
          row({ tile: ['server', '#34c759'], t: 'Server health', chev: 1, go: 'health' }),
          row({ tile: ['disk', '#ff8d28'], t: 'Storage', chev: 1, go: 'storage' }),
          row({ tile: ['people', '#6155f5'], t: 'Users and settings', chev: 1, act: 'classic:settings' }),
        ], { h: 'Server' });
      } else {
        h += group([row({ tile: ['sliders', '#8e8e93'], t: 'All settings', chev: 1, act: 'classic:settings' })]);
      }
      h += group([row({ t: 'Sign out', danger: 1, cls: 'center', sheet: 'signout' })], { f: `PiMedia v${window.PIMEDIA_ASSET_VERSION || ''}` });
      return h;
    },
  };
  R.appearance = {
    tab: 'any', large: 'Appearance', title: 'Appearance',
    body() {
      let h = group([`<div class="row">${seg('theme', [['light', 'Light'], ['dark', 'Dark']], theme()).replace(/data-act="ui:theme:(\w+)"/g, 'data-act="theme:$1"')}</div>`], { h: 'Theme' });
      h += group([
        row({ t: 'Liquid Glass', s: 'iPhone style', right: ios() ? ic('check', 'tick') : '', act: 'plat:ios' }),
        row({ t: 'Material You', s: 'Android style', right: !ios() ? ic('check', 'tick') : '', act: 'plat:android' }),
      ], { h: 'Style', f: 'Picked automatically from your phone. Change it if you prefer the other look.' });
      if (ios()) h += group([row({ t: 'Clear', s: 'More see-through. Looks best over artwork.', right: S.glass === 'clear' ? ic('check', 'tick') : '', act: 'glass:clear' }), row({ t: 'Tinted', s: 'More solid. Easier to read.', right: S.glass === 'tinted' ? ic('check', 'tick') : '', act: 'glass:tinted' })], { h: 'Liquid Glass' });
      h += group([row({ t: 'Big artwork at the top', s: 'On Home and Watch', toggle: S.homeV === 'billboard', act: 'homev' })]);
      h += group([row({ t: 'Use the classic phone layout', s: 'Switch back to the previous design. Add ?pm3=1 to the address to return.', act: 'optout' })]);
      return h;
    },
  };


  /* =====================================================================
     PHASE 2: pages that used to open the old design
     ===================================================================== */
  // A text field with its own search button. Enter or the button runs `run`.
  function field(k, ph, run, p) {
    return `<div class="pad"><div class="field ffield">${ic('search')}<input class="sinput" data-k="${k}" data-enter="${run}"${p ? ` data-p="${esc(enc(p))}"` : ''} type="search" enterkeyhint="search" autocomplete="off" placeholder="${esc(ph)}" value="${esc(ui(k, ''))}">` +
      `${ui(k, '') ? `<button class="sx"${act('clr:' + k)} aria-label="Clear">${ic('x')}</button>` : ''}</div></div>`;
  }
  const fmtBytes = n => { n = Number(n) || 0; if (!n) return ''; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return `${n >= 10 || i < 2 ? Math.round(n) : n.toFixed(1)} ${u[i]}`; };
  const q4 = t => (/2160p|\b4k\b|uhd/i.test(t) ? '4K' : /1080p/i.test(t) ? '1080p' : /720p/i.test(t) ? '720p' : /480p|dvdrip|xvid/i.test(t) ? 'SD' : '');
  const qBadge = q => `<span class="qb${q === '4K' ? ' q4' : ''}">${esc(q === '1080p' || q === '720p' ? 'HD' : q || '?')}</span>`;
  const SRC = { piratebay: 'PirateBay', '1337x': '1337x', nyaa: 'Nyaa', oceanofpdf: 'OceanofPDF', youtube: 'YouTube', soulseek_slskd: 'Soulseek' };
  const srcName = s => SRC[s] || s || '';
  const kindCat = k => (k === 'movie' ? 'movies' : k === 'anime' ? 'anime' : 'tv');
  // Best first: plenty of people sharing, 1080p over 4K over 720p, sane size.
  function rankReleases(list) {
    const pref = { '1080p': 3, '4K': 2, '720p': 1.5, SD: 0.5, '': 1 };
    return list.filter(r => r && r.magnet).map(r => ({ ...r, _q: q4(r.title || '') }))
      .sort((a, b) => (pref[b._q] * Math.log2(2 + (b.seeders || 0))) - (pref[a._q] * Math.log2(2 + (a.seeders || 0))));
  }
  function releaseRows(list, meta, limit) {
    LISTS.rel = list;
    return list.slice(0, limit || 30).map((r, i) => row({
      lead: qBadge(r._q), raw: true,
      t: `${esc(r._q || 'Unknown quality')}${i === 0 ? ' ' + pill('Best match', 'ok') : ''}`,
      s: [fmtBytes(r.size_bytes), `${r.seeders || 0} sharing`, srcName(r.source)].filter(Boolean).join(' · '),
      x: `<div class="r3 mono">${esc(r.title)}</div>`,
      right: btn('Get', { sm: 1, k: softK(), sheet: 'getrel', p: Object.assign({ i }, meta) }),
    }));
  }
  R.find = {
    tab: 'watch', large: 'Find new', title: 'Find new',
    body(p) {
      if (p.q && S.ui.fq === undefined) S.ui.fq = p.q;
      const q = (S.ui.fqRun || '').trim();
      let h = field('fq', 'Movies and shows to get', 'findq');
      if (!q) {
        return h + gate(['recs'], 'feed', 'suggestions', () => {
          const secs = (val('recs') || {}).sections || [];
          if (!secs.length) return empty({ ic: 'film', t: 'Search for anything', s: 'Type a movie or show above. Suggestions show here once TMDB is set up.' });
          return secs.map(sec => H(sec.title) + rail((sec.items || []).map(it => tmdbPoster(it)).join(''), 'posters')).join('');
        });
      }
      const tk = 'tmdbq:' + q, rk = 'relq:' + q;
      need(tk, () => API.torrentRecommendationSeeds(q, 12));
      const titles = D[tk] && D[tk].status === 'ok' ? items(D[tk].v) : [];
      if (titles.length) h += H('Titles') + rail(titles.map(it => tmdbPoster(it)).join(''), 'posters');
      else if (D[tk] && D[tk].status === 'loading') h += skel('grid');
      const rel = D[rk];
      h += H('Releases for “' + q + '”');
      if (!rel) h += `<div class="pad">${btn('Search releases', { full: 1, k: softK(), ic: 'search', act: 'relq' })}</div>`;
      else if (rel.status === 'loading') h += skel('list');
      else if (rel.status === 'error') h += errState('releases');
      else {
        const list = rankReleases(items(rel.v));
        h += list.length ? group(releaseRows(list, { mt: q, mk: 'movie', cat: 'all' })) : empty({ ic: 'search', t: 'No releases found', s: 'Try fewer words, or add the year.' });
      }
      return h;
    },
  };
  function tmdbPoster(it) {
    const kind = it.type || (it.category === 'movies' ? 'movie' : 'tv');
    return `<div class="pc"${B + go('get', { tmdb: it.tmdbId || it.tmdb_id || '', kind, t: it.title || '', y: it.year || '', img: it.posterUrl || '', ov: (it.overview || '').slice(0, 240) })}><div class="pw">${img(it.posterUrl, 'po', it.title)}</div><div class="pt">${esc(it.title)}</div><div class="ps">${esc([kind === 'movie' ? 'Movie' : kind === 'anime' ? 'Anime' : 'TV show', it.year].filter(Boolean).join(' · '))}</div></div>`;
  }
  R.get = {
    tab: 'watch', hero: true, kind: 'detail', title: p => p.t || 'Get',
    body(p) {
      const kind = p.kind || 'movie';
      const series = kind !== 'movie';
      const dk = 'tmdbd:' + kind + ':' + p.tmdb;
      if (p.tmdb) need(dk, () => API.torrentMediaDetails(kind === 'anime' ? 'tv' : kind, p.tmdb));
      const d = val(dk) || {};
      const seasons = (d.seasons || []).filter(x => x.number > 0);
      const season = +ui('gs_' + p.tmdb, 0) || (seasons.length ? seasons[seasons.length - 1].number : 1);
      const lib = (d.libraryEpisodes || {})[String(season)] || [];
      const query = series ? `${p.t} S${String(season).padStart(2, '0')}` : [p.t, p.y].filter(Boolean).join(' ');
      const rk = 'rel:' + kind + ':' + query;
      need(rk, () => API.torrentSearch(query, 'all', kindCat(kind), 1), 300000);
      const meta = [kind === 'movie' ? 'Movie' : kind === 'anime' ? 'Anime' : 'TV show', (d.genres || []).slice(0, 2).join(', '), p.y].filter(Boolean).join(' · ');
      let h = `<div class="dh">${img(p.img, 'dhi', '')}<div class="dhg"></div><div class="dhc"><h1 class="dht">${esc(p.t)}</h1><div class="dhm">${esc(meta)}</div></div></div><div class="dbody">`;
      h += pill('Not in your library', 'warnp');
      if (p.ov) h += `<p class="ov">${esc(p.ov)}</p>`;
      h += `<div class="meta">${d.rating ? `<span class="score">${ic('star')} ${esc(d.rating)}</span>` : ''}${series && d.seasonCount ? `<span>${d.seasonCount} season${d.seasonCount === 1 ? '' : 's'}</span>` : ''}${!series && d.runtime ? `<span>${esc(fmtDur(d.runtime * 60))}</span>` : ''}</div></div>`;
      if (series && seasons.length) {
        h += `<div class="pad"><div class="tabs">${seasons.map(x => `<button class="${x.number === season ? 'on' : ''}"${act('ui:gs_' + p.tmdb + ':' + x.number)}>Season ${x.number}</button>`).join('')}</div></div>`;
        const s0 = seasons.find(x => x.number === season) || {};
        const have = lib.length, total = s0.airedEpisodeCount || s0.episodeCount || 0;
        if (total) h += `<div class="count">${have ? `You have ${have} of ${total} episodes` : `${total} episodes`}${s0.airDate ? ' · ' + esc(String(s0.airDate).slice(0, 4)) : ''}</div>`;
      }
      const rel = D[rk];
      if (!rel || rel.status === 'loading') h += H('Releases') + skel('list');
      else if (rel.status === 'error') h += H('Releases') + errState('releases');
      else {
        const list = rankReleases(items(rel.v));
        h += H(series ? `Releases for season ${season}` : 'Releases');
        h += list.length ? group(releaseRows(list, { mt: p.t, my: p.y || '', mk: kind, cat: kindCat(kind), se: series ? season : '' }), { f: 'PiMedia downloads on the server and adds it to Watch when it is done.' })
          : empty({ ic: 'search', t: 'No releases found', s: 'Nobody is sharing this right now. Try again later, or search by name.', b: btn('Search by name', { k: softK(), go: 'find', p: { q: p.t } }) });
      }
      return h;
    },
  };
  SH.getrel = p => {
    const r = (LISTS.rel || [])[+p.i] || {};
    const what = p.se ? `${p.mt} · Season ${p.se}` : p.mt;
    return {
      title: 'Get this release?', size: 'alert',
      body: `<p class="altx"><b>${esc(what)}</b><br>${esc([r._q, fmtBytes(r.size_bytes), `${r.seeders || 0} sharing`, srcName(r.source)].filter(Boolean).join(' · '))}</p>` +
        `<div class="pad stack">${btn('Get', { full: 1, ic: 'get', act: 'getrel', p })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
    };
  };
  async function getRelease(p) {
    const r = (LISTS.rel || [])[+p.i];
    if (!r) return;
    closeSheet();
    const season = p.se ? +p.se : null;
    const title = season ? `${p.mt} S${String(season).padStart(2, '0')}` : (p.my ? `${p.mt} (${p.my})` : p.mt);
    try {
      await API.torrentDownload(r.magnet, title, p.cat && p.cat !== 'all' ? p.cat : (r.category || 'movies'), {
        media_title: p.mt, media_year: p.my || '', media_type: p.mk === 'movie' ? 'movie' : p.mk, season, episode: null,
      });
      refresh('torrents', 'dash');
      toast('Downloading. Follow it in Downloads');
    } catch (e) { toast(e.message || "Couldn't start the download"); }
  }

  /* ---------- Music requests ---------- */
  R.musicfind = {
    tab: 'music', large: 'Request music', title: 'Request music',
    body(p) {
      if (p.q && S.ui.mq === undefined) { S.ui.mq = p.q; S.ui.mqRun = p.q; }
      const q = (S.ui.mqRun || '').trim();
      let h = field('mq', 'Song, artist or album', 'musicq');
      if (!q) {
        return h + group([row({ icon: 'info', t: 'How it works', s: 'Search for a song. Tap Request and PiMedia downloads it, tags it and adds it to Music, usually within a few minutes.' })]) +
          (musicRequests().length ? H('Your requests', { go: 'musicreqs' }) + group(musicRequests().slice(0, 4)) : '');
      }
      need('mprov', () => API.musicProviders(), 600000);
      const provs = items((val('mprov') || {}).providers || []).filter(x => x.enabled !== false && x.supportsSearch !== false);
      const list = provs.length ? provs : [{ id: 'youtube', displayName: 'YouTube' }];
      list.forEach(pr => need('mus:' + pr.id + ':' + q, () => API.musicSearch(q, 8, pr.id), 120000));
      let any = false;
      list.forEach(pr => {
        const e = D['mus:' + pr.id + ':' + q];
        const name = pr.displayName || srcName(pr.id);
        if (!e || e.status === 'loading') { h += H(name) + skel('list'); return; }
        if (e.status === 'error') { h += group([row({ icon: 'warn', t: `${name} didn't answer`, s: 'Try again in a moment.' })], { h: name }); return; }
        const rows = items(e.v).map(r => ({ ...r, provider: r.provider || pr.id }));
        if (!rows.length) return;
        any = true;
        const key = 'mus:' + pr.id;
        LISTS[key] = rows;
        h += group(rows.map((r, i) => row({
          lead: noteTile(), t: r.clean_title || r.title || 'Song',
          s: [r.uploader, r.duration ? `${Math.floor(r.duration / 60)}:${String(Math.round(r.duration % 60)).padStart(2, '0')}` : '', r.bitrate ? `${r.bitrate} kbps` : '', r.size ? fmtBytes(r.size) : ''].filter(Boolean).join(' · '),
          right: (r.provider === 'youtube' ? `<button class="ib sm"${act('mprev', { k: key, i })} aria-label="Preview">${ic('play')}</button>` : '') + btn('Request', { sm: 1, k: softK(), act: 'mreq', p: { k: key, i } }),
        })), { h: name });
      });
      const settled = list.every(pr => { const e = D['mus:' + pr.id + ':' + q]; return e && e.status !== 'loading'; });
      if (settled && !any) h += empty({ ic: 'note', t: `Nothing found for “${q}”`, s: 'Check the spelling, or try the artist and song name together.' });
      return h;
    },
  };
  R.musicreqs = {
    tab: 'music', large: 'Your requests', title: 'Your requests',
    body() {
      need('musicQueue', null, 8000);
      return gate(['musicQueue'], 'list', 'requests', () => {
        const q = val('musicQueue') || {};
        const proc = q.processing ? [q.processing] : [];
        const queued = q.queued || [], hist = q.history || [];
        let h = group(proc.map(x => row({ lead: noteTile(), t: x.title || 'Song', s: [x.artist, x.stage || 'Downloading'].filter(Boolean).join(' · '), x: bar(x.progress || 5, { wavy: 1 }) })), { h: 'Now' });
        h += group(queued.map(x => row({ lead: noteTile(), t: x.title || 'Song', s: [x.artist, 'Waiting'].filter(Boolean).join(' · '), right: btn('Cancel', { sm: 1, k: softK(), act: 'mcancel', p: { id: x.request_id || x.id } }) })), { h: 'Waiting' });
        h += group(hist.slice(0, 30).map(x => {
          const ok = /IMPORTED|DONE|COMPLETE/i.test(x.status || '');
          return row({ lead: noteTile(), t: x.title || 'Song', s: [x.artist, ok ? 'Added' : (x.error || 'Failed'), ago(x.finished_at)].filter(Boolean).join(' · '),
            right: ok ? pill('Added', 'ok') : btn('Retry', { sm: 1, k: softK(), act: 'mretry', p: { id: x.request_id || x.id } }) });
        }), { h: 'Earlier' });
        if (!proc.length && !queued.length && !hist.length) h = empty({ ic: 'note', t: 'No requests yet', s: 'Songs you ask for show up here while they download.', b: btn('Request music', { go: 'musicfind' }) });
        return h + group([row({ tile: ['plus', '#ff2d55'], t: 'Request music', chev: 1, go: 'musicfind' })]);
      });
    },
  };

  /* ---------- Books ---------- */
  R.bookfind = {
    tab: 'read', large: 'Find books', title: 'Find books',
    body(p) {
      if (p.q && S.ui.bq === undefined) { S.ui.bq = p.q; S.ui.bqRun = p.q; }
      const q = (S.ui.bqRun || '').trim();
      let h = field('bq', 'Title or author', 'bookq');
      if (!q) return h + group([row({ icon: 'info', t: 'Find an ebook', s: 'Search by title or author. Get saves it to your library on the server; then read it here or send it to your Kindle or Kobo.' })]);
      const k = 'bsearch:' + q;
      need(k, () => API.booksSearch(q, 'oceanofpdf', 20), 300000);
      return h + gate([k], 'list', 'book search', () => {
        const list = items(val(k));
        LISTS.bsearch = list;
        if (!list.length) return empty({ ic: 'book', t: `No ebooks for “${q}”`, s: 'Try the title only, or check the spelling.', b: btn('Search torrents instead', { k: softK(), go: 'find', p: { q: q + ' epub' } }) });
        return group(list.map((b, i) => row({ img: b.coverUrl || b.cover_url || b.cover || '', imgc: 'po', t: b.title || 'Book', s: [b.author, b.year, (b.extension || b.format || '').toUpperCase()].filter(Boolean).join(' · '),
          right: btn(ui('bgot_' + i) ? 'Saved' : 'Get', { sm: 1, k: softK(), act: 'bookget', p: { i }, dis: !!ui('bgot_' + i) }) })));
      });
    },
  };
  R.book = {
    tab: 'read', kind: 'detail', title: p => { const it = items(val('books'))[+p.i]; return (it && it.title) || 'Book'; },
    body(p) {
      return gate(['books'], 'detail', 'this book', () => {
        const it = items(val('books'))[+p.i];
        if (!it) return empty({ ic: 'book', t: 'Book not found' });
        need('kindle', () => API.kindleLinkGet(), 300000);
        need('kobo', () => API.koboDevices(), 300000);
        const cover = bookCover(it);
        const kindles = ((val('kindle') || {}).kindle_emails || []).map(x => x.email || x).filter(Boolean);
        const kobos = items(val('kobo') || {}).concat(((val('kobo') || {}).devices) || []).filter(d => d && d.id);
        let h = `<div class="bkh">${cover ? `<div class="alg" style="background-image:url('${esc(cover)}')"></div>` : ''}${img(cover, 'bki', it.title)}<h1>${esc(it.title)}</h1><div class="ala">${esc(it.author || '')}</div>` +
          `<div class="alm">${esc([it.year, (it.format || it.ext || '').toUpperCase(), fmtBytes(it.size)].filter(Boolean).join(' · '))}</div></div>`;
        h += `<div class="dbody">${btn('Read', { full: 1, ic: 'book', act: 'readbook', p: { i: p.i }, cls: 'big' })}`;
        if (it.description) h += `<p class="ov">${esc(it.description)}</p>`;
        h += '</div>';
        const send = [
          ...kindles.map(e => row({ tile: ['tablet', '#ff8d28'], t: 'Send to Kindle', s: e, act: 'kindle', p: { i: p.i, e } })),
          ...kobos.map(d => row({ tile: ['tablet', '#6155f5'], t: `Send to ${d.label || 'Kobo'}`, s: d.kepubify ? 'Converted to KEPUB first' : 'EPUB', act: 'kobo', p: { i: p.i, d: d.id } })),
        ];
        h += send.length ? group(send, { h: 'Send to e-reader' }) : group([row({ tile: ['tablet', '#8e8e93'], t: 'Set up Kindle or Kobo', s: 'Add your Kindle address or pair a Kobo once', chev: 1, go: 'ereaders' })], { h: 'Send to e-reader' });
        h += group([row({ icon: 'more', t: 'More options', s: 'Download to this phone, lists, other editions', chev: 1, act: 'openbookclassic', p: { i: p.i } })]);
        return h;
      });
    },
  };

  /* ---------- Download details ---------- */
  function findTorrent(id) { return items(val('torrents')).find(t => String(t.id) === String(id)); }
  R.dlx = {
    tab: 'any', kind: 'list', title: p => { const t = findTorrent(p.id); return (t && t.title) || 'Download'; }, large: p => { const t = findTorrent(p.id); return (t && t.title) || 'Download'; },
    body(p) {
      need('torrents', null, 5000);
      return gate(['torrents'], 'list', 'this download', () => {
        const t = findTorrent(p.id);
        if (!t) return empty({ ic: 'dl', t: 'This download is gone', s: 'It may have finished and been moved, or been removed.', b: btn('All downloads', { k: softK(), go: 'dl' }) });
        const st = String(t.ui_state || t.status || '');
        const pr = pct(t.progress);
        let h = '';
        if (st === 'review') h += banner({ k: 'info', ic: 'link', t: 'Finished. Confirm where it goes', s: 'Check the title and which files to keep, then PiMedia files it into your library.', b: btn('Review', { sm: 1, act: 'classic:queue' }) });
        if (st === 'failed') h += banner({ k: 'warn', ic: 'warn', t: 'This download failed', s: t.error || t.message || 'Retrying usually fixes it. If not, find another release.' });
        if (st === 'active') h += `<div class="pad">${bar(pr, { wavy: 1 })}<div class="dlst"><b>${pr}%</b><span>${esc([t.size ? `${fmtBytes(t.size * pr / 100)} of ${fmtBytes(t.size)}` : '', t.eta > 0 ? `about ${fmtDur(t.eta)} left` : ''].filter(Boolean).join(' · '))}</span></div></div>`;
        h += group([
          row({ t: 'Status', v: st === 'active' ? (t.status === 'queued' ? 'Waiting' : 'Downloading') : st === 'review' ? 'Needs review' : st === 'failed' ? 'Failed' : 'Done' }),
          t.download_rate ? row({ t: 'Speed', v: `${(t.download_rate / 1048576).toFixed(1)} MB/s` }) : '',
          t.size ? row({ t: 'Size', v: fmtBytes(t.size) }) : '',
          t.category ? row({ t: 'Type', v: ({ movies: 'Movie', tv: 'TV', anime: 'Anime', music: 'Music', books: 'Book', ebooks: 'Book', audiobooks: 'Audiobook' })[t.category] || t.category }) : '',
          t.final_destination_path ? row({ t: 'Saved to', s: t.final_destination_path }) : '',
          t.updated_at ? row({ t: 'Updated', v: ago(t.updated_at) }) : '',
        ], { h: 'Details' });
        const actions = [];
        if (st === 'failed') actions.push(btn('Retry', { full: 1, ic: 'retry', act: 'tq', p: { id: t.id, op: 'retry' } }));
        if (st === 'active') actions.push(btn('Cancel download', { full: 1, k: softK(), act: 'tq', p: { id: t.id, op: 'cancel' } }));
        if (st === 'failed' || st === 'active') actions.push(btn('Find another release', { full: 1, k: softK(), go: 'find', p: { q: String(t.media_title || t.title || '').replace(/\s+S\d+.*$/i, '') } }));
        if (admin()) actions.push(btn('Check what went wrong', { full: 1, k: softK(), act: 'tq', p: { id: t.id, op: 'doctor' } }));
        if (actions.length) h += `<div class="pad stack">${actions.join('')}</div>`;
        const doc = D['doctor:' + t.id];
        if (doc && doc.status === 'ok') h += group((doc.v.checks || []).map(c => row({ icon: c.ok ? 'ccheck' : 'warn', t: c.name || 'Check', s: c.message || (c.ok ? 'OK' : 'Problem') })), { h: doc.v.summary || 'Checks' });
        h += group([row({ icon: 'trash', t: 'Remove from the list', danger: 1, sheet: 'tqdel', p: { id: t.id } })]);
        return h;
      });
    },
  };
  SH.tqdel = p => ({
    title: 'Remove this download?', size: 'alert',
    body: `<p class="altx">It disappears from Downloads. Anything already moved into your library stays there.</p><div class="pad stack">${btn('Remove', { full: 1, cls: 'danger', act: 'tq', p: { id: p.id, op: 'delete' } })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });
  async function torrentOp(p) {
    closeSheet();
    const fn = { retry: API.torrentRetry, cancel: API.torrentCancel, delete: API.torrentDelete, doctor: API.torrentDoctor }[p.op];
    if (!fn) return;
    try {
      const v = await fn(p.id);
      if (p.op === 'doctor') { D['doctor:' + p.id] = { status: 'ok', v: v || {}, t: Date.now() }; render(true); return; }
      refresh('torrents', 'dash');
      toast({ retry: 'Retrying', cancel: 'Cancelled', delete: 'Removed' }[p.op]);
      if (p.op === 'delete') back();
    } catch (e) { toast(e.message || 'That didn’t work. Try again.'); }
  }

  /* ---------- Kindle & Kobo ---------- */
  R.ereaders = {
    tab: 'any', large: 'Kindle & Kobo', title: 'Kindle & Kobo',
    body() {
      need('kindle', () => API.kindleLinkGet(), 30000);
      need('kobo', () => API.koboDevices(), 30000);
      return gate(['kindle', 'kobo'], 'list', 'e-readers', () => {
        const k = val('kindle') || {};
        const emails = (k.kindle_emails || []).map(x => x.email || x).filter(Boolean);
        let h = group([
          ...emails.map(e => row({ icon: 'tablet', t: e, right: `<button class="ib sm"${act('kdel', { e })} aria-label="Remove">${ic('trash')}</button>` })),
          `<div class="row"><input class="sinput rowin" data-k="kmail" data-enter="kadd" type="email" autocomplete="off" placeholder="name@kindle.com" value="${esc(ui('kmail', ''))}">${btn('Add', { sm: 1, k: softK(), act: 'kadd' })}</div>`,
        ], { h: 'Kindle', f: k.configured === false ? 'Sending to Kindle is not set up on this server yet. Ask the admin to add the email settings.' : 'Amazon only accepts books from senders you approve. Add the address below once at amazon.com → Manage Your Content and Devices → Preferences → Personal Document Settings.' });
        if (k.sender_email) h += group([row({ icon: 'link', t: 'Copy PiMedia’s sender address', s: k.sender_email, act: 'copy', p: { v: k.sender_email } })]);
        const kobos = items(val('kobo') || {}).concat(((val('kobo') || {}).devices) || []).filter(d => d && d.id);
        h += group([
          ...kobos.map(d => row({ icon: 'tablet', t: d.label || 'Kobo', s: [d.kepubify ? 'KEPUB' : 'EPUB', d.last_seen_at ? 'seen ' + ago(d.last_seen_at).toLowerCase() : ''].filter(Boolean).join(' · '),
            right: `<button class="ib sm"${act('kobotest', { id: d.id })} aria-label="Send a test">${ic('send')}</button><button class="ib sm"${act('kobodel', { id: d.id })} aria-label="Unpair">${ic('trash')}</button>` })),
          `<div class="row"><input class="sinput rowin" data-k="kcode" data-enter="kpair" autocomplete="off" autocapitalize="characters" placeholder="Code shown on your Kobo" value="${esc(ui('kcode', ''))}">${btn('Pair', { sm: 1, k: softK(), act: 'kpair' })}</div>`,
        ], { h: 'Kobo', f: `On your Kobo, open the web browser and go to ${location.origin}/kobo. Enter the code it shows here.` });
        return h;
      });
    },
  };


  /* ---------- Server (admin) ---------- */
  const SVC = { jellyfin: 'Jellyfin', navidrome: 'Navidrome', transmission: 'Transmission', audiobookshelf: 'Audiobookshelf', immich: 'Immich', workout: 'OctaRep', slskd: 'Soulseek', kavita: 'Kavita' };
  R.health = {
    tab: 'any', large: 'Server health', title: 'Server health',
    acts: () => [{ ic: 'retry', act: 'rehealth', l: 'Check again' }],
    body() {
      need('health', () => API.servicesHealth(), 30000);
      return gate(['health'], 'list', 'server health', () => {
        const v = val('health') || {};
        const svc = Object.entries(v.services || {});
        const bad = svc.filter(([, x]) => !x.ok);
        let h = bad.length ? banner({ k: 'warn', ic: 'warn', t: `${bad.length} service${bad.length === 1 ? ' needs' : 's need'} a look`, s: bad.map(([k]) => SVC[k] || k).join(', ') })
          : banner({ k: 'ok', ic: 'ccheck', t: 'Everything is running', s: v.checked_at ? 'Checked ' + ago(v.checked_at).toLowerCase() : '' });
        h += group(svc.map(([k, x]) => row({ tile: [x.ok ? 'ccheck' : 'warn', x.ok ? '#34c759' : '#ff383c'], t: SVC[k] || k, s: x.ok ? (x.latency_ms != null ? `${x.latency_ms} ms` : 'Online') : (x.message || 'Not responding') })), { h: 'Services' });
        h += group([row({ icon: 'sliders', t: 'More server settings', chev: 1, act: 'settings:health' })]);
        return h;
      });
    },
  };
  R.storage = {
    tab: 'any', large: 'Storage', title: 'Storage',
    body() {
      need('storage', () => API.servicesStorage(), 60000);
      need('storcat', () => API.storageCategories(), 300000);
      return gate(['storage'], 'list', 'storage', () => {
        const v = val('storage') || {};
        let h = '';
        Object.entries(v).forEach(([k, d]) => {
          if (!d || typeof d !== 'object' || !d.total_gb) return;
          const used = pct(d.used_pct);
          h += `<div class="stc"><div class="stt"><b>${esc(k === 'media' ? 'Media drive' : k === 'youtube' ? 'Second drive' : k)}</b><span>${esc(Math.round(d.free_gb))} GB free of ${esc(Math.round(d.total_gb))} GB</span></div><div class="stbar"><i class="s1" style="width:${used}%"></i></div></div>`;
        });
        const cats = items(val('storcat') || {});
        if (cats.length) h += group(cats.map(c => row({ t: c.name, s: c.count ? `${c.count.toLocaleString()} items` : '', v: fmtBytes(c.bytes) })), { h: 'What uses the space' });
        h += group([row({ icon: 'sliders', t: 'Cleanup and duplicates', chev: 1, act: 'settings:storage' })]);
        return h || empty({ ic: 'disk', t: 'No storage info' });
      });
    },
  };

  /* ---------- sheets ---------- */
  SH.sort = () => ({
    title: 'Sort by', body: group(LIB_SORTS.map(([v, l]) => row({ t: l, right: ui('libsort', 'added') === v ? ic('check', 'tick') : '', act: 'ui:libsort:' + v }))),
  });
  SH.seasons = p => {
    const season = ui('season_' + p.id, '');
    const v = val('witem:' + p.id + ':' + season) || {};
    return { title: 'Seasons', body: group((v.seasons || []).map(s => row({ t: s.title || 'Season ' + s.number, s: s.count ? `${s.count} episodes` : '', right: s.id === v.season_id ? ic('check', 'tick') : '', act: 'season', p: { id: p.id, s: s.id } }))) };
  };
  SH.titlemore = p => {
    const season = ui('season_' + p.id, '');
    const v = val('witem:' + p.id + ':' + season) || {};
    const t = v.item || {};
    return {
      title: t.series_title || t.title || 'More',
      body: group([
        row({ icon: t.played ? 'circle' : 'check', t: t.played ? 'Mark as unwatched' : 'Mark as watched', act: 'played', p: { id: t.id, v: t.played ? 0 : 1 } }),
        row({ icon: t.favorite ? 'heart' : 'plus', t: t.favorite ? 'Remove from My list' : 'Add to My list', act: 'fav', p: { id: t.id, v: t.favorite ? 0 : 1 } }),
        row({ icon: 'get', t: 'Find other versions to download', act: 'findtorrent', p: { q: t.series_title || t.title } }),
        row({ icon: 'phone', t: `Save on this ${phoneName()}`, s: 'Opens the full Watch page to pick episodes', go: 'find' }),
      ]),
    };
  };
  SH.trackmore = p => {
    const s = (LISTS[p.k] || [])[+p.i] || {};
    return {
      title: s.title || 'Song',
      body: group([
        row({ icon: 'play', t: 'Play', act: 'playlist', p }),
        row({ icon: 'next', t: 'Play next', act: 'enqueue', p: Object.assign({ pos: 'next' }, p) }),
        row({ icon: 'queue', t: 'Add to queue', act: 'enqueue', p: Object.assign({ pos: 'end' }, p) }),
        s.albumId ? row({ icon: 'grid', t: 'Go to album', go: 'album', p: { id: s.albumId, name: s.album || '' } }) : '',
        row({ icon: 'edit', t: 'Add to a playlist', act: 'classic:music_cinema' }),
      ]),
    };
  };
  SH.signout = () => ({
    title: 'Sign out?', size: 'alert',
    body: `<p class="altx">You'll need your Jellyfin password to sign back in. Things saved on this ${phoneName()} stay here.</p><div class="pad stack">${btn('Sign out', { full: 1, act: 'signout', cls: 'danger' })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });

  /* =====================================================================
     EVENTS
     ===================================================================== */
  function handleAct(a, p, el) {
    const [k, ...rest] = a.split(':');
    const v = rest.join(':');
    const a$ = app();
    switch (k) {
      case 'back': if (!back()) switchTab('home'); break;
      case 'close': back(); break;
      case 'retry': retryAll(); break;
      case 'clr': S.ui[v] = ''; S.ui[v + 'Run'] = ''; render(true); break;
      case 'findq': S.ui.fqRun = S.ui.fq || ''; render(true); break;
      case 'relq': { const q = (S.ui.fqRun || '').trim(); if (q) need('relq:' + q, () => API.torrentSearch(q, 'all', 'all', 1), 300000); render(true); break; }
      case 'getrel': getRelease(p); break;
      case 'musicq': S.ui.mqRun = S.ui.mq || ''; render(true); break;
      case 'mreq': {
        const r = (LISTS[p.k] || [])[+p.i];
        if (!r) break;
        const extra = r.provider === 'soulseek_slskd' ? { sourceRef: r.sourceRef, filename: r.filename || r.title || '' } : {};
        API.musicRequest(r.url || r.webpage_url || '', r.clean_title || r.title || '', r.provider || 'youtube', extra)
          .then(() => { refresh('musicQueue'); toast('Requested. It will appear in Music'); })
          .catch(e => toast(e.message || "Couldn't request that"));
        break;
      }
      case 'mprev': {
        const r = (LISTS[p.k] || [])[+p.i];
        if (r) store('previewPlayer')?.play({ key: 'pm3prev:' + r.url, id: r.url, url: r.url, title: r.clean_title || r.title, sub: r.uploader || 'Preview', provider: r.provider || 'youtube', duration: r.duration || 0 }, []);
        break;
      }
      case 'mcancel': API.musicCancel(p.id).then(() => { refresh('musicQueue'); render(true); toast('Cancelled'); }).catch(e => toast(e.message || "Couldn't cancel")); break;
      case 'mretry': API.musicRestore(p.id).then(() => { refresh('musicQueue'); render(true); toast('Trying again'); }).catch(e => toast(e.message || "Couldn't retry")); break;
      case 'bookq': S.ui.bqRun = S.ui.bq || ''; render(true); break;
      case 'bookget': {
        const b = (LISTS.bsearch || [])[+p.i];
        const vw = view('.booksCinemaPage');
        if (!b) break;
        S.ui['bgot_' + p.i] = 'busy';
        render(true);
        const run = vw && typeof vw.downloadBook === 'function' ? vw.downloadBook({ ...b, _src: b._src || b.source || 'oceanofpdf' }) : API.booksDownload(b);
        Promise.resolve(run).then(res => {
          if (res && res.busy) return;
          refresh('books');
          toast('Saved to your library');
        }).catch(e => { S.ui['bgot_' + p.i] = ''; render(true); toast(e.message || "Couldn't get that book"); });
        break;
      }
      case 'readbook': {
        const it = items(val('books'))[+p.i];
        if (it) classic('books', vw => { if (!vw) return false; (vw.openSelectedReader ? vw.openSelectedReader(it) : vw.openBookDetail(it, { resolve: true })); return true; });
        break;
      }
      case 'openbookclassic': { const it = items(val('books'))[+p.i]; if (it) classicOpen('books', it); break; }
      case 'kindle': {
        const it = items(val('books'))[+p.i];
        if (!it) break;
        toast('Sending to Kindle…');
        API.bookSendToKindle(it.rel ? { library_rel: it.rel } : { path: it.path }, it.title, p.e ? { kindle_email: p.e } : {})
          .then(() => toast('Sent. It shows up on your Kindle in a few minutes'))
          .catch(e => toast(e.message || "Couldn't send to Kindle"));
        break;
      }
      case 'kobo': {
        const it = items(val('books'))[+p.i];
        if (!it) break;
        toast('Sending to Kobo…');
        API.bookSendToKobo(it.path || it.rel, it.title, p.d ? { device_id: p.d } : {})
          .then(() => toast('Sent. Open the Kobo browser page to receive it'))
          .catch(e => toast(e.message || "Couldn't send to Kobo"));
        break;
      }
      case 'tq': torrentOp(p); break;
      case 'rehealth': refresh('health'); render(true); break;
      case 'kadd': {
        const e = String(S.ui.kmail || '').trim();
        if (!/^[^@\s]+@(free\.)?kindle\.(com|cn)$/i.test(e)) { toast('Enter your @kindle.com address'); break; }
        API.kindleLinkSet(e).then(() => { S.ui.kmail = ''; refresh('kindle'); render(true); toast('Kindle added'); }).catch(er => toast(er.message || "Couldn't add it"));
        break;
      }
      case 'kdel': API.kindleLinkDel(p.e).then(() => { refresh('kindle'); render(true); toast('Removed'); }).catch(er => toast(er.message || "Couldn't remove it")); break;
      case 'kpair': {
        const code = String(S.ui.kcode || '').trim().toUpperCase();
        if (!code) { toast('Enter the code shown on your Kobo'); break; }
        API.koboPair({ code, label: 'Kobo' }).then(() => { S.ui.kcode = ''; refresh('kobo'); render(true); toast('Kobo paired'); }).catch(er => toast(er.message || "Couldn't pair. Check the code"));
        break;
      }
      case 'kobotest': API.koboDeviceTest(p.id).then(() => toast('Test sent')).catch(er => toast(er.message || "Couldn't reach it")); break;
      case 'kobodel': API.koboDeviceRemove(p.id).then(() => { refresh('kobo'); render(true); toast('Unpaired'); }).catch(er => toast(er.message || "Couldn't unpair")); break;
      case 'copy': try { navigator.clipboard.writeText(p.v); toast('Copied'); } catch { toast(p.v); } break;

      case 'ui': { const [key, ...val2] = v.split(':'); S.ui[key] = val2.join(':'); closeSheet(); render(true); break; }
      case 'tab': switchTab(v); break;
      case 'q': S.q = v; if (v) { runSearch(v); } render(true); focusSearch(); break;
      case 'theme': a$?.setTheme?.(v); render(true); break;
      case 'plat': S.plat = v; LS.set('plat', v); render(true); break;
      case 'glass': S.glass = v; LS.set('glass', v); render(true); break;
      case 'homev': S.homeV = S.homeV === 'billboard' ? 'rows' : 'billboard'; LS.set('homeV', S.homeV); render(true); break;
      case 'optout': LS.set('off', true); S.classic = null; sync(); a$?.toast?.('Classic phone layout on. Add ?pm3=1 to the address to switch back.', 'info', 6000); break;
      case 'dismisshint': a$?.dismissInstallHint?.(); render(true); break;
      case 'signout': closeSheet(); a$?.logout?.(); break;
      case 'classic': classic(v); break;
      case 'settings': classic('settings', () => { a$?.openSettingsSection?.(v); return true; }); break;
      case 'playv': playVideo(p.id); break;
      case 'season': S.ui['season_' + p.id] = p.s; closeSheet(); render(true); break;
      case 'played':
      case 'fav': {
        const call = k === 'played' ? API.watchPlayed(p.id, !!+p.v) : API.watchFavorite(p.id, !!+p.v);
        closeSheet();
        call.then(() => {
          Object.keys(D).forEach(key => { if (key.startsWith('witem:') || key === 'watchHome') D[key].t = 0; });
          render(true);
          toast(k === 'played' ? (+p.v ? 'Marked as watched' : 'Marked as unwatched') : (+p.v ? 'Added to My list' : 'Removed from My list'));
        }).catch(() => toast("Couldn't save that. Try again."));
        break;
      }
      case 'findtorrent': S.ui.fq = S.ui.fqRun = p.q || ''; closeSheet(); navTo('find'); break;
      case 'gettitle': {
        const v = val('witem:' + p.id + ':' + ui('season_' + p.id, '')) || {};
        const t = v.item || {};
        closeSheet();
        if (t.tmdb_id) navTo('get', { tmdb: t.tmdb_id, kind: t.type === 'series' ? 'tv' : 'movie', t: t.series_title || t.title, y: t.year || '', img: t.backdrop || t.poster || '', ov: (t.overview || '').slice(0, 240) });
        else { S.ui.fq = S.ui.fqRun = t.series_title || t.title || ''; navTo('find'); }
        break;
      }
      case 'findmusic': S.ui.mq = S.ui.mqRun = p.q || ''; navTo('musicfind'); break;
      case 'musicreq': navTo('musicfind'); break;
      case 'findbooks': S.ui.bq = S.ui.bqRun = p.q || ''; navTo('bookfind'); break;
      case 'booksec': classic('books', vw => { if (!vw) return false; vw.setSection?.(p.s); return true; }); break;
      case 'findmanga':
        classic('manga_cinema', vw => {
          if (!vw) return false;
          if (p.q && 'query' in vw) { vw.query = p.q; vw.search?.(); }
          return true;
        });
        break;
      case 'openbook': navTo('book', { i: p.i }); break;
      case 'openmanga': { const it = items(val('manga'))[+p.i]; if (it) classicOpen('manga', it); break; }
      case 'opencont': {
        const it = ((val('dash') || {}).continue_items || []).filter(x => x.kind === 'manga' || x.kind === 'book')[+p.i];
        if (it) classicOpen(it.kind === 'manga' ? 'manga' : 'books', it);
        break;
      }
      case 'playaudio': {
        const it = items(val('audio'))[+p.i];
        const vw = view('.booksCinemaPage');
        if (!it || !vw || typeof vw.playAudiobook !== 'function') { toast("Couldn't start this audiobook"); break; }
        Promise.resolve(vw.playAudiobook(it, p.t != null ? +p.t : null)).then(() => render(true));
        break;
      }
      case 'abookclassic': {
        const it = items(val('audio'))[+p.i];
        classic('books', vw => { if (!vw) return false; vw.openAudiobookDetail?.(it, { detail: true }); return true; });
        break;
      }
      case 'expandaudio': store('previewPlayer')?.active ? store('previewPlayer').openExpanded() : handleAct('playaudio', p); break;
      case 'playlist': closeSheet(); playSongs(LISTS[p.k], +p.i || 0); break;
      case 'shuffle': playSongs(LISTS[p.k], 0, true); break;
      case 'playsearch': {
        const lq = S.q.trim().toLowerCase();
        LISTS.search = items(val('naviSongs')).filter(s => has(s.title, lq) || has(s.artist, lq) || has(s.album, lq)).slice(0, 6);
        playSongs(LISTS.search, +p.i || 0);
        break;
      }
      case 'enqueue': {
        const s = (LISTS[p.k] || [])[+p.i];
        closeSheet();
        const pp = store('previewPlayer');
        if (s && pp) {
          if (!pp.active) playSongs([s], 0);
          else if (pp.enqueue(trackTarget(s), p.pos)) toast(p.pos === 'next' ? 'Playing next' : 'Added to queue');
        }
        render(true);
        break;
      }
      case 'pp': store('previewPlayer')?.toggle?.(); setTimeout(() => render(true), 120); break;
      case 'nexttrack': store('previewPlayer')?.next?.(); setTimeout(() => render(true), 200); break;
      case 'expand': store('previewPlayer')?.openExpanded?.(); break;
      default: break;
    }
  }
  function onClick(e) {
    const el = e.composedPath().find(n => n.nodeType === 1 && n.dataset && (n.dataset.go || n.dataset.sheet || n.dataset.act));
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const p = dec(el.dataset.p);
    if (el.dataset.act) { handleAct(el.dataset.act, p, el); return; }
    if (el.dataset.sheet) { openSheet(el.dataset.sheet, p); return; }
    if (el.dataset.go) {
      const r = el.dataset.go;
      if (r === 'search') { switchTab('search'); return; }
      navTo(r, p);
    }
  }
  function onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches('[role="button"]')) { e.preventDefault(); e.target.click(); }
    if (e.key === 'Escape' && S.sheet) back();
    if (e.key === 'Enter' && e.target.dataset && e.target.dataset.enter) {
      e.preventDefault();
      S.ui[e.target.dataset.k] = e.target.value;
      e.target.blur();
      handleAct(e.target.dataset.enter, dec(e.target.dataset.p || ''), e.target);
      return;
    }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('[data-search]')) {
      const q = e.target.value.trim();
      if (q) { const rec = LS.get('recent', []).filter(x => x !== q); rec.unshift(q); LS.set('recent', rec.slice(0, 8)); }
      e.target.blur();
    }
  }
  function onInput(e) {
    if (e.target.dataset && e.target.dataset.k) { S.ui[e.target.dataset.k] = e.target.value; return; }
    if (e.target.matches && e.target.matches('[data-search]')) runSearch(e.target.value);
  }
  // iOS home-screen apps have no browser back gesture: swipe in from the
  // left edge to go back, like a native navigation stack.
  let swipe = null;
  function onTouchStart(e) {
    const t = e.touches[0];
    swipe = t && t.clientX < 24 && stack().length > 1 ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
  }
  function onTouchEnd(e) {
    if (!swipe) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipe.x, dy = Math.abs(t.clientY - swipe.y);
    if (dx > 68 && dy < 60 && Date.now() - swipe.at < 900) back();
    swipe = null;
  }

  /* =====================================================================
     ON / OFF
     ===================================================================== */
  const HOST_CSS = `
html.pm3-on, html.pm3-on body { overflow: hidden !important; overscroll-behavior: none; }
html.pm3-on .app-shell, html.pm3-on .mobileDock, html.pm3-on .gsInstallHint, html.pm3-on .miniPlayer { visibility: hidden !important; }
#pm3back { position: fixed; z-index: 400; right: 14px; bottom: calc(92px + env(safe-area-inset-bottom, 0px)); height: 44px; padding: 0 16px 0 12px; border-radius: 22px; border: 1px solid rgba(255,255,255,.22);
  display: none; align-items: center; gap: 6px; font: 600 15px/1 -apple-system, BlinkMacSystemFont, Roboto, system-ui, sans-serif; color: #fff; background: rgba(20,24,32,.62);
  -webkit-backdrop-filter: blur(18px) saturate(1.8); backdrop-filter: blur(18px) saturate(1.8); box-shadow: 0 8px 26px rgba(0,0,0,.35); cursor: pointer; -webkit-tap-highlight-color: transparent; }
#pm3back svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
html.pm3-classic #pm3back { display: inline-flex; }
html.pm3-classic body.has-mini-player #pm3back { bottom: calc(150px + env(safe-area-inset-bottom, 0px)); }
html[data-theme="light"] #pm3back { color: #111; background: rgba(255,255,255,.72); border-color: rgba(0,0,0,.08); box-shadow: 0 8px 26px rgba(0,0,0,.16); }
@media (min-width: 701px) { #pm3back { display: none !important; } }`;
  function ensureHost() {
    if (host) return;
    const st = document.createElement('style');
    st.id = 'pm3host';
    st.textContent = HOST_CSS;
    document.head.appendChild(st);
    host = document.createElement('div');
    host.id = 'pm3';
    host.hidden = true;
    document.body.appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });
    const v = window.PIMEDIA_ASSET_VERSION || '1';
    shadow.innerHTML = `<link rel="stylesheet" href="/css/pm3.css?v=${v}"><div id="phone"></div>`;
    shadow.addEventListener('click', onClick);
    shadow.addEventListener('keydown', onKey);
    shadow.addEventListener('input', onInput);
    shadow.addEventListener('touchstart', onTouchStart, { passive: true });
    shadow.addEventListener('touchend', onTouchEnd, { passive: true });
    back$ = document.createElement('button');
    back$.id = 'pm3back';
    back$.type = 'button';
    back$.setAttribute('aria-label', 'Back to PiMedia');
    back$.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>PiMedia</span>';
    back$.addEventListener('click', exitClassic);
    document.body.appendChild(back$);
    window.addEventListener('popstate', onPop);
  }
  function setOn(on, classicMode) {
    ensureHost();
    const root = document.documentElement;
    S.on = on;
    host.hidden = !on;
    root.classList.toggle('pm3-on', on);
    root.classList.toggle('pm3-classic', !on && !!classicMode && !!S.classic);
    if (on) render();
  }
  function wanted() {
    const a = app();
    return !!(a && MQ.matches && a.authed && a.token && !a.offlineMode && !LS.get('off', false));
  }
  function sync(force) {
    const want = wanted();
    if (!want) {
      if (S.on || document.documentElement.classList.contains('pm3-classic')) { S.classic = null; setOn(false, false); }
      return;
    }
    if (S.classic && !force) return;
    if (force) S.classic = null;
    if (!S.on) setOn(true);
    else render(true);
  }
  function start() {
    const a = app();
    if (!a) return;
    hookStore(a);
    if (a.authed) { try { API.watchArtCookie(); } catch { /* old api */ } }
    sync();
    try {
      window.Alpine.effect(() => {
        const s = window.Alpine.store('app');
        // Touch the fields that should switch or redraw the layout.
        void [s.authed, s.token, s.offlineMode, s.theme, s.isAdmin, s.user, s.installHintOpen];
        Promise.resolve().then(() => { if (s.token) { try { API.watchArtCookie(); } catch { /* old api */ } } sync(); });
      });
      window.Alpine.effect(() => {
        const pp = window.Alpine.store('previewPlayer');
        void [pp && pp.active, pp && pp.playing, pp && pp.loading, pp && pp.item && pp.item.key];
        Promise.resolve().then(() => render(true));
      });
    } catch { /* Alpine without effect: fall back to media query + clicks */ }
    if (MQ.addEventListener) MQ.addEventListener('change', () => sync());
    else if (MQ.addListener) MQ.addListener(() => sync());
    // A sign-out resets everything; a new account starts fresh.
    window.addEventListener('pimedia:auth-ready', () => { Object.keys(D).forEach(k => delete D[k]); S.stacks = {}; S.tab = 'home'; sync(); });
  }
  if (window.Alpine && window.Alpine.store && window.Alpine.store('app')) start();
  else document.addEventListener('alpine:initialized', start);

  window.PiMediaPhone = { sync, classic, exitClassic, open: navTo, tab: switchTab, back, render, get state() { return S; } };
})();
