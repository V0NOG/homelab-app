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
