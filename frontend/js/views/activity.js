function activityView() {
  return {
    section: 'timeline',
    loading: false,
    alertsLoading: false,
    reviewLoading: false,
    schedulesLoading: false,
    maintenanceLoading: false,
    exportLoading: false,
    dashboard: null,
    timeline: [],
    alerts: [],
    reviewItems: [],
    homeSearchQuery: '',
    homeSearchTarget: 'torrents',
    homeMode: 'home',
    homeDesktopSection: 'overview',
    homeDesktopAppSwitcherOpen: false,
    mobileHomeAppSwitcherOpen: false,
    homeSearchFocused: false,
    homeSearchLoading: false,
    homeSearchStatus: '',
    homeSearchResults: [],
    homeRecommendations: [],
    homeRecommendationsLoading: false,
    homeRecommendationsStatus: '',
    homeHeroIndex: 0,
    homeMangaUpdates: 0,
    homeTorrentHealth: null,
    notifications: [],
    cleanupSuggestions: [],
    serviceCards: [],
    activeQueueItems: [],
    mediaRequests: [],
    requestSummary: { counts: { open: 0, in_progress: 0, ready: 0, failed: 0, done: 0, rejected: 0, total: 0 }, recent: [] },
    requestFilter: 'open',
    requestOpenId: '',
    requestForm: { kind: 'torrents', title: '', artist: '', notes: '' },
    requestLoading: false,
    customizeOpen: false,
    homePrefs: { continue: true, recent: true, services: true, lists: true, recommendations: true, cleanup: true, notifications: true, requests: true },
    prefs: { mode: 'popular_missing', hide_seen: true, genre_mood: '' },
    schedules: {
      enabled: true,
      storage_scan_hours: 24,
      duplicate_scan_hours: 24,
      recommendation_refresh_hours: 6,
      navidrome_scan_hours: 24,
      last_runs: {},
    },
    exportText: '',
    _refreshQueued: 0,
    _homeSearchSeq: 0,
    _homeSearchTimer: 0,
    _homeSearchCache: {},
    _homeHeroTimer: 0,
    _homeHeroTouchX: 0,
    _homeImagePreloadCache: new Set(),
    _homeRecommendationsCachedAt: 0,
    _refreshPromise: null,
    _lastDashboardAt: 0,

    async lazyInit() {
      try {
        this.homePrefs = { ...this.homePrefs, ...JSON.parse(localStorage.getItem('hl_home_prefs') || '{}') };
      } catch {}
      try {
        this._homeSearchCache = JSON.parse(localStorage.getItem('hl_home_search_cache_v2') || '{}') || {};
      } catch { this._homeSearchCache = {}; }
      try {
        const cached = JSON.parse(localStorage.getItem('hl_home_recommendations_v5') || '{}');
        if (Array.isArray(cached.items) && cached.items.length && Date.now() - Number(cached.savedAt || 0) < 6 * 60 * 60 * 1000) {
          this.homeRecommendations = cached.items.slice(0, 12);
          this._homeRecommendationsCachedAt = Number(cached.savedAt || 0);
          this.homeRecommendationsStatus = 'Ready';
        }
      } catch {}
      // x-data is initialized while the sign-in view is still mounted. Do not
      // start a failing set of protected requests before a token exists.
      window.addEventListener('pimedia:queue-updated', () => {
        this.refreshReviewSoon();
        if (Alpine.store('app').activeTab === 'activity') this.queueRefresh();
      });
      const openHomeSection = section => {
        Alpine.store('app').pendingHomeSection = '';
        this.homeDesktopSetSection(section);
      };
      window.addEventListener('pimedia:home-section', event => openHomeSection(event.detail));
      if (Alpine.store('app').pendingHomeSection) openHomeSection(Alpine.store('app').pendingHomeSection);
      window.addEventListener('pimedia:activity-refresh', () => {
        this.refreshReviewSoon();
        this.queueRefresh();
      });
      if (!Alpine.store('app').token) return;
      await this.refreshAll();
    },

    async saveHomePrefs() {
      localStorage.setItem('hl_home_prefs', JSON.stringify(this.homePrefs));
      try {
        this.homePrefs = { ...this.homePrefs, ...(await API.activityHomePreferencesSave(this.homePrefs)) };
        Alpine.store('app').toast('Home layout saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Home layout saved locally only', 'warn');
      }
    },

    queueRefresh() {
      clearTimeout(this._refreshQueued);
      this._refreshQueued = setTimeout(() => this.refreshAll(false), 250);
    },

    // The dashboard refresh is throttled to 10s, so a transfer that PiMedia
    // auto-moves right after Home loads would otherwise stay in "Needs you".
    // The review list is cheap, so refetch it on every queue change.
    refreshReviewSoon() {
      if (!Alpine.store('app').token) return;
      clearTimeout(this._reviewRefreshTimer);
      this._reviewRefreshTimer = setTimeout(async () => {
        try {
          await this._refreshPromise;
          // Alerts and review rows are what the Home sidebar badge counts;
          // keep both current so the list and the badge always agree.
          const [review, alerts] = await Promise.all([API.activityNeedsReview(), API.activityAlerts()]);
          this.reviewItems = review.items || [];
          this.alerts = alerts.alerts || [];
        } catch {}
      }, 300);
    },

    // Drop review rows whose torrent the live queue already shows as moved,
    // failed or removed, so Home never asks to review finished work.
    liveReviewItems() {
      const rows = this.reviewItems || [];
      const queue = Alpine.store('queue');
      const torrents = queue?.torrentItems || [];
      if (!torrents.length) return rows;
      const byId = new Map(torrents.map(row => [String(row.id), row]));
      return rows.filter(item => {
        if (item?.source !== 'torrent' && item?.action !== 'review_torrent') return true;
        const id = String(item?.item?.id || String(item?.id || '').replace(/^torrent:/, ''));
        const live = byId.get(id);
        if (!live) return true;
        if (live.archived_at || live.auto_move_pending) return false;
        return !live.queue_group || live.queue_group === 'ready';
      });
    },

    refreshAll(showSpinner = true) {
      if (this._refreshPromise) return this._refreshPromise;
      if (!showSpinner && this._lastDashboardAt && Date.now() - this._lastDashboardAt < 10000) {
        return Promise.resolve();
      }
      if (showSpinner) this.loading = true;
      const task = (async () => {
        try {
          const dash = await API.activityDashboard();
          this.dashboard = dash;
          this._lastDashboardAt = Date.now();
          this.alerts = dash.alerts || [];
          this.reviewItems = dash.needs_review || this.reviewItems;
          this.prefs = dash.recommendation_preferences || this.prefs;
          this.homePrefs = { ...this.homePrefs, ...(dash.home_preferences || {}) };
          this.seedHomeRecommendationsFromDashboard();
          window.setTimeout(() => this.loadHomeRecommendations(false), 80);
          // These panels are below the first interactive view. Deferring them
          // keeps login/dashboard rendering responsive on a Pi under load.
          window.setTimeout(() => this.loadQuietPanels(), 400);
        } catch (e) {
          Alpine.store('app').toast(e.message || 'Home data is taking too long. Showing cached content.', 'warn');
          window.setTimeout(() => this.loadHomeRecommendations(false), 80);
        } finally {
          this.loading = false;
          this._refreshPromise = null;
        }
      })();
      this._refreshPromise = task;
      return task;
    },

    async loadQuietPanels() {
      const [notifications, cleanup, requests, requestSummary, queue, torrentHealth, mangaLibrary] = await Promise.allSettled([
        API.activityNotifications(30),
        API.activityCleanupSuggestions(),
        API.activityRequestList(true),
        API.activityRequestSummary(),
        API.torrentQueue(),
        API.torrentQueueHealth(),
        API.mangaLibrary(),
      ]);
      if (notifications.status === 'fulfilled') this.notifications = notifications.value.items || [];
      if (cleanup.status === 'fulfilled') this.cleanupSuggestions = cleanup.value.items || [];
      if (requests.status === 'fulfilled') this.mediaRequests = requests.value.items || [];
      if (requestSummary.status === 'fulfilled') this.requestSummary = requestSummary.value || this.requestSummary;
      if (queue.status === 'fulfilled') this.activeQueueItems = this.normalizeQueueItems(queue.value);
      if (torrentHealth.status === 'fulfilled') {
        this.homeTorrentHealth = torrentHealth.value || null;
        if (Alpine.store('queue')) Alpine.store('queue').torrentHealth = torrentHealth.value || Alpine.store('queue').torrentHealth;
      }
      if (mangaLibrary.status === 'fulfilled') {
        const rows = mangaLibrary.value.items || mangaLibrary.value || [];
        this.homeMangaUpdates = rows.filter(item => this.hasMangaUpdate(item)).length;
      }
      // Service cards probe several optional services. Keep those probes out
      // of the initial API burst and populate the card when they return.
      window.setTimeout(async () => {
        try {
          const services = await API.activityServiceCards();
          this.serviceCards = services.items || [];
        } catch {}
      }, 1200);
    },

    homeGreeting() {
      const attention = this.attentionItems().length;
      if (attention) return `${attention} thing${attention === 1 ? '' : 's'} need attention`;
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      if (active) return `${active} item${active === 1 ? '' : 's'} in progress`;
      return 'Everything looks calm';
    },

    homeSummaryText() {
      if (this.attentionItems().length) return 'Review the items below, then PiMedia can keep moving.';
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      if (active) return 'Downloads and imports are tracked below with direct queue access.';
      return 'No alerts or stuck work are waiting right now.';
    },

    searchTargetOptions() {
      return [
        { id: 'torrents', label: 'Movies / TV', icon: 'TV', hint: 'Search torrents and movie/TV recommendations' },
        { id: 'manga', label: 'Manga', icon: 'M', hint: 'Search manga and manhwa sources' },
        { id: 'books', label: 'Books', icon: 'B', hint: 'Search ebooks and book recommendations' },
        { id: 'audiobooks', label: 'Audiobooks', icon: 'A', hint: 'Search audiobook sources' },
        { id: 'music', label: 'Music', icon: '♪', hint: 'Search artists, albums, and tracks' },
        { id: 'files', label: 'Files', icon: 'F', hint: 'Search your local media files' },
      ];
    },

    activeSearchTarget() {
      return this.searchTargetOptions().find(option => option.id === this.homeSearchTarget) || this.searchTargetOptions()[0];
    },

    homeModeOptions() {
      return [
        { id: 'home', label: 'Home', target: 'torrents', message: 'Search everything from here.' },
        { id: 'watch', label: 'Watch', target: 'torrents', message: 'Movies and TV search is ready.' },
        { id: 'read', label: 'Read', target: 'manga', message: 'Manga search is ready.' },
        { id: 'listen', label: 'Listen', target: 'music', message: 'Music search is ready.' },
        { id: 'queue', label: 'Queue', target: 'torrents', message: 'Showing live work and review items.' },
      ];
    },

    homeMobileSetMode(mode) {
      const option = this.homeModeOptions().find(row => row.id === mode) || this.homeModeOptions()[0];
      this.homeMode = option.id;
      this.homeSearchFocused = false;
      this.homeSearchTarget = option.target;
      if (!this.homeSearchQuery.trim()) this.homeSearchStatus = option.message;
      if (option.id === 'queue') this.loadQuietPanels();
      Alpine.nextTick(() => {
        const body = document.querySelector('.homeMobileV2Body');
        if (body) body.scrollTop = 0;
        window.scrollTo({ top: 0, behavior: 'instant' });
      });
    },

    homeMobileVisitApp(tab) {
      this.mobileHomeAppSwitcherOpen = false;
      const app = Alpine.store('app');
      if (tab === 'activity') return;
      if (tab === 'workout') return app.openWorkoutApp();
      if (tab === 'settings') return app.openSettingsOverlay();
      app.showTab(tab);
    },

    homeDesktopSetSection(section) {
      this.homeDesktopSection = ['overview', 'for-you', 'activity'].includes(section) ? section : 'overview';
      this.homeSearchFocused = false;
      if (this.homeDesktopSection === 'for-you' && !this.homeRecommendations.length) this.loadHomeRecommendations(false);
      if (this.homeDesktopSection === 'activity') this.loadQuietPanels();
      requestAnimationFrame(() => document.querySelector('.homeDesktopV2Body')?.scrollTo({ top: 0, behavior: 'smooth' }));
    },

    homeDesktopSectionLabel() {
      return { overview: 'Home', 'for-you': 'Picked for you', activity: 'Activity' }[this.homeDesktopSection] || 'Home';
    },

    homeDesktopVisitApp(tab) {
      this.homeDesktopAppSwitcherOpen = false;
      const app = Alpine.store('app');
      if (tab === 'activity') return;
      if (tab === 'workout') return app.openWorkoutApp();
      if (tab === 'settings') return app.openSettingsOverlay();
      app.showTab(tab);
    },

    homeDesktopApps() {
      const counts = this.dashboard?.summary || {};
      return [
        { tab: 'torrent_cinema', label: 'Torrents', sub: `${this.homeActiveDownloadCount()} active transfer${this.homeActiveDownloadCount() === 1 ? '' : 's'}` },
        { tab: 'music_cinema', label: 'Music', sub: 'Songs, albums and playlists' },
        { tab: 'books', label: 'Books', sub: 'Library, reader and audiobooks' },
        { tab: 'manga_cinema', label: 'Manga', sub: `${this.homeMangaUpdates || 0} update${this.homeMangaUpdates === 1 ? '' : 's'} today` },
        { tab: 'offline', label: 'Offline', sub: 'Ready on this device' },
        { tab: 'files', label: 'Files', sub: counts.files ? `${counts.files} indexed files` : 'Browse PiNAS' },
      ];
    },

    // ── Glass Home (overview) ─────────────────────────────────────────
    // The feature card shows what to continue first, otherwise a pick.
    gsHomeHero() {
      const resume = this.continueItems()[0];
      if (resume) return { kind: 'continue', item: resume };
      const pick = this.homeMobileHeroItem();
      if (pick) return { kind: 'pick', item: pick };
      return { kind: 'none', item: null };
    },

    gsHomeHeroImage() {
      const item = this.gsHomeHero().item;
      return this.normalizeArtworkUrl(item?.image || item?.posterUrl || item?.coverUrl || item?.artworkUrl || '') || '';
    },

    gsHomeFeatureStyle() {
      const image = this.gsHomeHeroImage() || this.homeFallbackHeroImage();
      return `--gs-feature-image:url("${String(image).replace(/"/g, '%22')}")`;
    },

    gsHomeKicker() {
      const hero = this.gsHomeHero();
      if (hero.kind === 'continue') {
        return { music: 'Continue listening', audiobooks: 'Continue listening', books: 'Continue reading', manga: 'Continue reading' }[hero.item.target] || 'Continue watching';
      }
      if (hero.kind === 'pick') return `Picked for you · ${this.recommendationTargetLabel(hero.item.target)}`;
      return `${this.homeTimeGreeting()}, ${Alpine.store('app')?.user?.username || 'there'}`;
    },

    gsHomeTitle() {
      const hero = this.gsHomeHero();
      return hero.item ? hero.item.title : 'Everything in one place.';
    },

    gsHomeText() {
      const hero = this.gsHomeHero();
      if (hero.kind === 'continue') return hero.item.sub || this.recommendationTargetLabel(hero.item.target);
      if (hero.kind === 'pick') return hero.item.overview || this.homeSearchRowDetail({ ...hero.item, subtitle: hero.item.meta });
      return 'Search every library, or open an app to start watching, reading or listening.';
    },

    gsHomeOpenHero() {
      const hero = this.gsHomeHero();
      if (hero.kind === 'continue') return this.openContinueItem(hero.item);
      if (hero.kind === 'pick') return this.openHomeRecommendation(hero.item);
      return this.focusHomeSearch();
    },

    gsAgo(ts) {
      const seconds = Math.max(0, Date.now() / 1000 - Number(ts || 0));
      if (!ts) return '';
      if (seconds < 60) return 'Just now';
      if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
      if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
      return `${Math.floor(seconds / 86400)}d ago`;
    },

    homeDesktopHeroItem() {
      return this.continueItems()[0] || null;
    },

    homeMobileTitle() {
      return this.homeModeOptions().find(row => row.id === this.homeMode)?.label || 'Home';
    },

    homeMobileSubtitle() {
      return {
        home: `${this.homeTimeGreeting()} · ${Alpine.store('app')?.user?.username || 'PiMedia'}`,
        watch: 'Movies, shows and anime',
        read: 'Books, manga and audiobooks',
        listen: 'Music and audiobooks',
        queue: 'Downloads and things needing you',
      }[this.homeMode] || 'Your media server';
    },

    homeTimeGreeting() {
      const hour = new Date().getHours();
      if (hour < 12) return 'Good morning';
      if (hour < 18) return 'Good afternoon';
      return 'Good evening';
    },

    homeMobileHeroItem() {
      if (this.homeMode === 'queue') return null;
      const targets = new Set(this.homeModeRecommendationTargets());
      const rows = (this.homeRecommendations || [])
        .filter(item => item?.title && !item.provisional && targets.has(item.target))
        .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)));
      if (!rows.length) return null;
      return rows[this.homeHeroIndex % rows.length];
    },

    homeMobileNextHero() {
      const rows = this.homeMobileRecommendations(99);
      if (!rows.length) return this.focusHomeSearch(this.homeSearchTarget, false);
      this.homeHeroIndex = (this.homeHeroIndex + 1) % rows.length;
      this.startHomeHeroTimer();
    },

    homeMobileHeroStyle() {
      const image = this.normalizeArtworkUrl(this.homeMobileHeroItem()?.image || '');
      const fallback = this.homeFallbackHeroImage();
      return image
        ? `--home-mobile-hero-image:url("${String(image).replace(/"/g, '%22')}"),url("${fallback}")`
        : `--home-mobile-hero-image:url("${fallback}")`;
    },

    homeMobileHeroKicker() {
      return this.homeMode === 'queue' ? 'Needs action' : (this.homeMode === 'home' ? 'For you now' : `${this.homeMobileTitle()} at home`);
    },

    homeMobileHeroTitle() {
      const item = this.homeMobileHeroItem();
      if (item) return item.title;
      return {
        home: 'Everything starts with something worth opening.',
        watch: 'What do you want to watch?',
        read: 'Find your next chapter.',
        listen: 'Keep the sound going.',
        queue: 'See the answer, not the machinery.',
      }[this.homeMode] || 'Your PiMedia';
    },

    homeMobileHeroText() {
      const item = this.homeMobileHeroItem();
      if (item) return item.overview || item.meta || `Open this ${this.recommendationTargetLabel(item.target).toLowerCase()} recommendation.`;
      if (this.homeMode === 'queue') return 'Review-ready and stalled items come first. Healthy downloads stay compact.';
      if (this.homeRecommendationsLoading) return 'Personal recommendations are loading quietly.';
      return 'Search across PiMedia or open a workspace to get started.';
    },

    homeMobileOpenHero() {
      const item = this.homeMobileHeroItem();
      if (item) return this.openHomeRecommendation(item);
      if (this.homeMode === 'queue') {
        const review = this.reviewTorrentItems()[0];
        if (review) return this.openReviewTorrent(review);
        return Alpine.store('app').showTab('queue');
      }
      this.focusHomeSearch();
    },

    homeMobileRecommendations(limit = 8) {
      const targets = new Set(this.homeModeRecommendationTargets());
      const continued = new Set(this.continueItems().map(item => `${item.target}:${String(item.title || '').trim().toLowerCase()}`));
      return (this.homeRecommendations || [])
        .filter(item => item?.title
          && !item.provisional
          && !String(item.id || '').startsWith('continue:')
          && !continued.has(`${item.target}:${String(item.title || '').trim().toLowerCase()}`)
          && targets.has(item.target))
        .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)))
        .slice(0, limit);
    },

    homeMobileServiceHealth() {
      const rows = (this.serviceCards || []).filter(Boolean);
      if (!rows.length) return this.loading ? 'Checking' : '—';
      const healthy = rows.filter(row => row.ok !== false).length;
      return `${healthy}/${rows.length}`;
    },

    homeMobileAttentionText() {
      const rows = this.attentionItems();
      if (!rows.length) return 'Nothing is stalled or waiting for review.';
      if (rows.length === 1) return rows[0].message || rows[0].title;
      return rows.slice(0, 2).map(row => row.title).filter(Boolean).join(' · ');
    },

    homeMobileOpenAttention() {
      const item = this.attentionItems()[0];
      if (item) return this.openAttentionItem(item);
      this.homeMobileSetMode('queue');
    },

    chooseHomeMode(mode) {
      const option = this.homeModeOptions().find(row => row.id === mode) || this.homeModeOptions()[0];
      this.homeMode = 'home';
      if (option.id === 'queue') {
        this.homeSearchTarget = option.target;
        this.homeSearchStatus = option.message;
        return;
      }
      this.homeSearchTarget = option.target;
      if (!this.homeSearchQuery.trim()) this.homeSearchStatus = option.message;
      if (this.homeSearchQuery.trim()) this.runHomeSearch(option.target, this.homeSearchQuery);
      this.homeMode = 'home';
    },

    homeSearchPlaceholder() {
      return {
        torrents: 'Search a movie or TV show...',
        manga: 'Search manga, manhwa, or webtoons...',
        books: 'Search an author, book, or series...',
        audiobooks: 'Search an audiobook or narrator...',
        music: 'Search an artist, album, or track...',
        files: 'Search local media files...',
      }[this.homeSearchTarget] || 'Search PiMedia...';
    },

    homeSearchHint() {
      const target = this.activeSearchTarget();
      if (this.homeSearchQuery.trim()) return `Press Enter to search ${target.label}.`;
      return target.hint;
    },

    openHomeSearchDropdown() {
      this.homeSearchFocused = true;
    },

    closeHomeSearchDropdown() {
      this.homeSearchFocused = false;
    },

    handleHomeSearchInput() {
      this.homeSearchFocused = true;
      clearTimeout(this._homeSearchTimer);
      const q = this.homeSearchQuery.trim();
      if (!this.homeSearchQuery.trim()) {
        this.homeSearchStatus = this.activeSearchTarget().hint;
        this.homeSearchResults = [];
        return;
      }
      if (q.length < 2) return;
      const cached = this.cachedHomeSearchResults(this.homeSearchTarget, q);
      if (cached) {
        this.homeSearchResults = cached;
        this.homeSearchStatus = `${cached.length} cached suggestion${cached.length === 1 ? '' : 's'} for ${q}`;
      }
      this._homeSearchTimer = setTimeout(() => this.loadHomeSearchSuggestions(this.homeSearchTarget, q), cached ? 420 : 180);
    },

    homeSearchCacheKey(target, q) {
      return `${target || 'torrents'}:${String(q || '').trim().toLowerCase()}`;
    },

    cachedHomeSearchResults(target, q) {
      const row = this._homeSearchCache[this.homeSearchCacheKey(target, q)];
      if (!row || Date.now() - Number(row.ts || 0) > 10 * 60 * 1000) return null;
      return row.items || [];
    },

    setHomeSearchCache(target, q, items) {
      this._homeSearchCache[this.homeSearchCacheKey(target, q)] = { ts: Date.now(), items: items || [] };
      try {
        const entries = Object.entries(this._homeSearchCache)
          .filter(([, value]) => Date.now() - Number(value?.ts || 0) <= 10 * 60 * 1000)
          .slice(-30);
        localStorage.setItem('hl_home_search_cache_v2', JSON.stringify(Object.fromEntries(entries)));
      } catch {}
    },

    async loadHomeSearchSuggestions(target = this.homeSearchTarget, query = this.homeSearchQuery) {
      const q = String(query || '').trim();
      if (!q || q.length < 2) return;
      const normalized = target || 'torrents';
      const cached = this.cachedHomeSearchResults(normalized, q);
      if (cached) {
        this.homeSearchResults = cached;
        this.homeSearchFocused = true;
        return;
      }
      const seq = ++this._homeSearchSeq;
      this.homeSearchLoading = true;
      this.homeSearchStatus = `Finding ${this.activeSearchTarget().label} suggestions...`;
      try {
        const rows = await this.fetchHomeSearchResults(normalized, q);
        if (seq !== this._homeSearchSeq || q !== this.homeSearchQuery.trim()) return;
        const items = rows.slice(0, 10);
        this.setHomeSearchCache(normalized, q, items);
        this.homeSearchResults = items;
        this.homeSearchFocused = true;
        this.homeSearchStatus = items.length ? `${items.length} suggestion${items.length === 1 ? '' : 's'} for ${q}` : `No suggestions found for ${q}`;
      } catch (e) {
        if (seq !== this._homeSearchSeq) return;
        this.homeSearchStatus = e.message || 'Suggestions unavailable';
      } finally {
        if (seq === this._homeSearchSeq) this.homeSearchLoading = false;
      }
    },

    // One short detail line for a search row: the kind already shows as a tag,
    // so drop it and any repeated parts from the subtitle.
    homeSearchRowDetail(item) {
      const kind = String(this.recommendationTargetLabel(item?.target) || '').toLowerCase();
      const skip = new Set([kind, 'movie', 'tv', 'movies', 'track', 'music', 'result']);
      const seen = new Set();
      const parts = String(item?.subtitle || item?.meta || '').split(' · ')
        .map(part => part.trim())
        .filter(part => {
          const key = part.toLowerCase();
          if (!part || skip.has(key) || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
      return parts.slice(0, 3).join(' · ') || this.recommendationTargetLabel(item?.target);
    },

    homeSearchDropdownItems() {
      if (this.homeSearchQuery.trim()) {
        return (this.homeSearchResults || []).slice(0, 8).map(item => ({ ...item, sourceLabel: 'Result' }));
      }
      const recs = (this.homeRecommendations || [])
        .filter(item => !this.homeSearchTarget || item.target === this.homeSearchTarget || this.homeSearchTarget === 'torrents')
        .slice(0, 6)
        .map(item => this.normalizeHomeSearchResult(item.target || 'torrents', {
          ...item.raw,
          id: item.id,
          title: item.title,
          posterUrl: this.normalizeArtworkUrl(item.image),
          coverUrl: this.normalizeArtworkUrl(item.image),
          source: item.meta || item.reason || '',
        }));
      if (recs.length) return recs.map(item => ({ ...item, sourceLabel: 'Recommended' }));
      return this.recommendationShortcutCards().slice(0, 5).map(item => ({
        id: item.id,
        target: item.target,
        title: item.title,
        subtitle: item.message,
        image: '',
        raw: item,
        sourceLabel: 'Shortcut',
      }));
    },

    async runHomeSearch(target = this.homeSearchTarget, query = this.homeSearchQuery) {
      const q = String(query || '').trim();
      const normalized = target || 'torrents';
      this.homeSearchTarget = normalized;
      this.homeSearchQuery = q;
      if (!q) {
        this.homeSearchResults = [];
        this.homeSearchStatus = `Type something to search ${this.activeSearchTarget().label}.`;
        this.focusHomeSearch();
        return;
      }
      const seq = ++this._homeSearchSeq;
      this.homeSearchLoading = true;
      this.homeSearchResults = [];
      this.homeSearchStatus = `Searching ${this.activeSearchTarget().label}...`;
      try {
        const rows = await this.fetchHomeSearchResults(normalized, q);
        if (seq !== this._homeSearchSeq) return;
        this.homeSearchResults = rows.slice(0, 18);
        this.homeSearchFocused = true;
        this.homeSearchStatus = this.homeSearchResults.length
          ? `${this.homeSearchResults.length} result${this.homeSearchResults.length === 1 ? '' : 's'} for ${q}`
          : `No ${this.activeSearchTarget().label} results found for ${q}`;
        this.setHomeSearchCache(normalized, q, this.homeSearchResults);
      } catch (e) {
        if (seq !== this._homeSearchSeq) return;
        this.homeSearchStatus = e.message || 'Search failed';
        Alpine.store('app').toast(this.homeSearchStatus, 'bad');
      } finally {
        if (seq === this._homeSearchSeq) this.homeSearchLoading = false;
      }
    },

    focusHomeSearch(target = this.homeSearchTarget, updateMode = true) {
      this.homeSearchTarget = target || this.homeSearchTarget;
      const mobile = window.matchMedia?.('(max-width: 760px)').matches;
      if (updateMode && !mobile) this.homeMode = 'home';
      requestAnimationFrame(() => {
        const input = mobile
          ? document.querySelector('[data-home-mobile-search]')
          : document.querySelector('.homeCinemaSearchField input');
        input?.focus?.();
        input?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      });
    },

    focusHomeSubpageSearch(target = this.homeSearchTarget) {
      this.homeSearchTarget = target || this.homeSearchTarget;
      requestAnimationFrame(() => {
        const input = document.querySelector('.homeSubpageSearch input');
        input?.focus?.();
        input?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      });
    },

    scrollHomeSection(selector) {
      this.homeMode = 'home';
      requestAnimationFrame(() => document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    homeMusicResultKey(item = {}) {
      return [
        item?.title || item?.label || item?.track || item?.name || '',
        item?.artist || item?.uploader || item?.channel || '',
      ].join('|').trim().toLowerCase();
    },

    homeMusicSearchRank(q, item = {}) {
      const needle = String(q || '').trim().toLowerCase();
      const title = String(item?.title || item?.label || item?.track || item?.name || '').toLowerCase();
      const type = String(item?.type || item?.kind || item?.result_type || '').toLowerCase();
      const hasPlayable = !!(item?.url || item?.webpage_url || item?.id);
      let score = 50;
      if (/(track|song|video|single)/.test(type)) score -= 25;
      if (/(artist|channel|profile|user)/.test(type)) score += title === needle ? -45 : 20;
      if (title === needle) score -= 20;
      else if (title.startsWith(needle)) score -= 12;
      else if (title.includes(needle)) score -= 6;
      if (hasPlayable) score -= 8;
      if (item?.artworkThumbUrl || item?.artworkUrl || item?.imageUrl || item?.thumbnail || item?.coverUrl) score -= 4;
      return score;
    },

    mergeHomeMusicSearchResults(q, seedRows = [], sourceRows = []) {
      const merged = new Map();
      const absorb = (row = {}) => {
        const key = this.homeMusicResultKey(row);
        if (!key) return;
        const current = merged.get(key);
        if (!current) {
          merged.set(key, row);
          return;
        }
        merged.set(key, {
          ...row,
          ...current,
          title: current.title || row.title || row.label || row.track || row.name || '',
          artist: current.artist || row.artist || row.uploader || row.channel || '',
          album: current.album || row.album || '',
          type: current.type || row.type || row.kind || (current.url || row.url || current.webpage_url || row.webpage_url ? 'track' : ''),
          url: current.url || current.webpage_url || row.url || row.webpage_url || '',
          artworkThumbUrl: current.artworkThumbUrl || row.artworkThumbUrl || current.thumbnail || row.thumbnail || '',
          artworkUrl: current.artworkUrl || current.imageUrl || current.thumbnail || current.coverUrl || row.artworkUrl || row.imageUrl || row.thumbnail || row.coverUrl || '',
          imageUrl: current.imageUrl || current.artworkUrl || current.thumbnail || current.coverUrl || row.imageUrl || row.artworkUrl || row.thumbnail || row.coverUrl || '',
          thumbnail: current.thumbnail || current.artworkUrl || current.imageUrl || row.thumbnail || row.artworkUrl || row.imageUrl || '',
          coverUrl: current.coverUrl || current.artworkUrl || current.imageUrl || row.coverUrl || row.artworkUrl || row.imageUrl || '',
        });
      };
      seedRows.forEach(absorb);
      sourceRows.forEach(absorb);
      return Array.from(merged.values())
        .sort((a, b) => this.homeMusicSearchRank(q, a) - this.homeMusicSearchRank(q, b))
        .slice(0, 18);
    },

    async fetchHomeSearchResults(target, q) {
      if (target === 'torrents') {
        const [seedResult, torrentResult] = await Promise.allSettled([
          API.torrentRecommendationSeeds(q, 30),
          API.torrentSearch(q, 'all', 'all', 1),
        ]);
        const seeds = seedResult.status === 'fulfilled'
          ? (seedResult.value.items || []).map(item => ({
              ...item,
              source: 'tmdb',
              category: item.type === 'tv' ? 'tv' : 'movies',
              overview: [item.matchReason, item.overview].filter(Boolean).join(' · '),
              _tmdbSeed: true,
            }))
          : [];
        const torrents = torrentResult.status === 'fulfilled' ? (torrentResult.value.results || []) : [];
        const seen = new Set();
        return [...seeds, ...torrents].filter(item => {
          const key = item.info_hash || item.magnet || `${item.source}:${String(item.title || item.name || '').toLowerCase()}`;
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        }).slice(0, 18).map(item => this.normalizeHomeSearchResult(target, item));
      }
      if (target === 'manga') {
        const data = await API.mangaSearch(q, '', 18);
        return (data.results || []).map(item => this.normalizeHomeSearchResult(target, item));
      }
      if (target === 'books') {
        const data = await API.booksSearch(q, 'oceanofpdf', 18);
        let rows = (data.results || []).map(item => ({ ...item, _src: 'oceanofpdf' }));
        if (!rows.length) {
          const fallback = await API.torrentSearch(q, 'piratebay', 'ebooks', 1).catch(() => ({ results: [] }));
          rows = (fallback.results || []).map(item => ({ ...item, _src: 'piratebay' }));
        }
        return rows.map(item => this.normalizeHomeSearchResult(target, item));
      }
      if (target === 'audiobooks') {
        const data = await this.fetchHomeAudiobookResults(q);
        return (data.results || []).map(item => this.normalizeHomeSearchResult(target, item));
      }
      if (target === 'music') {
        const [catalogResult, seedResult] = await Promise.allSettled([
          API.musicCatalogSearch(q, 18),
          API.musicRecommendationSeeds(q, 10),
        ]);
        const seeds = seedResult.status === 'fulfilled'
          ? ((seedResult.value.seeds || seedResult.value.items || []).map(item => ({
              ...item,
              title: item.title || item.label || item.track || item.name || '',
              type: item.type || item.kind || 'track',
            })))
          : [];
        const catalogRows = catalogResult.status === 'fulfilled'
          ? ((catalogResult.value.results || []).map(item => ({
              ...item,
              title: item.title || item.label || item.track || item.name || '',
              type: item.type || item.kind || 'track',
            })))
          : [];
        return this.mergeHomeMusicSearchResults(q, catalogRows, seeds).map(item => this.normalizeHomeSearchResult(target, item));
      }
      if (target === 'files') {
        const data = await API.filesSearch(q, 18);
        return (data.results || []).map(item => this.normalizeHomeSearchResult(target, item));
      }
      return [];
    },

    async fetchHomeAudiobookResults(q) {
      const data = await API.bookRecommendationSeeds('audiobooks', q, 18);
      return { results: data.items || data.seeds || [] };
    },

    normalizeHomeSearchResult(target, item) {
      const title = item?.title || item?.name || item?.filename || item?.path || item?.track?.name || 'Result';
      const subtitle = [
        this.recommendationTargetLabel(target),
        item?.source || item?._src || item?.provider,
        item?.category,
        item?.extension,
        item?.size_bytes ? fmtBytes(item.size_bytes) : '',
        item?.seeders != null ? `${item.seeders} seeders` : '',
        item?.latest_chapter ? `Ch. ${item.latest_chapter}` : '',
        item?.artist || item?.album || item?.author || item?.uploader || item?.channel,
        item?.path,
      ].filter(Boolean).join(' · ');
      return {
        id: item?.id || item?.info_hash || item?.magnet || item?.url || item?.path || `${target}:${title}`,
        target,
        title,
        source: item?.source || item?._src || item?.provider || '',
        sourceId: item?.source_id || item?.sourceId || item?.id || '',
        subtitle,
        overview: item?.overview || item?.description || item?.summary || '',
        image: (target === 'manga' ? (url => this.mangaArtworkUrl(url)) : (url => this.normalizeArtworkUrl(url)))(item?.artworkThumbUrl || item?.posterUrl || item?.poster_url || item?.coverUrl || item?.cover_url || item?.cover || item?.thumbnail || item?.artworkUrl || item?.imageUrl || item?.image || ''),
        raw: item,
      };
    },

    homeSearchTargetTab(target) {
      return {
        torrents: 'torrent_cinema',
        manga: 'manga_cinema',
        music: 'music_cinema',
        books: 'books',
        audiobooks: 'books',
        files: 'files',
      }[target] || 'activity';
    },

    homeSearchDetailItem(result) {
      const raw = result?.raw || {};
      const target = result?.target || 'torrents';
      if (target === 'torrents') {
        return {
          ...raw,
          title: result.title,
          category: raw.category || (raw.type === 'tv' ? 'tv' : 'movies'),
          source: raw.source || 'tmdb',
          posterUrl: this.normalizeArtworkUrl(result.image || raw.posterUrl || raw.poster_url || ''),
          overview: result.overview || raw.overview || '',
          tmdbId: raw.tmdbId || raw.id || null,
          type: raw.type || 'movie',
        };
      }
      if (target === 'manga') {
        return {
          ...raw,
          title: result.title || raw.title || raw.name || '',
          source: raw.source || raw.provider || result.source || '',
          source_id: raw.source_id || raw.sourceId || raw.id || result.sourceId || result.id || '',
          cover_url: this.normalizeArtworkUrl(result.image || raw.cover_url || raw.coverUrl || raw.thumbnail || ''),
          image: this.normalizeArtworkUrl(result.image || raw.cover_url || raw.coverUrl || raw.thumbnail || ''),
        };
      }
      if (target === 'music') {
        return {
          ...raw,
          title: result.title || raw.title || raw.name || raw.label || '',
          label: raw.label || result.title || raw.title || '',
          type: raw.type || raw.kind || 'track',
          artist: raw.artist || raw.uploader || raw.channel || '',
          album: raw.album || '',
          url: raw.url || raw.webpage_url || '',
          artworkUrl: this.normalizeArtworkUrl(raw.artworkUrl || raw.imageUrl || result.image || raw.thumbnail || raw.coverUrl || ''),
        };
      }
      if (target === 'books') {
        return {
          ...raw,
          title: result.title || raw.title || raw.name || '',
          author: raw.author || raw.artist || '',
          coverUrl: this.normalizeArtworkUrl(result.image || raw.coverUrl || raw.cover_url || raw.thumbnail || ''),
          _src: raw._src || raw.source || result.source || 'oceanofpdf',
        };
      }
      if (target === 'audiobooks') {
        return {
          ...raw,
          _kind: 'audiobook',
          title: result.title || raw.title || raw.name || '',
          author: raw.author || raw.artist || raw.uploader || '',
          coverUrl: this.normalizeArtworkUrl(result.image || raw.coverUrl || raw.cover_url || raw.thumbnail || ''),
          searchQuery: raw.searchQuery || [result.title || raw.title || raw.name, raw.author || raw.artist].filter(Boolean).join(' '),
        };
      }
      return raw || result;
    },

    deliverHomeOpen(detail) {
      if (!detail?.target) return;
      try {
        window.dispatchEvent(new CustomEvent('pimedia:home-open', { detail }));
      } catch {}
      const selector = {
        torrents: '.torrentCinemaPage',
        manga: '.mangaCinemaPage',
        music: '.musicCinemaPage',
        books: '.booksCinemaPage',
        audiobooks: '.booksCinemaPage',
      }[detail.target];
      if (!selector) return;
      const view = Alpine.$data(document.querySelector(selector));
      if (detail.target === 'books' && typeof view?.openBookDetail === 'function') {
        view.openBookDetail(detail.item || detail.result?.raw || detail.result, { resolve: true });
        if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
        return;
      }
      if (detail.target === 'audiobooks' && typeof view?.openAudiobookDetail === 'function') {
        view.openAudiobookDetail(detail.item || detail.result?.raw || detail.result, { search: true });
        if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
        return;
      }
      const handler = detail.target === 'manga'
        ? view?.handleCinemaHomeOpen
        : view?.handleHomeOpen;
      if (typeof handler === 'function') handler.call(view, detail);
    },

    openHomeSearchResult(result) {
      if (!result) return;
      this.closeHomeSearchDropdown();
      const q = result.title || this.homeSearchQuery;
      const targetTab = this.homeSearchTargetTab(result.target);
      const item = this.homeSearchDetailItem(result);
      const detail = {
        target: result.target,
        query: q,
        result,
        item,
        results: result.target === 'torrents' ? (this.homeSearchResults || []).map(row => row.raw).filter(Boolean) : [],
        openId: `${Date.now()}:${result.target}:${result.id}`,
      };
      window.PiMediaPendingHomeOpen = detail;
      Alpine.store('app').showTab(targetTab);
      [40, 160, 700, 1800, 3500].forEach(delay => {
        window.setTimeout(() => this.deliverHomeOpen(detail), delay);
      });
    },

    recommendationShortcutCards() {
      const shortcuts = this.dashboard?.recommendation_shortcuts || [];
      const fallback = [
        { id: 'torrents', title: 'Find a movie or show', message: 'Search movies, shows, and torrent recommendations.', target: 'torrents' },
        { id: 'manga', title: 'Find manga like a series', message: 'Search manga or open similar recommendations.', target: 'manga' },
        { id: 'books', title: 'Find your next book', message: 'Search ebooks and saved-list recommendations.', target: 'books' },
        { id: 'audiobooks', title: 'Find audiobooks', message: 'Search narrated versions and similar authors.', target: 'audiobooks' },
      ];
      const rows = shortcuts.length ? shortcuts : fallback;
      return rows.slice(0, 5).map(item => ({
        ...item,
        target: item.target === 'torrent' ? 'torrents' : (item.target || item.id || 'torrents'),
      }));
    },

    seedHomeRecommendationsFromDashboard() {
      if ((this.homeRecommendations || []).length) return;
      const shortcutRows = (this.dashboard?.recommendation_shortcuts || []).map(item => {
        const target = item.target === 'torrent' ? 'torrents' : (item.target || item.id || 'torrents');
        return {
          id: item.id || `${target}:${item.title}`,
          target,
          title: item.title || item.label || 'Recommendation',
          meta: item.message || item.subtitle || this.recommendationTargetLabel(target),
          image: this.normalizeArtworkUrl(item.posterUrl || item.poster_url || item.coverUrl || item.cover_url || ''),
          overview: item.overview || item.description || '',
          query: item.searchQuery || item.query || item.title || '',
          provisional: true,
          raw: item,
        };
      });
      const continueRows = this.continueItems().map(item => ({
        id: `continue:${item.id}`,
        target: item.target || 'music',
        title: item.title,
        meta: item.sub || 'Continue',
        image: this.normalizeArtworkUrl(item.image || ''),
        query: item.title,
        raw: item,
      }));
      this.homeRecommendations = shortcutRows.concat(continueRows).filter(row => row.title).slice(0, 8);
      if (this.homeRecommendations.length) {
        this.homeRecommendationsStatus = 'Loading fresh recommendations...';
        this.startHomeHeroTimer();
      }
    },

    async loadHomeRecommendations(refresh = false) {
      if (this.homeRecommendationsLoading) return;
      if (!refresh && this._homeRecommendationsCachedAt && Date.now() - this._homeRecommendationsCachedAt < 30 * 60 * 1000) return;
      if (refresh) API.invalidateCache?.('/api/v1/manga/recommendations');
      const showLoading = refresh || !this.homeRecommendations.length;
      this.homeRecommendationsLoading = showLoading;
      this.homeRecommendationsStatus = refresh
        ? 'Refreshing recommendations...'
        : (this.homeRecommendations.length ? 'Ready · refreshing quietly' : 'Loading recommendations...');
      const fastProviders = [
        ['torrents', () => API.torrentRecommendations(refresh), 0],
        ['music', () => API.musicRecommendations(), 0],
      ];
      const slowProviders = [
        ['manga', () => API.mangaRecommendations(8), 450],
        ['books', () => API.bookRecommendations('books', refresh), 900],
        ['audiobooks', () => API.bookRecommendations('audiobooks', refresh), 1350],
      ];
      const providers = fastProviders.concat(slowProviders);
      const rows = refresh ? [] : this.homeRecommendations.filter(row => !row.provisional);
      let completed = 0;
      const publish = () => {
        const seen = new Set();
        const next = rows.filter(row => {
          const key = `${row.target}:${String(row.title || '').toLowerCase()}`;
          if (!row.title || seen.has(key)) return false;
          seen.add(key);
          return true;
        }).sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image))).slice(0, 12);
        if (next.length) this.homeRecommendations = next;
        this.homeRecommendationsStatus = next.length
          ? `${next.length} recommendation${next.length === 1 ? '' : 's'} ready${completed < providers.length ? ' · loading more' : ''}`
          : (completed < providers.length ? 'Loading recommendations...' : 'No recommendations available yet');
        if (this.homeHeroIndex >= this.heroRecommendationItems().length) this.homeHeroIndex = 0;
        this.preloadHomeArtwork();
        this.startHomeHeroTimer();
        if (next.length) {
          this._homeRecommendationsCachedAt = Date.now();
          try { localStorage.setItem('hl_home_recommendations_v5', JSON.stringify({ savedAt: this._homeRecommendationsCachedAt, items: next })); } catch {}
        }
      };
      try {
        await Promise.all(providers.map(async ([target, load, delay]) => {
          if (!refresh && delay) await new Promise(resolve => window.setTimeout(resolve, delay));
          try {
            const value = await load();
            rows.push(...this.homeRecommendationRows(target, { status: 'fulfilled', value }));
          } catch { /* One external catalog must not hold the other cards. */ }
          finally {
            completed += 1;
            publish();
          }
        }));
      } finally {
        this.homeRecommendationsLoading = false;
      }
    },

    homeRecommendationRows(target, settled) {
      if (settled.status !== 'fulfilled') return [];
      const data = settled.value || {};
      const sectionRows = (data.sections || [])
        .flatMap(section => (section.items || []).map(item => ({ item, section: section.title || section.name || '' })));
      // Music and several providers return a flat array instead of
      // Books-style sections. Keep those successful rows and their artwork.
      const directRows = (data.items || data.recommendations || data.results || [])
        .map(item => ({ item, section: `${this.recommendationTargetLabel(target)} recommendations` }));
      const seen = new Set();
      return sectionRows.concat(directRows).filter(({ item }) => {
        const key = item?.id || `${item?.title || item?.name || ''}:${item?.artist || item?.author || ''}`;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, target === 'manga' ? 4 : 3)
        .map(({ item, section }) => this.normalizeHomeRecommendation(target, item, section));
    },

    normalizeHomeRecommendation(target, item, section = '') {
      const title = item?.title || item?.name || item?.track?.name || item?.album?.name || item?.artist?.name || 'Recommendation';
      const artist = item?.artist?.name || item?.artist || item?.author || (item?.authors || [])[0] || '';
      const year = item?.year || String(item?.release_date || item?.first_air_date || '').slice(0, 4);
	      const suppliedArtwork = item?.backdropUrl || item?.backdrop_url || item?.backdropPath || item?.backdrop_path
	        || item?.posterUrl || item?.poster_url || item?.coverUrl || item?.cover_url
	        || item?.artworkThumbUrl || item?.artworkUrl || item?.artwork_url || item?.imageUrl
	        || item?.album?.coverUrl || item?.album?.image || item?.track?.artworkUrl
	        || item?.preview?.thumbnailUrl || item?.thumbnail || item?.image || '';
	      // Local music recommendations already carry the Navidrome album ID,
	      // even when their serialized artworkUrl is empty. Use the authenticated
	      // cached cover route instead of showing an unadorned music card.
	      // Manga: use the same cover order as the Manga app (stored cover,
	      // then each source's cover) and keep the others as fallbacks, since
	      // a single manga CDN often refuses a cover.
	      const mangaCovers = target === 'manga'
	        ? [...new Set([
	          item?.cover_object_url, item?.cover_url, item?.coverUrl,
	          ...(item?.available_sources || []).map(src => src?.cover_url || src?.coverUrl || ''),
	        ].map(url => this.mangaArtworkUrl(url)).filter(Boolean))]
	        : [];
	      const rawImage = target === 'manga' ? (mangaCovers[0] || '') : (suppliedArtwork || (
	        target === 'music' && item?.album?.id && typeof API !== 'undefined' && API.naviCoverUrl
	          ? API.naviCoverUrl(item.album.id)
	          : ''
	      ));
	      const image = rawImage;
      const meta = [
        section,
        target === 'torrents' ? (item?.type === 'tv' ? 'TV' : 'Movie') : '',
        target === 'manga' && item?.latest_chapter ? `Ch. ${item.latest_chapter}` : '',
        artist,
        year,
        item?.rating ? `TMDB ${item.rating}` : '',
        item?.reason,
      ].filter(Boolean).join(' · ');
      return {
        id: item?.id || `${target}:${title}`,
        target,
        title,
        meta,
        overview: item?.overview || item?.description || item?.summary || '',
	        image: this.normalizeArtworkUrl(image),
        imageAlternates: mangaCovers.slice(1, 3),
        query: item?.searchQuery || title,
        raw: item,
      };
    },

    preloadHomeArtwork() {
      // Warm only the visible hero and its next slide. Preloading every rail
      // image competed with the artwork already on screen on phones.
      const urls = this.heroRecommendationItems()
        .map(item => this.heroArtworkUrl(item?.image || ''))
        .filter(Boolean)
        .slice(0, 3);
      urls.forEach(url => {
        if (this._homeImagePreloadCache.has(url)) return;
        this._homeImagePreloadCache.add(url);
        try {
          const img = new Image();
          img.decoding = 'async';
          img.loading = 'eager';
          img.src = url;
        } catch { /* browser image cache is opportunistic */ }
      });
    },

    heroRecommendationItems() {
      const rows = (this.homeRecommendations || []).filter(item => item?.title);
      if (rows.length) return rows.slice(0, 8);
      return this.homePrototypePosters().map(item => ({
        ...item,
        meta: item.subtitle || this.recommendationTargetLabel(item.target),
        query: item.title,
      })).slice(0, 4);
    },

    startHomeHeroTimer() {
      clearInterval(this._homeHeroTimer);
      if (this.heroRecommendationItems().length < 2) return;
      this._homeHeroTimer = setInterval(() => this.nextHomeHero(1), 7000);
    },

    nextHomeHero(direction = 1, userDriven = false) {
      const rows = this.heroRecommendationItems();
      if (!rows.length) {
        this.homeHeroIndex = 0;
        return;
      }
      this.homeHeroIndex = (this.homeHeroIndex + direction + rows.length) % rows.length;
      if (userDriven) this.startHomeHeroTimer();
    },

    startHomeHeroSwipe(event) {
      this._homeHeroTouchX = event?.touches?.[0]?.clientX || event?.clientX || 0;
    },

    finishHomeHeroSwipe(event) {
      const start = this._homeHeroTouchX || 0;
      const end = event?.changedTouches?.[0]?.clientX || event?.clientX || 0;
      const diff = end - start;
      this._homeHeroTouchX = 0;
      if (Math.abs(diff) < 36) return;
      this.nextHomeHero(diff < 0 ? 1 : -1, true);
    },

    openHomeRecommendation(item) {
      if (!item) return;
      if ((item.target || '') === 'torrents') {
        const title = item.title || item.query || '';
        const typeText = String(item.type || item.media_type || item.subtitle || '').toLowerCase();
        const type = typeText.includes('tv') || typeText.includes('show') || typeText.includes('episode') || typeText.includes('season') ? 'tv' : 'movie';
        Alpine.store('app').showTab('torrent_cinema');
        window.dispatchEvent(new CustomEvent('pimedia:home-open', {
          detail: {
            target: 'torrents',
            query: item.query || title,
            openId: `home-rec-${Date.now()}-${Math.random().toString(16).slice(2)}`,
            item: {
              ...(item.raw || {}),
              title,
              category: item.category || (type === 'tv' ? 'tv' : 'movies'),
              source: item.source || 'tmdb',
              posterUrl: this.normalizeArtworkUrl(item.image || item.posterUrl || item.raw?.posterUrl || ''),
              overview: item.overview || item.description || item.raw?.overview || item.subtitle || '',
              tmdbId: item.tmdbId || item.id || item.raw?.tmdbId || item.raw?.id || null,
              type: item.type || type,
              year: item.year || item.raw?.year || '',
            },
          },
        }));
        return;
      }
      const result = this.normalizeHomeSearchResult(item.target || 'torrents', {
        ...(item.raw || {}),
        ...item,
        posterUrl: this.normalizeArtworkUrl(item.image || item.posterUrl || item.raw?.posterUrl || ''),
        coverUrl: this.normalizeArtworkUrl(item.image || item.coverUrl || item.raw?.coverUrl || ''),
      });
      this.openHomeSearchResult({ ...result, sourceLabel: 'Recommended' });
    },

    homePrototypePosters() {
      const realItems = []
        .concat(this.continueItems().map(item => ({
          ...item,
          subtitle: item.sub || item.subtitle || 'Resume',
          target: item.target || 'torrents',
        })))
        .concat((this.homeRecommendations || []).map(item => ({
          ...item,
          subtitle: item.subtitle || item.meta || this.recommendationTargetLabel(item.target),
        })))
        .filter(item => !item.provisional)
        .sort((a, b) => Number(Boolean(b.image)) - Number(Boolean(a.image)));
      const fallback = [
        { id: 'prototype-dune', title: 'Dune: Part Two', subtitle: 'Resume · 42 min left', target: 'torrents' },
        { id: 'prototype-shogun', title: 'Shogun', subtitle: 'Next episode ready', target: 'torrents' },
        { id: 'prototype-one-piece', title: 'One Piece', subtitle: 'New chapter found', target: 'manga' },
        { id: 'prototype-massive-attack', title: 'Massive Attack', subtitle: 'Recommended album', target: 'music' },
      ];
      const seen = new Set();
      return realItems.concat(fallback).filter(item => {
        const key = `${item.target || 'media'}:${item.id || item.title}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 4);
    },

    recommendationTargetLabel(target) {
      return {
        torrents: 'Movie / TV',
        manga: 'Manga',
        books: 'Book',
        audiobooks: 'Audiobook',
        music: 'Music',
      }[target] || 'Media';
    },

    featuredHomeRecommendation() {
      const rows = this.heroRecommendationItems();
      if (!rows.length) return null;
      return rows[Math.max(0, Math.min(this.homeHeroIndex, rows.length - 1))] || rows[0];
    },

    homeHeroTitle() {
      return this.featuredHomeRecommendation()?.title || 'Everything starts with something worth opening';
    },

    homeHeroSubtitle() {
      const item = this.featuredHomeRecommendation();
      if (item?.meta) return item.meta;
      return 'Search across media, continue where you left off, or pick from recommendations without the page feeling like a system monitor.';
    },

    homeHeroKicker() {
      const item = this.featuredHomeRecommendation();
      return item ? this.recommendationTargetLabel(item.target) : 'Tonight on PiMedia';
    },

    homeHeroStyle() {
      const image = this.heroArtworkUrl(this.featuredHomeRecommendation()?.image || '');
      if (!image) return `--home-hero-image:url("${this.homeFallbackHeroImage()}")`;
      const safe = String(image).replace(/"/g, '%22');
      return `--home-hero-image:url("${safe}")`;
    },

    heroArtworkUrl(value) {
      const image = this.normalizeArtworkUrl(value || '');
      if (!image) return '';
      return image.replace(/\/t\/p\/(?:w185|w342|w500)\//, '/t/p/w780/');
    },

    // Manga hosts refuse hotlinked covers, so remote manga art goes through
    // the same allow-listed image proxy the Manga app uses.
    mangaArtworkUrl(value) {
      const raw = String(value || '').trim();
      // Placeholders and og:image share cards (wide banners with the title
      // printed on them) are not covers.
      let decoded = raw;
      try { decoded = decodeURIComponent(raw); } catch {}
      if (!raw || /default-placeholder|\/placeholder|\/og-image\/|\/api\/og/i.test(decoded)) return '';
      try {
        const url = new URL(raw, window.location.origin);
        if (url.origin === window.location.origin || !/^https?:$/.test(url.protocol)) return url.href;
        return `/api/v1/manga/image?url=${encodeURIComponent(url.href)}`;
      } catch {
        return raw;
      }
    },

    normalizeArtworkUrl(value) {
      const raw = String(value || '').trim();
      if (!raw) return '';
      try {
        const url = new URL(raw, window.location.origin);
        const match = url.pathname.match(/^\/Items\/([^/]+)\/Images\/Primary\/?$/i);
        if (match) {
          const tag = url.searchParams.get('tag') || '';
          this.ensureJellyfinImageCookie();
          return `/api/v1/jellyfin/items/${encodeURIComponent(match[1])}/image${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`;
        }
        if (url.origin === window.location.origin && url.pathname.includes('/api/v1/jellyfin/items/')) this.ensureJellyfinImageCookie();
      } catch {}
      return raw;
    },

    ensureJellyfinImageCookie() {
      const token = localStorage.getItem('hl_token') || '';
      if (!token) return;
      document.cookie = `hl_image_token=${encodeURIComponent(token)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/jellyfin/items`;
    },

    homeFallbackHeroImage() {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1300" height="760" viewBox="0 0 1300 760"><rect width="1300" height="760" fill="#111724"/><circle cx="1000" cy="170" r="320" fill="#385d92" opacity=".62"/><circle cx="760" cy="360" r="260" fill="#bd7e50" opacity=".4"/><circle cx="1080" cy="530" r="180" fill="#bb5d88" opacity=".32"/><rect x="700" y="120" width="170" height="250" rx="18" fill="#f0efe9" opacity=".78"/><rect x="890" y="100" width="185" height="282" rx="20" fill="#69a7ff" opacity=".62"/><rect x="1090" y="145" width="150" height="224" rx="18" fill="#ffb86b" opacity=".74"/><rect x="780" y="410" width="150" height="210" rx="16" fill="#ff80b8" opacity=".56"/><rect x="950" y="420" width="150" height="210" rx="16" fill="#6ee7a7" opacity=".5"/></svg>`;
      return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
    },

    openFeaturedHomeRecommendation() {
      const item = this.featuredHomeRecommendation();
      if (item) this.openHomeRecommendation(item);
      else this.runHomeSearch();
    },

    modeRecommendations(target = this.homeSearchTarget, limit = 4) {
      return (this.homeRecommendations || []).filter(item => item.target === target).slice(0, limit);
    },

    homeModePageTitle() {
      return {
        watch: 'Watch',
        read: 'Read',
        listen: 'Listen',
        queue: 'Queue',
      }[this.homeMode] || 'Home';
    },

    homeModePageSubtitle() {
      return {
        watch: 'Movie and TV discovery, torrent search, and finished downloads ready for review.',
        read: 'Manga, books, and audiobooks grouped into one reading workspace.',
        listen: 'Music and audiobook discovery with quick access to continue listening.',
        queue: 'Active work, review-ready downloads, and service checks without leaving Home.',
      }[this.homeMode] || '';
    },

    homeSubpageHero() {
      const reviewCount = this.reviewTorrentItems().length;
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      return {
        watch: {
          eyebrow: "Tonight's pick",
          title: 'Find something to watch, then queue the best version.',
          text: 'Search movie and TV sources, browse recommendations, see recently added media, and review completed downloads before Jellyfin sees them.',
          primary: 'Search Movies / TV',
          secondary: 'Find Similar',
          tertiary: reviewCount ? 'Review Ready' : 'Recently Added',
          action: 'target:torrents',
          altAction: 'recommend:torrents',
          thirdAction: reviewCount ? 'review' : 'queue',
        },
        read: {
          eyebrow: 'Reading room',
          title: 'Track chapters, discover series, and save reading for later.',
          text: 'Search manga, books, and audiobooks from one place, surface new chapters clearly, and keep followed series separate from general recommendations.',
          primary: 'Search Reading',
          secondary: 'New Chapters',
          tertiary: 'Send to E-Reader',
          action: 'target:manga',
          altAction: 'recommend:manga',
          thirdAction: 'target:books',
        },
        listen: {
          eyebrow: 'Now listening',
          title: 'Preview, request, and continue audio from one Home subpage.',
          text: 'Search music, preview tracks, queue downloads, find audiobooks, and see what is currently importing or failing.',
          primary: 'Search Music',
          secondary: 'Search Audiobooks',
          tertiary: 'Open Preview Queue',
          action: 'target:music',
          altAction: 'target:audiobooks',
          thirdAction: 'queue',
        },
        queue: {
          eyebrow: 'Needs action',
          title: active ? `${active} live item${active === 1 ? '' : 's'} moving through PiMedia.` : 'Move, delete, repair, or wait from a calm queue workspace.',
          text: 'Show what needs review first, then active downloads, stalled jobs, and service health. The full Queue tab remains for advanced detail.',
          primary: reviewCount ? 'Review Ready Items' : 'Refresh Queue',
          secondary: 'Refresh Queue',
          tertiary: 'Open Full Queue',
          action: reviewCount ? 'review' : 'refresh',
          altAction: 'refresh',
          thirdAction: 'open-full-queue',
        },
      }[this.homeMode] || {};
    },

    homeSubpageClass() {
      return {
        watch: 'homeSubpage--watch',
        read: 'homeSubpage--read',
        listen: 'homeSubpage--listen',
        queue: 'homeSubpage--queue',
      }[this.homeMode] || '';
    },

    homeSubpageHeroItems() {
      const targets = {
        watch: ['torrents'],
        read: ['manga', 'books', 'audiobooks'],
        listen: ['music', 'audiobooks'],
        queue: ['torrents', 'music', 'audiobooks'],
      }[this.homeMode] || [];
      const rows = (this.homeRecommendations || [])
        .filter(item => targets.includes(item.target))
        .sort((a, b) => Number(!!b.image) - Number(!!a.image));
      if (rows.length) return rows.slice(0, 3);
      return targets.slice(0, 3).map(target => ({
        id: `fallback:${target}`,
        target,
        title: this.recommendationTargetLabel(target),
        image: '',
      }));
    },

    homeSubpageHeroStyle() {
      const image = this.normalizeArtworkUrl(this.homeSubpageHeroItems().find(item => item.image)?.image || '');
      if (!image) return '';
      return `--home-subpage-hero-image:url("${String(image).replace(/"/g, '%22')}")`;
    },

    homeSubpageHeroCoverStyle(item) {
      return this.coverStyle(item);
    },

    homeSubpageSearchPlaceholder() {
      return {
        watch: 'Search movie, show, actor, or genre...',
        read: 'Search manga, book, author, or narrator...',
        listen: 'Search artist, album, track, audiobook, or narrator...',
        queue: 'Search queue item, title, or stalled job...',
      }[this.homeMode] || this.homeSearchPlaceholder();
    },

    homeSubpageMetrics() {
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      const reviewCount = this.reviewTorrentItems().length;
      const recCount = this.homeModeRecommendations(99).length;
      return {
        watch: [
          { id: 'missing', value: recCount || 0, label: 'watch picks', text: 'Movie and TV recommendations.' },
          { id: 'review', value: reviewCount, label: 'ready', text: 'Downloads to move or delete.' },
        ],
        read: [
          { id: 'updated', value: recCount || 0, label: 'reading picks', text: 'Manga, books, and audiobooks.' },
          { id: 'cleanup', value: this.cleanupSuggestions.length || 0, label: 'cleanup', text: 'Library/history suggestions.' },
        ],
        listen: [
          { id: 'recs', value: recCount || 0, label: 'audio picks', text: 'Music and audiobook recommendations.' },
          { id: 'jobs', value: active, label: 'active', text: 'Downloads and imports.' },
        ],
        queue: [
          { id: 'review', value: reviewCount, label: 'review', text: 'Move or delete.' },
          { id: 'active', value: active, label: 'active', text: 'Downloading/importing.' },
          { id: 'attention', value: this.attentionItems().length, label: 'attention', text: 'Failed or stuck work.' },
        ],
      }[this.homeMode] || [];
    },

    homeModeSearchLabel() {
      return {
        watch: 'Search movies and TV',
        read: 'Search reading',
        listen: 'Search listening',
        queue: 'Find or review work',
      }[this.homeMode] || 'Search';
    },

    homeModeRecommendationTargets() {
      return {
        watch: ['torrents'],
        read: ['manga', 'books', 'audiobooks'],
        listen: ['music', 'audiobooks'],
        queue: ['torrents', 'music', 'audiobooks'],
      }[this.homeMode] || ['torrents', 'manga', 'books', 'audiobooks', 'music'];
    },

    homeModeRecommendations(limit = 8) {
      const targets = new Set(this.homeModeRecommendationTargets());
      return (this.homeRecommendations || []).filter(item => targets.has(item.target)).slice(0, limit);
    },

    homeModeCards() {
      const rec = (target) => this.modeRecommendations(target, 1)[0];
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      const reviewCount = this.reviewTorrentItems().length;
      const cards = {
        watch: [
          { id: 'watch-search', icon: 'TV', title: 'Search movies / TV', text: 'Find torrents from fast sources without leaving Watch first.', action: 'target:torrents' },
          { id: 'watch-quality', icon: '4K', title: 'Quality picker', text: 'Prefer 1080p, 4K, trusted uploaders, or smaller files before queueing.', action: 'target:torrents', tone: 'info' },
          { id: 'watch-review', icon: 'REV', title: `${reviewCount} ready for review`, text: 'Final filenames and metadata before Jellyfin.', action: 'review', tone: reviewCount ? 'warn' : 'ok' },
          { id: 'watch-rec', icon: '★', title: rec('torrents')?.title || 'Recommended to download', text: rec('torrents')?.meta || 'Ranked from missing library and similar-title searches.', action: 'recommend:torrents' },
        ],
        read: [
          { id: 'read-new', icon: 'NEW', title: 'New chapter alerts', text: 'Followed manga with real released chapters from the best source.', action: 'target:manga', tone: 'warn' },
          { id: 'read-library', icon: 'LIB', title: 'Library lanes', text: 'A-Z, recently updated, recent view, offline saved, and duplicates.', action: 'target:manga' },
          { id: 'read-books', icon: 'B', title: 'Books and e-readers', text: 'Find ebooks, save offline, or send to Kindle and Kobo.', action: 'target:books', tone: 'info' },
          { id: 'read-rec', icon: 'SIM', title: rec('manga')?.title || rec('books')?.title || 'Similar reading', text: rec('manga')?.meta || rec('books')?.meta || 'Manga, books, and audiobooks in one reading hub.', action: 'recommend:manga' },
        ],
        listen: [
          { id: 'listen-preview', icon: 'PRV', title: 'Preview-first search', text: 'Search results show preview state, provider, quality, and request action.', action: 'target:music' },
          { id: 'listen-album', icon: 'ALB', title: 'Album and artist cards', text: 'Artist shortcuts, album queues, and similar music recommendations.', action: 'recommend:music' },
          { id: 'listen-audio', icon: 'AUD', title: 'Audiobook search', text: 'Long audiobook searches run as jobs with progress visible here.', action: 'target:audiobooks', tone: 'info' },
          { id: 'listen-rec', icon: '★', title: rec('music')?.title || 'Music recommendations', text: rec('music')?.meta || 'Open a music recommendation.', action: 'recommend:music' },
        ],
        queue: [
          { id: 'queue-review', icon: 'REV', title: `${reviewCount} ready to review`, text: 'Final filenames, media type, year, season, and delete option before approval.', action: 'review', tone: reviewCount ? 'warn' : 'ok' },
          { id: 'queue-live', icon: 'RUN', title: `${active} active item${active === 1 ? '' : 's'}`, text: 'Downloads, imports, audiobook jobs, and offline saves grouped by state.', action: 'queue', tone: active ? 'info' : 'neutral' },
          { id: 'queue-fix', icon: 'FIX', title: `${this.attentionItems().length} attention item${this.attentionItems().length === 1 ? '' : 's'}`, text: 'Failed imports, stuck jobs, service failures, and source errors.', action: 'queue', tone: this.attentionItems().length ? 'bad' : 'ok' },
          { id: 'queue-refresh', icon: '↻', title: 'Refresh queue panels', text: 'Reload live work and quiet panels.', action: 'refresh' },
        ],
      };
      return cards[this.homeMode] || [];
    },

    homeModeRows() {
      if (this.homeMode === 'queue') {
        const reviewRows = this.reviewTorrentItems().slice(0, 3).map(item => ({
          id: `review:${item.id}`,
          icon: '!',
          title: item._reviewTitle || item.title || item.name || 'Torrent ready',
          text: this.reviewTorrentMeta(item) || 'Ready to review',
          tone: 'warn',
          action: 'review-item',
          item,
        }));
        const activeRows = (this.activeQueueItems || []).slice(0, 5).map(item => ({
          id: `queue:${item.id}`,
          icon: 'Q',
          title: item.title || item.name || 'Download',
          text: this.queueItemSub(item) || this.queueStatusLabel(item.status),
          tone: item.status === 'failed' ? 'bad' : 'info',
          action: 'queue-item',
          item,
        }));
        return reviewRows.concat(activeRows).slice(0, 6);
      }
      if (this.homeMode === 'listen') {
        return this.continueItems().slice(0, 4).map(item => ({
          id: `continue:${item.id}`,
          icon: item.icon || '♪',
          title: item.title,
          text: item.sub || 'Continue listening',
          action: 'continue',
          item,
        }));
      }
      if (this.homeMode === 'watch') {
        const reviewRows = this.reviewTorrentItems().slice(0, 3).map(item => ({
          id: `watch-review:${item.id}`,
          icon: '✓',
          title: item._reviewTitle || item.title || item.name || 'Ready to move',
          text: this.reviewTorrentMeta(item) || 'Review before Jellyfin',
          tone: 'warn',
          action: 'review-item',
          item,
        }));
        const recentRows = this.recentFinished().slice(0, 3).map(item => ({
          id: `recent:${item.id || item.title}`,
          icon: 'W',
          title: item.title || item.name || 'Recent download',
          text: [item.category, item.status_label || item.status, item.size_bytes ? fmtBytes(item.size_bytes) : ''].filter(Boolean).join(' · '),
          action: 'queue',
        }));
        return reviewRows.concat(recentRows).slice(0, 5);
      }
      if (this.homeMode === 'read') {
        return this.homeModeRecommendations(5).map(item => ({
          id: `read-rec:${item.target}:${item.id}`,
          icon: this.recommendationTargetLabel(item.target).slice(0, 1),
          title: item.title,
          text: [this.recommendationTargetLabel(item.target), item.meta].filter(Boolean).join(' · '),
          action: 'recommend-item',
          item,
        }));
      }
      return [];
    },

    runHomeModeCard(card) {
      const action = card?.action || '';
      if (action === 'focus') return this.focusHomeSearch();
      if (action === 'hero-next') return this.nextHomeHero(1, true);
      if (action === 'queue') return Alpine.store('app').showTab('torrent_cinema');
      if (action === 'refresh') return this.loadQuietPanels();
      if (action === 'open-full-queue') return Alpine.store('app').showTab('queue');
      if (action === 'review') {
        const item = this.reviewTorrentItems()[0];
        if (item) return this.openReviewTorrent(item);
        this.homeSearchStatus = 'No completed torrents need review right now.';
        return;
      }
      if (action.startsWith('target:')) {
        const target = action.split(':')[1] || this.homeSearchTarget;
        return this.focusHomeSearch(target);
      }
      if (action.startsWith('recommend:')) {
        const target = action.split(':')[1] || this.homeSearchTarget;
        const item = this.modeRecommendations(target, 1)[0];
        if (item) return this.openHomeRecommendation(item);
        this.homeSearchTarget = target;
        this.homeSearchStatus = `No ${this.recommendationTargetLabel(target).toLowerCase()} recommendations loaded yet.`;
        return this.scrollHomeSection('.homeCinemaShelf');
      }
      if (action === 'recommend-item' && card.item) return this.openHomeRecommendation(card.item);
      if (action === 'continue' && card.item) return this.openContinueItem(card.item);
      if (action === 'review-item' && card.item) return this.openReviewTorrent(card.item);
      if (action === 'queue-item' && card.item) return this.openQueueItem(card.item);
    },

    coverStyle(item) {
      const palettes = {
        torrents: ['#3157ff', '#101827'],
        manga: ['#ff9f0a', '#251407'],
        books: ['#30d158', '#082013'],
        audiobooks: ['#64d2ff', '#092032'],
        music: ['#bf5af2', '#1b0e28'],
      };
      const colors = palettes[item?.target] || ['#0a84ff', '#111827'];
      const image = this.normalizeArtworkUrl(
        item?.image || item?.artworkThumbUrl || item?.artworkUrl || item?.artwork_url
        || item?.imageUrl || item?.posterUrl || item?.poster_url || item?.coverUrl
        || item?.cover_url || item?.thumbnail || '',
      );
      const title = String(item?.title || this.recommendationTargetLabel(item?.target) || 'PiMedia').trim();
      const initials = title.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase() || 'P';
      const safeTitle = title.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 720"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient><radialGradient id="r" cx=".5" cy=".38" r=".6"><stop stop-color="white" stop-opacity=".22"/><stop offset="1" stop-color="white" stop-opacity="0"/></radialGradient></defs><rect width="480" height="720" fill="url(#g)"/><rect width="480" height="720" fill="url(#r)"/><text x="240" y="330" text-anchor="middle" fill="white" font-family="-apple-system,BlinkMacSystemFont,system-ui,sans-serif" font-size="132" font-weight="800">${initials}</text><text x="240" y="430" text-anchor="middle" fill="white" fill-opacity=".86" font-family="-apple-system,BlinkMacSystemFont,system-ui,sans-serif" font-size="30" font-weight="700">${safeTitle.slice(0, 22)}</text></svg>`;
      const fallback = `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
      // A generated title cover is always the final image layer. If an
      // upstream cover disappears, the card never becomes blank or exposes
      // the browser's broken-image/question-mark treatment.
      const urls = [image, ...(item?.imageAlternates || [])].filter(Boolean);
      const layers = [...urls.map(url => `url("${String(url).replace(/"/g, '%22')}")`), `url("${fallback}")`].join(',');
      return `--home-cover-image:${layers};--home-cover-a:${colors[0]};--home-cover-b:${colors[1]}`;
    },

    openContinueItem(item) {
      if (!item) return;
      if (item.target === 'jellyfin' && item.id && Alpine.store('player')) {
        const raw = item.raw || {};
        Alpine.store('player').play(item.id, { item: { id: item.id, type: raw.type || 'movie', title: raw.title || item.title } });
        return;
      }
      if (item.target === 'jellyfin' && item.id) {
        const port = window.location.port === '8096' ? '' : ':8096';
        window.open(`${window.location.protocol}//${window.location.hostname}${port}/web/#/details?id=${encodeURIComponent(item.id)}`, '_blank', 'noopener');
        return;
      }
      this.quickAction(item.target || 'torrents');
    },

    statusCards() {
      const attention = this.attentionItems().length;
      const active = this.activeQueueItems.length || this.dashboard?.summary?.active_downloads || 0;
      const recent = this.recentActivityItems().length;
      const serviceIssues = (this.serviceCards || []).filter(card => card && card.ok === false).length;
      return [
        { id: 'attention', icon: '!', value: attention, label: attention ? 'needs action' : 'clear', tone: attention ? 'warn' : 'ok', open: () => attention ? this.openAttentionItem(this.attentionItems()[0]) : this.refreshAll() },
        { id: 'work', icon: 'Q', value: active, label: active === 1 ? 'queue item' : 'queue items', tone: active ? 'info' : 'idle', open: () => Alpine.store('app').showTab('queue') },
        { id: 'recent', icon: 'R', value: recent, label: 'recent events', tone: 'neutral', open: () => this.refreshAll() },
        { id: 'services', icon: 'S', value: serviceIssues, label: serviceIssues === 1 ? 'service issue' : 'service issues', tone: serviceIssues ? 'bad' : 'ok', open: () => this.quickAction('settings') },
      ];
    },

    attentionItems() {
      const alerts = (this.alerts || []).map(alert => ({
        id: `alert:${alert.id}`,
        title: alert.title,
        message: alert.message,
        severity: alert.severity || 'info',
        actionLabel: alert.action || (alert.target === 'review' ? 'Review' : 'Open'),
        kind: 'alert',
        raw: alert,
      }));
      const review = this.liveReviewItems().map(item => ({
        id: item.id,
        title: item.title,
        message: item.message || (item.source === 'music' ? 'Music import needs repair' : 'Ready to review and move'),
        severity: item.source === 'music' ? 'bad' : 'warn',
        actionLabel: item.action === 'review_torrent' ? 'Review' : 'Open Queue',
        kind: 'review',
        raw: item,
      }));
      const seen = new Set();
      // No cap here: the sidebar badge counts every row, so callers slice.
      return alerts.concat(review).filter(item => {
        if (!item.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      });
    },

    reviewTorrentItems() {
      return this.liveReviewItems()
        .filter(item => item?.action === 'review_torrent' || item?.source === 'torrent' || item?.item?.id)
        .map(item => item.item ? { ...item.item, _reviewTitle: item.title || item.item.title, _reviewMessage: item.message || '' } : item)
        .slice(0, 5);
    },

    reviewTorrentMeta(item) {
      return [
        item?.category,
        item?.status_label || item?.ui_state_label || item?.status,
        item?.file_count ? `${item.file_count} files` : '',
        item?.size_bytes ? fmtBytes(item.size_bytes) : '',
      ].filter(Boolean).join(' · ');
    },

    openReviewTorrent(item) {
      if (!item) return;
      Alpine.store('app').showTab('torrent_cinema');
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('pimedia:torrent-review-open', { detail: item }));
      }, 120);
    },

    continueItems() {
      const watching = (this.dashboard?.continue_watching || []).slice(0, 4).map(item => ({
        id: item.id,
        title: item.title || 'Video',
        sub: item.subtitle || (item.type === 'episode' ? 'Episode' : 'Movie'),
        icon: 'J',
        target: 'jellyfin',
        progress: Math.max(1, Math.min(95, Number(item.progress_pct || 0))),
        image: item.image_id ? `/api/v1/jellyfin/items/${encodeURIComponent(item.image_id)}/image` : '',
        raw: item,
      }));
      const audio = (this.dashboard?.continue_audiobooks || []).slice(0, 2).map(book => ({
        id: book.id || book.title,
        title: book.title || 'Audiobook',
        sub: book.author || book.subtitle || 'Audiobook',
        icon: 'A',
        target: 'audiobooks',
        image: this.normalizeArtworkUrl(book.artworkUrl || book.artwork_url || book.coverUrl || book.cover_url || book.cover || book.image || book.thumbnail || ''),
        raw: book,
      }));
      return watching.concat(audio).slice(0, 5);
    },

    hasMangaUpdate(item) {
      const latest = Number.parseFloat(item?.latest_chapter || '0');
      const current = Number.parseFloat(item?.current_chapter || '0');
      return latest > current;
    },

    homeActiveDownloadCount() {
      const rows = this.activeQueueItems || [];
      const active = rows.filter(item => {
        const status = String(item?.status || item?.lifecycle_status || '').toLowerCase();
        const group = String(item?.queue_group || '').toLowerCase();
        return group === 'active' || ['queued', 'downloading', 'processing', 'finalising', 'moving', 'stalled', 'stopped'].includes(status);
      });
      return active.length || this.dashboard?.summary?.active_downloads || 0;
    },

    homeDiskValue() {
      const storage = this.homeTorrentHealth?.storage || Alpine.store('queue')?.torrentHealth?.storage || {};
      if (storage.used_pct != null) return `${storage.used_pct}%`;
      if (storage.free_gb != null) return `${storage.free_gb} GB free`;
      if (this.dashboard?.summary?.disk_percent != null) return `${this.dashboard.summary.disk_percent}%`;
      return 'Unknown';
    },

    homeJellyfinSessionValue() {
      const display = Alpine.store('nowPlaying')?.display;
      if (display?.source === 'Jellyfin') return 'Live';
      return 'Idle';
    },

    recentFinished() {
      return (this.dashboard?.recent_downloads || []).slice(0, 5);
    },

    recentNotifications() {
      return (this.notifications || []).slice(0, 5);
    },

    recentActivityItems() {
      const seen = new Set();
      return [
        ...(this.dashboard?.recent_downloads || []),
        ...(this.notifications || []),
      ].filter(event => {
        const id = event?.id || `${event?.kind || 'event'}:${event?.title || ''}:${event?.ts || ''}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }).sort((a, b) => Number(b?.ts || 0) - Number(a?.ts || 0)).slice(0, 6);
    },

    normalizeQueueItems(data) {
      const items = [
        ...(data?.active || []),
        ...(data?.ready || []),
        ...(data?.failed || []),
      ];
      const activeStatuses = new Set(['queued', 'downloading', 'processing', 'finalising', 'staging_missing', 'moving', 'stalled', 'stopped', 'ready', 'failed']);
      const seen = new Set();
      return items.filter(item => {
        if (!item?.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return activeStatuses.has(String(item.status || '').toLowerCase());
      }).slice(0, 12);
    },

    queueStatusLabel(status) {
      return {
        queued: 'Queued',
        downloading: 'Downloading',
        processing: 'Processing',
        finalising: 'Finishing',
        staging_missing: 'Missing',
        moving: 'Moving',
        stalled: 'Stalled',
        stopped: 'Stopped',
        ready: 'Review',
        failed: 'Failed',
      }[String(status || '').toLowerCase()] || 'Queued';
    },

    queueItemSub(item) {
      const parts = [];
      if (item?.category) parts.push(item.category);
      if (item?.visibility_label && item.visibility_label !== 'Download') parts.push(item.visibility_label);
      if (Number(item?.progress || 0) > 0) parts.push(`${Math.round(Number(item.progress || 0))}%`);
      if (item?.size_bytes) parts.push(fmtBytes(item.size_bytes));
      if (item?.health_reason && !['Downloading', 'Queued'].includes(item.health_reason)) parts.push(item.health_reason);
      if (item?.health_detail || item?.status_message) parts.push(item.health_detail || item.status_message);
      return parts.filter(Boolean).join(' · ');
    },

    openQueueItem(item) {
      Alpine.store('app').showTab('queue');
      window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: 'torrent', status: item?.status || 'all', id: item?.id } }));
    },

    openCleanupSuggestion(item) {
      const target = item?.target || {};
      const app = Alpine.store('app');
      if (target.tab === 'settings') {
        app.pendingSettingsSection = target.section || '';
        app.showTab('settings');
      } else if (target.tab) {
        app.showTab(target.tab);
      }
      app.guide(item?.title || 'Cleanup', item?.message || 'Open the highlighted area to review this suggestion.');
      if (target.section === 'storage') app.focusHelperTarget('.storageCatGrid');
      else if (target.section === 'navidrome') app.focusHelperTarget('.musicRecChooser');
      else app.focusHelperTarget('[data-main-search], .settingsContent');
    },

    async submitMediaRequest() {
      if (!this.requestForm.title.trim() || this.requestLoading) return;
      this.requestLoading = true;
      try {
        const created = await API.activityRequestCreate(this.requestForm);
        this.mediaRequests = [created, ...(this.mediaRequests || []).filter(req => req.id !== created.id)];
        this.requestForm = { kind: this.requestForm.kind || 'torrents', title: '', artist: '', notes: '' };
        this.requestFilter = 'open';
        Alpine.store('app').toast('Request saved', 'ok');
        await this.loadQuietPanels();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save request', 'bad');
      } finally {
        this.requestLoading = false;
      }
    },

    openMediaRequest(req) {
      this.advanceMediaRequest(req, 'search', { quiet: true });
      const kind = req?.kind || 'torrents';
      if (kind === 'music') {
        this.quickAction('music');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'music', query: [req.artist, req.title].filter(Boolean).join(' ') } }));
      } else if (kind === 'books') {
        this.quickAction('books');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'books', query: [req.title, req.artist].filter(Boolean).join(' ') } }));
      } else if (kind === 'audiobooks') {
        this.quickAction('audiobooks');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'audiobooks', query: [req.title, req.artist].filter(Boolean).join(' ') } }));
      } else {
        this.quickAction('torrent');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'torrents', query: req.title || '' } }));
      }
    },

    async advanceMediaRequest(req, action, opts = {}) {
      if (!req?.id || !action) return;
      try {
        const updated = await API.activityRequestAction(req.id, action);
        this.mediaRequests = (this.mediaRequests || []).map(row => row.id === updated.id ? updated : row);
        if (!opts.quiet) Alpine.store('app').toast('Request updated', 'ok');
      } catch (e) {
        if (!opts.quiet) Alpine.store('app').toast(e.message || 'Could not update request', 'bad');
      }
    },

    requestCounts() {
      const counts = this.requestSummary?.counts || {};
      const rows = this.mediaRequests || [];
      const count = (fn) => rows.filter(fn).length;
      return {
        open: Number(counts.open ?? count(req => !['done','rejected'].includes(req.status))),
        in_progress: Number(counts.in_progress ?? count(req => ['approved','searching','queued','downloading','ready','failed'].includes(req.status))),
        ready: Number(counts.ready ?? count(req => req.status === 'ready')),
        failed: Number(counts.failed ?? count(req => req.status === 'failed')),
        done: Number(counts.done ?? count(req => req.status === 'done')),
        rejected: Number(counts.rejected ?? count(req => req.status === 'rejected')),
        total: Number(counts.total ?? rows.length),
      };
    },

    requestTabs() {
      const counts = this.requestCounts();
      return [
        { id: 'open', label: 'Open', count: counts.open },
        { id: 'in_progress', label: 'Active', count: counts.in_progress },
        { id: 'done', label: 'Done', count: counts.done },
      ];
    },

    filteredRequests() {
      const rows = this.mediaRequests || [];
      const filter = this.requestFilter || 'open';
      return rows.filter(req => {
        if (filter === 'open') return !['done', 'rejected'].includes(req.status || '');
        if (filter === 'in_progress') return ['approved','searching','queued','downloading','ready','failed'].includes(req.status || '');
        if (filter === 'done') return ['done','rejected'].includes(req.status || '');
        return true;
      }).slice(0, 8);
    },

    requestMeta(req) {
      return [
        this.requestKindLabel(req?.kind),
        req?.artist,
        req?.statusLabel || req?.status,
        req?.requestedBy ? `by ${req.requestedBy}` : '',
      ].filter(Boolean).join(' · ');
    },

    requestKindLabel(kind) {
      return {
        torrents: 'Movie / TV',
        books: 'Book',
        audiobooks: 'Audiobook',
        music: 'Music',
      }[kind] || kind || 'Request';
    },

    requestTone(req) {
      const status = req?.status || '';
      if (status === 'rejected' || status === 'failed') return 'bad';
      if (status === 'done') return 'ok';
      if (status === 'ready') return 'warn';
      if (['queued', 'downloading'].includes(status)) return 'info';
      return 'neutral';
    },

    requestIcon(req) {
      return req?.kind === 'music' ? 'M' : (req?.kind === 'books' ? 'B' : (req?.kind === 'audiobooks' ? 'A' : 'T'));
    },

    requestDetailsOpen(req) {
      return !!req?.id && this.requestOpenId === req.id;
    },

    toggleRequestDetails(req) {
      if (!req?.id) return;
      this.requestOpenId = this.requestOpenId === req.id ? '' : req.id;
    },

    requestTimeline(req) {
      return Array.isArray(req?.history) ? req.history.slice().sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0)).slice(0, 5) : [];
    },

    requestActions(req) {
      const status = req?.status || 'requested';
      if (status === 'requested') return ['approve', 'search'];
      if (status === 'approved') return ['search', 'reject'];
      if (status === 'searching') return ['queue', 'done'];
      if (status === 'queued') return ['done', 'reopen'];
      if (status === 'downloading') return ['ready', 'done'];
      if (status === 'ready') return ['done', 'reopen'];
      if (status === 'failed') return ['search', 'reopen'];
      if (status === 'done' || status === 'rejected') return ['reopen'];
      return ['search'];
    },

    requestActionLabel(action) {
      return {
        approve: 'Approve',
        search: 'Search',
        queue: 'Mark Queued',
        download: 'Downloading',
        ready: 'Ready',
        fail: 'Needs Action',
        done: 'Done',
        reject: 'Reject',
        reopen: 'Reopen',
      }[action] || action;
    },

    openRequestSheet(req, event) {
      if (event?.target?.closest?.('button, a, input, select, textarea, .requestDetailPanel')) return;
      const timeline = this.requestTimeline(req);
      const facts = [
        { label: 'Status', value: req?.statusLabel || req?.status || 'Requested' },
        { label: 'Kind', value: this.requestKindLabel(req?.kind) },
        { label: 'Requested by', value: req?.requestedBy || req?.owner || 'Unknown' },
        { label: 'Queue', value: [req?.queueKind, req?.queueItemId].filter(Boolean).join(' · ') || 'Not queued' },
      ];
      if (req?.finalTitle || req?.finalPath) facts.push({ label: 'Completed as', value: req.finalTitle || req.finalPath });
      if (timeline[0]) facts.push({ label: 'Last activity', value: [timeline[0].label || timeline[0].status, this.fmtWhen(timeline[0].ts)].filter(Boolean).join(' · ') });
      const actions = this.requestActions(req).map(action => ({
        label: this.requestActionLabel(action),
        primary: action === 'search' || action === 'done',
        danger: action === 'reject',
        handler: () => action === 'search' ? this.openMediaRequest(req) : this.advanceMediaRequest(req, action),
      }));
      actions.push({
        label: this.requestDetailsOpen(req) ? 'Hide Details' : 'Show Details',
        handler: () => this.toggleRequestDetails(req),
      });
      if (req?.queueItemId) {
        actions.push({
          label: 'Open Queue',
          handler: () => {
            Alpine.store('app').showTab('queue');
            window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: req.queueKind || 'all', id: req.queueItemId, text: req.title || '' } }));
          },
        });
      }
      Alpine.store('mediaDetail').show({
        kind: req?.kind || 'request',
        title: req?.title || 'Request',
        sub: this.requestMeta(req),
        summary: req?.notes || 'Track this title from request to download.',
        facts,
        path: req?.finalPath || '',
      }, actions);
    },

    async dismissAttention(item) {
      if (!item?.id) return;
      const previousAlerts = this.alerts;
      const previousReview = this.reviewItems;
      if (item.kind === 'alert') {
        const rawId = String(item.raw?.id || '').replace(/^alert:/, '');
        this.alerts = (this.alerts || []).filter(alert => alert.id !== rawId);
      } else {
        this.reviewItems = (this.reviewItems || []).filter(row => row.id !== item.id);
      }
      const app = Alpine.store('app');
      const key = item.kind === 'alert' ? 'alerts' : 'needs_review';
      app.activitySummary = { ...app.activitySummary, [key]: Math.max(0, Number(app.activitySummary[key] || 0) - 1) };
      try {
        await API.activityDismissAttention(item.id);
        Alpine.store('app').toast('Cleared from Home', 'ok');
        await this.refreshAll(false);
        await Alpine.store('app')._loadActivityAlerts(true);
      } catch (e) {
        this.alerts = previousAlerts;
        this.reviewItems = previousReview;
        app._loadActivityAlerts(true);
        Alpine.store('app').toast(e.message || 'Could not clear item', 'bad');
      }
    },

    setSection(name) {
      this.section = name;
      if (name === 'review') this.loadReview();
      if (name === 'schedules') this.loadSchedules();
    },

    async loadAlerts() {
      this.alertsLoading = true;
      try { this.alerts = (await API.activityAlerts()).alerts || []; }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.alertsLoading = false; }
    },

    async loadReview() {
      this.reviewLoading = true;
      try { this.reviewItems = (await API.activityNeedsReview()).items || []; }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.reviewLoading = false; }
    },

    async savePrefs() {
      try {
        this.prefs = await API.recommendationPreferencesSave(this.prefs);
        Alpine.store('app').toast('Recommendation tuning saved', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async loadSchedules() {
      this.schedulesLoading = true;
      try { this.schedules = await API.automationSchedules(); }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.schedulesLoading = false; }
    },

    async saveSchedules() {
      if (!Alpine.store('app').isAdmin || !this.schedules) return;
      this.schedulesLoading = true;
      try {
        this.schedules = await API.automationSchedulesSave(this.schedules);
        Alpine.store('app').toast('Automation schedules saved', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.schedulesLoading = false; }
    },

    async loadExport() {
      this.exportLoading = true;
      try {
        const data = await API.settingsExport();
        this.exportText = JSON.stringify(data, null, 2);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.exportLoading = false; }
    },

    async copyExport() {
      if (!this.exportText) await this.loadExport();
      try {
        await navigator.clipboard.writeText(this.exportText);
        Alpine.store('app').toast('Export copied', 'ok');
      } catch { Alpine.store('app').toast('Could not copy export', 'bad'); }
    },

    openAlert(alert) {
      const target = alert?.target || '';
      if (target === 'storage' || target === 'health' || target === 'navidrome') {
        Alpine.store('app').pendingSettingsSection = target === 'navidrome' ? 'navidrome' : target;
        Alpine.store('app').showTab('settings');
        Alpine.store('app').guide('Settings', target === 'storage' ? 'Storage is highlighted so you can check space and mounts.' : 'The matching Settings section is highlighted.');
        Alpine.store('app').focusHelperTarget('.settingsContent');
      } else if (target === 'review') {
        Alpine.store('app').showTab('queue');
        window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { status: 'review' } }));
      }
    },

    openServiceCard(card) {
      const target = card?.target || '';
      if (target === 'queue') {
        Alpine.store('app').showTab('queue');
        return;
      }
      if (target === 'storage' || target === 'health' || target === 'navidrome') {
        Alpine.store('app').pendingSettingsSection = target;
        Alpine.store('app').showTab('settings');
        Alpine.store('app').focusHelperTarget('.settingsContent');
      }
    },

    openRecentEvent(event) {
      if (event?.kind === 'torrent') return Alpine.store('app').showTab('queue');
      if (event?.kind === 'music') return this.quickAction('music');
      if (event?.kind === 'kindle' || event?.kind === 'kobo') return this.quickAction('books');
      Alpine.store('app').showTab('activity');
    },

    openAttentionItem(item) {
      if (item.kind === 'alert') {
        this.openAlert(item.raw);
        return;
      }
      this.openReviewItem(item.raw);
    },

    quickAction(action) {
      action = ({ torrents: 'torrent', books: 'books', audiobooks: 'audiobooks' }[action]) || action;
      const app = Alpine.store('app');
      if (action === 'torrent') {
        app.showTab('torrent_cinema');
        app.guide('Torrent search', 'Search a title, then pick the best source and quality.');
        app.focusHelperTarget('#torrentCinemaSearch [data-main-search]');
      } else if (action === 'music') {
        app.showTab('music_cinema');
        app.guide('Music search', 'Search an artist, album, or track. Preview stays separate from adding to Navidrome.');
        app.focusHelperTarget('[data-music-search]');
      } else if (action === 'books') {
        app.showTab('books');
        app.guide('Books', 'Search books, add them to a list, or send to Kindle and Kobo when devices are linked.');
        app.focusHelperTarget('[data-books-search]');
      } else if (action === 'manga') {
        app.showTab('manga_cinema');
        app.guide('Manga', 'Search manga, open recommendations, or continue from your library.');
        app.focusHelperTarget('[data-manga-cinema-search]');
      } else if (action === 'audiobooks') {
        app.showTab('books');
        app.guide('Audiobooks', 'Search audiobooks, add them to a list, or use recommendations.');
        app.focusHelperTarget('[data-audiobooks-search]');
      } else if (action === 'files') {
        app.showTab('files');
      } else if (action === 'settings') {
        app.pendingSettingsSection = 'health';
        app.showTab('settings');
      } else if (action === 'ereaders') {
        app.pendingSettingsSection = 'ereaders';
        app.showTab('settings');
      }
    },

    openListSummary(list) {
      const kind = list?.kind || list?.target;
      if (!kind) return;
      Alpine.store('app').showTab(kind);
      Alpine.store('app').guide('Lists', `Opening ${list.title || 'your lists'} so you can add, reorder, or search from saved items.`);
      window.dispatchEvent(new CustomEvent('pimedia:media-section', { detail: { tab: kind, section: 'lists' } }));
      Alpine.store('app').focusHelperTarget('[data-lists-panel], .listsPanel, .userListsPanel');
    },

    openSetupItem(item) {
      const target = item?.target || '';
      if (target === 'ereaders') return this.quickAction('ereaders');
      if (target === 'storage' || target === 'health' || target === 'navidrome' || target === 'users') {
        Alpine.store('app').pendingSettingsSection = target;
        Alpine.store('app').showTab('settings');
      }
    },

    openReviewItem(entry) {
      if (entry?.action === 'review_torrent' && entry.item) {
        Alpine.store('app').showTab('queue');
        window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: 'torrent', status: 'review', id: entry.item.id } }));
        window.dispatchEvent(new CustomEvent('open-review', { detail: entry.item }));
        return;
      }
      Alpine.store('app').showTab('queue');
      window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: entry?.source || 'all', status: entry?.source === 'music' ? 'failed' : 'review', text: entry?.title || '' } }));
    },

    async runMaintenance(action) {
      if (!Alpine.store('app').isAdmin || this.maintenanceLoading) return;
      this.maintenanceLoading = true;
      try {
        const result = await API.activityMaintenanceRun(action);
        Alpine.store('app').toast(result.message || 'Maintenance started', 'ok');
        await this.refreshAll();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Maintenance failed', 'bad');
      } finally {
        this.maintenanceLoading = false;
      }
    },

    confidenceLabel(value) {
      return {
        needs_review: 'Needs approval',
        repair: 'Repair needed',
        manual: 'Manual review',
      }[value] || 'Needs review';
    },

    modeLabel(mode) {
      return {
        rediscover: 'Rediscover old library',
        popular_missing: 'Popular but missing',
        genre_mood: 'Genre mood',
      }[mode] || 'Popular but missing';
    },

    eventIcon(kind) {
      return {
        torrent: 'D',
        music: 'M',
        kindle: 'K',
        kobo: 'K',
        duplicates: '!',
        recommendations: '+',
        schedule: 'R',
        maintenance: 'R',
        lists: 'L',
      }[kind] || 'i';
    },

    // Line icons for activity rows; eventIcon() stays as the text fallback.
    eventIconSvg(kind) {
      const paths = {
        torrent: '<path d="M12 3v11m0 0-4-4m4 4 4-4M5 19h14"/>',
        music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
        kindle: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M9 6.5h6M9 10h6M9 13.5h4"/>',
        kobo: '<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M9 6.5h6M9 10h6M9 13.5h4"/>',
        duplicates: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/>',
        recommendations: '<path d="m12 3 2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6-4.5-4.2 6.1-.7Z"/>',
        schedule: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
        maintenance: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4Z"/>',
        lists: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
      };
      const body = paths[kind] || '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>';
      return `<svg class="gsEvIco" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
    },

    fmtWhen(ts) {
      const value = Number(ts || 0);
      if (!value) return '';
      const diff = Math.max(0, Date.now() - value * 1000);
      if (diff < 60_000) return 'just now';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
      return new Date(value * 1000).toLocaleDateString();
    },

    alertClass(alert) {
      return `activityAlert activityAlert--${alert?.severity || 'info'}`;
    },

    serviceClass(card) {
      return `activityServiceCard activityServiceCard--${card?.ok ? 'ok' : 'bad'}`;
    },
  };
}
