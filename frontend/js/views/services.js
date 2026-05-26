function servicesView() {
  return {
    section: 'health',

    // Health
    health: null,
    healthLoading: false,

    // Storage
    storage: null,
    storageLoading: false,
    storageCategories: null,
    categoriesLoading: false,

    // Navidrome link
    navLinked: false,
    navUrl: '',
    navUser: '',
    navPass: '',
    navLinkLoading: false,
    navLinkHint: '',

    // Library status
    libraryStatus: null,
    refreshing: false,

    async init() {
      await this.loadHealth();
      await this._checkNavLink();
    },

    async loadHealth() {
      this.healthLoading = true;
      try {
        this.health = await API.servicesHealth();
      } catch { this.health = null; }
      finally { this.healthLoading = false; }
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
        this.libraryStatus = await API.jellyfinLibraryStatus();
      } catch { this.libraryStatus = null; }
    },

    async refreshLibrary() {
      this.refreshing = true;
      try {
        await API.jellyfinRefresh();
        Alpine.store('app').toast('Library refresh triggered', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this.refreshing = false;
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

    async refreshStorageCategories() {
      this.categoriesLoading = true;
      try {
        this.storageCategories = await API.storageCategoriesRefresh();
      } catch { /* keep prior data on failure */ }
      finally { this.categoriesLoading = false; }
    },

    async switchSection(s) {
      this.section = s;
      if (s === 'health') await this.loadHealth();
      if (s === 'storage') await this.loadStorage();
      if (s === 'library') await this.loadLibrary();
      if (s === 'navidrome') await this._checkNavLink();
    },

    get username() { return Alpine.store('app').user?.username || Alpine.store('app').user?.sub || ''; },
    get role() { return Alpine.store('app').role || ''; },
  };
}
