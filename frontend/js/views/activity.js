function activityView() {
  return {
    section: 'timeline',
    loading: false,
    alertsLoading: false,
    reviewLoading: false,
    schedulesLoading: false,
    maintenanceLoading: false,
    exportLoading: false,
    dashboard: null,
    timeline: [],
    alerts: [],
    reviewItems: [],
    notifications: [],
    cleanupSuggestions: [],
    serviceCards: [],
    mediaRequests: [],
    requestForm: { kind: 'torrents', title: '', artist: '', notes: '' },
    requestLoading: false,
    customizeOpen: false,
    homePrefs: { continue: true, recent: true, services: true, lists: true, recommendations: true, cleanup: true, notifications: true, requests: true },
    prefs: { mode: 'popular_missing', hide_seen: true, genre_mood: '' },
    schedules: {
      enabled: true,
      storage_scan_hours: 24,
      duplicate_scan_hours: 24,
      recommendation_refresh_hours: 6,
      navidrome_scan_hours: 24,
      last_runs: {},
    },
    exportText: '',
    _refreshQueued: 0,

    async init() {
      try {
        this.homePrefs = { ...this.homePrefs, ...JSON.parse(localStorage.getItem('hl_home_prefs') || '{}') };
      } catch {}
      try {
        this.homePrefs = { ...this.homePrefs, ...(await API.activityHomePreferences()) };
      } catch {}
      await this.refreshAll();
      window.addEventListener('pimedia:queue-updated', () => {
        if (Alpine.store('app').activeTab === 'activity') this.queueRefresh();
      });
      window.addEventListener('pimedia:activity-refresh', () => this.queueRefresh());
    },

    async saveHomePrefs() {
      localStorage.setItem('hl_home_prefs', JSON.stringify(this.homePrefs));
      try {
        this.homePrefs = { ...this.homePrefs, ...(await API.activityHomePreferencesSave(this.homePrefs)) };
        Alpine.store('app').toast('Home layout saved', 'ok');
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Home layout saved locally only', 'warn');
      }
    },

    queueRefresh() {
      clearTimeout(this._refreshQueued);
      this._refreshQueued = setTimeout(() => this.refreshAll(false), 250);
    },

    async refreshAll(showSpinner = true) {
      if (showSpinner) this.loading = true;
      try {
        const [dash, review] = await Promise.allSettled([
          API.activityDashboard(),
          API.activityNeedsReview(),
        ]);
        if (dash.status === 'fulfilled') {
          this.dashboard = dash.value;
          this.alerts = dash.value.alerts || [];
          this.reviewItems = dash.value.needs_review || this.reviewItems;
          this.prefs = dash.value.recommendation_preferences || this.prefs;
          this.homePrefs = { ...this.homePrefs, ...(dash.value.home_preferences || {}) };
        }
        if (review.status === 'fulfilled') this.reviewItems = review.value.items || [];
        this.loadQuietPanels();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Activity failed to load', 'bad');
      } finally {
        this.loading = false;
      }
    },

    async loadQuietPanels() {
      const [notifications, cleanup, requests, services] = await Promise.allSettled([
        API.activityNotifications(30),
        API.activityCleanupSuggestions(),
        API.activityRequestList(false),
        API.activityServiceCards(),
      ]);
      if (notifications.status === 'fulfilled') this.notifications = notifications.value.items || [];
      if (cleanup.status === 'fulfilled') this.cleanupSuggestions = cleanup.value.items || [];
      if (requests.status === 'fulfilled') this.mediaRequests = requests.value.items || [];
      if (services.status === 'fulfilled') this.serviceCards = services.value.items || [];
    },

    homeGreeting() {
      const attention = this.attentionItems().length;
      if (attention) return `${attention} thing${attention === 1 ? '' : 's'} need attention`;
      const recent = this.recentFinished().length;
      if (recent) return 'Everything looks calm';
      return 'Ready when you are';
    },

    homeSummaryText() {
      const active = this.dashboard?.summary?.active_downloads || 0;
      if (active) return `${active} active download${active === 1 ? '' : 's'} running in the background.`;
      if (this.attentionItems().length) return 'Review the items below, then PiMedia can keep moving.';
      return 'Search, continue, or pick something recommended.';
    },

    attentionItems() {
      const alerts = (this.alerts || []).map(alert => ({
        id: `alert:${alert.id}`,
        title: alert.title,
        message: alert.message,
        severity: alert.severity || 'info',
        actionLabel: alert.action || (alert.target === 'review' ? 'Review' : 'Open'),
        kind: 'alert',
        raw: alert,
      }));
      const review = (this.reviewItems || []).map(item => ({
        id: item.id,
        title: item.title,
        message: item.message || (item.source === 'music' ? 'Music import needs repair' : 'Ready to review and move'),
        severity: item.source === 'music' ? 'bad' : 'warn',
        actionLabel: item.action === 'review_torrent' ? 'Review' : 'Open Queue',
        kind: 'review',
        raw: item,
      }));
      const seen = new Set();
      return alerts.concat(review).filter(item => {
        if (!item.id || seen.has(item.id)) return false;
        seen.add(item.id);
        return true;
      }).slice(0, 8);
    },

    continueItems() {
      const music = (this.dashboard?.continue_listening || []).slice(0, 4).map(song => ({
        id: song.id || song.title,
        title: song.title || song.name || 'Track',
        sub: song.artist || song.username || 'Music',
        icon: 'M',
        target: 'music',
      }));
      const audio = (this.dashboard?.continue_audiobooks || []).slice(0, 2).map(book => ({
        id: book.id || book.title,
        title: book.title || 'Audiobook',
        sub: book.author || book.subtitle || 'Audiobook',
        icon: 'A',
        target: 'audiobooks',
      }));
      return music.concat(audio).slice(0, 5);
    },

    recentFinished() {
      return (this.dashboard?.recent_downloads || []).slice(0, 5);
    },

    recentNotifications() {
      return (this.notifications || []).slice(0, 5);
    },

    openCleanupSuggestion(item) {
      const target = item?.target || {};
      const app = Alpine.store('app');
      if (target.tab === 'settings') {
        app.pendingSettingsSection = target.section || '';
        app.showTab('settings');
      } else if (target.tab) {
        app.showTab(target.tab);
      }
      app.guide(item?.title || 'Cleanup', item?.message || 'Open the highlighted area to review this suggestion.');
      if (target.section === 'storage') app.focusHelperTarget('.storageCatGrid');
      else if (target.section === 'navidrome') app.focusHelperTarget('.musicRecChooser');
      else app.focusHelperTarget('[data-main-search], .settingsContent');
    },

    async submitMediaRequest() {
      if (!this.requestForm.title.trim() || this.requestLoading) return;
      this.requestLoading = true;
      try {
        await API.activityRequestCreate(this.requestForm);
        this.requestForm = { kind: this.requestForm.kind || 'torrents', title: '', artist: '', notes: '' };
        Alpine.store('app').toast('Request saved', 'ok');
        await this.loadQuietPanels();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Could not save request', 'bad');
      } finally {
        this.requestLoading = false;
      }
    },

    openMediaRequest(req) {
      this.advanceMediaRequest(req, 'search', { quiet: true });
      const kind = req?.kind || 'torrents';
      if (kind === 'music') {
        this.quickAction('music');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'music', query: [req.artist, req.title].filter(Boolean).join(' ') } }));
      } else if (kind === 'books') {
        this.quickAction('books');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'books', query: [req.title, req.artist].filter(Boolean).join(' ') } }));
      } else if (kind === 'audiobooks') {
        this.quickAction('audiobooks');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'audiobooks', query: [req.title, req.artist].filter(Boolean).join(' ') } }));
      } else {
        this.quickAction('torrent');
        window.dispatchEvent(new CustomEvent('pimedia:smart-search', { detail: { target: 'torrents', query: req.title || '' } }));
      }
    },

    async advanceMediaRequest(req, action, opts = {}) {
      if (!req?.id || !action) return;
      try {
        const updated = await API.activityRequestAction(req.id, action);
        this.mediaRequests = (this.mediaRequests || []).map(row => row.id === updated.id ? updated : row);
        if (!opts.quiet) Alpine.store('app').toast('Request updated', 'ok');
      } catch (e) {
        if (!opts.quiet) Alpine.store('app').toast(e.message || 'Could not update request', 'bad');
      }
    },

    requestActions(req) {
      const status = req?.status || 'requested';
      if (status === 'requested') return ['approve', 'search'];
      if (status === 'approved') return ['search', 'reject'];
      if (status === 'searching') return ['queue', 'done'];
      if (status === 'queued') return ['done', 'reopen'];
      if (status === 'done' || status === 'rejected') return ['reopen'];
      return ['search'];
    },

    requestActionLabel(action) {
      return {
        approve: 'Approve',
        search: 'Search',
        queue: 'Mark Queued',
        done: 'Done',
        reject: 'Reject',
        reopen: 'Reopen',
      }[action] || action;
    },

    async dismissAttention(item) {
      if (!item?.id) return;
      const previousAlerts = this.alerts;
      const previousReview = this.reviewItems;
      if (item.kind === 'alert') {
        const rawId = String(item.raw?.id || '').replace(/^alert:/, '');
        this.alerts = (this.alerts || []).filter(alert => alert.id !== rawId);
      } else {
        this.reviewItems = (this.reviewItems || []).filter(row => row.id !== item.id);
      }
      try {
        await API.activityDismissAttention(item.id);
        Alpine.store('app').toast('Cleared from Home', 'ok');
        await this.refreshAll(false);
        await Alpine.store('app')._loadActivityAlerts(true);
      } catch (e) {
        this.alerts = previousAlerts;
        this.reviewItems = previousReview;
        Alpine.store('app').toast(e.message || 'Could not clear item', 'bad');
      }
    },

    setSection(name) {
      this.section = name;
      if (name === 'review') this.loadReview();
      if (name === 'schedules') this.loadSchedules();
    },

    async loadAlerts() {
      this.alertsLoading = true;
      try { this.alerts = (await API.activityAlerts()).alerts || []; }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.alertsLoading = false; }
    },

    async loadReview() {
      this.reviewLoading = true;
      try { this.reviewItems = (await API.activityNeedsReview()).items || []; }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.reviewLoading = false; }
    },

    async savePrefs() {
      try {
        this.prefs = await API.recommendationPreferencesSave(this.prefs);
        Alpine.store('app').toast('Recommendation tuning saved', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
    },

    async loadSchedules() {
      this.schedulesLoading = true;
      try { this.schedules = await API.automationSchedules(); }
      catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.schedulesLoading = false; }
    },

    async saveSchedules() {
      if (!Alpine.store('app').isAdmin || !this.schedules) return;
      this.schedulesLoading = true;
      try {
        this.schedules = await API.automationSchedulesSave(this.schedules);
        Alpine.store('app').toast('Automation schedules saved', 'ok');
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.schedulesLoading = false; }
    },

    async loadExport() {
      this.exportLoading = true;
      try {
        const data = await API.settingsExport();
        this.exportText = JSON.stringify(data, null, 2);
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally { this.exportLoading = false; }
    },

    async copyExport() {
      if (!this.exportText) await this.loadExport();
      try {
        await navigator.clipboard.writeText(this.exportText);
        Alpine.store('app').toast('Export copied', 'ok');
      } catch { Alpine.store('app').toast('Could not copy export', 'bad'); }
    },

    openAlert(alert) {
      const target = alert?.target || '';
      if (target === 'storage' || target === 'health' || target === 'navidrome') {
        Alpine.store('app').pendingSettingsSection = target === 'navidrome' ? 'navidrome' : target;
        Alpine.store('app').showTab('settings');
        Alpine.store('app').guide('Settings', target === 'storage' ? 'Storage is highlighted so you can check space and mounts.' : 'The matching Settings section is highlighted.');
        Alpine.store('app').focusHelperTarget('.settingsContent');
      } else if (target === 'review') {
        Alpine.store('app').showTab('queue');
        window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { status: 'review' } }));
      }
    },

    openServiceCard(card) {
      const target = card?.target || '';
      if (target === 'queue') {
        Alpine.store('app').showTab('queue');
        return;
      }
      if (target === 'storage' || target === 'health' || target === 'navidrome') {
        Alpine.store('app').pendingSettingsSection = target;
        Alpine.store('app').showTab('settings');
        Alpine.store('app').focusHelperTarget('.settingsContent');
      }
    },

    openAttentionItem(item) {
      if (item.kind === 'alert') {
        this.openAlert(item.raw);
        return;
      }
      this.openReviewItem(item.raw);
    },

    quickAction(action) {
      action = ({ torrents: 'torrent', books: 'books', audiobooks: 'audiobooks' }[action]) || action;
      const app = Alpine.store('app');
      if (action === 'torrent') {
        app.showTab('torrents');
        app.guide('Torrent search', 'Search a title, then pick the best source and quality.');
        app.focusHelperTarget('#torrentSearchCard [data-main-search]');
      } else if (action === 'music') {
        app.showTab('music');
        app.guide('Music search', 'Search an artist, album, or track. Preview stays separate from adding to Navidrome.');
        app.focusHelperTarget('[data-music-search]');
      } else if (action === 'books') {
        app.showTab('books');
        app.guide('Books', 'Search books, add them to a list, or send to Kindle and Kobo when devices are linked.');
        app.focusHelperTarget('[data-books-search]');
      } else if (action === 'audiobooks') {
        app.showTab('audiobooks');
        app.guide('Audiobooks', 'Search audiobooks, add them to a list, or use recommendations.');
        app.focusHelperTarget('[data-audiobooks-search]');
      } else if (action === 'files') {
        app.showTab('files');
      } else if (action === 'settings') {
        app.pendingSettingsSection = 'health';
        app.showTab('settings');
      } else if (action === 'ereaders') {
        app.pendingSettingsSection = 'ereaders';
        app.showTab('settings');
      }
    },

    openListSummary(list) {
      const kind = list?.kind || list?.target;
      if (!kind) return;
      Alpine.store('app').showTab(kind);
      Alpine.store('app').guide('Lists', `Opening ${list.title || 'your lists'} so you can add, reorder, or search from saved items.`);
      window.dispatchEvent(new CustomEvent('pimedia:media-section', { detail: { tab: kind, section: 'lists' } }));
      Alpine.store('app').focusHelperTarget('[data-lists-panel], .listsPanel, .userListsPanel');
    },

    openSetupItem(item) {
      const target = item?.target || '';
      if (target === 'ereaders') return this.quickAction('ereaders');
      if (target === 'storage' || target === 'health' || target === 'navidrome' || target === 'users') {
        Alpine.store('app').pendingSettingsSection = target;
        Alpine.store('app').showTab('settings');
      }
    },

    openReviewItem(entry) {
      if (entry?.action === 'review_torrent' && entry.item) {
        Alpine.store('app').showTab('queue');
        window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: 'torrent', status: 'review', id: entry.item.id } }));
        window.dispatchEvent(new CustomEvent('open-review', { detail: entry.item }));
        return;
      }
      Alpine.store('app').showTab('queue');
      window.dispatchEvent(new CustomEvent('pimedia:queue-focus', { detail: { type: entry?.source || 'all', status: entry?.source === 'music' ? 'failed' : 'review', text: entry?.title || '' } }));
    },

    async runMaintenance(action) {
      if (!Alpine.store('app').isAdmin || this.maintenanceLoading) return;
      this.maintenanceLoading = true;
      try {
        const result = await API.activityMaintenanceRun(action);
        Alpine.store('app').toast(result.message || 'Maintenance started', 'ok');
        await this.refreshAll();
      } catch (e) {
        Alpine.store('app').toast(e.message || 'Maintenance failed', 'bad');
      } finally {
        this.maintenanceLoading = false;
      }
    },

    confidenceLabel(value) {
      return {
        needs_review: 'Needs approval',
        repair: 'Repair needed',
        manual: 'Manual review',
      }[value] || 'Needs review';
    },

    modeLabel(mode) {
      return {
        rediscover: 'Rediscover old library',
        popular_missing: 'Popular but missing',
        genre_mood: 'Genre mood',
      }[mode] || 'Popular but missing';
    },

    eventIcon(kind) {
      return {
        torrent: 'D',
        music: 'M',
        kindle: 'K',
        kobo: 'K',
        duplicates: '!',
        recommendations: '+',
        schedule: 'R',
        maintenance: 'R',
        lists: 'L',
      }[kind] || 'i';
    },

    fmtWhen(ts) {
      const value = Number(ts || 0);
      if (!value) return '';
      const diff = Math.max(0, Date.now() - value * 1000);
      if (diff < 60_000) return 'just now';
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
      return new Date(value * 1000).toLocaleDateString();
    },

    alertClass(alert) {
      return `activityAlert activityAlert--${alert?.severity || 'info'}`;
    },

    serviceClass(card) {
      return `activityServiceCard activityServiceCard--${card?.ok ? 'ok' : 'bad'}`;
    },
  };
}
