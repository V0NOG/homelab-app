// Back that returns to the page you were actually on (desktop and tablet).
//
// Each app page keeps its own state (Watch's section and open title, a music
// detail, a manga series, a Files folder...). Before this, Back only knew about
// tab switches plus each page's private section list, so it often landed on
// the wrong page, and the browser/mouse/Android Back key left PiMedia because
// nothing was ever added to browser history.
//
// This watches "where am I" (the tab plus the few fields that decide which
// page shows) and records one step each time it changes. Changes that follow
// one click within a moment (a tab switch, then the title opening) count as a
// single step. Back puts the previous step's fields back; every step is also a
// browser history entry, so the browser buttons walk the same list.
//
// The compact mobile layout has its own history, so this stays off there.
(() => {
  const pageData = (sel) => {
    const el = sel && document.querySelector(sel);
    try { return el ? Alpine.$data(el) : null; } catch { return null; }
  };
  const idOf = (x) => (x && (x.id || x.rel || x.path || x.source_id || x.title || x.mediaTitle)) || '';
  const quiet = (v, fn) => {
    const was = v._suppressSectionHistory;
    v._suppressSectionHistory = true;
    try { fn(); } finally { v._suppressSectionHistory = was; }
  };

  // Per page: which element holds it, what to remember, its key, and how to
  // put it back. Pages without an entry are remembered by tab only.
  const PAGES = {
    torrent_cinema: {
      sel: '.torrentCinemaPage',
      get(v) {
        const w = pageData('.torrentCinemaPage .pmWatch');
        const detail = v.section === 'detail' || v.cinemaSection === 'detail' || v.desktopTorrentSection === 'detail';
        return {
          ds: v.desktopTorrentSection, sec: v.section, cs: v.cinemaSection, ms: v.mobileTorrentSection,
          ret: v.desktopTorrentDetailReturn, prev: v._torrentDesktopPrevSection, direct: !!v.directTorrentMode,
          sel: detail ? v.selectedTorrent : null, wt: w ? w.wTitle : null,
        };
      },
      key: (s) => [s.ds, s.sec, s.cs, s.ms, s.direct ? 1 : 0, s.sel ? (s.sel.mediaTitle || s.sel.title || '') : '', s.wt ? idOf(s.wt.item) : ''].join('|'),
      set(v, s) {
        v.selectedTorrent = s.sel || (s.sec === 'detail' ? v.selectedTorrent : null);
        v.section = s.sec;
        v.cinemaSection = s.cs;
        v.mobileTorrentSection = s.ms;
        v.desktopTorrentDetailReturn = s.ret;
        v._torrentDesktopPrevSection = s.prev;
        v.directTorrentMode = s.direct;
        v.desktopTorrentSearchSelected = null;
        v.torrentSeedOpen = false;
        v.desktopTorrentSection = s.ds;
        // The Watch home clears its open title when the section changes, so
        // put the title back once that has run.
        setTimeout(() => {
          const w = pageData('.torrentCinemaPage .pmWatch');
          if (w) w.wTitle = s.wt || null;
        }, 40);
      },
    },
    music_cinema: {
      sel: '.musicCinemaPage',
      get: (v) => ({ sec: v.section, sel: v.section === 'detail' ? v.selected : null, album: v.musicAlbum || null, pane: v.libraryMobilePane,
        podcast: v.section === 'podcasts' ? v.podcast?.episodeDetail : null }),
      key: (s) => [s.sec, idOf(s.sel), s.album ? idOf(s.album) || 'album' : '', s.pane, s.podcast ? `${s.podcast.show.id}:${s.podcast.episode.id}` : ''].join('|'),
      set(v, s) {
        if (v.section !== s.sec) quiet(v, () => v.setSection(s.sec));
        if (s.sel) v.selected = s.sel;
        v.libraryMobilePane = s.pane;
        v.musicAlbum = s.album;
        if (v.podcast) v.podcast.episodeDetail = s.podcast || null;
      },
    },
    manga_cinema: {
      sel: '.mangaCinemaPage',
      // The reader isn't a step of its own: Back from it goes where you were.
      skip: (s) => s.sec === 'reader',
      get: (v) => ({ sec: v.section, sel: v.section === 'detail' ? v.selected : null }),
      key: (s) => [s.sec, idOf(s.sel)].join('|'),
      set(v, s) {
        if (v.section === 'reader' && typeof v.backToChapterList === 'function') {
          v.backToChapterList();
        }
        if (s.sel && idOf(v.selected) !== idOf(s.sel) && typeof v.openSeries === 'function') quiet(v, () => v.openSeries(s.sel));
        else if (v.section !== s.sec) quiet(v, () => v.setSection(s.sec));
      },
    },
    books: {
      sel: '.booksCinemaPage',
      skip: (s) => s.sec === 'reader',
      get: (v) => ({ sec: v.section, audio: v.audioPageItem || null, dOpen: !!v.booksDesktopDetailOpen, dItem: v.booksDesktopDetailOpen ? v.booksDesktopDetailItem : null }),
      key: (s) => [s.sec, s.audio ? idOf(s.audio) || 'audio' : '', s.dOpen ? idOf(s.dItem) || 'detail' : ''].join('|'),
      set(v, s) {
        if (v.section !== s.sec) quiet(v, () => v.setSection(s.sec));
        v.audioPageItem = s.audio;
        if ('booksDesktopDetailOpen' in v) {
          v.booksDesktopDetailOpen = s.dOpen;
          if (s.dOpen) v.booksDesktopDetailItem = s.dItem;
        }
      },
    },
    files: {
      sel: '.filesPage',
      get: (v) => ({ path: v.path || '', search: !!(v.searchResults && v.searchResults.length) }),
      key: (s) => [s.path, s.search ? 's' : ''].join('|'),
      set(v, s) {
        if (!s.search && v.searchResults?.length && typeof v.clearSearch === 'function') v.clearSearch();
        if ((v.path || '') !== s.path && typeof v.loadDir === 'function') v.loadDir(s.path);
      },
    },
  };

  const app = () => { try { return Alpine.store('app'); } catch { return null; } };
  const PHONE = window.matchMedia ? window.matchMedia(typeof PIMEDIA_PHONE_LAYOUT !== 'undefined' ? PIMEDIA_PHONE_LAYOUT : '(max-width: 700px)') : { matches: false };
  const phoneLayer = () => {
    const c = document.documentElement.classList;
    return PHONE.matches || c.contains('pm3-on') || c.contains('pm3-classic');
  };

  function where() {
    const a = app();
    if (!a || !a.authed || !a.activeTab) return null;
    const tab = a.activeTab;
    const page = PAGES[tab];
    const v = page ? pageData(page.sel) : null;
    const state = page && v ? page.get(v) : null;
    return { tab, state, key: tab + '#' + (state ? page.key(state) : ''), y: window.scrollY || 0 };
  }

  const back = [], fwd = [];
  let here = null, lastStepAt = 0, lastInputAt = 0, restoringUntil = 0, skipPop = 0;

  const histPos = () => back.length;
  const isSkip = (w) => { const page = w && PAGES[w.tab]; return !!(page && page.skip && w.state && page.skip(w.state)); };
  function pushHistory() {
    try { history.pushState({ pmNav: histPos() }, ''); } catch { /* sandboxed */ }
  }

  function check() {
    if (phoneLayer()) { here = null; return; }
    const now = Date.now();
    if (now < restoringUntil) return;
    const w = where();
    if (!w) return;
    if (!here) {
      here = w;
      try { if (history.state?.pmNav == null) history.replaceState({ ...(history.state || {}), pmNav: histPos() }, ''); } catch { /* sandboxed */ }
      return;
    }
    if (w.key === here.key) { here = w; return; }
    // A change with no tap or key press since the last step (a tab switch
    // and then the title opening, a page restoring itself after load) joins
    // that step. Readers aren't steps: Back from a reader is the reader's own.
    if (lastInputAt <= lastStepAt || isSkip(here) || isSkip(w)) {
      here = w;
      return;
    }
    back.push(here);
    if (back.length > 60) back.shift();
    fwd.length = 0;
    here = w;
    lastStepAt = now;
    pushHistory();
  }

  function restore(to) {
    const a = app();
    if (!a || !to) return false;
    restoringUntil = Date.now() + 400;
    lastStepAt = Date.now();
    if (a.activeTab !== to.tab) {
      a._suppressNavPush = true;
      try { a.showTab(to.tab); } finally { a._suppressNavPush = false; }
    }
    const page = PAGES[to.tab];
    const v = page ? pageData(page.sel) : null;
    if (page && v && to.state) {
      try { page.set(v, to.state); } catch (e) { console.warn('[nav] restore', e); }
    }
    here = to;
    setTimeout(() => {
      try { window.scrollTo({ top: to.y || 0, left: 0, behavior: 'instant' }); } catch { window.scrollTo(0, to.y || 0); }
    }, 60);
    setTimeout(() => { here = where() || to; }, 420);
    return true;
  }

  function stepBack(fromPop) {
    check();
    if (phoneLayer() || !back.length || isSkip(here)) return false;
    const to = back.pop();
    if (here) fwd.push(here);
    restore(to);
    if (!fromPop) { skipPop += 1; try { history.back(); } catch { skipPop -= 1; } }
    return true;
  }
  function stepForward(fromPop) {
    check();
    if (phoneLayer() || !fwd.length || isSkip(here)) return false;
    const to = fwd.pop();
    if (here) back.push(here);
    restore(to);
    if (!fromPop) { skipPop += 1; try { history.forward(); } catch { skipPop -= 1; } }
    return true;
  }

  window.addEventListener('popstate', (event) => {
    if (skipPop > 0) { skipPop -= 1; return; }
    if (phoneLayer()) return;
    const n = event.state && event.state.pmNav;
    if (typeof n !== 'number') return;
    let moves = 0;
    while (n < histPos() && moves < 60 && stepBack(true)) moves += 1;
    while (n > histPos() && moves < 60 && stepForward(true)) moves += 1;
  });

  const input = () => { lastInputAt = Date.now(); };
  window.addEventListener('pointerdown', input, true);
  window.addEventListener('keydown', input, true);

  function start() {
    try {
      Alpine.effect(() => { where(); queueMicrotask(check); });
    } catch { /* old Alpine: the timer below still works */ }
    // Pages that mount late, or change outside Alpine's view, are caught here.
    setInterval(check, 500);
    check();
  }
  let started = false;
  const once = () => { if (!started) { started = true; start(); } };
  document.addEventListener('alpine:initialized', once);
  setTimeout(() => { if (window.Alpine) once(); }, 3000);

  window.PiMediaNav = { back: () => stepBack(false), forward: () => stepForward(false), canGoBack: () => !phoneLayer() && back.length > 0, check };
})();
