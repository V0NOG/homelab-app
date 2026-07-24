function mangaCinemaView() {
  const view = mangaView();
  const baseSetSection = view.setSection;
  const baseSetReaderMode = view.setReaderMode;
  const baseSetReaderScale = view.setReaderScale;
  const baseBackToChapterList = view.backToChapterList;
  return {
    ...view,
    section: 'dashboard',
	    readerMode: ['scroll', 'paged'].includes(localStorage.getItem('hl_manga_reader_mode')) ? localStorage.getItem('hl_manga_reader_mode') : 'scroll',
	    readerWide: localStorage.getItem('hl_manga_cinema_reader_wide') === '1',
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

	    async lazyInit() {
      this.restoreReaderPrefs();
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
      await this.initOffline();
      if (Alpine.store('app')?.offlineMode) {
        this.section = 'offline';
      } else {
        await Promise.allSettled([this.loadSources(), this.loadLibrary()]);
        this.loadRecommendations();
      }
    },

    setSection(section) {
      const next = ['dashboard', 'results', 'detail', 'library', 'offline', 'reader'].includes(section) ? section : 'dashboard';
      if (next !== this.section && !this._suppressSectionHistory) {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      baseSetSection.call(this, next);
      if (next === 'offline') this.loadOfflineItems();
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

    handleMangaCinemaBack(event) {
      if (Alpine.store('app')?.activeTab !== 'manga_cinema') return;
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
        this.setSection('offline');
        return;
      }
      return baseBackToChapterList.call(this);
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

	    async openSeries(item, refresh = false) {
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
	      this.setSection('detail');
      if (!source || !sourceId) {
        this.detailStatus = 'This result does not include a readable manga source.';
        this.detailLoading = false;
        return;
      }
	      if (stored && !refresh) {
	        this.detailLoading = false;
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
	      const q = String(query || '').trim();
	      this.recommendationQuery = q;
	      this.recommendationSeedOpen = false;
	      const cacheKey = `hl_manga_cinema_recommendations_v1:${q.toLowerCase() || 'default'}:${this.enabledSearchSources()}`;
	      if (!refresh) {
	        try {
	          const cached = JSON.parse(localStorage.getItem(cacheKey) || 'null');
	          if (cached?.items?.length && Date.now() - Number(cached.ts || 0) < 1000 * 60 * 20) {
	            this.recommendations = cached.items;
	            this.recommendationStatus = `${cached.items.length} cached recommendation${cached.items.length === 1 ? '' : 's'}`;
	            this._recommendationsLoaded = true;
	            Alpine.nextTick(() => this.mangaCinemaUpdateCarousel('#mangaCinemaRecommendations'));
	          }
	        } catch {}
	      }
	      this.recommendationsLoading = true;
	      this.recommendationStatus = q ? `Finding manga like ${q}...` : (this.recommendations.length ? this.recommendationStatus : 'Loading recommendations...');
	      try {
	        const data = await API.mangaRecommendations(24, q, this.enabledSearchSources());
	        this.recommendations = data.items || [];
	        try { localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), items: this.recommendations })); } catch {}
	        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
	        this.recommendationStatus = this.recommendations.length
	          ? `${this.recommendations.length} recommendation${this.recommendations.length === 1 ? '' : 's'}${q ? ` for ${q}` : ''}${errors ? ` · ${errors}` : ''}`
	          : (errors || (q ? `No recommendations found for ${q}` : 'No recommendations yet'));
	        this._recommendationsLoaded = true;
	      } catch (e) {
	        this.recommendationStatus = e.message || 'Recommendations unavailable';
	        this.status = this.status || this.recommendationStatus;
	      } finally {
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
	        const item = this.recommendations[index];
	        if (item) this.openCinemaRecommendation(item);
	      }
	    },

	    mangaCinemaCardClick(event, item) {
	      if (Date.now() < this._mangaCinemaSuppressUntil) {
	        event.preventDefault?.();
	        return;
	      }
	      this.openCinemaRecommendation(item);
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

    readerPageSrc(page) {
      return page?.offline_url || this.pageSrc(page);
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
      const key = this.chapterCacheKey(chapter);
      this.readerOpen = true;
      this.readerLoading = true;
      this.readerChapter = chapter;
      this._readerReturnSection = opts.returnSection || (this.section === 'reader' ? this._readerReturnSection : this.section) || 'library';
	      this.readerOrigin = opts.origin || (this.section === 'reader' ? this.readerOrigin : 'search');
      this.selectedReaderChapterId = chapter.id || `${chapter.source}:${chapter.source_id}`;
      this.readerPageIndex = 0;
      this.readerStatus = `Loading chapter ${chapter.chapter || ''} from ${this.sourceLabel(chapter.source)}...`;
      this.setSection('reader');
      this.resetReaderScroll('auto');

      const cachedPages = this._chapterPageCache[key];
      if (cachedPages?.length) {
        if (loadSeq !== this._readerLoadSeq) return;
        this.readerPages = cachedPages;
        this.warmReaderPages(cachedPages);
        this.readerStatus = `${cachedPages.length} cached pages loaded`;
        this.readerLoading = false;
        this.recordRead(chapter).catch(() => {});
        this.resetReaderScroll('auto');
        return;
      }

      const offlineRecord = await window.PiMediaOffline?.getMangaChapter?.(chapter.source, chapter.source_id).catch(() => null);
      if (loadSeq !== this._readerLoadSeq) return;
      if (offlineRecord) {
        await this.openOfflineRecord(offlineRecord, { loadSeq });
        this._chapterPageCache = { ...this._chapterPageCache, [key]: this.readerPages };
        return;
      }

      this.readerPages = [];
      try {
        const data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
        if (loadSeq !== this._readerLoadSeq) return;
        const pages = (data.pages || []).map(page => ({ ...page, offline_url: this.pageSrc(page) }));
        this.readerPages = pages;
        this.warmReaderPages(pages);
        this._chapterPageCache = { ...this._chapterPageCache, [key]: pages };
        this.readerStatus = pages.length
          ? `${pages.length} page${pages.length === 1 ? '' : 's'} loaded`
          : 'This source did not return readable pages for this chapter';
        this.recordRead(chapter).catch(() => {});
        this.resetReaderScroll('auto');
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
	      await this.openSeries(this.readableSeriesForLibraryItem(item));
	      const chapter = this.latestChapterForLibraryItem(item);
	      if (chapter) {
	        Alpine.store('app')?.toast?.(`Opening chapter ${chapter.chapter || item.latest_chapter || ''}`, 'ok');
	        await this.openChapter(chapter, { returnSection: 'library' });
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

    toggleReaderWide() {
      this.readerWide = !this.readerWide;
      try { localStorage.setItem('hl_manga_cinema_reader_wide', this.readerWide ? '1' : '0'); } catch {}
    },

    persistChapterOrder() {
      try { localStorage.setItem('hl_manga_chapter_order', this.chapterOrder); } catch {}
    },

    setReaderMode(mode) {
      baseSetReaderMode.call(this, mode);
      if (this.readerMode === 'scroll') this.warmReaderPages();
    },

    setReaderScale(value) {
      baseSetReaderScale.call(this, value);
    },

    prevMangaPage() {
      return this.prevReaderStep();
    },

    nextMangaPage() {
      return this.nextReaderStep();
    },

    readerWideLabel() {
      return this.readerWide ? 'Show queue' : 'Full width reader';
    },

    mangaReaderScaleLabel() {
      return `${this.readerScale}%`;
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

    handleCinemaReaderImageClick(event) {
      if (!this.readerOpen || this.readerLoading) return;
      const rect = event.currentTarget?.getBoundingClientRect?.();
      if (!rect?.width) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      if (ratio < 0.5) this.prevMangaChapter();
      else this.nextMangaChapter();
    },

    handleCinemaReaderKey(event) {
      if (Alpine.store('app')?.activeTab !== 'manga_cinema' || this.section !== 'reader' || !this.readerOpen || this.readerLoading) return;
      const tag = (event.target?.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select', 'button'].includes(tag) || event.target?.isContentEditable || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.prevMangaChapter();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.nextMangaChapter();
      }
    },

    readerStyle() {
      const base = this.readerWide ? 1160 : 980;
      const pageMax = Math.max(180, Math.round(base * (this.readerScale / 100)));
      const shellHeight = 'calc(100dvh - var(--migration-topbar-h, var(--topbar-h, 64px)) - env(safe-area-inset-top, 0px))';
      return `--manga-page-current-max:${pageMax}px;--manga-reader-shell-h:${shellHeight};`;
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
