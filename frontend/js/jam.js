/* Atrium Jam: one shared queue and clock, with an independent player per device. */
document.addEventListener('alpine:init', () => {
  const Alpine = window.Alpine;
  Alpine.store('jam', {
    rooms: [], roomsLoading: false,
    outputMenuOpen: false, outputBusy: false, optionBusy: '', open: false, session: null, invite: '', link: '', qr: '', appQr: '',
    inviteBase: '', inviteBaseInput: '',
    listening: false, needsTap: false, busy: false, error: '',
    query: '', results: [], suggestions: [], _timer: null, _loading: false,
    _lastPublished: 0, _oldSettings: null, _lastRefresh: 0,
    leavingSongs: {}, _leavingTimers: {},
    get canControl() { return !!this.session; },
    get ready() { return (this.session?.queue || []).filter(row => row.status === 'ready'); },
    songKey(song) {
      const clean = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
        .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      return `${clean(song?.artist)}|${clean(song?.title || song?.track)}`;
    },
    isLeaving(song) { return !!this.leavingSongs[this.songKey(song)]; },
    isListed(song) {
      const key = this.songKey(song);
      return !!key && (this.isLeaving(song) || !(this.session?.queue || []).some(row => this.songKey(row) === key));
    },
    listedSongs(rows) { return (rows || []).filter(row => this.isListed(row)); },
    _markLeaving(key) {
      if (!key || key === '|' || this.leavingSongs[key]) return;
      this.leavingSongs = { ...this.leavingSongs, [key]: true };
      clearTimeout(this._leavingTimers[key]);
      this._leavingTimers[key] = setTimeout(() => {
        const next = { ...this.leavingSongs };
        delete next[key];
        this.leavingSongs = next;
        delete this._leavingTimers[key];
        this._notice();
      }, 360);
    },
    _deviceId() {
      if (this.deviceId) return this.deviceId;
      // Each tab needs its own audio connection. Reusing one localStorage ID
      // made every tab believe it was the selected output and could double play.
      try {
        this.deviceId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      } catch { this.deviceId = Array.from({ length: 4 }, () => Math.random().toString(16).slice(2).padEnd(8, '0').slice(0, 8)).join(''); }
      return this.deviceId;
    },
    _deviceLabel() {
      const ua = navigator.userAgent || '';
      const device = /iPhone|iPod/.test(ua) ? 'iPhone'
        : /iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad'
        : /Android/.test(ua) ? 'Android' : /Macintosh/.test(ua) ? 'Mac' : 'Computer';
      const client = /AtriumIOS|Homeport\//.test(ua) ? 'Atrium app'
        : /Edg\//.test(ua) ? 'Edge' : /Firefox|FxiOS/.test(ua) ? 'Firefox'
        : /Chrome|CriOS/.test(ua) ? 'Chrome' : /Safari/.test(ua) ? 'Safari' : 'Browser';
      return device + ' · ' + client;
    },
    get selectedHere() {
      if (!this.session) return false;
      if (this.session.activeOutputIds) return this.session.activeOutputIds.includes(this._deviceId());
      return this.session.multiDevice || this.session.outputDeviceId === this._deviceId();
    },
    get playingHere() { return !!(this.listening && this.selectedHere); },
    get outputState() {
      if (!this.session?.playing) return 'paused';
      const ids = this.session.activeOutputIds;
      if (!ids) return ''; // Compatibility with an older server during updates.
      const states = ids.map(id => this.session.devices.find(device => device.id === id)?.state || 'connecting');
      if (!states.length) return 'disconnected';
      for (const state of ['error', 'blocked', 'muted', 'connecting', 'loading']) if (states.includes(state)) return state;
      return states.every(state => state === 'playing') ? 'playing' : 'loading';
    },
    get outputFeedback() {
      if (!this.session?.playing || !this.outputState || this.outputState === 'playing') return '';
      const label = this.outputLabel;
      if (this.outputState === 'blocked') return `A tap is needed on ${label} to allow sound`;
      if (this.outputState === 'error') return `Audio could not start on ${label}`;
      if (this.outputState === 'muted') return `${label} is muted`;
      if (this.outputState === 'disconnected') return 'The sound output has disconnected';
      return `Connecting sound to ${label}…`;
    },
    _primeOutput() {
      const pp = Alpine.store('previewPlayer');
      // Prepare both media APIs in the join/start gesture, including remote
      // outputs that may receive the shared crossfade toggle later.
      pp?._xfUnlock?.(true);
      if (!pp || this._audioPrimed || pp.active || pp.audioUrl) return;
      const audio = pp._audioEl || document.querySelector?.('[data-pm-global-audio]');
      if (!audio) return;
      pp._audioEl = audio;
      const source = 'data:audio/wav;base64,UklGRmQBAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YUABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
      // Priming events must not appear as a song starting in the solo player.
      const events = ['loadedmetadata', 'durationchange', 'canplay', 'playing', 'pause', 'timeupdate', 'ended', 'error', 'waiting', 'stalled'];
      const shield = event => { if (audio.src === source) event.stopImmediatePropagation(); };
      for (const event of events) audio.addEventListener?.(event, shield, true);
      const finish = () => {
        if (audio.src === source) audio.pause();
        for (const event of events) audio.removeEventListener?.(event, shield, true);
      };
      try {
        audio.src = source;
        // Do not mute: Safari treats a muted play separately from permission
        // to start an audible track. This clip contains only zero samples.
        audio.muted = false;
        const promise = audio.play();
        this._audioPrimed = true;
        Promise.resolve(promise).then(finish, () => { this._audioPrimed = false; finish(); });
      } catch { this._audioPrimed = false; finish(); }
    },
    async _reportPlayback() {
      if (!this.session || !API.jamListenerState || this._reporting) return;
      const player = Alpine.store('previewPlayer'), audio = player?._audioEl;
      let state = 'remote';
      if (this.playingHere) {
        state = !this.session.playing ? 'paused' : this.needsTap ? 'blocked' : player?.error || audio?.error ? 'error'
          : player?.openKey === 'jam:' + this.session.currentId && audio && !audio.paused && !audio.ended && audio.readyState >= 3
            ? audio.muted || audio.volume === 0 ? 'muted' : 'playing' : 'loading';
      }
      const report = {state, entryId: this.session.currentId, outputRevision: this.session.outputRevision || 0,
        clientVersion: String(window.PIMEDIA_ASSET_VERSION || ''), nativeControls: this.nativeControls || '',
        audioReady: !!(this._audioPrimed || audio && !audio.paused && !audio.ended),
        position: player?.openKey === 'jam:' + this.session.currentId && audio?.readyState >= 1 && Number.isFinite(audio.currentTime) ? audio.currentTime : this._position(this.session),
        clockUpdatedAt: this.session.updatedAt, transportDelay: (this._rtt || 0) / 2};
      const { position, transportDelay, ...identity } = report;
      const key = JSON.stringify([this.session.id, this._deviceId(), identity]);
      if (key === this._reportKey && Date.now() - (this._reportAt || 0) < (this.playingHere && this.session.playing ? 2000 : 10000)) return;
      const id = this.session.id;
      this._reporting = true;
      try {
        const response = await API.jamListenerState(id, this._deviceId(), report);
        if (this.session?.id === id) this._set(response.session);
        this._reportKey = key; this._reportAt = Date.now();
      } catch { /* Presence/poll retries; a network error is not an audio error. */ }
      finally { this._reporting = false; }
    },
    get localOutput() {
      return this.session?.devices?.find(device =>
        device.id === this._deviceId() || device.connectionIds?.includes(this._deviceId()));
    },
    get outputLabel() {
      if (this.session?.multiDevice) return 'All connected devices';
      const device = this.session?.devices?.find(row => row.id === this.session.outputDeviceId);
      return device ? `${device.name}’s ${device.label}` : this.session?.outputDeviceId ? 'Device disconnected' : 'Choose a device';
    },
    get outputChoice() {
      if (this.session?.multiDevice) return 'all';
      const id = this.session?.outputDeviceId;
      if (id === this._deviceId() || id === this.localOutput?.id) return 'self';
      return this.otherDevices.some(device => device.id === id) ? id : '';
    },
    get otherDevices() {
      return (this.session?.devices || []).filter(device => device.id !== this._deviceId() && !device.connectionIds?.includes(this._deviceId()));
    },
    chooseOutput(value) {
      this.outputMenuOpen = false;
      return this.changeOutput({ value });
    },
    async changeOutput(picker) {
      const value = picker.value;
      if (!value || this.outputBusy || (value === this.outputChoice && !this.needsTap)) return;
      this.outputBusy = true;
      this.error = '';
      try {
        if (value === 'self') await this.listen();
        else if (value === 'all') await this.setMultiDevice(true);
        else await this.selectOutput(value);
      } finally {
        this.outputBusy = false;
        picker.value = this.outputChoice;
      }
    },
    expandedArtwork(row) {
      return row?.status === 'ready' ? API.jamCoverUrl(this.session.id, row.id, true) : '';
    },
    upcoming() {
      const current = this.session.queue.findIndex(row => row.id === this.session.currentId);
      return this.session.queue.slice(current + 1).filter(row => !row.autoplay || this.session.autoplay);
    },
    async keep(entry) {
      try { this._set((await API.jamQueue(this.session.id, 'keep', entry.id)).session); }
      catch (error) { this._fail(error); }
    },
    get player() {
      const local = Alpine.store('previewPlayer'), session = this.session;
      if (!session || (local?.active && ['video', 'audiobook', 'podcast'].includes(local.item?.mediaKind))) return local;
      const jam = this;
      const current = session.queue.find(row => row.id === session.currentId);
      const item = current ? { ...current, key: 'jam:' + current.id, provider: 'navidrome',
        mediaKind: 'music', sub: current.artist, artworkUrl: jam.artwork(current) } : { title: 'Jam is ready', mediaKind: 'music' };
      const duration = Number(current?.duration || 0);
      const position = () => Math.min(duration || Infinity, jam.playerPosition(jam.playerClock || Date.now()));
      return {
        active: true, sharedJam: true, item, duration, get time() { return position(); }, openKey: item.key || 'jam:' + session.id,
        playing: session.playing && !(jam.playingHere && jam.needsTap),
        loading: !!(session.playing && ['connecting', 'loading'].includes(jam.outputState) || jam.playingHere && local?.loading),
        loadLyrics: fresh => API.jamLyrics(session.id, current.id, fresh),
        get lyricsOpen() { return local.lyricsOpen; },
        set lyricsOpen(value) { local.lyricsOpen = value; },
        autoplay: session.autoplay, repeat: session.repeat, shuffle: session.shuffle,
        hasNext: jam.upcoming().some(row => row.status === 'ready') || !!session.autoplay,
        autoplayLoading: !!session.autoplayLoading || !!jam._fillingAutoplay,
        get display() { return { kind: 'preview', source: 'Jam', title: item.title, sub: item.artist || session.hostName,
          progress: duration ? 100 * position() / duration : null, isAudio: true, state: session.playing ? 'playing' : 'paused' }; },
        artStyle: (track = item) => local.artStyle(track),
        hiresArtStyle: () => local.artStyle({ ...item, artworkUrl: jam.expandedArtwork(current) || item.artworkUrl }),
        upcoming: () => jam.upcoming().map(row => ({ ...row, key: 'jam:' + row.id, artworkUrl: jam.artwork(row) })),
        toggle: () => jam.toggleFromPlayer(),
        next: () => jam.next(),
        previous: () => jam.previous(),
        toggleShuffle: () => jam.toggleOption('shuffle'),
        toggleRepeat: () => jam.toggleOption('repeat'),
        toggleAutoplay: () => jam.toggleOption('autoplay'),
        play: track => track.status === 'ready' && jam.control(track.id, true),
        removeQueued: key => jam.remove(session.queue.find(row => 'jam:' + row.id === key)),
        beginScrub(event) { event.currentTarget.setPointerCapture?.(event.pointerId); },
        moveScrub() {},
        endScrub(event) {
          if (!current || !duration || event.type === 'pointercancel') return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (rect.width) jam.control(current.id, session.playing, duration * Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
        },
      };
    },
    _remoteMediaControl(playing) {
      if (!this.session || Date.now() < (this._handoffUntil || 0)) return;
      this.control(this.session.currentId, playing, this.playerPosition(),
        { expectedRevision: this.session.revision });
    },
    _publishRemotePlayer() {
      const session = this.session;
      const row = session?.queue.find(entry => entry.id === session.currentId);
      const local = Alpine.store('previewPlayer');
      const otherMedia = local?.active && ['video', 'audiobook', 'podcast'].includes(local.item?.mediaKind);
      const remote = !!(session && row && !this.playingHere && !otherMedia);
      const bridge = window.webkit?.messageHandlers?.atriumJamNowPlaying;
      if (bridge) {
        const payload = remote ? {
          sessionId: session.id, token: Alpine.store('app')?.token || '',
          session, position: this.playerPosition(),
          artwork: API.jamCoverUrl(session.id, row.id, true),
        } : { clear: true };
        // WKScriptMessage drops Proxy-valued properties. Alpine's reactive
        // session must become plain data before Swift can receive its queue.
        try { bridge.postMessage(JSON.parse(JSON.stringify(payload))); }
        catch { this.nativeControls = 'failed'; }
      }
      if (!remote || typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
      const media = navigator.mediaSession;
      media.metadata = new MediaMetadata({
        title: row.title, artist: row.artist, album: row.album || 'Atrium Jam',
        artwork: [{src: new URL(API.jamCoverUrl(session.id, row.id, true), location.href).href}],
      });
      media.playbackState = session.playing ? 'playing' : 'paused';
      if (row.duration > 0) {
        try { media.setPositionState({duration: row.duration, playbackRate: 1, position: Math.min(row.duration, this._position(session))}); } catch {}
      }
      for (const [command, handler] of Object.entries({
        play: () => this._remoteMediaControl(true),
        pause: () => this._remoteMediaControl(false),
        nexttrack: () => this.next(), previoustrack: () => this.previous(),
        seekto: event => this.control(row.id, this.session.playing, event.seekTime),
      })) { try { media.setActionHandler(command, handler); } catch {} }
    },
    _notice() { window.dispatchEvent(new Event('atrium:jam-changed')); },
    _fail(error) { this.error = error?.message || 'Jam is unavailable'; this._notice(); },
    _savedKey() { return 'atrium-jam-' + String(Alpine.store('app')?.user?.id || Alpine.store('app')?.user?.jellyfin_id || Alpine.store('app')?.user?.username || 'account').slice(0, 48); },
    _persist() { try { if (this.session) localStorage.setItem(this._savedKey(), JSON.stringify({ id: this.session.id, invite: this.invite })); else localStorage.removeItem(this._savedKey()); } catch {} },
    _defaultInviteBase() {
      const selected = window.ATRIUM_SERVER_ORIGIN || '';
      let saved = '';
      try { saved = localStorage.getItem('atrium-jam-invite-base') || ''; } catch {}
      for (const origin of [saved, selected, location.origin]) {
        try {
          const url = new URL(origin);
          if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password &&
              !['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return url.origin;
        } catch { /* try the next reachable address */ }
      }
      // The Mac's default Docker port is commonly opened as localhost on
      // desktop, which a phone cannot scan. Use its LAN mDNS name instead.
      if (['localhost', '127.0.0.1'].includes(location.hostname) && location.port === '8009')
        return 'http://pimedia.local:8009';
      return '';
    },
    nativeInviteLink(webLink) {
      try {
        const incoming = new URL(webLink);
        const id = incoming.searchParams.get('jam'), invite = new URLSearchParams(incoming.hash.slice(1)).get('invite');
        if (!/^[a-f0-9]{24}$/.test(id || '') || !invite || invite.length < 20 || invite.length > 100) return '';
        const server = ['localhost', '127.0.0.1'].includes(incoming.hostname) ? this._defaultInviteBase() : incoming.origin;
        if (!server || !(/^https:\/\//.test(server) || /^http:\/\/[^/]+\.local(?::\d+)?$/.test(server))) return '';
        const query = new URLSearchParams({ server, jam: id, invite });
        return `atrium://join?${query}`;
      } catch { return ''; }
    },
    appLink() { return this.nativeInviteLink(this.incomingInvite || location.href); },
    saveInviteBase(value = this.inviteBaseInput) {
      try {
        const url = new URL(String(value || '').trim());
        if (!['https:', 'http:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.search || url.hash || url.pathname !== '/' || ['localhost', '127.0.0.1', '::1'].includes(url.hostname))
          throw new Error('Enter an Atrium address other people can reach');
        this.inviteBase = url.origin;
        this.inviteBaseInput = this.inviteBase;
        localStorage.setItem('atrium-jam-invite-base', this.inviteBase);
        this.error = '';
        if (this.session) this._set(this.session);
      } catch (error) { this._fail(error); }
    },
    _set(session) {
      if (this.session?.id === session?.id && Number(session?.revision || 0) < Number(this.session.revision || 0)) return;
      const previousIds = new Set(this.session?.id === session?.id ? (this.session.queue || []).map(row => row.id) : []);
      if (this.session?.id === session?.id) {
        for (const row of session.queue || []) {
          if (!previousIds.has(row.id)) {
            const key = this.songKey(row);
            if ([...this.suggestions, ...this.results].some(song => this.songKey(song) === key)) this._markLeaving(key);
          }
        }
      }
      const previousVisible = this.session && JSON.stringify([
        this.session.queue?.map(row => [row.id, row.status, row.requestedAt]), this.session.members,
        this.session.currentId, this.session.playing, this.session.shuffle, this.session.repeat, this.session.autoplay, this.session.autoplayLoading, this.session.autoplayEmpty, this.session.crossfade,
        this.session.outputDeviceId, this.session.multiDevice, this.session.devices, this.session.activeOutputIds, this.session.joinLocked,
      ]);
      const previousLink = this.link;
      const previousPlayback = this.session && `${this.session.currentId}:${this.session.playing}`;
      const outputChanged = this.session?.outputDeviceId !== session?.outputDeviceId || this.session?.multiDevice !== session?.multiDevice || JSON.stringify(this.session?.activeOutputIds) !== JSON.stringify(session?.activeOutputIds);
      if (this.session?.id === session?.id && this.session.currentId === session.currentId &&
          (this.session.updatedAt !== session.updatedAt || this.session.position !== session.position)) this._seekToClock = true;
      if (outputChanged) this._handoffUntil = Date.now() + 1000;
      if (this._admissionRequest?.id === session?.id) session = { ...session, joinLocked: this._admissionRequest.locked };
      if (this.session?.id === session?.id) {
        const remaining = new Set((session.members || []).map(member => member.id));
        const left = (this.session.members || []).filter(member => !remaining.has(member.id));
        if (left.length) Alpine.store('app')?.toast?.(`${left.map(member => member.name).join(', ')} left the Jam`, 'info');
      }
      this.session = session;
      if (session) this._accountKey = this._savedKey();
      this._receivedAt = Date.now();
      this.playerClock = this._receivedAt;
      if (this.selectedHere && (!this.listening || outputChanged)) {
        this.listening = true;
        this.needsTap = false;
        this._guardPlayer();
      }
      if (!session?.playing && Alpine.store('previewPlayer')?.openKey?.startsWith('jam:')) {
        Alpine.store('previewPlayer')?._audioEl?.pause();
      }
      if (this.listening && !this.selectedHere) {
        if (this._preview) { this._preview.pause(); this._preview = null; }
        const player = Alpine.store('previewPlayer');
        if (player?.openKey?.startsWith('jam:')) player.close(false);
      }
      if (this.invite && session?.isHost && this.inviteBase) {
        const link = `${this.inviteBase}/?jam=${encodeURIComponent(session.id)}#invite=${encodeURIComponent(this.invite)}`;
        if (link !== previousLink) {
          this.link = link;
          try { const code = qrcode(0, 'M'); code.addData(link); code.make(); this.qr = code.createDataURL(4, 6); } catch { this.qr = ''; }
          try { const appLink = this.nativeInviteLink(link); if (!appLink) throw new Error('No app link'); const code = qrcode(0, 'M'); code.addData(appLink); code.make(); this.appQr = code.createDataURL(4, 6); } catch { this.appQr = ''; }
        }
      } else { this.link = ''; this.qr = ''; this.appQr = ''; }
      this._persist();
      this._publishRemotePlayer();
      const visible = JSON.stringify([
        session?.queue?.map(row => [row.id, row.status, row.requestedAt]), session?.members,
        session?.currentId, session?.playing, session?.shuffle, session?.repeat, session?.autoplay, session?.autoplayLoading, session?.autoplayEmpty, session?.crossfade,
        session?.outputDeviceId, session?.multiDevice, session?.devices, session?.activeOutputIds, session?.joinLocked,
      ]);
      if (previousVisible !== visible || previousLink !== this.link || previousPlayback !== `${session?.currentId}:${session?.playing}`) this._notice();
    },
    async discover() {
      if (this.roomsLoading || !API.jamList) return;
      this.roomsLoading = true; this._notice();
      try { this.rooms = (await API.jamList()).items || []; }
      catch (error) { this._fail(error); }
      finally { this.roomsLoading = false; this._notice(); }
    },
    showMenu() { this.open = true; this.discover(); },
    beginIconPress(event) {
      if (event.button > 0) return;
      this.cancelIconPress(); this._iconHeld = false;
      this._iconTimer = setTimeout(() => { this._iconHeld = true; this.showMenu(); }, 290);
    },
    cancelIconPress() { clearTimeout(this._iconTimer); },
    iconClick() {
      this.cancelIconPress();
      if (this._iconHeld) { this._iconHeld = false; return; }
      return this.toggleMembership();
    },
    async toggleMembership() {
      if (this.busy || this.roomsLoading) return;
      this._primeOutput();
      if (this.session) return this.leave();
      this.error = '';
      await this.discover();
      if (this.error) { this.open = true; return; }
      if (this.rooms.length) { this.open = true; this._notice(); }
      else return this.start();
    },
    async setJoinLocked(locked) {
      if (!this.session?.isHost || this.optionBusy) return;
      const id = this.session.id, previous = this.session.joinLocked;
      this._admissionRequest = { id, locked };
      this.session.joinLocked = locked;
      this.optionBusy = 'admissions'; this.error = ''; this._notice();
      try {
        const result = await API.jamAdmissions(id, locked);
        this._admissionRequest = null;
        if (this.session?.id === id) this._set(result.session);
      } catch (error) {
        this._admissionRequest = null;
        if (this.session?.id === id) this.session.joinLocked = previous;
        this._fail(error);
      } finally { this.optionBusy = ''; this._notice(); }
    },
    async removeMember(memberId) {
      if (!this.session?.isHost || this.optionBusy) return;
      this.optionBusy = memberId; this.error = ''; this._notice();
      try { this._set((await API.jamRemoveMember(this.session.id, memberId)).session); }
      catch (error) { this._fail(error); }
      finally { this.optionBusy = ''; this._notice(); }
    },
    async init() {
      if (this._restoring) return;
      this.inviteBase = this._defaultInviteBase();
      this.inviteBaseInput = this.inviteBase;
      const params = new URLSearchParams(location.search);
      const id = params.get('jam');
      const secret = new URLSearchParams(location.hash.slice(1)).get('invite');
      if (id && secret) {
        this.incomingInvite = location.href;
        this.open = true;
        // Keep the invite in the fragment until a signed-in account joins.
        if (Alpine.store('app')?.token && this.session?.id !== id && !this.busy) await this.join(id, secret);
        return;
      }
      this._restoring = true;
      clearTimeout(this._restoreTimer);
      try {
        const saved = JSON.parse(localStorage.getItem(this._savedKey()) || '{}');
        if (Alpine.store('app')?.authed) {
          const response = saved.id ? await API.jamGet(saved.id) : await API.jamResume?.();
          if (response?.session) {
            this.invite = saved.id === response.session.id ? saved.invite || '' : '';
            this._set(response.session);
            this._set((await API.jamListen(this.session.id, this._deviceId(), this._deviceLabel(), false)).session);
            this._schedule();
          }
        }
      } catch (error) {
        if ([403, 404, 410].includes(error?.status)) this._clear();
        else this._restoreTimer = setTimeout(() => this.init(), 3500);
      } finally { this._restoring = false; }
    },
    async start() {
      if (this.busy) return;
      this._primeOutput();
      this.busy = true; this.error = '';
      try {
        const previousPlayer = Alpine.store('previewPlayer');
        const song = previousPlayer?.active && previousPlayer?.playing &&
          !['podcast', 'audiobook', 'video'].includes(previousPlayer.item?.mediaKind) ? previousPlayer.item : null;
        const starter = song?.title && (song.artist || song.sub) ? {
          artist: song.artist || song.sub, title: song.title,
          trackId: song.provider === 'navidrome' && !String(song.id || '').startsWith('jam:') ? String(song.id || '') : '',
          sharedPlaylistId: song.sharedPlaylistId || song.sourceResult?.sharedPlaylistId || '',
          artwork: song.artworkUrl || song.coverUrl || '',
        } : null;
        const inherited = { autoplay: !!previousPlayer?.autoplay, crossfade: !!previousPlayer?.crossfade };
        const result = await API.jamCreate(inherited);
        this.invite = result.invite;
        this._set(result.session);
        this.open = true; this.listening = true;
        this._set((await API.jamListen(this.session.id, this._deviceId(), this._deviceLabel())).session);
        this._guardPlayer();
        if (starter) {
          let entry = await this.add(starter);
          if (!entry && starter.trackId) {
            this.error = '';
            entry = await this.add({ ...starter, trackId: '', sharedPlaylistId: '' });
          }
          if (entry?.status === 'ready') {
            const position = Math.max(0, Math.min(Math.max(0, Number(entry.duration || 0) - 1),
              Number(previousPlayer?._audioEl?.currentTime || previousPlayer?.time || 0)));
            const audio = previousPlayer?._audioEl;
            if (audio && !audio.paused && previousPlayer.item?.title === song.title &&
                (starter.trackId === entry.trackId || !starter.trackId && this.songKey(entry) === this.songKey(starter))) {
              const target = this._target(entry);
              previousPlayer.openKey = target.key;
              previousPlayer.item = { ...previousPlayer.item, ...target, url: previousPlayer.item.url || target.streamUrl };
              previousPlayer.queue = this.ready.map(row => this._target(row));
              // Keep audioUrl and the element's source/clock intact.
            }
            await this.control(entry.id, true, position);
            this.status = `Started Jam with ${entry.title}`;
          } else {
            previousPlayer?.close(false);
            this.status = entry ? 'Song added, waiting for a playable Jam source' : 'Choose a song to start the Jam';
          }
        } else if (previousPlayer?.active && !previousPlayer.openKey?.startsWith('jam:')) previousPlayer.close(false);
        this._schedule();
        if (inherited.autoplay) this.ensureAutoplay();

      } catch (error) { this._fail(error); } finally { this.busy = false; this._notice(); }
    },
    async join(id, invite = '') {
      if (this.busy) return;
      this._primeOutput();
      this.busy = true; this.error = '';
      try {
        this.invite = '';
        const joined = await API.jamJoin(id, invite);
        const previousPlayer = Alpine.store('previewPlayer');
        if (previousPlayer?.active && !previousPlayer.openKey?.startsWith('jam:')) previousPlayer.close(false);
        this._set(joined.session);
        this.open = true;
        this.listening = false;
        this._set((await API.jamListen(id, this._deviceId(), this._deviceLabel(), false)).session);
        history.replaceState(history.state, '', location.pathname + location.search.replace(/([?&])jam=[^&]*&?/, '$1').replace(/[?&]$/, ''));
        this._schedule();
      } catch (error) { this._fail(error); } finally { this.busy = false; this._notice(); }
    },
    async joinFromInput() {
      try {
        const url = new URL(this.query.trim());
        const id = url.searchParams.get('jam');
        const secret = new URLSearchParams(url.hash.slice(1)).get('invite');
        if (!id || !secret) throw new Error('Paste a full Jam invite link');
        this.incomingInvite = url.href;
        await this.join(id, secret);
      } catch (error) { this._fail(error); }
    },
    _guardPlayer() {
      const pp = Alpine.store('previewPlayer');
      if (!pp || this._oldSettings) return;
      this._oldSettings = { autoplay: pp.autoplay, crossfade: pp.crossfade, shuffle: pp.shuffle, repeat: pp.repeat, crossfadeSeconds: pp.crossfadeSeconds, crossfadeFade: pp.crossfadeFade };
      pp.autoplay = false; pp.crossfade = false; pp.shuffle = false; pp.repeat = false;
    },
    _restorePlayer() {
      const pp = Alpine.store('previewPlayer');
      if (pp && this._oldSettings) Object.assign(pp, this._oldSettings);
      this._oldSettings = null;
    },
    _clear(persist = true) {
      if (this.session) window.AtriumMusicMotion?.endJam();
      Object.values(this._leavingTimers).forEach(clearTimeout);
      this._leavingTimers = {}; this.leavingSongs = {};
      clearTimeout(this._restoreTimer);
      clearInterval(this._timer); this._timer = null;
      clearInterval(this._syncTimer); this._syncTimer = null;
      if (this._preview) { this._preview.pause(); this._preview = null; }
      this._previewResume = false;
      const pp = Alpine.store('previewPlayer');
      if (pp?._audioEl) pp._audioEl.playbackRate = 1;
      if (pp?.openKey?.startsWith('jam:')) { pp.close(false); pp.queue = []; }
      this._restorePlayer();
      this.deviceId = ''; this._lastPresence = 0; this._seekToClock = false;
      this.session = null; this._publishRemotePlayer(); this.invite = ''; this.link = ''; this.qr = ''; this.appQr = '';
      this.incomingInvite = '';
      this.listening = false; this.needsTap = false; this.suggestions = []; this.results = [];
      if (persist) this._persist();
      this._notice();
    },
    async leave() {
      const id = this.session?.id;
      if (!id) return;
      try { await API.jamLeave(id); } catch (error) { this._fail(error); return; }
      Alpine.store('app')?.toast?.(this.session?.isHost ? 'You ended the Jam' : 'You left the Jam', 'info');
      this._clear(); this.open = false;
    },
    _schedule() {
      clearInterval(this._timer);
      this._timer = setInterval(() => this.poll(), 2500);
      clearInterval(this._syncTimer);
      this._syncTimer = setInterval(() => {
        if (this.session?.playing) this.playerClock = Date.now();
        if (this.listening) this._sync();
        this._reportPlayback();
      }, 500);
      this.poll();
    },
    _target(row) {
      return { key: 'jam:' + row.id, id: 'jam:' + row.id, title: row.title,
        artist: row.artist, sub: row.artist, album: row.album, duration: row.duration,
        artworkUrl: this.artwork(row), provider: 'navidrome', mediaKind: 'music', streamUrl: API.jamStreamUrl(this.session.id, row.id) };
    },
    artwork(row) {
      if (!row) return '';
      return row.status === 'ready' ? API.jamCoverUrl(this.session.id, row.id)
        : row.artwork || (row.artist && row.title ? API.naviHiresCoverUrl({ artist: row.artist, title: row.title, album: row.album }) : '');
    },
    _position(session, now = Date.now()) {
      const transfer = Math.max(0, Number(session.serverNow || 0) - Number(session.updatedAt || 0));
      return Math.max(0, Number(session.position || 0) + (session.playing ? transfer + (this._rtt || 0) / 2 + Math.max(0, (now || Date.now()) - this._receivedAt) / 1000 : 0));
    },
    playerPosition(now = Date.now()) {
      const session = this.session;
      if (!session) return 0;
      const player = Alpine.store('previewPlayer'), audio = player?._audioEl;
      if (this.playingHere && player?.openKey === 'jam:' + session.currentId &&
          audio?.readyState >= 1 && Number.isFinite(audio.currentTime)) return Math.max(0, audio.currentTime);
      const clock = session.playbackClock;
      if (clock?.entryId === session.currentId) {
        return Math.max(0, clock.position + (clock.playing ?
          Math.max(0, Number(session.serverNow || 0) - clock.updatedAt) + (this._rtt || 0) / 2 + Math.max(0, now - this._receivedAt) / 1000 : 0));
      }
      return this._position(session, now);
    },
    _sync() {
      if (!this.playingHere) return;
      if (Alpine.store('player')?.open) return;
      if (this._preview && !this._preview.paused) return;
      const pp = Alpine.store('previewPlayer');
      const row = this.ready.find(x => x.id === this.session.currentId);
      if (!pp || !row) return;
      // The persistent audio element exists before a first song starts. Bind it
      // while the tap is active so iOS accepts the first play() call.
      if (!pp._audioEl || pp._audioEl.isConnected === false) pp._audioEl = document.querySelector?.('[data-pm-global-audio]') || pp._audioEl;
      this._guardPlayer();
      const fade = !!this.session.crossfade && !this.session.repeat;
      if (pp.crossfade && !fade) pp._xfStop?.(true);
      pp.crossfade = fade;
      if (fade) { pp.crossfadeSeconds = 6; pp.crossfadeFade = 0; pp._xfUnlock?.(); }
      const target = this._target(row);
      const queue = this.ready.map(x => this._target(x));
      if (pp.openKey !== target.key) {
        if (!this.session.playing) return;
        const align = () => {
          const audio = pp._audioEl;
          if (!audio) return;
          const seek = () => {
            if (!this.playingHere || pp.openKey !== target.key || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
            try { audio.currentTime = Math.min(audio.duration - .1, this._position(this.session)); } catch {}
            this._lastSeekAt = Date.now(); this._seekToClock = false;
          };
          if (audio.readyState >= 1) seek();
          else audio.addEventListener?.('loadedmetadata', seek, { once: true });
        };
        const transition = this.session.transition;
        const remaining = (transition?.seconds || 0) - this._position(this.session);
        if (fade && remaining > 1 && pp.openKey === 'jam:' + transition?.fromId) {
          if (this._fadeSwitchUntil > Date.now()) return;
          if (pp.crossfadeJamTo?.(target, queue, remaining, align)) {
            this._fadeSwitchUntil = Date.now() + 600;
            return;
          }
        }
        this.needsTap = false;
        pp.play(target, queue);
        align();
      } else pp.queue = queue;
      const audio = pp._audioEl;
      if (audio?.ended && pp.openKey === target.key && !this._seekToClock) {
        if (this.session.repeat && this.session.playing && this._position(this.session) < Math.max(6, Number(row.duration || 0) - 6)) {
          try { audio.currentTime = this._position(this.session); } catch {}
          audio.play?.().catch?.(() => { this.needsTap = true; this._notice(); });
        }
        return;
      }
      if (audio && Number.isFinite(audio.duration) && audio.duration > 0 && (this.session.playing || this._seekToClock)) {
        const expected = this._position(this.session), drift = expected - audio.currentTime;
        if (this._seekToClock || Math.abs(drift) > 2.5 && Date.now() - (this._lastSeekAt || 0) > 10000) {
          try { audio.currentTime = Math.max(0, Math.min(audio.duration - .1, expected)); } catch {}
          this._lastSeekAt = Date.now(); this._seekToClock = false;
          audio.playbackRate = 1;
        } else audio.playbackRate = Math.abs(drift) < .8 ? 1 : drift > 0 ? 1.015 : .985;
      }
      if (this.session.playing && !pp.playing && !pp.loading && !this.needsTap) {
        const promise = audio?.play();
        if (promise?.catch) promise.catch(() => { this.needsTap = true; this._notice(); });
      } else if (!this.session.playing) { if (audio) audio.playbackRate = 1; if (pp.playing) audio?.pause(); }
    },
    async poll() {
      if (!this.session) return;
      if (!this.playingHere && window.webkit?.messageHandlers?.atriumJamNowPlaying && (Alpine.store('app')?._nativeBackground || document.hidden)) return;
      if (this._loading) { this._pollAgain = true; return; }
      this._loading = true;
      try {
        const id = this.session.id;
        const started = Date.now();
        let response;
        if (Date.now() - (this._lastPresence || 0) > 20000) {
          response = await API.jamListen(id, this._deviceId(), this._deviceLabel(), false);
          this._lastPresence = Date.now();
        } else response = await API.jamGet(id);
        this._rtt = Math.min(2, (Date.now() - started) / 1000);
        if (this._networkFailure) { this.error = ''; this._networkFailure = false; }
        this._set(response.session);
        if (this.session.isHost && Date.now() - this._lastRefresh > 15000 && this.session.queue.some(x => x.status === 'pending')) {
          this._lastRefresh = Date.now();
          this._set((await API.jamRefresh(id)).session);
        }
        this._sync();
        this.ensureAutoplay();
      } catch (error) {
        if ([403, 404, 410].includes(error?.status)) {
          if (this.session) Alpine.store('app')?.toast?.(error.status === 403 ? 'You are no longer in this Jam' : 'The host ended the Jam, or the session expired', 'info');
          this._clear();
        }
        else {
          this._networkFailure = true;
          if (!Alpine.store('app')?._nativeBackground && !document.hidden) this._fail(error);
        }
      } finally {
        this._loading = false;
        if (this._pollAgain) { this._pollAgain = false; this.poll(); }
      }
    },
    toggleFromPlayer() {
      const player = Alpine.store('previewPlayer');
      if (this.playingHere && this.session?.playing && (this.needsTap || (!player?.playing && !player?.loading))) {
        return this.resumeOutput();
      }
      return this.toggle();
    },
    resumeOutput() {
      if (!this.playingHere || !this.session?.playing) return;
      this.error = '';
      this.needsTap = false;
      const player = Alpine.store('previewPlayer');
      if (player?.openKey === 'jam:' + this.session.currentId && player.audioUrl) {
        player._shouldAutoplay = true;
        player._startAudio?.();
      } else this._sync();
      this._notice();
    },
    async listen() {
      if (!this.session) return;
      const wasListening = this.listening;
      this.listening = true; this.needsTap = false;
      this._guardPlayer();
      const player = Alpine.store('previewPlayer');
      if (!this.session.playing && player?.active) player.close(false);
      // Start the media element synchronously in the tap gesture on iPhone.
      const previousOutput = this.session.outputDeviceId;
      const previousMulti = this.session.multiDevice;
      const previousActive = this.session.activeOutputIds;
      this.session.outputDeviceId = this._deviceId();
      this.session.multiDevice = false;
      if (previousActive) this.session.activeOutputIds = [this._deviceId()];
      if (this.session.playing) this.resumeOutput();
      try { this._set((await API.jamListen(this.session.id, this._deviceId(), this._deviceLabel())).session); }
      catch (error) {
        this.session.outputDeviceId = previousOutput;
        this.session.multiDevice = previousMulti;
        this.session.activeOutputIds = previousActive;
        this.listening = wasListening;
        if (!wasListening && player?.openKey?.startsWith('jam:')) player.close(false);
        this._fail(error); return;
      }
      this._sync();
      this.status = this.session.playing ? (this.needsTap ? 'Tap Listen again to start audio' : 'Playing on this device')
        : this.ready.length ? 'Connected here · Jam is paused' : 'Connected here · add a song to start';
      this._notice();
    },
    async setMultiDevice(enabled) {
      if (!this.session) return;
      try {
        this._set((await API.jamListenerMode(this.session.id, this._deviceId(), !!enabled)).session);
        this.status = enabled ? 'Playing on all connected devices' : `Playing on ${this.outputLabel}`;
        this._sync(); this._notice();
      }
      catch (error) { this._fail(error); }
    },
    async selectOutput(deviceId) {
      if (deviceId === this._deviceId()) return this.listen();
      if (!this.session || !deviceId || this.session.multiDevice === false && this.session.outputDeviceId === deviceId) return;
      try {
        this._set((await API.jamOutput(this.session.id, deviceId)).session);
        this.status = this.session.playing ? `Connecting sound to ${this.outputLabel}…` : `Sound output: ${this.outputLabel}`;
        this._sync(); this._notice();
      } catch (error) { this._fail(error); }
    },
    async toggleOption(option) {
      if (!this.session || this.optionBusy || !['shuffle', 'repeat', 'autoplay', 'crossfade'].includes(option)) return;
      this.optionBusy = option;
      if (option === 'crossfade' && !this.session.crossfade) Alpine.store('previewPlayer')?._xfUnlock?.(true);
      try { this._set((await API.jamPlaybackOption(this.session.id, option, !this.session[option])).session); }
      catch (error) { this._fail(error); }
      finally { this.optionBusy = ''; }
    },
    async control(entryId, playing, position = 0, condition = {}) {
      if (!this.canControl || !this.session) return;
      // Start the selected device while the Play/Next tap is still active.
      // Safari rejects a first play() attempted only after the network reply.
      const before = { currentId: this.session.currentId, playing: this.session.playing,
        position: this.session.position, updatedAt: this.session.updatedAt };
      if (this.playingHere) {
        this._seekToClock = true;
        Object.assign(this.session, { currentId: entryId, playing, position, updatedAt: Date.now() / 1000 });
        this._receivedAt = Date.now();
        this._sync();
      }
      try {
        this._set((await API.jamPlayback(this.session.id, entryId, playing, position, condition)).session);
        this._sync();
      } catch (error) {
        Object.assign(this.session, before);
        this._sync(); this._fail(error);
      }
    },
    async requestCrossfade(entryId) {
      if (!this.playingHere || !this.session?.crossfade || this.session.repeat ||
          this.session.currentId !== entryId || !this.session.playing || this._advancingId ||
          Date.now() - (this._lastFadeRequest || 0) < 700) return;
      const next = this.upcoming().find(row => row.status === 'ready');
      if (!next) return;
      this._advancingId = entryId;
      this._lastFadeRequest = Date.now();
      try {
        this._set((await API.jamAdvance(this.session.id, entryId, this._deviceId(), next.id)).session);
        this._sync();
      } catch { /* playback can advance normally when the song ends */ }
      finally {
        this._advancingId = '';
        const audio = Alpine.store('previewPlayer')?._audioEl;
        if (this.session?.currentId === entryId && audio?.ended) this.advanceFinished(entryId);
      }
    },
    async advanceFinished(entryId) {
      if (!this.listening || !this.session || !entryId || this._advancingId === entryId) return;
      this._advancingId = entryId;
      try {
        this._set((await API.jamAdvance(this.session.id, entryId, this._deviceId())).session);
        this._sync();
        if (!this.session.playing) { this.status = 'The shared queue has finished'; this._notice(); }
      } catch (error) { this._fail(error); }
      finally { this._advancingId = ''; }
    },
    toggle() {
      if (Date.now() - (this._audioUnlockAt || 0) < 450) return;
      const row = this.ready.find(x => x.id === this.session?.currentId) || this.ready[0];
      if (row) return this.control(row.id, !this.session.playing, this.playingHere
        ? Number(Alpine.store('previewPlayer')?._audioEl?.currentTime || this._position(this.session))
        : this._position(this.session));
    },
    ensureAutoplay(force = false) {
      if (this._fillPromise) return this._fillPromise;
      if (!this.session?.autoplay || !this.session.currentId || !API.jamPlaybackOption) return Promise.resolve();
      if (!force && (this.upcoming().filter(row => row.autoplay && row.status === 'ready').length >= 3 || Date.now() - (this._fillAt || 0) < 15000)) return Promise.resolve();
      const id = this.session.id;
      this._fillingAutoplay = true; this._fillAt = Date.now(); this._notice();
      const request = Promise.resolve().then(() => API.jamPlaybackOption(id, 'autoplay', true)).then(result => {
        if (this.session?.id === id) this._set(result.session);
      }).catch(error => { if (!Alpine.store('app')?._nativeBackground) this._fail(error); }).finally(() => {
        if (this._fillPromise === request) { this._fillPromise = null; this._fillingAutoplay = false; this._notice(); }
      });
      this._fillPromise = request;
      return request;
    },
    async next() {
      if (!this.canControl || !this.session) throw new Error('The host controls playback');
      let rows = this.ready, i = rows.findIndex(x => x.id === this.session?.currentId);
      if (rows[i + 1]) return this.control(rows[i + 1].id, true);
      if (this.session.autoplay) {
        await this.ensureAutoplay(true);
        rows = this.ready; i = rows.findIndex(x => x.id === this.session?.currentId);
        if (rows[i + 1]) return this.control(rows[i + 1].id, true);
      }
      if (this.session.queue.some(row => row.status === 'pending')) {
        this._set((await API.jamRefresh(this.session.id)).session);
        const updated = this.ready, next = updated[updated.findIndex(row => row.id === this.session.currentId) + 1];
        if (next) return this.control(next.id, true);
        throw new Error('Next song is waiting for the host library');
      }
      throw new Error('No more songs in the shared queue');
    },
    previous() {
      const rows = this.ready, i = rows.findIndex(x => x.id === this.session?.currentId);
      if (i >= 0 && (i === 0 || this._position(this.session) > 4)) return this.control(rows[i].id, this.session.playing, 0);
      if (i > 0) return this.control(rows[i - 1].id, true);
    },
    async add(song) {
      if (!this.session) return;
      this.error = '';
      try {
        const before = new Set(this.session.queue.map(row => row.id));
        this._set((await API.jamAdd(this.session.id, song)).session);
        return this.session.queue.find(row => !before.has(row.id)) || null;
      } catch (error) { this._fail(error); }
    },
    async playSong(song) {
      if (!this.session || !song?.artist || !song?.title) return;
      this.error = '';
      const matching = this.session.queue.find(row =>
        song.sharedPlaylistId && song.trackId && row.sharedPlaylistId === song.sharedPlaylistId && row.trackId === song.trackId ||
        row.artist?.toLowerCase() === song.artist.toLowerCase() && row.title?.toLowerCase() === song.title.toLowerCase());
      const entry = matching || await this.add(song);
      if (!entry || this.error) return;
      if (entry.status !== 'ready') { this.status = 'Added to Jam · waiting for a playable source'; this._notice(); return; }
      if (!this.canControl) { this.status = 'Added to the shared queue for the host'; this._notice(); return; }
      await this.control(entry.id, true);
      this.status = this.error || `Playing ${entry.title} in Jam`;
      this._notice();
    },
    addCurrent() {
      const current = Alpine.store('previewPlayer')?.item;
      if (current?.title && (current.artist || current.sub) && current.mediaKind !== 'podcast' && current.mediaKind !== 'audiobook')
        this.add({ artist: current.artist || current.sub, title: current.title });
    },
    async remove(entry) { try { this._set((await API.jamQueue(this.session.id, 'remove', entry.id)).session); } catch (error) { this._fail(error); } },
    async moveTo(entry, index) {
      if (!this.canControl || !this.session || !entry) return;
      this.error = '';
      try { this._set((await API.jamQueue(this.session.id, 'move', entry.id, index)).session); }
      catch (error) { this._fail(error); }
    },
    async move(entry, offset) {
      const i = this.session.queue.findIndex(row => row.id === entry.id);
      if (i >= 0) return this.moveTo(entry, i + offset);
    },
    dragStart(event, entry) {
      if (!this.canControl || !this.session || event.button > 0 || event.target.closest('button, input, a, select, details, summary')) return;
      const row = event.currentTarget;
      this._drag = { id: entry.id, row, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        ready: event.pointerType !== 'touch', target: null, index: -1 };
      if (event.pointerType === 'touch') this._drag.timer = setTimeout(() => { if (this._drag?.row === row) this._drag.ready = true; }, 240);
    },
    dragMove(event) {
      const drag = this._drag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
      if (!drag.ready) { if (Math.abs(dx) + Math.abs(dy) > 12) this.dragEnd(event, true); return; }
      if (!drag.active && Math.abs(dx) + Math.abs(dy) < 5) return;
      if (!drag.active) {
        drag.active = true;
        try { drag.row.setPointerCapture(event.pointerId); } catch {}
        drag.row.classList.add('is-dragging');
      }
      if (event.cancelable) event.preventDefault();
      drag.row.style.translate = `0 ${dy}px`;
      drag.row.style.pointerEvents = 'none';
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.jamRow[data-jam-entry]');
      drag.row.style.pointerEvents = '';
      if (drag.target && drag.target !== target) drag.target.classList.remove('is-drop-before', 'is-drop-after');
      drag.target = target && target !== drag.row ? target : null;
      if (drag.target) {
        const before = event.clientY < drag.target.getBoundingClientRect().top + drag.target.offsetHeight / 2;
        drag.target.classList.toggle('is-drop-before', before);
        drag.target.classList.toggle('is-drop-after', !before);
        const index = this.session.queue.findIndex(row => row.id === drag.target.dataset.jamEntry);
        drag.index = index + (before ? 0 : 1);
      } else drag.index = -1;
    },
    dragEnd(event, cancel = false) {
      const drag = this._drag;
      if (!drag || drag.pointerId !== event.pointerId) return;
      this._drag = null;
      clearTimeout(drag.timer);
      drag.row.style.translate = '';
      drag.row.style.pointerEvents = '';
      drag.row.classList.remove('is-dragging');
      drag.target?.classList.remove('is-drop-before', 'is-drop-after');
      try { drag.row.releasePointerCapture(event.pointerId); } catch {}
      if (!cancel && drag.active && drag.index >= 0) {
        const current = this.session.queue.findIndex(row => row.id === drag.id);
        const next = drag.index > current ? drag.index - 1 : drag.index;
        if (current >= 0 && next !== current) this.moveTo(this.session.queue[current], next);
      }
    },
    async settings() {
      try { this._set((await API.jamSettings(this.session.id, !this.session.allowGuestControls)).session); } catch (error) { this._fail(error); }
    },
    async acquire(entry) {
      try { await API.jamAcquire(this.session.id, entry.id); this.error = ''; }
      catch (error) { this._fail(error); }
      this._notice();
    },
    async recommend() {
      if (!this.session) return;
      try {
        this.suggestions = (await API.jamRecommendations(this.session.id)).items || [];
        const current = this.suggestions;
        await Promise.all(current.filter(song => !song.artwork).slice(0, 10).map(async song => {
          try {
            const data = await API.musicArtworkSearch(`${song.artist} ${song.album || song.title}`, 5);
            const match = (data.items || []).find(row => row.artist?.toLowerCase() === song.artist?.toLowerCase() &&
              (row.album || row.title || '').toLowerCase() === (song.album || song.title || '').toLowerCase());
            if (match && this.suggestions === current) song.artwork = match.imageUrl || match.thumbUrl || '';
          } catch { /* artwork is optional */ }
        }));
        this._notice();
      } catch (error) { this._fail(error); }
    },
    async search() {
      const query = this.query.trim();
      if (query.length < 2) return;
      try {
        const response = await API.musicCatalogSearch(query, 15);
        this.results = (response.items || response.songs || response.results || []).filter(row => row.type === 'track');
        this._notice();
      } catch (error) { this._fail(error); }
    },
    async preview(song) {
      if (this._preview) { this._preview.pause(); this._preview = null; }
      const main = Alpine.store('previewPlayer')?._audioEl;
      const resume = !!this._previewResume || (!!main && !main.paused);
      this._previewResume = resume;
      try {
        let url = song.catalogPreviewUrl;
        if (!url) {
          const response = await API.musicCatalogSearch(`${song.artist} ${song.title}`, 8);
          const match = (response.results || []).find(row => row.type === 'track' &&
            row.artist?.toLowerCase() === song.artist?.toLowerCase() &&
            row.title?.toLowerCase() === song.title?.toLowerCase());
          url = match?.catalogPreviewUrl;
        }
        if (!url) throw new Error('No preview is available for this song');
        const audio = new Audio(url);
        this._preview = audio;
        if (resume) main.pause();
        audio.onended = () => { if (this._preview === audio) { this._preview = null; this._previewResume = false; if (resume && this.listening && this.session?.playing) main?.play().catch(() => {}); } };
        await audio.play();
      } catch (error) { this._preview = null; this._previewResume = false; if (resume && this.listening && this.session?.playing) main?.play().catch(() => {}); this._fail(error); }
    },
    async share() {
      if (!this.link) { this._fail(new Error('Set your HTTPS Tailscale address before sharing')); return; }
      try { if (navigator.share) await navigator.share({ title: 'Join my Atrium Jam', url: this.link });
        else { await navigator.clipboard.writeText(this.link); this.error = 'Invite link copied'; } }
      catch (error) { if (error?.name !== 'AbortError') this._fail(error); }
    },
  });
  const resumeSelectedOutput = () => {
    const jam = Alpine.store('jam');
    if (!jam) return;
    if (jam.session && !jam.playingHere) jam._primeOutput();
    if (!jam.playingHere || !jam.needsTap || !jam.session?.playing) return;
    jam._audioUnlockAt = Date.now();
    jam.resumeOutput();
  };
  for (const event of ['pointerup', 'touchend', 'keydown']) {
    window.addEventListener(event, resumeSelectedOutput, { capture: true, passive: true });
  }
  const reconnect = () => {
    const jam = Alpine.store('jam');
    if (!Alpine.store('app')?.authed) return;
    if (jam.session) { jam._lastPresence = 0; jam.poll(); }
    else jam.init();
  };
  window.addEventListener('atrium:jam-native-status', event => {
    const jam = Alpine.store('jam');
    const state = event.detail?.status;
    if (!jam || !['active', 'idle', 'disabled', 'waiting', 'failed', 'unavailable'].includes(state) || jam.nativeControls === state) return;
    jam.nativeControls = state; jam._reportPlayback(); jam._notice();
  });
  window.addEventListener('atrium:jam-remote-update', () => { if (!document.hidden) reconnect(); });
  window.addEventListener('online', reconnect);
  window.addEventListener('atrium:did-foreground', reconnect);
  window.addEventListener('pimedia:offline-mode-change', event => { if (!event.detail?.offline) reconnect(); });
  queueMicrotask(() => Alpine.store('jam').init());
  window.addEventListener('pimedia:auth-ready', () => {
    const jam = Alpine.store('jam');
    if (jam.session && jam._accountKey === jam._savedKey()) jam.poll();
    else jam.init();
  });
  window.addEventListener('pimedia:access-changed', () => {
    const jam = Alpine.store('jam');
    if (jam.session && jam._accountKey === jam._savedKey() && Alpine.store('app')?.authed) {
      jam._lastPresence = 0; jam.poll();
    } else {
      jam._clear(false);
      if (Alpine.store('app')?.authed) jam.init();
    }
  });
});
