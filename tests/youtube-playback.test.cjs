const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('YouTube thumbnail preview closes its stream when the pointer leaves during loading', async () => {
  let component;
  let resolve;
  const stopped = [];
  const started = [];
  const request = new Promise(done => { resolve = done; });
  const context = vm.createContext({
    window: {},
    HTMLElement: class {},
    customElements: { define(_name, value) { component = value; } },
    setTimeout,
    clearTimeout,
    API: {
      ytPlay(id, height) {
        assert.equal(height, 360);
        started.push(id);
        return id === 'aaaaaaaaaaa' ? request : Promise.reject(new Error('Second video unavailable'));
      },
      async ytStop(token) { stopped.push(token); },
    },
  });
  vm.runInContext(fs.readFileSync('frontend/js/watch-youtube.js', 'utf8'), context);
  const preview = { artwork: { isConnected: true } };
  const watch = Object.assign(Object.create(component.prototype), {
    videoPreview: preview,
    player: () => null,
  });
  const starting = watch.startVideoPreview(preview, 'aaaaaaaaaaa');
  await Promise.resolve();
  assert.equal(watch.previewRequests.size, 1);
  watch.stopVideoPreview();
  const next = { artwork: { isConnected: true } };
  watch.videoPreview = next;
  await watch.startVideoPreview(next, 'bbbbbbbbbbb');
  assert.deepEqual(started, ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  resolve({ token: 'preview-session' });
  await starting;
  assert.equal(watch.videoPreview, null);
  assert.equal(watch.previewRequests.size, 0);
  assert.deepEqual(stopped, ['preview-session']);
});

test('YouTube Subscriptions and Recommended omit known restricted videos', () => {
  let component;
  const context = vm.createContext({
    window: {},
    HTMLElement: class {},
    customElements: { define(_name, value) { component = value; } },
  });
  vm.runInContext(fs.readFileSync('frontend/js/watch-youtube.js', 'utf8'), context);
  const publicVideo = { id: 'aaaaaaaaaaa', title: 'Public video' };
  const memberVideo = { id: 'bbbbbbbbbbb', title: 'Members video', availability: 'subscriber_only' };
  const learnedRestricted = { id: 'ccccccccccc', title: 'Restricted upload' };
  const watch = Object.assign(Object.create(component.prototype), {
    restrictedVideos: new Set([learnedRestricted.id]),
    recommendationFollows: () => [{ id: 'channel' }],
    subscriptionUploads: new Map([['channel', { items: [memberVideo, learnedRestricted, publicVideo] }]]),
    feed: { items: [{ id: 'ddddddddddd', title: 'Unverified Google feed item' }] },
  });
  const ids = rows => Array.from(rows, row => row.id);
  assert.deepEqual(ids(watch.recentSubscriptionUploads()), [publicVideo.id]);
  assert.deepEqual(ids(watch.recommendedItems([memberVideo, learnedRestricted, publicVideo])), [publicVideo.id]);
});

test('YouTube exposes the mini-player state until it is expanded or closed', () => {
  let component;
  const context = vm.createContext({
    window: {},
    HTMLElement: class {},
    customElements: { define(_name, value) { component = value; } },
  });
  vm.runInContext(fs.readFileSync('frontend/js/watch-youtube.js', 'utf8'), context);
  const attributes = new Set();
  const watch = Object.assign(Object.create(component.prototype), {
    ui: { browse: {}, 'watch-page': {} },
    isConnected: false,
    scroller: () => null,
    toggleAttribute(name, enabled) {
      if (enabled) attributes.add(name);
      else attributes.delete(name);
    },
    removeAttribute: name => attributes.delete(name),
  });
  context.clearInterval = () => {};

  watch.setMinimized(true);
  assert.deepEqual([...attributes], ['data-minimized']);
  assert.equal(watch.ui.browse.hidden, false);

  watch.setMinimized(false);
  assert.deepEqual([...attributes], ['data-watching']);

  watch.setMinimized(true);
  watch.closeWatch();
  assert.equal(attributes.size, 0);
  assert.equal(watch.ui.browse.hidden, false);
});

test('Play all preserves channel order and fetches additional results in the selected sort', async () => {
  let component;
  const calls = [], played = [];
  const [first, second, third] = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc'].map(id => ({ id, title: id }));
  const context = vm.createContext({
    window: {}, HTMLElement: class {}, customElements: { define(_name, value) { component = value; } },
    API: { async ytChannelUploads(...args) { calls.push(args); return { items: [second, third] }; } },
  });
  vm.runInContext(fs.readFileSync('frontend/js/watch-youtube.js', 'utf8'), context);
  const watch = Object.assign(Object.create(component.prototype), {
    availableVideo: () => true,
    play: (...args) => played.push(args),
  });
  watch.playChannelUploads('channel', 'popular', { items: [first, second], nextPage: 2 });
  assert.equal(played[0][0].id, first.id);
  assert.equal(played[0][0].position, 0);
  const queue = played[0][3];
  await Promise.all([watch.loadChannelQueuePage(queue), watch.loadChannelQueuePage(queue)]);
  assert.deepEqual(calls, [['channel', 2, false, 'popular']]);
  assert.deepEqual(Array.from(queue.items, row => row.id), [first.id, second.id, third.id]);
  assert.equal(queue.nextPage, null);
});
