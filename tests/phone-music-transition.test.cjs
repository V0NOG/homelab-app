const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function player(fetch) {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  let state;
  const ctx = vm.createContext({
    Alpine: { store: (_, value) => { if (value) state = value; return state; } },
    localStorage: { getItem: () => null }, navigator: { userAgent: 'iPhone' }, window: {},
    document: { createElement: () => ({ get volume() { return 1; }, set volume(_) {} }) },
    fetch, AbortController, URL, setTimeout, clearTimeout,
  });
  vm.runInContext(source.slice(source.indexOf('  const isApplePhoneMedia ='), source.indexOf('  // Now Playing —')), ctx);
  state.openKey = 'current';
  state.item = { id: 'current', provider: 'navidrome' };
  state.queue = [{ key: 'current' }, { key: 'next', streamUrl: '/track', provider: 'navidrome' }];
  return { state, media: vm.runInContext('pmXf', ctx) };
}

test('phone preload retains complete audio for playback and rejects partial audio', async () => {
  for (const [total, expected] of [[4, true], [8, false]]) {
    let consumed = 0;
    const { state, media } = player(async (_, options) => {
      assert.equal(options.headers.Range, 'bytes=0-25165823');
      return {
        ok: true, status: 206,
        headers: new Headers({ 'content-length': '4', 'content-range': `bytes 0-3/${total}` }),
        blob: async () => { consumed++; return new Blob(['test'], { type: 'audio/mpeg' }); },
      };
    });
    state.prebufferNext();
    await new Promise(setImmediate);
    assert.equal(Boolean(media.next.blob), expected);
    assert.equal(consumed, expected ? 1 : 0);
    state._dropNextMedia();
    assert.equal(media.next, null);
  }
});

test('source-switch pause keeps the outgoing fade, normal pause stops it', () => {
  const { state, media } = player(async () => {});
  state._audioEl = { paused: true };
  media.tail = { key: 'current' };
  state._shouldAutoplay = true;
  state.onPause();
  assert.ok(media.tail);
  state._shouldAutoplay = false;
  state.onPause();
  assert.equal(media.tail, null);
});
