function queueView() {
  return {
    filterType: 'all',
    filterStatus: 'all',
    filterText: '',
    nowPlayingJf: [],
    nowPlayingNavi: [],
    musicPreviewOpen: {},
    // Per-section collapse state (music queue groups). Persisted to
    // localStorage so the user's choice survives page reloads.
    mqCollapsed: {
      processing: false,
      queued: false,
      failed: false,
      history: true,
    },

    async init() {
      try {
        const saved = localStorage.getItem('hl_mq_collapsed');
        if (saved) this.mqCollapsed = { ...this.mqCollapsed, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      await Alpine.store('queue').poll();
      await this._loadNowPlaying();
    },

    toggleMqSection(name) {
      this.mqCollapsed = { ...this.mqCollapsed, [name]: !this.mqCollapsed[name] };
      try { localStorage.setItem('hl_mq_collapsed', JSON.stringify(this.mqCollapsed)); } catch {}
    },

    async _loadNowPlaying() {
      try {
        const [jf, navi] = await Promise.allSettled([
          API.jellyfinNowPlaying(),
          API.naviNowPlaying(),
        ]);
        this.nowPlayingJf = jf.status === 'fulfilled' ? (jf.value.sessions || []) : [];
        this.nowPlayingNavi = navi.status === 'fulfilled' ? (navi.value.items || []) : [];
      } catch { /* ignore */ }
    },

    get torrentItems() {
      return Alpine.store('queue').torrentItems;
    },
    get musicItems() {
      return Alpine.store('queue').musicItems;
    },
    get ytItems() {
      return Alpine.store('queue').ytItems;
    },

    get filteredTorrent() {
      return this._filter(this.torrentItems, 'torrent');
    },
    get filteredMusic() {
      return this._filter(this.musicItems, 'music');
    },

    // Group music items by lifecycle state for the redesigned queue card.
    // Buckets are: processing → queued → failed → history.
    get groupedMusic() {
      const buckets = { processing: [], queued: [], failed: [], history: [] };
      for (const item of this.filteredMusic) {
        const s = (item.status || '').toUpperCase();
        if (s === 'PROCESSING') buckets.processing.push(item);
        else if (s === 'QUEUED') buckets.queued.push(item);
        else if (s === 'FAILED' || s === 'RETRY_LATER') buckets.failed.push(item);
        else buckets.history.push(item);
      }
      return buckets;
    },

    get musicSummary() {
      const all = this.musicItems;
      const has = (...statuses) => all.filter(i => statuses.includes((i.status || '').toUpperCase()));
      return {
        active: has('PROCESSING').length,
        queued: has('QUEUED').length,
        done:   has('DONE', 'IMPORTED').length,
        failed: has('FAILED', 'RETRY_LATER').length,
        total:  all.length,
      };
    },

    musicCancelable(status) {
      const s = (status || '').toUpperCase();
      return s === 'QUEUED' || s === 'FAILED' || s === 'RETRY_LATER' || s === 'DONE' || s === 'IMPORTED';
    },
    musicRetryable(status) {
      const s = (status || '').toUpperCase();
      return s === 'FAILED' || s === 'RETRY_LATER';
    },
    musicDismissLabel(status) {
      const s = (status || '').toUpperCase();
      return s === 'QUEUED' ? 'Cancel' : 'Remove';
    },

    fmtMusicWhen(ts) {
      if (!ts) return '';
      const now = Date.now() / 1000;
      const diff = Math.max(0, now - ts);
      if (diff < 60)        return `${Math.round(diff)}s ago`;
      if (diff < 3600)      return `${Math.round(diff / 60)}m ago`;
      if (diff < 86400)     return `${Math.round(diff / 3600)}h ago`;
      return `${Math.round(diff / 86400)}d ago`;
    },

    musicSubLine(item) {
      const parts = [];
      if (item.sourceFilename) parts.push(item.sourceFilename.slice(0, 64));
      else if (item.url) parts.push(item.url.replace(/^https?:\/\//, '').slice(0, 48));
      if (item.nav_user) parts.push(item.nav_user);
      const when = this.fmtMusicWhen(item.updated_at);
      if (when) parts.push(when);
      return parts.join(' · ');
    },
    musicTransferLabel(item) {
      const status = item.downloadStatus || '';
      if (!status) return '';
      const pct = item.downloadPercent;
      if (pct !== undefined && pct !== null && pct !== '') return `${status} ${Math.round(Number(pct))}%`;
      if (item.downloadBytes && item.downloadSize) return `${status} ${fmtBytes(item.downloadBytes)} / ${fmtBytes(item.downloadSize)}`;
      return status;
    },
    musicProviderLabel(item) {
      return item.providerDisplayName || item.provider || 'Music';
    },
    musicPreviewSrc(item) {
      const id = item.request_id || item.id;
      return id ? API.musicPreviewUrl(id) : '';
    },
    musicPreviewKey(item) {
      return item.request_id || item.id || '';
    },
    isMusicPreviewOpen(item) {
      const key = this.musicPreviewKey(item);
      return !!(key && this.musicPreviewOpen[key]);
    },
    toggleMusicPreview(item) {
      const key = this.musicPreviewKey(item);
      if (!key || !item.previewAvailable) return;
      this.musicPreviewOpen = { ...this.musicPreviewOpen, [key]: !this.musicPreviewOpen[key] };
    },
    musicPreviewButtonLabel(item) {
      return this.isMusicPreviewOpen(item) ? 'Hide preview' : 'Preview';
    },
    musicPreviewUnavailable(item) {
      const s = (item.status || '').toUpperCase();
      if (item.previewAvailable) return '';
      if (s === 'FAILED' || s === 'RETRY_LATER') return 'Preview unavailable';
      return 'Preview available after download';
    },
    get filteredYt() {
      return this._filter(this.ytItems, 'video');
    },

    get hasNowPlaying() {
      return this.nowPlayingJf.length > 0 || this.nowPlayingNavi.length > 0;
    },

    _filter(items, type) {
      if (this.filterType !== 'all' && this.filterType !== type) return [];
      let result = items;
      if (this.filterStatus !== 'all') {
        if (this.filterStatus === 'active') {
          result = result.filter(i => ['queued','downloading','processing'].includes(i.status));
        } else if (this.filterStatus === 'done') {
          result = result.filter(i => ['ready','done','completed','seeding'].includes(i.status));
        } else if (this.filterStatus === 'failed') {
          result = result.filter(i => i.status === 'failed');
        }
      }
      if (this.filterText.trim()) {
        const q = this.filterText.trim().toLowerCase();
        result = result.filter(i =>
          (i.name || i.title || i.url || '').toLowerCase().includes(q)
        );
      }
      return result;
    },

    async cancelTorrent(id) {
      try {
        await API.torrentCancel(id);
        Alpine.store('app').toast('Cancelled', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async retryTorrent(id) {
      try {
        await API.torrentRetry(id);
        Alpine.store('app').toast('Retrying…', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async removeTorrent(id) {
      try {
        await API.torrentDelete(id);
        Alpine.store('app').toast('Removed', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async cancelMusic(requestId) {
      try {
        await API.musicCancel(requestId);
        Alpine.store('app').toast('Cancelled', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async retryMusic(requestId) {
      try {
        await API.musicRetry(requestId);
        Alpine.store('app').toast('Retrying…', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async openReview(item) {
      window.dispatchEvent(new CustomEvent('open-review', { detail: item }));
    },

    pillClass: statusPillClass,
    fmtBytes,
    fmtDate,
  };
}
