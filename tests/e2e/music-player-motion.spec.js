const { test, expect, chromium, webkit } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');
const art = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><rect width="300" height="300" fill="#765c64"/><circle cx="150" cy="150" r="92" fill="#282234"/><circle cx="150" cy="150" r="22" fill="#c39b89"/></svg>');

async function mount(page, { platform = 'ios', route = 'fixture', solo = false, count = 16 } = {}) {
  await page.route('http://atrium.test/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith('/css/')) return route.fulfill({ body: fs.readFileSync(path.join(root, 'frontend', pathname)), contentType: 'text/css' });
    return route.fulfill({ body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>', contentType: 'text/html' });
  });
  await page.goto('http://atrium.test/');
  await page.addScriptTag({ path: path.join(root, 'frontend/js/phone/pm3-icons.js') });
  await page.evaluate(({ art, count, solo }) => {
    const queue = Array.from({ length: count }, (_, i) => ({ id: 'song-' + i, key: 'jam:song-' + i, title: 'Song ' + i, artist: 'Artist', album: 'Album', status: 'ready', duration: 210, addedBy: 'Host', artwork: art, artworkUrl: art }));
    const player = { active: solo, openKey: solo ? 'solo:0' : '', item: solo ? queue[0] : null, playing: true, time: 51, duration: 210,
      hasNext: true, upcoming: () => queue.slice(1), seekDuration: () => 210, seek() {}, _stopSeekOverlap() {}, toggle() {}, next() {}, previous() {} };
    const jam = { session: solo ? null : { id: 'session', isHost: true, hostName: 'Host', queue, currentId: queue[0].id, playing: true, position: 51, members: [{ name: 'Host', isHost: true }, { name: 'Guest' }], devices: [{ id: 'host', name: 'Host', label: 'Mac' }, { id: 'guest', name: 'Guest', label: 'iPhone' }], outputDeviceId: 'host', revision: 1 },
      link: 'https://atrium.test/?jam=session', appQr: art, qr: art, inviteBase: 'https://atrium.test', ready: queue, canControl: true, suggestions: [], results: [], artwork: row => row?.artwork || '', _deviceId: () => 'guest', _deviceLabel: () => 'iPhone',
      _position: () => 51, outputLabel: 'Host’s Mac', isListed: () => true, isLeaving: () => false,
      async moveTo(entry, index) { window.moves.push([entry.id, index]); const rows = this.session.queue; rows.splice(rows.indexOf(entry), 1); rows.splice(index, 0, entry); this.session.revision++; window.dispatchEvent(new Event('atrium:jam-changed')); },
      control(id, playing, position) { window.controls.push([id, playing, position]); },
      async selectOutput(id) { this.session.outputDeviceId = id; this.outputLabel = id === 'host' ? 'Host’s Mac' : 'Guest’s iPhone'; },
      async listen() { await this.selectOutput('guest'); }, toggle() { this.session.playing = !this.session.playing; },
      next() {}, previous() {}, toggleOption(name) { this.session[name] = !this.session[name]; }, setMultiDevice(v) { this.session.multiDevice = v; } };
    window.moves = []; window.controls = [];
    window.stores = { jam, previewPlayer: player, app: { authed: true, user: { id: 'guest' }, theme: 'dark', offlineMode: false, notifications: [], tab: 'music_cinema' } };
    window.Alpine = { store: name => window.stores[name] };
    window.podcastIsOffline = () => false;
    window.API = { musicAlbumName: x => x, cacheIdentity: () => 'guest', naviCoverUrl: () => art };
    window.AtriumLyrics = { update(panel) { if (panel) panel.textContent = 'Lyrics appear here'; } };
  }, { art, count, solo });
  let source = fs.readFileSync(path.join(root, 'frontend/js/phone/pm3.js'), 'utf8');
  source = source.replace("  if (window.Alpine && window.Alpine.store && window.Alpine.store('app')) start();", '  if (false) start();');
  const end = source.lastIndexOf('})();');
  source = source.slice(0, end) + `R.fixture = { title: 'Music', tab: 'music', body: () => '<p>Library</p>' }; window.fixture = { mount(route, platform) { ensureHost(); S.on = true; S.plat = platform; S.tab = 'music'; S.stacks.music = [{ r: route, p: {}, y: 0 }]; host.hidden = false; render(); }, show(route) { S.sheet = null; S.stacks.music = [{ r: route, p: {}, y: 0 }]; render(); }, R, S, D, LISTS, songSaveButton, openSheet, render, onTouchStart, onTouchMove, onTouchEnd }; window.addEventListener('atrium:jam-changed', () => render(true));` + source.slice(end);
  await page.addScriptTag({ path: path.join(root, 'frontend/js/music-player-motion.js') });
  await page.addScriptTag({ content: source });
  await page.evaluate(({route, platform}) => window.fixture.mount(route, platform), {route, platform});
  await expect(page.locator('#pm3 .app')).toBeVisible();
}


for (const engine of ['chromium', 'webkit']) for (const width of [390,900,1440]) test(`${engine} ${width}: track entrance, crossfade and Jam exit preserve layout`, async({}, info) => {
  const browser=await (engine==='webkit'?webkit:chromium).launch();
  const page=await browser.newPage(); await page.setViewportSize({width,height:900});
  try {
    if(width===390) {
      await mount(page,{route:'nowplaying'});
    } else {
      await page.goto('about:blank');
      await page.setContent('<section class="musicDesktopV2Overlay" style="position:fixed;inset:0;background:#10141c;color:white"><div class="musicDesktopV2Player"><header><span><h1>Test Song</h1><p>Test Artist</p></span></header><main><span class="mdpArt" style="display:block;width:260px;height:260px;background:blue;border-radius:20px"></span><section>Playback controls</section></main></div></section>');
      await page.evaluate(()=>{window.stores={jam:{session:{},_position:()=>0},previewPlayer:{}};window.Alpine={store:name=>stores[name]};});
      await page.addScriptTag({path:path.join(root,'frontend/js/music-player-motion.js')});
      await page.evaluate(()=>AtriumMusicMotion.sync(document.querySelector('.musicDesktopV2Overlay'),'jam:song-0'));
    }
    const selector=width===390?'#pm3 .npart':'.mdpArt';
    const art=page.locator(selector);await expect(art).toBeVisible();
    await expect.poll(()=>art.evaluate(el=>el.getAnimations().length)).toBeGreaterThan(0);
    const before=await art.boundingBox();
    await page.waitForTimeout(650);
    const after=await art.boundingBox();
    // Opacity/scale effects never change the grid's top or surrounding layout.
    expect(Math.abs(before.y-after.y)).toBeLessThan(20);
    await page.evaluate(width=>{
      const jam=stores.jam;jam.session.transition={fromId:'song-0',seconds:2};jam._position=()=>0;
      if(width===390){jam.session.currentId='song-1';fixture.render(true);}
      else {document.querySelector('.mdpArt').style.backgroundImage='linear-gradient(red,red)';AtriumMusicMotion.sync(document.querySelector('.musicDesktopV2Overlay'),'jam:song-1');}
    },width);
    await expect(page.locator(width===390?'#pm3 [data-music-art-ghost]':'[data-music-art-ghost]')).toBeVisible();
    const timing=await art.evaluate(el=>el.getAnimations()[0]?.effect.getTiming().duration);
    expect(timing).toBe(2000);
    // Presence/queue rerenders must keep a running crossfade layer and clock.
    await page.waitForTimeout(150);
    await page.evaluate(width=>{if(width===390)fixture.render(true);else AtriumMusicMotion.sync(document.querySelector('.musicDesktopV2Overlay'),'jam:song-1');},width);
    await expect(page.locator(width===390?'#pm3 [data-music-art-ghost]':'[data-music-art-ghost]')).toHaveCount(1);
    await page.waitForTimeout(1950);
    await expect(page.locator(width===390?'#pm3 [data-music-art-ghost]':'[data-music-art-ghost]')).toHaveCount(0);
    await page.evaluate(()=>AtriumMusicMotion.endJam());
    await expect(page.locator(width===390?'#pm3 [data-music-exit]':'[data-music-exit]')).toHaveCount(1);
    await page.waitForTimeout(550);
    await expect(page.locator(width===390?'#pm3 [data-music-exit]':'[data-music-exit]')).toHaveCount(0);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.evaluate(width=>{if(width===390){stores.jam.session.currentId='song-2';fixture.render(true);}else AtriumMusicMotion.sync(document.querySelector('.musicDesktopV2Overlay'),'jam:song-2');AtriumMusicMotion.endJam();},width);
    await page.waitForTimeout(80);
    await expect(page.locator(width===390?'#pm3 [data-music-exit],#pm3 [data-music-art-ghost]':'[data-music-exit],[data-music-art-ghost]')).toHaveCount(0);
  }finally{await browser.close();}
});
