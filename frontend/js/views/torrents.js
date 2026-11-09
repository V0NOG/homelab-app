function reviewModal() {
  return {
    reviewOpen: false,
    reviewItem: null,
    reviewFiles: [],
    reviewLoading: false,
    approveLoading: false,
    deleteLoading: false,
    destType: 'movies',
    titleInput: '',
    yearInput: '',
    seasonInput: '1',
    audiobookAuthorInput: '',
    tvAutoSplit: true,
    detectedSeasons: [],
    customSubfolder: '',
    tmdbMatches: [],
    selectedTmdb: null,

    normalizeDestType(value) {
      const key = String(value || '').toLowerCase().trim();
      return {
        movie: 'movies',
        movies: 'movies',
        tv: 'tv',
        show: 'tv',
        series: 'tv',
        anime: 'tv',
        music: 'music',
        audiobook: 'audiobooks',
        audiobooks: 'audiobooks',
        other: 'other',
      }[key] || 'movies';
    },

    async openReview(queueItem) {
      this.reviewOpen = true;
      this.reviewLoading = true;
      this.reviewItem = queueItem;
      this.reviewFiles = [];
      this.approveLoading = false;
      this.deleteLoading = false;
      this.tmdbMatches = [];
      this.selectedTmdb = null;
      this.destType = 'movies';
      this.titleInput = '';
      this.yearInput = '';
      this.seasonInput = '1';
      this.audiobookAuthorInput = '';
      this.detectedSeasons = [];
      this.tvAutoSplit = true;
      this.customSubfolder = '';
      try {
        const data = await API.torrentPrepare(queueItem.id);
        this.reviewFiles = this._defaultReviewFiles(data.files || []);
        this.tmdbMatches = data.tmdb_matches || data.candidates || [];
        this.detectedSeasons = data.seasons || [];
        const sug = data.suggested || {};
        this.destType = this.normalizeDestType(data.suggested_dest || sug.kind || data.category || 'movies');
        this.titleInput = data.suggested_title || sug.title || sug.show || queueItem.title || queueItem.name || '';
        this.yearInput = data.suggested_year || sug.year ? String(data.suggested_year || sug.year) : '';
        this.audiobookAuthorInput = data.suggested_author || sug.author || '';
        if (this.destType === 'tv') this.seasonInput = String(sug.season || (this.detectedSeasons[0] ?? 1));
        // Auto-split only makes sense when more than one season is present.
        this.tvAutoSplit = this.detectedSeasons.length > 1;
        if (this.tmdbMatches.length) this.selectTmdb(this.tmdbMatches[0]);
      } catch (e) {
        Alpine.store('app').toast('Could not load review: ' + e.message, 'bad');
        this.reviewOpen = false;
      } finally {
        this.reviewLoading = false;
      }
    },

    get reviewDest() {
      if (this.destType === 'other') return `/mnt/media/${this.customSubfolder || '…'}`;
      const base = {
        movies: '/mnt/media/Movies',
        tv: '/mnt/media/TV',
        music: '/mnt/media/Music',
        audiobooks: '/mnt/media/Audiobooks',
      }[this.destType] || '/mnt/media/Other';
      const title = this.titleInput || '…';
      const year = this.yearInput ? ` (${this.yearInput})` : '';
      if (this.destType === 'tv') {
        const s = String(this.seasonInput || 1).padStart(2, '0');
        return `${base}/${title}${year}/Season ${s}/`;
      }
      if (this.destType === 'audiobooks') {
        const author = this.audiobookAuthorInput.trim();
        return author ? `${base}/${author}/${title}${year}/` : `${base}/${title}${year}/`;
      }
      return `${base}/${title}${year}/`;
    },

    _defaultReviewFiles(files) {
      const videoExts = new Set(['.mkv', '.mp4', '.avi', '.mov', '.m4v', '.wmv']);
      const rows = files.map(f => ({ ...f, ext: (f.ext || (f.name || f.rel || '').match(/\.[^.]+$/)?.[0] || '').toLowerCase() }));
      const videoSizes = rows.filter(f => videoExts.has(f.ext)).map(f => Number(f.size || 0));
      const largestVideo = Math.max(0, ...videoSizes);
      return rows.map(f => {
        const isVideo = videoExts.has(f.ext);
        const isSmallSample = isVideo && this.looksLikeSampleFile(f) && largestVideo > 0 && Number(f.size || 0) < Math.max(250 * 1024 * 1024, largestVideo * 0.35);
        return {
          ...f,
          keep: f.default_action === 'keep' && !isSmallSample,
        };
      });
    },

    videoExts() {
      return new Set(['.mkv', '.mp4', '.avi', '.mov', '.m4v', '.wmv', '.ts', '.m2ts']);
    },

    subExts() {
      return new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt']);
    },

    episodeFromText(value) {
      const text = String(value || '').replace(/\\/g, '/');
      let match = text.match(/\bS(\d{1,2})E(\d{1,3})\b/i) || text.match(/\b(\d{1,2})x(\d{1,3})\b/i);
      if (match) return { season: parseInt(match[1], 10), episode: parseInt(match[2], 10) };
      const season = parseInt(text.match(/(?:\bSeason[ ._-]*|\bS)(\d{1,2})\b/i)?.[1] || '1', 10) || 1;
      match = text.match(/\b(?:Episode|Ep|E)[ ._-]*0*(\d{1,3})\b/i);
      if (match) return { season, episode: parseInt(match[1], 10) };
      const stem = String(text.split('/').pop() || '').replace(/\.[^.]+$/, '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
      match = stem.match(/(?:^|\s)-\s*0*(\d{1,3})(?:v\d+)?(?:\s|$)/i)
        || stem.match(/(?:^|[ ._-])0*(\d{1,3})(?:v\d+)?\s*$/i);
      const episode = parseInt(match?.[1] || '0', 10);
      return episode > 0 && episode < 400 ? { season, episode } : null;
    },

    looksLikeSampleFile(file) {
      const text = [file?.rel, file?.name].filter(Boolean).join('/').toLowerCase();
      if (this.episodeFromText(text)) return false;
      return /(^|[._\-\s/])sample([._\-\s/]|$)/i.test(text);
    },

    safeFileTitle(value) {
      return String(value || 'Untitled')
        .normalize('NFKC')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim()
        .slice(0, 160) || 'Untitled';
    },

    keptVideoFiles() {
      const videoExts = this.videoExts();
      return this.reviewFiles.filter(f => f.keep && videoExts.has(String(f.ext || '').toLowerCase()));
    },

    previewEpisodeForFile(file) {
      const own = this.episodeFromText(file?.rel || file?.name || '');
      if (own) return own;
      const kept = this.keptVideoFiles();
      if (kept.length !== 1 || kept[0]?.rel !== file?.rel) return null;
      return this.episodeFromText(this.reviewItem?.title || this.reviewItem?.name || '');
    },

    previewSeasonForFile(file) {
      const episode = this.previewEpisodeForFile(file);
      if (episode?.season) return episode.season;
      const own = this.episodeFromText(file?.rel || file?.name || '');
      if (own?.season) return own.season;
      return parseInt(this.seasonInput || 1, 10) || 1;
    },

    previewFileName(file) {
      const ext = String(file?.ext || (file?.name || file?.rel || '').match(/\.[^.]+$/)?.[0] || '').toLowerCase();
      if (!file?.keep) return 'Will be removed';
      if (this.destType === 'tv' && (this.videoExts().has(ext) || this.subExts().has(ext))) {
        const episode = this.previewEpisodeForFile(file);
        if (episode?.episode) {
          const season = episode.season || this.previewSeasonForFile(file);
          const show = this.safeFileTitle(this.titleInput || 'Show');
          return `${show} S${String(season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}${ext}`;
        }
      }
      if (this.destType === 'movies' && this.keptVideoFiles().length === 1 && this.videoExts().has(ext)) {
        const title = this.safeFileTitle(`${this.titleInput || 'Movie'}${this.yearInput ? ` (${this.yearInput})` : ''}`);
        return `${title}${ext}`;
      }
      return file?.name || String(file?.rel || '').split('/').pop() || 'file';
    },

    previewDestForFile(file) {
      if (!file?.keep) return '';
      if (this.destType === 'tv') {
        const season = this.previewSeasonForFile(file);
        return `${this.reviewDest.replace(/Season \d+\/?$/, '')}Season ${String(season).padStart(2, '0')}/`;
      }
      return this.reviewDest;
    },

    previewFileLine(file) {
      if (!file?.keep) return 'Remove from staging';
      return `${this.previewDestForFile(file)}${this.previewFileName(file)}`;
    },

    tmdbKey(m) {
      return `${m?.kind || m?.type || 'match'}-${m?.tmdb_id || m?.id || m?.label || ''}`;
    },

    tmdbTitle(m) {
      return m?.title || m?.show || m?.name || m?.label || '';
    },

    tmdbYear(m) {
      return String(m?.year || m?.release_date || m?.first_air_date || '').slice(0, 4);
    },

    selectTmdb(m) {
      this.selectedTmdb = m || null;
      if (!m) return;
      const title = this.tmdbTitle(m);
      const year = this.tmdbYear(m);
      if (title) this.titleInput = title;
      if (year) this.yearInput = year;
      if (m.author) this.audiobookAuthorInput = String(m.author).trim();
      const kind = this.normalizeDestType(m.kind || m.type || this.destType);
      if (['movies', 'tv', 'audiobooks'].includes(kind)) this.destType = kind;
    },

    async approveMove() {
      if (!this.reviewItem || this.approveLoading) return;
      const keepFiles = this.reviewFiles.filter(f => f.keep).map(f => f.rel);
      const body = {
        id: this.reviewItem.id,
        dest_type: this.destType,
        title: this.titleInput.trim(),
        year: this.yearInput ? parseInt(this.yearInput) : null,
        season: this.destType === 'tv' ? parseInt(this.seasonInput) : null,
        tv_auto_split: this.tvAutoSplit,
        audiobook_author: this.destType === 'audiobooks' ? this.audiobookAuthorInput.trim() : null,
        custom_subfolder: this.destType === 'other' ? this.customSubfolder : null,
        keep_files: keepFiles,
        tmdb_id: this.selectedTmdb?.tmdb_id || this.selectedTmdb?.id || null,
        tmdb_type: this.selectedTmdb?.kind || this.selectedTmdb?.type || null,
      };
      this.approveLoading = true;
      try {
        const result = await API.torrentProcess(body);
        this.reviewOpen = false;
        if (result?.item?.id) {
          const store = Alpine.store('queue');
          store.torrentItems = [
            result.item,
            ...store.torrentItems.filter(i => i.id !== result.item.id),
          ];
        }
        Alpine.store('app').toast('Moved successfully!', 'ok');
        await Alpine.store('queue').poll();
        Alpine.store('app')._loadActivityAlerts?.(true);
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) {
        Alpine.store('app').toast('Move failed: ' + e.message, 'bad');
      } finally {
        this.approveLoading = false;
      }
    },

    async deleteReviewItem() {
      if (!this.reviewItem || this.deleteLoading || this.approveLoading) return;
      const label = this.reviewItem.title || this.reviewItem.name || 'this download';
      if (!await Alpine.store('app').confirm({ title: `Delete ${label}?`, message: 'The staged download and its files are removed. Nothing in your library changes.', confirmLabel: 'Delete download and files', tone: 'danger' })) return;
      this.deleteLoading = true;
      try {
        await API.torrentDelete(this.reviewItem.id);
        this.reviewOpen = false;
        Alpine.store('app').toast('Removed download and staged files', 'ok');
        await Alpine.store('queue').poll();
        Alpine.store('app')._loadActivityAlerts?.(true);
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) {
        Alpine.store('app').toast('Remove failed: ' + e.message, 'bad');
      } finally {
        this.deleteLoading = false;
      }
    },

    setDestType(t) { this.destType = this.normalizeDestType(t); },
    fmtSize: fmtBytes,
  };
}

function torrentsView() {
  return {
    section: 'search',
    cinemaSection: 'discover',
    // Search state
    query: '',
    source: 'all',
    sourceDdOpen: false,
    category: 'all',
    page: 1,
    results: [],
    loading: false,
    status: '',
    sources: [],
    selectedTorrent: null,
    detailReturnSection: 'search',
    torrentDetailSeason: '01',
    torrentDetailSeasonCount: 0,
    torrentDetailDownloadScope: 'season',
    torrentDetailEpisode: '01',
    torrentDetailSeasonEpisodes: {},
    torrentDetailSeasonReleasedEpisodes: {},
    torrentDetailLibraryEpisodes: {},
    torrentDetailEpisodeMetadata: {},
    torrentMobileEpisodeLimit: 6,
    torrentDetailPart: 0,
    torrentDetectedReleaseOptions: [],
    torrentSeasonPlan: [],
    torrentSeasonPlanLoading: false,
    torrentSeasonPlanQueuing: false,
    torrentSeasonPlanStatus: '',
    torrentMediaDetailsStatus: '',
    torrentDuplicateStatus: '',
    torrentDuplicateLoading: false,
    torrentEpisodeOverridePending: null,
    torrentDuplicateEpisodeOverride: false,
    showLowQualityTorrents: false,
    hiddenLowQualityCount: 0,
    cinemaReviewSelectedId: '',
    mobileTorrentSection: 'discover',
    mobileTorrentFilter: 'all',
    mobileTorrentScope: 'released',
    mobileTorrentDetailReturn: 'discover',
    mobileTorrentReviewOpen: false,
    mobileTorrentQueueOpen: false,
    mobileTorrentSourcesOpen: false,
    mobileTorrentManualMode: false,
    mobileTorrentAppSwitcherOpen: false,
    desktopTorrentSection: 'home',
    _torrentDesktopPrevSection: '',
    desktopTorrentFilter: 'all',
    desktopTorrentHistoryFilter: 'all',
    torrentHistoryArt: {},
    _torrentHistoryArtAsked: {},
    desktopTorrentSearchSelected: null,
    torrentQuickDownloadActive: false,
    torrentLastQueued: null,
    torrentQuickDownloadTitle: '',
    desktopTorrentDetailReturn: 'discover',
    // Browse page behind every "See all" on Find new (TMDB catalogue).
    browseKind: 'movie',
    browseSort: 'popular',
    browseGenre: 0,
    browseGenres: [],
    browseItems: [],
    browsePage: 0,
    browseTotalPages: 0,
    browseLoading: false,
    browseError: '',
    _browseSeq: 0,
    desktopTorrentAppSwitcherOpen: false,
    desktopTorrentManualMode: false,
    directTorrentMode: false,

    // Recently added
    recentlyAdded: [],
    torrentRecommendations: [],
    torrentRecommendationsLoading: false,
    torrentRecommendationsStatus: '',
    recentlyAddedLoading: false,
    torrentSeedQuery: '',
    torrentSeedResults: [],
    torrentSeedSelected: null,
    torrentSeedLoading: false,
    torrentSeedOpen: false,
    torrentSeedSearchOwner: '',
    torrentSeedResultsQuery: '',
    torrentSeedStatus: '',
    _torrentSeedTimer: null,
    _torrentSeedRequestSeq: 0,
    lists: [],
    listsLoading: false,
    listsStatus: '',
    newListName: '',
    listAddTarget: {},
    downloadRules: {
      confirm_downloads: false,
      warn_large_gb: 20,
      auto_profile: true,
    },
    confirmDeleteListId: '',
    draggedListItem: null,
    _dl: {},
    _queueKickstartTimers: {},
    offlineItems: [],
    offlineLoading: false,
    offlineStatus: '',
    offlinePlayer: { open: false, item: null, url: '', kind: '', type: '', status: '' },
    offlineBrowseRoot: 'movies',
    offlineBrowsePath: '',
    offlineBrowseFilter: '',
    offlineBrowseItems: [],
    offlineBrowseLoading: false,
    offlineBrowseStatus: '',
    offlineSaving: {},
    alternativesLoading: false,
	    carouselEdges: {},
	    _carouselDrag: null,
	    _carouselSuppressUntil: 0,
	    _carouselRemoveWindowDrag: null,
	    cinemaQueueSelectedId: '',
	    cinemaReviewPrep: {},
    cinemaReviewLoadingId: '',
    cinemaReviewError: '',
    cinemaReviewApproving: false,
    cinemaReviewDeleting: false,
    torrentTransferRemovingId: '',
    manualTorrentQuery: '',
    manualTorrentLoading: false,
    manualTorrentStatus: '',
    manualTorrentOpen: false,
    manualTorrentSelectionKey: '',
    manualTorrentSource: 'all',
    manualTorrentResults: [],
    manualTorrentPage: 1,
    manualTorrentHasMore: false,
    _recentArtworkRefreshTimer: null,
    _cinemaQueuePollTimer: null,
    _cinemaQueuePollBusy: false,

    async lazyInit() {
      try {
        this.downloadRules = { ...this.downloadRules, ...JSON.parse(localStorage.getItem('hl_torrent_download_rules') || '{}') };
      } catch {}
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
	        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
	        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
	        window.addEventListener('pimedia:torrent-review-open', (event) => this.openTorrentCinemaReviewFromHome(event.detail || {}));
	        window.addEventListener('pimedia:torrent-cinema-queue-focus', (event) => this.focusTorrentCinemaQueue(event.detail || {}));
	        window.addEventListener('pimedia:app-back', (event) => this.handleTorrentCinemaBack(event));
	        window.addEventListener('app-tab-change', () => this.syncCinemaQueuePolling());
	        window.addEventListener('online', () => {
	          this.syncCinemaQueuePolling();
	          this.pollCinemaQueue();
	        });
	        document.addEventListener('visibilitychange', () => {
	          this.syncCinemaQueuePolling();
	          if (!document.hidden) {
	            this.pollCinemaQueue();
	            if (this.cinemaSection === 'offline') this.loadOfflineItems();
	          }
	        });
	        this.consumePendingHomeOpen();
	      }
      if (!this._mediaSectionBound) {
        this._mediaSectionBound = true;
        window.addEventListener('pimedia:media-section', (event) => {
          const detail = event.detail || {};
          if (detail.tab === 'torrents') this.setSection(detail.section || 'search');
        });
      }
      if (!this._offlineModeBound) {
        this._offlineModeBound = true;
        window.addEventListener('pimedia:offline-mode-change', (event) => {
          this.loadOfflineItems();
        });
        window.addEventListener('pimedia:offline-downloads-changed', () => this.loadOfflineItems());
      }
      const offlineItems = this.loadOfflineItems();
      if (Alpine.store('app')?.offlineMode) {
        await offlineItems;
        return;
      }
      Alpine.store('queue').loadTorrentExtras?.();
      Alpine.store('queue').poll?.();
      this.syncCinemaQueuePolling();
      // Recommendations are the largest Discover request. Start them with the
      // lightweight setup work instead of making them wait for Jellyfin/source
      // requests to finish first.
      const recommendations = this._loadRecommendations(false);
      await Promise.allSettled([
        offlineItems,
        this._loadSources(),
        this._loadRecentlyAdded(),
        recommendations,
      ]);
      window.setTimeout(() => this.torrentCinemaUpdateAllCarousels(), 180);
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'torrents') return;
      this.setSection('search');
      this.query = detail.query || '';
      this.category = 'all';
      this.source = 'all';
      this.status = 'Choose a source/category if needed, then press Search Torrents.';
      Alpine.store('app').focusHelperTarget('#torrentSearchCard [data-main-search]');
    },

    async handleHomeOpen(detail) {
      if (detail.target !== 'torrents') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
      const item = detail.item || detail.result?.raw || detail.result || {};
      const title = item.title || detail.query || '';
      this.setSection('search');
      this.query = title;
      this.category = this.normalizeSearchCategory(item.category);
      this.source = this.normalizeSearchSource(item.source);
      if (item.title || item.magnet || item.info_hash) {
        const key = this.dlKey(item);
        const incoming = Array.isArray(detail.results) ? detail.results.filter(Boolean) : [];
        const rest = [...incoming, ...(this.results || [])].filter(row => this.dlKey(row) && this.dlKey(row) !== key);
        const seen = new Set([key]);
        this.results = [item, ...rest.filter(row => {
          const rowKey = this.dlKey(row);
          if (!rowKey || seen.has(rowKey)) return false;
          seen.add(rowKey);
          return true;
        })].slice(0, 20);
        this.status = `Selected result ready: ${title || 'torrent'}`;
        this.openTorrentDetail(item, 'search');
        if (!this.hasValidMagnet(item) || String(item.source || '').toLowerCase() === 'tmdb') {
          await this.resolveSelectedTorrentCandidates(item, { replaceSelected: true });
        }
      } else {
        this.status = 'Search is ready. Press Search Torrents to load results.';
        requestAnimationFrame(() => document.getElementById('torrentSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      }
    },

    consumePendingHomeOpen() {
      const pending = window.PiMediaPendingHomeOpen;
      if (pending?.target === 'torrents') window.setTimeout(() => this.handleHomeOpen(pending), 0);
    },

    setSection(name) {
      if (!['search', 'recommendations', 'lists', 'offline', 'detail'].includes(name)) return;
      this.section = name;
      if (name === 'lists') this._loadLists();
    },

    setCinemaSection(name) {
      if (!['discover', 'review', 'queue', 'offline', 'lists'].includes(name)) return;
      this.cinemaSection = name;
      if (name === 'discover') {
        this.setSection('search');
        if (!this.torrentRecommendations.length && !this.torrentRecommendationsLoading) this._loadRecommendations(false);
      } else if (name === 'review' || name === 'queue') {
        this.setSection('search');
        Alpine.store('queue').poll?.();
        Alpine.store('queue').loadTorrentExtras?.();
        if (name === 'review') window.setTimeout(() => this.ensureTorrentCinemaReviewItem(), 150);
      } else if (name === 'offline') {
        this.setSection('offline');
        this.loadOfflineItems();
        if (!this.offlineBrowseItems.length && !this.offlineBrowseLoading) this.loadOfflineBrowse('');
      } else if (name === 'lists') {
        this.setSection('lists');
      }
      this.syncCinemaQueuePolling();
    },

    torrentMobileSetSection(name) {
      const next = ['discover', 'search', 'review', 'queue', 'offline'].includes(name) ? name : 'discover';
      this.mobileTorrentSection = next;
      this.mobileTorrentReviewOpen = false;
      this.mobileTorrentQueueOpen = false;
      this.mobileTorrentSourcesOpen = false;
      if (next !== 'search') this.directTorrentMode = false;
      if (next === 'discover' || next === 'search') {
        this.cinemaSection = 'discover';
        this.setSection('search');
        if (next === 'search') {
          this.torrentSeedOpen = true;
          if (!this.torrentSeedResults.length) this.torrentSeedResults = this.torrentSeedDefaultResults(8);
          Alpine.nextTick(() => document.querySelector('[data-torrent-mobile-search]')?.focus());
        }
      } else if (next === 'review') {
        this.setCinemaSection('review');
      } else if (next === 'queue') {
        this.setCinemaSection('queue');
      } else if (next === 'offline') {
        this.setCinemaSection('offline');
      }
      Alpine.nextTick(() => document.querySelector('.torrentMobileV2Body')?.scrollTo?.({ top: 0, behavior: 'instant' }));
    },

    torrentMobileVisitApp(tab) {
      this.mobileTorrentAppSwitcherOpen = false;
      if (tab === 'torrent_cinema') return;
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.('health');
      Alpine.store('app')?.showTab?.(tab);
    },

    // Back button on "What do you want to watch?" (search page).
    torrentDesktopBack() {
      if (this.directTorrentMode) { this.directTorrentMode = false; return; }
      const prev = this._torrentDesktopPrevSection;
      this.setTorrentDesktopSection(prev && prev !== 'search' ? prev : 'home');
    },

    torrentDesktopBackLabel() {
      if (this.directTorrentMode) return 'Back to search';
      const labels = { home: 'Watch', movies: 'Movies', shows: 'TV shows', discover: 'Find new', browse: this.torrentBrowseHeading(), history: 'History' };
      const prev = this._torrentDesktopPrevSection;
      return 'Back to ' + (labels[prev && prev !== 'search' ? prev : 'home'] || 'Watch');
    },

    setTorrentDesktopSection(name) {
      // Transfers live in the Downloads app now; old links still land there.
      if (name === 'transfers') return Alpine.store('app')?.showTab?.('queue');
      const next = ['home', 'movies', 'shows', 'discover', 'browse', 'search', 'history'].includes(name) ? name : 'home';
      // Remember where the user came from so the search page's Back button
      // returns there rather than always to Home.
      if (next !== this.desktopTorrentSection) this._torrentDesktopPrevSection = this.desktopTorrentSection;
      this.desktopTorrentSection = next;
      if (['home', 'movies', 'shows'].includes(next) && this.section === 'detail') this.setSection('search');
      if (next !== 'history') this.desktopTorrentHistoryFilter = 'all';
      this.desktopTorrentSearchSelected = null;
      this.desktopTorrentManualMode = false;
      if (next !== 'search') this.directTorrentMode = false;
      if (next === 'browse') {
        this.cinemaSection = 'discover';
        this.setSection('search');
        if (!this.browseItems.length && !this.browseLoading) this.torrentBrowseLoad(true);
        if (!this.torrentRecommendations.length && !this.torrentRecommendationsLoading) this._loadRecommendations(false);
      } else if (next === 'discover' || next === 'search') {
        this.cinemaSection = 'discover';
        this.setSection('search');
        if (!this.torrentRecommendations.length && !this.torrentRecommendationsLoading) this._loadRecommendations(false);
        if (next === 'search' && !this.torrentSeedResults.length) this.torrentSeedResults = this.torrentSeedDefaultResults(18);
      } else if (next === 'history') {
        this.cinemaSection = 'lists';
        this.setSection('search');
        Promise.resolve(Alpine.store('queue')?.poll?.()).finally(() => this.torrentLoadHistoryArt());
        Promise.resolve(Alpine.store('queue')?.loadTorrentExtras?.()).finally(() => this.torrentLoadHistoryArt());
        this.torrentLoadHistoryArt();
      }
      this.torrentSeedOpen = false;
      this.syncCinemaQueuePolling();
      Alpine.nextTick(() => document.querySelector('.torrentDesktopV3Body')?.scrollTo?.({ top: 0, behavior: 'instant' }));
    },

    torrentDesktopSectionLabel() {
      if (this.section === 'detail' || this.desktopTorrentSection === 'detail') {
        return this.torrentMediaKind(this.selectedTorrent) === 'movie' ? 'Movie detail' : 'Series detail';
      }
      return { home: 'Home', movies: 'Movies', shows: 'TV shows', discover: 'Find new', browse: this.torrentBrowseHeading(), search: 'Find new', history: 'History' }[this.desktopTorrentSection] || 'Watch';
    },

    async torrentDesktopSubmitSearch(owner = this.torrentSeedSearchOwner || 'desktop-top') {
      const value = String(this.torrentSeedQuery || '').trim();
      if (!value) {
        Alpine.store('app')?.toast?.('Enter a movie, show, anime, season, or episode', 'warn');
        return false;
      }
      // A suggestion search still waiting on its debounce would reopen the
      // dropdown over the results the person just asked for.
      clearTimeout(this._torrentSeedTimer);
      this.desktopTorrentSection = 'search';
      this.cinemaSection = 'discover';
      this.setSection('search');
      const currentResults = this.torrentSeedResultsQuery === value && this.torrentSeedResults.length > 0;
      if (!currentResults) await this.searchTorrentSeedDropdown();
      this.torrentSeedOpen = false;
      this.torrentSeedSearchOwner = owner;
      this.desktopTorrentSearchSelected = this.torrentDesktopSearchRows()[0] || null;
      return true;
    },

    torrentDesktopChooseSeedSuggestion(seed) {
      if (!seed) return false;
      this.torrentSeedSelected = seed;
      this.torrentSeedQuery = seed.label || seed.title || '';
      this.torrentSeedResultsQuery = this.torrentSeedQuery;
      this.torrentSeedResults = [seed, ...(this.torrentSeedResults || []).filter(row => row !== seed)];
      this.torrentSeedOpen = false;
      this.desktopTorrentSection = 'search';
      this.cinemaSection = 'discover';
      this.setSection('search');
      this.desktopTorrentSearchSelected = seed;
      return true;
    },

    torrentDesktopSearchRows() {
      const source = this.torrentSeedResults.length ? this.torrentSeedResults : this.torrentSeedDefaultResults(24);
      const filter = String(this.desktopTorrentFilter || 'all').toLowerCase();
      const seen = new Set();
      return source.filter(item => {
        const key = `${this.torrentMediaKind(item)}:${this.torrentCinemaTitle(item).toLowerCase()}:${item.year || ''}`;
        if (seen.has(key)) return false;
        seen.add(key);
        if (filter === 'all') return true;
        if (filter === 'missing') return String(item.libraryStatus || 'missing').toLowerCase() !== 'owned';
        return this.torrentMediaKind(item) === filter;
      });
    },

    torrentDesktopSelectSearchItem(item) {
      this.desktopTorrentSearchSelected = item || null;
    },

    async torrentDesktopOpenMedia(item = this.desktopTorrentSearchSelected) {
      if (!item) return false;
      const returnTo = this.desktopTorrentSection === 'detail' ? (this.desktopTorrentDetailReturn || 'search') : this.desktopTorrentSection;
      this.desktopTorrentDetailReturn = returnTo;
      await this.openTorrentSeedDetail({
        ...item,
        title: this.torrentCinemaTitle(item),
        label: this.torrentCinemaTitle(item),
        posterUrl: this.torrentCinemaPoster(item),
        type: item.type || item.media_type || item.category || 'movie',
        searchQuery: item.searchQuery || this.torrentCinemaTitle(item),
      });
      this.torrentApplyDefaultScope();
      // openTorrentDetail resets the return target to "search"; Back must go
      // to the page the title was opened from (Find new, a browse page, ...).
      this.desktopTorrentDetailReturn = returnTo;
      this.desktopTorrentSection = 'detail';
      this.desktopTorrentManualMode = false;
      return true;
    },

    // Movies get the title; series get every season, or only what is missing
    // or already released when part of it is in Jellyfin or still airing.
    torrentApplyDefaultScope() {
      const kind = this.torrentMediaKind(this.selectedTorrent);
      const seasons = this.torrentMobileBundleSeasons();
      this.mobileTorrentScope = kind === 'movie'
        ? 'title'
        : (seasons.length > 1 ? 'bundle' : (this.torrentMobileOwnedEpisodeCount() ? 'missing' : (this.torrentDetailIsCurrentlyAiring() ? 'released' : 'season')));
    },

    torrentQuickDownloadLabel(item) {
      const title = this.torrentCinemaTitle(item || {});
      if (this.torrentQuickDownloadActive && this.torrentQuickDownloadTitle === title) return 'Finding the best release…';
      const kind = this.torrentMediaKind(item || {});
      return kind === 'movie' ? 'Download' : 'Download series';
    },

    // One tap: pick the best automatic release (right title, quality rules,
    // seeded, English subtitles) and queue it without leaving this page.
    // "Release options" opens the full title page for anything else.
    async torrentQuickDownload(item = this.desktopTorrentSearchSelected) {
      if (!item || this.torrentQuickDownloadActive) return false;
      const title = this.torrentCinemaTitle(item);
      const view = {
        section: this.section,
        cinemaSection: this.cinemaSection,
        desktop: this.desktopTorrentSection,
      };
      this.torrentQuickDownloadActive = true;
      this.torrentQuickDownloadTitle = title;
      let started = false;
      try {
        await this.openTorrentSeedDetail({
          ...item,
          title,
          label: title,
          posterUrl: this.torrentCinemaPoster(item),
          type: item.type || item.media_type || item.category || 'movie',
          searchQuery: item.searchQuery || title,
        });
        this.torrentApplyDefaultScope();
        this.desktopTorrentManualMode = false;
        this.mobileTorrentManualMode = false;
        const usesSingleRelease = this.torrentMediaKind(this.selectedTorrent) === 'movie'
          || ['title', 'episode', 'season', 'bundle'].includes(this.mobileTorrentScope);
        if (this.selectedTorrent && (!usesSingleRelease || this.hasValidMagnet(this.selectedTorrent))) {
          const result = await this.torrentMobilePrimaryAction();
          started = result !== false;
        }
      } catch (error) {
        console.warn('Quick download failed', error);
      } finally {
        this.torrentQuickDownloadActive = false;
        this.torrentQuickDownloadTitle = '';
      }
      if (started) {
        this.section = view.section;
        this.cinemaSection = view.cinemaSection;
        this.desktopTorrentSection = view.desktop;
        return true;
      }
      // Nothing safe to pick automatically: open the title page so the
      // person can choose a release themselves.
      Alpine.store('app')?.toast?.(`Couldn't pick a release for ${title} automatically. Choose one here.`, 'warn', 6500);
      await this.torrentDesktopOpenMedia(item);
      return false;
    },

    closeTorrentDesktopDetail() {
      const target = ['home', 'movies', 'shows', 'discover', 'browse', 'search', 'history'].includes(this.desktopTorrentDetailReturn)
        ? this.desktopTorrentDetailReturn
        : 'discover';
      this.selectedTorrent = null;
      this.section = 'search';
      this.cinemaSection = target === 'history' ? 'lists' : 'discover';
      this.desktopTorrentSection = target;
      this.desktopTorrentManualMode = false;
      this.manualTorrentOpen = false;
      this.torrentSeedOpen = false;
    },

    torrentDesktopVisitApp(tab) {
      this.desktopTorrentAppSwitcherOpen = false;
      if (tab === 'torrent_cinema') return;
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.('health');
      Alpine.store('app')?.showTab?.(tab);
    },

    torrentDesktopTransferItems() {
      const active = this.torrentCinemaActiveItems().map(item => ({ ...item, _desktopGroup: 'active' }));
      // Confident movie/TV downloads are moved by the server; they are not waiting on anyone.
      const ready = this.torrentCinemaReadyItems(0).map(item => ({ ...item, _desktopGroup: item.auto_move_pending ? 'active' : 'review' }));
      const failed = this.torrentCinemaFailedItems().map(item => ({ ...item, _desktopGroup: 'failed' }));
      return [...active, ...ready, ...failed];
    },

    torrentDesktopImportingItems() {
      return this.torrentDesktopTransferItems().filter(item => /processing|finalis|moving|import/i.test([
        item.status, item.status_label, item.ui_state_label, item.status_message,
      ].filter(Boolean).join(' ')));
    },

    torrentDesktopTransferLabel(item) {
      if (item?._desktopGroup === 'failed') {
        const attempt = Number(item?.automation_attempts || 0);
        return attempt ? `Retry ${attempt}/3` : 'Retrying';
      }
      if (item?.auto_move_pending) return 'Auto-moving';
      if (item?._desktopGroup === 'review') return 'Needs review';
      if (item?.automation_state === 'retrying') return `Retry ${Number(item.automation_attempts || 1)}/3`;
      const text = [item?.status, item?.status_label, item?.ui_state_label, item?.status_message].filter(Boolean).join(' ').toLowerCase();
      if (/processing|finalis|moving|import/.test(text)) return 'Importing';
      if (/paused|stalled|stopped/.test(text)) return 'Paused';
      return 'Downloading';
    },

    torrentDesktopTransferTone(item) {
      const label = this.torrentDesktopTransferLabel(item);
      return label === 'Needs review' || label.startsWith('Retry ') ? 'warn' : (label === 'Paused' || label === 'Retrying' ? 'bad' : 'ok');
    },

    torrentDesktopOpenTransfer(item) {
      if (!item) return;
      if (item._desktopGroup === 'review') return this.openTorrentCinemaReview(item);
      this.cinemaQueueSelectedId = String(item.id || '');
      Alpine.store('app')?.showTab?.('queue');
    },

    torrentCanRemoveTransfer(item) {
      const status = String(item?.status || item?.lifecycle_status || '').toLowerCase();
      return item?._desktopGroup === 'failed' || ['failed', 'cancelled', 'removed'].includes(status);
    },

    async torrentRemoveFailedTransfer(item) {
      if (!item?.id || !this.torrentCanRemoveTransfer(item) || this.torrentTransferRemovingId) return;
      const label = item.title || item.name || 'this failed download';
      if (!await Alpine.store('app').confirm({ title: `Remove ${label}?`, message: 'It leaves Transfers, and any staged files left from this failed request are deleted.', confirmLabel: 'Remove', tone: 'danger' })) return;
      this.torrentTransferRemovingId = String(item.id);
      try {
        await API.torrentDelete(item.id);
        await Alpine.store('queue').poll?.();
        Alpine.store('app')._loadActivityAlerts?.(true);
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
        Alpine.store('app').toast('Failed transfer removed', 'ok');
      } catch (error) {
        Alpine.store('app').toast(`Remove failed: ${error.message}`, 'bad');
      } finally {
        this.torrentTransferRemovingId = '';
      }
    },

    torrentDesktopHistoryItems(limit = 60, filterOverride = '') {
      const store = Alpine.store('queue') || {};
      const terminal = (store.torrentItems || []).filter(item => {
        if (!this.torrentCinemaOwnsItem(item)) return false;
        const status = String(item.status || '').toLowerCase();
        const group = String(item.queue_group || '').toLowerCase();
        return item.archived || ['moved', 'completed', 'done', 'failed', 'cancelled'].includes(status) || ['moved', 'failed'].includes(group);
      });
      const rows = [...terminal, ...(store.archivedTorrentItems || []).filter(item => this.torrentCinemaOwnsItem(item))];
      const seen = new Set();
      const filter = String(filterOverride || this.desktopTorrentHistoryFilter || 'all').toLowerCase();
      return rows.filter(item => {
        const key = String(item.id || item.info_hash || `${item.title}:${item.updated_at}`);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        const status = this.torrentDesktopHistoryStatus(item).toLowerCase();
        if (filter !== 'all' && status !== filter) return false;
        return true;
      }).sort((a, b) => this.torrentHistoryWhen(b) - this.torrentHistoryWhen(a)).slice(0, limit);
    },

    // Watch history cards. Each request gets the cover it was queued with, or
    // a TMDB poster looked up from its cleaned title, plus a readable title,
    // season label and date. Cards are grouped by when they finished.
    torrentHistoryKey(item) {
      return String(item?.id || item?.info_hash || `${item?.title || ''}:${item?.updated_at || ''}`);
    },

    torrentHistoryRealCover(url) {
      const value = String(url || '');
      return value && !value.startsWith('data:') ? value : '';
    },

    async torrentLoadHistoryArt() {
      const rows = this.torrentDesktopHistoryItems(200, 'all');
      const ask = [];
      for (const item of rows) {
        const key = this.torrentHistoryKey(item);
        if (this.torrentHistoryRealCover(item.media_cover_url) || this._torrentHistoryArtAsked[key]) continue;
        this._torrentHistoryArtAsked[key] = true;
        ask.push({ key, title: item.title || item.name || '', media_title: item.media_title || '', year: item.media_year || '' });
      }
      for (let start = 0; start < ask.length; start += 40) {
        try {
          const data = await API.torrentArtwork(ask.slice(start, start + 40));
          this.torrentHistoryArt = { ...this.torrentHistoryArt, ...(data?.items || {}) };
        } catch {
          ask.slice(start, start + 40).forEach(row => { delete this._torrentHistoryArtAsked[row.key]; });
          break;
        }
      }
    },

    torrentHistoryEpisodeLabel(item) {
      const raw = String(item?.title || item?.name || '');
      const season = Number(item?.requested_season || 0);
      const episode = Number(item?.requested_episode || 0);
      if (season && episode) return `S${season} · E${episode}`;
      if (season) return `Season ${season}`;
      const se = raw.match(/\bS(\d{1,2})E(\d{1,3})\b/i);
      if (se) return `S${Number(se[1])} · E${Number(se[2])}`;
      const s = raw.match(/\bS(\d{1,2})(?!\d|E)/i) || raw.match(/\bSeason[\s._-]*(\d{1,2})/i);
      if (s) return `Season ${Number(s[1])}`;
      if (/complete|s\d{1,2}\s*-\s*s\d{1,2}/i.test(raw)) return 'Full series';
      return '';
    },

    torrentHistoryWhen(item) {
      return Number(item?.moved_at || item?.history_recorded_at || item?.completed_at || item?.failed_at || item?.archived_at || item?.updated_at || item?.created_at || 0);
    },

    torrentHistoryCard(item) {
      const key = this.torrentHistoryKey(item);
      const art = this.torrentHistoryArt[key] || {};
      const raw = item.title || item.name || 'Request';
      const title = item.media_title || art.title || raw.replace(/[._]+/g, ' ').replace(/\s+(S\d{1,2}(E\d{1,3})?|Season\s*\d+|(19|20)\d{2}|1080p|720p|2160p|4k)\b.*$/i, '').trim() || raw;
      const status = this.torrentDesktopHistoryStatus(item);
      const category = String(item.category || '').toLowerCase();
      const kind = art.kind || (category.includes('anime') ? 'anime' : (/movie|film/.test(category) ? 'movie' : (/tv|show|series/.test(category) ? 'tv' : '')));
      const when = this.torrentHistoryWhen(item);
      const date = when ? new Date(when * 1000) : null;
      const poster = this.torrentHistoryRealCover(item.media_cover_url) || art.posterUrl || '';
      return {
        key, item, title, status, kind,
        tone: status === 'Failed' || status === 'Cancelled' ? 'bad' : (status === 'Archived' ? 'muted' : 'ok'),
        poster,
        fallback: this.torrentCinemaPosterSvg(title),
        episode: this.torrentHistoryEpisodeLabel(item),
        year: item.media_year || art.year || '',
        tmdbId: art.tmdbId || null,
        kindLabel: { movie: 'Movie', tv: 'TV', anime: 'Anime' }[kind] || '',
        date: date ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '',
      };
    },

    torrentHistoryGroups() {
      const now = new Date();
      const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000;
      const groups = [];
      const byLabel = {};
      for (const item of this.torrentDesktopHistoryItems(120)) {
        const when = this.torrentHistoryWhen(item);
        let label = 'Earlier';
        if (when >= startToday) label = 'Today';
        else if (when >= startToday - 6 * 86400) label = 'This week';
        else if (when) {
          const d = new Date(when * 1000);
          label = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()
            ? 'Earlier this month'
            : d.toLocaleDateString(undefined, { month: 'long', ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
        }
        if (!byLabel[label]) { byLabel[label] = { label, cards: [] }; groups.push(byLabel[label]); }
        byLabel[label].cards.push(this.torrentHistoryCard(item));
      }
      return groups;
    },

    torrentHistoryCount(filter) {
      const rows = this.torrentDesktopHistoryItems(500, 'all');
      if (filter === 'all') return rows.length;
      return rows.filter(item => this.torrentDesktopHistoryStatus(item).toLowerCase() === filter).length;
    },

    torrentHistoryOpen(card) {
      if (!card) return;
      if (card.status === 'Imported' && card.title) {
        return this.torrentDesktopOpenMedia({
          title: card.title, year: card.year, type: card.kind || 'movie', media_type: card.kind || 'movie',
          tmdbId: card.tmdbId || undefined, posterUrl: card.poster || card.fallback, searchQuery: card.title,
        });
      }
      return this.torrentDesktopOpenTransfer(card.item);
    },

    torrentDesktopHistoryStatus(item) {
      if (item?.archived || item?.archived_at) return 'Archived';
      const status = String(item?.status || '').toLowerCase();
      if (status === 'failed') return 'Failed';
      if (status === 'cancelled') return 'Cancelled';
      return 'Imported';
    },

    /* ---------- Browse ("See all") ---------- */
    // Which catalogue a rail's "See all" opens.
    torrentRailBrowseTarget(rail) {
      const id = String(rail?.key || '').replace(/^sec-/, '');
      const map = {
        'for-movie': ['movie', 'popular'], 'for-tv': ['tv', 'popular'], 'for-anime': ['anime', 'popular'],
        trending: ['all', 'trending'], movies: ['movie', 'popular'], tv: ['tv', 'popular'], anime: ['anime', 'popular'],
        'top-movies': ['movie', 'top'], 'top-tv': ['tv', 'top'],
      };
      if (map[id]) return map[id];
      const kind = ['movie', 'tv', 'anime'].includes(rail?.kind) ? rail.kind : 'all';
      return [kind, kind === 'all' ? 'trending' : 'popular'];
    },
    torrentRailSeeAllLabel(rail) {
      const [kind] = this.torrentRailBrowseTarget(rail);
      return { movie: 'See all movies', tv: 'See all TV', anime: 'See all anime', all: 'See everything' }[kind];
    },
    torrentOpenBrowse(kind = 'movie', sort = 'popular') {
      kind = ['movie', 'tv', 'anime', 'all'].includes(kind) ? kind : 'movie';
      if (kind === 'all') sort = 'trending';
      const changed = kind !== this.browseKind || sort !== this.browseSort || this.browseGenre;
      this.browseKind = kind;
      this.browseSort = sort;
      this.browseGenre = 0;
      if (changed) { this.browseItems = []; this.browseGenres = []; }
      this.setTorrentDesktopSection('browse');
    },
    torrentBrowseHeading(kind = this.browseKind) {
      return { movie: 'Movies', tv: 'TV shows', anime: 'Anime', all: 'Everything' }[kind] || 'Browse';
    },
    torrentBrowseSorts() {
      if (this.browseKind === 'all') return [['trending', 'Trending']];
      const rows = [['popular', 'Popular'], ['trending', 'Trending'], ['top', 'Top rated'], ['new', 'Newest']];
      // TMDB has no anime trending feed; Popular already covers it.
      return this.browseKind === 'anime' ? rows.filter(r => r[0] !== 'trending') : rows;
    },
    torrentBrowseSetSort(sort) {
      if (sort === this.browseSort) return;
      this.browseSort = sort;
      this.torrentBrowseLoad(true);
    },
    torrentBrowseSetGenre(id) {
      id = Number(id) || 0;
      if (id === this.browseGenre) return;
      this.browseGenre = id;
      this.torrentBrowseLoad(true);
    },
    torrentBrowseGenreName() {
      return (this.browseGenres.find(g => g.id === this.browseGenre) || {}).name || '';
    },
    torrentBrowseHasMore() {
      return this.browsePage > 0 && this.browsePage < Math.min(this.browseTotalPages, 25);
    },
    async torrentBrowseLoad(reset = false) {
      if (this.browseLoading && !reset) return;
      if (!reset && !this.torrentBrowseHasMore()) return;
      const seq = ++this._browseSeq;
      const page = reset ? 1 : this.browsePage + 1;
      if (reset) {
        this.browseItems = [];
        this.browsePage = 0;
        this.browseTotalPages = 0;
        Alpine.nextTick(() => document.querySelectorAll('.torrentDesktopV3Workspace, .torrentDesktopV3Body').forEach(el => el.scrollTo?.({ top: 0, behavior: 'instant' })));
      }
      this.browseLoading = true;
      this.browseError = '';
      try {
        const data = await API.torrentBrowse(this.browseKind, this.browseSort, this.browseGenre, page);
        if (seq !== this._browseSeq) return;
        if (data?.genres?.length) this.browseGenres = data.genres;
        const seen = new Set(this.browseItems.map(it => it.id));
        const fresh = (data?.items || []).filter(it => !seen.has(it.id)).map((it, i) => ({
          ...it,
          fallbackPosterUrl: this.torrentCinemaPosterSvg(it.title),
          _key: `browse-${it.id}`,
          _delay: Math.min(i, 14) * 28,
        }));
        this.browseItems = [...this.browseItems, ...fresh];
        this.browsePage = page;
        this.browseTotalPages = Number(data?.totalPages || 0);
        if (!this.browseItems.length && data?.status && data.status !== 'ok') {
          this.browseError = /TMDB_API_KEY/.test(data.status) ? 'TMDB is not set up yet. Ask an admin to add a TMDB API key in Settings.' : 'TMDB did not answer. Try again in a moment.';
        }
      } catch (e) {
        if (seq === this._browseSeq) this.browseError = e?.message || 'Could not load this page.';
      } finally {
        if (seq === this._browseSeq) this.browseLoading = false;
      }
    },
    // Sentinel under the grid: load the next page as it scrolls into view.
    torrentBrowseWatch(el) {
      if (!('IntersectionObserver' in window)) return;
      const io = new IntersectionObserver(entries => {
        if (entries.some(e => e.isIntersecting) && this.desktopTorrentSection === 'browse' && !this.browseLoading) this.torrentBrowseLoad(false);
      }, { root: el.closest('.torrentDesktopV3Workspace') || null, rootMargin: '0px 0px 600px 0px' });
      io.observe(el);
    },
    torrentBrowseHero() {
      const pool = this.browseItems.slice(0, 8).filter(it => it.backdropUrl);
      return pool.find(it => it.libraryStatus !== 'owned') || pool[0] || null;
    },
    // "Picked for you" strip on the browse page: the personal rail of this kind.
    torrentBrowseForYou() {
      if (this.browseKind === 'all' || this.browseGenre) return [];
      const personal = (this.torrentRecommendations || []).find(row => String(row.id || '').toLowerCase() === `personal-${this.browseKind}`);
      if (!personal) return [];
      return this.torrentCinemaRecommendationItems(this.browseKind, 20);
    },
    torrentBrowseCardSub(it) {
      const kind = it.type === 'movie' ? 'Movie' : (it.type === 'anime' ? 'Anime' : 'Series');
      return [this.browseKind === 'all' ? kind : '', it.year, it.rating ? '★ ' + Number(it.rating).toFixed(1) : ''].filter(Boolean).join(' · ');
    },

    // Find new: one horizontal rail per recommendation section. The three
    // "for you" rails come first, then every other backend section (trending,
    // popular, acclaimed, anime), each with up to 30 titles.
    torrentDiscoverRails() {
      const sections = this.torrentRecommendations || [];
      const eyebrows = { tv: 'TV for you', movie: 'Movies for you', anime: 'Anime for you' };
      const used = new Set();
      const rails = ['tv', 'movie', 'anime'].map(kind => {
        const personal = sections.find(row => String(row.id || '').toLowerCase() === `personal-${kind}`);
        if (personal) used.add(personal.id);
        return {
          key: `for-${kind}`, kind, eyebrow: eyebrows[kind],
          title: this.torrentDesktopRecommendationHeading(kind),
          items: this.torrentCinemaRecommendationItems(kind, 30),
        };
      });
      for (const section of sections) {
        if (used.has(section.id)) continue;
        const kind = ['movies', 'top-movies'].includes(section.id) ? 'movie'
          : (['tv', 'top-tv'].includes(section.id) ? 'tv' : (section.id === 'anime' ? 'anime' : 'all'));
        const items = (section.items || []).slice(0, 30).map((item, index) => {
          const title = this.torrentCinemaTitle(item);
          const fallbackPosterUrl = this.torrentCinemaPosterSvg(title);
          return { ...item, id: item.id || item.tmdbId || item.title, title, posterUrl: this.torrentCinemaPoster(item) || item.posterUrl || fallbackPosterUrl, fallbackPosterUrl, subtitle: this.torrentCinemaSubtitle(item), searchQuery: item.searchQuery || item.title || title, _key: `${section.id}-${item.id || item.tmdbId || item.title || 'item'}-${index}` };
        });
        rails.push({ key: `sec-${section.id}`, kind, eyebrow: section.reason || section.subtitle || 'Worth adding', title: section.title || 'Recommended', items });
      }
      // Without watch history the "for you" rails fall back to the same
      // popular titles as a backend section; show each set of titles once.
      const seen = new Set();
      return rails.filter(rail => {
        if (!rail.items.length) return false;
        const signature = rail.items.slice(0, 6).map(item => String(item.tmdbId || item.id || item.title)).join('|');
        if (seen.has(signature)) return false;
        seen.add(signature);
        return true;
      });
    },

    torrentDesktopRecommendationHeading(kind) {
      const target = String(kind || '').toLowerCase();
      const section = (this.torrentRecommendations || []).find(row => {
        const id = String(row.id || '').toLowerCase();
        return id === `personal-${target}` || id === target || (target === 'movie' && id === 'movies');
      });
      return section?.title || ({ tv: 'TV shaped by everything you watch and save', movie: 'Movies across your complete taste profile', anime: 'Anime from your watched, liked and downloaded series' }[target] || 'For you');
    },

    torrentMobileSearchRows() {
      const source = this.torrentSeedResults.length ? this.torrentSeedResults : this.torrentSeedDefaultResults(18);
      const filter = String(this.mobileTorrentFilter || 'all').toLowerCase();
      if (filter === 'all') return source;
      return source.filter(item => this.torrentMediaKind(item) === filter);
    },

    async torrentMobileSubmitSearch() {
      const value = String(this.torrentSeedQuery || '').trim();
      if (!value) {
        Alpine.store('app')?.toast?.('Enter a movie, show, anime, season, or episode', 'warn');
        return;
      }
      this.mobileTorrentSection = 'search';
      await this.searchTorrentSeedDropdown();
    },

    async torrentMobileOpenMedia(item) {
      if (!item) return;
      this.mobileTorrentDetailReturn = this.mobileTorrentSection || 'discover';
      this.mobileTorrentSourcesOpen = false;
      await this.openTorrentSeedDetail({
        ...item,
        title: this.torrentCinemaTitle(item),
        label: this.torrentCinemaTitle(item),
        posterUrl: this.torrentCinemaPoster(item),
        type: item.type || item.media_type || item.category || 'movie',
        searchQuery: item.searchQuery || this.torrentCinemaTitle(item),
      });
      const kind = this.torrentMediaKind(this.selectedTorrent);
      const bundleSeasons = this.torrentMobileBundleSeasons();
      this.mobileTorrentScope = kind === 'movie'
        ? 'title'
        : (bundleSeasons.length > 1
            ? 'bundle'
            : (this.torrentMobileOwnedEpisodeCount() > 0
            ? 'missing'
            : (this.torrentDetailIsCurrentlyAiring() ? 'released' : 'season')));
    },

    torrentMobileCloseDetail() {
      const target = this.mobileTorrentDetailReturn || 'discover';
      this.cinemaSection = 'discover';
      this.setSection('search');
      this.mobileTorrentSection = ['discover', 'search'].includes(target) ? target : 'discover';
      this.selectedTorrent = null;
      this.mobileTorrentSourcesOpen = false;
    },

    async setTorrentMobileScope(scope) {
      const next = ['bundle', 'season', 'released', 'missing', 'episode'].includes(scope) ? scope : 'season';
      this.mobileTorrentScope = next;
      this.torrentEpisodeOverridePending = null;
      this.torrentDuplicateEpisodeOverride = false;
      this.torrentSeasonPlan = [];
      this.torrentSeasonPlanStatus = '';
      if (!this.torrentDetailMaxEpisode()) await this.loadTorrentMediaDetails(this.selectedTorrent || {});
      await this.loadTorrentSeasonMetadata(Number(this.torrentDetailSeason || 1));
      await this.setTorrentDetailScope(next === 'episode' ? 'episode' : 'season', { force: next === 'episode' });
    },

    torrentMobileEpisodeRows() {
      const total = this.torrentDetailMaxEpisode();
      const released = this.torrentDetailReleasedEpisodeCount() || total;
      const count = Math.min(40, Math.max(total, released, Number(this.torrentDetailEpisode || 1), 0));
      const plan = new Map((this.torrentSeasonPlan || []).map(row => [Number(row.episode), row]));
      const season = String(Math.max(1, Number(this.torrentDetailSeason || 1)));
      const inLibrary = new Set((this.torrentDetailLibraryEpisodes?.[season] || []).map(Number));
      return Array.from({ length: count }, (_, index) => {
        const episode = index + 1;
        const planned = plan.get(episode);
        const metadata = this.torrentDetailEpisodeMetadata?.[season]?.[episode] || {};
        return {
          episode,
          label: `E${String(episode).padStart(2, '0')}`,
          code: `S${String(Number(season)).padStart(2, '0')}E${String(episode).padStart(2, '0')}`,
          title: metadata.name || `Episode ${episode}`,
          airDate: metadata.airDate || '',
          released: episode <= released,
          future: episode > released,
          selected: (this.torrentDetailDownloadScope === 'episode' && Number(this.torrentDetailEpisode || 1) === episode)
            || (['released', 'season', 'missing'].includes(this.mobileTorrentScope) && episode <= released && !inLibrary.has(episode)),
          inLibrary: inLibrary.has(episode),
          ready: !!planned?.candidate,
          queued: !!planned?.queued,
          missing: !!planned && !planned.loading && !planned.candidate,
        };
      });
    },

    async torrentMobileSelectEpisode(episode, options = {}) {
      const targetEpisode = Math.max(1, Number(episode || 1));
      const selectionToken = (this._torrentEpisodeSelectionToken || 0) + 1;
      this._torrentEpisodeSelectionToken = selectionToken;
      let waits = 0;
      while (this.alternativesLoading && waits < 300) {
        await new Promise(resolve => window.setTimeout(resolve, 50));
        waits += 1;
      }
      if (selectionToken !== this._torrentEpisodeSelectionToken) return;
      if (this.alternativesLoading) {
        Alpine.store('app')?.toast?.('The previous source search is still finishing. Tap the episode again in a moment.', 'warn');
        return;
      }
      this.mobileTorrentScope = 'episode';
      this.torrentDetailEpisode = String(targetEpisode).padStart(2, '0');
      this.torrentEpisodeOverridePending = null;
      if (!options.allowDuplicate) this.torrentDuplicateEpisodeOverride = false;
      await this.setTorrentDetailScope('episode', { force: true });
    },

    async torrentRequestEpisode(episode) {
      if (!episode || episode.future) return;
      if (episode.inLibrary) {
        this.torrentEpisodeOverridePending = episode;
        this.torrentDuplicateStatus = `${episode.code} is already in Jellyfin. Confirm below if you intentionally want another copy.`;
        return;
      }
      await this.torrentMobileSelectEpisode(episode.episode);
    },

    torrentCancelEpisodeOverride() {
      this.torrentEpisodeOverridePending = null;
      this.torrentDuplicateEpisodeOverride = false;
      this.torrentDuplicateStatus = '';
    },

    async torrentConfirmEpisodeOverride() {
      const episode = this.torrentEpisodeOverridePending;
      if (!episode) return;
      this.torrentDuplicateEpisodeOverride = true;
      this.torrentEpisodeOverridePending = null;
      this.torrentDuplicateStatus = `${episode.code} will be downloaded again. PiMedia will still verify that the source contains exactly that episode.`;
      await this.torrentMobileSelectEpisode(episode.episode, { allowDuplicate: true });
    },

    torrentMobileReleaseStatus() {
      const released = this.torrentDetailReleasedEpisodeCount();
      const total = this.torrentDetailMaxEpisode();
      if (released && total && released < total) return `${released} of ${total} episodes released`;
      if (total) return `${total} episodes`;
      return this.torrentMediaDetailsStatus || 'Checking episode information';
    },

    torrentMobileOwnedEpisodeCount() {
      const season = String(Math.max(1, Number(this.torrentDetailSeason || 1)));
      return (this.torrentDetailLibraryEpisodes?.[season] || []).length;
    },

    torrentMobileBundleSeasons(item = this.selectedTorrent || {}) {
      return this.torrentCandidateSeasons(item);
    },

    torrentMobileSeasonChoices() {
      const current = Math.max(1, Number(this.torrentDetailSeason || 1));
      const official = Math.max(0, Number(this.torrentDetailSeasonCount || 0));
      const maxSeason = official || current;
      return Array.from({ length: maxSeason }, (_, index) => index + 1);
    },

    async torrentMobileSelectSeason(season) {
      const next = Math.max(1, Number(season || 1));
      this.mobileTorrentScope = this.torrentDetailIsCurrentlyAiring() ? 'released' : 'season';
      await this.selectTorrentDetailRelease(`s:${next}`);
      this.torrentMobileEpisodeLimit = 6;
      await this.loadTorrentSeasonMetadata(next);
    },

    async loadTorrentSeasonMetadata(season = Number(this.torrentDetailSeason || 1)) {
      const item = this.selectedTorrent || {};
      const kind = this.torrentMediaKind(item);
      const tmdbId = item.tmdbId || item.tmdb_id || (String(item.source || '').toLowerCase() === 'tmdb' ? item.id : '');
      const key = String(Math.max(1, Number(season || 1)));
      if (!['tv', 'anime'].includes(kind) || !/^\d+$/.test(String(tmdbId || '')) || this.torrentDetailEpisodeMetadata?.[key]) return;
      try {
        const data = await API.torrentMediaSeasonDetails(kind, tmdbId, Number(key));
        const metadata = Object.fromEntries((data.episodes || []).map(row => [Number(row.number), row]));
        this.torrentDetailEpisodeMetadata = { ...this.torrentDetailEpisodeMetadata, [key]: metadata };
      } catch {}
    },

    torrentMobileChoiceHint() {
      const seasons = this.torrentMobileBundleSeasons();
      if (this.mobileTorrentScope === 'bundle' && seasons.length > 1) {
        return `This torrent contains Seasons ${seasons.join(', ')}. PiMedia will hold any movie or extra files for Review before moving them.`;
      }
      if (seasons.length > 1 && this.mobileTorrentScope === 'season') {
        return `The recommended torrent contains Seasons ${seasons.join(', ')}. The Download button will clearly add the whole bundle; use Change for a season-only torrent.`;
      }
      const selected = this.torrentReleaseChoices().find(row => row.key === this.torrentSelectedReleaseKey());
      if (selected?.part) return `PiMedia will also search for “Part ${selected.part}” automatically and file it as Season ${selected.season}.`;
      if (this.torrentMobileOwnedEpisodeCount()) return `${this.torrentMobileOwnedEpisodeCount()} episode${this.torrentMobileOwnedEpisodeCount() === 1 ? '' : 's'} already in Jellyfin. “Missing only” avoids downloading them again.`;
      return '';
    },

    torrentMobileReleaseMappingText() {
      const selected = this.torrentReleaseChoices().find(row => row.key === this.torrentSelectedReleaseKey());
      if (!selected?.part) return '';
      return `The release calls this Part ${selected.part}; PiMedia maps it to Season ${selected.season} for Jellyfin.`;
    },

    torrentMobileMissingEpisodeNumbers() {
      const released = this.torrentDetailPlanEpisodeCount();
      const season = String(Math.max(1, Number(this.torrentDetailSeason || 1)));
      const owned = new Set((this.torrentDetailLibraryEpisodes?.[season] || []).map(Number));
      return Array.from({ length: released }, (_, index) => index + 1).filter(episode => !owned.has(episode));
    },

    torrentMobileMissingPlanActive() {
      return this.mobileTorrentScope === 'missing';
    },

    torrentManualModeActive() {
      return !!(this.mobileTorrentManualMode || this.desktopTorrentManualMode);
    },

    setTorrentManualMode(enabled) {
      const active = !!enabled;
      this.mobileTorrentManualMode = active;
      this.desktopTorrentManualMode = active;
      if (!active) this.manualTorrentOpen = false;
    },

    torrentMobileDownloadCount() {
      const kind = this.torrentMediaKind(this.selectedTorrent);
      if (kind === 'movie') return 1;
      if (this.mobileTorrentScope === 'episode') return 1;
      if (this.mobileTorrentScope === 'missing') return this.torrentMobileMissingEpisodeNumbers().length;
      return Math.max(0, Number(this.torrentDetailPlanEpisodeCount() || 0));
    },

    torrentMobileDownloadSummaryTitle() {
      if (this.torrentMediaKind(this.selectedTorrent) === 'movie') return 'Movie release';
      if (this.mobileTorrentScope === 'bundle') {
        const count = this.torrentMobileBundleSeasons().length;
        return `${count} season${count === 1 ? '' : 's'}`;
      }
      const count = this.torrentMobileDownloadCount();
      const season = Number(this.torrentDetailSeason || 1);
      return `${count} episode${count === 1 ? '' : 's'} · Season ${season}`;
    },

    torrentMobileDownloadSummaryMeta() {
      const size = this.selectedTorrent?.size
        || (this.selectedTorrent?.size_bytes ? fmtBytes(this.selectedTorrent.size_bytes) : 'Size unavailable');
      return `${size} estimated · ${this.torrentManualModeActive() ? 'manual source' : 'automatic match'}`;
    },

    torrentMobileSourceDownloadLabel() {
      if (this.manualTorrentSelectionKey) return 'Download selected';
      return this.torrentMobilePrimaryLabel();
    },

    torrentMobilePrimaryLabel() {
      if (this.alternativesLoading || this.torrentSeasonPlanLoading) return 'Checking releases...';
      if (this.torrentSeasonPlanQueuing) return 'Queuing episodes...';
      if (this.selectedTorrent && this._dl[this.dlKey(this.selectedTorrent)]) return 'Starting download...';
      if (this.torrentManualModeActive()) {
        return this.manualTorrentSelectionKey ? 'Download selected release' : 'Choose a release';
      }
      if (this.torrentMediaKind(this.selectedTorrent) === 'movie') return 'Download recommended';
      if (this.mobileTorrentScope === 'bundle' || (this.mobileTorrentScope === 'season' && this.torrentMobileBundleSeasons().length > 1)) {
        const count = this.torrentMobileBundleSeasons().length;
        return `Download all ${count || ''} season${count === 1 ? '' : 's'}`.replace('all  seasons', 'all seasons');
      }
      if (this.mobileTorrentScope === 'episode') return `Download episode ${Number(this.torrentDetailEpisode || 1)}`;
      if (this.mobileTorrentScope === 'missing') {
        if (!this.torrentSeasonPlan.length && this.torrentMobileMissingEpisodeNumbers().length === 0) return 'Nothing missing';
        if (this.torrentSeasonPlanReady()) return 'Queue missing episodes';
        return `Download ${this.torrentMobileMissingEpisodeNumbers().length} missing episode${this.torrentMobileMissingEpisodeNumbers().length === 1 ? '' : 's'}`;
      }
      if (this.mobileTorrentScope === 'released') {
        if (this.torrentSeasonPlanReady()) return `Queue ${this.torrentDetailPlanEpisodeCount()} released episodes`;
        return this.torrentDetailIsCurrentlyAiring() ? `Download ${this.torrentDetailPlanEpisodeCount()} released episodes` : 'Download season';
      }
      return 'Download season';
    },

    async torrentMobilePrimaryAction() {
      const kind = this.torrentMediaKind(this.selectedTorrent);
      if (this.mobileTorrentScope === 'season' && this.torrentMobileBundleSeasons().length > 1) this.mobileTorrentScope = 'bundle';
      if (kind === 'movie' || this.mobileTorrentScope === 'episode' || this.mobileTorrentScope === 'season' || this.mobileTorrentScope === 'bundle') {
        return this.download(this.selectedTorrent);
      }
      if (this.torrentSeasonPlanReady()) return this.queueTorrentSeasonPlan();
      await this.buildTorrentSeasonPlan();
      if (this.torrentSeasonPlanReady()) return this.queueTorrentSeasonPlan();
      return false;
    },

    torrentMobileShowQueue() {
      if (!window.matchMedia?.('(max-width: 760px)')?.matches) return;
      if (Alpine.store('app')?.activeTab !== 'torrent_cinema') return;
      this.torrentMobileCloseDetail();
      this.torrentMobileSetSection('queue');
    },

    async torrentMobileOpenReview(item) {
      if (!item) return;
      this.selectTorrentCinemaReviewItem(item);
      this.mobileTorrentReviewOpen = true;
      await this.loadTorrentCinemaReviewPreview(item);
    },

    torrentMobileCloseReview() {
      this.mobileTorrentReviewOpen = false;
    },

    torrentMobileOpenQueue(item) {
      if (!item) return;
      this.cinemaQueueSelectedId = String(item.id || '');
      this.mobileTorrentQueueOpen = true;
    },

    async torrentMobileCancelQueueItem() {
      const item = this.torrentCinemaQueueDetailItem();
      if (!item?.id) return;
      if (!await Alpine.store('app').confirm({ title: `Cancel ${item.title || item.name || 'this torrent'}?`, message: 'The download stops. You can request it again later.', confirmLabel: 'Cancel download', cancelLabel: 'Keep downloading', tone: 'danger', icon: 'x' })) return;
      try {
        await API.torrentCancel(item.id);
        Alpine.store('app')?.toast?.('Torrent cancelled', 'ok');
        this.mobileTorrentQueueOpen = false;
        await Alpine.store('queue')?.poll?.();
      } catch (e) {
        Alpine.store('app')?.toast?.(e.message || 'Could not cancel torrent', 'bad');
      }
    },

    async pollCinemaQueue() {
      if (this._cinemaQueuePollBusy || navigator.onLine === false || document.hidden) return;
      if (Alpine.store('app')?.activeTab !== 'torrent_cinema' || this.cinemaSection !== 'queue') return;
      this._cinemaQueuePollBusy = true;
      try {
        await Alpine.store('queue')?.poll?.();
      } finally {
        this._cinemaQueuePollBusy = false;
      }
    },

    syncCinemaQueuePolling() {
      const active = Alpine.store('app')?.activeTab === 'torrent_cinema'
        && this.cinemaSection === 'queue'
        && navigator.onLine !== false
        && !document.hidden;
      if (!active) {
        if (this._cinemaQueuePollTimer) clearInterval(this._cinemaQueuePollTimer);
        this._cinemaQueuePollTimer = null;
        return;
      }
      this.pollCinemaQueue();
      if (!this._cinemaQueuePollTimer) {
        this._cinemaQueuePollTimer = setInterval(() => this.pollCinemaQueue(), 3000);
      }
    },

    handleTorrentCinemaBack(event) {
      if (Alpine.store('app')?.activeTab !== 'torrent_cinema') return;
      if (event.detail?.action === 'forward') return;
      const mobileShell = window.matchMedia?.('(max-width: 760px)')?.matches;
      if (mobileShell && this.mobileTorrentSourcesOpen) {
        this.mobileTorrentSourcesOpen = false;
        event.detail?.handle?.();
        return;
      }
      if (mobileShell && this.mobileTorrentReviewOpen) {
        this.torrentMobileCloseReview();
        event.detail?.handle?.();
        return;
      }
      if (mobileShell && this.mobileTorrentQueueOpen) {
        this.mobileTorrentQueueOpen = false;
        event.detail?.handle?.();
        return;
      }
      if (this.cinemaSection === 'detail' || this.section === 'detail') {
        if (mobileShell) this.torrentMobileCloseDetail();
        else this.closeTorrentDetail();
        event.detail?.handle?.();
        return;
      }
      if (mobileShell && this.mobileTorrentSection !== 'discover') {
        this.torrentMobileSetSection('discover');
        event.detail?.handle?.();
        return;
      }
      if (this.cinemaSection && this.cinemaSection !== 'discover') {
        this.setCinemaSection('discover');
        event.detail?.handle?.();
      }
    },

    torrentCinemaHero() {
      const ready = this.torrentCinemaReadyItems().length;
      const active = this.torrentCinemaActiveItems().length;
      if (this.section === 'detail') {
        return {
          chip: 'Torrent details',
          title: this.selectedTorrent?.mediaTitle || this.selectedTorrent?.title || 'Choose the right torrent.',
          text: 'Confirm the title, season, quality, source, and Jellyfin duplicate state before queueing.',
        };
      }
      if (this.cinemaSection === 'review') {
        return {
          chip: ready ? `${ready} ready` : 'Review clean',
          title: ready ? 'Approve exactly what Jellyfin will see.' : 'Nothing needs review right now.',
          text: 'Inspect kept files, removed extras, and final paths before moving completed downloads.',
        };
      }
      if (this.cinemaSection === 'queue') {
        return {
          chip: active ? `${active} active` : 'Queue calm',
          title: active ? 'Live downloads without the old queue clutter.' : 'No active torrent downloads.',
          text: 'Watch progress, speed, stalled states, and review-ready handoff from the same workspace.',
        };
      }
      if (this.cinemaSection === 'offline') {
        return {
          chip: `${this.offlineItems.length || 0} saved`,
          title: 'Keep movies and episodes available offline.',
          text: 'Browse imported media, save playable files to this device, and open saved videos without leaving the new torrent page.',
        };
      }
      return {
        chip: 'PiMedia torrents',
        title: 'Find something to watch, then queue the best version.',
        text: 'Search titles, browse recommendations, compare candidates, and avoid weak or duplicate downloads.',
      };
    },

    async openTorrentCinemaReviewFromHome(item = {}) {
      this.setCinemaSection('review');
      this.cinemaReviewSelectedId = item?.id || '';
      await Alpine.store('queue').poll?.();
      await new Promise(resolve => Alpine.nextTick(resolve));
      if (item?.id) {
        const match = this.torrentCinemaReadyItems().find(row => String(row.id) === String(item.id));
        if (match) this.selectTorrentCinemaReviewItem(match);
      }
      requestAnimationFrame(() => document.querySelector('.torrentCinemaPage .reviewCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    openTorrentDetail(item, returnSection = ((this.cinemaSection && this.cinemaSection !== 'discover') ? this.cinemaSection : (this.section || 'search'))) {
      if (!item) return;
      const previousTitle = this.torrentCinemaTitle(this.selectedTorrent || {}).trim().toLowerCase();
      const nextTitle = this.torrentCinemaTitle(item).trim().toLowerCase();
      if (previousTitle && nextTitle && previousTitle !== nextTitle) {
        this.manualTorrentOpen = false;
        this.clearTorrentManualSelection();
        this.manualTorrentResults = [];
        this.manualTorrentPage = 1;
      }
      this.selectedTorrent = item;
      // A one-tap download resolves the release in the background, so the
      // person stays on the page they tapped Download from.
      const quiet = this.torrentQuickDownloadActive;
      if (!quiet) this.cinemaSection = 'detail';
      if (!quiet && Alpine.store('app')?.activeTab === 'torrent_cinema' && !window.matchMedia?.('(max-width: 760px)')?.matches) {
        this.desktopTorrentDetailReturn = ['discover', 'search', 'transfers', 'history'].includes(returnSection)
          ? returnSection
          : 'search';
        this.desktopTorrentSection = 'detail';
      }
      this.detailReturnSection = returnSection === 'detail' ? 'search' : (returnSection || 'search');
      if (!quiet) this.setSection('detail');
      this.torrentDuplicateStatus = '';
      this.loadTorrentMediaDetails(item);
      if (!this.hasValidMagnet(item) && this.query.trim() && !this.loading) {
        this.resolveSelectedTorrentCandidates(item, { replaceSelected: true });
      } else if (!this.torrentCandidateRows().length && this.query.trim() && !this.loading) {
        this.loadTorrentAlternatives();
      }
      if (!quiet) requestAnimationFrame(() => {
        const activeTab = Alpine.store('app')?.activeTab;
        const selector = activeTab === 'torrent_cinema'
          ? '.torrentCinemaPage [data-torrent-detail-panel]'
          : '.torrentClassicPage [data-torrent-detail-panel]';
        document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    closeTorrentDetail() {
      const target = this.detailReturnSection || 'search';
      if (Alpine.store('app')?.activeTab === 'torrent_cinema') {
        if (['discover', 'review', 'queue', 'offline', 'lists'].includes(target)) {
          this.setCinemaSection(target === 'discover' ? 'discover' : target);
        } else {
          this.cinemaSection = 'discover';
          this.setSection(target);
        }
      } else {
        this.setSection(target);
      }
      requestAnimationFrame(() => {
        const el = this.detailReturnSection === 'recommendations'
          ? document.querySelector('.torrentRecCard')
          : (['review', 'queue', 'offline', 'lists'].includes(this.detailReturnSection)
              ? document.querySelector(`.torrentCinemaView[x-show*="${this.detailReturnSection}"]`)
              : (Alpine.store('app')?.activeTab === 'torrent_cinema'
              ? document.getElementById('torrentCinemaSearch')
              : document.getElementById('torrentSearchCard')));
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    async openTorrentSeedDetail(seed, options = {}) {
      if (!seed) return;
      let resolvedSeed = seed;
      const initialTitle = seed.title || seed.label || seed.name || seed.Name || this.torrentSeedQuery || '';
      const initialType = String(seed.type || seed.Type || seed.media_type || seed.category || '').toLowerCase();
      const hasTmdbIdentity = seed.tmdbId || seed.tmdb_id || String(seed.source || '').toLowerCase() === 'tmdb';
      if (!hasTmdbIdentity && initialTitle && (initialType.includes('series') || initialType.includes('tv') || initialType.includes('movie'))) {
        try {
          const data = await API.torrentRecommendationSeeds(initialTitle, 6);
          const wantedType = initialType.includes('series') || initialType.includes('tv') ? 'tv' : 'movie';
          const match = (data.items || []).find(row => String(row.type || '').toLowerCase() === wantedType) || (data.items || [])[0];
          if (match) {
            resolvedSeed = {
              ...seed,
              ...match,
              title: match.title || initialTitle,
              label: match.label || match.title || initialTitle,
              source: 'tmdb',
              tmdbId: match.tmdbId || match.id,
              posterUrl: match.posterUrl || seed.posterUrl || seed.poster_url || '',
              overview: match.overview || seed.overview || seed.Overview || '',
              year: match.year || seed.year || seed.ProductionYear || '',
              type: match.type || wantedType,
            };
          }
        } catch {}
      }
      const title = resolvedSeed.title || resolvedSeed.label || resolvedSeed.name || resolvedSeed.Name || this.torrentSeedQuery || '';
      const type = String(resolvedSeed.type || resolvedSeed.Type || resolvedSeed.media_type || resolvedSeed.category || '').toLowerCase();
      const category = this.torrentLooksLikeAnime(resolvedSeed)
        ? 'anime'
        : (type === 'tv' || type === 'series' ? 'tv' : (type === 'anime' ? 'anime' : 'movies'));
      const item = {
        ...(resolvedSeed.raw || {}),
        title,
        category,
        source: resolvedSeed.source || (resolvedSeed.tmdbId || resolvedSeed.tmdb_id ? 'tmdb' : 'jellyfin'),
        posterUrl: resolvedSeed.posterUrl || resolvedSeed.poster_url || resolvedSeed.coverUrl || resolvedSeed.image || '',
        overview: resolvedSeed.overview || resolvedSeed.Overview || resolvedSeed.description || '',
        tmdbId: resolvedSeed.tmdbId || resolvedSeed.tmdb_id || (String(resolvedSeed.source || '').toLowerCase() === 'tmdb' ? resolvedSeed.id : null),
        type: category === 'tv' ? 'tv' : (category === 'anime' ? 'anime' : 'movie'),
        year: resolvedSeed.year || resolvedSeed.ProductionYear || String(resolvedSeed.release_date || resolvedSeed.first_air_date || '').slice(0, 4),
        searchQuery: resolvedSeed.searchQuery || title,
      };
      this.torrentSeedSelected = resolvedSeed;
      this.torrentSeedQuery = title;
      this.torrentSeedOpen = false;
      // The Watch series page can open this workspace on a specific season
      // or episode that is not downloaded yet.
      const startSeason = Math.max(1, Number(options.season || 1) || 1);
      const startEpisode = Math.max(0, Number(options.episode || 0) || 0);
      this.torrentDetailSeason = String(startSeason).padStart(2, '0');
      this.torrentDetailSeasonCount = 0;
      this.torrentDetailDownloadScope = startEpisode ? 'episode' : 'season';
      this.torrentDetailEpisode = String(startEpisode || 1).padStart(2, '0');
      this.torrentDetailSeasonEpisodes = {};
      this.torrentDetailSeasonReleasedEpisodes = {};
      this.torrentDetailLibraryEpisodes = {};
      this.torrentDetailEpisodeMetadata = {};
      this.torrentMobileEpisodeLimit = 6;
      this.mobileTorrentManualMode = false;
      this.desktopTorrentManualMode = false;
      this.torrentEpisodeOverridePending = null;
      this.torrentDuplicateEpisodeOverride = false;
      this.torrentDetailPart = 0;
      this.torrentDetectedReleaseOptions = [];
      this.manualTorrentOpen = false;
      this.manualTorrentSelectionKey = '';
      this.manualTorrentStatus = '';
      this.torrentSeasonPlan = [];
      this.torrentSeasonPlanStatus = '';
      this.torrentMediaDetailsStatus = '';
      this.torrentDuplicateStatus = '';
      this.hiddenLowQualityCount = 0;
      this.showLowQualityTorrents = false;
      this.query = this.torrentSearchQueryForMedia(item);
      // Keep the escape hatch ready with the title the user just chose. This
      // must not depend on whatever automatic release later replaces the
      // selected torrent object.
      this.manualTorrentQuery = this.torrentManualQueryWithoutYear(this.query || title);
      this.category = category;
      this.source = 'all';
      const incoming = (this.torrentSeedResults || []).map(row => ({
        title: row.title || row.label,
        category: this.torrentLooksLikeAnime(row) ? 'anime' : (String(row.type || '').toLowerCase() === 'tv' ? 'tv' : 'movies'),
        source: row.source || 'tmdb',
        posterUrl: row.posterUrl || '',
        overview: row.overview || '',
        tmdbId: row.tmdbId || row.id || null,
        type: row.type || 'movie',
        year: row.year || '',
        searchQuery: row.searchQuery || row.title || row.label,
      })).filter(row => row.title && row.title !== item.title);
      this.results = [item, ...incoming].slice(0, 12);
      this.status = `Finding torrent candidates for ${title || 'selected title'}...`;
      this.openTorrentDetail(item, options.returnSection || 'search');
      await this.loadTorrentMediaDetails(item);
      await this.resolveSelectedTorrentCandidates(item, { replaceSelected: true });
    },

    // Called from the Watch series page: download a season (or one episode)
    // that Jellyfin does not have yet, without searching for the show first.
    async torrentDownloadFromLibrary(media = {}, options = {}) {
      const season = Math.max(1, Number(options.season || 1) || 1);
      const episode = Math.max(0, Number(options.episode || 0) || 0);
      await this.openTorrentSeedDetail({
        title: media.title,
        label: media.title,
        type: 'tv',
        source: media.tmdbId ? 'tmdb' : 'jellyfin',
        tmdbId: media.tmdbId || null,
        year: media.year || '',
        posterUrl: media.posterUrl || '',
        overview: media.overview || '',
        searchQuery: media.title,
      }, { season, episode });
      if (episode) {
        this.mobileTorrentScope = 'episode';
      } else if (options.missingOnly && this.torrentMobileOwnedEpisodeCount()) {
        await this.setTorrentMobileScope('missing');
      } else {
        this.mobileTorrentScope = this.torrentDetailIsCurrentlyAiring() ? 'released' : 'season';
      }
    },

    torrentMediaKind(item = this.selectedTorrent || {}) {
      item = item || {};
      const raw = String(item.type || item.media_type || item.category || '').toLowerCase();
      if (this.torrentLooksLikeAnime(item)) return 'anime';
      if (raw.includes('anime')) return 'anime';
      if (raw.includes('tv') || raw.includes('series')) return 'tv';
      return 'movie';
    },

    torrentLooksLikeAnime(item = {}) {
      item = item || {};
      const raw = [
        item.type,
        item.media_type,
        item.category,
        item.source,
        item.reason,
        item._sectionTitle,
        item.genre,
        Array.isArray(item.genres) ? item.genres.join(' ') : item.genres,
        item.original_language,
      ].filter(Boolean).join(' ').toLowerCase();
      if (/\banime\b|nyaa|original_language.*ja/.test(raw)) return true;
      if (String(item.original_language || '').toLowerCase() === 'ja' && /animation|anime/.test(raw)) return true;
      const title = this.torrentCinemaTitle(item).toLowerCase();
      return [
        'reincarnated as a slime',
        'that time i got reincarnated',
        'frieren',
        'solo leveling',
        'jujutsu kaisen',
        'demon slayer',
        'chainsaw man',
        'spy x family',
        'one piece',
        'apothecary diaries',
        'oshi no ko',
      ].some(hint => title.includes(hint));
    },

    torrentSearchQueryForMedia(item = this.selectedTorrent || {}) {
      return this.torrentSearchQueriesForMedia(item)[0] || '';
    },

    torrentManualQueryWithoutYear(value = '') {
      return String(value || '')
        .replace(/(?:^|\s)[(\[]?(?:19|20)\d{2}[)\]]?(?=\s|$)/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    },

    torrentMediaTitleAliases(item = this.selectedTorrent || {}) {
      const arrayValues = [item.aliases, item.alternativeTitles, item.alternative_titles]
        .flatMap(value => Array.isArray(value) ? value : []);
      const canonical = String(item.mediaTitle || item.searchTitle || this.torrentCinemaTitle(item) || '')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      // TMDB keeps Japanese script as the original title, while anime torrent
      // releases commonly use romanised catalogue names.
      const sourceAliases = canonical === 'the seven deadly sins' ? ['Nanatsu no Taizai'] : [];
      const values = [
        item.mediaTitle,
        item.searchTitle,
        this.torrentCinemaTitle(item),
        item.originalTitle,
        item.original_title,
        item.originalName,
        item.original_name,
        ...arrayValues,
        ...sourceAliases,
      ];
      const seen = new Set();
      return values
        .map(value => String(value || '').replace(/\s+\(\d{4}\)\s*$/, '').trim())
        .filter(value => {
          const key = value.toLowerCase();
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
    },

    torrentTitleQueryVariants(value) {
      const title = String(value || '').replace(/\s+\(\d{4}\)\s*$/, '').trim();
      if (!title) return [];
      const spaced = title.replace(/[^a-z0-9]+/gi, ' ').replace(/\s+/g, ' ').trim();
      const joined = title
        .replace(/([a-z0-9])[-'\u2019]([a-z0-9])/gi, '$1$2')
        .replace(/[^a-z0-9]+/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return [title, spaced, joined].filter(Boolean)
        .filter((query, index, rows) => rows.findIndex(row => row.toLowerCase() === query.toLowerCase()) === index);
    },

    torrentSearchQueriesForMedia(item = this.selectedTorrent || {}) {
      const kind = this.torrentMediaKind(item);
      const year = item.year || String(item.release_date || item.first_air_date || '').slice(0, 4);
      let suffixes = [''];
      if (kind === 'tv' || kind === 'anime') {
        const seasonNumber = Math.max(1, Number(String(this.torrentDetailSeason || item.season || 1).replace(/^s/i, '')) || 1);
        const season = String(seasonNumber).padStart(2, '0');
        if (this.torrentDetailDownloadScope === 'episode') {
          const episode = String(this.torrentDetailEpisode || item.episode || 1).replace(/^e/i, '').padStart(2, '0');
          suffixes = [`S${season}E${episode}`];
        } else if (Number(this.torrentDetailPart || 0) > 0) {
          const part = Number(this.torrentDetailPart);
          suffixes = [`S${season} Part ${part}`, `Season ${seasonNumber} Part ${part}`, `Part ${part}`];
        } else {
          suffixes = [`S${season}`, `Season ${seasonNumber}`];
        }
      }
      const titles = this.torrentMediaTitleAliases(item).flatMap(title => this.torrentTitleQueryVariants(title));
      const exact = titles.flatMap(title => suffixes.map(suffix => [title, suffix || year].filter(Boolean).join(' ')));
      const broad = (kind === 'tv' || kind === 'anime') ? titles : [];
      return [...exact, ...broad]
        .filter(Boolean)
        .filter((query, index, rows) => rows.findIndex(row => row.toLowerCase() === query.toLowerCase()) === index)
        .slice(0, 8);
    },

    async setTorrentDetailScope(scope, options = {}) {
      const next = scope === 'episode' ? 'episode' : 'season';
      if (this.torrentDetailDownloadScope === next && !options.force) return;
      this.torrentDetailDownloadScope = next;
      this.torrentSeasonPlan = [];
      this.torrentSeasonPlanStatus = '';
      this.clearTorrentManualSelection();
      this.query = this.torrentSearchQueryForMedia(this.selectedTorrent || {});
      await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
    },

    async setTorrentDetailSeason(delta) {
      const current = Math.max(1, parseInt(this.torrentDetailSeason || '1', 10) || 1);
      const maxSeason = Math.max(0, parseInt(this.torrentDetailSeasonCount || '0', 10) || 0);
      const next = Math.max(1, current + Number(delta || 0));
      this.torrentDetailSeason = String(maxSeason ? Math.min(next, maxSeason) : next).padStart(2, '0');
      this.torrentDetailPart = 0;
      this.torrentSeasonPlan = [];
      this.torrentSeasonPlanStatus = '';
      this.clearTorrentManualSelection();
      this.clampTorrentDetailEpisode();
      this.query = this.torrentSearchQueryForMedia(this.selectedTorrent || {});
      await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
    },

    async setTorrentDetailEpisode(delta) {
      const current = Math.max(1, parseInt(this.torrentDetailEpisode || '1', 10) || 1);
      const maxEpisode = this.torrentDetailPlanEpisodeCount();
      const next = Math.max(1, Math.min(maxEpisode || 999, current + Number(delta || 0)));
      this.torrentDetailEpisode = String(next).padStart(2, '0');
      if (this.torrentDetailDownloadScope !== 'episode') return;
      this.clearTorrentManualSelection();
      this.query = this.torrentSearchQueryForMedia(this.selectedTorrent || {});
      await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
    },

    torrentDetailMaxEpisode() {
      const season = String(Math.max(1, parseInt(this.torrentDetailSeason || '1', 10) || 1));
      return Math.max(0, Number(this.torrentDetailSeasonEpisodes?.[season] || 0));
    },

    torrentDetailReleasedEpisodeCount() {
      const season = String(Math.max(1, parseInt(this.torrentDetailSeason || '1', 10) || 1));
      return Math.max(0, Number(this.torrentDetailSeasonReleasedEpisodes?.[season] || 0));
    },

    torrentDetailPlanEpisodeCount() {
      const total = this.torrentDetailMaxEpisode();
      const released = this.torrentDetailReleasedEpisodeCount();
      return released > 0 && (!total || released < total) ? released : total;
    },

    torrentDetailIsCurrentlyAiring() {
      const released = this.torrentDetailReleasedEpisodeCount();
      const total = this.torrentDetailMaxEpisode();
      return released > 0 && total > released;
    },

    clampTorrentDetailEpisode() {
      const maxEpisode = this.torrentDetailPlanEpisodeCount();
      if (!maxEpisode) return;
      const current = Math.max(1, parseInt(this.torrentDetailEpisode || '1', 10) || 1);
      if (current > maxEpisode) this.torrentDetailEpisode = String(maxEpisode).padStart(2, '0');
    },

    // Torrent rows and library items often arrive without a TMDB id (for
    // example a "Breaking.Bad.S01..." search result). Without one the season
    // picker only knew about the season in the release name, so look the
    // show up by its clean title instead of guessing.
    torrentCleanMediaTitle(item = {}) {
      const raw = String(item?.mediaTitle || item?.searchTitle || item?.seriesName || item?.series_name || this.torrentCinemaTitle(item) || '');
      return raw
        .replace(/[._]+/g, ' ')
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .split(/\b(?:S\d{1,2}(?:E\d{1,3})?|Season\s*\d+|Complete|(?:19|20)\d{2}|\d{3,4}p|WEB|BluRay|HDTV)\b/i)[0]
        .replace(/[-\s]+$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    },

    async resolveTorrentTmdbIdentity(item = {}, kind = this.torrentMediaKind(item)) {
      const title = this.torrentCleanMediaTitle(item);
      if (!title || title === 'Untitled') return null;
      try {
        const data = await API.torrentRecommendationSeeds(title, 6);
        const wanted = kind === 'movie' ? 'movie' : 'tv';
        const norm = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        const rows = (data.items || []).filter(row => String(row.type || '').toLowerCase() === wanted && /^\d+$/.test(String(row.tmdbId || '')));
        const year = String(item?.year || '').slice(0, 4);
        return rows.find(row => norm(row.title) === norm(title) && (!year || String(row.year) === year))
          || rows.find(row => norm(row.title) === norm(title))
          || rows[0]
          || null;
      } catch {
        return null;
      }
    },

    async loadTorrentMediaDetails(item = this.selectedTorrent || {}) {
      const kind = this.torrentMediaKind(item);
      let tmdbId = item?.tmdbId || item?.tmdb_id || item?.id || '';
      const hasTmdbIdentity = String(item?.source || '').toLowerCase() === 'tmdb' || item?.tmdbId || item?.tmdb_id;
      if (!['movie', 'tv', 'anime'].includes(kind)) return;
      if (!hasTmdbIdentity || !/^\d+$/.test(String(tmdbId || '').trim())) {
        this.torrentMediaDetailsStatus = 'Looking up the show...';
        const match = await this.resolveTorrentTmdbIdentity(item, kind);
        if (!match) {
          this.torrentMediaDetailsStatus = 'Episode information unavailable';
          return;
        }
        tmdbId = match.tmdbId;
        const selectedTitle = this.torrentCleanMediaTitle(this.selectedTorrent || {}).toLowerCase();
        if (!this.selectedTorrent || selectedTitle === this.torrentCleanMediaTitle(item).toLowerCase()) {
          this.selectedTorrent = {
            ...(this.selectedTorrent || item),
            tmdbId: match.tmdbId,
            year: (this.selectedTorrent || item).year || match.year || '',
            posterUrl: (this.selectedTorrent || item).posterUrl || match.posterUrl || '',
            overview: (this.selectedTorrent || item).overview || match.overview || '',
          };
        }
      }
      const numericTmdbId = String(tmdbId || '').trim();
      if (!/^\d+$/.test(numericTmdbId)) return;
      this.torrentMediaDetailsStatus = 'Loading media facts...';
      try {
        const data = await API.torrentMediaDetails(kind, numericTmdbId);
        const patch = {
          rating: item.rating || data.rating || '',
          runtime: item.runtime || data.runtime || '',
          genres: item.genres || data.genres || [],
          mediaStatus: data.status || '',
          episodeCount: data.episodeCount || 0,
        };
        if (kind === 'tv' || kind === 'anime') {
          this.torrentDetailSeasonEpisodes = Object.fromEntries((data.seasons || [])
            .map(season => [String(Number(season.number || 0)), Number(season.episodeCount || 0)])
            .filter(([number, count]) => Number(number) > 0 && count > 0));
          this.torrentDetailSeasonReleasedEpisodes = Object.fromEntries((data.seasons || [])
            .map(season => [String(Number(season.number || 0)), Number(season.airedEpisodeCount || 0)])
            .filter(([number, count]) => Number(number) > 0 && count > 0));
          this.torrentDetailLibraryEpisodes = data.libraryEpisodes && typeof data.libraryEpisodes === 'object'
            ? data.libraryEpisodes
            : {};
          this.torrentDetailSeasonCount = Math.max(0, Number(data.seasonCount || 0));
          const current = Math.max(1, parseInt(this.torrentDetailSeason || '1', 10) || 1);
          if (this.torrentDetailSeasonCount && current > this.torrentDetailSeasonCount) {
            this.torrentDetailSeason = String(this.torrentDetailSeasonCount).padStart(2, '0');
          }
          this.clampTorrentDetailEpisode();
          this.loadTorrentSeasonMetadata(current);
        }
        this.selectedTorrent = { ...(this.selectedTorrent || item), ...patch };
        this.torrentMediaDetailsStatus = data?.provider?.available === false ? (data.provider.message || '') : '';
      } catch (e) {
        this.torrentMediaDetailsStatus = 'Episode information unavailable';
      }
    },

    torrentCandidateScore(item, media = this.selectedTorrent || {}) {
      const haystack = String(item?.title || '').toLowerCase();
      let score = Number(item?.seeders || 0) * 10 - Number(item?.leechers || 0);
      if (this.torrentCandidateTitleMatches(item, media)) score += 500;
      if (/\b(2160p|4k|uhd)\b/i.test(haystack)) score += 90;
      if (/\b1080p\b/i.test(haystack)) score += 70;
      if (/\b720p\b/i.test(haystack)) score += 35;
      if (/\b(web[ ._-]?(dl|rip)?|hdtv)\b/i.test(haystack)) score += 45;
      if (/\b(xvid|480p|360p)\b/i.test(haystack)) score -= 80;
      if (/\b(cam|ts|telesync|hdtc)\b/i.test(haystack)) score -= 600;
      const kind = this.torrentMediaKind(media);
      const season = String(this.torrentDetailSeason || '01').padStart(2, '0');
      const episode = String(this.torrentDetailEpisode || '01').padStart(2, '0');
      const hasSeason = new RegExp(`\\bS${season}\\b`, 'i').test(haystack) || new RegExp(`\\bseason[\\s._-]*${Number(season)}\\b`, 'i').test(haystack);
      const hasRequestedEpisode = new RegExp(`\\bS${season}E${episode}\\b`, 'i').test(haystack);
      const hasEpisode = new RegExp(`\\bS${season}E\\d{1,3}\\b`, 'i').test(haystack) || /\s-\s\d{1,3}\b/.test(haystack);
      const looksSeasonPack = hasSeason && !hasEpisode;
      const looksBatch = /\b(batch|complete|season|multi|dual audio|bd|bdrip|bluray|web-dl)\b/i.test(haystack) && !hasEpisode;
      const coverage = this.torrentCandidateEpisodeCoverage(item, Number(season));
      const releasedCount = this.torrentDetailReleasedEpisodeCount();
      const requestedPart = Number(this.torrentDetailPart || 0);
      const candidatePart = this.torrentCandidatePart(item);
      const candidateSeasons = this.torrentCandidateSeasons(item);
      if (kind === 'tv' || kind === 'anime') {
        if (this.torrentDetailDownloadScope === 'episode') {
          if (hasRequestedEpisode) score += 520;
          if (hasEpisode && !hasRequestedEpisode) score -= 260;
          if (looksSeasonPack || looksBatch) score -= 180;
        } else {
          if (hasSeason) score += 180;
          if (looksSeasonPack) score += 320;
          if (looksBatch) score += 180;
          if (coverage && coverage.start <= 1) {
            score += releasedCount > 0 && coverage.end >= releasedCount ? 560 : 240;
          } else if (hasEpisode) score -= 220;
          if (candidateSeasons.length && !candidateSeasons.includes(Number(season))) score -= 520;
          if (requestedPart) score += candidatePart === requestedPart ? 650 : -500;
          else if (candidatePart) score -= 220;
        }
      }
      if (kind === 'anime') {
        if (String(item?.source || '').toLowerCase() === 'nyaa') score += 420;
        if (/\b(dual[ ._-]?audio|eng(?:lish)?[ ._-]?(?:sub|subs|subtitle|subtitles)|multi[ ._-]?sub|subsplease|erai[ ._-]?raws|ember)\b/i.test(haystack)) score += 280;
        if (/\b(raw|no[ ._-]?subs?|japanese[ ._-]?audio[ ._-]?only)\b/i.test(haystack) && !/erai[ ._-]?raws/i.test(haystack)) score -= 700;
        if (this.torrentDetailDownloadScope === 'episode') {
          if (hasRequestedEpisode) score += 260;
        } else if (looksSeasonPack || looksBatch) score += 240;
      }
      return score;
    },

    torrentCandidatePart(item) {
      const text = String(item?.torrentTitle || item?.title || '');
      const match = text.match(/\b(?:part|cour)[\s._-]*(\d{1,2})\b/i);
      return match ? Math.max(0, Number(match[1] || 0)) : 0;
    },

    torrentCandidateSeasons(item) {
      const text = String(item?.torrentTitle || item?.title || '');
      const seasons = new Set();
      const addSeasonRange = (startValue, endValue) => {
        const start = Math.max(1, Number(startValue || 0));
        const end = Math.min(99, Number(endValue || 0));
        if (!start || end < start || end - start > 20) return;
        for (let season = start; season <= end; season += 1) seasons.add(season);
      };
      for (const match of text.matchAll(/\bS(\d{1,2})(?=E\d|\b)/gi)) seasons.add(Number(match[1]));
      for (const match of text.matchAll(/\bSeason[\s._-]*(\d{1,2})\b/gi)) seasons.add(Number(match[1]));
      for (const match of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)[\s._-]+Season\b/gi)) seasons.add(Number(match[1]));
      for (const match of text.matchAll(/\bSeasons?[\s._-]*(\d{1,2})\s*(?:-|–|&|and|to)\s*(\d{1,2})\b/gi)) addSeasonRange(match[1], match[2]);
      for (const match of text.matchAll(/\bS(\d{1,2})\s*(?:-|–|&|and|to)\s*S?(\d{1,2})\b/gi)) addSeasonRange(match[1], match[2]);
      return [...seasons].filter(Boolean).sort((a, b) => a - b);
    },

    torrentCandidateEpisodeCoverage(item, season = Number(this.torrentDetailSeason || 1)) {
      const text = String(item?.torrentTitle || item?.title || '').replace(/[._]+/g, ' ');
      const padded = String(Math.max(1, Number(season || 1))).padStart(2, '0');
      const seasonRange = text.match(new RegExp(`\\bS${padded}E(\\d{1,3})\\s*(?:-|–|~|to)\\s*(?:S${padded})?E?(\\d{1,3})\\b`, 'i'));
      const episodeRange = text.match(/\b(?:episodes?|eps?)[\s._-]*(\d{1,3})\s*(?:-|–|~|to)\s*(\d{1,3})\b/i);
      const animeBatch = /\b(batch|complete|season|cour|part)\b/i.test(text)
        ? text.match(/(?:^|[\s\[])0*(\d{1,3})\s*(?:-|–|~)\s*0*(\d{1,3})(?=[\s\]])/i)
        : null;
      const match = seasonRange || episodeRange || animeBatch;
      if (!match) return null;
      const start = Number(match[1] || 0);
      const end = Number(match[2] || 0);
      if (!start || end < start || end > 999) return null;
      return { start, end };
    },

    torrentReleaseChoices() {
      const current = Math.max(1, Number(this.torrentDetailSeason || 1));
      const official = Math.max(0, Number(this.torrentDetailSeasonCount || 0));
      const maxSeason = official || current;
      const choices = Array.from({ length: maxSeason }, (_, index) => ({
        key: `s:${index + 1}`,
        season: index + 1,
        part: 0,
        label: `Season ${index + 1}`,
      }));
      for (const option of this.torrentDetectedReleaseOptions || []) {
        if (!option.part || option.season > maxSeason || choices.some(choice => choice.key === option.key)) continue;
        choices.push(option);
      }
      return choices.sort((a, b) => a.season - b.season || a.part - b.part);
    },

    torrentSelectedReleaseKey() {
      const season = Math.max(1, Number(this.torrentDetailSeason || 1));
      const part = Math.max(0, Number(this.torrentDetailPart || 0));
      return part ? `s:${season}:p:${part}` : `s:${season}`;
    },

    async selectTorrentDetailRelease(key) {
      const match = String(key || '').match(/^s:(\d+)(?::p:(\d+))?$/);
      if (!match || this.alternativesLoading) return;
      this.torrentDetailSeason = String(Math.max(1, Number(match[1] || 1))).padStart(2, '0');
      this.torrentDetailPart = Math.max(0, Number(match[2] || 0));
      this.torrentDetailEpisode = '01';
      this.torrentSeasonPlan = [];
      this.torrentSeasonPlanStatus = '';
      this.clearTorrentManualSelection();
      this.query = this.torrentSearchQueryForMedia(this.selectedTorrent || {});
      await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
    },

    updateTorrentDetectedReleaseOptions(rows = []) {
      const options = new Map((this.torrentDetectedReleaseOptions || []).map(option => [option.key, option]));
      for (const item of rows || []) {
        const seasons = new Set(this.torrentCandidateSeasons(item));
        const part = this.torrentCandidatePart(item);
        if (!seasons.size && part) {
          const knownSeasonCount = Math.max(0, Number(this.torrentDetailSeasonCount || 0));
          const inferredSeason = part > 1 && knownSeasonCount >= part
            ? part
            : Math.max(1, Number(this.torrentDetailSeason || 1));
          seasons.add(inferredSeason);
        }
        for (const season of seasons) {
          const official = Math.max(0, Number(this.torrentDetailSeasonCount || 0));
          if (!season || (official && season > official)) continue;
          const seasonKey = `s:${season}`;
          if (!options.has(seasonKey)) options.set(seasonKey, { key: seasonKey, season, part: 0, label: `Season ${season} · found in releases` });
          if (part) {
            const partKey = `s:${season}:p:${part}`;
            options.set(partKey, {
              key: partKey,
              season,
              part,
              label: `Season ${season} (release title: Part ${part})`,
            });
          }
        }
      }
      this.torrentDetectedReleaseOptions = [...options.values()];
    },

    bestTorrentCandidate(rows, media = this.selectedTorrent || {}) {
      return (rows || [])
        .filter(item => this.hasValidMagnet(item) && Number(item?.seeders || 0) > 0)
        .filter(item => this.torrentCandidateTitleMatches(item, media))
        .filter(item => !this.torrentCandidateConflictsMediaKind(item, media))
        .filter(item => this.torrentDetailDownloadScope !== 'episode'
          || this.torrentEpisodeCandidateMatches(item, Number(this.torrentDetailSeason || 1), Number(this.torrentDetailEpisode || 1)))
        .sort((a, b) => this.torrentCandidateScore(b, media) - this.torrentCandidateScore(a, media))[0] || null;
    },

    torrentCandidateConflictsMediaKind(item, media = this.selectedTorrent || {}) {
      const kind = this.torrentMediaKind(media);
      if (kind !== 'tv' && kind !== 'anime') return false;
      const release = String(item?.torrentTitle || item?.title || '').toLowerCase();
      const selectedTitle = this.torrentCinemaTitle(media).toLowerCase();
      const movieOnly = /\b(movie|feature[ ._-]?film|ova|oad|special|cursed by light|prisoners of the sky|grudge of edinburgh)\b/i;
      if (!movieOnly.test(release) || movieOnly.test(selectedTitle)) return false;
      const episodic = /\bS\d{1,2}(?:E\d{1,3})?\b|\bseason[ ._-]*\d{1,2}\b|\b(?:batch|complete series|complete season|episodes?|eps?)[ ._-]*\d/i;
      return !episodic.test(release);
    },

    torrentCandidateTitleMatches(item, media = this.selectedTorrent || {}) {
      const normalize = value => String(value || '')
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/\s+\(\d{4}\)\s*$/, '')
        .replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const candidate = normalize(item?.title || item?.torrentTitle || '');
      const candidateTokens = candidate.split(' ').filter(Boolean);
      if (!candidateTokens.length) return false;
      return this.torrentMediaTitleAliases(media).some(alias => {
        const wanted = normalize(alias);
        if (!wanted) return false;
        if (` ${candidate} `.includes(` ${wanted} `)) return true;

        // Torrent releases frequently merge words split by punctuation in
        // catalogue titles ("In-Between" -> "Inbetween"). Compare complete
        // token sequences so short prefixes cannot create fuzzy false matches.
        const fingerprint = wanted.replace(/\s/g, '');
        if (fingerprint.length < 7 || !wanted.includes(' ')) return false;
        for (let start = 0; start < candidateTokens.length; start += 1) {
          let joined = '';
          for (let index = start; index < candidateTokens.length && joined.length < fingerprint.length; index += 1) {
            joined += candidateTokens[index];
            if (!fingerprint.startsWith(joined)) break;
            if (joined === fingerprint) return true;
          }
        }
        return false;
      });
    },

    torrentEpisodeCandidateMatches(item, season, episode) {
      const wantedSeason = Number(season);
      const wantedEpisode = Number(episode);
      const releaseNames = [item?.torrentTitle, item?.releaseTitle, item?.name, item?.title]
        .map(value => String(value || '').trim())
        .filter((value, index, values) => value && values.indexOf(value) === index);
      const explicitEpisodes = new Set();

      for (const raw of releaseNames) {
        const text = raw.replace(/[._-]+/g, ' ');
        for (const match of text.matchAll(/\bS(\d{1,2})\s*E(\d{1,3})\b/gi)) {
          explicitEpisodes.add(`${Number(match[1])}:${Number(match[2])}`);
        }
        for (const match of text.matchAll(/\b(\d{1,2})x(\d{1,3})\b/gi)) {
          explicitEpisodes.add(`${Number(match[1])}:${Number(match[2])}`);
        }
      }

      // An episode download must not silently accept a pack or range, even if
      // its first episode happens to match the requested one.
      const coverage = this.torrentCandidateEpisodeCoverage(item, wantedSeason);
      if (coverage && coverage.start !== coverage.end) return false;
      if (explicitEpisodes.size) {
        return explicitEpisodes.size === 1
          && explicitEpisodes.has(`${wantedSeason}:${wantedEpisode}`);
      }

      for (const raw of releaseNames) {
        const animeNumber = raw.match(/\s-\s0*(\d{1,3})(?:v\d+)?\b/i);
        if (animeNumber) return wantedSeason === 1 && Number(animeNumber[1]) === wantedEpisode;
      }
      return false;
    },

    torrentSeasonPlanReady() {
      const expected = this.torrentMobileMissingPlanActive()
        ? this.torrentMobileMissingEpisodeNumbers().length
        : this.torrentDetailPlanEpisodeCount();
      return expected > 0
        && this.torrentSeasonPlan.length === expected
        && this.torrentSeasonPlan.some(row => !row.queued)
        && this.torrentSeasonPlan.every(row => row.candidate && Number(row.candidate.seeders || 0) > 0);
    },

    async buildTorrentSeasonPlan() {
      if (this.torrentSeasonPlanLoading) return false;
      const media = this.selectedTorrent || {};
      const episodeNumbers = this.torrentMobileMissingPlanActive()
        ? this.torrentMobileMissingEpisodeNumbers()
        : Array.from({ length: this.torrentDetailPlanEpisodeCount() }, (_, index) => index + 1);
      const expected = episodeNumbers.length;
      if (!expected) {
        this.torrentSeasonPlanStatus = this.torrentMobileMissingPlanActive()
          ? 'Every released episode in this season is already in Jellyfin.'
          : 'Episode count is unavailable, so PiMedia cannot verify complete season coverage.';
        return false;
      }
      const title = (media.mediaTitle || media.searchTitle || this.torrentCinemaTitle(media)).replace(/\s+\(\d{4}\)\s*$/, '').trim();
      const season = Math.max(1, Number(this.torrentDetailSeason || 1));
      const kind = this.torrentMediaKind(media);
      const category = this.normalizeSearchCategory(kind === 'movie' ? 'movies' : kind);
      const metadata = {
        mediaTitle: title,
        searchTitle: title,
        posterUrl: this.torrentCinemaPoster(media) || this.torrentCinemaPosterSvg(title),
        overview: media.overview || media.description || '',
        tmdbId: media.tmdbId || media.tmdb_id || media.id || '',
        type: kind,
        year: media.year || String(media.release_date || media.first_air_date || '').slice(0, 4),
        category,
      };
      this.torrentSeasonPlanLoading = true;
      this.torrentSeasonPlan = episodeNumbers.map(episode => ({ episode, candidate: null, loading: true }));
      this.torrentSeasonPlanStatus = this.torrentDetailIsCurrentlyAiring()
        ? `Checking all ${expected} episodes released so far...`
        : `Checking ${expected} episodes for exact, seeded matches...`;
      let cursor = 0;
      const findEpisode = async episode => {
        const code = `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
        try {
          const data = await API.torrentSearch(`${title} ${code}`, 'all', category, 1);
          const candidates = (data.results || [])
            .filter(item => this.hasValidMagnet(item))
            .filter(item => Number(item?.seeders || 0) > 0)
            .filter(item => this.torrentCandidateTitleMatches(item, metadata))
            .filter(item => this.torrentEpisodeCandidateMatches(item, season, episode))
            .filter(item => !/\b(cam|ts|telesync|hdtc)\b/i.test(String(item.title || '')))
            .sort((a, b) => this.torrentCandidateScore(b, metadata) - this.torrentCandidateScore(a, metadata));
          const best = candidates[0] || null;
          const planIndex = this.torrentSeasonPlan.findIndex(row => Number(row.episode) === Number(episode));
          this.torrentSeasonPlan[planIndex] = {
            episode,
            candidate: best ? {
              ...metadata,
              ...best,
              torrentTitle: best.title,
              title: metadata.mediaTitle,
              season,
              episode,
              fallbackCandidates: candidates.slice(1, 5).map(row => ({
                magnet: row.magnet,
                title: row.title,
                source: row.source || '',
                seeders: Number(row.seeders || 0),
              })),
            } : null,
            loading: false,
          };
        } catch (error) {
          const planIndex = this.torrentSeasonPlan.findIndex(row => Number(row.episode) === Number(episode));
          this.torrentSeasonPlan[planIndex] = { episode, candidate: null, loading: false, error: error.message || 'Search failed' };
        }
        this.torrentSeasonPlan = [...this.torrentSeasonPlan];
      };
      const worker = async () => {
        while (cursor < episodeNumbers.length) {
          const episode = episodeNumbers[cursor++];
          await findEpisode(episode);
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, expected) }, worker));
      const found = this.torrentSeasonPlan.filter(row => row.candidate).length;
      this.torrentSeasonPlanStatus = found === expected
        ? (this.torrentDetailIsCurrentlyAiring()
            ? `Matched all ${expected} episodes released so far. Future episodes will not block this download.`
            : `Matched all ${expected} exact episodes with source-reported seeders. Review the choices, then queue the season once.`)
        : `Matched ${found} of ${expected} released episodes with reported seeders. Missing episodes were not queued.`;
      this.torrentSeasonPlanLoading = false;
      return this.torrentSeasonPlanReady();
    },

    async queueTorrentSeasonPlan() {
      if (!this.torrentSeasonPlanReady() || this.torrentSeasonPlanQueuing) return;
      const media = this.selectedTorrent || {};
      const duplicateAllowed = await this.ensureTorrentDuplicateAllowed(media);
      if (!duplicateAllowed) {
        Alpine.store('app').toast(this.torrentDuplicateStatus || 'This season is already in Jellyfin.', 'bad', 7000);
        return;
      }
      this.torrentSeasonPlanQueuing = true;
      let queued = 0;
      let alreadyOwned = 0;
      try {
        const profile = this.downloadRules.auto_profile ? this.profileForItem(media) : null;
        for (const row of this.torrentSeasonPlan) {
          if (row.queued) continue;
          const item = row.candidate;
          const season = Number(item.season || this.torrentDetailSeason || 1);
          const episode = Number(row.episode);
          try {
            await API.torrentDownload(item.magnet, `${item.mediaTitle} S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`, item.category, {
              ...(profile ? { profile_id: profile.id } : {}),
              media_title: item.mediaTitle,
              media_year: item.year || '',
              media_cover_url: this.torrentHistoryRealCover(media.posterUrl) || this.torrentHistoryRealCover(item.posterUrl),
              media_type: item.type,
              season,
              episode,
              fallback_candidates: item.fallbackCandidates || [],
            });
          } catch (error) {
            if (error?.status === 409 && /already in jellyfin/i.test(String(error.message || ''))) {
              row.queued = true;
              row.alreadyInLibrary = true;
              alreadyOwned += 1;
              this.torrentSeasonPlan = [...this.torrentSeasonPlan];
              continue;
            }
            throw error;
          }
          row.queued = true;
          queued += 1;
          const totalQueued = this.torrentSeasonPlan.filter(planRow => planRow.queued).length;
          this.torrentSeasonPlanStatus = `Queued ${totalQueued} of ${this.torrentSeasonPlan.length} episodes...`;
          this.torrentSeasonPlan = [...this.torrentSeasonPlan];
        }
        const totalQueued = this.torrentSeasonPlan.filter(row => row.queued).length;
        this.torrentSeasonPlanStatus = alreadyOwned
          ? `Queued ${queued} missing episode${queued === 1 ? '' : 's'}; skipped ${alreadyOwned} already in Jellyfin.`
          : `Season queued: ${totalQueued} exact episode torrents with source-reported seeders.`;
        Alpine.store('app').toast(alreadyOwned ? `Queued ${queued}; skipped ${alreadyOwned} already saved` : `Queued all ${totalQueued} episodes`, 'ok', 4500);
        await Alpine.store('queue').poll?.();
        if (queued > 0) this.torrentMobileShowQueue();
        return queued > 0;
      } catch (error) {
        this.torrentSeasonPlanStatus = `Queued ${queued} episodes before the request failed: ${error.message || 'unknown error'}`;
        Alpine.store('app').toast(this.torrentSeasonPlanStatus, 'bad', 8000);
        return false;
      } finally {
        this.torrentSeasonPlanQueuing = false;
      }
    },

    torrentIsBelow1080p(item) {
      const text = String(item?.torrentTitle || item?.title || item?.name || '').toLowerCase();
      if (/\b(2160p|4k|uhd|1080p)\b/.test(text)) return false;
      if (/\b(720p|576p|540p|480p|360p|cam|camrip|hdcam|ts|telesync|hdtc)\b/.test(text)) return true;
      return false;
    },

    visibleTorrentCandidates(rows = [], updateHiddenCount = true) {
      const items = (rows || []).filter(Boolean);
      if (updateHiddenCount) this.hiddenLowQualityCount = this.showLowQualityTorrents ? 0 : items.filter(item => this.torrentIsBelow1080p(item)).length;
      return this.showLowQualityTorrents ? items : items.filter(item => !this.torrentIsBelow1080p(item));
    },

    async resolveSelectedTorrentCandidates(media = this.selectedTorrent || {}, options = {}) {
      const queries = this.torrentSearchQueriesForMedia(media);
      const q = queries[0] || '';
      if (!q || this.alternativesLoading) return;
      const kind = this.torrentMediaKind(media);
      this.query = q;
      this.category = this.normalizeSearchCategory(kind === 'movie' ? 'movies' : kind);
      this.source = 'all';
      this.alternativesLoading = true;
      this.status = `Searching torrent sources for ${q}...`;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, 1);
        let fetched = data.results || [];
        let best = this.bestTorrentCandidate(this.visibleTorrentCandidates(fetched, false), media);
        if (!best && queries.length > 1) {
          this.status = `Checking alternate title spellings for ${this.torrentCinemaTitle(media)}...`;
          const fallbackBatches = await Promise.all(queries.slice(1).map(query =>
            API.torrentSearch(query, 'all', this.category, 1).catch(() => ({ results: [] }))));
          fetched = [...fetched, ...fallbackBatches.flatMap(batch => batch.results || [])];
          best = this.bestTorrentCandidate(this.visibleTorrentCandidates(fetched, false), media);
        }
        if (!best) {
          this.status = `Fast sources had no confident match. Searching every provider for ${this.torrentCinemaTitle(media)}...`;
          const deepBatches = await Promise.all(queries.slice(0, 2).map(query =>
            API.torrentSearch(query, 'all', this.category, 1, { deep: true }).catch(() => ({ results: [] }))));
          fetched = [...fetched, ...deepBatches.flatMap(batch => batch.results || [])];
          best = this.bestTorrentCandidate(this.visibleTorrentCandidates(fetched, false), media);
        }
        if (kind === 'anime') {
          const title = this.torrentCinemaTitle(media).replace(/\s+\(\d{4}\)\s*$/, '').trim();
          const seasonNumber = parseInt(this.torrentDetailSeason || media.season || '1', 10) || 1;
          const extraQueries = [
            `${title} Season ${seasonNumber}`,
            title,
          ].filter(Boolean).filter((value, index, arr) => arr.indexOf(value) === index && value !== q);
          for (const extraQuery of extraQueries) {
            const extra = await API.torrentSearch(extraQuery, 'all', 'anime', 1).catch(() => ({ results: [] }));
            fetched = [...fetched, ...(extra.results || [])];
          }
        }
        this.updateTorrentDetectedReleaseOptions(fetched);
        const visibleFetched = this.visibleTorrentCandidates(fetched);
        best = this.bestTorrentCandidate(visibleFetched, media);
        const factsSource = this.selectedTorrent || media;
        const metadata = {
          mediaTitle: this.torrentCinemaTitle(media),
          searchTitle: media.searchTitle || media.mediaTitle || this.torrentCinemaTitle(media),
          posterUrl: this.torrentCinemaPoster(media) || this.torrentCinemaPosterSvg(this.torrentCinemaTitle(media)),
          overview: media.overview || media.description || '',
          tmdbId: media.tmdbId || media.tmdb_id || factsSource.tmdbId || factsSource.tmdb_id || media.id || '',
          type: kind,
          year: media.year || String(media.release_date || media.first_air_date || '').slice(0, 4),
          category: this.normalizeSearchCategory(kind === 'movie' ? 'movies' : kind),
          rating: factsSource.rating || factsSource.imdbRating || media.rating || media.imdbRating || '',
          runtime: factsSource.runtime || factsSource.runTime || media.runtime || media.runTime || '',
          genres: factsSource.genres || factsSource.genre || media.genres || media.genre || [],
          mediaStatus: factsSource.mediaStatus || media.mediaStatus || '',
          episodeCount: factsSource.episodeCount || media.episodeCount || 0,
        };
        const selected = best
          ? { ...metadata, ...best, mediaTitle: metadata.mediaTitle, searchTitle: metadata.searchTitle, posterUrl: metadata.posterUrl, overview: metadata.overview, tmdbId: metadata.tmdbId, type: metadata.type, category: metadata.category, torrentTitle: best.title, title: metadata.mediaTitle }
          : { ...media, ...metadata, title: metadata.mediaTitle };
        const seen = new Set();
        const pinned = this.manualTorrentSelectionKey && this.hasValidMagnet(this.selectedTorrent || {})
          ? this.selectedTorrent
          : null;
        this.results = [pinned, selected, ...visibleFetched, ...(this.results || [])]
          .filter(Boolean)
          .filter(item => {
            const key = this.dlKey(item);
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        if (!pinned && (options.replaceSelected || !this.hasValidMagnet(this.selectedTorrent))) this.selectedTorrent = selected;
        this.status = best
          ? `Recommended torrent selected: ${best.title || q}`
          : (this.hiddenLowQualityCount
              ? `No 1080p or better torrent found for ${q}. Lower quality results are hidden.`
              : `No seeded torrent found for ${q}. If this was just released, torrent sources may not have a good copy yet.`);
      } catch (e) {
        this.status = e.message || 'Could not search torrent sources';
      } finally {
        this.alternativesLoading = false;
      }
    },

    selectedTorrentProfile() {
      return this.profileForItem(this.selectedTorrent || {});
    },

    selectedTorrentFacts() {
      const item = this.selectedTorrent || {};
      const kind = this.torrentMediaKind(item);
      if (['movie', 'tv', 'anime'].includes(kind)) {
        const rating = item.imdbRating || item.rating || '';
        const runtime = item.runtime || item.runTime || '';
        const genres = Array.isArray(item.genres) ? item.genres.join(', ') : (item.genres || item.genre || '');
        return [
          { label: 'Rating', value: rating ? `${String(rating).replace(/\s*\/\s*10$/, '')} / 10` : (this.torrentMediaDetailsStatus ? 'Loading…' : 'Not rated') },
          { label: 'Runtime', value: runtime ? String(runtime).replace(/\s*minutes?$/i, ' min') : (this.torrentMediaDetailsStatus ? 'Loading…' : 'Unknown') },
          { label: 'Genres', value: genres || (kind === 'anime' ? 'Anime' : (kind === 'tv' ? 'TV series' : 'Movie')) },
          { label: 'Released', value: item.year || String(item.release_date || item.first_air_date || '').slice(0, 4) || 'Unknown' },
          { label: 'Status', value: item.mediaStatus || (kind === 'movie' ? 'Released' : (this.torrentDetailIsCurrentlyAiring() ? 'Currently airing' : 'Series')) },
          { label: kind === 'movie' ? 'Quality' : 'Episodes', value: kind === 'movie' ? (this.torrentQualityBadges(item)[0]?.label || 'Source dependent') : (item.episodeCount ? String(item.episodeCount) : (this.torrentDetailMaxEpisode() ? `${this.torrentDetailMaxEpisode()} in Season ${Number(this.torrentDetailSeason || 1)}` : 'Checking…')) },
          { label: 'Torrent size', value: item.size_bytes ? fmtBytes(item.size_bytes) : 'Choose a source' },
          { label: 'Seeders', value: item.seeders != null ? String(item.seeders) : 'Choose a source' },
        ];
      }
      return [
        { label: 'Source', value: this.sourceLabel(item.source || '') || 'Unknown' },
        { label: 'Category', value: item.category || 'Torrent' },
        { label: 'Size', value: item.size_bytes ? fmtBytes(item.size_bytes) : 'Unknown' },
        { label: 'Seeders', value: item.seeders != null ? String(item.seeders) : 'Unknown' },
      ].filter(row => row.value);
    },

    duplicateCheckTitles(item = this.selectedTorrent || {}) {
      const title = (item.mediaTitle || item.searchTitle || this.torrentCinemaTitle(item) || item.title || '').replace(/\s+\(\d{4}\)\s*$/, '').trim();
      const year = item.year || String(item.release_date || item.first_air_date || '').slice(0, 4);
      return [year ? `${title} ${year}` : '', title].filter(Boolean);
    },

    async ensureTorrentDuplicateAllowed(item = this.selectedTorrent || {}) {
      const kind = this.torrentMediaKind(item);
      if (!['movie', 'tv', 'anime'].includes(kind)) return true;
      const season = Math.max(0, parseInt(this.torrentDetailSeason || item.season || '0', 10) || 0);
      const episode = Math.max(0, parseInt(this.torrentDetailEpisode || item.episode || '0', 10) || 0);
      if ((kind === 'tv' || kind === 'anime') && this.torrentDetailDownloadScope === 'episode'
          && season > 0 && episode > 0 && this.torrentDuplicateEpisodeOverride) return true;
      if ((kind === 'tv' || kind === 'anime') && season > 0) return true;
      const titles = this.duplicateCheckTitles(item);
      if (!titles.length) return true;
      this.torrentDuplicateLoading = true;
      this.torrentDuplicateStatus = '';
      try {
        const data = await API.jellyfinCheckTitles(titles);
        const matches = data?.matches || {};
        const duplicate = titles.find(title => matches[title]);
        if (duplicate) {
          this.torrentDuplicateStatus = `${titles[titles.length - 1]} is already in Jellyfin, so it will not be queued again.`;
          return false;
        }
        return true;
      } catch (e) {
        return true;
      } finally {
        this.torrentDuplicateLoading = false;
      }
    },

    torrentCandidateRows() {
      const key = this.dlKey(this.selectedTorrent || {});
      const seen = new Set();
      const rows = [];
      for (const [index, item] of this.visibleTorrentCandidates(this.results || [], false).entries()) {
        const itemKey = this.dlKey(item);
        if (!itemKey || itemKey === key) continue;
        const unique = this.torrentCandidateKey(item, index);
        if (!unique || seen.has(unique)) continue;
        seen.add(unique);
        rows.push({ ...item, _candidateKey: unique });
        if (rows.length >= 5) break;
      }
      return rows;
    },

    torrentCandidateKey(item, index = 0) {
      const raw = [
        item?.info_hash,
        item?.magnet,
        item?.source,
        item?.title,
        item?.size_bytes,
        item?.seeders,
        item?.leechers,
        item?.url,
        item?.download_url,
        index,
      ].filter(value => value !== undefined && value !== null && value !== '').join('|');
      if (!raw) return `candidate-${index}`;
      let hash = 0;
      for (let i = 0; i < raw.length; i += 1) hash = ((hash << 5) - hash + raw.charCodeAt(i)) | 0;
      return `${item?.source || 'torrent'}-${Math.abs(hash).toString(36)}-${index}`;
    },

    async runCinemaSearch() {
      this.setCinemaSection('discover');
      this.setSection('search');
      this.torrentSeedOpen = false;
      await this.search();
    },

    torrentCinemaReadyItems(limit = 8) {
      const rows = Alpine.store('queue')?.torrentItems || [];
      const ready = rows.filter(item => {
        if (!this.torrentCinemaOwnsItem(item)) return false;
        const status = String(item?.status || '').toLowerCase();
        const lifecycle = String(item?.lifecycle_status || '').toLowerCase();
        const group = String(item?.queue_group || '').toLowerCase();
        return group === 'ready' || ['ready', 'ready_for_review', 'staging_missing'].includes(status) || lifecycle === 'ready_for_review';
      });
      return limit > 0 ? ready.slice(0, limit) : ready;
    },

    torrentCinemaActiveItems() {
      const rows = Alpine.store('queue')?.torrentItems || [];
      return rows.filter(item => {
        if (!this.torrentCinemaOwnsItem(item)) return false;
        const status = String(item?.status || '').toLowerCase();
        const lifecycle = String(item?.lifecycle_status || '').toLowerCase();
        const group = String(item?.queue_group || '').toLowerCase();
        if (group === 'ready' || ['ready', 'ready_for_review', 'staging_missing', 'moved', 'completed', 'done', 'failed'].includes(status)) return false;
        if (['ready_for_review', 'moved', 'failed'].includes(lifecycle)) return false;
        return true;
      });
    },

    torrentCinemaFailedItems() {
      const rows = Alpine.store('queue')?.torrentItems || [];
      return rows.filter(item => this.torrentCinemaOwnsItem(item)
        && !item?.archived
        && !item?.archived_at
        && (String(item?.queue_group || '').toLowerCase() === 'failed'
          || String(item?.status || '').toLowerCase() === 'failed'));
    },

    torrentAutomationNotices() {
      const notices = Alpine.store('queue')?.torrentAutomationNotices || [];
      return notices.filter(item => this.torrentCinemaOwnsItem(item));
    },

    torrentMobileTransferItems() {
      return [...this.torrentCinemaActiveItems(), ...this.torrentCinemaFailedItems()];
    },

    torrentCinemaOwnsItem(item) {
      const category = String(item?.category || '').toLowerCase();
      return item?.workflow_owner !== 'books'
        && !['book', 'books', 'ebook', 'ebooks', 'audiobook', 'audiobooks'].includes(category);
    },

    torrentCinemaQueueMeta(item) {
      return [
        item?.category,
        item?.status_label || item?.ui_state_label || item?.status,
        item?.progress != null ? this.torrentProgressLabel(item.progress) : '',
        item?.size_bytes ? fmtBytes(item.size_bytes) : '',
      ].filter(Boolean).join(' · ');
    },

    torrentProgressLabel(value) {
      const progress = Math.max(0, Math.min(100, Number(value || 0)));
      if (progress > 99 && progress < 100) return `${Math.floor(progress * 10) / 10}%`;
      return `${Math.round(progress)}%`;
    },

    torrentCinemaQueueSpeedLabel() {
      const health = Alpine.store('queue')?.torrentHealth || {};
      const kib = Number(health.download_rate_kib || 0);
      if (kib > 0) return `${this.fmtSize(kib * 1024)}/s`;
      return health.speed || '0 B/s';
    },

    torrentCinemaQueueDetailItem() {
      const rows = this.torrentCinemaActiveItems();
      if (!rows.length) return null;
      return rows.find(item => String(item.id) === String(this.cinemaQueueSelectedId || '')) || rows[0];
    },

    torrentCinemaQueueCanKickstart(item) {
      const status = String(item?.status || '').toLowerCase();
      const action = String(item?.primary_action || '').toLowerCase();
      const progress = Number(item?.progress || 0);
      const detail = [item?.status_message, item?.health_detail, item?.diagnostic].filter(Boolean).join(' ').toLowerCase();
      if (action === 'resume' || action === 'retry') return true;
      if (['paused', 'stalled', 'stopped'].includes(status)) return true;
      if (status === 'queued' && progress <= 1 && /metadata|peer|transmission|stopped|paused/.test(detail)) return true;
      return false;
    },

    torrentCinemaQueueIssueTitle(item = this.torrentCinemaQueueDetailItem()) {
      if (!item) return 'Queue looks healthy';
      return item.status_label || item.ui_state_label || item.status_message || item.status || 'Queue update';
    },

    torrentCinemaQueueIssueText(item = this.torrentCinemaQueueDetailItem()) {
      if (!item) return 'New downloads appear here while Transmission starts and PiMedia prepares the import.';
      return item.health_detail || item.status_message || item.diagnostic || 'PiMedia is waiting for Transmission to report progress.';
    },

    torrentCinemaQueueFixText(item = this.torrentCinemaQueueDetailItem()) {
      if (!item) return '';
      if (this.torrentCinemaQueueCanKickstart(item)) {
        return 'PiMedia can ask Transmission to resume this torrent again. If it stays at 0%, the magnet or peers are likely weak, so try Retry or choose another source.';
      }
      return 'If progress stays flat for several minutes, open the full Queue for retry and diagnostics.';
    },

	    openTorrentCinemaQueueItem(item, status = '') {
	      this.focusTorrentCinemaQueue({ id: item?.id || '', status });
	    },

	    focusTorrentCinemaQueue(detail = {}) {
	      this.cinemaQueueSelectedId = String(detail.id || '');
	      this.setCinemaSection('queue');
	      Alpine.nextTick(() => {
	        const target = this.cinemaQueueSelectedId
	          ? document.querySelector(`.torrentCinemaActiveQueuePanel .queueRow.active`)
	          : document.querySelector('.torrentCinemaActiveQueuePanel');
	        target?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
	      });
	    },

    ensureJellyfinImageCookie() {
      const token = localStorage.getItem('hl_token') || '';
      if (!token) return;
      document.cookie = `hl_image_token=${encodeURIComponent(token)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/jellyfin/items`;
    },

    torrentCinemaPoster(item) {
      if (!item) return '';
      const direct = item.posterUrl || item.poster_url || item.coverUrl || item.cover_url || item.image || item.thumbnail || item.primary_image || item.primaryImage || '';
      if (direct) {
        try {
          const url = new URL(direct, window.location.origin);
          const match = url.pathname.match(/^\/Items\/([^/]+)\/Images\/Primary\/?$/i);
          if (match) {
            const tag = url.searchParams.get('tag') || '';
            this.ensureJellyfinImageCookie();
            return `/api/v1/jellyfin/items/${encodeURIComponent(match[1])}/image${tag ? `?tag=${encodeURIComponent(tag)}` : ''}`;
          }
          if (url.origin === window.location.origin && url.pathname.includes('/api/v1/jellyfin/items/')) this.ensureJellyfinImageCookie();
        } catch {}
        return direct;
      }
      const hasJellyfinImage = item.ImageTags?.Primary || item.PrimaryImageTag || item.primaryImageTag || item.Id;
      const id = item.Id || (hasJellyfinImage ? item.id : '');
      const tag = item.ImageTags?.Primary || item.PrimaryImageTag || item.primaryImageTag || '';
      if (id) {
        const q = tag ? `?tag=${encodeURIComponent(tag)}` : '';
        this.ensureJellyfinImageCookie();
        return `/api/v1/jellyfin/items/${encodeURIComponent(id)}/image${q}`;
      }
      return '';
    },

    torrentCinemaTitle(item) {
      return item?.title || item?.Name || item?.name || item?.seriesName || item?.series_name || item?.label || 'Untitled';
    },

    torrentCinemaSubtitle(item) {
      const type = item?.type || item?.Type || item?.media_type || item?.category || item?.collectionType || '';
      const year = item?.year || item?.ProductionYear || item?.productionYear || String(item?.release_date || item?.first_air_date || '').slice(0, 4);
      const rating = item?.rating ? `TMDB ${item.rating}` : '';
      return [item?.matchReason || '', type ? (String(type).toLowerCase() === 'tv' ? 'TV' : String(type).replace(/_/g, ' ')) : '', year, rating].filter(Boolean).join(' · ') || 'PiMedia';
    },

    torrentCinemaRecentItems(limit = 12) {
      const source = (this.recentlyAdded || []).length ? this.recentlyAdded : this.torrentCinemaFallbackRail('jellyfin');
      return source.slice(0, limit).map((item, index) => {
        const title = this.torrentCinemaTitle(item);
        const fallbackPosterUrl = this.torrentCinemaPosterSvg(title, '#294f7a', '#d58442');
        return {
          ...item,
          id: item.id || item.Id || item.title || item.Name,
          title,
          posterUrl: this.torrentCinemaPoster(item) || item.posterUrl || fallbackPosterUrl,
          fallbackPosterUrl,
          subtitle: this.torrentCinemaSubtitle(item),
          overview: item.overview || item.Overview || item.description || '',
          searchQuery: item.searchQuery || title,
          type: String(item.type || item.Type || item.media_type || item.category || '').toLowerCase().includes('series') ? 'tv' : (item.type || item.Type || item.media_type || 'movie'),
          _key: `recent-${item.id || item.Id || item.title || item.Name || 'item'}-${index}`,
        };
      });
    },

    torrentCinemaRecommendationItems(kind = 'movie', limit = 12) {
      const target = String(kind || '').toLowerCase();
      const sections = this.torrentRecommendations || [];
      const rows = sections.flatMap(section => (section.items || []).map(item => ({ ...item, _sectionTitle: section.title || '' })));
      const filtered = rows.filter(item => {
        const type = String(item.type || item.media_type || item.category || '').toLowerCase();
        const haystack = [item.title, item.reason, item._sectionTitle, item.genre, item.genres].filter(Boolean).join(' ').toLowerCase();
        if (target === 'tv') return type === 'tv' || type === 'series' || haystack.includes(' tv') || haystack.includes('show');
        if (target === 'anime') return type === 'anime' || haystack.includes('anime');
        return type === 'movie' || (!['tv', 'series', 'anime'].includes(type) && !haystack.includes('anime'));
      });
      const source = filtered.length ? filtered : (target === 'movie' ? rows : []);
      const fallback = this.torrentCinemaFallbackRail(target);
      return (source.length ? source : fallback).slice(0, limit).map((item, index) => {
        const title = this.torrentCinemaTitle(item);
        const fallbackPosterUrl = this.torrentCinemaPosterSvg(title);
        return {
          ...item,
          id: item.id || item.tmdbId || item.title,
          title,
          posterUrl: this.torrentCinemaPoster(item) || item.posterUrl || fallbackPosterUrl,
          fallbackPosterUrl,
          subtitle: this.torrentCinemaSubtitle(item),
          searchQuery: item.searchQuery || item.title || title,
          _key: `${target}-${item.id || item.tmdbId || item.title || 'item'}-${index}`,
        };
      });
    },

    torrentSeedDefaultResults(limit = 8) {
      const rows = [
        ...this.torrentCinemaRecentItems(8),
        ...this.torrentCinemaRecommendationItems('movie', 8),
        ...this.torrentCinemaRecommendationItems('tv', 8),
        ...this.torrentCinemaRecommendationItems('anime', 8),
      ];
      const seen = new Set();
      return rows.filter(item => {
        const key = String(item.searchQuery || item.title || item.id || '').toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, limit).map(item => ({
        id: item.id || item.tmdbId || item.title,
        tmdbId: item.tmdbId || item.id,
        type: this.torrentMediaKind(item),
        title: item.title,
        label: item.title,
        year: item.year || '',
        posterUrl: item.posterUrl || item.fallbackPosterUrl || '',
        overview: item.overview || item.subtitle || '',
        searchQuery: item.searchQuery || item.title,
        source: item.source || 'recommendation',
      }));
    },

    async focusTorrentSeedSearch(owner = '') {
      if (owner) this.torrentSeedSearchOwner = owner;
      const q = this.torrentSeedQuery.trim();
      if (q.length >= 2) {
        if (this.torrentSeedResults.length) this.torrentSeedOpen = true;
        else await this.searchTorrentSeeds();
        return;
      }
      if (!this.torrentRecommendations.length && !this.torrentRecommendationsLoading) {
        this._loadRecommendations(false);
      }
      if (!this.recentlyAdded.length && !this.recentlyAddedLoading) {
        this._loadRecentlyAdded(false);
      }
      this.torrentSeedResults = this.torrentSeedDefaultResults(8);
      this.torrentSeedOpen = this.torrentSeedResults.length > 0;
      this.torrentSeedStatus = this.torrentSeedResults.length ? 'Recommended picks' : '';
    },

    torrentCinemaFallbackRail(kind = 'movie') {
      const mk = (id, title, type, year, subtitle, a, b) => ({
        id: `fallback-${kind}-${id}`,
        title,
        type,
        year,
        subtitle,
        searchQuery: `${title} ${year || ''}`.trim(),
        posterUrl: this.torrentCinemaPosterSvg(title, a, b),
        overview: subtitle,
      });
      if (kind === 'jellyfin') return [
        mk('dune', 'Dune: Part Two', 'movie', '2024', 'Added today · Movie', '#82613b', '#151b26'),
        mk('bear', 'The Bear', 'tv', '2024', 'Added yesterday · TV', '#294f7a', '#d58442'),
        mk('shogun', 'Shogun', 'tv', '2024', 'Recently added · TV', '#7c271f', '#111827'),
        mk('fallout', 'Fallout', 'tv', '2024', 'New season · TV', '#2b6b4f', '#18212f'),
      ];
      if (kind === 'tv') return [
        mk('severance', 'Severance', 'tv', '2022', 'Similar to Mr. Robot', '#1f3853', '#8a8f9e'),
        mk('silo', 'Silo', 'tv', '2023', 'Popular in sci-fi', '#2f4351', '#8a6b3f'),
        mk('andor', 'Andor', 'tv', '2022', 'High match', '#26364f', '#956c32'),
        mk('slow-horses', 'Slow Horses', 'tv', '2022', 'Critically rated', '#3a3f45', '#90643d'),
        mk('fallout', 'Fallout', 'tv', '2024', 'Because you watch sci-fi', '#315f47', '#202b38'),
      ];
      if (kind === 'anime') return [
        mk('frieren', 'Frieren', 'anime', '2023', 'Fantasy · anime', '#365c71', '#8d5d9d'),
        mk('solo', 'Solo Leveling', 'anime', '2024', 'Action · anime', '#172033', '#6e7cff'),
        mk('jjk', 'Jujutsu Kaisen', 'anime', '2020', 'Popular · anime', '#31204f', '#ca5d72'),
        mk('chainsaw', 'Chainsaw Man', 'anime', '2022', 'Action · anime', '#70312b', '#1a1f28'),
        mk('demon-slayer', 'Demon Slayer', 'anime', '2019', 'Action · anime', '#45205a', '#d15940'),
        mk('spy-family', 'Spy x Family', 'anime', '2022', 'Comedy · anime', '#35533d', '#d8a656'),
        mk('vinland', 'Vinland Saga', 'anime', '2019', 'Historical · anime', '#26384f', '#b7833f'),
        mk('mob', 'Mob Psycho 100', 'anime', '2016', 'Supernatural · anime', '#1e4f65', '#cf4d84'),
        mk('one-piece', 'One Piece', 'anime', '1999', 'Adventure · anime', '#245c8a', '#d1a43f'),
        mk('apothecary', 'The Apothecary Diaries', 'anime', '2023', 'Mystery · anime', '#3a684f', '#c85f70'),
        mk('oshi', 'Oshi no Ko', 'anime', '2023', 'Drama · anime', '#32235d', '#d66aa5'),
        mk('pluto', 'Pluto', 'anime', '2023', 'Sci-fi · anime', '#263243', '#a0674a'),
      ];
      return [
        mk('furiosa', 'Furiosa', 'movie', '2024', 'Similar to Mad Max', '#704326', '#10131b'),
        mk('arrival', 'Arrival', 'movie', '2016', 'Because you watched Dune', '#4b6576', '#0c1118'),
        mk('creator', 'The Creator', 'movie', '2023', 'Sci-fi action', '#355d7d', '#6d4b2e'),
        mk('batman', 'The Batman', 'movie', '2022', 'Dark detective pick', '#15191f', '#8a2324'),
        mk('oppenheimer', 'Oppenheimer', 'movie', '2023', 'Award-winning drama', '#5d4936', '#111820'),
      ];
    },

    torrentCinemaPosterSvg(title, a = '#294f7a', b = '#d58442') {
      const text = String(title || 'PiMedia').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360" viewBox="0 0 240 360"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="240" height="360" rx="18" fill="url(#g)"/><circle cx="190" cy="64" r="66" fill="rgba(255,255,255,.16)"/><text x="18" y="306" fill="white" font-family="Arial, sans-serif" font-size="24" font-weight="800">${text}</text></svg>`;
      return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
    },

    torrentCinemaUpdateCarousel(selector) {
      const el = document.querySelector(selector);
      if (!el) return;
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      this.carouselEdges = {
        ...this.carouselEdges,
        [selector]: {
          prev: el.scrollLeft > 6,
          next: el.scrollLeft < max - 6,
        },
      };
    },

    torrentCinemaUpdateAllCarousels() {
      ['#torrentCinemaRecently', '#torrentCinemaRail-movie', '#torrentCinemaRail-tv', '#torrentCinemaRail-anime']
        .forEach(selector => this.torrentCinemaUpdateCarousel(selector));
    },

    torrentCinemaBindCarousel(selector) {
      const el = document.querySelector(selector);
      if (!el || el.dataset.carouselBound === '1') return;
      el.dataset.carouselBound = '1';
      el.addEventListener('click', event => {
        const card = event.target?.closest?.('.torrentCinemaMediaCard');
        if (!card || !el.contains(card)) return;
        if (Date.now() < (this._carouselSuppressUntil || 0)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        const item = this.torrentCarouselItemForCard(card);
        if (!item) return;
        event.preventDefault();
        this.torrentCinemaOpenMedia(item);
      }, true);
      this.torrentCinemaUpdateCarousel(selector);
    },

    torrentCinemaCanScroll(selector, direction = 1) {
      const edge = this.carouselEdges?.[selector];
      if (!edge) {
        window.setTimeout(() => this.torrentCinemaUpdateCarousel(selector), 0);
        return false;
      }
      return Number(direction || 1) < 0 ? !!edge.prev : !!edge.next;
    },

    torrentCinemaOpenMedia(item) {
      if (!item) return;
      this.openTorrentSeedDetail({
        ...item,
        title: this.torrentCinemaTitle(item),
        label: this.torrentCinemaTitle(item),
        posterUrl: this.torrentCinemaPoster(item),
        type: item.type || item.media_type || item.category || 'movie',
        searchQuery: item.searchQuery || this.torrentCinemaTitle(item),
      });
    },

    torrentCinemaScroll(selector, direction = 1) {
      const el = document.querySelector(selector);
      if (!el) return;
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const delta = Math.max(260, Math.floor(el.clientWidth * 0.72));
      const target = Math.max(0, Math.min(max, el.scrollLeft + (Number(direction || 1) * delta)));
      el.scrollTo({ left: target, behavior: 'smooth' });
      window.setTimeout(() => this.torrentCinemaUpdateCarousel(selector), 280);
    },

    torrentCarouselPointerDown(event, selector) {
      const el = document.querySelector(selector);
      if (!el || event.button > 0) return;
      if (this._carouselDrag) return;
      this._carouselRemoveWindowDrag?.();
      const isMouse = String(event.type || '').startsWith('mouse');
      this._carouselDrag = {
        selector,
        el,
        pointerId: isMouse ? null : event.pointerId,
        moveEvent: isMouse ? 'mousemove' : 'pointermove',
        upEvent: isMouse ? 'mouseup' : 'pointerup',
        cancelEvent: isMouse ? 'mouseleave' : 'pointercancel',
        x: event.clientX,
        y: event.clientY,
        scrollLeft: el.scrollLeft,
        card: event.target?.closest?.('.torrentCinemaMediaCard') || null,
        moved: false,
        active: false,
        captured: false,
      };
      const move = e => this.torrentCarouselPointerMove(e, selector);
      const up = e => this.torrentCarouselPointerUp(e, selector);
      const moveEvent = this._carouselDrag.moveEvent;
      const upEvent = this._carouselDrag.upEvent;
      const cancelEvent = this._carouselDrag.cancelEvent;
      window.addEventListener(moveEvent, move, { passive: false });
      window.addEventListener(upEvent, up);
      window.addEventListener(cancelEvent, up);
      this._carouselRemoveWindowDrag = () => {
        window.removeEventListener(moveEvent, move);
        window.removeEventListener(upEvent, up);
        window.removeEventListener(cancelEvent, up);
        this._carouselRemoveWindowDrag = null;
      };
    },

    torrentCarouselPointerMove(event, selector) {
      const drag = this._carouselDrag;
      if (!drag || drag.selector !== selector) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (!drag.active && Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
        drag.moved = true;
        drag.vertical = true;
        return;
      }
      if (!drag.active && Math.abs(dx) < 9) return;
      drag.active = true;
      drag.moved = true;
      if (!drag.captured) {
        if (drag.pointerId != null) {
          try { drag.el.setPointerCapture?.(drag.pointerId); } catch {}
        }
        drag.captured = true;
      }
      drag.el.classList.add('is-dragging');
      drag.el.scrollLeft = drag.scrollLeft - dx;
      this.torrentCinemaUpdateCarousel(selector);
      event.preventDefault();
    },

    torrentCarouselPointerUp(event, selector) {
      const drag = this._carouselDrag;
      if (!drag || drag.selector !== selector) return;
      const clickCard = !drag.moved && (event.target?.closest?.('.torrentCinemaMediaCard') || drag.card);
      if (drag.moved) this._carouselSuppressUntil = Date.now() + (drag.vertical ? 320 : 180);
      if (drag.captured) {
        try { drag.el.releasePointerCapture?.(drag.pointerId); } catch {}
      }
      drag.el.classList.remove('is-dragging');
      this._carouselDrag = null;
      this._carouselRemoveWindowDrag?.();
      this.torrentCinemaUpdateCarousel(selector);
      if (clickCard && drag.el.contains(clickCard)) {
        const item = this.torrentCarouselItemForCard(clickCard);
        if (item) this.torrentCinemaOpenMedia(item);
      }
    },

    torrentCarouselCardClick(event, item) {
      if (Date.now() < (this._carouselSuppressUntil || 0)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      this.torrentCinemaOpenMedia(item);
    },

    torrentCarouselItemForCard(card) {
      const kind = card?.dataset?.carouselKind || '';
      const index = Number(card?.dataset?.carouselIndex || 0);
      if (kind === 'recent') return this.torrentCinemaRecentItems(16)[index] || null;
      if (kind) return this.torrentCinemaRecommendationItems(kind, 24)[index] || null;
      return null;
    },

    torrentCinemaReviewItem() {
      const ready = this.torrentCinemaReadyItems();
      if (this.cinemaReviewSelectedId) {
        const selected = ready.find(item => item.id === this.cinemaReviewSelectedId);
        if (selected) return selected;
      }
      return ready[0] || {};
    },

    torrentCinemaReviewSelected() {
      if (!this.cinemaReviewSelectedId) return null;
      return this.torrentCinemaReadyItems().find(item => item.id === this.cinemaReviewSelectedId) || null;
    },

    selectTorrentCinemaReviewItem(item) {
      if (!item?.id) return;
      this.cinemaReviewSelectedId = item.id;
      this.loadTorrentCinemaReviewPreview(item);
    },

    openTorrentCinemaReview(item = this.torrentCinemaReviewSelected() || this.torrentCinemaReadyItems()[0]) {
      if (!item) return;
      this.selectTorrentCinemaReviewItem(item);
      window.dispatchEvent(new CustomEvent('open-review', { detail: item }));
    },

    ensureTorrentCinemaReviewItem() {
      const item = this.torrentCinemaReviewItem();
      if (item?.id) this.selectTorrentCinemaReviewItem(item);
    },

    normalizeCinemaReviewDest(value) {
      const key = String(value || '').toLowerCase().trim();
      return {
        movie: 'movies',
        movies: 'movies',
        tv: 'tv',
        show: 'tv',
        series: 'tv',
        anime: 'tv',
        audiobooks: 'audiobooks',
        audiobook: 'audiobooks',
        music: 'music',
        other: 'other',
      }[key] || 'movies';
    },

    videoExts() {
      return new Set(['.mkv', '.mp4', '.avi', '.mov', '.m4v', '.wmv', '.ts', '.m2ts']);
    },

    subExts() {
      return new Set(['.srt', '.ass', '.ssa', '.sub', '.vtt']);
    },

    episodeFromText(value) {
      const text = String(value || '').replace(/\\/g, '/');
      let match = text.match(/\bS(\d{1,2})E(\d{1,3})\b/i) || text.match(/\b(\d{1,2})x(\d{1,3})\b/i);
      if (match) return { season: parseInt(match[1], 10), episode: parseInt(match[2], 10) };
      const season = parseInt(text.match(/(?:\bSeason[ ._-]*|\bS)(\d{1,2})\b/i)?.[1] || '1', 10) || 1;
      match = text.match(/\b(?:Episode|Ep|E)[ ._-]*0*(\d{1,3})\b/i);
      if (match) return { season, episode: parseInt(match[1], 10) };
      // Anime releases commonly use "Series - 01 [1080p]" without an S/E
      // marker. Remove release tags first so resolution/hash digits cannot be
      // mistaken for the episode number.
      const stem = String(text.split('/').pop() || '').replace(/\.[^.]+$/, '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
      match = stem.match(/(?:^|\s)-\s*0*(\d{1,3})(?:v\d+)?(?:\s|$)/i)
        || stem.match(/(?:^|[ ._-])0*(\d{1,3})(?:v\d+)?\s*$/i);
      const episode = parseInt(match?.[1] || '0', 10);
      return episode > 0 && episode < 400 ? { season, episode } : null;
    },

    looksLikeSampleFile(file) {
      const text = [file?.rel, file?.name].filter(Boolean).join('/').toLowerCase();
      if (this.episodeFromText(text)) return false;
      return /(^|[._\-\s/])sample([._\-\s/]|$)/i.test(text);
    },

    safeCinemaReviewTitle(value) {
      return String(value || 'Untitled')
        .normalize('NFKC')
        .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
        .replace(/\s+/g, ' ')
        .replace(/[. ]+$/g, '')
        .trim()
        .slice(0, 160) || 'Untitled';
    },

    cinemaReviewPrepFor(item = this.torrentCinemaReviewItem()) {
      return item?.id ? (this.cinemaReviewPrep?.[item.id] || null) : null;
    },

    async loadTorrentCinemaReviewPreview(item = this.torrentCinemaReviewItem()) {
      if (!item?.id || this.cinemaReviewPrep?.[item.id] || this.cinemaReviewLoadingId === item.id) return;
      this.cinemaReviewLoadingId = item.id;
      this.cinemaReviewError = '';
      try {
        const data = await API.torrentPrepare(item.id);
        this.cinemaReviewPrep = {
          ...this.cinemaReviewPrep,
          [item.id]: this.normalizeTorrentCinemaReviewPrep(item, data || {}),
        };
      } catch (e) {
        this.cinemaReviewError = e.message || 'Could not load review data';
      } finally {
        if (this.cinemaReviewLoadingId === item.id) this.cinemaReviewLoadingId = '';
      }
    },

    normalizeTorrentCinemaReviewPrep(item, data) {
      const sug = data.suggested || {};
      const files = this.normalizeTorrentCinemaReviewFiles(data.files || item.payload_files || []);
      const detectedSeasons = Array.isArray(data.seasons) ? data.seasons : [];
      return {
        ...data,
        files,
        detectedSeasons,
        destType: this.normalizeCinemaReviewDest(data.suggested_dest || sug.kind || data.category || item.category || item.dest_type || 'movies'),
        title: data.suggested_title || sug.title || sug.show || item.final_title || item.media_title || item.show_name || item.title || item.name || '',
        year: data.suggested_year || sug.year || item.year || item.production_year || '',
        author: data.suggested_author || sug.author || item.audiobook_author || item.author || '',
        metadataMatches: data.candidates || data.tmdb_matches || [],
        season: sug.season || detectedSeasons[0] || this.episodeFromText(item.title || item.name || '')?.season || 1,
      };
    },

    updateTorrentCinemaReviewField(field, value) {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      if (!item?.id || !prep || !['destType', 'title', 'year', 'author', 'season'].includes(field)) return;
      this.cinemaReviewPrep = {
        ...this.cinemaReviewPrep,
        [item.id]: { ...prep, [field]: value },
      };
    },

    normalizeTorrentCinemaReviewFiles(files) {
      const videoExts = this.videoExts();
      const rows = (files || []).map(file => {
        const rel = typeof file === 'string' ? file : (file.rel || file.path || file.name || '');
        const name = typeof file === 'string' ? String(file).split('/').pop() : (file.name || String(rel).split('/').pop() || 'file');
        const ext = String((typeof file === 'object' && file.ext) || name.match(/\.[^.]+$/)?.[0] || '').toLowerCase();
        return {
          ...(typeof file === 'object' ? file : {}),
          rel,
          name,
          ext,
          size: typeof file === 'object' ? Number(file.size || file.size_bytes || 0) : 0,
          default_action: typeof file === 'object' ? (file.default_action || 'keep') : 'keep',
          is_sample: typeof file === 'object' ? !!file.is_sample : /\bsample\b/i.test(rel),
        };
      });
      const videoSizes = rows.filter(file => videoExts.has(file.ext)).map(file => Number(file.size || 0));
      const largestVideo = Math.max(0, ...videoSizes);
      return rows.map(file => {
        const isVideo = videoExts.has(file.ext);
        const isSmallSample = isVideo && this.looksLikeSampleFile(file) && largestVideo > 0 && Number(file.size || 0) < Math.max(250 * 1024 * 1024, largestVideo * 0.35);
        return {
          ...file,
          keep: isVideo ? !isSmallSample : file.default_action === 'keep',
        };
      });
    },

    torrentCinemaReviewTitle() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      const title = prep?.title || item.final_title || item.media_title || item.show_name || item.title || item.name || 'Untitled';
      return String(title).replace(/\bS\d{1,2}E\d{1,2}\b.*$/i, '').replace(/[._]+/g, ' ').trim() || 'The Bear';
    },

    torrentCinemaReviewType() {
      const type = this.torrentCinemaReviewTypeValue();
      if (type === 'tv') return 'TV';
      if (type === 'audiobooks') return 'Audiobook';
      return 'Movie';
    },

    torrentCinemaReviewTypeValue() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      if (prep?.destType) {
        if (prep.destType === 'tv') return 'tv';
        if (prep.destType === 'audiobooks') return 'audiobooks';
        return 'movie';
      }
      const raw = String(item.category || item.dest_type || item.media_type || '').toLowerCase();
      if (raw.includes('audiobook')) return 'audiobooks';
      if (raw.includes('movie')) return 'movie';
      if (raw.includes('tv') || raw.includes('series') || raw.includes('anime')) return 'tv';
      const text = [item.title, item.name, item.filename, item.final_title].filter(Boolean).join(' ');
      return /\bS\d{1,2}E\d{1,3}\b/i.test(text) ? 'tv' : 'movie';
    },

    torrentCinemaReviewYear() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      return prep?.year || item.year || item.production_year || '';
    },

    torrentCinemaReviewAuthor() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      return prep?.author || item.audiobook_author || item.author || '';
    },

    torrentCinemaReviewMetadataMatches() {
      const item = this.torrentCinemaReviewItem();
      if (!item) return [];
      const prep = this.cinemaReviewPrepFor(item);
      return Array.isArray(prep?.metadataMatches) ? prep.metadataMatches : [];
    },

    torrentCinemaReviewSeason() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      if (prep?.season) return String(prep.season).padStart(2, '0');
      const text = [item.title, item.name].filter(Boolean).join(' ');
      const match = text.match(/S(\d{1,2})E\d{1,2}/i);
      return match ? match[1].padStart(2, '0') : '01';
    },

    torrentCinemaReviewEpisode() {
      const text = [this.torrentCinemaReviewItem().title, this.torrentCinemaReviewItem().name].filter(Boolean).join(' ');
      const match = text.match(/S\d{1,2}E(\d{1,2})/i);
      return match ? match[1].padStart(2, '0') : '01';
    },

    torrentCinemaReviewFiles() {
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      if (prep?.files?.length) return prep.files;
      return this.normalizeTorrentCinemaReviewFiles(item.payload_files || []);
    },

    torrentCinemaReviewFileCountLabel() {
      const count = this.torrentCinemaReviewFiles().length;
      return `${count} downloaded file${count === 1 ? '' : 's'}`;
    },

    torrentCinemaReviewKeepCountLabel() {
      const count = this.torrentCinemaReviewFiles().filter(file => file.keep).length;
      return `${count} kept`;
    },

    toggleTorrentCinemaReviewFile(file) {
      if (!file) return;
      file.keep = !file.keep;
      const item = this.torrentCinemaReviewItem();
      const prep = this.cinemaReviewPrepFor(item);
      if (item?.id && prep?.files?.length) {
        this.cinemaReviewPrep = {
          ...this.cinemaReviewPrep,
          [item.id]: {
            ...prep,
            files: prep.files.map(row => (row === file || row.rel === file.rel) ? { ...row, keep: file.keep } : row),
          },
        };
      }
      Alpine.nextTick(() => {});
    },

    torrentCinemaReviewFileSource(file) {
      return file?.rel || file?.name || 'Downloaded file';
    },

    torrentCinemaReviewEpisodeForFile(file) {
      const own = this.episodeFromText(file?.rel || file?.name || '');
      if (own) return own;
      const keptVideos = this.torrentCinemaReviewFiles().filter(row => row.keep && this.videoExts().has(row.ext));
      if (keptVideos.length === 1 && keptVideos[0]?.rel === file?.rel) {
        return this.episodeFromText(this.torrentCinemaReviewItem().title || this.torrentCinemaReviewItem().name || '');
      }
      return null;
    },

    torrentCinemaReviewSeasonForFile(file) {
      return this.torrentCinemaReviewEpisodeForFile(file)?.season || parseInt(this.torrentCinemaReviewSeason() || 1, 10) || 1;
    },

    torrentCinemaReviewEpisodeRows() {
      const seen = new Set();
      return this.torrentCinemaReviewFiles()
        .filter(file => file.keep && this.videoExts().has(file.ext))
        .map(file => this.torrentCinemaReviewEpisodeForFile(file))
        .filter(Boolean)
        .filter(row => {
          const key = `${row.season}:${row.episode}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => (a.season - b.season) || (a.episode - b.episode));
    },

    numberRangeSummary(values, pad = false) {
      const nums = [...new Set((values || []).map(value => Number(value)).filter(Number.isFinite))].sort((a, b) => a - b);
      if (!nums.length) return '';
      const fmt = value => pad ? String(value).padStart(2, '0') : String(value);
      const ranges = [];
      let start = nums[0];
      let prev = nums[0];
      for (const value of nums.slice(1)) {
        if (value === prev + 1) {
          prev = value;
          continue;
        }
        ranges.push(start === prev ? fmt(start) : `${fmt(start)}-${fmt(prev)}`);
        start = prev = value;
      }
      ranges.push(start === prev ? fmt(start) : `${fmt(start)}-${fmt(prev)}`);
      return ranges.join(', ');
    },

    torrentCinemaReviewSeasonSummary() {
      const rows = this.torrentCinemaReviewEpisodeRows();
      return this.numberRangeSummary(rows.map(row => row.season), true) || this.torrentCinemaReviewSeason();
    },

    torrentCinemaReviewEpisodeSummary() {
      const rows = this.torrentCinemaReviewEpisodeRows();
      if (!rows.length) return this.torrentCinemaReviewEpisode();
      const seasons = [...new Set(rows.map(row => row.season))];
      if (seasons.length <= 1) return this.numberRangeSummary(rows.map(row => row.episode), true);
      return seasons.map(season => {
        const eps = rows.filter(row => row.season === season).map(row => row.episode);
        return `S${String(season).padStart(2, '0')}: E${this.numberRangeSummary(eps, true)}`;
      }).join(' · ');
    },

    torrentCinemaReviewFileName(file) {
      const ext = String(file?.ext || (file?.name || file?.rel || '').match(/\.[^.]+$/)?.[0] || '').toLowerCase();
      if (!file?.keep) return 'Will be removed';
      const title = this.safeCinemaReviewTitle(this.torrentCinemaReviewTitle());
      if (this.torrentCinemaReviewTypeValue() === 'tv' && (this.videoExts().has(ext) || this.subExts().has(ext))) {
        const episode = this.torrentCinemaReviewEpisodeForFile(file);
        if (episode?.episode) {
          const season = episode.season || this.torrentCinemaReviewSeasonForFile(file);
          return `${title} S${String(season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}${ext}`;
        }
      }
      if (this.torrentCinemaReviewTypeValue() === 'movie' && this.videoExts().has(ext)) {
        const year = this.torrentCinemaReviewYear();
        return `${title}${year ? ` (${year})` : ''}${ext}`;
      }
      if (this.torrentCinemaReviewTypeValue() === 'audiobooks') {
        return file?.name || String(file?.rel || '').split('/').pop() || `Audiobook${ext}`;
      }
      return file?.name || String(file?.rel || '').split('/').pop() || 'file';
    },

    torrentCinemaReviewDestForFile(file) {
      if (!file?.keep) return '';
      const title = this.safeCinemaReviewTitle(this.torrentCinemaReviewTitle());
      const year = this.torrentCinemaReviewYear();
      if (this.torrentCinemaReviewTypeValue() === 'movie') return `/mnt/media/Movies/${title}${year ? ` (${year})` : ''}/`;
      if (this.torrentCinemaReviewTypeValue() === 'audiobooks') {
        const author = this.safeCinemaReviewTitle(this.torrentCinemaReviewAuthor() || 'Unknown Author');
        return `/mnt/media/Audiobooks/${author}/${title}${year ? ` (${year})` : ''}/`;
      }
      const season = this.torrentCinemaReviewSeasonForFile(file);
      return `/mnt/media/TV/${title}${year ? ` (${year})` : ''}/Season ${String(season).padStart(2, '0')}/`;
    },

    torrentCinemaReviewFilePreview(file) {
      if (!file?.keep) return 'Remove from staging';
      return `${this.torrentCinemaReviewDestForFile(file)}${this.torrentCinemaReviewFileName(file)}`;
    },

    torrentCinemaReviewPreviewPaths() {
      return this.torrentCinemaReviewFiles()
        .filter(file => file.keep)
        .map(file => this.torrentCinemaReviewFilePreview(file));
    },

    torrentCinemaReviewPayload() {
      const item = this.torrentCinemaReviewItem();
      if (!item?.id) return null;
      const type = this.torrentCinemaReviewTypeValue();
      const destType = type === 'tv' ? 'tv' : (type === 'audiobooks' ? 'audiobooks' : 'movies');
      const files = this.torrentCinemaReviewFiles();
      const prep = this.cinemaReviewPrepFor(item);
      const yearValue = this.torrentCinemaReviewYear();
      return {
        id: item.id,
        dest_type: destType,
        title: this.torrentCinemaReviewTitle(),
        year: yearValue ? parseInt(yearValue, 10) : null,
        season: destType === 'tv' ? parseInt(this.torrentCinemaReviewSeason() || 1, 10) : null,
        tv_auto_split: destType === 'tv' && ((prep?.detectedSeasons || []).length > 1),
        audiobook_author: destType === 'audiobooks' ? this.torrentCinemaReviewAuthor().trim() : null,
        keep_files: files.filter(file => file.keep).map(file => file.rel).filter(Boolean),
      };
    },

    async approveTorrentCinemaReview() {
      const payload = this.torrentCinemaReviewPayload();
      if (!payload || this.cinemaReviewApproving) return;
      this.cinemaReviewApproving = true;
      try {
        const result = await API.torrentProcess(payload);
        if (result?.item?.id) {
          const store = Alpine.store('queue');
          store.torrentItems = [
            result.item,
            ...(store.torrentItems || []).filter(row => row.id !== result.item.id),
          ];
        }
        delete this.cinemaReviewPrep[payload.id];
        Alpine.store('app').toast('Moved successfully', 'ok');
        await Alpine.store('queue').poll?.();
        Alpine.store('app')._loadActivityAlerts?.(true);
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
        const next = this.torrentCinemaReadyItems().find(row => row.id !== payload.id);
        this.cinemaReviewSelectedId = next?.id || '';
        if (next?.id) this.selectTorrentCinemaReviewItem(next);
      } catch (e) {
        Alpine.store('app').toast('Move failed: ' + e.message, 'bad');
      } finally {
        this.cinemaReviewApproving = false;
      }
    },

    async deleteTorrentCinemaReview() {
      const item = this.torrentCinemaReviewItem();
      if (!item?.id || this.cinemaReviewDeleting || this.cinemaReviewApproving) return;
      const label = item.title || item.name || 'this download';
      if (!await Alpine.store('app').confirm({ title: `Delete ${label}?`, message: 'The staged download and its files are removed. Nothing in your library changes.', confirmLabel: 'Delete download and files', tone: 'danger' })) return;
      this.cinemaReviewDeleting = true;
      try {
        await API.torrentDelete(item.id);
        delete this.cinemaReviewPrep[item.id];
        Alpine.store('app').toast('Removed download and staged files', 'ok');
        await Alpine.store('queue').poll?.();
        Alpine.store('app')._loadActivityAlerts?.(true);
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
        const next = this.torrentCinemaReadyItems().find(row => row.id !== item.id);
        this.cinemaReviewSelectedId = next?.id || '';
        if (next?.id) this.selectTorrentCinemaReviewItem(next);
      } catch (e) {
        Alpine.store('app').toast('Remove failed: ' + e.message, 'bad');
      } finally {
        this.cinemaReviewDeleting = false;
      }
    },

    torrentCinemaFinalName(item) {
      const source = item || this.torrentCinemaReviewItem();
      const title = this.torrentCinemaReviewTitle();
      const season = this.torrentCinemaReviewSeason();
      const episode = this.torrentCinemaReviewEpisode();
      const ext = String(source.filename || source.name || source.title || '').match(/\.(mkv|mp4|avi|mov)$/i)?.[0] || '.mkv';
      if (this.torrentCinemaReviewTypeValue() === 'movie') return `${title} (${this.torrentCinemaReviewYear()})${ext}`;
      return `${title} S${season}E${episode}${ext}`;
    },

    torrentCinemaReviewPath() {
      const title = this.torrentCinemaReviewTitle();
      const year = this.torrentCinemaReviewYear();
      if (this.torrentCinemaReviewTypeValue() === 'movie') return `/mnt/media/Movies/${title} (${year})/${title} (${year}).mkv`;
      const season = this.torrentCinemaReviewSeason();
      const episode = this.torrentCinemaReviewEpisode();
      return `/mnt/media/TV/${title} (${year})/Season ${season}/${title} S${season}E${episode}.mkv`;
    },

    torrentCinemaSubtitlePath() {
      return this.torrentCinemaReviewPath().replace(/\.(mkv|mp4|avi|mov)$/i, '.srt');
    },

    clearTorrentManualSelection() {
      this.manualTorrentSelectionKey = '';
      this.manualTorrentStatus = '';
    },

    torrentSubtitleLabel(item = {}) {
      if (this.torrentMediaKind(this.selectedTorrent || item) !== 'anime') return '';
      const value = String(item?.torrentTitle || item?.title || '').toLowerCase();
      if (/\b(raw|no[ ._-]?subs?|japanese[ ._-]?audio[ ._-]?only)\b/i.test(value) && !/erai[ ._-]?raws/i.test(value)) return 'No English subtitles indicated';
      if (/\b(dual[ ._-]?audio|eng(?:lish)?[ ._-]?(?:sub|subs|subtitle|subtitles)|multi[ ._-]?sub|subsplease|erai[ ._-]?raws|ember)\b/i.test(value)) return 'English subtitles indicated';
      return 'Subtitle language unverified';
    },

    useTorrentCandidate(item, options = {}) {
      if (!item) return;
      const previous = this.selectedTorrent || {};
      const mediaTitle = previous.mediaTitle || previous.searchTitle || this.torrentCinemaTitle(previous);
      this.selectedTorrent = {
        ...previous,
        ...item,
        mediaTitle,
        searchTitle: previous.searchTitle || mediaTitle,
        posterUrl: previous.posterUrl || this.torrentCinemaPoster(previous),
        overview: previous.overview || previous.description || '',
        type: previous.type || this.torrentMediaKind(previous),
        category: previous.category || item.category,
        torrentTitle: item.torrentTitle || item.title,
        title: mediaTitle || item.title,
      };
      if (options.manual !== false) {
        this.manualTorrentSelectionKey = this.dlKey(item);
        this.manualTorrentStatus = 'Manual source selected. Automatic searches will not replace it.';
      }
      Alpine.store('app').toast(`Selected: ${item.title || 'torrent'}`, 'info', 1800);
    },

    async loadTorrentAlternatives() {
      const existing = this.torrentCandidateRows();
      if (existing.length) {
        this.useTorrentCandidate(existing[0], { manual: false });
        return;
      }
      if (!this.hasValidMagnet(this.selectedTorrent || {}) || String(this.selectedTorrent?.source || '').toLowerCase() === 'tmdb') {
        await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
        return;
      }
      const q = this.torrentSearchQueryForMedia(this.selectedTorrent || {}) || this.query.trim();
      if (!q || this.alternativesLoading) return;
      this.query = q;
      this.alternativesLoading = true;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, 1);
        const currentKey = this.dlKey(this.selectedTorrent || {});
        const seen = new Set();
        const rows = [this.selectedTorrent, ...this.visibleTorrentCandidates(data.results || []), ...(this.results || [])]
          .filter(Boolean)
          .filter(item => {
            const key = this.dlKey(item);
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        this.results = rows;
        if (currentKey) this.selectedTorrent = rows.find(item => this.dlKey(item) === currentKey) || this.selectedTorrent;
      } catch (e) {
        this.status = e.message || 'Could not load torrent alternatives';
      } finally {
        this.alternativesLoading = false;
      }
    },

    showManualTorrentFallback() {
      return !!this.selectedTorrent && (!this.hasValidMagnet(this.selectedTorrent) || this.manualTorrentOpen) && !this.alternativesLoading;
    },

    manualTorrentCandidateRows() {
      const seen = new Set();
      return (this.manualTorrentResults || []).filter(item => {
        const key = this.dlKey(item) || this.torrentCandidateKey(item);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).map((item, index) => ({ ...item, _candidateKey: this.torrentCandidateKey(item, index) })).slice(0, 250);
    },

    torrentSourcePickerRows() {
      return this.manualTorrentOpen && this.manualTorrentResults.length
        ? this.manualTorrentCandidateRows()
        : this.torrentCandidateRows().slice(0, 10);
    },

    manualTorrentSourceLabel() {
      return this.manualTorrentSource === 'all' ? 'every provider' : this.sourceLabel(this.manualTorrentSource);
    },

    async openSelectedManualTorrentSearch() {
      const selected = this.selectedTorrent || {};
      const title = selected.mediaTitle || selected.searchTitle || this.torrentSeedSelected?.title
        || this.torrentSeedSelected?.label || this.torrentSeedQuery || this.query;
      const q = this.torrentManualQueryWithoutYear(
        this.torrentSearchQueryForMedia(selected) || title,
      );
      if (!q) return;
      this.manualTorrentOpen = true;
      this.manualTorrentSource = 'piratebay';
      this.manualTorrentQuery = q;
      this.manualTorrentResults = [];
      this.manualTorrentPage = 1;
      this.manualTorrentHasMore = false;
      this.mobileTorrentManualMode = true;
      this.desktopTorrentManualMode = true;
      if (window.matchMedia?.('(max-width: 760px)')?.matches) this.mobileTorrentSourcesOpen = true;
      await this.searchManualTorrentCandidates(false);
    },

    async openDirectTorrentSearch(query = this.torrentSeedQuery, source = 'piratebay') {
      const q = String(query || '').trim();
      if (!q) {
        Alpine.store('app')?.toast?.('Enter the exact torrent text first', 'warn');
        return false;
      }
      this.directTorrentMode = true;
      this.torrentSeedOpen = false;
      this.mobileTorrentSection = 'search';
      this.desktopTorrentSection = 'search';
      this.cinemaSection = 'discover';
      this.setSection('search');
      this.manualTorrentOpen = true;
      this.manualTorrentSource = source || 'piratebay';
      this.manualTorrentQuery = q;
      this.manualTorrentResults = [];
      this.manualTorrentPage = 1;
      this.manualTorrentHasMore = false;
      await this.searchManualTorrentCandidates(false);
      return true;
    },

    closeDirectTorrentSearch() {
      this.directTorrentMode = false;
      this.manualTorrentOpen = false;
      this.manualTorrentResults = [];
      this.manualTorrentStatus = '';
      this.torrentSeedQuery = this.manualTorrentQuery || this.torrentSeedQuery;
      if (!this.torrentSeedResults.length) this.torrentSeedResults = this.torrentSeedDefaultResults(18);
    },

    directTorrentDownload(item) {
      if (!item) return;
      const category = this.normalizeSearchCategory(item.category || this.category || 'all');
      return this.download({ ...item, category: category === 'all' ? 'movies' : category });
    },

    async searchManualTorrentCandidates(append = false) {
      const selected = this.selectedTorrent || {};
      const q = (this.manualTorrentQuery || this.torrentSearchQueryForMedia(selected) || this.query || '').trim();
      if (!q || this.manualTorrentLoading) return;
      this.manualTorrentQuery = q;
      this.manualTorrentOpen = true;
      this.manualTorrentLoading = true;
      const page = append ? this.manualTorrentPage + 1 : 1;
      const source = this.manualTorrentSource || 'all';
      this.manualTorrentStatus = `Searching ${this.manualTorrentSourceLabel()} for the exact text “${q}”. Nothing will be selected until you choose it.`;
      try {
        // Manual mode is deliberately literal and unfiltered. Passing the
        // automated movie/TV category here hid valid niche releases from the
        // provider list—the exact problem this escape hatch exists to solve.
        const category = (this.directTorrentMode || source === 'piratebay')
          ? 'all'
          : (this.category || selected.category || 'all');
        const data = await API.torrentSearch(q, source, category, page, { deep: source === 'all' });
        const incoming = (data.results || []).filter(item => this.hasValidMagnet(item));
        const combined = append ? [...this.manualTorrentResults, ...incoming] : incoming;
        const seen = new Set();
        const rows = combined.filter(item => {
          const key = this.dlKey(item) || this.torrentCandidateKey(item);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        this.manualTorrentResults = rows;
        this.manualTorrentPage = page;
        // APIBay returns the complete Pirate Bay query in one response and
        // ignores page numbers, so showing “load more” would only repeat it.
        this.manualTorrentHasMore = source !== 'piratebay' && incoming.length >= 10;
        this.results = [this.selectedTorrent, ...rows].filter(Boolean);
        if (rows.length) {
          const action = this.directTorrentMode ? 'choose Download to start one' : 'choose Use to pin one';
          this.manualTorrentStatus = `${rows.length} exact torrent result${rows.length === 1 ? '' : 's'} from ${(data.sources || [source]).join(', ')} · all qualities are shown · ${action}`;
        } else {
          this.manualTorrentStatus = `No usable torrents found on ${this.manualTorrentSourceLabel()}. Edit the query freely—for example remove the year, add an actor, release group, language, or quality.`;
        }
      } catch (e) {
        this.manualTorrentStatus = e.message || 'Manual search failed';
      } finally {
        this.manualTorrentLoading = false;
      }
    },

    normalizeSearchCategory(value) {
      const key = String(value || '').toLowerCase().trim();
      return {
        all: 'all',
        any: 'all',
        movie: 'movies',
        movies: 'movies',
        film: 'movies',
        films: 'movies',
        tv: 'tv',
        show: 'tv',
        shows: 'tv',
        series: 'tv',
        television: 'tv',
        music: 'music',
        audio: 'music',
        anime: 'anime',
        book: 'books',
        books: 'books',
        ebook: 'books',
        ebooks: 'books',
      }[key] || 'all';
    },

    normalizeSearchSource(value) {
      const raw = String(value || '').toLowerCase().trim();
      const key = {
        'pirate bay': 'piratebay',
        thepiratebay: 'piratebay',
        'audio book bay': 'audiobookbay',
        audiobookbay: 'audiobookbay',
      }[raw] || raw;
      if (!key || key === 'fast sources') return 'all';
      const names = (this.sources || []).map(source => source.name);
      return names.includes(key) ? key : 'all';
    },

    async loadOfflineItems() {
      this.offlineLoading = true;
      try {
        await window.PiMediaOffline?.init?.();
        const rows = await window.PiMediaOffline?.listFiles?.().catch(() => []) || [];
        this.offlineItems = (rows || []).filter(item => this.isOfflineVideoItem(item));
        this.offlineStatus = this.offlineItems.length
          ? `${this.offlineItems.length} movie/TV file${this.offlineItems.length === 1 ? '' : 's'} saved on this device`
          : 'No movies or TV episodes saved offline on this device yet.';
      } catch (e) {
        this.offlineItems = [];
        this.offlineStatus = e.message || 'Offline movie/TV library unavailable';
      } finally {
        this.offlineLoading = false;
      }
    },

    async loadOfflineBrowse(path = this.offlineBrowsePath) {
      if (Alpine.store('app')?.offlineMode) {
        this.offlineBrowseItems = [];
        this.offlineBrowseStatus = 'Connect to PiMedia to choose more movies or episodes to save offline.';
        return;
      }
      this.offlineBrowseLoading = true;
      this.offlineBrowsePath = path || '';
      try {
        const data = await API.filesList(this.offlineBrowsePath, this.offlineBrowseRoot);
        const rows = data.items || [];
        this.offlineBrowseItems = rows.filter(item => item.is_dir || this.isOfflineVideoItem({ ...item, root: this.offlineBrowseRoot }));
        this.offlineBrowseStatus = this.offlineBrowseItems.length
          ? `${this.offlineBrowseItems.length} folder/video item${this.offlineBrowseItems.length === 1 ? '' : 's'}`
          : 'No folders or video files found here.';
      } catch (e) {
        this.offlineBrowseItems = [];
        this.offlineBrowseStatus = e.message || 'Could not load media files.';
      } finally {
        this.offlineBrowseLoading = false;
      }
    },

    offlineBrowseTitle() {
      return this.offlineBrowseRoot === 'tv' ? 'TV Shows' : 'Movies';
    },

    offlineBrowseBreadcrumbs() {
      const parts = String(this.offlineBrowsePath || '').split('/').filter(Boolean);
      return parts.map((name, index) => ({
        name,
        path: parts.slice(0, index + 1).join('/'),
      }));
    },

    filteredOfflineBrowseItems() {
      const q = this.offlineBrowseFilter.trim().toLowerCase();
      const rows = this.offlineBrowseItems || [];
      if (!q) return rows;
      return rows.filter(item => [item.name, item.rel].filter(Boolean).join(' ').toLowerCase().includes(q));
    },

    switchOfflineBrowseRoot(root) {
      this.offlineBrowseRoot = root === 'tv' ? 'tv' : 'movies';
      this.offlineBrowseFilter = '';
      this.loadOfflineBrowse('');
    },

    offlineBrowseParent() {
      const parts = String(this.offlineBrowsePath || '').split('/').filter(Boolean);
      parts.pop();
      return parts.join('/');
    },

    offlineBrowseKey(item) {
      if (!item || item.is_dir) return '';
      return window.PiMediaOffline?.fileKey?.(this.offlineBrowseRoot, item.rel) || `file:${this.offlineBrowseRoot}:${item.rel}`;
    },

    isBrowseItemOffline(item) {
      const key = this.offlineBrowseKey(item);
      return !!key && this.offlineItems.some(row => row.id === key);
    },

    isBrowseItemSaving(item) {
      const key = this.offlineBrowseKey(item);
      return !!key && !!this.offlineSaving[key];
    },

    async saveBrowseItemOffline(item) {
      if (!item || item.is_dir || !window.PiMediaOffline?.saveFile) return;
      if (!this.isOfflineVideoItem(item)) {
        Alpine.store('app').toast('Only video files can be saved offline from Torrents.', 'bad', 6000);
        return;
      }
      const key = this.offlineBrowseKey(item);
      if (!key || this.offlineSaving[key]) return;
      const label = item.name || 'Video';
      const jobId = `torrent-offline:${this.offlineBrowseRoot}:${item.rel || label}`;
      this.offlineSaving = { ...this.offlineSaving, [key]: true };
      Alpine.store('offlineDownloads')?.upsert({
        id: jobId,
        kind: 'video',
        title: label,
        subtitle: 'Saving movie/TV offline',
        status: 'active',
        total: item.size || 1,
      });
      try {
        const data = await API.filesDownloadLink(item.rel, this.offlineBrowseRoot);
        const url = new URL(data.open_url || data.direct_url || data.url, location.origin).href;
        await window.PiMediaOffline.saveFile({ ...item, root: this.offlineBrowseRoot }, url, progress => {
          const total = Number(progress.total || item.size || 1);
          const done = Number(progress.saved || progress.bytes || 0);
          Alpine.store('offlineDownloads')?.upsert({
            id: jobId,
            kind: 'video',
            title: label,
            subtitle: total ? `${this.fmtSize(done)} / ${this.fmtSize(total)}` : 'Saving movie/TV offline',
            status: 'active',
            done,
            total,
            progress: Math.round((done / Math.max(1, total)) * 100),
          });
        }, {
          validateSize: true,
          expectedSize: Number(item.size || 0),
          minExpectedRatio: 0.75,
          minBytes: 128 * 1024,
          blockedContentTypes: ['text/html', 'application/json', 'text/plain'],
          invalidMessage: 'PiMedia received metadata or an error page instead of the video file.',
        });
        await this.loadOfflineItems();
        Alpine.store('app')._refreshOfflineCounts?.();
        Alpine.store('offlineDownloads')?.complete(jobId, { title: label, subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${label}`, 'ok', 6000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save offline', { title: label });
        Alpine.store('app').toast(e.message || 'Could not save offline', 'bad', 7000);
      } finally {
        const next = { ...this.offlineSaving };
        delete next[key];
        this.offlineSaving = next;
      }
    },

    offlineVideoExt(item) {
      const raw = String(item?.ext || item?.filename || item?.name || item?.rel || '').toLowerCase();
      return raw.includes('.') ? raw.split('.').pop() : raw.replace(/^\./, '');
    },

    isOfflineVideoItem(item) {
      if (!item || item.is_dir) return false;
      const ext = this.offlineVideoExt(item);
      const type = String(item?.type || '').toLowerCase();
      return type.startsWith('video/') || ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts'].includes(ext);
    },

    offlineMeta(item) {
      return [
        item?.root ? String(item.root).toUpperCase() : '',
        item?.ext ? String(item.ext).toUpperCase() : '',
        item?.size ? this.fmtSize(item.size) : '',
        item?.rel ? `Device copy · ${item.rel}` : 'Device copy',
      ].filter(Boolean).join(' · ') || 'Saved offline';
    },

    offlinePlayable(item) {
      const ext = this.offlineVideoExt(item);
      const type = String(item?.type || '').toLowerCase();
      return ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-m4v'].includes(type) || ['mp4', 'm4v', 'webm', 'mov'].includes(ext);
    },

    async openOfflineItem(item) {
      if (!item || !window.PiMediaOffline?.fileObjectUrl) return;
      try {
        this.closeOfflinePlayer();
        const result = await window.PiMediaOffline.fileObjectUrl(item);
        const resolvedType = result.type || result.item?.type || '';
        const playable = this.offlinePlayable({ ...result.item, type: resolvedType });
        this.offlinePlayer = {
          open: true,
          item: result.item,
          url: result.url,
          kind: playable ? 'video' : 'download',
          type: resolvedType,
          status: playable
            ? 'Loaded from offline storage'
            : 'Saved offline. This format may need an external player on this device.',
        };
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline video', 'bad', 7000);
      }
    },

    closeOfflinePlayer() {
      if (this.offlinePlayer.url) {
        try { URL.revokeObjectURL(this.offlinePlayer.url); } catch {}
      }
      this.offlinePlayer = { open: false, item: null, url: '', kind: '', type: '', status: '' };
    },

    offlinePlaybackFailed() {
      if (!this.offlinePlayer.open) return;
      this.offlinePlayer = {
        ...this.offlinePlayer,
        kind: 'download',
        status: 'This Mac/browser cannot play this codec from offline storage. The file is still saved locally.',
      };
    },

    async openOfflineOutside(item = this.offlinePlayer.item) {
      if (!item || !window.PiMediaOffline?.shareFile) return;
      try {
        await window.PiMediaOffline.shareFile(item);
      } catch (e) {
        if (e?.name !== 'AbortError') Alpine.store('app').toast(e.message || 'Could not export offline video', 'bad', 7000);
      }
    },

    async removeOfflineItem(item) {
      if (!item || !window.PiMediaOffline?.removeFile) return;
      try {
        await window.PiMediaOffline.removeFile(item.id);
        if (this.offlinePlayer.item?.id === item.id) this.closeOfflinePlayer();
        await this.loadOfflineItems();
        Alpine.store('app')._refreshOfflineCounts?.();
        Alpine.store('app').toast('Removed offline movie/TV file', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline file', 'bad');
      }
    },

    async _loadSources() {
      try {
        const data = await API.torrentSources();
        // Backend returns { piratebay: {...}, "1337x": {...}, nyaa: {...} }
        this.sources = Object.entries(data)
          .filter(([name]) => name !== 'audiobookbay')
          .map(([name, info]) => ({
            name,
            categories: info.categories || [],
          }));
      } catch { this.sources = []; }
    },

    async _loadRecentlyAdded() {
      this.recentlyAddedLoading = true;
      try {
        const data = await API.jellyfinRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 16);
      } catch { this.recentlyAdded = []; }
      finally { this.recentlyAddedLoading = false; }
      await new Promise(resolve => Alpine.nextTick(resolve));
      this.torrentCinemaUpdateCarousel('#torrentCinemaRecently');
    },

    async refreshTorrentCinemaRecentlyAdded() {
      await this._loadRecentlyAdded(true);
      Alpine.store('app').toast('Recently added refreshed', 'ok', 1600);
    },

    torrentCinemaArtworkMissing(item, scope = 'recent') {
      if (item) item.posterUrl = item.fallbackPosterUrl || this.torrentCinemaPosterSvg(this.torrentCinemaTitle(item));
      if (scope !== 'recent') return;
      clearTimeout(this._recentArtworkRefreshTimer);
      this._recentArtworkRefreshTimer = setTimeout(() => {
        this._loadRecentlyAdded(true);
      }, 800);
    },

    async _loadRecommendations(refresh = false) {
      // TODO: Replace generic TMDB rails with Jellyfin-user-personalized movie/TV/anime recommendations.
      this.torrentRecommendationsLoading = true;
      this.torrentRecommendationsStatus = refresh ? 'Refreshing recommendations…' : 'Loading recommendations…';
      try {
        let data = await API.torrentRecommendations(refresh);
        // A cached empty payload (e.g. saved before TMDB was configured) gets one live retry.
        if (!refresh && !(data.sections || []).length) data = await API.torrentRecommendations(true);
        this.torrentRecommendations = this.normalizeRecommendationSections(data.sections || []);
        const err = (data.errors || [])[0]?.message || '';
        this.torrentRecommendationsStatus = this.torrentRecommendations.length
          ? ''
          : (err || 'No movie or TV recommendations yet.');
      } catch (e) {
        this.torrentRecommendations = [];
        this.torrentRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.torrentRecommendationsLoading = false;
        await new Promise(resolve => Alpine.nextTick(resolve));
        this.torrentCinemaUpdateAllCarousels();
      }
    },

    async searchTorrentSeeds() {
      const q = this.torrentSeedQuery.trim();
      const requestSeq = ++this._torrentSeedRequestSeq;
      clearTimeout(this._torrentSeedTimer);
      if (!q || q.length < 2) {
        this.torrentSeedResults = [];
        this.torrentSeedResultsQuery = '';
        this.torrentSeedOpen = false;
        this.torrentSeedStatus = '';
        return;
      }
      this.torrentSeedLoading = true;
      this.torrentSeedStatus = 'Searching…';
      try {
        const data = await API.torrentRecommendationSeeds(q, 30);
        if (requestSeq !== this._torrentSeedRequestSeq || q !== this.torrentSeedQuery.trim()) return;
        this.torrentSeedOpen = false;
        const normalize = value => String(value || '').toLowerCase()
          .replace(/[^a-z0-9]+/g, ' ').replace(/^the\s+/, '').replace(/\s+/g, ' ').trim();
        const wanted = normalize(q);
        const mobileKind = String(this.mobileTorrentFilter || 'all').toLowerCase();
        // Desktop's category is changed while resolving a previous detail.
        // Reusing it here silently hid TV shows from the next global search.
        // Only the visible mobile filter may narrow title suggestions.
        const requestedKind = window.matchMedia?.('(max-width: 760px)')?.matches && mobileKind !== 'all'
          ? mobileKind
          : 'all';
        const rows = (data.items || []).filter(item => {
          if (!requestedKind || requestedKind === 'all') return true;
          const kind = this.torrentMediaKind(item);
          return requestedKind === 'movies' ? kind === 'movie' : kind === requestedKind;
        });
        this.torrentSeedResults = rows.sort((a, b) => {
          const exact = title => title === wanted ? 3 : (title.startsWith(wanted) ? 2 : (title.includes(wanted) ? 1 : 0));
          return exact(normalize(this.torrentCinemaTitle(b))) - exact(normalize(this.torrentCinemaTitle(a)))
            || Number(b.popularity || 0) - Number(a.popularity || 0);
        });
        this.torrentSeedResultsQuery = q;
        await new Promise(resolve => Alpine.nextTick(resolve));
        // Keep the dropdown open when there are no metadata matches so the
        // direct Pirate Bay escape hatch remains visible.
        this.torrentSeedOpen = true;
        const person = this.torrentSeedResults.find(item => item.matchReason)?.matchReason?.split(' · ')[0] || '';
        this.torrentSeedStatus = this.torrentSeedResults.length
          ? (person ? `${this.torrentSeedResults.length} movies and shows featuring ${person}` : `${this.torrentSeedResults.length} titles found`)
          : 'No matches found';
      } catch (e) {
        if (requestSeq !== this._torrentSeedRequestSeq || q !== this.torrentSeedQuery.trim()) return;
        this.torrentSeedResults = [];
        this.torrentSeedResultsQuery = q;
        this.torrentSeedOpen = true;
        this.torrentSeedStatus = e.message || 'Search unavailable';
      } finally {
        if (requestSeq === this._torrentSeedRequestSeq) this.torrentSeedLoading = false;
      }
    },

    async searchTorrentSeedDropdown() {
      const q = this.torrentSeedQuery.trim();
      clearTimeout(this._torrentSeedTimer);
      this.torrentSeedSelected = null;
      this.torrentSeedOpen = true;
      if (!q || q.length < 2) {
        this.torrentSeedResults = this.torrentSeedDefaultResults(8);
        this.torrentSeedResultsQuery = '';
        this.torrentSeedStatus = this.torrentSeedResults.length ? 'Recommended picks' : '';
        return;
      }
      await this.searchTorrentSeeds();
      // Keep the owning dropdown mounted on an empty metadata result so the
      // manual provider escape hatch is still available beside that input.
      this.torrentSeedOpen = this.torrentSeedResults.length > 0 || this.torrentSeedLoading || !!q;
    },

    closeTorrentSeedSearch(owner = '') {
      if (!owner || this.torrentSeedSearchOwner === owner) {
        // Drop any pending debounce/request so a late response cannot reopen it.
        clearTimeout(this._torrentSeedTimer);
        this._torrentSeedRequestSeq = (this._torrentSeedRequestSeq || 0) + 1;
        this.torrentSeedLoading = false;
        this.torrentSeedOpen = false;
        this.torrentSeedSearchOwner = '';
      }
    },

    scheduleTorrentSeedSearch(owner = '') {
      if (owner) this.torrentSeedSearchOwner = owner;
      this.torrentSeedSelected = null;
      clearTimeout(this._torrentSeedTimer);
      if (this.torrentSeedQuery.trim().length < 2) {
        this.torrentSeedResults = this.torrentSeedDefaultResults(8);
        this.torrentSeedResultsQuery = '';
        this.torrentSeedOpen = this.torrentSeedResults.length > 0;
        this.torrentSeedStatus = this.torrentSeedResults.length ? 'Recommended picks' : '';
        return;
      }
      this._torrentSeedTimer = setTimeout(() => this.searchTorrentSeeds(), 220);
    },

    selectTorrentSeed(seed) {
      this.torrentSeedSelected = seed;
      this.torrentSeedQuery = seed.label || seed.title || '';
      this.torrentSeedOpen = false;
      this.loadSeedRecommendations(seed);
    },

    async loadSeedRecommendations(seed = this.torrentSeedSelected) {
      if (!seed) return;
      this.torrentRecommendationsLoading = true;
      this.torrentRecommendationsStatus = `Finding titles like ${seed.title || 'that'}…`;
      try {
        const data = await API.torrentRecommendationsFromSeed(seed);
        this.torrentRecommendations = this.normalizeRecommendationSections(data.sections || []);
        const err = (data.errors || [])[0]?.message || '';
        this.torrentRecommendationsStatus = this.torrentRecommendations.length
          ? ''
          : (err || 'No similar titles found.');
      } catch (e) {
        this.torrentRecommendations = [];
        this.torrentRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.torrentRecommendationsLoading = false;
      }
    },

    normalizeRecommendationSections(sections = []) {
      return (sections || [])
        .filter(s => (s.items || []).length)
        .map((section, index) => ({
          ...section,
          id: section.id || section.key || String(section.title || section.name || `section-${index}`).toLowerCase().replace(/[^a-z0-9]+/g, '-') || `section-${index}`,
        }));
    },

    async findSimilarFromSeedInput() {
      if (this.torrentSeedSelected) {
        await this.loadSeedRecommendations(this.torrentSeedSelected);
        return;
      }
      if (this.torrentSeedResults.length) {
        this.selectTorrentSeed(this.torrentSeedResults[0]);
        return;
      }
      await this.searchTorrentSeeds();
      if (this.torrentSeedResults.length) this.selectTorrentSeed(this.torrentSeedResults[0]);
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      this.page = 1;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, this.page);
        this.results = this.visibleTorrentCandidates(data.results || []);
        this.status = this.results.length
          ? this.resultStatus({ ...data, results: this.results })
          : (this.hiddenLowQualityCount ? `Only lower-quality torrents were found. ${this.hiddenLowQualityCount} below 1080p hidden.` : this.resultStatus(data));
        if (this.results.length) this.openTorrentDetail(this.results[0], 'search');
      } catch (e) {
        this.status = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
    },

    async loadMore() {
      this.page++;
      this.loading = true;
      try {
        const data = await API.torrentSearch(this.query.trim(), this.source, this.category, this.page);
        this.results = this.results.concat(this.visibleTorrentCandidates(data.results || []));
        this.status = this.resultStatus({ ...data, results: this.results });
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
    },

    async download(item) {
      const key = this.dlKey(item);
      if (this._dl[key]) return;
      if (!this.hasValidMagnet(item)) {
        Alpine.store('app').toast('This result did not include a valid magnet link. Try another source/result.', 'bad', 7000);
        return;
      }
      if (this.downloadRules.confirm_downloads) return this.confirmDownload(item);
      return this.queueDownload(item);
    },

    hasValidMagnet(item) {
      return String(item?.magnet || '').trim().startsWith('magnet:');
    },

    profileForItem(item) {
      const profiles = Alpine.store('queue').torrentProfiles || [];
      return profiles.find(p => p.category === item.category || p.id === item.category) || profiles.find(p => p.id === 'movies') || null;
    },

    downloadWarning(item) {
      const sizeGb = Number(item?.size_bytes || 0) / 1e9;
      const threshold = Number(this.downloadRules.warn_large_gb || 0);
      if (threshold && sizeGb >= threshold) return `Large download: ${sizeGb.toFixed(1)} GB.`;
      const storage = Alpine.store('queue').torrentHealth?.storage || {};
      if (storage.free_gb != null && sizeGb && Number(storage.free_gb) < sizeGb + 5) return `Storage warning: ${storage.free_gb} GB free.`;
      return '';
    },

    confirmDownload(item) {
      const profile = this.profileForItem(item);
      const storage = Alpine.store('queue').torrentHealth?.storage || {};
      const warning = this.downloadWarning(item);
      const canQueue = this.hasValidMagnet(item);
      Alpine.store('mediaDetail').show({
        kind: item.category || 'torrent',
        title: item.title || 'Download',
        sub: [item.source, item.category, item.size_bytes ? fmtBytes(item.size_bytes) : ''].filter(Boolean).join(' · '),
        summary: !canQueue ? 'This search result is missing a valid magnet link. Pick another result or source.' : (warning || 'Confirm the profile and queue this torrent into Transmission.'),
        tone: !canQueue ? 'bad' : (warning ? 'warn' : ''),
        facts: [
          { label: 'Profile', value: profile?.label || item.category || 'Torrent' },
          { label: 'Destination', value: profile?.destination || 'Review' },
          { label: 'Library scan', value: profile?.auto_scan && profile.auto_scan !== 'none' ? profile.auto_scan : 'Manual' },
          { label: 'Free space', value: storage.free_gb != null ? `${storage.free_gb} GB` : 'Unknown' },
          { label: 'Seeders', value: String(item.seeders ?? '') },
          { label: 'Magnet', value: canQueue ? 'Available' : 'Missing' },
        ].filter(row => row.value !== ''),
      }, [
        { label: 'Queue Download', primary: true, disabled: !canQueue, handler: () => this.queueDownload(item) },
        { label: 'Do Not Confirm Again', disabled: !canQueue, handler: () => { this.downloadRules.confirm_downloads = false; localStorage.setItem('hl_torrent_download_rules', JSON.stringify(this.downloadRules)); this.queueDownload(item); } },
      ]);
    },

    async queueDownload(item) {
      const key = this.dlKey(item);
      if (this._dl[key]) return;
      if (!this.hasValidMagnet(item)) {
        Alpine.store('app').toast('This result did not include a valid magnet link. Try another source/result.', 'bad', 7000);
        return false;
      }
      if (Object.prototype.hasOwnProperty.call(item, 'seeders') && Number(item.seeders || 0) <= 0) {
        Alpine.store('app').toast('This torrent reports no seeders and is unlikely to start. Choose a seeded result instead.', 'bad', 7500);
        return false;
      }
      const itemKind = this.torrentMediaKind(item);
      if (['tv', 'anime'].includes(itemKind) && this.torrentDetailDownloadScope === 'episode'
          && !this.torrentEpisodeCandidateMatches(item, Number(this.torrentDetailSeason || 1), Number(this.torrentDetailEpisode || 1))) {
        Alpine.store('app').toast(`That source does not explicitly match S${String(Number(this.torrentDetailSeason || 1)).padStart(2, '0')}E${String(Number(this.torrentDetailEpisode || 1)).padStart(2, '0')}. Choose an exact episode source.`, 'bad', 8500);
        return false;
      }
      const duplicateAllowed = await this.ensureTorrentDuplicateAllowed(item);
      if (!duplicateAllowed) {
        Alpine.store('app').toast(this.torrentDuplicateStatus || 'Already in Jellyfin, so this was not queued.', 'bad', 7000);
        return false;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const profile = this.downloadRules.auto_profile ? this.profileForItem(item) : null;
        const data = await API.torrentDownload(item.magnet, this.torrentQueueTitle(item), item.category, {
          ...(profile ? { profile_id: profile.id } : {}),
          media_title: item.mediaTitle || item.searchTitle || this.torrentCinemaTitle(item),
          media_cover_url: this.torrentHistoryRealCover(item.posterUrl) || this.torrentHistoryRealCover(this.selectedTorrent?.posterUrl),
          media_year: item.year || String(item.release_date || item.first_air_date || '').slice(0, 4),
          media_type: this.torrentMediaKind(item),
          season: (this.torrentMediaKind(item) === 'tv' || this.torrentMediaKind(item) === 'anime') ? parseInt(this.torrentDetailSeason || item.season || '1', 10) : null,
          episode: this.torrentDetailDownloadScope === 'episode' ? parseInt(this.torrentDetailEpisode || item.episode || '1', 10) : null,
          allow_duplicate_episode: this.torrentDetailDownloadScope === 'episode' && this.torrentDuplicateEpisodeOverride,
          seasons: this.mobileTorrentScope === 'bundle' ? this.torrentMobileBundleSeasons(item) : [],
        });
        const releaseName = item.torrentTitle || item.title || 'Torrent';
        this.torrentLastQueued = {
          key,
          media: this.torrentCinemaTitle(item),
          release: releaseName,
          facts: this.torrentReleaseFacts(item),
          at: Date.now(),
        };
        Alpine.store('app').toast(`Downloading ${releaseName}`, 'ok', 5000);
        await Alpine.store('queue').poll?.();
        this.scheduleTorrentKickstart(data?.id);
        this.torrentDuplicateEpisodeOverride = false;
        this.torrentEpisodeOverridePending = null;
        this.torrentMobileShowQueue();
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    torrentQueueTitle(item = this.selectedTorrent || {}) {
      const kind = this.torrentMediaKind(item);
      const title = (item.mediaTitle || item.searchTitle || this.torrentCinemaTitle(item) || item.title || 'Torrent').replace(/\s+\(\d{4}\)\s*$/, '').trim();
      if (kind === 'tv' || kind === 'anime') {
        const bundleSeasons = this.mobileTorrentScope === 'bundle' ? this.torrentMobileBundleSeasons(item) : [];
        if (bundleSeasons.length > 1) return `${title} Seasons ${bundleSeasons.join('-')}`;
        const season = String(this.torrentDetailSeason || item.season || 1).padStart(2, '0');
        if (this.torrentDetailDownloadScope === 'episode') {
          const episode = String(this.torrentDetailEpisode || item.episode || 1).padStart(2, '0');
          return `${title} S${season}E${episode}`;
        }
        const part = Math.max(0, Number(this.torrentDetailPart || 0));
        return `${title} S${season}${part ? ` Part ${part}` : ''}`;
      }
      return item.title || title;
    },

    scheduleTorrentKickstart(id) {
      if (!id) return;
      (this._queueKickstartTimers[id] || []).forEach(timer => clearTimeout(timer));
      const timers = [250, 1200, 3200, 5600].map((delay, index) => window.setTimeout(async () => {
        const restarted = await this.resumeQueuedTorrent(id, { quiet: index < 3 });
        if (index === 3) {
          await Alpine.store('queue').poll?.();
          const item = (Alpine.store('queue')?.torrentItems || []).find(row => String(row.id) === String(id));
          if (item && this.torrentCinemaQueueCanKickstart(item) && !restarted) {
            Alpine.store('app').toast('Torrent is still waiting on Transmission. Open Queue for Retry or try another source if the magnet never finds peers.', 'warn', 9000);
          }
        }
      }, delay));
      this._queueKickstartTimers[id] = timers;
    },

    async resumeQueuedTorrent(id, opts = {}) {
      if (!id) return;
      try {
        await Alpine.store('queue').poll?.();
        const item = (Alpine.store('queue')?.torrentItems || []).find(row => String(row.id) === String(id));
        if (!item) return false;
        const status = String(item?.status || '').toLowerCase();
        const action = String(item?.primary_action || '').toLowerCase();
        const progress = Number(item?.progress || 0);
        const detail = [item?.status_message, item?.health_detail, item?.diagnostic].filter(Boolean).join(' ').toLowerCase();
        const shouldRetry = action === 'resume'
          || ['paused', 'stalled', 'stopped'].includes(status)
          || (status === 'queued' && progress <= 1 && /metadata|peer|transmission|stopped|paused/.test(detail));
        if (shouldRetry) {
          await API.torrentRetry(id);
          await Alpine.store('queue').poll?.();
          if (!opts.quiet) Alpine.store('app').toast('Asked Transmission to resume the torrent again.', 'info', 3200);
          return true;
        }
        return false;
      } catch (e) {
        console.warn('Torrent auto-resume failed', e);
        if (!opts.quiet) Alpine.store('app').toast(e.message || 'Could not resume the torrent yet.', 'warn', 6500);
        return false;
      }
    },

    async searchRecommendation(item) {
      if (!item) return;
      this.setSection('search');
      this.query = item.searchQuery || item.title || '';
      this.category = 'all';
      this.source = 'all';
      this.status = `Searching torrents for ${this.query}…`;
      Alpine.store('app').toast(`Searching: ${this.query}`, 'info', 1800);
      await new Promise(resolve => Alpine.nextTick(resolve));
      await new Promise(resolve => requestAnimationFrame(resolve));
      const searchCard = document.getElementById('torrentSearchCard');
      searchCard?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      await this.search();
      if (this.results.length) {
        this.openTorrentDetail(this.results[0], 'recommendations');
        return;
      }
      requestAnimationFrame(() => searchCard?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    recommendationMeta(item) {
      const bits = [];
      if (item.type) bits.push(item.type === 'tv' ? 'TV' : 'Movie');
      if (item.year) bits.push(item.year);
      if (item.rating) bits.push(`TMDB ${item.rating}`);
      return bits.join(' • ');
    },

    async _loadLists() {
      this.listsLoading = true;
      this.listsStatus = 'Loading lists…';
      try {
        const data = await API.userLists('torrents');
        this.lists = data.lists || [];
        this.listsStatus = this.lists.length ? '' : 'No lists yet.';
      } catch (e) {
        this.lists = [];
        this.listsStatus = e.message || 'Lists unavailable';
      } finally {
        this.listsLoading = false;
      }
    },

    async createList() {
      const name = this.newListName.trim();
      if (!name) return;
      try {
        const data = await API.userListCreate('torrents', name);
        this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
        this.newListName = '';
        Alpine.store('app').toast('List created', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async createDefaultList() {
      const data = await API.userListCreate('torrents', 'Watchlist');
      this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
      return data.list;
    },

    requestDeleteList(list) {
      this.confirmDeleteListId = list?.id || '';
    },

    cancelDeleteList() {
      this.confirmDeleteListId = '';
    },

    async deleteList(list) {
      if (this.confirmDeleteListId !== list.id) {
        this.requestDeleteList(list);
        return;
      }
      try {
        await API.userListDelete('torrents', list.id);
        this.lists = this.lists.filter(l => l.id !== list.id);
        this.confirmDeleteListId = '';
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async removeListItem(list, item) {
      try {
        const data = await API.userListRemove('torrents', list.id, item.id);
        this.lists = this.lists.map(l => l.id === list.id ? data.list : l);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async moveListItem(fromList, item, toListId) {
      if (!fromList || !item || !toListId || toListId === fromList.id) return;
      try {
        const data = await API.userListMove('torrents', fromList.id, item.id, toListId);
        await this._loadLists();
        Alpine.store('app').toast('Moved to ' + (data.list?.name || 'list'), 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    startListDrag(list, item) {
      this.draggedListItem = { listId: list.id, itemId: item.id };
    },

    async dropListItem(targetList) {
      const drag = this.draggedListItem;
      this.draggedListItem = null;
      if (!drag || !targetList || drag.listId === targetList.id) return;
      const source = this.lists.find(l => l.id === drag.listId);
      const item = source?.items?.find(i => i.id === drag.itemId);
      if (source && item) await this.moveListItem(source, item, targetList.id);
    },

    async addRecommendationToList(item) {
      const listId = this.listAddTarget[item.id] || this.lists[0]?.id;
      try {
        await window.PiMediaLists.add(this, 'torrents', {
          title: item.title,
          year: item.year,
          tmdbId: item.tmdbId,
          type: item.type,
          subtitle: this.recommendationMeta(item),
          coverUrl: item.posterUrl,
          source: 'recommendation',
          searchQuery: item.searchQuery || item.title,
        }, { defaultName: 'Watchlist', listId });
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async addSearchResultToList(item) {
      try {
        await window.PiMediaLists.add(this, 'torrents', {
          title: item.title,
          subtitle: [item.source, item.size_bytes ? fmtBytes(item.size_bytes) : '', item.seeders != null ? `${item.seeders} seeders` : ''].filter(Boolean).join(' · '),
          source: item.source || 'torrent-search',
          searchQuery: item.title,
        }, { defaultName: 'Watchlist' });
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    dlKey(item) {
      item = item || {};
      return item.info_hash || item.magnet || item.title;
    },

    // Short facts for the release PiMedia is about to download, so the
    // person can see it is the right thing before and after they tap.
    torrentReleaseFacts(item = this.selectedTorrent) {
      if (!item) return [];
      const size = item.size || (item.size_bytes && typeof fmtBytes === 'function' ? fmtBytes(item.size_bytes) : '');
      return [
        this.torrentQualityLabel(item),
        size,
        item.seeders != null ? `${item.seeders} seeders` : '',
        this.sourceLabel(item.source),
      ].filter(Boolean);
    },

    torrentReleaseScopeText() {
      const title = this.torrentCinemaTitle(this.selectedTorrent || {});
      const kind = this.torrentMediaKind(this.selectedTorrent);
      if (kind === 'movie') return `${title} · full movie`;
      const season = `Season ${Number(this.torrentDetailSeason || 1)}`;
      const scope = this.mobileTorrentScope;
      if (scope === 'bundle') return `${title} · all ${this.torrentMobileBundleSeasons().length || ''} seasons`.replace('all  seasons', 'all seasons');
      if (scope === 'episode') return `${title} · ${season}, episode ${Number(this.torrentDetailEpisode || 1)}`;
      if (scope === 'missing') return `${title} · ${season}, only missing episodes`;
      if (scope === 'released') return `${title} · ${season}, released episodes`;
      return `${title} · ${season}`;
    },

    torrentPlanState() {
      if (this.alternativesLoading || this.torrentSeasonPlanLoading || this.torrentDuplicateLoading) return 'checking';
      if (this.selectedTorrent && this._dl[this.dlKey(this.selectedTorrent)]) return 'starting';
      if (this.torrentLastQueued && this.selectedTorrent && this.torrentLastQueued.key === this.dlKey(this.selectedTorrent)) return 'queued';
      if (this.torrentManualModeActive() && !this.manualTorrentSelectionKey) return 'pick';
      if (!this.selectedTorrent || (!this.hasValidMagnet(this.selectedTorrent) && this.torrentMediaKind(this.selectedTorrent) === 'movie')) return 'none';
      return 'ready';
    },

    torrentQualityLabel(item = {}) {
      const text = String(item?.torrentTitle || item?.title || item?.name || '');
      const match = text.match(/\b(2160p|4k|uhd|1080p|720p|576p|480p|360p)\b/i);
      if (!match) return '';
      return /^(4k|uhd)$/i.test(match[1]) ? '2160p' : match[1].toLowerCase();
    },

    sourceLabel(name) {
      return {
        all: 'Fast Sources',
        piratebay: 'PirateBay',
        nyaa: 'Nyaa',
        '1337x': '1337x',
        audiobookbay: 'AudioBookBay',
      }[name] || name;
    },

    torrentQualityBadges(item) {
      const badges = [];
      const seeders = Number(item?.seeders || 0);
      const leechers = Number(item?.leechers || 0);
      if (item?.is_trusted) badges.push({ label: 'Trusted', cls: 'ok' });
      if (seeders >= 100) badges.push({ label: 'High seeds', cls: 'ok' });
      else if (seeders >= 20) badges.push({ label: 'Healthy', cls: 'info' });
      else if (seeders === 0) badges.push({ label: 'No seeds', cls: 'bad' });
      else if (seeders < 5) badges.push({ label: 'Low seeds', cls: 'warn' });
      if (leechers > seeders * 3 && leechers > 10) badges.push({ label: 'Busy', cls: 'warn' });
      if (String(item?.source || '').toLowerCase() === 'nyaa') badges.push({ label: 'Anime source', cls: 'info' });
      const kind = this.torrentMediaKind(item);
      if (kind === 'anime' || kind === 'tv') {
        const coverage = this.torrentCandidateEpisodeCoverage(item);
        const released = this.torrentDetailReleasedEpisodeCount();
        if (coverage) badges.unshift({
          label: released > 0 && coverage.start <= 1 && coverage.end >= released ? `All released · E${coverage.start}–E${coverage.end}` : `E${coverage.start}–E${coverage.end}`,
          cls: released > 0 && coverage.start <= 1 && coverage.end >= released ? 'ok' : 'info',
        });
        const part = this.torrentCandidatePart(item);
        if (part) badges.unshift({ label: `Part ${part}`, cls: 'info' });
      }
      return badges.slice(0, 4);
    },

    resultStatus(data) {
      const results = data.results || [];
      const count = results.length;
      const sourceNames = (data.sources || [])
        .map(name => this.sourceLabel(name))
        .filter(Boolean)
        .join(', ');
      const suffix = sourceNames ? ` from ${sourceNames}` : '';
      return count ? `${count} result${count !== 1 ? 's' : ''}${suffix}` : `No results${suffix}`;
    },

    fmtSize: fmtBytes,
    fmtDate,
  };
}
