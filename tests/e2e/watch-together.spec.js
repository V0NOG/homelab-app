const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const html = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
const ui = html.slice(html.indexOf('<dialog id="watchTogetherDialog"'), html.indexOf('<section class="jamOverlay"'));
const movie = 'a'.repeat(32), episode = 'b'.repeat(32);
const { spawn } = require('node:child_process');
let fixtureProcess, fixtureURL;
test.beforeAll(async () => {
  const python = process.env.ATRIUM_TEST_PYTHON || (fs.existsSync(path.join(root,'.venv/bin/python')) ? path.join(root,'.venv/bin/python') : 'python3');
  if(process.env.ATRIUM_TEST_MEDIA && !fs.existsSync(process.env.ATRIUM_TEST_MEDIA)) throw Error('ATRIUM_TEST_MEDIA does not exist: regenerate the video fixture');
  fixtureProcess = spawn(python, [path.join(root,'tests/fixtures/watch_together_server.py')], { env: {...process.env,PYTHONPATH:path.join(root,'backend')}, stdio:['ignore','pipe','pipe'] });
  fixtureURL = await new Promise((resolve,reject) => {
    const timer = setTimeout(() => reject(Error('Watch fixture did not start; set ATRIUM_TEST_PYTHON to the backend test Python')), 10000);
    fixtureProcess.stdout.on('data', chunk => { const match=String(chunk).match(/ATRIUM_FIXTURE_PORT=(\d+)/); if(match){clearTimeout(timer);resolve('http://127.0.0.1:'+match[1]);} });
    fixtureProcess.on('error', reject); fixtureProcess.on('exit', code => {clearTimeout(timer);reject(Error('Watch fixture exited '+code));});
  });
});
test.beforeEach(async () => { await fetch(fixtureURL+'/reset',{method:'POST'}); });
test.afterAll(() => { fixtureProcess?.kill(); });

function audio(rate = 8000, hz = 440) {
  const data = Buffer.alloc(44 + rate * 2 * 120);
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22);
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34);
  data.write('data', 36); data.writeUInt32LE(data.length - 44, 40);
  for(let i=44;i<data.length;i+=2) data.writeInt16LE(Math.round(300*Math.sin((i-44)/2*2*Math.PI*hz/rate)),i);
  return data;
}

function server() {
  const commands = [];
  let id;
  const backend = {commands, delay: {}, async call(user, method, arg) {
    const delay = typeof backend.delay[user] === 'function' ? backend.delay[user]() : backend.delay[user] || 0;
    if (delay) await new Promise(resolve => setTimeout(resolve, delay / 2));
    let url='/rooms', verb='GET', body;
    if(method==='clock') url+='/clock';
    else if(method==='create') {verb='POST';body=arg;}
    else if(method!=='rooms') {
      url+='/'+id;
      if(method==='join') {url+='/join';verb='POST';}
      if(method==='state') url+='?after='+arg;
      if(method==='playback'||method==='select'||method==='readiness') {
        url+='/'+({select:'media'}[method]||method);verb='POST';body=arg;
        if(method==='playback') commands.push({user,...arg});
      }
      if(method==='leave') verb='DELETE';
      if(method==='remove') {url+='/members/'+arg;verb='DELETE';}
    }
    const response=await fetch(fixtureURL+url,{method:verb,headers:{Authorization:'Bearer '+user,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const result=await response.json();
    if(method==='create' && result.session) id=result.session.id;
    if(delay) await new Promise(resolve => setTimeout(resolve, delay/2));
    return response.ok?result:{error:result.detail,status:response.status};
  }};
  return backend;
}

async function openHistoryPlayer(browser, user, options = {}) {
  const context = await browser.newContext(options);
  await context.addInitScript(name => {
    if (location.origin !== 'null') localStorage.setItem('hl_token', name);
  }, user);
  const page = await context.newPage();
  await page.goto(fixtureURL + '/history-player');
  await page.evaluate(() => { Alpine.store('player').muted = true; });
  return { context, page };
}

async function useHlsFixture(page) {
  if (!process.env.ATRIUM_TEST_HLS) return;
  await fetch(fixtureURL + '/network/host', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bytesPerSecond: 2000000 }),
  });
  await page.evaluate(url => {
    window.fixtureMediaURL = url;
    window.fixtureMediaKind = 'hls';
  }, fixtureURL + '/hls/host/index.m3u8');
}

test('closing a WebKit tab saves the exact episode and timestamp for a separate phone session', async ({ request }, info) => {
  const { webkit, devices } = require('@playwright/test');
  test.skip(info.project.use.browserName && info.project.use.browserName !== 'webkit', 'WebKit handoff scenario');
  const browser = await webkit.launch();
  try {
    const desktop = await openHistoryPlayer(browser, 'host');
    await desktop.page.evaluate(id => Alpine.store('player').play(id), episode);
    await expect.poll(() => desktop.page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(0);
    await desktop.page.evaluate(() => Alpine.store('player').requestSeek(48.375));
    await expect.poll(() => desktop.page.locator('video').evaluate(v => !v.seeking && v.currentTime >= 49.375)).toBe(true);
    const beforeClose = await desktop.page.locator('video').evaluate(v => v.currentTime);
    await desktop.page.goto('about:blank');
    await desktop.page.close();
    const saved = async () => (await (await request.get(fixtureURL + '/api/v1/watch/resume', {
      headers: { Authorization: 'Bearer host' },
    })).json()).items[0];
    await expect.poll(async () => (await saved()).id).toBe(episode);
    const checkpoint = await saved();
    expect(checkpoint.position_ticks / 1e7).toBeCloseTo(beforeClose, 0);

    const phone = await openHistoryPlayer(browser, 'host', devices['iPhone 13']);
    const latest = await phone.page.evaluate(async () => {
      const home = await API.watchHome(true);
      return home.rows.find(row => row.key === 'continue').items[0];
    });
    expect(latest).toMatchObject({ id: episode, code: 'S1 E2', played: false });
    const resume = phone.page.waitForResponse(response => response.url().endsWith(`/items/${episode}/play`));
    await phone.page.evaluate(item => pmWatch().wActivate(item), latest);
    expect((await (await resume).json()).start_seconds).toBe(checkpoint.position_ticks / 1e7);
    await expect.poll(() => phone.page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(48.375);
    await phone.context.close();
  } finally {
    await browser.close();
  }
});

test('playback preferences follow the account across separate devices and ignore legacy browser settings', async ({ browser }) => {
  const { devices } = require('@playwright/test');
  const desktop = await openHistoryPlayer(browser, 'host');
  const phone = await openHistoryPlayer(browser, 'host', devices['iPhone 13']);
  const tablet = await openHistoryPlayer(browser, 'host', devices['iPad Mini']);
  const other = await openHistoryPlayer(browser, 'guest');
  const autoIntro = page => page.getByRole('switch', { name: 'Automatically skip intros' });
  const nextEpisode = page => page.getByRole('switch', { name: 'Autoplay next episode' });
  const previews = page => page.getByRole('switch', { name: 'Timeline hover previews' });
  const skipPreviews = page => page.getByRole('switch', { name: 'Skip previews' });
  const openSettings = async ({ page }) => {
    await page.evaluate(async id => {
      const player = Alpine.store('player');
      await player.play(id);
      player.video().pause();
    }, episode);
    await page.getByRole('button', { name: 'Playback settings' }).click();
  };

  try {
    await phone.page.evaluate(() => localStorage.setItem('pm_player_prefs', JSON.stringify({
      timelinePreviews: false, autoNextEpisode: true, autoSkipIntro: true,
    })));
    await openSettings(phone);
    await expect(autoIntro(phone.page)).toHaveAttribute('aria-checked', 'false');

    await openSettings(desktop);
    await autoIntro(desktop.page).click();
    await expect(autoIntro(desktop.page)).toHaveAttribute('aria-checked', 'true');
    await nextEpisode(desktop.page).click();
    await expect(nextEpisode(desktop.page)).toHaveAttribute('aria-checked', 'false');
    await previews(desktop.page).click();
    await expect(previews(desktop.page)).toHaveAttribute('aria-checked', 'true');
    await skipPreviews(desktop.page).click();
    await expect(skipPreviews(desktop.page)).toHaveAttribute('aria-checked', 'true');

    await phone.page.evaluate(() => window.dispatchEvent(new Event('atrium:did-foreground')));
    await expect(autoIntro(phone.page)).toHaveAttribute('aria-checked', 'true');
    await expect(nextEpisode(phone.page)).toHaveAttribute('aria-checked', 'false');
    await expect(previews(phone.page)).toHaveAttribute('aria-checked', 'true');
    await expect(skipPreviews(phone.page)).toHaveAttribute('aria-checked', 'true');
    await openSettings(tablet);
    await expect(autoIntro(tablet.page)).toHaveAttribute('aria-checked', 'true');
    await expect(nextEpisode(tablet.page)).toHaveAttribute('aria-checked', 'false');
    await expect(previews(tablet.page)).toHaveAttribute('aria-checked', 'true');
    await expect(skipPreviews(tablet.page)).toHaveAttribute('aria-checked', 'true');

    await openSettings(other);
    await expect(autoIntro(other.page)).toHaveAttribute('aria-checked', 'false');
    await expect(nextEpisode(other.page)).toHaveAttribute('aria-checked', 'true');
    await expect(previews(other.page)).toHaveAttribute('aria-checked', 'false');
    await expect(skipPreviews(other.page)).toHaveAttribute('aria-checked', 'false');
  } finally {
    await Promise.all([desktop, phone, tablet, other].map(device => device.context.close()));
  }
});

test('scrubbing to the end preserves the bookmark, and actual completion marks watched', async ({ browser }) => {
  const { context, page } = await openHistoryPlayer(browser, 'host');
  try {
    await page.evaluate(() => API.watchPlayed('e'.repeat(32), true));
    await page.evaluate(id => Alpine.store('player').play(id), episode);
    await page.evaluate(() => Alpine.store('player').requestSeek(35.25));
    await expect.poll(() => page.locator('video').evaluate(v => !v.seeking && v.currentTime >= 35.25)).toBe(true);
    await page.evaluate(() => {
      const p = Alpine.store('player');
      p.requestSeek(p.video().duration);
    });
    await expect.poll(async () => (await page.evaluate(async id => (await API.watchItem(id)).item, episode)).position_seconds).toBe(35);
    expect(await page.evaluate(async id => (await API.watchItem(id)).item.played, episode)).toBe(false);
    await page.evaluate(() => Alpine.store('player').toggle());
    await expect.poll(() => page.locator('video').evaluate(v => !v.seeking && !v.paused && v.currentTime < 5)).toBe(true);
    await page.evaluate(() => Alpine.store('player').requestSeek(119));
    await expect.poll(() => page.evaluate(async id => (await API.watchItem(id)).item.played, episode)).toBe(true);
    const next = await page.evaluate(async () => (await API.watchHome(true)).rows.find(row => row.key === 'continue').items);
    expect(next.map(item => item.id)).toEqual(['c'.repeat(32)]);
  } finally {
    await context.close();
  }
});

test('Skip Credits finishes an episode when the final marker reaches the end', async ({ browser }) => {
  const { context, page } = await openHistoryPlayer(browser, 'host');
  try {
    await page.evaluate(id => Alpine.store('player').play(id, { start: 112 }), episode);
    await page.getByRole('button', { name: 'Skip credits' }).click();
    await expect.poll(() => page.evaluate(async id => (await API.watchItem(id)).item.played, episode)).toBe(true);
  } finally {
    await context.close();
  }
});

async function mount(page, backend, user, width = 1100) {
  await page.setViewportSize({ width, height: 850 });
  await page.exposeFunction('roomCall', (method, arg) => backend.call(user, method, arg));
  await page.route(fixtureURL+'/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/media.mp4' || url.pathname.startsWith('/hls/') ||
        url.pathname === '/api/v1/watch/playback-preferences') return route.continue();
    if (url.pathname === '/fixture.wav' || url.pathname === '/alternate.wav') {
      const bytes = audio(8000, url.pathname === '/alternate.wav' ? 660 : 440), range = route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);
      const start = range ? Number(range[1]) : 0, end = range?.[2] ? Number(range[2]) : bytes.length - 1;
      return route.fulfill({ status: range ? 206 : 200, body: bytes.subarray(start, end + 1), contentType: 'audio/wav',
        headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) } });
    }
    if (url.pathname.startsWith('/vendor/') || url.pathname.startsWith('/css/')) return route.fulfill({ body: fs.readFileSync(path.join(root, 'frontend', url.pathname)), contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript' });
    return route.fulfill({ body: '<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/watch.css"><link rel="stylesheet" href="/css/watch-together.css"><style>[x-cloak]{display:none!important}body{background:#111;color:white;font:16px system-ui}</style></head><body><button id="browse" onclick="Alpine.store(\'watchTogether\').show()">Watch Together</button>' + ui + '</body></html>', contentType: 'text/html' });
  });
  await page.goto(fixtureURL+'/');
  await page.evaluate(user => {
    localStorage.setItem('hl_token', user);
    window.feedback = [];
    window.API = {};
    const call = async (method, arg) => { const result = await window.roomCall(method, arg); if (result.error) throw Object.assign(new Error(result.error), { status: result.status }); return result; };
    const playbackPreferences = async (method, body) => {
      const response = await fetch('/api/v1/watch/playback-preferences', {
        method, headers: { Authorization: 'Bearer ' + localStorage.hl_token, 'Content-Type': 'application/json' },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) throw new Error('Could not update fixture preferences');
      return response.json();
    };
    Object.assign(API, {
      cacheIdentity: () => localStorage.hl_token || '',
      watchPlaybackPreferences: () => playbackPreferences('GET'),
      watchSavePlaybackPreferences: changes => playbackPreferences('PATCH', changes),
      watchTogetherRooms: () => call('rooms'), watchTogetherCreate: media => call('create', media),
      watchTogetherJoin: () => call('join'), watchTogetherState: (_id,after=-1) => call('state',after),
      watchTogetherClock: () => call('clock'), watchTogetherReadiness: (_id,body) => call('readiness',body), watchTogetherRemove: (_id,member) => call('remove',member),
      watchTogetherPlayback: (_id, body) => call('playback', body), watchTogetherSelect: (_id, body) => call('select', body),
      watchTogetherLeave: () => call('leave'), watchProgress: async () => ({}), invalidateCache() {},
      watchPlay: async (id, body) => ({ item: { id, type: 'movie', title: id[0] === 'b' ? 'Episode 2' : 'Test movie' }, token: 'stream', history_reports: true, kind: window.fixtureMediaKind || 'file', url: window.fixtureMediaURL || '/fixture.wav', duration: 120, start_seconds: body.start_seconds || 0 }),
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

async function mountEpisode(page, backend, user) {
  await mount(page, backend, user, Math.min(page.viewportSize()?.width ?? 900, 900));
  await page.evaluate(id => {
    const play = API.watchPlay;
    API.watchPlay = async (...args) => {
      const data = await play(...args);
      return { ...data, item: { ...data.item, type: 'episode' },
        segments: [{ type: 'intro', start: 3, end: 25 }],
        next: data.item.id === id ? { id: 'c'.repeat(32), title: 'Next episode' } : null };
    };
  }, episode);
}

test('timeline hover and skip previews can be switched independently', async ({ page }) => {
  const backend = server();
  await mountEpisode(page, backend, 'host');
  await page.evaluate(id => Alpine.store('player').play(id), episode);
  await page.locator('video').evaluate(video => video.pause());
  const bar = page.getByRole('slider', { name: 'Seek', exact: true });
  const settings = page.getByRole('button', { name: 'Playback settings' });
  const preview = page.locator('.pmPBubble');
  const hoverPreviews = page.getByRole('switch', { name: 'Timeline hover previews' });
  const skipPreviews = page.getByRole('switch', { name: 'Skip previews' });
  const box = await bar.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect.poll(() => page.locator('video').evaluate(video => !video.seeking && video.currentTime > 59)).toBe(true);
  const initial = await page.locator('video').evaluate(video => video.currentTime);
  await expect(preview).toBeHidden();

  await settings.click();
  await expect(hoverPreviews).toHaveAttribute('aria-checked', 'false');
  await expect(skipPreviews).toHaveAttribute('aria-checked', 'false');
  await hoverPreviews.click();
  await expect(hoverPreviews).toHaveAttribute('aria-checked', 'true');
  await settings.click();
  await bar.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: x, clientY: y });
  await expect(preview).toBeVisible();
  await bar.dispatchEvent('mouseleave');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.locator('video').evaluate(video => !video.seeking && video.currentTime)).toBeCloseTo(initial + 5, 0);
  await expect(preview).toBeHidden();
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await expect.poll(() => page.locator('video').evaluate(video => !video.seeking && video.currentTime)).toBeCloseTo(initial + 15, 0);
  await expect(preview).toBeHidden();

  await settings.click();
  await hoverPreviews.click();
  await expect(hoverPreviews).toHaveAttribute('aria-checked', 'false');
  await skipPreviews.click();
  await expect(skipPreviews).toHaveAttribute('aria-checked', 'true');
  await settings.click();
  await bar.dispatchEvent('pointermove', { pointerType: 'mouse', clientX: x, clientY: y });
  await expect(preview).toBeHidden();
  await page.keyboard.press('ArrowLeft');
  await expect(preview).toBeVisible();
  await expect.poll(() => page.evaluate(() => Alpine.store('player').hover?.sec)).toBeCloseTo(initial + 10, 0);
  await page.getByRole('button', { name: 'Back 10 seconds' }).click();
  await expect(preview).toBeVisible();
  await expect.poll(() => page.evaluate(() => Alpine.store('player').hover?.sec)).toBeCloseTo(initial, 0);
});

test('autoplay can stop the countdown without removing manual Next Episode', async ({ page }) => {
  await mountEpisode(page, server(), 'host');
  await page.evaluate(id => Alpine.store('player').play(id), episode);
  await page.evaluate(() => {
    const player = Alpine.store('player');
    player.video().pause();
    player.requestSeek(110);
  });
  const next = page.locator('.pmPUpNext');
  const countdown = next.locator('.pmPUpNextCountdown');
  const settings = page.getByRole('button', { name: 'Playback settings' });
  const autoplay = page.getByRole('switch', { name: 'Autoplay next episode' });
  await expect(countdown).toBeVisible();
  await settings.click();
  await expect(autoplay).toHaveAttribute('aria-checked', 'true');
  await autoplay.click();
  await expect(autoplay).toHaveAttribute('aria-checked', 'false');
  await expect(countdown).toBeHidden();
  await expect(next).toBeVisible();
  await settings.click();
  await page.evaluate(() => {
    const player = Alpine.store('player');
    player.requestSeek(119);
    return player.video().play();
  });
  await expect.poll(() => page.evaluate(() => Alpine.store('player').ended)).toBe(true);
  await expect(countdown).toBeHidden();
  await expect(next).toBeVisible();

  await settings.click();
  await autoplay.click();
  await expect(autoplay).toHaveAttribute('aria-checked', 'true');
  await expect(countdown).toBeVisible();
  await settings.click();
  await expect.poll(() => page.evaluate(() => Alpine.store('player').item.id), { timeout: 13000 }).toBe('c'.repeat(32));
});

test('automatic intro skip starts as soon as playback enters the intro and allows rewinding', async ({ page }) => {
  await mountEpisode(page, server(), 'host');
  await useHlsFixture(page);
  await page.evaluate(async id => {
    const player = Alpine.store('player');
    await player.play(id);
    player.video().pause();
    const seek = player.requestSeek.bind(player);
    player.requestSeek = (target, direction, segment) => {
      if (segment?.type === 'intro') window.autoIntroPosition = player.video().currentTime;
      return seek(target, direction, segment);
    };
  }, episode);
  const settings = page.getByRole('button', { name: 'Playback settings' });
  await settings.click();
  const autoIntro = page.getByRole('switch', { name: 'Automatically skip intros' });
  await expect(autoIntro).toHaveAttribute('aria-checked', 'false');
  await autoIntro.click();
  await expect(autoIntro).toHaveAttribute('aria-checked', 'true');
  await settings.click();
  const video = page.locator('video');
  await video.evaluate(v => v.play());
  await expect.poll(() => page.evaluate(() => window.autoIntroPosition), { timeout: 10000 }).toBeGreaterThanOrEqual(3);
  expect(await page.evaluate(() => window.autoIntroPosition)).toBeLessThan(4);
  await expect.poll(() => video.evaluate(v => !v.seeking && v.currentTime >= 25), { timeout: 12000 }).toBe(true);
  await expect.poll(() => page.evaluate(() => Alpine.store('player').skipPending)).toBe(false);

  await page.evaluate(() => Alpine.store('player').requestSeek(6));
  await expect.poll(() => video.evaluate(v => !v.seeking && v.currentTime >= 7 && v.currentTime < 10)).toBe(true);
  await expect(page.getByRole('button', { name: 'Skip intro' })).toBeVisible();
});

test('Watch Together only applies the host automatic intro setting', async ({ browser }) => {
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  try {
    await mountEpisode(host, backend, 'host');
    await mountEpisode(guest, backend, 'guest');
    await host.evaluate(async id => {
      await Alpine.store('player').play(id, { start: 40 });
      await Alpine.store('watchTogether').start();
    }, episode);
    await guest.evaluate(async () => {
      await Alpine.store('player').setPlaybackPreference('autoSkipIntro', true);
      const rooms = await API.watchTogetherRooms();
      await Alpine.store('watchTogether').join(rooms.items[0].id);
    });
    await host.evaluate(() => Alpine.store('watchTogether').command({ position: 6, playing: true }));
    await expect.poll(() => guest.locator('video').evaluate(v => !v.paused && v.currentTime > 7 && v.currentTime < 12),
      { timeout: 12000 }).toBe(true);
    expect(backend.commands.filter(command => command.position === 25)).toEqual([]);
    await host.evaluate(() => Alpine.store('player').setPlaybackPreference('autoSkipIntro', true));
    await expect.poll(() => backend.commands.filter(command => command.position === 25).map(command => command.user)).toEqual(['host']);
    for (const page of [host, guest]) {
      await expect.poll(() => page.locator('video').evaluate(v => v.currentTime >= 25), { timeout: 10000 }).toBe(true);
    }
  } finally {
    await host.close();
    await guest.close();
  }
});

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
  await expect.poll(() => host.evaluate(() => Alpine.store('watchTogether').session?.intentPlaying)).toBe(true);
  await guest.locator('#browse').click();
  await guest.getByRole('button', { name: /Host’s session/ }).click();
  await expect.poll(() => guest.evaluate(() => Alpine.store('player').item?.id)).toBe(movie);
  await expect.poll(() => guest.evaluate(() => document.querySelector('video').readyState)).toBeGreaterThan(0);
  await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether')._opening)).toBe(false);
  await guest.evaluate(() => Alpine.store('watchTogether').command({position:35,playing:false}));
  await expect.poll(() => host.evaluate(() => Math.round(document.querySelector('video').currentTime))).toBe(35);
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(true);
  // Changing a local stream/quality must not broadcast its teardown pause or
  // automatic play event into the room.
  const beforeReload = backend.commands.length;
  await host.evaluate(id => Alpine.store('player').play(id, { start: 35, audio_index: 1 }), movie);
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(true);
  expect(backend.commands.length).toBe(beforeReload);
  await guest.evaluate(() => Alpine.store('watchTogether').command({playing:true}));
  await expect.poll(() => host.evaluate(() => document.querySelector('video').paused)).toBe(false);
  await guest.evaluate(id => Alpine.store('player').play(id), episode);
  await expect.poll(() => host.evaluate(() => Alpine.store('player').item?.id)).toBe(episode);
  await host.evaluate(() => Alpine.store('watchTogether').select({ kind: 'youtube', id: 'abcdefghijk', title: 'YouTube' }));
  await expect.poll(() => guest.evaluate(() => Alpine.store('player').item?.type)).toBe('youtube');
  await guest.evaluate(() => Alpine.store('watchTogether').leave());
  await expect.poll(() => host.evaluate(() => feedback)).toContain('Guest left Watch Together');
  await expect.poll(() => guest.evaluate(() => feedback)).toContain('You left Watch Together');
  await guest.evaluate(async () => { const {items}=await API.watchTogetherRooms(); await Alpine.store('watchTogether').join(items[0].id); });
  await host.evaluate(() => Alpine.store('watchTogether').leave());
  await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether').session)).toBe(null);
  await expect.poll(() => guest.evaluate(() => feedback.some(m => m.includes('host ended Watch Together')))).toBe(true);
  expect(backend.commands.length).toBeLessThan(18); // No event echo storm.
  expect(errors).toEqual([]);
  await host.close(); await guest.close();
});

test('YouTube source rejection stays visible and player retry restarts timed-out room preparation', async ({browser}) => {
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  try {
    await mount(host, backend, 'host'); await mount(guest, backend, 'guest', 390);
    await host.evaluate(id => Alpine.store('player').play(id), movie);
    await expect.poll(() => host.locator('video').evaluate(v => v.readyState)).toBeGreaterThan(0);
    await host.evaluate(() => Alpine.store('watchTogether').start());
    await guest.evaluate(async () => {
      const {items} = await API.watchTogetherRooms();
      await Alpine.store('watchTogether').join(items[0].id);
    });
    await guest.evaluate(() => {
      window.goodYoutube = API.ytPlay;
      API.ytPlay = async () => { throw new Error('YouTube asked Atrium’s server to verify its connection.'); };
    });
    await host.evaluate(() => Alpine.store('watchTogether').select({kind:'youtube',id:'abcdefghijk',title:'YouTube'}));
    await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether').syncStatus)).toContain('verify its connection');
    await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether')._opening)).toBe(false);
    // Advance only the local deadline; the retry must still send a room command.
    await guest.evaluate(() => {
      const w = Alpine.store('watchTogether');
      w._prepareDeadline = performance.now() - 1;
      w.tickPreparation();
      API.ytPlay = goodYoutube;
      Alpine.store('player').retry();
    });
    await expect.poll(() => guest.evaluate(() => Alpine.store('player').error)).toBe('');
    await expect.poll(() => guest.locator('video').evaluate(v => !v.paused && v.readyState >= 3), {timeout:15000}).toBe(true);
    await guest.evaluate(() => Alpine.store('watchTogether').command({position:35,playing:false}));
    for (const page of [host, guest])
      await expect.poll(() => page.locator('video').evaluate(v => v.paused && Math.abs(v.currentTime-35)<.75)).toBe(true);
    // The same viewers can go back to Jellyfin with its existing controls.
    await host.evaluate(id => Alpine.store('player').play(id), episode);
    await expect.poll(() => guest.evaluate(() => Alpine.store('player').item?.id)).toBe(episode);
    await expect.poll(() => guest.locator('video').evaluate(v => !v.paused), {timeout:15000}).toBe(true);
  } finally { await host.close(); await guest.close(); }
});

test('autoplay refusal asks only that viewer to tap, without broadcasting a pause command', async ({browser}) => {
  const backend = server(), host = await browser.newPage(), guest = await browser.newPage();
  await mount(host, backend, 'host'); await mount(guest, backend, 'guest', 390);
  await host.evaluate(id => Alpine.store('player').play(id), movie);
  await host.evaluate(() => Alpine.store('watchTogether').start());
  await guest.evaluate(() => {
    const video = document.querySelector('video'); window.realPlay = video.play.bind(video);
    video.play = () => Promise.reject(new DOMException('Tap required', 'NotAllowedError'));
  });
  await guest.evaluate(async () => { const {items}=await API.watchTogetherRooms(); await Alpine.store('watchTogether').join(items[0].id); });
  await expect(guest.getByRole('button', {name:'Tap to watch together'})).toBeVisible();
  expect(await host.evaluate(() => Alpine.store('watchTogether').session.intentPlaying)).toBe(true);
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
  await page.evaluate(() => Alpine.store('watchTogether').show());
  for (const width of [390,900,1100,1440]) {
    await page.setViewportSize({width,height:850});
    await page.screenshot({path:info.outputPath(`watch-active-${width}.png`)});
    expect(await page.locator('#watchTogetherDialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await page.evaluate(() => { localStorage.setItem('hl_token', 'another-user'); dispatchEvent(new Event('pimedia:auth-ready')); });
  expect(await page.evaluate(() => Alpine.store('watchTogether').session)).toBe(null);
  expect(errors).toEqual([]);
});


test('weak Wi-Fi: real streamed video stalls, pauses both viewers, then resumes closely without a seek loop', async ({browser}, info) => {
  test.skip(!process.env.ATRIUM_TEST_MEDIA, 'Set ATRIUM_TEST_MEDIA to the generated 90-second MP4 fixture');
  test.setTimeout(180000);
  const hd = process.env.ATRIUM_TEST_HD === '1';
  const slow = hd ? 650000 : 90000;
  const guestType=process.env.ATRIUM_TEST_GUEST_BROWSER;
  const guestBrowser=guestType ? await require('@playwright/test')[guestType].launch() : browser;
  const backend=server(),host=await browser.newPage(),guest=await guestBrowser.newPage(process.env.ATRIUM_TEST_MOBILE_GUEST ? require('@playwright/test').devices['iPhone 13'] : {});
  let jitter=0;
  backend.delay.host=120; backend.delay.guest=() => [600,800,700,650][jitter++ % 4];
  await mount(host,backend,'host');await mount(guest,backend,'guest',390);
  const network = (user,settings) => fetch(fixtureURL+'/network/'+user,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(settings)});
  await network('host',{bytesPerSecond:2000000});
  await network('guest',{bytesPerSecond:slow});
  for(const [page,user] of [[host,'host'],[guest,'guest']]) await page.evaluate(({url,user}) => {
    window.fixtureMediaURL=url;window.fixtureMediaKind=url.includes('/hls/')?'hls':'file';window.syncSeeks=0;window.syncHistory=[];window.renderedFrames=0;
    const play=API.watchPlay;
    const timestamp=seconds=>`${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(seconds%60).padStart(2,'0')}.000`;
    const cues=Array.from({length:75},(_,i)=>`${timestamp(i*2)} --> ${timestamp(i*2+2)}\n${user} cue ${i}\n\n`);
    API.watchPlay=async (...args)=>({
      ...await play(...args),
      subtitles:[{index:2,language:'eng',label:'Fixture captions',default:true,text:'WEBVTT\n\n'+cues.join('')}],
    });
    const video=document.querySelector('video');
    const frame=()=>{renderedFrames++;video.requestVideoFrameCallback(frame);};
    video.requestVideoFrameCallback(frame);
    window.syncSnapshot=()=>{const v=document.querySelector('video'),w=Alpine.store('watchTogether');return {phase:w.session?.phase,generation:w.session?.syncGeneration,target:w.position(),intent:w.session?.intentPlaying,members:w.session?.members,ready:v.readyState,network:v.networkState,seeking:v.seeking,time:v.currentTime,paused:v.paused,ahead:w.bufferAhead(v),error:Alpine.store('player').error,remoteSeek:w._remoteSeek,aligned:w._alignedGeneration,frames:window.renderedFrames,decodedFrames:v.getVideoPlaybackQuality?.().totalVideoFrames,hidden:document.hidden};};
    setInterval(()=>{syncHistory.push(syncSnapshot());if(syncHistory.length>20)syncHistory.shift();},1000);
    document.querySelector('video').addEventListener('seeking',()=>window.syncSeeks++);
  },{user,url:process.env.ATRIUM_TEST_HLS ? fixtureURL+'/hls/'+user+'/index.m3u8' : fixtureURL+'/media.mp4?user='+user});
  const checkCaptions = async (minimumTime = 0) => {
    await Promise.all([[host,'host'],[guest,'guest']].map(async ([page,user]) => {
      await expect.poll(() => page.evaluate(({user,minimumTime}) => {
        const p=Alpine.store('player'), v=p.video();
        const time=v.currentTime-p.subDelay, cue=Math.floor(time/2);
        const boundaryOffset=time-cue*2;
        return v.currentTime >= minimumTime && !v.seeking && !v.paused && v.playbackRate > 0 &&
          boundaryOffset > .15 && boundaryOffset < 1.85 &&
          document.querySelector('.pmPCaption')?.textContent.trim() === `${user} cue ${cue}`;
      },{user,minimumTime}),{timeout:8000,message:`${user} captions match the local media clock`}).toBe(true);
    }));
  };
  try {
    await host.evaluate(id=>Alpine.store('player').play(id),movie);
    await host.evaluate(()=>Alpine.store('watchTogether').start());
    const started=Date.now();
    await guest.evaluate(async()=>{const{items}=await API.watchTogetherRooms();await Alpine.store('watchTogether').join(items[0].id);});
    for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>(!document.querySelector('video').paused && document.querySelector('video').playbackRate > 0)),{timeout:60000}).toBe(true);
    const startupMs = Date.now() - started;
    expect(startupMs).toBeLessThan(30000);
    await guest.evaluate(() => Alpine.store('player').nudgeSubDelay(.5));
    await checkCaptions();
    const drift = async () => {
      const readings=await Promise.all([host,guest].map(p=>p.evaluate(()=>document.querySelector('video').currentTime)));
      return Math.abs(readings[0]-readings[1]);
    };
    await expect.poll(drift,{timeout:10000}).toBeLessThan(.3);
    if(hd) {
      for(const p of [host,guest]) expect(await p.evaluate(()=>document.querySelector('video').videoHeight)).toBe(1080);
      // The reserve fills during playback instead of blocking initial startup.
      await expect.poll(()=>guest.evaluate(()=>Alpine.store('watchTogether').bufferAhead(document.querySelector('video'))),{timeout:30000}).toBeGreaterThan(10);
      const generation=await host.evaluate(()=>Alpine.store('watchTogether').session.syncGeneration);
      const time=await guest.evaluate(()=>document.querySelector('video').currentTime);
      await network('guest',{bytesPerSecond:slow,stalled:true});
      await new Promise(resolve=>setTimeout(resolve,8000));
      expect(await host.evaluate(()=>Alpine.store('watchTogether').session.syncGeneration)).toBe(generation);
      expect(await guest.evaluate(()=>document.querySelector('video').currentTime)-time).toBeGreaterThan(6);
      await network('guest',{bytesPerSecond:slow});
      await new Promise(resolve=>setTimeout(resolve,3000));
    }
    const before=await guest.evaluate(()=>syncSeeks);
    await network('guest',{bytesPerSecond:slow,stalled:true});
    for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>Alpine.store('watchTogether').session.phase),{timeout:60000}).toBe('buffering');
    for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>document.querySelector('video').paused || document.querySelector('video').playbackRate === 0)).toBe(true);
    // The frozen destination must remain unchanged through a sustained outage.
    const frozen=await host.evaluate(()=>Alpine.store('watchTogether').position());
    for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>Math.abs(document.querySelector('video').currentTime-Alpine.store('watchTogether').position()))).toBeLessThan(.05);
    const heldTimes=await Promise.all([host,guest].map(p=>p.evaluate(()=>document.querySelector('video').currentTime)));
    await new Promise(resolve=>setTimeout(resolve,3500));
    expect(await host.evaluate(()=>Alpine.store('watchTogether').position())).toBeCloseTo(frozen,2);
    expect(await guest.evaluate(()=>syncSeeks)-before).toBeLessThanOrEqual(1);
    for(const [i,page] of [host,guest].entries()) expect(Math.abs(await page.evaluate(()=>document.querySelector('video').currentTime)-heldTimes[i])).toBeLessThan(.05);
    await network('guest',{bytesPerSecond:hd ? 900000 : 110000});
    for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>(!document.querySelector('video').paused && document.querySelector('video').playbackRate > 0)),{timeout:60000}).toBe(true);
    // Native WebKit HLS exposes decode counters but does not invoke frame
    // callbacks in this harness (including before any simulated interruption).
    const frameCount=page=>page.evaluate(()=>Math.max(renderedFrames,document.querySelector('video').getVideoPlaybackQuality?.().totalVideoFrames || 0));
    const initialFrames=await Promise.all([host,guest].map(frameCount));
    const samples=[];
    for(let i=0;i<12;i++){samples.push(await drift());await new Promise(resolve=>setTimeout(resolve,250));}
    expect(Math.max(...samples)).toBeLessThan(.35);
    if(hd) for(const p of [host,guest]) expect(await p.evaluate(()=>document.querySelector('video').videoHeight)).toBe(1080);
    for(const [i,page] of [host,guest].entries()) await expect.poll(async()=>await frameCount(page)-initialFrames[i],{timeout:10000,message:'Decoded video continues for viewer '+i}).toBeGreaterThan(10);
    expect(backend.commands.length).toBe(1); // only the host's start, never automatic corrections
    await checkCaptions(frozen+.2);
    const skipTarget=await host.evaluate(() => {
      const room=Alpine.store('watchTogether');
      const target=room.position()+8;
      Alpine.store('player').requestSeek(target);
      return target;
    });
    await expect.poll(() => backend.commands.length).toBe(2);
    await checkCaptions(skipTarget-.15);
    await expect.poll(drift,{timeout:10000}).toBeLessThan(.35);
    expect(await host.evaluate(() => Alpine.store('player').subDelay)).toBe(0);
    expect(await guest.evaluate(() => Alpine.store('player').subDelay)).toBe(.5);
    console.log('Weak Wi-Fi startup:', (startupMs / 1000).toFixed(1), 'seconds. Maximum measured drift:', Math.max(...samples).toFixed(3), 'seconds');
    await info.attach('wifi-measurements',{body:JSON.stringify({startupMs,maxDriftSeconds:Math.max(...samples),samples,guestSeeks:await guest.evaluate(()=>syncSeeks)},null,2),contentType:'application/json'});
  } finally {
    const diagnostics=info.outputPath('buffering-diagnostics.json');
    fs.writeFileSync(diagnostics,JSON.stringify({commands:backend.commands,states:await Promise.all([host,guest].map(p=>p.evaluate(()=>({current:syncSnapshot(),history:syncHistory}))))},null,2));
    await info.attach('buffering-diagnostics',{path:diagnostics,contentType:'application/json'});
    await host.close();await guest.close();
    if(guestBrowser!==browser) await guestBrowser.close();
  }
});

test('lost control connection pauses the room, rejoins, and reaches the natural end', async ({browser}) => {
  test.setTimeout(45000);
  const backend=server(), original=backend.call, host=await browser.newPage(), guest=await browser.newPage();
  await mount(host,backend,'host');await mount(guest,backend,'guest',390);
  await host.evaluate(id=>Alpine.store('player').play(id),movie);
  await host.evaluate(()=>Alpine.store('watchTogether').start());
  await guest.evaluate(async()=>{const{items}=await API.watchTogetherRooms();await Alpine.store('watchTogether').join(items[0].id);});
  for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>(!document.querySelector('video').paused && document.querySelector('video').playbackRate > 0))).toBe(true);
  let offline=true;
  backend.call=(user,method,arg)=>offline&&user==='guest'?{error:'Connection lost',status:503}:original(user,method,arg);
  await expect.poll(()=>guest.evaluate(()=>Alpine.store('watchTogether').connected)).toBe(false);
  await expect.poll(()=>host.evaluate(()=>Alpine.store('watchTogether').session.phase),{timeout:18000}).toBe('buffering');
  expect(await host.evaluate(()=>document.querySelector('video').paused)).toBe(true);
  offline=false;
  for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>(!document.querySelector('video').paused && document.querySelector('video').playbackRate > 0)),{timeout:10000}).toBe(true);
  await guest.evaluate(()=>Alpine.store('watchTogether').command({position:119,playing:true}));
  for(const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>Alpine.store('watchTogether').session.intentPlaying),{timeout:8000}).toBe(false);
  expect(backend.commands.length).toBeLessThanOrEqual(4); // start, explicit seek, natural end (possibly simultaneous)
  await host.close();await guest.close();
});

for (const width of [390,900,1440]) test(`player controls give immediate feedback at ${width}px`, async ({browser}, info) => {
  test.setTimeout(60000);
  const backend=server(), page=await browser.newPage();
  await mount(page,backend,'host',width);
  await page.evaluate(id=>Alpine.store('player').play(id),movie);
  await page.evaluate(()=>Alpine.store('watchTogether').start());
  await expect.poll(()=>page.evaluate(()=>Alpine.store('watchTogether').session.phase)).toBe('playing');
  backend.delay.host=800;
  const toggle=page.locator('.pmPCtl > button').first();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-busy','true');
  await expect(page.locator('.pmPActionStatus')).toHaveText('Pausing…');
  await expect(page.locator('.pmPActionStatus')).toHaveCSS('clip-path', 'inset(50%)');
  await expect(toggle.locator('.pmPControlSpin')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-busy','false',{timeout:10000});
  await expect(page.locator('.pmPActionStatus')).toHaveText('Paused');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-busy','true');
  await expect(page.locator('.pmPActionStatus')).toHaveText('Starting playback…');
  await expect(toggle).toHaveAttribute('aria-busy','false',{timeout:10000});
  await page.evaluate(()=>{Alpine.store('player').segments=[{type:'intro',start:0,end:30}];Alpine.store('player').poke();});
  await page.locator('.pmPSkip').click();
  await expect(page.locator('.pmPSkip')).toHaveAttribute('aria-busy','true');
  await expect(page.locator('.pmPActionStatus')).toHaveText('Skipping intro…');
  await expect.poll(()=>page.evaluate(()=>Alpine.store('player').actionPending),{timeout:12000}).toBe(false);
  await page.evaluate(id=>{Alpine.store('player').next={id,title:'Next episode'};Alpine.store('player').poke();},episode);
  const next=page.locator('.pmPCtl button[aria-label="Next episode"]');
  await next.click();
  await expect(next).toHaveAttribute('aria-busy','true');
  await expect(page.locator('.pmPActionStatus')).toHaveText('Loading next episode…');
  await page.screenshot({path:info.outputPath(`control-feedback-${width}.png`)});
  await expect.poll(()=>page.evaluate(()=>Alpine.store('player').actionPending),{timeout:12000}).toBe(false);
  expect(await page.evaluate(()=>Alpine.store('player').item.id)).toBe(episode);
  if(width>=700) {
    const button=await page.locator('.watch-together-button').boundingBox();
    expect(button.x+button.width).toBeGreaterThan(width-60);
  }
  await page.close();
});

test('Watch Together opens inside fullscreen and closing it keeps fullscreen', async ({page}) => {
  const backend=server();await mount(page,backend,'host');
  await page.evaluate(id=>Alpine.store('player').play(id),movie);
  await page.getByRole('button',{name:'Full screen',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>Alpine.store('player').fullscreen)).toBe(true);
  await page.mouse.move(100, 100);
  await page.locator('.watch-together-button').click();
  await expect(page.locator('#watchTogetherDialog')).toBeVisible();
  expect(await page.evaluate(()=>Alpine.store('player').fullscreen)).toBe(true);
  expect(await page.evaluate(()=>document.querySelector('#pmPlayer').contains(document.querySelector('#watchTogetherDialog')))).toBe(true);
  await page.getByRole('button',{name:'Close Watch Together'}).click();
  expect(await page.evaluate(()=>Alpine.store('player').fullscreen)).toBe(true);
});

test('standalone player also acknowledges pause, skip and next without a room', async ({page}) => {
  const backend=server();await mount(page,backend,'host',900);
  await page.evaluate(id=>Alpine.store('player').play(id),movie);
  const toggle=page.locator('.pmPCtl > button').first();
  await toggle.click();await expect(page.locator('.pmPActionStatus')).toHaveText('Paused');
  await toggle.click();await expect(page.locator('.pmPActionStatus')).toHaveText(/Starting playback|Playing/);
  await page.evaluate(()=>{const p=Alpine.store('player');p.segments=[{type:'intro',start:0,end:30}];p.poke();});
  await page.locator('.pmPSkip').click();
  await expect(page.locator('.pmPActionStatus')).toHaveText(/Skipping intro|Skipped/);
  await page.evaluate(id=>{
    const original=API.watchPlay;API.watchPlay=async(...args)=>{await new Promise(r=>setTimeout(r,800));return original(...args);};
    Alpine.store('player').next={id,title:'Next episode'};
  },episode);
  const next=page.locator('.pmPCtl button[aria-label="Next episode"]');await next.click();
  await expect(next).toHaveAttribute('aria-busy','true');
  await expect(page.locator('.pmPActionStatus')).toHaveText('Loading next episode…');
  await expect.poll(()=>page.evaluate(()=>Alpine.store('player').actionPending)).toBe(false);
});

test('Skip Intro works on the first click when the timeline is hidden', async ({ page }) => {
  await mount(page, server(), 'host', Math.min(page.viewportSize()?.width ?? 900, 900));
  await useHlsFixture(page);
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await expect.poll(() => page.evaluate(() => Alpine.store('player').video().readyState)).toBeGreaterThanOrEqual(3);
  await page.evaluate(() => {
    const p = Alpine.store('player');
    p.segments = [{ type: 'intro', start: 0, end: 25 }];
    p.controls = false;
  });
  await expect(page.locator('.pmPBottom')).toHaveCSS('opacity', '0');
  const skip = page.getByRole('button', { name: 'Skip intro' });
  await expect(skip).toBeVisible();
  await expect(skip).toHaveCSS('bottom', '60px');
  const { x, y, width, height } = await skip.boundingBox();
  const centerX = x + width / 2;
  const centerY = y + height / 2;
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
    await page.touchscreen.tap(centerX, centerY);
  } else {
    await page.mouse.move(centerX, centerY);
    // A viewer may hover briefly between aiming and pressing the button.
    await page.waitForTimeout(350);
    await page.mouse.click(centerX, centerY);
  }
  await expect.poll(() => page.evaluate(() => {
    const p = Alpine.store('player'), video = p.video();
    return { position: video.currentTime, paused: video.paused, seeking: video.seeking,
      jumped: video.currentTime >= 25, skipPending: p.controlBusy('skip') };
  }), { timeout: 10000 }).toMatchObject({ paused: false, seeking: false, jumped: true, skipPending: false });
  await expect(page.locator('.pmPBottom')).toHaveCSS('opacity', '1');
});

test('one Skip Intro click resumes video after the decoder freezes at the intro boundary', async ({ page }) => {
  await mount(page, server(), 'host');
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await expect.poll(() => page.evaluate(() => document.querySelector('video').currentTime)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const p = Alpine.store('player'), video = p.video();
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    const paused = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused');
    let frozen = false;
    window.skipTargets = [];
    p.segments = [{ type: 'intro', start: 0, end: 25 }];
    p.poke();
    Object.defineProperties(video, {
      paused: { get() { return frozen ? false : paused.get.call(video); } },
      currentTime: {
        get() { return time.get.call(video); },
        set(position) {
          skipTargets.push(position);
          time.set.call(video, position);
          // Simulate a decoder that reaches the first seek but never advances.
          frozen = skipTargets.length === 1;
          if (frozen) video.pause();
        },
      },
    });
  });
  await page.getByRole('button', { name: 'Skip intro' }).click();
  await expect(page.locator('.pmPSkip')).toHaveAttribute('aria-busy', 'true');
  await expect.poll(() => page.evaluate(() => skipTargets.slice())).toEqual([25, 25.25]);
  await expect.poll(() => page.evaluate(() => {
    const p = Alpine.store('player');
    return !p.video().paused && p.video().currentTime >= 26 && !p.controlBusy('skip');
  })).toBe(true);
  expect(await page.evaluate(() => skipTargets.length)).toBe(2);
});

test('one Skip Intro press reloads a decoder still stuck after the retry', async ({ page }) => {
  await mount(page, server(), 'host', Math.min(page.viewportSize()?.width ?? 1100, 1100));
  await useHlsFixture(page);
  await page.evaluate(id => {
    const play = API.watchPlay;
    API.watchPlay = (...args) => { window.videoOpens = (window.videoOpens || 0) + 1; return play(...args); };
    return Alpine.store('player').play(id);
  }, movie);
  await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThan(0);
  await page.evaluate(() => {
    const p = Alpine.store('player'), video = p.video();
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    const paused = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'paused');
    const load = video.load.bind(video);
    let frozen = false;
    window.seekWrites = [];
    window.decoderReloads = 0;
    video.load = () => {
      if (frozen) {
        frozen = false;
        decoderReloads++;
      }
      load();
    };
    Object.defineProperties(video, {
      paused: { get() { return frozen ? false : paused.get.call(video); } },
      currentTime: {
        get() { return time.get.call(video); },
        set(position) {
          seekWrites.push(position);
          if (frozen) return;
          time.set.call(video, position);
          if (seekWrites.length === 1) {
            video.pause();
            frozen = true;
          }
        },
      },
    });
    p.segments = [{ type: 'intro', start: 0, end: 25 }];
    p.controls = false;
  });
  const skip = page.getByRole('button', { name: 'Skip intro' });
  await expect(skip).toHaveCSS('bottom', '60px');
  const box = await skip.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) {
    await page.touchscreen.tap(x, y);
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    // The user presses on the cue and a timeline reveal moves it before release.
    await page.evaluate(() => Alpine.store('player').poke());
    await expect(skip).not.toHaveCSS('bottom', '60px');
    await page.mouse.up();
  }
  await expect.poll(() => page.evaluate(() => decoderReloads), { timeout: 12000 }).toBe(1);
  await expect.poll(() => page.evaluate(() => {
    const p = Alpine.store('player');
    return !p.video().paused && p.video().currentTime >= 26 && !p.controlBusy('skip');
  }), { timeout: 10000 }).toBe(true);
  expect(await page.evaluate(() => ({ opens: videoOpens, firstSeek: seekWrites[0], recoverySeek: seekWrites.some(time => time >= 25.25) })))
    .toEqual({ opens: 1, firstSeek: 25, recoverySeek: true });
});

test('one Skip Intro click retries a discarded seek and preserves pause', async ({ page }) => {
  await mount(page, server(), 'host', Math.min(page.viewportSize()?.width ?? 900, 900));
  await page.evaluate(id => {
    const play = API.watchPlay;
    API.watchPlay = async (...args) => ({ ...await play(...args), history_reports: false });
    return Alpine.store('player').play(id);
  }, movie);
  await page.evaluate(() => {
    const p = Alpine.store('player'), video = p.video();
    video.pause();
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    window.introSeekAttempts = [];
    Object.defineProperty(video, 'currentTime', {
      get() { return time.get.call(video); },
      set(position) {
        introSeekAttempts.push(position);
        if (introSeekAttempts.length > 1) time.set.call(video, position);
      },
    });
    p.segments = [{ type: 'intro', start: 0, end: 25 }];
    p.poke();
  });
  const skip = page.getByRole('button', { name: 'Skip intro' });
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await skip.tap();
  else await skip.click();
  await expect.poll(() => page.evaluate(() => {
    const p = Alpine.store('player');
    return { landed: p.video().currentTime >= 25, busy: p.skipPending, paused: p.video().paused };
  })).toEqual({ landed: true, busy: false, paused: true });
  expect(await page.evaluate(() => introSeekAttempts)).toEqual([25, 25.25]);
});

test('the first timeline tap retries a discarded backward seek to the exact position', async ({ page }) => {
  await mount(page, server(), 'host', Math.min(page.viewportSize()?.width ?? 900, 900));
  await page.evaluate(id => Alpine.store('player').play(id, { start: 70 }), movie);
  await expect.poll(() => page.locator('video').evaluate(v => v.currentTime)).toBeGreaterThanOrEqual(70);
  await page.evaluate(() => {
    const p = Alpine.store('player'), video = p.video();
    video.pause();
    p.poke();
    document.querySelector('.pmPScrub').setPointerCapture = () => { throw new DOMException('No capture'); };
    const time = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    window.timelineWrites = [];
    Object.defineProperty(video, 'currentTime', {
      get() { return time.get.call(video); },
      set(position) {
        timelineWrites.push(position);
        if (timelineWrites.length > 1) time.set.call(video, position);
      },
    });
  });
  const slider = page.getByRole('slider', { name: 'Seek', exact: true });
  const box = await slider.boundingBox();
  const x = Math.round(box.x + box.width / 4), y = Math.round(box.y + box.height - 3);
  const target = (x - box.x) / box.width * 120;
  if (await page.evaluate(() => navigator.maxTouchPoints > 0)) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await expect(slider).toHaveAttribute('aria-valuenow', String(Math.round(target)));
  await expect(slider).toHaveAttribute('aria-busy', 'true');
  await expect(slider).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect.poll(() => page.evaluate(() => {
    const p = Alpine.store('player');
    return p.video().paused && !p.video().seeking && !p.controlBusy('seek') && p.video().currentTime;
  })).toBeCloseTo(target, 1);
  const positions = await page.evaluate(() => timelineWrites);
  expect(positions).toHaveLength(2);
  expect(positions[0]).toBeCloseTo(target, 1);
  expect(positions[1]).toBe(positions[0]);
});

test('a visible fading timeline takes one press and a drag can finish outside it', async ({ page }) => {
  test.skip(await page.evaluate(() => navigator.maxTouchPoints > 0), 'Desktop drag and hover');
  await mount(page, server(), 'host', 900);
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await page.addStyleTag({ content: '#pmPlayer.idle .pmPBottom { transition-duration: 2s } #pmPlayer.idle .pmPScrub { transition-delay: 2s }' });
  const slider = page.getByRole('slider', { name: 'Seek', exact: true });
  await expect(slider).toBeVisible();
  const box = await slider.boundingBox();
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 3, y);
  await page.evaluate(() => { Alpine.store('player').controls = false; });
  await expect(page.locator('#pmPlayer')).toHaveClass(/idle/);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => page.locator('video').evaluate(v => !v.seeking && v.currentTime >= 39 && v.currentTime < 44)).toBe(true);
  await page.evaluate(() => {
    const p = Alpine.store('player');
    p.video().pause();
    document.querySelector('.pmPScrub').setPointerCapture = () => { throw new DOMException('No capture'); };
  });
  await page.mouse.move(box.x + box.width / 3, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .7, y - 45, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.locator('video').evaluate(v => !v.seeking && v.paused && v.currentTime)).toBeCloseTo(84, 0);
  await expect(slider).not.toHaveClass(/scrubbing/);
});

for (const width of [320, 390, 900, 1440]) test(`the first skip or next click shows progress and Next keeps the player fullscreen at ${width}px`, async ({page}) => {
  await mount(page, server(), 'host', width);
  await page.evaluate(id => Alpine.store('player').play(id), movie);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe('pmPlayer');
  await page.evaluate(id => {
    const p = Alpine.store('player'), v = p.video();
    v.pause();
    p.next = { id, title: 'Next episode' };
    p.segments = [{ type: 'intro', start: 0, end: 25 }, { type: 'outro', start: 60, end: 90 }];
    window.seekReadyState = 1;
    const nativeReady = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState').get;
    Object.defineProperty(v, 'readyState', { get() { return seekReadyState ?? nativeReady.call(v); } });
    p.poke();
  }, episode);

  const status = page.locator('.pmPActionStatus');
  const intro = page.getByRole('button', { name: 'Skip intro', exact: true });
  const skipButton = page.locator('.pmPSkip');
  const skipBackground = await skipButton.evaluate(button => getComputedStyle(button).backgroundColor);
  await intro.click();
  await expect(status).toHaveText('Skipping intro…');
  await expect(status).toHaveCSS('clip-path', 'inset(50%)');
  await expect(skipButton).toHaveText('Skip intro');
  await expect(skipButton).toHaveAttribute('aria-busy', 'true');
  await skipButton.evaluate(button => Promise.allSettled(button.getAnimations().map(animation => animation.finished)));
  await expect(skipButton).toHaveCSS('background-color', skipBackground);
  await expect(skipButton.locator('.pmPControlSpin')).toHaveCSS('animation-name', 'pmPControlTurn');
  expect(await skipButton.evaluate(button => getComputedStyle(button, '::after').content)).toBe('none');
  await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('video').currentTime))).toBe(25);
  await expect(status).toHaveText('Skipping intro…');
  await page.evaluate(() => {
    const p = Alpine.store('player');
    // Safari can stay at HAVE_CURRENT_DATA after a seek while paused.
    seekReadyState = 2;
    p.settleAction();
  });
  await expect(status).toHaveText('Skipped');
  expect(await page.evaluate(() => Alpine.store('player').video().paused)).toBe(true);

  await page.evaluate(() => {
    const p = Alpine.store('player');
    p.video().currentTime = 65;
    p.onTime();
    seekReadyState = 1;
  });
  const nextPrompt = page.locator('button.pmPUpNext');
  const credits = page.locator('.pmPSkip').filter({ hasText: 'Skip credits' });
  await expect(nextPrompt).toHaveAccessibleName('Next episode');
  await expect(nextPrompt.locator('button')).toHaveCount(0);
  await expect(credits).toBeVisible();
  const cuePositions = () => page.evaluate(() => {
    const next = document.querySelector('.pmPUpNext').getBoundingClientRect();
    const skip = document.querySelector('.pmPSkip').getBoundingClientRect();
    return { top: next.top, separation: next.left - skip.right, topDifference: next.top - skip.top,
      nextHeight: next.height, skipHeight: skip.height };
  });
  const expanded = await cuePositions();
  expect(expanded).toMatchObject({ topDifference: 0, nextHeight: 44, skipHeight: 44 });
  expect(expanded.separation).toBeGreaterThan(0);
  await page.evaluate(() => { Alpine.store('player').controls = false; });
  await expect(page.locator('.pmPBottom')).toHaveCSS('opacity', '0');
  await expect.poll(async () => (await cuePositions()).top).toBeGreaterThan(expanded.top);
  expect(await cuePositions()).toMatchObject({ topDifference: 0, nextHeight: 44, skipHeight: 44 });
  await page.evaluate(() => Alpine.store('player').poke());
  await expect(page.locator('.pmPBottom')).toHaveCSS('opacity', '1');
  await expect.poll(cuePositions).toEqual(expanded);
  await credits.click();
  await expect(status).toHaveText('Skipping credits…');
  await expect(credits.locator('.pmPControlSpin')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(credits.locator('.pmPControlSpin')).toHaveCSS('animation-name', 'none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('video').currentTime))).toBe(90);
  await page.evaluate(() => { seekReadyState = 2; Alpine.store('player').settleAction(); });
  await expect(status).toHaveText('Skipped');

  await page.evaluate(() => {
    const play = API.watchPlay;
    window.stopStarted = false;
    window.nextStarts = 0;
    API.watchProgress = async data => {
      if (data.event === 'advance') {
        stopStarted = true;
        await new Promise(resolve => { window.finishOldReport = resolve; });
      }
    };
    API.watchPlay = async (...args) => {
      nextStarts++;
      await new Promise(resolve => { window.finishNextLoad = resolve; });
      return play(...args);
    };
  });
  const fromCard = width === 1440 || width === 320;
  const nextButton = fromCard ? nextPrompt : page.locator('.pmPCtl').getByRole('button', { name: 'Next episode', exact: true });
  await nextButton.click();
  await expect(status).toHaveText('Loading next episode…');
  await expect(status).toHaveCSS('clip-path', 'inset(50%)');
  await expect(nextButton).toHaveAttribute('aria-busy', 'true');
  await expect(nextButton.locator('.pmPControlSpin')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Loading next episode' })).toBeVisible();
  expect(await nextButton.evaluate(button => getComputedStyle(button, '::after').content)).toBe('none');
  await expect.poll(() => page.evaluate(() => [stopStarted, nextStarts])).toEqual([true, 1]);
  expect(await page.evaluate(() => document.fullscreenElement?.id)).toBe('pmPlayer');
  await page.evaluate(() => { seekReadyState = null; finishNextLoad(); });
  await expect.poll(() => page.evaluate(() => Alpine.store('player').item?.id)).toBe(episode);
  await expect(status).toHaveText('Episode ready');
  expect(await page.evaluate(() => document.fullscreenElement?.id)).toBe('pmPlayer');
  await page.evaluate(() => finishOldReport());
});

test('a cancelled play request cannot overwrite the latest pause feedback', async ({page}) => {
  await mount(page,server(),'host');await page.evaluate(id=>Alpine.store('player').play(id),movie);
  await page.evaluate(()=>{
    const p=Alpine.store('player'),v=p.video();p.toggle();
    const play=v.play.bind(v);
    v.play=()=>{play().catch(()=>{});return new Promise((resolve,reject)=>window.rejectOldPlay=reject);};
    p.toggle();p.toggle();rejectOldPlay(new DOMException('Cancelled','AbortError'));
  });
  await expect(page.locator('.pmPActionStatus')).toHaveText('Paused');
  expect(await page.evaluate(()=>Alpine.store('player').actionPending)).toBe(false);
});

test('an unready viewer times out and the host retry reopens only the failed stream', async ({browser}) => {
  test.setTimeout(50000);
  const backend = server();
  const host = await browser.newPage();
  const guest = await browser.newPage();
  try {
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    await guest.evaluate(() => {
      const play = API.watchPlay;
      window.streamRequests = 0;
      API.watchPlay = async (...args) => {
        if (++streamRequests === 1) throw Error('Fixture stream unavailable');
        return play(...args);
      };
    });
    await host.evaluate(async id => {
      await Alpine.store('player').play(id);
      await Alpine.store('watchTogether').start();
      window.hostAttachment = Alpine.store('player')._attachSerial;
    }, movie);
    await guest.locator('#browse').click();
    await guest.getByRole('button',{name:/Host’s session/}).click();
    await host.evaluate(() => { window.preparationBegan = performance.now(); });
    await expect.poll(()=>host.evaluate(()=>Alpine.store('watchTogether').prepareTimedOut),{timeout:32500,intervals:[100]}).toBe(true);
    expect(await host.evaluate(()=>performance.now()-preparationBegan)).toBeLessThan(31000);
    expect(await host.evaluate(()=>document.querySelector('video').paused)).toBe(true);
    await expect.poll(()=>guest.evaluate(()=>Alpine.store('watchTogether').prepareTimedOut)).toBe(true);
    await host.evaluate(()=>Alpine.store('watchTogether').show());
    await host.getByRole('button',{name:'Try again together'}).first().click();
    await expect.poll(()=>host.evaluate(()=>Alpine.store('watchTogether').session.intentPlaying)).toBe(true);
    await expect.poll(()=>guest.evaluate(()=>streamRequests)).toBe(2);
    for (const page of [host,guest]) await expect.poll(()=>page.evaluate(()=>{
      const v=document.querySelector('video');
      return !v.paused && v.playbackRate > 0 && !Alpine.store('player').error;
    })).toBe(true);
    expect(await host.evaluate(()=>Alpine.store('player')._attachSerial === hostAttachment)).toBe(true);
  } finally {
    await host.close();
    await guest.close();
  }
});

test('retry recovers a silently stalled viewer without reopening the healthy player', async ({browser}) => {
  test.setTimeout(50000);
  const backend = server();
  const call = backend.call;
  let conflictInjected = false;
  const host = await browser.newPage();
  const guest = await browser.newPage();
  try {
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    await guest.evaluate(() => {
      const play = API.watchPlay;
      const v = Alpine.store('player').video();
      const buffered = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'buffered').get;
      window.streamStarts = [];
      API.watchPlay = async (id, body) => {
        streamStarts.push(body.start_seconds);
        return play(id, body);
      };
      Object.defineProperty(v, 'buffered', { configurable: true, get() {
        return streamStarts.length === 1 ? {length:0} : buffered.call(this);
      } });
    });
    await host.evaluate(async id => {
      const player = Alpine.store('player');
      await player.play(id, {start:36});
      await Alpine.store('watchTogether').start();
      window.hostAttachment = player._attachSerial;
    }, movie);
    await guest.locator('#browse').click();
    await guest.getByRole('button', {name:/Host’s session/}).click();
    await expect.poll(() => host.evaluate(() => Alpine.store('watchTogether').prepareTimedOut), {timeout:32500}).toBe(true);
    await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether').prepareTimedOut)).toBe(true);
    await expect.poll(() => host.evaluate(() => Alpine.store('watchTogether').session.prepareTimedOut)).toBe(true);
    expect(await guest.evaluate(() => Alpine.store('player').error)).toBe('');
    backend.call = (user, method, body) => {
      if (!conflictInjected && user === 'host' && method === 'playback') {
        conflictInjected = true;
        return {error:'Preparation just timed out', status:409};
      }
      return call(user, method, body);
    };
    await host.evaluate(() => Alpine.store('watchTogether').show());
    await host.getByRole('button', {name:'Try again together'}).first().click();
    await expect.poll(() => host.evaluate(() => Alpine.store('watchTogether').session.intentPlaying)).toBe(true);
    await expect.poll(() => guest.evaluate(() => {
      const room = Alpine.store('watchTogether');
      return {starts:streamStarts.length, phase:room.session.phase, connected:room.connected,
        retry:!!room._retryMedia, hidden:document.hidden};
    }), {timeout:10000}).toMatchObject({starts:2});
    const starts = await guest.evaluate(() => streamStarts);
    expect(conflictInjected).toBe(true);
    expect(starts[1]).toBeGreaterThan(35);
    for (const page of [host, guest]) {
      await expect.poll(() => page.evaluate(() => {
        const v = document.querySelector('video');
        return !v.paused && v.playbackRate > 0 && v.currentTime > 37;
      })).toBe(true);
    }
    expect(await host.evaluate(() => Alpine.store('player')._attachSerial)).toBe(await host.evaluate(() => hostAttachment));
  } finally {
    await host.close();
    await guest.close();
  }
});

test('dialogue boost increases quiet audio, controls peaks and persists without room commands', async ({page}) => {
  const backend=server();
  await mount(page, backend, 'host');
  await page.route(fixtureURL+'/fixture.wav',route=>route.fulfill({body:audio(48000),contentType:'audio/wav'}));
  const result=await page.evaluate(async()=>{
    async function render(level, boost) {
      const ctx=new OfflineAudioContext(1,48000*2,48000), osc=ctx.createOscillator(), input=ctx.createGain();
      osc.frequency.value=440;input.gain.value=level;osc.connect(input);
      const graph=PiMediaDialogueGraph(ctx,input);graph.dry.gain.value=boost?0:1;graph.wet.gain.value=boost?1:0;
      osc.start();const data=(await ctx.startRendering()).getChannelData(0);
      let sum=0,peak=0;for(let i=48000;i<data.length;i++){sum+=data[i]*data[i];peak=Math.max(peak,Math.abs(data[i]));}
      return {rms:Math.sqrt(sum/48000),peak};
    }
    return {quiet:await render(.01,false),boost:await render(.01,true),loud:await render(.95,true)};
  });
  expect(result.boost.rms/result.quiet.rms).toBeGreaterThan(2);
  expect(result.loud.peak).toBeLessThan(1);
  const ensurePlaying=async()=>{if(await page.evaluate(()=>document.querySelector('video').paused)) await page.locator('.pmPCtl > button').first().click();};
  await page.evaluate(()=>{
    const proto=(window.AudioContext||window.webkitAudioContext).prototype, original=proto.createMediaElementSource;
    proto.createMediaElementSource=function(video){
      const source=original.call(this,video), analyser=this.createAnalyser();
      source.connect(analyser).connect(this.destination);
      window.audioProbe=()=>{const data=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(data);return Math.max(...data.map(Math.abs));};
      return source;
    };
    Alpine.store('player').muted=false;
  });
  await page.evaluate(id=>Alpine.store('player').play(id),movie);
  await ensurePlaying();
  await page.evaluate(()=>{Alpine.store('player').menu='settings';});
  await page.getByRole('button',{name:'Dialogue boost',exact:true}).click();
  await expect(page.getByRole('button',{name:'Dialogue boost',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(await page.evaluate(()=>JSON.parse(localStorage.pm_player_prefs).dialogueBoost)).toBe(true);
  await page.getByRole('button',{name:'Dialogue boost',exact:true}).click();
  expect(await page.evaluate(()=>JSON.parse(localStorage.pm_player_prefs).dialogueBoost)).toBe(false);
  await expect.poll(()=>page.evaluate(()=>audioProbe())).toBeGreaterThan(.001);
  await page.getByRole('button',{name:'Dialogue boost',exact:true}).click();
  await page.evaluate(id=>Alpine.store('player').play(id),movie);
  await ensurePlaying();
  await expect.poll(()=>page.evaluate(()=>audioProbe())).toBeGreaterThan(.001);
  expect(await page.evaluate(()=>Alpine.store('player').dialogueBoost)).toBe(true);
  for(const width of [390,800,900,1100,1440]) {
    await page.setViewportSize({width,height:850});
    await page.evaluate(()=>{Alpine.store('player').menu='settings';});
    const settings = page.locator('.pmPMenu.settings');
    await expect(settings).toBeVisible();
    const box = await settings.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width);
  }
  await page.screenshot({path:require('node:path').join(test.info().outputDir,'dialogue-boost-settings.png')});
  expect(backend.commands).toHaveLength(0);
  expect(await page.evaluate(()=>feedback)).toEqual([]);
});


test('a large buffered timing slip realigns the viewer without pausing the room', async ({page}) => {
  await mount(page, server(), 'host');
  await page.evaluate(async id => {
    await Alpine.store('player').play(id);
    await Alpine.store('watchTogether').start();
  }, movie);
  await expect.poll(() => page.evaluate(() => Alpine.store('watchTogether').session.phase)).toBe('playing');
  const generation = await page.evaluate(() => {
    const w = Alpine.store('watchTogether');
    const v = document.querySelector('video');
    const mediaTime = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
    let delayed = true;
    Object.defineProperty(v, 'currentTime', {
      get() { return mediaTime.get.call(this) + (delayed ? 8 : 0); },
      set(time) { delayed = false; mediaTime.set.call(this, time); },
    });
    return w.session.syncGeneration;
  });
  await expect.poll(() => page.evaluate(() => Alpine.store('watchTogether')._realign?.generation)).toBe(generation);
  await expect.poll(() => page.evaluate(() => {
    const w = Alpine.store('watchTogether');
    const v = document.querySelector('video');
    return !v.paused && Math.abs(v.currentTime - w.position()) < .35;
  })).toBe(true);
  expect(await page.evaluate(() => Alpine.store('watchTogether').session.syncGeneration)).toBe(generation);
});

test('a WebKit viewer starts warm and catches up from a buffered two-second slip at one steady rate', async ({browser}) => {
  test.setTimeout(50000);
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  try {
    await guest.addInitScript(() => Object.defineProperty(navigator, 'vendor', {value:'Apple Computer, Inc.'}));
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    await guest.evaluate(() => {
      const w = Alpine.store('watchTogether'), v = Alpine.store('player').video();
      window.warmedAt = [];
      setInterval(() => {
        if (w.session?.phase === 'scheduled' && w.serverNow() < w.session.clockAt - .1 &&
            !v.paused && v.playbackRate === 0) warmedAt.push(v.currentTime);
      }, 25);
    });
    await host.evaluate(async id => {
      await Alpine.store('player').play(id, {start:10});
      await Alpine.store('watchTogether').start();
    }, movie);
    await guest.locator('#browse').click();
    await guest.getByRole('button', {name:/Host’s session/}).click();
    await expect.poll(() => guest.evaluate(() => {
      const w = Alpine.store('watchTogether'), v = Alpine.store('player').video();
      return w.session.phase === 'playing' && !v.paused &&
        w.bufferAhead(v, v.currentTime - 2.1) > 10 && Math.abs(w.position() - v.currentTime) < .2;
    })).toBe(true);
    const warmedAt = await guest.evaluate(() => window.warmedAt);
    expect(warmedAt.length).toBeGreaterThan(1);
    expect(Math.max(...warmedAt) - Math.min(...warmedAt)).toBeLessThan(.05);
    const generation = await guest.evaluate(() => {
      const w = Alpine.store('watchTogether'), v = Alpine.store('player').video();
      const clock = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      window.correctionSeeks = 0;
      window.correctionRates = [];
      v.addEventListener('ratechange', () => correctionRates.push(v.playbackRate));
      Object.defineProperty(v, 'currentTime', {
        get() { return clock.get.call(this) - 2.1; },
        set(time) { window.correctionSeeks++; clock.set.call(this, time + 2.1); },
      });
      return w.session.syncGeneration;
    });
    await expect.poll(() => guest.evaluate(() => Alpine.store('player').video().playbackRate)).toBeGreaterThan(1.04);
    await expect.poll(() => guest.evaluate(() => {
      const w = Alpine.store('watchTogether'), v = Alpine.store('player').video();
      return Math.abs(w.position() - v.currentTime);
    }), {timeout:32000}).toBeLessThan(.25);
    await expect.poll(() => guest.evaluate(() => Alpine.store('player').video().playbackRate)).toBe(1);
    expect(await guest.evaluate(() => [...new Set(correctionRates)])).toEqual([1.08, 1]);
    expect(await guest.evaluate(() => window.correctionSeeks)).toBe(0);
    for (const page of [host, guest]) {
      expect(await page.evaluate(() => ({
        generation:Alpine.store('watchTogether').session.syncGeneration,
        paused:Alpine.store('player').video().paused,
      }))).toEqual({generation, paused:false});
    }
    expect(backend.commands).toHaveLength(1);
  } finally {
    await host.close();
    await guest.close();
  }
});

test('1080p Watch Together starts within budget and grows both forward buffers during playback', async ({browser}) => {
  test.skip(process.env.ATRIUM_TEST_HD !== '1' || !process.env.ATRIUM_TEST_HLS, 'Requires the 150-second 1080p HLS fixture');
  test.setTimeout(45000);
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  const playback = page => page.evaluate(() => {
    const w = Alpine.store('watchTogether'), v = Alpine.store('player').video();
    return {playing:w.session?.phase === 'playing' && !v.paused && v.currentTime > .2,
      height:v.videoHeight, ahead:w.bufferAhead(v), time:v.currentTime};
  });
  try {
    for (const [page, user] of [[host, 'host'], [guest, 'guest']]) {
      await mount(page, backend, user);
      await fetch(fixtureURL + '/network/' + user, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({bytesPerSecond:16000000}),
      });
      await page.evaluate(url => {
        window.fixtureMediaURL = url;
        window.fixtureMediaKind = 'hls';
      }, fixtureURL + '/hls/' + user + '/index.m3u8');
    }
    const started = Date.now();
    await host.evaluate(async id => {
      await Alpine.store('player').play(id);
      await Alpine.store('watchTogether').start();
    }, movie);
    await guest.evaluate(async () => {
      const { items } = await API.watchTogetherRooms();
      await Alpine.store('watchTogether').join(items[0].id);
    });
    await expect.poll(async () => (await Promise.all([playback(host), playback(guest)]))
      .every(state => state.playing && state.height === 1080), {timeout:25000}).toBe(true);
    const startupMs = Date.now() - started;
    expect(startupMs).toBeLessThan(30000);
    await expect.poll(async () => (await Promise.all([playback(host), playback(guest)]))
      .every(state => state.playing && state.height === 1080 && state.ahead > 122), {timeout:25000}).toBe(true);
    const reserves = (await Promise.all([playback(host), playback(guest)])).map(state => Number(state.ahead.toFixed(1)));
    console.log('1080p two-viewer startup:', (startupMs/1000).toFixed(1), 'seconds. Forward reserves:', reserves, 'seconds');
  } finally {
    await host.close();
    await guest.close();
  }
});

test('Episodes and Next preserve each viewer’s audio and captions across changing track numbers', async ({ browser }) => {
  test.setTimeout(45000);
  const backend = server();
  const host = await browser.newPage(), guest = await browser.newPage();
  const third = 'c'.repeat(32);
  try {
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    for (const page of [host, guest]) {
      await page.route(fixtureURL + '/episode-captions.vtt', route => route.fulfill({
        contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:00.000 --> 00:01:59.000\nEnglish SDH caption\n',
      }));
      await page.evaluate(ids => {
        const items = ids.map((id, n) => ({ id, type: 'episode', series_id: 'fixture-show', title: `Episode ${n + 1}` }));
        window.episodeRequests = [];
        window.savedSubtitles = [];
        API.watchItem = async () => ({ episodes: items, seasons: [] });
        API.watchRememberSubtitle = async (series, subtitle) => { savedSubtitles.push({ series, subtitle }); };
        API.watchPlay = async (id, body) => {
          const ordinal = ids.indexOf(id), offset = 1 + ordinal * 10;
          episodeRequests.push(body);
          const japanese = body.audio_index === offset + 1 || body.episode_tracks?.audio?.language === 'jpn';
          const subtitle = body.episode_tracks?.subtitle;
          return {
            item: items[ordinal], token: 'stream-' + id, kind: 'file', url: '/fixture.wav', duration: 120,
            start_seconds: body.start_seconds || 0, next: items[ordinal + 1],
            audio: [
              { index: offset, language: 'eng', label: 'English', role: 'main', selected: !japanese },
              { index: offset + 1, language: 'jpn', label: 'Japanese', role: 'main', selected: japanese },
            ],
            subtitles: [
              { index: offset + 2, language: 'eng', label: 'English Forced', forced: true, url: '/episode-captions.vtt' },
              { index: offset + 4, language: 'eng', label: 'English SDH', hearing_impaired: true, url: '/episode-captions.vtt' },
            ],
            ...(body.episode_tracks ? { episode_subtitle_index: subtitle?.hearing_impaired ? offset + 4 : -1 } : {}),
          };
        };
      }, [movie, episode, third]);
    }
    for (const page of [host, guest]) {
      await page.evaluate(id => Alpine.store('player').play(id), movie);
      await expect.poll(() => page.evaluate(() => Alpine.store('player').audio.length)).toBe(2);
    }
    await host.evaluate(async () => {
      const p = Alpine.store('player');
      await p.setAudio(2);
      await p.setSub(5);
      await Alpine.store('watchTogether').start();
    });
    await guest.evaluate(() => Alpine.store('player').setSub(-1));
    expect(await host.evaluate(() => episodeRequests.some(request => request.audio_index === 2 && request.remember_audio))).toBe(true);
    await expect.poll(() => host.evaluate(() => savedSubtitles)).toMatchObject([
      { series: 'fixture-show', subtitle: { language: 'eng', hearing_impaired: true } },
    ]);
    await expect.poll(() => guest.evaluate(() => savedSubtitles)).toEqual([{ series: 'fixture-show', subtitle: null }]);
    await guest.evaluate(() => Alpine.store('watchTogether').show());
    await guest.getByRole('button', { name: /Host’s session/ }).click();

    await host.getByRole('button', { name: 'Episodes', exact: true }).click();
    await host.locator('.pmPEpisodes').getByRole('button', { name: /Episode 2/ }).click();
    await expect(host.locator('.pmPActionStatus')).toHaveText('Loading episode…');
    const chosenTracks = page => page.evaluate(() => {
      const p = Alpine.store('player');
      return [p.selectedAudio()?.index, p.subIndex];
    });
    await expect.poll(() => chosenTracks(host)).toEqual([12, 15]);
    await expect.poll(() => chosenTracks(guest)).toEqual([11, -1]);
    expect(await host.evaluate(() => episodeRequests.at(-1).episode_tracks.subtitle)).toMatchObject({ language: 'eng', hearing_impaired: true });
    expect(await guest.evaluate(() => episodeRequests.at(-1).episode_tracks.subtitle)).toBeNull();

    await host.getByRole('button', { name: 'Next episode', exact: true }).click();
    await expect.poll(() => chosenTracks(host)).toEqual([22, 25]);
    await expect.poll(() => chosenTracks(guest)).toEqual([21, -1]);
  } finally {
    await host.close();
    await guest.close();
  }
});

test('Home and Watch resume with the saved tracks and the end restores a dismissed countdown', async ({ page }) => {
  await mount(page, server(), 'host');
  await page.addScriptTag({ path: path.join(root, 'frontend/js/views/activity.js') });
  await page.route(fixtureURL + '/resume-captions.vtt', route => route.fulfill({
    contentType: 'text/vtt', body: 'WEBVTT\n\n00:00:00.000 --> 00:01:59.000\nDialogue captions\n',
  }));
  await page.evaluate(id => {
    const item = { id, type: 'episode', series_id: 'fixture-show', title: 'Episode one', position_seconds: 60 };
    const home = activityView();
    home.continueItems = () => [{ id, title: item.title, target: 'jellyfin', raw: item }];
    window.resumeRequests = [];
    window.progressReports = [];
    API.watchProgress = async body => { progressReports.push(body); };
    API.watchPlay = async (requested, body) => {
      resumeRequests.push({ requested, body });
      return {
        item, token: 'resumed', history_reports: true, kind: 'file', url: '/fixture.wav', duration: 120, start_seconds: 60,
        next: { id: 'next', type: 'episode', title: 'Episode two' },
        audio: [{ index: 2, language: 'jpn', selected: true, label: 'Japanese' }],
        subtitles: [{ index: 7, language: 'eng', label: 'English dialogue', url: '/resume-captions.vtt' }],
        episode_subtitle_index: 7, subtitle_preference: { language: 'eng' },
      };
    };
    for (const [label, handler] of [['Home Resume', () => home.gsHomeOpenHero()], ['Watch Resume', () => pmWatch().wActivate(item)]]) {
      const button = document.createElement('button');
      button.textContent = label;
      button.addEventListener('click', handler);
      document.body.prepend(button);
    }
  }, episode);
  for (const label of ['Home Resume', 'Watch Resume']) {
    await page.getByRole('button', { name: label }).click();
    await expect.poll(() => page.evaluate(() => {
      const p = Alpine.store('player');
      return [p.selectedAudio()?.index, p.subIndex, p.cues.length, p.current >= 60];
    })).toEqual([2, 7, 1, true]);
    expect(await page.evaluate(() => resumeRequests.at(-1))).toMatchObject({ requested: episode });
    expect(await page.evaluate(() => resumeRequests.at(-1).body)).not.toHaveProperty('start_seconds');
    if (label === 'Home Resume') {
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide')));
      await expect.poll(() => page.evaluate(() => progressReports.findLast(report => report.event === 'checkpoint')))
        .toMatchObject({ position: expect.any(Number), sequence: expect.any(Number), resume_subtitle_index: 7 });
      await page.evaluate(() => Alpine.store('player').close());
      await expect.poll(() => page.evaluate(() => progressReports.findLast(report => report.event === 'stop')?.resume_subtitle_index)).toBe(7);
    }
  }
  await page.evaluate(() => { document.querySelector('video').currentTime = 110; });
  const next = page.locator('button.pmPUpNext');
  const countdown = next.locator('.pmPUpNextCountdown');
  const dismiss = async () => {
    await page.getByRole('button', { name: 'Playback settings' }).click();
    await page.getByRole('button', { name: 'Dismiss Up Next' }).click();
  };
  await expect(next).toHaveAccessibleName('Next episode');
  await expect(countdown).toHaveText(/\d+s/);
  await dismiss();
  await expect(next).toBeHidden();
  await page.evaluate(() => { document.querySelector('video').currentTime = 119.9; });
  await expect(countdown).toHaveText(/\d+s/);
  await expect(next).toHaveAttribute('title', 'Episode two');
  await dismiss();
  await expect(next).toBeHidden();
  expect(await page.evaluate(() => Alpine.store('player').ended)).toBe(true);
});

test('a foreign-language episode looks up missing English captions alongside existing tracks', async ({page}) => {
  await mount(page, server(), 'host');
  await page.evaluate(async id => {
    const play = API.watchPlay;
    const text = line => `WEBVTT\n\n00:00:00.000 --> 00:01:59.000\n${line}\n`;
    const french = {index:2, language:'fra', label:'French', default:true, text:text('French fixture')};
    const english = {index:3, language:'eng', label:'English', text:text('English fixture')};
    window.requestedLanguage = '';
    API.watchPlay = async (...args) => ({
      ...await play(...args),
      audio:[{index:1, language:'jpn', selected:true}], subtitles:[french], can_fetch_subtitles:false,
    });
    API.watchFetchSubtitles = async (_token, language) => {
      window.requestedLanguage = language;
      return {subtitles:[french, english]};
    };
    await Alpine.store('player').play(id);
  }, movie);
  await expect.poll(() => page.evaluate(() => window.requestedLanguage)).toBe('eng');
  await expect(page.locator('.pmPCaption')).toHaveText('English fixture');
  expect(await page.evaluate(() => Alpine.store('player').subtitles.map(track => track.language))).toEqual(['fra','eng']);
});

test('captions follow cue boundaries, seeks and local delay without player polling', async ({page,browserName}) => {
  const nativeHls = browserName === 'webkit' && process.env.ATRIUM_TEST_MOBILE_GUEST && process.env.ATRIUM_TEST_HLS;
  if (nativeHls) {
    await page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', {value:'iPhone Safari'}));
  }
  await mount(page, server(), 'host');
  await useHlsFixture(page);
  await page.evaluate(async id => {
    const play = API.watchPlay;
    API.watchPlay = async (...args) => ({
      ...await play(...args),
      subtitles: [{index:2, language:'eng', label:'Fixture captions', text:[
        'WEBVTT', '', '00:00:01.500 --> 00:00:02.100', 'First line',
        '', '00:00:03.500 --> 00:00:04.100', 'Second line', '',
      ].join('\n')}],
    });
    const player = Alpine.store('player');
    await player.play(id);
    const video = player.video();
    video.pause();
    video.currentTime = 1;
    for (const event of ['timeupdate', 'progress']) {
      video.addEventListener(event, e => e.stopImmediatePropagation(), true);
    }
    await player.setSub(2);
  }, movie);
  const caption = page.locator('.pmPCaption');
  await expect.poll(() => page.evaluate(() => Alpine.store('player')._captionClock?.readyState)).toBe(2);
  if (nativeHls) {
    expect(await page.evaluate(() => {
      const player = Alpine.store('player');
      return {height:player.video().videoHeight, native:!player._hls};
    })).toEqual({height:1080, native:true});
  }
  await page.evaluate(() => Alpine.store('player').video().play());
  await expect(caption).toHaveText('First line');
  await expect(caption).toBeHidden();
  await page.evaluate(() => {
    const player = Alpine.store('player'), video = player.video();
    video.pause();
    video.currentTime = 3.65;
  });
  await expect(caption).toHaveText('Second line');
  await page.evaluate(() => Alpine.store('player').nudgeSubDelay(.5));
  await expect(caption).toBeHidden();
  await page.evaluate(() => { Alpine.store('player').video().currentTime = 4.15; });
  await expect(caption).toHaveText('Second line');
  await page.evaluate(() => Alpine.store('player').setSub(-1));
  await expect(caption).toBeHidden();
  await expect(page.locator('video track[kind=metadata]')).toHaveCount(0);
});

test('audio and captions stay local while pause, resume and short skips are shared', async ({browser}) => {
  test.setTimeout(60000);
  const backend = server();
  const alternateHls = process.env.ATRIUM_TEST_AUDIO_HLS === '1';
  if (alternateHls) {
    await fetch(fixtureURL+'/network/host', {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({bytesPerSecond:2000000}),
    });
  }
  const host = await browser.newPage();
  const guest = await browser.newPage();
  try {
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    for (const page of [host, guest]) {
      await page.route(fixtureURL + '/captions.vtt', route => route.fulfill({
        contentType:'text/vtt', body:'WEBVTT\n\n00:00:00.000 --> 00:01:59.000\nFixture caption\n',
      }));
      await page.evaluate(alternateHls => {
        const original = API.watchPlay;
        window.audioRequests = [];
        window.streamRoomIds = [];
        API.watchPlay = async (id, options) => {
          audioRequests.push(options.audio_index ?? 0);
          streamRoomIds.push(options.room_id ?? null);
          const data = await original(id, options);
          const selected = options.audio_index === 1;
          const source = selected && alternateHls ? {url:'/hls/host/index.m3u8', kind:'hls'} :
            {url:selected ? '/alternate.wav' : data.url, kind:data.kind};
          return {...data, ...source, audio:[
            {index:0, label:'Original audio', selected:options.audio_index !== 1},
            {index:1, label:'Alternate audio', selected:options.audio_index === 1},
          ], subtitles:[{index:2, label:'English captions', language:'eng', url:'/captions.vtt'}]};
        };
      }, alternateHls);
    }
    await host.evaluate(async id => {
      await Alpine.store('player').play(id, {start:3});
      await Alpine.store('watchTogether').start();
    }, movie);
    await guest.locator('#browse').click();
    await guest.getByRole('button',{name:/Host’s session/}).click();
    const roomId = await host.evaluate(() => Alpine.store('watchTogether').session.id);
    await expect.poll(() => guest.evaluate(() => streamRoomIds)).toEqual([roomId]);
    const playing = page => page.evaluate(() => {
      const v = document.querySelector('video');
      const w = Alpine.store('watchTogether');
      return w.session?.phase === 'playing' && !v.paused && v.playbackRate > 0;
    });
    for (const page of [host, guest]) await expect.poll(() => playing(page), {timeout:15000}).toBe(true);
    const caption = host.locator('.pmPCaption');
    await host.getByRole('button',{name:'Subtitles',exact:true}).click();
    await host.getByRole('button',{name:'English captions'}).click();
    await expect(caption).toHaveText('Fixture caption');
    await expect(guest.locator('.pmPCaption')).toBeHidden();
    const beforeReload = backend.commands.length;
    await host.getByRole('button',{name:'Alternate audio'}).click();
    await expect.poll(() => host.evaluate(() => Alpine.store('player').selectedAudio()?.index)).toBe(1);
    expect(await host.evaluate(() => streamRoomIds)).toEqual([null, roomId]);
    await expect(caption).toHaveText('Fixture caption');
    if (alternateHls) {
      await expect.poll(() => host.evaluate(() => document.querySelector('video').videoHeight), {timeout:15000}).toBe(1080);
    } else {
      await expect.poll(() => host.evaluate(() => new URL(document.querySelector('video').currentSrc).pathname)).toBe('/alternate.wav');
    }
    for (const page of [host, guest]) await expect.poll(() => playing(page), {timeout:15000}).toBe(true);
    expect(await guest.evaluate(() => audioRequests)).toEqual([0]);
    expect(backend.commands).toHaveLength(beforeReload);
    await host.getByRole('button',{name:'Subtitles',exact:true}).click();
    await host.getByRole('button',{name:'Off',exact:true}).click();
    await expect(caption).toBeHidden();
    await host.getByRole('button',{name:'Subtitles',exact:true}).click();

    // A skip while the pause is still queued must not turn playback back on.
    await guest.evaluate(() => {
      document.querySelector('.pmPCtl button[aria-label="Pause"]').click();
      document.querySelector('.pmPCtl button[aria-label="Forward 10 seconds"]').click();
    });
    await expect.poll(() => guest.evaluate(() => Alpine.store('watchTogether').session.phase)).toBe('paused');
    const destination = backend.commands.at(-1).position;
    for (const page of [host, guest]) await expect.poll(() => page.evaluate(pos => {
      const v = document.querySelector('video');
      return v.paused && Math.abs(v.currentTime - pos) < .1;
    }, destination)).toBe(true);
    await host.getByRole('button',{name:'Back 10 seconds',exact:true}).click();
    await expect.poll(() => guest.evaluate(pos => Math.abs(document.querySelector('video').currentTime - pos), destination - 10)).toBeLessThan(.15);
    await host.keyboard.press('ArrowRight');
    await expect.poll(() => guest.evaluate(pos => Math.abs(document.querySelector('video').currentTime - pos), destination - 5)).toBeLessThan(.15);
    await guest.getByRole('button',{name:'Play',exact:true}).click();
    for (const page of [host, guest]) await expect.poll(() => playing(page), {timeout:15000}).toBe(true);

    await host.getByRole('button',{name:'Playback settings',exact:true}).click();
    await host.getByRole('button',{name:'1.25×',exact:true}).click();
    for (const page of [host, guest]) await expect.poll(() => page.evaluate(() => {
      const w = Alpine.store('watchTogether');
      const v = document.querySelector('video');
      return w.session.phase === 'playing' && !v.paused && Math.abs(v.playbackRate - 1.25) < .05;
    })).toBe(true);
    await host.getByRole('button',{name:'Playback settings',exact:true}).click();
    await host.evaluate(() => Alpine.store('watchTogether').command({position:.65,playing:false}));
    await expect.poll(() => host.evaluate(() => Math.abs(document.querySelector('video').currentTime-.65))).toBeLessThan(.1);
    await host.getByRole('button',{name:'Audio track',exact:true}).click();
    await host.getByRole('button',{name:'Original audio'}).click();
    await expect.poll(() => host.evaluate(() => Alpine.store('player').selectedAudio()?.index)).toBe(0);
    await expect.poll(() => host.evaluate(() => {
      const v = document.querySelector('video');
      return v.paused && Math.abs(v.currentTime-.65) < .1;
    })).toBe(true);
  } finally {
    await host.close();
    await guest.close();
  }
});


test('a brief buffered decoder hiccup stays local, but a sustained hiccup pauses both viewers', async ({browser}) => {
  const backend = server();
  const host = await browser.newPage();
  const guest = await browser.newPage();
  const state = page => page.evaluate(() => {
    const w = Alpine.store('watchTogether');
    const v = document.querySelector('video');
    return {phase:w.session?.phase, generation:w.session?.syncGeneration, paused:v.paused, time:v.currentTime};
  });
  try {
    await mount(host, backend, 'host');
    await mount(guest, backend, 'guest', 390);
    await host.evaluate(async id => {
      await Alpine.store('player').play(id, {start:5});
      await Alpine.store('watchTogether').start();
    }, movie);
    await guest.locator('#browse').click();
    await guest.getByRole('button',{name:/Host’s session/}).click();
    for (const page of [host,guest]) await expect.poll(async () => (await state(page)).phase).toBe('playing');
    const before = await state(host);
    await guest.evaluate(async () => {
      const w = Alpine.store('watchTogether');
      const v = document.querySelector('video');
      const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState');
      window.decoderHiccup = true;
      Object.defineProperty(v, 'readyState', {get() { return decoderHiccup ? 2 : descriptor.get.call(this); }});
      w.sync();
      await w.report();
      await new Promise(resolve => setTimeout(resolve, 400));
      window.decoderHiccup = false;
    });
    const recovered = await state(guest);
    expect(recovered.generation).toBe(before.generation);
    expect(recovered.paused).toBe(false);
    expect(recovered.time).toBeGreaterThan(before.time);
    expect((await state(host)).generation).toBe(before.generation);

    await guest.evaluate(() => { window.decoderHiccup = true; });
    await expect.poll(async () => (await state(host)).phase).toBe('buffering');
    await expect.poll(async () => (await state(host)).paused).toBe(true);
    await guest.evaluate(() => { window.decoderHiccup = false; });
    for (const page of [host,guest]) await expect.poll(async () => (await state(page)).phase).toBe('playing');

    await guest.evaluate(() => {
      const w = Alpine.store('watchTogether');
      w.originalAhead = w.bufferAhead;
      w.bufferAhead = () => 0;
      w.sync();
    });
    await expect.poll(async () => (await state(host)).phase).toBe('buffering');
    await expect.poll(async () => (await state(host)).paused).toBe(true);
    await guest.evaluate(() => { const w = Alpine.store('watchTogether'); w.bufferAhead = w.originalAhead; });
    for (const page of [host,guest]) await expect.poll(async () => (await state(page)).phase).toBe('playing');
    expect(backend.commands).toHaveLength(1);
  } finally {
    await host.close();
    await guest.close();
  }
});

test('Watch Together sits immediately left of Episodes at the top right', async ({page}) => {
  await mount(page, server(), 'host');
  await page.evaluate(async id => {
    const play = API.watchPlay;
    API.watchPlay = async (...args) => {
      const data = await play(...args);
      return {...data, item:{...data.item, type:'episode', series_id:'series',
        series_title:'A long series name to test the player header at compact widths'}};
    };
    API.watchItem = async () => ({episodes:[]});
    await Alpine.store('player').play(id);
  }, episode);
  const together = page.getByRole('button',{name:'Start or join Watch Together'});
  const episodes = page.getByRole('button',{name:'Episodes',exact:true});
  const checkOrder = async () => {
    await expect(together).toBeVisible();
    await expect(episodes).toBeVisible();
    const header = await page.locator('.pmPTop').boundingBox();
    const left = await together.boundingBox(), right = await episodes.boundingBox();
    const gap = right.x - (left.x + left.width);
    expect(gap).toBeGreaterThan(0);
    expect(gap).toBeLessThanOrEqual(14);
    expect(Math.abs(left.y + left.height / 2 - right.y - right.height / 2)).toBeLessThan(1);
    expect(right.x + right.width).toBeCloseTo(header.x + header.width, 0);
  };
  for (const width of [320,390,900,1440]) {
    await page.setViewportSize({width,height:850});
    await checkOrder();
  }
  await page.getByRole('button',{name:'Full screen',exact:true}).click();
  await expect.poll(() => page.evaluate(() => Alpine.store('player').fullscreen)).toBe(true);
  await page.mouse.move(100, 100); // Reveal the controls after the fullscreen transition.
  await checkOrder();
  await episodes.click();
  await expect(page.getByRole('button',{name:'Close episodes'})).toBeVisible();
  await page.getByRole('button',{name:'Close episodes'}).click();
  await together.click();
  await expect(page.locator('#watchTogetherDialog')).toBeVisible();
  expect(await page.evaluate(() => Alpine.store('player').fullscreen)).toBe(true);
});
