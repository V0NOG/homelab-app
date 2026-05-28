function musicView() {
  return {
    section: 'search',

    providers: [],
    selectedProviderId: 'youtube',
    providersLoading: false,
    providerDdOpen: false,

    // Search
    searchQ: '',
    searchLimit: 10,
    limitDdOpen: false,
    searchResults: [],
    searchLoading: false,
    searchStatus: '',
    previewOpenKey: '',
    previewAudioUrl: '',
    previewLoading: false,
    // Custom player state. We drive duration from the search result's real
    // duration (r.duration) because YouTube's DASH audio reports an
    // unreliable (often ~2x) length to the <audio> element.
    previewPlaying: false,
    previewTime: 0,
    previewDuration: 0,
    _previewAudioEl: null,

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

    // Video → Jellyfin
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
      await this._loadProviders();
      await this._loadRecentlyAdded();
      await this._loadYtFolders();
    },

    async _loadProviders() {
      this.providersLoading = true;
      try {
        const data = await API.musicProviders();
        this.providers = data.providers || [];
        const youtube = this.providers.find(p => p.id === 'youtube');
        const firstEnabled = this.providers.find(p => p.enabled && p.supportsDownload);
        this.selectedProviderId = (youtube && youtube.enabled) ? youtube.id : (firstEnabled?.id || 'youtube');
      } catch {
        this.providers = [{
          id: 'youtube',
          displayName: 'YouTube',
          enabled: true,
          requiresConfig: false,
          supportsSearch: true,
          supportsDownload: true,
          supportsPreview: false,
          supportsAlbum: false,
          supportsPlaylist: true,
          notes: 'Current provider',
        }];
        this.selectedProviderId = 'youtube';
      } finally {
        this.providersLoading = false;
      }
    },

    providerOptionDisabled(p) {
      return !p.enabled || !p.supportsDownload;
    },

    providerOptionLabel(p) {
      if (!p.enabled) return `${p.displayName} - ${this.providerStateText(p)}`;
      if (!p.supportsDownload) return `${p.displayName} - Planned`;
      return p.displayName;
    },

    get selectedProvider() {
      return this.providers.find(p => p.id === this.selectedProviderId) || this.providers.find(p => p.id === 'youtube') || null;
    },

    selectProvider(p) {
      if (this.providerOptionDisabled(p)) return;
      this.selectedProviderId = p.id;
      this.providerDdOpen = false;
    },

    providerStateText(p) {
      if (p.id === 'youtube' && p.enabled) return 'Available';
      if (p.id === 'lucida_candidate') return 'Disabled / requires review';
      if (!p.enabled) return 'Not configured';
      if (!p.supportsDownload) return 'Planned';
      return 'Available';
    },

    providerStateClass(p) {
      if (p.enabled && p.supportsDownload) return 'ok';
      if (p.id === 'lucida_candidate') return 'warn';
      return '';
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
      this.searchStatus = 'Searching music…';
      this.searchResults = [];
      try {
        const data = await API.musicSearch(q, this.searchLimit, this.selectedProviderId);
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
        const extra = result.provider === 'soulseek_slskd'
          ? { sourceRef: result.sourceRef, filename: result.filename || result.title || '' }
          : {};
        await API.musicRequest(result.url || result.webpage_url || '', result.title, false, this.selectedProviderId, extra);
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
        await API.musicRequest(url, this.reqTitle.trim(), false, this.selectedProviderId);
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
        await API.musicRequest(url, this.reqTitle.trim(), true, this.selectedProviderId);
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

    // ── Video → Jellyfin ──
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

    searchResultMeta(r) {
      if (r.provider !== 'soulseek_slskd') {
        return (r.channel || r.uploader || '') + (r.duration ? ' · ' + fmtDuration(r.duration) : '');
      }
      const parts = [];
      if (r.username) parts.push(r.username);
      if (r.size) parts.push(fmtBytes(r.size));
      if (r.bitrate) parts.push(`${r.bitrate} kbps`);
      if (r.duration) parts.push(fmtDuration(r.duration));
      if (r.freeSlot) parts.push('free slot');
      else if (r.queueLength !== undefined && r.queueLength !== null && r.queueLength !== '') parts.push(`queue ${r.queueLength}`);
      return parts.join(' · ');
    },

    searchResultTitle(r) {
      return r.provider === 'soulseek_slskd' ? (r.filename || r.title) : r.title;
    },

    // ── Preview ──
    // Resolves a direct audio stream via the backend (yt-dlp) and plays it
    // in a native <audio> element — gives a real scrubber + play/pause,
    // no video iframe / white box.
    _ytVideoId(url) {
      if (!url) return '';
      const m = String(url).match(/(?:v=|youtu\.be\/|\/embed\/)([a-zA-Z0-9_-]{11})/);
      return m ? m[1] : '';
    },
    canPreview(r) {
      // Soulseek has no public stream URL — we'd need to download a chunk first.
      if (!r || r.provider === 'soulseek_slskd') return false;
      return !!this._ytVideoId(r.url || r.webpage_url);
    },
    previewKey(r) {
      return r?.id || r?.url || r?.title || '';
    },
    isPreviewOpen(r) {
      const k = this.previewKey(r);
      return !!k && this.previewOpenKey === k;
    },
    togglePreview(r) {
      const k = this.previewKey(r);
      if (!k) return;
      // Toggle off if already open.
      if (this.previewOpenKey === k) {
        this._closePreview();
        return;
      }
      this.previewOpenKey = k;
      this.previewLoading = true;
      this.previewPlaying = false;
      this.previewTime = 0;
      this.previewDuration = Number(r.duration) || 0;
      this._previewAudioEl = null;
      this.previewAudioUrl = API.musicPreviewStreamUrl(r.url || r.webpage_url || '');
    },
    _closePreview() {
      const a = this._previewAudioEl;
      if (a) { try { a.pause(); } catch { /* noop */ } }
      this._previewAudioEl = null;
      this.previewOpenKey = '';
      this.previewAudioUrl = '';
      this.previewLoading = false;
      this.previewPlaying = false;
      this.previewTime = 0;
    },
    onPreviewReady(e) {
      this.previewLoading = false;
      if (e && e.target) this._previewAudioEl = e.target;
      // Fall back to the element's duration only if the search result
      // didn't carry one (rare). Otherwise trust r.duration.
      if (!this.previewDuration && e && e.target && isFinite(e.target.duration)) {
        this.previewDuration = e.target.duration;
      }
    },
    onPreviewPlaying(e) {
      this.previewLoading = false;
      this.previewPlaying = true;
      this._previewAudioEl = e.target;
    },
    onPreviewPause() {
      this.previewPlaying = false;
    },
    onPreviewTimeUpdate(e) {
      const a = e.target;
      this.previewTime = a.currentTime || 0;
      // Stop at the real song length to avoid trailing silence from the
      // inaccurate stream duration.
      if (this.previewDuration && a.currentTime >= this.previewDuration - 0.25) {
        try { a.pause(); a.currentTime = 0; } catch { /* noop */ }
        this.previewPlaying = false;
        this.previewTime = 0;
      }
    },
    togglePlayPause() {
      const a = this._previewAudioEl;
      if (!a) return;
      if (a.paused) { a.play().catch(() => {}); } else { a.pause(); }
    },
    seekPreview(e) {
      const a = this._previewAudioEl;
      const t = Number(e.target.value) || 0;
      this.previewTime = t;
      if (a) { try { a.currentTime = t; } catch { /* noop */ } }
    },
    fmtPreviewTime(s) {
      s = Math.max(0, Math.floor(Number(s) || 0));
      const m = Math.floor(s / 60);
      return `${m}:${String(s % 60).padStart(2, '0')}`;
    },
    onPreviewError() {
      if (!this.previewLoading && !this.previewAudioUrl) return;
      this._closePreview();
      Alpine.store('app').toast('Preview failed to load', 'bad');
    },

    fmtDuration,
  };
}
