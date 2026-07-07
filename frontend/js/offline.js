const PiMediaOffline = (() => {
  const DB_NAME = 'pimedia-offline-v1';
  const DB_VERSION = 1;
  const MANGA_STORE = 'manga_chapters';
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
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Offline database unavailable'));
    });
    return dbPromise;
  }

  async function storeOp(mode, fn) {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(MANGA_STORE, mode);
      const store = tx.objectStore(MANGA_STORE);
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
    await storeOp('readwrite', store => store.put(record));
    return record;
  }

  async function getMangaChapter(source, chapterId) {
    return await storeOp('readonly', store => requestResult(store.get(mangaKey(source, chapterId))));
  }

  async function listMangaChapters() {
    return await storeOp('readonly', store => requestResult(store.getAll()))
      .then(rows => (rows || []).sort((a, b) => Number(b.saved_at || 0) - Number(a.saved_at || 0)));
  }

  async function removeMangaChapter(source, chapterId) {
    const existing = await getMangaChapter(source, chapterId);
    if (!existing) return false;
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(pageUrls(existing.pages).map(url => cache.delete(url)));
    await storeOp('readwrite', store => store.delete(mangaKey(source, chapterId)));
    return true;
  }

  async function estimate() {
    if (!navigator.storage?.estimate) return null;
    return await navigator.storage.estimate();
  }

  return {
    init: openDb,
    imageUrl,
    mangaKey,
    saveMangaChapter,
    getMangaChapter,
    listMangaChapters,
    removeMangaChapter,
    estimate,
  };
})();

window.PiMediaOffline = PiMediaOffline;
