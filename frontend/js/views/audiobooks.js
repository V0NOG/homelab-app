function audiobooksView() {
  return {
    query: '',
    source: 'all',
    results: [],
    loading: false,
    status: '',

    async init() {},

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      try {
        const data = await API.torrentSearch(q, this.source, 'audiobooks', 1);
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

    async download(item) {
      try {
        await API.torrentDownload(item.magnet, item.title, 'audiobooks');
        Alpine.store('app').toast(`Queued: ${item.title}`, 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      }
    },

    fmtSize: fmtBytes,
  };
}
