const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('versioned brand assets load from the installed shell without a network or artwork cache', async () => {
  const handlers = {};
  const opened = [];
  const requests = [];
  const cached = { ok: true, source: 'installed-shell' };
  const context = {
    URL, console,
    self: { location: { origin: 'https://atrium.test' }, addEventListener: (name, fn) => { handlers[name] = fn; } },
    caches: { open: async name => {
      opened.push(name);
      return { match: async (request, options) => {
        requests.push({ url: request.url, options });
        assert.equal(options.ignoreSearch, true);
        return cached;
      } };
    } },
    fetch: async () => { throw new Error('Offline: network must not be needed'); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/sw.js'), 'utf8'), context);
  for (const asset of ['/img/atrium-logo.png', '/icons/apple-touch-icon.png', '/icons/pwa-512.png', '/favicon.svg', '/img/logo.svg', '/manifest.webmanifest']) {
    let response;
    handlers.fetch({ request: { method: 'GET', destination: 'image', url: `https://atrium.test${asset}?v=690` }, respondWith: p => { response = p; } });
    assert.equal(await response, cached);
  }
  assert.equal(requests.length, 6);
  assert.ok(opened.every(name => /^pimedia-shell-v\d+$/.test(name)));
});
