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
    _dl: {},

    recentlyAdded: [],
    recentLoading: false,

    async init() {
      await this._loadRecentlyAdded();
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

    async search() {
      if (this.loading) return;
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.searchElapsed = 0;
      this.status = 'Searching AudioBookBay…';
      this.results = [];
      clearInterval(this._searchTimer);
      this._searchTimer = setInterval(() => {
        this.searchElapsed += 1;
        this.status = this.searchElapsed >= 8
          ? `Still searching AudioBookBay… ${this.searchElapsed}s`
          : `Searching AudioBookBay… ${this.searchElapsed}s`;
      }, 1000);
      try {
        const cat = 'audiobooks';
        const data = await API.torrentSearch(q, this.source, cat, 1);
        if (!Array.isArray(data.results)) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        this.results = data.results;
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`
          : 'No results found';
      } catch (e) {
        const msg = this.searchErrorMessage(e);
        this.status = msg;
        Alpine.store('app').toast(msg, e?.status === 401 ? 'warn' : 'bad');
      } finally {
        this.loading = false;
        clearInterval(this._searchTimer);
        this._searchTimer = null;
      }
    },

    searchErrorMessage(e) {
      if (e?.status === 401 || e?.auth) return 'Your session has expired. Please sign in again.';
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
