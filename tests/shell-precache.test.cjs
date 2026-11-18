const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function install(failBatch = false) {
  const handlers = {};
  const batches = [];
  const cache = {
    async add(url) { assert.equal(url, '/index.html'); },
    async match() { return { text: async () => fs.readFileSync('frontend/index.html', 'utf8') }; },
    async addAll(urls) {
      batches.push(Array.from(urls));
      await new Promise(resolve => setImmediate(resolve));
      if (failBatch) throw new Error('asset unavailable');
    },
  };
  const context = vm.createContext({
    URL, encodeURIComponent,
    self: { location: { origin: 'https://atrium.test' }, addEventListener(type, handler) { handlers[type] = handler; } },
    caches: { async open() { return cache; } },
  });
  vm.runInContext(fs.readFileSync('frontend/sw.js', 'utf8'), context);
  let result;
  handlers.install({ waitUntil(promise) { result = promise; } });
  return { result, batches };
}

test('offline shell installs all assets in small batches without duplicate phone CSS', async () => {
  const { result, batches } = install();
  await result;
  assert(batches.length > 10);
  assert(batches.every(batch => batch.length <= 4));
  const urls = batches.flat();
  const paths = urls.map(url => new URL(url, 'https://atrium.test').pathname);
  assert.equal(paths.filter(path => path === '/css/pm3.css').length, 1);
  assert(urls.find(url => url.startsWith('/css/pm3.css?v=')));
  for (const path of ['/vendor/epub-0.3.93.min.js', '/vendor/jszip-3.10.1.min.js', '/js/views/offline-page.js', '/js/views/books.js', '/js/jam.js']) {
    assert(paths.includes(path), path);
  }
  assert(!paths.includes('/js/shader.js'));
});

test('a failed shell asset rejects installation rather than activating incomplete offline support', async () => {
  const { result, batches } = install(true);
  await assert.rejects(result, /asset unavailable/);
  assert.equal(batches.length, 1);
});
