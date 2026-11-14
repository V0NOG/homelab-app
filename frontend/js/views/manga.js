function mangaView() {
  return {
    section: 'dashboard',
    query: '',
    results: [],
    resultFilter: '',
    searchSuggestions: [],
    searchSuggestionOpen: false,
    searchSuggestionLoading: false,
    searchSuggestionStatus: '',
    library: [],
    history: [],
    recentUpdates: [],
    recommendations: [],
    recommendationQuery: '',
    recommendationStatus: '',
    recommendationsLoading: false,
    recommendationSeedResults: [],
    recommendationSeedOpen: false,
    recommendationSeedLoading: false,
    recommendationSeedStatus: '',
    libraryFilter: '',
    libraryUpdatesOnly: false,
    librarySort: 'recent-viewed',
    sources: [],
    selectedSources: {},
    selected: null,
    chapters: [],
    chapterStatus: null,
    chapterFilter: '',
    chapterOrder: localStorage.getItem('hl_manga_chapter_order') || 'desc',
    readerChapterFilter: '',
    selectedReaderChapterId: '',
    loading: false,
    detailLoading: false,
    libraryLoading: false,
    sourceLoading: false,
    status: '',
    detailStatus: '',
    checkStatus: '',
    progressDraft: {},
    readerOpen: false,
    readerLoading: false,
    readerChapter: null,
    readerPages: [],
    readerStatus: '',
    readerMode: 'scroll',
    readerLayout: 'balanced',
    readerScale: 100,
    readerPageIndex: 0,
    readerOrigin: 'search',
    offlineItems: [],
    offlineSelectedSeries: '',
    offlineLoading: false,
    offlineStatus: '',
    offlineProgress: null,
    offlineDownloadScope: 'latest',
    offlineDownloadOrder: localStorage.getItem('hl_manga_offline_download_order') === 'asc' ? 'asc' : 'desc',
    savingChapterIds: {},
    bulkSaving: false,
    bulkPaused: false,
    bulkCancelling: false,
    _offlineBulkJobId: '',
    _offlineDownloadControlsBound: false,
    _readerReturnSection: 'library',
    _sectionHistory: [],
    _sectionForward: [],
    _suppressSectionHistory: false,
    _mangaSeedTimer: null,
    _mangaSearchTimer: null,
    _mangaSearchSeq: 0,
    _mangaSeedSeq: 0,
    _readerLoadSeq: 0,
    _readerNavigationPending: false,
    _readerProgressTimer: 0,
    _mangaCoverObjectUrls: [],
    _mangaSearchCache: {},
    _mangaSeedCache: {},
    _libraryLoaded: false,
    _recommendationsLoaded: false,
    discoverRows: [],
    discoverLoading: false,
    discoverStatus: '',
    discoverOpening: '',
    _discoverLoaded: false,

    async lazyInit() {
      this.restoreSection();
      this.restoreReaderPrefs();
      this.bindReaderDeviceScale();
      await this.initOffline();
      if (Alpine.store('app')?.offlineMode) {
        this.setSection('dashboard');
      } else {
        await Promise.all([this.loadSources(), this.loadLibrary()]);
        this.loadRecommendations();
        this.loadDiscover();
        this.ensureSectionData();
      }
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
      }
      if (!this._offlineModeBound) {
        this._offlineModeBound = true;
        window.addEventListener('pimedia:offline-mode-change', (event) => {
          if (event.detail?.offline) this.loadOfflineItems();
        });
      }
      if (!this._offlineOpenBound) {
        this._offlineOpenBound = true;
        window.addEventListener('pimedia:offline-open-manga', async (event) => {
          const id = event.detail?.id || '';
          if (!id) return;
          await this.loadOfflineItems();
          const record = this.offlineItems.find(item => item.id === id);
          if (record) await this.openOfflineRecord(record);
        });
      }
      if (!this._offlineDownloadControlsBound) {
        this._offlineDownloadControlsBound = true;
        window.addEventListener('pimedia:offline-download-control', (event) => {
          const { id, action } = event.detail || {};
          if (!id || id !== this._offlineBulkJobId) return;
          if (action === 'pause') this.pauseOfflineDownload(id);
          if (action === 'resume') this.resumeOfflineDownload(id);
          if (action === 'cancel') this.cancelOfflineDownload(id);
        });
      }
      if (!this._mediaSectionBound) {
        this._mediaSectionBound = true;
        window.addEventListener('pimedia:media-section', (event) => {
          const detail = event.detail || {};
          if (detail.tab === 'manga') this.setSection(detail.section || 'dashboard');
        });
      }
      if (!this._readerKeysBound) {
        this._readerKeysBound = true;
        window.addEventListener('keydown', (event) => this.handleReaderKey(event));
      }
      if (!this._backBound) {
        this._backBound = true;
        window.addEventListener('pimedia:app-back', (event) => {
          if (Alpine.store('app')?.activeTab !== 'manga') return;
          if (event.detail?.action !== 'forward' && this.section === 'reader') {
            this.backToChapterList();
            event.detail?.handle?.();
            return;
          }
          const handled = event.detail?.action === 'forward'
            ? this.goForwardSection()
            : this.goBackSection();
          if (handled) event.detail?.handle?.();
        });
      }
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'manga') return;
      this.setSection('dashboard');
      this.query = detail.query || '';
      this.scheduleSearchSuggestions();
      Alpine.store('app').focusHelperTarget('[data-main-search]');
    },

    async handleHomeOpen(detail) {
      if (detail.target !== 'manga') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      const item = detail.item || detail.result?.raw || detail.result || {};
      this.query = item.title || detail.query || this.query;
      this.searchSuggestionOpen = false;
      if (item.source && item.source_id) {
        await this.openSeries(item);
        return;
      }
      this.handleSmartSearch({ target: 'manga', query: detail.query || this.query });
    },

    setSection(name) {
      const normalized = name === 'search' || name === 'sources' ? 'dashboard' : name;
      const next = ['dashboard', 'results', 'detail', 'reader', 'library', 'updates', 'offline'].includes(normalized) ? normalized : 'dashboard';
      if (next !== this.section && !this._suppressSectionHistory && next !== 'reader' && this.section !== 'reader') {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      this.section = next;
      try {
        if (this.section !== 'reader') localStorage.setItem('hl_manga_section', this.section);
      } catch {}
      this.ensureSectionData();
    },

    ensureSectionData() {
      if (Alpine.store('app')?.offlineMode) return;
      if ((this.section === 'dashboard' || this.section === 'library' || this.section === 'updates') && !this.libraryLoading && !this._libraryLoaded) {
        this.loadLibrary();
      }
      if (this.section === 'dashboard' && !this.recommendationsLoading && !this._recommendationsLoaded) {
        this.loadRecommendations();
      }
      if (this.section === 'dashboard' && !this.discoverLoading && !this._discoverLoaded) {
        this.loadDiscover();
      }
    },

    // Discovery rows (Because you read, Trending, Popular, genres...) come from
    // AniList via /api/v1/manga/discover. Their items are catalogue entries,
    // not readable series: openMangaPick finds them on the manga sources.
    async loadDiscover(refresh = false) {
      const identity = API.cacheIdentity();
      if (this.discoverLoading) { this._discoverAgain = true; return; }
      this.discoverLoading = true;
      if (!this.discoverRows.length) this.discoverStatus = 'Finding manga for you...';
      try {
        const titles = (this.library || []).map(item => String(item.title || '').toLowerCase()).filter(Boolean);
        let hash = 0;
        for (const ch of titles.slice(0, 4).join('|') + '#' + titles.length) hash = ((hash << 5) - hash + ch.charCodeAt(0)) | 0;
        const data = await API.mangaDiscover(refresh, Math.abs(hash).toString(36));
        if (API.cacheIdentity() !== identity) return;
        const rows = (data?.sections || []).filter(row => (row.items || []).length);
        if (rows.length || !this.discoverRows.length) this.discoverRows = rows;
        this.discoverStatus = rows.length ? '' : ((data?.errors || [])[0]?.message || 'No discovery rows right now');
        this._discoverLoaded = true;
      } catch (e) {
        if (API.cacheIdentity() !== identity) return;
        this.discoverStatus = e.message || 'Discovery rows unavailable';
      } finally {
        if (API.cacheIdentity() !== identity) return;
        this.discoverLoading = false;
        // The library may have arrived while this ran; rebuild with its seeds.
        if (this._discoverAgain) { this._discoverAgain = false; this.loadDiscover(); }
      }
    },

    discoverMeta(item) {
      return [...new Set([
        item?.kind || '',
        ...(item?.genres || []).slice(0, 2),
        item?.chapters ? `${item.chapters} ch.` : (item?.status || ''),
      ].filter(Boolean))].join(' · ');
    },

    discoverChip(item) {
      if (item?.source !== 'anilist') return this.sourceLabel(item?.source || '') || 'Manga';
      return item?.score ? `★ ${(item.score / 10).toFixed(1)}` : (item?.kind || 'Manga');
    },

    discoverEyebrow(row) {
      const key = String(row?.key || '');
      if (key.startsWith('because:')) return 'FOR YOU';
      if (key.startsWith('genre:')) return 'GENRE';
      return 'DISCOVER';
    },

    discoverItemKey(item) {
      return `${item?.source || ''}:${item?.source_id || item?.title || ''}`;
    },

    async openMangaPick(item) {
      if (!item) return;
      if (item.source !== 'anilist') return this.openCinemaRecommendation ? this.openCinemaRecommendation(item) : this.openSeries(item);
      const key = this.discoverItemKey(item);
      if (this.discoverOpening === key) return;
      this.discoverOpening = key;
      const names = [item.title, ...(item.aliases || [])].filter(Boolean);
      const norm = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const wanted = new Set(names.map(norm));
      try {
        for (const name of names.slice(0, 3)) {
          const data = await API.mangaSearch(name, this.enabledSearchSources ? this.enabledSearchSources() : '', 12).catch(() => null);
          const rows = data?.results || data?.items || [];
          const exact = rows.find(row => [row.title, ...(row.aliases || [])].some(t => wanted.has(norm(t))));
          if (exact) {
            const match = { ...exact, cover_url: this.cover(exact) || item.cover_url };
            return this.openCinemaRecommendation ? this.openCinemaRecommendation(match) : this.openSeries(match);
          }
        }
        // No source has it under that name: show the search results instead.
        this.query = item.title;
        Alpine.store('app')?.toast?.(`No exact match for ${item.title} on your sources. Pick it from the search results.`, 'warn');
        if (this.searchHomeSuggestions) {
          // Manga page: results show in the search dropdown (top bar on
          // desktop/tablet, hero search on small screens).
          this.setSection('dashboard');
          this.mangaDesktopTopSearchOpen = true;
          this.searchSuggestionOpen = true;
          if (window.innerWidth <= 760) window.scrollTo({ top: 0, behavior: 'smooth' });
          await this.searchSubmit();
        } else {
          await this.openSearchResultsPage();
        }
      } finally {
        this.discoverOpening = '';
      }
    },

    goBackSection() {
      let prev = this._sectionHistory.pop();
      while (prev === 'reader') prev = this._sectionHistory.pop();
      if (!prev || prev === this.section) return false;
      this._sectionForward.push(this.section);
      this._suppressSectionHistory = true;
      try { this.setSection(prev); }
      finally { this._suppressSectionHistory = false; }
      return true;
    },

    goForwardSection() {
      let next = this._sectionForward.pop();
      while (next === 'reader') next = this._sectionForward.pop();
      if (!next || next === this.section) return false;
      this._sectionHistory.push(this.section);
      this._suppressSectionHistory = true;
      try { this.setSection(next); }
      finally { this._suppressSectionHistory = false; }
      return true;
    },

    restoreSection() {
      try {
        const saved = localStorage.getItem('hl_manga_section') || '';
        if (saved === 'search' || saved === 'sources') {
          this.section = 'dashboard';
        } else if (['dashboard', 'library', 'updates', 'offline'].includes(saved)) {
          this.section = saved;
        } else if (['results', 'detail', 'reader'].includes(saved)) {
          this.section = 'dashboard';
        }
      } catch {}
    },

    async initOffline() {
      if (!window.PiMediaOffline) return;
      try {
        await window.PiMediaOffline.init();
        await this.loadOfflineItems();
      } catch (e) {
        this.offlineStatus = e.message || 'Offline storage unavailable';
      }
    },

    async loadOfflineItems() {
      if (!window.PiMediaOffline) return;
      this.offlineLoading = true;
      try {
        const records = await window.PiMediaOffline.listMangaChapters();
        this._mangaCoverObjectUrls.forEach(url => URL.revokeObjectURL(url));
        this._mangaCoverObjectUrls = [];
        this.offlineItems = await Promise.all(records.map(async record => {
          const objectUrl = await window.PiMediaOffline.mangaCoverObjectUrl?.(record).catch(() => '');
          if (objectUrl) this._mangaCoverObjectUrls.push(objectUrl);
          return objectUrl
            ? { ...record, series: { ...record.series, cover_object_url: objectUrl } }
            : record;
        }));
        const estimate = await window.PiMediaOffline.estimate().catch(() => null);
        const used = estimate?.usage ? fmtBytes(estimate.usage) : '';
        const seriesCount = this.offlineSeriesGroups().length;
        this.offlineStatus = `${seriesCount} saved title${seriesCount === 1 ? '' : 's'} · ${this.offlineItems.length} chapter${this.offlineItems.length === 1 ? '' : 's'}${used ? ` · ${used} browser storage used` : ''}`;
      } catch (e) {
        this.offlineStatus = e.message || 'Offline library unavailable';
      } finally {
        this.offlineLoading = false;
      }
    },

    sourceLabel(key) {
      return (this.sources.find(s => s.key === key)?.label) || key;
    },

    sourceTone(key) {
      if (key === 'mgeko') return 'type-book';
      if (key === 'asurascans') return 'type-video';
      if (key === 'mangakatana') return 'type-book';
      if (key === 'comick') return 'type-music';
      return key === 'hivetoons' ? 'type-video' : 'type-torrent';
    },

    async loadSources() {
      this.sourceLoading = true;
      try {
        const data = await API.mangaSources();
        this.sources = data.sources || [];
        const next = {};
        this.sources.forEach(src => { next[src.key] = !!src.enabled; });
        this.selectedSources = next;
      } catch (e) {
        this.status = e.message || 'Source settings unavailable';
      } finally {
        this.sourceLoading = false;
      }
    },

    async saveSources() {
      const rows = this.sources.map((src, idx) => ({
        source: src.key,
        enabled: !!src.enabled,
        priority: Number(src.priority || ((idx + 1) * 10)),
      }));
      try {
        const data = await API.mangaSourcesSave(rows);
        this.sources = data.sources || this.sources;
        Alpine.store('app').toast('Manga source priorities saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save sources', 'bad');
      }
    },

    enabledSearchSources() {
      return Object.entries(this.selectedSources)
        .filter(([, enabled]) => enabled)
        .map(([key]) => key)
        .join(',');
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching sources...';
      this.results = [];
      this.resultFilter = '';
      try {
        const data = await API.mangaSearch(q, this.enabledSearchSources(), 30);
        this.results = data.results || [];
        this.recommendationQuery = q;
        this.loadRecommendations(q);
        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length === 1 ? '' : 's'}${data.raw_count ? ` · ${data.raw_count} source matches` : ''}${errors ? ` · ${errors}` : ''}`
          : (errors || 'No results found');
      } catch (e) {
        this.status = 'Error: ' + (e.message || 'Search failed');
        Alpine.store('app').toast(e.message || 'Manga search failed', 'bad');
      } finally {
        this.loading = false;
      }
    },

    async openSearchResultsPage() {
      const q = this.query.trim();
      if (!q) return;
      clearTimeout(this._mangaSearchTimer);
      this._mangaSearchSeq += 1;
      this.searchSuggestionOpen = false;
      this.searchSuggestionLoading = false;
      this.setSection('results');
      await this.search();
      this.searchSuggestionOpen = false;
    },

    scheduleSearchSuggestions() {
      clearTimeout(this._mangaSearchTimer);
      this.searchSuggestionOpen = true;
      this._mangaSearchTimer = setTimeout(() => this.searchHomeSuggestions(), 120);
    },

    historyAsSeries(item) {
      if (!item) return null;
      return {
        id: `${item.source}:${item.series_source_id || item.source_id || item.id || item.series_title}`,
        source: item.source || '',
        source_id: item.series_source_id || item.source_id || '',
        title: item.series_title || item.title || '',
        cover_url: item.cover_url || '',
        latest_chapter: item.chapter || '',
      };
    },

    uniqueSuggestionRows(rows, limit = 8) {
      const seen = new Set();
      const out = [];
      rows.filter(Boolean).forEach(row => {
        const key = `${row.source || ''}:${row.source_id || row.id || row.title || row.label || ''}`.toLowerCase();
        if (!key.trim() || seen.has(key)) return;
        seen.add(key);
        out.push(row);
      });
      return out.slice(0, limit);
    },

    localSuggestionRows(query = '', limit = 8) {
      const q = String(query || '').trim().toLowerCase();
      const rows = this.uniqueSuggestionRows([
        ...this.continueRows().map(item => this.historyAsSeries(item)),
        ...this.recentUpdates,
        ...this.recommendations,
        ...this.library,
      ], 30);
      const filtered = q
        ? rows.filter(row => this.filterText(row).includes(q))
        : rows;
      return this.uniqueSuggestionRows(filtered, limit);
    },

    defaultSearchSuggestions() {
      return this.localSuggestionRows('', 8);
    },

    defaultRecommendationSeeds() {
      return this.uniqueSuggestionRows([
        ...this.recommendations,
        ...this.localSuggestionRows('', 12),
      ], 8);
    },

    openSearchSuggestions() {
      const q = this.query.trim();
      if (q.length >= 2) {
        this.searchSuggestionOpen = true;
        const cached = this._mangaSearchCache[q.toLowerCase()];
        if (cached) {
          this.searchSuggestions = cached;
          this.searchSuggestionStatus = `${cached.length} cached result${cached.length === 1 ? '' : 's'}`;
          return;
        }
        this.searchSuggestions = this.localSuggestionRows(q, 8);
        this.searchSuggestionStatus = this.searchSuggestions.length ? 'Checking sources for more matches...' : 'Searching enabled sources...';
        if (!this.searchSuggestions.length) this.searchHomeSuggestions();
        return;
      }
      this.searchSuggestions = this.defaultSearchSuggestions();
      this.searchSuggestionStatus = this.searchSuggestions.length ? 'Suggested from your manga activity' : 'Start typing to search enabled sources';
      this.searchSuggestionOpen = true;
    },

    async searchHomeSuggestions() {
      const q = this.query.trim();
      if (q.length < 2) {
        this.searchSuggestions = this.defaultSearchSuggestions();
        this.searchSuggestionOpen = true;
        this.searchSuggestionStatus = this.searchSuggestions.length ? 'Suggested from your manga activity' : 'Start typing to search enabled sources';
        return;
      }
      const key = q.toLowerCase();
      const cached = this._mangaSearchCache[key];
      if (cached) {
        this.searchSuggestions = cached;
        this.searchSuggestionOpen = true;
        this.searchSuggestionStatus = `${cached.length} cached result${cached.length === 1 ? '' : 's'}`;
        return;
      }
      const seq = ++this._mangaSearchSeq;
      const local = this.localSuggestionRows(q, 8);
      this.searchSuggestions = local;
      this.searchSuggestionLoading = true;
      this.searchSuggestionOpen = true;
      this.searchSuggestionStatus = local.length ? 'Searching sources for more matches...' : 'Searching enabled sources...';
      try {
        const data = await API.mangaRecommendationSeeds(q, 10, this.enabledSearchSources());
        if (seq !== this._mangaSearchSeq || q !== this.query.trim()) return;
        this.searchSuggestions = data.items || [];
        this._mangaSearchCache[key] = this.searchSuggestions;
        this.searchSuggestionOpen = true;
        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
        this.searchSuggestionStatus = this.searchSuggestions.length
          ? `${this.searchSuggestions.length} result${this.searchSuggestions.length === 1 ? '' : 's'}`
          : (errors || 'No matching manga');
      } catch (e) {
        if (seq !== this._mangaSearchSeq) return;
        if (!this.searchSuggestions.length) this.searchSuggestions = local;
        this.searchSuggestionOpen = true;
        this.searchSuggestionStatus = e.message || 'Manga search unavailable';
      } finally {
        if (seq === this._mangaSearchSeq) this.searchSuggestionLoading = false;
      }
    },

    selectSearchSuggestion(item) {
      if (!item) return;
      this.query = item.title || item.label || this.query;
      this.searchSuggestionOpen = false;
      this.searchSuggestions = [];
      this.openSeries(item);
    },

    async openSeries(item, refresh = false) {
      if (!item) return;
      this.detailLoading = true;
      this.detailStatus = 'Loading series...';
      this.chapterStatus = null;
      this.closeReader();
      this.setSection('detail');
      try {
        const data = await API.mangaSeries(item.source, item.source_id, refresh);
        this.selected = data;
        this.chapters = this.normalizeChapters(data.chapters || []);
        this.chapterStatus = data.chapter_status || data.chapterStatus || null;
        this.chapterFilter = '';
        this.readerChapterFilter = '';
        const range = this.chapterStatus?.min_chapter && this.chapterStatus?.max_chapter
          ? ` · Ch. ${this.chapterStatus.min_chapter}-${this.chapterStatus.max_chapter}`
          : '';
        const sourceCount = (this.chapterStatus?.merged_sources || []).filter(row => row.chapter_count).length;
        const sourceText = sourceCount > 1
          ? `${sourceCount} sources`
          : this.sourceLabel(item.source);
        this.detailStatus = this.chapters.length
          ? `${this.chapters.length} chapter${this.chapters.length === 1 ? '' : 's'} from ${sourceText}${range}`
          : 'No chapters returned by this source';
      } catch (e) {
        this.detailStatus = e.message || 'Series detail unavailable';
        Alpine.store('app').toast(this.detailStatus, 'bad');
      } finally {
        this.detailLoading = false;
      }
    },

    async follow(item = this.selected) {
      if (!item) return;
      if (this.isFollowed(item)) {
        Alpine.store('app').toast(`${item.title || 'Manga'} is already followed`, 'info');
        return;
      }
      try {
        const data = await API.mangaFollow({
          source: item.source,
          source_id: item.source_id,
          title: item.title,
          cover_url: item.cover_url || item.coverUrl || '',
          latest_chapter: item.latest_chapter || '',
        });
        await this.loadLibrary();
        Alpine.store('app').toast(`Following ${data.item?.title || item.title}`, 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not follow series', 'bad');
      }
    },

    isFollowed(item) {
      if (!item) return false;
      return this.library.some(row => row.source === item.source && row.source_id === item.source_id);
    },

    followLabel(item = this.selected) {
      return this.isFollowed(item) ? 'Followed' : 'Follow';
    },

    async loadLibrary() {
      this.libraryLoading = true;
      try {
        const data = await API.mangaLibrary();
        this.library = data.items || [];
        this.recentUpdates = data.recent_updates || [];
        this.history = data.history || [];
        this.library.forEach(item => {
          this.progressDraft[item.id] = item.current_chapter || '';
        });
        this._libraryLoaded = true;
      } catch (e) {
        this.checkStatus = e.message || 'Library unavailable';
      } finally {
        this.libraryLoading = false;
      }
    },

    async loadRecommendations(query = this.recommendationQuery) {
      const q = String(query || '').trim();
      this.recommendationQuery = q;
      this.recommendationSeedOpen = false;
      this.recommendationsLoading = true;
      this.recommendationStatus = q ? `Finding manga like ${q}...` : 'Loading recommendations...';
      try {
        const data = await API.mangaRecommendations(16, q, this.enabledSearchSources());
        this.recommendations = data.items || [];
        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
        this.recommendationStatus = this.recommendations.length
          ? `${this.recommendations.length} recommendation${this.recommendations.length === 1 ? '' : 's'}${q ? ` for ${q}` : ''}${errors ? ` · ${errors}` : ''}`
          : (errors || (q ? `No recommendations found for ${q}` : 'No recommendations yet'));
        this._recommendationsLoaded = true;
      } catch (e) {
        this.recommendationStatus = e.message || 'Recommendations unavailable';
        this.status = this.status || this.recommendationStatus;
      } finally {
        this.recommendationsLoading = false;
      }
    },

    scheduleRecommendationSeedSearch() {
      clearTimeout(this._mangaSeedTimer);
      this.recommendationSeedOpen = true;
      this._mangaSeedTimer = setTimeout(() => this.searchRecommendationSeeds(), 120);
    },

    openRecommendationSeedSuggestions() {
      const q = this.recommendationQuery.trim();
      if (q.length >= 2) {
        this.recommendationSeedOpen = true;
        const cached = this._mangaSeedCache[q.toLowerCase()];
        if (cached) {
          this.recommendationSeedResults = cached;
          this.recommendationSeedStatus = `${cached.length} cached match${cached.length === 1 ? '' : 'es'}`;
          return;
        }
        const local = this.localSuggestionRows(q, 8);
        if (local.length) {
          this.recommendationSeedResults = local;
          this.recommendationSeedStatus = 'Checking sources for better seed matches...';
        }
        if (!this.recommendationSeedResults.length) this.searchRecommendationSeeds();
        return;
      }
      this.recommendationSeedResults = this.defaultRecommendationSeeds();
      this.recommendationSeedStatus = this.recommendationSeedResults.length ? 'Suggested seeds from your manga list' : 'Start typing to find a manga seed';
      this.recommendationSeedOpen = true;
    },

    async searchRecommendationSeeds() {
      const q = this.recommendationQuery.trim();
      if (q.length < 2) {
        this.recommendationSeedResults = this.defaultRecommendationSeeds();
        this.recommendationSeedOpen = true;
        this.recommendationSeedStatus = this.recommendationSeedResults.length ? 'Suggested seeds from your manga list' : 'Start typing to find a manga seed';
        return;
      }
      const key = q.toLowerCase();
      const cached = this._mangaSeedCache[key];
      if (cached) {
        this.recommendationSeedResults = cached;
        this.recommendationSeedOpen = true;
        this.recommendationSeedStatus = `${cached.length} cached match${cached.length === 1 ? '' : 'es'}`;
        return;
      }
      const seq = ++this._mangaSeedSeq;
      const local = this.localSuggestionRows(q, 8);
      if (local.length) this.recommendationSeedResults = local;
      this.recommendationSeedLoading = true;
      this.recommendationSeedOpen = true;
      this.recommendationSeedStatus = local.length ? 'Searching sources for better seed matches...' : 'Searching enabled sources...';
      try {
        const data = await API.mangaRecommendationSeeds(q, 8, this.enabledSearchSources());
        if (seq !== this._mangaSeedSeq || q !== this.recommendationQuery.trim()) return;
        this.recommendationSeedResults = data.items || [];
        this._mangaSeedCache[key] = this.recommendationSeedResults;
        this.recommendationSeedOpen = true;
        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
        this.recommendationSeedStatus = this.recommendationSeedResults.length
          ? `${this.recommendationSeedResults.length} matching title${this.recommendationSeedResults.length === 1 ? '' : 's'}`
          : (errors || 'No matching titles');
      } catch (e) {
        if (seq !== this._mangaSeedSeq) return;
        this.recommendationSeedStatus = e.message || 'Title search unavailable';
        if (!this.recommendationSeedResults.length) this.recommendationSeedResults = local;
        this.recommendationSeedOpen = true;
      } finally {
        if (seq === this._mangaSeedSeq) this.recommendationSeedLoading = false;
      }
    },

    selectRecommendationSeed(seed) {
      if (!seed) return;
      this.recommendationQuery = seed.label || seed.title || '';
      this.recommendationSeedOpen = false;
      this.loadRecommendations(this.recommendationQuery);
    },

    recommendationSeedMeta(seed) {
      return [
        this.sourceLabel(seed?.source || ''),
        seed?.latest_chapter ? `Ch. ${seed.latest_chapter}` : '',
        seed?.status || '',
        ...(seed?.tags || []).slice(0, 2),
      ].filter(Boolean).join(' · ');
    },

    findSimilarToCurrentSearch() {
      const q = this.query.trim();
      if (!q) return;
      this.recommendationQuery = q;
      this.setSection('dashboard');
      this.loadRecommendations(q);
    },

    recommendationTitle() {
      return this.recommendationQuery ? `Similar to ${this.recommendationQuery}` : 'Recommendations';
    },

    continueRows() {
      const local = this.lastReadLocal();
      const rows = this.history.slice(0, 4);
      if (!local) return rows;
      const same = row => row.source === local.source && row.series_source_id === local.series_source_id;
      const server = rows.find(same);
      // Prefer this device's newer position over a stale server/cached row.
      if (server && Number(server.read_at || 0) >= Number(local.read_at || 0)) return rows;
      return [{ ...(server || {}), ...local }, ...rows.filter(row => !same(row))].slice(0, 4);
    },

    libraryPreviewRows() {
      return this.library.slice(0, 4);
    },

    filteredLibrary() {
      const q = this.libraryFilter.trim().toLowerCase();
      const rows = this.library.filter(item => {
        if (this.libraryUpdatesOnly && !this.hasUpdate(item)) return false;
        if (!q) return true;
        return this.filterText(item).includes(q);
      });
      return this.sortLibraryRows(rows);
    },

    sortLibraryRows(rows) {
      const value = (item, key) => Number(item?.[key] || 0);
      const title = item => String(item?.title || '').toLocaleLowerCase();
      const chapter = item => Number.parseFloat(item?.latest_chapter || item?.current_chapter || '0') || 0;
      const sorted = [...rows];
      if (this.librarySort === 'name-az') {
        sorted.sort((a, b) => title(a).localeCompare(title(b)));
      } else if (this.librarySort === 'name-za') {
        sorted.sort((a, b) => title(b).localeCompare(title(a)));
      } else if (this.librarySort === 'recent-chapter') {
        sorted.sort((a, b) => (
          value(b, 'last_checked_at') - value(a, 'last_checked_at')
          || chapter(b) - chapter(a)
          || title(a).localeCompare(title(b))
        ));
      } else if (this.librarySort === 'recent-added') {
        sorted.sort((a, b) => value(b, 'created_at') - value(a, 'created_at') || title(a).localeCompare(title(b)));
      } else {
        sorted.sort((a, b) => (
          value(b, 'last_read_at') - value(a, 'last_read_at')
          || value(b, 'updated_at') - value(a, 'updated_at')
          || title(a).localeCompare(title(b))
        ));
      }
      return sorted;
    },

    async unfollow(item) {
      try {
        await API.mangaUnfollow(item.id);
        this.library = this.library.filter(row => row.id !== item.id);
        Alpine.store('app').toast('Removed from library', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove series', 'bad');
      }
    },

    async saveProgress(item) {
      const current = this.progressDraft[item.id] || '';
      try {
        const data = await API.mangaProgress(item.id, { current_chapter: current, status: item.status || 'following' });
        this.library = this.library.map(row => row.id === item.id ? data.item : row);
        Alpine.store('app').toast('Progress saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save progress', 'bad');
      }
    },

    readerProgressKey(chapter) {
      if (!chapter?.source || !chapter?.source_id) return '';
      return `hl_manga_reader_page:${chapter.source}:${chapter.source_id}`;
    },

    savedReaderPage(chapter) {
      const key = this.readerProgressKey(chapter);
      if (!key) return 0;
      try { return Math.max(0, Number.parseInt(localStorage.getItem(key) || '0', 10) || 0); }
      catch { return 0; }
    },

    persistReaderPage(chapter, pageIndex = this.readerPageIndex) {
      const key = this.readerProgressKey(chapter);
      if (!key) return;
      try { localStorage.setItem(key, String(Math.max(0, Number(pageIndex) || 0))); } catch {}
    },

    // The last chapter read on this device, so a reload can resume it even
    // before (or without) the server history arriving.
    rememberLastRead(chapter, pageIndex = this.readerPageIndex) {
      if (!chapter || !this.selected?.source || !this.selected?.source_id) return;
      const row = {
        source: this.selected.source,
        series_source_id: this.selected.source_id,
        series_title: this.selected.title || '',
        cover_url: this.selected.cover_url || this.selected.coverUrl || '',
        chapter_source_id: chapter.source_id || '',
        chapter: chapter.chapter || '',
        chapter_title: chapter.title || '',
        page_index: Math.max(0, Number(pageIndex) || 0),
        read_at: Math.floor(Date.now() / 1000),
      };
      try { localStorage.setItem('hl_manga_last_read', JSON.stringify(row)); } catch {}
    },

    lastReadLocal() {
      try {
        const row = JSON.parse(localStorage.getItem('hl_manga_last_read') || 'null');
        return row?.source && row?.series_source_id ? row : null;
      } catch { return null; }
    },

    async recordRead(chapter, pageIndex = this.readerPageIndex) {
      if (!chapter) return;
      this.persistReaderPage(chapter, pageIndex);
      if (!this.selected) return;
      this.rememberLastRead(chapter, pageIndex);
      if (Alpine.store('app')?.offlineMode || navigator.onLine === false) return;
      try {
        const data = await API.mangaRecordHistory(this.selected, chapter, Math.max(0, Number(pageIndex) || 0));
        const historyItem = data.item;
        if (historyItem?.id) {
          this.history = [historyItem, ...this.history.filter(row => !(row.source === historyItem.source && row.series_source_id === historyItem.series_source_id))].slice(0, 30);
        }
        const chapterNumber = chapter.chapter || '';
        this.library = this.library.map(row => {
          if (row.source !== this.selected.source || row.source_id !== this.selected.source_id) return row;
          return {
            ...row,
            current_chapter: chapterNumber,
            last_read_chapter: chapterNumber,
            last_read_chapter_id: chapter.source_id,
            last_read_chapter_title: chapter.title || '',
            last_read_at: Math.floor(Date.now() / 1000),
          };
        });
      } catch (e) {
        console.warn('Could not record manga read history', e);
      }
    },

    async checkItem(item) {
      this.checkStatus = `Checking ${item.title}...`;
      try {
        const data = await API.mangaCheckItem(item.id);
        await this.loadLibrary();
        const latest = data.latest?.latest_chapter || data.item?.latest_chapter || '';
        this.checkStatus = latest ? `Latest chapter: ${latest} on ${this.sourceLabel(data.latest?.source || data.item?.latest_source)}` : 'No new chapter found';
      } catch (e) {
        this.checkStatus = e.message || 'Update check failed';
        Alpine.store('app').toast(this.checkStatus, 'bad');
      }
    },

    async checkAll() {
      this.checkStatus = 'Checking followed series...';
      try {
        const data = await API.mangaCheckUpdates();
        await this.loadLibrary();
        this.checkStatus = `Checked ${data.count || 0} followed series`;
      } catch (e) {
        this.checkStatus = e.message || 'Bulk update check failed';
        Alpine.store('app').toast(this.checkStatus, 'bad');
      }
    },

    hasUpdate(item) {
      const latest = Number.parseFloat(item.latest_chapter || '0');
      const current = Number.parseFloat(item.current_chapter || '0');
      return latest > current;
    },

    formatDateTime(value) {
      if (!value) return '';
      const raw = Number(value);
      const date = Number.isFinite(raw)
        ? new Date(raw > 9999999999 ? raw : raw * 1000)
        : new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      return new Intl.DateTimeFormat(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      }).format(date);
    },

    updateBadgeLabel(item) {
      return item?.latest_chapter ? `New Ch. ${item.latest_chapter}` : 'New';
    },

    metaLine(item) {
      return [
        (item.authors || []).join(', '),
        item.status,
        item.original_language,
        item.latest_chapter ? `Ch. ${item.latest_chapter}` : '',
        item.source_count > 1 ? `${item.source_count} sources` : '',
      ].filter(Boolean).join(' · ');
    },

    sourceSummary(item) {
      const rows = item?.available_sources || [];
      if (!rows.length) return this.sourceLabel(item?.source || '');
      return rows
        .map(row => `${this.sourceLabel(row.source)}${row.latest_chapter ? ` ${row.latest_chapter}` : ''}`)
        .join(' · ');
    },

    sourceQualityBadges(item) {
      const badges = [];
      const sourceRows = item?.available_sources || [];
      const sourceCount = Number(item?.source_count || sourceRows.length || 0);
      const chapterCount = Number(item?.chapter_count || 0);
      if (this.cover(item)) badges.push({ label: 'Cover', cls: 'ok' });
      if (sourceCount > 1) badges.push({ label: `${sourceCount} sources`, cls: 'info' });
      if (chapterCount >= 100) badges.push({ label: 'Most chapters', cls: 'ok' });
      else if (chapterCount > 0) badges.push({ label: `${chapterCount} chapters`, cls: 'neutral' });
      if (String(item?.source || '').toLowerCase() === 'hivetoons') badges.push({ label: 'Release-locked source', cls: 'warn' });
      return badges.slice(0, 4);
    },

    chapterQualityBadges(chapter) {
      const badges = [];
      if (chapter?.pages) badges.push({ label: `${chapter.pages} pages`, cls: 'neutral' });
      if (chapter?.readable_at) badges.push({ label: 'Readable', cls: 'ok' });
      if (!chapter?.readable_at && chapter?.external_url) badges.push({ label: 'External', cls: 'info' });
      if (/locked|wait|release|premium/i.test([chapter?.title, chapter?.groups?.join(' ')].filter(Boolean).join(' '))) {
        badges.push({ label: 'Locked/unreleased', cls: 'warn' });
      }
      return badges.slice(0, 3);
    },

    libraryMeta(item) {
      const latest = item.latest_chapter ? `Latest ${item.latest_chapter}` : 'Not checked';
      const current = item.current_chapter ? `Reading ${item.current_chapter}` : 'Unread';
      return [current, latest, this.sourceLabel(item.latest_source || item.source)].filter(Boolean).join(' · ');
    },

    libraryLatestLine(item) {
      const found = this.formatDateTime(item?.last_checked_at || item?.updated_at);
      const latest = item?.latest_chapter ? `Most recent Ch. ${item.latest_chapter}` : 'No recent chapter yet';
      return [latest, found ? `Found ${found}` : '', this.hasUpdate(item) ? 'Unread update available' : 'No unread update'].filter(Boolean).join(' · ');
    },

    selectedDescription() {
      const text = String(this.selected?.description || '').trim();
      if (text && text.length > 24) return text;
      const title = this.selected?.title || 'This manga';
      const source = this.sourceLabel(this.selected?.source || '');
      const tags = (this.selected?.tags || []).slice(0, 4).join(', ');
      const status = this.selected?.status ? `${this.selected.status}. ` : '';
      const chapters = this.chapters.length
        ? `${this.chapters.length} chapter${this.chapters.length === 1 ? '' : 's'} are available from ${source}.`
        : `Chapter information is loaded from ${source}.`;
      return `${title} is tracked in PiMedia from ${source}. ${status}${chapters}${tags ? ` Genres and tags include ${tags}.` : ''}`;
    },

    historyMeta(item) {
      const chapter = item.chapter ? `Chapter ${item.chapter}` : 'Chapter';
      const title = item.chapter_title ? ` · ${item.chapter_title}` : '';
      return `${chapter}${title} · ${this.sourceLabel(item.source)}`;
    },

    cover(item) {
      const candidates = [
        item?.cover_object_url,
        item?.cover_url,
        item?.coverUrl,
        ...(item?.available_sources || []).map(src => src.cover_url || src.coverUrl || ''),
      ];
      return candidates.find(url => {
        const lowered = String(url || '').toLowerCase();
        let decoded = lowered;
        try { decoded = decodeURIComponent(lowered); } catch {}
        return url && !decoded.includes('default-placeholder') && !decoded.includes('/placeholder') && !decoded.includes('/og-image/');
      }) || '';
    },

    coverSrc(item) {
      const url = this.cover(item);
      if (!url) return '';
      try {
        const parsed = new URL(url, location.origin);
        if (parsed.origin === location.origin) return parsed.href;
        return `/api/v1/manga/image?url=${encodeURIComponent(parsed.href)}`;
      } catch {
        return url;
      }
    },

    pageSrc(page) {
      if (!page) return '';
      const url = page.offline_url || page.url || '';
      if (String(url).startsWith('blob:')) return url;
      return window.PiMediaOffline?.imageUrl ? window.PiMediaOffline.imageUrl(url) : url;
    },

    offlineKeyForChapter(chapter) {
      if (!chapter?.source || !chapter?.source_id) return '';
      return window.PiMediaOffline?.mangaKey
        ? window.PiMediaOffline.mangaKey(chapter.source, chapter.source_id)
        : `manga:${chapter.source}:${chapter.source_id}`;
    },

    isChapterOffline(chapter) {
      const key = this.offlineKeyForChapter(chapter);
      return !!key && this.offlineItems.some(item => item.id === key);
    },

    isChapterSaving(chapter) {
      const key = this.offlineKeyForChapter(chapter);
      return !!key && !!this.savingChapterIds[key];
    },

    saveChapterLabel(chapter) {
      if (this.isChapterSaving(chapter)) return 'Saving...';
      return this.isChapterOffline(chapter) ? 'Remove' : 'Save';
    },

    downloadChapterLabel(chapter) {
      if (this.isChapterSaving(chapter)) return 'Saving...';
      return this.isChapterOffline(chapter) ? 'Saved offline' : 'Download';
    },

    offlineSavedChapterCount() {
      return this.chapters.filter(chapter => this.isChapterOffline(chapter)).length;
    },

    latestOfflineChapter() {
      return [...this.filteredChapters()].sort((left, right) => {
        const leftNumber = this.chapterNumber(left?.chapter);
        const rightNumber = this.chapterNumber(right?.chapter);
        if (leftNumber === null && rightNumber === null) return 0;
        if (leftNumber === null) return 1;
        if (rightNumber === null) return -1;
        return rightNumber - leftNumber;
      })[0] || null;
    },

    setOfflineDownloadOrder(order) {
      this.offlineDownloadOrder = order === 'asc' ? 'asc' : 'desc';
      try { localStorage.setItem('hl_manga_offline_download_order', this.offlineDownloadOrder); } catch {}
    },

    offlineDownloadOrderLabel(order = this.offlineDownloadOrder) {
      return order === 'asc' ? 'oldest first' : 'newest first';
    },

    orderedOfflineChapters(order = this.offlineDownloadOrder) {
      const direction = order === 'asc' ? 1 : -1;
      return [...this.filteredChapters()].sort((left, right) => {
        const leftNumber = this.chapterNumber(left?.chapter);
        const rightNumber = this.chapterNumber(right?.chapter);
        if (leftNumber === null && rightNumber === null) {
          return String(left?.chapter || '').localeCompare(String(right?.chapter || ''), undefined, { numeric: true, sensitivity: 'base' });
        }
        if (leftNumber === null) return 1;
        if (rightNumber === null) return -1;
        return direction * (leftNumber - rightNumber)
          || direction * String(left?.chapter || '').localeCompare(String(right?.chapter || ''), undefined, { numeric: true, sensitivity: 'base' });
      });
    },

    offlineDownloadCandidates(scope = this.offlineDownloadScope) {
      const rows = this.orderedOfflineChapters();
      const available = rows.filter(chapter => !this.isChapterOffline(chapter));
      if (scope === 'all') return available;
      const count = Math.max(1, Number.parseInt(scope === 'latest' ? '1' : scope, 10) || 1);
      return available.slice(0, count);
    },

    offlineDownloadSelectionLabel() {
      const count = this.offlineDownloadCandidates().length;
      if (!count) return 'Everything shown is downloaded';
      return `Download ${count} chapter${count === 1 ? '' : 's'}`;
    },

    offlineDownloadControlMap() {
      if (!window.PiMediaMangaDownloadControls) window.PiMediaMangaDownloadControls = new Map();
      return window.PiMediaMangaDownloadControls;
    },

    createOfflineDownloadControl(jobId) {
      const abortController = new AbortController();
      let paused = false;
      let cancelled = false;
      let waiters = [];
      const cancelledError = () => {
        const error = new Error('Manga offline download cancelled');
        error.code = 'OFFLINE_CANCELLED';
        return error;
      };
      const control = {
        signal: abortController.signal,
        get paused() { return paused; },
        get cancelled() { return cancelled; },
        pause() {
          if (!cancelled) paused = true;
        },
        resume() {
          if (cancelled) return;
          paused = false;
          const pending = waiters;
          waiters = [];
          pending.forEach(resolve => resolve());
        },
        cancel() {
          if (cancelled) return;
          cancelled = true;
          paused = false;
          abortController.abort();
          const pending = waiters;
          waiters = [];
          pending.forEach(resolve => resolve());
        },
        async waitIfPaused() {
          if (cancelled) throw cancelledError();
          while (paused && !cancelled) await new Promise(resolve => waiters.push(resolve));
          if (cancelled) throw cancelledError();
        },
      };
      this.offlineDownloadControlMap().set(jobId, control);
      return control;
    },

    offlineBulkControl(jobId = this._offlineBulkJobId) {
      return jobId ? this.offlineDownloadControlMap().get(jobId) || null : null;
    },

    offlineBulkStorePatch(status, subtitle = this.offlineStatus) {
      return {
        id: this._offlineBulkJobId,
        kind: 'manga',
        title: this.selected?.title || 'Manga',
        subtitle,
        status,
        done: Number(this.offlineProgress?.saved || 0),
        total: Number(this.offlineProgress?.total || 0),
        progress: this.offlineProgress?.total ? Math.round((this.offlineProgress.saved / this.offlineProgress.total) * 100) : 0,
        controlKind: 'manga',
        pausable: true,
        resumable: status === 'paused',
        cancelable: ['active', 'paused', 'pausing', 'cancelling'].includes(status),
      };
    },

    pauseOfflineDownload(jobId = this._offlineBulkJobId) {
      const control = this.offlineBulkControl(jobId);
      if (!control || control.cancelled) return;
      if (!control.paused) control.pause();
      this.bulkPaused = true;
      this.offlineStatus = 'Paused. Current page requests may finish; no new pages or chapters will start.';
      Alpine.store('offlineDownloads')?.upsert(this.offlineBulkStorePatch('paused', this.offlineStatus));
    },

    resumeOfflineDownload(jobId = this._offlineBulkJobId) {
      const control = this.offlineBulkControl(jobId);
      if (!control || control.cancelled) return;
      if (control.paused) control.resume();
      this.bulkPaused = false;
      this.offlineStatus = `Resuming · ${this.offlineProgress?.saved || 0}/${this.offlineProgress?.total || '?'} chapters complete`;
      Alpine.store('offlineDownloads')?.upsert(this.offlineBulkStorePatch('active', this.offlineStatus));
    },

    cancelOfflineDownload(jobId = this._offlineBulkJobId) {
      const control = this.offlineBulkControl(jobId);
      if (!control) return;
      this.bulkCancelling = true;
      this.bulkPaused = false;
      this.offlineStatus = 'Cancelling after cleaning up the incomplete chapter...';
      Alpine.store('offlineDownloads')?.upsert(this.offlineBulkStorePatch('cancelling', this.offlineStatus));
      if (!control.cancelled) control.cancel();
    },

    offlineDownloadHelpText() {
      if (this.bulkSaving) return this.offlineStatus || 'Downloading chapter pages to this device...';
      const total = this.chapters.length;
      const saved = this.offlineSavedChapterCount();
      if (!total) return 'Chapter information is still loading.';
      if (saved === total) return 'Every chapter in this result is available offline.';
      const selected = this.offlineDownloadCandidates().length;
      return `${saved} of ${total} chapters saved on this device. ${selected ? `${selected} will download ${this.offlineDownloadOrderLabel()}. ` : ''}You can close the reader while a download runs.`;
    },

    async saveOfflineSelection() {
      const chapters = this.offlineDownloadCandidates();
      if (!chapters.length || this.bulkSaving) return;
      if (chapters.length === 1) {
        await this.saveOfflineChapter(chapters[0]);
        return;
      }
      await this.saveOfflineChapters(chapters);
    },

    async saveAllFilteredChapters() {
      await this.saveOfflineChapters(this.offlineDownloadCandidates('all'));
    },

    async saveOfflineChapters(chapters = []) {
      if (!chapters.length || this.bulkSaving) return;
      this.bulkSaving = true;
      this.bulkPaused = false;
      this.bulkCancelling = false;
      const jobId = `manga-bulk:${this.selected?.source || ''}:${this.selected?.source_id || this.selected?.id || Date.now()}`;
      this._offlineBulkJobId = jobId;
      const control = this.createOfflineDownloadControl(jobId);
      Alpine.store('offlineDownloads')?.upsert({
        id: jobId,
        kind: 'manga',
        title: this.selected?.title || 'Manga',
        subtitle: `Saving ${chapters.length} chapters offline`,
        status: 'active',
        total: chapters.length,
        controlKind: 'manga',
        pausable: true,
        resumable: false,
        cancelable: true,
      });
      let done = 0;
      let failed = 0;
      let cancelled = false;
      this.offlineProgress = { saved: 0, total: chapters.length };
      this.offlineStatus = `Preparing ${chapters.length} chapters · ${this.offlineDownloadOrderLabel()}...`;
      for (const chapter of chapters) {
        try {
          await control.waitIfPaused();
          if (control.cancelled) {
            cancelled = true;
            break;
          }
          this.offlineStatus = `Downloading chapter ${chapter.chapter || '?'} · ${done + failed}/${chapters.length} complete`;
          await this.saveOfflineChapter(chapter, { quiet: true, bulk: true, control });
          done += 1;
        } catch (error) {
          if (control.cancelled || error?.code === 'OFFLINE_CANCELLED') {
            cancelled = true;
            break;
          }
          failed += 1;
        }
        const processed = done + failed;
        this.offlineProgress = { saved: processed, total: chapters.length };
        this.offlineStatus = `Saved ${done}/${chapters.length} chapters${failed ? ` · ${failed} failed` : ''}`;
        Alpine.store('offlineDownloads')?.upsert({
          ...this.offlineBulkStorePatch('active', this.offlineStatus),
          done: processed,
          total: chapters.length,
          progress: Math.round((processed / Math.max(1, chapters.length)) * 100),
        });
      }
      try {
        if (cancelled) {
          const processed = done + failed;
          this.offlineProgress = { saved: processed, total: chapters.length };
          this.offlineStatus = `Cancelled · ${done} chapter${done === 1 ? '' : 's'} saved${failed ? ` · ${failed} failed` : ''}`;
          Alpine.store('offlineDownloads')?.upsert({
            ...this.offlineBulkStorePatch('cancelled', this.offlineStatus),
            done: processed,
            total: chapters.length,
            progress: Math.round((processed / Math.max(1, chapters.length)) * 100),
            pausable: false,
            resumable: false,
            cancelable: false,
          });
          Alpine.store('app').toast(this.offlineStatus, 'info', 6000);
          return;
        }
        if (!done) throw new Error(this.offlineStatus || 'No chapters could be downloaded');
        Alpine.store('offlineDownloads')?.complete(jobId, {
          title: this.selected?.title || 'Manga',
          subtitle: `${done} chapter${done === 1 ? '' : 's'} saved${failed ? ` · ${failed} failed` : ''}`,
        });
        this.offlineStatus = `${done} chapter${done === 1 ? '' : 's'} ready offline${failed ? ` · ${failed} could not be saved` : ''}`;
        Alpine.store('app').toast(this.offlineStatus, failed ? 'info' : 'ok', 7000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Bulk manga save failed', {
          title: this.selected?.title || 'Manga',
          subtitle: `Saved ${done}/${chapters.length} chapters before stopping`,
        });
        Alpine.store('app').toast(e.message || 'Bulk manga save failed', 'bad', 7000);
      } finally {
        this.offlineDownloadControlMap().delete(jobId);
        this.bulkSaving = false;
        this.bulkPaused = false;
        this.bulkCancelling = false;
        this._offlineBulkJobId = '';
        this.offlineProgress = null;
      }
    },

    offlineMeta(item) {
      const chapter = item?.chapter?.chapter ? `Chapter ${item.chapter.chapter}` : 'Chapter';
      const pages = item?.page_count ? `${item.page_count} pages` : '';
      const saved = item?.saved_at ? new Date(item.saved_at * 1000).toLocaleDateString() : '';
      return [chapter, pages, saved].filter(Boolean).join(' · ');
    },

    offlineSeriesKey(item) {
      const series = item?.series || item || {};
      return [
        series.source || item?.source || 'offline',
        series.source_id || series.id || series.title || item?.chapter_id || item?.id || 'manga',
      ].join(':');
    },

    offlineSeriesGroups() {
      const groups = new Map();
      this.offlineItems.forEach(item => {
        const key = this.offlineSeriesKey(item);
        if (!groups.has(key)) {
          groups.set(key, {
            key,
            series: item.series || {
              source: item.source,
              source_id: item.chapter?.series_source_id || '',
              title: 'Saved manga',
              cover_url: '',
            },
            records: [],
          });
        }
        groups.get(key).records.push(item);
      });
      return Array.from(groups.values()).map(group => ({
        ...group,
        records: group.records.slice().sort((a, b) => {
          const left = this.chapterNumber(b.chapter?.chapter);
          const right = this.chapterNumber(a.chapter?.chapter);
          if (left !== null && right !== null && left !== right) return left - right;
          return Number(b.saved_at || 0) - Number(a.saved_at || 0);
        }),
      }));
    },

    offlineGroupMeta(group) {
      const count = group?.records?.length || 0;
      const chapters = group?.records?.map(row => row.chapter?.chapter).filter(Boolean) || [];
      const numeric = chapters.map(ch => this.chapterNumber(ch)).filter(ch => ch !== null).sort((a, b) => a - b);
      const range = numeric.length ? `Ch. ${numeric[0]}${numeric[numeric.length - 1] !== numeric[0] ? `-${numeric[numeric.length - 1]}` : ''}` : '';
      return [count ? `${count} downloaded chapter${count === 1 ? '' : 's'}` : '', range].filter(Boolean).join(' · ') || 'Saved offline';
    },

    selectedOfflineGroup() {
      if (!this.offlineSelectedSeries) return null;
      return this.offlineSeriesGroups().find(group => group.key === this.offlineSelectedSeries) || null;
    },

    offlineChapterRecordsForSelected() {
      return this.selectedOfflineGroup()?.records || [];
    },

    openOfflineSeries(group) {
      if (!group) return;
      this.offlineSelectedSeries = group.key;
      this.selected = group.series || null;
      this.chapters = (group.records || []).map(record => record.chapter).filter(Boolean);
      this.chapterFilter = '';
      this.readerChapterFilter = '';
      this.detailStatus = this.offlineGroupMeta(group);
      Alpine.store('app')?.showTab('offline');
      window.dispatchEvent(new CustomEvent('pimedia:offline-tab', { detail: { tab: 'manga' } }));
    },

    backToOfflineSeriesList() {
      this.offlineSelectedSeries = '';
      Alpine.store('app')?.showTab('offline');
      window.dispatchEvent(new CustomEvent('pimedia:offline-tab', { detail: { tab: 'manga' } }));
    },

    filterText(row) {
      return [
        row?.title,
        row?.description,
        row?.chapter,
        row?.current_chapter,
        row?.latest_chapter,
        row?.source,
        row?.latest_source,
        ...(row?.aliases || []),
        ...(row?.tags || []),
        ...((row?.available_sources || []).map(src => src.title || src.source)),
      ].filter(Boolean).join(' ').toLowerCase();
    },

    filteredResults() {
      const q = this.resultFilter.trim().toLowerCase();
      if (!q) return this.results;
      return this.results.filter(row => this.filterText(row).includes(q));
    },

    filteredChapters() {
      return this.chapterRows(this.chapterFilter);
    },

    filteredReaderChapters() {
      return this.chapterRows(this.readerChapterFilter);
    },

    chapterRows(filter = '') {
      const q = String(filter || '').trim().toLowerCase();
      const chapters = this.displayChapters();
      if (!q) return chapters;
      return chapters.filter(row => this.filterText(row).includes(q));
    },

    chapterRenderCountLine() {
      const total = this.displayChapters().length;
      const shown = this.filteredChapters().length;
      if (!total) return '';
      const order = this.chapterOrder === 'desc' ? 'newest first' : 'oldest first';
      return shown === total ? `Showing all ${total} chapters · ${order}` : `Showing ${shown} of ${total} chapters · ${order}`;
    },

    chapterNumber(value) {
      const match = String(value || '').trim().match(/(\d+(?:\.\d+)?)/);
      const n = match ? Number.parseFloat(match[1]) : Number.NaN;
      return Number.isFinite(n) ? n : null;
    },

    chapterIdentity(chapter) {
      return chapter ? (chapter.id || `${chapter.source}:${chapter.source_id}`) : '';
    },

    chapterRenderKey(chapter, index = 0) {
      return `${this.chapterIdentity(chapter) || 'chapter'}:${chapter?.chapter || ''}:${index}`;
    },

    normalizeChapters(chapters = []) {
      const seen = new Set();
      return (chapters || [])
        .filter(Boolean)
        .filter(chapter => {
          const key = this.chapterIdentity(chapter);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
    },

    chapterSortValue(chapter) {
      const n = this.chapterNumber(chapter?.chapter);
      return n === null ? Number.POSITIVE_INFINITY : n;
    },

    displayChapters() {
      const rows = [...this.chapters].sort((a, b) => (
        this.chapterSortValue(a) - this.chapterSortValue(b)
        || String(a?.chapter || '').localeCompare(String(b?.chapter || ''), undefined, { numeric: true, sensitivity: 'base' })
        || String(a?.source || '').localeCompare(String(b?.source || ''))
        || String(a?.source_id || '').localeCompare(String(b?.source_id || ''))
      ));
      return this.chapterOrder === 'desc' ? rows.reverse() : rows;
    },

    navigationChapters() {
      return [...this.chapters].sort((a, b) => (
        this.chapterSortValue(a) - this.chapterSortValue(b)
        || String(a?.chapter || '').localeCompare(String(b?.chapter || ''), undefined, { numeric: true, sensitivity: 'base' })
        || String(a?.source || '').localeCompare(String(b?.source || ''))
        || String(a?.source_id || '').localeCompare(String(b?.source_id || ''))
      ));
    },

    chapterOrderLabel() {
      return this.chapterOrder === 'desc' ? 'Newest first' : 'Chapter 1 first';
    },

    chapterOrderIcon() {
      return this.chapterOrder === 'desc' ? '↓' : '↑';
    },

    toggleChapterOrder() {
      this.chapterOrder = this.chapterOrder === 'desc' ? 'asc' : 'desc';
      try { localStorage.setItem('hl_manga_chapter_order', this.chapterOrder); } catch {}
    },

    nextChapterAfter(chapter) {
      if (!chapter) return null;
      const current = this.chapterNumber(chapter.chapter);
      if (current === null) return null;
      const later = this.chapters
        .filter(row => row.source === chapter.source && this.chapterNumber(row.chapter) !== null && this.chapterNumber(row.chapter) > current)
        .sort((a, b) => this.chapterNumber(a.chapter) - this.chapterNumber(b.chapter));
      return later[0] || null;
    },

    firstReadableChapter() {
      if (!this.chapters.length) return null;
      const numeric = this.chapters
        .filter(row => this.chapterNumber(row.chapter) !== null)
        .sort((a, b) => this.chapterNumber(a.chapter) - this.chapterNumber(b.chapter));
      return numeric[0] || this.chapters[this.chapters.length - 1] || null;
    },

    chapterForProgress(item) {
      if (!this.chapters.length) return null;
      const lastId = item?.last_read_chapter_id || '';
      const byHistory = lastId ? this.chapters.find(row => row.source_id === lastId || this.chapterIdentity(row) === lastId) : null;
      if (byHistory) return byHistory;
      const current = this.chapterNumber(item?.current_chapter);
      if (current !== null) {
        const exact = this.chapters.find(row => this.chapterNumber(row.chapter) === current);
        if (exact) return exact;
        const closest = this.chapters
          .filter(row => this.chapterNumber(row.chapter) !== null && this.chapterNumber(row.chapter) <= current)
          .sort((a, b) => this.chapterNumber(b.chapter) - this.chapterNumber(a.chapter))[0];
        if (closest) return closest;
      }
      return this.firstReadableChapter();
    },

    continueLabel(item) {
      const chapter = item?.last_read_chapter || item?.current_chapter || '';
      return chapter ? `Continue · Ch. ${chapter}` : 'Start';
    },

    selectedContinueLabel() {
      return this.continueLabel(this.libraryItemForSeries(this.selected) || this.selected);
    },

    chapterStatusLine() {
      if (!this.chapterStatus?.has_gap) return '';
      const ranges = (this.chapterStatus.missing_ranges || []).join(', ');
      if (!ranges) return 'The combined source listing may be missing chapters.';
      return `The combined source listing appears to be missing chapters ${ranges}. Refresh checks the matched sources again and fills gaps when another source exposes them.`;
    },

    libraryItemForSeries(series = this.selected) {
      if (!series) return null;
      return this.library.find(row => row.source === series.source && row.source_id === series.source_id) || null;
    },

    async openLibraryDetails(item) {
      await this.openSeries(this.readableSeriesForLibraryItem(item));
    },

    async openLibraryContinue(item) {
      if (!item) return;
      await this.openSeries(this.readableSeriesForLibraryItem(item));
      const progressItem = this.libraryItemForSeries(item) || item;
      const chapter = this.chapterForProgress(progressItem);
      if (chapter) {
        await this.openChapter(chapter, { returnSection: 'library', pageIndex: progressItem.last_read_page_index || 0 });
      } else {
        Alpine.store('app').toast('No readable chapters found for this series yet', 'bad');
      }
    },

    readableSeriesForLibraryItem(item) {
      return item;
    },

    async openSelectedContinue() {
      if (!this.selected) return;
      const item = this.libraryItemForSeries(this.selected) || this.selected;
      const chapter = this.chapterForProgress(item);
      if (chapter) await this.openChapter(chapter, { pageIndex: item.last_read_page_index || 0 });
    },

    async openHistory(item) {
      if (!item) return;
      const returnSection = this.section === 'dashboard' ? 'dashboard' : 'library';
      await this.openSeries({
        source: item.source,
        source_id: item.series_source_id,
        title: item.series_title,
        cover_url: item.cover_url,
      });
      const chapter = this.chapters.find(row => row.source_id === item.chapter_source_id) || this.chapterForProgress({ ...item, current_chapter: item.chapter });
      if (chapter) await this.openChapter(chapter, { returnSection, pageIndex: item.page_index || 0 });
    },

    async openChapter(chapter, opts = {}) {
      if (!chapter) return;
      const loadSeq = ++this._readerLoadSeq;
      const resumePageIndex = opts.pageIndex === undefined
        ? this.savedReaderPage(chapter)
        : Math.max(0, Number(opts.pageIndex) || 0);
      this.readerOpen = true;
      this.readerLoading = true;
      this.readerChapter = chapter;
      this.restoreSeriesReaderScale(chapter);
      this._readerReturnSection = opts.returnSection || (this.section === 'reader' ? this._readerReturnSection : this.section) || 'library';
      this.readerOrigin = opts.origin || (this.section === 'reader' ? this.readerOrigin : 'search');
      this.selectedReaderChapterId = chapter.id || `${chapter.source}:${chapter.source_id}`;
      this.readerPages = [];
      this.readerPageIndex = resumePageIndex;
      this.readerStatus = `Loading chapter ${chapter.chapter || ''} from ${this.sourceLabel(chapter.source)}...`;
      this.setSection('reader');
      this.resetReaderScroll('auto', resumePageIndex);
      const offlineRecord = await window.PiMediaOffline?.getMangaChapter?.(chapter.source, chapter.source_id).catch(() => null);
      if (loadSeq !== this._readerLoadSeq) return;
      if (offlineRecord && navigator.onLine === false) {
        await this.openOfflineRecord(offlineRecord, { loadSeq, pageIndex: resumePageIndex });
        return;
      }
      try {
        const data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
        if (loadSeq !== this._readerLoadSeq) return;
        this.readerPages = (data.pages || []).map(page => ({ ...page, offline_url: this.pageSrc(page) }));
        this.readerPageIndex = Math.min(resumePageIndex, Math.max(0, this.readerPages.length - 1));
        this.readerStatus = this.readerPages.length
          ? `${this.readerPages.length} page${this.readerPages.length === 1 ? '' : 's'} loaded`
          : 'This source did not return readable pages for this chapter';
        await this.recordRead(chapter, this.readerPageIndex);
        if (loadSeq === this._readerLoadSeq) this.resetReaderScroll('auto', this.readerPageIndex);
      } catch (e) {
        if (loadSeq !== this._readerLoadSeq) return;
        if (offlineRecord) {
          await this.openOfflineRecord(offlineRecord, { loadSeq, pageIndex: resumePageIndex });
          Alpine.store('app').toast('Loaded saved offline chapter', 'ok');
        } else {
          this.readerStatus = e.message || 'Could not load chapter pages';
          Alpine.store('app').toast(this.readerStatus, 'bad');
        }
      } finally {
        if (loadSeq === this._readerLoadSeq) this.readerLoading = false;
      }
    },

    async openOfflineRecord(record, opts = {}) {
      if (!record) return;
      const loadSeq = opts.loadSeq || ++this._readerLoadSeq;
      this.readerOpen = true;
      this.readerLoading = false;
      this.readerOrigin = 'offline';
      this._readerReturnSection = 'offline';
      this.selected = record.series || this.selected;
      this.offlineSelectedSeries = this.offlineSeriesKey(record);
      this.readerChapter = record.chapter || null;
      this.restoreSeriesReaderScale(this.readerChapter);
      this.selectedReaderChapterId = this.readerChapter ? (this.readerChapter.id || `${this.readerChapter.source}:${this.readerChapter.source_id}`) : '';
      const offlineChapters = this.offlineChapterRecordsForSelected().map(item => item.chapter).filter(Boolean);
      if (offlineChapters.length) this.chapters = this.normalizeChapters(offlineChapters);
      if (this.readerChapter && !this.chapters.some(ch => ch.source === this.readerChapter?.source && ch.source_id === this.readerChapter?.source_id)) {
        this.chapters = this.normalizeChapters([this.readerChapter, ...this.chapters]);
      }
      this.readerPages = await Promise.all((record.pages || []).map(async (page) => {
        const savedUrl = page.offline_url || page.url || '';
        const objectUrl = savedUrl && window.PiMediaOffline?.mediaObjectUrl
          ? await window.PiMediaOffline.mediaObjectUrl(savedUrl).catch(() => '')
          : '';
        return { ...page, offline_url: objectUrl || this.pageSrc(page) };
      }));
      if (loadSeq !== this._readerLoadSeq) return;
      const resumePageIndex = opts.pageIndex === undefined
        ? this.savedReaderPage(this.readerChapter)
        : Math.max(0, Number(opts.pageIndex) || 0);
      this.readerPageIndex = Math.min(resumePageIndex, Math.max(0, this.readerPages.length - 1));
      this.readerStatus = `${this.readerPages.length} saved page${this.readerPages.length === 1 ? '' : 's'} available offline`;
      this.setSection('reader');
      await this.recordRead(this.readerChapter, this.readerPageIndex);
      this.resetReaderScroll('auto', this.readerPageIndex);
    },

    async saveOfflineChapter(chapter = this.readerChapter, opts = {}) {
      if (!window.PiMediaOffline) {
        Alpine.store('app').toast('Offline storage is not available in this browser', 'bad');
        return;
      }
      if (!chapter) return;
      const savingKey = this.offlineKeyForChapter(chapter);
      if (savingKey && this.savingChapterIds[savingKey]) return;
      const jobId = `manga:${chapter.source}:${chapter.source_id}`;
      if (!opts.quiet) {
        Alpine.store('offlineDownloads')?.upsert({
          id: jobId,
          kind: 'manga',
          title: this.selected?.title || 'Manga chapter',
          subtitle: `Chapter ${chapter.chapter || ''}`,
          status: 'active',
        });
      }
      if (savingKey) this.savingChapterIds = { ...this.savingChapterIds, [savingKey]: true };
      if (!opts.bulk) {
        this.offlineProgress = { saved: 0, total: 0 };
        this.offlineStatus = `Saving chapter ${chapter.chapter || ''}...`;
      }
      if (!opts.quiet) Alpine.store('app').toast(`Saving chapter ${chapter.chapter || ''} offline...`, 'info', 2500);
      try {
        let pages = [];
        if (this.readerChapter?.source === chapter.source && this.readerChapter?.source_id === chapter.source_id && this.readerPages.length) {
          pages = this.readerPages;
        } else {
          const data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
          pages = data.pages || [];
        }
        const record = await window.PiMediaOffline.saveMangaChapter({
          series: this.selected || this.libraryItemForSeries({ source: chapter.source, source_id: chapter.series_source_id }) || {},
          chapter,
          pages,
        }, progress => {
          if (!opts.quiet) {
            Alpine.store('offlineDownloads')?.upsert({
              id: jobId,
              kind: 'manga',
              title: this.selected?.title || 'Manga chapter',
              subtitle: `Chapter ${chapter.chapter || ''}`,
              status: 'active',
              done: progress.saved || 0,
              total: progress.total || 0,
              progress: Math.round(((progress.saved || 0) / Math.max(1, progress.total || 1)) * 100),
            });
          }
          if (!opts.bulk) {
            this.offlineProgress = progress;
            this.offlineStatus = `Saving ${progress.saved}/${progress.total} pages...`;
          }
        }, opts.control || {});
        await this.loadOfflineItems();
        if (!opts.bulk) this.offlineStatus = `Saved ${record.series?.title || 'chapter'} · Chapter ${record.chapter?.chapter || '?'}`;
        if (!opts.quiet) {
          Alpine.store('offlineDownloads')?.complete(jobId, {
            title: record.series?.title || this.selected?.title || 'Manga chapter',
            subtitle: `Chapter ${record.chapter?.chapter || chapter.chapter || ''} saved offline`,
          });
          Alpine.store('app').toast('Chapter saved offline', 'ok');
        }
      } catch (e) {
        if (!opts.bulk) this.offlineStatus = e.message || 'Could not save chapter offline';
        if (!opts.quiet) {
          Alpine.store('offlineDownloads')?.fail(jobId, this.offlineStatus, {
            title: this.selected?.title || 'Manga chapter',
            subtitle: `Chapter ${chapter.chapter || ''}`,
          });
          Alpine.store('app').toast(this.offlineStatus, 'bad');
        }
        if (opts.quiet) throw e;
        return null;
      } finally {
        if (!opts.bulk) this.offlineProgress = null;
        if (savingKey) {
          const next = { ...this.savingChapterIds };
          delete next[savingKey];
          this.savingChapterIds = next;
        }
      }
    },

    async removeOfflineChapter(chapterOrRecord, opts = {}) {
      if (!window.PiMediaOffline || !chapterOrRecord) return false;
      const chapter = chapterOrRecord.chapter || chapterOrRecord;
      try {
        await window.PiMediaOffline.removeMangaChapter(chapter.source, chapter.source_id || chapter.chapter_id);
        if (opts.reload !== false) await this.loadOfflineItems();
        if (!opts.quiet) Alpine.store('app').toast('Offline chapter removed', 'ok');
        return true;
      } catch (e) {
        if (!opts.quiet) Alpine.store('app').toast(e.message || 'Could not remove offline chapter', 'bad');
        return false;
      }
    },

    closeReader() {
      clearTimeout(this._readerProgressTimer);
      this.readerOpen = false;
      this.readerLoading = false;
      this.readerChapter = null;
      this.readerOrigin = 'search';
      this.readerPages = [];
      this.readerStatus = '';
      this.readerPageIndex = 0;
      this.selectedReaderChapterId = '';
    },

    readerTitle() {
      if (!this.readerChapter) return 'Reader';
      const chapter = this.readerChapter.chapter ? `Chapter ${this.readerChapter.chapter}` : 'Chapter';
      return [chapter, this.readerChapter.title].filter(Boolean).join(' · ');
    },

    openReaderSource() {
      const url = this.readerChapter?.readable_at || this.readerChapter?.external_url;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    },

    backToChapterList() {
      if (this.readerOrigin === 'offline') {
        Alpine.store('app')?.showTab('offline');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('pimedia:offline-tab', { detail: { tab: 'manga' } }));
        }, 0);
        return;
      }
      const target = ['dashboard', 'results', 'detail', 'library', 'updates'].includes(this._readerReturnSection)
        ? this._readerReturnSection
        : (this.selected ? 'detail' : (this.library.length ? 'library' : 'dashboard'));
      this.setSection(target);
    },

    readerBackLabel() {
      if (this.readerOrigin === 'offline') return 'Back to Offline';
      const labels = { dashboard: 'Back to Home', results: 'Back to Results', detail: 'Back to Details', library: 'Back to Library', updates: 'Back to Updates' };
      return labels[this._readerReturnSection] || 'Back to Chapters';
    },

    adjacentChapter(direction) {
      if (!this.readerChapter) return null;
      const ordered = this.navigationChapters();
      const idx = ordered.findIndex(ch => ch.source === this.readerChapter.source && ch.source_id === this.readerChapter.source_id);
      if (idx < 0) return null;
      return ordered[idx + direction] || null;
    },

    async readAdjacent(direction) {
      if (this.readerLoading || this._readerNavigationPending) return;
      const chapter = this.adjacentChapter(direction);
      if (!chapter) return;
      this._readerNavigationPending = true;
      try {
        await this.openChapter(chapter, {
          returnSection: this._readerReturnSection,
          origin: this.readerOrigin,
          pageIndex: 0,
        });
      } finally {
        this._readerNavigationPending = false;
      }
    },

    readerAtSeriesEdge() {
      return !!this.readerChapter && (!this.adjacentChapter(1) || !this.adjacentChapter(-1));
    },

    handleReaderImageClick(event) {
      if (!this.readerOpen || this.readerLoading) return;
      const rect = event.currentTarget?.getBoundingClientRect?.();
      if (!rect?.width) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      if (ratio < 0.5) this.prevReaderStep();
      else this.nextReaderStep();
    },

    setReaderMode(mode) {
      this.readerMode = mode === 'paged' ? 'paged' : 'scroll';
      this.readerPageIndex = Math.min(this.readerPageIndex, Math.max(0, this.readerPages.length - 1));
      try { localStorage.setItem('hl_manga_reader_mode', this.readerMode); } catch {}
    },

    setReaderLayout(layout) {
      this.readerLayout = ['compact', 'balanced', 'full'].includes(layout) ? layout : 'balanced';
      try { localStorage.setItem('hl_manga_reader_layout', this.readerLayout); } catch {}
    },

    readerLayoutIndex() {
      return ['compact', 'balanced', 'full'].indexOf(this.readerLayout);
    },

    restoreReaderPrefs() {
      try {
        const layout = localStorage.getItem('hl_manga_reader_layout') || '';
        if (['compact', 'balanced', 'full'].includes(layout)) this.readerLayout = layout;
        const mode = localStorage.getItem('hl_manga_reader_mode') || '';
        if (['scroll', 'paged'].includes(mode)) this.readerMode = mode;
        const scale = Number.parseInt(localStorage.getItem('hl_manga_reader_scale') || '', 10);
        if (Number.isFinite(scale)) this.readerScale = Math.max(25, Math.min(150, scale));
      } catch {}
    },

    readerDeviceBucket() {
      try {
        return window.matchMedia?.('(max-width: 760px)')?.matches || window.innerWidth <= 760
          ? 'mobile'
          : 'desktop';
      } catch {
        return 'desktop';
      }
    },

    bindReaderDeviceScale() {
      if (this._readerDeviceScaleBound) return;
      this._readerDeviceScaleBound = true;
      const query = window.matchMedia?.('(max-width: 760px)');
      const restore = () => {
        if (this.readerOpen && this.readerChapter) this.restoreSeriesReaderScale(this.readerChapter);
      };
      query?.addEventListener?.('change', restore);
    },

    readerSeriesScaleKey(chapter = this.readerChapter) {
      const source = this.selected?.source || chapter?.series_source || chapter?.source || '';
      const seriesId = this.selected?.source_id || chapter?.series_source_id || chapter?.series_id || '';
      if (!source || !seriesId) return '';
      return `hl_manga_reader_scale:${this.readerDeviceBucket()}:${encodeURIComponent(source)}:${encodeURIComponent(seriesId)}`;
    },

    restoreSeriesReaderScale(chapter = this.readerChapter) {
      const key = this.readerSeriesScaleKey(chapter);
      if (!key) return;
      try {
        const value = Number.parseInt(localStorage.getItem(key) || '', 10);
        if (Number.isFinite(value)) this.readerScale = Math.max(25, Math.min(150, value));
      } catch {}
    },

    setReaderScale(value) {
      const next = Math.max(25, Math.min(150, Number.parseInt(value, 10) || 100));
      this.readerScale = next;
      try {
        localStorage.setItem('hl_manga_reader_scale', String(next));
        const key = this.readerSeriesScaleKey();
        if (key) localStorage.setItem(key, String(next));
      } catch {}
    },

    bumpReaderScale(delta) {
      this.setReaderScale(this.readerScale + delta);
    },

    resetReaderScale() {
      this.setReaderScale(100);
    },

    resetReaderScroll(behavior = 'auto', pageIndex = 0) {
      this.readerPageIndex = Math.max(0, Number(pageIndex) || 0);
      const cinemaActive = Alpine.store('app')?.activeTab === 'manga_cinema';
      const scopes = Array.from(document.querySelectorAll(cinemaActive ? '.mangaCinemaPage' : '[x-data="mangaView()"]'));
      const scope = scopes.find(node => node.getClientRects().length && getComputedStyle(node).display !== 'none') || null;
      const reader = scope?.querySelector('.mangaCinemaReaderPages, .mangaReaderPages, .mangaReaderPage');
      const scrollOwners = [];
      let node = reader || scope;
      while (node && node !== document.body && node !== document.documentElement) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight) scrollOwners.push(node);
        node = node.parentElement;
      }

      // The reader can sit inside a page-level scrolling shell on mobile.
      // Reset every owner as well as the document so this means page top,
      // not merely the first manga image.
      scrollOwners.forEach(owner => owner.scrollTo({ top: 0, left: 0, behavior }));
      const scrollingElement = document.scrollingElement;
      if (scrollingElement?.scrollTo) scrollingElement.scrollTo({ top: 0, left: 0, behavior });
      window.scrollTo({ top: 0, left: 0, behavior });
      Alpine.nextTick(() => requestAnimationFrame(() => {
        scrollOwners.forEach(owner => owner.scrollTo({ top: 0, left: 0, behavior }));
        if (scrollingElement?.scrollTo) scrollingElement.scrollTo({ top: 0, left: 0, behavior });
        window.scrollTo({ top: 0, left: 0, behavior });
        if (this.readerPageIndex > 0) {
          const target = scope?.querySelector(`[data-reader-page="${this.readerPageIndex}"]`);
          target?.scrollIntoView?.({ block: 'start', behavior });
        }
      }));
    },

    scrollReaderTop() {
      this.resetReaderScroll('smooth');
    },

    readerStyle() {
      const base = { compact: 760, balanced: 960, full: 1180 }[this.readerLayout] || 960;
      const pageMax = Math.max(180, Math.round(base * (this.readerScale / 100)));
      return `--manga-page-current-max:${pageMax}px;`;
    },

    selectReaderChapter() {
      const id = this.selectedReaderChapterId;
      const chapter = this.chapters.find(ch => (ch.id || `${ch.source}:${ch.source_id}`) === id);
      if (chapter) this.openChapter(chapter);
    },

    currentReaderPage() {
      return this.readerPages[this.readerPageIndex] || null;
    },

    nextReaderStep() {
      if (this.readerMode === 'paged' && this.readerPageIndex < this.readerPages.length - 1) {
        this.readerPageIndex += 1;
        this.scheduleReaderProgress();
        return;
      }
      this.readAdjacent(1);
    },

    prevReaderStep() {
      if (this.readerMode === 'paged' && this.readerPageIndex > 0) {
        this.readerPageIndex -= 1;
        this.scheduleReaderProgress();
        return;
      }
      this.readAdjacent(-1);
    },

    scheduleReaderProgress(delay = 700) {
      clearTimeout(this._readerProgressTimer);
      if (!this.readerChapter) return;
      const chapter = this.readerChapter;
      const pageIndex = this.readerPageIndex;
      this.persistReaderPage(chapter, pageIndex);
      this._readerProgressTimer = window.setTimeout(() => {
        if (chapter !== this.readerChapter) return;
        this.recordRead(chapter, pageIndex);
      }, delay);
    },

    handleReaderKey(event) {
      if (Alpine.store('app')?.activeTab !== 'manga' || this.section !== 'reader' || !this.readerOpen) return;
      const tag = (event.target?.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select'].includes(tag) || event.target?.isContentEditable) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.nextReaderStep();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.prevReaderStep();
      }
    },
  };
}
