const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(wide, stores = {}) {
  const calls = [];
  const reader = {
    loadOfflineItems: async () => calls.push('load saved chapters'),
    openOfflineRecord: async record => calls.push(record.id),
    openOfflineBook: async record => calls.push(record.id),
  };
  const ctx = vm.createContext({
    window: { matchMedia: () => ({ matches: wide }), scrollTo() {}, PiMediaOffline: stores.storage },
    URL,
    localStorage: { getItem: key => key === 'hl_offline_tab' ? 'books' : null },
    booksView: () => ({}),
    document: { querySelector: () => reader },
    Alpine: {
      store: name => name === 'previewPlayer' ? stores.player : { showTab: tab => calls.push(tab), toast: message => assert.fail(message) },
      nextTick: async cb => cb?.(),
      $data: element => element,
    },
  });
  vm.runInContext(fs.readFileSync('frontend/js/views/offline-page.js', 'utf8'), ctx);
  return { view: ctx.offlineView(), calls };
}

test('desktop Offline starts at the glass library even with a persisted legacy tab', () => {
  assert.equal(setup(true).view.tab, 'manage');
  assert.equal(setup(false).view.tab, 'books');
});

test('desktop Offline opens the current manga reader at the last read saved chapter', async () => {
  const { view, calls } = setup(true);
  const records = [{ id: 'chapter-one' }, { id: 'chapter-two' }];
  view.mangaProgress = { 'chapter-two': { updated_at: 100 } };
  await view.openDesktopManagerRow({ kind: 'manga', item: records[0], group: { records } });
  assert.deepEqual(calls, ['manga_cinema', 'load saved chapters', 'chapter-two']);
  assert.equal(view.mangaReader.open, false);
});

test('desktop Offline launches the current book reader and shared video player', async () => {
  const { view, calls } = setup(true);
  view.playVideoInPlayer = async item => { calls.push(item.id); return true; };
  await view.openDesktopManagerRow({ kind: 'book', item: { id: 'saved-book' } });
  await view.openDesktopManagerRow({ kind: 'youtube', item: { id: 'saved-video' } });
  assert.deepEqual(calls, ['books', 'saved-book', 'saved-video']);
  assert.equal(view.tab, 'manage');
});


test('the phone unlocks audio before storage and queues the next saved song without requests', async () => {
  const frames = [];
  const player = {
    _xfUnlock: () => frames.push('unlock'),
    play(item, queue) { this.item = item; this.queue = queue; frames.push(item.id); },
    prebufferNext: () => frames.push('ready'),
  };
  const songs = [{ id: 'one', title: 'One' }, { id: 'two', title: 'Two' }];
  const storage = {
    musicObjectUrl: async (item, options) => {
      assert.equal(options.cover, false);
      frames.push('storage:' + item.id);
      return { item, url: 'blob:' + item.id };
    },
    listMusic: async () => songs,
  };
  const { view } = setup(false, { player, storage });
  await view.playOfflineMusic(songs[0]);
  await new Promise(setImmediate);
  assert.deepEqual(frames, ['unlock', 'storage:one', 'offline-music:one', 'storage:two', 'ready']);
  assert.equal(player.queue[1].streamUrl, 'blob:two');
});
