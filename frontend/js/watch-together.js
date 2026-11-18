/* Watch Together shares a clock, never another account's media credentials.
 * Dormant until opened. One long poll per member, no whole-library scans. */
document.addEventListener('alpine:init', () => {
  const A = window.Alpine;
  const player = () => A.store('player');
  const account = () => localStorage.getItem('hl_token') || '';
  const key = m => m ? `${m.kind}:${m.id}` : '';
  A.store('watchTogether', {
    open: false, busy: false, loadingRooms: false, rooms: [], session: null,
    error: '', notice: '', needsTap: false, connected: true,
    _epoch: 0, _received: 0, _opening: false, _sending: false, _applying: false,
    _timer: null, _roomTimer: null, _commandTimer: null, _pending: null,
    currentMedia() {
      const p = player();
      if (!p?.open || p.local || !p.item?.id) return null;
      return { kind: p.item.type === 'youtube' ? 'youtube' : 'library', id: p.item.id, title: p.title() };
    },
    feedback(message) {
      this.notice = message;
      clearTimeout(this._noticeTimer);
      this._noticeTimer = setTimeout(() => { this.notice = ''; }, 6000);
      A.store('app')?.toast?.(message, 'info');
    },
    async show() {
      if (player()?.fullscreen) await player().exitFullscreen();
      this.open = true; this.error = '';
      await A.nextTick();
      if (!this.open) return;
      document.getElementById('watchTogetherDialog')?.showModal();
      if (!this.session) this.refreshRooms();
      clearInterval(this._roomTimer);
      this._roomTimer = setInterval(() => { if (!this.session) this.refreshRooms(); }, 5000);
    },
    hide() {
      this.open = false;
      clearInterval(this._roomTimer); this._roomTimer = null;
      document.getElementById('watchTogetherDialog')?.close();
    },
    async refreshRooms() {
      if (this.loadingRooms) return;
      const token = account();
      this.loadingRooms = true;
      try {
        const data = await API.watchTogetherRooms();
        if (token === account() && this.open) this.rooms = data.items || [];
      } catch (e) { if (token === account()) this.error = e.message; }
      finally { this.loadingRooms = false; }
    },
    position() {
      const s = this.session;
      return s ? s.position + (s.playing ? Math.max(0, performance.now() - this._received) / 1000 * s.rate : 0) : 0;
    },
    accept(s) {
      if (this.session && s.id === this.session.id && s.revision < this.session.revision) return;
      const before = this.session;
      if (before?.id === s.id) {
        const remaining = new Set(s.members.map(m => m.id));
        const left = before.members.filter(m => !remaining.has(m.id));
        if (left.length) this.feedback(`${left.map(m => m.name).join(', ')} left Watch Together`);
      }
      this.session = s; this._received = performance.now(); this.connected = true;
    },
    async start() {
      const media = this.currentMedia();
      if (!media || this.busy || this.session) return;
      const token = account();
      this.busy = true; this.error = '';
      try {
        const state = { position: player().video()?.currentTime || 0, playing: !player().paused, rate: player().speed || 1 };
        const { session } = await API.watchTogetherCreate(media);
        if (token !== account()) return;
        this.begin(session);
        this._pending = state;
        await this.send();
        this.feedback('Watch Together started. Others can join from Watch.');
      } catch (e) { if (token === account()) this.error = e.message; }
      finally { this.busy = false; }
    },
    async join(id) {
      if (this.busy || this.session) return;
      const token = account();
      this.busy = true; this.error = '';
      try {
        const { session } = await API.watchTogetherJoin(id);
        if (token !== account()) return;
        this.begin(session);
        await this.sync();
        this.hide();
        this.feedback('Joined Watch Together');
      } catch (e) { if (token === account()) this.error = e.message; }
      finally { this.busy = false; }
    },
    begin(s) {
      this._epoch++; this._account = account(); this.accept(s);
      clearInterval(this._timer);
      this._timer = setInterval(() => this.sync(), 1500);
      this.poll(this._epoch);
    },
    async poll(epoch) {
      while (this.session && epoch === this._epoch && account() === this._account) {
        try {
          const { session } = await API.watchTogetherState(this.session.id, this.session.revision);
          if (epoch !== this._epoch || account() !== this._account) return;
          // Commands are serialized; their response will carry any conflict.
          if (!this._sending && !this._pending) { this.accept(session); await this.sync(); }
          else await new Promise(resolve => setTimeout(resolve, 150));
        } catch (e) {
          if (epoch !== this._epoch) return;
          if ([401, 403, 410].includes(e.status)) {
            if (this._leaving) return;
            const message = e.status === 410 ? 'The host ended Watch Together, or the session expired' : 'You are no longer connected to Watch Together';
            this.reset(); player()?.video()?.pause(); this.feedback(message); return;
          }
          this.connected = false;
          await new Promise(resolve => setTimeout(resolve, 2500));
        }
      }
    },
    async sync() {
      const s = this.session, p = player();
      if (!s || !p || this._opening || this._sending || this._pending || this._selecting || !this.connected || document.hidden) return;
      if (account() !== this._account) { this.reset(); return; }
      if (key(this.currentMedia()) !== key(s.media)) {
        if (this._failedMedia === key(s.media)) return;
        const epoch = this._epoch;
        this._opening = true;
        try {
          const ownOptions = this._playOptions?.key === key(s.media) ? this._playOptions.options : {};
          this._playOptions = null;
          const opts = { item: { id: s.media.id, title: s.media.title, type: s.media.kind === 'youtube' ? 'youtube' : 'movie' },
            ...ownOptions, together: true, start: this.position() };
          if (s.media.kind === 'youtube' && !opts.external) {
            const external = {
              resolve: async (position, fresh, avoid) => {
                const data = await API.ytPlay(s.media.id, external.quality || 1080, fresh, avoid);
                return { ...data, item: { id: s.media.id, type: 'youtube', title: data.title || s.media.title },
                  start_seconds: position, release: () => API.ytStop(data.token).catch(() => {}) };
              },
            };
            opts.external = external;
          }
          await p.play(s.media.id, opts);
          if (epoch !== this._epoch) return;
          if (p.error) { this.error = p.error; this._failedMedia = key(s.media); return; }
        } finally { this._opening = false; }
      }
      if (this.session !== s) return;
      const v = p.video();
      if (!v || p.loading || p.closing || p.scrubbing || this._applying || !v.readyState) return;
      this._applying = true;
      try {
        const target = Math.min(this.position(), Number.isFinite(v.duration) ? Math.max(0, v.duration - .05) : Infinity);
        if (Math.abs(v.currentTime - target) > 1.5) v.currentTime = target;
        p.speed = s.rate; v.playbackRate = s.rate;
        if (!s.playing) { v.pause(); this.needsTap = false; }
        else if (v.paused && !this.needsTap) {
          try { await v.play(); } catch (e) { if (e.name === 'NotAllowedError') this.needsTap = true; }
        }
      } finally { this._applying = false; }
    },
    resume() {
      this.needsTap = false;
      const v = player()?.video();
      if (v && this.session?.playing) v.play().then(() => this.sync()).catch(() => { this.needsTap = true; });
    },
    changed(event) {
      const s = this.session, p = player(), v = p?.video();
      if (!s || !v || !this.connected || this._opening || this._applying || p._togetherReload || p.loading || p.closing || p._backgroundActive || document.hidden ||
          !v.readyState || key(this.currentMedia()) !== key(s.media)) return;
      // Media events also fire for remote updates and buffering. Compare the
      // resulting state to the shared clock to prevent command echo loops.
      if (event === 'seeked' && (p.scrubbing || Math.abs(v.currentTime - this.position()) < 1.6)) return;
      if (['play', 'pause'].includes(event) && !v.paused === s.playing) return;
      if (event === 'ratechange' && v.playbackRate === s.rate) return;
      this.needsTap = false;
      this._pending = { position: v.currentTime, playing: !v.paused && !v.ended, rate: v.playbackRate };
      clearTimeout(this._commandTimer);
      this._commandTimer = setTimeout(() => this.send(), 80);
    },
    async send() {
      if (this._sending || !this._pending || !this.session) return;
      const epoch = this._epoch, id = this.session.id;
      const command = this._pending; this._pending = null; this._sending = true;
      try {
        const { session } = await API.watchTogetherPlayback(id, { ...command, revision: this.session.revision });
        if (epoch === this._epoch) this.accept(session);
      } catch (e) {
        if (epoch !== this._epoch) return;
        this.error = e.status === 409 ? '' : e.message;
        try { const { session } = await API.watchTogetherState(id); if (epoch === this._epoch) this.accept(session); } catch {}
      } finally {
        if (epoch === this._epoch) { this._sending = false; if (this._pending) this.send(); else this.sync(); }
      }
    },
    async select(media, options = null) {
      if (!this.session || this.busy) return;
      const epoch = this._epoch;
      this.busy = true; this.error = ''; this._selecting = true;
      this._playOptions = options ? { key: key(media), options } : null;
      try {
        const { session } = await API.watchTogetherSelect(this.session.id, { media, revision: this.session.revision });
        if (epoch === this._epoch) { this._selecting = false; this.accept(session); await this.sync(); }
      } catch (e) { if (epoch === this._epoch) { this.error = e.message; this.feedback(e.message); } }
      finally { this.busy = false; this._selecting = false; }
    },
    reset() {
      this._epoch++; clearInterval(this._timer); clearTimeout(this._commandTimer);
      clearTimeout(this._noticeTimer); this.notice = ''; this.error = ''; this._account = '';
      this._timer = this._commandTimer = null;
      this.session = null; this._pending = null; this._sending = false; this.needsTap = false;
      this._failedMedia = '';
      this._selecting = false; this._playOptions = null;
      this._leaving = false;
      this._opening = this._applying = false; this.connected = true;
    },
    async leave() {
      const s = this.session;
      if (!s) return true;
      if (this._leaving) return false;
      const epoch = this._epoch;
      this._leaving = true;
      let disconnected = false;
      try { await API.watchTogetherLeave(s.id); }
      catch (e) { disconnected = ![403, 410].includes(e.status); }
      if (epoch !== this._epoch) return false;
      this.reset();
      this.feedback(disconnected ? 'Disconnected here. The server could not confirm leaving the session.'
        : s.isHost ? 'You ended Watch Together' : 'You left Watch Together');
      if (this.open) this.refreshRooms();
      return true;
    },
  });
  const checkAccount = () => {
    const store = A.store('watchTogether');
    if (store._account && store._account !== account()) { store.reset(); store.hide(); store.rooms = []; }
  };
  window.addEventListener('pimedia:auth-ready', checkAccount);
  window.addEventListener('pimedia:access-changed', checkAccount);
  window.addEventListener('online', () => A.store('watchTogether').sync());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) A.store('watchTogether').sync(); });
});
