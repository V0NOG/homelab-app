const {test,expect}=require('@playwright/test');
const show={id:'123',title:'The Curious Hours',author:'Atrium Studio',artwork:'https://fixture.example/art.jpg'};
const episode={id:'a'.repeat(32),title:'The quiet art of paying attention: a conversation about everyday discoveries',published:'Tue, 17 Nov 2026 10:00:00 GMT',duration:'00:42:15',artwork:show.artwork};
const notes='A little curiosity can change the way we see an ordinary day.\n\nIn this episode, we explore the small discoveries hiding in familiar places.\n\n• Making time to notice\n\n• Finding a slower rhythm\n\nThanks for listening.';
function audio(){ const b=Buffer.alloc(44+8000*2*30);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(b.length-44,40);return b;}
async function mount(page,width){
 await page.setViewportSize({width,height:950});
 const errors=[],requests=[];page.on('pageerror',e=>errors.push(e.message));
 let library={following:{},saved:{},favorites:{}};
 await page.route('**/api/v1/music/podcasts**',async route=>{
  const url=new URL(route.request().url()),p=url.pathname;requests.push(p);
  if(p.endsWith('/artwork'))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600"><rect width="600" height="600" fill="#304d48"/><circle cx="300" cy="280" r="150" fill="#e8d8b1"/><text x="300" y="505" text-anchor="middle" fill="#e8d8b1" font-size="44" font-family="sans-serif">CURIOUS HOURS</text></svg>'});
  if(p.endsWith('/stream'))return route.fulfill({contentType:'audio/wav',body:audio()});
  if(p.includes('/library/')){const collection=p.split('/').at(-2),id='123:'+episode.id;if(url.searchParams.get('enabled')==='true')library[collection][id]={show,episode:{...episode,description:notes}};else delete library[collection][id];return route.fulfill({json:library});}
  if(p.endsWith('/library'))return route.fulfill({json:library});
  if(p.includes('/episodes/')){await new Promise(r=>setTimeout(r,200));return route.fulfill({json:{show,episode:{...episode,id:p.split('/').at(-1),title:p.endsWith(episode.id)?episode.title:'Another episode',description:notes}}});}
  if(p.endsWith('/123'))return route.fulfill({json:{show,episodes:[episode,{...episode,id:'b'.repeat(32),title:'Another episode'}],next_offset:null}});
  return route.fulfill({json:{items:[show]}});
 });
 await page.route('https://**',route=>route.abort());
 await page.goto('/');
 await expect(page.locator('html')).not.toHaveAttribute('data-restoring-session');
 if(width<700){await page.evaluate(()=>{PiMediaPhone.tab('music');PiMediaPhone.open('podcasts');});await page.locator('#pm3 .ac').filter({hasText:show.title}).click();}
 else {await page.evaluate(()=>Alpine.store('app').showTab('music_cinema'));await expect(page.locator('.musicDesktopV2')).toBeVisible();await page.evaluate(()=>Alpine.$data(document.querySelector('.musicCinemaPage')).setSection('podcasts'));await page.locator('.podcastCoverGrid button').filter({hasText:show.title}).click();}
 return {errors,requests};
}
for(const width of [390,900,1100,1440])test(`episode detail ${width}: notes, actions and return to the same list`,async({page},info)=>{
 const{errors,requests}=await mount(page,width),mobile=width<700;
 expect(requests.filter(p=>/episodes\/[a-f0-9]+$/.test(p))).toHaveLength(0);
 const title=mobile?page.locator('#pm3 .row').filter({hasText:episode.title}).locator('.r1'):page.locator('.podcastTrackPlay:visible').filter({hasText:episode.title});
 await title.click();
 const detail=page.locator(mobile?'#pm3 .podcast-detail':'.podcastEpisodeDetail');
 await expect(detail.getByRole('heading',{level:1})).toHaveText(episode.title);
 await expect(detail).toContainText('Making time to notice');
 await expect(detail).toContainText('42 min');
 await detail.getByRole('button',{name:'Save episode',exact:true}).click();
 await expect(detail.getByRole('button',{name:'Saved',exact:true})).toHaveAttribute('aria-pressed','true');
 await detail.getByRole('button',{name:'Play episode',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>Alpine.store('previewPlayer').playing)).toBe(true);
 await expect(detail.getByRole('button',{name:'Pause episode',exact:true})).toBeVisible();
 await page.screenshot({path:info.outputPath(`episode-${width}.png`)});
 expect(await detail.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 if(mobile)await page.evaluate(()=>PiMediaPhone.back());else await detail.getByRole('button',{name:'Back to episodes'}).click();
 await expect(title).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>Alpine.store('previewPlayer').playing)).toBe(true);
 // Browser Back/Forward on desktop restores the detail as a navigation step.
 if(!mobile){await page.goForward();await expect(detail).toBeVisible();}
 expect(errors).toEqual([]);
});

test('downloaded episode retains notes offline and account reset clears the detail',async({page,browserName,baseURL})=>{
 // WebKit's ephemeral automation profile cannot store Blobs in IndexedDB.
 // Exercise a persistent profile, matching the installed app/browser storage.
 let persistent,profile;
 if(browserName==='webkit'){
  profile=require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'atrium-podcast-storage-'));
  persistent=await require('@playwright/test').webkit.launchPersistentContext(profile,{baseURL});
  page=await persistent.newPage();
 }
 try {
 const{errors}=await mount(page,900);
 await page.locator('.podcastTrackPlay:visible').filter({hasText:episode.title}).click();
 const detail=page.locator('.podcastEpisodeDetail');await expect(detail).toContainText('Making time to notice');
 await detail.getByRole('button',{name:'Download episode',exact:true}).click();
 await expect(detail.getByRole('button',{name:'Remove download',exact:true})).toBeVisible({timeout:15000});
 await page.evaluate(()=>{Alpine.store('app').offlineMode=true;});
 await page.locator('.podcastTrackPlay:visible').filter({hasText:episode.title}).click();
 await expect(detail).toContainText('Making time to notice');
 await expect(detail.getByRole('button',{name:'Save episode',exact:true})).toBeHidden();
 await page.evaluate(()=>Alpine.$data(document.querySelector('.musicCinemaPage')).podcast.resetAccount());
 await expect(detail).toHaveCount(0);expect(errors).toEqual([]);
 } finally {if(persistent)await persistent.close();if(profile)require('node:fs').rmSync(profile,{recursive:true,force:true});}
});

test('show-note failure retries without blocking playback and another episode replaces the detail',async({page})=>{
 await mount(page,1100);
 let attempts=0;
 await page.route('**/podcasts/123/episodes/'+episode.id,route=>{
  if(++attempts===1)return route.fulfill({status:502,json:{detail:'Feed temporarily unavailable'}});
  return route.fulfill({json:{show,episode:{...episode,description:notes}}});
 });
 await page.locator('.podcastTrackPlay:visible').filter({hasText:episode.title}).click();
 const detail=page.locator('.podcastEpisodeDetail');
 await expect(detail.getByRole('alert')).toContainText('Feed temporarily unavailable');
 await expect(detail.getByRole('button',{name:'Play episode',exact:true})).toBeEnabled();
 await detail.getByRole('button',{name:'Try again'}).click();
 await expect(detail).toContainText('Making time to notice');
 await detail.getByRole('button',{name:'Back to episodes'}).click();
 await page.locator('.podcastTrackPlay:visible').filter({hasText:'Another episode'}).click();
 await expect(detail.getByRole('heading',{level:1})).toHaveText('Another episode');
});
