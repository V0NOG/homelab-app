const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../frontend/js/views/books.js'), 'utf8');
const oceanEdition = {
  title: 'Kafka on the Shore', author: 'Haruki Murakami', extension: 'epub',
  source: 'oceanofpdf', _src: 'oceanofpdf', direct_download: true,
  download_url: 'https://oceanofpdf.com/authors/haruki-murakami/kafka-on-the-shore/',
};
const catalogEdition = {
  title: 'Kafka on the Shore', author: 'Haruki Murakami', isbn: '9781400079278',
  _suggestionKind: 'catalog',
};

function view(api = {}) {
  const context = vm.createContext({
    API: api, fmtBytes: String, setTimeout, clearTimeout,
    localStorage: { getItem: () => null },
  });
  vm.runInContext(source, context);
  const result = context.booksView();
  result.bookRecommendationItems = () => [];
  return result;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('the exact OceanofPDF edition leads title, author and by-author searches', () => {
  const books = view();
  const anthology = { ...oceanEdition, title: 'Novels by Haruki Murakami: Norwegian Wood, Kafka on the Shore, the Wind-Up Bird Chronicle', author: 'Books LLC' };
  books.bookSuggestionResults = [anthology, catalogEdition, oceanEdition];
  for (const query of ['Kafka on the Shore', 'Kafka on the Shore by Murakami', 'Murakami Kafka Shore']) {
    books.query = query;
    assert.equal(books.bookSuggestionItems()[0].source, 'oceanofpdf', query);
    assert.equal(books.bookSuggestionItems()[0].title, 'Kafka on the Shore', query);
  }
  books.query = 'Kafka on the Shore by another author';
  assert.equal(books.bookSuggestionItems().length, 0);
});

test('OceanofPDF requests serialize and discard superseded typing', async () => {
  const first = deferred();
  const calls = [];
  const books = view({ booksSearch: (q, source) => {
    calls.push([q, source]);
    return calls.length === 1 ? first.promise : Promise.resolve({ results: [oceanEdition] });
  } });
  const old = books.searchOceanEditions('kaf');
  const stale = books.searchOceanEditions('kafka on', undefined, () => false);
  const latest = books.searchOceanEditions('Kafka on the Shore');
  assert.equal(calls.length, 1);
  first.resolve({ results: [] });
  await Promise.all([old, stale, latest]);
  assert.deepEqual(calls.map(call => call[0]), ['kaf', 'Kafka on the Shore']);
  assert.equal(books._bookOceanSearchRequest, null);
});

test('opening a catalog result waits for OceanofPDF before considering torrents', async () => {
  const pending = deferred();
  let torrentCalls = 0;
  const books = view({
    booksSearch: () => pending.promise,
    torrentSearch: async () => { torrentCalls += 1; return { results: [] }; },
  });
  books.selectedBook = catalogEdition;
  const suggestion = books.searchOceanEditions('Kafka on the Shore');
  const resolution = books.resolveBookDetailEdition(catalogEdition, { toast: false });
  assert.equal(torrentCalls, 0);
  pending.resolve({ results: [oceanEdition] });
  await suggestion;
  const edition = await resolution;
  assert.equal(edition.source, 'oceanofpdf');
  assert.equal(torrentCalls, 0);
});

test('the dropdown replaces catalog-only suggestions when OceanofPDF finishes', async () => {
  const pending = deferred();
  const books = view({
    bookRecommendationSeeds: async () => ({ items: [catalogEdition] }),
    booksSearch: () => pending.promise,
  });
  books.query = 'Kafka on the Shore by Murakami';
  books.bookSuggestionsOwner = 'desktop-top';
  const search = books.searchBookSuggestions(books.query, 'desktop-top');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(books.bookSuggestionLoading, true);
  pending.resolve({ results: [oceanEdition] });
  await search;
  assert.equal(books.bookSuggestionLoading, false);
  assert.equal(books.bookSuggestionItems()[0].source, 'oceanofpdf');
  assert.match(books.status, /downloadable OceanofPDF/);
});
