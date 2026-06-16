function booksView() {
  return {
    query: '',
    source: 'oceanofpdf',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    _dl: {},
    _kindleStatus: null,
    _kindleDd: {},

    recentlyAdded: [],
    recentLoading: false,

    async init() {
      await Promise.all([
        this._loadRecentlyAdded(),
        this._loadKindleStatus(),
      ]);
    },

    async _loadRecentlyAdded() {
      this.recentLoading = true;
      try {
        const data = await API.booksRecentlyAdded();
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

    async _loadKindleStatus() {
      const status = await API.kindleLinkGet().catch(() => ({}));
      const emails = Array.isArray(status.kindle_emails) ? status.kindle_emails : [];
      if (!emails.length && status.kindle_email) emails.push({ email: status.kindle_email });
      status.kindle_emails = emails;
      status.destinations = Array.isArray(status.destinations) ? status.destinations : emails.map(e => ({
        id: e.id || e.email,
        platform: 'kindle',
        label: e.label || e.email,
        delivery_method: 'email',
        destination_address: e.email,
      }));
      status.linked = status.destinations.length > 0;
      this._kindleStatus = status;
      return status;
    },

    async _kindleStatusReady() {
      const status = await this._loadKindleStatus();
      if (!status.linked) {
        Alpine.store('app').toast('Add an e-reader in Settings first', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return null;
      }
      return status;
    },

    // Label adapts to which platforms the user has configured.
    sendLabel() {
      const dests = this.readingDestinations();
      const hasKindle = dests.some(d => d.platform === 'kindle');
      const hasKobo = dests.some(d => d.platform === 'kobo');
      if (hasKindle && hasKobo) return 'Send to E-Reader';
      if (hasKobo && !hasKindle) return 'Send to Kobo';
      return 'Send to Kindle';
    },

    kindleAccounts() {
      return Array.isArray(this._kindleStatus?.kindle_emails) ? this._kindleStatus.kindle_emails : [];
    },
    readingDestinations() {
      return Array.isArray(this._kindleStatus?.destinations) ? this._kindleStatus.destinations.filter(d => d.enabled !== false) : [];
    },
    destinationGroups() {
      const groups = [];
      const all = this.readingDestinations();
      for (const platform of ['kindle', 'kobo']) {
        const items = all.filter(d => d.platform === platform);
        if (items.length) groups.push({ platform, label: platform === 'kindle' ? 'Kindle' : 'Kobo', items });
      }
      return groups;
    },
    destinationLabel(dest) {
      if (dest.platform === 'kindle') return `${dest.label || 'Kindle'} — ${dest.destination_address || ''}`;
      if (dest.platform === 'kobo') {
        const via = dest.delivery_method === 'dropbox'
          ? (dest.connected ? 'Dropbox' : 'Dropbox — connect first')
          : 'Manual download';
        return `${dest.label || 'Kobo'} — ${via}`;
      }
      return dest.label || dest.platform;
    },

    hasMultipleKindles() {
      return this.readingDestinations().length > 1;
    },

    async toggleKindleDropdown(item) {
      const key = this.sendKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      if (this.readingDestinations().length <= 1) {
        await this.sendToKindle(item, { destination_id: this.readingDestinations()[0]?.id || '' });
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },

    closeKindleDropdown(item) {
      const key = this.sendKey(item);
      if (!this._kindleDd[key]) return;
      const next = { ...this._kindleDd };
      delete next[key];
      this._kindleDd = next;
    },

    isKindleDropdownOpen(item) {
      return !!this._kindleDd[this.sendKey(item)];
    },

    async sendToKindle(item, opts = {}) {
      const key = `kindle:${this.dlKey(item)}`;
      if (this._dl[key]) return;

      if (!await this._kindleStatusReady()) return;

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
        const useDevice = opts.destination_id || opts.send_all;
        const res = useDevice
          ? await API.bookSendToDevice(savedPath, item.title, opts)
          : await API.bookSendToKindle(savedPath, item.title, opts);
        const count = Array.isArray(res.delivered) ? res.delivered.length : (Array.isArray(res.kindle_emails) ? res.kindle_emails.length : 1);
        const failed = Array.isArray(res.failed) ? res.failed.length : 0;
        if (failed) {
          Alpine.store('app').toast(`Delivered to ${count} destination${count === 1 ? '' : 's'}; ${failed} failed`, 'warn', 6000);
        } else {
          Alpine.store('app').toast(count > 1 ? `Delivered to ${count} destinations: ${item.title}` : `Delivered: ${item.title}`, 'ok', 5000);
        }
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKindleDropdown(item);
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

    // Title heuristic: hide Send-to-Kindle on torrents that obviously aren't
    // ebooks (video bundles tagged under ebooks). Conservative — defaults to
    // true if no negative signals so unusual but valid titles still get it.
    isEbookLikeTitle(title) {
      const t = (title || '').toLowerCase();
      const videoHints = ['1080p','720p','480p','2160p','bluray','blu-ray','webrip','web-dl','webdl','hdrip','x264','x265','h264','h265','hevc','xvid','divx','dvdrip','.mkv','.mp4','.avi','remux','brrip'];
      if (videoHints.some(h => t.includes(h))) return false;
      const audioHints = ['flac','320kbps','mp3 album','discography'];
      if (audioHints.some(h => t.includes(h))) return false;
      return true;
    },

    async togglePirateBayKindleDropdown(item) {
      const key = this.pbKindleKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      const dests = this.readingDestinations();
      if (dests.length <= 1) {
        await this.pirateBaySendToKindle(item, { destination_id: dests[0]?.id || '' });
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },

    // Queue a PirateBay ebook and auto-deliver to the chosen e-reader(s) on
    // completion. Routes Kindle via SMTP and Kobo via the Dropbox provider.
    async pirateBaySendToKindle(item, opts = {}) {
      const key = `kindle:${item.info_hash || item.magnet || item.title}`;
      if (this._dl[key]) return;
      if (!await this._kindleStatusReady()) return;

      const dests = this.readingDestinations();
      const payload = {};
      if (opts.send_all_kindle) {
        payload.kindle_send = true; payload.kindle_send_all = true;
      } else if (opts.send_all_kobo) {
        payload.kobo_destination_ids = dests.filter(d => d.platform === 'kobo' && d.connected).map(d => d.id);
      } else {
        const dest = opts.destination_id ? dests.find(d => d.id === opts.destination_id) : dests[0];
        if (dest?.platform === 'kindle') { payload.kindle_send = true; payload.kindle_email = dest.destination_address; }
        else if (dest?.platform === 'kobo') { payload.kobo_destination_ids = [dest.id]; }
      }
      if (payload.kobo_destination_ids && payload.kobo_destination_ids.length === 0) {
        Alpine.store('app').toast('Connect that Kobo to Dropbox first', 'warn');
        return;
      }

      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks', payload);
        Alpine.store('app').toast('Queued — will auto-deliver when the download completes', 'ok', 5000);
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKindleDropdown(item);
      }
    },

    pbKindleKey(item) {
      return `kindle:${item.info_hash || item.magnet || item.title}`;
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
