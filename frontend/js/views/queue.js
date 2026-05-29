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
    // Per-section collapse state (music queue groups). Persisted to
    // localStorage so the user's choice survives page reloads.
    mqCollapsed: {
      processing: false,
      queued: false,
      failed: false,
      history: true,
    },

    async init() {
      try {
        const saved = localStorage.getItem('hl_mq_collapsed');
        if (saved) this.mqCollapsed = { ...this.mqCollapsed, ...JSON.parse(saved) };
      } catch { /* ignore */ }
      await Alpine.store('queue').poll();
      await this._loadNowPlaying();
    },

    toggleMqSection(name) {
      this.mqCollapsed = { ...this.mqCollapsed, [name]: !this.mqCollapsed[name] };
      try { localStorage.setItem('hl_mq_collapsed', JSON.stringify(this.mqCollapsed)); } catch {}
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
      return Alpine.store('queue').torrentItems;
    },
    get musicItems() {
      return Alpine.store('queue').musicItems;
    },
    get ytItems() {
      return Alpine.store('queue').ytItems;
    },

    get filteredTorrent() {
      return this._filter(this.torrentItems, 'torrent');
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
      const all = this.musicItems;
      const has = (...statuses) => all.filter(i => statuses.includes((i.status || '').toUpperCase()));
      return {
        active: has('PROCESSING').length,
        queued: has('QUEUED').length,
        done:   has('DONE', 'IMPORTED').length,
        failed: has('FAILED', 'RETRY_LATER').length,
        total:  all.length,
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
    musicDismissLabel(status) {
      const s = (status || '').toUpperCase();
      return s === 'QUEUED' ? 'Cancel' : 'Remove';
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
    musicProviderLabel(item) {
      return item.providerDisplayName || item.provider || 'Music';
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
      return !!(key && this.previewOpenKey === key);
    },
    previewState(item) {
      if (!this.isMusicPreviewOpen(item)) return 'idle';
      if (this.previewLoading) return 'loading';
      if (this.previewPlaying) return 'playing';
      return 'paused';
    },
    musicPreviewStatusText(item) {
      const state = this.previewState(item);
      if (state === 'loading') return 'Loading preview';
      if (state === 'playing') return 'Preview playing';
      if (state === 'paused') return 'Preview paused';
      return item.previewAvailable ? 'Preview available' : '';
    },
    musicPreviewClock() {
      const elapsed = fmtDuration(Math.max(0, Math.floor(this.previewTime || 0)));
      const duration = this.previewDuration ? fmtDuration(Math.floor(this.previewDuration)) : '--:--';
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
      this._closeMusicPreview();
      this.previewOpenKey = key;
      this.previewAudioUrl = src;
      this.previewLoading = true;
      this.previewPlaying = false;
      this.previewTime = 0;
      this.previewDuration = Number(item.duration || item.durationSeconds || item.previewDuration || 0) || 0;
      this._previewAudioEl = null;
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
      const a = this._previewAudioEl;
      if (!a) return;
      if (a.paused) { a.play().catch(() => {}); } else { a.pause(); }
    },
    seekMusicPreview(e) {
      const canvas = e.currentTarget;
      const rect = canvas.getBoundingClientRect();
      const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const t = frac * (this.previewDuration || 0);
      this.previewTime = t;
      const a = this._previewAudioEl;
      if (a) { try { a.currentTime = t; } catch { /* noop */ } }
    },
    onMusicPreviewError() {
      if (!this.previewLoading && !this.previewAudioUrl) return;
      this._closeMusicPreview();
      Alpine.store('app').toast('Preview failed to load', 'bad');
    },
    _closeMusicPreview() {
      this._stopMusicPreviewViz();
      const a = this._previewAudioEl;
      if (a) { try { a.pause(); } catch { /* noop */ } }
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

    get hasNowPlaying() {
      return this.nowPlayingJf.length > 0 || this.nowPlayingNavi.length > 0;
    },

    _filter(items, type) {
      if (this.filterType !== 'all' && this.filterType !== type) return [];
      let result = items;
      if (this.filterStatus !== 'all') {
        if (this.filterStatus === 'active') {
          result = result.filter(i => ['queued','downloading','processing'].includes(i.status));
        } else if (this.filterStatus === 'done') {
          result = result.filter(i => ['ready','done','completed','seeding'].includes(i.status));
        } else if (this.filterStatus === 'failed') {
          result = result.filter(i => i.status === 'failed');
        }
      }
      if (this.filterText.trim()) {
        const q = this.filterText.trim().toLowerCase();
        result = result.filter(i =>
          (i.name || i.title || i.url || '').toLowerCase().includes(q)
        );
      }
      return result;
    },

    async cancelTorrent(id) {
      const key = `torrent-cancel:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentCancel(id);
        Alpine.store('app').toast('Cancelled', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async retryTorrent(id) {
      const key = `torrent-retry:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentRetry(id);
        Alpine.store('app').toast('Retrying…', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async removeTorrent(id) {
      const key = `torrent-remove:${id}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.torrentDelete(id);
        Alpine.store('app').toast('Removed', 'ok');
        await Alpine.store('queue').poll();
      } catch (e) { Alpine.store('app').toast(e.message, 'bad'); }
      finally {
        const b = { ...this._busy };
        delete b[key];
        this._busy = b;
      }
    },

    async cancelMusic(requestId) {
      const key = `music-cancel:${requestId}`;
      if (this._busy[key]) return;
      this._busy = { ...this._busy, [key]: true };
      try {
        await API.musicCancel(requestId);
        if (this.previewOpenKey === requestId) this._closeMusicPreview();
        Alpine.store('app').toast('Cancelled', 'ok');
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
