(() => {
  const panels = new WeakMap();

  function lineAt(lines, time) {
    let lo = 0, hi = lines.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lines[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1;
  }

  function trackFor(player) {
    const item = player?.item;
    if (!item || ['video', 'audiobook'].includes(item.mediaKind)) return null;
    const title = String(item.title || '').trim().slice(0, 200);
    const artist = String(item.artist || item.sourceResult?.artist || item.uploader || '').trim().slice(0, 200);
    const album = String(API.musicAlbumName(item.album) || '').slice(0, 200);
    const duration = Math.min(86400, Math.max(0, Math.round(Number(item.duration || player.duration) || 0)));
    const trackId = item.provider === 'navidrome' && !String(item.key || item.id || '').startsWith('jam:') ? String(item.track_id || item.id || item.sourceResult?.track?.id || '').slice(0, 128) : '';
    return title && artist ? { title, artist, album, duration, ...(trackId ? { track_id: trackId } : {}) } : null;
  }

  function paint(panel, state, time = state.player.time) {
    if (!state.lines.length || !panel.clientHeight) return;
    const index = lineAt(state.lines, time || 0);
    if (index !== state.index) {
      state.buttons[state.index]?.removeAttribute('aria-current');
      state.buttons[index]?.setAttribute('aria-current', 'true');
      state.index = index;
    }
    if (state.scrolledTo === index || Date.now() < state.followAfter) return;
    const row = state.buttons[Math.max(0, index)];
    const top = row.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    panel.scrollTo({ top: panel.scrollTop + top - panel.clientHeight * .32, behavior: reduced ? 'instant' : 'smooth' });
    state.scrolledTo = index;
  }

  function render(panel, state, result) {
    const document = panel.ownerDocument;
    state.lines = result.status === 'synced' ? result.lines : [];
    state.index = null;
    state.scrolledTo = null;
    panel.scrollTop = 0;
    if (state.lines.length) {
      const list = document.createElement('div');
      list.className = 'lyricsLines';
      state.buttons = state.lines.map((line, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.lyricLine = index;
        button.textContent = line.text || '···';
        if (!line.text) button.setAttribute('aria-label', 'Instrumental break');
        list.appendChild(button);
        return button;
      });
      panel.replaceChildren(list);
      paint(panel, state);
      return;
    }
    const message = document.createElement('p');
    message.className = result.status === 'plain' ? 'lyricsPlain' : 'lyricsStatus';
    if (result.status !== 'plain') message.setAttribute('role', 'status');
    message.textContent = ({
      plain: result.text, loading: 'Finding lyrics…', missing: 'No lyrics found for this recording.',
      instrumental: 'This track is instrumental.', error: 'Lyrics are temporarily unavailable.',
      'server-update': 'Update your Atrium server to load lyrics.',
    })[result.status] || 'No lyrics found for this recording.';
    if (['error', 'server-update'].includes(result.status)) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.dataset.lyricRetry = '';
      retry.textContent = 'Try again';
      panel.replaceChildren(message, retry);
    } else panel.replaceChildren(message);
  }

  function load(panel, state, fresh = false) {
    render(panel, state, { status: 'loading' });
    const request = state.player.loadLyrics ? state.player.loadLyrics(fresh) : API.musicLyrics(state.track, fresh);
    Promise.resolve(request).then(result => {
      if (panels.get(panel) === state && API.cacheIdentity() === state.owner) render(panel, state, result);
    }).catch(error => {
      if (panels.get(panel) === state && API.cacheIdentity() === state.owner) {
        render(panel, state, { status: error?.status === 404 ? 'server-update' : 'error' });
      }
    });
  }

  function update(panel, player) {
    if (!panel || !player) return;
    const time = player.time;
    let state = panels.get(panel);
    const owner = API.cacheIdentity();
    const track = trackFor(player);
    const item = player.item;
    const recording = item?.trackId || (item?.provider === 'navidrome' && !String(item.key || item.id || '').startsWith('jam:') ? item.id : '');
    const key = JSON.stringify([owner, recording || player.openKey, track && [track.title, track.artist, track.album, track.duration]]);
    if (state?.key === key) { state.player = player; paint(panel, state, time); return; }
    if (!state) {
      const pauseFollow = () => {
        const current = panels.get(panel);
        current.followAfter = Date.now() + 5000;
        current.scrolledTo = null;
      };
      panel.addEventListener('pointerdown', pauseFollow);
      panel.addEventListener('wheel', pauseFollow, { passive: true });
      panel.addEventListener('focusin', pauseFollow);
      panel.addEventListener('click', event => {
        const current = panels.get(panel);
        if (event.target.closest('[data-lyric-retry]')) { load(panel, current, true); return; }
        const button = event.target.closest('[data-lyric-line]');
        if (!button || !(current.player.duration > 0)) return;
        const line = current.lines[Number(button.dataset.lyricLine)];
        if (!line) return;
        current.followAfter = 0;
        current.scrolledTo = null;
        current.player.seek(line.time / current.player.duration);
        paint(panel, current);
        event.stopPropagation();
      });
    }
    state = { key, owner, track, player, lines: [], buttons: [], followAfter: 0 };
    panels.set(panel, state);
    if (track) load(panel, state);
    else render(panel, state, { status: 'missing' });
  }

  window.AtriumLyrics = { update, lineAt };
})();
