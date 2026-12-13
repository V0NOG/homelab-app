const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('mobile Playback saves the quality selected in its bottom sheet', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  let quality = 1080;
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    PiMediaYouTubeDownloadQuality: { options: [720, 1080, 1440, 2160], get: () => quality, set: height => { quality = height; } },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { playback: R.setplay, sheet: SH.youtubequality, handleAct, state: S, dec };' + source.slice(end), context);
  const phone = context.window.test;
  assert.match(phone.playback.body(), /data-sheet="youtubequality".*1080p/s);
  assert.match(phone.sheet().body, /1080p.*qualitySelected.*Selected/s);
  phone.state.sheet = { n: 'youtubequality' };
  phone.handleAct('youtube-quality', phone.dec('height:2160'));
  assert.equal(quality, 2160);
  assert.equal(phone.state.sheet, null);
  assert.match(phone.playback.body(), /data-sheet="youtubequality".*4K/s);
});

test('mobile book downloads keep the current search and update only the selected edition', async () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  let finishDownload;
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout() {},
    API: { cacheIdentity: () => 'viewer', booksDownload: () => new Promise(resolve => { finishDownload = resolve; }) },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { books: R.bookfind, data: D, handleAct, openSheet, SH };' + source.slice(end), context);
  const { books, data, handleAct, openSheet, SH } = context.window.test;
  const query = { q: 'Dune' };
  data['bsearch:Dune'] = { status: 'ok', t: Date.now(), v: { items: [
    { title: 'Dune', author: 'Frank Herbert', source: 'oceanofpdf', id: 'dune', extension: 'epub', download_url: 'https://example.test/dune.epub' },
    { title: 'Dune', author: 'Frank Herbert', source: 'oceanofpdf', id: 'dune', extension: 'pdf', download_url: 'https://example.test/dune.pdf' },
  ] } };
  assert.match(books.body(query), /catalog-cover\?search_result=true&amp;title=Dune&amp;author=Frank\+Herbert/);
  openSheet('getbook', { k: 'bsearch:Dune', i: 0 });
  assert.equal(SH.getbook().title, 'Get this book');
  assert.equal(SH.getbook().size, undefined);
  assert.equal(finishDownload, undefined);
  handleAct('bookget', {});
  assert.match(books.body(query), /Getting….*PDF.*>Get</s);
  finishDownload({ success: true });
  await Promise.resolve();
  assert.match(books.body(query), /Downloaded.*PDF.*>Get</s);
  assert.doesNotMatch(books.body(query), /Getting…/);
});

test('the iPhone inbox only offers Allow before native notification permission is decided', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: { webkit: { messageHandlers: { atriumNotificationPermission: {} } } },
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    API: { cacheIdentity: () => 'viewer' },
  });
  vm.runInContext(source.slice(0, end) + 'window.inbox = R.bell.body;' + source.slice(end), context);
  const app = { offlineMode: true, nativeNotificationPermission: null };
  context.window.Alpine = { store: () => app };
  const inbox = context.window.inbox;
  assert.doesNotMatch(inbox(), /Allow device notifications/);
  app.nativeNotificationPermission = 'default';
  assert.match(inbox(), /Allow device notifications/);
  app.nativeNotificationPermission = 'granted';
  assert.doesNotMatch(inbox(), /Allow device notifications|Notification settings/);
  app.nativeNotificationPermission = 'denied';
  assert.match(inbox(), /Notification settings/);
  assert.doesNotMatch(inbox(), /Allow device notifications/);
});

test('iPhone download progress and completion use the Classic Banner header', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    API: { cacheIdentity: () => 'viewer' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { downloadNoticeHTML, toastHTML, notificationRows };' + source.slice(end), context);
  const job = { id: 'test-download', kind: 'video', title: 'Iron Man', artwork: '/cover.png', status: 'active', progress: 64 };
  context.window.Alpine = { store: () => ({ items: [job] }) };
  const { downloadNoticeHTML, toastHTML, notificationRows } = context.window.test;
  assert.match(downloadNoticeHTML(), /phoneNoticeSurface.*data-go="dl"/s);
  assert.match(downloadNoticeHTML(), /classicNoticeHeader.*Atrium.*now/s);
  assert.match(downloadNoticeHTML(), /Iron Man.*64%.*width:64%/s);
  assert.match(downloadNoticeHTML(), /src="\/cover\.png"/);
  job.progress = 1;
  assert.match(downloadNoticeHTML(), /downloadPending/);
  assert.doesNotMatch(downloadNoticeHTML(), /downloadNoticePercent/);
  assert.match(toastHTML({ m: job.title, detail: 'Ready offline', art: job.artwork }), /phoneNoticeSurface.*noticeToastHeader.*Dismiss notification.*noticeToastBody.*\/cover\.png.*Iron Man.*Ready offline/s);
  assert.match(toastHTML({ m: 'Download complete' }), /classicNoticeHeader.*Atrium.*Download complete/s);
  assert.match(notificationRows([{ title: job.title, detail: 'Ready offline' }]), /phoneNoticeCard phoneNoticeSurface glass/);
});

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

test('offline Music preserves its album and playlist pages using saved artwork and playlist order', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const app = { offlineMode: true };
  const api = { cacheIdentity: () => 'listener', musicAlbumName: name => name, naviCoverUrl: () => '/online-cover' };
  const context = vm.createContext({
    window: {}, document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: key => key === 'pimedia.saved-playlists:listener'
      ? JSON.stringify([{ id: '1', name: 'Favourites', tracks: ['20', '100', '10'] }]) : null },
    navigator: { userAgent: 'iPhone' }, API: api,
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { appHTML, data: D, songRow };' + source.slice(end), context);
  const { appHTML, data, songRow } = context.window.test;
  context.window.Alpine = { store: name => name === 'app' ? app : null };
  data.offline = { status: 'ok', t: Date.now(), v: { rows: [
    { k: 'music', art: 'blob:one', item: { track_id: '10', title: 'First song', album: 'Album A', albumId: 'a', track: 1 } },
    { k: 'music', art: 'blob:two', item: { track_id: '20', title: 'Second song', album: 'Album A', albumId: 'a', track: 2 } },
  ] } };
  assert.match(appHTML('musiclib', { kind: 'albums' }), /blob:one.*Album A/s);
  assert.match(appHTML('album', { id: 'a' }), /First song.*Second song/s);
  assert.match(appHTML('musiclib', { kind: 'playlists' }), /Favourites/);
  assert.match(appHTML('playlist', { id: '1' }), /blob:two.*Second song.*First song/s);
  app.offlineMode = false;
  assert.doesNotMatch(songRow({ id: '10', title: 'First song' }, 0, 'all'), /aria-label="Save offline"/);
  assert.match(songRow({ id: '100', title: 'Unsaved' }, 0, 'all'), /data-act="songsave".*aria-label="Save offline"/);
});

test('movie Get shows progress, blocks duplicate taps, and offers Downloads after acceptance', async () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  let submit;
  let requests = 0;
  let submittedCategory;
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    setTimeout() {},
    clearTimeout() {},
    API: {
      cacheIdentity: () => 'viewer',
      torrentDownload: (_magnet, _title, category) => { submittedCategory = category; requests++; return new Promise(resolve => { submit = resolve; }); },
    },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { S, SH, getRelease, downloadsBadge };' + source.slice(end), context);
  const { S, SH, getRelease, downloadsBadge } = context.window.test;
  const p = { mt: 'Iron Man', cat: 'all' };
  S.sheet = { n: 'getrel', p, item: { magnet: 'magnet:test', category: 'all' } };
  assert.equal(SH.getrel(p).size, undefined);
  const first = getRelease();
  assert.match(SH.getrel(p).body, /disabled aria-busy="true".*Adding to Downloads/s);
  await getRelease();
  assert.equal(requests, 1);
  assert.equal(submittedCategory, 'movies');
  S.sheet = null;
  submit({ id: 'queued-one', status: 'queued' });
  await first;
  assert.equal(S.toast.m, 'Added to Downloads');
  assert.equal(S.toast.btn, 'View downloads');
  assert.equal(downloadsBadge(), '1');

  context.API.torrentDownload = async () => {
    throw Object.assign(new Error('Already in your library'), { status: 409 });
  };
  S.sheet = { n: 'getrel', p, item: { magnet: 'magnet:test' } };
  await getRelease();
  assert.match(SH.getrel(p).body, /role="alert">Already in your library.*data-act="getrel" disabled/s);
});

test('phone download details show move progress and offer Review only when needed', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const stores = { app: { user: { role: 'user' } } };
  const Alpine = { store(name, value) { if (value) stores[name] = value; return stores[name]; } };
  const context = vm.createContext({
    Alpine, window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null }, navigator: { userAgent: 'iPhone' },
    API: { cacheIdentity: () => 'viewer' },
  });
  const app = fs.readFileSync('frontend/js/app.js', 'utf8');
  vm.runInContext(app.slice(app.indexOf("  Alpine.store('queue', {"), app.indexOf("  Alpine.store('offlineDownloads', {")), context);
  vm.runInContext(source.slice(0, end) + 'window.test = { details: R.dlx.body, data: D };' + source.slice(end), context);
  context.window.Alpine = Alpine;
  const { details, data } = context.window.test;
  const item = { id: 'anime', title: 'Fixture anime', status: 'ready', ui_state: 'review', auto_move_pending: true };
  data.torrents = { status: 'ok', t: Date.now(), v: { queue: [item] } };
  assert.match(details({ id: item.id }), /Waiting to move/);
  assert.doesNotMatch(details({ id: item.id }), />Review</);
  Object.assign(item, { status: 'moving', ui_state: 'active', move_file_count: 3, move_file_total: 12 });
  assert.match(details({ id: item.id }), /3 of 12 files moved/);
  Object.assign(item, { status: 'ready_for_review', ui_state: 'review', auto_move_pending: false,
    move_interrupted: true, review_reason: 'The move stopped before it finished.' });
  assert.match(details({ id: item.id }), /Move interrupted.*The move stopped before it finished.*>Review</s);
});

test('the top navbar badge counts active server downloads and device saves, then clears finished items', () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const stores = {
    app: {},
    queue: { torrentItems: [{ id: 'movie', ui_state: 'active' }, { ui_state: 'paused' }, { ui_state: 'review' }] },
    offlineDownloads: { items: [{ id: 'song', status: 'active' }] },
  };
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    API: { cacheIdentity: () => 'viewer' },
  });
  vm.runInContext(source.slice(0, end) + 'window.test = rootActs;' + source.slice(end), context);
  context.window.Alpine = { store: key => stores[key] };
  const badge = () => context.window.test('home').find(action => action.go === 'dl').badge;
  assert.equal(badge(), '2');
  stores.app.offlineMode = true;
  assert.equal(badge(), '1');
  stores.app.offlineMode = false;
  stores.offlineDownloads.items[0].status = 'done';
  stores.queue.torrentItems[0].ui_state = 'done';
  assert.equal(badge(), '');
});

test('native reconnect shares an in-flight health check and ignores its result after going offline', async () => {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  const methods = source.slice(source.indexOf('    syncServer() {'), source.indexOf('    async doLogin('));
  const messages = [];
  const context = vm.createContext({
    window: { webkit: { messageHandlers: {
      atriumServerSettings: {}, atriumConnection: { postMessage: state => messages.push(state) },
    } } },
    navigator: { onLine: true }, document: { hidden: false },
    clearTimeout() {},
  });
  vm.runInContext('window.server = ({' + methods + '})', context);
  const server = context.window.server;
  let checks = 0;
  let respond;
  server._checkServerReachable = () => {
    checks++;
    return new Promise(resolve => { respond = resolve; });
  };
  server._enterOfflineMode = () => { server.offlineMode = true; };
  server._leaveOfflineMode = () => { server.offlineMode = false; };
  server.showTab = () => {};

  const initial = server.syncServer();
  const concurrent = server.syncServer();
  assert.equal(checks, 1);
  await server._handleNetworkChange(false);
  respond(true);
  assert.equal(await initial, false);
  assert.equal(await concurrent, false);
  assert.equal(server.offlineMode, true);

  const recovery = server.syncServer();
  respond(true);
  assert.equal(await recovery, true);
  assert.equal(server.offlineMode, false);
  assert.deepEqual(messages, ['checking', 'checking']);
});

test('Home pull sync starts only at the top and refreshes all Home sources', async () => {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  let syncs = 0;
  const calls = [];
  const nameMap = ['watchHome', 'activityDashboard', 'audiobooksLibrary', 'naviRecentlyAdded', 'mangaLibrary'];
  const api = Object.fromEntries(nameMap.map(name => [name, fresh => { calls.push([name, fresh]); return {}; }]));
  const context = vm.createContext({
    window: {},
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    localStorage: { getItem: () => null },
    navigator: { userAgent: 'iPhone' },
    API: api,
  });
  vm.runInContext(source.slice(0, end) + 'window.test = { onTouchStart, onTouchMove, onTouchEnd };' + source.slice(end), context);
  context.window.Alpine = { store: key => key === 'app' ? { syncServer: async () => { syncs++; return true; } } : null };
  const gesture = context.window.test;
  const scroller = { scrollTop: 12, querySelector: () => ({ style: { setProperty() {}, removeProperty() {} } }) };
  const target = { closest: selector => selector === '.scroll' ? scroller : null };
  const touch = y => ({ clientX: 100, clientY: y });
  const pull = (distance, type = 'touchend') => {
    gesture.onTouchStart({ touches: [touch(100)], composedPath: () => [target] });
    gesture.onTouchMove({ touches: [touch(100 + distance)], cancelable: true, preventDefault() {} });
    gesture.onTouchEnd({ changedTouches: [touch(100 + distance)], type });
  };

  pull(100);
  scroller.scrollTop = 0;
  pull(45);
  pull(120, 'touchcancel');
  assert.equal(syncs, 0);
  pull(100);
  pull(100);
  assert.equal(syncs, 1);
  await new Promise(setImmediate);
  assert.deepEqual(calls.map(([name]) => name).sort(), [...nameMap].sort());
  assert.equal(calls.filter(([, fresh]) => fresh === true).length, 3);
});


test('locking native iPhone does not mark it offline and waking invalidates the suspended health check',async()=>{
  const source=fs.readFileSync('frontend/js/app.js','utf8');const methods=source.slice(source.indexOf('    _suspendNativeNetwork() {'),source.indexOf('    async doLogin('));
  const messages=[];const doc={hidden:false};const ctx=vm.createContext({document:doc,navigator:{onLine:true},window:{webkit:{messageHandlers:{atriumServerSettings:{},atriumConnection:{postMessage:value=>messages.push(value)}}}},clearTimeout(){}});
  vm.runInContext('window.state=({'+methods+'})',ctx);const s=ctx.window.state;
  let reply,checks=0;s._checkServerReachable=()=>{checks++;return new Promise(resolve=>reply=resolve);};s._stopEventStream=()=>{};s._leaveOfflineMode=()=>{s.offlineMode=false;};s._enterOfflineMode=()=>{s.offlineMode=true;};
  s.offlineMode=false;const old=s.syncServer();doc.hidden=true;s._suspendNativeNetwork();reply(false);await old;
  assert.equal(s.offlineMode,false);assert.equal(await s.syncServer(),false);assert.equal(checks,1);
  doc.hidden=false;const awake=s._resumeNativeNetwork();reply(true);assert.equal(await awake,true);assert.equal(s.offlineMode,false);assert.equal(checks,2);
  assert.equal(messages.includes('offline'),false);
});
