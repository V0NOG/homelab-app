function torrentsView() {
  return {
    // Search state
    query: '',
    source: 'all',
    category: 'all',
    page: 1,
    results: [],
    loading: false,
    status: '',
    sources: [],

    // Review modal
    reviewOpen: false,
    reviewItem: null,
    reviewFiles: [],
    reviewLoading: false,
    destType: 'movies',
    titleInput: '',
    yearInput: '',
    seasonInput: '1',
    tvAutoSplit: true,
    customSubfolder: '',
    tmdbMatches: [],
    selectedTmdb: null,

    // Recently added
    recentlyAdded: [],
    _dl: {},

    async init() {
      await this._loadSources();
      await this._loadRecentlyAdded();
    },

    async _loadSources() {
      try {
        const data = await API.torrentSources();
        // Backend returns { piratebay: {...}, "1337x": {...}, nyaa: {...} }
        this.sources = Object.entries(data).map(([name, info]) => ({
          name,
          categories: info.categories || [],
        }));
      } catch { this.sources = []; }
    },

    async _loadRecentlyAdded() {
      try {
        const data = await API.jellyfinRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 10);
      } catch { this.recentlyAdded = []; }
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      this.page = 1;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, this.page);
        this.results = data.results || [];
        this.status = this.results.length ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}` : 'No results';
      } catch (e) {
        this.status = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
    },

    async loadMore() {
      this.page++;
      this.loading = true;
      try {
        const data = await API.torrentSearch(this.query.trim(), this.source, this.category, this.page);
        this.results = this.results.concat(data.results || []);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
    },

    async download(item) {
      const key = this.dlKey(item);
      if (this._dl[key]) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, item.category);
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

    async openReview(queueItem) {
      this.reviewOpen = true;
      this.reviewLoading = true;
      this.reviewItem = queueItem;
      this.reviewFiles = [];
      this.tmdbMatches = [];
      this.selectedTmdb = null;
      this.destType = 'movies';
      this.titleInput = '';
      this.yearInput = '';
      this.seasonInput = '1';
      this.customSubfolder = '';
      try {
        const data = await API.torrentPrepare(queueItem.id);
        this.reviewFiles = (data.files || []).map(f => ({ ...f, keep: f.default_action === 'keep' && !f.is_sample }));
        // Backend provides both canonical `candidates`/`suggested` and flat aliases
        this.tmdbMatches = data.tmdb_matches || data.candidates || [];
        const sug = data.suggested || {};
        this.destType = data.suggested_dest || sug.kind || 'movies';
        this.titleInput = data.suggested_title || sug.title || sug.show || queueItem.title || queueItem.name || '';
        this.yearInput = data.suggested_year || sug.year ? String(data.suggested_year || sug.year) : '';
        if (this.destType === 'tv') this.seasonInput = String(sug.season || 1);
        if (this.tmdbMatches.length) this.selectedTmdb = this.tmdbMatches[0];
      } catch (e) {
        Alpine.store('app').toast('Could not load review: ' + e.message, 'bad');
        this.reviewOpen = false;
      } finally {
        this.reviewLoading = false;
      }
    },

    get reviewDest() {
      if (this.destType === 'other') return `/mnt/media/${this.customSubfolder || '…'}`;
      const base = { movies: '/mnt/media/Movies', tv: '/mnt/media/TV', music: '/mnt/media/Music' }[this.destType] || '/mnt/media/Other';
      const title = this.titleInput || '…';
      const year = this.yearInput ? ` (${this.yearInput})` : '';
      if (this.destType === 'tv') {
        const s = String(this.seasonInput || 1).padStart(2, '0');
        return `${base}/${title}${year}/Season ${s}/`;
      }
      return `${base}/${title}${year}/`;
    },

    async approveMove() {
      if (!this.reviewItem) return;
      const keepFiles = this.reviewFiles.filter(f => f.keep).map(f => f.rel);
      const body = {
        id: this.reviewItem.id,
        dest_type: this.destType,
        title: this.titleInput.trim(),
        year: this.yearInput ? parseInt(this.yearInput) : null,
        season: this.destType === 'tv' ? parseInt(this.seasonInput) : null,
        tv_auto_split: this.tvAutoSplit,
        custom_subfolder: this.destType === 'other' ? this.customSubfolder : null,
        keep_files: keepFiles,
        tmdb_id: this.selectedTmdb?.id || null,
        tmdb_type: this.selectedTmdb?.type || null,
      };
      try {
        await API.torrentProcess(body);
        this.reviewOpen = false;
        // Remove queue entry now that it's been moved — also cleans it from Transmission
        try { await API.torrentDelete(this.reviewItem.id); } catch (_) {}
        Alpine.store('app').toast('Moved successfully!', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast('Move failed: ' + e.message, 'bad');
      }
    },

    setDestType(t) {
      this.destType = t;
    },

    dlKey(item) {
      return item.info_hash || item.title;
    },

    fmtSize: fmtBytes,
    fmtDate,
  };
}
