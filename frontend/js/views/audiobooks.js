function audiobooksView() {
  return {
    query: '',
    source: 'audiobookbay',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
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
      } catch { this.recentlyAdded = []; }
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
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      try {
        const cat = 'audiobooks';
        const data = await API.torrentSearch(q, this.source, cat, 1);
        this.results = data.results || [];
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`
          : 'No results found';
      } catch (e) {
        this.status = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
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
