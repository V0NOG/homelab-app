const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('dock choices remove shortcuts while preserving every Read shelf and the Notifications inbox', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { tabbar, pageTabs, rootActs, selectedPageTab };' + source.slice(end), context);
  context.window.Alpine = { store: () => ({ mobileDockChoices: { watch: false, music: false, books: false, manga: true } }) };
  const phone = context.window.test;
  const dock = phone.tabbar();
  assert.match(dock, /data-act="tab:home"/);
  assert.match(dock, /data-act="tab:read" data-p="seg:manga"/);
  assert.doesNotMatch(dock, /tab:watch|tab:music|seg:books/);
  assert.match(phone.pageTabs('read', { seg: 'manga' }), /Books.*Manga.*Audiobooks/s);
  assert.equal(phone.selectedPageTab('read', { seg: 'audio' }), 'audio');
  assert.ok(phone.rootActs('home').some(action => action.go === 'bell'));
});

test('audiobook detail uses the full-height backdrop when its cover is present', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { page: R.abook, data: D };' + source.slice(end), context);
  const { page, data } = context.window.test;
  assert.equal(page.hero({ i: 0 }), false);
  data.audio = { status: 'ok', v: [{ title: 'Dune', coverUrl: '/cover.png' }, { title: 'Foundation' }] };
  assert.equal(page.hero({ i: 0 }), true);
  assert.equal(page.hero({ i: 1 }), false);
  context.window.Alpine = { store: () => ({ offlineMode: true }) };
  assert.equal(page.hero({ i: 0 }), false);
});


test('the phone layout starts despite the saved classic layout choice and old URL switch', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const app = { authed: true, mobileSetupOpen: false };
  const window = { matchMedia: () => ({ matches: true }) };
  const context = vm.createContext({
    window,
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: key => key === 'pm3.off' ? 'true' : null },
    location: { search: '?pm3=0' },
    navigator: { userAgent: 'iPhone' },
    URLSearchParams,
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { wanted, appearance: R.appearance.body };' + source.slice(end), context);
  window.Alpine = { store: () => app };
  assert.equal(window.test.wanted(), true);
  assert.match(window.test.appearance(), /Dock shortcuts/);
  assert.doesNotMatch(window.test.appearance(), /old UI|classic phone layout|optout/i);
  app.mobileSetupOpen = true;
  assert.equal(window.test.wanted(), false);
});

test('Music Downloaded lists local songs directly, including when the server is offline', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    API: { cacheIdentity: () => 'test' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { appHTML, data: D };' + source.slice(end), context);
  const { appHTML, data } = context.window.test;
  const app = { offlineMode: false };
  context.window.Alpine = { store: name => name === 'app' ? app : null };
  data.naviAlbums = { status: 'error' };
  data.offline = { status: 'ok', t: Date.now(), v: { rows: [
    { k: 'video', t: 'Saved Film', item: {} },
    { k: 'music', t: 'Saved Track', s: 'Artist', art: 'blob:cover', item: { id: 'music:123' } },
  ] } };
  assert.match(appHTML('music', {}), /data-go="musiclib" data-p="kind:downloaded"/);
  for (const offlineMode of [false, true]) {
    app.offlineMode = offlineMode;
    const html = appHTML('musiclib', { kind: 'downloaded' });
    assert.match(html, /Saved Track/);
    assert.match(html, /blob:cover/);
    assert.match(html, /data-act="offopen" data-p="i:1"/);
    assert.match(html, /data-sheet="offdel" data-p="i:1"/);
    assert.doesNotMatch(html, /Saved Film|Saved on this iPhone/);
  }
});
