const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function youtubePlayers() {
  let component;
  let player;
  const context = vm.createContext({
    window: { innerWidth: 1200, innerHeight: 800 },
    navigator: { userAgent: '' },
    HTMLElement: class {},
    URLSearchParams,
    customElements: { define(_name, value) { component = value; } },
    document: {
      addEventListener(_event, init) { init(); },
      createElement(tag) { return { tag }; },
    },
    Alpine: { store(_key, value) { if (value) player = value; } },
  });
  for (const source of ['views/watch', 'watch-youtube']) {
    vm.runInContext(fs.readFileSync(`frontend/js/${source}.js`, 'utf8'), context);
  }
  const item = { id: 'aqz-KE-bpKQ', title: 'Video' };
  const calls = [];
  const slot = {
    isConnected: true,
    getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 640, height: 360, right: 640, bottom: 360 }),
    append(frame) { this.frame = frame; frame.remove = () => { this.frame = null; }; },
  };
  const watch = Object.assign(Object.create(component.prototype), {
    isConnected: true,
    watchCurrent: item,
    ui: { 'video-slot': slot },
    saveHistory(video, position) { assert.equal(video, item); calls.push(position); },
    renderWatchInfo() {},
    loadComments() {},
  });
  Object.assign(player, {
    open: true,
    external: { inlineSlot: slot, openEmbedded: position => watch.openEmbeddedPlayer(item, position) },
    video: () => ({ currentTime: 42.8 }),
    async close(options) { assert.equal(options.keepExternalPage, true); this.open = false; },
  });
  return { player, watch, slot, calls };
}

test('YouTube fallback closes the shared player and resumes inline at its last position', async () => {
  const { player, watch, slot, calls } = youtubePlayers();
  assert.equal(await player.tryEmbeddedYouTube(), true);
  assert.equal(player.open, false);
  assert.equal(slot.frame.tag, 'iframe');
  const url = new URL(slot.frame.src);
  assert.equal(url.origin, 'https://www.youtube-nocookie.com');
  assert.equal(url.pathname, '/embed/aqz-KE-bpKQ');
  assert.equal(url.searchParams.get('start'), '42');
  assert.equal(url.searchParams.get('playsinline'), '1');
  assert.equal(slot.frame.referrerPolicy, 'strict-origin-when-cross-origin');
  assert.deepEqual(calls, [42.8]);
  watch.removeEmbeddedPlayer();
  assert.equal(slot.frame, null);
});

test('YouTube fallback drops a stale video and preserves the player when its inline slot is hidden', async () => {
  const { player, watch, slot } = youtubePlayers();
  watch.watchCurrent = { id: 'bbbbbbbbbbb' };
  assert.equal(await player.tryEmbeddedYouTube(), false);
  assert.equal(slot.frame, undefined);
  player.open = true;
  slot.getClientRects = () => [];
  assert.equal(await player.tryEmbeddedYouTube(), false);
  assert.equal(player.open, true);
});
