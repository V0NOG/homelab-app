function audiobooksView() {
  return {
    query: '',
    source: 'audiobookbay',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    searchElapsed: 0,
    _searchTimer: null,
    _searchSeq: 0,
    diag: null,
    _dl: {},

    recentlyAdded: [],
    recentLoading: false,
    section: 'search',
    audiobookRecommendations: [],
    audiobookRecommendationsLoading: false,
    audiobookRecommendationsStatus: '',
    audiobookSeedQuery: '',
    audiobookSeedResults: [],
    audiobookSeedSelected: null,
    audiobookSeedLoading: false,
    audiobookSeedOpen: false,
    audiobookSeedStatus: '',
    _audiobookSeedTimer: null,
    lists: [],
    listsLoading: false,
    listsStatus: '',
    newListName: '',
    listAddTarget: {},
    confirmDeleteListId: '',
    draggedListItem: null,

    async lazyInit() {
      await Promise.all([
        this._loadRecentlyAdded(),
      ]);
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
      }
      if (!this._mediaSectionBound) {
        this._mediaSectionBound = true;
        window.addEventListener('pimedia:media-section', (event) => {
          const detail = event.detail || {};
          if (detail.tab === 'audiobooks') this.setSection(detail.section || 'search');
        });
      }
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'audiobooks') return;
      this.setSection('search');
      this.source = 'all';
      this.query = detail.query || '';
      this.status = 'Use Search Audiobooks to check all audiobook sources. Long provider searches run as background jobs.';
      Alpine.store('app').focusHelperTarget('#audiobookSearchCard [data-main-search]');
    },

    handleHomeOpen(detail) {
      if (detail.target !== 'audiobooks') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      const item = detail.item || detail.result?.raw || detail.result || {};
      this.setSection('search');
      this.source = item.source || 'all';
      this.query = item.title || detail.query || '';
      if (item.title || item.magnet || item.info_hash) {
        const key = this.dlKey(item);
        const rest = (this.results || []).filter(row => this.dlKey(row) !== key);
        this.results = [item, ...rest].slice(0, Math.max(1, this.results.length || 1));
        this.status = `Selected audiobook ready: ${this.query || 'audiobook'}`;
      } else {
        this.status = 'Audiobook search is ready.';
      }
      requestAnimationFrame(() => document.getElementById('audiobookSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    async _loadRecentlyAdded() {
      this.recentLoading = true;
      try {
        const data = await API.audiobooksRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 12);
      } catch (e) {
        this.recentlyAdded = [];
        if (e?.status === 401) this.status = 'Your session has expired. Please sign in again.';
      }
      finally { this.recentLoading = false; }
    },

    fmtRecentWhen(ts) {
      if (!ts) return '';
      const diff = Math.max(0, Date.now() / 1000 - ts);
      if (diff < 3600)   return `${Math.round(diff / 60)}m ago`;
      if (diff < 86400)  return `${Math.round(diff / 3600)}h ago`;
      if (diff < 604800) return `${Math.round(diff / 86400)}d ago`;
      return new Date(ts * 1000).toLocaleDateString();
    },

    setSection(name) {
      this.section = ['search', 'recommendations', 'lists'].includes(name) ? name : 'search';
      if (this.section === 'lists') this._loadLists();
    },

    async _loadRecommendations(refresh = false) {
      this.audiobookRecommendationsLoading = true;
      this.audiobookRecommendationsStatus = refresh ? 'Refreshing recommendations…' : 'Loading recommendations…';
      try {
        const data = await API.bookRecommendations('audiobooks', refresh);
        this.audiobookRecommendations = (data.sections || []).filter(s => (s.items || []).length);
        const err = (data.errors || [])[0]?.message || '';
        this.audiobookRecommendationsStatus = this.audiobookRecommendations.length
          ? ''
          : (err || 'No audiobook recommendations yet.');
      } catch (e) {
        this.audiobookRecommendations = [];
        this.audiobookRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.audiobookRecommendationsLoading = false;
      }
    },

    async searchAudiobookSeeds() {
      const q = this.audiobookSeedQuery.trim();
      clearTimeout(this._audiobookSeedTimer);
      if (!q || q.length < 2) {
        this.audiobookSeedResults = [];
        this.audiobookSeedOpen = false;
        this.audiobookSeedStatus = '';
        return;
      }
      this.audiobookSeedLoading = true;
      this.audiobookSeedStatus = 'Searching…';
      try {
        const data = await API.bookRecommendationSeeds('audiobooks', q, 8);
        this.audiobookSeedResults = data.items || [];
        this.audiobookSeedOpen = this.audiobookSeedResults.length > 0;
        this.audiobookSeedStatus = this.audiobookSeedResults.length ? `${this.audiobookSeedResults.length} found` : 'No matches found';
      } catch (e) {
        this.audiobookSeedResults = [];
        this.audiobookSeedOpen = false;
        this.audiobookSeedStatus = e.message || 'Search unavailable';
      } finally {
        this.audiobookSeedLoading = false;
      }
    },

    scheduleAudiobookSeedSearch() {
      this.audiobookSeedSelected = null;
      clearTimeout(this._audiobookSeedTimer);
      this._audiobookSeedTimer = setTimeout(() => this.searchAudiobookSeeds(), 220);
    },

    selectAudiobookSeed(seed) {
      this.audiobookSeedSelected = seed;
      this.audiobookSeedQuery = seed.label || seed.title || '';
      this.audiobookSeedOpen = false;
      this.loadSeedRecommendations(seed);
    },

    async loadSeedRecommendations(seed = this.audiobookSeedSelected) {
      if (!seed) return;
      this.audiobookRecommendationsLoading = true;
      this.audiobookRecommendationsStatus = `Finding audiobooks like ${seed.title || 'that'}…`;
      try {
        const data = await API.bookRecommendationsFromSeed('audiobooks', seed);
        this.audiobookRecommendations = (data.sections || []).filter(s => (s.items || []).length);
        const err = (data.errors || [])[0]?.message || '';
        this.audiobookRecommendationsStatus = this.audiobookRecommendations.length
          ? ''
          : (err || 'No similar audiobooks found.');
      } catch (e) {
        this.audiobookRecommendations = [];
        this.audiobookRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.audiobookRecommendationsLoading = false;
      }
    },

    async findSimilarFromSeedInput() {
      if (this.audiobookSeedSelected) {
        await this.loadSeedRecommendations(this.audiobookSeedSelected);
        return;
      }
      if (this.audiobookSeedResults.length) {
        this.selectAudiobookSeed(this.audiobookSeedResults[0]);
        return;
      }
      await this.searchAudiobookSeeds();
      if (this.audiobookSeedResults.length) this.selectAudiobookSeed(this.audiobookSeedResults[0]);
    },

    recommendationMeta(item) {
      return [item.author, item.year].filter(Boolean).join(' · ') || 'Audiobook';
    },

    async _loadLists() {
      this.listsLoading = true;
      this.listsStatus = 'Loading lists…';
      try {
        const data = await API.userLists('audiobooks');
        this.lists = data.lists || [];
        this.listsStatus = this.lists.length ? '' : 'No audiobook lists yet.';
      } catch (e) {
        this.lists = [];
        this.listsStatus = e.message || 'Lists unavailable';
      } finally {
        this.listsLoading = false;
      }
    },

    async createList() {
      const name = this.newListName.trim();
      if (!name) return;
      try {
        const data = await API.userListCreate('audiobooks', name);
        this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
        this.newListName = '';
        Alpine.store('app').toast('List created', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async createDefaultList() {
      const data = await API.userListCreate('audiobooks', 'Listen Later');
      this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
      return data.list;
    },

    requestDeleteList(list) {
      this.confirmDeleteListId = list?.id || '';
    },

    cancelDeleteList() {
      this.confirmDeleteListId = '';
    },

    async deleteList(list) {
      if (this.confirmDeleteListId !== list.id) {
        this.requestDeleteList(list);
        return;
      }
      try {
        await API.userListDelete('audiobooks', list.id);
        this.lists = this.lists.filter(l => l.id !== list.id);
        this.confirmDeleteListId = '';
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async removeListItem(list, item) {
      try {
        const data = await API.userListRemove('audiobooks', list.id, item.id);
        this.lists = this.lists.map(l => l.id === list.id ? data.list : l);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async moveListItem(fromList, item, toListId) {
      if (!fromList || !item || !toListId || toListId === fromList.id) return;
      try {
        const data = await API.userListMove('audiobooks', fromList.id, item.id, toListId);
        await this._loadLists();
        Alpine.store('app').toast('Moved to ' + (data.list?.name || 'list'), 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    startListDrag(list, item) {
      this.draggedListItem = { listId: list.id, itemId: item.id };
    },

    async dropListItem(targetList) {
      const drag = this.draggedListItem;
      this.draggedListItem = null;
      if (!drag || !targetList || drag.listId === targetList.id) return;
      const source = this.lists.find(l => l.id === drag.listId);
      const item = source?.items?.find(i => i.id === drag.itemId);
      if (source && item) await this.moveListItem(source, item, targetList.id);
    },

    async addRecommendationToList(item) {
      const listId = this.listAddTarget[item.id] || this.lists[0]?.id;
      try {
        await window.PiMediaLists.add(this, 'audiobooks', {
          title: item.title,
          author: item.author,
          year: item.year,
          subtitle: this.recommendationMeta(item),
          coverUrl: item.coverUrl,
          source: 'recommendation',
          searchQuery: item.searchQuery || [item.title, item.author].filter(Boolean).join(' '),
        }, { defaultName: 'Audiobooks', listId });
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async addSearchResultToList(item) {
      try {
        const title = item.title || item.name || '';
        await window.PiMediaLists.add(this, 'audiobooks', {
          title,
          author: item.author || '',
          subtitle: [item.source, item.size_bytes ? fmtBytes(item.size_bytes) : '', item.seeders ? `${item.seeders} seeders` : ''].filter(Boolean).join(' · '),
          source: item.source || 'search',
          searchQuery: title,
        }, { defaultName: 'Audiobooks' });
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async searchRecommendation(item) {
      this.setSection('search');
      this.source = 'all';
      this.query = item.searchQuery || [item.title, item.author].filter(Boolean).join(' ');
      await Alpine.nextTick();
      requestAnimationFrame(() => document.getElementById('audiobookSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      await this.search();
    },

    // Standalone PWA / service-worker awareness for diagnostics.
    get isStandalone() {
      try {
        return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
      } catch { return false; }
    },
    get debugEnabled() {
      try { return localStorage.getItem('hl_debug_api') === '1' || new URLSearchParams(location.search).get('debug') === 'api'; }
      catch { return false; }
    },
    _newCorrelationId() {
      try {
        if (crypto?.randomUUID) return crypto.randomUUID();
      } catch {}
      return `ios-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    },
    _diagBase() {
      return {
        assetVersion: window.PIMEDIA_ASSET_VERSION || '',
        origin: location.origin,
        apiBase: '/api/v1',
        standalone: this.isStandalone,
        sw: (navigator.serviceWorker && navigator.serviceWorker.controller) ? 'controlled' : 'none',
        online: navigator.onLine,
        visibility: document.visibilityState || '',
        jobId: '',
        correlationId: '',
        polls: 0,
        lastPollStatus: '',
        lastHttpStatus: '',
        elapsed: 0,
        status: 'idle',
        error: '',
      };
    },
    async copyDiagnostics() {
      if (!this.debugEnabled || !this.diag) return;
      const safe = {
        ...this.diag,
        queryLength: (this.query || '').length,
        userAgent: navigator.userAgent,
      };
      try {
        await navigator.clipboard.writeText(JSON.stringify(safe, null, 2));
        Alpine.store('app').toast('Diagnostics copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy diagnostics', 'warn');
      }
    },

    // AudioBookBay can take 30–90s to scrape. Holding one long fetch open is
    // unreliable on iOS Safari / installed PWAs (they abort long/background
    // requests). Instead submit a job, then poll quick endpoints that iOS
    // never kills. Each poll is a short request; the loading state always
    // clears in finally so the UI can never spin forever.
    async search() {
      if (this.loading) return;            // prevent duplicate submissions
      const q = this.query.trim();
      if (!q) return;
      const seq = ++this._searchSeq;
      this.loading = true;
      this.searchElapsed = 0;
      const sourceName = { audiobookbay: 'AudioBookBay', piratebay: 'PirateBay', '1337x': '1337x', all: 'all audiobook sources' }[this.source] || this.source;
      this.status = `Searching ${sourceName}…`;
      this.results = [];
      const correlationId = this._newCorrelationId();
      this.diag = { ...this._diagBase(), status: 'submitting', correlationId };
      clearInterval(this._searchTimer);
      const startedAt = Date.now();
      this._searchTimer = setInterval(() => {
        this.searchElapsed = Math.round((Date.now() - startedAt) / 1000);
        this.status = this.searchElapsed >= 8
          ? `Still searching ${sourceName}… ${this.searchElapsed}s`
          : `Searching ${sourceName}… ${this.searchElapsed}s`;
      }, 1000);

      try {
        const job = await API.torrentSearchJobCreate(q, this.source, 'audiobooks', 1, correlationId);
        if (!job || !job.job_id) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        this.diag.jobId = job.job_id;
        this.diag.correlationId = job.correlation_id || correlationId;
        this.diag.status = 'polling';

        const deadline = Date.now() + 120000;   // hard cap so we never poll forever
        let data = null;
        while (Date.now() < deadline) {
          if (seq !== this._searchSeq) return;   // superseded by a newer search
          await new Promise(r => setTimeout(r, 1500));
          this.diag.polls += 1;
          let poll;
          try {
            poll = await API.torrentSearchJobGet(job.job_id);
            this.diag.lastPollStatus = poll.status || '';
            this.diag.lastHttpStatus = '200';
            this.diag.elapsed = poll.elapsed || this.searchElapsed;
            if (poll.correlation_id) this.diag.correlationId = poll.correlation_id;
          } catch (pe) {
            this.diag.lastHttpStatus = pe?.status || pe?.code || 'poll-error';
            this.diag.error = this.searchErrorMessage(pe);
            // A single failed poll (e.g. transient) shouldn't abort; keep trying
            // until the deadline. A 404 means the job expired — surface that.
            if (pe?.status === 404) throw pe;
            if (pe?.status === 401) throw pe;
            continue;
          }
          if (poll.status === 'done') { data = poll; break; }
          if (poll.status === 'error') {
            throw Object.assign(new Error(poll.error || 'Audiobook search failed'),
              { status: poll.http_status, code: 'PROVIDER_UNAVAILABLE' });
          }
        }
        if (seq !== this._searchSeq) return;
        if (!data) throw Object.assign(new Error('Search timed out'), { code: 'TIMEOUT' });
        if (!Array.isArray(data.results)) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        this.diag.status = 'done';
        this.results = data.results;
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`
          : 'No results found';
      } catch (e) {
        if (seq !== this._searchSeq) return;
        this.diag.status = 'error';
        this.diag.error = this.searchErrorMessage(e);
        this.diag.visibility = document.visibilityState || '';
        this.diag.online = navigator.onLine;
        const msg = this.searchErrorMessage(e);
        this.status = msg;
        Alpine.store('app').toast(msg, e?.status === 401 ? 'warn' : 'bad');
      } finally {
        if (seq === this._searchSeq) this.loading = false;
        clearInterval(this._searchTimer);
        this._searchTimer = null;
      }
    },

    searchErrorMessage(e) {
      if (e?.status === 401 || e?.auth) return 'Your session has expired. Please sign in again.';
      if (e?.status === 404) return 'Search expired before it finished. Please try again.';
      if (e?.code === 'NETWORK_ERROR') return 'Network error. Check your connection to PiMedia.';
      if (e?.code === 'TIMEOUT') return 'Audiobook search timed out. Try again from the same network.';
      if (e?.code === 'INVALID_RESPONSE') return 'Invalid response from PiMedia.';
      if ([502, 503, 504].includes(e?.status) || e?.code === 'PROVIDER_UNAVAILABLE') {
        return 'Audiobook search is currently unavailable.';
      }
      return `Error: ${e?.message || 'Audiobook search failed'}`;
    },

    dlKey(item) {
      return item.info_hash || item.title;
    },

    async download(item) {
      const key = this.dlKey(item);
      if (this._dl[key]) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'audiobooks');
        Alpine.store('app').toast(`Queued: ${item.title}`, 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    fmtSize: fmtBytes,
  };
}
