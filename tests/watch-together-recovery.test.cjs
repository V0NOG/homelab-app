const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function stores() {
  const values = {};
  const window = { addEventListener() {}, Alpine: { store(name, value) {
    if (value) values[name] = value;
    return values[name];
  } } };
  const context = vm.createContext({ window, Alpine: window.Alpine,
    document: { addEventListener(_event, init) { init(); } },
    navigator: { vendor: 'Apple Computer, Inc.', userAgent: 'Safari' },
    localStorage: { getItem: () => null }, performance,
  });
  for (const file of ['frontend/js/views/watch.js', 'frontend/js/watch-together.js'])
    vm.runInContext(fs.readFileSync(file, 'utf8'), context);
  return values;
}

test('source error remains the room status after preparation times out', () => {
  const { player, watchTogether: room } = stores();
  player.open = true;
  player.item = { id: 'abcdefghijk', type: 'youtube', title: 'Video' };
  player.error = 'YouTube asked Atrium’s server to verify its connection.';
  room.session = {media: {kind:'youtube',id:'abcdefghijk'}};
  room.prepareTimedOut = true;
  assert.match(room.syncStatus, /verify its connection/);
});

test('player retry restarts shared preparation and solo YouTube retry remains fresh', () => {
  const { player, watchTogether: room } = stores();
  let retries = 0;
  room.session = {};
  room.prepareTimedOut = true;
  room.retryPreparation = () => retries++;
  player.external = {};
  player.play = () => assert.fail('timed-out room must retry through shared control');
  player.retry();
  assert.equal(retries, 1);
  room.session = null;
  player.item = {id:'abcdefghijk'};
  player.current = 9;
  player._youtubeSourceId = 'failed-source';
  player.play = (id, opts) => {
    assert.equal(id, 'abcdefghijk');
    assert.equal(opts.start, 9);
    assert.equal(opts.fresh, true);
    assert.equal(opts.avoidSource, 'failed-source');
  };
  player.retry();
});
