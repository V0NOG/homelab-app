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
 */
(() => {
  const { ic } = window.PM3Icons || { ic: () => '' };
  const MQ = window.matchMedia ? window.matchMedia(typeof PIMEDIA_PHONE_LAYOUT !== 'undefined' ? PIMEDIA_PHONE_LAYOUT : '(max-width: 700px), (orientation: landscape) and (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)') : { matches: false, addEventListener() {} };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('pm3.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('pm3.' + k, JSON.stringify(v)); } catch { /* storage blocked */ } },
  };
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
  const activeJam = () => {
    const jam = store('jam');
    const player = store('previewPlayer');
    return jam?.session && (!player?.active || !['audiobook', 'video', 'podcast'].includes(player.item?.mediaKind)) ? jam : null;
  };
  const admin = () => !!app()?.isAdmin;
  const theme = () => (app()?.theme === 'light' ? 'light' : 'dark');
  const view = sel => { try { const el = document.querySelector(sel); return el && window.Alpine.$data(el); } catch { return null; } };
  document.documentElement.dataset.phonePlatform = S.plat;
  document.documentElement.dataset.phoneGlass = S.glass;
  const ios = () => S.plat === 'ios';
  const nativePad = window.ATRIUM_NATIVE_IPAD === true || UA.includes('AtriumPad');
  const phoneName = () => (nativePad ? 'iPad' : ios() ? 'iPhone' : 'phone');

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
  // Press and hold opens a sheet (the item's menu) instead of the tap action.
  const hold = (n, p) => ` data-hold="${n}"${p ? ` data-hp="${esc(enc(p))}"` : ''}`;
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
    for (const c of String(seed || 'Atrium')) h = ((h << 5) - h + c.charCodeAt(0)) | 0;
    return Math.abs(h) % 360;
  }
  const fallbackArt = seed => `background:linear-gradient(145deg,hsl(${hue(seed)} 55% 46%),hsl(${(hue(seed) + 60) % 360} 50% 20%))`;

  /* ---------- data ---------- */
  // Each source loads once, stays fresh for a minute and re-renders the page
  // when it arrives. A failed load is shown as an error with Try again.
  let musicDone = null;
  const SOURCES = {
    watchHome: () => API.watchHome(true),
    dash: () => API.activityDashboard(),
    naviAlbums: () => API.naviRecentlyAdded(),
    naviSongs: () => API.naviSongs(1000),
    naviPlaylists: async () => {
      const owner = API.cacheIdentity();
      const data = await API.naviPlaylists();
      if (owner && owner === API.cacheIdentity() && Array.isArray(data?.items)) {
        const key = 'pimedia.saved-playlists:' + owner;
        try {
          const previous = new Map(JSON.parse(localStorage.getItem(key) || '[]').map(pl => [String(pl.id), pl.tracks]));
          localStorage.setItem(key, JSON.stringify(data.items.map(pl => ({ id: pl.id, name: pl.name,
            tracks: pl.tracksLoaded ? (pl.tracks || []).map(track => String(track.id)) : previous.get(String(pl.id)) || [],
          }))));
        } catch { /* cache unavailable */ }
      }
      return data;
    },
    offline: () => loadOffline(),
    // When a request finishes, reload the library so the new song shows up
    // without waiting for the one-minute refresh.
    musicQueue: () => API.musicQueue().then(q => {
      const done = new Set(((q && q.history) || []).filter(x => /IMPORTED|DONE|COMPLETE/i.test(x.status || '')).map(x => x.request_id || x.id || x.title));
      const before = musicDone;
      musicDone = done;
      if (before && [...done].some(k => !before.has(k))) {
        API.musicLibraryChanged();
      }
      return q;
    }),
    books: () => API.booksRecentlyAdded(),
    audio: fresh => API.audiobooksLibrary(fresh),
    manga: fresh => API.mangaLibrary(fresh),
    torrents: () => API.torrentQueue(),
    notes: () => API.activityNotifications(40),
    recs: () => API.torrentRecommendations(),
  };
  function need(key, loader, maxAge = 60000) {
    let e = D[key];
    const owner = API.cacheIdentity?.();
    const stale = e && e.status === 'ok' && Date.now() - e.t > maxAge;
    if (!e || stale || e.status === 'retry') {
      const prev = e && e.v;
      e = D[key] = { status: prev ? 'ok' : 'loading', v: prev, t: Date.now(), p: null };
      const fn = loader || SOURCES[key];
      e.p = Promise.resolve().then(fn).then(v => {
        e.refreshSucceeded = true;
        if (owner !== API.cacheIdentity?.() || D[key] !== e) return;
        D[key] = { status: 'ok', v, t: Date.now() };
        if (S.on) render(true);
      }).catch(err => {
        e.refreshSucceeded = false;
        if (owner !== API.cacheIdentity?.() || D[key] !== e) return;
        D[key] = prev ? { status: 'ok', v: prev, t: Date.now() } : { status: 'error', err, t: Date.now() };
        if (S.on) render(true);
      });
    }
    return D[key];
  }
  const val = key => {
    const value = D[key] && D[key].status === 'ok' ? D[key].v : null;
    return key.startsWith('navi') || key.startsWith('pl:') || key.startsWith('album:') ? (API.musicLibraryVisible?.(value) ?? value) : value;
  };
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
  function img(src, cls, alt, eager = false) {
    if (!src) return `<span class="${cls || ''} noart" style="${fallbackArt(alt)}"></span>`;
    return `<img class="${cls || ''}" src="${esc(src)}" alt="${esc(alt || '')}" loading="${eager ? 'eager' : 'lazy'}" decoding="async" referrerpolicy="no-referrer"${artFail(alt)}>`;
  }
  // A broken or blocked image turns into the same gradient as "no art".
  const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
  const artFail = seed => ` onerror="if(API.retryDownloadCover?.(this))return;this.onerror=null;this.dataset.fail=this.getAttribute('src');this.alt='';this.classList.add('noart');this.style.cssText+=';${fallbackArt(seed).replace(/"/g, '')}';this.src='${BLANK}'"`;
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
    return `<button class="btn b-${k}${o.full ? ' full' : ''}${o.sm ? ' sm' : ''}${o.cls ? ' ' + o.cls : ''}"${tap(o)}${o.dis ? ' disabled' : ''}${o.busy ? ' aria-busy="true"' : ''}${o.aria ? ` aria-label="${esc(o.aria)}"` : ''}>${o.ic ? ic(o.ic) : ''}${label ? `<span>${esc(label)}</span>` : ''}</button>`;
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
    return `<div class="row${o.danger ? ' danger' : ''}${o.cls ? ' ' + o.cls : ''}${t ? ' tap' : ''}"${t ? B + tap(o) : ''}${o.busy ? ' aria-busy="true" aria-disabled="true"' : ''}${o.hold ? hold(o.hold, o.hp || o.p) : ''}${o.located ? ' data-located-song' : ''}${o.drag ? ` data-jam-entry="${esc(o.drag)}"` : ''}>` +
      (o.tile ? `<span class="tile" style="--c:${o.tile[1]}">${ic(o.tile[0])}</span>` : '') +
      (o.icon ? `<span class="ricon">${ic(o.icon)}</span>` : '') +
      (o.pre || '') +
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
    return empty({ ic: 'wifix', t: `Can't load ${what || 'this page'}`, s: 'Check that this phone can reach Atrium, then try again.', b: btn('Try again', { k: softK(), ic: 'retry', act: 'retry' }) });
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
  const naviCover = a => a?.offline ? a.coverUrl || '' : (a && (a.coverArt ? API.naviCoverUrl(a.coverArt, a.sharedPlaylistId) : a.coverUrl)) || '';
  function albumCard(a) {
    return `<div class="ac"${B + go('album', { id: a.id, name: a.name || a.album || '', artist: a.artist || '' })}>${img(naviCover(a), 'aci', a.name || a.album)}<div class="pt">${esc(a.name || a.album)}</div><div class="ps">${esc(a.artist || '')}</div></div>`;
  }
  const mosaicArt = urls => (urls.length >= 4 ? urls.slice(0, 4) : urls.slice(0, 1)).map(u => img(u, '', '')).join('') || noteTile();
  const noteTile = () => `<span class="ntile">${ic('note')}</span>`;
  const bookCover = it => {
    const v = view('.booksCinemaPage');
    try { if (v && typeof v.bookCoverUrl === 'function') return v.bookCoverUrl(it); } catch { /* fall back */ }
    return it.coverUrl || it.cover_url || it.cover || '';
  };
  function bookCard(it, o = {}) {
    return `<div class="bc"${B + act('openbook', { i: o.i }) + (o.i != null ? hold('bookmore', { i: o.i }) : '')}><div class="bw">${img(bookCover(it), 'bci', it.title)}${o.badge ? `<span class="badge">${esc(o.badge)}</span>` : ''}</div>` +
      `<div class="pt">${esc(it.title || it.name)}</div><div class="ps">${esc(o.sub || it.author || '')}</div></div>`;
  }
  const audioTitle = it => { const v = view('.booksCinemaPage'); try { return v?.audioDisplayTitle?.(it) || it.title || it.name; } catch { return it.title || it.name; } };
  const audioAuthor = it => { const v = view('.booksCinemaPage'); try { return v?.audioDisplayAuthor?.(it) || it.author || ''; } catch { return it.author || ''; } };
  const audioPct = it => { const v = view('.booksCinemaPage'); try { return pct(v?.audiobookResumePercent?.(it) || it.progress || 0); } catch { return pct(it.progress); } };
  function sqart(src, cls, alt) {
    if (!src) return `<span class="sqart ${cls || ''} noart" style="${fallbackArt(alt)}"></span>`;
    return `<span class="sqart ${cls || ''}"><img class="sqb" src="${esc(src)}" alt="" loading="lazy"><img class="sqf" src="${esc(src)}" alt="${esc(alt || '')}" loading="lazy"${artFail(alt)}></span>`;
  }
  function audioCard(it, i, o = {}) {
    const p = audioPct(it);
    return `<div class="ac"${B + go('abook', { i }) + hold('abookmore', { i })}><div class="aw">${sqart(bookCover(it), 'aci', audioTitle(it))}${p && p < 100 ? bar(p) : ''}</div>` +
      `<div class="pt">${esc(audioTitle(it))}</div><div class="ps">${esc(o.sub || audioAuthor(it))}</div></div>`;
  }
  // Manga sites block hotlinking and most hosts aren't in the page's image
  // policy, so covers load through the server's image proxy (as on desktop).
  function mangaCover(m) {
    const list = typeof m === 'string' ? [m] : [m && m.cover_object_url, m && (m.cover_url || m.coverUrl || m.series_cover_url || m.image || m.thumbnail),
      ...((m && m.available_sources) || []).map(x => x.cover_url || x.coverUrl || '')];
    const url = list.find(u => { const l = String(u || '').toLowerCase(); return u && !l.includes('default-placeholder') && !l.includes('/placeholder') && !l.includes('/og-image/'); }) || '';
    if (!url) return '';
    try {
      const u = new URL(url, location.origin);
      if (u.origin === location.origin || u.protocol === 'blob:' || u.protocol === 'data:') return u.href;
      return '/api/v1/manga/image?url=' + encodeURIComponent(u.href);
    } catch { return url; }
  }
  // Manga discovery rows (Because you read, Trending, genres...) from
  // /api/v1/manga/discover. Items are AniList catalogue entries; tapping one
  // looks the title up on the manga sources (case 'mpick').
  const mDiscSections = () => (((val('mdisc') || {}).sections) || []).filter(x => (x.items || []).length);
  function mDiscCard(m, r, i) {
    const sub = [m.kind, (m.genres || [])[0], m.score ? `★ ${(m.score / 10).toFixed(1)}` : ''].filter(Boolean).join(' · ');
    return `<div class="bc"${B + act('mpick', { r, i })}><div class="bw">${img(mangaCover(m), 'bci', m.title)}</div><div class="pt">${esc(m.title)}</div><div class="ps">${esc(sub)}</div></div>`;
  }
  function mDiscRails(max = 10) {
    need('mdisc', () => API.mangaDiscover(false, String(items(val('manga')).length)), 1800000);
    return mDiscSections().slice(0, max).map((x, r) => H(x.title) + rail(x.items.map((m, i) => mDiscCard(m, r, i)).join(''), 'books')).join('');
  }
  let mPicking = '';
  async function mangaPick(p) {
    const m = ((mDiscSections()[+p.r] || {}).items || [])[+p.i];
    if (!m || mPicking) return;
    mPicking = m.title;
    toast(`Finding ${m.title}…`);
    const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const names = [m.title, ...(m.aliases || [])].filter(Boolean);
    const wanted = new Set(names.map(norm));
    try {
      for (const name of names.slice(0, 3)) {
        const data = await API.mangaSearch(name, '', 12).catch(() => null);
        const hit = items(data).find(x => [x.title, ...(x.aliases || [])].some(t => wanted.has(norm(t))));
        if (hit) { navTo('mseries', mParams({ ...hit, cover_url: hit.cover_url || m.cover_url })); return; }
      }
      S.ui.mgq = S.ui.mgqRun = m.title; navTo('mfind');
    } finally { mPicking = ''; }
  }
  function mangaCard(m, i) {
    const unread = Number(m.unread_count) || 0;
    const sub = m.current_chapter ? (unread ? `Ch ${m.current_chapter} · ${unread} new` : `Ch ${m.current_chapter}`) : (m.author || '');
    return `<div class="bc"${B + act('openmanga', { i }) + hold('mangamore', { i })}><div class="bw">${img(mangaCover(m), 'bci', m.title)}${unread ? `<span class="badge new">${unread} new</span>` : ''}</div><div class="pt">${esc(m.title)}</div><div class="ps">${esc(sub)}</div></div>`;
  }

  /* ---------- classic pages ---------- */
  // Opens one of the existing app pages for features not rebuilt here yet.
  const TAB_SEL = {
    torrent_cinema: '.torrentCinemaPage', music_cinema: '.musicCinemaPage', books: '.booksCinemaPage', manga_cinema: '.mangaCinemaPage', offline: '.offlinePage',
  };
  function classic(tab, after, label) {
    const a = app();
    if (!a) return;
    S.classic = { tab, label: label || 'Atrium' };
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
    holdOn(false);
    if (!S.classic) return;
    const c = S.classic;
    S.classic = null;
    if (c.close) c.close();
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
        switchTab(m[0], m[1] ? { seg: m[1] } : undefined);
        return undefined;
      }
      S.classic.tab = t;
      return origShow.call(this, tab);
    };
    // Toasts, notifications and links from the old app: show them in the
    // phone layout's style and open the native page they point at.
    const live = () => S.on && !S.classic && MQ.matches;
    const origRoute = a.openRoute, origSection = a.openSettingsSection, origOverlay = a.openSettingsOverlay, origToast = a.toast;
    if (origRoute) a.openRoute = function (route) { if (live() && routeToNative(route)) { this.notifPanelOpen = false; return undefined; } return origRoute.call(this, route); };
    if (origSection) a.openSettingsSection = function (section) { if (live()) { navTo(SET_MAP[section || ''] || 'settings'); return undefined; } return origSection.call(this, section); };
    if (origOverlay) a.openSettingsOverlay = function (...args) { if (live()) { navTo('settings'); return undefined; } return origOverlay.apply(this, args); };
    if (origToast) a.toast = function (msg, type, duration, opts) {
      const id = origToast.call(this, msg, type, duration, opts);
      // Inline confirmations and capsules were already shown by the feedback layer.
      if (live() && this._lastToastMode === 'banner') {
        const o = (duration && typeof duration === 'object') ? duration : (opts || {});
        const title = String(o.title || msg || ''), detail = String(o.title ? msg || o.detail || '' : o.detail || '');
        const acts = (Array.isArray(o.actions) ? o.actions : []).filter(x => x && x.label);
        const first = acts[0];
        toast(title, { banner: true, detail, art: o.thumb, ic: type === 'bad' || type === 'warn' || window.AtriumFX?.looksLikeProblem(title) ? 'warn' : type === 'ok' ? 'check' : 'bell', btn: first ? first.label : '', run: first ? () => { if (typeof first.run === 'function') first.run(); else routeToNative(first.route); } : null, long: type === 'bad' || type === 'warn' || !!first });
      }
      return id;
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
  function popHist(count = 1) {
    const steps = Math.min(depth, count);
    if (!steps) return;
    try { history.go(-steps); depth -= steps; skipPop += 1; } catch { /* sandboxed */ }
  }
  function onPop() {
    if (skipPop > 0) { skipPop -= 1; return; }
    depth = Math.max(0, depth - 1);
    if (S.classic) { exitClassic(true); return; }
    if (S.on) back(true);
  }

  /* ---------- navigation ---------- */
  const TABS = [
    ['home', 'Home', 'home'],
    ['watch', 'Watch', 'tv'],
    ['music', 'Music', 'note'],
    ['books', 'Books', 'book', 'read', { seg: 'books' }],
    ['manga', 'Manga', 'manga', 'read', { seg: 'manga' }],
  ];
  const rootOf = t => ({ home: 'home', watch: 'watch', music: 'music', read: 'read', search: 'search' })[t] || 'home';
  function stack(t) {
    t = t || S.tab;
    if (!S.stacks[t]) S.stacks[t] = [{ r: rootOf(t), p: {}, y: 0 }];
    return S.stacks[t];
  }
  const cur = () => { const s = stack(); return s[s.length - 1]; };
  // Browser history is chronological. In-app Back follows the active tab's
  // stack so a quick visit to another bottom tab doesn't change its parent.
  function remember() {
    if (!S.trail) S.trail = [];
    S.trail.push({ t: S.tab, s: stack().slice() });
    if (S.trail.length > 60) S.trail.shift();
  }
  function backTarget() {
    const s = stack();
    if (s.length > 1) return s[s.length - 2];
    if (S.tab === 'search') return stack(S.prevTab || 'home').at(-1);
    return null;
  }
  // The live page; a page that is animating away carries .txo and is skipped.
  const scroller = () => shadow && shadow.querySelector('.app:not(.txo) > .scroll');
  function saveY() { const sc = scroller(); if (sc) cur().y = sc.scrollTop; }
  function navTo(r, p, tab = S.tab) {
    if (!R[r] || (r === 'files' && !app()?.canAccessFiles)) return;
    if (r === 'bell') app()?.markNotificationsRead?.();
    if (R[r].root) { switchTab(r === 'search' ? 'search' : R[r].tab, p); return; }
    saveY();
    remember();
    S.tab = tab;
    stack().push({ r, p: p || {}, y: 0 });
    if (S.sheet) S.sheet = null; else pushHist();
    motion(R[r].imm ? 'up' : 'push');
    render();
  }
  function switchTab(t, p) {
    saveY();
    if (t === 'search' && S.tab !== 'search') S.prevTab = S.tab;
    // Switching tabs (or jumping to a tab's first page) is a step Back can undo.
    // An open sheet hands its history entry over, like navTo.
    if (S.tab !== t || p || stack(t).length > 1) {
      remember();
      if (S.sheet) S.sheet = null; else pushHist();
    }
    if (S.tab === t && !p) {
      const s = stack(t);
      if (s.length > 1) { s.length = 1; motion('pop'); } else s[0].y = 0;
    } else if (S.tab !== t) motion('tab');
    S.tab = t;
    // A fresh first page, so the remembered copy of the old one stays as it was.
    if (p) { const s = stack(); s.length = 1; s[0] = Object.assign({}, s[0], { p: Object.assign({}, s[0].p, p), y: 0 }); }
    closeSheet();
    render();
    if (t === 'search') focusSearch();
  }
  function closeSheet() { if (S.sheet) { S.sheet = null; popHist(); } }
  function openSheet(n, p) {
    const had = !!S.sheet;
    S.sheet = { n, p: p || {} };
    if (n === 'jammenu') { S.ui.jamOutputOpen = false; queueMicrotask(() => store('jam')?.discover?.()); }
    if (['getrel', 'getbook', 'getmusic', 'musicchoices', 'podcastepisode'].includes(n)) S.sheet.item = LISTS[p?.k]?.[+p.i];
    if (n === 'plmore') S.ui.plren = p?.name || '';
    if (!had) pushHist();
    if (!had && n === 'jammenu') {
      const page = shadow?.querySelector('.app:not(.txo)');
      if (page) {
        page.insertAdjacentHTML('beforeend', sheetHTML(n, p));
        shownSheet = S.sheet;
        return;
      }
    }
    render(true);
  }
  function back(fromPop) {
    if (S.sheet) { S.sheet = null; if (!fromPop) popHist(); render(true); return true; }
    const tr = S.trail || [];
    if (tr.length && fromPop) {
      const to = tr.pop();
      const sameTab = to.t === S.tab, depthWas = stack().length;
      const leaving = R[cur().r] || {};
      saveY();
      S.tab = to.t;
      S.stacks[to.t] = to.s;
      if (!fromPop) popHist();
      // Same tab: slide back (or drop the player card); another tab: switch.
      let kind = 'tab';
      if (sameTab) kind = to.s.length > depthWas ? 'push' : (leaving.imm ? 'down' : 'pop');
      // Safari's own edge swipe already animates a browser back; don't add a second slide on top.
      if (!(fromPop && ios() && !standalone())) motion(kind);
      render();
      return true;
    }
    const s = stack();
    if (s.length > 1) {
      const leaving = R[cur().r] || {};
      s.pop();
      if (!fromPop) {
        const index = tr.findLastIndex(entry => entry.t === S.tab && entry.s.at(-1) === s.at(-1));
        const steps = index >= 0 ? tr.splice(index).length : 1;
        popHist(steps);
      }
      // Safari's own edge swipe already animates a browser back; don't add a second slide on top.
      if (!(fromPop && ios() && !standalone())) motion(leaving.imm ? 'down' : 'pop');
      render();
      return true;
    }
    if (S.tab === 'search') {
      if (!fromPop) { tr.pop(); popHist(); }
      S.tab = S.prevTab || 'home'; motion('tab'); render(); return true;
    }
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
    const album = API.musicAlbumName(s.album);
    return {
      key: 'pm3:' + s.id, id: s.id, title: s.title || 'Song', sub: [s.artist, album].filter(Boolean).join(' · '),
      artist: s.artist || '', album, streamUrl: API.naviTrackStreamUrl(s.id, s.sharedPlaylistId), provider: 'navidrome',
      artworkUrl: cover, coverUrl: cover, duration: s.duration || 0, sourceResult: { ...s },
    };
  }
  function playSongs(list, i, shuffle) {
    const pp = store('previewPlayer');
    if (!pp || !list || !list.length) return;
    if (list[0].offline) {
      const saved = list.map(song => song.offline);
      if (shuffle) {
        for (let j = saved.length - 1; j > 0; j--) {
          const k = Math.floor(Math.random() * (j + 1));
          [saved[j], saved[k]] = [saved[k], saved[j]];
        }
      }
      const index = shuffle ? 0 : i || 0;
      view('.offlinePage')?.playOfflineMusic(saved[index], saved);
      return;
    }
    const q = list.map(trackTarget);
    let start = q[i || 0] || q[0];
    if (shuffle) { start = q[Math.floor(Math.random() * q.length)]; if (!pp.shuffle) pp.toggleShuffle?.(); }
    pp.play(start, q);
    render(true);
  }
  function miniHTML() {
    const pp = musicPlayer();
    if (!pp || !pp.active || !pp.item) return '';
    const it = pp.item;
    const art = it.artworkUrl || it.coverUrl || it.thumbnail || '';
    const icn = pp.loading ? 'clock' : pp.playing ? 'pause' : 'play';
    const prog = pp.duration ? pct((pp.time / pp.duration) * 100) : 0;
    const inner = `${img(art, '', it.title, true)}<div class="mt"><b>${esc((it.mediaKind === 'audiobook' ? it.title : songTitle(it.title)) || 'Playing')}</b><span>${esc(pp.error || it.sub || it.artist || '')}</span></div>` +
      `<button class="mb"${act('pp')} aria-label="Play or pause">${ic(icn)}</button><button class="mb"${act('nexttrack')} aria-label="Next">${ic('next')}</button>`;
    const chrome = ` data-mini-key="${esc(pp.openKey || it.key || '')}"` + B + act('expand');
    return ios() ? `<div class="mini glass"${chrome}>${inner}</div>` : `<div class="amini"${chrome}>${inner}<i class="mprog" style="width:${prog}%"></i></div>`;
  }

  /* ---------- now playing (music) ---------- */
  // Full-screen player for songs. Audiobooks keep their own player
  // (.pmAbPlayer), which previewPlayer.openExpanded() opens.
  const fmtT = sec => { sec = Math.max(0, Math.floor(Number(sec) || 0)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const npPct = pp => (pp && pp.duration ? Math.max(0, Math.min(100, (pp.time / pp.duration) * 100)) : 0);
  // A large (1000px+) cover fetched by the server fades in over the embedded
  // one, which is often a small blurry thumbnail.
  function npHd(it) {
    const pp = store('previewPlayer');
    const m = pp && pp.hiresArtStyle ? /url\("(\/api\/v1\/navidrome\/cover\/_hd[^"]*)"\)/.exec(pp.hiresArtStyle(it)) : null;
    return m ? `<img class="nphd" src="${esc(m[1])}" alt="" decoding="async" onload="this.classList.add('on')" onerror="this.remove()">` : '';
  }
  function npArt(it) { return (it && (it.artworkUrl || it.coverUrl || it.thumbnail)) || ''; }
  function npBg(art) { return `<div class="npbg"${art ? ` style="background-image:url(&quot;${esc(art)}&quot;)"` : ''}></div>`; }
  function npHead(label, title) {
    return ios()
      ? `<button class="grabber"${act('back')} aria-label="Close"></button>`
      : `<div class="nptop"><button class="ib"${act('back')} aria-label="Close">${ic('chevd')}</button><div><span>${esc(label)}</span><b>${esc(title)}</b></div><span class="ib"></span></div>`;
  }
  function npNothing() {
    return `<div class="np">${npBg('')}<div class="npc">${npHead('Now playing', '')}<div class="nolyr">${ic('note')}<b>Nothing is playing</b><span>Pick a song in Music and it plays here.</span></div></div></div>`;
  }
  function musicPlayer() {
    const player = store('previewPlayer'), jam = activeJam();
    if (!jam) return player;
    const session = jam.session, row = session.queue.find(entry => entry.id === session.currentId);
    const target = row ? { key: 'jam:' + row.id, id: 'jam:' + row.id, title: row.title,
      artist: row.artist, sub: row.artist, album: row.album, duration: row.duration, trackId: row.trackId,
      artworkUrl: jam.artwork(row), mediaKind: 'music', provider: 'navidrome' }
      : { key: 'jam:' + session.id, title: 'Jam is ready', artist: session.hostName, mediaKind: 'music' };
    return { ...player, active: true, item: target, openKey: target.key,
      playing: !!session.playing, loading: ui('jamBusy', '') === 'playback' || !!(session.playing && ['connecting', 'loading'].includes(jam.outputState) || jam.playingHere && player?.loading),
      time: Math.min(Number(row?.duration || Infinity), jam.playerPosition?.() ?? jam._position?.(session) ?? session.position ?? 0),
      duration: Number(row?.duration || 0),
      error: jam.error || jam.outputFeedback || (jam.needsTap ? 'Tap anywhere to enable sound' : jam.playingHere ? player?.error : ''),
      loadLyrics: typeof API.jamLyrics === 'function' && row ? fresh => API.jamLyrics(session.id, row.id, fresh) : undefined,
      autoplay: !!session.autoplay, autoplayLoading: !!session.autoplayLoading || !!jam._fillingAutoplay,
      hasNext: !!session.autoplay || (jam.ready || []).findIndex(entry => entry.id === session.currentId) < (jam.ready || []).length - 1,
      seekDuration: () => Number(row?.duration || 0),
      seek: fraction => row && jam.control(row.id, session.playing, fraction * Number(row.duration || 0)),
    };
  }
  function npTimes(pp) {
    return `<span data-npt>${fmtT(pp.time)}</span><span></span><span data-npr>${pp.duration ? '-' + fmtT(pp.duration - pp.time) : ''}</span>`;
  }
  let npTimer = 0;
  // Scrubbing: press the timeline and slide to move through the song. The
  // bar and times follow the finger; the song jumps when you let go.
  let scrub = null, scrubbedAt = 0;
  function scrubPaint(e) {
    const g = scrub;
    if (!Number.isFinite(e.clientX)) return;
    g.f = Math.max(0, Math.min(1, (e.clientX - g.left) / g.width));
    const bar = g.el.querySelector('[data-npbar]');
    if (bar) bar.style.width = (g.f * 100).toFixed(2) + '%';
    const d = g.duration, t = g.f * d;
    const tt = g.el.querySelector('[data-npt]'), rm = g.el.querySelector('[data-npr]');
    if (tt) tt.textContent = fmtT(t);
    if (rm && d) rm.textContent = '-' + fmtT(d - t);
    g.el.setAttribute('aria-valuenow', String(Math.round(g.f * 100)));
  }
  function onScrubDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const el = e.composedPath().find(n => n.nodeType === 1 && n.classList && n.classList.contains('npsc'));
    const pp = musicPlayer();
    if (!el || scrub || !pp?.openKey) return;
    const duration = pp.seekDuration();
    const { left, width } = el.getBoundingClientRect();
    if (!duration || !width) return;
    scrub = { el, id: e.pointerId, f: 0, key: pp.openKey, duration, left, width };
    pp._phoneScrubKey = pp.openKey;
    pp._stopSeekOverlap?.();
    try { el.setPointerCapture(e.pointerId); } catch { /* gone */ }
    el.classList.add('scrub');
    scrubPaint(e);
  }
  function onScrubMove(e) {
    if (!scrub || e.pointerId !== scrub.id) return;
    if (e.cancelable) e.preventDefault();
    scrubPaint(e);
  }
  function onScrubUp(e) {
    if (!scrub || e.pointerId !== scrub.id) return;
    const g = scrub, pp = musicPlayer();
    if (e.type === 'pointerup') scrubPaint(e);
    scrub = null;
    if (pp) pp._phoneScrubKey = '';
    g.el.classList.remove('scrub');
    try { g.el.releasePointerCapture(e.pointerId); } catch { /* gone */ }
    scrubbedAt = Date.now();
    if (e.type === 'pointerup' && pp?.openKey === g.key) pp.seek(g.f);
    npTick();
  }
  function npTick() {
    clearInterval(npTimer);
    npTimer = 0;
    if (!S.on || cur().r !== 'nowplaying') return;
    const paint = () => {
      const held = jamMembership?.page === cur() ? jamMembership : null;
      const pp = held ? { ...held.player, time: held.player.time + (held.player.playing ? (Date.now() - held.at) / 1000 : 0) } : musicPlayer();
      const ph = shadow && shadow.getElementById('phone');
      if (!pp || !ph || cur().r !== 'nowplaying') { clearInterval(npTimer); npTimer = 0; return; }
      if (scrub) return;
      const bar = ph.querySelector('.app:not(.txo) .np [data-npbar]');
      if (bar) {
        bar.style.width = npPct(pp).toFixed(2) + '%';
        bar.closest('.npsc')?.setAttribute('aria-valuenow', String(Math.round(npPct(pp))));
      }
      const t = ph.querySelector('.app:not(.txo) .np [data-npt]'), rm = ph.querySelector('.app:not(.txo) .np [data-npr]');
      if (t) t.textContent = fmtT(pp.time);
      if (rm) rm.textContent = pp.duration ? '-' + fmtT(pp.duration - pp.time) : '';
      window.AtriumLyrics?.update(ph.querySelector('.app:not(.txo) [data-lyrics-panel]'), pp);
    };
    paint();
    npTimer = setInterval(paint, 250);
  }
  function openPlayer() {
    const pp = musicPlayer();
    if (!pp || !pp.active) return;
    if (pp.item && pp.item.mediaKind === 'audiobook') { pp.openExpanded?.(); return; }
    if (cur().r !== 'nowplaying') navTo('nowplaying');
  }

  /* ---------- chrome ---------- */
  const recentlyQueued = new Set();
  function downloadsBadge() {
    const device = deviceDownloadJobs().filter(item => ['active', 'queued'].includes(item.status)).length;
    if (app()?.offlineMode) return device ? String(device) : '';
    const queue = store('queue');
    const torrents = queue?.torrentItems || [];
    const activeTorrents = torrents.filter(item => item.ui_state
      ? item.ui_state === 'active'
      : ['queued', 'downloading', 'processing', 'finalising', 'moving'].includes(item.status));
    const music = (queue?.musicItems || []).filter(item => ['PROCESSING', 'QUEUED'].includes(mreqSt(item)));
    const pending = [...recentlyQueued].filter(id => !torrents.some(item => String(item.id) === id));
    const count = device + activeTorrents.length + music.length + pending.length;
    return count ? String(count) : '';
  }
  function downloadsAction() {
    const count = downloadsBadge();
    return { ic: 'dl', go: 'dl', l: count ? `Downloads, ${count} in progress` : 'Downloads', badge: count };
  }
  function readAddAction(p) {
    const shelf = selectedPageTab('read', p);
    if (shelf === 'manga') return { ic: 'plus', go: 'mfind', l: 'Find manga' };
    if (shelf === 'audio') return { ic: 'plus', act: 'findaudio', l: 'Find audiobooks' };
    return { ic: 'plus', act: 'findbooks', l: 'Find books' };
  }
  function updateReadAdd(sc, p) {
    const button = sc.parentElement.querySelector('[data-read-add]');
    if (!button) return;
    const action = readAddAction(p);
    button.removeAttribute(action.act ? 'data-go' : 'data-act');
    button.setAttribute(action.act ? 'data-act' : 'data-go', action.act || action.go);
    button.setAttribute('aria-label', action.l);
  }
  function rootActs(r, p = {}) {
    const a = [];
    if (r === 'home') {
      const unread = app()?.notifUnreadCount?.() || 0;
      a.push({ ic: 'bell', go: 'bell', l: unread ? `Notifications, ${unread} unread` : 'Notifications', dot: !!unread });
    }
    if (r === 'read') a.push(readAddAction(p));
    if (r === 'watch') a.push({ ic: 'plus', go: 'find', l: 'Find movies and TV shows' });
    if (r === 'music') a.push({ ic: 'plus', act: 'musicreq', l: 'Request music' });
    a.push(downloadsAction());
    return a;
  }
  function iosNav(r, p, d, root) {
    const left = root ? '' : `<button class="gbtn glass"${act('back')} aria-label="Back">${ic('back')}</button>`;
    const acts = d.acts ? d.acts(p) : root ? rootActs(r, p) : [];
    const grp = acts.length ? `<div class="ggrp glass">${acts.map(a => `<button class="gi${a.txt ? ' txt' : ''}"${tap(a)}${r === 'read' && a.ic === 'plus' ? ' data-read-add' : ''} aria-label="${esc(a.l || a.txt || a.ic)}">${a.ic ? ic(a.ic) : ''}${a.txt ? `<span>${esc(a.txt)}</span>` : ''}${a.dot ? '<span class="nb dot" aria-hidden="true"></span>' : a.badge ? `<span class="nb">${esc(a.badge)}</span>` : ''}</button>`).join('')}</div>` : '';
    const av = root ? `<button class="gbtn glass avb"${go('account')} aria-label="Account">${avatar()}</button>` : '';
    const title = typeof d.title === 'function' ? d.title(p) : (d.title || '');
    return `<div class="pwaStatus" aria-hidden="true"></div><header class="nav${d.large || d.hideTitleAtTop ? ' haslt' : ''}"><div class="nl">${left}</div><div class="nt">${esc(title)}</div><div class="nr">${grp}${av}</div></header>`;
  }
  function andHeader(r, p, d, root) {
    const title = typeof d.title === 'function' ? d.title(p) : (d.title || '');
    if (root && r === 'search') {
      return `<header class="asb"><div class="sbar">${ic('search', 'sbi0')}<input class="sinput" data-search type="search" enterkeyhint="search" autocomplete="off" placeholder="Search Atrium" value="${esc(S.q)}">${S.q ? `<button class="ib"${act('q:')} aria-label="Clear">${ic('x')}</button>` : ''}<button class="aav"${go('account')} aria-label="Account">${avatar()}</button></div></header>`;
    }
    if (root) {
      const extra = rootActs(r, p).filter(a => a.ic !== 'dl').map(a => `<button class="ib"${tap(a)}${r === 'read' && a.ic === 'plus' ? ' data-read-add' : ''} aria-label="${esc(a.l)}">${ic(a.ic)}</button>`).join('');
      return `<header class="asb"><div class="sbar"${B + act('tab:search')}>${ic('search', 'sbi0')}<span class="sbp">Search Atrium</span>${extra}<button class="aav"${go('account')} aria-label="Account">${avatar()}</button></div></header>`;
    }
    const acts = (d.acts ? d.acts(p) : []).map(a => (a.txt && !a.ic
      ? `<button class="btn b-text sm"${tap(a)}><span>${esc(a.txt)}</span></button>`
      : `<button class="ib"${tap(a)} aria-label="${esc(a.l || a.ic)}">${ic(a.ic === 'more' ? 'morev' : a.ic)}${a.badge ? `<span class="nb">${esc(a.badge)}</span>` : ''}</button>`)).join('');
    const hero = typeof d.hero === 'function' ? d.hero(p) : d.hero;
    return `<header class="atb${hero ? ' over' : ''}"><button class="ib"${act('back')} aria-label="Back">${ic('aback')}</button><div class="att">${esc(title)}</div><div class="aacts">${acts}</div></header>`;
  }
  function dockActiveKey(tab) {
    if (tab !== 'read') return tab;
    const shelf = selectedPageTab('read', stack(tab)[0].p);
    return shelf === 'manga' ? 'manga' : 'books';
  }

  function tabbar() {
    const choices = app()?.mobileDockChoices;
    const tabs = TABS.filter(([key]) => key === 'home' || choices?.[key] !== false);
    const activeKey = dockActiveKey(S.tab);
    const buttons = tabs.map(([key, label, icon, route = key, params]) => {
      const active = key === activeKey;
      const glyph = ic(active ? icon + '-f' : icon);
      return `<button type="button" class="${active ? 'on' : ''}"${act('tab:' + route, params)}${active ? ' aria-current="page"' : ''}>${ios() ? glyph : `<span class="ai">${glyph}</span>`}<span>${label}</span></button>`;
    }).join('');
    if (ios()) {
      if (S.tab === 'search') {
        const prev = TABS.find(([key]) => key === dockActiveKey(S.prevTab || 'home')) || TABS[0];
        return `<nav class="tabbar searching"><button class="tsq glass"${act('back')} aria-label="${prev[1]}">${ic(prev[2])}</button>` +
          `<label class="sfield glass">${ic('search')}<input class="sinput" data-search type="search" enterkeyhint="search" autocomplete="off" placeholder="Movies, music, books, manga" value="${esc(S.q)}">${S.q ? `<button class="sx"${act('q:')} aria-label="Clear">${ic('x')}</button>` : ''}</label></nav>`;
      }
      return `<nav class="tabbar"><div class="tb glass">${buttons}</div>` +
        `<button class="tsq glass"${act('tab:search')} aria-label="Search">${ic('search')}</button></nav>`;
    }
    return `<nav class="anav">${buttons}</nav>`;
  }
  function sheetHTML(n, p) {
    const f = SH[n];
    if (!f) return '';
    const s = f(p || {});
    const head = ios()
      ? `<div class="shh"><button class="gbtn glass sm"${act('close')} aria-label="Close">${ic('x')}</button><div class="sht">${esc(s.title || '')}</div>${s.right || '<span class="gsp"></span>'}</div>`
      : `<div class="shh"><div class="sht">${esc(s.title || '')}</div>${s.right || ''}</div>`;
    return `<div class="shw${S.sheet === shownSheet ? ' still' : ''}"><div class="scrim"${act('close')}></div><div class="sheet ${s.size || 'med'}${s.cls ? ' ' + s.cls : ''}"><div class="grab"></div>${head}<div class="shb">${s.body}</div></div></div>`;
  }
  const dismissedDownloadNotices = new Set();
  let noticeSwipe;
  function classicNoticeHeader() {
    return '<span class="classicNoticeHeader"><img src="/icons/pwa-192.png" alt="">Atrium <span class="classicNoticeTime">now</span></span>';
  }
  function downloadNoticeHTML() {
    const jobs = deviceDownloadJobs().filter(job => !dismissedDownloadNotices.has(job.id) && ['active', 'queued'].includes(job.status));
    const server = !app()?.offlineMode && mreqAll().find(item => !dismissedDownloadNotices.has(mreqId(item)) &&
      (mreqSt(item) === 'PROCESSING' || (mreqSt(item) === 'QUEUED' && isCsvImport(item))));
    if (!jobs.length && !server) return '';
    const job = jobs[0] || {
      id: mreqId(server), title: server.track || server.title || 'Music download', kind: 'music',
      artwork: mreqArt(server).img, subtitle: musicDownloadStatus(server), progress: server.downloadPercent || 0,
    };
    const progress = Math.round(pct(job.progress || 0));
    const kind = job.kind === 'audiobook' ? 'audio' : job.kind;
    const icon = !jobs.length && isCsvImport(server) ? 'queue' : OFF_K[kind]?.[0] || 'dl';
    const art = notificationArt(icon, job.artwork);
    const target = jobs.length ? go('dl', { segment: 'phone' }) : sh('musicdownload', { id: job.id });
    return `<button type="button" data-download-notice="${esc(job.id)}" class="toast downloadNotice classicNotice${ios() ? ' glass phoneNoticeSurface' : ''}"${target}
      aria-label="${jobs.length ? 'Open offline downloads' : 'Music download details'}: ${esc(job.title)}${progress > 1 ? ', ' + progress + '%' : ''}">
      ${classicNoticeHeader()}<span class="downloadNoticeText phoneNoticeCopy"><span class="downloadNoticeHeading"><strong>${esc(job.title)}</strong>
      ${progress > 1 ? `<span class="downloadNoticePercent" aria-hidden="true">${progress}%</span>` : ''}</span>
      <small>${esc(job.subtitle || 'Preparing download')}${jobs.length > 1 ? ' · +' + (jobs.length - 1) : ''}</small>
      <span class="bar${progress > 1 ? '' : ' downloadPending'}" aria-hidden="true"><i style="width:${progress}%"></i></span></span>
      ${art}</button>`;
  }
  function notificationArt(icon, artwork) {
    return `<span class="phoneNoticeIcon" data-tone="${esc(icon)}">${ic(icon)}${artwork ? `<img src="${esc(artwork)}" alt="" onerror="this.remove()">` : ''}</span>`;
  }
  function toastHTML(t) {
    const icon = t.ic || 'check';
    const label = /^view\b/i.test(t.btn || '') ? 'View' : t.btn;
    return `<div data-floating-notice class="toast phoneNotice classicNotice${ios() ? ' glass phoneNoticeSurface' : ''}${t === shownToast ? ' still' : ''}">
      <div class="noticeToastHeader"><span class="classicNoticeHeader"><img src="/icons/pwa-192.png" alt="">Atrium</span>
        <button type="button" class="phoneNoticeClose"${act('toastclose')} aria-label="Dismiss notification">${ic('x')}</button></div>
      <div class="noticeToastBody"><div class="phoneNoticeMessage" role="status">${t.art || icon === 'dl' ? notificationArt(icon, t.art) : ''}<span class="phoneNoticeCopy"><strong>${esc(t.m)}</strong>${t.detail ? `<small>${esc(t.detail)}</small>` : ''}</span></div>
        ${t.btn ? `<button type="button" class="tbtn"${act('toastgo')} aria-label="${esc(t.btn)}">${esc(label)}</button>` : ''}</div></div>`;
  }
  let toastTimer = 0;
  function toast(m, o = {}) {
    // Quick confirmations show on the pressed control or as a capsule above
    // the dock (js/feedback-fx.js); only real notifications use the banner,
    // so a "Copied" can no longer push an important one off screen.
    const fx = window.AtriumFX;
    if (fx && !o.banner) {
      const problem = o.ic === 'warn' || o.ic === 'wifix' || fx.looksLikeProblem(m + ' ' + (o.detail || ''));
      const d = fx.present(problem ? 'warn' : 'ok', m, { detail: o.detail, actions: o.btn ? 1 : 0, thumb: o.art, sound: o.sound });
      if (d.mode !== 'banner') return;
      if (problem && (!o.ic || o.ic === 'check')) o = Object.assign({}, o, { ic: 'warn', long: true });
    }
    if (S.toast && S.toast.long && !o.long && S.toast.btn && !o.btn) return; // keep the actionable banner
    S.toast = Object.assign({ m }, o);
    render(true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { S.toast = null; render(true); }, o.long ? 6000 : 2600);
  }

  /* ---------- motion ---------- */
  // Moving around feels like a native iOS app: a page you open slides in
  // from the right over the old one, which drifts left and dims; Back (or a
  // swipe from the left edge, which follows your finger) slides it off
  // again; tabs switch instantly; the full-screen player rises like a card and
  // falls away when dismissed; sheets spring up and slide back down.
  // Android gets Material's shared-axis and fade-through motion instead.
  // Only transform and opacity animate (Web Animations API, nothing left
  // behind afterwards), and prefers-reduced-motion turns it all off.
  const RMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const inAtriumIOS = Boolean(window.webkit?.messageHandlers?.atriumServerSettings);
  const standalone = () => inAtriumIOS || navigator.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  const EASE_IOS = 'cubic-bezier(.32, .72, 0, 1)';
  const EASE_MD = 'cubic-bezier(.2, 0, 0, 1)';
  const CHROME = '.tabbar, .anav, .mini, .amini, .fab, .shw, .toast, .txdim';
  let nextMotion = null, motionAt = 0, quiet = false, running = null, drag = null;
  let shownSheet = null, shownToast = null;
  // Pages you just left, kept off-screen with their artwork already decoded.
  // Going back (a swipe or the Back/close button) brings the same nodes back
  // and patches them, instead of building the page again from HTML: fresh
  // <img> and glass elements drew blank for a frame on iPhone, so closing
  // the player or the queue flickered.
  const parked = new Map();
  let adopt = null;
  const pageKey = e => (e ? e.r + '|' + JSON.stringify(e.p || {}) : '');
  function park(node) {
    if (!node || !node._pk) return;
    parked.delete(node._pk);
    parked.set(node._pk, node);
    while (parked.size > 4) parked.delete(parked.keys().next().value);
  }
  function unpark(e) {
    const k = pageKey(e), n = parked.get(k);
    if (!n) return null;
    parked.delete(k);
    try { n.getAnimations({ subtree: true }).forEach(a => a.cancel()); } catch { /* old engine */ }
    n.querySelectorAll(':scope > .txdim').forEach(d => d.remove());
    return n;
  }
  // Put `node` (a parked or dragged page) on screen as the live page and
  // bring it up to date with `html`.
  function adoptPage(ph, node, html) {
    ph.replaceChildren(node);
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    morph(ph, tpl.content);
  }
  const canAnimate = () => !RMQ.matches && typeof Element.prototype.animate === 'function';
  function motion(k) { if (!quiet) { nextMotion = k; motionAt = Date.now(); } }
  function takeMotion() {
    const k = nextMotion;
    nextMotion = null;
    // Tabs switch instantly, like UIKit's tab bar: fading one page out and the
    // next in dimmed the whole screen for a moment and read as a flicker.
    if (k === 'tab' || cur().r === 'watchlib' || shadow?.querySelector('.app[data-r=watchlib]:not(.txo)')) return null;
    return k && Date.now() - motionAt < 300 && canAnimate() ? k : null;
  }
  // The parts of a page that move: everything but the tab bar, mini player
  // and other floating chrome, which stay put like UIKit's bars.
  const partsOf = a => [...a.children].filter(n => !n.matches(CHROME));
  // A page leaving the screen: inert, out of reach of every query, and
  // without the overlays that belong to the live page.
  function retire(a) {
    a.classList.add('txo');
    a.inert = true;
    a.setAttribute('aria-hidden', 'true');
    a.querySelectorAll(':scope > .shw, :scope > .toast').forEach(n => n.remove());
    a.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    a.querySelectorAll('[data-search], [data-k]').forEach(n => { n.removeAttribute('data-search'); n.removeAttribute('data-k'); });
    return a;
  }
  // Bars both pages share stay with the live page only: the glass tab bar
  // would otherwise show the old one sliding underneath it.
  function shareChrome(old, live) {
    ['.tabbar', '.anav', '.mini', '.amini', '.fab'].forEach(c => {
      if (live.querySelector(':scope > ' + c)) old.querySelectorAll(':scope > ' + c).forEach(n => n.remove());
    });
  }
  function dimIn(a) {
    const d = document.createElement('div');
    d.className = 'txdim';
    a.appendChild(d);
    return d;
  }
  // Finish whatever is still moving before the next change starts.
  function settleMotion() {
    if (!running) return;
    const r = running;
    running = null;
    r.dirty = false;
    r.anims.forEach(x => { try { x.cancel(); } catch { /* gone */ } });
    r.done();
  }
  function playMotion(kind, ph, old, oldTop) {
    const neu = ph.querySelector('.app:not(.txo)');
    if (!neu) return;
    retire(old);
    shareChrome(old, neu);
    ph.insertBefore(old, neu);
    const osc = old.querySelector(':scope > .scroll');
    if (osc) osc.scrollTop = oldTop;
    neu.classList.add('txn');
    const and = !ios();
    const w = ph.clientWidth || window.innerWidth, h = ph.clientHeight || window.innerHeight;
    const parts = partsOf(neu);
    const anims = [];
    const dims = [];
    const A = (el, kf, o) => { try { anims.push(el.animate(kf, Object.assign({ duration: and ? 300 : 480, easing: and ? EASE_MD : EASE_IOS }, o))); } catch { /* old engine */ } };
    const fade = (el, from, to, o) => A(el, [{ opacity: from }, { opacity: to }], o);
    if (kind === 'push' || kind === 'pop') {
      const fwd = kind === 'push';
      if (and) {
        // Material shared axis (X): out slides 30px and fades, in follows.
        parts.forEach(n => A(n, [{ opacity: 0, transform: `translate3d(${fwd ? 30 : -30}px,0,0)` }, { opacity: 1, transform: 'none' }], { delay: 40 }));
        A(old, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translate3d(${fwd ? -30 : 30}px,0,0)` }], { duration: 150 });
      } else if (fwd) {
        parts.forEach(n => A(n, [{ transform: `translate3d(${w}px,0,0)` }, { transform: 'translate3d(0,0,0)' }]));
        A(old, [{ transform: 'translate3d(0,0,0)' }, { transform: `translate3d(${-w * 0.3}px,0,0)` }]);
        const d = dimIn(old); dims.push(d); fade(d, 0, 1);
      } else {
        old.classList.add('txtop');
        A(old, [{ transform: 'translate3d(0,0,0)' }, { transform: `translate3d(${w}px,0,0)` }], { duration: 420 });
        parts.forEach(n => A(n, [{ transform: `translate3d(${-w * 0.3}px,0,0)` }, { transform: 'translate3d(0,0,0)' }], { duration: 420 }));
        const d = dimIn(neu); dims.push(d); fade(d, 1, 0, { duration: 420 });
      }
    } else if (kind === 'up') {
      parts.forEach(n => A(n, [{ transform: `translate3d(0,${h}px,0)` }, { transform: 'translate3d(0,0,0)' }], { duration: and ? 360 : 520 }));
      // The page you leave sinks back a little behind the player card.
      old.style.overflow = 'hidden';
      A(old, [{ transform: 'scale(1)', borderRadius: '0px' }, { transform: 'scale(.92)', borderRadius: and ? '28px' : '38px' }], { duration: and ? 360 : 520, fill: 'forwards' });
      const d = dimIn(old); dims.push(d); fade(d, 0, 1, { duration: 420 });
    } else if (kind === 'down') {
      old.classList.add('txtop', 'over');
      A(old, [{ transform: 'translate3d(0,0,0)' }, { transform: `translate3d(0,${h}px,0)` }], { duration: and ? 300 : 440 });
      // ...and the page underneath comes forward again.
      neu.style.overflow = 'hidden';
      A(neu, [{ transform: 'scale(.92)', borderRadius: and ? '28px' : '38px' }, { transform: 'scale(1)', borderRadius: '0px' }], { duration: and ? 300 : 440 });
      const d = dimIn(neu); dims.push(d); fade(d, 1, 0, { duration: 400 });
    } else {
      // Tabs fade through: the old page dips out fast, the new one settles in
      // (with a hint of zoom on Android), so text never ghosts over text.
      partsOf(old).forEach(n => A(n, [{ opacity: 1 }, { opacity: 0 }], { duration: 100, easing: 'linear', fill: 'forwards' }));
      parts.forEach(n => A(n, [{ opacity: 0, transform: and ? 'scale(.96)' : 'translate3d(0,6px,0)' }, { opacity: 1, transform: 'none' }],
        { duration: and ? 260 : 240, delay: 60, easing: 'cubic-bezier(.2, 0, 0, 1)', fill: 'backwards' }));
    }
    const r = {
      anims,
      done() {
        old.remove();
        dims.forEach(d => d.remove());
        if (kind === 'push' || kind === 'up') {
          anims.forEach(x => { const t = x.effect && x.effect.target; if (t && old.contains(t)) { try { x.cancel(); } catch { /* gone */ } } });
          old.style.overflow = '';
          park(old);
        }
        neu.classList.remove('txn');
        neu.style.overflow = '';
        if (running === r) running = null;
        if (r.dirty) { r.dirty = false; render(true); }
      },
    };
    running = r;
    Promise.all(anims.map(x => x.finished)).then(() => { if (running === r) r.done(); }, () => { /* cancelled: settleMotion cleaned up */ });
  }
  // A closing sheet keeps its place for a moment and slides away.
  function sheetOut(ph, node) {
    const a = ph.querySelector('.app:not(.txo)');
    if (!a || !canAnimate()) return;
    node.classList.add('out', 'still');
    node.inert = true;
    node.querySelectorAll('[id]').forEach(n => n.removeAttribute('id'));
    node.querySelectorAll('[data-search], [data-k]').forEach(n => { n.removeAttribute('data-search'); n.removeAttribute('data-k'); });
    a.appendChild(node);
    const sh = node.querySelector('.sheet'), sc = node.querySelector('.scrim');
    const alert = sh && sh.classList.contains('alert');
    const o = { duration: alert ? 180 : 300, easing: alert ? 'ease-out' : 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' };
    const list = [];
    try {
      if (sc) list.push(sc.animate([{ opacity: 1 }, { opacity: 0 }], o));
      if (sh) list.push(sh.animate(alert
        ? [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-50%) scale(.96)' }]
        : [{ transform: 'translateY(0)' }, { transform: 'translateY(105%)' }], o));
    } catch { node.remove(); return; }
    Promise.all(list.map(x => x.finished)).then(() => node.remove(), () => node.remove());
  }

  /* interactive back: the page follows the finger */
  function dragStart(axis) {
    const ph = shadow && shadow.getElementById('phone');
    const prev = backTarget();
    if (!ph || !prev || S.sheet) return false;
    settleMotion();
    const top = ph.querySelector('.app:not(.txo)');
    if (!top) return false;
    const tpl = document.createElement('template');
    try { tpl.innerHTML = appHTML(prev.r, prev.p); } catch { return false; }
    let under = tpl.content.firstElementChild;
    if (!under) return false;
    // The page you left is usually still parked, art and all: bring it back
    // up to date instead of drawing a fresh copy whose covers start blank.
    const kept = unpark(prev);
    if (kept) {
      const box = document.createElement('div');
      box.appendChild(kept);
      morph(box, tpl.content);
      under = box.firstElementChild;
    }
    under._pk = pageKey(prev);
    retire(under);
    shareChrome(under, top);
    ph.insertBefore(under, top);
    const usc = under.querySelector(':scope > .scroll');
    if (usc) usc.scrollTop = prev.y || 0;
    top.classList.add('dragging');
    if (axis === 'x') top.classList.add('txn');
    else top.style.transformOrigin = '50% 0';
    const sc = top.querySelector(':scope > .scroll');
    if (sc) sc.style.overflowY = 'hidden';
    // The queue scrolls inside the player card: freeze it while the card moves.
    const qs = top.querySelector('.npc.q');
    if (qs) qs.style.overflowY = 'hidden';
    drag = { axis, ph, top, under, sc, qs, parts: axis === 'y' ? [top] : partsOf(top), dim: dimIn(under), size: axis === 'x' ? (ph.clientWidth || window.innerWidth) : (ph.clientHeight || window.innerHeight), d: 0, t: Date.now(), v: 0, frame: 0, dirty: false };
    return true;
  }
  // Pulling the player down: the card follows the finger, rounds its top
  // corners and shrinks a little, while the page underneath grows back to
  // full size out of the dark, so it reads as a card being put away.
  const cardTf = (d, size) => {
    const k = Math.min(1, d / (size * 0.6));
    return `translate3d(0,${d}px,0) scale(${(1 - 0.08 * k).toFixed(4)})`;
  };
  const cardRadius = d => `${Math.round(Math.min(1, d / 70) * (ios() ? 38 : 28))}px`;
  const underTf = f => `scale(${(0.92 + 0.08 * Math.min(1, f * 1.6)).toFixed(4)})`;
  function dragPaint(d) {
    const g = drag;
    const f = d / g.size;
    if (g.axis === 'y') {
      g.top.style.transform = cardTf(d, g.size);
      g.top.style.borderRadius = cardRadius(d);
      g.under.style.transform = underTf(f);
      g.under.style.borderRadius = ios() ? '38px' : '28px';
      g.under.style.overflow = 'hidden';
      g.dim.style.opacity = String(Math.max(0, 1 - f * 1.6));
      return;
    }
    g.parts.forEach(n => { n.style.transform = `translate3d(${d}px,0,0)`; });
    g.under.style.transform = `translate3d(${-g.size * 0.3 * (1 - f)}px,0,0)`;
    g.dim.style.opacity = String(1 - f);
  }
  function dragMove(d) {
    const g = drag;
    if (g.ending) return;
    d = Math.max(0, d);
    const now = Date.now();
    if (now > g.t) g.v = 0.8 * ((d - g.d) / (now - g.t)) + 0.2 * g.v;
    g.d = d;
    g.t = now;
    if (!g.frame) g.frame = requestAnimationFrame(() => {
      g.frame = 0;
      if (drag === g) dragPaint(g.d);
    });
  }
  function dragEnd(cancelled) {
    const g = drag;
    if (!g || g.ending) return;
    g.ending = true;
    cancelAnimationFrame(g.frame);
    dragPaint(g.d);
    // A finger that stopped before letting go isn't flicking any more.
    if (Date.now() - g.t > 90) g.v = 0;
    // The player card goes with a shorter pull than a page, like Apple Music.
    const commit = !cancelled && (g.axis === 'y'
      ? g.d > g.size * 0.25 || (g.v > 0.3 && g.d > 40)
      : g.d > g.size * 0.4 || (g.v > 0.45 && g.d > 24));
    const to = commit ? g.size : 0;
    const left = Math.abs(to - g.d) / g.size;
    const o = { duration: Math.max(160, Math.round((g.axis === 'x' ? 420 : 460) * left)), easing: 'cubic-bezier(.25, .8, .3, 1)', fill: 'forwards' };
    const tf = v => (g.axis === 'x' ? `translate3d(${v}px,0,0)` : cardTf(v, g.size));
    const list = [];
    try {
      g.parts.forEach(n => list.push(n.animate(g.axis === 'y'
        ? [{ transform: n.style.transform, borderRadius: cardRadius(g.d) }, { transform: tf(to), borderRadius: cardRadius(to) }]
        : [{ transform: n.style.transform || 'none' }, { transform: tf(to) }], o)));
      if (g.axis === 'y') list.push(g.under.animate([{ transform: g.under.style.transform || 'none' }, { transform: commit ? 'scale(1)' : underTf(0) }], o));
      if (g.axis === 'x') list.push(g.under.animate([{ transform: g.under.style.transform || 'none' }, { transform: commit ? 'translate3d(0,0,0)' : tf(-g.size * 0.3) }], o));
      list.push(g.dim.animate([{ opacity: g.dim.style.opacity || 1 }, { opacity: commit ? 0 : 1 }], o));
    } catch { /* old engine: snap */ }
    const finish = () => {
      if (drag !== g) return;
      drag = null;
      if (commit) {
        // The page underneath is already in place at full size: it becomes
        // the live page as it is, so nothing is redrawn when the card goes.
        list.forEach(x => { const t = x.effect && x.effect.target; if (t && (t === g.under || g.under.contains(t))) { try { x.cancel(); } catch { /* gone */ } } });
        g.under.style.transform = '';
        g.under.style.borderRadius = '';
        g.under.style.overflow = '';
        adopt = g.under;
        quiet = true;
        try { back(); } finally { quiet = false; }
        const used = adopt !== g.under;
        adopt = null;
        if (!used && S.on && shadow && shadow.getElementById('phone') === g.ph && g.under.isConnected) { g.under.remove(); render(true); }
        return;
      }
      g.under.remove();
      list.forEach(x => { try { x.cancel(); } catch { /* gone */ } });
      park(g.under);
      g.parts.forEach(n => { n.style.transform = ''; n.style.transformOrigin = ''; n.style.borderRadius = ''; n.style.overflow = ''; });
      if (g.sc) g.sc.style.overflowY = '';
      if (g.qs) g.qs.style.overflowY = '';
      g.top.classList.remove('txn', 'dragging');
      if (g.dirty) render(true);
    };
    if (list.length) Promise.all(list.map(x => x.finished)).then(finish, finish); else finish();
  }

  const PAGE_TABS = {
    podcasts: { param: 'section', options: [['discover', 'Discover'], ['library', 'Library'], ['downloads', 'Downloaded']] },
    dl: { param: 'segment', options: [['server', 'Server'], ['phone', 'This ' + phoneName()]] },
    watchlib: { param: 'kind', options: [['movie', 'Movies'], ['series', 'TV shows']] },
    read: { param: 'seg', options: [['books', 'Books'], ['manga', 'Manga'], ['audio', 'Audiobooks']] },
    activity: { param: 'activityTab', options: [['all', 'Everything'], ['req', 'Requests'], ['audit', 'Audit']] },
    history: { param: 'hist', options: [['done', 'Finished'], ['arch', 'Archived']] },
  };
  function pageTabOptions(r) {
    const options = PAGE_TABS[r].options;
    return r === 'activity' && !admin() ? options.filter(([key]) => key !== 'audit') : options;
  }
  function selectedPageTab(r, p) {
    const { param } = PAGE_TABS[r];
    const options = pageTabOptions(r);
    const selected = p?.[param] || '';
    return options.some(([key]) => key === selected) ? selected : options[0][0];
  }
  function pageTabs(r, p) {
    const options = pageTabOptions(r);
    const active = r === 'dl' && app()?.offlineMode ? 'phone' : selectedPageTab(r, p);
    const index = options.findIndex(([key]) => key === active);
    const label = { podcasts: 'Podcast tabs', read: 'Read collections', dl: 'Download location', watchlib: 'Watch library', activity: 'Activity tabs', history: 'Download history tabs', jam: 'Jam tabs' }[r];
    return `<div class="pageTabs" role="group" aria-label="${label}"><div class="${ios() ? 'seg' : 'cbg'}" style="--tab-count:${options.length};--tab-index:${index}">${ios() ? '<i class="pageTabMarker" aria-hidden="true"></i>' : ''}${options.map(([key, label]) =>
      `<button type="button" class="${key === active ? 'on' : ''}" aria-pressed="${key === active}"${act('pagetab:' + key)}>${label}</button>`).join('')}</div></div>`;
  }

  // Move only the collection content. The tabs and navigation stay in place
  // during a horizontal gesture, and the tabs travel with vertical scrolling.
  function pageStart(s, target, touchScrollTop) {
    const ph = shadow && shadow.getElementById('phone');
    const c = cur();
    const config = PAGE_TABS[c.r];
    if (!ph || !config || S.sheet || (c.r === 'dl' && app()?.offlineMode)) return false;
    const options = pageTabOptions(c.r);
    const index = options.findIndex(([key]) => key === selectedPageTab(c.r, c.p));
    const nextIndex = target ? options.findIndex(([key]) => key === target) : index + s;
    const k = options[nextIndex]?.[0];
    if (!k) return false;
    settleMotion();
    const sc = ph.querySelector('.app:not(.txo) > .scroll');
    const stage = sc?.querySelector('.pageStage');
    const track = stage?.querySelector('.pageTrack');
    const pane = track?.querySelector('.pagePane:not([inert])');
    if (!pane) return false;
    if (touchScrollTop != null) sc.scrollTop = touchScrollTop;
    const np = { ...c.p, [config.param]: k };
    const tabs = sc.querySelector('.pageTabs');
    const header = sc.parentElement.querySelector('.nav, .atb, .asb');
    const tabScroll = tabs.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - (header?.offsetHeight || 0);
    let nextScroll = Math.min(sc.scrollTop, Math.max(0, Math.round(tabScroll)));
    const size = stage.clientWidth || window.innerWidth;
    const minHeight = Math.max(160, sc.scrollTop + sc.clientHeight - stage.offsetTop);
    const keepPanes = ['read', 'dl', 'podcasts'].includes(c.r);
    const incoming = keepPanes ? track.querySelector(`[data-shelf="${k}"]`) : document.createElement('div');
    if (!incoming) return false;
    if (keepPanes) {
      const nextHeight = sc.scrollHeight - stage.offsetHeight + Math.max(160, incoming.offsetHeight);
      nextScroll = Math.min(nextScroll, Math.max(0, nextHeight - sc.clientHeight));
    } else {
      incoming.className = 'pagePane';
      try { incoming.innerHTML = R[c.r].body(np); } catch { return false; }
      track.appendChild(incoming);
    }
    incoming.classList.add('incoming');
    incoming.style.top = `${sc.scrollTop - nextScroll}px`;
    incoming.style.left = `${s * 100}%`;
    incoming.inert = true;
    stage.style.minHeight = `${minHeight}px`;
    track.classList.add('moving');
    if (touchScrollTop != null) sc.classList.add('pageSwipeLocked');
    drag = {
      axis: 'page', entry: c, keepPanes, s, np, sc, tabs, stage, track, pane, incoming, size, nextScroll,
      marker: tabs.querySelector('.pageTabMarker'), index, nextIndex,
      distance: 0, sampledAt: 0, speed: 0, frame: 0, animate: canAnimate(),
    };
    return true;
  }
  const pageTransform = (g, distance) => `translate3d(${-g.s * distance}px,0,0)`;
  const markerTransform = (g, distance) =>
    `translate3d(${100 * (g.index + (g.nextIndex - g.index) * distance / g.size)}%,0,0)`;
  function pageMove(dx, at) {
    const g = drag;
    if (g.ending) return;
    const distance = Math.max(0, Math.min(g.size, -g.s * dx));
    const elapsed = at - g.sampledAt;
    if (g.sampledAt && elapsed > 0) {
      g.speed = elapsed > 100 ? 0 : 0.65 * ((distance - g.distance) / elapsed) + 0.35 * g.speed;
    }
    g.distance = distance;
    g.sampledAt = at;
    if (!g.animate || g.frame) return;
    g.frame = requestAnimationFrame(() => {
      g.frame = 0;
      g.track.style.transform = pageTransform(g, g.distance);
      if (g.marker) g.marker.style.transform = markerTransform(g, g.distance);
    });
  }
  function pageEnd(cancelled, force, at = performance.now()) {
    const g = drag;
    if (!g || g.ending) return;
    g.ending = true;
    cancelAnimationFrame(g.frame);
    const speed = at - g.sampledAt < 90 ? g.speed : 0;
    const commit = force || (!cancelled && (g.distance > g.size * 0.28 || (speed > 0.38 && g.distance > 24)));
    const to = commit ? g.size : 0;
    const remaining = Math.abs(to - g.distance);
    const duration = Math.round(Math.max(120, Math.min(310, 100 + remaining * 0.52 - Math.min(1, Math.abs(speed)) * 34)));
    if (commit) {
      Array.from(g.tabs.querySelectorAll('button')).forEach((button, i) => {
        button.classList.toggle('on', i === g.nextIndex);
        button.setAttribute('aria-pressed', String(i === g.nextIndex));
      });
    }
    const animations = [];
    const finish = () => {
      if (drag !== g) return;
      drag = null;
      const current = cur() === g.entry;
      const accepted = commit && current;
      if (accepted) {
        cur().p = g.np;
        g.tabs.firstElementChild.style.setProperty('--tab-index', g.nextIndex);
        g.incoming.inert = false;
        if (g.keepPanes) {
          g.pane.inert = true;
          g.sc.parentElement._pk = pageKey(g.entry);
          if (g.entry.r === 'read') updateReadAdd(g.sc, g.np);
        } else g.pane.remove();
      } else if (!g.keepPanes) g.incoming.remove();
      g.incoming.classList.remove('incoming');
      g.incoming.removeAttribute('style');
      g.stage.style.minHeight = '';
      g.track.classList.remove('moving');
      g.sc.classList.remove('pageSwipeLocked');
      g.track.style.removeProperty('transform');
      g.marker?.style.removeProperty('transform');
      animations.forEach(animation => animation.cancel());
      if (accepted) {
        g.sc.scrollTop = g.nextScroll;
        cur().y = g.sc.scrollTop;
      }
      if (g.dirty || !current || accepted) render(current);
    };
    if (!g.animate || remaining < 1) { finish(); return; }
    const options = { duration, easing: 'cubic-bezier(.22,.78,.24,1)', fill: 'both' };
    try {
      const transform = g.track.style.transform || pageTransform(g, 0);
      animations.push(g.track.animate([{ transform }, { transform: pageTransform(g, to) }], options));
      if (g.marker) {
        const transform = g.marker.style.transform || markerTransform(g, 0);
        animations.push(g.marker.animate([{ transform }, { transform: markerTransform(g, to) }], options));
      }
    } catch { /* old engine: snap */ }
    if (animations.length) Promise.all(animations.map(animation => animation.finished)).then(finish, finish);
    else finish();
  }
  function pageTabGo(k) {
    const c = cur();
    const config = PAGE_TABS[c.r];
    if (drag || !config || (c.r === 'dl' && app()?.offlineMode)) return;
    const options = pageTabOptions(c.r);
    const next = options.findIndex(([key]) => key === k);
    const current = options.findIndex(([key]) => key === selectedPageTab(c.r, c.p));
    if (next < 0 || next === current) return;
    if ((c.r === 'read' || canAnimate()) && pageStart(Math.sign(next - current), k)) { pageEnd(false, true); return; }
    c.p = { ...c.p, [config.param]: k };
    c.y = 0;
    const sc = scroller();
    if (sc) sc.scrollTop = 0;
    render(true);
  }

  /* ---------- render ---------- */
  function appHTML(r, p) {
    const d = R[r] || R.home;
    const hero = typeof d.hero === 'function' ? d.hero(p) : d.hero;
    const root = !!d.root;
    let main;
    const musicLibrary = ['music', 'musiclib', 'album', 'playlist', 'podcasts', 'podcastshow', 'podcastdetail'].includes(r);
    const localKind = app()?.offlineMode && !musicLibrary && !d.imm && !['home', 'settings', 'account', 'youtube', 'offline', 'dl', 'bell'].includes(r) ? ({
      watch: 'video', music: 'music', read: 'read', search: 'all',
    })[S.tab] : '';
    try {
      if (localKind === 'read' && r === 'read') {
        const active = selectedPageTab(r, p);
        main = PAGE_TABS.read.options.map(([key]) =>
          `<div class="pagePane" data-shelf="${key}"${key === active ? '' : ' inert'}>${savedWorkspaceRows({ books: 'book', audio: 'audio', manga: 'manga' }[key])}</div>`).join('');
      } else if (localKind) {
        main = savedWorkspaceRows(r === 'watchlib' ? selectedPageTab(r, p) : localKind === 'read' ? 'all' : localKind);
        if (PAGE_TABS[r]) main = `<div class="pagePane">${main}</div>`;
      } else if (r === 'dl' && !app()?.offlineMode) {
        const active = selectedPageTab(r, p);
        main = PAGE_TABS.dl.options.map(([key]) =>
          `<div class="pagePane" data-shelf="${key}"${key === active ? '' : ' inert'}>${d.body({ ...p, segment: key })}</div>`).join('');
      } else if (r === 'read' || r === 'podcasts') {
        const active = selectedPageTab(r, p);
        // Keep the shelves mounted so the first move doesn't build and lay
        // out another library, and settling doesn't replace the artwork.
        main = PAGE_TABS[r].options.map(([key]) => {
          let content;
          try { content = d.body({ ...p, [PAGE_TABS[r].param]: key }); }
          catch (e) { console.error('[pm3]', r, key, e); content = errState(); }
          return `<div class="pagePane" data-shelf="${key}"${key === active ? '' : ' inert'}>${content}</div>`;
        }).join('');
      } else {
        main = d.body(p);
        if (PAGE_TABS[r]) main = `<div class="pagePane">${main}</div>`;
      }
    } catch (e) {
      console.error('[pm3]', r, e);
      main = errState();
    }
    const pullSyncing = r === 'home' ? S.homeSyncing : S.ui.podcastSyncing;
    const pull = (r === 'home' || r === 'podcasts')
      ? `<div class="homePull${pullSyncing ? ' syncing' : ''}" role="status"${pullSyncing ? '' : ' aria-hidden="true"'}><span>${pullSyncing ? SPIN : ic('retry')} ${pullSyncing ? 'Syncing…' : 'Release to sync'}</span></div>` : '';
    const update = !inAtriumIOS && app()?.updateAvailable
      ? `<div class="phone-update" role="status"><span>New Atrium version ready</span>${btn('Update', { act: 'appupdate', sm: 1 })}</div>` : '';
    if (PAGE_TABS[r]) main = pageTabs(r, p) + `<div class="pageStage"><div class="pageTrack">${main}</div></div>`;
    const large = typeof d.large === 'function' ? d.large(p) : d.large;
    const lt = ios() && large ? LT(large) : '';
    const imm = !!d.imm;
    const hideTabs = imm || d.noTabs || (!ios() && S.tab === 'search');
    const m = d.noMini ? '' : miniHTML();
    const fab = !ios() && root && (r === 'home' || r === 'watch')
      ? `<button class="fab${m ? ' up' : ''}"${go('dl')}>${ic('dl')}<span>Downloads</span>${downloadsBadge() ? `<span class="nb">${downloadsBadge()}</span>` : ''}</button>` : '';
    const cls = ['app', S.plat, theme(), 'g-' + S.glass, nativePad ? 'native-pad' : '', imm ? 'imm' : '', d.dark ? 'darkpage' : '', hero ? 'hero' : '', hideTabs ? 'notabs' : '', m ? 'hasmini' : '', ios() && standalone() ? 'pwa' : '', ios() && inAtriumIOS ? 'native-ios' : '', 'bare', d.cls || ''].filter(Boolean).join(' ');
    return `<div class="${cls}" data-r="${r}">` +
      `<div class="scroll"><div class="content">${pull}${update}${lt}${main}</div></div>` +
      (imm ? '' : ios() ? iosNav(r, p, d, root) : andHeader(r, p, d, root)) +
      m + fab + (hideTabs ? '' : tabbar()) +
      (S.sheet ? sheetHTML(S.sheet.n, S.sheet.p) : '') +
      (S.ui.jamConfirmation ? `<output class="jam-queue-confirmation" role="status">${esc(S.ui.jamConfirmation)}</output>` : '') +
      (S.toast ? toastHTML(S.toast) : r === 'dl' ? '' : downloadNoticeHTML()) + '</div>';
  }
  let renderQueued = false;
  function render(keep) {
    if (!S.on || !shadow) return;
    if (keep && (songSwipe || songSwipeSettling)) return;
    if (!keep && songSwipeSettling) clearSongSwipeSettlement();
    if (keep === true && (renderQueued || swipe?.home)) return;
    if (queueDrag?.active || queueSettling) { if (queueDrag) queueDrag.dirty = true; return; }
    // A finger is dragging the page: draw once it lets go.
    if (drag) { drag.dirty = true; return; }
    // Data that lands mid-slide waits for the slide (half a second at most)
    // instead of cutting it short.
    if (keep && running) { running.dirty = true; return; }
    const ph = shadow.getElementById('phone');
    if (keep && renderJamMembership(ph)) return;
    if (S.sheet) ph.querySelector('.app:not(.txo) > .shw.out')?.remove();
    const kind = keep ? null : takeMotion();
    settleMotion();
    const oldApp = kind ? ph.querySelector('.app') : null;
    const oldMini = ph.querySelector('.app:not(.txo) > [data-mini-key]');
    const oldSheet = !S.sheet ? ph.querySelector('.app:not(.txo) > .shw:not(.out)') : null;
    const oldTop = oldApp ? (oldApp.querySelector(':scope > .scroll') || {}).scrollTop || 0 : 0;
    const c = cur();
    if (scrub && (c.r !== 'nowplaying' || musicPlayer()?.openKey !== scrub.key || !scrub.el.isConnected)) {
      onScrubUp({ type: 'pointercancel', pointerId: scrub.id });
    }
    const old = scroller();
    const y = keep && old ? old.scrollTop : (c.y || 0);
    const shb = ph.querySelector('.shb');
    const sheetY = keep && shb ? shb.scrollTop : 0;
    const focused = shadow.activeElement && shadow.activeElement.matches('[data-search],[data-k]') ? shadow.activeElement : null;
    const fsel = focused ? (focused.dataset.k ? `[data-k="${focused.dataset.k}"]` : '[data-search]') : '';
    const sel = focused ? [focused.selectionStart, focused.selectionEnd] : null;
    const html = appHTML(c.r, c.p);
    // While someone is typing, swap the page around the text field instead of
    // replacing it: re-creating a focused input closes the phone keyboard.
    let kept = false;
    if (focused && !kind && ph.contains(focused)) {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const nf = tpl.content.querySelector(fsel);
      if (nf) kept = morphKeep(ph, tpl.content, focused, nf);
    }
    // A redraw of the same page (data arriving, a toast, a sheet) patches the
    // DOM instead of replacing it, so artwork that is already on screen isn't
    // thrown away and decoded again. Replacing it made the whole page flash.
    if (!kept && keep && !kind && ph.querySelector(`:scope > .app[data-r="${c.r}"]`)) {
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      morph(ph, tpl.content);
      kept = true;
    }
    // Coming back to a page: reuse its nodes (the one the finger dragged into
    // view, or the one parked when we left it) rather than rebuilding it.
    const back$ = !kept && (adopt || kind === 'pop' || kind === 'down');
    const reuse = !back$ ? null
      : adopt && adopt.isConnected && adopt._pk === pageKey(c) ? adopt
        : kind === 'pop' || kind === 'down' ? unpark(c) : null;
    adopt = null;
    if (reuse) { adoptPage(ph, reuse, html); kept = true; }
    if (!kept) ph.innerHTML = html;
    const live = ph.querySelector('.app:not(.txo)');
    if (live) {
      const mini = live.querySelector(':scope > [data-mini-key]');
      if (mini && oldMini && mini !== oldMini && mini.dataset.miniKey === oldMini.dataset.miniKey) {
        morph(oldMini, mini);
        mini.replaceWith(oldMini);
      }
      live._pk = pageKey(c);
      observeBookResultArt(live);
    }
    window.AtriumMusicMotion?.sync(ph, musicPlayer()?.openKey, c.r === 'nowplaying' && !!musicPlayer()?.active);
    shownSheet = S.sheet;
    shownToast = S.toast;
    if (kind && oldApp) playMotion(kind, ph, oldApp, oldTop);
    else if (oldSheet) sheetOut(ph, oldSheet);
    playMiniIn(ph);
    const sc = scroller();
    if (sc) {
      sc.scrollTop = y;
      const located = c.p.located && sc.querySelector('[data-located-song]');
      if (located && !c.locatedUntil) {
        sc.scrollTop += located.getBoundingClientRect().top - sc.getBoundingClientRect().top -
          (sc.clientHeight - located.offsetHeight) / 2;
        c.y = sc.scrollTop;
        c.locatedUntil = Date.now() + 1600;
        setTimeout(() => {
          if (cur() === c) scroller()?.querySelector('[data-located-song]')?.classList.remove('located-song');
        }, 1600);
      }
      if (located && c.locatedUntil > Date.now()) located.classList.add('located-song');
      const watchHero = live.matches(':is(.native-ios, .pwa).hero[data-r="watch"]');
      let lastFade;
      const syncScroll = () => {
        const top = sc.scrollTop;
        live.classList.toggle('scrolled', top > 24);
        live.classList.toggle('under-nav', top > 0);
        if (watchHero) {
          const progress = Math.max(0, Math.min(top / 64, 1));
          const fade = progress * progress * (3 - 2 * progress);
          if (fade !== lastFade) live.style.setProperty('--watch-edge-fade', fade);
          lastFade = fade;
        }
      };
      syncScroll();
      sc.onscroll = syncScroll;
    }
    const nb = ph.querySelector('.shb');
    if (nb) nb.scrollTop = sheetY;
    if (focused && !kept) {
      const inp = ph.querySelector(fsel);
      if (inp) { inp.focus({ preventScroll: true }); try { inp.setSelectionRange(sel[0], sel[1]); } catch { /* type=search */ } }
    }
    setThemeColor();
    npTick();
  }
  // Replace everything in `oldP` with `newP`'s nodes except the branch that
  // holds the focused input `keep`, which is updated in place. Returns false
  // (and leaves the caller to do a full replace) if the trees don't line up.
  function morphKeep(oldP, newP, keep, nk) {
    // Keep decoded covers as well as the keyboard when the field's DOM path
    // is unchanged. Replacing siblings made focused Search cards flicker.
    const path = (root, node) => {
      const steps = [];
      while (node && node !== root) {
        const parent = node.parentNode;
        if (!parent) return '';
        steps.push(node.nodeName + ':' + [...parent.childNodes].indexOf(node));
        node = parent;
      }
      return node === root ? steps.reverse().join('/') : '';
    };
    const oldPath = path(oldP, keep);
    if (oldPath && oldPath === path(newP, nk)) { morph(oldP, newP); return true; }
    const has = (n, x) => n === x || (n.contains && n.contains(x));
    const ho = [...oldP.childNodes].find(n => has(n, keep));
    const kids = [...newP.childNodes];
    const hn = kids.find(n => has(n, nk));
    if (!ho || !hn || ho.nodeName !== hn.nodeName) return false;
    if (ho !== keep && !morphKeep(ho, hn, keep, nk)) return false;
    [...oldP.childNodes].forEach(n => { if (n !== ho) n.remove(); });
    const i = kids.indexOf(hn);
    ho.before(...kids.slice(0, i));
    ho.after(...kids.slice(i + 1));
    [...ho.attributes].forEach(a => { if (!hn.hasAttribute(a.name)) ho.removeAttribute(a.name); });
    [...hn.attributes].forEach(a => { if (a.name !== 'value' && ho.getAttribute(a.name) !== a.value) ho.setAttribute(a.name, a.value); });
    return true;
  }
  // Make `oldP`'s children match `newP`'s, keeping every node that is still
  // the same kind of element. An image showing the same picture is left alone.
  function morph(oldP, newP) {
    const ok = [...oldP.childNodes].filter(node => !node.hasAttribute?.('data-music-art-ghost')), nk = [...newP.childNodes];
    nk.forEach((n, i) => {
      const o = ok[i];
      if (!o) { oldP.appendChild(n); return; }
      if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) { o.replaceWith(n); return; }
      if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
      if (o === scrub?.el || o === noticeSwipe?.el || settlingNotices.has(o)) return;
      if (o.hasAttribute('data-lyrics-panel') && n.hasAttribute('data-lyrics-panel')) return;
      if (o.nodeName === 'IMG') {
        const bookArt = n.dataset.bookResultArt;
        if (bookArt && bookArt === o.dataset.bookResultArt) return;
        const src = n.getAttribute('src');
        if (src && src === o.dataset.coverSource) return;
        const thumbnailChanged = o.classList.contains('lyricThumb') !== n.classList.contains('lyricThumb');
        if (o._nextPlayerArt && o._nextPlayerArt !== src) o._nextPlayerArt = null;
        if (!thumbnailChanged && src && src !== o.getAttribute('src') && src !== o.dataset.fail &&
            o.closest('.npart, .mini, .amini, .npmini')) {
          o._nextPlayerArt = src;
          const commit = () => {
            if (!o.isConnected || o._nextPlayerArt !== src) return;
            if (preload.classList.contains('nphd')) preload.classList.add('on');
            o._nextPlayerArt = null;
            o.replaceWith(preload);
          };
          // Images parsed inside <template> are inert and may be lazy. A
          // separate active-document image actually loads the next Jam's art.
          const preload = new Image();
          // Set fetch-affecting attributes before src: changing referrerpolicy
          // after loading starts a second request and discards decoded pixels.
          for (const attr of n.attributes) if (!['src', 'onload', 'onerror', 'loading'].includes(attr.name)) preload.setAttribute(attr.name, attr.value);
          preload.loading = 'eager';
          preload.decoding = 'async';
          preload.onload = commit;
          preload.onerror = () => { if (o._nextPlayerArt === src) o._nextPlayerArt = null; };
          preload.src = src;
          return;
        }
        if (thumbnailChanged || (src !== o.getAttribute('src') && src !== o.dataset.fail)) o.replaceWith(n);
        return;
      }
      // Details are user interaction state, not a server-rendered attribute.
      if (o.nodeName === 'DETAILS') n.open = o.open;
      [...o.attributes].forEach(a => { if (!n.hasAttribute(a.name)) o.removeAttribute(a.name); });
      [...n.attributes].forEach(a => { if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value); });
      if ((o.nodeName === 'INPUT' || o.nodeName === 'TEXTAREA') && o !== shadow.activeElement) o.value = n.value;
      morph(o, n);
    });
    ok.slice(nk.length).forEach(o => o.remove());
  }
  function focusSearch() {
    setTimeout(() => { const i = shadow && shadow.querySelector('[data-search]'); if (i && !S.q) i.focus(); }, 60);
  }
  function setThemeColor() {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) return;
    const dark = theme() === 'dark' || (R[cur().r] || {}).dark;
    const page = shadow?.querySelector('.app:not(.txo)');
    const fallback = ios() ? (dark ? '#000000' : '#ffffff') : (dark ? '#111418' : '#f8f9ff');
    const color = ios() && page ? getComputedStyle(page).backgroundColor : fallback;
    meta.content = color;
    if (host) host.style.backgroundColor = color;
    document.documentElement.style.backgroundColor = S.on ? color : '';
  }

  /* =====================================================================
     PAGES
     ===================================================================== */

  /* ---------- Home ---------- */
  function needsYou() {
    const d = val('dash');
    const list = (d && d.needs_review) || [];
    const alerts = (d && d.alerts) || [];
    const rows = [...alerts.slice(0, 3).map(a => row({ tile: ['warn', '#ff8d28'], t: a.title || 'Something needs a look', s: a.message || '', chev: 1, ...(a.target === 'storage' ? { act: 'nasreview', p: { message: a.message || '', id: a.id || '' } } : { go: 'dl' }) })),
      ...list.slice(0, 4).map(n => row({ tile: ['link', '#6155f5'], t: n.title || 'Download', s: n.message || 'Needs a quick check', chev: 1, ...(n.item && n.item.id ? { go: 'dlx', p: { id: n.item.id } } : { go: 'dl' }) }))];
    return group(rows, { h: 'Needs you', cls: 'needs' });
  }
  function keepReading() {
    const d = val('dash');
    const cont = ((d && d.continue_items) || []).filter(x => x.kind === 'manga' || x.kind === 'book');
    if (!cont.length) return '';
    return H('Keep reading', { go: 'read' }) + rail(cont.map((it, i) =>
      `<div class="bc"${B + act('opencont', { i })}><div class="bw">${img(it.kind === 'manga' ? mangaCover(it) : (it.cover_url || it.coverUrl), 'bci', it.title)}</div><div class="pt">${esc(it.title)}</div><div class="ps">${esc(it.subtitle || (it.kind === 'manga' ? 'Manga' : 'Book'))}</div></div>`).join(''), 'books');
  }
  const HOME_SOURCES = ['watchHome', 'dash', 'audio', 'naviAlbums', 'manga'];
  async function resyncHome() {
    if (S.homeSyncing) return;
    S.homeSyncing = true;
    render(true);
    try {
      if (!await app()?.syncServer()) {
        toast('Can’t reach Atrium', { ic: 'wifix' });
        return;
      }
      const results = await Promise.all(HOME_SOURCES.map(async key => {
        await D[key]?.p;
        if (D[key]) D[key].status = 'retry';
        const data = need(key, () => SOURCES[key](true));
        await data.p;
        return data.refreshSucceeded;
      }));
      if (results.includes(false)) toast('Some Home sections couldn’t refresh', { ic: 'warn' });
    } catch {
      toast('Couldn’t sync with Atrium', { ic: 'warn' });
    } finally {
      S.homeSyncing = false;
      render(true);
    }
  }
  R.home = {
    tab: 'home', root: true, large: 'Home', title: 'Home',
    body() {
      if (app()?.offlineMode) return empty({ ic: 'wifix', t: 'You’re offline', s: 'Pull down to reconnect or open the media saved on this device.',
        b: btn('Open downloads', { go: 'dl', p: { segment: 'phone' } }) });
      need('manga');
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
          h += `<div class="pad">${banner({ k: 'info', ic: 'phone', t: 'Add Atrium to your Home Screen', s: 'Tap Share, then Add to Home Screen. It opens full screen like an app.', b: btn('OK', { sm: 1, k: softK(), act: 'dismisshint' }) })}</div>`;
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
          return empty({ ic: 'tv', t: 'Nothing here yet', s: 'When something is added to Atrium, it shows up here. Start with a movie or show you want.', b: btn('Find something to watch', { go: 'find' }) });
        }
        return h;
      });
    },
  };
  function notificationRows(list) {
    return `<div class="phoneNoticeList">${list.map(note => {
      const icon = note.type === 'bad' || note.type === 'warn' ? 'warn' : note.type === 'ok' ? 'check' : 'bell';
      const route = note.route ? act('phone-notification-open', { id: note.id }) : '';
      const time = ago(note.time);
      const content = `${notificationArt(icon, note.thumb)}<span class="phoneNoticeCopy">
        <span class="phoneNoticeHeading"><strong>${esc(note.title || 'Update')}</strong>${time ? `<time>${esc(time)}</time>` : ''}</span>
        ${note.detail ? `<small>${esc(note.detail)}</small>` : ''}</span>`;
      const cls = ios() ? 'phoneNoticeCard phoneNoticeSurface glass' : 'phoneNoticeCard';
      const swipe = note.inboxKey ? ` data-inbox-notice="${esc(note.inboxKey)}"` : '';
      return route ? `<button type="button" class="${cls}"${swipe}${route}>${content}${ic('chev')}</button>` : `<article class="${cls}"${swipe}>${content}</article>`;
    }).join('')}</div>`;
  }
  const notificationTime = n => {
    const value = Number(n.time);
    return value ? (value > 1e12 ? value : value * 1000) : Date.parse(n.time) || 0;
  };
  const phoneNoticeKey = () => 'notifications-cleared:' + (API.cacheIdentity() || 'local');
  const inboxDismissKey = () => 'dismissed:' + phoneNoticeKey();
  const noticeSignature = n => JSON.stringify([n.title, n.detail]);
  function inboxNotes() {
    const local = (app()?.notifications || []).map(n => ({ ...n, inboxKey: 'local:' + n.id }));
    const server = items(val('notes')).map(n => ({
      title: n.title, detail: n.message, type: n.severity, time: n.ts || n.created_at,
      inboxKey: 'server:' + (n.id || JSON.stringify([n.ts || n.created_at, n.title, n.message])),
    }));
    return {local, server};
  }
  function dismissInboxNotice(key) {
    const {local, server} = inboxNotes();
    const found = [...local, ...server].find(note => note.inboxKey === key);
    if (!found) return;
    const dismissed = LS.get(inboxDismissKey(), []);
    const matches = server.filter(note => noticeSignature(note) === noticeSignature(found) &&
      Math.abs(notificationTime(note) - notificationTime(found)) < 60000);
    LS.set(inboxDismissKey(), [...new Set([...dismissed, key, ...matches.map(note => note.inboxKey)])].slice(-250));
    if (key.startsWith('local:')) {
      const a = app();
      a.notifications = a.notifications.filter(note => 'local:' + note.id !== key);
      a._saveNotifications?.();
    }
  }
  const settlingNotices = new WeakSet();
  let noticeSwipeAt = 0;

  function finishNoticeSwipe(e) {
    const gesture = noticeSwipe;
    noticeSwipe = null;
    if (!gesture.axis) return;
    noticeSwipeAt = Date.now();
    const { el, axis, position, at, size } = gesture;
    const flick = Math.abs(position) > 22 && Math.abs(position) / Math.max(1, noticeSwipeAt - at) > .48;
    const dismiss = e.type === 'touchend' && (Math.abs(position) >= Math.min(60, size * .22) || flick);
    const move = (n) => axis === 'x' ? n + 'px 0px' : '0px ' + n + 'px';
    const finish = () => {
      settlingNotices.delete(el);
      el.style.removeProperty('translate');
      el.style.removeProperty('opacity');
      if (!dismiss) return;
      if (el.hasAttribute('data-inbox-notice')) dismissInboxNotice(el.dataset.inboxNotice);
      else if (el.hasAttribute('data-download-notice')) dismissedDownloadNotices.add(el.dataset.downloadNotice);
      else if (S.toast === gesture.toast) { clearTimeout(toastTimer); S.toast = null; }
      render(true);
    };
    if (!canAnimate() || !el.isConnected) { finish(); return; }
    settlingNotices.add(el);
    const animation = el.animate([
      { translate: move(position), opacity: el.style.opacity || 1 },
      { translate: move(dismiss ? Math.sign(position) * (size + 38) : 0), opacity: dismiss ? 0 : 1 },
    ], { duration: dismiss ? 220 : 280, easing: EASE_IOS, fill: 'forwards' });
    const settle = () => { animation.cancel(); finish(); };
    animation.finished.then(settle, settle);
  }
  R.bell = {
    tab: 'any', large: 'Notifications', title: 'Notifications', cls: 'grouped',
    acts: () => [{ txt: 'Activity', go: 'activity' }],
    body() {
      if (!app()?.offlineMode) need('notes');
      const native = window.webkit?.messageHandlers?.atriumNotificationPermission;
      const permission = native ? app()?.nativeNotificationPermission
        : typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
      const permissionLabel = permission === 'default' ? 'Allow device notifications'
        : permission === 'denied' && native ? 'Notification settings' : '';
      const enable = permissionLabel ? `<div class="pad">${btn(permissionLabel, { act: 'phone-notification-permission' })}</div>` : '';
      const {local, server} = inboxNotes();
      const known = new Set(local.map(noticeSignature));
      const dismissed = new Set(LS.get(inboxDismissKey(), []));
      const clearedAt = LS.get(phoneNoticeKey(), -1);
      const list = [...local, ...server.filter(n => notificationTime(n) > clearedAt && !known.has(noticeSignature(n)))]
        .filter(n => !dismissed.has(n.inboxKey));
      if (list.length) return enable + `<div class="pad">${btn('Clear all', { act: 'phone-notification-clear', k: softK() })}</div>` + notificationRows(list.sort((a, b) => notificationTime(b) - notificationTime(a)).slice(0, 40));
      const emptyInbox = () => empty({ ic: 'bell', t: 'No notifications', s: 'Updates about downloads and your library appear here.' });
      return enable + (app()?.offlineMode ? emptyInbox() : gate(['notes'], 'list', 'notifications', emptyInbox));
    },
  };

  /* ---------- Watch ---------- */
  R.youtube = {
    tab: 'watch', title: 'YouTube', hideTitleAtTop: true,
    body: () => `<div class="pad"><pm-youtube${ios() ? ' ios' : ''}></pm-youtube></div>`,
  };
  R.watch = {
    tab: 'watch', root: true, title: 'Watch',
    large: () => R.watch.hero() ? '' : 'Watch',
    hero: () => !app()?.offlineMode && S.homeV === 'billboard' && ios() && !!val('watchHome')?.billboard,
    body() {
      const youtube = { l: 'YouTube', go: 'youtube' };
      const together = { l: 'Watch Together', act: 'watch-together' };
      if (!val('watchHome')) return chips([youtube, together], { cls: 'pad' }) + gate(['watchHome'], 'feed', 'Watch', () => '');
      return gate(['watchHome'], 'feed', 'Watch', () => {
        const w = val('watchHome') || {};
        if (w.configured === false) return chips([youtube, together], { cls: 'pad' }) + empty({ ic: 'tv', t: 'Jellyfin is not set up', s: 'Ask the admin to connect Jellyfin in Settings.' });
        const rows = w.rows || [];
        if (!rows.length) return chips([youtube, together], { cls: 'pad' }) + empty({ ic: 'tv', t: 'No movies or shows yet', s: 'Find something and Atrium will download it to your server and add it here.', b: btn('Find new', { go: 'find' }) });
        let h = '';
        if (S.homeV === 'billboard' && w.billboard) {
          const top = ((rows.find(x => x.key === 'top') || {}).items || []).filter(x => x.backdrop && x.id !== w.billboard.id);
          h += ios() ? billboard(w.billboard) : `<div class="cpad">${carousel([w.billboard, ...top])}</div>`;
        }
        h += chips([{ l: 'Movies', go: 'watchlib', p: { kind: 'movie' } }, { l: 'TV shows', go: 'watchlib', p: { kind: 'series' } }, { l: 'Find new', go: 'find' }, youtube, together], { cls: 'pad' });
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
    tab: 'watch', title: 'Library',
    acts: () => [{ ic: 'plus', go: 'find', l: 'Find movies and TV shows' }, { ic: 'sort', sheet: 'sort', l: 'Sort' }],
    body(p) {
      const kind = selectedPageTab('watchlib', p);
      const sort = ui('libsort', 'added');
      const key = `wlib:${kind}:${sort}`;
      need(key, () => API.watchLibrary({ type: kind, sort, limit: 120 }));
      // Load the other kind too, so a swipe slides in a ready list.
      const other = kind === 'series' ? 'movie' : 'series';
      need(`wlib:${other}:${sort}`, () => API.watchLibrary({ type: other, sort, limit: 120 }));
      return gate([key], 'grid', 'your library', () => {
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
  // TMDB's season list for a library series, so seasons that aren't
  // downloaded yet can be shown and fetched (same idea as the desktop Watch page).
  const normT = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  function seriesCatalog(id, t) {
    const key = 'wcat:' + id;
    if (!t || t.type !== 'series') return null;
    need(key, async () => {
      let tmdb = t.tmdb_id;
      const name = t.series_title || t.title;
      if (!tmdb && name) {
        const seeds = await API.torrentRecommendationSeeds(name, 6);
        const tv = (seeds.items || []).filter(r => r.type === 'tv' && r.tmdbId);
        const m = tv.find(r => normT(r.title) === normT(name) && (!t.year || +r.year === +t.year)) || tv.find(r => normT(r.title) === normT(name));
        tmdb = m && m.tmdbId;
      }
      if (!tmdb) return { tmdbId: null, seasons: [] };
      const d = await API.torrentMediaDetails('tv', tmdb);
      return { tmdbId: tmdb, seasons: (d.seasons || []).filter(x => +x.number > 0) };
    }, 600000);
    return val(key);
  }
  function tmdbSeason(tmdb, n) {
    if (!tmdb || !n) return null;
    const key = 'wsep:' + tmdb + ':' + n;
    need(key, () => API.torrentMediaSeasonDetails('tv', tmdb, n), 600000);
    return val(key);
  }
  // Library seasons merged with TMDB's. state: owned | partial | missing.
  function seasonRows(v, cat) {
    const rows = new Map();
    for (const s of v.seasons || []) {
      const n = Number(s.number != null ? s.number : -1);
      rows.set(n >= 0 ? 'n' + n : 'id' + s.id, { id: s.id, number: n, title: s.title || 'Season ' + s.number, owned: +s.count || 0, total: 0 });
    }
    for (const s of (cat && cat.seasons) || []) {
      const n = +s.number, aired = +s.airedEpisodeCount || 0, r = rows.get('n' + n);
      if (r) { r.total = aired; continue; }
      if (aired) rows.set('n' + n, { id: null, number: n, title: 'Season ' + n, owned: 0, total: aired });
    }
    return [...rows.values()].sort((a, b) => (a.number < 0 ? 999 : a.number) - (b.number < 0 ? 999 : b.number))
      .map(r => ({ ...r, state: !r.id ? 'missing' : (r.total && r.owned < r.total ? 'partial' : 'owned') }));
  }
  const nEp = n => `${n} episode${n === 1 ? '' : 's'}`;
  function seasonNote(r) {
    if (r.state === 'missing') return 'Not downloaded · ' + nEp(r.total);
    if (r.state === 'partial') return `${r.owned} of ${r.total} episodes`;
    return r.owned ? nEp(r.owned) : '';
  }
  const airedOnly = eps => { const today = new Date().toISOString().slice(0, 10); return (eps || []).filter(e => !e.airDate || e.airDate <= today); };
  function missingEp(e, t, id, n) {
    const meta = ['Not downloaded', e.airDate ? String(e.airDate).slice(0, 4) : ''].filter(Boolean).join(' · ');
    return `<div class="ep miss"${B + act('getseason', { id, n, e: e.number })}><div class="epi">${img(t.backdrop || t.poster, '', e.name)}<span class="epdl">${ic('get')}</span></div><div class="ept"><div class="r1">${esc(e.number + '. ' + (e.name || 'Episode ' + e.number))}</div><div class="r2 warn">${esc(meta)}</div>${e.overview ? `<p>${esc(e.overview.slice(0, 160))}</p>` : ''}</div></div>`;
  }
  R.title = {
    tab: 'watch', hero: true, kind: 'detail',
    title: p => { const v = val('witem:' + p.id + ':' + ui('season_' + p.id, '')); return (v && v.item && (v.item.series_title || v.item.title)) || ''; },
    acts: p => [{ ic: 'more', sheet: 'titlemore', p: { id: p.id }, l: 'More' }],
    body(p) {
      const season = ui('season_' + p.id, '');
      const key = 'witem:' + p.id + ':' + season;
      need(key, () => API.watchItem(p.id, season));
      need('offline', loadOffline, 15000);
      return gate([key], 'detail', 'this title', () => {
        const v = val(key) || {};
        const t = v.item || {};
        const series = t.type === 'series';
        const episodes = v.episodes || [];
        const target = series ? v.next_up || episodes.find(episode => !episode.played) || episodes[0] : t;
        const resume = target && target.progress_pct && !target.played;
        const label = series && target ? `${resume ? 'Resume' : 'Play'} ${target.code ? target.code.replace(' ', ', ') : ''}`.trim() : (resume ? 'Resume' : 'Play');
        let h = titleHero(t) + '<div class="dbody">';
        h += target ? btn(label, { full: 1, ic: 'play', act: 'playv', p: { id: target.id }, cls: 'big' }) : btn('No episodes yet', { full: 1, dis: 1, cls: 'big', k: softK() });
        if (resume && target.runtime_seconds) h += `<div class="dprog">${bar(target.progress_pct)}<span>${esc(fmtDur(target.runtime_seconds - target.position_seconds))} left</span></div>`;
        const ia = [
          [t.played ? 'ccheck' : 'check', t.played ? 'Watched' : 'Mark watched', 'played', { id: t.id, v: t.played ? 0 : 1 }],
          [t.favorite ? 'heart' : 'plus', t.favorite ? 'In My list' : 'My list', 'fav', { id: t.id, v: t.favorite ? 0 : 1 }],
          ['get', series ? 'Get seasons' : 'Other versions', 'gettitle', { id: p.id }],
          ...(series ? [] : [[offVideoSaved(t.id) ? 'ccheck' : 'phone', offBusyIds['video:' + t.id] ? 'Saving…' : (offVideoSaved(t.id) ? 'Saved' : 'Download'), 'vsave', { id: t.id }]]),
          ['more', 'More', null, null],
        ];
        h += `<div class="iacts">${ia.map(([i, l, a, pp]) => `<button class="ia"${a ? act(a, pp) : sh('titlemore', { id: p.id })}><span>${ic(i)}</span>${esc(l)}</button>`).join('')}</div>`;
        if (t.tagline) h += `<p class="ov"><b>${esc(t.tagline)}</b></p>`;
        if (t.overview) h += `<p class="ov">${esc(t.overview)}</p>`;
        h += `<div class="meta">${t.rating ? pill(t.rating) : ''}${t.quality ? pill(t.quality) : ''}${t.has_subtitles ? pill('CC') : ''}${t.score ? `<span class="score">${ic('star')} ${esc(Number(t.score).toFixed(1))}</span>` : ''}${t.runtime_seconds && !series ? `<span>${esc(fmtDur(t.runtime_seconds))}</span>` : ''}${series && v.seasons ? `<span>${v.seasons.length} season${v.seasons.length === 1 ? '' : 's'}</span>` : ''}</div></div>`;
        if (series) {
          const seasons = v.seasons || [];
          const cat = seriesCatalog(p.id, t);
          const rows = seasonRows(v, cat);
          const missing = rows.filter(r => r.state === 'missing');
          const ms = +ui('mseason_' + p.id, 0);
          const mrow = ms ? rows.find(r => r.number === ms && r.state === 'missing') : null;
          const curS = seasons.find(s => s.id === v.season_id) || seasons[0];
          const curRow = mrow || rows.find(r => r.id && curS && r.id === curS.id);
          const sNum = mrow ? ms : Number((curS && curS.number) || 0);
          const tm = cat && cat.tmdbId;
          const picker = ios()
            ? `<button class="smenu"${sh('seasons', { id: p.id })}>${esc(mrow ? mrow.title : (curS && curS.title) || 'Season')} ${ic('updown')}</button>`
            : `<div class="tabs">${rows.map(r => r.id
              ? `<button class="${!mrow && r.id === v.season_id ? 'on' : ''}"${act('season', { id: p.id, s: r.id })}>${esc(r.title)}</button>`
              : `<button class="miss${mrow && r.number === ms ? ' on' : ''}"${act('mseason', { id: p.id, n: r.number })}>${esc(r.title)}</button>`).join('')}</div>`;
          const note = curRow ? seasonNote(curRow) : '';
          const tsd = tmdbSeason(tm, sNum);
          let eps;
          if (mrow) {
            const aired = airedOnly(tsd && tsd.episodes);
            h += `<div class="pad">${picker}</div><div class="count warn">${esc(note)}</div>`;
            h += `<div class="pad">${btn('Download season ' + ms, { full: 1, ic: 'get', act: 'getseason', p: { id: p.id, n: ms } })}</div>`;
            eps = tsd ? aired.map(e => missingEp(e, t, p.id, ms)).join('') : skel('list');
            h += `<div class="eps">${eps}</div>`;
          } else {
            const have = new Set((v.episodes || []).map(e => Number(e.episode)));
            const gaps = airedOnly(tsd && tsd.episodes).filter(e => !have.has(Number(e.number)));
            const list = (v.episodes || []).map(e => {
              const pr = e.played ? 100 : pct(e.progress_pct);
              const meta = [e.runtime_seconds ? fmtDur(e.runtime_seconds) : '', e.played ? 'Watched' : ''].filter(Boolean).join(' · ');
              const saved = offVideoSaved(e.id), busy = offBusyIds['video:' + e.id];
              const dlb = `<button class="ib sm epsave${saved ? ' on' : ''}"${act('vsave', { id: e.id })} aria-label="${saved ? 'Saved on this device' : 'Download'}">${busy ? '<span class="spin sm">' + '<i></i>'.repeat(8) + '</span>' : ic(saved ? 'ccheck' : 'get')}</button>`;
              return [Number(e.episode) || 0, `<div class="ep"${B + act('playv', { id: e.id }) + hold('epmore', { id: e.id })}><div class="epi">${img(e.thumb || e.backdrop || t.backdrop, '', e.title)}${pr ? bar(pr) : ''}</div><div class="ept"><div class="r1">${esc(e.episode != null ? e.episode + '. ' : '')}${esc(e.title)}</div><div class="r2">${esc([meta, saved ? 'On this ' + phoneName() : ''].filter(Boolean).join(' · '))}</div>${e.overview ? `<p>${esc(e.overview.slice(0, 160))}</p>` : ''}</div>${dlb}</div>`];
            }).concat(gaps.map(e => [Number(e.number), missingEp(e, t, p.id, sNum)])).sort((a, b) => a[0] - b[0]).map(x => x[1]).join('');
            eps = list;
            if (seasons.length) {
              h += `<div class="pad">${picker}</div>`;
              if (gaps.length) h += `<div class="count">${esc(note)}</div><div class="pad">${btn(`Get ${gaps.length} missing episode${gaps.length === 1 ? '' : 's'}`, { full: 1, k: softK(), ic: 'get', act: 'getseason', p: { id: p.id, n: sNum } })}</div>`;
              h += `<div class="eps">${eps || empty({ ic: 'tv', t: 'No episodes in this season yet' })}</div>`;
            }
          }
          h += missing.length
            ? group([row({ icon: 'get', t: missing.length === 1 ? `Download ${missing[0].title}` : `Download ${missing.length} missing seasons`, s: missing.length === 1 ? seasonNote(missing[0]) : missing.map(r => 'S' + r.number).join(', ') + ' aren\'t in your library', chev: 1, act: missing.length === 1 ? 'getseason' : 'mseason', p: { id: p.id, n: missing[0].number } })])
            : group([row({ icon: 'get', t: 'Get missing seasons', s: 'Find releases for seasons you don\'t have yet', chev: 1, act: 'gettitle', p: { id: p.id } })]);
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
      if (API.naviSearch) need('nav-search:' + q.trim(), () => API.naviSearch(q.trim()));
      need('books');
      need('audio');
      need('manga');
      render(true);
    }, 280);
  }
  const has = (s, q) => String(s || '').toLowerCase().includes(q);
  // Cover art for the Browse tiles, taken from what's already in the library.
  // A tile keeps its gradient until its source loads, or if it has no art.
  function browseArt() {
    ['watchHome', 'naviAlbums', 'books', 'audio', 'manga'].forEach(k => need(k));
    const w = val('watchHome') || {};
    const all = (w.rows || []).flatMap(r => r.items || []);
    const wide = it => it && (it.backdrop || it.thumb || it.poster);
    const movie = all.find(it => it.type === 'movie' && it.backdrop) || all.find(it => it.type === 'movie');
    const tv = all.find(it => it.type !== 'movie' && it.backdrop) || all.find(it => it.type !== 'movie');
    const first = (list, fn) => { for (const x of list) { const u = fn(x); if (u) return u; } return ''; };
    return {
      movie: wide(movie) || '', tv: wide(tv) || '',
      music: first(items(val('naviAlbums')), naviCover),
      book: first(items(val('books')), bookCover),
      audio: first(items(val('audio')), bookCover),
      manga: first(items(val('manga')), mangaCover),
    };
  }
  R.search = {
    tab: 'search', root: true, large: 'Search', title: 'Search', noMini: true,
    body() {
      const q = S.q.trim();
      if (!q) {
        const art = browseArt();
        const tiles = [['Movies', 'watchlib', { kind: 'movie' }, 'film', art.movie], ['TV shows', 'watchlib', { kind: 'series' }, 'tv', art.tv], ['Music', 'music', null, 'note', art.music], ['Books', 'read', { seg: 'books' }, 'book', art.book], ['Audiobooks', 'read', { seg: 'audio' }, 'lyrics', art.audio], ['Manga', 'read', { seg: 'manga' }, 'manga', art.manga]];
        const recent = LS.get('recent', []);
        return (recent.length ? group(recent.slice(0, 5).map(r => row({ icon: 'clock', t: r, act: 'q:' + r })), { h: 'Recent' }) : '') +
          H('Browse') + `<div class="tiles">${tiles.map(([l, r, pp, i, src]) => `<div class="tl tli${src ? ' art' : ''}" style="${fallbackArt(l)}"${B + go(r, pp)}>${src ? img(src, 'tla', l) : ''}${ic(i)}<b>${esc(l)}</b></div>`).join('')}</div>`;
      }
      const lq = q.toLowerCase();
      const small = (l, o) => btn(l, Object.assign({ sm: 1, k: softK() }, o));
      let h = '';
      const wkey = 'wsearch:' + q;
      const w = D[wkey];
      const watch = (w && w.status === 'ok' && w.v && w.v.items) || [];
      const localSongs = items(val('naviSongs')).filter(s => has(s.title, lq) || has(s.artist, lq) || has(s.album, lq));
      const remoteSongs = items(val('nav-search:' + q));
      const songs = [...new Map([...remoteSongs, ...localSongs].filter(s => s.id).map(s => [String(s.id), s])).values()].slice(0, 6);
      LISTS.search = songs;
      const books = items(val('books')).map((b, i) => [b, i]).filter(([b]) => has(b.title, lq) || has(b.author, lq)).slice(0, 4);
      const audio = items(val('audio')).map((b, i) => [b, i]).filter(([b]) => has(audioTitle(b), lq) || has(audioAuthor(b), lq)).slice(0, 4);
      const manga = items(val('manga')).map((m, i) => [m, i]).filter(([m]) => has(m.title, lq)).slice(0, 4);
      const lib = [
        ...watch.map(it => row({ img: it.poster, imgc: 'po', t: it.series_title || it.title, s: [watchKind(it), it.year].filter(Boolean).join(' · '), go: 'title', p: { id: it.id }, right: small('Play', { act: 'playv', p: { id: it.id } }) })),
        ...books.map(([b, i]) => row({ img: bookCover(b), imgc: 'po', t: b.title, s: ['Book', b.author].filter(Boolean).join(' · '), act: 'openbook', p: { i } })),
        ...audio.map(([b, i]) => row({ img: bookCover(b), imgc: 'sq', t: audioTitle(b), s: ['Audiobook', audioAuthor(b)].filter(Boolean).join(' · '), go: 'abook', p: { i } })),
        ...manga.map(([m, i]) => row({ img: mangaCover(m), imgc: 'po', t: m.title, s: 'Manga' + (m.current_chapter ? ` · Chapter ${m.current_chapter}` : ''), act: 'openmanga', p: { i } })),
      ];
      if (w && w.status === 'loading' && !lib.length) h += skel('list');
      else h += group(lib, { h: 'In your library' });
      if (songs.length) h += group(songs.map(s => {
        const key = 'search-song:' + s.id;
        LISTS[key] = [s];
        return songRow(s, 0, key, { action: 'playsearch' });
      }), { h: 'Songs' });
      h += group([
        row({ tile: ['film', '#ff8d28'], t: `Movies & TV: “${q}”`, s: 'Search downloads from PirateBay, 1337x and Nyaa', chev: 1, act: 'findtorrent', p: { q } }),
        row({ tile: ['note', '#ff2d55'], t: `Music: “${q}”`, s: 'Request songs or albums', chev: 1, act: 'findmusic', p: { q } }),
        row({ tile: ['book', '#34c759'], t: `Books: “${q}”`, s: 'Find ebooks to download or send to your e-reader', chev: 1, act: 'findbooks', p: { q } }),
        row({ tile: ['lyrics', '#ff8d28'], t: `Audiobooks: “${q}”`, s: 'Search AudioBookBay and add to your Audiobooks', chev: 1, act: 'findaudio', p: { q } }),
        row({ tile: ['manga', '#6155f5'], t: `Manga: “${q}”`, s: 'Search manga sources', chev: 1, act: 'findmanga', p: { q } }),
      ], { h: 'Get something new' });
      return h;
    },
  };

  /* ---------- Music ---------- */
  function offlineSongs(includeShared = false) {
    return offRows().filter(row => row.k === 'music' && (includeShared || !row.item.sharedPlaylistId)).map(({ item, art }) => ({
      ...item, id: String(item.track_id || item.id).replace(/^music:/, ''), coverUrl: art, offline: item,
    }));
  }
  function songsByAlbum(songs = items(val('naviSongs'))) {
    const map = new Map();
    const known = new Map(songs.filter(s => s.albumId).map(s => [JSON.stringify([s.album, s.albumArtist || s.artist]), s.albumId]));
    for (const s of songs) {
      const album = API.musicAlbumName(s.album);
      const label = JSON.stringify([album, s.albumArtist || s.artist]);
      const k = album && (s.albumId || known.get(label) || (s.offline ? label : album));
      if (!k) continue;
      if (!map.has(k)) map.set(k, { id: k, name: album, artist: s.albumArtist || s.artist, coverArt: s.coverArt, year: s.year, songs: [], offline: !!s.offline });
      const group = map.get(k);
      if (!group.coverUrl && s.coverUrl) group.coverUrl = s.coverUrl;
      group.songs.push(s);
    }
    for (const a of map.values()) a.songs.sort((x, y) => ((Number(x.disc) || 0) - (Number(y.disc) || 0)) || ((Number(x.track) || 0) - (Number(y.track) || 0)));
    return map;
  }
  function offlinePlaylists() {
    const owner = API.cacheIdentity();
    if (!owner) return [];
    const songs = new Map(offlineSongs(true).map(song => [song.id, song]));
    let index;
    try { index = JSON.parse(localStorage.getItem('pimedia.saved-playlists:' + owner) || '[]'); }
    catch { return []; }
    return (Array.isArray(index) ? index : []).filter(item => Array.isArray(item?.tracks)).map(item => {
      const tracks = item.tracks.map(id => songs.get(String(id))).filter(Boolean);
      return { ...item, tracks, songCount: tracks.length, coverUrls: [...new Set(tracks.map(naviCover).filter(Boolean))] };
    }).filter(item => item.songCount);
  }
  const songSaveButton = (s, k, i) => {
    if (s.offline || (D.offline?.status !== 'ok' && !offSongChanges.has(offlineSongId(s.id)))) return '';
    if (offSongExits.has(offlineSongId(s.id))) {
      return `<span class="ib sm song-save is-saved" aria-hidden="true">${ic('get')}</span>`;
    }
    if (offSongSaved(s)) return '';
    return `<button type="button" class="ib sm song-save"${act('songsave', { k, i })} aria-label="Save offline"${offBusyIds['music:' + s.id] ? ' disabled' : ''}>${ic('get')}</button>`;
  };
  const songTitle = title => API.musicSongTitle?.(title) ?? title;
  function songRow(s, i, listKey, o = {}) {
    const more = s.offline ? '' : `<button class="ib sm"${sh('trackmore', { k: listKey, i })} aria-label="More">${ic(ios() ? 'more' : 'morev')}</button>`;
    return row({ cls: 'song-swipe', img: naviCover(s), imgc: 'sq', t: songTitle(s.title) || 'Song', s: o.s || [s.artist, API.musicAlbumName(s.album)].filter(Boolean).join(' · '), act: o.action || 'playlist', p: { k: listKey, i }, hold: s.offline ? '' : 'trackmore', located: o.located,
      right: songSaveButton(s, listKey, i) + more });
  }
  function saveCollectionButton(songs, key, title, { partial = false, all = false } = {}) {
    if (D.offline?.status !== 'ok' || app()?.offlineMode || !songs.length || (!partial && songs.every(offSongSaved))) return '';
    return btn(all ? 'Save all' : 'Save offline', { k: softK(), ic: 'dl', aria: all ? 'Save all songs offline' : 'Save offline',
      act: 'songsaveall', p: { k: key, title } });
  }
  // Song lists rendered on screen, so a tap can play the list in order.
  const LISTS = {};
  // Music requests use the same row on Downloads, Music and Your requests:
  // live progress while downloading, pause/resume, cancel, retry, album art.
  const mreqId = x => x.request_id || x.id || '';
  const mreqSt = x => String(x.status || '').toUpperCase();
  const mreqDone = x => /IMPORTED|DONE|COMPLETE/.test(mreqSt(x));
  const mreqFailed = x => /FAILED|RETRY_LATER/.test(mreqSt(x));
  const mreqActive = x => ['PROCESSING', 'QUEUED', 'PAUSED'].includes(mreqSt(x));
  const mreqTs = x => Number(x.updated_at || x.created_at || 0);
  const isCsvImport = x => x?.sourceType === 'csv' || String(mreqId(x || {})).startsWith('csv_');
  function musicDownloadStatus(x) {
    const count = x.csvTrackTotal > 0 && x.csvTrackIndex > 0 ? 'Track ' + x.csvTrackIndex + ' of ' + x.csvTrackTotal : '';
    const phase = ({ matching: 'Finding a match', downloading: 'Downloading', converting: 'Converting audio', importing: 'Finishing playlist' })[x.downloadStatus];
    return [count, x.downloadStatus === 'cancelled' ? 'Cancelled' : mreqSt(x) === 'PAUSED' ? 'Paused' : mreqSt(x) === 'QUEUED' ? 'Waiting to start' :
      mreqDone(x) ? (isCsvImport(x) ? 'Import finished' : 'Added to Music') : mreqFailed(x) ? 'Needs attention' : phase || 'Preparing download'].filter(Boolean).join(' · ');
  }
  function mreqArt(x) {
    if (isCsvImport(x)) return x.csvTrackArtwork
      ? { img: x.csvTrackArtwork, imgc: 'sq', alt: x.csvTrack || '' }
      : { tile: ['queue', '#ff2d55'] };
    const yt = x.youtube_id ? `https://i.ytimg.com/vi/${encodeURIComponent(x.youtube_id)}/mqdefault.jpg` : '';
    const title = x.track || x.title || x.requested_name || '';
    if (mreqDone(x) && mreqId(x)) {
      return { img: API.downloadCoverUrl({ kind: 'music', id: mreqId(x), title,
        artist: x.artist || '', url: x.url || x.sourceUrl || '' }), imgc: 'sq', alt: songTitle(title) };
    }
    return songImg({ ...x, provider: x.provider || 'youtube', clean_title: title, artist: x.artist || '', thumbnail: yt });
  }
  function mreqRow(x) {
    const st = mreqSt(x), id = mreqId(x);
    const pct = Math.max(0, Math.min(100, Math.round(Number(x.downloadPercent || 0))));
    const title = songTitle(x.track || x.title || x.requested_name) || 'Song';
    const by = x.artist && !String(title).toLowerCase().includes(String(x.artist).toLowerCase()) ? x.artist : '';
    const s = isCsvImport(x) ? [musicDownloadStatus(x), x.csvReviewCount ? x.csvReviewCount + ' to review' : ''].filter(Boolean).join(' · ') : st === 'PROCESSING' ? [by, x.downloadStatus === 'converting' ? 'Adding to Music' : pct ? `${pct}%` : 'Starting'].filter(Boolean).join(' · ')
      : st === 'QUEUED' ? [by, 'Waiting'].filter(Boolean).join(' · ')
      : st === 'PAUSED' ? [by, 'Paused'].filter(Boolean).join(' · ')
      : mreqDone(x) ? [by, 'Added to Music', ago(mreqTs(x))].filter(Boolean).join(' · ')
      : [by, x.message || 'Failed'].filter(Boolean).join(' · ');
    const xBtn = (aria, a) => btn('', { sm: 1, k: softK(), cls: 'icon', ic: 'x', aria, act: a, p: { id } });
    let right = '';
    if (mreqActive(x)) {
      const paused = st === 'PAUSED';
      right = `<span class="mreqacts"><button class="ib sm tqpz${paused ? ' on' : ''}"${act('mpause', { id, op: paused ? 'resume' : 'pause' })} aria-label="${paused ? 'Resume' : 'Pause'} ${esc(title)}">${ic(paused ? 'play' : 'pause')}</button>${xBtn('Cancel ' + title, 'mcancel')}</span>`;
    } else if (mreqFailed(x)) {
      right = `<span class="mreqacts">${btn('Retry', { sm: 1, k: softK(), act: 'mretry', p: { id } })}${xBtn('Remove this request', 'mremove')}</span>`;
    } else if (mreqDone(x)) right = pill('Added', 'ok');
    const bar$ = st === 'PROCESSING' ? bar(pct || 3, { wavy: 1 }) : st === 'PAUSED' ? bar(pct) : '';
    return row({ ...mreqArt(x), t: title, s, x: bar$, right: isCsvImport(x) && !mreqActive(x) && x.csvReviewCount
      ? pill('Review', 'warn') : right, sheet: 'musicdownload', p: { id } });
  }
  // Everything in the music queue that hasn't been archived, newest first.
  function mreqAll() {
    const q = val('musicQueue') || {};
    const list = [...(q.processing ? [q.processing] : []), ...(q.queued || []), ...(q.history || [])];
    const byId = new Map();
    for (const item of [...(store('queue')?.musicItems || []), ...list]) {
      const id = mreqId(item);
      if (id && (!byId.has(id) || mreqTs(item) >= mreqTs(byId.get(id)))) byId.set(id, item);
    }
    return [...byId.values()].filter(x => !x.archived);
  }
  function musicRequests(limit = 4) {
    const all = mreqAll();
    const live = all.filter(mreqActive);
    const rest = all.filter(x => !mreqActive(x)).sort((a, b) => mreqTs(b) - mreqTs(a));
    return [...live, ...rest].slice(0, Math.max(limit, live.length)).map(mreqRow);
  }
  R.music = {
    tab: 'music', root: true, large: 'Music', title: 'Music',
    body() {
      const offline = app()?.offlineMode;
      const actions = group([row({ tile: ['plus', '#ff2d55'], t: 'Request music', s: 'Find a song or album and add it to your library', chev: 1, act: 'musicreq' }), row({ tile: ['sparkle', '#6155f5'], t: 'Made for you', s: 'New songs you don’t have yet, from what you play', chev: 1, go: 'discover' })]);
      const lib = [['queue', 'Playlists', 'playlists'], ['grid', 'Albums', 'albums'], ['note', 'Songs', 'songs'], ['heart', 'Favourites', 'favorites'], ['get', 'Downloaded', 'downloaded']];
      lib.push(['mic', 'Podcasts', 'podcasts']);
      const shortcut = k => k === 'podcasts' ? { go: 'podcasts', p: offline ? { section: 'downloads' } : {} } : { go: 'musiclib', p: { kind: k } };
      const shortcuts = ios()
        ? group(lib.map(([i, t, k]) => row({ icon: i, t, chev: 1, ...shortcut(k) })), { cls: 'tintic' })
        : chips(lib.map(([, t, k]) => ({ l: t, ...shortcut(k) })), { cls: 'pad' });
      if (offline) {
        need('offline');
        return shortcuts + gate(['offline'], 'feed', 'downloaded music', () => {
          const albums = [...songsByAlbum(offlineSongs()).values()].slice(0, 8);
          return albums.length ? H('Downloaded albums') + `<div class="grid2">${albums.map(albumCard).join('')}</div>` : '';
        });
      }
      need('musicQueue', null, 15000);
      need('naviPlaylists');
      return shortcuts + gate(['naviAlbums'], 'feed', 'Music', () => {
        const albums = items(val('naviAlbums'));
        const recent = albums.length
          ? H('Recently added', { go: 'musiclib', p: { kind: 'albums' } }) + `<div class="grid2">${albums.slice(0, 8).map(albumCard).join('')}</div>`
          : empty({ ic: 'note', t: 'No music yet', s: 'Ask for a song and Atrium finds it, downloads it and adds it here.', b: btn('Request music', { act: 'musicreq' }) });
        const req = musicRequests();
        return recent + (req.length ? H('Your requests', { go: 'musicreqs' }) + group(req) : '');
      }) + actions;
    },
  };
  const playlistCanEdit = playlist => playlist?.can_edit === true || playlist?.is_owner === true;
  const playlistArt = new Map();
  function phonePlaylistArtwork(item) {
    const artist = String(item.artist?.name || '').trim();
    const title = String(item.track?.name || '').trim();
    const album = String(item.album?.name || '').trim();
    if (!artist || !title) return '';
    const key = `${artist.toLowerCase()}|${(album || title).toLowerCase()}`;
    if (playlistArt.has(key)) return playlistArt.get(key) || '';
    playlistArt.set(key, '');
    API.musicArtworkSearch(`${artist} ${album || title}`, 5).then(data => {
      const match = (data.items || []).find(row => row.artist?.toLowerCase() === artist.toLowerCase() &&
        (row.album || row.title || '').toLowerCase() === (album || title).toLowerCase());
      playlistArt.set(key, match?.imageUrl || match?.thumbUrl || '');
      if (S.on && cur().r === 'playlist') render(true);
    }).catch(() => {});
    return '';
  }
  function playlistCoverTiles(playlist) {
    return playlist.sharedPlaylistId
      ? (playlist.coverArts || []).map(id => API.naviCoverUrl(id, playlist.sharedPlaylistId))
      : playlist.coverUrls || [];
  }
  R.musiclib = {
    tab: 'music', kind: 'list',
    large: p => ({ playlists: 'Playlists', albums: 'Albums', songs: 'Songs', favorites: 'Favourites', downloaded: 'Downloaded' })[p.kind || 'albums'],
    title: p => ({ playlists: 'Playlists', albums: 'Albums', songs: 'Songs', favorites: 'Favourites', downloaded: 'Downloaded' })[p.kind || 'albums'],
    body(p) {
      const k = p.kind || 'albums';
      if (k === 'downloaded') return savedWorkspaceRows('music', { removable: true });
      const offline = app()?.offlineMode;
      need('offline');
      if (k === 'playlists') {
        return gate([offline ? 'offline' : 'naviPlaylists'], 'list', 'playlists', () => {
          const list = offline ? offlinePlaylists() : items(val('naviPlaylists'));
          if (offline && !list.length) return empty({ ic: 'queue', t: 'No downloaded playlists', s: 'Save songs from a playlist while connected.' });
          const playlistRow = pl => {
            const editable = !offline && playlistCanEdit(pl);
            const params = { id: pl.id, name: pl.name, public: !!pl.public };
            return row({ lead: `<span class="mosaic">${mosaicArt(playlistCoverTiles(pl))}</span>`, t: pl.name,
              s: [`${pl.songCount || 0} songs`, editable ? (pl.public ? 'Public' : 'Private') : pl.owner].filter(Boolean).join(' · '),
              chev: 1, go: 'playlist', p: params, hold: editable ? 'plmore' : '', hp: params });
          };
          if (offline) return group(list.map(playlistRow), { cls: 'flushl' });
          const own = list.filter(playlistCanEdit).map(playlistRow);
          own.push(row({ lead: `<span class="ntile big">${ic('plus')}</span>`, t: 'New or imported playlist', s: 'Start one, or import from Spotify or a CSV file', chev: 1, sheet: 'plnew' }));
          const shared = list.filter(pl => pl.public && !playlistCanEdit(pl)).map(playlistRow);
          return group(own, { h: 'Your playlists', cls: 'flushl' }) + group(shared, { h: 'Shared playlists', cls: 'flushl' });
        });
      }
      return gate([offline ? 'offline' : 'naviSongs'], k === 'albums' ? 'grid' : 'list', 'your music', () => {
        const library = offline ? offlineSongs() : items(val('naviSongs'));
        if (k === 'albums') {
          const albums = [...songsByAlbum(library).values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
          if (!albums.length) return empty({ ic: 'note', t: 'No albums yet', s: 'Music you add shows up here.' });
          return `<div class="count">${albums.length} albums</div><div class="grid2">${albums.map(albumCard).join('')}</div>`;
        }
        const located = p.located;
        const songs = k === 'favorites' ? library.filter(song => !!song.starred) : library.slice();
        if (located && !offline && !songs.some(song => String(song.id) === String(located.id))) songs.push(located);
        songs.sort((a, b) => String(a.title).localeCompare(String(b.title)));
        LISTS.all = songs;
        if (!songs.length) return empty({ ic: 'note', t: k === 'favorites' ? 'No favourites yet' : 'No songs yet', s: k === 'favorites' ? 'Open a song menu and tap Add to favourites.' : 'Music you add shows up here.' });
        const catalog = val('naviSongs');
        const partial = Boolean(catalog?.partial || catalog?.total > songs.length);
        const locatedIndex = located ? songs.findIndex(song => String(song.id) === String(located.id)) : -1;
        const shown = ui('songsMore', 0) ? songs.length : Math.max(200, locatedIndex + 5);
        return `<div class="pad songs-actions">${btn('Shuffle all', { k: softK(), ic: 'shuffle', act: 'shuffle', p: { k: 'all' } })}${saveCollectionButton(songs, 'all', 'Music library', { partial, all: true })}</div>` +
          group(songs.slice(0, shown).map((s, i) => songRow(s, i, 'all', { located: i === locatedIndex })), { cls: 'flushl' }) +
          (songs.length > shown ? `<div class="pad">${btn(`Show all ${songs.length} songs`, { k: softK(), full: 1, act: 'ui:songsMore:1' })}</div>` : '');
      });
    },
  };
  R.album = {
    tab: 'music', kind: 'detail', title: p => p.name || 'Album',
    body(p) {
      const offline = app()?.offlineMode;
      need('offline');
      return gate([offline ? 'offline' : 'naviSongs'], 'detail', 'this album', () => {
        const albums = offline ? songsByAlbum(offlineSongs()) : songsByAlbum();
        const a = albums.get(p.id) || [...albums.values()].find(x => x.name === p.name && (!p.artist || x.artist === p.artist));
        if (!a) return empty({ ic: 'note', t: 'Album not found', s: 'It may still be importing. Try again in a minute.' });
        const key = 'album:' + a.id;
        LISTS[key] = a.songs;
        const cover = naviCover(a);
        const total = a.songs.reduce((n, s) => n + (Number(s.duration) || 0), 0);
        const list = a.songs.map((s, i) => songRow(s, i, key));
        return `<div class="alh">${cover ? `<div class="alg" style="background-image:url('${esc(cover)}')"></div>` : ''}${img(cover, 'ali', a.name)}<h1>${esc(a.name)}</h1><div class="ala">${esc(a.artist || '')}</div><div class="alm">${esc([a.year, `${a.songs.length} ${a.songs.length === 1 ? 'song' : 'songs'}`, fmtDur(total)].filter(Boolean).join(' · '))}</div>` +
          `<div class="albtn">${btn('Play', { k: ios() ? 'gray' : 'fill', ic: 'play', act: 'playlist', p: { k: key, i: 0 } })}${btn('Shuffle', { k: softK(), ic: 'shuffle', act: 'shuffle', p: { k: key } })}${saveCollectionButton(a.songs, key, a.name)}</div></div>` +
          group(list, { cls: 'flushl' }) +
          (offline ? '' : `<div class="pad">${btn('Request the rest of this album', { k: softK(), full: 1, ic: 'get', act: 'findmusic', p: { q: [a.name, a.artist].filter(Boolean).join(' ') } })}</div>`);
      });
    },
  };
  R.playlist = {
    tab: 'music', kind: 'detail', title: p => p.name || 'Playlist',
    body(p) {
      const key = 'pl:' + p.id;
      const offline = app()?.offlineMode;
      need('offline');
      if (!offline) need(key, async () => {
        const owner = API.cacheIdentity();
        const data = await API.naviPlaylist(p.id);
        const playlist = data?.item || data;
        if (owner && owner === API.cacheIdentity() && Array.isArray(playlist?.tracks)) {
          const storageKey = 'pimedia.saved-playlists:' + owner;
          try {
            const index = JSON.parse(localStorage.getItem(storageKey) || '[]');
            const next = { id: p.id, name: playlist.name || p.name, tracks: playlist.tracks.map(song => String(song.id)) };
            localStorage.setItem(storageKey, JSON.stringify([...index.filter(item => String(item.id) !== String(p.id)), next]));
          } catch { /* cache unavailable */ }
        }
        return data;
      });
      if (!offline) need('plrec:' + p.id, () => API.musicRecommendationsFromPlaylist(p.id), 300000);
      return gate(offline ? ['offline'] : [key], 'detail', 'this playlist', () => {
        const v = offline ? offlinePlaylists().find(pl => String(pl.id) === String(p.id)) : val(key);
        const pl = v?.item || v || {};
        const tracks = pl.tracks || [];
        LISTS[key] = tracks;
        const covers = [...new Set(tracks.map(naviCover).filter(Boolean))];
        const editable = !offline && playlistCanEdit(pl);
        const visibility = offline ? '' : editable ? (pl.public ? 'Public' : 'Private') : pl.owner ? `Shared by ${pl.owner}` : '';
        const options = editable ? `<button type="button" class="ib playlist-options"${sh('plmore', { id: p.id, name: pl.name || p.name, public: !!pl.public })} aria-label="Playlist options">${ic(ios() ? 'more' : 'morev')}</button>` : '';
        return `<div class="alh">${options}<span class="mosaic hero">${mosaicArt(covers)}</span><h1>${esc(pl.name || p.name)}</h1><div class="alm">${esc([`${tracks.length} songs`, visibility].filter(Boolean).join(' · '))}</div>` +
          `<div class="albtn">${btn('Play', { k: ios() ? 'gray' : 'fill', ic: 'play', act: 'playlist', p: { k: key, i: 0 }, dis: !tracks.length })}${btn('Shuffle', { k: softK(), ic: 'shuffle', act: 'shuffle', p: { k: key }, dis: !tracks.length })}${saveCollectionButton(tracks, key, pl.name || p.name)}</div></div>` +
          (!offline && pl.public && !editable ? `<div class="pad jam-cta">${btn(ui('plsaveBusy', '') ? 'Adding…' : 'Add songs to my library', { act: 'plsave', p: { id: p.id }, full: 1, ic: 'plus', dis: !!ui('plsaveBusy', '') })}<p class="jam-hint">Uses the existing audio files. No second NAS copy.</p>${ui('plsaveId', '') === p.id && ui('plsaveStatus', '') ? `<p role="status" class="jam-hint">${esc(ui('plsaveStatus', ''))}</p>` : ''}</div>` : '') +
          (tracks.length ? group(tracks.map((s, i) => songRow(s, i, key)), { cls: 'flushl' }) : empty({ ic: 'note', t: offline ? 'No songs saved from this playlist' : 'This playlist is empty' })) +
          (offline ? '' : (() => {
            const recKey = 'plrec:' + p.id;
            const rec = val(recKey) || {};
            const songs = (rec.sections || []).flatMap(section => section.items || []);
            LISTS[recKey] = songs;
            const selected = S.ui['plrecsel:' + p.id] || {};
            const heading = `<div class="pad"><h2>Suggested songs</h2><p>${tracks.length ? 'Preview and choose songs for this playlist.' : 'Start this playlist with music based on your listening, or discover popular songs.'}</p>${btn('Find songs', { act: 'plrecrefresh', p: { id: p.id } })}</div>`;
            const songRows = songs.map((item, i) => {
              const local = item.libraryStatus === 'in_library' && item.track?.id;
              const title = item.track?.name || 'Song', artist = item.artist?.name || '';
              return row({ img: item.artworkUrl || phonePlaylistArtwork(item), imgc: 'sq', t: title, s: [artist, item.reason].filter(Boolean).join(' · '),
                act: 'plrecpreview', p: { id: p.id, i }, right: editable
                  ? btn(selected[item.id] ? '✓' : 'Add', { sm: 1, act: 'plrectoggle', p: { id: p.id, i } })
                  : btn('Find', { sm: 1, act: 'plrecfind', p: { id: p.id, i } }) });
            });
            return heading + (songRows.length ? group(songRows, { cls: 'flushl' }) : '<p class="pad">Finding suggestions…</p>') +
              (editable && Object.values(selected).some(Boolean) ? `<div class="pad">${btn('Add selected songs', { full: 1, act: 'plrecadd', p: { id: p.id } })}</div>` : '');
          })());
      });
    },
  };

  /* ---------- Read: books, audiobooks, manga ---------- */
  R.nowplaying = {
    tab: 'music', imm: true, dark: true, noMini: true, noTabs: true, title: 'Now playing',
    body() {
      const pp = musicPlayer();
      if (!pp || !pp.active || !pp.item) return npNothing();
      const jam = activeJam();
      const it = pp.item, src = it.sourceResult || {};
      const playingEntry = jam?.session?.queue.find(row => row.id === jam.session.currentId);
      const art = (playingEntry && jam.artwork(playingEntry)) || npArt(it);
      const largeArt = playingEntry && jam.expandedArtwork?.(playingEntry);
      const artist = it.artist || it.sub || '';
      const podcast = it.mediaKind === 'podcast';
      const lyrics = !podcast && pp.lyricsOpen;
      const offline = podcastIsOffline();
      const immersive = podcast && !offline;
      const toAlbum = src.albumId ? go('album', { id: src.albumId, name: it.album || src.album || '' }) : '';
      const pp$ = jam?.needsTap ? 'play' : pp.loading ? 'clock' : pp.playing ? 'pause' : 'play';
      const tg = (k, on, l) => `<button class="ib tg${on ? ' on' : ''}"${act(k)} aria-label="${l}" aria-pressed="${on ? 'true' : 'false'}">${ic(k === 'npshuffle' ? 'shuffle' : 'repeat')}</button>`;
      const shuffleIcon = podcast ? '' : jam
        ? `<button class="ib tg${jam.session.shuffle ? ' on' : ''}"${act('jamoption:shuffle')} aria-label="Shuffle" aria-pressed="${!!jam.session.shuffle}">${ic('shuffle')}</button>`
        : tg('npshuffle', pp.shuffle, 'Shuffle');
      const repeatIcon = podcast ? '' : jam
        ? `<button class="ib tg${jam.session.repeat ? ' on' : ''}"${act('jamoption:repeat')} aria-label="Repeat" aria-pressed="${!!jam.session.repeat}">${ic('repeat')}</button>`
        : tg('nprepeat', pp.repeat, 'Repeat');
      const lyricButton = podcast ? '' : `<button class="ib${lyrics ? ' on' : ''}"${act('nplyrics')} aria-label="Lyrics" aria-pressed="${!!lyrics}">${ic('lyrics')}</button>`;
      const info = `<div class="npti">${lyrics ? img(art, 'lyricThumb', it.album || it.title) : ''}<div><b>${esc(songTitle(it.title) || 'Playing')}</b><span${toAlbum}>${esc(artist)}</span></div></div>`;
      const error = pp.error ? `<p class="npError" role="status">${esc(pp.error)}</p>` : '';
      return `<div class="np${immersive ? ' immersiveArt' : ''}">${npBg(art)}<div class="npc${lyrics ? ' lyricsMode' : ''}">` +
        npHead(jam ? 'Listening together' : it.album ? 'Playing from album' : 'Now playing', jam ? `${jam.session.hostName}'s Jam` : it.album || '') +
        (lyrics ? info + '<section class="musicLyricsPanel" data-lyrics-panel aria-label="Lyrics"></section>'
          : `<div class="npart">${img(art, '', it.album || it.title)}${largeArt ? `<img class="nphd" src="${esc(largeArt)}" alt="" decoding="async" onload="this.classList.add('on')">` : offline ? '' : npHd(it)}</div>` + info) + error +
        `<div class="npsc" role="slider" tabindex="0" aria-label="Position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(npPct(pp))}"${act('npseek')}><div class="npbar"><i data-npbar style="width:${npPct(pp).toFixed(2)}%"></i></div><div class="nptm">${npTimes(pp)}</div></div>` +
        `<div class="npctl"><button class="ib"${act('prevtrack')} aria-label="Previous"${jam && (!jam.canControl || !jam.session.currentId) ? ' disabled' : ''}>${ic('prev')}</button><button class="ib npp"${act('pp')} aria-label="${pp.playing ? 'Pause' : 'Play'}"${jam && !jam.canControl ? ' disabled' : ''}>${ic(pp$)}</button><button class="ib"${act('nexttrack')} aria-label="Next"${jam ? (!jam.canControl || jam.ready.findIndex(row => row.id === jam.session.currentId) >= jam.ready.length - 1 && !jam.session.autoplay && !jam.session.queue.some(row => row.status === 'pending') ? ' disabled' : '') : pp.hasNext ? '' : ' disabled'}>${ic('next')}</button></div>` +
        `<div class="npbot${podcast ? '' : ' music-icons'}"><button class="chip np-jam-icon${store('jam')?.session ? ' is-connected' : ''}${ui('jamBusy', '') ? ' is-busy' : ''}" aria-busy="${!!ui('jamBusy', '')}"${act('jammembership')}${hold('jammenu')} aria-label="${store('jam')?.session ? store('jam').session.isHost ? 'End Jam' : 'Leave Jam' : 'Start Jam'}" aria-pressed="${!!store('jam')?.session}" title="Tap to toggle Jam · Hold for people, invite and sound">${ic('people')}</button>${ios()
          ? `${shuffleIcon}${lyricButton}${repeatIcon}<button class="ib"${go('upnext')} aria-label="${jam ? 'Shared queue' : 'Up next'}">${ic('queue')}</button>`
          : `${shuffleIcon}${lyricButton}${repeatIcon}<button class="chip"${go('upnext')}>${ic('queue')}Up next</button>`}</div>` +
        `</div></div>`;
    },
  };
  R.upnext = {
    tab: 'music', imm: true, dark: true, noMini: true, noTabs: true, title: 'Up next',
    body() {
      const pp = musicPlayer();
      const jam = activeJam();
      if (!pp || !pp.active || !pp.item) return npNothing();
      const it = pp.item, art = npArt(it);
      const currentIndex = jam?.session.queue.findIndex(row => row.id === jam.session.currentId) ?? -1;
      const all = jam ? jam.session.queue.slice(currentIndex + 1).map(row => ({ ...row, key: 'jam:' + row.id,
        artworkUrl: jam.artwork(row) })) : (pp.upcoming?.() || []).slice(0, 60);
      const rest = all.filter(q => !q.autoplay), recs = (jam ? jam.session.autoplay : pp.autoplay) ? all.filter(q => q.autoplay) : [];
      const qrow = q => `<div class="qr${jam && !q.autoplay ? ' jam-queue-row' : ''}"${jam && !q.autoplay ? ` data-jam-entry="${esc(q.id)}"` : ''}>${img(npArt(q), '', q.title)}<div class="qr-song"${B + act('npplay', { k: q.key })}><b>${esc(songTitle(q.title) || 'Song')}</b><span>${esc(q.artist || q.sub || '')}${q.status === 'pending' ? ' · Waiting for song' : ''}</span></div><button type="button" class="ib sm qr-more"${jam ? sh('jamtrack', { id: q.id }) : sh('upnextsong', { k: q.key })} aria-label="Options for ${esc(q.title)}">${ic('more')}</button></div>`;
      return `<div class="np">${npBg(art)}<div class="npc q">${npHead('Up next', it.album || it.title || '')}` +
        `<div class="npmini">${img(art, '', it.title)}<div><b>${esc(songTitle(it.title) || 'Playing')}</b><span>${esc(it.artist || it.sub || '')}</span></div></div>` +
        `<div class="qtg two">${[[jam ? 'jamoption:autoplay' : 'npautoplay', 'sparkle', 'Autoplay', jam ? jam.session.autoplay : pp.autoplay], [jam ? 'jamoption:crossfade' : 'npxfade', 'swap', 'Crossfade', jam ? !!jam.session.crossfade : !!(pp.crossfade && pp.crossfadeSupported)]].map(([a, i, l, on]) => `<button class="${on ? 'on' : ''}"${act(a)} aria-pressed="${on ? 'true' : 'false'}">${ic(i)}<span>${l}</span></button>`).join('')}</div>` +
        (rest.length
          ? `<div class="qh">${(jam ? jam.session.shuffle : pp.shuffle) ? 'Shuffling the rest of the queue' : 'Continue playing'}</div><div class="ql">${rest.map(qrow).join('')}</div>`
          : recs.length ? '' : `<div class="qh">${pp.autoplay && pp.autoplayLoading ? 'Finding songs like this one…' : 'Nothing else is queued'}</div>`) +
        (jam?.session.autoplay && !recs.length ? `<div class="qh">Autoplay · similar songs</div><p class="jam-autoplay-status" role="status">${jam.session.autoplayEmpty && !pp.autoplayLoading ? 'No other playable songs in the host library yet' : 'Finding songs like this one…'}</p>` : '') +
        (!jam && pp.radio ? `<div class="qh">${esc(pp.radioLabel())}</div><div class="qradio${pp.radioMode === 'new' ? ' new' : ''}" role="radiogroup" aria-label="Songs the radio plays"><i aria-hidden="true"></i><button type="button" role="radio" aria-checked="${pp.radioMode !== 'new'}" class="${pp.radioMode !== 'new' ? 'on' : ''}"${B + act('radiomode', { m: 'mix' })}>Include my library</button><button type="button" role="radio" aria-checked="${pp.radioMode === 'new'}" class="${pp.radioMode === 'new' ? 'on' : ''}"${B + act('radiomode', { m: 'new' })}>New songs only</button></div>${!recs.length && pp.autoplayLoading ? '<div class="qh">Finding songs for your radio…</div>' : ''}` : '') +
        (recs.length ? `${!jam && pp.radio ? '' : '<div class="qh">Autoplay · similar songs</div>'}<div class="ql">${recs.map(qrow).join('')}</div>` : '') +
        `</div></div>`;
    },
  };
  R.read = {
    tab: 'read', root: true, large: 'Read', title: 'Read',
    body(p) {
      const s = selectedPageTab('read', p);
      let h = '';
      if (s === 'books') {
        h += gate(['books'], 'grid', 'your books', () => {
          const list = items(val('books'));
          let b = '';
          if (list.length) b += H('Recently added') + `<div class="grid3">${list.map((it, i) => bookCard(it, { i })).join('')}</div>`;
          else b += empty({ ic: 'book', t: 'Your shelf is empty', s: 'Search for a book, or add files to the Books folder on the server.', b: btn('Find books', { k: softK(), act: 'findbooks', p: { q: '' } }) });
          b += group([
            row({ tile: ['search', '#34c759'], t: 'Find books', s: 'Download ebooks or send them to your e-reader', chev: 1, act: 'findbooks', p: { q: '' } }),
            app()?.canAccessFiles ? row({ tile: ['folder', '#0088ff'], t: 'Browse book files', chev: 1, go: 'files' }) : '',
            row({ tile: ['tablet', '#ff8d28'], t: 'Kindle & Kobo', s: 'Send books to your e-readers', chev: 1, go: 'ereaders' }),
          ]);
          return b;
        });
      } else if (s === 'audio') {
        h += gate(['audio'], 'grid', 'audiobooks', () => {
          const all = items(val('audio')).map((it, i) => [it, i]);
          if (!all.length) return empty({ ic: 'lyrics', t: 'No audiobooks yet', s: 'Put audiobook files in the Audiobooks folder on the server, or find one to download.', b: btn('Find audiobooks', { k: softK(), go: 'audiofind' }) });
          // One search box: it filters what you own as you type, and offers
          // to look for new ones to download underneath.
          let b = field('abq', 'Search your audiobooks', 'abfilter', null, 250);
          const q = String(ui('abqRun', '') || '').trim();
          if (q) {
            const words = q.toLowerCase().split(/\s+/);
            const hits = all.filter(([it]) => { const hay = `${audioTitle(it)} ${audioAuthor(it)}`.toLowerCase(); return words.every(w => hay.includes(w)); });
            b += group([row({ tile: ['search', '#ff8d28'], t: `Find “${q}” to download`, s: 'Search AudioBookBay', chev: 1, act: 'findaudio', p: { q } })]);
            b += hits.length ? H('In your library') + `<div class="pad"><div class="grid2">${hits.map(([it, i]) => audioCard(it, i)).join('')}</div></div>`
              : `<div class="count">Nothing in your library matches “${esc(q)}”.</div>`;
            return b;
          }
          const started = all.filter(([it]) => { const v = audioPct(it); return v > 0 && v < 100; });
          if (started.length) {
            const [it, i] = started[0];
            const v = audioPct(it);
            b += `<div class="pad"><div class="cont"${B + go('abook', { i })}>${sqart(bookCover(it), 'cci sqc', audioTitle(it))}<div class="cct"><span class="ce">Continue listening</span><b>${esc(audioTitle(it))}</b><span>${esc(audioAuthor(it))}</span>${bar(v)}<span>${v}% listened</span>${btn('Resume', { sm: 1, ic: 'play', act: 'playaudio', p: { i } })}</div></div></div>`;
          }
          const f = ui('abf', 'all');
          const shown = all.filter(([it]) => { const v = audioPct(it); return f === 'progress' ? v > 0 && v < 100 : f === 'new' ? !v : f === 'done' ? v >= 100 : true; });
          b += `<div class="pad">${seg('abf', [['all', 'All'], ['progress', 'Listening'], ['new', 'New'], ['done', 'Finished']], f)}</div>`;
          b += shown.length ? `<div class="pad"><div class="grid2">${shown.map(([it, i]) => audioCard(it, i)).join('')}</div></div>`
            : `<div class="count">No audiobooks here yet.</div>`;
          b += group([row({ tile: ['search', '#ff8d28'], t: 'Find audiobooks', s: 'Search AudioBookBay and download', chev: 1, go: 'audiofind' }), row({ tile: ['book', '#34c759'], t: 'Your ebooks', s: 'Books you can read', chev: 1, act: 'booksec', p: { s: 'books' } })]);
          return b;
        });
      } else {
        h += gate(['manga'], 'grid', 'manga', () => {
          const list = items(val('manga'));
          if (!list.length) return empty({ ic: 'manga', t: 'No manga yet', s: 'Follow a series and new chapters show up here.', b: btn('Find manga', { k: softK(), go: 'mfind' }) });
          const fresh = list.map((m, i) => [m, i]).filter(([m]) => Number(m.unread_count) > 0);
          let b = group(fresh.slice(0, 5).map(([m, i]) => row({ img: mangaCover(m), imgc: 'po', t: m.title, s: `Chapter ${m.latest_chapter || '?'}${m.updated_at ? ' · ' + ago(m.updated_at) : ''}`, right: pill(`${m.unread_count} new`, 'new'), act: 'openmanga', p: { i } })), { h: 'New chapters' });
          b += H('Reading') + `<div class="grid3">${list.map((m, i) => mangaCard(m, i)).join('')}</div>`;
          b += group([row({ icon: 'search', t: 'Find manga', chev: 1, go: 'mfind' }), row({ icon: 'get', t: 'Saved chapters', chev: 1, go: 'offline', p: { k: 'manga' } })]);
          return b;
        });
        h += mDiscRails(10);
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
    tab: 'read', kind: 'detail', cls: 'fullCoverDetail',
    hero(p) {
      const item = items(val('audio'))[+p.i];
      return !app()?.offlineMode && !!item && !!bookCover(item);
    },
    title: p => { const it = items(val('audio'))[+p.i]; return it ? audioTitle(it) : 'Audiobook'; },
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
          `<div class="iacts">${[['get', (view('.booksCinemaPage')?.isAudiobookOffline?.(it) ? 'Saved' : 'Save offline'), 'abookoffline'], ['speed', 'Speed', 'expandaudio'], ['moon', 'Sleep timer', 'expandaudio'], ['list', 'Parts', 'expandaudio']].map(([i, l, a]) => `<button class="ia"${act(a, { i: p.i })}><span>${ic(i)}</span>${esc(l)}</button>`).join('')}</div></div>`;
        if (tracks.length > 1) {
          h += `<div class="chh"><b>Parts</b><span class="chc">${tracks.length}</span></div>` +
            group(tracks.slice(0, ui('abAll', 0) ? tracks.length : 12).map((t, n) => row({ lead: `<span class="chn">${n + 1}</span>`, t: t.title || t.filename || `Part ${n + 1}`, act: 'playaudio', p: { i: p.i, t: n } })), { cls: 'chl' }) +
            (tracks.length > 12 && !ui('abAll', 0) ? `<div class="pad">${btn(`Show all ${tracks.length} parts`, { k: ios() ? 'gray' : 'outline', full: 1, act: 'ui:abAll:1' })}</div>` : '');
        }
        const tkey = t => String(t || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[:\-–—].*$/, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, '');
        const ebook = tkey(audioTitle(it)).length > 2 ? items(val('books') || []).findIndex(b => tkey(b.title || b.name) === tkey(audioTitle(it))) : -1;
        h += group([ebook >= 0 ? row({ tile: ['book', '#34c759'], t: 'You also have the ebook', s: 'Read it in Books', chev: 1, act: 'booksec', p: { s: 'books' } }) : row({ icon: 'book', t: 'Find the ebook', chev: 1, act: 'findbooks', p: { q: audioTitle(it) } })]);
        return h;
      });
    },
  };

  /* ---------- Downloads ---------- */
  // A torrent that is still downloading and already known to Transmission.
  function canPause(t) {
    return String(t.ui_state || '') === 'active' && ['queued', 'downloading', 'stalled', 'stopped'].includes(String(t.status || ''))
      && Number(t.progress || 0) < 100 && t.transmission_id != null;
  }
  function pauseBtn(t) {
    const paused = String(t.ui_state || '') === 'paused';
    if (!paused && !canPause(t)) return '';
    return `<button class="ib sm tqpz${paused ? ' on' : ''}"${act('tq', { id: t.id, op: paused ? 'resume' : 'pause' })} aria-label="${paused ? 'Resume' : 'Pause'} ${esc(t.title || 'download')}">${ic(paused ? 'play' : 'pause')}</button>`;
  }
  function torrentRow(t) {
    const st = String(t.ui_state || t.status || '');
    const p = pct(t.progress);
    const speed = t.download_rate ? `${(t.download_rate / 1048576).toFixed(1)} MB/s` : '';
    const eta = t.eta > 0 ? `about ${fmtDur(t.eta)} left` : '';
    const importing = store('queue')?.torrentImportProgress(t);
    const transfer = `${Math.min(Number(t.progress) < 100 ? 99 : 100, p)}%`;
    const s = importing ? importing.label
      : st === 'active' ? [transfer, speed, eta].filter(Boolean).join(' · ')
      : st === 'paused' ? `Paused · ${p}%`
      : st === 'review' ? (t.review_reason || 'Downloaded · ready for review')
      : st === 'failed' ? (t.error || 'Failed') : ago(t.updated_at);
    const tile = st === 'review' ? ['link', '#6155f5'] : st === 'failed' ? ['warn', '#ff383c'] : st === 'active' ? ['dl', '#0088ff'] : st === 'paused' ? ['pause', '#8e8e93'] : ['ccheck', '#34c759'];
    const cat = String(t.category || '').toLowerCase();
    const art = t.id ? { img: API.downloadCoverUrl({ kind: 'torrent', id: t.id }), imgc: /audio/.test(cat) ? 'sq' : 'po', alt: t.title || 'Download' } : { tile };
    return row({ ...art, t: t.title || 'Download', s, x: (st === 'active' || st === 'paused') ? bar(p, { wavy: st === 'active' ? 1 : 0 }) : '', right: pauseBtn(t), chev: 1, go: 'dlx', p: { id: t.id } });
  }
  R.dl = {
    tab: 'any', large: 'Downloads', title: 'Downloads',
    body(p) {
      const offline = app()?.offlineMode;
      const k = offline ? 'phone' : selectedPageTab('dl', p);
      let h = '';
      if (k === 'phone') {
        const saves = deviceDownloadJobs();
        const failed = saves.filter(isFailedDownload);
        if (saves.length) h += group([
          ...saves.map(item => row({
            ...(item.artwork ? { img: item.artwork, imgc: 'sq' } : { tile: [isFailedDownload(item) ? 'warn' : 'dl', '#ff8d28'] }),
            t: item.title, s: downloadStatus(item),
            x: item.status === 'active' ? bar(item.progress || 1, { wavy: 1 }) : '',
            ...(isFailedDownload(item) || item.id.startsWith('youtube-offline:')
              ? { chev: 1, sheet: 'offlineDownload', p: { id: item.id } } : {}),
          })),
          failed.length ? row({ icon: 'trash', t: 'Clear failed downloads', act: 'clearFailedOfflineDownloads' }) : '',
        ], { h: 'Offline downloads' });
        need('offline', loadOffline, 15000);
        const counts = val('offline') && offRows().reduce((totals, row) => {
          totals[row.k] = (totals[row.k] || 0) + (row.k === 'manga' ? row.recs.length : 1);
          return totals;
        }, {});
        const categories = [
          ['video', 'Movies & TV'], ['youtube', 'YouTube'], ['music', 'Music'], ['podcast', 'Podcasts'],
          ['book', 'Books'], ['audio', 'Audiobooks'], ['manga', 'Manga'],
        ];
        return h + group(categories.map(([kind, title]) => row({
          tile: OFF_K[kind].slice(0, 2), t: title, v: counts ? String(counts[kind] || 0) : '',
          chev: 1, go: 'offline', p: { k: kind },
        })), { f: 'To save something, open its menu and look for Save offline or Download.' });
      }
      need('musicQueue', null, 10000);
      return h + gate(['torrents'], 'list', 'downloads', () => {
        const q = items(val('torrents'));
        const by = s => q.filter(t => String(t.ui_state || '') === s);
        const needs = [...by('review'), ...by('failed')];
        const active = [...by('active'), ...by('paused')];
        const music = mreqAll();
        const tTs = t => Number(t.updated_at || t.moved_at || t.completed_at || t.created_at || 0);
        const done = [
          ...q.filter(t => !['review', 'failed', 'active', 'paused'].includes(String(t.ui_state || ''))).map(t => [tTs(t), torrentRow(t)]),
          ...music.filter(mreqDone).map(x => [mreqTs(x), mreqRow(x)]),
        ].sort((a, b) => b[0] - a[0]).slice(0, 8).map(x => x[1]);
        const mNeeds = music.filter(mreqFailed).sort((a, b) => mreqTs(b) - mreqTs(a)).slice(0, 10);
        const mActive = music.filter(mreqActive);
        let b = group([...needs.map(torrentRow), ...mNeeds.map(mreqRow)], { h: 'Needs you' });
        b += group([...active.map(torrentRow), ...mActive.map(mreqRow)], { h: 'Downloading' });
        b += group(done, { h: 'Finished' });
        b += group([row({ icon: 'list', t: 'Full history and recovery', s: 'Older downloads and advanced repair', chev: 1, go: 'history' })]);
        if (!needs.length && !active.length && !done.length && !mNeeds.length && !mActive.length) b += empty({ ic: 'dl', t: 'Nothing downloading', s: 'Things you get show up here until they are ready.' });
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
        row({ tile: ['phone', '#34c759'], t: `Saved on this ${phoneName()}`, chev: 1, go: 'offline' }),
        row({ tile: ['note', '#af52de'], t: 'Playback', s: store('previewPlayer')?.crossfade ? `Crossfade on · ${store('previewPlayer')?.crossfadeSeconds || 6} s` : 'Crossfade between songs', chev: 1, go: 'setplay' }),
        row({ tile: ['note', '#ff2d55'], t: 'Navidrome account', chev: 1, go: 'navlink' }),
        row({ tile: ['apps', '#6155f5'], t: 'Phone apps', chev: 1, go: 'apps' }),
        row({ tile: ['help', '#8e8e93'], t: 'Help', chev: 1, go: 'help' }),
      ]);
      h += group([
        app()?.canAccessFiles ? row({ tile: ['folder', '#0088ff'], t: admin() ? 'Files' : 'My files', chev: 1, go: 'files' }) : '',
        row({ tile: ['dl', '#34c759'], t: 'Downloads', chev: 1, go: 'dl' }),
        row({ tile: ['bell', '#ff8d28'], t: 'Activity', s: 'Requests, alerts and recommendations', chev: 1, go: 'activity' }),
      ]);
      if (admin()) {
        h += group([
          row({ tile: ['server', '#34c759'], t: 'Server health', chev: 1, go: 'health' }),
          row({ tile: ['disk', '#ff8d28'], t: 'Storage', chev: 1, go: 'storage' }),
          row({ tile: ['people', '#6155f5'], t: 'Users', chev: 1, go: 'users' }),
          row({ tile: ['sliders', '#8e8e93'], t: 'All settings', chev: 1, act: 'classic:settings' }),
        ], { h: 'Server' });
      } else {
        h += group([row({ tile: ['sliders', '#8e8e93'], t: 'All settings', chev: 1, act: 'classic:settings' })]);
      }
      h += group([row({ t: 'Sign out', danger: 1, cls: 'center', sheet: 'signout' })], { f: `Atrium v${window.PIMEDIA_ASSET_VERSION || ''}` });
      return h;
    },
  };
  R.appearance = {
    tab: 'any', large: 'Appearance', title: 'Appearance',
    body() {
      let h = group([`<div class="row">${seg('theme', [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']], app()?.themePreference || 'dark').replace(/data-act="ui:theme:(\w+)"/g, 'data-act="theme:$1"')}</div>`], { h: 'Theme' });
      h += group([
        row({ t: 'Liquid Glass', s: 'iPhone style', right: ios() ? ic('check', 'tick') : '', act: 'plat:ios' }),
        row({ t: 'Material You', s: 'Android style', right: !ios() ? ic('check', 'tick') : '', act: 'plat:android' }),
      ], { h: 'Style', f: 'Picked automatically from your phone. Change it if you prefer the other look.' });
      if (ios()) h += group([row({ t: 'Clear', s: 'More see-through. Looks best over artwork.', right: S.glass === 'clear' ? ic('check', 'tick') : '', act: 'glass:clear' }), row({ t: 'Tinted', s: 'More solid. Easier to read.', right: S.glass === 'tinted' ? ic('check', 'tick') : '', act: 'glass:tinted' })], { h: 'Liquid Glass' });
      h += group([row({ t: 'Big artwork at the top', s: 'On Home and Watch', toggle: S.homeV === 'billboard', act: 'homev' })]);
      const fx = window.AtriumFX;
      if (fx) {
        const cur = fx.prefs.sounds;
        const rows = [['all', 'All sounds', 'Confirmations, problems and finished downloads'], ['alerts', 'Alerts only', 'Finished downloads and problems'], ['off', 'Off', '']]
          .map(([v, t, s]) => row({ t, s, right: cur === v ? ic('check', 'tick') : '', act: 'fxsound:' + v }));
        rows.push(row({ t: 'Hear the sounds', s: 'Each kind of notification has its own tone', chev: 1, go: 'fxsounds' }));
        if (fx.hapticsAvailable()) rows.push(row({ t: 'Haptics', s: 'A light tap when something works or needs attention', toggle: fx.prefs.haptics, act: 'fxhaptic' }));
        h += group(rows, { h: 'Sounds & haptics', f: ios() ? 'Sounds follow the silent switch and stay quiet while something is playing.' : 'Sounds stay quiet while something is playing.' });
      }
      h += group([row({ t: 'Dock shortcuts', chev: 1, go: 'dockshortcuts' })]);
      return h;
    },
  };
  R.fxsounds = {
    tab: 'any', large: 'Sounds', title: 'Sounds',
    body() {
      const list = window.AtriumFX?.SOUND_LABELS || [];
      return group(list.map(([name, label]) => row({ icon: 'play', t: label, act: 'fxplay:' + name })),
        { h: 'Tap to listen', f: ios() ? 'Sounds follow the silent switch. Turn the switch off to hear them.' : '' });
    },
  };
  R.dockshortcuts = {
    tab: 'any', large: 'Dock shortcuts', title: 'Dock shortcuts',
    body() {
      const choices = app()?.mobileDockChoices || {};
      const shortcuts = [['watch', 'Watch', 'Movies, TV shows and anime', 'film'],
        ['music', 'Music', 'Your music and requests', 'note'],
        ['books', 'Books', 'Ebooks and audiobooks', 'book'],
        ['manga', 'Manga', 'Series and saved chapters', 'manga']];
      return group(shortcuts.map(([key, title, description, icon]) =>
        row({ icon, t: title, s: description, toggle: choices[key] !== false, act: 'dock-shortcut', p: { key } })),
      { h: 'Mobile dock', f: 'These switches change the shortcuts in your dock.' });
    },
  };


  /* =====================================================================
     PHASE 2: pages that used to open the old design
     ===================================================================== */
  // A text field with its own search button. Enter or the button runs `run`.
  // With `live` (ms), it also runs while typing (after a pause) and when the
  // keyboard closes (iOS Done), so results show without pressing Search.
  function field(k, ph, run, p, live) {
    return `<div class="pad"><div class="field ffield">${ic('search')}<input class="sinput" data-k="${k}" data-enter="${run}"${p ? ` data-p="${esc(enc(p))}"` : ''}${live ? ` data-live="${live}"` : ''} type="search" enterkeyhint="search" autocomplete="off" placeholder="${esc(ph)}" value="${esc(ui(k, ''))}">` +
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
  function releaseCoverage(title, request) {
    if (!['tv', 'anime'].includes(request.cat)) return '';
    const name = String(title || '');
    const seasonRange = name.match(/(?:^|[^a-z0-9])S(\d{1,2})\s*[-–]\s*S(\d{1,2})(?!\d|E\d)/i);
    if (seasonRange) return `Seasons ${Number(seasonRange[1])}–${Number(seasonRange[2])} · check episode coverage`;
    const episode = name.match(/(?:^|[^a-z0-9])S(\d{1,2})E(\d{1,3})(?:E(\d{1,3})|\s*[-–]\s*E?(\d{1,3}))?(?!\d)/i)
      || name.match(/(?:^|[^a-z0-9])(\d{1,2})x(\d{1,3})(?!\d)/i);
    if (episode) {
      const last = episode[3] || episode[4];
      return `Season ${Number(episode[1])}, episode${last ? 's' : ''} ${Number(episode[2])}${last ? '–' + Number(last) : ''}`;
    }
    const season = name.match(/(?:^|[^a-z0-9])(?:season[ ._-]*|s)(\d{1,2})(?![a-z0-9])/i);
    if (season) return `Season ${Number(season[1])} · check the release for episode coverage`;
    return 'Episode coverage is unclear from the release name';
  }
  function releaseRows(list, meta, limit) {
    LISTS[meta.k] = list;
    return list.slice(0, limit || 30).map((r, i) => row({
      lead: qBadge(r._q), raw: true,
      t: `<span class="releaseName">${esc(r.title || 'Unnamed release')}</span>`,
      s: [r._q || 'Quality unknown', fmtBytes(r.size_bytes) || 'Size unknown', `${r.seeders || 0} sharing`, srcName(r.source)].filter(Boolean).join(' · '),
      x: `<div class="r3">${esc(releaseCoverage(r.title, meta))}</div>`,
      right: btn('Get', { sm: 1, k: softK(), sheet: 'getrel', p: Object.assign({ i }, meta) }),
    }));
  }
  function findReleases(q, category) {
    return need('relq:' + category + ':' + q, () => API.torrentSearch(q, 'all', category, 1), 300000);
  }
  R.find = {
    tab: 'watch', large: 'Find new', title: 'Find new', acts: () => [downloadsAction()],
    body(p) {
      if (p.q && S.ui.fq === undefined) { S.ui.fq = p.q; S.ui.fqRun = p.q; }
      const q = (S.ui.fqRun || '').trim();
      let h = field('fq', 'Movies and shows to get', 'findq', null, 550);
      if (!q) {
        return h + gate(['recs'], 'feed', 'suggestions', () => {
          const secs = (val('recs') || {}).sections || [];
          if (!secs.length) return empty({ ic: 'film', t: 'Search for anything', s: 'Type a movie or show above. Suggestions show here once TMDB is set up.' });
          return secs.map(sec => H(sec.title, { go: 'browse', p: browseTarget(sec) }) + rail((sec.items || []).map(it => tmdbPoster(it)).join(''), 'posters')).join('');
        });
      }
      const category = p.cat === 'ebooks' ? 'ebooks' : 'all';
      const tk = 'tmdbq:' + q, rk = 'relq:' + category + ':' + q;
      if (category !== 'ebooks') need(tk, () => API.torrentRecommendationSeeds(q, 12));
      const titles = category !== 'ebooks' && D[tk]?.status === 'ok' ? items(D[tk].v) : [];
      if (titles.length) h += H('Titles') + rail(titles.map(it => tmdbPoster(it)).join(''), 'posters');
      else if (D[tk] && D[tk].status === 'loading') h += skel('grid');
      else if (D[tk]?.status === 'error') h += errState('title search');
      const rel = D[rk]?.status === 'retry' ? findReleases(q, category) : D[rk];
      h += H('Releases for “' + q + '”');
      if (!rel) h += `<div class="pad">${btn('Search releases', { full: 1, k: softK(), ic: 'search', act: 'relq' })}</div>`;
      else if (rel.status === 'loading') h += skel('list');
      else if (rel.status === 'error') h += errState('releases');
      else {
        const list = rankReleases(items(rel.v));
        h += list.length ? group(releaseRows(list, { k: rk, mt: q, mk: category === 'ebooks' ? 'book' : '', cat: category })) : empty({ ic: 'search', t: 'No releases found', s: 'Try fewer words, or add the year.' });
      }
      return h;
    },
  };
  // "See all" on a Find new rail opens the matching browse catalogue.
  function browseTarget(sec) {
    const id = String(sec.id || '').toLowerCase().replace(/^personal-/, 'for-');
    const map = { 'for-movie': ['movie', 'popular'], 'for-tv': ['tv', 'popular'], 'for-anime': ['anime', 'popular'], trending: ['all', 'trending'], movies: ['movie', 'popular'], tv: ['tv', 'popular'], anime: ['anime', 'popular'], 'top-movies': ['movie', 'top'], 'top-tv': ['tv', 'top'] };
    let t = map[id];
    if (!t) {
      const kinds = new Set((sec.items || []).map(it => it.type));
      const k = kinds.size === 1 ? [...kinds][0] : 'all';
      t = [['movie', 'tv', 'anime'].includes(k) ? k : 'all', k === 'movie' || k === 'tv' || k === 'anime' ? 'popular' : 'trending'];
    }
    return { k: t[0], s: t[1] };
  }
  const BROWSE_NAME = { movie: 'Movies', tv: 'TV shows', anime: 'Anime', all: 'Everything' };
  R.browse = {
    tab: 'watch', large: p => BROWSE_NAME[p.k] || 'Browse', title: p => BROWSE_NAME[p.k] || 'Browse',
    body(p) {
      const k = BROWSE_NAME[p.k] ? p.k : 'movie';
      const sorts = k === 'all' ? [['trending', 'Trending']]
        : [['popular', 'Popular'], ['trending', 'Trending'], ['top', 'Top rated'], ['new', 'Newest']].filter(o => k !== 'anime' || o[0] !== 'trending');
      // Opening from a rail picks its sort; after that the person's choice sticks.
      if (S.ui.bkey !== k + ':' + (p.s || '')) { S.ui.bkey = k + ':' + (p.s || ''); S.ui.bs = sorts.some(o => o[0] === p.s) ? p.s : sorts[0][0]; S.ui.bg = '0'; S.ui.bn = '1'; }
      const sort = ui('bs', sorts[0][0]), genre = +ui('bg', '0') || 0;
      if (S.ui.bq !== sort + ':' + genre) { S.ui.bq = sort + ':' + genre; S.ui.bn = '1'; }
      const pages = Math.max(1, +ui('bn', '1') || 1);
      const key = n => `browse:${k}:${sort}:${genre}:${n}`;
      const first = need(key(1), () => API.torrentBrowse(k, sort, genre, 1), 600000);
      let h = '';
      if (sorts.length > 1) h += `<div class="pad">${seg('bs', sorts, sort)}</div>`;
      const gl = (val(key(1)) || {}).genres || S.ui['bgl_' + k] || [];
      if (gl.length) {
        S.ui['bgl_' + k] = gl;
        h += chips([{ l: 'All', on: !genre, act: 'ui:bg:0' }, ...gl.map(g => ({ l: g.name, on: genre === g.id, act: 'ui:bg:' + g.id }))], { cls: 'pad scrollx' });
      }
      if (!first || first.status === 'loading') return h + skel('grid');
      if (first.status === 'error') return h + errState('this page');
      const v1 = first.v || {};
      if (!(v1.items || []).length) {
        return h + (v1.status && v1.status !== 'ok'
          ? empty({ ic: 'film', t: 'Browse needs TMDB', s: 'Ask an admin to add a TMDB API key in Settings.' })
          : empty({ ic: 'search', t: 'Nothing here', s: 'Try another genre or sort.' }));
      }
      const seen = new Set(), all = [];
      let last = v1, loading = false;
      for (let n = 1; n <= pages; n++) {
        const e = n === 1 ? first : need(key(n), () => API.torrentBrowse(k, sort, genre, n), 600000);
        if (!e || e.status !== 'ok') { loading = true; break; }
        last = e.v || {};
        (last.items || []).forEach(it => { if (!seen.has(it.id)) { seen.add(it.id); all.push(it); } });
      }
      const hero = all.slice(0, 6).find(it => it.backdropUrl && it.libraryStatus !== 'owned') || all.find(it => it.backdropUrl);
      if (hero && !genre) {
        h += `<div class="bhero"${B + go('get', { tmdb: hero.tmdbId || '', kind: hero.type, t: hero.title, y: hero.year || '', img: hero.posterUrl || '', ov: (hero.overview || '').slice(0, 240) })}>${img(hero.backdropUrl, 'bhi', hero.title)}<div class="bhg"></div><div class="bhc"><small>${esc((sorts.find(o => o[0] === sort) || [])[1] || '')} · TMDB</small><b>${esc(hero.title)}</b><span>${esc([hero.year, hero.rating ? '★ ' + Number(hero.rating).toFixed(1) : ''].filter(Boolean).join(' · '))}</span></div></div>`;
      }
      const gname = (gl.find(g => g.id === genre) || {}).name;
      h += H(gname ? `All ${gname.toLowerCase()}` : 'All ' + BROWSE_NAME[k].toLowerCase());
      h += `<div class="grid3 bgrid">${all.map((it, i) => tmdbPoster(it, i)).join('')}</div>`;
      const more = (last.page || pages) < Math.min(last.totalPages || 0, 25);
      if (loading) h += skel('grid');
      else if (more) h += `<div class="pad">${btn('Show more', { full: 1, k: softK(), act: 'ui:bn:' + (pages + 1) })}</div>`;
      return h;
    },
  };
  // TMDB image URLs carry their size in the path; ask for a larger one.
  const tmdbBig = (u, size) => String(u || '').replace(/(image\.tmdb\.org\/t\/p\/)w\d+\//, `$1${size}/`);
  function tmdbPoster(it, i) {
    const kind = it.type || (it.category === 'movies' ? 'movie' : 'tv');
    const own = it.libraryStatus === 'owned';
    return `<div class="pc"${i != null ? ` style="--d:${Math.min(i % 20, 14) * 24}ms"` : ''}${B + go('get', { tmdb: it.tmdbId || it.tmdb_id || '', kind, t: it.title || '', y: it.year || '', img: it.posterUrl || '', ov: (it.overview || '').slice(0, 240), ...(own ? { lib: 1 } : {}) })}><div class="pw">${img(it.posterUrl, 'po', it.title)}${own ? `<span class="badge own">${ic('check')}</span>` : ''}</div><div class="pt">${esc(it.title)}</div><div class="ps">${esc([kind === 'movie' ? 'Movie' : kind === 'anime' ? 'Anime' : 'TV show', it.year].filter(Boolean).join(' · '))}</div></div>`;
  }
  R.get = {
    tab: 'watch', hero: true, kind: 'detail', title: p => p.t || 'Get', acts: () => [downloadsAction()],
    body(p) {
      const kind = p.kind || 'movie';
      const series = kind !== 'movie';
      const dk = 'tmdbd:' + kind + ':' + p.tmdb;
      if (p.tmdb) need(dk, () => API.torrentMediaDetails(kind === 'anime' ? 'tv' : kind, p.tmdb));
      const d = val(dk) || {};
      const seasons = (d.seasons || []).filter(x => x.number > 0);
      const season = +ui('gs_' + p.tmdb, 0) || (seasons.length ? seasons[seasons.length - 1].number : 1);
      const lib = (d.libraryEpisodes || {})[String(season)] || [];
      const [gepS, gepE] = String(ui('gep_' + p.tmdb, '')).split(':');
      const ep = series && +gepS === season ? +gepE || 0 : 0;
      const query = series ? `${p.t} S${String(season).padStart(2, '0')}${ep ? 'E' + String(ep).padStart(2, '0') : ''}` : [p.t, p.y].filter(Boolean).join(' ');
      const rk = 'rel:' + kind + ':' + query;
      need(rk, () => API.torrentSearch(query, 'all', kindCat(kind), 1), 300000);
      const meta = [kind === 'movie' ? 'Movie' : kind === 'anime' ? 'Anime' : 'TV show', (d.genres || []).slice(0, 2).join(', '), p.y].filter(Boolean).join(' · ');
      // Search cards pass a small TMDB poster. Show the whole poster sharp (w780) over a
      // blurred backdrop, instead of stretching the thumbnail to fill the header.
      const poster = d.posterUrl || tmdbBig(p.img, 'w780');
      const wide = d.backdropUrl || (!/image\.tmdb\.org/.test(p.img || '') ? p.img : '');
      const framed = !!poster && !(p.lib && wide);
      const art = framed ? `${img(wide || poster, 'dhi dhblur', '')}${img(poster, 'dhp', p.t)}` : img(wide || poster, 'dhi', p.t);
      let h = `<div class="dh${framed ? ' dhposter' : ''}">${art}<div class="dhg"></div><div class="dhc"><h1 class="dht">${esc(p.t)}</h1><div class="dhm">${esc(meta)}</div></div></div><div class="dbody">`;
      if (!p.lib) h += pill('Not in your library', 'warnp');
      if (p.ov) h += `<p class="ov">${esc(p.ov)}</p>`;
      h += `<div class="meta">${d.rating ? `<span class="score">${ic('star')} ${esc(d.rating)}</span>` : ''}${series && d.seasonCount ? `<span>${d.seasonCount} season${d.seasonCount === 1 ? '' : 's'}</span>` : ''}${!series && d.runtime ? `<span>${esc(fmtDur(d.runtime * 60))}</span>` : ''}</div></div>`;
      if (series && seasons.length) {
        h += `<div class="pad"><div class="tabs">${seasons.map(x => `<button class="${x.number === season ? 'on' : ''}"${act('ui:gs_' + p.tmdb + ':' + x.number)}>Season ${x.number}</button>`).join('')}</div></div>`;
        const s0 = seasons.find(x => x.number === season) || {};
        const have = lib.length, total = s0.airedEpisodeCount || s0.episodeCount || 0;
        if (total) h += `<div class="count">${have ? `You have ${have} of ${total} episodes` : `${total} episodes`}${s0.airDate ? ' · ' + esc(String(s0.airDate).slice(0, 4)) : ''}</div>`;
        if (ep) h += `<div class="pad">${chips([{ l: 'Whole season', act: 'ui:gep_' + p.tmdb + ':' }, { l: 'Episode ' + ep, on: 1, act: 'ui:gep_' + p.tmdb + ':' + season + ':' + ep }])}</div>`;
      }
      const rel = D[rk];
      if (!rel || rel.status === 'loading') h += H('Releases') + skel('list');
      else if (rel.status === 'error') h += H('Releases') + errState('releases');
      else {
        const list = rankReleases(items(rel.v));
        h += H(series ? (ep ? `Releases for S${season} E${ep}` : `Releases for season ${season}`) : 'Releases');
        h += list.length ? group(releaseRows(list, { k: rk, mt: p.t, my: p.y || '', mk: kind, cat: kindCat(kind), se: series ? season : '', ep: ep || '' }), { f: 'Atrium downloads on the server and adds it to Watch when it is done.' })
          : empty({ ic: 'search', t: 'No releases found', s: 'Nobody is sharing this right now. Try again later, or search by name.', b: btn('Search by name', { k: softK(), go: 'find', p: { q: p.t } }) });
      }
      return h;
    },
  };
  // Series page -> release picker for one season (or one episode) of a library show.
  function getSeason(p) {
    const v = val('witem:' + p.id + ':' + ui('season_' + p.id, '')) || {};
    const t = v.item || {};
    const cat = val('wcat:' + p.id) || {};
    const tmdb = cat.tmdbId || t.tmdb_id;
    const name = t.series_title || t.title || '';
    closeSheet();
    if (!tmdb) {
      S.ui.fq = S.ui.fqRun = p.n ? `${name} S${String(p.n).padStart(2, '0')}${p.e ? 'E' + String(p.e).padStart(2, '0') : ''}` : name;
      navTo('find');
      return;
    }
    if (p.n) S.ui['gs_' + tmdb] = +p.n;
    S.ui['gep_' + tmdb] = p.n && p.e ? `${p.n}:${p.e}` : '';
    navTo('get', { tmdb, kind: 'tv', lib: 1, t: name, y: t.year || '', img: t.backdrop || t.poster || '', ov: (t.overview || '').slice(0, 240) });
  }
  const submittingReleases = new Set();
  function requestSheet(title, details, confirm, busy, error) {
    return {
      title,
      body: group([row(details)]) + `<div class="pad stack">` +
        (error ? `<p class="altx" role="alert">${esc(error)}</p>` : '') +
        btn(busy ? 'Adding to Downloads…' : error && confirm.enabled ? 'Try again' : confirm.label, {
          full: 1, ic: busy ? '' : 'get', act: confirm.action, dis: busy || !confirm.enabled, busy,
        }) + '</div>',
    };
  }

  function releaseCategory(release, request) {
    const category = String(request.cat === 'all' ? release.category || '' : request.cat || '').toLowerCase();
    const type = { movie: 'movies', movies: 'movies', tv: 'tv', anime: 'anime', ebook: 'ebooks', ebooks: 'ebooks', books: 'ebooks' }[category];
    if (type) return type;
    if (request.mk) return request.mk === 'book' ? 'ebooks' : kindCat(request.mk);
    return /\bS\d{1,2}([ ._-]*E\d{1,3}|\b)|\b\d{1,2}x\d{1,3}\b/i.test(release.title || '') ? 'tv' : 'movies';
  }

  SH.getrel = p => {
    const r = S.sheet?.item || {};
    const busy = submittingReleases.has(r.magnet);
    const what = p.se ? `${p.mt} · Season ${p.se}${p.ep ? ' · Episode ' + p.ep : ''}` : p.mt;
    const meta = [r._q, fmtBytes(r.size_bytes), `${r.seeders || 0} sharing`, srcName(r.source)].filter(Boolean).join(' · ');
    return requestSheet('Get this release', { icon: 'get', t: what, s: r.title || '', x: `<div class="r3">${esc([meta, releaseCoverage(r.title, p)].filter(Boolean).join(' · '))}</div>` },
      { label: 'Get', action: 'getrel', enabled: r.magnet && !S.sheet?.blocked }, busy, S.sheet?.error);
  };
  async function getRelease() {
    const sheet = S.sheet;
    if (sheet?.n !== 'getrel') return;
    const { p, item: r } = sheet;
    if (!r?.magnet || submittingReleases.has(r.magnet)) return;
    submittingReleases.add(r.magnet);
    sheet.error = '';
    render(true);
    const season = p.se ? +p.se : null;
    const episode = season && p.ep ? +p.ep : null;
    const title = season ? `${p.mt} S${String(season).padStart(2, '0')}${episode ? 'E' + String(episode).padStart(2, '0') : ''}` : (p.my ? `${p.mt} (${p.my})` : p.mt);
    try {
      const category = releaseCategory(r, p);
      const mediaType = { movies: 'movie', tv: 'tv', anime: 'anime', ebooks: 'book' }[category];
      const result = await API.torrentDownload(r.magnet, title, category, {
        media_title: p.mt, media_year: p.my || '', media_type: mediaType, season, episode,
        ...(category === 'ebooks' ? { book_auto_import: true } : {}),
      });
      if (!result?.id || result.success === false) throw new Error(result?.detail || "Atrium did not confirm the download.");
      if (S.sheet === sheet) closeSheet();
      if (result?.id && ['queued', 'downloading', 'processing'].includes(result.status)) {
        const id = String(result.id);
        recentlyQueued.add(id);
        setTimeout(() => { recentlyQueued.delete(id); render(true); }, 12000);
      }
      refresh('torrents', 'dash');
      store('queue')?.poll?.();
      toast('Added to Downloads', { detail: title, ic: 'dl', btn: 'View downloads', run: () => navTo('dl'), long: true });
    } catch (e) {
      sheet.error = e.status === 503 && (!e.data?.detail || e.message === "Response")
        ? "The server didn’t answer. Check Downloads before trying again."
        : e.message || "Couldn’t start the download";
      if (e.status === 409) sheet.blocked = true;
      if (S.sheet !== sheet) toast('Couldn’t start the download', { detail: sheet.error, ic: 'warn', long: true });
    } finally {
      submittingReleases.delete(r.magnet);
      render(true);
    }
  }

  /* ---------- Music requests ---------- */
  // Song art for request results and the request queue. Look the song up in
  // the artwork catalogue (as desktop does), a few at a time; until then, or
  // if nothing matches, use the YouTube thumbnail, then the gradient.
  const artQ = [];
  let artBusy = 0;
  function artPump() {
    while (artBusy < 3 && artQ.length) {
      const [q, done] = artQ.shift();
      artBusy++;
      API.musicArtworkSearch(q, 4).then(v => {
        const list = items(v);
        const hit = list.map(x => x.imageUrl || x.thumbUrl || '').find(Boolean) || '';
        done.ok(hit);
      }).catch(done.no).finally(() => { artBusy--; artPump(); });
    }
  }
  const artLookup = q => new Promise((ok, no) => { artQ.push([q, { ok, no }]); artPump(); });
  function songArtQuery(r) {
    const title = String(r.clean_title || r.title || '').replace(/\.(mp3|flac|m4a|ogg|opus|wav|aac)$/i, '');
    const by = String(r.artist || r.uploader || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
    if (!title) return '';
    const bare = x => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    return (r.provider === 'youtube' || !r.provider) && by && !bare(title).includes(bare(by)) && !/^\w+\d{3,}$/.test(by) ? `${by} ${title}` : title;
  }
  function songArt(r, lookup = true) {
    const direct = r.artworkUrl || r.artwork_url || r.coverArtUrl || r.imageUrl || '';
    if (direct) return direct;
    const q = songArtQuery(r).slice(0, 120);
    const thumb = r.thumbnail || r.thumb || '';
    if (!q) return thumb;
    if (lookup) need('mart:' + q.toLowerCase(), () => artLookup(q), 86400000);
    return val('mart:' + q.toLowerCase()) || thumb;
  }
  const songImg = (r, lookup = true) => ({ img: songArt(r, lookup), imgc: 'sq', alt: r.clean_title || r.title || 'Song' });
  const musicRequestKey = row => 'music-request:' + JSON.stringify([
    API.cacheIdentity(), row.provider, row.sourceRef || row.url || row.webpage_url || row.id || row.title,
  ]);
  function musicRequestState(row) {
    const local = ui(musicRequestKey(row));
    if (local === 'busy') return local;
    if (row.request_state === 'in_library' || row.request_state === 'requested') return row.request_state;
    return local?.until > Date.now() ? local.state : '';
  }
  function musicCatalogList(rows, key) {
    LISTS[key] = rows;
    return group(rows.map((r, i) => row({
      ...songImg(r, false), t: r.title || r.track || r.artist,
      s: r.type === 'artist' ? 'Artist · Browse songs' : [r.artist, r.album].filter(Boolean).join(' · '),
      chev: 1, ...(r.type === 'artist' ? { go: 'musicsources' } : { sheet: 'musicchoices', hold: 'musicchoices' }), p: { k: key, i },
    })));
  }
  function podcastShowCard(show, detailed = false) {
    return `<div class="ac"${B + go('podcastshow', { id: show.id })}>${img(detailed ? podcastArtwork(show) : show.artwork, 'aci', show.title)}<div class="pt">${esc(show.title)}</div><div class="ps">${esc(show.author)}</div></div>`;
  }
  function podcastEpisodeRows(key, entries, nextOffset = null) {
    LISTS[key] = entries;
    return entries.map(({ show, episode, cover, id }, i) => {
      const p = { k: key, i, id: show.id, nextOffset: nextOffset ?? '' };
      const more = `<button type="button" class="ib sm" data-sheet="podcastepisode" data-p="${esc(enc(p))}" aria-label="Episode options">${ic('more')}</button>`;
      return row({ img: (id ? cover : podcastArtwork(show, episode)), imgc: 'sq', t: episode.title,
        s: [show.title, podcastEpisodeMeta(episode), podcastSaves.has(podcastTransferKey(show, episode)) ? 'Downloading…' : ''].filter(Boolean).join(' · '), act: 'podcastdetail', p, right: `<button type="button" class="ib sm" aria-label="${podcastEpisodePlaying(show, episode) ? 'Pause episode' : 'Play episode'}"${act('podcastplay', p)}>${ic(podcastEpisodePlaying(show, episode) ? 'pause' : 'play')}</button>` + more });
    });
  }
  function podcastLibraryPage() {
    need('podcast-library', API.podcastLibrary, 30000);
    return gate(['podcast-library'], 'list', 'your podcast library', () => {
      const library = val('podcast-library');
      const following = Object.values(library.following);
      const saved = Object.values(library.saved);
      const favorites = Object.values(library.favorites);
      if (!(following.length || saved.length || favorites.length)) return empty({ ic: 'mic', t: 'Your podcast library is empty', s: 'Follow shows or save episodes from Discover.' });
      return (following.length ? H('Following') + `<div class="grid2">${following.map(({show}) => podcastShowCard(show, true)).join('')}</div>` : '') +
        group(podcastEpisodeRows('podcast-saved', saved), { h: 'Saved episodes' }) +
        group(podcastEpisodeRows('podcast-favorites', favorites), { h: 'Favorites' });
    });
  }
  async function updatePodcastLibrary(collection, showId, episodeId = '') {
    if (S.ui.podcastSaving) return;
    const current = val('podcast-library');
    const key = episodeId ? showId + ':' + episodeId : showId;
    if (!current) return;
    S.ui.podcastSaving = true;
    const identity = API.cacheIdentity(true);
    try {
      const library = await API.podcastLibrarySet(collection, showId, !current[collection][key], episodeId);
      if (identity !== API.cacheIdentity(true)) return;
      D['podcast-library'] = { status: 'ok', v: library, t: Date.now() };
      if (S.sheet?.n === 'podcastepisode') closeSheet();
    } catch (error) {
      toast(error.message || 'Could not update your podcast library');
    } finally {
      S.ui.podcastSaving = false;
      render(true);
    }
  }
  let podcastDownloadCovers = [];
  const podcastDownloadKey = () => 'podcast-downloads:' + API.cacheIdentity(true);
  const podcastTransferKey = (show, episode) => JSON.stringify([API.cacheIdentity(true), show.id, episode.id]);
  const podcastSaves = new Set();

  async function changePodcastDownload(show, episode, remove) {
    const owner = API.cacheIdentity(true);
    const key = podcastTransferKey(show, episode);
    if (podcastSaves.has(key)) return;
    podcastSaves.add(key);
    render(true);
    try {
      if (remove) await PiMediaOffline.removePodcast(show, episode);
      else await queuePodcastDownload(show, episode);
    } catch (error) {
      if (owner === API.cacheIdentity(true) && remove) toast(error.message || 'Could not remove the download');
    } finally {
      podcastSaves.delete(key);
      render(true);
    }
  }
  async function loadPodcastDownloads() {
    const owner = API.cacheIdentity(true);
    const entries = await PiMediaOffline.listPodcasts();
    if (owner !== API.cacheIdentity(true)) {
      releasePodcastCovers(entries);
      return [];
    }
    releasePodcastCovers(podcastDownloadCovers);
    podcastDownloadCovers = entries;
    return entries;
  }

  function downloadedPodcastsPage(showId) {
    const key = podcastDownloadKey();
    need(key, loadPodcastDownloads, 30000);
    return gate([key], 'list', 'downloaded episodes', () => {
      const entries = items(val(key)).filter(({ show }) => !showId || show.id === showId);
      return entries.length
        ? group(podcastEpisodeRows('podcast-downloaded', entries), { h: 'Downloaded episodes' })
        : empty({ ic: 'get', t: 'No downloaded episodes', s: 'Choose Download episode from any episode’s options while online.' });
    });
  }

  SH.podcastepisode = () => {
    const { show, episode, cover } = S.sheet?.item || {};
    if (!episode) return { title: 'Episode options', body: '' };
    const offline = podcastIsOffline();
    const downloadsKey = podcastDownloadKey();
    need(downloadsKey, loadPodcastDownloads, 30000);
    const downloads = val(downloadsKey);
    const downloaded = downloads?.find(row => row.show.id === show.id && row.episode.id === episode.id);
    const busy = podcastSaves.has(podcastTransferKey(show, episode));
    const download = downloads && (downloaded || !offline)
      ? group([row({ icon: downloaded ? 'trash' : 'get', t: busy ? 'Downloading…' : downloaded ? 'Remove download' : 'Download episode',
        act: busy ? '' : 'podcastdownload', p: { remove: downloaded ? '1' : '0' } })])
      : '';
    let actions = '';
    if (!offline) {
      need('podcast-library', API.podcastLibrary, 30000);
      const library = val('podcast-library');
      const key = show.id + ':' + episode.id;
      const options = [['saved', 'bookmark', 'Save episode', 'Remove from Saved'], ['favorites', 'heart', 'Favorite', 'Remove from Favorites']];
      if (library) actions = group(options.map(([collection, icon, add, remove]) => row({
        icon, t: library[collection][key] ? remove : add, act: 'podcastlibrary', p: { collection, id: show.id, episode: episode.id },
      })));
    }
    return { title: 'Episode options', body: group([row({
      img: cover || downloaded?.cover || (offline ? '' : podcastArtwork(show, episode)),
      imgc: 'sq', t: episode.title, s: show.title,
    })]) + download + actions };
  };
  const podcastQuery = () => String(S.ui.podcastQueryRun || '').trim();
  function podcastRetry(message) {
    return group([row({
      icon: 'retry', t: S.ui.podcastSyncing ? 'Reconnecting…' : 'Try again', s: message,
      act: S.ui.podcastSyncing ? '' : 'podcastrefresh',
    })]);
  }

  async function refreshPodcastPage(checkConnection = true) {
    if (S.ui.podcastSyncing) return;
    const { r, p } = cur();
    const owner = API.cacheIdentity(true);
    const query = podcastQuery();
    const section = r === 'podcasts' ? selectedPageTab(r, p) : '';
    const [key, load] = r === 'podcastshow'
      ? [`podcast:${p.id}:0`, () => API.podcastEpisodes(p.id, 0, true)]
      : section === 'library'
        ? ['podcast-library', API.podcastLibrary]
        : ['podcasts:' + query, () => API.podcastSearch(query, true)];
    S.ui.podcastSyncing = true;
    S.ui.podcastRefreshError = '';
    render(true);
    try {
      if (checkConnection && !await app()?.syncServer()) throw new Error('Can’t reach Atrium.');
      await D[key]?.p;
      if (owner !== API.cacheIdentity(true)) return;
      if (D[key]) D[key].status = 'retry';
      const data = need(key, load);
      await data.p;
      if (!data.refreshSucceeded) throw new Error('Couldn’t refresh podcasts.');
    } catch (error) {
      if (owner === API.cacheIdentity(true)) S.ui.podcastRefreshError = error.message;
    } finally {
      S.ui.podcastSyncing = false;
      render(true);
    }
  }
  R.podcasts = {
    tab: 'music', title: 'Podcasts', large: 'Podcasts',
    body(p) {
      const tab = selectedPageTab('podcasts', p);
      if (tab === 'downloads') return downloadedPodcastsPage();
      if (tab === 'library') {
        const offline = podcastIsOffline();
        const data = offline ? D['podcast-library'] : need('podcast-library', API.podcastLibrary, 30000);
        const issue = S.ui.podcastRefreshError || (offline ? 'The podcast library is offline.' : data?.status === 'error' ? 'Couldn’t load your podcast library.' : '');
        return (issue ? podcastRetry(issue) : '') + (data?.v || data?.status === 'loading' ? podcastLibraryPage() : '');

      }
      const query = podcastQuery();
      const key = 'podcasts:' + query;
      const data = need(key, () => API.podcastSearch(query), 300000);
      const search = field('podcastQuery', 'Search podcasts', 'podcastsearch', null, 550);
      const issue = !S.ui.podcastSyncing && (S.ui.podcastRefreshError ||
        (podcastIsOffline() ? 'You’re offline.' : data.status === 'error' ? 'Couldn’t load podcasts.' : ''));
      const status = issue ? podcastRetry(issue) : '';
      const shows = items(val(key));
      const content = shows.length
        ? H(query ? 'Search results' : 'Top shows') + `<div class="grid2">${shows.map(show => podcastShowCard(show)).join('')}</div>`
        : (data.status === 'loading' && !issue ? skel('list') : !issue ? empty({ ic: 'mic', t: 'No podcasts found' }) : '');
      return search + status + content;
    },
  };
  R.podcastshow = {
    tab: 'music', title: 'Podcast',
    body(p) {
      if (podcastIsOffline()) return podcastRetry(S.ui.podcastRefreshError || 'This show is offline.') + downloadedPodcastsPage(p.id);
      need('podcast-library', API.podcastLibrary, 30000);
      const pages = [];
      let offset = 0;
      while (offset != null) {
        const key = 'podcast:' + p.id + ':' + offset;
        const pageOffset = offset;
        need(key, () => API.podcastEpisodes(p.id, pageOffset), 300000);
        pages.push(key);
        const data = val(key);
        offset = data?.next_offset;
        if (offset == null || offset > (p.offset || 0)) break;
      }
      if (D[pages[0]]?.status === 'error') return podcastRetry(S.ui.podcastRefreshError || 'Couldn’t load episodes.');
      return gate([pages[0]], 'list', 'episodes', () => {
        const first = val(pages[0]);
        const loaded = pages.map(val).filter(Boolean);
        const last = loaded.at(-1);
        const pending = D[pages.at(-1)];
        const listKey = 'podcast-episodes:' + p.id;
        const entries = pages.flatMap(key => (val(key)?.episodes || []).map(episode => ({show: first.show, episode})));
        const library = val('podcast-library');
        const followed = !!library?.following[first.show.id];
        const follow = library ? `<button type="button" class="ib" aria-label="${followed ? 'Unfollow show' : 'Follow show'}" aria-pressed="${followed}"${act('podcastlibrary', { collection: 'following', id: first.show.id })}>${ic(followed ? 'check' : 'plus')}</button>` : '';
        return group([row({ img: podcastArtwork(first.show), imgc: 'sq', t: first.show.title, s: first.show.author, right: follow })]) +
          (entries.length ? group(podcastEpisodeRows(listKey, entries, last.next_offset), { h: 'Episodes' }) : empty({ ic: 'mic', t: 'No public audio episodes' })) +
          (last.next_offset != null ? group([row({
            icon: pending?.status === 'error' ? 'retry' : 'plus',
            t: pending?.status === 'loading' ? 'Loading episodes…' : pending?.status === 'error' ? 'Retry loading episodes' : 'Load more episodes',
            act: pending?.status !== 'loading' ? 'podcastmore' : '', p: { id: p.id, offset: last.next_offset },
          })]) : '');
      });
    },
  };
  R.podcastdetail = {
    tab: 'music', title: 'Episode',
    body(p) {
      const original = p.entry;
      if (!original?.show || !original?.episode) return empty({ic:'mic',t:'Episode unavailable',s:'Go back and choose another episode.'});
      const offline = podcastIsOffline(), key = 'podcast-detail:' + original.show.id + ':' + original.episode.id;
      if (!offline && original.episode.description == null) need(key, () => API.podcastEpisode(original.show.id, original.episode.id), 300000);
      const detail = val(key) || original, {show, episode} = detail;
      const downloadKey = podcastDownloadKey();
      need(downloadKey, loadPodcastDownloads, 30000);
      const downloaded = val(downloadKey)?.find(row => row.show.id === show.id && row.episode.id === episode.id);
      if (!offline) need('podcast-library', API.podcastLibrary, 30000);
      const library = val('podcast-library'), id = show.id + ':' + episode.id;
      const busy = podcastSaves.has(podcastTransferKey(show, episode));
      const art = downloaded?.cover || (offline ? '' : podcastArtwork(show, episode));
      const playing = podcastEpisodePlaying(show, episode);
      const button = (label, action, params = {}, disabled = false, primary = false, pressed = null) =>
        `<button type="button" class="${primary ? 'primary' : ''}"${disabled ? ' disabled' : act(action, params)}${pressed == null ? '' : ` aria-pressed="${pressed}"`}>${esc(label)}</button>`;
      let actions = button(playing ? 'Pause episode' : 'Play episode', 'podcastdetailplay', {}, false, true);
      if (!offline && library) {
        actions += button(library.saved[id] ? 'Saved' : 'Save episode', 'podcastlibrary', {collection:'saved',id:show.id,episode:episode.id}, S.ui.podcastSaving, false, !!library.saved[id]);
        actions += button(library.favorites[id] ? 'Favorited' : 'Favorite', 'podcastlibrary', {collection:'favorites',id:show.id,episode:episode.id}, S.ui.podcastSaving, false, !!library.favorites[id]);
      }
      if (downloaded || !offline) actions += button(busy ? 'Downloading…' : downloaded ? 'Remove download' : 'Download episode', 'podcastdetaildownload', {remove:downloaded ? '1' : '0'}, busy || !val(downloadKey));
      let notes = `<p>${esc(episode.description || downloaded?.episode.description || (offline ? 'Show notes aren’t saved for this download.' : 'No show notes were provided for this episode.'))}</p>`;
      if (!offline && original.episode.description == null && D[key]?.status === 'loading') notes = '<p role="status">Loading show notes…</p>';
      if (!offline && D[key]?.status === 'error') notes = '<p role="alert">Could not load show notes.</p>' + button('Try again','podcastdetailretry');
      return `<article class="podcast-detail"><div class="podcast-detail-art">${art ? img(art, '', '', true) : ic('mic')}</div><small class="podcast-detail-eyebrow">PODCAST EPISODE</small><h1>${esc(episode.title)}</h1>` +
        (offline ? `<p class="podcast-detail-show">${esc(show.title)}</p>` : `<button type="button" class="podcast-detail-show"${go('podcastshow',{id:show.id})}>${esc(show.title)}${ic('chev')}</button>`) +
        `<p class="podcast-detail-meta">${esc(podcastEpisodeMeta(episode))}</p><div class="podcast-detail-actions">${actions}</div><section class="podcast-detail-notes" aria-label="Show notes"><h2>About this episode</h2>${notes}</section></article>`;
    },
  };
  R.musicfind = {
    tab: 'music', large: 'Request music', title: 'Request music',
    body(p) {
      if (p.q && S.ui.mq === undefined) { S.ui.mq = p.q; S.ui.mqRun = p.q; }
      const q = (S.ui.mqRun || '').trim();
      let h = field('mq', 'Song, artist or album', 'musicq', null, 550);
      if (!q) return h + group([row({ icon: 'info', t: 'Find a song', s: 'Choose a song from the catalogue, then review the recommended source. Atrium reuses matching music already on the server.' })]) +
        (musicRequests().length ? H('Your requests', { go: 'musicreqs' }) + group(musicRequests().slice(0, 4)) : '');
      const key = 'mcatalog:' + q;
      const e = need(key, () => API.musicCatalogSearch(q, 25), 120000);
      if (e.status === 'loading') return h + skel('list');
      if (e.status === 'error') h += group([row({ icon: 'warn', t: 'Catalogue unavailable', s: 'Try again or search download sources directly.', right: btn('Retry', { sm: 1, act: 'retry' }) })]);
      else {
        const rows = items(e.v);
        h += rows.length ? musicCatalogList(rows, key) : empty({ ic: 'note', t: `Nothing found for “${q}”`, s: 'Try the artist and song name together.' });
      }
      return h + group([row({ icon: 'search', t: 'Search download sources', s: q, chev: 1, go: 'musicsources', p: { q } })]);
    },
  };
  function musicSources(selected) {
    const q = [selected.artist, selected.track || selected.title].filter(Boolean).join(' ');
    need('mprov', () => API.musicProviders(), 600000);
    const configured = items((val('mprov') || {}).providers || []).filter(r => r.enabled !== false && r.supportsSearch !== false);
    const providers = configured.length ? configured : [{ id: 'youtube' }];
    const responses = providers.map(pr => ({ provider: pr.id, entry: need('mus:' + pr.id + ':' + q, () => API.musicSearch(q, 8, pr.id), 45000) }));
    const pending = responses.some(r => r.entry.status === 'loading');
    const sources = API.musicRankSources(responses.flatMap(({ provider, entry }) => items(entry.v).map(r => ({ ...r, provider: r.provider || provider }))), selected);
    const key = 'msources:' + JSON.stringify([selected.id || '', q]);
    LISTS[key] = sources.map(r => ({ ...r, catalogSong: selected.artist ? selected : null }));
    return { pending, sources: LISTS[key], key, failed: responses.some(r => r.entry.status === 'error') };
  }
  R.musicsources = {
    tab: 'music', title: 'Find a song',
    body(p) {
      const selected = LISTS[p.k]?.[+p.i] || { title: p.q || '', track: p.q || '' };
      if (selected.type === 'artist') {
        const key = 'martist:' + selected.artist;
        const e = need(key, () => API.musicCatalogSearch(selected.artist, 25), 120000);
        if (e.status === 'loading') return skel('list');
        if (e.status === 'error') return empty({ ic: 'warn', t: 'Songs unavailable', b: btn('Retry', { act: 'retry' }) });
        const rows = items(e.v).filter(r => r.type === 'track' && String(r.artist).toLowerCase() === String(selected.artist).toLowerCase());
        return H(selected.artist) + (rows.length ? musicCatalogList(rows, key) : empty({ ic: 'note', t: 'No songs found' }));
      }
      let h = group([row({ ...songImg(selected, false), t: selected.track || selected.title, s: [selected.artist, selected.album].filter(Boolean).join(' · ') })]);
      const { pending, sources, key, failed } = musicSources(selected);
      if (pending) h += group([row({ icon: 'search', t: 'Finding the best source…' })]);
      if (!sources.length) return h + (pending ? skel('list') : empty({ ic: 'note', t: 'No source found', s: 'Try again or choose another song.', b: btn('Retry', { act: 'retry' }) }));
      h += group(LISTS[key].map((r, i) => {
        const state = musicRequestState(r);
        const label = state === 'busy' ? 'Adding…' : state === 'in_library' ? 'In your library' : state === 'requested' ? 'Requested' : '+ Library';
        const preview = r.provider === 'youtube' ? `<button class="ib sm"${act('mprev', { k: key, i })} aria-label="Preview">${ic('play')}</button>` : '';
        return row({ ...songImg(selected.artist ? selected : r, false), t: r.clean_title || r.title,
          s: [i === 0 && !pending ? 'Recommended' : '', srcName(r.provider), r.uploader, r.duration ? `${Math.floor(r.duration / 60)}:${String(Math.round(r.duration % 60)).padStart(2, '0')}` : ''].filter(Boolean).join(' · '),
          right: preview + btn(label, { sm: 1, k: softK(), sheet: 'getmusic', p: { k: key, i }, dis: !!state, busy: state === 'busy' }),
        });
      }), { h: 'Sources', f: 'An existing matching recording is reused first. Each person keeps their own library.' });
      if (failed) h += group([row({ icon: 'warn', t: 'Some sources did not answer', right: btn('Retry', { sm: 1, act: 'retry' }) })]);
      return h;
    },
  };
  SH.musicdownload = p => {
    need('musicQueue', null, 15000);
    const item = mreqAll().find(x => mreqId(x) === p.id);
    if (!item) return { title: 'Download details', body: D.musicQueue?.status === 'error' ? errState('download details') : skel('list') };
    const st = mreqSt(item), active = mreqActive(item), paused = st === 'PAUSED', csv = isCsvImport(item);
    const percent = Math.max(0, Math.min(100, Math.round(Number(item.downloadPercent || 0))));
    return {
      title: csv ? 'Playlist import' : 'Download details',
      body: group([
        row({ ...mreqArt(item), t: songTitle(item.track || item.title) || 'Music download',
          s: musicDownloadStatus(item), v: st === 'PROCESSING' || paused ? percent + '%' : '',
          x: st === 'PROCESSING' || paused ? bar(percent, { wavy: !paused }) : '' }),
        item.csvTrack && active ? row({ icon: 'note', t: item.csvTrack }) : '',
        item.message && !active ? row({ icon: 'info', t: item.message }) : '',
      ]) + group([
        active ? row({ icon: paused ? 'play' : 'pause', t: paused ? 'Resume' : 'Pause', act: 'mpause', p: { id: p.id, op: paused ? 'resume' : 'pause' } }) : '',
        active ? row({ icon: 'x', t: 'Cancel download', danger: 1, sheet: 'musiccancel', p }) : '',
        csv && !active ? row({ icon: 'list', t: item.csvReviewCount ? 'Review missing songs' : 'Review import',
          s: item.csvReviewCount ? item.csvReviewCount + ' songs need a match' : '', chev: 1, go: 'csvreview', p }) : '',
        csv && item.csvPlaylistId ? row({ icon: 'queue', t: 'Open playlist', chev: 1,
          go: 'playlist', p: { id: item.csvPlaylistId, name: item.title } }) : '',
        mreqFailed(item) ? row({ icon: 'retry', t: 'Retry download', act: 'mretry', p }) : '',
      ]),
    };
  };
  SH.musiccancel = p => ({
    title: 'Cancel this download?',
    body: group([row({ icon: 'x', t: 'Cancel download', danger: 1, act: 'mcancel', p }),
      row({ icon: 'back', t: 'Keep downloading', sheet: 'musicdownload', p })]),
  });

  R.csvreview = {
    tab: 'music', title: 'Review import', large: 'Review import',
    body(p) {
      const key = 'csv-review:' + p.id;
      need(key, () => API.musicCsvReview(p.id), 30000);
      return gate([key], 'list', 'this playlist import', () => {
        const review = val(key);
        const rows = items(review);
        LISTS[key] = rows;
        return group([
          row({ tile: ['queue', '#ff2d55'], t: review.title, s: rows.filter(track => !track.resolved).length + ' songs to review' }),
          review.playlist_id ? row({ icon: 'queue', t: 'Open playlist', chev: 1, go: 'playlist', p: { id: review.playlist_id, name: review.title } }) : '',
        ]) + (rows.length ? group(rows.map((track, i) => row({ icon: track.resolved ? 'check' : 'note', t: track.title,
          s: [track.artist, track.resolved ? 'Matched' : track.reason].filter(Boolean).join(' · '), chev: !track.resolved,
          go: track.resolved ? '' : 'csvsong', p: { id: p.id, k: key, i } })), { h: 'Songs from the CSV' })
          : empty({ ic: 'check', t: 'No songs need review' }));
      });
    },
  };
  R.csvsong = {
    tab: 'music', title: 'Match a song', large: 'Match a song',
    body(p) {
      const track = LISTS[p.k]?.[+p.i];
      if (!track) return empty({ ic: 'note', t: 'Song unavailable' });
      const query = [track.artist, track.title].filter(Boolean).join(' ');
      const key = 'csv-song:' + p.id + ':' + track.index;
      need(key, () => API.naviSearch(query), 15000);
      const matches = items(val(key));
      LISTS[key] = matches;
      const review = val(p.k) || {};
      return group([
        row({ tile: ['note', '#ff2d55'], t: track.title, s: [track.artist, track.album, track.reason].filter(Boolean).join(' · ') }),
        row({ icon: 'list', t: 'Choose a download source', chev: 1, go: 'musicsources', p: { k: p.k, i: p.i } }),
        row({ icon: 'retry', t: 'Check library again', act: 'csvcheck', p: { key, q: query } }),
      ]) + (D[key]?.status === 'loading' ? skel('list') : matches.length ? group(matches.map((song, i) => row({
        img: naviCover(song), imgc: 'sq', t: song.title, s: [song.artist, song.album].filter(Boolean).join(' · '),
        right: btn(review.playlist_id ? 'Add' : 'Use this', { sm: 1, k: softK(), act: 'csvresolve', p: { id: p.id, index: track.index, k: key, i } }),
      })), { h: 'In your library' }) : empty({ ic: 'note', t: 'No library matches yet', s: 'Choose a download source, then check again after it imports.' }));
    },
  };
  R.musicreqs = {
    tab: 'music', large: 'Your requests', title: 'Your requests',
    body() {
      need('musicQueue', null, 8000);
      return gate(['musicQueue'], 'list', 'requests', () => {
        const all = mreqAll();
        const now = all.filter(mreqActive);
        const hist = all.filter(x => !mreqActive(x)).sort((a, b) => mreqTs(b) - mreqTs(a));
        let h = group(now.map(mreqRow), { h: 'Downloading' });
        h += group(hist.slice(0, 30).map(mreqRow), { h: 'Earlier' });
        if (!now.length && !hist.length) h = empty({ ic: 'note', t: 'No requests yet', s: 'Songs you ask for show up here while they download.', b: btn('Request music', { go: 'musicfind' }) });
        return h + group([row({ tile: ['plus', '#ff2d55'], t: 'Request music', chev: 1, go: 'musicfind' })]);
      });
    },
  };

  /* ---------- Books ---------- */
  const bookDirect = b => !!(b && b.direct_download !== false && b.download_url && ['oceanofpdf', 'gutenberg'].includes(b._src || b.source));
  const bookSourceName = b => ({ oceanofpdf: 'OceanofPDF', gutenberg: 'Project Gutenberg', piratebay: 'Torrent' })[(b && (b._src || b.source)) || ''] || '';
  const bookDownloadKey = b => 'book-download:' + JSON.stringify([b._src || b.source, b.id || b.download_url || b.title, b.extension || b.format]);
  function bookResultCover(book) {
    const viewCover = view('.booksCinemaPage')?.bookCatalogCoverUrl?.(book);
    if (viewCover) {
      API.primeBookCoverAuth?.();
      return viewCover + '&search_result=true';
    }
    const title = String(book.title || book.name || '').trim();
    const isbn = String(book.isbn || book.isbn13 || book.isbn_13 || '').replace(/[^0-9Xx]/g, '');
    if (!title && !isbn) return bookCover(book);
    const params = new URLSearchParams({ search_result: 'true', title: title.slice(0, 200), author: String(book.author || '').slice(0, 120) });
    if (isbn.length === 10 || isbn.length === 13) params.set('isbn', isbn);
    const hint = [book.coverUrl, book.cover_url, book.thumbnail, book.image].find(url => /^https?:\/\//i.test(url || ''));
    if (hint) params.set('hint', hint.slice(0, 1500));
    API.primeBookCoverAuth?.();
    return '/api/v1/books/catalog-cover?' + params.toString();
  }
  function bookResultArt(book) {
    const url = bookResultCover(book);
    return `<span class="rimg po book-result-art" aria-hidden="true">${ic('book')}` +
      (url ? `<img data-book-result-art="${esc(url + '&art_only=true')}" alt="">` : '') + '</span>';
  }

  const bookArtQueue = new Set();
  const observedBookArt = new WeakSet();
  const pendingBookArt = new Set();
  let bookArtObserver;
  let activeBookArt = 0;
  function observeBookResultArt(view) {
    for (const image of pendingBookArt) {
      if (!image.isConnected) {
        bookArtObserver?.unobserve(image);
        pendingBookArt.delete(image);
      }
    }
    const images = view.querySelectorAll('img[data-book-result-art]');
    if (!images.length) return;
    if (!bookArtObserver && typeof IntersectionObserver === 'function') {
      bookArtObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (entry.isIntersecting) queueBookResultArt(entry.target);
        }
      }, { rootMargin: '96px' });
    }
    images.forEach(image => {
      if (observedBookArt.has(image)) return;
      observedBookArt.add(image);
      if (bookArtObserver) {
        pendingBookArt.add(image);
        bookArtObserver.observe(image);
      } else queueBookResultArt(image);
    });
  }

  function queueBookResultArt(target) {
    bookArtObserver?.unobserve(target);
    pendingBookArt.delete(target);
    bookArtQueue.add(target);
    pumpBookResultArt();
  }

  function pumpBookResultArt() {
    while (activeBookArt < 4 && bookArtQueue.size) {
      const image = bookArtQueue.values().next().value;
      bookArtQueue.delete(image);
      if (!image.isConnected) continue;
      activeBookArt++;
      loadBookResultArt(image).catch(() => {}).finally(() => {
        activeBookArt--;
        pumpBookResultArt();
      });
    }
  }

  async function loadBookResultArt(image) {
    const url = image.dataset.bookResultArt;
    for (let attempt = 0; attempt < 4 && image.isConnected; attempt++) {
      const response = await fetch(url);
      if (response.status === 202) {
        await new Promise(resolve => setTimeout(resolve, 1800));
        continue;
      }
      if (!response.ok || !/^image\/(?:jpeg|png|webp|gif|avif)\b/i.test(response.headers.get('content-type') || '')) return;
      const art = await response.blob();
      if (!image.isConnected || image.dataset.bookResultArt !== url) return;
      const object = URL.createObjectURL(art);
      image.onload = () => { image.classList.add('has-art'); URL.revokeObjectURL(object); };
      image.onerror = () => URL.revokeObjectURL(object);
      image.src = object;
      return;
    }
  }

  R.bookfind = {
    tab: 'read', large: 'Find books', title: 'Find books',
    body(p) {
      if (p.q && S.ui.bq === undefined) { S.ui.bq = p.q; S.ui.bqRun = p.q; }
      const q = String(p.q ?? S.ui.bqRun ?? '').trim();
      let h = field('bq', 'Title or author', 'bookq', null, 650);
      if (!q) return h + group([row({ icon: 'info', t: 'Find an ebook', s: 'Search by title or author. Get saves it to your library on the server; then read it here or send it to your Kindle or Kobo.' })]);
      const k = 'bsearch:' + q;
      const e = need(k, () => {
        const books = view('.booksCinemaPage');
        return books?.searchOceanEditions ? books.searchOceanEditions(q, 20) : API.booksSearch(q, 'oceanofpdf', 20);
      }, 300000);
      const last = S.ui.bqLast && D[S.ui.bqLast] && D[S.ui.bqLast].status === 'ok' ? S.ui.bqLast : '';
      const lk = e.status === 'loading' && last ? last : k;
      if (lk === k && e.status === 'ok') S.ui.bqLast = k;
      if (lk !== k) h += `<div class="pad"><div class="fhint">Searching for “${esc(q)}”…</div></div>`;
      return h + gate([lk], 'list', 'book search', () => {
        const list = items(val(lk));
        LISTS[lk] = list;
        const res = val(lk) || {};
        // Say why when the direct source is down, instead of a bare "no results".
        const why = String(res.message || (res.provider && res.provider.message) || '').trim();
        const torrents = btn('Search torrents instead', { k: softK(), act: 'findtorrent', p: { q, cat: 'ebooks' } });
        if (!list.length) return empty({ ic: 'book', t: `No ebooks for “${q}”`, s: why || 'Try the title only, or check the spelling.', b: torrents });
        const note = why ? banner({ k: 'info', ic: 'info', t: 'Only some editions are available', s: why, b: btn('Torrents', { sm: 1, k: softK(), act: 'findtorrent', p: { q, cat: 'ebooks' } }) }) : '';
        return note + group(list.map((b, i) => {
          const st = ui(bookDownloadKey(b));
          const label = st === 'busy' ? 'Getting…' : st === 'done' ? 'Downloaded' : (bookDirect(b) ? 'Get' : 'Find');
          return row({ lead: bookResultArt(b), t: b.title || 'Book', s: [b.author, b.year, (b.extension || b.format || '').toUpperCase(), bookSourceName(b)].filter(Boolean).join(' · '),
            right: btn(label, { sm: 1, k: softK(), sheet: 'getbook', p: { k: lk, i }, dis: !!st }) });
        }));
      });
    },
  };
  SH.getbook = () => {
    const b = S.sheet?.item || {};
    const direct = bookDirect(b);
    return requestSheet(direct ? 'Get this book' : 'Find this book', {
      lead: b.title ? bookResultArt(b) : '', t: b.title || 'Book',
      s: [b.author, (b.extension || b.format || '').toUpperCase(), bookSourceName(b)].filter(Boolean).join(' · '),
    }, { label: direct ? 'Get' : 'Search ebook releases', action: 'bookget', enabled: Boolean(b.title) },
    S.sheet?.busy, S.sheet?.error);
  };
  function musicPreviewItem(result) {
    const url = result.url || result.webpage_url;
    return { key: 'pm3prev:' + url, id: url, url, title: result.clean_title || result.title,
      sub: result.uploader || 'Preview', provider: 'youtube', previewOnly: true,
      duration: result.duration || 0, artworkUrl: songArt(result, false) };
  }
  SH.musicchoices = p => {
    const sheet = S.sheet;
    const song = sheet?.item;
    if (!song) return { title: 'Song unavailable', body: '' };
    const query = [song.artist, song.track || song.title].filter(Boolean).join(' ');
    const libraryKey = 'nav-search:' + query;
    const simplify = text => String(text || '').trim().toLowerCase();
    if (API.naviSearch && query && !app()?.offlineMode) need(libraryKey, () => API.naviSearch(query));
    const local = [...items(val(libraryKey)), ...items(val('naviSongs'))].find(track =>
      simplify(song.track || song.title) === simplify(track.title) && simplify(song.artist) === simplify(track.artist));
    if (local) LISTS[libraryKey] = [local];
    const existing = local ? { k: libraryKey, i: 0 } : null;
    const { pending, sources } = musicSources(song);
    const recommended = sources[0];
    const preview = sources.find(row => row.provider === 'youtube' && row.url);
    if (!pending && preview && sheet.warmedPreview !== preview.url) {
      sheet.warmedPreview = preview.url;
      store('previewPlayer')?.warm?.(musicPreviewItem(preview));
    }
    const state = recommended && musicRequestState(recommended);
    const body = group([row({ ...songImg(song, false), t: song.track || song.title, s: [song.artist, song.album].filter(Boolean).join(' · ') })]) +
      group([
        existing ? row({ icon: 'search', t: 'Locate song', act: 'locatesong', p: existing }) : '',
        existing ? row({ icon: 'play', t: 'Play song', act: 'playlist', p: existing }) : '',
        existing ? row({ icon: 'edit', t: 'Add to a playlist', sheet: 'addpl', p: existing }) : '',
        existing ? '' : row({ icon: 'plus', t: sheet.busy ? 'Adding…' : state === 'in_library' ? 'In your library' : state === 'requested' ? 'Requested' : 'Add to Library',
          s: pending ? 'Finding the recommended source…' : recommended ? srcName(recommended.provider) : 'No source found',
          act: !pending && recommended && !state && !sheet.busy ? 'mreq' : '' }),
        row({ icon: 'play', t: 'Preview', s: !preview && !pending ? 'Preview unavailable' : '', act: preview ? 'musicchoices-preview' : '' }),
        row({ icon: 'list', t: 'Choose Source', chev: 1, go: 'musicsources', p }),
      ]) + (sheet.error ? `<p class="pad" role="alert">${esc(sheet.error)}</p>` : '');
    return { title: 'Song options', body };
  };
  SH.getmusic = () => {
    const r = S.sheet?.item || {};
    return requestSheet('Request this song', {
      ...songImg(r.catalogSong || r, false), t: r.catalogSong?.track || r.clean_title || r.title || 'Song', s: [r.catalogSong?.artist || r.uploader, r.catalogSong?.album || srcName(r.provider)].filter(Boolean).join(' · '),
    }, { label: 'Add to library', action: 'mreq', enabled: !!S.sheet?.item }, S.sheet?.busy, S.sheet?.error);
  };

  function kindleSentToMe(book) {
    const username = String(app()?.user?.username || '').trim().toLowerCase();
    return !!username && (book?.book_activity?.kindle_users || []).some(user =>
      String(user.username || '').trim().toLowerCase() === username);
  }
  function kindleSendKey(book, email) {
    return JSON.stringify([app()?.user?.username, book.rel || book.path, email]);
  }
  R.book = {
    tab: 'read', kind: 'detail', cls: 'fullCoverDetail',
    hero(p) {
      const item = items(val('books'))[+p.i];
      return !app()?.offlineMode && !!item && !!bookCover(item);
    },
    title: p => { const it = items(val('books'))[+p.i]; return (it && it.title) || 'Book'; },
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
        const sent = kindleSentToMe(it);
        const send = [
          ...(sent ? [row({ icon: 'check', t: 'Sent to your Kindle' })] : []),
          ...kindles.map(e => {
            const busy = S.ui[kindleSendKey(it, e)] === 'sending';
            return row({ tile: ['tablet', '#ff8d28'], t: busy ? 'Sending…' : sent ? 'Send again' : 'Send to Kindle', s: e,
              ...(busy ? {} : { act: 'kindle', p: { i: p.i, e } }) });
          }),
          ...kobos.map(d => row({ tile: ['tablet', '#6155f5'], t: `Send to ${d.label || 'Kobo'}`, s: d.kepubify ? 'Converted to KEPUB first' : 'EPUB', act: 'kobo', p: { i: p.i, d: d.id } })),
        ];
        h += send.length ? group(send, { h: 'Send to e-reader' }) : group([row({ tile: ['tablet', '#8e8e93'], t: 'Set up Kindle or Kobo', s: 'Add your Kindle address or pair a Kobo once', chev: 1, go: 'ereaders' })], { h: 'Send to e-reader' });
        h += group([row({ icon: 'get', t: `Save to this ${phoneName()}`, s: 'Read it with no connection', act: 'bookoffline', p: { i: p.i } }), row({ icon: 'search', t: 'Find other editions', chev: 1, act: 'findbooks', p: { q: it.title } })]);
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
        const importing = store('queue')?.torrentImportProgress(t);
        const pr = pct(t.progress);
        let h = '';
        if (importing) h += banner({ k: 'info', ic: 'dl', t: importing.label, s: importing.message });
        else if (t.move_interrupted && t.status === 'staging_missing') h += banner({ k: 'warn', ic: 'warn', t: 'Move interrupted', s: t.review_reason || t.status_message, b: btn('Check again', { sm: 1, act: 'tq', p: { id: t.id, op: 'retry' } }) });
        else if (st === 'review') h += banner({ k: 'info', ic: 'link', t: t.move_interrupted ? 'Move interrupted' : 'Finished. Confirm where it goes', s: t.review_reason || 'Check the title and which files to keep, then Atrium files it into your library.', b: btn('Review', { sm: 1, go: 'review', p: { id: t.id, t: t.title || t.name || '' } }) });
        if (st === 'failed') h += banner({ k: 'warn', ic: 'warn', t: 'This download failed', s: t.error || t.message || 'Retrying usually fixes it. If not, find another release.' });
        if (st === 'paused') h += banner({ k: 'info', ic: 'pause', t: 'Paused', s: 'This download stays paused until you resume it.', b: btn('Resume', { sm: 1, act: 'tq', p: { id: t.id, op: 'resume' } }) });
        if (!importing && (st === 'active' || st === 'paused')) h += `<div class="pad">${bar(pr, { wavy: st === 'active' ? 1 : 0 })}<div class="dlst"><b>${pr}%</b><span>${esc([t.size ? `${fmtBytes(t.size * pr / 100)} of ${fmtBytes(t.size)}` : '', t.eta > 0 ? `about ${fmtDur(t.eta)} left` : ''].filter(Boolean).join(' · '))}</span></div></div>`;
        h += group([
          row({ t: 'Status', v: importing?.label || (st === 'active' ? (t.status === 'queued' ? 'Waiting' : 'Downloading') : st === 'paused' ? 'Paused' : st === 'review' ? 'Needs review' : st === 'failed' ? 'Failed' : 'Done') }),
          t.download_rate ? row({ t: 'Speed', v: `${(t.download_rate / 1048576).toFixed(1)} MB/s` }) : '',
          t.size ? row({ t: 'Size', v: fmtBytes(t.size) }) : '',
          t.category ? row({ t: 'Type', v: ({ movies: 'Movie', tv: 'TV', anime: 'Anime', music: 'Music', books: 'Book', ebooks: 'Book', audiobooks: 'Audiobook' })[t.category] || t.category }) : '',
          t.final_destination_path ? row({ t: 'Saved to', s: t.final_destination_path }) : '',
          t.updated_at ? row({ t: 'Updated', v: ago(t.updated_at) }) : '',
        ], { h: 'Details' });
        const actions = [];
        if (st === 'failed') actions.push(btn('Retry', { full: 1, ic: 'retry', act: 'tq', p: { id: t.id, op: 'retry' } }));
        if (canPause(t)) actions.push(btn('Pause download', { full: 1, ic: 'pause', k: softK(), act: 'tq', p: { id: t.id, op: 'pause' } }));
        if (st === 'paused') actions.push(btn('Resume download', { full: 1, ic: 'play', act: 'tq', p: { id: t.id, op: 'resume' } }));
        if (!importing && (st === 'active' || st === 'paused')) actions.push(btn('Cancel download', { full: 1, k: softK(), act: 'tq', p: { id: t.id, op: 'cancel' } }));
        if (!importing && ['failed', 'active', 'paused'].includes(st)) actions.push(btn('Find another release', { full: 1, k: softK(), go: 'find', p: { q: String(t.media_title || t.title || '').replace(/\s+S\d+.*$/i, '') } }));
        if (admin()) actions.push(btn('Check what went wrong', { full: 1, k: softK(), act: 'tq', p: { id: t.id, op: 'doctor' } }));
        if (actions.length) h += `<div class="pad stack">${actions.join('')}</div>`;
        const doc = D['doctor:' + t.id];
        if (doc && doc.status === 'ok') h += group((doc.v.checks || []).map(c => row({ icon: c.ok ? 'ccheck' : 'warn', t: c.name || 'Check', s: c.message || (c.ok ? 'OK' : 'Problem') })), { h: doc.v.summary || 'Checks' });
        if (!importing) h += group([row({ icon: 'trash', t: 'Remove from the list', danger: 1, sheet: 'tqdel', p: { id: t.id } })]);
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
    const fn = { retry: API.torrentRetry, pause: API.torrentPause, resume: API.torrentResume, cancel: API.torrentCancel, delete: API.torrentDelete, doctor: API.torrentDoctor }[p.op];
    if (!fn) return;
    try {
      const v = await fn(p.id);
      if (p.op === 'doctor') { D['doctor:' + p.id] = { status: 'ok', v: v || {}, t: Date.now() }; render(true); return; }
      refresh('torrents', 'dash');
      toast({ retry: 'Retrying', pause: 'Paused', resume: 'Resumed', cancel: 'Cancelled', delete: 'Removed' }[p.op]);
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
        if (k.sender_email) h += group([row({ icon: 'link', t: 'Copy Atrium’s sender address', s: k.sender_email, act: 'copy', p: { v: k.sender_email } })]);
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
          : banner({ ic: 'ccheck', t: 'Everything is running', s: v.checked_at ? 'Checked ' + ago(v.checked_at).toLowerCase() : '' });
        h += group(svc.map(([k, x]) => row({ tile: [x.ok ? 'ccheck' : 'warn', x.ok ? 'var(--tint)' : 'var(--red)'], t: SVC[k] || k, s: x.ok ? (x.latency_ms != null ? `${x.latency_ms} ms` : 'Online') : (x.message || 'Not responding') })), { h: 'Services' });
        if (admin()) h += group([row({ icon: 'sliders', t: 'More server settings', chev: 1, go: 'setadmin' })]);
        return h;
      });
    },
  };
  SH.nasreview = p => {
    const e = need('storcat', () => API.storageCategories(), 300000);
    const value = e.v || {};
    const disk = value.disk || {};
    const categories = (value.categories || []).filter(r => r.exists && r.size_bytes > 0).sort((a, b) => b.size_bytes - a.size_bytes);
    let body = group([row({ icon: 'disk', t: disk.free_bytes != null ? `${fmtBytes(disk.free_bytes)} available` : 'NAS storage',
      s: disk.used_pct != null ? `${Math.round(disk.used_pct)}% used` : p.message || 'Check what is using your space.' })]);
    if (e.status === 'loading' || S.ui.nasRefreshing) body += skel('list');
    else if (e.status === 'error') body += group([row({ icon: 'warn', t: 'Storage information unavailable', s: 'Try rescanning in a moment.' })]);
    else body += group(categories.slice(0, 6).map(r => row({ icon: 'folder', t: r.name, s: fmtBytes(r.size_bytes) })), { h: 'Space by category' });
    body += group([
      app()?.canAccessFiles ? row({ icon: 'folder', t: 'Browse files', chev: 1, go: 'files' }) : '',
      row({ icon: 'dl', t: 'Review downloads', chev: 1, go: 'dl' }),
      row({ icon: 'retry', t: S.ui.nasRefreshing ? 'Rescanning…' : 'Rescan sizes', act: 'nasrescan' }),
      row({ icon: 'x', t: S.sheet?.busy ? 'Clearing…' : 'Clear from Home', act: 'nasdismiss', p: { id: p.id || '' } }),
    ], { f: 'Clears this warning for your account for 7 days. Your files stay in place.' });
    if (S.sheet?.error) body += `<p class="pad" role="alert">${esc(S.sheet.error)}</p>`;
    return { title: 'NAS storage', body };
  };
  async function dismissNasAlert(p) {
    const sheet = S.sheet;
    if (!sheet || sheet.busy) return;
    const a = app();
    const alerts = [...(val('dash')?.alerts || []), ...(a?.activitySummary?.alertItems || [])];
    const ids = p.id ? [p.id] : [...new Set(alerts.filter(r => r.target === 'storage').map(r => r.id))];
    if (!ids.length) { sheet.error = 'Refresh Home and try again.'; render(true); return; }
    sheet.busy = true; sheet.error = ''; render(true);
    try {
      await Promise.all(ids.map(id => API.activityDismissAttention('alert:' + id)));
      if (D.dash?.v) D.dash.v.alerts = (D.dash.v.alerts || []).filter(r => !ids.includes(r.id));
      if (a?.activitySummary) {
        const remaining = (a.activitySummary.alertItems || []).filter(r => !ids.includes(r.id));
        a.activitySummary = { ...a.activitySummary, alerts: remaining.length, alertItems: remaining };
      }
      if (a?.notifications) {
        a.notifications = a.notifications.filter(n => typeof n.route?.nasStorage !== 'string' && !ids.includes(n.route?.alertId));
        a._saveNotifications?.();
      }
      if (S.sheet === sheet) closeSheet();
      refresh('dash');
      a?._loadActivityAlerts?.(true);
      toast('Cleared from Home');
    } catch (error) { sheet.error = error.message || 'Could not clear this warning.'; }
    finally { sheet.busy = false; render(true); }
  }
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

  /* ---------- Readers ---------- */
  // The full-screen readers stay the existing ones. When the reader closes,
  // you land back here, not on the old page behind it.
  let readerTimer = 0, readerWatch = null;
  function stopReaderWatch() { if (readerWatch) { try { window.Alpine.release(readerWatch); } catch { /* old Alpine */ } readerWatch = null; } }
  // While a reader is loading, the phone layout stays on screen ("hold") so
  // the old page behind it never flashes up. The reader covers it once open.
  function holdOn(on) {
    S.hold = !!on;
    if (!host) return;
    document.documentElement.classList.toggle('pm3-hold', S.hold);
    host.style.pointerEvents = S.hold ? 'none' : '';
    host.hidden = !S.on && !S.hold;
  }
  function readerMode(tab, open, isOpen, close, needsClose) {
    const stillOpen = needsClose || isOpen;
    if (!app()) return;
    holdOn(true);
    classic(tab, vw => {
      if (!vw) return false;
      const c = S.classic;
      if (c) c.close = () => { holdOn(false); try { if (stillOpen(vw) && close) close(vw); } catch { /* reader already gone */ } };
      Promise.resolve().then(() => open(vw)).then(result => {
        if (result === false && S.classic === c) exitClassic();
      }).catch(e => {
        if (S.classic === c) exitClassic();
        holdOn(false);
        toast((e && e.message) || "Couldn't open that");
      });
      clearInterval(readerTimer);
      stopReaderWatch();
      let seen = false, n = 0;
      const check = () => {
        if (S.classic !== c) { clearInterval(readerTimer); stopReaderWatch(); return; }
        if (isOpen(vw)) {
          seen = true;
          // Let the reader paint first, then uncover it.
          if (S.hold) requestAnimationFrame(() => requestAnimationFrame(() => { if (S.classic === c && isOpen(vw)) holdOn(false); }));
        }
        else if (seen) { clearInterval(readerTimer); stopReaderWatch(); exitClassic(); }
      };
      // React in the same frame the reader opens or closes, so neither the
      // phone page nor the old page shows for a moment in between.
      try { readerWatch = window.Alpine.effect(() => { isOpen(vw); Promise.resolve().then(check); }); } catch { readerWatch = null; }
      readerTimer = setInterval(() => {
        n += 1;
        check();
        if (!seen && n > 160 && S.classic === c) {
          clearInterval(readerTimer); stopReaderWatch(); exitClassic();
          toast("Couldn't open the reader");
        }
      }, 150);
      return true;
    }, 'Reader');
  }
  // The reader's own back button only changes the section (readerOpen stays
  // true), so "open" means the reader section is actually on screen.
  const mangaReader = (series, chapter, page) => readerMode('manga_cinema', async vw => {
    await vw.openSeries(series, false, { keepSection: true });
    await vw.openChapter(chapter, page != null ? { returnSection: 'library', pageIndex: page } : { returnSection: 'library' });
  }, vw => !!vw.readerOpen && vw.section === 'reader', vw => {
    if (vw.section === 'reader') vw.backToChapterList();
    if (vw.readerOpen) vw.closeReader();
  }, vw => !!vw.readerOpen || vw.section === 'reader');
  const offlineBookReader = item => readerMode('books', view => view.openOfflineBook(item),
    view => view.section === 'reader' && !!view.bookReaderItem, view => view.closeBookReader(), view => !!view.bookReaderItem);
  const bookReader = it => readerMode('books', vw => (vw.openSelectedReader ? vw.openSelectedReader(it) : vw.openBookDetail(it, { resolve: true })),
    vw => !!vw.bookReaderItem, vw => vw.closeBookReader());

  /* ---------- Manga ---------- */
  const mSeries = p => ({ source: p.src, source_id: p.sid, title: p.t || 'Manga', cover_url: p.img || '' });
  const mParams = m => ({ src: m.source || m.provider || '', sid: m.source_id || m.sourceId || '', t: m.title || '', img: m.cover_url || m.coverUrl || m.image || '' });
  const MCH_RETRIED = new Set();
  // Some sources put "1-eng-li 21 hours, 47 minutes" in the title slot; that's
  // the number plus a scraped age, not a name, so show "Chapter 1" instead.
  function chTitle(c) {
    const n = `Chapter ${c.chapter || ''}`.trim();
    const t = String(c.title || '').replace(/^(?:chapter:?\s*)?\d+(?:\.\d+)?(?:-[a-z]+)*/i, '')
      .replace(/\b\d+\s+(?:second|minute|hour|day|week|month|year)s?\b.*$/i, '').replace(/\s+(?:new\s+)?available\b.*$/i, '').replace(/^[\s\-:·|]+|[\s\-:·|]+$/g, '');
    return t && t !== n ? `${n} · ${t}` : n;
  }
  const mLib = p => items(val('manga')).find(x => x.source === p.src && String(x.source_id) === String(p.sid));
  const chNum = c => { const n = parseFloat(c && c.chapter); return Number.isFinite(n) ? n : null; };
  function chapterFor(chs, lib) {
    if (!chs.length) return null;
    if (lib) {
      const id = lib.last_read_chapter_id;
      const byId = id && chs.find(c => c.source_id === id || c.id === id);
      if (byId) return byId;
      const cur = parseFloat(lib.current_chapter);
      if (Number.isFinite(cur)) {
        const ex = chs.find(c => chNum(c) === cur);
        if (ex) return ex;
      }
    }
    return chs.slice().sort((a, b) => (chNum(a) ?? 1e9) - (chNum(b) ?? 1e9))[0];
  }
  function mangaRow(m, o = {}) {
    return row({ img: mangaCover(m), imgc: 'po', t: m.title || 'Manga', s: o.s || [m.authors && m.authors[0], m.latest_chapter ? `Chapter ${m.latest_chapter}` : '', srcName(m.source)].filter(Boolean).join(' · '), chev: 1, go: 'mseries', p: mParams(m) });
  }
  R.mfind = {
    tab: 'read', large: 'Find manga', title: 'Find manga',
    body() {
      const q = ui('mgqRun', '');
      let h = field('mgq', 'Title or author', 'mgsearch');
      if (q) {
        const k = 'mgs:' + q;
        need(k, () => API.mangaSearch(q, '', 24), 120000);
        return h + gate([k], 'list', 'search results', () => {
          const list = items(val(k));
          return list.length ? group(list.map(m => mangaRow(m)), { cls: 'flushl', h: `Results for “${q}”` }) : empty({ ic: 'manga', t: 'Nothing found', s: 'Try the English title, or fewer words.' });
        });
      }
      need('mrecs', () => API.mangaRecommendations(16), 600000);
      const disc = mDiscRails(12);
      return h + disc + gate(['mrecs'], 'list', 'suggestions', () => {
        const list = items(val('mrecs'));
        return list.length ? group(list.map(m => mangaRow(m)), { cls: 'flushl', h: 'Recently updated on your sources' }) : '';
      });
    },
  };
  function mangaSeriesCover(p) {
    const library = mLib(p);
    return mangaCover(p.img || library?.cover_url || library?.series_cover_url || '');
  }
  R.mseries = {
    tab: 'read', kind: 'detail', cls: 'fullCoverDetail', title: p => p.t || 'Manga',
    hero: p => !app()?.offlineMode && !!mangaSeriesCover(p),
    acts: p => [{ ic: 'retry', act: 'mrefresh', p, l: 'Check for new chapters' }],
    body(p) {
      need('manga');
      const k = 'mch:' + p.src + ':' + p.sid;
      need(k, () => API.mangaChapters(p.src, p.sid, false, 2000), 300000);
      return gate([k], 'detail', 'this series', () => {
        const v = val(k) || {};
        const chs = v.chapters || [];
        // A cached empty list (or a source that came back blank) gets one live
        // re-check before the page says there are no chapters.
        if (!chs.length && !MCH_RETRIED.has(k)) {
          MCH_RETRIED.add(k);
          D[k] = { status: 'loading', t: Date.now() };
          API.mangaChapters(p.src, p.sid, true, 2000)
            .then(v2 => { D[k] = { status: 'ok', v: v2, t: Date.now() }; })
            .catch(() => { D[k] = { status: 'ok', v, t: Date.now() }; })
            .finally(() => { if (S.on) render(true); });
          return skel('detail');
        }
        const lib = mLib(p);
        const sorted = chs.slice().sort((a, b) => (chNum(b) ?? -1) - (chNum(a) ?? -1));
        const order = ui('mord', 'new');
        const list = order === 'new' ? sorted : sorted.slice().reverse();
        const nextCh = chapterFor(chs, lib);
        const cover = mangaSeriesCover(p);
        const status = v.chapter_status || {};
        let h = `<div class="bkh">${cover ? `<div class="alg" style="background-image:url('${esc(cover)}')"></div>` : ''}${img(cover, 'bki', p.t)}<h1>${esc(p.t || 'Manga')}</h1>` +
          `<div class="alm">${esc([chs.length ? `${chs.length} chapter${chs.length === 1 ? '' : 's'}` : '', status.max_chapter ? `up to ${status.max_chapter}` : '', lib && Number(lib.unread_count) ? `${lib.unread_count} new` : ''].filter(Boolean).join(' · '))}</div></div>`;
        const started = lib && (lib.last_read_chapter_id || lib.current_chapter);
        h += `<div class="dbody">${nextCh ? btn(started ? `Continue · Chapter ${nextCh.chapter || ''}` : `Start · Chapter ${nextCh.chapter || 1}`, { full: 1, ic: 'book', cls: 'big', act: 'mread', p: { ...p, c: nextCh.id || nextCh.source_id, pg: started ? (lib.last_read_page_index || 0) : 0 } }) : ''}` +
          `<div class="albtn">${lib ? btn('Following', { k: softK(), ic: 'check', act: 'munfollow', p: { ...p, lid: lib.id } }) : btn('Follow', { k: softK(), ic: 'plus', act: 'mfollow', p })}${btn('Save offline', { k: softK(), ic: 'get', sheet: 'msave', p })}</div></div>` +
          group([row({ icon: 'manga', t: 'Read from', v: mSrcPref(p) ? (mSrcPref(p).label || srcName(mSrcPref(p).source)) : 'Best available', chev: 1, sheet: 'msrc', p })], { f: 'Pages blank or slow? Pick another site for this series.' });
        if (!chs.length) return h + empty({ ic: 'manga', t: 'No chapters found', s: `${srcName(p.src) || 'This source'} didn't list any chapters just now. Check again, or try another result in Find manga.`, b: btn('Check again', { k: softK(), act: 'mrefresh', p }) });
        const all = ui('mall', 0);
        h += `<div class="chh"><b>Chapters</b><span class="chc">${chs.length}</span></div><div class="pad">${seg('mord', [['new', 'Newest first'], ['old', 'Oldest first']], order)}</div>` +
          group(list.slice(0, all ? list.length : 60).map(c => row({ lead: `<span class="chn">${esc(c.chapter || '•')}</span>`, t: chTitle(c),
            s: [c.published_at ? ago(c.published_at) : '', srcName(c.source)].filter(Boolean).join(' · '),
            right: nextCh && (c.id || c.source_id) === (nextCh.id || nextCh.source_id) && started ? pill('Reading', 'new') : '', act: 'mread', p: { ...p, c: c.id || c.source_id } })), { cls: 'chl' }) +
          (list.length > 60 && !all ? `<div class="pad">${btn(`Show all ${list.length} chapters`, { k: ios() ? 'gray' : 'outline', full: 1, act: 'ui:mall:1' })}</div>` : '');
        return h;
      });
    },
  };

  // Which site to read a series from. Shared with the full reader, which
  // takes each chapter from this source when it has it.
  const mSrcKey = p => { const t = String(p.t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); return t ? 'hl_manga_source_pref:' + t : ''; };
  function mSrcPref(p) {
    try { const r = JSON.parse(localStorage.getItem(mSrcKey(p)) || 'null'); return r && r.source && r.source_id ? r : null; } catch { return null; }
  }
  SH.msrc = p => {
    const k = 'msrc:' + p.src + ':' + p.sid;
    need(k, () => API.mangaSeriesSources(p.src, p.sid, p.t || ''), 600000);
    const pref = mSrcPref(p);
    return { title: 'Read from', body: gate([k], 'list', 'sources', () => {
      const rows = ((val(k) || {}).sources || []);
      const best = row({ icon: 'sparkle', t: 'Best available', s: 'Atrium picks a site for each chapter', right: pref ? '' : pill('Using', 'ok'), act: 'msrcpick', p: { ...p, ps: '', psid: '' } });
      return group([best, ...rows.map(r => row({ t: r.label || srcName(r.source), s: [r.chapter_count ? `${r.chapter_count} chapters` : '', r.latest_chapter ? `up to ${r.latest_chapter}` : ''].filter(Boolean).join(' · '),
        right: pref && pref.source === r.source && pref.source_id === r.source_id ? pill('Using', 'ok') : '', act: 'msrcpick', p: { ...p, ps: r.source, psid: r.source_id, pl: r.label || '' } }))],
        { f: rows.length < 2 ? 'No other site has this series right now.' : 'Your pick is remembered for this series.' });
    }) };
  };
  SH.msave = p => ({
    title: 'Save for offline reading',
    body: group([...[5, 10, 25].map(n => row({ icon: 'get', t: `Next ${n} chapters`, s: 'From where you are reading', act: 'msave', p: { ...p, n } })), row({ icon: 'get', t: 'All chapters', act: 'msave', p: { ...p, n: 'all' } })], { f: 'Saved chapters read with no connection, from Saved on this phone.' }),
  });

  /* ---------- Audiobook search ---------- */
  function audioRequestKey(item) {
    const hash = String(item?.info_hash || item?.infoHash || new URLSearchParams(String(item?.magnet || '').split('?')[1] || '').get('xt') || '').toLowerCase().replace(/^urn:btih:/, '');
    return 'audio-get:' + (hash || item?.magnet || '');
  }
  async function getAudiobook(item) {
    if (!item?.magnet) return;
    const key = audioRequestKey(item);
    if (['busy', 'done'].includes(S.ui[key])) return;
    S.ui[key] = 'busy';
    render(true);
    try {
      await API.torrentDownload(item.magnet, item.title, 'audiobooks', {
        workflow_owner: 'books', media_title: item.title, media_author: item.author || '',
        media_cover_url: item.cover_url || item.coverUrl || '',
      });
      S.ui[key] = 'done';
      refresh('torrents');
      toast('Queued. Follow progress in Downloads.');
    } catch (error) {
      S.ui[key] = 'error';
      toast(error.message || "Couldn't start the download. Try again.");
    } finally {
      render(true);
    }
  }
  R.audiofind = {
    tab: 'read', large: 'Find audiobooks', title: 'Find audiobooks',
    body() {
      const q = ui('aqRun', '');
      let h = field('aq', 'Title or author', 'asearch', null, 900);
      if (!q) return h + empty({ ic: 'lyrics', t: 'Search AudioBookBay', s: 'Find an audiobook and Atrium downloads it into your Audiobooks library.' });
      const k = 'afs:' + q;
      need(k, async () => {
        const job = await API.torrentSearchJobCreate(q, 'audiobookbay', 'audiobooks', 1);
        const end = Date.now() + 60000;
        while (Date.now() < end) {
          await new Promise(r => setTimeout(r, 1500));
          const v = await API.torrentSearchJobGet(job.job_id).catch(() => null);
          if (v && v.status === 'done') return v;
          if (v && v.status === 'error') throw new Error(v.error || 'Search failed');
        }
        throw new Error('Search timed out');
      }, 300000);
      return h + gate([k], 'list', 'audiobooks', () => {
        const list = items(val(k)).map(it => {
          const hash = String(it.info_hash || it.infoHash || '').trim();
          return { ...it, magnet: String(it.magnet || '').startsWith('magnet:') ? it.magnet : (/^[a-f0-9]{40}$/i.test(hash) ? `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(it.title || '')}` : '') };
        });
        LISTS.abb = list;
        if (!list.length) return empty({ ic: 'lyrics', t: 'Nothing found', s: 'Try just the title, or the author’s last name.' });
        return group(list.map((it, i) => row({ img: bookCover({ ...it, _kind: 'audiobook' }), imgc: 'sq', t: it.title, s: [it.author, fmtBytes(it.size) || it.size_text || it.size_str, it.seeders != null ? `${it.seeders} sharing` : ''].filter(Boolean).join(' · '),
          right: ui(audioRequestKey(it), '') === 'done' ? pill('Queued', 'ok') : btn(ui(audioRequestKey(it), '') === 'busy' ? 'Queueing…' : ui(audioRequestKey(it), '') === 'error' ? 'Retry' : 'Get', { sm: 1, k: softK(), act: 'aget', p: { i }, dis: !it.magnet || ui(audioRequestKey(it), '') === 'busy', busy: ui(audioRequestKey(it), '') === 'busy' }) })), { cls: 'flushl', h: `Results for “${q}”` });
      });
    },
  };

  /* ---------- Saved on this phone ---------- */
  async function loadOffline() {
    const O = window.PiMediaOffline;
    if (!O) return { rows: [] };
    await O.init?.();
    const [files, music, audio, books, manga, est, podcastEntries] = await Promise.all([
      O.listFiles?.().catch(() => []) || [], O.listMusic?.().catch(() => []) || [], O.listAudiobooks?.().catch(() => []) || [],
      O.listBooks?.().catch(() => []) || [], O.listMangaChapters?.().catch(() => []) || [], O.estimate?.().catch(() => null),
      O.listPodcasts?.().catch(() => []) || [],
    ]);
    const rows = [];
    files.filter(f => /\.(mkv|mp4|m4v|mov|webm|avi)$/i.test(f.filename || f.name || f.path || '') || f.kind === 'video').forEach(f => rows.push({ k: f.youtube_id ? 'youtube' : 'video', t: f.title || f.filename || 'Video', s: fmtBytes(f.size), at: f.saved_at, item: f }));
    music.forEach(m => rows.push({ k: 'music', t: songTitle(m.title) || 'Song', s: [m.artist, m.album].filter(Boolean).join(' · '), at: m.saved_at, item: m }));
    audio.forEach(a => rows.push({ k: 'audio', t: a.title || 'Audiobook', s: [a.author, `${(a.tracks || []).length} parts`].filter(Boolean).join(' · '), at: a.saved_at, item: a }));
    books.forEach(b => rows.push({ k: 'book', t: b.title || b.filename || 'Book', s: [b.author, fmtBytes(b.size)].filter(Boolean).join(' · '), at: b.saved_at, item: b }));
    podcastEntries.forEach(item => rows.push({ k: 'podcast', t: item.episode.title, s: item.show.title, at: item.saved_at, art: item.cover, item }));
    const groups = new Map();
    manga.forEach(r => {
      const key = `${r.series?.source || r.source}:${r.series?.source_id || r.series_source_id || r.series?.title}`;
      if (!groups.has(key)) groups.set(key, { k: 'manga', t: r.series?.title || 'Manga', recs: [], at: 0, item: r });
      const g = groups.get(key);
      g.recs.push(r);
      g.at = Math.max(g.at, Number(r.saved_at) || 0);
    });
    groups.forEach(g => { g.recs.sort((a, b) => (chNum(a.chapter) ?? 0) - (chNum(b.chapter) ?? 0)); g.s = `${g.recs.length} chapter${g.recs.length === 1 ? '' : 's'}`; rows.push(g); });
    rows.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
    // Covers come out of this device's storage, so they show with no
    // connection. Each load makes fresh blob: URLs and frees the last set.
    const arts = await Promise.all(rows.map(r => {
      const it = r.item || {};
      if (r.k === 'youtube' || r.k === 'video') return O.videoCoverObjectUrl?.(it).catch(() => '') || '';
      if (r.k === 'book') return O.bookCoverObjectUrl?.(it).catch(() => '') || '';
      if (r.k === 'manga') return O.mangaCoverObjectUrl?.(it).catch(() => '') || '';
      if (r.k === 'audio') return O.audiobookCoverObjectUrl?.(it).catch(() => '') || '';
      if (r.k === 'music') return O.musicCoverObjectUrl?.(it).catch(() => '') || '';
      return '';
    }));
    rows.forEach((r, i) => { if (arts[i]) r.art = arts[i]; });
    const old = offArtUrls;
    offArtUrls = arts.filter(Boolean);
    releasePodcastCovers(offlinePodcastCovers);
    offlinePodcastCovers = podcastEntries;
    setTimeout(() => old.forEach(u => { try { URL.revokeObjectURL(u); } catch { /* already gone */ } }), 4000);
    return { rows, est };
  }
  let offArtUrls = [];
  let offlinePodcastCovers = [];
  // Opening a saved item reads it out of device storage first, which can
  // take a few seconds. The tapped row shows a spinner until it is open.
  const SPIN = '<span class="spin sm">' + '<i></i>'.repeat(8) + '</span>';
  function offBusy(i) {
    S.ui.offbusy = i == null ? '' : String(i);
    render(true);
  }
  /* ---------- Save for offline from anywhere ---------- */
  const offlineJobStates = new Map();
  const offBusyIds = {};
  const offRows = () => ((val('offline') || {}).rows || []);
  const offlineSongId = id => String(id ?? '').replace(/^music:/, '');
  const offSongChanges = new Map();
  const offSongExits = new Set();
  const offSongSaved = song => {
    const id = offlineSongId(song?.track_id || song?.id);
    return !!id && (offSongChanges.get(id) ?? offRows().some(row =>
      row.k === 'music' && offlineSongId(row.item.track_id || row.item.id) === id));
  };
  const offVideoSaved = id => !!id && offRows().some(r => r.k === 'video' && String(r.item.jellyfin_id || '') === String(id));
  // Runs one save with progress in Downloads, a toast at each end, and a
  // refresh of "Saved on this phone".
  async function offlineSave(key, kind, title, artwork, run, retry) {
    if (offBusyIds[key]) { toast('Already downloading'); return; }
    const dl = store('offlineDownloads');
    const id = 'pm3-offline:' + key;
    offBusyIds[key] = 1;
    render(true);
    const upd = (pc, sub) => dl?.upsert({ id, kind, title, artwork, retry, subtitle: sub || `Saving to this ${phoneName()}`, status: 'active', done: pc, total: 100, progress: pc });
    upd(1);
    try {
      await run(upd);
      dl?.complete(id, { title, subtitle: 'Ready offline' });
    } catch (e) {
      dl?.fail(id, (e && e.message) || "Couldn't save it", { title });
    } finally {
      delete offBusyIds[key];
      refresh('offline');
      need('offline', loadOffline, 15000);
      app()?._refreshOfflineCounts?.();
      render(true);
    }
  }
  async function offOpenVideo(id) {
    const r = offRows().find(x => x.k === 'video' && String(x.item.jellyfin_id || '') === String(id));
    const vw = view('.offlinePage');
    if (!r || !vw) return;
    if (!(await vw.playVideoInPlayer(r.item))) toast("This video can't play in the browser");
  }
  function saveSongOffline(s) {
    const O = window.PiMediaOffline;
    if (!O || !O.saveMusic || !s || !s.id) { toast("Can't save offline here"); return; }
    const t = trackTarget(s);
    offlineSave('music:' + s.id, 'music', t.title, t.coverUrl, upd => O.saveMusic({ ...s, id: s.id, track_id: s.id, title: t.title, artist: t.artist, album: t.album, coverUrl: t.coverUrl },
      t.streamUrl, pr => upd(Math.max(1, Math.min(99, Math.round(((pr && pr.saved) || 0) / Math.max(1, (pr && pr.total) || 1) * 100))))));
  }
  // Movies and episodes: the server makes a phone-playable MP4 copy first.
  function saveVideoOffline(it) {
    const O = window.PiMediaOffline;
    if (!O || !O.saveLibraryVideo || !it || !it.id) { toast("Can't save offline here"); return; }
    const title = it.type === 'episode' ? [it.series_title, it.code || (it.episode != null ? 'E' + it.episode : ''), it.title].filter(Boolean).join(' · ') : (it.title || 'Video');
    offlineSave('video:' + it.id, 'video', title, it.poster || it.thumb || it.backdrop, async upd => {
      upd(1, 'Finding the file');
      const src = await API.watchOfflineSource(it.id);
      await O.saveLibraryVideo({
        root: src.root, rel: src.path, filename: src.filename, size: src.size, title,
        jellyfin_id: it.id, series_title: it.series_title || '', poster_url: it.poster || it.thumb || it.backdrop || '',
      }, pr => upd(Math.max(1, Math.min(99, Number(pr.progress) || 1)), pr.phase === 'save' ? `Saving to this ${phoneName()}` : 'Making a playable copy on the server'), { jobId: 'pm3-offline:video:' + it.id });
    });
  }
  const OFF_K = { youtube: ['film', '#ff453a', 'YouTube'], video: ['film', '#0088ff', 'Videos'], music: ['note', '#ff2d55', 'Songs'], podcast: ['mic', '#e2557a', 'Podcasts'], audio: ['lyrics', '#ff8d28', 'Audiobooks'], book: ['book', '#34c759', 'Books'], manga: ['manga', '#6155f5', 'Manga'] };
  function savedMediaList(matching) {
    const busy = ui('offbusy', '');
    return group(matching.map(([r, i]) => row({
      ...(r.art ? { img: r.art, imgc: ['music', 'podcast', 'audio', 'youtube'].includes(r.k) ? 'sq' : 'po', alt: r.t } : { tile: OFF_K[r.k].slice(0, 2) }),
      t: r.t, s: busy === String(i) ? 'Opening…' : r.s, act: 'offopen', p: { i }, cls: busy === String(i) ? 'offbusy' : '',
      right: busy === String(i) ? SPIN : `<button class="ib sm"${sh('offdel', { i })} aria-label="Remove">${ic('trash')}</button>`,
    })), { cls: 'flushl' });
  }
  function savedWorkspaceRows(kind, { removable = false } = {}) {
    need('offline', loadOffline, 15000);
    return gate(['offline'], 'list', 'downloads on this device', () => {
      const rows = offRows();
      LISTS.off = rows;
      const matching = rows.map((item, i) => [item, i]).filter(([item]) => {
        if (kind === 'movie' || kind === 'series') return item.k === 'video' && (item.item?.root === 'tv') === (kind === 'series');
        return kind === 'all' || item.k === kind;
      });
      if (!matching.length) return removable
        ? empty({ ic: 'note', t: 'No downloaded songs', s: 'Use Save offline on a song to listen without a connection.' })
        : empty({ ic: 'dl', t: 'Nothing saved here yet' });
      if (removable) return savedMediaList(matching);
      if (kind !== 'music' && kind !== 'all') {
        return H('Saved on this device') + `<div class="grid3">${matching.map(([item, i]) =>
          `<div class="pc"${B + act('offopen', { i })}><div class="pw">${img(item.art || item.item?.poster_url, 'po', item.t)}</div><div class="pt">${esc(item.t)}</div><div class="ps">${esc(item.s || '')}</div></div>`).join('')}</div>`;
      }
      return group(matching.map(([item, i]) => row({
        ...(item.art ? { img: item.art, imgc: 'sq' } : { tile: OFF_K[item.k].slice(0, 2) }),
        t: item.t, s: item.s, chev: 1, act: 'offopen', p: { i },
        right: ui('offbusy', '') === String(i) ? SPIN : '',
      })), { cls: 'flushl' });
    });
  }
  R.offline = {
    tab: 'any', large: p => OFF_K[p.k]?.[2] || `Saved on this ${phoneName()}`, title: 'Saved',
    body(p) {
      need('offline', loadOffline, 15000);
      return gate(['offline'], 'list', 'saved items', () => {
        const { rows = [], est } = val('offline') || {};
        LISTS.off = rows;
        const kinds = [...new Set(rows.map(r => r.k))];
        const selected = ui('offk', 'all');
        const f = p.k || (kinds.includes(selected) ? selected : 'all');
        let h = '';
        if (est && est.usage) h += `<div class="stc"><div class="stt"><b>Space used</b><span>${esc(fmtBytes(est.usage))}${est.quota ? ` of ${esc(fmtBytes(est.quota))}` : ''}</span></div>${est.quota ? `<div class="stbar"><i class="s1" style="width:${pct((est.usage / est.quota) * 100)}%"></i></div>` : ''}</div>`;
        if (!p.k && kinds.length > 1) h += chips([{ l: 'All', on: f === 'all', act: 'ui:offk:all' }, ...kinds.map(k => ({ l: OFF_K[k][2], on: f === k, act: 'ui:offk:' + k }))], { cls: 'pad' });
        if (f === 'youtube' && !rows.some(row => row.k === f)) return h + empty({ ic: 'film', t: 'No offline YouTube videos', s: 'Use Save offline from a YouTube video menu.' });
        if (!rows.some(row => f === 'all' || row.k === f)) return h + empty({ ic: 'phone', t: 'Nothing saved yet', s: 'Use Save offline to keep media on this device.' });
        return h + savedMediaList(rows.map((r, i) => [r, i]).filter(([r]) => f === 'all' || r.k === f));
      });
    },
  };
  function deviceDownloadJobs() {
    const jobs = store('offlineDownloads')?.items || [];
    if (!jobs.length) return [];
    const youtubePrefix = 'youtube-offline:' + API.cacheIdentity() + ':';
    return jobs.filter(item =>
      item?.id && (isFailedDownload(item) || ['active', 'queued', 'paused'].includes(item.status)) &&
      (!item.id.startsWith('youtube-offline:') || item.id.startsWith(youtubePrefix)));
  }

  function isFailedDownload(item) {
    return item.status === 'failed' || item.status === 'interrupted';
  }

  function downloadStatus(item) {
    if (item.status === 'interrupted') return 'Download interrupted';
    if (item.status !== 'failed') return item.subtitle;
    const error = String(item.error || '').trim();
    return !error || /^(load failed|failed to fetch|networkerror when attempting to fetch resource\.?)$/i.test(error)
      ? 'Download couldn’t finish' : error;
  }

  async function retryOfflineDownload(job) {
    const data = job.retry || {};
    const books = view('.booksCinemaPage');
    if (job.kind === 'podcast' && data.show && data.episode) {
      await queuePodcastDownload(data.show, data.episode);
    } else if (job.id.startsWith('youtube-offline:')) {
      window.PiMediaYouTubeOffline?.act(job.id, 'retry', job.title);
    } else if (job.id.startsWith('pm3-offline:video:')) {
      const id = job.id.slice('pm3-offline:video:'.length);
      const result = findWatchItem(id) || (await API.watchItem(id)).item || { id, title: job.title };
      saveVideoOffline(result);
    } else if (job.id.startsWith('pm3-offline:music:')) {
      const id = job.id.slice('pm3-offline:music:'.length);
      const track = items(await API.naviSongs(5000)).find(row => String(row.id) === id);
      if (!track) throw new Error('This song is no longer available in Music.');
      saveSongOffline(track);
    } else if (job.id.startsWith('offline-music-batch:')) {
      const playlist = data.playlist;
      await window.PiMediaOffline.saveMusicBatch(job.title, async () => {
        if (!playlist) {
          const songs = items(await API.naviSongs(5000));
          return data.album ? songsByAlbum(songs).get(data.album)?.songs || [] : songs;
        }
        const result = await API.naviPlaylist(playlist);
        return (result.item || result).tracks || [];
      }, data);
    } else if (job.id.startsWith('audiobook-offline:')) {
      const id = data.id || job.id.slice('audiobook-offline:'.length);
      const item = items(await API.audiobooksLibrary()).find(row => String(row.id || row.rel) === String(id));
      if (!item || !books) throw new Error('Open the audiobook in Read to try the save again.');
      if (await window.PiMediaOffline.getAudiobook?.(id)) {
        store('offlineDownloads').complete(job.id, { subtitle: 'Ready offline' });
      } else if (!books.isAudiobookOffline?.(item)) {
        await books.toggleAudiobookOffline(item);
      }
    } else if (job.kind === 'book' && books && (data.rel || job.id.startsWith('book:'))) {
      await books.saveBookOffline({ rel: data.rel || job.id.slice(5), name: job.title });
    } else if (job.kind === 'manga' && data.series && data.chapters?.length) {
      saveMangaOffline(data.series, data.chapters);
    } else {
      throw new Error('Open this item in its library and choose Save offline again.');
    }
  }

  function saveMangaOffline(series, chapters) {
    const page = view('.offlinePage');
    if (!page) return;
    const retry = { series, chapters };
    return offlineSave('manga-series:' + series.source + ':' + series.source_id, 'manga', series.title, mangaCover(series), async update => {
      let saved = 0;
      const failed = [];
      for (const [index, chapter] of chapters.entries()) {
        try {
          const offline = window.PiMediaOffline;
          if (!await offline.getMangaChapter(chapter.source, chapter.source_id)) {
            await page.saveMangaChapter(chapter, { quiet: true, series, deferRefresh: true });
            if (!await offline.getMangaChapter(chapter.source, chapter.source_id)) {
              throw new Error('Chapter is still saving');
            }
          }
          saved++;
        } catch (error) {
          failed.push({ chapter, error });
        }
        update(Math.floor((index + 1) * 100 / chapters.length), `Saved ${saved} of ${chapters.length} chapters`);
        if (navigator.onLine === false || failed.at(-1)?.error?.status === 401) break;
      }
      await page.loadManga();
      if (saved !== chapters.length) {
        const first = failed[0];
        const detail = first ? ` Chapter ${first.chapter.chapter || '?'}: ${first.error?.message || 'Download failed.'}` : '';
        throw new Error(`Saved ${saved} of ${chapters.length} chapters.${detail} Retry to finish.`);
      }
    }, retry);
  }

  SH.offlineDownload = p => {
    const job = deviceDownloadJobs().find(item => item.id === p.id);
    if (!job) return { title: 'Offline download', body: '' };
    const actions = [];
    const failed = isFailedDownload(job);
    if (job.id.startsWith('youtube-offline:')) {
      if (job.status === 'active' || job.status === 'queued') actions.push(['pause', 'Pause', 'pause']);
      else actions.push(['retry', job.status === 'paused' ? 'Resume download' : 'Restart download', 'dl']);
      if (!failed) actions.push(['cancel', 'Cancel download', 'x']);
    }
    if (failed && !job.id.startsWith('youtube-offline:')) actions.push(['retry', 'Retry download', 'dl']);
    if (failed) actions.push(['dismiss', 'Remove from list', 'trash']);
    return { title: job.title, body: group(actions.map(([action, title, icon]) =>
      row({ icon, t: title, act: 'offlineDownloadControl', p: { id: job.id, action, title: job.title } })),
      { f: failed ? downloadStatus(job) : '' }) };
  };
  SH.offdel = p => {
    const r = (LISTS.off || [])[+p.i] || {};
    return { title: 'Remove from this phone?', size: 'alert', body: `<p class="altx">${esc(r.t || 'This item')} stays on your server. You can save it again later.</p><div class="pad stack">${btn('Remove', { full: 1, cls: 'danger', act: 'offdel', p })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>` };
  };
  SH.offmanga = p => {
    const g = (LISTS.off || [])[+p.i] || { recs: [] };
    return { title: g.t || 'Manga', body: group(g.recs.map((r, n) => row({ lead: `<span class="chn">${esc(r.chapter?.chapter || n + 1)}</span>`, t: `Chapter ${r.chapter?.chapter || n + 1}`, s: `${r.page_count || (r.pages || []).length || 0} pages`, act: 'offmread', p: { i: p.i, n } })), { cls: 'chl' }) };
  };
  async function offlineOpen(p) {
    const r = (LISTS.off || [])[+p.i];
    if (!r) return;
    const vw = view('.offlinePage');
    if (r.k === 'manga') { openSheet('offmanga', p); return; }
    if (r.k === 'podcast') {
      const entries = offRows().filter(row => row.k === 'podcast').map(row => row.item);
      return playPodcastEpisode(r.item.show, r.item.episode, entries);
    }
    if (!vw) { toast("Couldn't open it here"); return; }
    if (ui('offbusy', '') === String(p.i)) return;
    offBusy(p.i);
    try {
      if (r.k === 'music') await vw.playOfflineMusic(r.item);
      else if (r.k === 'audio') await vw.playOfflineAudiobook(r.item);
      else if (r.k === 'video' || r.k === 'youtube') { if (!(await vw.playVideoInPlayer(r.item))) toast("This video can't play in the browser"); }
      else if (r.k === 'book') {
        offlineBookReader(r.item);
        await offReaderSettled();
      }
    } catch (e) { toast(e.message || "Couldn't open it"); }
    offBusy(null);
  }
  // readerMode keeps the phone UI up (S.hold) until the reader has painted.
  function offReaderSettled() {
    return new Promise(resolve => {
      const t0 = Date.now();
      const tick = () => (!S.hold || Date.now() - t0 > 30000 ? resolve() : setTimeout(tick, 150));
      setTimeout(tick, 150);
    });
  }

  /* ---------- Files ---------- */
  const isAdminRoot = r => r && r.name === 'media';
  const canWriteFiles = root => app()?.canAccessFiles && (admin() || root === 'my-files');
  R.files = {
    tab: 'any', kind: 'list', large: p => p.t || (admin() ? 'Files' : 'My files'), title: p => p.t || (admin() ? 'Files' : 'My files'),
    acts: p => (p.root && canWriteFiles(p.root) ? [{ ic: 'plus', sheet: 'fnew', p, l: 'New folder or upload' }] : []),
    body(p) {
      if (!p.root) {
        need('froots', () => API.filesRoots(), 300000);
        return gate(['froots'], 'list', 'your folders', () => {
          const roots = ((val('froots') || {}).roots || []);
          if (!roots.length) return empty({ ic: 'folder', t: 'No folders', s: 'Ask the admin to give you a media folder.' });
          return group(roots.map(r => row({ tile: [isAdminRoot(r) ? 'server' : 'folder', isAdminRoot(r) ? '#8e8e93' : '#0088ff'], t: r.label || r.name, chev: 1, go: 'files', p: { root: r.name, path: '', t: r.label || r.name } })));
        });
      }
      const k = 'fl:' + p.root + ':' + (p.path || '');
      need(k, () => API.filesList(p.path || '', p.root), 20000);
      return gate([k], 'list', 'this folder', () => {
        const list = items(val(k)).slice().sort((a, b) => (b.is_dir - a.is_dir) || String(a.name).localeCompare(String(b.name)));
        LISTS['f:' + k] = list;
        if (!list.length) return empty({ ic: 'folder', t: 'This folder is empty', s: canWriteFiles(p.root) ? 'Tap + to add a folder or upload a file.' : '' });
        return `<div class="count">${list.length} item${list.length === 1 ? '' : 's'}</div>` + group(list.map((f, i) => f.is_dir
          ? row({ tile: ['folder-f', '#0088ff'], t: f.name, chev: 1, go: 'files', p: { root: p.root, path: f.rel, t: f.name }, right: canWriteFiles(p.root) ? `<button class="ib sm"${sh('fmore', { k, i, root: p.root })} aria-label="More">${ic(ios() ? 'more' : 'morev')}</button>` : '' })
          : row({ tile: [/\.(mkv|mp4|avi|mov|m4v)$/i.test(f.name) ? 'film' : /\.(mp3|flac|m4a|ogg|wav|m4b)$/i.test(f.name) ? 'note' : /\.(epub|pdf|mobi|azw3?)$/i.test(f.name) ? 'book' : 'doc', '#8e8e93'], t: f.name, s: [fmtBytes(f.size), f.modified ? ago(f.modified) : ''].filter(Boolean).join(' · '), sheet: 'fmore', p: { k, i, root: p.root } })), { cls: 'flushl' });
      });
    },
  };
  SH.fmore = p => {
    const f = (LISTS['f:' + p.k] || [])[+p.i] || {};
    return {
      title: f.name || 'File',
      body: group([
        f.is_dir ? '' : row({ icon: 'get', t: 'Download to this phone', act: 'fdl', p }),
        canWriteFiles(p.root) ? row({ icon: 'edit', t: 'Rename', sheet: 'fren', p }) : '',
        canWriteFiles(p.root) ? row({ icon: 'trash', t: 'Delete', danger: 1, sheet: 'fdel', p }) : '',
      ]),
    };
  };
  SH.fren = p => {
    const f = (LISTS['f:' + p.k] || [])[+p.i] || {};
    if (S.ui.fname === undefined || S.ui.fnameFor !== f.rel) { S.ui.fname = f.name || ''; S.ui.fnameFor = f.rel; }
    return { title: 'Rename', body: `<div class="pad stack"><input class="sinput rowin" data-k="fname" data-enter="fren" data-p="${esc(enc(p))}" autocomplete="off" value="${esc(ui('fname', ''))}">${btn('Save', { full: 1, act: 'fren', p })}</div>` };
  };
  SH.fdel = p => {
    const f = (LISTS['f:' + p.k] || [])[+p.i] || {};
    return { title: `Delete ${f.is_dir ? 'this folder' : 'this file'}?`, size: 'alert', body: `<p class="altx">${esc(f.name || '')} is deleted from the server. This can’t be undone.</p><div class="pad stack">${btn('Delete', { full: 1, cls: 'danger', act: 'fdel', p })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>` };
  };
  SH.fnew = p => ({
    title: 'Add to this folder',
    body: `<div class="pad stack"><input class="sinput rowin" data-k="fdir" data-enter="fmkdir" data-p="${esc(enc(p))}" autocomplete="off" placeholder="New folder name" value="${esc(ui('fdir', ''))}">${btn('Create folder', { full: 1, act: 'fmkdir', p })}` +
      `<label class="btn b-${softK()} full"><input type="file" hidden data-upload="${esc(enc({ root: p.root, path: p.path || '' }))}">${ic('upload')}<span>Upload a file</span></label></div>`,
  });
  const curFolderKey = p => 'fl:' + p.root + ':' + (p.path || '');

  /* ---------- Activity ---------- */
  const SEV = { ok: ['ccheck', 'var(--tint)'], warn: ['warn', 'var(--orange)'], bad: ['warn', 'var(--red)'], info: ['info', 'var(--tint)'] };
  R.activity = {
    tab: 'home', large: 'Activity', title: 'Activity',
    body(p) {
      const s = selectedPageTab('activity', p);
      if (s === 'req') {
        need('reqs', () => API.activityRequestList(true), 20000);
        return gate(['reqs'], 'list', 'requests', () => {
          const list = items(val('reqs'));
          if (!list.length) return empty({ ic: 'tray', t: 'No requests', s: 'When someone asks for a movie, show or book, it shows up here.' });
          return group(list.map(r => row({ tile: [r.kind === 'book' ? 'book' : r.kind === 'music' ? 'note' : 'film', '#6155f5'], t: r.title, s: [r.owner, r.status, ago(r.created_at)].filter(Boolean).join(' · '),
            right: admin() && /requested|pending/i.test(r.status || '') ? `<button class="ib sm"${act('reqact', { id: r.id, a: 'approve' })} aria-label="Approve">${ic('check')}</button><button class="ib sm"${act('reqact', { id: r.id, a: 'decline' })} aria-label="Decline">${ic('x')}</button>` : pill(r.status || '') })), { cls: 'flushl' });
        });
      }
      if (s === 'audit') {
        need('audit', () => API.activityAudit(120), 30000);
        return gate(['audit'], 'list', 'the audit log', () => group(items(val('audit')).map(e => row({ tile: SEV[e.severity] || SEV.info, t: e.title, s: [e.owner, ago(e.ts)].filter(Boolean).join(' · ') })), { cls: 'flushl' }) || empty({ ic: 'tray', t: 'Nothing logged yet' }));
      }
      need('timeline', () => API.activityTimeline(80), 20000);
      return gate(['timeline'], 'list', 'activity', () => {
        const ev = ((val('timeline') || {}).events || []);
        if (!ev.length) return empty({ ic: 'tray', t: 'Nothing yet', s: 'Downloads, requests and library changes show up here.' });
        return group(ev.map(e => row({ tile: SEV[e.severity] || SEV.info, t: e.title, s: [e.message, ago(e.ts)].filter(Boolean).join(' · ') })), { cls: 'flushl' });
      });
    },
  };

  /* ---------- Discover ---------- */
  // Recommendation items (Made for you, radio) as preview-player targets.
  const recName = value => typeof value === 'string' ? value.trim() : String(value?.name || '').trim();
  function recTarget(it, newOnly) {
    if (!it) return null;
    if (it.radioKind === 'library' && it.id) return { ...trackTarget(it), key: 'radio:pm3:' + it.id, radioNewOnly: !!newOnly };
    const preview = it.preview || {};
    const url = preview.url || preview.webpage_url || '';
    if (preview.status !== 'available' || !url) return null;
    const title = recName(it.track) || recName(it.title), artist = recName(it.artist), album = recName(it.album);
    return { key: 'rec:' + (it.id || url), id: it.id || url, url, webpage_url: url, title, artist, album,
      sub: [artist, album].filter(Boolean).join(' · '), artworkUrl: it.artworkUrl || preview.thumbnailUrl || '',
      imageUrl: preview.thumbnailUrl || '', provider: preview.provider || 'youtube', duration: Number(preview.duration || 0) || 0,
      musicCinemaRequest: true, recommendationId: it.id, radioNewOnly: !!newOnly,
      sourceResult: { ...preview, title, artist } };
  }
  function recRow(it, k, i, o = {}) {
    const title = recName(it.track) || recName(it.title) || recName(it.name);
    if (!title) return '';
    const artist = recName(it.artist), album = recName(it.album);
    const own = it.radioKind === 'library';
    const target = recTarget(it);
    const pp = store('previewPlayer');
    const on = !!target && pp?.openKey === target.key;
    const finding = !own && !target && ['pending', 'searching'].includes(it.preview?.status);
    const query = [...new Set([title, artist].filter(Boolean))].join(' ');
    const song = { ...it, title, artist, artworkUrl: it.artworkUrl || it.coverUrl || '' };
    const art = own ? { img: naviCover(it), imgc: 'sq', alt: title } : songImg(song);
    return row({ ...art, cls: 'pmRecRow' + (on ? ' on' : ''), t: title,
      s: [artist, it.reason || album].filter(value => value && value !== title).join(' · '),
      act: 'recplay', p: { k, i },
      right: `<span class="pmRecRight">${own ? '<span class="pmRecTag own">Yours</span>' : finding ? '<span class="pmRecTag">Finding…</span>' : '<span class="pmRecTag new">New</span>'}` +
        (o.radio && !own ? `<button class="ib sm"${act('radiostart', { title, artist, album })} aria-label="Start radio from ${esc(title)}">${ic('radio')}</button>` : '') +
        (own ? '' : btn('Get', { sm: 1, k: softK(), act: 'findmusic', p: { q: query } })) + '</span>' });
  }

  /* ---------- Discover (Made for you) ---------- */
  R.discover = {
    tab: 'music', large: 'Made for you', title: 'Made for you',
    acts: () => [{ ic: 'retry', act: 'disrefresh', l: 'New picks' }],
    body() {
      need('disc', () => API.musicRecommendations({ timeoutMs: 45000 }), 600000);
      return gate(['disc'], 'list', 'recommendations', () => {
        const v = val('disc') || {};
        // Every discovery shelf, songs only, never one already in the library
        // (the server checks the library; musicDiscoverySections drops
        // anything that finished importing since).
        const seen = new Set();
        const secs = API.musicDiscoverySections(v.sections).map(section => ({ ...section,
          items: section.items.filter(item => {
            if (['album', 'artist'].includes(item.type)) return false;
            if (seen.has(item.id)) return false;
            seen.add(item.id);
            return true;
          }),
        })).filter(section => section.items.length);
        if (v.enabled === false) return empty({ ic: 'sparkle', t: 'Discover is disabled', s: 'Music recommendations are disabled on this server.' });
        if (!secs.length) return empty({ ic: 'sparkle', t: 'No picks yet', s: (v.provider && v.provider.message) || 'Listen to songs, add favourites or download music to get picks made for you.' });
        const all = secs.flatMap(section => section.items);
        LISTS.disc = all;
        let n = 0;
        const intro = `<p class="pmRecIntro">${all.length} songs you don’t have yet. Tap one to hear it, or start a radio from it.</p>`;
        return intro + secs.map(sec => group(sec.items.map(it => recRow(it, 'disc', n++, { radio: true })), { h: sec.title, f: sec.subtitle || '', cls: 'flushl' })).join('');
      });
    },
  };

  /* ---------- Song radio ---------- */
  let radioPollTimer = null;
  const radioLib = () => { try { return localStorage.getItem('hl_music_radio_library') === '1'; } catch { return false; } };
  const radioKey = p => `radio:${radioLib() ? 1 : 0}:${p.id || ''}:${p.artist || ''}:${p.title || ''}`;
  R.radio = {
    tab: 'music', kind: 'detail', title: p => p.title ? 'Radio' : 'Song radio',
    acts: p => [{ ic: 'retry', act: 'radiorefresh', p, l: 'New mix' }],
    body(p) {
      const lib = radioLib();
      const key = radioKey(p);
      need(key, () => API.musicRadio(p, lib, !!S.ui.radioFresh).finally(() => { S.ui.radioFresh = false; }), 10 * 60000);
      const v = val(key);
      const list = (v && v.items) || [];
      LISTS.radio = list;
      const ready = list.filter(it => recTarget(it)).length;
      const pending = list.filter(it => it.radioKind !== 'library' && !recTarget(it) && ['pending', 'searching'].includes(it.preview?.status)).length;
      clearTimeout(radioPollTimer);
      if (pending && (S.ui.radioPolls || 0) < 10) radioPollTimer = setTimeout(() => {
        if (cur()?.r !== 'radio') return;
        S.ui.radioPolls = (S.ui.radioPolls || 0) + 1; refresh(key); render(true);
      }, 4500);
      const cover = list.find(it => it.radioKind === 'library') ? naviCover(list.find(it => it.radioKind === 'library')) : (list[0]?.artworkUrl || '');
      const hero = `<div class="pmRadioHero"><div class="pmRadioArt"${cover ? ` style="background-image:url('${esc(cover)}')"` : ''}><span>${ic('radio')}</span></div>` +
        `<small>Song radio</small><h1>${esc(p.title || p.artist || 'Radio')}</h1><p>${esc(p.artist ? 'Based on ' + p.artist : 'Based on this song')}${list.length ? ` · ${list.length} songs${ready < list.length ? ` · ${ready} ready` : ''}` : ''}</p>` +
        `<div class="pmRadioMode" data-mode="${lib ? 'mix' : 'new'}" role="radiogroup" aria-label="Radio songs"><i aria-hidden="true"></i>` +
        `<button role="radio" aria-checked="${!lib}"${act('radiomode', { v: 'new', ...p })}>${ic('sparkle')}<span>New to me</span></button>` +
        `<button role="radio" aria-checked="${lib}"${act('radiomode', { v: 'mix', ...p })}>${ic('note')}<span>Mix in library</span></button></div>` +
        `<p class="pmRadioHint">${lib ? 'New finds alternate with similar songs you already own.' : 'Only songs that are not in your library yet.'}</p>` +
        btn('Play radio', { full: 1, ic: 'play', act: 'recplay', p: { k: 'radio', i: -1 }, dis: !list.length }) + '</div>';
      if (!v) return hero + (D[key]?.status === 'error' ? errState('this radio') : skel('list'));
      if (!list.length) return hero + empty({ ic: 'radio', t: 'No new songs yet', s: (v.errors || []).map(e => e.message)[0] || 'Try a radio from another song.' });
      return hero + group(list.map((it, i) => recRow(it, 'radio', i)), { cls: 'flushl' });
    },
  };

  /* ---------- Playlists ---------- */
  function playlistNameField(key, action, name, params) {
    return `<label class="playlist-name-field"><span>Playlist name</span><input class="sinput rowin" data-k="${key}" data-enter="${action}"${params ? ` data-p="${esc(enc(params))}"` : ''} autocomplete="off" enterkeyhint="done" placeholder="Enter a name" value="${esc(name)}"></label>`;
  }
  SH.plnew = (p = {}) => ({
    title: 'New playlist',
    body: `<div class="pad stack">${playlistNameField('plname', 'plcreate', ui('plname', ''), p)}${btn('Create', { full: 1, act: 'plcreate', p })}</div>` +
      group([row({ icon: 'upload', t: 'Import from Spotify or a CSV file', chev: 1, act: 'classic:music_cinema' })]),
  });
  SH.plmore = p => {
    const busy = S.ui.playlistVisibilityBusy === p.id;
    const visibility = ['Private', 'Public'].map(label => {
      const isPublic = label === 'Public';
      const selected = String(p.public) === String(isPublic);
      return row({ icon: isPublic ? 'link' : 'lock', t: label,
        right: selected ? ic('check', 'tick') : '',
        act: !busy && !selected ? 'plvisibility' : '', p: { id: p.id, public: isPublic },
      });
    });
    return {
      title: p.name || 'Playlist',
      body: `<div class="pad stack">${playlistNameField('plren', 'plrename', ui('plren', p.name || ''), p)}${btn('Rename', { full: 1, k: softK(), act: 'plrename', p })}</div>` +
        group(visibility, { h: 'Visibility', f: 'Public playlists can be opened and saved offline by other Atrium users.' }) +
        `<div class="pad">${btn('Delete playlist', { full: 1, k: softK(), cls: 'danger', ic: 'trash', sheet: 'pldel', p })}</div>`,
    };
  };
  SH.pldel = p => ({ title: 'Delete this playlist?', size: 'alert', body: `<p class="altx">The songs stay in your library. Only the playlist is removed.</p><div class="pad stack">${btn('Delete', { full: 1, cls: 'danger', act: 'pldel', p })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>` });
  SH.addpl = p => {
    need('naviPlaylists');
    const pls = items(val('naviPlaylists')).filter(playlistCanEdit);
    return { title: 'Add to a playlist', body: (D.naviPlaylists?.status === 'loading' ? '<p class="altx">Loading playlists…</p>' : D.naviPlaylists?.status === 'error' ? `<div class="pad">${btn('Retry loading playlists', { act: 'retry' })}</div>` : '') + group([...pls.map(pl => row({ lead: `<span class="mosaic">${mosaicArt(pl.coverUrls || [])}</span>`, t: pl.name, s: `${pl.songCount || 0} songs`, act: 'pladd', p: { ...p, pl: pl.id, pn: pl.name } })), row({ lead: `<span class="ntile">${ic('plus')}</span>`, t: 'New playlist', sheet: 'plnew', p })], { cls: 'flushl' }) };
  };

  /* ---------- Torrent review ---------- */
  const DEST = [['movies', 'Movie'], ['tv', 'TV show'], ['music', 'Music'], ['audiobooks', 'Audiobook'], ['other', 'Other']];
  const normDest = v => ({ movie: 'movies', movies: 'movies', tv: 'tv', show: 'tv', series: 'tv', anime: 'tv', music: 'music', audiobook: 'audiobooks', audiobooks: 'audiobooks' })[String(v || '').toLowerCase()] || 'other';
  R.review = {
    tab: 'home', title: 'Review download', large: 'Confirm where it goes',
    body(p) {
      const k = 'prep:' + p.id;
      need(k, () => API.torrentPrepare(p.id), 600000);
      return gate([k], 'list', 'this download', () => {
        const v = val(k) || {};
        const sug = v.suggested || {};
        const R0 = S.ui['rv_' + p.id] || (S.ui['rv_' + p.id] = (() => {
          const files = (v.files || []).map(f => ({ rel: f.rel, name: f.name || String(f.rel || '').split('/').pop(), size: f.size, keep: f.default_action === 'keep' && !/(^|[._\-\s/])sample([._\-\s/]|$)/i.test(f.rel || '') }));
          const candidates = v.tmdb_matches || v.candidates || [];
          const m = (normDest(v.suggested_dest || sug.kind || v.category) === 'tv'
            ? candidates.find(candidate => sug.tmdb_id && String(candidate.tmdb_id) === String(sug.tmdb_id))
            : candidates[0]) || null;
          return { dest: normDest(m ? (m.kind || m.type) : (v.suggested_dest || sug.kind || v.category)), title: (m && (m.title || m.show || m.name)) || v.suggested_title || sug.title || sug.show || p.t || '', year: String((m && (m.year || String(m.release_date || m.first_air_date || '').slice(0, 4))) || v.suggested_year || sug.year || ''),
            season: String(sug.season || (v.seasons || [])[0] || 1), author: v.suggested_author || sug.author || '', sub: '', split: (v.seasons || []).length > 1, files, tmdb: m };
        })());
        const matches = v.tmdb_matches || v.candidates || [];
        R0.dest = ui('rvd_' + p.id, R0.dest);
        ['title', 'year', 'season', 'author', 'sub'].forEach(f => { R0[f] = ui(`rv:${p.id}:${f}`, R0[f]); });
        let h = `<div class="gh pad">What is it?</div>` + chips(DEST.map(([d, l]) => ({ l, on: d === R0.dest, act: `ui:rvd_${p.id}:${d}` })), { cls: 'pad' });
        const inp = (f, ph, mode) => `<div class="row"><input class="sinput rowin" data-k="rv:${p.id}:${f}" autocomplete="off"${mode ? ` inputmode="${mode}"` : ''} placeholder="${esc(ph)}" value="${esc(R0[f] || '')}"></div>`;
        h += group([inp('title', 'Title'), R0.dest !== 'other' ? inp('year', 'Year', 'numeric') : '', R0.dest === 'tv' ? inp('season', 'Season', 'numeric') : '', R0.dest === 'audiobooks' ? inp('author', 'Author') : '', R0.dest === 'other' ? inp('sub', 'Folder name') : ''], { h: 'Name' });
        if (matches.length) h += group(matches.slice(0, 5).map((m, i) => row({ t: m.title || m.show || m.name, s: [String(m.year || m.release_date || m.first_air_date || '').slice(0, 4), m.kind || m.type].filter(Boolean).join(' · '), right: R0.tmdb === m ? ic('check', 'tick') : '', act: 'rvmatch', p: { id: p.id, i } })), { h: 'Matches' });
        h += group(R0.files.map((f, i) => row({ t: f.name, s: [fmtBytes(f.size), f.keep ? 'Keep' : 'Remove'].filter(Boolean).join(' · '), toggle: !!f.keep, act: 'rvfile', p: { id: p.id, i } })), { h: 'Files', f: 'Files you turn off are deleted from the download folder.' });
        h += `<div class="pad">${btn('Move into library', { full: 1, cls: 'big', act: 'rvgo', p: { id: p.id }, dis: !R0.files.some(f => f.keep) || !String(R0.title).trim() })}</div>`;
        return h;
      });
    },
  };

  /* ---------- Settings sections ---------- */
  R.navlink = {
    tab: 'any', large: 'Navidrome', title: 'Navidrome',
    body() {
      need('navlink', () => API.navLinkGet(), 30000);
      return gate(['navlink'], 'list', 'Navidrome', () => {
        const v = val('navlink') || {};
        if (v.linked) return group([row({ tile: ['ccheck', 'var(--tint)'], t: 'Connected', s: v.nav_user ? `Signed in as ${v.nav_user}` : '' })], { f: 'Your music, playlists and play counts come from this Navidrome account.' }) +
          group([row({ icon: 'out', t: 'Disconnect', danger: 1, act: 'navunlink' })]);
        return group([
          `<div class="row"><input class="sinput rowin" data-k="nvu" autocomplete="username" autocapitalize="none" placeholder="Navidrome username" value="${esc(ui('nvu', ''))}"></div>`,
          `<div class="row"><input class="sinput rowin" data-k="nvp" data-enter="navlink" type="password" autocomplete="current-password" placeholder="Password"></div>`,
        ], { h: 'Connect your Navidrome account', f: 'Atrium keeps a token, not your password, and uses it to play your music.' }) + `<div class="pad">${btn('Connect', { full: 1, act: 'navlink' })}</div>`;
      });
    },
  };
  R.apps = {
    tab: 'any', large: 'Phone apps', title: 'Phone apps',
    body() {
      const url = location.origin;
      return group([row({ icon: 'link', t: 'Address to use', s: url, act: 'copy', p: { v: url } })], { f: 'Open this address on the phone. pimedia.local only works on your home Wi-Fi.' }) +
        group([row({ t: '1. Open this page in Safari' }), row({ t: '2. Tap Share, then Add to Home Screen' }), row({ t: '3. Open Atrium from your Home Screen' })], { h: 'iPhone and iPad' }) +
        group([row({ icon: 'get', t: 'Download Homeport for Android', act: 'apk' }), row({ t: 'Open the file, allow installs from Chrome once, then scan the code on the desktop Settings → Apps page.' })], { h: 'Android' });
    },
  };
  function setupAddress(raw) {
    const value = String(raw || '').trim();
    if (!value) return '';
    try {
      const url = new URL(value.includes('://') ? value : 'http://' + value);
      if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return '';
      return url.origin + url.pathname.replace(/\/$/, '');
    } catch { return ''; }
  }

  async function copyPhoneText(value) {
    const text = String(value || '').trim();
    if (!text) return;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        toast('Copied');
        return;
      } catch { /* Try browser selection below. */ }
    }
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;left:-9999px;top:0';
    document.body.appendChild(field);
    try {
      field.select();
      field.setSelectionRange(0, text.length);
      if (document.execCommand?.('copy')) {
        toast('Copied');
        return;
      }
    } catch { /* Leave the text selectable in the sheet below. */ }
    finally { field.remove(); }
    openSheet('copytext', { text });
  }

  SH.copytext = ({ text }) => ({
    title: 'Copy text',
    body: `<div class="pad"><input class="sinput rowin setup-address" readonly value="${esc(text)}" aria-label="Text to copy"><p class="cnt">Touch and hold the text to copy it.</p></div>`,
  });

  R.help = {
    tab: 'any', large: 'Setup help', title: 'Setup help',
    body() {
      need('setup', () => API.servicesSetupInfo(), 300000);
      const nativeSettings = !!window.webkit?.messageHandlers?.atriumServerSettings;
      const current = setupAddress(location.origin);
      const connection = nativeSettings
        ? row({ icon: 'link', t: 'Atrium server address', s: 'View your connection in Server Connection.', chev: 1, act: 'native-server-settings' })
        : row({ icon: 'link', t: 'Atrium server address', s: current || 'Address unavailable', act: current ? 'copy' : '',
          p: current ? { v: current } : null, cls: 'setup-help-service' });
      return group([connection], { h: 'This connection' }) + gate(['setup'], 'list', 'setup help', () => {
        const v = val('setup') || {};
        const services = items(v.services).map(service => {
          const address = setupAddress(service.configured_url || service.url);
          return row({ tile: ['server', '#8e8e93'], t: service.name, s: address || 'Address not configured',
            act: address ? 'copy' : '', p: address ? { v: address } : null, cls: 'setup-help-service' });
        });
        let h = services.length ? group(services, { h: 'Service addresses', f: 'Tap an address to copy it. Some addresses are only reachable from the server network.' }) : '';
        const ts = v.tailscale || {};
        const tailscale = setupAddress(ts.url || ts.hostname);
        if (tailscale) h += group([row({ icon: 'link', t: 'Tailscale', s: tailscale, act: 'copy', p: { v: tailscale }, cls: 'setup-help-service' })]);
        h += group([row({ icon: 'tablet', t: 'Kindle & Kobo', chev: 1, go: 'ereaders' }), row({ icon: 'phone', t: 'Phone apps', chev: 1, go: 'apps' })]);
        return h;
      });
    },
  };
  R.users = {
    tab: 'any', large: 'Users', title: 'Users',
    body() {
      need('users', () => API.adminUsers(), 30000);
      return gate(['users'], 'list', 'users', () => {
        const v = val('users') || {};
        const list = v.users || v.items || [];
        const me = String(app()?.user?.username || '').toLowerCase();
        return group(list.map(u => row({ lead: `<span class="avt">${esc(String(u.display_name || u.username || '?').charAt(0).toUpperCase())}</span>`, t: u.display_name || u.username,
          s: API.adminUserImmichOnly(u) ? 'Immich account only · Manage in Immich' : [u.is_admin ? 'Admin' : 'Member', Object.entries(u.services || {}).filter(([, service]) => service?.id || service?.linked).map(([k]) => SVC[k] || k).join(', ')].filter(Boolean).join(' · '),
          right: u.username.toLowerCase() === me ? '' : `<button class="ib sm"${act('openusr', { u: u.username })} aria-label="More">${ic('more')}</button>`,
          toggle: u.username.toLowerCase() === me || API.adminUserImmichOnly(u) ? null : !!u.enabled, act: u.username.toLowerCase() === me || API.adminUserImmichOnly(u) ? '' : 'userena', p: { u: u.username, on: u.enabled ? 0 : 1 } })), { h: 'People on this server', f: 'Turn someone off to stop them signing in. Tap ⋯ to change a password or remove someone. Immich account removal is managed in Immich.' }) +
          group([row({ icon: 'plus', t: 'Add a user', chev: 1, go: 'useradd' })]);
      });
    },
  };

  /* ---------- All settings (every section native, nothing falls back) ---------- */
  // Text inputs bind to S.ui by data-k; "draft" objects below hold edits until Save.
  const inRow = (k, ph, o = {}) => `<div class="row">${o.label ? `<div class="rt rlab"><div class="r1">${esc(o.label)}</div></div>` : ''}<input class="sinput rowin${o.label ? ' rinr' : ''}" data-k="${k}"${o.enter ? ` data-enter="${o.enter}"` : ''} type="${o.type || 'text'}"${o.mode ? ` inputmode="${o.mode}"` : ''} autocomplete="off" autocapitalize="none" placeholder="${esc(ph)}" value="${esc(ui(k, o.d == null ? '' : o.d))}"></div>`;
  const draft = (k, src) => (S.ui['dr_' + k] || (S.ui['dr_' + k] = JSON.parse(JSON.stringify(src || {}))));
  const SET_MAP = { '': 'settings', account: 'account', ereaders: 'ereaders', apps: 'apps', help: 'help', health: 'health', storage: 'setclean', users: 'users', library: 'setclean', navidrome: 'navlink', manga: 'setmanga', admin: 'setadmin', env: 'setenv', updates: 'setupdates', appearance: 'appearance', playback: 'setplay' };
  R.settings = {
    tab: 'any', large: 'Settings', title: 'Settings',
    body() {
      let h = window.webkit?.messageHandlers?.atriumServerSettings
        ? group([row({ tile: ['server', '#6155f5'], t: 'Server Connection', s: 'Change the Atrium server address', chev: 1, act: 'native-server-settings' })])
        : '';
      h += group([
        row({ tile: ['person', '#0088ff'], t: 'Account', chev: 1, go: 'account' }),
        app()?.canAccessFiles ? row({ tile: ['folder', '#0088ff'], t: admin() ? 'Files' : 'My files', chev: 1, go: 'files' }) : '',
        row({ tile: ['half', '#0088ff'], t: 'Appearance', chev: 1, go: 'appearance' }),
        row({ tile: ['tablet', '#ff8d28'], t: 'Kindle & Kobo', chev: 1, go: 'ereaders' }),
        row({ tile: ['note', '#ff2d55'], t: 'Navidrome account', chev: 1, go: 'navlink' }),
        row({ tile: ['phone', '#34c759'], t: 'Phone apps', chev: 1, go: 'apps' }),
        row({ tile: ['note', '#af52de'], t: 'Playback', s: 'Crossfade between songs', chev: 1, go: 'setplay' }),
        row({ tile: ['help', '#8e8e93'], t: 'Setup help', chev: 1, go: 'help' }),
      ], { h: 'You' });
      if (admin()) {
        h += group([
          row({ tile: ['server', '#34c759'], t: 'Server health', chev: 1, go: 'health' }),
          row({ tile: ['disk', '#ff8d28'], t: 'Storage', chev: 1, go: 'storage' }),
          row({ tile: ['film', '#0088ff'], t: 'Library and cleanup', s: 'Rescan Jellyfin, remove duplicates', chev: 1, go: 'setclean' }),
          row({ tile: ['manga', '#6155f5'], t: 'Manga sources', chev: 1, go: 'setmanga' }),
          row({ tile: ['people', '#6155f5'], t: 'Users', chev: 1, go: 'users' }),
        ], { h: 'Server' });
        h += group([
          row({ tile: ['clock', '#ff8d28'], t: 'Maintenance and schedules', s: 'Scans, recommendations, notifications', chev: 1, go: 'setadmin' }),
          row({ tile: ['doc', '#34c759'], t: 'Backup and restore', chev: 1, go: 'setbackup' }),
          row({ tile: ['code', '#8e8e93'], t: 'Environment', s: 'Server keys and restart', chev: 1, go: 'setenv' }),
          row({ tile: ['list', '#0088ff'], t: 'Download history', s: 'Older downloads and recovery', chev: 1, go: 'history' }),
        ], { h: 'Advanced' });
      }
      h += group([row({ tile: ['sparkle', '#ff2d55'], t: 'What’s new', v: 'v' + (window.PIMEDIA_ASSET_VERSION || ''), chev: 1, go: 'setupdates' })]);
      return h;
    },
  };
  // Crossfade lives on the shared music player store, so the setting is the
  // same one the desktop and tablet Settings → Playback pane changes.
  const xfSecs = n => `${n} ${n === 1 ? 'second' : 'seconds'}`;
  function xfFill(value, max) {
    const ratio = max > 1 ? Math.max(0, Math.min(1, (value - 1) / (max - 1))) : 1;
    const correction = 12 * (1 - 2 * ratio);
    return ratio === 0 || ratio === 1 ? `${ratio * 100}%`
      : `calc(${ratio * 100}% ${correction < 0 ? '-' : '+'} ${Math.abs(correction)}px)`;
  }
  const qualityLabel = height => height === 2160 ? '4K' : height + 'p';
  SH.youtubequality = () => {
    const quality = PiMediaYouTubeDownloadQuality;
    const selected = quality.get();
    return {
      title: 'YouTube offline quality',
      body: group(quality.options.map(height => row({
        t: qualityLabel(height), act: 'youtube-quality', p: { height },
        right: height === selected ? ic('check', 'qualityCheck') + '<span class="qualitySelected">Selected</span>' : '',
      }))),
    };
  };
  R.setplay = {
    tab: 'any', large: 'Playback', title: 'Playback',
    body() {
      const pp = store('previewPlayer') || {};
      const ok = !!pp.crossfadeSupported;
      const on = ok && !!pp.crossfade;
      const secs = Number(pp.crossfadeSeconds) || 6;
      const fade = typeof pp.crossfadeFadeLength === 'function' ? pp.crossfadeFadeLength() : secs;
      const slider = (k, label, sub, v, max) => `<div class="row xfrow${on ? '' : ' xfoff'}"><div class="xfHead"><label for="xf-${k}">${label}</label><output for="xf-${k}" data-xfvalue="${k}" aria-live="off">${v} s</output></div><span class="xfDetail" id="xf-detail-${k}">${sub}</span>` +
        `<input id="xf-${k}" class="xfr" type="range" min="1" max="${max}" step="1" value="${v}" style="--xf-fill:${xfFill(v, max)}" data-xf="${k}"${on && max > 1 ? '' : ' disabled'} aria-describedby="xf-detail-${k}" aria-valuetext="${xfSecs(v)}"></div>`;
      const ios = ok && !pp.crossfadeVolume;
      const foot = [!ok ? 'This browser can’t fade songs, so they play straight after each other.'
        : ios ? 'On iPhone and iPad the old song fades out under the new one while Atrium is on screen. iOS doesn’t let web apps fade the new song in, so it starts at full volume. With the screen locked, songs play straight after each other.' : 'Saved on this device.',
        on && pp.crossfadeStatus ? pp.crossfadeStatus : ''].filter(Boolean).join(' ');
      return group([
        row({ t: 'Crossfade', toggle: on, act: ok ? 'xftog' : '', cls: ok ? 'xfsw' : 'xfsw xfoff' }),
        slider('overlap', 'Overlap', 'How long both songs play together', secs, 12),
        slider('fade', 'Fade', 'How long the volume takes to change', fade, secs),
      ], { h: 'Music', f: foot }) + group([
        row({ t: 'YouTube offline quality', s: 'Highest available resolution up to this limit',
          v: qualityLabel(PiMediaYouTubeDownloadQuality.get()), chev: 1, sheet: 'youtubequality' }),
      ], { h: 'YouTube' });
    },
  };
  R.setupdates = {
    tab: 'any', large: 'What’s new', title: 'What’s new',
    body() {
      let list = [];
      try { list = (typeof window.servicesView === 'function' ? window.servicesView().changelogItems : []) || []; } catch { list = []; }
      if (!list.length) return empty({ ic: 'sparkle', t: 'Nothing listed yet' });
      return group(list.map(it => row({ lead: pill('v' + it.version), t: it.title, s: it.detail })), { cls: 'flushl' });
    },
  };

  // Library and cleanup: Jellyfin rescan plus the duplicate finder from desktop.
  function dupGroups(rows, key) {
    const by = new Map();
    rows.forEach(r => { const k = String(key(r) || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); if (!k) return; if (!by.has(k)) by.set(k, []); by.get(k).push(r); });
    return [...by.values()].filter(g => g.length > 1);
  }
  R.setclean = {
    tab: 'any', large: 'Library and cleanup', title: 'Library and cleanup',
    body() {
      need('cl:manga', () => API.mangaLibrary(), 30000);
      need('cl:mhist', () => API.mangaHistoryDuplicates(), 30000);
      need('torrents', null, 30000);
      let h = group([
        row({ tile: ['retry', '#0088ff'], t: 'Rescan Jellyfin library', s: 'Picks up new movies and shows now', act: 'setrun', p: { a: 'jellyfin_scan' } }),
        row({ tile: ['note', '#ff2d55'], t: 'Rescan Navidrome', act: 'setrun', p: { a: 'navidrome_scan' } }),
        row({ tile: ['lyrics', '#ff8d28'], t: 'Rescan Audiobookshelf', act: 'setrun', p: { a: 'audiobookshelf_scan' } }),
        row({ tile: ['disk', '#34c759'], t: 'Find duplicates now', act: 'setrun', p: { a: 'duplicate_scan' } }),
      ], { h: 'Libraries' });
      h += gate(['cl:manga', 'cl:mhist', 'torrents'], 'list', 'cleanup', () => {
        const mangaG = dupGroups(items(val('cl:manga')), m => m.title);
        const histG = ((val('cl:mhist') || {}).groups) || [];
        const q = val('torrents') || {};
        const movieRows = [...(q.moved || []), ...(q.history || [])].filter(it => ['movies', 'movie', 'tv', 'anime'].includes(String(it.category || it.dest_type || '').toLowerCase()));
        const movieG = dupGroups(movieRows, it => it.media_title || it.display_title || it.title);
        let b = '';
        if (!mangaG.length && !histG.length && !movieG.length) return b + empty({ ic: 'ccheck', t: 'No duplicates', s: 'Your manga list and download history are tidy.' });
        mangaG.forEach(g => { b += group(g.map((m, i) => row({ img: mangaCover(m), imgc: 'po', t: m.title, s: [m.source, m.current_chapter ? `Reading ${m.current_chapter}` : ''].filter(Boolean).join(' · '), right: i ? `<button class="ib sm"${act('cldup', { k: 'manga', id: m.id })} aria-label="Remove">${ic('trash')}</button>` : pill('Keep', 'ok') })), { h: 'Manga followed twice' }); });
        if (histG.length) b += group([row({ tile: ['manga', '#6155f5'], t: `${histG.length} manga with repeated history`, s: 'Merge them into one entry each', right: btn('Tidy', { sm: 1, k: softK(), act: 'cldup', p: { k: 'mhist' } }) })], { h: 'Manga history' });
        movieG.forEach(g => { b += group(g.map((it, i) => row({ t: it.display_title || it.title, s: it.final_destination_path || ago(it.updated_at), right: i ? `<button class="ib sm"${act('cldup', { k: 'movie', id: it.id })} aria-label="Archive">${ic('trash')}</button>` : pill('Keep', 'ok') })), { h: 'Downloaded twice', f: 'Removing only clears the history row. The file in your library stays.' }); });
        return b;
      });
      return h;
    },
  };

  R.setmanga = {
    tab: 'any', large: 'Manga sources', title: 'Manga sources',
    body() {
      need('msrc', () => API.mangaSources(), 300000);
      return gate(['msrc'], 'list', 'manga sources', () => {
        const d = draft('msrc', { sources: ((val('msrc') || {}).sources || []).slice().sort((a, b) => (a.priority || 0) - (b.priority || 0)) });
        const n = d.sources.length;
        return group(d.sources.map((s, i) => row({ t: s.label || s.name || s.key, s: [s.enabled ? `Checked ${i + 1}${['st', 'nd', 'rd'][i] || 'th'}` : 'Off', s.status || s.health || ''].filter(Boolean).join(' · '),
          right: `<button class="ib sm"${act('msrcmv', { i, d: -1 })} aria-label="Move up"${i ? '' : ' disabled'}>${ic('back', 'rup')}</button><button class="ib sm"${act('msrcmv', { i, d: 1 })} aria-label="Move down"${i < n - 1 ? '' : ' disabled'}>${ic('chevd')}</button>`,
          toggle: !!s.enabled, act: 'msrcon', p: { i } })), { h: 'Where chapters come from', f: 'Atrium tries sources from the top down and fills gaps from the next one.' }) +
          `<div class="pad">${btn('Save', { full: 1, act: 'msrcsave', dis: !S.ui.msrcDirty })}</div>`;
      });
    },
  };

  const NOTIF_ROWS = [['downloads_complete', 'Downloads complete', 'Quiet notices when downloads or imports finish.'], ['failed_imports', 'Failed imports', 'Import failures on Home.'], ['books_sent', 'Books sent', 'Kindle and Kobo sends.'], ['nas_warnings', 'Storage warnings', 'Low space or a missing media drive.'], ['duplicate_scans', 'Duplicate scans', 'Cleanup findings and stuck scans.']];
  const REC_MODES = [['rediscover', 'Rediscover old library', 'Things you have but haven’t watched in a while'], ['popular_missing', 'Popular but missing', 'Well-liked titles you don’t have yet'], ['genre_mood', 'Genre mood', 'Stick to one genre or mood']];
  const SCH_ROWS = [['storage_scan_hours', 'Storage scan'], ['duplicate_scan_hours', 'Duplicate scan'], ['recommendation_refresh_hours', 'Recommendations'], ['navidrome_scan_hours', 'Navidrome scan']];
  const MAINT = [['storage_scan', 'Scan storage', 'disk'], ['duplicate_scan', 'Find duplicates', 'swap'], ['recommendations_refresh', 'Refresh recommendations', 'sparkle'], ['jellyfin_scan', 'Rescan Jellyfin', 'film'], ['navidrome_scan', 'Rescan Navidrome', 'note'], ['audiobookshelf_scan', 'Rescan Audiobookshelf', 'lyrics']];
  R.setadmin = {
    tab: 'any', large: 'Maintenance', title: 'Maintenance',
    body() {
      need('recprefs', () => API.recommendationPreferences(), 300000);
      need('notifprefs', () => API.notificationPreferences(), 300000);
      need('sched', () => API.automationSchedules(), 300000);
      let h = group(MAINT.map(([a, t, i]) => row({ icon: i, t, right: S.ui['run_' + a] ? pill('Running') : btn('Run', { sm: 1, k: softK(), act: 'setrun', p: { a } }) })), { h: 'Run now' });
      h += gate(['sched'], 'list', 'schedules', () => {
        const d = draft('sched', val('sched'));
        return group([row({ t: 'Scheduled maintenance', s: 'Run these scans by themselves', toggle: !!d.enabled, act: 'drtog', p: { k: 'sched', f: 'enabled' } }),
          ...(d.enabled ? SCH_ROWS.map(([f, l]) => inRow('sch:' + f, 'Hours', { label: l + ' (hours)', mode: 'numeric', d: d[f] == null ? '' : d[f] })) : [])], { h: 'Schedules' }) +
          `<div class="pad">${btn('Save schedules', { full: 1, k: softK(), act: 'drsave', p: { k: 'sched' } })}</div>`;
      });
      h += gate(['recprefs'], 'list', 'recommendation settings', () => {
        const d = draft('recprefs', val('recprefs'));
        return group([...REC_MODES.map(([m, t, s]) => row({ t, s, right: d.mode === m ? ic('check', 'tick') : '', act: 'drset', p: { k: 'recprefs', f: 'mode', v: m } })),
          d.mode === 'genre_mood' ? inRow('rec:genre_mood', 'For example: thriller, cosy, sci-fi', { d: d.genre_mood || '' }) : '',
          row({ t: 'Hide things already watched', toggle: !!d.hide_seen, act: 'drtog', p: { k: 'recprefs', f: 'hide_seen' } })], { h: 'Recommendations' }) +
          `<div class="pad">${btn('Save recommendations', { full: 1, k: softK(), act: 'drsave', p: { k: 'recprefs' } })}</div>`;
      });
      h += gate(['notifprefs'], 'list', 'notification settings', () => {
        const d = draft('notifprefs', val('notifprefs'));
        return group(NOTIF_ROWS.map(([f, t, s]) => row({ t, s, toggle: !!d[f], act: 'drtog', p: { k: 'notifprefs', f } })), { h: 'Notifications' }) +
          `<div class="pad">${btn('Save notifications', { full: 1, k: softK(), act: 'drsave', p: { k: 'notifprefs' } })}</div>`;
      });
      h += group([row({ icon: 'list', t: 'Audit log', s: 'Who did what, and when', chev: 1, act: 'auditlog' })]);
      return h;
    },
  };

  R.setbackup = {
    tab: 'any', large: 'Backup and restore', title: 'Backup and restore',
    body() {
      const ex = S.ui.bkExport;
      let h = group([
        row({ icon: 'doc', t: ex ? 'Backup ready' : 'Make a backup', s: ex ? `${Math.max(1, Math.round(ex.length / 1024))} KB of settings, lists and preferences` : 'Settings, lists and preferences as text', act: ex ? '' : 'bkmake' }),
        ex ? row({ icon: 'link', t: 'Copy backup', act: 'bkcopy' }) : '',
        ex ? row({ icon: 'get', t: 'Save backup as a file', act: 'bkfile' }) : '',
      ], { h: 'Backup', f: 'Media files aren’t included. Keep the backup somewhere safe; it can include user names.' });
      h += `<section class="grp"><div class="gh">Restore</div><div class="gl"><div class="row"><textarea class="sinput tarea" data-k="bkText" rows="5" placeholder="Paste a backup here">${esc(ui('bkText', ''))}</textarea></div></div></section>`;
      h += `<div class="pad">${btn('Check backup', { full: 1, k: softK(), act: 'bkpreview', dis: !String(ui('bkText', '')).trim() })}</div>`;
      const pv = S.ui.bkPreview;
      if (pv) {
        h += group([...(pv.areas || pv.rows || []).map(r => row({ t: r.label || r.area || r.key, s: r.summary || r.detail || (r.count != null ? `${r.count} items` : '') })), ...(pv.warnings || []).map(w => row({ icon: 'warn', t: w }))], { h: 'This backup would restore' });
        if (pv.can_apply) h += `<div class="pad">${btn('Restore now', { full: 1, cls: 'danger', sheet: 'bkapply' })}</div>`;
      }
      return h;
    },
  };
  SH.bkapply = () => ({
    title: 'Restore this backup?', size: 'alert',
    body: `<p class="altx">It replaces the matching settings on the server.</p><div class="pad stack">${btn('Restore', { full: 1, cls: 'danger', act: 'bkapply' })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });

  R.setenv = {
    tab: 'any', large: 'Environment', title: 'Environment',
    body() {
      need('env', () => API.adminEnv(), 300000);
      return gate(['env'], 'list', 'environment keys', () => {
        const v = val('env') || {};
        const list = v.items || [];
        const groups = ['All', ...new Set(list.map(i => i.group))];
        const g = ui('envg', 'All');
        const q = String(ui('envq', '')).trim().toLowerCase();
        let h = v.pending_restart || S.ui.envRestart ? banner({ k: 'warn', ic: 'retry', t: 'Restart needed', s: 'Saved changes apply after Atrium restarts.', b: btn('Restart', { sm: 1, sheet: 'envrestart' }) }) : '';
        h += field('envq', 'Search keys', 'noop', null, 300);
        h += chips(groups.map(x => ({ l: x, on: x === g, act: 'ui:envg:' + x })), { cls: 'pad' });
        const shown = list.filter(i => (g === 'All' || i.group === g) && (!q || i.key.toLowerCase().includes(q)));
        const by = new Map();
        shown.forEach(i => { if (!by.has(i.group)) by.set(i.group, []); by.get(i.group).push(i); });
        by.forEach((rows, name) => {
          h += group(rows.map(i => row({ t: i.key, s: i.secret ? (i.set ? '••••••••' : 'Not set') : (String(i.value == null ? '' : i.value) || 'Not set'), right: i.overridden ? pill('Changed', 'new') : '', chev: 1, sheet: 'envkey', p: { k: i.key } })), { h: name });
        });
        return h + (shown.length ? '' : empty({ ic: list.length ? 'search' : 'code', t: list.length ? 'No keys match' : 'No keys to show', s: list.length ? '' : 'This server didn’t report any environment keys.' }));
      });
    },
  };
  SH.envkey = p => {
    const it = ((val('env') || {}).items || []).find(i => i.key === p.k) || { key: p.k };
    const rev = S.ui['envrev_' + p.k];
    if (S.ui['envv_' + p.k] === undefined) S.ui['envv_' + p.k] = it.secret ? '' : String(it.value == null ? '' : it.value);
    return {
      title: it.key,
      body: `${it.help || it.description ? `<p class="altx">${esc(it.help || it.description)}</p>` : ''}` +
        group([inRow('envv_' + p.k, it.secret ? (it.set ? 'Type a new value to replace it' : 'Value') : 'Value', { type: it.secret ? 'password' : 'text' }),
          it.secret && it.set ? row({ icon: 'eye', t: rev != null ? rev : 'Show current value', act: 'envreveal', p }) : ''], { f: 'Applies after Atrium restarts.' }) +
        `<div class="pad stack">${btn('Save', { full: 1, act: 'envsave', p })}${it.overridden ? btn('Reset to default', { full: 1, k: softK(), act: 'envreset', p }) : ''}</div>`,
    };
  };
  SH.envrestart = () => ({
    title: 'Restart Atrium?', size: 'alert',
    body: `<p class="altx">Everyone is disconnected for a few seconds. Pages reconnect by themselves.</p><div class="pad stack">${btn('Restart', { full: 1, cls: 'danger', act: 'envrestart' })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });

  // Download history: everything finished or archived, with restore.
  R.history = {
    tab: 'any', large: 'Download history', title: 'Download history',
    acts: () => [{ ic: 'sliders', act: 'classic:queue', l: 'Advanced recovery' }],
    body(p) {
      need('torrents', null, 15000);
      const k = selectedPageTab('history', p);
      return gate(['torrents'], 'list', 'download history', () => {
        const q = val('torrents') || {};
        if (k === 'arch') {
          const list = q.archived || [];
          if (!list.length) return empty({ ic: 'tray', t: 'Nothing archived' });
          return group(list.slice(0, 200).map(t => row({ t: t.display_title || t.title || 'Download', s: [t.category, ago(t.updated_at)].filter(Boolean).join(' · '), right: btn('Restore', { sm: 1, k: softK(), act: 'hrestore', p: { id: t.id } }) })), { cls: 'flushl' });
        }
        const list = [...(q.moved || []), ...(q.history || [])].sort((a, b) => (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0));
        if (!list.length) return empty({ ic: 'tray', t: 'No finished downloads' });
        return group(list.slice(0, 200).map(t => row({ tile: [String(t.status) === 'failed' ? 'warn' : 'ccheck', String(t.status) === 'failed' ? '#ff383c' : '#34c759'], t: t.display_title || t.title || 'Download', s: t.final_destination_path || ago(t.updated_at), chev: 1, go: 'dlx', p: { id: t.id } })), { cls: 'flushl' }) +
          `<div class="pad">${btn('Archive finished downloads', { full: 1, k: softK(), sheet: 'harchive' })}</div>`;
      });
    },
  };
  SH.harchive = () => ({
    title: 'Archive finished downloads?', size: 'alert',
    body: `<p class="altx">They move to Archived. Files in your library stay where they are.</p><div class="pad stack">${btn('Archive', { full: 1, act: 'harchive' })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });

  // Music: import a playlist from a CSV (Spotify via Exportify, Apple Music, etc.).
  let csvFile = null;
  R.musicimport = {
    tab: 'music', large: 'Import a playlist', title: 'Import a playlist',
    body() {
      const pv = S.ui.csvPreview;
      let h = group([
        `<label class="row tap"><span class="ricon">${ic('upload')}</span><div class="rt"><div class="r1">${esc(csvFile ? csvFile.name : 'Choose a CSV file')}</div><div class="r2">Spotify (export it with Exportify), Apple Music or any CSV with title and artist</div></div><input type="file" accept=".csv,text/csv" data-csv hidden></label>`,
      ], { f: 'Atrium checks which songs you already have before downloading anything.' });
      need('musicQueue', null, 15000);
      const imports = mreqAll().filter(isCsvImport).sort((a, b) => mreqTs(b) - mreqTs(a));
      h += group(imports.slice(0, 8).map(mreqRow), { h: 'Recent imports' });
      if (S.ui.csvBusy) h += `<div class="pad">${skel('list')}</div>`;
      if (pv) {
        const tracks = pv.tracks || [];
        const miss = tracks.filter(t => !t.inLibrary).length;
        h += banner({ k: 'info', ic: 'note', t: `${tracks.length} songs`, s: `${tracks.length - miss} already in your library, ${miss} to download` });
        h += group([inRow('csvName', 'Playlist name', { d: csvFile ? csvFile.name.replace(/\.csv$/i, '') : '' }), row({ t: 'Make a Navidrome playlist', toggle: ui('csvPl', '1') === '1', act: 'ui:csvPl:' + (ui('csvPl', '1') === '1' ? '0' : '1') })]);
        h += `<div class="pad">${btn(miss ? `Download ${miss} songs` : 'Import', { full: 1, act: 'csvgo' })}</div>`;
        h += group(tracks.slice(0, 80).map(t => row({ t: t.title, s: t.artist, right: t.inLibrary ? pill('Have it', 'ok') : '' })), { h: 'Songs' });
      }
      return h;
    },
  };
  function csvPick(file) {
    csvFile = file;
    S.ui.csvPreview = null; S.ui.csvBusy = 1; render(true);
    const fd = new FormData();
    fd.append('file', file);
    API.musicCsvPreview(fd).then(d => {
      const have = new Set(items(val('naviSongs')).map(s => (String(s.title || '') + '|' + String(s.artist || '')).toLowerCase()));
      const tracks = (d.tracks || []).map(t => { const here = have.has((String(t.title || '') + '|' + String(t.artist || '')).toLowerCase()); return { ...t, inLibrary: !t.download || here, matchedHere: here }; });
      S.ui.csvPreview = { tracks };
    }).catch(e => toast(e.message || "Couldn't read that CSV")).finally(() => { S.ui.csvBusy = 0; render(true); });
  }

  SH.usermore = p => {
    const u = (((val('users') || {}).users) || ((val('users') || {}).items) || []).find(x => x.username === p.u) || { username: p.u };
    const prefs = u.preferences || {};
    const accessRow = (key, label, on, detail = '') => row({ icon: 'lock', t: label, s: detail, toggle: on,
      act: 'usermedia', p: { u: u.username, key, on: on ? 0 : 1 },
    });
    return {
      title: u.display_name || u.username,
      body: group([
        row({ icon: 'lock', t: 'Change password', sheet: 'userpw', p }),
        !u.is_admin ? accessRow('files_access_enabled', 'My Files access', prefs.files_access_enabled !== false) : '',
        !u.is_admin && prefs.files_access_enabled !== false ? accessRow('files_media_root_enabled', 'Browse the Media folder', !!prefs.files_media_root_enabled) : '',
        !u.is_admin ? accessRow('manage_series_enabled', 'Manage TV series', !!prefs.manage_series_enabled, 'Can re-identify and delete TV series they can access.') : '',
        API.adminUserImmichOnly(u) ? row({ icon: 'info', t: 'Immich account retained', s: 'Manage account removal in Immich to review what happens to their photos.' }) : row({ icon: 'trash', t: 'Delete user', danger: 1, sheet: 'userdel', p }),
      ]),
    };
  };
  SH.userpw = p => ({ title: 'New password', body: group([inRow('upw', 'New password', { type: 'password' })], { f: `Changes ${p.u}’s password in Jellyfin and the other apps.` }) + `<div class="pad">${btn('Save', { full: 1, act: 'userpw', p })}</div>` });
  SH.userdel = p => ({ title: `Delete ${p.u}?`, body: `<p class="altx">This removes their supported media accounts. Their Immich account and photos are retained and will still appear in Users. Type their user name to confirm.</p>` + group([inRow('udel', p.u)]) + `<div class="pad">${btn('Delete', { full: 1, cls: 'danger', act: 'userdel', p, dis: !!S.ui.userDeleteBusy })}</div>` });
  R.useradd = {
    tab: 'any', large: 'Add a user', title: 'Add a user',
    body() {
      const sv = draft('useradd', { admin: false, services: { jellyfin: true, audiobookshelf: true, navidrome: true, workout: true, immich: false } });
      return group([inRow('nuName', 'User name'), inRow('nuPass', 'Password', { type: 'password' }), sv.services.immich ? inRow('nuMail', 'Email for Immich', { type: 'email' }) : ''], { h: 'Sign in' }) +
        group([row({ t: 'Admin', s: 'Can change settings and manage people', toggle: !!sv.admin, act: 'drtog', p: { k: 'useradd', f: 'admin' } })]) +
        group(Object.keys(sv.services).map(s => s === 'navidrome' && val('users')?.capabilities?.navidrome?.personal_libraries ? row({ t: 'Music', s: 'Private library created and linked automatically', right: ic('check') }) : row({ t: SVC[s] || s, toggle: !!sv.services[s], act: 'drtog', p: { k: 'useradd', f: 'services.' + s } })), { h: 'Apps they can use' }) +
        `<div class="pad">${btn('Create user', { full: 1, act: 'useradd' })}</div>`;
    },
  };

  const SET_ACTS = {
    openusr(p) { openSheet('usermore', p); },
    setrun(p) {
      if (S.ui['run_' + p.a]) return;
      S.ui['run_' + p.a] = 1; render(true);
      const run = p.a === 'jellyfin_scan' && API.jellyfinRefresh ? API.activityMaintenanceRun(p.a).catch(() => API.jellyfinRefresh()) : API.activityMaintenanceRun(p.a);
      run.then(r => toast((r && r.message) || 'Started')).catch(e => toast(e.message || "Couldn't start it")).finally(() => { S.ui['run_' + p.a] = 0; render(true); });
    },
    cldup(p) {
      const run = p.k === 'manga' ? API.mangaUnfollow(p.id) : p.k === 'mhist' ? API.mangaHistoryCompact() : API.torrentDelete(p.id);
      run.then(r => { refresh('cl:manga', 'cl:mhist', 'torrents', 'manga'); render(true); toast(p.k === 'mhist' ? `Tidied ${(r && r.removed) || 0} rows` : 'Removed'); }).catch(e => toast(e.message || "Couldn't remove it"));
    },
    msrcon(p) { const d = S.ui.dr_msrc; if (!d) return; const s = d.sources[+p.i]; s.enabled = !s.enabled; S.ui.msrcDirty = 1; render(true); },
    msrcmv(p) { const d = S.ui.dr_msrc; if (!d) return; const i = +p.i, j = i + +p.d; if (j < 0 || j >= d.sources.length) return; [d.sources[i], d.sources[j]] = [d.sources[j], d.sources[i]]; S.ui.msrcDirty = 1; render(true); },
    msrcsave() {
      const d = S.ui.dr_msrc; if (!d) return;
      API.mangaSourcesSave(d.sources.map((s, i) => ({ source: s.key, enabled: !!s.enabled, priority: (i + 1) * 10 })))
        .then(r => { D.msrc = { status: 'ok', v: r, t: Date.now() }; delete S.ui.dr_msrc; S.ui.msrcDirty = 0; render(true); toast('Saved'); }).catch(e => toast(e.message || "Couldn't save"));
    },
    drtog(p) {
      const d = S.ui['dr_' + p.k]; if (!d) return;
      const path = p.f.split('.'); let o = d;
      while (path.length > 1) { const f = path.shift(); o = o[f] || (o[f] = {}); }
      o[path[0]] = !o[path[0]];
      render(true);
    },
    drset(p) { const d = S.ui['dr_' + p.k]; if (d) { d[p.f] = p.v; render(true); } },
    drsave(p) {
      const d = S.ui['dr_' + p.k]; if (!d) return;
      const body = JSON.parse(JSON.stringify(d));
      if (p.k === 'sched') SCH_ROWS.forEach(([f]) => { const v = S.ui['sch:' + f]; if (v !== undefined && v !== '') body[f] = Number(v) || body[f]; });
      if (p.k === 'recprefs' && S.ui['rec:genre_mood'] !== undefined) body.genre_mood = S.ui['rec:genre_mood'];
      let run;
      if (p.k === 'sched') run = API.automationSchedulesSave(body);
      else if (p.k === 'recprefs') run = API.recommendationPreferencesSave(body);
      else {
        delete body.browser_notifications;
        run = API.notificationPreferencesSave(body);
      }
      run.then(r => { D[p.k] = { status: 'ok', v: r || body, t: Date.now() }; delete S.ui['dr_' + p.k]; render(true); toast('Saved'); window.dispatchEvent(new CustomEvent('pimedia:activity-refresh')); })
        .catch(e => toast(e.message || "Couldn't save"));
    },
    auditlog() { S.ui.acts = 'audit'; navTo('activity'); },
    bkmake() { API.settingsExport().then(d => { S.ui.bkExport = JSON.stringify(d, null, 2); render(true); }).catch(e => toast(e.message || "Couldn't make a backup")); },
    bkcopy() { navigator.clipboard.writeText(S.ui.bkExport || '').then(() => toast('Copied')).catch(() => toast("Couldn't copy. Save it as a file instead")); },
    bkfile() {
      try {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([S.ui.bkExport || ''], { type: 'application/json' }));
        a.download = `pimedia-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      } catch { toast("Couldn't save the file"); }
    },
    bkpreview() {
      let payload;
      try { payload = JSON.parse(S.ui.bkText || '{}'); } catch { toast('That isn’t a Atrium backup'); return; }
      API.settingsRestorePreview(payload).then(r => { S.ui.bkPreview = r || {}; render(true); }).catch(e => { S.ui.bkPreview = null; render(true); toast(e.message || "Couldn't read that backup"); });
    },
    bkapply() {
      closeSheet();
      let payload;
      try { payload = JSON.parse(S.ui.bkText || '{}'); } catch { return; }
      API.settingsRestoreApply(payload).then(r => { S.ui.bkPreview = null; S.ui.bkText = ''; render(true); toast(`Restored ${(r && r.applied && r.applied.length) || 0} areas`); }).catch(e => toast(e.message || 'Restore failed'));
    },
    envreveal(p) { API.adminEnvReveal(p.k).then(r => { S.ui['envrev_' + p.k] = String((r && r.value) || ''); render(true); }).catch(e => toast(e.message || "Couldn't show it")); },
    envsave(p) { envWrite({ [p.k]: String(S.ui['envv_' + p.k] == null ? '' : S.ui['envv_' + p.k]) }, p.k); },
    envreset(p) { envWrite({ [p.k]: null }, p.k); },
    envrestart() {
      closeSheet();
      toast('Restarting Atrium…');
      API.adminEnvRestart().then(async () => {
        const t0 = Date.now();
        await new Promise(r => setTimeout(r, 2500));
        while (Date.now() - t0 < 90000) {
          try { const r = await fetch('/health', { cache: 'no-store' }); if (r.ok) break; } catch { /* still restarting */ }
          await new Promise(r => setTimeout(r, 1500));
        }
        S.ui.envRestart = 0; refresh('env'); render(true); toast('Atrium restarted');
      }).catch(e => toast(e.message || 'Restart failed'));
    },
    hrestore(p) { API.torrentRestore(p.id).then(() => { refresh('torrents'); render(true); toast('Restored'); }).catch(e => toast(e.message || "Couldn't restore it")); },
    harchive() { closeSheet(); API.torrentArchiveAll().then(r => { refresh('torrents'); render(true); toast(`Archived ${(r && r.archived) || 0}`); }).catch(e => toast(e.message || "Couldn't archive")); },
    csvgo() {
      const pv = S.ui.csvPreview; if (!pv || !csvFile || S.ui.csvSubmitting) return;
      S.ui.csvSubmitting = true;
      const fd = new FormData();
      fd.append('file', csvFile);
      fd.append('playlist_name', String(ui('csvName', csvFile.name.replace(/\.csv$/i, '')) || 'Imported playlist').trim() || 'Imported playlist');
      fd.append('make_navidrome_playlist', ui('csvPl', '1') === '1' ? 'true' : 'false');
      const ex = pv.tracks.filter(t => t.matchedHere).map(t => ({ artist: t.artist, title: t.title }));
      if (ex.length) fd.append('exclude', JSON.stringify(ex));
      API.musicCsvUpload(fd).then(r => {
        S.ui.csvPreview = null; csvFile = null;
        refresh('musicQueue');
        need('musicQueue');
        if (r?.request_id) openSheet('musicdownload', { id: r.request_id });
      }).catch(error => toast(error.message || 'Import failed')).finally(() => { S.ui.csvSubmitting = false; render(true); });
    },
    usermedia(p) { API.adminUserPreferences(p.u, { [p.key]: !!+p.on }).then(() => { refresh('users'); closeSheet(); render(true); toast('Saved'); }).catch(e => toast(e.message || "Couldn't change it")); },
    userpw(p) {
      const pw = String(S.ui.upw || ''); if (pw.length < 4) { toast('Use at least 4 characters'); return; }
      API.adminUserPassword(p.u, pw).then(r => { S.ui.upw = ''; closeSheet(); toast(r && r.success === false ? 'Changed, with warnings from some apps' : 'Password changed'); }).catch(e => toast(e.message || "Couldn't change it"));
    },
    userdel(p) {
      if (S.ui.userDeleteBusy) return;
      if (String(S.ui.udel || '') !== p.u) { toast('Type the user name exactly'); return; }
      S.ui.userDeleteBusy = true; render(true);
      API.adminUserDelete(p.u, p.u).then(result => {
        const feedback = API.adminUserDeleteFeedback(result);
        S.ui.udel = ''; closeSheet(); refresh('users'); render(true);
        toast(feedback.message, { detail: feedback.detail, ic: feedback.warning ? 'warn' : 'check', long: true });
      }).catch(e => toast(e.message || "Couldn't delete")).finally(() => { S.ui.userDeleteBusy = false; render(true); });
    },
    useradd() {
      const d = S.ui.dr_useradd || {};
      const body = { username: String(S.ui.nuName || '').trim(), password: String(S.ui.nuPass || ''), immich_email: String(S.ui.nuMail || '').trim(), admin: !!d.admin, services: d.services || {} };
      if (!body.username || !body.password) { toast('Enter a user name and password'); return; }
      API.adminUserCreate(body).then(r => { ['nuName', 'nuPass', 'nuMail', 'dr_useradd'].forEach(k => delete S.ui[k]); refresh('users'); back(); toast(r && r.success === false ? 'Created, with warnings from some apps' : 'User created'); })
        .catch(e => toast(e.message || "Couldn't create the user"));
    },
  };
  function envWrite(values, key) {
    closeSheet();
    API.adminEnvSave(values).then(r => {
      const v = val('env') || {};
      D.env = { status: 'ok', v: Object.assign({}, v, { items: (r && r.items) || v.items, pending_restart: true }), t: Date.now() };
      S.ui.envRestart = 1; delete S.ui['envv_' + key]; delete S.ui['envrev_' + key];
      render(true); toast('Saved. Restart Atrium to apply');
    }).catch(e => toast(e.message || "Couldn't save"));
  }

  // Old-app hand-offs (toast buttons, notification links, deep links) open
  // the matching page here instead of the old design behind the phone layout.
  function routeToNative(route) {
    if (!route) return false;
    if (route.musicImport) { openSheet('musicdownload', { id: route.musicImport }); return true; }
    if (route.section !== undefined && route.section !== null) { navTo(SET_MAP[route.section] || 'settings'); return true; }
    const t = route.tab;
    if (!t) return false;
    if (t === 'queue' || t === 'torrents') navTo('dl', route.deviceLocal ? { segment: 'phone' } : undefined);
    else if (t === 'settings') navTo('settings');
    else if (t === 'offline' || t === 'files') navTo(t);
    else if (t === 'activity') switchTab('home');
    else if (t === 'torrent_cinema') switchTab('watch');
    else if (t === 'music_cinema' || t === 'music') switchTab('music');
    else if (t === 'books' || t === 'audiobooks') { S.ui.rs = t === 'audiobooks' ? 'audio' : 'books'; switchTab('read'); }
    else if (t === 'manga_cinema' || t === 'manga') { S.ui.rs = 'manga'; switchTab('read'); }
    else return false;
    return true;
  }

  /* ---------- sheets ---------- */
  SH.sort = () => ({
    title: 'Sort by', body: group(LIB_SORTS.map(([v, l]) => row({ t: l, right: ui('libsort', 'added') === v ? ic('check', 'tick') : '', act: 'ui:libsort:' + v }))),
  });
  SH.seasons = p => {
    const season = ui('season_' + p.id, '');
    const v = val('witem:' + p.id + ':' + season) || {};
    const ms = +ui('mseason_' + p.id, 0);
    const rows = seasonRows(v, val('wcat:' + p.id));
    return { title: 'Seasons', body: group(rows.map(r => row({ t: r.title, s: seasonNote(r), cls: r.state === 'missing' ? 'miss' : '', right: (r.id ? !ms && r.id === v.season_id : ms === r.number) ? ic('check', 'tick') : (r.id ? '' : ic('get')), act: r.id ? 'season' : 'mseason', p: r.id ? { id: p.id, s: r.id } : { id: p.id, n: r.number } }))) };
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
        t.type === 'series'
          ? row({ icon: 'phone', t: `Save on this ${phoneName()}`, s: 'Tap the download button on any episode, or press and hold it' })
          : row({ icon: 'phone', t: offVideoSaved(t.id) ? `Saved on this ${phoneName()}` : `Download to this ${phoneName()}`, act: 'vsave', p: { id: t.id } }),
        t.type === 'series' && app()?.canManageSeries
          ? row({ icon: 'search', t: 'Re-identify series', chev: 1, act: 'seriesidentify', p: { id: t.id, name: t.title, year: t.year || '' } }) : '',
        t.type === 'series' && app()?.canManageSeries
          ? row({ icon: 'trash', t: 'Delete series', danger: 1, sheet: 'seriesdelete', p: { id: t.id, name: t.title } }) : '',
      ]),
    };
  };
  SH.seriesidentify = p => {
    const form = S.ui.seriesForm;
    if (!form || form.id !== p.id) return { title: 'Re-identify series', body: '' };
    const input = (key, label, type) => `<label class="playlist-name-field"><span>${label}</span><input class="sinput rowin" type="${type}" data-k="${key}" data-enter="seriessearch" data-p="${esc(enc(p))}" value="${esc(ui(key, ''))}"></label>`;
    return {
      title: 'Re-identify series',
      body: `<div class="pad stack">${input('seriesName', 'Series name', 'text')}${input('seriesYear', 'Year (optional)', 'number')}${btn(form.busy ? 'Searching…' : 'Search', { act: 'seriessearch', p, full: 1, dis: form.busy })}</div>` +
        (form.error ? banner({ k: 'bad', ic: 'warn', t: form.error }) : '') +
        (form.matches?.length ? group(form.matches.map(match => row({ icon: 'film', t: match.name,
          s: [match.year, match.provider, match.overview].filter(Boolean).join(' · '), chev: 1,
          sheet: 'seriesconfirm', p: { ...p, choice: match.id, match: match.name, year: match.year || '' },
        })), { h: 'Matches' }) : form.matches && !form.error ? empty({ t: 'No matching series', ic: 'search' }) : ''),
    };
  };
  SH.seriesconfirm = p => ({ title: 'Use this match?',
    body: `<p class="altx">${esc(p.match)}${p.year ? ' (' + esc(p.year) + ')' : ''} will replace the current title, artwork, and metadata in Jellyfin.</p><div class="pad stack">${btn('Use this match', { act: 'seriesapply', p, full: 1, dis: !!S.ui.seriesBusy })}${btn('Back to matches', { sheet: 'seriesidentify', p, full: 1, k: softK(), dis: !!S.ui.seriesBusy })}</div>`,
  });
  SH.seriesdelete = p => ({ title: 'Delete this series?',
    body: `<p class="altx">Delete ${esc(p.name)} and all its episodes from the server for everyone? This can’t be undone.</p><div class="pad stack">${btn('Delete series', { act: 'seriesdelete', p, full: 1, cls: 'danger', dis: !!S.ui.seriesBusy })}${btn('Cancel', { act: 'close', full: 1, k: softK(), dis: !!S.ui.seriesBusy })}</div>`,
  });
  SH.bookmore = p => {
    const it = items(val('books'))[+p.i] || {};
    return { title: it.title || it.name || 'Book', body: group([
      row({ icon: 'book', t: 'Open', act: 'openbook', p }),
      row({ icon: 'get', t: `Save to this ${phoneName()}`, s: 'Read it with no connection', act: 'bookoffline', p }),
    ]) };
  };
  SH.abookmore = p => {
    const it = items(val('audio'))[+p.i] || {};
    const saved = !!view('.booksCinemaPage')?.isAudiobookOffline?.(it);
    return { title: audioTitle(it) || 'Audiobook', body: group([
      row({ icon: 'play', t: 'Open', go: 'abook', p }),
      row({ icon: saved ? 'ccheck' : 'get', t: saved ? `Remove from this ${phoneName()}` : `Save to this ${phoneName()}`, s: saved ? '' : 'Listen with no connection', act: 'abookoffline', p }),
    ]) };
  };
  SH.mangamore = p => {
    const it = items(val('manga'))[+p.i] || {};
    return { title: it.title || 'Manga', body: group([
      row({ icon: 'manga', t: 'Open', act: 'openmanga', p }),
      row({ icon: 'get', t: `Save chapters to this ${phoneName()}`, s: 'Pick how many, from where you are reading', act: 'mangasave', p }),
    ]) };
  };
  SH.epmore = p => {
    const e = findWatchItem(p.id) || {};
    const saved = offVideoSaved(p.id);
    return {
      title: e.title || 'Episode',
      body: group([
        row({ icon: 'play', t: 'Play', act: 'playv', p: { id: p.id } }),
        row({ icon: saved ? 'ccheck' : 'get', t: saved ? `Play the copy on this ${phoneName()}` : (offBusyIds['video:' + p.id] ? 'Downloading…' : 'Download'), s: saved ? '' : 'Watch it with no connection', act: 'vsave', p: { id: p.id } }),
        row({ icon: e.played ? 'circle' : 'check', t: e.played ? 'Mark as unwatched' : 'Mark as watched', act: 'played', p: { id: p.id, v: e.played ? 0 : 1 } }),
      ]),
    };
  };
  SH.trackmore = p => {
    const s = (LISTS[p.k] || [])[+p.i] || {};
    const shared = Boolean(s.sharedPlaylistId);
    const jam = store('jam');
    const inJam = !!jam?.session && !app()?.offlineMode;
    need('offline', loadOffline, 15000);
    return {
      title: s.title || 'Song',
      body: group([row({ img: naviCover(s), imgc: 'sq', t: songTitle(s.title) || 'Song', s: [s.artist, s.album].filter(Boolean).join(' · ') })]) + group([
        !shared ? row({ icon: 'search', t: 'Locate song', act: 'locatesong', p }) : '',
        row({ icon: 'play', t: inJam ? jam.canControl ? 'Play in Jam' : 'Suggest for Jam' : 'Play song', act: p.k?.startsWith('search') ? 'playsearch' : 'playlist', p }),
        !inJam ? row({ icon: 'next', t: 'Play next', act: 'enqueue', p: Object.assign({ pos: 'next' }, p) }) : '',
        !app()?.offlineMode && !s.offline ? row({ icon: 'radio', t: 'Start radio', s: 'New songs like this one', act: 'radiostart', p }) : '',
        row({ icon: 'queue', t: inJam && S.ui.jamSongFeedbackId === `${p.k}:${p.i}` && S.ui.jamBusy === 'add' ? 'Adding to Jam…' : inJam ? 'Add to Jam queue' : 'Add to queue',
          s: inJam ? (S.ui.jamSongFeedbackId === `${p.k}:${p.i}` && S.ui.jamSongFeedback ? S.ui.jamSongFeedback : `Shared with ${jam.session.hostName}'s Jam`) : '',
          act: inJam ? 'jamfromsong' : 'enqueue', p: inJam ? p : Object.assign({ pos: 'end' }, p) }),
        !inJam && !app()?.offlineMode ? row({ icon: 'sparkle', t: 'Start radio', s: store('previewPlayer')?.radioMode === 'new' ? 'Similar songs you don’t have yet' : 'Similar songs from your library and beyond', act: 'songradio', p }) : '',
        !inJam && !app()?.offlineMode ? row({ t: 'Radio includes my library', s: 'Turn off to hear only songs you don’t have', toggle: store('previewPlayer')?.radioMode !== 'new', act: 'radiomode', p: Object.assign({ m: store('previewPlayer')?.radioMode === 'new' ? 'mix' : 'new' }, p) }) : '',
        !shared && !s.offline ? row({ icon: 'heart', t: s.starred ? 'Remove from favourites' : 'Add to favourites', act: 'songfavorite', p }) : '',
        s.albumId && !shared ? row({ icon: 'grid', t: 'Go to album', go: 'album', p: { id: s.albumId, name: s.album || '' } }) : '',
        !shared ? row({ icon: 'edit', t: 'Add to a playlist', sheet: 'addpl', p }) : '',
        offSongSaved(s)
          ? row({ icon: 'check', t: `Saved on this ${phoneName()}`, s: 'Plays with no connection. Tap to remove it', act: 'songunsave', p })
          : row({ icon: 'get', t: offBusyIds[`music:${s.id}`] ? 'Downloading…' : 'Download', s: `Save to this ${phoneName()} to play offline`, act: 'songsave', p }),
        !shared && String(p.k).startsWith('pl:') ? row({ icon: 'trash', t: 'Remove from this playlist', danger: 1, act: 'plrm', p: { pl: String(p.k).slice(3), i: p.i } }) : '',
        s.id && !shared && !s.offline && !app()?.offlineMode ? row({ icon: 'trash', t: 'Delete from library', s: 'Remove the song and rescan Navidrome', danger: 1, act: 'songdeleteask', p }) : '',
      ]),
    };
  };
  SH.jamtrack = p => {
    const jam = store('jam'), entry = jam?.session?.queue.find(row => row.id === p.id);
    if (!entry) return { title: 'Song unavailable', body: '' };
    const current = jam.session.queue.findIndex(row => row.id === jam.session.currentId);
    const index = jam.session.queue.indexOf(entry);
    return { title: entry.title, body: group([
      row({ img: jam.artwork(entry), imgc: 'sq', t: entry.title, s: `${entry.artist} · ${entry.addedBy}` }),
    ]) + group([
      entry.autoplay ? row({ icon: 'queue', t: 'Add to queue', act: 'jamkeep', p }) : '',
      entry.status === 'ready' && jam.canControl ? row({ icon: 'play', t: 'Play in Jam', act: 'jamplayid', p }) : '',
      jam.canControl && index > current + 1 ? row({ icon: 'next', t: 'Play next', act: 'jamnextid', p }) : '',
      entry.status === 'pending' && jam.session.isHost && !entry.requestedAt ? row({ icon: 'get', t: 'Get song for Jam', act: 'jamacquireid', p }) : '',
      jam.canControl ? row({ icon: 'trash', t: 'Remove from queue', danger: 1, act: 'jamremoveid', p }) : '',
      !jam.canControl ? row({ icon: 'info', t: 'The host controls this queue' }) : '',
    ]) };
  };
  SH.jammenu = () => {
    const jam = store('jam'), session = jam?.session;
    if (!jam) return { title: 'Jam', body: '' };
    const native = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) && !/AtriumIOS|Homeport\//.test(navigator.userAgent) && !navigator.standalone && jam.appLink?.()
      ? `<div class="pad"><a class="btn b-fill full" href="${esc(jam.appLink())}">Open this Jam in Atrium app</a></div>` : '';
    const message = jam.error ? banner({ ic: 'warn', t: jam.error }) : '';
    const rooms = (jam.rooms || []).filter(room => room.id !== session?.id);
    const directory = group([
      jam.roomsLoading ? `<div class="jam-sheet-progress" role="status">${SPIN}<span>Finding Jams…</span></div>` : '',
      ...rooms.map(room => row({ icon: room.joinLocked ? 'lock' : 'people', t: `${room.hostName}’s Jam`,
        s: `${room.memberCount} ${room.memberCount === 1 ? 'person' : 'people'} · ${room.joinLocked && !room.joined ? 'Joining locked' : session ? 'Another active Jam' : 'Tap to join'}`,
        act: !session && (!room.joinLocked || room.joined) ? 'jamdiscoverjoin:' + room.id : '',
        right: !session && (!room.joinLocked || room.joined) ? ic('chev', 'rc') : '' })),
      !rooms.length && !jam.roomsLoading ? row({ icon: 'people', t: 'No other Jams right now', s: 'Start one and others can join here' }) : '',
    ], { h: 'Active Jams' });
    if (!session) return { title: 'Jam', cls: 'jam-compact-sheet', body: message + native + directory + group([
      row({ icon: 'people', t: 'Start a Jam', s: 'Share the music you are playing', act: 'jamstart' }),
    ]) + group([`<div class="pad jam-sheet-entry"><label class="jam-field"><span>Join with an invite</span><input class="sinput" data-k="jamInvite" value="${esc(ui('jamInvite', ''))}" placeholder="Paste invite link" data-enter="jamjoin"></label>${btn('Join Jam', { act: 'jamjoin', full: 1, dis: !!ui('jamBusy', '') })}</div>`]) };
    const invite = session.isHost ? group([
      jam.appQr || jam.qr ? `<div class="jam-sheet-qr"><img src="${esc(jam.appQr || jam.qr)}" alt="Scan to join this Jam"><span>Scan to join</span>${jam.appQr && jam.qr ? `<details><summary>Web / Home Screen QR</summary><img src="${esc(jam.qr)}" alt="Scan to join on the web"></details>` : ''}</div>` : '',
      jam.link ? row({ icon: 'link', t: 'Share invite link', act: 'jamshare' }) : '',
      row({ icon: 'server', t: jam.link ? 'Invite address' : 'Set invite address', s: jam.inviteBase || 'Use an address your friends can reach', sheet: 'jamaddress', chev: 1 }),
    ], { h: 'Invite friends' }) : '';
    return { title: 'Jam', cls: 'jam-compact-sheet', body: message + native + SH.jamoutput().body +
      (session.isHost ? group([row({ icon: session.joinLocked ? 'lock' : 'unlock', t: 'Lock joining',
        s: session.joinLocked ? 'Only people already here can reconnect' : 'Atrium users can find and join this Jam',
        act: 'jamlock', cls: 'jam-admissions', busy: jam.optionBusy === 'admissions' || ui('jamBusy', '') === 'admissions', toggle: !!session.joinLocked })]) : '') +
      group(session.members.map(person => row({ icon: person.isHost ? 'person' : 'people', t: person.name, s: person.isHost ? 'Host' : 'In this Jam',
        right: session.isHost && !person.isHost ? `<button class="ib jam-remove-person"${act('jamremove:' + person.id)} aria-label="Remove ${esc(person.name)} from Jam"${jam.optionBusy ? ' disabled' : ''}>${ic(jam.optionBusy === person.id ? 'clock' : 'personminus')}</button>` : '' })), { h: 'People' }) +
      (rooms.length ? directory : '') +
      (invite ? `<details class="jam-share-details"><summary>${ic('link')}<span>Invite link or QR</span>${ic('chevd')}</summary>${invite}</details>` : '') +
      group([row({ icon: 'x', t: session.isHost ? 'End Jam' : 'Leave Jam', danger: 1, act: 'jamleave' })]) };
  };
  SH.jamaddress = () => ({ title: 'Invite address', body: `<div class="pad jam-sheet-entry"><label class="jam-field"><span>Atrium server address</span><input class="sinput" data-k="jamAddress" value="${esc(ui('jamAddress', store('jam')?.inviteBaseInput || ''))}" placeholder="https://your-mac.your-tailnet.ts.net" data-enter="jamaddress"></label>${btn('Use this address', { act: 'jamaddress', full: 1 })}</div>` });
  SH.jamoutput = () => {
    const jam = store('jam'), session = jam?.session;
    if (!session) return { title: 'Sound output', body: '' };
    const self = jam._deviceId?.();
    const local = session.devices?.find(device => device.id === self || device.connectionIds?.includes(self));
    const selected = session.multiDevice ? 'all' : session.outputDeviceId === self || session.outputDeviceId === local?.id ? 'self' : session.outputDeviceId;
    const options = [['self', 'This device'], ...(session.devices || []).filter(device => device.id !== self && !device.connectionIds?.includes(self))
      .map(device => [device.id, `${device.name}’s ${device.label}`]), ['all', 'All connected devices']];
    const label = options.find(([value]) => value === selected)?.[1] || 'Choose a device';
    const open = !!S.ui.jamOutputOpen;
    const list = open ? `<div class="jam-output-options" aria-label="Output devices">${options.map(([value, name]) =>
      `<button type="button" class="jam-output-option"${act('jamoutput:' + value)} aria-pressed="${value === selected}">${ic(value === 'all' ? 'people' : value === 'self' ? 'phone' : 'airplay')}<span>${esc(name)}</span>${value === selected ? ic('check', 'jam-output-check') : ''}</button>`).join('')}</div>` : '';
    return { title: 'Sound output', body: group([
      `<button type="button" class="jam-output-trigger"${act('jamoutputtoggle')} aria-label="Sound output: ${esc(label)}" aria-expanded="${open}"${ui('jamBusy', '') ? ' disabled' : ''}>${ic('airplay')}<span><strong>Sound output</strong><small>${esc(label)}</small></span>${ic('chevd', open ? 'jam-output-chevron is-open' : 'jam-output-chevron')}</button>` + list,
      jam.outputFeedback ? `<p class="pad jam-output-feedback" role="status">${esc(jam.outputFeedback)}</p>` : '',
      jam.needsTap && jam.playingHere ? row({ icon: 'play', t: 'Enable sound on this device', act: 'jamaudio' }) : '',
    ], { cls: 'jam-output-group' }) };
  };
  SH.upnextsong = p => {
    const pp = store('previewPlayer'), song = pp?.queue?.find(row => row.key === p.k);
    if (!song) return { title: 'Song unavailable', body: '' };
    return { title: song.title || 'Song', body: group([
      row({ img: npArt(song), imgc: 'sq', t: song.title || 'Song', s: song.artist || song.sub || '' }),
    ]) + group([
      row({ icon: 'play', t: 'Play now', act: 'upnextplay', p }),
      song.autoplay ? row({ icon: 'queue', t: 'Add to queue', s: 'Keep this song even if Autoplay is turned off', act: 'upnextadd', p }) : row({ icon: 'next', t: 'Play next', act: 'upnextnext', p }),
      row({ icon: 'x', t: song.autoplay ? 'Hide suggestion' : 'Remove from queue', act: 'upnextremove', p }),
    ]) };
  };
  let songDeleteTarget = null;
  let songDeleteBusy = false;
  SH.songdelete = () => ({
    title: 'Delete this song?', size: 'alert',
    body: `<p class="altx">${esc(songDeleteTarget?.title || 'This song')} will be removed from Navidrome and this device’s saved songs. The library will rescan. Other devices update when they reconnect. In a shared library, this removes it for everyone.</p><div class="pad stack">${btn(songDeleteBusy ? 'Deleting…' : 'Delete from library', { full: 1, act: 'songdelete', cls: 'danger', dis: songDeleteBusy, busy: songDeleteBusy })}${btn('Keep song', { full: 1, k: softK(), act: 'close', dis: songDeleteBusy })}</div>`,
  });
  window.addEventListener?.('pimedia:music-removed', () => {
    for (const key of Object.keys(LISTS)) {
      if (!key.startsWith('off')) LISTS[key] = API.musicLibraryVisible(LISTS[key]);
    }
    refresh('naviAlbums', 'naviPlaylists');
    if (S.on) render(true);
  });
  window.addEventListener?.('pimedia:music-taste-changed', () => { refresh('disc'); });
  window.addEventListener?.('pimedia:music-changed', () => {
    const keys = ['disc', 'naviSongs', 'naviAlbums', 'naviPlaylists', ...Object.keys(D).filter(k => k.startsWith('album:') || k.startsWith('pl:'))];
    refresh(...keys);
    // Force the server song cache to refresh, even on an already-open page.
    if (D.naviSongs) need('naviSongs', () => API.naviSongs(1000, true), 0);
    if (S.on) render(true);
  });
  SH.signout = () => ({
    title: 'Sign out?', size: 'alert',
    body: `<p class="altx">You'll need your Jellyfin password to sign back in. Things saved on this ${phoneName()} stay here.</p><div class="pad stack">${btn('Sign out', { full: 1, act: 'signout', cls: 'danger' })}${btn('Cancel', { full: 1, k: softK(), act: 'close' })}</div>`,
  });

  /* =====================================================================
     EVENTS
     ===================================================================== */
  let jamConfirmationTimer;
  let jamMembership = null;
  function beginJamMembership() {
    const page = shadow?.querySelector('.app:not(.txo)');
    if (!page) return;
    const player = musicPlayer();
    if (!player?.active) return;
    jamMembership = { page: cur(), node: page, player: { ...player, time: Number(player.time || 0) }, at: Date.now() };
    page.classList.add('jam-membership-pending');
    const icon = page.querySelector('.np-jam-icon');
    icon?.setAttribute('aria-busy', 'true');
  }
  function endJamMembership() {
    const pending = jamMembership;
    jamMembership = null;
    pending?.node.classList.remove('jam-membership-pending');
    pending?.node.querySelector('.np-jam-icon')?.setAttribute('aria-busy', 'false');
    return pending;
  }
  function renderJamMembership(ph) {
    if (!jamMembership || jamMembership.page !== cur() || !jamMembership.node.isConnected) return false;
    // Sheets can show their own local progress without rebuilding the player
    // behind them or moving the artwork during setup/teardown.
    const wrapper = jamMembership.node.querySelector(':scope > .shw:not(.out)');
    if (S.sheet && wrapper) {
      const tpl = document.createElement('template');
      tpl.innerHTML = sheetHTML(S.sheet.n, S.sheet.p);
      morph(wrapper, tpl.content.firstElementChild);
      shownSheet = S.sheet;
    } else if (!S.sheet && wrapper) sheetOut(ph, wrapper);
    return true;
  }
  function leavePhoneJam() {
    return jamAction('leave', 'Leaving Jam…', jam => jam.leave(), 'Jam off');
  }
  async function jamAction(key, progress, task, success) {
    const jam = store('jam');
    if (!jam || S.ui.jamBusy) return;
    const membership = ['start', 'join', 'discover', 'leave'].includes(key);
    if (membership) beginJamMembership();
    S.ui.jamBusy = key;
    S.ui.jamStatus = progress;
    jam.error = '';
    render(true);
    try {
      await task(jam);
      S.ui.jamStatus = jam.error || (typeof success === 'function' ? success(jam) : success);
    } catch (error) {
      jam.error = S.ui.jamStatus = error?.message || 'Could not update Jam';
    } finally {
      S.ui.jamBusy = '';
      const pending = membership ? endJamMembership() : null;
      if (key === 'leave' && !jam.session && !jam.error && (!pending || pending.page === cur())) {
        closeSheet();
        if (cur().r === 'nowplaying' && stack().length > 1) { back(); return; }
      }
      render(true);
    }
  }
  function handleAct(a, p, el) {
    if (a === 'watch-together') { window.Alpine?.store('watchTogether')?.show(); return; }
    const [k, ...rest] = a.split(':');
    const v = rest.join(':');
    const a$ = app();
    if (SET_ACTS[k]) { SET_ACTS[k](p, v, el); return; }
    switch (k) {
      case 'noop': break;
      case 'youtube-quality': {
        const quality = PiMediaYouTubeDownloadQuality;
        const height = Number(p.height);
        if (quality.options.includes(height)) quality.set(height);
        back();
        break;
      }
      case 'dock-shortcut': {
        if (!a$ || !['watch', 'music', 'books', 'manga'].includes(p.key)) break;
        const choices = a$.mobileDockChoices || {};
        a$.setPhoneDockChoices({ ...choices, [p.key]: choices[p.key] === false });
        render(true);
        break;
      }
      case 'phone-notification-open': {
        const note = a$?.notifications?.find(item => String(item.id) === String(p.id));
        if (note) a$.openRoute(note.route);
        break;
      }
      case 'phone-notification-permission': a$?.requestPhoneNotificationPermission().then(() => render(true)); break;
      case 'phone-notification-clear':
        LS.set(phoneNoticeKey(), Math.max(Date.now(), ...items(val('notes')).map(note => notificationTime({ time: note.ts || note.created_at }))));
        a$?.clearNotifications();
        window.webkit?.messageHandlers?.atriumNotifications?.postMessage('clear');
        render(true);
        break;
      case 'toastclose':
      case 'toastgo': { const t = S.toast; S.toast = null; clearTimeout(toastTimer); render(true); if (k === 'toastgo') t?.run?.(); break; }
      case 'back': if (cur().r === 'youtube' && scroller()?.querySelector('pm-youtube')?.backWithinYouTube()) break; if (!back()) switchTab('home'); break;
      case 'close': back(); break;
      case 'retry': retryAll(); break;
      case 'clr': {
        S.ui[v] = '';
        S.ui[v + 'Run'] = '';
        const page = cur();
        if (page.r === 'bookfind' && v === 'bq') page.p = { ...page.p, q: '' };
        render(true);
        break;
      }
      case 'findq': S.ui.fqRun = S.ui.fq || ''; render(true); break;
      case 'relq': { const q = (S.ui.fqRun || '').trim(); if (q) findReleases(q, cur().p.cat === 'ebooks' ? 'ebooks' : 'all'); render(true); break; }
      case 'getrel': getRelease(); break;
      case 'podcastsearch': S.ui.podcastQueryRun = S.ui.podcastQuery || ''; S.ui.podcastRefreshError = ''; render(true); break;
      case 'podcastrefresh': refreshPodcastPage(); break;
      case 'podcastmore': {
        const key = 'podcast:' + p.id + ':' + p.offset;
        if (D[key]?.status === 'error') delete D[key];
        cur().p.offset = +p.offset;
        render(true);
        break;
      }
      case 'podcastlibrary': updatePodcastLibrary(p.collection, p.id, p.episode); break;
      case 'podcastdownload': {
        const { show, episode } = S.sheet?.item || {};
        if (!show || !episode) break;
        closeSheet();
        changePodcastDownload(show, episode, p.remove === '1');
        break;
      }
      case 'podcastdetail': {
        const entry = LISTS[p.k]?.[+p.i];
        if (entry) navTo('podcastdetail', {entry:{show:entry.show,episode:entry.episode},listKey:p.k,nextOffset:p.nextOffset});
        break;
      }
      case 'podcastdetailplay': {
        const {entry,listKey,nextOffset} = cur().p;
        if (entry) playPodcastEpisode(entry.show, entry.episode, LISTS[listKey] || [entry], nextOffset ? Number(nextOffset) : null);
        render(true); break;
      }
      case 'podcastdetaildownload': {
        const {entry} = cur().p;
        if (entry) changePodcastDownload(entry.show, entry.episode, p.remove === '1');
        break;
      }
      case 'podcastdetailretry': {
        const {entry} = cur().p;
        if (entry) { delete D['podcast-detail:' + entry.show.id + ':' + entry.episode.id]; render(true); }
        break;
      }
      case 'podcastplay': {
        const {show, episode} = LISTS[p.k]?.[+p.i] || {};
        if (episode && show) playPodcastEpisode(show, episode, LISTS[p.k], p.nextOffset ? Number(p.nextOffset) : null);
        break;
      }
      case 'musicq': S.ui.mqRun = S.ui.mq || ''; render(true); break;
      case 'mreq': {
        const sheet = S.sheet;
        const r = sheet?.n === 'getmusic' ? sheet.item : sheet?.n === 'musicchoices' && sheet.item ? (() => {
          const result = musicSources(sheet.item);
          return !result.pending && result.sources[0];
        })() : null;
        if (!r || sheet.busy) break;
        const key = musicRequestKey(r);
        if (musicRequestState(r)) break;
        S.ui[key] = 'busy';
        sheet.busy = true;
        sheet.error = '';
        render(true);
        const song = r.catalogSong;
        const extra = { artist: song?.artist || r.artist || '', track: song?.track || song?.title || r.track || '', album: song?.album || '' };
        if (song) extra.recommendation = { ...extra, id: song.id || '', source: song.source || 'itunes_catalog', requestType: 'track', duration: song.duration || 0 };
        if (r.provider === 'soulseek_slskd') Object.assign(extra, { sourceRef: r.sourceRef, filename: r.filename || r.title || '' });
        API.musicRequest(r.url || r.webpage_url || '', r.title || r.clean_title || '', r.provider || 'youtube', extra)
          .then(result => {
            if (!result?.request_id) throw new Error("Atrium didn’t confirm the song request.");
            S.ui[key] = { state: 'requested', until: Date.now() + 45000 };
            if (S.sheet === sheet) closeSheet();
            refresh('musicQueue');
            toast('Requested. Follow it in Downloads');
          }).catch(e => {
            delete S.ui[key];
            const state = e.data?.detail?.request_state;
            if (state === 'in_library' || state === 'requested') {
              S.ui[key] = { state, until: Date.now() + 45000 };
              if (S.sheet === sheet) closeSheet();
              toast(e.message);
              return;
            }
            sheet.error = e.message || "Couldn't request that";
            if (S.sheet !== sheet) toast(sheet.error);
          }).finally(() => { sheet.busy = false; render(true); });
        break;
      }
      case 'musicchoices-preview': {
        const song = S.sheet?.n === 'musicchoices' && S.sheet.item;
        if (!song) break;
        const { sources, key } = musicSources(song);
        const i = sources.findIndex(row => row.provider === 'youtube' && row.url);
        if (i >= 0) { closeSheet(); handleAct('mprev', { k: key, i }); render(true); }
        break;
      }
      case 'mprev': {
        const r = (LISTS[p.k] || [])[+p.i];
        if (r?.provider === 'youtube') store('previewPlayer')?.play(musicPreviewItem(r), []);
        break;
      }
      case 'csvcheck': {
        if (D[p.key]) D[p.key].status = 'retry';
        need(p.key, () => API.naviSearch(p.q, true), 15000);
        render(true);
        break;
      }
      case 'csvresolve': {
        const track = LISTS[p.k]?.[+p.i];
        if (!track || S.ui.csvResolving) break;
        S.ui.csvResolving = true;
        API.musicCsvResolve(p.id, p.index, track.id).then(() => {
          refresh('csv-review:' + p.id, 'musicQueue', 'naviPlaylists');
          back();
          toast('Track matched');
        }).catch(error => toast(error.message || 'Could not add the track'))
          .finally(() => { S.ui.csvResolving = false; render(true); });
        break;
      }
      case 'mcancel': if (S.sheet?.n === 'musiccancel') openSheet('musicdownload', { id: p.id }); API.musicCancel(p.id).then(() => { refresh('musicQueue'); render(true); toast('Cancelled'); }).catch(e => toast(e.message || "Couldn't cancel")); break;
      case 'mremove': API.musicCancel(p.id).then(() => { refresh('musicQueue'); render(true); toast('Removed'); }).catch(e => toast(e.message || "Couldn't remove it")); break;
      case 'mretry': API.musicRetry(p.id).then(() => { refresh('musicQueue'); render(true); toast('Trying again'); }).catch(e => toast(e.message || "Couldn't retry")); break;
      case 'mpause': (p.op === 'resume' ? API.musicResume(p.id) : API.musicPause(p.id))
        .then(() => { refresh('musicQueue'); render(true); toast(p.op === 'resume' ? 'Resumed' : 'Paused'); })
        .catch(e => toast(e.message || (p.op === 'resume' ? "Couldn't resume it" : "Couldn't pause it"))); break;
      case 'bookq': {
        S.ui.bqRun = S.ui.bq || '';
        const page = cur();
        if (page.r === 'bookfind') page.p = { ...page.p, q: S.ui.bqRun };
        render(true);
        break;
      }
      case 'bookget': {
        const sheet = S.sheet;
        const b = sheet?.n === 'getbook' && sheet.item;
        if (!b || sheet.busy) break;
        // Not a direct file (no download link): look for it as a torrent in
        // the new Find page rather than opening the classic Books page.
        if (!bookDirect(b)) { S.ui.fq = S.ui.fqRun = b.title || ''; closeSheet(); navTo('find', { cat: 'ebooks' }); break; }
        const downloadKey = bookDownloadKey(b);
        if (S.ui[downloadKey]) break;
        S.ui[downloadKey] = 'busy';
        sheet.busy = true;
        sheet.error = '';
        render(true);
        API.booksDownload({
          source: b._src || b.source, title: b.title, extension: b.extension, download_url: b.download_url,
          author: b.author || '', isbn: b.isbn || '', cover_url: b.cover_url || b.coverUrl || '',
        }).then(res => {
          if (!res || res.success === false) throw new Error((res && (res.error || res.detail)) || "Couldn't get that book");
          S.ui[downloadKey] = 'done';
          if (S.sheet === sheet) closeSheet();
          refresh('books');
          toast(`Saved to your library: ${b.title || 'book'}`);
        }).catch(e => {
          delete S.ui[downloadKey];
          const msg = e && e.message ? e.message : "Couldn't get that book";
          sheet.error = e?.status === 502 ? `${bookSourceName(b) || 'The source'} couldn’t provide that file. Try another edition or search ebook releases.` : msg;
          if (S.sheet !== sheet) toast(sheet.error);
        }).finally(() => { sheet.busy = false; render(true); });
        break;
      }
      case 'readbook': {
        const it = items(val('books'))[+p.i];
        if (it) bookReader(it);
        break;
      }
      case 'openbookclassic': navTo('book', { i: p.i }); break;
      case 'kindle': {
        const it = items(val('books'))[+p.i];
        if (!it) break;
        if ((val('kindle') || {}).configured === false) { toast('Send to Kindle isn’t set up on this server yet. The admin needs to add the email (SMTP) settings.'); break; }
        const key = kindleSendKey(it, p.e);
        if (S.ui[key] === 'sending') break;
        S.ui[key] = 'sending';
        const user = app()?.user;
        render(true);
        API.bookSendToKindle(it.rel ? { library_rel: it.rel } : { path: it.path }, it.title, p.e ? { kindle_email: p.e } : {})
          .then(r => {
            if ((r.kindle_emails || []).length && user?.username) {
              it.book_activity = { ...it.book_activity, kindle_users: [...(it.book_activity?.kindle_users || []), { username: user.username }] };
              API.invalidateCache?.('/api/v1/books/recently-added');
            }
            toast(r.failed?.length ? `Sent to ${(r.kindle_emails || []).length}, ${r.failed.length} failed: ${r.failed[0].error}` : 'Sent. It shows up on your Kindle in a few minutes', { sound: 'sent' });
          })
          .catch(e => toast(e.status === 503 ? 'Send to Kindle isn’t set up on this server yet. The admin needs to add the email (SMTP) settings.' : (e.message || "Couldn't send to Kindle")))
          .finally(() => { delete S.ui[key]; render(true); });
        break;
      }
      case 'kobo': {
        const it = items(val('books'))[+p.i];
        if (!it) break;
        toast('Sending to Kobo…');
        API.bookSendToKobo(it.path || it.rel, it.title, p.d ? { device_id: p.d } : {})
          .then(() => toast('Sent. Open the Kobo browser page to receive it', { sound: 'sent' }))
          .catch(e => toast(e.message || "Couldn't send to Kobo"));
        break;
      }
      case 'mgsearch': S.ui.mgqRun = String(S.ui.mgq || '').trim(); render(true); break;
      case 'mrefresh': {
        const k2 = 'mch:' + p.src + ':' + p.sid;
        D[k2] = { status: 'loading', t: Date.now() };
        render(true);
        API.mangaChapters(p.src, p.sid, true, 2000).then(v2 => { D[k2] = { status: 'ok', v: v2, t: Date.now() }; render(true); toast('Chapters up to date'); })
          .catch(e => { D[k2] = { status: 'error', err: e, t: Date.now() }; render(true); });
        break;
      }
      case 'msrcpick': {
        const key = mSrcKey(p);
        try { if (p.ps) localStorage.setItem(key, JSON.stringify({ source: p.ps, source_id: p.psid, label: p.pl || '' })); else localStorage.removeItem(key); } catch { /* private mode */ }
        closeSheet();
        render(true);
        toast(p.ps ? `Reading from ${p.pl || srcName(p.ps)}` : 'Using the best available source');
        break;
      }
      case 'mread': {
        const chs = (val('mch:' + p.src + ':' + p.sid) || {}).chapters || [];
        const ch = chs.find(c => String(c.id || c.source_id) === String(p.c));
        if (ch) mangaReader(mSeries(p), ch, p.pg != null ? +p.pg : null);
        break;
      }
      case 'mfollow':
        API.mangaFollow({ source: p.src, source_id: p.sid, title: p.t, cover_url: p.img || '', latest_chapter: '' })
          .then(() => { refresh('manga'); render(true); toast(`Following ${p.t}`); }).catch(e => toast(e.message || "Couldn't follow it"));
        break;
      case 'munfollow':
        API.mangaUnfollow(p.lid).then(() => { refresh('manga'); render(true); toast('Unfollowed'); }).catch(e => toast(e.message || "Couldn't unfollow"));
        break;
      case 'msave': {
        closeSheet();
        const vw = view('.offlinePage');
        const chs = ((val('mch:' + p.src + ':' + p.sid) || {}).chapters || []).slice().sort((a, b) => (chNum(a) ?? 0) - (chNum(b) ?? 0));
        if (!vw || !window.PiMediaOffline || !chs.length) { toast("Can't save offline here"); break; }
        const from = chapterFor(chs, mLib(p));
        const start = Math.max(0, chs.indexOf(from));
        const pick = p.n === 'all' ? chs : chs.slice(start, start + (+p.n || 5));
        if (pick.length) saveMangaOffline(mSeries(p), pick);
        break;
      }
      case 'asearch': S.ui.aqRun = String(S.ui.aq || '').trim(); render(true); break;
      case 'abfilter': S.ui.abqRun = String(S.ui.abq || '').trim(); render(true); break;
      case 'aget': {
        getAudiobook((LISTS.abb || [])[+p.i]);
        break;
      }
      case 'abookoffline': {
        closeSheet();
        const it = items(val('audio'))[+p.i];
        const vw = view('.booksCinemaPage');
        if (!it || !vw || !vw.toggleAudiobookOffline) { toast("Can't save offline here"); break; }
        toast(vw.isAudiobookOffline?.(it) ? 'Removing from this phone…' : 'Saving to this phone…');
        Promise.resolve(vw.toggleAudiobookOffline(it)).then(() => { refresh('offline'); render(true); }).catch(e => toast(e.message, { ic: 'warn', long: 1 }));
        break;
      }
      case 'bookoffline': {
        closeSheet();
        const it = items(val('books'))[+p.i];
        const vw = view('.booksCinemaPage');
        if (!it || !vw || !vw.saveBookOffline) { toast("Can't save offline here"); break; }
        toast('Saving to this phone…');
        Promise.resolve(vw.saveBookOffline(it)).then(r => { refresh('offline'); toast(r === null ? 'Already saved or saving' : 'Saved to this phone'); }).catch(e => toast(e.message || "Couldn't save it"));
        break;
      }
      case 'clearFailedOfflineDownloads':
        store('offlineDownloads')?.dismissFailed(deviceDownloadJobs().filter(isFailedDownload).map(item => item.id));
        break;
      case 'offlineDownloadControl':
        closeSheet();
        if (p.action === 'dismiss') store('offlineDownloads')?.dismissFailed([p.id]);
        else if (p.action === 'retry') {
          const job = deviceDownloadJobs().find(item => item.id === p.id);
          if (job) retryOfflineDownload(job).catch(error => toast(error.message, { ic: 'warn', long: 1 }));
        } else window.PiMediaYouTubeOffline?.act(p.id, p.action, p.title);
        break;
      case 'offopen': offlineOpen(p); break;
      case 'songsaveall': {
        const tracks = LISTS[p.k] || [];
        window.PiMediaOffline?.saveMusicBatch(p.title, async () => p.k === 'all' ? (await API.naviSongs(5000)).items || [] : tracks, {
          playlist: p.k.startsWith('pl:') ? p.k.slice(3) : '', album: p.k.startsWith('album:') ? p.k.slice(6) : '',
        });
        break;
      }
      case 'songdeleteask': {
        songDeleteTarget = (LISTS[p.k] || [])[+p.i];
        if (songDeleteTarget?.id) openSheet('songdelete', {});
        break;
      }
      case 'songdelete': {
        if (!songDeleteTarget || songDeleteBusy) break;
        const song = { ...songDeleteTarget, source: 'navidrome' };
        songDeleteBusy = true;
        render(true);
        API.musicLibraryRemove(song).then(result => {
          closeSheet();
          toast('Song deleted', { detail: result.scan_started ? 'Navidrome rescan started' : 'Navidrome could not rescan. Retry a library rescan when it reconnects.', ic: result.scan_started ? 'check' : 'warn', long: true });
        }).catch(error => toast(error.message || 'Could not delete this song', { ic: 'warn', long: true }))
          .finally(() => { songDeleteBusy = false; render(true); });
        break;
      }
      case 'songsave': { closeSheet(); saveSongOffline((LISTS[p.k] || [])[+p.i]); break; }
      case 'locatesong': {
        const track = LISTS[p.k]?.[+p.i];
        if (track?.id && !track.sharedPlaylistId) {
          navTo('musiclib', { kind: 'songs', located: track }, 'music');
        }
        break;
      }
      case 'songunsave': {
        closeSheet();
        const s = (LISTS[p.k] || [])[+p.i];
        if (s && window.PiMediaOffline) Promise.resolve(window.PiMediaOffline.removeMusic(s.id)).then(() => { refresh('offline'); need('offline', loadOffline, 15000); toast(s.title || 'Song', { detail: `Removed from this ${phoneName()}`, art: naviCover(s) }); }).catch(e => toast(e.message || "Couldn't remove it", { ic: 'warn', long: true }));
        break;
      }
      case 'vsave': {
        closeSheet();
        if (offVideoSaved(p.id)) { offOpenVideo(p.id); break; }
        const it = findWatchItem(p.id);
        if (it) saveVideoOffline(it); else toast("Couldn't find that video");
        break;
      }
      case 'offmread': {
        const g = (LISTS.off || [])[+p.i];
        const rec = g && g.recs[+p.n];
        closeSheet();
        if (rec) {
          offBusy(p.i);
          readerMode('manga_cinema', async v => {
            if (!rec.pages?.length) throw new Error('This chapter has no saved pages. Save it again while online.');
            await v.openOfflineRecord(rec);
            return v.section === 'reader' && v.readerPages.length > 0;
          }, v => v.section === 'reader' && !!v.readerOpen, v => v.closeReader(), v => !!v.readerOpen);
          offReaderSettled().then(() => offBusy(null));
        }
        break;
      }
      case 'offdel': {
        closeSheet();
        const r = (LISTS.off || [])[+p.i];
        const O = window.PiMediaOffline;
        if (!r || !O) break;
        const it = r.item;
        const run = r.k === 'music' ? O.removeMusic(it) : r.k === 'audio' ? O.removeAudiobook(it.id) : r.k === 'book' ? O.removeBook(it.id || it.path)
          : r.k === 'podcast' ? O.removePodcast(it.show, it.episode)
          : r.k === 'manga' ? Promise.all(r.recs.map(x => O.removeMangaChapter(x.chapter?.source || x.source, x.chapter?.source_id || x.chapter_id))) : O.removeFile(it.id || it.root, it.rel || it.path || '');
        Promise.resolve(run).then(() => { refresh('offline'); a$?._refreshOfflineCounts?.(); toast(r.t || 'Download', { detail: `Removed from this ${phoneName()}` }); }).catch(e => toast(e.message || "Couldn't remove it", { ic: 'warn', long: true }));
        break;
      }
      case 'fdl': {
        const f = (LISTS['f:' + p.k] || [])[+p.i];
        closeSheet();
        if (f) API.filesDownloadDirect(f.rel, p.root).catch(e => toast(e.message || "Couldn't download it"));
        break;
      }
      case 'fren': {
        const f = (LISTS['f:' + p.k] || [])[+p.i];
        const name = String(S.ui.fname || '').trim();
        if (!f || !name) break;
        API.filesRename(f.rel, name, p.root).then(() => { S.ui.fname = undefined; closeSheet(); refresh(p.k); render(true); toast('Renamed'); }).catch(e => toast(e.message || "Couldn't rename it"));
        break;
      }
      case 'fdel': {
        const f = (LISTS['f:' + p.k] || [])[+p.i];
        closeSheet();
        if (f) API.filesDelete(f.rel, p.root).then(() => { refresh(p.k); render(true); toast('Deleted'); }).catch(e => toast(e.message || "Couldn't delete it"));
        break;
      }
      case 'fmkdir': {
        const name = String(S.ui.fdir || '').trim();
        if (!name) { toast('Type a folder name'); break; }
        API.filesMkdir(p.path || '', name, p.root).then(() => { S.ui.fdir = ''; closeSheet(); refresh(curFolderKey(p)); render(true); toast('Folder created'); }).catch(e => toast(e.message || "Couldn't create it"));
        break;
      }
      case 'reqact': API.activityRequestAction(p.id, p.a).then(() => { refresh('reqs'); render(true); toast(p.a === 'approve' ? 'Approved' : 'Declined'); }).catch(e => toast(e.message || "Couldn't update it")); break;
      case 'radiostart': {
        closeSheet();
        const song = p.k != null ? (LISTS[p.k] || [])[+p.i] || {} : p;
        const seed = { id: song.offline ? '' : (p.k != null ? String(song.id || '') : ''), title: songTitle(song.title) || song.title || '', artist: song.artist || '', album: API.musicAlbumName?.(song.album) || song.album || '' };
        if (!seed.artist && !seed.id) { toast('This song has no artist to start a radio from'); break; }
        S.ui.radioPolls = 0;
        navTo('radio', seed);
        break;
      }
      case 'radiomode': {
        try { localStorage.setItem('hl_music_radio_library', p.v === 'mix' ? '1' : '0'); } catch {}
        S.ui.radioPolls = 0;
        render(true);
        break;
      }
      case 'radiorefresh': {
        S.ui.radioFresh = true; S.ui.radioPolls = 0;
        delete D[radioKey(p)];
        render(true);
        break;
      }
      case 'recplay': {
        const list = LISTS[p.k] || [];
        const newOnly = p.k === 'radio' && !radioLib();
        const pp = store('previewPlayer');
        let index = +p.i;
        if (index < 0) index = Math.max(0, list.findIndex(it => recTarget(it)));
        const item = list[index];
        if (!item || !pp) break;
        const start = async () => {
          let target = recTarget(item, newOnly);
          if (!target && item.id && item.radioKind !== 'library') {
            toast('Finding a preview…');
            try { item.preview = (await API.musicRecommendationPreviewSearch(item.id)).preview; } catch {}
            target = recTarget(item, newOnly);
          }
          if (!target) { toast('No playable preview for this song yet'); return; }
          if (pp.openKey === target.key) { pp.toggle?.(); render(true); return; }
          const rest = list.slice(index + 1).map(it => recTarget(it, newOnly)).filter(Boolean);
          pp.play(target, [target, ...rest]);
          render(true);
        };
        start();
        break;
      }
      case 'disrefresh': {
        const owner = API.cacheIdentity?.();
        const request = D.disc = { status: 'loading', t: Date.now() };
        render(true);
        API.musicRecommendationsRefresh({ timeoutMs: 45000 }).then(v2 => {
          if (owner !== API.cacheIdentity?.() || D.disc !== request) return;
          D.disc = { status: 'ok', v: v2, t: Date.now() }; render(true);
        }).catch(e => {
          if (owner !== API.cacheIdentity?.() || D.disc !== request) return;
          D.disc = { status: 'error', err: e, t: Date.now() }; render(true);
        });
        break;
      }
      case 'plcreate': {
        const name = String(S.ui.plname || '').trim();
        if (!name) { toast('Give it a name'); break; }
        if (S.ui.plcreateBusy) break;
        const song = (LISTS[p.k] || [])[+p.i];
        S.ui.plcreateBusy = true;
        API.naviPlaylistCreate(name).then(async result => {
          S.ui.plname = ''; closeSheet(); refresh('naviPlaylists');
          if (song?.id && result.item?.id) {
            try { await API.naviPlaylistUpdate(result.item.id, { add_track_ids: [String(song.id)] }); toast(`Added to ${name}`); }
            catch (e) { toast(`Playlist created, but the song could not be added: ${e.message || 'try again'}`); }
          } else toast('Playlist created');
          render(true);
        }).catch(e => toast(e.message || "Couldn't create it")).finally(() => { S.ui.plcreateBusy = false; });
        break;
      }
      case 'plrename': {
        const name = String(S.ui.plren || '').trim();
        if (!name) break;
        API.naviPlaylistUpdate(p.id, { name }).then(() => { S.ui.plren = undefined; closeSheet(); refresh('naviPlaylists', 'pl:' + p.id); const c = cur(); if (c && c.p) c.p.name = name; render(true); toast('Renamed'); }).catch(e => toast(e.message || "Couldn't rename it"));
        break;
      }
      case 'plvisibility': {
        if (S.ui.playlistVisibilityBusy) break;
        const isPublic = p.public === 'true';
        S.ui.playlistVisibilityBusy = p.id;
        render(true);
        API.naviPlaylistUpdate(p.id, { public: isPublic }).then(result => {
          if (S.sheet?.n === 'plmore' && S.sheet.p.id === p.id) S.sheet.p.public = result.item?.public ?? isPublic;
          refresh('naviPlaylists', 'pl:' + p.id);
        }).catch(error => toast(error.message || 'Could not update playlist visibility'))
          .finally(() => { S.ui.playlistVisibilityBusy = ''; render(true); });
        break;
      }
      case 'plsave': {
        if (S.ui.plsaveBusy || app()?.offlineMode) break;
        S.ui.plsaveBusy = true;
        S.ui.plsaveId = p.id;
        S.ui.plsaveStatus = 'Adding existing recordings…';
        render(true);
        API.naviPlaylistSaveToLibrary(p.id).then(result => {
          S.ui.plsaveStatus = `${result.linked} song${result.linked === 1 ? '' : 's'} added without copying audio` +
            (result.already ? ` · ${result.already} already there` : '') +
            (result.unavailable ? ` · ${result.unavailable} unavailable` : '') +
            (result.linked && !result.scanQueued ? ' · Navidrome scan still needed' : '');
          if (result.linked) API.musicLibraryChanged();
        }).catch(error => { S.ui.plsaveStatus = error.message || 'Could not add songs'; })
          .finally(() => { S.ui.plsaveBusy = false; render(true); });
        break;
      }
      case 'pldel': API.naviPlaylistDelete(p.id).then(() => { closeSheet(); refresh('naviPlaylists'); back(); toast('Playlist deleted'); }).catch(e => toast(e.message || "Couldn't delete it")); break;
      case 'pladd': {
        const s = (LISTS[p.k] || [])[+p.i];
        if (!s || S.ui.pladdBusy) break;
        S.ui.pladdBusy = true;
        API.naviPlaylistUpdate(p.pl, { add_track_ids: [String(s.id)] }).then(() => {
          closeSheet(); refresh('naviPlaylists', 'pl:' + p.pl); render(true); toast(`Added to ${p.pn}`);
        }).catch(e => toast(e.message || "Couldn't add it")).finally(() => { S.ui.pladdBusy = false; });
        break;
      }
      case 'songfavorite': {
        const song = (LISTS[p.k] || [])[+p.i];
        if (!song?.id || song.sharedPlaylistId) break;
        const favorite = !Boolean(song.starred);
        API.naviSongFavorite(song.id, favorite).then(() => {
          song.starred = favorite ? new Date().toISOString() : '';
          refresh('naviSongs', p.k); closeSheet(); render(true);
          toast(favorite ? 'Added to favourites' : 'Removed from favourites');
        }).catch(error => toast(error.message || 'Could not update favourite'));
        break;
      }
      case 'plrecrefresh': refresh('plrec:' + p.id); need('plrec:' + p.id, () => API.musicRecommendationsFromPlaylist(p.id, true), 300000); render(true); break;
      case 'plrectoggle': {
        const song = (LISTS['plrec:' + p.id] || [])[+p.i];
        if (!song?.id) break;
        const key = 'plrecsel:' + p.id;
        S.ui[key] = { ...(S.ui[key] || {}), [song.id]: !(S.ui[key] || {})[song.id] };
        render(true);
        break;
      }
      case 'plrecpreview': {
        const song = (LISTS['plrec:' + p.id] || [])[+p.i];
        if (!song) break;
        if (song.track?.id && song.libraryStatus === 'in_library') {
          store('previewPlayer')?.play(trackTarget({ id: song.track.id, title: song.track.name, artist: song.artist?.name, album: song.album?.name }));
          break;
        }
        API.musicRecommendationPreviewSearch(song.id).then(data => {
          const preview = data.preview || {};
          if (preview.status !== 'available' || !preview.url) { toast('Preview unavailable'); return; }
          store('previewPlayer')?.play(musicPreviewItem({ url: preview.url, provider: preview.provider || 'youtube', title: song.track?.name, artist: song.artist?.name, artworkUrl: song.artworkUrl }));
        }).catch(error => toast(error.message || 'Preview unavailable'));
        break;
      }
      case 'plrecfind': {
        const song = (LISTS['plrec:' + p.id] || [])[+p.i];
        if (song) { S.ui.mq = S.ui.mqRun = [song.artist?.name, song.track?.name].filter(Boolean).join(' '); navTo('musicfind'); }
        break;
      }
      case 'plrecadd': {
        const key = 'plrec:' + p.id;
        const selected = S.ui['plrecsel:' + p.id] || {};
        const songs = (LISTS[key] || []).filter(song => selected[song.id]);
        const tracks = songs.map(song => song.track?.id).filter(Boolean);
        if (!songs.length || S.ui.plrecBusy) break;
        S.ui.plrecBusy = true;
        const external = songs.some(song => song.libraryStatus !== 'in_library' || !song.track?.id);
        const quoted = value => `"${String(value || '').replaceAll('"', '""')}"`;
        const form = new FormData();
        if (external) {
          const csv = ['artist,title,album', ...songs.map(song => [song.artist?.name, song.track?.name, song.album?.name].map(quoted).join(','))].join('\r\n');
          form.append('file', new Blob([csv], { type: 'text/csv' }), 'playlist-suggestions.csv');
          form.append('playlist_name', cur()?.p?.name || 'Playlist');
          form.append('existing_playlist_id', p.id);
        }
        (external ? API.musicCsvUpload(form) : API.naviPlaylistUpdate(p.id, { add_track_ids: [...new Set(tracks)] })).then(() => {
          S.ui['plrecsel:' + p.id] = {};
          refresh('pl:' + p.id, key, 'naviPlaylists'); render(true);
          toast(external ? `${songs.length} songs queued for your playlist · follow in Downloads` : `${tracks.length} song${tracks.length === 1 ? '' : 's'} added`);
        }).catch(error => toast(error.message || 'Could not add songs'))
          .finally(() => { S.ui.plrecBusy = false; });
        break;
      }
      case 'plrm': {
        closeSheet();
        API.naviPlaylistUpdate(p.pl, { remove_indexes: [+p.i] }).then(() => { refresh('naviPlaylists', 'pl:' + p.pl); render(true); toast('Removed from playlist'); }).catch(e => toast(e.message || "Couldn't remove it"));
        break;
      }
      case 'rvmatch': {
        const v2 = val('prep:' + p.id) || {};
        const m = (v2.tmdb_matches || v2.candidates || [])[+p.i];
        const R0 = S.ui['rv_' + p.id];
        if (!m || !R0) break;
        R0.tmdb = m;
        S.ui[`rv:${p.id}:title`] = m.title || m.show || m.name || '';
        S.ui[`rv:${p.id}:year`] = String(m.year || m.release_date || m.first_air_date || '').slice(0, 4);
        const d = normDest(m.kind || m.type);
        if (d !== 'other') S.ui['rvd_' + p.id] = d;
        render(true);
        break;
      }
      case 'rvfile': { const R0 = S.ui['rv_' + p.id]; if (R0) { R0.files[+p.i].keep = !R0.files[+p.i].keep; render(true); } break; }
      case 'rvgo': {
        const R0 = S.ui['rv_' + p.id];
        if (!R0) break;
        const body = {
          id: p.id, dest_type: R0.dest, title: String(R0.title).trim(), year: R0.year ? parseInt(R0.year, 10) || null : null,
          season: R0.dest === 'tv' ? parseInt(R0.season, 10) || 1 : null, tv_auto_split: !!R0.split,
          audiobook_author: R0.dest === 'audiobooks' ? String(R0.author || '').trim() : null, custom_subfolder: R0.dest === 'other' ? R0.sub : null,
          keep_files: R0.files.filter(f => f.keep).map(f => f.rel), tmdb_id: R0.tmdb ? (R0.tmdb.tmdb_id || R0.tmdb.id || null) : null, tmdb_type: R0.tmdb ? (R0.tmdb.kind || R0.tmdb.type || null) : null,
        };
        toast('Moving into your library…');
        API.torrentProcess(body).then(() => { delete S.ui['rv_' + p.id]; refresh('torrents', 'dash'); back(); toast('Done. It shows up in your library shortly'); }).catch(e => toast(e.message || "Couldn't move it"));
        break;
      }
      case 'navlink': {
        const u = String(S.ui.nvu || '').trim();
        const pw = String(S.ui.nvp || (shadow && shadow.querySelector('input[data-k="nvp"]') || {}).value || '');
        S.ui.nvp = '';
        if (!u || !pw) { toast('Enter your Navidrome username and password'); break; }
        API.navLinkSet(u, pw).then(() => { refresh('navlink', 'naviAlbums', 'naviSongs', 'naviPlaylists'); render(true); toast('Navidrome connected'); }).catch(e => toast(e.message || "Couldn't connect. Check the password"));
        break;
      }
      case 'navunlink': API.navLinkDel().then(() => { refresh('navlink'); render(true); toast('Disconnected'); }).catch(e => toast(e.message || "Couldn't disconnect")); break;
      case 'native-server-settings': window.webkit?.messageHandlers?.atriumServerSettings?.postMessage(null); break;
      case 'apk': location.href = '/downloads/homeport.apk'; break;
      case 'userena': API.adminUserEnabled(p.u, !!+p.on).then(() => { refresh('users'); render(true); toast(+p.on ? 'Turned on' : 'Turned off'); }).catch(e => toast(e.message || "Couldn't change it")); break;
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
      case 'copy': copyPhoneText(p.v); break;

      case 'nasreview': openSheet('nasreview', p); break;
      case 'nasdismiss': return dismissNasAlert(p);
      case 'nasrescan':
        if (S.ui.nasRefreshing) break;
        S.ui.nasRefreshing = true; render(true);
        API.storageCategoriesRefresh().then(v => { D.storcat = { status: 'ok', t: Date.now(), v }; })
          .catch(e => { if (S.sheet?.n === 'nasreview') S.sheet.error = e.message || 'Rescan failed'; })
          .finally(() => { S.ui.nasRefreshing = false; render(true); });
        break;
      case 'pagetab': pageTabGo(v); break;
      case 'ui': { const [key, ...val2] = v.split(':'); S.ui[key] = val2.join(':'); closeSheet(); render(true); break; }
      case 'appupdate': a$?.reloadForUpdate?.(); break;
      case 'tab': switchTab(v, el?.dataset.p ? p : undefined); break;
      case 'q': S.q = v; if (v) { runSearch(v); } render(true); focusSearch(); break;
      case 'theme': a$?.setTheme?.(v); render(true); break;
      case 'plat': S.plat = v; LS.set('plat', v); document.documentElement.dataset.phonePlatform = v; render(true); break;
      case 'glass':
        S.glass = v;
        LS.set('glass', v);
        document.documentElement.dataset.phoneGlass = v;
        render(true);
        break;
      case 'xftog':
      case 'npxfade': {
        const pp = store('previewPlayer');
        if (!pp?.crossfadeSupported) {
          toast('Crossfade unavailable', { detail: 'This player can’t fade between songs.', ic: 'warn' });
          break;
        }
        pp.setCrossfade(!pp.crossfade);
        toast(pp.crossfade ? 'Crossfade on' : 'Crossfade off', {
          detail: pp.crossfade ? `Songs overlap for ${pp.crossfadeSeconds} seconds.` : 'Songs play one after another.',
          ic: 'swap',
        });
        break;
      }
      case 'fxplay': window.AtriumFX?.play(v, { force: true }); break;
      case 'fxsound': window.AtriumFX?.setSounds(v); render(true); break;
      case 'fxhaptic': window.AtriumFX?.setHaptics(!window.AtriumFX.prefs.haptics); render(true); break;
      case 'homev': S.homeV = S.homeV === 'billboard' ? 'rows' : 'billboard'; LS.set('homeV', S.homeV); render(true); break;
      case 'dismisshint': a$?.dismissInstallHint?.(); render(true); break;
      case 'signout': closeSheet(); a$?.logout?.(); break;
      case 'classic': navTo({ queue: 'history', settings: 'settings', music_cinema: 'musicimport' }[v] || (['offline', 'files', 'activity'].includes(v) ? v : 'settings')); break;
      case 'settings': navTo(SET_MAP[v] || 'settings'); break;
      case 'playv': closeSheet(); playVideo(p.id); break;
      case 'season': S.ui['season_' + p.id] = p.s; S.ui['mseason_' + p.id] = 0; closeSheet(); render(true); break;
      case 'mseason': S.ui['mseason_' + p.id] = +p.n || 0; closeSheet(); render(true); break;
      case 'getseason': getSeason(p); break;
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
      case 'seriesidentify': {
        if (!app()?.canManageSeries) break;
        S.ui.seriesForm = { id: p.id };
        S.ui.seriesName = p.name || '';
        S.ui.seriesYear = '';
        openSheet('seriesidentify', { id: p.id });
        break;
      }
      case 'seriessearch': {
        const form = S.ui.seriesForm;
        const name = String(S.ui.seriesName || '').trim();
        if (!form || form.id !== p.id || !app()?.canManageSeries || form.busy || !name) break;
        form.busy = true;
        form.error = '';
        form.matches = null;
        render(true);
        API.watchSeriesMatches(p.id, name, String(S.ui.seriesYear || '').trim())
          .then(data => { form.matches = data.items || []; })
          .catch(error => { form.error = error.message; })
          .finally(() => { form.busy = false; render(true); });
        break;
      }
      case 'seriesdelete':
      case 'seriesapply': {
        if (!app()?.canManageSeries || S.ui.seriesBusy) break;
        const deleting = a === 'seriesdelete';
        S.ui.seriesBusy = true;
        render(true);
        const request = deleting ? API.watchDeleteSeries(p.id) : API.watchReidentify(p.id, p.choice);
        request.then(() => {
          if (S.sheet?.p.id === p.id) closeSheet();
          API.watchChanged({ id: p.id, action: deleting ? 'delete' : 'reidentify' });
          toast(deleting ? 'Series deleted' : 'Series updated');
        }).catch(error => toast(error.message, { ic: 'warn', long: 1 }))
          .finally(() => { S.ui.seriesBusy = false; render(true); });
        break;
      }
      case 'findtorrent': S.ui.fq = S.ui.fqRun = p.q || ''; closeSheet(); navTo('find', { cat: p.cat }); break;
      case 'gettitle': {
        const v = val('witem:' + p.id + ':' + ui('season_' + p.id, '')) || {};
        const t = v.item || {};
        if (t.type === 'series') {
          const miss = seasonRows(v, val('wcat:' + p.id)).find(r => r.state === 'missing');
          getSeason({ id: p.id, n: miss ? miss.number : 0 });
          break;
        }
        closeSheet();
        if (t.tmdb_id) navTo('get', { tmdb: t.tmdb_id, kind: t.type === 'series' ? 'tv' : 'movie', t: t.series_title || t.title, y: t.year || '', img: t.backdrop || t.poster || '', ov: (t.overview || '').slice(0, 240) });
        else { S.ui.fq = S.ui.fqRun = t.series_title || t.title || ''; navTo('find'); }
        break;
      }
      case 'findmusic': S.ui.mq = S.ui.mqRun = p.q || ''; navTo('musicfind'); break;
      case 'musicreq': navTo('musicfind'); break;
      case 'jamopen': openSheet('jammenu'); break;
      case 'jamlock': jamAction('admissions', 'Updating joining…', jam => jam.setJoinLocked(!jam.session.joinLocked), 'Joining updated'); break;
      case 'jamremove': jamAction('people', 'Removing person…', jam => jam.removeMember(v), 'Person removed'); break;
      case 'jamdiscoverjoin': jamAction('join', 'Joining Jam…', jam => jam.join(v), 'Joined Jam'); break;
      case 'jammembership': {
        const jam = store('jam');
        if (!jam || S.ui.jamBusy) break;
        if (jam.session) leavePhoneJam();
        else jamAction('discover', 'Finding Jams…', async j => {
          if (j.toggleMembership) await j.toggleMembership(); else await j.start();
          if (!j.session) openSheet('jammenu');
        }, 'Jam on · hold the blue icon for people and sound');
        break;
      }
      case 'jamaudio': jamAction('settings', 'Enabling sound…', jam => jam.listen(), 'Sound enabled'); break;
      case 'jamoutputtoggle': S.ui.jamOutputOpen = !S.ui.jamOutputOpen; render(true); break;
      case 'jamoutput': {
        const jam = store('jam'), session = jam?.session;
        if (!session || S.ui.jamBusy || !['self', 'all'].includes(v) && !(session.devices || []).some(device => device.id === v)) break;
        S.ui.jamOutputOpen = false;
        if (v === 'all' && session.multiDevice || v === 'self' && !jam.needsTap && !session.multiDevice && session.outputDeviceId === (jam.localOutput?.id || jam._deviceId?.()) ||
            !['self', 'all'].includes(v) && !session.multiDevice && session.outputDeviceId === v) { render(true); break; }
        jamAction('settings', 'Moving sound…', async j => {
          if (v === 'self') await j.listen();
          else if (v === 'all') await j.setMultiDevice(true);
          else await j.selectOutput(v);
        }, j => j.outputFeedback || `Sound output: ${j.outputLabel}`);
        break;
      }
      case 'jamstart': jamAction('start', 'Starting Jam…', jam => jam.start(), 'Jam started'); break;
      case 'jamjoin': jamAction('join', 'Joining Jam…', jam => { jam.query = String(ui('jamInvite', '')).trim(); return jam.joinFromInput(); }, 'Joined Jam'); break;
      case 'jamtoggle': jamAction('playback', 'Updating playback…', jam => jam.toggle(), 'Shared playback updated'); break;
      case 'jamoption': jamAction('settings', `Updating Jam ${v}…`, jam => jam.toggleOption(v), jam => `${v === 'shuffle' ? 'Shuffle' : v === 'repeat' ? 'Repeat' : v === 'crossfade' ? 'Crossfade' : 'Autoplay'} ${jam.session?.[v] ? 'on' : 'off'} for everyone`); break;
      case 'jamnext': jamAction('playback', 'Skipping for everyone…', jam => jam.next(), 'Playing next song'); break;
      case 'jamaddress': jamAction('address', 'Updating invite address…', jam => jam.saveInviteBase(ui('jamAddress', jam.inviteBaseInput)), 'Invite address ready'); break;
      case 'jamshare': jamAction('share', 'Opening share options…', jam => jam.share(), 'Invite ready to share'); break;
      case 'jamrefresh': jamAction('refresh', 'Finding group picks…', jam => jam.recommend(), 'Group picks updated'); break;
      case 'jamsearch': jamAction('search', 'Searching all music…', jam => { jam.query = String(ui('jamQuery', '')).trim(); if (jam.query.length < 2) throw new Error('Enter at least two characters'); return jam.search(); }, jam => `${jam.results.length} song${jam.results.length === 1 ? '' : 's'} found`); break;
      case 'jamplay': { const entry = store('jam')?.session?.queue?.[+p.i]; if (entry?.status === 'ready') jamAction('playback', 'Playing in Jam…', jam => jam.control(entry.id, true), 'Shared playback updated'); break; }
      case 'jamplayid': { const entry = store('jam')?.session?.queue.find(row => row.id === p.id); closeSheet(); if (entry?.status === 'ready') jamAction('playback', 'Playing in Jam…', jam => jam.control(entry.id, true), 'Playing in Jam'); break; }
      case 'jamnextid': { const jam = store('jam'), entry = jam?.session?.queue.find(row => row.id === p.id); closeSheet(); if (entry && jam.canControl) { const at = jam.session.queue.findIndex(row => row.id === jam.session.currentId); jamAction('queue', 'Moving song…', j => j.moveTo(entry, Math.max(0, at + 1)), 'Playing next'); } break; }
      case 'jamacquireid': { const entry = store('jam')?.session?.queue.find(row => row.id === p.id); closeSheet(); if (entry) jamAction('acquire', 'Requesting this song…', jam => jam.acquire(entry), 'Requested for the host library'); break; }
      case 'jamkeep': { const entry = store('jam')?.session?.queue.find(row => row.id === p.id); closeSheet(); if (entry) jamAction('queue', 'Keeping song…', jam => jam.keep(entry), 'Added to Jam queue'); break; }
      case 'jamremoveid': { const entry = store('jam')?.session?.queue.find(row => row.id === p.id); closeSheet(); if (entry) jamAction('queue', 'Removing song…', jam => jam.remove(entry), 'Removed from shared queue'); break; }
      case 'jamacquire': { const entry = store('jam')?.session?.queue?.[+p.i]; if (entry) jamAction('acquire', 'Requesting this song…', jam => jam.acquire(entry), 'Requested for the host library'); break; }
      case 'jamremove': { const entry = store('jam')?.session?.queue?.[+p.i]; if (entry) jamAction('queue', 'Removing song…', jam => jam.remove(entry), 'Removed from shared queue'); break; }
      case 'jammove': { const entry = store('jam')?.session?.queue?.[+p.i]; if (entry) jamAction('queue', 'Moving song…', jam => jam.move(entry, +p.offset), 'Shared queue updated'); break; }
      case 'jamleave': leavePhoneJam(); break;
      case 'upnextplay': { const pp = store('previewPlayer'), song = pp?.queue?.find(row => row.key === p.k); closeSheet(); if (song) pp.play(song, pp.queue); break; }
      case 'upnextadd': { const pp = store('previewPlayer'), song = pp?.queue?.find(row => row.key === p.k); closeSheet(); if (song?.autoplay && pp.enqueue({ ...song, autoplay: false }, 'end')) toast('Added to queue'); break; }
      case 'upnextnext': { const pp = store('previewPlayer'), song = pp?.queue?.find(row => row.key === p.k); closeSheet(); if (song && pp.enqueue({ ...song, autoplay: false }, 'next')) toast('Playing next'); break; }
      case 'upnextremove': { const pp = store('previewPlayer'); closeSheet(); if (pp?.removeQueued(p.k)) render(true); break; }
      case 'jampreview': { const entry = (p.from === 'search' ? store('jam')?.results : store('jam')?.suggestions)?.[+p.i]; if (entry) jamAction('preview', 'Loading preview…', jam => jam.preview(entry), `Previewing ${entry.title}`); break; }
      case 'jamadd': { const entry = (p.from === 'search' ? store('jam')?.results : store('jam')?.suggestions)?.[+p.i]; if (entry) jamAction('add', 'Adding to shared queue…', jam => jam.add({ artist: entry.artist, title: entry.title, artwork: entry.artwork || entry.artworkUrl || entry.artworkThumbUrl || '' }), jam => jam.session?.queue.at(-1)?.status === 'pending' ? 'Added · waiting for host library' : 'Added to shared queue'); break; }
      case 'jamfromsong': {
        const song = (LISTS[p.k] || [])[+p.i];
        if (song?.artist && song?.title && !S.ui.jamBusy) {
          const songSheet = S.sheet;
          S.ui.jamSongFeedbackId = `${p.k}:${p.i}`;
          S.ui.jamSongFeedback = 'Adding to shared queue…';
          jamAction('add', 'Adding to shared queue…', jam => jam.add({ artist: song.artist, title: song.title, artwork: naviCover(song),
            trackId: (song.sharedPlaylistId || (song.id && !song.offline)) ? String(song.id || '') : '', sharedPlaylistId: song.sharedPlaylistId || '', ownLibrary: !song.sharedPlaylistId }), () => 'Added to Jam queue')
            .then(() => {
              S.ui.jamSongFeedback = S.ui.jamStatus;
              if (!store('jam')?.error) {
                if (S.sheet === songSheet) closeSheet();
                S.ui.jamConfirmation = 'Added to Jam queue';
                clearTimeout(jamConfirmationTimer);
                jamConfirmationTimer = setTimeout(() => { S.ui.jamConfirmation = ''; render(true); }, 2200);
              }
              render(true);
            });
        }
        break;
      }
      case 'findbooks': S.ui.bq = S.ui.bqRun = p.q || ''; navTo('bookfind', { q: S.ui.bqRun }); break;
      case 'findaudio': S.ui.aq = S.ui.aqRun = String(p.q || '').trim(); navTo('audiofind'); break;
      case 'booksec': if (p.s === 'audio') navTo('audiofind'); else if (p.s === 'library') navTo('files'); else { pageTabGo('books'); } break;
      case 'findmanga': S.ui.mgq = S.ui.mgqRun = p.q || ''; navTo('mfind'); break;
      case 'mpick': mangaPick(p); break;
      case 'openbook': closeSheet(); navTo('book', { i: p.i }); break;
      case 'mangasave': {
        closeSheet();
        const it = items(val('manga'))[+p.i];
        if (!it) break;
        const mp = mParams(it);
        navTo('mseries', mp);
        setTimeout(() => openSheet('msave', mp), 60);
        break;
      }
      case 'openmanga': { closeSheet(); const it = items(val('manga'))[+p.i]; if (it) navTo('mseries', mParams(it)); break; }
      case 'opencont': {
        const it = ((val('dash') || {}).continue_items || []).filter(x => x.kind === 'manga' || x.kind === 'book')[+p.i];
        if (it && it.kind === 'manga') navTo('mseries', mParams(it));
        else if (it) bookReader(it);
        break;
      }
      case 'playaudio': {
        const it = items(val('audio'))[+p.i];
        const vw = view('.booksCinemaPage');
        if (!it || !vw || typeof vw.playAudiobook !== 'function') { toast("Couldn't start this audiobook"); break; }
        Promise.resolve(vw.playAudiobook(it, p.t != null ? +p.t : null)).then(() => render(true));
        break;
      }
      case 'abookclassic': navTo('abook', { i: p.i }); break;
      case 'expandaudio': store('previewPlayer')?.active ? store('previewPlayer').openExpanded() : handleAct('playaudio', p); break;
      case 'playlist': {
        closeSheet();
        // A song tapped in the whole-library list starts a song radio: it
        // plays alone and autoplay fills Up next with similar songs.
        // Albums and playlists still play in order.
        const list = LISTS[p.k] || [];
        const song = list[+p.i || 0];
        if (store('jam')?.session && !app()?.offlineMode && song?.artist && song?.title) {

          jamAction('playback', 'Updating shared playback…', jam => jam.playSong({ artist: song.artist, title: song.title,
            trackId: (song.sharedPlaylistId || (song.id && !song.offline)) ? String(song.id || '') : '', sharedPlaylistId: song.sharedPlaylistId || '', ownLibrary: !song.sharedPlaylistId, artwork: naviCover(song) }),
          jam => jam.status || 'Updated shared queue');
          break;
        }
        if (p.k === 'all' && list[+p.i || 0] && !list[0].offline) playSongs([list[+p.i || 0]], 0);
        else playSongs(list, +p.i || 0);
        break;
      }
      case 'shuffle': playSongs(LISTS[p.k], 0, true); break;
      case 'playsearch': {
        const song = LISTS[p.k || 'search']?.[+p.i || 0];
        closeSheet();
        if (store('jam')?.session && !app()?.offlineMode && song?.artist && song?.title) {

          jamAction('playback', 'Updating shared playback…', jam => jam.playSong({ artist: song.artist, title: song.title,
            trackId: (song.sharedPlaylistId || (song.id && !song.offline)) ? String(song.id || '') : '', sharedPlaylistId: song.sharedPlaylistId || '', ownLibrary: !song.sharedPlaylistId, artwork: naviCover(song) }),
          jam => jam.status || 'Updated shared queue');
          break;
        }
        if (song) playSongs([song], 0);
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
      case 'pp': if (activeJam()) { if (activeJam().playingHere && activeJam().session.playing && (activeJam().needsTap || (!store('previewPlayer')?.playing && !store('previewPlayer')?.loading))) activeJam().resumeOutput(); else if (activeJam().canControl) handleAct('jamtoggle', {}); } else store('previewPlayer')?.toggle?.(); setTimeout(() => render(true), 120); break;
      case 'nexttrack': if (activeJam()) { if (activeJam().canControl) handleAct('jamnext', {}); } else store('previewPlayer')?.next?.(); setTimeout(() => render(true), 200); break;
      case 'expand': openPlayer(); break;
      case 'prevtrack': if (activeJam()) { if (activeJam().canControl) jamAction('playback', 'Playing previous song…', jam => jam.previous(), 'Shared playback updated'); } else store('previewPlayer')?.previous?.(); setTimeout(() => render(true), 200); break;
      case 'npshuffle': if (!activeJam()) store('previewPlayer')?.toggleShuffle?.(); render(true); break;
      case 'nprepeat': if (!activeJam()) store('previewPlayer')?.toggleRepeat?.(); render(true); break;
      case 'nplyrics': {
        const pp = store('previewPlayer');
        if (pp) pp.lyricsOpen = !pp.lyricsOpen;
        render(true);
        break;
      }
      case 'songradio': {
        const s = (LISTS[p.k] || [])[+p.i];
        closeSheet();
        const pp = store('previewPlayer');
        if (s && pp?.startRadio(trackTarget(s))) toast(pp.radioMode === 'new' ? 'Radio started · new songs only' : 'Radio started · with your library');
        else toast('Radio is unavailable for this song');
        render(true);
        break;
      }
      case 'radiomode': {
        store('previewPlayer')?.setRadioMode(p.m);
        render(true);
        break;
      }
      case 'npautoplay': {
        const pp = store('previewPlayer');
        if (activeJam()) break;
        pp?.toggleAutoplay?.();
        toast(pp?.autoplay ? 'Autoplay on: similar songs play after your queue' : 'Autoplay off');
        render(true);
        break;
      }
      case 'npseek': if (activeJam() && !activeJam().canControl) break; if (Date.now() - scrubbedAt < 600) break; if (p.f != null) { musicPlayer()?.seek?.(+p.f); npTick(); } break;
      case 'npplay': {
        if (activeJam()) { const row = activeJam().session.queue.find(entry => `jam:${entry.id}` === p.k); if (row?.status === 'ready' && activeJam().canControl) activeJam().control(row.id, true); break; }
        const pp = store('previewPlayer');
        const q = pp && (pp.queue || []).find(x => x && x.key === p.k);
        if (q) { pp.play(q, pp.queue); back(); }
        break;
      }
      default: break;
    }
  }
  // Press and hold on anything with data-hold opens its menu sheet (the
  // three-dot menu for songs, the episode menu...). The click that follows
  // the finger lifting is swallowed so the row doesn't also play.
  let holdT = null, holdAt = null, holdFired = 0, heldRow = null;
  function holdStart(e) {
    clearTimeout(holdT);
    holdAt = null;
    const t = e.touches && e.touches[0];
    if (!t || e.touches.length !== 1 || S.sheet) return;
    const path = e.composedPath();
    const el = path.find(n => n.nodeType === 1 && n.dataset && n.dataset.hold);
    if (!el) return;
    // A button inside the row (download, more) keeps its own tap.
    const inner = path.find(n => n.nodeType === 1 && n !== el && n.dataset && (n.dataset.act || n.dataset.sheet) && el.contains(n));
    if (inner) return;
    holdAt = { x: t.clientX, y: t.clientY, el };
    holdT = setTimeout(() => fireHold(el), el.dataset.hold === 'jammenu' ? 290 : 480);
  }
  function fireHold(el) {
    holdT = null;
    if (!holdAt || holdAt.el !== el) return;
    holdAt = null;
    holdFired = Date.now();
    heldRow = el;
    if (shadow.activeElement?.matches('[data-search]')) shadow.activeElement.blur();
    shadow.getSelection?.()?.removeAllRanges();
    window.getSelection()?.removeAllRanges();
    el.classList.add('held');
    setTimeout(() => el.classList.remove('held'), 300);
    try {
      const haptics = window.webkit?.messageHandlers?.atriumHaptics;
      if (el.dataset.hold === 'jammenu' && haptics) haptics.postMessage('selection');
      else navigator.vibrate?.(el.dataset.hold === 'jammenu' ? 22 : 10);
    } catch { /* unavailable on this device */ }
    openSheet(el.dataset.hold, dec(el.dataset.hp));
    if (el.dataset.hold === 'jammenu') {
      requestAnimationFrame(() => {
        shadow.getSelection?.()?.removeAllRanges();
        window.getSelection()?.removeAllRanges();
      });
    }
  }
  function holdMove(e) {
    const t = e.touches && e.touches[0];
    if (holdAt && t && (Math.abs(t.clientX - holdAt.x) > 10 || Math.abs(t.clientY - holdAt.y) > 10)) { clearTimeout(holdT); holdAt = null; }
  }
  function holdEnd() { clearTimeout(holdT); holdAt = null; }
  function onContextMenu(e) {
    const target = e.composedPath()[0];
    if (target?.closest?.('.jam-compact-sheet') && !target.closest('input, textarea')) {
      e.preventDefault();
      return;
    }
    const el = e.composedPath().find(n => n.nodeType === 1 && n.dataset && n.dataset.hold);
    if (!el) return;
    e.preventDefault();
    if (Date.now() - holdFired < 900) return;
    holdAt = { el };
    fireHold(el);
  }
  function onClick(e) {
    if (Date.now() - songSwipedAt < 450 && e.composedPath().some(node => node.closest?.('.song-swipe'))) { e.preventDefault(); e.stopPropagation(); return; }
    if (S.sheet?.n === 'jammenu' && Date.now() - holdFired < 750 &&
        (e.pointerType === 'touch' || e.sourceCapabilities?.firesTouchEvents)) {
      e.preventDefault(); e.stopPropagation(); return;
    }
    if (Date.now() - queueDraggedAt < 450 && e.composedPath().some(node => node.closest?.('.jam-queue-row'))) { e.preventDefault(); e.stopPropagation(); return; }
    if (Date.now() - noticeSwipeAt < 400 && e.composedPath().some(node => node.matches?.('[data-inbox-notice], [data-download-notice], [data-floating-notice]'))) { e.preventDefault(); e.stopPropagation(); return; }
    if (Date.now() - holdFired < 700 && e.composedPath().some(node => node === heldRow || node.classList?.contains('scrim'))) { e.preventDefault(); e.stopPropagation(); return; }
    const el = e.composedPath().find(n => n.nodeType === 1 && n.dataset && (n.dataset.go || n.dataset.sheet || n.dataset.act));
    if (!el) return;
    e.preventDefault();
    e.stopPropagation();
    const p = dec(el.dataset.p);
    if (el.dataset.act === 'npseek') {
      const r = el.getBoundingClientRect();
      if (r.width) p.f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    }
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
    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && e.target.classList && e.target.classList.contains('npsc')) {
      e.preventDefault();
      store('previewPlayer')?.seekBy?.(e.key === 'ArrowLeft' ? -10 : 10);
      npTick();
    }
    if (e.key === 'Escape' && S.sheet) back();
    if (e.key === 'Enter' && !e.isComposing && e.target.dataset && e.target.dataset.enter) {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(liveTimer);
      S.ui[e.target.dataset.k] = e.target.value;
      handleAct(e.target.dataset.enter, dec(e.target.dataset.p || ''), e.target);
      e.target.blur();
      return;
    }
    if (e.key === 'Enter' && e.target.matches && e.target.matches('[data-search]')) {
      const q = e.target.value.trim();
      if (q) { const rec = LS.get('recent', []).filter(x => x !== q); rec.unshift(q); LS.set('recent', rec.slice(0, 8)); }
      e.target.blur();
    }
  }
  function onUpload(e) {
    const t = e.target;
    if (!t || !t.dataset || t.dataset.upload === undefined || !t.files || !t.files[0]) return;
    const p = dec(t.dataset.upload);
    const file = t.files[0];
    closeSheet();
    toast(`Uploading ${file.name}…`);
    API.filesUpload(p.path || '', file, p.root).then(() => { refresh('fl:' + p.root + ':' + (p.path || '')); render(true); toast('Uploaded'); }).catch(er => toast(er.message || "Couldn't upload it"));
  }
  // Fields with data-live run their search after a pause in typing, and on
  // change (the keyboard's Done / blur). Runs only when the text changed.
  let liveTimer = 0;
  function runLive(t, now) {
    clearTimeout(liveTimer);
    const go = () => {
      const k = t.dataset.k, run = String(t.value || '').trim();
      if (!t.isConnected || run === String(S.ui[k + 'Run'] || '').trim()) return;
      if (run && run.length < 2) return;
      S.ui[k] = t.value;
      handleAct(t.dataset.enter, dec(t.dataset.p || ''), t);
    };
    if (now) go(); else liveTimer = setTimeout(go, +t.dataset.live || 500);
  }
  function onInput(e) {
    if (e.target.dataset && e.target.dataset.xf !== undefined) {
      const pp = store('previewPlayer');
      if (e.target.dataset.xf === 'fade') pp?.setCrossfadeFade?.(e.target.value);
      else pp?.setCrossfadeSeconds?.(e.target.value);
      const secs = Number(pp?.crossfadeSeconds) || 6;
      const fade = pp?.crossfadeFadeLength?.() || secs;
      const root = e.target.getRootNode();
      const group = e.target.closest('.gl') || root;
      for (const [key, value, max] of [['overlap', secs, 12], ['fade', fade, secs]]) {
        const input = group.querySelector(`input[data-xf="${key}"]`);
        if (!input) continue;
        input.max = String(max);
        input.value = String(value);
        input.disabled = !pp?.crossfade || max <= 1;
        input.style.setProperty('--xf-fill', xfFill(value, max));
        input.setAttribute('aria-valuetext', xfSecs(value));
        const output = group.querySelector(`[data-xfvalue="${key}"]`);
        if (output) output.textContent = `${value} s`;
      }
      return;
    }
    if (e.target.dataset && e.target.dataset.k) {
      S.ui[e.target.dataset.k] = e.target.value;
      if (e.target.dataset.live && !e.isComposing) runLive(e.target, false);
      return;
    }
    if (e.target.matches && e.target.matches('[data-search]')) runSearch(e.target.value);
  }
  // The mini player: swipe left for the next song, right for the previous
  // one. The song follows the finger, slides off, and the new one slides in
  // from the other side, like Apple Music.
  let mswipe = null, miniIn = null, miniInTimer = 0;
  const miniParts = m => [...m.children].filter(n => !n.matches('.mb, .mprog'));
  function miniMove(e) {
    const m = mswipe, t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - m.x, dy = t.clientY - m.y;
    if (!m.on) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx)) { mswipe = null; return; }
      m.on = true;
      m.el.classList.add('swiping');
    }
    if (e.cancelable) e.preventDefault();
    const now = Date.now();
    // Past the songs that exist, the pull gets heavy instead of going anywhere.
    const pp = store('previewPlayer');
    const d = dx < 0 && !(pp && pp.hasNext) ? dx / 3 : dx;
    if (now > m.t) m.v = 0.8 * ((d - m.dx) / (now - m.t)) + 0.2 * m.v;
    m.dx = d;
    m.t = now;
    const f = Math.min(1, Math.abs(d) / (m.w * 0.6));
    m.parts.forEach(n => { n.style.transform = `translate3d(${d}px,0,0)`; n.style.opacity = String(1 - f * 0.8); });
  }
  function miniEnd(m, cancelled) {
    const pp = store('previewPlayer');
    if (Date.now() - m.t > 90) m.v = 0;
    const next = m.dx < 0;
    const commit = !cancelled && (next ? !!(pp && pp.hasNext) : true) &&
      (Math.abs(m.dx) > 70 || (Math.abs(m.v) > 0.35 && Math.abs(m.dx) > 30));
    const anim = canAnimate();
    const o = { duration: commit ? 180 : 260, easing: commit ? 'cubic-bezier(.4, 0, 1, 1)' : 'cubic-bezier(.25, .8, .3, 1)', fill: 'forwards' };
    const to = commit ? (next ? -m.w : m.w) : 0;
    const list = [];
    if (anim) {
      try {
        m.parts.forEach(n => list.push(n.animate([{ transform: n.style.transform || 'none', opacity: n.style.opacity || 1 }, { transform: `translate3d(${to}px,0,0)`, opacity: commit ? 0 : 1 }], o)));
      } catch { /* old engine: snap */ }
    }
    const done = () => {
      if (!commit) {
        list.forEach(x => { try { x.cancel(); } catch { /* gone */ } });
        m.parts.forEach(n => { n.style.transform = ''; n.style.opacity = ''; });
        m.el.classList.remove('swiping');
        return;
      }
      const title = m.el.querySelector('.mt b')?.textContent || '';
      // Leave no finished animation behind: the redraw keeps these nodes.
      list.forEach(x => { try { x.cancel(); } catch { /* gone */ } });
      m.parts.forEach(n => { n.style.transform = ''; n.style.opacity = anim ? '0' : ''; });
      m.el.classList.remove('swiping');
      miniIn = anim ? { from: next ? 1 : -1, title, at: Date.now() } : null;
      handleAct(next ? 'nexttrack' : 'prevtrack', {}, m.el);
      render(true);
    };
    if (list.length) Promise.all(list.map(x => x.finished)).then(done, done); else done();
  }
  // After a render: slide the new song into the mini player. Until the
  // player has switched songs, the old one stays out of sight.
  function playMiniIn(ph) {
    if (!miniIn) return;
    const m = ph.querySelector('.app:not(.txo) > .mini, .app:not(.txo) > .amini');
    if (!m) { miniIn = null; return; }
    const parts = miniParts(m);
    const left = 1500 - (Date.now() - miniIn.at);
    if ((m.querySelector('.mt b')?.textContent || '') === miniIn.title && left > 0) {
      parts.forEach(n => { n.style.opacity = '0'; });
      clearTimeout(miniInTimer);
      miniInTimer = setTimeout(() => { if (miniIn) { miniIn.title = null; render(true); } }, left);
      return;
    }
    const from = miniIn.from;
    miniIn = null;
    parts.forEach(n => { n.style.opacity = ''; n.style.transform = ''; });
    clearTimeout(miniInTimer);
    m.classList.add('swiping');
    const list = [];
    try {
      parts.forEach(n => list.push(n.animate([{ transform: `translate3d(${from * 48}px,0,0)`, opacity: 0 }, { transform: 'translate3d(0,0,0)', opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.2, 0, 0, 1)' })));
    } catch { /* old engine */ }
    Promise.all(list.map(x => x.finished)).then(() => m.classList.remove('swiping'), () => m.classList.remove('swiping'));
  }
  // iOS home-screen apps have no browser back gesture: swipe in from the
  // left edge to go back, like a native navigation stack.
  let swipe = null;
  let songSwipe = null, songSwipeSettling = null, songSwipedAt = 0;
  function clearSongSwipeSettlement() {
    const g = songSwipeSettling;
    if (!g) return;
    clearTimeout(g.returnTimer);
    clearTimeout(g.cleanupTimer);
    g.row.classList.remove('is-swiping', 'swipe-ready', 'swipe-settling', 'swipe-added', 'swipe-playlist');
    g.row.style.removeProperty('--song-swipe');
    g.row.style.removeProperty('--song-swipe-progress');
    g.row.querySelector('.song-swipe-cue')?.remove();
    songSwipeSettling = null;
  }
  function finishSongSwipe(commit = false) {
    const g = songSwipe;
    if (!g) return;
    songSwipe = null;
    holdEnd();
    if (!g.active) { render(true); return; }
    songSwipedAt = Date.now();
    const add = commit && g.dx >= 72 && g.row.isConnected;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    songSwipeSettling = g;
    g.row.classList.remove('is-swiping');
    g.row.classList.add('swipe-settling');
    const playlist = g.direction === -1;
    if (add && !playlist) queuePhoneSong(g.song).then(added => {
      if (!added || songSwipeSettling !== g) return;
      g.row.classList.add('swipe-added');
      g.row.querySelector('.song-swipe-symbol').innerHTML = ic('check');
      g.row.querySelector('.song-swipe-cue small').textContent = 'Added';
    });
    // Keep the reveal alive while the row springs home; a render must not
    // remove it before the completion animation has actually been seen.
    g.returnTimer = setTimeout(() => { g.row.style.setProperty('--song-swipe', '0px'); }, reduced ? 0 : add ? 130 : 0);
    g.cleanupTimer = setTimeout(() => {
      if (songSwipeSettling !== g) return;
      clearSongSwipeSettlement();
      render(true);
      if (add && playlist) {
        if (app()?.offlineMode || g.song.offline) { toast('Connect to Atrium to add songs to a playlist'); return; }
        if (g.song.sharedPlaylistId || !g.song.id) { toast('Add this song to your library first'); return; }
        LISTS['swipe-playlist'] = [g.song];
        openSheet('addpl', { k: 'swipe-playlist', i: 0 });
      }
    }, reduced ? 0 : add ? 460 : 330);
  }

  async function queuePhoneSong(song) {
    if (!song) return;
    const jam = store('jam');
    if (jam?.session && !app()?.offlineMode) {
      if (S.ui.jamBusy) { toast('Please wait for the current Jam update'); return; }
      await jamAction('add', 'Adding to shared queue…', jam => jam.add({ artist: song.artist, title: song.title,
        artwork: naviCover(song), trackId: song.id && !song.offline ? String(song.id) : '',
        sharedPlaylistId: song.sharedPlaylistId || '', ownLibrary: !song.sharedPlaylistId }), 'Added to Jam queue');
      toast(jam.error || 'Added to Jam queue');
      return !jam.error;
    }
    try {
      const pp = store('previewPlayer');
      const added = song.offline ? await view('.offlinePage')?.enqueueOfflineMusic(song.offline)
        : pp?.enqueue(trackTarget(song), 'end');
      toast(added ? 'Added to queue' : 'Could not add this song to the queue');
      return !!added;
    } catch (error) { toast(error?.message || 'Could not add this song to the queue'); return false; }
  }
  let jamSheetSwipe = null;
  let queueDraggedAt = 0, queueDrag = null, queueSettling = false;
  const jamDropSlot = (rows, y) => {
    const at = rows.findIndex(item => y < item.mid);
    return at < 0 ? rows.length : at;
  };
  function paintQueueDrag(g) {
      const sc = g.sc, bounds = sc?.getBoundingClientRect();
      if (bounds) {
        if (g.lastY < bounds.top + 76) sc.scrollTop -= Math.min(12, (bounds.top + 76 - g.lastY) / 6);
        else if (g.lastY > bounds.bottom - 76) sc.scrollTop += Math.min(12, (g.lastY - bounds.bottom + 76) / 6);
      }
      g.row.style.translate = `0 ${g.lastY - g.y + (sc?.scrollTop || 0) - g.startScroll}px`;
      // Compare against the original row positions so animated neighbours
      // never make the insertion point jump under the finger.
      const others = (g.rows || []).filter(item => item.el !== g.row);
      const y = g.lastY + (sc?.scrollTop || 0) - (g.startScroll || 0);
      const slot = jamDropSlot(others, y);
      if (slot !== g.slot) {
        g.slot = slot;
        const distance = (g.rows[g.from]?.height || g.row.offsetHeight) + g.gap;
        g.rows.forEach((item, i) => {
          if (item.el === g.row) return;
          const shift = g.from < slot && i > g.from && i <= slot ? -distance
            : g.from > slot && i >= slot && i < g.from ? distance : 0;
          item.el.classList.add('is-shifting');
          item.el.style.transform = shift ? `translate3d(0,${shift}px,0)` : '';
        });
        try { navigator.vibrate?.(3); } catch {}
      }
  }
  function queueDragFrame() {
    const g = queueDrag;
    if (!g?.active) return;
    paintQueueDrag(g);
    g.frame = requestAnimationFrame(queueDragFrame);
  }
  // The full-screen player (and the Up next queue that sits on top of it)
  // closes with a swipe down, like Apple Music. In the queue the list scrolls
  // as usual; the card only follows the finger when the list is at the top.
  function onTouchStart(e) {
    const t = e.touches[0];
    clearSongSwipeSettlement();
    if (songSwipe) { finishSongSwipe(); return; }
    if (queueSettling) return;
    if (drag) { if (drag.axis === 'page') pageEnd(true); else dragEnd(true); swipe = null; return; }
    const tgt = e.composedPath()[0];
    const sheet = tgt?.closest?.('.jam-compact-sheet');
    if (sheet && t && e.touches.length === 1 && !tgt.closest('button, input, select, a, summary') &&
        (!tgt.closest('.shb') || sheet.querySelector('.shb').scrollTop <= 0)) {
      jamSheetSwipe = { sheet, x: t.clientX, y: t.clientY, offset: 0 };
      return;
    }
    const notice = tgt?.closest?.('[data-inbox-notice], [data-download-notice], [data-floating-notice]');
    if (t && notice && e.touches.length === 1 && !settlingNotices.has(notice)) {
      swipe = null;
      noticeSwipe = { x: t.clientX, y: t.clientY, at: Date.now(), el: notice, axis: '', position: 0, toast: S.toast };
      return;
    }
    mswipe = null;
    if (tgt?.closest?.('.npsc, [data-lyrics-panel]')) { swipe = null; return; }
    const mini = t && e.touches.length === 1 && t.clientX >= 24 && !S.sheet ? tgt?.closest?.('.mini, .amini') : null;
    if (mini) { swipe = null; mswipe = { x: t.clientX, y: t.clientY, el: mini, parts: miniParts(mini), w: mini.clientWidth || 300, dx: 0, v: 0, t: Date.now(), on: false }; return; }
    const route = cur().r;
    const song = tgt?.closest?.('.song-swipe');
    if (song && t && e.touches.length === 1 && t.clientX >= 24 && !S.sheet &&
        !tgt.closest('button, input, textarea, select, a')) {
      const p = dec(song.dataset.p), item = (LISTS[p.k] || [])[+p.i];
      if (item) {
        songSwipe = { row: song, song: item, x: t.clientX, y: t.clientY, dx: 0, active: false };
        swipe = null;
        return;
      }
    }
    const grip = tgt?.closest?.('.jam-reorder-handle');
    if (route === 'upnext' && store('jam')?.canControl && t && e.touches.length === 1 && !S.sheet &&
        (grip || !tgt?.closest?.('button, input, textarea, select')) && tgt?.closest?.('.jam-queue-row[data-jam-entry]')) {
      const row = tgt.closest('.jam-queue-row[data-jam-entry]');
      queueDrag = { row, id: row.dataset.jamEntry, y: t.clientY, lastY: t.clientY, x: t.clientX,
        sc: row.closest('.npc.q, .scroll'), list: row.closest('.ql, .gl'), target: null, index: -1, active: !!grip };
      const activate = () => {
        if (queueDrag?.row !== row) return;
        const g = queueDrag;
        g.active = true;
        g.startScroll = g.sc?.scrollTop || 0;
        g.rows = [...(g.list?.querySelectorAll('.jam-queue-row[data-jam-entry]') || [])].map(el => {
          const rect = el.getBoundingClientRect();
          return { el, top: rect.top, mid: rect.top + rect.height / 2, height: rect.height };
        });
        g.from = g.rows.findIndex(item => item.el === row);
        g.slot = g.from;
        g.gap = g.rows.length > 1 ? Math.max(0, g.rows[1].top - g.rows[0].top - g.rows[0].height) : 0;
        row.classList.add('is-dragging');
        shadow.getSelection?.()?.removeAllRanges();
        g.frame = requestAnimationFrame(queueDragFrame);
        try { navigator.vibrate?.(8); } catch {}
      };
      if (grip) activate(); else queueDrag.timer = setTimeout(activate, 140);
      swipe = null;
      return;
    }
    const podcastTabSwipe = route === 'podcasts' &&
      tgt?.closest?.('.app:not(.txo)') && !tgt.closest('input, textarea, .tabbar, .anav, .shw, button[contenteditable]');
    const np = t && (R[route] || {}).imm && !S.sheet;
    const qs = np ? tgt?.closest?.('.npc.q') : null;
    swipe = t && e.touches.length === 1 && (np || (t.clientX < 24 && !!backTarget() && !S.sheet && !podcastTabSwipe))
      ? { x: t.clientX, y: t.clientY, at: Date.now(), down: !!np && t.clientX >= 24, qs } : null;
    const sc = tgt?.closest?.('.scroll') || (podcastTabSwipe ? scroller() : null);
    const canPull = route === 'home' ? !S.homeSyncing : route === 'podcasts' && selectedPageTab(route, cur().p) === 'discover' && !S.ui.podcastSyncing;
    const pull = canPull && sc?.querySelector('.homePull');
    if (!swipe && t && e.touches.length === 1 && pull && !S.sheet &&
        sc.scrollTop <= 0 && !tgt.closest('.rail, .car, .chips, input')) {
      swipe = { x: t.clientX, y: t.clientY, home: pull, pulled: 0,
        page: podcastTabSwipe, scrollTop: sc.scrollTop, refresh: route === 'home' ? resyncHome : refreshPodcastPage };
    }
    // A sideways swipe on a collection, outside of horizontal shelves.
    if (!swipe && t && e.touches.length === 1 && PAGE_TABS[route] && (route !== 'jam' || store('jam')?.session) && !S.sheet && sc &&
        (podcastTabSwipe || !tgt?.closest?.('.rail, .car, .chips, input'))) {
      swipe = { x: t.clientX, y: t.clientY, at: Date.now(), page: true, scrollTop: sc.scrollTop };
    }
  }
  const atTop = sw => !sw.qs || sw.qs.scrollTop <= 0;
  // Once the gesture clearly goes the right way, the page starts to follow
  // the finger; until then a scroll can still win.
  function onTouchMove(e) {
    if (songSwipe) {
      const g = songSwipe, t = e.touches[0];
      if (!t || e.touches.length !== 1 || S.sheet || !g.row.isConnected) { finishSongSwipe(); return; }
      const dx = t.clientX - g.x, dy = t.clientY - g.y;
      if (!g.active) {
        if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { finishSongSwipe(); return; }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        g.active = true;
        g.direction = dx < 0 ? -1 : 1;
        holdEnd();
        g.row.classList.add('is-swiping');
        g.row.classList.toggle('swipe-playlist', g.direction === -1);
        // One transient cue, rather than hidden icons in every song row.
        g.row.insertAdjacentHTML('afterbegin', `<span class="song-swipe-cue" aria-hidden="true"><span class="song-swipe-symbol">${ic(g.direction === -1 ? 'list' : 'queue')}</span><small>${g.direction === -1 ? 'Playlist' : 'Queue'}</small></span>`);
      }
      if (e.cancelable) e.preventDefault();
      g.dx = Math.max(0, dx * g.direction);
      g.row.style.setProperty('--song-swipe', (Math.min(g.row.clientWidth, g.dx) * g.direction) + 'px');
      g.row.style.setProperty('--song-swipe-progress', Math.min(1, g.dx / 72));
      const ready = g.dx >= 72;
      if (ready && !g.ready) {
        try {
          const haptics = window.webkit?.messageHandlers?.atriumHaptics;
          if (haptics) haptics.postMessage('selection'); else navigator.vibrate?.(8);
        } catch { /* haptics are optional */ }
      }
      g.ready = ready;
      g.row.classList.toggle('swipe-ready', ready);
      g.row.querySelector('.song-swipe-cue small').textContent = ready ? 'Release' : g.direction === -1 ? 'Playlist' : 'Queue';
      return;
    }
    if (jamSheetSwipe) {
      const t = e.touches[0], g = jamSheetSwipe;
      if (!t || e.touches.length !== 1) { g.sheet.style.translate = ''; jamSheetSwipe = null; return; }
      const dy = t.clientY - g.y;
      if (!g.offset && (dy < -8 || Math.abs(t.clientX - g.x) > Math.max(10, dy))) { jamSheetSwipe = null; return; }
      if (dy > 7 || g.offset) {
        if (e.cancelable) e.preventDefault();
        g.offset = Math.max(0, dy);
        g.sheet.style.translate = '0 ' + g.offset + 'px';
      }
      return;
    }
    if (queueDrag) {
      const g = queueDrag, t = e.touches[0];
      if (!t || e.touches.length !== 1) {
        clearTimeout(g.timer); cancelAnimationFrame(g.frame);
        g.row.classList.remove('is-dragging'); g.row.style.translate = '';
        g.rows?.forEach(item => { item.el.classList.remove('is-shifting'); item.el.style.transform = ''; });
        queueDrag = null; render(true); return;
      }
      const dy = t.clientY - g.y;
      if (g.scrolling) {
        if (e.cancelable) e.preventDefault();
        if (g.sc) g.sc.scrollTop -= t.clientY - g.lastY;
        g.lastY = t.clientY;
        return;
      }
      if (!g.active) {
        const dx = t.clientX - g.x;
        if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(dx)) {
          clearTimeout(g.timer);
          g.scrolling = true;
          if (e.cancelable) e.preventDefault();
          if (g.sc) g.sc.scrollTop -= dy;
          g.lastY = t.clientY;
          return;
        }
        if (Math.abs(dx) > 18) {
          clearTimeout(g.timer);
          queueDrag = null;
          if (cur().r === 'jam' && g.x >= 24) {
            const sc = g.sc;
            if (sc) { swipe = { x: g.x, y: g.y, at: Date.now(), page: true, scrollTop: sc.scrollTop }; onTouchMove(e); }
          }
        }
        return;
      }
      if (e.cancelable) e.preventDefault();
      g.lastY = t.clientY;
      return;
    }
    if (noticeSwipe && e.touches[0]) {
      const g = noticeSwipe;
      const dx = e.touches[0].clientX - g.x, dy = e.touches[0].clientY - g.y;
      if (!g.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 5) {
        if (Math.abs(dx) > Math.abs(dy)) {
          g.axis = 'x';
          g.size = g.el.offsetWidth;
        } else if (!g.el.hasAttribute('data-inbox-notice') && dy < 0) {
          g.axis = 'y';
          g.size = g.el.offsetHeight;
        } else { noticeSwipe = null; return; }
      }
      if (g.axis) {
        if (e.cancelable) e.preventDefault();
        g.position = g.axis === 'x' ? dx : Math.min(0, dy);
        g.el.style.translate = g.axis === 'x' ? dx + 'px 0px' : '0px ' + g.position + 'px';
        g.el.style.opacity = String(1 - Math.min(.65, Math.abs(g.position) / Math.max(1, g.size)));
      }
      return;
    }
    if (mswipe) { miniMove(e); return; }
    if (!swipe) return;
    const t = e.touches[0];
    if (!t) return;
    const dx = t.clientX - swipe.x, dy = t.clientY - swipe.y;
    if (swipe.home && swipe.page && !swipe.pulled && Math.abs(dx) >= 8 && Math.abs(dx) > Math.abs(dy)) {
      swipe.home.style.removeProperty('--pull');
      swipe.home = null;
    }
    if (swipe.home) {
      if (e.touches.length !== 1 || dy < -5 || Math.abs(dx) > Math.max(8, dy)) {
        swipe.home.style.removeProperty('--pull');
        swipe = null;
      } else if (dy > 3) {
        if (e.cancelable) e.preventDefault();
        swipe.pulled = dy;
        swipe.home.style.setProperty('--pull', Math.min(dy * 0.62, 44) + 'px');
      }
      return;
    }
    if (swipe.page) {
      if (!drag) {
        const x = Math.abs(dx), y = Math.abs(dy);
        if (y >= 8 && y > x * 1.12) { swipe = null; return; }
        if (x < 5 || x <= y) return;
        if (e.cancelable) e.preventDefault();
        if (!pageStart(dx < 0 ? 1 : -1, null, swipe.scrollTop)) { swipe = null; return; }
        swipe.from = swipe.x + Math.sign(dx) * 5;
      }
      if (e.cancelable) e.preventDefault();
      pageMove(t.clientX - swipe.from, e.timeStamp);
      return;
    }
    // Keep iOS from scrolling or rubber-banding underneath the card: once a
    // native pan starts, Safari stops honouring preventDefault for the rest
    // of the touch, so claim a downward pull from its first move.
    const claim = () => { if (e.cancelable) e.preventDefault(); };
    if (!drag) {
      if (swipe.down) {
        // Up, or down while the queue is scrolled: that's the list scrolling.
        if (dy < 0 || !atTop(swipe)) { if (Math.abs(dy) > 6 || !atTop(swipe)) swipe = null; return; }
        if (Math.abs(dx) <= dy || (dy < 10 && Math.abs(dx) < 10)) claim();
      }
      const main = swipe.down ? dy : dx, cross = swipe.down ? Math.abs(dx) : Math.abs(dy);
      if (main < 10 && cross < 10) return;
      if (main < 10 || cross > main) {
        // A sideways move: only the quick flick check remains.
        if (cross > 14) swipe = null;
        return;
      }
      if (!canAnimate() || !dragStart(swipe.down ? 'y' : 'x')) return;
      swipe.from = swipe.down ? swipe.y + 10 : t.clientX;
    }
    claim();
    dragMove((swipe.down ? t.clientY : t.clientX) - swipe.from);
  }
  function onTouchEnd(e) {
    if (songSwipe) { finishSongSwipe(e.type === 'touchend'); return; }
    if (jamSheetSwipe) {
      const gesture = jamSheetSwipe;
      jamSheetSwipe = null;
      if (e.type === 'touchend' && gesture.offset >= 60) back();
      gesture.sheet.style.translate = '';
      return;
    }
    if (queueDrag) {
      const g = queueDrag;
      queueDrag = null;
      clearTimeout(g.timer); cancelAnimationFrame(g.frame);
      queueSettling = !!g.active;
      shadow.getSelection?.()?.removeAllRanges();
      const jam = store('jam'), current = jam?.session?.queue.findIndex(row => row.id === g.id) ?? -1;
      const others = (g.rows || []).filter(item => item.el !== g.row);
      const anchor = others[g.slot];
      const rawIndex = anchor ? (jam?.session?.queue.findIndex(row => row.id === anchor.el.dataset.jamEntry) ?? -1)
        : others.length && jam?.session ? jam.session.queue.findIndex(row => row.id === others.at(-1).el.dataset.jamEntry) + 1 : current;
      const next = rawIndex > current ? rawIndex - 1 : rawIndex;
      const moving = g.active && e.type === 'touchend' && current >= 0 && next >= 0 && next !== current && !g.scrolling;
      if (g.active) queueDraggedAt = Date.now();
      if (moving) {
        const destination = g.rows[g.slot];
        g.row.classList.add('is-settling');
        g.row.style.translate = `0 ${destination.top - g.rows[g.from].top}px`;
      } else g.row.style.translate = '0 0';
      setTimeout(async () => {
        if (moving && jam?.session) await jam.moveTo(jam.session.queue.find(row => row.id === g.id), next);
        g.row.style.translate = '';
        g.row.classList.remove('is-dragging', 'is-settling');
        g.rows?.forEach(item => { item.el.classList.remove('is-shifting'); item.el.style.transform = ''; });
        queueSettling = false;
        render(true);
      }, g.active ? 170 : 0);
      return;
    }
    if (noticeSwipe) { finishNoticeSwipe(e); return; }
    if (mswipe) { const m = mswipe; mswipe = null; if (m.on) miniEnd(m, e.type === 'touchcancel'); return; }
    if (drag && drag.axis === 'page') { swipe = null; pageEnd(e.type === 'touchcancel', false, e.timeStamp); return; }
    if (drag) { swipe = null; dragEnd(e.type === 'touchcancel'); return; }
    if (swipe?.home) {
      const gesture = swipe;
      swipe = null;
      gesture.home.style.removeProperty('--pull');
      if (e.type === 'touchend' && gesture.pulled >= 68) gesture.refresh();
      else render(true);
      return;
    }
    if (!swipe || e.type === 'touchcancel') { swipe = null; return; }
    const t = e.changedTouches[0];
    if (swipe.page) { swipe = null; return; }
    if (swipe.down) {
      const ddy = t.clientY - swipe.y, ddx = Math.abs(t.clientX - swipe.x);
      if (ddy > 110 && ddx < 80 && Date.now() - swipe.at < 900 && atTop(swipe)) back();
      swipe = null;
      return;
    }
    const dx = t.clientX - swipe.x, dy = Math.abs(t.clientY - swipe.y);
    if (dx > 68 && dy < 60 && Date.now() - swipe.at < 900) back();
    swipe = null;
  }

  /* =====================================================================
     ON / OFF
     ===================================================================== */
  const HOST_CSS = `
html.pm3-on { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
html.pm3-on, html.pm3-on body { overflow: hidden !important; overscroll-behavior: none; }
html.pm3-on .app-shell, html.pm3-on .mobileDock, html.pm3-on .gsInstallHint, html.pm3-on .miniPlayer, html.pm3-on .toastHost { visibility: hidden !important; }
#pm3back { position: fixed; z-index: 400; right: 14px; bottom: calc(92px + env(safe-area-inset-bottom, 0px)); height: 44px; padding: 0 16px 0 12px; border-radius: 22px; border: 1px solid rgba(255,255,255,.22);
  display: none; align-items: center; gap: 6px; font: 600 15px/1 -apple-system, BlinkMacSystemFont, Roboto, system-ui, sans-serif; color: #fff; background: rgba(20,24,32,.62);
  -webkit-backdrop-filter: blur(18px) saturate(1.8); backdrop-filter: blur(18px) saturate(1.8); box-shadow: 0 8px 26px rgba(0,0,0,.35); cursor: pointer; -webkit-tap-highlight-color: transparent; }
#pm3back svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
html.pm3-classic #pm3back { display: inline-flex; }
html.pm3-hold #pm3back { display: none !important; }
html.pm3-classic body.has-mini-player #pm3back { bottom: calc(150px + env(safe-area-inset-bottom, 0px)); }
html[data-theme="light"] #pm3back { color: #111; background: rgba(255,255,255,.72); border-color: rgba(0,0,0,.08); box-shadow: 0 8px 26px rgba(0,0,0,.16); }
`;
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
    shadow.innerHTML = `<link rel="stylesheet" href="/css/pm3.css?v=${v}"><link rel="stylesheet" href="/css/music-lyrics.css?v=${v}"><div id="phone"></div>`;
    shadow.addEventListener('click', onClick);
    shadow.addEventListener('keydown', onKey);
    shadow.addEventListener('input', onInput);
    shadow.addEventListener('change', onUpload);
    shadow.addEventListener('change', e => { const t = e.target; if (t && t.dataset && t.dataset.csv !== undefined && t.files && t.files[0]) { csvPick(t.files[0]); t.value = ''; } });
    shadow.addEventListener('change', e => { if (e.target.dataset && e.target.dataset.live) runLive(e.target, true); });
    shadow.addEventListener('pointerdown', onScrubDown);
    shadow.addEventListener('pointermove', onScrubMove);
    shadow.addEventListener('pointerup', onScrubUp);
    shadow.addEventListener('pointercancel', onScrubUp);
    shadow.addEventListener('lostpointercapture', onScrubUp);
    document.querySelector('[data-pm-global-audio]')?.addEventListener('seeked', npTick);
    shadow.addEventListener('touchstart', onTouchStart, { passive: true });
    shadow.addEventListener('touchend', onTouchEnd, { passive: true });
    shadow.addEventListener('touchmove', onTouchMove, { passive: false });
    shadow.addEventListener('touchcancel', onTouchEnd, { passive: true });
    shadow.addEventListener('touchstart', holdStart, { passive: true });
    shadow.addEventListener('touchmove', holdMove, { passive: true });
    shadow.addEventListener('touchend', holdEnd, { passive: true });
    shadow.addEventListener('touchcancel', holdEnd, { passive: true });
    shadow.addEventListener('contextmenu', onContextMenu);
    shadow.addEventListener('selectstart', e => {
      const target = e.composedPath()[0];
      if (target?.closest?.('.jam-compact-sheet') &&
          !target.closest('input, textarea, [contenteditable="true"]')) { e.preventDefault(); return; }
      if (queueDrag?.active || target?.closest?.('.jam-queue-row')) { e.preventDefault(); return; }
      if (target?.closest?.('[data-hold], .app[data-r="search"]') &&
          !target.closest('input, textarea, [contenteditable="true"]')) e.preventDefault();
    });
    back$ = document.createElement('button');
    back$.id = 'pm3back';
    back$.type = 'button';
    back$.setAttribute('aria-label', 'Back to Atrium');
    back$.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>Atrium</span>';
    back$.addEventListener('click', exitClassic);
    document.body.appendChild(back$);
    window.addEventListener('popstate', onPop);
  }
  function setOn(on, classicMode) {
    ensureHost();
    const root = document.documentElement;
    S.on = on;
    host.hidden = !on && !S.hold;
    root.classList.toggle('pm3-on', on);
    root.classList.toggle('pm3-classic', !on && !!classicMode && !!S.classic);
    if (on) render();
    else {
      recentlyQueued.clear();
      root.style.backgroundColor = '';
    }
  }
  function wanted() {
    const a = app();
    return !!(a && MQ.matches && a.authed && !a.mobileSetupOpen);
  }
  function sync(force) {
    const want = wanted();
    if (!want) {
      if (S.hold) holdOn(false);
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
    // Links from phone notifications (/?tab=queue) land on the native page.
    let deep = '';
    try { deep = new URLSearchParams(location.search).get('tab') || ''; } catch { /* old browser */ }
    if (a.authed) { try { API.watchArtCookie(); } catch { /* old api */ } }
    sync();
    if (S.on && new URLSearchParams(location.search).has('jam')) openSheet('jammenu');
    else if (S.on && (deep === 'queue' || deep === 'torrents')) navTo('dl');
    else if (S.on && deep === 'settings') navTo('settings');
    else if (S.on && deep === 'torrent_cinema' && new URLSearchParams(location.search).get('watch') === 'youtube') {
      switchTab('watch');
      navTo('youtube');
    }
    try {
      window.Alpine.effect(() => {
        const s = window.Alpine.store('app');
        // Touch the fields that should switch or redraw the layout.
        void [s.authed, s.token, s.offlineMode, s.theme, s.themePreference, s.isAdmin, s.user, s.installHintOpen, s.mobileSetupOpen, s.mobileDockChoices, s.updateAvailable, s.notifications?.length, s.nativeNotificationPermission, s.notifUnreadCount?.()];
        Promise.resolve().then(() => { if (s.token) { try { API.watchArtCookie(); } catch { /* old api */ } } sync(); });
      });
      window.Alpine.effect(() => {
        const pp = window.Alpine.store('previewPlayer');
        void [pp && pp.active, pp && pp.playing, pp && pp.loading, pp && pp.error, pp && pp.item && pp.item.key, pp && pp.queue && pp.queue.length, pp && pp.autoplayLoading];
        Promise.resolve().then(() => render(true));
      });
    } catch { /* Alpine without effect: fall back to media query + clicks */ }
    if (MQ.addEventListener) MQ.addEventListener('change', () => sync());
    else if (MQ.addListener) MQ.addListener(() => sync());
    // A sign-out resets everything; a new account starts fresh.
    window.addEventListener('pimedia:access-changed', ({ detail }) => {
      for (const key of Object.keys(D).filter(key => key === 'froots' || key.startsWith('fl:'))) delete D[key];
      const allowed = page => page.r !== 'files' || (detail.files_access && (page.p?.root !== 'media' || detail.files_media_root));
      const wasOnFiles = !allowed(cur());
      for (const pages of [...Object.values(S.stacks), ...(S.trail || []).map(step => step.s)]) {
        for (let i = pages.length - 1; i >= 1; i--) if (!allowed(pages[i])) pages.splice(i, 1);
      }
      if ((wasOnFiles && S.sheet) || (!detail.manage_series && /^series/.test(S.sheet?.n || ''))) closeSheet();
      if (S.on) render(true);
    });
    window.addEventListener('atrium:jam-changed', () => { if (S.on) render(true); });
    window.addEventListener('pimedia:watch-changed', ({ detail } = {}) => {
      refresh('watchHome', ...Object.keys(D).filter(key => /^(wlib|wsearch|witem|wcat|tmdbseason):/.test(key)));
      const page = cur();
      if (!S.on || app()?.offlineMode) return;
      if (detail?.action === 'delete' && page.r === 'title' && page.p.id === detail.id) back();
      else if (S.tab === 'watch' || S.tab === 'search' || S.tab === 'home') render(true);
    });
    window.addEventListener('pimedia:files-changed', event => {
      refresh('froots', ...Object.keys(D).filter(key => key.startsWith('fl:')));
      if (S.on && cur().r === 'files') render(true);
    });
    window.addEventListener('pimedia:library-refreshed', ({ detail }) => {
      if (detail === 'watch') refresh('watchHome', ...Object.keys(D).filter(key => /^(wlib|wsearch|witem):/.test(key)));
      if (detail === 'music') refresh('naviSongs', 'naviAlbums', ...Object.keys(D).filter(key => key.startsWith('pl:')));
      if (detail === 'books') refresh('books');
      if (detail === 'audiobooks') refresh('audio');
      if (S.on) render(true);
    });
    const refreshPublicPlaylists = () => {
      if (!S.on || document.hidden || app()?.offlineMode) return;
      const page = cur();
      if (!(page.r === 'playlist' || page.r === 'musiclib' && page.p?.kind === 'playlists')) return;
      refresh('naviPlaylists');
      need('naviPlaylists');
      if (page.r === 'playlist') { refresh('pl:' + page.p.id); render(true); }
    };
    const refreshWatchingWhenVisible = () => {
      if (!S.on || document.hidden || app()?.offlineMode || !['home', 'watch'].includes(S.tab)) return;
      const data = D.watchHome;
      if (data?.p || data?.t && Date.now() - data.t < 1000) return;
      refresh('watchHome');
      need('watchHome');
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refreshPublicPlaylists();
      refreshWatchingWhenVisible();
    });
    window.addEventListener('atrium:did-foreground', refreshWatchingWhenVisible);
    setInterval(refreshPublicPlaylists, 20000);
    setInterval(() => {
      if (!S.on || document.hidden || app()?.offlineMode ||
          !mreqAll().some(item => ['QUEUED', 'PROCESSING'].includes(mreqSt(item))) ||
          D.musicQueue?.p) return;
      refresh('musicQueue');
      need('musicQueue');
    }, 1700);
    window.addEventListener('pimedia:queue-updated', () => {
      for (const item of store('queue')?.torrentItems || []) recentlyQueued.delete(String(item.id));
      if (S.on) render(true);
    });
    window.addEventListener('pimedia:offline-downloads-changed', event => {
      if (!S.on) return;
      if (!event.detail) {
        const jobs = store('offlineDownloads')?.items || [];
        for (const job of jobs) {
          const previous = offlineJobStates.get(job.id);
          offlineJobStates.set(job.id, job.status);
          if (!['active', 'queued'].includes(job.status)) dismissedDownloadNotices.delete(job.id);
          if (previous === job.status) continue;
          // Completion/failure notices come from the shared queue summary.
        }
        queueMicrotask(() => { if (S.on && !drag) render(true); });
        return;
      }
      if (!event.detail.kind) return;
      if (event.detail.kind === 'podcast') {
        delete D[podcastDownloadKey()];
        refresh('offline');
        if (['podcasts', 'podcastshow', 'podcastdetail', 'dl', 'offline'].includes(cur().r)) render(true);
        return;
      }
      if (event.detail.kind === 'music' && event.detail.id) {
        const id = offlineSongId(event.detail.trackId || event.detail.id);
        const removed = Boolean(event.detail.removed);
        offSongChanges.set(id, !removed);
        if (removed) offSongExits.delete(id);
        else if (offBusyIds['music:' + id] && !window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
          offSongExits.add(id);
          setTimeout(() => {
            offSongExits.delete(id);
            if (S.on && !drag) render(true);
          }, 180);
        }
      }
      refresh('offline');
      const { r } = cur();
      if (r === 'dl' || r === 'offline' || (['music', 'musiclib', 'album', 'playlist'].includes(r) && event.detail.kind === 'music')) {
        need('offline', loadOffline, 15000);
        render(true);
      }
    });
    window.addEventListener('pimedia:offline-mode-change', event => {
      const { r, p } = cur();
      if (!event.detail?.offline && S.on && (r === 'podcastshow' ||
          (r === 'podcasts' && selectedPageTab(r, p) !== 'downloads'))) refreshPodcastPage(false);
    });
    window.addEventListener('pimedia:auth-changed', () => {
      S.ui.podcastQuery = '';
      S.ui.podcastQueryRun = '';
      S.ui.podcastRefreshError = '';
      releasePodcastCovers(podcastDownloadCovers);
      podcastDownloadCovers = [];
      releasePodcastCovers(offlinePodcastCovers);
      offlinePodcastCovers = [];
      delete D.offline;
      for (const key of Object.keys(D).filter(key => key.startsWith('podcast-'))) delete D[key];
    });
    window.addEventListener('pimedia:auth-ready', () => {
      Object.keys(D).forEach(k => delete D[k]); S.stacks = {}; S.trail = []; S.tab = 'home'; sync();
      queueMicrotask(() => { if (S.on && (store('jam')?.open || new URLSearchParams(location.search).has('jam'))) openSheet('jammenu'); });
    });
  }
  if (window.Alpine && window.Alpine.store && window.Alpine.store('app')) start();
  else document.addEventListener('alpine:initialized', start);

  window.PiMediaPhone = { openNasStorageReview(message, id) { if (!S.on) return false; openSheet('nasreview', { message, id }); return true; }, sync, classic, offlineBookReader, toast, exitClassic, open: navTo, tab: switchTab, back, render, get state() { return S; } };
})();
