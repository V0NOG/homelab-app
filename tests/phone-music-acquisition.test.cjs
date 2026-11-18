const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const apiSource = fs.readFileSync('frontend/js/api.js', 'utf8');
const rank = vm.runInNewContext('(' + apiSource.slice(apiSource.indexOf('  function rankMusicSources'), apiSource.indexOf('  function token()')).trim() + ')');
function harness(platform, api, app = {}) {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({ window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} }, localStorage: { getItem: () => null },
    navigator: { userAgent: platform }, setTimeout: () => 0, clearTimeout() {}, URLSearchParams,
    API: { cacheIdentity: () => 'jennc', musicRankSources: rank, ...api } });
  vm.runInContext(source.slice(0, end) + 'window.test = { R, SH, D, LISTS, S, handleAct, openSheet, sheetHTML, needsYou };' + source.slice(end), context);
  context.window.Alpine = { store: () => app };
  return context.window.test;
}
for (const platform of ['iPhone', 'Android']) {
  test(`${platform} searches the catalogue before sources and adds the selected song with full identity`, async () => {
    const calls = [], requests = [];
    const song = { id: 'track-1', type: 'track', title: 'Breathe', track: 'Breathe', artist: 'The Prodigy', album: 'The Fat of the Land', duration: 336, artworkUrl: '/cover.jpg' };
    const phone = harness(platform, {
      musicCatalogSearch: async q => { calls.push('catalog:' + q); return { results: [song] }; },
      musicProviders: async () => ({ providers: [{ id: 'youtube' }] }),
      musicSearch: async q => { calls.push('source:' + q); return { results: [
        { title: 'The Prodigy - Breathe (Live)', url: 'https://youtu.be/live', duration: 336 },
        { title: 'The Prodigy - Breathe (Official Audio)', url: 'https://youtu.be/studio', uploader: 'The Prodigy - Topic', duration: 336 },
      ] }; },
      musicRequest: async (...args) => { requests.push(args); return { request_id: 'queued' }; },
    });
    phone.R.musicfind.body({ q: 'Breathe' });
    await new Promise(setImmediate);
    assert.deepEqual(calls, ['catalog:Breathe']);
    assert.match(phone.R.musicfind.body({}), /The Fat of the Land/);
    const p = { k: 'mcatalog:Breathe', i: 0 };
    assert.match(phone.R.musicfind.body({}), /data-sheet="musicchoices"/);
    phone.openSheet('musicchoices', p);
    assert.match(phone.SH.musicchoices(p).body, /Finding the recommended source/);
    await new Promise(setImmediate);
    assert.match(phone.sheetHTML('musicchoices', p), /class="sheet med".*Add to Library.*Preview.*Choose Source/s);
    const html = phone.R.musicsources.body(p);
    assert.match(html, /Recommended.*\+ Library/s);
    assert.deepEqual(calls, ['catalog:Breathe', 'source:The Prodigy Breathe']);
    const key = Object.keys(phone.LISTS).find(k => k.startsWith('msources:'));
    assert.equal(phone.LISTS[key][0].url, 'https://youtu.be/studio');
    phone.openSheet('getmusic', { k: key, i: 0 });
    assert.match(phone.SH.getmusic().body, /Add to library/);
    phone.LISTS[key].reverse();
    phone.handleAct('mreq', {});
    await new Promise(setImmediate);
    assert.equal(requests.length, 1);
    assert.equal(requests[0][0], 'https://youtu.be/studio');
    assert.deepEqual(JSON.parse(JSON.stringify(requests[0][3].recommendation)), {
      artist: 'The Prodigy', track: 'Breathe', album: 'The Fat of the Land', id: 'track-1', source: 'itunes_catalog', requestType: 'track', duration: 336,
    });
  });
  test(`${platform} uses the native-style storage sheet and clears the warning from Home and notifications`, async () => {
    const dismissed = [];
    const alert = { id: 'storage-media', target: 'storage', title: 'NAS is getting full', message: '95% full' };
    const app = { activitySummary: { alerts: 1, alertItems: [alert] }, notifications: [{ route: { nasStorage: '95% full', alertId: alert.id } }], _saveNotifications() {} };
    const phone = harness(platform, {
      storageCategories: async () => ({ disk: { free_bytes: 1e9, used_pct: 95 }, categories: [{ name: 'Music', exists: true, size_bytes: 4e9 }] }),
      activityDismissAttention: async id => { dismissed.push(id); },
    }, app);
    phone.D.dash = { status: 'ok', t: Date.now(), v: { alerts: [alert] } };
    assert.match(phone.needsYou(), /NAS is getting full/);
    phone.handleAct('nasreview', { id: alert.id, message: alert.message });
    phone.SH.nasreview(phone.S.sheet.p);
    await new Promise(setImmediate);
    const html = phone.sheetHTML('nasreview', phone.S.sheet.p);
    assert.match(html, /class="sheet med"/);
    assert.match(html, /Space by category.*Music.*Clear from Home/s);
    await phone.handleAct('nasdismiss', { id: alert.id });
    assert.deepEqual(dismissed, ['alert:storage-media']);
    assert.doesNotMatch(phone.needsYou(), /NAS is getting full/);
    assert.equal(app.notifications.length, 0);
    assert.equal(app.activitySummary.alerts, 0);
  });
}
