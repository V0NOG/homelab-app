(() => {
  class YouTubeProfile {
    constructor(identity, legacy, onChange, onError) {
      this.key = identity ? 'pimedia.youtube.profile:' + identity : '';
      this.token = API.cacheIdentity();
      this.legacy = legacy;
      this.onChange = onChange;
      this.onError = onError;
      this.pending = [];
      this.queue = Promise.resolve();
      this.base = legacy;
      try {
        const cached = this.key && JSON.parse(localStorage.getItem(this.key) || 'null');
        if (cached) { this.base = cached; this.imported = true; }
      } catch {}
    }

    get state() {
      return this.pending.reduce((profile, change) => this.apply(profile, change), this.base);
    }

    apply(profile, change) {
      const { kind, video, channel, theater } = change;
      if (kind === 'watch') {
        const previous = profile.history.find(row => row.id === video.id);
        return { ...profile, history: [{ ...video, completed: video.completed || !!previous?.completed },
          ...profile.history.filter(row => row.id !== video.id)].slice(0, 40) };
      }
      if (kind === 'clear-history') return { ...profile, history: [], interests: [] };
      if (kind === 'dismiss') {
        const id = change.dismissed_video;
        return { ...profile, dismissed: [id, ...(profile.dismissed || []).filter(item => item !== id)].slice(0, 500) };
      }
      if (kind === 'interest') return profile;
      if (kind === 'theater') return { ...profile, theater };
      const remaining = profile.follows.filter(row => row.id !== channel.id);
      return { ...profile, follows: kind === 'follow' ? [channel, ...remaining] : remaining };
    }

    store(snapshot) {
      this.base = snapshot;
      this.imported = true;
      try { localStorage.setItem(this.key, JSON.stringify(snapshot)); } catch {}
    }

    enqueue(task) {
      const next = this.queue.then(task);
      this.queue = next.catch(() => {});
      return next;
    }

    active() {
      return !!this.key && API.cacheIdentity() === this.token;
    }

    async syncBase() {
      if (this.imported) return API.ytProfile();
      try {
        return await API.ytProfileChange({ kind: 'import', legacy: this.legacy });
      } catch (error) {
        if (error.status !== 422) throw error;
        return API.ytProfile();
      }
    }

    refresh() {
      if (this.refreshing) return this.refreshing;
      this.refreshing = this.enqueue(async () => {
        if (!this.active()) return;
        const previous = this.state;
        const snapshot = await this.syncBase();
        if (!this.active()) return;
        this.store(snapshot);
        this.onChange(previous, this.state);
      }).catch(() => {}).finally(() => { this.refreshing = null; });
      return this.refreshing;
    }

    change(change) {
      if (!this.active()) return;
      const previous = this.state;
      this.pending.push(change);
      this.onChange(previous, this.state, change.kind);
      this.enqueue(async () => {
        if (!this.active()) { this.pending = this.pending.filter(item => item !== change); return; }
        const before = this.state;
        try {
          if (!this.imported) {
            const base = await this.syncBase();
            if (!this.active()) return;
            this.store(base);
          }
          if (!this.active()) return;
          const snapshot = await API.ytProfileChange(change);
          if (this.active()) this.store(snapshot);
        } catch (error) {
          if (this.active()) this.onError(change.kind, error);
        } finally {
          this.pending = this.pending.filter(item => item !== change);
          this.onChange(before, this.state, change.kind);
        }
      });
    }
  }

  window.PiMediaYouTubeProfile = YouTubeProfile;
})();
