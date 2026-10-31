function servicesView() {
  return {
    section: 'account', // Account is first for everyone; Server is in the admin group
    mobileSettingsDetail: false,
    mobileAppSwitcherOpen: false,

    // Health
    health: null,
    healthLoading: false,
    helpInfo: null,
    helpLoading: false,

    // Storage
    storage: null,
    storageLoading: false,
    storageCategories: null,
    categoriesLoading: false,

    // Manga sources
    mangaSources: [],
    mangaSourceLoading: false,

    // Navidrome link
    navLinked: false,
    navUrl: '',
    navUser: '',
    navPass: '',
    navLinkLoading: false,
    navUnlinkLoading: false,
    navLinkHint: '',
    navLibraryQuery: '',
    navLibraryLoading: false,
    navLibraryResults: [],
    navLibraryStatus: '',
    navLibraryResultsOpen: false,
    navLibrarySelected: null,
    navLibraryRepairOpenId: '',
    navLibraryRepairTitle: '',
    navLibraryRepairing: {},
    _navLibrarySearchSeq: 0,
    _navLibrarySearchCache: {},
    navCoverIssuesLoading: false,
    navCoverIssues: [],
    navCoverSummary: null,
    navCoverStatus: '',
    navCoverShowIgnored: false,
    navCoverIgnoring: {},
    navCoverRepairOpenId: '',
    navCoverRepairTitle: '',
    navCoverRepairing: {},
    navCoverApplying: {},
    navCoverApplyingChoice: {},
    navCoverManualQuery: {},
    navCoverManualUrl: {},
    navCoverManualCandidates: {},
    navCoverManualSearching: {},
    navCoverManualApplying: {},
    navCoverManualStatus: {},
    navArtworkHistory: [],
    navArtworkHistoryLoading: false,
    navCoverDismissedIssues: {},
    navCoverLastScanKey: '',
    navAlbumNormalizing: {},
    navCoverRefreshing: false,
    _navCoverPollTimer: null,
    navDuplicatesLoading: false,
    navDuplicateGroups: [],
    navDuplicateStatus: '',
    navDuplicatePreviewId: '',
    navDuplicatePreviewUrl: '',
    navDuplicateDeleting: {},
    navDuplicateRepairOpenId: '',
    navDuplicateRepairTitle: '',
    navDuplicateRepairing: {},
    navQuarantineLoading: false,
    navQuarantineItems: [],
    navQuarantineStatus: '',
    navQuarantineDeleting: {},
    navQuarantineEmptying: false,
    confirmOpen: false,
    confirmTitle: '',
    confirmMessage: '',
    confirmTone: '',
    confirmActionLabel: 'Confirm',
    _confirmAction: null,
    settingsActionDialog: { open: false, kind: '', title: '', message: '', label: '', value: '', expected: '', row: null, busy: false, error: '' },

    // Kindle link
    kindleLinked: false,
    kindleEmail: '',
    kindleEmails: [],
    kindleEmailInput: '',
    kindleSenderEmail: '',
    kindleConfigured: false,
    kindleLinkLoading: false,
    kindleUnlinkLoading: false,
    kindleLinkHint: '',

    // E-Readers — Kobo (Send2Ereader browser receiver) state
    ereaderLoading: false,
    appServerUrl: '',
    appQrSvg: '',
    appApkReady: null,
    koboList: [],
    koboReceiverUrl: '',
    koboLanReceiverUrl: '',
    koboPublicEnabled: false,
    koboPublicState: 'missing',
    koboPublicBaseUrl: '',
    koboPublicSecurityMode: '',
    koboPublicAllowedPaths: [],
    koboRemoteMessage: '',
    koboKepubify: false,
    addKoboOpen: false,
    koboCodeInput: '',
    koboNewLabel: '',
    koboNewKepubify: false,
    _busy: {},                // per-device action spinners

    // Admin users
    adminUsers: null,
    adminUsersLoading: false,
    adminUserForm: { username: '', password: '', immich_email: '', admin: false, services: { jellyfin: true, audiobookshelf: true, navidrome: false, workout: true, immich: false } },
    adminUserHint: '',
    adminWorkoutSyncing: false,
    addUserOpen: false,
    activityAdminLoading: false,
    activityMaintenanceLoading: false,
    activityExportLoading: false,
    activityExportText: '',
    activityRestoreText: '',
    activityRestorePreview: null,
    activityRestoreLoading: false,
    activityAuditItems: [],
    activityPrefs: { mode: 'popular_missing', hide_seen: true, genre_mood: '' },
    notificationPrefs: {
      browser_notifications: false,
      downloads_complete: true,
      failed_imports: true,
      books_sent: true,
      nas_warnings: true,
      duplicate_scans: true,
    },
    activitySchedules: {
      enabled: true,
      storage_scan_hours: 24,
      duplicate_scan_hours: 24,
      recommendation_refresh_hours: 6,
      navidrome_scan_hours: 24,
      last_runs: {},
    },

    // Library status
    libraryStatus: null,
    refreshing: false,
    cleanupLoading: false,
    cleanupStatus: '',
    libraryCleanup: { mangaLibrary: [], mangaHistory: [], movies: [] },
    changelogItems: [
      { version: '206', title: 'Subpage hero artwork', detail: 'Watch, Read, Listen, and Queue heroes now show relevant cover art from movies, manga/books, albums, and queue-adjacent recommendations.' },
      { version: '205', title: 'Subpage search result placement', detail: 'Home subpage search results now appear directly below the search bar before the action cards.' },
      { version: '204', title: 'Approved Home subpages', detail: 'Implemented Watch, Read, Listen, and Queue as full in-Home subpages with their own hero, cards, rails, and action panels.' },
      { version: '203', title: 'Home tab workspaces', detail: 'Removed the generic Home actions card, made Watch/Read/Listen/Queue open richer in-Home workspaces, and started Home recommendations earlier.' },
      { version: '202', title: 'Home carousel and hubs', detail: 'The Home hero now swipes and auto-rotates recommendations, Home mode buttons reveal inline hub cards, and torrent category handoff keeps the tab pill aligned.' },
      { version: '201', title: 'Home result handoff', detail: 'Home shortcuts now stay highlighted, and opened search results land on the exact manga, torrent, book, audiobook, music, or file context.' },
      { version: '200', title: 'Inline Home search', detail: 'Home search, recommendations, and media shortcuts now show results on Home first instead of jumping to other tabs.' },
      { version: '199', title: 'Cinematic Home rebuild', detail: 'Rebuilt Home from the approved V2-1 mockup with a media hero, universal search, visual recommendation shelf, and quieter review panels.' },
      { version: '198', title: 'Home visual polish', detail: 'Refined the Home dashboard with softer iOS/macOS-style glass, cleaner search, recommendation cards, and status panels.' },
      { version: '197', title: 'Home dashboard search and recommendations', detail: 'Turned Activity into Home with universal media search, recommendation cards, and the existing review/work panels below.' },
      { version: '196', title: 'Review dashboard and cleanup tools', detail: 'Added Needs Review, final filename previews, source badges, duplicate cleanup, and this changelog.' },
      { version: '195', title: 'Smaller manga reader top button', detail: 'Reduced the floating reader scroll-to-top control and softened its shadow.' },
      { version: '194', title: 'Torrent review improvements', detail: 'Added delete from review, TMDB title/year matching, and canonical movie/episode filenames.' },
      { version: '193', title: 'Manga library sorting', detail: 'Added filters for title, updates only, recently viewed, recently updated, recently added, and A-Z.' },
      { version: '192', title: 'Manga source and reader fixes', detail: 'Improved source matching, cover fallback, duplicate history handling, and reader navigation.' },
    ],

    async lazyInit() {
      const pending = Alpine.store('app').pendingSettingsSection;
      if (pending) {
        Alpine.store('app').pendingSettingsSection = '';
        this.mobileSettingsDetail = window.matchMedia?.('(max-width: 760px)').matches || false;
        await this.switchSection(pending);
      } else {
        await this.loadHealth();
        if (this.desktopSettingsCombined()) await this.loadStorage();
        await this._checkNavLink();
      }
      if (!this._mobileSettingsRouteBound) {
        this._mobileSettingsRouteBound = true;
        window.addEventListener('pimedia:settings-open', event => {
          const section = event.detail?.section || '';
          if (!section) {
            this.mobileSettingsDetail = false;
            Alpine.nextTick(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' }));
            return;
          }
          this.openMobileSettingsSection(section);
        });
      }
      if (!this._adminRefreshBound) {
        this._adminRefreshBound = true;
        window.addEventListener('pimedia:queue-updated', () => {
          if (Alpine.store('app').activeTab === 'settings' && this.section === 'admin') this.loadAdminActivity();
        });
      }
    },

    async loadHealth() {
      this.healthLoading = true;
      try {
        this.health = await API.servicesHealth();
      } catch { this.health = null; }
      finally { this.healthLoading = false; }
    },

    async loadHelp() {
      this.helpLoading = true;
      try {
        this.helpInfo = await API.servicesSetupInfo();
      } catch { this.helpInfo = null; }
      finally { this.helpLoading = false; }
    },

    async loadStorage() {
      this.storageLoading = true;
      try {
        this.storage = await API.servicesStorage();
      } catch { this.storage = null; }
      finally { this.storageLoading = false; }
      await this.loadStorageCategories();
    },

    async loadStorageCategories() {
      this.categoriesLoading = true;
      try {
        this.storageCategories = await API.storageCategories();
      } catch { this.storageCategories = null; }
      finally { this.categoriesLoading = false; }
    },

    async loadLibrary() {
      try {
        this.libraryStatus = this.normalizeLibraryStatus(await API.jellyfinLibraryStatus());
      } catch { this.libraryStatus = null; }
      await this.loadLibraryCleanup();
    },

    cleanupTitleKey(value) {
      return String(value || '')
        .toLowerCase()
        .replace(/\((19|20)\d{2}\)/g, '')
        .replace(/\b(19|20)\d{2}\b/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
    },

    duplicateGroups(rows, titleFn) {
      const grouped = new Map();
      (rows || []).forEach(row => {
        const key = this.cleanupTitleKey(titleFn(row));
        if (!key) return;
        if (!grouped.has(key)) grouped.set(key, []);
        grouped.get(key).push(row);
      });
      return Array.from(grouped.values())
        .filter(items => items.length > 1)
        .map(items => {
          const sorted = items.slice().sort((a, b) => Number(b.last_read_at || b.updated_at || b.created_at || b.completed_at || 0) - Number(a.last_read_at || a.updated_at || a.created_at || a.completed_at || 0));
          return {
            key: this.cleanupTitleKey(titleFn(sorted[0])),
            title: titleFn(sorted[0]) || 'Untitled',
            count: sorted.length,
            keep: sorted[0],
            duplicates: sorted.slice(1),
          };
        });
    },

    torrentDisplayTitle(item) {
      const raw = item?.final_destination_path || item?.destination || item?.title || item?.name || '';
      const folder = String(raw).split('/').filter(Boolean).pop() || raw;
      return String(folder || '').replace(/\s*Season\s+\d+$/i, '').trim();
    },

    async loadLibraryCleanup() {
      this.cleanupLoading = true;
      this.cleanupStatus = 'Checking library duplicates...';
      try {
        const [manga, historyDupes, torrents] = await Promise.allSettled([
          API.mangaLibrary(),
          API.mangaHistoryDuplicates(),
          API.torrentQueue(),
        ]);
        const mangaRows = manga.status === 'fulfilled' ? (manga.value.items || []) : [];
        const queueRows = torrents.status === 'fulfilled'
          ? [...(torrents.value.moved || []), ...(torrents.value.history || [])]
          : [];
        const movieRows = queueRows.filter(item => ['movies', 'movie', 'tv', 'anime'].includes(String(item.category || item.dest_type || '').toLowerCase()) || /\/(Movies|TV)\//i.test(item.final_destination_path || ''));
        this.libraryCleanup = {
          mangaLibrary: this.duplicateGroups(mangaRows, item => item.title),
          mangaHistory: historyDupes.status === 'fulfilled' ? (historyDupes.value.groups || []) : [],
          movies: this.duplicateGroups(movieRows, item => this.torrentDisplayTitle(item)),
        };
        const total = this.cleanupCount();
        this.cleanupStatus = total ? `${total} cleanup group${total === 1 ? '' : 's'} found` : 'No duplicate library entries found';
      } catch (e) {
        this.cleanupStatus = e.message || 'Library cleanup check failed';
      } finally {
        this.cleanupLoading = false;
      }
    },

    cleanupCount() {
      return (this.libraryCleanup.mangaLibrary?.length || 0) + (this.libraryCleanup.mangaHistory?.length || 0) + (this.libraryCleanup.movies?.length || 0);
    },

    cleanupItemMeta(item) {
      return [
        item?.source,
        item?.latest_chapter ? `Latest ${item.latest_chapter}` : '',
        item?.current_chapter ? `Reading ${item.current_chapter}` : '',
        item?.final_destination_path,
        item?.status,
      ].filter(Boolean).join(' · ');
    },

    async removeDuplicateMangaLibrary(item) {
      if (!item?.id) return;
      try {
        await API.mangaUnfollow(item.id);
        Alpine.store('app').toast('Duplicate manga entry removed', 'ok');
        await this.loadLibraryCleanup();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove manga duplicate', 'bad');
      }
    },

    async compactMangaHistory() {
      try {
        const result = await API.mangaHistoryCompact();
        Alpine.store('app').toast(`Compacted ${result.removed || 0} duplicate history row${result.removed === 1 ? '' : 's'}`, 'ok');
        await this.loadLibraryCleanup();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not compact manga history', 'bad');
      }
    },

    async archiveDuplicateMovie(item) {
      if (!item?.id) return;
      try {
        await API.torrentDelete(item.id);
        Alpine.store('app').toast('Duplicate queue history archived', 'ok');
        await this.loadLibraryCleanup();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not archive duplicate history', 'bad');
      }
    },

    async loadMangaSources() {
      this.mangaSourceLoading = true;
      try {
        const data = await API.mangaSources();
        this.mangaSources = data.sources || [];
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Manga source settings unavailable', 'bad');
      } finally {
        this.mangaSourceLoading = false;
      }
    },

    async saveMangaSources() {
      const rows = this.mangaSources.map((src, idx) => ({
        source: src.key,
        enabled: !!src.enabled,
        priority: Number(src.priority || ((idx + 1) * 10)),
      }));
      try {
        const data = await API.mangaSourcesSave(rows);
        this.mangaSources = data.sources || this.mangaSources;
        Alpine.store('app').toast('Manga sources saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save manga sources', 'bad');
      }
    },

    normalizeLibraryStatus(data) {
      const folders = Array.isArray(data?.folders) ? data.folders : [];
      return {
        ...(data || {}),
        folders: folders.map((folder, idx) => {
          const locations = Array.isArray(folder?.Locations) ? folder.Locations : [];
          const name = folder?.Name || folder?.name || 'Library';
          return {
            ...folder,
            Name: name,
            Locations: locations,
            _key: [
              folder?.Id || folder?.ItemId || folder?.Guid || '',
              name,
              locations.join('|'),
              idx,
            ].filter(Boolean).join(':') || `library-folder-${idx}`,
          };
        }),
      };
    },

    get libraryFolders() {
      return this.libraryStatus?.folders || [];
    },

    async refreshLibrary() {
      this.refreshing = true;
      try {
        await API.jellyfinRefresh();
        Alpine.store('app').toast('Jellyfin library refresh triggered', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.refreshing = false;
      }
    },

    // Per-service rescan state — keyed so each icon button can show its own spinner.
    _rescanLoading: {},
    isRescanLoading(key) { return !!this._rescanLoading[key]; },
    async rescanNavidrome() {
      if (this._rescanLoading.navidrome) return;
      this._rescanLoading = { ...this._rescanLoading, navidrome: true };
      try {
        await API.naviRefresh();
        Alpine.store('app').toast('Navidrome scan started', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const m = { ...this._rescanLoading }; delete m.navidrome; this._rescanLoading = m;
      }
    },
    async rescanJellyfin() {
      if (this._rescanLoading.jellyfin) return;
      this._rescanLoading = { ...this._rescanLoading, jellyfin: true };
      try {
        await API.jellyfinRefresh();
        Alpine.store('app').toast('Jellyfin library refresh triggered', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const m = { ...this._rescanLoading }; delete m.jellyfin; this._rescanLoading = m;
      }
    },
    async rescanAudiobookshelf() {
      if (this._rescanLoading.audiobookshelf) return;
      this._rescanLoading = { ...this._rescanLoading, audiobookshelf: true };
      try {
        const result = await API.audiobookshelfRefresh();
        if (!result.ok) throw new Error(result.error || 'Audiobookshelf scan failed');
        Alpine.store('app').toast('Audiobookshelf scan started', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const m = { ...this._rescanLoading }; delete m.audiobookshelf; this._rescanLoading = m;
      }
    },

    async _checkNavLink() {
      try {
        const data = await API.navLinkGet();
        this.navLinked = data.linked || false;
        if (data.nav_user) this.navUser = data.nav_user;
      } catch { this.navLinked = false; }
    },

    async saveNavLink() {
      if (!this.navUser || !this.navPass) {
        Alpine.store('app').toast('Fill in username and password', 'warn');
        return;
      }
      this.navLinkLoading = true;
      this.navLinkHint = 'Saving…';
      try {
        const res = await API.navLinkSet(this.navUser.trim(), this.navPass);
        this.navLinked = true;
        this.navPass = '';
        this.navLinkHint = 'Linked successfully';
        Alpine.store('app').toast('Navidrome linked', 'ok');
      } catch (e) {
        this.navLinkHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.navLinkLoading = false;
      }
    },

    async unlinkNav() {
      if (this.navUnlinkLoading) return;
      this.navUnlinkLoading = true;
      try {
        await API.navLinkDel();
        this.navLinked = false;
        this.navUrl = '';
        this.navUser = '';
        this.navPass = '';
        this.navLinkHint = '';
        Alpine.store('app').toast('Navidrome unlinked', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.navUnlinkLoading = false;
      }
    },

    async searchNavLibrary(refresh = false) {
      const query = (this.navLibraryQuery || '').trim();
      if (!query && !refresh) {
        this.navLibraryStatus = 'Enter a song, artist or album to search';
        this.navLibraryResults = [];
        this.navLibraryResultsOpen = false;
        return;
      }
      const cacheKey = `${query.toLowerCase()}::40`;
      if (!refresh && this._navLibrarySearchCache[cacheKey]) {
        this.navLibraryResults = this._navLibrarySearchCache[cacheKey];
        this.navLibraryResultsOpen = this.navLibraryResults.length > 0;
        this.navLibraryStatus = this.navLibraryResults.length
          ? `${this.navLibraryResults.length} song${this.navLibraryResults.length !== 1 ? 's' : ''} found`
          : 'No songs found';
        return;
      }
      const searchSeq = ++this._navLibrarySearchSeq;
      this.navLibraryLoading = true;
      this.navLibraryStatus = 'Searching library...';
      try {
        const data = await API.musicLibrarySearch(query, 40, refresh);
        if (searchSeq !== this._navLibrarySearchSeq || query !== (this.navLibraryQuery || '').trim()) return;
        const seen = new Set();
        this.navLibraryResults = (data.items || []).filter(item => {
          if (!item?.id || seen.has(item.id)) return false;
          seen.add(item.id);
          return true;
        });
        if (!refresh) this._navLibrarySearchCache[cacheKey] = this.navLibraryResults;
        this.navLibraryResultsOpen = this.navLibraryResults.length > 0;
        if (this.navLibrarySelected && !this.navLibraryResults.some(x => x.id === this.navLibrarySelected.id)) {
          this.navLibrarySelected = null;
          this.navLibraryRepairOpenId = '';
        }
        this.navLibraryStatus = this.navLibraryResults.length
          ? `${this.navLibraryResults.length} song${this.navLibraryResults.length !== 1 ? 's' : ''} found`
          : (data.cache?.has_cache ? 'No songs found' : 'No library index yet. Run Duplicate Scan once, then search again.');
      } catch (e) {
        this.navLibraryStatus = e.message || 'Library search failed';
      } finally {
        if (searchSeq === this._navLibrarySearchSeq) this.navLibraryLoading = false;
      }
    },

    handleNavLibraryQueryInput() {
      this._navLibrarySearchSeq += 1;
      this.navLibraryLoading = false;
      this.navLibraryResults = [];
      this.navLibraryResultsOpen = false;
      if ((this.navLibraryQuery || '').trim()) {
        this.navLibraryStatus = 'Press Search to find matching songs';
      } else {
        this.navLibraryStatus = 'Enter a song, artist or album to search';
      }
    },

    hideNavLibraryResultsSoon() {
      setTimeout(() => {
        this.navLibraryResultsOpen = false;
      }, 120);
    },

    selectLibrarySong(item) {
      if (!item?.id) return;
      this.navLibrarySelected = item;
      this.navLibraryResultsOpen = false;
      this.navLibraryRepairOpenId = '';
      this.navLibraryRepairTitle = item.repairTitle || this.libraryDisplayTitle(item);
    },

    libraryDisplayTitle(item) {
      return this.duplicateDisplayTitle(item);
    },

    librarySubLine(item) {
      return this.duplicateSubLine(item);
    },

    coverIssueTitle(issue) {
      const album = issue?.album || {};
      const item = issue?.item || {};
      if (issue?.kind === 'album' || issue?.kind === 'split_album') {
        const bits = [album.artist, album.album].filter(Boolean);
        return bits.join(' - ') || album.folder || 'Album issue';
      }
      return this.libraryDisplayTitle(item);
    },

    coverIssueSubLine(issue) {
      const variants = issue?.album?.variants?.length ? `variants: ${issue.album.variants.join(' / ')}` : '';
      const parts = [
        issue?.reason,
        (issue?.kind === 'album' || issue?.kind === 'split_album') && issue?.count ? `${issue.count} tracks` : '',
        variants,
        issue?.item?.filename || '',
      ];
      return parts.filter(Boolean).join(' · ');
    },

    coverIssueTone(issue) {
      return issue?.severity === 'bad' ? 'bad' : 'warn';
    },

    async loadCoverIssues(refresh = false) {
      this.navCoverIssuesLoading = true;
      this.navCoverStatus = refresh ? 'Starting artwork scan...' : 'Loading artwork issues...';
      try {
        const data = await API.musicCoverIssues(120, refresh, this.navCoverShowIgnored);
        const scanKey = String(data.scanned_at || data.cache?.cover_issues_scanned_at || '');
        this.navCoverLastScanKey = scanKey;
        this.navCoverIssues = this._filterDismissedCoverIssues(data.items || [], scanKey);
        this.navCoverSummary = data.summary || {};
        this.navCoverRefreshing = !!data.cache?.refreshing;
        const count = Number(this.navCoverIssues.length || 0);
        const ignored = Number(this.navCoverSummary.ignored || 0);
        const scanned = Number(this.navCoverSummary.tracks_scanned || 0);
        const total = Number(this.navCoverSummary.track_total || 0);
        const scope = this.navCoverSummary.partial && total ? ` of ${total}` : '';
        const suffix = this.navCoverRefreshing ? ' · scan running in background' : '';
        this.navCoverStatus = this.navCoverRefreshing && !scanned
          ? `Artwork scan running in background${total ? ` across ${total} tracks` : ''}`
          : count
            ? `${count} artwork issue${count !== 1 ? 's' : ''} found across ${scanned}${scope} tracks${ignored ? ` · ${ignored} ignored` : ''}`
            : `No artwork issues found${scanned ? ` across ${scanned}${scope} tracks` : ''}`;
        this.navCoverStatus += suffix;
        this._scheduleCoverIssuePoll();
        this.loadArtworkHistory(false);
      } catch (e) {
        this.navCoverStatus = e.message || 'Artwork scan failed';
        this.navCoverRefreshing = false;
      } finally {
        this.navCoverIssuesLoading = false;
      }
    },

    async loadArtworkHistory(showLoading = true) {
      if (showLoading) this.navArtworkHistoryLoading = true;
      try {
        const data = await API.musicArtworkHistory(12);
        this.navArtworkHistory = data.items || [];
      } catch {
        if (showLoading) this.navArtworkHistory = [];
      } finally {
        this.navArtworkHistoryLoading = false;
      }
    },

    artworkHistoryLine(row) {
      const message = row?.message || '';
      const bits = [
        message,
        row?.updated && !String(message).toLowerCase().includes('updated') ? `${row.updated} updated` : '',
      ];
      return bits.filter(Boolean).join(' · ');
    },

    artworkHistoryThumb(row) {
      const url = row?.sourceThumbUrl || row?.source || '';
      if (!/^https?:\/\//.test(url)) return '';
      return url.replace(/\/\d+x\d+bb\.(jpg|png)$/i, '/180x180bb.$1');
    },

    artworkHistoryRows(row) {
      const details = Array.isArray(row?.details) ? row.details : [];
      if (details.length) return details.slice(0, 4);
      const items = Array.isArray(row?.items) ? row.items : [];
      return items.slice(0, 4).map(item => ({
        id: item.id,
        filename: item.filename,
        artistAfter: item.artist,
        titleAfter: item.title,
        albumAfter: item.album,
        metadataChanged: false,
        coverChanged: true,
      }));
    },

    artworkHistoryTrackTitle(item) {
      const after = [item?.artistAfter, item?.titleAfter].filter(Boolean).join(' - ');
      return after || item?.filename || 'Updated track';
    },

    artworkHistoryChangeLine(item) {
      const changes = [];
      if (item?.titleBefore && item?.titleAfter && item.titleBefore !== item.titleAfter) {
        changes.push(`Title: ${item.titleBefore} -> ${item.titleAfter}`);
      }
      if (item?.albumBefore && item?.albumAfter && item.albumBefore !== item.albumAfter) {
        changes.push(`Album: ${item.albumBefore} -> ${item.albumAfter}`);
      } else if (!item?.albumBefore && item?.albumAfter) {
        changes.push(`Album added: ${item.albumAfter}`);
      }
      const cover = item?.coverAfter || {};
      if (cover.width && cover.height) changes.push(`Cover: ${cover.width}x${cover.height}`);
      else if (item?.coverChanged) changes.push('Cover updated');
      return changes.join(' · ') || item?.filename || '';
    },

    _filterDismissedCoverIssues(items, scanKey = '') {
      const dismissed = { ...(this.navCoverDismissedIssues || {}) };
      const now = Date.now();
      const ttlMs = 15 * 60 * 1000;
      let changed = false;
      for (const [id, dismissedAt] of Object.entries(dismissed)) {
        const legacyAt = Number(dismissedAt || 0);
        const value = typeof dismissedAt === 'object' ? dismissedAt : { at: Number.isFinite(legacyAt) && legacyAt > 0 ? legacyAt : now, scanKey: dismissedAt };
        const at = Number(value.at || 0);
        if (at && now - at > ttlMs) {
          delete dismissed[id];
          changed = true;
        }
      }
      if (changed) this.navCoverDismissedIssues = dismissed;
      return (items || []).filter(issue => {
        const id = issue?.id;
        return !(id && dismissed[id]);
      });
    },

    _dismissCoverIssue(issue) {
      const id = issue?.id || issue;
      if (!id) return;
      this.navCoverDismissedIssues = {
        ...(this.navCoverDismissedIssues || {}),
        [id]: { at: Date.now(), scanKey: this.navCoverLastScanKey || 'current' },
      };
      this.navCoverIssues = (this.navCoverIssues || []).filter(row => row.id !== id);
    },

    _scheduleCoverIssuePoll() {
      if (this._navCoverPollTimer) {
        clearTimeout(this._navCoverPollTimer);
        this._navCoverPollTimer = null;
      }
      if (!this.navCoverRefreshing) return;
      this._navCoverPollTimer = setTimeout(() => {
        this._navCoverPollTimer = null;
        if (Alpine.store('app').activeTab !== 'settings' || this.section !== 'navidrome') return;
        this.loadCoverIssues(false);
      }, 15000);
    },

    toggleCoverIgnoredFilter() {
      this.navCoverShowIgnored = !this.navCoverShowIgnored;
      this.loadCoverIssues(false);
    },

    coverIssuePrimaryLabel(issue) {
      if (issue?.kind === 'split_album') return 'Merge';
      if (this.coverIssueIsMixedCover(issue)) return 'Pick Cover';
      return 'Repair';
    },

    coverIssuePrimaryDisabled(issue) {
      if (issue?.kind === 'split_album') return !!this.navAlbumNormalizing[issue.id];
      if (this.coverIssueIsMixedCover(issue)) return !(issue?.coverChoices || []).length || !!this.navCoverApplying[issue.id];
      return !issue?.item?.repairSupported;
    },

    runCoverIssuePrimary(issue) {
      if (issue?.kind === 'split_album') return this.normalizeCoverAlbum(issue);
      if (this.coverIssueIsMixedCover(issue)) return this.openCoverIssueRepair(issue);
      return this.repairCoverIssue(issue);
    },

    coverIssueIsMixedCover(issue) {
      return String(issue?.id || '').includes(':mixed-covers') || String(issue?.reason || '').toLowerCase().includes('different embedded covers');
    },

    openCoverIssueRepair(issue) {
      if (!issue?.id) return;
      const opening = this.navCoverRepairOpenId !== issue.id;
      this.navCoverRepairOpenId = opening ? issue.id : '';
      const item = issue.item || {};
      this.navCoverRepairTitle = item.repairTitle || this.libraryDisplayTitle(item);
      if (opening) {
        const defaultQuery = this.coverIssueManualDefaultQuery(issue);
        if (!this.navCoverManualQuery[issue.id]) {
          this.navCoverManualQuery = { ...this.navCoverManualQuery, [issue.id]: defaultQuery };
        }
        if (!this.navCoverManualUrl[issue.id]) {
          this.navCoverManualUrl = { ...this.navCoverManualUrl, [issue.id]: '' };
        }
      }
    },

    repairCoverIssue(issue) {
      const item = issue?.item;
      if (!item?.id) return;
      this.openCoverIssueRepair(issue);
    },

    coverChoicePreviewUrl(choice) {
      if (choice?.thumbDataUrl) return choice.thumbDataUrl;
      if (choice?.hash) return API.musicLibraryCoverCacheUrl(choice.hash, choice?.item?.id || '');
      return choice?.item?.id ? API.musicLibraryCoverUrl(choice.item.id) : '';
    },

    coverChoiceApplying(issue, choice) {
      if (!issue?.id) return false;
      return !!this.navCoverApplying[issue.id] && this.navCoverApplyingChoice[issue.id] === (choice?.hash || choice?.item?.id || '');
    },

    coverIssueManualDefaultQuery(issue) {
      const album = issue?.album || {};
      const item = issue?.item || {};
      const albumQuery = [album.artist, album.album].filter(Boolean).join(' ');
      return albumQuery || item.repairTitle || this.libraryDisplayTitle(item) || '';
    },

    coverIssueManualTargetIds(issue) {
      const ids = Array.isArray(issue?.targetFileIds) ? issue.targetFileIds : [];
      if (ids.length) return ids.filter(Boolean);
      return issue?.item?.id ? [issue.item.id] : [];
    },

    manualCoverApplyKey(issue, candidate) {
      return `${issue?.id || ''}:${candidate?.id || candidate?.imageUrl || candidate || ''}`;
    },

    manualCoverTitleHint(issue, candidate = {}) {
      if (issue?.kind !== 'track') return '';
      const repairTitle = (this.navCoverRepairTitle || '').trim();
      if (repairTitle && repairTitle !== this.coverIssueManualDefaultQuery(issue)) return repairTitle;
      const query = (this.navCoverManualQuery[issue?.id] || '').trim();
      if (issue?.kind === 'track' && /\s[-–—]\s/.test(query)) return query;
      if (candidate?.artist && candidate?.trackTitle) return `${candidate.artist} - ${candidate.trackTitle}`;
      return '';
    },

    manualCoverAlbumHint(issue, candidate = {}) {
      const query = (this.navCoverManualQuery[issue?.id] || '').trim();
      if (candidate?.album) return candidate.album;
      if ((issue?.kind === 'album' || issue?.kind === 'split_album') && query) return query;
      return issue?.album?.album || '';
    },

    _keepManualArtworkFeedback(issue, key) {
      const refresh = () => {
        this.loadArtworkHistory(false);
        this.loadCoverIssues(false);
      };
      setTimeout(refresh, 3500);
      setTimeout(refresh, 9000);
      setTimeout(() => {
        refresh();
        const next = { ...this.navCoverManualApplying };
        delete next[key];
        this.navCoverManualApplying = next;
        if (issue?.id) {
          this.navCoverManualStatus = {
            ...this.navCoverManualStatus,
            [issue.id]: 'Artwork update requested. Check Recent Artwork Updates for the result.',
          };
        }
      }, 16000);
    },

    async searchManualCoverIssue(issue) {
      if (!issue?.id) return;
      const query = (this.navCoverManualQuery[issue.id] || this.coverIssueManualDefaultQuery(issue)).trim();
      if (!query) {
        Alpine.store('app').toast('Enter an artist, song, or album to search', 'warn');
        return;
      }
      this.navCoverManualSearching = { ...this.navCoverManualSearching, [issue.id]: true };
      this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Searching artwork options...' };
      try {
        const data = await API.musicArtworkSearch(query, 8);
        this.navCoverManualCandidates = { ...this.navCoverManualCandidates, [issue.id]: data.items || [] };
        this.navCoverManualStatus = {
          ...this.navCoverManualStatus,
          [issue.id]: (data.items || []).length ? `${(data.items || []).length} cover option${(data.items || []).length === 1 ? '' : 's'} found` : 'No cover options found. Try an album name or paste an image URL.',
        };
      } catch (e) {
        this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: e.message || 'Artwork search failed' };
      } finally {
        const next = { ...this.navCoverManualSearching };
        delete next[issue.id];
        this.navCoverManualSearching = next;
      }
    },

    async applyManualCoverIssue(issue, imageUrl, applyKey = '', candidate = {}) {
      const targetIds = this.coverIssueManualTargetIds(issue);
      if (!issue?.id || !imageUrl || !targetIds.length) return;
      const key = applyKey || this.manualCoverApplyKey(issue, imageUrl);
      this.navCoverManualApplying = { ...this.navCoverManualApplying, [key]: true };
      this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Applying artwork...' };
      try {
        const result = await API.musicArtworkApply({
          image_url: imageUrl,
          target_file_ids: targetIds,
          album: issue.album || {},
          apply_scope: issue.kind || '',
          title_hint: this.manualCoverTitleHint(issue, candidate),
          album_hint: this.manualCoverAlbumHint(issue, candidate),
        });
        if (result.queued) {
          Alpine.store('app').toast('Artwork update started', 'ok');
          this.navCoverStatus = 'Manual artwork update is running in the background';
          this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Artwork and metadata update is running. Recent Artwork Updates will show the result.' };
          this._keepManualArtworkFeedback(issue, key);
          return;
        }
        Alpine.store('app').toast(`Applied artwork to ${result.updated || 0} track${Number(result.updated || 0) === 1 ? '' : 's'}`, 'ok');
        this.navCoverStatus = result.navidromeScanRequested
          ? 'Manual artwork applied; Navidrome scan requested'
          : 'Manual artwork applied; trigger a Navidrome scan if the old cover remains visible';
        this.navCoverRepairOpenId = '';
        this._dismissCoverIssue(issue);
        await this.loadCoverIssues(false);
        await this.loadArtworkHistory(false);
        this._dismissCoverIssue(issue);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not apply artwork', 'bad');
        this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: e.message || 'Could not apply artwork' };
      } finally {
        if (this.navCoverManualApplying[key] && this.navCoverManualStatus[issue.id]?.includes('running')) return;
        const next = { ...this.navCoverManualApplying };
        delete next[key];
        this.navCoverManualApplying = next;
      }
    },

    applyManualCoverUrl(issue) {
      const url = (this.navCoverManualUrl[issue?.id] || '').trim();
      if (!url) {
        Alpine.store('app').toast('Paste a direct image URL first', 'warn');
        return;
      }
      return this.applyManualCoverIssue(issue, url, `${issue.id}:manual-url`);
    },

    async repairCoverIssueInline(issue) {
      const item = issue?.item;
      if (!issue?.id || !item?.id) return;
      const title = (this.navCoverRepairTitle || '').trim();
      if (!title) {
        Alpine.store('app').toast('Enter a clean title first', 'warn');
        return;
      }
      this.navCoverRepairing = { ...this.navCoverRepairing, [issue.id]: true };
      this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Automatic repair is checking tags and artwork...' };
      try {
        const result = await API.musicLibraryRepair(item.id, { title });
        this._applyLibraryRepairResult(item.id, this._optimisticLibraryRepairItem(item, title), title);
        let finalState = result;
        if (result.queued) {
          Alpine.store('app').toast('Automatic repair started', 'ok');
          finalState = await this._waitForLibraryRepair(item.id, title);
        } else {
          this._applyLibraryRepairResult(item.id, result, title);
        }
        const repairResult = finalState?.result || finalState || {};
        if (repairResult.coverArtAvailable === false) {
          this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Automatic repair could not find cover art. Search options below or paste a direct image URL.' };
          this.navCoverRepairOpenId = issue.id;
          return;
        }
        this.navCoverRepairOpenId = '';
        await this.loadCoverIssues(false);
        await this.loadArtworkHistory(false);
        this._dismissCoverIssue(issue);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Repair failed', 'bad');
        this.navCoverManualStatus = { ...this.navCoverManualStatus, [issue.id]: 'Automatic repair failed. Search options below or paste a direct image URL.' };
        this.navCoverRepairOpenId = issue.id;
      } finally {
        const next = { ...this.navCoverRepairing };
        delete next[issue.id];
        this.navCoverRepairing = next;
      }
    },

    async applyCoverChoice(issue, choice) {
      const sourceId = choice?.item?.id;
      const targetIds = Array.isArray(issue?.targetFileIds) ? issue.targetFileIds : [];
      if (!issue?.id || !sourceId || !targetIds.length) return;
      this.navCoverApplying = { ...this.navCoverApplying, [issue.id]: true };
      this.navCoverApplyingChoice = { ...this.navCoverApplyingChoice, [issue.id]: choice?.hash || sourceId };
      try {
        const result = await API.musicAlbumCover({
          source_file_id: sourceId,
          target_file_ids: targetIds,
        });
        Alpine.store('app').toast(`Applied cover to ${result.updated || 0} track${Number(result.updated || 0) === 1 ? '' : 's'}`, 'ok');
        this.navCoverRepairOpenId = '';
        this.navCoverStatus = result.navidromeScanRequested
          ? 'Album cover updated; Navidrome scan requested'
          : 'Album cover updated; trigger a Navidrome scan if the old cover remains visible';
        this._dismissCoverIssue(issue);
        await this.loadCoverIssues(false);
        await this.loadArtworkHistory(false);
        this._dismissCoverIssue(issue);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not apply album cover', 'bad');
      } finally {
        const next = { ...this.navCoverApplying };
        delete next[issue.id];
        this.navCoverApplying = next;
        const nextChoice = { ...this.navCoverApplyingChoice };
        delete nextChoice[issue.id];
        this.navCoverApplyingChoice = nextChoice;
      }
    },

    async normalizeCoverAlbum(issue) {
      const album = issue?.album || {};
      const variants = Array.isArray(album.variants) ? album.variants : [];
      const targetAlbum = album.targetAlbum || album.album || variants[0] || '';
      if (!issue?.id || !album.artist || !targetAlbum || variants.length < 2) return;
      this.navAlbumNormalizing = { ...this.navAlbumNormalizing, [issue.id]: true };
      try {
        const result = await API.musicAlbumNormalize({
          artist: album.artist,
          variants,
          target_album: targetAlbum,
        });
        Alpine.store('app').toast(`Merged ${result.updated || 0} track${Number(result.updated || 0) === 1 ? '' : 's'} into one album`, 'ok');
        this.navCoverStatus = result.navidromeScanRequested
          ? 'Album tags updated; Navidrome scan requested'
          : 'Album tags updated; trigger a Navidrome scan if the album is still split';
        this._dismissCoverIssue(issue);
        await this.loadCoverIssues(false);
        this._dismissCoverIssue(issue);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not merge album tags', 'bad');
      } finally {
        const next = { ...this.navAlbumNormalizing };
        delete next[issue.id];
        this.navAlbumNormalizing = next;
      }
    },

    async ignoreCoverIssue(issue, ignored = true) {
      if (!issue?.id) return;
      this.navCoverIgnoring = { ...this.navCoverIgnoring, [issue.id]: true };
      try {
        await API.musicCoverIssueIgnore(issue.id, ignored);
        if (ignored && !this.navCoverShowIgnored) {
          this.navCoverIssues = this.navCoverIssues.filter(row => row.id !== issue.id);
        } else {
          this.navCoverIssues = this.navCoverIssues.map(row => row.id === issue.id ? { ...row, ignored } : row);
        }
        Alpine.store('app').toast(ignored ? 'Artwork issue ignored' : 'Artwork issue restored', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not update artwork issue', 'bad');
      } finally {
        const next = { ...this.navCoverIgnoring };
        delete next[issue.id];
        this.navCoverIgnoring = next;
      }
    },

    previewLibraryFile(item) {
      if (!item?.id) return;
      const key = `library:${item.id}`;
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === key) {
        player.close();
        return;
      }
      const queue = (this.navLibraryResults || [])
        .filter(row => row?.id)
        .map(row => ({
          key: `library:${row.id}`,
          id: row.id,
          title: this.libraryDisplayTitle(row),
          sub: this.librarySubLine(row),
          streamUrl: API.musicLibraryPreviewUrl(row.id),
          provider: 'local',
        }));
      player?.play({
        key,
        id: item.id,
        title: this.libraryDisplayTitle(item),
        sub: this.librarySubLine(item),
        streamUrl: API.musicLibraryPreviewUrl(item.id),
        provider: 'local',
      }, queue);
    },

    libraryPreviewState(item) {
      const player = Alpine.store('previewPlayer');
      if (!item?.id || player?.openKey !== `library:${item.id}`) return 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    openLibraryRepair(item) {
      if (!item?.id) return;
      this.navLibraryRepairOpenId = this.navLibraryRepairOpenId === item.id ? '' : item.id;
      this.navLibraryRepairTitle = item.repairTitle || this.libraryDisplayTitle(item);
    },

    _repairTitleParts(title) {
      const clean = String(title || '').trim();
      for (const sep of [' - ', ' – ', ' — ']) {
        if (clean.includes(sep)) {
          const [artist, ...rest] = clean.split(sep);
          const track = rest.join(sep).trim();
          if (artist.trim() && track) return { artist: artist.trim(), title: track };
        }
      }
      return { artist: '', title: clean };
    },

    _optimisticLibraryRepairItem(item, title) {
      const parts = this._repairTitleParts(title);
      return {
        ...item,
        artist: parts.artist || item.artist || '',
        title: parts.title || item.title || title,
        repairTitle: title,
      };
    },

    _applyLibraryRepairResult(oldId, result, fallbackTitle = '') {
      if (!oldId || !result) return;
      const optimistic = fallbackTitle ? this._optimisticLibraryRepairItem({ id: oldId }, fallbackTitle) : {};
      const nextItem = {
        ...optimistic,
        ...result,
        id: result.id || oldId,
        old_id: result.old_id || oldId,
        repairTitle: result.repairTitle || fallbackTitle || result.title || '',
      };
      const matches = row => row?.id === oldId || row?.id === nextItem.id || row?.old_id === oldId;
      this.navLibraryResults = (this.navLibraryResults || []).map(row => matches(row) ? { ...row, ...nextItem } : row);
      if (!this.navLibraryResults.some(matches)) this.navLibraryResults = [nextItem, ...(this.navLibraryResults || [])];
      if (this.navLibrarySelected && matches(this.navLibrarySelected)) {
        this.navLibrarySelected = { ...this.navLibrarySelected, ...nextItem };
      }
      this._navLibrarySearchCache = {};
    },

    async _waitForLibraryRepair(fileId, title) {
      let idleCount = 0;
      for (let attempt = 0; attempt < 36; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, attempt < 3 ? 1200 : 2500));
        const state = await API.musicLibraryRepairStatus(fileId);
        const status = String(state?.status || '').toLowerCase();
        if (status === 'done') {
          this._applyLibraryRepairResult(fileId, state.result || {}, title);
          this.navLibraryStatus = 'Metadata updated; Navidrome scan requested';
          return state;
        }
        if (status === 'failed') {
          throw new Error(state?.error || 'Repair failed');
        }
        if (status === 'idle') {
          idleCount += 1;
          if (idleCount >= 3) {
            this.navLibraryStatus = 'Repair status is no longer active; refreshing the library view';
            return { status: 'unknown' };
          }
        } else {
          idleCount = 0;
        }
      }
      this.navLibraryStatus = 'Repair is still running in the background; refresh artwork issues in a moment';
      return null;
    },

    async repairLibraryFile(item) {
      if (!item?.id) return;
      const title = (this.navLibraryRepairTitle || '').trim();
      if (!title) {
        Alpine.store('app').toast('Enter a clean title first', 'warn');
        return;
      }
      this.navLibraryRepairing = { ...this.navLibraryRepairing, [item.id]: true };
      try {
        const result = await API.musicLibraryRepair(item.id, { title });
        this._applyLibraryRepairResult(item.id, this._optimisticLibraryRepairItem(item, title), title);
        this.navLibraryRepairOpenId = '';
        if (result.queued) {
          Alpine.store('app').toast('Repair running; updating this row when it finishes', 'ok');
          this.navLibraryStatus = 'Refreshing tags and artwork...';
          await this._waitForLibraryRepair(item.id, title);
          Alpine.store('app').toast('Metadata updated; Navidrome scan requested', 'ok');
        } else {
          this._applyLibraryRepairResult(item.id, result, title);
          Alpine.store('app').toast('Library file repaired', 'ok');
        }
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Repair failed', 'bad');
      } finally {
        const next = { ...this.navLibraryRepairing };
        delete next[item.id];
        this.navLibraryRepairing = next;
      }
    },

    duplicateItems(group) {
      const items = Array.isArray(group?.visibleItems) ? group.visibleItems : group?.items;
      return Array.isArray(items) ? items.filter(item => item && item.id) : [];
    },

    duplicateGroupCount(group) {
      return this.duplicateItems(group).length || Number(group?.count || 0) || 0;
    },

    async loadNavDuplicates(refresh = false) {
      this.navDuplicatesLoading = true;
      this.navDuplicateStatus = refresh ? 'Scanning music library...' : 'Loading cached duplicate scan...';
      try {
        const data = await API.musicDuplicates(80, refresh, !refresh);
        this.navDuplicateGroups = (data.groups || [])
          .map(group => {
            const seen = new Set();
            const visibleItems = (Array.isArray(group.items) ? group.items : [])
              .filter(item => {
                if (!item?.id || seen.has(item.id)) return false;
                seen.add(item.id);
                return true;
              });
            return {
              ...group,
              items: visibleItems,
              visibleItems,
              count: visibleItems.length,
            };
          })
          .filter(group => group.visibleItems.length >= 2);
        const cache = data.cache || {};
        const cacheAge = cache.age_seconds !== null && cache.age_seconds !== undefined
          ? ` · scanned ${this._relativeAge(cache.age_seconds)} ago`
          : '';
        const refreshing = cache.refreshing ? ' · indexing in background' : '';
        this.navDuplicateStatus = this.navDuplicateGroups.length
          ? `${this.navDuplicateGroups.length} duplicate group${this.navDuplicateGroups.length !== 1 ? 's' : ''}${cacheAge}${refreshing}`
          : (cache.has_cache ? `No duplicates found${cacheAge}${refreshing}` : `No duplicate scan yet${refreshing || '. Press Scan to index the music library.'}`);
      } catch (e) {
        this.navDuplicateStatus = e.message || 'Duplicate scan failed';
      } finally {
        this.navDuplicatesLoading = false;
      }
    },

    _relativeAge(seconds) {
      const n = Number(seconds || 0);
      if (n < 60) return `${Math.max(0, Math.round(n))}s`;
      if (n < 3600) return `${Math.round(n / 60)}m`;
      if (n < 86400) return `${Math.round(n / 3600)}h`;
      return `${Math.round(n / 86400)}d`;
    },

    fmtWhen(ts) {
      const n = Number(ts || 0);
      if (!n) return '';
      return `${this._relativeAge(Math.max(0, Date.now() / 1000 - n))} ago`;
    },

    previewDuplicate(item) {
      if (!item?.id) return;
      const key = `duplicate:${item.id}`;
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === key) {
        player.close();
        return;
      }
      const queue = this.navDuplicateGroups
        .flatMap(group => group.visibleItems || group.items || [])
        .filter(dup => dup?.id)
        .map(dup => ({
          key: `duplicate:${dup.id}`,
          id: dup.id,
          title: this.duplicateDisplayTitle(dup),
          sub: this.duplicateSubLine(dup),
          streamUrl: API.musicDuplicatePreviewUrl(dup.id),
          provider: 'local',
        }));
      player?.play({
        key,
        id: item.id,
        title: this.duplicateDisplayTitle(item),
        sub: this.duplicateSubLine(item),
        streamUrl: API.musicDuplicatePreviewUrl(item.id),
        provider: 'local',
      }, queue);
      this.navDuplicatePreviewId = item.id;
    },

    async quarantineDuplicate(item) {
      if (!item?.id) return;
      const keep = item.recommendedKeep ? ' This copy is currently marked as the best one to keep.' : '';
      this.openConfirm({
        title: 'Quarantine Song',
        message: `Move "${item.filename}" to duplicate quarantine?${keep}`,
        actionLabel: 'Quarantine',
        tone: 'warn',
        onConfirm: () => this._quarantineDuplicateConfirmed(item),
      });
    },

    async _quarantineDuplicateConfirmed(item) {
      this.navDuplicateDeleting = { ...this.navDuplicateDeleting, [item.id]: true };
      try {
        if (Alpine.store('previewPlayer')?.openKey === `duplicate:${item.id}`) Alpine.store('previewPlayer')?.close();
        await API.musicDuplicateQuarantine(item.id);
        this.removeDuplicateFromGroups(item.id);
        Alpine.store('app').toast('Duplicate moved to quarantine', 'ok');
        if (this.isAdmin) this.loadNavQuarantine();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not move duplicate', 'bad');
      } finally {
        const next = { ...this.navDuplicateDeleting };
        delete next[item.id];
        this.navDuplicateDeleting = next;
      }
    },

    removeDuplicateFromGroups(fileId) {
      const groups = [];
      for (const group of this.navDuplicateGroups || []) {
        const items = this.duplicateItems(group).filter(item => item.id !== fileId);
        if (items.length >= 2) groups.push({ ...group, items, visibleItems: items, count: items.length });
      }
      this.navDuplicateGroups = groups;
      this.navDuplicateStatus = groups.length
        ? `${groups.length} duplicate group${groups.length !== 1 ? 's' : ''}`
        : 'No duplicates found in current scan';
    },

    duplicateDisplayTitle(item) {
      const artist = (item?.artist || '').trim();
      const title = (item?.title || '').trim();
      if (artist && title) return `${artist} - ${title}`;
      return title || item?.filename || 'Duplicate track';
    },

    duplicateSubLine(item) {
      return [
        item?.filename,
        item?.album,
        item?.folder,
        item?.size ? fmtBytes(item.size) : '',
      ].filter(Boolean).join(' · ');
    },

    duplicateKeepReason(group, item) {
      const items = this.duplicateItems(group);
      if (!item?.recommendedKeep) {
        const best = items.find(row => row.recommendedKeep);
        return best ? `Suggested duplicate. Best copy appears to be ${best.filename || best.title}.` : 'Review this copy against the others before quarantining.';
      }
      const reasons = [];
      const maxSize = Math.max(...items.map(row => Number(row.size || 0)), 0);
      if (Number(item.size || 0) >= maxSize && maxSize > 0) reasons.push('largest file');
      if (item.album) reasons.push('album metadata');
      if (item.folder && !['na', 'unknown'].includes(String(item.folder).toLowerCase())) reasons.push('organised folder');
      return `Suggested keep${reasons.length ? `: ${reasons.join(', ')}` : ' based on metadata and file quality'}.`;
    },

    duplicatePreviewState(item) {
      const player = Alpine.store('previewPlayer');
      if (!item?.id || player?.openKey !== `duplicate:${item.id}`) return 'idle';
      if (player.loading) return 'loading';
      return player.playing ? 'playing' : 'paused';
    },

    openDuplicateRepair(item) {
      if (!item?.id) return;
      this.navDuplicateRepairOpenId = this.navDuplicateRepairOpenId === item.id ? '' : item.id;
      this.navDuplicateRepairTitle = item.repairTitle || this.duplicateDisplayTitle(item);
    },

    async repairDuplicate(item) {
      if (!item?.id) return;
      const title = (this.navDuplicateRepairTitle || '').trim();
      if (!title) {
        Alpine.store('app').toast('Enter a clean title first', 'warn');
        return;
      }
      this.navDuplicateRepairing = { ...this.navDuplicateRepairing, [item.id]: true };
      try {
        const result = await API.musicDuplicateRepair(item.id, { title });
        Alpine.store('app').toast(result.queued ? 'Repair queued in background' : 'Metadata repair complete', 'ok');
        this.navDuplicateRepairOpenId = '';
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Repair failed', 'bad');
      } finally {
        const next = { ...this.navDuplicateRepairing };
        delete next[item.id];
        this.navDuplicateRepairing = next;
      }
    },

    async loadNavQuarantine() {
      if (!this.isAdmin) return;
      this.navQuarantineLoading = true;
      this.navQuarantineStatus = 'Loading quarantine...';
      try {
        const data = await API.musicQuarantine();
        this.navQuarantineItems = data.items || [];
        this.navQuarantineStatus = this.navQuarantineItems.length
          ? `${this.navQuarantineItems.length} quarantined song${this.navQuarantineItems.length !== 1 ? 's' : ''}`
          : 'Quarantine is empty';
      } catch (e) {
        this.navQuarantineStatus = e.message || 'Could not load quarantine';
      } finally {
        this.navQuarantineLoading = false;
      }
    },

    quarantineDisplayTitle(item) {
      return this.duplicateDisplayTitle(item);
    },

    quarantineSubLine(item) {
      return [
        item?.filename,
        item?.folder,
        item?.album,
        item?.size ? fmtBytes(item.size) : '',
      ].filter(Boolean).join(' · ');
    },

    async deleteQuarantineItem(item) {
      if (!item?.id) return;
      this.openConfirm({
        title: 'Delete Quarantined Song',
        message: `Permanently delete "${item.filename}" from quarantine?`,
        actionLabel: 'Delete',
        tone: 'bad',
        onConfirm: () => this._deleteQuarantineItemConfirmed(item),
      });
    },

    async _deleteQuarantineItemConfirmed(item) {
      this.navQuarantineDeleting = { ...this.navQuarantineDeleting, [item.id]: true };
      try {
        await API.musicQuarantineDelete(item.id);
        Alpine.store('app').toast('Quarantined song deleted', 'ok');
        await this.loadNavQuarantine();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Delete failed', 'bad');
      } finally {
        const next = { ...this.navQuarantineDeleting };
        delete next[item.id];
        this.navQuarantineDeleting = next;
      }
    },

    async emptyNavQuarantine() {
      this.openConfirm({
        title: 'Empty Quarantine',
        message: 'Permanently delete every song in duplicate quarantine?',
        actionLabel: 'Delete All',
        tone: 'bad',
        onConfirm: () => this._emptyNavQuarantineConfirmed(),
      });
    },

    async _emptyNavQuarantineConfirmed() {
      this.navQuarantineEmptying = true;
      try {
        const result = await API.musicQuarantineEmpty();
        Alpine.store('app').toast(`Deleted ${result.deleted || 0} quarantined song${result.deleted === 1 ? '' : 's'}`, 'ok');
        await this.loadNavQuarantine();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Delete failed', 'bad');
      } finally {
        this.navQuarantineEmptying = false;
      }
    },

    async openConfirm({ title, message, actionLabel = 'Confirm', tone = '', onConfirm }) {
      // Uses the shared glass confirm dialog; 'bad' tone is destructive.
      const ok = await Alpine.store('app').confirm({
        title: title || 'Are you sure?',
        message: message || '',
        confirmLabel: actionLabel,
        tone: tone === 'bad' ? 'danger' : 'primary',
      });
      if (ok && typeof onConfirm === 'function') await onConfirm();
    },

    closeConfirm() {
      this.confirmOpen = false;
      this._confirmAction = null;
    },

    notifyEReadersChanged() {
      window.dispatchEvent(new CustomEvent('pimedia:ereaders-changed'));
    },

    async runConfirm() {
      const action = this._confirmAction;
      this.closeConfirm();
      if (typeof action === 'function') await action();
    },

    async _checkKindleLink() {
      try {
        const data = await API.kindleLinkGet();
        this.kindleEmails = Array.isArray(data.kindle_emails) ? data.kindle_emails : [];
        if (!this.kindleEmails.length && data.kindle_email) {
          this.kindleEmails = [{ email: data.kindle_email }];
        }
        this.kindleLinked = this.kindleEmails.length > 0;
        this.kindleEmail = data.kindle_email || this.kindleEmails[0]?.email || '';
        this.kindleSenderEmail = data.sender_email || '';
        this.kindleConfigured = data.configured || false;
      } catch {
        this.kindleLinked = false;
        this.kindleEmails = [];
        this.kindleEmail = '';
        this.kindleConfigured = false;
      }
    },

    async saveKindleLink() {
      const addr = (this.kindleEmailInput || '').trim().toLowerCase();
      if (!addr) {
        Alpine.store('app').toast('Enter your Kindle address', 'warn');
        return;
      }
      this.kindleLinkLoading = true;
      this.kindleLinkHint = 'Saving…';
      try {
        const res = await API.kindleLinkSet(addr);
        this.kindleEmails = Array.isArray(res.kindle_emails) ? res.kindle_emails : [{ email: res.kindle_email || addr }];
        this.kindleLinked = this.kindleEmails.length > 0;
        this.kindleEmail = res.kindle_email || this.kindleEmails[0]?.email || addr;
        this.kindleEmailInput = '';
        this.kindleLinkHint = 'Linked successfully';
        this.notifyEReadersChanged();
        Alpine.store('app').toast('Kindle linked', 'ok');
      } catch (e) {
        this.kindleLinkHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.kindleLinkLoading = false;
      }
    },

    async unlinkKindle(email = '') {
      if (this.kindleUnlinkLoading) return;
      this.kindleUnlinkLoading = true;
      try {
        const res = await API.kindleLinkDel(email);
        this.kindleEmails = Array.isArray(res.kindle_emails) ? res.kindle_emails : [];
        this.kindleLinked = this.kindleEmails.length > 0;
        this.kindleEmail = res.kindle_email || this.kindleEmails[0]?.email || '';
        this.kindleEmailInput = '';
        this.kindleLinkHint = '';
        this.notifyEReadersChanged();
        Alpine.store('app').toast(email ? 'Kindle address removed' : 'Kindle unlinked', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.kindleUnlinkLoading = false;
      }
    },

    svcStatusClass(svc) {
      if (!svc) return 'pill bad';
      return svc.ok ? 'pill ok' : 'pill bad';
    },

    svcStatusText(svc) {
      if (!svc) return 'unknown';
      if (svc.error) return svc.error;
      return svc.ok ? `ok (${svc.status})` : `error (${svc.status})`;
    },

    storageBar(s) {
      return s ? s.used_pct : 0;
    },

    storageBarClass(s) {
      if (!s) return '';
      if (s.used_pct > 90) return 'bad';
      if (s.used_pct > 75) return 'warn';
      return 'ok';
    },

    // Category breakdown helpers
    catPct(cat) {
      const disk = this.storageCategories?.disk;
      if (!cat || !disk?.used_bytes) return 0;
      return Math.max(0, Math.min(100,
        (cat.size_bytes || 0) / disk.used_bytes * 100
      ));
    },

    storageCacheText() {
      const cache = this.storageCategories?.cache;
      if (!cache?.cached_at) return '';
      const age = this._relativeAge(cache.age_seconds || 0);
      if (cache.refreshing) return `Cached ${age} ago · refreshing in background`;
      if (cache.stale) return `Cached ${age} ago · refresh queued`;
      return `Cached ${age} ago`;
    },

    async refreshStorageCategories() {
      this.categoriesLoading = true;
      try {
        this.storageCategories = await API.storageCategoriesRefresh();
      } catch { /* keep prior data on failure */ }
      finally { this.categoriesLoading = false; }
    },

    async switchSection(s) {
      this.section = s;
      if (s === 'health') {
        await this.loadHealth();
        if (this.desktopSettingsCombined()) await this.loadStorage();
      }
      if (s === 'storage') await this.loadStorage();
      if (s === 'library') await this.loadLibrary();
      if (s === 'manga') await this.loadMangaSources();
      if (s === 'navidrome') {
        await this._checkNavLink();
        if (!this.navLibraryStatus) this.navLibraryStatus = 'Enter a song, artist or album to search';
        if (!this.navDuplicateGroups.length && !this.navDuplicateStatus) this.loadNavDuplicates(false);
        if (this.isAdmin && !this.navQuarantineItems.length && !this.navQuarantineStatus) this.loadNavQuarantine();
        if (!this.navCoverIssues.length && !this.navCoverStatus) this.loadCoverIssues(false);
        if (!this.navArtworkHistory.length) this.loadArtworkHistory(false);
      }
      if (s === 'ereaders') await this.loadEReaders();
      if (s === 'users') await this.loadAdminUsers();
      if (s === 'admin') await this.loadAdminActivity();
      if (s === 'help') await this.loadHelp();
      if (s === 'apps') await this.loadAppsSection();
    },

    // Settings → Phone & tablet apps: one QR code with this server's address.
    // Homeport (Android) scans it to connect; a phone camera opens PiMedia in
    // the browser, where iPhone and iPad can add it to the home screen.
    inHomeport() {
      return /Homeport\//.test(navigator.userAgent || '');
    },

    appAddressIsLocalOnly() {
      try { return /^(localhost|127\.|\[?::1\]?$)/.test(new URL(this.appServerUrl).hostname); } catch (_) { return true; }
    },

    phonePlatform() {
      const ua = navigator.userAgent || '';
      if (/android/i.test(ua)) return 'android';
      if (/iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
      return 'desktop';
    },

    isHomeScreenApp() {
      return window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
    },

    async loadAppsSection() {
      if (!this.appServerUrl) this.appServerUrl = window.location.origin;
      if (!window.qrcode) {
        await new Promise((resolve, reject) => {
          const el = document.createElement('script');
          el.src = '/vendor/qrcode-generator-2.0.4.js';
          el.onload = resolve;
          el.onerror = reject;
          document.head.appendChild(el);
        }).catch(() => null);
      }
      this.renderAppQr();
      if (this.appApkReady === null) {
        try {
          const r = await fetch('/downloads/homeport.apk', { method: 'HEAD', cache: 'no-store' });
          this.appApkReady = r.ok;
        } catch (_) {
          this.appApkReady = false;
        }
      }
    },

    renderAppQr() {
      if (!window.qrcode) { this.appQrSvg = ''; return; }
      let url = String(this.appServerUrl || '').trim();
      try { url = new URL(/^https?:\/\//i.test(url) ? url : 'http://' + url).origin; } catch (_) { this.appQrSvg = ''; return; }
      const qr = window.qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      this.appQrSvg = qr.createSvgTag({ cellSize: 6, margin: 3, scalable: true, alt: 'QR code for ' + url });
    },

    switchHomeportServer() {
      // Back to Homeport's own connect screen (Android serves the app from https://localhost).
      window.location.href = 'https://localhost/?switch=1';
    },

    desktopSettingsCombined() {
      return window.matchMedia?.('(min-width: 761px)')?.matches || window.innerWidth > 760;
    },

    async openMobileSettingsSection(section) {
      this.mobileSettingsDetail = true;
      await this.switchSection(section);
      Alpine.nextTick(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' }));
    },

    mobileSettingsTitle() {
      return {
        account: 'Account',
        apps: 'Apps',
        ereaders: 'Kindle & Kobo',
        health: 'Server',
        storage: 'Storage',
        library: 'Media sources',
        manga: 'Media sources',
        navidrome: 'Media sources',
        help: 'Help',
        users: 'Users',
        admin: 'Admin',
        env: 'Environment',
        updates: 'Updates',
      }[this.section] || 'Settings';
    },

    mobileVisitApp(tab) {
      this.mobileAppSwitcherOpen = false;
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab === 'settings') return;
      Alpine.store('app')?.showTab?.(tab);
    },

    get username() { return Alpine.store('app').user?.username || Alpine.store('app').user?.sub || ''; },
    get role() { return Alpine.store('app').role || ''; },
    get isAdmin() { return !!Alpine.store('app').isAdmin; },

    helpServices() {
      return Array.isArray(this.helpInfo?.services) ? this.helpInfo.services : [];
    },
    helpServiceUrl(svc) {
      if (!svc?.configured_url) return 'Not configured yet';
      return svc.configured_url;
    },
    helpTailscaleUrl(svc) {
      return svc?.tailscale_example || '';
    },
    copyHelpText(text, label = 'Copied') {
      if (!text) return;
      navigator.clipboard?.writeText(text)
        .then(() => Alpine.store('app').toast(label, 'ok'))
        .catch(() => Alpine.store('app').toast(text, 'info', 6000));
    },

    async loadAdminActivity() {
      if (!this.isAdmin) return;
      this.activityAdminLoading = true;
      try {
        const [prefs, notifications, schedules, audit] = await Promise.allSettled([
          API.recommendationPreferences(),
          API.notificationPreferences(),
          API.automationSchedules(),
          API.activityAudit(80),
        ]);
        if (prefs.status === 'fulfilled') this.activityPrefs = prefs.value;
        if (notifications.status === 'fulfilled') {
          this.notificationPrefs = notifications.value;
          Alpine.store('app').browserNotifications = !!notifications.value.browser_notifications && Alpine.store('app').notificationPermission !== 'denied';
          try { localStorage.setItem('hl_browser_notifications', Alpine.store('app').browserNotifications ? '1' : '0'); } catch {}
        }
        if (schedules.status === 'fulfilled') this.activitySchedules = schedules.value;
        if (audit.status === 'fulfilled') this.activityAuditItems = audit.value.items || [];
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Admin controls failed to load', 'bad');
      } finally {
        this.activityAdminLoading = false;
      }
    },

    async saveActivityPrefs() {
      try {
        this.activityPrefs = await API.recommendationPreferencesSave(this.activityPrefs);
        Alpine.store('app').toast('Recommendation tuning saved', 'ok');
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async saveNotificationPrefs() {
      try {
        if (this.notificationPrefs.browser_notifications) {
          this.notificationPrefs.browser_notifications = await Alpine.store('app').setBrowserNotificationsPreference(true);
        } else {
          await Alpine.store('app').setBrowserNotificationsPreference(false);
        }
        this.notificationPrefs = await API.notificationPreferencesSave(this.notificationPrefs);
        Alpine.store('app').browserNotifications = !!this.notificationPrefs.browser_notifications && Alpine.store('app').notificationPermission !== 'denied';
        Alpine.store('app').toast('Notification preferences saved', 'ok');
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async saveActivitySchedules() {
      if (!this.isAdmin) return;
      this.activityAdminLoading = true;
      try {
        this.activitySchedules = await API.automationSchedulesSave(this.activitySchedules);
        Alpine.store('app').toast('Automation schedules saved', 'ok');
        await this.loadAdminActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.activityAdminLoading = false; }
    },

    async runActivityMaintenance(action) {
      if (!this.isAdmin || this.activityMaintenanceLoading) return;
      this.activityMaintenanceLoading = true;
      try {
        const result = await API.activityMaintenanceRun(action);
        Alpine.store('app').toast(result.message || 'Maintenance started', 'ok');
        await this.loadAdminActivity();
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Maintenance failed', 'bad');
      } finally {
        this.activityMaintenanceLoading = false;
      }
    },

    async loadActivityExport() {
      this.activityExportLoading = true;
      try {
        const data = await API.settingsExport();
        this.activityExportText = JSON.stringify(data, null, 2);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.activityExportLoading = false; }
    },

    async copyActivityExport() {
      if (!this.activityExportText) await this.loadActivityExport();
      try {
        await navigator.clipboard.writeText(this.activityExportText);
        Alpine.store('app').toast('Export copied', 'ok');
      } catch { Alpine.store('app').toast('Could not copy export', 'bad'); }
    },

    async previewActivityRestore() {
      this.activityRestoreLoading = true;
      try {
        const payload = JSON.parse(this.activityRestoreText || '{}');
        this.activityRestorePreview = await API.settingsRestorePreview(payload);
      } catch (e) {
        this.activityRestorePreview = null;
        Alpine.store('app').toast(e.message || 'Restore preview failed', 'bad');
      } finally {
        this.activityRestoreLoading = false;
      }
    },

    async applyActivityRestore() {
      if (!this.activityRestorePreview?.can_apply || this.activityRestoreLoading) return;
      this.activityRestoreLoading = true;
      try {
        const payload = JSON.parse(this.activityRestoreText || '{}');
        const result = await API.settingsRestoreApply(payload);
        Alpine.store('app').toast(`Restored ${result.applied?.length || 0} area${result.applied?.length === 1 ? '' : 's'}`, 'ok');
        await this.loadAdminActivity();
        window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Restore failed', 'bad');
      } finally {
        this.activityRestoreLoading = false;
      }
    },

    notificationRows() {
      return [
        { key: 'browser_notifications', title: 'PWA notifications', text: 'Show background alerts for completed downloads, review items, and failed imports.' },
        { key: 'downloads_complete', title: 'Downloads complete', text: 'Show quiet notices when downloads or imports finish.' },
        { key: 'failed_imports', title: 'Failed imports', text: 'Show import and beets failures in Home.' },
        { key: 'books_sent', title: 'Books sent', text: 'Show Kindle and Kobo send activity.' },
        { key: 'nas_warnings', title: 'NAS warnings', text: 'Warn when storage is low or the media mount is unavailable.' },
        { key: 'duplicate_scans', title: 'Duplicate scans', text: 'Show duplicate cleanup findings and stuck scan warnings.' },
      ];
    },

    auditWhen(ts) {
      const value = Number(ts || 0);
      if (!value) return '';
      return new Date(value * 1000).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    },

    // ── E-Readers (Kindle email + Kobo browser receiver) ────────────────
    async loadEReaders() {
      this.ereaderLoading = true;
      try {
        await Promise.all([this._checkKindleLink(), this.loadKobo()]);
      } finally {
        this.ereaderLoading = false;
      }
    },

    // Kobo (Send2Ereader browser receiver)
    async loadKobo() {
      try {
        const data = await API.koboDevices();
        this.koboList = Array.isArray(data.devices) ? data.devices : [];
        this.koboReceiverUrl = data.receiver_url || '';
        this.koboLanReceiverUrl = data.lan_receiver_url || data.receiver_url || '';
        this.koboPublicEnabled = !!data.public_enabled;
        this.koboPublicState = data.public_state || (data.public_enabled ? 'ok' : 'missing');
        this.koboPublicBaseUrl = data.public_base_url || '';
        this.koboPublicSecurityMode = data.public_security_mode || '';
        this.koboPublicAllowedPaths = Array.isArray(data.public_allowed_paths) ? data.public_allowed_paths : [];
        this.koboRemoteMessage = data.remote_message || '';
        this.koboKepubify = !!data.kepubify_available;
      } catch {
        this.koboList = [];
      }
    },
    deviceBusy(d) { return !!this._busy[d.id]; },
    _setBusy(id, on) {
      const m = { ...this._busy };
      if (on) m[id] = true; else delete m[id];
      this._busy = m;
    },
    koboStateLabel(d) { return d.online ? 'Online' : 'Offline'; },
    koboStateClass(d) { return d.online ? 'ok' : ''; },
    fmtDeliveryWhen(ts) {
      if (!ts) return '';
      return new Date(ts * 1000).toLocaleString();
    },

    toggleAddKobo() { this.addKoboOpen = !this.addKoboOpen; },
    koboPreferredReceiverUrl() {
      return this.koboPublicEnabled && this.koboReceiverUrl ? this.koboReceiverUrl : (this.koboLanReceiverUrl || this.koboReceiverUrl || '');
    },
    async pairKobo() {
      const code = (this.koboCodeInput || '').trim().toUpperCase();
      if (!code) { Alpine.store('app').toast('Enter the code shown on your Kobo', 'warn'); return; }
      try {
        const res = await API.koboPair({ code, label: this.koboNewLabel || 'Kobo', kepubify: this.koboNewKepubify });
        this.koboList = res.devices || this.koboList;
        this.koboCodeInput = ''; this.koboNewLabel = ''; this.koboNewKepubify = false; this.addKoboOpen = false;
        this.notifyEReadersChanged();
        Alpine.store('app').toast('Kobo paired', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad', 6000);
      }
    },
    renameKobo(d) {
      this.openSettingsActionDialog('rename-kobo', d);
    },
    async toggleKoboKepubify(d) {
      try {
        const res = await API.koboDeviceUpdate(d.id, { kepubify: !d.kepubify });
        this.koboList = res.devices || this.koboList;
        this.notifyEReadersChanged();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async testKobo(d) {
      this._setBusy(d.id, true);
      try {
        const res = await API.koboDeviceTest(d.id);
        Alpine.store('app').toast(res.message, res.online ? 'ok' : 'warn', 6000);
        await this.loadKobo();
        this.notifyEReadersChanged();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this._setBusy(d.id, false);
      }
    },
    removeKobo(d) {
      this.openSettingsActionDialog('remove-kobo', d);
    },
    openSettingsActionDialog(kind, row = {}) {
      const configs = {
        'rename-kobo': { title: 'Rename Kobo', message: 'Choose the name shown throughout PiMedia.', label: 'Device name', value: row.label || 'Kobo' },
        'remove-kobo': { title: 'Remove Kobo?', message: `${row.label || 'This Kobo'} can be paired again later. Pending book files are not deleted.`, label: '', value: '' },
        'change-password': { title: `Change ${row.username}'s password`, message: 'Use at least 10 characters with mixed case and a number.', label: 'New password', value: '' },
        'delete-user': { title: `Delete ${row.username}?`, message: 'Their linked service accounts will be removed. Media files are never deleted.', label: `Type ${row.username} to confirm`, value: '', expected: row.username },
      };
      this.settingsActionDialog = { open: true, kind, row, busy: false, error: '', expected: '', ...(configs[kind] || {}) };
      Alpine.nextTick(() => document.querySelector('.settingsActionDialog input')?.focus());
    },
    closeSettingsActionDialog() {
      if (this.settingsActionDialog.busy) return;
      this.settingsActionDialog = { open: false, kind: '', title: '', message: '', label: '', value: '', expected: '', row: null, busy: false, error: '' };
    },
    async submitSettingsActionDialog() {
      const dialog = this.settingsActionDialog;
      const row = dialog.row || {};
      const value = String(dialog.value || '').trim();
      if (dialog.expected && value !== dialog.expected) {
        this.settingsActionDialog.error = `Type ${dialog.expected} exactly to continue.`;
        return;
      }
      if (dialog.label && !value) {
        this.settingsActionDialog.error = 'This field is required.';
        return;
      }
      this.settingsActionDialog.busy = true;
      try {
        if (dialog.kind === 'rename-kobo') {
          const res = await API.koboDeviceUpdate(row.id, { label: value });
          this.koboList = res.devices || this.koboList;
          this.notifyEReadersChanged();
          Alpine.store('app').toast('Kobo renamed', 'ok');
        } else if (dialog.kind === 'remove-kobo') {
          this._setBusy(row.id, true);
          const res = await API.koboDeviceRemove(row.id);
          this.koboList = res.devices || [];
          this.notifyEReadersChanged();
          Alpine.store('app').toast('Kobo removed', 'ok');
        } else if (dialog.kind === 'change-password') {
          const res = await API.adminUserPassword(row.username, value);
          Alpine.store('app').toast(res.success ? 'Password updated' : 'Password updated with service warnings', res.success ? 'ok' : 'warn');
          await this.loadAdminUsers();
        } else if (dialog.kind === 'delete-user') {
          const res = await API.adminUserDelete(row.username, value);
          Alpine.store('app').toast(res.success ? 'User deleted' : 'Deleted with service warnings', res.success ? 'ok' : 'warn');
          await this.loadAdminUsers();
        }
        this.settingsActionDialog = { open: false, kind: '', title: '', message: '', label: '', value: '', expected: '', row: null, busy: false, error: '' };
      } catch (e) {
        this.settingsActionDialog.busy = false;
        this.settingsActionDialog.error = e.message || 'The change could not be saved.';
      } finally {
        if (dialog.kind === 'remove-kobo') this._setBusy(row.id, false);
      }
    },
    copyReceiverUrl() {
      try { navigator.clipboard?.writeText(this.koboPreferredReceiverUrl()); Alpine.store('app').toast('Kobo receiver URL copied', 'ok'); }
      catch { /* clipboard unavailable */ }
    },
    koboRemoteClass() {
      return this.koboPublicEnabled ? 'ok' : (this.koboPublicState === 'invalid' ? 'bad' : '');
    },
    async loadAdminUsers() {
      if (!this.isAdmin) return;
      this.adminUsersLoading = true;
      try {
        this.adminUsers = await API.adminUsers();
        this.syncAdminUserServices();
      } catch (e) {
        this.adminUserHint = e.message || 'Could not load users';
      } finally {
        this.adminUsersLoading = false;
      }
    },
    get userRows() {
      return Array.isArray(this.adminUsers?.users) ? this.adminUsers.users : [];
    },
    get userSummary() {
      const rows = this.userRows;
      const caps = this.adminUsers?.capabilities || {};
      const configured = ['jellyfin', 'audiobookshelf', 'navidrome', 'workout', 'immich'].filter(k => caps[k]?.supported).length;
      return {
        total: rows.length,
        admins: rows.filter(r => r.is_admin).length,
        disabled: rows.filter(r => r.enabled === false).length,
        services: configured,
      };
    },
    get navidromeNote() {
      return this.adminUsers?.capabilities?.navidrome?.note || '';
    },
    get navidromeAvailable() {
      return this.adminUsers?.capabilities?.navidrome?.configured !== false;
    },
    get navidromeMode() {
      const n = this.adminUsers?.capabilities?.navidrome || {};
      if (n.supported) return 'admin API';
      if (n.configured) return 'link-only';
      return 'unavailable';
    },
    serviceStatusText(svc) {
      if (!svc) return 'unknown';
      if (svc.unsupported) return 'unsupported';
      if (svc.enabled === false) return 'disabled';
      if (svc.ok === false) return svc.message || 'missing';
      return 'ok';
    },
    // Compact, real Navidrome badge — linked / not linked / unavailable.
    navBadge(row) {
      const n = row?.services?.navidrome || {};
      const label = n.label || (n.linked ? 'linked' : 'not linked');
      return { label: 'Navidrome ' + label, cls: n.ok ? 'ok' : (n.state === 'unavailable' ? 'muted' : '') };
    },
    svcBadge(row, key, name) {
      const svc = row?.services?.[key] || {};
      const txt = this.serviceStatusText(svc);
      return { label: name + ' ' + txt, cls: txt === 'ok' ? 'ok' : (txt === 'unsupported' || txt === 'unavailable' ? 'muted' : 'bad') };
    },
    userInitial(row) {
      return ((row.display_name || row.username || '?').trim()[0] || '?').toUpperCase();
    },
    // Three-dot actions menu (one open at a time).
    _menuOpen: '',
    toggleMenu(row) { this._menuOpen = this._menuOpen === row.username ? '' : row.username; },
    isMenuOpen(row) { return this._menuOpen === row.username; },
    closeMenus() { this._menuOpen = ''; },
    toggleAddUser() { this.addUserOpen = !this.addUserOpen; this.adminUserHint = ''; },
    syncAdminUserServices() {
      const caps = this.adminUsers?.capabilities || {};
      this.adminUserForm.services = {
        jellyfin: !!caps.jellyfin?.supported,
        audiobookshelf: !!caps.audiobookshelf?.supported,
        navidrome: !!caps.navidrome?.supported,
        workout: !!caps.workout?.supported,
        immich: !!caps.immich?.supported,
      };
    },
    async createAdminUser() {
      if (!this.isAdmin) return;
      this.adminUserHint = 'Creating…';
      try {
        const res = await API.adminUserCreate(this.adminUserForm);
        this.adminUserHint = res.success ? 'Created in all supported services' : 'Created with service warnings';
        this.adminUserForm = { username: '', password: '', immich_email: '', admin: false, services: { ...this.adminUserForm.services } };
        this.addUserOpen = false;
        await this.loadAdminUsers();
        Alpine.store('app').toast(this.adminUserHint, res.success ? 'ok' : 'warn');
      } catch (e) {
        this.adminUserHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      }
    },
    async syncWorkoutUsers() {
      if (!this.isAdmin || this.adminWorkoutSyncing) return;
      this.closeMenus();
      this.adminWorkoutSyncing = true;
      this.adminUserHint = 'Syncing Workout access…';
      try {
        const result = await API.adminWorkoutSync();
        this.adminUserHint = `${result.created || 0} Workout account${result.created === 1 ? '' : 's'} added; ${result.existing || 0} already ready.`;
        Alpine.store('app').toast(this.adminUserHint, 'ok', 5500);
        await this.loadAdminUsers();
      } catch (e) {
        this.adminUserHint = e.message || 'Could not sync Workout access';
        Alpine.store('app').toast(this.adminUserHint, 'bad');
      } finally {
        this.adminWorkoutSyncing = false;
      }
    },
    changeAdminPassword(row) {
      this.closeMenus();
      this.openSettingsActionDialog('change-password', row);
    },
    async setAdminUserEnabled(row, enabled) {
      this.closeMenus();
      try {
        const res = await API.adminUserEnabled(row.username, enabled);
        Alpine.store('app').toast(res.success ? (enabled ? 'User enabled' : 'User disabled') : 'Updated with service warnings', res.success ? 'ok' : 'warn');
        await this.loadAdminUsers();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async setUserMediaRoot(row, enabled) {
      this.closeMenus();
      try {
        await API.adminUserPreferences(row.username, { files_media_root_enabled: !!enabled });
        Alpine.store('app').toast(enabled ? 'Media tab enabled for user' : 'Media tab hidden for user', 'ok');
        await this.loadAdminUsers();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    deleteAdminUser(row) {
      this.closeMenus();
      if (row.username === this.username) {
        Alpine.store('app').toast('You cannot delete your own account', 'warn');
        return;
      }
      this.openSettingsActionDialog('delete-user', row);
    },
  };
}
