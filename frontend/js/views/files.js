function filesView() {
  return {
    path: '',
    root: '',
    roots: [],
    items: [],
    loading: false,
    breadcrumbs: [],
    viewMode: 'list',
    sortBy: 'name',
    sortAsc: true,
    filterText: '',
    searchQ: '',
    searchResults: [],
    searching: false,

    // Selection mode
    selectionMode: false,
    selected: new Set(),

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

    async init() {
      try {
        const data = await API.filesRoots();
        this.roots = data.roots || [];
        this.root = this.roots[0]?.name || '';
      } catch { this.roots = []; }
      await this.loadDir('');
    },

    async switchRoot(name) {
      this.root = name;
      await this.loadDir('');
    },

    async loadDir(rel) {
      this.path = rel;
      this.loading = true;
      this.filterText = '';
      this.searchQ = '';
      this.searchResults = [];
      this.selectionMode = false;
      this.selected = new Set();
      try {
        const data = await API.filesList(rel, this.root);
        this.items = data.items || [];
        this._buildBreadcrumbs(rel);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
        this.items = [];
      } finally {
        this.loading = false;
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
      }
    },

    toggleSelect(item) {
      const s = new Set(this.selected);
      if (s.has(item.rel)) s.delete(item.rel);
      else s.add(item.rel);
      this.selected = s;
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
      const rels = [...this.selected];
      let ok = 0, fail = 0;
      for (const rel of rels) {
        try {
          await API.filesDelete(rel);
          ok++;
        } catch { fail++; }
      }
      if (ok) Alpine.store('app').toast(`Deleted ${ok} item${ok !== 1 ? 's' : ''}`, 'ok');
      if (fail) Alpine.store('app').toast(`Failed to delete ${fail}`, 'bad');
      this.clearSelection();
      await this.loadDir(this.path);
    },

    openRename(item, e) {
      e?.stopPropagation();
      this.renameItem = item;
      this.renameValue = item.name;
      this.renameError = '';
      this.renameOpen = true;
    },

    async confirmRename() {
      if (!this.renameValue.trim()) { this.renameError = 'Name cannot be empty'; return; }
      try {
        await API.filesRename(this.renameItem.rel, this.renameValue.trim());
        this.renameOpen = false;
        Alpine.store('app').toast('Renamed', 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        this.renameError = e.message;
      }
    },

    openDelete(item, e) {
      e?.stopPropagation();
      this.deleteItem = item;
      this.deleteOpen = true;
    },

    async confirmDelete() {
      try {
        await API.filesDelete(this.deleteItem.rel);
        this.deleteOpen = false;
        Alpine.store('app').toast('Deleted', 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      }
    },

    openMkdir() {
      this.mkdirName = '';
      this.mkdirError = '';
      this.mkdirOpen = true;
    },

    async confirmMkdir() {
      if (!this.mkdirName.trim()) { this.mkdirError = 'Name cannot be empty'; return; }
      try {
        await API.filesMkdir(this.path, this.mkdirName.trim());
        this.mkdirOpen = false;
        Alpine.store('app').toast('Folder created', 'ok');
        await this.loadDir(this.path);
      } catch (e) {
        this.mkdirError = e.message;
      }
    },

    async downloadFile(item, e) {
      e?.stopPropagation();
      try {
        await API.filesDownload(item.rel);
      } catch (err) {
        Alpine.store('app').toast(err.message, 'bad');
      }
    },

    triggerUpload() {
      this.$refs.uploadInput.value = '';
      this.$refs.uploadInput.click();
    },

    async handleUpload(event) {
      const file = event.target.files?.[0];
      if (!file) return;
      this.uploading = true;
      this.uploadError = '';
      try {
        await API.filesUpload(this.path, file);
        Alpine.store('app').toast(`Uploaded ${file.name}`, 'ok');
        await this.loadDir(this.path);
      } catch (err) {
        Alpine.store('app').toast(err.message, 'bad');
        this.uploadError = err.message;
      } finally {
        this.uploading = false;
      }
    },

    fmtSize: fmtBytes,
    fmtDate,
  };
}
