const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function apiHarness(ok = true, scan = true) {
  const calls = [], events = [];
  const storage = new Map([['hl_token', 'test-session']]);
  const player = { item: { id: 'song', provider: 'navidrome' }, queue: [{ id: 'song' }, { id: 'keep' }],
    close() { this.closed = true; this.item = null; this.queue = []; } };
  const context = vm.createContext({
    localStorage: { getItem: key => storage.get(key) || null, removeItem: key => storage.delete(key) },
    window: { Alpine: { store: () => player }, dispatchEvent: event => events.push(event) },
    CustomEvent: class { constructor(type, data) { this.type = type; this.detail = data.detail; } },
    setTimeout: () => 0, clearTimeout() {}, URLSearchParams, performance, location: { search: '', origin: 'http://test' },
    fetch: async (path, options) => { calls.push({ path, options }); return {
      ok, status: ok ? 200 : 403, json: async () => ok ? { scan_started: scan, file_id: 'local-file' } : { detail: 'Not your song' },
    }; },
  });
  vm.runInContext(fs.readFileSync('frontend/js/api.js', 'utf8') + '\nglobalThis.api = API;', context);
  return { api: context.api, calls, events, player, window: context.window };
}

test('deletion uses the Navidrome ID, clears queued playback and filters stale results', async () => {
  const { api, calls, events, player } = apiHarness();
  const result = await api.musicLibraryRemove({ id: 'song', file_id: 'local-file', source: 'navidrome', path: 'old.mp3' });
  assert.equal(result.scan_started, true);
  assert.equal(calls[0].path, '/api/v1/music/library/navidrome/song');
  assert.equal(calls[0].options.method, 'DELETE');
  assert.equal(player.closed, true);
  assert.deepEqual(Array.from(player.queue, row => row.id), ['keep']);
  assert.equal(events[0].type, 'pimedia:music-removed');
  const visible = api.musicLibraryVisible({ tracks: [{ id: 'song' }, { id: 'local-file' }, { id: 'keep' }, { id: 'song', offline: true }] });
  assert.deepEqual(Array.from(visible.tracks, row => row.id), ['keep', 'song']);
});

test('denied deletion leaves playback and library unchanged', async () => {
  const { api, events, player } = apiHarness(false);
  await assert.rejects(api.musicLibraryRemove({ id: 'song', source: 'navidrome' }), /Not your song/);
  assert.equal(events.length, 0);
  assert.equal(player.closed, undefined);
  assert.equal(api.musicLibraryVisible([{ id: 'song' }]).length, 1);
});

test('a rescan failure still removes the deleted song from the interface', async () => {
  const { api } = apiHarness(true, false);
  const result = await api.musicLibraryRemove({ id: 'song', source: 'navidrome' });
  assert.equal(result.scan_started, false);
  assert.equal(api.musicLibraryVisible([{ id: 'song' }]).length, 0);
});

for (const platform of ['iPhone', 'Android']) {
  test(`${platform} confirmation keeps the selected song and prevents double deletion`, async () => {
    const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
    let finish;
    const calls = [];
    const context = vm.createContext({
      window: {}, document: { documentElement: { dataset: {} }, addEventListener() {} },
      localStorage: { getItem: () => null }, navigator: { userAgent: platform },
      setTimeout: () => 0, clearTimeout() {},
      API: { musicLibraryRemove: song => { calls.push(song); return new Promise(resolve => { finish = resolve; }); } },
    });
    const end = source.lastIndexOf('})();');
    vm.runInContext(source.slice(0, end) + 'window.test = { SH, LISTS, handleAct, S };' + source.slice(end), context);
    const phone = context.window.test;
    phone.LISTS.all = [{ id: 'first', title: 'Wrong song' }, { id: 'second' }];
    phone.handleAct('songdeleteask', { k: 'all', i: 0 });
    assert.equal(calls.length, 0);
    assert.match(phone.SH.songdelete().body, /Wrong song/);
    phone.LISTS.all.reverse();
    phone.handleAct('songdelete', {});
    phone.handleAct('songdelete', {});
    assert.equal(calls.length, 1);
    assert.equal(calls[0].id, 'first');
    assert.match(phone.SH.songdelete().body, /Deleting/);
    finish({ scan_started: true });
    await new Promise(setImmediate);
    assert.equal(phone.S.sheet, null);
    assert.match(JSON.stringify(phone.S.toast), /Navidrome rescan started/);
  });
}

test('user deletion reports retained Immich accounts and individual service failures', () => {
  const { api } = apiHarness();
  const retained = api.adminUserDeleteFeedback({ success: true, results: {
    jellyfin: { ok: true, message: 'deleted' }, immich: { ok: true, retained: true, skipped: true },
  } });
  assert.equal(retained.warning, true);
  assert.match(retained.message, /Immich retained/);
  assert.match(retained.detail, /photos retained/);
  const failed = api.adminUserDeleteFeedback({ success: false, results: { navidrome: { ok: false, message: 'Unavailable' } } });
  assert.equal(failed.message, 'User deletion incomplete');
  assert.match(failed.detail, /Navidrome: Unavailable/);
  assert.equal(api.adminUserImmichOnly({ services: { jellyfin: { ok: false }, immich: { id: 'photo-user' } } }), true);
  assert.equal(api.adminUserImmichOnly({ services: { jellyfin: { id: 'media-user' }, immich: { id: 'photo-user' } } }), false);
});

test('completed reimport restores a reused Navidrome song ID and refreshes all library views', async () => {
  const { api, events } = apiHarness();
  await api.musicLibraryRemove({ id: 'same-id', source: 'navidrome' });
  assert.equal(api.musicLibraryVisible([{ id: 'same-id' }]).length, 0);
  api.musicLibraryChanged();
  assert.equal(api.musicLibraryVisible([{ id: 'same-id', album: 'Demon Days' }]).length, 1);
  assert.equal(events.at(-1).type, 'pimedia:music-changed');
});


test('server deletion also removes the downloaded audio and artwork on this device', async () => {
  const { api, window } = apiHarness();
  const removed = [];
  window.PiMediaOffline = { removeMusic: async id => removed.push(id) };
  await api.musicLibraryRemove({ id: 'song', source: 'navidrome' });
  assert.deepEqual(removed, ['song']);
});
