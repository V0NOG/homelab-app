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

test('Watch filters downloaded movies and TV without mixing in YouTube or online titles', () => {
  const { view } = setup(true);
  view.videoItems = [
    { id: 'movie', root: 'movies', title: 'Iron Man' },
    { id: 'episode', root: 'tv', title: 'Pilot', series_title: 'Example Show' },
    { id: 'youtube', youtube_id: 'aaaaaaaaaaa', title: 'Behind the scenes' },
  ];
  const ids = rows => Array.from(rows, row => row.item.id);
  assert.deepEqual(ids(view.workspaceVideoRows('home')), ['movie', 'episode']);
  assert.deepEqual(ids(view.workspaceVideoRows('movies')), ['movie']);
  view.managerQuery = 'example';
  assert.deepEqual(ids(view.workspaceVideoRows('shows')), ['episode']);
});

test('saved playlists keep their song order and route only downloaded songs to offline playback', () => {
  const queued = [];
  const context = vm.createContext({
    window: { matchMedia: () => ({ matches: false }) },
    Alpine: { store: () => ({ offlineMode: true }), $data: element => element },
    document: { querySelector: () => ({ playOfflineMusic(item, tracks) {
      queued.push(item.id, Array.from(tracks, row => row.id));
    } }) },
  });
  vm.runInContext(fs.readFileSync('frontend/js/views/music-cinema.js', 'utf8'), context);
  const view = context.musicCinemaView();
  view.savedPlaylistIndex = [{ id: 'playlist', name: 'Playlist', tracks: ['2', 'nonsaved', '1'] }];
  view.offlineMusicItems = [
    { id: 'music:1', track_id: '1', offline: true },
    { id: 'music:2', track_id: '2', offline: true, cover_object_url: 'blob:cover' },
  ];
  view.libraryItems = [{ id: 'online' }];
  const current = view.displayedPlaylist();
  assert.deepEqual(Array.from(current.coverUrls), ['blob:cover']);
  assert.deepEqual(Array.from(view.musicLibraryRows(), row => row.id), ['music:1', 'music:2']);
  view.playPlaylist();
  assert.deepEqual(queued, ['music:2', ['music:2', 'music:1']]);
});

test('Music groups equivalent artist credits and keeps their tracks in the artist view', () => {
  const context = vm.createContext({ window: {}, Alpine: { store: () => ({ offlineMode: false }) } });
  vm.runInContext(fs.readFileSync('frontend/js/views/music-cinema.js', 'utf8'), context);
  const view = context.musicCinemaView();
  view.coverUrl = () => '';
  view.libraryItems = [
    { id: '1', artist: "DMA'S", title: 'Track one' },
    { id: '2', artist: 'DMA’s', title: "DMA's - Track two (Live)" },
    { id: '3', artist: 'Massive Attack; Horace Andy', title: 'Angel' },
    { id: '4', artist: 'Massive Attack, Hope Sandoval', albumArtist: 'Massive Attack', title: 'Paradise Circus' },
    { id: '5', artist: 'Tyler, The Creator', title: 'Song' },
    { id: '6', artist: 'The Prodigy', title: 'Prodigy - Different title' },
  ];
  const artists = view.desktopLibraryCollections('artists');
  assert.deepEqual(Array.from(artists, row => [row.label, row.count]), [
    ["DMA'S", 2], ['Massive Attack', 2], ['The Prodigy', 1], ['Tyler, The Creator', 1],
  ]);
  view.musicAlbum = artists[0];
  assert.deepEqual(Array.from(view.musicAlbumTracks(), row => row.id), ['1', '2']);
  assert.equal(view.itemTitle(view.libraryItems[1]), 'Track two (Live)');
  assert.equal(view.itemTitle(view.libraryItems[5]), 'Prodigy - Different title');
});
