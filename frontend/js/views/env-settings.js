// Settings → Environment: admin view of PiMedia's environment keys.
// Nested inside the services() settings component; values are saved as
// overrides on the server and apply after a PiMedia restart.
function envSettings() {
  return {
    envItems: [],
    envLoading: false,
    envError: '',
    envQuery: '',
    envGroup: 'All',
    envDrafts: {},
    envRevealed: {},
    envSaving: false,
    envPendingRestart: false,
    envRestarting: false,
    envOverridesFile: '',
    _envLoaded: false,

    async envLoad(force = false) {
      if (this.envLoading || (this._envLoaded && !force)) return;
      this.envLoading = true;
      this.envError = '';
      try {
        const res = await API.adminEnv();
        this.envItems = res.items || [];
        this.envOverridesFile = res.overrides_file || '';
        this.envPendingRestart = !!res.pending_restart;
        this._envLoaded = true;
      } catch (e) {
        this.envError = e.message || 'Could not load environment keys';
      } finally {
        this.envLoading = false;
      }
    },

    envGroups() {
      return ['All', ...new Set(this.envItems.map(i => i.group))];
    },

    envFiltered() {
      const q = this.envQuery.trim().toLowerCase();
      return this.envItems.filter(i =>
        (this.envGroup === 'All' || i.group === this.envGroup) &&
        (!q || i.key.toLowerCase().includes(q) || i.group.toLowerCase().includes(q)));
    },

    envSections() {
      const by = new Map();
      for (const item of this.envFiltered()) {
        if (!by.has(item.group)) by.set(item.group, []);
        by.get(item.group).push(item);
      }
      return [...by.entries()].map(([group, items]) => ({ group, items }));
    },

    envIsDirty(key) { return Object.prototype.hasOwnProperty.call(this.envDrafts, key); },
    envDirtyCount() { return Object.keys(this.envDrafts).length; },

    envShown(item) {
      if (this.envIsDirty(item.key)) return this.envDrafts[item.key] ?? '';
      if (item.secret && this.envRevealed[item.key] !== undefined) return this.envRevealed[item.key];
      return item.value;
    },

    envMasked(item) {
      return item.secret && item.set && !this.envIsDirty(item.key) && this.envRevealed[item.key] === undefined;
    },

    envEdit(item, value) {
      const original = item.secret ? this.envRevealed[item.key] : item.value;
      if (original !== undefined && value === original) {
        const next = { ...this.envDrafts };
        delete next[item.key];
        this.envDrafts = next;
      } else {
        this.envDrafts = { ...this.envDrafts, [item.key]: value };
      }
    },

    envFocusSecret(item, el) {
      // Editing a masked secret starts from empty rather than the mask dots.
      if (this.envMasked(item)) { this.envEdit(item, ''); el.value = ''; }
    },

    async envToggleReveal(item) {
      if (this.envRevealed[item.key] !== undefined) {
        const next = { ...this.envRevealed };
        delete next[item.key];
        this.envRevealed = next;
        return;
      }
      try {
        const res = await API.adminEnvReveal(item.key);
        this.envRevealed = { ...this.envRevealed, [item.key]: res.value };
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not reveal value', 'bad');
      }
    },

    async envCopy(item) {
      try {
        let value = this.envShown(item);
        if (this.envMasked(item)) value = (await API.adminEnvReveal(item.key)).value;
        await navigator.clipboard.writeText(value);
        Alpine.store('app').toast(`${item.key} copied`, 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Copy failed', 'bad');
      }
    },

    envDiscard() { this.envDrafts = {}; },

    async envReset(item) {
      await this._envSave({ [item.key]: null }, `${item.key} reset to the environment value`);
    },

    async envSave() {
      if (!this.envDirtyCount()) return;
      await this._envSave({ ...this.envDrafts }, `Saved ${this.envDirtyCount()} change${this.envDirtyCount() === 1 ? '' : 's'}`);
    },

    async _envSave(values, message) {
      this.envSaving = true;
      try {
        const res = await API.adminEnvSave(values);
        this.envItems = res.items || this.envItems;
        this.envPendingRestart = true;
        this.envDrafts = {};
        this.envRevealed = {};
        Alpine.store('app').toast(message + '. Restart PiMedia to apply.', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save', 'bad');
      } finally {
        this.envSaving = false;
      }
    },

    async envRestart() {
      if (!await Alpine.store('app').confirm({ title: 'Restart PiMedia?', message: 'Everyone using PiMedia is disconnected for a few seconds. Pages reconnect by themselves.', confirmLabel: 'Restart', icon: 'restart' })) return;
      this.envRestarting = true;
      try {
        await API.adminEnvRestart();
      } catch (e) {
        this.envRestarting = false;
        Alpine.store('app').toast(e.message || 'Restart failed', 'bad');
        return;
      }
      const started = Date.now();
      await new Promise(r => setTimeout(r, 2500));
      while (Date.now() - started < 90000) {
        try {
          const r = await fetch('/health', { cache: 'no-store' });
          if (r.ok) break;
        } catch { /* still restarting */ }
        await new Promise(r => setTimeout(r, 1500));
      }
      this.envRestarting = false;
      this.envPendingRestart = false;
      await this.envLoad(true);
      Alpine.store('app').toast('PiMedia restarted with the new settings', 'ok');
    },

    envSourceLabel(item) {
      return { override: 'Set here', environment: 'From .env', default: 'Default' }[item.source] || item.source;
    },
  };
}
