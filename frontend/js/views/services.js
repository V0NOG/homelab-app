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

    // E-Readers — Kobo (Send2Ereader browser receiver) state
    ereaderLoading: false,
    koboList: [],
    koboReceiverUrl: '',
    koboLanReceiverUrl: '',
    koboPublicEnabled: false,
    koboPublicState: 'missing',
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
    adminUserForm: { username: '', password: '', admin: false, services: { jellyfin: true, audiobookshelf: true, navidrome: false } },
    adminUserHint: '',
    addUserOpen: false,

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
      if (s === 'ereaders') await this.loadEReaders();
      if (s === 'users') await this.loadAdminUsers();
    },

    get username() { return Alpine.store('app').user?.username || Alpine.store('app').user?.sub || ''; },
    get role() { return Alpine.store('app').role || ''; },
    get isAdmin() { return !!Alpine.store('app').isAdmin; },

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
    async pairKobo() {
      const code = (this.koboCodeInput || '').trim().toUpperCase();
      if (!code) { Alpine.store('app').toast('Enter the code shown on your Kobo', 'warn'); return; }
      try {
        const res = await API.koboPair({ code, label: this.koboNewLabel || 'Kobo', kepubify: this.koboNewKepubify });
        this.koboList = res.devices || this.koboList;
        this.koboCodeInput = ''; this.koboNewLabel = ''; this.koboNewKepubify = false; this.addKoboOpen = false;
        Alpine.store('app').toast('Kobo paired', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad', 6000);
      }
    },
    async renameKobo(d) {
      const label = prompt('Rename this Kobo', d.label || 'Kobo');
      if (!label) return;
      try {
        const res = await API.koboDeviceUpdate(d.id, { label });
        this.koboList = res.devices || this.koboList;
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async toggleKoboKepubify(d) {
      try {
        const res = await API.koboDeviceUpdate(d.id, { kepubify: !d.kepubify });
        this.koboList = res.devices || this.koboList;
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async testKobo(d) {
      this._setBusy(d.id, true);
      try {
        const res = await API.koboDeviceTest(d.id);
        Alpine.store('app').toast(res.message, res.online ? 'ok' : 'warn', 6000);
        await this.loadKobo();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this._setBusy(d.id, false);
      }
    },
    async removeKobo(d) {
      if (!confirm(`Remove ${d.label || 'this Kobo'}? You can re-pair it later.`)) return;
      this._setBusy(d.id, true);
      try {
        const res = await API.koboDeviceRemove(d.id);
        this.koboList = res.devices || [];
        Alpine.store('app').toast('Kobo removed', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        this._setBusy(d.id, false);
      }
    },
    copyReceiverUrl() {
      try { navigator.clipboard?.writeText(this.koboLanReceiverUrl || this.koboReceiverUrl); Alpine.store('app').toast('Receiver URL copied', 'ok'); }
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
      const configured = ['jellyfin', 'audiobookshelf', 'navidrome'].filter(k => caps[k]?.supported).length;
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
      };
    },
    async createAdminUser() {
      if (!this.isAdmin) return;
      this.adminUserHint = 'Creating…';
      try {
        const res = await API.adminUserCreate(this.adminUserForm);
        this.adminUserHint = res.success ? 'Created in all supported services' : 'Created with service warnings';
        this.adminUserForm = { username: '', password: '', admin: false, services: { ...this.adminUserForm.services } };
        this.addUserOpen = false;
        await this.loadAdminUsers();
        Alpine.store('app').toast(this.adminUserHint, res.success ? 'ok' : 'warn');
      } catch (e) {
        this.adminUserHint = 'Error: ' + e.message;
        Alpine.store('app').toast(e.message, 'bad');
      }
    },
    async changeAdminPassword(row) {
      this.closeMenus();
      const password = prompt(`New password for ${row.username} (min 10 chars, mixed case + a number)`);
      if (!password) return;
      try {
        const res = await API.adminUserPassword(row.username, password);
        Alpine.store('app').toast(res.success ? 'Password updated' : 'Password updated with service warnings', res.success ? 'ok' : 'warn');
        await this.loadAdminUsers();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async setAdminUserEnabled(row, enabled) {
      this.closeMenus();
      try {
        const res = await API.adminUserEnabled(row.username, enabled);
        Alpine.store('app').toast(res.success ? (enabled ? 'User enabled' : 'User disabled') : 'Updated with service warnings', res.success ? 'ok' : 'warn');
        await this.loadAdminUsers();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    async deleteAdminUser(row) {
      this.closeMenus();
      if (row.username === this.username) {
        Alpine.store('app').toast('You cannot delete your own account', 'warn');
        return;
      }
      const confirmName = prompt(`Type ${row.username} to remove their service accounts. Media files are NOT deleted.`);
      if (confirmName !== row.username) return;
      try {
        const res = await API.adminUserDelete(row.username, confirmName);
        Alpine.store('app').toast(res.success ? 'User deleted' : 'Deleted with service warnings', res.success ? 'ok' : 'warn');
        await this.loadAdminUsers();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
  };
}
