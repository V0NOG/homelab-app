const test = require('node:test');
const assert = require('node:assert/strict');
const { query, rank, seeds } = require('../frontend/js/youtube-recommendations.js');

const creator = 'UCabcdefghijklmnopqrstuv';
const space = { id: 'space000001', title: 'How the James Webb telescope sees distant galaxies', channel_id: creator, duration: 900, completed: true };
const music = { id: 'music000001', title: 'How to play bebop jazz piano chords', channel_id: 'jazz', duration: 600, position: 250 };
const related = { id: 'space000002', title: 'James Webb telescope discovers ancient galaxies', channel_id: 'science', duration: 700 };
const unrelated = { id: 'food0000001', title: 'How to make the best dinner this year', channel_id: 'cooking', duration: 740 };
const musicRelated = { id: 'music000002', title: 'Bebop jazz piano exercises', channel_id: 'jazz', duration: 800 };
const sameCreator = { id: 'space000003', title: 'History of the Voyager missions', channel_id: creator, duration: 700 };
const short = { id: 'space000004', title: 'A quick joke', channel_id: creator, duration: 20 };

test('Up next requires relevance to the open video and prefers the closest topic over a channel-only match', () => {
  const candidates = [unrelated, musicRelated, sameCreator, short, related, related, space];
  assert.deepEqual(rank({ current: space, history: [music], follows: [{ id: 'jazz' }], candidates }), [related, sameCreator]);
  assert.deepEqual(rank({ current: space, history: [related], candidates }), [sameCreator]);
  assert.deepEqual(rank({ current: space, candidates: [unrelated] }), []);
});

test('Home ranks the same catalog differently for different viewers', () => {
  const candidates = [unrelated, musicRelated, sameCreator, related];
  assert.deepEqual(rank({ history: [space], candidates }), [related, sameCreator]);
  assert.deepEqual(rank({ history: [music], candidates }), [musicRelated]);
  assert.deepEqual(rank({ follows: [{ id: 'cooking' }], candidates }), [unrelated]);
});

test('Home uses distinct engaged watches and removes filler from search topics', () => {
  const skipped = { ...unrelated, position: 1 };
  const secondSpace = { ...space, id: 'space000005', title: 'James Webb telescope and nearby galaxies' };
  assert.deepEqual(seeds([skipped, space, secondSpace, music]), [space, music]);
  assert.equal(query('What is really the best? James Webb Telescope explained!'), 'James Webb Telescope');
});
