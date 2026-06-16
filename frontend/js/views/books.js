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
    _koboStatus: null,
    _koboDd: {},
    friendTransfers: [],

    recentlyAdded: [],
    recentLoading: false,

    async init() {
      await Promise.all([
        this._loadRecentlyAdded(),
        this._loadKindleStatus(),
        this._loadKoboStatus(),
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

    // ── Kindle (email delivery) ─────────────────────────────────────────
    async _loadKindleStatus() {
      const status = await API.kindleLinkGet().catch(() => ({}));
      const emails = Array.isArray(status.kindle_emails) ? status.kindle_emails : [];
      if (!emails.length && status.kindle_email) emails.push({ email: status.kindle_email });
      status.kindle_emails = emails;
      status.linked = emails.length > 0;
      this._kindleStatus = status;
      return status;
    },

    async _kindleStatusReady() {
      const status = await this._loadKindleStatus();
      if (!status.configured) {
        Alpine.store('app').toast('Send to Kindle not configured on the server', 'warn');
        return null;
      }
      if (!status.linked) {
        Alpine.store('app').toast('Link your Kindle address first', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return null;
      }
      return status;
    },

    kindleAccounts() {
      return Array.isArray(this._kindleStatus?.kindle_emails) ? this._kindleStatus.kindle_emails : [];
    },
    hasMultipleKindles() {
      return this.kindleAccounts().length > 1;
    },

    async toggleKindleDropdown(item) {
      const key = this.sendKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      if (this.kindleAccounts().length <= 1) {
        await this.sendToKindle(item, { kindle_email: this.kindleAccounts()[0]?.email || status.kindle_email || '' });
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
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKindle(savedPath, item.title, opts);
        const count = Array.isArray(res.kindle_emails) ? res.kindle_emails.length : 1;
        const failed = Array.isArray(res.failed) ? res.failed.length : 0;
        if (failed) {
          Alpine.store('app').toast(`Sent to ${count} Kindle account${count === 1 ? '' : 's'}; ${failed} failed`, 'warn', 6000);
        } else {
          Alpine.store('app').toast(count > 1 ? `Sent to ${count} Kindle accounts: ${item.title}` : `Sent to Kindle: ${item.title}`, 'ok', 5000);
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

    // ── Kobo (browser receiver delivery) ────────────────────────────────
    async _loadKoboStatus() {
      const status = await API.koboDevices().catch(() => ({ devices: [] }));
      status.devices = Array.isArray(status.devices) ? status.devices : [];
      this._koboStatus = status;
      return status;
    },
    koboDevices() {
      return Array.isArray(this._koboStatus?.devices) ? this._koboStatus.devices : [];
    },
    onlineKoboDevices() {
      return this.koboDevices().filter(d => d.online);
    },
    hasKobo() {
      return this.koboDevices().length > 0 || !!this._koboStatus?.public_enabled;
    },
    hasMultipleKobos() {
      return this.koboDevices().length > 1;
    },
    koboLabel(d) {
      return `${d.label || 'Kobo'}${d.online ? '' : ' (offline)'}`;
    },

    async _koboReady() {
      const status = await this._loadKoboStatus();
      if (!status.devices.length && !status.public_enabled) {
        Alpine.store('app').toast('Pair a Kobo or ask an admin to configure remote Kobo delivery', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return null;
      }
      return status;
    },

    koboKey(item) {
      return `kobo:${this.dlKey(item)}`;
    },
    isKoboDropdownOpen(item) {
      return !!this._koboDd[this.koboKey(item)];
    },
    closeKoboDropdown(item) {
      const key = this.koboKey(item);
      if (!this._koboDd[key]) return;
      const next = { ...this._koboDd };
      delete next[key];
      this._koboDd = next;
    },

    async toggleKoboDropdown(item) {
      const key = this.koboKey(item);
      if (this._dl[key]) return;
      const status = await this._koboReady();
      if (!status) return;
      if (this.koboDevices().length === 1 && !status.public_enabled) {
        await this.sendToKobo(item, { device_id: this.koboDevices()[0]?.id || '' });
        return;
      }
      this._koboDd = { ...this._koboDd, [key]: !this._koboDd[key] };
    },

    _koboToast(res) {
      const delivered = Array.isArray(res.delivered) ? res.delivered : [];
      const failed = Array.isArray(res.failed) ? res.failed : [];
      const ready = delivered.filter(d => d.state === 'ready').length;
      const waiting = delivered.filter(d => d.state === 'waiting').length;
      let msg = [];
      if (ready) msg.push(`${ready} ready on Kobo`);
      if (waiting) msg.push(`${waiting} waiting for receiver`);
      if (failed.length) msg.push(`${failed.length} failed`);
      const tone = failed.length ? 'warn' : (waiting && !ready ? 'info' : 'ok');
      Alpine.store('app').toast(msg.join(' · ') || 'Sent to Kobo', tone, 6000);
    },

    async sendToKobo(item, opts = {}) {
      const key = `kobo:${this.dlKey(item)}`;
      if (this._dl[key]) return;
      if (!await this._koboReady()) return;
      if (!(item.direct_download && item._src === 'oceanofpdf')) {
        Alpine.store('app').toast('Only OceanofPDF results can be sent directly', 'warn');
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKobo(savedPath, item.title, opts);
        this._koboToast(res);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKoboDropdown(item);
      }
    },

    async createKoboFriendLink(item) {
      const key = `kobo-friend:${this.dlKey(item)}`;
      if (this._dl[key]) return;
      const status = await this._loadKoboStatus();
      if (!status.public_enabled) {
        Alpine.store('app').toast(status.remote_message || 'Remote Kobo delivery is not configured', 'warn', 7000);
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return;
      }
      if (!(item.direct_download && item._src === 'oceanofpdf')) {
        Alpine.store('app').toast('Create a friend link after the book is downloaded', 'warn');
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKoboFriend(savedPath, item.title, {});
        if (res.friend) {
          this.friendTransfers = [{ ...res.friend, book_title: item.title }, ...this.friendTransfers].slice(0, 5);
          Alpine.store('app').toast('Kobo friend link created', 'ok', 6000);
        }
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad', 7000);
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKoboDropdown(item);
      }
    },
    async copyFriendLink(friend) {
      try {
        await navigator.clipboard.writeText(friend.url || '');
        Alpine.store('app').toast('Kobo link copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy link', 'warn');
      }
    },
    async copyFriendInstructions(friend) {
      try {
        await navigator.clipboard.writeText(friend.instructions || friend.url || '');
        Alpine.store('app').toast('Kobo instructions copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy instructions', 'warn');
      }
    },
    async revokeFriendLink(friend) {
      try {
        const res = await API.koboFriendRevoke(friend.id);
        this.friendTransfers = this.friendTransfers.map(f => f.id === friend.id ? { ...f, ...res, state: 'revoked' } : f);
        Alpine.store('app').toast('Kobo link revoked', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      }
    },

    async _ensureDownloaded(item) {
      if (item._savedPath) return item._savedPath;
      const dl = await API.booksDownload({
        source: item._src,
        title: item.title,
        extension: item.extension,
        download_url: item.download_url,
      });
      item._savedPath = dl.path;
      return dl.path;
    },

    // ── PirateBay queue + auto-deliver ──────────────────────────────────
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

    isEbookLikeTitle(title) {
      const t = (title || '').toLowerCase();
      const videoHints = ['1080p','720p','480p','2160p','bluray','blu-ray','webrip','web-dl','webdl','hdrip','x264','x265','h264','h265','hevc','xvid','divx','dvdrip','.mkv','.mp4','.avi','remux','brrip'];
      if (videoHints.some(h => t.includes(h))) return false;
      const audioHints = ['flac','320kbps','mp3 album','discography'];
      if (audioHints.some(h => t.includes(h))) return false;
      return true;
    },

    // PirateBay → Kindle (queue + auto-send when complete)
    async togglePirateBayKindleDropdown(item) {
      const key = this.pbKindleKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      if (this.kindleAccounts().length <= 1) {
        await this.pirateBaySendToKindle(item, { kindle_email: this.kindleAccounts()[0]?.email || status.kindle_email || '' });
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },
    async pirateBaySendToKindle(item, opts = {}) {
      const key = this.pbKindleKey(item);
      if (this._dl[key]) return;
      if (!await this._kindleStatusReady()) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks', { kindle_send: true, ...opts });
        Alpine.store('app').toast(`Queued — will auto-send to Kindle when download completes`, 'ok', 5000);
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

    // PirateBay → Kobo (queue + auto-deliver to receiver when complete)
    async togglePirateBayKoboDropdown(item) {
      const key = this.pbKoboKey(item);
      if (this._dl[key]) return;
      const status = await this._koboReady();
      if (!status) return;
      if (this.koboDevices().length <= 1) {
        await this.pirateBaySendToKobo(item, { device_id: this.koboDevices()[0]?.id || '' });
        return;
      }
      this._koboDd = { ...this._koboDd, [key]: !this._koboDd[key] };
    },
    async pirateBaySendToKobo(item, opts = {}) {
      const key = this.pbKoboKey(item);
      if (this._dl[key]) return;
      if (!await this._koboReady()) return;
      const ids = opts.send_all ? this.onlineKoboDevices().map(d => d.id) : (opts.device_id ? [opts.device_id] : [this.koboDevices()[0]?.id]);
      if (!ids.filter(Boolean).length) {
        Alpine.store('app').toast('No online Kobo receivers. Open the receiver page on your Kobo and try again.', 'warn', 6000);
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks', { kobo_device_ids: ids.filter(Boolean) });
        Alpine.store('app').toast('Queued — will deliver to your Kobo when the download completes', 'ok', 5000);
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKoboDropdown(item);
      }
    },
    pbKoboKey(item) {
      return `kobo:${item.info_hash || item.magnet || item.title}`;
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
