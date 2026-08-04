const API = (() => {
  function token() { return localStorage.getItem('hl_token') || ''; }
  const _cache = new Map();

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
    console.info('[PiMedia API]', event, safe);
  }

  function normalizeError(status, statusText, data) {
    const detail = (typeof data?.detail === 'string' ? data.detail : null) || statusText || 'Request failed';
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
          ? 'Login timed out. Check that PiMedia and Jellyfin are reachable from this network.'
          : 'Request timed out. PiMedia or the upstream provider took too long to respond.';
        throw Object.assign(new Error(message), { code: 'TIMEOUT', cause: e });
      }
      throw Object.assign(new Error('Network error. Check your connection to PiMedia.'), { code: 'NETWORK_ERROR', cause: e });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
    debugLog('response', { path, method, status: res.status, ms: Math.round((performance.now?.() || Date.now()) - started) });
    if (res.status === 401) {
      if (!window.PiMediaAuthInvalid) {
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
      return await res.json();
    } catch (e) {
      throw Object.assign(new Error('Invalid response from PiMedia.'), { code: 'INVALID_RESPONSE', cause: e });
    }
  }

  const get  = (p, options) => req('GET', p, undefined, options);
  async function cachedGet(p, options = {}) {
    const cacheMs = Number(options.cacheMs || 0);
    const key = p;
    if (cacheMs > 0) {
      const hit = _cache.get(key);
      if (hit && Date.now() - hit.ts < cacheMs) return hit.value;
    }
    const value = await get(p, options);
    if (cacheMs > 0) {
      _cache.set(key, { ts: Date.now(), value });
      if (_cache.size > 180) {
        const first = _cache.keys().next().value;
        if (first) _cache.delete(first);
      }
    }
    return value;
  }
  const post = (p, b, options) => req('POST', p, b, options);
  const del  = (p, b) => req('DELETE', p, b);
  const qs   = (o)    => new URLSearchParams(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();

  return {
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
    torrentSources:  ()                          => get('/api/v1/torrents/sources'),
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
      get(`/api/v1/torrents/recommendations?${qs({ refresh })}`, { timeoutMs: 15000 }),
    torrentRecommendationSeeds: (q, limit = 8)   =>
      cachedGet(`/api/v1/torrents/recommendations/seeds?${qs({ q, limit })}`, { timeoutMs: 8000, cacheMs: 120000 }),
    torrentRecommendationsFromSeed: (seed)       =>
      post('/api/v1/torrents/recommendations/seed', { seed }),
    torrentMediaDetails: (mediaType, tmdbId)     =>
      get(`/api/v1/torrents/media-details/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbId)}`),
    torrentMediaSeasonDetails: (mediaType, tmdbId, season) =>
      get(`/api/v1/torrents/media-details/${encodeURIComponent(mediaType)}/${encodeURIComponent(tmdbId)}/season/${encodeURIComponent(season)}`),
    torrentDownload: (magnet, title, category, opts = {}) =>
      post('/api/v1/torrents/download', { magnet, title, category, ...opts }),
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
    filesBrowserVideoStatus: (path, root) => post('/api/v1/files/browser-video-status', { path, root }),
    filesBrowserVideoActive: () => get('/api/v1/files/browser-video-active'),
    filesBrowserVideoCancel: (path, root) => post('/api/v1/files/browser-video-cancel', { path, root }),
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

    // Music
    musicProviders: ()              => get('/api/v1/music/providers'),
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
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music`;
      }
      return `/api/v1/music/preview-stream?${qs({ url })}`;
    },
    musicRequest: (url, custom_title, provider, extra = {}) =>
      post('/api/v1/music/request', { url, custom_title, provider, ...extra }),
    musicPreviewUrl: (id) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/music/preview`;
      }
      return `/api/v1/music/preview/${encodeURIComponent(id)}`;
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
    musicCancel:  (id)              => post('/api/v1/music/queue/cancel', { request_id: id }),
    musicRestore: (id)              => post('/api/v1/music/queue/restore', { request_id: id }),
    musicRetry:   (id)              => post('/api/v1/music/retry', { request_id: id }),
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
    musicRecommendations: ()        => get('/api/v1/music/recommendations', { timeoutMs: 10000 }),
    musicRecommendationsRefresh: () => post('/api/v1/music/recommendations/refresh'),
    musicRecommendationSeeds: (q, limit = 8) =>
      cachedGet('/api/v1/music/recommendations/seeds?' + qs({ q, limit }), { timeoutMs: 7000, cacheMs: 120000 }),
    musicRecommendationsFromSeed: (seed, refresh = false) =>
      post('/api/v1/music/recommendations/seed', { seed, refresh }),
    musicRecommendationsFromPlaylist: (playlistId, refresh = false) =>
      get(`/api/v1/music/recommendations/playlist/${encodeURIComponent(playlistId)}?refresh=${refresh ? 'true' : 'false'}`, { timeoutMs: 15000 }),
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
    ytQueue:       () => get('/api/v1/youtube/queue', { cache: 'no-store', timeoutMs: 10000 }),
    ytCheck:       (url) => get(`/api/v1/youtube/check?${qs({ url })}`),
    ytPlaylistInfo:(url) => post('/api/v1/youtube/playlist-info', { url }),
    ytFolders:     () => get('/api/v1/youtube/folders'),

    // Books
    booksSearch: (q, source, limit) =>
      cachedGet(`/api/v1/books/search?${qs({ q, source, limit })}`, { timeoutMs: 12000, cacheMs: 45000 }),
    oceanofpdfSession: () => get('/api/v1/books/oceanofpdf/session'),
    oceanofpdfSessionSet: (body) => post('/api/v1/books/oceanofpdf/session', body),
    oceanofpdfSessionClear: () => del('/api/v1/books/oceanofpdf/session'),
    oceanofpdfSessionTest: (q = 'dune') => post('/api/v1/books/oceanofpdf/session/test', { q }),
    bookRecommendations: (kind = 'books', refresh = false) =>
      get(`/api/v1/books/recommendations?${qs({ kind, refresh })}`, { timeoutMs: 6000 }),
    bookRecommendationSeeds: (kind = 'books', q, limit = 8) =>
      cachedGet(`/api/v1/books/recommendations/seeds?${qs({ kind, q, limit })}`, { timeoutMs: 8000, cacheMs: 120000 }),
    bookRecommendationsFromSeed: (kind = 'books', seed) =>
      post('/api/v1/books/recommendations/seed', { kind, seed }),
    bookRecommendationSignal: (body) => post('/api/v1/books/recommendations/signal', body),
    bookMetadata: (title = '', author = '', isbn = '') =>
      cachedGet(`/api/v1/books/metadata?${qs({ title, author, isbn })}`, { timeoutMs: 7000, cacheMs: 86400000 }),
    bookCoverTest: (title = '', author = '', isbn = '') =>
      get(`/api/v1/books/cover-test?${qs({ title, author, isbn })}`),
    booksLibraryMatch: (title, author = '') =>
      get(`/api/v1/books/library-match?${qs({ title, author })}`, { timeoutMs: 4000 }),
    bookLibraryRemove: (library_rel) => del(`/api/v1/books/library?${qs({ library_rel })}`),
    booksDownload: (item) => post('/api/v1/books/download', item),
    bookActivityRecord: (library_rel, title, action = 'device_download', target = 'This device') =>
      post('/api/v1/books/activity', { library_rel, title, action, target }),
    bookSendToKindle: (book, title, opts = {}) => post('/api/v1/books/send-to-kindle', {
      ...(typeof book === 'string' ? { path: book } : (book || {})), title, ...opts,
    }),
    bookSendToKobo: (path, title, opts = {}) => post('/api/v1/books/send-to-kobo', { path, title, ...opts }),
    bookSendToKoboFriend: (path, title, opts = {}) => post('/api/v1/books/send-to-kobo-friend', { path, title, ...opts }),

    // Manga / manhwa / webtoon tracking
    mangaSources: () => get('/api/v1/manga/sources'),
    mangaSourcesSave: (sources) => post('/api/v1/manga/sources', { sources }),
    mangaSearch: (q, sources = '', limit = 24) =>
      cachedGet(`/api/v1/manga/search?${qs({ q, sources, limit })}`, { timeoutMs: 14000, cacheMs: 60000 }),
    mangaSeries: (source, sourceId, refresh = false) =>
      get(`/api/v1/manga/series/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}?${qs({ refresh })}`, { timeoutMs: 45000 }),
    mangaChapters: (source, sourceId, refresh = false, limit = 200) =>
      get(`/api/v1/manga/series/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}/chapters?${qs({ refresh, limit })}`, { timeoutMs: 45000 }),
    mangaChapterPages: (source, chapterId, data_saver = true) =>
      get(`/api/v1/manga/chapters/${encodeURIComponent(source)}/${encodeURIComponent(chapterId)}/pages?${qs({ data_saver })}`, { timeoutMs: 45000 }),
    mangaLibrary: () => get('/api/v1/manga/library'),
    mangaHistory: (limit = 30) => get(`/api/v1/manga/history?${qs({ limit })}`),
    mangaHistoryDuplicates: () => get('/api/v1/manga/history/duplicates'),
    mangaHistoryCompact: () => post('/api/v1/manga/history/compact'),
    mangaRecordHistory: (series, chapter, page_index = 0) => post('/api/v1/manga/history', { series, chapter, page_index }),
    mangaReaderReport: (body) => post('/api/v1/manga/reader-reports', body),
    mangaRecommendations: (limit = 16, q = '', sources = '') =>
      get(`/api/v1/manga/recommendations?${qs({ limit, q, sources })}`, { timeoutMs: 6000 }),
    mangaRecommendationSeeds: (q, limit = 8, sources = '') =>
      cachedGet(`/api/v1/manga/recommendations/seeds?${qs({ q, limit, sources })}`, { timeoutMs: 9000, cacheMs: 120000 }),
    mangaFollow: (item) => post('/api/v1/manga/library', item),
    mangaUnfollow: (libraryId) => del(`/api/v1/manga/library/${encodeURIComponent(libraryId)}`),
    mangaProgress: (libraryId, body) => req('PATCH', `/api/v1/manga/library/${encodeURIComponent(libraryId)}`, body),
    mangaCheckItem: (libraryId) => post(`/api/v1/manga/library/${encodeURIComponent(libraryId)}/check`),
    mangaCheckUpdates: () => post('/api/v1/manga/check-updates'),

    // Activity / dashboard
    activityDashboard: () => get('/api/v1/activity/dashboard', { timeoutMs: 6000 }),
    activitySummary: () => get('/api/v1/activity/summary'),
    activityHomePreferences: () => get('/api/v1/activity/home-preferences', { timeoutMs: 4000 }),
    activityHomePreferencesSave: (body) => post('/api/v1/activity/home-preferences', body),
    activityTimeline: (limit = 80) => get(`/api/v1/activity/timeline?${qs({ limit })}`),
    activityAlerts: () => get('/api/v1/activity/alerts'),
    activityServiceCards: () => get('/api/v1/activity/service-cards'),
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
    jellyfinRecentlyAdded: () => get('/api/v1/jellyfin/recently-added'),
    jellyfinNowPlaying:    () => get('/api/v1/jellyfin/now-playing', { timeoutMs: 2500 }),
    jellyfinRefresh:       () => post('/api/v1/jellyfin/refresh'),
    jellyfinCheckTitles:   (titles = []) => post('/api/v1/jellyfin/check-titles', { titles }),
    jellyfinLibraryStatus: () => get('/api/v1/jellyfin/library-status'),
    naviRecentlyAdded:     () => get('/api/v1/navidrome/recently-added'),
    naviSongs:             (limit = 1000, refresh = false) => get('/api/v1/navidrome/songs?' + qs({ limit, refresh }), { priority: 'high' }),
    naviPlaylistSummary:   () => get('/api/v1/navidrome/playlists/summary', { priority: 'high' }),
    naviPlaylists:         () => get('/api/v1/navidrome/playlists', { priority: 'high' }),
    naviPlaylist:          (id) => get(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`),
    naviPlaylistCreate:    (name) => post('/api/v1/navidrome/playlists', { name }),
    naviPlaylistUpdate:    (id, body) => post(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`, body),
    naviPlaylistDelete:    (id) => del(`/api/v1/navidrome/playlists/${encodeURIComponent(id)}`),
    naviCoverUrl:          (id) => {
      const t = token();
      if (t) {
        document.cookie = `hl_image_token=${encodeURIComponent(t)}; Max-Age=86400; SameSite=Lax; Path=/api/v1/navidrome/cover`;
      }
      return `/api/v1/navidrome/cover/${encodeURIComponent(id || '')}`;
    },
    naviTrackStreamUrl:    (id) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/navidrome/tracks`;
      }
      return `/api/v1/navidrome/tracks/${encodeURIComponent(id || '')}/stream`;
    },
    naviNowPlaying:        () => get('/api/v1/navidrome/now-playing', { timeoutMs: 2500 }),
    naviRefresh:           () => post('/api/v1/navidrome/refresh'),
    audiobookshelfRefresh: () => post('/api/v1/audiobookshelf/refresh'),
    audiobookshelfLibraries: () => get('/api/v1/audiobookshelf/libraries'),
    booksRecentlyAdded:    () => get('/api/v1/books/recently-added'),
    audiobooksRecentlyAdded: () => get('/api/v1/audiobooks/recently-added'),
    audiobooksLibrary:     () => get('/api/v1/audiobooks/library'),
    audiobookStreamUrl:    (path) => {
      const t = token();
      if (t) {
        document.cookie = `hl_preview_token=${encodeURIComponent(t)}; Max-Age=3600; SameSite=Lax; Path=/api/v1/audiobooks`;
      }
      return `/api/v1/audiobooks/stream?${qs({ path })}`;
    },
  };
})();
