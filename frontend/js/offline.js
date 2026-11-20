const PiMediaOffline = (() => {
  const DB_NAME = 'pimedia-offline-v1';
  const DB_VERSION = 7;
  const MANGA_STORE = 'manga_chapters';
  const BOOK_STORE = 'books';
  const FILE_STORE = 'files';
  const MUSIC_STORE = 'music_tracks';
  const BLOB_STORE = 'media_blobs';
  const AUDIOBOOK_STORE = 'audiobooks';
  const PODCAST_STORE = 'podcasts';
  const CACHE_NAME = 'pimedia-offline-media-v1';
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(MANGA_STORE)) {
          const store = db.createObjectStore(MANGA_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
          store.createIndex('series_title', 'series.title');
        }
        if (!db.objectStoreNames.contains(BOOK_STORE)) {
          const store = db.createObjectStore(BOOK_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
          store.createIndex('title', 'title');
        }
        if (!db.objectStoreNames.contains(FILE_STORE)) {
          const store = db.createObjectStore(FILE_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
          store.createIndex('root', 'root');
          store.createIndex('title', 'title');
        }
        if (!db.objectStoreNames.contains(MUSIC_STORE)) {
          const store = db.createObjectStore(MUSIC_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
          store.createIndex('title', 'title');
          store.createIndex('artist', 'artist');
        }
        if (!db.objectStoreNames.contains(BLOB_STORE)) {
          const store = db.createObjectStore(BLOB_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
        }
        if (!db.objectStoreNames.contains(PODCAST_STORE)) {
          const store = db.createObjectStore(PODCAST_STORE, { keyPath: 'id' });
          store.createIndex('owner', 'owner');
        }
        if (!db.objectStoreNames.contains(AUDIOBOOK_STORE)) {
          const store = db.createObjectStore(AUDIOBOOK_STORE, { keyPath: 'id' });
          store.createIndex('saved_at', 'saved_at');
          store.createIndex('title', 'title');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Offline database unavailable'));
    });
    return dbPromise;
  }

  async function storeOp(storeName, mode, fn) {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error('Offline database failed'));
      tx.onabort = () => reject(tx.error || new Error('Offline database transaction was interrupted'));
      result = fn(store);
    });
  }

  function requestResult(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Offline request failed'));
    });
  }

  function plainJson(value, fallback = null) {
    try {
      return JSON.parse(JSON.stringify(value ?? fallback));
    } catch {
      return fallback;
    }
  }

  function cacheApi() {
    return typeof globalThis !== 'undefined' && globalThis.caches ? globalThis.caches : null;
  }

  async function cachePut(url, response) {
    const api = cacheApi();
    if (!api) return false;
    const cache = await api.open(CACHE_NAME);
    await cache.put(url, response.clone());
    return true;
  }

  async function cachePutResponse(url, response) {
    const api = cacheApi();
    if (!api) return false;
    const cache = await api.open(CACHE_NAME);
    await cache.put(url, response);
    return true;
  }

  async function cacheDelete(url) {
    const api = cacheApi();
    if (!api) return false;
    const cache = await api.open(CACHE_NAME);
    return await cache.delete(url);
  }

  async function cacheMatch(url) {
    const api = cacheApi();
    if (!api) return null;
    const cache = await api.open(CACHE_NAME);
    return await cache.match(url);
  }

  async function putMediaBlob(url, response) {
    const blob = await response.blob();
    return await putMediaBlobRecord(url, blob, response.headers.get('content-type') || blob.type || 'application/octet-stream');
  }

  async function putMediaBlobRecord(url, blob, contentType = '') {
    const record = {
      id: url,
      blob,
      size: blob.size,
      content_type: contentType || blob.type || 'application/octet-stream',
      saved_at: Math.floor(Date.now() / 1000),
    };
    try {
      await storeOp(BLOB_STORE, 'readwrite', store => store.put(record));
      return record;
    } catch (e) {
      const buffer = await blob.arrayBuffer();
      const fallback = {
        id: url,
        buffer,
        size: blob.size,
        content_type: record.content_type,
        saved_at: record.saved_at,
      };
      await storeOp(BLOB_STORE, 'readwrite', store => store.put(fallback));
      return fallback;
    }
  }

  async function getMediaBlob(url) {
    return await storeOp(BLOB_STORE, 'readonly', store => requestResult(store.get(url)));
  }

  async function deleteMediaBlob(url) {
    await storeOp(BLOB_STORE, 'readwrite', store => store.delete(url));
  }

  async function mediaResponse(url) {
    const cached = await cacheMatch(url);
    if (cached) return cached;
    const record = await getMediaBlob(url);
    const body = record?.blob || record?.buffer;
    if (!body) return null;
    return new Response(body, {
      headers: { 'Content-Type': record.content_type || record.blob?.type || 'application/octet-stream' },
    });
  }

  async function mediaObjectUrl(url) {
    const response = await mediaResponse(url);
    if (!response) return '';
    const blob = await response.blob();
    return URL.createObjectURL(blob);
  }

  function mangaKey(source, chapterId) {
    return `manga:${source}:${chapterId}`;
  }

  function mangaCoverKey(series = {}) {
    const source = encodeURIComponent(String(series.source || 'manga'));
    const identity = encodeURIComponent(String(series.source_id || series.id || series.title || 'cover'));
    return `/__offline_manga_covers/${source}/${identity}`;
  }

  function bookKey(path) {
    return `book:${String(path || '').replace(/\\/g, '/').replace(/^\/+/, '')}`;
  }

  function fileKey(root, path) {
    const safeRoot = String(root || 'files').replace(/[:/\\]+/g, '-').trim() || 'files';
    const rel = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return `file:${safeRoot}:${rel}`;
  }

  function offlineFileBlobKey(root, path) {
    const safeRoot = encodeURIComponent(String(root || 'files'));
    const rel = encodeURIComponent(String(path || '').replace(/\\/g, '/').replace(/^\/+/, ''));
    return `/__offline_files/${safeRoot}/${rel}`;
  }

  function musicKey(itemOrId, sharedOwner = '') {
    const value = typeof itemOrId === 'object'
      ? (itemOrId?.track_id || itemOrId?.id || itemOrId?.key || itemOrId?.title)
      : itemOrId;
    const id = String(value || '').trim();
    return sharedOwner ? `music:shared:${JSON.stringify([sharedOwner, id])}` : `music:${id}`;
  }

  function offlineMusicBlobKey(itemOrId, sharedOwner) {
    return `/__offline_music/${encodeURIComponent(musicKey(itemOrId, sharedOwner))}`;
  }

  function offlineMusicCoverKey(itemOrId) {
    return `/__offline_music_covers/${encodeURIComponent(musicKey(itemOrId, itemOrId?.sharedPlaylistId ? itemOrId.owner : ''))}`;
  }

  function extFromName(name = '') {
    const bits = String(name || '').split('.');
    return bits.length > 1 ? bits.pop().toLowerCase() : '';
  }

  function mimeFromExt(ext = '') {
    const clean = String(ext || '').replace(/^\./, '').toLowerCase();
    return {
      mp4: 'video/mp4',
      m4v: 'video/mp4',
      mov: 'video/quicktime',
      webm: 'video/webm',
      mkv: 'video/x-matroska',
      avi: 'video/x-msvideo',
      wmv: 'video/x-ms-wmv',
      mpg: 'video/mpeg',
      mpeg: 'video/mpeg',
      ts: 'video/mp2t',
      m2ts: 'video/mp2t',
      mp3: 'audio/mpeg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      flac: 'audio/flac',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      pdf: 'application/pdf',
      epub: 'application/epub+zip',
    }[clean] || '';
  }

  function preferredFileType(item, fallback = '') {
    const ext = item?.ext || extFromName(item?.filename || item?.name || item?.rel || item?.path || '');
    return item?.contentType || item?.content_type || mimeFromExt(ext) || fallback || '';
  }

  function imageUrl(url) {
    if (!url) return '';
    if (String(url).startsWith('blob:') || String(url).startsWith('data:')) return url;
    try {
      const parsed = new URL(url, location.origin);
      if (parsed.origin === location.origin) return parsed.pathname + parsed.search;
      return `/api/v1/manga/image?url=${encodeURIComponent(parsed.href)}`;
    } catch {
      return url;
    }
  }

  function pageUrls(pages) {
    return (pages || []).map(page => imageUrl(page.offline_url || page.url)).filter(Boolean);
  }

  async function cacheMangaCover(series = {}) {
    const originalUrl = series.cover_url || series.coverUrl || '';
    if (!originalUrl) return '';
    const stableUrl = series.offline_cover_url || mangaCoverKey(series);
    if (await mediaResponse(stableUrl).catch(() => null)) return stableUrl;
    if (navigator.onLine === false) return '';
    const res = await fetch(imageUrl(originalUrl), { cache: 'reload', credentials: 'same-origin' });
    if (!res.ok) throw new Error(`Manga cover could not be downloaded (${res.status})`);
    await putMediaBlob(stableUrl, res);
    return stableUrl;
  }

  async function mangaCoverObjectUrl(recordOrSeries = {}) {
    const record = recordOrSeries?.series ? recordOrSeries : null;
    const series = record?.series || recordOrSeries || {};
    let stableUrl = series.offline_cover_url || mangaCoverKey(series);
    let objectUrl = await mediaObjectUrl(stableUrl).catch(() => '');
    if (!objectUrl && navigator.onLine !== false) {
      stableUrl = await cacheMangaCover(series).catch(() => '');
      objectUrl = stableUrl ? await mediaObjectUrl(stableUrl).catch(() => '') : '';
      if (record?.id && stableUrl && series.offline_cover_url !== stableUrl) {
        const updated = {
          ...record,
          series: { ...series, offline_cover_url: stableUrl },
          updated_at: Math.floor(Date.now() / 1000),
        };
        await storeOp(MANGA_STORE, 'readwrite', store => store.put(plainJson(updated, updated))).catch(() => {});
      }
    }
    return objectUrl;
  }

  async function requestPersistentStorage() {
    if (!navigator.storage?.persist) return false;
    try {
      if (navigator.storage.persisted && await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  async function saveMangaChapter({ series, chapter, pages }, onProgress, control = {}) {
    if (!chapter?.source || !chapter?.source_id) throw new Error('Chapter is missing source metadata');
    if (!Array.isArray(pages) || !pages.length) throw new Error('This source did not return any pages to download');
    const sources = pages.map(page => imageUrl(page.offline_url || page.url));
    if (sources.some(url => !url)) throw new Error('This chapter has missing page images');
    // Keys owned by this save keep cleanup from deleting another chapter's images.
    const batch = crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const urls = sources.map((_, index) => `/__offline_manga_pages/${batch}/${index}`);
    await requestPersistentStorage();
    const coverPromise = cacheMangaCover({
      ...series,
      source: series?.source || chapter.source,
      source_id: series?.source_id || chapter.series_source_id || '',
    }).catch(() => '');
    let saved = 0;
    let cursor = 0;
    let workerError = null;
    const storedUrls = [];
    const worker = async () => {
      while (cursor < urls.length && !workerError) {
        if (control.signal?.aborted || control.cancelled) {
          const error = new Error('Manga offline download cancelled');
          error.code = 'OFFLINE_CANCELLED';
          throw error;
        }
        if (control.waitIfPaused) await control.waitIfPaused();
        if (control.signal?.aborted || control.cancelled) {
          const error = new Error('Manga offline download cancelled');
          error.code = 'OFFLINE_CANCELLED';
          throw error;
        }
        if (cursor >= urls.length || workerError) return;
        const index = cursor++;
        const url = urls[index];
        try {
          let res;
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const signal = AbortSignal.timeout(20000);
              const combined = control.signal ? AbortSignal.any([signal, control.signal]) : signal;
              res = await fetch(sources[index], { cache: 'reload', credentials: 'same-origin', signal: combined });
              if (res.ok) break;
              if (res.status < 500 && res.status !== 429) break;
              await res.body?.cancel().catch(() => {});
            } catch (error) {
              if (attempt === 2 || control.signal?.aborted || navigator.onLine === false) throw error;
            }
            if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
          }
          if (!res?.ok || !res.headers.get('content-type')?.startsWith('image/')) {
            throw new Error(`Page ${index + 1} could not be downloaded${res?.status ? ` (HTTP ${res.status})` : ''}`);
          }
          const image = await res.blob();
          if (!image.size) throw new Error(`Page ${index + 1} returned an empty image`);
          await putMediaBlobRecord(url, image, res.headers.get('content-type'));
          storedUrls.push(url);
          saved += 1;
          onProgress?.({ saved, total: urls.length });
        } catch (error) {
          workerError = workerError || error;
          throw error;
        }
      }
    };
    try {
      const results = await Promise.allSettled(Array.from({ length: Math.min(3, urls.length) }, worker));
      const rejected = results.find(result => result.status === 'rejected');
      if (rejected) throw rejected.reason;
    } catch (error) {
      await Promise.allSettled(storedUrls.map(url => deleteMediaBlob(url)));
      if (control.signal?.aborted || control.cancelled || error?.name === 'AbortError' || error?.code === 'OFFLINE_CANCELLED') {
        const cancelled = new Error('Manga offline download cancelled');
        cancelled.code = 'OFFLINE_CANCELLED';
        throw cancelled;
      }
      if (error?.name === 'QuotaExceededError') {
        throw new Error('This device is out of browser storage. Remove an offline chapter and try again.');
      }
      throw error;
    }
    const now = Math.floor(Date.now() / 1000);
    const offlineCoverUrl = await coverPromise;
    const record = {
      id: mangaKey(chapter.source, chapter.source_id),
      kind: 'manga',
      source: chapter.source,
      chapter_id: chapter.source_id,
      series: {
        source: series?.source || chapter.source,
        source_id: series?.source_id || chapter.series_source_id || '',
        title: series?.title || 'Manga',
        cover_url: series?.cover_url || series?.coverUrl || '',
        offline_cover_url: offlineCoverUrl,
        description: series?.description || '',
        tags: plainJson(series?.tags, []),
        aliases: plainJson(series?.aliases, []),
        status: series?.status || '',
        url: series?.url || series?.readable_at || '',
        author: series?.author || series?.artist || '',
        latest_chapter: series?.latest_chapter || '',
        available_sources: plainJson(series?.available_sources, []),
      },
      chapter: plainJson(chapter, {}),
      pages: (pages || []).map((page, index) => ({
        ...plainJson(page, {}),
        index,
        offline_url: urls[index] || imageUrl(page.url),
      })),
      page_count: urls.length,
      saved_at: now,
      updated_at: now,
    };
    const cleanRecord = plainJson(record, record);
    try {
      await storeOp(MANGA_STORE, 'readwrite', store => store.put(cleanRecord));
    } catch (error) {
      await Promise.allSettled(storedUrls.map(url => deleteMediaBlob(url)));
      throw error;
    }
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'manga', id: cleanRecord.id } }));
    return cleanRecord;
  }

  async function getMangaChapter(source, chapterId) {
    return await storeOp(MANGA_STORE, 'readonly', store => requestResult(store.get(mangaKey(source, chapterId))));
  }

  async function listMangaChapters() {
    return await storeOp(MANGA_STORE, 'readonly', store => requestResult(store.getAll()))
      .then(rows => (rows || []).sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0)));
  }

  async function removeMangaChapter(source, chapterId) {
    const existing = await getMangaChapter(source, chapterId);
    if (!existing) return false;
    await Promise.all(pageUrls(existing.pages).map(async (url) => {
      await cacheDelete(url).catch(() => false);
      await deleteMediaBlob(url).catch(() => false);
    }));
    await storeOp(MANGA_STORE, 'readwrite', store => store.delete(mangaKey(source, chapterId)));
    const remaining = await listMangaChapters().catch(() => []);
    const series = existing.series || {};
    const stillUsed = remaining.some(record => {
      const other = record.series || {};
      return other.source === series.source
        && String(other.source_id || '') === String(series.source_id || '');
    });
    if (!stillUsed) {
      const coverUrl = series.offline_cover_url || mangaCoverKey(series);
      await cacheDelete(coverUrl).catch(() => false);
      await deleteMediaBlob(coverUrl).catch(() => false);
    }
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'manga', id: existing.id, removed: true } }));
    return true;
  }

  function bookUrl(path, disposition = 'inline') {
    const rel = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return `/api/v1/books/file?path=${encodeURIComponent(rel)}&disposition=${encodeURIComponent(disposition)}`;
  }

  function bookTitle(item) {
    return item?.name || item?.title || item?.filename || 'Book';
  }

  function bookCoverKey(pathOrId) {
    return `/__offline_book_covers/${encodeURIComponent(String(pathOrId || '').startsWith('book:') ? pathOrId : bookKey(pathOrId))}`;
  }

  // Same-origin cover URLs only: the page's CSP blocks fetches to cover
  // sites, and the server endpoints already pick sharp art for us.
  function bookCoverCandidates(item = {}) {
    const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const list = [];
    for (const value of [item?.coverUrl, item?.cover_url, item?.original_cover_url]) {
      const text = String(value || '').trim();
      if (!text || text.startsWith('data:') || text.startsWith('blob:') || text.startsWith('/__offline')) continue;
      try { if (new URL(text, location.origin).origin === location.origin) list.push(text); } catch { /* skip */ }
    }
    if (rel && item?.kind !== 'audiobook') list.push(`/api/v1/books/library-cover?rel=${encodeURIComponent(rel)}`);
    const title = String(item?.title || item?.name || item?.filename || rel.split('/').pop() || '')
      .replace(/\.(epub|pdf|mobi|azw3?|txt|html?)$/i, '').replace(/[_]+/g, ' ').trim();
    if (title) {
      const params = new URLSearchParams({ title: title.slice(0, 200) });
      const author = String(item?.author || '').trim();
      if (author && !/^unknown/i.test(author)) params.set('author', author.slice(0, 120));
      if (item?.kind === 'audiobook') params.set('kind', 'audiobook');
      list.push(`/api/v1/books/catalog-cover?${params.toString()}`);
    }
    return [...new Set(list)];
  }

  async function fetchCoverInto(key, candidates) {
    const token = localStorage.getItem('hl_token') || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    for (const url of candidates) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;
      try {
        const res = await fetch(url, { credentials: 'same-origin', headers, signal: controller?.signal });
        if (res.ok && String(res.headers.get('content-type') || '').toLowerCase().startsWith('image/')) {
          await putMediaBlob(key, res);
          return key;
        }
      } catch { /* try the next source */ } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return '';
  }

  async function cacheBookCover(item = {}) {
    const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const key = item?.offline_cover_url || bookCoverKey(item?.id || rel);
    if (await mediaResponse(key).catch(() => null)) return key;
    if (navigator.onLine === false) return '';
    return await fetchCoverInto(key, bookCoverCandidates(item));
  }

  // Covers live in IndexedDB so Offline shows them with no connection.
  // Books saved before covers were stored get theirs the next time the
  // page loads while PiMedia is reachable.
  async function bookCoverObjectUrl(record = {}) {
    if (!record?.id) return '';
    let key = record.offline_cover_url || bookCoverKey(record.id);
    let objectUrl = await mediaObjectUrl(key).catch(() => '');
    if (!objectUrl && navigator.onLine !== false && !(Number(record.cover_missing_at || 0) > Date.now() / 1000 - 86400)) {
      key = await cacheBookCover(record).catch(() => '');
      objectUrl = key ? await mediaObjectUrl(key).catch(() => '') : '';
      const updated = key
        ? { ...record, offline_cover_url: key }
        : { ...record, cover_missing_at: Math.floor(Date.now() / 1000) };
      await storeOp(BOOK_STORE, 'readwrite', store => store.put(plainJson(updated, updated))).catch(() => {});
    }
    return objectUrl;
  }

  async function audiobookCoverObjectUrl(record = {}) {
    if (!record?.id) return '';
    let objectUrl = record.cover_url ? await mediaObjectUrl(record.cover_url).catch(() => '') : '';
    if (!objectUrl && navigator.onLine !== false && !(Number(record.cover_missing_at || 0) > Date.now() / 1000 - 86400)) {
      const key = await fetchCoverInto(audiobookCoverKey(record.id), bookCoverCandidates({ ...record, kind: 'audiobook' })).catch(() => '');
      objectUrl = key ? await mediaObjectUrl(key).catch(() => '') : '';
      const updated = key ? { ...record, cover_url: key } : { ...record, cover_missing_at: Math.floor(Date.now() / 1000) };
      await storeOp(AUDIOBOOK_STORE, 'readwrite', store => store.put(plainJson(updated, updated))).catch(() => {});
    }
    return objectUrl;
  }

  async function saveBook(item, onProgress) {
    const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel) throw new Error('Book path is missing');
    const url = bookUrl(rel, 'inline');
    const token = localStorage.getItem('hl_token') || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    onProgress?.({ saved: 0, total: 1, bytes: 0 });
    const res = await fetch(url, { cache: 'reload', credentials: 'same-origin', headers });
    if (!res.ok) throw new Error('Could not save book offline');
    await cachePut(url, res).catch(() => false);
    const blobRecord = await putMediaBlob(url, res);
    const offlineCoverUrl = await cacheBookCover({ ...item, rel, id: bookKey(rel) }).catch(() => '');
    const now = Math.floor(Date.now() / 1000);
    const record = {
      id: bookKey(rel),
      author: item?.author || '',
      original_cover_url: bookCoverCandidates(item)[0] || '',
      offline_cover_url: offlineCoverUrl,
      kind: 'book',
      title: bookTitle(item),
      filename: item?.filename || rel.split('/').pop() || bookTitle(item),
      rel,
      ext: item?.ext || (rel.split('.').pop() || '').toLowerCase(),
      size: Number(item?.size || blobRecord.size || 0),
      mtime: Number(item?.mtime || 0),
      url,
      saved_at: now,
      updated_at: now,
    };
    const cleanRecord = plainJson(record, record);
    await storeOp(BOOK_STORE, 'readwrite', store => store.put(cleanRecord));
    onProgress?.({ saved: 1, total: 1, bytes: record.size || 0 });
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'book', id: cleanRecord.id } }));
    return cleanRecord;
  }

  async function getBook(pathOrId) {
    const id = String(pathOrId || '').startsWith('book:') ? pathOrId : bookKey(pathOrId);
    return await storeOp(BOOK_STORE, 'readonly', store => requestResult(store.get(id)));
  }

  async function listBooks() {
    return await storeOp(BOOK_STORE, 'readonly', store => requestResult(store.getAll()))
      .then(rows => (rows || []).sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0)));
  }

  async function removeBook(pathOrId) {
    const existing = await getBook(pathOrId);
    if (!existing) return false;
    const url = existing.url || bookUrl(existing.rel);
    await cacheDelete(url).catch(() => false);
    await deleteMediaBlob(url).catch(() => false);
    await deleteMediaBlob(existing.offline_cover_url || bookCoverKey(existing.id)).catch(() => false);
    await storeOp(BOOK_STORE, 'readwrite', store => store.delete(existing.id));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'book', id: existing.id, removed: true } }));
    return true;
  }

  async function blobWithProgress(response, onProgress, totalHint = 0) {
    const total = Number(response.headers.get('content-length') || totalHint || 0);
    if (!response.body?.getReader) {
      const blob = await response.blob();
      onProgress?.({ saved: blob.size || 1, total: total || blob.size || 1, bytes: blob.size || 0 });
      return blob;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let saved = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        saved += value.byteLength || value.length || 0;
        onProgress?.({ saved, total: total || saved || 1, bytes: saved });
      }
    }
    const blob = new Blob(chunks, { type: response.headers.get('content-type') || 'application/octet-stream' });
    onProgress?.({ saved: blob.size || saved || 1, total: total || blob.size || saved || 1, bytes: blob.size || saved || 0 });
    return blob;
  }

  async function cacheWithProgress(url, response, onProgress, contentType = '', totalHint = 0) {
    const api = cacheApi();
    if (!api || !response.body?.getReader || typeof ReadableStream === 'undefined') return null;
    const total = Number(response.headers.get('content-length') || totalHint || 0);
    const reader = response.body.getReader();
    let saved = 0;
    const stream = new ReadableStream({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          onProgress?.({ saved, total: total || saved || 1, bytes: saved });
          return;
        }
        if (value) {
          saved += value.byteLength || value.length || 0;
          onProgress?.({ saved, total: total || saved || 1, bytes: saved });
          controller.enqueue(value);
        }
      },
      cancel(reason) {
        reader.cancel(reason).catch(() => {});
      },
    });
    const headers = new Headers(response.headers);
    if (contentType) headers.set('Content-Type', contentType);
    headers.delete('Content-Length');
    const ok = await cachePutResponse(url, new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }));
    if (!ok) return null;
    if (total > 0 && saved !== total && response.headers.has('content-length') && !response.headers.has('content-encoding')) {
      await cacheDelete(url).catch(() => false);
      throw new Error('The download was incomplete. Try saving it again.');
    }
    return {
      size: saved || total || 0,
      content_type: contentType || response.headers.get('content-type') || 'application/octet-stream',
      saved_at: Math.floor(Date.now() / 1000),
      cache_only: true,
    };
  }

  const videoCoverTasks = new Map();

  function videoCoverCandidates(item) {
    if (/^[\w-]{11}$/.test(item.youtube_id || '')) {
      const query = new URLSearchParams({ kind: 'video', url: `https://www.youtube.com/watch?v=${item.youtube_id}` });
      return [`/api/v1/downloads/cover?${query}`];
    }
    const candidates = [item.poster_url].filter(url => /^\/api\/v1\/watch\/img\/[\w-]+\/(primary|thumb|backdrop)(?:\?[^#]*)?$/.test(url || ''));
    if (/^[\w-]+$/.test(item.jellyfin_id || '')) candidates.push(`/api/v1/watch/img/${item.jellyfin_id}/primary`);
    return [...new Set(candidates)];
  }

  async function cacheVideoCover(item) {
    const key = (item.url || offlineFileBlobKey(item.root, item.rel)) + '.cover';
    if ((await getMediaBlob(key))?.size) return key;
    let task = videoCoverTasks.get(key);
    if (!task) {
      task = (async () => {
        const candidates = videoCoverCandidates(item);
        const usable = response => response?.ok && !response.headers.get('x-pimedia-art-pending')
          && /^image\/(jpeg|png|webp|avif)/i.test(response.headers.get('content-type') || '');
        for (const url of candidates) {
          let response = await cacheApi()?.match(url).catch(() => null);
          if (!usable(response) && navigator.onLine !== false && !window.Alpine?.store('app')?.offlineMode) {
            const token = localStorage.getItem('hl_token');
            const headers = token ? { Authorization: `Bearer ${token}` } : {};
            response = await fetch(url, { headers, signal: AbortSignal.timeout(4000) }).catch(() => null);
          }
          if (!usable(response)) continue;
          const blob = await response.blob();
          if (!blob.size || blob.size > 4 * 1024 * 1024) continue;
          await putMediaBlobRecord(key, blob);
          return key;
        }
        return '';
      })().finally(() => videoCoverTasks.delete(key));
      videoCoverTasks.set(key, task);
    }
    return task;
  }

  async function videoCoverObjectUrl(item) {
    const key = await cacheVideoCover(item);
    return key ? await mediaObjectUrl(key) : '';
  }

  async function youtubeCoverObjectUrl(item) {
    return await videoCoverObjectUrl(item);
  }

  const VIDEO_CHUNK_SIZE = 4 * 1024 * 1024;
  const VIDEO_CHUNK_TIMEOUT = 90000;

  function checkDownloadSignal(signal) {
    if (signal?.aborted) throw signal.reason || new DOMException('Download cancelled', 'AbortError');
  }

  function downloadDelay(ms, signal) {
    checkDownloadSignal(signal);
    return new Promise((resolve, reject) => {
      const finish = () => { signal?.removeEventListener('abort', abort); resolve(); };
      const timer = setTimeout(finish, ms);
      const abort = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        reject(signal.reason || new DOMException('Download cancelled', 'AbortError'));
      };
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  async function videoChunk(url, options, start, knownTotal = 0, validator = '') {
    const end = knownTotal ? Math.min(start + VIDEO_CHUNK_SIZE, knownTotal) - 1 : VIDEO_CHUNK_SIZE - 1;
    for (let attempt = 0; attempt < 4; attempt++) {
      checkDownloadSignal(options.signal);
      const controller = new AbortController();
      const abort = () => controller.abort(options.signal.reason);
      options.signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(), VIDEO_CHUNK_TIMEOUT);
      let response;
      try {
        response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
          headers: { ...options.headers, Range: `bytes=${start}-${end}`, ...(validator ? { 'If-Range': validator } : {}) } });
        if ([408, 429, 500, 502, 503, 504].includes(response.status)) {
          throw Object.assign(new Error('The server temporarily interrupted the video transfer.'), { retryable: true });
        }
        if (response.status === 401 || response.status === 403) throw new Error('Sign in again, then retry the offline download.');
        if (response.status === 404) throw new Error('The prepared video has expired. Retry the offline download.');
        if (response.status !== 206) throw new Error('The server did not return a resumable video download. Update Atrium and retry.');
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
        const total = Number(range?.[3]);
        const currentValidator = response.headers.get('etag') || response.headers.get('last-modified') || '';
        if (!Number.isSafeInteger(total) || total <= 0 || Number(range?.[1]) !== start
            || Number(range?.[2]) !== Math.min(end, total - 1) || (knownTotal && knownTotal !== total)
            || (validator && currentValidator !== validator)) {
          throw new Error('The video changed during download. Retry to save a complete copy.');
        }
        const type = response.headers.get('content-type') || 'video/mp4';
        if (options.blockedContentTypes?.some(blocked => type.toLowerCase().startsWith(blocked))) {
          throw new Error(options.invalidMessage || 'The download link returned a page instead of a video.');
        }
        options.validateResponse?.(response);
        const buffer = await response.arrayBuffer();
        if (buffer.byteLength !== Math.min(end, total - 1) - start + 1) {
          throw Object.assign(new Error('A video chunk was incomplete.'), { retryable: true });
        }
        return { buffer, total, validator: currentValidator, type };
      } catch (error) {
        checkDownloadSignal(options.signal);
        const retryable = error.retryable || error.name === 'TypeError' || controller.signal.aborted;
        if (!retryable) throw error;
        if (attempt === 3) throw new Error('The connection kept interrupting the video download. Keep Atrium open and retry when connected.');
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', abort);
        await response?.body?.cancel().catch(() => {});
      }
      await downloadDelay(500 * 2 ** attempt, options.signal);
    }
  }

  async function discardVideo(record) {
    if (record?.opfsName) await removeLargeVideo(record.opfsName);
    for (const key of record?.chunkKeys || []) await deleteMediaBlob(key).catch(() => {});
  }

  const nativeTransferRuns = new Set();
  const nativeTransferPrefix = 'atrium-transfer:';
  const nativeTransferHeaders = { 'X-Atrium-Transfer': '1' };

  function nativeTransferSpec(url, item, kind) {
    if (!window.webkit?.messageHandlers?.atriumNotifications || !window.crypto?.randomUUID) return null;
    const owner = API.cacheIdentity?.();
    if (!owner) return null;
    const source = new URL(url, location.origin);
    if (source.origin !== location.origin) return null;
    const allowed = kind === 'music' ? /^\/api\/v1\/navidrome\/tracks\/[^/]+\/stream$/
      : /^\/api\/v1\/(files\/browser-video\/[^/]+\/.+|youtube\/offline\/jobs\/[\w-]+\/file)$/;
    if (!allowed.test(source.pathname)) return null;
    return { id: window.crypto.randomUUID(), owner, kind, item, silent: kind === 'music' && musicSyncing,
      source: source.pathname + source.search };
  }

  async function nativeTransferResponse(spec, onProgress, signal) {
    const path = '/__atrium-transfer/' + spec.id;
    for (;;) {
      checkDownloadSignal(signal);
      const status = await fetch(path, { signal, headers: nativeTransferHeaders, cache: 'no-store' });
      if (!status.ok) throw new Error('The iPhone download is no longer available. Try saving it again.');
      const info = await status.json();
      if (info.error) throw new Error(info.error);
      if (info.complete) {
        if (!Number.isSafeInteger(info.size) || info.size <= 0) throw new Error('The saved download was incomplete.');
        let offset = 0;
        const stream = new ReadableStream({
          async pull(controller) {
            if (spec.owner !== API.cacheIdentity()) throw new Error('The account changed during the download.');
            if (offset === info.size) { controller.close(); return; }
            const chunk = await fetch(path + '/' + offset, { signal, headers: nativeTransferHeaders, cache: 'no-store' });
            if (!chunk.ok) throw new Error('Could not read the saved download.');
            const bytes = new Uint8Array(await chunk.arrayBuffer());
            if (bytes.length !== Math.min(4 * 1024 * 1024, info.size - offset)) throw new Error('The saved download was incomplete.');
            offset += bytes.length;
            controller.enqueue(bytes);
            onProgress?.({ saved: offset, total: info.size, bytes: offset });
          },
        });
        return new Response(stream, { headers: { ...info.headers, 'Content-Length': String(info.size) } });
      }
      onProgress?.({ saved: info.size, total: info.total > 0 ? info.total : 1, bytes: info.size });
      await downloadDelay(1250, signal);
    }
  }

  async function withNativeTransfer(spec, signal, save) {
    const path = '/__atrium-transfer/' + spec.id;
    const key = nativeTransferPrefix + spec.id;
    nativeTransferRuns.add(spec.id);
    try {
      localStorage.setItem(key, JSON.stringify(spec));
      if (!spec.started) {
        const query = new URLSearchParams({ source: spec.source, title: spec.item.title || spec.item.filename || 'Offline download' });
        const response = await fetch(path + '?' + query, { method: 'POST', signal,
          headers: { ...nativeTransferHeaders, Authorization: 'Bearer ' + (localStorage.getItem('hl_token') || '') } });
        if (!response.ok) throw new Error('iOS could not start this download.');
        spec.started = true;
        localStorage.setItem(key, JSON.stringify(spec));
      }
      if (spec.owner !== API.cacheIdentity()) throw new Error('The account changed during the download.');
      return await save();
    } finally {
      nativeTransferRuns.delete(spec.id);
      localStorage.removeItem(key);
      await fetch(path, { method: 'DELETE', headers: nativeTransferHeaders }).catch(() => {});
    }
  }

  function resumeNativeTransfers() {
    if (!window.webkit?.messageHandlers?.atriumNotifications) return;
    const owner = API.cacheIdentity?.();
    const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
    for (const key of keys) {
      if (!key?.startsWith(nativeTransferPrefix)) continue;
      let spec;
      try { spec = JSON.parse(localStorage.getItem(key)); } catch { continue; }
      if (!owner || spec?.owner !== owner || nativeTransferRuns.has(spec.id)) continue;
      const store = spec.silent ? null : window.Alpine?.store('offlineDownloads');
      const id = spec.jobId || 'atrium-transfer:' + spec.id;
      const title = spec.item.title || 'Offline download';
      const progress = ({ saved, total }) => store?.upsert({ id, title, kind: spec.kind, status: 'active', subtitle: 'Saving to this iPhone',
        progress: total > 1 ? Math.min(99, Math.round(saved * 100 / total)) : 1 });
      const transfer = spec;
      const promise = spec.kind === 'music' ? saveMusic(spec.item, spec.source, progress, transfer)
        : saveFile(spec.item, spec.source, progress, { ...spec.options, native: transfer, largeVideo: true });
      promise.then(() => store?.complete(id, { title, subtitle: 'Ready offline' }), error => store?.fail(id, error.message, { title }));
    }
  }

  async function importNativeVideo(response, stableUrl, onProgress, contentType) {
    const reader = response.body.getReader();
    const total = Number(response.headers.get('content-length'));
    const type = contentType || response.headers.get('content-type');
    const record = { size: total, content_type: type, chunkKeys: [] };
    const key = stableUrl + '.' + window.crypto.randomUUID();
    try {
      let saved = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const part = key + '.' + saved;
        record.chunkKeys.push(part);
        await putMediaBlobRecord(part, new Blob([value], { type }), type);
        saved += value.byteLength;
        onProgress?.({ saved, total, bytes: saved });
      }
      if (!total || saved !== total) throw new Error('The saved video was incomplete.');
      return record;
    } catch (error) {
      await discardVideo(record);
      throw error;
    } finally { await reader.cancel().catch(() => {}); }
  }

  async function saveLargeVideo(url, options, stableUrl, onProgress) {
    const first = await videoChunk(url, options, 0);
    const { total, validator } = first;
    const estimate = await navigator.storage?.estimate?.().catch(() => null);
    if (estimate?.quota && total > estimate.quota - (estimate.usage || 0)) {
      throw new Error('This device is out of space for the offline video.');
    }
    const type = options.contentType || first.type;
    const record = { size: total, content_type: type };
    const name = 'offline-video-' + (globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`);
    let writer;
    try {
      // Some iPhones and LAN HTTP origins have IndexedDB but no OPFS writer.
      // Keep their transfer bounded too; never cache an entire movie response.
      if (navigator.storage?.getDirectory && window.FileSystemFileHandle?.prototype.createWritable) {
        try {
          const directory = await navigator.storage.getDirectory();
          const file = await directory.getFileHandle(name, { create: true });
          record.opfsName = name;
          writer = await file.createWritable();
        } catch (error) {
          if (record.opfsName) await removeLargeVideo(record.opfsName);
          delete record.opfsName;
          if (error.name === 'QuotaExceededError') throw error;
        }
      }
      if (!writer) record.chunkKeys = [];
      let saved = 0;
      let chunk = first;
      while (saved < total) {
        checkDownloadSignal(options.signal);
        if (writer) await writer.write(chunk.buffer);
        else {
          const key = `${stableUrl}.${name}.${saved}`;
          record.chunkKeys.push(key);
          await putMediaBlobRecord(key, new Blob([chunk.buffer], { type }), type);
        }
        saved += chunk.buffer.byteLength;
        chunk = null;
        onProgress?.({ saved, total, bytes: saved });
        if (saved < total) chunk = await videoChunk(url, options, saved, total, validator);
      }
      checkDownloadSignal(options.signal);
      if (writer) await writer.close();
      return record;
    } catch (error) {
      await writer?.abort().catch(() => {});
      await discardVideo(record);
      if (error.name === 'QuotaExceededError') throw new Error('This device is out of space for offline downloads.');
      throw error;
    }
  }

  async function saveFile(item, url, onProgress, options = {}) {
    const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel) throw new Error('File path is missing');
    if (!url) throw new Error('Offline file link is missing');
    const root = String(item?.root || item?.rootName || item?.sourceRoot || 'files');
    if (options.largeVideo && !options.nativeResponse) {
      const spec = options.native || nativeTransferSpec(url, plainJson(item), 'video');
      if (spec) {
        spec.options ||= { contentType: options.contentType, minBytes: options.minBytes };
        spec.jobId ||= options.jobId;
        return withNativeTransfer(spec, options.signal, async () => {
          const response = await nativeTransferResponse(spec, onProgress, options.signal);
          options.validateResponse?.(response);
          if (item.youtube_id && (response.headers.get('X-PiMedia-Video-Codecs') !== 'h264,aac' ||
            Number(response.headers.get('X-PiMedia-Video-Height')) !== Number(item.youtube_height))) throw new Error('The saved video format was incompatible.');
          return await saveFile(item, url, onProgress, { ...options, nativeResponse: response });
        });
      }
    }
    const stableUrl = offlineFileBlobKey(root, rel);
    onProgress?.({ saved: 0, total: Number(item?.size || 1), bytes: 0 });
    let blob = null;
    let blobRecord = null;
    let contentType = options.contentType || preferredFileType(item, '');
    if (options.largeVideo) {
      blobRecord = options.nativeResponse
        ? await importNativeVideo(options.nativeResponse, stableUrl, onProgress, options.contentType)
        : await saveLargeVideo(url, options, stableUrl, onProgress);
      contentType = blobRecord.content_type;
    } else {
      const res = await fetch(url, { cache: 'reload', credentials: 'same-origin', headers: options.headers, signal: options.signal });
      if (!res.ok) {
        let detail = '';
        try {
          const data = await res.clone().json();
          detail = typeof data?.detail === 'string' ? data.detail : '';
        } catch {}
        if (!detail) {
          try { detail = (await res.clone().text()).trim().slice(0, 220); } catch {}
        }
        throw new Error(detail || `Could not save file offline (${res.status})`);
      }
      if (options.validateResponse) options.validateResponse(res);
      const responseContentType = String(res.headers.get('content-type') || '').toLowerCase();
      const blockedTypes = Array.isArray(options.blockedContentTypes) ? options.blockedContentTypes : [];
      if (blockedTypes.some(type => responseContentType.startsWith(type))) {
        throw new Error(options.invalidMessage || 'The download link returned a page instead of the media file');
      }
      contentType = options.contentType || preferredFileType(item, res.headers.get('content-type') || '');
      if (options.streamToCache) {
        blobRecord = await cacheWithProgress(stableUrl, res, onProgress, contentType, Number(item?.size || 0));
      }
      if (!blobRecord) {
        blob = await blobWithProgress(res, onProgress, Number(item?.size || 0));
        if (contentType && blob.type !== contentType) {
          blob = new Blob([blob], { type: contentType });
        }
        blobRecord = await putMediaBlobRecord(stableUrl, blob, contentType);
        await cachePut(stableUrl, new Response(blob, { headers: { 'Content-Type': blobRecord.content_type } })).catch(() => false);
      }
    }
    try {
      if (options.validateSize || options.minBytes) {
        const savedSize = Number(blobRecord.size || blob?.size || 0);
        const minBytes = Number(options.minBytes || 0);
        const expectedSize = Number(options.expectedSize || item?.size || 0);
        const ratio = Number(options.minExpectedRatio || 0);
        if (minBytes > 0 && savedSize < minBytes) {
          if (blobRecord.cache_only) await cacheDelete(stableUrl).catch(() => false);
          throw new Error(options.invalidMessage || 'The saved file is too small to be the selected media');
        }
        if (expectedSize > 1024 * 1024 && ratio > 0 && savedSize < expectedSize * ratio) {
          if (blobRecord.cache_only) await cacheDelete(stableUrl).catch(() => false);
          throw new Error(options.invalidMessage || 'The saved file does not match the selected media size');
        }
      }
      const now = Math.floor(Date.now() / 1000);
      const filename = item?.name || item?.filename || rel.split('/').pop() || 'Offline file';
      const record = {
        id: fileKey(root, rel),
        kind: 'file',
        title: item?.title || filename,
        filename,
        rel,
        root,
        ext: item?.ext || extFromName(filename),
        size: Number(blobRecord.size || item?.size || blob?.size || 0),
        mtime: Number(item?.mtime || 0),
        type: blobRecord.content_type || blob?.type || '',
        browser_playable: !!item?.browser_playable,
        browser_transcoded: !!item?.browser_transcoded,
        original_ext: item?.original_ext || '',
        original_filename: item?.original_filename || '',
        jellyfin_id: item?.jellyfin_id || '',
        ...(item?.youtube_id ? { youtube_id: item.youtube_id, youtube_owner: item.youtube_owner,
          youtube_subtitles: item.youtube_subtitles || [], youtube_compatible: !!item.youtube_compatible, youtube_height: item.youtube_height, youtube_requested_height: item.youtube_requested_height } : {}),
        series_title: item?.series_title || '',
        poster_url: item?.poster_url || '',
        url: stableUrl,
        ...(blobRecord.opfsName ? { opfsName: blobRecord.opfsName } : {}),
        ...(blobRecord.chunkKeys ? { chunkKeys: blobRecord.chunkKeys } : {}),
        saved_at: now,
        updated_at: now,
      };
      const cleanRecord = plainJson(record, record);
      const previous = await getFile(root, rel);
      checkDownloadSignal(options.signal);
      await storeOp(FILE_STORE, 'readwrite', store => store.put(cleanRecord));
      if (previous) await discardVideo(previous);
      if (options.largeVideo) {
        await cacheDelete(stableUrl).catch(() => false);
        await deleteMediaBlob(stableUrl).catch(() => false);
      }
      if (cleanRecord.youtube_id || cleanRecord.jellyfin_id || cleanRecord.poster_url) {
        await cacheVideoCover(cleanRecord).catch(() => '');
      }
      window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'file', id: cleanRecord.id } }));
      return cleanRecord;
    } catch (error) {
      if (options.largeVideo) await discardVideo(blobRecord);
      throw error;
    }
  }

  async function saveMusic(item, streamUrl, onProgress, native = null, nativeResponse = null) {
    const trackId = String(item?.track_id || item?.id || '').trim();
    if (!trackId || !streamUrl) throw new Error('This track is missing its offline source');
    const owner = API.cacheIdentity();
    if (!owner) throw new Error('Sign in to save this song');
    if (!nativeResponse) {
      const spec = native || nativeTransferSpec(streamUrl, plainJson(item), 'music');
      if (spec && !spec.jobId) spec.jobId = 'pm3-offline:music:' + trackId;
      if (spec) return withNativeTransfer(spec, null, async () => {
        const response = await nativeTransferResponse(spec, onProgress);
        return await saveMusic(item, streamUrl, onProgress, spec, response);
      });
    }
    await requestPersistentStorage();
    const token = localStorage.getItem('hl_token') || '';
    const headers = token ? { Authorization: `Bearer ${token}` } : {};
    onProgress?.({ saved: 0, total: Number(item?.size || 1), bytes: 0 });
    const response = nativeResponse || await fetch(streamUrl, {
      cache: 'reload',
      credentials: 'same-origin',
      headers,
    });
    if (!response.ok) throw new Error(`Could not save this song offline (${response.status})`);
    const type = response.headers.get('content-type') || preferredFileType(item, 'audio/mpeg');
    if (!String(type).toLowerCase().startsWith('audio/')) throw new Error('The music server returned a page instead of an audio file');
    if (owner !== API.cacheIdentity()) throw new Error('The account changed during the download.');
    const sharedOwner = item.sharedPlaylistId ? owner : '';
    const stableUrl = offlineMusicBlobKey(trackId, sharedOwner);
    let blob = null;
    let stored = await cacheWithProgress(stableUrl, response, onProgress, type, Number(item?.size || 0));
    if (!stored) {
      blob = await blobWithProgress(response, onProgress, Number(item?.size || 0));
      stored = await putMediaBlobRecord(stableUrl, blob, type);
      await cachePut(stableUrl, new Response(blob, { headers: { 'Content-Type': type, 'Accept-Ranges': 'bytes' } })).catch(() => false);
    }
    if (Number(stored.size || blob?.size || 0) < 8192) {
      await cacheDelete(stableUrl).catch(() => false);
      await deleteMediaBlob(stableUrl).catch(() => false);
      throw new Error('The downloaded song is incomplete');
    }

    const album = API.musicAlbumName(item?.album);
    const coverUrl = item?.coverUrl || (item?.coverArt ? API.naviCoverUrl(item.coverArt, item.sharedPlaylistId) : '')
      || item?.artworkUrl || item?.artwork_url || item?.imageUrl || '';
    const recordCover = { ...item, owner, track_id: trackId, original_cover_url: coverUrl };
    const offlineCoverUrl = await cacheMusicCover(recordCover).catch(() => '');

    const extension = String(item?.suffix || item?.ext || '').replace(/^\./, '').toLowerCase()
      || ({ 'audio/flac': 'flac', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/wav': 'wav' }[String(type).split(';')[0]] || 'mp3');
    const cleanPart = value => String(value || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
    const title = cleanPart(item?.title || item?.name || 'Offline song');
    const artist = cleanPart(item?.artist || item?.sub || 'Unknown artist');
    const now = Math.floor(Date.now() / 1000);
    const record = plainJson({
      id: musicKey(trackId, sharedOwner),
      kind: 'music',
      owner,
      sharedPlaylistId: item.sharedPlaylistId || '',
      track_id: trackId,
      title,
      artist,
      album: cleanPart(album),
      albumId: item?.albumId || '',
      albumArtist: item?.albumArtist || '',
      disc: Number(item?.disc) || 0,
      track: Number(item?.track) || 0,
      duration: Number(item?.duration || 0),
      filename: `${artist} - ${title}.${extension}`,
      ext: extension,
      size: Number(stored.size || blob?.size || 0),
      type,
      url: stableUrl,
      cover_url: offlineCoverUrl,
      original_cover_url: coverUrl,
      cover_art: item.coverArt || item.cover_art || '',
      source: item?.source || item?.provider || 'navidrome',
      saved_at: now,
      updated_at: now,
    });
    if (owner !== API.cacheIdentity()) throw new Error('The account changed during the download.');
    await storeOp(MUSIC_STORE, 'readwrite', store => store.put(record));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'music', id: record.id, trackId } }));
    return record;
  }

  function podcastKey(owner, show, episode) {
    return JSON.stringify([owner, String(show.id), String(episode.id)]);
  }

  const podcastTransfers = new Map();

  async function savePodcast(show, episode, onProgress) {
    const owner = API.cacheIdentity(true);
    if (!owner) throw new Error('Sign in to download an episode');
    const id = podcastKey(owner, show, episode);
    if (podcastTransfers.has(id)) return podcastTransfers.get(id);
    const transfer = (async () => {
      await requestPersistentStorage();
      if (owner !== API.cacheIdentity(true)) throw new Error('Your account changed');
      const headers = { Authorization: `Bearer ${localStorage.getItem('hl_token') || ''}` };
      const response = await fetch(API.podcastEpisodeUrl(show.id, episode.id), {
        credentials: 'same-origin', cache: 'no-store', headers,
      });
      if (response.status !== 200) throw new Error('Could not download this episode');
      const contentType = response.headers.get('content-type')?.split(';')[0] || '';
      if (!contentType.startsWith('audio/') && contentType !== 'application/octet-stream') {
        throw new Error('The podcast feed did not return audio');
      }
      const expected = Number(response.headers.get('content-length') || 0);
      let media = response;
      if (onProgress && expected > 0 && response.body && typeof TransformStream !== 'undefined') {
        let received = 0;
        let progress = 0;
        const stream = new TransformStream({
          transform(chunk, output) {
            received += chunk.byteLength;
            const percent = Math.min(99, Math.floor(received * 100 / expected));
            if (percent > progress) onProgress(progress = percent);
            output.enqueue(chunk);
          },
        });
        media = new Response(response.body.pipeThrough(stream), { headers: response.headers });
      }
      const audio = await media.blob();
      if (!audio.size || (expected && audio.size !== expected)) {
        throw new Error('The download was incomplete. Try downloading it again.');
      }
      const art = podcastArtwork(show, episode);
      const image = art ? await fetch(art, { credentials: 'same-origin', headers, signal: AbortSignal.timeout(12000) })
        .then(res => res.ok && res.headers.get('content-type')?.startsWith('image/') ? res.blob() : null)
        .catch(() => null) : null;
      if (owner !== API.cacheIdentity(true)) throw new Error('Your account changed');
      const record = { id, owner, show: plainJson(show), episode: plainJson(episode), saved_at: Date.now(), audio, image };
      // Store show notes with new downloads; older downloads still work without them.
      if (record.episode.description == null) {
        const detail = await API.podcastEpisode(show.id, episode.id).catch(() => null);
        if (detail?.episode) record.episode = plainJson(detail.episode);
      }
      if (owner !== API.cacheIdentity(true)) throw new Error('Your account changed');
      await storeOp(PODCAST_STORE, 'readwrite', store => store.put(record));
      window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'podcast', id } }));
    })();
    podcastTransfers.set(id, transfer);
    try {
      await transfer;
    } finally {
      podcastTransfers.delete(id);
    }
  }

  async function listPodcasts() {
    const owner = API.cacheIdentity(true);
    if (!owner) return [];
    const rows = await storeOp(PODCAST_STORE, 'readonly', store => requestResult(store.index('owner').getAll(owner)));
    if (owner !== API.cacheIdentity(true)) return [];
    return rows.sort((a, b) => b.saved_at - a.saved_at).map(({ id, show, episode, image, audio, saved_at }) =>
      ({ id, show, episode, size: audio.size, saved_at: Math.floor(saved_at / 1000), cover: image ? URL.createObjectURL(image) : '' }));
  }

  async function getPodcast(show, episode) {
    const owner = API.cacheIdentity(true);
    if (!owner) return null;
    const record = await storeOp(PODCAST_STORE, 'readonly', store => requestResult(store.get(podcastKey(owner, show, episode))));
    return owner === API.cacheIdentity(true) ? record : null;
  }

  async function removePodcast(show, episode) {
    const owner = API.cacheIdentity(true);
    if (!owner) return;
    const id = podcastKey(owner, show, episode);
    await storeOp(PODCAST_STORE, 'readwrite', store => store.delete(id));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'podcast', id } }));
  }

  async function getMusic(itemOrId) {
    const owner = API.cacheIdentity();
    if (!owner) return null;
    const [personal, shared] = await storeOp(MUSIC_STORE, 'readonly', store => Promise.all([
      requestResult(store.get(musicKey(itemOrId))),
      requestResult(store.get(musicKey(itemOrId, owner))),
    ]));
    if (owner !== API.cacheIdentity()) return null;
    return personal && (!personal.owner || personal.owner === owner) ? personal : shared;
  }

  let savingMusicBatch = false;
  async function saveMusicBatch(title, loadTracks, retry) {
    if (savingMusicBatch) { Alpine.store('app').toast('Songs are already being saved.'); return; }
    const owner = API.cacheIdentity();
    if (!owner || Alpine.store('app').offlineMode) return;
    const downloads = Alpine.store('offlineDownloads');
    const app = Alpine.store('app');
    const id = 'offline-music-batch:' + owner;
    savingMusicBatch = true;
    const progress = (done, total, subtitle) => downloads.upsert({ id, kind: 'music', title, retry, status: 'active',
      done, total, progress: Math.round(done * 100 / total), subtitle });
    progress(0, 1, 'Finding songs');
    try {
      const tracks = await loadTracks();
      const unique = [...new Map(tracks.filter(track => track.id).map(track => [track.id, track])).values()];
      const cover = unique.find(track => track.coverArt || track.coverUrl);
      if (cover) downloads.upsert({ id, artwork: cover.coverArt ? API.naviCoverUrl(cover.coverArt, cover.sharedPlaylistId) : cover.coverUrl });
      const saved = new Set((await listMusic()).map(track => String(track.track_id)));
      let failed = 0;
      for (const [index, track] of unique.entries()) {
        if (API.cacheIdentity() !== owner || app.offlineMode) throw new Error('Reconnect to finish saving songs.');
        progress(index, unique.length, 'Saving ' + track.title);
        if (saved.has(String(track.id))) continue;
        try {
          await saveMusic({ ...track, coverUrl: track.coverArt ? API.naviCoverUrl(track.coverArt, track.sharedPlaylistId) : track.coverUrl },
            API.naviTrackStreamUrl(track.id, track.sharedPlaylistId));
        } catch (error) {
          if (error.name === 'QuotaExceededError') throw new Error('This device is out of storage.');
          failed++;
        }
      }
      if (failed) throw new Error(`${failed} of ${unique.length} songs could not be saved. Run Save offline again to retry them.`);
      downloads.complete(id, { title, subtitle: unique.length ? `${unique.length} songs ready offline` : 'No songs to save' });
    } catch (error) {
      downloads.fail(id, error.message);
    } finally { savingMusicBatch = false; }
  }

  async function listMusic() {
    const owner = API.cacheIdentity();
    if (!owner) return [];
    const rows = await storeOp(MUSIC_STORE, 'readonly', store => requestResult(store.getAll()));
    if (owner !== API.cacheIdentity()) return [];
    return rows.filter(row => !row.owner || row.owner === owner)
      .sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0));
  }

  async function removeMusic(itemOrId) {
    const existing = typeof itemOrId === 'object' && itemOrId?.url ? itemOrId : await getMusic(itemOrId);
    if (!existing || (existing.owner && existing.owner !== API.cacheIdentity())) return false;
    await cacheDelete(existing.url || offlineMusicBlobKey(existing.track_id)).catch(() => false);
    await deleteMediaBlob(existing.url || offlineMusicBlobKey(existing.track_id)).catch(() => false);
    const cover = existing.cover_url || offlineMusicCoverKey(existing);
    if (cover) {
      await cacheDelete(cover).catch(() => false);
      await deleteMediaBlob(cover).catch(() => false);
    }
    await storeOp(MUSIC_STORE, 'readwrite', store => store.delete(existing.id));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'music', id: existing.id, trackId: existing.track_id, removed: true } }));
    return true;
  }

  let musicSyncing = false;
  async function reconcileMusic() {
    if (musicSyncing || navigator.onLine === false || Alpine.store('app')?.offlineMode || !API.naviOfflineCheck) return;
    const owner = API.cacheIdentity();
    if (!owner) return;
    musicSyncing = true;
    try {
      const saved = (await listMusic()).filter(item => !item.sharedPlaylistId && item.source === 'navidrome');
      for (let offset = 0; offset < saved.length; offset += 100) {
        const batch = saved.slice(offset, offset + 100);
        const result = await API.naviOfflineCheck(batch.map(item => item.track_id));
        if (owner !== API.cacheIdentity() || result.deferred) return;
        const current = new Map((result.items || []).map(item => [String(item.id), item]));
        const replacements = new Map((result.replacements || []).map(row => [row.previousId, row.item]));
        for (const item of batch) {
          if (owner !== API.cacheIdentity()) return;
          const replacement = replacements.get(item.track_id);
          if (replacement) {
            // A private-library migration changes IDs without deleting the
            // song. Save its new identity before retiring the old local copy.
            await saveMusic(replacement, API.naviTrackStreamUrl(replacement.id));
            if (owner === API.cacheIdentity()) await removeMusic(item);
            continue;
          }
          const fresh = current.get(item.track_id);
          const changed = fresh && (fresh.title !== item.title || fresh.album !== item.album ||
            (fresh.coverArt && item.cover_art && fresh.coverArt !== item.cover_art) ||
            (fresh.duration && item.duration && Math.abs(fresh.duration - item.duration) > 2));
          if ((result.missing || []).includes(item.track_id) || changed) {
            await removeMusic(item);
            // A replacement is saved again only if the same song still exists.
            if (changed && owner === API.cacheIdentity()) {
              await saveMusic(fresh, API.naviTrackStreamUrl(fresh.id));
            }
          }
        }
      }
    } catch { /* Retry on the next connection; preserve copies on network errors. */ }
    finally { musicSyncing = false; }
  }

  async function cacheMusicCover(item) {
    const key = item.cover_url || offlineMusicCoverKey(item);
    if (await mediaResponse(key).catch(() => null)) return key;
    const navi = !item.source || item.source === 'navidrome' || item.coverArt || item.cover_art;
    const candidates = [item.original_cover_url,
      navi && item.track_id ? API.naviCoverUrl(item.coverArt || item.cover_art || item.track_id, item.sharedPlaylistId) : '',
      item.artist && item.title ? API.naviHiresCoverUrl({
        artist: item.artist, title: item.title, album: item.album, coverArt: item.coverArt || item.cover_art,
      }) : '',
    ].flatMap(value => {
      if (!value) return [];
      try {
        const url = new URL(value, location.origin);
        return url.origin === location.origin && /^\/api\/v1\/(navidrome|music)\//.test(url.pathname) ? [url.pathname + url.search] : [];
      } catch { return []; }
    });
    const online = navigator.onLine !== false && !Alpine.store('app')?.offlineMode;
    const token = localStorage.getItem('hl_token') || '';
    let embedded = null;
    for (const url of new Set(candidates)) {
      const isImage = res => res?.ok && res.headers.get('content-type')?.startsWith('image/');
      let response = await cacheApi()?.match(url).catch(() => null);
      if (!isImage(response) && online) {
        response = await fetch(url, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {},
          signal: AbortSignal.timeout(4000) }).catch(() => null);
      }
      if (!isImage(response)) continue;
      if (response.headers.has('X-PiMedia-Art-Pending')) {
        // Navidrome returns the song's embedded cover while it looks up album art.
        embedded ||= response;
        continue;
      }
      await putMediaBlob(key, response);
      return key;
    }
    if (embedded) {
      await putMediaBlob(key, embedded);
      return key;
    }
    return '';
  }

  async function musicCoverObjectUrl(item) {
    const key = await cacheMusicCover(item);
    return key ? mediaObjectUrl(key) : '';
  }

  async function musicObjectUrl(itemOrId, { cover = true } = {}) {
    const item = typeof itemOrId === 'object' && itemOrId?.url ? itemOrId : await getMusic(itemOrId);
    if (!item || (item.owner && item.owner !== API.cacheIdentity())) throw new Error('Offline song is not saved');
    const url = await mediaObjectUrl(item.url || offlineMusicBlobKey(item.track_id));
    if (!url) throw new Error('Offline song data is missing. Download it again while online.');
    const coverObjectUrl = cover ? await musicCoverObjectUrl(item).catch(() => '') : await mediaObjectUrl(item.cover_url || offlineMusicCoverKey(item)).catch(() => '');
    return { item, url, coverObjectUrl };
  }

  async function exportMusic(itemOrId) {
    const result = await musicObjectUrl(itemOrId);
    const anchor = document.createElement('a');
    anchor.href = result.url;
    anchor.download = result.item.filename || 'offline-song.mp3';
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(result.url), 120000);
    return result.item;
  }

  // Movies and episodes: the server makes an H.264/AAC MP4 copy first (the
  // same browser-video copy Files uses), then the browser keeps that copy.
  // onProgress gets { phase: 'transcode' | 'save', progress, saved, total }.
  async function saveLibraryVideo(item, onProgress, options = {}) {
    const root = String(item?.root || '');
    const rel = String(item?.rel || item?.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!root || !rel) throw new Error('This video is missing its library path');
    const api = typeof API !== 'undefined' ? API : null;
    if (!api?.filesBrowserVideoLink) throw new Error('Atrium is not connected');
    await requestPersistentStorage();
    const label = item?.title || item?.filename || rel.split('/').pop() || 'Video';
    let saving = false;
    let stopped = false;
    const watchId = item?.jellyfin_id || undefined;
    const poll = async () => {
      while (!stopped && !saving) {
        try {
          const status = await api.filesBrowserVideoStatus(rel, root, watchId);
          if (!stopped && !saving) onProgress?.({ phase: 'transcode', progress: Math.max(2, Math.min(99, Number(status.progress || 2))), complete: !!status.complete });
        } catch { /* status is best effort */ }
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
    };
    poll();
    try {
      const data = await api.filesBrowserVideoLink(rel, root, { prefer_compatible_mp4: true, watch_id: watchId });
      const url = new URL(data.direct_url || data.url, location.origin).href;
      const outputName = data.filename || `${String(item?.filename || label).replace(/\.[^.]+$/, '')}.browser.mp4`;
      const outputType = data.content_type || 'video/mp4';
      return await saveFile({
        ...item,
        root,
        rel,
        title: label,
        filename: outputName,
        name: outputName,
        ext: extFromName(outputName) || 'mp4',
        type: outputType,
        browser_playable: true,
        browser_transcoded: !data.already_playable,
        original_ext: extFromName(item?.filename || rel),
        original_filename: item?.filename || rel.split('/').pop() || '',
      }, url, progress => {
        saving = true;
        const total = Number(progress.total || 1);
        const saved = Number(progress.saved || progress.bytes || 0);
        onProgress?.({ phase: 'save', saved, total, progress: Math.round((saved / Math.max(1, total)) * 100) });
      }, {
        contentType: outputType,
        jobId: options.jobId,
        largeVideo: true,
        minBytes: 512 * 1024,
        blockedContentTypes: ['text/html', 'application/json', 'text/plain'],
        invalidMessage: 'Atrium could not create a browser-compatible video copy.',
      });
    } finally {
      stopped = true;
    }
  }

  function audiobookKey(itemOrId) {
    const value = typeof itemOrId === 'object' ? (itemOrId?.id || itemOrId?.rel || itemOrId?.title) : itemOrId;
    const clean = String(value || '').trim();
    return clean.startsWith('audiobook:') ? clean : `audiobook:${clean}`;
  }

  function audiobookCoverKey(itemOrId) {
    return `/__offline_audiobook_covers/${encodeURIComponent(audiobookKey(itemOrId))}`;
  }

  // An audiobook is one record listing its tracks; each track's audio lives
  // at /__offline_files/audiobooks/<rel>, which the service worker serves.
  async function saveAudiobook(book, tracks, onProgress) {
    const id = audiobookKey(book);
    const parts = (tracks || []).filter(track => track?.rel && track?.url);
    if (id === 'audiobook:' || !parts.length) throw new Error('This audiobook has no tracks to download');
    await requestPersistentStorage();
    const grandTotal = parts.reduce((sum, track) => sum + Number(track.size || 0), 0);
    let before = 0;
    const saved = [];
    for (const [index, track] of parts.entries()) {
      const rel = String(track.rel).replace(/\\/g, '/').replace(/^\/+/, '');
      const stableUrl = offlineFileBlobKey('audiobooks', rel);
      const token = localStorage.getItem('hl_token');
      const res = await fetch(track.url, { cache: 'reload', credentials: 'same-origin',
        headers: token ? { Authorization: 'Bearer ' + token } : undefined });
      if (!res.ok) throw new Error(`Could not download part ${index + 1} (${res.status})`);
      const type = res.headers.get('content-type') || preferredFileType(track, 'audio/mpeg');
      if (!String(type).toLowerCase().startsWith('audio/') && !String(type).toLowerCase().startsWith('video/mp4')) {
        throw new Error('The audiobook link returned a page instead of audio');
      }
      const report = progress => {
        const done = before + Number(progress.saved || 0);
        const total = Math.max(grandTotal, done, 1);
        onProgress?.({ saved: done, total, part: index + 1, parts: parts.length, progress: Math.round((done / total) * 100) });
      };
      const length = Number(res.headers.get('content-length'));
      let stored;
      if (/iPad|iPhone|iPod/.test(navigator.userAgent) && cacheApi() && res.status === 200 && length > 0) {
        await cachePutResponse(stableUrl, res);
        stored = { size: length };
        report({ saved: length });
      } else {
        stored = await cacheWithProgress(stableUrl, res, report, type, Number(track.size || 0));
      }
      if (!stored) {
        const blob = await blobWithProgress(res, report, Number(track.size || 0));
        stored = await putMediaBlobRecord(stableUrl, blob, type);
        await cachePut(stableUrl, new Response(blob, { headers: { 'Content-Type': type, 'Accept-Ranges': 'bytes' } })).catch(() => false);
      }
      const size = Number(stored.size || track.size || 0);
      before += size;
      saved.push({ rel, title: track.title || track.filename || `Part ${index + 1}`, filename: track.filename || rel.split('/').pop(), url: stableUrl, size, type });
    }
    let coverKey = '';
    // Only same-origin artwork: the page's CSP blocks fetches to cover sites.
    const sameOriginCover = (() => {
      try { return !!book?.coverUrl && new URL(book.coverUrl, location.origin).origin === location.origin; } catch { return false; }
    })();
    if (sameOriginCover) {
      try {
        const res = await fetch(book.coverUrl, { credentials: 'same-origin' });
        if (res.ok && String(res.headers.get('content-type') || '').startsWith('image/')) {
          coverKey = audiobookCoverKey(id);
          await putMediaBlob(coverKey, res);
        }
      } catch { /* the audio is still useful without artwork */ }
    }
    const now = Math.floor(Date.now() / 1000);
    const record = plainJson({
      id,
      kind: 'audiobook',
      book_id: String(book?.id || ''),
      title: book?.title || 'Audiobook',
      author: book?.author || '',
      cover_url: coverKey,
      tracks: saved,
      size: saved.reduce((sum, track) => sum + track.size, 0),
      saved_at: now,
      updated_at: now,
    });
    await storeOp(AUDIOBOOK_STORE, 'readwrite', store => store.put(record));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'audiobook', id } }));
    return record;
  }

  async function getAudiobook(itemOrId) {
    return await storeOp(AUDIOBOOK_STORE, 'readonly', store => requestResult(store.get(audiobookKey(itemOrId))));
  }

  async function listAudiobooks() {
    return await storeOp(AUDIOBOOK_STORE, 'readonly', store => requestResult(store.getAll()))
      .then(rows => (rows || []).sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0)));
  }

  async function removeAudiobook(itemOrId) {
    const existing = await getAudiobook(itemOrId);
    if (!existing) return false;
    for (const url of [...(existing.tracks || []).map(track => track.url), existing.cover_url].filter(Boolean)) {
      await cacheDelete(url).catch(() => false);
      await deleteMediaBlob(url).catch(() => false);
    }
    await storeOp(AUDIOBOOK_STORE, 'readwrite', store => store.delete(existing.id));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'audiobook', id: existing.id, removed: true } }));
    return true;
  }

  // Playable URLs for a saved audiobook's tracks: blob URLs, so playback works
  // with or without the service worker.
  async function audiobookTrackUrls(itemOrId) {
    const item = itemOrId?.tracks ? itemOrId : await getAudiobook(itemOrId);
    if (!item) throw new Error('Offline audiobook is not saved');
    const urls = [];
    for (const track of item.tracks || []) {
      const url = await mediaObjectUrl(track.url);
      if (!url) throw new Error('Offline audiobook data is missing. Download it again while online.');
      urls.push(url);
    }
    const coverObjectUrl = item.cover_url ? await mediaObjectUrl(item.cover_url).catch(() => '') : '';
    return { item, urls, coverObjectUrl };
  }

  async function getFile(rootOrId, path = '') {
    const id = String(rootOrId || '').startsWith('file:') ? rootOrId : fileKey(rootOrId, path);
    return await storeOp(FILE_STORE, 'readonly', store => requestResult(store.get(id)));
  }

  async function listFiles() {
    return await storeOp(FILE_STORE, 'readonly', store => requestResult(store.getAll()))
      .then(rows => (rows || []).filter(row => !row.youtube_owner || row.youtube_owner === API.cacheIdentity()).sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0)));
  }

  async function removeLargeVideo(name) {
    try { await (await navigator.storage.getDirectory()).removeEntry(name); }
    catch { /* a missing file has already been removed */ }
  }

  async function largeVideoFile(name) {
    try {
      const directory = await navigator.storage.getDirectory();
      return await (await directory.getFileHandle(name)).getFile();
    } catch {
      throw new Error('Offline file data is missing. Save it again while online.');
    }
  }

  async function removeFile(rootOrId, path = '') {
    const existing = await getFile(rootOrId, path);
    if (!existing) return false;
    const url = existing.url || offlineFileBlobKey(existing.root, existing.rel);
    await discardVideo(existing);
    await cacheDelete(url).catch(() => false);
    await deleteMediaBlob(url).catch(() => false);
    await videoCoverTasks.get(url + '.cover')?.catch(() => {});
    await deleteMediaBlob(url + '.cover').catch(() => false);
    await storeOp(FILE_STORE, 'readwrite', store => store.delete(existing.id));
    window.dispatchEvent(new CustomEvent('pimedia:offline-downloads-changed', { detail: { kind: 'file', id: existing.id, removed: true } }));
    return true;
  }

  async function savedVideoBlob(item) {
    if (item.opfsName) return await largeVideoFile(item.opfsName);
    if (item.chunkKeys?.length) {
      const parts = [];
      let size = 0;
      for (const key of item.chunkKeys) {
        const record = await getMediaBlob(key);
        const part = record?.blob || record?.buffer;
        if (!part) throw new Error('Offline video data is missing. Save it again while online.');
        parts.push(part);
        size += part.size ?? part.byteLength;
      }
      if (size !== item.size) throw new Error('Offline video data is incomplete. Save it again while online.');
      return new Blob(parts, { type: item.type || 'video/mp4' });
    }
    const cached = await mediaResponse(item.url || offlineFileBlobKey(item.root, item.rel));
    if (!cached) throw new Error('Offline file data is missing. Save it again while online.');
    return await cached.blob();
  }

  async function fileObjectUrl(record) {
    const item = record?.id ? record : await getFile(record?.root || record, record?.rel || '');
    if (!item) throw new Error('Offline file is not saved');
    let blob = await savedVideoBlob(item);
    const type = preferredFileType(item, blob.type || item.type || '');
    if (type && blob.type !== type) {
      blob = new Blob([blob], { type });
    }
    return { item, url: URL.createObjectURL(blob), type: blob.type || type || item.type || '' };
  }

  async function shareFile(record) {
    const item = record?.id ? record : await getFile(record?.root || record, record?.rel || '');
    if (!item) throw new Error('Offline file is not saved');
    const blob = await savedVideoBlob(item);
    const filename = item.filename || item.title || 'offline-video';
    const type = preferredFileType(item, blob.type || item.type || '') || 'application/octet-stream';
    const file = new File([blob], filename, { type, lastModified: Date.now() });
    if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
      await navigator.share({ files: [file], title: filename });
      return { item, shared: true };
    }
    const objectUrl = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 120000);
    return { item, shared: false };
  }

  async function openBook(record) {
    const item = record?.id ? record : await getBook(record?.rel || record);
    if (!item) throw new Error('Offline book is not saved');
    const cached = await mediaResponse(item.url || bookUrl(item.rel));
    if (!cached) throw new Error('Offline book file is missing. Save it again while online.');
    const blob = await cached.blob();
    const objectUrl = URL.createObjectURL(blob);
    const opened = window.open(objectUrl, '_blank', 'noopener,noreferrer');
    if (!opened) {
      const a = document.createElement('a');
      a.href = objectUrl;
      a.download = item.filename || `${item.title || 'book'}.${item.ext || 'epub'}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(objectUrl), 120000);
    return item;
  }

  async function bookObjectUrl(record) {
    const item = record?.id ? record : await getBook(record?.rel || record);
    if (!item) throw new Error('Offline book is not saved');
    const cached = await mediaResponse(item.url || bookUrl(item.rel));
    if (!cached) throw new Error('Offline book file is missing. Save it again while online.');
    const blob = await cached.blob();
    return { item, url: URL.createObjectURL(blob), type: blob.type || '' };
  }

  async function bookReaderUrl(record) {
    const item = record?.id ? record : await getBook(record?.rel || record);
    if (!item) throw new Error('Offline book is not saved');
    const url = item.url || bookUrl(item.rel, 'inline');
    const cached = await mediaResponse(url);
    if (!cached) throw new Error('Offline book file is missing. Save it again while online.');
    // mediaResponse can recover an older download from IndexedDB when Cache
    // Storage was previously evicted. Put it back so the service worker can
    // answer the iframe request while the PWA is offline.
    await cachePutResponse(url, cached.clone()).catch(() => false);
    // Keep the in-app reader on a same-origin URL. In an installed iOS PWA,
    // navigating an iframe to a blob: EPUB/PDF can be handed to Apple Books.
    // The service worker serves this URL from OFFLINE_MEDIA_CACHE instead.
    return { item, url, type: cached.headers.get('content-type') || '' };
  }

  async function bookArrayBuffer(record) {
    const item = record?.id ? record : await getBook(record?.rel || record);
    if (!item) throw new Error('Offline book is not saved');
    const cached = await mediaResponse(item.url || bookUrl(item.rel));
    if (!cached) throw new Error('Offline book file is missing. Save it again while online.');
    return { item, buffer: await cached.arrayBuffer(), type: cached.headers.get('content-type') || '' };
  }

  async function estimate() {
    if (!navigator.storage?.estimate) return null;
    return await navigator.storage.estimate();
  }

  return {
    init: openDb,
    imageUrl,
    mangaKey,
    mangaCoverKey,
    bookKey,
    fileKey,
    bookUrl,
    mediaObjectUrl,
    mangaCoverObjectUrl,
    saveMangaChapter,
    requestPersistentStorage,
    getMangaChapter,
    listMangaChapters,
    removeMangaChapter,
    saveBook,
    getBook,
    listBooks,
    bookCoverObjectUrl,
    audiobookCoverObjectUrl,
    removeBook,
    saveFile,
    getFile,
    listFiles,
    removeFile,
    fileObjectUrl,
    videoCoverObjectUrl,
    youtubeCoverObjectUrl,
    shareFile,
    musicKey,
    saveMusic,
    savePodcast,
    listPodcasts,
    getPodcast,
    removePodcast,
    saveMusicBatch,
    getMusic,
    listMusic,
    removeMusic,
    reconcileMusic,
    musicObjectUrl,
    musicCoverObjectUrl,
    exportMusic,
    saveLibraryVideo,
    resumeNativeTransfers,
    audiobookKey,
    saveAudiobook,
    getAudiobook,
    listAudiobooks,
    removeAudiobook,
    audiobookTrackUrls,
    openBook,
    bookObjectUrl,
    bookReaderUrl,
    bookArrayBuffer,
    estimate,
  };
})();

window.PiMediaOffline = PiMediaOffline;
window.addEventListener?.('pimedia:auth-ready', () => PiMediaOffline.reconcileMusic());
window.addEventListener?.('pimedia:music-changed', () => PiMediaOffline.reconcileMusic());
