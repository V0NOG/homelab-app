function booksView() {
  return {
    query: '',
    source: 'anna',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    _dl: {},

    async init() {},

    sourceLabel() {
      return {
        anna: "Anna's Archive",
        libgen: 'Library Genesis',
        piratebay: 'PirateBay Ebooks',
      }[this.source] || this.source;
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      try {
        if (this.source === 'piratebay') {
          const data = await API.torrentSearch(q, 'piratebay', 'ebooks', 1);
          this.results = (data.results || []).map(r => ({ ...r, _src: 'piratebay' }));
        } else {
          const data = await API.booksSearch(q, this.source);
          this.results = (data.results || []).map(r => ({ ...r, _src: this.source }));
        }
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

    openDownload(item) {
      if (!item.download_url) {
        Alpine.store('app').toast('No download link available', 'warn');
        return;
      }
      window.open(item.download_url, '_blank', 'noopener,noreferrer');
    },

    async queueTorrent(item) {
      const key = item.info_hash || item.magnet || item.title;
      if (this._dl[key]) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks');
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

    dlKey(item) {
      return item.info_hash || item.magnet || item.title;
    },

    extColor(ext) {
      const map = { epub: 'ok', pdf: 'info', mobi: 'warn', azw3: 'ok', djvu: 'warn', fb2: '' };
      return map[(ext || '').toLowerCase()] || '';
    },

    fmtSize: fmtBytes,
  };
}
