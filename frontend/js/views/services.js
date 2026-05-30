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
    navUnlinkLoading: false,
    navLinkHint: '',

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

    // Library status
    libraryStatus: null,
    refreshing: false,

    async init() {
      const pending = Alpine.store('app').pendingSettingsSection;
      if (pending) {
        Alpine.store('app').pendingSettingsSection = '';
        await this.switchSection(pending);
      } else {
        await this.loadHealth();
        await this._checkNavLink();
      }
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
        this.libraryStatus = this.normalizeLibraryStatus(await API.jellyfinLibraryStatus());
      } catch { this.libraryStatus = null; }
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
      if (s === 'kindle') await this._checkKindleLink();
    },

    get username() { return Alpine.store('app').user?.username || Alpine.store('app').user?.sub || ''; },
    get role() { return Alpine.store('app').role || ''; },
  };
}
