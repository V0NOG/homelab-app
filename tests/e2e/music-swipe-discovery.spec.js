const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../..');

async function mount(page, jam = false) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('http://atrium.test/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.startsWith('/css/')) return route.fulfill({ body: fs.readFileSync(path.join(root, 'frontend', pathname)), contentType: 'text/css' });
    return route.fulfill({ body: '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>', contentType: 'text/html' });
  });
  await page.goto('http://atrium.test/');
  await page.addScriptTag({ path: path.join(root, 'frontend/js/phone/pm3-icons.js') });
  await page.addScriptTag({ path: path.join(root, 'frontend/js/api.js') });
  await page.evaluate(jam => {
    window.added = []; window.played = []; window.failJam = false;
    const player = { active: false, enqueue(song, position) { added.push({ song, position, destination: 'local' }); return true; }, play(song) { played.push(song); } };
    window.stores = { previewPlayer: player, app: { authed: true, user: { id: 'fixture' }, theme: 'dark', notifications: [] },
      jam: { session: jam ? { id: 'jam', hostName: 'Host', queue: [], members: [] } : null,
        async add(song) { if (window.failJam) throw Error('Jam unavailable'); added.push({ song, destination: 'jam' }); }, artwork: () => '' } };
    window.Alpine = { store: name => stores[name] };
    API.naviCoverUrl = () => ''; API.naviTrackStreamUrl = id => '/stream/' + id;
  }, jam);
  let source = fs.readFileSync(path.join(root, 'frontend/js/phone/pm3.js'), 'utf8');
  source = source.replace("  if (window.Alpine && window.Alpine.store && window.Alpine.store('app')) start();", '  if (false) start();');
  const end = source.lastIndexOf('})();');
  source = source.slice(0, end) + `
    LISTS.fixture = Array.from({length: 30}, (_, i) => ({id: 's' + i, title: 'Song ' + i, artist: 'Artist', album: 'Album'}));
    R.fixture = {title: 'Songs', tab: 'music', body: () => group(LISTS.fixture.map((s,i) => songRow(s,i,'fixture')), {cls:'flushl'})};
    window.fixture = { S, D, render, need, handleAct, show(route) { S.sheet = null; S.stacks.music = [{r:route,p:{},y:0}]; render(); },
      discover(sections) { D.disc = {status:'ok',t:Date.now(),v:{sections}}; return R.discover.body(); } };
    ensureHost(); S.on=true; S.plat='ios'; S.tab='music'; host.hidden=false; fixture.show('fixture');
  ` + source.slice(end);
  await page.addScriptTag({ content: source });
  await expect(page.locator('#pm3 .song-swipe').first()).toBeVisible();
}

async function touch(page, type, dx = 0, dy = 0, selector = '.song-swipe', multi = false) {
  return page.evaluate(({type,dx,dy,selector,multi}) => {
    const row = document.getElementById('pm3').shadowRoot.querySelector(selector);
    const r = row.getBoundingClientRect();
    const point = {identifier:1,target:row,clientX:r.x+110+dx,clientY:r.y+r.height/2+dy};
    const touches = type === 'touchend' || type === 'touchcancel' ? [] : [point];
    if (multi) touches.push({...point,identifier:2});
    const event = new Event(type, {bubbles:true,composed:true,cancelable:true});
    Object.defineProperty(event, 'touches', {value:touches});
    row.dispatchEvent(event);
    return event.defaultPrevented;
  }, {type,dx,dy,selector,multi});
}

test('left swipe uses the matching reveal then opens the compact playlist sheet and adds once', async ({page}, info) => {
  await mount(page);
  await page.evaluate(() => {
    fixture.D.naviPlaylists = {status:'ok',t:Date.now(),v:{items:[
      {id:'mine',name:'Favourites',songCount:4,is_owner:true},
      {id:'shared',name:'Someone else',songCount:5,is_owner:false},
    ]}};
    window.playlistAdds = [];
    API.naviPlaylistUpdate = async (id, body) => { playlistAdds.push({id,body}); return {}; };
  });
  const first = page.locator('#pm3 .song-swipe').first();
  await touch(page, 'touchstart'); await touch(page, 'touchmove', -95);
  await expect(first).toHaveClass(/swipe-playlist/);
  await expect(first.locator('.song-swipe-cue small')).toHaveText('Release');
  const width = await first.locator('.song-swipe-cue').evaluate(el => el.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(90);
  await touch(page, 'touchend', -95);
  await expect(page.locator('#pm3 .sht')).toHaveText('Add to a playlist');
  await expect(page.locator('#pm3 .sheet')).toHaveClass(/med/);
  await expect(page.getByText('Someone else', {exact:true})).toHaveCount(0);
  await page.screenshot({path:info.outputPath('playlist-picker.png')});
  await page.getByText('Favourites', {exact:true}).click();
  await expect.poll(() => page.evaluate(() => playlistAdds)).toEqual([{id:'mine',body:{add_track_ids:['s0']}}]);
  expect(await page.evaluate(() => added.length)).toBe(0);
  await expect(page.locator('#pm3 .sht')).toHaveCount(0);
});

test('short, reversed and cancelled left swipes do not open the playlist picker', async ({page}) => {
  await mount(page);
  for (const mode of ['short','reverse','cancel']) {
    await touch(page,'touchstart'); await touch(page,'touchmove',mode === 'short' ? -40 : -90);
    if (mode === 'reverse') await touch(page,'touchmove',20);
    await touch(page,mode === 'cancel' ? 'touchcancel' : 'touchend',-90);
    await expect(page.locator('#pm3 .song-swipe-cue')).toHaveCount(0);
    await expect(page.locator('#pm3 .sht')).toHaveCount(0);
  }
  expect(await page.evaluate(() => added.length)).toBe(0);
});

test('creating a playlist from the swipe sheet retains and adds the selected song', async ({page}) => {
  await mount(page);
  await page.evaluate(() => {
    fixture.D.naviPlaylists = {status:'ok',t:Date.now(),v:{items:[]}};
    window.playlistAdds = []; window.created = [];
    API.naviPlaylistCreate = async name => { created.push(name); return {item:{id:'new-list'}}; };
    API.naviPlaylistUpdate = async (id, body) => { playlistAdds.push({id,body}); return {}; };
  });
  await touch(page,'touchstart'); await touch(page,'touchmove',-90); await touch(page,'touchend',-90);
  await page.getByText('New playlist', {exact:true}).click();
  await page.locator('#pm3 input[data-k="plname"]').fill('Road trip');
  await page.getByRole('button', {name:'Create',exact:true}).click();
  await expect.poll(() => page.evaluate(() => playlistAdds)).toEqual([{id:'new-list',body:{add_track_ids:['s0']}}]);
  expect(await page.evaluate(() => created)).toEqual(['Road trip']);
});

test('focused mobile Search retains decoded artwork and the keyboard across data redraws', async ({page}) => {
  await mount(page);
  await page.evaluate(() => {
    const art = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>');
    const set = (k,v) => fixture.D[k] = {status:'ok',t:Date.now(),v};
    API.naviCoverUrl = () => art;
    set('watchHome',{rows:[{items:[{id:'movie',type:'movie',backdrop:art},{id:'tv',type:'series',backdrop:art}]}]});
    set('naviAlbums',{items:[{id:'album',coverArt:'cover'}]});
    set('books',{items:[{title:'Book',coverUrl:art}]}); set('audio',{items:[{title:'Audio',coverUrl:art}]}); set('manga',{items:[]});
    fixture.S.tab = 'search'; fixture.S.stacks.search = [{r:'search',p:{},y:0}]; fixture.render();
    const shadow = document.getElementById('pm3').shadowRoot;
    window.searchImages = [...shadow.querySelectorAll('.tla')];
    window.searchInput = shadow.querySelector('[data-search]'); searchInput.focus();
  });
  await expect.poll(() => page.evaluate(() => searchImages.every(img => img.complete && img.naturalWidth > 0))).toBe(true);
  const before = await page.evaluate(() => searchImages.length);
  expect(before).toBeGreaterThan(2);
  await page.evaluate(() => { for(let i=0;i<5;i++) fixture.render(true); });
  expect(await page.evaluate(() => {
    const shadow = document.getElementById('pm3').shadowRoot;
    return shadow.activeElement === searchInput && searchImages.every((img,i) => img === shadow.querySelectorAll('.tla')[i] && img.complete);
  })).toBe(true);
});

test('right swipe animates and queues once; cancelled/vertical/short gestures do not queue', async ({page}, info) => {
  await mount(page);
  const first = page.locator('#pm3 .song-swipe').first();
  await touch(page,'touchstart');
  expect(await touch(page,'touchmove',88)).toBe(true);
  await expect(first).toHaveClass(/swipe-ready/);
  await expect(first.locator('.song-swipe-cue')).toHaveCSS('opacity','1');
  await page.screenshot({path:info.outputPath('swipe-to-queue.png')});
  await touch(page,'touchend');
  await touch(page,'touchend');
  await first.dispatchEvent('click'); // immediate compatibility click must not play the song
  expect(await page.evaluate(() => added.map(x=>[x.song.id,x.destination,x.position]))).toEqual([['s0','local','end']]);
  expect(await page.evaluate(() => played)).toEqual([]);
  await expect(first).not.toHaveClass(/is-swiping/);
  for (const [dx,dy,end] of [[35,0,'touchend'],[90,0,'touchcancel'],[2,75,'touchend'],[-90,0,'touchend']]) {
    await touch(page,'touchstart'); await touch(page,'touchmove',dx,dy); await touch(page,end);
  }
  await touch(page,'touchstart'); await touch(page,'touchmove',90,0,'.song-swipe',true); await touch(page,'touchend');
  expect(await page.evaluate(() => added.length)).toBe(1);
  // More/download controls never start a row gesture.
  await touch(page,'touchstart',0,0,'.song-swipe button');
  await touch(page,'touchmove',90,0,'.song-swipe button');
  await touch(page,'touchend',0,0,'.song-swipe button');
  expect(await page.evaluate(() => added.length)).toBe(1);
});

test('swipe sends a song to Jam and reports failure without touching local playback', async ({page}) => {
  await mount(page,true);
  await touch(page,'touchstart'); await touch(page,'touchmove',90); await touch(page,'touchend');
  await expect.poll(() => page.evaluate(() => added.length)).toBe(1);
  expect(await page.evaluate(() => added[0])).toMatchObject({destination:'jam',song:{title:'Song 0',artist:'Artist',trackId:'s0',ownLibrary:true}});
  await expect(page.locator('#pm3')).toContainText('Added to Jam queue');
  await page.evaluate(() => { failJam=true; });
  await touch(page,'touchstart'); await touch(page,'touchmove',90); await touch(page,'touchend');
  await expect(page.locator('#pm3')).toContainText('Jam unavailable');
  expect(await page.evaluate(() => added.length)).toBe(1);
  expect(await page.evaluate(() => played)).toEqual([]);
});

test('phone Discover excludes library sections, owned and newly imported tracks', async ({page}) => {
  await mount(page);
  await page.evaluate(() => {
    const track = (name,extra={}) => ({id:name,title:name,artist:'Artist',...extra});
    const sections = [ {group:'library',title:'Recommended for You',items:[track('Owned favourite')]},
      {group:'discover',title:'Recommended for you',items:[track('New song',{libraryStatus:'missing'}),track('Owned',{libraryStatus:'in_library'}),track('Just imported',{libraryStatus:'missing',queueStatus:{status:'IMPORTED'}})]} ];
    fixture.D.disc = {status:'ok',v:{sections},t:Date.now()};
    fixture.show('discover');
  });
  await expect(page.locator('#pm3 .gl .r1')).toHaveText(['New song']);
  await expect(page.locator('#pm3')).not.toContainText('Owned favourite');
  await expect(page.locator('#pm3')).not.toContainText('Just imported');
});


test('native touch scrolling stays vertical and right swipe adds to the queue', async ({page, browserName}) => {
  test.skip(browserName !== 'chromium', 'Chromium exposes native touch input through CDP');
  await mount(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', {type, touchPoints:type === 'touchEnd' ? [] : [{x,y}]});
  const row = page.locator('#pm3 .song-swipe').nth(4);
  let r = await row.boundingBox();
  await touch('touchStart',r.x+115,r.y+25);
  for(let i=1;i<=6;i++) await touch('touchMove',r.x+115,r.y+25-i*18);
  await touch('touchEnd');
  await expect.poll(()=>page.locator('#pm3 .scroll').evaluate(n=>n.scrollTop)).toBeGreaterThan(30);
  expect(await page.evaluate(()=>added.length)).toBe(0);
  await page.locator('#pm3 .scroll').evaluate(n=>n.scrollTop=0);
  r = await page.locator('#pm3 .song-swipe').first().boundingBox();
  await touch('touchStart',r.x+115,r.y+25);
  for(let i=1;i<=6;i++) await touch('touchMove',r.x+115+i*15,r.y+25);
  await touch('touchEnd');
  await expect.poll(()=>page.evaluate(()=>added.length)).toBe(1);
  expect(await page.evaluate(()=>played.length)).toBe(0);
});


test('swipe reveal follows the full drag, pops at threshold and settles after success', async ({page}, info) => {
  await mount(page);
  const row = page.locator('#pm3 .song-swipe').first();
  const cue = row.locator('.song-swipe-cue');
  await touch(page,'touchstart');
  await touch(page,'touchmove',38);
  await expect(cue).toHaveCSS('width','38px');
  await expect(cue).toContainText('Queue');
  const before = await row.locator('.song-swipe-symbol').evaluate(n=>getComputedStyle(n).transform);
  await touch(page,'touchmove',90);
  await expect(cue).toHaveCSS('width','90px');
  await expect(cue).toContainText('Release');
  await expect.poll(()=>row.locator('.song-swipe-symbol').evaluate(n=>getComputedStyle(n).transform)).not.toBe(before);
  await touch(page,'touchmove',250);
  await expect(cue).toHaveCSS('width','250px');
  await expect(row.locator('.rt')).toHaveCSS('transform','matrix(1, 0, 0, 1, 250, 0)');
  await page.screenshot({path:info.outputPath('full-swipe.png')});
  await touch(page,'touchend');
  await expect(row).toHaveClass(/swipe-added/);
  await expect(cue).toContainText('Added');
  await expect(row.locator('.song-swipe-symbol')).toHaveCSS('animation-name','song-queued');
  await expect(cue).toHaveCount(0);
  await expect(row.locator('.rt')).toHaveCSS('transform','matrix(1, 0, 0, 1, 0, 0)');
  expect(await page.evaluate(()=>added.length)).toBe(1);
});

test('threshold reversal cancels and reduced motion skips the spring', async ({page}) => {
  await mount(page);
  const row = page.locator('#pm3 .song-swipe').first();
  await touch(page,'touchstart'); await touch(page,'touchmove',230); await touch(page,'touchmove',30);
  await expect(row).not.toHaveClass(/swipe-ready/);
  await touch(page,'touchend');
  await expect(row.locator('.song-swipe-cue')).toHaveCount(0);
  expect(await page.evaluate(()=>added.length)).toBe(0);
  await page.emulateMedia({reducedMotion:'reduce'});
  await touch(page,'touchstart'); await touch(page,'touchmove',220);
  await expect(row.locator('.song-swipe-symbol')).toHaveCSS('transition-duration','0s');
  await touch(page,'touchend');
  await expect(row.locator('.song-swipe-cue')).toHaveCount(0);
  expect(await page.evaluate(()=>added.length)).toBe(1);
});


test('mobile shows the personal song shelf and discards responses from the previous account', async ({page}) => {
  await mount(page);
  await page.evaluate(() => {
    window.owner='alice'; API.cacheIdentity=()=>owner;
    const track=(title)=>({id:title,type:'track',title,artist:'Artist',libraryStatus:'missing'});
    const payload={sections:[
      {key:'personal_discovery',group:'discover',title:'Recommended for you',subtitle:'Based on your listening',items:[track('Alice pick')]},
      {key:'extra',group:'discover',title:'More music',items:[track('Other shelf')]}
    ]};
    fixture.D.disc={status:'ok',t:Date.now(),v:payload}; fixture.show('discover');
    API.musicRecommendationsRefresh=()=>new Promise(resolve=>window.releaseOld=resolve);
    fixture.handleAct('disrefresh',{});
  });
  await page.evaluate(() => {
    owner='bob';
    fixture.D.disc={status:'ok',t:Date.now(),v:{sections:[{key:'personal_discovery',group:'discover',title:'Recommended for you',items:[{id:'bob',type:'track',title:'Bob pick',artist:'Artist'}]}]}};
    fixture.render(true);
    releaseOld({sections:[{key:'personal_discovery',group:'discover',title:'Recommended for you',items:[{id:'alice',title:'Alice late reply',artist:'Artist'}]}]});
  });
  await expect(page.locator('#pm3 .gl .r1')).toHaveText(['Bob pick']);
  // The same protection applies to the initial load, including account-reset data.
  await page.evaluate(async () => {
    owner='alice'; delete fixture.D.disc;
    const pending=fixture.need('disc',()=>new Promise(resolve=>window.releaseInitial=resolve)).p;
    await Promise.resolve();
    owner='bob'; fixture.D.disc={status:'ok',t:Date.now(),v:{sections:[]}};
    releaseInitial({sections:[{items:[{title:'Alice initial reply'}]}]});
    await pending;
    if (fixture.D.disc.v.sections.length) throw Error('Old account response replaced new account');
  });
});
