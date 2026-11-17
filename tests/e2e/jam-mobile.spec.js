const { test, expect } = require('@playwright/test');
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
  await page.addScriptTag({ content: source });
  await page.evaluate(({route, platform}) => window.fixture.mount(route, platform), {route, platform});
  await expect(page.locator('#pm3 .app')).toBeVisible();
}

for (const platform of ['ios', 'android']) {
  test(`${platform}: Jam uses solo player geometry, centered Lyrics and normal queue`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: platform === 'ios' ? 390 : 412, height: 844 });
    await mount(page, { platform });
    for (const area of ['.mt b', 'img', '.mt span', platform === 'ios' ? '.mini' : '.amini']) {
      await page.locator('#pm3 ' + (platform === 'ios' ? '.mini' : '.amini') + (area.startsWith('.mini') || area === '.amini' ? '' : ' ' + area)).click({ position: area === '.mini' || area === '.amini' ? { x: 4, y: 27 } : undefined });
      await expect(page.locator('#pm3 .app[data-r="nowplaying"]')).toBeVisible();
      await page.evaluate(() => window.fixture.show('fixture'));
      await expect(page.locator('#pm3 .app:not(.txo)[data-r="fixture"]')).toBeVisible();
    }
    await page.evaluate(() => window.fixture.show('nowplaying'));
    const buttons = page.locator('#pm3 .app:not(.txo) .npbot button');
    await expect(buttons).toHaveCount(5);
    await expect(page.locator('#pm3 .app:not(.txo) .np-jam-icon')).toHaveCSS('background-color', 'rgb(10, 132, 255)');
    expect(await buttons.evaluateAll(nodes => nodes.map(n => n.getAttribute('aria-label')))).toEqual(['End Jam', 'Shuffle', 'Lyrics', 'Repeat', platform === 'ios' ? 'Shared queue' : null]);
    const lyrics = await page.locator('#pm3 [data-act="nplyrics"]').boundingBox();
    expect(Math.abs(lyrics.x + lyrics.width / 2 - (platform === 'ios' ? 195 : 206))).toBeLessThan(2);
    await page.locator('#pm3 [data-act="nplyrics"]').click();
    await expect(page.locator('#pm3 [data-lyrics-panel]')).toBeVisible();
    await expect(page.locator('#pm3 .lyricThumb')).toHaveCSS('width', '38px');
    await page.locator('#pm3 [data-act="nplyrics"]').click();
    await page.screenshot({ path: testInfo.outputPath(platform + '-player.png') });
    const iconBox = await page.locator('#pm3 .np-jam-icon').boundingBox();
    const touchSession = await page.context().newCDPSession(page);
    await touchSession.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: iconBox.x + iconBox.width / 2, y: iconBox.y + iconBox.height / 2 }] });
    await expect(page.locator('#pm3 .shw')).toBeVisible();
    await touchSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    expect(await page.evaluate(() => !!stores.jam.session)).toBe(true);
    await expect(page.locator('#pm3 .jam-compact-sheet .sht')).toHaveCSS('user-select', 'none');
    await expect(page.locator('#pm3 .shw')).toContainText('People');
    await expect(page.locator('#pm3 .shw')).toContainText('Host’s Mac');
    const output = page.getByRole('button', { name: 'Sound output: Host’s Mac' });
    await expect(output).toHaveAttribute('aria-expanded', 'false');
    await output.click();
    await expect(page.locator('#pm3 .jam-output-option')).toHaveText(['This device', 'Host’s Mac', 'All connected devices']);
    await page.getByRole('button', { name: 'This device', exact: true }).click();
    await expect.poll(() => page.evaluate(() => stores.jam.session.outputDeviceId)).toBe('guest');
    await expect(page.getByRole('button', { name: 'Sound output: This device' })).toHaveAttribute('aria-expanded', 'false');
    const handle = await page.locator('#pm3 .jam-compact-sheet .grab').boundingBox();
    const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2;
    await touchSession.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await touchSession.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + 96 }] });
    await touchSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('#pm3 .shw')).toHaveCount(0);
    await page.evaluate(() => { window.fixture.S.toast = null; window.fixture.show('upnext'); });
    await expect(page.locator('#pm3 .npmini')).toContainText('Song 0');
    await expect(page.locator('#pm3 .qh')).toHaveText('Continue playing');
    await expect(page.locator('#pm3 .jam-upnext-title, #pm3 .jam-current-mini, #pm3 .jam-queue-hint')).toHaveCount(0);
    await expect(page.locator('#pm3 .shw')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath(platform + '-queue.png') });
    const jamGeometry = await page.locator('#pm3 .npmini, #pm3 .qtg, #pm3 .qh, #pm3 .qr').evaluateAll(nodes => nodes.slice(0, 6).map(n => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    await page.evaluate(() => { const queue = stores.jam.session.queue; stores.jam.session = null; Object.assign(stores.previewPlayer, {active: true, item: queue[0], upcoming: () => queue.slice(1) }); fixture.show('upnext'); });
    const soloGeometry = await page.locator('#pm3 .npmini, #pm3 .qtg, #pm3 .qh, #pm3 .qr').evaluateAll(nodes => nodes.slice(0, 6).map(n => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
    expect(jamGeometry).toEqual(soloGeometry);
    await page.evaluate(() => fixture.show('nowplaying'));
    await expect(page.locator('#pm3 .np-jam-icon')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await page.locator('#pm3 [data-act="nplyrics"]').click();
    await expect(page.locator('#pm3 .lyricThumb')).toHaveCSS('width', '38px');
  });
}

test('touch hold drag shifts neighbours, anchors during scroll, cancels and commits once', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page, { route: 'upnext' });
  const cdp = await page.context().newCDPSession(page);
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' || type === 'touchCancel' ? [] : [{ x, y }] });
  const first = page.locator('#pm3 [data-jam-entry="song-1"]');
  const box = await first.boundingBox();
  const x = box.x + 120, y = box.y + box.height / 2;
  await touch('touchStart', x, y);
  await page.waitForTimeout(180);
  await expect(first).toHaveClass(/is-dragging/);
  await touch('touchMove', x, y + 140);
  await expect(page.locator('#pm3 [data-jam-entry="song-2"]')).toHaveClass(/is-shifting/);
  expect(await page.locator('#pm3 [data-jam-entry="song-2"]').evaluate(n => n.style.transform)).toMatch(/translate3d/);
  expect(await page.evaluate(() => document.getElementById('pm3').shadowRoot.getSelection?.()?.toString() || '')).toBe('');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.screenshot({ path: testInfo.outputPath('drag-neighbours.png') });
  await touch('touchCancel');
  await expect(first).not.toHaveClass(/is-dragging/);
  expect(await page.evaluate(() => moves)).toEqual([]);
  const b = await first.boundingBox();
  await touch('touchStart', x, b.y + b.height / 2);
  await page.waitForTimeout(180);
  await touch('touchMove', x, 795);
  await page.waitForTimeout(350);
  const before = await first.boundingBox();
  await page.waitForTimeout(180);
  const after = await first.boundingBox();
  expect(Math.abs(before.y - after.y)).toBeLessThan(3);
  expect(await page.locator('#pm3 .npc.q').evaluate(n => n.scrollTop)).toBeGreaterThan(0);
  await touch('touchEnd');
  await expect.poll(() => page.evaluate(() => moves.length)).toBe(1);
  expect(await page.evaluate(() => stores.jam.session.currentId)).toBe('song-0');
  expect(await page.evaluate(() => stores.jam.session.position)).toBe(51);
  await expect(page.locator('#pm3 .is-dragging, #pm3 .is-shifting')).toHaveCount(0);
});


test('mobile playback shows pending controls without notification banners', async ({ page }) => {
  await mount(page, { route: 'nowplaying' });
  await page.evaluate(() => { stores.jam.toggle = () => new Promise(resolve => { window.finishToggle = () => { stores.jam.session.playing = false; resolve(); }; }); });
  await page.locator('#pm3 [data-act="pp"]').click();
  await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-busy', 'true');
  await page.evaluate(() => window.finishToggle());
  await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('#pm3 .npp')).toHaveAttribute('aria-label', 'Play');
  await expect(page.locator('#pm3 .toast')).toHaveCount(0);
});

for (const width of [900, 1100, 1440]) {
  test(`desktop ${width}: connected devices render and selection transfers output`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const index = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
    const start = index.indexOf('<div class="jamOutputPicker"');
    const markup = index.slice(start, index.indexOf('      <p x-show="$store.jam.outputBusy"', start));
    await page.setContent('<div class="jamPanel jamCompact" x-data>' + markup + '</div>');
    await page.addStyleTag({ path: path.join(root, 'frontend/css/jam.css') });
    await page.addScriptTag({ path: path.join(root, 'frontend/js/jam.js') });
    await page.evaluate(() => {
      document.addEventListener('alpine:init', () => {
        const host='a'.repeat(32), guest='b'.repeat(32);
        Alpine.store('app',{authed:false,user:{id:'host'}});
        Alpine.store('previewPlayer',{active:false});
        const jam=Alpine.store('jam');jam.deviceId=host;jam._publishRemotePlayer=()=>{};
        jam._set({id:'room',revision:1,queue:[],members:[],currentId:'song-0',position:51,playing:true,multiDevice:false,outputDeviceId:host,activeOutputIds:[host],devices:[{id:host,name:'Host',label:'Mac'},{id:guest,name:'Guest',label:'iPhone'}]});
        window.outputCalls=[];
        window.API={jamOutput:async(id,deviceId)=>{outputCalls.push(deviceId);return {session:{...jam.session,revision:jam.session.revision+1,outputDeviceId:deviceId,activeOutputIds:[deviceId]}};}};
      });
    });
    await page.addScriptTag({ path: path.join(root, 'frontend/vendor/alpine-3.14.1.min.js') });
    const picker = page.getByRole('button', { name: 'Sound output',exact:true });
    await picker.click();
    await expect(page.getByRole('listbox',{name:'Output devices'})).toBeVisible();
    await page.getByRole('option',{name:'Guest’s iPhone',exact:true}).click();
    await expect(picker).toHaveAttribute('aria-expanded','false');
    await expect(picker).toContainText('Guest’s iPhone');
    expect(await page.evaluate(()=>outputCalls)).toEqual(['b'.repeat(32)]);
    expect(await page.evaluate(() => Alpine.store('jam').session.currentId)).toBe('song-0');
    expect(await page.evaluate(() => Alpine.store('jam').session.position)).toBe(51);
  });
}

test('adding a library song closes its menu and the shared Autoplay list appears', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  await page.evaluate(() => {
    fixture.LISTS.testSongs = [{ id: 'new-song', title: 'New song', artist: 'Artist' }];
    stores.jam.add = song => new Promise(resolve => {
      window.finishAdd = () => {
        stores.jam.session.queue.push({ ...song, id: 'new-song', status: 'ready' });
        resolve(stores.jam.session.queue.at(-1));
      };
    });
    fixture.openSheet('trackmore', { k: 'testSongs', i: 0 });
  });
  await page.getByRole('button', { name: /Add to Jam queue/ }).click();
  await expect(page.getByRole('button', { name: /Adding to Jam/ })).toBeVisible();
  await page.evaluate(() => window.finishAdd());
  await expect(page.locator('#pm3 .jam-queue-confirmation')).toHaveText('Added to Jam queue');
  await expect(page.locator('#pm3 .shw')).toHaveCount(0);
  await page.evaluate(() => {
    stores.jam.toggleOption = name => {
      stores.jam.session[name] = true;
      stores.jam.session.queue.push({ id: 'radio', title: 'Radio pick', artist: 'Artist', status: 'ready', autoplay: true });
    };
    fixture.show('upnext');
  });
  await page.getByRole('button', { name: 'Autoplay', exact: true }).click();
  await expect(page.getByText('Autoplay · similar songs')).toBeVisible();
  await expect(page.getByText('Radio pick')).toBeVisible();
  expect(await page.evaluate(() => stores.jam.session.currentId)).toBe('song-0');
});

test('song download icon waits for local saved-song state', async ({ page }) => {
  await mount(page);
  const states = await page.evaluate(() => {
    const { D, songSaveButton } = fixture;
    const song = { id: 'known-song' };
    const loading = songSaveButton(song, 'test', 0);
    D.offline = { status: 'ok', v: { rows: [{ k: 'music', item: { track_id: song.id } }] } };
    const saved = songSaveButton(song, 'test', 0);
    const unsaved = songSaveButton({ id: 'other-song' }, 'test', 1);
    return { loading, saved, unsaved };
  });
  expect(states.loading).toBe('');
  expect(states.saved).toBe('');
  expect(states.unsaved).toContain('Save offline');
});

test('the actual desktop expanded player renders its queue and keeps position after updates', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  const index = fs.readFileSync(path.join(root, 'frontend/index.html'), 'utf8');
  const start = index.indexOf('<section class="musicDesktopV2Overlay"');
  const end = index.indexOf('          </section></main>', start);
  const html = index.slice(start, end) + '</section></main></div></section>';
  await page.setContent('<div class="musicCinemaPage"><div class="musicDesktopV2" x-data="{desktopPlayerOpen:true, fmtDuration:x=>String(x)}">' + html + '</div></div>');
  await page.addStyleTag({ path: path.join(root, 'frontend/css/app.css') });
  await page.addStyleTag({ path: path.join(root, 'frontend/css/music-motion.css') });
  await page.evaluate(() => {
    window.API = { musicSongTitle: x => x };
    document.addEventListener('alpine:init', () => {
      Alpine.store('jam', { session: { crossfade: true }, upcoming: () => [] });
      Alpine.store('nowPlaying', { previewItem: { active: true, item: { title: 'Current song' }, duration: 200,
        _queue: [{ key: 'next', title: 'Next song' }, { key: 'radio', title: 'Radio song', autoplay: true }], autoplay: true, artStyle: () => '', hiresArtStyle: () => '',
        time: 18, lyricsOpen: false, upcoming() { return this._queue; } } });
    });
  });
  await page.addScriptTag({ path: path.join(root, 'frontend/vendor/alpine-3.14.1.min.js') });
  await expect(page.getByText('Next song', {exact:true})).toBeVisible();
  await expect(page.getByText('Continue playing', {exact:true})).toBeVisible();
  await expect(page.getByText('Autoplay · similar songs', {exact:true})).toBeVisible();
  await expect(page.getByText('Radio song', {exact:true})).toBeVisible();
  // Include the real glass theme rule that used to recenter art on long queues.
  await page.addStyleTag({path:path.join(root,'frontend/css/streaming.css')});
  await page.evaluate(()=>document.documentElement.classList.add('gs-glass'));
  const shortQueueArt = await page.locator('.mdpArt').boundingBox();
  await page.evaluate(()=>{Alpine.store('nowPlaying').previewItem._queue=Array.from({length:45},(_,i)=>({key:'long-'+i,title:'Long queue '+i}));});
  await expect(page.getByText('Long queue 44',{exact:true})).toBeAttached();
  const longQueueArt = await page.locator('.mdpArt').boundingBox();
  expect(Math.abs(longQueueArt.y-shortQueueArt.y)).toBeLessThan(1);
  const before = await page.locator('.mdpArt').boundingBox();
  await page.evaluate(() => {
    const state = Alpine.store('nowPlaying');
    state.previewItem = { ...state.previewItem, time: 32, _queue: [{ key: 'later', title: 'Later song' }] };
  });
  await expect(page.getByText('Later song')).toBeVisible();
  expect(await page.locator('.mdpArt').boundingBox()).toEqual(before);
});

test('ending Jam in the expanded player returns to the previous screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mount(page);
  await page.evaluate(() => {
    stores.jam.leave = async () => { stores.jam.session = null; };
  });
  await page.locator('#pm3 .mini .mt').click();
  await expect(page.locator('#pm3 .app[data-r="nowplaying"]')).toBeVisible();
  await page.getByRole('button', { name: 'End Jam', exact: true }).click();
  await expect(page.locator('#pm3 .app:not(.txo)[data-r="fixture"]')).toBeVisible();
});

test('phone Jam directory joins without a link and host controls use the same sheet', async ({page},testInfo) => {
  await page.setViewportSize({width:390,height:844});
  await mount(page);
  await page.evaluate(()=>{
    const jam=stores.jam;window.savedSession=jam.session;
    savedSession.members=[{id:'host-member',name:'Host',isHost:true},{id:'guest-member',name:'Guest',isHost:false}];
    jam.session=null;
    jam.rooms=[{id:'first',hostName:'Host',memberCount:2,joinLocked:false},{id:'second',hostName:'Other',memberCount:1,joinLocked:true}];
    jam.discover=async()=>{};
    jam.join=async id=>{window.joinedRoom=id;jam.session=savedSession;};
    jam.setJoinLocked=async locked=>{jam.session.joinLocked=locked;};
    jam.removeMember=async id=>{jam.session.members=jam.session.members.filter(p=>p.id!==id);};
    fixture.openSheet('jammenu');
  });
  await expect(page.getByRole('button',{name:/Host’s Jam.*Tap to join/})).toBeVisible();
  await expect(page.locator('#pm3 .shw')).toContainText('Joining locked');
  await page.getByRole('button',{name:/Host’s Jam.*Tap to join/}).click();
  await expect.poll(()=>page.evaluate(()=>window.joinedRoom)).toBe('first');
  await expect(page.locator('#pm3 .shw')).toContainText('Sound output');
  await page.getByRole('button',{name:/Lock joining/}).click();
  await expect.poll(()=>page.evaluate(()=>stores.jam.session.joinLocked)).toBe(true);
  await expect(page.locator('#pm3 .shw')).toContainText('Only people already here can reconnect');
  await page.screenshot({path:testInfo.outputPath('jam-host-controls.png')});
  await page.getByRole('button',{name:'Remove Guest from Jam'}).click();
  await expect(page.getByRole('button',{name:'Remove Guest from Jam'})).toHaveCount(0);
  expect(await page.evaluate(()=>stores.jam.session.members.map(p=>p.name))).toEqual(['Host']);
});

for(const width of [900,1440]) test(`desktop ${width}: directory and host controls remain inside the compact Jam menu`,async({page})=>{
  await page.setViewportSize({width,height:900});
  const index=fs.readFileSync(path.join(root,'frontend/index.html'),'utf8');
  const start=index.indexOf('<section class="jamOverlay"');
  await page.setContent(index.slice(start,index.indexOf('</section>',start)+10));
  await page.addStyleTag({path:path.join(root,'frontend/css/jam.css')});
  await page.evaluate(()=>document.addEventListener('alpine:init',()=>{
    Alpine.store('jam',{open:true,busy:false,roomsLoading:false,rooms:[{id:'first',hostName:'Host',memberCount:1,joinLocked:false}],session:null,error:'',appLink:()=>'',
      async join(){this.session={id:'first',isHost:true,hostName:'Host',devices:[],members:[{id:'one',name:'Host',isHost:true},{id:'two',name:'Guest'}]};},
      outputChoice:'',otherDevices:[],setJoinLocked(locked){this.session.joinLocked=locked;},removeMember(id){this.session.members=this.session.members.filter(p=>p.id!==id);},link:'',inviteBase:''});
  }));
  await page.addScriptTag({path:path.join(root,'frontend/vendor/alpine-3.14.1.min.js')});
  await page.getByRole('button',{name:/Host’s Jam.*Join Jam/}).click();
  await expect(page.getByRole('button',{name:/Lock joining/})).toBeVisible();
  await page.getByRole('button',{name:/Lock joining/}).click();
  await expect(page.getByRole('button',{name:/Lock joining/})).toHaveAttribute('aria-pressed','true');
  await page.getByRole('button',{name:'Remove Guest from Jam'}).click();
  await expect(page.getByRole('button',{name:'Remove Guest from Jam'})).toHaveCount(0);
  const box=await page.locator('.jamPanel').boundingBox();
  expect(box.width).toBeLessThanOrEqual(620);
});

test('starting Jam retains the visible player through every async setup stage',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,{solo:true,route:'nowplaying'});
 await page.evaluate(()=>{
   const j=stores.jam;window.beforeArt=document.querySelector('#pm3').shadowRoot.querySelector('.npart img');
   j.toggleMembership=async()=>{
     j.session={id:'new',hostName:'Host',isHost:true,members:[],devices:[],queue:[],currentId:'',playing:false};
     window.dispatchEvent(new Event('atrium:jam-changed'));
     await new Promise(resolve=>window.finishSetup=resolve);
     j.session.queue=j.ready;j.session.currentId='song-0';j.session.playing=true;
     window.dispatchEvent(new Event('atrium:jam-changed'));
   };
 });
 const art=page.locator('#pm3 .npart');const before=await art.boundingBox();
 await page.getByRole('button',{name:'Start Jam',exact:true}).click();
 await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-busy','true');
 for(let i=0;i<3;i++){
   await page.evaluate(()=>window.dispatchEvent(new Event('atrium:jam-changed')));
   await expect(page.locator('#pm3 .npti b')).toHaveText('Song 0');
   expect(await art.boundingBox()).toEqual(before);
   expect(await page.evaluate(()=>document.querySelector('#pm3').shadowRoot.querySelector('.npart img')===window.beforeArt)).toBe(true);
 }
 await page.evaluate(()=>window.finishSetup());
 await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-pressed','true');
 await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-busy','false');
 expect(await art.boundingBox()).toEqual(before);
});

test('ending Jam holds the player until the card dismissal begins',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page);
 await page.locator('#pm3 .mini .mt').click();
 await expect(page.locator('#pm3 .app:not(.txo)[data-r="nowplaying"]')).toBeVisible();
 await page.evaluate(()=>{
   stores.jam.leave=async()=>{stores.jam.session=null;stores.previewPlayer.active=false;window.dispatchEvent(new Event('atrium:jam-changed'));await new Promise(resolve=>window.finishLeave=resolve);};
 });
 await page.getByRole('button',{name:'End Jam',exact:true}).click();
 await expect(page.locator('#pm3 .np-jam-icon')).toHaveAttribute('aria-busy','true');
 await expect(page.locator('#pm3 .npti b')).toHaveText('Song 0');
 await expect(page.locator('#pm3 .nolyr')).toHaveCount(0);
 await page.evaluate(()=>window.finishLeave());
 await expect(page.locator('#pm3 .app:not(.txo)[data-r="fixture"]')).toBeVisible();
 await expect(page.locator('#pm3 .app.txo .npti b')).toHaveText('Song 0');
 expect(await page.locator('#pm3 .app.txo').evaluate(el=>el.getAnimations({subtree:true}).length)).toBeGreaterThan(0);
 await expect(page.locator('#pm3 .app.txo')).toHaveCount(0);
});

test('lock and unlock animate in place without a loading banner or row movement',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page);
 await page.evaluate(()=>{
   const j=stores.jam;j.session.joinLocked=false;
   j.setJoinLocked=async value=>{j.optionBusy='admissions';j.session.joinLocked=value;window.dispatchEvent(new Event('atrium:jam-changed'));await new Promise(resolve=>window.finishLock=()=>{j.optionBusy='';resolve();});};
   fixture.openSheet('jammenu');
 });
 const row=page.locator('#pm3 .jam-admissions');
 await row.scrollIntoViewIfNeeded();
 await page.locator('#pm3 .sheet').evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
 const before=await row.boundingBox();
 const knob=await page.locator('#pm3 .jam-admissions .sw i').elementHandle();
 for(const expected of ['true','false']){
   await row.click();
   await expect(row).toHaveAttribute('aria-busy','true');
   await expect(page.locator('#pm3 .jam-sheet-progress')).toHaveCount(0);
   expect(await row.boundingBox()).toEqual(before);
   expect(await page.locator('#pm3 .jam-admissions .sw i').evaluate((el,prior)=>el===prior,knob)).toBe(true);
   await expect(page.locator('#pm3 .jam-admissions .sw')).toHaveAttribute('aria-checked',expected);
   await page.evaluate(()=>window.finishLock());
   await expect(row).not.toHaveAttribute('aria-busy','true');
   expect(await row.boundingBox()).toEqual(before);
 }
});

test('invite disclosure stays open across Jam updates',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page);
 await page.evaluate(()=>fixture.openSheet('jammenu'));
 const details=page.locator('#pm3 .jam-share-details');
 await details.locator(':scope > summary').click();
 await expect(details).toHaveAttribute('open','');
 for(let i=0;i<3;i++)await page.evaluate(()=>window.dispatchEvent(new Event('atrium:jam-changed')));
 await expect(details).toHaveAttribute('open','');
 await details.locator(':scope > summary').click();
 await page.evaluate(()=>window.dispatchEvent(new Event('atrium:jam-changed')));
 await expect(details).not.toHaveAttribute('open','');
});

test('joining another Jam updates decoded cover art without replacing the visible image early',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,{route:'nowplaying'});
 let release;
 await page.route('http://atrium.test/new-jam-art.svg',route=>new Promise(resolve=>{release=async()=>{await route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><rect width="120" height="120" fill="royalblue"/></svg>'});resolve();};}));
 const image=page.locator('#pm3 .npart > img:not(.nphd)');const before=await image.getAttribute('src');
 await page.evaluate(()=>{window.coverBefore=document.querySelector('#pm3').shadowRoot.querySelector('.npart > img');stores.jam.session={...stores.jam.session,id:'second-jam',queue:stores.jam.session.queue.map((row,i)=>i===0?{...row,artwork:'http://atrium.test/new-jam-art.svg'}:row)};fixture.render(true);});
 await expect.poll(()=>!!release).toBe(true);
 await expect(image).toHaveAttribute('src',before);
 await release();
 await expect(image).toHaveAttribute('src','http://atrium.test/new-jam-art.svg');
 await expect.poll(()=>image.evaluate(el=>el.naturalWidth)).toBeGreaterThan(0);
});

test('mobile Jam highlights lyrics from the heard position rather than the shared command clock',async({page})=>{
 await page.setViewportSize({width:390,height:844});await mount(page,{route:'nowplaying'});
 await page.addScriptTag({path:path.join(root,'frontend/js/music-lyrics.js')});
 await page.evaluate(()=>{
   window.audibleTime=37;stores.jam.playerPosition=()=>window.audibleTime;stores.previewPlayer.lyricsOpen=true;
   API.musicLyrics=async()=>({status:'synced',lines:[{time:0,text:'First line'},{time:35,text:'Heard line'},{time:45,text:'Later line'}]});
   fixture.render(true);
 });
 await expect(page.getByRole('button',{name:'Heard line',exact:true})).toHaveAttribute('aria-current','true');
 await page.evaluate(()=>{window.audibleTime=46;});
 await expect(page.getByRole('button',{name:'Later line',exact:true})).toHaveAttribute('aria-current','true');
});
