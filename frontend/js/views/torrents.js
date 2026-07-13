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
        const isSmallSample = isVideo && f.is_sample && largestVideo > 0 && Number(f.size || 0) < Math.max(250 * 1024 * 1024, largestVideo * 0.35);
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
      const match = String(value || '').match(/\bS(\d{1,2})E(\d{1,3})\b/i);
      if (!match) return null;
      return { season: parseInt(match[1], 10), episode: parseInt(match[2], 10) };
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
      const kind = this.normalizeDestType(m.kind || m.type || this.destType);
      if (kind === 'movies' || kind === 'tv') this.destType = kind;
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
      if (!confirm(`Delete ${label} and remove its downloaded files?`)) return;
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

    // Recently added
    recentlyAdded: [],
    torrentRecommendations: [],
    torrentRecommendationsLoading: false,
    torrentRecommendationsStatus: '',
    torrentSeedQuery: '',
    torrentSeedResults: [],
    torrentSeedSelected: null,
    torrentSeedLoading: false,
    torrentSeedOpen: false,
    torrentSeedStatus: '',
    _torrentSeedTimer: null,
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

    async init() {
      try {
        this.downloadRules = { ...this.downloadRules, ...JSON.parse(localStorage.getItem('hl_torrent_download_rules') || '{}') };
      } catch {}
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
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
      await this.loadOfflineItems();
      if (Alpine.store('app')?.offlineMode) return;
      Alpine.store('queue').loadTorrentExtras?.();
      Alpine.store('queue').poll?.();
      await this._loadSources();
      await this._loadRecentlyAdded();
      window.setTimeout(() => this._loadRecommendations(false), 120);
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

    setSection(name) {
      if (!['search', 'recommendations', 'lists', 'offline', 'detail'].includes(name)) return;
      this.section = name;
      if (name === 'lists') this._loadLists();
    },

    setCinemaSection(name) {
      if (!['discover', 'review', 'queue', 'offline', 'lists'].includes(name)) return;
      this.cinemaSection = name;
      if (name === 'discover') {
        if (this.section !== 'detail') this.setSection('search');
        if (!this.torrentRecommendations.length && !this.torrentRecommendationsLoading) this._loadRecommendations(false);
      } else if (name === 'offline') {
        this.setSection('offline');
        this.loadOfflineItems();
      } else if (name === 'lists') {
        this.setSection('lists');
      } else {
        Alpine.store('queue').poll?.();
        Alpine.store('queue').loadTorrentExtras?.();
      }
    },

    openTorrentDetail(item, returnSection = this.section || 'search') {
      if (!item) return;
      this.selectedTorrent = item;
      this.cinemaSection = 'discover';
      this.detailReturnSection = returnSection === 'detail' ? 'search' : (returnSection || 'search');
      this.setSection('detail');
      if (!this.hasValidMagnet(item) && this.query.trim() && !this.loading) {
        this.resolveSelectedTorrentCandidates(item, { replaceSelected: true });
      } else if (!this.torrentCandidateRows().length && this.query.trim() && !this.loading) {
        this.loadTorrentAlternatives();
      }
      requestAnimationFrame(() => {
        const activeTab = Alpine.store('app')?.activeTab;
        const selector = activeTab === 'torrent_cinema'
          ? '.torrentCinemaPage [data-torrent-detail-panel]'
          : '.torrentClassicPage [data-torrent-detail-panel]';
        document.querySelector(selector)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    closeTorrentDetail() {
      this.setSection(this.detailReturnSection || 'search');
      requestAnimationFrame(() => {
        const target = this.detailReturnSection === 'recommendations'
          ? document.querySelector('.torrentRecCard')
          : (Alpine.store('app')?.activeTab === 'torrent_cinema'
              ? document.getElementById('torrentCinemaSearch')
              : document.getElementById('torrentSearchCard'));
        target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    },

    async openTorrentSeedDetail(seed) {
      if (!seed) return;
      const title = seed.title || seed.label || seed.name || this.torrentSeedQuery || '';
      const type = String(seed.type || seed.media_type || seed.category || '').toLowerCase();
      const category = type === 'tv' || type === 'series' ? 'tv' : (type === 'anime' ? 'anime' : 'movies');
      const item = {
        ...(seed.raw || {}),
        title,
        category,
        source: seed.source || 'tmdb',
        posterUrl: seed.posterUrl || seed.poster_url || seed.coverUrl || seed.image || '',
        overview: seed.overview || seed.description || '',
        tmdbId: seed.tmdbId || seed.tmdb_id || seed.id || null,
        type: category === 'tv' ? 'tv' : (category === 'anime' ? 'anime' : 'movie'),
        year: seed.year || String(seed.release_date || seed.first_air_date || '').slice(0, 4),
        searchQuery: seed.searchQuery || title,
      };
      this.torrentSeedSelected = seed;
      this.torrentSeedQuery = title;
      this.torrentSeedOpen = false;
      this.torrentDetailSeason = '01';
      this.query = this.torrentSearchQueryForMedia(item);
      this.category = category;
      this.source = 'all';
      const incoming = (this.torrentSeedResults || []).map(row => ({
        title: row.title || row.label,
        category: String(row.type || '').toLowerCase() === 'tv' ? 'tv' : 'movies',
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
      this.openTorrentDetail(item, 'search');
      await this.resolveSelectedTorrentCandidates(item, { replaceSelected: true });
    },

    torrentMediaKind(item = this.selectedTorrent || {}) {
      const raw = String(item.type || item.media_type || item.category || '').toLowerCase();
      if (raw.includes('anime')) return 'anime';
      if (raw.includes('tv') || raw.includes('series')) return 'tv';
      return 'movie';
    },

    torrentSearchQueryForMedia(item = this.selectedTorrent || {}) {
      const title = this.torrentCinemaTitle(item).replace(/\s+\(\d{4}\)\s*$/, '').trim();
      const kind = this.torrentMediaKind(item);
      const year = item.year || String(item.release_date || item.first_air_date || '').slice(0, 4);
      if (kind === 'tv' || kind === 'anime') {
        const season = String(this.torrentDetailSeason || item.season || 1).replace(/^s/i, '').padStart(2, '0');
        return `${title} S${season}`.trim();
      }
      return [title, year].filter(Boolean).join(' ');
    },

    async setTorrentDetailSeason(delta) {
      const current = Math.max(1, parseInt(this.torrentDetailSeason || '1', 10) || 1);
      this.torrentDetailSeason = String(Math.max(1, current + Number(delta || 0))).padStart(2, '0');
      this.query = this.torrentSearchQueryForMedia(this.selectedTorrent || {});
      await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
    },

    torrentCandidateScore(item, media = this.selectedTorrent || {}) {
      const title = this.torrentCinemaTitle(media).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const haystack = String(item?.title || '').toLowerCase();
      let score = Number(item?.seeders || 0) * 10 - Number(item?.leechers || 0);
      if (title && haystack.includes(title)) score += 500;
      if (/\b(2160p|4k|uhd)\b/i.test(haystack)) score += 90;
      if (/\b1080p\b/i.test(haystack)) score += 70;
      if (/\b720p\b/i.test(haystack)) score += 35;
      if (/\b(cam|ts|telesync|hdtc)\b/i.test(haystack)) score -= 600;
      const kind = this.torrentMediaKind(media);
      if ((kind === 'tv' || kind === 'anime') && new RegExp(`\\bS${String(this.torrentDetailSeason || '01').padStart(2, '0')}\\b`, 'i').test(haystack)) score += 180;
      if (kind === 'anime' && String(item?.source || '').toLowerCase() === 'nyaa') score += 140;
      return score;
    },

    bestTorrentCandidate(rows, media = this.selectedTorrent || {}) {
      return (rows || [])
        .filter(item => this.hasValidMagnet(item))
        .sort((a, b) => this.torrentCandidateScore(b, media) - this.torrentCandidateScore(a, media))[0] || null;
    },

    async resolveSelectedTorrentCandidates(media = this.selectedTorrent || {}, options = {}) {
      const q = this.torrentSearchQueryForMedia(media);
      if (!q || this.alternativesLoading) return;
      this.query = q;
      this.category = this.normalizeSearchCategory(this.torrentMediaKind(media) === 'movie' ? 'movies' : this.torrentMediaKind(media));
      this.source = 'all';
      this.alternativesLoading = true;
      this.status = `Searching torrent sources for ${q}...`;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, 1);
        const fetched = data.results || [];
        const best = this.bestTorrentCandidate(fetched, media);
        const metadata = {
          mediaTitle: this.torrentCinemaTitle(media),
          posterUrl: this.torrentCinemaPoster(media) || this.torrentCinemaPosterSvg(this.torrentCinemaTitle(media)),
          overview: media.overview || media.description || '',
          tmdbId: media.tmdbId || media.tmdb_id || media.id || '',
          type: this.torrentMediaKind(media),
          year: media.year || String(media.release_date || media.first_air_date || '').slice(0, 4),
        };
        const selected = best ? { ...best, ...metadata, torrentTitle: best.title, title: best.title || metadata.mediaTitle } : { ...media, ...metadata };
        const seen = new Set();
        this.results = [selected, ...fetched, ...(this.results || [])]
          .filter(Boolean)
          .filter(item => {
            const key = this.dlKey(item);
            if (!key || seen.has(key)) return false;
            seen.add(key);
            return true;
          });
        if (options.replaceSelected || !this.hasValidMagnet(this.selectedTorrent)) this.selectedTorrent = selected;
        this.status = best
          ? `Recommended torrent selected: ${best.title || q}`
          : `No seeded torrent found for ${q}. Try another season, source, or result.`;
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
      const profile = this.selectedTorrentProfile();
      return [
        { label: 'Source', value: this.sourceLabel(item.source || '') || 'Unknown' },
        { label: 'Category', value: item.category || 'Torrent' },
        { label: 'Title', value: item.mediaTitle || '' },
        { label: 'Year', value: item.year || String(item.release_date || item.first_air_date || '').slice(0, 4) },
        { label: 'Rating', value: item.rating ? `TMDB ${item.rating}` : '' },
        { label: 'TMDB', value: item.tmdbId || item.tmdb_id || '' },
        { label: 'Size', value: item.size_bytes ? fmtBytes(item.size_bytes) : 'Unknown' },
        { label: 'Seeders', value: item.seeders != null ? String(item.seeders) : 'Unknown' },
        { label: 'Leechers', value: item.leechers != null ? String(item.leechers) : 'Unknown' },
        { label: 'Profile', value: profile?.label || item.category || 'Default' },
      ].filter(row => row.value);
    },

    torrentCandidateRows() {
      const key = this.dlKey(this.selectedTorrent || {});
      return (this.results || [])
        .filter(item => this.dlKey(item) && this.dlKey(item) !== key)
        .slice(0, 5);
    },

    async runCinemaSearch() {
      this.setCinemaSection('discover');
      this.setSection('search');
      this.torrentSeedOpen = false;
      await this.search();
    },

    torrentCinemaReadyItems() {
      const rows = Alpine.store('queue')?.torrentItems || [];
      return rows.filter(item => {
        const status = String(item?.status || '').toLowerCase();
        const lifecycle = String(item?.lifecycle_status || '').toLowerCase();
        const group = String(item?.queue_group || '').toLowerCase();
        return group === 'ready' || ['ready', 'ready_for_review', 'staging_missing'].includes(status) || lifecycle === 'ready_for_review';
      }).slice(0, 8);
    },

    torrentCinemaActiveItems() {
      const rows = Alpine.store('queue')?.torrentItems || [];
      return rows.filter(item => {
        const status = String(item?.status || '').toLowerCase();
        const lifecycle = String(item?.lifecycle_status || '').toLowerCase();
        const group = String(item?.queue_group || '').toLowerCase();
        if (group === 'ready' || ['ready', 'ready_for_review', 'staging_missing', 'moved', 'completed', 'done', 'failed'].includes(status)) return false;
        if (['ready_for_review', 'moved', 'failed'].includes(lifecycle)) return false;
        return true;
      }).slice(0, 8);
    },

    torrentCinemaQueueMeta(item) {
      return [
        item?.category,
        item?.status_label || item?.ui_state_label || item?.status,
        item?.progress != null ? `${Math.round(Number(item.progress || 0))}%` : '',
        item?.size_bytes ? fmtBytes(item.size_bytes) : '',
      ].filter(Boolean).join(' · ');
    },

    openTorrentCinemaQueueItem(item, status = '') {
      Alpine.store('app').showTab('queue');
      window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: 'torrent', id: item?.id || '', status } }));
    },

    torrentCinemaPoster(item) {
      if (!item) return '';
      const direct = item.posterUrl || item.poster_url || item.coverUrl || item.cover_url || item.image || item.thumbnail || item.primary_image || item.primaryImage || '';
      if (direct) return direct;
      const id = item.Id || item.id;
      const tag = item.ImageTags?.Primary || item.PrimaryImageTag || item.primaryImageTag || '';
      if (id && tag) return `/Items/${encodeURIComponent(id)}/Images/Primary?tag=${encodeURIComponent(tag)}`;
      return '';
    },

    torrentCinemaTitle(item) {
      return item?.title || item?.Name || item?.name || item?.seriesName || item?.series_name || item?.label || 'Untitled';
    },

    torrentCinemaSubtitle(item) {
      const type = item?.type || item?.Type || item?.media_type || item?.category || item?.collectionType || '';
      const year = item?.year || item?.ProductionYear || item?.productionYear || String(item?.release_date || item?.first_air_date || '').slice(0, 4);
      const rating = item?.rating ? `TMDB ${item.rating}` : '';
      return [type ? (String(type).toLowerCase() === 'tv' ? 'TV' : String(type).replace(/_/g, ' ')) : '', year, rating].filter(Boolean).join(' · ') || 'PiMedia';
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
      ];
      if (kind === 'anime') return [
        mk('frieren', 'Frieren', 'anime', '2023', 'Fantasy · anime', '#365c71', '#8d5d9d'),
        mk('solo', 'Solo Leveling', 'anime', '2024', 'Action · anime', '#172033', '#6e7cff'),
        mk('jjk', 'Jujutsu Kaisen', 'anime', '2020', 'Popular · anime', '#31204f', '#ca5d72'),
        mk('chainsaw', 'Chainsaw Man', 'anime', '2022', 'Action · anime', '#70312b', '#1a1f28'),
      ];
      return [
        mk('furiosa', 'Furiosa', 'movie', '2024', 'Similar to Mad Max', '#704326', '#10131b'),
        mk('arrival', 'Arrival', 'movie', '2016', 'Because you watched Dune', '#4b6576', '#0c1118'),
        mk('creator', 'The Creator', 'movie', '2023', 'Sci-fi action', '#355d7d', '#6d4b2e'),
        mk('batman', 'The Batman', 'movie', '2022', 'Dark detective pick', '#15191f', '#8a2324'),
      ];
    },

    torrentCinemaPosterSvg(title, a = '#294f7a', b = '#d58442') {
      const text = String(title || 'PiMedia').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360" viewBox="0 0 240 360"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="240" height="360" rx="18" fill="url(#g)"/><circle cx="190" cy="64" r="66" fill="rgba(255,255,255,.16)"/><text x="18" y="306" fill="white" font-family="Arial, sans-serif" font-size="24" font-weight="800">${text}</text></svg>`;
      return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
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
      el.scrollBy({ left: Number(direction || 1) * Math.max(320, Math.floor(el.clientWidth * 0.75)), behavior: 'smooth' });
    },

    torrentCinemaReviewItem() {
      return this.torrentCinemaReadyItems()[0] || this.torrentCinemaActiveItems()[0] || {};
    },

    torrentCinemaReviewTitle() {
      const item = this.torrentCinemaReviewItem();
      const title = item.final_title || item.media_title || item.show_name || item.title || item.name || 'The Bear';
      return String(title).replace(/\bS\d{1,2}E\d{1,2}\b.*$/i, '').replace(/[._]+/g, ' ').trim() || 'The Bear';
    },

    torrentCinemaReviewType() {
      const item = this.torrentCinemaReviewItem();
      const raw = String(item.category || item.dest_type || item.media_type || '').toLowerCase();
      return raw.includes('movie') ? 'Movie' : 'TV';
    },

    torrentCinemaReviewYear() {
      const item = this.torrentCinemaReviewItem();
      return item.year || item.production_year || '2024';
    },

    torrentCinemaReviewSeason() {
      const text = [this.torrentCinemaReviewItem().title, this.torrentCinemaReviewItem().name].filter(Boolean).join(' ');
      const match = text.match(/S(\d{1,2})E\d{1,2}/i);
      return match ? match[1].padStart(2, '0') : '03';
    },

    torrentCinemaReviewEpisode() {
      const text = [this.torrentCinemaReviewItem().title, this.torrentCinemaReviewItem().name].filter(Boolean).join(' ');
      const match = text.match(/S\d{1,2}E(\d{1,2})/i);
      return match ? match[1].padStart(2, '0') : '02';
    },

    torrentCinemaFinalName(item) {
      const source = item || this.torrentCinemaReviewItem();
      const title = this.torrentCinemaReviewTitle();
      const season = this.torrentCinemaReviewSeason();
      const episode = this.torrentCinemaReviewEpisode();
      const ext = String(source.filename || source.name || source.title || '').match(/\.(mkv|mp4|avi|mov)$/i)?.[0] || '.mkv';
      if (this.torrentCinemaReviewType() === 'Movie') return `${title} (${this.torrentCinemaReviewYear()})${ext}`;
      return `${title} S${season}E${episode}${ext}`;
    },

    torrentCinemaReviewPath() {
      const title = this.torrentCinemaReviewTitle();
      const year = this.torrentCinemaReviewYear();
      if (this.torrentCinemaReviewType() === 'Movie') return `/mnt/media/Movies/${title} (${year})/${title} (${year}).mkv`;
      const season = this.torrentCinemaReviewSeason();
      const episode = this.torrentCinemaReviewEpisode();
      return `/mnt/media/TV/${title} (${year})/Season ${season}/${title} S${season}E${episode}.mkv`;
    },

    torrentCinemaSubtitlePath() {
      return this.torrentCinemaReviewPath().replace(/\.(mkv|mp4|avi|mov)$/i, '.srt');
    },

    useTorrentCandidate(item) {
      if (!item) return;
      this.selectedTorrent = item;
      Alpine.store('app').toast(`Selected: ${item.title || 'torrent'}`, 'info', 1800);
    },

    async loadTorrentAlternatives() {
      if (!this.hasValidMagnet(this.selectedTorrent || {}) || String(this.selectedTorrent?.source || '').toLowerCase() === 'tmdb') {
        await this.resolveSelectedTorrentCandidates(this.selectedTorrent || {}, { replaceSelected: true });
        return;
      }
      const q = this.query.trim();
      if (!q || this.alternativesLoading) return;
      this.alternativesLoading = true;
      try {
        const data = await API.torrentSearch(q, this.source, this.category, 1);
        const currentKey = this.dlKey(this.selectedTorrent || {});
        const seen = new Set();
        const rows = [this.selectedTorrent, ...(data.results || []), ...(this.results || [])]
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

    openOfflineOutside() {
      if (!this.offlinePlayer.url) return;
      const a = document.createElement('a');
      a.href = this.offlinePlayer.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.download = this.offlinePlayer.item?.filename || this.offlinePlayer.item?.title || 'offline-video';
      document.body.appendChild(a);
      a.click();
      a.remove();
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
        this.sources = Object.entries(data).map(([name, info]) => ({
          name,
          categories: info.categories || [],
        }));
      } catch { this.sources = []; }
    },

    async _loadRecentlyAdded() {
      try {
        const data = await API.jellyfinRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 10);
      } catch { this.recentlyAdded = []; }
    },

    async _loadRecommendations(refresh = false) {
      this.torrentRecommendationsLoading = true;
      this.torrentRecommendationsStatus = refresh ? 'Refreshing recommendations…' : 'Loading recommendations…';
      try {
        const data = await API.torrentRecommendations(refresh);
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
      }
    },

    async searchTorrentSeeds() {
      const q = this.torrentSeedQuery.trim();
      clearTimeout(this._torrentSeedTimer);
      if (!q || q.length < 2) {
        this.torrentSeedResults = [];
        this.torrentSeedOpen = false;
        this.torrentSeedStatus = '';
        return;
      }
      this.torrentSeedLoading = true;
      this.torrentSeedStatus = 'Searching…';
      try {
        const data = await API.torrentRecommendationSeeds(q, 8);
        this.torrentSeedOpen = false;
        this.torrentSeedResults = data.items || [];
        await new Promise(resolve => Alpine.nextTick(resolve));
        this.torrentSeedOpen = this.torrentSeedResults.length > 0;
        this.torrentSeedStatus = this.torrentSeedResults.length ? `${this.torrentSeedResults.length} found` : 'No matches found';
      } catch (e) {
        this.torrentSeedResults = [];
        this.torrentSeedOpen = false;
        this.torrentSeedStatus = e.message || 'Search unavailable';
      } finally {
        this.torrentSeedLoading = false;
      }
    },

    scheduleTorrentSeedSearch() {
      this.torrentSeedSelected = null;
      clearTimeout(this._torrentSeedTimer);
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
        this.results = data.results || [];
        this.status = this.resultStatus(data);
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
        this.results = this.results.concat(data.results || []);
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
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const profile = this.downloadRules.auto_profile ? this.profileForItem(item) : null;
        await API.torrentDownload(item.magnet, item.title, item.category, profile ? { profile_id: profile.id } : {});
        Alpine.store('app').toast(`Queued: ${item.title}`, 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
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
      return item.info_hash || item.magnet || item.title;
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
      return badges.slice(0, 3);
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
