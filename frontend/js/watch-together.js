/* Watch Together shares a clock, never another account's media credentials.
 * Dormant until opened. One long poll per member, no whole-library scans. */
document.addEventListener('alpine:init', () => {
  const A = window.Alpine;
  const player = () => A.store('player');
  const account = () => localStorage.getItem('hl_token') || '';
  // WebKit's native media clock can jump when rates change during starvation.
  // Keep its selected rate stable and realign through the shared barrier.
  const smoothRate = !/^Apple/.test(navigator.vendor || '');
  const driftLimit = smoothRate ? 2.5 : .75;
  const bufferedGraceMs = 750;
  const realignGraceMs = 1250;
  const realignCooldownMs = 8000;
  const maxBufferedDrift = 15;
  const key = m => m ? `${m.kind}:${m.id}` : '';
  A.store('watchTogether', {
    open: false, busy: false, loadingRooms: false, rooms: [], session: null,
    error: '', notice: '', needsTap: false, connected: true,
    prepareTimedOut: false,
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
      this.open = true; this.error = '';
      await A.nextTick();
      if (!this.open) return;
      const dialog = document.getElementById('watchTogetherDialog');
      if (dialog) {
        this._dialogHome ||= dialog.parentNode;
        const target = player()?.fullscreen ? player().root() : this._dialogHome;
        if (target && dialog.parentNode !== target) A.mutateDom(() => target.appendChild(dialog));
        dialog.showModal();
      }
      if (!this.session) this.refreshRooms();
      clearInterval(this._roomTimer);
      this._roomTimer = setInterval(() => { if (!this.session) this.refreshRooms(); }, 5000);
    },
    hide() {
      this.open = false;
      clearInterval(this._roomTimer); this._roomTimer = null;
      const dialog = document.getElementById('watchTogetherDialog');
      dialog?.close();
      if (dialog && this._dialogHome && dialog.parentNode !== this._dialogHome)
        A.mutateDom(() => this._dialogHome.appendChild(dialog));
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
    serverNow() { return (performance.now() + (this._clockOffset || 0)) / 1000; },
    position() {
      const s = this.session;
      if (!s) return 0;
      if (Number.isFinite(s.clockAt) && this._clockOffset != null)
        return s.clockPosition + (s.playing ? Math.max(0, this.serverNow() - s.clockAt) * s.rate : 0);
      return s.position + (s.playing ? Math.max(0, performance.now() - this._received) / 1000 * s.rate : 0);
    },
    get syncStatus() {
      if (!this.session) return '';
      if (this.prepareTimedOut && this.session.prepareFailure === 'repeated-drift')
        return 'Playback kept falling out of sync, so everyone is paused. Try again together.';
      if (this.prepareTimedOut && this.session.prepareFailure === 'repeated-buffering')
        return 'Playback kept buffering, so everyone is paused. Retry or check who is waiting.';
      if (this.prepareTimedOut) return 'Could not get everyone ready within 30 seconds. Retry or review the waiting viewers.';
      if (!this.connected) return 'Connection interrupted · waiting to rejoin';
      if (this.needsTap) return 'Tap to enable playback on this device';
      if (this._clockOffset == null) return 'Measuring connection timing…';
      if (this.session.phase === 'buffering') {
        const names = this.session.members.filter(m => !m.ready).map(m => `${m.name} (${Math.floor(m.bufferAhead || 0)}/${m.bufferTarget || this.session.bufferTarget || 6}s)`);
        return names.length ? 'Buffering together · waiting for ' + names.join(', ') : 'Preparing to resume together…';
      }
      if (this.session.playing && this.serverNow() < this.session.clockAt) return 'Ready · starting together…';
      return this.session.playing ? 'Watching together' : 'Paused for everyone';
    },
    async calibrate() {
      if (!this.session || this._calibrating || !API.watchTogetherClock) return;
      this._calibrating = true;
      const epoch = this._epoch, sent = performance.now();
      try {
        const data = await API.watchTogetherClock(), received = performance.now();
        if (epoch !== this._epoch) return;
        const rtt = received - sent;
        if (!Number.isFinite(data.serverTime) || rtt > 10000) return;
        const samples = (this._clockSamples || []).filter(x => received - x.at < 60000);
        samples.push({ at: received, rtt, offset: data.serverTime * 1000 - (sent + received) / 2 });
        this._clockSamples = samples.slice(-8);
        const best = this._clockSamples.reduce((a,b) => a.rtt < b.rtt ? a : b);
        this._clockOffset = best.offset; this._rtt = rtt;
      } catch { /* The readiness barrier stays closed until timing is known. */ }
      finally { if (epoch === this._epoch) this._calibrating = false; }
    },
    bufferAhead(v, position = v?.currentTime || 0) {
      for (let i = 0; i < (v?.buffered?.length || 0); i++)
        if (v.buffered.start(i) <= position + .1 && v.buffered.end(i) > position)
          return v.buffered.end(i) - position;
      return 0;
    },
    bufferTarget(v = player()?.video()) {
      const s = this.session;
      if (!s) return 6;
      const ahead = this.bufferAhead(v), end = (v?.currentTime || 0) + ahead, now = performance.now();
      const probeKey = `${key(s.media)}:${s.syncGeneration}`;
      if (this._bufferProbe?.key !== probeKey || Math.abs(this._bufferProbe.end - end) > .1) {
        this._bufferProbe = {key:probeKey,end,at:now}; this._nativeBufferLimit = 60;
      }
      // Native file players have browser-owned preload ceilings. If fetching
      // has actually suspended at a stable, usable buffer, don't wait forever
      // for a target the decoder cannot reach. HLS.js has its own larger buffer.
      if (!player()?._hls && v?.networkState === 1 && v.readyState === 4 && !v.seeking &&
          ahead >= 1 && now - this._bufferProbe.at >= 3000)
        this._nativeBufferLimit = Math.min(60, Math.floor(ahead));
      return Math.min(s.bufferTarget || 6, this._nativeBufferLimit || 60);
    },
    tickPreparation() {
      if (this.session?.playing && this.serverNow() >= this.session.clockAt) { this._prepareDeadline = null; return; }
      if (!this.session || !this._prepareDeadline || this.prepareTimedOut || performance.now() < this._prepareDeadline) return;
      this.prepareTimedOut = true;
      this.pauseLocal(player()?.video());
      player()?.finishAction?.('Preparation stopped after 30 seconds');
    },
    retryPreparation() {
      if (!this.session || this._sending || this._pending) return;
      this.command({position:this.session.clockPosition, playing:true});
    },
    pauseLocal(v) {
      if (v && !v.paused) { this._expectedPause = true; v.pause(); }
    },
    rateLocal(v, rate) {
      if (v && Math.abs(v.playbackRate - rate) > .001) { this._expectedRate = rate; v.playbackRate = rate; }
    },
    async playLocal(v) {
      if (!v?.paused || this._playAttempt || this.needsTap) return;
      this._expectedPlay = true;
      const epoch = this._epoch;
      // Do not await a play promise in the synchroniser: it may stay pending
      // throughout a network stall. Readiness reporting must continue.
      this._playAttempt = true;
      v.play().catch(e => {
        if (epoch === this._epoch && e.name === 'NotAllowedError') this.needsTap = true;
      }).finally(() => { if (epoch === this._epoch) this._playAttempt = false; });
    },
    controlPosition() {
      return this._pending?.position ?? this._inflight?.position ?? this.position();
    },
    command(change) {
      if (!this.session || !this.connected) { player()?.finishAction?.('Reconnecting…'); return; }
      if (change.playing === false) this.pauseLocal(player()?.video());
      // A skip or speed change can arrive while a pause is queued or in flight.
      // Carry the user's latest intent forward until the server acknowledges it.
      const outstanding = this._pending ?? this._inflight;
      this._pending = { position: this.controlPosition(),
        playing: outstanding?.playing ?? this.session.intentPlaying ?? this.session.playing,
        rate: outstanding?.rate ?? this.session.rate, ...change };
      clearTimeout(this._commandTimer);
      this._commandTimer = setTimeout(() => this.send(), 60);
    },
    realigning(v, s) {
      return this._realign?.generation === s.syncGeneration &&
        performance.now() - this._realign.at < realignGraceMs &&
        this.bufferAhead(v, this.position()) >= .5;
    },
    runningIssue(v, target, ahead = this.bufferAhead(v)) {
      const remaining = Number.isFinite(v.duration) ? Math.max(0, v.duration - v.currentTime - .05) : Infinity;
      if (ahead < Math.min(.3, remaining)) return 'low-buffer';
      if (v.seeking || v.readyState < 3) return 'decoder';
      return Math.abs(v.currentTime - target) >= driftLimit ? 'drift' : '';
    },
    tolerateBufferedIssue(v, s, target, issue, ahead = this.bufferAhead(v)) {
      // An individual decoder can briefly report waiting despite a usable
      // buffer. Avoid pausing everyone while that local signal settles.
      if ((issue !== 'decoder' && issue !== 'drift') || ahead < 2 ||
          Math.abs(v.currentTime - target) > 5 || this.bufferAhead(v, target) < 2) {
        this._bufferedIssue = null;
        return false;
      }
      const attachment = player()._attachSerial, now = performance.now();
      if (this._bufferedIssue?.generation !== s.syncGeneration || this._bufferedIssue.attachment !== attachment)
        this._bufferedIssue = {generation:s.syncGeneration, attachment, since:now};
      return now - this._bufferedIssue.since < bufferedGraceMs;
    },
    async report() {
      const s = this.session, p = player(), v = p?.video();
      if (!s || this._reporting || this._sending || this._pending || !API.watchTogetherReadiness) return;
      const epoch = this._epoch, now = performance.now();
      if (!this.connected && now - (this._reportedAt || 0) < 2500) return;
      const preparing = s.phase === 'buffering' || (s.playing && this.serverNow() < s.clockAt);
      const ahead = this.bufferAhead(v), duration = Number.isFinite(v?.duration) ? v.duration : 0;
      const remaining = duration ? Math.max(0, duration - (v?.currentTime || 0) - .05) : Infinity;
      const roomPosition = this.position();
      const target = duration ? Math.min(roomPosition, Math.max(0, duration - .05)) : roomPosition;
      let reason = '';
      if (!v || key(this.currentMedia()) !== key(s.media) || this._opening || p._togetherReload || p.error) reason = 'source';
      else if (this.needsTap) reason = 'autoplay';
      else if (this._clockOffset == null) reason = 'clock';
      else if (s.playing && !preparing) {
        const issue = this.runningIssue(v, target, ahead);
        if (issue && !this.tolerateBufferedIssue(v, s, target, issue, ahead) &&
            !(issue !== 'low-buffer' && this.realigning(v, s))) reason = issue;
        if (!issue) this._bufferedIssue = null;
      } else if (ahead < Math.min(preparing ? this.bufferTarget(v) : .3, remaining)) reason = 'low-buffer';
      else if (v.seeking || v.readyState < 3) reason = 'decoder';
      else if (Math.abs(v.currentTime - target) >= (preparing ? .7 : driftLimit)) reason = 'drift';
      const ready = !reason;
      const signature = `${s.syncGeneration}:${ready}`;
      if (signature === this._lastReadiness && now - (this._reportedAt || 0) < 2000) return;
      this._reporting = true; this._reportedAt = now; this._lastReadiness = signature;
      try {
        const clockErrorMs = reason === 'drift' ? Math.round(Math.max(-60000, Math.min(60000, (target - v.currentTime) * 1000))) : undefined;
        const {session} = await API.watchTogetherReadiness(s.id, {
          generation: s.syncGeneration, ready, reason: reason || undefined, position: v?.currentTime || 0, buffer_ahead: ahead,
          duration, clock_error_ms: clockErrorMs, buffer_limit: this._nativeBufferLimit || 60, rtt: Math.min(30000, this._rtt || 0),
        });
        if (epoch === this._epoch && !this._sending && !this._pending) this.accept(session);
      } catch { if (epoch === this._epoch) { this._lastReadiness = ''; this.connected = false; this.pauseLocal(v); } }
      finally { if (epoch === this._epoch) this._reporting = false; }
    },
    async remove(member) {
      if (!this.session?.isHost) return;
      const epoch = this._epoch;
      try { const {session} = await API.watchTogetherRemove(this.session.id, member.id); if (epoch === this._epoch) this.accept(session); }
      catch (e) { if (epoch === this._epoch) this.error = e.message; }
    },
    accept(s) {
      if (this.session && s.id === this.session.id && s.revision < this.session.revision) return;
      if (this.session?.id === s.id && Number.isFinite(s.serverTime) && s.serverTime < this.session.serverTime) return;
      const before = this.session;
      if (before?.id === s.id && (before.prepareTimedOut || this.prepareTimedOut) &&
          s.intentPlaying && !s.prepareTimedOut && before.transportRevision !== s.transportRevision) {
        this._retryMedia = true;
        this.error = ''; this.needsTap = false; this._failedMedia = '';
      }
      const preparing = s.phase === 'buffering' || s.phase === 'scheduled';
      if (preparing) {
        const now = this._clockOffset == null ? s.serverTime : Math.max(s.serverTime, this.serverNow());
        const age = Number.isFinite(s.prepareStarted) ? Math.max(0, now - s.prepareStarted) : 0;
        const deadline = performance.now() + Math.max(0, (s.prepareLimit || 30) - age) * 1000;
        if (before?.id !== s.id || before?.syncGeneration !== s.syncGeneration || !this._prepareDeadline) {
          this._prepareDeadline = deadline; this.prepareTimedOut = false;
        } else this._prepareDeadline = Math.min(this._prepareDeadline, deadline);
      } else {
        this._prepareDeadline = null;
        this.prepareTimedOut = !!s.prepareTimedOut;
        if (this.prepareTimedOut && player()?.actionPending) {
          const messages = {'repeated-buffering':'Paused after repeated buffering', 'repeated-drift':'Paused after repeated sync problems'};
          player().finishAction(messages[s.prepareFailure] || 'Preparation stopped after 30 seconds');
        }
      }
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
        const streamToken = media.kind === 'library' ? player().token : '';
        const { session } = await API.watchTogetherCreate(streamToken ? { ...media, stream_token: streamToken } : media);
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
      this._epoch++; this._account = account(); this.accept(s); player()?.configureTogetherBuffer?.(true);
      clearInterval(this._timer);
      this._timer = setInterval(() => { this.tickPreparation(); this.sync(); this.report(); }, 250);
      const p = player();
      if (p?.external && p.external.height < 1080) p.setYoutubeQuality(1080);
      else if (p && ['480p','720p'].includes(p.quality)) p.setQuality('auto');
      this.calibrate();
      this._clockTimer = setInterval(() => this.calibrate(), 10000);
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
          this.connected = false; this.pauseLocal(player()?.video());
          await new Promise(resolve => setTimeout(resolve, 2500));
        }
      }
    },
    async sync() {
      const s = this.session, p = player();
      if (this.prepareTimedOut) { this.pauseLocal(p?.video()); return; }
      if (!s || !p || this._opening || this._sending || this._pending || this._selecting || !this.connected || document.hidden) return;
      if (account() !== this._account) { this.reset(); return; }
      const retrySource = this._retryMedia && p.error;
      this._retryMedia = false;
      const sameMedia = key(this.currentMedia()) === key(s.media);
      if (!sameMedia || retrySource) {
        if (this._failedMedia === key(s.media)) return;
        const epoch = this._epoch;
        this._opening = true;
        try {
          const ownOptions = this._playOptions?.key === key(s.media) ? this._playOptions.options : {};
          this._playOptions = null;
          const opts = { item: { id: s.media.id, title: s.media.title, type: s.media.kind === 'youtube' ? 'youtube' : 'movie' },
            ...ownOptions, together: true, start: this.position() };
          if (sameMedia && retrySource) Object.assign(opts, {
            item: p.item, external: p.external, audio_index: p.selectedAudio()?.index,
            keepSub: p.subIndex, subDelay: p.subDelay, fresh: true,
          });
          if (s.media.kind === 'youtube' && !opts.external) {
            const external = {
              resolve: async (position, fresh, avoid) => {
                const data = await API.ytPlay(s.media.id, Math.max(1080, external.quality || 1080), fresh, avoid, true);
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
      if (!v || p.closing || p.scrubbing || p._togetherReload || v.readyState < 1) return;
      const nominal = s.rate;
      p.speed = nominal;
      if (this._clockOffset == null || !this.connected) { this.pauseLocal(v); return; }
      const target = Math.min(this.position(), Number.isFinite(v.duration) ? Math.max(0, v.duration - .05) : Infinity);
      const hold = !s.playing || this.serverNow() < s.clockAt;
      if (hold) {
        if (s.playing && (this._scheduledClockAt !== s.clockAt || !this._startTimer)) {
          clearTimeout(this._startTimer); this._scheduledClockAt = s.clockAt;
          this._startTimer = setTimeout(() => { this._startTimer = null; this.sync(); },
            Math.max(5, (s.clockAt - this.serverNow()) * 1000));
        } else if (!s.playing) { clearTimeout(this._startTimer); this._startTimer = null; }
        // A paused native decoder may stop exposing buffer growth.
        // Zero speed keeps loading active with a stationary, silent picture.
        const primeNative = !p._hls && s.intentPlaying && s.phase === 'buffering' &&
          !v.seeking && this.bufferAhead(v) < Math.min(this.bufferTarget(v), Math.max(0, v.duration - v.currentTime - .05));
        if (primeNative) { this.rateLocal(v, 0); this.playLocal(v); }
        else { this.pauseLocal(v); this.rateLocal(v, nominal); }
        // One seek to a stationary, shared destination per buffering cycle.
        // Never keep seeking while media is trying to fetch/decode that point.
        const needsAlignment = this._alignedGeneration !== s.syncGeneration || this._alignedAttachment !== p._attachSerial;
        if (!v.seeking && needsAlignment) {
          this._alignedGeneration = s.syncGeneration;
          this._alignedAttachment = p._attachSerial;
          if (Math.abs(v.currentTime - target) > .01) { this._remoteSeek = true; p.ended = false; v.currentTime = target; }
        }
        p.settleAction?.();
        return;
      }
      const issue = this.runningIssue(v, target);
      const tolerated = this.tolerateBufferedIssue(v, s, target, issue);
      const drift = target - v.currentTime;
      if (issue) {
        if (issue === 'drift') {
          // Correct within downloaded video before asking everyone to stop.
          const now = performance.now();
          const canSeek = this._realign?.generation !== s.syncGeneration || now - this._realign.at >= realignCooldownMs;
          const neededAhead = Math.abs(drift) <= 5 ? .5 : 2;
          if (canSeek && Math.abs(drift) <= maxBufferedDrift && this.bufferAhead(v, target) >= neededAhead) {
            this._realign = {generation:s.syncGeneration, at:now};
            this._remoteSeek = true;
            v.currentTime = target;
            return;
          }
        }
        if (!tolerated && !(issue !== 'low-buffer' && this.realigning(v, s))) this.pauseLocal(v);
        return;
      }
      // Small corrections preserve the loaded buffer, and preserve pitch.
      const correction = !smoothRate || Math.abs(drift) < .08 ? 0 : Math.max(-.03, Math.min(.03, drift * .1));
      this.rateLocal(v, nominal * (1 + correction));
      this.playLocal(v); p.settleAction?.();
    },
    resume() {
      this.needsTap = false;
      this.playLocal(player()?.video());
    },
    changed(event) {
      const s = this.session, p = player(), v = p?.video();
      if (!s || !v) return;
      // Suppression survives asynchronous DOM events, including a seek that
      // takes several seconds over weak Wi-Fi. Elapsed time is not user intent.
      if (event === 'seeked' && this._remoteSeek) { this._remoteSeek = false; return; }
      if (event === 'pause' && this._expectedPause) { this._expectedPause = false; return; }
      if (event === 'play' && this._expectedPlay) { this._expectedPlay = false; return; }
      if (event === 'ratechange' && Math.abs(v.playbackRate - (this._expectedRate || 0)) < .001) return;
      if (!this.connected || this._opening || p._togetherReload || p.loading || p.closing || p._backgroundActive || document.hidden || !v.readyState) return;
      if (event === 'seeked') {
        // Atrium's seek controls send commands directly. Inline decoder seeks
        // (including HLS startup and track switches) are never user commands.
        const nativeControls = v.controls || v.webkitDisplayingFullscreen ||
          document.pictureInPictureElement === v || v.remote?.state === 'connected';
        if (!nativeControls || p.scrubbing || Math.abs(v.currentTime - this.position()) < .75) return;
      }
      if (event === 'play') this.needsTap = false;
      if (['play','pause'].includes(event) && !v.paused === (s.intentPlaying ?? s.playing)) return;
      if (event === 'ended') this.command({position:v.currentTime,playing:false});
      else if (event === 'seeked') this.command({position:v.currentTime});
      else if (event === 'ratechange') this.command({rate:v.playbackRate});
      else if (event === 'play' || event === 'pause') this.command({playing:!v.paused});
    },
    async send() {
      if (this._sending || !this._pending || !this.session) return;
      const epoch = this._epoch, id = this.session.id;
      const command = this._inflight = this._pending; this._pending = null; this._sending = true;
      try {
        const { session } = await API.watchTogetherPlayback(id, { ...command, revision: this.session.revision, transport_revision: this.session.transportRevision });
        if (epoch === this._epoch) this.accept(session);
      } catch (e) {
        if (epoch !== this._epoch) return;
        this.error = e.status === 409 ? '' : e.message;
        player()?.finishAction?.(e.status === 409 ? 'Playback changed on another device' : e.message);
        try { const { session } = await API.watchTogetherState(id); if (epoch === this._epoch) this.accept(session); } catch {}
      } finally {
        if (epoch === this._epoch) { this._sending = false; this._inflight = null; if (this._pending) this.send(); else this.sync(); }
      }
    },
    async select(media, options = null) {
      if (!this.session || this.busy) {
        if (player()?.controlBusy?.('next')) player().finishAction('Another room change is in progress. Try again.');
        return;
      }
      const epoch = this._epoch;
      this.busy = true; this.error = ''; this._selecting = true;
      this._playOptions = options ? { key: key(media), options } : null;
      try {
        const { session } = await API.watchTogetherSelect(this.session.id, { media, revision: this.session.revision, transport_revision: this.session.transportRevision });
        if (epoch === this._epoch) { this._selecting = false; this.accept(session); await this.sync(); }
      } catch (e) { if (epoch === this._epoch) { this.error = e.message; this.feedback(e.message); player()?.finishAction?.(e.message); } }
      finally { this.busy = false; this._selecting = false; }
    },
    reset() {
      this.prepareTimedOut = false; this._prepareDeadline = null;
      this._epoch++; clearInterval(this._timer); clearTimeout(this._commandTimer); clearInterval(this._clockTimer); clearTimeout(this._startTimer); this._startTimer = null;
      this._clockOffset = null; this._clockSamples = []; this._calibrating = false;
      this._reporting = false; this._lastReadiness = ''; this._alignedGeneration = null; this._alignedAttachment = null; this._realign = null; this._bufferedIssue = null;
      this._bufferProbe = null; this._nativeBufferLimit = 60;
      this._expectedPause = this._expectedPlay = this._remoteSeek = this._playAttempt = false;
      const video = player()?.video(); if (video) video.playbackRate = player().speed || 1;
      clearTimeout(this._noticeTimer); this.notice = ''; this.error = ''; this._account = '';
      this._timer = this._commandTimer = null;
      player()?.configureTogetherBuffer?.(false);
      this.session = null; this._pending = this._inflight = null; this._sending = false; this.needsTap = false;
      this._failedMedia = ''; this._retryMedia = false;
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
