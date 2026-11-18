const test = require('node:test');
const assert = require('node:assert/strict');
const { query, rank, seeds, subscriptionChannels } = require('../frontend/js/youtube-recommendations.js');

const creator = 'UCabcdefghijklmnopqrstuv';
const space = { id: 'space000001', title: 'How the James Webb telescope sees distant galaxies', channel_id: creator, duration: 900, completed: true };
const music = { id: 'music000001', title: 'How to play bebop jazz piano chords', channel_id: 'jazz', duration: 600, position: 250 };
const related = { id: 'space000002', title: 'James Webb telescope discovers ancient galaxies', channel_id: 'science', duration: 700 };
const unrelated = { id: 'food0000001', title: 'How to make the best dinner this year', channel_id: 'cooking', duration: 740 };
const musicRelated = { id: 'music000002', title: 'Bebop jazz piano exercises', channel_id: 'jazz', duration: 800 };
const sameCreator = { id: 'space000003', title: 'History of the Voyager missions', channel_id: creator, duration: 700 };
const short = { id: 'space000004', title: 'A quick joke', channel_id: creator, duration: 20 };

test('Up next ranks topic matches first and fills from personal interests', () => {
  const candidates = [unrelated, musicRelated, sameCreator, short, related, related, space];
  assert.deepEqual(rank({ current: space, history: [music], follows: [{ id: 'jazz' }], candidates }), [related, musicRelated]);
  assert.deepEqual(rank({ current: space, history: [related], candidates }), []);
  assert.deepEqual(rank({ current: space, candidates: [unrelated] }), []);
});

test('Home ranks the same catalog differently for different viewers', () => {
  const candidates = [unrelated, musicRelated, sameCreator, related];
  assert.deepEqual(rank({ history: [space], candidates }), [related]);
  assert.deepEqual(rank({ history: [music], candidates }), [musicRelated]);
  assert.deepEqual(rank({ follows: [{ id: 'cooking' }], candidates }), [unrelated]);
});

test('Home uses distinct engaged watches and removes filler from search topics', () => {
  const skipped = { ...unrelated, position: 1 };
  const secondSpace = { ...space, id: 'space000005', title: 'James Webb telescope and nearby galaxies' };
  assert.deepEqual(seeds([skipped, space, secondSpace, music]), [space, music]);
  assert.equal(query('What is really the best? James Webb Telescope explained!'), 'James Webb Telescope');
});

test('a mirrored title under a different ID does not become the next video', () => {
  const mirror = { ...space, id: 'space000006', title: space.title + ' (Documentary)' };
  const alternate = { ...related, id: 'space000007', title: related.title + ' HD' };
  assert.deepEqual(rank({ current: space, candidates: [mirror, related, alternate] }), [related]);
  assert.deepEqual(rank({ history: [space], candidates: [mirror, related] }), [related]);
});

test('distinct numbered episodes remain eligible', () => {
  const first = { ...space, title: 'James Webb telescope science episode 1' };
  const second = { ...related, title: 'James Webb telescope science episode 2' };
  assert.deepEqual(rank({ current: first, candidates: [second] }), [second]);
});

test('shared words in gameplay and movie clips do not displace a factual match', () => {
  const documentary = { ...space, title: 'Why Egypt Guards This River With an Army' };
  const actualMatch = { ...related, title: 'The Importance of the River Nile in Ancient Egypt' };
  const game = { ...sameCreator, title: 'PHARAOH GUARDS and Army: Egypt Faction Update' };
  const clip = { ...short, title: 'The Prince of Egypt - The River of Blood Scene | Movieclips' };
  assert.deepEqual(rank({ current: documentary, candidates: [game, clip, actualMatch] }), [actualMatch]);
  assert.deepEqual(rank({ history: [documentary], candidates: [game, clip, actualMatch] }), [actualMatch]);
});

test('subscriptions lead Home and can also suggest a different creator on the same subject', () => {
  const subscribed = musicRelated;
  const neighboring = { ...music, id: 'music000003', channel_id: 'another-jazz-creator', title: 'Bebop jazz piano voicings' };
  const follows = [{ id: 'jazz' }];
  assert.equal(rank({ history: [space], follows, candidates: [related, subscribed] })[0], subscribed);
  assert.deepEqual(rank({ follows, subscriptionSeeds: [subscribed], candidates: [unrelated, neighboring, subscribed] }),
    [subscribed, neighboring]);
});

test('Up next prefers a subscribed creator among comparable topic matches', () => {
  const subscribed = { ...related, id: 'space000008', channel_id: 'followed', title: 'James Webb telescope photographs distant galaxies' };
  assert.deepEqual(rank({
    current: space, follows: [{ id: 'followed' }], candidates: [related, unrelated, subscribed],
  }), [subscribed, related]);
});

test('channel sampling reserves room to rotate through subscriptions', () => {
  const follows = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }));
  assert.deepEqual(subscriptionChannels(follows, [{ ...space, channel_id: 'e' }], 2, 0), ['e', 'a']);
  assert.deepEqual(subscriptionChannels(follows, [{ ...space, channel_id: 'e' }], 2, 1), ['e', 'b']);
});

test('Up next mixes related subscriptions and other creators before repeating the current channel', () => {
  const sameChannel = [
    { ...space, id: 'space000011', title: 'James Webb telescope searches for young galaxies' },
    { ...space, id: 'space000012', title: 'James Webb telescope observations of nearby galaxies' },
    { ...space, id: 'space000013', title: 'James Webb telescope takes images of distant galaxies' },
  ];
  const subscribed = { ...related, id: 'space000014', channel_id: 'followed', title: 'James Webb telescope studies galaxy formation' };
  const result = rank({ current: space, follows: [{ id: creator }, { id: 'followed' }], candidates: [...sameChannel, related, subscribed] });
  assert.equal(result[0], subscribed);
  assert.equal(new Set(result.filter(row => row.channel_id !== 'outside').slice(0, 3).map(row => row.channel_id)).size, 3);
  assert.equal(result.length, 5);
});

test('Home uses engineering watch history to recommend a related genre without shared title words', () => {
  const watched = { ...space, title: 'Restoring a vintage milling machine with CNC' };
  const engineering = { ...related, title: 'Robotics and fabrication in a tiny workshop' };
  const candidates = [engineering, unrelated];
  assert.deepEqual(rank({ history: [watched], candidates }), [engineering]);
  assert.deepEqual(rank({ history: [music], candidates }), []);
  assert.deepEqual(rank({ history: [watched], follows: [{ id: 'cooking' }], candidates }), [unrelated, engineering]);
});

test('Home mixes about 70 percent subscriptions and rotates subscribed creators', () => {
  const follows = ['makerA', 'makerB', 'makerC'].map(id => ({ id }));
  const titles = ['CNC Milling', 'Welding Stainless', 'Robot Actuators', 'Mechanical Prototypes', 'Machining Brass', 'Bridge Engineering', 'Fabrication Fixtures', '3D Printing'];
  const candidates = [...follows.map(row => row.id), 'outside'].flatMap((channel_id, channel) =>
    titles.map((title, index) => ({
      id: 'feed' + String(channel * 10 + index).padStart(7, '0'),
      title: title + ' ' + (channel + 1), channel_id, duration: 700,
    })));
  const history = [{ ...space, title: 'Engineering a turbine', completed: true }];
  const result = rank({ candidates, follows, history, limit: 20 });
  assert.equal(result.filter(row => row.channel_id !== 'outside').length, 14);
  assert.equal(new Set(result.filter(row => row.channel_id !== 'outside').slice(0, 3).map(row => row.channel_id)).size, 3);
});

test('repeated searches and queued channels can shape Home without a watch history', () => {
  const machining = { ...related, title: 'CNC machining with a desktop mill' };
  const signals = [{ action: 'search', title: 'CNC machining', count: 3 }];
  assert.deepEqual(rank({ candidates: [unrelated, machining], signals }), [machining]);
  assert.deepEqual(rank({ candidates: [unrelated, machining] }), []);
});

test('Dismissed videos stay out of Home and Up Next for the viewer who dismissed them', () => {
  const candidates = [related];
  assert.deepEqual(rank({ history: [space], candidates }), [related]);
  assert.deepEqual(rank({ history: [space], candidates, dismissed: [related.id] }), []);
  assert.deepEqual(rank({ current: space, candidates, dismissed: [related.id] }), []);
});


test('Home prefers last week, then recent months, ahead of older subscriptions', () => {
  const ago = days => new Date(Date.now() - days * 86400000).toISOString();
  const rows = [
    { id: 'test0000001', title: 'Assembling a hydraulic press', published_at: ago(400) },
    { id: 'test0000002', title: 'First flight over Scotland', published_at: ago(56) },
    { id: 'test0000003', title: 'Autumn wildlife photography', published_at: ago(5) },
  ].map(row => ({ ...row, channel_id: 'subscribed' }));
  assert.deepEqual(rank({ follows: [{ id: 'subscribed' }], candidates: rows }), [...rows].reverse());
});
