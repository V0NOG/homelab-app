const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function playerForTest({ phone = true, width = 390, height = 844 } = {}) {
  let player;
  const timers = new Map();
  let timerId = 0;
  const context = vm.createContext({
    window: { innerHeight: height, addEventListener() {} },
    document: {
      addEventListener(type, handler) { if (type === 'alpine:init') handler(); },
      getElementById: () => null,
      documentElement: { clientWidth: width, classList: { contains: name => name === 'pm3-on' && phone } },
    },
    navigator: { userAgent: 'iPhone' },
    localStorage: { getItem: () => null },
    Alpine: { store(_name, value) { player = value; }, nextTick: fn => fn?.() },
    matchMedia: query => ({ matches: query === '(max-width: 760px)' ? phone : true }),
    setTimeout(fn, delay) { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext(fs.readFileSync('frontend/js/views/watch.js', 'utf8'), context);
  return { player, timers, document: context.document };
}

function scrubEvent(type, pointerId, clientX) {
  return {
    type, pointerId, clientX, pointerType: 'touch', isPrimary: true, button: 0,
    currentTarget: { getBoundingClientRect: () => ({ left: 20, width: 300 }), setPointerCapture() {} },
  };
}

test('Next stays busy across the attachment change and can paint even when the new episode is ready immediately', () => {
  const { player, timers } = playerForTest();
  Object.assign(player, {
    item: { id: 'first' },
    video: () => ({ readyState: 4 }),
    _actionMedia: 'second',
  });
  player.beginAction('next', 'Loading next episode…');
  player.item = { id: 'second' };
  player.settleAction();
  assert.equal(player.controlBusy('next'), true);
  assert.equal(player._nextSpinnerTimer, null);

  player._attachSerial++;
  player.settleAction();
  assert.equal(player.controlBusy('next'), true);
  const completion = timers.get(player._nextSpinnerTimer);
  assert.ok(completion.delay > 0 && completion.delay <= 320);
  player._nextSpinnerUntil = 0;
  completion.fn();
  assert.equal(player.controlBusy('next'), false);
});

test('holding the video timeline keeps its storyboard visible and commits only the active pointer on release', () => {
  const { player, timers } = playerForTest();
  const seeks = [];
  Object.assign(player, {
    duration: 120, paused: false, timelinePreviews: true, seekTo: sec => seeks.push(sec),
    trickplay: { count: 12, interval: 10, cols: 2, rows: 2, width: 100, height: 56, url: '/sheet/{index}.jpg' },
  });
  player.scrubStart(scrubEvent('pointerdown', 1, 170));
  assert.equal(player.hover.thumb.url, '/sheet/1.jpg');
  assert.equal(player.hover.sec, 60);
  timers.get(player._hideTimer).fn();
  assert.equal(player.controls, true);
  player.scrubMove(scrubEvent('pointermove', 2, 320));
  assert.equal(player.hover.sec, 60);
  player.scrubMove(scrubEvent('pointermove', 1, 320));
  assert.equal(player.hover.sec, 120);
  assert.deepEqual(seeks, []);
  player.scrubEnd({ ...scrubEvent('pointerup', 1, 320), currentTarget: null });
  assert.deepEqual(seeks, [120]);
  assert.equal(player.hover, null);

  player.scrubStart(scrubEvent('pointerdown', 3, 170));
  player.scrubEnd(scrubEvent('pointercancel', 3, 170));
  assert.equal(player.scrubbing, false);
  assert.deepEqual(seeks, [120]);
});

test('file-backed video previews decode from a separate element and release it after seeking', () => {
  const { player, timers, document } = playerForTest();
  const activeVideo = { currentTime: 12, currentSrc: 'blob:saved-video' };
  const preview = {
    duration: 120, currentTime: 0, videoWidth: 1920, videoHeight: 1080, readyState: 2,
    removeAttribute() { this.src = ''; }, load() {},
  };
  const canvas = {
    getContext: () => ({ drawImage(video) { assert.equal(video, preview); } }),
    toDataURL: () => 'data:image/jpeg;base64,AAAA',
  };
  document.createElement = name => name === 'video' ? preview : canvas;
  Object.assign(player, { timelinePreviews: true, kind: 'file', duration: 120, video: () => activeVideo });
  player.scrubStart(scrubEvent('pointerdown', 1, 170));
  timers.get(player._scrubFrameTimer).fn();
  assert.equal(preview.src, activeVideo.currentSrc);
  preview.onloadedmetadata();
  preview.onseeked();
  assert.equal(preview.currentTime, 60);
  assert.equal(activeVideo.currentTime, 12);
  assert.equal(player.hover.thumb.url, 'data:image/jpeg;base64,AAAA');
  player.scrubEnd(scrubEvent('pointerup', 1, 170));
  assert.equal(activeVideo.currentTime, 60);
  assert.equal(preview.src, '');
});

test('the phone mini player keeps its drop height on either edge while desktop uses corners', () => {
  for (const { phone, left, side, top } of [
    { phone: true, left: 25, side: 'bottom-left', top: 360 },
    { phone: true, left: 205, side: 'bottom-right', top: 210 },
    { phone: false, left: 25, side: 'top-left', top: 110 },
  ]) {
    const { player } = playerForTest({ phone });
    const props = new Map();
    const root = {
      style: { setProperty: (k, v) => props.set(k, v) },
      getBoundingClientRect: () => ({ left, width: 165, top, height: 93 }),
    };
    Object.assign(player, { minimized: true, _miniDrag: { id: 1, moved: true }, root: () => root });
    player.endMiniDrag({ type: 'pointerup', pointerId: 1 });
    assert.equal(player.miniCorner, side);
    assert.equal(props.get('--mini-y'), phone ? `${top}px` : undefined);
  }
});

test('expanding a desktop micro player with a hidden YouTube slot stays on the current page', async () => {
  const { player } = playerForTest({ phone: false, width: 900 });
  const attached = [];
  Object.assign(player, {
    minimized: true, open: true,
    external: {
      inlineSlot: { isConnected: true, getRootNode: () => ({ host: { getClientRects: () => [] } }) },
      restoreInline: () => assert.fail('The desktop player should not navigate to YouTube'),
    },
    root: () => ({ getBoundingClientRect: () => ({ width: 165, height: 93 }) }),
    miniLayer() {},
    presentExternal: slot => attached.push(slot),
  });
  await player.expandVideo();
  assert.equal(player.minimized, false);
  assert.deepEqual(attached, [null]);
});

test('desktop video controls hide immediately on pointer exit while touch and scrubbing keep them visible', () => {
  const { player, timers } = playerForTest({ phone: false });
  player.paused = false;
  player.poke();
  const mouse = { pointerType: 'mouse', currentTarget: { querySelector: () => null } };
  player.leavePlayer({ ...mouse, pointerType: 'touch' });
  assert.equal(player.controls, true);
  player.scrubbing = true;
  player.leavePlayer(mouse);
  assert.equal(player.controls, true);
  player.scrubbing = false;
  player.leavePlayer(mouse);
  assert.equal(player.controls, false);
  assert.ok(!timers.has(player._hideTimer));
});
