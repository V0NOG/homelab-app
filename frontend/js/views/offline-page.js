function offlineView() {
  return {
    tab: localStorage.getItem('hl_offline_tab') || 'movies',
    loading: false,
    status: '',
    videoItems: [],
    bookItems: [],
    recentBooks: [],
    mangaItems: [],
    browseRoot: 'movies',
    browsePath: '',
    browseFilter: '',
    browseItems: [],
    browseLoading: false,
    browseStatus: '',
    saving: {},
    player: { open: false, item: null, url: '', kind: '', type: '', status: '' },
    bookReader: booksView(),

    async init() {
      await this.loadAll();
      if (!this._bound) {
        this._bound = true;
        window.addEventListener('pimedia:offline-downloads-changed', () => this.loadSaved());
        window.addEventListener('pimedia:offline-mode-change', () => this.refreshForTab());
        window.addEventListener('pimedia:offline-tab', (event) => this.setTab(event.detail?.tab || 'movies'));
      }
    },

    setTab(tab) {
      if (!['movies', 'books', 'manga', 'downloads'].includes(tab)) return;
      this.tab = tab;
      localStorage.setItem('hl_offline_tab', tab);
      this.refreshForTab();
    },

    async refreshForTab() {
      if (this.tab === 'movies') {
        await this.loadSaved();
        await this.loadBrowse();
      } else if (this.tab === 'books') {
        await Promise.all([this.loadBooks(), this.loadRecentBooks()]);
      } else if (this.tab === 'manga') {
        await this.loadManga();
      }
    },

    async loadAll() {
      await window.PiMediaOffline?.init?.();
      await Promise.all([
        this.loadSaved(),
        this.loadBooks(),
        this.loadManga(),
        Alpine.store('app')?.offlineMode ? Promise.resolve() : this.loadRecentBooks(),
      ]);
      if (this.tab === 'movies') await this.loadBrowse();
    },

    async loadSaved() {
      try {
        await window.PiMediaOffline?.init?.();
        const rows = await window.PiMediaOffline?.listFiles?.().catch(() => []) || [];
        this.videoItems = rows.filter(item => this.isVideo(item));
        Alpine.store('app')?._refreshOfflineCounts?.();
      } catch {
        this.videoItems = [];
      }
    },

    async loadBooks() {
      try {
        await window.PiMediaOffline?.init?.();
        this.bookItems = await window.PiMediaOffline.listBooks();
      } catch {
        this.bookItems = [];
      }
    },

    async loadRecentBooks() {
      if (Alpine.store('app')?.offlineMode) {
        this.recentBooks = [];
        return;
      }
      try {
        const data = await API.booksRecentlyAdded();
        this.recentBooks = (data.items || []).slice(0, 10);
      } catch {
        this.recentBooks = [];
      }
    },

    async loadManga() {
      try {
        await window.PiMediaOffline?.init?.();
        this.mangaItems = await window.PiMediaOffline.listMangaChapters();
      } catch {
        this.mangaItems = [];
      }
    },

    async refresh() {
      this.loading = true;
      try { await this.refreshForTab(); }
      finally { this.loading = false; }
    },

    fmtSize(bytes) {
      const n = Number(bytes || 0);
      if (!n) return '';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let value = n;
      let unit = 0;
      while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
      return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
    },

    fmtWhen(ts) {
      if (!ts) return '';
      const diff = Math.max(0, Date.now() / 1000 - Number(ts));
      if (diff < 3600) return `${Math.max(1, Math.round(diff / 60))}m ago`;
      if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
      if (diff < 604800) return `${Math.round(diff / 86400)}d ago`;
      return new Date(Number(ts) * 1000).toLocaleDateString();
    },

    ext(item) {
      const raw = String(item?.ext || item?.filename || item?.name || item?.rel || '').toLowerCase();
      return raw.includes('.') ? raw.split('.').pop() : raw.replace(/^\./, '');
    },

    isVideo(item) {
      if (!item || item.is_dir) return false;
      const type = String(item.type || '').toLowerCase();
      return type.startsWith('video/') || ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts'].includes(this.ext(item));
    },

    playable(item) {
      const type = String(item?.type || '').toLowerCase();
      const ext = this.ext(item);
      return ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'].includes(type) || ['mp4', 'm4v', 'webm', 'mov'].includes(ext);
    },

    mediaMeta(item) {
      return [
        String(item?.root || '').toUpperCase(),
        this.ext(item).toUpperCase(),
        item?.size ? this.fmtSize(item.size) : '',
        item?.saved_at ? `Saved ${this.fmtWhen(item.saved_at)}` : '',
      ].filter(Boolean).join(' · ') || 'Saved offline';
    },

    async loadBrowse(path = this.browsePath) {
      if (Alpine.store('app')?.offlineMode) {
        this.browseItems = [];
        this.browseStatus = 'Connect to PiMedia to add more movies or episodes.';
        return;
      }
      this.browseLoading = true;
      this.browsePath = path || '';
      try {
        const data = await API.filesList(this.browsePath, this.browseRoot);
        const rows = data.items || [];
        this.browseItems = rows.filter(item => item.is_dir || this.isVideo({ ...item, root: this.browseRoot }));
        this.browseStatus = this.browseItems.length
          ? `${this.browseItems.length} folder/video item${this.browseItems.length === 1 ? '' : 's'}`
          : 'No folders or video files found here.';
      } catch (e) {
        this.browseItems = [];
        this.browseStatus = e.message || 'Could not load media files.';
      } finally {
        this.browseLoading = false;
      }
    },

    switchBrowseRoot(root) {
      this.browseRoot = root === 'tv' ? 'tv' : 'movies';
      this.browseFilter = '';
      this.loadBrowse('');
    },

    browseTitle() {
      return this.browseRoot === 'tv' ? 'TV Shows' : 'Movies';
    },

    browseCrumbs() {
      const parts = String(this.browsePath || '').split('/').filter(Boolean);
      return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
    },

    browseParent() {
      const parts = String(this.browsePath || '').split('/').filter(Boolean);
      parts.pop();
      return parts.join('/');
    },

    filteredBrowseItems() {
      const q = this.browseFilter.trim().toLowerCase();
      const rows = this.browseItems || [];
      if (!q) return rows;
      return rows.filter(item => [item.name, item.rel].filter(Boolean).join(' ').toLowerCase().includes(q));
    },

    browseKey(item) {
      if (!item || item.is_dir) return '';
      return window.PiMediaOffline?.fileKey?.(this.browseRoot, item.rel) || `file:${this.browseRoot}:${item.rel}`;
    },

    isBrowseSaved(item) {
      const key = this.browseKey(item);
      return !!key && this.videoItems.some(row => row.id === key);
    },

    isSaving(item) {
      const key = this.browseKey(item);
      return !!key && !!this.saving[key];
    },

    async saveVideo(item) {
      if (!item || item.is_dir || !this.isVideo(item) || !window.PiMediaOffline?.saveFile) return;
      const key = this.browseKey(item);
      if (!key || this.saving[key]) return;
      const label = item.name || 'Video';
      const jobId = `torrent-offline:${this.browseRoot}:${item.rel || label}`;
      this.saving = { ...this.saving, [key]: true };
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'video', title: label, subtitle: 'Saving movie/TV offline', status: 'active', total: item.size || 1 });
      try {
        const data = await API.filesDownloadLink(item.rel, this.browseRoot);
        const url = new URL(data.open_url || data.direct_url || data.url, location.origin).href;
        await window.PiMediaOffline.saveFile({ ...item, root: this.browseRoot }, url, progress => {
          const total = Number(progress.total || item.size || 1);
          const done = Number(progress.saved || progress.bytes || 0);
          Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'video', title: label, subtitle: total ? `${this.fmtSize(done)} / ${this.fmtSize(total)}` : 'Saving movie/TV offline', status: 'active', done, total, progress: Math.round((done / Math.max(1, total)) * 100) });
        }, {
          validateSize: true,
          expectedSize: Number(item.size || 0),
          minExpectedRatio: 0.75,
          minBytes: 128 * 1024,
          blockedContentTypes: ['text/html', 'application/json', 'text/plain'],
          invalidMessage: 'PiMedia received metadata or an error page instead of the video file.',
        });
        await this.loadSaved();
        Alpine.store('offlineDownloads')?.complete(jobId, { title: label, subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${label}`, 'ok', 6000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save offline', { title: label });
        Alpine.store('app').toast(e.message || 'Could not save offline', 'bad', 7000);
      } finally {
        const next = { ...this.saving };
        delete next[key];
        this.saving = next;
      }
    },

    async openVideo(item) {
      if (!item || !window.PiMediaOffline?.fileObjectUrl) return;
      try {
        this.closeVideo();
        const result = await window.PiMediaOffline.fileObjectUrl(item);
        const type = result.type || result.item?.type || '';
        const playable = this.playable({ ...result.item, type });
        this.player = {
          open: true,
          item: result.item,
          url: result.url,
          kind: playable ? 'video' : 'download',
          type,
          status: playable ? 'Loaded from offline storage' : 'Saved offline. This format may need an external player on this device.',
        };
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline video', 'bad', 7000);
      }
    },

    closeVideo() {
      if (this.player.url) {
        try { URL.revokeObjectURL(this.player.url); } catch {}
      }
      this.player = { open: false, item: null, url: '', kind: '', type: '', status: '' };
    },

    videoFailed() {
      if (!this.player.open) return;
      this.player = { ...this.player, kind: 'download', status: 'This device cannot play this codec in-app. The file is still saved locally.' };
    },

    openVideoOutside() {
      if (!this.player.url) return;
      const a = document.createElement('a');
      a.href = this.player.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.download = this.player.item?.filename || this.player.item?.title || 'offline-video';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },

    async removeVideo(item) {
      try {
        await window.PiMediaOffline.removeFile(item.id);
        if (this.player.item?.id === item.id) this.closeVideo();
        await this.loadSaved();
        Alpine.store('app').toast('Removed offline movie/TV file', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline file', 'bad');
      }
    },

    bookMeta(item) {
      return [
        (item.ext || '').toUpperCase(),
        item.size ? this.fmtSize(item.size) : '',
        item.saved_at ? `Saved ${this.fmtWhen(item.saved_at)}` : '',
      ].filter(Boolean).join(' · ') || 'Saved offline';
    },

    bookSaved(item) {
      const rel = item?.rel || item?.path || '';
      const key = window.PiMediaOffline?.bookKey?.(rel);
      return this.bookItems.some(book => book.rel === rel || book.id === key);
    },

    async saveBook(item) {
      if (!item?.rel || this.saving[item.rel]) return;
      const jobId = `book:${item.rel}`;
      this.saving = { ...this.saving, [item.rel]: true };
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title: item.name || item.filename || 'Book', subtitle: 'Saving book offline', status: 'active' });
      try {
        await window.PiMediaOffline.saveBook(item, progress => {
          Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title: item.name || item.filename || 'Book', subtitle: 'Saving book offline', status: 'active', done: progress.saved || 0, total: progress.total || 1, progress: Math.round(((progress.saved || 0) / Math.max(1, progress.total || 1)) * 100) });
        });
        await this.loadBooks();
        Alpine.store('offlineDownloads')?.complete(jobId, { title: item.name || item.filename || 'Book', subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${item.name || item.filename || 'Book'}`, 'ok', 5000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save book offline', { title: item.name || item.filename || 'Book' });
        Alpine.store('app').toast(e.message || 'Could not save book offline', 'bad', 7000);
      } finally {
        const next = { ...this.saving };
        delete next[item.rel];
        this.saving = next;
      }
    },

    async openBook(item) {
      if (!this.bookReader) this.bookReader = booksView();
      this.bookReader.$refs = this.$refs;
      await this.bookReader.openOfflineBook(item);
    },

    closeBook() {
      this.bookReader?.closeBookReader?.();
    },

    async removeBook(item) {
      try {
        await window.PiMediaOffline.removeBook(item.id || item.rel || item.path);
        await this.loadBooks();
        Alpine.store('app').toast('Removed offline book', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline book', 'bad');
      }
    },

    mangaGroups() {
      const map = new Map();
      for (const item of this.mangaItems || []) {
        const series = item.series || {};
        const key = [series.source || item.source || 'offline', series.source_id || item.chapter?.series_source_id || series.title || item.id].join(':');
        if (!map.has(key)) map.set(key, { key, series, records: [] });
        map.get(key).records.push(item);
      }
      return Array.from(map.values()).map(group => ({
        ...group,
        records: group.records.sort((a, b) => Number(a.chapter?.chapter || 0) - Number(b.chapter?.chapter || 0)),
      })).sort((a, b) => String(a.series?.title || '').localeCompare(String(b.series?.title || '')));
    },

    mangaMeta(group) {
      const chapters = group.records.map(row => row.chapter?.chapter).filter(Boolean);
      const range = chapters.length ? `Ch. ${chapters[0]}${chapters.length > 1 ? `-${chapters[chapters.length - 1]}` : ''}` : '';
      return [`${group.records.length} chapter${group.records.length === 1 ? '' : 's'}`, range].filter(Boolean).join(' · ');
    },

    cover(series) {
      return series?.cover_url || series?.coverUrl || '';
    },

    openManga(record) {
      if (!record?.id) return;
      Alpine.store('app').showTab('manga');
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('pimedia:offline-open-manga', { detail: { id: record.id } }));
      }, 80);
    },

    async removeManga(record) {
      const chapter = record?.chapter || {};
      try {
        await window.PiMediaOffline.removeMangaChapter(chapter.source || record.source, chapter.source_id || record.chapter_id);
        await this.loadManga();
        Alpine.store('app').toast('Removed offline chapter', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline chapter', 'bad');
      }
    },

    downloadRows() {
      return Alpine.store('offlineDownloads')?.items || [];
    },

    clearDownloadHistory() {
      Alpine.store('offlineDownloads')?.clearDone();
    },
  };
}
