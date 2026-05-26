function musicView() {
  return {
    section: 'search',

    // Search
    searchQ: '',
    searchLimit: 10,
    limitDdOpen: false,
    searchResults: [],
    searchLoading: false,
    searchStatus: '',

    // Request (URL)
    reqUrl: '',
    reqTitle: '',
    reqLoading: false,
    reqHint: '',
    reqDupInfo: null,

    // CSV playlist
    csvPlaylistName: 'My Playlist',
    csvFile: null,
    csvFileName: '',
    csvLoading: false,
    csvHint: '',
    csvSkipped: [],

    // YouTube → Jellyfin
    ytUrl: '',
    ytTitle: '',
    ytSubfolder: '',
    ytRescan: true,
    ytFolders: [],
    ytShowFolders: false,
    ytLoading: false,
    ytHint: '',

    // Recently added (music)
    recentlyAdded: [],

    async init() {
      await this._loadRecentlyAdded();
      await this._loadYtFolders();
    },

    async _loadRecentlyAdded() {
      try {
        const data = await API.naviRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 10);
      } catch { this.recentlyAdded = []; }
    },

    async _loadYtFolders() {
      try {
        const data = await API.ytFolders();
        this.ytFolders = data.folders || [];
      } catch { this.ytFolders = []; }
    },

    // ── Search ──
    async doSearch() {
      const q = this.searchQ.trim();
      if (!q) return;
      this.searchLoading = true;
      this.searchStatus = 'Searching YouTube…';
      this.searchResults = [];
      try {
        const data = await API.musicSearch(q, this.searchLimit);
        this.searchResults = data.results || [];
        this.searchStatus = this.searchResults.length
          ? `${this.searchResults.length} result${this.searchResults.length !== 1 ? 's' : ''}`
          : 'No results';
      } catch (e) {
        this.searchStatus = 'Error: ' + e.message;
      } finally {
        this.searchLoading = false;
      }
    },

    async requestFromSearch(result) {
      try {
        await API.musicRequest(result.url || result.webpage_url, result.title);
        Alpine.store('app').toast('Track queued!', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        if (e.status === 409 && e.data?.detail) {
          Alpine.store('app').toast('Duplicate: ' + (e.data.detail.reason || e.data.detail.message), 'warn');
        } else {
          Alpine.store('app').toast(e.message, 'bad');
        }
      }
    },

    // ── URL request ──
    async checkUrl() {
      const url = this.reqUrl.trim();
      if (!url.startsWith('http')) return;
      this.reqDupInfo = null;
      try {
        const info = await API.musicResolve(url);
        this.reqTitle = this.reqTitle || info.title || '';
        this.reqHint = info.title ? `Resolved: ${info.title}` : '';
      } catch { this.reqHint = ''; }
    },

    async submitRequest() {
      const url = this.reqUrl.trim();
      if (!url.startsWith('http')) { Alpine.store('app').toast('Enter a valid URL', 'warn'); return; }
      this.reqLoading = true;
      this.reqHint = 'Submitting…';
      try {
        await API.musicRequest(url, this.reqTitle.trim());
        this.reqUrl = '';
        this.reqTitle = '';
        this.reqHint = 'Queued!';
        Alpine.store('app').toast('Track queued!', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        if (e.status === 409 && e.data?.detail) {
          const d = e.data.detail;
          this.reqDupInfo = d;
          this.reqHint = d.duplicate_status === 'exact_duplicate'
            ? `Already exists: ${d.reason || ''}`
            : `Possible duplicate: ${d.reason || ''}`;
        } else {
          this.reqHint = 'Error: ' + e.message;
          Alpine.store('app').toast(e.message, 'bad');
        }
      } finally {
        this.reqLoading = false;
      }
    },

    async forceRequest() {
      const url = this.reqUrl.trim();
      if (!url.startsWith('http')) return;
      this.reqLoading = true;
      try {
        await API.musicRequest(url, this.reqTitle.trim(), true);
        this.reqUrl = '';
        this.reqTitle = '';
        this.reqDupInfo = null;
        this.reqHint = 'Queued (forced)!';
        Alpine.store('app').toast('Track queued!', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        this.reqHint = 'Error: ' + e.message;
      } finally {
        this.reqLoading = false;
      }
    },

    // ── CSV ──
    onCsvFile(e) {
      const f = e.target.files[0];
      if (f) { this.csvFile = f; this.csvFileName = f.name; }
    },

    onCsvDrop(e) {
      e.preventDefault();
      const f = e.dataTransfer.files[0];
      if (f) { this.csvFile = f; this.csvFileName = f.name; }
    },

    async uploadCsv() {
      if (!this.csvFile) { Alpine.store('app').toast('Select a CSV file first', 'warn'); return; }
      this.csvLoading = true;
      this.csvHint = 'Uploading…';
      this.csvSkipped = [];
      const fd = new FormData();
      fd.append('file', this.csvFile);
      fd.append('playlist_name', this.csvPlaylistName);
      try {
        const data = await API.musicCsvUpload(fd);
        this.csvHint = `Queued ${data.queued || 0} tracks${data.skipped?.length ? `, ${data.skipped.length} skipped` : ''}`;
        this.csvSkipped = data.skipped || [];
        Alpine.store('app').toast(`Queued ${data.queued || 0} tracks`, 'ok');
        Alpine.store('queue').poll();
        this.csvFile = null;
        this.csvFileName = '';
      } catch (e) {
        this.csvHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.csvLoading = false;
      }
    },

    // ── YouTube → Jellyfin ──
    async ytDownload() {
      const url = this.ytUrl.trim();
      if (!url.startsWith('http')) { Alpine.store('app').toast('Enter a valid URL', 'warn'); return; }
      this.ytLoading = true;
      this.ytHint = 'Queuing download…';
      try {
        await API.ytDownload(url, this.ytTitle.trim(), this.ytSubfolder.trim(), this.ytRescan);
        this.ytHint = 'Download queued!';
        Alpine.store('app').toast('Download queued', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        this.ytHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.ytLoading = false;
      }
    },

    selectYtFolder(name) {
      this.ytSubfolder = name;
      this.ytShowFolders = false;
    },

    fmtDuration,
  };
}
