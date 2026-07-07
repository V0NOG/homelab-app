const PiMediaOffline = (() => {
  const DB_NAME = 'pimedia-offline-v1';
  const DB_VERSION = 2;
  const MANGA_STORE = 'manga_chapters';
  const BOOK_STORE = 'books';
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
      result = fn(store);
    });
  }

  function requestResult(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Offline request failed'));
    });
  }

  function mangaKey(source, chapterId) {
    return `manga:${source}:${chapterId}`;
  }

  function bookKey(path) {
    return `book:${String(path || '').replace(/\\/g, '/').replace(/^\/+/, '')}`;
  }

  function imageUrl(url) {
    if (!url) return '';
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

  async function saveMangaChapter({ series, chapter, pages }, onProgress) {
    if (!chapter?.source || !chapter?.source_id) throw new Error('Chapter is missing source metadata');
    if (!Array.isArray(pages) || !pages.length) throw new Error('Open the chapter online before saving it offline');
    const urls = pageUrls(pages);
    const cache = await caches.open(CACHE_NAME);
    let saved = 0;
    for (const url of urls) {
      const res = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
      if (!res.ok) throw new Error(`Could not save page ${saved + 1}`);
      await cache.put(url, res.clone());
      saved += 1;
      onProgress?.({ saved, total: urls.length });
    }
    const now = Math.floor(Date.now() / 1000);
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
      },
      chapter: { ...chapter },
      pages: (pages || []).map((page, index) => ({ ...page, index, offline_url: urls[index] || imageUrl(page.url) })),
      page_count: urls.length,
      saved_at: now,
      updated_at: now,
    };
    await storeOp(MANGA_STORE, 'readwrite', store => store.put(record));
    return record;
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
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(pageUrls(existing.pages).map(url => cache.delete(url)));
    await storeOp(MANGA_STORE, 'readwrite', store => store.delete(mangaKey(source, chapterId)));
    return true;
  }

  function bookUrl(path, disposition = 'inline') {
    const rel = String(path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    return `/api/v1/books/file?path=${encodeURIComponent(rel)}&disposition=${encodeURIComponent(disposition)}`;
  }

  function bookTitle(item) {
    return item?.name || item?.title || item?.filename || 'Book';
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
    const cache = await caches.open(CACHE_NAME);
    await cache.put(url, res.clone());
    const now = Math.floor(Date.now() / 1000);
    const record = {
      id: bookKey(rel),
      kind: 'book',
      title: bookTitle(item),
      filename: item?.filename || rel.split('/').pop() || bookTitle(item),
      rel,
      ext: item?.ext || (rel.split('.').pop() || '').toLowerCase(),
      size: Number(item?.size || 0),
      mtime: Number(item?.mtime || 0),
      url,
      saved_at: now,
      updated_at: now,
    };
    await storeOp(BOOK_STORE, 'readwrite', store => store.put(record));
    onProgress?.({ saved: 1, total: 1, bytes: record.size || 0 });
    return record;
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
    const cache = await caches.open(CACHE_NAME);
    await cache.delete(existing.url || bookUrl(existing.rel));
    await storeOp(BOOK_STORE, 'readwrite', store => store.delete(existing.id));
    return true;
  }

  async function openBook(record) {
    const item = record?.id ? record : await getBook(record?.rel || record);
    if (!item) throw new Error('Offline book is not saved');
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(item.url || bookUrl(item.rel));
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

  async function estimate() {
    if (!navigator.storage?.estimate) return null;
    return await navigator.storage.estimate();
  }

  return {
    init: openDb,
    imageUrl,
    mangaKey,
    bookKey,
    bookUrl,
    saveMangaChapter,
    getMangaChapter,
    listMangaChapters,
    removeMangaChapter,
    saveBook,
    getBook,
    listBooks,
    removeBook,
    openBook,
    estimate,
  };
})();

window.PiMediaOffline = PiMediaOffline;
