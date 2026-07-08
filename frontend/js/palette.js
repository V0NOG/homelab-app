/* ── Command Palette ────────────────────────────────────────────
   Opened by Cmd+K / Ctrl+K or the search button.
   Uses Alpine.store('palette') so any element can open it.
   Global keyboard shortcuts live at the bottom of this file.
────────────────────────────────────────────────────────────── */

document.addEventListener('alpine:init', () => {

  /* NAV_ITEMS and ACTION_ITEMS are computed once.
     Actions reference Alpine stores lazily (inside action callbacks)
     so they're safe to define before Alpine initialises views.        */

  const NAV = [
    { id: 'nav-activity',   label: 'Activity',    hint: 'Dashboard, alerts and review queue', icon: 'queue',      tab: 'activity'   },
    { id: 'nav-torrents',   label: 'Torrents',    hint: 'Search & download torrents',   icon: 'torrents',   tab: 'torrents'   },
    { id: 'nav-music',      label: 'Music',       hint: 'Request music from YouTube',    icon: 'music',      tab: 'music'      },
    { id: 'nav-manga',      label: 'Manga',       hint: 'Track manga, manhwa and webtoons', icon: 'manga',      tab: 'manga'      },
    { id: 'nav-books',      label: 'Books',       hint: 'Search ebooks on OceanofPDF and PirateBay', icon: 'books',      tab: 'books'      },
    { id: 'nav-offline',    label: 'Offline',     hint: 'Saved movies, books, manga, and offline downloads', icon: 'offline', tab: 'offline' },
    { id: 'nav-audiobooks', label: 'Audiobooks',  hint: 'Search audiobook torrents',     icon: 'audiobooks', tab: 'audiobooks' },
    { id: 'nav-files',      label: 'Files',       hint: 'Browse and manage media files', icon: 'files',      tab: 'files'      },
    { id: 'nav-queue',      label: 'Queue',       hint: 'Active downloads and requests', icon: 'queue',      tab: 'queue'      },
    { id: 'nav-settings',   label: 'Settings',    hint: 'Services, storage, account',    icon: 'settings',   tab: 'settings'   },
  ];

  const ACTIONS = [
    {
      id: 'act-refresh-library',
      label: 'Refresh Jellyfin Library',
      hint: 'Trigger a full library scan',
      icon: 'refresh',
      async action() {
        try {
          await API.jellyfinRefresh();
          Alpine.store('app').toast('Library refresh triggered', 'ok');
        } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      },
    },
    {
      id: 'act-refresh-queue',
      label: 'Refresh Queue',
      hint: 'Poll all queues now',
      icon: 'refresh',
      action() { Alpine.store('queue').poll(); Alpine.store('app').toast('Queue refreshed', 'ok'); },
    },
    {
      id: 'act-navidrome-scan',
      label: 'Scan Navidrome',
      hint: 'Ask Navidrome to rescan music metadata',
      icon: 'refresh',
      async action() {
        try {
          await API.activityMaintenanceRun('navidrome_scan');
          Alpine.store('app').toast('Navidrome scan started', 'ok');
        } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      },
    },
    {
      id: 'act-duplicate-cleanup',
      label: 'Open Duplicate Cleanup',
      hint: 'Review duplicate songs and quarantine the copies you do not want',
      icon: 'music',
      action() {
        routeSettings('navidrome', 'Duplicate cleanup', 'Review duplicates, preview exact files, and quarantine copies from here.');
        Alpine.store('app').focusHelperTarget('.duplicateGroup, .musicRecChooser');
      },
    },
    {
      id: 'act-storage-cleanup',
      label: 'Open Storage Cleanup',
      hint: 'Review storage categories and cleanup suggestions',
      icon: 'files',
      action() {
        routeSettings('storage', 'Storage cleanup', 'Review large categories, staging files, quarantine, and NAS usage.');
        Alpine.store('app').focusHelperTarget('.storageCatGrid');
      },
    },
    {
      id: 'act-stuck-queue',
      label: 'Open Stuck Resolver',
      hint: 'Open Queue with failed, review, and repairable items highlighted',
      icon: 'queue',
      action() {
        Alpine.store('app').showTab('queue');
        window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { status: 'review' } }));
      },
    },
    {
      id: 'act-request-media',
      label: 'Request Media',
      hint: 'Save a movie, show, book, audiobook, or music idea',
      icon: 'queue',
      action() {
        Alpine.store('app').showTab('activity');
        Alpine.store('app').guide('Request media', 'Use the Request Media form to save the title before searching.');
        Alpine.store('app').focusHelperTarget('.requestMediaForm input');
      },
    },
    {
      id: 'act-backup-export',
      label: 'Backup / Export Settings',
      hint: 'Open the admin export and restore panel',
      icon: 'settings',
      action() {
        routeSettings('admin', 'Backup / Export', 'Export recoverable settings, lists, mappings, and non-secret metadata.');
        Alpine.store('app').focusHelperTarget('.activityExport');
      },
    },
    {
      id: 'act-upload',
      label: 'Upload File',
      hint: 'Go to Files to upload',
      icon: 'upload',
      action() { Alpine.store('app').showTab('files'); },
    },
    {
      id: 'act-theme',
      label: 'Toggle Theme',
      hint: 'Switch light / dark mode',
      icon: 'theme',
      action() { Alpine.store('app').toggleTheme(); },
    },
  ];

  const ALL_ITEMS = [
    ...NAV.map(n => ({ ...n, type: 'nav' })),
    ...ACTIONS.map(a => ({ ...a, type: 'action' })),
  ];

  function prettyQuery(raw) {
    return raw.trim().replace(/\s+/g, ' ');
  }

  function routeSearch(target, query) {
    const app = Alpine.store('app');
    const q = prettyQuery(query);
    if (!q) return;
    const guide = {
      torrents: {
        tab: 'torrents',
        title: 'Torrent search',
        text: 'The search field is filled in. Choose a source or category if needed, then run the search.',
      },
      music: {
        tab: 'music',
        title: 'Music search',
        text: 'The Music search field is filled in. Preview results first, then choose the download source.',
      },
      manga: {
        tab: 'manga',
        title: 'Manga search',
        text: 'The Manga search field is filled in. Select sources, then search across adapters.',
      },
      books: {
        tab: 'books',
        title: 'Book search',
        text: 'The Books search field is filled in. Use OceanofPDF for direct downloads or switch source if needed.',
      },
      audiobooks: {
        tab: 'audiobooks',
        title: 'Audiobook search',
        text: 'The Audiobooks search field is filled in. Searches can take longer because providers are scraped safely.',
      },
      files: {
        tab: 'files',
        title: 'File search',
        text: 'The file search field is filled in. Search looks across the available file roots.',
      },
    }[target];
    if (!guide) return;
    app.showTab(guide.tab);
    app.guide(guide.title, guide.text);
    window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target, query: q } }));
  }

  function routeSettings(section, title, text) {
    const app = Alpine.store('app');
    app.pendingSettingsSection = section || '';
    app.showTab('settings');
    app.guide(title || 'Settings', text || 'The relevant Settings section is open.');
  }

  function smartItems(raw) {
    const q = prettyQuery(raw);
    if (!q) return [];
    const low = q.toLowerCase();
    const mediaIntent = /(movie|film|show|series|tv|anime|torrent)/.test(low);
    const mangaIntent = /(manga|manhwa|manhua|webtoon|comic|chapter|scanlation)/.test(low);
    const bookIntent = /(book|ebook|epub|pdf|goodreads|novel|kindle|kobo)/.test(low);
    const audioIntent = /(audiobook|audio book|narrator|audible)/.test(low);
    const musicIntent = /(music|song|track|album|artist|navidrome)/.test(low);
    const fileIntent = /(file|folder|nas|document|storage)/.test(low);
    const routes = [
      { id: 'smart-torrents', label: `Search torrents for “${q}”`, hint: 'Movies, TV, anime and general torrents', icon: 'torrents', target: 'torrents', score: mediaIntent ? 0 : 3 },
      { id: 'smart-music', label: `Search music for “${q}”`, hint: 'Songs, artists, albums and Navidrome adds', icon: 'music', target: 'music', score: musicIntent ? 0 : 4 },
      { id: 'smart-manga', label: `Search manga for “${q}”`, hint: 'Manga, manhwa, webtoons and chapter tracking', icon: 'manga', target: 'manga', score: mangaIntent ? 0 : 5 },
      { id: 'smart-books', label: `Search books for “${q}”`, hint: 'Ebooks, Kindle/Kobo files and Goodreads ideas', icon: 'books', target: 'books', score: bookIntent ? 0 : 6 },
      { id: 'smart-audiobooks', label: `Search audiobooks for “${q}”`, hint: 'Audiobook torrents and audiobook library adds', icon: 'audiobooks', target: 'audiobooks', score: audioIntent ? 0 : 6 },
      { id: 'smart-files', label: `Search files for “${q}”`, hint: 'Find files and folders across PiMedia roots', icon: 'files', target: 'files', score: fileIntent ? 0 : 7 },
    ].sort((a, b) => a.score - b.score).slice(0, 5);
    return routes.map(item => ({
      ...item,
      id: `${item.id}:${q}`,
      type: 'action',
      action() { routeSearch(item.target, q); },
    })).concat([
      {
        id: `smart-settings:${q}`,
        label: `Open settings help for “${q}”`,
        hint: 'Setup help, e-readers, service health and user settings',
        icon: 'settings',
        type: 'action',
        action() {
          if (/(kindle|kobo|reader|ereader|e-reader)/.test(low)) {
            routeSettings('ereaders', 'E-reader setup', 'Set up Kindle or Kobo here. The Books page updates as soon as a device is linked.');
          } else if (/(help|tailscale|jellyfin|navidrome|audiobookshelf|immich)/.test(low)) {
            routeSettings('help', 'Setup help', 'This page explains service URLs, ports and remote access.');
          } else {
            routeSettings('', 'Settings', 'Use Settings for health, storage, e-readers, users and setup help.');
          }
        },
      },
    ]);
  }

  Alpine.store('palette', {
    isOpen: false,
    query: '',
    selectedIdx: 0,

    get filtered() {
      const q = this.query.trim().toLowerCase();
      if (!q) return ALL_ITEMS;
      const matches = ALL_ITEMS.filter(item =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q)
      );
      return smartItems(this.query).concat(matches);
    },

    show() {
      if (!Alpine.store('app').authed) return;
      this.isOpen  = true;
      this.query   = '';
      this.selectedIdx = 0;
      this._focusInput();
    },

    hide() {
      this.isOpen = false;
      this.query  = '';
    },

    toggle() { this.isOpen ? this.hide() : this.show(); },

    _focusInput() {
      /* nextTick so the element is visible before we focus */
      Alpine.nextTick(() => {
        const el = document.getElementById('paletteInput');
        if (el) el.focus();
      });
    },

    onQueryChange() {
      this.selectedIdx = 0;
    },

    onKeyDown(e) {
      const len = this.filtered.length;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.selectedIdx = len ? (this.selectedIdx + 1) % len : 0;
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.selectedIdx = len ? (this.selectedIdx - 1 + len) % len : 0;
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const item = this.filtered[this.selectedIdx];
        if (item) this.runItem(item);
      } else if (e.key === 'Escape') {
        this.hide();
      }
    },

    async runItem(item) {
      this.hide();
      if (item.type === 'nav') {
        Alpine.store('app').showTab(item.tab);
      } else if (item.type === 'action') {
        await item.action();
      }
    },
  });
});


/* ── Global keyboard shortcuts ──────────────────────────────── */
(function registerShortcuts() {
  let gPending   = false;
  let gTimer     = null;
  const G_WINDOW = 700; // ms to complete "g X" sequence

  const tabKeys = { t: 'torrents', m: 'music', f: 'files', q: 'queue', s: 'settings', b: 'books', n: 'manga', a: 'audiobooks' };

  function inInput(el) {
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;

    /* Cmd+K / Ctrl+K — always fires, even inside inputs */
    if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
      e.preventDefault();
      Alpine.store('palette').toggle();
      return;
    }

    /* Escape — close palette first, then let it bubble normally */
    if (e.key === 'Escape' && Alpine.store('palette').isOpen) {
      Alpine.store('palette').hide();
      return;
    }

    /* Everything below is suppressed when typing in inputs */
    if (inInput(active)) {
      gPending = false;
      clearTimeout(gTimer);
      return;
    }

    /* / — focus the current tab's main search input */
    if (e.key === '/') {
      e.preventDefault();
      const input = document.querySelector('[data-main-search]');
      if (input) { input.focus(); input.select(); }
      return;
    }

    /* g X — navigate to tab */
    if (e.key === 'g' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      gPending = true;
      clearTimeout(gTimer);
      gTimer = setTimeout(() => { gPending = false; }, G_WINDOW);
      return;
    }

    if (gPending) {
      clearTimeout(gTimer);
      gPending = false;
      if (!Alpine.store('app').authed) return;
      const tab = tabKeys[e.key];
      if (tab) { e.preventDefault(); Alpine.store('app').showTab(tab); }
      return;
    }
  });
})();
