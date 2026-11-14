const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Replace the storage boundary, leaving the download and reopen paths intact.
function offline(fetch) {
  const stores = new Map();
  const path = 'frontend/js/offline.js';
  const source = fs.readFileSync(path, 'utf8');
  const begin = source.indexOf('  async function storeOp(');
  const end = source.indexOf('  function plainJson(', begin);
  const ctx = vm.createContext({
    fetch, crypto: require('node:crypto').webcrypto, AbortController, AbortSignal, DOMException, TypeError, Blob, URL, URLSearchParams, Response, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms < 3000 ? 0 : ms),
    navigator: { storage: {}, onLine: true }, localStorage: { getItem: () => '' }, window: { dispatchEvent() {} }, CustomEvent: class {},
    location: { origin: 'http://pimedia.local' },
    API: {
      cacheIdentity: () => 'viewer', musicAlbumName: album => album || '',
      naviCoverUrl: id => '/api/v1/navidrome/cover/' + id,
      naviHiresCoverUrl: () => '/api/v1/navidrome/cover/_hd',
    },
    Alpine: { store: () => ({}) }, stores,
  });
  vm.runInContext(source.slice(0, begin) + `
    async function storeOp(name, mode, operation) {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name);
      return operation({ put: row => data.set(row.id, row), get: id => data.get(id), delete: id => data.delete(id) });
    }
    function requestResult(value) { return value; }
  ` + source.slice(end), ctx, { filename: path });
  return { api: ctx.window.PiMediaOffline, stores, navigator: ctx.navigator };
}

const partSize = 4 * 1024 * 1024;
const total = partSize + 9;
const video = { root: 'movies', rel: 'Iron Man.mp4', ext: 'mp4' };

function rangeResponse(start, partial = false) {
  const end = Math.min(start + partSize, total) - 1;
  return new Response(new Uint8Array(partial ? 1 : end - start + 1).fill(start ? 2 : 1), {
    status: 206,
    headers: { 'Content-Range': `bytes ${start}-${end}/${total}`, 'Content-Type': 'video/mp4', ETag: '"same-version"' },
  });
}

test('mobile save without OPFS retries only a failed chunk and opens offline', async () => {
  const requests = [];
  const { api, stores } = offline(async (url, { headers }) => {
    if (url.startsWith('blob:')) return fetch(url);
    requests.push(headers.Range);
    if (requests.length === 1) return rangeResponse(0);
    assert.equal(headers['If-Range'], '"same-version"');
    return rangeResponse(partSize, requests.length === 2);
  });
  const item = await api.saveFile(video, '/video', null, { largeVideo: true });
  assert.deepEqual(requests, [`bytes=0-${partSize - 1}`, `bytes=${partSize}-${total - 1}`, `bytes=${partSize}-${total - 1}`]);
  assert.equal(item.size, total);
  const { url } = await api.fileObjectUrl(item);
  const contents = new Uint8Array(await (await fetch(url)).arrayBuffer());
  URL.revokeObjectURL(url);
  assert.equal(contents.length, total);
  assert.equal(contents[partSize - 1], 1);
  assert.equal(contents[partSize], 2);
  await api.removeFile(item.id);
  assert.equal(stores.get('media_blobs').size, 0);
});

test('failed replacement preserves a previously saved copy and removes partial chunks', async () => {
  let fail = false;
  const { api, stores } = offline(async (_url, { headers }) => {
    const start = Number(headers.Range.split(/[=-]/)[1]);
    return fail && start ? new Response(null, { status: 503 }) : rangeResponse(start);
  });
  const initial = await api.saveFile(video, '/video', null, { largeVideo: true });
  fail = true;
  await assert.rejects(api.saveFile(video, '/video', null, { largeVideo: true }), /connection kept interrupting/);
  assert.equal((await api.getFile(initial.id)).chunkKeys[0], initial.chunkKeys[0]);
  assert.equal(stores.get('media_blobs').size, 2);
});


test('a saved movie, episode and YouTube video retain cover bytes after disconnecting', async () => {
  const requests = [];
  const { api, navigator } = offline(async url => {
    assert.equal(navigator.onLine, true, 'saved artwork must not need the network');
    requests.push(url);
    return new Response('image data', { headers: { 'Content-Type': 'image/jpeg' } });
  });
  const saved = [
    { ...video, poster_url: '/api/v1/watch/img/movie/primary' },
    { root: 'tv', rel: 'Episode.mp4', jellyfin_id: 'episode' },
    { root: 'youtube-viewer', rel: 'Video.mp4', youtube_id: 'aqz-KE-bpKQ' },
  ];
  for (const item of saved) URL.revokeObjectURL(await api.videoCoverObjectUrl(item));
  assert.equal(requests[0], '/api/v1/watch/img/movie/primary');
  assert.equal(requests[1], '/api/v1/watch/img/episode/primary');
  assert.match(requests[2], /^\/api\/v1\/downloads\/cover\?kind=video/);
  navigator.onLine = false;
  for (const item of saved) {
    const url = await api.videoCoverObjectUrl(item);
    assert.equal(await (await fetch(url)).text(), 'image data');
    URL.revokeObjectURL(url);
  }
  assert.equal(requests.length, 3);
});


test('saved music retains embedded artwork when catalogue art is unavailable', async () => {
  const coverBytes = 'embedded album artwork';
  const { api, navigator } = offline(async url => {
    if (url === '/track') return new Response(new Uint8Array(8192), { headers: { 'Content-Type': 'audio/mpeg' } });
    if (url.endsWith('/album-cover')) return new Response(coverBytes, {
      headers: { 'Content-Type': 'image/jpeg', 'X-PiMedia-Art-Pending': '1' },
    });
    if (url.endsWith('/_hd')) return new Response(null, { status: 404 });
    assert.fail('Unexpected request ' + url);
  });
  const record = await api.saveMusic({ id: 'song', title: 'Song', artist: 'Artist', coverArt: 'album-cover' }, '/track');
  navigator.onLine = false;
  const cover = await api.musicCoverObjectUrl(record);
  try { assert.equal(await (await fetch(cover)).text(), coverBytes); }
  finally { URL.revokeObjectURL(cover); }
});

test('manga saves retry a transient page error and isolate chapter images', async () => {
  let attempts = 0;
  const { api, navigator } = offline(async url => {
    assert.equal(url, '/api/v1/manga/image?url=https%3A%2F%2Fexample.test%2Fpage.jpg');
    if (++attempts === 1) return new Response('Unavailable', { status: 502 });
    return new Response('image data', { headers: { 'content-type': 'image/jpeg' } });
  });
  const download = id => api.saveMangaChapter({
    series: { title: 'A series' },
    chapter: { source: 'test', source_id: id },
    pages: [{ url: 'https://example.test/page.jpg' }],
  });
  const first = await download('one');
  const second = await download('two');
  assert.equal(attempts, 3);
  assert.notEqual(first.pages[0].offline_url, second.pages[0].offline_url);
  navigator.onLine = false;
  const image = await api.mediaObjectUrl(second.pages[0].offline_url);
  assert.equal(await (await fetch(image)).text(), 'image data');
  URL.revokeObjectURL(image);
});
