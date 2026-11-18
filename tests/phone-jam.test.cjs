const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Jam announces member departures once, and gives feedback when leaving or the host ends it', async () => {
  const messages = [], stores = { app: { user: { id: 'host' }, toast: message => messages.push(message) } };
  const context = vm.createContext({
    document: { addEventListener(_name, fn) { this.ready = fn; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } }, dispatchEvent() {}, addEventListener() {} },
    localStorage: { getItem: () => '', setItem() {} }, Event: class {}, Date, JSON, queueMicrotask() {},
    API: { jamLeave: async () => ({}), jamGet: async () => { throw { status: 410 }; } },
  });
  vm.runInContext(fs.readFileSync('frontend/js/jam.js', 'utf8'), context); context.document.ready();
  const jam = stores.jam;
  jam._clear = () => { jam.session = null; };
  const session = { id: 'room', isHost: true, members: [{ id: 'h', name: 'Host' }, { id: 'g', name: 'Guest' }], queue: [], revision: 1 };
  jam._set(session);
  jam._set({ ...session, members: session.members.slice(0, 1), revision: 2 });
  jam._set({ ...session, members: session.members.slice(0, 1), revision: 2 });
  assert.deepEqual(messages, ['Guest left the Jam']);
  await jam.leave();
  assert.equal(messages.at(-1), 'You ended the Jam');
  jam._set({ ...session, isHost: false }); jam._lastPresence = Date.now();
  await jam.poll();
  assert.equal(messages.at(-1), 'The host ended the Jam, or the session expired');
  assert.equal(jam.session, null);
});

function phone(jam, player, userAgent = 'iPhone') {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const end = source.lastIndexOf('})();');
  const context = vm.createContext({ window: { PM3Icons: { ic: name => `<svg>${name}</svg>` } },
    document: { documentElement: { dataset: {} }, addEventListener() {} },
    navigator: { userAgent }, localStorage: { getItem: () => null },
    setTimeout: () => 0, clearTimeout() {}, URLSearchParams, API: {}, podcastIsOffline: () => false });
  vm.runInContext(source.slice(0, end) + 'window.phone = { R, S, handleAct, pageTabs, selectedPageTab, appHTML, miniHTML, jamDropSlot, SH, musicPlayer, openPlayer };' + source.slice(end), context);
  context.window.Alpine = { store: name => name === 'jam' ? jam : name === 'previewPlayer' ? player : { offlineMode: false } };
  return context.window.phone;
}

test('Jam invite offers Android Homeport handoff after joining in browser', () => {
  const jam = { session: { id: 'abc', isHost: false, hostName: 'Host', members: [], queue: [], devices: [] },
    ready: [], suggestions: [], results: [], canControl: true, isListed: () => true,
    artwork: () => '', outputLabel: 'Host', appLink: () => 'atrium://join?server=https%3A%2F%2Fhome.ts.net&jam=abc&invite=secret' };
  assert.match(phone(jam, null, 'Android').SH.jammenu().body, /Open this Jam in Atrium app/);
  assert.doesNotMatch(phone(jam, null, 'Android Homeport\/1.0').SH.jammenu().body, /Open this Jam in Atrium app/);
});

test('Jam native invite carries server and secret from the web link', () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const stores = { app: { user: { id: 'guest' } } };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
      dispatchEvent() {}, addEventListener() {} },
    location: { href: 'https://home.ts.net/?jam=1234567890abcdef12345678#invite=' + 's'.repeat(32), origin: 'https://home.ts.net' },
    localStorage: { getItem() { return null; } }, queueMicrotask() {}, URL, URLSearchParams,
  });
  vm.runInContext(source, context);
  context.document.ready();
  const link = new URL(stores.jam.appLink());
  assert.equal(link.protocol, 'atrium:');
  assert.equal(link.searchParams.get('server'), 'https://home.ts.net');
  assert.equal(link.searchParams.get('jam'), '1234567890abcdef12345678');
  assert.equal(link.searchParams.get('invite'), 's'.repeat(32));
});

test('Jam has one compact sheet for people, QR, sharing and output, without a dedicated route', () => {
  const jam = { session: { id: 'abc', isHost: true, hostName: 'Host', members: [{ name: 'Host', isHost: true }, { name: 'Guest' }], queue: [], devices: [{ id: 'host', name: 'Host', label: 'Mac' }], outputDeviceId: 'host' },
    link: 'https://atrium.example/?jam=abc', appQr: '/qr', qr: '/web-qr', outputLabel: 'Host’s Mac', _deviceId: () => 'guest', _deviceLabel: () => 'iPhone' };
  const ui = phone(jam);
  assert.equal(ui.R.jam, undefined);
  assert.match(ui.SH.jammenu().body, /Sound output.*Host’s Mac.*People.*Host.*Guest/s);
  assert.match(ui.SH.jammenu().body, /Invite link or QR.*Scan to join.*Share invite link/s);
  jam.session = null;
  assert.match(ui.SH.jammenu().body, /Start a Jam.*Join with an invite/s);
});

test('adding to Jam does not interrupt the playing song', async () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const stores = { app: { user: { id: 'host' } } };
  const calls = [];
  const session = { id: 'abc', isHost: true, hostName: 'Host', members: [], queue: [], currentId: 'first', playing: true, revision: 1 };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
      dispatchEvent() {}, addEventListener() {} },
    API: { jamAdd: async (_id, song) => { calls.push(['add', song.title]); return { session: {
      ...session, queue: [{ id: 'second', title: song.title, artist: song.artist, status: 'ready' }], revision: 2 } }; },
      jamPlayback: async () => { calls.push(['playback']); } },
    localStorage: { setItem() {} }, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(source, context);
  context.document.ready();
  stores.jam.session = session;
  await stores.jam.add({ artist: 'Artist', title: 'Second song' });
  assert.deepEqual(calls, [['add', 'Second song']]);
  assert.equal(stores.jam.session.playing, true);
  assert.equal(stores.jam.session.currentId, 'first');
});

test('tapping a public playlist song takes shared playback without host overwrite', async () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const stores = { app: { user: { id: 'host' } } };
  const calls = [];
  let session = { id: 'abc', isHost: true, hostName: 'Host', members: [],
    queue: [{ id: 'first', trackId: 'old', artist: 'Artist', title: 'Old song', status: 'ready' }],
    currentId: 'first', playing: true, revision: 1 };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
      dispatchEvent() {}, addEventListener() {} },
    API: {
      jamAdd: async (_id, song) => {
        calls.push(['add', song]);
        session = { ...session, queue: [...session.queue, { id: 'shared', trackId: song.trackId,
          sharedPlaylistId: song.sharedPlaylistId, artist: song.artist, title: song.title, status: 'ready' }] };
        return { session };
      },
      jamPlayback: async (_id, entry, playing) => {
        calls.push(['playback', entry, playing]);
        session = { ...session, currentId: entry, playing };
        return { session };
      },
      jamGet: async () => ({ session }),
    },
    localStorage: { setItem() {} }, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(source, context);
  context.document.ready();
  stores.jam.session = session;
  stores.jam.listening = true;
  await stores.jam.playSong({ artist: 'Artist', title: 'Friend’s song', trackId: 'friend-track', sharedPlaylistId: 'public-list' });
  await stores.jam.poll();
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].sharedPlaylistId, 'public-list');
  assert.deepEqual(calls[1], ['playback', 'shared', true]);
  assert.equal(stores.jam.session.currentId, 'shared');
});

test('expanded phone player shows the shared Jam queue', () => {
  const queue = [
    { id: 'one', status: 'ready', title: 'First', artist: 'Artist', addedBy: 'Host', artwork: 'https://is1-ssl.mzstatic.com/first.jpg' },
    { id: 'two', status: 'pending', title: 'Second', artist: 'Artist', addedBy: 'Guest' },
  ];
  const jam = { session: { id: 'abc', hostName: 'Host', members: [{ name: 'Host' }, { name: 'Guest' }], currentId: 'one', playing: true, queue },
    listening: true, canControl: false, artwork: row => row?.artwork || '' };
  const player = { active: true, openKey: 'jam:one', item: { title: 'First', artist: 'Artist' } };
  const ui = phone(jam, player);
  const html = ui.R.upnext.body();
  assert.match(html, /npmini.*First.*Continue playing.*Second.*Waiting for song/s);
  assert.doesNotMatch(html, /data-act="jamplay"/);
  assert.match(html, /data-sheet="jamtrack"/);
  jam.listening = false;
  player.active = false;
  assert.match(ui.R.upnext.body(), /Continue playing.*Second.*Waiting for song/s);
});

test('phone Autoplay suggestions disappear when disabled', () => {
  const player = { active: true, item: { title: 'Now', artist: 'Artist' }, autoplay: false,
    upcoming: () => [{ key: 'suggestion', title: 'Suggested', artist: 'Artist', autoplay: true }] };
  const ui = phone({ session: null }, player);
  assert.doesNotMatch(ui.R.upnext.body(), /Autoplay · similar songs/);
  assert.match(ui.R.upnext.body(), /Nothing else is queued/);
});

test('mobile player keeps icon controls below and playback toggles in the queue', () => {
  const player = { active: true, item: { title: 'Song', artist: 'Artist', provider: 'navidrome' },
    playing: true, shuffle: true, repeat: false, autoplay: true, crossfade: true,
    crossfadeSupported: true, hasNext: true, time: 10, duration: 180, upcoming: () => [] };
  const ui = phone({ session: null }, player);
  const expanded = ui.R.nowplaying.body();
  const footer = expanded.slice(expanded.indexOf('class="npbot music-icons"'));
  assert.match(footer, /data-act="npshuffle".*data-act="nplyrics".*data-act="nprepeat".*data-go="upnext"/s);
  assert.doesNotMatch(expanded, /np-options|data-act="npautoplay"|data-act="npxfade"/);
  const queue = ui.R.upnext.body();
  assert.match(queue, /class="qtg two".*data-act="npautoplay".*data-act="npxfade"/s);
  assert.doesNotMatch(queue, /data-act="npshuffle"|data-act="nprepeat"/);
});

test('joined Jam has a mini player and expanded queue even before local audio starts', () => {
  const song = { id: 'one', status: 'ready', artist: 'Artist', title: 'First', duration: 190 };
  const jam = { session: { id: 'abc', currentId: 'one', queue: [song], playing: false,
    hostName: 'Host', members: [{ name: 'Host' }, { name: 'Guest' }],
    outputDeviceId: 'a'.repeat(32), devices: [{ id: 'a'.repeat(32), name: 'Host', label: 'Mac' }] },
    canControl: true, playingHere: false, outputLabel: 'Host’s Mac', ready: [song],
    suggestions: [], results: [], inviteBaseInput: '', isListed: () => true, isLeaving: () => false,
    artwork: () => 'https://is1-ssl.mzstatic.com/first.jpg', _deviceId: () => 'b'.repeat(32), _deviceLabel: () => 'iPhone' };
  const ui = phone(jam, { active: false });
  assert.match(ui.miniHTML(), /First.*data-act="pp".*data-act="nexttrack"/s);
  assert.match(ui.R.nowplaying.body(), /First.*data-act="jamoption:shuffle".*data-act="nplyrics".*data-act="jamoption:repeat".*data-go="upnext"/s);
  assert.match(ui.R.upnext.body(), /npmini.*First/s);
  assert.match(ui.R.upnext.body(), /data-act="jamoption:autoplay".*data-act="jamoption:crossfade"/s);
  ui.S.ui.jamTab = 'people';
  assert.match(ui.SH.jammenu().body, /jam-output-trigger.*Host’s Mac/s);
  ui.S.ui.jamOutputOpen = true;
  assert.match(ui.SH.jamoutput().body, /This device.*Host’s Mac.*All connected devices/s);
  assert.doesNotMatch(ui.SH.jammenu().body, /<select/);
  assert.doesNotMatch(ui.SH.jammenu().body, /Guest controls|Play on all my devices|Listen on this device/);
  assert.equal(ui.jamDropSlot([{ mid: 100 }, { mid: 200 }], 150), 1);
  assert.equal(ui.jamDropSlot([{ mid: 100 }, { mid: 200 }], 250), 2);
});

test('remote Jam pause stops a listening device without changing its queue', () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const calls = [];
  const player = { openKey: 'jam:one', playing: true, loading: false,
    queue: [], _audioEl: { duration: 180, currentTime: 11, playbackRate: 1,
      pause() { calls.push('pause'); player.playing = false; } } };
  const stores = { app: { user: { id: 'guest' } }, previewPlayer: player };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
      dispatchEvent() {}, addEventListener() {} },
    API: { jamCoverUrl: () => '/cover', jamStreamUrl: () => '/stream' },
    localStorage: { setItem() {} }, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(source, context);
  context.document.ready();
  const jam = stores.jam;
  jam.session = { id: 'abc', currentId: 'one', playing: false,
    queue: [{ id: 'one', title: 'First', artist: 'Artist', status: 'ready' },
      { id: 'two', title: 'Second', artist: 'Artist', status: 'ready' }] };
  jam.listening = true;
  jam.session.outputDeviceId = 'a'.repeat(32);
  jam.deviceId = 'a'.repeat(32);
  jam._sync();
  assert.deepEqual(calls, ['pause']);
  assert.equal(player.queue.length, 2);
});

test('shared output switch stops old device and all-device mode can resume it', () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const calls = [];
  const player = { openKey: 'jam:one', close: () => calls.push('close'), _audioEl: { pause: () => calls.push('pause') } };
  const stores = { app: { user: { id: 'host' } }, previewPlayer: player };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } }, dispatchEvent() {}, addEventListener() {} },
    localStorage: { setItem() {} }, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(source, context);
  context.document.ready();
  const jam = stores.jam;
  jam.deviceId = 'a'.repeat(32);
  jam.listening = true;
  jam.session = { id: 'abc', queue: [], outputDeviceId: jam.deviceId, devices: [], playing: true };
  jam._set({ ...jam.session, outputDeviceId: 'b'.repeat(32), revision: 2 });
  assert.deepEqual(calls, ['close']);
  assert.equal(jam.listening, true);
  assert.equal(jam.playingHere, false);
  jam._set({ ...jam.session, multiDevice: true, revision: 3 });
  assert.equal(jam.playingHere, true);
});

test('starting a Jam carries the song already playing on the host phone', async () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const calls = [];
  const player = { active: true, playing: true, autoplay: true, crossfade: true, openKey: 'library:one', item: {
    id: 'one', provider: 'navidrome', artist: 'Artist', title: 'First', mediaKind: 'music' },
    _audioEl: { currentTime: 42 }, close: () => calls.push('close') };
  const stores = { app: { user: { id: 'host' } }, previewPlayer: player };
  let session = { id: 'abc', isHost: true, members: [{ name: 'Host' }], queue: [], currentId: '', playing: false, revision: 1 };
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } }, dispatchEvent() {}, addEventListener() {} },
    navigator: { userAgent: 'iPhone' }, location: { origin: 'https://atrium.example' },
    API: { jamCreate: async options => { assert.deepEqual(JSON.parse(JSON.stringify(options)), {autoplay:true, crossfade:true}); return { session: session = { ...session, ...options }, invite: 'secret' }; },
      jamListen: async (_id, device) => ({ session: session = { ...session, outputDeviceId: device, revision: 2 } }),
      jamAdd: async (_id, song) => { calls.push(['add', song.trackId]); return { session: session = { ...session,
        queue: [{ id: 'entry', artist: 'Artist', title: 'First', duration: 180, status: 'ready' }], currentId: 'entry', revision: 3 } }; },
      jamPlaybackOption: async (_id, option, enabled) => ({ session: session = { ...session, [option]: enabled } }),
      jamPlayback: async (_id, entry, playing, position) => { calls.push(['playback', entry, playing, position]); return { session: session = { ...session, playing, position, revision: 4 } }; } },
    localStorage: { setItem() {}, getItem: () => '' }, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(source, context);
  context.document.ready();
  stores.jam.deviceId = 'a'.repeat(32);
  stores.jam._guardPlayer = () => {};
  stores.jam._sync = () => {};
  stores.jam._schedule = () => {};
  stores.jam.recommend = () => {};
  await stores.jam.start();
  assert.deepEqual(calls, [['add', 'one'], ['playback', 'entry', true, 42]]);
  assert.equal(stores.jam.session.playing, true);
  assert.equal(stores.jam.session.autoplay, true);
  assert.equal(stores.jam.session.crossfade, true);
});

test('desktop localhost host gets a phone-reachable QR and invite opens native scheme', () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  const stores = { app: { user: { id: 'host' } } };
  const location = new URL('http://localhost:8009/?jam=' + 'a'.repeat(24) + '#invite=secret-token-for-testing');
  const codes = [];
  const context = vm.createContext({
    document: { addEventListener(_name, run) { this.ready = run; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } }, dispatchEvent() {}, addEventListener() {} },
    location, URL, URLSearchParams,
    qrcode: () => ({ addData(value) { codes.push(value); }, make() {}, createDataURL: () => 'data:image/png;base64,qr' }),
    localStorage: { getItem: () => '', setItem() {} }, Event: class {}, Date, JSON, queueMicrotask() {},
  });
  vm.runInContext(source, context);
  context.document.ready();
  const jam = stores.jam;
  jam.inviteBase = jam._defaultInviteBase();
  assert.equal(jam.inviteBase, 'http://pimedia.local:8009');
  jam.invite = 'secret-token-for-testing';
  jam._set({ id: 'a'.repeat(24), isHost: true, members: [], queue: [], revision: 1 });
  assert.match(jam.link, /^http:\/\/pimedia\.local:8009\/\?jam=/);
  assert.match(jam.qr, /^data:image\/png/);
  assert.match(jam.appQr, /^data:image\/png/);
  assert.equal(codes[0], jam.link);
  assert.match(codes[1], /^atrium:\/\/join\?/);
  const native = new URL(jam.appLink());
  assert.equal(native.protocol, 'atrium:');
  assert.equal(native.searchParams.get('server'), 'http://pimedia.local:8009');
});

test('two clients transfer output and share reordered queue without restarting audio', async () => {
  const source = fs.readFileSync('frontend/js/jam.js', 'utf8');
  let state = { id: 'abc', revision: 1, playing: true, currentId: 'one', position: 51,
    serverNow: Date.now() / 1000, updatedAt: Date.now() / 1000,
    queue: ['one', 'two', 'three'].map(id => ({ id, title: id, artist: 'Artist', duration: 210, status: 'ready' })),
    devices: [{ id: 'a'.repeat(32), name: 'Host', label: 'Mac' }, { id: 'b'.repeat(32), name: 'Guest', label: 'iPhone' }], outputDeviceId: 'a'.repeat(32), multiDevice: false };
  const response = () => ({ session: JSON.parse(JSON.stringify(state)) });
  function client(id) {
    const calls = [];
    const audio = { duration: 210, readyState: 1, currentTime: 51, playbackRate: 1, pause() { player.playing = false; }, play() { player.playing = true; return Promise.resolve(); } };
    const player = { _audioEl: audio, playing: false, active: false, loading: false, openKey: '',
      play(target, queue) { calls.push(['play', target.key]); this.item = target; this.queue = queue; this.openKey = target.key; this.playing = this.active = true; },
      _startAudio() { calls.push(['retry-local']); this.playing = true; },
      close() { calls.push(['close']); this.openKey = ''; this.playing = this.active = false; } };
    const stores = { app: { user: { id } }, previewPlayer: player };
    const context = vm.createContext({ document: { addEventListener(_, cb) { this.ready = cb; } },
      window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } }, dispatchEvent() {}, addEventListener() {} },
      API: { jamGet: async () => response(), jamListen: async (_sid, device, _label, activate) => { if (activate) { state.outputDeviceId = device; state.revision++; } return response(); },
        jamPlaybackOption: async (_sid, option, enabled) => { state[option] = enabled; state.revision++; return response(); },
        jamOutput: async (_sid, device) => { state.outputDeviceId = device; state.revision++; return response(); },
        jamQueue: async (_sid, _op, entry, index) => { const from = state.queue.findIndex(row => row.id === entry); const [row] = state.queue.splice(from, 1); state.queue.splice(index, 0, row); state.revision++; return response(); },
        jamStreamUrl: () => '/stream', jamCoverUrl: () => '/cover' },
      navigator: { userAgent: id === 'a' ? 'Macintosh' : 'iPhone' }, localStorage: { setItem() {} }, queueMicrotask() {}, Event: class {}, Date, JSON });
    vm.runInContext(source, context); context.document.ready();
    const jam = stores.jam; jam.deviceId = id.repeat(32); jam._set(response().session); jam._sync();
    return { jam, player, calls, audio };
  }
  const host = client('a'), guest = client('b');
  assert.equal(host.player.playing, true);
  assert.equal(guest.player.active, false);
  assert.equal(guest.jam.player.display.title, 'one');
  assert.ok(Math.abs(guest.jam.player.time - 51) < 1);
  assert.deepEqual(Array.from(guest.jam.player.upcoming(), row => row.id), ['two', 'three']);
  for (const setting of ['Shuffle', 'Repeat', 'Autoplay']) await guest.jam.player['toggle' + setting]();
  await host.jam.poll();
  assert.ok(host.jam.player.shuffle && host.jam.player.repeat && host.jam.player.autoplay);
  assert.equal(guest.player.active, false);
  await host.jam.selectOutput('b'.repeat(32));
  await guest.jam.poll();
  assert.equal(host.player.playing, false);
  assert.equal(guest.player.playing, true);
  assert.equal(guest.player.openKey, 'jam:one');
  assert.ok(Math.abs(guest.audio.currentTime - 51) < 1);
  // Emulate autoplay permission denied on the destination. Play there must
  // retry locally without mutating the server's playing state.
  guest.player.playing = false;
  guest.player.audioUrl = '/stream';
  guest.jam.needsTap = true;
  guest.jam.player.toggle();
  assert.equal(guest.player.playing, true);
  assert.equal(state.playing, true);
  assert.deepEqual(guest.calls.at(-1), ['retry-local']);
  assert.equal(state.outputDeviceId, 'b'.repeat(32));
  const beforeTime = guest.audio.currentTime;
  guest.calls.length = 0;
  await host.jam.moveTo(host.jam.session.queue[2], 1);
  await guest.jam.poll();
  assert.deepEqual(Array.from(host.jam.session.queue, x => x.id), ['one', 'three', 'two']);
  assert.deepEqual(Array.from(guest.player.queue, x => x.key), ['jam:one', 'jam:three', 'jam:two']);
  assert.deepEqual(guest.calls, []);
  assert.equal(guest.audio.currentTime, beforeTime);
  assert.equal(state.currentId, 'one'); assert.equal(state.position, 51);
  // Explicit shared seeks bypass drift correction cooldown, including while paused.
  state = { ...state, playing: false, position: 120, updatedAt: state.updatedAt + 1, revision: state.revision + 1 };
  await guest.jam.poll();
  assert.equal(guest.audio.currentTime, 120);
  assert.equal(guest.player.playing, false);
  assert.deepEqual(guest.calls, []);
  state = { ...state, playing: true, multiDevice: true, revision: state.revision + 1,
    activeOutputIds: ['a'.repeat(32), 'b'.repeat(32)],
    devices: [
      { id: 'a'.repeat(32), name: 'Host', label: 'iPhone', connectionIds: ['a'.repeat(32)] },
      { id: 'b'.repeat(32), name: 'Guest', label: 'Mac', connectionIds: ['b'.repeat(32), 'c'.repeat(32)] },
    ] };
  const duplicateTab = client('c');
  assert.equal(duplicateTab.jam.playingHere, false);
  assert.equal(duplicateTab.player.active, false);
  assert.equal(duplicateTab.jam.otherDevices.length, 1);
  await guest.jam.poll();
  assert.equal(guest.jam.playingHere, true);
  assert.equal(guest.player.playing, true);
  assert.equal(duplicateTab.jam.player.playing, true);
});


test('remote shared player seeking publishes position and preserves play state', () => {
  const controls = [];
  const song = { id: 'one', title: 'Song', artist: 'Artist', duration: 200, status: 'ready' };
  const jam = { session: { id: 'abc', queue: [song], currentId: 'one', playing: false, position: 40 }, ready: [song],
    canControl: true, artwork: () => '', control: (...args) => controls.push(args) };
  const ui = phone(jam, { active: false });
  assert.equal(ui.musicPlayer().time, 40);
  ui.musicPlayer().seek(.6);
  assert.deepEqual(controls, [['one', false, 120]]);
  assert.match(ui.R.nowplaying.body(), /data-act="prevtrack".*data-act="pp".*data-act="nexttrack"/s);
});


test('Jam icon toggles membership without routine notifications', async () => {
  const calls = [];
  const jam = { session: null, async start() { calls.push('start'); this.session = { id: 'abc' }; }, async leave() { calls.push('leave'); this.session = null; } };
  const ui = phone(jam);
  ui.handleAct('jammembership', {});
  await new Promise(setImmediate);
  assert.equal(jam.session.id, 'abc');
  assert.equal(ui.S.toast, null);
  ui.handleAct('jammembership', {});
  await new Promise(setImmediate);
  assert.equal(jam.session, null);
  assert.equal(ui.S.toast, null);
  assert.deepEqual(calls, ['start', 'leave']);
});

test('offline restore retains Jam membership and retries, then publishes remote Now Playing', async () => {
  const stores = { app: { authed: true, token: 'test-token', user: { id: 'guest' } } };
  const events = {}, payloads = [], timers = [], removed = [];
  const session = { id: 'a'.repeat(24), queue: [{ id: 'song', status: 'ready', title: 'Song', artist: 'Artist', duration: 200 }],
    currentId: 'song', playing: true, position: 40, serverNow: 100, updatedAt: 100,
    outputDeviceId: 'a'.repeat(32), devices: [], revision: 1 };
  let offline = true;
  const context = vm.createContext({
    document: { addEventListener(_, cb) { this.ready = cb; } },
    window: { Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
      dispatchEvent() {}, addEventListener(name, cb) { events[name] = cb; },
      webkit: { messageHandlers: { atriumJamNowPlaying: { postMessage: payload => payloads.push(payload) } } } },
    location: { search: '', hash: '', origin: 'https://atrium.example' }, URL, URLSearchParams,
    navigator: { userAgent: 'iPhone AtriumIOS' },
    localStorage: { getItem: key => key.endsWith('-device') ? 'b'.repeat(32) : JSON.stringify({id:session.id}),
      setItem() {}, removeItem: key => removed.push(key) },
    API: { jamGet: async () => { if (offline) throw new TypeError('offline'); return {session}; },
      jamListen: async () => ({session}), jamCoverUrl: () => '/cover' },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {}, queueMicrotask() {}, Event: class {}, Date, JSON,
  });
  vm.runInContext(fs.readFileSync('frontend/js/jam.js', 'utf8'), context);
  context.document.ready();
  const jam = stores.jam;
  jam._schedule = () => {};
  await jam.init();
  assert.equal(jam.session, null);
  assert.equal(removed.length, 0);
  assert.equal(timers.length, 1);
  offline = false;
  await timers[0]();
  assert.equal(jam.session.id, session.id);
  assert.equal(payloads.at(-1).sessionId, session.id);
  assert.equal(payloads.at(-1).token, 'test-token');
  assert.ok(Math.abs(payloads.at(-1).position - 40) < 1);
  assert.equal(jam._deviceLabel(), 'iPhone · Atrium app');
  assert.equal(typeof events.online, 'function');
});


test('tabs sharing browser storage receive distinct audio connection IDs', () => {
  function tab() {
    const stores = { app: { user: { id: 'guest' } } };
    const context = vm.createContext({document: {addEventListener(_,run){this.ready=run;}},
      window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},addEventListener(){},dispatchEvent(){}},
      localStorage:{getItem:()=> 'a'.repeat(32),setItem(){throw Error('Do not share tab IDs');}},queueMicrotask(){}});
    vm.runInContext(fs.readFileSync('frontend/js/jam.js','utf8'),context);context.document.ready();return stores.jam;
  }
  const one=tab(), two=tab();
  assert.notEqual(one._deviceId(),two._deviceId());
  assert.equal(one._deviceId(),one._deviceId());
  assert.match(one._deviceId(),/^[a-f0-9]{32}$/);
});


test('account access refresh preserves saved Jam and server membership recovers a lost key', async () => {
  const source=fs.readFileSync('frontend/js/jam.js','utf8');
  const handlers={};const saved=new Map();let restored=0;let presence=0;let schedules=0;
  const session={id:'room',revision:1,queue:[],members:[],devices:[],currentId:'',playing:false};
  const stores={app:{authed:true,user:{id:'host'}}};
  const context=vm.createContext({document:{addEventListener(_,run){this.ready=run;}},
    window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},addEventListener(name,run){handlers[name]=run;},dispatchEvent(){}},
    API:{jamResume:async()=>{restored++;return {session};},jamListen:async()=>{presence++;return {session};},jamGet:async()=>({session})},
    localStorage:{getItem:key=>saved.get(key)||null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)},
    navigator:{userAgent:'iPhone'},location:new URL('https://atrium.test/'),URL,URLSearchParams,queueMicrotask(){},setTimeout:()=>0,clearTimeout(){},clearInterval(){},Event:class{}});
  vm.runInContext(source,context);context.document.ready();
  const jam=stores.jam;jam._schedule=()=>{schedules++;};jam.deviceId='a'.repeat(32);
  await jam.init();
  assert.equal(jam.session.id,'room');assert.equal(restored,1);assert.equal(presence,1);assert.equal(schedules,1);
  const membership=saved.get(jam._savedKey());assert.ok(membership);
  jam.poll=()=>{presence++;};
  handlers['pimedia:access-changed']();
  assert.equal(jam.session.id,'room');assert.equal(saved.get(jam._savedKey()),membership);
  handlers['pimedia:auth-ready']();assert.equal(restored,1);
  // An account without its own saved membership must never inherit another's.
  stores.app.user={id:'another'};handlers['pimedia:access-changed']();await new Promise(setImmediate);
  assert.equal(saved.get('atrium-jam-host'),membership);
});

test('lock joining updates optimistically, ignores stale polls and rolls back failures',async()=>{
  const stores={app:{user:{id:'host'}}};let finish,fail;
  const context=vm.createContext({document:{addEventListener(_,run){this.ready=run;}},window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},addEventListener(){},dispatchEvent(){}},
    API:{jamAdmissions:()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject;})},localStorage:{setItem(){}},Event:class{},queueMicrotask(){}});
  vm.runInContext(fs.readFileSync('frontend/js/jam.js','utf8'),context);context.document.ready();
  const jam=stores.jam;jam.session={id:'room',isHost:true,revision:1,queue:[],members:[],devices:[],joinLocked:false};
  const pending=jam.setJoinLocked(true);assert.equal(jam.session.joinLocked,true);
  jam._set({...jam.session,joinLocked:false});assert.equal(jam.session.joinLocked,true);
  finish({session:{...jam.session,joinLocked:true,revision:2}});await pending;assert.equal(jam.optionBusy,'');
  const rollback=jam.setJoinLocked(false);assert.equal(jam.session.joinLocked,false);
  fail(new Error('Connection lost'));await rollback;assert.equal(jam.session.joinLocked,true);assert.equal(jam.error,'Connection lost');
});


test('remote native bridge sends plain data including reactive session fields',()=>{
  const stores={app:{user:{id:'phone'},token:'test-token'},previewPlayer:{active:false}};let posted;
  const ctx=vm.createContext({document:{addEventListener(_,run){this.ready=run;}},
    window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},webkit:{messageHandlers:{atriumJamNowPlaying:{postMessage(value){posted=structuredClone(value);}}}},addEventListener(){},dispatchEvent(){}},
    API:{jamCoverUrl:()=>'/cover'},Event:class{},queueMicrotask(){}});
  vm.runInContext(fs.readFileSync('frontend/js/jam.js','utf8'),ctx);ctx.document.ready();
  const j=stores.jam;j.deviceId='a'.repeat(32);j._receivedAt=Date.now();
  j.session=new Proxy({id:'room',queue:[{id:'song',title:'Song'}],currentId:'song',outputDeviceId:'b'.repeat(32),playing:false,position:12},{});
  j._publishRemotePlayer();
  assert.equal(posted.session.currentId,'song');assert.equal(posted.session.queue[0].title,'Song');assert.notEqual(posted.session,j.session);
});

test('Jam lyrics clock uses heard local audio and the measured remote output',()=>{
  const audio={currentTime:37,readyState:4};const stores={app:{user:{id:'phone'}},previewPlayer:{openKey:'jam:song',_audioEl:audio}};
  const ctx=vm.createContext({document:{addEventListener(_,run){this.ready=run;}},window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},addEventListener(){},dispatchEvent(){}},queueMicrotask(){},API:{jamCoverUrl:()=>''}});
  vm.runInContext(fs.readFileSync('frontend/js/jam.js','utf8'),ctx);ctx.document.ready();
  const j=stores.jam;j.deviceId='a'.repeat(32);j.listening=true;j._receivedAt=Date.now();
  j.session={id:'room',queue:[{id:'song',title:'Song',artist:'Artist',duration:200,status:'ready'}],currentId:'song',outputDeviceId:j.deviceId,devices:[{id:j.deviceId,state:'playing'}],activeOutputIds:[j.deviceId],playing:true,position:45,updatedAt:100,serverNow:101};
  assert.equal(j.playerPosition(),37);assert.equal(j.player.time,37);
  j.session.activeOutputIds=['b'.repeat(32)];j.session.outputDeviceId='b'.repeat(32);
  j.session.playbackClock={entryId:'song',position:37,updatedAt:100,playing:true};
  assert.ok(j.playerPosition()>=38 && j.playerPosition()<38.2);
  j.session.playbackClock.playing=false;assert.equal(j.playerPosition(),37);
});

test('Next awaits the existing Autoplay refill and plays the generated song',async()=>{
  const stores={app:{user:{id:'guest'}}};let complete,requests=0;const plays=[];
  const seed={id:'one',title:'First',artist:'Artist',status:'ready'};
  const state={id:'room',queue:[seed],currentId:'one',playing:true,autoplay:true,revision:1};
  const ctx=vm.createContext({document:{addEventListener(_,run){this.ready=run;}},window:{Alpine:{store(name,value){if(value)stores[name]=value;return stores[name];}},addEventListener(){},dispatchEvent(){}},
    API:{jamPlaybackOption:()=>{requests++;return new Promise(resolve=>complete=resolve);},jamPlayback:async(_id,entry)=>{plays.push(entry);return {session:{...stores.jam.session,currentId:entry,revision:3}};}},localStorage:{setItem(){}},Event:class{},queueMicrotask(){}});
  vm.runInContext(fs.readFileSync('frontend/js/jam.js','utf8'),ctx);ctx.document.ready();
  const j=stores.jam;j.deviceId='a'.repeat(32);j.session=state;
  const filling=j.ensureAutoplay();const next=j.next();await new Promise(setImmediate);assert.equal(requests,1);
  complete({session:{...state,revision:2,queue:[seed,{id:'radio',title:'Radio',artist:'Other',status:'ready',autoplay:true}]}});
  await Promise.all([filling,next]);assert.deepEqual(plays,['radio']);assert.equal(j.session.currentId,'radio');
});
