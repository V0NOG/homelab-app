const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
const ui = html.slice(html.indexOf('<dialog id="watchTogetherDialog"'), html.indexOf('<section class="jamOverlay"'));
const movie = 'a'.repeat(32), episode = 'b'.repeat(32);

function audio() {
  const data = Buffer.alloc(44 + 8000 * 2 * 120);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24); data.writeUInt32LE(16000, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  return data;
}

function server() {
  let room;
  const commands = [];
  const state = user => ({ ...room, isHost: room.host === user,
    position: room.position + (room.playing ? (Date.now() - room.changed) / 1000 * room.rate : 0) });
  return { commands, async call(user, method, arg) {
    if (method === 'rooms') return { items: room ? [{ id: room.id, hostName: 'Host', kind: room.media.kind, members: room.members.length }] : [] };
    if (method === 'create') room = { id: 'room1', host: user, media: arg, members: [{ id: user, name: 'Host', isHost: true, connected: true }], revision: 1, position: 0, playing: false, rate: 1, changed: Date.now() };
    if (!room) return { error: 'Session ended', status: 410 };
    if (method === 'join') { room.members.push({ id: user, name: 'Guest', connected: true }); room.revision++; }
    if (method === 'state') await new Promise(resolve => setTimeout(resolve, 120));
    if (!room) return { error: 'Session ended', status: 410 };
    if (method === 'playback' || method === 'select') {
      if (arg.revision !== room.revision) return { error: 'Conflict', status: 409 };
      if (method === 'playback') { commands.push({ user, ...arg }); Object.assign(room, arg); }
      else Object.assign(room, { media: arg.media, position: 0, playing: true, rate: 1 });
      room.changed = Date.now(); room.revision++;
    }
    if (method === 'leave') {
      if (room.host === user) room = null;
      else { room.members = room.members.filter(m => m.id !== user); room.revision++; }
      return {};
    }
    return { session: state(user) };
  } };
}

async function mount(page, backend, user, width = 1100) {
  await page.setViewportSize({ width, height: 850 });
  await page.exposeFunction('roomCall', (method, arg) => backend.call(user, method, arg));
  await page.route('http://atrium.test/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/fixture.wav') {
      const bytes = audio(), range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : bytes.length - 1;
      return route.fulfill({ status: range ? 206 : 200, body: bytes.subarray(start, end + 1), contentType: 'audio/wav',
        headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) } });
    }
    if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/css/')) return route.fulfill({ body: fs.readFileSync(path.join(root, 'frontend', url.pathname)), contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    return route.fulfill({ body: '<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/watch.css"><link rel="stylesheet" href="/css/watch-together.css"><style>[x-cloak]{display:none!important}body{background:#111;color:white;font:16px system-ui}</style></head><body><button id="browse" onclick="Alpine.store(\'watchTogether\').show()">Watch Together</button>' + ui + '</body></html>', contentType: 'text/html' });
  });
  await page.goto('http://atrium.test/');
  await page.evaluate(user => {
    localStorage.setItem('hl_token', user);
    window.feedback = [];
    window.API = {};
    const call = async (method, arg) => { const result = await window.roomCall(method, arg); if (result.error) throw Object.assign(new Error(result.error), { status: result.status }); return result; };
    Object.assign(API, {
      watchTogetherRooms: () => call('rooms'), watchTogetherCreate: media => call('create', media),
      watchTogetherJoin: () => call('join'), watchTogetherState: () => call('state'),
      watchTogetherPlayback: (_id, body) => call('playback', body), watchTogetherSelect: (_id, body) => call('select', body),
      watchTogetherLeave: () => call('leave'), watchProgress: async () => ({}), invalidateCache() {},
      watchPlay: async (id, body) => ({ item: { id, type: 'movie', title: id[0] === 'b' ? 'Episode 2' : 'Test movie' }, token: 'stream', kind: 'file', url: '/fixture.wav', duration: 120, start_seconds: body.start_seconds || 0 }),
      ytPlay: async id => ({ token: 'yt-stream', kind: 'file', url: '/fixture.wav', duration: 120, title: 'Test YouTube', id }), ytStop: async () => ({}),
    });
    document.addEventListener('alpine:init', () => {
      Alpine.store('app', { authed: true, toast(message) { feedback.push(message); }, user: { id: user } });
      Alpine.store('previewPlayer', { pauseForVideo() {} });
    });
  }, user);
  await page.addScriptTag({ path: path.join(root, 'frontend/js/views/watch.js') });
  await page.addScriptTag({ path: path.join(root, 'frontend/js/watch-together.js') });
  await page.addScriptTag({ path: path.join(root, 'frontend/vendor/alpine-3.14.1.min.js') });
  await page.evaluate(() => { Alpine.store('player').muted = true; });
}

test('two viewers share movie, episode and YouTube controls; departure and host end give feedback', async ({ browser }) => {
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  const errors = [];
  for (const page of [host, guest]) page.on('pageerror', e => errors.push(e.message));
  await mount(host, backend, 'host'); await mount(guest, backend, 'guest', 390);
  await host.evaluate(id => Alpine.store('player').play(id), movie);
  await expect.poll(() => host.evaluate(() => document.querySelector('video').readyState)).toBeGreaterThan(0);
  await host.evaluate(() => Alpine.store('watchTogether').show());
  await host.getByRole('button', { name: 'Start with this video' }).click();
  await expect(host.getByText('Connected · everyone has playback controls')).toBeVisible();
  await guest.locator('#browse').click();
  await guest.getByRole('button', { name: /Host’s session/ }).click();
  await expect.poll(() => guest.evaluate(() => Alpine.store('player').item?.id)).toBe(movie);
  await expect.poll(() => guest.evaluate(() => document.querySelector('video').readyState)).toBeGreaterThan(0);
  await guest.evaluate(() => { const v = document.querySelector('video'); v.currentTime = 35; v.pause(); });
  await expect.poll(() => host.evaluate(() => Math.round(document.querySelector('video').currentTime))).toBe(35);
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(true);
  // Changing a local stream/quality must not broadcast its teardown pause or
  // automatic play event into the room.
  const beforeReload = backend.commands.length;
  await host.evaluate(id => Alpine.store('player').play(id, { start: 35, audio_index: 1 }), movie);
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(true);
  expect(backend.commands.length).toBe(beforeReload);
  await guest.evaluate(() => document.querySelector('video').play());
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(false);
  await guest.evaluate(id => Alpine.store('player').play(id), episode);
  await expect.poll(() => host.evaluate(() => Alpine.store('player').item?.id)).toBe(episode);
  await host.evaluate(() => Alpine.store('watchTogether').select({ kind: 'youtube', id: 'abcdefghijk', title: 'YouTube' }));
  await expect.poll(() => guest.evaluate(() => Alpine.store('player').item?.type)).toBe('youtube');
  await guest.evaluate(() => Alpine.store('watchTogether').leave());
  await expect.poll(() => host.evaluate(() => feedback)).toContain('Guest left Watch Together');
  await expect.poll(() => guest.evaluate(() => feedback)).toContain('You left Watch Together');
  await guest.evaluate(() => Alpine.store('watchTogether').join('room1'));
  await host.evaluate(() => Alpine.store('watchTogether').leave());
  await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether').session)).toBe(null);
  await expect.poll(() => guest.evaluate(() => feedback.some(m => m.includes('host ended Watch Together')))).toBe(true);
  expect(backend.commands.length).toBeLessThan(18); // No event echo storm.
  expect(errors).toEqual([]);
  await host.close(); await guest.close();
});

test('autoplay refusal asks only that viewer to tap, without pausing everyone', async ({browser}) => {
  const backend = server(), host = await browser.newPage(), guest = await browser.newPage();
  await mount(host, backend, 'host'); await mount(guest, backend, 'guest', 390);
  await host.evaluate(id => Alpine.store('player').play(id), movie);
  await host.evaluate(() => Alpine.store('watchTogether').start());
  await guest.evaluate(() => {
    const video = document.querySelector('video'); window.realPlay = video.play.bind(video);
    video.play = () => Promise.reject(new DOMException('Tap required', 'NotAllowedError'));
  });
  await guest.evaluate(() => Alpine.store('watchTogether').join('room1'));
  await expect(guest.getByRole('button', {name:'Tap to watch together'})).toBeVisible();
  expect(await host.evaluate(() => Alpine.store('watchTogether').session.playing)).toBe(true);
  expect(backend.commands.filter(c => c.user === 'guest')).toEqual([]);
  await guest.evaluate(() => { document.querySelector('video').play = window.realPlay; });
  await guest.getByRole('button', {name:'Tap to watch together'}).click();
  await expect.poll(() => guest.evaluate(() => document.querySelector('video').paused)).toBe(false);
  await host.close(); await guest.close();
});

test('a server outage does not trap someone inside the video player', async ({page}) => {
  const backend = server(), original = backend.call;
  await mount(page, backend, 'host');
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await page.evaluate(() => Alpine.store('watchTogether').start());
  backend.call = (user, method, arg) => method === 'leave' ? {error:'Offline',status:503} : original(user,method,arg);
  await page.evaluate(() => Alpine.store('player').close());
  expect(await page.evaluate(() => Alpine.store('player').open)).toBe(false);
  expect(await page.evaluate(() => Alpine.store('watchTogether').session)).toBe(null);
  expect(await page.evaluate(() => feedback.at(-1))).toContain('server could not confirm');
});

test('room dialog fits phone, tablet and desktop; closing stops discovery; account change drops the session', async ({ page }, info) => {
  const backend = server();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await mount(page, backend, 'host', 390);
  await page.locator('#browse').click();
  await expect(page.getByText('No sessions yet.', { exact: false })).toBeVisible();
  for (const width of [390, 900, 1100, 1440]) {
    await page.setViewportSize({ width, height: 850 });
    await page.screenshot({path:info.outputPath(`watch-together-${width}.png`)});
    const bounds = await page.locator('#watchTogetherDialog').boundingBox();
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
  }
  await page.getByRole('button', { name: 'Close Watch Together' }).click();
  expect(await page.evaluate(() => Alpine.store('watchTogether')._roomTimer)).toBe(null);
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await expect.poll(() => page.evaluate(() => document.querySelector('video').readyState)).toBeGreaterThan(0);
  await page.evaluate(() => Alpine.store('watchTogether').start());
  await page.evaluate(() => { localStorage.setItem('hl_token', 'another-user'); dispatchEvent(new Event('pimedia:auth-ready')); });
  expect(await page.evaluate(() => Alpine.store('watchTogether').session)).toBe(null);
  expect(errors).toEqual([]);
});
