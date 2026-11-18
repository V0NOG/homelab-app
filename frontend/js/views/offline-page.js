function offlineView() {
  return {
    tab: window.matchMedia('(min-width: 761px)').matches ? 'manage' : localStorage.getItem('hl_offline_tab') || 'manage',
    managerKind: 'all',
    mobileRecentOnly: false,
    mobileAppSwitcherOpen: false,
    mobileMangaGroupKey: '',
    managerQuery: '',
    managerDeleteOpen: false,
    managerDeleteRow: null,
    mediaView: localStorage.getItem('hl_offline_media_view') || 'watch',
    mediaSavedRoot: localStorage.getItem('hl_offline_media_saved_root') || 'movies',
    bookView: localStorage.getItem('hl_offline_book_view') || 'library',
    bookReaderFullscreen: false,
    mangaView: localStorage.getItem('hl_offline_manga_view') || 'library',
    loading: false,
    openingCount: 0,
    _loadAllPromise: null,
    openingTitle: '',
    status: '',
    videoItems: [],
    musicItems: [],
    podcastItems: [],
    audiobookItems: [],
    _playerObjectUrls: [],
    _offlineMusicRun: 0,
    bookItems: [],
    bookSearchQuery: '',
    bookSearchResults: [],
    bookSearchOpen: false,
    bookSearching: false,
    bookSearchStatus: '',
    bookSearchBlocked: false,
    recentBooks: [],
    bookBrowsePath: '',
    bookBrowseFilter: '',
    bookBrowseItems: [],
    bookBrowseLoading: false,
    bookBrowseStatus: '',
    mangaItems: [],
    _mangaCoverObjectUrls: [],
    mangaQuery: '',
    mangaSearchResults: [],
    mangaSearchOpen: false,
    mangaSearching: false,
    mangaSearchStatus: '',
    mangaSelected: null,
    mangaChapters: [],
    mangaChapterOrder: localStorage.getItem('hl_offline_manga_chapter_order') || 'asc',
    mangaDetailLoading: false,
    mangaSavingAll: false,
    mangaOpenGroups: {},
    mangaProgress: {},
    mangaReaderMode: localStorage.getItem('hl_offline_manga_reader_mode') || 'paged',
    offlineMangaReaderScale: Number.parseInt(localStorage.getItem('hl_offline_manga_reader_scale') || '100', 10) || 100,
    mangaPageTurnClass: '',
    _mangaSwipe: null,
    mangaReader: { open: false, record: null, pages: [], pageIndex: 0, status: '' },
    browseRoot: 'movies',
    browsePath: '',
    browseFilter: '',
    browseItems: [],
    browseLoading: false,
    browseStatus: '',
    saving: {},
    videoConverting: {},
    activeVideoTimer: null,
    _activeVideoBackoffUntil: 0,
    player: { open: false, item: null, url: '', kind: '', type: '', status: '', preparing: false, progress: 0, progressLabel: '' },
    bookPageTurnClass: '',
    _bookSwipe: null,
    bookReader: booksView(),

    initWorkspace() {
      const refresh = () => { if (Alpine.store('app').offlineMode) this.loadAll(); };
      this.$watch('$store.app.offlineMode', refresh);
      window.addEventListener('pimedia:offline-downloads-changed', refresh);
      refresh();
    },

    workspaceRows(kind) {
      const rows = this.managerRows(true);
      return rows.filter(row => row.kind === kind || (kind === 'book' && row.kind === 'audiobook'));
    },

    workspaceVideoRows(section) {
      const kind = { movies: 'Movie', shows: 'TV' }[section];
      const query = this.managerQuery.trim().toLowerCase();
      return this.workspaceRows('video').filter(row => (!kind || row.label === kind)
        && (!query || [row.title, row.item.series_title].some(text => text?.toLowerCase().includes(query))));
    },

    openWorkspaceRow(row) {
      const page = document.querySelector('.offlinePage');
      if (page) return Alpine.$data(page).openDesktopManagerRow(row);
    },

    async lazyInit() {
      this.loadMangaProgress();
      await this.loadAll();
      this.refreshActiveVideoConversions();
      if (!this._bound) {
        this._bound = true;
        this.activeVideoTimer = setInterval(() => this.refreshActiveVideoConversions(), 5000);
        window.addEventListener('pimedia:offline-downloads-changed', () => this.loadSaved());
        window.addEventListener('pimedia:offline-mode-change', () => this.loadAll());
        window.addEventListener('pimedia:auth-changed', () => {
          if (this.podcastItems.length) releasePodcastCovers(this.podcastItems);
          this.podcastItems = [];
        });
        window.addEventListener('pimedia:offline-tab', event => {
          const tab = event.detail?.tab || 'movies';
          if (tab === 'manga' && window.matchMedia('(min-width: 761px)').matches) {
            this.setMobileManagerFilter('manga');
            this.setTab('manage');
          } else this.setTab(tab);
        });
        document.addEventListener('fullscreenchange', () => {
          if (!document.fullscreenElement) this.bookReaderFullscreen = false;
        });
      }
    },

    setTab(tab) {
      if (!['manage', 'movies', 'books', 'manga', 'downloads'].includes(tab)) return;
      this.tab = tab;
      localStorage.setItem('hl_offline_tab', tab);
      this.refreshForTab();
    },

    setMediaView(view) {
      if (!['watch', 'add'].includes(view)) return;
      this.mediaView = view;
      localStorage.setItem('hl_offline_media_view', view);
      if (view === 'add') this.loadBrowse();
    },

    setMediaSavedRoot(root) {
      this.mediaSavedRoot = ['tv', 'youtube'].includes(root) ? root : 'movies';
      localStorage.setItem('hl_offline_media_saved_root', this.mediaSavedRoot);
    },

    setBookView(view) {
      if (!['library', 'reader', 'add'].includes(view)) return;
      this.bookView = view;
      localStorage.setItem('hl_offline_book_view', view);
      if (view === 'add' && !Alpine.store('app')?.offlineMode) {
        Promise.all([this.loadRecentBooks(), this.loadBookBrowse()]).catch(() => {});
      }
    },

    setMangaView(view) {
      if (!['library', 'reader', 'add'].includes(view)) return;
      this.mangaView = view;
      localStorage.setItem('hl_offline_manga_view', view);
      if (view === 'library') this.loadManga();
    },

    async refreshForTab() {
      if (this.tab === 'manage') {
        await Promise.all([this.loadSaved(), this.loadBooks(), this.loadManga()]);
      } else if (this.tab === 'movies') {
        await this.loadSaved();
        await this.loadBrowse();
      } else if (this.tab === 'books') {
        await Promise.all([this.loadBooks(), this.loadRecentBooks(), this.loadBookBrowse()]);
      } else if (this.tab === 'manga') {
        await this.loadManga();
      }
    },

    managerRows(all = false) {
      const videos = (this.videoItems || []).map(item => ({
        key: `video:${item.id}`, kind: item.youtube_id ? 'youtube' : 'video', label: item.youtube_id ? 'YouTube' : this.videoRoot(item) === 'tv' ? 'TV' : 'Movie',
        title: item.title || item.filename || 'Offline video', meta: this.mediaMeta(item), size: Number(item.size || 0), savedAt: item.saved_at || 0, item,
      }));
      const books = (this.bookItems || []).map(item => ({
        key: `book:${item.id}`, kind: 'book', label: 'Book', title: item.title || item.filename || 'Offline book',
        meta: this.bookMeta(item), size: Number(item.size || 0), savedAt: item.saved_at || 0, item,
      }));
      const manga = (this.mangaItems || []).map(item => ({
        key: `manga:${item.id}`, kind: 'manga', label: 'Manga', title: item.series?.title || 'Offline manga',
        meta: [`Chapter ${item.chapter?.chapter || '?'}`, `${item.page_count || item.pages?.length || 0} pages`, this.mangaRecordProgress(item)].filter(Boolean).join(' · '),
        size: Number(item.size || 0), savedAt: item.saved_at || 0, item,
      }));
      const music = (this.musicItems || []).map(item => ({
        key: `music:${item.id}`, kind: 'music', label: 'Song', title: API.musicSongTitle(item.title) || 'Offline song',
        meta: [item.artist, item.album].filter(Boolean).join(' · '), size: Number(item.size || 0), savedAt: item.saved_at || 0, item,
      }));
      const audiobooks = (this.audiobookItems || []).map(item => ({
        key: `audiobook:${item.id}`, kind: 'audiobook', label: 'Audiobook', title: item.title || 'Offline audiobook',
        meta: [item.author, `${(item.tracks || []).length} part${(item.tracks || []).length === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
        size: Number(item.size || 0), savedAt: item.saved_at || 0, item,
      }));
      const podcasts = this.podcastItems.map(item => ({
        key: item.id, kind: 'podcast', label: 'Podcast', title: item.episode.title, meta: item.show.title,
        size: item.size, savedAt: item.saved_at, item,
      }));
      const q = this.managerQuery.trim().toLowerCase();
      return [...videos, ...books, ...manga, ...music, ...audiobooks, ...podcasts]
        .filter(row => all || this.managerKind === 'all' || row.kind === this.managerKind)
        .filter(row => all || !q || `${row.title} ${row.meta} ${row.label}`.toLowerCase().includes(q))
        .sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0));
    },

    mobileManagerRows() {
      const q = this.managerQuery.trim().toLowerCase();
      const regularRows = this.managerRows().filter(row => row.kind !== 'manga');
      const mangaRows = this.mangaGroups().map(group => ({
        key: `manga-series:${group.key}`,
        kind: 'manga',
        label: 'Manga series',
        title: group.series?.title || 'Offline manga',
        meta: this.mangaMeta(group),
        size: group.records.reduce((total, record) => total + Number(record.size || 0), 0),
        savedAt: Math.max(0, ...group.records.map(record => Number(record.saved_at || 0))),
        item: group.records[0] || null,
        group,
      })).filter(row => !q || `${row.title} ${row.meta} ${row.label}`.toLowerCase().includes(q));
      let rows = this.managerKind === 'manga'
        ? mangaRows
        : (this.managerKind === 'all' ? [...regularRows, ...mangaRows] : regularRows);
      rows.sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0));
      return this.mobileRecentOnly ? rows.slice(0, 8) : rows;
    },

    mobileMangaGroup() {
      if (!this.mobileMangaGroupKey) return null;
      return this.mangaGroups().find(group => group.key === this.mobileMangaGroupKey) || null;
    },

    openMobileMangaGroup(group) {
      if (!group?.key) return;
      this.managerKind = 'manga';
      this.mobileRecentOnly = false;
      this.mobileMangaGroupKey = group.key;
      Alpine.nextTick(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' }));
    },

    closeMobileMangaGroup() {
      this.mobileMangaGroupKey = '';
      Alpine.nextTick(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' }));
    },

    async openMobileMangaChapter(record) {
      if (!record) return;
      this.mobileMangaGroupKey = '';
      await this.openManga(record);
    },

    setMobileManagerFilter(kind = 'all', recent = false) {
      this.managerKind = ['all', 'video', 'youtube', 'book', 'manga', 'music', 'audiobook', 'podcast'].includes(kind) ? kind : 'all';
      this.mobileRecentOnly = !!recent;
      this.mobileMangaGroupKey = '';
    },

    mobileVisitApp(tab) {
      this.mobileAppSwitcherOpen = false;
      if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.();
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab !== 'offline') Alpine.store('app')?.showTab?.(tab);
    },

    managerTotalSize() {
      return [...(this.videoItems || []), ...(this.bookItems || []), ...(this.mangaItems || []), ...(this.musicItems || []), ...(this.audiobookItems || []), ...this.podcastItems]
        .reduce((total, item) => total + Number(item.size || 0), 0);
    },

    managerKindCount(kind) {
      if (kind === 'video' || kind === 'youtube') return this.videoItems.filter(item => !!item.youtube_id === (kind === 'youtube')).length;
      if (kind === 'book') return this.bookItems.length;
      if (kind === 'manga') return this.mangaItems.length;
      if (kind === 'music') return this.musicItems.length;
      if (kind === 'audiobook') return this.audiobookItems.length;
      if (kind === 'podcast') return this.podcastItems.length;
      return this.videoItems.length + this.bookItems.length + this.mangaItems.length + this.musicItems.length + this.audiobookItems.length + this.podcastItems.length;
    },

    desktopOfflineArtwork(item = {}, kind = '') {
      const source = item?.series || item || {};
      const palettes = { video: ['#2777d8', '#101b2c'], book: ['#4db67c', '#0d2418'], manga: ['#f29a45', '#2a1609'], music: ['#e2557a', '#2a0d18'], audiobook: ['#9a6cf0', '#1d1236'] };
      const colors = palettes[kind] || ['#72b8ff', '#24203d'];
      const image = (kind === 'podcast' ? item.cover : '') || source.cover_object_url || item.cover_object_url || source.coverUrl || source.cover_url || source.posterUrl || source.poster_url || source.thumbnail || source.image || item.coverUrl || item.cover_url || item.cover_object_url || item.posterUrl || item.poster_url || '';
      if (image) return `--utility-cover:url("${String(image).replace(/"/g, '%22')}");--utility-cover-a:${colors[0]};--utility-cover-b:${colors[1]}`;
      const title = String(source.title || item.title || item.filename || item.name || (kind === 'manga' ? 'Manga' : kind === 'book' ? 'Book' : 'Offline media')).trim();
      const initials = title.split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').toUpperCase() || 'P';
      const safe = title.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]));
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 560"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient></defs><rect width="400" height="560" rx="30" fill="url(#g)"/><circle cx="335" cy="90" r="180" fill="white" opacity=".09"/><path d="M-20 450 420 220v210L-20 580Z" fill="white" opacity=".08"/><text x="32" y="70" fill="white" opacity=".7" font-family="system-ui" font-size="20" font-weight="800" letter-spacing="5">OFFLINE</text><text x="32" y="280" fill="white" font-family="system-ui" font-size="106" font-weight="900">${initials}</text><text x="32" y="490" fill="white" font-family="system-ui" font-size="25" font-weight="800">${safe.slice(0, 23)}</text></svg>`;
      return `--utility-cover:url("data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}");--utility-cover-a:${colors[0]};--utility-cover-b:${colors[1]}`;
    },

    // Saved items are read out of device storage before the player or
    // reader appears, which can take a few seconds. Show a spinner overlay
    // straight away so the tap is acknowledged.
    async _withOpening(title, fn) {
      this.openingCount += 1;
      if (title) this.openingTitle = String(title);
      try { return await fn(); }
      finally {
        this.openingCount = Math.max(0, this.openingCount - 1);
        if (!this.openingCount) this.openingTitle = '';
      }
    },

    async openDesktopManagerRow(row) {
      if (!row?.item) return;
      if (row.kind === 'manga') {
        const records = row.group?.records || [row.item];
        const latest = records.reduce((best, record) =>
          (this.mangaProgress[record.id]?.updated_at || 0) > (this.mangaProgress[best?.id]?.updated_at || 0) ? record : best,
        records[0]);
        return this.openManga(latest);
      }
      if (row.kind === 'video' || row.kind === 'youtube') return this.openVideo(row.item);
      return this.openManagerRow(row);
    },

    async openManagerRow(row) {
      if (!row?.item) return;
      if (row.kind === 'manga' && row.group) return this.openMobileMangaGroup(row.group);
      return this._withOpening(row.title, () => this._openManagerRow(row));
    },

    async _openManagerRow(row) {
      if (row.kind === 'book') {
        if (window.PiMediaPhone?.state.on) return window.PiMediaPhone.offlineBookReader(row.item);
        const reader = document.querySelector('.booksCinemaPage');
        if (!reader) return;
        Alpine.store('app').showTab('books');
        await Alpine.nextTick();
        await Alpine.$data(reader).openOfflineBook(row.item);
      } else if (row.kind === 'music') {
        await this.playOfflineMusic(row.item);
      } else if (row.kind === 'podcast') {
        await playPodcastEpisode(row.item.show, row.item.episode, this.podcastItems);
      } else if (row.kind === 'audiobook') {
        await this.playOfflineAudiobook(row.item);
      } else if (row.kind === 'manga') {
        if (row.group) return this.openMobileMangaGroup(row.group);
        await this.openManga(row.item);
      } else if (await this.playVideoInPlayer(row.item)) {
        // Played in the Watch player.
      } else {
        this.setTab('movies');
        this.setMediaView('watch');
        await this.openVideo(row.item);
      }
    },

    requestManagerDelete(row) {
      this.managerDeleteRow = row || null;
      this.managerDeleteOpen = !!row;
    },

    closeManagerDelete() {
      this.managerDeleteOpen = false;
      this.managerDeleteRow = null;
    },

    async confirmManagerDelete() {
      const row = this.managerDeleteRow;
      if (!row) return this.closeManagerDelete();
      this.managerDeleteOpen = false;
      if (row.kind === 'book') await this.removeBook(row.item);
      else if (row.kind === 'music') await this.removeOfflineAudio(() => window.PiMediaOffline.removeMusic(row.item), 'Removed offline song');
      else if (row.kind === 'podcast') await this.removeOfflineAudio(() => window.PiMediaOffline.removePodcast(row.item.show, row.item.episode), 'Removed offline episode');
      else if (row.kind === 'audiobook') await this.removeOfflineAudio(() => window.PiMediaOffline.removeAudiobook(row.item.id), 'Removed offline audiobook');
      else if (row.kind === 'manga' && row.group) await this.removeMangaGroup(row.group);
      else if (row.kind === 'manga') await this.removeManga(row.item);
      else await this.removeVideo(row.item);
      this.managerDeleteRow = null;
    },

    loadAll() {
      if (this._loadAllPromise) return this._loadAllPromise;
      this._loadAllPromise = Promise.all([this.loadSaved(), this.loadBooks(), this.loadManga()]).finally(() => {
        this._loadAllPromise = null;
      });
      if (!Alpine.store('app')?.offlineMode) {
        if (this.tab === 'books') Promise.allSettled([this.loadRecentBooks(), this.loadBookBrowse()]);
        if (this.tab === 'movies') this.loadBrowse();
      }
      return this._loadAllPromise;
    },

    async loadSaved() {
      const owner = API.cacheIdentity?.(true);
      try {
        await window.PiMediaOffline?.init?.();
        const rows = await window.PiMediaOffline?.listFiles?.().catch(() => []) || [];
        const previousVideos = this.videoItems;
        this.videoItems = await Promise.all(rows.filter(item => this.isVideo(item)).map(async item => {
          const cached = previousVideos.find(row => row.id === item.id && row.cover_object_url);
          let cover = cached?.cover_object_url;
          if (!cover) cover = await window.PiMediaOffline.videoCoverObjectUrl(item).catch(() => '');
          return { ...item, cover_object_url: cover };
        }));
        for (const item of previousVideos) {
          if (item.cover_object_url && !this.videoItems.some(row => row.cover_object_url === item.cover_object_url)) {
            URL.revokeObjectURL(item.cover_object_url);
          }
        }
        this.musicItems = await window.PiMediaOffline?.listMusic?.().catch(() => []) || [];
        const audiobooks = await window.PiMediaOffline?.listAudiobooks?.().catch(() => []) || [];
        const musicCovers = await Promise.all(this.musicItems.map(item => window.PiMediaOffline.musicCoverObjectUrl(item).catch(() => '')));
        this.musicItems = this.musicItems.map((item, index) => (musicCovers[index] ? { ...item, cover_object_url: musicCovers[index] } : item));
        const audioCovers = await Promise.all(audiobooks.map(item => window.PiMediaOffline.audiobookCoverObjectUrl?.(item).catch(() => '') || ''));
        this.audiobookItems = audiobooks.map((item, index) => (audioCovers[index] ? { ...item, cover_object_url: audioCovers[index] } : item));
        const previous = this._savedCoverObjectUrls || [];
        this._savedCoverObjectUrls = [...musicCovers, ...audioCovers].filter(Boolean);
        previous.forEach(url => { try { URL.revokeObjectURL(url); } catch {} });
        const podcasts = await window.PiMediaOffline?.listPodcasts?.().catch(() => []) || [];
        if (owner === API.cacheIdentity?.(true)) {
          if (this.podcastItems.length) releasePodcastCovers(this.podcastItems);
          this.podcastItems = podcasts;
        } else if (podcasts.length) releasePodcastCovers(podcasts);
        Alpine.store('app')?._refreshOfflineCounts?.();
      } catch {
        this.videoItems = [];
      }
    },

    // Songs and audiobooks play in the shared mini player from blob URLs, so
    // they work with no connection.
    _swapPlayerObjectUrls(urls) {
      for (const url of this._playerObjectUrls) { try { URL.revokeObjectURL(url); } catch {} }
      this._playerObjectUrls = urls.filter(Boolean);
    },

    async enqueueOfflineMusic(item) {
      const player = Alpine.store('previewPlayer');
      if (!player || !item?.id) return false;
      player._xfUnlock();
      const account = API.cacheIdentity();
      const result = await window.PiMediaOffline.musicObjectUrl(item, { cover: false });
      const urls = [result.url, result.coverObjectUrl].filter(Boolean);
      const song = result.item;
      const key = `offline-music:${song.id}`;
      if (account !== API.cacheIdentity() || !player.enqueue({ ...song, key, id: key,
        url: result.url, streamUrl: result.url, artworkUrl: result.coverObjectUrl || '',
        provider: 'offline', sourceLabel: 'On this device' }, 'end')) {
        urls.forEach(url => URL.revokeObjectURL(url));
        return false;
      }
      this._playerObjectUrls.push(...urls);
      return true;
    },

    async playOfflineMusic(item, orderedSongs = null) {
      const player = Alpine.store('previewPlayer');
      // Unlock Web Audio synchronously, before IndexedDB gives up the tap.
      if (!player || !item?.id) return;
      player._xfUnlock();
      if (player.openKey === `offline-music:${item.id}` && player.active) { player.toggle(); return; }
      const run = ++this._offlineMusicRun;
      return this._withOpening(item?.title, async () => {
        try {
          const storage = window.PiMediaOffline;
          const result = await storage.musicObjectUrl(item, { cover: false });
          const toTrack = result => {
            const song = result.item;
            return {
              key: `offline-music:${song.id}`, id: `offline-music:${song.id}`, url: result.url, streamUrl: result.url,
              title: song.title, sub: [song.artist, song.album].filter(Boolean).join(' · '), artist: song.artist, album: song.album,
              artworkUrl: result.coverObjectUrl || '', provider: 'offline', sourceLabel: 'On this device', duration: song.duration || 0,
            };
          };
          if (run !== this._offlineMusicRun) {
            [result.url, result.coverObjectUrl].filter(Boolean).forEach(url => URL.revokeObjectURL(url));
            return;
          }
          const current = toTrack(result);
          current.offlineQueueLoading = true;
          player.play(current, [current]);
          this._swapPlayerObjectUrls([result.url, result.coverObjectUrl]);
          this.fillOfflineMusicQueue(player, storage, result.item.id, run, orderedSongs, current.key).catch(() => {}).finally(() => {
            if (player.queue?.[0]?.key !== current.key || run !== this._offlineMusicRun) return;
            for (const row of player.queue) row.offlineQueueLoading = false;
            if (player.item) player.item.offlineQueueLoading = false;
            player._maybeAutoplay?.();
            const audio = player._audioEl;
            if (audio?.ended && !player.playing) player.onEnded?.({ target: audio });
          });
        } catch (e) {
          Alpine.store('app').toast(e.message || 'Could not play the offline song', 'bad', 7000);
        }
      });
    },

    async fillOfflineMusicQueue(player, storage, selectedId, run, orderedSongs, queueKey) {
      const songs = orderedSongs || await storage.listMusic();
      const selected = songs.findIndex(song => song.id === selectedId);
      const following = songs.slice(selected + 1).concat(orderedSongs ? [] : songs.slice(0, Math.max(selected, 0)));
      const active = () => run === this._offlineMusicRun && player.queue[0]?.key === queueKey
        && player.item?.provider === 'offline' && player.item?.mediaKind !== 'audiobook';
      for (const song of following) {
        if (!active()) break;
        if (player.queue.some(track => track.key === `offline-music:${song.id}`)) continue;
        const media = await storage.musicObjectUrl(song, { cover: false }).catch(() => null);
        if (!media) continue;
        const urls = [media.url, media.coverObjectUrl].filter(Boolean);
        if (!active() || player.queue.some(track => track.key === `offline-music:${song.id}`)) {
          urls.forEach(url => URL.revokeObjectURL(url));
          continue;
        }
        this._playerObjectUrls.push(...urls);
        const key = `offline-music:${song.id}`;
        player.queue = [...player.queue, { ...song, key, id: key, url: media.url, streamUrl: media.url,
          artworkUrl: media.coverObjectUrl || '', provider: 'offline', sourceLabel: 'On this device', offlineQueueLoading: true }];
        player.prebufferNext();
      }
    },

    async playOfflineAudiobook(item) {
      ++this._offlineMusicRun;
      return this._withOpening(item?.title, () => this._playOfflineAudiobookNow(item));
    },

    async _playOfflineAudiobookNow(item) {
      try {
        const result = await window.PiMediaOffline.audiobookTrackUrls(item);
        this._swapPlayerObjectUrls([...result.urls, result.coverObjectUrl]);
        const tracks = item.tracks || [];
        const queue = tracks.map((track, index) => ({
          key: `audiobook:${track.rel}`, id: `audiobook:${track.rel}`, url: result.urls[index], streamUrl: result.urls[index],
          mediaKind: 'audiobook', sourceLabel: 'Audiobook', provider: 'offline',
          title: tracks.length === 1 ? item.title : (track.title || `Part ${index + 1}`),
          sub: [item.title, tracks.length > 1 ? `Part ${index + 1} of ${tracks.length}` : item.author].filter(Boolean).join(' · '),
          artist: item.author, album: item.title, bookTitle: item.title, artworkUrl: result.coverObjectUrl || '', trackIndex: index,
        }));
        if (!queue.length) throw new Error('This audiobook has no saved parts');
        let index = 0;
        try {
          const progress = JSON.parse(localStorage.getItem('hl_audiobook_progress_v1') || '{}');
          const latest = queue.map((entry, i) => ({ i, row: progress?.[entry.key] }))
            .filter(entry => Number(entry.row?.time || 0) > 0)
            .sort((a, b) => Number(b.row.updatedAt || 0) - Number(a.row.updatedAt || 0))[0];
          index = latest?.i || 0;
        } catch {}
        Alpine.store('previewPlayer')?.play(queue[index], queue);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not play the offline audiobook', 'bad', 7000);
      }
    },

    async removeOfflineAudio(remove, message) {
      try {
        await remove();
        await this.loadSaved();
        Alpine.store('app').toast(message, 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove it from this device', 'bad');
      }
    },

    async loadBooks() {
      try {
        await window.PiMediaOffline?.init?.();
        const rows = await window.PiMediaOffline.listBooks();
        this.bookItems = rows;
        const previous = this._bookCoverObjectUrls || [];
        const fresh = [];
        this.bookItems = await Promise.all(rows.map(async record => {
          const objectUrl = await window.PiMediaOffline.bookCoverObjectUrl?.(record).catch(() => '');
          if (objectUrl) fresh.push(objectUrl);
          return objectUrl ? { ...record, cover_object_url: objectUrl } : record;
        }));
        this._bookCoverObjectUrls = fresh;
        previous.forEach(url => { try { URL.revokeObjectURL(url); } catch {} });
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

    async loadBookBrowse(path = this.bookBrowsePath) {
      if (Alpine.store('app')?.offlineMode) {
        this.bookBrowseItems = [];
        this.bookBrowseStatus = 'Connect to Atrium to add more books.';
        return;
      }
      this.bookBrowseLoading = true;
      this.bookBrowsePath = path || '';
      try {
        const data = await API.filesList(this.bookBrowsePath, 'books');
        const rows = data.items || [];
        this.bookBrowseItems = rows.filter(item => item.is_dir || this.isBookFile(item));
        this.bookBrowseStatus = this.bookBrowseItems.length
          ? `${this.bookBrowseItems.length} folder/book item${this.bookBrowseItems.length === 1 ? '' : 's'}`
          : 'No folders or book files found here.';
      } catch (e) {
        this.bookBrowseItems = [];
        this.bookBrowseStatus = e.message || 'Could not load books.';
      } finally {
        this.bookBrowseLoading = false;
      }
    },

    isBookFile(item) {
      if (!item || item.is_dir) return false;
      return ['epub', 'pdf', 'txt', 'html', 'htm', 'mobi', 'azw3'].includes(this.ext(item));
    },

    bookBrowseCrumbs() {
      const parts = String(this.bookBrowsePath || '').split('/').filter(Boolean);
      return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join('/') }));
    },

    bookBrowseParent() {
      const parts = String(this.bookBrowsePath || '').split('/').filter(Boolean);
      parts.pop();
      return parts.join('/');
    },

    filteredBookBrowseItems() {
      const q = this.bookBrowseFilter.trim().toLowerCase();
      const rows = this.bookBrowseItems || [];
      if (!q) return rows;
      return rows.filter(item => [item.name, this.bookRel(item)].filter(Boolean).join(' ').toLowerCase().includes(q));
    },

    bookRel(item) {
      const raw = item?.rel || item?.path || item?.filename || '';
      const rel = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel || rel.includes('://')) return '';
      const booksMarker = rel.toLowerCase().lastIndexOf('/books/');
      if (booksMarker >= 0) return rel.slice(booksMarker + 7);
      if (rel.toLowerCase().startsWith('books/')) return rel.slice(6);
      const file = String(item?.filename || '').trim();
      if (rel.startsWith('Users/') || rel.startsWith('Volumes/') || rel.startsWith('mnt/') || rel.startsWith('media/')) {
        return file || rel.split('/').pop() || '';
      }
      return rel;
    },

    normaliseBook(item) {
      const rel = this.bookRel(item);
      const filename = item?.filename || rel.split('/').pop() || item?.name || item?.title || 'Book';
      return {
        ...item,
        rel,
        filename,
        name: item?.name || item?.title || filename.replace(/\.[^.]+$/, ''),
        ext: item?.ext || this.ext({ ...item, rel, filename }),
      };
    },

    async searchOceanBooks() {
      const q = this.bookSearchQuery.trim();
      if (!q) return;
      this.bookSearching = true;
      this.bookSearchOpen = true;
      this.bookSearchBlocked = false;
      this.bookSearchStatus = 'Searching OceanofPDF...';
      try {
        const data = await API.booksSearch(q, 'oceanofpdf', 16);
        this.bookSearchResults = (data.results || []).map(item => ({ ...item, _src: item._src || 'oceanofpdf' }));
        if (this.bookSearchResults.length) {
          this.bookSearchStatus = `${this.bookSearchResults.length} result${this.bookSearchResults.length === 1 ? '' : 's'}`;
        } else {
          const fallback = await API.torrentSearch(q, 'piratebay', 'ebooks', 1).catch(() => ({ results: [] }));
          const rows = (fallback.results || []).map(item => ({ ...item, _src: 'piratebay' }));
          if (rows.length) {
            this.bookSearchResults = rows;
            this.bookSearchStatus = `OceanofPDF is unavailable or empty. Showing ${rows.length} ebook torrent result${rows.length === 1 ? '' : 's'}.`;
          } else if (data.session && !data.session.configured) {
            this.bookSearchBlocked = true;
            this.bookSearchStatus = 'OceanofPDF is blocking server search and the ebook fallback found nothing. Add a browser session cookie in Books, then search again.';
          } else {
            this.bookSearchStatus = data.message || 'No OceanofPDF results found.';
          }
        }
      } catch (e) {
        this.bookSearchResults = [];
        this.bookSearchStatus = e.message || 'OceanofPDF search failed.';
      } finally {
        this.bookSearching = false;
      }
    },

    openOceanSessionSetup() {
      Alpine.store('app')?.showTab?.('books');
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('pimedia:media-section', { detail: { tab: 'books', section: 'search' } }));
        Alpine.store('app')?.focusHelperTarget?.('#bookSearchCard');
      }, 50);
    },

    bookSearchMeta(item) {
      return [
        item?.author,
        (item?.extension || item?.ext || '').toUpperCase(),
        item?.year,
      ].filter(Boolean).join(' · ') || 'OceanofPDF';
    },

    async saveOceanBook(item) {
      if (item?._src === 'piratebay') {
        await this.queueBookTorrent(item);
        return;
      }
      if (!item?.download_url || item._saving) return;
      const key = `ocean:${item.download_url || item.id || item.title}`;
      if (this.saving[key]) return;
      this.saving = { ...this.saving, [key]: true };
      const title = item.title || 'Book';
      const jobId = `book-ocean:${item.download_url || item.id || title}`;
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title, subtitle: 'Downloading to Books library', status: 'active' });
      try {
        const res = await API.booksDownload({
          source: 'oceanofpdf',
          title,
          extension: item.extension || item.ext || 'pdf',
          download_url: item.download_url,
        });
        const libraryItem = this.normaliseBook({
          title,
          name: title,
          filename: res.filename || item.filename,
          rel: res.filename || item.rel,
          ext: item.extension || item.ext || this.ext({ filename: res.filename }),
          size: res.size || item.size || 0,
        });
        Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title, subtitle: 'Saving book offline', status: 'active', done: 0, total: 1, progress: 0 });
        await this.saveBook(libraryItem, { jobId, title, rethrow: true });
        this.bookSearchOpen = false;
        await Promise.all([this.loadRecentBooks(), this.loadBookBrowse()]);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save OceanofPDF book', { title });
        Alpine.store('app').toast(e.message || 'Could not save OceanofPDF book', 'bad', 7000);
      } finally {
        const next = { ...this.saving };
        delete next[key];
        this.saving = next;
      }
    },

    async queueBookTorrent(item) {
      if (!item?.magnet) {
        Alpine.store('app')?.toast?.('No torrent magnet is available for this result', 'warn');
        return;
      }
      const key = `book-torrent:${item.info_hash || item.magnet || item.title}`;
      if (this.saving[key]) return;
      this.saving = { ...this.saving, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks');
        Alpine.store('app')?.toast?.(`Queued book download: ${item.title}`, 'ok', 5000);
        Alpine.store('queue')?.poll?.();
      } catch (e) {
        Alpine.store('app')?.toast?.(e.message || 'Could not queue ebook torrent', 'bad', 7000);
      } finally {
        const next = { ...this.saving };
        delete next[key];
        this.saving = next;
      }
    },

    async loadManga() {
      try {
        await window.PiMediaOffline?.init?.();
        const records = await window.PiMediaOffline.listMangaChapters();
        this._mangaCoverObjectUrls.forEach(url => URL.revokeObjectURL(url));
        this._mangaCoverObjectUrls = [];
        this.mangaItems = await Promise.all(records.map(async record => {
          const objectUrl = await window.PiMediaOffline.mangaCoverObjectUrl?.(record).catch(() => '');
          if (objectUrl) this._mangaCoverObjectUrls.push(objectUrl);
          return objectUrl
            ? { ...record, series: { ...record.series, cover_object_url: objectUrl } }
            : record;
        }));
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
      const mime = type || ({ mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' }[ext] || '');
      if (!mime) return false;
      const video = document.createElement('video');
      return !!video.canPlayType?.(mime);
    },

    definitelyBrowserPlayable(item) {
      const filename = String(item?.filename || item?.name || '').toLowerCase();
      const ext = this.ext(item);
      return !!item?.browser_playable || filename.endsWith('.browser.mp4') || ext === 'webm';
    },

    canConvertVideo(item, force = false) {
      if (Alpine.store('app')?.offlineMode || navigator.onLine === false) return false;
      if (!item?.rel || !item?.root || !window.PiMediaOffline?.saveFile) return false;
      if (item?.browser_transcoded) return false;
      if (!force && this.definitelyBrowserPlayable(item)) return false;
      return true;
    },

    mediaMeta(item) {
      return [
        String(this.videoRoot(item) || '').toUpperCase(),
        this.ext(item).toUpperCase(),
        item?.size ? this.fmtSize(item.size) : '',
        item?.saved_at ? `Saved ${this.fmtWhen(item.saved_at)}` : '',
      ].filter(Boolean).join(' · ') || 'Saved offline';
    },

    videoRoot(item) {
      const raw = String(item?.root || item?.rootName || '').toLowerCase();
      if (item?.youtube_id) return 'youtube';
      if (raw === 'tv' || raw === 'movies') return raw;
      const id = String(item?.id || '');
      const rel = String(item?.rel || item?.path || '');
      if (id.startsWith('file:tv:') || rel.toLowerCase().startsWith('tv/')) return 'tv';
      if (id.startsWith('file:movies:') || id.startsWith('file:movie:') || rel.toLowerCase().startsWith('movies/')) return 'movies';
      return this.mediaSavedRoot === 'tv' ? 'tv' : 'movies';
    },

    videoRel(item) {
      let rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel && item?.id) {
        const id = String(item.id);
        const parts = id.split(':');
        if (parts.length >= 3 && parts[0] === 'file') rel = parts.slice(2).join(':');
      }
      if (rel.toLowerCase().startsWith('movies/')) return rel.slice(7);
      if (rel.toLowerCase().startsWith('tv/')) return rel.slice(3);
      return rel;
    },

    normaliseVideo(item) {
      return { ...item, root: item?.youtube_id ? item.root : this.videoRoot(item), rel: this.videoRel(item) };
    },

    videoConvertKey(item) {
      const video = this.normaliseVideo(item);
      return `video-convert:${video.root || ''}:${video.rel || video.id || video.filename || ''}`;
    },

    isConvertingVideo(item) {
      return !!this.videoConverting[this.videoConvertKey(item)];
    },

    filteredVideoItems() {
      const root = this.mediaSavedRoot;
      return (this.videoItems || []).filter(item => this.videoRoot(item) === root);
    },

    async loadBrowse(path = this.browsePath) {
      if (Alpine.store('app')?.offlineMode) {
        this.browseItems = [];
        this.browseStatus = 'Connect to Atrium to add more movies or episodes.';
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

    browseSavedRecord(item) {
      const key = this.browseKey(item);
      return key ? this.videoItems.find(row => row.id === key) : null;
    },

    isBrowseSaved(item) {
      const row = this.browseSavedRecord(item);
      return !!row && this.definitelyBrowserPlayable(row);
    },

    browseSaveLabel(item) {
      const key = this.browseKey(item);
      if (this.saving[key]) return 'Saving...';
      const row = this.browseSavedRecord(item);
      if (row && !this.definitelyBrowserPlayable(row)) return 'Save Playable Copy';
      return this.isBrowseSaved(item) ? 'Saved' : 'Save Offline';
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
      const jobId = `video-browser:${this.browseRoot}:${item.rel || label}`;
      let stopPolling = null;
      let deviceSaveStarted = false;
      this.saving = { ...this.saving, [key]: true };
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'video', title: label, subtitle: 'Making playable offline copy', status: 'active', total: item.size || 1, root: this.browseRoot, rel: item.rel, cancelable: true });
      try {
        stopPolling = this.pollVideoTranscodeProgress({ ...item, root: this.browseRoot }, jobId, label, { updatePlayer: false });
        const data = await API.filesBrowserVideoLink(item.rel, this.browseRoot, { prefer_compatible_mp4: true });
        const url = new URL(data.direct_url || data.url, location.origin).href;
        const outputName = data.filename || `${String(label).replace(/\.[^.]+$/, '')}.browser.mp4`;
        const outputType = data.content_type || 'video/mp4';
        await window.PiMediaOffline.saveFile({
          ...item,
          root: this.browseRoot,
          title: item.title || label,
          filename: outputName,
          name: outputName,
          ext: this.ext({ filename: outputName }) || 'mp4',
          type: outputType,
          browser_playable: true,
          browser_transcoded: !data.already_playable,
          original_ext: this.ext(item),
          original_filename: item.filename || item.name || label,
        }, url, progress => {
          const total = Number(progress.total || 1);
          const done = Number(progress.saved || progress.bytes || 0);
          if (!deviceSaveStarted && done > 0) {
            deviceSaveStarted = true;
            stopPolling?.();
          }
          Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'video', title: label, subtitle: total > 1 ? `${this.fmtSize(done)} / ${this.fmtSize(total)}` : 'Saving playable offline copy', status: 'active', done, total, progress: Math.round((done / Math.max(1, total)) * 100), root: this.browseRoot, rel: item.rel, cancelable: false });
        }, {
          contentType: outputType,
          largeVideo: true,
          minBytes: 512 * 1024,
          blockedContentTypes: ['text/html', 'application/json', 'text/plain'],
          invalidMessage: 'Atrium could not create a browser-compatible video copy.',
        });
        await this.loadSaved();
        Alpine.store('offlineDownloads')?.complete(jobId, { title: label, subtitle: 'Playable offline copy saved' });
        Alpine.store('app').toast(`Playable offline copy saved: ${label}`, 'ok', 6000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save offline', { title: label });
        Alpine.store('app').toast(e.message || 'Could not save offline', 'bad', 7000);
      } finally {
        const next = { ...this.saving };
        delete next[key];
        this.saving = next;
        stopPolling?.();
      }
    },

    // Every saved video plays in the same full-screen player as Watch. A copy
    // that is not ready yet shows its state inside that player too.
    _playerItem(video) {
      return {
        id: video.youtube_id || video.jellyfin_id || video.id,
        type: video.youtube_id ? 'youtube' : undefined,
        title: video.title || video.filename || 'Offline video',
        poster: video.poster_url || '',
        series_title: video.series_title || '',
      };
    },

    _videoNotice(video, notice) {
      const player = Alpine.store('player');
      if (!player) return;
      const key = this.videoConvertKey(video);
      if (player.open && player.notice && player._noticeKey === key) player.updateNotice(notice);
    },

    async _openVideoNotice(video, notice) {
      const player = Alpine.store('player');
      if (!player?.showNotice) return;
      await player.showNotice(this._playerItem(video), notice);
      player._noticeKey = this.videoConvertKey(video);
    },

    _unplayableNotice(video, message) {
      const actions = [];
      if (this.canConvertVideo(video, true)) {
        actions.push({ label: 'Make a playable copy', primary: true, run: () => this.convertVideoForBrowser(video, { openAfter: true }) });
      }
      if (window.PiMediaOffline?.shareFile) {
        actions.push({ label: 'Open in another app', primary: !actions.length, run: () => this.openVideoOutside(video) });
      }
      const offline = Alpine.store('app')?.offlineMode || navigator.onLine === false;
      if (!message && video?.youtube_id) {
        message = 'This saved YouTube copy could not play. Open the video menu while online and choose Replace offline copy if available.';
      }
      if (!message && video?.browser_transcoded) {
        message = 'This saved copy would not play. It may not have finished saving. Remove it and save it again while Atrium is reachable.';
      }
      return {
        message: message || (offline
          ? 'This copy is in a format this device cannot play in Atrium. Open it in VLC or Files, or make a playable copy next time Atrium is reachable.'
          : 'This copy is in a format this device cannot play in Atrium. Atrium can make a playable copy, or you can open it in another app.'),
        progress: null,
        progressLabel: '',
        actions,
      };
    },

    async playVideoInPlayer(item) {
      const video = this.normaliseVideo(item);
      const player = Alpine.store('player');
      if (!player?.playLocal || !window.PiMediaOffline?.fileObjectUrl) return false;
      if (!(this.definitelyBrowserPlayable(video) || this.playable(video))) return false;
      try {
        const result = await window.PiMediaOffline.fileObjectUrl(video);
        await player.playLocal(result.url, {
          key: video.id,
          subtitles: video.youtube_subtitles,
          item: this._playerItem(video),
          retry: () => this.playVideoInPlayer(video),
          onFailed: code => (code === 4 || code === 3 ? this._unplayableNotice(video) : null),
        });
      } catch (e) {
        await this._openVideoNotice(video, { message: e.message || 'This saved copy could not be opened. Save it again while Atrium is reachable.', progress: null, actions: [] });
      }
      return true;
    },

    async openVideo(item) {
      return this._withOpening(item?.title || item?.filename, () => this._openVideoNow(item));
    },

    async _openVideoNow(item) {
      if (!item) return;
      const video = this.normaliseVideo(item);
      if (await this.playVideoInPlayer(video)) return;
      if (this.canConvertVideo(video)) {
        await this.convertVideoForBrowser(video, { openAfter: true });
        return;
      }
      await this._openVideoNotice(video, this._unplayableNotice(video));
    },

    async convertVideoForBrowser(item, opts = {}) {
      const video = this.normaliseVideo(item);
      if (!video?.rel || !video?.root || !window.PiMediaOffline?.saveFile) {
        Alpine.store('app')?.toast?.('This saved video is missing its library path, so Atrium cannot make a playable copy. Save it again from Add video.', 'bad', 9000);
        return;
      }
      const key = this.videoConvertKey(video);
      if (this.videoConverting[key]) {
        if (opts.openAfter) await this._openVideoNotice(video, { message: 'Atrium is already making a playable copy of this.', progress: 2, progressLabel: 'Working...', actions: [] });
        return;
      }
      const title = video.title || video.filename || 'Offline video';
      const jobId = `video-browser:${video.root}:${video.rel}`;
      this.videoConverting = { ...this.videoConverting, [key]: true };
      if (opts.openAfter) {
        await this._openVideoNotice(video, {
          message: 'Atrium is converting this file so it plays here. It keeps going if you close this.',
          progress: 1,
          progressLabel: 'Starting...',
          actions: [],
        });
      }
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'video', title, subtitle: 'Starting server transcode...', status: 'active', done: 2, total: 100, progress: 2, root: video.root, rel: video.rel, cancelable: true });
      const stopPolling = this.pollVideoTranscodeProgress(video, jobId, title, { updatePlayer: !!opts.openAfter });
      try {
        const data = await API.filesBrowserVideoLink(video.rel, video.root, { force_transcode: true });
        const url = new URL(data.direct_url || data.url, location.origin).href;
        const outputName = data.filename || `${String(video.filename || title).replace(/\.[^.]+$/, '')}.browser.mp4`;
        let deviceSaveStarted = false;
        const converted = await window.PiMediaOffline.saveFile({
          ...video,
          title,
          filename: outputName,
          name: outputName,
          ext: 'mp4',
          type: 'video/mp4',
          browser_playable: true,
          browser_transcoded: true,
          original_ext: this.ext(video),
          original_filename: video.filename || video.name || '',
        }, url, progress => {
          const total = Number(progress.total || 1);
          const done = Number(progress.saved || progress.bytes || 0);
          const percent = Math.round((done / Math.max(1, total)) * 100);
          if (!deviceSaveStarted && done > 0) {
            deviceSaveStarted = true;
            stopPolling?.();
          }
          this._videoNotice(video, {
            progress: 50 + Math.round(percent / 2),
            progressLabel: total > 1 ? `Saving to this device: ${this.fmtSize(done)} of ${this.fmtSize(total)}` : 'Saving to this device...',
            message: 'Converted. Saving the playable copy to this device.',
          });
          Alpine.store('offlineDownloads')?.upsert({
            id: jobId,
            kind: 'video',
            title,
            subtitle: total > 1 ? `${this.fmtSize(done)} / ${this.fmtSize(total)}` : 'Saving browser-compatible copy',
            status: 'active',
            done,
            total,
            progress: percent,
            root: video.root,
            rel: video.rel,
            cancelable: false,
          });
        }, {
          contentType: 'video/mp4',
          largeVideo: true,
          minBytes: 512 * 1024,
          blockedContentTypes: ['text/html', 'application/json', 'text/plain'],
          invalidMessage: 'Atrium could not create a browser-compatible video copy.',
        });
        await this.loadSaved();
        Alpine.store('offlineDownloads')?.complete(jobId, { title, subtitle: 'Playable copy saved offline' });
        const player = Alpine.store('player');
        const stillWaiting = opts.openAfter && player?.open && player.notice && player._noticeKey === key;
        if (stillWaiting) await this.playVideoInPlayer({ ...converted, ext: 'mp4', type: 'video/mp4', browser_playable: true, browser_transcoded: true });
        else Alpine.store('app')?.toast?.(`Playable copy ready: ${title}`, 'ok', 6000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not convert video', { title });
        const player = Alpine.store('player');
        if (opts.openAfter && player?.open && player._noticeKey === key) {
          player.updateNotice({ message: e.message || 'Atrium could not make a playable copy.', progress: null, progressLabel: '', actions: this._unplayableNotice(video).actions.filter(a => a.label !== 'Make a playable copy') });
        } else {
          Alpine.store('app')?.toast?.(e.message || 'Could not convert video', 'bad', 8000);
        }
      } finally {
        stopPolling?.();
        const next = { ...this.videoConverting };
        delete next[key];
        this.videoConverting = next;
      }
    },

    pollVideoTranscodeProgress(video, jobId, title, opts = {}) {
      let stopped = false;
      const updatePlayer = opts.updatePlayer !== false;
      const tick = async () => {
        if (stopped || !video?.rel || !video?.root || !API.filesBrowserVideoStatus) return;
        try {
          const status = await API.filesBrowserVideoStatus(video.rel, video.root);
          const progress = Math.max(2, Math.min(99, Number(status.progress || 2)));
          const label = status.complete
            ? 'Server transcode complete. Starting device save...'
            : (status.active
              ? `Server transcode: ${this.fmtSize(status.bytes || 0)} written`
              : 'Waiting for server transcode to start...');
          if (updatePlayer) {
            this._videoNotice(video, {
              progress: Math.round(progress / 2),
              progressLabel: label,
              message: status.complete
                ? 'Converted. Saving the playable copy to this device.'
                : 'Atrium is converting this file so it plays here. It keeps going if you close this.',
            });
          }
          Alpine.store('offlineDownloads')?.upsert({
            id: jobId,
            kind: 'video',
            title,
            subtitle: label,
            status: 'active',
            done: progress,
            total: 100,
            progress,
            root: video.root,
            rel: video.rel,
            cancelable: !status.complete,
          });
        } catch {}
      };
      tick();
      const timer = setInterval(tick, 2500);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    },

    async openVideoOutside(item) {
      if (!item || !window.PiMediaOffline?.shareFile) return;
      try {
        await window.PiMediaOffline.shareFile(item);
      } catch (e) {
        if (e?.name !== 'AbortError') Alpine.store('app').toast(e.message || 'Could not export offline video', 'bad', 7000);
      }
    },

    async removeVideo(item) {
      try {
        await window.PiMediaOffline.removeFile(item.id);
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
      const rel = this.bookRel(item);
      if (!rel) return false;
      const key = window.PiMediaOffline?.bookKey?.(rel);
      return this.bookItems.some(book => book.rel === rel || book.id === key);
    },

    async saveBook(item, opts = {}) {
      const book = this.normaliseBook(item);
      if (!book.rel || this.saving[book.rel]) return;
      const jobId = opts.jobId || `book:${book.rel}`;
      const title = opts.title || book.name || book.filename || 'Book';
      this.saving = { ...this.saving, [book.rel]: true };
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title, subtitle: 'Saving book offline', status: 'active' });
      try {
        await window.PiMediaOffline.saveBook(book, progress => {
          Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'book', title, subtitle: 'Saving book offline', status: 'active', done: progress.saved || 0, total: progress.total || 1, progress: Math.round(((progress.saved || 0) / Math.max(1, progress.total || 1)) * 100) });
        });
        await this.loadBooks();
        Alpine.store('offlineDownloads')?.complete(jobId, { title, subtitle: 'Saved offline' });
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save book offline', { title });
        if (opts.rethrow) throw e;
      } finally {
        const next = { ...this.saving };
        delete next[book.rel];
        this.saving = next;
      }
    },

    async openBook(item) {
      return this._withOpening(item?.title || item?.filename, () => this._openBookNow(item));
    },

    async _openBookNow(item) {
      if (!this.bookReader) this.bookReader = booksView();
      this.setBookView('reader');
      this.bookReader.$refs = this.$refs;
      await this.bookReader.openOfflineBook(item);
    },

    closeBook() {
      this.bookReader?.closeBookReader?.();
    },

    fullscreenBookReader() {
      const wraps = Array.from(document.querySelectorAll('.offlineBookReaderCard .offlineBookFrameWrap'));
      const target = wraps.find(el => el.offsetParent !== null || el.getClientRects().length)
        || document.querySelector('.offlineBookReaderCard');
      if (target?.requestFullscreen) {
        this.bookReaderFullscreen = true;
        target.requestFullscreen().catch(() => { this.bookReaderFullscreen = true; });
        return;
      }
      this.bookReaderFullscreen = true;
    },

    exitBookReaderFullscreen() {
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      this.bookReaderFullscreen = false;
    },

    setBookTheme(theme) {
      this.bookReader?.setBookReaderTheme?.(theme);
    },

    handleBookReaderTap(event) {
      if (!this.bookReader || this.bookReader.bookReaderBusy) return;
      const rect = event.currentTarget?.getBoundingClientRect?.();
      if (!rect?.width) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      this.turnBookPage(ratio < 0.5 ? -1 : 1);
    },

    turnBookPage(direction) {
      if (!this.bookReader || this.bookReader.bookReaderBusy) return;
      this.animateBookPageTurn(direction);
      if (direction < 0) this.bookReader.bookReaderPrev?.();
      else this.bookReader.bookReaderNext?.();
    },

    animateBookPageTurn(direction) {
      this.bookPageTurnClass = direction > 0 ? 'turn-next' : 'turn-prev';
      clearTimeout(this._bookPageTurnTimer);
      this._bookPageTurnTimer = setTimeout(() => { this.bookPageTurnClass = ''; }, 260);
    },

    startBookReaderSwipe(event) {
      const touch = event.touches?.[0];
      if (!touch) return;
      this._bookSwipe = { x: touch.clientX, y: touch.clientY };
    },

    moveBookReaderSwipe(event) {
      if (!this._bookSwipe) return;
      const touch = event.touches?.[0];
      if (!touch) return;
      this._bookSwipe.dx = touch.clientX - this._bookSwipe.x;
      this._bookSwipe.dy = touch.clientY - this._bookSwipe.y;
    },

    finishBookReaderSwipe(event) {
      const swipe = this._bookSwipe;
      this._bookSwipe = null;
      if (!swipe) return;
      const changed = event.changedTouches?.[0];
      const dx = Number(swipe.dx ?? (changed ? changed.clientX - swipe.x : 0));
      const dy = Number(swipe.dy ?? (changed ? changed.clientY - swipe.y : 0));
      if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      this.turnBookPage(dx < 0 ? 1 : -1);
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
        records: group.records.sort((a, b) => this.compareMangaChapters(a.chapter?.chapter, b.chapter?.chapter)),
      })).sort((a, b) => String(a.series?.title || '').localeCompare(String(b.series?.title || '')));
    },

    compareMangaChapters(a, b) {
      const left = String(a ?? '').trim();
      const right = String(b ?? '').trim();
      const leftNum = Number.parseFloat(left);
      const rightNum = Number.parseFloat(right);
      const leftHasNum = Number.isFinite(leftNum);
      const rightHasNum = Number.isFinite(rightNum);
      if (leftHasNum && rightHasNum && leftNum !== rightNum) return leftNum - rightNum;
      return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
    },

    mangaMeta(group) {
      const chapters = group.records.map(row => row.chapter?.chapter).filter(Boolean);
      const range = chapters.length ? `Ch. ${chapters[0]}${chapters.length > 1 ? `-${chapters[chapters.length - 1]}` : ''}` : '';
      return [`${group.records.length} chapter${group.records.length === 1 ? '' : 's'}`, range, this.mangaGroupProgress(group)].filter(Boolean).join(' · ');
    },

    mangaGroupProgress(group) {
      const recent = (group.records || [])
        .map(record => ({ record, progress: this.mangaProgress[record.id] }))
        .filter(row => row.progress?.updated_at)
        .sort((a, b) => Number(b.progress.updated_at || 0) - Number(a.progress.updated_at || 0))[0];
      if (!recent) return '';
      return `Last read ch. ${recent.record.chapter?.chapter || '?'} page ${Number(recent.progress.pageIndex || 0) + 1}`;
    },

    mangaRecordProgress(record) {
      const progress = this.mangaProgress[record?.id] || {};
      if (!progress.updated_at) return record?.page_count ? `${record.page_count} pages` : 'Saved offline';
      return `Page ${Number(progress.pageIndex || 0) + 1} of ${record.page_count || record.pages?.length || '?'}`;
    },

    loadMangaProgress() {
      try { this.mangaProgress = JSON.parse(localStorage.getItem('hl_offline_manga_progress') || '{}') || {}; }
      catch { this.mangaProgress = {}; }
    },

    setMangaProgress(record, pageIndex) {
      if (!record?.id) return;
      this.mangaProgress = {
        ...this.mangaProgress,
        [record.id]: { pageIndex: Math.max(0, Number(pageIndex || 0)), updated_at: Math.floor(Date.now() / 1000) },
      };
      try { localStorage.setItem('hl_offline_manga_progress', JSON.stringify(this.mangaProgress)); } catch {}
    },

    isMangaGroupOpen(group) {
      return !!this.mangaOpenGroups[group?.key];
    },

    toggleMangaGroup(group) {
      if (!group?.key) return;
      this.mangaOpenGroups = { ...this.mangaOpenGroups, [group.key]: !this.mangaOpenGroups[group.key] };
    },

    mangaDescription(item) {
      return item?.description || item?.summary || item?.overview || item?.synopsis || item?.raw?.description || '';
    },

    cover(series) {
      return series?.cover_object_url || series?.cover_url || series?.coverUrl || '';
    },

    sourceLabel(source = '') {
      return {
        mangadex: 'MangaDex',
        mangakatana: 'MangaKatana',
        comick: 'Comick',
        mgeko: 'Mgeko',
        hivetoons: 'HiveToons',
        asurascans: 'AsuraScans',
      }[String(source || '').toLowerCase()] || source || 'Source';
    },

    async searchManga() {
      const q = this.mangaQuery.trim();
      if (!q) return;
      this.mangaSearching = true;
      this.mangaSearchStatus = 'Searching manga sources...';
      try {
        const data = await API.mangaSearch(q, '', 24);
        this.mangaSearchResults = data.results || data.items || [];
        this.mangaSearchOpen = true;
        this.mangaSearchStatus = this.mangaSearchResults.length
          ? `${this.mangaSearchResults.length} result${this.mangaSearchResults.length === 1 ? '' : 's'}`
          : 'No manga found.';
      } catch (e) {
        this.mangaSearchResults = [];
        this.mangaSearchStatus = e.message || 'Manga search failed.';
      } finally {
        this.mangaSearching = false;
      }
    },

    mangaResultMeta(item) {
      return [
        this.sourceLabel(item?.source),
        item?.status,
        item?.latest_chapter ? `Latest ${item.latest_chapter}` : '',
      ].filter(Boolean).join(' · ');
    },

    async openMangaSeries(item, refresh = false) {
      if (!item?.source || !item?.source_id) return;
      this.setMangaView('add');
      this.mangaDetailLoading = true;
      this.mangaSearchOpen = false;
      this.mangaSelected = item;
      this.mangaChapters = [];
      try {
        const detail = await API.mangaSeries(item.source, item.source_id, refresh).catch(() => item);
        const detailItem = detail.series || detail.item || detail;
        this.mangaSelected = { ...item, ...detailItem, description: this.mangaDescription(detailItem) || this.mangaDescription(item) };
        const chapters = await API.mangaChapters(item.source, item.source_id, refresh, 2000);
        this.mangaChapters = chapters.chapters || chapters.items || [];
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not load manga details', 'bad', 7000);
      } finally {
        this.mangaDetailLoading = false;
      }
    },

    toggleMangaChapterOrder() {
      this.mangaChapterOrder = this.mangaChapterOrder === 'asc' ? 'desc' : 'asc';
      try { localStorage.setItem('hl_offline_manga_chapter_order', this.mangaChapterOrder); } catch {}
    },

    orderedMangaChapters() {
      const rows = (this.mangaChapters || []).slice();
      rows.sort((a, b) => this.compareMangaChapters(a?.chapter, b?.chapter));
      if (this.mangaChapterOrder === 'desc') rows.reverse();
      return rows;
    },

    mangaChapterKey(chapter) {
      return window.PiMediaOffline?.mangaKey?.(chapter?.source, chapter?.source_id) || `manga:${chapter?.source}:${chapter?.source_id}`;
    },

    isMangaChapterSaved(chapter) {
      const key = this.mangaChapterKey(chapter);
      return !!key && this.mangaItems.some(item => item.id === key);
    },

    mangaSavingKey(chapter) {
      return `manga-save:${chapter?.source}:${chapter?.source_id}`;
    },

    async saveMangaChapter(chapter, opts = {}) {
      if (!chapter || this.isMangaChapterSaved(chapter) || this.saving[this.mangaSavingKey(chapter)]) return;
      const key = this.mangaSavingKey(chapter);
      const series = opts.series || this.mangaSelected || {};
      const title = series.title || 'Manga chapter';
      const jobId = `manga:${chapter.source}:${chapter.source_id}`;
      this.saving = { ...this.saving, [key]: true };
      if (!opts.quiet) {
        Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'manga', title, subtitle: `Chapter ${chapter.chapter || ''}`, status: 'active' });
      }
      try {
        let data;
        try {
          data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
        } catch (error) {
          if (error.status && error.status < 500) throw error;
        }
        if (!data?.pages?.length) data = await API.mangaChapterPages(chapter.source, chapter.source_id, false);
        const pages = data.pages || [];
        const record = await window.PiMediaOffline.saveMangaChapter({
          series,
          chapter,
          pages,
        }, progress => {
          if (!opts.quiet) {
            Alpine.store('offlineDownloads')?.upsert({
              id: jobId,
              kind: 'manga',
              title,
              subtitle: `Chapter ${chapter.chapter || ''}`,
              status: 'active',
              done: progress.saved || 0,
              total: progress.total || 0,
              progress: Math.round(((progress.saved || 0) / Math.max(1, progress.total || 1)) * 100),
            });
          }
        });
        if (!opts.deferRefresh) await this.loadManga();
        if (!opts.quiet) {
          Alpine.store('offlineDownloads')?.complete(jobId, { title: record.series?.title || title, subtitle: `Chapter ${record.chapter?.chapter || chapter.chapter || ''} saved offline` });
        }
      } catch (e) {
        if (!opts.quiet) {
          Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save manga chapter', { title });
        }
        throw e;
      } finally {
        const next = { ...this.saving };
        delete next[key];
        this.saving = next;
      }
    },

    async saveMangaSeries() {
      const chapters = this.orderedMangaChapters().filter(chapter => !this.isMangaChapterSaved(chapter));
      if (!chapters.length || this.mangaSavingAll) return;
      const title = this.mangaSelected?.title || 'Manga series';
      const jobId = `manga-series:${this.mangaSelected?.source}:${this.mangaSelected?.source_id}`;
      this.mangaSavingAll = true;
      Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'manga', title, subtitle: `Saving ${chapters.length} chapters`, status: 'active', total: chapters.length });
      let done = 0;
      try {
        for (const chapter of chapters) {
          await this.saveMangaChapter(chapter, { quiet: true });
          done += 1;
          Alpine.store('offlineDownloads')?.upsert({ id: jobId, kind: 'manga', title, subtitle: `${done} / ${chapters.length} chapters`, status: 'active', done, total: chapters.length, progress: Math.round((done / Math.max(1, chapters.length)) * 100) });
        }
        Alpine.store('offlineDownloads')?.complete(jobId, { title, subtitle: `${done} chapter${done === 1 ? '' : 's'} saved offline` });
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save manga series', { title });
      } finally {
        this.mangaSavingAll = false;
      }
    },

    async openManga(record) {
      return this._withOpening(record?.series?.title, () => this._openMangaNow(record));
    },

    async _openMangaNow(record) {
      if (!record) return;
      if (window.matchMedia('(min-width: 761px)').matches) {
        const reader = document.querySelector('.mangaCinemaPage');
        if (!reader) return;
        Alpine.store('app').showTab('manga_cinema');
        await Alpine.nextTick();
        const view = Alpine.$data(reader);
        await view.loadOfflineItems();
        await view.openOfflineRecord(record);
        return;
      }
      this.setMangaView('reader');
      // Read every page out of storage at once; one by one made long
      // chapters take seconds to open.
      const pages = await Promise.all((record.pages || []).map(async page => {
        const savedUrl = page.offline_url || page.url || '';
        const objectUrl = savedUrl && window.PiMediaOffline?.mediaObjectUrl
          ? await window.PiMediaOffline.mediaObjectUrl(savedUrl).catch(() => '')
          : '';
        return { ...page, offline_url: objectUrl || savedUrl };
      }));
      const savedProgress = this.mangaProgress[record.id] || {};
      const pageIndex = Math.max(0, Math.min(Math.max(0, pages.length - 1), Number(savedProgress.pageIndex || 0)));
      this.mangaReader = {
        open: true,
        record,
        pages,
        pageIndex,
        status: `${pages.length} saved page${pages.length === 1 ? '' : 's'} available offline`,
      };
      setTimeout(() => document.querySelector('.offlineMangaReader')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0);
    },

    closeMangaReader() {
      for (const page of this.mangaReader.pages || []) {
        if (String(page.offline_url || '').startsWith('blob:')) {
          try { URL.revokeObjectURL(page.offline_url); } catch {}
        }
      }
      this.mangaReader = { open: false, record: null, pages: [], pageIndex: 0, status: '' };
    },

    setOfflineMangaReaderMode(mode) {
      this.mangaReaderMode = mode === 'scroll' ? 'scroll' : 'paged';
      try { localStorage.setItem('hl_offline_manga_reader_mode', this.mangaReaderMode); } catch {}
    },

    setOfflineMangaReaderScale(value) {
      const next = Math.max(45, Math.min(140, Number.parseInt(value, 10) || 100));
      this.offlineMangaReaderScale = next;
      try { localStorage.setItem('hl_offline_manga_reader_scale', String(next)); } catch {}
    },

    bumpOfflineMangaReaderScale(delta) {
      this.setOfflineMangaReaderScale(this.offlineMangaReaderScale + delta);
    },

    resetOfflineMangaReaderScale() {
      this.setOfflineMangaReaderScale(100);
    },

    offlineMangaReaderStyle() {
      const base = 960;
      const pageMax = Math.max(320, Math.round(base * (this.offlineMangaReaderScale / 100)));
      return `--manga-page-current-max:${pageMax}px;`;
    },

    offlineMangaReaderRecords() {
      const record = this.mangaReader.record;
      if (!record) return [];
      const series = record.series || {};
      const key = [series.source || record.source || 'offline', series.source_id || record.chapter?.series_source_id || series.title || record.id].join(':');
      const group = this.mangaGroups().find(item => item.key === key);
      return group?.records || [record];
    },

    selectedMangaReaderRecordId() {
      return this.mangaReader.record?.id || '';
    },

    async selectMangaReaderRecord(id) {
      const record = this.offlineMangaReaderRecords().find(item => item.id === id);
      if (record) await this.openManga(record);
    },

    adjacentMangaRecord(direction) {
      const records = this.offlineMangaReaderRecords();
      const idx = records.findIndex(item => item.id === this.mangaReader.record?.id);
      if (idx < 0) return null;
      return records[idx + direction] || null;
    },

    async openAdjacentManga(direction) {
      const record = this.adjacentMangaRecord(direction);
      if (record) await this.openManga(record);
    },

    currentMangaPage() {
      return this.mangaReader.pages[this.mangaReader.pageIndex] || {};
    },

    mangaPageSrc(page) {
      return page?.offline_url || page?.url || '';
    },

    stepMangaPage(delta) {
      const max = Math.max(0, this.mangaReader.pages.length - 1);
      const next = this.mangaReader.pageIndex + delta;
      if (next > max) {
        this.openAdjacentManga(1);
        return;
      }
      if (next < 0) {
        this.openAdjacentManga(-1);
        return;
      }
      this.animateMangaPageTurn(delta);
      this.mangaReader.pageIndex = Math.max(0, Math.min(max, next));
      this.setMangaProgress(this.mangaReader.record, this.mangaReader.pageIndex);
    },

    animateMangaPageTurn(delta) {
      this.mangaPageTurnClass = delta > 0 ? 'turn-next' : 'turn-prev';
      clearTimeout(this._mangaPageTurnTimer);
      this._mangaPageTurnTimer = setTimeout(() => { this.mangaPageTurnClass = ''; }, 260);
    },

    startOfflineMangaSwipe(event) {
      const touch = event.touches?.[0];
      if (!touch) return;
      this._mangaSwipe = { x: touch.clientX, y: touch.clientY, t: Date.now() };
    },

    moveOfflineMangaSwipe(event) {
      if (!this._mangaSwipe) return;
      const touch = event.touches?.[0];
      if (!touch) return;
      this._mangaSwipe.dx = touch.clientX - this._mangaSwipe.x;
      this._mangaSwipe.dy = touch.clientY - this._mangaSwipe.y;
    },

    finishOfflineMangaSwipe(event) {
      const swipe = this._mangaSwipe;
      this._mangaSwipe = null;
      if (!swipe) return;
      const changed = event.changedTouches?.[0];
      const dx = Number(swipe.dx ?? (changed ? changed.clientX - swipe.x : 0));
      const dy = Number(swipe.dy ?? (changed ? changed.clientY - swipe.y : 0));
      if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      this.stepMangaPage(dx < 0 ? 1 : -1);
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

    async removeMangaGroup(group) {
      const records = [...(group?.records || [])];
      if (!records.length) return;
      let removed = 0;
      try {
        for (const record of records) {
          const chapter = record?.chapter || {};
          await window.PiMediaOffline.removeMangaChapter(chapter.source || record.source, chapter.source_id || record.chapter_id);
          removed += 1;
        }
        this.mobileMangaGroupKey = '';
        await this.loadManga();
        Alpine.store('app')?._refreshOfflineCounts?.();
        Alpine.store('app').toast(`${group.series?.title || 'Manga'} removed from this device`, 'ok');
      } catch (e) {
        await this.loadManga();
        Alpine.store('app').toast(e.message || `Removed ${removed} of ${records.length} chapters`, 'bad');
      }
    },

    // ── Library-kit Offline page (desktop) ───────────────────────────────
    lkQuotaLeft: '',
    lkSavingRows() {
      return this.downloadRows().filter(job => ['active', 'queued', 'paused', 'pausing', 'cancelling'].includes(job.status));
    },
    isFailedTransfer(job) {
      return ['failed', 'interrupted'].includes(job.status);
    },
    lkFailedRows() {
      return this.downloadRows().filter(job => this.isFailedTransfer(job));
    },
    lkTransferRows() {
      return this.downloadRows().filter(job => !['done', 'cancelled'].includes(job.status));
    },
    async lkCheckStorage() {
      try {
        const est = await navigator.storage?.estimate?.();
        if (est?.quota) this.lkQuotaLeft = this.fmtSize(Math.max(0, est.quota - (est.usage || 0)));
      } catch {}
    },

    downloadRows() {
      return Alpine.store('offlineDownloads')?.items || [];
    },

    clearDownloadHistory() {
      Alpine.store('offlineDownloads')?.clearDone();
    },

    async refreshActiveVideoConversions() {
      if (Alpine.store('app')?.offlineMode || navigator.onLine === false || !API.filesBrowserVideoActive) return;
      if (Date.now() < (this._activeVideoBackoffUntil || 0)) return;
      try {
        const data = await API.filesBrowserVideoActive();
        this._activeVideoBackoffUntil = 0;
        for (const item of data.items || []) {
          const root = item.root || 'movies';
          const rel = item.path || item.rel || '';
          if (!rel) continue;
          const progress = Math.max(2, Math.min(99, Number(item.progress || 2)));
          Alpine.store('offlineDownloads')?.upsert({
            id: `video-browser:${root}:${rel}`,
            kind: 'video',
            title: item.title || rel.split('/').pop() || 'Video',
            subtitle: item.active ? `Server transcode: ${this.fmtSize(item.bytes || 0)} written` : 'Waiting for server transcode',
            status: 'active',
            done: progress,
            total: 100,
            progress,
            root,
            rel,
            cancelable: true,
          });
        }
      } catch (e) {
        if (e?.code === 'NETWORK_ERROR' || e?.code === 'TIMEOUT') {
          this._activeVideoBackoffUntil = Date.now() + 30000;
          const app = Alpine.store('app');
          if (app && !app.offlineMode) {
            app._enterOfflineMode?.(e.code === 'TIMEOUT' ? 'Atrium timed out' : 'Atrium is unreachable');
          }
        }
      }
    },

    canCancelDownload(item) {
      return item?.status === 'active' && item?.kind === 'video' && item?.cancelable && item?.root && item?.rel;
    },

    async cancelDownload(item) {
      if (!this.canCancelDownload(item) || !API.filesBrowserVideoCancel) return;
      try {
        await API.filesBrowserVideoCancel(item.rel, item.root, item.watch_id);
        Alpine.store('offlineDownloads')?.fail(item.id, 'Cancelled', { title: item.title, kind: item.kind, root: item.root, rel: item.rel, cancelable: false });
        Alpine.store('app')?.toast?.('Video conversion cancelled', 'ok', 5000);
      } catch (e) {
        Alpine.store('app')?.toast?.(e.message || 'Could not cancel video conversion', 'bad', 7000);
      }
    },
  };
}
