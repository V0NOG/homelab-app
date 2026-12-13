function filesView() {
  return {
    path: '',
    root: '',
    rootPath: '',
    roots: [],
    rootsLoaded: false,
    rootsLoading: false,
    items: [],
    loading: false,
    refreshing: false,
    deletingSelected: false,
    deleteLoading: false,
    renameLoading: false,
    mkdirLoading: false,
    _downloading: {},
    _offlineSaving: {},
    _kindleSending: {},
    _filesChangedTimer: null,
    breadcrumbs: [],
    viewMode: 'list',
    sortBy: 'name',
    sortAsc: true,
    filterText: '',
    searchQ: '',
    searchResults: [],
    searching: false,
    mobileAppSwitcherOpen: false,
    _mobileHoldTimer: null,
    _mobileHoldTriggered: false,
    offlineItems: [],
    offlineLoading: false,
    offlineStatus: '',
    offlinePlayer: { open: false, item: null, url: '', kind: '', status: '' },

    // Skeleton placeholder count for loading states
    skeletonItems: Array.from({ length: 36 }, (_, i) => i),

    // Selection mode
    selectionMode: false,
    selected: new Set(),

    // Context menu
    ctxMenu: { open: false, x: 0, y: 0, item: null },
    kindleChoice: { open: false, item: null, accounts: [] },

    // Quick preview
    preview: { open: false, item: null },

    // Inline rename (replaces modal for direct editing)
    inlineRenameItem: null,
    inlineRenameValue: '',
    inlineRenaming: false,

    // Keyboard nav + shift-select
    focusedIndex: -1,
    lastClickedIndex: -1,

    // Rename modal
    renameOpen: false,
    renameItem: null,
    renameValue: '',
    renameError: '',

    // Delete modal
    deleteOpen: false,
    deleteItem: null,

    // Mkdir
    mkdirOpen: false,
    mkdirName: '',
    mkdirError: '',

    // Upload
    uploading: false,
    uploadError: '',

    async lazyInit() {
      window.addEventListener('app-tab-change', (event) => {
        if (event.detail === 'files') this.ensureLoaded();
      });
      window.addEventListener('pimedia:access-changed', () => {
        this._rootsRun = (this._rootsRun || 0) + 1;
        this.rootsLoaded = this.rootsLoading = false;
        this.closeCtxMenu();
        this.closePreview();
        this.renameOpen = this.deleteOpen = this.mkdirOpen = false;
        this.roots = this.items = this.searchResults = [];
        if (Alpine.store('app')?.activeTab === 'files') this.ensureLoaded();
      });
      if (!this._smartSearchBound) {
        this._smartSearchBound = true;
        window.addEventListener('pimedia:smart-search', (event) => this.handleSmartSearch(event.detail || {}));
        window.addEventListener('pimedia:home-open', (event) => this.handleHomeOpen(event.detail || {}));
        window.addEventListener('pimedia:files-changed', (event) => this.handleFilesChanged(event.detail || {}));
        window.addEventListener('pimedia:app-back', (event) => {
          if (Alpine.store('app')?.activeTab !== 'files' || (!this.path && !this.searchResults.length)) return;
          event.detail?.handle?.();
          this.mobileGoBack();
        });
      }
      if (!this._offlineModeBound) {
        this._offlineModeBound = true;
        window.addEventListener('pimedia:offline-mode-change', () => this.loadOfflineItems());
        window.addEventListener('pimedia:offline-downloads-changed', () => this.loadOfflineItems());
      }
      await this.ensureLoaded();
      await this.loadOfflineItems();
    },

    handleSmartSearch(detail) {
      if (detail.target !== 'files') return;
      this.searchQ = detail.query || '';
      this.searchResults = [];
      Alpine.store('app').focusHelperTarget('.filesPage [data-main-search]');
    },

    handleHomeOpen(detail) {
      if (detail.target !== 'files') return;
      if (detail.openId && this._lastHomeOpenId === detail.openId) return;
      this._lastHomeOpenId = detail.openId || '';
      const item = detail.item || detail.result?.raw || detail.result || {};
      this.searchQ = item.name || item.filename || item.path || detail.query || '';
      if (item.rel || item.path || item.name) {
        const key = item.rel || item.path || item.name;
        const rest = (this.searchResults || []).filter(row => (row.rel || row.path || row.name) !== key);
        this.searchResults = [item, ...rest].slice(0, Math.max(1, this.searchResults.length || 1));
        if (!item.is_dir) requestAnimationFrame(() => this.openFileSheet(item));
      } else {
        this.searchResults = [];
      }
      Alpine.store('app').focusHelperTarget('.filesPage [data-main-search]');
    },

    handleFilesChanged(detail = {}) {
      if (Alpine.store('app')?.activeTab !== 'files' || !this.rootsLoaded) return;
      const root = String(detail.root || '');
      if (root && root !== this.root) return;
      clearTimeout(this._filesChangedTimer);
      this._filesChangedTimer = setTimeout(() => {
        this.refreshCurrentDir();
      }, 500);
    },

    async ensureLoaded() {
      if (!Alpine.store('app')?.canAccessFiles) return;
      if (Alpine.store('app')?.offlineMode) {
        await this.loadOfflineItems();
        return;
      }
      if (this.rootsLoaded || this.rootsLoading || !Alpine.store('app').authed) return;
      this.rootsLoading = true;
      const run = this._rootsRun = (this._rootsRun || 0) + 1;
      try {
        const data = await API.filesRoots();
        if (run !== this._rootsRun) return;
        this.roots = this.normalizeRoots(data.roots || []);
        this.root = this.rootOptions.find(r => r.name === this.root)?.name || this.rootOptions[0]?.name || '';
        this.rootsLoaded = true;
        await this.loadDir('');
      } catch {
        if (run !== this._rootsRun) return;
        this.roots = [];
        this.rootsLoaded = false;
      } finally {
        if (run === this._rootsRun) this.rootsLoading = false;
      }
    },

    async loadOfflineItems() {
      this.offlineLoading = true;
      try {
        await window.PiMediaOffline?.init?.();
        const [books, manga, files] = await Promise.all([
          window.PiMediaOffline?.listBooks?.().catch(() => []) || [],
          window.PiMediaOffline?.listMangaChapters?.().catch(() => []) || [],
          window.PiMediaOffline?.listFiles?.().catch(() => []) || [],
        ]);
        this.offlineItems = [
          ...(files || []).map(item => ({ ...item, offlineKind: 'file', label: item.title || item.filename || 'File' })),
          ...(books || []).map(item => ({ ...item, offlineKind: 'book', label: item.title || item.filename || 'Book' })),
          ...(manga || []).map(item => ({ ...item, offlineKind: 'manga', label: `${item.series?.title || 'Manga'} · Chapter ${item.chapter?.chapter || '?'}` })),
        ].sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0));
        this.offlineStatus = this.offlineItems.length
          ? `${this.offlineItems.length} local file${this.offlineItems.length === 1 ? '' : 's'} saved on this device`
          : 'No local offline files saved on this device yet.';
      } catch (e) {
        this.offlineItems = [];
        this.offlineStatus = e.message || 'Offline files unavailable';
      } finally {
        this.offlineLoading = false;
      }
    },

    openOfflineItem(item) {
      if (item.offlineKind === 'file') {
        this.openOfflineFile(item);
        return;
      }
      if (item.offlineKind === 'book') {
        Alpine.store('app').showTab('books');
        window.dispatchEvent(new CustomEvent('pimedia:media-section', { detail: { tab: 'books', section: 'offline' } }));
        return;
      }
      if (item.offlineKind === 'manga') {
        Alpine.store('app').showTab('manga_cinema');
        window.dispatchEvent(new CustomEvent('pimedia:media-section', { detail: { tab: 'manga', section: 'offline' } }));
      }
    },

    offlineFileKind(item) {
      const ext = String(item?.ext || item?.filename?.split('.').pop() || item?.name?.split('.').pop() || '').toLowerCase();
      const type = String(item?.type || '').toLowerCase();
      if (type.startsWith('video/') || ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi'].includes(ext)) return 'video';
      if (type.startsWith('audio/') || ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus'].includes(ext)) return 'audio';
      if (type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return 'image';
      if (type === 'application/pdf' || ext === 'pdf') return 'pdf';
      return 'download';
    },

    offlineFileIcon(item) {
      if (item.offlineKind === 'book') return 'Book';
      if (item.offlineKind === 'manga') return 'Manga';
      return { video: 'Video', audio: 'Audio', image: 'Image', pdf: 'PDF', download: 'File' }[this.offlineFileKind(item)] || 'File';
    },

    offlineFileMeta(item) {
      if (!item) return '';
      if (item.offlineKind === 'manga') {
        return [item.page_count ? `${item.page_count} pages` : '', item.saved_at ? `Saved ${this.fmtDate(item.saved_at)}` : ''].filter(Boolean).join(' · ');
      }
      return [
        item.root ? String(item.root).toUpperCase() : '',
        item.ext ? String(item.ext).toUpperCase() : '',
        item.size ? this.fmtSize(item.size) : '',
      ].filter(Boolean).join(' · ');
    },

    async openOfflineFile(item) {
      if (!item || !window.PiMediaOffline?.fileObjectUrl) return;
      try {
        this.closeOfflinePlayer();
        const result = await window.PiMediaOffline.fileObjectUrl(item);
        this.offlinePlayer = {
          open: true,
          item: result.item,
          url: result.url,
          kind: this.offlineFileKind({ ...result.item, type: result.type || result.item?.type }),
          status: 'Loaded from offline storage',
        };
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not open offline file', 'bad', 7000);
      }
    },

    closeOfflinePlayer() {
      if (this.offlinePlayer.url) {
        try { URL.revokeObjectURL(this.offlinePlayer.url); } catch {}
      }
      this.offlinePlayer = { open: false, item: null, url: '', kind: '', status: '' };
    },

    openOfflineFileOutside() {
      if (!this.offlinePlayer.url) return;
      const a = document.createElement('a');
      a.href = this.offlinePlayer.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.download = this.offlinePlayer.item?.filename || this.offlinePlayer.item?.title || 'offline-file';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },

    async removeOfflineItem(item) {
      if (!item) return;
      try {
        if (item.offlineKind === 'file') {
          await window.PiMediaOffline.removeFile(item.id);
          if (this.offlinePlayer.item?.id === item.id) this.closeOfflinePlayer();
        } else if (item.offlineKind === 'book') {
          await window.PiMediaOffline.removeBook(item.id || item.rel);
        } else if (item.offlineKind === 'manga') {
          await window.PiMediaOffline.removeMangaChapter(item.chapter?.source || item.source, item.chapter?.source_id || item.chapter_id);
        }
        await this.loadOfflineItems();
        Alpine.store('app')._refreshOfflineCounts?.();
        Alpine.store('app').toast('Removed offline item', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove offline item', 'bad');
      }
    },

    normalizeRoots(roots) {
      return roots
        .filter(r => r && r.name)
        .map((r, idx) => ({
          ...r,
          name: String(r.name),
          _key: `${r.name}:${r.path || idx}`,
        }));
    },

    get rootOptions() {
      return this.roots.filter(r => r && r.name);
    },

    // Non-admins can only change files in their own "my-files" root; the
    // server returns 403 for shared roots, so hide those actions there.
    canWriteRoot(item = null) {
      if (!Alpine.store('app')?.canAccessFiles) return false;
      if (Alpine.store('app')?.isAdmin) return true;
      return this.rootNameForItem(item) === 'my-files';
    },

    guardWrite(item = null) {
      if (this.canWriteRoot(item)) return true;
      Alpine.store('app').toast('Shared folders are read-only. Use My files to upload or change files.', 'warn');
      return false;
    },

    rootSwitcherStyle() {
      const options = this.rootOptions;
      const idx = Math.max(0, options.findIndex(r => r.name === this.root));
      return `--cat-n:${Math.max(1, options.length)};--idx:${idx}`;
    },

    async switchRoot(name) {
      if (!this.rootOptions.some(r => r.name === name)) return;
      this.root = name;
      await this.loadDir('');
    },

    async loadDir(rel) {
      if (!Alpine.store('app')?.canAccessFiles || !this.root) return;
      const run = this._rootsRun;
      const root = this.root;
      this.path = rel;
      this.loading = true;
      this.filterText = '';
      this.searchQ = '';
      this.searchResults = [];
      this.selectionMode = false;
      this.selected = new Set();
      this.focusedIndex = -1;
      this.lastClickedIndex = -1;
      this.closeCtxMenu();
      this.closePreview();
      this.cancelInlineRename();
      try {
        const data = await API.filesList(rel, root);
        if (this._rootsRun !== run || this.root !== root || this.path !== rel) return;
        this.items = data.items || [];
        this.rootPath = data.root_path || '';
        this._buildBreadcrumbs(rel);
      } catch (e) {
        if (this._rootsRun !== run || this.root !== root || this.path !== rel) return;
        Alpine.store('app').toast(e.message, 'bad');
        this.items = [];
      } finally {
        if (this._rootsRun === run && this.root === root && this.path === rel) this.loading = false;
      }
    },

    async refreshCurrentDir() {
      if (this.refreshing || this.loading) return;
      this.refreshing = true;
      try {
        await this.loadDir(this.path);
      } finally {
        this.refreshing = false;
      }
    },

    _buildBreadcrumbs(rel) {
      const parts = rel ? rel.split('/').filter(Boolean) : [];
      this.breadcrumbs = parts.map((name, i) => ({
        name,
        path: parts.slice(0, i + 1).join('/'),
      }));
    },

    get displayItems() {
      let list = this.items;
      if (this.filterText.trim()) {
        const q = this.filterText.trim().toLowerCase();
        list = list.filter(i => i.name.toLowerCase().includes(q));
      }
      return [...list].sort((a, b) => {
        if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
        let va, vb;
        if (this.sortBy === 'name') { va = a.name.toLowerCase(); vb = b.name.toLowerCase(); }
        else if (this.sortBy === 'size') { va = a.size || 0; vb = b.size || 0; }
        else if (this.sortBy === 'modified') { va = a.mtime || 0; vb = b.mtime || 0; }
        if (va < vb) return this.sortAsc ? -1 : 1;
        if (va > vb) return this.sortAsc ? 1 : -1;
        return 0;
      });
    },

    mobileFileRows() {
      return (this.searchResults.length ? this.searchResults : this.displayItems).slice(0, 40);
    },

    desktopFileRows() {
      return this.searchResults.length ? this.searchResults : this.displayItems;
    },

    // ── Library-kit Files page (desktop) ─────────────────────────────────
    lkCheck(item) {
      this.selectionMode = true;
      this.toggleSelect(item);
    },
    lkFirstSelected() {
      const rel = [...this.selected][0];
      return this.desktopFileRows().find(item => item.rel === rel) || null;
    },
    lkSummary() {
      const n = (count, word) => count ? `${count} ${word}${count === 1 ? '' : 's'}` : '';
      return [n(this.folderCount, 'folder'), n(this.fileCount, 'file'), this.fileCount ? this.totalSize : ''].filter(Boolean).join(' · ') || 'Empty folder';
    },
    lkSort(key) {
      if (this.sortBy === key) this.sortAsc = !this.sortAsc;
      else { this.sortBy = key; this.sortAsc = key === 'name'; }
    },
    // Folder colour hints at what's inside, files by type.
    lkFileTone(item = {}) {
      const name = String(item.name || '').toLowerCase();
      if (item.is_dir) {
        if (/music|audio|song/.test(name)) return 'purple';
        if (/book|manga|comic/.test(name)) return 'orange';
        if (/youtube|video/.test(name)) return 'red';
        return 'blue';
      }
      return { video: 'blue', audio: 'purple', book: 'orange', image: 'green' }[this.desktopFileIcon(item)] || '';
    },

    desktopFileIcon(item = {}) {
      if (item.is_dir) return 'folder';
      const type = this.fileTypeLabel(item).toLowerCase();
      if (type.includes('video')) return 'video';
      if (type.includes('audio')) return 'audio';
      if (type.includes('image')) return 'image';
      if (type.includes('book') || type.includes('pdf')) return 'book';
      if (type.includes('subtitle')) return 'subtitle';
      return 'file';
    },

    mobileParentPath() {
      const parts = String(this.path || '').split('/').filter(Boolean);
      parts.pop();
      return parts.join('/');
    },

    mobileGoBack() {
      if (this.searchResults.length) {
        this.clearSearch();
        return;
      }
      if (this.path) this.loadDir(this.mobileParentPath());
    },

    mobileHoldStart(item, event) {
      if (!item || event?.button > 0) return;
      clearTimeout(this._mobileHoldTimer);
      this._mobileHoldTriggered = false;
      this._mobileHoldTimer = window.setTimeout(() => {
        this._mobileHoldTriggered = true;
        navigator.vibrate?.(18);
        this.openFileSheet(item);
      }, 520);
    },

    mobileHoldCancel() {
      clearTimeout(this._mobileHoldTimer);
      this._mobileHoldTimer = null;
    },

    mobileFileTap(item) {
      this.mobileHoldCancel();
      if (this._mobileHoldTriggered) {
        this._mobileHoldTriggered = false;
        return;
      }
      this.clickEntry(item);
    },

    mobileOpenItemActions(item) {
      this.mobileHoldCancel();
      this._mobileHoldTriggered = true;
      this.openFileSheet(item);
    },

    mobileVisitApp(tab) {
      this.mobileAppSwitcherOpen = false;
      if (tab === 'settings') return Alpine.store('app')?.openSettingsSection?.();
      if (tab === 'workout') return Alpine.store('app')?.openWorkoutApp?.();
      if (tab !== 'files') Alpine.store('app')?.showTab?.(tab);
    },

    async doSearch() {
      const q = this.searchQ.trim();
      if (!q) { this.searchResults = []; return; }
      this.searching = true;
      this.filterText = '';
      try {
        const data = await API.filesSearch(q);
        this.searchResults = data.results || [];
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.searching = false;
      }
    },

    clearSearch() {
      this.searchQ = '';
      this.searchResults = [];
    },

    clickSearchResult(item) {
      this.clearSearch();
      // Navigate to the parent directory of the result
      const rel = item.rel || '';
      const parts = rel.split('/').filter(Boolean);
      const parentRel = item.is_dir ? rel : parts.slice(0, -1).join('/');
      this.loadDir(parentRel);
    },

    clickEntry(item) {
      if (this.selectionMode) {
        this.toggleSelect(item);
        return;
      }
      if (item.is_dir) {
        this.loadDir(item.rel);
      } else {
        this.openFileSheet(item);
      }
    },

    toggleSelect(item) {
      const s = new Set(this.selected);
      if (s.has(item.rel)) s.delete(item.rel);
      else s.add(item.rel);
      this.selected = s;
      // Auto-exit selection mode when nothing remains selected — otherwise
      // mobile users would have no way to leave selection mode (no Escape key)
      // and every subsequent tap would just toggle selection instead of
      // opening folders.
      if (s.size === 0) this.selectionMode = false;
    },

    get selectedCount() { return this.selected.size; },

    selectAll() {
      this.selected = new Set(this.displayItems.map(i => i.rel));
    },

    clearSelection() {
      this.selectionMode = false;
      this.selected = new Set();
    },

    async deleteSelected() {
      if (this.deletingSelected || this.selectedCount === 0) return;
      const n = this.selectedCount;
      const ok0 = await Alpine.store('app').confirm({
        title: `Delete ${n} item${n !== 1 ? 's' : ''}?`,
        message: 'They are removed from the server. This can\'t be undone.',
        confirmLabel: 'Delete', tone: 'danger', icon: 'trash',
      });
      if (!ok0) return;
      this.deletingSelected = true;
      const rels = [...this.selected];
      let ok = 0, fail = 0;
      try {
        for (const rel of rels) {
          try {
            await API.filesDelete(rel, this.root);
            ok++;
          } catch { fail++; }
        }
        if (ok) Alpine.store('app').toast(`Deleted ${ok} item${ok !== 1 ? 's' : ''}`, 'ok');
        if (fail) Alpine.store('app').toast(`Failed to delete ${fail}`, 'bad');
        this.clearSelection();
        await this.loadDir(this.path);
      } finally {
        this.deletingSelected = false;
      }
    },

    openRename(item, e) {
      if (!this.guardWrite(item)) return;
      e?.stopPropagation();
      this.renameItem = item;
      this.renameValue = item.name;
      this.renameError = '';
      this.renameOpen = true;
    },

    async confirmRename() {
      if (!this.renameValue.trim()) { this.renameError = 'Name cannot be empty'; return; }
      if (this.renameLoading) return;
      this.renameLoading = true;
      try {
        await API.filesRename(this.renameItem.rel, this.renameValue.trim(), this.rootForItem(this.renameItem));
        this.renameOpen = false;
        Alpine.store('app').toast('Renamed', 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        this.renameError = e.message;
      } finally {
        this.renameLoading = false;
      }
    },

    openDelete(item, e) {
      if (!this.guardWrite(item)) return;
      e?.stopPropagation();
      this.deleteItem = item;
      const isDir = !!(item?.is_dir || item?.type === 'dir' || item?.kind === 'folder');
      Alpine.store('app').confirm({
        title: `Delete ${item?.name || 'this item'}?`,
        message: isDir ? 'The folder and everything inside it are deleted from the server. This can’t be undone.' : 'The file is deleted from the server. This can’t be undone.',
        confirmLabel: isDir ? 'Delete folder' : 'Delete file',
        tone: 'danger',
      }).then(ok => { if (ok) this.confirmDelete(); else this.deleteItem = null; });
    },

    async confirmDelete() {
      if (this.deleteLoading || !this.deleteItem) return;
      this.deleteLoading = true;
      try {
        await API.filesDelete(this.deleteItem.rel, this.rootForItem(this.deleteItem));
        this.deleteOpen = false;
        Alpine.store('app').toast(`Deleted ${this.deleteItem?.name || ''}`.trim(), 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.deleteLoading = false;
      }
    },

    openMkdir() {
      if (!this.guardWrite()) return;
      this.mkdirName = '';
      this.mkdirError = '';
      this.mkdirOpen = true;
    },

    async confirmMkdir() {
      if (!this.mkdirName.trim()) { this.mkdirError = 'Name cannot be empty'; return; }
      if (this.mkdirLoading) return;
      this.mkdirLoading = true;
      try {
        await API.filesMkdir(this.path, this.mkdirName.trim(), this.root);
        this.mkdirOpen = false;
        Alpine.store('app').toast('Folder created', 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        this.mkdirError = e.message;
      } finally {
        this.mkdirLoading = false;
      }
    },

    async downloadFile(item, e) {
      e?.stopPropagation();
      if (!item || item.is_dir) return;
      const key = this.downloadKey(item);
      if (this._downloading[key]) return;
      this._downloading = { ...this._downloading, [key]: true };
      try {
        if (this.shouldShowDownloadSheet()) {
          const data = await API.filesDownloadLink(item.rel, this.rootForItem(item));
          this.showDownloadReady(item, data);
          Alpine.store('app').toast('Download link ready', 'ok');
        } else {
          await API.filesDownloadDirect(item.rel, this.rootForItem(item));
          Alpine.store('app').toast('Download started', 'ok');
        }
      } catch (err) {
        Alpine.store('app').toast(err.message, 'bad');
      } finally {
        setTimeout(() => {
          const d = { ...this._downloading };
          delete d[key];
          this._downloading = d;
        }, 900);
      }
    },

    shouldShowDownloadSheet() {
      const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
      const coarse = window.matchMedia?.('(pointer: coarse)').matches || window.matchMedia?.('(max-width: 700px)').matches;
      return !!(standalone || coarse);
    },

    isIosStandalonePwa() {
      const standalone = window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
      const platform = navigator.platform || '';
      const ua = navigator.userAgent || '';
      const ios = /iPad|iPhone|iPod/.test(ua) || (platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      return !!(ios && standalone);
    },

    showDownloadReady(item, data = {}) {
      const pageUrl = this.absoluteDownloadUrl(data.page_url || data.url || data.direct_url);
      const directUrl = this.absoluteDownloadUrl(data.direct_url || data.url || data.page_url);
      const openUrl = this.absoluteDownloadUrl(data.open_url || data.direct_url || data.url);
      const iosPwa = this.isIosStandalonePwa();
      const facts = [
        { label: 'File', value: data.filename || item.name || 'Download' },
        { label: 'Size', value: this.fmtSize(item.size || 0) },
        { label: 'Expires', value: `${Math.round((data.expires_in || 600) / 60)} minutes` },
      ];
      const actions = iosPwa
        ? [
            {
              label: 'Copy Safari Link',
              primary: true,
              handler: () => this.copyDownloadLink(pageUrl || directUrl, 'Safari download link copied'),
            },
            {
              label: 'Try in PWA',
              handler: () => this.openDownloadUrl(pageUrl || directUrl),
            },
            {
              label: 'Open/Stream',
              handler: () => this.openDownloadUrl(openUrl || directUrl || pageUrl),
            },
          ]
        : [
            {
              label: 'Open Download',
              primary: true,
              handler: () => this.openDownloadUrl(pageUrl || directUrl),
            },
            {
              label: 'Open/Stream',
              handler: () => this.openDownloadUrl(openUrl || directUrl || pageUrl),
            },
            {
              label: 'Direct Download',
              handler: () => this.openDownloadUrl(directUrl || pageUrl),
            },
            {
              label: 'Copy Link',
              handler: () => this.copyDownloadLink(pageUrl || directUrl),
            },
          ];
      Alpine.store('mediaDetail').show({
        kind: 'download',
        title: iosPwa ? 'Open in Safari' : 'Download ready',
        sub: data.filename || item.name || 'File',
        summary: iosPwa
          ? 'iOS installed apps do not reliably save large movie files. Copy this link, open Safari, paste it, then use Safari Downloads or Files.'
          : 'Tap Open Download. iPhone may save it through Safari Downloads or Files instead of showing a Atrium notification.',
        facts,
      }, actions);
    },

    absoluteDownloadUrl(url) {
      if (!url) return '';
      try { return new URL(url, location.origin).href; }
      catch { return String(url || ''); }
    },

    openDownloadUrl(url) {
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      Alpine.store('app').toast('Opened download page', 'ok');
    },

    copyDownloadLink(url, label = 'Download link copied') {
      if (!url) return;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(url)
          .then(() => Alpine.store('app').toast(label, 'ok', 6000))
          .catch(() => Alpine.store('app').toast(url, 'info', 8000));
      } else {
        Alpine.store('app').toast(url, 'info', 8000);
      }
    },

    downloadKey(item) {
      return item?.root ? `${item.root}:${item.rel}` : (item?.rel || item?.name || '');
    },

    offlineKey(item) {
      if (!item || item.is_dir) return '';
      return window.PiMediaOffline?.fileKey
        ? window.PiMediaOffline.fileKey(this.rootNameForItem(item), item.rel)
        : `file:${this.rootNameForItem(item)}:${item.rel}`;
    },

    isFileOffline(item) {
      const key = this.offlineKey(item);
      return !!key && this.offlineItems.some(row => row.offlineKind === 'file' && row.id === key);
    },

    isFileSavingOffline(item) {
      const key = this.offlineKey(item);
      return !!key && !!this._offlineSaving[key];
    },

    async saveFileOffline(item, e) {
      e?.stopPropagation?.();
      if (!item || item.is_dir || !window.PiMediaOffline?.saveFile) return;
      const key = this.offlineKey(item);
      if (!key || this._offlineSaving[key]) return;
      const label = item.name || item.filename || 'File';
      const rootName = this.rootNameForItem(item);
      const jobId = `file:${rootName}:${item.rel || label}`;
      this._offlineSaving = { ...this._offlineSaving, [key]: true };
      Alpine.store('offlineDownloads')?.upsert({
        id: jobId,
        kind: 'file',
        title: label,
        subtitle: 'Saving file offline',
        status: 'active',
        total: item.size || 1,
      });
      try {
        const data = await API.filesDownloadLink(item.rel, this.rootForItem(item));
        const url = this.absoluteDownloadUrl(data.open_url || data.direct_url || data.url);
        await window.PiMediaOffline.saveFile({ ...item, root: rootName }, url, (progress) => {
          const total = Number(progress.total || item.size || 1);
          const done = Number(progress.saved || progress.bytes || 0);
          Alpine.store('offlineDownloads')?.upsert({
            id: jobId,
            kind: 'file',
            title: label,
            subtitle: total ? `${this.fmtSize(done)} / ${this.fmtSize(total)}` : 'Saving file offline',
            status: 'active',
            done,
            total,
            progress: Math.round((done / Math.max(1, total)) * 100),
          });
        });
        await this.loadOfflineItems();
        Alpine.store('app')._refreshOfflineCounts?.();
        Alpine.store('offlineDownloads')?.complete(jobId, { title: label, subtitle: 'Saved offline' });
        Alpine.store('app').toast(`Saved offline: ${label}`, 'ok', 6000);
      } catch (err) {
        Alpine.store('offlineDownloads')?.fail(jobId, err.message || 'Could not save file offline', { title: label });
        Alpine.store('app').toast(err.message || 'Could not save file offline', 'bad', 7000);
      } finally {
        const next = { ...this._offlineSaving };
        delete next[key];
        this._offlineSaving = next;
      }
    },

    rootForItem(item) {
      return item?.root ? '' : this.root;
    },

    rootNameForItem(item) {
      if (!item) return this.root || 'files';
      const rawRoot = String(item.root || '');
      const named = rawRoot
        ? this.roots.find(root => String(root.path || '') === rawRoot || String(root.name || '') === rawRoot)
        : null;
      return named?.name || rawRoot || this.root || 'files';
    },

    triggerUpload() {
      if (!this.guardWrite()) return;
      const useMobileInput = window.matchMedia?.('(max-width: 760px)').matches;
      const input = useMobileInput
        ? (this.$refs.mobileUploadInput || this.$refs.uploadInput)
        : this.$refs.uploadInput;
      if (!input) return;
      input.value = '';
      input.click();
    },

    async handleUpload(event) {
      const file = event.target.files?.[0];
      if (!file) return;
      this.uploading = true;
      this.uploadError = '';
      try {
        await API.filesUpload(this.path, file, this.root);
        Alpine.store('app').toast(`Uploaded ${file.name}`, 'ok');
        await this.loadDir(this.path);
      } catch (err) {
        Alpine.store('app').toast(err.message, 'bad');
        this.uploadError = err.message;
      } finally {
        this.uploading = false;
      }
    },

    get folderCount() { return this.displayItems.filter(i => i.is_dir).length; },
    get fileCount()   { return this.displayItems.filter(i => !i.is_dir).length; },
    get totalSize()   { return fmtBytes(this.displayItems.reduce((acc, i) => acc + (i.size || 0), 0)); },

    // ── Phase 4: Smart interactions ──────────────────────────

    _isCoarsePointer() {
      try { return window.matchMedia('(pointer: coarse)').matches; }
      catch { return false; }
    },

    // Enhanced click: handles shift-click range, cmd/ctrl toggle, normal nav.
    // Touch devices skip all selection-modifier logic — that's mouse/keyboard
    // territory and previously caused stuck selection mode on iPhone.
    clickEntryAdvanced(item, idx, e) {
      this.closeCtxMenu();

      // Defensive: if the event came from inside the action chip area
      // (kebab button), the action chip's own @click already handled it —
      // don't double-fire.
      const t = e?.target;
      if (t && typeof t.closest === 'function' && t.closest('.fmActions, .fmGridActions')) {
        return;
      }

      // Touch path: simple tap = open / preview. Never enters selection mode
      // from a tap. Long-press on the row still fires `contextmenu`, which
      // opens the full action menu via openCtxMenu().
      if (this._isCoarsePointer()) {
        this.lastClickedIndex = idx;
        this.focusedIndex = idx;
        if (this.selectionMode) {
          this.toggleSelect(item);
          return;
        }
        if (item.is_dir) this.loadDir(item.rel);
        else this.openPreview(item);
        return;
      }

      if (e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        this._shiftSelect(idx);
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        this.selectionMode = true;
        this.toggleSelect(item);
        this.lastClickedIndex = idx;
        this.focusedIndex = idx;
        return;
      }

      this.lastClickedIndex = idx;
      this.focusedIndex = idx;

      if (this.selectionMode) {
        this.toggleSelect(item);
        return;
      }
      this.clickEntry(item);
    },

    // Double-click: folders navigate (same as single), files open preview.
    // On touch devices the single-tap path already opens the item, so a
    // synthetic dblclick from a quick double-tap would double-navigate or
    // re-open the preview — skip it.
    dblClickEntry(item, e) {
      if (this._isCoarsePointer()) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      this.closeCtxMenu();
      if (item.is_dir) this.loadDir(item.rel);
      else this.openPreview(item);
    },

    _shiftSelect(idx) {
      const anchor = this.lastClickedIndex >= 0 ? this.lastClickedIndex : idx;
      const start  = Math.min(anchor, idx);
      const end    = Math.max(anchor, idx);
      const items  = this.displayItems;
      const next   = new Set(this.selected);
      for (let i = start; i <= end; i++) { if (items[i]) next.add(items[i].rel); }
      this.selectionMode = true;
      this.selected = next;
      this.focusedIndex = idx;
    },

    // Context menu
    openCtxMenu(item, idx, e) {
      e.preventDefault();
      e.stopPropagation();
      let x = e.clientX || 0, y = e.clientY || 0;
      if ((!x || !y) && e.currentTarget?.getBoundingClientRect) {
        const rect = e.currentTarget.getBoundingClientRect();
        x = rect.right;
        y = rect.top + rect.height;
      }
      // placeCtxMenu() measures the real menu and keeps it on screen.
      this.ctxMenu.open = true;
      this.ctxMenu.x    = x;
      this.ctxMenu.y    = y;
      this.ctxMenu.item = item;
      this.focusedIndex = idx;
    },

    placeCtxMenu(el, x, y) {
      if (!el) return;
      el.style.visibility = 'hidden';
      this.$nextTick(() => requestAnimationFrame(() => {
        if (this.ctxMenu.open) window.atriumPlaceMenu?.(el, x, y, { margin: 8 });
        el.style.visibility = '';
      }));
    },

    closeCtxMenu() {
      this.ctxMenu.open = false;
    },

    closeKindleChoice() {
      this.kindleChoice = { open: false, item: null, accounts: [] };
    },

    ctxOpen(item) {
      this.closeCtxMenu();
      if (item.is_dir) this.loadDir(item.rel);
      else this.downloadFile(item, null);
    },

    ctxSelect(item) {
      this.closeCtxMenu();
      this.selectionMode = true;
      const next = new Set(this.selected);
      next.add(item.rel);
      this.selected = next;
    },

    ctxCopyPath(item) {
      this.closeCtxMenu();
      const path = '/' + (item.rel || '');
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(path)
          .then(() => Alpine.store('app').toast('Path copied', 'ok'))
          .catch(() => Alpine.store('app').toast(path, 'info', 6000));
      } else {
        Alpine.store('app').toast(path, 'info', 6000);
      }
    },

    fileTypeLabel(item) {
      if (!item) return 'File';
      if (item.is_dir) return 'Folder';
      const ext = (item.name || '').split('.').pop().toLowerCase();
      const map = {
        mkv:'MKV Video', mp4:'MP4 Video', avi:'AVI Video', mov:'MOV Video',
        mp3:'MP3 Audio', flac:'FLAC Audio', aac:'AAC Audio', wav:'WAV Audio',
        jpg:'JPEG Image', jpeg:'JPEG Image', png:'PNG Image', webp:'WebP Image',
        pdf:'PDF Document', epub:'EPUB Book', mobi:'MOBI Book', azw:'AZW Book', azw3:'AZW3 Book',
        txt:'Text File', md:'Markdown', json:'JSON', nfo:'NFO',
        srt:'Subtitle', ass:'Subtitle', zip:'Archive', rar:'Archive',
      };
      return map[ext] || (ext ? ext.toUpperCase() + ' File' : 'File');
    },

    openFileSheet(item, e) {
      e?.stopPropagation?.();
      if (!item) return;
      this.closeCtxMenu();
      const relPath = '/' + (item.rel || item.name || '');
      const facts = [
        { label: 'Type', value: this.fileTypeLabel(item) },
        { label: 'Root', value: item.root || this.root || 'Files' },
        { label: 'Size', value: item.is_dir ? 'Folder' : this.fmtSize(item.size || 0) },
        { label: 'Modified', value: item.mtime ? this.fmtDate(item.mtime) : 'Unknown' },
      ];
      const actions = [
        {
          label: item.is_dir ? 'Open Folder' : 'Preview',
          primary: true,
          handler: () => item.is_dir ? this.loadDir(item.rel) : this.openPreview(item),
        },
        {
          label: 'Download',
          hidden: item.is_dir,
          handler: () => this.downloadFile(item, null),
        },
        {
          label: this.isFileOffline(item) ? 'Saved Offline' : 'Save Offline',
          hidden: item.is_dir || this.isFileOffline(item),
          handler: () => this.saveFileOffline(item, null),
        },
        {
          label: 'Send to Kindle',
          hidden: !this.isEbook(item),
          handler: () => this.prepareSendItemToKindle(item),
        },
        {
          label: 'Rename',
          handler: () => this.startInlineRename(item, null),
        },
        {
          label: 'Select',
          handler: () => this.ctxSelect(item),
        },
        {
          label: 'Copy Path',
          handler: () => Alpine.store('mediaDetail').copy(relPath, 'Path copied'),
        },
        {
          label: 'Delete',
          danger: true,
          handler: () => this.openDelete(item, null),
        },
      ];
      Alpine.store('mediaDetail').show({
        kind: item.is_dir ? 'folder' : 'file',
        title: item.name || 'File',
        sub: [this.fileTypeLabel(item), item.root || this.root].filter(Boolean).join(' · '),
        summary: item.is_dir ? 'Folder actions' : 'File actions',
        facts,
        path: relPath,
      }, actions);
    },

    // Preview modal
    openPreview(item) {
      this.closeCtxMenu();
      this.preview.item = item;
      this.preview.open = true;
    },

    closePreview() {
      this.preview.open = false;
      this.preview.item = null;
    },

    get previewLabel() {
      if (!this.preview.item) return 'File';
      if (this.preview.item.is_dir) return 'Folder';
      const ext = (this.preview.item.name || '').split('.').pop().toLowerCase();
      const map = {
        mkv:'MKV Video', mp4:'MP4 Video', avi:'AVI Video', mov:'MOV Video',
        mp3:'MP3 Audio', flac:'FLAC Audio', aac:'AAC Audio', wav:'WAV Audio',
        jpg:'JPEG Image', jpeg:'JPEG Image', png:'PNG Image', webp:'WebP Image',
        pdf:'PDF Document', txt:'Text File', md:'Markdown', json:'JSON', nfo:'NFO',
        srt:'Subtitle', ass:'Subtitle', zip:'Archive', rar:'Archive',
      };
      return map[ext] || (ext ? ext.toUpperCase() + ' File' : 'File');
    },

    // Inline rename
    startInlineRename(item, e) {
      e?.stopPropagation();
      this.closeCtxMenu();
      this.cancelInlineRename();
      this.inlineRenameItem  = item;
      this.inlineRenameValue = item.name;
      this.renameError       = '';
    },

    async commitInlineRename() {
      if (!this.inlineRenameItem || this.inlineRenaming) return;
      const val = this.inlineRenameValue.trim();
      if (!val || val === this.inlineRenameItem.name) { this.cancelInlineRename(); return; }
      this.inlineRenaming = true;
      try {
        await API.filesRename(this.inlineRenameItem.rel, val, this.rootForItem(this.inlineRenameItem));
        Alpine.store('app').toast('Renamed', 'ok');
        await this.loadDir(this.path);
      } catch (err) {
        Alpine.store('app').toast(err.message, 'bad');
      } finally {
        this.inlineRenameItem  = null;
        this.inlineRenameValue = '';
        this.inlineRenaming    = false;
      }
    },

    cancelInlineRename() {
      if (this.inlineRenaming) return;
      this.inlineRenameItem  = null;
      this.inlineRenameValue = '';
    },

    // Keyboard navigation (wired via @keydown.window on the files tab div)
    handleKeyDown(e) {
      if (this._isTypingTarget(e.target)) return;
      if (e.key === 'Escape') {
        if (this.preview.open)     { this.closePreview();       return; }
        if (this.ctxMenu.open)     { this.closeCtxMenu();       return; }
        if (this.inlineRenameItem) { this.cancelInlineRename(); return; }
        if (this.selectionMode)    { this.clearSelection();     return; }
        return;
      }
      const items = this.displayItems;
      if (!items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        this.focusedIndex = this.focusedIndex < 0 ? 0 : Math.min(this.focusedIndex + 1, items.length - 1);
        this._scrollFocusedIntoView();
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        this.focusedIndex = this.focusedIndex < 0 ? 0 : Math.max(0, this.focusedIndex - 1);
        this._scrollFocusedIntoView();
        return;
      }
      if (e.key === 'Enter') {
        const item = items[this.focusedIndex]; if (!item) return;
        e.preventDefault();
        if (item.is_dir) this.loadDir(item.rel); else this.downloadFile(item, null);
        return;
      }
      if (e.key === ' ') {
        const item = items[this.focusedIndex]; if (!item) return;
        e.preventDefault();
        this.openPreview(item);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        const item = items[this.focusedIndex]; if (!item) return;
        e.preventDefault();
        this.openDelete(item, null);
        return;
      }
      if (e.key === 'F2') {
        const item = items[this.focusedIndex]; if (!item) return;
        e.preventDefault();
        this.startInlineRename(item, null);
        return;
      }
      if ((e.key === 'a' || e.key === 'A') && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        this.selectionMode = true;
        this.selectAll();
        return;
      }
    },

    _isTypingTarget(target) {
      const tag = target?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
    },

    _scrollFocusedIntoView() {
      this.$nextTick(() => {
        const el = document.querySelector(`[data-file-idx="${this.focusedIndex}"]`);
        el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
    },

    isEbook(item) {
      if (!item || item.is_dir) return false;
      const name = (item.name || '').toLowerCase();
      const ext = name.split('.').pop();
      // Tightly scope to actual ebook containers — keeps the Send-to-Kindle
      // action off random .txt/.html files that happen to live in Books/.
      return ['epub', 'pdf', 'mobi', 'azw', 'azw3'].includes(ext);
    },

    sendKindleKey(item) {
      return item?.rel || item?.name || '';
    },

    async prepareSendItemToKindle(item) {
      if (!item || item.is_dir) return;
      const status = await API.kindleLinkGet().catch(() => ({}));
      if (!status.configured) {
        Alpine.store('app').toast('Send to Kindle not configured on the server', 'warn');
        return;
      }
      if (!status.linked) {
        Alpine.store('app').toast('Link your Kindle address first', 'info');
        Alpine.store('app').pendingSettingsSection = 'kindle';
        Alpine.store('app').showTab('settings');
        return;
      }
      const accounts = Array.isArray(status.kindle_emails) ? status.kindle_emails : [];
      if (accounts.length > 1) {
        this.kindleChoice = { open: true, item, accounts };
        this.preview.open = false;
        this.closeCtxMenu();
        return;
      }
      await this.sendItemToKindle(item, { kindle_email: accounts[0]?.email || status.kindle_email || '' });
    },

    async sendItemToKindle(item, opts = {}) {
      if (!item || item.is_dir) return;
      const key = this.sendKindleKey(item);
      if (this._kindleSending[key]) return;

      if (!this.rootPath) {
        Alpine.store('app').toast('Cannot resolve file path', 'bad');
        return;
      }
      const abs = this.rootPath.replace(/\/$/, '') + '/' + item.rel;
      const title = item.name.replace(/\.[^.]+$/, '');

      this._kindleSending = { ...this._kindleSending, [key]: true };
      try {
        const res = await API.bookSendToKindle(abs, title, opts);
        const count = Array.isArray(res.kindle_emails) ? res.kindle_emails.length : 1;
        Alpine.store('app').toast(count > 1 ? `Sent to ${count} Kindle accounts: ${item.name}` : `Sent to Kindle: ${item.name}`, 'ok', 5000);
        this.closeKindleChoice();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._kindleSending };
        delete d[key];
        this._kindleSending = d;
      }
    },

    fmtSize: fmtBytes,
    fmtDate,
  };
}
