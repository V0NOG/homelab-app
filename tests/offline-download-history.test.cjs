const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('desktop controls clear selected failures without affecting active or finished downloads', () => {
  let downloads;
  let saved;
  const events = [];
  const rows = ['failed', 'interrupted', 'active', 'done'].map(status => ({ id: status, status }));
  const ctx = vm.createContext({
    Alpine: { store(_name, value) { if (value) downloads = value; return downloads; } },
    API: { cacheIdentity: () => 'listener' },
    clearTimeout, setTimeout,
    localStorage: { getItem: () => JSON.stringify(rows), setItem: (_key, value) => { saved = JSON.parse(value); } },
    window: { dispatchEvent: event => events.push(event.type) },
    CustomEvent: class { constructor(type) { this.type = type; } },
  });
  const app = fs.readFileSync('frontend/js/app.js', 'utf8');
  vm.runInContext(app.slice(app.indexOf("  Alpine.store('offlineDownloads', {"), app.indexOf("  Alpine.store('mediaDetail', {")), ctx);
  downloads.upsert({ id: 'active', status: 'active' });
  events.length = 0;
  downloads.dismissFailed(['failed', 'active']);
  assert.deepEqual(Array.from(downloads.items, item => item.id), ['interrupted', 'active', 'done']);
  downloads.clearDone(false);
  assert.deepEqual(Array.from(downloads.items, item => item.id), ['interrupted', 'active']);
  downloads.dismissFailed(['interrupted']);
  assert.deepEqual(saved.map(item => item.id), ['active']);
  assert.deepEqual(events, Array(3).fill('pimedia:offline-downloads-changed'));
});
