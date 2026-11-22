const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function views(api = {}) {
  const stores = { app: { toast() {}, showTab(tab) { this.activeTab = tab; } } };
  const ctx = vm.createContext({ API: api, fmtBytes: String, fmtDate: String, statusPillClass: String,
    localStorage: { getItem: () => null }, window: { dispatchEvent() {}, matchMedia: () => ({ matches: false }) },
    CustomEvent: class {}, setTimeout, clearTimeout,
    Alpine: { store(name, value) { if (value) stores[name] = value; return stores[name]; } },
  });
  const app = fs.readFileSync('frontend/js/app.js', 'utf8');
  vm.runInContext(app.slice(app.indexOf("  Alpine.store('queue', {"), app.indexOf("  Alpine.store('offlineDownloads', {")), ctx);
  for (const name of ['books', 'queue', 'torrents']) vm.runInContext(fs.readFileSync(`frontend/js/views/${name}.js`, 'utf8'), ctx);
  stores.queue.poll = async () => {};
  return { books: ctx.booksView(), downloads: ctx.queueView(), review: ctx.reviewModal(), stores };
}
test('Downloads and its badge include books and audiobooks, with consistent type/status filters', () => {
  const { downloads, stores } = views();
  const rows = [
    { id: 'movie', category: 'movies', status: 'downloading' },
    { id: 'ebook', category: 'books', workflow_owner: 'books', status: 'ready' },
    { id: 'audio', category: 'audiobooks', workflow_owner: 'books', status: 'ready', auto_move_pending: true },
  ];
  stores.queue.torrentItems = rows;
  assert.equal(downloads.torrentItems.length, 3);
  assert.equal(stores.queue.activeCount, 2);
  assert.equal(stores.queue.reviewCount, 1);
  assert.equal(stores.queue.badgeCount, 3);
  for (const [type, id] of [['torrent', 'movie'], ['books', 'ebook'], ['audiobooks', 'audio']]) {
    downloads.filterType = type;
    assert.equal(downloads._filter(rows, 'torrent')[0].id, id);
    assert.equal(downloads._filter(rows, 'torrent').length, 1);
  }
  downloads.filterType = 'all'; downloads.filterStatus = 'review';
  assert.equal(downloads._filter(rows, 'torrent')[0].id, 'ebook');
  assert.equal(downloads._filter(rows, 'torrent').length, 1);
});
test('retired Books transfer links open Downloads and retain the current Books page', () => {
  const { books, stores } = views();
  books.section = 'library';
  for (const route of ['queue', 'transfers', 'delivery']) {
    books.setSection(route);
    assert.equal(stores.app.activeTab, 'queue');
    assert.equal(books.section, 'library');
  }
});
test('shared review handles an ebook without routing it to Movies or discarding delivery choices', async () => {
  let request;
  const { review } = views({
    torrentPrepare: async () => ({ suggested_dest: 'books', suggested_title: 'The Book', suggested_author: 'Author',
      files: [{ rel: 'The Book.epub', ext: '.epub', default_action: 'keep' }] }),
    torrentProcess: async body => { request = body; return {}; },
  });
  await review.openReview({ id: 'ebook', category: 'books' });
  assert.equal(review.destType, 'books');
  assert.equal(review.reviewDest, '/mnt/media/Books/Author/');
  await review.approveMove();
  assert.equal(request.dest_type, 'books');
  assert.equal(request.book_author, 'Author');
  assert.equal(request.keep_files[0], 'The Book.epub');
  assert.equal('delivery_target' in request, false);
});
test('mixed Library keeps ebook/audio identities separate and filters the inspector', () => {
  const { books } = views();
  books.recentlyAdded = [{ id: 'same', title: 'White Nights', rel: 'White Nights.epub' }];
  books.audioLibraryItems = [{ id: 'same', title: 'White Nights', author: 'Fyodor Dostoevsky', rel: 'White Nights', tracks: [{ rel: 'White Nights/book.m4b' }] }];
  books.bookPendingLibraryItems = () => [];
  const all = books.combinedLibraryItems();
  assert.equal(all.length, 2);
  assert.notEqual(books.bookLibraryItemKey(all[0]), books.bookLibraryItemKey(all[1]));
  books.libraryFilter = 'audiobooks';
  assert.equal(books.filteredLibraryItems().length, 1);
  assert.equal(books.librarySelectedItem()._kind, 'audiobook');
  assert.equal(books.bookFormat(books.librarySelectedItem()), 'Audiobook');
  books.libraryQuery = 'not on the shelf';
  assert.equal(books.librarySelectedItem(), null);
});
test('a matching audiobook does not hide an ebook download in progress', () => {
  const { books } = views();
  books.audioLibraryItems = [{ title: 'White Nights', id: 'audio' }];
  books.bookPendingLibraryItems = () => [{ title: 'White Nights', id: 'pending', _kind: 'book', _pending: true }];
  assert.equal(books.combinedLibraryItems().length, 2);
});
test('Library offline action uses audiobook storage for an audiobook', async () => {
  const { books } = views();
  const audio = { id: 'audio', _kind: 'audiobook' };
  let saved;
  books.toggleAudiobookOffline = async item => { saved = item; };
  books.saveBookOffline = () => { throw new Error('ebook storage must not receive audio'); };
  await books.saveBookDetailOffline(audio);
  assert.equal(saved, audio);
  books.isAudiobookOffline = () => true;
  assert.equal(books.isBookOffline(audio), true);
});

test('download notices report the actual result once for the requesting account', () => {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  const vmContext = { API: { cacheIdentity: () => 'alice' }, window: {}, document: { hidden: false } };
  const app = vm.runInNewContext('({' + source.slice(source.indexOf('    _queueNotificationKey('),
    source.indexOf('    markUpdateAvailable(')) + '})', vmContext);
  const notes = [];
  app.user = { username: 'Alice' };
  app.toast = (body, tone, options) => notes.push([options.title, body, tone]);
  const make = id => ({ id, title: id, requested_by_users: ['alice'], status: 'downloading', ui_state: 'active' });
  const pending = ['Imported anime', 'Cancelled anime', 'Unmatched anime', 'Missing files', 'Failed anime', 'Other account'].map(make);
  pending[5].requested_by_users = ['bob'];
  app._handleQueueNotifications(pending);
  app._handleQueueNotifications(pending.map(row => ({ ...row, status: 'ready', ui_state: 'review', auto_move_pending: true })));
  assert.deepEqual(notes, []);
  const outcomes = [
    { status: 'moved', ui_state: 'done' },
    { status: 'cancelled', ui_state: 'failed' },
    { status: 'ready', ui_state: 'review', review_reason: 'Library match needs confirmation' },
    { status: 'staging_missing', ui_state: 'review' },
    { status: 'failed', ui_state: 'failed', diagnostic: 'Transmission could not read the staging folder' },
    { status: 'ready', ui_state: 'review' },
  ];
  const completed = pending.map((row, index) => ({ ...row, ...outcomes[index] }));
  app._handleQueueNotifications(completed);
  app._handleQueueNotifications(completed);
  assert.deepEqual(notes, [
    ['Added to your library', 'Imported anime', 'ok'],
    ['Download needs review', 'Unmatched anime · Library match needs confirmation', 'warn'],
    ['Download files need a recheck', 'Missing files · Atrium could not find the downloaded files. Open Downloads and use Recheck.', 'warn'],
    ['Download failed', 'Failed anime · Transmission could not read the staging folder', 'bad'],
  ]);
});
