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
    { id: 'nav-torrents',   label: 'Torrents',    hint: 'Search & download torrents',   icon: 'torrents',   tab: 'torrents'   },
    { id: 'nav-music',      label: 'Music',       hint: 'Request music from YouTube',    icon: 'music',      tab: 'music'      },
    { id: 'nav-books',      label: 'Books',       hint: 'Search ebooks on OceanofPDF and PirateBay', icon: 'books',      tab: 'books'      },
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

  Alpine.store('palette', {
    isOpen: false,
    query: '',
    selectedIdx: 0,

    get filtered() {
      const q = this.query.trim().toLowerCase();
      if (!q) return ALL_ITEMS;
      return ALL_ITEMS.filter(item =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q)
      );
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

  const tabKeys = { t: 'torrents', m: 'music', f: 'files', q: 'queue', s: 'settings', b: 'books', a: 'audiobooks' };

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
