function audiobooksView() {
  return {
    query: '',
    source: 'audiobookbay',
    sourceDdOpen: false,
    results: [],
    loading: false,
    status: '',
    searchElapsed: 0,
    _searchTimer: null,
    _searchSeq: 0,
    diag: null,
    _dl: {},

    recentlyAdded: [],
    recentLoading: false,

    async init() {
      await this._loadRecentlyAdded();
    },

    async _loadRecentlyAdded() {
      this.recentLoading = true;
      try {
        const data = await API.audiobooksRecentlyAdded();
        this.recentlyAdded = (data.items || []).slice(0, 12);
      } catch (e) {
        this.recentlyAdded = [];
        if (e?.status === 401) this.status = 'Your session has expired. Please sign in again.';
      }
      finally { this.recentLoading = false; }
    },

    fmtRecentWhen(ts) {
      if (!ts) return '';
      const diff = Math.max(0, Date.now() / 1000 - ts);
      if (diff < 3600)   return `${Math.round(diff / 60)}m ago`;
      if (diff < 86400)  return `${Math.round(diff / 3600)}h ago`;
      if (diff < 604800) return `${Math.round(diff / 86400)}d ago`;
      return new Date(ts * 1000).toLocaleDateString();
    },

    // Standalone PWA / service-worker awareness for diagnostics.
    get isStandalone() {
      try {
        return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
      } catch { return false; }
    },
    get debugEnabled() {
      try { return localStorage.getItem('hl_debug_api') === '1' || new URLSearchParams(location.search).get('debug') === 'api'; }
      catch { return false; }
    },
    _newCorrelationId() {
      try {
        if (crypto?.randomUUID) return crypto.randomUUID();
      } catch {}
      return `ios-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    },
    _diagBase() {
      return {
        assetVersion: window.PIMEDIA_ASSET_VERSION || '',
        origin: location.origin,
        apiBase: '/api/v1',
        standalone: this.isStandalone,
        sw: (navigator.serviceWorker && navigator.serviceWorker.controller) ? 'controlled' : 'none',
        online: navigator.onLine,
        visibility: document.visibilityState || '',
        jobId: '',
        correlationId: '',
        polls: 0,
        lastPollStatus: '',
        lastHttpStatus: '',
        elapsed: 0,
        status: 'idle',
        error: '',
      };
    },
    async copyDiagnostics() {
      if (!this.debugEnabled || !this.diag) return;
      const safe = {
        ...this.diag,
        queryLength: (this.query || '').length,
        userAgent: navigator.userAgent,
      };
      try {
        await navigator.clipboard.writeText(JSON.stringify(safe, null, 2));
        Alpine.store('app').toast('Diagnostics copied', 'ok');
      } catch {
        Alpine.store('app').toast('Could not copy diagnostics', 'warn');
      }
    },

    // AudioBookBay can take 30–90s to scrape. Holding one long fetch open is
    // unreliable on iOS Safari / installed PWAs (they abort long/background
    // requests). Instead submit a job, then poll quick endpoints that iOS
    // never kills. Each poll is a short request; the loading state always
    // clears in finally so the UI can never spin forever.
    async search() {
      if (this.loading) return;            // prevent duplicate submissions
      const q = this.query.trim();
      if (!q) return;
      const seq = ++this._searchSeq;
      this.loading = true;
      this.searchElapsed = 0;
      this.status = 'Searching AudioBookBay…';
      this.results = [];
      const correlationId = this._newCorrelationId();
      this.diag = { ...this._diagBase(), status: 'submitting', correlationId };
      clearInterval(this._searchTimer);
      const startedAt = Date.now();
      this._searchTimer = setInterval(() => {
        this.searchElapsed = Math.round((Date.now() - startedAt) / 1000);
        this.status = this.searchElapsed >= 8
          ? `Still searching AudioBookBay… ${this.searchElapsed}s`
          : `Searching AudioBookBay… ${this.searchElapsed}s`;
      }, 1000);

      try {
        const job = await API.torrentSearchJobCreate(q, this.source, 'audiobooks', 1, correlationId);
        if (!job || !job.job_id) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        this.diag.jobId = job.job_id;
        this.diag.correlationId = job.correlation_id || correlationId;
        this.diag.status = 'polling';

        const deadline = Date.now() + 120000;   // hard cap so we never poll forever
        let data = null;
        while (Date.now() < deadline) {
          if (seq !== this._searchSeq) return;   // superseded by a newer search
          await new Promise(r => setTimeout(r, 1500));
          this.diag.polls += 1;
          let poll;
          try {
            poll = await API.torrentSearchJobGet(job.job_id);
            this.diag.lastPollStatus = poll.status || '';
            this.diag.lastHttpStatus = '200';
            this.diag.elapsed = poll.elapsed || this.searchElapsed;
            if (poll.correlation_id) this.diag.correlationId = poll.correlation_id;
          } catch (pe) {
            this.diag.lastHttpStatus = pe?.status || pe?.code || 'poll-error';
            this.diag.error = this.searchErrorMessage(pe);
            // A single failed poll (e.g. transient) shouldn't abort; keep trying
            // until the deadline. A 404 means the job expired — surface that.
            if (pe?.status === 404) throw pe;
            if (pe?.status === 401) throw pe;
            continue;
          }
          if (poll.status === 'done') { data = poll; break; }
          if (poll.status === 'error') {
            throw Object.assign(new Error(poll.error || 'Audiobook search failed'),
              { status: poll.http_status, code: 'PROVIDER_UNAVAILABLE' });
          }
        }
        if (seq !== this._searchSeq) return;
        if (!data) throw Object.assign(new Error('Search timed out'), { code: 'TIMEOUT' });
        if (!Array.isArray(data.results)) throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE' });
        this.diag.status = 'done';
        this.results = data.results;
        this.status = this.results.length
          ? `${this.results.length} result${this.results.length !== 1 ? 's' : ''}`
          : 'No results found';
      } catch (e) {
        if (seq !== this._searchSeq) return;
        this.diag.status = 'error';
        this.diag.error = this.searchErrorMessage(e);
        this.diag.visibility = document.visibilityState || '';
        this.diag.online = navigator.onLine;
        const msg = this.searchErrorMessage(e);
        this.status = msg;
        Alpine.store('app').toast(msg, e?.status === 401 ? 'warn' : 'bad');
      } finally {
        if (seq === this._searchSeq) this.loading = false;
        clearInterval(this._searchTimer);
        this._searchTimer = null;
      }
    },

    searchErrorMessage(e) {
      if (e?.status === 401 || e?.auth) return 'Your session has expired. Please sign in again.';
      if (e?.status === 404) return 'Search expired before it finished. Please try again.';
      if (e?.code === 'NETWORK_ERROR') return 'Network error. Check your connection to PiMedia.';
      if (e?.code === 'TIMEOUT') return 'Audiobook search timed out. Try again from the same network.';
      if (e?.code === 'INVALID_RESPONSE') return 'Invalid response from PiMedia.';
      if ([502, 503, 504].includes(e?.status) || e?.code === 'PROVIDER_UNAVAILABLE') {
        return 'Audiobook search is currently unavailable.';
      }
      return `Error: ${e?.message || 'Audiobook search failed'}`;
    },

    dlKey(item) {
      return item.info_hash || item.title;
    },

    async download(item) {
      const key = this.dlKey(item);
      if (this._dl[key]) return;
      this._dl = { ...this._dl, [key]: true };
      try {
        await API.torrentDownload(item.magnet, item.title, 'audiobooks');
        Alpine.store('app').toast(`Queued: ${item.title}`, 'ok');
        Alpine.store('queue').poll();
      } catch (e) {
        Alpine.store('app').toast(e.message, 'bad');
      } finally {
        const d = { ...this._dl };
        delete d[key];
        this._dl = d;
      }
    },

    fmtSize: fmtBytes,
  };
}
