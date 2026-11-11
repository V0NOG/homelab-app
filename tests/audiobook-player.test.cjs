const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function player() {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  let store;
  vm.runInNewContext(source.slice(source.indexOf("  Alpine.store('previewPlayer', {"), source.indexOf('  // Now Playing —')), {
    Alpine: { store: (_, value) => { store = value; } },
    localStorage: { getItem: () => null }, window: {}, isApplePhoneMedia: false,
    document: { createElement: () => ({ volume: 1 }) },
  });
  store.expanded = true;
  store.playing = true;
  return store;
}
function touch(y, options = {}) {
  const point = { clientX: options.x || 100, clientY: y, identifier: 0 };
  return { type: 'touchend', touches: [point], changedTouches: [point],
    currentTarget: { scrollTop: options.scroll || 0 },
    target: { closest: () => options.control || false }, ...options };
}
test('swiping down dismisses the audiobook without interrupting playback', () => {
  const p = player();
  p.startExpandedSwipe(touch(80));
  p.endExpandedSwipe(touch(210));
  assert.equal(p.expanded, false);
  assert.equal(p.playing, true);
});
test('scrolling, scrubbing, horizontal swipes and cancelled gestures never dismiss', () => {
  for (const [start, end] of [
    [touch(80, { scroll: 10 }), touch(210)],
    [touch(80, { control: true }), touch(210)],
    [touch(80), touch(210, { x: 300 })],
    [touch(80), touch(210, { type: 'touchcancel' })],
    [touch(210), touch(80)],
  ]) {
    const p = player(); p.startExpandedSwipe(start); p.endExpandedSwipe(end);
    assert.equal(p.expanded, true);
  }
});
