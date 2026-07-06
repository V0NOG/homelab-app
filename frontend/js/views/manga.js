function mangaView() {
  return {
    section: 'dashboard',
    query: '',
    results: [],
    resultFilter: '',
    library: [],
    history: [],
    recentUpdates: [],
    recommendations: [],
    recommendationsLoading: false,
    sources: [],
    selectedSources: {},
    selected: null,
    chapters: [],
    chapterStatus: null,
    chapterFilter: '',
    readerChapterFilter: '',
    selectedReaderChapterId: '',
    loading: false,
    detailLoading: false,
    libraryLoading: false,
    sourceLoading: false,
    status: '',
    detailStatus: '',
    checkStatus: '',
    progressDraft: {},
    readerOpen: false,
    readerLoading: false,
    readerChapter: null,
    readerPages: [],
    readerStatus: '',
    readerMode: 'scroll',
    readerLayout: 'balanced',
    readerScale: 100,
    readerPageIndex: 0,

    async init() {
      this.restoreSection();
      this.restoreReaderPrefs();
      await Promise.all([this.loadSources(), this.loadLibrary()]);
      this.loadRecommendations();
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
      }
      if (!this._readerKeysBound) {
        this._readerKeysBound = true;
        window.addEventListener('keydown', (event) => this.handleReaderKey(event));
      }
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'manga') return;
      this.setSection('search');
      this.query = detail.query || '';
      Alpine.store('app').focusHelperTarget('[data-main-search]');
    },

    setSection(name) {
      this.section = ['dashboard', 'search', 'reader', 'library', 'sources'].includes(name) ? name : 'dashboard';
      try { localStorage.setItem('hl_manga_section', this.section); } catch {}
      if (this.section === 'library') this.loadLibrary();
      if (this.section === 'sources') this.loadSources();
    },

    restoreSection() {
      try {
        const saved = localStorage.getItem('hl_manga_section') || '';
        if (['dashboard', 'search', 'reader', 'library', 'sources'].includes(saved)) {
          this.section = saved;
        }
      } catch {}
    },

    sourceLabel(key) {
      return (this.sources.find(s => s.key === key)?.label) || key;
    },

    sourceTone(key) {
      if (key === 'mgeko') return 'type-book';
      if (key === 'asurascans') return 'type-video';
      if (key === 'comick') return 'type-music';
      return key === 'hivetoons' ? 'type-video' : 'type-torrent';
    },

    async loadSources() {
      this.sourceLoading = true;
      try {
        const data = await API.mangaSources();
        this.sources = data.sources || [];
        const next = {};
        this.sources.forEach(src => { next[src.key] = !!src.enabled; });
        this.selectedSources = next;
      } catch (e) {
        this.status = e.message || 'Source settings unavailable';
      } finally {
        this.sourceLoading = false;
      }
    },

    async saveSources() {
      const rows = this.sources.map((src, idx) => ({
        source: src.key,
        enabled: !!src.enabled,
        priority: Number(src.priority || ((idx + 1) * 10)),
      }));
      try {
        const data = await API.mangaSourcesSave(rows);
        this.sources = data.sources || this.sources;
        Alpine.store('app').toast('Manga source priorities saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save sources', 'bad');
      }
    },

    enabledSearchSources() {
      return Object.entries(this.selectedSources)
        .filter(([, enabled]) => enabled)
        .map(([key]) => key)
        .join(',');
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching sources...';
      this.results = [];
      this.resultFilter = '';
      this.setSection('search');
      try {
        const data = await API.mangaSearch(q, this.enabledSearchSources(), 30);
        this.results = data.results || [];
        const errors = (data.errors || []).map(e => `${this.sourceLabel(e.source)}: ${e.message}`).join(' · ');
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length === 1 ? '' : 's'}${data.raw_count ? ` · ${data.raw_count} source matches` : ''}${errors ? ` · ${errors}` : ''}`
          : (errors || 'No results found');
      } catch (e) {
        this.status = 'Error: ' + (e.message || 'Search failed');
        Alpine.store('app').toast(e.message || 'Manga search failed', 'bad');
      } finally {
        this.loading = false;
      }
    },

    async openSeries(item, refresh = false) {
      if (!item) return;
      this.detailLoading = true;
      this.detailStatus = 'Loading series...';
      this.chapterStatus = null;
      this.closeReader();
      this.setSection('search');
      try {
        const data = await API.mangaSeries(item.source, item.source_id, refresh);
        this.selected = data;
        this.chapters = data.chapters || [];
        this.chapterStatus = data.chapter_status || data.chapterStatus || null;
        this.chapterFilter = '';
        this.readerChapterFilter = '';
        const range = this.chapterStatus?.min_chapter && this.chapterStatus?.max_chapter
          ? ` · Ch. ${this.chapterStatus.min_chapter}-${this.chapterStatus.max_chapter}`
          : '';
        this.detailStatus = this.chapters.length
          ? `${this.chapters.length} chapter${this.chapters.length === 1 ? '' : 's'} from ${this.sourceLabel(item.source)}${range}`
          : 'No chapters returned by this source';
      } catch (e) {
        this.detailStatus = e.message || 'Series detail unavailable';
        Alpine.store('app').toast(this.detailStatus, 'bad');
      } finally {
        this.detailLoading = false;
      }
    },

    async follow(item = this.selected) {
      if (!item) return;
      try {
        const data = await API.mangaFollow({
          source: item.source,
          source_id: item.source_id,
          title: item.title,
          cover_url: item.cover_url || item.coverUrl || '',
          latest_chapter: item.latest_chapter || '',
        });
        await this.loadLibrary();
        Alpine.store('app').toast(`Following ${data.item?.title || item.title}`, 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not follow series', 'bad');
      }
    },

    async loadLibrary() {
      this.libraryLoading = true;
      try {
        const data = await API.mangaLibrary();
        this.library = data.items || [];
        this.recentUpdates = data.recent_updates || [];
        this.history = data.history || [];
        this.library.forEach(item => {
          this.progressDraft[item.id] = item.current_chapter || '';
        });
      } catch (e) {
        this.checkStatus = e.message || 'Library unavailable';
      } finally {
        this.libraryLoading = false;
      }
    },

    async loadRecommendations() {
      this.recommendationsLoading = true;
      try {
        const data = await API.mangaRecommendations(16);
        this.recommendations = data.items || [];
      } catch (e) {
        this.status = this.status || (e.message || 'Recommendations unavailable');
      } finally {
        this.recommendationsLoading = false;
      }
    },

    async unfollow(item) {
      try {
        await API.mangaUnfollow(item.id);
        this.library = this.library.filter(row => row.id !== item.id);
        Alpine.store('app').toast('Removed from library', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove series', 'bad');
      }
    },

    async saveProgress(item) {
      const current = this.progressDraft[item.id] || '';
      try {
        const data = await API.mangaProgress(item.id, { current_chapter: current, status: item.status || 'following' });
        this.library = this.library.map(row => row.id === item.id ? data.item : row);
        Alpine.store('app').toast('Progress saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save progress', 'bad');
      }
    },

    async recordRead(chapter) {
      if (!this.selected || !chapter) return;
      try {
        const data = await API.mangaRecordHistory(this.selected, chapter, this.readerPageIndex || 0);
        const historyItem = data.item;
        if (historyItem?.id) {
          this.history = [historyItem, ...this.history.filter(row => !(row.source === historyItem.source && row.series_source_id === historyItem.series_source_id))].slice(0, 30);
        }
        const chapterNumber = chapter.chapter || '';
        this.library = this.library.map(row => {
          if (row.source !== chapter.source || row.source_id !== chapter.series_source_id) return row;
          return {
            ...row,
            current_chapter: chapterNumber,
            last_read_chapter: chapterNumber,
            last_read_chapter_id: chapter.source_id,
            last_read_chapter_title: chapter.title || '',
            last_read_at: Math.floor(Date.now() / 1000),
          };
        });
      } catch (e) {
        console.warn('Could not record manga read history', e);
      }
    },

    async checkItem(item) {
      this.checkStatus = `Checking ${item.title}...`;
      try {
        const data = await API.mangaCheckItem(item.id);
        await this.loadLibrary();
        const latest = data.latest?.latest_chapter || data.item?.latest_chapter || '';
        this.checkStatus = latest ? `Latest chapter: ${latest} on ${this.sourceLabel(data.latest?.source || data.item?.latest_source)}` : 'No new chapter found';
      } catch (e) {
        this.checkStatus = e.message || 'Update check failed';
        Alpine.store('app').toast(this.checkStatus, 'bad');
      }
    },

    async checkAll() {
      this.checkStatus = 'Checking followed series...';
      try {
        const data = await API.mangaCheckUpdates();
        await this.loadLibrary();
        this.checkStatus = `Checked ${data.count || 0} followed series`;
      } catch (e) {
        this.checkStatus = e.message || 'Bulk update check failed';
        Alpine.store('app').toast(this.checkStatus, 'bad');
      }
    },

    hasUpdate(item) {
      const latest = Number.parseFloat(item.latest_chapter || '0');
      const current = Number.parseFloat(item.current_chapter || '0');
      return latest > current;
    },

    metaLine(item) {
      return [
        (item.authors || []).join(', '),
        item.status,
        item.original_language,
        item.latest_chapter ? `Ch. ${item.latest_chapter}` : '',
        item.source_count > 1 ? `${item.source_count} sources` : '',
      ].filter(Boolean).join(' · ');
    },

    sourceSummary(item) {
      const rows = item?.available_sources || [];
      if (!rows.length) return this.sourceLabel(item?.source || '');
      return rows
        .map(row => `${this.sourceLabel(row.source)}${row.latest_chapter ? ` ${row.latest_chapter}` : ''}`)
        .join(' · ');
    },

    libraryMeta(item) {
      const latest = item.latest_chapter ? `Latest ${item.latest_chapter}` : 'Not checked';
      const current = item.current_chapter ? `Reading ${item.current_chapter}` : 'Unread';
      return [current, latest, this.sourceLabel(item.latest_source || item.source)].filter(Boolean).join(' · ');
    },

    historyMeta(item) {
      const chapter = item.chapter ? `Chapter ${item.chapter}` : 'Chapter';
      const title = item.chapter_title ? ` · ${item.chapter_title}` : '';
      return `${chapter}${title} · ${this.sourceLabel(item.source)}`;
    },

    cover(item) {
      const candidates = [
        item?.cover_url,
        item?.coverUrl,
        ...(item?.available_sources || []).map(src => src.cover_url || src.coverUrl || ''),
      ];
      return candidates.find(url => {
        const lowered = String(url || '').toLowerCase();
        return url && !lowered.includes('default-placeholder') && !lowered.includes('/placeholder');
      }) || '';
    },

    coverSrc(item) {
      const url = this.cover(item);
      if (!url) return '';
      try {
        const parsed = new URL(url, location.origin);
        if (parsed.origin === location.origin) return parsed.href;
        return `/api/v1/manga/image?url=${encodeURIComponent(parsed.href)}`;
      } catch {
        return url;
      }
    },

    filterText(row) {
      return [
        row?.title,
        row?.description,
        row?.chapter,
        row?.source,
        ...(row?.aliases || []),
        ...(row?.tags || []),
        ...((row?.available_sources || []).map(src => src.title || src.source)),
      ].filter(Boolean).join(' ').toLowerCase();
    },

    filteredResults() {
      const q = this.resultFilter.trim().toLowerCase();
      if (!q) return this.results;
      return this.results.filter(row => this.filterText(row).includes(q));
    },

    filteredChapters() {
      const q = this.chapterFilter.trim().toLowerCase();
      if (!q) return this.chapters;
      return this.chapters.filter(row => this.filterText(row).includes(q));
    },

    filteredReaderChapters() {
      const q = this.readerChapterFilter.trim().toLowerCase();
      if (!q) return this.chapters;
      return this.chapters.filter(row => this.filterText(row).includes(q));
    },

    chapterNumber(value) {
      const match = String(value || '').trim().match(/(\d+(?:\.\d+)?)/);
      const n = match ? Number.parseFloat(match[1]) : Number.NaN;
      return Number.isFinite(n) ? n : null;
    },

    chapterIdentity(chapter) {
      return chapter ? (chapter.id || `${chapter.source}:${chapter.source_id}`) : '';
    },

    nextChapterAfter(chapter) {
      if (!chapter) return null;
      const current = this.chapterNumber(chapter.chapter);
      if (current === null) return null;
      const later = this.chapters
        .filter(row => row.source === chapter.source && this.chapterNumber(row.chapter) !== null && this.chapterNumber(row.chapter) > current)
        .sort((a, b) => this.chapterNumber(a.chapter) - this.chapterNumber(b.chapter));
      return later[0] || null;
    },

    firstReadableChapter() {
      if (!this.chapters.length) return null;
      const numeric = this.chapters
        .filter(row => this.chapterNumber(row.chapter) !== null)
        .sort((a, b) => this.chapterNumber(a.chapter) - this.chapterNumber(b.chapter));
      return numeric[0] || this.chapters[this.chapters.length - 1] || null;
    },

    chapterForProgress(item) {
      if (!this.chapters.length) return null;
      const lastId = item?.last_read_chapter_id || '';
      const byHistory = lastId ? this.chapters.find(row => row.source_id === lastId || this.chapterIdentity(row) === lastId) : null;
      if (byHistory) return byHistory;
      const current = this.chapterNumber(item?.current_chapter);
      if (current !== null) {
        const exact = this.chapters.find(row => this.chapterNumber(row.chapter) === current);
        if (exact) return exact;
        const closest = this.chapters
          .filter(row => this.chapterNumber(row.chapter) !== null && this.chapterNumber(row.chapter) <= current)
          .sort((a, b) => this.chapterNumber(b.chapter) - this.chapterNumber(a.chapter))[0];
        if (closest) return closest;
      }
      return this.firstReadableChapter();
    },

    continueLabel(item) {
      const chapter = item?.last_read_chapter || item?.current_chapter || '';
      return chapter ? `Continue · Ch. ${chapter}` : 'Start';
    },

    selectedContinueLabel() {
      return this.continueLabel(this.libraryItemForSeries(this.selected) || this.selected);
    },

    chapterStatusLine() {
      if (!this.chapterStatus?.has_gap) return '';
      const ranges = (this.chapterStatus.missing_ranges || []).join(', ');
      if (!ranges) return 'This source may be missing chapters in its listing.';
      return `This source appears to be missing chapters ${ranges}. Refresh tried to load the full listing; if they remain missing, the provider is not exposing them.`;
    },

    libraryItemForSeries(series = this.selected) {
      if (!series) return null;
      return this.library.find(row => row.source === series.source && row.source_id === series.source_id) || null;
    },

    async openLibraryDetails(item) {
      await this.openSeries(item);
    },

    async openLibraryContinue(item) {
      if (!item) return;
      await this.openSeries(item);
      const chapter = this.chapterForProgress(this.libraryItemForSeries(item) || item);
      if (chapter) {
        await this.openChapter(chapter);
      } else {
        Alpine.store('app').toast('No readable chapters found for this series yet', 'bad');
      }
    },

    async openSelectedContinue() {
      if (!this.selected) return;
      const item = this.libraryItemForSeries(this.selected) || this.selected;
      const chapter = this.chapterForProgress(item);
      if (chapter) await this.openChapter(chapter);
    },

    async openHistory(item) {
      if (!item) return;
      await this.openSeries({
        source: item.source,
        source_id: item.series_source_id,
        title: item.series_title,
        cover_url: item.cover_url,
      });
      const chapter = this.chapters.find(row => row.source_id === item.chapter_source_id) || this.chapterForProgress({ ...item, current_chapter: item.chapter });
      if (chapter) await this.openChapter(chapter);
    },

    async openChapter(chapter) {
      if (!chapter) return;
      this.readerOpen = true;
      this.readerLoading = true;
      this.readerChapter = chapter;
      this.selectedReaderChapterId = chapter.id || `${chapter.source}:${chapter.source_id}`;
      this.readerPages = [];
      this.readerPageIndex = 0;
      this.readerStatus = `Loading chapter ${chapter.chapter || ''} from ${this.sourceLabel(chapter.source)}...`;
      this.setSection('reader');
      try {
        const data = await API.mangaChapterPages(chapter.source, chapter.source_id, true);
        this.readerPages = data.pages || [];
        this.readerStatus = this.readerPages.length
          ? `${this.readerPages.length} page${this.readerPages.length === 1 ? '' : 's'} loaded`
          : 'This source did not return readable pages for this chapter';
        await this.recordRead(chapter);
        setTimeout(() => {
          document.querySelector('.mangaReaderPage')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }, 0);
      } catch (e) {
        this.readerStatus = e.message || 'Could not load chapter pages';
        Alpine.store('app').toast(this.readerStatus, 'bad');
      } finally {
        this.readerLoading = false;
      }
    },

    closeReader() {
      this.readerOpen = false;
      this.readerLoading = false;
      this.readerChapter = null;
      this.readerPages = [];
      this.readerStatus = '';
      this.readerPageIndex = 0;
      this.selectedReaderChapterId = '';
    },

    readerTitle() {
      if (!this.readerChapter) return 'Reader';
      const chapter = this.readerChapter.chapter ? `Chapter ${this.readerChapter.chapter}` : 'Chapter';
      return [chapter, this.readerChapter.title].filter(Boolean).join(' · ');
    },

    openReaderSource() {
      const url = this.readerChapter?.readable_at || this.readerChapter?.external_url;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    },

    adjacentChapter(direction) {
      if (!this.readerChapter) return null;
      const idx = this.chapters.findIndex(ch => ch.source === this.readerChapter.source && ch.source_id === this.readerChapter.source_id);
      if (idx < 0) return null;
      return this.chapters[idx + direction] || null;
    },

    readAdjacent(direction) {
      const chapter = this.adjacentChapter(direction);
      if (chapter) this.openChapter(chapter);
    },

    handleReaderImageClick(event) {
      if (!this.readerOpen || this.readerLoading) return;
      const rect = event.currentTarget?.getBoundingClientRect?.();
      if (!rect?.width) return;
      const ratio = (event.clientX - rect.left) / rect.width;
      if (ratio <= 0.3) {
        this.readAdjacent(1);
      } else if (ratio >= 0.7) {
        this.readAdjacent(-1);
      }
    },

    setReaderMode(mode) {
      this.readerMode = mode === 'paged' ? 'paged' : 'scroll';
      this.readerPageIndex = Math.min(this.readerPageIndex, Math.max(0, this.readerPages.length - 1));
    },

    setReaderLayout(layout) {
      this.readerLayout = ['compact', 'balanced', 'full'].includes(layout) ? layout : 'balanced';
      try { localStorage.setItem('hl_manga_reader_layout', this.readerLayout); } catch {}
    },

    readerLayoutIndex() {
      return ['compact', 'balanced', 'full'].indexOf(this.readerLayout);
    },

    restoreReaderPrefs() {
      try {
        const layout = localStorage.getItem('hl_manga_reader_layout') || '';
        if (['compact', 'balanced', 'full'].includes(layout)) this.readerLayout = layout;
        const scale = Number.parseInt(localStorage.getItem('hl_manga_reader_scale') || '', 10);
        if (Number.isFinite(scale)) this.readerScale = Math.max(45, Math.min(125, scale));
      } catch {}
    },

    setReaderScale(value) {
      const next = Math.max(45, Math.min(125, Number.parseInt(value, 10) || 100));
      this.readerScale = next;
      try { localStorage.setItem('hl_manga_reader_scale', String(next)); } catch {}
    },

    bumpReaderScale(delta) {
      this.setReaderScale(this.readerScale + delta);
    },

    resetReaderScale() {
      this.setReaderScale(100);
    },

    readerStyle() {
      const base = { compact: 760, balanced: 960, full: 1180 }[this.readerLayout] || 960;
      const pageMax = Math.max(320, Math.round(base * (this.readerScale / 100)));
      return `--manga-page-current-max:${pageMax}px;`;
    },

    selectReaderChapter() {
      const id = this.selectedReaderChapterId;
      const chapter = this.chapters.find(ch => (ch.id || `${ch.source}:${ch.source_id}`) === id);
      if (chapter) this.openChapter(chapter);
    },

    currentReaderPage() {
      return this.readerPages[this.readerPageIndex] || null;
    },

    nextReaderStep() {
      if (this.readerMode === 'paged' && this.readerPageIndex < this.readerPages.length - 1) {
        this.readerPageIndex += 1;
        return;
      }
      this.readAdjacent(-1);
    },

    prevReaderStep() {
      if (this.readerMode === 'paged' && this.readerPageIndex > 0) {
        this.readerPageIndex -= 1;
        return;
      }
      this.readAdjacent(1);
    },

    handleReaderKey(event) {
      if (Alpine.store('app')?.activeTab !== 'manga' || this.section !== 'reader' || !this.readerOpen) return;
      const tag = (event.target?.tagName || '').toLowerCase();
      if (['input', 'textarea', 'select'].includes(tag) || event.target?.isContentEditable) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        this.nextReaderStep();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        this.prevReaderStep();
      }
    },
  };
}
