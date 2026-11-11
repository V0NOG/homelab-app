function booksView() {
  return {
    query: '',
    source: 'oceanofpdf',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    _dl: {},
    _kindleStatus: null,
    _kindleDd: {},
    kindleEmailDraft: '',
    kindleEditEmail: '',
    kindleAddressBusy: '',
    kindleAddressStatus: '',
    _koboStatus: null,
    _koboDd: {},
    friendTransfers: [],
    oceanSession: {},
    oceanCookie: '',
    oceanReferer: 'https://oceanofpdf.com/',
    oceanProxy: '',
    oceanSessionLoading: false,
    oceanSessionStatus: '',

    recentlyAdded: [],
    recentLoading: false,
    offlineBooks: [],
    offlineAudiobooks: [],
    audiobookOfflineBusy: {},
    _audiobookObjectUrls: [],
    offlineLoading: false,
    offlineStatus: '',
    offlineBookMap: {},
    offlineProgress: {},
    selectedBook: null,
    bookDetailResolving: false,
    bookDetailStatus: '',
    bookLibraryBusy: false,
    bookLibraryStatus: '',
    bookLibraryItem: null,
    bookAcquisitionState: '',
    libraryRemoveBusy: false,
    libraryRemoveConfirm: false,
    _bookDownloadSignature: '',
    _bookQueueBound: false,
    _bookAutoImportTimer: null,
    _bookAutoImportRunning: false,
    _bookAutoImportAttempts: {},
    bookQueueFilter: 'all',
    bookQueueSelectedId: '',
    bookQueuePrep: {},
    bookQueueLoadingId: '',
    bookQueueBusyId: '',
    bookQueueBusyStartedAt: 0,
    bookQueueRefreshBusy: false,
    bookQueueError: '',
    bookCancelConfirmItem: null,
    bookCancelConfirmAction: 'cancel',
    bookTransferTarget: 'library',
    bookTransferKindleEmail: '',
    bookTransferKoboDeviceId: '',
    libraryQuery: '',
    libraryFilter: 'all',
    librarySort: 'recent',
    libraryRefreshing: false,
    bookDeliveryBusy: '',
    bookDeliveryStatus: '',
    _lastKindleFailure: null,
    bookSuggestionsOpen: false,
    bookSuggestionsOwner: '',
    bookSuggestionResults: [],
    bookSuggestionLoading: false,
    _bookSuggestionTimer: null,
    _bookOceanSearchRequest: null,
	    _bookSuggestionRequestSeq: 0,
	    bookCoverCache: {},
	    bookCoverMisses: {},
	    bookCoverPending: {},
	    bookCoverRetries: {},
	    bookCoverBrokenUrls: {},
	    bookCarouselEdges: {},
	    _bookCarouselDrag: null,
	    _bookCarouselSuppressUntil: 0,
	    _bookCarouselRemoveWindowDrag: null,
    bookAddOpen: false,
    bookAddKind: 'book',
    bookAddMode: 'find',
    bookAddDragging: false,
    bookUploads: [],
    bookUploadBusy: false,
    bookReaderItem: null,
    bookReaderUrl: '',
    bookReaderKind: '',
    bookReaderStatus: '',
    bookReaderBusy: false,
    bookReaderInvalid: false,
    bookReaderRemoveConfirm: false,
    bookReaderLaunchBusy: false,
    pendingBookReader: null,
    bookPendingAcquisition: null,
    bookReaderBuffer: null,
    bookReaderTheme: (() => { const t = String(localStorage.getItem('hl_book_reader_theme') || ''); return t === 'paper' ? 'sepia' : (['white', 'sepia', 'gray', 'night'].includes(t) ? t : 'night'); })(),
    bookReaderFont: ['original', 'serif', 'sans'].includes(localStorage.getItem('hl_book_reader_font')) ? localStorage.getItem('hl_book_reader_font') : 'serif',
    bookReaderLayout: localStorage.getItem('hl_book_reader_layout') === 'scroll' ? 'scroll' : 'pages',
    // How a page changes in "Turn pages" layout: curl (book page turn), slide, or none.
    bookReaderTurnStyle: ['curl', 'slide', 'none'].includes(localStorage.getItem('hl_book_reader_turn')) ? localStorage.getItem('hl_book_reader_turn') : 'curl',
    bookReaderAaOpen: false,
    bookReaderPage: 0,
    bookReaderPages: 1,
    bookReaderChapterChars: [],
    _bookReaderFrame: null,
    bookReaderFontScale: Math.max(80, Math.min(160, Number(localStorage.getItem('hl_book_reader_font_scale')) || 100)),
    bookReaderProgress: 0,
    bookReaderLocation: '',
    bookReaderChromeVisible: true,
    bookReaderFullscreen: false,
    bookReaderRenderer: '',
    bookReaderSpine: [],
    bookReaderSpineIndex: 0,
    bookReaderChapterOpen: false,
    bookReaderScrollTop: 0,
    bookReaderScrollMax: 0,
    _bookReaderBook: null,
    _bookReaderRendition: null,
    _bookReaderZip: null,
    _bookReaderObjectUrls: [],
    _bookReaderProgressSaveTimer: null,
    _sectionHistory: [],
    _sectionForward: [],
    _suppressSectionHistory: false,
    section: 'search',
    bookMobileDiscoverPane: 'explore',
    bookMobileLibraryPane: 'books',
    bookMobileTransferPane: 'queue',
    bookMobileAppSwitcherOpen: false,
    bookMobileDetailOpen: false,
    bookMobileDetailItem: null,
    bookMobileDetailKind: 'book',
    bookMobileActionBusy: false,
    bookMobileListBusy: false,
    bookMobileListStatus: '',
    bookMobileRemoveConfirm: false,
    bookMobileDeliveryOpen: false,
    bookMobileDeliveryItem: null,
    bookMobileTransferDetailOpen: false,
    bookMobileListDetailOpen: false,
    booksDesktopAppSwitcherOpen: false,
    booksDesktopDetailOpen: false,
    booksDesktopDeliveryOpen: false,
    booksDesktopDetailItem: null,
    booksDesktopDetailKind: 'book',
    bookRecommendations: [],
    bookRecommendationsLoading: false,
    bookRecommendationsStatus: '',
    audioQuery: '',
    audioSource: 'audiobookbay',
    audioResults: [],
    audioSelected: null,
    audioSuggestionResults: [],
    audioSuggestionLoading: false,
    audioSuggestionStatus: '',
    _audioSuggestionTimer: null,
    _audioSuggestionSeq: 0,
    audioSearchOpen: false,
    bookMobileAudioSourceOpen: false,
    audioSearchCache: {},
    audioSearchMetadata: null,
    _audioPageSuggestionTimer: null,
    audioLoading: false,
    audioStatus: '',
    audioRecentlyAdded: [],
    audioLibraryItems: [],
    audioRecentLoading: false,
    audioRecommendations: [],
    audioRecommendationsLoading: false,
    audioRecommendationsStatus: '',
    audioSearchElapsed: 0,
    _audioSearchTimer: null,
    _audioSearchSeq: 0,
    _audioLoaded: false,
    _audioMetadataQueue: [],
    _audioMetadataActive: 0,
    _audioMetadataKeys: {},
    audiobookshelfLoading: false,
    audiobookshelfStatus: '',
    audiobookshelfLibraries: [],
    audiobookshelfUrl: '',
    audioPageItem: null,
    audioPageTab: 'chapters',
    audioShelfFilter: 'all',
    audioShelfQuery: '',
    audioShelfSort: 'recent',
    audioSearchActive: false,
    audioResultsFor: '',
    audioSelectedKey: '',
    audioFindOpen: false,
    bookSeedQuery: '',
    bookSeedResults: [],
    bookSeedSelected: null,
    bookSeedLoading: false,
    bookSeedOpen: false,
    bookSeedStatus: '',
    _bookSeedTimer: null,
    lists: [],
    listsLoading: false,
    listsStatus: '',
    newListName: '',
    selectedList: null,
    listSelectedItemId: '',
    listCreateOpen: false,
    listCreateBusy: false,
    listCreateStatus: '',
    listRenameOpen: false,
    listRenameDraft: '',
    listRenameBusy: false,
    listMoveTargetId: '',
    listItemBusy: '',
    listRemoveConfirmItemId: '',
    listDeleteBusy: false,
    listAddTarget: {},
    confirmDeleteListId: '',
    draggedListItem: null,
    goodreadsFile: null,
    goodreadsFileName: '',
    goodreadsListName: 'Goodreads',
    goodreadsLoading: false,
    goodreadsStatus: '',

    bindBookQueueAutomation() {
      if (this._bookQueueBound) return;
      this._bookQueueBound = true;
      const sync = () => {
        this.syncBookDownloadState();
        this.scheduleBookAutoImport();
        this.resumePendingBookReader();
      };
      const start = () => {
        if (!Alpine.store('app')?.token || Alpine.store('app')?.offlineMode) return;
        Promise.resolve(Alpine.store('queue')?.poll?.()).then(() => {
          this.syncBookDownloadState();
          this.scheduleBookAutoImport(600);
        }).catch(() => {});
      };
      window.addEventListener('pimedia:queue-updated', sync);
      window.addEventListener('pimedia:auth-ready', start);
      start();
    },

    async lazyInit() {
      this.restoreBookCoverCache();
      this.restoreAudioSearchCache();
      if (Alpine.store('app')?.offlineMode) {
        await this._loadOfflineBooks();
      } else {
	        this._loadRecentlyAdded();
	        this._loadAudioRecentlyAdded();
	        this._loadOfflineBooks();
        this.refreshEReaderStatus();
        this._loadOceanSession();
	        this._loadRecommendations(false);
	      }
	      Alpine.nextTick(() => this.bookCarouselUpdate('#booksRecentlyRail'));
      if (!this._eReaderRefreshBound) {
        this._eReaderRefreshBound = true;
        window.addEventListener('pimedia:ereaders-changed', () => this.refreshEReaderStatus());
      }
      if (!this._offlineModeBound) {
        this._offlineModeBound = true;
        window.addEventListener('pimedia:offline-mode-change', (event) => {
          if (event.detail?.offline) this._loadOfflineBooks();
        });
        window.addEventListener('pimedia:offline-downloads-changed', (event) => {
          if (event.detail?.kind === 'audiobook') this._loadOfflineAudiobooks();
        });
      }
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
        this.consumePendingHomeOpen();
      }
      if (!this._mediaSectionBound) {
        this._mediaSectionBound = true;
        window.addEventListener('pimedia:media-section', (event) => {
          const detail = event.detail || {};
          if (detail.tab === 'books') this.setSection(detail.section || 'search');
        });
      }
      if (!this._audiobookPlayerBound) {
        this._audiobookPlayerBound = true;
        window.addEventListener('pimedia:books-audiobook-open', (event) => {
          const item = event.detail?.item || Alpine.store('previewPlayer')?.item?.bookItem;
          this.setSection('audio');
          if (item && !this.isBookMobileLayout() && (item.rel || item.path)) {
            this.openAudiobookPage(item);
          } else if (item) {
            this.openAudiobookDetail({ ...item, _kind: 'audiobook' }, { search: false, detail: true });
          }
        });
      }
      this.bindBookQueueAutomation();
      if (!this._backBound) {
        this._backBound = true;
        window.addEventListener('pimedia:app-back', (event) => {
          if (Alpine.store('app')?.activeTab !== 'books') return;
          const handled = event.detail?.action === 'forward'
            ? this.goForwardSection()
            : this.goBackSection();
          if (handled) event.detail?.handle?.();
        });
      }
      if (!this._bookReaderControlsBound) {
        this._bookReaderControlsBound = true;
        window.addEventListener('keydown', (event) => this.handleBookReaderKeydown(event));
        let readerResizeTimer = null;
        window.addEventListener('resize', () => {
          clearTimeout(readerResizeTimer);
          readerResizeTimer = setTimeout(() => {
            if (this.section === 'reader' && this.bookReaderItem) this.rerenderZipBookReader();
          }, 180);
        });
        document.addEventListener('fullscreenchange', () => {
          this.bookReaderFullscreen = document.fullscreenElement === this.$refs?.bookReaderShell;
        });
      }
    },

    async refreshEReaderStatus() {
      await Promise.all([this._loadKindleStatus(), this._loadKoboStatus()]);
      if ((this.bookTransferTarget === 'kindle' && !this.hasKindle())
        || (['kobo', 'friend'].includes(this.bookTransferTarget) && !this.hasKobo())) {
        this.bookTransferTarget = 'library';
      }
    },

    async _loadOceanSession() {
      if (!Alpine.store('app')?.isAdmin) return;
      try {
        const data = await API.oceanofpdfSession();
        this.oceanSession = data || {};
        this.oceanReferer = data?.referer || 'https://oceanofpdf.com/';
        this.oceanSessionStatus = data?.configured
          ? `OceanofPDF session saved${data.has_cf_clearance ? ' with Cloudflare clearance' : ''}.`
          : 'OceanofPDF session not configured.';
      } catch {
        this.oceanSession = {};
      }
    },

    async saveOceanSession() {
      if (!this.oceanCookie.trim()) {
        Alpine.store('app').toast('Paste an OceanofPDF browser cookie first', 'warn');
        return;
      }
      this.oceanSessionLoading = true;
      try {
        const data = await API.oceanofpdfSessionSet({
          cookie: this.oceanCookie.trim(),
          referer: this.oceanReferer || 'https://oceanofpdf.com/',
          proxy: this.oceanProxy || '',
        });
        this.oceanSession = data || {};
        this.oceanCookie = '';
        this.oceanSessionStatus = 'OceanofPDF session saved.';
        Alpine.store('app').toast('OceanofPDF session saved', 'ok');
      } catch (e) {
        this.oceanSessionStatus = e.message || 'Could not save OceanofPDF session';
        Alpine.store('app').toast(this.oceanSessionStatus, 'bad');
      } finally {
        this.oceanSessionLoading = false;
      }
    },

    async testOceanSession() {
      this.oceanSessionLoading = true;
      try {
        const data = await API.oceanofpdfSessionTest(this.query || 'dune');
        this.oceanSession = data || {};
        this.oceanSessionStatus = data.ok
          ? `OceanofPDF test passed: ${data.count || 0} result${data.count === 1 ? '' : 's'}.`
          : `OceanofPDF test failed: ${data.message || data.last_error || 'no results'}`;
        Alpine.store('app').toast(this.oceanSessionStatus, data.ok ? 'ok' : 'warn');
      } catch (e) {
        this.oceanSessionStatus = e.message || 'OceanofPDF test failed';
        Alpine.store('app').toast(this.oceanSessionStatus, 'bad');
      } finally {
        this.oceanSessionLoading = false;
      }
    },

    async clearOceanSession() {
      this.oceanSessionLoading = true;
      try {
        const data = await API.oceanofpdfSessionClear();
        this.oceanSession = data || {};
        this.oceanSessionStatus = 'OceanofPDF session cleared.';
        Alpine.store('app').toast('OceanofPDF session cleared', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not clear OceanofPDF session', 'bad');
      } finally {
        this.oceanSessionLoading = false;
      }
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'books') return;
      this.setSection('search');
      this.source = 'oceanofpdf';
      this.query = detail.query || '';
      this.status = 'Use Search Books to find direct downloads. Change source if you need a torrent result.';
      Alpine.store('app').focusHelperTarget('#bookSearchCard [data-main-search]');
    },

    handleHomeOpen(detail) {
      if (!['books', 'audiobooks'].includes(detail.target)) return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      if (window.PiMediaPendingHomeOpen?.openId === detail.openId) window.PiMediaPendingHomeOpen = null;
      const item = detail.item || detail.result?.raw || detail.result || {};
      if (detail.target === 'audiobooks') {
        this.openAudiobookDetail({
          ...item,
          title: item.title || item.name || detail.query || '',
          author: item.author || item.artist || item.uploader || '',
          searchQuery: item.searchQuery || item.title || detail.query || '',
        }, { search: true });
        return;
      }
      this.setSection('search');
      this.source = item._src || item.source || 'oceanofpdf';
      this.query = item.title || detail.query || '';
      if (item.title || item.download_url || item.magnet) {
        const key = this.resultKey(item);
        const rest = (this.results || []).filter(row => this.resultKey(row) !== key);
        this.results = [item, ...rest].slice(0, Math.max(1, this.results.length || 1));
        this.status = `Selected book ready: ${this.query || 'book'}`;
        this.openBookDetail(item, { resolve: true });
      } else {
        this.status = 'Book search is ready.';
      }
      requestAnimationFrame(() => document.getElementById('bookSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    consumePendingHomeOpen() {
      const pending = window.PiMediaPendingHomeOpen;
      if (['books', 'audiobooks'].includes(pending?.target)) window.setTimeout(() => this.handleHomeOpen(pending), 0);
    },

	    async _loadRecentlyAdded() {
	      this.recentLoading = true;
	      try {
	        const data = await API.booksRecentlyAdded();
	        API.primeBookCoverAuth?.();
	        this.recentlyAdded = (data.items || []).slice(0, 24);
	        this.hydrateBookCovers(this.recentlyAdded.slice(0, 16), 4);
	        await this._loadOfflineBooks();
	      } catch { this.recentlyAdded = []; }
	      finally {
	        this.recentLoading = false;
	        Alpine.nextTick(() => this.bookCarouselUpdate('#booksRecentlyRail'));
	      }
	    },

    fmtRecentWhen(ts) {
      if (!ts) return '';
      const diff = Math.max(0, Date.now() / 1000 - ts);
      if (diff < 3600)   return `${Math.round(diff / 60)}m ago`;
      if (diff < 86400)  return `${Math.round(diff / 3600)}h ago`;
      if (diff < 604800) return `${Math.round(diff / 86400)}d ago`;
      return new Date(ts * 1000).toLocaleDateString();
    },

    async _loadOfflineBooks() {
      this.offlineLoading = true;
      try {
        await window.PiMediaOffline?.init?.();
        this.offlineBooks = await window.PiMediaOffline.listBooks();
        this._syncOfflineBookMap();
        await this._loadOfflineAudiobooks();
        this.offlineStatus = this.offlineBooks.length
          ? `${this.offlineBooks.length} saved book${this.offlineBooks.length === 1 ? '' : 's'} available offline.`
          : 'No books saved offline yet.';
      } catch (e) {
        this.offlineBooks = [];
        this.offlineBookMap = {};
        this.offlineStatus = e.message || 'Offline storage unavailable';
      } finally {
        this.offlineLoading = false;
      }
    },

    _syncOfflineBookMap() {
      const next = {};
      for (const book of this.offlineBooks || []) {
        if (book?.rel) next[book.rel] = true;
        if (book?.id) next[book.id] = true;
      }
      this.offlineBookMap = next;
    },

    bookOfflineKey(item) {
      return window.PiMediaOffline?.bookKey?.(item?.rel || item?.path || item?.id || '') || '';
    },

    isBookOffline(item) {
      const rel = item?.rel || item?.path || '';
      const key = this.bookOfflineKey(item);
      return !!(this.offlineBookMap[rel] || this.offlineBookMap[key]);
    },

    offlineBookMeta(item) {
      const bits = [
        (item.ext || '').toUpperCase(),
        item.size ? this.fmtSize(item.size) : '',
        item.saved_at ? `Saved ${this.fmtRecentWhen(item.saved_at)}` : '',
      ].filter(Boolean);
      return bits.join(' · ') || 'Saved offline';
    },

    async saveBookOffline(item) {
      if (!item?.rel || this.offlineProgress[item.rel]) return null;
      const jobId = `book:${item.rel}`;
      Alpine.store('offlineDownloads')?.upsert({
        id: jobId,
        kind: 'book',
        title: item.name || item.filename || 'Book',
        subtitle: 'Saving book offline',
        status: 'active',
      });
      this.offlineProgress = { ...this.offlineProgress, [item.rel]: 'Saving…' };
      try {
        let coverUrl = '';
        try { coverUrl = this.bookRealCoverUrl(item) || ''; } catch { /* the offline copy finds its own cover */ }
        await window.PiMediaOffline.saveBook(coverUrl ? { ...item, coverUrl } : item, (progress) => {
          Alpine.store('offlineDownloads')?.upsert({
            id: jobId,
            kind: 'book',
            title: item.name || item.filename || 'Book',
            subtitle: 'Saving book offline',
            status: 'active',
            done: progress.saved || 0,
            total: progress.total || 1,
            progress: Math.round(((progress.saved || 0) / Math.max(1, progress.total || 1)) * 100),
          });
          this.offlineProgress = {
            ...this.offlineProgress,
            [item.rel]: progress?.total ? `Saving ${progress.saved}/${progress.total}` : 'Saving…',
          };
        });
        await this._loadOfflineBooks();
        try {
          const deviceKind = matchMedia('(max-width: 700px)').matches ? 'Mobile browser' : 'Desktop browser';
          const tracked = await API.bookActivityRecord(item.rel, this.bookTitle(item), 'device_download', deviceKind);
          if (tracked?.activity) {
            item.book_activity = tracked.activity;
            if (this.selectedBook && this.bookLibraryItemKey(this.selectedBook) === this.bookLibraryItemKey(item)) {
              this.selectedBook = { ...this.selectedBook, book_activity: tracked.activity };
            }
            this.recentlyAdded = (this.recentlyAdded || []).map(row => row.rel === item.rel ? { ...row, book_activity: tracked.activity } : row);
          }
        } catch { /* the local copy still succeeds if activity tracking is offline */ }
        Alpine.store('offlineDownloads')?.complete(jobId, { title: item.name || item.filename || 'Book', subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${item.name || item.filename || 'Book'}`, 'ok', 5000);
        return this.offlineBooks.find(book => book.rel === item.rel || book.path === item.rel || book.id === this.bookOfflineKey(item)) || null;
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save book offline', { title: item.name || item.filename || 'Book' });
        Alpine.store('app').toast(e.message || 'Could not save book offline', 'bad', 7000);
        return null;
      } finally {
        const next = { ...this.offlineProgress };
        delete next[item.rel];
        this.offlineProgress = next;
      }
    },

    async openOfflineBook(item) {
      try {
        const record = item.id ? item : await window.PiMediaOffline.getBook(item.rel || item.path);
        const ext = String(record?.ext || item?.ext || '').toLowerCase();
        if (['pdf', 'txt', 'html', 'htm', 'epub'].includes(ext)) {
          let result;
          if (ext === 'epub') {
            result = await window.PiMediaOffline.bookArrayBuffer(record);
          } else {
            result = await window.PiMediaOffline.bookReaderUrl(record);
          }
          this.destroyBookReader(false);
          if (String(this.bookReaderUrl || '').startsWith('blob:')) URL.revokeObjectURL(this.bookReaderUrl);
          this.bookReaderItem = result.item;
          this.bookReaderUrl = result.url || '';
          this.bookReaderBuffer = result.buffer || null;
          this.bookReaderKind = ext === 'epub' ? 'epub' : 'frame';
          this.bookReaderInvalid = false;
          this.bookReaderRemoveConfirm = false;
          this.bookReaderProgress = 0;
          this.bookReaderLocation = ext === 'epub' ? 'Opening book' : (ext === 'pdf' ? 'PDF document' : 'Document');
          this.bookReaderChromeVisible = true;
          this.bookReaderStatus = ext === 'epub'
            ? 'Opening EPUB from offline storage...'
            : (ext === 'pdf' ? 'PDF loaded from offline storage' : 'Book loaded from offline storage');
          this.setSection('reader');
          if (ext === 'epub') await this.renderEpubReader();
          return;
        }
        this.bookReaderInvalid = true;
        this.bookReaderStatus = `${String(ext || 'This format').toUpperCase()} cannot be rendered safely inside the browser. PiMedia will look for an EPUB or PDF edition instead.`;
        Alpine.store('app').toast(this.bookReaderStatus, 'warn', 7000);
        return false;
      } catch (e) {
        this.bookReaderInvalid = true;
        this.bookReaderStatus = e.message || 'Could not open this downloaded book.';
        Alpine.store('app').toast(e.message || 'Could not open offline book', 'bad', 7000);
      }
    },

    async openStreamedBook(item) {
      const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!rel) throw new Error('Book path is missing');
      const ext = String(item?.ext || rel.split('.').pop() || '').replace(/^\./, '').toLowerCase();
      const url = `/api/v1/books/file?path=${encodeURIComponent(rel)}&disposition=inline`;
      const token = localStorage.getItem('hl_token') || '';
      this.bookReaderBusy = true;
      this.bookReaderStatus = 'Opening book…';
      let res;
      try {
        res = await fetch(url, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
      } finally {
        this.bookReaderBusy = false;
      }
      if (!res.ok) throw new Error(res.status === 404 ? 'This book file is missing from the library.' : 'Could not load this book from the server.');
      const blob = await res.blob();
      this.destroyBookReader(false);
      if (String(this.bookReaderUrl || '').startsWith('blob:')) URL.revokeObjectURL(this.bookReaderUrl);
      this.bookReaderItem = { ...item, rel, ext, title: this.bookTitle(item), streamed: true };
      this.bookReaderBuffer = ext === 'epub' ? await blob.arrayBuffer() : null;
      this.bookReaderUrl = ext === 'epub' ? '' : URL.createObjectURL(blob);
      this.bookReaderKind = ext === 'epub' ? 'epub' : 'frame';
      this.bookReaderInvalid = false;
      this.bookReaderRemoveConfirm = false;
      this.bookReaderProgress = 0;
      this.bookReaderLocation = ext === 'epub' ? 'Opening book' : (ext === 'pdf' ? 'PDF document' : 'Document');
      this.bookReaderChromeVisible = true;
      this.bookReaderStatus = ext === 'epub' ? 'Opening EPUB…' : 'Book loaded';
      this.setSection('reader');
      if (ext === 'epub') await this.renderEpubReader();
    },

    bookReaderProgressKey(item = this.bookReaderItem) {
      const user = String(Alpine.store('app')?.user?.username || Alpine.store('app')?.user?.id || 'local');
      const identity = String(item?.rel || item?.path || item?.id || item?.filename || item?.name || 'book');
      return `hl_book_reader_progress_v1:${user}:${identity}`;
    },

    loadBookReaderProgress(item = this.bookReaderItem) {
      try {
        const saved = JSON.parse(localStorage.getItem(this.bookReaderProgressKey(item)) || 'null');
        return saved && typeof saved === 'object' ? saved : null;
      } catch { return null; }
    },

    saveBookReaderProgress(extra = {}) {
      if (!this.bookReaderItem) return;
      clearTimeout(this._bookReaderProgressSaveTimer);
      const key = this.bookReaderProgressKey();
      const payload = {
        renderer: this.bookReaderRenderer,
        progress: this.bookReaderProgress,
        location: this.bookReaderLocation,
        spineIndex: this.bookReaderSpineIndex,
        scrollRatio: this.bookReaderScrollMax > 0 ? this.bookReaderScrollTop / this.bookReaderScrollMax : 0,
        updatedAt: Date.now(),
        ...extra,
      };
      const write = () => {
        try {
          localStorage.setItem(key, JSON.stringify(payload));
        } catch {}
      };
      this._bookReaderProgressSaveTimer = window.setTimeout(write, 120);
    },

    bookReaderCanOpen(item = {}) {
      const ext = String(item?.ext || item?.extension || item?.format || item?.filename?.split('.').pop() || item?.rel?.split('.').pop() || '').replace(/^\./, '').toLowerCase();
      return ['epub', 'pdf', 'txt', 'html', 'htm'].includes(ext);
    },

    async findReadableBookEdition(item) {
      const q = this.bookSearchQuery(item);
      if (!q) return null;
      try {
        const data = await this.searchOceanEditions(q, 20);
        const rows = (data.results || []).map(row => ({ ...row, _src: row.source || 'oceanofpdf' }));
        const readable = this.matchingBookEditions(item, rows).find(row => this.bookReaderCanOpen(row));
        if (!readable) return null;
        const result = await this.downloadBook(readable, { silentProviderError: true });
        return result?.item?.rel ? { ...readable, ...result.item, _kind: 'book' } : null;
      } catch {
        return null;
      }
    },

    destroyBookReader(revokeUrl = true) {
      try { this._bookReaderRendition?.destroy?.(); } catch {}
      try { this._bookReaderBook?.destroy?.(); } catch {}
      this._bookReaderRendition = null;
      this._bookReaderBook = null;
      this._bookReaderZip = null;
      this._bookReaderFrame = null;
      this._bookReaderMeasureSeq = (this._bookReaderMeasureSeq || 0) + 1;
      this.bookReaderChapterChars = [];
      this.bookReaderPage = 0;
      this.bookReaderPages = 1;
      this.bookReaderAaOpen = false;
      this.bookReaderSpine = [];
      this.bookReaderSpineIndex = 0;
      this.bookReaderRenderer = '';
      this.clearBookReaderObjectUrls();
      if (revokeUrl && String(this.bookReaderUrl || '').startsWith('blob:')) URL.revokeObjectURL(this.bookReaderUrl);
    },

    async renderEpubReader() {
      if (!this.bookReaderUrl && !this.bookReaderBuffer) return;
      if ((!window.JSZip || !window.ePub) && window.PiMediaLoadEpubReader) {
        this.bookReaderBusy = true;
        this.bookReaderStatus = 'Loading the EPUB reader...';
        try {
          await window.PiMediaLoadEpubReader();
        } catch (error) {
          this.bookReaderStatus = error.message || 'Could not load the EPUB reader.';
          Alpine.store('app').toast(this.bookReaderStatus, 'bad', 7000);
          this.bookReaderBusy = false;
          return;
        }
        this.bookReaderBusy = false;
      }
      await Alpine.nextTick();
      await new Promise(resolve => requestAnimationFrame(resolve));
      const host = this.$refs?.bookReaderHost;
      if (!host) {
        this.bookReaderStatus = 'Reader surface is not ready. Close and open the book again.';
        return;
      }
      if (this.bookReaderBuffer && window.JSZip) {
        try {
          await this.renderZipEpubReader(host);
          return;
        } catch (e) {
          this.bookReaderStatus = e.message || 'Could not render EPUB directly. Trying fallback reader...';
        }
      }
      if (!window.ePub) {
        this.bookReaderStatus = window.JSZip
          ? 'Could not open this EPUB in the in-app reader. Try Open Outside App.'
          : 'EPUB reader is not loaded. Refresh once online to update the app shell.';
        return;
      }
      this.bookReaderBusy = true;
      try {
        host.innerHTML = '';
        const sources = [this.bookReaderBuffer, this.bookReaderUrl].filter(Boolean);
        let lastError = null;
        for (const source of sources) {
          try {
            host.innerHTML = '';
            const input = source instanceof ArrayBuffer ? source.slice(0) : source;
            const book = window.ePub(input, { openAs: 'epub' });
            const rendition = book.renderTo(host, {
              width: '100%',
              height: '100%',
              spread: 'none',
              flow: 'paginated',
              manager: 'default',
            });
            this._bookReaderBook = book;
            this._bookReaderRendition = rendition;
            rendition.on?.('relocated', (location) => {
              const percentage = Number(location?.start?.percentage);
              if (Number.isFinite(percentage)) this.bookReaderProgress = Math.round(percentage * 100);
              const page = location?.start?.displayed;
              this.bookReaderLocation = page?.page && page?.total
                ? `Page ${page.page} of ${page.total}`
                : `${this.bookReaderProgress}%`;
              const href = String(location?.start?.href || '').split('#')[0];
              const chapterIndex = this.bookReaderSpine.findIndex(chapter => String(chapter.href || chapter.path || '').split('#')[0] === href);
              if (chapterIndex >= 0) this.bookReaderSpineIndex = chapterIndex;
              this.saveBookReaderProgress({ cfi: location?.start?.cfi || '', href: location?.start?.href || '' });
            });
            rendition.on?.('rendered', () => {
              rendition.getContents?.().forEach?.(content => this.installBookReaderContentControls(content?.document));
            });
            this.applyBookReaderTheme();
            await Promise.race([
              rendition.display(this.loadBookReaderProgress()?.cfi || this.loadBookReaderProgress()?.href || undefined),
              new Promise((_, reject) => setTimeout(() => reject(new Error('EPUB reader timed out. Try Open Outside App.')), 10000)),
            ]);
            const spineItems = book.spine?.spineItems || [];
            if (!spineItems.length || !rendition.getContents?.().length) {
              throw new Error('This downloaded EPUB has no readable pages. Remove it and download another source.');
            }
            rendition.getContents?.().forEach?.(content => this.installBookReaderContentControls(content?.document));
            try {
              const navigation = await Promise.race([
                book.loaded.navigation,
                new Promise(resolve => setTimeout(() => resolve(null), 2500)),
              ]);
              const labels = new Map();
              const walk = rows => (rows || []).forEach(row => {
                const href = String(row.href || '').split('#')[0];
                if (href) labels.set(href, row.label || row.title || '');
                walk(row.subitems || row.children || []);
              });
              walk(navigation?.toc || []);
              this.bookReaderSpine = spineItems.map((chapter, index) => ({
                href: chapter.href,
                cfi: chapter.cfiBase || '',
                label: labels.get(String(chapter.href || '').split('#')[0]) || `Chapter ${index + 1}`,
              }));
              this.bookReaderRenderer = 'epubjs';
            } catch {}
            lastError = null;
            break;
          } catch (error) {
            lastError = error;
            try { this._bookReaderRendition?.destroy?.(); } catch {}
            try { this._bookReaderBook?.destroy?.(); } catch {}
            this._bookReaderRendition = null;
            this._bookReaderBook = null;
          }
        }
        if (lastError) throw lastError;
        if (!this.bookReaderSpine.length) throw new Error('This downloaded EPUB has no readable pages. Remove it and download another source.');
        this.bookReaderInvalid = false;
        this.bookReaderStatus = 'EPUB loaded';
      } catch (e) {
        this.bookReaderInvalid = true;
        this.bookReaderStatus = e.message || 'This downloaded EPUB has no readable pages. Remove it and download another source.';
        Alpine.store('app').toast(this.bookReaderStatus, 'bad', 7000);
      } finally {
        this.bookReaderBusy = false;
      }
    },

    clearBookReaderObjectUrls() {
      for (const url of this._bookReaderObjectUrls || []) {
        try { URL.revokeObjectURL(url); } catch {}
      }
      this._bookReaderObjectUrls = [];
    },

    epubDir(path = '') {
      const clean = String(path || '').replace(/\\/g, '/');
      const idx = clean.lastIndexOf('/');
      return idx >= 0 ? clean.slice(0, idx) : '';
    },

    epubJoin(base = '', href = '') {
      const raw = String(href || '').split('#')[0].split('?')[0].replace(/\\/g, '/');
      if (!raw || /^[a-z][a-z0-9+.-]*:/i.test(raw) || raw.startsWith('data:') || raw.startsWith('#')) return raw;
      const parts = `${base ? base.replace(/\/+$/, '') + '/' : ''}${raw}`.split('/');
      const out = [];
      for (const part of parts) {
        if (!part || part === '.') continue;
        if (part === '..') out.pop();
        else out.push(part);
      }
      return out.join('/');
    },

    epubZipFile(zip, path) {
      const clean = String(path || '').replace(/^\/+/, '');
      return zip.file(clean) || zip.file(decodeURIComponent(clean));
    },

    epubElements(doc, localName) {
      return Array.from(doc.getElementsByTagName('*')).filter(el => el.localName === localName);
    },

    epubMime(path = '') {
      const ext = String(path || '').split('.').pop().toLowerCase();
      const map = {
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        png: 'image/png',
        gif: 'image/gif',
        webp: 'image/webp',
        svg: 'image/svg+xml',
        css: 'text/css',
        html: 'text/html',
        xhtml: 'application/xhtml+xml',
      };
      return map[ext] || 'application/octet-stream';
    },

    async epubTocLabels(zip, manifest) {
      const labels = {};
      const add = (base, href, label) => {
        const path = this.epubJoin(base, String(href || '').split('#')[0]);
        const clean = String(label || '').replace(/\s+/g, ' ').trim();
        if (path && clean && !labels[path]) labels[path] = clean;
      };
      const navItem = Object.values(manifest).find(item => String(item.properties || '').split(/\s+/).includes('nav'));
      if (navItem) {
        try {
          const navText = await this.epubZipFile(zip, navItem.path)?.async('text');
          const navDoc = new DOMParser().parseFromString(navText || '', 'text/html');
          navDoc.querySelectorAll('nav a[href]').forEach(link => add(this.epubDir(navItem.path), link.getAttribute('href'), link.textContent));
        } catch {}
      }
      const ncxItem = Object.values(manifest).find(item => /ncx/i.test(item.mediaType || '') || /\.ncx$/i.test(item.path || ''));
      if (ncxItem) {
        try {
          const ncxText = await this.epubZipFile(zip, ncxItem.path)?.async('text');
          const ncxDoc = new DOMParser().parseFromString(ncxText || '', 'application/xml');
          this.epubElements(ncxDoc, 'navPoint').forEach(point => {
            const content = this.epubElements(point, 'content')[0];
            const text = this.epubElements(point, 'text')[0];
            add(this.epubDir(ncxItem.path), content?.getAttribute('src'), text?.textContent);
          });
        } catch {}
      }
      return labels;
    },

    async epubAssetUrl(zip, path) {
      const file = this.epubZipFile(zip, path);
      if (!file) return '';
      const blob = await file.async('blob');
      const typed = blob.type ? blob : new Blob([blob], { type: this.epubMime(path) });
      const url = URL.createObjectURL(typed);
      this._bookReaderObjectUrls.push(url);
      return url;
    },

    async rewriteEpubCss(zip, basePath, css = '') {
      const matches = Array.from(css.matchAll(/url\((['"]?)(?!data:|https?:|blob:|#)([^'")]+)\1\)/gi));
      let out = css;
      for (const match of matches) {
        const assetPath = this.epubJoin(basePath, match[2]);
        const url = await this.epubAssetUrl(zip, assetPath).catch(() => '');
        if (url) out = out.replace(match[0], `url("${url}")`);
      }
      return out;
    },

    async renderZipEpubReader(host) {
      if (!this.bookReaderBuffer || !window.JSZip) throw new Error('EPUB contents are not available offline.');
      this.bookReaderBusy = true;
      this.bookReaderStatus = 'Preparing chapters…';
      try {
        const zip = await window.JSZip.loadAsync(this.bookReaderBuffer.slice(0));
        const containerFile = this.epubZipFile(zip, 'META-INF/container.xml');
        if (!containerFile) throw new Error('EPUB container metadata is missing.');
        const containerText = await containerFile.async('text');
        const containerDoc = new DOMParser().parseFromString(containerText, 'application/xml');
        const rootfile = this.epubElements(containerDoc, 'rootfile')[0];
        const opfPath = rootfile?.getAttribute('full-path') || '';
        if (!opfPath) throw new Error('EPUB package path is missing.');
        const opfFile = this.epubZipFile(zip, opfPath);
        if (!opfFile) throw new Error('EPUB package file is missing.');
        const opfText = await opfFile.async('text');
        const opfDoc = new DOMParser().parseFromString(opfText, 'application/xml');
        const opfBase = this.epubDir(opfPath);
        const manifest = {};
        for (const item of this.epubElements(opfDoc, 'item')) {
          const id = item.getAttribute('id') || '';
          const href = item.getAttribute('href') || '';
          if (!id || !href) continue;
          manifest[id] = {
            id,
            href,
            path: this.epubJoin(opfBase, href),
            mediaType: item.getAttribute('media-type') || '',
            properties: item.getAttribute('properties') || '',
          };
        }
        let spine = this.epubElements(opfDoc, 'itemref')
          .map(ref => manifest[ref.getAttribute('idref') || ''])
          .filter(Boolean)
          .filter(item => /x?html/i.test(item.mediaType) || /\.(xhtml|html?)$/i.test(item.path));
        if (!spine.length) {
          spine = Object.values(manifest).filter(item => /x?html/i.test(item.mediaType) || /\.(xhtml|html?)$/i.test(item.path));
        }
        if (!spine.length) throw new Error('No readable EPUB chapters were found.');
        const tocLabels = await this.epubTocLabels(zip, manifest);
        spine = spine.map((chapter, index) => ({
          ...chapter,
          label: tocLabels[chapter.path] || decodeURIComponent(String(chapter.href || '').split('/').pop() || '').replace(/\.(xhtml|html?)$/i, '').replace(/[_-]+/g, ' ').trim().replace(/^./, c => c.toUpperCase()) || `Chapter ${index + 1}`,
        }));
        this._bookReaderZip = zip;
        this.bookReaderRenderer = 'zip';
        this.bookReaderSpine = spine;
        const saved = this.loadBookReaderProgress();
        this.bookReaderSpineIndex = Math.max(0, Math.min(Number(saved?.spineIndex || 0), spine.length - 1));
        host.innerHTML = '';
        await this.displayZipEpubChapter(this.bookReaderSpineIndex, { scrollRatio: Number(saved?.scrollRatio || 0) });
        this.measureBookReaderChapters(zip, spine);
      } finally {
        this.bookReaderBusy = false;
      }
    },

    readerCleanEpubDocument(doc) {
      // OceanofPDF (and copies of its files) inject an "OceanofPDF.com" link
      // line at the top and bottom of every chapter. That line was the odd
      // first thing on every page, so it is removed before the chapter shows.
      const promo = /^(?:visit\s+|download\s+(?:more\s+)?(?:at\s+)?)?(?:https?:\/\/)?(?:www\.)?oceanofpdf\.com\.?$/i;
      const body = doc?.body;
      if (!body) return;
      for (const link of Array.from(body.querySelectorAll('a[href*="oceanofpdf" i]'))) {
        let node = link;
        while (node.parentElement && node.parentElement !== body && promo.test((node.parentElement.textContent || '').trim())) node = node.parentElement;
        node.remove();
      }
      for (const el of Array.from(body.querySelectorAll('p,div,span,i,em,b,strong,h1,h2,h3,h4,h5,h6'))) {
        if (el.isConnected && !el.querySelector('img,svg,image') && promo.test((el.textContent || '').trim())) el.remove();
      }
    },

    readerImageOnlySource(doc) {
      // A cover or plate page: one picture and next to no text. These used to
      // be stretched across several "pages"; now they are shown whole.
      const body = doc?.body;
      if (!body) return '';
      const text = (body.textContent || '').replace(/\s+/g, '').length;
      const images = Array.from(body.querySelectorAll('img, image'));
      if (images.length !== 1 || text > 40) return '';
      const el = images[0];
      return el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('xlink:href') || '';
    },

    bookReaderFontStack() {
      if (this.bookReaderFont === 'sans') return '-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,system-ui,sans-serif';
      if (this.bookReaderFont === 'original') return '';
      return '"New York","Iowan Old Style","Charter","Palatino Linotype",Palatino,Georgia,serif';
    },

    bookReaderMetrics(host) {
      const width = Math.max(280, host?.clientWidth || window.innerWidth || 1024);
      const height = Math.max(320, host?.clientHeight || window.innerHeight || 768);
      const scroll = this.bookReaderLayout === 'scroll';
      const spread = !scroll && width >= 1100 && height >= 560;
      const frameWidth = scroll ? width : Math.min(width, spread ? 1400 : 760);
      const side = spread ? 64 : (frameWidth < 520 ? 24 : 52);
      const top = width < 700 ? 64 : 76;
      const bottom = width < 700 ? 72 : 84;
      return { width, height, scroll, spread, frameWidth, side, top, bottom, columns: spread ? 2 : 1 };
    },

    async displayZipEpubChapter(index, opts = {}) {
      const zip = this._bookReaderZip;
      const chapter = this.bookReaderSpine[index];
      const host = this.$refs?.bookReaderHost;
      if (!zip || !chapter || !host) return;
      this.finishBookReaderPageTurn();
      this.bookReaderBusy = true;
      try {
        const file = this.epubZipFile(zip, chapter.path);
        if (!file) throw new Error('EPUB chapter file is missing.');
        const text = await file.async('text');
        const doc = new DOMParser().parseFromString(text, 'text/html');
        doc.querySelectorAll('script, iframe, frame, object, embed, base, form, meta[http-equiv]').forEach(node => node.remove());
        // The frame allows scripts so Safari runs PiMedia's own page-turn
        // listeners inside it (WebKit drops them in a script-less sandbox,
        // which is why clicking the text used to stop arrows and scrolling).
        // Book code still never runs: inline handlers are stripped here and
        // the frame's CSP blocks every script.
        doc.querySelectorAll('*').forEach(el => {
          for (const attr of Array.from(el.attributes)) {
            if (/^on/i.test(attr.name) || /^\s*javascript:/i.test(attr.value)) el.removeAttribute(attr.name);
          }
        });
        this.readerCleanEpubDocument(doc);
        const previousUrls = this._bookReaderObjectUrls || [];
        this._bookReaderObjectUrls = [];
        const basePath = this.epubDir(chapter.path);
        for (const link of Array.from(doc.querySelectorAll('link[rel~="stylesheet"][href]'))) {
          const cssPath = this.epubJoin(basePath, link.getAttribute('href'));
          const cssFile = this.epubZipFile(zip, cssPath);
          if (!cssFile) {
            link.remove();
            continue;
          }
          const style = doc.createElement('style');
          style.textContent = await this.rewriteEpubCss(zip, this.epubDir(cssPath), await cssFile.async('text'));
          link.replaceWith(style);
        }
        // Links inside the book (contents pages, footnotes, "next chapter")
        // used to be turned into blob URLs of the raw chapter file, so a tap
        // loaded that bare page into the reader frame: no book styling, and
        // the page arrows and scrolling stopped working. They now carry the
        // chapter path and are followed by the reader itself.
        for (const link of Array.from(doc.querySelectorAll('a[href]'))) {
          const value = String(link.getAttribute('href') || '').trim();
          if (!value) continue;
          if (/^(https?|mailto):/i.test(value)) {
            link.setAttribute('data-pm-external', value);
          } else if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) {
            const hash = value.indexOf('#');
            const file = hash >= 0 ? value.slice(0, hash) : value;
            const frag = hash >= 0 ? value.slice(hash + 1) : '';
            link.setAttribute('data-pm-href', `${file ? this.epubJoin(basePath, file) : chapter.path}#${frag}`);
          }
          link.setAttribute('href', '#');
        }
        for (const el of Array.from(doc.querySelectorAll('[src], [href], [xlink\\:href]'))) {
          if (el.localName === 'a') continue;
          for (const attr of ['src', 'href', 'xlink:href']) {
            const value = el.getAttribute(attr);
            if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('data:') || value.startsWith('#')) continue;
            const assetPath = this.epubJoin(basePath, value);
            const url = await this.epubAssetUrl(zip, assetPath).catch(() => '');
            if (url) el.setAttribute(attr, url);
          }
        }
        // SVG <image xlink:href> is namespaced, so the selector above misses it.
        // Cover pages use exactly that, which is why covers came up broken.
        const XLINK = 'http://www.w3.org/1999/xlink';
        for (const el of Array.from(doc.getElementsByTagName('image'))) {
          const value = el.getAttributeNS(XLINK, 'href') || el.getAttribute('xlink:href') || el.getAttribute('href') || '';
          if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('data:') || value.startsWith('#')) continue;
          const url = await this.epubAssetUrl(zip, this.epubJoin(basePath, value)).catch(() => '');
          if (!url) continue;
          el.setAttribute('href', url);
          try { el.setAttributeNS(XLINK, 'xlink:href', url); } catch {}
        }
        const title = doc.querySelector('title')?.textContent?.trim() || chapter.href || 'Chapter';
        if (!chapter.label || /^chapter \d+$/i.test(chapter.label)) {
          this.bookReaderSpine[index] = { ...chapter, label: title };
        }
        const coverSrc = this.readerImageOnlySource(doc);
        const styles = Array.from(doc.querySelectorAll('style')).map(style => style.textContent || '').join('\n');
        const body = coverSrc
          ? `<div class="pm-cover"><img src="${coverSrc.replace(/"/g, '&quot;')}" alt=""></div>`
          : (doc.body?.innerHTML || text);
        const theme = this.bookReaderThemeValues();
        const m = this.bookReaderMetrics(host);
        const fontPx = ((m.width < 700 ? 18 : 19) * this.bookReaderFontScale / 100).toFixed(2);
        const family = this.bookReaderFontStack();
        const familyRule = family ? `font-family:${family}!important;` : '';
        const familyChildren = family ? `#pm-flow p,#pm-flow div,#pm-flow span,#pm-flow li,#pm-flow blockquote{font-family:inherit!important;}` : '';
        const imageMax = Math.max(160, m.height - m.top - m.bottom);
        const layout = m.scroll
          ? `#pm-viewport{position:fixed;inset:0;overflow-y:auto;overflow-x:hidden;scrollbar-width:none;}
             #pm-viewport::-webkit-scrollbar{display:none;}
             #pm-flow{box-sizing:border-box;max-width:720px;margin:0 auto;padding:${m.top}px ${m.side}px ${m.bottom + 40}px;}`
          : `#pm-viewport{position:fixed;inset:0;overflow:hidden;}
             #pm-flow{box-sizing:border-box;height:100%;padding:${m.top}px ${m.side}px ${m.bottom}px;column-count:${coverSrc ? 1 : m.columns};column-gap:${m.side * 2}px;column-fill:auto;transition:transform .42s cubic-bezier(.22,.8,.25,1);will-change:transform;}`;
        const iframe = document.createElement('iframe');
        iframe.className = 'offlineBookZipFrame';
        iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
        iframe.title = title;
        iframe.style.width = `${m.frameWidth}px`;
        iframe.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; img-src blob: data:; media-src blob: data:; font-src blob: data:; style-src 'unsafe-inline' blob: data:"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style><style id="pimedia-reader-overrides">
          :root{color-scheme:${theme.scheme};}
          html,body{margin:0!important;padding:0!important;height:100%!important;overflow:hidden!important;background:${theme.bg}!important;max-width:none!important;}
          ${layout}
          #pm-flow{color:${theme.text}!important;font-size:${fontPx}px!important;line-height:1.62!important;${familyRule}overflow-wrap:break-word;hyphens:auto;-webkit-hyphens:auto;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;}
          ${familyChildren}
          #pm-flow *{color:inherit;background-color:transparent!important;max-width:100%;}
          #pm-flow p,#pm-flow li,#pm-flow blockquote,#pm-flow dd,#pm-flow dt,#pm-flow td,#pm-flow th{font-size:inherit!important;line-height:inherit!important;}
          #pm-flow p{margin-top:0;margin-bottom:.15em;orphans:2;widows:2;}
          #pm-flow h1,#pm-flow h2,#pm-flow h3{line-height:1.2;break-after:avoid;text-wrap:balance;}
          #pm-flow img,#pm-flow svg{max-width:100%!important;max-height:${imageMax}px!important;height:auto!important;width:auto;object-fit:contain;break-inside:avoid;}
          #pm-flow a{color:${theme.link};}
          .pm-cover{height:${m.scroll ? `${imageMax}px` : '100%'};display:flex;align-items:center;justify-content:center;}
          .pm-cover img{max-height:100%!important;max-width:100%!important;width:auto!important;height:auto!important;border-radius:6px;box-shadow:0 18px 50px rgba(0,0,0,.35);}
          ::selection{background:${theme.selection};}
          .pm-turn{position:fixed;top:0;bottom:0;left:0;width:100%;overflow:hidden;background:${theme.bg};transform-origin:0 50%;-webkit-backface-visibility:hidden;backface-visibility:hidden;pointer-events:none;z-index:3;will-change:transform;box-shadow:0 0 40px rgba(0,0,0,.28);}
          .pm-turn #pm-flow{transition:none!important;}
          .pm-turn-gloss{position:absolute;inset:0;opacity:0;pointer-events:none;}
          .pm-turn-shade{position:fixed;inset:0;background:#000;opacity:0;pointer-events:none;z-index:2;}
        </style></head><body><div id="pm-viewport"><div id="pm-flow">${body}</div></div></body></html>`;
        const target = opts.atEnd ? 1 : Math.max(0, Math.min(1, Number(opts.fraction ?? opts.scrollRatio ?? 0)));
        await new Promise(resolve => {
          iframe.addEventListener('load', () => {
            try {
              this.installBookReaderContentControls(iframe.contentDocument);
              this._bookReaderFrame = iframe;
              const flow = iframe.contentDocument?.getElementById('pm-flow');
              const viewport = iframe.contentDocument?.getElementById('pm-viewport');
              if (m.scroll) {
                viewport?.addEventListener('scroll', () => this.updateZipBookReaderProgress(), { passive: true });
                const max = Math.max(0, (viewport?.scrollHeight || 0) - (viewport?.clientHeight || 0));
                if (viewport) viewport.scrollTop = max * target;
                this.bookReaderPage = 0;
                this.bookReaderPages = 1;
              } else if (flow && viewport) {
                const pageWidth = Math.max(1, viewport.clientWidth);
                const pages = Math.max(1, Math.ceil((flow.scrollWidth - 2) / pageWidth));
                this.bookReaderPages = pages;
                this.bookReaderPage = Math.round(target * (pages - 1));
                flow.style.transition = 'none';
                flow.style.transform = `translateX(${-this.bookReaderPage * pageWidth}px)`;
                void flow.offsetWidth;
                flow.style.transition = '';
                // The page is moved with a transform. If the browser scrolls
                // the hidden viewport itself (focus, text selection, find),
                // the two add up and pages land in the wrong place.
                viewport.addEventListener('scroll', () => {
                  if (viewport.scrollLeft || viewport.scrollTop) { viewport.scrollLeft = 0; viewport.scrollTop = 0; }
                }, { passive: true });
              }
              // Pictures finish loading after the page is measured and can
              // add pages; count again so Next reaches the real last page.
              Array.from(iframe.contentDocument?.images || []).forEach(img => {
                if (!img.complete) img.addEventListener('load', () => this.zipReaderMeasurePages(), { once: true });
              });
              if (opts.anchor) this.zipReaderGoToAnchor(opts.anchor, false);
            } catch {}
            resolve();
          }, { once: true });
          host.innerHTML = '';
          host.appendChild(iframe);
        });
        for (const url of previousUrls) { try { URL.revokeObjectURL(url); } catch {} }
        this.bookReaderSpineIndex = index;
        this.updateZipBookReaderProgress();
        requestAnimationFrame(() => iframe.classList.add('is-ready'));
      } catch (e) {
        this.bookReaderStatus = e.message || 'Could not display EPUB chapter.';
        Alpine.store('app').toast(this.bookReaderStatus, 'bad', 7000);
      } finally {
        this.bookReaderBusy = false;
        const queued = this._bookReaderQueuedTurn;
        this._bookReaderQueuedTurn = 0;
        if (queued > 0) window.setTimeout(() => this.bookReaderNext(), 0);
        else if (queued < 0) window.setTimeout(() => this.bookReaderPrev(), 0);
      }
    },

    zipReaderSurface() {
      const doc = this._bookReaderFrame?.contentDocument;
      return { doc, flow: doc?.getElementById('pm-flow'), viewport: doc?.getElementById('pm-viewport') };
    },

    zipReaderChapterFraction() {
      if (this.bookReaderLayout === 'scroll') {
        const { viewport } = this.zipReaderSurface();
        const max = Math.max(0, (viewport?.scrollHeight || 0) - (viewport?.clientHeight || 0));
        return max > 0 ? Math.min(1, (viewport.scrollTop || 0) / max) : 0;
      }
      return this.bookReaderPages > 1 ? this.bookReaderPage / (this.bookReaderPages - 1) : 0;
    },

    zipReaderMeasurePages() {
      if (this.bookReaderLayout === 'scroll') return this.bookReaderPages;
      const { flow, viewport } = this.zipReaderSurface();
      if (!flow || !viewport) return this.bookReaderPages;
      const pageWidth = Math.max(1, viewport.clientWidth);
      const pages = Math.max(1, Math.ceil((flow.scrollWidth - 2) / pageWidth));
      if (pages !== this.bookReaderPages) {
        this.bookReaderPages = pages;
        if (this.bookReaderPage > pages - 1) this.bookReaderPage = pages - 1;
        this.updateZipBookReaderProgress();
      }
      return pages;
    },

    // Show the page (or scroll position) holding an element of this chapter.
    zipReaderGoToAnchor(id, animate = true) {
      const { doc, flow, viewport } = this.zipReaderSurface();
      if (!doc || !flow || !viewport || !id) return false;
      let target = null;
      try { target = doc.getElementById(decodeURIComponent(id)) || doc.getElementById(id); } catch { target = doc.getElementById(id); }
      if (!target) target = doc.querySelector(`[name="${String(id).replace(/["\\]/g, '')}"]`);
      if (!target || !flow.contains(target)) return false;
      if (this.bookReaderLayout === 'scroll') {
        const top = target.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop - 24;
        viewport.scrollTo({ top: Math.max(0, top), behavior: animate ? 'smooth' : 'auto' });
        window.setTimeout(() => this.updateZipBookReaderProgress(), animate ? 320 : 0);
        return true;
      }
      this.finishBookReaderPageTurn();
      this.zipReaderMeasurePages();
      const pageWidth = Math.max(1, viewport.clientWidth);
      const x = target.getBoundingClientRect().left - flow.getBoundingClientRect().left;
      const page = Math.max(0, Math.min(this.bookReaderPages - 1, Math.floor((x + 2) / pageWidth)));
      if (page === this.bookReaderPage) return true;
      if (animate) return this.zipReaderGoToPage(page);
      this.bookReaderPage = page;
      flow.style.transition = 'none';
      flow.style.transform = `translateX(${-page * pageWidth}px)`;
      void flow.offsetWidth;
      flow.style.transition = '';
      this.updateZipBookReaderProgress();
      return true;
    },

    // A tapped link inside the book: another chapter, a footnote, or a web page.
    async followBookReaderLink(link) {
      const external = link?.getAttribute?.('data-pm-external');
      if (external) {
        window.open(external, '_blank', 'noopener,noreferrer');
        return;
      }
      const ref = String(link?.getAttribute?.('data-pm-href') || '');
      if (!ref || this.bookReaderRenderer !== 'zip') return;
      const hash = ref.indexOf('#');
      const path = hash >= 0 ? ref.slice(0, hash) : ref;
      const anchor = hash >= 0 ? ref.slice(hash + 1) : '';
      const same = value => {
        const a = String(value || '');
        let b = a;
        try { b = decodeURIComponent(a); } catch {}
        return [a, b];
      };
      const [want, wantDecoded] = same(path);
      const index = this.bookReaderSpine.findIndex(chapter => {
        const [have, haveDecoded] = same(chapter.path);
        return have === want || haveDecoded === wantDecoded;
      });
      if (index < 0) return;
      if (index === this.bookReaderSpineIndex) {
        if (anchor) this.zipReaderGoToAnchor(anchor, true);
        return;
      }
      if (this.bookReaderBusy) return;
      await this.displayZipEpubChapter(index, anchor ? { anchor } : {});
      this.saveBookReaderProgress();
    },

    zipReaderGoToPage(page) {
      const { doc, flow, viewport } = this.zipReaderSurface();
      if (!flow || !viewport) return false;
      this.zipReaderMeasurePages();
      const next = Math.max(0, Math.min(this.bookReaderPages - 1, page));
      if (next === this.bookReaderPage) return false;
      const from = this.bookReaderPage;
      this.bookReaderPage = next;
      const effect = this.bookReaderTurnEffect();
      if (effect === 'curl') {
        this.playBookReaderPageTurn(doc, flow, viewport, from, next);
      } else {
        this.finishBookReaderPageTurn();
        flow.style.transition = effect === 'slide' ? '' : 'none';
        flow.style.transform = `translateX(${-next * viewport.clientWidth}px)`;
      }
      this.updateZipBookReaderProgress();
      return true;
    },

    bookReaderTurnEffect() {
      let reduce = false;
      try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch {}
      if (reduce) return 'none';
      return ['curl', 'slide', 'none'].includes(this.bookReaderTurnStyle) ? this.bookReaderTurnStyle : 'curl';
    },

    setBookReaderTurnStyle(style) {
      this.bookReaderTurnStyle = ['curl', 'slide', 'none'].includes(style) ? style : 'curl';
      try { localStorage.setItem('hl_book_reader_turn', this.bookReaderTurnStyle); } catch {}
    },

    finishBookReaderPageTurn() {
      const turn = this._bookReaderTurn;
      this._bookReaderTurn = null;
      if (turn) turn.done();
    },

    // Page turn, drawn with copies of the page laid over the real one (which
    // only ever jumps, so progress and taps stay exact). On a two-page spread
    // the right page lifts at the spine and lands as the new left page, like
    // a paper book; going back flips the other way. A single page swings away
    // around its left edge (or swings back in when going back).
    playBookReaderPageTurn(doc, flow, viewport, from, to) {
      this.finishBookReaderPageTurn();
      const W = viewport.clientWidth;
      const forward = to > from;
      const made = [];
      const place = (el, index) => {
        el.style.transition = 'none';
        el.style.transform = `translateX(${-index * W}px)`;
      };
      try {
        const spread = Number(doc.defaultView?.getComputedStyle?.(flow)?.columnCount) === 2 && W >= 700;
        const piece = (index, left, width, origin, spineSide) => {
          const el = doc.createElement('div');
          el.className = 'pm-turn';
          el.style.left = `${left}px`;
          el.style.width = `${width}px`;
          el.style.transformOrigin = origin;
          const copy = flow.cloneNode(true);
          copy.style.position = 'absolute';
          copy.style.top = '0';
          copy.style.left = `${-left}px`;
          copy.style.width = `${W}px`;
          place(copy, index);
          el.appendChild(copy);
          const gloss = doc.createElement('div');
          gloss.className = 'pm-turn-gloss';
          gloss.style.background = `linear-gradient(to ${spineSide}, rgba(0,0,0,.04), rgba(0,0,0,.34))`;
          el.appendChild(gloss);
          doc.body.appendChild(el);
          made.push(el);
          return { el, gloss };
        };
        const shade = doc.createElement('div');
        shade.className = 'pm-turn-shade';
        // Copies go after the viewport, so getElementById('pm-flow') still
        // finds the real page.
        doc.body.appendChild(shade);
        made.unshift(shade);
        const P = 'perspective(2400px) ';
        const rot = deg => `${P}rotateY(${deg}deg)`;
        const anims = [];
        let afterward = null;
        if (spread) {
          const half = W / 2;
          const T = 640;
          const lift = { duration: T / 2, easing: 'cubic-bezier(.45,0,.85,.55)', fill: 'forwards' };
          const land = { duration: T / 2, delay: T / 2, easing: 'cubic-bezier(.15,.45,.55,1)', fill: 'both' };
          let front;
          let back;
          if (forward) {
            piece(from, 0, half, '100% 50%', 'right').el.style.boxShadow = 'none';
            front = piece(from, half, half, '0 50%', 'left');
            back = piece(to, 0, half, '100% 50%', 'right');
            anims.push(front.el.animate({ transform: [rot(0), rot(-90)] }, lift));
            anims.push(back.el.animate({ transform: [rot(90), rot(0)] }, land));
          } else {
            piece(from, half, half, '0 50%', 'left').el.style.boxShadow = 'none';
            front = piece(from, 0, half, '100% 50%', 'right');
            back = piece(to, half, half, '0 50%', 'left');
            anims.push(front.el.animate({ transform: [rot(0), rot(90)] }, lift));
            anims.push(back.el.animate({ transform: [rot(-90), rot(0)] }, land));
          }
          anims.push(front.gloss.animate({ opacity: [0, 1] }, lift));
          anims.push(back.gloss.animate({ opacity: [1, 0] }, land));
          anims.push(shade.animate({ opacity: [.28, 0] }, { duration: T, easing: 'ease-out', fill: 'forwards' }));
          place(flow, to);
        } else {
          const T = 560;
          const timing = { duration: T, easing: forward ? 'cubic-bezier(.4,.05,.6,.95)' : 'cubic-bezier(.3,.6,.35,1)', fill: 'forwards' };
          const sheet = piece(forward ? from : to, 0, W, '0 50%', 'left');
          anims.push(sheet.el.animate({ transform: forward ? [rot(0), rot(-100)] : [rot(-100), rot(0)] }, timing));
          anims.push(sheet.gloss.animate({ opacity: forward ? [0, 1] : [1, 0] }, timing));
          anims.push(shade.animate({ opacity: forward ? [.32, 0] : [0, .32] }, timing));
          if (forward) place(flow, to);
          else afterward = () => place(flow, to);
        }
        let finished = false;
        const turn = {
          done: () => {
            if (finished) return;
            finished = true;
            anims.forEach(a => { try { a.cancel(); } catch {} });
            afterward?.();
            made.forEach(el => el.remove());
          },
        };
        this._bookReaderTurn = turn;
        Promise.all(anims.map(a => a.finished)).then(() => {
          if (this._bookReaderTurn === turn) this._bookReaderTurn = null;
          turn.done();
        }).catch(() => {});
      } catch {
        made.forEach(el => el.remove());
        place(flow, to);
      }
    },

    // Mouse wheel and trackpad: in "Turn pages" one scroll gesture turns one
    // page (down = next, up = previous). In "Scroll" layout the page scrolls
    // as normal, and scrolling on past the end of a chapter opens the next one.
    handleBookReaderWheel(event) {
      if (!this.bookReaderItem || this.bookReaderKind !== 'epub' || this.bookReaderRenderer !== 'zip') return;
      if (this.bookReaderAaOpen || this.bookReaderChapterOpen || event.ctrlKey) return;
      const unit = event.deltaMode === 1 ? 32 : (event.deltaMode === 2 ? 600 : 1);
      const dy = Number(event.deltaY || 0) * unit;
      const dx = Number(event.deltaX || 0) * unit;
      const delta = Math.abs(dy) >= Math.abs(dx) ? dy : dx;
      if (!delta) return;
      const g = this._bookReaderWheel || (this._bookReaderWheel = { sum: 0, locked: false, timer: 0, at: 0, last: 0 });
      const now = Date.now();
      const scroll = this.bookReaderLayout === 'scroll';
      if (scroll) {
        const { viewport } = this.zipReaderSurface();
        if (!viewport) return;
        const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        const atEdge = delta > 0 ? viewport.scrollTop >= max - 2 : viewport.scrollTop <= 2;
        if (!atEdge) { g.sum = 0; return; }
      } else {
        event.preventDefault?.();
      }
      clearTimeout(g.timer);
      g.timer = window.setTimeout(() => { g.sum = 0; g.locked = false; g.last = 0; }, 200);
      const size = Math.abs(delta);
      // Trackpad momentum keeps sending smaller and smaller deltas; a fresh,
      // bigger push after a moment is a new gesture even without a pause.
      if (g.locked && now - g.at > 320 && size > Math.max(24, g.last * 1.6)) g.locked = false;
      // A mouse wheel sends whole "notches" (line mode, or round steps of
      // about 100px) with no momentum: each notch is its own page turn once
      // the last turn has started, so turning several pages quickly works.
      const notch = event.deltaMode === 1 || (Number.isInteger(dy) && !dx && Math.abs(dy) >= 50 && Math.abs(dy) % 50 === 0);
      if (g.locked && notch && now - g.at > 180) { g.locked = false; g.sum = 0; }
      g.last = size;
      if (g.locked) return;
      if (g.sum && Math.sign(g.sum) !== Math.sign(delta)) g.sum = 0;
      g.sum += delta;
      if (Math.abs(g.sum) < (scroll ? 260 : (notch ? 1 : 36))) return;
      const forward = g.sum > 0;
      g.sum = 0;
      g.locked = true;
      g.at = now;
      if (forward) this.bookReaderNext();
      else this.bookReaderPrev();
    },

    async measureBookReaderChapters(zip, spine) {
      const seq = (this._bookReaderMeasureSeq || 0) + 1;
      this._bookReaderMeasureSeq = seq;
      const sizes = [];
      for (const chapter of spine) {
        try {
          const text = await this.epubZipFile(zip, chapter.path)?.async('text');
          sizes.push(String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').length);
        } catch {
          sizes.push(0);
        }
        if (this._bookReaderMeasureSeq !== seq) return;
      }
      this.bookReaderChapterChars = sizes;
      this.updateZipBookReaderProgress();
    },

    bookReaderBookFraction(index = this.bookReaderSpineIndex, part = 0) {
      const sizes = this.bookReaderChapterChars || [];
      const total = sizes.reduce((sum, n) => sum + n, 0);
      if (total > 0 && sizes.length === this.bookReaderSpine.length) {
        const before = sizes.slice(0, index).reduce((sum, n) => sum + n, 0);
        return Math.min(1, (before + part * (sizes[index] || 0)) / total);
      }
      return Math.min(1, (index + part) / Math.max(1, this.bookReaderSpine.length));
    },

    async seekBookReaderPercent(value) {
      const target = Math.max(0, Math.min(1, Number(value) / 100));
      if (this.bookReaderRenderer !== 'zip' || !this.bookReaderSpine.length) return;
      const sizes = this.bookReaderChapterChars || [];
      const total = sizes.reduce((sum, n) => sum + n, 0);
      let index = Math.min(this.bookReaderSpine.length - 1, Math.floor(target * this.bookReaderSpine.length));
      let part = 0;
      if (total > 0 && sizes.length === this.bookReaderSpine.length) {
        let seen = 0;
        index = sizes.length - 1;
        for (let i = 0; i < sizes.length; i++) {
          if (seen + sizes[i] >= target * total) { index = i; part = sizes[i] ? (target * total - seen) / sizes[i] : 0; break; }
          seen += sizes[i];
        }
      }
      await this.displayZipEpubChapter(index, { fraction: part });
    },

    canBookReaderPrev() {
      if (this.bookReaderRenderer !== 'zip') return !!this._bookReaderRendition;
      if (this.bookReaderLayout === 'scroll') return this.bookReaderScrollTop > 4 || this.bookReaderSpineIndex > 0;
      return this.bookReaderPage > 0 || this.bookReaderSpineIndex > 0;
    },

    canBookReaderNext() {
      if (this.bookReaderRenderer !== 'zip') return !!this._bookReaderRendition;
      if (this.bookReaderLayout === 'scroll') return this.bookReaderScrollTop < this.bookReaderScrollMax - 4 || this.bookReaderSpineIndex < this.bookReaderSpine.length - 1;
      return this.bookReaderPage < this.bookReaderPages - 1 || this.bookReaderSpineIndex < this.bookReaderSpine.length - 1;
    },

    updateZipBookReaderProgress() {
      if (this.bookReaderRenderer !== 'zip') return;
      const { viewport } = this.zipReaderSurface();
      if (this.bookReaderLayout === 'scroll' && viewport) {
        this.bookReaderScrollTop = Math.max(0, Number(viewport.scrollTop || 0));
        this.bookReaderScrollMax = Math.max(0, Number(viewport.scrollHeight || 0) - Number(viewport.clientHeight || 0));
      }
      const part = this.zipReaderChapterFraction();
      this.bookReaderProgress = Math.round(this.bookReaderBookFraction(this.bookReaderSpineIndex, part) * 100);
      const chars = (this.bookReaderChapterChars || [])[this.bookReaderSpineIndex] || 0;
      const minutes = chars ? Math.ceil((chars * (1 - part)) / 1300) : 0;
      const left = chars ? (minutes <= 1 ? 'Less than a minute left in chapter' : `${minutes} min left in chapter`) : '';
      const where = this.bookReaderLayout === 'scroll'
        ? `Chapter ${this.bookReaderSpineIndex + 1} of ${this.bookReaderSpine.length}`
        : `Page ${this.bookReaderPage + 1} of ${this.bookReaderPages}`;
      this.bookReaderLocation = [where, left].filter(Boolean).join(' · ');
      this.bookReaderStatus = `EPUB loaded · Chapter ${this.bookReaderSpineIndex + 1} of ${this.bookReaderSpine.length}`;
      this.saveBookReaderProgress({ scrollRatio: part });
    },

    normalizeBookReaderTheme(theme) {
      const value = String(theme || '').toLowerCase();
      if (value === 'paper') return 'sepia';
      if (value === 'dark') return 'night';
      return ['white', 'sepia', 'gray', 'night'].includes(value) ? value : 'night';
    },

    bookReaderThemeOptions() {
      return [
        { id: 'white', label: 'White' },
        { id: 'sepia', label: 'Sepia' },
        { id: 'gray', label: 'Gray' },
        { id: 'night', label: 'Night' },
      ];
    },

    bookReaderThemeValues() {
      const themes = {
        white: { bg: '#ffffff', text: '#1c1c1e', link: '#0a63d1', selection: 'rgba(10,132,255,.22)', scheme: 'light' },
        sepia: { bg: '#f6efe0', text: '#4a3220', link: '#8a4b12', selection: 'rgba(176,118,40,.26)', scheme: 'light' },
        gray: { bg: '#4a4a4e', text: '#ececec', link: '#a8d0ff', selection: 'rgba(160,200,255,.3)', scheme: 'dark' },
        night: { bg: '#000000', text: '#cfcfd2', link: '#86b9ff', selection: 'rgba(100,168,255,.28)', scheme: 'dark' },
      };
      return themes[this.normalizeBookReaderTheme(this.bookReaderTheme)];
    },

    bookReaderTitle() {
      return this.bookTitle(this.bookReaderItem) || this.bookReaderItem?.name || 'Offline book';
    },

    bookReaderProgressLabel() {
      if (this.bookReaderLocation) return this.bookReaderLocation;
      if (this.bookReaderProgress) return `${this.bookReaderProgress}%`;
      return this.bookReaderStatus || 'Ready offline';
    },

    bookReaderChapterItems() {
      return (this.bookReaderSpine || []).map((chapter, index) => ({
        ...chapter,
        index,
        label: chapter.label || `Chapter ${index + 1}`,
      }));
    },

    toggleBookReaderChapters(force) {
      this.bookReaderChapterOpen = typeof force === 'boolean' ? force : !this.bookReaderChapterOpen;
      if (this.bookReaderChapterOpen) {
        this.bookReaderAaOpen = false;
        this.bookReaderChromeVisible = true;
        // Open the list at the chapter being read, like the manga reader.
        this.$nextTick(() => {
          const list = this.$refs?.bookReaderChapterList;
          const active = list?.querySelector('button.active');
          if (list && active) list.scrollTop = Math.max(0, active.offsetTop - list.clientHeight / 2 + active.offsetHeight / 2);
        });
      }
    },

    bookReaderChapterPillLabel() {
      const count = this.bookReaderSpine?.length || 0;
      if (!count) return '';
      const label = this.bookReaderChapterLabel();
      const narrow = (window.innerWidth || 1024) < 560;
      const prefix = count > 1 ? `${narrow ? 'Ch.' : 'Chapter'} ${this.bookReaderSpineIndex + 1} of ${count}` : '';
      if (narrow) return prefix || label;
      return [prefix, label && label !== `Chapter ${this.bookReaderSpineIndex + 1}` ? label : ''].filter(Boolean).join(' · ') || label;
    },

    async selectBookReaderChapter(index) {
      const next = Math.max(0, Math.min(Number(index) || 0, this.bookReaderSpine.length - 1));
      const chapter = this.bookReaderSpine[next];
      if (!chapter || this.bookReaderBusy) return;
      this.bookReaderChapterOpen = false;
      if (this.bookReaderRenderer === 'zip') {
        await this.displayZipEpubChapter(next);
        return;
      }
      if (this._bookReaderRendition) {
        this.bookReaderBusy = true;
        try {
          await this._bookReaderRendition.display(chapter.href || chapter.cfi);
          this.bookReaderSpineIndex = next;
          this.bookReaderLocation = chapter.label || `Chapter ${next + 1}`;
        } finally {
          this.bookReaderBusy = false;
        }
      }
    },

    setBookReaderFontScale(value) {
      this.bookReaderFontScale = Math.max(80, Math.min(160, Number(value) || 100));
      try { localStorage.setItem('hl_book_reader_font_scale', String(this.bookReaderFontScale)); } catch {}
      this.applyBookReaderTheme();
    },

    bumpBookReaderFontScale(delta) {
      this.setBookReaderFontScale(this.bookReaderFontScale + Number(delta || 0));
    },

    setBookReaderTheme(theme) {
      this.bookReaderTheme = this.normalizeBookReaderTheme(theme);
      try { localStorage.setItem('hl_book_reader_theme', this.bookReaderTheme); } catch {}
      this.applyBookReaderTheme();
    },

    setBookReaderFont(font) {
      this.bookReaderFont = ['original', 'serif', 'sans'].includes(font) ? font : 'serif';
      try { localStorage.setItem('hl_book_reader_font', this.bookReaderFont); } catch {}
      this.applyBookReaderTheme();
    },

    setBookReaderLayout(layout) {
      const next = layout === 'scroll' ? 'scroll' : 'pages';
      if (next === this.bookReaderLayout) return;
      // Read the place in the chapter before the layout changes, so switching
      // between pages and vertical scroll keeps you where you were.
      const fraction = this.bookReaderRenderer === 'zip' ? this.zipReaderChapterFraction() : 0;
      this.finishBookReaderPageTurn();
      this.bookReaderLayout = next;
      try { localStorage.setItem('hl_book_reader_layout', this.bookReaderLayout); } catch {}
      if (this.bookReaderRenderer === 'zip' && this._bookReaderZip && !this.bookReaderBusy) {
        this.displayZipEpubChapter(this.bookReaderSpineIndex, { fraction });
        return;
      }
      this.applyBookReaderTheme();
    },

    toggleBookReaderAa(force) {
      this.bookReaderAaOpen = typeof force === 'boolean' ? force : !this.bookReaderAaOpen;
      if (this.bookReaderAaOpen) {
        this.bookReaderChapterOpen = false;
        this.bookReaderChromeVisible = true;
      }
    },

    bookReaderChapterLabel() {
      const chapter = this.bookReaderSpine?.[this.bookReaderSpineIndex];
      return chapter?.label || (this.bookReaderSpine?.length ? `Chapter ${this.bookReaderSpineIndex + 1}` : '');
    },

    rerenderZipBookReader() {
      if (this.bookReaderRenderer !== 'zip' || !this._bookReaderZip || this.bookReaderBusy) return;
      this.displayZipEpubChapter(this.bookReaderSpineIndex, { fraction: this.zipReaderChapterFraction() });
    },

    applyBookReaderTheme() {
      const theme = this.bookReaderThemeValues();
      try {
        const rootScale = `${(112.5 * this.bookReaderFontScale / 100).toFixed(2)}%`;
        this._bookReaderRendition?.themes?.default?.({
          body: {
            color: theme.text,
            background: theme.bg,
            'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            'line-height': '1.62',
            'font-size': `${rootScale} !important`,
            'max-width': '1120px',
            margin: '0 auto !important',
            padding: '32px clamp(24px, 5vw, 72px) 72px !important',
          },
          html: { background: theme.bg },
          'body p, body li, body blockquote, body dd, body dt, body td, body th': {
            'font-size': 'inherit !important',
            'line-height': 'inherit !important',
          },
        });
        this._bookReaderRendition?.themes?.fontSize?.(rootScale);
        this._bookReaderRendition?.themes?.override?.('color', theme.text);
        this._bookReaderRendition?.themes?.override?.('background', theme.bg);
        this._bookReaderRendition?.resize?.('100%', '100%');
      } catch {}
      this.rerenderZipBookReader();
    },

    toggleBookReaderChrome() {
      this.bookReaderChromeVisible = !this.bookReaderChromeVisible;
    },

    async toggleBookReaderFullscreen() {
      const shell = this.$refs?.bookReaderShell;
      if (!shell) return;
      try {
        if (document.fullscreenElement === shell) await document.exitFullscreen();
        else if (shell.requestFullscreen) await shell.requestFullscreen();
        else this.bookReaderChromeVisible = !this.bookReaderChromeVisible;
      } catch {
        this.bookReaderChromeVisible = !this.bookReaderChromeVisible;
      }
    },

    handleBookReaderKeydown(event) {
      if (Alpine.store('app')?.activeTab !== 'books' || this.section !== 'reader' || !this.bookReaderItem) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName || '')) return;
      const key = String(event.key || '');
      if (key === 'Escape') {
        if (this.bookReaderAaOpen || this.bookReaderChapterOpen) {
          event.preventDefault();
          this.bookReaderAaOpen = false;
          this.bookReaderChapterOpen = false;
          return;
        }
        if (document.fullscreenElement) return;
        event.preventDefault();
        this.closeBookReader();
        return;
      }
      if (key === 'ArrowLeft' || key === 'PageUp') { event.preventDefault(); this.bookReaderPrev(); }
      if (key === 'ArrowRight' || key === 'PageDown' || (key === ' ' && this.bookReaderLayout !== 'scroll')) { event.preventDefault(); this.bookReaderNext(); }
      if (key.toLowerCase() === 'f') { event.preventDefault(); this.toggleBookReaderFullscreen(); }
      if (key.toLowerCase() === 'h') { event.preventDefault(); this.toggleBookReaderChrome(); }
    },

    installBookReaderContentControls(doc) {
      if (!doc || doc.__pimediaReaderControls) return;
      doc.__pimediaReaderControls = true;
      doc.addEventListener('keydown', event => this.handleBookReaderKeydown(event));
      doc.addEventListener('wheel', event => this.handleBookReaderWheel(event), { passive: false });
      doc.addEventListener('click', event => {
        const link = event.target?.closest?.('a[data-pm-href], a[data-pm-external]');
        if (link) {
          event.preventDefault();
          this.followBookReaderLink(link);
          return;
        }
        if (event.target?.closest?.('a[href="#"]')) event.preventDefault();
        if (this.bookReaderBusy || this.bookReaderKind !== 'epub') return;
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.target?.closest?.('a,button,input,select,textarea,label,[role="button"],[contenteditable="true"]')) return;
        const selection = doc.getSelection?.();
        if (selection && !selection.isCollapsed && String(selection).trim()) return;
        // Measure against the whole reader, not this page frame: the frame is
        // narrower than the screen on tablets and desktops, and a tap in the
        // margin beside the page should turn it too.
        const frame = doc.defaultView?.frameElement;
        const left = frame?.getBoundingClientRect?.().left || 0;
        const area = frame?.closest?.('.booksReaderCanvas, .offlineBookFrameWrap') || frame;
        if (this.handleBookReaderSideTap(left + Number(event.clientX || 0), area)) event.preventDefault();
        // Hand keyboard focus back to the page so the arrow keys keep working
        // in every browser after tapping the text.
        try { window.focus(); frame?.blur?.(); } catch {}
      });
      // Swipe between pages on touch screens.
      let start = null;
      doc.addEventListener('touchstart', event => {
        const t = event.touches?.[0];
        start = t ? { x: t.clientX, y: t.clientY, at: Date.now() } : null;
      }, { passive: true });
      doc.addEventListener('touchend', event => {
        const t = event.changedTouches?.[0];
        if (!start || !t || this.bookReaderLayout === 'scroll') return;
        const dx = t.clientX - start.x;
        const dy = t.clientY - start.y;
        start = null;
        // Left/right swipe, or up/down swipe: up (or left) is the next page.
        if (Math.abs(dx) >= 45 && Math.abs(dx) >= Math.abs(dy) * 1.4) {
          if (dx < 0) this.bookReaderNext();
          else this.bookReaderPrev();
        } else if (Math.abs(dy) >= 50 && Math.abs(dy) >= Math.abs(dx) * 1.4) {
          if (dy < 0) this.bookReaderNext();
          else this.bookReaderPrev();
        }
      }, { passive: true });
    },

    // Left third of the reader goes back a page, right third goes forward,
    // the middle shows or hides the controls. Works with mouse and touch.
    handleBookReaderSideTap(clientX, area = null) {
      if (this.bookReaderBusy || this.bookReaderKind !== 'epub') return false;
      if (this.bookReaderAaOpen || this.bookReaderChapterOpen) {
        this.bookReaderAaOpen = false;
        this.bookReaderChapterOpen = false;
        return true;
      }
      const host = area || document.querySelector('.booksImmersiveReader.is-open .booksReaderCanvas') || null;
      const rect = host?.getBoundingClientRect?.();
      const start = rect?.width ? rect.left : 0;
      const width = rect?.width || window.innerWidth || 1;
      const ratio = (Number(clientX) - start) / width;
      if (ratio <= .32) {
        this.bookReaderPrev();
        return true;
      }
      if (ratio >= .68) {
        this.bookReaderNext();
        return true;
      }
      this.toggleBookReaderChrome();
      return true;
    },

    handleBookReaderCanvasTap(event) {
      if (event?.target?.closest?.('a,button,input,select,textarea,label,[role="button"]')) return;
      const area = event?.currentTarget?.closest?.('.booksReaderCanvas') || event?.currentTarget || null;
      this.handleBookReaderSideTap(Number(event?.clientX || 0), area);
    },

    async openBookFallback() {
      if (this.bookReaderItem?.streamed) return this.openBookOnline(this.bookReaderItem);
      if (!this.bookReaderItem || !window.PiMediaOffline) return;
      try {
        await window.PiMediaOffline.openBook(this.bookReaderItem);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline book', 'bad', 7000);
      }
    },

    async bookReaderPrev() {
      if (this.bookReaderRenderer === 'zip') {
        // A turn asked for while a chapter is still loading runs once it has
        // loaded, instead of being dropped.
        if (this.bookReaderBusy) { this._bookReaderQueuedTurn = -1; return; }
        if (this.bookReaderLayout === 'scroll') {
          const { viewport } = this.zipReaderSurface();
          if (viewport && viewport.scrollTop > 4) {
            viewport.scrollBy({ top: -Math.max(240, viewport.clientHeight * .88), behavior: 'smooth' });
            window.setTimeout(() => this.updateZipBookReaderProgress(), 280);
            return;
          }
        } else if (this.zipReaderGoToPage(this.bookReaderPage - 1)) {
          return;
        }
        if (this.bookReaderSpineIndex <= 0) return;
        await this.displayZipEpubChapter(this.bookReaderSpineIndex - 1, { atEnd: true });
        return;
      }
      if (!this._bookReaderRendition || this.bookReaderBusy) return;
      this.bookReaderBusy = true;
      try { await this._bookReaderRendition.prev(); }
      finally { this.bookReaderBusy = false; }
    },

    async bookReaderNext() {
      if (this.bookReaderRenderer === 'zip') {
        if (this.bookReaderBusy) { this._bookReaderQueuedTurn = 1; return; }
        if (this.bookReaderChromeVisible && !this.bookReaderAaOpen && !this.bookReaderChapterOpen) this.bookReaderChromeVisible = false;
        if (this.bookReaderLayout === 'scroll') {
          const { viewport } = this.zipReaderSurface();
          const max = viewport ? Math.max(0, viewport.scrollHeight - viewport.clientHeight) : 0;
          if (viewport && viewport.scrollTop < max - 4) {
            viewport.scrollBy({ top: Math.max(240, viewport.clientHeight * .88), behavior: 'smooth' });
            window.setTimeout(() => this.updateZipBookReaderProgress(), 280);
            return;
          }
        } else if (this.zipReaderGoToPage(this.bookReaderPage + 1)) {
          return;
        }
        if (this.bookReaderSpineIndex >= this.bookReaderSpine.length - 1) return;
        await this.displayZipEpubChapter(this.bookReaderSpineIndex + 1);
        return;
      }
      if (!this._bookReaderRendition || this.bookReaderBusy) return;
      this.bookReaderBusy = true;
      try { await this._bookReaderRendition.next(); }
      finally { this.bookReaderBusy = false; }
    },

    closeBookReader() {
      this.saveBookReaderProgress();
      if (document.fullscreenElement === this.$refs?.bookReaderShell) document.exitFullscreen?.().catch?.(() => {});
      this.finishBookReaderPageTurn();
      this.destroyBookReader(true);
      this.bookReaderUrl = '';
      this.bookReaderBuffer = null;
      this.bookReaderItem = null;
      this.bookReaderKind = '';
      this.bookReaderRenderer = '';
      this.bookReaderSpine = [];
      this.bookReaderSpineIndex = 0;
      this.bookReaderChapterOpen = false;
      this.bookReaderScrollTop = 0;
      this.bookReaderScrollMax = 0;
      this.bookReaderStatus = '';
      this.bookReaderInvalid = false;
      this.bookReaderRemoveConfirm = false;
      this.bookReaderProgress = 0;
      this.bookReaderLocation = '';
      this.setSection('search');
    },

    async removeOfflineBook(item) {
      try {
        const rel = item?.rel || item?.path || '';
        const key = this.bookOfflineKey(item);
        const record = (this.offlineBooks || []).find(book => (
          (rel && (book.rel === rel || book.path === rel))
          || (key && book.id === key)
          || (book.id && book.id === item?.id && String(book.id).startsWith('book:'))
        ));
        const removed = await window.PiMediaOffline.removeBook(record?.id || rel || key);
        if (!removed) throw new Error('This offline copy was already removed');
        await this._loadOfflineBooks();
        Alpine.store('app').toast('Removed offline book', 'ok');
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline book', 'bad');
        return false;
      }
    },

    async removeCurrentReaderBook() {
      const item = this.bookReaderItem;
      if (!item) return false;
      if (!this.bookReaderRemoveConfirm) {
        this.bookReaderRemoveConfirm = true;
        this.bookReaderChromeVisible = true;
        Alpine.store('app').toast('Tap remove again to delete this device copy', 'warn', 4500);
        return false;
      }
      const removed = await this.removeOfflineBook(item);
      if (removed) this.closeBookReader();
      return removed;
    },

    async removeSelectedLibraryBook(item = this.librarySelectedItem()) {
      if ((!item?.rel && !item?.id) || this.libraryRemoveBusy) return false;
      if (!this.libraryRemoveConfirm) {
        this.libraryRemoveConfirm = true;
        return false;
      }
      this.libraryRemoveBusy = true;
      try {
        if (!item._offlineOnly) await API.bookLibraryRemove(item.rel);
        if (this.isBookOffline(item) || item._offlineOnly) await this.removeOfflineBook(item);
        const key = this.bookLibraryItemKey(item);
        this.recentlyAdded = this.recentlyAdded.filter(row => this.bookLibraryItemKey({ ...row, _kind: 'book' }) !== key);
        this.selectedBook = this.recentlyAdded[0] || null;
        this.libraryRemoveConfirm = false;
        Alpine.store('app').toast(item._offlineOnly ? 'Removed the downloaded device copy.' : 'Removed from your library. The shared cached file was kept for other users.', 'ok', 6000);
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove this book from your library', 'bad');
        return false;
      } finally {
        this.libraryRemoveBusy = false;
      }
    },

    async openBookOnline(item) {
      if (!item?.rel) return;
      try {
        const data = await API.filesDownloadLink(item.rel, 'books');
        window.open(data.open_url || data.page_url || data.url, '_blank', 'noopener,noreferrer');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open book', 'bad');
      }
    },

    sourceLabel(item = this.selectedBookOrFallback()) {
      const source = typeof item === 'string'
        ? item
        : (item?._src || item?.source || this.source);
      return {
        oceanofpdf: 'OceanofPDF',
        gutenberg: 'Project Gutenberg',
        piratebay: 'PirateBay Ebooks',
        openlibrary: 'Open Library',
      }[source] || source || 'Books';
    },

    setSection(name) {
      // Delivery and Queue were merged into the single Transfers surface.
      // Keep old deep links working by resolving the retired delivery key.
      if (name === 'delivery' || name === 'transfers') name = 'queue';
      const next = ['search', 'detail', 'library', 'audio', 'recommendations', 'lists', 'reader', 'queue'].includes(name) ? name : 'search';
      if (next !== this.section && !this._suppressSectionHistory) {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      this.section = next;
      this.audioPageItem = null;
      if (this.isBookMobileLayout()) {
        if (next === 'search') this.bookMobileDiscoverPane = 'explore';
        if (next === 'library') this.bookMobileLibraryPane = 'books';
        if (next === 'queue') this.bookMobileTransferPane = 'queue';
      }
      if (this.section === 'lists') this._loadLists();
      if (this.section === 'library') {
        Promise.allSettled([
          this._loadRecentlyAdded(),
          this.loadAudioTab(),
          this._loadOfflineBooks(),
          this._loadLists(),
        ]).then(() => this.ensureLibrarySelection());
      }
      if (this.section === 'audio') this.loadAudioTab();
      if (this.section === 'queue') {
        this.refreshBookQueue();
        this.refreshEReaderStatus();
      }
      if (this.section === 'search' && !this.bookRecommendations.length) this._loadRecommendations(false);
      Alpine.nextTick(() => {
        this.scrollBookSectionTab(next);
        document.querySelector('.booksDesktopV2Main')?.scrollTo?.({ top: 0, behavior: 'instant' });
      });
    },

    isBookMobileLayout() {
      return window.matchMedia?.('(max-width: 760px)').matches === true;
    },

    setBookMobilePane(scope, pane, scroll = true) {
      const configs = {
        discover: {
          property: 'bookMobileDiscoverPane',
          allowed: ['explore', 'selected'],
          targets: { explore: '.booksRecommendedEditionsPanel', selected: '.booksEditionDetailPanel' },
          offset: 4,
        },
        library: {
          property: 'bookMobileLibraryPane',
          allowed: ['books', 'selected', 'lists', 'import'],
          targets: { books: '.bookLibraryCommand', selected: '.bookLibraryInspector', lists: '.bookListStudio', import: '.bookGoodreadsPrototype' },
        },
        transfer: {
          property: 'bookMobileTransferPane',
          allowed: ['queue', 'selected', 'targets'],
          targets: { queue: '.booksQueueRail', selected: '.booksQueueInspector', targets: '.booksTransferTargets' },
        },
      };
      const config = configs[scope];
      if (!config) return;
      const next = config.allowed.includes(pane) ? pane : config.allowed[0];
      this[config.property] = next;
      if (!scroll || !this.isBookMobileLayout()) return;
      Alpine.nextTick(() => requestAnimationFrame(() => {
        const target = this.$root?.querySelector?.(config.targets[next]);
        if (!target) return;
        const headerHeight = document.querySelector('.topbar')?.getBoundingClientRect().height || 0;
        const top = Math.max(0, window.scrollY + target.getBoundingClientRect().top - headerHeight - (config.offset ?? 20));
        window.scrollTo({ top, left: 0, behavior: 'auto' });
      }));
    },

    setBookMobileSection(name) {
      this.bookMobileDetailOpen = false;
      this.bookMobileDeliveryOpen = false;
      this.bookMobileTransferDetailOpen = false;
      this.bookMobileListDetailOpen = false;
      this.bookMobileAppSwitcherOpen = false;
      this.bookMobileAudioSourceOpen = false;
      this.audioSearchOpen = false;
      this.setSection(name);
    },

    bookMobileSectionActive(name) {
      if (name === 'search') return ['search', 'detail', 'recommendations'].includes(this.section);
      if (name === 'library') return ['library', 'lists'].includes(this.section);
      return this.section === name;
    },

    bookMobileOpenAppSwitcher(anchor) {
      this.bookMobileDeliveryOpen = false;
      window.PiMediaGlass?.openSwitcher?.(anchor);
    },

    bookMobileVisitApp(tab) {
      this.bookMobileAppSwitcherOpen = false;
      if (tab === 'settings') {
        Alpine.store('app')?.openSettingsSection?.();
        return;
      }
      if (tab === 'workout') {
        Alpine.store('app')?.openWorkoutApp?.();
        return;
      }
      if (tab === 'books') return;
      Alpine.store('app').showTab(tab);
    },

    booksDesktopVisitApp(tab) {
      this.booksDesktopAppSwitcherOpen = false;
      this.bookMobileVisitApp(tab);
    },

    booksDesktopSectionLabel() {
      return {
        search: 'Home', detail: 'Home', library: 'Library', lists: 'Library',
        audio: 'Audiobooks', queue: 'Transfers', reader: 'Reader', recommendations: 'Home',
      }[this.section] || 'Books';
    },

    async booksDesktopOpenDetail(item, kind = '') {
      if (!item) return;
      const isAudio = kind === 'audiobook' || item?._kind === 'audiobook' || item?.category === 'audiobooks';
      if (isAudio && (item.rel || item.path) && this.audiobookTracks(item).length && !this.isBookMobileLayout()) {
        this.openAudiobookPage(item);
        return;
      }
      this.booksDesktopDetailKind = isAudio ? 'audiobook' : 'book';
      this.booksDesktopDetailItem = { ...item, _kind: isAudio ? 'audiobook' : (item?._kind || 'book') };
      this.booksDesktopDetailOpen = true;
      this.hydrateBookCovers([this.booksDesktopDetailItem], 1);
      if (isAudio) {
        this.audioSelected = this.booksDesktopDetailItem;
        this.enrichAudiobookMetadata(this.booksDesktopDetailItem);
      } else this.selectedBook = this.booksDesktopDetailItem;
    },

    booksDesktopCloseDetail() {
      this.booksDesktopDetailOpen = false;
      this.booksDesktopDeliveryOpen = false;
      this.booksDesktopDetailItem = null;
    },

    booksDesktopOpenDelivery(item = this.booksDesktopDetailItem) {
      if (!item) return;
      this.bookMobileDeliveryItem = item;
      this.booksDesktopDeliveryOpen = true;
    },

    async booksDesktopPrimaryAction(item = this.booksDesktopDetailItem) {
      if (!item) return;
      if (this.booksDesktopDetailKind === 'audiobook' || item?._kind === 'audiobook') {
        if (item?.rel || item?.path) {
          this.playAudiobook(item);
          this.booksDesktopDetailOpen = false;
          return;
        }
        this.booksDesktopDetailOpen = false;
        this.openAudiobookDetail(item, { search: true });
        return;
      }
      await this.openSelectedReader(item);
      if (this.bookReaderItem) this.booksDesktopDetailOpen = false;
    },

    booksDesktopPrimaryLabel(item = this.booksDesktopDetailItem) {
      if (this.booksDesktopDetailKind === 'audiobook' || item?._kind === 'audiobook') {
        return (item?.rel || item?.path) ? (this.isAudiobookActive(item) ? 'Pause / resume' : 'Listen now') : 'Find audiobook';
      }
      if (this.isBookOffline(item)) return 'Open reader';
      return this.bookDetailLocalItem(item)?.rel ? 'Read' : 'Download';
    },

    booksHeroItem() {
      const going = this.booksDesktopContinueItem();
      if (going) return { item: going, kind: 'continue', label: going._kind === 'audiobook' ? 'CONTINUE LISTENING' : 'CONTINUE READING' };
      const latest = (this.combinedLibraryItems() || [])[0];
      return latest ? { item: latest, kind: 'recent', label: 'NEW ON YOUR SHELF' } : null;
    },

    booksDesktopContinueItem() {
      const playerItem = Alpine.store('previewPlayer')?.item;
      if (playerItem?.mediaKind === 'audiobook' && playerItem.bookItem) return playerItem.bookItem;
      return this.bookReaderItem || null;
    },

    async openBookMobileDetail(item, kind = '') {
      if (!item) return;
      const isAudio = kind === 'audiobook' || item?._kind === 'audiobook' || item?.category === 'audiobooks';
      const normalized = isAudio ? { ...item, _kind: 'audiobook' } : { ...item, _kind: item?._kind || 'book' };
      if (isAudio) this.audioSelected = normalized;
      else this.selectedBook = normalized;
      this.bookMobileDetailItem = normalized;
      this.bookMobileDetailKind = isAudio ? 'audiobook' : 'book';
      this.bookMobileActionBusy = false;
      this.bookMobileListBusy = false;
      this.bookMobileListStatus = '';
      this.bookMobileRemoveConfirm = false;
      this.bookMobileDetailOpen = true;
      this.bookMobileDeliveryOpen = false;
      this.hydrateBookCovers([normalized], 1);
      if (!isAudio && !normalized.rel && (
        ['recommendation', 'catalog'].includes(normalized._suggestionKind) || normalized.searchQuery
      )) {
        const resolved = await this.resolveBookDetailEdition(normalized, { toast: false });
        if (resolved && this.bookMobileDetailOpen) {
          this.bookMobileDetailItem = resolved;
          this.selectedBook = resolved;
        }
      }
    },

    closeBookMobileDetail() {
      this.bookMobileDeliveryOpen = false;
      this.bookMobileDetailOpen = false;
      this.bookMobileDetailItem = null;
      this.bookMobileActionBusy = false;
      this.bookMobileListBusy = false;
      this.bookMobileListStatus = '';
      this.bookMobileRemoveConfirm = false;
    },

    bookMobileDetailSelected() {
      return this.bookMobileDetailItem || (this.bookMobileDetailKind === 'audiobook' ? this.audioSelected : this.selectedBookOrFallback());
    },

    async bookMobileAddToList(item = this.bookMobileDetailSelected()) {
      if (!item || this.bookMobileListBusy) return false;
      this.bookMobileListBusy = true;
      this.bookMobileListStatus = 'Saving…';
      try {
        const isAudio = this.bookMobileDetailKind === 'audiobook' || item?._kind === 'audiobook' || item?.category === 'audiobooks';
        const saved = isAudio
          ? await this.addAudiobookToList(item)
          : await this.addSearchResultToList(item);
        this.bookMobileListStatus = saved ? 'Saved' : 'Try again';
        return saved;
      } finally {
        this.bookMobileListBusy = false;
      }
    },

    async bookMobilePrimaryAction(item = this.bookMobileDetailSelected()) {
      if (!item || this.bookMobileActionBusy) return;
      if (this.bookMobileDetailKind === 'audiobook' || item?._kind === 'audiobook') {
        this.bookMobileActionBusy = true;
        try {
          if (item?.rel || item?.path) {
            this.playAudiobook(item);
            this.closeBookMobileDetail();
            return true;
          }
          const source = this.normalizeAudioSource(item);
          if (source?.magnet) {
            const queued = await this.queueAudiobook(source);
            if (queued) {
              this.closeBookMobileDetail();
              this.setSection('queue');
            }
            return queued;
          }
          this.closeBookMobileDetail();
          this.setSection('audio');
          this.audioQuery = item.searchQuery || [this.audioDisplayTitle(item), this.audioDisplayAuthor(item)].filter(Boolean).join(' ');
          await this.searchAudio();
          return true;
        } finally {
          this.bookMobileActionBusy = false;
        }
      }
      this.bookMobileDetailOpen = false;
      await this.openSelectedReader(item);
    },

    bookMobilePrimaryLabel(item = this.bookMobileDetailSelected()) {
      if (this.bookMobileDetailKind !== 'audiobook' && item?._kind !== 'audiobook') {
        if (this.isBookOffline(item)) return 'Read offline';
        return this.bookDetailLocalItem(item)?.rel ? 'Read' : 'Download';
      }
      if (item?.rel || item?.path) return 'Listen now';
      return this.normalizeAudioSource(item)?.magnet ? 'Download audiobook' : 'Find a source';
    },

    bookMobileChooseEdition(edition) {
      if (!edition) return;
      const next = this.mergeBookDetail(this.bookMobileDetailSelected(), edition);
      this.bookMobileDetailItem = next;
      this.selectedBook = next;
      this.source = edition._src || edition.source || this.source;
      this.bookDetailStatus = `${this.sourceLabel(next)} selected.`;
    },

    bookMobileEditionOptions() {
      if (this.bookMobileDetailKind === 'audiobook') return [];
      const current = this.bookMobileDetailSelected();
      const matched = current ? this.matchingBookEditions(current, this.results || []) : [];
      const rows = [current, ...matched].filter(Boolean);
      const seen = new Set();
      return rows.filter(item => {
        const key = item.download_url || item.magnet || `${this.bookTitle(item)}|${this.bookAuthor(item)}|${item._src || item.source || ''}|${this.bookFormat(item)}`;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 4);
    },

    isBookMobileEditionSelected(item) {
      const selected = this.bookMobileDetailSelected();
      if (!item || !selected) return false;
      return (item.download_url && item.download_url === selected.download_url)
        || (item.magnet && item.magnet === selected.magnet)
        || (!!item.rel && item.rel === selected.rel)
        || (!!item.id && item.id === selected.id);
    },

    async bookMobileRemoveOffline(item = this.bookMobileDetailSelected()) {
      if (!item || !this.isBookOffline(item) || this.bookMobileActionBusy) return false;
      if (!this.bookMobileRemoveConfirm) {
        this.bookMobileRemoveConfirm = true;
        return false;
      }
      this.bookMobileActionBusy = true;
      try {
        const removed = await this.removeOfflineBook(item);
        if (removed) this.bookMobileRemoveConfirm = false;
        return removed;
      } finally {
        this.bookMobileActionBusy = false;
      }
    },

    async openBookMobileDelivery(item = this.bookMobileDetailSelected()) {
      if (!item || item?._kind === 'audiobook') return;
      this.bookMobileDeliveryItem = item;
      this.bookMobileDeliveryOpen = true;
      this.bookMobileAppSwitcherOpen = false;
      await this.refreshEReaderStatus();
    },

    closeBookMobileDelivery() {
      this.bookMobileDeliveryOpen = false;
      this.bookMobileDeliveryItem = null;
    },

    async bookMobileDownloadToDevice(item = this.bookMobileDeliveryItem) {
      if (!item) return;
      this.closeBookMobileDelivery();
      this.bookMobileDetailOpen = false;
      await this.openSelectedReader(item);
    },

    async bookMobileSendKindle(item, email = '') {
      if (!item) return;
      await this.sendSelectedBookToKindle(item, email ? { kindle_email: email } : {});
      if (!this.bookDeliveryBusy) this.closeBookMobileDelivery();
    },

    async bookMobileSendKobo(item, deviceId = '') {
      if (!item) return;
      await this.sendSelectedBookToKobo(item, deviceId ? { device_id: deviceId } : {});
      if (!this.bookDeliveryBusy) this.closeBookMobileDelivery();
    },

    bookMobileTransferItems(group = '') {
      const rows = this.bookDownloadItems();
      if (!group) return rows;
      if (group === 'attention') return rows.filter(item => ['review', 'failed', 'delivery'].includes(this.bookQueueGroup(item)));
      return rows.filter(item => this.bookQueueGroup(item) === group);
    },

    bookMobileOpenTransfer(item) {
      if (!item) return;
      this.bookQueueSelect(item, false);
      this.bookMobileTransferDetailOpen = true;
    },

    closeBookMobileTransfer() {
      this.bookMobileTransferDetailOpen = false;
    },

    selectDiscoverBook(item, opts = {}) {
      if (!item) return;
      this.pickBook(this.mergeBookDetail(item, null));
      this.bookSuggestionsOpen = false;
      this.bookDetailStatus = '';
      this.bookLibraryStatus = '';
      this.bookLibraryItem = item?.rel ? item : null;
      this.setBookMobilePane('discover', 'selected');
      this.hydrateBookCovers([item], 1);
      if (opts.resolve || item._suggestionKind === 'recommendation') {
        this.resolveBookDetailEdition(item, { toast: false });
      }
    },

    scrollBookSectionTab(name) {
      const tabs = this.$refs?.booksTabs;
      const active = tabs?.querySelector?.(`[data-book-section="${name}"]`);
      if (!tabs || !active) return;
      let attempts = 0;
      const align = () => {
        if (!tabs.clientWidth) {
          if (attempts++ < 4) window.setTimeout(align, 60);
          return;
        }
        if (tabs.scrollWidth <= tabs.clientWidth) return;
        const tabsRect = tabs.getBoundingClientRect();
        const activeRect = active.getBoundingClientRect();
        tabs.scrollTo({
          left: tabs.scrollLeft + activeRect.left - tabsRect.left - ((tabs.clientWidth - activeRect.width) / 2),
          behavior: 'auto',
        });
      };
      requestAnimationFrame(() => requestAnimationFrame(align));
    },

    openBookAdd(kind = 'book', mode = 'find') {
      this.bookAddKind = kind === 'audiobook' ? 'audiobook' : 'book';
      this.bookAddMode = ['find', 'upload', 'server'].includes(mode) ? mode : 'find';
      this.bookAddOpen = true;
      if (!this.bookUploadBusy) this.bookUploads = [];
    },

    closeBookAdd() {
      this.bookAddOpen = false;
      this.bookAddDragging = false;
    },

    bookAddAccept() {
      return this.bookAddKind === 'audiobook'
        ? '.m4b,.m4a,.mp3,.aac,.flac,.ogg,.opus,audio/*'
        : '.epub,.pdf,.mobi,.azw,.azw3,.txt,.fb2,.djvu,.cbz,.cbr,.rtf,.doc,.docx';
    },

    bookAddFind() {
      const kind = this.bookAddKind;
      this.closeBookAdd();
      if (kind === 'audiobook') {
        this.setSection('audio');
        Alpine.nextTick(() => {
          const input = Array.from(document.querySelectorAll('.booksCinemaPage input')).find(el => el.offsetParent && /narrator|audiobook/i.test(el.placeholder || ''));
          input?.focus();
        });
        return;
      }
      this.setSection('search');
      Alpine.nextTick(() => {
        const input = Array.from(document.querySelectorAll('.booksDesktopV2GlobalSearch input, .booksDesktopV2HeroSearch input, .booksMobileV2HeaderSearch input')).find(el => el.offsetParent);
        input?.focus();
        this.openBookSuggestions?.(input?.closest('.booksDesktopV2HeroSearch') ? 'desktop-hero' : 'desktop-top');
      });
    },

    bookUploadFolderName(files = []) {
      const relative = String(files[0]?.webkitRelativePath || '');
      if (relative.includes('/')) return relative.split('/').slice(-2, -1)[0] || relative.split('/')[0];
      const stems = files.map(file => String(file.name || '').replace(/\.[^.]+$/, ''));
      if (stems.length === 1) return stems[0];
      // "Dune - Part 01", "Dune - Part 02" -> "Dune"
      let prefix = stems[0];
      for (const stem of stems.slice(1)) {
        while (prefix && !stem.startsWith(prefix)) prefix = prefix.slice(0, -1);
      }
      prefix = prefix.replace(/[\s._-]*(part|track|chapter|disc|cd)?[\s._-]*\d*$/i, '').trim();
      return prefix || stems[0];
    },

    async uploadBookFiles(fileList) {
      const files = Array.from(fileList || []).filter(file => file && file.size > 0);
      this.bookAddDragging = false;
      if (!files.length || this.bookUploadBusy) return;
      const kind = this.bookAddKind;
      const folder = kind === 'audiobook' ? this.bookUploadFolderName(files) : '';
      this.bookUploads = files.map(file => ({ name: file.name, size: file.size, progress: 0, status: 'waiting', message: '' }));
      this.bookUploadBusy = true;
      let added = 0;
      for (let index = 0; index < files.length; index++) {
        const set = (patch) => { this.bookUploads = this.bookUploads.map((row, i) => i === index ? { ...row, ...patch } : row); };
        set({ status: 'uploading' });
        try {
          const result = await API.booksUpload(files[index], kind, folder, progress => set({ progress: Math.round(progress * 100) }));
          set({ status: 'done', progress: 100 });
          added += 1;
          if (kind === 'book' && result?.item) API.bookRecommendationSignal?.({ action: 'download', title: this.bookTitle(result.item) }).catch?.(() => {});
        } catch (e) {
          set({ status: 'failed', message: e.message || 'Upload failed' });
        }
      }
      this.bookUploadBusy = false;
      if (!added) return;
      if (kind === 'audiobook') {
        await this.loadAudioTab?.(true);
        Alpine.store('app').toast(`${folder || 'Audiobook'} added to Audiobooks`, 'ok', 5000);
      } else {
        await this._loadRecentlyAdded?.();
        Alpine.store('app').toast(added === 1 ? 'Book added to your library' : `${added} books added to your library`, 'ok', 5000);
      }
    },

    async bookAddRescan() {
      this.closeBookAdd();
      if (this.bookAddKind === 'audiobook') {
        await this.loadAudioTab?.(true);
        if (Alpine.store('app')?.user?.is_admin || Alpine.store('app')?.isAdmin) API.audiobookshelfRefresh?.().catch?.(() => {});
        this.setSection('audio');
        Alpine.store('app').toast('Audiobooks folder checked for new books', 'ok', 4000);
        return;
      }
      this.libraryRefreshing = true;
      try { await this._loadRecentlyAdded(); } finally { this.libraryRefreshing = false; }
      this.setSection('library');
      Alpine.store('app').toast('Books folder checked for new books', 'ok', 4000);
    },

    bookUploadSizeLabel(bytes = 0) {
      const mb = Number(bytes || 0) / 1048576;
      return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.max(0.1, mb).toFixed(mb < 10 ? 1 : 0)} MB`;
    },

    bookTitle(item) {
      return item?.title || item?.name || item?.filename || 'Untitled book';
    },

    bookComparableTitle(item) {
      return this.bookTitle(item)
        .replace(/\.(epub|pdf|mobi|azw3?|djvu|fb2|cb[rz]|docx?|rtf|html?|txt)$/i, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLocaleLowerCase();
    },

    bookAuthor(item) {
      return item?.author || item?.artist || '';
    },

    bookFormat(item) {
      return String(item?.extension || item?.ext || item?.format || (item?._src === 'piratebay' ? 'torrent' : 'epub')).replace(/^\./, '').toUpperCase();
    },

    bookMetaLine(item) {
      if (!item) return '';
      if (item._src === 'piratebay') {
        return [this.fmtSize(item.size_bytes), `${item.seeders || 0} seeders`, item.is_trusted ? 'trusted' : 'torrent fallback'].filter(Boolean).join(' · ');
      }
      return [this.bookAuthor(item), item.year, item.publisher, item.pages ? `${item.pages} pages` : '', this.bookFormat(item)].filter(Boolean).join(' · ');
    },

    bookPathLine(item) {
      if (!item) return '';
      return item.path || item.rel || item.download_url || item.source_url || item.magnet || 'Choose a source to download this book.';
    },

    bookDescription(item) {
      return item?.description || item?.overview || item?.subtitle || item?.reason || 'Inspect the edition, source, destination, offline state, and e-reader delivery choices before adding it.';
    },

    bookSearchQuery(item) {
      const title = this.bookTitle(item).trim();
      const author = this.bookAuthor(item).trim();
      const authorSuffix = author ? new RegExp(`\\s*\\(${author.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\)\\s*$`, 'i') : null;
      let cleanTitle = authorSuffix ? title.replace(authorSuffix, '').trim() : title;
      cleanTitle = cleanTitle
        .replace(/^(?:(?:pdf|epub|mobi|azw3?|ebook)\s+)+/i, '')
        .replace(/\s+download$/i, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (author) {
        const byAuthor = new RegExp(`\\s+by\\s+${author.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*$`, 'i');
        cleanTitle = cleanTitle.replace(byAuthor, '').trim();
      }
      return (cleanTitle && cleanTitle !== 'Untitled book' ? cleanTitle : (item?.searchQuery || this.query || '')).trim();
    },

    bookIsDirectDownload(item) {
      return !!(item?.direct_download && ['oceanofpdf', 'gutenberg'].includes(item?._src || item?.source) && item?.download_url);
    },

    bookIsTorrentFallback(item) {
      return item?._src === 'piratebay' || !!item?.magnet;
    },

    bookDownloadItems() {
      const rows = Alpine.store('queue')?.torrentItems || [];
      return rows
        .filter(item => item?.workflow_owner === 'books' || ['book', 'books', 'ebook', 'ebooks'].includes(String(item?.category || '').toLowerCase()))
        .sort((a, b) => Number(b?.updated_at || b?.created_at || 0) - Number(a?.updated_at || a?.created_at || 0))
        .slice(0, 40);
    },

    bookDiscoverDownloadItems() {
      return this.bookDownloadItems().filter(item => !['cancelled', 'canceled', 'removed'].includes(String(item?.status || '').toLowerCase()));
    },

    bookDownloadPrimaryItem() {
      const rows = this.bookDiscoverDownloadItems();
      return rows.find(item => !this.bookDownloadIsComplete(item) && !this.bookDownloadCanRetry(item))
        || rows.find(item => this.bookDownloadCanRetry(item))
        || rows[0]
        || null;
    },

    bookDownloadPrimaryItems() {
      const item = this.bookDownloadPrimaryItem();
      return item ? [item] : [];
    },

    bookDownloadRecentItems() {
      const primary = this.bookDownloadPrimaryItem();
      return this.bookDiscoverDownloadItems().filter(item => {
        if (!primary) return true;
        if (item?.id != null && primary?.id != null) return String(item.id) !== String(primary.id);
        return item !== primary;
      }).slice(0, 5);
    },

    bookDownloadProgressLabel(item) {
      const progress = Number(item?.progress || 0);
      if (!this.bookDownloadIsComplete(item) && progress > 0 && progress < 100) return `${Math.round(progress)}%`;
      return this.bookDownloadStatus(item).label;
    },

    bookDownloadInitials(item) {
      const title = String(item?.title || item?.display_title || 'Book')
        .replace(/\.(?:epub|pdf|mobi|azw3?|cbz|cbr)$/i, '')
        .trim();
      const words = title.split(/\s+/).filter(Boolean);
      return (words.length > 1 ? `${words[0][0]}${words[1][0]}` : words[0]?.slice(0, 2) || 'BK').toUpperCase();
    },

    bookDownloadIsComplete(item) {
      return ['moved', 'completed', 'done'].includes(String(item?.status || '').toLowerCase());
    },

    bookDownloadSummary() {
      const rows = this.bookDiscoverDownloadItems();
      const ready = rows.filter(item => this.bookDownloadIsComplete(item)).length;
      const attention = rows.filter(item => this.bookDownloadCanRetry(item)).length;
      const active = Math.max(0, rows.length - ready - attention);
      return [
        active ? `${active} active` : '',
        ready ? `${ready} ready` : '',
        attention ? `${attention} need attention` : '',
      ].filter(Boolean).join(' · ') || 'No current book requests';
    },

    bookDownloadPurpose(item) {
      const status = String(item?.status || '').toLowerCase();
      if (this.bookDownloadIsComplete(item)) return 'Imported into Books. Open it, read it, or send it to an e-reader.';
      if (this.bookDownloadCanRetry(item)) return 'The request needs action. Retry it here without opening Torrent Review.';
      if (['ready', 'ready_for_review', 'staging_missing'].includes(status)) return 'Downloaded. PiMedia is verifying the files now; it only asks you if confidence is too low.';
      if (item?.kindle_requested || item?.kindle_user_id) return 'Downloading to Books, then sending automatically to your Kindle.';
      if (item?.kobo_device_ids) return 'Downloading to Books, then delivering automatically to your Kobo receiver.';
      return 'Downloading in Books. A verified release imports automatically when it finishes.';
    },

    bookDownloadRowActionLabel(item) {
      return this.bookDownloadIsComplete(item)
        ? `Open ${item?.title || 'book'} in the library`
        : `Open details for ${item?.title || 'book download'}`;
    },

    async openBookDownloadRow(item) {
      if (!item) return;
      if (this.bookDownloadIsComplete(item)) {
        await this.openBookDownloadInLibrary(item);
        return;
      }
      this.openBookDetail({
        ...item,
        title: item.title || item.display_title || 'Book download',
        _src: item._src || (item.magnet ? 'piratebay' : 'library'),
        _bookRequestActive: !this.bookDownloadCanRetry(item),
        _bookRequestQueueId: item.id || '',
      });
    },

    async openBookDownloadInLibrary(item) {
      if (!this.bookDownloadIsComplete(item)) return;
      await this._loadRecentlyAdded();
      const local = await this.findLibraryBook({
        title: item?.title || item?.display_title || 'Book',
        author: item?.author || '',
      });
      if (!local?.rel) {
        Alpine.store('app').toast('The download finished, but the imported library file is still being indexed.', 'info', 6000);
        return;
      }
      this.pickLibraryItem({ ...local, _kind: 'book' });
      this.setSection('library');
      Alpine.nextTick(() => document.querySelector('.booksCinemaPage .bookLibraryWorkspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    async sendBookDownloadToKindle(item) {
      if (!this.bookDownloadIsComplete(item)) return;
      const local = await this.findLibraryBook({
        title: item?.title || item?.display_title || 'Book',
        author: item?.author || '',
      });
      if (!local?.rel) {
        Alpine.store('app').toast('The imported book is still being indexed. Refresh and try again shortly.', 'info', 6000);
        return;
      }
      await this.sendSelectedBookToKindle(local);
    },

    bookDownloadStatus(item) {
      const status = String(item?.status || '').toLowerCase();
      if (['moved', 'completed', 'done'].includes(status)) return { label: 'Added to library', tone: 'green' };
      if (['ready', 'ready_for_review', 'staging_missing'].includes(status)) return { label: 'Needs attention', tone: 'orange' };
      if (['failed', 'error', 'cancelled', 'removed'].includes(status)) return { label: status === 'cancelled' ? 'Cancelled' : 'Failed', tone: 'red' };
      if (status === 'moving') return { label: 'Importing', tone: 'blue' };
      if (['queued', 'stopped', 'paused', 'stalled'].includes(status)) return { label: status === 'queued' ? 'Queued' : 'Waiting', tone: 'orange' };
      return { label: 'Downloading', tone: 'blue' };
    },

    bookDownloadDetail(item) {
      const status = this.bookDownloadStatus(item).label;
      const progress = Number(item?.progress || 0);
      return [status, progress > 0 && progress < 100 ? `${Math.round(progress)}%` : '', item?.status_message, item?.diagnostic]
        .filter(Boolean)
        .join(' · ');
    },

    bookDownloadCanCancel(item) {
      return ['queued', 'downloading', 'processing', 'finalising', 'paused', 'stalled', 'stopped', 'ready', 'ready_for_review', 'staging_missing'].includes(String(item?.status || '').toLowerCase());
    },

    bookDownloadCanRetry(item) {
      return ['failed', 'error', 'cancelled', 'removed', 'staging_missing'].includes(String(item?.status || '').toLowerCase());
    },

    async refreshBookDownloads() {
      await Alpine.store('queue')?.poll?.();
      this.syncBookDownloadState();
    },

    async cancelBookDownload(item) {
      if (!item?.id || !this.bookDownloadCanCancel(item)) return;
      this.openBookCancelConfirm(item, 'cancel');
    },

    openBookCancelConfirm(item, action = 'cancel') {
      if (!item?.id) return;
      this.bookCancelConfirmItem = item;
      this.bookCancelConfirmAction = action === 'remove' ? 'remove' : 'cancel';
    },

    closeBookCancelConfirm() {
      if (this.bookQueueBusyId) return;
      this.bookCancelConfirmItem = null;
      this.bookCancelConfirmAction = 'cancel';
    },

    async confirmBookCancel() {
      const item = this.bookCancelConfirmItem;
      if (!item?.id || this.bookQueueBusyId) return;
      const remove = this.bookCancelConfirmAction === 'remove';
      this.bookQueueBusyId = item.id;
      this.bookQueueBusyStartedAt = Date.now();
      try {
        if (remove) await API.torrentDelete(item.id);
        else await API.torrentCancel(item.id);
        if (remove) {
          delete this.bookQueuePrep[item.id];
          if (String(this.bookQueueSelectedId) === String(item.id)) this.bookQueueSelectedId = '';
        }
        await this.refreshBookDownloads();
        this.bookCancelConfirmItem = null;
        Alpine.store('app').toast(remove ? 'Request removed from Books' : 'Book download cancelled', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || (remove ? 'Could not remove the request' : 'Could not cancel book download'), 'bad');
      } finally {
        this.bookQueueBusyId = '';
        this.bookQueueBusyStartedAt = 0;
      }
    },

    async retryBookDownload(item) {
      if (!item?.id || !this.bookDownloadCanRetry(item)) return;
      try {
        await API.torrentRetry(item.id);
        await this.refreshBookDownloads();
        Alpine.store('app').toast('Book download retry started', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not retry book download', 'bad');
      }
    },

    bookQueueGroup(item) {
      const status = String(item?.status || '').toLowerCase();
      if (['ready', 'ready_for_review'].includes(status)) return 'review';
      if (['cancelled', 'canceled', 'removed'].includes(status)) return 'cancelled';
      if (['failed', 'error', 'staging_missing'].includes(status)) return 'failed';
      if (['moved', 'completed', 'done'].includes(status)) {
        const delivery = item?.book_delivery_result || {};
        if (Number(delivery.kobo_waiting || 0) + Number(delivery.kobo_failed || 0) + Number(delivery.kindle_failed || 0) > 0) return 'delivery';
        return 'moved';
      }
      return 'active';
    },

    bookQueueItems() {
      return this.bookDownloadItems().filter(item => this.bookQueueFilter === 'all' || this.bookQueueGroup(item) === this.bookQueueFilter);
    },

    bookQueueAttentionCount() {
      return this.bookDownloadItems().filter(item => ['review', 'failed', 'delivery'].includes(this.bookQueueGroup(item))).length;
    },

    bookQueueSelected() {
      const visible = this.bookQueueItems();
      return visible.find(item => String(item.id) === String(this.bookQueueSelectedId)) || visible[0] || null;
    },

    bookQueueSelect(item, openMobile = false) {
      if (!item?.id) return;
      this.bookQueueSelectedId = item.id;
      this.bookQueueError = '';
      this.syncBookTransferTarget(item);
      if (this.bookQueueGroup(item) === 'review') this.loadBookQueuePrep(item);
      if (openMobile && this.isBookMobileLayout()) this.setBookMobilePane('transfer', 'selected');
    },

    setBookQueueFilter(filter) {
      this.bookQueueFilter = ['all', 'review', 'active', 'delivery', 'failed', 'cancelled', 'moved'].includes(filter) ? filter : 'all';
      const selected = this.bookQueueSelected();
      this.bookQueueSelectedId = selected?.id || '';
      if (selected) this.syncBookTransferTarget(selected);
      if (selected && this.bookQueueGroup(selected) === 'review') this.loadBookQueuePrep(selected);
    },

    bookQueueKind(item = this.bookQueueSelected()) {
      const category = String(item?.category || '').toLowerCase();
      return category.includes('audio') ? 'audiobooks' : 'books';
    },

    bookQueueKindLabel(item = this.bookQueueSelected()) {
      return this.bookQueueKind(item) === 'audiobooks' ? 'Audiobook' : 'Ebook';
    },

    bookQueueSource(item = this.bookQueueSelected()) {
      const source = String(item?.source || item?.provider || '').toLowerCase();
      if (source.includes('audio')) return 'AudioBookBay';
      if (source.includes('pirate')) return 'PirateBay ebooks';
      return this.bookQueueKind(item) === 'audiobooks' ? 'Audiobook source' : 'PirateBay ebooks';
    },

    bookQueueStatus(item = this.bookQueueSelected()) {
      const group = this.bookQueueGroup(item);
      if (group === 'review') return { label: 'Review', tone: 'blue' };
      if (group === 'cancelled') return { label: 'Cancelled', tone: 'orange' };
      if (group === 'failed') return this.bookQueueEngineUnavailable(item)
        ? { label: 'Download engine offline', tone: 'red' }
        : { label: 'Needs source', tone: 'red' };
      if (group === 'delivery') {
        const delivery = item?.book_delivery_result || {};
        const failed = Number(delivery.kobo_failed || 0) + Number(delivery.kindle_failed || 0);
        return { label: failed ? 'Delivery failed' : 'Waiting', tone: failed ? 'red' : 'orange' };
      }
      if (group === 'moved') {
        const delivery = item?.book_delivery_result || {};
        const delivered = Number(delivery.kindle_sent || 0) + Number(delivery.kobo_ready || 0);
        return { label: delivered ? 'Delivered' : 'Imported', tone: 'green' };
      }
      if (String(item?.status || '').toLowerCase() === 'moving') return { label: 'Moving', tone: 'orange' };
      const progress = Math.round(Number(item?.progress || 0));
      return { label: progress > 0 ? `${progress}%` : 'Queued', tone: 'orange' };
    },

    bookQueuePrepFor(item = this.bookQueueSelected()) {
      return item?.id ? (this.bookQueuePrep[item.id] || null) : null;
    },

    bookQueuePrepFiles() {
      return this.bookQueuePrepFor()?.files || [];
    },

    bookQueuePrepValue(field) {
      return this.bookQueuePrepFor()?.[field] ?? '';
    },

    bookQueueCoverUrl() {
      const prep = this.bookQueuePrepFor();
      return prep?.coverUrl || prep?.posterUrl || '';
    },

    handleBookQueueCoverError() {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep) return;
      this.bookQueuePrep = {
        ...this.bookQueuePrep,
        [item.id]: { ...prep, coverUrl: '', posterUrl: '', coverReady: false },
      };
    },

    markBookQueueCoverReady() {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep) return;
      this.bookQueuePrep = {
        ...this.bookQueuePrep,
        [item.id]: { ...prep, coverReady: true },
      };
    },

    bookQueueMetadataLabel() {
      const prep = this.bookQueuePrepFor();
      if (!prep) return '';
      const matches = Array.isArray(prep.matches) ? prep.matches.length : 0;
      if (!matches) return prep.metadataQuery ? `No catalog match for “${prep.metadataQuery}”` : '';
      const provider = prep.metadataProvider || 'Open Library';
      return `${matches} catalog match${matches === 1 ? '' : 'es'} · ${provider}`;
    },

    updateBookQueuePrep(field, value) {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep || !['title', 'year', 'author', 'destType'].includes(field)) return;
      this.bookQueuePrep = { ...this.bookQueuePrep, [item.id]: { ...prep, [field]: value } };
    },

    toggleBookQueueFile(rel, keep) {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep) return;
      this.bookQueuePrep = {
        ...this.bookQueuePrep,
        [item.id]: { ...prep, files: prep.files.map(file => file.rel === rel ? { ...file, keep } : file) },
      };
    },

    bookQueueSelectedFiles() {
      return this.bookQueuePrepFiles().filter(file => file.keep);
    },

    bookQueueActionBusy(item = this.bookQueueSelected()) {
      if (this.bookQueueBusyId && this.bookQueueBusyStartedAt && Date.now() - this.bookQueueBusyStartedAt > 90000) {
        this.bookQueueBusyId = '';
        this.bookQueueBusyStartedAt = 0;
      }
      return Boolean(item?.id && this.bookQueueBusyId && String(item.id) === String(this.bookQueueBusyId));
    },

    bookAutoImportConfidence(item, prep) {
      const kept = (prep?.files || []).filter(file => file.keep);
      const ext = file => String(file?.ext || file?.rel || file?.name || '').toLowerCase().replace(/^.*\./, '');
      const ebook = new Set(['epub', 'pdf', 'mobi', 'azw', 'azw3', 'djvu', 'fb2', 'cbz', 'cbr']);
      const audio = new Set(['mp3', 'flac', 'ogg', 'aac', 'm4a', 'm4b', 'aax', 'opus', 'wma', 'wav']);
      const supporting = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'nfo', 'cue', 'm3u', 'm3u8', 'txt']);
      const title = String(prep?.title || '').trim();
      const author = String(prep?.author || '').trim();
      const metadataVerified = Boolean(author || prep?.isbn || prep?.matches?.length);
      if (!title || !kept.length) return { ok: false, reason: 'Title or files need review' };
      if (prep.destType === 'audiobooks') {
        const media = kept.filter(file => audio.has(ext(file)));
        const safe = kept.every(file => audio.has(ext(file)) || supporting.has(ext(file)));
        return { ok: safe && media.length > 0 && metadataVerified, reason: 'Audiobook metadata or file types need review' };
      }
      const media = kept.filter(file => ebook.has(ext(file)));
      const safe = kept.every(file => ebook.has(ext(file)) || supporting.has(ext(file)));
      return { ok: safe && media.length === 1 && metadataVerified, reason: 'Ebook metadata or file selection needs review' };
    },

    scheduleBookAutoImport(delay = 1200) {
      if (Alpine.store('app')?.offlineMode) return;
      clearTimeout(this._bookAutoImportTimer);
      this._bookAutoImportTimer = setTimeout(() => this.runBookAutoImport(), Math.max(200, Number(delay) || 1200));
    },

    async runBookAutoImport() {
      if (this._bookAutoImportRunning || Alpine.store('app')?.offlineMode) return;
      const item = this.bookDownloadItems().find(row => {
        if (this.bookQueueGroup(row) !== 'review') return false;
        const rowSignature = [row.status, row.updated_at, row.progress, row.staging_dir].join('|');
        const rowAttempt = this._bookAutoImportAttempts[row.id];
        return !(rowAttempt?.signature === rowSignature && Date.now() - rowAttempt.at < 10 * 60 * 1000);
      });
      if (!item?.id) return;
      const signature = [item.status, item.updated_at, item.progress, item.staging_dir].join('|');
      const attempted = this._bookAutoImportAttempts[item.id];
      if (attempted?.signature === signature && Date.now() - attempted.at < 10 * 60 * 1000) return;
      this._bookAutoImportAttempts = { ...this._bookAutoImportAttempts, [item.id]: { signature, at: Date.now() } };
      this._bookAutoImportRunning = true;
      try {
        const data = await API.torrentPrepare(item.id);
        const prep = this.normalizeBookQueuePrep(item, data || {});
        this.bookQueuePrep = { ...this.bookQueuePrep, [item.id]: prep };
        const confidence = this.bookAutoImportConfidence(item, prep);
        if (!confidence.ok) {
          this.scheduleBookAutoImport(300);
          return;
        }
        await API.torrentProcess({
          id: item.id,
          dest_type: prep.destType,
          title: String(prep.title || '').trim(),
          year: prep.year || null,
          audiobook_author: prep.destType === 'audiobooks' ? String(prep.author || '').trim() : '',
          book_author: prep.destType === 'books' ? String(prep.author || '').trim() : '',
          cover_url: prep.coverUrl || prep.posterUrl || '',
          keep_files: prep.files.filter(file => file.keep).map(file => file.rel).filter(Boolean),
          delete_files: prep.files.filter(file => !file.keep).map(file => file.rel).filter(Boolean),
          delivery_target: 'library',
        });
        Alpine.store('app').toast(`${prep.title || item.title} verified and imported automatically`, 'ok', 6000);
        await Alpine.store('queue')?.poll?.();
        this.syncBookDownloadState();
        this._loadRecentlyAdded();
        this._loadAudioRecentlyAdded();
        this.scheduleBookAutoImport(900);
      } catch (error) {
        this.bookQueueError = error?.message || 'Automatic import could not finish. The transfer is ready for manual review.';
        this.scheduleBookAutoImport(120000);
      } finally {
        this._bookAutoImportRunning = false;
      }
    },

    bookQueueSelectedFileSize() {
      return this.bookQueueFileSize(this.bookQueueSelectedFiles().reduce((total, file) => total + Number(file.size || 0), 0));
    },

    bookQueueFileType(file = {}) {
      const ext = String(file.ext || file.name?.match(/\.[^.]+$/)?.[0] || '').replace(/^\./, '').toUpperCase();
      return ext.slice(0, 5) || 'FILE';
    },

    bookQueueFileRole(file = {}) {
      if (!file.keep || file.is_sample) return 'Skipped';
      if (/\.(jpe?g|png|webp)$/i.test(file.rel || file.name || '')) return 'Supporting';
      return 'Required';
    },

    bookQueueFileDescription(file = {}) {
      if (file.is_sample) return 'Preview file · excluded by default';
      if (/\.(jpe?g|png|webp)$/i.test(file.rel || file.name || '')) return 'Matched artwork · saved with metadata';
      if (this.bookQueueKind() === 'audiobooks') return 'Audiobook media · verified for import';
      return 'Ebook media · verified for import';
    },

    syncBookTransferTarget(item = this.bookQueueSelected()) {
      if (!item || this.bookQueueKind(item) === 'audiobooks') {
        this.bookTransferTarget = 'library';
        return;
      }
      const koboIds = String(item.kobo_device_ids || '').split(',').filter(Boolean);
      if (koboIds.length && this.hasKobo()) {
        this.bookTransferTarget = 'kobo';
        this.bookTransferKoboDeviceId = koboIds[0];
        return;
      }
      if ((item.kindle_requested || item.kindle_user_id) && this.hasKindle()) {
        this.bookTransferTarget = 'kindle';
        this.bookTransferKindleEmail = item.kindle_email || '__all__';
        return;
      }
      this.bookTransferTarget = 'library';
    },

    selectBookTransferTarget(target) {
      const allowed = ['library', 'kindle', 'kobo', 'friend'];
      if (!allowed.includes(target)) return;
      if (this.bookQueueKind() === 'audiobooks' && target !== 'library') {
        Alpine.store('app').toast('Audiobooks move to Audiobookshelf instead of an e-reader', 'info');
        return;
      }
      if (target === 'kindle' && !this.hasKindle()) return;
      if (['kobo', 'friend'].includes(target) && !this.hasKobo()) return;
      this.bookTransferTarget = target;
      if (target === 'kindle' && !this.bookTransferKindleEmail) {
        this.bookTransferKindleEmail = this.kindleAccounts().length > 1 ? '__all__' : (this.kindleAddressValue(this.kindleAccounts()[0]) || '');
      }
      if (target === 'kobo' && !this.bookTransferKoboDeviceId) {
        this.bookTransferKoboDeviceId = (this.onlineKoboDevices()[0] || this.koboDevices()[0])?.id || '';
      }
    },

    bookTransferTargetReady(target = this.bookTransferTarget) {
      if (target === 'library' || this.bookQueueKind() === 'audiobooks') return true;
      if (target === 'kindle') return this.kindleAccounts().length > 0 && Boolean(this.bookTransferKindleEmail);
      if (target === 'kobo') return Boolean(this.bookTransferKoboDeviceId) && this.koboDevices().some(device => device.id === this.bookTransferKoboDeviceId);
      if (target === 'friend') return Boolean(this._koboStatus?.public_enabled);
      return false;
    },

    bookTransferTargetLabel(target = this.bookTransferTarget) {
      if (target === 'kindle') return this.bookTransferKindleEmail === '__all__' ? 'All Kindles' : (this.bookTransferKindleEmail || 'Kindle');
      if (target === 'kobo') return this.koboLabel(this.koboDevices().find(device => device.id === this.bookTransferKoboDeviceId) || {});
      if (target === 'friend') return 'Friend link';
      return this.bookQueueKind() === 'audiobooks' ? 'Audiobookshelf' : 'Library only';
    },

    bookTransferProcessOptions() {
      const target = this.bookQueueKind() === 'audiobooks' ? 'library' : this.bookTransferTarget;
      return {
        delivery_target: target,
        kindle_send_all: target === 'kindle' && this.bookTransferKindleEmail === '__all__',
        kindle_email: target === 'kindle' && this.bookTransferKindleEmail !== '__all__' ? this.bookTransferKindleEmail : '',
        kobo_device_ids: target === 'kobo' && this.bookTransferKoboDeviceId ? [this.bookTransferKoboDeviceId] : [],
      };
    },

    normalizeBookQueuePrep(item, data) {
      const suggested = data?.suggested || {};
      const kind = this.bookQueueKind(item);
      return {
        ...data,
        destType: kind,
        title: data?.suggested_title || suggested.title || item?.display_title || item?.title || '',
        author: data?.suggested_author || suggested.author || item?.author || '',
        year: data?.suggested_year || suggested.year || item?.year || '',
        coverUrl: data?.suggested_cover_url || suggested.coverUrl || suggested.posterUrl || item?.coverUrl || item?.posterUrl || '',
        posterUrl: data?.suggested_cover_url || suggested.posterUrl || suggested.coverUrl || item?.posterUrl || item?.coverUrl || '',
        coverReady: false,
        isbn: data?.suggested_isbn || suggested.isbn || item?.isbn || '',
        metadataQuery: data?.metadata_query || '',
        metadataProvider: data?.metadata_provider || '',
        matchIndex: 0,
        matches: data?.candidates || data?.tmdb_matches || [],
        files: (data?.files || []).map(file => ({
          ...file,
          keep: file.default_action === 'keep',
        })),
      };
    },

    async loadBookQueuePrep(item = this.bookQueueSelected(), force = false) {
      if (!item?.id || this.bookQueueGroup(item) !== 'review') return;
      if (!force && this.bookQueuePrep[item.id]) return;
      if (this.bookQueueLoadingId === item.id) return;
      this.bookQueueLoadingId = item.id;
      this.bookQueueError = '';
      try {
        const data = await API.torrentPrepare(item.id);
        this.bookQueuePrep = { ...this.bookQueuePrep, [item.id]: this.normalizeBookQueuePrep(item, data || {}) };
      } catch (e) {
        this.bookQueueError = e.message || 'Could not load the staged book files.';
      } finally {
        if (this.bookQueueLoadingId === item.id) this.bookQueueLoadingId = '';
      }
    },

    useNextBookQueueMatch() {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep?.matches?.length) {
        Alpine.store('app').toast('No alternate metadata matches were returned', 'info');
        return;
      }
      const matchIndex = (Number(prep.matchIndex || 0) + 1) % prep.matches.length;
      const match = prep.matches[matchIndex] || {};
      this.bookQueuePrep = {
        ...this.bookQueuePrep,
        [item.id]: {
          ...prep,
          matchIndex,
          title: match.title || match.name || prep.title,
          author: match.author || prep.author,
          year: match.year || prep.year,
          coverUrl: match.coverUrl || match.posterUrl || prep.coverUrl,
          posterUrl: match.posterUrl || match.coverUrl || prep.posterUrl,
          coverReady: false,
          isbn: match.isbn || prep.isbn,
        },
      };
    },

    bookQueueFileSize(size) {
      const bytes = Number(size || 0);
      if (!bytes) return 'Unknown size';
      if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GB`;
      if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    },

    bookQueueDestination() {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item) || {};
      if (this.bookQueueGroup(item) === 'moved') return item?.final_destination_path || 'Imported into the library';
      const title = String(prep.title || item?.title || 'Untitled').trim();
      const year = prep.year ? ` (${prep.year})` : '';
      const author = String(prep.author || '').trim();
      if (this.bookQueueKind(item) === 'audiobooks') return `/Audiobooks/${author ? `${author}/` : ''}${title}${year}/`;
      const ext = prep.files?.find(file => file.keep && /\.(epub|pdf|mobi|azw3?)$/i.test(file.rel || ''))?.ext || '.epub';
      return `/Books/${author ? `${author}/` : ''}${title}${year}${ext}`;
    },

    bookQueueNotice(item = this.bookQueueSelected()) {
      const group = this.bookQueueGroup(item);
      if (group === 'review') return 'PiMedia could not verify this release with high confidence, so it paused before moving anything. Check the title and selected files once.';
      if (group === 'cancelled') return 'This request was cancelled. Remove it from the transfer history, or ask PiMedia to look for another release.';
      if (group === 'failed' && this.bookQueueEngineUnavailable(item)) return 'The selected source is still valid. The download engine was unavailable, so PiMedia will retry it automatically when the service is ready.';
      if (group === 'failed') return item?.diagnostic || item?.error || item?.status_message || 'This release could not start or no peers supplied its metadata.';
      if (group === 'delivery') return this.bookQueueDeliverySummary(item);
      if (group === 'moved') return item?.audiobookshelf_scan_warning || this.bookQueueDeliverySummary(item) || 'The selected files were imported successfully.';
      return item?.status_message || item?.diagnostic || 'Downloading through Transmission, owned and displayed by Books.';
    },

    bookQueueNoticeTitle(item = this.bookQueueSelected()) {
      const group = this.bookQueueGroup(item);
      if (group === 'review') return 'Manual check required';
      if (group === 'cancelled') return 'Request cancelled';
      if (group === 'failed') return this.bookQueueEngineUnavailable(item) ? 'Download service unavailable' : 'Release unavailable';
      if (group === 'delivery') {
        const delivery = item?.book_delivery_result || {};
        return Number(delivery.kobo_failed || 0) + Number(delivery.kindle_failed || 0) ? 'Delivery needs attention' : 'Waiting for receiver';
      }
      if (group === 'moved') return this.bookQueueStatus(item).label === 'Delivered' ? 'Imported and delivered' : 'Import complete';
      return 'Downloading in Books';
    },

    bookQueueDeliverySummary(item = this.bookQueueSelected()) {
      const delivery = item?.book_delivery_result || {};
      const sent = Number(delivery.kindle_sent || 0);
      const ready = Number(delivery.kobo_ready || 0);
      const waiting = Number(delivery.kobo_waiting || 0);
      const failed = Number(delivery.kindle_failed || 0) + Number(delivery.kobo_failed || 0);
      const parts = [];
      if (sent) parts.push(`${sent} Kindle delivery${sent === 1 ? '' : 'ies'} sent`);
      if (ready) parts.push(`${ready} Kobo transfer${ready === 1 ? '' : 's'} ready`);
      if (waiting) parts.push(`${waiting} waiting for a Kobo receiver`);
      if (failed) parts.push(`${failed} delivery attempt${failed === 1 ? '' : 's'} failed`);
      return parts.join(' · ');
    },

    async approveBookQueueItem() {
      const item = this.bookQueueSelected();
      const prep = this.bookQueuePrepFor(item);
      if (!item?.id || !prep || this.bookQueueBusyId) return;
      const keepFiles = prep.files.filter(file => file.keep).map(file => file.rel).filter(Boolean);
      if (!keepFiles.length) {
        Alpine.store('app').toast('Select at least one file to import', 'warn');
        return;
      }
      if (prep.destType === 'books' && !this.bookTransferTargetReady()) {
        Alpine.store('app').toast(`Set up ${this.bookTransferTargetLabel()} before approving this transfer`, 'warn', 6000);
        return;
      }
      const transferTarget = prep.destType === 'books' ? this.bookTransferTarget : 'library';
      this.bookQueueBusyId = item.id;
      this.bookQueueBusyStartedAt = Date.now();
      this.bookQueueError = '';
      try {
        const result = await API.torrentProcess({
          id: item.id,
          dest_type: prep.destType,
          title: String(prep.title || '').trim(),
          year: prep.year || null,
          audiobook_author: prep.destType === 'audiobooks' ? String(prep.author || '').trim() : '',
          book_author: prep.destType === 'books' ? String(prep.author || '').trim() : '',
          cover_url: prep.coverUrl || prep.posterUrl || '',
          keep_files: keepFiles,
          delete_files: prep.files.filter(file => !file.keep).map(file => file.rel).filter(Boolean),
          ...this.bookTransferProcessOptions(),
        });
        let friendWarning = '';
        if (transferTarget === 'friend') {
          const movedBook = (result?.moved || []).find(path => /\.(epub|pdf|mobi|azw3?)$/i.test(path || ''));
          if (movedBook) {
            try {
              const friendResult = await API.bookSendToKoboFriend(movedBook, prep.title || item.title, {});
              if (friendResult?.friend) {
                this.friendTransfers = [{ ...friendResult.friend, book_title: prep.title || item.title }, ...this.friendTransfers].slice(0, 5);
              }
            } catch (error) {
              friendWarning = error?.message || 'The book imported, but the friend link could not be created.';
            }
          }
        }
        await this.refreshBookQueue();
        this._loadRecentlyAdded();
        this._loadAudioRecentlyAdded();
        const delivery = result?.book_delivery || {};
        const delivered = Number(delivery.kindle_sent || 0) + Number(delivery.kobo_ready || 0);
        const waiting = Number(delivery.kobo_waiting || 0);
        const transferMessage = transferTarget === 'friend' && !friendWarning
          ? `${prep.title || item.title} imported · friend link created`
          : delivered
            ? `${prep.title || item.title} imported · ${delivered} delivery${delivered === 1 ? '' : 'ies'} ready`
            : waiting
              ? `${prep.title || item.title} imported · waiting for Kobo`
              : `${prep.title || item.title} imported`;
        const warning = friendWarning || result?.warning || '';
        Alpine.store('app').toast(warning || transferMessage, warning ? 'warn' : 'ok', 6500);
      } catch (e) {
        this.bookQueueError = e.message || 'Could not import this book.';
        Alpine.store('app').toast(this.bookQueueError, 'bad');
      } finally {
        this.bookQueueBusyId = '';
        this.bookQueueBusyStartedAt = 0;
      }
    },

    async refreshBookQueue() {
      if (this.bookQueueRefreshBusy) return;
      this.bookQueueRefreshBusy = true;
      try {
        await Alpine.store('queue')?.poll?.();
        const selected = this.bookQueueSelected();
        this.bookQueueSelectedId = selected?.id || '';
        if (selected) this.syncBookTransferTarget(selected);
        if (selected && this.bookQueueGroup(selected) === 'review') await this.loadBookQueuePrep(selected);
        this.syncBookDownloadState();
      } catch (error) {
        Alpine.store('app').toast(error?.message || 'Could not refresh book transfers', 'bad');
      } finally {
        this.bookQueueRefreshBusy = false;
      }
    },

    async retryBookQueueItem(item = this.bookQueueSelected()) {
      if (!item?.id || this.bookQueueBusyId) return;
      this.bookQueueBusyId = item.id;
      this.bookQueueBusyStartedAt = Date.now();
      try {
        await API.torrentRetry(item.id);
        await this.refreshBookQueue();
        Alpine.store('app').toast(this.bookQueueEngineUnavailable(item) ? 'Download engine retry started' : 'Retrying the selected release', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not retry the release', 'bad');
      } finally {
        this.bookQueueBusyId = '';
        this.bookQueueBusyStartedAt = 0;
      }
    },

    bookQueueEngineUnavailable(item = this.bookQueueSelected()) {
      const text = [item?.error, item?.diagnostic, item?.status_message].filter(Boolean).join(' ').toLowerCase();
      return text.includes('could not connect to server')
        || text.includes('connection refused')
        || (text.includes('transmission') && text.includes('unable to send request'));
    },

    bookQueueRecoveryLabel(item = this.bookQueueSelected()) {
      return this.bookQueueEngineUnavailable(item) ? 'Retry download engine' : 'Search another source';
    },

    async findAnotherBookRelease(item = this.bookQueueSelected()) {
      if (!item) return;
      if (this.bookQueueEngineUnavailable(item)) {
        await this.retryBookQueueItem(item);
        return;
      }
      const title = item.media_title || item.display_title || item.original_title || item.title || '';
      const author = item.media_author || item.author || '';
      this.query = [title, author].filter(Boolean).join(' ').trim();
      this.source = 'oceanofpdf';
      this.bookMobileTransferDetailOpen = false;
      this.bookQueueError = '';
      this.setSection('search');
      if (this.query) await this.search();
      Alpine.store('app').toast('Choose the edition you want; PiMedia will keep that choice.', 'info', 6000);
    },

    async cancelBookQueueItem(item = this.bookQueueSelected()) {
      if (!item?.id || this.bookQueueBusyId) return;
      this.openBookCancelConfirm(item, 'cancel');
    },

    async deleteBookQueueItem(item = this.bookQueueSelected()) {
      if (!item?.id || this.bookQueueBusyId) return;
      this.openBookCancelConfirm(item, 'remove');
    },

    async retryBookQueueScan(item = this.bookQueueSelected()) {
      if (!item?.id || this.bookQueueBusyId) return;
      this.bookQueueBusyId = item.id;
      this.bookQueueBusyStartedAt = Date.now();
      try {
        await API.torrentAudiobookshelfScan(item.id);
        await this.refreshBookQueue();
        Alpine.store('app').toast('Audiobookshelf scan requested', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not scan Audiobookshelf', 'bad');
      } finally {
        this.bookQueueBusyId = '';
        this.bookQueueBusyStartedAt = 0;
      }
    },

    syncBookDownloadState() {
      const rows = this.bookDownloadItems();
      const signature = rows.map(item => `${item.id}:${item.status}:${Math.round(Number(item.progress || 0))}`).join('|');
      const completed = rows.some(item => ['moved', 'completed', 'done'].includes(String(item?.status || '').toLowerCase()));
      if (this._bookDownloadSignature && signature !== this._bookDownloadSignature && completed) this._loadRecentlyAdded();
      this._bookDownloadSignature = signature;
    },

	    bookCoverUrl(item) {
	      return this.bookRealCoverUrl(item) || this.bookGeneratedCoverUrl(item);
	    },

	    handleBookCoverError(item, failedUrl = '') {
	      const key = this.bookCoverKey(item);
	      const brokenUrl = String(failedUrl || this.bookRealCoverUrl(item) || '').trim();
	      if (brokenUrl && !brokenUrl.startsWith('data:')) {
	        this.bookCoverBrokenUrls = { ...this.bookCoverBrokenUrls, [brokenUrl]: true };
	      }
	      if (key) {
	        const next = { ...this.bookCoverCache };
	        if (!brokenUrl || next[key] === brokenUrl) delete next[key];
	        this.bookCoverCache = next;
	      }
	      // The generated cover is displayed immediately. In the background,
	      // ask the metadata providers once for a different real cover.
	      if (item && key) window.setTimeout(() => this.hydrateBookCovers([item], 1, true), 0);
	    },

    recoverAudioCover(item) {
      if (!item) return;
      const key = this.bookCoverKey(item);
      const attempts = Number(this.bookCoverRetries[key] || 0);
      this.handleBookCoverError(item);
      if (!key || attempts >= 1) return;
      this.bookCoverRetries = { ...this.bookCoverRetries, [key]: attempts + 1 };
      const misses = { ...this.bookCoverMisses };
      delete misses[key];
      this.bookCoverMisses = misses;
      this.hydrateBookCovers([item], 1, true);
    },

    bookRealCoverUrl(item) {
      if (!item) return '';
      const key = this.bookCoverKey(item);
      // A book in the library has a cover the server picked and stored (the
      // book's own art, or a large catalogue image). Use it before any
      // thumbnail the browser found while browsing.
      const libraryCover = [item.cover_url, item.coverUrl].map(value => String(value || '')).find(value => value.startsWith('/api/v1/books/library-cover') || value.startsWith('/api/v1/books/audiobook-cover')) || '';
      // Everything else (search results, recommendations, detail pages)
      // gets a sharp server-cached catalogue cover, with the client's own
      // thumbnail passed along as a hint and kept as a fallback.
      const candidates = [
	        libraryCover,
	        this.bookCatalogCoverUrl(item),
	        key ? this.bookCoverCache[key] : '',
	        item.coverUrl,
	        item.cover_url,
	        item.posterUrl,
	        item.poster_url,
	        item.thumbnail,
	        item.image,
	      ].map(value => this.bookCoverLargeUrl(String(value || '').trim())).filter(Boolean);
	      const url = candidates.find(value => !this.bookCoverBrokenUrls[value]) || '';
	      if (url.startsWith('/api/v1/books/')) API.primeBookCoverAuth?.();
	      return url;
    },

    bookCatalogCoverUrl(item) {
      if (!item) return '';
      const isAudio = item?._kind === 'audiobook' || String(item?.category || '').toLowerCase().includes('audio');
      const identity = isAudio ? this.audioCatalogIdentity(item) : { title: this.bookTitle(item), author: this.bookAuthor(item) };
      const title = String(identity.title || '').replace(/\.(epub|pdf|mobi|azw3?|txt)$/i, '').trim();
      const isbn = String(item.isbn || item.isbn13 || item.isbn_13 || '').replace(/[^0-9Xx]/g, '');
      if ((!title || /^untitled/i.test(title)) && !isbn) return '';
      const hint = [item.coverUrl, item.cover_url, item.posterUrl, item.poster_url, item.thumbnail, item.image]
        .map(value => String(value || '').trim())
        .find(value => /^https?:\/\//.test(value) && !this.bookCoverBrokenUrls[value]) || '';
      const params = new URLSearchParams({ title: title.slice(0, 200) });
      const author = String(identity.author || '').trim();
      if (author && !/^unknown/i.test(author)) params.set('author', author.slice(0, 120));
      if (isbn.length === 10 || isbn.length === 13) params.set('isbn', isbn);
      if (isAudio) params.set('kind', 'audiobook');
      if (hint) params.set('hint', hint.slice(0, 1500));
      return `/api/v1/books/catalog-cover?${params.toString()}`;
    },

    bookCoverLargeUrl(url = '') {
      // Catalogue thumbnails are 128-180px wide and look soft on a cover card.
      if (!url || url.startsWith('/') || url.startsWith('data:') || url.startsWith('blob:')) return url;
      if (url.includes('covers.openlibrary.org')) return url.replace(/-(S|M)\.jpg/, '-L.jpg');
      if (url.includes('mzstatic.com')) return url.replace(/\/\d+x\d+bb\./, '/600x600bb.');
      if (/books\.google|googleusercontent/.test(url)) {
        const clean = url.replace(/&edge=curl/, '').replace(/^http:/, 'https:');
        return clean.includes('fife=') ? clean : `${clean}${clean.includes('?') ? '&' : '?'}fife=w600-h900`;
      }
      return url;
    },

    bookGeneratedCoverUrl(item) {
      const isAudio = item?._kind === 'audiobook' || String(item?.category || '').toLowerCase().includes('audio');
      const title = isAudio ? this.audioDisplayTitle(item) : this.bookTitle(item);
      const author = isAudio ? this.audioDisplayAuthor(item) : this.bookAuthor(item);
      const key = this.bookCoverKey(item) || title;
      let hash = 0;
      for (let i = 0; i < key.length; i += 1) hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
      const palettes = [
        ['#243b55', '#d6a25e'],
        ['#315f53', '#a6d6b8'],
        ['#5c3a6f', '#d9b3ff'],
        ['#6d3f2b', '#e2b173'],
        ['#243f6b', '#89c2ff'],
        ['#602f46', '#f0a9bf'],
      ];
      const [a, b] = palettes[Math.abs(hash) % palettes.length];
      const safeTitle = title.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      const safeAuthor = author.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
      const words = safeTitle.split(/\s+/).filter(Boolean);
      const lines = [];
      let line = '';
      for (const word of words) {
        const next = `${line} ${word}`.trim();
        if (next.length > 18 && line && lines.length < 2) {
          lines.push(line);
          line = word;
        } else if (lines.length < 3) {
          line = next;
        }
      }
      if (line && lines.length < 3) lines.push(line);
      const titleLines = lines.slice(0, 3).map((text, index) => {
        const clipped = text.length > 20 ? `${text.slice(0, 19)}…` : text;
        return `<text x="42" y="${222 + index * 46}" fill="#fff" font-family="Inter,Arial,sans-serif" font-size="${index ? 29 : 33}" font-weight="800">${clipped}</text>`;
      }).join('');
      const authorLine = safeAuthor.length > 28 ? `${safeAuthor.slice(0, 27)}…` : safeAuthor;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="540" viewBox="0 0 360 540"><defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="360" height="540" rx="20" fill="url(#g)"/><rect x="22" y="22" width="316" height="496" rx="14" fill="none" stroke="rgba(255,255,255,.28)" stroke-width="2"/><circle cx="288" cy="82" r="42" fill="rgba(255,255,255,.14)"/><text x="42" y="92" fill="rgba(255,255,255,.72)" font-family="Inter,Arial,sans-serif" font-size="15" font-weight="800" letter-spacing="3">${isAudio ? 'AUDIOBOOK' : 'PIMEDIA'}</text>${titleLines}<text x="42" y="456" fill="rgba(255,255,255,.82)" font-family="Inter,Arial,sans-serif" font-size="18">${authorLine}</text></svg>`;
      return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
    },

    restoreBookCoverCache() {
      try {
        const raw = localStorage.getItem('pimedia_book_cover_cache_v1') || '{}';
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.bookCoverCache = parsed;
        }
      } catch {
        this.bookCoverCache = {};
      }
    },

    persistBookCoverCache() {
      try {
        const entries = Object.entries(this.bookCoverCache || {}).slice(-160);
        localStorage.setItem('pimedia_book_cover_cache_v1', JSON.stringify(Object.fromEntries(entries)));
      } catch { /* cache persistence is optional */ }
    },

    bookCoverKey(item) {
      if (!item) return '';
      const isAudio = item?._kind === 'audiobook' || String(item?.category || '').toLowerCase().includes('audio');
      const identity = isAudio ? this.audioCatalogIdentity(item) : { title: this.bookTitle(item), author: this.bookAuthor(item) };
      return [identity.title, identity.author, item.isbn || '', isAudio ? '' : (item.rel || '')]
        .map(value => String(value || '').toLowerCase().trim())
        .filter(Boolean)
        .join('|');
    },

    bookInitial(item) {
      return (this.bookTitle(item).trim()[0] || 'B').toUpperCase();
    },

    bookRecommendationItems() {
      const seen = new Set();
      const out = [];
      for (const section of this.bookRecommendations || []) {
        for (const item of section.items || []) {
          const key = this.bookCoverKey(item) || item.id || [item.title, item.author, item.year].filter(Boolean).join('|');
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({ ...item, _suggestionKind: 'recommendation', _bookKey: key });
        }
      }
      // The connected catalogue can be temporarily unavailable (or return no
      // sections for a new account). Keep Discover useful by falling back to
      // the signed-in user's library, then to stable catalogue seeds. These
      // remain real, clickable catalogue items rather than decorative cards.
      if (!out.length) {
        for (const item of [...(this.recentlyAdded || []), ...(this.offlineBooks || [])]) {
          const candidate = { ...item, _suggestionKind: 'recent' };
          const key = this.bookCoverKey(candidate) || candidate.id || candidate.rel;
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({ ...candidate, _bookKey: key });
          if (out.length >= 6) break;
        }
      }
      if (out.length < 6) {
        const seeds = [
          ['Fourth Wing', 'Rebecca Yarros', 2023, '9781649374042'],
          ['Project Hail Mary', 'Andy Weir', 2021, '9780593135204'],
          ['A Court of Thorns and Roses', 'Sarah J. Maas', 2015, '9781619635180'],
          ['Circe', 'Madeline Miller', 2018, '9780316556347'],
          ['The Will of the Many', 'James Islington', 2023, '9781982141172'],
          ['The Night Circus', 'Erin Morgenstern', 2011, '9780307744432'],
        ];
        for (const [title, author, year, isbn] of seeds) {
          const identity = `${title}|${author}`.toLowerCase();
          if (out.some(existing => `${this.bookTitle(existing)}|${this.bookAuthor(existing)}`.toLowerCase() === identity)) continue;
          const item = {
            title, author, year, isbn,
            cover_url: `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg`,
            description: 'Open the best matching edition, then choose whether to add it to your library, save it offline, or deliver it to a linked reader.',
            _suggestionKind: 'catalog',
          };
          const key = this.bookCoverKey(item) || isbn;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push({ ...item, _bookKey: key });
          if (out.length >= 6) break;
        }
      }
      return out;
    },

    bookRecommendationKey(item, index = 0) {
      return item?._bookKey || this.bookCoverKey(item) || item?.id || `book-${index}`;
    },

    bookSuggestionKey(item, index = 0) {
      const base = this.bookRecommendationKey(item, index);
      const kind = item?._suggestionKind || item?._src || 'book';
      return `${kind}:${base}`;
    },

    bookSuggestionSourceLabel(item = {}) {
      item = item || {};
      const source = String(item._src || item.source || '').toLowerCase();
      if (source === 'oceanofpdf') return 'OceanofPDF';
      if (source === 'gutenberg') return 'Project Gutenberg';
      if (source === 'piratebay') return 'PirateBay';
      if (item._suggestionKind === 'recent' || item.rel || item.path) return 'Your library';
      if (['catalog', 'recommendation'].includes(item._suggestionKind)) return 'Open Library';
      return this.sourceLabel(item);
    },

    async searchOceanEditions(q, limit, isCurrent = () => true) {
      // A browser challenge can outlast several keystrokes. Queue the newest
      // search behind the active one, and discard superseded suggestions.
      const previous = this._bookOceanSearchRequest;
      const request = (async () => {
        if (previous) await previous.catch(() => {});
        if (!isCurrent()) return { results: [] };
        return API.booksSearch(q, 'oceanofpdf', limit);
      })();
      this._bookOceanSearchRequest = request;
      try {
        return await request;
      } finally {
        if (this._bookOceanSearchRequest === request) this._bookOceanSearchRequest = null;
      }
    },

    bookSuggestionWords(value) {
      return (String(value || '').toLowerCase().normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+/gu) || [])
        .filter(word => word !== 'by');
    },

    bookSuggestionRank(query, item = {}) {
      const normalize = value => String(value || '').toLowerCase().normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
      const q = normalize(query);
      const title = normalize(this.bookTitle(item));
      const words = this.bookSuggestionWords(query);
      const titleWords = this.bookSuggestionWords(this.bookTitle(item));
      const authorWords = this.bookSuggestionWords(this.bookAuthor(item));
      const exactTitleAndAuthor = titleWords.length > 0
        && titleWords.every(word => words.includes(word))
        && words.every(word => titleWords.includes(word) || authorWords.includes(word));
      const titleMatches = words.filter(word => titleWords.includes(word)).length;
      const titleCoverage = words.length ? titleMatches / words.length : 0;
      const titlePrecision = titleWords.length ? titleMatches / titleWords.length : 0;
      const source = String(item._src || item.source || '').toLowerCase();
      return (title === q || exactTitleAndAuthor ? 120 : (title.startsWith(q) ? 70 : 0))
        + titleCoverage * 45 + titlePrecision * 45
        + (authorWords.length ? authorWords.filter(word => words.includes(word)).length / authorWords.length * 18 : 0)
        + (source === 'oceanofpdf' ? 30 : (source === 'gutenberg' ? 12 : 0))
        + (item.direct_download ? 12 : 0)
        + (item._suggestionKind === 'catalog' ? 8 : 0);
    },

    bookSuggestionItems() {
      if (this.source === 'audiobook') return this.audioSuggestionItems();
      const q = this.query.trim().toLowerCase();
      const queryWords = this.bookSuggestionWords(q);
      const rows = [
        ...(this.bookSuggestionResults || []).map(item => ({ ...item, _suggestionKind: item._suggestionKind || 'catalog' })),
        ...(this.results || []).map(item => ({ ...item, _suggestionKind: 'result' })),
        ...this.bookRecommendationItems(),
        ...(this.recentlyAdded || []).map(item => ({ ...item, _suggestionKind: 'recent' })),
      ].sort((a, b) => this.bookSuggestionRank(q, b) - this.bookSuggestionRank(q, a));
      const seen = new Set();
      return rows.filter(item => {
        const key = this.bookCoverKey(item) || this.bookTitle(item);
        if (!key || seen.has(key)) return false;
        const hay = this.bookSuggestionWords([this.bookTitle(item), this.bookAuthor(item), item.year, item.parent, item.filename].filter(Boolean).join(' ')).join(' ');
        if (!queryWords.every(word => hay.includes(word))) return false;
        seen.add(key);
        return true;
      }).slice(0, 8);
    },

    primeLocalBookSuggestions(q = this.query) {
      const rows = this.bookSuggestionItems();
      if (rows.length) {
        this.status = q.trim()
          ? `${rows.length} local match${rows.length === 1 ? '' : 'es'} while online search checks sources`
          : 'Recommended books are ready';
      }
      return rows;
    },

    openBookSuggestions(owner = '') {
      if (owner) this.bookSuggestionsOwner = owner;
      this.bookSuggestionsOpen = true;
      if (this.source === 'audiobook') {
        this.loadAudioTab();
        this.scheduleAudioSuggestions();
        return;
      }
      this.primeLocalBookSuggestions();
      this.scheduleBookSuggestions();
      if (!this.bookRecommendations.length && !this.bookRecommendationsLoading) this._loadRecommendations(false);
      if (!this.recentlyAdded.length && !this.recentLoading) this._loadRecentlyAdded();
    },

    closeBookSuggestions(owner = '') {
      if (owner && this.bookSuggestionsOwner !== owner) return;
	      clearTimeout(this._bookSuggestionTimer);
	      this._bookSuggestionRequestSeq += 1;
	      this.bookSuggestionLoading = false;
      this.bookSuggestionsOpen = false;
      this.bookSuggestionsOwner = '';
    },

    focusBookSearch(owner = '') {
      this.openBookSuggestions(owner);
    },

    scheduleBookSuggestions(owner = '') {
      if (owner) this.bookSuggestionsOwner = owner;
      clearTimeout(this._bookSuggestionTimer);
      this.bookSuggestionsOpen = true;
      if (this.source === 'audiobook') {
        this.scheduleAudioSuggestions();
        return;
      }
      this.primeLocalBookSuggestions(this.query);
      const q = this.query.trim();
      if (q.length < 2) {
	        this._bookSuggestionRequestSeq += 1;
        this.bookSuggestionResults = [];
        this.bookSuggestionLoading = false;
        return;
      }
	      const requestOwner = this.bookSuggestionsOwner;
	      this._bookSuggestionTimer = setTimeout(() => this.searchBookSuggestions(q, requestOwner), 650);
    },

	    async searchBookSuggestions(q = this.query.trim(), requestOwner = this.bookSuggestionsOwner) {
      if (!q || q.length < 2) return;
	      const requestSeq = ++this._bookSuggestionRequestSeq;
      const key = q.toLowerCase();
      const selectedSource = this.source;
	      const isCurrent = () => requestSeq === this._bookSuggestionRequestSeq
	        && this.query.trim().toLowerCase() === key
	        && this.source === selectedSource
	        && this.source !== 'audiobook'
	        && this.bookSuggestionsOwner === requestOwner;
      this.bookSuggestionLoading = true;
      try {
        const catalogRequest = API.bookRecommendationSeeds('books', q, 8).catch(() => ({ items: [] }));
        const sourceRequest = selectedSource === 'piratebay'
          ? API.torrentSearch(q, 'piratebay', 'ebooks', 1).catch(() => ({ results: [] }))
          : this.searchOceanEditions(q, undefined, isCurrent).catch(error => ({ results: [], message: error.message }));
        const catalog = await catalogRequest;
	        if (!isCurrent()) return false;
        const catalogRows = (catalog.items || catalog.seeds || []).map(item => ({ ...item, _suggestionKind: 'catalog' }));
        this.bookSuggestionResults = catalogRows;
        const sourceData = await sourceRequest;
	        if (!isCurrent()) return false;
        const sourceRows = (sourceData.results || []).map(item => ({
          ...item,
          _src: selectedSource === 'piratebay' ? 'piratebay' : (item.source || 'oceanofpdf'),
          _suggestionKind: 'source',
        }));
        this.bookSuggestionResults = [...sourceRows, ...catalogRows]
          .sort((a, b) => this.bookSuggestionRank(q, b) - this.bookSuggestionRank(q, a));
        this.status = sourceRows.length
          ? `${sourceRows.length} downloadable ${this.bookSuggestionSourceLabel(sourceRows[0])} result${sourceRows.length === 1 ? '' : 's'}`
          : (sourceData.message || 'No downloadable edition found in this source. Catalog suggestions are shown.');
	        return true;
      } catch {
	        if (isCurrent()) this.bookSuggestionResults = [];
	        return false;
      } finally {
	        if (requestSeq === this._bookSuggestionRequestSeq) this.bookSuggestionLoading = false;
      }
    },

    async openBookSuggestion(item) {
      if (!item) return;
      this.closeBookSuggestions();
      if (this.source === 'audiobook' || item._suggestionKind === 'audio-recommendation' || item._kind === 'audiobook') {
        this.openAudiobookDetail(item, { search: true });
        return;
      }
      if (this.isBookMobileLayout()) {
        this.selectDiscoverBook(item, { resolve: ['recommendation', 'catalog'].includes(item._suggestionKind) });
        return;
      }
      if (['recommendation', 'catalog'].includes(item._suggestionKind)) {
        this.openBookDetail(item, { resolve: true });
        return;
      }
      this.openBookDetail(item);
    },

	    async hydrateBookCovers(items, limit = 2, force = false) {
      const targets = (items || [])
        .filter(item => item && !this.bookRealCoverUrl(item))
        .filter(item => {
          const key = this.bookCoverKey(item);
          return key && !this.bookCoverPending[key] && (force || !this.bookCoverMisses[key]);
        })
        .slice(0, Math.max(0, limit));
      if (!targets.length || !API.bookCoverTest) return;
      const pending = { ...this.bookCoverPending };
      for (const item of targets) pending[this.bookCoverKey(item)] = true;
      this.bookCoverPending = pending;
      const run = async () => {
        let cursor = 0;
        const worker = async () => {
          while (cursor < targets.length) {
            const item = targets[cursor++];
            const key = this.bookCoverKey(item);
            if (!key || this.bookCoverCache[key]) continue;
            const isAudio = item?._kind === 'audiobook' || String(item?.category || '').toLowerCase().includes('audio');
            const identity = isAudio ? this.audioCatalogIdentity(item) : { title: this.bookTitle(item).replace(/\.(epub|pdf|mobi|azw3?)$/i, ''), author: this.bookAuthor(item) || item.parent || '' };
            try {
              const data = await API.bookCoverTest(identity.title, identity.author, item.isbn || '');
              if (data?.coverUrl) {
                this.bookCoverCache = { ...this.bookCoverCache, [key]: data.coverUrl };
                this.persistBookCoverCache();
              } else {
                this.bookCoverMisses = { ...this.bookCoverMisses, [key]: true };
              }
            } catch { /* cover lookup is optional */ }
            finally {
              const next = { ...this.bookCoverPending };
              delete next[key];
              this.bookCoverPending = next;
            }
          }
        };
        await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()));
      };
      if ('requestIdleCallback' in window) requestIdleCallback(run, { timeout: 2000 });
      else setTimeout(run, 80);
    },

    pickBook(item) {
      if (!item) return;
      this.selectedBook = item;
    },

    pickLibraryItem(item, openMobile = false) {
      if (!item) return;
      if (item._kind === 'audiobook') {
        this.audioSelected = item;
      }
      this.selectedBook = item;
      if (openMobile && this.isBookMobileLayout()) this.setBookMobilePane('library', 'selected');
    },

    bookLibraryItemKey(item = {}) {
      const identity = item.rel || item.path || item.id || this.bookCoverKey(item);
      return `${item._kind || 'book'}:${identity || this.bookTitle(item)}`;
    },

    bookTitlesLikelyMatch(a = {}, b = {}) {
      const normalise = value => String(value || '')
        .toLowerCase()
        .replace(/\.(?:epub|pdf|mobi|azw3?|cbz|cbr)$/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      const left = normalise(this.bookTitle(a));
      const right = normalise(this.bookTitle(b));
      return !!left && !!right && (left === right || left.includes(right) || right.includes(left));
    },

    isBookLibraryItemSelected(item = {}) {
      return !!this.selectedBook && this.bookLibraryItemKey(this.selectedBook) === this.bookLibraryItemKey(item);
    },

	    combinedLibraryItems() {
      const rows = (this.recentlyAdded || []).map(item => ({ ...item, _kind: 'book' }));
      const seen = new Set();
      const ready = rows.filter(item => {
        const key = `${item._kind}:${item.rel || item.path || item.id || this.bookCoverKey(item)}`;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
	      });
	      const offlineOnly = (this.offlineBooks || []).filter(item => {
        const rel = item.rel || item.path || '';
        const key = this.bookOfflineKey(item);
        return !ready.some(row => (rel && (row.rel === rel || row.path === rel)) || (key && this.bookOfflineKey(row) === key));
      }).map(item => ({ ...item, _kind: 'book', _offlineOnly: true }));
      const pending = this.bookPendingLibraryItems().filter(item => !ready.some(row => this.bookTitlesLikelyMatch(row, item)));
      return [...pending, ...ready, ...offlineOnly];
	    },

    bookPendingLibraryItems() {
      const queueRows = this.bookDiscoverDownloadItems()
        .filter(item => !this.bookDownloadIsComplete(item) && !this.bookDownloadCanRetry(item))
        .map(item => ({
          ...item,
          id: `pending:${item.id || item.info_hash || item.title}`,
          _kind: 'book',
          _pending: true,
          _pendingProgress: Math.max(0, Math.min(99, Number(item.progress || 0))),
          title: item.title || item.display_title || 'Book download',
        }));
      const transient = this.bookPendingAcquisition && !queueRows.some(row => this.bookTitlesLikelyMatch(row, this.bookPendingAcquisition))
        ? [{ ...this.bookPendingAcquisition, _kind: 'book', _pending: true }]
        : [];
      return [...transient, ...queueRows];
    },

    librarySelectedItem() {
      const items = this.combinedLibraryItems();
      if (!items.length) return null;
      const selectedKey = this.selectedBook ? this.bookLibraryItemKey(this.selectedBook) : '';
      return items.find(item => this.bookLibraryItemKey(item) === selectedKey) || items[0];
    },

    ensureLibrarySelection() {
      const item = this.librarySelectedItem();
      if (item && !this.isBookLibraryItemSelected(item)) this.pickLibraryItem(item);
      return item;
    },

    filteredLibraryItems() {
      const query = this.libraryQuery.trim().toLowerCase();
      const rows = this.combinedLibraryItems().filter(item => {
        if (query && ![this.bookTitle(item), this.bookAuthor(item), item.series, item.parent, this.bookFormat(item)]
          .filter(Boolean).join(' ').toLowerCase().includes(query)) return false;
        if (this.libraryFilter === 'ebooks' && item._kind === 'audiobook') return false;
        if (this.libraryFilter === 'audiobooks' && item._kind !== 'audiobook') return false;
        if (this.libraryFilter === 'offline' && !this.isBookOffline(item)) return false;
        return true;
      });
      const title = item => this.bookTitle(item).toLocaleLowerCase();
      const author = item => this.bookAuthor(item).toLocaleLowerCase();
      if (this.librarySort === 'title') rows.sort((a, b) => title(a).localeCompare(title(b)));
      else if (this.librarySort === 'author') rows.sort((a, b) => author(a).localeCompare(author(b)) || title(a).localeCompare(title(b)));
      else if (this.librarySort === 'size') rows.sort((a, b) => Number(b.size || b.size_bytes || 0) - Number(a.size || a.size_bytes || 0));
      else rows.sort((a, b) => Number(b.mtime || b.added_at || 0) - Number(a.mtime || a.added_at || 0));
      return rows;
    },

    syncLibrarySelectionToFilter() {
      const rows = this.filteredLibraryItems();
      if (!rows.length) return;
      const selectedKey = this.selectedBook ? this.bookLibraryItemKey(this.selectedBook) : '';
      if (!rows.some(item => this.bookLibraryItemKey(item) === selectedKey)) this.pickLibraryItem(rows[0]);
    },

    bookLibraryState(item = {}) {
      item = item || {};
      if (item._pending) return { label: item._pendingProgress ? `Downloading ${Math.round(item._pendingProgress)}%` : 'Preparing download', tone: 'blue' };
      if (item._kind === 'audiobook') return { label: 'Audiobook', tone: 'blue' };
      if (this.isBookOffline(item)) return { label: 'On device', tone: 'green' };
      return { label: 'In library', tone: '' };
    },

    bookActivity(item = {}) {
      return item?.book_activity || {
        tracked: false, initial_download: null, device_users: [], kindle_users: [], kobo_users: [], events: [],
      };
    },

    bookActivityUser(user = {}) {
      return user.display_name || user.username || 'Unknown user';
    },

    bookActivityInitial(item = {}) {
      const initial = this.bookActivity(item).initial_download;
      return initial ? this.bookActivityUser(initial) : 'Not recorded';
    },

    bookActivityGroups(item = {}) {
      const activity = this.bookActivity(item);
      return [
        { id: 'device', label: 'Downloaded locally', users: activity.device_users || [], tone: 'green' },
        { id: 'kindle', label: 'Sent to Kindle', users: activity.kindle_users || [], tone: 'orange' },
        { id: 'kobo', label: 'Sent to Kobo', users: activity.kobo_users || [], tone: 'blue' },
      ];
    },

    bookActivityActionLabel(event = {}) {
      return {
        library_download: 'Added to the PiMedia library',
        device_download: 'Downloaded to a local device',
        kindle: 'Sent to Kindle',
        kobo: 'Sent to Kobo',
      }[event.action] || 'Book activity';
    },

    libraryTargetCount() {
      return this.kindleAccounts().length + this.koboDevices().length;
    },

    async refreshBookLibrary() {
      if (this.libraryRefreshing) return;
      this.libraryRefreshing = true;
      try {
        await Promise.allSettled([
          this._loadRecentlyAdded(),
          this._loadAudioRecentlyAdded(),
          this._loadOfflineBooks(),
          this._loadLists(),
          this.refreshEReaderStatus(),
        ]);
        this.ensureLibrarySelection();
        Alpine.store('app').toast('Books library refreshed', 'ok');
      } finally {
        this.libraryRefreshing = false;
      }
    },

	    bookCarouselUpdate(selector) {
	      const el = document.querySelector(selector);
	      if (!el) return;
	      const max = Math.max(0, el.scrollWidth - el.clientWidth);
	      this.bookCarouselEdges = {
	        ...this.bookCarouselEdges,
	        [selector]: {
	          prev: el.scrollLeft > 6,
	          next: el.scrollLeft < max - 6,
	        },
	      };
	    },

	    bookCarouselCanScroll(selector, direction = 1) {
	      const edge = this.bookCarouselEdges?.[selector];
	      if (!edge) {
	        window.setTimeout(() => this.bookCarouselUpdate(selector), 0);
	        return false;
	      }
	      return Number(direction || 1) < 0 ? !!edge.prev : !!edge.next;
	    },

	    bookCarouselScroll(selector, direction = 1) {
	      const el = document.querySelector(selector);
	      if (!el) return;
	      const max = Math.max(0, el.scrollWidth - el.clientWidth);
	      const delta = Math.max(260, Math.floor(el.clientWidth * 0.72));
	      const target = Math.max(0, Math.min(max, el.scrollLeft + Number(direction || 1) * delta));
	      el.scrollTo({ left: target, behavior: 'smooth' });
	      window.setTimeout(() => this.bookCarouselUpdate(selector), 280);
	    },

	    bookCarouselPointerDown(event, selector) {
	      const el = document.querySelector(selector);
	      if (!el || event.button > 0 || this._bookCarouselDrag) return;
	      this._bookCarouselRemoveWindowDrag?.();
	      const isMouse = String(event.type || '').startsWith('mouse');
	      this._bookCarouselDrag = {
	        selector,
	        el,
	        pointerId: isMouse ? null : event.pointerId,
	        moveEvent: isMouse ? 'mousemove' : 'pointermove',
	        upEvent: isMouse ? 'mouseup' : 'pointerup',
	        cancelEvent: isMouse ? 'mouseleave' : 'pointercancel',
	        x: event.clientX,
	        y: event.clientY,
	        scrollLeft: el.scrollLeft,
	        moved: false,
	        active: false,
	        captured: false,
	      };
	      const move = e => this.bookCarouselPointerMove(e, selector);
	      const up = e => this.bookCarouselPointerUp(e, selector);
	      const moveEvent = this._bookCarouselDrag.moveEvent;
	      const upEvent = this._bookCarouselDrag.upEvent;
	      const cancelEvent = this._bookCarouselDrag.cancelEvent;
	      window.addEventListener(moveEvent, move, { passive: false });
	      window.addEventListener(upEvent, up);
	      window.addEventListener(cancelEvent, up);
	      this._bookCarouselRemoveWindowDrag = () => {
	        window.removeEventListener(moveEvent, move);
	        window.removeEventListener(upEvent, up);
	        window.removeEventListener(cancelEvent, up);
	        this._bookCarouselRemoveWindowDrag = null;
	      };
	    },

	    bookCarouselPointerMove(event, selector) {
	      const drag = this._bookCarouselDrag;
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
	      this.bookCarouselUpdate(selector);
	      event.preventDefault();
	    },

	    bookCarouselPointerUp(event, selector) {
	      const drag = this._bookCarouselDrag;
	      if (!drag || drag.selector !== selector) return;
	      if (drag.moved) this._bookCarouselSuppressUntil = Date.now() + (drag.vertical ? 320 : 180);
	      if (drag.captured) {
	        try { drag.el.releasePointerCapture?.(drag.pointerId); } catch {}
	      }
	      drag.el.classList.remove('is-dragging');
	      this._bookCarouselDrag = null;
	      this._bookCarouselRemoveWindowDrag?.();
	      this.bookCarouselUpdate(selector);
	    },

	    bookCarouselCardClick(event, item) {
	      if (Date.now() < (this._bookCarouselSuppressUntil || 0)) {
	        event.preventDefault();
	        event.stopPropagation();
	        return;
	      }
	      this.pickLibraryItem(item);
	      this.setSection('library');
	    },

	    bookCarouselRecommendationClick(event, item) {
	      if (Date.now() < (this._bookCarouselSuppressUntil || 0)) {
	        event.preventDefault();
	        event.stopPropagation();
	        return;
	      }
	      if (this.isBookMobileLayout()) {
	        this.source = 'oceanofpdf';
	        this.query = item.searchQuery || [item.title, item.author].filter(Boolean).join(' ');
	        this.selectDiscoverBook(item, { resolve: true });
	        return;
	      }
	      this.searchRecommendation(item);
	    },

    mergeBookDetail(seed, result) {
      const torrentResult = String(result?._src || result?.source || '').toLowerCase().includes('pirate');
      return {
        ...(seed || {}),
        ...(result || {}),
        title: torrentResult ? (seed?.title || seed?.name || result?.title) : (result?.title || seed?.title || seed?.name),
        torrentTitle: torrentResult ? (result?.torrentTitle || result?.title || '') : (result?.torrentTitle || seed?.torrentTitle || ''),
        author: result?.author || seed?.author || seed?.artist || '',
        year: result?.year || seed?.year || null,
        description: result?.description || result?.overview || seed?.description || seed?.overview || seed?.subtitle || seed?.reason || '',
        overview: result?.overview || result?.description || seed?.overview || seed?.description || seed?.subtitle || seed?.reason || '',
        coverUrl: result?.coverUrl || result?.posterUrl || seed?.coverUrl || seed?.posterUrl || '',
        posterUrl: result?.posterUrl || result?.coverUrl || seed?.posterUrl || seed?.coverUrl || '',
      };
    },

    bookEditionIdentity(seed, result) {
      const words = value => String(value || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(word => word && !['the','a','an','and','of','by'].includes(word));
      const seedTitle = words(this.bookTitle(seed));
      const resultTitle = words(this.bookTitle(result));
      if (!seedTitle.length || !resultTitle.length) return { score: 0, titleCoverage: 0, resultCoverage: 0, authorCoverage: 0, authorComparable: false, exact: false, shortTitle: false };
      const seedSet = new Set(seedTitle);
      const resultSet = new Set(resultTitle);
      const seedCoverage = seedTitle.filter(word => resultSet.has(word)).length / seedTitle.length;
      const resultCoverage = resultTitle.filter(word => seedSet.has(word)).length / resultTitle.length;
      const exact = seedTitle.join(' ') === resultTitle.join(' ');
      const seedAuthor = words(this.bookAuthor(seed));
      const resultAuthorWords = words(this.bookAuthor(result));
      const resultAuthor = new Set(resultAuthorWords);
      const authorCoverage = seedAuthor.length && resultAuthorWords.length ? seedAuthor.filter(word => resultAuthor.has(word)).length / seedAuthor.length : 0;
      return {
        score: (exact ? 4 : 0) + seedCoverage * 3 + resultCoverage * 2 + authorCoverage,
        titleCoverage: seedCoverage,
        resultCoverage,
        authorCoverage,
        authorComparable: !!(seedAuthor.length && resultAuthorWords.length),
        exact,
        shortTitle: seedTitle.length <= 2,
      };
    },

    bookEditionIdentityScore(seed, result) {
      return this.bookEditionIdentity(seed, result).score;
    },

    bookEditionIsEnglish(item = {}) {
      const language = String(item.language || item.lang || '').trim().toLowerCase();
      if (!language) return true;
      return /(^|\b)(english|eng|en)(\b|$)/.test(language);
    },

    matchingBookEditions(seed, rows = []) {
      return (rows || []).map(row => ({ row, identity: this.bookEditionIdentity(seed, row) }))
        .filter(match => match.identity.score >= 3.0)
        .filter(match => match.identity.titleCoverage >= (match.identity.shortTitle ? 1 : .75))
        .filter(match => !match.identity.authorComparable || match.identity.authorCoverage >= .5)
        .sort((a, b) => {
          const readerReady = Number(this.bookReaderCanOpen(b.row)) - Number(this.bookReaderCanOpen(a.row));
          if (readerReady) return readerReady;
          const language = Number(this.bookEditionIsEnglish(b.row)) - Number(this.bookEditionIsEnglish(a.row));
          if (language) return language;
          const score = b.identity.score - a.identity.score;
          if (score) return score;
          const priority = row => String(row?._src || row?.source || '').toLowerCase() === 'oceanofpdf' ? 2 : (row?.direct_download ? 1 : 0);
          return priority(b.row) - priority(a.row);
        })
        .map(match => match.row);
    },

    async resolveBookDetailEdition(seed = this.selectedBookOrFallback(), opts = {}) {
      if (!seed || this.bookIsDirectDownload(seed) || this.bookDetailResolving) return seed;
      const q = this.bookSearchQuery(seed);
      if (!q) return seed;
      const currentKey = this.bookRecommendationKey(seed);
      this.bookDetailResolving = true;
      this.bookDetailStatus = 'Finding a downloadable edition...';
      try {
        const direct = await this.searchOceanEditions(q).catch(() => ({ results: [] }));
        const directRows = this.matchingBookEditions(seed, (direct.results || []).map(row => ({ ...row, _src: row.source || 'oceanofpdf' })))
          .filter(row => this.bookEditionIsEnglish(row));
        if (directRows.length) {
          const next = this.mergeBookDetail(seed, directRows[0]);
          this.results = directRows;
          if (currentKey === this.bookRecommendationKey(this.selectedBook || seed)) this.selectedBook = next;
          this.bookDetailStatus = `Downloadable ${this.sourceLabel(next)} edition ready.`;
          return next;
        }
        const fallback = await API.torrentSearch(q, 'piratebay', 'ebooks', 1).catch(() => ({ results: [] }));
        const torrentRows = this.matchingBookEditions(seed, (fallback.results || []).map(row => ({ ...row, _src: 'piratebay' })));
        if (torrentRows.length) {
          const next = this.mergeBookDetail(seed, torrentRows[0]);
          this.results = torrentRows;
          if (currentKey === this.bookRecommendationKey(this.selectedBook || seed)) this.selectedBook = next;
          this.bookDetailStatus = 'No direct edition found. PirateBay ebook fallback is ready.';
          return next;
        }
        this.bookDetailStatus = 'No downloadable edition found yet. Try a manual search or another source.';
        return seed;
      } catch (e) {
        this.bookDetailStatus = e.message || 'Could not find a downloadable edition.';
        if (opts.toast !== false) Alpine.store('app').toast(this.bookDetailStatus, 'warn');
        return seed;
      } finally {
        this.bookDetailResolving = false;
      }
    },

    openBookDetail(item, opts = {}) {
      if (!item) return;
      if (!this.isBookMobileLayout()) {
        this.pickBook(this.mergeBookDetail(item, null));
        this.booksDesktopOpenDetail(this.selectedBook, 'book');
        if (opts.resolve || item._suggestionKind === 'recommendation') {
          this.resolveBookDetailEdition(item, { toast: false }).then(resolved => {
            if (resolved && this.booksDesktopDetailOpen) this.booksDesktopDetailItem = resolved;
          });
        }
        return;
      }
      this.pickBook(this.mergeBookDetail(item, null));
      this.bookSuggestionsOpen = false;
      this.bookDetailStatus = '';
      this.bookLibraryStatus = '';
      this.bookLibraryItem = item?.rel ? item : null;
      this.setSection('detail');
      this.hydrateBookCovers([item], 1);
      if (opts.resolve || item._suggestionKind === 'recommendation') {
        this.resolveBookDetailEdition(item, { toast: false });
      }
    },

    selectedBookOrFallback() {
      return this.selectedBook || this.results[0] || this.recentlyAdded[0] || this.offlineBooks[0] || null;
    },

    async searchDropdownOnly(owner = '') {
      if (owner) this.bookSuggestionsOwner = owner;
	      const requestOwner = this.bookSuggestionsOwner;
      const q = this.query.trim();
      if (!q) {
        this.openBookSuggestions(owner);
        return;
      }
      this.bookSuggestionsOpen = true;
      API.bookRecommendationSignal({ action: 'search', query: q }).catch(() => {});
      this.primeLocalBookSuggestions(q);
      if (this.source === 'audiobook') {
        this.searchAudioSuggestions(q);
        this.bookSuggestionsOpen = true;
        return;
      }
	      await this.searchBookSuggestions(q, requestOwner);
	      if (this.bookSuggestionsOwner !== requestOwner) return;
      if (!this.bookSuggestionItems().length) this.search({ keepOpen: true, dropdownOnly: true });
      this.bookSuggestionsOpen = true;
    },

    async openSelectedReader(item = this.selectedBookOrFallback()) {
      if (!item) {
        this.setSection('reader');
        return;
      }
      if (this.bookReaderLaunchBusy) return;
      this.bookReaderLaunchBusy = true;
      try {
        const title = this.bookTitle(item);
        const author = this.bookAuthor(item);
        let local = await this.findLibraryBook(item);
        if (!local?.rel && item?.rel) local = item;
        if (local?.rel && !this.bookReaderCanOpen(local)) {
          this.bookLibraryStatus = `Finding a browser-readable EPUB or PDF instead of ${this.bookFormat(local)}…`;
          local = await this.findReadableBookEdition(item);
          if (!local?.rel) {
            this.bookReaderStatus = 'The available file cannot be opened in the built-in reader and no matching EPUB or PDF was found.';
            Alpine.store('app').toast(this.bookReaderStatus, 'warn', 7000);
            return;
          }
        }
        if (!local?.rel) {
          this.pendingBookReader = { title, author, requestedAt: Date.now() };
          try { localStorage.setItem('hl_pending_book_reader', JSON.stringify(this.pendingBookReader)); } catch {}
          const acquisition = await this.downloadSelectedBook(item);
          local = this.bookLibraryItem?.rel ? this.bookLibraryItem : await this.findLibraryBook(item);
          if (local?.rel) {
            // Downloading a book no longer opens the reader by itself; the
            // person opens it when they want to read.
            this.pendingBookReader = null;
            try { localStorage.removeItem('hl_pending_book_reader'); } catch {}
            this.bookLibraryStatus = `${this.bookTitle(local)} is in your library. Choose Open reader when you want to read it.`;
            Alpine.store('app').toast(`Downloaded: ${this.bookTitle(local)}. Open it from your library when you're ready.`, 'ok', 6000);
            return;
          }
          if (!local?.rel) {
            if (acquisition?.status === 'queued') {
              Alpine.store('app').toast('Download queued. It will appear in your library when it is ready.', 'info', 7000);
            } else {
              this.pendingBookReader = null;
              try { localStorage.removeItem('hl_pending_book_reader'); } catch {}
              this.bookLibraryStatus = acquisition?.message || 'No downloadable edition is available. Choose Find another source to try a different release.';
              this.bookAcquisitionState = 'needs-source';
              Alpine.store('app').toast(this.bookLibraryStatus, 'warn', 7000);
            }
            return;
          }
        }
        if (!this.bookReaderCanOpen(local)) {
          const readable = await this.findReadableBookEdition(item);
          if (!readable?.rel) {
            this.bookReaderStatus = 'PiMedia downloaded an e-reader-only format. Choose another EPUB or PDF source for the built-in reader.';
            Alpine.store('app').toast(this.bookReaderStatus, 'warn', 7000);
            return;
          }
          local = readable;
        }
        const offline = this.offlineBooks.find(book => book.id === local.id || book.rel === local.rel || book.path === local.rel || this.bookTitle(book) === this.bookTitle(local));
        this.pendingBookReader = null;
        try { localStorage.removeItem('hl_pending_book_reader'); } catch {}
        API.bookRecommendationSignal({ action: 'read', title: this.bookTitle(local), author: this.bookAuthor(local) }).catch(() => {});
        // A copy saved on this device opens from there. Otherwise the book is
        // streamed from the server into memory: reading no longer forces a
        // "save offline" first (that stays a separate, optional action).
        if (offline) {
          await this.openOfflineBook(offline);
          return;
        }
        try {
          await this.openStreamedBook(local);
        } catch (e) {
          if (Alpine.store('app')?.offlineMode) throw e;
          Alpine.store('app').toast(e.message || 'Could not open this book', 'bad', 7000);
        }
      } finally {
        this.bookReaderLaunchBusy = false;
      }
    },

    async resumePendingBookReader() {
      if (this.bookReaderLaunchBusy || Alpine.store('app')?.offlineMode) return;
      if (!this.pendingBookReader) {
        try { this.pendingBookReader = JSON.parse(localStorage.getItem('hl_pending_book_reader') || 'null'); } catch {}
      }
      const pending = this.pendingBookReader;
      if (!pending?.title || Date.now() - Number(pending.requestedAt || 0) > 7 * 24 * 60 * 60 * 1000) return;
      // Stop waiting when the download for this book has failed: before, a
      // dead torrent left the page polling library-match forever with no
      // explanation.
      const failed = this.bookDownloadItems().find(row =>
        ['failed', 'error'].includes(String(row?.status || '').toLowerCase())
        && Number(row?.created_at || row?.updated_at || 0) * 1000 >= Number(pending.requestedAt || 0) - 60000
        && this.bookTitlesLikelyMatch({ title: row.media_title || row.title || row.transmission_name || '' }, pending));
      if (failed) {
        this.pendingBookReader = null;
        try { localStorage.removeItem('hl_pending_book_reader'); } catch {}
        this.bookAcquisitionState = 'needs-source';
        const reason = String(failed.error || failed.status_message || 'the source stopped responding').trim().replace(/[.\s]+$/, '');
        this.bookLibraryStatus = `${pending.title} could not be downloaded: ${reason}. Choose Find another source to pick a different release.`;
        Alpine.store('app').toast(this.bookLibraryStatus, 'warn', 9000);
        return;
      }
      const local = await this.findLibraryBook(pending);
      if (local?.rel) {
        // Say it is ready instead of opening the reader unasked.
        this.pendingBookReader = null;
        try { localStorage.removeItem('hl_pending_book_reader'); } catch {}
        this.bookLibraryItem = local;
        Alpine.store('app').toast(`${this.bookTitle(local)} finished downloading and is in your library.`, 'ok', 7000);
      }
    },

    async saveSelectedOffline(item = this.selectedBookOrFallback()) {
      if (!item?.rel) {
        Alpine.store('app').toast('Download this book to the Books library before saving offline.', 'info', 6000);
        return;
      }
      await this.saveBookOffline(item);
    },

    bookDetailLocalItem(item = this.selectedBookOrFallback()) {
      if (item?._libraryRel && !item.rel) item.rel = item._libraryRel;
      const title = this.bookComparableTitle(item);
      if (this.bookLibraryItem?.rel && this.bookComparableTitle(this.bookLibraryItem) === title) return this.bookLibraryItem;
      if (item?.rel) return item;
      return (this.recentlyAdded || []).find(row => this.bookComparableTitle(row) === title) || null;
    },

    async findLibraryBook(item = this.selectedBookOrFallback()) {
      const local = this.bookDetailLocalItem(item);
      if (local?.rel) return local;
      const title = this.bookTitle(item);
      if (!title || title === 'Untitled book') return null;
      try {
        const data = await API.booksLibraryMatch(title, this.bookAuthor(item));
        if (!data?.found || !data.item?.rel) return null;
        const matched = { ...data.item, _kind: 'book' };
        this.recentlyAdded = [matched, ...(this.recentlyAdded || []).filter(row => row.rel !== matched.rel)].slice(0, 24);
        return matched;
      } catch {
        return null;
      }
    },

    bookDeviceStatus(item = this.selectedBookOrFallback()) {
      const local = this.bookDetailLocalItem(item);
      if (!local) return 'Download to the PiMedia library first';
      if (this.isBookOffline(local)) return 'Saved on this device and ready to read offline';
      if (this.offlineProgress[local.rel]) return this.offlineProgress[local.rel];
      return 'Library copy ready. Save it on this device for offline reading.';
    },

    async saveBookDetailOffline(item = this.selectedBookOrFallback()) {
      const local = this.bookDetailLocalItem(item);
      if (!local?.rel) {
        Alpine.store('app').toast('Finish Download to library first, then save the local copy on this device.', 'info', 6000);
        return;
      }
      await this.saveBookOffline(local);
    },

    goBackSection() {
      if (this.audioPageItem && this.section === 'audio') {
        this.closeAudiobookPage();
        return true;
      }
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

    async _loadRecommendations(refresh = false) {
      this.bookRecommendationsLoading = true;
      this.bookRecommendationsStatus = refresh ? 'Refreshing recommendations…' : 'Loading recommendations…';
      try {
        const data = await API.bookRecommendations('books', refresh);
        this.bookRecommendations = (data.sections || []).filter(s => (s.items || []).length);
        const err = (data.errors || [])[0]?.message || '';
        this.bookRecommendationsStatus = this.bookRecommendations.length
          ? ''
          : (err || 'No book recommendations yet.');
      } catch (e) {
        this.bookRecommendations = [];
        this.bookRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.bookRecommendationsLoading = false;
        Alpine.nextTick(() => this.bookCarouselUpdate('#booksRecommendedRail'));
      }
    },

    async searchBookSeeds() {
      const q = this.bookSeedQuery.trim();
      clearTimeout(this._bookSeedTimer);
      if (!q || q.length < 2) {
        this.bookSeedResults = [];
        this.bookSeedOpen = false;
        this.bookSeedStatus = '';
        return;
      }
      this.bookSeedLoading = true;
      this.bookSeedStatus = 'Searching…';
      try {
        const data = await API.bookRecommendationSeeds('books', q, 8);
        this.bookSeedResults = data.items || [];
        this.bookSeedOpen = this.bookSeedResults.length > 0;
        this.bookSeedStatus = this.bookSeedResults.length ? `${this.bookSeedResults.length} found` : 'No matches found';
      } catch (e) {
        this.bookSeedResults = [];
        this.bookSeedOpen = false;
        this.bookSeedStatus = e.message || 'Search unavailable';
      } finally {
        this.bookSeedLoading = false;
      }
    },

    scheduleBookSeedSearch() {
      this.bookSeedSelected = null;
      clearTimeout(this._bookSeedTimer);
      this._bookSeedTimer = setTimeout(() => this.searchBookSeeds(), 220);
    },

    selectBookSeed(seed) {
      this.bookSeedSelected = seed;
      this.bookSeedQuery = seed.label || seed.title || '';
      this.bookSeedOpen = false;
      this.loadSeedRecommendations(seed);
    },

    async loadSeedRecommendations(seed = this.bookSeedSelected) {
      if (!seed) return;
      this.bookRecommendationsLoading = true;
      this.bookRecommendationsStatus = `Finding books like ${seed.title || 'that'}…`;
      try {
        const data = await API.bookRecommendationsFromSeed('books', seed);
        this.bookRecommendations = (data.sections || []).filter(s => (s.items || []).length);
        const err = (data.errors || [])[0]?.message || '';
        this.bookRecommendationsStatus = this.bookRecommendations.length
          ? ''
          : (err || 'No similar books found.');
      } catch (e) {
        this.bookRecommendations = [];
        this.bookRecommendationsStatus = e.message || 'Recommendations unavailable';
      } finally {
        this.bookRecommendationsLoading = false;
      }
    },

    async findSimilarFromSeedInput() {
      if (this.bookSeedSelected) {
        await this.loadSeedRecommendations(this.bookSeedSelected);
        return;
      }
      if (this.bookSeedResults.length) {
        this.selectBookSeed(this.bookSeedResults[0]);
        return;
      }
      await this.searchBookSeeds();
      if (this.bookSeedResults.length) this.selectBookSeed(this.bookSeedResults[0]);
    },

    audiobookTracks(item = {}) {
      const tracks = Array.isArray(item?.tracks) && item.tracks.length
        ? item.tracks
        : ((item?.rel || item?.path) ? [{
          id: item.rel || item.path,
          rel: item.rel || item.path,
          title: item.filename ? String(item.filename).replace(/\.[^.]+$/, '') : this.audioDisplayTitle(item),
          filename: item.filename || '',
          index: 0,
        }] : []);
      return tracks.filter(track => track?.rel || track?.path);
    },

    audiobookPreviewQueue(item = {}) {
      const tracks = this.audiobookTracks(item);
      const bookTitle = this.audioDisplayTitle(item);
      const author = this.audioDisplayAuthor(item);
      const artworkUrl = this.bookCoverUrl(item);
      return tracks.map((track, index) => {
        const rel = track.rel || track.path;
        const streamUrl = API.audiobookStreamUrl(rel);
        return {
          key: `audiobook:${rel}`,
          id: `audiobook:${rel}`,
          url: streamUrl,
          streamUrl,
          mediaKind: 'audiobook',
          sourceLabel: 'Audiobook',
          provider: 'PiMedia audiobook library',
          title: tracks.length === 1 ? bookTitle : (track.title || track.filename || `Part ${index + 1}`),
          sub: [bookTitle, tracks.length > 1 ? `Part ${index + 1} of ${tracks.length}` : author].filter(Boolean).join(' · '),
          artist: author,
          album: bookTitle,
          bookTitle,
          artworkUrl,
          bookItem: { ...item, _kind: 'audiobook' },
          trackIndex: index,
          chapterLabel: `Chapter ${index + 1}`,
          openInApp: () => {
            Alpine.store('app')?.showTab('books');
            window.setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:books-audiobook-open', { detail: { item: { ...item, _kind: 'audiobook' } } })), 60);
          },
        };
      });
    },

    async enrichAudiobookMetadata(item = {}) {
      if (!item || item._metadataResolved) return item;
      const title = this.audioDisplayTitle(item);
      const author = this.audioDisplayAuthor(item);
      try {
        const metadata = await API.bookMetadata(title, author, item.isbn || '');
        const enriched = {
          ...item,
          title: metadata.title || item.title,
          author: metadata.author || item.author,
          description: metadata.description || item.description || item.overview || '',
          overview: metadata.description || item.overview || item.description || '',
          coverUrl: metadata.coverUrl || item.coverUrl || item.cover_url || '',
          posterUrl: metadata.posterUrl || metadata.coverUrl || item.posterUrl || item.poster_url || '',
          _metadataResolved: true,
        };
        const key = this.bookLibraryItemKey({ ...item, _kind: 'audiobook' });
        this.audioLibraryItems = this.audioLibraryItems.map(row => this.bookLibraryItemKey({ ...row, _kind: 'audiobook' }) === key ? enriched : row);
        this.audioRecentlyAdded = this.audioRecentlyAdded.map(row => this.bookLibraryItemKey({ ...row, _kind: 'audiobook' }) === key ? enriched : row);
        if (this.audioSelected && this.bookLibraryItemKey({ ...this.audioSelected, _kind: 'audiobook' }) === key) this.audioSelected = enriched;
        if (this.booksDesktopDetailKind === 'audiobook' && this.booksDesktopDetailItem && this.bookLibraryItemKey({ ...this.booksDesktopDetailItem, _kind: 'audiobook' }) === key) this.booksDesktopDetailItem = enriched;
        const player = Alpine.store('previewPlayer');
        if (player?.item?.mediaKind === 'audiobook' && player.item.bookItem && this.bookLibraryItemKey(player.item.bookItem) === key) {
          player.item = { ...player.item, artworkUrl: this.bookCoverUrl(enriched), bookItem: enriched };
          player.queue = player.queue.map(track => ({ ...track, artworkUrl: this.bookCoverUrl(enriched), bookItem: enriched }));
        }
        return enriched;
      } catch {
        item._metadataResolved = true;
        return item;
      }
    },

    hydrateAudiobookMetadata(items = []) {
      for (const item of items.slice(0, 24)) {
        const key = this.bookLibraryItemKey({ ...item, _kind: 'audiobook' });
        if (!key || item?._metadataResolved || this._audioMetadataKeys[key]) continue;
        this._audioMetadataKeys = { ...this._audioMetadataKeys, [key]: true };
        this._audioMetadataQueue.push(item);
      }
      this.drainAudiobookMetadataQueue();
    },

    drainAudiobookMetadataQueue() {
      while (this._audioMetadataActive < 3 && this._audioMetadataQueue.length) {
        const item = this._audioMetadataQueue.shift();
        const key = this.bookLibraryItemKey({ ...item, _kind: 'audiobook' });
        this._audioMetadataActive += 1;
        this.enrichAudiobookMetadata(item).finally(() => {
          this._audioMetadataActive = Math.max(0, this._audioMetadataActive - 1);
          const nextKeys = { ...this._audioMetadataKeys };
          delete nextKeys[key];
          this._audioMetadataKeys = nextKeys;
          this.drainAudiobookMetadataQueue();
        });
      }
    },

    audiobookResumeTrackIndex(item = {}) {
      const queue = this.audiobookPreviewQueue(item);
      try {
        const rows = JSON.parse(localStorage.getItem('hl_audiobook_progress_v1') || '{}');
        const candidates = queue.map((track, index) => ({ index, row: rows?.[track.key] }))
          .filter(candidate => Number(candidate.row?.time || 0) > 0)
          .sort((a, b) => Number(b.row.updatedAt || 0) - Number(a.row.updatedAt || 0));
        return candidates[0]?.index || 0;
      } catch {
        return 0;
      }
    },

    audiobookResumePercent(item = {}) {
      try {
        const rows = JSON.parse(localStorage.getItem('hl_audiobook_progress_v1') || '{}');
        const progress = this.audiobookTracks(item).map(track => rows?.[`audiobook:${track.rel || track.path}`])
          .filter(row => Number(row?.time || 0) > 0 && Number(row?.duration || 0) > 0)
          .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))[0];
        return progress ? Math.max(0, Math.min(100, Math.round(Number(progress.time) / Number(progress.duration) * 100))) : 0;
      } catch {
        return 0;
      }
    },

    async playAudiobook(item = this.audioSelected, trackIndex = null) {
      if (!item) return false;
      let queue = this.audiobookPreviewQueue(item);
      if (!queue.length) {
        Alpine.store('app').toast('This audiobook has no playable local tracks yet', 'warn');
        return false;
      }
      // A downloaded copy plays from this device, so it keeps working offline.
      const saved = this.offlineAudiobookRecord(item);
      if (saved && window.PiMediaOffline?.audiobookTrackUrls) {
        try {
          const result = await window.PiMediaOffline.audiobookTrackUrls(saved);
          for (const url of this._audiobookObjectUrls) { try { URL.revokeObjectURL(url); } catch {} }
          this._audiobookObjectUrls = [...result.urls, result.coverObjectUrl].filter(Boolean);
          const byRel = new Map(saved.tracks.map((track, index) => [track.rel, result.urls[index]]));
          queue = queue.map(entry => {
            const url = byRel.get(entry.key.slice('audiobook:'.length));
            return url ? { ...entry, url, streamUrl: url, provider: 'offline', artworkUrl: result.coverObjectUrl || entry.artworkUrl } : entry;
          });
        } catch (e) {
          if (Alpine.store('app')?.offlineMode || navigator.onLine === false) {
            Alpine.store('app').toast(e.message || 'The offline copy could not be opened', 'bad', 7000);
            return false;
          }
        }
      }
      const index = trackIndex == null ? this.audiobookResumeTrackIndex(item) : Math.max(0, Math.min(queue.length - 1, Number(trackIndex) || 0));
      this.audioSelected = { ...item, _kind: 'audiobook' };
      Alpine.store('previewPlayer')?.play(queue[index], queue);
      return true;
    },

    async _loadOfflineAudiobooks() {
      try {
        this.offlineAudiobooks = await window.PiMediaOffline?.listAudiobooks?.() || [];
      } catch {
        this.offlineAudiobooks = [];
      }
      // With no connection the server library can't load, so list what this
      // device has instead.
      if (Alpine.store('app')?.offlineMode && !this.audioLibraryItems.length) {
        this.audioLibraryItems = this.offlineAudiobooks.map(record => ({
          id: record.book_id,
          title: record.title,
          author: record.author,
          tracks: (record.tracks || []).map((track, index) => ({ id: track.rel, rel: track.rel, title: track.title, filename: track.filename, index })),
          track_count: (record.tracks || []).length,
          size: record.size,
          _offline: true,
        }));
      }
    },

    offlineAudiobookRecord(item = {}) {
      const key = window.PiMediaOffline?.audiobookKey?.(item?.id || item?.rel || '') || '';
      return (this.offlineAudiobooks || []).find(record => record.id === key) || null;
    },

    isAudiobookOffline(item = {}) {
      return !!this.offlineAudiobookRecord(item);
    },

    audiobookOfflineLabel(item = {}) {
      const key = item?.id || item?.rel || '';
      return this.audiobookOfflineBusy[key] || (this.isAudiobookOffline(item) ? 'Remove download' : 'Download');
    },

    async toggleAudiobookOffline(item = this.audioSelected) {
      const key = item?.id || item?.rel || '';
      if (!key || this.audiobookOfflineBusy[key] || !window.PiMediaOffline?.saveAudiobook) return;
      const title = this.audioDisplayTitle(item);
      if (this.isAudiobookOffline(item)) {
        await window.PiMediaOffline.removeAudiobook(key);
        await this._loadOfflineAudiobooks();
        Alpine.store('app').toast(`Removed ${title} from this device`, 'ok');
        return;
      }
      const tracks = this.audiobookTracks(item).map(track => ({
        ...track,
        rel: track.rel || track.path,
        url: API.audiobookStreamUrl(track.rel || track.path),
      }));
      const jobId = `audiobook-offline:${key}`;
      const downloads = Alpine.store('offlineDownloads');
      const setBusy = text => { this.audiobookOfflineBusy = { ...this.audiobookOfflineBusy, [key]: text }; };
      setBusy('Downloading…');
      downloads?.upsert({ id: jobId, kind: 'audiobook', title, subtitle: 'Saving to this device', status: 'active', done: 0, total: 100, progress: 0 });
      try {
        await window.PiMediaOffline.saveAudiobook({
          id: key,
          title,
          author: this.audioDisplayAuthor(item),
          coverUrl: this.bookRealCoverUrl?.(item) || '',
        }, tracks, progress => {
          setBusy(`Downloading ${progress.progress}%`);
          downloads?.upsert({
            id: jobId, kind: 'audiobook', title, status: 'active',
            subtitle: progress.parts > 1 ? `Part ${progress.part} of ${progress.parts}` : 'Saving to this device',
            done: progress.saved, total: progress.total, progress: progress.progress,
          });
        });
        await this._loadOfflineAudiobooks();
        downloads?.complete(jobId, { title, subtitle: 'Ready offline' });
        Alpine.store('app').toast(`${title} is ready offline`, 'ok', 6000);
      } catch (e) {
        downloads?.fail(jobId, e.message || 'Could not download this audiobook', { title });
        Alpine.store('app').toast(e.message || 'Could not download this audiobook', 'bad', 8000);
      } finally {
        const next = { ...this.audiobookOfflineBusy };
        delete next[key];
        this.audiobookOfflineBusy = next;
      }
    },

    audioPlayer() {
      return Alpine.store('previewPlayer');
    },

    audioProgress(item = {}) {
      return this.audioPlayer()?.audiobookProgress?.(item) || { started: false, finished: false, trackIndex: 0, count: 0, percent: 0, leftSeconds: 0, totalSeconds: 0 };
    },

    audioLastListened(item = {}) {
      const player = this.audioPlayer();
      void player?.progressTick;
      if (this.isAudiobookActive(item)) return Date.now();
      try {
        const rows = JSON.parse(localStorage.getItem('hl_audiobook_progress_v1') || '{}');
        return Math.max(0, ...this.audiobookTracks(item).map(track => Number(rows?.[`audiobook:${track.rel || track.path}`]?.updatedAt || 0)));
      } catch {
        return 0;
      }
    },

    audioInProgressItems() {
      return this.audioLibraryItems
        .map(item => ({ item, at: this.audioLastListened(item) }))
        .filter(row => row.at > 0 && !this.audioProgress(row.item).finished)
        .sort((a, b) => b.at - a.at)
        .map(row => row.item);
    },

    audioOtherInProgress(current = {}) {
      const key = this.bookLibraryItemKey({ ...current, _kind: 'audiobook' });
      return this.audioInProgressItems().filter(item => this.bookLibraryItemKey({ ...item, _kind: 'audiobook' }) !== key);
    },

    audioContinueItem() {
      const playing = this.audioPlayer()?.currentBook?.();
      if (playing) {
        const key = this.bookLibraryItemKey({ ...playing, _kind: 'audiobook' });
        return this.audioLibraryItems.find(item => this.bookLibraryItemKey({ ...item, _kind: 'audiobook' }) === key) || playing;
      }
      return this.audioInProgressItems()[0] || null;
    },

    audioShelfItems() {
      const q = this.audioShelfQuery.trim().toLowerCase();
      return this.audioLibraryItems.filter(item => {
        if (q && ![this.audioDisplayTitle(item), this.audioDisplayAuthor(item)].join(' ').toLowerCase().includes(q)) return false;
        const progress = this.audioProgress(item);
        switch (this.audioShelfFilter) {
          case 'progress': return progress.started && !progress.finished;
          case 'new': return !progress.started && !progress.finished;
          case 'finished': return progress.finished;
          case 'offline': return this.isAudiobookOffline(item);
          default: return true;
        }
      });
    },

    audioShelfFilters() {
      return [
        { id: 'all', label: 'All' },
        { id: 'progress', label: 'In progress' },
        { id: 'new', label: 'Not started' },
        { id: 'finished', label: 'Finished' },
        { id: 'offline', label: 'Downloaded' },
      ];
    },

    audioShelfSorted() {
      const rows = this.audioShelfItems();
      const by = this.audioShelfSort;
      if (by === 'recent') return rows;
      const text = fn => (a, b) => fn(a).localeCompare(fn(b), undefined, { sensitivity: 'base', numeric: true });
      if (by === 'title') return [...rows].sort(text(item => this.audioDisplayTitle(item) || ''));
      if (by === 'author') return [...rows].sort(text(item => this.audioDisplayAuthor(item) || '~'));
      if (by === 'played') return rows.map(item => ({ item, at: this.audioLastListened(item) })).sort((a, b) => b.at - a.at).map(row => row.item);
      return rows;
    },

    // Sliding thumb for the segmented controls on the Audiobooks pages.
    audioSegSync(el) {
      const b = el?.querySelector?.('button.on');
      if (!b || !b.offsetWidth) return;
      el.style.setProperty('--x', b.offsetLeft + 'px');
      el.style.setProperty('--w', b.offsetWidth + 'px');
      el.classList.add('ready');
    },

    audioSegWatch(el) {
      if (!el || typeof ResizeObserver !== 'function') return;
      const ro = new ResizeObserver(() => this.audioSegSync(el));
      ro.observe(el);
      el.addEventListener('click', () => requestAnimationFrame(() => this.audioSegSync(el)));
    },

    audioKey(item = {}) {
      return this.bookLibraryItemKey({ ...item, _kind: 'audiobook' });
    },

    // Library-style selection: the grid picks a book, the panel on the right acts on it.
    audioSelectedItem() {
      const rows = this.audioShelfSorted();
      return rows.find(item => this.audioKey(item) === this.audioSelectedKey)
        || (this.audioSelectedKey ? this.audioLibraryItems.find(item => this.audioKey(item) === this.audioSelectedKey) : null)
        || rows.find(item => this.audioInProgressItems().includes(item))
        || rows[0] || null;
    },

    // Desktop shows the side panel; tablets open the audiobook page on tap.
    audioWideLayout() {
      return window.innerWidth >= 1024;
    },

    audioIsSelected(item) {
      const sel = this.audioSelectedItem();
      return Boolean(sel) && this.audioKey(sel) === this.audioKey(item);
    },

    audioSelect(item) {
      if (!item) return;
      this.audioSelectedKey = this.audioKey(item);
      this.audioPageItem = null;
      this.hydrateBookCovers?.([item], 1);
    },

    audioEnsureSelection() {
      this.$nextTick?.(() => {
        const rows = this.audioShelfSorted();
        if (this.audioSelectedKey && !rows.some(item => this.audioKey(item) === this.audioSelectedKey)) this.audioSelectedKey = '';
      });
    },

    audioShelfFilterIndex() {
      return Math.max(0, this.audioShelfFilters().findIndex(f => f.id === this.audioShelfFilter));
    },

    audioShelfFilterCount(id) {
      const keep = this.audioShelfFilter;
      const q = this.audioShelfQuery;
      this.audioShelfFilter = id;
      this.audioShelfQuery = '';
      const n = this.audioShelfItems().length;
      this.audioShelfFilter = keep;
      this.audioShelfQuery = q;
      return n;
    },

    // Top-bar search while Audiobooks is open: typing filters what you already
    // own straight away; Enter (or the button) searches for new ones to download.
    audioTopTyped() {
      const q = this.audioQuery.trim();
      this.audioSearchActive = Boolean(q);
      if (!q) { this._audioSearchSeq++; this.audioLoading = false; this.audioResults = []; this.audioStatus = ''; }
    },

    audioRunTopSearch(q = this.audioQuery) {
      q = String(q || '').trim();
      if (!q) return;
      this.audioQuery = q;
      this.audioPageItem = null;
      this.audioSearchActive = true;
      this.audioFindOpen = true;
      this._audioSearchSeq++;
      this.audioLoading = false;
      this.audioResultsFor = q;
      this.searchAudio();
      window.requestAnimationFrame(() => document.querySelector('.booksDesktopV2Main, .booksDesktopV2 main')?.scrollTo?.({ top: 0, behavior: 'smooth' }));
    },

    audioClearSearch() {
      this._audioSearchSeq++;
      this.audioLoading = false;
      this.audioQuery = '';
      this.audioResults = [];
      this.audioStatus = '';
      this.audioResultsFor = '';
      this.audioSearchActive = false;
    },

    audioFindFocus() {
      const input = document.querySelector('.booksDesktopV2GlobalSearch input.pmAbTopInput');
      if (input && input.offsetParent) { input.focus(); input.select?.(); return; }
      this.openAudioFind();
    },

    audioLibraryMatches(q = this.audioQuery) {
      const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
      if (!words.length) return [];
      return this.audioLibraryItems.filter(item => {
        const hay = [this.audioDisplayTitle(item), this.audioDisplayAuthor(item), item.narrator, item.series].filter(Boolean).join(' ').toLowerCase();
        return words.every(w => hay.includes(w));
      }).slice(0, 12);
    },

    audioResultsStale() {
      return this.audioQuery.trim() && this.audioQuery.trim() !== (this.audioResultsFor || '');
    },

    audioTitleKey(text = '') {
      return String(text || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/[:\-–—].*$/, '').replace(/^(the|a|an)\s+/, '').replace(/[^a-z0-9]+/g, '');
    },

    // Books ↔ Audiobooks: find the same title in the other library.
    audioMatchingEbook(item = {}) {
      const key = this.audioTitleKey(this.audioDisplayTitle(item));
      if (!key || key.length < 3) return null;
      return (this.combinedLibraryItems?.() || []).find(book => this.audioTitleKey(this.bookTitle(book)) === key) || null;
    },

    bookMatchingAudiobook(book = {}) {
      const key = this.audioTitleKey(this.bookTitle(book));
      if (!key || key.length < 3) return null;
      return (this.audioLibraryItems || []).find(item => this.audioTitleKey(this.audioDisplayTitle(item)) === key) || null;
    },

    audioResultCover(item = {}) {
      return this.bookCoverUrl(item) || this.bookRealCoverUrl?.(this.audioSearchMetadata) || '';
    },

    audioSummaryLine() {
      const total = this.audioLibraryItems.length;
      if (!total) return 'Nothing here yet. Add one to start listening.';
      const going = this.audioInProgressItems().length;
      return [`${total} audiobook${total === 1 ? '' : 's'}`, going ? `${going} in progress` : ''].filter(Boolean).join(' · ');
    },

    audioTimeLeftLabel(item = {}) {
      const progress = this.audioProgress(item);
      if (progress.finished) return 'Finished';
      if (!progress.started) return this.audioLengthLabel(item);
      if (progress.leftSeconds) return `${this.audioPlayer().formatLong(progress.leftSeconds)} left`;
      return `${progress.percent}% listened`;
    },

    audioChapterCount(item = {}) {
      const data = this.audioPlayer()?.chapterData?.(item);
      return data?.chapters?.length || this.audiobookTracks(item).length || Number(item.track_count || 1);
    },

    audioLengthLabel(item = {}) {
      const count = this.audioChapterCount(item);
      return count > 1 ? `${count} chapters` : 'Not started';
    },

    audioChapterLine(item = {}) {
      const progress = this.audioProgress(item);
      const tracks = this.audiobookTracks(item);
      const data = this.audioPlayer()?.chapterData?.(item);
      if (data && data.chapters.length > 1) {
        if (!progress.started || !progress.chapter) return `${data.chapters.length} chapters`;
        return `Chapter ${progress.chapter.index + 1} of ${progress.chapter.count} · ${progress.chapter.title}`;
      }
      if (!progress.started) return tracks.length > 1 ? `${tracks.length} chapters` : '';
      const track = tracks[progress.trackIndex];
      const name = track ? String(track.title || track.filename || '').replace(/\.[^.]+$/, '') : '';
      return tracks.length > 1 ? `Chapter ${progress.trackIndex + 1} of ${tracks.length}${name && !/^(chapter|part|track)?\s*\d+$/i.test(name) ? ' · ' + name : ''}` : 'Whole book';
    },

    audioResumeLabel(item = {}) {
      if (this.isAudiobookActive(item)) return this.audioPlayer()?.playing ? 'Pause' : 'Resume';
      const progress = this.audioProgress(item);
      if (progress.finished) return 'Listen again';
      if (!progress.started) return 'Play';
      if (progress.chapter && progress.chapter.count > 1) return `Resume chapter ${progress.chapter.index + 1}`;
      return progress.count > 1 ? `Resume chapter ${progress.trackIndex + 1}` : 'Resume';
    },

    async audioListen(item = {}, openPlayer = true) {
      if (!item) return;
      const player = this.audioPlayer();
      if (this.isAudiobookActive(item)) {
        player.toggle();
        return;
      }
      const ok = await this.playAudiobook({ ...item, _kind: 'audiobook' });
      if (ok && openPlayer && !this.isBookMobileLayout()) player.expanded = true;
    },

    openAudiobookPage(item = {}) {
      if (!item) return;
      const key = this.bookLibraryItemKey({ ...item, _kind: 'audiobook' });
      const fresh = this.audioLibraryItems.find(row => this.bookLibraryItemKey({ ...row, _kind: 'audiobook' }) === key);
      if (this.section !== 'audio') this.setSection('audio');
      this.audioPageItem = { ...(fresh || item), _kind: 'audiobook' };
      this.audioPageTab = 'chapters';
      this.booksDesktopDetailOpen = false;
      this.audioPlayer()?.loadChapters?.(this.audioPageItem);
      this.hydrateBookCovers([this.audioPageItem], 1);
      this.enrichAudiobookMetadata(this.audioPageItem).then(enriched => {
        if (enriched && this.audioPageItem && this.bookLibraryItemKey({ ...this.audioPageItem, _kind: 'audiobook' }) === key) this.audioPageItem = { ...enriched, _kind: 'audiobook' };
      });
      window.requestAnimationFrame(() => document.querySelector('.booksDesktopV2Main, .booksDesktopV2 main')?.scrollTo?.({ top: 0 }));
    },

    closeAudiobookPage() {
      this.audioPageItem = null;
    },

    audioPageChapters(item = this.audioPageItem) {
      const player = this.audioPlayer();
      const progress = this.audioProgress(item);
      const data = player?.chapterData?.(item);
      if (data) {
        const active = this.isAudiobookActive(item);
        const info = active ? player.chapterInfo() : null;
        const at = info ? info.index : (progress.started && progress.chapter ? progress.chapter.index : -1);
        return data.chapters.map((row, index) => {
          const current = index === at;
          const played = progress.finished || (at >= 0 && index < at);
          const length = Math.max(0, Number(row.end || 0) - Number(row.start || 0));
          let meta = played ? 'Played' : (length ? player.formatTime(length) : '');
          if (current) meta = info ? `${player.formatLong(info.left)} left` : (progress.chapterLeft ? `${player.formatLong(progress.chapterLeft)} left` : 'Up next');
          return { index, key: `ch:${index}:${row.start}`, track: { rel: `ch:${index}` }, current, played, meta, title: row.title || `Chapter ${index + 1}`, chapter: row };
        });
      }
      const tracks = this.audiobookTracks(item);
      return tracks.map((track, index) => {
        const current = this.isAudiobookActive(item) ? player.openKey === `audiobook:${track.rel || track.path}` : (progress.started && index === progress.trackIndex);
        const played = progress.finished || (progress.started && index < progress.trackIndex);
        const estimate = progress.secondsPerByte && track.size ? track.size * progress.secondsPerByte : 0;
        let meta = played ? 'Played' : (estimate ? player.formatTime(estimate) : '');
        if (current) meta = progress.chapterLeft ? `${player.formatLong(progress.chapterLeft)} left` : 'Up next';
        const name = String(track.title || track.filename || '').replace(/\.[^.]+$/, '');
        return { index, track, current, played, meta, title: name || `Chapter ${index + 1}` };
      });
    },

    // A row of the chapter list. With real chapters it jumps to that chapter
    // (its file, then the point in it); otherwise index is a file.
    audioPlayChapter(item, index, startAt = 0) {
      const player = this.audioPlayer();
      const row = player?.chapterData?.(item)?.chapters?.[index];
      if (row) {
        if (this.isAudiobookActive(item)) { player.goToChapter(index); return; }
        this.audioPlayTrackAt(item, Number(row.track_index || 0), Number(row.track_start || 0) + 0.01);
        return;
      }
      this.audioPlayTrackAt(item, index, startAt);
    },

    // One file of the book from a point in it (bookmarks use this).
    audioPlayTrackAt(item, index, startAt = 0) {
      const player = this.audioPlayer();
      if (this.isAudiobookActive(item)) {
        player.playTrackAt(index, startAt);
        return;
      }
      this.playAudiobook({ ...item, _kind: 'audiobook' }, index).then(ok => { if (ok && startAt) player._resumeTime = startAt; });
    },

    audioToggleFinished(item = this.audioPageItem) {
      const player = this.audioPlayer();
      const finished = this.audioProgress(item).finished;
      if (!finished && this.isAudiobookActive(item)) player.close();
      player.setAudiobookFinished(item, !finished);
      Alpine.store('app').toast(finished ? 'Marked as not finished' : `${this.audioDisplayTitle(item)} marked as finished`, 'ok', 3000);
    },

    audioSizeLabel(bytes = 0) {
      const n = Number(bytes) || 0;
      if (!n) return '';
      return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`;
    },

    audioFormatLabel(item = {}) {
      const exts = [...new Set(this.audiobookTracks(item).map(track => String(track.ext || track.filename?.split('.').pop() || item.ext || '').toUpperCase()).filter(Boolean))];
      return [exts.slice(0, 2).join(' + '), this.audioSizeLabel(item.size)].filter(Boolean).join(' · ');
    },

    audioCoverStyle(item = {}) {
      const url = this.bookCoverUrl(item);
      return url ? `background-image:url("${url}")` : '';
    },

    openAudioFind() {
      this.audioFindOpen = true;
      if (this.section !== 'audio') this.setSection('audio');
      this.$nextTick?.(() => {
        const input = document.querySelector('.booksDesktopV2GlobalSearch input.pmAbTopInput');
        if (input && input.offsetParent) { input.focus(); input.select?.(); }
      });
    },

    isAudiobookActive(item = {}) {
      const key = Alpine.store('previewPlayer')?.openKey || '';
      return this.audiobookTracks(item).some(track => key === `audiobook:${track.rel || track.path}`);
    },

    async loadAudioTab(refresh = false) {
      if (this._audioLoaded && !refresh) return;
      this._audioLoaded = true;
      await Promise.allSettled([
        this._loadAudioRecentlyAdded(),
        this._loadAudioRecommendations(refresh),
        this._loadAudiobookshelfLibraries(),
        this._loadAudiobookshelfDestination(),
      ]);
    },

    async _loadAudiobookshelfDestination() {
      try {
        const data = await API.servicesSetupInfo();
        const service = (data.services || []).find(item => item.id === 'audiobookshelf');
        this.audiobookshelfUrl = service?.configured ? String(service.configured_url || '').replace(/\/$/, '') : '';
        return this.audiobookshelfUrl;
      } catch {
        this.audiobookshelfUrl = '';
        return '';
      }
    },

    async _loadAudioRecentlyAdded() {
      this.audioRecentLoading = true;
      try {
        const data = await API.audiobooksLibrary();
        this.audioLibraryItems = data.items || [];
        this.audioRecentlyAdded = this.audioLibraryItems.slice(0, 24);
        this.hydrateBookCovers(this.audioRecentlyAdded.slice(0, 6), 2);
        this.hydrateAudiobookMetadata(this.audioRecentlyAdded);
      } catch (e) {
        this.audioLibraryItems = [];
        this.audioRecentlyAdded = [];
        if (e?.status === 401) this.audioStatus = 'Your session has expired. Please sign in again.';
      } finally {
        this.audioRecentLoading = false;
      }
    },

    async _loadAudioRecommendations(refresh = false) {
      this.audioRecommendationsLoading = true;
      this.audioRecommendationsStatus = refresh ? 'Refreshing audiobook recommendations...' : 'Loading audiobook recommendations...';
      try {
        const data = await API.bookRecommendations('audiobooks', refresh);
        this.audioRecommendations = (data.sections || []).filter(s => (s.items || []).length);
        const err = (data.errors || [])[0]?.message || '';
        this.audioRecommendationsStatus = this.audioRecommendations.length
          ? ''
          : (err || 'No audiobook recommendations yet.');
        this.hydrateBookCovers(this.audioRecommendationItems().slice(0, 6), 2);
      } catch (e) {
        this.audioRecommendations = [];
        this.audioRecommendationsStatus = e.message || 'Audiobook recommendations unavailable';
      } finally {
        this.audioRecommendationsLoading = false;
      }
    },

    async _loadAudiobookshelfLibraries() {
      this.audiobookshelfLoading = true;
      try {
        const data = await API.audiobookshelfLibraries();
        this.audiobookshelfLibraries = data.libraries || data.items || [];
        this.audiobookshelfStatus = this.audiobookshelfLibraries.length
          ? `${this.audiobookshelfLibraries.length} Audiobookshelf librar${this.audiobookshelfLibraries.length === 1 ? 'y' : 'ies'} linked.`
          : 'Audiobookshelf is connected, but no libraries were returned.';
      } catch (e) {
        this.audiobookshelfLibraries = [];
        this.audiobookshelfStatus = e.message || 'Audiobookshelf status unavailable';
      } finally {
        this.audiobookshelfLoading = false;
      }
    },

    async refreshAudiobookshelf() {
      this.audiobookshelfLoading = true;
      this.audiobookshelfStatus = 'Requesting Audiobookshelf scan...';
      try {
        await API.audiobookshelfRefresh();
        this.audiobookshelfStatus = 'Audiobookshelf scan requested.';
        Alpine.store('app').toast('Audiobookshelf scan requested', 'ok');
        await Promise.allSettled([this._loadAudioRecentlyAdded(), this._loadAudiobookshelfLibraries()]);
      } catch (e) {
        this.audiobookshelfStatus = e.message || 'Could not refresh Audiobookshelf';
        Alpine.store('app').toast(this.audiobookshelfStatus, 'bad');
      } finally {
        this.audiobookshelfLoading = false;
      }
    },

    audioRecommendationItems() {
      const seen = new Set();
      const out = [];
      for (const section of this.audioRecommendations || []) {
        for (const item of section.items || []) {
          const key = this.bookCoverKey({ ...item, _kind: 'audiobook' }) || item.id || [item.title, item.author, item.year].filter(Boolean).join('|');
          if (!key || seen.has(key)) continue;
          seen.add(key);
          out.push({ ...item, _kind: 'audiobook', _suggestionKind: 'audio-recommendation', _bookKey: key });
        }
      }
      return out;
    },

    audioSourceLabel(source = this.audioSource) {
      return {
        audiobookbay: 'AudioBookBay',
        piratebay: 'PirateBay',
        '1337x': '1337x',
        all: 'All audiobook sources',
      }[source] || source || 'Audiobooks';
    },

    audioCatalogIdentity(item = {}) {
      item = item || {};
      const rawTitle = this.bookTitle(item).replace(/\.(?:mp3|m4a|m4b|aac|flac|ogg|opus|aax|zip|rar)$/i, '').trim();
      let author = String(item.author || item.artist || item.writer || '').replace(/\s+/g, ' ').trim();
      let title = rawTitle
        .replace(/\[[^\]]*(?:unabridged|audiobook|mp3|m4b|kbps|retail|web)[^\]]*\]/gi, ' ')
        .replace(/\([^)]*(?:unabridged|audiobook|mp3|m4b|kbps|retail|web)[^)]*\)/gi, ' ')
        .replace(/\b(?:unabridged|audiobook|retail|complete|mp3|m4b|flac|aac|\d{2,3}\s*kbps)\b/gi, ' ')
        .replace(/[_\.]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!author) {
        const byline = title.match(/\s+(?:-|–|—|by)\s+([^|]{3,90})$/i);
        if (byline && !/\b(?:book|series|volume|vol\.?|part)\s*\d*$/i.test(byline[1])) {
          author = byline[1].trim();
          title = title.slice(0, byline.index).trim();
        }
      } else {
        const escaped = author.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        title = title.replace(new RegExp(`\\s+(?:-|–|—|by)\\s+${escaped}$`, 'i'), '').trim();
      }
      const catalogTitle = title
        .replace(/\s*[\[(][^\])]*(?:series|book|volume|vol\.?|part)\s*\d+[^\])]*[\])]\s*/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return { title: catalogTitle || title || rawTitle || 'Untitled audiobook', author };
    },

    audioDisplayTitle(item) {
      return this.audioCatalogIdentity(item).title;
    },

    audioDisplayAuthor(item) {
      return this.audioCatalogIdentity(item).author || this.bookAuthor(item);
    },

    audioMetaLine(item) {
      if (!item) return '';
      return [
        this.audioDisplayAuthor(item),
        item.year || '',
        item.size_bytes ? this.fmtSize(item.size_bytes) : (item.size ? this.fmtSize(item.size) : ''),
        item.seeders != null ? `${item.seeders || 0} seeders` : '',
        item.source || item._src || '',
      ].filter(Boolean).join(' · ') || 'Audiobook';
    },

    audioResultKey(item, index = 0) {
      return item?.info_hash || item?.magnet || item?.id || this.bookCoverKey(item) || `${item?.title || 'audio'}:${index}`;
    },

    restoreAudioSearchCache() {
      try {
        const parsed = JSON.parse(localStorage.getItem('pimedia_audiobook_search_cache_v1') || '{}');
        this.audioSearchCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch {
        this.audioSearchCache = {};
      }
    },

    persistAudioSearchCache() {
      try {
        const newest = Object.entries(this.audioSearchCache || {})
          .sort((a, b) => Number(b[1]?.searchedAt || 0) - Number(a[1]?.searchedAt || 0))
          .slice(0, 30);
        this.audioSearchCache = Object.fromEntries(newest);
        localStorage.setItem('pimedia_audiobook_search_cache_v1', JSON.stringify(this.audioSearchCache));
      } catch { /* search cache is an optional speed enhancement */ }
    },

    audioSearchCacheKey(query = this.audioQuery, source = this.audioSource) {
      return `${String(source || 'audiobookbay').toLowerCase()}:${String(query || '').trim().toLowerCase().replace(/\s+/g, ' ')}`;
    },

    cachedAudioSearch(query = this.audioQuery, source = this.audioSource) {
      return this.audioSearchCache?.[this.audioSearchCacheKey(query, source)] || null;
    },

    cacheAudioSearch(query, results, metadata = this.audioSearchMetadata) {
      const key = this.audioSearchCacheKey(query, this.audioSource);
      this.audioSearchCache = {
        ...this.audioSearchCache,
        [key]: {
          query: String(query || '').trim(),
          source: this.audioSource,
          searchedAt: Date.now(),
          count: (results || []).length,
          metadata: metadata ? {
            title: this.bookTitle(metadata),
            author: this.bookAuthor(metadata),
            year: metadata.year || '',
            description: this.bookDescription(metadata),
            coverUrl: this.bookRealCoverUrl(metadata),
          } : null,
          results: (results || []).slice(0, 24),
        },
      };
      this.persistAudioSearchCache();
    },

    audioPageSuggestionItems() {
      const q = this.audioQuery.trim().toLowerCase();
      const cached = Object.values(this.audioSearchCache || {})
        .filter(entry => !q || [entry.query, entry.metadata?.title, entry.metadata?.author].filter(Boolean).join(' ').toLowerCase().includes(q))
        .sort((a, b) => Number(b.searchedAt || 0) - Number(a.searchedAt || 0))
        .map(entry => ({
          ...(entry.metadata || {}),
          title: entry.metadata?.title || entry.query,
          searchQuery: entry.query,
          _audioCachedSearch: true,
          _kind: 'audiobook',
          _audioCacheSource: entry.source,
          _audioCacheCount: entry.count || entry.results?.length || 0,
          _audioCacheEntry: entry,
        }));
      const catalog = [
        ...(this.audioSuggestionResults || []),
        ...this.audioRecommendationItems(),
        ...(this.audioRecentlyAdded || []),
      ].filter(item => {
        if (!q) return true;
        return [this.bookTitle(item), this.bookAuthor(item), item.year].filter(Boolean).join(' ').toLowerCase().includes(q);
      });
      const seen = new Set();
      return [...cached, ...catalog].filter(item => {
        const key = `${String(item.searchQuery || this.bookTitle(item)).toLowerCase()}|${String(this.bookAuthor(item)).toLowerCase()}`;
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 9);
    },

    scheduleAudioPageSuggestions() {
      this.audioSearchOpen = true;
      clearTimeout(this._audioPageSuggestionTimer);
      const q = this.audioQuery.trim();
      if (q.length < 2) {
        this._audioSuggestionSeq += 1;
        this.audioSuggestionResults = [];
        this.audioSuggestionLoading = false;
        return;
      }
      this._audioPageSuggestionTimer = setTimeout(() => this.searchAudioSuggestions(q), 180);
    },

    chooseBookMobileAudioSource(source) {
      if (!['audiobookbay', 'all', 'piratebay', '1337x'].includes(source)) return;
      this.audioSource = source;
      this.bookMobileAudioSourceOpen = false;
    },

    chooseBookMobileAudioSuggestion(item) {
      if (!item) return;
      this.audioSearchOpen = false;
      if (item.rel || item.path) {
        this.openBookMobileDetail(item, 'audiobook');
        return;
      }
      this.chooseAudioPageSuggestion(item);
    },

    chooseAudioPageSuggestion(item) {
      if (!item) return;
      this.audioSearchOpen = false;
      if (item._audioCachedSearch && item._audioCacheEntry) {
        const entry = item._audioCacheEntry;
        this.audioQuery = entry.query || this.bookTitle(item);
        this.audioSource = entry.source || this.audioSource;
        this.audioSearchMetadata = entry.metadata || item;
        this.audioResults = (entry.results || []).map(row => this.enrichAudioSource(row, this.audioSearchMetadata));
        this.audioSelected = this.audioResults[0] || { ...this.audioSearchMetadata, _kind: 'audiobook' };
        this.audioStatus = `Loaded ${this.audioResults.length} cached result${this.audioResults.length === 1 ? '' : 's'} instantly. Search again to refresh availability.`;
        return;
      }
      this.openAudiobookDetail(item, { search: true });
    },

    async resolveAudioSearchMetadata(query = this.audioQuery) {
      try {
        const data = await API.bookRecommendationSeeds('audiobooks', query, 8);
        const items = data.items || data.seeds || [];
        const queryWords = String(query || '').toLowerCase().split(/\s+/).filter(word => word.length > 2);
        const scored = items.map((item, index) => ({
          item,
          score: queryWords.filter(word => [this.bookTitle(item), this.bookAuthor(item)].join(' ').toLowerCase().includes(word)).length * 10 - index,
        })).sort((a, b) => b.score - a.score);
        const metadata = scored[0]?.item || null;
        if (metadata) {
          this.audioSearchMetadata = { ...metadata, _kind: 'audiobook' };
          this.hydrateBookCovers([this.audioSearchMetadata], 1);
        }
        return this.audioSearchMetadata;
      } catch {
        return this.audioSearchMetadata;
      }
    },

    enrichAudioSource(item, metadata = this.audioSearchMetadata) {
      if (!item) return null;
      const coverUrl = item.coverUrl || item.cover_url || this.bookRealCoverUrl(metadata);
      return this.normalizeAudioSource({
        ...metadata,
        ...item,
        title: item.title || this.bookTitle(metadata),
        author: item.author || this.bookAuthor(metadata),
        description: item.description || item.overview || this.bookDescription(metadata),
        coverUrl,
        posterUrl: item.posterUrl || item.poster_url || coverUrl,
        _src: item.source || item._src || this.audioSource,
        _kind: 'audiobook',
      });
    },

    normalizeAudioSource(item) {
      if (!item) return null;
      const magnet = String(item.magnet || '').trim();
      if (magnet.startsWith('magnet:')) return { ...item, magnet };
      const infoHash = String(item.info_hash || item.infoHash || '').trim();
      if (!/^(?:[a-f0-9]{40}|[a-z2-7]{32})$/i.test(infoHash)) return { ...item, magnet: '' };
      const title = this.bookTitle(item);
      return {
        ...item,
        info_hash: infoHash,
        magnet: `magnet:?xt=urn:btih:${infoHash}&dn=${encodeURIComponent(title)}`,
      };
    },

    audioDownloadSource() {
      const selected = this.normalizeAudioSource(this.audioSelected);
      if (selected?.magnet) return selected;
      for (const item of this.audioResults || []) {
        const source = this.normalizeAudioSource(item);
        if (source?.magnet) return source;
      }
      return null;
    },

    audioDownloadBusy() {
      const item = this.audioDownloadSource();
      return !!(item && this._dl[`audio:${this.audioResultKey(item)}`]);
    },

    audioItemDownloadable(item) {
      return Boolean(this.normalizeAudioSource(item)?.magnet);
    },

    audioItemDownloadBusy(item) {
      return Boolean(item && this._dl[`audio:${this.audioResultKey(item)}`]);
    },

    audioSuggestionItems() {
      const q = this.query.trim().toLowerCase();
      const rows = [
        ...(this.audioSuggestionResults || []).map(item => ({ ...item, _kind: 'audiobook', _suggestionKind: 'audio-api' })),
        ...this.audioRecommendationItems().map(item => ({ ...item, _kind: 'audiobook' })),
        ...(this.audioRecentlyAdded || []).map(item => ({ ...item, _kind: 'audiobook', _suggestionKind: 'audio-library' })),
      ];
      const seen = new Set();
      return rows.filter(item => {
        const key = this.bookCoverKey(item) || item.id || this.bookTitle(item);
        if (!key || seen.has(key)) return false;
        const hay = [this.bookTitle(item), this.bookAuthor(item), item.year, item.description, item.overview].filter(Boolean).join(' ').toLowerCase();
        if (q && !hay.includes(q) && item._suggestionKind !== 'audio-api') return false;
        seen.add(key);
        return true;
      }).slice(0, 8);
    },

    scheduleAudioSuggestions() {
      clearTimeout(this._audioSuggestionTimer);
      const q = this.query.trim();
      if (q.length < 2) {
        this.audioSuggestionResults = [];
        return;
      }
      this._audioSuggestionTimer = setTimeout(() => this.searchAudioSuggestions(q), 180);
    },

    async searchAudioSuggestions(q = this.query.trim()) {
      if (!q || q.length < 2) return;
      const seq = ++this._audioSuggestionSeq;
      this.audioSuggestionLoading = true;
      this.audioSuggestionStatus = 'Searching audiobook catalog...';
      try {
        const data = await API.bookRecommendationSeeds('audiobooks', q, 8);
        if (seq !== this._audioSuggestionSeq) return;
        this.audioSuggestionResults = data.items || data.seeds || [];
        this.audioSuggestionStatus = this.audioSuggestionResults.length ? `${this.audioSuggestionResults.length} audiobook matches` : 'No audiobook catalog matches';
      } catch (e) {
        if (seq !== this._audioSuggestionSeq) return;
        this.audioSuggestionResults = [];
        this.audioSuggestionStatus = e.message || 'Audiobook catalog unavailable';
      } finally {
        if (seq === this._audioSuggestionSeq) this.audioSuggestionLoading = false;
      }
    },

    selectAudioItem(item) {
      if (!item) return;
      const previous = this.audioSelected || {};
      const source = this.normalizeAudioSource(item);
      this.audioSelected = {
        coverUrl: item.coverUrl || item.cover_url || previous.coverUrl || previous.posterUrl || this.bookRealCoverUrl(this.audioSearchMetadata),
        posterUrl: item.posterUrl || item.poster_url || item.coverUrl || item.cover_url || previous.posterUrl || previous.coverUrl || this.bookRealCoverUrl(this.audioSearchMetadata),
        overview: previous.overview || previous.description || '',
        description: previous.description || previous.overview || '',
        author: previous.author || previous.artist || '',
        ...source,
        _kind: 'audiobook',
      };
      this.hydrateBookCovers([this.audioSelected, ...this.audioResults.slice(0, 8)], 8);
    },

    openAudiobookDetail(item, opts = {}) {
      if (!item) return;
      const title = this.bookTitle(item);
      this.audioSelected = {
        ...item,
        _kind: 'audiobook',
        title,
        searchQuery: item.searchQuery || [title, this.bookAuthor(item)].filter(Boolean).join(' '),
      };
      this.audioQuery = this.audioSelected.searchQuery || title;
      this.audioResults = [];
      this.audioStatus = 'AudioBookBay can take around a minute to search. PiMedia will keep checking in the background and explain if no torrent is found.';
      this.bookSuggestionsOpen = false;
      this.setSection('audio');
      this.hydrateBookCovers([item], 1);
      this.enrichAudiobookMetadata(this.audioSelected).then(enriched => {
        if (opts.detail || !this.isBookMobileLayout()) this.booksDesktopOpenDetail(enriched, 'audiobook');
      });
      if (opts.detail || !this.isBookMobileLayout()) this.booksDesktopOpenDetail(this.audioSelected, 'audiobook');
      if (opts.search) this.searchAudio();
    },

    searchAudioRecommendation(item) {
      if (!item) return;
      this.openAudiobookDetail(item, { search: true });
    },

    async searchAudio() {
      if (this.audioLoading) return;
      const q = this.audioQuery.trim();
      if (!q) return;
      const seq = ++this._audioSearchSeq;
      const sourceName = this.audioSourceLabel();
      this.audioSearchOpen = false;
      this.audioLoading = true;
      this.audioSearchElapsed = 0;
      const cached = this.cachedAudioSearch(q, this.audioSource);
      if (cached?.results?.length) {
        this.audioSearchMetadata = cached.metadata || this.audioSearchMetadata;
        this.audioResults = cached.results.map(row => this.enrichAudioSource(row, this.audioSearchMetadata));
        this.audioStatus = `Showing ${this.audioResults.length} cached result${this.audioResults.length === 1 ? '' : 's'} while ${sourceName} refreshes...`;
      } else {
        this.audioStatus = `Searching ${sourceName}...`;
        this.audioResults = [];
      }
      const metadataPromise = this.resolveAudioSearchMetadata(q);
      clearInterval(this._audioSearchTimer);
      const startedAt = Date.now();
      this._audioSearchTimer = setInterval(() => {
        this.audioSearchElapsed = Math.round((Date.now() - startedAt) / 1000);
        this.audioStatus = cached?.results?.length
          ? `Showing ${this.audioResults.length} cached result${this.audioResults.length === 1 ? '' : 's'} · refreshing ${sourceName} in the background (${this.audioSearchElapsed}s)`
          : (this.audioSearchElapsed >= 8
            ? `Still searching ${sourceName}... ${this.audioSearchElapsed}s`
            : `Searching ${sourceName}... ${this.audioSearchElapsed}s`);
      }, 1000);
      try {
        const correlationId = this._newAudioCorrelationId();
        const job = await API.torrentSearchJobCreate(q, this.audioSource, 'audiobooks', 1, correlationId);
        if (!job?.job_id) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        const deadline = Date.now() + 60000;
        let data = null;
        while (Date.now() < deadline) {
          if (seq !== this._audioSearchSeq) return;
          await new Promise(resolve => setTimeout(resolve, 1500));
          let poll;
          try {
            poll = await API.torrentSearchJobGet(job.job_id);
          } catch (e) {
            if (e?.status === 404 || e?.status === 401) throw e;
            continue;
          }
          if (poll.status === 'done') {
            data = poll;
            break;
          }
          if (poll.status === 'error') {
            throw Object.assign(new Error(poll.error || 'Audiobook search failed'), { status: poll.http_status, code: 'PROVIDER_UNAVAILABLE' });
          }
        }
        if (seq !== this._audioSearchSeq) return;
        if (!data) throw Object.assign(new Error('Search timed out'), { code: 'TIMEOUT' });
        const metadata = await metadataPromise;
        this.audioResults = (data.results || []).map(row => this.enrichAudioSource(row, metadata));
        this.hydrateBookCovers(this.audioResults.slice(0, 12), 8);
        const firstDownloadable = this.audioResults.find(row => row?.magnet);
        if (firstDownloadable || this.audioResults[0]) this.selectAudioItem(firstDownloadable || this.audioResults[0]);
        this.cacheAudioSearch(q, this.audioResults, metadata);
        this.audioStatus = this.audioResults.length
          ? `${this.audioResults.length} audiobook result${this.audioResults.length === 1 ? '' : 's'}`
          : 'No audiobook torrent was found on AudioBookBay or the selected sources yet. The catalog result can stay in your list, or try fewer words later.';
      } catch (e) {
        if (seq !== this._audioSearchSeq) return;
        if (this.audioResults.length) {
          this.audioStatus = `Showing ${this.audioResults.length} saved result${this.audioResults.length === 1 ? '' : 's'}. ${sourceName} could not refresh just now.`;
          Alpine.store('app').toast('Saved audiobook results are still available', 'info');
        } else {
          this.audioStatus = this.audioSearchErrorMessage(e);
          Alpine.store('app').toast(this.audioStatus, e?.status === 401 ? 'warn' : 'bad');
        }
      } finally {
        if (seq === this._audioSearchSeq) this.audioLoading = false;
        clearInterval(this._audioSearchTimer);
        this._audioSearchTimer = null;
      }
    },

    _newAudioCorrelationId() {
      try {
        if (crypto?.randomUUID) return crypto.randomUUID();
      } catch {}
      return `audio-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    },

    audioSearchErrorMessage(e) {
      if (e?.status === 401 || e?.auth) return 'Your session has expired. Please sign in again.';
      if (e?.status === 404) return 'Search expired before it finished. Please try again.';
      if (e?.code === 'TIMEOUT') return 'Audiobook search timed out. Try again or switch source.';
      if (e?.code === 'INVALID_RESPONSE') return 'Invalid response from PiMedia.';
      if ([502, 503, 504].includes(e?.status) || e?.code === 'PROVIDER_UNAVAILABLE') return 'Audiobook search is currently unavailable.';
      return `Error: ${e?.message || 'Audiobook search failed'}`;
    },

    async queueAudiobook(item = this.audioDownloadSource()) {
      item = this.normalizeAudioSource(item);
      if (!item?.magnet) {
        Alpine.store('app').toast('Select an audiobook torrent first', 'warn');
        return false;
      }
      const key = `audio:${this.audioResultKey(item)}`;
      if (this._dl[key]) return false;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'audiobooks', {
          workflow_owner: 'books',
          media_title: this.bookTitle(this.audioSearchMetadata) || this.bookTitle(item),
          media_author: this.bookAuthor(this.audioSearchMetadata) || this.bookAuthor(item),
          media_year: this.audioSearchMetadata?.year || item.year || '',
          media_cover_url: this.bookRealCoverUrl(this.audioSearchMetadata) || this.bookRealCoverUrl(item),
        });
        this.audioStatus = `Queued audiobook: ${item.title}`;
        Alpine.store('app').toast(`Queued audiobook: ${item.title}`, 'ok', 5000);
        Alpine.store('queue').poll();
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not queue audiobook', 'bad');
        return false;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    async addAudiobookToList(item = this.audioSelected) {
      if (!item) return false;
      try {
        const title = item.title || item.name || '';
        const author = item.author || item.artist || '';
        await window.PiMediaLists.add(this, 'audiobooks', {
          title,
          author,
          year: item.year,
          subtitle: this.audioMetaLine(item),
          coverUrl: item.coverUrl || item.posterUrl || '',
          source: item.source || item._src || 'audiobooks',
          searchQuery: item.searchQuery || [title, author].filter(Boolean).join(' ') || title,
        }, { defaultName: 'Listen Later' });
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      }
    },

    recommendationMeta(item) {
      return [item.author, item.year].filter(Boolean).join(' · ') || 'Book';
    },

    async _loadLists() {
      this.listsLoading = true;
      this.listsStatus = 'Loading lists…';
      try {
        const data = await API.userLists('books');
        this.lists = data.lists || [];
        if (!this.selectedList || !this.lists.some(list => list.id === this.selectedList.id)) {
          this.selectedList = this.lists[0] || null;
        } else {
          this.selectedList = this.lists.find(list => list.id === this.selectedList.id) || this.selectedList;
        }
        this._syncDesktopListSelection();
        this.listsStatus = this.lists.length ? '' : 'No book lists yet.';
      } catch (e) {
        this.lists = [];
        this.listsStatus = e.message || 'Lists unavailable';
      } finally {
        this.listsLoading = false;
      }
    },

    async createList() {
      const name = this.newListName.trim();
      if (!name || this.listCreateBusy) return;
      const previousLists = this.lists;
      const previousSelected = this.selectedList;
      const pendingId = `pending-${Date.now()}`;
      const pendingList = {
        id: pendingId,
        kind: 'books',
        name,
        items: [],
        pending: true,
        createdAt: Math.floor(Date.now() / 1000),
        updatedAt: Math.floor(Date.now() / 1000),
      };
      this.listCreateBusy = true;
      this.listCreateStatus = `Creating “${name}”…`;
      this.lists = [pendingList, ...this.lists];
      this.selectedList = pendingList;
      this.listSelectedItemId = '';
      this.newListName = '';
      try {
        const data = await API.userListCreate('books', name);
        this.lists = this.lists.map(list => list.id === pendingId ? data.list : list).filter((list, index, rows) => rows.findIndex(row => row.id === list.id) === index);
        this.selectedList = data.list;
        this.listCreateOpen = false;
        this.listCreateStatus = `“${data.list.name}” is ready`;
        Alpine.store('app').toast(`Created “${data.list.name}”`, 'ok');
      } catch (e) {
        this.lists = previousLists;
        this.selectedList = previousSelected;
        this.newListName = name;
        this.listCreateStatus = e.message || 'Could not create list';
        Alpine.store('app').toast(this.listCreateStatus, 'bad');
      } finally {
        this.listCreateBusy = false;
      }
    },

    openListCreate() {
      this.listCreateOpen = true;
      this.listCreateStatus = '';
      this.newListName = '';
      Alpine.nextTick(() => this.$refs?.desktopListName?.focus());
    },

    closeListCreate() {
      if (this.listCreateBusy) return;
      this.listCreateOpen = false;
      this.newListName = '';
      this.listCreateStatus = '';
    },

    async createDefaultList() {
      const data = await API.userListCreate('books', 'Reading List');
      this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
      this.selectedList = data.list;
      return data.list;
    },

    selectList(list) {
      this.selectedList = list || null;
      this.listRenameOpen = false;
      this.confirmDeleteListId = '';
      this.listMoveTargetId = '';
      this.listRemoveConfirmItemId = '';
      this.listSelectedItemId = list?.items?.[0]?.id || '';
    },

    _syncDesktopListSelection() {
      const items = this.selectedList?.items || [];
      if (!items.some(item => item.id === this.listSelectedItemId)) {
        this.listSelectedItemId = items[0]?.id || '';
      }
    },

    booksDesktopSelectedListItem() {
      const items = this.selectedList?.items || [];
      return items.find(item => item.id === this.listSelectedItemId) || items[0] || null;
    },

    selectListBook(item) {
      if (!item) return;
      this.listSelectedItemId = item.id || '';
      this.listMoveTargetId = '';
      this.listRemoveConfirmItemId = '';
    },

    startRenameList(list = this.selectedList) {
      if (!list || list.pending) return;
      this.listRenameDraft = list.name || '';
      this.listRenameOpen = true;
      Alpine.nextTick(() => this.$refs?.desktopListRename?.focus());
    },

    cancelRenameList() {
      if (this.listRenameBusy) return;
      this.listRenameOpen = false;
      this.listRenameDraft = '';
    },

    async renameSelectedList() {
      const list = this.selectedList;
      const name = this.listRenameDraft.trim();
      if (!list || list.pending || !name || this.listRenameBusy) return;
      if (name === list.name) {
        this.cancelRenameList();
        return;
      }
      const previousName = list.name;
      const optimistic = { ...list, name };
      this.listRenameBusy = true;
      this.lists = this.lists.map(row => row.id === list.id ? optimistic : row);
      this.selectedList = optimistic;
      try {
        const data = await API.userListRename('books', list.id, name);
        this.lists = this.lists.map(row => row.id === list.id ? data.list : row);
        this.selectedList = data.list;
        this.listRenameOpen = false;
        this.listRenameDraft = '';
        Alpine.store('app').toast(`Renamed to “${data.list.name}”`, 'ok');
      } catch (e) {
        const restored = { ...optimistic, name: previousName };
        this.lists = this.lists.map(row => row.id === list.id ? restored : row);
        this.selectedList = restored;
        Alpine.store('app').toast(e.message || 'Could not rename list', 'bad');
      } finally {
        this.listRenameBusy = false;
      }
    },

    bookMobileOpenList(list) {
      this.selectList(list);
      this.bookMobileListDetailOpen = Boolean(list);
    },

    closeBookMobileList() {
      this.bookMobileListDetailOpen = false;
    },

    bookMobileOpenListItem(item) {
      if (!item) return;
      const source = String(item.source || item.kind || item._kind || '').toLowerCase();
      const isAudio = source.includes('audio') || source.includes('audiobook');
      this.openBookMobileDetail({
        ...item,
        _kind: isAudio ? 'audiobook' : 'book',
        searchQuery: item.searchQuery || [this.bookTitle(item), this.bookAuthor(item)].filter(Boolean).join(' '),
      }, isAudio ? 'audiobook' : 'book');
    },

    requestDeleteList(list) {
      this.confirmDeleteListId = list?.id || '';
    },

    cancelDeleteList() {
      this.confirmDeleteListId = '';
    },

    async deleteList(list) {
      if (!list || list.pending || this.listDeleteBusy) return;
      if (this.confirmDeleteListId !== list.id) {
        this.requestDeleteList(list);
        return;
      }
      const previousLists = this.lists;
      const previousSelected = this.selectedList;
      const name = list.name;
      this.listDeleteBusy = true;
      this.lists = this.lists.filter(row => row.id !== list.id);
      if (this.selectedList?.id === list.id) this.selectList(this.lists[0] || null);
      try {
        await API.userListDelete('books', list.id);
        this.confirmDeleteListId = '';
        Alpine.store('app').toast(`Deleted “${name}”`, 'ok');
      } catch (e) {
        this.lists = previousLists;
        this.selectedList = previousSelected;
        this._syncDesktopListSelection();
        Alpine.store('app').toast(e.message || 'Could not delete list', 'bad');
      } finally {
        this.listDeleteBusy = false;
      }
    },

    async removeListItem(list, item) {
      if (!list || !item || this.listItemBusy) return;
      const previousList = list;
      const optimistic = { ...list, items: (list.items || []).filter(row => row.id !== item.id) };
      this.listItemBusy = `remove:${item.id}`;
      this.lists = this.lists.map(row => row.id === list.id ? optimistic : row);
      if (this.selectedList?.id === list.id) {
        this.selectedList = optimistic;
        this._syncDesktopListSelection();
      }
      try {
        const data = await API.userListRemove('books', list.id, item.id);
        this.lists = this.lists.map(l => l.id === list.id ? data.list : l);
        if (this.selectedList?.id === list.id) {
          this.selectedList = data.list;
          this._syncDesktopListSelection();
        }
        this.listRemoveConfirmItemId = '';
        Alpine.store('app').toast(`Removed “${this.bookTitle(item)}”`, 'ok');
      } catch (e) {
        this.lists = this.lists.map(row => row.id === list.id ? previousList : row);
        if (this.selectedList?.id === list.id) this.selectedList = previousList;
        Alpine.store('app').toast(e.message || 'Could not remove book', 'bad');
      } finally {
        this.listItemBusy = '';
      }
    },

    openListItem(item) {
      if (!item) return;
      const source = String(item.source || item.kind || '').toLowerCase();
      if (!this.isBookMobileLayout()) {
        this.booksDesktopOpenDetail(item, source.includes('audio') || source.includes('audiobook') ? 'audiobook' : 'book');
        return;
      }
      if (source.includes('audio') || source.includes('audiobook')) {
        this.openAudiobookDetail(item, { search: true });
        return;
      }
      this.searchRecommendation(item);
    },

    async moveListItem(fromList, item, toListId) {
      if (!fromList || !item || !toListId || toListId === fromList.id || this.listItemBusy) return;
      this.listItemBusy = `move:${item.id}`;
      try {
        const data = await API.userListMove('books', fromList.id, item.id, toListId);
        const source = { ...fromList, items: (fromList.items || []).filter(row => row.id !== item.id), updatedAt: Math.floor(Date.now() / 1000) };
        this.lists = this.lists.map(list => list.id === fromList.id ? source : (list.id === data.list.id ? data.list : list));
        if (this.selectedList?.id === fromList.id) {
          this.selectedList = source;
          this._syncDesktopListSelection();
        } else if (this.selectedList?.id === data.list.id) {
          this.selectedList = data.list;
          this.listSelectedItemId = item.id;
        }
        this.listMoveTargetId = '';
        Alpine.store('app').toast('Moved to ' + (data.list?.name || 'list'), 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.listItemBusy = '';
      }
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
        await window.PiMediaLists.add(this, 'books', {
          title: item.title,
          author: item.author,
          year: item.year,
          subtitle: this.recommendationMeta(item),
          coverUrl: item.coverUrl,
          source: 'recommendation',
          searchQuery: item.searchQuery || [item.title, item.author].filter(Boolean).join(' '),
        }, { defaultName: 'Reading List', listId });
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async addSearchResultToList(item) {
      try {
        const title = item.title || item.name || '';
        const author = item.author || item.artist || '';
        await window.PiMediaLists.add(this, 'books', {
          title,
          author,
          year: item.year,
          subtitle: [author, item.publisher, item.extension || item.source].filter(Boolean).join(' · '),
          coverUrl: item.coverUrl || item.posterUrl || '',
          source: item._src || 'search',
          searchQuery: [title, author].filter(Boolean).join(' ') || title,
        }, { defaultName: 'Reading List' });
        return true;
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      }
    },

    selectedLibraryItemOnList() {
      const item = this.librarySelectedItem();
      if (!item || !this.selectedList) return false;
      const title = this.bookTitle(item).trim().toLowerCase();
      return (this.selectedList.items || []).some(row => this.bookTitle(row).trim().toLowerCase() === title);
    },

    async addSelectedLibraryItemToList() {
      const item = this.librarySelectedItem();
      if (!item || !this.selectedList || this.selectedLibraryItemOnList()) return;
      try {
        const list = await window.PiMediaLists.add(this, 'books', {
          title: this.bookTitle(item),
          author: this.bookAuthor(item),
          year: item.year,
          subtitle: item._kind === 'audiobook' ? this.audioMetaLine(item) : this.bookMetaLine(item),
          coverUrl: this.bookCoverUrl(item),
          source: item._kind || 'library',
          searchQuery: this.bookSearchQuery(item),
        }, { defaultName: 'Reading List', listId: this.selectedList.id, toast: `Added to ${this.selectedList.name}` });
        if (list) this.selectedList = list;
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    onGoodreadsFile(event) {
      const file = event?.target?.files?.[0] || null;
      this.goodreadsFile = file;
      this.goodreadsFileName = file ? file.name : '';
    },

    async importGoodreads() {
      if (!this.goodreadsFile || this.goodreadsLoading) return;
      this.goodreadsLoading = true;
      this.goodreadsStatus = 'Importing Goodreads CSV…';
      try {
        const fd = new FormData();
        fd.append('file', this.goodreadsFile);
        fd.append('list_name', this.goodreadsListName || 'Goodreads');
        const data = await API.goodreadsImport(fd);
        this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
        this.goodreadsStatus = `Imported ${data.imported || 0} book${data.imported === 1 ? '' : 's'}${data.skipped ? ` · skipped ${data.skipped}` : ''}`;
        this.goodreadsFile = null;
        this.goodreadsFileName = '';
        if (this.$refs?.goodreadsFileInput) this.$refs.goodreadsFileInput.value = '';
        Alpine.store('app').toast('Goodreads imported', 'ok');
      } catch (e) {
        this.goodreadsStatus = e.message || 'Goodreads import failed';
        Alpine.store('app').toast(this.goodreadsStatus, 'bad');
      } finally {
        this.goodreadsLoading = false;
      }
    },

    async searchRecommendation(item) {
      this.source = 'oceanofpdf';
      this.query = item.searchQuery || [item.title, item.author].filter(Boolean).join(' ');
      this.openBookDetail(item, { resolve: true });
    },

    async search(opts = {}) {
      const q = this.query.trim();
      if (!q) return;
      if (!opts.dropdownOnly) API.bookRecommendationSignal({ action: 'search', query: q }).catch(() => {});
      this.loading = true;
      this.status = opts.dropdownOnly ? 'Checking book sources...' : 'Searching...';
      let resultMessage = '';
      if (!opts.dropdownOnly) this.results = [];
      try {
        if (this.source === 'piratebay') {
          const data = await API.torrentSearch(q, 'piratebay', 'ebooks', 1);
          this.results = (data.results || []).map(r => ({ ...r, _src: 'piratebay' }));
        } else {
          const data = await (this.source === 'oceanofpdf' ? this.searchOceanEditions(q) : API.booksSearch(q, this.source));
          this.results = (data.results || []).map(r => ({ ...r, _src: r.source || this.source }));
          if (this.results.length && data.message) resultMessage = data.message;
          if (!this.results.length && this.source === 'oceanofpdf') {
            const fallback = await API.torrentSearch(q, 'piratebay', 'ebooks', 1).catch(() => ({ results: [] }));
            const rows = (fallback.results || []).map(r => ({ ...r, _src: 'piratebay' }));
            if (rows.length) {
              this.results = rows;
              this.status = `OceanofPDF is unavailable or empty. Showing ${rows.length} PirateBay ebook result${rows.length !== 1 ? 's' : ''}`;
              return;
            }
            this.status = 'OceanofPDF is currently unavailable, and the ebook fallback did not find matches.';
            return;
          }
        }
        this.status = this.results.length
          ? (resultMessage || `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`)
          : 'No results found';
      } catch (e) {
        this.status = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
        if (opts.keepOpen) this.bookSuggestionsOpen = true;
      }
    },

    openDownload(item) {
      if (!item.download_url) {
        Alpine.store('app').toast('No download link available', 'warn');
        return;
      }
      window.open(item.download_url, '_blank', 'noopener,noreferrer');
    },

    bookDownloadBody(item = {}) {
      // Send who wrote it and any real cover we already know, so the server
      // can store proper cover art with the file. Never send the generated
      // placeholder card as a cover.
      return {
        source: item._src,
        title: item.title,
        extension: item.extension,
        download_url: item.download_url,
        author: this.bookAuthor(this.selectedBook && this.bookTitlesLikelyMatch(this.selectedBook, item) ? this.selectedBook : item) || item.author || '',
        isbn: item.isbn || '',
        cover_url: this.bookRealCoverUrl(item) || (this.selectedBook ? this.bookRealCoverUrl(this.selectedBook) : '') || '',
      };
    },

    async downloadBook(item, opts = {}) {
      if (this.bookIsDirectDownload(item)) {
        const key = item.download_url || item.id || item.title;
        if (this._dl[key]) return { busy: true };
        this._dl = { ...this._dl, [key]: true };
        try {
          const res = await API.booksDownload(this.bookDownloadBody(item));
          item._savedPath = res.path || item._savedPath;
          item._libraryRel = res.library_rel || res.item?.rel || item._libraryRel;
          if (item._libraryRel) item.rel = item._libraryRel;
          const size = res.size ? ` · ${fmtBytes(res.size)}` : '';
          Alpine.store('app').toast(`Added to Books: ${item.title}${size}`, 'ok', 5000);
          await this._loadRecentlyAdded();
          return res;
        } catch (e) {
          if (e?.status === 502 || e?.code === 'PROVIDER_UNAVAILABLE') {
            this.bookDeliveryStatus = `${this.sourceLabel(item)} could not provide that file. Try another edition or the torrent fallback.`;
          }
          if (!opts.silentProviderError) Alpine.store('app').toast(e.message, 'bad');
          return {
            success: false,
            error: e.message || 'Book download failed',
            providerUnavailable: e?.status === 502 || e?.code === 'PROVIDER_UNAVAILABLE',
          };
        } finally {
          const d = { ...this._dl };
          delete d[key];
          this._dl = d;
        }
        return;
      }
      if (item.source_url) {
        window.open(item.source_url, '_blank', 'noopener,noreferrer');
        return { external: true };
      }
      this.openDownload(item);
      return { external: true };
    },

    async ensureBookDetailDownloadable(item = this.selectedBookOrFallback()) {
      if (!item) return null;
      if (this.bookIsDirectDownload(item)) return item;
      if (this.bookIsTorrentFallback(item)) return item;
      const resolved = await this.resolveBookDetailEdition(item);
      return resolved || item;
    },

    async downloadSelectedBook(item = this.selectedBookOrFallback()) {
      if (this.bookLibraryBusy) return { status: 'busy' };
      this.bookLibraryBusy = true;
      this.bookPendingAcquisition = {
        ...(item || {}),
        id: `pending:direct:${Date.now()}`,
        title: this.bookTitle(item),
        author: this.bookAuthor(item),
        _pendingProgress: 4,
      };
      this.bookAcquisitionState = 'resolving';
      this.bookLibraryStatus = 'Finding the best file for your PiMedia Books library...';
      try {
        const local = await this.findLibraryBook(item);
        if (local?.rel) {
          this.bookLibraryItem = local;
          this.bookLibraryStatus = 'Already in your PiMedia Books library.';
          this.bookAcquisitionState = 'ready';
          Alpine.store('app').toast('This book is already in your library', 'info');
          this.bookPendingAcquisition = null;
          return { status: 'ready', item: local };
        }
        const resolved = await this.ensureBookDetailDownloadable(item);
        if (!resolved) {
          this.bookLibraryStatus = 'No downloadable edition is available yet.';
          this.bookAcquisitionState = 'needs-source';
          this.bookPendingAcquisition = null;
          return { status: 'no_source', message: this.bookLibraryStatus };
        }
        if (!this.bookIsTorrentFallback(resolved) && !this.bookIsDirectDownload(resolved)) {
          this.bookLibraryStatus = 'No downloadable edition was found. Try Find another source to search manually without losing this book.';
          this.bookAcquisitionState = 'needs-source';
          this.bookPendingAcquisition = null;
          return { status: 'no_source', message: this.bookLibraryStatus };
        }
        if (this.bookIsTorrentFallback(resolved)) {
          this.bookPendingAcquisition = { ...this.bookPendingAcquisition, ...resolved, _pendingProgress: 8 };
          this.bookLibraryStatus = 'Adding the ebook torrent to the download queue...';
          const queued = await this.queueTorrent(resolved);
          this.bookLibraryStatus = queued?.already_in_library
            ? 'Already in your PiMedia Books library.'
            : queued
            ? 'Queued in Books. Approve the ebook in Transfers when the download finishes.'
            : 'The ebook could not be queued. Try another edition.';
          this.bookAcquisitionState = queued ? (queued.already_in_library ? 'ready' : 'queued') : 'failed';
          this.bookPendingAcquisition = null;
          return { status: queued?.already_in_library ? 'ready' : (queued ? 'queued' : 'failed'), queued };
        }
        this.bookLibraryStatus = 'Downloading the ebook to your PiMedia Books library...';
        this.bookPendingAcquisition = { ...this.bookPendingAcquisition, ...resolved, _pendingProgress: 35 };
        const result = await this.downloadBook(resolved, { silentProviderError: true });
        if (result?.providerUnavailable) {
          this.bookLibraryStatus = 'Direct source unavailable. Finding an ebook torrent fallback...';
          const fallback = await this.findPirateBayBook(resolved);
          if (fallback) {
            await this.queueTorrent(fallback);
            this.bookLibraryStatus = 'Queued in Books. Approve the ebook in Transfers when it is ready.';
            this.bookAcquisitionState = 'queued';
            this.bookPendingAcquisition = null;
            return { status: 'queued' };
          }
        }
        if (result?.error) throw new Error(result.error);
        if (result?.success) {
          const local = result.item || (this.recentlyAdded || []).find(row =>
            row.filename === result.filename || row.name === result.filename || this.bookTitle(row).trim().toLowerCase() === this.bookTitle(resolved).trim().toLowerCase()
          );
          this.bookLibraryItem = local || this.bookLibraryItem;
          if (local) this.selectedBook = { ...resolved, ...local, title: resolved.title || local.title || local.name };
          this.bookLibraryStatus = 'Added to the PiMedia library. You can now save a copy on this device.';
          this.bookAcquisitionState = 'ready';
          this.bookPendingAcquisition = null;
          await this._loadRecentlyAdded();
          Alpine.store('app').toast(`${this.bookTitle(local || resolved)} was added to your library`, 'ok', 6000);
          return { status: 'ready', item: local || result.item };
        } else {
          this.bookLibraryStatus = 'The source opened in a new tab. Complete the provider download there.';
          this.bookAcquisitionState = 'external';
          this.bookPendingAcquisition = null;
          return { status: 'external' };
        }
      } catch (e) {
        this.bookLibraryStatus = e.message || 'The library download failed.';
        this.bookAcquisitionState = 'failed';
        Alpine.store('app').toast(this.bookLibraryStatus, 'bad', 6000);
        this.bookPendingAcquisition = null;
        return { status: 'failed', message: this.bookLibraryStatus };
      } finally {
        this.bookLibraryBusy = false;
      }
    },

    async sendSelectedBookToKindle(item = this.selectedBookOrFallback(), opts = {}) {
      this.bookDeliveryBusy = 'kindle';
      this.bookDeliveryStatus = 'Preparing Kindle delivery...';
      const local = await this.findLibraryBook(item);
      if (local?.rel) {
        try {
          await this.sendToKindle(local, opts);
        } finally {
          this.bookDeliveryBusy = '';
        }
        return;
      }
      const resolved = await this.ensureBookDetailDownloadable(item);
      if (!resolved) {
        this.bookDeliveryBusy = '';
        return;
      }
      if (this.bookIsTorrentFallback(resolved)) {
        try {
          const queued = await this.pirateBaySendToKindle(resolved, opts);
          if (queued) this.bookDeliveryStatus = 'Queued in Books. It will send to Kindle after the ebook is imported.';
        } finally {
          this.bookDeliveryBusy = '';
        }
        return;
      }
      if (!this.bookIsDirectDownload(resolved)) {
        this.bookDeliveryStatus = 'No owned file is available yet. Finding a Books download for Kindle...';
        const fallback = await this.findPirateBayBook(resolved || item);
        if (fallback) {
          try {
            const queued = await this.pirateBaySendToKindle(fallback, opts);
            if (queued) this.bookDeliveryStatus = 'Queued in Books. Approve the import in Transfers before Kindle delivery.';
          } finally {
            this.bookDeliveryBusy = '';
          }
          return;
        }
        this.bookDeliveryBusy = '';
        this.bookDeliveryStatus = 'No downloadable ebook edition was found. Try another edition or search title.';
        Alpine.store('app').toast(this.bookDeliveryStatus, 'warn', 6000);
        return;
      }
      try {
        const sent = await this.sendToKindle(resolved, opts);
        if (!sent && this._lastKindleFailure?.providerUnavailable) {
          this.bookDeliveryStatus = `${this.sourceLabel(resolved)} could not prepare this edition. Finding another Books download for Kindle...`;
          const fallback = await this.findPirateBayBook(resolved);
          if (fallback) {
            const queued = await this.pirateBaySendToKindle(fallback, opts);
            if (queued) this.bookDeliveryStatus = 'Queued in Books. Approve the import in Transfers before Kindle delivery.';
          }
        }
      } finally {
        this.bookDeliveryBusy = '';
      }
    },

    async sendSelectedBookToKobo(item = this.selectedBookOrFallback(), opts = {}) {
      this.bookDeliveryBusy = 'kobo';
      this.bookDeliveryStatus = 'Preparing Kobo delivery...';
      const resolved = await this.ensureBookDetailDownloadable(item);
      if (!resolved) {
        this.bookDeliveryBusy = '';
        return;
      }
      if (this.bookIsTorrentFallback(resolved)) {
        try {
          const queued = await this.pirateBaySendToKobo(resolved, opts);
          if (queued) this.bookDeliveryStatus = 'Queued in Books. It will deliver to Kobo after the ebook is imported.';
        } finally {
          this.bookDeliveryBusy = '';
        }
        return;
      }
      if (!this.bookIsDirectDownload(resolved)) {
        this.bookDeliveryBusy = '';
        this.bookDeliveryStatus = 'Kobo needs a direct ebook file. No direct source is available yet.';
        Alpine.store('app').toast('No direct ebook file is available to send to Kobo yet.', 'warn');
        return;
      }
      try {
        await this.sendToKobo(resolved, opts);
        this.bookDeliveryStatus = 'Kobo delivery requested.';
      } finally {
        this.bookDeliveryBusy = '';
      }
    },

    // ── Kindle (email delivery) ─────────────────────────────────────────
    async _loadKindleStatus() {
      const status = await API.kindleLinkGet().catch(() => ({}));
      const emails = Array.isArray(status.kindle_emails) ? status.kindle_emails : [];
      if (!emails.length && status.kindle_email) emails.push({ email: status.kindle_email });
      status.kindle_emails = emails;
      status.linked = emails.length > 0;
      this._kindleStatus = status;
      return status;
    },

    async _kindleStatusReady() {
      const status = await this._loadKindleStatus();
      if (!status.configured) {
        Alpine.store('app').toast('Send to Kindle not configured on the server', 'warn');
        return null;
      }
      if (!status.linked) {
        Alpine.store('app').toast('Link your Kindle address first', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return null;
      }
      return status;
    },

    kindleAccounts() {
      return Array.isArray(this._kindleStatus?.kindle_emails) ? this._kindleStatus.kindle_emails : [];
    },
    kindleAddressValue(acct) {
      return typeof acct === 'string' ? acct : (acct?.email || '');
    },
    startEditKindleAddress(acct) {
      const email = this.kindleAddressValue(acct);
      this.kindleEditEmail = email;
      this.kindleEmailDraft = email;
      this.kindleAddressStatus = `Editing ${email}`;
    },
    cancelEditKindleAddress() {
      this.kindleEditEmail = '';
      this.kindleEmailDraft = '';
      this.kindleAddressStatus = '';
    },
    async saveKindleDeliveryAddress() {
      const email = this.kindleEmailDraft.trim();
      if (!email) {
        this.kindleAddressStatus = 'Enter a Kindle address first.';
        return;
      }
      this.kindleAddressBusy = 'save';
      this.kindleAddressStatus = this.kindleEditEmail ? 'Updating Kindle address...' : 'Adding Kindle address...';
      try {
        if (this.kindleEditEmail && this.kindleEditEmail.toLowerCase() !== email.toLowerCase()) {
          await API.kindleLinkDel(this.kindleEditEmail);
        }
        const data = await API.kindleLinkSet(email);
        this._kindleStatus = {
          ...this._kindleStatus,
          ...data,
          kindle_emails: Array.isArray(data.kindle_emails) ? data.kindle_emails : [],
          linked: true,
        };
        this.kindleEditEmail = '';
        this.kindleEmailDraft = '';
        this.kindleAddressStatus = 'Kindle address saved.';
        this.bookDeliveryStatus = 'Kindle address saved. You can send the selected book now.';
        Alpine.store('app').toast('Kindle address saved', 'ok');
      } catch (e) {
        this.kindleAddressStatus = e.message || 'Could not save Kindle address.';
        Alpine.store('app').toast(this.kindleAddressStatus, 'bad');
      } finally {
        this.kindleAddressBusy = '';
      }
    },
    async removeKindleDeliveryAddress(acct) {
      const email = this.kindleAddressValue(acct);
      if (!email) return;
      this.kindleAddressBusy = email;
      this.kindleAddressStatus = `Removing ${email}...`;
      try {
        const data = await API.kindleLinkDel(email);
        this._kindleStatus = {
          ...this._kindleStatus,
          ...data,
          kindle_emails: Array.isArray(data.kindle_emails) ? data.kindle_emails : [],
          linked: Array.isArray(data.kindle_emails) && data.kindle_emails.length > 0,
        };
        if (this.kindleEditEmail === email) this.cancelEditKindleAddress();
        this.kindleAddressStatus = 'Kindle address removed.';
        Alpine.store('app').toast('Kindle address removed', 'ok');
      } catch (e) {
        this.kindleAddressStatus = e.message || 'Could not remove Kindle address.';
        Alpine.store('app').toast(this.kindleAddressStatus, 'bad');
      } finally {
        this.kindleAddressBusy = '';
      }
    },
    hasMultipleKindles() {
      return this.kindleAccounts().length > 1;
    },
    hasKindle() {
      return this.kindleAccounts().length > 0;
    },
    hasEReader() {
      return this.hasKindle() || this.hasKobo();
    },
    eReaderButtonLabel() {
      if (this.hasKindle() && this.hasKobo()) return 'Send to E-Reader';
      if (this.hasKobo()) return 'Send to Kobo';
      if (this.hasKindle()) return 'Send to Kindle';
      return 'Send to E-Reader';
    },
    async toggleEReaderDropdown(item) {
      const key = this.sendKey(item);
      if (this._dl[key] || this._dl[this.koboKey(item)]) return;
      await Promise.all([this._loadKindleStatus(), this._loadKoboStatus()]);
      if (!this.hasEReader()) {
        Alpine.store('app').toast('Set up Kindle or Kobo first', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },

    async toggleKindleDropdown(item) {
      const key = this.sendKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      if (this.kindleAccounts().length <= 1) {
        await this.sendSelectedBookToKindle(item, { kindle_email: this.kindleAccounts()[0]?.email || status.kindle_email || '' });
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },
    closeKindleDropdown(item) {
      const key = this.sendKey(item);
      if (!this._kindleDd[key]) return;
      const next = { ...this._kindleDd };
      delete next[key];
      this._kindleDd = next;
    },
    isKindleDropdownOpen(item) {
      return !!this._kindleDd[this.sendKey(item)];
    },

    async sendToKindle(item, opts = {}) {
      const key = `kindle:${this.dlKey(item)}`;
      if (this._dl[key]) return false;
      if (!await this._kindleStatusReady()) return false;
      const local = await this.findLibraryBook(item);
      const direct = this.bookIsDirectDownload(item);
      if (!local?.rel && !direct) {
        Alpine.store('app').toast('No local or direct ebook file is available', 'warn');
        return false;
      }
      const target = opts.send_all ? 'all linked Kindles' : (opts.kindle_email || this.kindleAccounts()[0]?.email || 'Kindle');
      this.bookDeliveryBusy = 'kindle';
      this.bookDeliveryStatus = `Sending ${item.title || 'book'} to ${target}...`;
      this._lastKindleFailure = null;
      this._dl = { ...this._dl, [key]: true };
      try {
        const delivery = local?.rel
          ? { library_rel: local.rel }
          : { source: item._src || item.source, download_url: item.download_url, extension: item.extension || 'epub' };
        const res = await API.bookSendToKindle(delivery, this.bookTitle(item), opts);
        const count = Array.isArray(res.kindle_emails) ? res.kindle_emails.length : 1;
        const failed = Array.isArray(res.failed) ? res.failed.length : 0;
        if (failed) {
          this.bookDeliveryStatus = `Kindle delivery partially completed: ${failed} failed.`;
          Alpine.store('app').toast(`Sent to ${count} Kindle account${count === 1 ? '' : 's'}; ${failed} failed`, 'warn', 6000);
        } else {
          // Library items carry name/filename, not title, so use the same
          // title we sent to the server and the address it actually used.
          const title = this.bookTitle(item) || item.title || item.name || 'book';
          const sentTo = res.kindle_email || (Array.isArray(res.kindle_emails) && res.kindle_emails[0]) || target;
          this.bookDeliveryStatus = count > 1 ? `Sent to ${count} Kindle addresses.` : `Sent to ${sentTo}.`;
          Alpine.store('app').toast(count > 1 ? `Sent “${title}” to ${count} Kindles` : `Sent “${title}” to ${sentTo}`, 'ok', 5000);
        }
        await this._loadRecentlyAdded().catch(() => {});
        return failed === 0;
      } catch (e) {
        this._lastKindleFailure = {
          providerUnavailable: Boolean(e?.status === 502 && /oceanofpdf|project gutenberg|prepare this book/i.test(e?.message || '')),
          message: e?.message || 'Kindle delivery failed.',
        };
        this.bookDeliveryStatus = e.message || 'Kindle delivery failed.';
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.bookDeliveryBusy = '';
        this.closeKindleDropdown(item);
      }
    },

    sendKey(item) {
      return `kindle:${this.dlKey(item)}`;
    },

    // ── Kobo (browser receiver delivery) ────────────────────────────────
    async _loadKoboStatus() {
      const status = await API.koboDevices().catch(() => ({ devices: [] }));
      status.devices = Array.isArray(status.devices) ? status.devices : [];
      this._koboStatus = status;
      return status;
    },
    koboDevices() {
      return Array.isArray(this._koboStatus?.devices) ? this._koboStatus.devices : [];
    },
    onlineKoboDevices() {
      return this.koboDevices().filter(d => d.online);
    },
    hasKobo() {
      return this.koboDevices().length > 0;
    },
    hasMultipleKobos() {
      return this.koboDevices().length > 1;
    },
    koboLabel(d) {
      return `${d.label || 'Kobo'}${d.online ? '' : ' (offline)'}`;
    },

    async _koboReady() {
      const status = await this._loadKoboStatus();
      if (!status.devices.length) {
        Alpine.store('app').toast('Pair a Kobo in Settings before sending books', 'info');
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return null;
      }
      return status;
    },

    koboKey(item) {
      return `kobo:${this.dlKey(item)}`;
    },
    isKoboDropdownOpen(item) {
      return !!this._koboDd[this.koboKey(item)];
    },
    closeKoboDropdown(item) {
      const key = this.koboKey(item);
      if (!this._koboDd[key]) return;
      const next = { ...this._koboDd };
      delete next[key];
      this._koboDd = next;
    },

    async toggleKoboDropdown(item) {
      const key = this.koboKey(item);
      if (this._dl[key]) return;
      const status = await this._koboReady();
      if (!status) return;
      if (this.koboDevices().length === 1 && !status.public_enabled) {
        await this.sendToKobo(item, { device_id: this.koboDevices()[0]?.id || '' });
        return;
      }
      this._koboDd = { ...this._koboDd, [key]: !this._koboDd[key] };
    },

    _koboToast(res) {
      const delivered = Array.isArray(res.delivered) ? res.delivered : [];
      const failed = Array.isArray(res.failed) ? res.failed : [];
      const ready = delivered.filter(d => d.state === 'ready').length;
      const waiting = delivered.filter(d => d.state === 'waiting').length;
      let msg = [];
      if (ready) msg.push(`${ready} ready on Kobo`);
      if (waiting) msg.push(`${waiting} waiting for receiver`);
      if (failed.length) msg.push(`${failed.length} failed`);
      const tone = failed.length ? 'warn' : (waiting && !ready ? 'info' : 'ok');
      Alpine.store('app').toast(msg.join(' · ') || 'Sent to Kobo', tone, 6000);
    },

    async sendToKobo(item, opts = {}) {
      const key = `kobo:${this.dlKey(item)}`;
      if (this._dl[key]) return;
      if (!await this._koboReady()) return;
      if (!this.bookIsDirectDownload(item)) {
        Alpine.store('app').toast('Choose a direct-download edition first', 'warn');
        return;
      }
      const target = opts.device_id ? (this.koboDevices().find(d => d.id === opts.device_id)?.label || 'Kobo') : 'Kobo';
      this.bookDeliveryBusy = 'kobo';
      this.bookDeliveryStatus = `Sending ${item.title || 'book'} to ${target}...`;
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKobo(savedPath, item.title, opts);
        this.bookDeliveryStatus = 'Kobo delivery requested.';
        this._koboToast(res);
        await this._loadRecentlyAdded().catch(() => {});
      } catch (e) {
        this.bookDeliveryStatus = e.message || 'Kobo delivery failed.';
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.bookDeliveryBusy = '';
        this.closeKoboDropdown(item);
      }
    },

    async createKoboFriendLink(item) {
      const key = `kobo-friend:${this.dlKey(item)}`;
      if (this._dl[key]) return;
      const status = await this._loadKoboStatus();
      if (!status.public_enabled) {
        Alpine.store('app').toast(status.remote_message || 'Remote Kobo delivery is not configured', 'warn', 7000);
        Alpine.store('app').pendingSettingsSection = 'ereaders';
        Alpine.store('app').showTab('settings');
        return;
      }
      if (!this.bookIsDirectDownload(item)) {
        Alpine.store('app').toast('Create a friend link after the book is downloaded', 'warn');
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKoboFriend(savedPath, item.title, {});
        if (res.friend) {
          this.friendTransfers = [{ ...res.friend, book_title: item.title }, ...this.friendTransfers].slice(0, 5);
          Alpine.store('app').toast('Kobo friend link created', 'ok', 6000);
        }
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad', 7000);
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKoboDropdown(item);
      }
    },
    async copyFriendLink(friend) {
      try {
        await navigator.clipboard.writeText(friend.url || '');
        Alpine.store('app').toast('Kobo link copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy link', 'warn');
      }
    },
    async copyFriendInstructions(friend) {
      try {
        await navigator.clipboard.writeText(friend.instructions || friend.url || '');
        Alpine.store('app').toast('Kobo instructions copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy instructions', 'warn');
      }
    },
    async revokeFriendLink(friend) {
      try {
        const res = await API.koboFriendRevoke(friend.id);
        this.friendTransfers = this.friendTransfers.map(f => f.id === friend.id ? { ...f, ...res, state: 'revoked' } : f);
        Alpine.store('app').toast('Kobo link revoked', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      }
    },

    async _ensureDownloaded(item) {
      if (item._savedPath) return item._savedPath;
      let dl;
      try {
        dl = await API.booksDownload(this.bookDownloadBody(item));
      } catch (e) {
        if (e?.status === 502 || e?.code === 'PROVIDER_UNAVAILABLE') {
          this.bookDeliveryStatus = `${this.sourceLabel(item)} could not provide that file. Try another edition or the torrent fallback.`;
        }
        throw e;
      }
      item._savedPath = dl.path;
      return dl.path;
    },

    // ── PirateBay queue + auto-deliver ──────────────────────────────────
    bookTorrentQueueOptions(item = {}) {
      const libraryTitle = item.mediaTitle || item.media_title || this.bookTitle(this.selectedBook || item) || item.title;
      const alternatives = (this.results || [])
        .filter(row => row?.magnet && row.magnet !== item.magnet && this.isEbookLikeTitle(row.title || row.torrentTitle || ''))
        .sort((a, b) => Number(b.seeders || 0) - Number(a.seeders || 0))
        .slice(0, 4)
        .map(row => ({ magnet: row.magnet, title: row.title || row.torrentTitle || '', source: row.source || row._src || '', seeders: Number(row.seeders || 0) }));
      return {
        libraryTitle,
        book_auto_import: true,
        workflow_owner: 'books',
        media_title: libraryTitle,
        media_author: item.author || this.bookAuthor(this.selectedBook || item),
        media_year: item.year || '',
        media_cover_url: this.bookRealCoverUrl(this.selectedBook || item) || this.bookRealCoverUrl(item) || '',
        fallback_candidates: alternatives,
      };
    },

    async queueTorrent(item) {
      const key = item.info_hash || item.magnet || item.title;
      if (this._dl[key]) return;
      const local = await this.findLibraryBook(item);
      if (local?.rel) {
        this.bookLibraryItem = local;
        Alpine.store('app').toast('This book is already in your library', 'info');
        return { success: true, already_in_library: true, library_rel: local.rel };
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const options = this.bookTorrentQueueOptions(item);
        const libraryTitle = options.libraryTitle;
        const result = await API.torrentDownload(item.magnet, libraryTitle, 'ebooks', {
          ...options,
          libraryTitle: undefined,
        });
        Alpine.store('app').toast(`Book download started: ${libraryTitle}. PiMedia will verify and import it automatically.`, 'ok', 6500);
        await Alpine.store('queue').poll();
        this.syncBookDownloadState();
        return result;
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
        return null;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    async findPirateBayBook(item) {
      const q = this.bookSearchQuery(item);
      if (!q) return null;
      try {
        const data = await API.torrentSearch(q, 'piratebay', 'ebooks', 8);
        const rows = (data.results || [])
          .map(row => ({ ...row, _src: 'piratebay' }))
          .filter(row => row.magnet && this.isEbookLikeTitle(row.title))
          .sort((a, b) => Number(b.seeders || 0) - Number(a.seeders || 0));
        if (rows.length) this.results = rows;
        return rows[0] || null;
      } catch {
        return null;
      }
    },

    isEbookLikeTitle(title) {
      const t = (title || '').toLowerCase();
      const videoHints = ['1080p','720p','480p','2160p','bluray','blu-ray','webrip','web-dl','webdl','hdrip','x264','x265','h264','h265','hevc','xvid','divx','dvdrip','.mkv','.mp4','.avi','remux','brrip'];
      if (videoHints.some(h => t.includes(h))) return false;
      const audioHints = ['flac','320kbps','mp3 album','discography'];
      if (audioHints.some(h => t.includes(h))) return false;
      return true;
    },

    // PirateBay → Kindle (queue + auto-send when complete)
    async togglePirateBayKindleDropdown(item) {
      const key = this.pbKindleKey(item);
      if (this._dl[key]) return;
      const status = await this._kindleStatusReady();
      if (!status) return;
      if (this.kindleAccounts().length <= 1) {
        await this.pirateBaySendToKindle(item, { kindle_email: this.kindleAccounts()[0]?.email || status.kindle_email || '' });
        return;
      }
      this._kindleDd = { ...this._kindleDd, [key]: !this._kindleDd[key] };
    },
    async pirateBaySendToKindle(item, opts = {}) {
      const key = this.pbKindleKey(item);
      if (this._dl[key]) return false;
      if (!await this._kindleStatusReady()) return false;
      const local = await this.findLibraryBook(item);
      if (local?.rel) return this.sendToKindle(local, opts);
      this._dl = { ...this._dl, [key]: true };
      try {
        const options = this.bookTorrentQueueOptions(item);
        await API.torrentDownload(item.magnet, options.libraryTitle, 'ebooks', {
          ...options,
          libraryTitle: undefined,
          kindle_send: true,
          ...opts,
        });
        Alpine.store('app').toast('Queued in Books — PiMedia will verify, import, and send it to Kindle automatically', 'ok', 6000);
        await Alpine.store('queue').poll();
        this.syncBookDownloadState();
        return true;
      } catch (e) {
        this.bookDeliveryStatus = e.message || 'Could not queue Kindle delivery.';
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKindleDropdown(item);
      }
    },
    pbKindleKey(item) {
      return `kindle:${item.info_hash || item.magnet || item.title}`;
    },

    // PirateBay → Kobo (queue + auto-deliver to receiver when complete)
    async togglePirateBayKoboDropdown(item) {
      const key = this.pbKoboKey(item);
      if (this._dl[key]) return;
      const status = await this._koboReady();
      if (!status) return;
      if (this.koboDevices().length <= 1) {
        await this.pirateBaySendToKobo(item, { device_id: this.koboDevices()[0]?.id || '' });
        return;
      }
      this._koboDd = { ...this._koboDd, [key]: !this._koboDd[key] };
    },
    async pirateBaySendToKobo(item, opts = {}) {
      const key = this.pbKoboKey(item);
      if (this._dl[key]) return false;
      if (!await this._koboReady()) return false;
      const ids = opts.send_all ? this.onlineKoboDevices().map(d => d.id) : (opts.device_id ? [opts.device_id] : [this.koboDevices()[0]?.id]);
      if (!ids.filter(Boolean).length) {
        Alpine.store('app').toast('No online Kobo receivers. Open the receiver page on your Kobo and try again.', 'warn', 6000);
        return false;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const options = this.bookTorrentQueueOptions(item);
        await API.torrentDownload(item.magnet, options.libraryTitle, 'ebooks', {
          ...options,
          libraryTitle: undefined,
          kobo_device_ids: ids.filter(Boolean),
        });
        Alpine.store('app').toast('Queued in Books — PiMedia will verify, import, and send it to Kobo automatically', 'ok', 6000);
        await Alpine.store('queue').poll();
        this.syncBookDownloadState();
        return true;
      } catch (e) {
        this.bookDeliveryStatus = e.message || 'Could not queue Kobo delivery.';
        Alpine.store('app').toast(e.message, 'bad');
        return false;
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
        this.closeKoboDropdown(item);
      }
    },
    pbKoboKey(item) {
      return `kobo:${item.info_hash || item.magnet || item.title}`;
    },

    dlKey(item) {
      return item.info_hash || item.magnet || item.download_url || item.source_url || item.title;
    },

    extColor(ext) {
      const map = { epub: 'ok', pdf: 'info', mobi: 'warn', azw3: 'ok', djvu: 'warn', fb2: '' };
      return map[(ext || '').toLowerCase()] || '';
    },

    fmtSize: fmtBytes,
  };
}
