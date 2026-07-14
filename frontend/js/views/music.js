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
    _requesting: {},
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
    _previewShouldAutoplay: false,
    // Web Audio visualizer state — draws a real-time frequency waveform of
    // the playing song on a canvas. One shared context/analyser since only
    // one preview plays at a time.
    _audioCtx: null,
    _analyser: null,
    _vizSource: null,
    _vizSourceEl: null,
    _vizRaf: 0,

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

    // Recommendations
    recLoading: false,
    recRefreshing: false,
    recHint: '',
    recProvider: null,
    recErrors: [],
    recSections: [],
    recFilter: 'all',
    recFilterDdOpen: false,
    recSeedQ: '',
    recSeedLoading: false,
    recSeedStatus: '',
    recSeedResults: [],
    recSeedResultsOpen: false,
    recActiveSeed: null,
    recPreviewLoadingId: '',
    recSourceOpenId: '',
    recSourceMode: 'download',
    recSourceLoading: false,
    recSourceStatus: '',
    recSourceResults: [],
    recSourceType: 'track',

    async init() {
      await this._loadProviders();
      await this._loadRecentlyAdded();
      await this._loadYtFolders();
      this._loadRecommendations(false);
      this._recPollTimer = setInterval(() => {
        if (this.section === 'recommendations') this._refreshRecommendationLiveState();
      }, 6000);
      window.addEventListener('music-preview-add-current', (event) => {
        this.recAddPreviewCurrent(event.detail || {});
      });
      window.addEventListener('music-preview-open-current', (event) => {
        this.recOpenPreviewCurrent(event.detail || {});
      });
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
      }
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'music') return;
      this.section = 'search';
      this.searchQ = detail.query || '';
      this.searchStatus = 'Preview results first, then choose a download source if you want to add it.';
      Alpine.store('app').focusHelperTarget('[x-data="musicView()"] [data-main-search]');
    },

    handleHomeOpen(detail) {
      if (detail.target !== 'music') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      const item = detail.item || detail.result?.raw || detail.result || {};
      this.section = 'search';
      this.searchQ = item.title || detail.query || '';
      if (item.provider) this.selectedProviderId = item.provider;
      if (item.title || item.url || item.webpage_url || item.id) {
        const key = this.requestKey(item);
        const rest = (this.searchResults || []).filter(row => this.requestKey(row) !== key);
        this.searchResults = [item, ...rest].slice(0, Math.max(1, this.searchResults.length || 1));
        this.searchStatus = `Selected music result ready: ${this.searchQ || 'track'}`;
      } else {
        this.searchStatus = 'Music search is ready.';
      }
      requestAnimationFrame(() => Alpine.store('app').focusHelperTarget('[x-data="musicView()"] [data-main-search]'));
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

    async _loadRecommendations(force = false) {
      if (!force && this.previewOpenKey && this.previewOpenKey.startsWith('rec-preview-')) return;
      if (!force && this.recActiveSeed) return;
      this.recLoading = !force && this.recSections.length === 0;
      this.recRefreshing = !!force;
      this.recHint = force ? 'Refreshing recommendations...' : this.recHint;
      try {
        const data = force ? await API.musicRecommendationsRefresh() : await API.musicRecommendations();
        this.recProvider = data.provider || null;
        this.recErrors = data.errors || [];
        this.recSections = data.sections || [];
        this.recHint = this.recSections.length ? '' : (this.recProvider?.message || 'No recommendations available yet');
      } catch (e) {
        this.recHint = e.message || 'Recommendations unavailable';
      } finally {
        this.recLoading = false;
        this.recRefreshing = false;
      }
    },

    _mergeRecommendationLiveState(sections) {
      const incoming = new Map();
      (sections || []).forEach(section => (section.items || []).forEach(item => {
        if (item?.id) incoming.set(item.id, item);
      }));
      this.recSections = (this.recSections || []).map(section => ({
        ...section,
        items: (section.items || []).map(item => {
          const fresh = incoming.get(item.id);
          return fresh ? {
            ...item,
            preview: fresh.preview || item.preview,
            queueStatus: fresh.queueStatus || item.queueStatus,
            libraryStatus: fresh.libraryStatus || item.libraryStatus,
            availableActions: fresh.availableActions || item.availableActions,
          } : item;
        }),
      }));
    },

    async _refreshRecommendationLiveState() {
      if (this.recRefreshing || this.recLoading) return;
      try {
        const data = this.recActiveSeed
          ? await API.musicRecommendationsFromSeed(this.recActiveSeed, false)
          : await API.musicRecommendations();
        this.recProvider = data.provider || this.recProvider;
        this.recErrors = data.errors || [];
        if (this.recSections.length) this._mergeRecommendationLiveState(data.sections || []);
        else this.recSections = data.sections || [];
      } catch { /* keep current recommendations stable */ }
    },

    async recRefresh() {
      if (this.recActiveSeed) {
        await this.recUseSeed(this.recActiveSeed, true);
      } else {
        await this._loadRecommendations(true);
      }
    },

    recSectionsByGroup(group) {
      if (this.recFilter === 'library' && group !== 'library') return [];
      if (this.recFilter === 'discover' && group !== 'discover') return [];
      return (this.recSections || []).filter(s => s.group === group && (s.items || []).length > 0);
    },

    recFilterLabel() {
      if (this.recFilter === 'library') return 'In Library';
      if (this.recFilter === 'discover') return 'Not Added';
      return 'Both';
    },

    recFilteredEmptyText() {
      if (this.recFilter === 'library') return 'No in-library recommendations right now.';
      if (this.recFilter === 'discover') return 'No not-added recommendations right now.';
      return 'No recommendations yet.';
    },

    recSeedTitle() {
      if (!this.recActiveSeed) return '';
      if (this.recActiveSeed.type === 'track' && this.recActiveSeed.track) {
        return `${this.recActiveSeed.track} - ${this.recActiveSeed.artist}`;
      }
      return this.recActiveSeed.artist || this.recActiveSeed.label || '';
    },

    recItemTitle(item) {
      return item?.track?.name || item?.album?.name || item?.artist?.name || 'Recommendation';
    },

    recItemSub(item) {
      const bits = [];
      if (item?.artist?.name) bits.push(item.artist.name);
      if (item?.album?.name && item.album.name !== item?.track?.name) bits.push(item.album.name);
      return bits.join(' · ') || item?.recommendationSource || '';
    },

    recStatusText(item) {
      const q = item?.queueStatus;
      if (q?.status) {
        const st = String(q.status).toUpperCase();
        if (st === 'DONE') return 'Imported, checking Navidrome';
        if (st === 'FAILED') return 'Failed';
        if (st === 'PROCESSING') return q.message || 'Adding to library';
        if (st === 'QUEUED') return 'Queued';
      }
      const map = {
        in_library: 'In library',
        partially_in_library: 'Partially in library',
        missing: 'Not in library',
        queued: 'Queued',
        downloading: 'Downloading',
        importing: 'Importing',
        scan_pending: 'Waiting for Navidrome',
        imported_waiting_for_navidrome: 'Waiting for Navidrome',
        failed: 'Failed',
        available: 'Available',
      };
      return map[item?.libraryStatus] || 'Unknown';
    },

    recStatusClass(item) {
      const st = item?.queueStatus?.status || item?.libraryStatus || '';
      if (String(st).toUpperCase() === 'FAILED' || st === 'failed') return 'bad';
      if (String(st).toUpperCase() === 'DONE' || st === 'in_library' || st === 'available') return 'ok';
      if (st === 'missing') return 'warn';
      return 'info';
    },

    recPreviewResult(item) {
      const p = item?.preview || {};
      return {
        id: `rec-preview-${item.id}-${p.videoId || p.providerResultId || ''}`,
        provider: 'youtube',
        title: p.title || `${item?.artist?.name || ''} - ${item?.track?.name || ''}`.trim(),
        uploader: p.channel || '',
        duration: p.duration || item?.track?.duration || 0,
        url: p.url || (p.videoId ? `https://www.youtube.com/watch?v=${p.videoId}` : ''),
        recommendationId: item?.id || '',
      };
    },

    recPreviewLabel(item) {
      if (this.recPreviewLoadingId === item?.id) return 'Finding preview';
      const playerState = this.recPreviewState(item);
      if (playerState === 'loading') return 'Loading preview';
      if (playerState === 'playing') return 'Preview playing';
      if (playerState === 'paused') return 'Preview paused';
      const st = item?.preview?.status || 'pending';
      if (st === 'searching' || st === 'pending') return 'Finding preview';
      if (st === 'available') return 'Preview available';
      if (st === 'failed') return 'Preview failed';
      return 'Preview unavailable';
    },

    recCanPreview(item) {
      return item?.preview?.status === 'available' && this.canPreview(this.recPreviewResult(item));
    },

    recIsPreviewOpen(item) {
      return this.isPreviewOpen(this.recPreviewResult(item));
    },

    recPreviewState(item) {
      return this.previewState(this.recPreviewResult(item));
    },

    recPreviewQueue() {
      const groups = this.recFilter === 'library'
        ? ['library']
        : (this.recFilter === 'discover' ? ['discover'] : ['library', 'discover']);
      return groups.flatMap(group => this.recSectionsByGroup(group)).flatMap(section => (section.items || [])
        .filter(item => this.recCanPreview(item))
        .map(item => {
          const r = this.recPreviewResult(item);
          return {
            ...r,
            key: this.previewKey(r),
            sub: this.recItemSub(item),
            recommendationId: item.id,
          };
        }));
    },

    recFindItemById(id) {
      for (const section of (this.recSections || [])) {
        const found = (section.items || []).find(item => item.id === id);
        if (found) return found;
      }
      return null;
    },

    recAddPreviewCurrent(detail) {
      if (detail?.item?.musicCinemaRequest) return;
      const id = detail?.recommendationId || detail?.item?.recommendationId || '';
      const item = this.recFindItemById(id);
      if (item) {
        this.section = 'recommendations';
        this.recOpenSourceChooser(item, 'track');
        Alpine.store('app').showTab('music');
      } else {
        const preview = detail?.item || {};
        const url = preview.url || preview.webpage_url || '';
        this.section = 'search';
        this.searchQ = preview.title || '';
        if (url) {
          this.searchResults = [{
            ...preview,
            id: preview.id || preview.key || url,
            provider: preview.provider || 'youtube',
            url,
            webpage_url: url,
            title: preview.title || 'Preview',
            uploader: preview.uploader || preview.sub || '',
            duration: preview.duration || 0,
          }];
          this.searchStatus = 'Preview ready to request';
        } else {
          this.searchStatus = 'Search for this preview to choose a download source';
        }
        Alpine.store('app').showTab('music');
        Alpine.store('app').toast('Choose Request to add this preview to Music', 'info');
      }
    },

    recOpenPreviewCurrent(detail) {
      if (detail?.item?.musicCinemaRequest) return;
      const id = detail?.recommendationId || detail?.item?.recommendationId || '';
      if (id && this.recFindItemById(id)) {
        this.section = 'recommendations';
        const item = this.recFindItemById(id);
        if (item?.libraryStatus === 'missing') this.recFilter = 'discover';
        else if (item?.libraryStatus === 'in_library' || item?.libraryStatus === 'available') this.recFilter = 'library';
      } else {
        this.section = 'search';
        const preview = detail?.item || {};
        if (preview.title && !this.searchQ) this.searchQ = preview.title;
      }
      Alpine.store('app').showTab('music');
    },

    async recTogglePreview(item) {
      if (item?.type !== 'track') return;
      const pendingResult = this.recPreviewResult(item);
      const pendingKey = this.previewKey(pendingResult);
      const queue = this.recPreviewQueue();
      if (!this.recCanPreview(item)) {
        if (this.recPreviewLoadingId === item.id) return;
        this.recPreviewLoadingId = item.id;
        Alpine.store('previewPlayer')?.pending({
          ...pendingResult,
          key: pendingKey,
          title: this.recItemTitle(item),
          sub: this.recItemSub(item),
        }, queue);
        try {
          const data = await API.musicRecommendationPreviewSearch(item.id);
          item.preview = data.preview || item.preview;
        } catch (e) {
          Alpine.store('previewPlayer')?.close();
          Alpine.store('app').toast(e.message || 'Preview search failed', 'bad');
        } finally {
          this.recPreviewLoadingId = '';
        }
      }
      if (this.recCanPreview(item)) {
        const result = this.recPreviewResult(item);
        const resultKey = this.previewKey(result);
        if (Alpine.store('previewPlayer')?.openKey === pendingKey && pendingKey !== resultKey) {
          Alpine.store('previewPlayer')?.close(false);
        }
        this.onPlayButton(result, queue);
        API.musicRecommendationFeedback(item.id, 'previewed').catch(() => {});
      } else if (item?.preview?.status === 'failed' || item?.preview?.status === 'unavailable') {
        Alpine.store('previewPlayer')?.close();
        Alpine.store('app').toast('Preview unavailable', 'warn');
      }
    },

    async recRetryPreview(item) {
      try {
        const data = await API.musicRecommendationPreviewSearch(item.id);
        item.preview = data.preview || item.preview;
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Preview search failed', 'bad');
      }
    },

    async recSearchSeeds() {
      const q = this.recSeedQ.trim();
      if (!q) return;
      this.recSourceOpenId = '';
      this.recSeedLoading = true;
      this.recSeedStatus = 'Searching your library...';
      this.recSeedResults = [];
      this.recSeedResultsOpen = true;
      try {
        const data = await API.musicRecommendationSeeds(q, 8);
        this.recSeedResults = data.seeds || [];
        this.recSeedStatus = this.recSeedResults.length ? 'Choose a song or artist' : 'No library matches found';
      } catch (e) {
        this.recSeedStatus = e.message || 'Seed search failed';
      } finally {
        this.recSeedLoading = false;
      }
    },

    async recUseSeed(seed, refresh = false) {
      if (!seed) return;
      this.recActiveSeed = seed;
      this.recSeedResultsOpen = false;
      this.recFilter = 'discover';
      this.recLoading = true;
      this.recRefreshing = !!refresh;
      this.recHint = `Finding songs like ${seed.label || seed.track || seed.artist}...`;
      this.recSourceOpenId = '';
      try {
        const data = await API.musicRecommendationsFromSeed(seed, refresh);
        this.recProvider = data.provider || null;
        this.recErrors = data.errors || [];
        this.recSections = data.sections || [];
        this.recHint = this.recSections.length ? '' : 'No similar missing songs found';
      } catch (e) {
        this.recHint = e.message || 'Could not load similar songs';
      } finally {
        this.recLoading = false;
        this.recRefreshing = false;
      }
    },

    recClearSeed() {
      this.recActiveSeed = null;
      this.recSeedResults = [];
      this.recSeedResultsOpen = false;
      this.recSeedStatus = '';
      this.recFilter = 'all';
      this._loadRecommendations(true);
    },

    recShowSeedResults() {
      if (this.recSeedResults.length || this.recSeedStatus) {
        this.recSeedResultsOpen = true;
      }
    },

    recOpenLibraryItem(item) {
      Alpine.store('app').toast('Open Navidrome to play this library item', 'info');
      API.musicRecommendationFeedback(item.id, 'played').catch(() => {});
    },

    async recFeedback(item, action) {
      try {
        await API.musicRecommendationFeedback(item.id, action);
        if (action === 'hidden') {
          this.recSections = this.recSections.map(s => ({ ...s, items: (s.items || []).filter(i => i.id !== item.id) }));
        }
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Feedback failed', 'bad');
      }
    },

    recSearchQuery(item, type = 'track') {
      const artist = item?.artist?.name || '';
      const album = item?.album?.name || '';
      const track = item?.track?.name || '';
      return type === 'album' && album ? `${artist} ${album}`.trim() : `${artist} ${track}`.trim();
    },

    async recOpenSourceChooser(item, type = 'track') {
      this.recSourceOpenId = item.id;
      this.recSourceMode = 'download';
      this.recSourceType = type;
      this.recSourceResults = [];
      this.recSourceStatus = 'Searching download providers...';
      this.recSourceLoading = true;
      const q = this.recSearchQuery(item, type);
      const providers = (this.providers || []).filter(p => p.enabled && p.supportsDownload && p.supportsSearch);
      try {
        const settled = await Promise.allSettled(providers.map(p => API.musicSearch(q, 4, p.id)));
        this.recSourceResults = settled.flatMap((r, idx) => {
          if (r.status !== 'fulfilled') return [];
          const provider = providers[idx]?.id || 'youtube';
          return (r.value.results || []).map(x => ({ ...x, provider }));
        }).slice(0, 4);
        this.recSourceStatus = this.recSourceResults.length
          ? `Top ${this.recSourceResults.length} source${this.recSourceResults.length !== 1 ? 's' : ''}`
          : 'No download source found';
      } catch (e) {
        this.recSourceStatus = e.message || 'Provider search failed';
      } finally {
        this.recSourceLoading = false;
      }
    },

    recommendationRequestMeta(item, requestType) {
      return {
        id: item.id,
        source: item.recommendationSource || '',
        reason: item.reason || '',
        section: item.originatingSection || '',
        requestType,
        artist: item.artist?.name || '',
        album: item.album?.name || '',
        track: item.track?.name || '',
        previewVideoId: item.preview?.videoId || '',
      };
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

    async requestFromSearch(result, recommendation = null, requestType = 'track') {
      const key = this.requestKey(result);
      if (this._requesting[key]) return;
      this._requesting = { ...this._requesting, [key]: true };
      try {
        const extra = result.provider === 'soulseek_slskd'
          ? { sourceRef: result.sourceRef, filename: result.filename || result.title || '' }
          : {};
        if (recommendation) {
          extra.recommendation = this.recommendationRequestMeta(recommendation, requestType);
        }
        await API.musicRequest(result.url || result.webpage_url || '', result.title, false, result.provider || this.selectedProviderId, extra);
        if (recommendation) {
          recommendation.queueStatus = { status: 'QUEUED', message: 'Queued' };
          this.recSourceOpenId = '';
          API.musicRecommendationFeedback(recommendation.id, 'added_to_library').catch(() => {});
        }
        Alpine.store('app').toast('Track queued!', 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        if (e.status === 409 && e.data?.detail) {
          Alpine.store('app').toast('Duplicate: ' + (e.data.detail.reason || e.data.detail.message), 'warn');
        } else {
          Alpine.store('app').toast(e.message, 'bad');
        }
      }
      finally {
        const next = { ...this._requesting };
        delete next[key];
        this._requesting = next;
      }
    },

    requestKey(result) {
      return result?.id || result?.url || result?.webpage_url || result?.sourceRef || result?.title || '';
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
      return !!k && Alpine.store('previewPlayer')?.openKey === k;
    },
    // Drives the button's visual state: idle | loading | playing | paused.
    previewState(r) {
      if (!this.isPreviewOpen(r)) return 'idle';
      const player = Alpine.store('previewPlayer');
      if (player?.loading) return 'loading';
      return player?.playing ? 'playing' : 'paused';
    },
    previewStatusText(r) {
      const state = this.previewState(r);
      if (state === 'loading') return 'Resolving preview stream';
      if (state === 'playing') return 'Preview playing';
      if (state === 'paused') return 'Preview paused';
      return this.canPreview(r) ? 'Preview available' : '';
    },
    previewClock() {
      const player = Alpine.store('previewPlayer');
      const elapsed = fmtDuration(Math.max(0, Math.floor(player?.time || 0)));
      const duration = player?.duration ? fmtDuration(Math.floor(player.duration)) : '--:--';
      return `${elapsed} / ${duration}`;
    },

    previewQueueFor(r) {
      if (String(this.previewKey(r)).startsWith('rec-preview-')) return this.recPreviewQueue();
      return (this.searchResults || [])
        .filter(x => this.canPreview(x))
        .map(x => ({
          ...x,
          key: this.previewKey(x),
          sub: this.searchResultMeta(x),
        }));
    },

    togglePreview(r, queue = null) {
      const k = this.previewKey(r);
      if (!k) return;
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === k) { player.close(); return; }
      player?.play({
        ...r,
        key: k,
        sub: r.sub || this.searchResultMeta(r),
      }, queue || this.previewQueueFor(r));
    },
    _closePreview() {
      this._stopViz();
      Alpine.store('previewPlayer')?.close();
      this._previewAudioEl = null;
      this.previewOpenKey = '';
      this.previewAudioUrl = '';
      this.previewLoading = false;
      this.previewPlaying = false;
      this.previewTime = 0;
      this._previewShouldAutoplay = false;
    },
    onPreviewReady(e) {
      this.previewLoading = false;
      if (e && e.target) this._previewAudioEl = e.target;
      if (!this.previewDuration && e && e.target && isFinite(e.target.duration) && e.target.duration > 8) {
        this.previewDuration = e.target.duration;
      }
      if (this._previewShouldAutoplay && e?.target?.paused) {
        e.target.play().catch(() => {});
      }
      this._renderIdle();
    },
    onPreviewPlaying(e) {
      this.previewLoading = false;
      this.previewPlaying = true;
      this._previewShouldAutoplay = false;
      this._previewAudioEl = e.target;
      this._startViz(e.target);
    },
    onPreviewPause() {
      this.previewPlaying = false;
      this._stopViz();
      this._renderIdle();
    },
    onPreviewTimeUpdate(e) {
      const a = e.target;
      this.previewTime = a.currentTime || 0;
    },
    // Single play button per row: opens + autoplays the first time, then
    // toggles play/pause. The click is a real user gesture, so we
    // create/resume the AudioContext here — that keeps the visualizer +
    // routed audio from being blocked by the autoplay policy.
    onPlayButton(r, queue = null) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx && !this._audioCtx) this._audioCtx = new Ctx();
        if (this._audioCtx && this._audioCtx.state === 'suspended') this._audioCtx.resume();
      } catch { /* viz optional */ }
      if (!this.isPreviewOpen(r)) { this.togglePreview(r, queue); return; }
      this.togglePlayPause();
    },
    togglePlayPause() {
      Alpine.store('previewPlayer')?.toggle();
    },
    seekFromCanvas(e) {
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      Alpine.store('previewPlayer')?.seek(frac);
    },
    onPreviewError() {
      Alpine.store('previewPlayer')?.onError();
    },

    // ── Web Audio visualizer ──
    _startViz(audioEl) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx || !audioEl) return;
        if (!this._audioCtx) this._audioCtx = new Ctx();
        if (this._audioCtx.state === 'suspended') this._audioCtx.resume();
        if (!this._analyser) {
          this._analyser = this._audioCtx.createAnalyser();
          this._analyser.fftSize = 128;
          this._analyser.smoothingTimeConstant = 0.78;
          this._analyser.connect(this._audioCtx.destination);
        }
        if (this._vizSourceEl !== audioEl) {
          if (this._vizSource) { try { this._vizSource.disconnect(); } catch { /* noop */ } }
          this._vizSource = this._audioCtx.createMediaElementSource(audioEl);
          this._vizSource.connect(this._analyser);
          this._vizSourceEl = audioEl;
        }
        this._drawViz(audioEl);
      } catch { /* audio still plays without the visualizer */ }
    },
    _drawViz(audioEl) {
      const canvas = audioEl.closest('.musicSearchResult, .musicRecCard')?.querySelector('.musicPreviewPanel canvas');
      if (!canvas || !this._analyser) return;
      const ctx = canvas.getContext('2d');
      const analyser = this._analyser;
      const bins = analyser.frequencyBinCount;
      const data = new Uint8Array(bins);
      const dpr = window.devicePixelRatio || 1;
      const accent = (getComputedStyle(document.documentElement).getPropertyValue('--blue') || '#007aff').trim();
      const N = 26;
      const step = Math.max(1, Math.floor((bins * 0.72) / N));
      const rounded = typeof ctx.roundRect === 'function';

      const render = () => {
        if (this._vizSourceEl !== audioEl || audioEl.paused || audioEl.ended) {
          this._vizRaf = 0;
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr; canvas.height = h * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        analyser.getByteFrequencyData(data);
        const frac = this.previewDuration ? Math.min(1, this.previewTime / this.previewDuration) : 0;
        const gap = 2.5;
        const barW = Math.max(1.5, (w - gap * (N - 1)) / N);
        const cy = h / 2;
        const r = Math.min(barW / 2, 2.5);
        for (let i = 0; i < N; i++) {
          const mag = data[i * step] / 255;
          const barH = Math.max(3, Math.pow(mag, 0.85) * h * 0.94);
          const x = i * (barW + gap);
          const y = cy - barH / 2;
          ctx.globalAlpha = ((i + 0.5) / N <= frac) ? 1 : 0.30;
          ctx.fillStyle = accent;
          if (rounded) { ctx.beginPath(); ctx.roundRect(x, y, barW, barH, r); ctx.fill(); }
          else { ctx.fillRect(x, y, barW, barH); }
        }
        ctx.globalAlpha = 1;
        this._vizRaf = requestAnimationFrame(render);
      };
      cancelAnimationFrame(this._vizRaf);
      this._vizRaf = requestAnimationFrame(render);
    },
    _stopViz() {
      if (this._vizRaf) { cancelAnimationFrame(this._vizRaf); this._vizRaf = 0; }
    },
    // Draw a calm, dim idle waveform so the canvas never looks empty when
    // paused / before autoplay kicks in. Delayed so the canvas is laid out.
    _renderIdle() {
      setTimeout(() => {
        if (this.previewPlaying || this.previewLoading) return;
        const a = this._previewAudioEl;
        const root = a && a.closest && a.closest('.musicSearchResult, .musicRecCard');
        const canvas = root && root.querySelector('.musicPreviewPanel canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        canvas.width = w * dpr; canvas.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const accent = (getComputedStyle(document.documentElement).getPropertyValue('--blue') || '#007aff').trim();
        const pattern = [0.30, 0.5, 0.4, 0.6, 0.45, 0.55, 0.35, 0.5, 0.42];
        const N = 26, gap = 2.5;
        const barW = Math.max(1.5, (w - gap * (N - 1)) / N);
        const cy = h / 2, r = Math.min(barW / 2, 2.5);
        ctx.globalAlpha = 0.30; ctx.fillStyle = accent;
        for (let i = 0; i < N; i++) {
          const bh = Math.max(3, pattern[i % pattern.length] * h * 0.5);
          const x = i * (barW + gap), y = cy - bh / 2;
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, barW, bh, r); ctx.fill(); }
          else ctx.fillRect(x, y, barW, bh);
        }
        ctx.globalAlpha = 1;
      }, 60);
    },

    fmtDuration,
  };
}
