const API = (() => {
  function token() { return localStorage.getItem('hl_token') || ''; }

  async function req(method, path, body) {
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token()}` },
    };
    if (body !== undefined) opts.body = JSON.stringify(body);
    const res = await fetch(path, opts);
    if (res.status === 401) {
      Alpine.store('app').logout();
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    }
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      const msg = (typeof data.detail === 'string' ? data.detail : null) || res.statusText;
      throw Object.assign(new Error(msg), { status: res.status, data });
    }
    return res.json();
  }

  const get  = (p)    => req('GET', p);
  const post = (p, b) => req('POST', p, b);
  const del  = (p, b) => req('DELETE', p, b);
  const qs   = (o)    => new URLSearchParams(
    Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
  ).toString();

  return {
    // Auth
    login:      (username, password) => post('/api/v1/auth/login', { username, password }),
    me:         ()                   => get('/api/v1/auth/me'),
    logout:     ()                   => post('/api/v1/auth/logout'),
    navLinkGet: ()                     => get('/api/v1/auth/navidrome/status'),
    navLinkSet: (username, password)   => post('/api/v1/auth/navidrome/link', { username, password }),
    navLinkDel: ()                     => del('/api/v1/auth/navidrome/link'),
    kindleLinkGet: ()                  => get('/api/v1/auth/kindle/status'),
    kindleLinkSet: (kindle_email)      => post('/api/v1/auth/kindle/link', { kindle_email }),
    kindleLinkDel: (kindle_email = '') => del('/api/v1/auth/kindle/link', kindle_email ? { kindle_email } : undefined),

    // Torrents
    torrentSources:  ()                          => get('/api/v1/torrents/sources'),
    torrentSearch:   (q, source, category, page) =>
      get(`/api/v1/torrents/search?${qs({ q, source, category, page })}`),
    torrentTrending: (source, category)          =>
      get(`/api/v1/torrents/trending?${qs({ source, category })}`),
    torrentTop:      (source, category)          =>
      get(`/api/v1/torrents/top?${qs({ source, category })}`),
    torrentDownload: (magnet, title, category, opts = {}) =>
      post('/api/v1/torrents/download', { magnet, title, category, ...opts }),
    torrentQueue:    ()     => get('/api/v1/torrents/queue'),
    torrentCancel:   (id)   => post(`/api/v1/torrents/queue/${id}/cancel`),
    torrentRetry:    (id)   => post(`/api/v1/torrents/queue/${id}/retry`),
    torrentDelete:   (id)   => del(`/api/v1/torrents/queue/${id}`),
    torrentPrepare:  (id)   => get(`/api/v1/torrents/prepare/${id}`),
    torrentProcess:  (body) => post('/api/v1/torrents/process', body),

    // Files
    filesRoots:  ()               => get('/api/v1/files/roots'),
    filesList:   (path, root)     => get(`/api/v1/files/list?${qs({ path, root })}`),
    filesSearch: (q, limit)       => get(`/api/v1/files/search?${qs({ q, limit })}`),
    filesRename: (path, new_name) => post('/api/v1/files/rename', { path, new_name }),
    filesDelete: (path)           => del('/api/v1/files/delete', { path }),
    filesMkdir:  (path, name)     => post('/api/v1/files/mkdir', { path, name }),
    filesDownload: async (path) => {
      const res = await fetch(`/api/v1/files/download?${qs({ path })}`, {
        headers: { Authorization: `Bearer ${token()}` },
      });
      if (res.status === 401) { Alpine.store('app').logout(); throw Object.assign(new Error('Unauthorized'), { status: 401 }); }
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
    filesUpload: (dirPath, file) => {
      const fd = new FormData();
      fd.append('path', dirPath || '');
      fd.append('file', file);
      return fetch('/api/v1/files/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token()}` },
        body: fd,
      }).then(async r => {
        if (r.status === 401) { Alpine.store('app').logout(); throw Object.assign(new Error('Unauthorized'), { status: 401 }); }
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
        return r.json();
      });
    },

    // Music
    musicProviders: ()              => get('/api/v1/music/providers'),
    musicSearch:  (q, limit, provider) => get(`/api/v1/music/search?${qs({ q, limit, provider })}`),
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
    musicRequest: (url, custom_title, force, provider, extra = {}) =>
      post('/api/v1/music/request', { url, custom_title, force, provider, ...extra }),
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
        if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(d.detail || r.statusText); }
        return r.json();
      });
    },
    musicQueue:   ()                => get('/api/v1/music/queue'),
    musicRecent:  ()                => get('/api/v1/music/recent'),
    musicHealth:  ()                => get('/api/v1/music/health'),
    musicCancel:  (id)              => post('/api/v1/music/queue/cancel', { request_id: id }),
    musicRetry:   (id)              => post('/api/v1/music/retry', { request_id: id }),
    musicReorder: (ids)             => post('/api/v1/music/queue/reorder', { ids }),

    // YouTube
    ytDownload:    (url, title, subfolder, jellyfin_rescan) =>
      post('/api/v1/youtube/download', { url, title, subfolder, jellyfin_rescan }),
    ytQueue:       () => get('/api/v1/youtube/queue'),
    ytCheck:       (url) => get(`/api/v1/youtube/check?${qs({ url })}`),
    ytPlaylistInfo:(url) => post('/api/v1/youtube/playlist-info', { url }),
    ytFolders:     () => get('/api/v1/youtube/folders'),

    // Books
    booksSearch: (q, source, limit) => get(`/api/v1/books/search?${qs({ q, source, limit })}`),
    booksDownload: (item) => post('/api/v1/books/download', item),
    bookSendToKindle: (path, title, opts = {}) => post('/api/v1/books/send-to-kindle', { path, title, ...opts }),

    // Services
    health:                () => fetch('/health').then(r => r.json()),
    servicesHealth:        () => get('/api/services/health'),
    servicesStorage:       () => get('/api/services/storage'),
    storageCategories:        () => get('/api/services/storage/categories'),
    storageCategoriesRefresh: () => get('/api/services/storage/categories?refresh=true'),
    jellyfinRecentlyAdded: () => get('/api/v1/jellyfin/recently-added'),
    jellyfinNowPlaying:    () => get('/api/v1/jellyfin/now-playing'),
    jellyfinRefresh:       () => post('/api/v1/jellyfin/refresh'),
    jellyfinLibraryStatus: () => get('/api/v1/jellyfin/library-status'),
    naviRecentlyAdded:     () => get('/api/v1/navidrome/recently-added'),
    naviNowPlaying:        () => get('/api/v1/navidrome/now-playing'),
    naviRefresh:           () => post('/api/v1/navidrome/refresh'),
    booksRecentlyAdded:    () => get('/api/v1/books/recently-added'),
    audiobooksRecentlyAdded: () => get('/api/v1/audiobooks/recently-added'),
  };
})();
