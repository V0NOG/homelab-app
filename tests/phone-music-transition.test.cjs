const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function player(fetch, api = {}) {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  let state;
  const ctx = vm.createContext({
    Alpine: { store: (_, value) => { if (value) state = value; return state; } },
    localStorage: { getItem: () => null }, navigator: { userAgent: 'iPhone' }, window: {},
    location: { href: 'http://pimedia.test/' }, API: api,
    document: { createElement: () => ({ get volume() { return 1; }, set volume(_) {} }) },
    fetch, AbortController, URL, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(source.slice(source.indexOf('  const isApplePhoneMedia ='), source.indexOf('  // Now Playing —')), ctx);
  state.openKey = 'current';
  state.item = { id: 'current', provider: 'navidrome' };
  state.queue = [{ key: 'current' }, { key: 'next', streamUrl: '/track', provider: 'navidrome' }];
  return { state, media: vm.runInContext('pmXf', ctx) };
}

test('phone preload retains complete audio for playback and rejects partial audio', async () => {
  for (const [total, expected] of [[4, true], [8, false]]) {
    let consumed = 0;
    const { state, media } = player(async (_, options) => {
      assert.equal(options.headers.Range, 'bytes=0-25165823');
      return {
        ok: true, status: 206,
        headers: new Headers({ 'content-length': '4', 'content-range': `bytes 0-3/${total}` }),
        blob: async () => { consumed++; return new Blob(['test'], { type: 'audio/mpeg' }); },
      };
    });
    state.prebufferNext();
    await new Promise(setImmediate);
    assert.equal(Boolean(media.next.blob), expected);
    assert.equal(consumed, expected ? 1 : 0);
    state._dropNextMedia();
    assert.equal(media.next, null);
  }
});

test('source-switch pause keeps the outgoing fade, normal pause stops it', () => {
  const { state, media } = player(async () => {});
  state._audioEl = { paused: true };
  media.tail = { key: 'current' };
  state._shouldAutoplay = true;
  state.onPause();
  assert.ok(media.tail);
  state._shouldAutoplay = false;
  state.onPause();
  assert.equal(media.tail, null);
});

test('two consecutive ended events advance through the same audio element', async () => {
  const { state, media } = player(async () => {});
  const starts = [];
  const audio = {
    src: 'http://pimedia.test/first', paused: false, volume: 1, load() {},
    pause() { this.paused = true; },
    async play() { starts.push(this.src); this.paused = false; state.onPlaying({ target: this }); },
  };
  state._audioEl = audio;
  state.autoplay = false;
  state._armLoadTimeout = () => {};
  state._syncMediaSession = () => {};
  const queue = ['first', 'second', 'third'].map(key => ({ key, url: '/' + key, streamUrl: '/' + key, provider: 'navidrome' }));
  state.item = queue[0];
  state.openKey = 'first';
  state.queue = queue;
  for (const track of queue.slice(1)) {
    media.next = { trackKey: track.key, url: track.streamUrl, controller: new AbortController(), blob: new Blob(['track'], { type: 'audio/mpeg' }) };
    state.onEnded();
    await new Promise(setImmediate);
    assert.equal(state.openKey, track.key);
    assert.equal(state._audioEl, audio);
    assert.equal(state.playing, true);
    assert.match(audio.src, /^blob:/);
  }
  assert.equal(starts.length, 2);
  state.close(false);
});

test('canplay keeps the startup deadline and a rejected prepared track immediately uses its original stream', async () => {
  const { state, media } = player(async () => {});
  const blob = URL.createObjectURL(new Blob(['prepared'], { type: 'audio/mpeg' }));
  const stream = 'http://pimedia.test/track';
  const starts = [];
  const audio = {
    src: blob, paused: true, duration: 100, load() {},
    async play() {
      starts.push(this.src);
      if (this.src === blob) throw Object.assign(new Error('Unsupported media'), { name: 'NotSupportedError' });
      this.paused = false;
      state.onPlaying({ target: this });
    },
  };
  media.playbackBlob = { url: blob, stream };
  state.audioUrl = blob;
  state._audioEl = audio;
  state._shouldAutoplay = true;
  state.loading = true;
  state._armLoadTimeout = () => {};
  state._syncMediaSession = () => {};
  state._syncMediaPosition = () => {};
  state.onReady({ target: audio });
  assert.equal(state.loading, true);
  state.onReady({ target: audio });
  await new Promise(setImmediate);
  assert.deepEqual(starts, [blob, stream]);
  assert.equal(state.playing, true);
  assert.equal(state.loading, false);
});

test('autoplay skips the same song under another queue key and falls back to a different library song', async () => {
  const original = { key: 'current', id: '1', title: 'Song', artist: 'Artist', provider: 'navidrome', url: '/one' };
  const duplicate = { ...original, key: 'another-key', id: '2' };
  const next = { id: '3', title: 'Next song', artist: 'Artist' };
  const played = [];
  const { state } = player(async () => {}, {
    naviSimilar: async () => ({ items: [duplicate] }),
    naviSongs: async () => ({ items: [original, duplicate, next] }),
    naviTrackStreamUrl: id => '/tracks/' + id,
  });
  state.item = original;
  state.queue = [original, duplicate];
  state.prebufferNext = () => {};
  state._syncMediaSession = () => {};
  state.play = item => played.push(item.id);
  assert.equal(state._radioAtEnd(), true);
  state.onEnded();
  state.onEnded();
  await new Promise(setImmediate);
  assert.deepEqual(played, ['3']);
});

test('empty radio fallback does not wrap and replay the previous queue', async () => {
  const { state } = player(async () => {}, {
    naviSimilar: async () => ({ items: [] }), naviSongs: async () => ({ items: [] }),
  });
  const original = { key: 'current', id: '1', title: 'Song', artist: 'Artist', provider: 'navidrome', url: '/one' };
  state.item = original;
  state.queue = [{ key: 'previous', id: '2', url: '/two' }, original];
  state.playing = true;
  state.play = () => assert.fail('autoplay must not wrap the queue');
  state.onEnded();
  await new Promise(setImmediate);
  assert.equal(state.playing, false);
});

test('seeking uses the loaded duration and playback state follows media events', () => {
  const { state } = player(async () => {});
  const audio = { currentTime: 0, duration: 120 };
  state._audioEl = audio;
  state.duration = 100;
  state.playing = true;
  state.prebufferNext = () => {};
  state.seek(0.5);
  assert.equal(audio.currentTime, 60);
  assert.equal(state.time, 60);
  state.onMetadata({ target: audio });
  assert.equal(state.duration, 120);
  state.seek(1);
  state.onTimeUpdate({ target: audio });
  assert.equal(audio.currentTime, 119.95);
  assert.equal(state.playing, true);
});

test('a doubled library stream duration cannot replace the scanned duration or its scrub range', () => {
  const { state } = player(async () => {});
  state.item = { ...state.item, provider: 'navidrome', duration: 367 };
  const audio = { currentTime: 0, duration: 734 };
  state._audioEl = audio;
  state.onDurationChange({ target: audio });
  assert.equal(state.duration, 367);
  state.seek(0.5);
  assert.equal(audio.currentTime, 183.5);
});

test('manual seeks silence a fading song and publish the new position after seeked', () => {
  const { state, media } = player(async () => {});
  let stopped = false;
  media.tail = { key: 'previous', src: { stop() { stopped = true; }, disconnect() {} }, gain: { disconnect() {} } };
  const audio = { currentTime: 8, duration: 120, seeking: true, paused: false };
  state._audioEl = audio;
  state.time = 8;
  state.duration = 120;
  state.playing = true;
  state.seek(1);
  assert.equal(stopped, true);
  assert.equal(media.tail, null);
  assert.equal(audio.currentTime, 119.95);
  assert.equal(state._xfSeekEndKey, 'current');
  state.onTimeUpdate({ target: audio });
  assert.equal(state.time, 8);
  audio.seeking = false;
  state.onSeeked({ target: audio });
  assert.equal(state.time, 119.95);
  state.seek(0.25);
  assert.equal(state._xfSeekEndKey, '');
  assert.equal(state.time, 30);
});

test('a reused audio element cannot seek or update the next song using the previous source', () => {
  const { state } = player(async () => {});
  state.audioUrl = 'http://pimedia.test/next';
  state.duration = 180;
  const audio = { currentTime: 90, duration: 120, currentSrc: 'http://pimedia.test/previous' };
  state._audioEl = audio;
  state.seek(0.25);
  state.onDurationChange({ target: audio });
  state.onSeeked({ target: audio });
  assert.equal(state.duration, 180);
  assert.equal(state.time, 0);
  assert.equal(audio.currentTime, 90);
});

test('opening a video pauses the track and cancels late music startup without clearing the queue', () => {
  const { state, media } = player(async () => {});
  const audio = { paused: false, volume: 0.4, pause() { this.paused = true; } };
  state._audioEl = audio;
  state._shouldAutoplay = true;
  state.loading = true;
  media.tail = { key: 'previous' };
  media.start = { audio };
  state.pauseForVideo();
  assert.equal(audio.paused, true);
  assert.equal(audio.volume, 1);
  assert.equal(state.loading, false);
  assert.equal(state._shouldAutoplay, false);
  assert.equal(state.openKey, 'current');
  assert.equal(state.queue.length, 2);
  assert.equal(media.tail, null);
  assert.equal(media.start, null);
  audio.paused = false;
  state.onPlaying({ target: audio });
  assert.equal(audio.paused, true);
  assert.equal(state.playing, false);
});


test('offline crossfade prepares the saved track tail using only its blob', async () => {
  const samples = new Float32Array(120);
  const { state, media } = player(async (url, options) => {
    assert.equal(url, 'blob:saved-track');
    assert.deepEqual(Object.keys(options.headers), []);
    return new Response('saved audio', { headers: { 'content-type': 'audio/mpeg' } });
  });
  state.item = { provider: 'offline' };
  state.crossfadeSeconds = 6;
  state.crossfadeFade = 2;
  media.ctx = {
    decodeAudioData: async () => ({ length: 120, sampleRate: 1, numberOfChannels: 1, getChannelData: () => samples }),
    createBuffer: (_, length) => ({ length, copyToChannel() {} }),
  };
  state._xfPrepare({ currentSrc: 'blob:saved-track', duration: 120, currentTime: 10 });
  await new Promise(setImmediate);
  assert.equal(media.buf.start, 111);
  assert.equal(media.buf.buffer.length, 9);
  assert.equal(state.crossfadeFadeLength(), 2);
});

test('a doubled library duration ends at the scanned boundary even without a media ended event', () => {
  const { state } = player(async () => {});
  state.item = { ...state.item, provider: 'navidrome', duration: 367 };
  state._prebufferedNext = {};
  state.prebufferNext = () => {};
  state._maybeCrossfade = () => {};
  state.autoplay = false;
  let advanced = 0;
  state.next = () => { advanced++; };
  const audio = {
    currentTime: 366.95, duration: 734, paused: false, ended: false,
    pause() { this.paused = true; },
  };
  state._audioEl = audio;
  state.onTimeUpdate({ target: audio });
  assert.equal(advanced, 0);
  audio.currentTime = 367.2;
  state.onTimeUpdate({ target: audio });
  state.onTimeUpdate({ target: audio });
  assert.equal(audio.paused, true);
  assert.equal(advanced, 1);
  assert.equal(state.duration, 367);
});


test('large streamed crossfade accepts stable WebKit clock jitter but rejects unsynchronised audio', () => {
  const { state, media } = player(async () => {});
  state._audioEl = { currentTime: 100 };
  media.buf = { key: state.openKey, el: true, good: 0 };
  media.el = { currentTime: 100.06, paused: false, seeking: false, readyState: 4, playbackRate: 1 };
  state._xfSyncElement(); state._xfSyncElement();
  assert.equal(media.buf.good, 2);
  assert.ok(media.el.playbackRate < 1);
  media.el.currentTime = 100.3;
  state._xfSyncElement();
  assert.equal(media.buf.good, 0);
});
