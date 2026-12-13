function musicCinemaView() {
  let artworkObserver = null;
  let artworkTargets = new WeakMap();
  const artworkRetryTimers = new Map();
  let artworkEpoch = 0;
  return {
    section: 'discover',
    query: '',
    podcast: typeof podcastsView === 'function' ? podcastsView() : null,
    type: 'all',
    suggestions: [],
    suggestionsOpen: false,
    suggestionsOwner: '',
    suggestionsLoading: false,
    searchLoading: false,
    recommendationStatus: '',
    recommendationsLoading: false,
    recSections: [],
    providers: [],
    selected: null,
    selectedSource: null,
    sourceResults: [],
    detailTracks: [],
    sourceLoading: false,
    sourceStatus: '',
    manualQuery: '',
    queueItems: [],
    libraryItems: [],
    libraryVisibleLimit: 60,
    librarySelected: null,
    libraryMobilePane: 'songs',
    libraryLoading: false,
    libraryCacheStatus: '',
    libraryFilter: '',
    libraryFavoritesOnly: false,
    librarySort: 'recent',
    libraryEditing: false,
    libraryEditForm: { artist: '', album: '', track: '' },
    libraryEditStatus: '',
    libraryEditLoading: false,
    libraryDeleteLoading: false,
    musicLibraryConfirmOpen: false,
    musicLibraryConfirmItem: null,
    playlistItems: [],
    playlistCount: null,
    offlineMusicItems: [],
    offlineMusicBusy: '',
    offlineMusicStatus: '',
    _offlineMusicLoad: 0,
    _savedPlaylistRequest: null,
    savedPlaylistIndex: [],
    playlistSelected: null,
    playlistLoading: false,
    playlistDetailLoading: false,
    playlistSaving: false,
    playlistDeleting: false,
    playlistDeleteConfirm: false,
    playlistUndo: null,
    playlistAddQuery: '',
    playlistAddOpen: false,
    playlistTrackFilter: '',
    playlistMutationIndex: -1,
    playlistStatus: '',
    playlistSaveBusy: false,
    playlistSaveStatus: '',
    playlistRecommendations: [],
    playlistRecommendationLoading: false,
    playlistRecommendationStatus: '',
    playlistRecommendationSelected: {},
    playlistRecommendationBusy: false,
    playlistRecommendationTheme: { artists: [], genres: [] },
    playlistViewer: '',
    newPlaylistName: '',
    playlistFormName: '',
    csvPlaylistName: 'Imported playlist',
    csvFile: null,
    csvFileName: '',
    csvLoading: false,
    csvHint: '',
    csvSkipped: [],
    csvPreview: null,
    csvMakePlaylist: true,
    csvRecoveryId: '',
    csvRecovery: null,
    csvRecoveryTrack: null,
    csvRecoveryMatches: [],
    csvRecoveryLoading: false,
    csvRecoveryError: '',
    repairItems: [],
    repairSelected: null,
    repairForm: { artist: '', album: '', track: '', artwork: 'suggested' },
    repairArtworkCandidates: [],
    repairHistory: [],
    repairAllResults: [],
    repairLoading: false,
    repairAllLoading: false,
    _sectionHistory: [],
    _sectionForward: [],
    _suppressSectionHistory: false,
    repairStatus: '',
    repairAllSummary: null,
    mobileAppSwitcherOpen: false,
    mobilePlayerOpen: false,
    mobileSourceOpen: false,
    mobileQueueSelected: null,
    mobileRepairOpen: false,
    mobilePlaylistPickerOpen: false,
    mobilePlaylistPickerBusy: '',
    playlistPickerTrack: null,
    playlistPickerQuery: '',
    playlistPickerNaming: false,
    playlistPickerNewName: '',
    playlistPickerAdded: '',
    songMenuOpen: false,
    radioSeed: null,
    radioItems: [],
    radioLoading: false,
    radioStatus: '',
    radioIncludeLibrary: (() => { try { return localStorage.getItem('hl_music_radio_library') === '1'; } catch { return false; } })(),
    _radioSeq: 0,
    _radioPollTimer: null,
    _radioQueueKey: '',
    forYouFilter: 'all',
    songMenuItem: null,
    songMenuTarget: null,
    songMenuX: 0,
    songMenuY: 0,
    songMenuDesktop: false,
    _songMenuTimer: null,
    _songMenuPointer: null,
    _songMenuSuppressClick: false,
    desktopAppSwitcherOpen: false,
    desktopPlayerOpen: false,
    desktopLibraryMode: 'songs',
    musicAlbum: null,
    desktopPlaylistEditing: false,
    mobileLibraryMode: 'songs',
    mobileLibraryHeading: '',
    _mobileLibraryObserver: null,
    _mobilePlayerTouchY: 0,
    _mobilePlayerSwipeDy: 0,
    _mobilePlayerSwipeStartedAt: 0,
    _mobilePlayerSwipeEligible: false,
    artworkCache: {},
    _artworkResolved: {},
    _artworkPending: {},
    _artworkQueue: [],
    _artworkActive: 0,
    _artworkPersistTimer: null,
    suggestionCache: {},
    musicCarouselEdges: {},
    _musicCarouselDrag: null,
    _musicCarouselSuppressUntil: 0,
    _musicCarouselRemoveWindowDrag: null,
    _suggestTimer: null,
    _suggestSeq: 0,
    _requesting: {},
    _previewEventsBound: false,
    _authResetBound: false,
    _playlistUndoTimer: null,
    _playlistRecommendationSeq: 0,
    _libraryLoadSeq: 0,

    async lazyInit() {
      this.resetMusicUserState();
      this.loadCachedLibrary();
      if (!this._publicPlaylistRefreshBound) {
        this._publicPlaylistRefreshBound = true;
        const refreshPublicPlaylists = () => {
          if (document.hidden || Alpine.store('app')?.offlineMode ||
              Alpine.store('app')?.activeTab !== 'music_cinema' || this.playlistLoading) return;
          if (this.section === 'playlists' || this.section === 'library' && this.mobileLibraryMode === 'playlists') this.loadPlaylists(false);
        };
        document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshPublicPlaylists(); });
        window.setInterval(refreshPublicPlaylists, 20000);
      }
      window.addEventListener('pimedia:music-changed', () => {
        this._libraryLoadSeq++;
        this.libraryLoading = false;
        this.loadLibrary(true);
        if (this.playlistSelected?.id) this.loadPlaylistDetail(this.playlistSelected.id);
      });
      window.addEventListener('pimedia:music-removed', () => {
        this._libraryLoadSeq++;
        this.libraryLoading = false;
        this.libraryItems = API.musicLibraryVisible(this.libraryItems);
        this.playlistItems = API.musicLibraryVisible(this.playlistItems);
        if (this.playlistSelected) this.playlistSelected = API.musicLibraryVisible(this.playlistSelected);
        if (this.librarySelected && !API.musicLibraryVisible([this.librarySelected]).length) {
          this.librarySelected = this.libraryItems[0] || null;
          this.selected = this.librarySelected;
        }
        this.cacheLibrary(this.libraryItems);
      });
      this.loadCachedRecommendations();
      this.bindPreviewPlayerEvents();
      this.loadSavedPlaylistIndex();
      this.loadOfflineMusic().then(() => {
        if (this.offlineMusicItems.length && !Alpine.store('app')?.offlineMode) this.refreshSavedPlaylists().catch(() => {});
      });
      window.addEventListener('pimedia:offline-downloads-changed', ({ detail }) => {
        if (detail?.kind && detail.kind !== 'music') return;
        const firstDownload = !this.offlineMusicItems.length && !detail?.removed;
        this.loadOfflineMusic();
        if (firstDownload && !Alpine.store('app')?.offlineMode) this.refreshSavedPlaylists().catch(() => {});
      });
      window.addEventListener('pimedia:offline-mode-change', ({ detail }) => {
        this.loadOfflineMusic();
        if (!detail?.offline && Alpine.store('app')?.activeTab === 'music_cinema') {
          this.loadLibrary(false);
          if (this.section === 'playlists') this.loadPlaylists(false);
          else if (this.offlineMusicItems.length) this.refreshSavedPlaylists().catch(() => {});
        }
      });
      if (!this._authResetBound) {
        this._authResetBound = true;
        window.addEventListener('pimedia:auth-changed', () => {
          this.resetMusicUserState();
          this.loadSavedPlaylistIndex();
          if (Alpine.store('app')?.authed) this.loadOfflineMusic();
        });
      }
      if (!this._homeOpenBound) {
        this._homeOpenBound = true;
        window.addEventListener('pimedia:home-open', event => this.handleHomeOpen(event.detail || {}));
        window.addEventListener('pimedia:app-back', event => this.handleMusicCinemaBack(event));
        this.consumePendingHomeOpen();
      }
      // Paint Discover immediately. Provider and queue data can hydrate in the
      // background, and the small library preview avoids pulling thousands of
      // songs before the first mobile frame is usable.
      if (Alpine.store('app')?.offlineMode) return;
      this.loadLibraryPreview(false);
      this.loadRecommendations(false);
      const loadExtras = () => {
        Promise.allSettled([
          this.loadProviders(),
          this.loadQueue(),
          this.loadPlaylistSummary(),
        ]);
      };
      if ('requestIdleCallback' in window) window.requestIdleCallback(loadExtras, { timeout: 900 });
      else window.setTimeout(loadExtras, 250);
    },

    resetMusicUserState() {
      this.resetMusicArtworkRequests();
      this.csvRecoveryId = '';
      this.csvRecovery = this.csvRecoveryTrack = null;
      this.csvRecoveryMatches = [];
      this.csvRecoveryLoading = false;
      this.csvRecoveryError = '';
      clearTimeout(this._playlistUndoTimer);
      clearTimeout(this._artworkPersistTimer);
      this._playlistUndoTimer = null;
      this._artworkPersistTimer = null;
      this._libraryLoadSeq += 1;
      this.section = 'discover';
      this.libraryItems = [];
      this.libraryVisibleLimit = 60;
      this.librarySelected = null;
      this.libraryMobilePane = 'songs';
      this.libraryCacheStatus = '';
      this.playlistItems = [];
      this.playlistCount = null;
      ++this._offlineMusicLoad;
      this.releaseOfflineMusicArtwork(this.offlineMusicItems);
      this.offlineMusicItems = [];
      this.savedPlaylistIndex = [];
      this.offlineMusicBusy = '';
      this.playlistSelected = null;
      this.playlistViewer = '';
      this.playlistStatus = '';
      this.playlistFormName = '';
      this.playlistDeleteConfirm = false;
      this.playlistUndo = null;
      this.playlistAddQuery = '';
      this.playlistAddOpen = false;
      this.playlistTrackFilter = '';
      this.repairItems = [];
      this.repairSelected = null;
      this.mobileAppSwitcherOpen = false;
      this.mobilePlayerOpen = false;
      this.mobileSourceOpen = false;
      this.mobileQueueSelected = null;
      this.mobileRepairOpen = false;
      this.mobilePlaylistPickerOpen = false;
      this.mobilePlaylistPickerBusy = '';
      this.playlistPickerTrack = null;
      this.closeSongMenu();
      this.desktopAppSwitcherOpen = false;
      this.desktopPlayerOpen = false;
      this.desktopLibraryMode = 'songs';
      this.desktopPlaylistEditing = false;
      this.mobileLibraryMode = 'songs';
      this.mobileLibraryHeading = '';
      this._mobilePlayerTouchY = 0;
      this._mobilePlayerSwipeDy = 0;
      this._mobilePlayerSwipeStartedAt = 0;
      this._mobilePlayerSwipeEligible = false;
      this.artworkCache = {};
      this._artworkResolved = {};
      this._artworkPending = {};
      this._artworkQueue = [];
      this._artworkActive = 0;
      this.loadArtworkFallbackCache();
    },

    bindPreviewPlayerEvents() {
      if (this._previewEventsBound) return;
      this._previewEventsBound = true;
      window.addEventListener('music-preview-add-current', event => this.importPreviewCurrent(event.detail || {}));
      window.addEventListener('music-preview-open-current', event => this.openPreviewCurrent(event.detail || {}));
      window.addEventListener('pimedia:music-player-open', () => {
        if (window.matchMedia?.('(max-width: 760px)')?.matches) this.mobilePlayerOpen = true;
        else this.desktopPlayerOpen = true;
      });
    },

    setSection(section) {
      // On desktop, music transfers are part of the shared Downloads app.
      if (section === 'queue' && !window.matchMedia?.('(max-width: 760px)')?.matches) return Alpine.store('app')?.showTab?.('queue');
      const next = ['discover', 'search', 'detail', 'queue', 'library', 'playlists', 'repair', 'podcasts', 'radio', 'foryou'].includes(section) ? section : 'discover';
      this.musicAlbum = null;
      const previous = this.section;
      if (next !== this.section && !this._suppressSectionHistory) {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      this.section = next;
      if (this.savedDesktopLibrary()) {
        if (next === 'library') this.playlistTrackFilter = '';
        if (next === 'playlists') this.selectPlaylist(this.displayedPlaylist());
        return;
      }
      if (next === 'queue') this.loadQueue();
      if (next === 'library') {
        if (previous !== 'library') this.libraryMobilePane = 'songs';
        this.loadLibrary(false);
      }
      if (next === 'playlists') Promise.allSettled([this.loadLibrary(false), this.loadPlaylists(false)]);
      if (next === 'repair') Promise.allSettled([this.loadRepair(false), this.loadRepairHistory()]);
    },

    async mobileOpenSearch(focus = true) {
      this.setSection('search');
      this.suggestionsOpen = true;
      this.suggestionsOwner = 'mobile-search';
      if (!this.suggestions.length) this.suggestions = this.defaultSuggestions();
      if (focus) Alpine.nextTick(() => document.querySelector('.musicMobileV2 [data-mobile-music-search]')?.focus());
    },

    async mobileSubmitSearch() {
      const q = this.query.trim();
      if (!q) {
        Alpine.store('app')?.toast?.('Enter an artist, album, or song', 'warn');
        return;
      }
      this.setSection('search');
      await this.submitSearch();
    },

    mobileVisitApp(tab) {
      this.mobileAppSwitcherOpen = false;
      this.desktopAppSwitcherOpen = false;
      if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.();
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab !== 'music_cinema') Alpine.store('app')?.showTab?.(tab);
    },

    desktopVisitApp(tab) {
      this.desktopAppSwitcherOpen = false;
      this.mobileVisitApp(tab);
    },

    desktopSetLibraryMode(mode = 'songs') {
      this.desktopLibraryMode = ['songs', 'albums', 'artists'].includes(mode) ? mode : 'songs';
      this.libraryFilter = '';
      this.resetLibraryWindow();
    },

    // ── Streaming-style home + album page (desktop) ──
    musicGreeting() {
      const hour = new Date().getHours();
      const part = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
      const name = String(Alpine.store('app')?.user?.display_name || Alpine.store('app')?.user?.username || '').trim();
      return name ? `${part}, ${name.split(/\s+/)[0]}` : part;
    },

    musicRecentAlbums(limit = 12, kind = 'album') {
      const rows = new Map();
      for (const item of this.libraryItems || []) {
        const label = String(kind === 'artist' ? this.libraryArtistLabel(item) : this.itemAlbum(item) || '').trim();
        if (!label) continue;
        const key = `${kind}:${kind === 'artist' ? this.libraryArtistKey(label) : label.toLowerCase()}`;
        const row = rows.get(key);
        if (row) {
          row.count += 1;
          if (!this.coverUrl(row.item) && this.coverUrl(item)) row.item = item;
          continue;
        }
        if (rows.size >= limit) continue;
        rows.set(key, { key, kind, label, count: 1, item, artist: this.itemArtist(item) });
      }
      return [...rows.values()];
    },

    musicOpenCollection(row) {
      if (!row) return;
      this.musicAlbum = row;
      Alpine.nextTick(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    },

    musicAlbumTracks() {
      const row = this.musicAlbum;
      if (!row) return [];
      if (row.kind === 'artist') {
        const artist = this.libraryArtistKey(row.label);
        return this.musicLibraryRows().filter(item => this.libraryArtistKey(this.libraryArtistLabel(item)) === artist);
      }
      const want = String(row.label || '').trim().toLowerCase();
      return this.musicLibraryRows().filter(item => String(this.itemAlbum(item) || '').trim().toLowerCase() === want);
    },

    musicAlbumMeta() {
      const tracks = this.musicAlbumTracks();
      const secs = tracks.reduce((sum, item) => sum + (Number(item.duration) || 0), 0);
      const mins = Math.round(secs / 60);
      const year = tracks.map(item => item.year).find(Boolean);
      return [this.musicAlbum?.kind === 'artist' ? 'Artist' : (this.musicAlbum?.artist || ''), year, `${tracks.length} ${tracks.length === 1 ? 'song' : 'songs'}${mins ? `, ${mins >= 60 ? Math.floor(mins / 60) + ' h ' + (mins % 60) + ' min' : mins + ' min'}` : ''}`].filter(Boolean).join(' · ');
    },

    musicPlayList(list, start = 0, shuffle = false) {
      let rows = (list || []).slice();
      if (shuffle) rows = rows.map(item => [Math.random(), item]).sort((a, b) => a[0] - b[0]).map(pair => pair[1]);
      if (rows[0]?.offline) return this.playSavedTracks(rows, shuffle ? 0 : start);
      const targets = rows.map(item => this.previewLibraryTarget(item)).filter(Boolean);
      const first = targets[shuffle ? 0 : Math.min(start, targets.length - 1)];
      if (!first) { Alpine.store('app')?.toast?.('Nothing here can be played yet.', 'warn'); return; }
      const player = Alpine.store('previewPlayer');
      player?.play(first, shuffle ? targets : targets.slice(Math.min(start, targets.length - 1)));
    },

    desktopLibraryCollections(mode = this.desktopLibraryMode) {
      return this.mobileLibraryCollections(mode).slice(0, 72);
    },

    mobileSetLibraryMode(mode = 'songs') {
      this.mobileLibraryMode = ['songs', 'albums', 'artists', 'playlists', 'offline'].includes(mode) ? mode : 'songs';
      this.mobileLibraryHeading = '';
      this.libraryFilter = '';
      if (this.mobileLibraryMode === 'playlists' && !this.playlistItems.length) this.loadPlaylists(false);
    },

    libraryArtistKey(name) {
      return String(name || '').normalize('NFKC').toLowerCase().replace(/['’]/g, '').replace(/\s+/g, ' ').trim();
    },

    libraryArtistLabel(item) {
      const artist = String(this.itemArtist(item) || '').trim();
      const credited = artist.split(/\s*;\s*|\s+\(?\b(?:feat(?:uring)?|ft)\.?\s+/i, 1)[0].trim();
      const albumArtist = String(item?.albumArtist || '').trim();
      if (artist.includes(',') && albumArtist &&
          this.libraryArtistKey(artist.split(',', 1)[0]) === this.libraryArtistKey(albumArtist)) return albumArtist;
      return credited || artist;
    },

    mobileLibraryCollections(mode = this.mobileLibraryMode) {
      if (mode === 'playlists') {
        return (this.playlistItems || []).map(item => ({
          key: `playlist:${item.id || item.name}`,
          kind: 'playlist',
          label: item.name || 'Playlist',
          sub: `${item.songCount ?? item.trackCount ?? (item.tracks || []).length} songs${item.owner ? ` · ${item.owner}` : ''}`,
          item,
        }));
      }
      const artists = mode === 'artists';
      const accessor = artists ? item => this.libraryArtistLabel(item) : item => this.itemAlbum(item);
      const rows = new Map();
      for (const item of this.musicLibraryRows()) {
        const label = String(accessor(item) || '').trim();
        if (!label) continue;
        const key = `${mode}:${artists ? this.libraryArtistKey(label) : label.toLowerCase()}`;
        const current = rows.get(key) || { key, kind: artists ? 'artist' : 'album', label, count: 0, item };
        if (!this.coverUrl(current.item) && this.coverUrl(item)) current.item = item;
        current.count += 1;
        rows.set(key, current);
      }
      return [...rows.values()]
        .map(row => ({ ...row, sub: `${row.count} ${row.count === 1 ? 'song' : 'songs'}` }))
        .sort((a, b) => a.label.localeCompare(b.label));
    },

    savedDesktopLibrary() {
      return !!Alpine.store('app')?.offlineMode && !window.matchMedia?.('(max-width: 760px)')?.matches;
    },

    musicLibraryRows() {
      return this.savedDesktopLibrary() ? this.offlineMusicItems.filter(item => !item.sharedPlaylistId) : this.libraryItems;
    },

    playlistIndexKey() {
      const owner = API.cacheIdentity();
      return owner ? 'pimedia.saved-playlists:' + owner : '';
    },

    loadSavedPlaylistIndex() {
      try {
        const rows = JSON.parse(localStorage.getItem(this.playlistIndexKey()) || '[]');
        this.savedPlaylistIndex = Array.isArray(rows) ? rows.filter(row => row && Array.isArray(row.tracks)) : [];
      } catch { this.savedPlaylistIndex = []; }
    },

    refreshSavedPlaylists() {
      const owner = API.cacheIdentity();
      if (!owner) return Promise.resolve();
      if (this._savedPlaylistRequest?.owner === owner) return this._savedPlaylistRequest.promise;
      const promise = API.naviPlaylists().then(data => {
        if (owner === API.cacheIdentity()) this.cachePlaylistIndex(data.items || []);
      }).finally(() => {
        if (this._savedPlaylistRequest?.promise === promise) this._savedPlaylistRequest = null;
      });
      this._savedPlaylistRequest = { owner, promise };
      return promise;
    },

    cachePlaylistIndex(playlists = this.playlistItems) {
      if (Alpine.store('app')?.offlineMode) return;
      const previous = new Map(this.savedPlaylistIndex.map(item => [item.id, item.tracks]));
      this.savedPlaylistIndex = playlists.map(item => ({
        id: item.id, name: item.name, tracks: item.tracksLoaded
          ? (item.tracks || []).map(track => String(track.id))
          : previous.get(item.id) || [],
      }));
      const key = this.playlistIndexKey();
      try { if (key) localStorage.setItem(key, JSON.stringify(this.savedPlaylistIndex)); } catch {}
    },

    displayedPlaylists() {
      if (!this.savedDesktopLibrary()) return this.playlistItems;
      const saved = new Map(this.offlineMusicItems.map(song => [String(song.track_id), song]));
      return this.savedPlaylistIndex.map(item => {
        const tracks = item.tracks.map(id => saved.get(id)).filter(Boolean);
        return { ...item, tracks, song_count: tracks.length,
          coverUrls: tracks.map(track => track.cover_object_url).filter(Boolean).slice(0, 4) };
      }).filter(item => item.tracks.length);
    },

    displayedPlaylist() {
      if (!this.savedDesktopLibrary()) return this.playlistSelected;
      const playlists = this.displayedPlaylists();
      return playlists.find(item => item.id === this.playlistSelected?.id) || playlists[0] || null;
    },

    releaseOfflineMusicArtwork(items) {
      for (const item of items) if (item.cover_object_url) URL.revokeObjectURL(item.cover_object_url);
    },

    async loadOfflineMusic() {
      const storage = window.PiMediaOffline;
      if (!storage?.listMusic) return;
      const run = ++this._offlineMusicLoad;
      const owner = API.cacheIdentity();
      try {
        const records = await storage.listMusic();
        const rows = await Promise.all(records.map(async record => ({
          ...record, offline: true,
          cover_object_url: await storage.musicCoverObjectUrl(record).catch(() => ''),
        })));
        if (run !== this._offlineMusicLoad || owner !== API.cacheIdentity()) {
          this.releaseOfflineMusicArtwork(rows);
          return;
        }
        this.releaseOfflineMusicArtwork(this.offlineMusicItems);
        this.offlineMusicItems = rows;
        this.offlineMusicStatus = rows.length
          ? `${rows.length} ${rows.length === 1 ? 'song' : 'songs'} ready without a connection.`
          : 'No songs downloaded to Atrium on this device yet.';
      } catch (error) {
        if (run === this._offlineMusicLoad) this.offlineMusicStatus = error.message || 'Offline music storage is unavailable.';
      }
    },

    playSavedTracks(rows, index = 0) {
      const offline = document.querySelector('.offlinePage');
      if (offline) return Alpine.$data(offline).playOfflineMusic(rows[index], rows.slice(index));
    },

    isMusicOffline(item = null) {
      const trackId = String(item?.track_id || item?.id || item?.selectedSnapshot?.id || '').trim();
      return !!trackId && this.offlineMusicItems.some(row => String(row.track_id || '') === trackId);
    },

    async saveMusicOffline(item = null) {
      const source = item?.selectedSnapshot || item || this.currentPlayerLibraryTrack() || null;
      const target = this.previewLibraryTarget(source);
      const trackId = String(source?.track_id || source?.id || target?.id || '').trim();
      if (!source || !target?.streamUrl || !trackId || this.offlineMusicBusy) return false;
      this.offlineMusicBusy = trackId;
      this.offlineMusicStatus = `Downloading ${this.itemTitle(source)}…`;
      try {
        await window.PiMediaOffline.saveMusic({
          ...source,
          id: trackId,
          track_id: trackId,
          title: this.itemTitle(source),
          artist: this.itemArtist(source),
          album: this.itemAlbum(source),
          coverUrl: this.coverUrl(source),
        }, target.streamUrl, progress => {
          const total = Number(progress?.total || 0);
          const saved = Number(progress?.saved || 0);
          this.offlineMusicStatus = total > 1
            ? `Downloading ${this.itemTitle(source)} · ${Math.min(100, Math.round(saved / total * 100))}%`
            : `Downloading ${this.itemTitle(source)}…`;
        });
        await this.loadOfflineMusic();
        Alpine.store('app').toast(`${this.itemTitle(source)} is ready offline`, 'ok', 5000, { sound: 'offline' });
        return true;
      } catch (error) {
        this.offlineMusicStatus = error.message || 'Could not download this song.';
        Alpine.store('app').toast(this.offlineMusicStatus, 'bad', 7000);
        return false;
      } finally {
        this.offlineMusicBusy = '';
      }
    },

    async removeMusicOffline(item = null) {
      const source = item?.selectedSnapshot || item || this.currentPlayerLibraryTrack() || null;
      const trackId = String(source?.track_id || source?.id || '').trim();
      if (!trackId || this.offlineMusicBusy) return false;
      this.offlineMusicBusy = trackId;
      try {
        await window.PiMediaOffline.removeMusic(trackId);
        await this.loadOfflineMusic();
        Alpine.store('app').toast('Removed offline song', 'ok');
        return true;
      } finally {
        this.offlineMusicBusy = '';
      }
    },

    async mobileOpenLibraryCollection(row) {
      if (!row) return;
      if (row.kind === 'playlist') {
        await this.selectPlaylist(row.item);
        this.libraryMobilePane = 'playlists';
        this.mobileLibraryHeading = row.label;
        return;
      }
      this.mobileLibraryMode = 'songs';
      this.mobileLibraryHeading = row.label;
      this.libraryFilter = row.label;
      this.resetLibraryWindow();
    },

    mobileClearLibraryCollection() {
      this.mobileLibraryHeading = '';
      this.libraryFilter = '';
      this.libraryMobilePane = 'songs';
      this.resetLibraryWindow();
    },

    observeMobileLibrarySentinel(el) {
      if (!el || typeof IntersectionObserver === 'undefined') return;
      this._mobileLibraryObserver?.disconnect?.();
      this._mobileLibraryObserver = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting) || !this.libraryRemainingCount()) return;
        this._mobileLibraryObserver?.unobserve?.(el);
        this.showMoreLibrary();
        window.setTimeout(() => {
          if (this.libraryRemainingCount() && el.isConnected) this._mobileLibraryObserver?.observe?.(el);
        }, 80);
      }, { rootMargin: '280px 0px', threshold: 0.01 });
      this._mobileLibraryObserver.observe(el);
    },

    mobileOpenQueueItem(item) {
      this.mobileQueueSelected = item || null;
    },

    mobileOpenRepair(item) {
      this.selectRepair(item);
      this.mobileRepairOpen = !!item;
    },

    mobileOpenSources(result = this.recommendedSource()) {
      if (result) this.selectSource(result);
      this.mobileSourceOpen = true;
    },

    async mobileImportSource(result) {
      if (result) this.selectSource(result);
      await this.downloadRecommended();
      this.mobileSourceOpen = false;
    },

    mobilePlayerRecommendations() {
      if (!Alpine.store('previewPlayer')?.autoplay || Alpine.store('jam')?.session) return [];
      const player = Alpine.store('previewPlayer');
      const current = player?.item || {};
      const snapshot = current.selectedSnapshot || current.sourceResult || {};
      const currentKey = this.resultIdentity(snapshot) || this.resultIdentity(current);
      const currentArtist = String(this.itemArtist(snapshot) || current.artist || '').toLowerCase();
      const history = this.musicListeningProfile();
      const rows = [...(this.libraryItems || []), ...this.recommendationItems(), ...this.defaultSuggestions()];
      const seen = new Set();
      return rows
        .filter(item => {
          const key = this.resultIdentity(item);
          if (!key || key === currentKey || seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .sort((a, b) => {
          const aArtist = String(this.itemArtist(a) || '').toLowerCase();
          const bArtist = String(this.itemArtist(b) || '').toLowerCase();
          const score = item => {
            const artist = this.canonicalMusicText(this.itemArtist(item));
            const album = this.canonicalMusicText(this.itemAlbum(item), true);
            return Number(artist === this.canonicalMusicText(currentArtist)) * 20
              + Number(history.artists[artist] || 0) * 3
              + Number(history.albums[album] || 0) * 2
              + Number(!!this.previewLibraryTarget(item)) * 4;
          };
          return score(b) - score(a);
        })
        .slice(0, 10);
    },

    musicListeningProfile() {
      const artists = {};
      const albums = {};
      try {
        const username = Alpine.store('app')?.user?.username || 'local';
        const rows = JSON.parse(localStorage.getItem(`hl_music_listening_v2:${username}`) || '[]');
        rows.forEach(row => {
          const weight = Math.max(1, Math.min(12, Number(row.count || 1)));
          const artist = this.canonicalMusicText(row.artist);
          const album = this.canonicalMusicText(row.album, true);
          if (artist) artists[artist] = Number(artists[artist] || 0) + weight;
          if (album) albums[album] = Number(albums[album] || 0) + weight;
        });
      } catch {}
      return { artists, albums };
    },

    mobilePlayerTouchStart(event) {
      const y = Number(event?.touches?.[0]?.clientY || 0);
      const shell = event?.currentTarget;
      this._mobilePlayerTouchY = y;
      this._mobilePlayerSwipeDy = 0;
      this._mobilePlayerSwipeStartedAt = Date.now();
      this._mobilePlayerSwipeEligible = !!y && Number(shell?.scrollTop || 0) <= 2;
    },

    mobilePlayerTouchMove(event) {
      if (!this._mobilePlayerSwipeEligible || !this._mobilePlayerTouchY) return;
      const y = Number(event?.touches?.[0]?.clientY || 0);
      const dy = Math.max(0, y - this._mobilePlayerTouchY);
      if (dy <= 0) return;
      this._mobilePlayerSwipeDy = Math.min(window.innerHeight, dy);
      if (dy > 8) event?.preventDefault?.();
    },

    mobilePlayerTouchEnd(event) {
      if (!this._mobilePlayerSwipeEligible) return this.mobilePlayerTouchCancel();
      const y = Number(event?.changedTouches?.[0]?.clientY || 0);
      const dy = Math.max(this._mobilePlayerSwipeDy, y - this._mobilePlayerTouchY);
      const elapsed = Math.max(1, Date.now() - this._mobilePlayerSwipeStartedAt);
      const dismiss = dy >= 105 || (dy >= 55 && dy / elapsed > .55);
      this._mobilePlayerTouchY = 0;
      this._mobilePlayerSwipeEligible = false;
      if (dismiss) {
        this._mobilePlayerSwipeDy = window.innerHeight;
        window.setTimeout(() => {
          this.mobilePlayerOpen = false;
          this._mobilePlayerSwipeDy = 0;
        }, 180);
        return;
      }
      this._mobilePlayerSwipeDy = 0;
    },

    mobilePlayerTouchCancel() {
      this._mobilePlayerTouchY = 0;
      this._mobilePlayerSwipeDy = 0;
      this._mobilePlayerSwipeStartedAt = 0;
      this._mobilePlayerSwipeEligible = false;
    },

    mobilePlayerSwipeStyle() {
      const dy = Math.max(0, Number(this._mobilePlayerSwipeDy || 0));
      if (!dy) return '';
      const opacity = Math.max(.18, 1 - (dy / Math.max(260, window.innerHeight * .72)));
      return `transform:translate3d(0,${Math.round(dy)}px,0);opacity:${opacity};transition:${this._mobilePlayerTouchY ? 'none' : 'transform .18s ease,opacity .18s ease'}`;
    },

    async mobileOpenPlayerRecommendation(item, preview = false) {
      if (!item) return;
      const libraryTarget = this.recommendationPreviewTarget(item);
      if (libraryTarget?.streamUrl) {
        Alpine.store('previewPlayer')?.play(libraryTarget, this.mobilePlayerRecommendations().map(row => this.recommendationPreviewTarget(row)).filter(Boolean));
        this.mobilePlayerOpen = true;
        return;
      }
      this.mobilePlayerOpen = false;
      await this.openRecommendation(item);
      if (!preview) return;
      const source = this.previewSource();
      if (!source) {
        Alpine.store('app')?.toast?.('No preview source was found for this song', 'warn');
        return;
      }
      this.toggleSourcePreview(source);
      this.mobilePlayerOpen = true;
    },

    libraryTrackFor(source = null) {
      const current = source || Alpine.store('previewPlayer')?.item || {};
      const snapshot = current.selectedSnapshot || current.sourceResult || current;
      const id = String(snapshot.id || current.id || '').trim();
      const title = this.canonicalMusicText(this.itemTitle(snapshot) || current.title, true);
      const artist = this.canonicalMusicText(this.itemArtist(snapshot) || current.artist || current.sub);
      return (this.libraryItems || []).find(row => {
        if (id && String(row.id || row.file_id || '') === id) return true;
        return this.canonicalMusicText(this.itemTitle(row), true) === title
          && (!artist || this.canonicalMusicText(this.itemArtist(row)) === artist);
      }) || null;
    },

    currentPlayerLibraryTrack() {
      return this.libraryTrackFor();
    },

    async openCurrentPlaylistPicker() {
      this.playlistPickerTrack = null;
      this.playlistPickerQuery = '';
      this.playlistPickerNaming = false;
      this.playlistPickerNewName = '';
      this.playlistPickerAdded = '';
      const track = this.playlistPickerTrack || this.currentPlayerLibraryTrack();
      if (!track?.id) {
        Alpine.store('app').toast('Add this song to your library before adding it to a playlist', 'info');
        return;
      }
      this.mobilePlaylistPickerOpen = true;
      if (!this.playlistItems.length && !this.playlistLoading) await this.loadPlaylists(false);
    },

    closePlaylistPicker() {
      this.mobilePlaylistPickerOpen = false;
      this.playlistPickerTrack = null;
      this.playlistPickerQuery = '';
      this.playlistPickerNaming = false;
      this.playlistPickerNewName = '';
      this.playlistPickerAdded = '';
    },

    playlistPickerSong() {
      const track = this.playlistPickerTrack || this.currentPlayerLibraryTrack() || {};
      return { title: this.itemTitle(track) || Alpine.store('previewPlayer')?.item?.title || 'This song', artist: this.itemArtist(track) || Alpine.store('previewPlayer')?.item?.artist || '', track };
    },

    playlistPickerRows() {
      const q = String(this.playlistPickerQuery || '').trim().toLowerCase();
      return (this.playlistItems || [])
        .filter(item => this.playlistCanEdit(item))
        .filter(item => !q || String(item.name || '').toLowerCase().includes(q));
    },

    playlistPickerHasSong(playlist) {
      const id = String((this.playlistPickerTrack || this.currentPlayerLibraryTrack())?.id || '');
      return !!id && (playlist?.tracks || []).some(row => String(row.id || '') === id);
    },

    async createPlaylistFromPicker() {
      const name = String(this.playlistPickerNewName || '').trim();
      if (!name || this.playlistSaving) return;
      this.playlistSaving = true;
      try {
        const data = await API.naviPlaylistCreate(name);
        const item = data.item || null;
        if (!item?.id) throw new Error('Could not create playlist');
        const row = { ...item, is_owner: true, can_edit: true };
        this.playlistItems = [row, ...this.playlistItems.filter(entry => entry.id !== row.id)];
        this.playlistCount = this.playlistItems.length;
        this.playlistPickerNaming = false;
        this.playlistPickerNewName = '';
        await this.addCurrentPlayerTrackToPlaylist({ ...row, tracks: [] });
      } catch (error) {
        Alpine.store('app').toast(error.message || 'Could not create playlist', 'bad');
      } finally {
        this.playlistSaving = false;
      }
    },

    async addCurrentPlayerTrackToPlaylist(playlist) {
      const track = this.playlistPickerTrack || this.currentPlayerLibraryTrack();
      if (!track?.id || !playlist?.id || this.mobilePlaylistPickerBusy) return;
      if (!this.playlistCanEdit(playlist)) {
        Alpine.store('app').toast('That shared playlist is read-only', 'warn');
        return;
      }
      this.mobilePlaylistPickerBusy = String(playlist.id);
      try {
        const detail = playlist.tracks ? playlist : (await API.naviPlaylist(playlist.id)).item;
        if ((detail?.tracks || []).some(row => String(row.id || '') === String(track.id))) {
          Alpine.store('app').toast('This song is already in that playlist', 'info');
          return;
        }
        const data = await API.naviPlaylistUpdate(playlist.id, { add_track_ids: [String(track.id)] });
        this.playlistItems = this.playlistItems.map(row => row.id === playlist.id ? { ...row, ...(data.item || {}) } : row);
        this.cachePlaylistIndex();
        if (this.playlistSelected?.id === playlist.id && data.item) this.playlistSelected = data.item;
        // Show the tick on the row for a moment before the sheet closes.
        this.playlistPickerAdded = String(playlist.id);
        Alpine.store('app').toast(`${this.itemTitle(track)} added to ${playlist.name}`, 'ok');
        setTimeout(() => {
          if (this.playlistPickerAdded !== String(playlist.id)) return;
          this.closePlaylistPicker();
        }, 700);
      } catch (error) {
        Alpine.store('app').toast(error.message || 'Could not add song to playlist', 'bad');
      } finally {
        this.mobilePlaylistPickerBusy = '';
      }
    },

    cleanMusicDisplayTitle(value = '') {
      return String(value || '')
        .replace(/[\[(]\s*official\s+(?:music\s+)?audio(?:\s+stream)?\s*[\])]/ig, '')
        .replace(/\s*[-–|]\s*official\s+(?:music\s+)?audio(?:\s+stream)?\s*$/ig, '')
        .replace(/\s{2,}/g, ' ').trim().replace(/\s*[-–|]\s*$/, '');
    },

    songMenuTargetFor(item, index = 0) {
      return this.previewLibraryTarget(item)
        || this.playlistTrackTarget(item, index)
        || this.recommendationPreviewTarget(item);
    },

    openSongMenu(item, event = null, index = 0) {
      const target = this.songMenuTargetFor(item, index);
      if (!target) {
        Alpine.store('app').toast('Playback actions are unavailable for this song', 'warn');
        return false;
      }
      const desktop = !!window.matchMedia?.('(min-width:761px)')?.matches;
      this.songMenuItem = item;
      this.songMenuTarget = target;
      this.songMenuDesktop = desktop;
      // Anchor at the pointer; keyboard/synthetic clicks have no pointer, so use
      // the pressed control. placeSongMenu() then keeps the real menu on screen.
      let x = Number(event?.clientX) || 0, y = Number(event?.clientY) || 0;
      if ((!x && !y) && event?.currentTarget?.getBoundingClientRect) {
        const rect = event.currentTarget.getBoundingClientRect();
        x = rect.right; y = rect.bottom;
      }
      this.songMenuX = x || window.innerWidth / 2;
      this.songMenuY = y || window.innerHeight / 2;
      this.songMenuOpen = true;
      this._songMenuSuppressClick = event?.type !== 'contextmenu';
      return true;
    },

    placeSongMenu(el, open, desktop) {
      if (!el) return;
      if (!open || !desktop) {
        ['left', 'top', 'maxHeight', 'overflowY', 'overscrollBehavior', 'visibility', 'boxSizing'].forEach(key => { el.style[key] = ''; });
        return;
      }
      const x = this.songMenuX, y = this.songMenuY;
      el.style.visibility = 'hidden';
      // Measure after Alpine has shown the menu and filled in its rows.
      this.$nextTick(() => requestAnimationFrame(() => {
        if (this.songMenuOpen && this.songMenuDesktop) window.atriumPlaceMenu?.(el, x, y);
        el.style.visibility = '';
      }));
    },

    closeSongMenu() {
      clearTimeout(this._songMenuTimer);
      this._songMenuTimer = null;
      this._songMenuPointer = null;
      this.songMenuOpen = false;
      this.songMenuItem = null;
      this.songMenuTarget = null;
    },

    songMenuHoldStart(event, item, index = 0) {
      if (event?.button != null && event.button > 0) return;
      try { window.getSelection?.()?.removeAllRanges?.(); } catch {}
      clearTimeout(this._songMenuTimer);
      this._songMenuPointer = { id: event?.pointerId, x: event?.clientX || 0, y: event?.clientY || 0 };
      this._songMenuTimer = window.setTimeout(() => this.openSongMenu(item, event, index), 520);
    },

    songMenuHoldMove(event) {
      const start = this._songMenuPointer;
      if (!start || start.id !== event?.pointerId) return;
      if (Math.hypot((event.clientX || 0) - start.x, (event.clientY || 0) - start.y) > 9) {
        clearTimeout(this._songMenuTimer);
        this._songMenuTimer = null;
      }
    },

    songMenuHoldEnd() {
      clearTimeout(this._songMenuTimer);
      this._songMenuTimer = null;
      this._songMenuPointer = null;
    },

    consumeSongMenuClick() {
      if (!this._songMenuSuppressClick) return false;
      this._songMenuSuppressClick = false;
      return true;
    },

    songMenuPlayNow() {
      const target = this.songMenuTarget;
      this.closeSongMenu();
      if (target) Alpine.store('previewPlayer')?.play(target, [target]);
    },

    songMenuStartRadio() {
      const target = this.songMenuTarget;
      this.closeSongMenu();
      const player = Alpine.store('previewPlayer');
      if (!target || !player?.startRadio(target)) {
        Alpine.store('app').toast('Radio is unavailable for this song', 'warn');
        return;
      }
      Alpine.store('app').toast(player.radioMode === 'new' ? 'Radio started · new songs only' : 'Radio started · with your library', 'ok');
    },

    // "Made for you" page: every discovery shelf, nothing the listener owns.
    openMadeForYou() {
      this.setSection('foryou');
      if (!this.recSections?.length && !this.recommendationsLoading) this.loadRecommendations?.();
    },

    madeForYouSections() {
      const seen = new Set();
      return API.musicDiscoverySections(this.recSections).map(section => ({
        key: section.key || section.title,
        title: section.title || 'For you',
        subtitle: section.subtitle || '',
        items: (section.items || []).filter(item => {
          if (this.isInNavidrome(item) || this.libraryHasRecommendation(item)) return false;
          const key = this.itemKey(item);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      })).filter(section => section.items.length);
    },

    madeForYouRadio(item) {
      const target = this.recommendationPreviewTarget(item);
      if (target) return Alpine.store('previewPlayer')?.startRadio(target);
      return this.openRecommendation(item);
    },

    songMenuPlayNext() {
      const target = this.songMenuTarget;
      this.closeSongMenu();
      if (target && Alpine.store('previewPlayer')?.enqueue(target, 'next')) Alpine.store('app').toast('Playing next', 'ok');
    },

    async songMenuAddQueue() {
      const target = this.songMenuTarget;
      const item = this.songMenuItem;
      this.closeSongMenu();
      const jam = Alpine.store('jam');
      if (jam?.session && !Alpine.store('app').offlineMode) {
        const artist = this.itemArtist(item) || target?.artist || target?.sub;
        const title = this.itemTitle(item) || target?.title;
        if (!artist || !title) return Alpine.store('app').toast('Song details are missing', 'bad');
        jam.status = 'Adding to shared queue…';
        jam.error = '';
        const entry = await jam.add({ artist, title, artwork: this.coverUrl(item) || target?.artworkUrl || '',
          trackId: (item?.sharedPlaylistId || (item?.id && !item?.offline)) ? String(item.id || '') : '', sharedPlaylistId: item?.sharedPlaylistId || '', ownLibrary: !item?.sharedPlaylistId });
        jam.status = jam.error || (entry?.status === 'pending' ? 'Added · waiting for a playable source' : 'Added to Jam queue');
        return;
      }
      if (target && Alpine.store('previewPlayer')?.enqueue(target, 'end')) Alpine.store('app').toast('Added to playback queue', 'ok');
    },

    desktopKeepAutoplay(track) {
      const pp = Alpine.store('previewPlayer');
      if (track?.autoplay && pp?.enqueue({ ...track, autoplay: false }, 'end')) Alpine.store('app').toast('Added to queue', 'ok');
    },

    async desktopAddRecommendation(item) {
      const jam = Alpine.store('jam');
      if (jam?.session) {
        await jam.add({ artist: this.itemArtist(item), title: this.itemTitle(item), artwork: this.coverUrl(item) || '' });
        return;
      }
      const target = this.recommendationPreviewTarget(item);
      if (target && Alpine.store('previewPlayer')?.enqueue(target, 'end')) Alpine.store('app').toast('Added to queue', 'ok');
    },

    async toggleSongFavorite(item = this.songMenuItem) {
      if (!item?.id || item.offline || item.sharedPlaylistId) return;
      const favorite = !Boolean(item.starred);
      try {
        await API.naviSongFavorite(item.id, favorite);
        for (const song of [...this.libraryItems, ...(this.playlistSelected?.tracks || [])]) {
          if (String(song.id) === String(item.id)) song.starred = favorite ? new Date().toISOString() : '';
        }
        item.starred = favorite ? new Date().toISOString() : '';
        Alpine.store('app').toast(favorite ? 'Added to favourites' : 'Removed from favourites', 'ok');
        this.playlistRecommendationStatus = '';
      } catch (error) { Alpine.store('app').toast(error.message || 'Could not update favourite', 'bad'); }
    },

    songMenuCanRemove() {
      const item = this.songMenuItem || this.songMenuTarget;
      return this.canRemoveLibrarySong(item);
    },

    canRemoveLibrarySong(item) {
      if (!item || item.offline || Alpine.store('app').offlineMode) return false;
      if ((item.source === 'navidrome' || item.provider === 'navidrome') && item.id) return true;
      return !!(Alpine.store('app').isAdmin && (item.file_id || item.path || item.id));
    },

    // Moves the song's file to quarantine after the existing confirm modal.
    songMenuRemoveFromLibrary() {
      const item = this.songMenuItem || this.songMenuTarget;
      this.closeSongMenu();
      if (!item) return;
      this.librarySelected = item;
      this.selected = item;
      this.deleteLibrarySelected();
    },

    async songMenuToggleOffline() {
      const track = this.libraryTrackFor(this.songMenuItem || this.songMenuTarget) || this.songMenuItem;
      this.closeSongMenu();
      if (!track) return;
      if (this.isMusicOffline(track)) await this.removeMusicOffline(track);
      else await this.saveMusicOffline(track);
    },

    async songMenuAddPlaylist() {
      const track = this.libraryTrackFor(this.songMenuItem || this.songMenuTarget);
      this.closeSongMenu();
      if (!track?.id) {
        Alpine.store('app').toast('Add this song to your library before adding it to a playlist', 'info');
        return;
      }
      this.playlistPickerTrack = track;
      this.mobilePlaylistPickerOpen = true;
      if (!this.playlistItems.length && !this.playlistLoading) await this.loadPlaylists(false);
    },

    goBackSection() {
      const prev = this._sectionHistory.pop();
      if (!prev || prev === this.section) return false;
      this._sectionForward.push(this.section);
      this._suppressSectionHistory = true;
      try { this.setSection(prev); }
      finally { this._suppressSectionHistory = false; }
      return true;
    },

    goForwardSection() {
      const next = this._sectionForward.pop();
      if (!next || next === this.section) return false;
      this._sectionHistory.push(this.section);
      this._suppressSectionHistory = true;
      try { this.setSection(next); }
      finally { this._suppressSectionHistory = false; }
      return true;
    },

    handleMusicCinemaBack(event) {
      if (Alpine.store('app')?.activeTab !== 'music_cinema') return;
      const handled = event.detail?.action === 'forward'
        ? this.goForwardSection()
        : this.goBackSection();
      if (handled) event.detail?.handle?.();
    },

    heroChip() {
      if (this.section === 'detail') return 'Music detail';
      if (this.section === 'library') return 'Navidrome library';
      if (this.section === 'queue') return 'Import queue';
      if (this.section === 'repair') return 'Music repair';
      return 'Atrium music';
    },

    heroTitle() {
      if (this.section === 'detail') return this.selectedTitle();
      if (this.section === 'library') return 'Browse what imported cleanly.';
      if (this.section === 'queue') return 'Track imports from request to scan.';
      if (this.section === 'repair') return 'Fix artwork, metadata, and duplicate risk.';
      return 'Find the track, hear it first, then import cleanly.';
    },

    heroText() {
      if (this.section === 'detail') return this.selectedMeta();
      if (this.section === 'library') return 'Recently imported albums and tracks stay connected to artwork, file paths, and duplicate checks.';
      if (this.section === 'queue') return 'Music requests show download, import, retry, and failure states without opening the classic page.';
      if (this.section === 'repair') return 'Review low-confidence metadata, artwork issues, and duplicate candidates before they become library clutter.';
      return 'Search artists, albums, and songs with preview state, provider health, and queue confidence on one focused page.';
    },

    async loadProviders() {
      try {
        const data = await API.musicProviders();
        this.providers = data.providers || [];
      } catch {
        this.providers = [{ id: 'youtube', displayName: 'YouTube', enabled: true, supportsSearch: true, supportsDownload: true }];
      }
    },

    activeProviders() {
      const providers = (this.providers || []).filter(p => p.enabled && p.supportsSearch && p.supportsDownload);
      return providers.length ? providers : [{ id: 'youtube', displayName: 'YouTube', enabled: true, supportsSearch: true, supportsDownload: true }];
    },

    async loadRecommendations(refresh = false) {
      const identity = API.cacheIdentity();
      this.recommendationsLoading = true;
      this.recommendationStatus = refresh ? 'Refreshing recommendations...' : this.recommendationStatus;
      try {
        const data = refresh ? await API.musicRecommendationsRefresh() : await API.musicRecommendations();
        if (API.cacheIdentity() !== identity) return;
        this.recSections = data.sections || [];
        this.cacheRecommendations(data);
        // Recommendation providers often return title/artist metadata without
        // artwork. Resolve only the cards that can appear immediately and keep
        // those lookups off the startup critical path.
        window.setTimeout(() => this.hydrateArtwork(this.recommendationItems().slice(0, 12)), 0);
        this.recommendationStatus = this.recommendationItems().length
          ? ''
          : (data.provider?.message || 'No music recommendations available yet.');
      } catch (e) {
        if (API.cacheIdentity() !== identity) return;
        this.recommendationStatus = e.message || 'Recommendations unavailable';
      } finally {
        if (API.cacheIdentity() !== identity) return;
        this.recommendationsLoading = false;
        Alpine.nextTick(() => this.musicCarouselUpdate('#musicCinemaRecommendations'));
      }
    },

    refreshRecommendations() {
      return this.loadRecommendations(true);
    },

    // ── Song radio ("Start radio") ──────────────────────────────────────
    // New songs like the seed from the recommendation provider, never ones
    // the listener owns. The "Mix in my library" switch adds similar songs
    // they already have, which also play instantly while previews resolve.
    songMenuStartRadio() {
      const item = this.songMenuItem || this.songMenuTarget;
      this.closeSongMenu();
      this.startRadio(item);
    },

    startRadio(item) {
      if (!item) return;
      const navId = String(item.source || item.provider || '').toLowerCase() === 'navidrome' ? String(item.id || '') : '';
      const title = this.itemTitle(item) || item.title || '';
      const artist = this.itemArtist(item) || item.artist || '';
      if (!artist && !navId) {
        Alpine.store('app').toast('This song has no artist to start a radio from', 'warn');
        return;
      }
      this.radioSeed = { id: navId, title, artist, album: this.itemAlbum(item) || '', art: { ...item } };
      this.radioItems = [];
      this.setSection('radio');
      this.loadRadio();
    },

    radioToggleLibrary() {
      this.radioIncludeLibrary = !this.radioIncludeLibrary;
      try { localStorage.setItem('hl_music_radio_library', this.radioIncludeLibrary ? '1' : '0'); } catch {}
      this.loadRadio();
    },

    async loadRadio(refresh = false, poll = 0) {
      const seed = this.radioSeed;
      if (!seed) return;
      const seq = poll ? this._radioSeq : ++this._radioSeq;
      clearTimeout(this._radioPollTimer);
      if (!poll) {
        this.radioLoading = true;
        this.radioStatus = this.radioIncludeLibrary ? 'Mixing new finds with songs you love…' : 'Finding songs you don’t have yet…';
      }
      try {
        const data = await API.musicRadio(seed, this.radioIncludeLibrary, refresh);
        if (seq !== this._radioSeq) return;
        const before = new Set(this.radioPlayableTargets().map(target => target.key));
        this.radioItems = data.items || [];
        window.setTimeout(() => this.hydrateArtwork(this.radioItems.filter(item => item.radioKind === 'new').slice(0, 24)), 0);
        this.radioTopUpQueue(before);
        const pending = this.radioItems.filter(item => item.radioKind === 'new' && !this.radioTarget(item)
          && ['pending', 'searching'].includes(item.preview?.status)).length;
        const error = (data.errors || []).map(row => row.message).filter(Boolean)[0] || '';
        this.radioStatus = this.radioItems.length ? '' : (error || 'No new songs found for this radio yet. Try another song.');
        // Previews resolve in the background; pick them up for a short while.
        if (pending && poll < 10) this._radioPollTimer = window.setTimeout(() => this.loadRadio(false, poll + 1), 4500);
      } catch (error) {
        if (seq !== this._radioSeq) return;
        if (!poll) this.radioStatus = error.message || 'Could not start this radio';
      } finally {
        if (seq === this._radioSeq && !poll) this.radioLoading = false;
      }
    },

    radioTarget(item) {
      if (!item) return null;
      const target = item.radioKind === 'library' ? this.previewLibraryTarget(item) : this.recommendationPreviewTarget(item);
      if (!target) return null;
      return { ...target, key: 'radio:' + target.key, radioNewOnly: !this.radioIncludeLibrary, reason: item.reason || '' };
    },

    radioPlayableTargets() {
      return (this.radioItems || []).map(item => this.radioTarget(item)).filter(Boolean);
    },

    radioReadyCount() {
      return this.radioPlayableTargets().length;
    },

    radioItemState(item) {
      const target = this.radioTarget(item);
      const player = Alpine.store('previewPlayer');
      if (!target || player?.openKey !== target.key) return item?.preview?.status === 'searching' || item?.preview?.status === 'pending' ? 'finding' : 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    async playRadio(startItem = null) {
      let start = startItem || this.radioItems.find(item => this.radioTarget(item)) || this.radioItems[0];
      if (!start) return;
      let target = this.radioTarget(start);
      if (!target && start.radioKind === 'new') {
        try {
          const data = await API.musicRecommendationPreviewSearch(start.id);
          start.preview = data.preview;
          this.radioItems = [...this.radioItems];
          target = this.radioTarget(start);
        } catch {}
      }
      if (!target) {
        Alpine.store('app').toast('No playable preview for this song yet', 'warn');
        return;
      }
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === target.key) return player.toggle();
      const targets = this.radioPlayableTargets();
      const index = Math.max(0, targets.findIndex(row => row.key === target.key));
      const queue = index >= 0 && targets[index]?.key === target.key ? targets.slice(index) : [target, ...targets];
      this._radioQueueKey = queue[0].key;
      player?.play(queue[0], queue);
    },

    // Previews found after the radio started join the end of its queue.
    radioTopUpQueue(before) {
      const player = Alpine.store('previewPlayer');
      if (!this._radioQueueKey || !player?.queue?.some(row => row?.key === this._radioQueueKey)) return;
      this.radioPlayableTargets().filter(target => !before.has(target.key)
        && !player.queue.some(row => row?.key === target.key)).forEach(target => player.enqueue(target, 'end'));
    },

    radioAddToLibrary(item) {
      if (!item) return;
      this.openRecommendation(item);
    },

    radioSeedArt() {
      return this.coverStyle(this.radioSeed?.art || {});
    },

    // ── Made for you page ───────────────────────────────────────────────
    openForYou() {
      this.forYouFilter = 'all';
      this.setSection('foryou');
      if (!this.recSections?.length && !this.recommendationsLoading) this.loadRecommendations(false);
      window.setTimeout(() => this.hydrateArtwork(this.forYouItems().slice(0, 40)), 0);
    },

    forYouSections() {
      const seen = new Set();
      return API.musicDiscoverySections(this.recSections).map(section => ({
        key: section.key,
        title: section.title,
        subtitle: section.subtitle || '',
        items: (section.items || []).filter(item => {
          if (String(item.type || 'track').toLowerCase() !== 'track') return false;
          if (this.isInNavidrome(item) || this.libraryHasRecommendation(item)) return false;
          const key = this.itemKey(item);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        }),
      })).filter(section => section.items.length);
    },

    forYouItems() {
      const sections = this.forYouSections();
      if (this.forYouFilter === 'all') return sections.flatMap(section => section.items);
      return (sections.find(section => section.key === this.forYouFilter) || { items: [] }).items;
    },

    forYouItemState(item) {
      const target = this.recommendationPreviewTarget(item);
      const player = Alpine.store('previewPlayer');
      if (!target || player?.openKey !== target.key) return 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    async playForYou(item) {
      const player = Alpine.store('previewPlayer');
      let target = this.recommendationPreviewTarget(item);
      if (target && player?.openKey === target.key) return player.toggle();
      if (!target) {
        try {
          const data = await API.musicRecommendationPreviewSearch(item.id);
          item.preview = data.preview;
          target = this.recommendationPreviewTarget(item);
        } catch {}
      }
      if (!target) {
        Alpine.store('app').toast('No playable preview for this song yet', 'warn');
        return;
      }
      const rows = this.forYouItems();
      const start = rows.findIndex(row => this.itemKey(row) === this.itemKey(item));
      const queue = [target, ...rows.slice(start + 1).map(row => this.recommendationPreviewTarget(row)).filter(Boolean)];
      player?.play(target, queue);
    },

    musicCarouselUpdate(selector) {
      const el = document.querySelector(selector);
      if (!el) return;
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      this.musicCarouselEdges = {
        ...this.musicCarouselEdges,
        [selector]: {
          prev: el.scrollLeft > 6,
          next: el.scrollLeft < max - 6,
        },
      };
    },

    musicCarouselCanScroll(selector, direction = 1) {
      const edge = this.musicCarouselEdges?.[selector];
      if (!edge) {
        window.setTimeout(() => this.musicCarouselUpdate(selector), 0);
        return false;
      }
      return Number(direction || 1) < 0 ? !!edge.prev : !!edge.next;
    },

    musicCarouselScroll(selector, direction = 1) {
      const el = document.querySelector(selector);
      if (!el) return;
      const max = Math.max(0, el.scrollWidth - el.clientWidth);
      const delta = Math.max(260, Math.floor(el.clientWidth * 0.72));
      const target = Math.max(0, Math.min(max, el.scrollLeft + Number(direction || 1) * delta));
      el.scrollTo({ left: target, behavior: 'smooth' });
      window.setTimeout(() => this.musicCarouselUpdate(selector), 280);
    },

    musicCarouselPointerDown(event, selector) {
      const el = document.querySelector(selector);
      if (!el || event.button > 0 || this._musicCarouselDrag) return;
      this._musicCarouselRemoveWindowDrag?.();
      const isMouse = String(event.type || '').startsWith('mouse');
      this._musicCarouselDrag = {
        selector,
        el,
        pointerId: isMouse ? null : event.pointerId,
        moveEvent: isMouse ? 'mousemove' : 'pointermove',
        upEvent: isMouse ? 'mouseup' : 'pointerup',
        cancelEvent: isMouse ? 'mouseleave' : 'pointercancel',
        x: event.clientX,
        y: event.clientY,
        scrollLeft: el.scrollLeft,
        card: event.target?.closest?.('.musicMediaCard') || null,
        moved: false,
        active: false,
        captured: false,
      };
      const move = e => this.musicCarouselPointerMove(e, selector);
      const up = e => this.musicCarouselPointerUp(e, selector);
      const moveEvent = this._musicCarouselDrag.moveEvent;
      const upEvent = this._musicCarouselDrag.upEvent;
      const cancelEvent = this._musicCarouselDrag.cancelEvent;
      window.addEventListener(moveEvent, move, { passive: false });
      window.addEventListener(upEvent, up);
      window.addEventListener(cancelEvent, up);
      this._musicCarouselRemoveWindowDrag = () => {
        window.removeEventListener(moveEvent, move);
        window.removeEventListener(upEvent, up);
        window.removeEventListener(cancelEvent, up);
        this._musicCarouselRemoveWindowDrag = null;
      };
    },

    musicCarouselPointerMove(event, selector) {
      const drag = this._musicCarouselDrag;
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
      this.musicCarouselUpdate(selector);
      event.preventDefault();
    },

    musicCarouselPointerUp(event, selector) {
      const drag = this._musicCarouselDrag;
      if (!drag || drag.selector !== selector) return;
      const clickCard = !drag.moved && (event.target?.closest?.('.musicMediaCard') || drag.card);
      if (drag.moved) this._musicCarouselSuppressUntil = Date.now() + (drag.vertical ? 320 : 180);
      if (drag.captured) {
        try { drag.el.releasePointerCapture?.(drag.pointerId); } catch {}
      }
      drag.el.classList.remove('is-dragging');
      this._musicCarouselDrag = null;
      this._musicCarouselRemoveWindowDrag?.();
      this.musicCarouselUpdate(selector);
      if (clickCard && drag.el.contains(clickCard)) {
        const index = Number(clickCard.dataset.musicCarouselIndex || 0);
        const item = this.recommendationItems()[index];
        if (item) this.openRecommendation(item);
      }
    },

    musicCarouselCardClick(event, item) {
      if (Date.now() < (this._musicCarouselSuppressUntil || 0)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      this.openRecommendation(item);
    },

    recommendationItems() {
      const seen = new Set();
      const items = [];
      API.musicDiscoverySections(this.recSections).forEach(section => {
        (section.items || []).forEach(item => {
          if (this.isInNavidrome(item) || this.libraryHasRecommendation(item)) return;
          const key = this.itemKey(item);
          if (seen.has(key)) return;
          seen.add(key);
          items.push(item);
        });
      });
      return items.slice(0, 108);
    },

    canonicalMusicText(value = '', title = false) {
      let text = String(value || '').normalize?.('NFD') || String(value || '');
      text = text.replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (title) {
        text = text
          .replace(/[\[(].*?(official|audio|video|lyrics?|visuali[sz]er|remaster(?:ed)?|live|acoustic|radio edit|version|mix|feat(?:uring)?|ft\.).*?[\])]/gi, ' ')
          .replace(/\s[-–—|]\s*(official|audio|video|lyrics?|visuali[sz]er|remaster(?:ed)?|\d{4}\s+remaster(?:ed)?|live|acoustic|radio edit|version).*$/gi, ' ')
          .replace(/\s+(?:feat(?:uring)?|ft)\.?\s+.*$/gi, ' ');
      }
      return text.replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\bthe\b/g, ' ').replace(/\s+/g, ' ').trim();
    },

    libraryHasRecommendation(item) {
      if (!item || !(this.libraryItems || []).length) return false;
      const type = String(item.type || item.kind || '').toLowerCase();
      const artist = this.canonicalMusicText(this.itemArtist(item));
      if (type === 'album') {
        const album = this.canonicalMusicText(this.itemAlbum(item) || this.itemTitle(item), true);
        if (!album) return false;
        return this.libraryItems.some(row => {
          const rowAlbum = this.canonicalMusicText(this.itemAlbum(row), true);
          const rowArtist = this.canonicalMusicText(this.itemArtist(row));
          return rowAlbum === album && (!artist || !rowArtist || rowArtist === artist);
        });
      }
      const title = this.canonicalMusicText(this.itemTitle(item), true);
      if (!title) return false;
      return this.libraryItems.some(row => {
        const rowTitle = this.canonicalMusicText(this.itemTitle(row), true);
        const rowArtist = this.canonicalMusicText(this.itemArtist(row));
        if (rowTitle !== title) return false;
        return !artist || !rowArtist || rowArtist === artist || rowArtist.includes(artist) || artist.includes(rowArtist);
      });
    },

    focusSearch(owner = 'top') {
      this.suggestionsOwner = owner;
      this.suggestionsOpen = true;
      if (this.query.trim().length >= 2) {
        if (!this.suggestions.length) this.scheduleSuggestions(owner);
        return;
      }
      this.suggestions = this.defaultSuggestions();
    },

    defaultSuggestions() {
      const seen = new Set();
      return this.recommendationItems().filter(item => {
        const key = this.resultIdentity(item);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 10).map(item => ({
        ...item,
        label: this.itemTitle(item),
        type: item.type || item.kind || 'track',
      }));
    },

    localSuggestions(q = this.query) {
      const needle = (q || '').trim().toLowerCase();
      if (!needle) return this.defaultSuggestions();
      const seen = new Set();
      return [...(this.libraryItems || []), ...this.recommendationItems()].filter(item => {
        const key = this.resultIdentity(item);
        if (!key || seen.has(key)) return false;
        const hay = [this.itemTitle(item), this.itemArtist(item), this.itemAlbum(item), item.type, item.kind].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(needle)) return false;
        seen.add(key);
        return true;
      }).slice(0, 10).map(item => ({
        ...item,
        label: this.itemTitle(item),
        type: item.type || item.kind || 'track',
      }));
    },

    musicSearchRank(q, item) {
      const needle = String(q || '').trim().toLowerCase();
      const title = String(this.itemTitle(item) || item?.title || item?.name || '').toLowerCase();
      const type = String(item?.type || item?.kind || item?.result_type || '').toLowerCase();
      const hasPlayable = !!(item?.url || item?.webpage_url || item?.id);
      let score = 50;
      if (/(track|song|video|single)/.test(type)) score -= 26;
      if (/(artist|channel|profile|user)/.test(type)) score += title === needle ? -45 : 20;
      if (title === needle) score -= 22;
      else if (title.startsWith(needle)) score -= 14;
      else if (title.includes(needle)) score -= 7;
      if (hasPlayable) score -= 8;
      return score;
    },

    rankMusicResults(q, rows = []) {
      const seen = new Set();
      return (rows || [])
        .slice()
        .sort((a, b) => this.musicSearchRank(q, a) - this.musicSearchRank(q, b))
        .filter(row => {
          const key = this.resultIdentity(row);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        });
    },

    scheduleSuggestions(owner = this.suggestionsOwner || 'top') {
      this.suggestionsOwner = owner;
      clearTimeout(this._suggestTimer);
      const q = this.query.trim();
      if (q.length < 2) {
        this.suggestions = this.defaultSuggestions();
        this.suggestionsOpen = true;
        this.suggestionsLoading = false;
        return;
      }
      this.suggestionsOpen = true;
      this.suggestions = this.localSuggestions(q);
      const cacheKey = q.toLowerCase();
      const cached = this.suggestionCache[cacheKey];
      if (cached?.expires > Date.now()) {
        this.suggestions = cached.rows;
        this.suggestionsLoading = false;
        return;
      }
      this.suggestionsLoading = true;
      this._suggestTimer = setTimeout(() => this.loadSuggestions(q), 330);
    },

    async loadSuggestions(q) {
      const seq = ++this._suggestSeq;
      const cacheKey = q.toLowerCase();
      const localRows = this.localSuggestions(q);
      if (localRows.length) this.suggestions = localRows;
      try {
        let catalogRows = [];
        let seeds = [];
        const publish = () => {
          if (seq !== this._suggestSeq || this.query.trim().toLowerCase() !== cacheKey) return;
          const rows = this.rankMusicResults(q, [...localRows, ...catalogRows, ...seeds]).slice(0, 18);
          if (rows.length) {
            this.suggestions = rows;
            this.suggestionsLoading = false;
          }
        };
        const catalogTask = API.musicCatalogSearch(q, 18).then(data => {
          catalogRows = this.rankMusicResults(q, (data.results || []).map(row => ({
              ...row,
              label: row.label || row.title || row.name,
              type: row.type || row.kind || 'track',
            })));
          publish();
        }).catch(() => {});
        const seedTask = API.musicRecommendationSeeds(q, 10).then(data => {
          seeds = (data.seeds || data.items || []).filter(seed => !seed.manual);
          publish();
        }).catch(() => {});
        publish();
        await Promise.allSettled([catalogTask, seedTask]);
        if (seq !== this._suggestSeq || this.query.trim().toLowerCase() !== cacheKey) return;
        const rows = this.rankMusicResults(q, [...localRows, ...catalogRows, ...seeds]).slice(0, 18);
        if (!rows.length) {
          rows.push({ id: `manual:${q}`, title: q, label: q, type: 'search', manual: true });
        } else {
          const recent = Object.entries(this.suggestionCache).filter(([key, entry]) => key !== cacheKey && entry.expires > Date.now());
          this.suggestionCache = Object.fromEntries([...recent.slice(-47), [cacheKey, { rows, expires: Date.now() + 90000 }]]);
        }
        this.suggestions = rows;
      } catch {
        if (seq === this._suggestSeq && this.query.trim().toLowerCase() === cacheKey) this.suggestions = localRows;
      } finally {
        if (seq === this._suggestSeq && this.query.trim().toLowerCase() === cacheKey) this.suggestionsLoading = false;
      }
    },

    async submitSearch() {
      const q = this.query.trim();
      if (!q) return;
      clearTimeout(this._suggestTimer);
      this.suggestionsOpen = true;
      this.suggestionsLoading = true;
      await this.loadSuggestions(q);
    },

    async openSeed(seed) {
      if (!seed) return;
      this.selected = {
        ...seed,
        title: seed.label || seed.track || seed.album || seed.artist || this.query,
      };
      this.query = this.selectedTitle();
      this.manualQuery = this.sourceQuery(this.selected);
      this.suggestionsOpen = false;
      this.suggestionsOwner = '';
      this.setSection('detail');
      if (seed.manual) await this.searchSources(this.selectedTitle());
      else if (this.isArtistDetail()) await this.searchArtistSongs(this.itemArtist(this.selected) || this.selectedTitle());
      else await this.searchSources();
    },

    async openRecommendation(item) {
      this.selected = item;
      this.manualQuery = this.sourceQuery(item);
      this.setSection('detail');
      if (this.isArtistDetail()) await this.searchArtistSongs(this.itemArtist(item) || this.selectedTitle());
      else await this.searchSources();
    },

    async handleHomeOpen(detail) {
      if (detail.target !== 'music') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
      const item = detail.item || detail.result?.raw || detail.result || {};
      const title = item.title || item.name || item.label || detail.query || '';
      await this.openRecommendation({
        ...item,
        title,
        label: item.label || title,
        type: item.type || item.kind || 'track',
        artist: item.artist || item.uploader || item.channel || '',
        album: item.album || '',
        url: item.url || item.webpage_url || '',
        artworkUrl: item.artworkUrl || item.imageUrl || item.thumbnail || item.coverUrl || '',
      });
    },

    consumePendingHomeOpen() {
      const pending = window.PiMediaPendingHomeOpen;
      if (pending?.target === 'music') window.setTimeout(() => this.handleHomeOpen(pending), 0);
    },

    openDetailFromSource(result) {
      this.selected = {
        title: result?.title || this.query || 'Music source',
        artist: result?.artist || result?.uploader || '',
        provider: result?.provider,
      };
      this.selectedSource = result;
      this.sourceResults = [result, ...this.sourceResults.filter(r => this.requestKey(r) !== this.requestKey(result))];
      this.detailTracks = [];
      this.manualQuery = result?.title || this.query || '';
      this.setSection('detail');
    },

    async searchArtistSongs(queryOverride = '') {
      const q = (queryOverride || this.itemArtist(this.selected) || this.selectedTitle()).trim();
      if (!q) return;
      this.sourceLoading = true;
      this.sourceStatus = `Finding songs by ${q}...`;
      this.detailTracks = [];
      this.sourceResults = [];
      this.selectedSource = null;
      try {
        const data = await API.musicCatalogSearch(q, 25);
        this.detailTracks = (data.results || [])
          .filter(row => String(row.type || row.kind).toLowerCase() === 'track')
          .filter(row => !row.artist || row.artist.toLowerCase().includes(q.toLowerCase()) || q.toLowerCase().includes(row.artist.toLowerCase()))
          .slice(0, 24);
        this.sourceStatus = this.detailTracks.length
          ? `${this.detailTracks.length} song${this.detailTracks.length === 1 ? '' : 's'} found`
          : 'No songs found for this artist. Try a manual song search.';
      } catch (e) {
        this.sourceStatus = e.message || 'Artist song search failed';
      } finally {
        this.sourceLoading = false;
      }
    },

    async openSongFromArtist(result) {
      const title = result?.title || 'Selected song';
      this.selected = {
        type: 'track',
        title,
        track: title,
        artist: result?.artist || result?.uploader || this.itemArtist(this.selected) || '',
        provider: result?.provider,
      };
      this.selectedSource = result;
      this.sourceResults = [result];
      this.detailTracks = [];
      this.manualQuery = [this.selected.artist, title].filter(Boolean).join(' ');
      await this.searchSources(this.manualQuery);
    },

    async searchSources(queryOverride = '') {
      const q = (queryOverride || this.sourceQuery(this.selected)).trim();
      if (!q) return;
      this.sourceLoading = true;
      const providers = this.activeProviders();
      const providerNames = providers.map(p => p.displayName || p.id).filter(Boolean).slice(0, 3).join(', ');
      this.sourceStatus = providerNames ? `Searching ${providerNames}...` : 'Searching download providers...';
      this.detailTracks = [];
      this.sourceResults = [];
      this.selectedSource = null;
      try {
        const rows = [];
        await Promise.allSettled(providers.map(async p => {
          const data = await API.musicSearch(q, 6, p.id);
          const next = this.rankMusicResults(q, (data.results || []).map(row => ({ ...row, provider: row.provider || p.id })));
          rows.push(...next);
          this.sourceResults = API.musicRankSources(this.dedupeSources(rows), { ...this.downloadIdentity(), duration: this.selected?.duration }).slice(0, 12);
          this.selectedSource = this.selectedSource || this.sourceResults[0] || null;
          this.warmSourcePreview();
          if (this.sourceResults.length) this.sourceStatus = `${this.sourceResults.length} source${this.sourceResults.length === 1 ? '' : 's'} found. Still checking other providers...`;
        }));
        this.sourceResults = API.musicRankSources(this.dedupeSources(rows), { ...this.downloadIdentity(), duration: this.selected?.duration }).slice(0, 12);
        this.selectedSource = this.sourceResults[0] || null;
        this.warmSourcePreview();
        this.sourceStatus = this.sourceResults.length
          ? `${this.sourceResults.length} source${this.sourceResults.length === 1 ? '' : 's'} found`
          : 'No download source found. Try a manual artist and track search.';
      } catch (e) {
        this.sourceStatus = e.message || 'Provider search failed';
      } finally {
        this.sourceLoading = false;
      }
    },

    manualSourceSearch() {
      return this.searchSources(this.manualQuery);
    },

    dedupeSources(rows) {
      const seen = new Set();
      return (rows || []).filter(row => {
        const key = this.requestKey(row);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },

    selectSource(result) {
      this.selectedSource = result;
      this.sourceResults = [result, ...this.sourceResults.filter(r => this.requestKey(r) !== this.requestKey(result))];
    },

    recommendedSource() {
      return this.selectedSource || this.sourceResults[0] || null;
    },

    async downloadRecommended() {
      const result = this.recommendedSource();
      if (!result) return;
      const key = this.requestKey(result);
      if (this._requesting[key]) return;
      this._requesting = { ...this._requesting, [key]: true };
      try {
        const extra = result.provider === 'soulseek_slskd'
          ? { sourceRef: result.sourceRef, filename: result.filename || result.title || '' }
          : {};
        await API.musicRequest(
          result.url || result.webpage_url || '',
          result.title || this.selectedTitle(),
          result.provider || 'youtube',
          {
            ...extra,
            ...this.downloadIdentity(result),
          },
        );
        Alpine.store('app').toast('Music queued. Follow it in Downloads', 'ok');
        Alpine.store('queue')?.poll?.();
        await this.loadQueue();
      } catch (e) {
        const detail = e.data?.detail;
        const message = detail?.message || detail?.reason || e.message || 'Music request failed';
        Alpine.store('app').toast(message, e.status === 409 ? 'warn' : 'bad');
      } finally {
        const next = { ...this._requesting };
        delete next[key];
        this._requesting = next;
      }
    },

    async loadQueue() {
      try {
        const data = await API.musicQueue();
        this.queueItems = [
          ...(data.processing ? [data.processing] : []),
          ...(data.queued || []),
          ...(data.history || []).slice(0, 8),
        ];
      } catch {
        this.queueItems = [];
      }
    },

    async loadLibrary(refresh = false) {
      if (this.savedDesktopLibrary()) return;
      const loadSeq = ++this._libraryLoadSeq;
      this.libraryLoading = true;
      if (!refresh) this.loadCachedLibrary();
      const navRequest = API.naviSongs(5000, refresh);
      try {
        const navSongs = await navRequest;
        if (loadSeq !== this._libraryLoadSeq) return;
        const navItems = navSongs.items || [];
        const preservePreview = !refresh
          && window.matchMedia?.('(max-width: 760px)')?.matches
          && this.libraryItems.length > 0;
        this.libraryItems = (preservePreview
          ? this.dedupeLibrary([...navItems, ...this.libraryItems])
          : this.dedupeLibrary(navItems)).slice(0, 5000);
        this.cacheLibrary(this.libraryItems, navSongs);
        this.libraryCacheStatus = `${this.libraryItems.length} songs ready${navSongs.cached ? ' from cache' : ''}`;
        this.libraryLoading = false;
        if (!this.libraryItems.some(item => this.itemKey(item) === this.itemKey(this.librarySelected))) {
          this.librarySelected = this.libraryItems[0] || null;
        }
        // Playlist mosaics require several Navidrome detail calls. Songs view
        // must never launch that work; Playlists loads it only when opened.
        // Filesystem enrichment is useful for tracks not yet indexed by
        // Navidrome, but its disk scan must not compete with first artwork or
        // a song the user just pressed. Run it only once the page is idle.
        this.scheduleLocalLibraryEnrichment(loadSeq, navItems, refresh, navSongs);
      } catch {
        this.loadCachedLibrary();
        const library = await API.musicLibrarySearch('', 500, refresh).catch(() => ({ items: [] }));
        if (loadSeq !== this._libraryLoadSeq || !(library.items || []).length) return;
        this.libraryItems = this.mergeLibraryItems([], library.items || []).slice(0, 2000);
        this.libraryCacheStatus = 'Showing local songs while Navidrome reconnects';
        this.scheduleLibraryArtworkHydration();
      } finally {
        if (loadSeq === this._libraryLoadSeq) this.libraryLoading = false;
      }
    },

    async loadLibraryPreview(refresh = false) {
      const loadSeq = ++this._libraryLoadSeq;
      this.libraryLoading = true;
      const navRequest = API.naviSongs(160, refresh);
      try {
        const navSongs = await navRequest;
        if (loadSeq !== this._libraryLoadSeq) return;
        const navItems = navSongs.items || [];
        if (navItems.length) {
          this.libraryItems = this.dedupeLibrary(navItems).slice(0, 240);
          this.cacheLibrary(this.libraryItems, navSongs);
          this.librarySelected = this.librarySelected || this.libraryItems[0] || null;
          this.libraryCacheStatus = `${this.libraryItems.length} songs ready`;
          this.libraryLoading = false;
        }
        // Discover only needs a quick, representative preview. Filesystem
        // enrichment belongs to the complete Library load; starting it here
        // can delay a Library click that happens during initial page startup.
      } catch {
        const library = await API.musicLibrarySearch('', 120, refresh).catch(() => ({ items: [] }));
        if (loadSeq !== this._libraryLoadSeq) return;
        const localItems = this.mergeLibraryItems([], library.items || []).slice(0, 240);
        if (localItems.length) {
          this.libraryItems = localItems;
          this.librarySelected = this.librarySelected || localItems[0] || null;
          this.libraryCacheStatus = 'Local songs ready while Navidrome reconnects';
          this.scheduleLibraryArtworkHydration();
        }
      } finally {
        if (loadSeq === this._libraryLoadSeq) this.libraryLoading = false;
      }
    },

    scheduleLocalLibraryEnrichment(loadSeq, navItems, refresh, navMeta = {}) {
      const run = async () => {
        if (loadSeq !== this._libraryLoadSeq || navigator.onLine === false) return;
        const library = await API.musicLibrarySearch('', 500, refresh).catch(() => ({ items: [] }));
        if (loadSeq !== this._libraryLoadSeq) return;
        this.libraryItems = this.mergeLibraryItems(navItems, library.items || []).slice(0, 5000);
        this.cacheLibrary(this.libraryItems, navMeta);
        this.scheduleLibraryArtworkHydration();
      };
      if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 2200 });
      else window.setTimeout(run, 900);
    },

    async loadPlaylistSummary() {
      try {
        const data = await API.naviPlaylistSummary();
        this.playlistCount = Number(data.count ?? data.items?.length ?? 0);
        this.playlistViewer = data.viewer || this.playlistViewer;
      } catch {
        // Keep an already-known count. A summary failure must not falsely say
        // that the user has no playlists.
      }
    },

    async loadPlaylists(refresh = false) {
      if (this.savedDesktopLibrary()) return;
      this.playlistLoading = true;
      if (refresh) this.playlistStatus = 'Refreshing playlists...';
      try {
        const owner = API.cacheIdentity();
        const data = await API.naviPlaylists();
        if (owner !== API.cacheIdentity()) return;
        this.playlistViewer = data.viewer || '';
        this.playlistItems = data.items || [];
        this.playlistCount = this.playlistItems.length;
        this.cachePlaylistIndex();
        if (!this.playlistSelected || !this.playlistItems.some(item => item.id === this.playlistSelected.id)) {
          this.playlistSelected = this.playlistItems[0] || null;
        } else {
          this.playlistSelected = this.playlistItems.find(item => item.id === this.playlistSelected.id) || this.playlistSelected;
        }
        this.playlistFormName = this.playlistSelected?.name || this.playlistFormName || this.csvPlaylistName;
        if (this.playlistSelected?.id && !this.playlistSelected.tracksLoaded) {
          await this.loadPlaylistDetail(this.playlistSelected.id, false);
        } else if (this.playlistSelected?.id) {
          this.playlistStatus = this.playlistSelected.tracks?.length ? '' : 'Playlist is empty.';
          this.loadPlaylistRecommendations(false);
        } else if (!this.playlistItems.length) {
          this.playlistStatus = 'No Navidrome playlists yet.';
        }
      } catch (e) {
        this.playlistStatus = e.message || 'Playlists are unavailable';
        if (!this.playlistItems.length) await this.loadPlaylistSummary();
      } finally {
        this.playlistLoading = false;
      }
    },

    async saveSharedPlaylistSongs() {
      const playlist = this.playlistSelected;
      if (!playlist?.id || !playlist.public || this.playlistCanEdit(playlist) || this.playlistSaveBusy) return;
      this.playlistSaveBusy = true;
      this.playlistSaveStatus = 'Adding existing recordings to your library…';
      try {
        const result = await API.naviPlaylistSaveToLibrary(playlist.id);
        this.playlistSaveStatus = `${result.linked} song${result.linked === 1 ? '' : 's'} added without copying audio` +
          (result.already ? ` · ${result.already} already in your library` : '') +
          (result.unavailable ? ` · ${result.unavailable} unavailable` : '') +
          (result.linked && !result.scanQueued ? ' · Navidrome scan still needed' : '');
        if (result.linked) { API.musicLibraryChanged(); this.loadLibrary(true); }
      } catch (error) { this.playlistSaveStatus = error.message || 'Could not add shared songs'; }
      finally { this.playlistSaveBusy = false; }
    },

    async loadPlaylistDetail(playlistId = '', setStatus = true) {
      const owner = API.cacheIdentity();
      const id = String(playlistId || this.playlistSelected?.id || '').trim();
      if (!id) return;
      this.playlistDetailLoading = true;
      if (setStatus) this.playlistStatus = 'Loading playlist...';
      try {
        const data = await API.naviPlaylist(id);
        if (owner !== API.cacheIdentity() || String(this.playlistSelected?.id || '') !== id) return;
        this.playlistViewer = data.viewer || this.playlistViewer;
        this.playlistSelected = data.item || null;
        this.playlistFormName = this.playlistSelected?.name || this.playlistFormName;
        this.playlistItems = this.playlistItems.map(item => item.id === id ? { ...item, ...(data.item || {}) } : item);
        this.cachePlaylistIndex();
        this.playlistStatus = this.playlistSelected?.tracks?.length ? '' : 'Playlist is empty.';
      } catch (e) {
        this.playlistStatus = e.message || 'Could not load playlist';
      } finally {
        this.playlistDetailLoading = false;
        if (String(this.playlistSelected?.id || '') === id) {
          this.loadPlaylistRecommendations(false);
        }
      }
    },

    loadCachedLibrary() {
      try {
        const cacheKey = this.musicLibraryCacheKey();
        if (!cacheKey) return;
        const raw = localStorage.getItem(cacheKey) || '';
        // Older builds cached as many as 2,000 complete song objects. Avoid a
        // long synchronous JSON parse on mobile; the small preview will replace it.
        if (raw.length > 750000) {
          localStorage.removeItem(cacheKey);
          return;
        }
        const cached = JSON.parse(raw || '{}');
        const items = Array.isArray(cached.items) ? cached.items : [];
        if (!items.length || this.libraryItems.length) return;
        this.libraryItems = items;
        this.librarySelected = this.librarySelected || this.libraryItems[0] || null;
        this.libraryCacheStatus = `Showing cached library from ${cached.savedAt ? new Date(cached.savedAt).toLocaleTimeString() : 'last load'}`;
      } catch { /* optional cache */ }
    },

    cacheLibrary(items, meta = {}) {
      try {
        const cacheKey = this.musicLibraryCacheKey();
        if (!cacheKey) return;
        localStorage.setItem(cacheKey, JSON.stringify({
          savedAt: Date.now(),
          total: meta.total || items.length,
          // Keep startup parsing cheap on phones. The complete library remains
          // server-cached and loads when the user opens Library.
          items: (items || []).slice(0, 400),
        }));
      } catch { /* cache may be full */ }
    },

    musicLibraryCacheKey() {
      const username = String(Alpine.store('app')?.user?.username || API.cacheIdentity?.() || '').trim().toLowerCase();
      return username ? `pimedia_music_cinema_library_v5:${username}` : '';
    },

    musicRecommendationsCacheKey() {
      const username = String(Alpine.store('app')?.user?.username || API.cacheIdentity?.() || '').trim().toLowerCase();
      return username ? `pimedia_music_recommendations_v4:${username}` : '';
    },

    loadCachedRecommendations() {
      try {
        const key = this.musicRecommendationsCacheKey();
        if (!key) return;
        const cached = JSON.parse(localStorage.getItem(key) || '{}');
        if (Array.isArray(cached.sections) && cached.sections.length) {
          this.recSections = cached.sections;
          window.setTimeout(() => this.hydrateArtwork(this.recommendationItems().slice(0, 12)), 0);
        }
      } catch { /* optional cache */ }
    },

    cacheRecommendations(data = {}) {
      try {
        const key = this.musicRecommendationsCacheKey();
        if (!key || !(data.sections || []).length) return;
        localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), sections: data.sections }));
      } catch { /* optional cache */ }
    },

    musicArtworkFallbackCacheKey() {
      const username = String(Alpine.store('app')?.user?.username || API.cacheIdentity?.() || '').trim().toLowerCase();
      return username ? `pimedia_music_artwork_fallback_v3:${username}` : '';
    },

    loadArtworkFallbackCache() {
      try {
        const key = this.musicArtworkFallbackCacheKey();
        if (!key) return;
        const cached = JSON.parse(localStorage.getItem(key) || '{}');
        if (cached && typeof cached === 'object' && !Array.isArray(cached)) this.artworkCache = { ...cached };
      } catch { /* optional cache */ }
    },

    persistArtworkFallbackCache() {
      try {
        const key = this.musicArtworkFallbackCacheKey();
        if (!key) return;
        const rows = Object.entries(this.artworkCache || {}).slice(-600);
        localStorage.setItem(key, JSON.stringify(Object.fromEntries(rows)));
      } catch { /* optional cache */ }
    },

    scheduleArtworkFallbackPersist() {
      clearTimeout(this._artworkPersistTimer);
      this._artworkPersistTimer = window.setTimeout(() => {
        this._artworkPersistTimer = null;
        this.persistArtworkFallbackCache();
      }, 700);
    },

    mergeLibraryItems(navItems, localItems) {
      const localByIdentity = new Map();
      const localByTrack = new Map();
      const localByPath = new Map();
      (localItems || []).forEach(item => {
        const key = this.libraryIdentityKey(item);
        if (key && !localByIdentity.has(key)) localByIdentity.set(key, item);
        const trackKey = this.libraryTrackIdentityKey(item);
        if (trackKey && !localByTrack.has(trackKey)) localByTrack.set(trackKey, item);
        if (item.libraryPath && !localByPath.has(item.libraryPath)) localByPath.set(item.libraryPath, item);
      });
      const merged = [];
      const seen = new Set();
      const mergedTracks = new Set();
      const indexedPaths = new Set();
      (navItems || []).forEach(item => {
        const key = this.libraryIdentityKey(item);
        const trackKey = this.libraryTrackIdentityKey(item);
        const path = String(item.path || '').replace(/^\.\//, '');
        if (path) indexedPaths.add(path);
        const local = localByPath.get(path) || (key ? localByIdentity.get(key) : null) || (trackKey ? localByTrack.get(trackKey) : null);
        const row = local ? {
          ...item,
          file_id: local.id || local.file_id || '',
          localPath: local.path || '',
          filename: local.filename || item.filename || '',
          repairSupported: local.repairSupported,
        } : item;
        const id = this.itemKey(row);
        if (!id || seen.has(id)) return;
        seen.add(id);
        if (trackKey) mergedTracks.add(trackKey);
        merged.push(row);
      });
      (localItems || []).forEach(item => {
        const id = this.itemKey(item);
        const identity = this.libraryIdentityKey(item);
        const trackKey = this.libraryTrackIdentityKey(item);
        if (!id || seen.has(id) || indexedPaths.has(item.libraryPath) || (trackKey && mergedTracks.has(trackKey)) || (identity && merged.some(row => this.libraryIdentityKey(row) === identity))) return;
        seen.add(id);
        if (trackKey) mergedTracks.add(trackKey);
        merged.push(item);
      });
      return this.dedupeLibrary(merged);
    },

    libraryIdentityKey(item) {
      return [this.itemArtist(item), this.itemTitle(item), this.itemAlbum(item)]
        .map(value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
        .filter(Boolean)
        .join('|');
    },

    libraryTrackIdentityKey(item) {
      return [this.itemArtist(item), this.itemTitle(item)]
        .map(value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim())
        .filter(Boolean)
        .join('|');
    },

    libraryDedupeKey(item) {
      if (String(item?.source || '').toLowerCase() === 'navidrome' && item?.id) return `navidrome:${item.id}`;
      return this.libraryIdentityKey(item) || this.itemKey(item);
    },

    dedupeLibrary(items) {
      const seen = new Set();
      return API.musicLibraryVisible(items || []).filter(item => {
        const key = this.libraryDedupeKey(item);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },

    selectLibrary(item) {
      this.librarySelected = item;
      this.selected = item;
      this.libraryEditing = false;
      this.libraryEditStatus = '';
      this.populateLibraryEditForm(item);
      if (window.matchMedia?.('(max-width: 680px)').matches) this.setLibraryMobilePane('selected');
    },

    setLibraryMobilePane(pane = 'songs', scroll = true) {
      const next = ['songs', 'selected', 'playlists', 'import'].includes(pane) ? pane : 'songs';
      this.libraryMobilePane = next;
      if (!scroll || !window.matchMedia?.('(max-width: 680px)').matches) return;
      Alpine.nextTick(() => {
        const selector = {
          songs: '[data-music-mobile-target="songs"]',
          selected: '[data-music-mobile-target="selected"]',
          playlists: '[data-music-mobile-target="playlists"]',
          import: '[data-music-mobile-target="import"]',
        }[next];
        document.querySelector(`.musicCinemaPage ${selector}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      });
    },

    selectPlaylist(item) {
      if (!item?.id) return;
      if (this.playlistSelected?.id !== item.id) this.playlistSaveStatus = '';
      this.playlistSelected = item;
      if (this.savedDesktopLibrary()) { this.playlistTrackFilter = ''; return; }
      this._playlistRecommendationSeq += 1;
      this.playlistRecommendationLoading = false;
      this.playlistRecommendations = [];
      this.playlistRecommendationSelected = {};
      this.playlistRecommendationStatus = '';
      this.playlistRecommendationTheme = { artists: [], genres: [] };
      this.playlistDeleteConfirm = false;
      this.playlistAddQuery = '';
      this.playlistAddOpen = false;
      this.playlistTrackFilter = '';
      this.playlistFormName = item.name || '';
      if (item.tracksLoaded) {
        this.playlistStatus = item.tracks?.length ? '' : 'Playlist is empty.';
        this.loadPlaylistRecommendations(false);
      } else {
        this.loadPlaylistDetail(item.id);
      }
    },

    async loadPlaylistRecommendations(refresh = false) {
      const playlist = this.playlistSelected;
      if (!playlist?.id || this.playlistRecommendationLoading) return;
      const requestSeq = ++this._playlistRecommendationSeq;
      const playlistId = String(playlist.id);
      this.playlistRecommendationLoading = true;
      this.playlistRecommendationStatus = 'Finding songs that match this playlist...';
      try {
        const data = await API.musicRecommendationsFromPlaylist(playlist.id, refresh);
        if (requestSeq !== this._playlistRecommendationSeq || String(this.playlistSelected?.id || '') !== playlistId) return;
        const seen = new Set();
        this.playlistRecommendations = (data.sections || []).flatMap(section => section.items || []).filter(item => {
          const key = this.resultIdentity(item);
          if (!key || seen.has(key)) return false;
          seen.add(key);
          return true;
        }).slice(0, 12);
        this.playlistRecommendations.filter(item => !item.artworkUrl && !item.artworkThumbUrl)
          .forEach(item => this.queueArtworkResolution(item));
        this.playlistRecommendationSelected = {};
        this.playlistRecommendationTheme = data.playlist?.theme || { artists: [], genres: [] };
        const theme = [
          ...(this.playlistRecommendationTheme.genres || []).slice(0, 2),
          ...(this.playlistRecommendationTheme.artists || []).slice(0, 2),
        ].join(' · ');
        const providerMessage = (data.errors || []).map(error => error.message).filter(Boolean).join(' · ');
        this.playlistRecommendationStatus = this.playlistRecommendations.length
          ? `${this.playlistRecommendations.length} theme-matched songs${theme ? ` · ${theme}` : ''}`
          : (providerMessage || 'No new theme-matched songs were found yet.');
      } catch (e) {
        if (requestSeq !== this._playlistRecommendationSeq) return;
        this.playlistRecommendations = [];
        this.playlistRecommendationStatus = e.message || 'Could not build playlist recommendations';
      } finally {
        if (requestSeq === this._playlistRecommendationSeq) {
          this.playlistRecommendationLoading = false;
        }
      }
    },

    togglePlaylistRecommendation(item) {
      const id = this.itemKey(item);
      this.playlistRecommendationSelected = { ...this.playlistRecommendationSelected, [id]: !this.playlistRecommendationSelected[id] };
    },

    async addSelectedPlaylistRecommendations() {
      if (!this.playlistCanEdit() || this.playlistRecommendationBusy) return;
      const selected = this.playlistRecommendations.filter(item => this.playlistRecommendationSelected[this.itemKey(item)]);
      if (!selected.length) return;
      const local = selected.filter(item => item.libraryStatus === 'in_library' && item.track?.id);
      const external = selected.filter(item => item.libraryStatus !== 'in_library' || !item.track?.id);
      this.playlistRecommendationBusy = true;
      try {
        if (external.length) {
          const quoted = value => `"${String(value || '').replaceAll('"', '""')}"`;
          const csv = ['artist,title,album', ...selected.map(item => [item.artist?.name, item.track?.name, item.album?.name].map(quoted).join(','))].join('\r\n');
          const form = new FormData();
          form.append('file', new Blob([csv], { type: 'text/csv' }), 'playlist-suggestions.csv');
          form.append('playlist_name', this.playlistSelected.name || 'Playlist');
          form.append('existing_playlist_id', this.playlistSelected.id);
          const result = await API.musicCsvUpload(form);
          this.playlistRecommendationSelected = {};
          Alpine.store('app').toast(`${selected.length} songs queued for this playlist · review progress in Downloads`, 'ok');
          Alpine.store('queue')?.poll?.();
          return result;
        }
        if (local.length) {
          const ids = [...new Set(local.map(item => item.track.id))].filter(id => !(this.playlistSelected.tracks || []).some(track => String(track.id) === String(id)));
          if (ids.length) {
            const data = await API.naviPlaylistUpdate(this.playlistSelected.id, { add_track_ids: ids });
            this.playlistSelected = data.item || this.playlistSelected;
            this.playlistItems = this.playlistItems.map(row => row.id === this.playlistSelected.id ? { ...row, ...(data.item || {}) } : row);
            this.cachePlaylistIndex();
          }
        }
        this.playlistRecommendationSelected = {};
        Alpine.store('app').toast(`${local.length} song${local.length === 1 ? '' : 's'} added`, 'ok');
        await this.loadPlaylistRecommendations(true);
      } catch (error) { Alpine.store('app').toast(error.message || 'Could not add songs', 'bad'); }
      finally { this.playlistRecommendationBusy = false; }
    },

    openPlaylistRecommendation(item) {
      if (!item) return;
      const trackId = String(item?.track?.id || '').trim();
      if (this.isInNavidrome(item) && trackId) {
        Alpine.store('previewPlayer')?.play({
          key: `playlist-recommendation:${this.playlistSelected?.id || 'playlist'}:${trackId}`,
          id: trackId,
          title: this.itemTitle(item),
          sub: this.itemSubtitle(item) || this.itemArtist(item),
          streamUrl: API.naviTrackStreamUrl(trackId),
          provider: 'navidrome',
          sourceResult: { ...item },
        });
        return;
      }
      this.openRecommendation(item);
    },

    async previewPlaylistRecommendation(item) {
      if (this.isInNavidrome(item)) return this.openPlaylistRecommendation(item);
      let target = this.recommendationPreviewTarget(item);
      if (!target) {
        try {
          const data = await API.musicRecommendationPreviewSearch(item.id);
          item.preview = data.preview;
          target = this.recommendationPreviewTarget(item);
        } catch (error) { Alpine.store('app').toast(error.message || 'Preview unavailable', 'warn'); }
      }
      if (target) Alpine.store('previewPlayer')?.play(target, [target]);
      else Alpine.store('app').toast('No playable preview found for this song', 'warn');
    },

    playlistCanEdit(item = this.playlistSelected) {
      return !this.savedDesktopLibrary() && Boolean(item?.can_edit === true || item?.is_owner === true);
    },

    playlistOwnerName(item = this.playlistSelected) {
      return String(item?.owner || this.playlistViewer || Alpine.store('app')?.user?.username || 'Navidrome user').trim();
    },

    playlistOwnershipLabel(item = this.playlistSelected) {
      const owner = this.playlistOwnerName(item);
      return this.playlistCanEdit(item) ? `Owned by you · ${owner}` : `Shared by ${owner}`;
    },

    playlistCollectionSummary() {
      const owned = this.playlistItems.filter(item => this.playlistCanEdit(item)).length;
      const shared = Math.max(0, this.playlistItems.length - owned);
      const ownLabel = `${owned} ${owned === 1 ? 'playlist' : 'playlists'} owned by ${this.playlistViewer || 'you'}`;
      return shared ? `${ownLabel} · ${shared} public ${shared === 1 ? 'playlist' : 'playlists'} shared with you` : ownLabel;
    },

    playlistVisibilityLabel(item = this.playlistSelected) {
      if (this.playlistCanEdit(item)) return item?.public ? 'Public · visible to every Navidrome user' : 'Private · visible only to you';
      return item?.public ? `Public playlist${item?.owner ? ` · ${item.owner}` : ''}` : 'Read-only playlist';
    },

    async createPlaylist() {
      const name = String(this.newPlaylistName || '').trim();
      if (!name) {
        Alpine.store('app').toast('Enter a playlist name first', 'warn');
        return;
      }
      this.playlistSaving = true;
      this.playlistStatus = 'Creating playlist...';
      try {
        const data = await API.naviPlaylistCreate(name);
        const item = data.item || null;
        if (item) {
          this.playlistItems = [item, ...this.playlistItems.filter(row => row.id !== item.id)];
          this.playlistSelected = item;
          this.playlistFormName = item.name || name;
          this.newPlaylistName = '';
        }
        this.playlistStatus = 'Playlist created.';
        Alpine.store('app').toast('Playlist created', 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not create playlist';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistSaving = false;
      }
    },

    async renamePlaylist() {
      const playlist = this.playlistSelected;
      if (!playlist?.id || !this.playlistCanEdit(playlist)) {
        Alpine.store('app').toast('Only the playlist owner can rename it', 'warn');
        return;
      }
      const name = String(this.playlistFormName || '').trim();
      if (!name) {
        Alpine.store('app').toast('Playlist name is required', 'warn');
        return;
      }
      this.playlistSaving = true;
      this.playlistStatus = 'Renaming playlist...';
      try {
        const data = await API.naviPlaylistUpdate(playlist.id, { name });
        this.playlistSelected = data.item || playlist;
        this.playlistItems = this.playlistItems.map(item => item.id === playlist.id ? { ...item, ...(data.item || {}) } : item);
        this.cachePlaylistIndex();
        this.playlistStatus = 'Playlist renamed.';
        Alpine.store('app').toast('Playlist updated', 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not rename playlist';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistSaving = false;
      }
    },

    requestPlaylistDelete() {
      if (!this.playlistSelected?.id || !this.playlistCanEdit() || this.playlistDeleting) return;
      this.playlistDeleteConfirm = true;
    },

    cancelPlaylistDelete() {
      this.playlistDeleteConfirm = false;
    },

    async deletePlaylist() {
      const playlist = this.playlistSelected;
      if (!playlist?.id || !this.playlistCanEdit(playlist) || this.playlistDeleting || !this.playlistDeleteConfirm) return;
      this.playlistDeleting = true;
      this.playlistStatus = 'Deleting playlist...';
      try {
        await API.naviPlaylistDelete(playlist.id);
        if (this.playlistUndo?.playlistId === playlist.id) this.dismissPlaylistUndo();
        this.playlistItems = this.playlistItems.filter(item => item.id !== playlist.id);
        this.cachePlaylistIndex();
        this.playlistSelected = this.playlistItems[0] || null;
        this.playlistDeleteConfirm = false;
        this.playlistFormName = this.playlistSelected?.name || '';
        if (this.playlistSelected?.id) await this.loadPlaylistDetail(this.playlistSelected.id, false);
        this.playlistStatus = this.playlistSelected ? 'Playlist deleted.' : 'No Navidrome playlists yet.';
        Alpine.store('app').toast('Playlist deleted', 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not delete playlist';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistDeleting = false;
      }
    },

    dismissPlaylistUndo() {
      clearTimeout(this._playlistUndoTimer);
      this._playlistUndoTimer = null;
      this.playlistUndo = null;
    },

    offerPlaylistUndo(playlist, track, index) {
      clearTimeout(this._playlistUndoTimer);
      this.playlistUndo = {
        playlistId: playlist.id,
        playlistName: playlist.name || 'playlist',
        track: { ...track },
        index,
      };
      this._playlistUndoTimer = setTimeout(() => this.dismissPlaylistUndo(), 10000);
    },

    async undoRemovePlaylistTrack() {
      const undo = this.playlistUndo;
      const trackId = String(undo?.track?.id || '').trim();
      if (!undo?.playlistId || !trackId || !this.playlistCanEdit() || this.playlistSaving) return;
      clearTimeout(this._playlistUndoTimer);
      this._playlistUndoTimer = null;
      this.playlistSaving = true;
      this.playlistStatus = 'Restoring track...';
      try {
        const data = await API.naviPlaylistUpdate(undo.playlistId, { add_track_ids: [trackId] });
        const restored = data.item || null;
        this.playlistItems = this.playlistItems.map(item => item.id === undo.playlistId ? { ...item, ...(restored || {}) } : item);
        this.cachePlaylistIndex();
        if (this.playlistSelected?.id === undo.playlistId && restored) this.playlistSelected = restored;
        this.playlistStatus = 'Track restored to playlist.';
        this.playlistUndo = null;
        Alpine.store('app').toast('Track restored', 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not restore track';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
        this._playlistUndoTimer = setTimeout(() => this.dismissPlaylistUndo(), 6000);
      } finally {
        this.playlistSaving = false;
      }
    },

    openPlaylistSongSearch() {
      this.playlistAddOpen = true;
      if (!this.libraryItems.length && !this.libraryLoading) this.loadLibrary(false);
    },

    closePlaylistSongSearch() {
      this.playlistAddOpen = false;
    },

    playlistSongSearchRows() {
      const needle = String(this.playlistAddQuery || '').trim().toLowerCase();
      if (!needle) return [];
      const existing = new Set((this.playlistSelected?.tracks || []).map(track => String(track?.id || '').trim()).filter(Boolean));
      return (this.libraryItems || [])
        .filter(song => {
          const id = String(song?.id || '').trim();
          if (!id || existing.has(id)) return false;
          return [this.itemTitle(song), this.itemArtist(song), this.itemAlbum(song)]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(needle);
        })
        .sort((a, b) => {
          const aTitle = this.itemTitle(a).toLowerCase();
          const bTitle = this.itemTitle(b).toLowerCase();
          return Number(bTitle.startsWith(needle)) - Number(aTitle.startsWith(needle)) || aTitle.localeCompare(bTitle);
        })
        .slice(0, 8);
    },

    async addTrackToPlaylist(song) {
      const playlist = this.playlistSelected;
      const trackId = String(song?.id || '').trim();
      if (!playlist?.id) {
        Alpine.store('app').toast('Choose a playlist first', 'warn');
        return;
      }
      if (!this.playlistCanEdit(playlist)) {
        Alpine.store('app').toast('Public playlists from other users are read-only', 'warn');
        return;
      }
      if (!trackId) {
        Alpine.store('app').toast('Choose a library song first', 'warn');
        return;
      }
      if ((playlist.tracks || []).some(track => String(track.id || '') === trackId)) {
        Alpine.store('app').toast('Song is already in this playlist', 'warn');
        return;
      }
      this.playlistSaving = true;
      this.playlistStatus = 'Adding song to playlist...';
      try {
        const data = await API.naviPlaylistUpdate(playlist.id, { add_track_ids: [trackId] });
        this.playlistSelected = data.item || playlist;
        this.playlistItems = this.playlistItems.map(item => item.id === playlist.id ? { ...item, ...(data.item || {}) } : item);
        this.cachePlaylistIndex();
        this.playlistAddQuery = '';
        this.playlistAddOpen = false;
        this.playlistStatus = 'Song added to playlist.';
        Alpine.store('app').toast(`${this.itemTitle(song)} added to playlist`, 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not add song to playlist';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistSaving = false;
      }
    },

    async addLibrarySelectedToPlaylist() {
      return this.addTrackToPlaylist(this.librarySelected);
    },

    async removePlaylistTrack(index) {
      const playlist = this.playlistSelected;
      if (!playlist?.id || !this.playlistCanEdit(playlist) || this.playlistSaving) return;
      const track = playlist.tracks?.[index];
      if (!track) return;
      this.playlistSaving = true;
      this.playlistMutationIndex = index;
      this.playlistStatus = 'Removing track...';
      try {
        const data = await API.naviPlaylistUpdate(playlist.id, { remove_indexes: [index] });
        this.playlistSelected = data.item || playlist;
        this.playlistItems = this.playlistItems.map(item => item.id === playlist.id ? { ...item, ...(data.item || {}) } : item);
        this.cachePlaylistIndex();
        this.offerPlaylistUndo(playlist, track, index);
        const removedKey = this.playlistTrackTarget(track, index)?.key || '';
        if (removedKey && Alpine.store('previewPlayer')?.openKey === removedKey) Alpine.store('previewPlayer').close();
        this.playlistStatus = this.playlistSelected?.tracks?.length ? 'Track removed.' : 'Playlist is empty.';
        Alpine.store('app').toast('Track removed from playlist', 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not remove track';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistSaving = false;
        this.playlistMutationIndex = -1;
      }
    },

    playlistTrackKey(track, index = 0) {
      return [this.playlistSelected?.id || 'playlist', track?.id || track?.path || track?.title || 'track', index].join(':');
    },

    playlistTrackRows(playlist = this.playlistSelected) {
      const needle = String(this.playlistTrackFilter || '').trim().toLowerCase();
      return (playlist?.tracks || [])
        .map((track, index) => ({ track, index, key: this.playlistTrackKey(track, index) }))
        .filter(({ track }) => {
          if (!needle) return true;
          return [this.itemTitle(track), this.itemArtist(track), this.itemAlbum(track)]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(needle);
        });
    },

    playlistIncludesLibrarySelected() {
      const trackId = String(this.librarySelected?.id || '').trim();
      return Boolean(trackId && (this.playlistSelected?.tracks || []).some(track => String(track?.id || '').trim() === trackId));
    },

    libraryAlbumCount() {
      return new Set(this.musicLibraryRows().map(item => this.itemAlbum(item)).filter(Boolean)).size;
    },

    filteredLibraryItems() {
      const needle = this.libraryFilter.trim().toLowerCase();
      const rows = this.musicLibraryRows().filter(item => {
        if (this.libraryFavoritesOnly && !item.starred) return false;
        if (!needle) return true;
        const hay = [this.itemTitle(item), this.itemArtist(item), this.itemAlbum(item), item.filename, item.path].filter(Boolean).join(' ').toLowerCase();
        return hay.includes(needle);
      });
      const sorted = [...rows];
      if (this.librarySort === 'alpha') {
        sorted.sort((a, b) => this.itemTitle(a).localeCompare(this.itemTitle(b)) || this.itemArtist(a).localeCompare(this.itemArtist(b)));
      } else if (this.librarySort === 'artist') {
        sorted.sort((a, b) => this.itemArtist(a).localeCompare(this.itemArtist(b)) || this.itemTitle(a).localeCompare(this.itemTitle(b)));
      } else if (this.librarySort === 'album') {
        sorted.sort((a, b) => this.itemAlbum(a).localeCompare(this.itemAlbum(b)) || this.itemTitle(a).localeCompare(this.itemTitle(b)));
      } else {
        sorted.sort((a, b) => {
          const sourceRank = item => String(item?.source || '').toLowerCase() === 'navidrome' ? 1 : 0;
          return sourceRank(b) - sourceRank(a) || this.libraryRecentValue(b) - this.libraryRecentValue(a);
        });
      }
      return sorted;
    },

    libraryRecentValue(item) {
      const raw = item?.mtime || item?.modified || item?.addedAt || item?.created || item?.changed || item?.saved_at || 0;
      const numeric = Number(raw);
      if (Number.isFinite(numeric) && numeric > 0) return numeric < 100000000000 ? numeric * 1000 : numeric;
      const parsed = Date.parse(String(raw || ''));
      return Number.isFinite(parsed) ? parsed : 0;
    },

    visibleLibraryItems() {
      return this.filteredLibraryItems().slice(0, Math.max(60, Number(this.libraryVisibleLimit) || 60));
    },

    libraryRemainingCount() {
      return Math.max(0, this.filteredLibraryItems().length - Math.max(60, Number(this.libraryVisibleLimit) || 60));
    },

    resetLibraryWindow() {
      this.libraryVisibleLimit = 60;
    },

    showMoreLibrary() {
      this.libraryVisibleLimit = Math.max(60, Number(this.libraryVisibleLimit) || 60) + 60;
      this.scheduleLibraryArtworkHydration();
    },

    scheduleLibraryArtworkHydration() {
      Alpine.nextTick(() => {
        const items = this.visibleLibraryItems().slice(0, 12);
        if (!items.length) return;
        const run = () => this.hydrateArtwork(items);
        if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 1200 });
        else window.setTimeout(run, 0);
      });
    },

    openLibrarySelected() {
      const item = this.librarySelected;
      if (!item) return;
      this.previewLibraryFile(item);
      if (window.matchMedia?.('(max-width: 760px)')?.matches) this.mobilePlayerOpen = true;
      else this.desktopPlayerOpen = true;
    },

    previewLibraryTarget(item) {
      if (!item) return null;
      if (item.offline) return null;
      const isNavidrome = String(item.source || '').toLowerCase() === 'navidrome';
      const navId = isNavidrome ? String(item.id || '').trim() : '';
      const localId = String(item.file_id || (!isNavidrome ? item.id : '') || '').trim();
      const key = navId ? `library-nav:${navId}` : (localId ? `library-local:${localId}` : '');
      const streamUrl = navId ? API.naviTrackStreamUrl(navId, item.sharedPlaylistId) : (localId ? API.musicLibraryPreviewUrl(localId) : '');
      if (!key || !streamUrl) return null;
      return {
        key,
        id: navId || localId,
        title: this.itemTitle(item),
        sub: this.itemSubtitle(item) || this.itemArtist(item),
        streamUrl,
        provider: navId ? 'navidrome' : 'local',
        fallbackStreamUrl: navId && localId ? API.musicLibraryPreviewUrl(localId) : '',
        artist: this.itemArtist(item),
        album: this.itemAlbum(item),
        coverArt: item.coverArt || '',
        coverUrl: this.coverUrl(item),
        artworkUrl: item.artworkUrl || item.artwork_url || '',
        imageUrl: item.imageUrl || item.image || '',
        selectedSnapshot: { ...item },
        sourceResult: { ...item },
      };
    },

    warmLibraryTrack(item) {
      if (item?.offline) return;
      if (String(item?.source || '').toLowerCase() !== 'navidrome') this.queueArtworkResolution(item);
      const target = this.previewLibraryTarget(item);
      if (target) Alpine.store('previewPlayer')?.warm?.(target);
    },

    previewLibraryQueue(sourceItem = null) {
      const rows = this.filteredLibraryItems();
      const sourceKey = this.itemKey(sourceItem || {});
      const sourceIndex = Math.max(0, (rows || []).findIndex(item => this.itemKey(item) === sourceKey));
      // Building 1,000-2,000 copied queue objects on every click made the UI
      // pause. Keep the current song and the next 119 tracks; more are still
      // available when the user browses the library again.
      const windowed = (rows || []).slice(sourceIndex, sourceIndex + 120);
      return windowed
        .map(item => this.previewLibraryTarget(item))
        .filter(Boolean);
    },

    async playInJam(item) {
      const jam = Alpine.store('jam');
      if (!jam?.session || Alpine.store('app').offlineMode) return false;
      const artist = this.itemArtist(item), title = this.itemTitle(item);
      if (!artist || !title) { jam.error = 'This song needs an artist and title to join the Jam'; return true; }
      jam.status = 'Updating shared playback…';
      await jam.playSong({ artist, title, trackId: (item.sharedPlaylistId || (item.id && !item.offline)) ? String(item.id || '') : '',
        sharedPlaylistId: item.sharedPlaylistId || '', ownLibrary: !item.sharedPlaylistId, artwork: this.coverUrl(item) || '' });
      return true;
    },

    async previewLibraryFile(item) {
      if (await this.playInJam(item)) return;
      if (item?.offline) {
        const rows = this.savedDesktopLibrary() ? this.filteredLibraryItems() : this.offlineMusicItems;
        const index = rows.findIndex(row => row.id === item.id);
        return this.playSavedTracks(index < 0 ? [item] : rows, Math.max(index, 0));
      }
      const target = this.previewLibraryTarget(item);
      if (!target) {
        Alpine.store('app').toast('Preview is unavailable for this track', 'warn');
        return;
      }
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === target.key) {
        player.close();
        return;
      }
      if (String(item?.source || '').toLowerCase() !== 'navidrome') this.queueArtworkResolution(item);
      // Pointer-down warming is opportunistic; never make a click wait for a
      // separate range request before attaching the real audio stream.
      // With autoplay on, a library song starts a song radio: it plays alone
      // and the player fills Up next with similar songs from the library.
      const radio = target.provider === 'navidrome' && player?.autoplay;
      player?.warm?.(target);
      player?.play(target, radio ? [target] : this.previewLibraryQueue(item));
    },

    libraryPreviewState(item) {
      const key = item?.offline ? 'offline-music:' + item.id : this.previewLibraryTarget(item)?.key;
      const player = Alpine.store('previewPlayer');
      if (!key || player?.openKey !== key) return 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    playlistTrackTarget(track, index = 0) {
      const row = this.previewLibraryTarget(track);
      if (row) return { ...row, key: `playlist:${this.playlistSelected?.id || 'set'}:${index}:${row.id}` };
      const navId = String(track?.id || '').trim();
      if (!navId) return null;
      return {
        key: `playlist:${this.playlistSelected?.id || 'set'}:${index}:${navId}`,
        id: navId,
        title: this.itemTitle(track),
        sub: this.itemSubtitle(track) || this.itemArtist(track),
        streamUrl: API.naviTrackStreamUrl(navId, track.sharedPlaylistId),
        provider: 'navidrome',
        sourceResult: { ...track },
      };
    },

    playlistPreviewQueue() {
      return (this.playlistSelected?.tracks || [])
        .map((track, index) => this.playlistTrackTarget(track, index))
        .filter(Boolean);
    },

    playPlaylistTrack(track, index = 0) {
      if (Alpine.store('jam')?.session && !Alpine.store('app').offlineMode) {
        this.playInJam(track);
        return;
      }
      if (track?.offline) return this.playSavedTracks(this.displayedPlaylist()?.tracks || [], index);
      const item = this.playlistTrackTarget(track, index);
      if (!item) return;
      Alpine.store('previewPlayer')?.play(item, this.playlistPreviewQueue());
    },

    playlistTrackPreviewState(track, index = 0) {
      const item = this.playlistTrackTarget(track, index);
      const player = Alpine.store('previewPlayer');
      if (!item || player?.openKey !== item.key) return 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    playPlaylist() {
      const first = this.displayedPlaylist()?.tracks?.[0];
      if (!first) {
        Alpine.store('app').toast('Playlist is empty', 'warn');
        return;
      }
      this.playPlaylistTrack(first, 0);
    },

    async togglePlaylistVisibility() {
      const playlist = this.playlistSelected;
      if (!playlist?.id) return;
      await this.setPlaylistVisibility(!Boolean(playlist.public));
    },

    async setPlaylistVisibility(nextPublic) {
      const playlist = this.playlistSelected;
      nextPublic = Boolean(nextPublic);
      if (!playlist?.id || !this.playlistCanEdit(playlist) || this.playlistSaving || Boolean(playlist.public) === nextPublic) return;
      this.playlistSaving = true;
      this.playlistStatus = nextPublic ? 'Publishing playlist...' : 'Making playlist private...';
      try {
        const data = await API.naviPlaylistUpdate(playlist.id, { public: nextPublic });
        this.playlistSelected = data.item || { ...playlist, public: nextPublic, visibility: nextPublic ? 'public' : 'private' };
        this.playlistItems = this.playlistItems.map(item => item.id === playlist.id ? { ...item, ...this.playlistSelected } : item);
        this.playlistStatus = nextPublic ? 'Playlist is now public.' : 'Playlist is now private.';
        Alpine.store('app').toast(this.playlistStatus, 'ok');
      } catch (e) {
        this.playlistStatus = e.message || 'Could not change playlist visibility';
        Alpine.store('app').toast(this.playlistStatus, 'bad');
      } finally {
        this.playlistSaving = false;
      }
    },

    onCsvFile(event) {
      const file = event?.target?.files?.[0];
      if (!file) return;
      this.csvFile = file;
      this.csvPreview = null;
      this.csvFileName = file.name || '';
      if (!this.playlistFormName || this.playlistFormName === 'Imported playlist') {
        this.playlistFormName = this.csvFileName.replace(/\.[^.]+$/, '') || this.playlistFormName;
      }
      if (!this.csvPlaylistName || this.csvPlaylistName === 'Imported playlist') {
        this.csvPlaylistName = this.csvFileName.replace(/\.[^.]+$/, '') || this.csvPlaylistName;
      }
    },

    clearCsvFile() {
      this.csvFile = null;
      this.csvFileName = '';
      this.csvSkipped = [];
      this.csvPreview = null;
      this.csvHint = '';
    },

    // Step 1: match the CSV against the library. Nothing is queued or created.
    async uploadCsv() {
      if (!this.csvFile) {
        Alpine.store('app').toast('Choose a CSV file first', 'warn');
        return;
      }
      this.csvLoading = true;
      this.csvHint = 'Matching songs…';
      this.csvSkipped = [];
      this.csvPreview = null;
      const fd = new FormData();
      fd.append('file', this.csvFile);
      try {
        if (!this.libraryItems.length && !this.libraryLoading) await this.loadLibrary(false);
        const data = await API.musicCsvPreview(fd);
        // The server only knows files it indexed itself; songs Navidrome
        // already has count as in the library too.
        const tracks = (data.tracks || []).map(t => {
          const inNavidrome = t.download && this.libraryHasRecommendation({ title: t.title, artist: t.artist });
          return { ...t, inLibrary: !t.download || inNavidrome, matchedHere: inNavidrome };
        });
        this.csvPreview = { tracks, skipped: data.skipped || [] };
        this.csvSkipped = data.skipped || [];
        const missing = tracks.filter(t => !t.inLibrary).length;
        this.csvHint = `${tracks.length} songs: ${tracks.length - missing} already in your library, ${missing} to download. Nothing has changed yet.`;
      } catch (e) {
        this.csvHint = e.message || 'Could not read that CSV';
        Alpine.store('app').toast(this.csvHint, 'bad');
      } finally {
        this.csvLoading = false;
      }
    },

    csvPreviewMissing() {
      return (this.csvPreview?.tracks || []).filter(t => !t.inLibrary).length;
    },

    // Step 2: the person reviewed the matches and starts the import.
    async startCsvImport() {
      if (!this.csvFile || !this.csvPreview) return;
      this.csvLoading = true;
      this.csvHint = 'Starting import…';
      const fd = new FormData();
      fd.append('file', this.csvFile);
      fd.append('playlist_name', String(this.csvPlaylistName || this.playlistFormName || 'Imported playlist').trim() || 'Imported playlist');
      fd.append('make_navidrome_playlist', this.csvMakePlaylist ? 'true' : 'false');
      const exclude = this.csvPreview.tracks.filter(t => t.matchedHere).map(t => ({ artist: t.artist, title: t.title }));
      if (exclude.length) fd.append('exclude', JSON.stringify(exclude));
      try {
        const data = await API.musicCsvUpload(fd);
        const queued = data.queued || 0;
        this.csvHint = queued
          ? `Downloading ${queued} missing song${queued === 1 ? '' : 's'}.${this.csvMakePlaylist ? ' The playlist appears in Navidrome when they finish.' : ''}`
          : (this.csvMakePlaylist ? 'Every song is already in your library. The playlist will appear in Navidrome shortly.' : 'Every song is already in your library. Nothing to download.');
        this.csvSkipped = [];
        this.csvPreview = null;
        this.csvFile = null;
        this.csvFileName = '';
        Alpine.store('app').toast(queued ? 'Playlist import started' : 'Nothing to download', 'ok');
        Alpine.store('queue')?.poll?.();
        await this.loadQueue();
      } catch (e) {
        this.csvHint = e.message || 'CSV import failed';
        Alpine.store('app').toast(this.csvHint, 'bad');
      } finally {
        this.csvLoading = false;
      }
    },

    csvImports() {
      return [...new Map([...this.queueItems, ...(Alpine.store('queue')?.musicItems || [])]
        .filter(item => item.sourceType === 'csv' || String(item.request_id).startsWith('csv_'))
        .map(item => [item.request_id, item])).values()]
        .sort((a, b) => Number(b.updated_at || 0) - Number(a.updated_at || 0)).slice(0, 8);
    },

    async openCsvRecovery(id) {
      this.csvRecoveryId = id;
      this.csvRecovery = this.csvRecoveryTrack = null;
      this.csvRecoveryMatches = [];
      this.csvRecoveryLoading = true;
      this.csvRecoveryError = '';
      try {
        const data = await API.musicCsvReview(id);
        if (this.csvRecoveryId === id) this.csvRecovery = data;
      } catch (error) {
        if (this.csvRecoveryId === id) this.csvRecoveryError = error.message;
      } finally {
        if (this.csvRecoveryId === id) this.csvRecoveryLoading = false;
      }
    },

    async searchCsvRecovery(track) {
      this.csvRecoveryTrack = track;
      this.csvRecoveryMatches = [];
      this.csvRecoveryError = '';
      try {
        const data = await API.naviSearch([track.artist, track.title].filter(Boolean).join(' '), true);
        if (this.csvRecoveryTrack === track) this.csvRecoveryMatches = data.items || [];
      } catch (error) {
        if (this.csvRecoveryTrack === track) this.csvRecoveryError = error.message;
      }
    },

    async resolveCsvRecovery(song) {
      const id = this.csvRecoveryId;
      const index = this.csvRecoveryTrack?.index;
      if (index == null || this.csvRecoveryLoading) return;
      this.csvRecoveryLoading = true;
      this.csvRecoveryError = '';
      try {
        await API.musicCsvResolve(id, index, song.id);
        if (this.csvRecoveryId === id) await this.openCsvRecovery(id);
        Alpine.store('queue')?.poll?.();
        this.loadPlaylists(true);
      } catch (error) {
        if (this.csvRecoveryId === id) this.csvRecoveryError = error.message;
      } finally {
        if (this.csvRecoveryId === id) this.csvRecoveryLoading = false;
      }
    },

    populateLibraryEditForm(item = null) {
      const target = item || this.librarySelected || this.selected || {};
      this.libraryEditForm = {
        artist: this.itemArtist(target),
        album: this.itemAlbum(target),
        track: target.title || target.track || target.name || '',
      };
    },

    repairLibrarySelected() {
      if (!this.librarySelected) return;
      const item = this.librarySelected;
      const fileId = item.file_id || item.id || '';
      if (item.source === 'navidrome' && !item.file_id) {
        Alpine.store('app').toast('This Navidrome song is visible, but Atrium has not matched it to a local file yet. Try Refresh after the library scan finishes.', 'warn', 7000);
        return;
      }
      this.populateLibraryEditForm(item);
      this.libraryEditing = true;
      this.libraryEditStatus = 'Update the fields, then save metadata.';
    },

    async saveLibraryMetadataInline() {
      const item = this.librarySelected || this.selected;
      if (!item) return;
      const fileId = item.file_id || item.id || '';
      if (item.source === 'navidrome' && !item.file_id) {
        this.libraryEditStatus = 'Atrium has not matched this Navidrome song to a local file yet.';
        Alpine.store('app').toast(this.libraryEditStatus, 'warn', 7000);
        return;
      }
      if (!fileId) {
        this.libraryEditStatus = 'No editable local file was found for this song.';
        Alpine.store('app').toast(this.libraryEditStatus, 'warn');
        return;
      }
      this.libraryEditLoading = true;
      this.libraryEditStatus = 'Saving metadata...';
      try {
        const data = await API.musicLibraryMetadata(fileId, {
          artist: this.libraryEditForm.artist,
          album: this.libraryEditForm.album,
          track: this.libraryEditForm.track,
        });
        const updated = data.item || {};
        const nextSelected = {
          ...item,
          ...updated,
          file_id: item.file_id || updated.id || fileId,
          id: item.id || updated.id || fileId,
        };
        this.librarySelected = nextSelected;
        this.selected = nextSelected;
        this.libraryItems = this.libraryItems.map(row => {
          const sameFile = (row.file_id || row.id || '') === fileId;
          return sameFile ? { ...row, ...nextSelected } : row;
        });
        this.cacheLibrary(this.libraryItems);
        this.libraryEditStatus = 'Metadata updated. Navidrome scan requested.';
        Alpine.store('app').toast('Music metadata updated', 'ok');
        await Promise.allSettled([this.loadRepair(true), this.loadRepairHistory()]);
      } catch (e) {
        this.libraryEditStatus = e.message || 'Metadata update failed';
        Alpine.store('app').toast(this.libraryEditStatus, 'bad');
      } finally {
        this.libraryEditLoading = false;
      }
    },

    canDeleteLibrarySelected() {
      return this.canRemoveLibrarySong(this.librarySelected || this.selected);
    },

    async deleteLibrarySelected(confirmed = false) {
      const item = this.librarySelected || this.selected;
      if (!item || this.libraryDeleteLoading) return;
      if (!this.canRemoveLibrarySong(item)) return;
      if (!confirmed) {
        this.musicLibraryConfirmItem = item;
        this.musicLibraryConfirmOpen = true;
        return;
      }
      this.musicLibraryConfirmOpen = false;
      this.libraryDeleteLoading = true;
      try {
        const result = await API.musicLibraryRemove(item);
        this.libraryItems = API.musicLibraryVisible(this.libraryItems);
        if (this.playlistSelected) this.playlistSelected = API.musicLibraryVisible(this.playlistSelected);
        this.cacheLibrary(this.libraryItems);
        this.librarySelected = this.filteredLibraryItems()[0] || null;
        this.selected = this.librarySelected;
        Alpine.store('app').toast(result.scan_started ? 'Song deleted. Navidrome rescan started.' : 'Song deleted, but Navidrome could not rescan. Try a library rescan when it reconnects.', result.scan_started ? 'ok' : 'warn', 7000);
        await this.loadLibrary(true);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not move song to quarantine', 'bad');
      } finally {
        this.libraryDeleteLoading = false;
      }
    },

    closeMusicLibraryConfirm() {
      this.musicLibraryConfirmOpen = false;
      this.musicLibraryConfirmItem = null;
    },

    confirmMusicLibraryDelete() {
      const item = this.musicLibraryConfirmItem;
      if (!item) return this.closeMusicLibraryConfirm();
      this.librarySelected = item;
      return this.deleteLibrarySelected(true);
    },

    async loadRepair(refresh = false) {
      try {
        const [issues, duplicates] = await Promise.allSettled([
          API.musicCoverIssues(30, refresh, false),
          API.musicDuplicates(20, refresh, true),
        ]);
        const coverItems = issues.status === 'fulfilled'
          ? (issues.value.items || issues.value.issues || []).map(item => ({ ...item, issue: 'Artwork' }))
          : [];
        const duplicateItems = duplicates.status === 'fulfilled'
          ? (duplicates.value.groups || []).map(group => ({
              ...group,
              issue: 'Duplicate',
              title: group.title || group.album || group.artist || 'Duplicate group',
            }))
          : [];
        this.repairItems = this.dedupeRepairItems([...coverItems, ...duplicateItems]).slice(0, 40);
        if (!this.repairSelected) this.selectRepair(this.repairItems[0] || null);
      } catch {
        this.repairItems = [];
      }
    },

    dedupeRepairItems(items) {
      const seen = new Set();
      return (items || []).filter((item, idx) => {
        const key = this.repairKey(item, idx);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },

    repairKey(item, idx = 0) {
      const id = String(item?.id || '').trim();
      const kind = String(item?.kind || item?.issue || '').trim();
      const target = Array.isArray(item?.targetFileIds) ? item.targetFileIds.join(',') : '';
      const title = this.itemTitle(item) || item?.title || item?.album || item?.artist || '';
      const raw = [id, kind, target, title, idx].filter(v => String(v || '').trim()).join('|');
      return raw || `repair-${idx}`;
    },

    refreshRepair() {
      return Promise.allSettled([this.loadRepair(true), this.loadRepairHistory()]);
    },

    selectRepair(item) {
      this.repairSelected = item || null;
      this.repairArtworkCandidates = [];
      this.repairStatus = '';
      const parts = this.repairParts(item);
      this.repairForm = {
        artist: parts.artist,
        album: parts.album,
        track: parts.track,
        artwork: 'suggested',
      };
      if (item) this.searchRepairArtwork();
    },

    async loadRepairHistory() {
      try {
        const data = await API.musicArtworkHistory(12);
        this.repairHistory = data.items || [];
      } catch {
        this.repairHistory = [];
      }
    },

    async searchRepairArtwork() {
      if (!this.repairSelected) return;
      const q = [this.repairForm.artist, this.repairForm.album, this.repairForm.track].filter(Boolean).join(' ').trim()
        || this.repairQuery(this.repairSelected);
      if (!q) return;
      this.repairLoading = true;
      this.repairStatus = 'Searching artwork...';
      try {
        const data = await API.musicArtworkSearch(q, 8);
        this.repairArtworkCandidates = data.items || [];
        this.repairStatus = this.repairArtworkCandidates.length ? 'Choose artwork to apply' : 'No artwork candidates found';
      } catch (e) {
        this.repairStatus = e.message || 'Artwork search failed';
      } finally {
        this.repairLoading = false;
      }
    },

    async applyRepairSuggestion() {
      if (!this.repairSelected) return;
      const embedded = (this.repairSelected.coverChoices || []).find(choice => choice.recommended) || (this.repairSelected.coverChoices || [])[0];
      if (embedded?.item?.id) {
        await this.applyEmbeddedCover(embedded);
        return;
      }
      const candidate = this.repairArtworkCandidates[0];
      if (candidate) {
        await this.applyArtworkCandidate(candidate);
        return;
      }
      await this.searchRepairArtwork();
    },

    async applyEmbeddedCover(choice) {
      if (!choice?.item?.id || !this.repairSelected) return;
      this.repairLoading = true;
      try {
        await API.musicAlbumCover({
          sourceFileId: choice.item.id,
          targetFileIds: this.repairSelected.targetFileIds || [],
        });
        this.repairStatus = 'Album cover repair applied. Refreshing issue list...';
        Alpine.store('app').toast('Album cover repair applied', 'ok');
        await Promise.allSettled([this.loadRepair(true), this.loadRepairHistory()]);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Cover repair failed', 'bad');
      } finally {
        this.repairLoading = false;
      }
    },

    async applyArtworkCandidate(candidate) {
      if (!candidate?.imageUrl || !this.repairSelected) return;
      this.repairLoading = true;
      try {
        await API.musicArtworkApply({
          imageUrl: candidate.imageUrl,
          targetFileIds: this.repairSelected.targetFileIds || [],
          album: this.repairSelected.album || {},
          applyScope: this.repairSelected.kind || '',
          artistHint: this.repairForm.artist || '',
          titleHint: this.repairForm.track || '',
          albumHint: this.repairForm.album || '',
        });
        this.repairStatus = 'Artwork update queued. Check repair log for the final result.';
        Alpine.store('app').toast('Artwork repair queued', 'ok');
        await this.loadRepairHistory();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Artwork repair failed', 'bad');
      } finally {
        this.repairLoading = false;
      }
    },

    async saveRepairMetadata() {
      const fileId = (this.repairSelected?.targetFileIds || [])[0] || this.repairSelected?.item?.id || '';
      if (!fileId) {
        Alpine.store('app').toast('Select one library song to update metadata', 'warn');
        return;
      }
      this.repairLoading = true;
      this.repairStatus = 'Saving metadata...';
      try {
        const data = await API.musicLibraryMetadata(fileId, {
          artist: this.repairForm.artist,
          album: this.repairForm.album,
          track: this.repairForm.track,
        });
        this.repairStatus = 'Metadata updated. Navidrome scan requested.';
        Alpine.store('app').toast('Music metadata updated', 'ok');
        await Promise.allSettled([this.loadLibrary(true), this.loadRepair(true), this.loadRepairHistory()]);
        const updated = data.item || {};
        if (updated.id) this.librarySelected = updated;
      } catch (e) {
        this.repairStatus = e.message || 'Metadata update failed';
        Alpine.store('app').toast(this.repairStatus, 'bad');
      } finally {
        this.repairLoading = false;
      }
    },

    async repairAll() {
      if (this.repairAllLoading) return;
      this.repairAllLoading = true;
      this.repairStatus = 'Repairing visible issues...';
      this.repairAllResults = [];
      this.repairAllSummary = null;
      try {
        const data = await API.musicRepairAllCoverIssues(20, false);
        this.repairAllResults = data.items || [];
        this.repairAllSummary = {
          queued: data.queued || 0,
          updated: data.updated || 0,
          skipped: data.skipped || 0,
          failed: data.failed || 0,
        };
        this.repairHistory = data.history || this.repairHistory;
        this.repairStatus = `${data.queued || 0} queued/applied, ${data.updated || 0} tracks updated, ${data.skipped || 0} skipped, ${data.failed || 0} failed.`;
        Alpine.store('app').toast(this.repairStatus, data.failed ? 'warn' : 'ok');
        await Promise.allSettled([this.loadRepair(true), this.loadRepairHistory()]);
        this.pollRepairRefresh();
      } catch (e) {
        this.repairStatus = e.message || 'Repair all failed';
        Alpine.store('app').toast(this.repairStatus, 'bad');
      } finally {
        this.repairAllLoading = false;
      }
    },

    pollRepairRefresh() {
      [1800, 4500, 9000].forEach(delay => {
        setTimeout(() => {
          if (this.section === 'repair') this.refreshRepair();
        }, delay);
      });
    },

    async ignoreRepairSelected() {
      if (!this.repairSelected?.id) return;
      this.repairLoading = true;
      try {
        await API.musicCoverIssueIgnore(this.repairSelected.id, true);
        Alpine.store('app').toast('Repair issue hidden', 'ok');
        this.repairSelected = null;
        await this.loadRepair(true);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not hide repair issue', 'bad');
      } finally {
        this.repairLoading = false;
      }
    },

    queueCount() {
      return (this.queueItems || []).filter(item => !['DONE', 'IMPORTED'].includes(String(item.status || '').toUpperCase())).length;
    },

    failedQueueCount() {
      return (this.queueItems || []).filter(item => String(item.status || '').toUpperCase().includes('FAIL')).length;
    },

    repairCount() {
      return (this.repairItems || []).length;
    },

    providerHealth() {
      return this.activeProviders().length ? 'OK' : 'Check';
    },

    queueStatus(item) {
      const status = String(item?.status || item?.state || '').toUpperCase();
      if (!status) return 'Queued';
      if (status === 'PROCESSING') return `${this.queueProgress(item) || 0}%`;
      if (status === 'DONE' || status === 'IMPORTED') return 'Done';
      if (status === 'FAILED') return 'Failed';
      return status.replace(/_/g, ' ');
    },

    queueProgress(item) {
      const raw = item?.progress ?? item?.progress_pct ?? item?.percent ?? item?.status?.progress;
      const n = Number(raw);
      if (!Number.isFinite(n)) return 0;
      return Math.max(0, Math.min(100, n <= 1 ? Math.round(n * 100) : Math.round(n)));
    },

    queueMeta(item) {
      return [item?.message, item?.stage, item?.provider, item?.created_at || item?.updated_at].filter(Boolean).join(' · ') || 'Music import request';
    },

    repairMeta(item) {
      if (!item) return '';
      const parts = this.repairParts(item);
      return [
        parts.album ? `Album: ${parts.album}` : '',
        parts.track ? `Track: ${parts.track}` : '',
        item.reason,
        item.suggestion,
        item.message,
        item.issue,
      ].filter(Boolean).join(' · ');
    },

    repairParts(item) {
      if (!item) return { artist: '', album: '', track: '', title: '' };
      const issueAlbum = item.album && typeof item.album === 'object' ? item.album : {};
      const issueItem = item.item && typeof item.item === 'object' ? item.item : {};
      const artist = issueItem.artist || item.artist || issueAlbum.artist || '';
      const album = issueItem.album || (typeof item.album === 'string' ? item.album : issueAlbum.album || issueAlbum.name || '') || item.albumName || '';
      const track = issueItem.title || issueItem.repairTitle || item.track || (item.kind === 'track' ? item.title : '') || '';
      const title = item.kind === 'album' || item.kind === 'split_album'
        ? [artist, album].filter(Boolean).join(' - ')
        : [artist, track || album].filter(Boolean).join(' - ');
      return {
        artist,
        album,
        track,
        title: title || item.title || item.name || item.id || 'Music repair item',
      };
    },

    repairQuery(item) {
      const album = item?.album || {};
      return [
        this.repairParts(item).artist || album.artist,
        this.repairParts(item).album || album.album || item?.albumName,
        this.repairParts(item).track || item?.item?.title,
      ].filter(Boolean).join(' ');
    },

    previewVideoId(url) {
      if (!url) return '';
      const match = String(url).match(/(?:v=|youtu\.be\/|\/embed\/)([a-zA-Z0-9_-]{11})/);
      return match ? match[1] : '';
    },

    previewSourceUrl(result = null) {
      const direct = result?.url || result?.webpage_url || result?.webpageUrl || result?.sourceUrl || '';
      if (direct) return direct;
      const provider = String(result?.provider || result?.source || '').toLowerCase();
      const id = String(result?.videoId || result?.video_id || result?.id || '').trim();
      return provider.includes('youtube') && /^[a-zA-Z0-9_-]{11}$/.test(id)
        ? `https://www.youtube.com/watch?v=${id}`
        : '';
    },

    canPreviewSource(result = this.recommendedSource()) {
      if (!result || result.provider === 'soulseek_slskd') return false;
      return !!result.streamUrl || !!this.previewVideoId(this.previewSourceUrl(result));
    },

    previewSource() {
      if (this.canPreviewSource(this.selectedSource)) return this.selectedSource;
      return (this.sourceResults || []).find(result => this.canPreviewSource(result)) || null;
    },

    warmSourcePreview(result = this.previewSource()) {
      const preview = this.sourcePreviewResult(result);
      if (preview) Alpine.store('previewPlayer')?.warm?.(preview);
    },

    sourcePreviewKey(result = this.recommendedSource()) {
      if (!result) return '';
      return `music-cinema-preview-${this.requestKey(result) || this.previewSourceUrl(result)}`;
    },

    sourcePreviewResult(result = this.previewSource()) {
      if (!this.canPreviewSource(result)) return null;
      const url = this.previewSourceUrl(result);
      const selected = this.selected || {};
      return {
        ...result,
        key: this.sourcePreviewKey(result),
        id: result.id || this.sourcePreviewKey(result),
        url,
        webpage_url: result.webpage_url || url,
        title: result.title || this.selectedTitle(),
        sub: [result.artist || this.selectedArtist(), result.uploader || result.channel || this.sourceLabel(result)].filter(Boolean).join(' · '),
        artist: result.artist || this.selectedArtist(),
        album: result.album || this.itemAlbum(selected),
        artworkUrl: result.artworkUrl || result.artworkThumbUrl || selected.artworkUrl || selected.artworkThumbUrl || '',
        coverUrl: result.coverUrl || selected.coverUrl || '',
        imageUrl: result.imageUrl || result.thumbnail || selected.imageUrl || selected.thumbnail || '',
        provider: result.provider || 'youtube',
        duration: Number(result.duration || result.durationSeconds || result.previewDuration || 0) || 0,
        musicCinemaRequest: true,
        previewOnly: true,
        selectedSnapshot: this.selected ? { ...this.selected } : null,
        sourceResult: { ...result },
      };
    },

    sourcePreviewQueue() {
      const current = this.sourcePreviewResult(this.previewSource());
      const related = this.mobilePlayerRecommendations().map(item => this.recommendationPreviewTarget(item)).filter(Boolean);
      const seen = new Set();
      return [current, ...related].filter(item => {
        const key = item?.key || item?.url;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    },

    recommendationPreviewTarget(item) {
      const libraryMatch = (this.libraryItems || []).find(row => {
        if (String(item?.id || '') && String(row.id || row.file_id || '') === String(item.id)) return true;
        const title = this.canonicalMusicText(this.itemTitle(item), true);
        const artist = this.canonicalMusicText(this.itemArtist(item));
        return !!title && this.canonicalMusicText(this.itemTitle(row), true) === title
          && (!artist || this.canonicalMusicText(this.itemArtist(row)) === artist);
      });
      if (libraryMatch) return this.previewLibraryTarget(libraryMatch);
      const preview = item?.preview || {};
      const url = preview.url || preview.webpage_url || '';
      if (preview.status !== 'available' || !url) return null;
      return {
        key: `music-recommendation-preview:${this.itemKey(item) || url}`,
        id: item.id || preview.videoId || url,
        url,
        webpage_url: url,
        title: this.itemTitle(item),
        sub: [this.itemArtist(item), this.itemAlbum(item)].filter(Boolean).join(' · '),
        artist: this.itemArtist(item),
        album: this.itemAlbum(item),
        artworkUrl: item.artworkUrl || preview.thumbnailUrl || '',
        imageUrl: preview.thumbnailUrl || '',
        provider: preview.provider || 'youtube',
        duration: Number(preview.duration || 0) || 0,
        musicCinemaRequest: true,
        selectedSnapshot: { ...item },
        sourceResult: { ...preview, title: this.itemTitle(item), artist: this.itemArtist(item) },
      };
    },

    isSourcePreviewOpen(result = this.recommendedSource()) {
      const key = this.sourcePreviewKey(result);
      return !!key && Alpine.store('previewPlayer')?.openKey === key;
    },

    sourcePreviewState(result = this.recommendedSource()) {
      if (!this.isSourcePreviewOpen(result)) return 'idle';
      const player = Alpine.store('previewPlayer');
      if (player?.loading) return 'loading';
      return player?.playing ? 'playing' : 'paused';
    },

    sourcePreviewLabel(result = this.recommendedSource()) {
      const state = this.sourcePreviewState(result);
      if (!this.canPreviewSource(result)) return 'No preview';
      if (state === 'loading') return 'Loading preview';
      if (state === 'playing') return 'Playing';
      if (state === 'paused') return 'Pause';
      return 'Preview';
    },

    toggleSourcePreview(result = this.previewSource()) {
      const preview = this.sourcePreviewResult(result);
      if (!preview) {
        Alpine.store('app').toast('Preview unavailable for this source', 'warn');
        return;
      }
      Alpine.store('previewPlayer')?.play(preview, this.sourcePreviewQueue());
    },

    previewDetailApplies(detail = {}) {
      return !!detail?.item?.musicCinemaRequest;
    },

    applyPreviewDetail(detail = {}) {
      if (!this.previewDetailApplies(detail)) return null;
      const preview = detail.item || {};
      const result = preview.sourceResult || preview;
      this.selected = preview.selectedSnapshot || this.selected || {
        type: 'track',
        title: preview.title || result.title || 'Preview',
        artist: result.artist || result.uploader || '',
      };
      this.selectedSource = result;
      const key = this.requestKey(result);
      this.sourceResults = [
        result,
        ...(this.sourceResults || []).filter(row => this.requestKey(row) !== key),
      ];
      this.manualQuery = result.title || this.sourceQuery(this.selected);
      this.detailTracks = [];
      this.setSection('detail');
      try { Alpine.store('app').showTab('music_cinema'); } catch {}
      return result;
    },

    async importPreviewCurrent(detail = {}) {
      const result = this.applyPreviewDetail(detail);
      if (!result) return;
      await this.downloadRecommended();
    },

    openPreviewCurrent(detail = {}) {
      if (!this.applyPreviewDetail(detail)) return;
      if (window.matchMedia?.('(max-width: 760px)')?.matches) this.mobilePlayerOpen = true;
      else this.desktopPlayerOpen = true;
    },

    sourceQuery(item) {
      if (!item) return this.query.trim();
      const artist = this.itemArtist(item);
      if (item.type === 'artist') return artist || this.itemTitle(item);
      const track = item?.track?.name || (typeof item?.track === 'string' ? item.track : '') || this.itemTitle(item);
      const album = this.itemAlbum(item);
      if (this.type === 'album' && album) return [artist, album].filter(Boolean).join(' ');
      if (item?.type === 'album' && album) return [artist, album].filter(Boolean).join(' ');
      return [artist, track].filter(Boolean).join(' ') || this.query.trim();
    },

    downloadIdentity(result = {}) {
      const manual = this.selected?.manual;
      const topicArtist = /\s+-\s+Topic$/i.test(result.uploader || '') ? result.uploader.replace(/\s+-\s+Topic$/i, '') : '';
      const artist = manual
        ? (result.artist || topicArtist)
        : (this.itemArtist(this.selected || {}) || result.artist || topicArtist || '');
      const album = this.selected?.album?.name || (typeof this.selected?.album === 'string' ? this.selected.album : this.selected?.album?.album) || this.selected?.albumName || '';
      const selectedType = String(this.selected?.type || this.type || 'track').toLowerCase();
      const explicitTrack = this.selected?.track?.name || this.selected?.track || '';
      const track = manual ? (result.track || result.clean_title || result.title || '')
        : (explicitTrack || (selectedType === 'track' ? this.selected?.title : '') || result.track || result.title || this.selectedTitle());
      return {
        artist,
        album,
        track,
        recommendation: {
          id: this.selected?.id || this.itemKey(this.selected || {}),
          source: this.selected?.source || result.provider || result.source || '',
          reason: this.selected?.reason || '',
          section: this.selected?.section || '',
          requestType: this.selected?.type || this.type || 'track',
          artist,
          album,
          track,
          previewVideoId: this.selected?.previewVideoId || '',
        },
      };
    },

    isArtistDetail() {
      return String(this.selected?.type || this.type || '').toLowerCase() === 'artist';
    },

    selectedTitle() {
      return this.itemTitle(this.selected || {}) || this.query || 'Music details';
    },

    selectedArtist() {
      return this.itemArtist(this.selected || {});
    },

    selectedKind() {
      return this.selected?.type || this.type || 'track';
    },

    selectedMeta() {
      if (!this.selected) return 'Choose a recommendation or search result to inspect providers and import options.';
      if (this.isArtistDetail()) return 'Choose a song by this artist, then review the best download source before importing.';
      return this.itemSubtitle(this.selected) || 'Provider search will pick the strongest source first.';
    },

    itemTitle(item) {
      if (!item) return '';
      if (item.issue || item.kind === 'split_album' || item.item) return this.repairParts(item).title;
      const title = this.cleanMusicDisplayTitle(item.track?.name || item.album?.name || item.artist?.name || item.title || item.name || item.label || item.filename || item.id || '');
      const prefix = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
      return prefix && this.libraryArtistKey(prefix[1]) === this.libraryArtistKey(this.itemArtist(item)) ? prefix[2] : title;
    },

    itemArtist(item) {
      if (!item) return '';
      const album = item.album && typeof item.album === 'object' ? item.album : null;
      return item.artist?.name || item.artist || album?.artist || item.albumArtist || item.uploader || item.item?.artist || '';
    },

    displayItemTitle(item) {
      const title = this.itemTitle(item);
      if (!title || ['artist', 'album', 'playlist', 'split_album'].includes(item?.type || item?.kind)) return title;
      return API.musicSongTitle(title) || 'Untitled song';
    },

    itemSubtitle(item) {
      if (!item) return '';
      const bits = [];
      const artist = this.itemArtist(item);
      const album = this.itemAlbum(item);
      const kind = item.type || item.kind || '';
      if (artist && artist !== this.itemTitle(item)) bits.push(artist);
      if (album && album !== this.itemTitle(item)) bits.push(album);
      if (kind) bits.push(kind);
      if (item.libraryStatus) bits.push(this.statusLabel(item.libraryStatus));
      return bits.join(' · ') || item.reason || item.path || '';
    },

    itemAlbum(item) {
      if (!item) return '';
      return API.musicAlbumName(item.album?.name || (typeof item.album === 'string' ? item.album : item.album?.album)) || API.musicAlbumName(item.albumName);
    },

    itemPath(item) {
      return item?.localPath || item?.path || item?.file || item?.filename || '/mnt/media/Music';
    },

    resultMeta(result) {
      if (!result) return '';
      const parts = [];
      parts.push(this.sourceLabel(result));
      if (result.uploader || result.artist) parts.push(result.uploader || result.artist);
      if (result.size) parts.push(fmtBytes(result.size));
      if (result.duration) parts.push(fmtDuration(result.duration));
      if (result.bitrate) parts.push(`${result.bitrate} kbps`);
      return parts.filter(Boolean).join(' · ');
    },

    sourceLabel(result) {
      const provider = result?.provider || result?.source || '';
      const match = (this.providers || []).find(p => p.id === provider);
      return match?.displayName || provider || 'Source';
    },

    seedSubtitle(seed) {
      if (seed?.manual) return 'Search download sources';
      const bits = [];
      const title = this.itemTitle(seed);
      const artist = this.itemArtist(seed);
      const album = this.itemAlbum(seed);
      const kind = seed?.type || seed?.kind || '';
      if (artist && artist !== title) bits.push(artist);
      if (album && album !== title) bits.push(album);
      if (kind) bits.push(kind);
      return bits.join(' · ') || seed?.reason || 'Music recommendation seed';
    },

    isInNavidrome(item) {
      return API.musicRecommendationOwned(item);
    },

    recommendationStatusLabel(item) {
      if (item?.queueStatus?.status) return this.statusLabel(item.queueStatus.status);
      return this.statusLabel(item?.libraryStatus || 'missing');
    },

    statusLabel(status) {
      const map = {
        in_library: 'In library',
        partially_in_library: 'Partially in library',
        missing: 'Not in library',
        queued: 'Queued',
        available: 'Available',
      };
      return map[status] || status;
    },

    coverStyle(item) {
      const url = this.coverUrl(item);
      const title = this.itemTitle(item) || item?.label || 'Music';
      const hue = this.hashHue(title);
      const fallback = `linear-gradient(135deg, hsl(${hue} 74% 46%), hsl(${(hue + 70) % 360} 70% 16%))`;
      return url ? `background-image:url("${String(url).replace(/"/g, '%22')}"),${fallback}` : `background:${fallback}`;
    },

    suggestionCoverStyle(item) {
      if (!item?.artworkThumbUrl) return this.coverStyle(item);
      const title = this.itemTitle(item) || item?.label || 'Music';
      const hue = this.hashHue(title);
      const fallback = `linear-gradient(135deg, hsl(${hue} 74% 46%), hsl(${(hue + 70) % 360} 70% 16%))`;
      return `background-image:url("${String(item.artworkThumbUrl).replace(/"/g, '%22')}"),${fallback}`;
    },

    artworkIdentityKey(item) {
      if (!item) return '';
      const artist = this.canonicalMusicText(this.itemArtist(item));
      const album = this.canonicalMusicText(this.itemAlbum(item), true);
      const title = this.canonicalMusicText(this.itemTitle(item), true);
      if (album) return `album:${artist}|${album}`;
      if (title) return `track:${artist}|${title}`;
      return this.itemKey(item);
    },

    directCoverUrl(item) {
      if (!item) return '';
      const direct = item.artworkUrl || item.artwork_url || item.image || item.imageUrl || item.thumbnail || item.thumb || item.item?.artworkUrl || item.item?.imageUrl;
      if (direct) {
        return direct;
      }
      if (item.coverArt) return API.naviCoverUrl(item.coverArt, item.sharedPlaylistId);
      const suppliedCover = String(item.coverUrl || item.cover_url || '').trim();
      if (suppliedCover) {
        const navidromeMatch = suppliedCover.match(/\/api\/v1\/navidrome\/cover\/([^?#/]+)/);
        if (navidromeMatch?.[1]) {
          try { return API.naviCoverUrl(decodeURIComponent(navidromeMatch[1])); } catch { return API.naviCoverUrl(navidromeMatch[1]); }
        }
        return suppliedCover;
      }
      const coverHash = item.cover_hash || item.coverHash || item.item?.coverHash;
      if (coverHash) return API.musicLibraryCoverCacheUrl(coverHash, item.id || item.file_id || item.item?.id || '');
      if ((item.id || item.file_id) && (item.path || item.filename || item.file || item.repairSupported)) return API.musicLibraryCoverUrl(item.id || item.file_id);
      return '';
    },

    coverUrl(item) {
      if (!item) return '';
      if (item.offline) return item.cover_object_url || '';
      const identity = this.artworkIdentityKey(item);
      const key = this.itemKey(item);
      return this.artworkCache[identity] || this.artworkCache[key] || this.directCoverUrl(item);
    },

    playlistCoverUrls(item) {
      const ids = Array.isArray(item?.coverArts) ? item.coverArts : [];
      const supplied = Array.isArray(item?.coverUrls) ? item.coverUrls : [];
      const urls = [
        ...ids.map(id => API.naviCoverUrl(id, item.sharedPlaylistId)),
        ...(item.sharedPlaylistId ? [] : [...supplied, this.directCoverUrl(item)]),
      ].map(value => String(value || '').trim()).filter(Boolean);
      return [...new Set(urls)].slice(0, 4);
    },

    playlistCoverStyle(item) {
      const urls = this.playlistCoverUrls(item);
      if (urls.length === 1) return this.coverStyle({ ...item, artworkUrl: urls[0] });
      if (!urls.length) return this.coverStyle(item);
      const tiles = [...urls];
      while (tiles.length < 4) tiles.push(urls[tiles.length % urls.length]);
      const escaped = tiles.slice(0, 4).map(url => `url("${String(url).replace(/"/g, '%22')}")`);
      return `background-image:${escaped.join(',')};background-size:50% 50%;background-position:left top,right top,left bottom,right bottom;background-repeat:no-repeat`;
    },

    artworkSearchQuery(item) {
      return [this.itemArtist(item), this.itemAlbum(item), this.itemTitle(item)].filter(Boolean).join(' ').trim();
    },

    probeArtwork(url, timeout = 5000) {
      if (!url) return Promise.resolve(false);
      return new Promise(resolve => {
        const image = new Image();
        let done = false;
        const finish = value => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          image.onload = null;
          image.onerror = null;
          resolve(value);
        };
        const timer = window.setTimeout(() => finish(false), timeout);
        image.onload = () => finish(image.naturalWidth > 1 && image.naturalHeight > 1);
        image.onerror = () => finish(false);
        image.decoding = 'async';
        image.src = url;
      });
    },

    resetMusicArtworkRequests() {
      artworkEpoch += 1;
      artworkObserver?.disconnect();
      artworkObserver = null;
      artworkTargets = new WeakMap();
      artworkRetryTimers.forEach(clearTimeout);
      artworkRetryTimers.clear();
    },

    observeMusicArtwork(element, item) {
      if (!element || !item || item.offline) return;
      const key = this.artworkIdentityKey(item);
      if (!key || artworkTargets.get(element)?.key === key) return;
      artworkTargets.set(element, { key, item });
      if (typeof IntersectionObserver === 'undefined') {
        this.queueArtworkResolution(item);
        return;
      }
      if (!artworkObserver) artworkObserver = new IntersectionObserver(entries => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          artworkObserver.unobserve(entry.target);
          const target = artworkTargets.get(entry.target);
          if (target && entry.target.isConnected) this.queueArtworkResolution(target.item);
        }
      }, { rootMargin: '160px' });
      artworkObserver.observe(element);
    },

    catalogueCoverUrl(item) {
      if (!item || item.offline || typeof API.naviHiresCoverUrl !== 'function') return '';
      const kind = String(item.type || item.kind || '').toLowerCase();
      if (kind === 'artist' || kind === 'playlist' || kind === 'podcast') return '';
      const artist = this.itemArtist(item), title = this.itemTitle(item);
      const album = this.itemAlbum(item) || (kind === 'album' ? title : '');
      if (!artist || !(title || album)) return '';
      return API.naviHiresCoverUrl({ artist, title: kind === 'album' ? '' : title, album }, 'small');
    },

    retryMusicArtwork(item, key, epoch) {
      if (epoch !== artworkEpoch || artworkRetryTimers.has(key)) return;
      const count = Math.min(4, Number(this._artworkResolved[key]?.attempts || 0));
      this._artworkResolved[key] = { attempts: count + 1 };
      const timer = window.setTimeout(() => {
        artworkRetryTimers.delete(key);
        if (epoch === artworkEpoch) this.queueArtworkResolution(item);
      }, [2500, 6500, 15000, 30000, 60000][count]);
      artworkRetryTimers.set(key, timer);
    },

    queueArtworkResolution(item) {
      if (!item || item.offline || Alpine.store('app')?.offlineMode) return Promise.resolve('');
      const key = this.artworkIdentityKey(item);
      if (!key) return Promise.resolve('');
      if (this.artworkCache[key]) return Promise.resolve(this.artworkCache[key]);
      if (this._artworkResolved[key] === true || artworkRetryTimers.has(key)) return Promise.resolve(this.directCoverUrl(item));
      if (this._artworkPending[key]) return this._artworkPending[key];
      let finish;
      const promise = new Promise(resolve => { finish = resolve; });
      this._artworkPending[key] = promise;
      this._artworkQueue.push({ item, key, finish, epoch: artworkEpoch });
      this.pumpArtworkQueue();
      return promise;
    },

    pumpArtworkQueue() {
      const maxActive = window.matchMedia?.('(max-width: 760px)')?.matches ? 2 : 3;
      while (this._artworkActive < maxActive && this._artworkQueue.length) {
        const job = this._artworkQueue.shift();
        this._artworkActive += 1;
        this.resolveArtworkNow(job.item, job.key, job.epoch)
          .then(job.finish)
          .catch(() => job.finish(''))
          .finally(() => {
            if (job.epoch !== artworkEpoch) return;
            delete this._artworkPending[job.key];
            this._artworkActive = Math.max(0, this._artworkActive - 1);
            this.pumpArtworkQueue();
          });
      }
    },

    async resolveArtworkNow(item, key, epoch = artworkEpoch) {
      const primary = this.directCoverUrl(item);
      const catalogue = this.catalogueCoverUrl(item);
      if (catalogue) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), 10000);
        try {
          const response = await fetch(catalogue, { credentials: 'same-origin', signal: controller.signal });
          if (epoch !== artworkEpoch) return '';
          if (response.status === 202 || response.headers.get('X-PiMedia-Art-Pending') === '1') {
            this.retryMusicArtwork(item, key, epoch);
            return primary;
          }
          if (response.ok && response.headers.get('content-type')?.startsWith('image/')) {
            const blob = await response.blob();
            const preview = URL.createObjectURL(blob);
            let valid = false;
            try { valid = await this.probeArtwork(preview); } finally { URL.revokeObjectURL(preview); }
            if (epoch !== artworkEpoch) return '';
            if (valid) {
              this.artworkCache[key] = catalogue;
              this._artworkResolved[key] = true;
              this.scheduleArtworkFallbackPersist();
              this.syncPreviewArtwork(item, catalogue);
              return catalogue;
            }
          } else if (response.status !== 404) {
            this.retryMusicArtwork(item, key, epoch);
            return primary;
          }
        } catch {
          if (epoch === artworkEpoch) this.retryMusicArtwork(item, key, epoch);
          return primary;
        } finally { clearTimeout(timer); }
      }
      if (epoch !== artworkEpoch) return '';
      if (primary && await this.probeArtwork(primary)) {
        if (epoch !== artworkEpoch) return '';
        // Embedded art is an immediate fallback, never a persisted catalogue
        // hit: a later visit must be able to discover newly available art.
        this._artworkResolved[key] = true;
        this.syncPreviewArtwork(item, primary);
        return primary;
      }
      const query = this.artworkSearchQuery(item);
      if (!query) {
        this._artworkResolved[key] = true;
        return '';
      }
      try {
        const data = await API.musicArtworkSearch(query, 4);
        if (epoch !== artworkEpoch) return '';
        const artist = this.canonicalMusicText(this.itemArtist(item));
        const album = this.canonicalMusicText(this.itemAlbum(item), true);
        const candidates = data.items || [];
        const ranked = [...candidates].sort((a, b) => {
          const score = row => Number(!!album && this.canonicalMusicText(row.album || row.title, true) === album) * 4
            + Number(!!artist && this.canonicalMusicText(row.artist) === artist) * 3;
          return score(b) - score(a);
        });
        const image = ranked.map(row => row.imageUrl || row.thumbUrl || '').find(Boolean) || '';
        // Apple artwork candidates are already validated by the backend. Use
        // them immediately so mobile cards do not download the same image once
        // for a probe and a second time for the visible background.
        const trustedArtwork = /^https:\/\/is[1-5]-ssl\.mzstatic\.com\//i.test(image);
        if (image && (trustedArtwork || await this.probeArtwork(image))) {
          if (epoch !== artworkEpoch) return '';
          this.artworkCache[key] = image;
          this._artworkResolved[key] = true;
          this.scheduleArtworkFallbackPersist();
          this.syncPreviewArtwork(item, image);
          return image;
        }
      } catch { /* artwork is optional */ }
      if (epoch !== artworkEpoch) return '';
      this._artworkResolved[key] = true;
      return '';
    },

    syncPreviewArtwork(item, image) {
      const player = Alpine.store('previewPlayer');
      if (!player?.item || !image) return;
      const current = player.item.selectedSnapshot || player.item.sourceResult || player.item;
      if (this.artworkIdentityKey(current) !== this.artworkIdentityKey(item)) return;
      player.item = {
        ...player.item,
        artworkUrl: image,
        coverUrl: image,
        selectedSnapshot: player.item.selectedSnapshot ? { ...player.item.selectedSnapshot, artworkUrl: image, coverUrl: image } : player.item.selectedSnapshot,
      };
      player.queue = (player.queue || []).map(row => {
        const snapshot = row.selectedSnapshot || row.sourceResult || row;
        return this.artworkIdentityKey(snapshot) === this.artworkIdentityKey(item)
          ? { ...row, artworkUrl: image, coverUrl: image }
          : row;
      });
    },

    async hydrateArtwork(items) {
      await Promise.allSettled((items || []).filter(Boolean).map(item => this.queueArtworkResolution(item)));
    },

    hashHue(value) {
      let hash = 0;
      const text = String(value || 'music');
      for (let i = 0; i < text.length; i += 1) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
      return Math.abs(hash) % 360;
    },

    resultIdentity(item) {
      return [
        item?.provider || item?.source || '',
        item?.id || item?.file_id || '',
        item?.url || item?.webpage_url || item?.path || '',
        this.itemTitle(item),
        this.itemArtist(item),
        this.itemAlbum(item),
        item?.type || item?.kind || item?.result_type || '',
      ].filter(Boolean).join('|').trim().toLowerCase();
    },

    itemKey(item) {
      return item?.sourceRef || this.resultIdentity(item) || JSON.stringify(item || {});
    },

    seedKey(seed, index = 0) {
      return `${this.resultIdentity(seed) || seed?.id || 'seed'}:${index}`;
    },

    suggestionRowKey(seed, index = 0) {
      return this.seedKey(seed, index);
    },

    requestKey(result) {
      return result?.sourceRef || this.resultIdentity(result) || result?.title || '';
    },
  };
}
