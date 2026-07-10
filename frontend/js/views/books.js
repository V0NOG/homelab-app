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
    offlineLoading: false,
    offlineStatus: '',
    offlineBookMap: {},
    offlineProgress: {},
    bookReaderItem: null,
    bookReaderUrl: '',
    bookReaderKind: '',
    bookReaderStatus: '',
    bookReaderBusy: false,
    bookReaderBuffer: null,
    bookReaderTheme: localStorage.getItem('hl_book_reader_theme') || 'dark',
    bookReaderRenderer: '',
    bookReaderSpine: [],
    bookReaderSpineIndex: 0,
    _bookReaderBook: null,
    _bookReaderRendition: null,
    _bookReaderZip: null,
    _bookReaderObjectUrls: [],
    _sectionHistory: [],
    _sectionForward: [],
    _suppressSectionHistory: false,
    section: 'search',
    bookRecommendations: [],
    bookRecommendationsLoading: false,
    bookRecommendationsStatus: '',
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
    listAddTarget: {},
    confirmDeleteListId: '',
    draggedListItem: null,
    goodreadsFile: null,
    goodreadsFileName: '',
    goodreadsListName: 'Goodreads',
    goodreadsLoading: false,
    goodreadsStatus: '',

    async init() {
      if (Alpine.store('app')?.offlineMode) {
        await this._loadOfflineBooks();
      } else {
        await Promise.all([
          this._loadRecentlyAdded(),
          this._loadOfflineBooks(),
          this._loadKindleStatus(),
          this._loadKoboStatus(),
          this._loadOceanSession(),
        ]);
      }
      if (!this._eReaderRefreshBound) {
        this._eReaderRefreshBound = true;
        window.addEventListener('pimedia:ereaders-changed', () => this.refreshEReaderStatus());
      }
      if (!this._offlineModeBound) {
        this._offlineModeBound = true;
        window.addEventListener('pimedia:offline-mode-change', (event) => {
          if (event.detail?.offline) this._loadOfflineBooks();
        });
      }
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
      }
      if (!this._mediaSectionBound) {
        this._mediaSectionBound = true;
        window.addEventListener('pimedia:media-section', (event) => {
          const detail = event.detail || {};
          if (detail.tab === 'books') this.setSection(detail.section || 'search');
        });
      }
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
    },

    async refreshEReaderStatus() {
      await Promise.all([this._loadKindleStatus(), this._loadKoboStatus()]);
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
      if (detail.target !== 'books') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      const item = detail.item || detail.result?.raw || detail.result || {};
      this.setSection('search');
      this.source = item._src || item.source || 'oceanofpdf';
      this.query = item.title || detail.query || '';
      if (item.title || item.download_url || item.magnet) {
        const key = this.resultKey(item);
        const rest = (this.results || []).filter(row => this.resultKey(row) !== key);
        this.results = [item, ...rest].slice(0, Math.max(1, this.results.length || 1));
        this.status = `Selected book ready: ${this.query || 'book'}`;
      } else {
        this.status = 'Book search is ready.';
      }
      requestAnimationFrame(() => document.getElementById('bookSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    },

    async _loadRecentlyAdded() {
      this.recentLoading = true;
      try {
        const data = await API.booksRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 12);
        await this._loadOfflineBooks();
      } catch { this.recentlyAdded = []; }
      finally { this.recentLoading = false; }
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
      if (!item?.rel || this.offlineProgress[item.rel]) return;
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
        await window.PiMediaOffline.saveBook(item, (progress) => {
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
        Alpine.store('offlineDownloads')?.complete(jobId, { title: item.name || item.filename || 'Book', subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${item.name || item.filename || 'Book'}`, 'ok', 5000);
      } catch (e) {
        Alpine.store('offlineDownloads')?.fail(jobId, e.message || 'Could not save book offline', { title: item.name || item.filename || 'Book' });
        Alpine.store('app').toast(e.message || 'Could not save book offline', 'bad', 7000);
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
            const urlResult = await window.PiMediaOffline.bookObjectUrl(record).catch(() => null);
            result = { ...result, url: urlResult?.url || '' };
          } else {
            result = await window.PiMediaOffline.bookObjectUrl(record);
          }
          this.destroyBookReader(false);
          if (this.bookReaderUrl) URL.revokeObjectURL(this.bookReaderUrl);
          this.bookReaderItem = result.item;
          this.bookReaderUrl = result.url || '';
          this.bookReaderBuffer = result.buffer || null;
          this.bookReaderKind = ext === 'epub' ? 'epub' : 'frame';
          this.bookReaderStatus = ext === 'epub'
            ? 'Opening EPUB from offline storage...'
            : (ext === 'pdf' ? 'PDF loaded from offline storage' : 'Book loaded from offline storage');
          this.setSection('reader');
          if (ext === 'epub') await this.renderEpubReader();
          return;
        }
        await window.PiMediaOffline.openBook(record || item);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline book', 'bad', 7000);
      }
    },

    destroyBookReader(revokeUrl = true) {
      try { this._bookReaderRendition?.destroy?.(); } catch {}
      try { this._bookReaderBook?.destroy?.(); } catch {}
      this._bookReaderRendition = null;
      this._bookReaderBook = null;
      this._bookReaderZip = null;
      this.bookReaderSpine = [];
      this.bookReaderSpineIndex = 0;
      this.bookReaderRenderer = '';
      this.clearBookReaderObjectUrls();
      if (revokeUrl && this.bookReaderUrl) URL.revokeObjectURL(this.bookReaderUrl);
    },

    async renderEpubReader() {
      if (!this.bookReaderUrl && !this.bookReaderBuffer) return;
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
            this.applyBookReaderTheme();
            await Promise.race([
              rendition.display(),
              new Promise((_, reject) => setTimeout(() => reject(new Error('EPUB reader timed out. Try Open Outside App.')), 10000)),
            ]);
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
        this.bookReaderStatus = 'EPUB loaded from offline storage';
      } catch (e) {
        this.bookReaderStatus = e.message || 'Could not open EPUB in the reader. Try Open Outside App.';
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
      this.bookReaderStatus = 'Preparing EPUB chapters from offline storage...';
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
        this._bookReaderZip = zip;
        this.bookReaderRenderer = 'zip';
        this.bookReaderSpine = spine;
        this.bookReaderSpineIndex = 0;
        host.innerHTML = '';
        await this.displayZipEpubChapter(0);
      } finally {
        this.bookReaderBusy = false;
      }
    },

    async displayZipEpubChapter(index) {
      const zip = this._bookReaderZip;
      const chapter = this.bookReaderSpine[index];
      const host = this.$refs?.bookReaderHost;
      if (!zip || !chapter || !host) return;
      this.bookReaderBusy = true;
      try {
        this.clearBookReaderObjectUrls();
        const file = this.epubZipFile(zip, chapter.path);
        if (!file) throw new Error('EPUB chapter file is missing.');
        const text = await file.async('text');
        const doc = new DOMParser().parseFromString(text, 'text/html');
        doc.querySelectorAll('script').forEach(node => node.remove());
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
        for (const el of Array.from(doc.querySelectorAll('[src], [href], [xlink\\:href]'))) {
          for (const attr of ['src', 'href', 'xlink:href']) {
            const value = el.getAttribute(attr);
            if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('data:') || value.startsWith('#')) continue;
            const assetPath = this.epubJoin(basePath, value);
            const url = await this.epubAssetUrl(zip, assetPath).catch(() => '');
            if (url) el.setAttribute(attr, url);
          }
        }
        const title = doc.querySelector('title')?.textContent?.trim() || chapter.href || 'Chapter';
        const styles = Array.from(doc.querySelectorAll('style')).map(style => style.textContent || '').join('\n');
        const body = doc.body?.innerHTML || text;
        const theme = this.bookReaderThemeValues();
        const iframe = document.createElement('iframe');
        iframe.className = 'offlineBookZipFrame';
        iframe.setAttribute('sandbox', 'allow-same-origin');
        iframe.title = title;
        iframe.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
          :root{color-scheme:light dark;}
          html{background:${theme.bg};}
          body{margin:0 auto;padding:26px 22px 54px;max-width:760px;background:${theme.bg};color:${theme.text};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",serif;font-size:18px;line-height:1.62;overflow-wrap:anywhere;}
          img,svg{max-width:100%;height:auto;}
          a{color:#0a84ff;}
          p{margin:0 0 1em;}
          h1,h2,h3{line-height:1.2;}
          ::selection{background:${theme.selection};}
        </style><style>${styles}</style></head><body>${body}</body></html>`;
        host.innerHTML = '';
        host.appendChild(iframe);
        this.bookReaderSpineIndex = index;
        this.bookReaderStatus = `EPUB loaded · Chapter ${index + 1} of ${this.bookReaderSpine.length}`;
      } catch (e) {
        this.bookReaderStatus = e.message || 'Could not display EPUB chapter.';
        Alpine.store('app').toast(this.bookReaderStatus, 'bad', 7000);
      } finally {
        this.bookReaderBusy = false;
      }
    },

    canBookReaderPrev() {
      return this.bookReaderRenderer === 'zip' ? this.bookReaderSpineIndex > 0 : !!this._bookReaderRendition;
    },

    canBookReaderNext() {
      return this.bookReaderRenderer === 'zip'
        ? this.bookReaderSpineIndex < this.bookReaderSpine.length - 1
        : !!this._bookReaderRendition;
    },

    bookReaderThemeValues() {
      return this.bookReaderTheme === 'paper'
        ? { bg: '#f4efe3', text: '#171411', selection: 'rgba(10,132,255,.2)' }
        : { bg: '#111318', text: '#f5f5f7', selection: 'rgba(100,168,255,.24)' };
    },

    setBookReaderTheme(theme) {
      this.bookReaderTheme = theme === 'paper' ? 'paper' : 'dark';
      try { localStorage.setItem('hl_book_reader_theme', this.bookReaderTheme); } catch {}
      this.applyBookReaderTheme();
      if (this.bookReaderRenderer === 'zip' && this.bookReaderSpine.length) {
        this.displayZipEpubChapter(this.bookReaderSpineIndex);
      }
    },

    applyBookReaderTheme() {
      const theme = this.bookReaderThemeValues();
      try {
        this._bookReaderRendition?.themes?.default?.({
          body: {
            color: theme.text,
            background: theme.bg,
            'font-family': '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
            'line-height': '1.55',
          },
          html: { background: theme.bg },
        });
        this._bookReaderRendition?.themes?.override?.('color', theme.text);
        this._bookReaderRendition?.themes?.override?.('background', theme.bg);
      } catch {}
    },

    async openBookFallback() {
      if (!this.bookReaderItem || !window.PiMediaOffline) return;
      try {
        await window.PiMediaOffline.openBook(this.bookReaderItem);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline book', 'bad', 7000);
      }
    },

    async bookReaderPrev() {
      if (this.bookReaderRenderer === 'zip') {
        if (this.bookReaderBusy || this.bookReaderSpineIndex <= 0) return;
        await this.displayZipEpubChapter(this.bookReaderSpineIndex - 1);
        return;
      }
      if (!this._bookReaderRendition || this.bookReaderBusy) return;
      this.bookReaderBusy = true;
      try { await this._bookReaderRendition.prev(); }
      finally { this.bookReaderBusy = false; }
    },

    async bookReaderNext() {
      if (this.bookReaderRenderer === 'zip') {
        if (this.bookReaderBusy || this.bookReaderSpineIndex >= this.bookReaderSpine.length - 1) return;
        await this.displayZipEpubChapter(this.bookReaderSpineIndex + 1);
        return;
      }
      if (!this._bookReaderRendition || this.bookReaderBusy) return;
      this.bookReaderBusy = true;
      try { await this._bookReaderRendition.next(); }
      finally { this.bookReaderBusy = false; }
    },

    closeBookReader() {
      this.destroyBookReader(true);
      this.bookReaderUrl = '';
      this.bookReaderBuffer = null;
      this.bookReaderItem = null;
      this.bookReaderKind = '';
      this.bookReaderRenderer = '';
      this.bookReaderSpine = [];
      this.bookReaderSpineIndex = 0;
      this.bookReaderStatus = '';
      this.setSection('search');
    },

    async removeOfflineBook(item) {
      try {
        await window.PiMediaOffline.removeBook(item.id || item.rel || item.path);
        await this._loadOfflineBooks();
        Alpine.store('app').toast('Removed offline book', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline book', 'bad');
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

    sourceLabel() {
      return {
        oceanofpdf: 'OceanofPDF',
        piratebay: 'PirateBay Ebooks',
      }[this.source] || this.source;
    },

    setSection(name) {
      const next = ['search', 'recommendations', 'lists', 'reader'].includes(name) ? name : 'search';
      if (next !== this.section && !this._suppressSectionHistory) {
        this._sectionHistory.push(this.section);
        this._sectionForward = [];
        if (this._sectionHistory.length > 20) this._sectionHistory.shift();
      }
      this.section = next;
      if (this.section === 'lists') this._loadLists();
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

    recommendationMeta(item) {
      return [item.author, item.year].filter(Boolean).join(' · ') || 'Book';
    },

    async _loadLists() {
      this.listsLoading = true;
      this.listsStatus = 'Loading lists…';
      try {
        const data = await API.userLists('books');
        this.lists = data.lists || [];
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
      if (!name) return;
      try {
        const data = await API.userListCreate('books', name);
        this.lists = [data.list, ...this.lists.filter(l => l.id !== data.list.id)];
        this.newListName = '';
        Alpine.store('app').toast('List created', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async createDefaultList() {
      const data = await API.userListCreate('books', 'Reading List');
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
        await API.userListDelete('books', list.id);
        this.lists = this.lists.filter(l => l.id !== list.id);
        this.confirmDeleteListId = '';
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async removeListItem(list, item) {
      try {
        const data = await API.userListRemove('books', list.id, item.id);
        this.lists = this.lists.map(l => l.id === list.id ? data.list : l);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async moveListItem(fromList, item, toListId) {
      if (!fromList || !item || !toListId || toListId === fromList.id) return;
      try {
        const data = await API.userListMove('books', fromList.id, item.id, toListId);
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
      this.setSection('search');
      this.source = 'oceanofpdf';
      this.query = item.searchQuery || [item.title, item.author].filter(Boolean).join(' ');
      await Alpine.nextTick();
      requestAnimationFrame(() => document.getElementById('bookSearchCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      await this.search();
    },

    async search() {
      const q = this.query.trim();
      if (!q) return;
      this.loading = true;
      this.status = 'Searching…';
      this.results = [];
      try {
        if (this.source === 'piratebay') {
          const data = await API.torrentSearch(q, 'piratebay', 'ebooks', 1);
          this.results = (data.results || []).map(r => ({ ...r, _src: 'piratebay' }));
        } else {
          const data = await API.booksSearch(q, this.source);
          this.results = (data.results || []).map(r => ({ ...r, _src: this.source }));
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
          ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`
          : 'No results found';
      } catch (e) {
        this.status = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.loading = false;
      }
    },

    openDownload(item) {
      if (!item.download_url) {
        Alpine.store('app').toast('No download link available', 'warn');
        return;
      }
      window.open(item.download_url, '_blank', 'noopener,noreferrer');
    },

    async downloadBook(item) {
      if (item.direct_download && item._src === 'oceanofpdf') {
        const key = item.download_url || item.id || item.title;
        if (this._dl[key]) return;
        this._dl = { ...this._dl, [key]: true };
        try {
          const res = await API.booksDownload({
            source: item._src,
            title: item.title,
            extension: item.extension,
            download_url: item.download_url,
          });
          const size = res.size ? ` · ${fmtBytes(res.size)}` : '';
          Alpine.store('app').toast(`Added to Books: ${item.title}${size}`, 'ok', 5000);
          await this._loadRecentlyAdded();
        } catch (e) {
          Alpine.store('app').toast(e.message, 'bad');
        } finally {
          const d = { ...this._dl };
          delete d[key];
          this._dl = d;
        }
        return;
      }
      if (item.source_url) {
        window.open(item.source_url, '_blank', 'noopener,noreferrer');
        return;
      }
      this.openDownload(item);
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
        await this.sendToKindle(item, { kindle_email: this.kindleAccounts()[0]?.email || status.kindle_email || '' });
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
      if (this._dl[key]) return;
      if (!await this._kindleStatusReady()) return;
      if (!(item.direct_download && item._src === 'oceanofpdf')) {
        Alpine.store('app').toast('Only OceanofPDF results can be sent directly', 'warn');
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKindle(savedPath, item.title, opts);
        const count = Array.isArray(res.kindle_emails) ? res.kindle_emails.length : 1;
        const failed = Array.isArray(res.failed) ? res.failed.length : 0;
        if (failed) {
          Alpine.store('app').toast(`Sent to ${count} Kindle account${count === 1 ? '' : 's'}; ${failed} failed`, 'warn', 6000);
        } else {
          Alpine.store('app').toast(count > 1 ? `Sent to ${count} Kindle accounts: ${item.title}` : `Sent to Kindle: ${item.title}`, 'ok', 5000);
        }
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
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
      if (!(item.direct_download && item._src === 'oceanofpdf')) {
        Alpine.store('app').toast('Only OceanofPDF results can be sent directly', 'warn');
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        const savedPath = await this._ensureDownloaded(item);
        const res = await API.bookSendToKobo(savedPath, item.title, opts);
        this._koboToast(res);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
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
      if (!(item.direct_download && item._src === 'oceanofpdf')) {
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
      const dl = await API.booksDownload({
        source: item._src,
        title: item.title,
        extension: item.extension,
        download_url: item.download_url,
      });
      item._savedPath = dl.path;
      return dl.path;
    },

    // ── PirateBay queue + auto-deliver ──────────────────────────────────
    async queueTorrent(item) {
      const key = item.info_hash || item.magnet || item.title;
      if (this._dl[key]) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks');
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
      if (this._dl[key]) return;
      if (!await this._kindleStatusReady()) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks', { kindle_send: true, ...opts });
        Alpine.store('app').toast(`Queued — will auto-send to Kindle when download completes`, 'ok', 5000);
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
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
      if (this._dl[key]) return;
      if (!await this._koboReady()) return;
      const ids = opts.send_all ? this.onlineKoboDevices().map(d => d.id) : (opts.device_id ? [opts.device_id] : [this.koboDevices()[0]?.id]);
      if (!ids.filter(Boolean).length) {
        Alpine.store('app').toast('No online Kobo receivers. Open the receiver page on your Kobo and try again.', 'warn', 6000);
        return;
      }
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'ebooks', { kobo_device_ids: ids.filter(Boolean) });
        Alpine.store('app').toast('Queued — will deliver to your Kobo when the download completes', 'ok', 5000);
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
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
