/* Watch: the user's Jellyfin library (Netflix-style home, Movies, TV, title
 * pages) and the in-app player. The player is a global store so any page can
 * open it: Alpine.store('player').play(itemId).
 *
 * Playback follows the pios web player: the server picks direct play or an
 * H.264/AAC HLS transcode, another audio track is a new stream, and text
 * subtitles arrive as WebVTT which this file renders itself (so size and
 * delay can be changed). hls.js is loaded on first use, Safari plays HLS
 * natively.
 */
(() => {
  const HLS_SRC = '/vendor/hls-1.5.17.min.js';
  const togetherBufferBytes = 96 * 1024 * 1024;
  const togetherBufferSeconds = 150;
  const PREFS_KEY = 'pm_player_prefs';
  const PLAYBACK_PREFS_KEY = 'pm_account_playback_prefs';
  const PLAYBACK_DEFAULTS = { timelinePreviews: false, skipPreviews: false, autoNextEpisode: true, autoSkipIntro: false };
  const LOCAL_POS_KEY = 'pm_offline_video_positions';
  const NEXT_SPINNER_MIN_MS = 320;
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const SUB_SIZES = [['s', 'Small'], ['m', 'Medium'], ['l', 'Large'], ['xl', 'Extra large']];
  const QUALITIES = [['auto', 'Auto (best)'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p (data saver)']];
  const SEGMENT_LABELS = { intro: 'Skip intro', recap: 'Skip recap', outro: 'Skip credits', preview: 'Skip preview', commercial: 'Skip ad' };

  const appleMobile = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const androidMobile = /Android/i.test(navigator.userAgent);
  const soundGraphs = new WeakMap();
  // Quiet dialogue gets makeup gain after compression; a second compressor
  // restrains loud peaks. Processing stays on the viewing computer, not the Pi.
  function dialogueGraph(context, source) {
    const dry = context.createGain(), wet = context.createGain();
    const speech = context.createDynamicsCompressor(), gain = context.createGain(), peaks = context.createDynamicsCompressor();
    speech.threshold.value = -24; speech.knee.value = 24; speech.ratio.value = 4;
    speech.attack.value = .003; speech.release.value = .25;
    gain.gain.value = 3;
    peaks.threshold.value = -2; peaks.knee.value = 0; peaks.ratio.value = 20;
    peaks.attack.value = .003; peaks.release.value = .1;
    dry.gain.value = 1; wet.gain.value = 0;
    source.connect(dry).connect(context.destination);
    source.connect(speech).connect(gain).connect(peaks).connect(wet).connect(context.destination);
    return {context, source, dry, wet};
  }
  window.PiMediaDialogueGraph = dialogueGraph;
  window.PiMediaWarmVideoEngine = () => appleMobile ? Promise.resolve() : loadHls().catch(() => {});
  let hlsLoading = null;
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsLoading) return hlsLoading;
    hlsLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = HLS_SRC;
      s.onload = () => resolve(window.Hls);
      s.onerror = () => { hlsLoading = null; reject(new Error('Could not load the video engine')); };
      document.head.appendChild(s);
    });
    return hlsLoading;
  }

  function readPrefs(key = PREFS_KEY) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch { return {}; }
  }
  function writePrefs(p, key = PREFS_KEY) {
    try { localStorage.setItem(key, JSON.stringify(p)); } catch { /* optional */ }
  }

  function parseTime(t) {
    const parts = t.trim().replace(',', '.').split(':').map(Number);
    while (parts.length < 3) parts.unshift(0);
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  function parseVtt(text) {
    const cues = [];
    const blocks = String(text || '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n+/);
    for (const block of blocks) {
      const lines = block.split('\n');
      const i = lines.findIndex(l => l.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const start = parseTime(a), end = parseTime(String(b).trim().split(/\s+/)[0]);
      const body = lines.slice(i + 1).join('\n').replace(/<[^>]+>/g, '').trim();
      if (body && Number.isFinite(start) && Number.isFinite(end) && end > start) cues.push({ start, end, text: body });
    }
    return cues.sort((x, y) => x.start - y.start);
  }
  function cueVtt(cues, delay) {
    const timestamp = seconds => {
      const ms = Math.round(Math.max(0, seconds) * 1000);
      const hours = String(Math.floor(ms / 3600000)).padStart(2, '0');
      return hours + new Date(ms % 3600000).toISOString().slice(13, 23);
    };
    return 'WEBVTT\n\n' + cues.filter(cue => cue.end + delay > 0).map(cue =>
      `${timestamp(cue.start + delay)} --> ${timestamp(cue.end + delay)}\n${cue.text}\n\n`
    ).join('');
  }

  function fmt(sec) {
    sec = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
  }
  function runtimeLabel(sec) {
    sec = Number(sec) || 0;
    if (!sec) return '';
    const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
    return h ? `${h} h ${m} m` : `${m} min`;
  }

  window.PiMediaWatchFmt = { fmt, runtimeLabel };

  document.addEventListener('alpine:init', () => {
    const prefs = readPrefs();

    Alpine.store('player', {
      open: false,
      loading: false,
      error: '',
      item: null,
      token: '',
      kind: '',
      duration: 0,
      current: 0,
      buffered: 0,
      paused: true,
      waiting: false,
      actionName: '',
      actionText: '',
      actionError: false,
      actionPending: false,
      volume: Number(prefs.volume ?? 1),
      muted: !!prefs.muted,
      dialogueBoost: !!prefs.dialogueBoost,
      audio: [],
      subtitles: [],
      subIndex: -1,
      cues: [],
      caption: '',
      segments: [],
      next: null,
      menu: '',
      speed: 1,
      subSize: prefs.subSize || 'm',
      subDelay: 0,
      quality: prefs.quality || 'auto',
      ...PLAYBACK_DEFAULTS,
      playbackPreferencesLoading: false,
      playbackPreferencesSaving: false,
      playbackPreferencesError: '',
      _playbackAccount: '',
      _playbackEpoch: 0,
      _playbackRead: null,
      controls: true,
      ended: false,
      upNext: 0,
      upNextDismissed: false,
      hover: null,
      scrubbing: false,
      trickplay: null,
      subsFetching: false,
      episodes: [],
      episodesSeason: '',
      _episodeTracks: null,
      fullscreen: false,
      // A copy saved on this device is playing (or waiting to play).
      local: false,
      external: null,
      inline: false,
      _videoElement: null,
      _externalRelease: null,
      _loadSerial: 0,
      _attachSerial: 0,
      // A message shown in place of the video, for saved copies that are not
      // ready yet: { message, progress, progressLabel, actions: [{ label, primary, run }] }.
      notice: null,
      SPEEDS, SUB_SIZES, QUALITIES,
      _localRetry: null,
      _localFailed: null,
      _hls: null,
      _hideTimer: null,
      _progressTimer: null,
      _upNextTimer: null,
      closing: false,
      advancing: false,
      _skipPreviewTimer: null,
      _lastReport: 0,
      _keyHandler: null,

      video() { return this._videoElement ||= document.getElementById('pmPlayerVideo'); },
      minimized: false,
      appFullscreen: false,
      miniLayer(show) {
        const root = this.root();
        if (!root?.showPopover) return;
        if (!show) {
          if (root.matches(':popover-open')) root.hidePopover();
          root.removeAttribute('popover');
          return;
        }
        Alpine.nextTick(() => {
          if (!this.open || !this.minimized || root.matches(':popover-open')) return;
          root.setAttribute('popover', 'manual');
          root.showPopover();
        });
      },
      startMobileVideoSwipe(event) {
        if (event.pointerType !== 'touch' || !event.isPrimary || this.inline || this.minimized || this.fullscreen || this._videoSwipeSettling ||
            this.menu || this.notice || !event.target.matches('video, .pmPShade')) return;
        this._mobileVideoSwipe = { id: event.pointerId, x: event.clientX, y: event.clientY, distance: 0, frame: 0 };
      },
      moveMobileVideoSwipe(event) {
        const swipe = this._mobileVideoSwipe;
        if (!swipe || swipe.id !== event.pointerId) return;
        const down = event.clientY - swipe.y;
        if (!swipe.distance && (down < -8 || Math.abs(event.clientX - swipe.x) > Math.max(10, down))) {
          this._mobileVideoSwipe = null;
          return;
        }
        swipe.distance = Math.max(0, down - 8);
        if (swipe.frame || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        swipe.frame = requestAnimationFrame(() => {
          swipe.frame = 0;
          const root = this.root();
          if (root) root.style.translate = swipe.distance ? `0 ${swipe.distance}px` : '';
        });
      },
      async endMobileVideoSwipe(event) {
        const swipe = this._mobileVideoSwipe;
        if (!swipe || swipe.id !== event.pointerId) return;
        this._mobileVideoSwipe = null;
        if (swipe.frame) cancelAnimationFrame(swipe.frame);
        const down = event.clientY - swipe.y;
        const close = event.type === 'pointerup' && down > 65 && down > Math.abs(event.clientX - swipe.x);
        const root = this.root();
        if (!root?.style.translate && !swipe.distance) { if (close) this.backFromVideo(); return; }
        this._videoSwipeSettling = true;
        let animation;
        try {
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches && root?.animate) {
            animation = root.animate([
              { translate: `0 ${swipe.distance}px`, opacity: 1 },
              { translate: close ? `0 ${Math.max(window.innerHeight * .38, swipe.distance + 80)}px` : '0 0', opacity: close ? 0 : 1 },
            ], { duration: close ? 240 : 200, easing: 'cubic-bezier(.22,.75,.22,1)', fill: 'forwards' });
            await animation.finished;
          }
          if (close && this.open && !this.closing && !this.minimized) {
            await this.backFromVideo();
            await Alpine.nextTick();
          }
        } catch { /* Player closed while the gesture settled. */ }
        finally {
          if (root) root.style.translate = '';
          animation?.cancel();
          this._videoSwipeSettling = false;
        }
      },
      miniControls: false,
      miniClosing: false,
      miniCorner: 'bottom-right',
      startMiniDrag(event) {
        if (!event.isPrimary || event.button !== 0 || this.miniClosing ||
            !event.target.matches('.watch-mini-reveal')) return;
        this.miniAnimation?.cancel();
        this._miniDrag = {
          id: event.pointerId, x: event.clientX, y: event.clientY,
          rect: this.root().getBoundingClientRect(), moved: false,
        };
        event.target.setPointerCapture(event.pointerId);
      },
      moveMiniDrag(event) {
        const drag = this._miniDrag;
        if (!drag || drag.id !== event.pointerId) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 8) return;
        drag.moved = true;
        const { rect } = drag;
        const x = Math.max(-rect.left, Math.min(document.documentElement.clientWidth - rect.right, dx));
        const y = Math.max(-rect.top, Math.min(window.innerHeight - rect.bottom, dy));
        this.root().style.translate = `${x}px ${y}px`;
      },
      endMiniDrag(event) {
        const drag = this._miniDrag;
        if (!drag || drag.id !== event.pointerId) return;
        this._miniDrag = null;
        if (!drag.moved) return;
        const root = this.root();
        const from = root.getBoundingClientRect();
        root.style.translate = '';
        if (event.type === 'pointerup') {
          const side = from.left + from.width / 2 < document.documentElement.clientWidth / 2 ? 'left' : 'right';
          const phone = document.documentElement.classList.contains('pm3-on');
          const edge = !phone && from.top + from.height / 2 < window.innerHeight / 2 ? 'top' : 'bottom';
          this.miniCorner = `${edge}-${side}`;
          if (phone) root.style.setProperty('--mini-y', `${from.top}px`);
          this._miniDragClick = true;
          setTimeout(() => { this._miniDragClick = false; }, 0);
        }
        Alpine.nextTick(() => {
          if (!this.minimized || this._miniDrag || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
          const to = root.getBoundingClientRect();
          this.miniAnimation = root.animate([
            { translate: `${from.left - to.left}px ${from.top - to.top}px` },
            { translate: '0px 0px' },
          ], { duration: 210, easing: 'cubic-bezier(.22,.75,.22,1)' });
        });
      },
      backFromVideo() {
        if (this.fullscreen) return this.toggleFullscreen();
        const video = this.video();
        if (video && !video.paused && !this.ended && !this.error && !this.notice) return this.minimizeVideo();
        return this.close();
      },
      minimizeVideo() {
        if (!this.open || this.minimized || this.closing || this.fullscreen) return;
        const root = this.root();
        const video = this.video();
        this.minimized = true;
        this.miniControls = false;
        this.presentExternal(null);
        this.external?.onMinimize?.();
        this.miniLayer(true);
        document.documentElement.classList.remove('pm-player-open');
        root.toggleAttribute('data-ios', appleMobile);
        root.style.setProperty('--watch-aspect', video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9);
        this.miniAnimation?.cancel();
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
          this.miniAnimation = root.animate([
            { opacity: 0, transform: 'translateY(12px) scale(.96)' },
            { opacity: 1, transform: 'none' },
          ], { duration: 180, easing: 'cubic-bezier(.22,.75,.22,1)' });
        }
      },
      async expandVideo() {
        if (!this.minimized || this.miniClosing || this.closing) return;
        const root = this.root();
        const from = root.getBoundingClientRect();
        const external = this.external;
        let slot = external?.inlineSlot;
        const slotAvailable = () => slot?.isConnected &&
          (external?.inlineReady?.() ?? !!slot.getRootNode().host?.getClientRects().length);
        if (document.documentElement.classList.contains('pm3-on') && external?.restoreInline && !slotAvailable()) {
          if (this.restoringInline) return;
          this.restoringInline = true;
          try { await external.restoreInline(); }
          catch {
            Alpine.store('app')?.toast?.('Couldn’t reopen the YouTube video. Try expanding it again.', 'bad', { record: false });
            return;
          }
          finally { this.restoringInline = false; }
          if (this.external?.resolve !== external.resolve || !this.minimized ||
              !this.open || this.closing || this.miniClosing) return;
          slot = this.external.inlineSlot;
          if (!slotAvailable()) {
            Alpine.store('app')?.toast?.('Couldn’t reopen the YouTube video. Try expanding it again.', 'bad', { record: false });
            return;
          }
        }
        this.miniAnimation?.cancel();
        this.minimized = false;
        this.miniControls = false;
        this.miniLayer(false);
        if (slotAvailable()) {
          external.onExpand?.();
          this.presentExternal(slot);
          this.syncVideoAspect();
        } else this.presentExternal(null);
        await Alpine.nextTick();
        if (!this.open || this.minimized || this.closing || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const to = root.getBoundingClientRect();
        if (!to.width || !to.height) return;
        this.miniAnimation = root.animate([
          { transformOrigin: 'top left', transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
          { transformOrigin: 'top left', transform: 'none' },
        ], { duration: 300, easing: 'cubic-bezier(.22,.75,.22,1)' });
      },
      async closeMiniVideo() {
        if (!this.minimized || this.miniClosing) return;
        this.miniClosing = true;
        this.miniControls = false;
        const root = this.root();
        this.miniAnimation?.cancel();
        try {
          if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            this.miniAnimation = root.animate([
              { opacity: 1, transform: 'none' },
              { opacity: 0, transform: 'translate(8px, 12px) scale(.88)' },
            ], { duration: 220, easing: 'ease-in', fill: 'forwards' });
            await this.miniAnimation.finished.catch(() => {});
          }
          if (this.minimized) await this.close();
        } finally {
          this.miniAnimation?.cancel();
          this.miniClosing = false;
        }
      },
      presentExternal(slot) {
        const video = this.video();
        const root = this.root();
        if (!video || !root) return;
        if (!this.minimized) this.miniLayer(false);
        const resume = !video.paused && !video.ended;
        Alpine.mutateDom(() => {
          if (!this._playerAnchor) {
            this._playerAnchor = document.createComment('Atrium player');
            root.before(this._playerAnchor);
          }
          if (slot && root.parentElement !== slot) slot.append(root);
          if (!slot && this._playerAnchor.nextSibling !== root) this._playerAnchor.after(root);
        });
        this.inline = !!slot;
        this.menu = '';
        document.documentElement.classList.toggle('pm-player-open', this.open && !this.inline && !this.minimized);
        if (resume && video.paused) video.play().catch(() => {});
        this.poke();
      },
      toggleTheater() {
        const external = this.external;
        if (!external?.setTheater || this.fullscreen) return;
        external.theater = !external.theater;
        external.setTheater(external.theater);
      },
      root() { return this._rootElement ||= document.getElementById('pmPlayer'); },
      fmt, runtimeLabel,

      title() {
        const it = this.item || {};
        return it.type === 'episode' ? (it.series_title || it.title) : (it.title || '');
      },
      subtitle() {
        const it = this.item || {};
        if (it.type === 'episode') return [it.code, it.title].filter(Boolean).join(' · ');
        if (it.type === 'youtube') return it.channel || 'YouTube';
        const line = [it.year, runtimeLabel(it.runtime_seconds)].filter(Boolean).join(' · ');
        return line || (this.local ? 'Saved on this device' : '');
      },
      chipLabel() {
        if (this.external) return 'YouTube';
        if (this.local) return 'On this device';
        return this.kind === 'file' ? 'Direct play' : (this.quality === 'auto' ? 'Streaming' : this.qualityLabel());
      },
      pct() { return this.duration ? Math.min(100, this.timelinePosition() / this.duration * 100) : 0; },
      bufferedPct() { return this.duration ? Math.min(100, this.buffered / this.duration * 100) : 0; },
      remaining() { return '−' + fmt(Math.max(0, this.duration - this.current)); },
      activeSegment(t = this.current) {
        return this.segments.find(s => t >= s.start && t < s.end - 1) || null;
      },
      skipLabel() {
        if (this.skipPending) return this._skipActionLabel;
        const segment = this.activeSegment();
        return segment ? (SEGMENT_LABELS[segment.type] || 'Skip') : '';
      },
      selectedAudio() { return this.audio.find(a => a.selected) || this.audio[0] || null; },
      selectedSub() { return this.subtitles.find(s => s.index === this.subIndex) || null; },
      trackChoice(track) {
        if (!track) return null;
        const { language, label, title, role, channels, codec, forced, hearing_impaired, external } = track;
        return { language, label, title, role, channels, codec, forced, hearing_impaired, external };
      },
      audioLabel(a) { return [a.language && a.label && !a.label.toLowerCase().includes(String(a.language).toLowerCase()) ? a.language : '', a.label].filter(Boolean).join(' '); },
      speedLabel() { return this.speed === 1 ? 'Normal' : this.speed + '×'; },
      subSizeLabel() { return (SUB_SIZES.find(s => s[0] === this.subSize) || SUB_SIZES[1])[1]; },
      qualityLabel() { return (QUALITIES.find(q => q[0] === this.quality) || QUALITIES[0])[1]; },
      upNextVisible() {
        if (!this.next || this.upNextDismissed || !this.duration) return false;
        if (this.ended) return true;
        if (this.external) return false;
        const outro = this.segments.find(s => s.type === 'outro');
        const at = outro ? outro.start : this.duration - 25;
        return this.current >= at && this.current < this.duration;
      },
      upNextItem() {
        return this.controlBusy('next') && this._upNextActionItem
          ? this._upNextActionItem : this.upNextVisible() ? this.next : null;
      },
      markers() {
        return this.duration ? this.segments.filter(s => s.start < this.duration).map(s => ({
          type: s.type, left: s.start / this.duration * 100, width: Math.max(0.4, (Math.min(s.end, this.duration) - s.start) / this.duration * 100),
        })) : [];
      },

      async play(itemId, opts = {}) {
        if (!itemId || this.closing) return;
        const previousAccount = this._playbackAccount;
        const playbackAccount = this.usePlaybackAccount();
        if (!this.open || previousAccount !== playbackAccount) this.refreshPlaybackPreferences();
        this.applyDialogueBoost(this.dialogueBoost);
        const together = Alpine.store('watchTogether');
        const media = { kind: opts.external ? 'youtube' : 'library', id: itemId, title: opts.item?.title || '' };
        if (together?.session && !opts.together &&
            (together.session.media.id !== itemId || together.session.media.kind !== media.kind)) {
          return together.select(media, opts);
        }
        this._togetherReload = !!together?.session;
        const newViewing = !this.open || itemId !== this.item?.id || this.ended;
        Alpine.store('previewPlayer')?.pauseForVideo();
        if (this.open && (this.token || this.local || this.external)) {
          const keepInline = !!opts.external?.inlineSlot && opts.external.inlineSlot === this.external?.inlineSlot;
          const changingVideo = itemId !== this.item?.id;
          const advancing = changingVideo && itemId === this.next?.id && !this.external;
          await this._stop(advancing ? 'advance' : 'stop', keepInline, changingVideo);
          if (!this.open || this.closing) { this._togetherReload = false; return; }
        }
        this._clearLocal();
        if (newViewing) this._introSkipped = false;
        this._youtubeRecovered = !!opts.recovering;
        this._youtubeSourceId = '';
        const load = ++this._loadSerial;
        this._subtitleRequest = (this._subtitleRequest || 0) + 1;
        this._resumeSubtitleIndex = null;
        this.external = opts.external || null;
        Object.assign(this, {
          open: true, loading: true, waiting: false, error: '', item: opts.item || null, ended: false, upNext: 0, upNextDismissed: false,
          menu: '', current: Number(opts.start || 0), duration: 0, buffered: 0, cues: [], caption: '', subtitles: [], subIndex: -1, segments: [], next: null,
          subDelay: opts.subDelay ?? 0, speed: 1, episodes: [], episodesSeason: '', trickplay: null, hover: null, scrubbing: false, subsFetching: false,
        });
        if (opts.keepMini && this.minimized) {
          opts.external?.onMinimize?.();
          this.presentExternal(null);
        } else {
          this.minimized = false;
          this.miniControls = false;
          if (!this.fullscreen) this.presentExternal(opts.external?.inlineSlot?.isConnected ? opts.external.inlineSlot : null);
        }
        this._bindKeys();
        this.poke();
        try {
          if (together?.session && ['480p','720p'].includes(this.quality)) this.quality = 'auto';
          const body = { quality: this.quality };
          const room = together?.session;
          if (!opts.external && room?.media.kind === 'library' && room.media.id === itemId) body.room_id = room.id;
          const account = API.cacheIdentity?.(true) || localStorage.getItem('hl_token') || '';
          const prior = this._episodeTracks?.account === account ? this._episodeTracks : null;
          if (!opts.external && prior && opts.keepSub == null) {
            const { series_id, audio, subtitle } = prior;
            body.episode_tracks = { series_id, audio, subtitle, subtitle_pending: !!prior.subtitlePending };
          }
          if (opts.audio_index != null) body.audio_index = opts.audio_index;
          if (opts.rememberAudio) body.remember_audio = true;
          if (opts.start != null) body.start_seconds = opts.start;
          if (opts.replace_token) body.replace_token = opts.replace_token;
          if (opts.external && window.MediaSource && !(appleMobile && this.video()?.canPlayType('application/vnd.apple.mpegurl'))) {
            loadHls().catch(() => {});
          }
          const data = opts.external ? await opts.external.resolve(Number(opts.start || 0), !!(opts.recovering || opts.fresh), opts.avoidSource || '') : await API.watchPlay(itemId, body);
          if (!this.open || this.closing || load !== this._loadSerial) {
            if (opts.external) data.release?.();
            return;
          }
          this.item = data.item;
          this.token = opts.external ? '' : data.token;
          this._historyReports = !!data.history_reports;
          this._historySequence = 0;
          this._lastReport = 0;
          this._checkpoint = null;
          this.current = Number(data.start_seconds || 0);
          this._historyPosition = this.current;
          this._seekToEnd = false;
          this._endedEarly = false;
          this._finishingCredits = false;
          if (opts.external) {
            this._externalRelease = data.release;
            this._youtubeSourceId = data.source_id || '';
            this.external.subscribed = !!data.subscribed;
            this.external.qualities = data.qualities || [];
            this.external.height = data.height;
            if (opts.external.quality && data.height && data.height !== opts.external.quality) {
              Alpine.store('app')?.toast?.(`This video is currently available at ${data.height}p.`, 'info');
            }
          }
          this.kind = data.kind;
          this.duration = Number(data.duration || 0);
          this.audio = data.audio || [];
          this.subtitles = data.subtitles || [];
          this.segments = data.segments || [];
          this.trickplay = data.trickplay || null;
          this.next = data.next || null;
          await this._attach(data.url, data.kind, Number(data.start_seconds || 0));
          if (!this.open || this.closing || load !== this._loadSerial) return;
          if ((appleMobile || androidMobile) && this.item?.type === 'youtube') {
            const audioUrl = data.background_audio_url || data.url;
            if (audioUrl) this.prepareBackgroundAudio(audioUrl);
          }
          const audioLanguage = this.selectedAudio()?.language;
          const subtitleLanguage = opts.subLanguage || readPrefs().subLang ||
            (!opts.external && audioLanguage && !/^(eng|en(?:-|$))/i.test(audioLanguage) ? 'eng' : '');
          const preference = data.subtitle_preference;
          if (opts.keepSub != null) this.setSub(opts.keepSub, false);
          else if (data.episode_subtitle_index != null) {
            this.setSub(data.episode_subtitle_index, false, true);
            if (data.subtitle_preference === null) this._resumeSubtitleIndex = -1;
          }
          else this._autoSub(subtitleLanguage || undefined);
          const seriesId = this.item?.type === 'episode' ? this.item.series_id : '';
          if (seriesId) {
            const saved = data.episode_tracks || {};
            const previous = prior?.series_id === seriesId ? prior : null;
            const choices = {
              audio: previous ? previous.audio : this.trackChoice(this.selectedAudio()),
              subtitle: previous ? previous.subtitle : this.trackChoice(this.selectedSub()),
              ...saved, account, series_id: seriesId, subtitlePending: previous?.subtitlePending,
            };
            if (opts.rememberAudio && !Object.hasOwn(saved, 'audio')) choices.audio = this.trackChoice(this.selectedAudio());
            if (choices.subtitlePending) choices.subtitle = previous.subtitle;
            this._episodeTracks = choices;
          }
          const wantedLanguage = preference?.language || subtitleLanguage || (data.can_fetch_subtitles ? 'eng' : '');
          if (!opts.external && opts.keepSub == null && preference !== null && data.token &&
              /^[a-z]{3}$/.test(wantedLanguage) && !this._preferredSub(wantedLanguage)) {
            this._fetchMissingSubs(data.token, wantedLanguage, preference, !!(preference || subtitleLanguage));
          }
        } catch (e) {
          if (load !== this._loadSerial || this.closing) return;
          this.loading = false;
          this.error = e?.message || 'This title could not be played.';
          if (this.controlBusy('audio') || this.controlBusy('quality')) this.failAction(this.error);
        } finally {
          this._togetherReload = false;
          if (together?.session) together.sync();
        }
      },

      // A copy saved on this device (see PiMediaOffline): same player, no
      // server session. The position is kept per copy in localStorage.
      // opts.retry() reopens the copy after an error; opts.onFailed(code)
      // may return a notice (see showNotice) that replaces the error.
      async playLocal(url, opts = {}) {
        this.applyDialogueBoost(this.dialogueBoost);
        if (Alpine.store('watchTogether')?.session && !await Alpine.store('watchTogether').leave()) return;
        if (!url) return;
        this.refreshPlaybackPreferences();
        this.minimized = false;
        this.miniLayer(false);
        Alpine.store('previewPlayer')?.pauseForVideo();
        if (this.open) await this._stop('stop');
        const key = opts.key || url;
        let start = 0;
        try { start = Number(JSON.parse(localStorage.getItem(LOCAL_POS_KEY) || '{}')[key] || 0); } catch {}
        Object.assign(this, {
          open: true, loading: true, waiting: false, error: '', item: opts.item || { title: 'Offline video' }, ended: false, upNext: 0, upNextDismissed: true,
          menu: '', current: start, duration: 0, buffered: 0, cues: [], caption: '', segments: [], next: null,
          subDelay: 0, speed: 1, episodes: [], episodesSeason: '', token: '', kind: 'file', audio: [], subtitles: opts.subtitles || [], subIndex: -1,
          trickplay: null, hover: null, scrubbing: false, subsFetching: false, local: true, notice: null,
        });
        this._local = { key, url };
        this._localRetry = typeof opts.retry === 'function' ? opts.retry : null;
        this._localFailed = typeof opts.onFailed === 'function' ? opts.onFailed : null;
        document.documentElement.classList.add('pm-player-open');
        this._bindKeys();
        this.poke();
        try {
          await this._attach(url, 'file', start);
          if (this.local && this._local?.url === url) this._autoSub();
        } catch (e) {
          this.loading = false;
          this.error = e?.message || 'This video could not be played.';
        }
      },

      // Shows the player with a message instead of a video: a saved copy
      // that is still being made playable, or one this device cannot play.
      async showNotice(item, notice = {}) {
        if (this.open && !this.notice) await this._stop('stop');
        this.minimized = false;
        this.miniLayer(false);
        Object.assign(this, {
          open: true, loading: false, waiting: false, error: '', item: item || this.item || { title: 'Offline video' },
          ended: false, menu: '', current: 0, duration: 0, buffered: 0, cues: [], caption: '', segments: [], next: null,
          token: '', kind: 'file', audio: [], subtitles: [], trickplay: null, hover: null, local: true, controls: true,
          notice: { message: '', progress: null, progressLabel: '', actions: [], ...notice },
        });
        document.documentElement.classList.add('pm-player-open');
        this._bindKeys();
      },
      updateNotice(patch = {}) {
        if (this.open && this.notice) this.notice = { ...this.notice, ...patch };
      },
      async runNoticeAction(action) {
        try { await action?.run?.(); } catch (e) { Alpine.store('app')?.toast?.(e?.message || 'That did not work.', 'bad'); }
      },
      canRetry() { return (!this.local || !!this._localRetry) && !this.external?.unavailable; },
      retry() {
        const together = Alpine.store('watchTogether');
        if (together?.session && together.prepareTimedOut) {
          together.retryPreparation();
          return;
        }
        if (this.external) {
          this.play(this.item?.id, { item: this.item, start: this.current, external: this.external, fresh: true, avoidSource: this._youtubeSourceId });
          return;
        }
        if (this.local) {
          const again = this._localRetry;
          if (again) { this.error = ''; again(); }
          return;
        }
        this.play(this.item?.id, { item: this.item, start: this.current });
      },
      _clearLocal() {
        this.local = false;
        this.notice = null;
        this._localRetry = null;
        this._localFailed = null;
      },

      _saveLocalPosition() {
        if (!this._local) return;
        try {
          const rows = JSON.parse(localStorage.getItem(LOCAL_POS_KEY) || '{}') || {};
          const v = this.video();
          const pos = v?.currentTime || this.current || 0;
          const dur = v?.duration || this.duration || 0;
          if (dur && pos / dur > 0.95) delete rows[this._local.key];
          else rows[this._local.key] = Math.floor(pos);
          localStorage.setItem(LOCAL_POS_KEY, JSON.stringify(rows));
        } catch { /* optional */ }
        if (String(this._local.url).startsWith('blob:')) { try { URL.revokeObjectURL(this._local.url); } catch {} }
        this._local = null;
      },

      configureTogetherBuffer(enabled) {
        const hls = this._hls;
        if (!hls) return;
        const fields = ['maxBufferLength', 'maxMaxBufferLength', 'maxBufferSize', 'backBufferLength'];
        if (enabled) {
          hls._atriumBufferDefaults ||= Object.fromEntries(fields.map(k => [k, hls.config[k]]));
          Object.assign(hls.config, {maxBufferLength:90, maxMaxBufferLength:togetherBufferSeconds,
            maxBufferSize:togetherBufferBytes, backBufferLength:15});
        } else if (hls._atriumBufferDefaults) {
          Object.assign(hls.config, hls._atriumBufferDefaults); delete hls._atriumBufferDefaults;
        }
      },

      async _attach(url, kind, start, recovery = null) {
        const v = this.video();
        if (!v) throw new Error('Player is not ready');
        this._detach(!!recovery);
        this._streamUrl = url;
        const attachment = this._attachSerial;
        if (recovery) this._actionAttachment = attachment;
        v.volume = this.volume;
        v.muted = this.muted;
        v.playbackRate = this.speed;
        const nativeHls = v.canPlayType('application/vnd.apple.mpegurl');
        // Use controllable buffering for HLS where MSE is available.
        // Mobile Safari keeps its native HLS stack.
        const preferMse = kind !== 'file' && !!window.MediaSource && !(appleMobile && nativeHls && !this._youtubeRecovered);
        let Hls = preferMse ? await loadHls().catch(() => null) : null;
        if (attachment !== this._attachSerial || recovery && this._seekRecovery !== recovery) return;
        if (this._youtubeRecovered) this._youtubeRecovering = false;
        if (kind === 'file' || (nativeHls && !Hls?.isSupported())) {
          const seek = () => {
            if (attachment === this._attachSerial && start > 0 && (!recovery || this._seekRecovery === recovery)) v.currentTime = start;
          };
          v.addEventListener('loadedmetadata', seek, { once: true });
          v.src = url;
        } else {
          Hls ||= await loadHls();
          if (attachment !== this._attachSerial || recovery && this._seekRecovery !== recovery) return;
          if (!Hls?.isSupported()) throw new Error('This browser cannot play streamed video.');
          const hls = new Hls({ startPosition: start > 0 ? start : -1, enableWorker: false, maxBufferLength: 40, backBufferLength: 60 });
          this._hls = hls;
          this.configureTogetherBuffer(!!Alpine.store('watchTogether')?.session);
          hls.on(Hls.Events.FRAG_BUFFERED, (_event, {frag, stats}) => {
            // A single media playlist may have no advertised bitrate. hls.js
            // uses only maxBufferLength in that case, so estimate from chunks.
            if (!hls._atriumBufferDefaults || hls.levels?.[hls.loadLevel]?.maxBitrate ||
                frag.type !== 'main' || !Number.isFinite(frag.duration) || frag.duration <= 0 || !stats.loaded) return;
            const bitrate = stats.loaded * 8 / frag.duration;
            hls._atriumBitrate = hls._atriumBitrate ? .8 * hls._atriumBitrate + .2 * bitrate : bitrate;
            if (!v.paused && v.playbackRate > 0) {
              const seconds = Math.floor(togetherBufferBytes * 8 / hls._atriumBitrate);
              hls.config.maxBufferLength = Math.max(90, Math.min(togetherBufferSeconds, seconds));
            }
          });
          hls.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal || attachment !== this._attachSerial) return;
            if (this.item?.type === 'youtube' && this.external) { this.recoverYoutube(); return; }
            if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
            this.error = d.type === Hls.ErrorTypes.NETWORK_ERROR ? 'The video stopped loading. Check the server and try again.' : 'This video could not be played.';
            this.loading = false;
            if (this.actionPending) this.failAction(this.error);
          });
          hls.loadSource(url);
          hls.attachMedia(v);
        }
        this._playbackClock = v.currentTime;
        if (recovery && this.cues.length) this.prepareCaptionClock();
        this.armYoutubeStall();
        this.observePlaybackFrame();
        if (Alpine.store('watchTogether')?.session || recovery && !recovery.resume) {
          // Loading a room stream is preparation, not an instruction to play.
          // In particular, don't block readiness reporting on a pending play().
          this.clearYoutubeStall();
          this.loading = false;
          this._startProgress();
          return;
        }
        if (this.item?.type === 'youtube') {
          try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
        }
        try {
          await v.play();
          if (attachment === this._attachSerial && !v.paused && !v.seeking && v.readyState >= 3) this.onPlaying();
        } catch (error) {
          if (attachment === this._attachSerial) {
            this.paused = true;
            if (error?.name === 'NotAllowedError') {
              this.loading = this.waiting = false;
              this.clearYoutubeStall();
              if (this.controlBusy('next')) this.failAction('Tap Play to start the episode');
            }
          }
        }
        if (attachment === this._attachSerial) this._startProgress();
      },

      prepareBackgroundAudio(url) {
        const video = this.video();
        if (!video) return;
        const audio = document.createElement('audio');
        audio.hidden = true;
        audio.preload = 'metadata';
        document.body.append(audio);
        this._backgroundAudio = audio;
        const hls = url.includes('.m3u8') && !audio.canPlayType('application/vnd.apple.mpegurl');
        const ready = hls ? loadHls().then(Hls => {
          if (this._backgroundAudio !== audio || !Hls?.isSupported()) return false;
          const engine = new Hls({ maxBufferLength: 12 });
          this._backgroundHls = engine;
          engine.loadSource(url);
          engine.attachMedia(audio);
          return true;
        }).catch(() => false) : Promise.resolve(true);
        if (!hls) audio.src = url;

        const events = new AbortController();
        this._backgroundEvents = events;
        let transition = 0;
        const sync = async inBackground => {
          if (inBackground) {
            if (this._backgroundActive || this.paused || video.muted || !video.volume || video.ended) return;
            const turn = ++transition;
            const position = video.currentTime;
            this._backgroundActive = true;
            const canPlay = await ready;
            if (events.signal.aborted || transition !== turn) return;
            if (!canPlay || this.paused) {
              this._backgroundActive = false;
              if (video.paused && !this.paused) this.onPause(false);
              return;
            }
            try {
              if (Number.isFinite(position)) audio.currentTime = position;
              audio.playbackRate = video.playbackRate;
              audio.volume = video.volume;
              await audio.play();
              if (!events.signal.aborted && transition === turn) video.pause();
            } catch {
              if (!events.signal.aborted && transition === turn) {
                this._backgroundActive = false;
                if (video.paused) this.onPause(false);
              }
            }
          } else if (this._backgroundActive) {
            transition++;
            const resume = !this.paused && !audio.ended;
            this._backgroundActive = false;
            if (audio.readyState > 0) video.currentTime = audio.currentTime;
            audio.pause();
            if (resume) video.play().catch(() => this.onPause(false));
            else this.onPause(false);
          }
        };
        this._syncBackgroundAudio = sync;
        const opts = { signal: events.signal };
        document.addEventListener('visibilitychange', () => sync(document.hidden), opts);
        window.addEventListener('atrium:will-background', () => sync(true), opts);
        window.addEventListener('atrium:did-foreground', () => sync(false), opts);
        audio.addEventListener('ended', () => { if (this._backgroundActive) this.onEnded(); }, opts);
        audio.addEventListener('play', () => {
          if (!this._backgroundActive) return;
          this.paused = false;
          this._setSessionState('playing');
        }, opts);
        audio.addEventListener('pause', () => {
          if (this._backgroundActive && !audio.ended) this.onPause(false);
        }, opts);
        audio.addEventListener('timeupdate', () => { if (this._backgroundActive) this.onTime(); }, opts);
        if (document.hidden) sync(true);
      },

      activeMedia() {
        return this._backgroundActive ? this._backgroundAudio : this.video();
      },

      _detach(keepSeek = false) {
        this._subtitleRequest = (this._subtitleRequest || 0) + 1;
        this._streamUrl = '';
        if (!keepSeek) this.clearSeek();
        if (this._backgroundAudio) {
          this._backgroundEvents?.abort();
          this._backgroundEvents = null;
          this._syncBackgroundAudio = null;
          this._backgroundActive = false;
          this._backgroundHls?.destroy();
          this._backgroundHls = null;
          this._backgroundAudio.pause();
          this._backgroundAudio.removeAttribute('src');
          this._backgroundAudio.load();
          this._backgroundAudio.remove();
          this._backgroundAudio = null;
        }
        this.cancelPlaybackFrame();
        this.clearYoutubeStall();
        this.clearCaptionClock();
        this.clearNativeCaptions();
        this._attachSerial++;
        const v = this.video();
        if (this._hls) { try { this._hls.destroy(); } catch {} this._hls = null; }
        if (v) { v.removeAttribute('src'); try { v.load(); } catch {} }
      },

      _preferredSub(language) {
        const matches = this.subtitles.filter(s => !language || s.language === language);
        return matches.find(s => !s.forced && !s.external) || matches.find(s => !s.forced)
          || matches.find(s => !s.external) || matches[0];
      },

      _autoSub(language = readPrefs().subLang) {
        if (language) {
          const match = this._preferredSub(language);
          if (match) return this.setSub(match.index, false);
        }
        const forced = this.subtitles.find(s => s.forced && !s.external) || this.subtitles.find(s => s.forced);
        const defaults = this.subtitles.filter(s => s.default);
        const initial = forced || defaults.find(s => !s.external) || defaults[0];
        const embedded = initial?.external && !initial.forced && initial.language
          ? this.subtitles.find(s => !s.external && !s.forced && s.language === initial.language) : null;
        this.setSub((embedded || initial)?.index ?? -1, false);
        if (!initial && this.subtitles.length) this._resumeSubtitleIndex = -1;
      },

      rememberSubtitle(track, request) {
        const prefs = readPrefs();
        prefs.subLang = track?.language || '';
        writePrefs(prefs);
        const selection = this._episodeTracks;
        if (this.local || this.external || !this.item?.series_id || selection?.series_id !== this.item.series_id) return;
        const subtitle = this.trackChoice(track);
        selection.subtitle = subtitle;
        if (!API.watchRememberSubtitle) return;
        selection.subtitlePending = request;
        const streamToken = this.token;
        const index = track?.index ?? -1;
        const save = (this._subtitlePreferenceSave || Promise.resolve()).then(() => {
          const account = API.cacheIdentity?.(true) || localStorage.getItem('hl_token') || '';
          if (account !== selection.account) return;
          return API.watchRememberSubtitle(selection.series_id, subtitle, streamToken, index);
        });
        this._subtitlePreferenceSave = save.catch(() => {});
        save.then(() => {
          if (this._episodeTracks?.subtitlePending === request) this._episodeTracks.subtitlePending = null;
        }).catch(() => {
          if (this._episodeTracks?.subtitlePending === request) {
            Alpine.store('app')?.toast?.('Could not save the subtitle choice to your account.', 'warn');
          }
        });
      },

      async setSub(index, remember = true, allowFallback = false) {
        const request = this._subtitleRequest = (this._subtitleRequest || 0) + 1;
        this._resumeSubtitleIndex = null;
        this.subIndex = index;
        this.clearCaptionClock();
        if (this.video()?.webkitDisplayingFullscreen) this.prepareNativeCaptions();
        this._nativeCaptionTracks?.forEach(({ element, track }) => {
          element.track.mode = track.index === index ? 'showing' : 'disabled';
        });
        this.cues = [];
        this.caption = '';
        const sub = this.selectedSub();
        if (!sub) {
          if (remember && index < 0) {
            this._resumeSubtitleIndex = -1;
            this.rememberSubtitle(null, request);
          }
          return;
        }
        try {
          let text = sub.text;
          if (!text) {
            const res = await fetch(sub.url, { cache: 'no-store' });
            if (!res.ok) throw new Error();
            text = await res.text();
          }
          if (request !== this._subtitleRequest || this.selectedSub()?.url !== sub.url || this.subIndex !== index) return;
          this.cues = parseVtt(text);
          if (!this.cues.length) throw new Error('No subtitle cues');
          this._resumeSubtitleIndex = index;
          this.prepareCaptionClock();
          this._tickCaption();
          if (remember) this.rememberSubtitle(sub, request);
        } catch {
          if (request === this._subtitleRequest && this.subIndex === index) {
            if (allowFallback && sub.language) {
              const alternatives = this.subtitles.filter(track => track.index !== index && track.language === sub.language
                && !!track.forced === !!sub.forced && (!sub.role || track.role === sub.role));
              const alternative = alternatives.find(track => !!track.hearing_impaired === !!sub.hearing_impaired) || alternatives[0];
              if (alternative) return this.setSub(alternative.index, false);
            }
            this.subIndex = -1;
            Alpine.store('app')?.toast?.('Those subtitles could not be loaded.', 'warn');
          }
        }
      },

      // Search only for the missing language. Keep a local choice made while
      // the provider is still looking and expose any new track in the menu.
      async _fetchMissingSubs(token, language, trackChoice, autoSelect) {
        const request = this._subtitleRequest;
        this.subsFetching = true;
        try {
          const data = await API.watchFetchSubtitles(token, language);
          if (this.token !== token || !data?.subtitles?.length) return;
          this.subtitles = data.subtitles;
          const matches = this.subtitles.filter(s => s.language === language);
          if (!matches.length) return;
          if (autoSelect && request === this._subtitleRequest) {
            const compatible = trackChoice ? matches.filter(s => !!s.forced === !!trackChoice.forced &&
              (!trackChoice.role || s.role === trackChoice.role)) : [];
            const match = trackChoice
              ? compatible.find(s => !!s.hearing_impaired === !!trackChoice.hearing_impaired) || compatible[0]
              : this._preferredSub(language);
            if (match) {
              this.setSub(match.index, false);
              if (!trackChoice && this.item?.series_id === this._episodeTracks?.series_id && this._episodeTracks) {
                this._episodeTracks.subtitle = this.trackChoice(match);
              }
            }
          }
          Alpine.store('app')?.toast?.('Subtitles found for this title.', 'ok');
        } catch { /* optional: the title just stays without subtitles */ }
        finally { if (this.token === token) this.subsFetching = false; }
      },

      toggleSubs() {
        if (this.subIndex >= 0) return this.setSub(-1);
        const p = readPrefs();
        const pick = (p.subLang && this._preferredSub(p.subLang)) || this._preferredSub();
        if (pick) this.setSub(pick.index);
      },

      prepareCaptionClock() {
        this.clearCaptionClock();
        const video = this.video();
        if (!video || !this.cues.length || !URL.createObjectURL) return;
        // Let the media clock call us at cue boundaries, including after
        // seeks and speed changes. Keep Atrium's own caption styling.
        const element = document.createElement('track');
        if (!element.track?.addEventListener) return;
        element.kind = 'metadata';
        element.src = URL.createObjectURL(new Blob([cueVtt(this.cues, this.subDelay)], {type:'text/vtt'}));
        this._captionClock = element;
        const refresh = () => { if (this._captionClock === element) this._tickCaption(); };
        element.addEventListener('load', refresh);
        element.track.addEventListener('cuechange', refresh);
        video.append(element);
        element.track.mode = 'hidden';
      },

      clearCaptionClock() {
        const element = this._captionClock;
        if (!element) return;
        this._captionClock = null;
        element.remove();
        URL.revokeObjectURL(element.src);
      },

      _tickCaption() {
        const video = this.video();
        if (!this.cues.length || video?.webkitDisplayingFullscreen || video?.seeking) { this.caption = ''; return; }
        const clock = this._captionClock;
        const active = clock?.readyState === 2 ? clock.track.activeCues : null;
        if (active?.length) {
          this.caption = Array.from(active, cue => cue.text).join('\n');
          return;
        }
        const t = (video?.currentTime ?? this.current) - this.subDelay;
        this.caption = this.cues.filter(cue => cue.start <= t && t < cue.end)
          .map(cue => cue.text).join('\n');
      },

      async setAudio(index) {
        if (this.selectedAudio()?.index === index) { this.menu = ''; return; }
        const pos = this.video()?.currentTime || this.current;
        this.menu = '';
        this.beginAction('audio', 'Switching audio…');
        await this.play(this.item.id, { item: this.item, audio_index: index, start: pos, replace_token: this.token, keepSub: this.subIndex, subDelay: this.subDelay, rememberAudio: true });
      },

      async setQuality(q) {
        if (Alpine.store('watchTogether')?.session && ['480p','720p'].includes(q)) return;
        this.quality = q;
        const p = readPrefs(); p.quality = q; writePrefs(p);
        const pos = this.video()?.currentTime || this.current;
        this.menu = '';
        this.beginAction('quality', 'Changing video quality…');
        await this.play(this.item.id, { item: this.item, audio_index: this.selectedAudio()?.index, start: pos, replace_token: this.token, keepSub: this.subIndex, subDelay: this.subDelay });
      },

      async setYoutubeQuality(height) {
        if (Alpine.store('watchTogether')?.session) height = Math.max(1080, height);
        const external = this.external;
        this.menu = '';
        if (!external || this.loading || external.height === height) return;
        const start = this.video()?.currentTime ?? this.current;
        external.quality = height;
        localStorage.setItem('pimedia.youtube.playback-height', String(height));
        await this.play(this.item.id, { item: this.item, start, external, keepSub: this.subIndex, subDelay: this.subDelay });
      },

      setSpeed(s) {
        if (Alpine.store('watchTogether')?.session) { Alpine.store('watchTogether').command({rate:s}); return; }
        this.speed = s; const v = this.video(); if (v) v.playbackRate = s;
      },
      setSubSize(s) { this.subSize = s; const p = readPrefs(); p.subSize = s; writePrefs(p); },
      nudgeSubDelay(d) {
        this.subDelay = Math.round((this.subDelay + d) * 10) / 10;
        this.prepareCaptionClock();
        this._tickCaption();
      },

      beginAction(name, text) {
        clearTimeout(this._actionTimer);
        clearTimeout(this._nextSpinnerTimer);
        this._nextSpinnerTimer = null;
        this.clearSeek();
        this._actionSerial = (this._actionSerial || 0) + 1;
        this._actionOrigin = this.item?.id;
        this._actionAttachment = this._attachSerial;
        this._actionSeekLanded = false;
        if (name === 'next') this._nextSpinnerUntil = Date.now() + NEXT_SPINNER_MIN_MS;
        this.actionName = name; this.actionText = text; this.actionPending = true; this.actionError = false;
        this.poke();
        this._actionTimer = setTimeout(() => {
          this.failAction(name === 'skip' ? 'Could not finish skipping. Try again.' : 'This is taking too long. Try again.');
        }, (name === 'skip' || name === 'seek') && !Alpine.store('watchTogether')?.session ? 18000 : 60000);
      },
      finishAction(text = '') {
        this._actionSerial = (this._actionSerial || 0) + 1;
        clearTimeout(this._actionTimer);
        clearTimeout(this._nextSpinnerTimer);
        this._nextSpinnerTimer = null;
        this.clearSeek();
        this._actionSeekLanded = false;
        this._upNextActionItem = null;
        this.actionPending = false; this.actionText = text; this.actionError = false;
        this._actionTimer = setTimeout(() => { this.actionName = ''; this.actionText = ''; }, 1200);
        if (text && this.open) this.poke();
      },
      failAction(text) {
        this.finishAction(text);
        this.actionError = true;
      },
      controlBusy(name) { return this.actionPending && this.actionName === name; },
      playbackPaused() {
        if (this.controlBusy('playback')) return !this._actionPlaying;
        const room = Alpine.store('watchTogether')?.session;
        return room ? !room.intentPlaying : this.paused;
      },
      settleAction() {
        if (!this.actionPending) return;
        if (this.actionName !== 'next' && this.item?.id !== this._actionOrigin) { this.finishAction('Video changed'); return; }
        const w = Alpine.store('watchTogether'), v = this.video();
        if (!v || v.seeking || this.loading || this.error || w?._sending || w?._pending || w?._selecting) return;
        const held = w?.session && (w.session.phase === 'buffering' || w.session.playing && w.serverNow() < w.session.clockAt);
        if (this.actionName === 'playback') {
          if (!this._actionPlaying && (w?.session ? !w.session.intentPlaying : v.paused)) this.finishAction('Paused');
          else if (this._actionPlaying && !held && !v.paused && v.playbackRate > 0 && v.readyState >= 3) this.finishAction('Playing');
        } else if (this.actionName === 'skip' || this.actionName === 'seek') {
          // A seek can land on a frame without the decoder resuming playback.
          const recovery = this._seekRecovery;
          const destination = recovery?.target ?? this._actionTarget;
          const atDestination = this._actionSeekLanded || Math.abs(v.currentTime - destination) < 1;
          if (recovery && atDestination) recovery.landed = true;
          const reachedDestination = recovery?.resume
            ? recovery.landed && !v.paused && v.currentTime >= destination + .3
            : atDestination;
          if (!held && (v.ended || v.readyState >= 2 && reachedDestination)) {
            if (this.paused && !v.ended) this._report('pause');
            else if (this._historyReports && !v.ended) this._report('checkpoint');
            this.finishAction(this.actionName === 'skip' ? 'Skipped' : `Jumped to ${fmt(this._actionTarget)}`);
          }
        } else if (!held && (v.ended || v.readyState >= 3 && (!this.waiting || v.paused))) {
          if (this.actionName === 'next' && this.item?.id === this._actionMedia) {
            if (this._attachSerial === this._actionAttachment) return;
            // A fast transition can finish before the browser paints a frame.
            // Give the spinner time to appear without delaying playback.
            const remaining = this._nextSpinnerUntil - Date.now();
            if (remaining > 0) {
              this._nextSpinnerTimer ??= setTimeout(() => {
                this._nextSpinnerTimer = null;
                this.settleAction();
              }, remaining);
              return;
            }
            this.finishAction(this.external ? 'Video ready' : 'Episode ready');
          } else if (this._attachSerial !== this._actionAttachment && (this.actionName === 'audio' || this.actionName === 'quality')) {
            this.finishAction(this.actionName === 'audio' ? 'Audio track ready' : 'Video quality changed');
          }
        }
      },
      toggle() {
        this.applyDialogueBoost(this.dialogueBoost);
        const together = Alpine.store('watchTogether');
        const playing = this.playbackPaused();
        this._actionPlaying = playing;
        this.beginAction('playback', playing ? 'Starting playback…' : 'Pausing…');
        if (together?.session) { together.command({playing, ...(this.ended ? {position:0} : {})}); return; }
        if (this.ended && this.token) {
          this.play(this.item.id, { item: this.item, start: 0, audio_index: this.selectedAudio()?.index,
            keepSub: this.subIndex, subDelay: this.subDelay });
          return;
        }
        const v = this.activeMedia(); if (!v) return;
        if (this.ended) { this.ended = false; v.currentTime = 0; }
        const action = this._actionSerial;
        if (playing) v.play().then(() => { if (action === this._actionSerial) this.settleAction(); }).catch(() => { if (action === this._actionSerial) this.failAction('Tap again to play'); });
        else { this.paused = true; v.pause(); this.finishAction('Paused'); }
        this.poke();
      },
      seekBy(d) {
        const v = this.video(); if (!v) return;
        const room = Alpine.store('watchTogether');
        const position = room?.session ? room.controlPosition() : v.currentTime;
        const target = Math.max(0, Math.min((this.duration || v.duration || 0) - 1, position + d));
        this.requestSeek(target, d);
        this.showSkip(target);
      },
      showSkip(sec) {
        if (this.skipPreviews && this.duration && !this.scrubbing) {
          this.hover = { left: sec / this.duration * 100, time: fmt(sec), sec, thumb: this.thumbAt(sec), skip: true };
          clearTimeout(this._skipPreviewTimer);
          this._skipPreviewTimer = setTimeout(() => { if (this.hover?.skip) this.hover = null; }, 1100);
        }
      },
      seekTo(sec) {
        if (Alpine.store('watchTogether')?.session) { Alpine.store('watchTogether').command({position:Math.max(0,sec)}); return; }
        const v = this.video(); if (v) { v.currentTime = Math.max(0, sec); this.ended = false; }
      },
      requestSeek(target, direction = 0, segment = null) {
        if (this.controlBusy('next')) return;
        this._actionTarget = target;
        this.seekDirection = Math.sign(direction);
        const label = SEGMENT_LABELS[segment?.type] || 'Skip';
        this.beginAction(segment ? 'skip' : 'seek', segment ? label.replace(/^Skip/, 'Skipping') + '…' : 'Seeking…');
        this._skipActionLabel = label;
        if (segment?.type === 'intro') this._introSkipped = true;
        this.skipPending = !!segment;
        const room = Alpine.store('watchTogether')?.session;
        const video = room ? null : this.video();
        const duration = Number.isFinite(video?.duration) ? video.duration : this.duration;
        const atEnd = duration > 0 && target >= duration - .05;
        this._finishingCredits = atEnd && segment?.type === 'outro';
        this._seekToEnd = atEnd && !this._finishingCredits;
        if (atEnd && this.token && !room) {
          // Some decoders wait forever for a frame at the exclusive end of
          // the stream. The intent is known without seeking past that frame.
          this.onEnded(this._finishingCredits ? duration : null);
          (video || this.video())?.pause();
          this.current = duration;
          return;
        }
        if (video) {
          this._seekRecovery = { target, resume: !video.paused && video.playbackRate > 0, started: Date.now() };
          this._seekRecoveryTimer = setTimeout(() => this.recoverSeek(), 500);
        }
        try {
          this.seekTo(target);
          this.settleAction();
        } catch {
          this.failAction(segment ? 'Could not skip' : 'Could not seek');
        }
      },
      landedAtSeek(time) {
        const recovery = this._seekRecovery;
        return !recovery || recovery.landed || Math.abs(time - recovery.target) < 1;
      },
      timelinePosition() {
        if (this.scrubbing && this.hover) return this.hover.sec;
        return this.controlBusy('seek') ? this._actionTarget : this.current;
      },
      hoverFromEvent(e, r = e.currentTarget.getBoundingClientRect()) {
        if (!r.width) return;
        const fraction = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
        const sec = fraction * this.duration;
        if (this.hover?.sec === sec && !this.hover.skip) return;
        const thumb = this.timelinePreviews ? this.thumbAt(sec) : null;
        this.hover = { left: fraction * 100, time: fmt(sec), sec, thumb };
        if (this.timelinePreviews && this.scrubbing && !thumb && this.kind === 'file') this.scheduleScrubFrame(sec);
      },
      // Scrubbing by drag (mouse, touch or pen): the preview follows the
      // finger and the video only seeks on release.
      scrubStart(e) {
        if (!Number.isFinite(this.duration) || this.duration <= 0 || !e.isPrimary || e.button !== 0 || this.scrubbing) return;
        const bounds = e.currentTarget.getBoundingClientRect();
        if (!bounds.width) return;
        this._scrubPointer = { id: e.pointerId, bounds };
        this.scrubbing = true;
        this.hover = null;
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
        this.hoverFromEvent(e, bounds);
        this.poke();
      },
      scrubMove(e) {
        if (this.scrubbing && e.pointerId !== this._scrubPointer?.id) return;
        if (this.scrubbing || this.timelinePreviews && e.pointerType === 'mouse') this.hoverFromEvent(e, this._scrubPointer?.bounds);
        if (this.scrubbing) this.poke();
      },
      scrubEnd(e) {
        const press = this._scrubPointer;
        if (!press || e.pointerId !== press.id) return;
        if (e.type !== 'pointerup') { this.clearScrub(); this.poke(); return; }
        this.scrubbing = false;
        this.hoverFromEvent(e, press.bounds);
        const preview = this.hover;
        this.clearScrub();
        if (preview) this.requestSeek(preview.sec);
        if (this.timelinePreviews && e.pointerType === 'mouse' && !preview?.thumb?.frame) this.hover = preview;
        this.poke();
      },
      scrubLeave() { if (!this.scrubbing && !this.hover?.skip) this.hover = null; },
      clearScrub() {
        this.scrubbing = false;
        this._scrubPointer = null;
        this.hover = null;
        clearTimeout(this._scrubFrameTimer);
        const video = this._scrubVideo;
        this._scrubVideo = null;
        if (!video) return;
        video.onloadedmetadata = video.onloadeddata = video.onseeked = null;
        video.removeAttribute('src');
        video.load();
      },
      scheduleScrubFrame(sec) {
        clearTimeout(this._scrubFrameTimer);
        const src = this.video()?.currentSrc;
        if (!src) return;
        // Decode a frame separately so scrubbing never seeks the playing video.
        this._scrubFrameTimer = setTimeout(() => {
          if (!this.timelinePreviews || !this.scrubbing || this.hover?.sec !== sec) return;
          const video = this._scrubVideo || document.createElement('video');
          const seek = () => {
            if (this._scrubVideo !== video || this.hover?.sec !== sec || !Number.isFinite(video.duration)) return;
            const time = Math.min(sec, Math.max(0, video.duration - 0.05));
            const show = () => {
              if (this._scrubVideo !== video || this.hover?.sec !== sec || video.seeking || !video.videoWidth || video.readyState < 2) return;
              const canvas = document.createElement('canvas');
              canvas.width = 220;
              canvas.height = Math.max(1, Math.round(220 * video.videoHeight / video.videoWidth));
              try {
                canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
                this.hover.thumb = { url: canvas.toDataURL('image/jpeg', 0.75), w: canvas.width, h: canvas.height, x: 0, y: 0, sw: canvas.width, sh: canvas.height, frame: true };
              } catch { /* The time remains visible if the frame cannot be read. */ }
            };
            video.onseeked = video.onloadeddata = show;
            if (video.currentTime !== time) video.currentTime = time;
            else if (!video.seeking) show();
          };
          if (this._scrubVideo) {
            video.onloadedmetadata = seek;
            if (video.readyState >= 1) seek();
          } else {
            this._scrubVideo = video;
            video.muted = video.playsInline = true;
            video.preload = 'auto';
            video.onloadedmetadata = seek;
            video.src = src;
          }
        }, 120);
      },
      // Jellyfin trickplay: sheets of cols x rows thumbnails, one per interval.
      thumbAt(sec) {
        const t = this.trickplay;
        if (!t || !t.count || !t.interval || !t.cols || !t.rows) return null;
        const n = Math.min(t.count - 1, Math.max(0, Math.floor(sec / t.interval)));
        const perSheet = t.cols * t.rows;
        const sheet = Math.floor(n / perSheet), cell = n % perSheet;
        const url = t.sheets?.[sheet] || t.url?.replace('{index}', sheet);
        if (!url) return null;
        return {
          url, w: t.width, h: t.height,
          x: (cell % t.cols) * t.width, y: Math.floor(cell / t.cols) * t.height,
          sw: t.cols * t.width, sh: t.rows * t.height,
        };
      },
      thumbStyle() {
        const th = this.hover?.thumb;
        if (!th) return '';
        const width = this.inline && this.item?.type === 'youtube' ? 160 : 220;
        const k = width / th.w;
        return `width:${Math.round(th.w * k)}px;height:${Math.round(th.h * k)}px;background-image:url("${th.url}");`
          + `background-size:${Math.round(th.sw * k)}px ${Math.round(th.sh * k)}px;background-position:-${Math.round(th.x * k)}px -${Math.round(th.y * k)}px`;
      },
      skipPending: false,
      pressSkip(event) {
        if (!event.isPrimary || event.button !== 0) return;
        this._skipPress = { id: event.pointerId, x: event.clientX, y: event.clientY };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
      },
      releaseSkip(event) {
        const press = this._skipPress;
        if (!press || press.id !== event.pointerId) return;
        this._skipPress = null;
        this._skipPointerReleasedAt = Date.now();
        if (event.type === 'pointerup' && Math.hypot(event.clientX - press.x, event.clientY - press.y) <= 12) {
          this.skipSegment();
        }
      },
      clickSkip(event) {
        if (!event.detail || Date.now() - (this._skipPointerReleasedAt || 0) > 500) this.skipSegment();
      },
      skipSegment() {
        const video = this.video();
        if (!video || this.skipPending) return;
        const segment = this.activeSegment(video.currentTime) || this.activeSegment();
        if (!segment) return;
        const end = Number.isFinite(video.duration) && video.duration > 0
          ? Math.min(segment.end, video.duration) : segment.end;
        if (video.currentTime >= end) { this.finishAction('Already past this section'); return; }
        this.requestSeek(end, 0, segment);
      },
      maybeSkipIntro(video) {
        if (!this.autoSkipIntro || this._introSkipped || !this.token || this.ended ||
            this.playbackPreferencesLoading || this.playbackPreferencesSaving ||
            this.loading || this.waiting || this.actionPending || this.scrubbing || this.closing || this._skipPress ||
            !video || video.paused || video.seeking || video.readyState < 2) return;
        const intro = this.segments.find(s => s.type === 'intro' && video.currentTime >= s.start &&
          video.currentTime < s.end && s.end < this.duration);
        if (!intro) return;
        const together = Alpine.store('watchTogether'), room = together?.session;
        if (room && (!room.isHost || !together.connected || !room.playing || together.serverNow() < room.clockAt ||
            together._pending || together._sending || together._selecting)) return;
        this.requestSeek(intro.end, 0, intro);
      },
      clearSeek() {
        this._skipPress = null;
        this.skipPending = false;
        clearTimeout(this._seekRecoveryTimer);
        this._seekRecovery = null;
        this._skipActionLabel = '';
      },
      recoverSeek() {
        const video = this.video(), recovery = this._seekRecovery;
        if (!recovery || !video || this.closing || this.ended || this.error || document.hidden || this._backgroundActive ||
            Alpine.store('watchTogether')?.session) return;
        if (recovery.retried) {
          if (!this._streamUrl || !this.token) return;
          // Reload the decoder on the same stream, preserving the playback session and tracks.
          this.loading = true;
          this._attach(this._streamUrl, this.kind, recovery.target, recovery).catch(() => {
            if (this._seekRecovery === recovery) this.failAction('Could not resume after seeking.');
          });
          return;
        }
        const buffering = video.seeking || video.readyState < 2;
        const ignored = !buffering && !recovery.landed && Math.abs(video.currentTime - recovery.target) >= 1;
        const remaining = (buffering ? 5200 : 2400) - (Date.now() - recovery.started);
        if (!ignored && remaining > 0) {
          this._seekRecoveryTimer = setTimeout(() => this.recoverSeek(), remaining);
          return;
        }
        if (this.controlBusy('skip')) {
          // Move past a segment boundary that the decoder repeatedly stalls on.
          const end = Number.isFinite(video.duration) ? video.duration : Infinity;
          recovery.target = Math.min(end, Math.max(recovery.target + .25, video.currentTime + .12));
        }
        recovery.retried = true;
        recovery.landed = this._actionSeekLanded = false;
        try {
          video.currentTime = recovery.target;
          if (recovery.resume && video.paused) video.play().catch(() => {});
          this._seekRecoveryTimer = setTimeout(() => this.recoverSeek(), 2500);
        } catch { this.failAction('Could not resume after seeking.'); }
      },
      atMediaEnd(v) {
        return Number.isFinite(v?.duration) && v.duration > 0 && v.currentTime >= v.duration - .05;
      },
      onSeeking() {
        const v = this.video();
        this._seekToEnd = !this._finishingCredits && this.atMediaEnd(v);
        this._playbackClock = null;
        this.caption = '';
      },
      onSeeked() {
        this.resetPlaybackClock();
        const v = this.video();
        if (v && (this.controlBusy('skip') || this.controlBusy('seek')) &&
            this._attachSerial === this._actionAttachment && Math.abs(v.currentTime - (this._seekRecovery?.target ?? this._actionTarget)) < 1) {
          this._actionSeekLanded = true;
        }
        if ((this._seekToEnd || this._finishingCredits) && this.atMediaEnd(v) && !v.seeking) {
          this.onEnded();
          return;
        }
        this.onTime();
        this.settleAction();
      },
      setVolume(v) {
        this.volume = Math.max(0, Math.min(1, Number(v)));
        this.muted = this.volume === 0;
        const el = this.video(); if (el) { el.volume = this.volume; el.muted = this.muted; }
        const p = readPrefs(); p.volume = this.volume; p.muted = this.muted; writePrefs(p);
      },
      canDialogueBoost() { return !appleMobile && !!(window.AudioContext || window.webkitAudioContext); },
      async applyDialogueBoost(enabled) {
        const video = this.video();
        if (!video || !this.canDialogueBoost()) return;
        let graph = soundGraphs.get(video);
        if (!graph && !enabled) return;
        try {
          if (!graph) {
            const context = new (window.AudioContext || window.webkitAudioContext)();
            graph = dialogueGraph(context, context.createMediaElementSource(video));
            soundGraphs.set(video, graph);
          }
          await graph.context.resume();
          enabled = this.dialogueBoost;
          graph.dry.gain.setTargetAtTime(enabled ? 0 : 1, graph.context.currentTime, .02);
          graph.wet.gain.setTargetAtTime(enabled ? 1 : 0, graph.context.currentTime, .02);
        } catch {
          this.dialogueBoost = false;
          const p = readPrefs(); p.dialogueBoost = false; writePrefs(p);
          if (graph) { graph.dry.gain.value = 1; graph.wet.gain.value = 0; }
          Alpine.store('app')?.toast?.('Sound enhancement could not start. Tap Play and try again.', 'warn');
        }
      },
      toggleDialogueBoost() {
        this.dialogueBoost = !this.dialogueBoost;
        const p = readPrefs(); p.dialogueBoost = this.dialogueBoost; writePrefs(p);
        this.applyDialogueBoost(this.dialogueBoost);
      },
      toggleMute() {
        this.muted = !this.muted;
        const el = this.video(); if (el) el.muted = this.muted;
        const p = readPrefs(); p.muted = this.muted; writePrefs(p);
      },
      prepareNativeCaptions() {
        if (this._nativeCaptionTracks?.length) return;
        const video = this.video();
        if (!video) return;
        this._nativeCaptionTracks = this.subtitles.map(track => {
          const element = document.createElement('track');
          element.kind = 'captions';
          element.label = track.label;
          element.srclang = track.language || 'und';
          element.src = track.text ? URL.createObjectURL(new Blob([track.text], { type: 'text/vtt' })) : track.url;
          video.append(element);
          element.track.mode = track.index === this.subIndex ? 'showing' : 'disabled';
          return { element, track };
        });
      },
      clearNativeCaptions() {
        this._nativeCaptionTracks?.forEach(({ element, track }) => {
          if (track.text) URL.revokeObjectURL(element.src);
          element.remove();
        });
        this._nativeCaptionTracks = null;
      },
      openNativeFullscreen(video) {
        this.prepareNativeCaptions();
        try { video.webkitEnterFullscreen(); }
        catch (error) { this.clearNativeCaptions(); throw error; }
      },
      enterNativeFullscreen() {
        this.fullscreen = true;
        this.prepareNativeCaptions();
      },
      leaveNativeFullscreen() {
        const tracks = this._nativeCaptionTracks;
        const selected = tracks?.find(({ element }) => element.track.mode === 'showing');
        this.clearNativeCaptions();
        this.syncFullscreen();
        if (tracks?.length && this.open && !this.closing) {
          const index = selected?.track.index ?? -1;
          if (index !== this.subIndex) this.setSub(index);
        }
      },
      syncVideoAspect() {
        const video = this.video();
        const frame = this.external?.inlineSlot?.parentElement;
        if (video?.videoWidth && video.videoHeight) {
          const aspect = video.videoWidth / video.videoHeight;
          frame?.style.setProperty('--watch-aspect', aspect);
          this.root()?.style.setProperty('--watch-aspect', aspect);
        }
      },
      syncFullscreen() {
        const root = this.root();
        this.fullscreen = this.appFullscreen || !!(root && (root.getRootNode().fullscreenElement === root ||
          document.webkitFullscreenElement === root || root.matches(':fullscreen')) ||
          this.video()?.webkitDisplayingFullscreen);
        this.poke();
      },
      async exitFullscreen() {
        if (this.appFullscreen) {
          this.appFullscreen = false;
          this.fullscreen = false;
          const slot = this.external?.inlineSlot;
          if (!this.closing && slot?.isConnected) this.presentExternal(slot);
          return;
        }
        const video = this.video();
        if (video?.webkitDisplayingFullscreen && video.webkitExitFullscreen) {
          video.webkitExitFullscreen();
        } else if (document.fullscreenElement || document.webkitFullscreenElement) {
          await (document.exitFullscreen || document.webkitExitFullscreen).call(document);
        }
      },
      async toggleFullscreen() {
        const root = this.root(), video = this.video();
        try {
          if (this.fullscreen || document.fullscreenElement || document.webkitFullscreenElement) {
            await this.exitFullscreen();
          } else if (appleMobile) {
            this.appFullscreen = true;
            this.presentExternal(null);
          } else if (root?.requestFullscreen && (document.fullscreenEnabled || !video?.webkitEnterFullscreen)) {
            try { await root.requestFullscreen(); }
            catch (error) {
              if (!video?.webkitEnterFullscreen) throw error;
              this.openNativeFullscreen(video);
            }
          } else if (root?.webkitRequestFullscreen && document.webkitFullscreenEnabled) {
            root.webkitRequestFullscreen();
          } else if (video?.webkitEnterFullscreen) {
            this.openNativeFullscreen(video);
          }
        } catch {}
        this.syncFullscreen();
      },
      async pip() {
        const v = this.video();
        try {
          if (document.pictureInPictureElement) await document.exitPictureInPicture();
          else if (v?.requestPictureInPicture) await v.requestPictureInPicture();
        } catch { Alpine.store('app')?.toast?.('Picture in picture is not available here.', 'warn'); }
      },
      canPip() { return !!document.pictureInPictureEnabled; },

      playNext(fromCard = false) { return this.openNextVideo(this.next, { fromCard }); },
      async openNextVideo(next, { fromList = false, fromCard = false } = {}) {
        if (!next?.id || this.advancing || this.controlBusy('next') || this.closing) return;
        this.menu = '';
        if (next.id === this.item?.id) return;
        this._actionMedia = next.id;
        this._upNextActionItem = fromCard ? next : null;
        const label = this.external ? 'Loading next video…' : fromList ? 'Loading episode…' : 'Loading next episode…';
        this.beginAction('next', label);
        const action = this._actionSerial;
        this.advancing = true;
        this.cancelUpNext();
        try {
          if (this.external?.playNext) await this.external.playNext(next.id);
          else await this.play(next.id, { item: next, start: fromList ? undefined : 0, keepMini: this.minimized });
        } catch {
          if (this._actionSerial === action) this.failAction('Could not open the next video');
        } finally {
          this.advancing = false;
          if (this._actionSerial === action) {
            if (this.error) this.failAction('Could not load the next video');
            else this.settleAction();
          }
        }
      },
      clearUpNextTimer() {
        clearInterval(this._upNextTimer);
        this._upNextTimer = null;
        this.upNext = 0;
      },
      cancelUpNext() {
        this.upNextDismissed = true;
        this.clearUpNextTimer();
      },
      usePlaybackAccount() {
        const account = typeof API === 'undefined' ? '' : API.cacheIdentity?.(true) || '';
        if (account === this._playbackAccount) return account;
        this._playbackAccount = account;
        this._playbackEpoch++;
        this._playbackRead = null;
        this.playbackPreferencesLoading = this.playbackPreferencesSaving = false;
        this.playbackPreferencesError = '';
        this.applyPlaybackPreferences(account ? readPrefs(`${PLAYBACK_PREFS_KEY}:${account}`) : {});
        return account;
      },
      applyPlaybackPreferences(values) {
        for (const [key, fallback] of Object.entries(PLAYBACK_DEFAULTS)) {
          this[key] = typeof values[key] === 'boolean' ? values[key] : fallback;
        }
        if (this.hover && !this.scrubbing && !(this.hover.skip ? this.skipPreviews : this.timelinePreviews)) this.hover = null;
      },
      playbackRequestCurrent(account, epoch) {
        return this._playbackEpoch === epoch && API.cacheIdentity?.(true) === account;
      },
      refreshPlaybackPreferences() {
        const account = this.usePlaybackAccount();
        if (!account || this.playbackPreferencesSaving || !API.watchPlaybackPreferences) return;
        if (this._playbackRead) return this._playbackRead;

        const epoch = this._playbackEpoch;
        this.playbackPreferencesLoading = true;
        this._playbackRead = API.watchPlaybackPreferences().then(values => {
          if (!this.playbackRequestCurrent(account, epoch)) return;
          this.applyPlaybackPreferences(values);
          writePrefs(values, `${PLAYBACK_PREFS_KEY}:${account}`);
        }).catch(() => {
          // A device can still use the last confirmed settings while offline.
        }).finally(() => {
          if (!this.playbackRequestCurrent(account, epoch)) return;
          this._playbackRead = null;
          this.playbackPreferencesLoading = false;
          if (this.open) { this.syncUpNext(); this.maybeSkipIntro(this.video()); }
        });
        return this._playbackRead;
      },
      async setPlaybackPreference(key, enabled) {
        const account = this.usePlaybackAccount();
        if (!account || !Object.hasOwn(PLAYBACK_DEFAULTS, key) || this.playbackPreferencesSaving) return;
        const epoch = ++this._playbackEpoch;
        this._playbackRead = null;
        this.playbackPreferencesLoading = false;
        this.playbackPreferencesSaving = true;
        this.playbackPreferencesError = '';
        try {
          const values = await API.watchSavePlaybackPreferences({ [key]: enabled });
          if (!this.playbackRequestCurrent(account, epoch)) return;
          this.applyPlaybackPreferences(values);
          writePrefs(values, `${PLAYBACK_PREFS_KEY}:${account}`);
        } catch {
          if (this.playbackRequestCurrent(account, epoch)) {
            this.playbackPreferencesError = 'Could not save to your Atrium account. Try again when connected.';
          }
        } finally {
          if (this.playbackRequestCurrent(account, epoch)) {
            this.playbackPreferencesSaving = false;
            if (this.open) { this.syncUpNext(); this.maybeSkipIntro(this.video()); }
          }
        }
      },

      async openMenu(name) {
        this.menu = this.menu === name ? '' : name;
        this.poke();
        if (this.menu === 'settings') this.refreshPlaybackPreferences();
        if (this.menu === 'episodes' && this.item?.series_id && !this.episodes.length) {
          await this.loadEpisodes(this.item.season_id || '');
        }
      },
      async loadEpisodes(season) {
        try {
          const data = await API.watchItem(this.item.series_id, season);
          this.episodes = data.episodes || [];
          this.episodesSeason = data.season_id || season;
          this._seasons = data.seasons || [];
        } catch { this.episodes = []; }
      },
      seasons() { return this._seasons || []; },
      _seasons: [],

      poke(event) {
        // Waking the timeline moves the floating buttons. Leave the target
        // in place until its click handler can act and wake the controls.
        if (event && (this._skipPress || (!this.controls && event.target?.closest?.('.pmPSkip, .pmPUpNext')))) return;
        this.controls = true;
        clearTimeout(this._hideTimer);
        this._hideTimer = setTimeout(() => {
          if (this.paused || this.menu || this.loading || this.scrubbing || this.actionPending) return;
          if (matchMedia('(any-hover: hover)').matches && this.root()?.querySelector('.pmPSkip:hover, .pmPUpNext:hover')) {
            this.poke();
            return;
          }
          this.controls = false;
        }, 3200);
      },

      leavePlayer(event) {
        if (event.pointerType !== 'mouse' || this.paused || this.menu || this.loading || this.scrubbing || this.actionPending ||
            event.currentTarget.querySelector(':focus-visible')) return;
        clearTimeout(this._hideTimer);
        this.controls = false;
      },

      // video element events
      resetPlaybackClock() {
        this._playbackClock = this.video()?.currentTime;
      },
      onTime(fromPlayback = false) {
        const v = this.activeMedia(); if (!v) return;
        if (fromPlayback && !v.seeking) {
          const previous = this._playbackClock;
          this._playbackClock = v.currentTime;
          if (!v.paused && Number.isFinite(previous) && v.currentTime > previous + .02) this._seekToEnd = false;
          if ((this.waiting || this.loading) && !v.paused &&
              Number.isFinite(previous) && v.currentTime > previous) this.onPlaying();
        }
        this.current = this.ended && (this._seekToEnd || this._finishingCredits) ? this.duration : v.currentTime;
        if (this.token && !this.ended && !this.loading && !this._seekToEnd && !v.seeking && !v.ended && v.readyState >= 2 &&
            this.landedAtSeek(v.currentTime)) {
          this._historyPosition = v.currentTime;
        }
        if (this._seekRecovery || this._actionSeekLanded && (this.controlBusy('skip') || this.controlBusy('seek'))) this.settleAction();
        if (!this.duration && isFinite(v.duration)) this.duration = v.duration;
        if (v.buffered.length) this.buffered = v.buffered.end(v.buffered.length - 1);
        this._tickCaption();
        // Keep the lock screen scrubber honest after seeks and stalls.
        if (!v.paused && v.playbackRate > 0 && Date.now() - (this._msPosAt || 0) > 5000) { this._msPosAt = Date.now(); this._setSessionState('playing'); }
        if (fromPlayback) this.maybeSkipIntro(v);
        this.syncUpNext();
      },
      onPlay() {
        Alpine.store('previewPlayer')?.pauseForVideo();
        this.paused = false;
        this.loading = false;
        this.waiting = false;
        this.poke();
        this._report('progress');
        this._syncMediaSession();
      },
      onPause(fromVideo = true) {
        if (fromVideo && this._backgroundActive) return;
        if (fromVideo && document.hidden && this._syncBackgroundAudio && !this.paused) {
          this._syncBackgroundAudio(true);
          if (this._backgroundActive) return;
        }
        const video = this.video();
        if (fromVideo && (this._seekToEnd || this._finishingCredits) && this.atMediaEnd(video) && !video.seeking) {
          this.onEnded();
          return;
        }
        if (!this.loading) { this.clearYoutubeStall(); this.waiting = false; }
        this.paused = true;
        this.controls = true;
        if (!this.ended) this._report('pause');
        this._setSessionState('paused');
      },

      // Lock screen, Control Center, keyboard media keys, AirPods and car
      // controls: the music player already had this; videos now do too.
      _syncMediaSession() {
        const ms = navigator.mediaSession;
        if (!ms || !this.item) return;
        try {
          const it = this.item;
          const ep = it.type === 'episode';
          // Episode title on top, then the show and episode code, like a
          // streaming app. Poster first (tall), then a wide still as backup.
          const sources = [
            it.poster && { src: it.poster, ratio: 1.5 },
            (it.thumb || it.backdrop) && { src: it.thumb || it.backdrop, ratio: 0.5625 },
          ].filter(Boolean);
          const meta = {
            title: it.title || 'Atrium',
            artist: it.type === 'youtube' ? (it.channel || 'YouTube') : ep ? [it.series_title, it.code].filter(Boolean).join(' · ') : [it.year, it.rating].filter(Boolean).join(' · '),
            album: it.type === 'youtube' ? 'YouTube' : ep ? (it.series_title || '') : 'Movie',
            artwork: window.pmMediaArtwork ? window.pmMediaArtwork(sources) : [],
          };
          const sig = JSON.stringify([it.id, meta.title, meta.artist]);
          if (this._mediaSig !== sig || !ms.metadata) { ms.metadata = new MediaMetadata(meta); this._mediaSig = sig; }
          const set = (action, fn) => { try { ms.setActionHandler(action, fn); } catch {} };
          set('play', () => this.activeMedia()?.play?.().catch(() => {}));
          set('pause', () => {
            if (this.controlBusy('skip')) this.finishAction();
            this.paused = true;
            this.activeMedia()?.pause?.();
          });
          set('stop', () => this.close());
          const seekRelative = offset => {
            if (Alpine.store('watchTogether')?.session) return this.seekBy(offset);
            if (this.controlBusy('skip')) this.finishAction();
            const media = this.activeMedia();
            if (media) media.currentTime = Math.max(0, Math.min(media.duration || this.duration, media.currentTime + offset));
          };
          set('seekbackward', d => seekRelative(-(d?.seekOffset || 10)));
          set('seekforward', d => seekRelative(d?.seekOffset || 10));
          set('seekto', d => {
            if (d?.seekTime == null) return;
            if (Alpine.store('watchTogether')?.session) return this.seekTo(d.seekTime);
            if (this.controlBusy('skip')) this.finishAction();
            const media = this.activeMedia();
            if (media) media.currentTime = d.seekTime;
          });
          set('previoustrack', null);
          set('nexttrack', this.next ? () => this.playNext() : null);
          this._setSessionState('playing');
        } catch {}
      },
      _setSessionState(state) {
        const ms = navigator.mediaSession;
        if (!ms) return;
        try { ms.playbackState = state; } catch {}
        const v = this.activeMedia();
        if (state !== 'none' && v && ms.setPositionState && isFinite(v.duration) && v.duration > 0) {
          try { ms.setPositionState({ duration: v.duration, position: Math.min(v.currentTime, v.duration), playbackRate: v.playbackRate || 1 }); } catch {}
        }
      },
      _clearMediaSession() {
        const ms = navigator.mediaSession;
        if (!ms) return;
        this._mediaSig = '';
        try { ms.metadata = null; ms.playbackState = 'none'; } catch {}
        for (const action of ['play', 'pause', 'stop', 'seekbackward', 'seekforward', 'seekto', 'previoustrack', 'nexttrack']) {
          try { ms.setActionHandler(action, null); } catch {}
        }
      },
      clearYoutubeStall() {
        clearTimeout(this._youtubeStall);
        this._youtubeStall = null;
      },
      armYoutubeStall() {
        if (Alpine.store('watchTogether')?.session) return; // Keep fetching during a shared buffering pause.
        if (!this.external || this.item?.type !== 'youtube' || this._youtubeStall || this.error) return;
        const attachment = this._attachSerial;
        this._youtubeStall = setTimeout(() => {
          this._youtubeStall = null;
          if (attachment === this._attachSerial && (this.waiting || this.loading)) this.recoverYoutube();
        }, 12000);
      },
      recoverYoutube() {
        if (!this.open || this.closing || this.ended || this._youtubeRecovering) return;
        this.clearYoutubeStall();
        if (this._youtubeRecovered || !this.external) {
          this.loading = this.waiting = false;
          this.error = 'YouTube’s stream stopped delivering video. Try again to resume from here.';
          return;
        }
        const start = Math.max(0, this.video()?.currentTime || this.current || 0);
        this._youtubeRecovering = true;
        const promise = this.play(this.item.id, { item: this.item, start, external: this.external, recovering: true, avoidSource: this._youtubeSourceId, keepMini: this.minimized, keepSub: this.subIndex, subDelay: this.subDelay });
        this._youtubeRecoveryPromise = promise;
        promise.finally(() => {
          if (this._youtubeRecoveryPromise === promise) this._youtubeRecovering = false;
        });
      },
      onWaiting() {
        if (this.error || this.ended || this.video()?.paused && !this.loading) return;
        if (!this.waiting) this.resetPlaybackClock();
        this.waiting = true;
        this.armYoutubeStall();
        this.observePlaybackFrame();
      },
      observePlaybackFrame() {
        const video = this.video();
        if (!video?.requestVideoFrameCallback || this._playbackFrame != null) return;
        const attachment = this._attachSerial;
        let previousFrameTime;
        const check = (_now, frame) => {
          this._playbackFrame = null;
          if (attachment !== this._attachSerial || !(this.waiting || this.loading)) return;
          if (!video.paused && !video.seeking && previousFrameTime != null && frame.mediaTime > previousFrameTime) {
            this.onPlaying();
            return;
          }
          previousFrameTime = video.seeking ? undefined : frame.mediaTime;
          this._playbackFrame = video.requestVideoFrameCallback(check);
        };
        this._playbackFrame = video.requestVideoFrameCallback(check);
      },
      cancelPlaybackFrame() {
        if (this._playbackFrame != null) this.video()?.cancelVideoFrameCallback?.(this._playbackFrame);
        this._playbackFrame = null;
      },
      onPlaying() {
        this.cancelPlaybackFrame();
        this.clearYoutubeStall();
        this.waiting = false;
        this.loading = false;
        this.settleAction();
        this.maybeSkipIntro(this.video());
      },
      onEnded(confirmedEnd = null) {
        this.clearSeek();
        if (this.ended || this.closing || this.advancing) return;
        if (this.controlBusy('skip') || this.controlBusy('seek')) this.finishAction();
        this.ended = true; this.paused = true; this.controls = true;
        const end = this.video()?.duration;
        const tolerance = Math.max(2, Math.min(12, this.duration * .01));
        this._endedEarly = !!this.token && Number.isFinite(end) && end < this.duration - tolerance;
        this._report(this.token && (this._seekToEnd || this._endedEarly) ? 'stop' : 'ended', confirmedEnd);
        if (!this._endedEarly && this.item?.type === 'episode') this.upNextDismissed = false;
        this.syncUpNext();
      },
      onError() {
        if (this._hls) return;
        const v = this.video();
        if (!v?.error) return;
        if (this.item?.type === 'youtube' && this.external) { this.recoverYoutube(); return; }
        this.loading = false;
        if (this.actionPending) this.failAction('Could not play the video');
        const notice = this.local && this._localFailed ? this._localFailed(v.error.code) : null;
        if (notice) {
          this._saveLocalPosition();
          this._detach();
          this.notice = { message: '', progress: null, progressLabel: '', actions: [], ...notice };
          return;
        }
        this.error = v.error.code === 4 ? 'This video uses a format this device cannot play.' : 'The video could not be loaded.';
      },

      canAutoAdvance() {
        if (!this.open || this.closing || this.error || this.advancing || this._seekToEnd || this._endedEarly ||
            (!this.external && !this.autoNextEpisode) || !this.upNextVisible()) return false;
        const together = Alpine.store('watchTogether'), room = together?.session;
        return !room || room.isHost && together.connected;
      },
      syncUpNext() {
        if (!this.canAutoAdvance()) {
          if (this._upNextTimer) this.clearUpNextTimer();
          return;
        }
        if (this._upNextTimer) return;
        this.upNext = 10;
        this._upNextTimer = setInterval(() => {
          if (!this.canAutoAdvance()) { this.clearUpNextTimer(); return; }
          if (this.menu === 'settings' || this.playbackPreferencesLoading || this.playbackPreferencesSaving) return;
          const video = this.video(), together = Alpine.store('watchTogether'), room = together?.session;
          if (!this.ended && (this.paused || this.loading || this.waiting || this.scrubbing || video?.seeking ||
              this.controlBusy('seek') || this.controlBusy('skip') || video?.playbackRate === 0 ||
              room && (!room.playing || together.serverNow() < room.clockAt))) return;
          this.upNext -= 1;
          if (this.upNext <= 0) { this.clearUpNextTimer(); this.playNext(true); }
        }, 1000);
      },

      _startProgress() {
        clearInterval(this._progressTimer);
        this._progressTimer = setInterval(() => { if (!this.paused) this._report('progress'); }, 15000);
        this._progressEvents?.abort();
        if (this.token && this._historyReports) {
          this._progressEvents = new AbortController();
          const options = { signal: this._progressEvents.signal };
          const checkpoint = () => {
            if (this.open && !this.ended && !this.closing) this._report('checkpoint');
          };
          window.addEventListener('pagehide', checkpoint, options);
          window.addEventListener('atrium:will-background', checkpoint, options);
          document.addEventListener('visibilitychange', () => { if (document.hidden) checkpoint(); }, options);
        }
      },

      _report(event, confirmedEnd = null) {
        if (!this.token && !this.external) return Promise.resolve();
        const now = Date.now();
        if (event === 'progress' && now - this._lastReport < 5000) return Promise.resolve();
        this._lastReport = now;
        if (this.external) {
          this.external.onProgress?.(event, this.activeMedia()?.currentTime || this.current, this.duration);
          return Promise.resolve();
        }
        const video = this.video();
        const stable = !this.loading && !this._seekToEnd && video?.readyState >= 2 && !video.seeking &&
          Number.isFinite(video.currentTime) && this.landedAtSeek(video.currentTime);
        const endedAtBoundary = video?.ended || this._finishingCredits && this.atMediaEnd(video);
        const position = confirmedEnd ?? (event === 'ended' && endedAtBoundary && Number.isFinite(video?.duration) ? video.duration
          : stable ? video.currentTime : this._historyReports ? this._historyPosition ?? null : this.current);
        if (event === 'checkpoint') {
          if (position === null || this._checkpoint !== null && Math.abs(position - this._checkpoint) < .5) return Promise.resolve();
          this._checkpoint = position;
        }
        const reportEvent = event === 'advance' && !this._historyReports ? 'stop' : event;
        return API.watchProgress({
          token: this.token, event: reportEvent, position, sequence: ++this._historySequence,
          paused: this.paused || video?.playbackRate === 0, subtitle_index: this.subIndex >= 0 ? this.subIndex : null,
          resume_subtitle_index: this._resumeSubtitleIndex,
        }).then(result => {
          const changed = result?.changed ?? (result?.ok && event !== 'pause');
          if (changed && ['pause', 'stop', 'advance', 'ended'].includes(event)) {
            API.watchChanged?.({ action: 'progress' });
          }
        }).catch(error => {
          if (event === 'checkpoint' && this._checkpoint === position) this._checkpoint = null;
          if (!error?.auth && ['stop', 'advance', 'ended'].includes(event)) {
            Alpine.store('app')?.toast?.('Could not save your playback progress.', 'warn');
          }
        });
      },

      async _stop(event, keepInline = false, changingVideo = false) {
        this._keyboardSeek = null;
        this.clearScrub();
        clearInterval(this._progressTimer);
        this._progressEvents?.abort();
        this._progressEvents = null;
        this.clearUpNextTimer();
        this._loadSerial++;
        const token = this.token;
        if ((token || this.external) && !this.ended) {
          const reported = this._report(event || 'stop');
          // The new episode can open while the previous position is saved.
          // A close still waits for the report before leaving the player.
          if (!changingVideo) await reported;
        }
        this._saveLocalPosition();
        const v = this.video();
        if (changingVideo && v?.webkitDisplayingFullscreen && v.webkitExitFullscreen) {
          this.appFullscreen = true;
          try { v.webkitExitFullscreen(); } catch {}
        } else if (!keepInline && !changingVideo && this.fullscreen) {
          try { await this.exitFullscreen(); } catch {}
          this.fullscreen = false;
        }
        this.token = '';
        const release = this._externalRelease;
        this.external = null;
        this._externalRelease = null;
        this._detach();
        if (this.inline && !keepInline && !this.fullscreen) this.presentExternal(null);
        release?.();
      },

      async close() {
        if (this.closing || !this.open) return;
        if (Alpine.store('watchTogether')?.session && !await Alpine.store('watchTogether').leave()) return;
        this.finishAction();
        this.closing = true;
        const onClose = this.external?.onClose;
        this.controls = true;
        this.cancelUpNext();
        try {
          await this._stop('stop');
        } finally {
          this.open = false;
          this.closing = false;
        }
        this.open = false;
        this.minimized = false;
        this.miniControls = false;
        this.miniLayer(false);
        this.menu = '';
        this._clearMediaSession();
        this._clearLocal();
        document.documentElement.classList.remove('pm-player-open');
        this._unbindKeys();
        onClose?.();
      },

      previewKeyboardSeek(delta) {
        const video = this.video();
        if (!video || !Number.isFinite(this.duration) || this.duration <= 0) return;
        const room = Alpine.store('watchTogether');
        const position = this._keyboardSeek ?? (room?.session ? room.controlPosition() : video.currentTime);
        this._keyboardSeek = Math.max(0, Math.min(this.duration - Math.min(0.1, this.duration), position + delta));
        this.showSkip(this._keyboardSeek);
      },
      commitKeyboardSeek() {
        const target = this._keyboardSeek;
        this._keyboardSeek = null;
        if (target == null || !this.open || this.closing) return;
        this.requestSeek(target);
        this.showSkip(target);
      },
      _bindKeys() {
        if (this._keyHandler) return;
        this._keyHandler = (e) => {
          const path = e.composedPath();
          if (!this.open || this.minimized || this.closing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey ||
              path[0]?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
          if (this.inline && !this.fullscreen && !this.root()?.getClientRects().length) return;
          const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
          if (k === ' ' && path[0]?.closest?.('button')) return;
          const handled = {
            ' ': () => this.toggle(), k: () => this.toggle(),
            ArrowLeft: () => this.previewKeyboardSeek(-5), ArrowRight: () => this.previewKeyboardSeek(5), j: () => this.seekBy(-10), l: () => this.seekBy(10),
            ArrowUp: () => this.setVolume(this.volume + 0.1), ArrowDown: () => this.setVolume(this.volume - 0.1),
            m: () => this.toggleMute(), f: () => this.toggleFullscreen(), t: () => this.toggleTheater(), c: () => this.toggleSubs(),
            n: () => this.playNext(), s: () => this.skipSegment(), p: () => this.pip(),
            '>': () => this.setSpeed(SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(this.speed) + 1)]),
            '<': () => this.setSpeed(SPEEDS[Math.max(0, SPEEDS.indexOf(this.speed) - 1)]),
            '?': () => this.openMenu('help'),
            Escape: () => {
              if (this.menu) this.menu = '';
              else if (this.fullscreen) this.toggleFullscreen();
              else this.backFromVideo();
            },
          }[k];
          if (!handled || (k === 't' && !this.external?.setTheater) ||
              (k === 'Escape' && this.inline && !this.fullscreen && !this.menu && this.item?.type !== 'youtube')) return;
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat || k === 'ArrowLeft' || k === 'ArrowRight' || k === 'ArrowUp' || k === 'ArrowDown') handled();
          this.poke();
        };
        this._keyUpHandler = e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') this.commitKeyboardSeek();
        };
        this._keyBlurHandler = () => this.commitKeyboardSeek();
        document.addEventListener('keydown', this._keyHandler, true);
        document.addEventListener('keyup', this._keyUpHandler, true);
        window.addEventListener('blur', this._keyBlurHandler);
        this._fsHandler = () => this.syncFullscreen();
        document.addEventListener('fullscreenchange', this._fsHandler);
        document.addEventListener('webkitfullscreenchange', this._fsHandler);
      },
      _unbindKeys() {
        if (this._keyHandler) document.removeEventListener('keydown', this._keyHandler, true);
        if (this._fsHandler) {
          document.removeEventListener('fullscreenchange', this._fsHandler);
          document.removeEventListener('webkitfullscreenchange', this._fsHandler);
        }
        document.removeEventListener('keyup', this._keyUpHandler, true);
        window.removeEventListener('blur', this._keyBlurHandler);
        this._keyboardSeek = null;
        this._keyHandler = null;
      },
    });
    const refreshOpenPlayer = () => {
      const player = Alpine.store('player');
      if (player.open) player.refreshPlaybackPreferences();
    };
    window.addEventListener('pimedia:auth-changed', () => {
      Alpine.store('player').usePlaybackAccount();
      refreshOpenPlayer();
    });
    window.addEventListener('focus', refreshOpenPlayer);
    window.addEventListener('online', refreshOpenPlayer);
    window.addEventListener('atrium:did-foreground', refreshOpenPlayer);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshOpenPlayer(); });
  });

  // ── Library component (lives inside the Watch tab) ──────────────────────
  window.pmWatch = function pmWatch() {
    return {
      wHome: null,
      wHomeLoading: false,
      wHomeError: '',
      wGrid: [],
      wGridType: '',
      wGridTotal: 0,
      wGridSort: 'added',
      wGridQuery: '',
      wGridLoading: false,
      wTitle: null,
      wTitleLoading: false,
      wSeasonOpen: false,
      wSeriesMode: '',
      wSeriesItem: null,
      wSeriesName: '',
      wSeriesYear: '',
      wSeriesResults: null,
      wSeriesChoice: null,
      wSeriesBusy: false,
      wSeriesError: '',
      wBill: 0,
      // What TMDB says the show has, so seasons and episodes that are not
      // downloaded yet still show up (greyed out, with a Download button).
      wCatalog: null,
      wMissingSeason: 0,
      wSeasonEpisodes: {},
      fmt, runtimeLabel,

      wHomeMode: false,
      wOfflineIds: {},
      wOfflineBusy: {},
      wInitHome() {
        this.wHomeMode = true;
        API.watchArtCookie();
        this.wLoadHome();
        window.addEventListener('pimedia:watch-changed', () => this.wLoadHome(true));
        // A saved Home is drawn first; swap in the refreshed copy when it lands.
        window.addEventListener('pimedia:api-cache-updated', ({ detail }) => {
          if (detail?.path === '/api/v1/watch/home') this.wLoadHome();
        });
        // Never hold the Home skeleton forever on a slow or silent server.
        setTimeout(() => { this.wHomeSettled = true; }, 8000);
      },
      // True once Home knows whether there is a billboard to show.
      wHomeSettled: false,
      wInit() {
        API.watchArtCookie();
        this.wOfflineRefresh();
        window.addEventListener('pimedia:offline-downloads-changed', () => this.wOfflineRefresh());
        window.addEventListener('pimedia:watch-open', (event) => {
          const it = event.detail;
          if (!it) return;
          if (typeof this.setTorrentDesktopSection === 'function' && !['home', 'movies', 'shows'].includes(this.desktopTorrentSection)) this.setTorrentDesktopSection('home');
          setTimeout(() => this.wOpenTitle(it), 30);
        });
        window.addEventListener('pimedia:watch-changed', ({ detail } = {}) => {
          if (Alpine.store('app')?.activeTab !== 'torrent_cinema' || Alpine.store('app')?.offlineMode) return;
          this.wLoadHome(true);
          if (['movies', 'shows'].includes(this.wSection())) this.wLoadGrid();
          if (this.wTitle && detail?.action === 'delete' && detail.id === this.wTitle.item.id) this.wCloseTitle();
          else if (this.wTitle) this.wOpenTitle(this.wTitle.item, this.wTitle.season_id, true);
        });
        window.addEventListener('pimedia:access-changed', ({ detail }) => {
          if (!detail.manage_series && this.$refs.seriesOptions?.open) this.$refs.seriesOptions.close();
        });
        window.addEventListener('pimedia:library-refreshed', ({ detail }) => {
          if (detail === 'watch' && this.wGridType) this.wLoadGrid();
        });
      },
      wSection() {
        return this.desktopTorrentSection;
      },
      wSync(section) {
        if (Alpine.store('app')?.offlineMode) return;
        if (this.wTitle) this.wCloseTitle();
        if (section === 'home' && !this.wHome && !this.wHomeLoading) this.wLoadHome();
        if (section === 'movies' || section === 'shows') {
          const type = section === 'movies' ? 'movie' : 'series';
          if (this.wGridType !== type) { this.wGridType = type; this.wGrid = []; this.wGridQuery = ''; this.wLoadGrid(); }
        }
      },
      async wLoadHome(force = false) {
        if (Alpine.store('app')?.offlineMode) this.wHomeSettled = true;
        if (this.wHomeLoading || Alpine.store('app')?.offlineMode) return;
        this.wHomeLoading = true;
        this.wHomeError = '';
        try {
          if (force) API.invalidateCache?.('/api/v1/watch/home');
          this.wHome = await API.watchHome();
        } catch (e) {
          this.wHomeError = e?.message || 'Your library could not be loaded.';
        } finally { this.wHomeLoading = false; this.wHomeSettled = true; }
      },
      async wLoadGrid(more = false) {
        if (Alpine.store('app')?.offlineMode) return;
        this.wGridLoading = true;
        try {
          const data = await API.watchLibrary({ type: this.wGridType, sort: this.wGridSort, q: this.wGridQuery, start: more ? this.wGrid.length : 0, limit: 60 });
          this.wGrid = more ? [...this.wGrid, ...(data.items || [])] : (data.items || []);
          this.wGridTotal = data.total || this.wGrid.length;
        } catch { if (!more) this.wGrid = []; }
        finally { this.wGridLoading = false; }
      },
      wBillboard() { return this.wHome?.billboard || null; },
      wRows() { return this.wHome?.rows || []; },
      wMeta(it) {
        if (!it) return [];
        return [it.year, it.rating, it.type === 'series' ? (it.unplayed_count ? `${it.unplayed_count} unwatched` : 'Series') : runtimeLabel(it.runtime_seconds), (it.genres || []).slice(0, 2).join(' · ')].filter(Boolean);
      },
      wCardSub(it) {
        if (it.type === 'episode') {
          const left = it.runtime_seconds && it.position_seconds ? `${Math.max(1, Math.round((it.runtime_seconds - it.position_seconds) / 60))} min left` : 'Up next';
          return [it.code, left].filter(Boolean).join(' · ');
        }
        if (it.position_seconds && it.runtime_seconds) return `${runtimeLabel(it.runtime_seconds - it.position_seconds)} left`;
        return [it.year, it.type === 'series' ? 'Series' : runtimeLabel(it.runtime_seconds)].filter(Boolean).join(' · ');
      },
      wCardTitle(it) { return it.type === 'episode' ? (it.series_title || it.title) : it.title; },
      wWideArt(it) { return it.thumb || it.backdrop || it.poster; },
      wActivate(it) {
        if (!it) return;
        if (it.type === 'episode' || (it.type === 'movie' && it.position_seconds)) return this.wPlay(it);
        this.wOpenTitle(it);
      },
      wPlay(it, start) {
        if (this.wIsOffline(it) && (Alpine.store('app')?.offlineMode || navigator.onLine === false)) return this.wPlayOffline(it);
        Alpine.store('player').play(it.id, { item: it, ...(start != null ? { start } : {}) });
      },
      async wPlayOffline(it) {
        try {
          const record = await window.PiMediaOffline.getFile(this.wOfflineIds[it.id]);
          const result = await window.PiMediaOffline.fileObjectUrl(record);
          await Alpine.store('player').playLocal(result.url, { key: record.id, item: { ...it, title: it.title || record.title }, retry: () => this.wPlayOffline(it) });
        } catch (e) {
          Alpine.store('app')?.toast?.(e?.message || 'The saved copy could not be opened.', 'bad', 7000);
        }
      },
      async wOpenTitle(it, season = '', quiet = false) {
        if (!it?.id) return;
        if (this.wHomeMode) {
          Alpine.store('app').showTab('torrent_cinema');
          setTimeout(() => window.dispatchEvent(new CustomEvent('pimedia:watch-open', { detail: it })), 60);
          return;
        }
        const run = this.wTitleRun = (this.wTitleRun || 0) + 1;
        if (!quiet) { this.wTitleLoading = true; this.wTitle = { item: it, episodes: [], seasons: [] }; this.wCatalog = null; this.wSeasonEpisodes = {}; }
        this.wMissingSeason = 0;
        try {
          const id = it.type === 'episode' && it.series_id ? it.series_id : it.id;
          const data = await API.watchItem(id, season);
          if (run !== this.wTitleRun) return;
          if (this.wTitle?.item?.tmdb_id !== data.item?.tmdb_id) {
            this.wCatalog = null;
            this.wSeasonEpisodes = {};
          }
          this.wTitle = data;
          if (data?.item?.type === 'series') this.wLoadCatalog(data);
          if (!quiet) Alpine.nextTick(() => document.querySelector('.pmWatchTitle')?.scrollTo?.({ top: 0 }));
        } catch (e) {
          if (run === this.wTitleRun && (!quiet || e.status === 404)) {
            this.wTitle = null;
            if (!quiet) Alpine.store('app')?.toast?.(e?.message || 'That title could not be opened.', 'error');
          }
        } finally { if (run === this.wTitleRun) this.wTitleLoading = false; }
      },
      wCloseTitle() {
        this.wTitleRun = (this.wTitleRun || 0) + 1;
        this.wTitleLoading = false;
        this.wTitle = null;
        if (this.$refs.seriesOptions?.open) this.$refs.seriesOptions.close();
      },
      wSeriesOpen() {
        const item = this.wTitleItem();
        if (item.type !== 'series' || !Alpine.store('app')?.canManageSeries) return;
        this.wSeriesItem = item;
        this.wSeriesName = item.title || '';
        this.wSeriesYear = '';
        this.wSeriesResults = this.wSeriesChoice = null;
        this.wSeriesError = '';
        this.wSeriesMode = 'menu';
        this.$refs.seriesOptions.showModal();
      },
      async wSeriesSearch() {
        const item = this.wSeriesItem;
        const name = this.wSeriesName.trim();
        if (!item || this.wSeriesBusy || !name) return;
        this.wSeriesBusy = true;
        this.wSeriesError = '';
        this.wSeriesResults = null;
        try {
          const data = await API.watchSeriesMatches(item.id, name, this.wSeriesYear.trim());
          if (this.wSeriesItem?.id === item.id) this.wSeriesResults = data.items || [];
        } catch (error) {
          this.wSeriesError = error.message;
        } finally { this.wSeriesBusy = false; }
      },
      async wSeriesSubmit(deleting = false) {
        const item = this.wSeriesItem;
        if (!item || this.wSeriesBusy || !Alpine.store('app')?.canManageSeries) return;
        this.wSeriesBusy = true;
        this.wSeriesError = '';
        try {
          if (deleting) await API.watchDeleteSeries(item.id);
          else await API.watchReidentify(item.id, this.wSeriesChoice.id);
          this.$refs.seriesOptions.close();
          API.watchChanged({ id: item.id, action: deleting ? 'delete' : 'reidentify' });
          Alpine.store('app').toast(deleting ? 'Series deleted' : 'Series updated', 'ok');
        } catch (error) {
          this.wSeriesError = error.message;
        } finally { this.wSeriesBusy = false; }
      },
      wTitleItem() { return this.wTitle?.item || {}; },
      wPrimary() {
        const t = this.wTitle; if (!t) return null;
        const it = t.item || {};
        if (it.type === 'series') {
          const n = t.next_up;
          if (n) return { label: n.position_seconds ? `Resume ${n.code || ''}`.trim() : `Play ${n.code || ''}`.trim(), item: n };
          const episodes = t.episodes || [];
          const first = episodes.find(episode => !episode.played) || episodes[0];
          return first ? { label: `Play ${first.code || ''}`.trim(), item: first } : null;
        }
        return { label: it.position_seconds ? 'Resume' : 'Play', item: it };
      },
      wSeasonLabel() {
        if (this.wMissingSeason) return `Season ${this.wMissingSeason}`;
        const s = (this.wTitle?.seasons || []).find(x => x.id === this.wTitle?.season_id);
        return s?.title || 'Season';
      },
      wSeasonStats() {
        if (this.wMissingSeason) {
          const n = this.wMissingEpisodes().length;
          return n ? `${n} episode${n === 1 ? '' : 's'} · not downloaded` : 'Not downloaded';
        }
        const eps = this.wTitle?.episodes || [];
        const watched = eps.filter(e => e.played).length;
        return `${eps.length} episode${eps.length === 1 ? '' : 's'}${watched ? ` · ${watched} watched` : ''}`;
      },
      async wPickSeason(id) {
        this.wSeasonOpen = false;
        if (!this.wTitle) return;
        const it = this.wTitle.item;
        await this.wOpenTitle(it, id, true);
      },
      async wLoadCatalog(data = this.wTitle) {
        const item = data?.item || {};
        const key = item.id;
        try {
          let tmdbId = item.tmdb_id;
          if (!tmdbId && item.title) {
            const seeds = await API.torrentRecommendationSeeds(item.title, 6);
            const norm = v => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            const tv = (seeds.items || []).filter(row => row.type === 'tv' && row.tmdbId);
            const match = tv.find(row => norm(row.title) === norm(item.title) && (!item.year || Number(row.year) === Number(item.year)))
              || tv.find(row => norm(row.title) === norm(item.title));
            tmdbId = match?.tmdbId;
          }
          if (!tmdbId) return;
          const details = await API.torrentMediaDetails('tv', tmdbId);
          if (this.wTitle?.item?.id !== key) return;
          this.wCatalog = { tmdbId, seasons: (details.seasons || []).filter(row => Number(row.number) > 0) };
          this.wLoadSeasonEpisodes();
        } catch (e) {
          if (this.wTitle?.item?.id === key) this.wCatalog = null;
        }
      },
      wCurrentSeasonNumber() {
        if (this.wMissingSeason) return this.wMissingSeason;
        const s = (this.wTitle?.seasons || []).find(x => x.id === this.wTitle?.season_id);
        return Number(s?.number || 0);
      },
      async wLoadSeasonEpisodes(number = this.wCurrentSeasonNumber()) {
        const tmdbId = this.wCatalog?.tmdbId;
        if (!tmdbId || !number || this.wSeasonEpisodes[number]) return;
        try {
          const data = await API.torrentMediaSeasonDetails('tv', tmdbId, number);
          this.wSeasonEpisodes = { ...this.wSeasonEpisodes, [number]: data.episodes || [] };
        } catch {}
      },
      // Library seasons merged with TMDB's list. state: owned | partial | missing.
      wSeasonRows() {
        const lib = this.wTitle?.seasons || [];
        const rows = new Map();
        for (const s of lib) {
          const n = Number(s.number ?? -1);
          rows.set(n >= 0 ? `n${n}` : `id${s.id}`, { key: s.id, id: s.id, number: n, title: s.title, owned: Number(s.count || 0), total: 0 });
        }
        for (const s of this.wCatalog?.seasons || []) {
          const n = Number(s.number);
          const aired = Number(s.airedEpisodeCount || 0);
          const row = rows.get(`n${n}`);
          if (row) { row.total = aired; continue; }
          if (!aired) continue;
          rows.set(`n${n}`, { key: `missing-${n}`, id: null, number: n, title: s.name && !/^season \d+$/i.test(s.name) ? `Season ${n} · ${s.name}` : `Season ${n}`, owned: 0, total: aired });
        }
        return [...rows.values()]
          .sort((a, b) => (a.number < 0 ? 999 : a.number) - (b.number < 0 ? 999 : b.number))
          .map(row => ({ ...row, state: !row.id ? 'missing' : (row.total && row.owned < row.total ? 'partial' : 'owned') }));
      },
      wSeasonRowNote(row) {
        if (row.state === 'missing') return `Not downloaded · ${row.total} episode${row.total === 1 ? '' : 's'}`;
        if (row.state === 'partial') return `${row.owned} of ${row.total} episodes`;
        return row.owned ? `${row.owned} episode${row.owned === 1 ? '' : 's'}` : '';
      },
      wMissingSeasonCount() {
        return this.wSeasonRows().filter(row => row.state === 'missing').length;
      },
      async wPickSeasonRow(row) {
        if (!row) return;
        if (row.id) { this.wMissingSeason = 0; await this.wPickSeason(row.id); this.wLoadSeasonEpisodes(); return; }
        this.wSeasonOpen = false;
        this.wMissingSeason = row.number;
        await this.wLoadSeasonEpisodes(row.number);
      },
      // Aired TMDB episodes of the shown season that Jellyfin does not have.
      wMissingEpisodes() {
        const n = this.wCurrentSeasonNumber();
        const all = this.wSeasonEpisodes[n] || [];
        const today = new Date().toISOString().slice(0, 10);
        const aired = all.filter(e => !e.airDate || e.airDate <= today);
        if (this.wMissingSeason) return aired;
        const have = new Set((this.wTitle?.episodes || []).map(e => Number(e.episode)));
        return aired.filter(e => !have.has(Number(e.number)));
      },
      wGetMissing(opts = {}) {
        const it = this.wTitleItem();
        const season = Number(opts.season || this.wCurrentSeasonNumber() || 1);
        if (typeof this.torrentDownloadFromLibrary !== 'function') {
          Alpine.store('app')?.toast?.('Open Watch on this device to download from here.', 'warn');
          return;
        }
        this.torrentDownloadFromLibrary({
          title: it.title,
          year: it.year,
          tmdbId: this.wCatalog?.tmdbId || it.tmdb_id || null,
          posterUrl: it.poster || '',
          overview: it.overview || '',
        }, { season, episode: opts.episode || 0, missingOnly: !!opts.missingOnly });
      },
      async wToggleFavorite(it) {
        const next = !it.favorite;
        it.favorite = next;
        try { await API.watchFavorite(it.id, next); Alpine.store('app')?.toast?.(next ? `Added ${it.title} to My list` : `Removed ${it.title} from My list`, 'ok'); this.wLoadHome(true); }
        catch { it.favorite = !next; Alpine.store('app')?.toast?.('Jellyfin did not save that change.', 'error'); }
      },
      async wTogglePlayed(it) {
        const next = !it.played;
        it.played = next;
        try { await API.watchPlayed(it.id, next); }
        catch { it.played = !next; Alpine.store('app')?.toast?.('Jellyfin did not save that change.', 'error'); }
      },
      wSearch() { this.wLoadGrid(false); },

      // Offline copies: the server makes a browser-playable MP4 of the
      // Jellyfin file and this browser keeps it (see PiMediaOffline).
      async wOfflineRefresh() {
        try {
          const rows = await window.PiMediaOffline?.listFiles?.() || [];
          const ids = {};
          for (const row of rows) if (row.jellyfin_id) ids[row.jellyfin_id] = row.id;
          this.wOfflineIds = ids;
        } catch { this.wOfflineIds = {}; }
      },
      wIsOffline(it) { return !!(it?.id && this.wOfflineIds[it.id]); },
      wOfflineLabel(it) {
        if (!it?.id) return '';
        return this.wOfflineBusy[it.id] || (this.wIsOffline(it) ? 'Downloaded' : 'Download');
      },
      async wDownload(it) {
        if (!it?.id || this.wOfflineBusy[it.id] || !window.PiMediaOffline?.saveLibraryVideo) return;
        if (this.wIsOffline(it)) return this.wPlayOffline(it);
        const label = it.type === 'episode' ? [it.series_title, it.code, it.title].filter(Boolean).join(' · ') : it.title;
        const jobId = `watch-offline:${it.id}`;
        const downloads = Alpine.store('offlineDownloads');
        const setBusy = text => { this.wOfflineBusy = { ...this.wOfflineBusy, [it.id]: text }; };
        setBusy('Preparing…');
        downloads?.upsert({ id: jobId, kind: 'video', title: label, subtitle: 'Finding the file', status: 'active', done: 1, total: 100, progress: 1 });
        try {
          const src = await API.watchOfflineSource(it.id);
          await window.PiMediaOffline.saveLibraryVideo({
            root: src.root, rel: src.path, filename: src.filename, size: src.size, title: label,
            jellyfin_id: it.id, series_title: it.series_title || '', poster_url: it.poster || '',
          }, p => {
            const saving = p.phase === 'save';
            setBusy(`${saving ? 'Saving' : 'Converting'} ${p.progress}%`);
            downloads?.upsert({
              id: jobId, kind: 'video', title: label, status: 'active',
              subtitle: saving ? 'Saving to this device' : 'Making a playable copy on the server',
              done: p.progress, total: 100, progress: p.progress, root: src.root, rel: src.path, watch_id: it.id, cancelable: !saving,
            });
          });
          downloads?.complete(jobId, { title: label, subtitle: 'Ready offline', cancelable: false });
          Alpine.store('app')?.toast?.(`${label} is ready offline`, 'ok', 6000);
          await this.wOfflineRefresh();
        } catch (e) {
          const message = e?.message || 'Could not download this for offline';
          downloads?.fail(jobId, message, { title: label, cancelable: false });
          Alpine.store('app')?.toast?.(message, 'bad', 8000);
        } finally {
          const next = { ...this.wOfflineBusy };
          delete next[it.id];
          this.wOfflineBusy = next;
        }
      },
    };
  };
})();
