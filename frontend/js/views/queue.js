function queueView() {
  return {
    filterType: 'all',
    filterStatus: 'all',
    filterText: '',
    nowPlayingJf: [],
    nowPlayingNavi: [],
    previewOpenKey: '',
    previewAudioUrl: '',
    previewLoading: false,
    previewPlaying: false,
    previewTime: 0,
    previewDuration: 0,
    _previewAudioEl: null,
    _audioCtx: null,
    _analyser: null,
    _vizSource: null,
    _vizSourceEl: null,
    _vizRaf: 0,
    _busy: {},
    stuckItems: [],
    stuckLoading: false,
    detailsOpen: false,
    archiveOpen: false,
    profilesOpen: false,
    recoveryOpen: false,
    eventLogOpen: false,
    adminMaintenanceOpen: false,
    diagnosticsOpen: false,
    queueEvents: [],
    queueEventsLoading: false,
    adminMaintenanceLoading: false,
    diagnostics: {},
    lastFullCheckAt: 0,
    recoverySettings: {
      enabled: false,
      interval_minutes: 10,
      cooldown_minutes: 20,
      reconnect_missing: true,
      resume_stalled: true,
      recheck_completed: true,
      cleanup_moved: true,
    },
    recoveryResult: null,
    dcOpen: {},
    musicRepairOpenId: '',
    musicRepairInfo: null,
    musicRepairTitle: '',
    // Per-section collapse state (music queue groups). Persisted to
    // localStorage so the user's choice survives page reloads.
    mqCollapsed: {
      processing: false,
      queued: false,
      failed: false,
      history: true,
    },
    tqCollapsed: {
      active: false,
      ready: false,
      moved: true,
      failed: false,
      archived: true,
    },
    uqCollapsed: {
      action: false,
      downloading: false,
      review: false,
      history: true,
    },
    _torrentOpen: {},
    _livePollTimer: null,
    _livePollBusy: false,
    _queueTabBound: false,
    musicCancelConfirmOpen: false,
    musicCancelConfirmItem: null,

    async lazyInit() {
      try {
        const saved = localStorage.getItem('hl_mq_collapsed');
        if (saved) this.mqCollapsed = { ...this.mqCollapsed, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      try {
        const saved = localStorage.getItem('hl_tq_collapsed');
        if (saved) this.tqCollapsed = { ...this.tqCollapsed, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      try {
        const saved = localStorage.getItem('hl_uq_collapsed');
        if (saved) this.uqCollapsed = { ...this.uqCollapsed, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      try {
        const saved = localStorage.getItem('hl_queue_recovery');
        if (saved) this.recoverySettings = { ...this.recoverySettings, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      await Alpine.store('queue').poll();
      Alpine.store('queue').loadTorrentExtras?.();
      this.loadRecoverySettings();
      this.loadQueueEvents();
      await this.loadStuckItems();
      await this._loadNowPlaying();
      this.refreshDiagnostics();
      if (!this._queueFocusBound) {
        this._queueFocusBound = true;
        window.addEventListener('pimedia:queue-focus', (event) => this.focusQueue(event.detail || {}));
        window.addEventListener('pimedia:queue-updated', () => {
          this.loadStuckItems();
          this.refreshDiagnostics();
        });
      }
      if (!this._queueTabBound) {
        this._queueTabBound = true;
        window.addEventListener('app-tab-change', event => {
          if (event.detail === 'queue') this.startLiveQueuePoll();
          else this.stopLiveQueuePoll();
        });
      }
      this.startLiveQueuePoll();
    },

    startLiveQueuePoll() {
      this.stopLiveQueuePoll();
      if (Alpine.store('app')?.activeTab !== 'queue') return;
      this._livePollTimer = setInterval(() => this.pollLiveQueue(), 3000);
    },

    stopLiveQueuePoll() {
      if (this._livePollTimer) clearInterval(this._livePollTimer);
      this._livePollTimer = null;
    },

    async pollLiveQueue() {
      if (this._livePollBusy || document.hidden || Alpine.store('app')?.activeTab !== 'queue') return;
      this._livePollBusy = true;
      try {
        await Alpine.store('queue').poll();
      } finally {
        this._livePollBusy = false;
      }
    },

    refreshDiagnostics() {
      const app = Alpine.store('app') || {};
      const controller = navigator.serviceWorker?.controller;
      const standalone = Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone);
      this.diagnostics = {
        assetVersion: window.PIMEDIA_ASSET_VERSION || '',
        standalone,
        online: navigator.onLine,
        serviceWorker: controller ? 'controlled' : ('serviceWorker' in navigator ? 'readying' : 'unsupported'),
        realtime: app.realtimeState || 'idle',
        notifications: app.notificationPermission || 'unknown',
        activeDownloads: this.queueStats.active,
        needsAction: this.queueStats.needsAction,
        stuck: this.queueStats.stuck,
        lastFullCheckAt: this.lastFullCheckAt,
      };
    },

    diagnosticsRows() {
      const d = this.diagnostics || {};
      return [
        ['App version', d.assetVersion],
        ['PWA mode', d.standalone ? 'Installed app' : 'Browser tab'],
        ['Service worker', d.serviceWorker],
        ['Network', d.online ? 'Online' : 'Offline'],
        ['Realtime', d.realtime],
        ['Notifications', d.notifications],
        ['Queue state', `${d.activeDownloads || 0} active · ${d.needsAction || 0} need action · ${d.stuck || 0} stuck`],
        ['Last full check', d.lastFullCheckAt ? fmtDate(d.lastFullCheckAt / 1000) : 'Not run this session'],
      ].filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '');
    },

    async copyQueueDiagnostics() {
      this.refreshDiagnostics();
      const payload = {
        diagnostics: this.diagnostics,
        torrentHealth: this.torrentHealth,
        queueStats: this.queueStats,
        recoverySettings: this.recoverySettings,
        recoveryResult: this.recoveryResult,
      };
      const text = JSON.stringify(payload, null, 2);
      try {
        await navigator.clipboard?.writeText(text);
        Alpine.store('app').toast('Diagnostics copied', 'ok');
      } catch {
        Alpine.store('app').toast(text, 'info', 9000);
      }
    },

    async resetPwaCache() {
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map(key => caches.delete(key)));
        }
        const regs = await navigator.serviceWorker?.getRegistrations?.();
        if (regs?.length) await Promise.all(regs.map(reg => reg.update?.()));
        Alpine.store('app').toast('PWA cache cleared', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not clear cache', 'bad');
      }
    },

    async runFullCheck() {
      const key = 'queue-full-check';
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await this.refreshQueueAndActivity();
        await this.refreshQueueExtras();
        await Promise.allSettled([
          this.loadStuckItems(),
          this.loadQueueEvents(),
          this._loadNowPlaying(),
        ]);
        this.lastFullCheckAt = Date.now();
        this.refreshDiagnostics();
        Alpine.store('app').toast('Queue checked', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Full check failed', 'bad');
      } finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async loadStuckItems() {
      this.stuckLoading = true;
      try {
        const data = await API.activityStuckItems();
        this.stuckItems = data.items || [];
      } catch {
        this.stuckItems = [];
      } finally {
        this.stuckLoading = false;
      }
    },

    openStuckItem(item) {
      const target = item?.target || {};
      this.focusQueue(target);
      const id = String(target.id || '').trim();
      if (target.type === 'torrent' && id) {
        const match = this.torrentItems.find(row => String(row.id) === id);
        if (match) {
          this.$nextTick(() => this.openTorrentSheet(match));
          return;
        }
      }
      if (target.type === 'music' && target.text) {
        const needle = String(target.text || '').toLowerCase();
        const match = this.musicItems.find(row => [row.title, row.url, row.request_id].filter(Boolean).join(' ').toLowerCase().includes(needle));
        if (match) this.$nextTick(() => this.openMusicSheet(match));
      }
    },

    focusQueue(detail = {}) {
      const type = String(detail.type || 'all').toLowerCase();
      const status = String(detail.status || 'all').toLowerCase();
      if (['all', 'torrent', 'books', 'audiobooks', 'music', 'video'].includes(type)) this.filterType = type;
      if (['all', 'active', 'review', 'done', 'failed', 'archived', 'waiting-library', 'mine', 'shared'].includes(status)) this.filterStatus = status;
      if (detail.text) this.filterText = String(detail.text || '').slice(0, 80);
      Alpine.store('app').guide('Queue filtered', 'Only the relevant queue items are shown. Review or repair the highlighted section.');
      Alpine.store('app').focusHelperTarget('#queueFilterBar');
    },

    openLibraryRepair() {
      Alpine.store('app').pendingSettingsSection = 'library';
      Alpine.store('app').showTab('settings');
      Alpine.store('app').guide('Search library songs', 'Use Navidrome Library Repair to find the imported song and refresh metadata or artwork.');
    },

    toggleMqSection(name) {
      this.mqCollapsed = { ...this.mqCollapsed, [name]: !this.mqCollapsed[name] };
      try { localStorage.setItem('hl_mq_collapsed', JSON.stringify(this.mqCollapsed)); } catch {}
    },
    toggleTqSection(name) {
      this.tqCollapsed = { ...this.tqCollapsed, [name]: !this.tqCollapsed[name] };
      try { localStorage.setItem('hl_tq_collapsed', JSON.stringify(this.tqCollapsed)); } catch {}
    },
    toggleUqSection(name) {
      this.uqCollapsed = { ...this.uqCollapsed, [name]: !this.uqCollapsed[name] };
      try { localStorage.setItem('hl_uq_collapsed', JSON.stringify(this.uqCollapsed)); } catch {}
    },

    async _loadNowPlaying() {
      try {
        const [jf, navi] = await Promise.allSettled([
          API.jellyfinNowPlaying(),
          API.naviNowPlaying(),
        ]);
        this.nowPlayingJf = jf.status === 'fulfilled' ? (jf.value.sessions || []) : [];
        this.nowPlayingNavi = navi.status === 'fulfilled' ? (navi.value.items || []) : [];
      } catch { /* ignore */ }
    },

    get torrentItems() {
      return Alpine.store('queue').torrentItems || [];
    },
    get archivedTorrentItems() {
      return Alpine.store('queue').archivedTorrentItems || [];
    },
    get musicItems() {
      return Alpine.store('queue').musicItems;
    },
    get archivedMusicItems() {
      return this.musicItems.filter(i => i.archived);
    },
    get ytItems() {
      return Alpine.store('queue').ytItems;
    },
    get torrentHealth() {
      return Alpine.store('queue').torrentHealth || {};
    },
    get torrentProfiles() {
      return Alpine.store('queue').torrentProfiles || [];
    },
    get torrentArchiveSummary() {
      return Alpine.store('queue').torrentArchiveSummary || { count: 0, by_category: {}, items: [] };
    },
    get queueStats() {
      const rows = this.unifiedItems;
      return {
        needsAction: rows.filter(i => i.phase === 'attention').length,
        active: rows.filter(i => i.phase === 'active' || i.phase === 'queued').length,
        review: rows.filter(i => i.phase === 'review').length,
        history: rows.filter(i => i.phase === 'recent' || i.phase === 'idle').length,
        archived: this.archivedTorrentItems.length + this.archivedMusicItems.length,
        recent: rows.filter(i => i.phase === 'recent').length,
        stuck: this.stuckItems.length,
      };
    },
    get unifiedItems() {
      const rows = []
        .concat(this.filteredTorrent.map(item => this._unifiedTorrent(item)))
        .concat(this.filteredMusic.map(item => this._unifiedMusic(item)))
        .concat(this.filteredYt.map(item => this._unifiedVideo(item)))
        .filter(Boolean);
      const priority = { attention: 0, review: 1, active: 2, queued: 3, recent: 4, idle: 5 };
      return rows.sort((a, b) => {
        const byPhase = (priority[a.phase] ?? 9) - (priority[b.phase] ?? 9);
        if (byPhase) return byPhase;
        return Number(b.ts || 0) - Number(a.ts || 0);
      });
    },
    get unifiedVisibleItems() {
      return this.unifiedItems.slice(0, 10);
    },
    get unifiedHiddenCount() {
      return Math.max(0, this.unifiedItems.length - this.unifiedVisibleItems.length);
    },
    // ── Library-kit Downloads page (desktop) ──────────────────────────────
    // Counts for the status tabs ignore the active status filter so every tab
    // keeps showing its own total.
    get lkCounts() {
      const rows = []
        .concat(this.torrentItems.map(item => this._unifiedTorrent(item)))
        .concat(this.musicItems.map(item => this._unifiedMusic(item)))
        .concat(this.ytItems.map(item => this._unifiedVideo(item)))
        .filter(Boolean);
      return {
        active: rows.filter(i => i.phase === 'active' || i.phase === 'queued').length,
        review: rows.filter(i => i.phase === 'review').length,
        failed: rows.filter(i => i.phase === 'attention').length,
      };
    },
    // Display order on the page: things that need you first.
    lkSections: [['action', 'Needs you'], ['review', 'Ready to review'], ['downloading', 'Downloading'], ['history', 'Earlier']],
    lkSelKey: '',
    get lkSelected() {
      return this.unifiedItems.find(row => row.key === this.lkSelKey) || null;
    },
    lkTone(row) {
      if (row?.phase === 'attention' || row?.tone === 'bad') return 'red';
      if (row?.phase === 'review') return 'orange';
      if (row?.phase === 'active' || row?.phase === 'queued') return row?.type === 'music' ? 'purple' : 'blue';
      return 'green';
    },
    // Cover art for a Downloads row: TMDB poster for movies/TV, album cover
    // for songs, thumbnail for videos, catalogue cover for books. Served by
    // /api/v1/downloads/cover, which answers within ~1.5 s (PR #98 rule) and
    // lets torrent art retry if the first request is still warming the cache.
    lkArtBad: {},
    lkArt(row) {
      const item = row?.item || {};
      let url = '';
      if (row?.type === 'torrent' && item.id) url = API.downloadCoverUrl({ kind: 'torrent', id: item.id });
      else if (row?.type === 'music') url = API.downloadCoverUrl({
        kind: 'music', id: ['DONE', 'IMPORTED'].includes(row.status) ? item.request_id || item.id : '',
        title: item.track || item.title || item.requested_name || '', artist: item.artist || '', url: item.url || item.sourceUrl || '',
      });
      else if (row?.type === 'video' && /youtu/i.test(item.url || '')) url = API.downloadCoverUrl({ kind: 'video', url: item.url });
      return url && !this.lkArtBad[url] ? url : '';
    },
    lkArtShape(row) {
      if (row?.type !== 'torrent') return 'sq';
      const cat = String(row?.item?.category || '').toLowerCase();
      return /audio/.test(cat) ? 'sq' : /book/.test(cat) ? 'b' : 'p';
    },
    lkArtFail(img) {
      if (API.retryDownloadCover(img)) return;
      const url = img.dataset.coverSource || img.getAttribute('src');
      if (url) this.lkArtBad = { ...this.lkArtBad, [url]: 1 };
    },
    lkIcon(row) {
      const paths = {
        music: '<path d="M9 18V5l11-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>',
        video: '<rect x="3" y="5" width="18" height="13" rx="2.5"/><path d="M10 9.5v5l4.5-2.5z"/>',
        review: '<path d="M20 6 9 17l-5-5"/>',
        attention: '<path d="M18 6 6 18M6 6l12 12"/>',
        down: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
      };
      const key = row?.phase === 'attention' ? 'attention' : row?.phase === 'review' ? 'review' : (row?.type === 'music' || row?.type === 'video') ? row.type : 'down';
      return `<svg viewBox="0 0 24 24">${paths[key]}</svg>`;
    },
    // Pause / resume for torrents that are still downloading.
    lkIsPaused(row) {
      const item = row?.item || {};
      if (row?.type === 'music') return !item.archived && String(item.status || '').toUpperCase() === 'PAUSED';
      return row?.type === 'torrent' && !item.archived && String(item.ui_state || '').toLowerCase() === 'paused';
    },
    // Busy key shared by the row and inspector Pause buttons.
    lkPauseKey(row) {
      const item = row?.item || {};
      return row?.type === 'music' ? `music-pause:${item.request_id || item.id}` : `torrent-pause:${item.id}`;
    },
    lkCanPause(row) {
      const item = row?.item || {};
      if (row?.type === 'music') {
        return !!(item.request_id || item.id) && !item.archived && ['QUEUED', 'PROCESSING'].includes(String(item.status || '').toUpperCase());
      }
      if (row?.type !== 'torrent' || !item.id || item.archived) return false;
      if (this.lkIsPaused(row)) return false;
      const status = String(item.status || '').toLowerCase();
      return this.torrentGroup(item) === 'active'
        && ['queued', 'downloading', 'stalled', 'stopped'].includes(status)
        && Number(item.progress || 0) < 100
        && item.transmission_id !== null && item.transmission_id !== undefined;
    },
    lkPauseIcon(row) {
      return this.lkIsPaused(row)
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5v14M15 5v14"/></svg>';
    },
    async lkTogglePause(row) {
      const item = row?.item || {};
      if (row?.type === 'music') return this.toggleMusicPause(row);
      if (!item.id) return;
      if (this.lkIsPaused(row)) return this.resumeTorrent(item.id);
      if (this.lkCanPause(row)) return this.pauseTorrent(item.id);
    },
    async toggleMusicPause(row) {
      const item = row?.item || {};
      const id = item.request_id || item.id;
      const key = this.lkPauseKey(row);
      if (!id || this._busy[key]) return;
      const paused = this.lkIsPaused(row);
      if (!paused && !this.lkCanPause(row)) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        if (paused) await API.musicResume(id);
        else await API.musicPause(id);
        Alpine.store('app').toast(paused ? 'Download resumed' : 'Download paused', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message || (paused ? 'Could not resume it' : 'Could not pause it'), 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },
    async pauseTorrent(id) {
      const key = `torrent-pause:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentPause(id);
        if (result?.item?.id) this._upsertTorrentItem(result.item);
        Alpine.store('app').toast('Download paused', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message || 'Could not pause it', 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },
    async resumeTorrent(id) {
      const key = `torrent-pause:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentResume(id);
        if (result?.item?.id) this._upsertTorrentItem(result.item);
        Alpine.store('app').toast('Download resumed', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message || 'Could not resume it', 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },
    // Failed or cancelled rows can be cleared from the list, and paused or
    // still-downloading torrents can be deleted (the cross icon, the row's x
    // button and the inspector's Remove/Delete all land here).
    lkIsUnfinished(row) {
      return (row?.type === 'torrent' || row?.type === 'music') && (row.phase === 'active' || row.phase === 'queued');
    },
    lkCanRemove(row) {
      const item = row?.item || {};
      if (!row || item.archived) return false;
      if (row.type === 'torrent') {
        const status = String(item.status || item.lifecycle_status || '').toLowerCase();
        if (!item.id) return false;
        return this.lkIsUnfinished(row) || this.torrentGroup(item) === 'failed' || ['failed', 'cancelled', 'canceled', 'removed'].includes(status);
      }
      if (row.type === 'music') return !!(item.request_id || item.id) && ['FAILED', 'RETRY_LATER', 'QUEUED', 'PROCESSING', 'PAUSED'].includes(String(item.status || '').toUpperCase());
      return false;
    },
    async lkRemove(row) {
      if (!this.lkCanRemove(row)) return;
      const item = row.item || {};
      const unfinished = this.lkIsUnfinished(row);
      const cancelled = String(item.status || '').toLowerCase() === 'cancelled' || /cancel/i.test(String(item.message || ''));
      const what = cancelled ? 'cancelled download' : 'failed download';
      const ok = await Alpine.store('app').confirm(unfinished ? {
        title: `Delete ${row.title || 'this download'}?`,
        message: row.type === 'music'
          ? `This stops the download and it won't be added to Music. Songs already in your library stay there.`
          : `This stops the download and deletes what has downloaded so far. Anything already in your library stays there.`,
        confirmLabel: 'Delete',
        tone: 'danger',
      } : {
        title: `Remove ${row.title || 'this download'}?`,
        message: `This ${what} leaves Downloads. Anything already in your library stays there.`,
        confirmLabel: 'Remove',
        tone: 'danger',
      });
      if (!ok) return;
      const key = `lk-remove:${row.key}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        if (row.type === 'torrent') await API.torrentDelete(item.id);
        else await API.musicCancel(item.request_id || item.id);
        if (this.lkSelKey === row.key) this.lkSelKey = '';
        Alpine.store('app').toast(unfinished ? 'Download deleted' : 'Removed from Downloads', 'ok');
        await this.refreshQueueAndActivity();
        Alpine.store('app')._loadActivityAlerts?.(true);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not remove it', 'bad');
      } finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },
    // "PROCESSING" / "ready" → "Processing" / "Ready"
    lkStatus(row) {
      const text = String(row?.statusLabel || '').replace(/_/g, ' ').toLowerCase();
      return text ? text[0].toUpperCase() + text.slice(1) : '';
    },
    // Media type, subtitle and message without repeats ("Music · Music").
    lkSub(row) {
      const seen = new Set();
      return [this.unifiedMediaLabel(row), row?.sub, row?.message].filter(part => {
        const key = String(part || '').trim().toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).join(' · ');
    },
    lkSummary() {
      const c = this.lkCounts;
      const parts = [];
      if (c.active) parts.push(`${c.active} downloading`);
      if (c.review) parts.push(`${c.review} to review`);
      if (c.failed) parts.push(`${c.failed} need you`);
      const free = this.torrentHealth?.storage?.free_gb;
      if (free != null) parts.push(`${free} GB free`);
      return parts.join(' · ') || 'Nothing moving right now';
    },

    get groupedUnified() {
      const buckets = { action: [], downloading: [], review: [], history: [] };
      for (const item of this.unifiedItems) {
        if (item.phase === 'attention') buckets.action.push(item);
        else if (item.phase === 'review') buckets.review.push(item);
        else if (item.phase === 'active' || item.phase === 'queued') buckets.downloading.push(item);
        else buckets.history.push(item);
      }
      return buckets;
    },
    unifiedSectionTitle(name) {
      return {
        action: 'Needs Action',
        downloading: 'Downloading',
        review: 'Ready to Review',
        history: 'Completed / Archived',
      }[name] || name;
    },
    unifiedSectionClass(name) {
      return {
        action: 'mqGroup--failed',
        downloading: 'mqGroup--processing',
        review: 'mqGroup--queued',
        history: 'mqGroup--history',
      }[name] || 'mqGroup--queued';
    },
    setDownloadCenterSection(section) {
      const filter = {
        action: 'failed',
        downloading: 'active',
        review: 'review',
        history: 'done',
        archived: 'archived',
      }[section] || 'all';
      const visibleSection = section === 'archived' ? 'history' : section;
      this.filterStatus = filter;
      this.uqCollapsed = {
        ...this.uqCollapsed,
        [visibleSection]: false,
      };
      try { localStorage.setItem('hl_uq_collapsed', JSON.stringify(this.uqCollapsed)); } catch {}
    },
    queueNotificationLabel() {
      const app = Alpine.store('app');
      if (app.notificationPermission === 'unsupported') return 'Notifications Unavailable';
      if (app.browserNotifications && app.notificationPermission === 'granted') return 'Notifications On';
      if (app.notificationPermission === 'denied') return 'Notifications Blocked';
      return 'Enable Notifications';
    },
    healthToneClass(tone) {
      return {
        bad: 'queueHealthCard--bad',
        warn: 'queueHealthCard--warn',
        ok: 'queueHealthCard--ok',
      }[String(tone || '').toLowerCase()] || 'queueHealthCard--idle';
    },
    healthCount(label) {
      return Number(this.torrentHealth?.counts?.[label] || 0);
    },
    openHealthAction(action) {
      if (!action?.status) return;
      this.filterType = 'torrent';
      this.filterStatus = action.status;
      if (action.status === 'archived') this.archiveOpen = true;
      this.detailsOpen = true;
    },
    refreshQueueExtras() {
      return Alpine.store('queue').loadTorrentExtras?.();
    },
    saveRecoverySettings() {
      try { localStorage.setItem('hl_queue_recovery', JSON.stringify(this.recoverySettings)); } catch {}
    },
    async loadRecoverySettings() {
      try {
        const data = await API.torrentRecoverySettings();
        this.recoverySettings = { ...this.recoverySettings, ...data };
        this.saveRecoverySettings();
      } catch { /* local fallback is fine */ }
    },
    async persistRecoverySettings() {
      this.saveRecoverySettings();
      try {
        this.recoverySettings = { ...this.recoverySettings, ...(await API.torrentRecoverySettingsSave(this.recoverySettings)) };
        Alpine.store('app').toast('Recovery rules saved', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },
    recoveryOptionLabel(key) {
      return {
        enabled: 'Run safe recovery automatically',
        reconnect_missing: 'Reconnect missing Transmission rows',
        resume_stalled: 'Auto-resume stalled downloads once',
        recheck_completed: 'Recheck completed downloads with missing files',
        cleanup_moved: 'Clean moved Transmission records',
      }[key] || key;
    },
    async recoverQueue() {
      const key = 'queue-recover';
      if (this._busy[key]) return;
      this.saveRecoverySettings();
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentRecover(this.recoverySettings);
        this.recoveryResult = result;
        const c = result?.counts || {};
        Alpine.store('app').toast(`Recovery: ${c.fixed || 0} fixed, ${c.attempted || 0} attempted, ${c.skipped || 0} skipped`, (c.failed || 0) ? 'warn' : 'ok', 5200);
        await this.refreshQueueAndActivity();
        await this.refreshQueueExtras();
        await this.loadQueueEvents();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },
    async loadQueueEvents() {
      this.queueEventsLoading = true;
      try {
        const data = await API.torrentEvents(160);
        this.queueEvents = data.items || [];
      } catch {
        this.queueEvents = [];
      } finally {
        this.queueEventsLoading = false;
      }
    },
    async runQueueMaintenance(action) {
      if (!Alpine.store('app').isAdmin || this.adminMaintenanceLoading) return;
      this.adminMaintenanceLoading = true;
      try {
        const result = await API.activityMaintenanceRun(action);
        Alpine.store('app').toast(result.message || 'Maintenance started', 'ok');
        await this.refreshQueueAndActivity();
        await this.refreshQueueExtras();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.adminMaintenanceLoading = false; }
    },
    async toggleQueueNotifications() {
      const app = Alpine.store('app');
      if (!app?.setBrowserNotificationsPreference) return;
      const enabled = !(app.browserNotifications && app.notificationPermission === 'granted');
      const ok = await app.setBrowserNotificationsPreference(enabled);
      if (ok) {
        app.toast('Queue notifications enabled', 'ok');
        app.showBrowserNotification('Atrium notifications enabled', 'Downloads will alert you when they finish or need review.', { tag: 'pimedia-notifications-enabled', url: '/?tab=queue' });
      }
    },

    get filteredTorrent() {
      const source = this.filterStatus === 'archived' ? this.archivedTorrentItems : this.torrentItems;
      return this._filter(source, 'torrent');
    },
    get groupedTorrent() {
      const buckets = { active: [], ready: [], moved: [], failed: [], archived: [] };
      for (const item of this.filteredTorrent) {
        const group = this.torrentGroup(item);
        if (buckets[group]) buckets[group].push(item);
        else buckets.active.push(item);
      }
      return buckets;
    },
    get filteredMusic() {
      return this._filter(this.musicItems, 'music');
    },

    // Group music items by lifecycle state for the redesigned queue card.
    // Buckets are: processing → queued → failed → history.
    get groupedMusic() {
      const buckets = { processing: [], queued: [], failed: [], history: [] };
      for (const item of this.filteredMusic) {
        const s = (item.status || '').toUpperCase();
        if (s === 'PROCESSING') buckets.processing.push(item);
        else if (s === 'QUEUED') buckets.queued.push(item);
        else if (s === 'FAILED' || s === 'RETRY_LATER') buckets.failed.push(item);
        else buckets.history.push(item);
      }
      return buckets;
    },

    get musicSummary() {
      const all = this.musicItems.filter(i => !i.archived);
      const has = (...statuses) => all.filter(i => statuses.includes((i.status || '').toUpperCase()));
      return {
        active: has('PROCESSING').length,
        queued: has('QUEUED').length,
        done:   has('DONE', 'IMPORTED').length,
        failed: has('FAILED', 'RETRY_LATER').length,
        total:  all.length,
      };
    },
    get torrentSummary() {
      const all = this.torrentItems;
      const inGroup = (name) => all.filter(i => this.torrentGroup(i) === name).length;
      return {
        active: inGroup('active'),
        ready: inGroup('ready'),
        done: inGroup('moved'),
        failed: inGroup('failed'),
        archived: this.archivedTorrentItems.length,
        total: all.length + this.archivedTorrentItems.length,
      };
    },

    musicCancelable(status) {
      const s = (status || '').toUpperCase();
      return s === 'QUEUED' || s === 'FAILED' || s === 'RETRY_LATER' || s === 'DONE' || s === 'IMPORTED';
    },
    musicRetryable(status) {
      const s = (status || '').toUpperCase();
      return s === 'FAILED' || s === 'RETRY_LATER';
    },
    torrentGroup(item) {
      return Alpine.store('queue').torrentGroup(item);
    },
    torrentSectionTitle(name) {
      return {
        active: 'Active / Downloading',
        ready: 'Ready for Review',
        moved: 'Done / Moved',
        failed: 'Failed',
        archived: 'Archived',
      }[name] || name;
    },
    torrentSectionEmpty(name) {
      return {
        active: 'No queued or active torrent downloads.',
        ready: 'No completed torrents are waiting for review.',
        moved: 'No moved torrent history yet.',
        failed: 'No failed torrent items.',
        archived: 'No archived torrent history.',
      }[name] || 'No torrent items.';
    },
    torrentSectionClass(name) {
      return {
        active: 'mqGroup--processing',
        ready: 'mqGroup--queued',
        moved: 'mqGroup--history',
        failed: 'mqGroup--failed',
        archived: 'mqGroup--history',
      }[name] || 'mqGroup--queued';
    },
    torrentRowClass(item) {
      const group = this.torrentGroup(item);
      if (group === 'failed') return 'mqRow--failed';
      if (group === 'moved' || group === 'archived') return 'mqRow--history';
      if (group === 'active') return 'mqRow--active';
      return '';
    },
    torrentArtClass(item) {
      const group = this.torrentGroup(item);
      if (group === 'failed') return 'mqRowArt--failed';
      if (group === 'moved' || group === 'ready' || group === 'archived') return 'mqRowArt--history';
      if (group === 'active') return 'mqRowArt--active';
      return '';
    },
    torrentSubLine(item) {
      const parts = [];
      const badge = this.torrentBadge(item);
      if (badge) parts.push(badge);
      if (item.archived_at) parts.push(`archived ${this.fmtMusicWhen(item.archived_at)}`);
      else if (item.moved_at) parts.push(`moved ${this.fmtMusicWhen(item.moved_at)}`);
      else if (item.completed_at) parts.push(`completed ${this.fmtMusicWhen(item.completed_at)}`);
      else if (item.created_at) parts.push(`created ${this.fmtMusicWhen(item.created_at)}`);
      return parts.join(' · ');
    },
    torrentBadge(item) {
      const parts = [];
      if (item.category) parts.push(item.category);
      if (item.source && item.source !== item.category) parts.push(item.source);
      return parts.slice(0, 2).join(' · ');
    },
    torrentStatusLabel(item) {
      if (item.archived) return 'archived';
      const importing = Alpine.store('queue').torrentImportProgress(item);
      if (importing) return importing.label;
      if (item.ui_state_label) return item.ui_state_label;
      const s = (item.status || '').toLowerCase();
      return {
        finalising: 'finalising',
        staging_missing: 'files missing',
        ready: 'ready',
        ready_for_review: 'ready',
        moved: 'moved',
        completed: 'moved',
        done: 'moved',
      }[s] || (item.status || '');
    },
    torrentShowProgress(item) {
      const s = (item.status || '').toLowerCase();
      const state = String(item.ui_state || '').toLowerCase();
      return (state === 'active' || ['queued','downloading','finalising'].includes(s)) &&
        item.progress !== undefined && item.progress !== null && Number(item.progress) > 0 && Number(item.progress) < 100;
    },
    torrentStatusLine(item) {
      const s = (item.status || '').toLowerCase();
      if (item.archived) return 'Archived history · restore to show in Download Center';
      const importing = Alpine.store('queue').torrentImportProgress(item);
      if (importing) return importing.message;
      if (item.review_reason) return item.review_reason;
      if (item.audiobookshelf_scan_warning) return item.audiobookshelf_scan_warning;
      if (item.status_message) return item.status_message;
      if (s === 'downloading' || s === 'queued') return this.torrentTransferLabel(item);
      if (s === 'finalising') return 'Download complete · checking files';
      if (['ready','ready_for_review'].includes(s)) {
        const count = Array.isArray(item.payload_files) ? item.payload_files.length : 0;
        return count ? `Ready for review · ${count} file${count === 1 ? '' : 's'}` : 'Ready for review';
      }
      if (['moved','completed','done'].includes(s)) {
        if ((item.final_destination_path || '').includes('/Audiobooks')) return 'Moved to Audiobooks';
        if (item.final_destination_path) return 'Moved';
        return 'Done';
      }
      if (s === 'staging_missing') return 'Files unavailable · recheck available';
      if (s === 'moving') return 'Moving files';
      if (s === 'failed') return 'Failed';
      return '';
    },
    torrentTruthChips(item) {
      const chips = [];
      const pct = Number(item.progress);
      const status = String(item.status || '').toLowerCase();
      const state = String(item.transmission_state || item.ui_state || '').toLowerCase();
      if (Number.isFinite(pct)) chips.push(this.torrentProgressLabel(pct));
      if (item.downloaded_bytes || item.size_bytes) {
        chips.push(`${item.downloaded_bytes ? fmtBytes(item.downloaded_bytes) : '0 B'} / ${item.size_bytes ? fmtBytes(item.size_bytes) : 'unknown'}`);
      }
      if (item.rate_download_kib) chips.push(`${fmtBytes(item.rate_download_kib * 1024)}/s`);
      if (item.eta && !['0', 'done', 'unknown'].includes(String(item.eta).toLowerCase())) chips.push(`ETA ${item.eta}`);
      if (state && state !== status) chips.push(state);
      if (item.health_reason && item.health_level !== 'ok') chips.push(item.health_reason);
      return chips.slice(0, 5);
    },
    torrentTransferLabel(item) {
      const parts = [];
      const progress = Number(item.progress);
      if (Number.isFinite(progress) && progress > 0 && progress < 100) parts.push(this.torrentProgressLabel(progress));
      if (item.rate_download_kib) parts.push(`${fmtBytes((item.rate_download_kib || 0) * 1024)}/s`);
      const eta = String(item.eta || '').trim();
      if (eta && !['0', '0 seconds', '0 second', 'done', 'unknown'].includes(eta.toLowerCase())) parts.push(`${eta} remaining`);
      return parts.join(' · ');
    },
    torrentProgressLabel(value) {
      const progress = Math.max(0, Math.min(100, Number(value || 0)));
      if (progress > 99 && progress < 100) return `${Math.floor(progress * 10) / 10}%`;
      return `${Math.round(progress)}%`;
    },
    torrentCanScanAudiobookshelf(item) {
      const moved = ['moved','completed','done'].includes((item.status || '').toLowerCase());
      const isAudio = item.category === 'audiobooks' || (item.final_destination_path || '').includes('/Audiobooks');
      return moved && isAudio;
    },
    torrentCanRecheck(item) {
      const s = (item.status || '').toLowerCase();
      const action = String(item.primary_action || '').toLowerCase();
      if (['moved', 'completed', 'done', 'ready', 'ready_for_review'].includes(s)) return false;
      const progress = Number(item.progress || 0);
      return action === 'recheck' || ['staging_missing', 'finalising'].includes(s) || progress >= 100;
    },
    torrentCanResume(item) {
      const s = (item.status || '').toLowerCase();
      const action = String(item.primary_action || '').toLowerCase();
      const progress = Number(item.progress || 0);
      return action === 'resume' || (['paused', 'stopped', 'stalled'].includes(s) && progress < 100);
    },
    torrentRetryLabel(item) {
      if (this.torrentCanResume(item)) return 'Resume';
      if (this.torrentCanRecheck(item)) return 'Recheck';
      return 'Retry';
    },
    torrentRemoveLabel(item) {
      const status = String(item?.status || '').toLowerCase();
      if (item?.archived) return 'Archived';
      if (item?.history_entry || ['moved', 'completed', 'done'].includes(status)) return 'Archive';
      return 'Remove';
    },
    async refreshQueueAndActivity() {
      await Alpine.store('queue').poll();
      Alpine.store('app')._loadActivityAlerts?.(true);
      window.dispatchEvent(new CustomEvent('pimedia:activity-refresh'));
    },
    torrentDetailKey(item) {
      return item.id || item.info_hash || item.transmission_hash || item.title || '';
    },
    torrentDetailsOpen(item) {
      const key = this.torrentDetailKey(item);
      return !!(key && this._torrentOpen[key]);
    },
    toggleTorrentDetails(item) {
      const key = this.torrentDetailKey(item);
      if (!key) return;
      this._torrentOpen = { ...this._torrentOpen, [key]: !this._torrentOpen[key] };
    },
    torrentDetailRows(item) {
      const payload = Array.isArray(item.payload_files) ? item.payload_files.join(', ') : '';
      const rows = [
        ['Health', item.health_reason],
        ['Suggested fix', item.suggested_action_label],
        ['Visibility', item.visibility_label],
        ['Display title', item.display_title || item.original_title || item.title],
        ['Transmission name', item.transmission_name],
        ['Source', item.source],
        ['Category', item.category],
        ['Requested by', item.ownership_label || item.requested_by],
        ['Status', item.status],
        ['Display state', item.ui_state_label || item.ui_state],
        ['Progress', item.progress !== undefined && item.progress !== null ? this.torrentProgressLabel(item.progress) : ''],
        ['Size', item.size_bytes ? fmtBytes(item.size_bytes) : ''],
        ['Download speed', item.rate_download_kib ? `${fmtBytes(item.rate_download_kib * 1024)}/s` : ''],
        ['Upload speed', item.rate_upload_kib ? `${fmtBytes(item.rate_upload_kib * 1024)}/s` : ''],
        ['ETA', item.eta],
        ['Remaining', item.remaining_bytes ? fmtBytes(item.remaining_bytes) : ''],
        ['Archived', item.archived_at ? fmtDate(item.archived_at) : ''],
        ['Transmission cleanup', item.transmission_cleaned_at ? 'Done' : (item.transmission_cleanup_available ? 'Available' : '')],
        ['Library scan', item.library_scan_status ? [item.library_scan_status.label, item.library_scan_status.state, item.library_scan_status.detail].filter(Boolean).join(' · ') : ''],
        ['Profile', item.download_profile_label],
        ['Transmission ID', item.transmission_id],
        ['Info hash', item.info_hash || item.transmission_hash],
        ['Download directory', item.download_dir],
        ['Staging path', item.staging_dir],
        ['Detected payload', payload],
        ['Final destination', item.final_destination_path],
        ['Audiobookshelf scan', item.audiobookshelf_scan ? (item.audiobookshelf_scan.ok ? 'ok' : (item.audiobookshelf_scan.error || 'failed')) : ''],
        ['Created', item.created_at ? fmtDate(item.created_at) : ''],
        ['Completed', item.completed_at ? fmtDate(item.completed_at) : ''],
        ['Moved', item.moved_at ? fmtDate(item.moved_at) : ''],
        ['Diagnostic', item.audiobookshelf_scan_warning || item.diagnostic || item.error],
      ];
      return rows
        .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
        .map(([label, value]) => ({ label, value: String(value) }));
    },
    runTorrentSuggestedAction(item) {
      const action = String(item?.suggested_action || item?.primary_action || '').toLowerCase();
      if (!item) return;
      if (action === 'review') return this.openReview(item);
      if (action === 'cleanup_transmission') return this.cleanupTorrentTransmission(item.id);
      if (['retry', 'recheck', 'resume'].includes(action)) return this.retryTorrent(item.id);
      if (action === 'cancel') return this.cancelTorrent(item.id);
      if (action === 'scan_library' && this.torrentCanScanAudiobookshelf(item)) return this.scanAudiobookshelf(item.id);
      this.toggleTorrentDetails(item);
    },
    musicDismissLabel(status) {
      const s = (status || '').toUpperCase();
      return s === 'QUEUED' ? 'Cancel' : 'Archive';
    },

    fmtMusicWhen(ts) {
      if (!ts) return '';
      const now = Date.now() / 1000;
      const diff = Math.max(0, now - ts);
      if (diff < 60)        return `${Math.round(diff)}s ago`;
      if (diff < 3600)      return `${Math.round(diff / 60)}m ago`;
      if (diff < 86400)     return `${Math.round(diff / 3600)}h ago`;
      return `${Math.round(diff / 86400)}d ago`;
    },

    musicSubLine(item) {
      const parts = [];
      if (item.sourceFilename) parts.push(item.sourceFilename.slice(0, 64));
      else if (item.url) parts.push(item.url.replace(/^https?:\/\//, '').slice(0, 48));
      if (item.nav_user) parts.push(item.nav_user);
      const when = this.fmtMusicWhen(item.updated_at);
      if (when) parts.push(when);
      return parts.join(' · ');
    },
    musicTransferLabel(item) {
      const status = item.downloadStatus || '';
      if (!status) return '';
      const pct = item.downloadPercent;
      if (pct !== undefined && pct !== null && pct !== '') return `${status} ${Math.round(Number(pct))}%`;
      if (item.downloadBytes && item.downloadSize) return `${status} ${fmtBytes(item.downloadBytes)} / ${fmtBytes(item.downloadSize)}`;
      return status;
    },
    musicTruthChips(item) {
      const chips = [];
      const status = String(item.status || '').toUpperCase();
      if (status) chips.push(status);
      if (item.downloadPercent !== undefined && item.downloadPercent !== null && item.downloadPercent !== '') chips.push(`${Math.round(Number(item.downloadPercent))}%`);
      if (item.downloadBytes || item.downloadSize) chips.push(`${item.downloadBytes ? fmtBytes(item.downloadBytes) : '0 B'} / ${item.downloadSize ? fmtBytes(item.downloadSize) : 'unknown'}`);
      if (item.beetsStatus) chips.push(`beets ${item.beetsStatus}`);
      if (this.musicQualityWarning(item)) chips.push('repair suggested');
      return chips.slice(0, 5);
    },
    musicQualityWarning(item) {
      const text = `${item?.title || ''} ${item?.sourceFilename || ''} ${item?.requested_name || ''}`.toLowerCase();
      if (!text.trim()) return '';
      if (text.includes('._') || Number(item?.size || 0) === 4096) return 'Suspicious tiny metadata file. Use Repair to clean or remove it.';
      const terms = [' hq', 'hq!', 'lyrics', 'karaoke', 'nightcore', 'slowed', 'sped up', 'live', 'cover', 'reaction'];
      const hit = terms.find(term => text.includes(term));
      return hit ? `Filename may confuse metadata matching (${hit.trim()}). Use Repair with a clean Artist - Track title.` : '';
    },
    musicProviderLabel(item) {
      return item.providerDisplayName || item.provider || 'Music';
    },
    musicRepairDetailText() {
      const info = this.musicRepairInfo;
      if (!info) return 'Checking audio files...';
      if ((info.staging_files || []).length) return 'Staged audio found';
      if ((info.library_files || []).length) return 'Imported audio found';
      return 'No repairable audio found';
    },
    musicRepairRunLabel() {
      const info = this.musicRepairInfo;
      if ((info?.staging_files || []).length) return 'Rerun beets';
      if ((info?.library_files || []).length) return 'Refresh metadata/artwork';
      return 'Repair unavailable';
    },
    musicPreviewSrc(item) {
      const id = item.request_id || item.id;
      return id ? API.musicPreviewUrl(id) : '';
    },
    musicPreviewKey(item) {
      return item.request_id || item.id || '';
    },
    isMusicPreviewOpen(item) {
      const key = this.musicPreviewKey(item);
      return !!(key && Alpine.store('previewPlayer')?.openKey === key);
    },
    previewState(item) {
      if (!this.isMusicPreviewOpen(item)) return 'idle';
      const player = Alpine.store('previewPlayer');
      if (player?.loading) return 'loading';
      return player?.playing ? 'playing' : 'paused';
    },
    musicPreviewStatusText(item) {
      const state = this.previewState(item);
      if (state === 'loading') return 'Loading preview';
      if (state === 'playing') return 'Preview playing';
      if (state === 'paused') return 'Preview paused';
      return item.previewAvailable ? 'Preview available' : '';
    },
    musicPreviewClock() {
      const player = Alpine.store('previewPlayer');
      const elapsed = fmtDuration(Math.max(0, Math.floor(player?.time || 0)));
      const duration = player?.duration ? fmtDuration(Math.floor(player.duration)) : '--:--';
      return `${elapsed} / ${duration}`;
    },
    toggleMusicPreview(item) {
      this.onMusicPreviewButton(item);
    },
    onMusicPreviewButton(item) {
      const key = this.musicPreviewKey(item);
      if (!key || !item.previewAvailable) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx && !this._audioCtx) this._audioCtx = new Ctx();
        if (this._audioCtx && this._audioCtx.state === 'suspended') this._audioCtx.resume();
      } catch { /* visualizer is optional */ }
      if (!this.isMusicPreviewOpen(item)) {
        this.openMusicPreview(item);
        return;
      }
      this.toggleMusicPlayPause();
    },
    openMusicPreview(item) {
      const key = this.musicPreviewKey(item);
      const src = this.musicPreviewSrc(item);
      if (!key || !src) return;
      Alpine.store('previewPlayer')?.play({
        key,
        title: item.title || item.url || 'Music preview',
        sub: this.musicSubLine(item),
        streamUrl: src,
        duration: Number(item.duration || item.durationSeconds || item.previewDuration || 0) || 0,
      }, this.filteredMusic
        .filter(x => x.previewAvailable)
        .map(x => ({
          key: this.musicPreviewKey(x),
          title: x.title || x.url || 'Music preview',
          sub: this.musicSubLine(x),
          streamUrl: this.musicPreviewSrc(x),
          duration: Number(x.duration || x.durationSeconds || x.previewDuration || 0) || 0,
        })));
    },
    musicPreviewButtonLabel(item) {
      const state = this.previewState(item);
      if (state === 'loading') return 'Loading';
      if (state === 'playing') return 'Playing';
      return this.isMusicPreviewOpen(item) ? 'Pause' : 'Preview';
    },
    musicPreviewUnavailable(item) {
      const s = (item.status || '').toUpperCase();
      if (item.previewAvailable) return '';
      if (s === 'FAILED' || s === 'RETRY_LATER') return 'Preview unavailable';
      return 'Preview available after download';
    },
    onMusicPreviewReady(e) {
      this.previewLoading = false;
      if (e && e.target) this._previewAudioEl = e.target;
      if (!this.previewDuration && e && e.target && isFinite(e.target.duration)) {
        this.previewDuration = e.target.duration;
      }
      this._renderMusicPreviewIdle();
    },
    onMusicPreviewPlaying(e) {
      this.previewLoading = false;
      this.previewPlaying = true;
      this._previewAudioEl = e.target;
      this._startMusicPreviewViz(e.target);
    },
    onMusicPreviewPause() {
      this.previewPlaying = false;
      this._stopMusicPreviewViz();
      this._renderMusicPreviewIdle();
    },
    onMusicPreviewTimeUpdate(e) {
      const a = e.target;
      this.previewTime = a.currentTime || 0;
      if (this.previewDuration && a.currentTime >= this.previewDuration - 0.25) {
        try { a.pause(); a.currentTime = 0; } catch { /* noop */ }
        this.previewPlaying = false;
        this.previewTime = 0;
      }
    },
    toggleMusicPlayPause() {
      Alpine.store('previewPlayer')?.toggle();
    },
    seekMusicPreview(e) {
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      Alpine.store('previewPlayer')?.seek(frac);
    },
    onMusicPreviewError() {
      Alpine.store('previewPlayer')?.onError();
    },
    _closeMusicPreview() {
      this._stopMusicPreviewViz();
      Alpine.store('previewPlayer')?.close();
      this._previewAudioEl = null;
      this.previewOpenKey = '';
      this.previewAudioUrl = '';
      this.previewLoading = false;
      this.previewPlaying = false;
      this.previewTime = 0;
    },
    _musicPreviewCanvas(audioEl) {
      return audioEl?.closest?.('.mqRow')?.querySelector('.musicPreviewPanel canvas') || null;
    },
    _startMusicPreviewViz(audioEl) {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx || !audioEl) return;
        if (!this._audioCtx) this._audioCtx = new Ctx();
        if (this._audioCtx.state === 'suspended') this._audioCtx.resume();
        if (!this._analyser) {
          this._analyser = this._audioCtx.createAnalyser();
          this._analyser.fftSize = 128;
          this._analyser.smoothingTimeConstant = 0.78;
          this._analyser.connect(this._audioCtx.destination);
        }
        if (this._vizSourceEl !== audioEl) {
          if (this._vizSource) { try { this._vizSource.disconnect(); } catch { /* noop */ } }
          this._vizSource = this._audioCtx.createMediaElementSource(audioEl);
          this._vizSource.connect(this._analyser);
          this._vizSourceEl = audioEl;
        }
        this._drawMusicPreviewViz(audioEl);
      } catch { /* audio still plays without the visualizer */ }
    },
    _drawMusicPreviewViz(audioEl) {
      const canvas = this._musicPreviewCanvas(audioEl);
      if (!canvas || !this._analyser) return;
      const ctx = canvas.getContext('2d');
      const analyser = this._analyser;
      const bins = analyser.frequencyBinCount;
      const data = new Uint8Array(bins);
      const dpr = window.devicePixelRatio || 1;
      const accent = (getComputedStyle(document.documentElement).getPropertyValue('--blue') || '#007aff').trim();
      const N = 26;
      const step = Math.max(1, Math.floor((bins * 0.72) / N));
      const rounded = typeof ctx.roundRect === 'function';

      const render = () => {
        if (this._vizSourceEl !== audioEl || audioEl.paused || audioEl.ended) {
          this._vizRaf = 0;
          return;
        }
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
          canvas.width = w * dpr; canvas.height = h * dpr;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        analyser.getByteFrequencyData(data);
        const frac = this.previewDuration ? Math.min(1, this.previewTime / this.previewDuration) : 0;
        const gap = 2.5;
        const barW = Math.max(1.5, (w - gap * (N - 1)) / N);
        const cy = h / 2;
        const r = Math.min(barW / 2, 2.5);
        for (let i = 0; i < N; i++) {
          const mag = data[i * step] / 255;
          const barH = Math.max(3, Math.pow(mag, 0.85) * h * 0.94);
          const x = i * (barW + gap);
          const y = cy - barH / 2;
          ctx.globalAlpha = ((i + 0.5) / N <= frac) ? 1 : 0.30;
          ctx.fillStyle = accent;
          if (rounded) { ctx.beginPath(); ctx.roundRect(x, y, barW, barH, r); ctx.fill(); }
          else { ctx.fillRect(x, y, barW, barH); }
        }
        ctx.globalAlpha = 1;
        this._vizRaf = requestAnimationFrame(render);
      };
      cancelAnimationFrame(this._vizRaf);
      this._vizRaf = requestAnimationFrame(render);
    },
    _stopMusicPreviewViz() {
      if (this._vizRaf) { cancelAnimationFrame(this._vizRaf); this._vizRaf = 0; }
    },
    _renderMusicPreviewIdle() {
      setTimeout(() => {
        if (this.previewPlaying || this.previewLoading) return;
        const canvas = this._musicPreviewCanvas(this._previewAudioEl);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(1, Math.round(rect.width));
        const h = Math.max(1, Math.round(rect.height));
        canvas.width = w * dpr; canvas.height = h * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);
        const accent = (getComputedStyle(document.documentElement).getPropertyValue('--blue') || '#007aff').trim();
        const pattern = [0.30, 0.5, 0.4, 0.6, 0.45, 0.55, 0.35, 0.5, 0.42];
        const N = 26, gap = 2.5;
        const barW = Math.max(1.5, (w - gap * (N - 1)) / N);
        const cy = h / 2, r = Math.min(barW / 2, 2.5);
        ctx.globalAlpha = 0.30; ctx.fillStyle = accent;
        for (let i = 0; i < N; i++) {
          const bh = Math.max(3, pattern[i % pattern.length] * h * 0.5);
          const x = i * (barW + gap), y = cy - bh / 2;
          if (ctx.roundRect) { ctx.beginPath(); ctx.roundRect(x, y, barW, bh, r); ctx.fill(); }
          else ctx.fillRect(x, y, barW, bh);
        }
        ctx.globalAlpha = 1;
      }, 60);
    },
    get filteredYt() {
      return this._filter(this.ytItems, 'video');
    },

    _unifiedTorrent(item) {
      const group = this.torrentGroup(item);
      const action = String(item.suggested_action || item.primary_action || '').toLowerCase();
      const phase = Alpine.store('queue').phaseOf(item, 'torrent');
      const primary = item.archived ? 'Restore'
        : phase === 'review' ? 'Review'
        : (['retry','recheck','resume'].includes(action) || group === 'failed') ? this.torrentRetryLabel(item)
        : action === 'scan_library' ? 'Scan'
        : action === 'cleanup_transmission' ? 'Clean Up'
        : action === 'cancel' ? 'Cancel'
        : phase === 'recent' ? 'Details'
        : 'Open';
      return {
        key: `torrent:${item.id || item.info_hash || item.title}`,
        type: 'torrent',
        media: item.category || 'torrent',
        phase,
        item,
        title: item.title || item.display_title || item.name || 'Torrent',
        sub: this.torrentSubLine(item) || item.visibility_label || 'Torrent',
        message: Alpine.store('queue').torrentImportProgress(item)?.message || item.review_reason || item.health_detail || this.torrentStatusLine(item) || item.status_message || '',
        status: item.status || item.ui_state || '',
        statusLabel: this.torrentStatusLabel(item),
        tone: item.health_level || (phase === 'attention' ? 'bad' : ''),
        progress: this.torrentShowProgress(item) ? Number(item.progress || 0) : null,
        truth: this.torrentTruthChips(item),
        primary,
        secondary: item.archived ? 'Doctor' : (phase === 'recent' ? 'Archive' : 'Doctor'),
        ts: item.updated_at || item.moved_at || item.completed_at || item.created_at || 0,
      };
    },

    _unifiedMusic(item) {
      const status = String(item.status || '').toUpperCase();
      const phase = Alpine.store('queue').phaseOf(item, 'music');
      const primary = item.archived ? 'Restore'
        : this.musicRetryable(status) ? 'Retry'
        : (phase === 'attention' ? 'Repair' : (item.previewAvailable ? 'Preview' : 'Open'));
      return {
        key: `music:${item.request_id || item.id || item.url}`,
        type: 'music',
        media: 'music',
        phase,
        item,
        title: API.musicSongTitle(item.track || item.title || item.requested_name) || item.url || 'Music request',
        sub: this.musicSubLine(item) || this.musicProviderLabel(item),
        message: item.message || this.musicQualityWarning(item) || this.musicTransferLabel(item) || '',
        status,
        statusLabel: item.archived ? 'ARCHIVED' : ({ PROCESSING: 'Downloading', QUEUED: 'Waiting', PAUSED: 'Paused', DONE: 'Added to Music', IMPORTED: 'Added to Music' }[status] || status || 'MUSIC'),
        tone: phase === 'attention' ? 'bad' : '',
        progress: status === 'PROCESSING' ? Number(item.downloadPercent || 0) : (status === 'PAUSED' || status === 'QUEUED' ? 0 : null),
        truth: this.musicTruthChips(item),
        primary,
        secondary: item.archived ? 'Restore' : (phase === 'recent' ? 'Archive' : 'Details'),
        ts: item.updated_at || item.created_at || 0,
      };
    },

    _unifiedVideo(item) {
      const status = String(item.status || '').toLowerCase();
      const phase = Alpine.store('queue').phaseOf(item, 'video');
      return {
        key: `video:${item.id || item.url || item.title}`,
        type: 'video',
        media: 'video',
        phase,
        item,
        title: item.title || item.url || 'Video download',
        sub: item.dest || item.url || 'Video',
        message: item.error || '',
        status,
        statusLabel: status || 'video',
        tone: phase === 'attention' ? 'bad' : '',
        progress: item.progress !== undefined && item.progress !== null ? Number(item.progress) : null,
        truth: [
          item.progress !== undefined && item.progress !== null ? `${Math.round(Number(item.progress))}%` : '',
          item.dest ? 'destination set' : '',
        ].filter(Boolean),
        primary: 'Open',
        secondary: 'Details',
        ts: item.updated_at || item.created_at || 0,
      };
    },

    unifiedPhaseLabel(row) {
      return {
        attention: 'Needs action',
        review: 'Ready',
        active: 'Downloading',
        queued: 'Queued',
        recent: 'Completed',
        idle: 'Waiting',
      }[row?.phase] || 'Waiting';
    },

    unifiedPhaseClass(row) {
      return `unifiedQueueItem--${row?.phase || 'idle'}`;
    },

    downloadBookKind(item) {
      const category = String(item?.category || '').toLowerCase();
      if (['audiobook', 'audiobooks'].includes(category)) return 'audiobooks';
      if (['book', 'books', 'ebook', 'ebooks'].includes(category)) return 'books';
      return item?.workflow_owner === 'books' ? 'books' : '';
    },

    unifiedMediaLabel(row) {
      if (row?.type === 'torrent') {
        const kind = this.downloadBookKind(row.item);
        if (kind) return kind === 'audiobooks' ? 'Audiobook' : 'Ebook';
      }
      return {
        torrent: 'Watch',
        music: 'Music',
        video: 'Video',
      }[row?.type] || 'Item';
    },

    unifiedIcon(row) {
      if (row?.type === 'music') return '♪';
      if (row?.type === 'video') return '▶';
      if (row?.phase === 'review') return '✓';
      if (row?.phase === 'attention') return '!';
      return '↓';
    },

	    runUnifiedPrimary(row) {
	      if (!row) return;
	      const item = row.item || {};
	      if (row.type === 'torrent') {
	        if (item.archived) return this.restoreTorrent(item.id);
	        if (row.phase === 'review') return this.openReview(item);
        const action = String(item.suggested_action || item.primary_action || '').toLowerCase();
        if (row.phase === 'attention' && action === 'recheck') return this.openTorrentDoctor(item);
        if (action === 'cleanup_transmission') return this.cleanupTorrentTransmission(item.id);
	        if (['retry','recheck','resume'].includes(action) || row.phase === 'attention') return this.retryTorrent(item.id);
	        if (action === 'cancel') return this.cancelTorrent(item.id);
	        if (action === 'scan_library' && this.torrentCanScanAudiobookshelf(item)) return this.scanAudiobookshelf(item.id);
	        if (row.phase === 'active' || row.phase === 'queued') return this.openNewTorrentQueue(item);
	        return this.openTorrentSheet(item);
	      }
      if (row.type === 'music') {
        const requestId = item.request_id || item.id;
        if (this.musicRetryable(item.status)) return this.retryMusic(requestId);
        if (row.phase === 'attention') return this.openMusicRepair(item);
        if (item.previewAvailable) return this.onMusicPreviewButton(item);
        return this.openMusicSheet(item);
      }
      Alpine.store('mediaDetail').show({
        kind: 'video',
        title: row.title,
        sub: row.sub,
        summary: row.message,
        facts: this._sheetFacts([
          ['Status', row.statusLabel],
          ['Destination', item.dest],
          ['URL', item.url],
        ]),
      }, []);
	    },

	    openNewTorrentQueue(item = {}) {
	      Alpine.store('app').showTab('torrent_cinema');
	      window.dispatchEvent(new CustomEvent('pimedia:torrent-cinema-queue-focus', {
	        detail: { id: item.id || '', status: 'active' },
	      }));
	    },

    runUnifiedSecondary(row) {
      if (!row) return;
      const item = row.item || {};
      if (row.type === 'torrent' && item.archived && item.id) return this.openTorrentDoctor(item);
      if (row.secondary === 'Archive') {
        if (row.type === 'torrent' && item.id) return this.removeTorrent(item.id);
        if (row.type === 'music' && (item.request_id || item.id)) return this.cancelMusic(item.request_id || item.id);
      }
      if (row.type === 'music' && row.secondary === 'Restore' && (item.request_id || item.id)) return this.restoreMusic(item.request_id || item.id);
      if (row.type === 'torrent' && item.id && row.secondary === 'Doctor') return this.openTorrentDoctor(item);
      return this.toggleUnifiedDetails(row);
    },

    unifiedDetailsOpen(row) {
      return !!(row?.key && this.dcOpen[row.key]);
    },

    toggleUnifiedDetails(row) {
      if (!row?.key) return;
      this.dcOpen = { ...this.dcOpen, [row.key]: !this.dcOpen[row.key] };
    },

    unifiedDetailRows(row) {
      if (!row) return [];
      const item = row.item || {};
      if (row.type === 'torrent') {
        return this._sheetFacts([
          ['Status', row.statusLabel],
          ['Phase', this.unifiedPhaseLabel(row)],
          ['Archived', item.archived_at ? fmtDate(item.archived_at) : ''],
          ['Suggested fix', item.suggested_action_label],
          ['Visibility', item.visibility_label],
          ['Owner', item.ownership_label || item.requested_by],
          ['Progress', item.progress !== undefined && item.progress !== null ? this.torrentProgressLabel(item.progress) : ''],
          ['Speed', item.rate_download_kib ? `${fmtBytes(item.rate_download_kib * 1024)}/s` : ''],
          ['ETA', item.eta],
          ['Remaining', item.remaining_bytes ? fmtBytes(item.remaining_bytes) : ''],
          ['Transmission cleanup', item.transmission_cleaned_at ? 'Done' : (item.transmission_cleanup_available ? 'Available' : '')],
          ['Library scan', item.library_scan_status ? [item.library_scan_status.label, item.library_scan_status.state].filter(Boolean).join(' · ') : ''],
          ['Files', Array.isArray(item.payload_files) && item.payload_files.length ? `${item.payload_files.length} detected` : ''],
          ['Path', item.final_destination_path || item.staging_dir || item.download_dir],
          ['Diagnostic', item.health_detail || item.diagnostic || item.error || item.status_message],
        ], 12);
      }
      if (row.type === 'music') {
        return this._sheetFacts([
          ['Status', item.status],
          ['Phase', this.unifiedPhaseLabel(row)],
          ['Provider', this.musicProviderLabel(item)],
          ['Transfer', this.musicTransferLabel(item)],
          ['Beets', item.beetsStatus],
          ['Updated', item.updated_at ? fmtDate(item.updated_at) : ''],
          ['Request ID', item.request_id || item.id],
          ['Source', item.sourceFilename || item.url],
          ['Diagnostic', item.message || this.musicQualityWarning(item)],
        ], 12);
      }
      return this._sheetFacts([
        ['Status', row.statusLabel],
        ['Phase', this.unifiedPhaseLabel(row)],
        ['Destination', item.dest],
        ['URL', item.url],
        ['Error', item.error],
      ], 10);
    },

    stuckToneClass(item) {
      const sev = String(item?.severity || item?.stage || '').toLowerCase();
      if (sev.includes('fail') || sev.includes('error')) return 'bad';
      if (sev.includes('ready') || sev.includes('review')) return 'ok';
      return 'warn';
    },

    stuckPrimaryLabel(item) {
      const target = item?.target || {};
      const match = this._findTargetItem(target);
      if (target.type === 'torrent' && match) {
        const action = String(match.suggested_action || match.primary_action || '').toLowerCase();
        if (action === 'review') return 'Review';
        if (['retry','recheck','resume'].includes(action) || this.torrentGroup(match) === 'failed') return this.torrentRetryLabel(match);
      }
      if (target.type === 'music' && match) {
        if (this.musicRetryable(match.status)) return 'Retry';
        return 'Repair';
      }
      return item?.primary_action || 'Open';
    },

    _findTargetItem(target = {}) {
      const id = String(target.id || '').trim();
      if (target.type === 'torrent' && id) return this.torrentItems.find(row => String(row.id) === id);
      if (target.type === 'music') {
        if (id) {
          const direct = this.musicItems.find(row => String(row.request_id || row.id) === id);
          if (direct) return direct;
        }
        const needle = String(target.text || '').toLowerCase();
        if (needle) return this.musicItems.find(row => [row.title, row.url, row.request_id].filter(Boolean).join(' ').toLowerCase().includes(needle));
      }
      return null;
    },

    runStuckPrimary(item) {
      const target = item?.target || {};
      const match = this._findTargetItem(target);
      if (target.type === 'torrent' && match) {
        const action = String(match.suggested_action || match.primary_action || '').toLowerCase();
        if (action === 'review') return this.openReview(match);
        if (['retry','recheck','resume'].includes(action) || this.torrentGroup(match) === 'failed') return this.retryTorrent(match.id);
        return this.openTorrentSheet(match);
      }
      if (target.type === 'music' && match) {
        const requestId = match.request_id || match.id;
        if (this.musicRetryable(match.status)) return this.retryMusic(requestId);
        return this.openMusicRepair(match);
      }
      return this.openStuckItem(item);
    },

    get hasNowPlaying() {
      return this.nowPlayingJf.length > 0 || this.nowPlayingNavi.length > 0;
    },

    _filter(items, type) {
      const bookFilter = ['books', 'audiobooks'].includes(this.filterType);
      if (this.filterType !== 'all' && this.filterType !== type && !(type === 'torrent' && bookFilter)) return [];
      let result = items;
      if (type === 'torrent' && this.filterType !== 'all') {
        result = result.filter(item => bookFilter ? this.downloadBookKind(item) === this.filterType : !this.downloadBookKind(item));
      }
      if (this.filterStatus !== 'all') {
        // Active / Needs review / Done / Failed use the same phase the tab
        // counts and the sidebar badge use, so counts always match the list.
        const phaseTabs = { active: ['active', 'queued'], review: ['review'], done: ['recent'], failed: ['attention'] };
        const queueStore = Alpine.store('queue');
        if (phaseTabs[this.filterStatus]) {
          const wanted = phaseTabs[this.filterStatus];
          result = result.filter(i => wanted.includes(queueStore.phaseOf(i, type)));
        } else if (this.filterStatus === 'archived') {
          result = result.filter(i => i.archived);
        } else if (this.filterStatus === 'waiting-library') {
          result = result.filter(i => {
            const state = String(i.library_scan_status?.state || '').toLowerCase();
            return ['waiting', 'pending', 'visible_on_disk', 'check', 'failed'].includes(state);
          });
        } else if (this.filterStatus === 'mine') {
          const user = String(Alpine.store('app')?.user?.username || Alpine.store('app')?.user?.sub || '').toLowerCase();
          result = result.filter(i => (i.requested_by_users || [i.requested_by]).filter(Boolean).map(x => String(x).toLowerCase()).includes(user));
        } else if (this.filterStatus === 'shared') {
          result = result.filter(i => i.shared_request || (i.requested_by_users || []).length > 1);
        }
      }
      if (this.filterStatus !== 'archived') result = result.filter(i => !i.archived);
      if (this.filterText.trim()) {
        const q = this.filterText.trim().toLowerCase();
        result = result.filter(i =>
          [i.name, i.title, i.display_title, i.url, i.ownership_label, i.requested_by]
            .filter(Boolean).join(' ').toLowerCase().includes(q)
        );
      }
      return result;
    },

    _copyText(text, label = 'Copied') {
      Alpine.store('mediaDetail')?.copy(text, label);
    },

    _sheetFacts(rows, limit = 8) {
      return rows
        .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
        .slice(0, limit)
        .map(([label, value]) => ({ label, value: String(value) }));
    },

    _doctorCheckValue(check) {
      const status = String(check?.status || '').toLowerCase();
      const prefix = status === 'ok' ? 'OK' : status === 'bad' ? 'Issue' : status === 'warn' ? 'Check' : 'Info';
      return [prefix, check?.value, check?.detail].filter(Boolean).join(' · ');
    },

    _runDoctorAction(action, item) {
      const id = item?.id;
      if (!id) return;
      if (action === 'review') return this.openReview(item);
      if (action === 'cleanup_transmission') return this.cleanupTorrentTransmission(id);
      if (['retry', 'recheck', 'resume'].includes(action)) return this.retryTorrent(id);
      if (action === 'cancel') return this.cancelTorrent(id);
      if (action === 'scan_library' && this.torrentCanScanAudiobookshelf(item)) return this.scanAudiobookshelf(id);
      return this.openTorrentSheet(item);
    },

    _flowStep(label, detail = '', state = 'pending') {
      return { label, detail, state };
    },

    torrentFlowSteps(item = {}) {
      const status = String(item.status || '').toLowerCase();
      const group = this.torrentGroup(item);
      const state = String(item.transmission_state || '').toLowerCase();
      const pct = Number(item.progress || 0);
      const hasTransmission = item.transmission_id !== undefined && item.transmission_id !== null;
      const hasPayload = Array.isArray(item.payload_files) && item.payload_files.length > 0;
      const moved = group === 'moved' || ['moved', 'completed', 'done'].includes(status);
      const failed = group === 'failed' || status === 'failed';
      const missing = status === 'staging_missing';
      const ready = group === 'ready' || ['ready', 'ready_for_review'].includes(status);
      const importing = Alpine.store('queue').torrentImportProgress(item);
      const active = group === 'active' && !failed && !ready && !moved;

      const queuedState = failed && !hasTransmission ? 'bad' : 'ok';
      const transmissionState = hasTransmission ? 'ok' : (failed || missing ? 'bad' : active ? 'current' : 'pending');
      const downloadState = failed ? 'bad'
        : missing ? 'warn'
        : (moved || ready || pct >= 100) ? 'ok'
        : active ? 'current'
        : 'pending';
      const reviewState = failed ? 'pending'
        : missing ? 'bad'
        : moved ? 'ok'
        : ready ? 'current'
        : 'pending';
      const movedState = moved ? 'ok' : importing ? 'current' : 'pending';
      const libraryState = moved
        ? (String(item.library_scan_status?.state || '').toLowerCase() === 'failed' ? 'warn' : 'current')
        : 'pending';

      return [
        this._flowStep('Queued', item.created_at ? fmtDate(item.created_at) : 'Saved in Atrium', queuedState),
        this._flowStep('Transmission', hasTransmission ? `Linked as #${item.transmission_id}` : 'Waiting for Transmission link', transmissionState),
        this._flowStep('Downloading', this.torrentTransferLabel(item) || (state || status || 'Waiting'), downloadState),
        this._flowStep(importing ? 'File check' : 'Review', hasPayload ? `${item.payload_files.length} file${item.payload_files.length === 1 ? '' : 's'} ready` : (missing ? 'Files not visible yet' : 'Waiting for completed payload'), reviewState),
        this._flowStep('Moved', item.final_destination_path || importing?.label || 'Waiting for approval/move', movedState),
        this._flowStep('Library', item.library_scan_status?.label || (moved ? 'Scan may still be catching up' : 'Pending move'), libraryState),
      ];
    },

    musicFlowSteps(item = {}) {
      const status = String(item.status || '').toUpperCase();
      const failed = ['FAILED', 'RETRY_LATER'].includes(status);
      const queued = status === 'QUEUED';
      const processing = status === 'PROCESSING';
      const done = ['DONE', 'IMPORTED'].includes(status);
      const pct = item.downloadPercent !== undefined && item.downloadPercent !== null && item.downloadPercent !== ''
        ? `${Math.round(Number(item.downloadPercent))}%`
        : '';
      return [
        this._flowStep('Queued', item.created_at ? fmtDate(item.created_at) : 'Request saved', failed || processing || done ? 'ok' : queued ? 'current' : 'pending'),
        this._flowStep('Downloading', this.musicTransferLabel(item) || pct || 'Waiting for provider', failed ? 'bad' : done ? 'ok' : processing ? 'current' : 'pending'),
        this._flowStep('Importing', item.beetsStatus ? `beets ${item.beetsStatus}` : 'Metadata import', failed ? 'bad' : done ? 'ok' : processing ? 'current' : 'pending'),
        this._flowStep('Library', item.sourceFilename || item.dest || 'Waiting for import', done ? 'ok' : 'pending'),
        this._flowStep('Repair', this.musicQualityWarning(item) || item.message || 'Only needed when import fails', failed ? 'current' : 'pending'),
      ];
    },

    async openTorrentDoctor(itemOrId) {
      const id = typeof itemOrId === 'string' ? itemOrId : itemOrId?.id;
      if (!id) return;
      const key = `torrent-doctor:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      const fallbackItem = typeof itemOrId === 'object' ? itemOrId : {};
      Alpine.store('mediaDetail').show({
        kind: 'doctor',
        title: 'Download Doctor',
        sub: fallbackItem.title || fallbackItem.display_title || fallbackItem.name || 'Checking torrent',
        summary: 'Checking Transmission, staging files, and queue state...',
        tone: 'info',
        progress: this.torrentShowProgress(fallbackItem) ? Number(fallbackItem.progress || 0) : null,
        facts: this._sheetFacts([
          ['Status', fallbackItem.status ? this.torrentStatusLabel(fallbackItem) : 'Loading'],
          ['Queue item', id],
        ]),
      }, []);
      try {
        const diagnosis = await API.torrentDoctor(id);
        const item = diagnosis.queue_item || fallbackItem;
        const status = String(item.status || '').toLowerCase();
        const recommendation = diagnosis.recommendation || {};
        const action = String(recommendation.action || '').toLowerCase();
        const facts = [
          ...(diagnosis.facts || []),
          ...((diagnosis.checks || []).map(check => ({
            label: check.label || 'Check',
            value: this._doctorCheckValue(check),
          }))),
        ];
        const actions = [
          {
            label: recommendation.label || item.suggested_action_label || 'Open',
            primary: true,
            hidden: !action || action === 'wait',
            handler: () => this._runDoctorAction(action, item),
          },
          {
            label: 'Open Details',
            handler: () => this.openTorrentSheet(item),
          },
          {
            label: 'Copy Path',
            hidden: !(diagnosis.path || item.final_destination_path || item.staging_dir || item.download_dir),
            handler: () => this._copyText(diagnosis.path || item.final_destination_path || item.staging_dir || item.download_dir, 'Path copied'),
          },
          {
            label: status === 'staging_missing' ? 'Remove Stuck Entry' : this.torrentRemoveLabel(item),
            danger: true,
            hidden: !id || item.archived,
            handler: () => this.removeTorrent(id),
          },
        ];
        Alpine.store('mediaDetail').show({
          kind: 'doctor',
          title: 'Download Doctor',
          sub: diagnosis.title || item.title || 'Torrent diagnosis',
          summary: diagnosis.summary || item.health_detail || '',
          tone: diagnosis.severity || item.health_level || '',
          progress: this.torrentShowProgress(item) ? Number(item.progress || 0) : null,
          facts,
          path: diagnosis.path || item.final_destination_path || item.staging_dir || item.download_dir || '',
        }, actions);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    openTorrentSheet(item, event) {
      if (event?.target?.closest?.('button, a, input, select, textarea, .mqPreview')) return;
      const id = item?.id;
      const facts = this._sheetFacts([
        ['Health', item.health_reason],
        ['Suggested fix', item.suggested_action_label],
        ['Visibility', item.visibility_label],
        ['Profile', item.download_profile_label],
        ['Status', this.torrentStatusLabel(item)],
        ['Category', item.category],
        ['Source', item.source],
        ['Requested by', item.ownership_label || item.requested_by],
        ['Size', item.size_bytes ? fmtBytes(item.size_bytes) : ''],
        ['Speed', item.rate_download_kib ? `${fmtBytes(item.rate_download_kib * 1024)}/s` : ''],
        ['ETA', item.eta],
        ['Remaining', item.remaining_bytes ? fmtBytes(item.remaining_bytes) : ''],
        ['Transmission cleanup', item.transmission_cleaned_at ? 'Done' : (item.transmission_cleanup_available ? 'Available' : '')],
        ['Library scan', item.library_scan_status ? [item.library_scan_status.label, item.library_scan_status.state].filter(Boolean).join(' · ') : ''],
        ['Updated', item.updated_at ? fmtDate(item.updated_at) : ''],
      ]);
      const rows = this.torrentDetailRows(item);
      const detailSummary = item.health_detail || this.torrentStatusLine(item) || rows.find(row => row.label === 'Diagnostic')?.value || '';
      const actions = [
        {
          label: 'Restore',
          primary: true,
          hidden: !(id && item.archived),
          handler: () => this.restoreTorrent(id),
        },
        {
          label: item.suggested_action_label || 'Open',
          primary: true,
          hidden: item.archived || !item.suggested_action || item.suggested_action === 'wait' || !!Alpine.store('queue').torrentImportProgress(item),
          handler: () => this.runTorrentSuggestedAction(item),
        },
        {
          label: 'Review',
          primary: true,
          hidden: !!Alpine.store('queue').torrentImportProgress(item) || item.suggested_action === 'review' || !((item.ui_state || '').toLowerCase() === 'review' && (item.primary_action || 'review') === 'review'),
          handler: () => this.openReview(item),
        },
        {
          label: this.torrentRetryLabel(item),
          primary: ['failed', 'staging_missing'].includes((item.status || '').toLowerCase()) || this.torrentCanRecheck(item) || this.torrentCanResume(item),
          hidden: ['retry','recheck','resume'].includes(item.suggested_action) || !(id && (['retry','recheck','resume'].includes((item.primary_action || '').toLowerCase()) || item.status === 'failed' || this.torrentCanRecheck(item) || this.torrentCanResume(item))),
          handler: () => this.retryTorrent(id),
        },
        {
          label: 'Pause',
          hidden: !this.lkCanPause({ type: 'torrent', item }),
          handler: () => this.pauseTorrent(id),
        },
        {
          label: 'Cancel',
          hidden: item.suggested_action === 'cancel' || !(id && ((item.primary_action || '').toLowerCase() === 'cancel' || ['queued','downloading','finalising'].includes((item.status || '').toLowerCase()))),
          handler: () => this.cancelTorrent(id),
        },
        {
          label: 'Scan Audiobookshelf',
          hidden: item.suggested_action === 'scan_library' || !(id && this.torrentCanScanAudiobookshelf(item)),
          handler: () => this.scanAudiobookshelf(id),
        },
        {
          label: 'Clean Up',
          primary: item.suggested_action === 'cleanup_transmission',
          hidden: !(id && item.transmission_cleanup_available),
          handler: () => this.cleanupTorrentTransmission(id),
        },
        {
          label: 'Show Details',
          handler: () => this.toggleTorrentDetails(item),
        },
        {
          label: 'Doctor',
          hidden: !id,
          handler: () => this.openTorrentDoctor(item),
        },
        {
          label: 'Copy Hash',
          hidden: !(item.info_hash || item.transmission_hash),
          handler: () => this._copyText(item.info_hash || item.transmission_hash, 'Hash copied'),
        },
        {
          label: 'Remove',
          danger: true,
          hidden: !id || item.archived,
          handler: () => this.removeTorrent(id),
        },
      ];
      Alpine.store('mediaDetail').show({
        actionSheet: true,
        kind: item.category || 'torrent',
        title: item.title || item.display_title || item.name || 'Torrent',
        sub: item.visibility_label || this.torrentSubLine(item) || this.torrentBadge(item) || 'Torrent queue item',
        summary: detailSummary,
        tone: item.health_level || '',
        progress: this.torrentShowProgress(item) ? Number(item.progress || 0) : null,
        facts,
        flow: this.torrentFlowSteps(item),
        timeline: item.timeline || [],
        path: item.final_destination_path || item.staging_dir || item.download_dir || '',
      }, actions);
    },

    openMusicSheet(item, event) {
      if (event?.target?.closest?.('button, a, input, select, textarea, .mqPreview')) return;
      const requestId = item?.request_id || item?.id;
      const status = (item?.status || '').toUpperCase();
      const facts = this._sheetFacts([
        ['Status', item.status],
        ['Provider', this.musicProviderLabel(item)],
        ['Transfer', this.musicTransferLabel(item)],
        ['Beets', item.beetsStatus],
        ['Updated', item.updated_at ? fmtDate(item.updated_at) : ''],
        ['Request ID', requestId],
      ]);
      const actions = [
        {
          label: 'Restore',
          primary: true,
          hidden: !(requestId && item.archived),
          handler: () => this.restoreMusic(requestId),
        },
        {
          label: this.previewState(item) === 'playing' ? 'Pause Preview' : 'Preview',
          primary: true,
          hidden: !item.previewAvailable,
          handler: () => this.onMusicPreviewButton(item),
        },
        {
          label: 'Retry',
          primary: this.musicRetryable(status),
          hidden: !(requestId && this.musicRetryable(status)),
          handler: () => this.retryMusic(requestId),
        },
        {
          label: 'Repair',
          hidden: !(requestId && (status === 'FAILED' || status === 'RETRY_LATER' || status === 'DONE' || status === 'IMPORTED')),
          handler: () => this.openMusicRepair(item),
        },
        {
          label: 'Open Music',
          handler: () => Alpine.store('app').showTab('music_cinema'),
        },
        {
          label: 'Copy Source',
          hidden: !item.url,
          handler: () => this._copyText(item.url, 'Source copied'),
        },
        {
          label: this.musicDismissLabel(item.status),
          danger: true,
          hidden: item.archived || !(requestId && this.musicCancelable(status)),
          handler: () => this.requestMusicCancel(item),
        },
      ];
      Alpine.store('mediaDetail').show({
        actionSheet: true,
        kind: 'music',
        title: item.title || item.url || item.request_id || 'Music item',
        sub: this.musicSubLine(item) || this.musicProviderLabel(item),
        summary: item.message || this.musicQualityWarning(item) || '',
        coverUrl: item.coverArtUrl || '',
        facts,
        flow: this.musicFlowSteps(item),
        path: item.sourceFilename || item.dest || '',
      }, actions);
    },

    async cancelTorrent(id) {
      const key = `torrent-cancel:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentCancel(id);
        Alpine.store('app').toast('Cancelled', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async retryTorrent(id) {
      const paused = (this.torrentItems || []).find(row => row.id === id);
      if (paused && String(paused.ui_state || '').toLowerCase() === 'paused') return this.resumeTorrent(id);
      const key = `torrent-retry:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentRetry(id);
        if (result?.item?.id) this._upsertTorrentItem(result.item);
        const message = result?.resumed
          ? (result?.item?.status_message || 'Resume requested - waiting for metadata')
          : (result?.retried ? 'Retry queued' : 'Checking torrent...');
        Alpine.store('app').toast(message, 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    _upsertTorrentItem(item) {
      if (!item?.id) return;
      const rows = this.torrentItems || [];
      this.torrentItems = [item, ...rows.filter(row => row.id !== item.id)];
      try {
        Alpine.store('queue').torrentItems = this.torrentItems;
      } catch {}
    },

    async removeTorrent(id) {
      const key = `torrent-remove:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentDelete(id);
        Alpine.store('app').toast('Removed', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async archiveAllCompleted() {
      const key = 'queue-archive-all';
      if (this._busy[key]) return;
      const musicRows = this.musicItems.filter(item => {
        const status = String(item.status || '').toUpperCase();
        return !item.archived && ['DONE', 'IMPORTED'].includes(status) && (item.request_id || item.id);
      });
      this._busy = { ...this._busy, [key]: true };
      try {
        const torrentResult = await API.torrentArchiveAll().catch(() => ({ archived: 0 }));
        let musicArchived = 0;
        for (const item of musicRows) {
          try {
            await API.musicCancel(item.request_id || item.id);
            musicArchived += 1;
          } catch {}
        }
        const total = Number(torrentResult?.archived || 0) + musicArchived;
        Alpine.store('app').toast(total ? `Archived ${total} completed item${total === 1 ? '' : 's'}` : 'No completed items to archive', total ? 'ok' : 'info');
        await this.refreshQueueAndActivity();
        await this.refreshQueueExtras();
        await this.loadQueueEvents();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Archive all failed', 'bad');
      } finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async restoreTorrent(id) {
      const key = `torrent-restore:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentRestore(id);
        Alpine.store('app').toast('Restored to Download Center', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async cleanupTorrentTransmission(id) {
      const key = `torrent-cleanup:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentCleanupTransmission(id);
        Alpine.store('app').toast(result?.noop ? 'Already clean' : 'Transmission cleaned up', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async scanAudiobookshelf(id) {
      const key = `torrent-abs-scan:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.torrentAudiobookshelfScan(id);
        if (!result.ok) throw new Error(result.error || 'Audiobookshelf scan failed');
        Alpine.store('app').toast('Audiobookshelf scan started', 'ok');
        await this.refreshQueueAndActivity();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    requestMusicCancel(item) {
      const requestId = typeof item === 'string' ? item : (item?.request_id || item?.id);
      if (!requestId) return;
      const match = typeof item === 'object'
        ? item
        : this.filteredMusic.find(row => String(row.request_id || row.id) === String(requestId));
      this.musicCancelConfirmItem = match || { request_id: requestId, title: 'this music request' };
      this.musicCancelConfirmOpen = true;
    },

    closeMusicCancelConfirm() {
      this.musicCancelConfirmOpen = false;
      this.musicCancelConfirmItem = null;
    },

    async confirmMusicCancel() {
      const item = this.musicCancelConfirmItem;
      const requestId = item?.request_id || item?.id;
      if (!requestId) return this.closeMusicCancelConfirm();
      this.musicCancelConfirmOpen = false;
      await this.cancelMusic(requestId);
      this.musicCancelConfirmItem = null;
    },

    async cancelMusic(requestId) {
      const key = `music-cancel:${requestId}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.musicCancel(requestId);
        if (Alpine.store('previewPlayer')?.openKey === requestId) this._closeMusicPreview();
        Alpine.store('app').toast('Cancelled', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async restoreMusic(requestId) {
      const key = `music-restore:${requestId}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.musicRestore(requestId);
        Alpine.store('app').toast('Restored to Recent', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async retryMusic(requestId) {
      const key = `music-retry:${requestId}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.musicRetry(requestId);
        Alpine.store('app').toast('Retrying…', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async openMusicRepair(item) {
      const requestId = item.request_id || item.id;
      if (!requestId) return;
      this.musicRepairOpenId = this.musicRepairOpenId === requestId ? '' : requestId;
      this.musicRepairTitle = item.title || item.requested_name || '';
      this.musicRepairInfo = null;
      if (!this.musicRepairOpenId) return;
      try {
        this.musicRepairInfo = await API.musicRepairInfo(requestId);
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not load repair info', 'bad');
      }
    },

    async runMusicRepair(item, rerun = true) {
      const requestId = item.request_id || item.id;
      if (!requestId) return;
      const key = `music-repair:${requestId}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        const result = await API.musicRepair(requestId, {
          title: this.musicRepairTitle || item.title || '',
          rerun_beets: rerun,
        });
        Alpine.store('app').toast(result.ok ? 'Repair submitted' : (result.message || 'Repair failed'), result.ok ? 'ok' : 'warn');
        this.musicRepairOpenId = '';
        await Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Repair failed', 'bad');
      } finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    isBusy(key) {
      return !!this._busy[key];
    },

    async openReview(item) {
      window.dispatchEvent(new CustomEvent('open-review', { detail: item }));
    },

    pillClass: statusPillClass,
    fmtBytes,
    fmtDate,
  };
}
