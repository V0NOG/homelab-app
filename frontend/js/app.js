function syncStandaloneModeClass() {
  const media = window.matchMedia?.('(display-mode: standalone)');
  const standalone = Boolean(media?.matches || window.navigator.standalone);
  document.documentElement.classList.toggle('is-standalone', standalone);
}

syncStandaloneModeClass();

document.addEventListener('alpine:init', () => {
  Alpine.store('app', {
    // Auth
    token: localStorage.getItem('hl_token') || '',
    user: null,
    role: '',
    isAdmin: false,
    authNotice: '',
    updateAvailable: false,
    get authed() { return !!this.token; },

    // Tab routing
    activeTab: 'torrents',
    // Cross-tab deep-link: set before showTab('settings') to open a
    // specific Settings sub-section (e.g. 'kindle'). Settings view reads
    // and clears it on tab activation.
    pendingSettingsSection: '',

    // Theme — reactive so glass switcher + bindings update
    theme: localStorage.getItem('hl_theme') || 'dark',

    // Toast system
    _toasts: [],

    // Queue poll interval
    _pollTimer: null,
    _queuePollTimer: null,

    // Per-tab scroll memory — kept so switching tabs never snaps the
    // document scrollTop back to a now-invalid value (which is what
    // causes Safari's URL bar to re-expand and the fixed mobile dock
    // to appear to jump between pages).
    _tabScroll: Object.create(null),

    init() {
      const theme = localStorage.getItem('hl_theme') || 'dark';
      this.theme = theme;
      document.documentElement.setAttribute('data-theme', theme);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = theme === 'dark' ? '#070A10' : '#f2f2f7';
      if (this.token) {
        this._loadMe();
        Alpine.nextTick(() => Alpine.store('nowPlaying')._poll());
      }
      this._startQueuePoll();
    },

    async _loadMe() {
      try {
        const data = await API.me();
        this.user = data;
        this.role = data.role || '';
        this.isAdmin = !!data.is_admin || data.role === 'admin';
      } catch {
        this.logout();
      }
    },

    async doLogin(username, password) {
      const data = await API.login(username, password);
      this.token = data.access_token || data.token;
      localStorage.setItem('hl_token', this.token);
      this.authNotice = '';
      await this._loadMe();
      this.showTab('torrents');
      this.toast('Signed in', 'ok');
    },

    logout(reason = '') {
      this.token = '';
      this.user = null;
      this.role = '';
      this.isAdmin = false;
      this.authNotice = reason === 'expired' ? 'Your session has expired. Please sign in again.' : '';
      localStorage.removeItem('hl_token');
      this.activeTab = 'torrents';
    },

    showTab(tab) {
      if (this.activeTab === tab) return;
      // Remember where the user was on the outgoing tab.
      this._tabScroll[this.activeTab] = window.scrollY || window.pageYOffset || 0;
      this.activeTab = tab;
      window.dispatchEvent(new CustomEvent('app-tab-change', { detail: tab }));
      // Restore the saved scroll position for the incoming tab (or 0).
      // `instant` avoids a visible scroll animation, and running on the
      // next tick lets Alpine `x-show` swap visibility first.
      const target = this._tabScroll[tab] || 0;
      Alpine.nextTick(() => {
        try { window.scrollTo({ top: target, left: 0, behavior: 'instant' }); }
        catch { window.scrollTo(0, target); }
      });
    },

    setTheme(t) {
      this.theme = t;
      document.documentElement.setAttribute('data-theme', t);
      localStorage.setItem('hl_theme', t);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = t === 'dark' ? '#070A10' : '#f2f2f7';
    },

    toggleTheme() {
      this.setTheme(this.theme === 'light' ? 'dark' : 'light');
    },

    toast(msg, type = 'info', duration) {
      if (duration == null) duration = type === 'bad' ? 8000 : 3500;
      const id = Date.now() + Math.random();
      const t = { id, msg, type, show: false };
      this._toasts.push(t);
      requestAnimationFrame(() => {
        const idx = this._toasts.findIndex(x => x.id === id);
        if (idx !== -1) this._toasts[idx].show = true;
      });
      setTimeout(() => this._removeToast(id), duration);
      return id;
    },

    _removeToast(id) {
      const idx = this._toasts.findIndex(t => t.id === id);
      if (idx !== -1) {
        this._toasts[idx].show = false;
        setTimeout(() => {
          this._toasts = this._toasts.filter(t => t.id !== id);
        }, 300);
      }
    },

    _startQueuePoll() {
      clearInterval(this._queuePollTimer);
      this._queuePollTimer = setInterval(() => {
        if (!this.token) return;
        Alpine.store('queue').poll();
        Alpine.store('nowPlaying')._poll();
      }, 30000);
    },

    reloadForUpdate() {
      window.location.reload();
    },
  });

  // Global queue store (shared between queue tab and badge)
  Alpine.store('queue', {
    torrentItems: [],
    musicItems: [],
    ytItems: [],

    get activeCount() {
      const tActive = this.torrentItems.filter(i => ['queued','downloading','processing','finalising','staging_missing','moving'].includes(i.status)).length;
      // Music statuses are uppercase from backend
      const mActive = this.musicItems.filter(i => ['QUEUED','PROCESSING','queued','processing'].includes(i.status)).length;
      const yActive = this.ytItems.filter(i => i.status === 'downloading').length;
      return tActive + mActive + yActive;
    },

    async poll() {
      try {
        const [tq, mq, yq] = await Promise.allSettled([
          API.torrentQueue(),
          API.musicQueue(),
          API.ytQueue(),
        ]);
        if (tq.status === 'fulfilled') this.torrentItems = tq.value.queue || tq.value || [];
        if (mq.status === 'fulfilled') {
          const v = mq.value;
          this.musicItems = (v.processing ? [v.processing] : [])
            .concat(v.queued || []).concat(v.history || []);
        }
        if (yq.status === 'fulfilled') this.ytItems = Array.isArray(yq.value) ? yq.value : [];
      } catch { /* ignore poll errors */ }
    },
  });

  // Now Playing — polled every 30s via _startQueuePoll, and once on auth
  Alpine.store('nowPlaying', {
    jfItem: null,   // first active Jellyfin session
    navItem: null,  // first active Navidrome entry

    get active() {
      return this.navItem || this.jfItem;
    },

    // Normalised view for the template
    get display() {
      if (this.navItem) {
        return {
          source: 'Navidrome',
          title: this.navItem.title || 'Unknown',
          sub: this.navItem.artist || '',
          progress: null,
          isAudio: true,
        };
      }
      if (this.jfItem) {
        const sub = this.jfItem.series
          ? this.jfItem.series
          : (this.jfItem.user || '');
        return {
          source: 'Jellyfin',
          title: this.jfItem.title || 'Unknown',
          sub,
          progress: typeof this.jfItem.progress_pct === 'number'
            ? this.jfItem.progress_pct
            : null,
          isAudio: this.jfItem.type === 'Audio',
        };
      }
      return null;
    },

    async _poll() {
      if (!Alpine.store('app').authed) return;
      try {
        const [jf, nav] = await Promise.allSettled([
          API.jellyfinNowPlaying(),
          API.naviNowPlaying(),
        ]);
        this.jfItem  = jf.status  === 'fulfilled' ? (jf.value.sessions?.[0]  ?? null) : this.jfItem;
        this.navItem = nav.status === 'fulfilled' ? (nav.value.items?.[0]    ?? null) : this.navItem;
      } catch { /* silent — display whatever was last known */ }
    },
  });
});

const standaloneMedia = window.matchMedia?.('(display-mode: standalone)');
if (standaloneMedia?.addEventListener) {
  standaloneMedia.addEventListener('change', syncStandaloneModeClass);
} else if (standaloneMedia?.addListener) {
  standaloneMedia.addListener(syncStandaloneModeClass);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    let refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (refreshing) return;
      refreshing = true;
      try {
        Alpine.store('app').updateAvailable = true;
        Alpine.store('app').toast('Update available. Reload to use the latest PiMedia.', 'info', 10000);
      } catch {}
    });
    navigator.serviceWorker.register('/sw.js').then(reg => {
      reg.update?.();
    }).catch(() => {
      // Install support is optional; the app should keep working without it.
    });
  });
}

// Format helpers (global so views can use them)
function fmtBytes(b) {
  if (!b) return '–';
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
  return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function fmtDuration(secs) {
  if (!secs) return '';
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = Math.floor(secs % 60);
  if (h) return `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;
  return `${m}:${String(s).padStart(2,'0')}`;
}

function statusPillClass(status) {
  const map = {
    queued: '', downloading: 'info', processing: 'info',
    ready: 'ok', ready_for_review: 'ok', moved: 'ok', done: 'ok', completed: 'ok', failed: 'bad', cancelled: 'warn', seeding: 'ok',
    stalled: 'warn', stopped: 'warn', paused: '',
    finalising: 'info', staging_missing: 'warn', moving: 'info',
  };
  return 'pill ' + (map[status] || '');
}
