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
    fetch, AbortController, DOMException, TypeError, Blob, URL, Response, clearTimeout,
    setTimeout: (fn, ms) => setTimeout(fn, ms < 3000 ? 0 : ms),
    navigator: { storage: {} }, window: { dispatchEvent() {} }, CustomEvent: class {},
    location: { origin: 'http://pimedia.local' },
    API: { cacheIdentity: () => 'viewer' }, stores,
  });
  vm.runInContext(source.slice(0, begin) + `
    async function storeOp(name, mode, operation) {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name);
      return operation({ put: row => data.set(row.id, row), get: id => data.get(id), delete: id => data.delete(id) });
    }
    function requestResult(value) { return value; }
  ` + source.slice(end), ctx, { filename: path });
  return { api: ctx.window.PiMediaOffline, stores };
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
