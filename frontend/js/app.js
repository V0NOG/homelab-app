const PiMediaScriptLoads = new Map();
const ATRIUM_NATIVE_IPAD = window.ATRIUM_NATIVE_IPAD === true || navigator.userAgent?.includes('AtriumPad');
document.documentElement.classList.toggle('atrium-ipad', ATRIUM_NATIVE_IPAD);
const PIMEDIA_PHONE_LAYOUT = `(max-width: ${ATRIUM_NATIVE_IPAD ? 760 : 700}px), (orientation: landscape) and (pointer: coarse) and (max-height: 500px) and (max-width: 1000px)`;

// Line icons for the phone Settings list, keyed by settings section.
const PiMediaSettingIcons = {apps:'<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',account:'<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>',ereaders:'<svg viewBox="0 0 24 24"><rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M9 6.5h6M9 10h6M9 13.5h4"/></svg>',health:'<svg viewBox="0 0 24 24"><path d="M3 12h4l2.5-6 4 12 2.5-6H21"/></svg>',storage:'<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg>',library:'<svg viewBox="0 0 24 24"><path d="M4 4h4v16H4zM10 4h4v16h-4z"/><path d="m16 5 3.5-1 2 15.5-3.5 1z"/></svg>',manga:'<svg viewBox="0 0 24 24"><path d="M2 5h7a3 3 0 0 1 3 3v12a2.5 2.5 0 0 0-2.5-2.5H2zM22 5h-7a3 3 0 0 0-3 3v12a2.5 2.5 0 0 1 2.5-2.5H22z"/></svg>',navidrome:'<svg viewBox="0 0 24 24"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',help:'<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/></svg>'};
window.pmSettingIcon = key => PiMediaSettingIcons[key] || '';

// Artwork for the lock screen, Control Center and the Android media
// notification. The OS picks the size it wants, so list several. Watch
// images take ?w= so those get real sizes; other art repeats one URL.
window.pmMediaArtwork = (sources = []) => {
  const out = [];
  const seen = new Set();
  for (const source of sources) {
    const raw = typeof source === 'string' ? source : source?.src;
    if (!raw || seen.has(raw)) continue;
    seen.add(raw);
    let url;
    try { url = new URL(raw, location.href); } catch { continue; }
    const ratio = Number(source?.ratio || 1);
    const sized = url.protocol.startsWith('http') && /\/api\/v1\/watch\/img\//.test(url.pathname);
    for (const w of [96, 256, 512, 1024]) {
      const h = Math.round(w * ratio);
      let src = url.href;
      if (sized) { const u = new URL(url.href); u.searchParams.set('w', String(w)); src = u.href; }
      out.push({ src, sizes: `${w}x${h}` });
    }
  }
  return out;
};

window.PiMediaLoadScript = (src, globalName = '') => {
  if (globalName && window[globalName]) return Promise.resolve(window[globalName]);
  if (PiMediaScriptLoads.has(src)) return PiMediaScriptLoads.get(src);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve(globalName ? window[globalName] : true);
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(script);
  });
  PiMediaScriptLoads.set(src, promise);
  return promise;
};

// Keeps a position:fixed popup menu fully on screen. It opens at (x, y), flips
// above or left of the anchor when there is no room, clamps to the safe area
// and scrolls itself when it is taller than the screen.
window.atriumPlaceMenu = (el, x, y, { margin = 10 } = {}) => {
  if (!el || !el.isConnected) return;
  let probe = window.atriumPlaceMenu._probe;
  if (!probe?.isConnected) {
    probe = document.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
    document.body.appendChild(probe);
    window.atriumPlaceMenu._probe = probe;
  }
  const safe = getComputedStyle(probe);
  const inset = side => parseFloat(safe['padding' + side]) || 0;
  const viewW = document.documentElement.clientWidth || window.innerWidth;
  const viewH = window.innerHeight;
  const minX = margin + inset('Left'), maxX = viewW - margin - inset('Right');
  const minY = margin + inset('Top'), maxY = viewH - margin - inset('Bottom');
  el.style.boxSizing = 'border-box';
  el.style.maxHeight = Math.max(160, maxY - minY) + 'px';
  el.style.overflowY = 'auto';
  el.style.overscrollBehavior = 'contain';
  const w = el.offsetWidth, h = el.offsetHeight;
  let left = Number.isFinite(+x) ? +x : (viewW - w) / 2;
  let top = Number.isFinite(+y) ? +y : (viewH - h) / 2;
  if (left + w > maxX && left - w >= minX) left -= w;
  if (top + h > maxY && top - h >= minY) top -= h;
  left = Math.max(minX, Math.min(left, maxX - w));
  top = Math.max(minY, Math.min(top, maxY - h));
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
};

window.PiMediaLoadEpubReader = async () => {
  await window.PiMediaLoadScript('/vendor/jszip-3.10.1.min.js', 'JSZip');
  await window.PiMediaLoadScript('/vendor/epub-0.3.93.min.js', 'ePub');
};

function syncStandaloneModeClass() {
  const media = window.matchMedia?.('(display-mode: standalone)');
  const standalone = Boolean(media?.matches || window.navigator.standalone || window.webkit?.messageHandlers?.atriumServerSettings);
  document.documentElement.classList.toggle('is-standalone', standalone);
}

function pimediaTokenExpiresAt(token) {
  try {
    const payload = String(token || '').split('.')[1] || '';
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const claims = JSON.parse(atob(padded));
    return Number(claims?.exp || 0) * 1000;
  } catch {
    return 0;
  }
}

syncStandaloneModeClass();

const PIMEDIA_TAB_ALIASES = Object.freeze({
  torrents: 'torrent_cinema',
  music: 'music_cinema',
  manga: 'manga_cinema',
  audiobooks: 'books',
  books_legacy: 'books',
});

const PIMEDIA_ALLOWED_TABS = Object.freeze([
  'activity','torrent_cinema','music_cinema','manga_cinema',
  'queue','files','settings','books','offline',
]);

function pimediaInitialTab() {
  try {
    const requested = new URLSearchParams(window.location.search).get('tab')
      || localStorage.getItem('hl_active_tab')
      || '';
    const resolved = PIMEDIA_TAB_ALIASES[requested] || requested;
    return PIMEDIA_ALLOWED_TABS.includes(resolved) ? resolved : 'activity';
  } catch {
    return 'activity';
  }
}

// Keep view models available to the phone/reader bridges, but don't bind the
// thousands of hidden controls until their page is first opened. Once mounted,
// a panel stays mounted: switching tabs preserves forms, readers and playback.
window.PiMediaPanel = view => {
  view._panelMounted = false;
  return view;
};

window.PiMediaLazyInit = (view, tab) => {
  let initializedForToken = '';
  const start = () => {
    const app = Alpine.store('app');
    const token = app?.token || '';
    const offlineAllowed = !!app?.offlineMode && ['offline', 'files', 'books', 'manga_cinema'].includes(tab);
    const initKey = token || (offlineAllowed ? 'offline' : '');
    if (!initKey || initializedForToken === initKey) return;
    initializedForToken = initKey;
    return Promise.resolve(view.lazyInit()).catch(() => {});
  };
  const startIfActive = () => {
    if (Alpine.store('app')?.activeTab === tab) start();
  };
  window.addEventListener('app-tab-change', (event) => {
    if (event.detail === tab) start();
  });
  // A sustained hover can start loading a tab during browser idle time.
  window.addEventListener('pimedia:warm-tab', (event) => {
    if (event.detail === tab) start();
  });
  window.addEventListener('pimedia:auth-ready', startIfActive);
  startIfActive();
};

// Unopened libraries are deliberately not fetched after login. A tab click
// or sustained desktop hover still initializes that view on demand.

document.addEventListener('alpine:init', () => {
  Alpine.store('app', {
    // Auth
    token: localStorage.getItem('hl_token') || '',
    user: null,
    role: '',
    isAdmin: false,
    authNotice: '',
    updateAvailable: false,
    waitingServiceWorker: null,
    browserOnline: navigator.onLine !== false,
    serverOnline: null,
    offlineMode: false,
    offlineReason: '',
    offlineBannerDismissed: false,
    // iPhone/iPad in Safari: suggest Add to Home Screen once, until dismissed.
    installHintOpen: (() => {
      try {
        const ua = navigator.userAgent || '';
        const ios = /iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
        const standalone = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)')?.matches || window.webkit?.messageHandlers?.atriumServerSettings;
        return ios && !standalone && !/Homeport\//.test(ua) && localStorage.getItem('hl_install_hint_dismissed') !== '1';
      } catch (_) { return false; }
    })(),
    dismissInstallHint() {
      this.installHintOpen = false;
      try { localStorage.setItem('hl_install_hint_dismissed', '1'); } catch (_) {}
    },
    offlineMediaCounts: { manga: 0, books: 0, files: 0, music: 0, audiobooks: 0 },
    _navStack: [],
    _forwardStack: [],
    _suppressNavPush: false,
    _edgeSwipe: null,
    browserNotifications: localStorage.getItem('hl_browser_notifications') === '1',
    notificationPermission: typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
    nativeNotificationPermission: null,
    helper: { show: false, title: '', text: '' },
    settingsOverlayOpen: false,
    activitySummary: { alerts: 0, needs_review: 0 },
    realtimeState: 'idle',
    sidebarCollapsed: localStorage.getItem('hl_sidebar_collapsed') === '1',
    _helperTimer: null,
    _lastAlertCheck: 0,
    _eventSource: null,
    _eventReconnectTimer: null,
    _eventReconnectDelay: 1500,
    _eventRefreshTimers: {},
    _authExpiryTimer: null,
    _queueNotifyReady: false,
    _queueNotifyOwner: null,
    _queueNotifySeen: {},
    get authed() { return !!this.token || !!this.offlineMode; },
    get canAccessFiles() { return this.isAdmin || (!!this.user && this.user.access?.files_access !== false); },
    get canManageSeries() { return this.isAdmin || this.user?.access?.manage_series === true; },
    get attentionCount() {
      return Math.min(99, Number(this.activitySummary.alerts || 0) + Number(this.activitySummary.needs_review || 0));
    },
    // Home's badge: system alerts only. Downloads that need review are
    // counted on the Downloads badge (queue.reviewCount) instead.
    get alertCount() {
      return Math.min(99, Number(this.activitySummary.alerts || 0));
    },
    get canGoBack() {
      return this.settingsOverlayOpen || this.activeTab !== 'activity' || this._navStack.length > 0 || !!window.PiMediaNav?.canGoBack?.();
    },

    // Tab routing
    activeTab: pimediaInitialTab(),
    allowedTabs: [...PIMEDIA_ALLOWED_TABS],
    // Cross-tab deep-link: set before showTab('settings') to open a
    // specific Settings sub-section (e.g. 'kindle'). Settings view reads
    // and clears it on tab activation.
    pendingSettingsSection: '',

    mobileSetupOpen: false,
    mobileSetupChoices: { watch: true, music: true, books: true, manga: true },
    mobileDockChoices: {},

    loadPhonePreferences() {
      this.mobileDockChoices = {};
      try {
        // Keep the existing saved choices from the first-run screen.
        const choices = JSON.parse(localStorage.getItem('hl_phone_libraries:' + API.cacheIdentity()));
        for (const key of Object.keys(this.mobileSetupChoices)) {
          if (typeof choices?.[key] === 'boolean') this.mobileDockChoices[key] = choices[key];
        }
      } catch {}
    },

    editPhoneSetup() {
      this.mobileSetupChoices = { watch: true, music: true, books: true, manga: true,
        ...this.mobileDockChoices };
      this.mobileSetupOpen = true;
    },

    savePhoneSetup() {
      this.setPhoneDockChoices(this.mobileSetupChoices);
      this.mobileSetupOpen = false;
    },

    setPhoneDockChoices(choices) {
      this.mobileDockChoices = { ...choices };
      try { localStorage.setItem('hl_phone_libraries:' + API.cacheIdentity(), JSON.stringify(this.mobileDockChoices)); } catch {}
    },

    // Theme — reactive so glass switcher + bindings update
    themePreference: localStorage.getItem('hl_theme') || 'dark',
    theme: document.documentElement.dataset.theme || 'dark',

    // Toast system (glass toasts: actions, countdown ring, hover pauses,
    // at most 3 visible; the rest fold into the notification centre).
    _toasts: [],
    _toastTimers: {},
    toastMaxVisible: 3,

    // Notification centre (the bell in every top bar). Persisted per browser
    // for 7 days so a missed toast is never lost.
    notifications: (() => {
      try {
        const raw = JSON.parse(localStorage.getItem('hl_notifications_v1') || '[]');
        const cutoff = Date.now() - 7 * 864e5;
        return Array.isArray(raw) ? raw.filter(n => n && n.time > cutoff).slice(0, 60) : [];
      } catch { return []; }
    })(),
    notifPanelOpen: false,
    notifFilter: 'all',
    notifPanelPos: { top: 76, right: 22 },

    // Shared glass confirm dialog: `await $store.app.confirm({...})`.
    confirmDialog: { open: false, title: '', message: '', confirmLabel: 'Confirm', cancelLabel: 'Cancel', tone: 'primary', icon: 'info', checkLabel: '', checkDetail: '', checked: false, thumb: '' },
    _confirmResolve: null,

    // Queue poll interval
    _pollTimer: null,
    _queuePollTimer: null,
    _lastQueueReconcile: 0,

    // Per-tab scroll memory — kept so switching tabs never snaps the
    // document scrollTop back to a now-invalid value (which is what
    // causes Safari's URL bar to re-expand and the fixed mobile dock
    // to appear to jump between pages).
    _tabScroll: Object.create(null),

    start() {
      const systemTheme = window.matchMedia('(prefers-color-scheme: light)');
      systemTheme.addEventListener('change', () => {
        if (this.themePreference === 'system') this.applyTheme();
      });
      this.applyTheme();
      this.loadPhonePreferences();
      window.matchMedia(PIMEDIA_PHONE_LAYOUT)
        .addEventListener('change', ({ matches }) => { if (!matches) this.mobileSetupOpen = false; });
      const nativeRelay = !!window.webkit?.messageHandlers?.atriumServerSettings;
      this.browserOnline = navigator.onLine !== false;
      this.offlineMode = !this.browserOnline && !nativeRelay;
      window.addEventListener('online', () => this.syncServer());
      window.addEventListener('offline', () => {
        if (nativeRelay) this.syncServer();
        else this._handleNetworkChange(false);
      });
      window.addEventListener('atrium:will-background', () => this._suspendNativeNetwork());
      window.addEventListener('atrium:did-foreground', () => this._resumeNativeNetwork());
      window.addEventListener('atrium:resync', () => this._resumeNativeNetwork(true));
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) return;
        if (nativeRelay) this._resumeNativeNetwork();
        this.syncNativeNotificationPermission();
        window.PiMediaOffline?.resumeNativeTransfers?.();
        if (nativeRelay && (this.offlineMode || this.realtimeState === 'reconnecting')) this.syncServer();
        else if (this.token && !this.offlineMode) {
          this._loadActivityAlerts(false);
          this.refreshAccess();
          API.watchChanged();
        }
      });
      this.syncNativeNotificationPermission();
      window.addEventListener('touchstart', (event) => this._handleEdgeSwipeStart(event), { passive: true });
      window.addEventListener('touchend', (event) => this._handleEdgeSwipeEnd(event), { passive: true });
      if (this.token) {
        this._scheduleAuthExpiry();
        this._loadMe().finally(() => {
          Alpine.nextTick(() => {
            delete document.documentElement.dataset.restoringSession;
          });
        });
        Alpine.nextTick(() => Alpine.store('nowPlaying')._poll());
        this._loadActivityAlerts(true);
        this._loadBrowserNotificationPreference();
        if (!this.offlineMode) this._startEventStream();
        else this._enterOfflineMode('No network connection');
      } else if (this.offlineMode) {
        delete document.documentElement.dataset.restoringSession;
        this._enterOfflineMode('No network connection');
        this.showTab('offline');
      } else {
        delete document.documentElement.dataset.restoringSession;
        this._enterOfflineIfServerUnavailable();
      }
      this._startQueuePoll();
      this._applyInitialRoute();
    },

    _applyInitialRoute() {
      try {
        const params = new URLSearchParams(window.location.search);
        const requested = params.get('tab') || localStorage.getItem('hl_active_tab') || '';
        const tab = PIMEDIA_TAB_ALIASES[requested] || requested;
        if (this.allowedTabs.includes(tab)) {
          this.activeTab = tab;
          localStorage.setItem('hl_active_tab', tab);
          window.dispatchEvent(new CustomEvent('app-tab-change', { detail: tab }));
        }
      } catch {}
    },

    async _loadMe(check = this._networkCheck) {
      const token = this.token;
      try {
        const data = await API.me();
        if (token !== this.token || check !== this._networkCheck) return;
        const prior = this.user?.access;
        this.user = data;
        this.role = data.role || '';
        this.isAdmin = !!data.is_admin || data.role === 'admin';
        this.serverOnline = true;
        this._leaveOfflineMode();
        this._applyAccess(data.access, prior);
        try { localStorage.setItem('hl_user_snapshot', JSON.stringify(data)); } catch {}
      } catch (e) {
        if (token !== this.token || check !== this._networkCheck) return;
        if (e?.auth || e?.status === 401) {
          this.logout('expired');
          return;
        }
        if (window.webkit?.messageHandlers?.atriumServerSettings) {
          const reachable = await this._checkServerReachable();
          if (token !== this.token || check !== this._networkCheck) return;
          if (reachable) {
            this._leaveOfflineMode();
            return;
          }
        }
        this._enterOfflineMode(e?.code === 'TIMEOUT' ? 'Server timed out' : 'Atrium is unreachable');
        if (window.webkit?.messageHandlers?.atriumServerSettings && !document.hidden) {
          clearTimeout(this._serverRetryTimer);
          this._serverRetryTimer = setTimeout(() => this.syncServer(), 5000);
        }
      }
    },

    _offlineUserSnapshot() {
      try { return JSON.parse(localStorage.getItem('hl_user_snapshot') || '{}') || {}; }
      catch { return {}; }
    },

    async _refreshOfflineCounts() {
      if (!window.PiMediaOffline) return;
      try {
        await window.PiMediaOffline.init();
        const [manga, books, files, music, audiobooks] = await Promise.all([
          window.PiMediaOffline.listMangaChapters().catch(() => []),
          window.PiMediaOffline.listBooks().catch(() => []),
          window.PiMediaOffline.listFiles?.().catch(() => []) || [],
          window.PiMediaOffline.listMusic?.().catch(() => []) || [],
          window.PiMediaOffline.listAudiobooks?.().catch(() => []) || [],
        ]);
        this.offlineMediaCounts = { manga: manga.length, books: books.length, files: files.length, music: music.length, audiobooks: audiobooks.length };
      } catch {}
    },

    _enterOfflineMode(reason = 'Offline') {
      if (window.webkit?.messageHandlers?.atriumServerSettings && (this._nativeBackground || document.hidden)) return;
      this.browserOnline = navigator.onLine !== false;
      this.serverOnline = false;
      const wasOffline = this.offlineMode;
      this.offlineMode = true;
      this.offlineReason = reason;
      window.webkit?.messageHandlers?.atriumConnection?.postMessage('offline');
      if (wasOffline && this.user) return;
      this.offlineBannerDismissed = false;
      const snapshot = this._offlineUserSnapshot();
      this.user = this.user || snapshot || { username: 'offline' };
      this.role = this.role || snapshot.role || '';
      this.isAdmin = this.isAdmin || !!snapshot.is_admin || snapshot.role === 'admin';
      this._stopEventStream();
      try { Alpine.store('nowPlaying')?.clearMedia?.(); } catch {}
      this._refreshOfflineCounts();
      window.dispatchEvent(new CustomEvent('pimedia:offline-mode-change', { detail: { offline: true, reason } }));
    },

    _leaveOfflineMode() {
      const wasOffline = this.offlineMode;
      this.browserOnline = navigator.onLine !== false;
      this.serverOnline = true;
      this.offlineMode = false;
      this.offlineReason = '';
      this.offlineBannerDismissed = false;
      window.webkit?.messageHandlers?.atriumConnection?.postMessage('online');
      if (wasOffline) {
        window.PiMediaOffline?.reconcileMusic?.();
        window.dispatchEvent(new CustomEvent('pimedia:offline-mode-change', { detail: { offline: false } }));
        this.toast('Atrium is back online', 'ok', { hud: true });
      }
    },

    dismissOfflineBanner() {
      this.offlineBannerDismissed = true;
    },

    async _checkServerReachable() {
      if (navigator.onLine === false && !window.webkit?.messageHandlers?.atriumServerSettings) return false;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeout = controller ? setTimeout(() => controller.abort(), window.webkit?.messageHandlers?.atriumServerSettings ? 8500 : 4500) : null;
      try {
        const res = await fetch('/health', { cache: 'no-store', signal: controller?.signal });
        if (!res.ok) return false;
        const health = await res.json();
        return health.status === 'ok' && health.app === 'pimedia';
      } catch {
        return false;
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    },

    async _enterOfflineIfServerUnavailable() {
      if (window.webkit?.messageHandlers?.atriumServerSettings && (this._nativeBackground || document.hidden)) return;
      const check = this._networkCheck;
      const reachable = await this._checkServerReachable();
      if (this.token || check !== this._networkCheck) return;
      if (reachable) this._leaveOfflineMode();
      else {
        this._enterOfflineMode('Atrium is unreachable');
        this.showTab('offline');
        if (window.webkit?.messageHandlers?.atriumConnection && !document.hidden)
          this._serverRetryTimer = setTimeout(() => this.syncServer(), 5000);
      }
    },

    _suspendNativeNetwork() {
      if (!window.webkit?.messageHandlers?.atriumServerSettings) return;
      this._nativeBackground = true;
      clearTimeout(this._serverRetryTimer);
      this._networkCheck = (this._networkCheck || 0) + 1;
      this._serverSync = null;
      this._stopEventStream();
      this.realtimeState = 'suspended';
    },

    _resumeNativeNetwork(force = false) {
      if (force || this._nativeBackground || this.realtimeState === 'suspended') {
        this._nativeBackground = false;
        this._networkCheck = (this._networkCheck || 0) + 1;
        this._serverSync = null;
      }
      return this.syncServer();
    },

    syncServer() {
      if (window.webkit?.messageHandlers?.atriumServerSettings && (this._nativeBackground || document.hidden)) return Promise.resolve(false);
      return this._handleNetworkChange(navigator.onLine !== false || !!window.webkit?.messageHandlers?.atriumServerSettings);
    },

    async _handleNetworkChange(isOnline) {
      this.browserOnline = !!isOnline;
      if (!isOnline) {
        clearTimeout(this._serverRetryTimer);
        this._networkCheck = (this._networkCheck || 0) + 1;
        this._serverSync = null;
        this._enterOfflineMode('No network connection');
        if (!this.token) {
          this.showTab('offline');
        }
        return false;
      }
      if (this._serverSync) return this._serverSync;
      clearTimeout(this._serverRetryTimer);
      const check = this._networkCheck = (this._networkCheck || 0) + 1;
      const sync = this._resyncServer(check);
      this._serverSync = sync;
      try { return await sync; }
      finally { if (this._serverSync === sync) this._serverSync = null; }
    },

    async _resyncServer(check) {
      const bridge = window.webkit?.messageHandlers?.atriumConnection;
      const native = !!window.webkit?.messageHandlers?.atriumServerSettings;
      bridge?.postMessage('checking');
      let reachable = await this._checkServerReachable();
      if (check !== this._networkCheck) return false;
      if (!reachable && native && !this.offlineMode && !document.hidden) {
        await new Promise(resolve => setTimeout(resolve, 700));
        if (check !== this._networkCheck) return false;
        reachable = await this._checkServerReachable();
      }
      if (check !== this._networkCheck) return false;
      if (!reachable) {
        if (native && (this._nativeBackground || document.hidden)) return false;
        if (native && !document.hidden) {
          this._enterOfflineMode('Atrium is unreachable');
          this._serverRetryTimer = setTimeout(() => this.syncServer(), 5000);
        } else if (!(Alpine.store('offlineDownloads')?.items || []).some(item => item.status === 'active')) this._enterOfflineMode('Atrium is unreachable');
        else bridge?.postMessage(this.offlineMode ? 'offline' : 'online');
        return false;
      }
      if (this.token) {
        if (this.offlineMode || !this.user?.username) await this._loadMe(check);
        else this._leaveOfflineMode();
        if (check !== this._networkCheck || this.offlineMode) return false;
        if (this.token) {
          if (this.realtimeState !== 'connected') this._startEventStream();
          Alpine.store('queue').poll();
          Alpine.store('nowPlaying')._poll();
          this._loadActivityAlerts(true);
        } else this._leaveOfflineMode();
      } else {
        this._leaveOfflineMode();
      }
      return true;
    },

    async doLogin(username, password) {
      const data = await API.login(username, password);
      this.token = data.access_token || data.token;
      localStorage.setItem('hl_token', this.token);
      this._scheduleAuthExpiry();
      try { localStorage.setItem('hl_last_username', username); } catch {}
      this.loadPhonePreferences();
      if (window.matchMedia(PIMEDIA_PHONE_LAYOUT).matches
          && !Object.keys(this.mobileDockChoices).length) this.editPhoneSetup();
      this.authNotice = '';
      await this._loadMe();
      window.dispatchEvent(new CustomEvent('pimedia:auth-changed', { detail: { username: this.user?.username || username } }));
      this._startEventStream();
      // Let the dashboard render independently; a badge should never delay
      // the successful-login transition.
      this._loadActivityAlerts(true);
      this.showTab('activity');
      window.dispatchEvent(new CustomEvent('pimedia:auth-ready'));
      window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
    },

    logout(reason = '') {
      // Revoke the token server-side too. Fire-and-forget; an expired token
      // is already dead, so skip the call then.
      const token = this.token || localStorage.getItem('hl_token') || '';
      if (token && reason !== 'expired') {
        fetch('/api/v1/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, keepalive: true }).catch(() => {});
      }
      clearTimeout(this._authExpiryTimer);
      this._authExpiryTimer = null;
      if (Alpine.store('previewPlayer')?.item?.mediaKind === 'podcast') Alpine.store('previewPlayer').close();
      this.token = '';
      this.mobileSetupOpen = false;
      this.mobileDockChoices = {};
      this.user = null;
      this.role = '';
      this.isAdmin = false;
      this.activitySummary = { alerts: 0, needs_review: 0 };
      this.authNotice = reason === 'expired' ? 'Your session has expired. Please sign in again.' : '';
      localStorage.removeItem('hl_token');
      localStorage.removeItem('hl_active_tab');
      window.dispatchEvent(new CustomEvent('pimedia:auth-changed', { detail: { username: '' } }));
      this._stopEventStream();
      this.activeTab = 'activity';
    },

    _scheduleAuthExpiry() {
      clearTimeout(this._authExpiryTimer);
      this._authExpiryTimer = null;
      const expiresAt = pimediaTokenExpiresAt(this.token);
      if (!expiresAt) return;
      const delay = expiresAt - Date.now() - 5000;
      if (delay <= 0) {
        if (!window.webkit?.messageHandlers?.atriumServerSettings) this.logout('expired');
        return;
      }
      // setTimeout fires at once for delays over 2^31-1 ms (~24.8 days), so long
      // tokens re-check in steps instead of logging out immediately.
      const MAX_DELAY = 2147483647;
      this._authExpiryTimer = delay > MAX_DELAY
        ? setTimeout(() => this._scheduleAuthExpiry(), MAX_DELAY)
        : setTimeout(() => {
            if (window.webkit?.messageHandlers?.atriumServerSettings) this._loadMe();
            else this.logout('expired');
          }, delay);
    },

    showTab(tab) {
      tab = PIMEDIA_TAB_ALIASES[tab] || tab;
      if (!this.allowedTabs.includes(tab) || (tab === 'files' && !this.canAccessFiles)) return;
      localStorage.setItem('hl_active_tab', tab);
      this.settingsOverlayOpen = false;
      if (this.activeTab === tab) return;
      // Remember where the user was on the outgoing tab.
      this._tabScroll[this.activeTab] = window.scrollY || window.pageYOffset || 0;
      if (!this._suppressNavPush && this.activeTab) {
        this._navStack.push({ tab: this.activeTab });
        this._forwardStack = [];
        if (this._navStack.length > 24) this._navStack.shift();
      }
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

    _applyAccess(access, prior) {
      if (!this.canAccessFiles) {
        if (this.activeTab === 'files') this.showTab('activity');
        this._navStack = this._navStack.filter(step => step.tab !== 'files');
        this._forwardStack = this._forwardStack.filter(step => step.tab !== 'files');
      }
      if (!access || (prior && Object.keys(access).every(key => access[key] === prior[key]))) return;
      window.dispatchEvent(new CustomEvent('pimedia:access-changed', { detail: access }));
    },

    async refreshAccess() {
      const token = this.token;
      if (!token || !this.user || this.offlineMode || this._accessLoading) return;
      this._accessLoading = true;
      try {
        const { access } = await API.me();
        if (!access || token !== this.token || !this.user) return;
        const prior = this.user.access;
        if (prior && Object.keys(access).every(key => access[key] === prior[key])) return;
        this.user = { ...this.user, access };
        try { localStorage.setItem('hl_user_snapshot', JSON.stringify(this.user)); } catch {}
        this._applyAccess(access, prior);
      } catch { /* retry after reconnect or the next poll */ }
      finally { this._accessLoading = false; }
    },

    openSettingsOverlay() {
      if (!this.authed) return;
      if (window.matchMedia?.('(max-width: 760px)').matches) {
        this.openSettingsSection();
        return;
      }
      this.settingsOverlayOpen = true;
    },

    closeSettingsOverlay() {
      this.settingsOverlayOpen = false;
    },

    mobileAppIcon(tab) {
      const icons = {
        activity: '<path d="m3.5 11 8.5-7.5 8.5 7.5M5.5 9.5V21h13V9.5M9.5 21v-6h5v6"/>',
        torrent_cinema: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="m10 8 6 4-6 4Z"/>',
        music_cinema: '<path d="M9 18V6l10-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="16" cy="16" r="3"/>',
        books: '<path d="M4 5.5A3.5 3.5 0 0 1 7.5 2H12v18H7.5A3.5 3.5 0 0 0 4 23ZM20 5.5A3.5 3.5 0 0 0 16.5 2H12v18h4.5A3.5 3.5 0 0 1 20 23Z"/>',
        manga_cinema: '<rect x="3.5" y="3" width="7" height="18" rx="2"/><rect x="13.5" y="3" width="7" height="18" rx="2"/><path d="M7 7h.01M17 7h.01M7 17h.01M17 17h.01"/>',
        offline: '<path d="M12 3v11m0 0-4-4m4 4 4-4M5 19h14"/>',
        queue: '<path d="M7 4v13m0 0-3-3m3 3 3-3M17 20V7m0 0-3 3m3-3 3 3"/>',
        files: '<path d="M3 7.5h7l2-3h9v15H3Z"/><path d="M3 8h18"/>',
        workout: '<path d="M20.8 5.8a5.4 5.4 0 0 0-7.7 0L12 7l-1.1-1.2a5.4 5.4 0 0 0-7.7 7.6L12 22l8.8-8.6a5.4 5.4 0 0 0 0-7.6Z"/><path d="M6.5 12h3l1.2-2.5 2.1 5 1.2-2.5h3.5"/>',
        settings: '<path d="M9.5 3.8 10 2h4l.5 1.8a8.5 8.5 0 0 1 1.7.7L18 3.6l2.8 2.8-.9 1.8c.3.5.5 1.1.7 1.7l1.9.6v4l-1.9.5a8.5 8.5 0 0 1-.7 1.7l.9 1.8-2.8 2.8-1.8-.9a8.5 8.5 0 0 1-1.7.7L14 22h-4l-.5-1.9a8.5 8.5 0 0 1-1.7-.7l-1.8.9-2.8-2.8.9-1.8a8.5 8.5 0 0 1-.7-1.7l-1.9-.5v-4l1.9-.6c.2-.6.4-1.2.7-1.7l-.9-1.8L6 3.6l1.8.9a8.5 8.5 0 0 1 1.7-.7Z"/><circle cx="12" cy="12" r="3"/>',
      };
      return icons[tab] || icons.activity;
    },

    workoutAppUrl() {
      const host = String(window.location.hostname || '').trim();
      const target = host && host !== 'localhost' && host !== '127.0.0.1' ? host : '192.168.1.202';
      // Workout also has a LAN HTTP listener so Safari/iOS never strands the
      // user on an untrusted Caddy certificate warning or a blank unload page.
      const token = String(localStorage.getItem('hl_token') || '').trim();
      // Keep the PiMedia token in the URL fragment: browsers never send a
      // fragment to Caddy, access logs, or referrers. Workout consumes it once,
      // validates it with PiMedia, then removes it from the address bar.
      return `http://${target}:8445/${token ? `#pimedia_token=${encodeURIComponent(token)}` : ''}`;
    },

    openWorkoutApp() {
      window.location.assign(this.workoutAppUrl());
    },

    openSettingsSection(section = '') {
      this.pendingSettingsSection = section || '';
      this.settingsOverlayOpen = false;
      this.showTab('settings');
      window.dispatchEvent(new CustomEvent('pimedia:settings-open', { detail: { section: section || '' } }));
    },

    closeSettingsPage() {
      this.settingsOverlayOpen = false;
      if (this.activeTab !== 'settings') return;
      if (!this.goBack()) this.showTab('activity');
    },

    goBack() {
      // Desktop/tablet: step back to the page that was actually showing
      // (js/nav-history.js). Falls through when there's nothing recorded.
      if (window.PiMediaNav?.back?.()) return true;
      const detail = { action: 'back', handled: false, handle: () => { detail.handled = true; } };
      window.dispatchEvent(new CustomEvent('pimedia:app-back', { detail }));
      if (detail.handled) return true;
      if (this._handleActiveTabLocalNavigation('back')) return true;
      const prev = this._navStack.pop();
      if (!prev?.tab || !this.allowedTabs.includes(prev.tab) || prev.tab === this.activeTab) return false;
      this._forwardStack.push({ tab: this.activeTab });
      this._suppressNavPush = true;
      try { this.showTab(prev.tab); }
      finally { this._suppressNavPush = false; }
      return true;
    },

    goBackOrHome() {
      if (this.settingsOverlayOpen) {
        this.closeSettingsOverlay();
        return true;
      }
      if (this.goBack()) return true;
      if (this.activeTab !== 'activity') {
        this.showTab('activity');
        return true;
      }
      return false;
    },

    goForward() {
      if (window.PiMediaNav?.forward?.()) return true;
      const detail = { action: 'forward', handled: false, handle: () => { detail.handled = true; } };
      window.dispatchEvent(new CustomEvent('pimedia:app-back', { detail }));
      if (detail.handled) return true;
      if (this._handleActiveTabLocalNavigation('forward')) return true;
      const next = this._forwardStack.pop();
      if (!next?.tab || !this.allowedTabs.includes(next.tab) || next.tab === this.activeTab) return false;
      this._navStack.push({ tab: this.activeTab });
      this._suppressNavPush = true;
      try { this.showTab(next.tab); }
      finally { this._suppressNavPush = false; }
      return true;
    },

    _handleActiveTabLocalNavigation(action = 'back') {
      const map = {
        books: '.booksCinemaPage',
        music_cinema: '.musicCinemaPage',
        manga_cinema: '.mangaCinemaPage',
        torrent_cinema: '.torrentCinemaPage',
      };
      const selector = map[this.activeTab];
      if (!selector) return false;
      const root = document.querySelector(selector);
      if (!root) return false;
      const view = Alpine.$data(root);
      if (!view) return false;
      if (this.activeTab === 'torrent_cinema') {
        if (action === 'forward') return false;
        if (view.cinemaSection === 'detail' || view.section === 'detail') {
          view.closeTorrentDetail?.();
          return true;
        }
        if (view.cinemaSection && view.cinemaSection !== 'discover') {
          view.setCinemaSection?.('discover');
          return true;
        }
        return false;
      }
      const method = action === 'forward' ? 'goForwardSection' : 'goBackSection';
      return typeof view[method] === 'function' ? !!view[method]() : false;
    },

    _touchTargetAllowsEdgeBack(target) {
      const el = target?.closest?.('input, textarea, select, button, a, [contenteditable="true"], .glassDropdownMenu, .carousel, .homeCinemaCoverRail, .homePrototypePosterRail, .mangaCinemaCarousel, .musicCinemaCarousel, .booksCarousel');
      return !el;
    },

    _handleEdgeSwipeStart(event) {
      const touch = event.touches?.[0];
      const width = window.innerWidth || document.documentElement.clientWidth || 0;
      if (width > 860) {
        this._edgeSwipe = null;
        return;
      }
      const edge = Math.min(110, Math.max(54, width * 0.28));
      const fromLeft = touch && touch.clientX <= edge;
      if (!touch || !fromLeft || !this._touchTargetAllowsEdgeBack(event.target)) {
        this._edgeSwipe = null;
        return;
      }
      this._edgeSwipe = { x: touch.clientX, y: touch.clientY, t: Date.now(), edge: 'left' };
    },

    _handleEdgeSwipeEnd(event) {
      const start = this._edgeSwipe;
      this._edgeSwipe = null;
      const touch = event.changedTouches?.[0];
      if (!start || !touch) return;
      const dx = touch.clientX - start.x;
      const dy = Math.abs(touch.clientY - start.y);
      const elapsed = Date.now() - start.t;
      if (dy > 60 || elapsed > 1100) return;
      if (start.edge === 'left' && dx >= 68) this.goBack();
    },

    setTheme(preference) {
      if (!['light', 'dark', 'system'].includes(preference)) return;
      this.themePreference = preference;
      localStorage.setItem('hl_theme', preference);
      this.applyTheme();
    },

    applyTheme() {
      const light = this.themePreference === 'light' || (this.themePreference === 'system' && window.matchMedia('(prefers-color-scheme: light)').matches);
      this.theme = light ? 'light' : 'dark';
      document.documentElement.dataset.theme = this.theme;
      window.webkit?.messageHandlers?.atriumAppearance?.postMessage(this.theme);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.content = light ? '#f2f2f7' : '#070A10';
    },

    toggleTheme() {
      this.setTheme(this.theme === 'light' ? 'dark' : 'light');
    },

    toggleSidebar() {
      this.sidebarCollapsed = !this.sidebarCollapsed;
      localStorage.setItem('hl_sidebar_collapsed', this.sidebarCollapsed ? '1' : '0');
    },

    toast(msg, type = 'info', duration, opts = {}) {
      if (duration && typeof duration === 'object') { opts = duration; duration = opts.duration; }
      opts = opts || {};
      const actions = Array.isArray(opts.actions) ? opts.actions.filter(a => a && a.label) : [];
      if (duration == null) {
        duration = type === 'bad' ? 8000 : type === 'warn' ? 6500 : actions.length ? 6000 : 4000;
      }
      const sticky = !!opts.sticky;
      const title = String(opts.title || msg || '');
      const detail = opts.title ? String(msg || opts.detail || '') : String(opts.detail || '');
      // A keyed toast (download progress, retry countdown…) updates in place.
      if (opts.key) {
        const existing = this._toasts.find(t => t.key === opts.key);
        if (existing) {
          Object.assign(existing, { title, detail, type, actions, thumb: opts.thumb || existing.thumb, progress: opts.progress ?? null, duration, sticky });
          existing.cycle = (existing.cycle || 0) + 1;
          this._armToast(existing.id, duration, sticky);
          return existing.id;
        }
      }
      // Route through the feedback layer (js/feedback-fx.js): confirmations of
      // something just pressed show on that control or as a small capsule;
      // only background events, problems and actionable items become cards.
      const fx = window.AtriumFX;
      if (type === 'info' && fx?.looksLikeProblem(title + ' ' + detail)) type = 'warn';
      const decision = fx ? fx.present(type, title, { ...opts, detail, actions, silent: opts.silent || opts.progress != null })
        : { mode: 'banner', user: false };
      this._lastToastMode = decision.mode;
      if (decision.mode !== 'banner') {
        if (opts.record === true) this.notify({ type, title, detail, route: opts.route || null, thumb: opts.thumb || '', read: true });
        return 0;
      }
      const id = Date.now() + Math.random();
      const t = { id, key: opts.key || '', title, detail, msg: title, type, actions, thumb: opts.thumb || '', progress: opts.progress ?? null, duration, sticky, show: false, paused: false, cycle: 0 };
      this._toasts.push(t);
      requestAnimationFrame(() => {
        const live = this._toasts.find(x => x.id === id);
        if (live) live.show = true;
      });
      this._armToast(id, duration, sticky);
      const record = opts.record ?? (type === 'bad' || type === 'warn' || actions.length > 0);
      // Something the person just did and is looking at counts as already read.
      const seen = !document.hidden && (decision.user || (type !== 'bad' && type !== 'warn'));
      if (record) this.notify({ type, title, detail, route: opts.route || null, thumb: opts.thumb || '', read: seen });
      return id;
    },

    _armToast(id, duration, sticky) {
      clearTimeout(this._toastTimers[id]);
      const t = this._toasts.find(x => x.id === id);
      if (!t) return;
      t.remaining = duration;
      t.startedAt = Date.now();
      if (sticky) return;
      this._toastTimers[id] = setTimeout(() => this._removeToast(id), duration);
    },

    pauseToast(id) {
      const t = this._toasts.find(x => x.id === id);
      if (!t || t.paused || t.sticky) return;
      clearTimeout(this._toastTimers[id]);
      t.remaining = Math.max(800, (t.remaining || t.duration) - (Date.now() - (t.startedAt || Date.now())));
      t.paused = true;
    },

    resumeToast(id) {
      const t = this._toasts.find(x => x.id === id);
      if (!t || !t.paused) return;
      t.paused = false;
      t.startedAt = Date.now();
      clearTimeout(this._toastTimers[id]);
      this._toastTimers[id] = setTimeout(() => this._removeToast(id), t.remaining);
    },

    runToastAction(t, action) {
      try { if (typeof action.run === 'function') action.run(); else if (action.route) this.openRoute(action.route); } catch {}
      if (!action.keepOpen) this._removeToast(t.id);
    },

    visibleToasts() {
      return this._toasts.slice(-this.toastMaxVisible);
    },

    hiddenToastCount() {
      return Math.max(0, this._toasts.length - this.toastMaxVisible);
    },

    toastIcon(type) {
      const d = {
        ok: '<path d="M20 6 9 17l-5-5"/>',
        bad: '<path d="M18 6 6 18M6 6l12 12"/>',
        warn: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
        info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
        trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>',
        restart: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
        folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
        x: '<path d="M18 6 6 18M6 6l12 12"/>',
      }[type] || '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>';
      return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    },

    // ── Notification centre ────────────────────────────────────────────────
    notify({ type = 'info', title = '', detail = '', route = null, thumb = '', read = false } = {}) {
      if (!title) return;
      const last = this.notifications[0];
      if (last && last.title === title && last.detail === detail && Date.now() - last.time < 15000) return;
      this.notifications.unshift({ id: Date.now() + Math.random(), type, title, detail, route, thumb, time: Date.now(), read: !!read || this.notifPanelOpen });
      this.notifications = this.notifications.slice(0, 60);
      this._saveNotifications();
    },

    _saveNotifications() {
      try { localStorage.setItem('hl_notifications_v1', JSON.stringify(this.notifications.slice(0, 60))); } catch {}
    },

    needsYouItems() {
      const out = [];
      const review = Number(this.activitySummary?.ready_to_move || 0);
      const music = Number(this.activitySummary?.music_attention || 0);
      const alerts = Number(this.activitySummary?.alerts || 0);
      if (review > 0) out.push({ id: 'review', title: `${review} download${review === 1 ? ' is' : 's are'} ready to move`, detail: 'Check the files and destination before they go into your library.', action: 'Review', route: { tab: 'queue' } });
      if (music > 0) out.push({ id: 'music-review', title: `${music} music import${music === 1 ? '' : 's'} need attention`, detail: 'Review failed or repairing imports.', action: 'Review', route: { tab: 'queue' } });
      const items = this.activitySummary?.alertItems;
      if (Array.isArray(items)) {
        for (const alert of items) {
          const section = { storage: 'storage', navidrome: 'navidrome' }[alert.target];
          out.push({ id: 'server-' + alert.id, title: alert.title, detail: alert.message,
            action: alert.action || (section === 'navidrome' ? 'Open Music Settings' : 'Open'),
            route: section === 'storage' ? { nasStorage: alert.message || '', alertId: alert.id } : section ? { section } : { tab: 'activity' } });
        }
      } else if (alerts > 0) {
        out.push({ id: 'alerts', title: `${alerts} server alert${alerts === 1 ? '' : 's'}`,
          detail: 'Check server and library health in Home.', action: 'Open Home', route: { tab: 'activity' } });
      }
      return out;
    },

    notifUnreadCount() {
      return this.notifications.filter(n => !n.read).length;
    },

    notifBadge() {
      return this.needsYouItems().length + this.notifUnreadCount();
    },

    notifFiltered() {
      const f = this.notifFilter;
      if (f === 'problems') return this.notifications.filter(n => n.type === 'bad' || n.type === 'warn');
      if (f === 'done') return this.notifications.filter(n => n.type === 'ok');
      return this.notifications;
    },

    notifGroups() {
      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      const list = this.notifFiltered();
      const today = list.filter(n => n.time >= startOfDay.getTime());
      const earlier = list.filter(n => n.time < startOfDay.getTime());
      return [{ label: 'Today', items: today }, { label: 'Earlier', items: earlier }].filter(g => g.items.length);
    },

    notifTime(ts) {
      const d = new Date(ts);
      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      if (ts >= startOfDay.getTime()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    },

    toggleNotifPanel(anchor) {
      if (this.notifPanelOpen) { this.closeNotifPanel(); return; }
      try {
        const r = anchor?.getBoundingClientRect?.();
        if (r && r.width) {
          const right = Math.max(10, window.innerWidth - r.right - 8);
          this.notifPanelPos = { top: Math.round(r.bottom + 10), right: Math.round(window.innerWidth < 520 ? 10 : right) };
        }
      } catch {}
      this.notifPanelOpen = true;
      this._loadActivityAlerts?.(true);
      // Clear the stack of toasts: everything is in the panel now.
      this._toasts.forEach(t => this._removeToast(t.id));
    },

    closeNotifPanel() {
      if (!this.notifPanelOpen) return;
      this.notifPanelOpen = false;
      this.markNotificationsRead();
    },

    markNotificationsRead() {
      let changed = false;
      this.notifications.forEach(n => { if (!n.read) { n.read = true; changed = true; } });
      if (changed) this._saveNotifications();
    },

    clearNotifications() {
      this.notifications = [];
      this._saveNotifications();
    },

    openRoute(route) {
      if (!route) return;
      this.notifPanelOpen = false;
      if (typeof route.nasStorage === 'string') { this.openNasStorageReview(route.nasStorage, false, route.alertId || ''); return; }
      if (route.section) { this.openSettingsSection?.(route.section); return; }
      if (route.tab) this.showTab(route.tab);
      // Home has no tabs; its history and picks pages open from links like this.
      if (route.homeSection) {
        this.pendingHomeSection = route.homeSection; // read by Home if it has not started yet
        window.dispatchEvent(new CustomEvent('pimedia:home-section', { detail: route.homeSection }));
      }
    },

    async openNasStorageReview(message = '', refresh = false, alertId = '') {
      if (window.PiMediaPhone?.openNasStorageReview?.(message, alertId)) return;
      const detail = Alpine.store('mediaDetail');
      const review = {
        kind: 'Storage', title: 'NAS storage review', sub: message,
        summary: 'Check the largest categories first, then review files or finished downloads you no longer need.',
        facts: [{ label: 'Size breakdown', value: refresh ? 'Scanning folders…' : 'Loading…' }],
      };
      detail.show(review, [
        { label: 'Browse largest files', primary: true, handler: async () => {
          this.showTab('files');
          await Alpine.nextTick();
          const element = document.querySelector('.filesPage');
          if (!element) return;
          const files = Alpine.$data(element);
          files.sortBy = 'size';
          files.sortAsc = false;
        } },
        { label: 'Review downloads', tab: 'queue' },
        { label: 'Rescan sizes', handler: () => this.openNasStorageReview(message, true) },
      ]);
      const active = detail.item;
      try {
        const result = await (refresh ? API.storageCategoriesRefresh() : API.storageCategories());
        if (detail.item !== active) return;
        const format = bytes => `${(Number(bytes) / 1e9).toLocaleString(undefined, { maximumFractionDigits: 1 })} GB`;
        const disk = result?.disk;
        if (disk?.free_bytes != null) {
          active.sub = `${format(disk.free_bytes)} free`;
          if (disk.used_pct != null) active.progress = Number(disk.used_pct);
        }
        const largest = (result?.categories || []).filter(row => row.exists && row.size_bytes > 0)
          .sort((a, b) => b.size_bytes - a.size_bytes).slice(0, 4);
        active.facts = largest.map(row => ({ label: row.name, value: format(row.size_bytes) }));
        if (!active.facts.length) active.facts = [{ label: 'Size breakdown', value: 'No folders could be measured' }];
      } catch {
        if (detail.item === active) active.facts = [{ label: 'Size breakdown', value: 'Unavailable' }];
      }
    },

    // ── Shared glass confirm dialog ────────────────────────────────────────
    confirm(opts = {}) {
      if (typeof opts === 'string') opts = { message: opts };
      if (this._confirmResolve) this._confirmResolve(false);
      const tone = opts.tone || (opts.danger ? 'danger' : 'primary');
      this.confirmDialog = {
        open: true,
        title: opts.title || 'Are you sure?',
        message: opts.message || '',
        confirmLabel: opts.confirmLabel || (tone === 'danger' ? 'Delete' : 'Confirm'),
        cancelLabel: opts.cancelLabel || 'Cancel',
        tone,
        icon: opts.icon || (tone === 'danger' ? 'trash' : 'info'),
        checkLabel: opts.checkLabel || '',
        checkDetail: opts.checkDetail || '',
        checked: opts.checked !== false && !!opts.checkLabel,
        thumb: opts.thumb || '',
      };
      Alpine.nextTick(() => document.querySelector('.gsConfirm [data-confirm-cancel]')?.focus());
      return new Promise(resolve => { this._confirmResolve = resolve; });
    },

    resolveConfirm(ok) {
      const resolve = this._confirmResolve;
      this._confirmResolve = null;
      const checked = !!this.confirmDialog.checked;
      this.confirmDialog = { ...this.confirmDialog, open: false };
      if (resolve) resolve(ok ? { ok: true, checked } : false);
    },

    guide(title, text, duration = 7000) {
      clearTimeout(this._helperTimer);
      this.helper = { show: true, title, text };
      this._helperTimer = setTimeout(() => {
        this.helper = { ...this.helper, show: false };
      }, duration);
    },

    hideGuide() {
      clearTimeout(this._helperTimer);
      this.helper = { ...this.helper, show: false };
    },

    focusHelperTarget(selector = '[data-main-search]') {
      Alpine.nextTick(() => {
        requestAnimationFrame(() => {
          const el = document.querySelector(selector);
          if (!el) return;
          try {
            el.focus();
            el.select?.();
            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
            el.classList.remove('helperFocusPulse');
            void el.offsetWidth;
            el.classList.add('helperFocusPulse');
            setTimeout(() => el.classList.remove('helperFocusPulse'), 1800);
          } catch {}
        });
      });
    },

    _removeToast(id) {
      clearTimeout(this._toastTimers[id]);
      delete this._toastTimers[id];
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
        if (!this.token || document.hidden || this.offlineMode) return;
        Alpine.store('nowPlaying')._poll();
        if (this.realtimeState !== 'connected') {
          this.refreshAccess();
          const token = this.token;
          API.watchSeriesRevision().then(({ revision }) => {
            if (!revision || token !== this.token) return;
            if (this._seriesRevision?.token === token && this._seriesRevision.revision !== revision) API.watchChanged();
            this._seriesRevision = { token, revision };
          }).catch(() => {});
        }
        const now = Date.now();
        const reconcileInterval = this.realtimeState === 'connected' ? 60000 : 15000;
        if (now - this._lastQueueReconcile < reconcileInterval) return;
        this._lastQueueReconcile = now;
        Alpine.store('queue').poll();
        this._loadActivityAlerts(false);
      }, 15000);
    },

    _startEventStream() {
      this._stopEventStream();
      if (!this.token || this.offlineMode || typeof EventSource === 'undefined') {
        this.realtimeState = 'idle';
        return;
      }
      this.realtimeState = 'connecting';
      const url = `/api/v1/events/stream?token=${encodeURIComponent(this.token)}`;
      const source = new EventSource(url);
      this._eventSource = source;
      source.onopen = () => {
        if (this._eventSource === source) {
          this._eventReconnectDelay = 1500;
          this.realtimeState = 'connected';
          this.refreshAccess();
        }
      };
      source.onerror = () => {
        this._scheduleEventStreamReconnect(source);
      };
      source.addEventListener('hello', () => {
        if (this._eventSource === source) this.realtimeState = 'connected';
      });
      for (const name of ['queue.changed', 'activity.changed', 'files.changed', 'settings.changed', 'watch.changed', 'jam.changed', 'music.changed']) {
        source.addEventListener(name, (event) => this._handleRealtimeEvent(name, event));
      }
    },

    _scheduleEventStreamReconnect(source) {
      if (this._eventSource !== source) return;
      this.realtimeState = 'reconnecting';
      try { source.close(); } catch {}
      this._eventSource = null;
      clearTimeout(this._eventReconnectTimer);
      const nativeRelay = !!window.webkit?.messageHandlers?.atriumConnection;
      if (!this.token || this.offlineMode || (!nativeRelay && navigator.onLine === false) || typeof EventSource === 'undefined') return;
      const delay = this._eventReconnectDelay || 1500;
      this._eventReconnectDelay = Math.min(30000, Math.round(delay * 1.8));
      this._eventReconnectTimer = setTimeout(() => {
        this._eventReconnectTimer = null;
        if (!this.token || this.offlineMode || (!nativeRelay && navigator.onLine === false)) return;
        if (nativeRelay) {
          this.syncServer();
          return;
        }
        this._checkServerReachable().then(reachable => {
          if (this._eventSource || !this.token || this.offlineMode || navigator.onLine === false) return;
          if (reachable) this._startEventStream();
          else this._scheduleEventStreamReconnect(null);
        });
      }, delay);
    },

    _stopEventStream() {
      clearTimeout(this._eventReconnectTimer);
      this._eventReconnectTimer = null;
      if (this._eventSource) {
        try { this._eventSource.close(); } catch {}
      }
      this._eventSource = null;
      this.realtimeState = this.token ? 'idle' : 'idle';
      for (const timer of Object.values(this._eventRefreshTimers || {})) clearTimeout(timer);
      this._eventRefreshTimers = {};
    },

    _debouncedRealtime(key, delay, fn) {
      clearTimeout(this._eventRefreshTimers[key]);
      this._eventRefreshTimers[key] = setTimeout(() => {
        delete this._eventRefreshTimers[key];
        Promise.resolve(fn()).catch(() => {});
      }, delay);
    },

    _handleRealtimeEvent(name, event) {
      if (!this.token) return;
      let payload = {};
      try { payload = JSON.parse(event.data || '{}')?.payload || {}; } catch {}
      if (name === 'music.changed') {
        this._debouncedRealtime('music-metadata', 500, () => API.musicMetadataChanged());
      } else if (name === 'queue.changed') {
        if (payload.source === 'music' && /^(DONE|IMPORTED|COMPLETE)$/i.test(payload.status || '')) {
          API.musicLibraryChanged();
        }
        this._debouncedRealtime('queue', 350, async () => {
          await Alpine.store('queue').poll();
          this._loadActivityAlerts(true);
        });
        this._debouncedRealtime('activity', 650, () => {
          window.dispatchEvent(new CustomEvent('pimedia:activity-refresh', { detail: { source: 'queue', payload } }));
        });
      } else if (name === 'activity.changed' || name === 'settings.changed') {
        if (name === 'settings.changed' && payload.reason === 'user-access') this.refreshAccess();
        if (name === 'activity.changed') this._handleActivityNotification(payload);
        this._debouncedRealtime('activity-alerts', 400, () => this._loadActivityAlerts(true));
        this._debouncedRealtime('activity', 650, () => {
          window.dispatchEvent(new CustomEvent('pimedia:activity-refresh', { detail: { source: name, payload } }));
        });
      } else if (name === 'jam.changed') {
        const jam = Alpine.store('jam');
        if (jam?.session?.id === payload.sessionId) this._debouncedRealtime('jam', 60, () => jam.poll());
      } else if (name === 'watch.changed') {
        API.watchChanged(payload);
      } else if (name === 'files.changed') {
        if (payload.action === 'library-refresh') {
          const library = payload.library;
          if (library === 'watch') {
            API.watchChanged();
          }
          if (library === 'music') API.musicLibraryChanged();
          window.dispatchEvent(new CustomEvent('pimedia:library-refreshed', { detail: library }));
          return;
        }
        window.dispatchEvent(new CustomEvent('pimedia:files-changed', { detail: payload }));
      }
    },

    _handleActivityNotification(payload = {}) {
      if (!document.hidden) return;
      const kind = String(payload.kind || '').toLowerCase();
      if (!['kindle', 'kobo'].includes(kind)) return;
      const title = kind === 'kindle' ? 'Kindle delivery update' : 'Kobo delivery update';
      const body = payload.title || (kind === 'kindle' ? 'Send to Kindle updated' : 'Kobo delivery updated');
      this.showBrowserNotification(title, body, {
        tag: `activity:${payload.id || kind}:${payload.severity || ''}`,
        url: '/?tab=activity',
      });
    },

    async _loadActivityAlerts(force = false) {
      if (!this.token || this.offlineMode) return;
      const now = Date.now();
      if (!force && now - this._lastAlertCheck < 30000) return;
      this._lastAlertCheck = now;
      try {
        const token = this.token;
        const data = await API.activitySummary();
        const alertItems = data?.alert_items ?? (Number(data?.alerts) > 0
          ? await API.activityAlerts().then(result => result.alerts).catch(() => null) : []);
        if (this.token !== token) return;
        this.activitySummary = {
          alerts: Array.isArray(alertItems) ? alertItems.length : Number(data?.alerts || 0),
          alertItems,
          needs_review: Number(data?.needs_review || 0),
          ready_to_move: Number(data?.ready_to_move || 0),
          music_attention: Number(data?.music_attention || 0),
        };
      } catch {}
    },

    async _loadBrowserNotificationPreference() {
      if (!this.token || this.offlineMode || !API.notificationPreferences) return;
      try {
        const prefs = await API.notificationPreferences();
        this.browserNotifications = !!prefs.browser_notifications && this.notificationPermission !== 'denied';
        localStorage.setItem('hl_browser_notifications', this.browserNotifications ? '1' : '0');
      } catch {}
    },

    async setBrowserNotificationsPreference(enabled) {
      if (!enabled) {
        this.browserNotifications = false;
        localStorage.setItem('hl_browser_notifications', '0');
        return false;
      }
      if (typeof Notification === 'undefined') {
        this.notificationPermission = 'unsupported';
        this.browserNotifications = false;
        localStorage.setItem('hl_browser_notifications', '0');
        this.toast('Browser notifications are not supported here', 'warn');
        return false;
      }
      if (Notification.permission === 'default') {
        this.notificationPermission = await Notification.requestPermission();
      } else {
        this.notificationPermission = Notification.permission;
      }
      this.browserNotifications = this.notificationPermission === 'granted';
      localStorage.setItem('hl_browser_notifications', this.browserNotifications ? '1' : '0');
      if (!this.browserNotifications) this.toast('Notifications are blocked for this app', 'warn');
      return this.browserNotifications;
    },

    async syncNativeNotificationPermission(action = 'status') {
      const bridge = window.webkit?.messageHandlers?.atriumNotificationPermission;
      if (!bridge) return;
      // Ignore older status replies if a newer check or request has started.
      const check = this._nativeNotificationCheck = (this._nativeNotificationCheck || 0) + 1;
      try {
        const status = await bridge.postMessage(action);
        if (this._nativeNotificationCheck === check) this.nativeNotificationPermission = status;
      } catch {}
    },

    async requestPhoneNotificationPermission() {
      if (window.webkit?.messageHandlers?.atriumNotificationPermission) {
        await this.syncNativeNotificationPermission('allow');
        return;
      }
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try { await Notification.requestPermission(); } catch {}
        this.notificationPermission = Notification.permission;
      }
    },

    async showBrowserNotification(title, body = '', options = {}) {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      if (!window.matchMedia(PIMEDIA_PHONE_LAYOUT).matches && !this.browserNotifications) return;
      const payload = {
        body,
        tag: options.tag || `pimedia-${Date.now()}`,
        icon: '/icons/pwa-192.png',
        badge: '/icons/maskable-192.png',
        data: { url: options.url || '/?tab=queue' },
        silent: options.silent ?? window.matchMedia(PIMEDIA_PHONE_LAYOUT).matches,
      };
      try {
        const reg = await navigator.serviceWorker?.ready;
        if (reg?.showNotification) {
          await reg.showNotification(title, payload);
          return;
        }
      } catch {}
      try { new Notification(title, payload); } catch {}
    },

    _queueNotificationKey(item, kind) {
      return `${kind}:${item.id || item.request_id || item.info_hash || item.url || item.title || ''}`;
    },

    _queueNotificationState(item, kind) {
      if (kind === 'torrent') {
        const status = String(item.status || '').toLowerCase();
        if (status === 'cancelled' || status === 'removed') return status;
        if (item.auto_move_pending || status === 'moving') return 'importing';
        return String(item.ui_state || status).toLowerCase();
      }
      if (kind === 'music') return String(item.status || '').toUpperCase();
      return String(item.status || '').toLowerCase();
    },

    _snapshotQueueNotifications(torrents = [], music = [], yt = []) {
      const seen = {};
      for (const item of torrents || []) {
        seen[this._queueNotificationKey(item, 'torrent')] = this._queueNotificationState(item, 'torrent');
      }
      for (const item of music || []) seen[this._queueNotificationKey(item, 'music')] = this._queueNotificationState(item, 'music');
      for (const item of yt || []) seen[this._queueNotificationKey(item, 'video')] = this._queueNotificationState(item, 'video');
      this._queueNotifySeen = seen;
    },

    _collectMusicCompletion(name, owner) {
      if (this._musicNoticeOwner !== owner) {
        clearTimeout(this._musicNoticeTimer);
        this._musicNoticeNames = new Set();
        this._musicNoticeOwner = owner;
      }
      (this._musicNoticeNames ||= new Set()).add(name);
      clearTimeout(this._musicNoticeTimer);
      this._musicNoticeTimer = setTimeout(() => {
        if (API.cacheIdentity() !== owner) return;
        const names = [...this._musicNoticeNames];
        this._musicNoticeNames.clear();
        if (!names.length) return;
        const title = names.length === 1 ? 'Music import complete' : `${names.length} songs added to your library`;
        const detail = names.length === 1 ? names[0] : 'Your music downloads are ready';
        const bridge = window.webkit?.messageHandlers?.atriumNotifications;
        if (document.hidden) {
          this.notify({ type: 'ok', title, detail, route: { tab: 'queue' } });
          if (bridge) bridge.postMessage({ id: 'music-import-summary', title, detail });
          else this.showBrowserNotification(title, detail, { tag: 'music-import-summary', silent: true });
        } else this.toast(detail, 'ok', { title, record: true, key: 'music-import-summary', route: { tab: 'queue' }, sound: 'music' });
      }, 12000);
    },

    _handleQueueNotifications(torrents = [], music = [], yt = []) {
      const bridge = window.webkit?.messageHandlers?.atriumNotifications;
      const owner = API.cacheIdentity();
      const snapshotKey = bridge && owner ? 'hl_ios_download_transitions:' + owner : '';
      const first = !this._queueNotifyReady || this._queueNotifyOwner !== owner;
      let previous = first ? {} : { ...this._queueNotifySeen };
      if (first && snapshotKey) {
        try { previous = JSON.parse(localStorage.getItem(snapshotKey) || '{}') || {}; } catch {}
      }
      this._queueNotifyReady = true;
      this._queueNotifyOwner = owner;
      this._snapshotQueueNotifications(torrents, music, yt);
      if (snapshotKey) {
        const pending = Object.fromEntries(Object.entries(this._queueNotifySeen)
          .filter(([, state]) => /^(active|queued|processing|downloading|importing|paused|review|ready)$/i.test(state))
          .slice(0, 500));
        try { localStorage.setItem(snapshotKey, JSON.stringify(pending)); } catch {}
      }

      // Each kind of good news has its own tone (js/feedback-fx.js).
      const soundFor = (item, kind) => {
        if (kind === 'music') return 'music';
        if (kind === 'video') return 'video';
        const category = String(item?.category || item?.media_type || '').toLowerCase();
        if (item?.workflow_owner === 'books' || /book|audio/.test(category)) return 'book';
        if (/music|album/.test(category)) return 'music';
        return /movie|film|tv|show|series|anime|video/.test(category) ? 'video' : '';
      };
      const notify = (item, kind, title, body, nativeTitle, tone = /attention|failed/i.test(title) ? 'bad' : /review/i.test(title) ? 'warn' : 'ok') => {
        const key = this._queueNotificationKey(item, kind);
        const state = this._queueNotificationState(item, kind);
        if (!key || previous[key] === state || (first && !previous[key])) return;
        if (bridge && nativeTitle && previous[key]) {
          try { bridge.postMessage({ id: `${key}:${state}`.slice(0, 240), title: nativeTitle, detail: String(body).slice(0, 180) }); } catch {}
        }
        const route = { tab: 'queue' };
        if (kind === 'music' && (item.sourceType === 'csv' || String(item.request_id || '').startsWith('csv_'))) route.musicImport = item.request_id;
        const thumb = item?.poster_url || item?.poster || item?.cover_url || item?.thumbnail || '';
        if (document.hidden) {
          this.notify({ type: tone, title, detail: body, route, thumb });
          if (!bridge) this.showBrowserNotification(title, body, { tag: 'server-downloads-summary', silent: true, url: '/?tab=queue' });
          return;
        }
        const action = tone === 'warn' ? 'Review' : tone === 'bad' ? 'Open' : 'View';
        this.toast(body, tone, { title, thumb, record: true, route, sound: soundFor(item, kind), actions: [{ label: action, primary: tone === 'warn', route }] });
      };

      const username = String(this.user?.username || owner).toLowerCase();
      for (const item of torrents || []) {
        const requesters = (item.requested_by_users || []).concat(item.requested_by || []).filter(Boolean);
        if (requesters.length && !requesters.some(user => String(user).toLowerCase() === username)) continue;
        const state = this._queueNotificationState(item, 'torrent');
        const name = item.media_title || item.display_title || item.title || 'Download';
        const status = String(item.status || '').toLowerCase();
        if (state === 'review' && status === 'staging_missing') {
          notify(item, 'torrent', 'Download files need a recheck',
            name + ' · Atrium could not find the downloaded files. Open Downloads and use Recheck.',
            'Download files need a recheck', 'warn');
        } else if (state === 'review') {
          const reason = item.review_reason || String(item.status_message || '').match(/^Needs review: (.+)/i)?.[1] ||
            'Check the files and library destination before importing.';
          notify(item, 'torrent', 'Download needs review', name + ' · ' + reason, 'Download needs review');
        } else if (state === 'failed') {
          const reason = item.diagnostic || item.status_message || 'Open Downloads to see the cause and retry options.';
          notify(item, 'torrent', 'Download failed', name + ' · ' + reason);
        } else if (state === 'done') {
          notify(item, 'torrent', 'Added to your library', name, 'Added to your library');
        }
      }
      for (const item of music || []) {
        const state = this._queueNotificationState(item, 'music');
        const name = item.title || item.requested_name || item.url || 'Music import';
        if (item.csvReviewCount > 0 && ['DONE', 'IMPORTED', 'FAILED'].includes(state)) {
          notify(item, 'music', 'Playlist import ready for review', name + ' · ' + item.csvReviewCount + ' to match', 'Playlist import ready for review');
        } else if (['DONE', 'IMPORTED'].includes(state)) {
          const key = this._queueNotificationKey(item, 'music');
          if (previous[key] && previous[key] !== state) this._collectMusicCompletion(name, owner);
        }
        else if (['FAILED', 'RETRY_LATER'].includes(state) && item.downloadStatus !== 'cancelled') notify(item, 'music', 'Music import needs attention', name);
      }
      for (const item of yt || []) {
        const state = this._queueNotificationState(item, 'video');
        const name = item.title || item.url || 'Video download';
        if (['done', 'completed'].includes(state)) notify(item, 'video', 'Video download complete', name, 'Video download finished');
        else if (state === 'failed') notify(item, 'video', 'Video download failed', name);
      }
    },

    markUpdateAvailable(worker) {
      this.waitingServiceWorker = worker || this.waitingServiceWorker;
      this.updateAvailable = true;
    },

    reloadForUpdate() {
      const downloads = Alpine.store('offlineDownloads')?.items || [];
      if (downloads.some(item => ['active', 'queued', 'cancelling'].includes(item.status))) {
        this.toast('Finish your offline downloads before reloading.', 'info');
        return;
      }
      if (this.waitingServiceWorker) {
        this._reloadingForUpdate = true;
        this.waitingServiceWorker.postMessage({ type: 'SKIP_WAITING', userInitiated: true });
        return;
      }
      window.location.reload();
    },
  });

  // Global queue store (shared between queue tab and badge)
  Alpine.store('queue', {
    torrentItems: [],
    archivedTorrentItems: [],
    torrentHealth: null,
    torrentProfiles: [],
    torrentArchiveSummary: { count: 0, by_category: {}, items: [] },
    torrentAutomationNotices: [],
    musicItems: [],
    ytItems: [],
    _lastSignature: '',
    _polling: false,
    _lastPollAt: 0,
    _lastSuccessfulPollAt: 0,

    isBooksTorrent(item) {
      const category = String(item?.category || '').toLowerCase();
      return item?.workflow_owner === 'books' || ['book', 'books', 'ebook', 'ebooks'].includes(category);
    },

    // One classifier for every download type. The Downloads tabs, their
    // counts and the sidebar/dock badge all use it, so a badge can never
    // count something the list hides (e.g. a paused torrent).
    torrentGroup(item) {
      if (item?.archived || item?.archived_at) return 'archived';
      const group = String(item?.queue_group || '').toLowerCase();
      if (['active', 'ready', 'moved', 'failed', 'archived'].includes(group)) return group;
      const s = String(item?.status || '').toLowerCase();
      const lifecycle = String(item?.lifecycle_status || '').toLowerCase();
      if (s === 'failed' || lifecycle === 'failed') return 'failed';
      if (['moved', 'completed', 'done'].includes(s) || lifecycle === 'moved') return 'moved';
      if (['ready', 'ready_for_review', 'staging_missing'].includes(s) || lifecycle === 'ready_for_review') return 'ready';
      return 'active';
    },

    torrentImportProgress(item) {
      if (item?.status === 'moving' || item?.auto_move_phase === 'moving') {
        if (item.move_file_total > 0) {
          return { label: 'Moving to library…', message: `${item.move_file_count || 0} of ${item.move_file_total} files moved into your library.` };
        }
        return { label: 'Moving to library…', message: 'Atrium is moving the downloaded files into your library.' };
      }
      if (item?.auto_move_phase === 'checking' || item?.status === 'finalising') {
        return { label: 'Checking files…', message: 'Atrium is checking the downloaded files and where they belong.' };
      }
      if (item?.auto_move_pending) {
        return { label: 'Waiting to move', message: 'Download complete. Atrium will check the files for automatic import.' };
      }
      return null;
    },

    // Returns attention | review | active | queued | recent | idle.
    phaseOf(item, type) {
      if (!item) return 'idle';
      if (type === 'torrent') {
        if (item.archived || item.archived_at) return 'idle';
        const group = this.torrentGroup(item);
        const status = String(item.status || '').toLowerCase();
        const state = String(item.ui_state || '').toLowerCase();
        const action = String(item.suggested_action || item.primary_action || '').toLowerCase();
        if (group === 'failed' || item.health_level === 'bad' || status === 'staging_missing') return 'attention';
        if (item.auto_move_pending) return 'active';
        if (group === 'ready' || state === 'review' || action === 'review') return 'review';
        if (group === 'active') return status === 'queued' ? 'queued' : 'active';
        if (group === 'moved') return 'recent';
        return 'idle';
      }
      if (type === 'music') {
        if (item.archived || item.archived_at) return 'idle';
        const status = String(item.status || '').toUpperCase();
        if (status === 'FAILED' || status === 'RETRY_LATER') return 'attention';
        if (status === 'PROCESSING' || status === 'PAUSED') return 'active';
        if (status === 'QUEUED') return 'queued';
        if (status === 'DONE' || status === 'IMPORTED') return 'recent';
        return 'idle';
      }
      if (type === 'video') {
        if (item.archived) return 'idle';
        const status = String(item.status || '').toLowerCase();
        if (status === 'failed') return 'attention';
        if (status === 'downloading') return 'active';
        if (['done', 'completed'].includes(status)) return 'recent';
        return 'queued';
      }
      return 'idle';
    },

    isMovingPhase(phase) {
      return phase === 'active' || phase === 'queued';
    },

    get activeCount() {
      const moving = (items, type) => (items || []).filter(i => this.isMovingPhase(this.phaseOf(i, type))).length;
      return moving(this.torrentItems, 'torrent')
        + moving(this.musicItems, 'music')
        + moving(this.ytItems, 'video');
    },

    get reviewCount() {
      return this.torrentItems.filter(i => {
        const status = String(i.status || '').toLowerCase();
        const group = String(i.queue_group || '').toLowerCase();
        if (i.auto_move_pending || i.archived_at) return false;
        return group === 'ready' || ['ready', 'ready_for_review', 'staging_missing'].includes(status);
      }).length;
    },

    // Downloads sidebar/dock badge: things moving plus things waiting on you.
    get badgeCount() {
      return this.activeCount + this.reviewCount;
    },

    get offlineCount() {
      const items = Alpine.store('offlineDownloads')?.items || [];
      return items.filter(i => ['active', 'queued', 'paused', 'pausing', 'cancelling'].includes(String(i.status || '').toLowerCase())).length;
    },

    _mergeItems(current, next, keyFn) {
      const existing = new Map();
      for (const item of current || []) {
        const key = keyFn(item);
        if (key) existing.set(key, item);
      }
      return (next || []).map(item => {
        const key = keyFn(item);
        const old = key ? existing.get(key) : null;
        if (!old) return item;
        Object.assign(old, item);
        return old;
      });
    },

    _signature() {
      const compact = (items, keyFn) => (items || []).map(i => [
        keyFn(i),
        i.status || '',
        i.ui_state || '',
        i.archived ? 'archived' : '',
        Math.round(Number(i.progress || i.downloadPercent || 0)),
        i.updated_at || '',
      ].join(':')).join('|');
      return [
        compact(this.torrentItems, i => i.id || i.info_hash || i.title || ''),
        compact(this.archivedTorrentItems, i => i.id || i.info_hash || i.title || ''),
        compact(this.musicItems, i => i.request_id || i.id || i.url || ''),
        compact(this.ytItems, i => i.id || i.url || i.title || ''),
      ].join('||');
    },

    async poll() {
      if (this._polling) return;
      this._polling = true;
      try {
        const [tq, mq, yq] = await Promise.allSettled([
          API.torrentQueue(),
          API.musicQueue(),
          API.ytQueue(),
        ]);
        if (tq.status === 'fulfilled') {
          this.torrentItems = this._mergeItems(
            this.torrentItems,
            tq.value.queue || tq.value || [],
            i => i.id || i.info_hash || i.title || ''
          );
          this.archivedTorrentItems = this._mergeItems(
            this.archivedTorrentItems,
            tq.value.archived || [],
            i => i.id || i.info_hash || i.title || ''
          );
          this.torrentHealth = tq.value.health || this.torrentHealth;
          this.torrentArchiveSummary = tq.value.archive_summary || this.torrentArchiveSummary;
          this.torrentAutomationNotices = tq.value.automation_notices || [];
        }
        if (mq.status === 'fulfilled') {
          const v = mq.value;
          this.musicItems = this._mergeItems(
            this.musicItems,
            (v.processing ? [v.processing] : []).concat(v.queued || []).concat(v.history || []),
            i => i.request_id || i.id || i.url || i.title || ''
          );
        }
        if (yq.status === 'fulfilled') {
          this.ytItems = this._mergeItems(
            this.ytItems,
            Array.isArray(yq.value) ? yq.value : [],
            i => i.id || i.url || i.title || ''
          );
        }
        const sig = this._signature();
        Alpine.store('app')?._handleQueueNotifications?.(this.torrentItems, this.musicItems, this.ytItems);
        if (sig !== this._lastSignature) {
          this._lastSignature = sig;
          window.dispatchEvent(new CustomEvent('pimedia:queue-updated'));
        }
        this._lastPollAt = Date.now();
        if ([tq, mq, yq].some(result => result.status === 'fulfilled')) this._lastSuccessfulPollAt = this._lastPollAt;
      } catch { /* ignore poll errors */ }
      finally { this._polling = false; }
    },

    async loadTorrentExtras() {
      const [health, profiles, archive] = await Promise.allSettled([
        API.torrentQueueHealth(),
        API.torrentProfiles(),
        API.torrentArchive(),
      ]);
      if (health.status === 'fulfilled') this.torrentHealth = health.value;
      if (profiles.status === 'fulfilled') this.torrentProfiles = profiles.value.items || [];
      if (archive.status === 'fulfilled') {
        this.torrentArchiveSummary = archive.value || this.torrentArchiveSummary;
        this.archivedTorrentItems = archive.value.items || this.archivedTorrentItems;
      }
    },
  });

  Alpine.store('offlineDownloads', {
    _items: [],
    get items() {
      void Alpine.store('app')?.token;
      const owner = API.cacheIdentity(true);
      return this._items.filter(row => !row.owner || row.owner === owner);
    },
    _noticeTimer: null,
    _noticeOwner: '',
    _noticeResults: {},
    scheduleSummary(job, previousStatus) {
      const owner = API.cacheIdentity();
      if (owner !== this._noticeOwner) {
        this._noticeResults = {};
        this._noticeOwner = owner;
      }
      clearTimeout(this._noticeTimer);
      if (['done', 'failed'].includes(job.status) && previousStatus && previousStatus !== job.status) {
        this._noticeResults[job.id] = { title: job.title, status: job.status, detail: job.error || job.subtitle };
      }
      if (!Object.keys(this._noticeResults).length || this.items.some(row => ['active', 'queued', 'pausing', 'cancelling'].includes(row.status))) return;
      this._noticeTimer = setTimeout(() => this.flushSummary(), 12000);
    },
    flushSummary() {
      if (API.cacheIdentity() !== this._noticeOwner) { this._noticeResults = {}; return; }
      if (this.items.some(row => ['active', 'queued', 'pausing', 'cancelling'].includes(row.status))) return;
      const rows = Object.values(this._noticeResults);
      this._noticeResults = {};
      if (!rows.length) return;
      const failed = rows.filter(row => row.status === 'failed').length;
      const title = failed ? 'Offline downloads need attention' : 'Offline downloads complete';
      const detail = rows.length === 1 ? `${rows[0].title}: ${rows[0].detail || 'Ready offline'}`
        : `${rows.length - failed} downloads ready offline${failed ? ` · ${failed} failed` : ''}`;
      const app = Alpine.store('app');
      app?.notify?.({ title, detail, type: failed ? 'warn' : 'ok', route: { tab: 'queue', deviceLocal: true } });
      if (!document.hidden) app?.toast?.(detail, failed ? 'warn' : 'ok', 5000, { title, key: 'offline-summary', record: false, sound: 'offline' });
      else if (window.webkit?.messageHandlers?.atriumNotifications) {
        window.webkit.messageHandlers.atriumNotifications.postMessage({ id: 'offline-summary', title, detail: detail.slice(0, 180), offline: '1' });
      } else app?.showBrowserNotification?.(title, detail, { tag: 'offline-summary', silent: true });
    },
    hydrate() {
      try {
        const rows = JSON.parse(localStorage.getItem('hl_offline_downloads') || '[]') || [];
        this._items = rows.map(item => {
          if (['active', 'queued', 'pausing', 'cancelling'].includes(item?.status) ||
              (item?.controlKind === 'manga' && item.status === 'paused')) {
            return {
              ...item,
              status: 'interrupted',
              subtitle: 'The app closed before this download finished.',
              error: '',
              pausable: false,
              resumable: false,
              cancelable: false,
            };
          }
          return item;
        });
      }
      catch { this._items = []; }
    },
    persist() {
      try { localStorage.setItem('hl_offline_downloads', JSON.stringify(this._items.slice(0, 80))); } catch {}
    },
    upsert(item = {}) {
      const id = item.id || `offline:${Date.now()}:${Math.random()}`;
      const now = Math.floor(Date.now() / 1000);
      const existing = this._items.find(row => row.id === id);
      const previousStatus = existing?.status;
      const next = {
        id,
        owner: item.owner || existing?.owner || '',
        kind: item.kind || existing?.kind || 'offline',
        artwork: item.artwork ?? existing?.artwork ?? '',
        retry: item.retry ?? existing?.retry ?? null,
        title: item.title || existing?.title || 'Offline download',
        subtitle: item.subtitle ?? existing?.subtitle ?? '',
        status: item.status || existing?.status || 'queued',
        progress: Number(item.progress ?? existing?.progress ?? 0),
        done: Number(item.done ?? existing?.done ?? 0),
        total: Number(item.total ?? existing?.total ?? 0),
        error: item.error ?? (item.status === 'active' || item.status === 'done' ? '' : existing?.error) ?? '',
        root: item.root || existing?.root || '',
        rel: item.rel || item.path || existing?.rel || '',
        cancelable: item.cancelable ?? existing?.cancelable ?? false,
        pausable: item.pausable ?? existing?.pausable ?? false,
        resumable: item.resumable ?? existing?.resumable ?? false,
        controlKind: item.controlKind || existing?.controlKind || '',
        updated_at: now,
        created_at: existing?.created_at || now,
      };
      if (next.kind === 'video' && next.root && next.rel) {
        this._items = this._items.filter(row => {
          if (row.id === id) return true;
          if (row.kind !== 'video' || row.root !== next.root || row.rel !== next.rel) return true;
          return !['active', 'queued'].includes(String(row.status || ''));
        });
      }
      if (existing) Object.assign(existing, next);
      else {
        this._items.unshift(next);
      }
      this._items = this._items.slice(0, 80);
      this.persist();
      if (!next.owner || next.owner === API.cacheIdentity(true)) this.scheduleSummary(next, previousStatus);
      window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed'));
      return next;
    },
    complete(id, patch = {}) {
      return this.upsert({ id, status: 'done', progress: 100, ...patch });
    },
    fail(id, error, patch = {}) {
      return this.upsert({ id, status: 'failed', error: String(error || 'Failed'), ...patch });
    },
    pause(id) {
      const item = this.items.find(row => row.id === id);
      if (!item || !item.pausable || !['active', 'queued', 'pausing'].includes(item.status)) return;
      window.PiMediaMangaDownloadControls?.get?.(id)?.pause?.();
      this.upsert({ ...item, status: 'paused', resumable: true });
      window.dispatchEvent(new CustomEvent('pimedia:offline-download-control', { detail: { id, action: 'pause' } }));
    },
    resume(id) {
      const item = this.items.find(row => row.id === id);
      if (!item || !item.resumable || item.status !== 'paused') return;
      window.PiMediaMangaDownloadControls?.get?.(id)?.resume?.();
      this.upsert({ ...item, status: 'active', resumable: false });
      window.dispatchEvent(new CustomEvent('pimedia:offline-download-control', { detail: { id, action: 'resume' } }));
    },
    cancel(id) {
      const item = this.items.find(row => row.id === id);
      if (!item || !item.cancelable || !['active', 'queued', 'paused', 'pausing', 'cancelling'].includes(item.status)) return;
      window.PiMediaMangaDownloadControls?.get?.(id)?.cancel?.();
      this.upsert({ ...item, status: 'cancelling', pausable: false, resumable: false });
      window.dispatchEvent(new CustomEvent('pimedia:offline-download-control', { detail: { id, action: 'cancel' } }));
    },
    dismissFailed(ids) {
      const selected = new Set(ids);
      const owner = API.cacheIdentity(true);
      this._items = this._items.filter(item =>
        (item.owner && item.owner !== owner) || !selected.has(item.id) || !['failed', 'interrupted'].includes(item.status));
      this.persist();
      window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed'));
    },
    clearDone(includeFailures = true) {
      const statuses = includeFailures ? ['done', 'failed', 'cancelled', 'interrupted'] : ['done', 'cancelled'];
      const owner = API.cacheIdentity(true);
      this._items = this._items.filter(item => (item.owner && item.owner !== owner) || !statuses.includes(item.status));
      this.persist();
      window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed'));
    },
  });
  Alpine.store('offlineDownloads').hydrate();
  window.PiMediaOffline?.resumeNativeTransfers?.();

  Alpine.store('mediaDetail', {
    open: false,
    item: null,
    actions: [],
    groups: [],
    show(item = {}, actions = []) {
      this.item = item || {};
      this.actions = (Array.isArray(actions) ? actions : []).map(action => ({
        ...action,
        disabled: action?.disabled === true,
      }));
      this.groups = this._groupActions(this.actions);
      this.open = true;
    },
    close() {
      this.open = false;
      this.item = null;
      this.actions = [];
      this.groups = [];
    },
    _groupActions(actions = []) {
      const order = ['primary', 'normal', 'danger'];
      const grouped = actions.reduce((acc, action) => {
        if (!action || action.hidden) return acc;
        const group = action.danger ? 'danger' : (action.primary ? 'primary' : (action.group || 'normal'));
        if (!acc[group]) acc[group] = [];
        acc[group].push(action);
        return acc;
      }, {});
      return order
        .filter(group => grouped[group]?.length)
        .map(group => ({ group, actions: grouped[group] }));
    },
    run(action) {
      if (!action || action.disabled === true) return;
      const item = this.item;
      this.close();
      if (typeof action.handler === 'function') action.handler(item);
      else if (action.tab) Alpine.store('app').showTab(action.tab);
    },
    copy(text, label = 'Copied') {
      if (!text) return;
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(String(text))
          .then(() => Alpine.store('app').toast(label, 'ok'))
          .catch(() => Alpine.store('app').toast(String(text), 'info', 6000));
      } else {
        Alpine.store('app').toast(String(text), 'info', 6000);
      }
      this.close();
    },
  });

  // Preview Player — one global audio surface so a preview keeps playing
  // when its recommendation row scrolls away or the user changes tabs.
  // Crossfade state that holds Web Audio objects and buffers. Kept outside
  // the store so Alpine doesn't wrap it in proxies (identity checks below).
  const isApplePhoneMedia = /iPhone|iPad|iPod/i.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const pmXf = { tail: null, buf: null, ctx: null, el: null, elGain: null, next: null, playbackBlob: null, start: null };
  Alpine.store('previewPlayer', {
    openKey: '',
    _phoneScrubKey: '',
    audioUrl: '',
    item: null,
    queue: [],
    loading: false,
    playing: false,
    time: 0,
    duration: 0,
    error: '',
    shuffle: false,
    repeat: false,
    expanded: false,
    lyricsOpen: false,
    // Autoplay ("song radio"): when the queue is about to run out, append
    // library songs like the one playing. On unless the user turns it off.
    autoplay: (() => { try { return localStorage.getItem('hl_music_autoplay') !== 'off'; } catch { return true; } })(),
    autoplayLoading: false,
    // Radio started from a song menu. mode "mix" mixes library songs with new
    // songs the listener does not own; "new" plays only songs they do not own.
    radio: null,
    radioMode: (() => { try { return localStorage.getItem('hl_music_radio_mode') === 'new' ? 'new' : 'mix'; } catch { return 'mix'; } })(),
    _radioStarting: false,
    _autoplayFor: '',
    _autoplayPromise: null,
    _audioEl: null,
    // Crossfade: the next song starts a few seconds early and fades in while
    // the current one fades out. Per device, set in Settings → Playback.
    crossfade: (() => { try { return localStorage.getItem('hl_music_crossfade') === 'on'; } catch { return false; } })(),
    crossfadeSeconds: (() => { try { const v = Number(localStorage.getItem('hl_music_crossfade_secs') || 6); return v >= 1 && v <= 12 ? Math.round(v) : 6; } catch { return 6; } })(),
    // How long the volume change takes inside the overlap (Settings → Fade).
    crossfadeFade: (() => { try { const v = Number(localStorage.getItem('hl_music_crossfade_fade') || 0); return v >= 1 && v <= 12 ? Math.round(v) : 0; } catch { return 0; } })(),
    // What happened at the last song change, shown under the settings.
    crossfadeStatus: '',
    // Whether this browser lets the page change audio.volume. iPhone and iPad
    // don't, so there only the old song can fade out (through Web Audio).
    crossfadeVolume: (() => {
      if (isApplePhoneMedia) return false;
      try { const t = document.createElement('audio'); t.volume = 0.5; return Math.abs(t.volume - 0.5) < 0.01; } catch { return false; }
    })(),
    crossfadeSupported: (() => {
      try {
        const t = document.createElement('audio'); t.volume = 0.5;
        return Math.abs(t.volume - 0.5) < 0.01 || !!(window.AudioContext || window.webkitAudioContext);
      } catch { return false; }
    })(),
    _xfSkipKey: '',
    _xfSeekEndKey: '',
    _xfAdvancing: false,
    _xfFadeIn: false,
    _xfSwitchedAt: 0,
    _xfTimer: null,
    _shouldAutoplay: false,
    _pausedForVideo: false,
    _ignoreErrorsUntil: 0,
    _warmPromises: {},
    _warmed: {},
    _nextPreloadKey: '',
    _prebufferedNext: null,
    _loadTimer: null,
    _fallbackTried: false,
    _scrubbing: false,
    _scrubPointerId: null,
    _scrubElement: null,
    _resumeTime: 0,
    _retriedKey: '',
    _retryCount: 0,
    _retryTimer: null,
    _lastResumeSavedAt: 0,
    // Audiobook-only listening tools. Music always plays at normal speed.
    rate: (() => { const v = Number(localStorage.getItem('hl_audiobook_rate') || 1); return v >= 0.5 && v <= 3 ? v : 1; })(),
    sleepMode: '',
    sleepAt: 0,
    panelTab: 'chapters',
    menu: '',
    progressTick: 0,
    // Real chapters per book id (from /api/v1/books/audiobook-chapters):
    // Audiobookshelf's list, the chapters inside an .m4b, or one per file.
    bookChapters: {},
    _chapterLoads: {},
    _lastChapterIndex: -1,
    _sleepChapterEnd: 0,
    _scrubScope: '',
    _scrubPending: null,

    get active() {
      return !!(this.openKey && this.item);
    },

    get display() {
      if (!this.active) return null;
      return {
        kind: 'preview',
        source: this.item.sourceLabel || (this.item.mediaKind === 'audiobook' ? 'Audiobook' : 'Preview'),
        title: this.item.title || 'Preview',
        sub: this.item.sub || this.item.uploader || '',
        progress: this.duration ? Math.min(100, Math.max(0, (this.time / this.duration) * 100)) : null,
        isAudio: true,
        state: this.loading ? 'loading' : (this.playing ? 'playing' : 'paused'),
      };
    },

    get hasNext() {
      if (this.item?.mediaKind === 'podcast') {
        const index = this.queue.findIndex(track => track.key === this.openKey);
        return index >= 0 && (index + 1 < this.queue.length ||
          (this.queue[index].podcastNextOffset != null && !podcastIsOffline()));
      }
      if (this.item?.mediaKind === 'audiobook') {
        const tracks = this.queue.filter(x => x?.mediaKind === 'audiobook');
        const idx = tracks.findIndex(x => x.key === this.openKey);
        return idx >= 0 && idx < tracks.length - 1;
      }
      return this.queue.length > 1 && this.queue.some(x => x && x.key !== this.openKey && (!x.autoplay || this.autoplay));
    },

    pending(item, queue = []) {
      const key = item?.key || item?.id || item?.url || `pending-${Date.now()}`;
      this.close(false);
      this.openKey = key;
      this.audioUrl = '';
      this.item = {
        key,
        id: item?.id || key,
        title: item?.title || 'Finding preview',
        sub: item?.sub || item?.artist || '',
        uploader: item?.uploader || '',
        url: item?.url || '',
        streamUrl: '',
        duration: Number(item?.duration || 0) || 0,
        artist: item?.artist || '',
        album: item?.album || '',
        artworkUrl: item?.artworkUrl || item?.artworkThumbUrl || '',
        coverUrl: item?.coverUrl || '',
        imageUrl: item?.imageUrl || item?.thumbnail || '',
        selectedSnapshot: item?.selectedSnapshot || null,
        sourceResult: item?.sourceResult || null,
      };
      this.queue = Array.isArray(queue) ? queue : [];
      this.loading = true;
      this.playing = false;
      this.time = 0;
      this.duration = this.item.duration;
      this.error = '';
      try { Alpine.store('nowPlaying').surface = 'preview'; } catch {}
    },

    play(item, queue = []) {
      if (item?.podcastEntry) return resolvePodcastTrack(this, item, queue);
      const key = item?.key || item?.id || item?.url || '';
      const url = item?.url || item?.webpage_url || item?.streamUrl || '';
      if (!key || !url) return;
      const crossfadeIn = !!this._xfAdvancing;
      if (!crossfadeIn) this._xfUnlock();
      if (this.openKey === key && this.active) {
        this.toggle();
        return;
      }
      // Playing from any other list ends a radio; moving through the radio's
      // own queue passes this.queue back in and keeps it.
      if (this.radio && !this._radioStarting && queue !== this.queue && item?.radioId !== this.radio.id) this.radio = null;
      const normalised = {
        ...item,
        key,
        id: item.id || key,
        title: item.title || 'Preview',
        sub: item.sub || item.artist || item.uploader || '',
        uploader: item.uploader || item.channel || '',
        url,
        streamUrl: item.streamUrl || '',
        fallbackStreamUrl: item.fallbackStreamUrl || '',
        provider: item.provider || 'youtube',
        webpage_url: item.webpage_url || item.url || '',
        recommendationId: item.recommendationId || '',
        duration: Number(item.duration || item.durationSeconds || item.previewDuration || 0) || 0,
      };
      const reusableAudio = this._audioEl;
      const prepared = pmXf.next?.trackKey === key && pmXf.next?.url === item.streamUrl ? pmXf.next.blob : null;
      this.close(false);
      this._audioEl = reusableAudio;
      this._xfAdvancing = false;
      this._xfSkipKey = '';
      // A crossfade starts the new song silent and fades it in (onTimeUpdate).
      // Any other change of song plays at full volume straight away.
      this._xfFadeIn = crossfadeIn && this.crossfadeVolume && normalised.mediaKind !== 'audiobook' && normalised.mediaKind !== 'video';
      if (reusableAudio) { try { reusableAudio.volume = this._xfFadeIn ? 0 : 1; } catch {} }
      if (this._xfFadeIn) this._xfTick();
      this.openKey = key;
      this.item = normalised;
      if (normalised.mediaKind === 'podcast') this.lyricsOpen = false;
      this.queue = (Array.isArray(queue) ? queue : [])
        .filter(x => x && (x.url || x.webpage_url || x.streamUrl))
        .map(x => ({
          ...x,
          key: x.key || x.id || x.url || x.webpage_url || '',
          url: x.url || x.webpage_url || x.streamUrl || '',
          streamUrl: x.streamUrl || '',
        }));
      if (!this.queue.some(x => x.key === key)) this.queue.unshift(normalised);
      window.prunePodcastCovers?.();
      this.duration = normalised.duration;
      this.time = 0;
      this._resumeTime = normalised.mediaKind === 'audiobook' ? this._loadAudiobookResume(key) : 0;
      if (normalised.mediaKind === 'audiobook' && this.isAudiobookFinished(normalised.bookItem)) this.setAudiobookFinished(normalised.bookItem, false);
      if (normalised.mediaKind === 'audiobook') this.loadChapters(normalised.bookItem);
      this._lastChapterIndex = -1;
      this._lastResumeSavedAt = 0;
      this.loading = true;
      this.playing = false;
      this.error = '';
      this._shouldAutoplay = true;
      this._fallbackTried = false;
      this._ignoreErrorsUntil = Date.now() + 900;
      this._retriedKey = '';
      try { API.refreshStreamCookies?.(); } catch {}
      // Keep audioUrl absolute. The <audio :src> binding compares it with the
      // element's src attribute, and the direct src set below writes the
      // absolute URL. A relative audioUrl made Alpine set src a second time,
      // which reloaded the song, cancelled the play() below and left the next
      // song paused at 0:00 (phones, lock screen, background tabs).
      const rawUrl = normalised.streamUrl || API.musicPreviewStreamUrl(url);
      try { this.audioUrl = new URL(rawUrl, location.href).href; } catch { this.audioUrl = rawUrl; }
      if (prepared) {
        const objectUrl = URL.createObjectURL(prepared);
        pmXf.playbackBlob = { url: objectUrl, stream: this.audioUrl };
        this.audioUrl = objectUrl;
      }
      this._armLoadTimeout();
      // Keep one media element alive across tracks. On iOS this preserves the
      // lock-screen playback session and lets an ended track advance without a
      // fresh user gesture.
      if (reusableAudio) this._startAudio(reusableAudio);
      try { Alpine.store('nowPlaying').surface = 'preview'; } catch {}
      this._maybeAutoplay();
    },

    startRadio(target, mode = this.radioMode) {
      if (!target || !(target.url || target.webpage_url || target.streamUrl)) return false;
      const id = 'radio-' + Date.now().toString(36);
      const nextMode = mode === 'new' ? 'new' : 'mix';
      this.radio = { id, mode: nextMode, title: API.musicSongTitle?.(target.title) || target.title || 'this song', artist: target.artist || '' };
      // A radio keeps going even when queue autoplay is switched off; this
      // does not change the saved autoplay setting.
      this.autoplay = true;
      const first = { ...target, radioId: id };
      const key = first.key || first.id || first.url || '';
      if (key && key === this.openKey && this.active) {
        if (this.item) this.item = { ...this.item, radioId: id };
        this.queue = (this.queue || []).filter(row => row?.key === this.openKey);
        this._autoplayFor = '';
        this._maybeAutoplay(true);
      } else {
        this._radioStarting = true;
        try { this.play(first, [first]); } finally { this._radioStarting = false; }
      }
      return true;
    },

    setRadioMode(mode) {
      const next = mode === 'new' ? 'new' : 'mix';
      this.radioMode = next;
      try { localStorage.setItem('hl_music_radio_mode', next); } catch {}
      if (!this.radio || this.radio.mode === next) return;
      this.radio = { ...this.radio, mode: next };
      this.queue = (this.queue || []).filter(row => !row?.autoplay || row.key === this.openKey);
      this._autoplayFor = '';
      this._maybeAutoplay(true);
    },

    radioLabel() {
      if (!this.radio) return '';
      return 'Radio · ' + this.radio.title;
    },

    toggleAutoplay() {
      if (this.autoplay && this.radio) this.radio = null;
      this.autoplay = !this.autoplay;
      try { localStorage.setItem('hl_music_autoplay', this.autoplay ? 'on' : 'off'); } catch {}
      if (this.autoplay) { this._autoplayFor = ''; this._maybeAutoplay(); }
      else this.queue = (this.queue || []).filter(row => !row?.autoplay || row.key === this.openKey);
    },

    // Songs the user queued themselves, then the autoplay picks. Up next
    // lists show the picks under their own "Recommended" heading.
    upcomingQueued() { return this.upcoming().filter(row => !row?.autoplay); },
    upcomingAutoplay() { return this.upcoming().filter(row => row?.autoplay); },

    // Which songs can seed the radio: Navidrome songs by id, and local files,
    // offline copies and "Made for you" previews by title and artist.
    _autoplaySeed(item = this.item) {
      if (!item || ['audiobook', 'video', 'podcast'].includes(item.mediaKind)) return null;
      // A "new songs only" radio must never top itself up from the library.
      if (item.radioNewOnly) return null;
      const provider = String(item.provider || '');
      const src = item.sourceResult || item.selectedSnapshot || {};
      const title = String(item.track || src.title || src.track || item.title || '').trim();
      const artist = String(item.artist || src.artist || src.artistName || '').trim();
      const album = String(item.album || src.album || '').trim();
      if (provider === 'navidrome') return { id: String(item.id || '').trim() || '_', title, artist, album };
      if (provider === 'offline' || provider === 'local' || item.recommendationId || item.autoplay || item.sourceLabel === 'Music') {
        if (!title && !artist) return null;
        return { id: provider === 'offline' && /^[A-Za-z0-9]{6,}$/.test(String(item.id || '')) ? String(item.id) : '_', title, artist, album };
      }
      return null;
    },

    _maybeAutoplay(force = false) {
      const seed = this._autoplaySeed();
      if (!this.autoplay || !seed || this.item?.offlineQueueLoading) return Promise.resolve(false);
      if (!force && this._autoplayFor === this.openKey) return this._autoplayPromise || Promise.resolve(false);
      const index = this.queue.findIndex(row => row?.key === this.openKey);
      // Only top up when fewer than three songs are left after this one, so a
      // playlist or album plays through before the radio takes over.
      if (!force && index >= 0 && this.queue.length - 1 - index >= 3) return Promise.resolve(false);
      const forKey = this.openKey;
      this._autoplayFor = forKey;
      const exclude = this.queue.filter(row => row?.provider === 'navidrome').map(row => String(row.id || '')).filter(Boolean);
      const radio = this.radio;
      if (radio) this.queue.forEach(row => { if (row?.recommendationId) exclude.push(String(row.recommendationId)); });
      this.autoplayLoading = true;
      const distinct = rows => {
        const identities = new Set(this.queue.map(row => this._musicIdentity(row)).filter(Boolean));
        const ids = new Set(this.queue.map(row => String(row?.id || '')).filter(Boolean));
        return (rows || []).filter(row => {
          const identity = this._musicIdentity(row);
          const id = String(row?.id || '');
          if (!id || ids.has(id) || (identity && identities.has(identity))) return false;
          ids.add(id);
          if (identity) identities.add(identity);
          return true;
        });
      };
      const offline = this.item?.provider === 'offline' || Alpine.store('app')?.offlineMode || navigator.onLine === false;
      const localPicks = async () => {
        const storage = window.PiMediaOffline;
        const rows = await storage?.listMusic() || [];
        const ranked = [...rows].sort((a, b) => Number(b.artist === seed.artist) - Number(a.artist === seed.artist));
        const picks = [];
        for (const song of distinct(ranked.map(row => ({ ...row, id: 'offline-music:' + row.id }))).slice(0, 4)) {
          try {
            const media = await storage.musicObjectUrl({ ...song, id: song.id.slice('offline-music:'.length) });
            picks.push({ ...song, key: song.id, url: media.url, streamUrl: media.url, artworkUrl: media.coverObjectUrl,
              provider: 'offline', autoplay: true, reason: 'Saved on this device' });
          } catch { /* an incomplete local save can be skipped */ }
        }
        return picks;
      };
      const radioRows = res => (res?.items || []).map(row => row?.kind === 'new' ? { ...row, id: row.recommendationId } : row);
      const request = (offline ? localPicks() : Promise.resolve().then(() => radio
        ? API.musicRadio?.(seed, radio.mode, exclude, 12).then(res => ({ items: radioRows(res) }))
        : API.naviSimilar?.(seed.id, 20, exclude, seed))
        .catch(() => null).then(async res => {
          if (this.openKey !== forKey || !this.autoplay) return [];
          const related = distinct(res?.items);
          if (related.length) return related;
          // A "new songs only" radio must never fall back to library songs.
          if (radio?.mode === 'new') return [];
          // The recommendation service may have no new picks, especially
          // with a small library. Continue with another local song.
          const library = await API.naviSongs?.(160);
          return distinct(library?.items).slice(0, 8);
        })).then(rows => {
        if (this.openKey !== forKey || !this.autoplay) {
          for (const row of rows) if (offline) [row.url, row.artworkUrl].filter(Boolean).forEach(url => URL.revokeObjectURL(url));
          return false;
        }
        const radioId = this.radio && this.radio.id === radio?.id ? radio.id : '';
        const picks = distinct(rows).map(s => {
          if (offline) return s;
          if (s.kind === 'new') {
            const preview = s.preview || {};
            const url = preview.url || '';
            return {
              key: 'radio-new:' + s.recommendationId, id: s.recommendationId, recommendationId: s.recommendationId,
              title: s.title || 'Song', sub: [s.artist, s.album].filter(Boolean).join(' · '), artist: s.artist || '', album: s.album || '',
              url, webpage_url: url, provider: preview.provider || 'youtube',
              artworkUrl: s.artworkUrl || preview.thumbnailUrl || '', imageUrl: preview.thumbnailUrl || '',
              duration: Number(s.duration || preview.duration || 0) || 0, autoplay: true, radioId, isNew: true,
              reason: s.reason || 'New for you', musicCinemaRequest: true,
              selectedSnapshot: { type: 'track', id: s.recommendationId, artist: { name: s.artist || '' }, track: { name: s.title || '' }, album: { name: s.album || '' }, artworkUrl: s.artworkUrl || '', preview },
              sourceResult: { ...preview, title: s.title || '', artist: s.artist || '' },
            };
          }
          const cover = s.coverArt ? API.naviCoverUrl(s.coverArt) : (s.coverUrl || '');
          const streamUrl = API.naviTrackStreamUrl(s.id);
          return {
            key: 'radio:' + s.id, id: s.id, title: s.title || 'Song', sub: [s.artist, s.album].filter(Boolean).join(' · '),
            artist: s.artist || '', album: s.album || '', url: streamUrl, streamUrl, provider: 'navidrome',
            artworkUrl: cover, coverUrl: cover, duration: s.duration || 0, autoplay: true, radioId, reason: s.reason || 'Recommended',
            sourceResult: { ...s },
          };
        });
        if (!picks.length) throw new Error('no picks');
        // The forward part of the queue runs from the current song to the end
        // of the array (earlier songs only come back by wrapping), so the
        // picks go at the end, after anything the user queued.
        this.queue = this.queue.concat(picks);
        this.prebufferNext();
        this._syncMediaSession();
        return true;
      }).catch(() => {
        // A slow server or an empty answer must not switch the radio off for
        // this song: forget the attempt so the next check (or the end of the
        // song) tries again.
        if (this._autoplayFor === forKey) this._autoplayFor = '';
        return false;
      }).finally(() => {
        if (this.openKey === forKey) this.autoplayLoading = false;
        if (this._autoplayPromise === request) this._autoplayPromise = null;
      });
      this._autoplayPromise = request;
      return request;
    },

    _musicIdentity(item) {
      const clean = value => String(value || '').trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const title = clean(item?.title);
      const artist = clean(item?.artist || item?.sourceResult?.artist);
      return title && artist ? `${artist}:${title}` : '';
    },

    _isDifferentSong(item) {
      if (!item || item.key === this.openKey) return false;
      if (item.provider === 'navidrome' && this.item?.provider === 'navidrome' &&
          item.id && item.id === this.item.id) return false;
      const identity = this._musicIdentity(item);
      return !identity || identity !== this._musicIdentity(this.item);
    },

    _radioAtEnd() {
      return !!(this.autoplay && !this.shuffle && this._atQueueEnd() && this._autoplaySeed());
    },

    // Wait for recommendations at the queue boundary. A failed lookup
    // should not send the listener back to the start of the same queue.
    _continueRadio() {
      const endedKey = this.openKey;
      if (this._radioContinueKey === endedKey) return;
      this._radioContinueKey = endedKey;
      const before = this.queue.length;
      (this._autoplayPromise || this._maybeAutoplay(true)).then(added => {
        if (this.openKey !== endedKey || this._radioContinueKey !== endedKey || this._pausedForVideo) return;
        const next = added && this.queue.slice(before).find(row => this._isDifferentSong(row));
        if (next) this.play(next, this.queue);
        else this.playing = false;
      }).finally(() => {
        if (this._radioContinueKey === endedKey) this._radioContinueKey = '';
      });
    },

    // True when the next song would only come back by wrapping round to the
    // start of the queue: that is the end of what the user asked to hear.
    _atQueueEnd() {
      const index = this.queue.findIndex(row => row?.key === this.openKey);
      return index < 0 || !this.queue.slice(index + 1).some(row => this._isDifferentSong(row) && (row.url || row.streamUrl));
    },

    warm(item) {
      const sourceUrl = item?.streamUrl || item?.url || item?.webpage_url || '';
      if (!sourceUrl) return Promise.resolve(true);
      const key = String(sourceUrl);
      if (this._warmed[key]) return Promise.resolve(true);
      if (this._warmPromises[key]) return this._warmPromises[key];
      const streamUrl = item?.streamUrl || API.musicPreviewStreamUrl(sourceUrl);
      const request = fetch(streamUrl, {
        method: 'GET',
        headers: {
          Range: 'bytes=0-16383',
          Authorization: `Bearer ${localStorage.getItem('hl_token') || ''}`,
        },
        cache: item?.streamUrl ? 'force-cache' : 'no-store',
        priority: item?.streamUrl ? 'high' : 'auto',
      }).then(async response => {
        if (!response.ok) return false;
        await response.arrayBuffer();
        this._warmed[key] = true;
        return true;
      }).catch(() => false).finally(() => {
        delete this._warmPromises[key];
      });
      this._warmPromises[key] = request;
      return request;
    },

    coverStyle(item = this.item) {
      const url = item?.artworkUrl || item?.coverUrl || '';
      return url ? `background-image:url("${String(url).replace(/"/g, '%22')}")` : this.artStyle(item);
    },

    // Sharp cover for the big player views: the server's large artwork first,
    // the normal (often small, embedded) cover underneath as the fallback.
    hiresArtStyle(item = this.item) {
      const base = this.artStyle(item);
      if (!item || ['audiobook', 'podcast'].includes(item.mediaKind) || item.provider === 'offline' || Alpine.store('app')?.offlineMode) return base;
      const src = item.sourceResult || {};
      const artist = item.artist || src.artist || src.artistName || '';
      const title = src.title || item.title || '';
      if (!artist || !title) return base;
      const url = API.naviHiresCoverUrl({ artist, title, album: item.album || src.album || '', coverArt: src.coverArt || item.coverArt || '' });
      const layer = `url("${url.replace(/"/g, '%22')}")`;
      return base.startsWith('background-image:')
        ? base.replace('background-image:', `background-image:${layer},`)
        : base.replace(/^background:/, `background-size:cover;background-position:center;background-image:${layer},`);
    },

    artStyle(item = this.item) {
      const url = item?.artworkUrl || item?.artworkThumbUrl || item?.coverUrl || item?.imageUrl || item?.thumbnail || item?.selectedSnapshot?.artworkUrl || item?.selectedSnapshot?.coverUrl || '';
      const seed = String(item?.title || item?.id || 'Atrium music');
      let hash = 0;
      for (let index = 0; index < seed.length; index += 1) hash = ((hash << 5) - hash + seed.charCodeAt(index)) | 0;
      const hue = Math.abs(hash) % 360;
      const fallback = `linear-gradient(145deg,hsl(${hue} 72% 48%),hsl(${(hue + 70) % 360} 68% 18%))`;
      return url
        ? `background-image:url("${String(url).replace(/"/g, '%22')}"),${fallback};background-size:cover;background-position:center`
        : `background:${fallback}`;
    },

    enqueue(item, position = 'end') {
      if (!item || !(item.streamUrl || item.url || item.webpage_url)) return false;
      const target = {
        ...item,
        key: item.key || item.id || item.streamUrl || item.url || item.webpage_url,
        url: item.url || item.webpage_url || item.streamUrl || '',
      };
      if (!target.key) return false;
      this.queue = (this.queue || []).filter(row => row?.key !== target.key);
      const currentIndex = Math.max(0, this.queue.findIndex(row => row?.key === this.openKey));
      if (position === 'next' && this.active) this.queue.splice(currentIndex + 1, 0, target);
      else {
        // "Add to queue" goes ahead of autoplay picks, like other players.
        const radioAt = this.active ? this.queue.findIndex((row, i) => i > currentIndex && row?.autoplay) : -1;
        if (radioAt >= 0) this.queue.splice(radioAt, 0, target);
        else this.queue.push(target);
      }
      if (!this.active) this.play(target, this.queue);
      this._prebufferedNext = null;
      this._nextPreloadKey = '';
      this.prebufferNext();
      return true;
    },

    removeQueued(key) {
      if (!key || key === this.openKey) return false;
      const before = this.queue.length;
      this.queue = this.queue.filter(row => row?.key !== key);
      return this.queue.length !== before;
    },

    clearUpcoming() {
      const current = this.item?.mediaKind === 'podcast'
        ? { ...(this.queue.find(row => row.key === this.openKey) || this.item), podcastNextOffset: null }
        : this.item;
      this.queue = current ? [current] : [];
      this._autoplayFor = this.openKey;
      this._prebufferedNext = null;
      this._nextPreloadKey = '';
    },

    upcoming() {
      if (!this.active || this.queue.length < 2) return [];
      const index = Math.max(0, this.queue.findIndex(row => row?.key === this.openKey));
      if (this.item?.mediaKind === 'podcast') return this.queue.slice(index + 1);
      return this.queue.slice(index + 1).concat(this.queue.slice(0, index)).filter(row => row?.key !== this.openKey && (!row?.autoplay || this.autoplay));
    },

    next() {
      if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.session) { Alpine.store('jam').next(); return; }
      if (this.item?.mediaKind === 'podcast') {
        const next = this.nextCandidate();
        if (next) return this.play(next, this.queue);
        if (this.hasNext) return advancePodcastPage(this);
        return;
      }
      if (this.item?.mediaKind === 'audiobook' && this.chapterInfo()) { this.nextChapter(); return; }
      // At the end of the queue, Next (also from the lock screen) moves on to
      // the radio picks, the same way the end of a song does.
      if (this._radioAtEnd()) { this._continueRadio(); return; }
      if (!this.hasNext) return;
      const prebuffered = this._prebufferedNext;
      if (this._isDifferentSong(prebuffered) && this.queue.some(row => row.key === prebuffered.key)) {
        this.play(prebuffered, this.queue);
        return;
      }
      const next = this.nextCandidate();
      if (next) this.play(next, this.queue);
    },

    nextCandidate() {
      if (!this.hasNext) return null;
      const idx = Math.max(0, this.queue.findIndex(x => x.key === this.openKey));
      // An audiobook plays its files in order, never shuffled or wrapped.
      if (this.item?.mediaKind === 'podcast') return this.queue[idx + 1] || null;
      if (this.item?.mediaKind === 'audiobook') return this.queue.slice(idx + 1).find(x => x?.mediaKind === 'audiobook') || null;
      const ordered = this.shuffle
        ? this.queue.filter(x => x?.key !== this.openKey).sort(() => Math.random() - 0.5)
        : this.queue.slice(idx + 1).concat(this.queue.slice(0, idx));
      return ordered.find(x => (!x.autoplay || this.autoplay) && this._isDifferentSong(x) && (x.url || x.streamUrl)) || null;
    },

    prebufferNext() {
      if (this.item?.mediaKind === 'podcast' || !this.hasNext || this._radioAtEnd() || localStorage.getItem('hl_preview_prefetch') === 'off') return;
      const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      if (!Alpine.store('app')?.offlineMode && (connection?.saveData || /(^|-)2g$/.test(String(connection?.effectiveType || '')))) return;
      const next = this.shuffle && this._prebufferedNext && this.queue.some(row => row.key === this._prebufferedNext.key)
        ? this._prebufferedNext : this.nextCandidate();
      if (!next) return;
      const streamUrl = next.streamUrl || API.musicPreviewStreamUrl(next.url || next.webpage_url || '');
      const key = `${next.key || next.id}:${streamUrl}`;
      if (!streamUrl || this._nextPreloadKey === key) return;
      this._nextPreloadKey = key;
      this._prebufferedNext = next;
      this._dropNextMedia();

      if (next.provider === 'offline' && streamUrl.startsWith('blob:')) return;

      const onPhone = isApplePhoneMedia || !this.crossfadeVolume;
      const prepare = onPhone && next.provider === 'navidrome' && next.streamUrl && this.item?.mediaKind !== 'audiobook';
      const limit = prepare ? 24 * 1024 * 1024 : onPhone ? 65536 : 1048576;
      const controller = new AbortController();
      const request = { trackKey: next.key, url: streamUrl, controller, blob: null };
      pmXf.next = request;
      const timeout = setTimeout(() => controller.abort(), prepare ? 60000 : 20000);
      // Safari's media loader does not reuse fetch's range cache. Retain a
      // complete, bounded response as a playable Blob for the same element.
      fetch(streamUrl, {
        headers: {
          Range: `bytes=0-${limit - 1}`,
          Authorization: `Bearer ${localStorage.getItem('hl_token') || ''}`,
        },
        signal: controller.signal,
        cache: next.streamUrl ? 'force-cache' : 'no-store',
        priority: 'low',
      }).then(async response => {
        if (!response.ok || pmXf.next !== request) { controller.abort(); return; }
        const length = Number(response.headers.get('content-length'));
        const range = response.headers.get('content-range')?.match(/^bytes 0-(\d+)\/(\d+)$/);
        const complete = response.status === 200 || (range && Number(range[1]) + 1 === Number(range[2]));
        if (!length || length > limit || (prepare && (!complete || (range && Number(range[2]) !== length)))) {
          controller.abort();
          return;
        }
        const blob = await response.blob();
        if (prepare && pmXf.next === request && blob.size === length && blob.type.startsWith('audio/')) request.blob = blob;
      }).catch(() => {}).finally(() => clearTimeout(timeout));
    },

    _dropNextMedia() {
      const request = pmXf.next;
      pmXf.next = null;
      request?.controller.abort();
    },

    _releasePlaybackBlob() {
      const blob = pmXf.playbackBlob;
      pmXf.playbackBlob = null;
      if (blob) URL.revokeObjectURL(blob.url);
    },

    previous() {
      if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.session) {
        const jam = Alpine.store('jam'), rows = jam.ready, index = rows.findIndex(row => 'jam:' + row.id === this.openKey);
        if (jam.canControl && index > 0) jam.control(rows[index - 1].id, true);
        else if (jam.canControl) this.seek(0);
        return;
      }
      if (this.item?.mediaKind === 'podcast') {
        const index = this.queue.findIndex(track => track.key === this.openKey);
        if (this.time > 4 || index <= 0) this.seek(0);
        else this.play(this.queue[index - 1], this.queue);
        return;
      }
      if (this.item?.mediaKind === 'audiobook') {
        if (this.chapterInfo()) { this.previousChapter(); return; }
        const tracks = this.queue.filter(x => x?.mediaKind === 'audiobook');
        const idx = tracks.findIndex(x => x.key === this.openKey);
        if (this.time > 4 || idx <= 0) this.seek(0);
        else this.play(tracks[idx - 1], this.queue);
        return;
      }
      if (this.time > 4 || this.queue.length < 2) {
        this.seek(0);
        return;
      }
      const idx = Math.max(0, this.queue.findIndex(x => x.key === this.openKey));
      const previous = this.queue[(idx - 1 + this.queue.length) % this.queue.length];
      if (previous && previous.key !== this.openKey) this.play(previous, this.queue);
    },

    toggleShuffle() {
      this.shuffle = !this.shuffle;
    },

    toggleRepeat() {
      this.repeat = !this.repeat;
    },

    onEnded(event) {
      if (this._pausedForVideo) return;
      const audio = event?.target;
      if (audio && (!this._isCurrentAudio(audio) || !audio.ended)) return;
      if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.session) {
        const jam = Alpine.store('jam');
        jam.advanceFinished(this.openKey.slice(4));
        return;
      }
      if (this.item?.mediaKind === 'audiobook') {
        this._saveAudiobookResume(true);
        const index = Number(this.item.trackIndex || 0);
        const count = this.queue.filter(x => x?.mediaKind === 'audiobook').length || 1;
        if (index >= count - 1) this.setAudiobookFinished(this.item.bookItem, true);
        if (this.sleepMode === 'chapter') {
          this.sleepMode = '';
          this.sleepAt = 0;
          this.playing = false;
          try { Alpine.store('app').toast('Sleep timer ended at the end of the chapter', 'info', { hud: true }); } catch {}
          return;
        }
        if (this.hasNext) this._nextFile();
        else this.playing = false;
        return;
      }
      if (this.item?.mediaKind === 'podcast') {
        this.playing = false;
        if (this.hasNext) this.next();
        return;
      }
      if (this.repeat) {
        this.seek(0);
        this._audioEl?.play?.().catch(() => {});
        return;
      }
      // Autoplay: at the end of the queue keep the music going with similar
      // songs instead of stopping (or looping back to the first song).
      if (this._radioAtEnd()) { this._continueRadio(); return; }
      if (this.hasNext) this.next();
      else this.playing = false;
    },

    close(resetSurface = true) {
      if (this.item?.offlinePodcast) {
        for (const url of [this.item.streamUrl, this.item.artworkUrl]) {
          if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
        }
      }
      if (this.item?.mediaKind === 'audiobook') this._saveAudiobookResume();
      const a = this._audioEl;
      if (a) { try { a.pause(); } catch {} }
      pmXf.start = null;
      this._dropNextMedia();
      this._releasePlaybackBlob();
      // During a crossfade the old song keeps fading out on its own element.
      if (!this._xfAdvancing) {
        this._xfStop();
        if (a) { try { a.volume = 1; } catch {} }
      }
      this._audioEl = null;
      this._phoneScrubKey = '';
      this._xfSeekEndKey = '';
      this._nextPreloadKey = '';
      this._prebufferedNext = null;
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
      this._ignoreErrorsUntil = Date.now() + 900;
      this.openKey = '';
      this.audioUrl = '';
      this.item = null;
      this.loading = false;
      this.playing = false;
      this.time = 0;
      this.duration = 0;
      this.error = '';
      this._shouldAutoplay = false;
      this._pausedForVideo = false;
      this._fallbackTried = false;
      this._resumeTime = 0;
      if (resetSurface) this.expanded = false;
      if (resetSurface) {
        if (this.queue.some(track => track?.mediaKind === 'podcast')) {
          this.queue = [];
          window.prunePodcastCovers?.();
        }
        try { Alpine.store('nowPlaying').surface = 'auto'; } catch {}
      }
    },

    pauseForVideo() {
      if (!this._isMusic() || this._pausedForVideo) return;
      this._pausedForVideo = true;
      this._radioContinueKey = '';
      this._shouldAutoplay = false;
      pmXf.start = null;
      clearTimeout(this._loadTimer);
      clearTimeout(this._retryTimer);
      this._loadTimer = this._retryTimer = null;
      this._xfStop(true);
      try { this._audioEl?.pause(); } catch {}
      this.playing = false;
      this.loading = false;
    },

    toggle() {
      if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.session && Alpine.store('jam').canControl) {
        Alpine.store('jam').toggleFromPlayer();
        return;
      }
      const a = this._audioEl;
      if (!a) return;
      this._xfUnlock();
      if (a.paused) {
        this._pausedForVideo = false;
        a.play().catch(() => {});
      }
      else a.pause();
    },

    openExpanded() {
      if (!this.active || this.item?.mediaKind !== 'audiobook') return false;
      this.expanded = true;
      return true;
    },

    closeExpanded() {
      this.expanded = false;
      this.menu = '';
      this._expandedSwipe = null;
    },

    startExpandedSwipe(event) {
      if (this._expandedSwipeSettling) return;
      this._expandedSwipe = null;
      const surface = event.currentTarget;
      if (!this.expanded || event.touches?.length !== 1 || surface.scrollTop > 0 ||
          event.target.closest('button, input, select, a, .pmAbScrub, .pmAbBookBar, .pmAbChapters, .pmAbMenuWrap')) return;
      const touch = event.touches[0];
      this._expandedSwipe = { x: touch.clientX, y: touch.clientY, id: touch.identifier, at: Date.now(), surface, distance: 0, frame: 0 };
    },

    moveExpandedSwipe(event) {
      const start = this._expandedSwipe;
      if (!start) return;
      if (event.touches?.length !== 1) { this.settleExpandedSwipe(start, false); return; }
      const touch = event.touches[0];
      const dx = Math.abs(touch.clientX - start.x), dy = touch.clientY - start.y;
      if (!start.distance && (dy < -12 || dx > 60)) { this._expandedSwipe = null; return; }
      // Keep a downward dismissal from becoming iOS rubber-band scrolling.
      if (start.distance || (dy > 12 && dy > dx)) {
        if (event.cancelable) event.preventDefault();
        start.distance = Math.max(0, dy - 12);
        if (matchMedia('(prefers-reduced-motion: reduce)').matches || start.frame) return;
        start.frame = requestAnimationFrame(() => {
          start.frame = 0;
          start.surface.style.translate = `0 ${start.distance}px`;
        });
      }
    },

    endExpandedSwipe(event) {
      const start = this._expandedSwipe;
      if (!start) return;
      const touch = Array.from(event.changedTouches || []).find(t => t.identifier === start.id);
      const dx = touch ? Math.abs(touch.clientX - start.x) : Infinity;
      const dy = touch ? touch.clientY - start.y : 0;
      this.settleExpandedSwipe(start, event.type !== 'touchcancel' && dy > 90 && dy > dx * 1.5 && (start.distance > 0 || Date.now() - start.at < 1000));
    },

    settleExpandedSwipe(start, close) {
      this._expandedSwipe = null;
      if (start.frame) cancelAnimationFrame(start.frame);
      const surface = start.surface;
      if (!start.distance || !surface.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        if (surface.style) surface.style.translate = '';
        if (close) this.closeExpanded();
        return;
      }
      this._expandedSwipeSettling = true;
      const animation = surface.animate([{ translate: `0 ${start.distance}px` }, { translate: close ? '0 100%' : '0 0' }],
        { duration: close ? 260 : 220, easing: 'cubic-bezier(.22,.75,.22,1)', fill: 'forwards' });
      animation.finished.catch(() => {}).then(() => {
        surface.style.translate = close ? '0 100%' : '';
        animation.cancel();
        this._expandedSwipeSettling = false;
        if (close) this.closeExpanded();
      });
    },

    formatTime(value) {
      const seconds = Math.max(0, Math.floor(Number(value || 0)));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const tail = String(seconds % 60).padStart(2, '0');
      return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${tail}` : `${minutes}:${tail}`;
    },

    _isMusic() {
      return this.item && !['audiobook', 'video', 'podcast'].includes(this.item.mediaKind);
    },

    _isCurrentAudio(audio) {
      return !!audio && audio === this._audioEl
        && (!audio.currentSrc || !this.audioUrl || audio.currentSrc === this.audioUrl);
    },

    seekDuration() {
      if (!this._isMusic()) return this.duration || 0;
      const audio = this._audioEl;
      return this._isCurrentAudio(audio) && Number.isFinite(audio.duration) && audio.duration > 0
        ? this._musicMediaDuration(audio.duration) : 0;
    },

    _musicMediaDuration(reported) {
      const known = Number(this.item?.duration) || 0;
      const source = this.item?.provider;
      // Keep the scanned duration when a library stream reports almost twice
      // its indexed length. A normal metadata rounding difference still uses
      // the media element's timeline.
      if (known >= 30 && ['navidrome', 'offline'].includes(source)) {
        const ratio = reported / known;
        if (ratio >= 1.95 && ratio <= 2.05) return known;
      }
      return reported;
    },

    _stopSeekOverlap() {
      if (this._isMusic() && (pmXf.tail || this._xfFadeIn)) this._xfStop(true);
    },

    seek(frac) {
      const audio = this._audioEl;
      const duration = this.seekDuration();
      if (!audio || !duration) return;
      const target = Math.max(0, Math.min(1, Number(frac) || 0)) * duration;
      if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.canControl) {
        const jam = Alpine.store('jam');
        jam.control(this.openKey.slice(4), jam.session.playing, target);
      }
      if (this._isMusic()) {
        this._stopSeekOverlap();
        // A deliberate jump into the final seconds should reach the media's
        // end before advancing, rather than starting another overlap.
        this._xfSeekEndKey = duration - target <= this.crossfadeSeconds ? this.openKey : '';
      }
      try {
        // Leave a final frame for playing media. Some players don't dispatch
        // ended when a seek lands directly on EOF.
        audio.currentTime = this._isMusic() && target === duration && !audio.paused
          ? Math.max(0, duration - 0.05) : target;
        if (!this._isMusic() || !audio.seeking) this._syncAudioTime(audio);
      } catch {}
    },

    seekBy(seconds) {
      if (this._isMusic()) {
        const duration = this.seekDuration();
        if (duration) this.seek((this.time + Number(seconds || 0)) / duration);
        return;
      }
      const next = Math.max(0, Math.min(Number(this.duration || 0), Number(this.time || 0) + Number(seconds || 0)));
      this.time = next;
      if (this._audioEl) {
        try { this._audioEl.currentTime = next; } catch {}
      }
      if (this.item?.mediaKind === 'audiobook') this._saveAudiobookResume();
    },

    _syncAudioTime(audio) {
      this.time = audio.currentTime || 0;
      this._syncMediaPosition();
    },

    onSeeked(event) {
      if (this._isCurrentAudio(event.target)) this._syncAudioTime(event.target);
    },

    onDurationChange(event) {
      const audio = event?.target;
      if (!this._isCurrentAudio(audio) || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      if (this.item?.mediaKind === 'audiobook' && (this.duration || audio.duration <= 8)) return;
      this.duration = this._isMusic() ? this._musicMediaDuration(audio.duration) : audio.duration;
      this._syncMediaPosition();
    },

    seekFromPointer(e) {
      const rect = e?.currentTarget?.getBoundingClientRect?.();
      if (!rect || !rect.width) return;
      this.seek((e.clientX - rect.left) / rect.width);
    },

    _seekFromClientX(clientX, element = this._scrubElement, final = false) {
      const rect = element?.getBoundingClientRect?.();
      if (!rect?.width || !Number.isFinite(clientX)) return;
      const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const scope = this._scrubScope;
      const data = scope ? this.chapterData() : null;
      if (data && (scope === 'chapter' || scope === 'book')) {
        const info = this.chapterInfo();
        const target = scope === 'chapter' && info
          ? info.start + frac * Math.max(0, info.length - 0.5)
          : frac * Math.max(0, data.duration - 1);
        this.seekBook(target, !final);
        return;
      }
      this.seek(frac);
    },

    beginScrub(e, scope = '') {
      if (!this.active || !this.duration || Alpine.store('nowPlaying')?.display?.kind !== 'preview') return;
      this._scrubScope = this.item?.mediaKind === 'audiobook' ? String(scope || '') : '';
      this._scrubPending = null;
      this._scrubbing = true;
      this._scrubPointerId = e.pointerId;
      this._scrubElement = e.currentTarget;
      try { e.currentTarget?.setPointerCapture?.(e.pointerId); } catch {}
      this._seekFromClientX(e.clientX, e.currentTarget);
    },

    moveScrub(e) {
      if (!this._scrubbing || (this._scrubPointerId !== null && e.pointerId !== this._scrubPointerId)) return;
      this._seekFromClientX(e.clientX);
    },

    endScrub(e) {
      if (!this._scrubbing || (this._scrubPointerId !== null && e.pointerId !== this._scrubPointerId)) return;
      this._seekFromClientX(e.clientX, this._scrubElement, true);
      try { this._scrubElement?.releasePointerCapture?.(e.pointerId); } catch {}
      this._scrubbing = false;
      this._scrubScope = '';
      this._scrubPending = null;
      this._scrubPointerId = null;
      this._scrubElement = null;
    },

    _syncMediaSession() {
      if (!('mediaSession' in navigator) || !this.item) return;
      const ms = navigator.mediaSession;
      const it = this.item;
      const book = it.mediaKind === 'audiobook';
      const art = it.artworkUrl || it.coverUrl || it.artworkThumbUrl || it.imageUrl || it.thumbnail || it.selectedSnapshot?.artworkUrl || it.selectedSnapshot?.coverUrl || '';
      const chapter = book ? this.chapterInfo() : null;
      const meta = {
        title: (chapter && chapter.count > 1 ? chapter.title : '') || it.title || 'Preview',
        artist: it.artist || it.sub || it.uploader || '',
        album: book ? (it.bookTitle || it.album || 'Audiobook') : (it.album || ''),
        artwork: window.pmMediaArtwork([art || '/icons/pwa-512.png']),
      };
      // Only replace metadata when it changes, so the lock screen art
      // doesn't flicker on every play/pause.
      const sig = JSON.stringify([meta.title, meta.artist, meta.album, art]);
      try {
        if (this._mediaSig !== sig || !ms.metadata) {
          ms.metadata = new MediaMetadata(meta);
          this._mediaSig = sig;
        }
      } catch {}
      const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };
      const audio = () => this._audioEl;
      const jamControl = playing => {
        const jam = Alpine.store('jam');
        if (!this.openKey?.startsWith('jam:') || !jam?.session) return false;
        if (!jam.playingHere || this.openKey !== 'jam:' + jam.session.currentId ||
            Date.now() < (jam._handoffUntil || 0)) return true;
        if (jam.canControl) jam.control(this.openKey.slice(4), playing, Number(audio()?.currentTime || 0),
          { expectedRevision: jam.session.revision });
        return true;
      };
      set('play', () => {
        this._pausedForVideo = false;
        if (!jamControl(true)) audio()?.play?.().catch(() => {});
      });
      set('pause', () => { if (!jamControl(false)) audio()?.pause?.(); });
      set('stop', () => {
        if (this.openKey?.startsWith('jam:') && Alpine.store('jam')?.session) { audio()?.pause?.(); return; }
        audio()?.pause?.();
      });
      set('seekto', detail => {
        const a = audio();
        if (!a || !Number.isFinite(detail?.seekTime)) return;
        if (!book && this._isMusic()) {
          const duration = this.seekDuration();
          if (duration) this.seek(detail.seekTime / duration);
          return;
        }
        if (detail.fastSeek && typeof a.fastSeek === 'function') a.fastSeek(detail.seekTime);
        else a.currentTime = detail.seekTime;
        this.time = detail.seekTime;
        this._syncMediaPosition();
      });
      // iOS shows skip-interval buttons instead of previous/next whenever
      // seek handlers exist. Songs get previous/next like a music app;
      // audiobooks get 15s back / 30s forward like a podcast app.
      const skip = (delta) => {
        const a = audio();
        if (!a) return;
        a.currentTime = Math.max(0, Math.min(this.duration || Infinity, a.currentTime + delta));
        this._syncMediaPosition();
      };
      set('seekbackward', book ? (d => skip(-(d?.seekOffset || 15))) : null);
      set('seekforward', book ? (d => skip(d?.seekOffset || 30)) : null);
      set('previoustrack', () => this.previous());
      // Songs always get Next: with one song queued it starts the radio.
      // A missing handler greys the button out on the iOS lock screen, and it
      // was only set when the song started, before the radio picks arrived.
      const canNext = book ? this.canNextChapter() : (this.hasNext || (this.autoplay && !!this._autoplaySeed()));
      set('nexttrack', canNext ? () => this.next() : null);
    },

    _syncMediaPosition() {
      if (!navigator.mediaSession?.setPositionState || !this.duration) return;
      try {
        navigator.mediaSession.setPositionState({
          duration: Math.max(0.1, this.duration),
          playbackRate: this._audioEl?.playbackRate || 1,
          position: Math.max(0, Math.min(this.time, this.duration)),
        });
      } catch {}
    },

    addCurrentToLibrary() {
      if (!this.item) return;
      if (this.item.mediaKind === 'audiobook') {
        this.openInApp();
        return;
      }
      window.dispatchEvent(new CustomEvent('music-preview-add-current', {
        detail: {
          recommendationId: this.item.recommendationId || '',
          item: this.item,
        },
      }));
    },

    openInApp() {
      if (this.item?.mediaKind === 'audiobook') {
        try { Alpine.store('app').showTab('books'); } catch {}
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:books-audiobook-open', {
          detail: { item: this.item.bookItem || this.item },
        })), 30);
        return;
      }
      if (!this.item) {
        try { Alpine.store('app').showTab('music_cinema'); } catch {}
        return;
      }
      try { Alpine.store('app').showTab('music_cinema'); } catch {}
      window.dispatchEvent(new CustomEvent('music-preview-open-current', {
        detail: {
          recommendationId: this.item.recommendationId || '',
          item: this.item,
        },
      }));
    },

    _startAudio(audio = this._audioEl) {
      if (!audio || !this.audioUrl || !this._shouldAutoplay) return;
      const url = new URL(this.audioUrl, location.href).href;
      const key = this.openKey;
      if (pmXf.start?.audio === audio && pmXf.start.key === key && pmXf.start.url === url) return;
      const attempt = { audio, key, url };
      pmXf.start = attempt;
      const failed = error => {
        if (pmXf.start !== attempt) return;
        pmXf.start = null;
        if (this.openKey !== key || this.audioUrl !== url || !this._shouldAutoplay || error?.name === 'AbortError') return;
        if (this._tryFallback()) return;
        if (error?.name === 'NotAllowedError') {
          const jam = Alpine.store('jam');
          if (this.openKey?.startsWith('jam:') && jam?.session) { jam.needsTap = true; jam._notice(); }
          this._shouldAutoplay = false;
          this.loading = false;
          this.playing = false;
          clearTimeout(this._loadTimer);
          if (!jam?.session) { try { Alpine.store('app').toast('Tap Play to continue listening', 'info', { hud: true }); } catch {} }
          return;
        }
        if (this._retryCurrent()) return;
        // Keep the normal startup deadline active so a rejected play attempt
        // can't leave a track stuck silently in the ready state.
        this._armLoadTimeout();
      };
      try {
        if (audio.src !== url) {
          audio.src = url;
          audio.load();
        }
        Promise.resolve(audio.play()).then(() => {
          if (pmXf.start === attempt) pmXf.start = null;
        }, failed);
      } catch (error) { failed(error); }
    },

    onMetadata(e) {
      this._audioEl = e?.target || this._audioEl;
      this._applyRate();
      this.onDurationChange(e);
      if (this._resumeTime > 0 && e?.target) {
        const safeTime = Math.min(this._resumeTime, Math.max(0, (this.duration || 0) - 10));
        if (safeTime > 0) {
          try { e.target.currentTime = safeTime; } catch {}
          this.time = safeTime;
        }
        this._resumeTime = 0;
      }
      this._syncMediaSession();
      this._syncMediaPosition();
      if (this._shouldAutoplay && e?.target?.paused) {
        this._startAudio(e.target);
      }
    },

    onReady(e) {
      // canplay means media is buffered. Only playing confirms it started.
      if (!this._shouldAutoplay) {
        clearTimeout(this._loadTimer);
        this._loadTimer = null;
        this.loading = false;
      }
      this.onMetadata(e);
    },

    onPlaying(e) {
      if (this._pausedForVideo) {
        try { (e?.target || this._audioEl)?.pause(); } catch {}
        return;
      }
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
      this._retryCount = 0;
      this.loading = false;
      this.playing = true;
      this._shouldAutoplay = false;
      this._audioEl = e?.target || this._audioEl;
      if (this.openKey?.startsWith('jam:')) {
        const jam = Alpine.store('jam');
        if (jam?.playingHere) { jam._audioPrimed = true; jam.needsTap = false; jam._reportPlayback?.(); jam._notice(); }
      }
      this._applyRate();
      try { navigator.mediaSession.playbackState = 'playing'; } catch {}
      this._syncMediaSession();
      this._recordListeningSignal();
    },

    _recordListeningSignal() {
      if (!this.item || ['video', 'podcast'].includes(this.item.mediaKind)) return;
      const item = this.item;
      if (item.mediaKind === 'audiobook') {
        const key = API.cacheIdentity?.() + ':' + (item.bookId || item.bookItem?.id || item.bookTitle);
        if (this._lastAudiobookSignal !== key && item.bookTitle) {
          this._lastAudiobookSignal = key;
          API.bookRecommendationSignal?.({ kind: 'audiobooks', action: 'listen', title: item.bookTitle,
            author: item.author || item.bookItem?.author || '' })?.catch(() => {});
        }
        return;
      }
      API.musicRecommendationListening?.({ title: item.title, artist: item.artist || item.sub || '' })?.catch(() => {});
      try {
        const username = Alpine.store('app')?.user?.username || 'local';
        const storageKey = `hl_music_listening_v2:${username}`;
        const rows = JSON.parse(localStorage.getItem(storageKey) || '[]');
        const identity = String(this.item.id || this.item.key || this.item.title || '').toLowerCase();
        const previous = rows.find(row => row.identity === identity) || {};
        const next = [{
          identity,
          title: this.item.title || '',
          artist: this.item.artist || this.item.sub || '',
          album: this.item.album || '',
          count: Number(previous.count || 0) + 1,
          playedAt: Date.now(),
        }, ...rows.filter(row => row.identity !== identity)].slice(0, 250);
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch { /* personalisation cannot interrupt playback */ }
    },

    onPause() {
      // Pausing during a crossfade also stops the song that was fading out.
      // The pause that close() sends while switching songs does not count.
      // (By the time that event arrives the element is already playing the
      // next song, so paused is false.)
      if (pmXf.tail && (this._xfAdvancing || this._shouldAutoplay || !this._audioEl?.paused)) return;
      if (pmXf.tail && this._audioEl?.paused) this._xfStopTail();
      else if (pmXf.buf?.el && this._audioEl?.paused) { this._xfDropBuf(); this._xfStopElement(); }
      this.playing = false;
      try { navigator.mediaSession.playbackState = 'paused'; } catch {}
    },

    onTimeUpdate(e) {
      const a = e?.target;
      if (!this._isCurrentAudio(a) || (this._isMusic() && a.seeking)) return;
      this._syncAudioTime(a);
      // A browser that reports a doubled duration may also delay its ended
      // event until the silent part of that timeline. Use the same verified
      // library boundary for completion that the scrubber uses.
      const musicEnd = this._isMusic() ? this._musicMediaDuration(a.duration) : a.duration;
      if (musicEnd < a.duration) this.time = Math.min(this.time, musicEnd);
      if (!a.paused && !a.ended && !this._pausedForVideo && !this._scrubbing && !this._phoneScrubKey &&
          musicEnd < a.duration && this.time >= musicEnd) {
        this.duration = musicEnd;
        a.pause();
        this.onEnded();
        return;
      }
      if (this.item?.mediaKind === 'audiobook' && Date.now() - this._lastResumeSavedAt > 5000) {
        this._saveAudiobookResume();
      }
      if (this.item?.mediaKind === 'audiobook') {
        const info = this.chapterInfo();
        if (info && info.index !== this._lastChapterIndex) {
          this._lastChapterIndex = info.index;
          this._syncMediaSession();
        }
        if (info && this.sleepMode === 'chapter' && this._sleepChapterEnd && this.bookPosition() >= this._sleepChapterEnd - 0.3) {
          this._sleepChapterEnd = 0;
          this.sleepMode = '';
          try { a?.pause(); } catch {}
          try { Alpine.store('app').toast('Sleep timer ended at the end of the chapter', 'info', { hud: true }); } catch {}
        }
      }
      if (this.sleepAt && Date.now() >= this.sleepAt) {
        this.sleepAt = 0;
        this.sleepMode = '';
        try { a?.pause(); } catch {}
        try { Alpine.store('app').toast('Sleep timer ended, playback paused', 'info', { hud: true }); } catch {}
      }
      const remaining = Math.max(0, this.duration - this.time);
      const music = this.item?.mediaKind !== 'audiobook' && this.item?.mediaKind !== 'video';
      const earlyPhonePreload = isApplePhoneMedia && music && this.playing && this.time >= 12;
      if (earlyPhonePreload || (this.duration && (remaining <= 45 || this.time / this.duration >= 0.75))) {
        this.prebufferNext();
        if (this._radioAtEnd() && !this.autoplayLoading && this._autoplayFor !== this.openKey &&
            Date.now() - (this._lastRadioRetry || 0) > 15000) {
          this._lastRadioRetry = Date.now();
          this._maybeAutoplay();
        }
      }
      if (this._xfFadeIn) this._xfApply();
      else if (!this._scrubbing && !this._phoneScrubKey && !a?.seeking) this._maybeCrossfade(a);
    },

    _audiobookStorageKey(key) {
      const owner = typeof API !== 'undefined' ? API.cacheIdentity?.() : '';
      return owner ? key + ':' + owner : key;
    },

    _loadAudiobookResume(key) {
      try {
        const rows = JSON.parse(localStorage.getItem(this._audiobookStorageKey('hl_audiobook_progress_v1')) || '{}');
        return Math.max(0, Number(rows?.[key]?.time || 0));
      } catch {
        return 0;
      }
    },

    _saveAudiobookResume(completed = false) {
      const key = this.openKey;
      if (!key || this.item?.mediaKind !== 'audiobook') return;
      try {
        const rows = JSON.parse(localStorage.getItem(this._audiobookStorageKey('hl_audiobook_progress_v1')) || '{}');
        if (completed || (this.duration > 0 && this.time >= this.duration - 10)) delete rows[key];
        else rows[key] = {
          time: Math.max(0, Number(this.time || 0)),
          duration: Math.max(0, Number(this.duration || 0)),
          title: this.item?.title || '',
          bookTitle: this.item?.bookTitle || this.item?.album || '',
          bookId: this.audiobookId(this.item?.bookItem),
          trackIndex: Number(this.item?.trackIndex || 0),
          updatedAt: Date.now(),
        };
        const trimmed = Object.fromEntries(Object.entries(rows)
          .sort((a, b) => Number(b[1]?.updatedAt || 0) - Number(a[1]?.updatedAt || 0))
          .slice(0, 500));
        localStorage.setItem(this._audiobookStorageKey('hl_audiobook_progress_v1'), JSON.stringify(trimmed));
        this._lastResumeSavedAt = Date.now();
        this.progressTick += 1;
      } catch { /* playback must not depend on resume storage */ }
    },

    _applyRate() {
      const a = this._audioEl;
      if (!a) return;
      const wanted = this.item?.mediaKind === 'audiobook' ? this.rate : 1;
      try {
        if (a.playbackRate !== wanted) a.playbackRate = wanted;
        a.preservesPitch = true;
      } catch {}
    },

    rateOptions() {
      return [0.8, 1, 1.1, 1.2, 1.3, 1.5, 1.75, 2];
    },

    rateLabel(value = this.rate) {
      return `${String(Number(value) || 1)}×`;
    },

    setRate(value) {
      const next = Math.max(0.5, Math.min(3, Number(value) || 1));
      this.rate = next;
      try { localStorage.setItem('hl_audiobook_rate', String(next)); } catch {}
      this._applyRate();
      this.menu = '';
    },

    sleepOptions() {
      return [
        { value: '', label: 'Off' },
        { value: '15', label: '15 minutes' },
        { value: '30', label: '30 minutes' },
        { value: '45', label: '45 minutes' },
        { value: '60', label: '1 hour' },
        { value: 'chapter', label: 'End of chapter' },
      ];
    },

    setSleep(mode = '') {
      this.sleepMode = String(mode || '');
      this._sleepChapterEnd = this.sleepMode === 'chapter' ? (this.chapterInfo()?.end || 0) : 0;
      this.sleepAt = /^\d+$/.test(this.sleepMode) ? Date.now() + Number(this.sleepMode) * 60000 : 0;
      this.menu = '';
      if (this.sleepMode) {
        const label = this.sleepOptions().find(option => option.value === this.sleepMode)?.label || '';
        try { Alpine.store('app').toast(`Sleep timer: ${label.toLowerCase()}`, 'ok', 3000); } catch {}
      }
    },

    sleepLabel() {
      if (this.sleepMode === 'chapter') return 'End of chapter';
      if (this.sleepAt) {
        const minutes = Math.max(1, Math.ceil((this.sleepAt - Date.now()) / 60000));
        void this.time; // re-evaluate as playback moves
        return `${minutes} min left`;
      }
      return 'Sleep timer';
    },

    toggleMenu(name) {
      this.menu = this.menu === name ? '' : name;
    },

    audiobookId(book = {}) {
      return String(book?.id || book?.rel || book?.path || '');
    },

    _readJson(key, fallback) {
      try { return JSON.parse(localStorage.getItem(key) || '') ?? fallback; } catch { return fallback; }
    },

    isAudiobookFinished(book = {}) {
      void this.progressTick;
      const id = this.audiobookId(book);
      return !!(id && this._readJson(this._audiobookStorageKey('hl_audiobook_finished_v1'), {})?.[id]);
    },

    setAudiobookFinished(book = {}, finished = true) {
      const id = this.audiobookId(book);
      if (!id) return;
      const rows = this._readJson(this._audiobookStorageKey('hl_audiobook_finished_v1'), {}) || {};
      if (finished) {
        rows[id] = Date.now();
        // A finished book starts again from the beginning next time.
        const progress = this._readJson(this._audiobookStorageKey('hl_audiobook_progress_v1'), {}) || {};
        for (const track of (book?.tracks || [])) delete progress[`audiobook:${track.rel || track.path}`];
        if (!(book?.tracks || []).length && (book?.rel || book?.path)) delete progress[`audiobook:${book.rel || book.path}`];
        try { localStorage.setItem(this._audiobookStorageKey('hl_audiobook_progress_v1'), JSON.stringify(progress)); } catch {}
      } else delete rows[id];
      try { localStorage.setItem(this._audiobookStorageKey('hl_audiobook_finished_v1'), JSON.stringify(rows)); } catch {}
      this.progressTick += 1;
    },

    // Where the listener is in a whole book. Track lengths are only known once
    // a track has played, so the book length is estimated from file sizes at
    // the bitrate of the track we do know.
    audiobookProgress(book = {}) {
      void this.progressTick;
      const tracks = (Array.isArray(book?.tracks) && book.tracks.length)
        ? book.tracks
        : ((book?.rel || book?.path) ? [{ rel: book.rel || book.path, size: book.size || 0 }] : []);
      const count = tracks.length;
      const empty = { started: false, finished: this.isAudiobookFinished(book), trackIndex: 0, count, time: 0, duration: 0, percent: 0, leftSeconds: 0, totalSeconds: this.chapterData(book)?.duration || 0, chapterLeft: 0, secondsPerByte: 0, chapter: null };
      if (!count || empty.finished) return empty;
      const rows = this._readJson(this._audiobookStorageKey('hl_audiobook_progress_v1'), {}) || {};
      let best = null;
      tracks.forEach((track, index) => {
        const key = `audiobook:${track.rel || track.path}`;
        let row = rows[key];
        if (this.active && this.openKey === key) row = { time: this.time, duration: this.duration, updatedAt: Date.now() + 1 };
        if (row && (Number(row.time) > 0 || (this.active && this.openKey === key)) && (!best || Number(row.updatedAt || 0) > Number(best.row.updatedAt || 0))) best = { index, row };
      });
      if (!best) return empty;
      const time = Math.max(0, Number(best.row.time || 0));
      const duration = Math.max(0, Number(best.row.duration || 0));
      const sizes = tracks.map(track => Number(track.size || 0));
      const totalSize = sizes.reduce((a, b) => a + b, 0);
      const currentSize = sizes[best.index] || 0;
      let percent = 0;
      let totalSeconds = 0;
      let leftSeconds = 0;
      let secondsPerByte = 0;
      const data = this.chapterData(book);
      let chapter = null;
      if (data && data.tracks[best.index]) {
        // Exact lengths from the server instead of the file-size estimate.
        totalSeconds = data.duration;
        const elapsed = Number(data.tracks[best.index].offset || 0) + time;
        percent = Math.round(elapsed / totalSeconds * 100);
        leftSeconds = Math.max(0, totalSeconds - elapsed);
        const ci = this._chapterAt(data, elapsed);
        const row = data.chapters[ci];
        chapter = { index: ci, count: data.chapters.length, title: row.title || `Chapter ${ci + 1}`, left: Math.max(0, Number(row.end || 0) - elapsed) };
      } else if (duration > 0 && currentSize > 0 && totalSize > 0) {
        secondsPerByte = duration / currentSize;
        totalSeconds = totalSize * secondsPerByte;
        const before = sizes.slice(0, best.index).reduce((a, b) => a + b, 0);
        const elapsed = (before + currentSize * Math.min(1, time / duration)) * secondsPerByte;
        percent = Math.round(elapsed / totalSeconds * 100);
        leftSeconds = Math.max(0, totalSeconds - elapsed);
      } else if (duration > 0) {
        percent = Math.round((best.index + Math.min(1, time / duration)) / count * 100);
      }
      return {
        started: true, finished: false, trackIndex: best.index, count, time, duration,
        percent: Math.max(0, Math.min(100, percent)), leftSeconds, totalSeconds,
        chapterLeft: chapter ? chapter.left : Math.max(0, duration - time), secondsPerByte, chapter,
      };
    },

    formatLong(seconds) {
      const s = Math.max(0, Math.round(Number(seconds) || 0));
      const h = Math.floor(s / 3600);
      const m = Math.round((s % 3600) / 60);
      if (h && m === 60) return `${h + 1}h`;
      if (h) return `${h}h ${m}m`;
      return m ? `${m} min` : 'Under a minute';
    },

    currentBook() {
      return this.item?.mediaKind === 'audiobook' ? (this.item.bookItem || null) : null;
    },

    _nextFile() {
      const next = this.nextCandidate();
      if (next) this.play(next, this.queue);
      else this.playing = false;
    },

    // ── Chapters ────────────────────────────────────────────────────────────
    // Book time = where a file starts in the book + the time in that file.
    async loadChapters(book = this.currentBook()) {
      const id = this.audiobookId(book);
      if (!id || this.bookChapters[id] || this._chapterLoads[id]) return this.bookChapters[id] || null;
      const stored = (this._readJson('hl_audiobook_chapters_v1', {}) || {})[id];
      if (stored?.chapters?.length) this.bookChapters = { ...this.bookChapters, [id]: stored };
      if (typeof API?.audiobookChapters !== 'function' || book?._offline && navigator.onLine === false) return stored || null;
      this._chapterLoads[id] = API.audiobookChapters(id).then(data => {
        if (!data?.chapters?.length) return null;
        const row = { chapters: data.chapters, tracks: data.tracks || [], duration: Number(data.duration || 0), source: data.source || '', savedAt: Date.now() };
        this.bookChapters = { ...this.bookChapters, [id]: row };
        try {
          const all = this._readJson('hl_audiobook_chapters_v1', {}) || {};
          all[id] = row;
          const trimmed = Object.fromEntries(Object.entries(all).sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0)).slice(0, 40));
          localStorage.setItem('hl_audiobook_chapters_v1', JSON.stringify(trimmed));
        } catch {}
        if (this.audiobookId(this.currentBook()) === id) { this._lastChapterIndex = -1; this._syncMediaSession(); }
        return row;
      }).catch(() => null).finally(() => { delete this._chapterLoads[id]; });
      return this._chapterLoads[id];
    },

    // Chapter data for a book, only when it still matches the book's files.
    chapterData(book = this.currentBook()) {
      const id = this.audiobookId(book);
      const data = id ? this.bookChapters[id] : null;
      if (!data?.chapters?.length || !data.duration) return null;
      const rels = (book?.tracks || []).map(track => track.rel || track.path);
      if (rels.length && (rels.length !== data.tracks.length || rels.some((rel, i) => data.tracks[i]?.rel !== rel))) return null;
      return data;
    },

    _trackIndexOf(key = this.openKey) {
      const tracks = this.queue.filter(x => x?.mediaKind === 'audiobook');
      const idx = tracks.findIndex(x => x.key === key);
      return idx >= 0 ? idx : Number(this.item?.trackIndex || 0);
    },

    bookPosition() {
      const data = this.chapterData();
      if (!data) return Number(this.time || 0);
      return Number(data.tracks[this._trackIndexOf()]?.offset || 0) + Number(this.time || 0);
    },

    _chapterAt(data, position) {
      let index = 0;
      data.chapters.forEach((row, i) => { if (position + 0.25 >= Number(row.start || 0)) index = i; });
      return index;
    },

    // The chapter playing now: index, title, and where it sits in the book.
    chapterInfo() {
      if (this.item?.mediaKind !== 'audiobook') return null;
      const data = this.chapterData();
      if (!data) return null;
      const position = this.bookPosition();
      const index = this._chapterAt(data, position);
      const row = data.chapters[index];
      const start = Number(row.start || 0);
      const end = Math.max(start, Number(row.end || 0) || (data.chapters[index + 1]?.start ?? data.duration));
      const length = Math.max(0.1, end - start);
      const elapsed = Math.max(0, Math.min(length, position - start));
      return {
        index, count: data.chapters.length, title: row.title || `Chapter ${index + 1}`,
        start, end, length, elapsed, left: Math.max(0, length - elapsed),
        percent: elapsed / length * 100, position, duration: data.duration,
        bookPercent: data.duration ? Math.min(100, position / data.duration * 100) : 0,
      };
    },

    // Chapter start points as a % of the book, for the markers on the book bar.
    chapterMarks() {
      const data = this.chapterData();
      if (!data || data.chapters.length < 2) return [];
      return data.chapters.slice(1).map(row => Math.max(0, Math.min(100, Number(row.start || 0) / data.duration * 100)));
    },

    // Go to a point in book time, switching file when it is in another one.
    // While dragging, a point in another file waits until the finger lifts.
    seekBook(position, dragging = false) {
      const data = this.chapterData();
      if (!data) return;
      const target = Math.max(0, Math.min(Number(position) || 0, data.duration - 0.5));
      let trackIndex = 0;
      data.tracks.forEach((track, i) => { if (target >= Number(track.offset || 0)) trackIndex = i; });
      const inFile = Math.max(0, target - Number(data.tracks[trackIndex]?.offset || 0));
      if (trackIndex === this._trackIndexOf()) {
        this.time = inFile;
        if (this._audioEl) { try { this._audioEl.currentTime = inFile; } catch {} }
        this._syncMediaPosition();
        if (!dragging) this._saveAudiobookResume();
        return;
      }
      if (dragging) { this._scrubPending = { trackIndex, inFile }; return; }
      this.playTrackAt(trackIndex, inFile);
    },

    goToChapter(index) {
      const data = this.chapterData();
      const row = data?.chapters?.[index];
      if (!row) return;
      this.seekBook(Number(row.start || 0) + 0.01);
      if (this._audioEl?.paused) this._audioEl.play().catch(() => {});
    },

    nextChapter() {
      const info = this.chapterInfo();
      if (!info) { if (this.hasNext) this._nextFile(); return; }
      if (info.index < info.count - 1) this.goToChapter(info.index + 1);
    },

    // Like a music app: back to the start of this chapter, or to the one
    // before when it has only just started.
    previousChapter() {
      const info = this.chapterInfo();
      if (!info) return;
      if (info.elapsed > 4 || info.index === 0) this.seekBook(info.start + 0.01);
      else this.goToChapter(info.index - 1);
    },

    canNextChapter() {
      const info = this.chapterInfo();
      return info ? info.index < info.count - 1 : this.hasNext;
    },

    // What the big player's seek bar shows: the chapter playing now when the
    // book has chapters, otherwise the file.
    seekView() {
      void this.time;
      const info = this.chapterInfo();
      if (info) {
        const prog = this.audiobookProgress(this.currentBook());
        return {
          chapters: true,
          title: info.count > 1 ? info.title : 'Whole book',
          head: `${this.formatLong(info.left)} left in ${info.count > 1 ? 'chapter' : 'book'}`,
          elapsed: info.elapsed, remaining: info.left, percent: info.percent,
          middle: info.count > 1 ? `Chapter ${info.index + 1} of ${info.count} · ${Math.round(info.bookPercent)}% · ${this.formatLong(prog.leftSeconds)} left` : '',
          bookPercent: info.bookPercent,
        };
      }
      const prog = this.audiobookProgress(this.currentBook());
      const many = prog.count > 1;
      return {
        chapters: false,
        title: many ? (this.item?.title || ('Chapter ' + ((this.item?.trackIndex || 0) + 1))) : 'Whole book',
        head: this.duration ? `${this.formatLong(Math.max(0, this.duration - this.time))} left in ${many ? 'chapter' : 'book'}` : '',
        elapsed: this.time, remaining: Math.max(0, this.duration - this.time),
        percent: this.duration ? this.time / this.duration * 100 : 0,
        middle: many && prog.totalSeconds ? `Book ${prog.percent}% · ${this.formatLong(prog.leftSeconds)} left` : (many ? `Chapter ${(this.item?.trackIndex || 0) + 1} of ${prog.count}` : ''),
        bookPercent: prog.percent,
      };
    },

    chapterRows() {
      void this.progressTick;
      const book = this.currentBook();
      const data = this.chapterData(book);
      if (data) {
        const info = this.chapterInfo();
        return data.chapters.map((row, index) => {
          const current = info?.index === index;
          const length = Math.max(0, Number(row.end || 0) - Number(row.start || 0));
          return {
            key: `ch:${index}:${row.start}`, index, current, played: !!info && index < info.index,
            title: row.title || `Chapter ${index + 1}`,
            meta: current ? `${this.formatLong(info.left)} left` : (length ? this.formatTime(length) : ''),
            percent: current ? Math.round(info.percent) : 0,
          };
        });
      }
      const progress = book ? this.audiobookProgress(book) : null;
      const sizes = (book?.tracks || []).map(track => Number(track.size || 0));
      return this.queue.filter(x => x?.mediaKind === 'audiobook').map((track, index) => {
        const current = track.key === this.openKey;
        const played = progress && !current && index < progress.trackIndex;
        const estimate = progress?.secondsPerByte && sizes[index] ? sizes[index] * progress.secondsPerByte : 0;
        return {
          key: track.key, index, current, played,
          title: track.title || `Chapter ${index + 1}`,
          meta: current
            ? (this.duration ? `${this.formatLong(Math.max(0, this.duration - this.time))} left` : 'Now playing')
            : (played ? 'Played' : (estimate ? this.formatTime(estimate) : '')),
          percent: current && this.duration ? Math.round(this.time / this.duration * 100) : 0,
        };
      });
    },

    // A row of the chapter list: a real chapter when the book has them,
    // otherwise a file.
    playChapter(index, startAt = 0) {
      if (this.chapterData()) { this.goToChapter(index); return; }
      this.playTrackAt(index, startAt);
    },

    // Play one file of the book from a point in it (bookmarks, resume).
    playTrackAt(index, startAt = 0) {
      const tracks = this.queue.filter(x => x?.mediaKind === 'audiobook');
      const track = tracks[index];
      if (!track) return;
      if (track.key === this.openKey) {
        this.time = startAt;
        if (this._audioEl) { try { this._audioEl.currentTime = startAt; } catch {} }
        if (this._audioEl?.paused) this._audioEl.play().catch(() => {});
        return;
      }
      this.play(track, this.queue);
      this._resumeTime = startAt;
    },

    bookmarks(book = this.currentBook()) {
      void this.progressTick;
      const id = this.audiobookId(book);
      const rows = this._readJson(this._audiobookStorageKey('hl_audiobook_bookmarks_v1'), {}) || {};
      return id ? (rows[id] || []).slice().sort((a, b) => (a.trackIndex - b.trackIndex) || (a.time - b.time)) : [];
    },

    addBookmark() {
      const book = this.currentBook();
      const id = this.audiobookId(book);
      if (!id) return;
      const rows = this._readJson(this._audiobookStorageKey('hl_audiobook_bookmarks_v1'), {}) || {};
      const list = rows[id] || [];
      const trackIndex = Number(this.item?.trackIndex || 0);
      const time = Math.floor(Number(this.time || 0));
      if (list.some(row => row.trackIndex === trackIndex && Math.abs(row.time - time) < 3)) return;
      const chapter = this.chapterInfo();
      list.push({ trackIndex, time, chapter: (chapter && chapter.count > 1 ? chapter.title : '') || this.item?.title || `Chapter ${trackIndex + 1}`, createdAt: Date.now() });
      rows[id] = list.slice(-200);
      try { localStorage.setItem(this._audiobookStorageKey('hl_audiobook_bookmarks_v1'), JSON.stringify(rows)); } catch {}
      this.progressTick += 1;
      try { Alpine.store('app').toast(`Bookmark added at ${this.formatTime(time)}`, 'ok', 3000); } catch {}
    },

    removeBookmark(mark, book = this.currentBook()) {
      const id = this.audiobookId(book);
      const rows = this._readJson(this._audiobookStorageKey('hl_audiobook_bookmarks_v1'), {}) || {};
      rows[id] = (rows[id] || []).filter(row => !(row.trackIndex === mark.trackIndex && row.time === mark.time));
      try { localStorage.setItem(this._audiobookStorageKey('hl_audiobook_bookmarks_v1'), JSON.stringify(rows)); } catch {}
      this.progressTick += 1;
    },

    _armLoadTimeout(waited = 0) {
      clearTimeout(this._loadTimer);
      const expectedUrl = this.audioUrl;
      const a0 = this._audioEl;
      // Measured just after the new src has reset the element.
      let seen0 = Infinity;
      window.setTimeout(() => { seen0 = this._loadProgress(a0); }, 60);
      this._loadTimer = window.setTimeout(() => {
        if (!this.loading || !expectedUrl || this.audioUrl !== expectedUrl) return;
        // A slow connection (iPhone on weak Wi-Fi) is still a working one:
        // while data keeps arriving, wait longer instead of restarting the
        // download, which threw away what had loaded and made it slower.
        const a = this._audioEl;
        const total = waited + 8000;
        if (a && a === a0 && total < 40000 && (this._loadProgress(a) > seen0 || (document.visibilityState !== 'visible' && a.networkState === 2))) {
          this._armLoadTimeout(total);
          return;
        }
        if (this._tryFallback()) return;
        if (this._retryCurrent()) return;
        const message = this.item?.mediaKind === 'audiobook'
          ? 'Audiobook took too long to load'
          : this.item?.mediaKind === 'podcast' ? 'Episode took too long to load' : 'Song took too long to load';
        this.error = message;
        this.loading = false;
        this.playing = false;
        if (this.item?.previewOnly) return;
        try {
          Alpine.store('app').toast(this.item?.title ? `${this.item.title} didn’t load. Try playing it again.` : `${message}. Try again.`, 'bad', {
            title: 'Playback timed out',
            record: false,
            thumb: this.item?.artworkUrl || this.item?.coverUrl || '',
          });
        } catch {}
      }, 8000);
    },

    // How much of the current song has arrived (changes while it loads).
    _loadProgress(a) {
      if (!a) return 0;
      let n = Number(a.readyState || 0) * 1e6;
      try { for (let i = 0; i < a.buffered.length; i++) n += a.buffered.end(i) - a.buffered.start(i); } catch {}
      return n;
    },

    _retryCurrent() {
      const a = this._audioEl;
      if (!a || !this.audioUrl || !this.openKey) return false;
      if (this._retriedKey !== this.openKey) { this._retriedKey = this.openKey; this._retryCount = 0; }
      // Three quiet tries over ~20s also rides out a PiMedia restart.
      const delays = [1500, 5000, 12000];
      const at = Math.max(Number(this.time || 0), Number(a.currentTime || 0), Number(this._resumeTime || 0));
      // A song that never started gets one retry (fresh sign-in), not three.
      if (this._retryCount >= (at > 0 ? delays.length : 1)) return false;
      const delay = delays[this._retryCount++];
      const key = this.openKey, url = this.audioUrl;
      if (at > 1) this._resumeTime = at;
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
      clearTimeout(this._retryTimer);
      this.loading = true;
      this.error = '';
      this._retryTimer = window.setTimeout(() => {
        if (this.openKey !== key || this.audioUrl !== url || !this._audioEl) return;
        try { API.refreshStreamCookies?.(); } catch {}
        this._shouldAutoplay = true;
        this._ignoreErrorsUntil = Date.now() + 900;
        try {
          pmXf.start = null;
          this._audioEl.load();
          this._startAudio();
        } catch {}
        this._armLoadTimeout();
      }, delay);
      return true;
    },

    _tryFallback() {
      if (pmXf.playbackBlob && this.audioUrl === pmXf.playbackBlob.url) {
        const stream = pmXf.playbackBlob.stream;
        this._releasePlaybackBlob();
        this.audioUrl = stream;
        this._shouldAutoplay = true;
        this.loading = true;
        this._armLoadTimeout();
        this._startAudio();
        return true;
      }
      const fallback = String(this.item?.fallbackStreamUrl || '').trim();
      if (!fallback || this._fallbackTried || fallback === this.audioUrl) return false;
      this._fallbackTried = true;
      this.loading = true;
      this.error = '';
      this.audioUrl = new URL(fallback, location.href).href;
      this._shouldAutoplay = true;
      this._armLoadTimeout();
      this._startAudio();
      return true;
    },

    // ── Crossfade ───────────────────────────────────────────────────────────
    // The page keeps ONE <audio> element for music (it holds the lock-screen
    // session, see play()). So at the crossfade point the end of the current
    // song plays through Web Audio from a decoded copy (_xfTail) and fades out
    // there, while the main element moves on to the next song and fades it
    // in where the browser supports media volume. iPhone and iPad use the
    // Web Audio tail fade and keep the main element for the incoming song.
    setCrossfade(on) {
      this.crossfade = !!on;
      try { localStorage.setItem('hl_music_crossfade', this.crossfade ? 'on' : 'off'); } catch {}
      if (!this.crossfade) this._xfStop(true);
      else this._xfUnlock();
    },

    setCrossfadeSeconds(value) {
      const v = Math.max(1, Math.min(12, Math.round(Number(value) || 6)));
      this.crossfadeSeconds = v;
      try { localStorage.setItem('hl_music_crossfade_secs', String(v)); } catch {}
      this._xfUnlock();
    },

    setCrossfadeFade(value) {
      const v = Math.max(1, Math.min(12, Math.round(Number(value) || 0)));
      this.crossfadeFade = v;
      try { localStorage.setItem('hl_music_crossfade_fade', String(v)); } catch {}
      this._xfUnlock();
    },

    // The fade can't be longer than the overlap. Unset means the whole overlap.
    crossfadeFadeLength() {
      const D = this.crossfadeSeconds;
      return Math.max(1, Math.min(D, this.crossfadeFade || D));
    },

    _xfCanRun(a) {
      if (!this.crossfade || !this.crossfadeSupported || !a || a.paused || !this.playing) return false;
      const kind = this.item?.mediaKind;
      if (['audiobook', 'video', 'podcast'].includes(kind) || this.repeat || this._scrubbing) return false;
      if (this._xfSkipKey === this.openKey || this._xfSeekEndKey === this.openKey || pmXf.tail) return false;
      // iOS suspends Web Audio in the background, so there the fade only runs
      // while PiMedia is on screen; locked, songs play straight on.
      if (!this.crossfadeVolume && document.visibilityState !== 'visible') return false;
      const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : this.duration;
      // Short songs, and the end of the queue while radio picks are still
      // being fetched, end normally.
      if (!dur || dur < (this.item?.provider === 'offline' ? this.crossfadeSeconds + 2 : this.crossfadeSeconds * 3 + 5)) return false;
      if (this._radioAtEnd() || !this.hasNext || !this.nextCandidate()) return false;
      return true;
    },

    _maybeCrossfade(a) {
      if (!this.crossfade || !a || pmXf.tail) return;
      const D = this.crossfadeSeconds;
      const dur = Number.isFinite(a.duration) && a.duration > 0 ? a.duration : this.duration;
      const remaining = dur - a.currentTime;
      if (!dur || remaining < 1) return;
      if (this.item?.provider !== 'offline' && remaining > D + (this.crossfadeVolume ? 30 : 60)) return;
      if (!this._xfCanRun(a)) return;
      this._xfPrepare(a);
      if (remaining > D) return;
      // Do not cut to an unprepared library stream on iPhone while the
      // outgoing tail is already fading. The normal end can still stream it.
      if (isApplePhoneMedia) {
        const next = this.shuffle ? this._prebufferedNext : this.nextCandidate();
        if (next?.provider === 'navidrome' && pmXf.next?.trackKey !== next.key) this.prebufferNext();
        if (next?.provider === 'navidrome' && (!pmXf.next?.blob || pmXf.next.trackKey !== next.key)) {
          if (remaining < 1.5) this._xfFail(this.openKey, 'The next song was still preparing.');
          return;
        }
      }
      const buf = pmXf.buf;
      const ctx = pmXf.ctx;
      if (buf?.el) this._xfSyncElement();
      const loaded = buf && buf.key === this.openKey && (buf.el ? buf.good >= 2 && !pmXf.el.paused : !!buf.buffer);
      const ready = loaded && ctx && ctx.state === 'running';
      if (!ready) {
        if (ctx && ctx.state !== 'running') { try { ctx.resume().catch(() => {}); } catch {} }
        // Not ready in time: this song ends normally.
        if (remaining < 1.5) this._xfFail(this.openKey, ctx?.state !== 'running' ? 'Audio was locked: tap play or pause once.' : 'The end of the song wasn\'t ready in time.');
        return;
      }
      if (this.openKey?.startsWith('jam:')) {
        Alpine.store('jam')?.requestCrossfade(this.openKey.slice(4));
        return;
      }
      this._xfStart(a, buf);
    },

    crossfadeJamTo(target, queue, seconds, onSwitch) {
      const audio = this._audioEl, buffer = pmXf.buf;
      if (!audio || audio.paused || pmXf.tail || pmXf.ctx?.state !== 'running' || buffer?.key !== this.openKey) return false;
      if (buffer.el ? !pmXf.el || pmXf.el.paused || buffer.good < 2 : !buffer.buffer) return false;
      return this._xfStart(audio, buffer, () => { this.play(target, queue); onSwitch(); }, seconds);
    },

    _xfContext() {
      if (pmXf.ctx) return pmXf.ctx;
      const C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      // iOS 17+: without this, Web Audio follows the ring/silent switch, so
      // the fading-out ending was silent on a phone set to silent.
      try { if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback'; } catch {}
      try { pmXf.ctx = new C(); } catch { pmXf.ctx = null; }
      return pmXf.ctx;
    },

    // Browsers only let Web Audio make sound after a tap, so wake it up on
    // play, pause and the Settings switch.
    _xfUnlock(prepare = false) {
      if ((!this.crossfade && !prepare) || !this.crossfadeSupported) return;
      // Only create the context inside a tap. Waking an existing one is
      // always tried: iOS leaves it 'suspended' or 'interrupted' after the
      // phone was locked, and a touch's pointerdown isn't a tap yet (only
      // pointerup/touchend/click are), so the old check never let it wake.
      let tapped = true;
      try { if (navigator.userActivation) tapped = navigator.userActivation.isActive; } catch {}
      if (!pmXf.ctx && !tapped) return;
      const ctx = this._xfContext();
      if (ctx && ctx.state !== 'running') { try { ctx.resume().catch(() => {}); } catch {} }
    },

    // Stop fetching this song's ending (it competed with the next song's
    // download on slow Wi-Fi and made autoplay time out).
    _xfDropBuf() {
      const token = pmXf.buf;
      pmXf.buf = null;
      try { token?.ctl?.abort(); } catch {}
    },

    // About half a minute before the end, fetch and decode this song once and
    // keep its last part. Decoding plays the file from the start, so its
    // timing matches the main element exactly. Seeking a second <audio> into
    // a VBR MP3 landed up to a second off and caused a cut and a replay.
    _xfPrepare(a) {
      const key = this.openKey;
      if (pmXf.buf?.key === key) return;
      const ctx = this._xfContext();
      const url = a.currentSrc || a.src;
      if (!ctx || !/^(https?:|blob:)/.test(url || '')) { this._xfFail(key, 'This browser has no Web Audio.'); return; }
      const end = Number.isFinite(a.duration) ? a.duration : this.duration;
      const start = this.item?.provider === 'offline' ? Math.max(0, end - this.crossfadeSeconds - 3) : Math.max(0, a.currentTime - 2);
      const token = { key, buffer: null, el: false, start };
      pmXf.buf = token;
      let auth = '';
      try { auth = localStorage.getItem('hl_token') || ''; } catch {}
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      token.ctl = ctl;
      fetch(url, { credentials: url.startsWith('blob:') ? 'omit' : 'include', headers: auth && !url.startsWith('blob:') ? { Authorization: `Bearer ${auth}` } : {}, signal: ctl?.signal })
        .then(r => {
          if (!r.ok) throw new Error(`The song couldn't be loaded again (${r.status}).`);
          const type = String(r.headers.get('content-type') || '').toLowerCase();
          const size = Number(r.headers.get('content-length') || 0);
          if (!/mpeg|mp3/.test(type) && this.crossfadeVolume &&
              (size > 30 * 1024 * 1024 || (a.duration || 0) > 9 * 60)) {
            // Decode bounded files for a sample-aligned tail in every format.
            // Keep the streamed element fallback for large lossless files.
            try { ctl?.abort(); } catch {}
            if (pmXf.buf === token) this._xfPrepareElement(a, token, url);
            return null;
          }
          // The whole MP3 is decoded to raw samples (about 20 MB a minute).
          if (size > (this.crossfadeVolume ? 30 : 32) * 1024 * 1024 || (a.duration || 0) > 9 * 60) throw new Error(this.crossfadeVolume ? 'Songs over 9 minutes end normally.' : 'This song is too large to fade on iPhone.');
          return r.arrayBuffer();
        })
        .then(data => {
          if (!data || pmXf.buf !== token) return null;
          // On iPhone/iPad decode at 24 kHz: a quarter of the memory, so
          // Safari doesn't reload the page. The ending only plays while fading.
          const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
          if (!this.crossfadeVolume && Off) {
            try { return new Off(2, 24000, 24000).decodeAudioData(data); } catch {}
          }
          return ctx.decodeAudioData(data);
        })
        .then(full => {
          if (!full || pmXf.buf !== token) return;
          const rate = full.sampleRate;
          const from = Math.min(full.length - 1, Math.floor(token.start * rate));
          const part = ctx.createBuffer(full.numberOfChannels, Math.max(1, full.length - from), rate);
          for (let c = 0; c < full.numberOfChannels; c++) part.copyToChannel(full.getChannelData(c).subarray(from), c);
          token.buffer = part;
        })
        .catch(err => { if (pmXf.buf === token && !token.el) this._xfFail(key, err?.name === 'AbortError' ? '' : (err?.message || 'The song couldn\'t be decoded.')); });
    },

    _xfFail(key, why) {
      this._xfSkipKey = key;
      if (pmXf.buf?.key === key && !pmXf.buf.buffer && !pmXf.buf.el) this._xfDropBuf();
      if (why) this.crossfadeStatus = `Last song change: no crossfade. ${why}`;
    },

    // One reusable element, routed through Web Audio so its volume is a gain
    // node on the audio clock. It starts silent about 10 s before the
    // overlap and is kept in step with the main element.
    _xfPrepareElement(a, token, url) {
      const ctx = pmXf.ctx;
      if (!pmXf.el) {
        try {
          const el = new Audio();
          el.preload = 'auto';
          el.setAttribute('playsinline', '');
          const node = ctx.createMediaElementSource(el);
          const gain = ctx.createGain();
          gain.gain.value = 0;
          node.connect(gain);
          gain.connect(ctx.destination);
          el.addEventListener('ended', () => { if (pmXf.tail?.el) this._xfStopTail(); });
          pmXf.el = el; pmXf.elGain = gain;
        } catch { this._xfFail(token.key, 'This browser can\'t route a second player.'); return; }
      }
      const el = pmXf.el;
      token.el = true;
      token.good = 0;
      try { pmXf.elGain.gain.cancelScheduledValues(0); pmXf.elGain.gain.value = 0; } catch {}
      const onMeta = () => {
        if (pmXf.buf !== token) return;
        try { el.currentTime = a.currentTime + 0.4; } catch {}
        el.play().catch(() => { if (pmXf.buf === token) this._xfFail(token.key, 'The browser blocked the second player. Tap play once.'); });
      };
      el.addEventListener('loadedmetadata', onMeta, { once: true });
      try { el.playbackRate = 1; el.src = url; el.load(); } catch { this._xfFail(token.key, ''); }
      this._xfTick();
    },

    _xfSyncElement() {
      const token = pmXf.buf, el = pmXf.el, a = this._audioEl;
      if (!token?.el || pmXf.tail || !el || !a || el.paused || el.readyState < 3 || el.seeking) return;
      const drift = el.currentTime - a.currentTime;
      try {
        if (Math.abs(drift) > 0.6) { token.good = 0; el.playbackRate = 1; el.currentTime = a.currentTime + 0.35; }
        else {
          // WebKit media timestamps jitter by more than 15 ms even when the
          // streams are aligned. Correct drift without permanently rejecting
          // this bounded, stable overlap as unprepared.
          el.playbackRate = Math.abs(drift) > 0.02 ? Math.max(0.85, Math.min(1.15, 1 - drift * 1.5)) : 1;
          token.good = Math.abs(drift) <= 0.075 ? Math.min(10, token.good + 1) : 0;
        }
      } catch {}
    },

    _xfStart(a, buf, switchTrack = () => this.next(), fadeSeconds = this.crossfadeFadeLength()) {
      const ctx = pmXf.ctx;
      const key = this.openKey;
      const vol = Math.max(0, Math.min(1, a.volume));
      const lead = 0.05;
      const canDip = this.crossfadeVolume;
      // Without volume control the main element can't dip, so the ending
      // comes in almost at once and the main element switches right away.
      const ramp = canDip ? 0.12 : 0.02;
      const F = fadeSeconds;
      let src = null, gain, tailLen;
      try {
        const t0 = ctx.currentTime + lead;
        if (buf.el) {
          const el = pmXf.el;
          try { el.playbackRate = 1; } catch {}
          gain = pmXf.elGain;
          const end = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : (this.duration || 0);
          tailLen = Math.max(0.5, this._musicMediaDuration(end) - el.currentTime - lead - ramp);
          gain.gain.cancelScheduledValues(0);
        } else {
          const offset = a.currentTime + lead - buf.start;
          if (offset < 0 || offset > buf.buffer.duration - 1) { this._xfFail(key, 'The end of the song wasn\'t ready in time.'); return; }
          src = ctx.createBufferSource();
          src.buffer = buf.buffer;
          gain = ctx.createGain();
          src.connect(gain);
          gain.connect(ctx.destination);
          tailLen = Math.max(0.5, buf.buffer.duration - offset - ramp);
          src.start(t0, offset);
        }
        gain.gain.setValueAtTime(0, t0);
        gain.gain.linearRampToValueAtTime(vol, t0 + ramp);
        // Hold full volume, then an equal-power fade over the last F seconds,
        // on the audio clock so it stays smooth in background tabs.
        const fadeLen = Math.min(F, tailLen);
        const fadeAt = t0 + ramp + Math.max(0.001, tailLen - fadeLen);
        const n = 64, curve = new Float32Array(n);
        for (let i = 0; i < n; i++) curve[i] = vol * Math.cos((i / (n - 1)) * Math.PI / 2);
        gain.gain.setValueAtTime(vol, fadeAt);
        gain.gain.setValueCurveAtTime(curve, fadeAt + 0.001, fadeLen);
      } catch { this._xfFail(key, 'The browser couldn\'t start the fade.'); try { src?.disconnect(); if (src) gain?.disconnect(); } catch {} return; }
      const tail = { src, gain, el: !!buf.el, key, ctxStart: ctx.currentTime };
      pmXf.tail = tail;
      if (src) src.onended = () => { if (pmXf.tail === tail) this._xfStopTail(); };
      // Bring the main element down over the same 120 ms while both play the
      // same audio in step, then move it to the next song.
      const begin = performance.now() + lead * 1000;
      const step = () => {
        if (pmXf.tail !== tail) return;
        if (a.paused || this.openKey !== key || ctx.state !== 'running' || (tail.el && pmXf.el.paused)) {
          try { a.volume = vol; } catch {}
          this._xfFail(key, 'The second player stopped.'); this._xfStopTail(); return;
        }
        const k = canDip ? Math.max(0, Math.min(1, (performance.now() - begin) / 120)) : 1;
        if (canDip) { try { a.volume = vol * (1 - k); } catch {} }
        if (k < 1) { tail.timer = setTimeout(step, 15); return; }
        // Wait for the audio clock to reach the outgoing tail before switching
        // sources. A wall-clock timer can fire early on mobile Web Audio.
        if (ctx.currentTime < tail.ctxStart + lead + ramp) {
          if (performance.now() - begin < 500) { tail.timer = setTimeout(step, 15); return; }
          try { a.volume = vol; } catch {}
          this._xfFail(key, 'The outgoing fade could not start in time.');
          this._xfStopTail();
          return;
        }
        this._xfSwitchedAt = Date.now();
        this._xfAdvancing = true;
        try { switchTrack(); } finally { this._xfAdvancing = false; }
        if (this.openKey === key) { try { a.volume = vol; } catch {} this._xfSkipKey = key; this._xfStopTail(); return; }
        this.crossfadeStatus = 'Last song change: crossfaded.';
        this._xfTick();
      };
      tail.timer = setTimeout(step, lead * 1000);
      return true;
    },

    // The next song fades in on the main element by its own media time, so
    // it stays right when timers are throttled in the background.
    _xfApply() {
      const D = this.crossfadeFadeLength();
      if (pmXf.buf?.el && !pmXf.tail) this._xfSyncElement();
      if (this._xfFadeIn) {
        const a = this._audioEl;
        const p = Math.max(0, Math.min(1, (a?.currentTime || 0) / D));
        if (a) { try { a.volume = p >= 1 ? 1 : Math.sin(p * Math.PI / 2); } catch {} }
        if (p >= 1) this._xfFadeIn = false;
      }
      if (!this._xfFadeIn && !(pmXf.buf?.el && !pmXf.tail)) { clearInterval(this._xfTimer); this._xfTimer = null; }
    },

    _xfTick() {
      if (this._xfTimer) return;
      this._xfTimer = setInterval(() => this._xfApply(), 60);
    },

    _xfStopTail() {
      const tail = pmXf.tail;
      pmXf.tail = null;
      this._xfSwitchedAt = 0;
      if (pmXf.buf && pmXf.buf.key !== this.openKey) this._xfDropBuf();
      if (tail) {
        clearTimeout(tail.timer);
        if (tail.src) {
          try { tail.src.onended = null; tail.src.stop(); } catch {}
          try { tail.src.disconnect(); tail.gain.disconnect(); } catch {}
        }
      }
      // The reusable element stops whenever it isn't needed for this song.
      if (pmXf.el && !(pmXf.buf?.el && pmXf.buf.key === this.openKey && !tail)) this._xfStopElement();
    },

    _xfStopElement() {
      const el = pmXf.el;
      if (!el) return;
      try { pmXf.elGain.gain.cancelScheduledValues(0); pmXf.elGain.gain.value = 0; } catch {}
      try { el.pause(); el.playbackRate = 1; if (el.getAttribute('src')) { el.removeAttribute('src'); el.load(); } } catch {}
    },

    _xfStop(restoreVolume = false) {
      this._xfDropBuf();
      this._xfStopTail();
      this._xfFadeIn = false;
      clearInterval(this._xfTimer);
      this._xfTimer = null;
      if (restoreVolume && this._audioEl) { try { this._audioEl.volume = 1; } catch {} }
    },

    onError(e) {
      if (this._pausedForVideo) return;
      const eventUrl = String(e?.target?.currentSrc || '').trim();
      const activeUrl = this.audioUrl ? new URL(this.audioUrl, location.href).href : '';
      if (eventUrl && activeUrl && eventUrl !== activeUrl) return;
      if ((!this.active || !this.audioUrl) && !this.loading) return;
      clearTimeout(this._loadTimer);
      this._loadTimer = null;
      if (this._tryFallback()) return;
      // A dropped connection or an expired stream cookie fails the song
      // mid-play. Sign in again and pick up where it stopped once, before
      // giving up on it and skipping (which used to empty the queue).
      if (this._retryCurrent()) return;
      if (this.hasNext && !['audiobook', 'podcast'].includes(this.item?.mediaKind)) {
        const failedKey = this.openKey;
        this.queue = this.queue.filter(x => x && x.key !== failedKey);
        const next = this.queue.find(x => x && x.key !== failedKey && (x.url || x.webpage_url || x.streamUrl));
        if (next) this.play(next, this.queue);
        return;
      }
      this.error = this.item?.mediaKind === 'audiobook' ? 'Audiobook failed to load'
        : this.item?.mediaKind === 'podcast' ? 'Episode failed to load' : 'Preview failed to load';
      this.loading = false;
      this.playing = false;
      if (!this.item?.previewOnly) {
        try { Alpine.store('app').toast(this.error, 'bad', { record: false }); } catch {}
      }
    },
  });

  // Now Playing — polled every 30s via _startQueuePoll, and once on auth
  // Any tap or key press can wake Web Audio for the crossfade, not only the
  // play button (browsers keep it locked until the person interacts).
  ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'].forEach(type => document.addEventListener(type, () => {
    try { Alpine.store('previewPlayer')?._xfUnlock?.(); } catch {}
  }, { capture: true, passive: true }));
  // Coming back to PiMedia after the iPhone was locked: wake Web Audio again.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { try { Alpine.store('previewPlayer')?._xfUnlock?.(); } catch {} }
  });

  Alpine.store('nowPlaying', {
    jfItem: null,   // first active Jellyfin session
    navItem: null,  // first active Navidrome entry
    surface: 'auto',
    jellyfinHidden: localStorage.getItem('hl_hide_jellyfin_now_playing') === '1',
    mobileMediaHidden: localStorage.getItem('hl_mobile_now_playing_hidden') === '1',
    _pollInFlight: false,
    _touchX: 0,
    _swipeDx: 0,
    _swipeSuppressUntil: 0,

    get previewItem() {
      return Alpine.store('jam')?.player || Alpine.store('previewPlayer') || null;
    },

    get active() {
      return this.previewItem?.active || (this.mediaActive && !this.mobileMediaSuppressed());
    },

    get mediaActive() {
      return this.navItem || (!this.jellyfinHidden && this.jfItem);
    },

    isMobileViewport() {
      return window.matchMedia?.('(max-width: 860px)')?.matches || window.innerWidth <= 860;
    },

    mobileMediaSuppressed() {
      return this.mobileMediaHidden && this.isMobileViewport() && !!this.mediaActive && !this.previewItem?.active;
    },

    // Normalised view for the template
    get display() {
      const preview = this.previewItem;
      if (preview?.active && (preview.sharedJam || this.surface === 'auto' || this.surface === 'preview' || !this.mediaActive)) {
        return preview.display;
      }
      if (this.navItem) {
        if (this.mobileMediaSuppressed()) return null;
        return {
          kind: 'media',
          source: 'Navidrome',
          title: this.navItem.title || 'Unknown',
          sub: this.navItem.artist || '',
          progress: null,
          isAudio: true,
        };
      }
      if (this.jfItem) {
        if (this.jellyfinHidden) return null;
        if (this.mobileMediaSuppressed()) return null;
        const sub = this.jfItem.series
          ? this.jfItem.series
          : (this.jfItem.user || '');
        return {
          kind: 'media',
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

    cycleSurface() {
      if (!this.previewItem?.active || !this.mediaActive) return;
      const showingPreview = this.display?.kind === 'preview';
      this.surface = showingPreview ? 'media' : 'preview';
    },

    openInApp() {
      const display = this.display;
      if (display?.kind === 'preview') {
        this.previewItem?.openInApp?.();
        return;
      }
      Alpine.store('app').showTab(this.navItem ? 'music_cinema' : 'queue');
    },

    hideJellyfin() {
      this.jellyfinHidden = true;
      this.jfItem = null;
      try { localStorage.setItem('hl_hide_jellyfin_now_playing', '1'); } catch {}
    },

    showJellyfin() {
      this.jellyfinHidden = false;
      try { localStorage.setItem('hl_hide_jellyfin_now_playing', '0'); } catch {}
      this._poll();
    },

    clearMedia() {
      this.jfItem = null;
      this.navItem = null;
      if (this.surface === 'media') this.surface = 'auto';
    },

    hideMobileMedia() {
      this.mobileMediaHidden = true;
      try { localStorage.setItem('hl_mobile_now_playing_hidden', '1'); } catch {}
    },

    showMobileMedia() {
      this.mobileMediaHidden = false;
      try { localStorage.setItem('hl_mobile_now_playing_hidden', '0'); } catch {}
    },

    swipeStyle() {
      const dx = Math.max(-90, Math.min(90, this._swipeDx || 0));
      const opacity = dx ? Math.max(0.72, 1 - Math.abs(dx) / 260) : 1;
      return `--mini-swipe-x:${dx}px;--mini-swipe-opacity:${opacity}`;
    },

    touchStart(e) {
      if (e?.target?.closest?.('.miniPlayerProgress')) return;
      this._touchX = e?.touches?.[0]?.clientX || 0;
      this._swipeDx = 0;
    },

    touchMove(e) {
      if (e?.target?.closest?.('.miniPlayerProgress')) return;
      if (!this._touchX || !this.previewItem?.active) return;
      this._swipeDx = (e?.touches?.[0]?.clientX || 0) - this._touchX;
    },

    touchEnd(e) {
      if (e?.target?.closest?.('.miniPlayerProgress')) return;
      const x = e?.changedTouches?.[0]?.clientX || 0;
      const dx = x - this._touchX;
      if (this.previewItem?.active && Math.abs(dx) > 42) {
        if (dx < 0) this.previewItem.next();
        else this.previewItem.previous();
        this.surface = 'preview';
        this._swipeSuppressUntil = Date.now() + 450;
      }
      this._touchX = 0;
      this._swipeDx = 0;
    },

    ignoreNextClick() {
      return Date.now() < this._swipeSuppressUntil;
    },

    openMobilePreviewPlayer() {
      if (this.ignoreNextClick()) return true;
      if (!this.previewItem?.active || !window.matchMedia?.('(max-width: 760px)').matches) return false;
      const app = Alpine.store('app');
      if (this.previewItem?.item?.mediaKind === 'audiobook') {
        const needsSwitch = app?.activeTab !== 'books';
        if (needsSwitch) app?.showTab?.('books');
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:books-audiobook-open', {
          detail: { item: this.previewItem.item.bookItem || this.previewItem.item },
        })), needsSwitch ? 60 : 0);
        return true;
      }
      const needsSwitch = app?.activeTab !== 'music_cinema';
      if (needsSwitch) app?.showTab?.('music_cinema');
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:music-player-open')), needsSwitch ? 60 : 0);
      return true;
    },

    openPreviewPlayer() {
      if (this.ignoreNextClick()) return true;
      if (this.previewItem?.active && this.previewItem?.item?.mediaKind === 'audiobook') {
        return this.previewItem.openExpanded();
      }
      if (this.previewItem?.active) {
        const app = Alpine.store('app');
        const needsSwitch = app?.activeTab !== 'music_cinema';
        if (needsSwitch) app?.showTab?.('music_cinema');
        window.dispatchEvent(new CustomEvent('pimedia:music-player-open'));
        return true;
      }
      return this.openMobilePreviewPlayer();
    },

    async _poll() {
      if (!Alpine.store('app').authed || Alpine.store('app').offlineMode || document.hidden || this._pollInFlight) return;
      this._pollInFlight = true;
      try {
        const [jf, nav] = await Promise.allSettled([
          this.jellyfinHidden ? Promise.resolve({ sessions: [] }) : API.jellyfinNowPlaying(),
          API.naviNowPlaying(),
        ]);
        this.jfItem  = jf.status  === 'fulfilled' ? (jf.value.sessions?.[0]  ?? null) : this.jfItem;
        this.navItem = nav.status === 'fulfilled' ? (nav.value.items?.[0]    ?? null) : this.navItem;
      } catch { /* silent — display whatever was last known */ }
      finally { this._pollInFlight = false; }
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
  const swBootAt = Date.now();
  window.addEventListener('load', () => {
    const register = () => {
      const app = () => Alpine.store('app');
      const offerUpdate = worker => {
        app()?.markUpdateAvailable(worker);
        // A Home Screen app launched after the server was updated may still
        // have a waiting worker from the previous visit. Apply it while this
        // fresh launch is idle; an update found later stays user initiated.
        const standalone = window.matchMedia?.('(display-mode: standalone)')?.matches || navigator.standalone === true;
        if (!standalone || window.webkit?.messageHandlers?.atriumServerSettings ||
            Date.now() - swBootAt > 15000 || document.hidden ||
            Alpine.store('previewPlayer')?.active || Alpine.store('jam')?.session) return;
        const key = `hl_sw_cold_update_${window.PIMEDIA_ASSET_VERSION || 'unknown'}`;
        try {
          if (sessionStorage.getItem(key) === '1') return;
          sessionStorage.setItem(key, '1');
        } catch { return; }
        app()?.reloadForUpdate();
      };
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!hadController || !app()?._reloadingForUpdate) return;
        const version = String(window.PIMEDIA_ASSET_VERSION || 'unknown');
        const key = `hl_sw_controller_reload_${version}`;
        try {
          if (sessionStorage.getItem(key) === '1') return;
          sessionStorage.setItem(key, '1');
        } catch {}
        window.location.reload();
      });
      navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then(reg => {
        const markWaiting = () => {
          if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
        };
        markWaiting();
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              offerUpdate(worker);
            }
          });
        });
        reg.update?.();
      }).catch(() => {
        // Install support is optional; the app should keep working without it.
      });
    };
    window.setTimeout(() => {
      if ('requestIdleCallback' in window) window.requestIdleCallback(register, { timeout: 1800 });
      else register();
    }, 2200);
  });
}

window.PiMediaLists = {
  async ensureDefault(ctx, kind, defaultName) {
    if (!ctx.lists?.length && typeof ctx._loadLists === 'function') await ctx._loadLists();
    if (!ctx.lists?.length) {
      const created = typeof ctx.createDefaultList === 'function'
        ? await ctx.createDefaultList()
        : (await API.userListCreate(kind, defaultName)).list;
      ctx.lists = [created, ...(ctx.lists || []).filter(l => l.id !== created.id)];
    }
    return ctx.lists?.[0] || null;
  },

  sync(ctx, list) {
    if (!list) return;
    ctx.lists = (ctx.lists || []).map(l => l.id === list.id ? list : l);
    if (!ctx.lists.some(l => l.id === list.id)) ctx.lists.unshift(list);
  },

  async add(ctx, kind, item, options = {}) {
    const list = await this.ensureDefault(ctx, kind, options.defaultName || 'Saved');
    const listId = options.listId || list?.id;
    if (!listId) return null;
    const data = await API.userListAdd(kind, listId, item, options.listName || '');
    this.sync(ctx, data.list);
    Alpine.store('app').toast(options.toast || 'Added to list', 'ok');
    return data.list;
  },
};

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
