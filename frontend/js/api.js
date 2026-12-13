const API = (() => {
  function rankMusicSources(rows, song = {}) {
    const key = value => String(value || '').normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    const title = key(song.track || song.title);
    const artist = key(song.artist);
    const variant = value => (String(value || '').toLowerCase().match(/\b(?:live|remix|karaoke|cover|acoustic|instrumental|sped up|slowed)\b/g) || []).sort().join('|');
    const wantedVariant = variant(song.track || song.title);
    const seen = new Set();
    return (rows || []).filter(row => {
      const id = row.sourceRef || row.url || row.webpage_url;
      if (!id || seen.has(id)) return false;
      seen.add(id); return true;
    }).map(row => {
      const found = key(row.track || row.clean_title || row.title);
      const credit = key(row.artist || row.uploader || row.channel);
      const titleMatches = title && title.split(' ').every(word => found.split(' ').includes(word));
      const artistMatches = artist && (found.includes(artist) || credit.includes(artist));
      let score = (titleMatches ? 100 : 0) + (artistMatches ? 60 : 0);
      if (variant(row.title) !== wantedVariant) score -= 180;
      if (/official audio|\btopic\b/i.test([row.title, row.uploader, row.channel].join(' '))) score += 15;
      if (song.duration && row.duration) score -= Math.min(100, Math.abs(Number(song.duration) - Number(row.duration)) / 2);
      return { row, score };
    }).sort((a, b) => b.score - a.score).map(item => item.row);
  }

  function token() { return localStorage.getItem('hl_token') || ''; }
  function refreshImageCookie() {
    const t = token();
    if (t) document.cookie = `hl_image_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/navidrome/cover`;
  }
  const downloadCoverRetries = new WeakMap();
  const downloadCoverRetryDelays = [750, 2200, 5000];

  function retryDownloadCover(img) {
    const src = img.getAttribute('src') || '';
    if (!src.startsWith('/api/v1/downloads/cover?')) return false;
    const url = new URL(src, location.origin);
    if (url.searchParams.get('kind') !== 'torrent') return false;
    url.searchParams.delete('attempt');
    const source = url.pathname + url.search;
    let state = downloadCoverRetries.get(img);
    if (!state || state.source !== source) {
      state = { source, attempt: 0, pending: false };
      downloadCoverRetries.set(img, state);
      img.dataset.coverSource = source;
      img.style.visibility = 'hidden';
      img.addEventListener('load', () => { img.style.removeProperty('visibility'); }, { once: true });
    }
    if (state.pending) return true;
    if (state.attempt >= downloadCoverRetryDelays.length) {
      img.style.removeProperty('visibility');
      return false;
    }
    state.pending = true;
    const delay = downloadCoverRetryDelays[state.attempt++];
    setTimeout(() => {
      state.pending = false;
      if (!img.isConnected || img.getAttribute('src') !== src) return;
      url.searchParams.set('attempt', String(state.attempt));
      img.setAttribute('src', url.pathname + url.search);
    }, delay);
    return true;
  }

  let _metadataRefreshTimers = [];
  function musicMetadataChanged() {
    const currentToken = token();
    _metadataRefreshTimers.forEach(clearTimeout);
    const refresh = () => {
      if (token() !== currentToken) return;
      invalidateCache('/api/v1/navidrome/', '/api/v1/music/library/');
      window.dispatchEvent(new CustomEvent('pimedia:music-changed', { detail: { reason: 'metadata' } }));
    };
    refresh();
    _metadataRefreshTimers = [3000, 12000].map(delay => setTimeout(refresh, delay));
  }
  const _cache = new Map();
  const _inflight = new Map();
  const _removedMusic = new Map();
  let _musicRefreshTimers = [];

  function musicLibraryChanged() {
    const identity = cacheIdentity();
    _musicRefreshTimers.forEach(clearTimeout);
    const refresh = () => {
      if (identity !== cacheIdentity()) return;
      _removedMusic.delete(identity);
      invalidateCache('/api/v1/navidrome/', '/api/v1/music/library/');
      window.dispatchEvent(new CustomEvent('pimedia:music-changed', { detail: {} }));
    };
    refresh();
    // Import completion precedes Navidrome's asynchronous scan.
    _musicRefreshTimers = [3000, 12000].map(delay => setTimeout(refresh, delay));
  }

  function adminUserImmichOnly(row) {
    const services = row?.services || {};
    return !!services.immich?.id && !['jellyfin', 'navidrome', 'audiobookshelf', 'workout'].some(key => services[key]?.id || services[key]?.linked);
  }

  function adminUserDeleteFeedback(result) {
    const names = { jellyfin: 'Jellyfin', navidrome: 'Navidrome', audiobookshelf: 'Audiobookshelf', workout: 'Workout', immich: 'Immich' };
    const failures = Object.entries(result?.results || {}).filter(([, value]) => value.ok === false && !value.skipped);
    const retained = result?.results?.immich?.retained || result?.results?.immich?.message === 'retained to protect photos';
    const detail = failures.map(([key, value]) => `${names[key] || key}: ${value.message || 'deletion failed'}`);
    if (retained) detail.push('Immich account and photos retained. Manage that account in Immich.');
    const warning = failures.length > 0 || result?.success === false || retained;
    return { message: failures.length || result?.success === false ? 'User deletion incomplete' : retained ? 'Media accounts deleted; Immich retained' : 'User deleted', detail: detail.join(' '), warning: !!warning };
  }

  function musicLibraryVisible(value) {
    const removed = _removedMusic.get(cacheIdentity()) || [];
    const matches = row => row && !row.offline && removed.some(item => item.until > Date.now() && (
      (item.id && String(row.id || row.sourceResult?.id || '') === item.id) ||
      (item.fileId && String(row.file_id || row.id || '') === item.fileId) ||
      (item.path && row.path === item.path)));
    const filter = data => {
      if (Array.isArray(data)) return data.filter(row => !matches(row)).map(filter);
      if (!data || typeof data !== 'object') return data;
      return Object.fromEntries(Object.entries(data).map(([key, val]) => [key, val && typeof val === 'object' ? filter(val) : val]));
    };
    return removed.some(item => item.until > Date.now()) ? filter(value) : value;
  }

  function musicRecommendationOwned(item) {
    // A cached recommendation can still say "missing" after its import finishes.
    return [item?.libraryStatus, item?.queueStatus?.status].some(status =>
      ['in_library', 'available', 'done', 'imported'].includes(String(status || '').toLowerCase()));
  }

  function musicDiscoverySections(sections) {
    return (sections || []).filter(section => section.group !== 'library').map(section => ({
      ...section, items: (section.items || []).filter(item => !musicRecommendationOwned(item) && item?.libraryStatus !== 'partially_in_library'),
    })).filter(section => section.items.length);
  }

  async function musicLibraryRemove(item) {
    const identity = cacheIdentity();
    const navSong = item.source === 'navidrome' || item.provider === 'navidrome';
    const fileId = item.file_id || (!navSong ? item.id : '');
    const path = navSong && item.id
      ? `/api/v1/music/library/navidrome/${encodeURIComponent(item.id)}`
      : fileId ? `/api/v1/music/library/${encodeURIComponent(fileId)}`
      : `/api/v1/music/library/by-path?path=${encodeURIComponent(item.path || '')}`;
    const result = await del(path);
    if (identity !== cacheIdentity()) return result;
    const removed = (_removedMusic.get(identity) || []).filter(row => row.until > Date.now());
    removed.push({ id: navSong ? String(item.id || '') : '', fileId: result.file_id || fileId,
      path: item.path, until: Date.now() + 120000 });
    _removedMusic.set(identity, removed);
    if (navSong && item.id && window.PiMediaOffline?.removeMusic) {
      try { await window.PiMediaOffline.removeMusic(String(item.id)); }
      catch { result.offline_cleanup_pending = true; }
    }
    invalidateCache('/api/v1/navidrome/', '/api/v1/music/library/');
    const player = window.Alpine?.store('previewPlayer');
    if (player) {
      const deleted = row => navSong && String(row?.track_id || row?.sourceResult?.id || row?.id || '').replace(/^music:/, '') === String(item.id);
      const keep = musicLibraryVisible(player.queue || []).filter(row => !deleted(row));
      if (player.item && (deleted(player.item) || !musicLibraryVisible([player.item]).length)) player.close();
      player.queue = keep;
      player._prebufferedNext = null;
      player._nextPreloadKey = '';
    }
    window.dispatchEvent(new CustomEvent('pimedia:music-removed', { detail: { item, result } }));
    return result;
  }

  function cacheIdentity(accountId = false) {
    const raw = token();
    if (!raw) return '';
    try {
      const part = raw.split('.')[1] || '';
      const normalized = part.replace(/-/g, '+').replace(/_/g, '/');
      const claims = JSON.parse(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')));
      if (accountId && claims.jellyfin_id) return String(claims.jellyfin_id);
      return String(claims.sub || claims.username || claims.preferred_username || '').trim().toLowerCase();
    } catch {
      return raw.slice(-18);
    }
  }

  function persistentCacheKey(path, identity = cacheIdentity()) {
    return identity ? `pimedia_api_cache_v3:${identity}:${path}` : '';
  }

  function readPersistent(path) {
    try {
      const key = persistentCacheKey(path);
      if (!key) return null;
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      return value && Number(value.ts) && value.value !== undefined ? value : null;
    } catch { return null; }
  }

  function writePersistent(path, value, identity = cacheIdentity()) {
    try {
      const key = persistentCacheKey(path, identity);
      if (!key) return;
      localStorage.setItem(key, JSON.stringify({ ts: Date.now(), value }));
      const prefix = `pimedia_api_cache_v3:${identity}:`;
      const keys = Object.keys(localStorage).filter(item => item.startsWith(prefix));
      if (keys.length > 42) {
        keys.map(item => {
          try { return [item, Number(JSON.parse(localStorage.getItem(item) || '{}').ts || 0)]; }
          catch { return [item, 0]; }
        }).sort((a, b) => a[1] - b[1]).slice(0, keys.length - 42)
          .forEach(([item]) => localStorage.removeItem(item));
      }
    } catch { /* storage is an optional accelerator */ }
  }

  function invalidateCache(...prefixes) {
    const wanted = prefixes.flat().filter(Boolean);
    if (!wanted.length) return;
    for (const key of [..._cache.keys()]) {
      const path = key.slice(key.indexOf(':') + 1);
      if (wanted.some(prefix => path.startsWith(prefix))) _cache.delete(key);
    }
    try {
      const storagePrefix = `pimedia_api_cache_v3:${cacheIdentity()}:`;
      Object.keys(localStorage).forEach(key => {
        if (!key.startsWith(storagePrefix)) return;
        const path = key.slice(storagePrefix.length);
        if (wanted.some(prefix => path.startsWith(prefix))) localStorage.removeItem(key);
      });
    } catch {}
  }

  function invalidateAfter(promise, ...prefixes) {
    return promise.then(value => {
      invalidateCache(...prefixes);
      return value;
    });
  }

  function watchChanged(detail = {}) {
    invalidateCache('/api/v1/watch/home');
    window.dispatchEvent(new CustomEvent('pimedia:watch-changed', { detail }));
  }

  function authError(detail = 'Your session has expired. Please sign in again.') {
    return Object.assign(new Error(detail), { status: 401, code: 'AUTH_REQUIRED', auth: true });
  }

  function debugEnabled() {
    try { return localStorage.getItem('hl_debug_api') === '1' || new URLSearchParams(location.search).get('debug') === 'api'; }
    catch { return false; }
  }

  function debugLog(event, data = {}) {
    if (!debugEnabled()) return;
    const safe = { ...data };
    delete safe.token; delete safe.password; delete safe.body;
    console.info('[Atrium API]', event, safe);
  }

  function trackNativeDownload(kind, id, title) {
    if (!window.webkit?.messageHandlers?.atriumServerSettings || !id) return;
    fetch('/__atrium-progress/' + kind + '?' + qs({ id, title: String(title || '').slice(0, 180) }), {
      method: 'POST',
      headers: { 'X-Atrium-Transfer': '1', Authorization: `Bearer ${token()}` },
    }).catch(() => {});
  }

  function normalizeError(status, statusText, data) {
    // Some routes send detail as an object ({message, ...}), e.g. a music
    // request for a song you already have.
    const detail = (typeof data?.detail === 'string' ? data.detail : null)
      || (typeof data?.detail?.message === 'string' ? data.detail.message : null)
      || statusText || 'Request failed';
    if (status === 401) return authError();
    if (status === 502 || status === 503 || status === 504) {
      return Object.assign(new Error(detail || 'Provider unavailable'), { status, data, code: 'PROVIDER_UNAVAILABLE' });
    }
    return Object.assign(new Error(detail), { status, data });
  }

  async function req(method, path, body, options = {}) {
    if (!token() && !String(path || '').includes('/api/v1/auth/login')) {
      throw authError();
    }
    const timeoutMs = Number(options.timeoutMs || 0);
    const controller = timeoutMs > 0 && typeof AbortController !== 'undefined'
      ? new AbortController()
      : null;
    let timeoutId = null;
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token()}` },
    };
    if (options.cache) opts.cache = options.cache;
    if (options.priority) opts.priority = options.priority;
    if (options.keepalive) opts.keepalive = true;
    if (controller) {
      opts.signal = controller.signal;
      timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    }
    if (body !== undefined) opts.body = JSON.stringify(body);
    let res;
    const started = performance.now?.() || Date.now();
    try {
      debugLog('request', { origin: location.origin, path, method });
      res = await fetch(path, opts);
    } catch (e) {
      debugLog('error', { path, method, code: e?.name === 'AbortError' ? 'TIMEOUT' : 'NETWORK_ERROR', ms: Math.round((performance.now?.() || Date.now()) - started) });
      if (e?.name === 'AbortError') {
        const message = path.includes('/auth/login')
          ? 'Login timed out. Check that Atrium and Jellyfin are reachable from this network.'
          : 'Request timed out. Atrium or the upstream provider took too long to respond.';
        throw Object.assign(new Error(message), { code: 'TIMEOUT', cause: e });
      }
      throw Object.assign(new Error('Network error. Check your connection to Atrium.'), { code: 'NETWORK_ERROR', cause: e });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    debugLog('response', { path, method, status: res.status, ms: Math.round((performance.now?.() || Date.now()) - started) });
    if (res.status === 401) {
      if (opts.headers.Authorization === `Bearer ${token()}` && !window.PiMediaAuthInvalid) {
        window.PiMediaAuthInvalid = true;
        try { Alpine.store('app').logout('expired'); } catch { localStorage.removeItem('hl_token'); }
      }
      throw authError();
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw normalizeError(res.status, res.statusText, data);
    }
    try {
      const data = await res.json();
      return data;
    } catch (e) {
      throw Object.assign(new Error('Invalid response from Atrium.'), { code: 'INVALID_RESPONSE', cause: e });
    }
  }

  const get  = (p, options) => req('GET', p, undefined, options);
  async function cachedGet(p, options = {}) {
    const cacheMs = Number(options.cacheMs || 0);
    const staleMs = Math.max(cacheMs, Number(options.staleMs || cacheMs));
    // Memory and in-flight entries must be identity-scoped as well as the
    // persistent entries. PiMedia supports switching users without a reload.
    const identity = cacheIdentity();
    const key = `${identity}:${p}`;
    if (!options.fresh && cacheMs > 0) {
      const hit = _cache.get(key);
      if (hit && Date.now() - hit.ts < cacheMs) return hit.value;
    }
    const persistent = options.persistent ? readPersistent(p) : null;
    const persistentAge = persistent ? Date.now() - persistent.ts : Infinity;
    if (!options.fresh && persistent && persistentAge < staleMs) {
      _cache.set(key, persistent);
      if (persistentAge >= cacheMs && !_inflight.has(key)) {
        const refresh = get(p, { ...options, cache: 'no-cache' })
          .then(value => {
            const row = { ts: Date.now(), value };
            _cache.set(key, row);
            if (!options.persistIf || options.persistIf(value)) writePersistent(p, value, identity);
            if (cacheIdentity() === identity) window.dispatchEvent(new CustomEvent('pimedia:api-cache-updated', { detail: { path: p } }));
            return value;
          })
          .catch(() => persistent.value)
          .finally(() => _inflight.delete(key));
        _inflight.set(key, refresh);
      }
      return persistent.value;
    }
    if (_inflight.has(key)) return _inflight.get(key);
    const pending = get(p, options.fresh ? { ...options, cache: 'no-store' } : options).then(value => {
      if (cacheMs > 0) {
        _cache.set(key, { ts: Date.now(), value });
        if (options.persistent && (!options.persistIf || options.persistIf(value))) writePersistent(p, value, identity);
        if (_cache.size > 180) {
          const first = _cache.keys().next().value;
          if (first) _cache.delete(first);
        }
      }
      return value;
    }).finally(() => _inflight.delete(key));
    _inflight.set(key, pending);
    const value = await pending;
    return value;
  }
  // Remember a response so the next launch can draw it before the network answers.
  async function getAndSave(p, options) {
    const identity = cacheIdentity();
    const value = await get(p, options);
    if (cacheIdentity() === identity) writePersistent(p, value, identity);
    return value;
  }
  function savedValue(p, maxAgeMs = 86400000) {
    const row = readPersistent(p);
    return row && Date.now() - row.ts < maxAgeMs ? row.value : null;
  }
  const post = (p, b, options) => req('POST', p, b, options);
  const del  = (p, b, options) => req('DELETE', p, b, options);
  const put  = (p, b) => req('PUT', p, b);
  const qs   = (o)    => new URLSearchParams(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();

  return {
    adminUserImmichOnly,
    adminUserDeleteFeedback,
    musicLibraryRemove,
    musicLibraryVisible,
    musicRecommendationOwned,
    musicDiscoverySections,
    musicLibraryChanged,
    cacheIdentity,
    invalidateCache,
    musicMetadataChanged,
    // Auth
    login:      (username, password) => post('/api/v1/auth/login', { username, password }, { timeoutMs: 15000 }),
    me:         ()                   => get('/api/v1/auth/me'),
    logout:     ()                   => post('/api/v1/auth/logout'),
    navLinkGet: ()                     => get('/api/v1/auth/navidrome/status'),
    navLinkSet: (username, password)   => post('/api/v1/auth/navidrome/link', { username, password }),
    navLinkDel: ()                     => del('/api/v1/auth/navidrome/link'),
    kindleLinkGet: ()                  => get('/api/v1/auth/kindle/status'),
    kindleLinkSet: (kindle_email)      => post('/api/v1/auth/kindle/link', { kindle_email }),
    kindleLinkDel: (kindle_email = '') => del('/api/v1/auth/kindle/link', kindle_email ? { kindle_email } : undefined),
    // Kobo (Send2Ereader-style browser receiver)
    koboStatus:        ()              => get('/api/v1/kobo/status'),
    koboDevices:       ()              => get('/api/v1/kobo/devices'),
    koboPair:          (body)          => post('/api/v1/kobo/pair', body),
    koboDeviceUpdate:  (id, body)      => req('PATCH', `/api/v1/kobo/devices/${id}`, body),
    koboDeviceRemove:  (id)            => del(`/api/v1/kobo/devices/${id}`),
    koboDeviceTest:    (id)            => post(`/api/v1/kobo/devices/${id}/test`),
    koboFriendStatus:  (id)            => get(`/api/v1/kobo/friend/${encodeURIComponent(id)}`),
    koboFriendRevoke:  (id)            => post(`/api/v1/kobo/friend/${encodeURIComponent(id)}/revoke`),

    // Torrents
    torrentSources:  ()                          => cachedGet('/api/v1/torrents/sources', { cacheMs: 3600000, staleMs: 86400000, persistent: true }),
    torrentSearch:   (q, source, category, page, options = {}) =>
      get(`/api/v1/torrents/search?${qs({ q, source, category, page, deep: options.deep ? true : undefined })}`, { timeoutMs: 150000 }),
    // Async search jobs — submit returns fast, then poll (reliable on iOS/PWA).
    torrentSearchJobCreate: (q, source, category, page, correlation_id = '') =>
      post('/api/v1/torrents/search-jobs', { q, source, category, page, correlation_id }, { timeoutMs: 15000 }),
    torrentSearchJobGet: (jobId) =>
      get(`/api/v1/torrents/search-jobs/${encodeURIComponent(jobId)}`, { timeoutMs: 15000 }),
    torrentTrending: (source, category)          =>
      get(`/api/v1/torrents/trending?${qs({ source, category })}`),
    torrentTop:      (source, category)          =>
      get(`/api/v1/torrents/top?${qs({ source, category })}`),
    torrentRecommendations: (refresh = false)    =>
      refresh
        ? get(`/api/v1/torrents/recommendations?${qs({ refresh })}`, { timeoutMs: 15000 })
        // Only rails worth keeping are persisted: an empty/"TMDB unavailable" payload must not
        // be served for a day after TMDB starts working.
        : cachedGet('/api/v1/torrents/recommendations?cv=2', { timeoutMs: 15000, cacheMs: 300000, staleMs: 86400000, persistent: true, persistIf: value => (value?.sections || []).length > 0 }),
    // Paged catalogue behind the "See all" buttons on Watch -> Find new.
    torrentBrowse: (kind = 'movie', sort = 'popular', genre = 0, page = 1) =>
      cachedGet(`/api/v1/torrents/browse?${qs({ kind, sort, genre, page })}`, { timeoutMs: 12000, cacheMs: 600000 }),
    torrentRecommendationSeeds: (q, limit = 8)   =>
      cachedGet(`/api/v1/torrents/recommendations/seeds?${qs({ q, limit })}`, { timeoutMs: 8000, cacheMs: 120000 }),
    torrentRecommendationsFromSeed: (seed)       =>
      post('/api/v1/torrents/recommendations/seed', { seed }),
    torrentMediaDetails: (mediaType, tmdbId)     =>
      get(`/api/v1/torrents/media-details/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbId)}`),
    torrentMediaSeasonDetails: (mediaType, tmdbId, season) =>
      get(`/api/v1/torrents/media-details/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbId)}/season/${encodeURIComponent(season)}`),
    torrentDownload: async (magnet, title, category, opts = {}) => {
      const result = await post('/api/v1/torrents/download', { magnet, title, category, ...opts });
      trackNativeDownload('torrent', result?.id, opts.media_title || title);
      return result;
    },
    torrentProfiles: ()     => get('/api/v1/torrents/download-profiles'),
    torrentQueue:    ()     => get('/api/v1/torrents/queue', { cache: 'no-store', timeoutMs: 10000 }),
    torrentQueueHealth: ()  => get('/api/v1/torrents/queue/health'),
    torrentRecover:  (options = {}) => post('/api/v1/torrents/queue/recover', options),
    torrentRecoverySettings: () => get('/api/v1/torrents/queue/recovery-settings'),
    torrentRecoverySettingsSave: (body) => post('/api/v1/torrents/queue/recovery-settings', body),
    torrentEvents: (limit = 120) => get(`/api/v1/torrents/queue/events?${qs({ limit })}`),
    torrentArchive: ()      => get('/api/v1/torrents/queue/archive'),
    torrentArchiveAll: ()   => post('/api/v1/torrents/queue/archive'),
    torrentCancel:   (id)   => post(`/api/v1/torrents/queue/${id}/cancel`),
    torrentRetry:    (id)   => post(`/api/v1/torrents/queue/${id}/retry`),
    torrentPause:    (id)   => post(`/api/v1/torrents/queue/${id}/pause`),
    torrentResume:   (id)   => post(`/api/v1/torrents/queue/${id}/resume`),
    torrentAutomationFailure: (id, reason) => post(`/api/v1/torrents/queue/${id}/automation-failure`, { reason }),
    torrentCleanupTransmission: (id) => post(`/api/v1/torrents/queue/${id}/cleanup-transmission`),
    torrentDoctor:   (id)   => get(`/api/v1/torrents/queue/${id}/doctor`),
    torrentAudiobookshelfScan: (id) => post(`/api/v1/torrents/queue/${id}/audiobookshelf/scan`),
    torrentRestore:  (id)   => post(`/api/v1/torrents/queue/${id}/restore`),
    torrentDelete:   (id)   => del(`/api/v1/torrents/queue/${id}`),
    torrentPrepare:  (id)   => get(`/api/v1/torrents/prepare/${id}`),
    torrentProcess:  (body) => post('/api/v1/torrents/process', body),

    // User lists
    userLists:       (kind) => get(`/api/v1/lists?${qs({ kind })}`),
    userListCreate:  (kind, name) => post('/api/v1/lists', { kind, name }),
    userListRename:  (kind, id, name) => post(`/api/v1/lists/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/rename`, { name }),
    userListDelete:  (kind, id) => del(`/api/v1/lists/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`),
    userListAdd:     (kind, id, item, list_name = '') =>
      post(`/api/v1/lists/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/items`, { item, list_name }),
    userListRemove:  (kind, id, itemId) =>
      del(`/api/v1/lists/${encodeURIComponent(kind)}/${encodeURIComponent(id)}/items/${encodeURIComponent(itemId)}`),
    userListMove:    (kind, fromId, itemId, toId) =>
      post(`/api/v1/lists/${encodeURIComponent(kind)}/${encodeURIComponent(fromId)}/items/${encodeURIComponent(itemId)}/move`, { to_list_id: toId }),
    goodreadsImport: (formData) => fetch('/api/v1/lists/books/goodreads-import', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token()}` },
      body: formData,
    }).then(async r => {
      if (r.status === 401) { Alpine.store('app').logout('expired'); throw authError(); }
      if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
      return r.json();
    }),

    // Files
    filesRoots:  ()               => get('/api/v1/files/roots'),
    filesList:   (path, root)     => get(`/api/v1/files/list?${qs({ path, root })}`),
    filesSearch: (q, limit)       => get(`/api/v1/files/search?${qs({ q, limit })}`),
    filesRename: (path, new_name, root) => post('/api/v1/files/rename', { path, new_name, root }),
    filesDelete: (path, root)           => del('/api/v1/files/delete', { path, root }),
    filesMkdir:  (path, name, root)     => post('/api/v1/files/mkdir', { path, name, root }),
    filesDownloadUrl: (path, root)      => `/api/v1/files/download?${qs({ path, root })}`,
    filesDownloadLink: (path, root)     => post('/api/v1/files/download-link', { path, root }),
    filesBrowserVideoLink: (path, root, options = {}) => post('/api/v1/files/browser-video-link', { path, root, ...options }),
    filesBrowserVideoStatus: (path, root, watch_id) => post('/api/v1/files/browser-video-status', { path, root, watch_id }),
    filesBrowserVideoActive: () => get('/api/v1/files/browser-video-active'),
    filesBrowserVideoCancel: (path, root, watch_id) => post('/api/v1/files/browser-video-cancel', { path, root, watch_id }),
    filesDownloadDirect: async (path, root, options = {})   => {
      const data = await post('/api/v1/files/download-link', { path, root });
      const url = new URL(data.url || `/api/v1/files/download?${qs({ path, root })}`, location.origin).href;
      const popup = options.popup;
      if (popup && !popup.closed) {
        popup.location.replace(url);
        return data;
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename || path.split('/').pop() || 'download';
      a.target = '_blank';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      return data;
    },
    filesDownloadCookieDirect: (path, root)   => {
      const t = token();
      if (t) {
        document.cookie = `hl_file_token=${encodeURIComponent(t)}; Max-Age=1800; SameSite=Lax; Path=/api/v1/files`;
      }
      const url = `/api/v1/files/download?${qs({ path, root })}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = path.split('/').pop() || 'download';
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    },
    filesDownload: async (path, root) => {
      const res = await fetch(`/api/v1/files/download?${qs({ path, root })}`, {
        headers: { Authorization: `Bearer ${token()}` },
      });
      if (res.status === 401) { Alpine.store('app').logout('expired'); throw authError(); }
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.detail || res.statusText); }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = path.split('/').pop() || 'download';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },
    filesUpload: (dirPath, file, root) => {
      const fd = new FormData();
      fd.append('path', dirPath || '');
      fd.append('file', file);
      return fetch(`/api/v1/files/upload?${qs({ root })}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token()}` },
        body: fd,
      }).then(async r => {
        if (r.status === 401) { Alpine.store('app').logout('expired'); throw authError(); }
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
        return r.json();
      });
    },

    // Add a book or audiobook from this device, with upload progress.
    booksUpload: (file, kind = 'book', folder = '', onProgress = null) => new Promise((resolve, reject) => {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('folder', folder || '');
      fd.append('file', file);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/v1/books/upload');
      xhr.setRequestHeader('Authorization', `Bearer ${token()}`);
      xhr.upload.onprogress = (event) => {
        if (onProgress && event.lengthComputable) onProgress(event.loaded / Math.max(1, event.total));
      };
      xhr.onerror = () => reject(new Error('The upload stopped. Check your connection and try again.'));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
        if (xhr.status === 401) { Alpine.store('app').logout('expired'); reject(authError()); return; }
        if (xhr.status < 200 || xhr.status >= 300) { reject(new Error(data.detail || `Upload failed (${xhr.status})`)); return; }
        resolve(data);
      };
      xhr.send(fd);
    }),

    // Music
    musicRankSources: rankMusicSources,
    podcastSearch: (q = '', fresh = false) => cachedGet(`/api/v1/music/podcasts?${qs({ q })}`, {
      fresh, timeoutMs: 16000, cacheMs: 300000, staleMs: 604800000, persistent: !q,
      persistIf: value => value?.items?.length > 0,
    }),
    podcastEpisodes: (id, offset = 0, fresh = false) =>
      cachedGet(`/api/v1/music/podcasts/${encodeURIComponent(id)}?${qs({ offset })}`, { fresh, timeoutMs: 24000, cacheMs: 300000 }),
    podcastLibrary: () => get('/api/v1/music/podcasts/library'),
    podcastEpisode: (showId, episodeId, fresh = false) => cachedGet(
      `/api/v1/music/podcasts/${encodeURIComponent(showId)}/episodes/${encodeURIComponent(episodeId)}`,
      { fresh, timeoutMs: 24000, cacheMs: 300000 }),
    podcastLibrarySet: (collection, id, enabled, episodeId = '') =>
      put(`/api/v1/music/podcasts/library/${collection}/${encodeURIComponent(id)}?${qs({ enabled, episode_id: episodeId })}`, {}),
    podcastArtworkUrl: (showId, episodeId = '') => {
      const t = token();
      if (t) document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/music`;
      const show = `/api/v1/music/podcasts/${encodeURIComponent(showId)}`;
      return (episodeId ? show + '/episodes/' + encodeURIComponent(episodeId) : show) + '/artwork';
    },
    podcastEpisodeUrl: (showId, episodeId) =>
      `/api/v1/music/podcasts/${encodeURIComponent(showId)}/episodes/${encodeURIComponent(episodeId)}/stream`,
    musicProviders: ()              => get('/api/v1/music/providers'),
    musicLyrics: (track, fresh = false) =>
      cachedGet(`/api/v1/music/lyrics?${qs(track)}`, {
        fresh, timeoutMs: 9000, cacheMs: 3600000, staleMs: 2592000000, persistent: true,
        persistIf: value => ['synced', 'plain', 'instrumental'].includes(value?.status),
      }),
    musicSearch:  (q, limit, provider) =>
      cachedGet(`/api/v1/music/search?${qs({ q, limit, provider })}`, { timeoutMs: 10000, cacheMs: 45000 }),
    musicCatalogSearch: (q, limit = 18) =>
      cachedGet(`/api/v1/music/catalog/search?${qs({ q, limit })}`, { timeoutMs: 10000, cacheMs: 120000 }),
    musicResolve: (url)             => get(`/api/v1/music/resolve?${qs({ url })}`),
    // Proxy-streamed preview. Sets a short-lived cookie token because the
    // <audio> element can't send an Authorization header, then returns the
    // streaming URL to use as the audio src.
    musicPreviewStreamUrl: (url) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/music`;
      }
      return `/api/v1/music/preview-stream?${qs({ url })}`;
    },
    musicRequest: async (url, custom_title, provider, extra = {}) => {
      const result = await post('/api/v1/music/request', { url, custom_title, provider, ...extra });
      trackNativeDownload('music', result?.request_id, extra.track || custom_title);
      return result;
    },
    musicPreviewUrl: (id) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/preview`;
      }
      return `/api/v1/music/preview/${encodeURIComponent(id)}`;
    },
    musicCsvPreview: (formData)      => {
      return fetch('/api/v1/music/requests/csv/preview', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token()}` },
        body: formData,
      }).then(async r => {
        if (r.status === 401) { Alpine.store('app').logout('expired'); throw authError(); }
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
        return r.json();
      });
    },
    musicCsvUpload: (formData)       => {
      return fetch('/api/v1/music/requests/csv', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token()}` },
        body: formData,
      }).then(async r => {
        if (r.status === 401) { Alpine.store('app').logout('expired'); throw authError(); }
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
        return r.json();
      });
    },
    musicQueue:   ()                => get('/api/v1/music/queue', { cache: 'no-store', timeoutMs: 10000 }),
    musicRecent:  ()                => get('/api/v1/music/recent'),
    musicHealth:  ()                => get('/api/v1/music/health'),
    musicCsvReview: (id) => get('/api/v1/music/queue/' + encodeURIComponent(id) + '/csv-review', { cache: 'no-store' }),
    musicCsvResolve: (id, index, trackId) => post('/api/v1/music/queue/' + encodeURIComponent(id) + '/csv-review/' + encodeURIComponent(index), { track_id: String(trackId) }),
    musicCancel:  (id)              => post('/api/v1/music/queue/cancel', { request_id: id }),
    musicRestore: (id)              => post('/api/v1/music/queue/restore', { request_id: id }),
    musicRetry:   (id)              => post('/api/v1/music/retry', { request_id: id }),
    musicPause:   (id)              => post('/api/v1/music/queue/pause', { request_id: id }),
    musicResume:  (id)              => post('/api/v1/music/queue/resume', { request_id: id }),
    musicReorder: (ids)             => post('/api/v1/music/queue/reorder', { ids }),
    musicRepairInfo: (id)           => get(`/api/v1/music/repair/${encodeURIComponent(id)}`),
    musicRepair: (id, body)         => post(`/api/v1/music/repair/${encodeURIComponent(id)}`, body),
    musicLibrarySearch: (q, limit = 40, refresh = false) => get('/api/v1/music/library/search?' + qs({ q, limit, refresh })),
    musicLibraryPreviewUrl: (id)    => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/library`;
      }
      return `/api/v1/music/library/${encodeURIComponent(id)}/preview`;
    },
    musicLibraryCoverUrl: (id)      => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/library`;
      }
      return `/api/v1/music/library/${encodeURIComponent(id)}/cover`;
    },
    musicLibraryCoverCacheUrl: (hash, id = '') => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/library`;
      }
      const suffix = id ? `?${qs({ file_id: id })}` : '';
      return `/api/v1/music/library/cover-cache/${encodeURIComponent(hash)}${suffix}`;
    },
    musicLibraryRepair: (id, body)  => post(`/api/v1/music/library/${encodeURIComponent(id)}/repair`, body),
    musicLibraryRepairStatus: (id)  => get(`/api/v1/music/library/${encodeURIComponent(id)}/repair`),
    musicLibraryMetadata: (id, body) => post(`/api/v1/music/library/${encodeURIComponent(id)}/metadata`, body),
    musicLibraryDelete: (id) => del(`/api/v1/music/library/${encodeURIComponent(id)}`),
    musicLibraryDeleteByPath: (path) => del(`/api/v1/music/library/by-path?path=${encodeURIComponent(path)}`),
    musicCoverIssues: (limit = 80, refresh = false, include_ignored = false) =>
      get('/api/v1/music/library/cover-issues?' + qs({ limit, refresh, include_ignored })),
    musicArtworkHistory: (limit = 12) =>
      get('/api/v1/music/library/artwork/history?' + qs({ limit })),
    musicRepairAllCoverIssues: (limit = 20, dryRun = false) =>
      post('/api/v1/music/library/cover-issues/repair-all', { limit, dryRun }),
    musicCoverIssueIgnore: (id, ignored = true) =>
      post('/api/v1/music/library/cover-issues/ignore', { id, ignored }),
    musicArtworkSearch: (q, limit = 8) =>
      get('/api/v1/music/library/artwork/search?' + qs({ q, limit })),
    musicArtworkApply: (body) =>
      post('/api/v1/music/library/artwork/apply', body),
    musicAlbumNormalize: (body) => post('/api/v1/music/library/album/normalize', body),
    musicAlbumCover: (body) => post('/api/v1/music/library/album/cover', body),
    musicDuplicates: (limit = 50, refresh = false, cached_only = false) =>
      get('/api/v1/music/duplicates?' + qs({ limit, refresh, cached_only })),
    musicDuplicatePreviewUrl: (id)  => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/duplicates`;
      }
      return `/api/v1/music/duplicates/${encodeURIComponent(id)}/preview`;
    },
    musicDuplicateQuarantine: (id)  => post(`/api/v1/music/duplicates/${encodeURIComponent(id)}/quarantine`),
    musicDuplicateRepair: (id, body) => post(`/api/v1/music/duplicates/${encodeURIComponent(id)}/repair`, body),
    musicDuplicateRepairStatus: (id) => get(`/api/v1/music/duplicates/${encodeURIComponent(id)}/repair`),
    musicQuarantine: ()             => get('/api/v1/music/quarantine'),
    musicQuarantineDelete: (id)     => del(`/api/v1/music/quarantine/${encodeURIComponent(id)}`),
    musicQuarantineEmpty: ()        => del('/api/v1/music/quarantine'),
    musicRecommendations: (options = {}) => { refreshImageCookie(); return get('/api/v1/music/recommendations', { timeoutMs: 10000, ...options }); },
    musicRecommendationListening: async (body) => {
      const owner = cacheIdentity();
      const result = await post('/api/v1/music/recommendations/listening', body);
      if (result.recorded && owner === cacheIdentity()) window.dispatchEvent(new CustomEvent('pimedia:music-taste-changed'));
      return result;
    },
    musicRecommendationsRefresh: (options) => post('/api/v1/music/recommendations/refresh', undefined, options),
    musicRecommendationSeeds: (q, limit = 8) =>
      cachedGet('/api/v1/music/recommendations/seeds?' + qs({ q, limit }), { timeoutMs: 7000, cacheMs: 120000 }),
    musicRecommendationsFromSeed: (seed, refresh = false) =>
      post('/api/v1/music/recommendations/seed', { seed, refresh }),
    // "Start radio": new songs like the seed, optionally mixed with similar
    // songs from the listener's own library (library=1).
    musicRadio: ({ id = '', title = '', artist = '', album = '' } = {}, library = false, refresh = false) => {
      refreshImageCookie();
      return get('/api/v1/music/radio?' + qs({ song_id: id, title, artist, album, library: library ? 1 : 0, refresh: refresh ? 1 : 0 }), { timeoutMs: 45000 });
    },
    musicRecommendationsFromPlaylist: (playlistId, refresh = false) => {
      refreshImageCookie();
      return get(`/api/v1/music/recommendations/playlist/${encodeURIComponent(playlistId)}?refresh=${refresh ? 'true' : 'false'}`, { timeoutMs: 45000 });
    },
    musicRecommendationFeedback: (id, action) =>
      post(`/api/v1/music/recommendations/${encodeURIComponent(id)}/feedback`, { action }),
    musicRecommendationPreview: (id) =>
      get(`/api/v1/music/recommendations/${encodeURIComponent(id)}/preview`),
    musicRecommendationPreviewSearch: (id) =>
      post(`/api/v1/music/recommendations/${encodeURIComponent(id)}/preview/search`),
    musicRecommendationPreviewSelect: (id, result) =>
      post(`/api/v1/music/recommendations/${encodeURIComponent(id)}/preview/select`, { result }),

    // YouTube
    ytDownload:    (url, title, subfolder, jellyfin_rescan) =>
      post('/api/v1/youtube/download', { url, title, subfolder, jellyfin_rescan }),
    ytProfile: () => get('/api/v1/youtube/profile', { cache: 'no-store', timeoutMs: 10000 }),
    ytProfileChange: change => post('/api/v1/youtube/profile', change, { timeoutMs: 10000 }),
    ytAccount: () => get('/api/v1/youtube/account', { cache: 'no-store' }),
    ytConnect: () => post('/api/v1/youtube/account/connect', {}),
    ytDisconnect: () => del('/api/v1/youtube/account'),
    ytFeed: (refresh = false) => get('/api/v1/youtube/account/feed?channels_only=true' + (refresh ? '&refresh=true' : ''), { cache: 'no-store', timeoutMs: 45000 }),
    ytComments: (id) => get(`/api/v1/youtube/videos/${encodeURIComponent(id)}/comments`, { timeoutMs: 26000 }),
    ytSegments: id => get(`/api/v1/youtube/videos/${encodeURIComponent(id)}/segments`, { timeoutMs: 5000 }),
    ytPlay: (id, height = 1080, fresh = false, avoid = '', strict = false) => post(`/api/v1/youtube/playback/${encodeURIComponent(id)}?` + qs({ height, fresh, avoid, strict }), {}, { timeoutMs: 36000 }),
    ytStop: (token) => del(`/api/v1/youtube/playback/${encodeURIComponent(token)}`),
    ytDiscover: (topic, refresh = false) => get(`/api/v1/youtube/discover?${qs({ topic, refresh: refresh || undefined })}`, { timeoutMs: 30000 }),
    ytChannel: (id) => get(`/api/v1/youtube/channels/${encodeURIComponent(id)}`, { timeoutMs: 26000 }),
    ytChannelUploads: (id, page = 1, refresh = false, sort = 'latest') => {
      const params = qs({ page: page > 1 ? page : undefined, refresh: refresh || undefined, sort: sort === 'latest' ? undefined : sort });
      return get(`/api/v1/youtube/channels/${encodeURIComponent(id)}/uploads${params ? '?' + params : ''}`, { timeoutMs: 30000 });
    },
    ytRecommendationCandidates: (q) => get(`/api/v1/youtube/recommendation-candidates?${qs({ q, limit: 24 })}`, { timeoutMs: 26000 }),
    ytSearch: (q) => get(`/api/v1/youtube/search?${qs({ q })}`, { timeoutMs: 22000 }),
    ytQueue:       () => get('/api/v1/youtube/queue', { cache: 'no-store', timeoutMs: 10000 }),
    ytCheck:       (url) => get(`/api/v1/youtube/check?${qs({ url })}`),
    ytPlaylistInfo:(url) => post('/api/v1/youtube/playlist-info', { url }),
    ytFolders:     () => get('/api/v1/youtube/folders'),

    // Books
    booksSearch: (q, source, limit) =>
      cachedGet(`/api/v1/books/search?${qs({ q, source, limit })}`, { timeoutMs: 240000 }),
    oceanofpdfSession: () => get('/api/v1/books/oceanofpdf/session'),
    oceanofpdfSessionSet: (body) => invalidateAfter(post('/api/v1/books/oceanofpdf/session', body), '/api/v1/books/search'),
    oceanofpdfSessionClear: () => invalidateAfter(del('/api/v1/books/oceanofpdf/session'), '/api/v1/books/search'),
    oceanofpdfSessionTest: (q = 'dune') => post('/api/v1/books/oceanofpdf/session/test', { q }),
    bookRecommendations: (kind = 'books', refresh = false) =>
      refresh
        ? get(`/api/v1/books/recommendations?${qs({ kind, refresh })}`, { timeoutMs: 6000 })
        : cachedGet(`/api/v1/books/recommendations?${qs({ kind, cv: 2 })}`, { timeoutMs: 6000, cacheMs: 600000, staleMs: 86400000, persistent: true }),
    bookRecommendationSeeds: (kind = 'books', q, limit = 8) =>
      cachedGet(`/api/v1/books/recommendations/seeds?${qs({ kind, q, limit })}`, { timeoutMs: 8000, cacheMs: 120000 }),
    bookRecommendationsFromSeed: (kind = 'books', seed) =>
      post('/api/v1/books/recommendations/seed', { kind, seed }),
    bookRecommendationSignal: (body) => post('/api/v1/books/recommendations/signal', body),
    bookMetadata: (title = '', author = '', isbn = '') =>
      cachedGet(`/api/v1/books/metadata?${qs({ title, author, isbn })}`, { timeoutMs: 7000, cacheMs: 86400000 }),
    // Library covers are <img> sources, which cannot send the Authorization
    // header. Scope the short-lived preview cookie to the cover endpoint only
    // (same approach as music library covers); refreshed at most every 5 min.
    primeBookCoverAuth: () => {
      const t = token();
      const now = Date.now();
      const state = (globalThis.__pimediaBookCoverAuth ||= { at: 0, token: '' });
      if (!t || (state.at && now - state.at < 300000 && state.token === t)) return;
      state.at = now;
      state.token = t;
      document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/books`;
    },
    bookCoverTest: (title = '', author = '', isbn = '') =>
      get(`/api/v1/books/cover-test?${qs({ title, author, isbn })}`),
    booksLibraryMatch: (title, author = '') =>
      get(`/api/v1/books/library-match?${qs({ title, author })}`, { timeoutMs: 4000 }),
    bookLibraryRemove: (library_rel) => invalidateAfter(del(`/api/v1/books/library?${qs({ library_rel })}`), '/api/v1/books/recently-added'),
    booksDownload: (item) => invalidateAfter(post('/api/v1/books/download', item), '/api/v1/books/recently-added'),
    bookActivityRecord: (library_rel, title, action = 'device_download', target = 'This device') =>
      post('/api/v1/books/activity', { library_rel, title, action, target }),
    bookSendToKindle: (book, title, opts = {}) => post('/api/v1/books/send-to-kindle', {
      ...(typeof book === 'string' ? { path: book } : (book || {})), title, ...opts,
    }),
    bookSendToKobo: (path, title, opts = {}) => post('/api/v1/books/send-to-kobo', { path, title, ...opts }),
    bookSendToKoboFriend: (path, title, opts = {}) => post('/api/v1/books/send-to-kobo-friend', { path, title, ...opts }),

    // Manga / manhwa / webtoon tracking
    mangaSources: () => cachedGet('/api/v1/manga/sources', { cacheMs: 3600000, staleMs: 86400000, persistent: true }),
    mangaSourcesSave: (sources) => post('/api/v1/manga/sources', { sources }),
    mangaSearch: (q, sources = '', limit = 24) =>
      cachedGet(`/api/v1/manga/search?${qs({ q, sources, limit })}`, { timeoutMs: 14000, cacheMs: 60000 }),
    mangaSeries: (source, sourceId, refresh = false) =>
      get(`/api/v1/manga/series/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}?${qs({ refresh })}`, { timeoutMs: 45000 }),
    mangaChapters: (source, sourceId, refresh = false, limit = 200) =>
      get(`/api/v1/manga/series/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}/chapters?${qs({ refresh, limit })}`, { timeoutMs: 45000 }),
    mangaSeriesSources: (source, sourceId, title = '', refresh = false) =>
      get(`/api/v1/manga/series/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}/sources?${qs({ title, refresh })}`, { timeoutMs: 30000 }),
    mangaChapterPages: (source, chapterId, data_saver = true) =>
      get(`/api/v1/manga/chapters/${encodeURIComponent(source)}/${encodeURIComponent(chapterId)}/pages?${qs({ data_saver })}`, { timeoutMs: 45000 }),
    mangaLibrary: (fresh = false) => cachedGet('/api/v1/manga/library', { fresh, cacheMs: 30000, staleMs: 3600000, persistent: true }),
    mangaHistory: (limit = 30) => get(`/api/v1/manga/history?${qs({ limit })}`),
    mangaHistoryDuplicates: () => get('/api/v1/manga/history/duplicates'),
    mangaHistoryCompact: () => post('/api/v1/manga/history/compact'),
    mangaRecordHistory: (series, chapter, page_index = 0) => invalidateAfter(post('/api/v1/manga/history', { series, chapter, page_index }), '/api/v1/manga/library'),
    mangaReaderReport: (body) => post('/api/v1/manga/reader-reports', body),
    mangaRecommendations: (limit = 16, q = '', sources = '') =>
      cachedGet(`/api/v1/manga/recommendations?${qs({ limit, q, sources, cv: 3 })}`, { timeoutMs: 6000, cacheMs: 1200000, staleMs: 86400000, persistent: true }),
    // lib only varies the browser cache key, so following a new series
    // brings fresh "Because you read" rows instead of a cached copy.
    mangaDiscover: (refresh = false, lib = '') =>
      refresh
        ? get(`/api/v1/manga/discover?${qs({ refresh: 1 })}`, { timeoutMs: 20000 })
        : cachedGet(`/api/v1/manga/discover?${qs({ cv: 2, lib })}`, { timeoutMs: 20000, cacheMs: 1800000, staleMs: 86400000, persistent: true }),
    mangaRecommendationSeeds: (q, limit = 8, sources = '') =>
      cachedGet(`/api/v1/manga/recommendations/seeds?${qs({ q, limit, sources })}`, { timeoutMs: 9000, cacheMs: 120000 }),
    mangaFollow: (item) => invalidateAfter(post('/api/v1/manga/library', item), '/api/v1/manga/library'),
    mangaUnfollow: (libraryId) => invalidateAfter(del(`/api/v1/manga/library/${encodeURIComponent(libraryId)}`), '/api/v1/manga/library'),
    mangaProgress: (libraryId, body) => invalidateAfter(req('PATCH', `/api/v1/manga/library/${encodeURIComponent(libraryId)}`, body), '/api/v1/manga/library'),
    mangaCheckItem: (libraryId) => post(`/api/v1/manga/library/${encodeURIComponent(libraryId)}/check`),
    mangaCheckUpdates: () => post('/api/v1/manga/check-updates'),

    // Activity / dashboard
    // Home paints the last saved dashboard at once, then replaces it.
    activityDashboard: () => getAndSave('/api/v1/activity/dashboard', { timeoutMs: 6000 }),
    savedActivityDashboard: () => savedValue('/api/v1/activity/dashboard'),
    activitySummary: () => get('/api/v1/activity/summary'),
    activityHomePreferences: () => get('/api/v1/activity/home-preferences', { timeoutMs: 4000 }),
    activityHomePreferencesSave: (body) => post('/api/v1/activity/home-preferences', body),
    activityTimeline: (limit = 80) => get(`/api/v1/activity/timeline?${qs({ limit })}`),
    activityAlerts: () => get('/api/v1/activity/alerts'),
    activityServiceCards: () => getAndSave('/api/v1/activity/service-cards'),
    savedActivityServiceCards: () => savedValue('/api/v1/activity/service-cards'),
    activityNeedsReview: () => get('/api/v1/activity/needs-review'),
    activityDismissAttention: (id) => post('/api/v1/activity/attention/dismiss', { id }),
    activityNotifications: (limit = 60) => get(`/api/v1/activity/notifications?${qs({ limit })}`),
    activityCleanupSuggestions: () => get('/api/v1/activity/cleanup-suggestions'),
    activityStuckItems: () => get('/api/v1/activity/stuck'),
    activityRequestList: (include_done = true) => get(`/api/v1/activity/requests?${qs({ include_done })}`),
    activityRequestSummary: () => get('/api/v1/activity/requests/summary'),
    activityRequestCreate: (body) => post('/api/v1/activity/requests', body),
    activityRequestStatus: (id, status, body = {}) => post(`/api/v1/activity/requests/${encodeURIComponent(id)}/status`, { ...body, status }),
    activityRequestAction: (id, action) => post(`/api/v1/activity/requests/${encodeURIComponent(id)}/action`, { action }),
    activityAudit: (limit = 120) => get(`/api/v1/activity/audit?${qs({ limit })}`),
    recommendationPreferences: () => get('/api/v1/activity/recommendation-preferences'),
    recommendationPreferencesSave: (body) => post('/api/v1/activity/recommendation-preferences', body),
    notificationPreferences: () => get('/api/v1/activity/notification-preferences'),
    notificationPreferencesSave: (body) => post('/api/v1/activity/notification-preferences', body),
    automationSchedules: () => get('/api/v1/activity/schedules'),
    automationSchedulesSave: (body) => post('/api/v1/activity/schedules', body),
    activityMaintenanceRun: (action) => post('/api/v1/activity/maintenance/run', { action }),
    settingsExport: () => get('/api/v1/activity/export'),
    settingsRestorePreview: (payload) => post('/api/v1/activity/restore/preview', payload),
    settingsRestoreApply: (payload) => post('/api/v1/activity/restore/apply', payload),

    // Admin
    adminEnv: () => get('/api/v1/admin/env'),
    adminEnvReveal: (key) => get(`/api/v1/admin/env/${encodeURIComponent(key)}/reveal`),
    adminEnvSave: (values) => put('/api/v1/admin/env', { values }),
    adminEnvRestart: () => post('/api/v1/admin/env/restart', {}),
    adminUsers: () => get('/api/v1/admin/users'),
    adminUserCreate: (body) => post('/api/v1/admin/users', body),
    adminWorkoutSync: () => post('/api/v1/admin/users/workout/sync', {}),
    adminUserPassword: (username, password) => post(`/api/v1/admin/users/${encodeURIComponent(username)}/password`, { password }),
    adminUserEnabled: (username, enabled) => post(`/api/v1/admin/users/${encodeURIComponent(username)}/enabled`, { enabled }),
    adminUserPreferences: (username, prefs) => post(`/api/v1/admin/users/${encodeURIComponent(username)}/preferences`, prefs),
    adminUserDelete: (username, confirm) => del(`/api/v1/admin/users/${encodeURIComponent(username)}`, { confirm }),

    // Services
    health:                () => fetch('/health').then(r => r.json()),
    servicesHealth:        () => get('/api/services/health'),
    servicesSetupInfo:     () => get('/api/services/setup-info'),
    servicesStorage:       () => get('/api/services/storage'),
    storageCategories:        () => get('/api/services/storage/categories'),
    storageCategoriesRefresh: () => get('/api/services/storage/categories?refresh=true'),
    // Watch: the user's Jellyfin library and in-app playback
    watchArtCookie:   () => {
      const t = token();
      if (t) document.cookie = `hl_image_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/watch/img`;
    },
    watchHome:        (fresh = false) => cachedGet('/api/v1/watch/home', { fresh, cacheMs: 30000, staleMs: 86400000, persistent: true }),
    watchResume:      () => get('/api/v1/watch/resume', { timeoutMs: 4500 }),
    watchLibrary:     (opts = {}) => get('/api/v1/watch/library?' + qs(opts)),
    watchSeriesRevision: () => get('/api/v1/watch/series-revision'),
    watchItem:        (id, season = '') => get(`/api/v1/watch/items/${encodeURIComponent(id)}` + (season ? '?' + qs({ season }) : '')),
    watchSeriesMatches: (id, name, year) => post(`/api/v1/watch/items/${encodeURIComponent(id)}/series-matches`, { name, year }, { timeoutMs: 40000 }),
    watchReidentify:  (id, choice) => post(`/api/v1/watch/items/${encodeURIComponent(id)}/reidentify`, { choice }, { timeoutMs: 125000 }),
    watchDeleteSeries: (id) => del(`/api/v1/watch/items/${encodeURIComponent(id)}/series`, null, { timeoutMs: 65000 }),
    watchChanged,
    watchOfflineSource: (id) => get(`/api/v1/watch/items/${encodeURIComponent(id)}/offline-source`),
    watchTogetherRooms: () => get('/api/v1/watch-together', { cache: 'no-store' }),
    watchTogetherClock: () => get('/api/v1/watch-together/clock', { cache: 'no-store', timeoutMs: 10000 }),
    watchTogetherReadiness: (id, body) => post(`/api/v1/watch-together/${encodeURIComponent(id)}/readiness`, body, { timeoutMs: 8000 }),
    watchTogetherRemove: (id, member) => del(`/api/v1/watch-together/${encodeURIComponent(id)}/members/${encodeURIComponent(member)}`),
    watchTogetherCreate: media => post('/api/v1/watch-together', media),
    watchTogetherJoin: id => post(`/api/v1/watch-together/${encodeURIComponent(id)}/join`, {}),
    watchTogetherState: (id, after = -1) => get(`/api/v1/watch-together/${encodeURIComponent(id)}?after=${after}`, { cache: 'no-store', timeoutMs: 26000 }),
    watchTogetherPlayback: (id, body) => post(`/api/v1/watch-together/${encodeURIComponent(id)}/playback`, body),
    watchTogetherSelect: (id, body) => post(`/api/v1/watch-together/${encodeURIComponent(id)}/media`, body),
    watchTogetherLeave: id => del(`/api/v1/watch-together/${encodeURIComponent(id)}`),
    watchPlay:        (id, body = {}) => post(`/api/v1/watch/items/${encodeURIComponent(id)}/play`, body, { timeoutMs: 30000 }),
    watchPlaybackPreferences: () => get('/api/v1/watch/playback-preferences', { cache: 'no-store', timeoutMs: 3000 }),
    watchSavePlaybackPreferences: (changes) => req('PATCH', '/api/v1/watch/playback-preferences', changes, { timeoutMs: 5000 }),
    watchRememberSubtitle: (series, subtitle, streamToken, index) => post(
      `/api/v1/watch/series/${encodeURIComponent(series)}/subtitle-preference`,
      { subtitle, stream_token: streamToken, subtitle_index: index },
    ),
    watchProgress:    (body) => post('/api/v1/watch/progress', body, {
      timeoutMs: 8000, keepalive: ['checkpoint', 'stop', 'advance', 'ended'].includes(body.event),
    }),
    watchFetchSubtitles: (token, language) => post(`/api/v1/watch/stream/${encodeURIComponent(token)}/subtitles/fetch`, { language }, { timeoutMs: 90000 }),
    watchFavorite:    (id, favorite) => invalidateAfter(post(`/api/v1/watch/items/${encodeURIComponent(id)}/favorite`, { favorite }), '/api/v1/watch/home'),
    watchPlayed:      (id, played) => post(`/api/v1/watch/items/${encodeURIComponent(id)}/played`, { played }).then(result => {
      watchChanged({ id, action: 'played' });
      return result;
    }),
    jellyfinRecentlyAdded: () => cachedGet('/api/v1/jellyfin/recently-added', { cacheMs: 60000, staleMs: 3600000, persistent: true }),
    jellyfinNowPlaying:    () => get('/api/v1/jellyfin/now-playing', { timeoutMs: 2500 }),
    jellyfinRefresh:       () => post('/api/v1/jellyfin/refresh'),
    jellyfinCheckTitles:   (titles = []) => post('/api/v1/jellyfin/check-titles', { titles }),
    jellyfinLibraryStatus: () => get('/api/v1/jellyfin/library-status'),
    naviRecentlyAdded:     () => get('/api/v1/navidrome/recently-added'),
    naviOfflineCheck:      ids => post('/api/v1/navidrome/offline/check', { ids }),
    naviSongs:             (limit = 1000, refresh = false) => {
      const path = '/api/v1/navidrome/songs?' + qs({ limit, refresh });
      return !refresh && Number(limit) <= 240
        ? cachedGet(path, { priority: 'high', cacheMs: 900000, staleMs: 86400000, persistent: true }).then(musicLibraryVisible)
        : get(path, { priority: 'high' }).then(musicLibraryVisible);
    },
    naviPlaylistSummary:   () => get('/api/v1/navidrome/playlists/summary', { priority: 'high' }),
    naviSearch: (q, fresh = false) => cachedGet('/api/v1/navidrome/search?' + qs({ q: String(q || '').slice(0, 280) }), { cacheMs: 20000, fresh }),
    naviPlaylists:         () => get('/api/v1/navidrome/playlists', { priority: 'high' }),
    naviPlaylist:          (id) => get(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`),
    naviPlaylistSaveToLibrary: (id) => post(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}/save-to-library`, {}),
    naviSongFavorite:      (id, favorite) => post(`/api/v1/navidrome/tracks/${encodeURIComponent(id)}/favorite`, { favorite }),
    jamResume:             () => get('/api/v1/music/jams/resume', { cache: 'no-store', timeoutMs: 10000 }),
    jamList:               () => get('/api/v1/music/jams', { cache: 'no-store', timeoutMs: 10000 }),
    jamAdmissions:         (id, locked) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/admissions`, { locked }),
    jamRemoveMember:       (id, memberId) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/remove-member`, { memberId }),
    jamCreate:             (options = {}) => post('/api/v1/music/jams', options),
    jamJoin:               (id, invite) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/join`, { invite }),
    jamGet:                (id) => get(`/api/v1/music/jams/${encodeURIComponent(id)}`, { cache: 'no-store', timeoutMs: 10000 }),
    jamListen:             (id, deviceId, label, activate = true) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/listen`, { deviceId, label, activate }),
    jamListenerState:      (id, deviceId, report) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/listener-state`, { deviceId, ...report }),
    jamOutput:             (id, deviceId) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/output`, { deviceId }),
    jamListenerMode:       (id, deviceId, multiDevice) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/listener-mode`, { deviceId, multiDevice }),
    jamLeave:              (id) => del(`/api/v1/music/jams/${encodeURIComponent(id)}`),
    jamSettings:           (id, allowGuestControls) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/settings`, { allowGuestControls }),
    jamAdd:                (id, song) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/tracks`, song),
    jamQueue:              (id, action, entryId, index = 0) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/queue`, { action, entryId, index }),
    jamPlayback:           (id, entryId, playing, position, condition = {}) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/playback`, { entryId, playing, position, ...condition }),
    jamPlaybackOption:     (id, option, enabled) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/playback-option`, { option, enabled }),
    jamAdvance:            (id, entryId, deviceId, fadeTo = '') => post(`/api/v1/music/jams/${encodeURIComponent(id)}/advance`, { entryId, deviceId, fadeTo }),
    jamRefresh:            (id) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/refresh`, {}),
    jamRecommendations:    (id) => get(`/api/v1/music/jams/${encodeURIComponent(id)}/recommendations`, { timeoutMs: 45000 }),
    jamAcquire:            (id, entryId) => post(`/api/v1/music/jams/${encodeURIComponent(id)}/acquire/${encodeURIComponent(entryId)}`, {}),
    jamStreamUrl:          (id, entryId) => {
      const t = token();
      if (t) document.cookie = `hl_jam_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/jams`;
      return `/api/v1/music/jams/${encodeURIComponent(id)}/stream/${encodeURIComponent(entryId)}`;
    },
    jamLyrics:             (id, entryId, fresh = false) => cachedGet(`/api/v1/music/jams/${encodeURIComponent(id)}/lyrics/${encodeURIComponent(entryId)}`, { fresh, timeoutMs: 9000, cacheMs: 3600000 }),
    jamCoverUrl:           (id, entryId, large = false) => {
      const t = token();
      if (t) document.cookie = `hl_jam_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/jams`;
      return `/api/v1/music/jams/${encodeURIComponent(id)}/cover/${encodeURIComponent(entryId)}${large ? "?large=true" : ""}`;
    },
    naviPlaylistCreate:    (name) => post('/api/v1/navidrome/playlists', { name }),
    naviPlaylistUpdate:    (id, body) => post(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`, body),
    naviPlaylistDelete:    (id) => del(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`),
    // Downloads page row art (posters, album covers, video thumbnails).
    // <img> can't send the Authorization header, so sign in with a cookie
    // scoped to this endpoint (and /books, which book rows redirect to).
    downloadCoverUrl:      (params = {}) => {
      const t = token();
      const state = (globalThis.__pimediaDlCoverAuth ||= { at: 0, token: '' });
      const now = Date.now();
      if (t && !(state.at && now - state.at < 300000 && state.token === t)) {
        state.at = now;
        state.token = t;
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/downloads`;
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/books`;
      }
      const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ''));
      if (clean.kind === 'torrent') clean.r = 2;
      return '/api/v1/downloads/cover?' + qs(clean);
    },
    retryDownloadCover,
    naviCoverUrl:          (id, playlist) => {
      refreshImageCookie();
      // ?r= changes when the server starts returning different art for the
      // same id (2 = catalogue album art), so week-old browser copies are dropped.
      return `/api/v1/navidrome/cover/${encodeURIComponent(id || '')}?` + qs(playlist ? { r: 3, playlist } : { r: 3 });
    },
    // Large (1000-1200px) album art for the expanded player, looked up on
    // iTunes/Deezer by the server and cached. 404 when nothing matches, so use
    // it as the top layer over the normal cover.
    musicSongTitle: (value) => {
      let title = String(value || '');
      const brackets = /\([^()[\]]*\)|\[[^()[\]]*\]/g;
      let previous;
      do {
        previous = title;
        title = title.replace(brackets, ' ');
      } while (title !== previous);
      return title.replace(/\s+/g, ' ').trim();
    },
    musicAlbumName: (value) => {
      const name = typeof value === 'string' ? value.trim() : '';
      return /^\[unknown album\]$/i.test(name) ? '' : name;
    },
    naviHiresCoverUrl:     (item = {}, size = 'large') => {
      const t = token();
      if (t) {
        document.cookie = `hl_image_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/navidrome/cover`;
      }
      return '/api/v1/navidrome/cover/_hd?' + qs({ artist: item.artist || '', title: item.title || '', album: item.album || '', id: item.coverArt || '', ...(size === 'small' ? { size: 'small', r: 3 } : {}) });
    },
    // <audio> can't send the Authorization header, so streams sign in with a
    // path-scoped cookie. It used to be set only when a queue was built and
    // expired after an hour, so later songs in a long queue got 401s and the
    // player skipped through them and stopped. The player now calls this
    // before every track and on a failed load.
    refreshStreamCookies: () => {
      const t = token();
      if (!t) return;
      for (const path of ['/api/v1/navidrome/tracks', '/api/v1/music']) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=${path}`;
      }
    },
    naviTrackStreamUrl:    (id, playlist) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/navidrome/tracks`;
      }
      return `/api/v1/navidrome/tracks/${encodeURIComponent(id || '')}/stream` + (playlist ? '?' + qs({ playlist }) : '');
    },
    naviSimilar:           (id, limit = 20, exclude = [], seed = {}) => get(`/api/v1/navidrome/similar/${encodeURIComponent(id || '_')}?` + qs({ limit, exclude: (exclude || []).slice(0, 200).join(','), title: seed?.title || '', artist: seed?.artist || '', album: seed?.album || '' }), { timeoutMs: 20000 }),
    musicRadio:            (seed = {}, mode = 'mix', exclude = [], limit = 12) => get('/api/v1/music/radio?' + qs({ id: seed?.id || '_', title: seed?.title || '', artist: seed?.artist || '', album: seed?.album || '', mode, limit, exclude: (exclude || []).slice(0, 200).join(',') }), { timeoutMs: 45000 }),
    naviNowPlaying:        () => get('/api/v1/navidrome/now-playing', { timeoutMs: 2500 }),
    naviRefresh:           () => post('/api/v1/navidrome/refresh'),
    audiobookshelfRefresh: () => post('/api/v1/audiobookshelf/refresh'),
    audiobookshelfLibraries: () => get('/api/v1/audiobookshelf/libraries'),
    booksRecentlyAdded:    () => cachedGet('/api/v1/books/recently-added', { cacheMs: 60000, staleMs: 3600000, persistent: true }),
    audiobooksRecentlyAdded: () => cachedGet('/api/v1/audiobooks/recently-added', { cacheMs: 60000, staleMs: 3600000, persistent: true }),
    audiobooksLibrary:     (fresh = false) => cachedGet('/api/v1/audiobooks/library', { fresh, cacheMs: 60000, staleMs: 3600000, persistent: true }),
    audiobookChapters:     (id) => get(`/api/v1/books/audiobook-chapters?${qs({ id })}`, { timeoutMs: 60000 }),
    audiobookStreamUrl:    (path) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/audiobooks`;
      }
      return `/api/v1/audiobooks/stream?${qs({ path })}`;
    },
  };
})();
