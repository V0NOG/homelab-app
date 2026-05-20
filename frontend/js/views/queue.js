function queueView() {
  return {
    filterType: 'all',
    filterStatus: 'all',
    filterText: '',
    nowPlayingJf: [],
    nowPlayingNavi: [],

    async init() {
      await Alpine.store('queue').poll();
      await this._loadNowPlaying();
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
          result = result.filter(i => i.status === 'done' || i.status === 'seeding');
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
      Alpine.store('app').showTab('torrents');
      // Let the torrent view handle it
      await Alpine.nextTick();
      document.dispatchEvent(new CustomEvent('open-review', { detail: item }));
    },

    pillClass: statusPillClass,
    fmtBytes,
    fmtDate,
  };
}
