const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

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
