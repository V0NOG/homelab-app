const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function player(overrides = {}) {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  let store;
  vm.runInNewContext(source.slice(source.indexOf("  Alpine.store('previewPlayer', {"), source.indexOf('  // Now Playing —')), {
    Alpine: { store: (_, value) => { store = value; } },
    localStorage: { getItem: () => null }, window: {}, isApplePhoneMedia: false,
    document: { createElement: () => ({ volume: 1 }) },
    ...overrides,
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

test('the audiobook sheet settles from the last finger position and keeps playing', async () => {
  let frame;
  let resolveAnimation;
  const surface = {
    scrollTop: 0, style: {},
    animate(keyframes) {
      assert.equal(keyframes[0].translate, '0 118px');
      assert.equal(keyframes[1].translate, '0 100%');
      return { finished: new Promise(resolve => { resolveAnimation = resolve; }), cancel() {} };
    },
  };
  const p = player({
    requestAnimationFrame: paint => { frame = paint; return 1; },
    cancelAnimationFrame() {}, matchMedia: () => ({ matches: false }),
  });
  p.startExpandedSwipe(touch(80, { currentTarget: surface }));
  p.moveExpandedSwipe(touch(210, { currentTarget: surface }));
  frame();
  assert.equal(surface.style.translate, '0 118px');
  p.endExpandedSwipe(touch(210, { currentTarget: surface }));
  assert.equal(p.expanded, true);
  resolveAnimation();
  await new Promise(setImmediate);
  assert.equal(p.expanded, false);
  assert.equal(p.playing, true);
});
