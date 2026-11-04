/* PiMedia liquid glass shell.
 *
 * Adds the scenic backdrop and one glass sidebar that every app shares on
 * tablets, laptops and desktops. The sidebar does not own any navigation
 * state: each app's section list is read from that app's own (now hidden)
 * sidebar, and clicking a section clicks the original button, so every
 * existing Alpine handler keeps working unchanged.
 *
 * Appearance is stored in localStorage:
 *   hl_glass      'soft' (default) | 'vivid'   (glass is the only look)
 *   hl_wallpaper  'coastal-daylight' | 'alpine-morning' | 'fjord-sunrise' | 'redwood-light'
 */
(function () {
  'use strict';

  const WALLPAPERS = [
    ['coastal-daylight', 'Coastal daylight'],
    ['alpine-morning', 'Alpine morning'],
    ['fjord-sunrise', 'Fjord sunrise'],
    ['redwood-light', 'Redwood light'],
  ];
  const MODES = ['soft', 'vivid'];

  const read = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  const I = {
    home: '<path d="m3.5 11 8.5-7.5 8.5 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6"/>',
    watch: '<rect x="3" y="4" width="18" height="14" rx="3"/><path d="m10 8.5 5 2.5-5 2.5Z"/><path d="M8 21h8"/>',
    music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
    books: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H11v16H6.5A2.5 2.5 0 0 0 4 21.5ZM20 5.5A2.5 2.5 0 0 0 17.5 3H13v16h4.5a2.5 2.5 0 0 1 2.5 2.5Z"/>',
    manga: '<rect x="3.5" y="3" width="7" height="18" rx="2"/><rect x="13.5" y="3" width="7" height="18" rx="2"/>',
    queue: '<path d="M12 3v11m0 0-4-4m4 4 4-4M5 19h14"/>',
    files: '<path d="M3 7h7l2-3h9v16H3Z"/><path d="M3 9h18"/>',
    offline: '<path d="M4 15.5a4.5 4.5 0 0 1 1.6-8.7A6 6 0 0 1 17.4 8 4 4 0 0 1 20 15.3"/><path d="M12 11v9m0 0-3-3m3 3 3-3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.4 1A8 8 0 0 0 15 6l-.3-2.6h-4L10.5 6A8 8 0 0 0 9 7.1l-2.4-1-2 3.4L6.7 11a7 7 0 0 0 0 2l-2.1 1.5 2 3.4 2.4-1A8 8 0 0 0 10.5 18l.2 2.6h4L15 18a8 8 0 0 0 1.5-1.1l2.4 1 2-3.4-2-1.5a7 7 0 0 0 .1-1Z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m16 16 4 4"/>',
  };
  const svg = (name) => `<svg viewBox="0 0 24 24" aria-hidden="true">${I[name] || ''}</svg>`;

  // Order matches the number keys 1–9.
  const APPS = [
    { group: 'Media' },
    { tab: 'activity', label: 'Home', icon: 'home', subs: '.homeDesktopV2Side nav' },
    { tab: 'torrent_cinema', label: 'Watch', icon: 'watch', subs: '.torrentDesktopV3Side nav' },
    { tab: 'music_cinema', label: 'Music', icon: 'music', subs: '.musicDesktopV2Side nav' },
    { tab: 'books', label: 'Books', icon: 'books', subs: '.booksDesktopV2Side nav' },
    { tab: 'manga_cinema', label: 'Manga', icon: 'manga', subs: '.mangaDesktopV2Side nav' },
    { group: 'Library' },
    { tab: 'queue', label: 'Downloads', icon: 'queue', badge: () => store('queue')?.activeCount },
    { tab: 'files', label: 'Files', icon: 'files', subs: '.filesPage .utilityDesktopV2Side nav' },
    { tab: 'offline', label: 'Offline', icon: 'offline', subs: '.offlinePage .utilityDesktopV2Side nav' },
    { tab: 'settings', label: 'Settings', icon: 'settings', subs: '.settingsPageOverlay .settingsSidebar' },
  ];

  const store = (name) => { try { return window.Alpine?.store(name); } catch { return null; } };
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const visible = (el) => !!el && getComputedStyle(el).display !== 'none' && !el.hidden;

  /* ── Appearance ─────────────────────────────────────────────────────── */
  const root = document.documentElement;
  let mode = MODES.includes(read('hl_glass', 'soft')) ? read('hl_glass', 'soft') : 'soft';
  let wallpaper = read('hl_wallpaper', 'fjord-sunrise');
  if (!WALLPAPERS.some(([id]) => id === wallpaper)) wallpaper = WALLPAPERS[0][0];

  function applyMode() {
    root.classList.add('gs-glass');
    root.classList.toggle('gs-soft', mode === 'soft');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', '#1b2a35');
  }
  applyMode();

  let sceneIdx = 0, sceneSrc = '';
  function setScene() {
    const scene = document.getElementById('gsScene');
    if (!scene) return;
    const src = `/img/glass/wp-${wallpaper}.jpg`;
    if (src === sceneSrc) return;
    sceneSrc = src;
    // The manga reader paints a blurred, dimmed copy of the wallpaper.
    document.documentElement.style.setProperty('--gs-wallpaper-url', `url("${src}")`);
    const layers = scene.querySelectorAll('.gsSceneLayer');
    const next = layers[sceneIdx = 1 - sceneIdx], prev = layers[1 - sceneIdx];
    const img = new Image();
    img.onload = () => { next.style.backgroundImage = `url("${src}")`; next.classList.add('is-on'); prev.classList.remove('is-on'); };
    img.src = src;
  }

  window.PiMediaGlass = {
    WALLPAPERS,
    MODES,
    get mode() { return mode; },
    get wallpaper() { return wallpaper; },
    setMode(m) { if (!MODES.includes(m)) return; mode = m; write('hl_glass', m); applyMode(); refresh(); },
    get advanced() { return root.classList.contains('gs-advanced'); },
    setAdvanced(on) { write('hl_advanced', on ? '1' : '0'); root.classList.toggle('gs-advanced', !!on); refresh(); window.dispatchEvent(new CustomEvent('pimedia:advanced', { detail: !!on })); },
    setWallpaper(id) { if (!WALLPAPERS.some(([w]) => w === id)) return; wallpaper = id; write('hl_wallpaper', id); setScene(); },
  };

  /* ── Sidebar ────────────────────────────────────────────────────────── */
  let side, nav, lens, tabs, tabsInner, tabsLens, lastTab = null, raf = 0;

  function build() {
    const scene = document.createElement('div');
    scene.id = 'gsScene';
    scene.setAttribute('aria-hidden', 'true');
    scene.innerHTML = '<div class="gsSceneLayer"></div><div class="gsSceneLayer"></div><div class="gsSceneVeil"></div>';
    document.body.prepend(scene);
    setScene();

    side = document.createElement('aside');
    side.className = 'gsSide gsGlass';
    side.setAttribute('aria-label', 'PiMedia');
    const items = APPS.map(a => {
      if (a.group) return `<div class="gsGroup">${esc(a.group)}</div>`;
      return `<button type="button" class="gsApp" data-tab="${a.tab}" title="${esc(a.label)}">${svg(a.icon)}<span class="gsLabel">${esc(a.label)}</span><span class="gsBadge" hidden></span></button>`
        + (a.subs ? `<div class="gsSubs" data-subs="${a.tab}"><div></div></div>` : '');
    }).join('');
    side.innerHTML = `
      <button type="button" class="gsBrand" data-go="activity" title="Home"><img src="/img/logo.svg" alt="" /><div><strong>PiMedia</strong><small>Home server</small></div></button>
      <button type="button" class="gsSearch" data-palette title="Search everything (⌘K)">${svg('search')}<span>Search everything</span><kbd>⌘K</kbd></button>
      <div class="gsScroll"><nav class="gsNav"><span class="gsLens is-gone"></span>${items}</nav></div>
      <div class="gsFoot">
        <button type="button" class="gsDock gsDockDl" data-go="queue" hidden>
          <span class="gsDockRow">${svg('queue')}<span class="gsDockText"><strong></strong><small></small></span><em></em></span>
          <span class="gsDockBar"><b></b></span>
        </button>
        <div class="gsDockPlayer" aria-hidden="true"></div>
        <button type="button" class="gsMe" data-account><span class="gsAvatar">U</span><div><strong>Account</strong><small>Profile &amp; sign out</small></div></button>
      </div>`;
    document.body.append(side);
    nav = side.querySelector('.gsNav');
    lens = side.querySelector('.gsLens');

    tabs = document.createElement('div');
    tabs.className = 'gsTabs';
    tabs.innerHTML = '<div class="gsTabsInner gsGlass"><span class="gsLens is-gone"></span></div>';
    document.body.append(tabs);
    tabsInner = tabs.firstElementChild;
    tabsLens = tabsInner.firstElementChild;

    side.addEventListener('click', onSideClick);
    tabsInner.addEventListener('click', onSubClick);
    window.addEventListener('resize', schedule, { passive: true });
    document.addEventListener('keydown', onKey);

    // Sections live in each app's own sidebar; watch those for changes,
    // including x-text count updates (text nodes), so badges stay live.
    new MutationObserver(records => {
      for (const r of records) {
        const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (t?.closest && !t.closest('.gsSide, .gsTabs, .gsTopTabs') && t.closest('aside, nav, .settingsSidebar')) { schedule(); return; }
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'], childList: true, characterData: true });
  }

  function app() { return store('app'); }
  function currentTab() { return app()?.activeTab || 'activity'; }

  function go(tab) {
    const a = app();
    if (!a) return;
    if (tab === 'settings') { a.openSettingsSection ? a.openSettingsSection('health') : a.showTab('settings'); return; }
    if (a.activeTab === 'settings' && a.closeSettingsPage) a.closeSettingsPage();
    a.showTab(tab);
  }

  function onSideClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.palette !== undefined) { store('palette')?.toggle?.(); return; }
    if (t.dataset.account !== undefined) { app()?.openSettingsSection?.('account'); return; }
    if (t.dataset.go) { go(t.dataset.go); return; }
    if (t.classList.contains('gsApp')) { go(t.dataset.tab); return; }
    onSubClick(e);
  }

  // Each mirrored section keeps a reference to the button it stands for.
  const origins = new WeakMap();
  function onSubClick(e) {
    const t = e.target.closest('[data-sub]');
    if (!t) return;
    const orig = origins.get(t);
    if (orig && orig.isConnected) orig.click();
    schedule();
  }

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const el = document.activeElement;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (!/^[1-9]$/.test(e.key) || window.innerWidth < 761) return;
    if (document.querySelector('.paletteBackdrop[style*="display: flex"], .modal.open')) return;
    const list = APPS.filter(a => a.tab);
    const a = list[Number(e.key) - 1];
    if (a) { e.preventDefault(); go(a.tab); }
  }

  function readSubs(sel) {
    if (!sel) return [];
    const navs = document.querySelectorAll(sel);
    const out = [];
    navs.forEach(navEl => {
      navEl.querySelectorAll(':scope > button:not([class*="Brand"])').forEach(b => {
        if (b.style.display === 'none' || b.hidden) return;
        if (b.classList.contains('gsAdv') && !root.classList.contains('gs-advanced')) return;
        const strong = b.querySelector('strong');
        const span = b.querySelector(':scope > span:not(:has(svg))') || null;
        const label = (strong?.textContent || span?.textContent || b.textContent || '').trim();
        if (!label) return;
        const badgeEl = b.querySelector(':scope > i');
        const badge = badgeEl && visible(badgeEl) ? badgeEl.textContent.trim() : '';
        // Only an <i> that shows when non-zero is something to act on. One
        // that is always shown is a library total; leave it off the sidebar.
        const total = !!badgeEl && !badgeEl.hasAttribute('x-show');
        out.push({ el: b, label, badge: badge && badge !== '0' && !total ? badge : '', on: b.classList.contains('active') });
      });
    });
    return out;
  }

  function schedule() {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; refresh(); });
  }

  function paintSubs(container, subs, kind) {
    const sig = subs.map(s => `${s.label}|${s.badge}|${s.on ? 1 : 0}`).join('~');
    if (container.dataset.sig === sig) return;
    container.dataset.sig = sig;
    const keep = kind === 'tabs' ? container.querySelector('.gsLens') : null;
    container.innerHTML = subs.map((s, i) => kind === 'top'
      ? `<button type="button" role="tab" data-sub="${i}" aria-selected="${s.on}" class="${s.on ? 'is-on' : ''}">${esc(s.label)}${s.badge ? `<i>${esc(s.badge)}</i>` : ''}</button>`
      : kind === 'tabs'
      ? `<button type="button" data-sub="${i}" class="${s.on ? 'is-on' : ''}">${esc(s.label)}</button>`
      : `<button type="button" class="gsSub ${s.on ? 'is-on' : ''}" data-sub="${i}"><span class="gsLabel">${esc(s.label)}</span>${s.badge ? `<span class="gsBadge">${esc(s.badge)}</span>` : ''}</button>`).join('');
    if (keep) container.prepend(keep);
    container.querySelectorAll('[data-sub]').forEach(b => origins.set(b, subs[Number(b.dataset.sub)].el));
  }

  function placeLens(lensEl, target, horizontal) {
    if (!target) { lensEl.classList.add('is-gone'); return; }
    const moved = lensEl.dataset.at && lensEl.dataset.at !== target.dataset.tab + (target.dataset.sub || '');
    lensEl.dataset.at = target.dataset.tab + (target.dataset.sub || '');
    lensEl.classList.remove('is-gone');
    if (horizontal) {
      lensEl.style.width = `${target.offsetWidth}px`;
      lensEl.style.transform = `translateX(${target.offsetLeft}px)`;
    } else {
      lensEl.style.height = `${target.offsetHeight}px`;
      lensEl.style.transform = `translateY(${target.offsetTop}px)`;
    }
    if (moved) { lensEl.classList.remove('is-moving'); void lensEl.offsetWidth; lensEl.classList.add('is-moving'); }
  }

  function refresh() {
    if (!side) return;
    const tab = currentTab();
    const a = app();
    const authed = !!a?.authed;
    side.hidden = !authed;
    tabs.hidden = side.hidden;
    if (side.hidden) return;

    let current = null;
    side.querySelectorAll('.gsApp').forEach(b => {
      const isCur = b.dataset.tab === tab;
      b.classList.toggle('is-current', isCur);
      if (isCur) { current = b; b.setAttribute('aria-current', 'page'); } else b.removeAttribute('aria-current');
      const def = APPS.find(x => x.tab === b.dataset.tab);
      const badgeEl = b.querySelector('.gsBadge');
      let count = def?.badge ? def.badge() : 0;
      if (b.dataset.tab === 'activity') count = a?.attentionCount || 0;
      badgeEl.hidden = !count;
      badgeEl.textContent = count > 99 ? '99+' : String(count || '');
    });

    let curSubs = [];
    side.querySelectorAll('.gsSubs').forEach(box => {
      const isCur = box.dataset.subs === tab;
      const def = APPS.find(x => x.tab === box.dataset.subs);
      const subs = isCur ? readSubs(def.subs) : [];
      if (isCur) curSubs = subs;
      paintSubs(box.firstElementChild, subs, 'side');
      box.classList.toggle('is-open', isCur && subs.length > 1);
    });

    // The lens follows the current app row; wait for the sections to open first.
    placeLens(lens, current, false);
    if (lastTab !== tab) { lastTab = tab; setTimeout(() => placeLens(lens, current, false), 440); setTimeout(schedule, 120); setTimeout(schedule, 600); }

    paintDock();
    paintTopBar(tab, curSubs);

    const user = a?.user || {};
    const name = user.display_name || user.username || user.sub || 'Account';
    const me = side.querySelector('.gsMe');
    me.querySelector('strong').textContent = name;
    me.querySelector('.gsAvatar').textContent = String(name).slice(0, 1).toUpperCase();

    // Tablet: sections become a floating segmented strip.
    const rail = window.innerWidth >= 761 && window.innerWidth <= 1023;
    const showTabs = rail && curSubs.length > 1 && tab !== 'settings';
    tabs.classList.toggle('is-on', showTabs);
    document.body.classList.toggle('gs-has-tabs', showTabs);
    paintSubs(tabsInner, curSubs, 'tabs');
    if (rail) placeLens(tabsLens, tabsInner.querySelector('.is-on'), true);
  }

  /* ── Sidebar dock: active downloads at a glance ───────────────────── */
  function paintDock() {
    const dock = side.querySelector('.gsDockDl');
    const q = store('queue');
    const items = (q?.torrentItems || []).filter(i => ['queued', 'downloading', 'processing', 'finalising', 'moving'].includes(String(i.status || '').toLowerCase()));
    const count = Number(q?.activeCount || 0) || items.length;
    dock.hidden = !count;
    if (!count) return;
    const lead = items.find(i => String(i.status || '').toLowerCase() === 'downloading') || items[0];
    const pct = Math.max(0, Math.min(100, Math.round(Number(lead?.progress ?? lead?.downloadPercent ?? 0))));
    dock.querySelector('strong').textContent = `${count} downloading`;
    dock.querySelector('small').textContent = lead ? (lead.display_title || lead.title || lead.name || '') : 'Music and video requests';
    dock.querySelector('em').textContent = lead ? `${pct}%` : '';
    dock.querySelector('.gsDockBar b').style.width = `${lead ? pct : 0}%`;
    dock.querySelector('.gsDockBar').hidden = !lead;
  }

  /* ── Desktop top bar: app name + section tabs live on the page ──────── */
  let topTabs = null, topTitle = null, topHeader = null;
  function currentHeader() {
    const heads = document.querySelectorAll('header[class*="DesktopV"], header.utilityDesktopV2Top');
    for (const h of heads) {
      // offsetParent is null inside fixed pages (Files, Offline), so test the box.
      const r = h.getBoundingClientRect();
      if (r.width > 300 && r.height > 0 && getComputedStyle(h).visibility !== 'hidden') return h;
    }
    return null;
  }
  function paintTopBar(tab, subs) {
    const wide = window.innerWidth >= 1024;
    const header = wide && tab !== 'settings' ? currentHeader() : null;
    if (topHeader && topHeader !== header) {
      topHeader.classList.remove('gsTopBar');
      topTitle?.remove(); topTabs?.remove();
      topTitle = topTabs = null;
    }
    topHeader = header;
    if (!header) return;
    const def = APPS.find(x => x.tab === tab);
    if (!topTitle) {
      header.classList.add('gsTopBar');
      topTitle = document.createElement('h1');
      topTitle.className = 'gsTopTitle';
      topTabs = document.createElement('div');
      topTabs.className = 'gsTopTabs';
      topTabs.setAttribute('role', 'tablist');
      topTabs.addEventListener('click', onSubClick);
      const first = header.firstElementChild;
      first.after(topTitle, topTabs);
    }
    topTitle.textContent = def?.label || '';
    const list = subs.length > 1 ? subs : [];
    paintSubs(topTabs, list, 'top');
    topTabs.hidden = !list.length;
  }

  function start() {
    build();
    const wait = () => {
      if (!window.Alpine || !store('app')) { setTimeout(wait, 50); return; }
      Alpine.effect(() => {
        // Touch the reactive values the sidebar shows so it repaints on change.
        const a = store('app');
        void a.activeTab; void a.authed; void a.attentionCount; void a.user;
        void store('queue')?.activeCount;
        (store('queue')?.torrentItems || []).forEach(i => { void i.progress; void i.status; });
        schedule();
      });
    };
    document.addEventListener('alpine:initialized', wait, { once: true });
    if (window.Alpine?.version) wait();
  }

  // On desktop each page scrolls inside its own workspace (so the top bar can
  // stay pinned the same way everywhere). Code that scrolls the window to the
  // top also scrolls whichever workspace is showing.
  const PAGE_SCROLLERS = '.musicDesktopV2Workspace, .booksDesktopV2Workspace, .homeDesktopV2Workspace, .torrentDesktopV3Workspace, .mangaDesktopV2 .torrentCinemaMain';
  const nativeScrollTo = window.scrollTo.bind(window);
  window.scrollTo = function scrollTo(a, b) {
    nativeScrollTo(a, b);
    const top = (a && typeof a === 'object') ? a.top : b;
    if (typeof top !== 'number') return;
    document.querySelectorAll(PAGE_SCROLLERS).forEach((el) => {
      if (el.getClientRects().length && el.scrollHeight > el.clientHeight) el.scrollTop = top;
    });
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();
