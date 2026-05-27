function booksView() {
  return {
    query: '',
    source: 'oceanofpdf',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    _dl: {},

    async init() {},

    sourceLabel() {
      return {
        oceanofpdf: 'OceanofPDF',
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

    async downloadBook(item) {
      if (item.direct_download && item._src === 'oceanofpdf') {
        const key = item.download_url || item.id || item.title;
        if (this._dl[key]) return;
        this._dl = { ...this._dl, [key]: true };
        try {
          const res = await API.booksDownload({
            source: item._src,
            title: item.title,
            extension: item.extension,
            download_url: item.download_url,
          });
          const size = res.size ? ` · ${fmtBytes(res.size)}` : '';
          Alpine.store('app').toast(`Added to Books: ${item.title}${size}`, 'ok', 5000);
        } catch (e) {
          Alpine.store('app').toast(e.message, 'bad');
        } finally {
          const d = { ...this._dl };
          delete d[key];
          this._dl = d;
        }
        return;
      }
      if (item.source_url) {
        window.open(item.source_url, '_blank', 'noopener,noreferrer');
        return;
      }
      this.openDownload(item);
    },

    async sendToKindle(item) {
      const key = `kindle:${this.dlKey(item)}`;
      if (this._dl[key]) return;

      const status = await API.kindleLinkGet().catch(() => ({}));
      if (!status.configured) {
        Alpine.store('app').toast('Send to Kindle not configured on the server', 'warn');
        return;
      }
      if (!status.linked) {
        Alpine.store('app').toast('Link your Kindle address first', 'info');
        Alpine.store('app').pendingSettingsSection = 'kindle';
        Alpine.store('app').showTab('settings');
        return;
      }

      if (!(item.direct_download && item._src === 'oceanofpdf')) {
        Alpine.store('app').toast('Only OceanofPDF results can be sent directly', 'warn');
        return;
      }

      this._dl = { ...this._dl, [key]: true };
      try {
        let savedPath = item._savedPath;
        if (!savedPath) {
          const dl = await API.booksDownload({
            source: item._src,
            title: item.title,
            extension: item.extension,
            download_url: item.download_url,
          });
          savedPath = dl.path;
          item._savedPath = savedPath;
        }
        await API.bookSendToKindle(savedPath, item.title);
        Alpine.store('app').toast(`Sent to Kindle: ${item.title}`, 'ok', 5000);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    sendKey(item) {
      return `kindle:${this.dlKey(item)}`;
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
      return item.info_hash || item.magnet || item.download_url || item.source_url || item.title;
    },

    extColor(ext) {
      const map = { epub: 'ok', pdf: 'info', mobi: 'warn', azw3: 'ok', djvu: 'warn', fb2: '' };
      return map[(ext || '').toLowerCase()] || '';
    },

    fmtSize: fmtBytes,
  };
}
