const {test,expect,chromium,webkit}=require('@playwright/test');
const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'../..');
function tone(){const samples=8000*12,b=Buffer.alloc(44+samples*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(samples*2,40);for(let i=0;i<samples;i++)b.writeInt16LE(Math.round(8000*Math.sin(i*440*2*Math.PI/8000)),44+i*2);return b;}
for (const engine of ['chromium','webkit']) test(`${engine}: real media starts after guest gesture preparation and remote output handoff`,async()=>{
 const browser=await (engine === 'webkit' ? webkit.launch() : chromium.launch({args:['--autoplay-policy=user-gesture-required']}));
 try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('http://audio.test/**',route=>route.fulfill(route.request().url().includes('/stream/')?{body:tone(),contentType:'audio/wav'}:{body:'<!doctype html><body></body>',contentType:'text/html'}));
 await page.goto('http://audio.test/');
 const app=fs.readFileSync(path.join(root,'frontend/js/app.js'),'utf8');
 const player=app.slice(app.indexOf('  const isApplePhoneMedia ='),app.indexOf('  // Now Playing —'));
 const index=fs.readFileSync(path.join(root,'frontend/index.html'),'utf8');const start=index.indexOf('<audio class="musicPreviewAudioHidden" data-pm-global-audio');const audio=index.slice(start,index.indexOf('</audio>',start)+8);
 await page.setContent('<div x-data><button id="prepare">Join Jam</button>'+audio+'</div>');
 await page.addScriptTag({content:`window.pmMediaArtwork=()=>[];window.API={jamCoverUrl:()=>'',jamStreamUrl:(id,entry)=>'/stream/'+entry,cacheIdentity:()=>'',refreshStreamCookies(){},musicRecommendationListening:async()=>{},jamListenerState:async(id,device,report)=>{window.lastReport=report;return{session:structuredClone(Alpine.store('jam').session)}}};document.addEventListener('alpine:init',()=>{const Alpine=window.Alpine;Alpine.store('app',{authed:true,user:{id:'guest'}});Alpine.store('nowPlaying',{});${player}});`});
 await page.addScriptTag({path:path.join(root,'frontend/js/jam.js')});
 await page.addScriptTag({path:path.join(root,'frontend/vendor/alpine-3.14.1.min.js')});
 await page.evaluate(()=>{const jam=Alpine.store('jam');jam.deviceId='b'.repeat(32);document.querySelector('#prepare').onclick=()=>jam._primeOutput();});
 await page.click('#prepare');
 await expect.poll(()=>page.evaluate(()=>Alpine.store('jam')._audioPrimed)).toBe(true);
 await page.evaluate(()=>{const jam=Alpine.store('jam');jam._set({id:'room',revision:1,queue:[{id:'one',title:'Song',artist:'Artist',status:'ready',duration:12}],members:[],currentId:'one',playing:true,position:2,updatedAt:Date.now()/1000,serverNow:Date.now()/1000,devices:[{id:'a'.repeat(32),state:'playing'}],activeOutputIds:['a'.repeat(32)],outputDeviceId:'a'.repeat(32),outputRevision:1});jam._set({...jam.session,revision:2,outputDeviceId:'b'.repeat(32),activeOutputIds:['b'.repeat(32)],devices:[{id:'b'.repeat(32),state:'connecting'}],outputRevision:2});jam._sync();});
 await expect.poll(()=>page.evaluate(()=>({playing:Alpine.store('previewPlayer').playing,paused:document.querySelector('audio').paused,muted:document.querySelector('audio').muted}))).toEqual({playing:true,paused:false,muted:false});
 await expect.poll(()=>page.evaluate(()=>document.querySelector('audio').currentTime)).toBeGreaterThan(2.2);
 await page.evaluate(()=>Alpine.store('jam')._reportPlayback());
 await expect.poll(()=>page.evaluate(()=>lastReport.state)).toBe('playing');
 if(engine === 'chromium') {
 // Analyser reads the real decoded audio stream, not a mocked play() flag.
 await page.evaluate(()=>{const audio=document.querySelector('audio');const ctx=new AudioContext();const stream=audio.captureStream();window.analyser=ctx.createAnalyser();ctx.createMediaStreamSource(stream).connect(analyser);document.querySelector('#prepare').onclick=()=>ctx.resume();});
 await page.click('#prepare');
 await expect.poll(()=>page.evaluate(()=>{const values=new Float32Array(analyser.fftSize);analyser.getFloatTimeDomainData(values);return Math.max(...values.map(Math.abs));})).toBeGreaterThan(.05);
 }
 const before=await page.evaluate(()=>document.querySelector('audio').currentTime);
 await page.evaluate(()=>{const j=Alpine.store('jam');j._set({...j.session,revision:3,queue:[...j.session.queue,{id:'two',title:'Next',artist:'Artist',status:'ready'}]});j._sync();});
 expect(await page.evaluate(()=>document.querySelector('audio').currentTime)).toBeGreaterThanOrEqual(before);
 await page.evaluate(()=>{const j=Alpine.store('jam');j._set({...j.session,revision:4,outputDeviceId:'a'.repeat(32),activeOutputIds:['a'.repeat(32)]});j._sync();});
 await expect.poll(()=>page.evaluate(()=>document.querySelector('audio').paused)).toBe(true);
 expect(errors).toEqual([]);
 }finally{await browser.close();}
});

for (const engine of ['chromium','webkit']) test(`${engine}: Jam crossfade overlaps real decoded audio and fades the incoming song`,async()=>{
 const browser=await(engine==='webkit'?webkit.launch():chromium.launch());
 try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 function longTone(frequency){const seconds=40,samples=8000*seconds,b=Buffer.alloc(44+samples*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(samples*2,40);for(let i=0;i<samples;i++)b.writeInt16LE(Math.round(8000*Math.sin(i*frequency*2*Math.PI/8000)),44+i*2);return b;}
 await page.route('http://audio.test/**',route=>{if(!route.request().url().includes('/stream/'))return route.fulfill({body:'<!doctype html><body></body>',contentType:'text/html'});const b=longTone(route.request().url().includes('two')?880:440),range=route.request().headers().range?.match(/bytes=(\d+)-(\d*)/);const from=Number(range?.[1]||0),to=Math.min(b.length-1,range?.[2]?Number(range[2]):b.length-1);return route.fulfill({body:b.subarray(from,to+1),status:range?206:200,contentType:'audio/wav',headers:{'accept-ranges':'bytes',...(range?{'content-range':`bytes ${from}-${to}/${b.length}`}:{})}});});
 await page.goto('http://audio.test/');
 const app=fs.readFileSync(path.join(root,'frontend/js/app.js'),'utf8');const player=app.slice(app.indexOf('  const isApplePhoneMedia ='),app.indexOf('  // Now Playing —'));
 const index=fs.readFileSync(path.join(root,'frontend/index.html'),'utf8');const start=index.indexOf('<audio class="musicPreviewAudioHidden" data-pm-global-audio');const audio=index.slice(start,index.indexOf('</audio>',start)+8);
 await page.setContent('<div x-data><button id="prepare">Play</button>'+audio+'</div>');
 await page.addScriptTag({content:`window.pmMediaArtwork=()=>[];window.API={jamCoverUrl:()=>'',jamStreamUrl:(id,entry)=>'/stream/'+entry,cacheIdentity:()=>'',refreshStreamCookies(){},musicRecommendationListening:async()=>{},jamAdvance:async()=>{const j=Alpine.store('jam');const remaining=40-Alpine.store('previewPlayer')._audioEl.currentTime;return{session:{...j.session,revision:2,currentId:'two',position:0,updatedAt:Date.now()/1000,serverNow:Date.now()/1000,transition:{fromId:'one',seconds:remaining}}}}};document.addEventListener('alpine:init',()=>{const Alpine=window.Alpine;Alpine.store('app',{authed:true,user:{id:'guest'}});Alpine.store('nowPlaying',{});${player};window.xf=pmXf;});`});
 await page.addScriptTag({path:path.join(root,'frontend/js/jam.js')});await page.addScriptTag({path:path.join(root,'frontend/vendor/alpine-3.14.1.min.js')});
 await page.evaluate(()=>{const j=Alpine.store('jam');j.deviceId='b'.repeat(32);document.querySelector('#prepare').onclick=()=>{j._primeOutput();j._set({id:'room',revision:1,queue:['one','two'].map(id=>({id,title:id,artist:'Artist',status:'ready',duration:40})),members:[],currentId:'one',crossfade:true,playing:true,position:31,updatedAt:Date.now()/1000,serverNow:Date.now()/1000,devices:[{id:'b'.repeat(32)}],activeOutputIds:['b'.repeat(32)],outputDeviceId:'b'.repeat(32)});j._sync();window.syncTimer=setInterval(()=>j._sync(),100);};});
 await page.click('#prepare');
 await expect.poll(()=>page.evaluate(()=>Alpine.store('previewPlayer').playing)).toBe(true);
 await expect.poll(()=>page.evaluate(()=>!!xf.buf?.buffer || xf.buf?.good >= 2),{timeout:8000}).toBe(true).catch(async e=>{console.log(await page.evaluate(()=>({time:document.querySelector('audio').currentTime,duration:document.querySelector('audio').duration,ctx:xf.ctx?.state,good:xf.buf?.good,elTime:xf.el?.currentTime,elPaused:xf.el?.paused,status:Alpine.store('previewPlayer').crossfadeStatus,errors:Alpine.store('previewPlayer').error})));throw e;});
 await expect.poll(()=>page.evaluate(()=>Alpine.store('previewPlayer').openKey),{timeout:10000}).toBe('jam:two').catch(async e=>{console.log(await page.evaluate(()=>({time:document.querySelector('audio').currentTime,duration:document.querySelector('audio').duration,expected:Alpine.store('jam')._position(Alpine.store('jam').session),good:xf.buf?.good,key:Alpine.store('previewPlayer').openKey,playing:Alpine.store('previewPlayer').playing,skip:Alpine.store('previewPlayer')._xfSkipKey,seekSkip:Alpine.store('previewPlayer')._xfSeekEndKey,status:Alpine.store('previewPlayer').crossfadeStatus,ctx:xf.ctx?.state,tail:!!xf.tail,session:Alpine.store('jam').session.currentId,transition:Alpine.store('jam').session.transition,errors:Alpine.store('previewPlayer').error})));throw e;});
 const overlap=await page.evaluate(()=>({tail:!!xf.tail,gain:xf.tail?.gain.gain.value,volume:document.querySelector('audio').volume,fade:Alpine.store('previewPlayer')._xfFadeIn,status:Alpine.store('previewPlayer').crossfadeStatus}));
 expect(overlap.tail).toBe(true);expect(overlap.fade).toBe(true);expect(overlap.volume).toBeLessThan(.7);
 await expect.poll(()=>page.evaluate(()=>document.querySelector('audio').currentTime)).toBeGreaterThan(1);
 await page.waitForTimeout(1200);
 const later=await page.evaluate(()=>({gain:xf.tail?.gain.gain.value||0,volume:document.querySelector('audio').volume}));
 expect(later.gain).toBeLessThan(overlap.gain);expect(later.volume).toBeGreaterThan(overlap.volume);
 expect(errors).toEqual([]);
 }finally{await browser.close();}
});
