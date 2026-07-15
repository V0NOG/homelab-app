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
    { id: 'nav-activity',        label: 'Home',              badge: 'New', hint: 'Dashboard, alerts and review queue', icon: 'queue',      tab: 'activity' },
    { id: 'nav-torrent-cinema',  label: 'Torrent',           badge: 'New', hint: 'New torrent discovery, detail, queue and review pages', icon: 'torrents', tab: 'torrent_cinema' },
    { id: 'nav-music-cinema',    label: 'Music',             badge: 'New', hint: 'New music discovery, details, queue, library and repair pages', icon: 'music', tab: 'music_cinema' },
    { id: 'nav-books',           label: 'Books',             badge: 'New', hint: 'New books, audiobooks, reader, lists and delivery pages', icon: 'books', tab: 'books' },
    { id: 'nav-manga-cinema',    label: 'Manga',             badge: 'New', hint: 'New manga discovery, library, details and reader pages', icon: 'manga', tab: 'manga_cinema' },
    { id: 'nav-old-books',       label: 'Old Books',         badge: 'Old', hint: 'Classic ebook search and download page', icon: 'books', tab: 'books_legacy',
      action() {
        Alpine.store('app').showTab('books_legacy');
        requestAnimationFrame(() => {
          const input = document.querySelector('#bookSearchCardLegacy [data-main-search]');
          input?.focus?.();
          input?.select?.();
        });
      } },
    { id: 'nav-old-torrents',    label: 'Old Torrent',       badge: 'Old', hint: 'Classic torrent search and queue page', icon: 'torrents', tab: 'torrents' },
    { id: 'nav-old-music',       label: 'Old Music',         badge: 'Old', hint: 'Classic music request and repair page', icon: 'music', tab: 'music' },
    { id: 'nav-old-manga',       label: 'Old Manga',         badge: 'Old', hint: 'Classic manga search, library and reader page', icon: 'manga', tab: 'manga' },
    { id: 'nav-old-audiobooks',  label: 'Old Audiobooks',    badge: 'Old', hint: 'Classic audiobook search page', icon: 'audiobooks', tab: 'audiobooks' },
    { id: 'nav-offline',         label: 'Offline',           badge: 'Tool', hint: 'Saved movies, books, manga, and offline downloads', icon: 'offline', tab: 'offline' },
    { id: 'nav-files',           label: 'Files',             badge: 'Tool', hint: 'Browse and manage media files', icon: 'files', tab: 'files' },
    { id: 'nav-queue',           label: 'Queue',             badge: 'Tool', hint: 'Active downloads and requests', icon: 'queue', tab: 'queue' },
    { id: 'nav-settings',        label: 'Settings',          badge: 'Tool', hint: 'Services, storage, account', icon: 'settings', tab: 'settings' },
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

  const SEARCH_TARGETS = [
    { id: 'torrents', label: 'Movies / TV', icon: 'torrents', tab: 'torrent_cinema', hint: 'Movies, TV, anime and torrent details' },
    { id: 'music', label: 'Music', icon: 'music', tab: 'music_cinema', hint: 'Songs, artists, albums and import details' },
    { id: 'books', label: 'Books', icon: 'books', tab: 'books', hint: 'Ebooks, delivery and reader details' },
    { id: 'manga', label: 'Manga', icon: 'manga', tab: 'manga_cinema', hint: 'Manga details, chapters and reader' },
    { id: 'audiobooks', label: 'Audiobooks', icon: 'audiobooks', tab: 'books', hint: 'Audiobook details and provider search' },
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
        tab: 'torrent_cinema',
        title: 'Torrent search',
        text: 'The new Torrent search field is filled in. Pick from the dropdown before queueing.',
      },
      music: {
        tab: 'music_cinema',
        title: 'Music search',
        text: 'The new Music search field is filled in. Preview results first, then choose the source.',
      },
      manga: {
        tab: 'manga_cinema',
        title: 'Manga search',
        text: 'The new Manga search field is filled in. Choose a dropdown result to open details.',
      },
      books: {
        tab: 'books',
        title: 'Book search',
        text: 'The Books search field is filled in. Use OceanofPDF for direct downloads or switch source if needed.',
      },
      audiobooks: {
        tab: 'books',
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

  function mediaIntentTargets(raw) {
    const q = prettyQuery(raw);
    if (!q) return [];
    const low = q.toLowerCase();
    const mediaIntent = /(movie|film|show|series|tv|anime|torrent)/.test(low);
    const mangaIntent = /(manga|manhwa|manhua|webtoon|comic|chapter|scanlation)/.test(low);
    const bookIntent = /(book|ebook|epub|pdf|goodreads|novel|kindle|kobo)/.test(low);
    const audioIntent = /(audiobook|audio book|narrator|audible)/.test(low);
    const musicIntent = /(music|song|track|album|artist|navidrome)/.test(low);
    const fileIntent = /(file|folder|nas|document|storage)/.test(low);
    return [
      { id: 'torrents', label: 'Movies / TV', icon: 'torrents', target: 'torrents', score: mediaIntent ? 0 : 3 },
      { id: 'music', label: 'Music', icon: 'music', target: 'music', score: musicIntent ? 0 : 4 },
      { id: 'manga', label: 'Manga', icon: 'manga', target: 'manga', score: mangaIntent ? 0 : 5 },
      { id: 'books', label: 'Books', icon: 'books', target: 'books', score: bookIntent ? 0 : 6 },
      { id: 'audiobooks', label: 'Audiobooks', icon: 'audiobooks', target: 'audiobooks', score: audioIntent ? 0 : 6 },
      { id: 'files', label: 'Files', icon: 'files', target: 'files', score: fileIntent ? 0 : 7 },
    ].sort((a, b) => a.score - b.score);
  }

  function smartItems(raw) {
    const q = prettyQuery(raw);
    if (!q) return [];
    const low = q.toLowerCase();
    const routes = mediaIntentTargets(q).slice(0, 5).map(item => ({
      ...item,
      id: `smart-${item.target}`,
      label: `Search ${item.label} for “${q}”`,
      hint: item.target === 'files' ? 'Find files and folders across PiMedia roots' : 'Open the dropdown results and choose an item',
    }));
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

  function mediaTitle(item) {
    return item?.title || item?.name || item?.label || item?.filename || item?.path || item?.track?.name || 'Result';
  }

  function mediaArtwork(item) {
    return item?.artworkThumbUrl || item?.posterUrl || item?.poster_url || item?.coverUrl || item?.cover_url || item?.thumbnail || item?.thumb || item?.artworkUrl || item?.imageUrl || item?.image || '';
  }

  function mediaSubtitle(target, item) {
    return [
      SEARCH_TARGETS.find(row => row.id === target)?.label || target,
      item?.source || item?._src || item?.provider,
      item?.type || item?.kind || item?.category,
      item?.artist,
      item?.album,
      item?.year,
      item?.seeders != null ? `${item.seeders} seeders` : '',
      item?.latest_chapter ? `Ch. ${item.latest_chapter}` : '',
    ].filter(Boolean).join(' · ');
  }

  function normalizeMediaResult(target, item, index = 0) {
    const title = mediaTitle(item);
    return {
      id: item?.id || item?.source_id || item?.info_hash || item?.magnet || item?.url || item?.path || `${target}:${title}:${index}`,
      type: 'media',
      target,
      icon: SEARCH_TARGETS.find(row => row.id === target)?.icon || 'settings',
      badge: SEARCH_TARGETS.find(row => row.id === target)?.label || target,
      label: title,
      hint: mediaSubtitle(target, item) || 'Choose this result',
      image: mediaArtwork(item),
      overview: item?.overview || item?.description || item?.summary || '',
      raw: item,
    };
  }

  function withSearchDeadline(promise, timeoutMs = 1800) {
    return Promise.race([
      promise,
      new Promise((_, reject) => window.setTimeout(
        () => reject(Object.assign(new Error('Search provider timed out'), { code: 'SEARCH_TIMEOUT' })),
        timeoutMs,
      )),
    ]);
  }

  function fastSearchTargets(q) {
    const low = q.toLowerCase();
    const targets = ['torrents', 'music', 'books', 'audiobooks', 'manga'];
    if (/(audiobook|audio book|narrator|audible)/.test(low)) targets.unshift('audiobooks');
    if (/(book|ebook|epub|pdf|goodreads|novel|kindle|kobo)/.test(low)) targets.unshift('books');
    if (/(manga|manhwa|manhua|webtoon|comic|chapter)/.test(low)) targets.unshift('manga');
    if (/(movie|film|show|series|tv|anime|torrent)/.test(low)) targets.unshift('torrents');
    if (/(music|song|track|album|artist|navidrome)/.test(low)) targets.unshift('music');
    return [...new Set(targets)].map(target => ({ target }));
  }

  function musicSearchRank(q, item) {
    const needle = q.toLowerCase();
    const title = String(item?.title || item?.track || item?.name || '').toLowerCase();
    const type = String(item?.type || item?.kind || item?.result_type || '').toLowerCase();
    const hasPlayable = !!(item?.url || item?.webpage_url || item?.id);
    let score = 50;
    if (/(track|song|video|single)/.test(type)) score -= 25;
    if (/(artist|channel|profile|user)/.test(type)) score += title === needle ? -45 : 20;
    if (title === needle) score -= 20;
    else if (title.startsWith(needle)) score -= 12;
    else if (title.includes(needle)) score -= 6;
    if (hasPlayable) score -= 8;
    return score;
  }

  function mediaResultRank(q, item) {
    const needle = q.toLowerCase();
    const label = String(item?.label || '').toLowerCase();
    if (label === needle) return -100;
    if (label.startsWith(needle)) return -70;
    if (label.includes(needle)) return -50;
    const terms = needle.split(/\s+/).filter(term => term.length > 1);
    const matched = terms.filter(term => label.includes(term)).length;
    return matched ? -10 * matched : 20;
  }

  async function fetchMediaResults(target, q) {
    if (target === 'torrents') {
      const data = await API.torrentRecommendationSeeds(q, 8);
      return (data.items || []).map((item, index) => normalizeMediaResult(target, {
        ...item,
        source: 'tmdb',
        category: item.type === 'tv' ? 'tv' : 'movies',
      }, index));
    }
    if (target === 'music') {
      const data = await API.musicCatalogSearch(q, 12);
      return (data.results || [])
        .slice()
        .sort((a, b) => musicSearchRank(q, a) - musicSearchRank(q, b))
        .map((item, index) => normalizeMediaResult(target, {
          ...item,
          type: item.type || item.kind || (item.url || item.webpage_url ? 'track' : ''),
        }, index));
    }
    if (target === 'books') {
      const seed = await API.bookRecommendationSeeds('books', q, 8).catch(() => ({ items: [] }));
      const rows = seed.items || seed.seeds || [];
      if (rows.length) return rows.map((item, index) => normalizeMediaResult(target, { ...item, _src: 'catalog' }, index));
      const data = await API.booksSearch(q, 'oceanofpdf', 8);
      return (data.results || []).map((item, index) => normalizeMediaResult(target, { ...item, _src: 'oceanofpdf' }, index));
    }
    if (target === 'manga') {
      const seed = await API.mangaRecommendationSeeds(q, 8, '').catch(() => ({ items: [], seeds: [] }));
      const rows = seed.items || seed.seeds || [];
      if (rows.length) return rows.map((item, index) => normalizeMediaResult(target, item, index));
      const data = await API.mangaSearch(q, '', 8);
      return (data.results || []).map((item, index) => normalizeMediaResult(target, item, index));
    }
    if (target === 'audiobooks') {
      const seed = await API.bookRecommendationSeeds('audiobooks', q, 8).catch(() => ({ items: [], seeds: [] }));
      return (seed.items || seed.seeds || []).map((item, index) => normalizeMediaResult(target, { ...item, _src: 'catalog' }, index));
    }
    if (target === 'files') {
      const data = await API.filesSearch(q, 8);
      return (data.results || []).map((item, index) => normalizeMediaResult(target, item, index));
    }
    return [];
  }

  function dispatchMediaOpen(item, q) {
    const app = Alpine.store('app');
    const target = item.target || 'torrents';
    const raw = item.raw || {};
    const tab = target === 'files'
      ? 'files'
      : (SEARCH_TARGETS.find(row => row.id === target)?.tab || 'torrent_cinema');
    app.showTab(tab);
    const detail = {
      target,
      query: item.label || q,
      result: {
        id: item.id,
        target,
        title: item.label,
        subtitle: item.hint,
        overview: item.overview,
        image: item.image,
        raw,
      },
      item: target === 'torrents'
        ? {
            ...raw,
            title: item.label,
            category: raw.category || (raw.type === 'tv' ? 'tv' : 'movies'),
            source: raw.source || 'tmdb',
            posterUrl: item.image || raw.posterUrl || raw.poster_url || '',
            overview: item.overview || raw.overview || '',
            tmdbId: raw.tmdbId || raw.id || null,
            type: raw.type || 'movie',
          }
        : raw,
      results: [],
      openId: `palette:${Date.now()}:${target}:${item.id}`,
    };
    [80, 360, 900, 1800].forEach(delay => {
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:home-open', { detail })), delay);
    });
  }

  Alpine.store('palette', {
    isOpen: false,
    query: '',
    selectedIdx: 0,
    mediaResults: [],
    _mediaCache: {},
    mediaLoading: false,
    mediaStatus: '',
    _mediaSeq: 0,
    _mediaTimer: 0,

    get filtered() {
      const q = this.query.trim().toLowerCase();
      if (!q) return ALL_ITEMS;
      const media = this.mediaResults || [];
      const matches = ALL_ITEMS.filter(item =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q)
      );
      return media.concat(smartItems(this.query), matches);
    },

    show() {
      if (!Alpine.store('app').authed) return;
      this.isOpen  = true;
      this.query   = '';
      this.selectedIdx = 0;
      this.mediaResults = [];
      this.mediaStatus = '';
      this._focusInput();
    },

    hide() {
      this.isOpen = false;
      this.query  = '';
      this.mediaLoading = false;
      this.mediaStatus = '';
      clearTimeout(this._mediaTimer);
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
      clearTimeout(this._mediaTimer);
      const q = prettyQuery(this.query);
      this.mediaResults = [];
      this.mediaStatus = '';
      if (q.length < 2) return;
      const cached = this._mediaCache[q.toLowerCase()];
      if (cached?.length) this.mediaResults = cached;
      this._mediaTimer = setTimeout(() => this.loadMediaResults(q), cached?.length ? 280 : 70);
    },

    async loadMediaResults(raw = this.query) {
      const q = prettyQuery(raw);
      if (q.length < 2) return;
      const seq = ++this._mediaSeq;
      this.mediaLoading = true;
      this.mediaStatus = 'Searching media...';
      try {
        // Search every fast metadata catalog because a bare title does not
        // reveal whether the user means a book, audiobook, song, movie, or manga.
        const targets = fastSearchTargets(q);
        const groups = new Map();
        let completed = 0;
        const publish = () => {
          if (seq !== this._mediaSeq || q !== prettyQuery(this.query)) return;
          const rows = [];
          const orderedGroups = targets.map(row => groups.get(row.target) || []);
          const longest = Math.max(0, ...orderedGroups.map(group => group.length));
          for (let index = 0; index < longest; index += 1) {
            orderedGroups.forEach(group => {
              if (group[index]) rows.push(group[index]);
            });
          }
          const seen = new Set();
          this.mediaResults = rows.filter(row => {
            const key = `${row.target}:${row.id}:${row.label}`.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }).sort((a, b) => mediaResultRank(q, a) - mediaResultRank(q, b)).slice(0, 10);
          this._mediaCache[q.toLowerCase()] = this.mediaResults;
          this.mediaStatus = this.mediaResults.length
            ? `${this.mediaResults.length} media result${this.mediaResults.length === 1 ? '' : 's'}${completed < targets.length ? ' · searching more' : ''}`
            : (completed < targets.length ? 'Searching media...' : 'No media results yet');
        };
        await Promise.allSettled(targets.map(async row => {
          try {
            const result = await withSearchDeadline(fetchMediaResults(row.target, q));
            groups.set(row.target, result);
          } catch {
            groups.set(row.target, []);
          } finally {
            completed += 1;
            publish();
          }
        }));
      } catch (e) {
        if (seq !== this._mediaSeq) return;
        this.mediaResults = [];
        this.mediaStatus = e.message || 'Media search unavailable';
      } finally {
        if (seq === this._mediaSeq) this.mediaLoading = false;
      }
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
        if (this.query.trim().length >= 2 && !this.mediaResults.length) {
          this.loadMediaResults(this.query);
          return;
        }
        const item = this.filtered[this.selectedIdx];
        if (item) this.runItem(item);
      } else if (e.key === 'Escape') {
        this.hide();
      }
    },

    async runItem(item) {
      this.hide();
      if (item.type === 'nav') {
        if (typeof item.action === 'function') await item.action();
        else Alpine.store('app').showTab(item.tab);
      } else if (item.type === 'media') {
        dispatchMediaOpen(item, this.query);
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

  const tabKeys = { t: 'torrent_cinema', m: 'music_cinema', f: 'files', q: 'queue', s: 'settings', b: 'books', n: 'manga_cinema', a: 'books' };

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
