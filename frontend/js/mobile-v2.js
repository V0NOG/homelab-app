/* PiMedia mobile v2. Presentation layer over the existing feature controllers.
 * Route/detail actions keep those controllers mounted; no mock media or requests.
 */
(() => {
  'use strict';
  const selectors = {
    activity: '.homePageWrap',
    torrent_cinema: '.torrentCinemaMobilePage',
    music_cinema: '.musicCinemaPage',
    manga_cinema: '.mangaCinemaPage',
    books: '.booksCinemaPage',
    queue: '.queueV2',
    files: '.filesPage',
    settings: '.settingsPageOverlay',
    offline: '.offlinePage',
  };
  const routes = {
    home: 'activity',
    watch: 'torrent_cinema',
    music: 'music_cinema',
    read: 'manga_cinema',
    search: 'activity',
  };
  const rows = (data) => (Array.isArray(data) ? data : data?.items || data?.albums || []);
  document.addEventListener('alpine:init', () => {
    Alpine.store('mobile', {
      playerPanel: '',
      volume: 1,
      outputStatus: '',
      enabled: false,
      page: 'home',
      surface: true,
      sheet: '',
      detail: null,
      loading: false,
      errors: {},
      dashboard: {},
      recent: [],
      manga: [],
      albums: [],
      books: [],
      audio: [],
      watch: [],
      watchTotal: 0,
      watchKind: 'movies',
      watchSort: 'recent',
      readKind: 'manga',
      query: '',
      searchScope: 'all',
      results: [],
      owned: [],
      searching: false,
      searchFailures: [],
      episodes: [],
      episodesLoading: false,
      youtubeUrl: '',
      youtubeFolder: '',
      youtubeBusy: false,
      youtubeStatus: '',
      videoResumes: [],
      _resumeAt: 0,
      downloadScope: 'server',
      nowPlaying: false,
      video: false,
      videoError: '',
      collapsed: false,
      _searchSeq: 0,
      _watchSeq: 0,
      _detailSeq: 0,
      _routeScroll: {},
      _return: null,
      _refreshing: null,
      init() {
        const mq = matchMedia('(max-width: 699px), (max-width: 1000px) and (max-height: 599px)');
        const update = () => {
          this.enabled = mq.matches;
          this.sync();
          if (this.enabled && Alpine.store('app').authed) this.load();
        };
        update();
        mq.addEventListener('change', update);
        document.documentElement.classList.toggle(
          'pm-android',
          /Android|Homeport\//i.test(navigator.userAgent),
        );
        window.addEventListener('pimedia:auth-ready', () => {
          if (this.enabled) this.load(true);
        });
        window.addEventListener('app-tab-change', () => {
          this.surface = false;
          this.sheet = '';
          this.detail = null;
          this.sync();
        });
        window.addEventListener('pimedia:app-back', (e) => {
          if (this.enabled && !e.detail.handled && e.detail.action === 'back' && this.back())
            e.detail.handle();
        });
        window.addEventListener(
          'scroll',
          () => {
            this.collapsed = scrollY > 80;
          },
          { passive: true },
        );
        window.addEventListener('keydown', (e) => {
          if (e.key === 'Escape' && this.enabled) this.back();
        });
        let touch = null;
        window.addEventListener(
          'touchstart',
          (e) => {
            touch =
              this.surface &&
              !this.sheet &&
              !this.detail &&
              scrollY <= 0 &&
              !e.target.closest('input,button,a,.pm2-rail')
                ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
                : null;
          },
          { passive: true },
        );
        window.addEventListener(
          'touchend',
          (e) => {
            if (
              touch &&
              e.changedTouches[0].clientY - touch.y > 110 &&
              Math.abs(e.changedTouches[0].clientX - touch.x) < 40
            )
              this.load(true);
            touch = null;
          },
          { passive: true },
        );
        Alpine.effect(() => {
          const app = Alpine.store('app');
          if (!app.authed) {
            this._loaded = false;
            this.dashboard = {};
            this.recent = [];
            this.manga = [];
            this.books = [];
            this.audio = [];
            this.albums = [];
            this.watch = [];
            this.results = [];
            this.owned = [];
            this.sheet = '';
            this.detail = null;
            this.videoResumes = [];
            this.video = false;
            this.nowPlaying = false;
            document.querySelector('#pm2-video')?.pause();
            this._searchSeq++;
          }
          this.sync();
        });
      },
      sync() {
        const root = document.documentElement;
        root.classList.toggle('pm-mobile-v2', this.enabled);
        root.classList.toggle('pm2-surface', this.enabled && this.surface);
        root.classList.toggle('pm2-detail', this.enabled && !!this.detail);
        root.classList.toggle(
          'pm2-modal',
          this.enabled && (!!this.sheet || this.nowPlaying || this.video),
        );
      },
      view(tab) {
        const el = document.querySelector(selectors[tab]);
        return el ? Alpine.$data(el) : null;
      },
      get immersive() {
        const tab = Alpine.store('app').activeTab;
        const view = this.view(tab);
        return (
          this.video ||
          this.nowPlaying ||
          (!this.surface &&
            ((tab === 'manga_cinema' && view?.section === 'reader') ||
              (tab === 'books' && view?.section === 'reader') ||
              (tab === 'offline' && (view?.player?.open || view?.mangaReader?.open))))
        );
      },
      async openEpisodes() {
        this.episodes = [];
        this.episodesLoading = true;
        this.openSheet('episodes');
        try {
          let start = 0,
            total = 1;
          const id = this.itemId(this.detail);
          while (start < total) {
            const data = await API.mobileEpisodes(id, start);
            if (this.itemId(this.detail) !== id) break;
            this.episodes.push(...(data.items || []));
            total = data.total || 0;
            start += data.items?.length || 0;
            if (!data.items?.length) break;
          }
        } catch (e) {
          Alpine.store('app').toast(e.message, 'bad');
        } finally {
          this.episodesLoading = false;
        }
      },
      async openJellyfin() {
        try {
          const data = await API.servicesSetupInfo();
          const server = data.services?.find((s) => s.id === 'jellyfin');
          const url = new URL(server?.configured_url || '');
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
            throw new Error('Open Jellyfin using your server’s public address.');
          if (
            ['jellyfin', 'localhost', '127.0.0.1'].includes(url.hostname) &&
            url.hostname !== location.hostname
          )
            throw new Error(
              'This server uses an internal Jellyfin address. Open your Jellyfin app to play this format.',
            );
          url.pathname = url.pathname.replace(/\/$/, '') + '/web/';
          url.hash = '/details?id=' + encodeURIComponent(this.itemId(this.detail));
          location.assign(url.href);
        } catch (e) {
          Alpine.store('app').toast(
            e.message || 'Open your Jellyfin app to play this format.',
            'bad',
          );
        }
      },
      async downloadVideo() {
        if (this.youtubeBusy) return;
        this.youtubeBusy = true;
        this.youtubeStatus = '';
        try {
          await API.ytDownload(this.youtubeUrl.trim(), '', this.youtubeFolder.trim(), true);
          this.youtubeStatus = 'Added to server downloads.';
          this.youtubeUrl = '';
          await Alpine.store('queue').refresh?.();
        } catch (e) {
          this.youtubeStatus = e.message || 'Could not add this video.';
        } finally {
          this.youtubeBusy = false;
        }
      },
      // A download result for a title already in Jellyfin belongs under In Your Library, not Get.
      isOwned(item) {
        const title = String(item?.title || '')
          .toLowerCase()
          .trim();
        const year = String(item?.raw?.year || item?.year || '');
        return (
          !!title &&
          this.owned.some(
            (own) =>
              this.itemTitle(own).toLowerCase().trim() === title &&
              (!year || !own.ProductionYear || String(own.ProductionYear) === year),
          )
        );
      },
      get newResults() {
        return this.results.filter((item) => !this.isOwned(item));
      },
      transferActive(item) {
        return !/^(done|complete|completed|imported|moved|finished|failed|error|ready_for_review)$/i.test(
          String(item?.status || ''),
        );
      },
      transferStatus(item) {
        if (item?.status_message) return item.status_message;
        const raw = String(item?.status || 'queued').toLowerCase();
        const label = {
          downloading: 'Downloading',
          processing: 'Processing',
          tagging: 'Tagging',
          imported: 'Added to library',
          moved: 'Added to library',
          done: 'Done',
          completed: 'Done',
          ready_for_review: 'Needs review',
          failed: 'Failed',
          error: 'Failed',
          queued: 'Queued',
          paused: 'Paused',
          seeding: 'Seeding',
        }[raw];
        return label || raw.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
      },
      get featureTitle() {
        return (
          {
            activity: 'Activity',
            torrent_cinema: 'Watch',
            music_cinema: 'Music',
            manga_cinema: 'Manga',
            books: 'Books',
            queue: 'Transfers',
            files: 'Files',
            settings: 'Settings',
            offline: 'On This Phone',
          }[Alpine.store('app').activeTab] || 'PiMedia'
        );
      },
      get title() {
        return this.detail
          ? this.itemTitle(this.detail)
          : { home: 'Home', watch: 'Watch', music: 'Music', read: 'Read', search: 'Search' }[
              this.page
            ] || 'PiMedia';
      },
      get initials() {
        return String(
          Alpine.store('app').user?.username || Alpine.store('app').user?.name || 'Account',
        )
          .slice(0, 1)
          .toUpperCase();
      },
      itemTitle(item) {
        return item?.Name || item?.title || item?.name || item?.album || 'Untitled';
      },
      itemId(item) {
        return item?.Id || item?.id || item?.source_id || item?.rel || this.itemTitle(item);
      },
      image(item, backdrop = false) {
        if (!item) return '';
        if (item.Id || item.image_id) {
          const token = Alpine.store('app').token;
          if (token)
            document.cookie = `hl_image_token=${encodeURIComponent(token)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/jellyfin/items`;
          return `/api/v1/jellyfin/items/${encodeURIComponent(item.image_id || item.Id)}/image${backdrop ? '?imageType=Backdrop' : ''}`;
        }
        const raw =
          item.cover_url ||
          item.coverUrl ||
          item.artworkUrl ||
          item.image ||
          item.posterUrl ||
          item.poster_url ||
          '';
        return this.view('activity')?.normalizeArtworkUrl(raw) || '';
      },
      mangaImage(item) {
        return (
          this.view('activity')?.mangaArtworkUrl(
            item?.cover_url || item?.coverUrl || item?.image || '',
          ) || ''
        );
      },
      meta(item) {
        return [
          item?.ProductionYear || item?.year,
          item?.artist || item?.author || item?.Type || item?.subtitle,
        ]
          .filter(Boolean)
          .join(' · ');
      },
      mangaMeta(item) {
        return [
          item.last_read_chapter || item.current_chapter
            ? `Chapter ${item.last_read_chapter || item.current_chapter}`
            : 'Not started',
          item.latest_chapter ? `Latest ${item.latest_chapter}` : '',
        ]
          .filter(Boolean)
          .join(' · ');
      },
      get watching() {
        const local = this.videoResumes;
        return [
          ...local,
          ...(this.dashboard.continue_watching || []).filter(
            (x) => !local.some((r) => r.id === x.id),
          ),
        ].slice(0, 8);
      },
      get reading() {
        return [...this.manga].filter((x) => x.last_read_chapter || x.current_chapter).slice(0, 3);
      },
      get sortedWatch() {
        return this.watchSort === 'title'
          ? [...this.watch].sort((a, b) => this.itemTitle(a).localeCompare(this.itemTitle(b)))
          : this.watch;
      },
      async load(force = false) {
        if (!Alpine.store('app').authed || !this.enabled || (!force && this._loaded)) return;
        if (this._refreshing) return this._refreshing;
        this.readVideoResumes();
        const identity = Alpine.store('app').token;
        this.loading = true;
        this.errors = {};
        if (force)
          [
            '/api/v1/manga/library',
            '/api/v1/books/recently-added',
            '/api/v1/audiobooks/library',
          ].forEach((p) => API.invalidateCache(p));
        const tasks = {
          dashboard: () => API.activityDashboard(),
          recent: () => API.mobileLibrary('movies', 0),
          manga: () => API.mangaLibrary(),
          albums: () => API.naviRecentlyAdded(),
          books: () => API.booksRecentlyAdded(),
          audio: () => API.audiobooksLibrary(),
        };
        this._refreshing = Promise.all(
          Object.entries(tasks).map(async ([key, fn]) => {
            try {
              const data = await fn();
              if (Alpine.store('app').token !== identity) return;
              this[key] = key === 'dashboard' ? data : rows(data);
            } catch (e) {
              if (Alpine.store('app').token === identity)
                this.errors = { ...this.errors, [key]: e.message || 'Unable to load' };
            }
          }),
        ).finally(() => {
          this.loading = false;
          this._loaded = true;
          this._refreshing = null;
        });
        return this._refreshing;
      },
      navigate(page) {
        this._routeScroll[this.page] = scrollY;
        Alpine.store('app').showTab(routes[page] || 'activity');
        this.page = page;
        this.surface = true;
        this.sheet = '';
        this.detail = null;
        this.video = false;
        this.sync();
        Alpine.nextTick(() => {
          window.scrollTo(0, this._routeScroll[page] || 0);
          if (page === 'search') document.querySelector('#pm2-search')?.focus();
        });
        if (page === 'watch' && !this.watch.length) this.loadWatch();
        if (page === 'music') this.view('music_cinema')?.loadLibrary(false);
        this.load();
      },
      async loadWatch(append = false) {
        const seq = ++this._watchSeq,
          identity = Alpine.store('app').token;
        this.loading = true;
        this.errors = { ...this.errors, watch: '' };
        try {
          const data = await API.mobileLibrary(
            this.watchKind,
            append ? this.watch.length : 0,
            '',
            this.watchSort,
          );
          if (seq !== this._watchSeq || identity !== Alpine.store('app').token) return;
          this.watch = append ? this.watch.concat(data.items || []) : data.items || [];
          this.watchTotal = data.total || this.watch.length;
        } catch (e) {
          if (seq === this._watchSeq) this.errors = { ...this.errors, watch: e.message };
        } finally {
          if (seq === this._watchSeq) this.loading = false;
        }
      },
      setWatch(kind) {
        this.watchKind = kind;
        this.watch = [];
        this.loadWatch();
      },
      async openTitle(item) {
        const seq = ++this._detailSeq;
        this._detailScroll = scrollY;
        this.detail = item;
        this.sync();
        window.scrollTo(0, 0);
        try {
          const data = await API.mobileTitle(this.itemId(item));
          if (seq === this._detailSeq && this.detail) this.detail = data.item;
        } catch (e) {
          Alpine.store('app').toast(e.message, 'bad');
        }
      },
      back() {
        if (this.video) {
          const video = document.querySelector('#pm2-video');
          if (video) this.saveVideoResume(video, true);
          this.video = false;
          video?.pause();
          this.sync();
          return true;
        }
        if (this.nowPlaying) {
          this.nowPlaying = false;
          this.sync();
          return true;
        }
        if (this.sheet) {
          this.closeSheet();
          return true;
        }
        if (this.detail) {
          this.detail = null;
          this._detailSeq++;
          this.sync();
          Alpine.nextTick(() => scrollTo(0, this._detailScroll || 0));
          return true;
        }
        if (!this.surface && this.view(Alpine.store('app').activeTab)?.readerOverlay) {
          this.view(Alpine.store('app').activeTab).closeReaderOverlay();
          return true;
        }
        if (!this.surface && this._return) {
          const tab = Alpine.store('app').activeTab;
          const view = this.view(tab);
          if (tab === 'files' && (view?.path || view?.searchResults?.length)) {
            view.mobileGoBack();
            return true;
          }
          if (tab === 'offline' && view?.tab === 'downloads') {
            view.setTab('manage');
            return true;
          }
          if (Alpine.store('app')._handleActiveTabLocalNavigation('back')) return true;
          const target = this._return;
          this._return = null;
          this.navigate(target);
          return true;
        }
        if (this.surface && this.page !== 'home') {
          this.navigate('home');
          return true;
        }
        return false;
      },
      closeSheet() {
        this.sheet = '';
        this.sync();
        Alpine.nextTick(() => document.querySelector('[data-pm2-account]')?.focus());
      },
      openSheet(name) {
        this.sheet = name;
        this.sync();
        Alpine.nextTick(() => document.querySelector('.pm2-sheet [data-close]')?.focus());
      },
      trapFocus(e) {
        const els = [...e.currentTarget.querySelectorAll('button,input,select,a[href]')].filter(
          (x) => x.getClientRects().length && !x.disabled,
        );
        const i = els.indexOf(document.activeElement);
        if (e.shiftKey && i <= 0) {
          e.preventDefault();
          els.at(-1)?.focus();
        } else if (!e.shiftKey && i === els.length - 1) {
          e.preventDefault();
          els[0]?.focus();
        }
      },
      async feature(tab, section = '', action = null) {
        this._return = this.page;
        this.surface = false;
        this.sheet = '';
        this.detail = null;
        this.sync();
        Alpine.store('app').showTab(tab);
        await Alpine.nextTick();
        const view = this.view(tab);
        if (section && tab === 'settings') Alpine.store('app').openSettingsSection(section);
        else if (section && tab === 'offline') view?.setTab(section);
        // Watch has its own mobile section state; the generic setSection skips it.
        else if (section && tab === 'torrent_cinema' && view?.torrentMobileSetSection)
          view.torrentMobileSetSection(section);
        else if (section && view?.setSection) view.setSection(section);
        if (action)
          try {
            await action(view);
          } catch (e) {
            Alpine.store('app').toast(e.message || 'Unable to open', 'bad');
          }
        scrollTo(0, 0);
      },
      openManga(item, resume = false) {
        return this.feature('manga_cinema', 'library', (v) =>
          resume ? v.openLibraryContinue(item) : v.openLibrarySeries(item),
        );
      },
      openBook(item) {
        return this.feature('books', 'library', (v) => v.pickLibraryItem(item));
      },
      openAudio(item) {
        return this.feature('books', 'audio', (v) =>
          v.openAudiobookDetail({ ...item, _kind: 'audiobook' }, { search: false, detail: true }),
        );
      },
      musicSection(mode) {
        return this.feature(
          'music_cinema',
          mode === 'requests' ? 'queue' : mode === 'repair' ? 'repair' : 'library',
          (v) => {
            if (!['requests', 'repair'].includes(mode)) v.mobileSetLibraryMode(mode);
          },
        );
      },
      openAlbum(item) {
        return this.feature('music_cinema', 'library', async (v) => {
          await v.loadLibrary(false);
          v.mobileOpenLibraryCollection({
            kind: 'album',
            label: item.album || item.name || item.title || item.Name,
            item,
          });
        });
      },
      async search() {
        const q = this.query.trim(),
          seq = ++this._searchSeq;
        this.results = [];
        this.owned = [];
        this.searchFailures = [];
        if (!q) {
          this.searching = false;
          return;
        }
        this.searching = true;
        const scopes =
          this.searchScope === 'all'
            ? ['torrents', 'music', 'manga', 'books', 'audiobooks']
            : [this.searchScope];
        const home = this.view('activity');
        await Promise.allSettled([
          API.mobileLibrary('movies', 0, q)
            .then((d) => {
              if (seq === this._searchSeq) this.owned = d.items || [];
            })
            .catch(() => {
              if (seq === this._searchSeq) this.searchFailures.push('Library');
            }),
          ...scopes.map(async (target) => {
            try {
              const found = await home.fetchHomeSearchResults(target, q);
              if (seq === this._searchSeq) this.results = this.results.concat(found);
            } catch (e) {
              if (seq === this._searchSeq) this.searchFailures.push(target);
            }
          }),
        ]);
        if (seq === this._searchSeq) this.searching = false;
      },
      resultKey(item, index) {
        return `${item.target}:${item.id}:${index}`;
      },
      resultMeta(item) {
        const r = item.raw || item;
        const kind =
          {
            torrents: 'Movie or TV',
            music: 'Music',
            books: 'Book',
            audiobooks: 'Audiobook',
            manga: 'Manga',
          }[item.target] || item.target;
        const bytes = typeof r.size === 'number' ? r.size : r.size_bytes;
        const size = bytes ? fmtBytes(bytes) : typeof r.size === 'string' ? r.size : '';
        // Provider subtitles can carry server paths and catalogue ids; show only readable parts.
        const extra = String(item.subtitle || item.meta || '')
          .split(' · ')
          .filter(
            (part) =>
              part &&
              !part.includes('/') &&
              !/^\d+$/.test(part) &&
              part.toLowerCase() !== String(item.target).toLowerCase() &&
              !/(catalogue|^tmdb|^tv|^movies?)$/i.test(part),
          );
        return [kind, r.quality, size, r.seeders != null ? `${r.seeders} seeders` : '', ...extra]
          .filter(Boolean)
          .filter((v, i, a) => a.indexOf(v) === i)
          .join(' · ');
      },
      openResult(item) {
        this._return = 'search';
        this.surface = false;
        this.sheet = '';
        this.sync();
        this.view('activity').openHomeSearchResult(item);
      },
      directSearch() {
        return this.feature('torrent_cinema', 'search', (v) => {
          v.openDirectTorrentSearch(this.query, 'piratebay');
        });
      },
      theme(mode) {
        Alpine.store('app').setTheme(mode);
      },
      showPlayer() {
        this.nowPlaying = true;
        this.outputStatus = '';
        this.volume = this.player._audioEl?.volume ?? 1;
        this.sync();
        Alpine.nextTick(() =>
          document.querySelector('.pm2-now [aria-label="Close now playing"]')?.focus(),
        );
      },
      get systemVolumeOnly() {
        return (
          /iPhone|iPad|iPod/.test(navigator.userAgent) ||
          (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
        );
      },
      setVolume(value) {
        const audio = this.player._audioEl;
        if (audio) {
          audio.volume = Math.max(0, Math.min(1, Number(value)));
          this.volume = audio.volume;
        }
      },
      get lyrics() {
        const value = this.player.item?.lyrics;
        return typeof value === 'string' && value.trim()
          ? value
          : 'No lyrics supplied for this track.';
      },
      async chooseOutput() {
        this.outputStatus = '';
        const audio = this.player._audioEl;
        try {
          if (audio?.webkitShowPlaybackTargetPicker) {
            audio.webkitShowPlaybackTargetPicker();
          } else if (navigator.mediaDevices?.selectAudioOutput && audio?.setSinkId) {
            const output = await navigator.mediaDevices.selectAudioOutput();
            await audio.setSinkId(output.deviceId);
          } else {
            this.outputStatus =
              'Choose a speaker or headphones in your device’s media output controls.';
          }
        } catch (e) {
          if (e.name !== 'NotAllowedError')
            this.outputStatus = 'Audio output could not be changed.';
        }
      },
      get music() {
        if (!this.nowPlaying) return null;
        const view = this.view('music_cinema');
        return typeof view?.currentPlayerLibraryTrack === 'function' ? view : null;
      },
      openRecommendation(item, preview) {
        const view = this.music;
        if (!preview) {
          this.nowPlaying = false;
          this.surface = false;
          this.sync();
        }
        view?.mobileOpenPlayerRecommendation(item, preview);
      },
      openTrackDetails() {
        this.nowPlaying = false;
        this.surface = false;
        this.sync();
        this.player.openInApp();
      },
      async addPlayingToPlaylist() {
        this.nowPlaying = false;
        await this.feature('music_cinema', 'library', (view) => view.openCurrentPlaylistPicker());
      },
      toggleOfflineTrack() {
        const view = this.music,
          track = view?.currentPlayerLibraryTrack();
        if (!track) return;
        return view.isMusicOffline(track)
          ? view.removeMusicOffline(track)
          : view.saveMusicOffline(track);
      },
      exportOfflineTrack() {
        const view = this.music,
          track = view?.currentPlayerLibraryTrack();
        const saved = view?.offlineMusicItems.find(
          (row) => String(row.track_id) === String(track?.id),
        );
        if (saved) window.PiMediaOffline?.exportMusic?.(saved);
      },
      get player() {
        return Alpine.store('previewPlayer');
      },
      resumeKey() {
        return (
          'pimedia:video-resume:' +
          String(Alpine.store('app').user?.jellyfin_id || Alpine.store('app').user?.username || '')
        );
      },
      readVideoResumes() {
        try {
          const data = JSON.parse(localStorage.getItem(this.resumeKey()) || '[]');
          this.videoResumes = Array.isArray(data) ? data.slice(0, 30) : [];
        } catch {
          this.videoResumes = [];
        }
      },
      saveVideoResume(video, force = false) {
        if (
          !this.detail ||
          !this.video ||
          !Number.isFinite(video.duration) ||
          video.duration <= 0 ||
          (!force && Date.now() - this._resumeAt < 5000)
        )
          return;
        this._resumeAt = Date.now();
        const id = this.itemId(this.detail);
        const progress = (video.currentTime / video.duration) * 100;
        this.videoResumes = this.videoResumes.filter((x) => x.id !== id);
        if (progress > 0 && progress < 95)
          this.videoResumes.unshift({
            id,
            image_id: this.detail.SeriesId || id,
            title: this.detail.SeriesName || this.itemTitle(this.detail),
            subtitle: 'Saved on this device',
            position_ticks: Math.round(video.currentTime * 10000000),
            runtime_ticks: Math.round(video.duration * 10000000),
            progress_pct: progress,
          });
        try {
          localStorage.setItem(this.resumeKey(), JSON.stringify(this.videoResumes.slice(0, 30)));
        } catch {
          /* Storage is optional; playback still works. */
        }
      },
      restoreVideoResume(video) {
        const local = this.videoResumes.find((x) => x.id === this.itemId(this.detail));
        const ticks = local?.position_ticks || this.detail?.UserData?.PlaybackPositionTicks || 0;
        if (ticks && Number.isFinite(video.duration))
          video.currentTime = Math.min(ticks / 10000000, Math.max(0, video.duration - 1));
      },
      playVideo() {
        this.videoError = '';
        this.video = true;
        this.sync();
        const token = Alpine.store('app').token;
        document.cookie = `hl_preview_token=${encodeURIComponent(token)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/jellyfin/play`;
        Alpine.nextTick(() => {
          const video = document.querySelector('#pm2-video');
          video.src = '/api/v1/jellyfin/play/' + encodeURIComponent(this.itemId(this.detail));
          video.play().catch(() => {
            this.videoError =
              'Tap Play to start. If playback is unavailable, open this title in Jellyfin.';
          });
        });
      },
      get queueItems() {
        const q = Alpine.store('queue');
        return [...(q.torrentItems || []), ...(q.musicItems || []), ...(q.ytItems || [])];
      },
    });
  });
})();
