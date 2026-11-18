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
    youtube: '<rect x="3" y="5" width="18" height="14" rx="4"/><path d="m10 9 5 3-5 3z"/>',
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
    { tab: 'youtube', label: 'YouTube', icon: 'youtube' },
    { group: 'Library' },
    { tab: 'queue', label: 'Downloads', icon: 'queue', badge: () => store('queue')?.badgeCount },
    { tab: 'files', label: 'Files', icon: 'files', subs: '.filesPage .utilityDesktopV2Side nav' },
    { tab: 'offline', label: 'Offline', icon: 'offline' },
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

  function watchWorkspaceElement() {
    return document.querySelector('.torrentDesktopV3Workspace');
  }
  function watchWorkspace() {
    const element = watchWorkspaceElement();
    return element && window.Alpine?.$data(element);
  }
  function youtubeSidebar() { return read('hl_youtube_sidebar', '1') === '1'; }

  window.PiMediaGlass = {
    WALLPAPERS,
    MODES,
    get mode() { return mode; },
    openYouTube() { go('youtube', { direct: true }); },
    get youtubeSidebar() { return youtubeSidebar(); },
    setYouTubeSidebar(on) {
      write('hl_youtube_sidebar', on ? '1' : '0');
      refresh();
    },
    get wallpaper() { return wallpaper; },
    setMode(m) { if (!MODES.includes(m)) return; mode = m; write('hl_glass', m); applyMode(); refresh(); },
    get advanced() { return root.classList.contains('gs-advanced'); },
    setAdvanced(on) { write('hl_advanced', on ? '1' : '0'); root.classList.toggle('gs-advanced', !!on); refresh(); window.dispatchEvent(new CustomEvent('pimedia:advanced', { detail: !!on })); },
    setWallpaper(id) { if (!WALLPAPERS.some(([w]) => w === id)) return; wallpaper = id; write('hl_wallpaper', id); setScene(); },
  };

  /* ── Sidebar ────────────────────────────────────────────────────────── */
  let side, nav, lens, tabs, tabsInner, tabsLens, lastTab = null, raf = 0;
  const tabletSidebar = matchMedia('(max-width: 1023px)');
  const portrait = matchMedia('(orientation: portrait)');
  const nativePad = root.classList.contains('atrium-ipad');
  const sidebarPreference = () => nativePad
    ? (portrait.matches ? 'hl_sidebar_ipad_portrait' : 'hl_sidebar_ipad_landscape')
    : (tabletSidebar.matches ? 'hl_sidebar_tablet' : 'hl_sidebar_desktop');
  const sidebarCollapsed = () => read(sidebarPreference(), (nativePad ? portrait.matches || tabletSidebar.matches : tabletSidebar.matches) ? '1' : '0') === '1';

  function syncSidebar() {
    const collapsed = sidebarCollapsed();
    root.classList.toggle('gs-rail', collapsed);
    const toggle = side?.querySelector('.gsSideToggle');
    if (toggle) {
      const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-label', label);
      toggle.title = label;
    }
  }
  syncSidebar();

  function build() {
    const scene = document.createElement('div');
    scene.id = 'gsScene';
    scene.setAttribute('aria-hidden', 'true');
    scene.innerHTML = '<div class="gsSceneLayer"></div><div class="gsSceneLayer"></div><div class="gsSceneVeil"></div>';
    document.body.prepend(scene);
    setScene();

    side = document.createElement('aside');
    side.className = 'gsSide gsGlass';
    side.setAttribute('aria-label', 'Atrium');
    const items = APPS.map(a => {
      if (a.group) return `<div class="gsGroup">${esc(a.group)}</div>`;
      return `<button type="button" class="gsApp" data-tab="${a.tab}" title="${esc(a.label)}">${svg(a.icon)}<span class="gsLabel">${esc(a.label)}</span><span class="gsBadge" hidden></span></button>`
        + (a.subs ? `<div class="gsSubs" data-subs="${a.tab}"><div></div></div>` : '');
    }).join('');
    side.innerHTML = `
      <div class="gsSideHeader"><button type="button" class="gsBrand" data-go="activity" title="Home" aria-label="Atrium home"><img src="/img/atrium-logo.png?v=690" alt="" /><strong>Atrium</strong></button>
      <button type="button" class="gsSideToggle" aria-controls="gs-side-nav"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M9.5 5v14"/></svg></button></div>
      <button type="button" class="gsSearch" data-palette title="Search everything (⌘K)">${svg('search')}<span>Search everything</span><kbd>⌘K</kbd></button>
      <div class="gsScroll"><nav class="gsNav" id="gs-side-nav"><span class="gsLens is-gone"></span>${items}</nav></div>
      <div class="gsFoot">
        <button type="button" class="gsDock gsDockDl" data-go="queue" hidden>
          <span class="gsDockRow">${svg('queue')}<span class="gsDockText"><strong></strong><small></small></span><em></em></span>
          <span class="gsDockBar"><b></b></span>
        </button>
        <div class="gsDockPlayer" aria-hidden="true"></div>
        <button type="button" class="gsMe" data-account aria-label="Account"><span class="gsAvatar">U</span><div><strong>Account</strong><small>Profile &amp; sign out</small></div></button>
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
    window.addEventListener('pimedia:youtube-view', schedule);
    window.addEventListener('pimedia:offline-mode-change', schedule);
    const syncWidth = () => { syncSidebar(); schedule(); };
    tabletSidebar.addEventListener('change', syncWidth);
    if (nativePad) portrait.addEventListener('change', syncWidth);
    syncSidebar();
    document.addEventListener('keydown', onKey);

    // Sections live in each app's own sidebar; watch those for changes,
    // including x-text count updates (text nodes), so badges stay live.
    const sectionSources = APPS.map(app => app.subs).filter(Boolean).join(', ');
    new MutationObserver(records => {
      for (const r of records) {
        const t = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        if (t?.closest?.(sectionSources)) { schedule(); return; }
      }
    }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'style'], childList: true, characterData: true });
  }

  function app() { return store('app'); }
  function currentTab() {
    const active = app()?.activeTab || 'activity';
    if (active === 'torrent_cinema' && youtubeSidebar() && watchWorkspace()?.desktopTorrentSection === 'youtube') return 'youtube';
    return active;
  }

  function go(tab, { direct = false } = {}) {
    const a = app();
    if (!a) return;
    if (tab === 'settings') { a.openSettingsSection ? a.openSettingsSection('health') : a.showTab('settings'); return; }
    if (!direct && a.activeTab === 'settings' && a.closeSettingsPage) a.closeSettingsPage();
    const youtube = tab === 'youtube';
    a.showTab(youtube ? 'torrent_cinema' : tab);
    if (youtube || (tab === 'torrent_cinema' && youtubeSidebar() && watchWorkspace()?.desktopTorrentSection === 'youtube')) {
      watchWorkspace()?.setTorrentDesktopSection(youtube ? 'youtube' : 'home');
      schedule();
    }
  }

  let sidebarMotion;

  function toggleSidebar() {
    const update = () => {
      write(sidebarPreference(), sidebarCollapsed() ? '0' : '1');
      syncSidebar();
      refresh();
      if (tabletSidebar.matches) setTimeout(schedule, 440);
    };

    if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      update();
      return;
    }
    if (sidebarMotion) {
      sidebarMotion.skipTransition();
      sidebarMotion.updateCallbackDone.then(update, update);
      return;
    }

    // Capture only the sidebar. The live workspace stays opaque, and moves
    // using the difference between its old and final column positions.
    const page = Array.from(document.querySelectorAll('.app-main > .wrap')).find(node => node.getClientRects().length);
    const workspace = page && Array.from(page.querySelectorAll(
      '.homeDesktopV2Workspace, .torrentDesktopV3Workspace, .musicDesktopV2Workspace, .booksDesktopV2Workspace, .mangaDesktopV2 .torrentCinemaMain, .lk, .settingsContent'
    )).find(node => node.getClientRects().length);
    const surface = workspace || page;
    const before = surface?.getBoundingClientRect().left;
    root.classList.add('gs-sidebar-transition');
    sidebarMotion = document.startViewTransition(() => {
      update();
      if (!surface?.isConnected || before == null) return;
      const delta = before - surface.getBoundingClientRect().left;
      if (Math.abs(delta) >= 1) {
        surface.animate([{ translate: `${delta}px 0` }, { translate: 'none' }],
          { duration: 440, easing: 'cubic-bezier(.22,.8,.28,1)' });
      }
    });
    const finish = () => {
      sidebarMotion = null;
      root.classList.remove('gs-sidebar-transition');
    };
    sidebarMotion.finished.then(finish, finish);
  }

  function onSideClick(e) {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.classList.contains('gsSideToggle')) {
      toggleSidebar();
      return;
    }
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
    const list = APPS.filter(a => a.tab && (a.tab !== 'youtube' || youtubeSidebar()));
    const a = list[Number(e.key) - 1];
    if (a) { e.preventDefault(); go(a.tab); }
  }

  function readSubs(sel) {
    if (!sel) return [];
    const navs = document.querySelectorAll(sel);
    const out = [];
    navs.forEach(navEl => {
      navEl.querySelectorAll(':scope > button:not([class*="Brand"])').forEach(b => {
        if (b.style.display === 'none' || b.hidden || (b.hasAttribute('data-youtube-section') && youtubeSidebar())) return;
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
    if (container.dataset.sig === sig) {
      container.querySelectorAll('[data-sub]').forEach(b => origins.set(b, subs[Number(b.dataset.sub)].el));
      return;
    }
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
      if (b.dataset.tab === 'youtube') b.hidden = !youtubeSidebar();
      if (b.dataset.tab === 'files') b.hidden = !a.canAccessFiles;
      const isCur = b.dataset.tab === tab;
      b.classList.toggle('is-current', isCur);
      if (isCur) { current = b; b.setAttribute('aria-current', 'page'); } else b.removeAttribute('aria-current');
      const def = APPS.find(x => x.tab === b.dataset.tab);
      const badgeEl = b.querySelector('.gsBadge');
      let count = def?.badge ? def.badge() : 0;
      if (b.dataset.tab === 'activity') count = a?.alertCount || 0;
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
      box.classList.toggle('is-open', isCur && subs.length > 1 && !sidebarCollapsed());
      box.inert = sidebarCollapsed();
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
    const rail = window.innerWidth >= 761 && tabletSidebar.matches && sidebarCollapsed();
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
    const items = [['torrent', q?.torrentItems], ['music', q?.musicItems], ['video', q?.ytItems]]
      .flatMap(([kind, rows]) => (rows || []).filter(item => !item.archived && ['active', 'queued'].includes(q.phaseOf(item, kind))));
    const count = Number(q?.activeCount || 0) || items.length;
    dock.hidden = !count;
    if (!count) return;
    const lead = items.find(i => ['downloading', 'processing'].includes(String(i.status || '').toLowerCase())) || items[0];
    const pct = Math.max(0, Math.min(100, Math.round(Number(lead?.progress ?? lead?.downloadPercent ?? 0))));
    dock.querySelector('strong').textContent = `${count} downloading`;
    dock.querySelector('small').textContent = lead ? (lead.display_title || lead.title || lead.name || '') : 'Music and video requests';
    dock.querySelector('em').textContent = lead ? `${pct}%` : '';
    dock.title = lead ? `${count} downloading · ${pct}% · ${lead.display_title || lead.title || lead.name || 'Download'}` : `${count} downloading`;
    dock.setAttribute('aria-label', dock.title);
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
    const youtube = tab === 'youtube' && !app()?.offlineMode
      ? watchWorkspaceElement()?.querySelector('pm-youtube[workspace]') : null;
    const wide = window.innerWidth >= (youtube || (tab === 'youtube' && app()?.offlineMode) ? 761 : 1024);
    const header = wide && tab !== 'settings' ? currentHeader() : null;
    if (topHeader && topHeader !== header) {
      topHeader.classList.remove('gsTopBar', 'gsYouTubeTopBar');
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
      const warm = event => {
        const tab = event.target.closest('[data-sub]');
        const original = tab && origins.get(tab);
        if (original?.dataset.view === 'subscriptions') {
          original.getRootNode().host?.warmSubscriptions?.();
        }
      };
      topTabs.addEventListener('pointerover', warm);
      topTabs.addEventListener('focusin', warm);
      topTabs.addEventListener('pointerdown', warm, { passive: true });
      const first = header.firstElementChild;
      first.after(topTitle, topTabs);
    }
    header.classList.toggle('gsYouTubeTopBar', !!youtube);
    youtube?.toggleAttribute('navbar-tabs', true);
    if (!youtube) watchWorkspaceElement()?.querySelector('pm-youtube[workspace]')?.removeAttribute('navbar-tabs');
    topTitle.textContent = def?.label || '';
    const list = youtube ? Array.from(youtube.shadowRoot.querySelectorAll('.segments button'), el => ({
      el, label: el.textContent, on: el.getAttribute('aria-pressed') === 'true',
    })) : subs.length > 1 ? subs : [];
    topTabs.setAttribute('aria-label', youtube ? 'YouTube views' : 'Sections');
    paintSubs(topTabs, list, 'top');
    topTabs.hidden = !list.length;
  }

  /* ── App switcher: the four-squares button on every page ────────────
   * One glass popover shared by every app (it replaces the per-page
   * "Go somewhere else" sheets). Desktop and tablet: anchored under the
   * button like the settings popover. Phone: a bottom sheet. */
  const SWITCH = [
    { group: 'Media' },
    { tab: 'activity', label: 'Home', icon: 'home', tint: '#0a84ff', note: () => { const n = app()?.alertCount || 0; return n ? `${n} alert${n === 1 ? '' : 's'}` : 'Overview and activity'; } },
    { tab: 'torrent_cinema', label: 'Watch', icon: 'watch', tint: '#ff453a', note: () => 'Movies and TV' },
    { tab: 'music_cinema', label: 'Music', icon: 'music', tint: '#ff375f', note: () => 'Songs and requests' },
    { tab: 'books', label: 'Books', icon: 'books', tint: '#ff9f0a', note: () => 'Ebooks and reading' },
    { tab: 'audiobooks', label: 'Audiobooks', icon: 'audiobooks', tint: '#ff7a1a', note: () => 'Audiobookshelf' },
    { tab: 'manga_cinema', label: 'Manga', icon: 'manga', tint: '#bf5af2', note: () => 'Your series' },
    { group: 'Library' },
    { tab: 'queue', label: 'Downloads', icon: 'queue', tint: '#30d158', note: () => { const q = store('queue'); const r = Number(q?.reviewCount || 0); const n = Number(q?.activeCount || 0); return r ? `${r} need${r === 1 ? 's' : ''} review` : (n ? `${n} in progress` : 'Nothing moving'); } },
    { tab: 'files', label: 'Files', icon: 'files', tint: '#64d2ff', note: () => 'Server folders' },
    { tab: 'offline', label: 'Offline', icon: 'offline', tint: '#5e5ce6', note: () => 'On this device' },
    { tab: 'workout', label: 'Workout', icon: 'workout', tint: '#ff6482', note: () => 'Opens OctaRep' },
  ];
  I.workout = '<path d="M20.8 5.8a5.4 5.4 0 0 0-7.7 0L12 7l-1.1-1.2a5.4 5.4 0 0 0-7.7 7.6L12 22l8.8-8.6a5.4 5.4 0 0 0 0-7.6Z"/><path d="M6.5 12h3l1.2-2.5 2.1 5 1.2-2.5h3.5"/>';
  I.audiobooks = '<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><path d="M4 13h3v7H6a2 2 0 0 1-2-2Zm16 0h-3v7h1a2 2 0 0 0 2-2Z"/>';
  I.close = '<path d="M18 6 6 18M6 6l12 12"/>';

  let sw = null, swAnchor = null, swOpen = false, swReturn = null;

  function buildSwitcher() {
    sw = document.createElement('div');
    sw.className = 'gsSwitchLayer';
    sw.hidden = true;
    sw.innerHTML = `
      <section class="gsSwitch" role="dialog" aria-modal="true" aria-labelledby="gsSwitchTitle">
        <span class="gsSwitchGrab" aria-hidden="true"></span>
        <header class="gsQHead gsSwitchHead">
          <span class="gsSwitchLogo"><img src="/img/atrium-logo.png?v=690" alt="" /></span>
          <span><strong id="gsSwitchTitle">Go somewhere else</strong><small>Switch apps without losing your place.</small></span>
          <button type="button" class="gsQClose" data-close aria-label="Close">${svg('close')}</button>
        </header>
        <div class="gsSwitchBody"></div>
        <footer class="gsQFoot gsSwitchFoot">
          <button type="button" class="gsQAll" data-search>${svg('search')}<span>Search everything</span><kbd>⌘K</kbd></button>
          <button type="button" class="gsSwitchSet" data-go="settings">${svg('settings')}<span>Settings</span></button>
        </footer>
      </section>`;
    document.body.append(sw);
    sw.addEventListener('click', (e) => {
      if (e.target === sw) { closeSwitcher(); return; }
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.close !== undefined) { closeSwitcher(); return; }
      if (b.dataset.search !== undefined) { closeSwitcher(false); store('palette')?.toggle?.(); return; }
      if (b.dataset.go) visit(b.dataset.go);
    });
    sw.addEventListener('keydown', onSwitchKey);
  }

  function paintSwitcher() {
    const tab = currentTab();
    let n = 0;
    const html = [];
    let open = false;
    for (const a of SWITCH) {
      if (a.tab === 'files' && !app()?.canAccessFiles) continue;
      if (a.group) {
        if (open) html.push('</div>');
        html.push(`<p class="gsQLabel">${esc(a.group)}</p><div class="gsSwitchGrid">`);
        open = true;
        continue;
      }
      const here = a.tab === 'audiobooks' ? (tab === 'books' && audioOpen()) : (a.tab === tab && !(tab === 'books' && audioOpen()));
      const key = APPS.filter(x => x.tab).findIndex(x => x.tab === a.tab) + 1;
      n++;
      html.push(`<button type="button" class="gsSwitchApp${here ? ' is-here' : ''}" data-go="${a.tab}" style="--tint:${a.tint}"${here ? ' aria-current="page"' : ''}>`
        + `<i>${svg(a.icon)}</i><span><strong>${esc(a.label)}</strong><small>${esc(here ? 'You are here' : a.note())}</small></span>`
        + (window.innerWidth >= 1024 && key > 0 ? `<kbd>${key}</kbd>` : '') + '</button>');
    }
    if (open) html.push('</div>');
    sw.querySelector('.gsSwitchBody').innerHTML = html.join('');
  }

  function placeSwitcher() {
    const panel = sw.querySelector('.gsSwitch');
    if (window.innerWidth < 761 || !swAnchor || !swAnchor.isConnected) {
      panel.style.left = panel.style.top = '';
      sw.classList.toggle('is-sheet', window.innerWidth < 761);
      return;
    }
    sw.classList.remove('is-sheet');
    const r = swAnchor.getBoundingClientRect();
    const w = Math.min(440, window.innerWidth - 24);
    const left = Math.max(12, Math.min(r.right - w, window.innerWidth - w - 12));
    panel.style.left = `${left}px`;
    panel.style.top = `${Math.round(r.bottom + 10)}px`;
    panel.style.transformOrigin = `${Math.round(r.left + r.width / 2 - left)}px top`;
  }

  function openSwitcher(anchor) {
    if (!sw) buildSwitcher();
    swAnchor = anchor && anchor.getBoundingClientRect ? anchor : null;
    swReturn = document.activeElement;
    paintSwitcher();
    sw.hidden = false;
    placeSwitcher();
    swOpen = true;
    requestAnimationFrame(() => {
      sw.classList.add('is-open');
      (sw.querySelector('.gsSwitchApp.is-here') || sw.querySelector('.gsSwitchApp'))?.focus({ preventScroll: true });
    });
  }

  function closeSwitcher(restoreFocus = true) {
    if (!sw || !swOpen) return;
    swOpen = false;
    sw.classList.remove('is-open');
    const done = () => { if (!swOpen) sw.hidden = true; };
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduce) done(); else setTimeout(done, 220);
    if (restoreFocus && swReturn?.focus) swReturn.focus({ preventScroll: true });
  }

  function visit(tab) {
    closeSwitcher(false);
    const a = app();
    if (!a) return;
    if (tab === 'workout') { a.openWorkoutApp?.(); return; }
    if (tab === 'audiobooks') { openAudiobooks(); return; }
    if (tab === 'books' && currentTab() === 'books' && audioOpen()) { booksData()?.setSection?.('library'); return; }
    if (tab === currentTab() && tab !== 'settings') return;
    go(tab);
  }

  function booksData() {
    const el = document.querySelector('.booksDesktopV2Side');
    try { return el && window.Alpine?.$data ? Alpine.$data(el) : null; } catch { return null; }
  }
  function audioOpen() { return booksData()?.section === 'audio'; }
  function openAudiobooks() {
    if (currentTab() !== 'books') go('books');
    const set = () => {
      const d = booksData();
      if (!d) return;
      if (window.innerWidth < 761 && d.setBookMobileSection) d.setBookMobileSection('audio');
      else d.setSection?.('audio');
    };
    window.Alpine?.nextTick ? Alpine.nextTick(set) : setTimeout(set, 0);
  }

  function onSwitchKey(e) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSwitcher(); return; }
    if (/^[1-9]$/.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const a = APPS.filter(x => x.tab)[Number(e.key) - 1];
      if (a) { e.preventDefault(); visit(a.tab); }
      return;
    }
    const items = [...sw.querySelectorAll('.gsSwitchApp')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 2, ArrowUp: -2 }[e.key];
    if (!step) return;
    e.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, i + step))].focus();
  }

  window.addEventListener('resize', () => { if (swOpen) placeSwitcher(); }, { passive: true });

  PiMediaGlass.openSwitcher = openSwitcher;
  PiMediaGlass.closeSwitcher = closeSwitcher;

  function start() {
    build();
    const wait = () => {
      if (!window.Alpine || !store('app')) { setTimeout(wait, 50); return; }
      Alpine.effect(() => {
        // Touch the reactive values the sidebar shows so it repaints on change.
        const a = store('app');
        void a.activeTab; void a.authed; void a.alertCount; void a.user;
        if (swOpen) paintSwitcher();
        void store('queue')?.badgeCount;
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
