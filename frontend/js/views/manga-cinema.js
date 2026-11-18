function mangaCinemaView() {
  const view = mangaView();
  const baseSetSection = view.setSection;
  const baseSetReaderMode = view.setReaderMode;
  const baseSetReaderScale = view.setReaderScale;
  const baseBackToChapterList = view.backToChapterList;
  const baseOpenOfflineRecord = view.openOfflineRecord;
  const baseCloseReader = view.closeReader;
  return {
    ...view,
    section: 'dashboard',
    // Latest chapter per series the person has already seen in Updates, so
    // the sidebar badge only counts new arrivals and clears once looked at.
    mangaUpdatesSeen: (() => { try { return JSON.parse(localStorage.getItem('hl_manga_updates_seen') || '{}') || {}; } catch { return {}; } })(),
	    readerMode: ['scroll', 'paged'].includes(localStorage.getItem('hl_manga_reader_mode')) ? localStorage.getItem('hl_manga_reader_mode') : 'scroll',
	    readerWide: localStorage.getItem('hl_manga_cinema_reader_wide') === '1',
	    readerPagedLayout: localStorage.getItem('hl_manga_reader_paged_layout') === 'double' ? 'double' : 'single',
	    readerDirection: localStorage.getItem('hl_manga_reader_direction') === 'rtl' ? 'rtl' : 'ltr',
	    readerSpreadOffset: localStorage.getItem('hl_manga_reader_spread_offset') === '1',
	    readerAnimation: localStorage.getItem('hl_manga_reader_animation') !== '0',
	    readerMargin: Math.max(0, Math.min(40, Number.parseInt(localStorage.getItem('hl_manga_reader_margin') || '0', 10) || 0)),
	    readerScrollAmount: Math.max(25, Math.min(100, Number.parseInt(localStorage.getItem('hl_manga_reader_scroll_amount') || '50', 10) || 50)),
	    readerSmoothScroll: localStorage.getItem('hl_manga_reader_smooth_scroll') === '1',
	    readerProgressPosition: ['left', 'top', 'right', 'bottom', 'off'].includes(localStorage.getItem('hl_manga_reader_progress_position')) ? localStorage.getItem('hl_manga_reader_progress_position') : 'left',
	    readerControlsTap: localStorage.getItem('hl_manga_reader_controls_tap') === 'double' ? 'double' : 'single',
	    readerHeaderVisible: localStorage.getItem('hl_manga_reader_header_visible') !== '0',
	    readerMenuVisible: localStorage.getItem('hl_manga_reader_menu_visible') !== '0',
	    readerHeaderSticky: localStorage.getItem('hl_manga_reader_header_sticky') !== '0',
	    readerSwipeEnabled: localStorage.getItem('hl_manga_reader_swipe_enabled') !== '0',
	    readerShowTips: localStorage.getItem('hl_manga_reader_show_tips') !== '0',
	    readerImageFit: ['width', 'height', 'both', 'none'].includes(localStorage.getItem('hl_manga_reader_image_fit')) ? localStorage.getItem('hl_manga_reader_image_fit') : (localStorage.getItem('hl_manga_reader_image_fit') === 'natural' ? 'none' : 'width'),
	    readerStretchSmall: localStorage.getItem('hl_manga_reader_stretch_small') === '1',
	    readerLimitWidth: localStorage.getItem('hl_manga_reader_limit_width') === '1',
	    readerLimitHeight: localStorage.getItem('hl_manga_reader_limit_height') === '1',
	    readerMaxWidth: Math.max(200, Math.min(4000, Number.parseInt(localStorage.getItem('hl_manga_reader_max_width') || '1200', 10) || 1200)),
	    readerMaxHeight: Math.max(200, Math.min(4000, Number.parseInt(localStorage.getItem('hl_manga_reader_max_height') || '1200', 10) || 1200)),
	    readerGrayscale: localStorage.getItem('hl_manga_reader_grayscale') === '1',
	    readerDim: Math.max(0, Math.min(80, Number.parseInt(localStorage.getItem('hl_manga_reader_dim') || '0', 10) || 0)),
	    readerZoom: Math.max(0.5, Math.min(3, Number.parseFloat(localStorage.getItem('hl_manga_reader_zoom') || '1') || 1)),
	    readerControlsVisible: true,
	    readerLoadedPages: {},
	    readerSlow: false,
	    mangaSourceRows: [],
	    mangaSourcesLoading: false,
	    mangaSourceMenuOpen: false,
	    mangaSourcePrefTick: 0,
	    _mangaSourcesFor: '',
	    _sourceChapterLists: {},
	    readerOverlay: '',
	    readerSettingsTab: 'layout',
	    readerChapterSearch: '',
	    readerLanguage: '',
	    readerPageDrawerMode: 'all',
	    readerBookmarks: [],
	    readerReportType: 'loading',
	    readerReportDetail: '',
	    readerReportSubmitting: false,
	    readerImageErrors: {},
	    readerRetryTokens: {},
	    readerFullscreen: false,
	    _readerTouchStart: null,
	    _readerLastTapAt: 0,
	    _readerScrollProgressAt: 0,
	    _seriesCache: {},
	    _chapterPageCache: {},
	    _readerWarmToken: 0,
	    _readerWarmTimer: 0,
	    mangaLibraryHighlightChapter: '',
	    _seriesLoadSeq: 0,
	    _mangaCinemaCarouselEdges: {},
	    _mangaCinemaCarouselDrag: null,
	    _mangaCinemaSuppressUntil: 0,
	    _mangaCinemaRemoveWindowDrag: null,
	    _sectionHistory: [],
	    _sectionForward: [],
	    _suppressSectionHistory: false,
	    mangaMobileAppSwitcherOpen: false,
	    mangaDesktopAppSwitcherOpen: false,
	    mangaDesktopTopSearchOpen: false,
	    mangaDesktopSelectionContext: 'library',
	    mangaMobileLibraryFilter: 'following',
	    mangaMobileOfflineFilter: 'all',
	    mangaMobileOfflineBusyKey: '',
	    mangaMobileOfflineStatus: '',
	    mangaMobileReaderMoreOpen: false,
	    mangaMobileReaderDetailsReturn: false,
	    _mangaReaderLeavingViaBack: false,

	    async lazyInit() {
      this.restoreReaderPrefs();
      this.restoreCinemaReaderPrefs();
      this.bindReaderDeviceScale();
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleCinemaSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleCinemaHomeOpen(event.detail || {}));
        window.addEventListener('pimedia:app-back', (event) => this.handleMangaCinemaBack(event));
        this.consumePendingHomeOpen();
      }
      if (!this._readerKeysBound) {
        this._readerKeysBound = true;
        window.addEventListener('keydown', (event) => this.handleCinemaReaderKey(event));
      }
      if (!this._readerFullscreenBound) {
        this._readerFullscreenBound = true;
        document.addEventListener('fullscreenchange', () => {
          this.readerFullscreen = !!document.fullscreenElement;
        });
      }
      if (Alpine.store('app')?.offlineMode) {
        await this.initOffline();
        this.section = 'offline';
      } else {
        // Keep the mobile shell interactive while local storage and remote
        // providers warm in the background. Recommendations use a small fast
        // provider set immediately instead of waiting behind the library.
        // Recommendations have their own provider/cache path and should never
        // wait for a full library/source refresh before Discover can paint.
        this.loadRecommendations();
        Promise.allSettled([this.loadSources(), this.loadLibrary()]).then(() => this.loadDiscover());
        this.resumeReaderAfterReload();
        window.setTimeout(() => this.initOffline(), 0);
      }
    },

    setSection(section) {
      const next = ['dashboard', 'results', 'detail', 'library', 'updates', 'offline', 'reader'].includes(section) ? section : 'dashboard';
      const previous = this.section;
      if (previous === 'reader' && next === 'detail' && this.readerOpen && !this._mangaReaderLeavingViaBack) {
        this.mangaMobileReaderDetailsReturn = true;
      }
      if (next !== previous && !this._suppressSectionHistory && next !== 'reader' && previous !== 'reader') {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      baseSetSection.call(this, next);
      if (next === 'updates') this.markMangaUpdatesSeen();
      try { localStorage.setItem('hl_manga_reader_active', next === 'reader' ? '1' : '0'); } catch {}
	      if (next === 'offline' && previous !== 'offline') this.loadOfflineItems();
	      if (next !== 'dashboard' && next !== 'results') this.searchSuggestionOpen = false;
	      this.mangaDesktopTopSearchOpen = false;
	      if (next === 'reader') this.mangaMobileAppSwitcherOpen = false;
	      if (next !== 'reader') this.mangaMobileReaderMoreOpen = false;
    },

	    mangaMobileSectionActive(name) {
	      if (name === 'dashboard') return ['dashboard', 'results', 'detail'].includes(this.section);
	      if (name === 'library') return ['library', 'updates'].includes(this.section);
	      return this.section === name;
	    },

	    mangaDesktopSectionLabel() {
	      const labels = { dashboard: 'Home', results: 'Home', detail: 'Series detail', library: 'Library', updates: 'Library', offline: 'Library', reader: 'Reader' };
	      return labels[this.section] || 'Manga';
	    },

	    mangaUpdateSeenKey(item) {
	      return `${item?.source || ''}:${item?.source_id || item?.id || ''}`;
	    },

	    mangaUnseenUpdateCount() {
	      return this.mangaDesktopUpdateItems().filter(item => this.mangaUpdatesSeen[this.mangaUpdateSeenKey(item)] !== String(item.latest_chapter || '')).length;
	    },

	    markMangaUpdatesSeen() {
	      const seen = {};
	      for (const item of this.mangaDesktopUpdateItems()) seen[this.mangaUpdateSeenKey(item)] = String(item.latest_chapter || '');
	      this.mangaUpdatesSeen = seen;
	      try { localStorage.setItem('hl_manga_updates_seen', JSON.stringify(seen)); } catch {}
	    },

	    mangaDesktopUpdateItems() {
	      return this.sortLibraryRows((this.library || []).filter(item => this.hasUpdate(item)));
	    },

	    // Home "Fresh chapters" shelf. It used to list only unread updates, so
	    // a caught-up library left the "Updated today" heading over nothing.
	    // Now: chapters found today first, then unread ones, then the latest
	    // chapters across the library, with an honest heading for each case.
	    mangaFreshFoundAt(item) {
	      const raw = Number(item?.latest_found_at || 0);
	      return raw > 9999999999 ? Math.floor(raw / 1000) : raw;
	    },

	    mangaFreshShelf() {
	      const rows = (this.library || []).filter(item => item?.latest_chapter);
	      const startOfToday = new Date(); startOfToday.setHours(0, 0, 0, 0);
	      const todayCut = Math.floor(startOfToday.getTime() / 1000);
	      const newest = (a, b) => (this.mangaFreshFoundAt(b) - this.mangaFreshFoundAt(a))
	        || (Number(b?.last_checked_at || 0) - Number(a?.last_checked_at || 0));
	      const today = rows.filter(item => this.mangaFreshFoundAt(item) >= todayCut).sort(newest);
	      const unread = rows.filter(item => this.hasUpdate(item) && !today.includes(item)).sort(newest);
	      const rest = rows.filter(item => !today.includes(item) && !unread.includes(item)).sort(newest);
	      // Fill the shelf in that order; every card says when its chapter
	      // landed, so mixing in older ones never passes them off as new.
	      const items = [...today, ...unread, ...rest];
	      let title = 'Nothing new yet';
	      if (today.length === 1) title = 'Updated today';
	      else if (today.length > 1) title = `${today.length} updated today`;
	      else if (unread.length) title = 'Waiting for you';
	      else if (rest.length) title = 'Latest in your library';
	      const mode = today.length ? 'today' : unread.length ? 'unread' : rest.length ? 'latest' : 'empty';
	      return { mode, eyebrow: 'Fresh chapters', title, items };
	    },

	    mangaFreshBadge(item) {
	      if (this.hasUpdate(item)) return this.updateBadgeLabel(item);
	      return item?.latest_chapter ? `Ch. ${item.latest_chapter}` : 'Up to date';
	    },

	    mangaFreshLine(item) {
	      const found = this.mangaFreshFoundAt(item);
	      const when = found ? this.mangaFreshWhen(found) : '';
	      const state = this.hasUpdate(item) ? 'Unread' : 'Caught up';
	      return [when, state].filter(Boolean).join(' · ');
	    },

	    mangaFreshWhen(seconds) {
	      const date = new Date(seconds * 1000);
	      const today = new Date(); today.setHours(0, 0, 0, 0);
	      const day = new Date(date); day.setHours(0, 0, 0, 0);
	      const days = Math.round((today - day) / 86400000);
	      if (days <= 0) return 'Today ' + new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(date);
	      if (days === 1) return 'Yesterday';
	      if (days < 7) return days + ' days ago';
	      return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
	    },

	    mangaDesktopSelectedItem(context = this.mangaDesktopSelectionContext) {
	      if (context === 'offline') return this.selectedOfflineGroup()?.series || null;
	      const rows = context === 'updates' ? this.mangaDesktopUpdateItems() : this.filteredLibrary();
	      if (!rows.length) return null;
	      return rows.find(item => this.selected && item.source === this.selected.source && item.source_id === this.selected.source_id) || rows[0];
	    },

	    mangaDesktopItemSelected(item, context = this.mangaDesktopSelectionContext) {
	      if (!item || !this.selected || context !== this.mangaDesktopSelectionContext) return false;
	      return item.source === this.selected.source && item.source_id === this.selected.source_id;
	    },

	    async openMangaDesktopItem(item, context = this.section) {
	      if (!item) return;
	      this.mangaDesktopSelectionContext = context;
	      this.mangaLibraryHighlightChapter = context === 'updates' ? String(item.latest_chapter || '') : '';
	      await this.openSeries(this.readableSeriesForLibraryItem(item), false, { keepSection: true });
	    },

	    openMangaDesktopOfflineGroup(group) {
	      if (!group) return;
	      this.mangaDesktopSelectionContext = 'offline';
	      this.openCinemaOfflineSeries(group);
	    },

	    async setMangaMobileSection(name) {
	      this.mangaMobileAppSwitcherOpen = false;
	      if (name === 'reader') {
	        if (this.readerOpen && (this.readerPages.length || this.readerLoading)) {
	          this.setSection('reader');
	          return;
	        }
	        const recent = this.mangaMobileContinueItem();
	        if (recent) {
	          await this.mangaMobileOpenContinue(recent);
	          return;
	        }
	        Alpine.store('app')?.toast?.('Open a chapter first, then Reader will return to it here', 'info');
	        return;
	      }
	      if (name === 'offline') this.offlineSelectedSeries = '';
	      this.setSection(name);
	      if (window.matchMedia?.('(max-width: 760px)').matches) {
	        Alpine.nextTick(() => requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' })));
	      }
	    },

	    mangaMobileOpenAppSwitcher(anchor) {
	      this.searchSuggestionOpen = false;
	      window.PiMediaGlass?.openSwitcher?.(anchor);
	    },

	    mangaMobileVisitApp(tab) {
	      this.mangaMobileAppSwitcherOpen = false;
	      this.mangaDesktopAppSwitcherOpen = false;
	      if (tab === 'settings') {
	        Alpine.store('app')?.openSettingsSection?.();
	        return;
	      }
	      if (tab === 'workout') {
	        Alpine.store('app')?.openWorkoutApp?.();
	        return;
	      }
	      if (tab === 'manga_cinema') return;
	      Alpine.store('app')?.showTab?.(tab);
	    },

	    mangaMobileFocusSearch() {
	      this.setSection('dashboard');
	      this.searchSuggestionOpen = true;
	      Alpine.nextTick(() => Alpine.store('app')?.focusHelperTarget?.('[data-manga-mobile-search]'));
	    },

	    // A reload while reading reopens the same chapter and page.
	    resumeReaderAfterReload() {
	      let active = false;
	      try { active = localStorage.getItem('hl_manga_reader_active') === '1'; } catch {}
	      const last = active && this.lastReadLocal();
	      if (!last || this.readerOpen) return;
	      this.openHistory(last).catch(error => console.warn('Could not resume manga reader', error));
	    },

	    mangaMobileContinueItem() {
	      return this.continueRows()[0] || this.libraryPreviewRows()[0] || null;
	    },

	    async mangaMobileOpenContinue(item = this.mangaMobileContinueItem()) {
	      if (!item) return;
	      if (item.series_source_id) await this.openHistory(item);
	      else await this.openLibraryContinue(item);
	    },

	    mangaMobileContinueMeta(item = this.mangaMobileContinueItem()) {
	      if (!item) return 'Choose a series to begin';
	      if (item.series_source_id) return [item.series_title, item.chapter ? `Chapter ${item.chapter}` : '', Number.isFinite(Number(item.page_index)) ? `page ${Number(item.page_index) + 1}` : ''].filter(Boolean).join(' · ');
	      return [item.title, item.current_chapter ? `Chapter ${item.current_chapter}` : 'Not started'].filter(Boolean).join(' · ');
	    },

	    mangaMobileLibraryItems() {
	      if (this.mangaMobileLibraryFilter === 'history') {
	        return (this.history || []).map(item => ({ ...item, _mangaMobileHistory: true }));
	      }
	      return this.sortLibraryRows((this.library || []).filter(item => {
	        if (this.mangaMobileLibraryFilter === 'unread') return this.hasUpdate(item);
	        if (this.mangaMobileLibraryFilter === 'completed') return String(item.status || '').toLowerCase() === 'completed';
	        return true;
	      }));
	    },

	    mangaMobileLibraryTitle(item) {
	      return item?._mangaMobileHistory ? (item.series_title || item.title || 'Manga') : (item?.title || 'Manga');
	    },

	    mangaMobileLibraryMeta(item) {
	      return item?._mangaMobileHistory ? this.historyMeta(item) : `${this.libraryMeta(item)} · ${this.libraryLatestLine(item)}`;
	    },

	    mangaMobileOpenLibraryItem(item) {
	      if (!item) return;
	      return item._mangaMobileHistory ? this.openHistory(item) : this.openLibrarySeries(item);
	    },

	    mangaMobileOfflineGroups() {
	      const groups = this.offlineSeriesGroups().map(group => ({
	        ...group,
	        savedAt: Math.max(0, ...(group.records || []).map(item => Number(item.saved_at || 0))),
	        pageCount: (group.records || []).reduce((sum, item) => sum + Number(item.page_count || 0), 0),
	      }));
	      if (this.mangaMobileOfflineFilter === 'recent') return groups.sort((a, b) => b.savedAt - a.savedAt);
	      if (this.mangaMobileOfflineFilter === 'largest') return groups.sort((a, b) => b.pageCount - a.pageCount);
	      return groups;
	    },

	    mangaMobileOfflineMeta(group) {
	      const pages = Number(group?.pageCount || (group?.records || []).reduce((sum, item) => sum + Number(item.page_count || 0), 0));
	      return [this.offlineGroupMeta(group), pages ? `${pages} pages` : ''].filter(Boolean).join(' · ');
	    },

	    mangaMobileOfflineGroupKey(group) {
	      return String(group?.key || `${group?.series?.source || ''}:${group?.series?.source_id || ''}`);
	    },

	    mangaMobileOfflineGroupBusy(group) {
	      const key = this.mangaMobileOfflineGroupKey(group);
	      return !!key && this.mangaMobileOfflineBusyKey.endsWith(`:${key}`);
	    },

	    async mangaMobileReadOfflineGroup(group) {
	      const record = group?.records?.[0];
	      if (!record || this.mangaMobileOfflineBusyKey) return;
	      const key = this.mangaMobileOfflineGroupKey(group);
	      this.mangaMobileOfflineBusyKey = `read:${key}`;
	      this.mangaMobileOfflineStatus = `Opening ${group?.series?.title || 'saved manga'}…`;
	      try {
	        await this.openOfflineRecord(record);
	      } finally {
	        this.mangaMobileOfflineBusyKey = '';
	        this.mangaMobileOfflineStatus = '';
	      }
	    },

	    async mangaMobileRemoveOfflineGroup(group) {
	      const records = [...(group?.records || [])];
	      if (!records.length || this.mangaMobileOfflineBusyKey) return;
	      const key = this.mangaMobileOfflineGroupKey(group);
	      const title = group?.series?.title || 'Saved manga';
	      this.mangaMobileOfflineBusyKey = `remove:${key}`;
	      let removed = 0;
	      let failed = 0;
	      try {
	        for (const record of records) {
	          this.mangaMobileOfflineStatus = `Removing ${removed + 1} of ${records.length} chapters…`;
	          if (await this.removeOfflineChapter(record, { quiet: true, reload: false })) removed += 1;
	          else failed += 1;
	        }
	        this.offlineSelectedSeries = '';
	        await this.loadOfflineItems();
	        if (removed) Alpine.store('app')?.toast?.(`${title} removed from this device`, 'ok');
	        if (failed) Alpine.store('app')?.toast?.(`${failed} chapter${failed === 1 ? '' : 's'} could not be removed`, 'bad');
	      } finally {
	        this.mangaMobileOfflineBusyKey = '';
	        this.mangaMobileOfflineStatus = '';
	      }
	    },

	    toggleMangaMobileReaderMore() {
	      if (this.mangaMobileReaderMoreOpen) {
	        this.mangaMobileReaderMoreOpen = false;
	        return;
	      }
	      // The trigger sits outside the tray itself, so let Alpine's outside-click
	      // phase finish before opening it.
	      setTimeout(() => { this.mangaMobileReaderMoreOpen = true; }, 0);
	    },

	    closeMangaMobileReaderMore() {
	      this.mangaMobileReaderMoreOpen = false;
	    },

	    mangaMobileSourceRows() {
	      const rows = [
	        { source: this.selected?.source || '', source_id: this.selected?.source_id || '', title: this.selected?.title || '', chapter_count: this.chapters.length },
	        ...((this.chapterStatus?.merged_sources || []).filter(row => row?.source && row?.source_id)),
	      ];
	      const seen = new Set();
	      return rows.filter(row => {
	        const key = `${row.source}:${row.source_id}`;
	        if (!row.source || !row.source_id || seen.has(key)) return false;
	        seen.add(key);
	        return true;
	      });
	    },

	    async mangaMobileChooseSource(row) {
	      await this.chooseMangaSource(row);
	    },

	    // ---- Source picker ------------------------------------------------
	    // A series can be on several sites. The person picks which one to read
	    // from; the choice is remembered per title (shared with the phone UI)
	    // and every chapter they open is taken from that source when it has it.
	    mangaSourcePrefKey(series = this.selected) {
	      const title = String(series?.title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
	      return title ? `hl_manga_source_pref:${title}` : '';
	    },

	    mangaSourcePref(series = this.selected) {
	      const key = this.mangaSourcePrefKey(series);
	      if (!key) return null;
	      try {
	        const row = JSON.parse(localStorage.getItem(key) || 'null');
	        return row?.source && row?.source_id ? row : null;
	      } catch { return null; }
	    },

	    setMangaSourcePref(row, series = this.selected) {
	      const key = this.mangaSourcePrefKey(series);
	      if (!key) return;
	      try {
	        if (row?.source && row?.source_id) localStorage.setItem(key, JSON.stringify({ source: row.source, source_id: row.source_id, label: row.label || '' }));
	        else localStorage.removeItem(key);
	      } catch { /* private mode */ }
	      this.mangaSourcePrefTick += 1;
	    },

	    mangaSourceActive(row) {
	      void this.mangaSourcePrefTick;
	      const pref = this.mangaSourcePref();
	      if (!row) return !pref;
	      return !!pref && pref.source === row.source && pref.source_id === row.source_id;
	    },

	    mangaSourceSummary() {
	      void this.mangaSourcePrefTick;
	      const pref = this.mangaSourcePref();
	      return pref ? (pref.label || this.sourceLabel(pref.source)) : 'Best available';
	    },

	    mangaSourceList() {
	      const rows = this.mangaSourceRows?.length ? this.mangaSourceRows : this.mangaMobileSourceRows();
	      return rows.map(row => ({ ...row, label: row.label || this.sourceLabel(row.source) }));
	    },

	    async loadMangaSources(force = false) {
	      const series = this.selected;
	      if (!series?.source || !series?.source_id) return [];
	      const key = `${series.source}:${series.source_id}`;
	      if (!force && this._mangaSourcesFor === key && this.mangaSourceRows.length) return this.mangaSourceRows;
	      this._mangaSourcesFor = key;
	      this.mangaSourcesLoading = true;
	      try {
	        const data = await API.mangaSeriesSources(series.source, series.source_id, series.title || '', force);
	        if (this._mangaSourcesFor !== key) return this.mangaSourceRows;
	        this.mangaSourceRows = (data?.sources || []).filter(row => row?.source && row?.source_id);
	      } catch (e) {
	        if (this._mangaSourcesFor === key && !this.mangaSourceRows.length) this.mangaSourceRows = [];
	      } finally {
	        if (this._mangaSourcesFor === key) this.mangaSourcesLoading = false;
	      }
	      return this.mangaSourceRows;
	    },

	    async sourceChapterList(row) {
	      const key = `${row.source}:${row.source_id}`;
	      if (this._sourceChapterLists[key]) return this._sourceChapterLists[key];
	      const data = await API.mangaChapters(row.source, row.source_id, false, 2000);
	      const rows = this.normalizeChapters(data?.chapters || []);
	      this._sourceChapterLists = { ...this._sourceChapterLists, [key]: rows };
	      return rows;
	    },

	    async chapterFromSource(row, chapter) {
	      if (!row?.source || !chapter) return null;
	      if (chapter.source === row.source && chapter.source_id) return chapter;
	      const wanted = this.chapterNumber(chapter.chapter ?? chapter.chapter_number);
	      if (wanted === null) return null;
	      const rows = await this.sourceChapterList(row);
	      return rows.find(item => this.chapterNumber(item.chapter ?? item.chapter_number) === wanted) || null;
	    },

	    // Swap each chapter in the list for the preferred source's copy, so the
	    // list, Continue, Next and Previous all read from the chosen site.
	    async applyMangaSourcePref() {
	      const pref = this.mangaSourcePref();
	      if (!pref || !this.chapters.length) return;
	      const forKey = this.selected ? `${this.selected.source}:${this.selected.source_id}` : '';
	      let rows;
	      try { rows = await this.sourceChapterList(pref); } catch { return; }
	      if (!this.selected || `${this.selected.source}:${this.selected.source_id}` !== forKey) return;
	      const byNumber = new Map();
	      rows.forEach(item => {
	        const n = this.chapterNumber(item.chapter ?? item.chapter_number);
	        if (n !== null && !byNumber.has(n)) byNumber.set(n, item);
	      });
	      let changed = false;
	      const next = this.chapters.map(chapter => {
	        const n = this.chapterNumber(chapter.chapter ?? chapter.chapter_number);
	        const match = n === null ? null : byNumber.get(n);
	        if (!match || (match.source === chapter.source && match.source_id === chapter.source_id)) return chapter;
	        changed = true;
	        return match;
	      });
	      if (changed) this.chapters = next;
	    },

	    async chooseMangaSource(row) {
	      this.setMangaSourcePref(row && row.source ? row : null);
	      this.mangaSourceMenuOpen = false;
	      if (row?.source) {
	        await this.applyMangaSourcePref();
	        Alpine.store('app')?.toast?.(`Reading ${this.selected?.title || 'this series'} from ${row.label || this.sourceLabel(row.source)}`, 'ok');
	      } else if (this.selected) {
	        // Back to the merged list the server picked.
	        await this.openSeries(this.selected, false, { keepSection: this.section !== 'detail' });
	      }
	    },

	    async switchReaderSource(row) {
	      const current = this.readerChapter;
	      this.mangaSourceMenuOpen = false;
	      if (!row?.source || !current) return;
	      if (row.source === current.source && row.source_id && current.series_source_id === row.source_id) return;
	      this.readerStatus = `Looking for chapter ${current.chapter || ''} on ${row.label || this.sourceLabel(row.source)}…`;
	      let match = null;
	      try { match = await this.chapterFromSource(row, current); } catch (e) { match = null; }
	      if (!match) {
	        Alpine.store('app')?.toast?.(`${row.label || this.sourceLabel(row.source)} doesn't have chapter ${current.chapter || ''}`, 'warn');
	        return;
	      }
	      this.setMangaSourcePref(row);
	      this.applyMangaSourcePref();
	      await this.openChapter(match, { returnSection: this._readerReturnSection, keepSource: true, pageIndex: 0 });
	    },

	    async openMangaSourceMenu() {
	      this.mangaSourceMenuOpen = !this.mangaSourceMenuOpen;
	      if (this.mangaSourceMenuOpen) await this.loadMangaSources();
	    },

	    readerFailedPageCount() {
	      return Object.keys(this.readerImageErrors || {}).length;
	    },

	    mangaMobileLatestChapter() {
	      return this.selectedChapterRows(1)[0] || null;
	    },

	    async mangaMobileToggleFollow() {
	      if (!this.selected) return;
	      const followed = this.libraryItemForSeries(this.selected) || this.selectedLibraryItem();
	      if (this.isFollowed(this.selected) && followed?.id) {
	        await this.unfollow(followed);
	        return;
	      }
	      await this.follow(this.selected);
	    },

	    mangaMobileOpenLatest() {
	      const chapter = this.mangaMobileLatestChapter();
	      if (chapter) return this.openChapter(chapter, { returnSection: 'detail' });
	      Alpine.store('app')?.toast?.('No readable chapter is available yet', 'warn');
	    },

	    mangaMobileDownloadLatest() {
	      const chapter = this.mangaMobileLatestChapter();
	      if (chapter) return this.saveOfflineChapter(chapter);
	    },

    goBackSection() {
      if (this.section === 'detail' && this.mangaMobileReaderDetailsReturn && this.readerOpen) {
        this.mangaMobileReaderDetailsReturn = false;
        this._suppressSectionHistory = true;
        try { this.setSection('reader'); }
        finally { this._suppressSectionHistory = false; }
        return true;
      }
      let prev = this._sectionHistory.pop();
      while (prev === 'reader') prev = this._sectionHistory.pop();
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

    handleMangaCinemaBack(event) {
      if (Alpine.store('app')?.activeTab !== 'manga_cinema') return;
      if (event.detail?.action !== 'forward' && this.section === 'reader') {
        this.backToChapterList();
        event.detail?.handle?.();
        return;
      }
      const handled = event.detail?.action === 'forward'
        ? this.goForwardSection()
        : this.goBackSection();
      if (handled) event.detail?.handle?.();
    },

    heroChip() {
      if (this.section === 'detail') return 'Manga detail';
      if (this.section === 'library') return 'Tracked library';
      if (this.section === 'offline') return 'Offline manga';
      if (this.section === 'reader') return 'Reader';
      return 'Manga workspace';
    },

    heroTitle() {
      if (this.section === 'detail') return this.selected?.title || 'Series detail';
      if (this.section === 'library') return 'Followed series and chapter health.';
      if (this.section === 'offline') return 'Saved chapters, ready anywhere.';
      if (this.section === 'reader') return this.readerChapter ? `${this.selected?.title || 'Manga'} · Chapter ${this.readerChapter.chapter || ''}` : 'Open a saved chapter.';
      return 'Search, follow, and read manga cleanly.';
    },

    heroText() {
      if (this.section === 'detail') return this.detailStatus || 'Choose chapters, save offline, or continue reading from the same panel.';
      if (this.section === 'library') return 'Latest checks, current chapter, missing chapters, and reader actions stay visible without opening the classic manga page.';
      if (this.section === 'offline') return 'Read and manage chapters stored on this device without leaving the Manga workspace.';
      if (this.section === 'reader') return this.readerStatus || 'Use focused reader mode or keep the chapter queue beside the page.';
      return 'Dropdown search uses the manga recommendation seed API first, then the enabled manga sources for live results.';
    },

    navIndex() {
      const map = { dashboard: 0, results: 0, detail: -1, library: 1, offline: 2, reader: 3 };
      return map[this.section] ?? 0;
    },

    openCinemaOfflineSeries(group) {
      if (!group) return;
      this.offlineSelectedSeries = group.key;
      this.selected = group.series || null;
      this.chapters = (group.records || []).map(record => record.chapter).filter(Boolean);
      this.chapterFilter = '';
      this.readerChapterFilter = '';
      this.detailStatus = this.offlineGroupMeta(group);
      this.setSection('offline');
    },

    backToCinemaOfflineSeries() {
      this.offlineSelectedSeries = '';
      this.setSection('offline');
    },

    backToChapterList() {
      if (this.readerOrigin === 'offline') {
        this.mangaMobileReaderDetailsReturn = false;
        this.setSection('offline');
        return;
      }
      this.mangaMobileReaderDetailsReturn = false;
      this._mangaReaderLeavingViaBack = true;
      try { return baseBackToChapterList.call(this); }
      finally { this._mangaReaderLeavingViaBack = false; }
    },

	    mangaMobileExitReader() {
	      this.mangaMobileReaderDetailsReturn = false;
	      this.mangaMobileReaderMoreOpen = false;
	      this._sectionHistory = [];
	      this._sectionForward = [];
	      this.closeReader();
	      this._suppressSectionHistory = true;
	      try { this.setSection('dashboard'); }
	      finally { this._suppressSectionHistory = false; }
	      Alpine.nextTick(() => requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: 'auto' })));
	    },

    searchSubmit() {
      this.searchSuggestionOpen = true;
      return this.searchHomeSuggestions();
    },

    selectCinemaSuggestion(item) {
      this.selectSearchSuggestion(item);
    },

    openCinemaRecommendation(item) {
      this.query = item?.title || item?.label || '';
      this.mangaLibraryHighlightChapter = '';
      this.openSeries(item);
    },

	    seriesCacheKey(item) {
	      return `${item?.source || ''}:${item?.source_id || item?.sourceId || item?.id || ''}`;
	    },

	    seriesStorageKey(key) {
	      return `hl_manga_cinema_series_cache_v1:${key}`;
	    },

	    readStoredSeries(key) {
	      if (!key) return null;
	      try {
	        const cached = JSON.parse(localStorage.getItem(this.seriesStorageKey(key)) || 'null');
	        if (!cached?.data || !cached?.ts) return null;
	        const maxAgeMs = 1000 * 60 * 60 * 12;
	        if (Date.now() - cached.ts > maxAgeMs) return null;
	        return cached.data;
	      } catch {
	        return null;
	      }
	    },

	    writeStoredSeries(key, data) {
	      if (!key || !data) return;
	      try {
	        localStorage.setItem(this.seriesStorageKey(key), JSON.stringify({ ts: Date.now(), data }));
	      } catch {}
	    },

	    async openSeries(item, refresh = false, options = {}) {
	      if (!item) return;
	      const loadSeq = ++this._seriesLoadSeq;
      const source = item.source || item.provider || '';
      const sourceId = item.source_id || item.sourceId || item.id || '';
      const optimistic = {
        ...item,
        source,
        source_id: sourceId,
        title: item.title || item.label || 'Manga series',
        cover_url: item.cover_url || item.coverUrl || item.image || item.thumbnail || '',
      };
      const key = this.seriesCacheKey(optimistic);
	      const stored = refresh ? null : (this._seriesCache[key] || this.readStoredSeries(key));
	      if (stored && !this._seriesCache[key]) this._seriesCache = { ...this._seriesCache, [key]: stored };
	      this.selected = stored || optimistic;
	      this.chapters = stored?.chapters ? this.normalizeChapters(stored.chapters || []) : [];
	      this.chapterStatus = stored?.chapter_status || stored?.chapterStatus || null;
	      this.chapterFilter = '';
	      this.readerChapterFilter = '';
	      this.detailLoading = !stored;
	      this.detailStatus = this.chapters.length ? `${this.chapters.length} cached chapters` : 'Loading chapters...';
	      this.closeReader();
	      if (!options.keepSection) this.setSection('detail');
      if (!source || !sourceId) {
        this.detailStatus = 'This result does not include a readable manga source.';
        this.detailLoading = false;
        return;
      }
	      if (stored && !refresh) {
	        this.detailLoading = false;
	        this.applyMangaSourcePref();
	        this.refreshSeriesDetail(optimistic, key, source, sourceId, false, loadSeq);
	        return;
	      }
	      try {
	        const chaptersData = await API.mangaChapters(source, sourceId, refresh, 2000);
	        if (loadSeq !== this._seriesLoadSeq) return;
	        const quickData = {
	          ...optimistic,
	          source,
	          source_id: sourceId,
	          chapters: chaptersData.chapters || [],
	          chapter_status: chaptersData.chapter_status || null,
	          cached: chaptersData.cached,
	        };
	        this.applySeriesDetail(quickData, key, source);
	        this.detailStatus = this.chapterDetailStatus(source, chaptersData.cached ? 'cached' : '');
	        this.detailLoading = false;
	        this.refreshSeriesDetail(optimistic, key, source, sourceId, refresh, loadSeq);
      } catch (e) {
        try {
          const data = await API.mangaSeries(source, sourceId, refresh);
          if (loadSeq !== this._seriesLoadSeq) return;
          this.applySeriesDetail(data, key, source);
          this.detailStatus = this.chapterDetailStatus(source);
        } catch (fallbackError) {
          if (loadSeq !== this._seriesLoadSeq) return;
          this.detailStatus = fallbackError.message || e.message || 'Series detail unavailable';
          Alpine.store('app')?.toast?.(this.detailStatus, 'bad');
        }
      } finally {
        if (loadSeq === this._seriesLoadSeq) this.detailLoading = false;
      }
    },

	    applySeriesDetail(data, key, source) {
	      const normalized = {
	        ...(this.selected || {}),
	        ...data,
	        source: data.source || this.selected?.source || source,
	        source_id: data.source_id || data.sourceId || this.selected?.source_id || '',
	        cover_url: data.cover_url || data.coverUrl || this.selected?.cover_url || this.selected?.coverUrl || '',
	      };
	      this._seriesCache = { ...this._seriesCache, [key]: normalized };
	      this.writeStoredSeries(key, normalized);
	      this.selected = normalized;
	      this.chapters = this.normalizeChapters(normalized.chapters || []);
	      this.chapterStatus = normalized.chapter_status || normalized.chapterStatus || null;
	      this.applyMangaSourcePref();
	    },

	    chapterDetailStatus(source, qualifier = '') {
	      const range = this.chapterStatus?.min_chapter && this.chapterStatus?.max_chapter
	        ? ` · Ch. ${this.chapterStatus.min_chapter}-${this.chapterStatus.max_chapter}`
	        : '';
	      const sourceCount = (this.chapterStatus?.merged_sources || []).filter(row => row.chapter_count).length;
	      const sourceText = sourceCount > 1 ? `${sourceCount} sources` : this.sourceLabel(source);
	      const cached = qualifier ? ' cached' : '';
	      return this.chapters.length
	        ? `${this.chapters.length}${cached} chapter${this.chapters.length === 1 ? '' : 's'} from ${sourceText}${range}`
	        : 'No chapters returned by this source';
	    },

	    async refreshSeriesDetail(optimistic, key, source, sourceId, refresh = false, loadSeq = this._seriesLoadSeq) {
	      try {
	        const data = await API.mangaSeries(source, sourceId, refresh);
	        if (loadSeq !== this._seriesLoadSeq) return;
	        if (this.selected?.source !== source || this.selected?.source_id !== sourceId) return;
	        this.applySeriesDetail({ ...optimistic, ...data }, key, source);
	        this.detailStatus = this.chapterDetailStatus(source);
	      } catch (e) {
	        if (loadSeq !== this._seriesLoadSeq) return;
	        if (!this.chapters.length) this.detailStatus = e.message || 'Series detail unavailable';
	      }
	    },

	    async loadRecommendations(query = this.recommendationQuery, refresh = false) {
	      const identity = API.cacheIdentity();
	      const q = String(query || '').trim();
	      this.recommendationQuery = q;
	      this.recommendationSeedOpen = false;
	      const mobile = window.matchMedia?.('(max-width: 760px)')?.matches;
	      const enabledSources = String(this.enabledSearchSources() || '').split(',').map(value => value.trim()).filter(Boolean);
	      // The full search still uses every enabled source. The initial mobile
	      // rail uses the fast, cover-rich providers so one slow catalogue cannot
	      // hold the entire Discover page open.
	      const fastPriority = ['asurascans', 'mgeko', 'mangakatana'];
	      const fastSources = enabledSources.length
	        ? fastPriority.filter(source => enabledSources.includes(source))
	        : fastPriority;
	      const recommendationSources = (fastSources.length ? fastSources : enabledSources.slice(0, mobile ? 2 : 3)).join(',');
	      const cacheKey = `hl_manga_cinema_recommendations_v2:${API.cacheIdentity()}:${q.toLowerCase() || 'default'}:${recommendationSources}`;
	      if (!refresh) {
	        try {
	          const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
	          if (cached?.items?.length && Date.now() - Number(cached.ts || 0) < 1000 * 60 * 20) {
	            this.recommendations = cached.items;
	            this.recommendationStatus = `${cached.items.length} cached recommendation${cached.items.length === 1 ? '' : 's'}`;
	            this._recommendationsLoaded = true;
	            Alpine.nextTick(() => this.mangaCinemaUpdateCarousel('#mangaCinemaRecommendations'));
	            // A fresh cached rail is immediately usable. Refresh remains an
	            // explicit action instead of turning every visit into a wait.
	            return;
	          }
	        } catch {}
	      }
	      this.recommendationsLoading = true;
	      this.recommendationStatus = q ? `Finding manga like ${q}...` : (this.recommendations.length ? this.recommendationStatus : 'Loading recommendations...');
	      try {
	        const data = await API.mangaRecommendations(mobile ? 12 : 24, q, recommendationSources);
	        if (API.cacheIdentity() !== identity) return;
	        this.recommendations = data.items || [];
	        try { localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), items: this.recommendations })); } catch {}
	        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
	        this.recommendationStatus = this.recommendations.length
	          ? `${this.recommendations.length} recommendation${this.recommendations.length === 1 ? '' : 's'}${q ? ` for ${q}` : ''}${errors ? ` · ${errors}` : ''}`
	          : (errors || (q ? `No recommendations found for ${q}` : 'No recommendations yet'));
	        this._recommendationsLoaded = true;
	      } catch (e) {
	        if (API.cacheIdentity() !== identity) return;
	        this.recommendationStatus = e.message || 'Recommendations unavailable';
	        this.status = this.status || this.recommendationStatus;
	      } finally {
	        if (API.cacheIdentity() !== identity) return;
	        this.recommendationsLoading = false;
	        Alpine.nextTick(() => this.mangaCinemaUpdateCarousel('#mangaCinemaRecommendations'));
	      }
	    },

	    mangaCinemaUpdateCarousel(selector) {
	      const el = document.querySelector(selector);
	      if (!el) return;
	      const max = Math.max(0, el.scrollWidth - el.clientWidth);
	      this._mangaCinemaCarouselEdges = {
	        ...this._mangaCinemaCarouselEdges,
	        [selector]: {
	          start: el.scrollLeft <= 2,
	          end: el.scrollLeft >= max - 2,
	        },
	      };
	    },

	    mangaCinemaCanScroll(selector, direction = 1) {
	      const edge = this._mangaCinemaCarouselEdges[selector];
	      if (!edge) {
	        Alpine.nextTick(() => this.mangaCinemaUpdateCarousel(selector));
	        return false;
	      }
	      return direction < 0 ? !edge.start : !edge.end;
	    },

	    mangaCinemaScroll(selector, direction = 1) {
	      const el = document.querySelector(selector);
	      if (!el) return;
	      const amount = Math.max(260, Math.floor(el.clientWidth * 0.72));
	      const max = Math.max(0, el.scrollWidth - el.clientWidth);
	      const next = Math.max(0, Math.min(max, el.scrollLeft + (amount * direction)));
	      el.scrollTo({ left: next, behavior: 'smooth' });
	      window.setTimeout(() => this.mangaCinemaUpdateCarousel(selector), 280);
	    },

	    mangaCinemaPointerDown(event, selector) {
	      const el = document.querySelector(selector);
	      if (!el || event.button > 0 || this._mangaCinemaCarouselDrag) return;
	      this._mangaCinemaRemoveWindowDrag?.();
	      const isMouse = String(event.type || '').startsWith('mouse');
	      this._mangaCinemaCarouselDrag = {
	        selector,
	        el,
	        pointerId: isMouse ? null : event.pointerId,
	        moveEvent: isMouse ? 'mousemove' : 'pointermove',
	        upEvent: isMouse ? 'mouseup' : 'pointerup',
	        cancelEvent: isMouse ? 'mouseleave' : 'pointercancel',
	        x: event.clientX,
	        y: event.clientY,
	        scrollLeft: el.scrollLeft,
	        card: event.target?.closest?.('.mangaMediaCard') || null,
	        moved: false,
	        active: false,
	        captured: false,
	      };
	      const move = e => this.mangaCinemaPointerMove(e, selector);
	      const up = e => this.mangaCinemaPointerUp(e, selector);
	      const moveEvent = this._mangaCinemaCarouselDrag.moveEvent;
	      const upEvent = this._mangaCinemaCarouselDrag.upEvent;
	      const cancelEvent = this._mangaCinemaCarouselDrag.cancelEvent;
	      window.addEventListener(moveEvent, move, { passive: false });
	      window.addEventListener(upEvent, up);
	      window.addEventListener(cancelEvent, up);
	      this._mangaCinemaRemoveWindowDrag = () => {
	        window.removeEventListener(moveEvent, move);
	        window.removeEventListener(upEvent, up);
	        window.removeEventListener(cancelEvent, up);
	        this._mangaCinemaRemoveWindowDrag = null;
	      };
	    },

	    mangaCinemaPointerMove(event, selector) {
	      const drag = this._mangaCinemaCarouselDrag;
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
	      this.mangaCinemaUpdateCarousel(drag.selector);
	      event.preventDefault();
	    },

	    mangaCinemaPointerUp(event, selector) {
	      const drag = this._mangaCinemaCarouselDrag;
	      if (!drag || drag.selector !== selector) return;
	      const clickCard = !drag.moved && (event.target?.closest?.('.mangaMediaCard') || drag.card);
	      if (drag.moved) this._mangaCinemaSuppressUntil = Date.now() + (drag.vertical ? 320 : 180);
	      if (drag.captured) {
	        try { drag.el.releasePointerCapture?.(drag.pointerId); } catch {}
	      }
	      drag.el.classList.remove('is-dragging');
	      this._mangaCinemaCarouselDrag = null;
	      this._mangaCinemaRemoveWindowDrag?.();
	      this.mangaCinemaUpdateCarousel(selector);
	      if (clickCard && drag.el.contains(clickCard)) {
	        const index = Number(clickCard.dataset.mangaCarouselIndex || 0);
	        const row = drag.el.dataset.discoverRow;
	        const list = row != null ? (this.discoverRows[Number(row)]?.items || []) : this.recommendations;
	        const item = list[index];
	        if (item) this.openMangaPick(item);
	      }
	    },

	    mangaCinemaCardClick(event, item) {
	      if (Date.now() < this._mangaCinemaSuppressUntil) {
	        event.preventDefault?.();
	        return;
	      }
	      this.openMangaPick(item);
	    },

	    mangaCurrentChip(item) {
	      const current = item?.current_chapter || item?.last_read_chapter || '';
	      return current ? `Current Ch. ${current}` : 'Not started';
	    },

	    mangaLatestChip(item) {
	      const latest = item?.latest_chapter || '';
	      return latest ? `Latest Ch. ${latest}` : 'No latest yet';
	    },

    async openLibrarySeries(item) {
      if (!item) return;
      this.mangaLibraryHighlightChapter = this.hasUpdate(item) ? String(item.latest_chapter || '') : '';
      await this.openLibraryDetails(item);
      Alpine.nextTick(() => {
        const row = document.querySelector('.mangaCinemaChapterList .mangaChapterUpdateRow');
        row?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      });
    },

	    mangaChapterIsLibraryUpdate(chapter) {
	      const wanted = this.chapterNumber(this.mangaLibraryHighlightChapter);
	      const current = this.chapterNumber(chapter?.chapter);
	      return wanted !== null && current !== null && wanted === current;
	    },

    selectedLibraryItem() {
      if (!this.selected) return this.library[0] || null;
      return this.libraryItemForSeries(this.selected) || this.library.find(item => item.source === this.selected.source && item.source_id === this.selected.source_id) || null;
    },

	    selectedChapterRows(limit = null) {
	      const rows = this.filteredChapters();
	      return Number.isFinite(limit) && limit > 0 ? rows.slice(0, limit) : rows;
	    },

	    mangaDesktopContextChapterRows(context, limit = null) {
	      const item = this.mangaDesktopSelectedItem(context);
	      const matchesLoadedSeries = item && this.selected
	        && context === this.mangaDesktopSelectionContext
	        && item.source === this.selected.source
	        && item.source_id === this.selected.source_id;
	      if (!matchesLoadedSeries) return [];
	      return this.selectedChapterRows(limit);
	    },

	    mangaChapterPublishedLabel(chapter) {
	      const raw = chapter?.published_at || chapter?.uploaded_at || chapter?.upload_date
	        || chapter?.created_at || chapter?.updated_at || chapter?.date || '';
	      if (!raw) return '';
	      let value = raw;
	      if (typeof value === 'number' || /^\d{10,13}$/.test(String(value).trim())) {
	        const numeric = Number(value);
	        value = numeric < 1e12 ? numeric * 1000 : numeric;
	      }
	      const date = new Date(value);
	      if (Number.isNaN(date.getTime())) return String(raw);
	      try {
	        return `Uploaded ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)}`;
	      } catch (_) {
	        return `Uploaded ${date.toLocaleString()}`;
	      }
	    },

	    readerQueueRows() {
	      const rows = this.chapters?.length ? this.filteredChapters() : [];
	      if (rows.length) return rows;
	      return this.libraryPreviewRows().map(item => ({
        ...item,
        chapter: item.current_chapter || item.latest_chapter || '',
        title: item.title,
        source: item.source,
        source_id: item.last_read_chapter_id || item.source_id,
      }));
    },

    readerPageSrc(page, fallbackIndex = null) {
      const src = page?.offline_url || this.pageSrc(page);
      const index = Number(page?._readerIndex ?? fallbackIndex ?? page?.index);
      const retryToken = Number.isFinite(index) ? this.readerRetryTokens[index] : 0;
      if (!src || !retryToken || /^(blob:|data:)/i.test(String(src))) return src;
      return `${src}${String(src).includes('?') ? '&' : '?'}pimedia_retry=${retryToken}`;
    },

    warmReaderPages(pages = this.readerPages) {
      const token = ++this._readerWarmToken;
      clearTimeout(this._readerWarmTimer);
      const urls = (pages || [])
        .map(page => this.readerPageSrc(page))
        .filter(url => url && !String(url).startsWith('blob:') && !String(url).startsWith('data:'));
      if (urls.length <= 6) return;
      this._readerWarmTimer = window.setTimeout(async () => {
        const queue = urls.slice(6);
        const worker = async () => {
          while (queue.length && token === this._readerWarmToken) {
            const url = queue.shift();
            try {
              const response = await fetch(url, { cache: 'force-cache', credentials: 'same-origin' });
              if (response.ok) await response.blob();
            } catch { /* visible image loading remains the fallback */ }
          }
        };
        await Promise.all([worker(), worker()]);
      }, 180);
    },

    chapterCacheKey(chapter) {
      return `${chapter?.source || ''}:${chapter?.source_id || chapter?.chapter_id || chapter?.id || ''}`;
    },

	    async openChapter(chapter, opts = {}) {
      if (!chapter) return;
      const loadSeq = ++this._readerLoadSeq;
      const pref = opts.keepSource ? null : this.mangaSourcePref();
      if (pref && pref.source !== chapter.source && !this.isChapterOffline?.(chapter)) {
        // Read from the source the person picked for this series when it has the chapter.
        const match = await Promise.race([
          this.chapterFromSource(pref, chapter).catch(() => null),
          new Promise(resolve => setTimeout(() => resolve(null), 8000)),
        ]);
        if (loadSeq !== this._readerLoadSeq) return;
        if (match) chapter = match;
      }
      const key = this.chapterCacheKey(chapter);
      const resumePageIndex = opts.pageIndex === undefined
        ? this.savedReaderPage(chapter)
        : Math.max(0, Number(opts.pageIndex) || 0);
      this.readerOpen = true;
      this.readerLoading = true;
      this.readerChapter = chapter;
      this.restoreSeriesReaderScale(chapter);
      this.readerLanguage = this.readerChapterLanguage(chapter) || this.readerLanguage;
      this.restoreReaderBookmarks(chapter);
      this._readerReturnSection = opts.returnSection || (this.section === 'reader' ? this._readerReturnSection : this.section) || 'library';
	      this.readerOrigin = opts.origin || (this.section === 'reader' ? this.readerOrigin : 'search');
      this.selectedReaderChapterId = chapter.id || `${chapter.source}:${chapter.source_id}`;
      this.readerPageIndex = resumePageIndex;
      // Moving between chapters keeps the controls as they were; opening the
      // reader fresh always shows them.
      if (this.section !== 'reader') this.readerControlsVisible = true;
      this.readerOverlay = '';
      this.readerImageErrors = {};
      this.readerLoadedPages = {};
      this.readerSlow = false;
      clearTimeout(this._readerSlowTimer);
      this.readerStatus = `Loading chapter ${chapter.chapter || ''} from ${this.sourceLabel(chapter.source)}...`;
      this.setSection('reader');
      this.resetReaderScroll('auto', resumePageIndex);

      const cachedPages = this._chapterPageCache[key];
      if (cachedPages?.length) {
        if (loadSeq !== this._readerLoadSeq) return;
        this.readerPages = cachedPages;
        this.readerPageIndex = Math.min(resumePageIndex, Math.max(0, cachedPages.length - 1));
        this.warmReaderPages(cachedPages);
        this.startReaderSlowWatch();
        this.readerStatus = `${cachedPages.length} cached pages loaded`;
        this.readerLoading = false;
        this.recordRead(chapter, this.readerPageIndex).catch(() => {});
        this.restoreReaderViewport();
        return;
      }

      const offlineRecord = await window.PiMediaOffline?.getMangaChapter?.(chapter.source, chapter.source_id).catch(() => null);
      if (loadSeq !== this._readerLoadSeq) return;
      if (offlineRecord) {
        await this.openOfflineRecord(offlineRecord, { loadSeq, pageIndex: resumePageIndex });
        this._chapterPageCache = { ...this._chapterPageCache, [key]: this.readerPages };
        return;
      }

      this.readerPages = [];
      try {
        const data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
        if (loadSeq !== this._readerLoadSeq) return;
        const pages = (data.pages || []).map(page => ({ ...page, offline_url: this.pageSrc(page) }));
        this.readerPages = pages;
        this.readerPageIndex = Math.min(resumePageIndex, Math.max(0, pages.length - 1));
        this.warmReaderPages(pages);
        this.startReaderSlowWatch();
        this._chapterPageCache = { ...this._chapterPageCache, [key]: pages };
        this.readerStatus = pages.length
          ? `${pages.length} page${pages.length === 1 ? '' : 's'} loaded`
          : 'This source did not return readable pages for this chapter';
        this.recordRead(chapter, this.readerPageIndex).catch(() => {});
        this.restoreReaderViewport();
      } catch (e) {
        if (loadSeq !== this._readerLoadSeq) return;
        this.readerStatus = e.message || 'Could not load chapter pages';
        Alpine.store('app').toast(this.readerStatus, 'bad');
      } finally {
        if (loadSeq === this._readerLoadSeq) this.readerLoading = false;
      }
	    },

	    toggleCinemaChapterOrder() {
	      this.chapterOrder = this.chapterOrder === 'desc' ? 'asc' : 'desc';
	      this.persistChapterOrder();
	      Alpine.nextTick(() => {
	        const list = document.querySelector('.mangaCinemaChapterList');
	        if (list) list.scrollTop = 0;
	      });
	    },

	    latestChapterForLibraryItem(item) {
	      const wanted = this.chapterNumber(item?.latest_chapter);
	      if (wanted !== null) {
	        const exact = this.chapters.find(row => this.chapterNumber(row.chapter) === wanted);
	        if (exact) return exact;
	      }
	      const numeric = this.chapters
	        .filter(row => this.chapterNumber(row.chapter) !== null)
	        .sort((a, b) => this.chapterNumber(b.chapter) - this.chapterNumber(a.chapter));
	      return numeric[0] || this.chapters[0] || null;
	    },

	    async openLibraryLatest(item) {
	      if (!item) return;
	      const returnSection = this.section === 'updates' ? 'updates' : 'library';
	      await this.openSeries(this.readableSeriesForLibraryItem(item));
	      const chapter = this.latestChapterForLibraryItem(item);
	      if (chapter) {
	        Alpine.store('app')?.toast?.(`Opening chapter ${chapter.chapter || item.latest_chapter || ''}`, 'ok');
	        await this.openChapter(chapter, { returnSection });
	      } else {
	        Alpine.store('app')?.toast?.('No readable update chapter found yet', 'bad');
	      }
	    },

	    prevMangaChapter() {
	      return this.readAdjacent(-1);
	    },

	    nextMangaChapter() {
	      return this.readAdjacent(1);
	    },

    persistReaderPref(key, value) {
      try { localStorage.setItem(key, String(value)); } catch {}
    },

    restoreCinemaReaderPrefs() {
      this.readerPageIndex = Math.max(0, Number(this.readerPageIndex) || 0);
      if (!['scroll', 'paged'].includes(this.readerMode)) this.readerMode = 'scroll';
      if (!['single', 'double'].includes(this.readerPagedLayout)) this.readerPagedLayout = 'single';
      if (!['ltr', 'rtl'].includes(this.readerDirection)) this.readerDirection = 'ltr';
      if (!['left', 'top', 'right', 'bottom', 'off'].includes(this.readerProgressPosition)) this.readerProgressPosition = 'left';
      if (!['width', 'height', 'both', 'none'].includes(this.readerImageFit)) this.readerImageFit = 'width';
    },

    persistChapterOrder() {
      try { localStorage.setItem('hl_manga_chapter_order', this.chapterOrder); } catch {}
    },

    readerLayoutMode() {
      return this.readerMode === 'scroll' ? 'strip' : this.readerPagedLayout;
    },

    setCinemaReaderLayout(layout) {
      const next = ['single', 'double', 'strip'].includes(layout) ? layout : 'strip';
      if (next === 'strip') {
        baseSetReaderMode.call(this, 'scroll');
        this.warmReaderPages();
      } else {
        baseSetReaderMode.call(this, 'paged');
        this.readerPagedLayout = next;
        this.persistReaderPref('hl_manga_reader_paged_layout', next);
        if (next === 'double') this.readerPageIndex = this.readerSpreadStart(this.readerPageIndex);
      }
      this.readerControlsVisible = true;
      this.scheduleReaderProgress(250);
      this.restoreReaderViewport();
    },

    setReaderMode(mode) {
      this.setCinemaReaderLayout(mode === 'paged' ? this.readerPagedLayout : 'strip');
    },

    setReaderScale(value) {
      baseSetReaderScale.call(this, value);
    },

    setReaderDirection(direction) {
      this.readerDirection = direction === 'rtl' ? 'rtl' : 'ltr';
      this.persistReaderPref('hl_manga_reader_direction', this.readerDirection);
    },

    toggleReaderSpreadOffset() {
      this.readerSpreadOffset = !this.readerSpreadOffset;
      this.persistReaderPref('hl_manga_reader_spread_offset', this.readerSpreadOffset ? '1' : '0');
      this.readerPageIndex = this.readerSpreadStart(this.readerPageIndex);
      this.scheduleReaderProgress(250);
    },

    toggleReaderAnimation() {
      this.readerAnimation = !this.readerAnimation;
      this.persistReaderPref('hl_manga_reader_animation', this.readerAnimation ? '1' : '0');
    },

    stepReaderMargin(delta) {
      this.readerMargin = Math.max(0, Math.min(40, this.readerMargin + delta));
      this.persistReaderPref('hl_manga_reader_margin', this.readerMargin);
    },

    resetReaderMargin() {
      this.readerMargin = 0;
      this.persistReaderPref('hl_manga_reader_margin', 0);
    },

    setReaderScrollMode(smooth) {
      this.readerSmoothScroll = !!smooth;
      this.persistReaderPref('hl_manga_reader_smooth_scroll', this.readerSmoothScroll ? '1' : '0');
    },

    stepReaderScrollAmount(delta) {
      this.readerScrollAmount = Math.max(25, Math.min(100, this.readerScrollAmount + delta));
      this.persistReaderPref('hl_manga_reader_scroll_amount', this.readerScrollAmount);
    },

    resetReaderScrollAmount() {
      this.readerScrollAmount = 50;
      this.persistReaderPref('hl_manga_reader_scroll_amount', 50);
    },

    setReaderProgressPosition(position) {
      this.readerProgressPosition = ['left', 'top', 'right', 'bottom', 'off'].includes(position) ? position : 'left';
      this.persistReaderPref('hl_manga_reader_progress_position', this.readerProgressPosition);
    },

    setReaderControlsTap(value) {
      this.readerControlsTap = value === 'double' ? 'double' : 'single';
      this.persistReaderPref('hl_manga_reader_controls_tap', this.readerControlsTap);
    },

    toggleReaderHeader(force) {
      this.readerHeaderVisible = typeof force === 'boolean' ? force : !this.readerHeaderVisible;
      this.persistReaderPref('hl_manga_reader_header_visible', this.readerHeaderVisible ? '1' : '0');
    },

    toggleReaderMenu(force) {
      this.readerMenuVisible = typeof force === 'boolean' ? force : !this.readerMenuVisible;
      this.persistReaderPref('hl_manga_reader_menu_visible', this.readerMenuVisible ? '1' : '0');
    },

    toggleReaderHeaderSticky() {
      this.readerHeaderSticky = !this.readerHeaderSticky;
      this.persistReaderPref('hl_manga_reader_header_sticky', this.readerHeaderSticky ? '1' : '0');
    },

    toggleReaderSwipe() {
      this.readerSwipeEnabled = !this.readerSwipeEnabled;
      this.persistReaderPref('hl_manga_reader_swipe_enabled', this.readerSwipeEnabled ? '1' : '0');
    },

    toggleReaderTips() {
      this.readerShowTips = !this.readerShowTips;
      this.persistReaderPref('hl_manga_reader_show_tips', this.readerShowTips ? '1' : '0');
    },

    setReaderImageFit(value) {
      this.readerImageFit = ['width', 'height', 'both', 'none'].includes(value) ? value : 'width';
      this.persistReaderPref('hl_manga_reader_image_fit', this.readerImageFit);
    },

    setReaderMaxDimension(kind, value) {
      const next = Math.max(200, Math.min(4000, Number.parseInt(value, 10) || 1200));
      if (kind === 'height') {
        this.readerMaxHeight = next;
        this.persistReaderPref('hl_manga_reader_max_height', next);
      } else {
        this.readerMaxWidth = next;
        this.persistReaderPref('hl_manga_reader_max_width', next);
      }
    },

    toggleReaderImagePref(name) {
      const keys = {
        stretch: ['readerStretchSmall', 'hl_manga_reader_stretch_small'],
        limitWidth: ['readerLimitWidth', 'hl_manga_reader_limit_width'],
        limitHeight: ['readerLimitHeight', 'hl_manga_reader_limit_height'],
        grayscale: ['readerGrayscale', 'hl_manga_reader_grayscale'],
      };
      const target = keys[name];
      if (!target) return;
      this[target[0]] = !this[target[0]];
      this.persistReaderPref(target[1], this[target[0]] ? '1' : '0');
    },

    setReaderDim(value) {
      this.readerDim = Math.max(0, Math.min(80, Number(value) || 0));
      this.persistReaderPref('hl_manga_reader_dim', this.readerDim);
    },

    stepReaderZoom(delta) {
      this.readerZoom = Math.max(0.5, Math.min(3, Math.round((this.readerZoom + delta) * 10) / 10));
      this.persistReaderPref('hl_manga_reader_zoom', this.readerZoom);
    },

    resetReaderZoom() {
      this.readerZoom = 1;
      this.persistReaderPref('hl_manga_reader_zoom', 1);
    },

    openReaderOverlay(name) {
      this.readerOverlay = ['settings', 'chapters', 'pages', 'shortcuts', 'report', 'sources'].includes(name) ? name : '';
      if (name === 'sources') this.loadMangaSources();
      this.readerControlsVisible = true;
    },

    closeReaderOverlay() {
      this.readerOverlay = '';
    },

    toggleReaderControls(force) {
      this.readerControlsVisible = typeof force === 'boolean' ? force : !this.readerControlsVisible;
      if (!this.readerControlsVisible) this.closeReaderOverlay();
    },

    showReaderChrome() {
      this.readerControlsVisible = true;
      if (!this.readerHeaderVisible && !this.readerMenuVisible) {
        this.toggleReaderHeader(true);
        this.toggleReaderMenu(true);
      }
    },

    readerBookmarkKey(chapter = this.readerChapter) {
      if (!chapter?.source || !chapter?.source_id) return '';
      return `hl_manga_reader_bookmarks:${chapter.source}:${chapter.source_id}`;
    },

    restoreReaderBookmarks(chapter = this.readerChapter) {
      const key = this.readerBookmarkKey(chapter);
      if (!key) { this.readerBookmarks = []; return; }
      try {
        const values = JSON.parse(localStorage.getItem(key) || '[]');
        this.readerBookmarks = [...new Set((Array.isArray(values) ? values : []).map(Number).filter(value => Number.isInteger(value) && value >= 0))].sort((a, b) => a - b);
      } catch { this.readerBookmarks = []; }
    },

    persistReaderBookmarks() {
      const key = this.readerBookmarkKey();
      if (!key) return;
      try { localStorage.setItem(key, JSON.stringify(this.readerBookmarks)); } catch {}
    },

    isReaderPageBookmarked(index = this.readerPageIndex) {
      return this.readerBookmarks.includes(Number(index));
    },

    toggleReaderBookmark(index = this.readerPageIndex) {
      const page = Math.max(0, Math.min(Number(index) || 0, Math.max(0, this.readerPages.length - 1)));
      this.readerBookmarks = this.isReaderPageBookmarked(page)
        ? this.readerBookmarks.filter(value => value !== page)
        : [...this.readerBookmarks, page].sort((a, b) => a - b);
      this.persistReaderBookmarks();
      Alpine.store('app')?.toast?.(this.isReaderPageBookmarked(page) ? `Bookmarked page ${page + 1}` : `Removed bookmark from page ${page + 1}`, 'ok');
    },

    readerDrawerPages() {
      const indexes = this.readerPageDrawerMode === 'bookmarks'
        ? this.readerBookmarks
        : this.readerPages.map((_, index) => index);
      return indexes.filter(index => index >= 0 && index < this.readerPages.length);
    },

    readerSpreadStart(index = this.readerPageIndex) {
      const safe = Math.max(0, Math.min(Number(index) || 0, Math.max(0, this.readerPages.length - 1)));
      if (this.readerPagedLayout !== 'double') return safe;
      if (this.readerSpreadOffset) return safe === 0 ? 0 : 1 + (Math.floor((safe - 1) / 2) * 2);
      return Math.floor(safe / 2) * 2;
    },

    readerVisiblePages() {
      if (!this.readerPages.length) return [];
      if (this.readerMode !== 'paged' || this.readerPagedLayout === 'single') {
        const index = Math.max(0, Math.min(this.readerPageIndex, this.readerPages.length - 1));
        return [{ ...this.readerPages[index], _readerIndex: index }];
      }
      const start = this.readerSpreadStart();
      const indexes = [start];
      if (!(this.readerSpreadOffset && start === 0) && start + 1 < this.readerPages.length) indexes.push(start + 1);
      const ordered = this.readerDirection === 'rtl' ? [...indexes].reverse() : indexes;
      return ordered.map(index => ({ ...this.readerPages[index], _readerIndex: index }));
    },

    readerSpreadLabel() {
      const visible = this.readerVisiblePages().map(page => page._readerIndex + 1);
      return visible.length > 1 ? `${Math.min(...visible)}–${Math.max(...visible)} / ${this.readerPages.length}` : `${visible[0] || 0} / ${this.readerPages.length}`;
    },

    setCinemaReaderPage(index, opts = {}) {
      if (!this.readerPages.length) return;
      let next = Math.max(0, Math.min(Number(index) || 0, this.readerPages.length - 1));
      if (this.readerMode === 'paged' && this.readerPagedLayout === 'double') next = this.readerSpreadStart(next);
      if (next === this.readerPageIndex && !opts.force) return;
      this.readerPageIndex = next;
      this.scheduleReaderProgress(opts.immediate ? 0 : 650);
      if (opts.scroll && this.readerMode === 'scroll') this.restoreReaderViewport(opts.behavior || 'smooth');
    },

    nextCinemaReaderPage() {
      if (this.readerMode !== 'paged') return this.readAdjacent(1);
      const start = this.readerPagedLayout === 'double' ? this.readerSpreadStart() : this.readerPageIndex;
      const step = this.readerPagedLayout === 'double' ? ((this.readerSpreadOffset && start === 0) ? 1 : 2) : 1;
      const next = start + step;
      if (next < this.readerPages.length) this.setCinemaReaderPage(next);
      else this.readAdjacent(1);
    },

    prevCinemaReaderPage() {
      if (this.readerMode !== 'paged') return this.readAdjacent(-1);
      const start = this.readerPagedLayout === 'double' ? this.readerSpreadStart() : this.readerPageIndex;
      let previous = start - 1;
      if (this.readerPagedLayout === 'double') previous = this.readerSpreadOffset && start === 1 ? 0 : start - 2;
      if (previous >= 0) this.setCinemaReaderPage(previous);
      else this.readAdjacent(-1);
    },

    prevMangaPage() {
      return this.prevCinemaReaderPage();
    },

    nextMangaPage() {
      return this.nextCinemaReaderPage();
    },

    turnReaderSide(side) {
      const forward = this.readerDirection === 'rtl' ? side === 'left' : side === 'right';
      return forward ? this.nextCinemaReaderPage() : this.prevCinemaReaderPage();
    },

    jumpToReaderPage(index) {
      this.setCinemaReaderPage(index, { scroll: true, immediate: true });
      this.readerControlsVisible = true;
      this.closeReaderOverlay();
    },

    readerProgressPercent() {
      if (this.readerPages.length <= 1) return this.readerPages.length ? 100 : 0;
      return Math.round((this.readerPageIndex / (this.readerPages.length - 1)) * 100);
    },

    filteredCinemaReaderChapters() {
      const q = String(this.readerChapterSearch || '').trim().toLowerCase();
      const language = this.readerLanguages().length > 1 ? String(this.readerLanguage || '').toLowerCase() : '';
      let rows = this.navigationChapters().filter(chapter => !language || this.readerChapterLanguage(chapter).toLowerCase() === language);
      if (this.chapterOrder === 'desc') rows = [...rows].reverse();
      if (!q) return rows;
      return rows.filter(chapter => `${chapter.chapter || ''} ${chapter.title || ''}`.toLowerCase().includes(q));
    },

    readerChapterLanguage(chapter) {
      return String(chapter?.language || chapter?.lang || chapter?.translated_language || '').trim();
    },

    readerLanguages() {
      return [...new Set(this.chapters.map(chapter => this.readerChapterLanguage(chapter)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    },

    adjacentChapter(direction) {
      if (!this.readerChapter) return null;
      const language = this.readerLanguages().length > 1
        ? String(this.readerLanguage || this.readerChapterLanguage(this.readerChapter) || '').toLowerCase()
        : '';
      const ordered = this.navigationChapters().filter(chapter => !language || this.readerChapterLanguage(chapter).toLowerCase() === language);
      const current = this.readerChapter;
      let index = ordered.findIndex(chapter => chapter.source === current.source && chapter.source_id === current.source_id);
      const currentNumber = this.chapterNumber(current.chapter);
      if (index < 0 && currentNumber !== null) {
        // The open chapter can come from a list that has since been refreshed
        // (or from another source); fall back to its chapter number.
        index = ordered.findIndex(chapter => this.chapterNumber(chapter.chapter) === currentNumber);
      }
      if (index < 0) return null;
      // Two sources can list the same chapter number. Skip copies of the open
      // chapter so Next really moves on, and prefer the source being read.
      let step = index + direction;
      while (ordered[step] && currentNumber !== null && this.chapterNumber(ordered[step].chapter) === currentNumber) step += direction;
      const target = ordered[step];
      if (!target) return null;
      const targetNumber = this.chapterNumber(target.chapter);
      if (targetNumber === null) return target;
      return ordered.find(chapter => chapter.source === current.source && this.chapterNumber(chapter.chapter) === targetNumber) || target;
    },

    async readAdjacent(direction) {
      // A chapter load that never settled (dropped connection, sleeping tab)
      // used to leave this flag set forever, so Next stopped doing anything.
      const stale = this._readerNavigationPending && Date.now() - (this._readerNavigationAt || 0) > 12000;
      if (this._readerNavigationPending && !stale) return;
      const chapter = this.adjacentChapter(direction);
      if (!chapter) {
        Alpine.store('app')?.toast?.(direction > 0 ? "You're on the newest chapter" : 'This is the first chapter', 'ok');
        return;
      }
      this._readerNavigationPending = true;
      this._readerNavigationAt = Date.now();
      try {
        await this.openChapter(chapter, {
          returnSection: this._readerReturnSection,
          origin: this.readerOrigin,
          pageIndex: 0,
        });
      } finally {
        this._readerNavigationPending = false;
      }
    },

    async shareCinemaReader() {
      const title = `${this.selected?.title || 'Manga'} · Chapter ${this.readerChapter?.chapter || '?'}`;
      const text = `${title} · Page ${this.readerPageIndex + 1} of ${this.readerPages.length}`;
      const payload = { title, text, url: location.href };
      if (navigator.share) {
        try { await navigator.share(payload); return; } catch (error) { if (error?.name === 'AbortError') return; }
      }
      try {
        await navigator.clipboard?.writeText?.(`${text}\n${location.href}`);
        Alpine.store('app')?.toast?.('Reader link copied', 'ok');
      } catch { Alpine.store('app')?.toast?.('Sharing is unavailable in this browser', 'bad'); }
    },

    async openReaderDrawerChapter(chapter) {
      this.closeReaderOverlay();
      await this.openChapter(chapter, { returnSection: this._readerReturnSection, origin: this.readerOrigin });
    },

    handleReaderScrollProgress(event) {
      if (this.readerMode !== 'scroll' || !this.readerPages.length) return;
      const now = Date.now();
      if (now - this._readerScrollProgressAt < 80) return;
      this._readerScrollProgressAt = now;
      const shell = event?.currentTarget || document.querySelector('.mangaImmersiveReader');
      const anchor = Math.max(90, Math.min(window.innerHeight * .32, 320));
      const pages = [...(shell?.querySelectorAll?.('[data-reader-page]') || [])];
      let bestIndex = this.readerPageIndex;
      let bestDistance = Number.POSITIVE_INFINITY;
      pages.forEach(node => {
        const rect = node.getBoundingClientRect();
        if (rect.bottom < 0 || rect.top > window.innerHeight) return;
        const distance = Math.abs(Math.max(rect.top, Math.min(anchor, rect.bottom)) - anchor);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = Number(node.dataset.readerPage) || 0;
        }
      });
      if (bestIndex !== this.readerPageIndex) this.setCinemaReaderPage(bestIndex);
    },

    scrollCinemaReader(direction) {
      const shell = document.querySelector('.mangaImmersiveReader');
      if (!shell) return;
      shell.scrollBy({ top: window.innerHeight * (this.readerScrollAmount / 100) * direction, behavior: this.readerSmoothScroll ? 'smooth' : 'auto' });
    },

    handleCinemaReaderImageClick(event) {
      if (!this.readerOpen || this.readerLoading) return;
      if (event.pointerType === 'touch') return;
      if ((this.readerControlsTap === 'double' && event.detail >= 2) || (this.readerControlsTap === 'single' && event.detail === 1)) {
        this.toggleReaderControls();
      }
    },

    handleCinemaReaderBackgroundClick(event) {
      if (!this.readerOpen || this.readerLoading || this.readerOverlay) return;
      // The chapter-end card and page-error cards hold buttons; a click anywhere
      // on them (including a just-disabled button or the gap between two) must
      // never toggle the reader chrome.
      if (event.target?.closest?.('button, input, select, textarea, a, label, header, aside, nav, [role="dialog"], .mangaReaderPagedFooter, .mangaReaderChapterEnd, .mangaReaderImageError')) return;
      this.handleCinemaReaderImageClick(event);
    },

    handleReaderTouchStart(event) {
      const touch = event.touches?.[0];
      if (!touch) return;
      this._readerTouchStart = { x: touch.clientX, y: touch.clientY, at: Date.now(), target: event.target };
    },

    handleReaderTouchEnd(event) {
      const start = this._readerTouchStart;
      const touch = event.changedTouches?.[0];
      this._readerTouchStart = null;
      if (!start || !touch) return;
      if (start.target?.closest?.('button, input, select, textarea, a, [role="dialog"], .mangaReaderChapterEnd, .mangaReaderImageError')) return;
      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (this.readerSwipeEnabled && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        this.turnReaderSide(dx < 0 ? 'right' : 'left');
        return;
      }
      if (Math.abs(dx) > 12 || Math.abs(dy) > 12 || Date.now() - start.at > 500) return;
      const now = Date.now();
      if (this.readerControlsTap === 'double') {
        if (now - this._readerLastTapAt < 350) {
          this.toggleReaderControls();
          this._readerLastTapAt = 0;
        } else {
          this._readerLastTapAt = now;
        }
      } else {
        this.toggleReaderControls();
      }
    },

    handleCinemaReaderKey(event) {
      if (Alpine.store('app')?.activeTab !== 'manga_cinema' || this.section !== 'reader' || !this.readerOpen || this.readerLoading) return;
      const target = event.composedPath?.()[0] || event.target;
      if (window.PiMediaPhone?.state?.on || event.defaultPrevented || event.isComposing ||
          target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])') ||
          event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = (target?.tagName || '').toLowerCase();
      const key = event.key;
      // A clicked reader button keeps focus; only let it own Enter/Space so
      // arrow keys keep working after clicking next chapter, the rail, etc.
      if (['button', 'a'].includes(tag) && (key === 'Enter' || key === ' ')) return;
      const lower = key.toLowerCase();
      if (key === 'Escape') {
        event.preventDefault();
        if (this.readerOverlay) this.closeReaderOverlay();
        else if (document.fullscreenElement) document.exitFullscreen?.();
        else this.backToChapterList();
        return;
      }
      if (lower === 'h') { event.preventDefault(); this.toggleReaderHeader(); return; }
      if (lower === 'm') { event.preventDefault(); this.toggleReaderMenu(); return; }
      if (key === '?') { event.preventDefault(); this.openReaderOverlay('shortcuts'); return; }
      if (lower === 'k') { event.preventDefault(); this.toggleReaderBookmark(); return; }
      if (lower === 'x') { event.preventDefault(); this.toggleReaderControls(); return; }
      if (lower === 'f') { event.preventDefault(); this.toggleCinemaReaderFullscreen(); return; }
      if (lower === 'd' && this.readerPagedLayout === 'double' && this.readerMode === 'paged') { event.preventDefault(); this.toggleReaderSpreadOffset(); return; }
      if (key === '[' || lower === 'b' || lower === 'a') { event.preventDefault(); this.prevMangaChapter(); return; }
      if (key === ']' || lower === 'n') { event.preventDefault(); this.nextMangaChapter(); return; }
      if (this.readerMode === 'scroll') {
        if (key === 'ArrowDown' || lower === 's' || key === ' ') { event.preventDefault(); this.scrollCinemaReader(1); }
        else if (key === 'ArrowUp' || lower === 'w') { event.preventDefault(); this.scrollCinemaReader(-1); }
        // Left/right fall through: in scroll mode they change chapter.
        if (key !== 'ArrowLeft' && key !== 'ArrowRight') return;
      }
      if (key === 'ArrowLeft') { event.preventDefault(); this.turnReaderSide('left'); }
      else if (key === 'ArrowRight') { event.preventDefault(); this.turnReaderSide('right'); }
    },

    async toggleCinemaReaderFullscreen() {
      const shell = document.querySelector('.mangaImmersiveReader');
      if (shell?.classList.contains('is-browser-fullscreen') && !document.fullscreenElement) {
        this.readerFullscreen = false;
        shell.classList.remove('is-browser-fullscreen');
        return;
      }
      if (!document.fullscreenElement) {
        if (!shell?.requestFullscreen) {
          this.readerFullscreen = !this.readerFullscreen;
          shell?.classList.toggle('is-browser-fullscreen', this.readerFullscreen);
          return;
        }
        try { await shell.requestFullscreen(); }
        catch {
          this.readerFullscreen = true;
          shell.classList.add('is-browser-fullscreen');
          Alpine.store('app')?.toast?.('Using app fullscreen. Install Atrium to your Home Screen to hide mobile browser bars.', 'info', 6000);
        }
      } else {
        try { await document.exitFullscreen?.(); } catch {}
      }
    },

    restoreReaderViewport(behavior = 'auto') {
      Alpine.nextTick(() => requestAnimationFrame(() => {
        if (this.readerMode !== 'scroll') return;
        const shell = document.querySelector('.mangaImmersiveReader');
        const target = shell?.querySelector(`[data-reader-page="${this.readerPageIndex}"]`);
        if (target) target.scrollIntoView({ block: 'start', behavior });
        else shell?.scrollTo?.({ top: 0, behavior });
      }));
    },

    readerShellStyle() {
      const base = this.readerWide ? 1160 : 980;
      const pageMax = Math.max(180, Math.round(base * (this.readerScale / 100)));
      const spreadMax = (pageMax * 2) + this.readerMargin;
      return `--manga-page-current-max:${pageMax}px;--manga-spread-current-max:${spreadMax}px;--reader-page-gap:${this.readerMargin}px;--reader-dim:${this.readerDim / 100};--reader-zoom:${this.readerZoom};`;
    },

    readerImageStyle() {
      const styles = [];
      if (this.readerImageFit === 'height') styles.push('max-height:calc(100dvh - 40px)', 'width:auto');
      if (this.readerImageFit === 'both') styles.push('max-width:100%', 'max-height:calc(100dvh - 40px)', 'width:auto');
      if (this.readerImageFit === 'none') styles.push('width:auto', 'max-width:none', 'max-height:none');
      if (this.readerLimitWidth) styles.push(`max-width:min(100%,${this.readerMaxWidth}px)`);
      if (this.readerLimitHeight) styles.push(['height', 'both'].includes(this.readerImageFit)
        ? `max-height:min(calc(100dvh - 40px),${this.readerMaxHeight}px)`
        : `max-height:${this.readerMaxHeight}px`);
      if (this.readerStretchSmall) styles.push('min-width:min(100%,720px)');
      styles.push(`filter:${this.readerGrayscale ? 'grayscale(1)' : 'none'}`);
      return styles.join(';');
    },

    readerStyle() {
      return this.readerShellStyle();
    },

    readerWideLabel() {
      return this.readerWide ? 'Show queue' : 'Full width reader';
    },

    mangaReaderScaleLabel() {
      return `${this.readerScale}%`;
    },

    readerPageWidthLabel() {
      const base = this.readerWide ? 1160 : 980;
      return `${Math.round(base * (this.readerScale / 100))}px · ${this.readerScale}%`;
    },

    readerScalePresets() {
      return [
        { value: 25, label: 'Tiny' },
        { value: 50, label: 'Small' },
        { value: 75, label: 'Fit' },
        { value: 100, label: 'Natural' },
        { value: 130, label: 'Wide' },
        { value: 150, label: 'Max' },
      ];
    },

    readerScalePresetLabel() {
      const exact = this.readerScalePresets().find(item => item.value === this.readerScale);
      return exact?.label || 'Custom';
    },

    onCinemaReaderImageError(index) {
      this.readerImageErrors = { ...this.readerImageErrors, [index]: true };
    },

    readerPageLoaded(index) {
      return !!this.readerLoadedPages[index];
    },

    // The first pages of a slow source can take a long time through the
    // image proxy. Say so instead of leaving empty frames on screen.
    startReaderSlowWatch() {
      clearTimeout(this._readerSlowTimer);
      this.readerSlow = false;
      const seq = this._readerLoadSeq;
      this._readerSlowTimer = window.setTimeout(() => {
        if (seq !== this._readerLoadSeq || !this.readerPages.length) return;
        if (!Object.keys(this.readerLoadedPages).length) this.readerSlow = true;
      }, 12000);
    },

    onCinemaReaderImageLoad(index) {
      if (!this.readerLoadedPages[index]) this.readerLoadedPages = { ...this.readerLoadedPages, [index]: true };
      if (this.readerSlow) this.readerSlow = false;
      if (!this.readerImageErrors[index]) return;
      const errors = { ...this.readerImageErrors };
      delete errors[index];
      this.readerImageErrors = errors;
    },

    retryCinemaReaderPage(index) {
      const errors = { ...this.readerImageErrors };
      delete errors[index];
      this.readerImageErrors = errors;
      this.readerRetryTokens = { ...this.readerRetryTokens, [index]: Date.now() };
    },

    cinemaReaderDiagnostic() {
      return {
        series: this.selected?.title || '',
        source: this.readerChapter?.source || '',
        chapter: this.readerChapter?.chapter || '',
        chapter_id: this.readerChapter?.source_id || '',
        page: this.readerPageIndex + 1,
        failed_pages: Object.keys(this.readerImageErrors).map(value => Number(value) + 1),
        layout: this.readerLayoutMode(),
        direction: this.readerDirection,
        offline: this.readerOrigin === 'offline' || this.isChapterOffline(this.readerChapter),
      };
    },

    reportCinemaReaderIssue() {
      this.readerReportType = Object.keys(this.readerImageErrors).length ? 'loading' : 'other';
      this.readerReportDetail = '';
      this.openReaderOverlay('report');
    },

    async copyCinemaReaderDiagnostic() {
      try { await navigator.clipboard?.writeText?.(JSON.stringify(this.cinemaReaderDiagnostic(), null, 2)); } catch {}
      Alpine.store('app')?.toast?.('Reader diagnostics copied', 'ok');
    },

    async submitCinemaReaderReport() {
      if (this.readerReportSubmitting) return;
      if (Alpine.store('app')?.offlineMode || navigator.onLine === false) {
        await this.copyCinemaReaderDiagnostic();
        Alpine.store('app')?.toast?.('Offline: diagnostics copied so the report is not lost', 'warn');
        return;
      }
      this.readerReportSubmitting = true;
      try {
        const diagnostic = this.cinemaReaderDiagnostic();
        await API.mangaReaderReport({
          source: this.readerChapter?.source || '',
          series_source_id: this.selected?.source_id || this.readerChapter?.series_source_id || '',
          chapter_source_id: this.readerChapter?.source_id || '',
          series_title: this.selected?.title || '',
          chapter: this.readerChapter?.chapter || '',
          page_index: this.readerPageIndex,
          issue_type: this.readerReportType,
          detail: this.readerReportDetail,
          diagnostics: diagnostic,
        });
        this.closeReaderOverlay();
        Alpine.store('app')?.toast?.('Reader report submitted', 'ok');
      } catch (error) {
        Alpine.store('app')?.toast?.(error.message || 'Could not submit reader report', 'bad');
      } finally {
        this.readerReportSubmitting = false;
      }
    },

    async openOfflineRecord(record, opts = {}) {
      const keepControls = this.section === 'reader' ? this.readerControlsVisible : true;
      await baseOpenOfflineRecord.call(this, record, opts);
      this.restoreSeriesReaderScale(this.readerChapter);
      const resume = Math.max(0, Number(opts.pageIndex) || this.readerPageIndex || 0);
      this.readerPageIndex = Math.min(resume, Math.max(0, this.readerPages.length - 1));
      this.readerControlsVisible = keepControls;
      this.readerImageErrors = {};
      this.readerLanguage = this.readerChapterLanguage(this.readerChapter) || this.readerLanguage;
      this.restoreReaderBookmarks(this.readerChapter);
      this.restoreReaderViewport();
    },

    closeReader() {
      this.closeReaderOverlay();
      this.mangaMobileReaderDetailsReturn = false;
      this.readerControlsVisible = true;
      this.readerImageErrors = {};
      this.readerBookmarks = [];
      if (document.fullscreenElement?.closest?.('.mangaImmersiveReader')) document.exitFullscreen?.().catch?.(() => {});
      return baseCloseReader.call(this);
    },

    mangaCoverStyle(item) {
      const src = this.coverSrc(item);
      if (src) return `background-image:url("${String(src).replace(/"/g, '%22')}")`;
      const title = item?.title || item?.series_title || 'Manga';
      let hash = 0;
      for (let i = 0; i < title.length; i += 1) hash = ((hash << 5) - hash + title.charCodeAt(i)) | 0;
      const hue = Math.abs(hash) % 360;
      return `background:linear-gradient(145deg,hsl(${hue} 56% 34%),hsl(${(hue + 52) % 360} 54% 16%))`;
    },

    handleCinemaSmartSearch(detail) {
      if (detail.target !== 'manga') return;
      this.setSection('dashboard');
      this.query = detail.query || '';
      this.searchSuggestionOpen = true;
      this.openSearchSuggestions();
      Alpine.store('app')?.focusHelperTarget?.('[data-manga-cinema-search]');
    },

    handleCinemaHomeOpen(detail) {
      if (detail.target !== 'manga') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
      const item = detail.item || detail.result?.raw || detail.result || {};
      if (item.title || item.source_id) this.openSeries(item);
    },

    consumePendingHomeOpen() {
      const pending = window.PiMediaPendingHomeOpen;
      if (pending?.target === 'manga') window.setTimeout(() => this.handleCinemaHomeOpen(pending), 0);
    },
  };
}
