const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function load(played) {
  const listeners = {};
  const store = {};
  const context = vm.createContext({
    window: {}, CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
    document: { addEventListener: (type, fn) => { listeners[type] = fn; }, querySelectorAll: () => [], hidden: false },
    navigator: {}, setTimeout, clearTimeout, Promise, Date,
  });
  context.window.matchMedia = () => ({ matches: false });
  context.window.dispatchEvent = () => {};
  if (played) context.window.webkit = { messageHandlers: { atriumSound: { postMessage: name => played.push(name) } } };
  context.window.fetch = () => Promise.resolve({ ok: true });
  vm.runInContext(fs.readFileSync('frontend/js/feedback-fx.js', 'utf8'), context);
  return { fx: context.window.AtriumFX, store };
}

test('background events become cards, quick background info a capsule', () => {
  const { fx } = load();
  assert.equal(fx.decide('ok', {}, 'Dune is ready offline').mode, 'banner');
  assert.equal(fx.decide('bad', {}, 'Import failed').mode, 'banner');
  assert.equal(fx.decide('info', {}, 'Atrium is back online').mode, 'hud');
  assert.equal(fx.decide('ok', { actions: [{ label: 'Open' }] }, 'Ready').mode, 'banner');
  assert.equal(fx.decide('ok', { key: 'dl' }, 'Downloading').mode, 'banner');
  assert.equal(fx.decide('ok', { hud: true }, 'Copied').mode, 'hud');
  assert.equal(fx.decide('ok', { inline: false }, 'Copied').mode, 'banner');
});

test('problem wording is recognised so errors never show a check mark', () => {
  const { fx } = load();
  for (const text of ["Couldn't start playback", 'Could not save', 'This video can’t play in the browser', 'Preview unavailable']) {
    assert.ok(fx.looksLikeProblem(text), text);
  }
  for (const text of ['Added to queue', 'Copied', 'Playlist created']) assert.ok(!fx.looksLikeProblem(text), text);
});

test('sound and haptic preferences persist and reject unknown values', () => {
  const { fx, store } = load();
  assert.equal(fx.prefs.sounds, 'all');
  fx.setSounds('off');
  assert.equal(store.hl_fx_sounds, 'off');
  fx.setSounds('loud');
  assert.equal(fx.prefs.sounds, 'off');
  fx.setHaptics(false);
  assert.equal(store.hl_fx_haptics, '0');
});

test('every kind of notification has its own sound file and preview label', () => {
  const { fx } = load();
  const names = fx.SOUND_LABELS.map(([name]) => name);
  for (const kind of ['video', 'music', 'book', 'offline', 'sent']) assert.ok(names.includes(kind), kind);
  for (const name of names) assert.ok(fs.existsSync(`frontend/sounds/${name}.wav`), name);
  const sw = fs.readFileSync('frontend/sw.js', 'utf8');
  for (const name of names) assert.ok(sw.includes(`'/sounds/${name}.wav'`), `precache ${name}`);
  const swift = fs.readFileSync('mobile/ios/Atrium/AtriumApp.swift', 'utf8');
  for (const name of names) assert.ok(swift.includes(`"${name}"`), `iOS allows ${name}`);
});

test('a kind sound replaces the generic tone only for good news', async () => {
  const played = [];
  const { fx } = load(played);
  const wait = () => new Promise(resolve => setTimeout(resolve, 800));
  fx.cue({ mode: 'banner', user: false }, 'ok', 'video'); await wait();
  fx.cue({ mode: 'banner', user: false }, 'ok', ''); await wait();
  fx.cue({ mode: 'banner', user: false }, 'bad', 'music'); await wait();
  fx.cue({ mode: 'inline', user: true }, 'ok', 'sent'); await wait();
  assert.deepEqual(played, ['video', 'done', 'error', 'sent']);
});
