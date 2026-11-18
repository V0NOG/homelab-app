const {test,expect,chromium,webkit}=require('@playwright/test');const fs=require('node:fs');const path=require('node:path');const root=path.resolve(__dirname,'../..');
const image=color=>`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="${color}"/></svg>`;
for(const browserName of ['chromium','webkit'])
for(const width of [900,1440])test(`${browserName} Music ${width}: Home and Navidrome song rows replace embedded art with decoded catalogue covers`,async({},info)=>{
 const browser=await(browserName==='webkit'?webkit.launch():chromium.launch());const page=await browser.newPage();try{
 await page.setViewportSize({width,height:900});let fetches=0;const albums=[];
 await page.route('http://art.test/**',async route=>{const req=route.request(),url=new URL(req.url());
  if(url.pathname==='/api/v1/navidrome/cover/_hd'){
   expect(url.searchParams.get('size')).toBe('small');expect(url.searchParams.get('artist')).toBe('Test Artist');
   if(req.resourceType()==='fetch'){fetches++;albums.push(url.searchParams.get('album'));if(fetches===1)return route.fulfill({status:202,headers:{'X-PiMedia-Art-Pending':'1','Cache-Control':'no-store'},body:''});}
   return route.fulfill({contentType:'image/svg+xml',headers:{'Cache-Control':'private, max-age=3600'},body:image('blue')});
  }
  if(url.pathname.startsWith('/api/v1/navidrome/cover/'))return route.fulfill({contentType:'image/svg+xml',body:image('red')});
  return route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'});
 });
 await page.goto('http://art.test/');const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const html=fs.readFileSync(path.join(root,'frontend/index.html'),'utf8');const h=html.indexOf('<div class="musicDesktopV2AlbumGrid pmMusicStrip"');const home=html.slice(h,html.indexOf('</div>',h)+6);
 const l=html.indexOf('<div class="musicDesktopV2Tracks" x-show="desktopLibraryMode===\'songs\'">');const list=html.slice(l,html.indexOf('</div>',l)+6);
 expect(home).toContain('observeMusicArtwork');expect(list).toContain('observeMusicArtwork');
 await page.setContent(`<main x-data="musicCinemaView()" x-init="libraryItems=fixtures;recSections=[{key:'test',group:'discover',items:[{...fixtures[0],id:'recommendation',title:'New Test Song',source:'catalogue',track:{name:'New Test Song'}}]}];window.artView=$data"><section id="home">${home}</section><section id="songs">${list}</section></main>`);
 await page.addStyleTag({content:'.musicDesktopV2AlbumGrid{display:flex;gap:12px}.musicDesktopV2AlbumGrid button{width:140px}.musicDesktopV2AlbumGrid button>span{display:block;width:100px;height:100px;background-size:cover}.musicDesktopV2Tracks>button{display:flex;align-items:center;gap:12px;width:100%;height:64px}.musicDesktopV2Tracks>button>span{display:block;flex:none;width:44px;height:44px;background-size:cover}[x-cloak]{display:none!important}'});
 await page.evaluate(()=>{window.fmtDuration=seconds=>Math.floor(seconds/60)+':00';localStorage.setItem('hl_token','fixture');localStorage.setItem('hl_user_snapshot',JSON.stringify({username:'fixture'}));localStorage.setItem('pimedia_music_artwork_fallback_v2:fixture',JSON.stringify({'album:test artist|album':'/api/v1/navidrome/cover/old?r=2'}));window.fixtures=Array.from({length:80},(_,i)=>({id:'song-'+i,title:'Test Song '+i,artist:'Test Artist',album:i<3?'Album':'Album '+i,coverArt:'old-'+i,source:'navidrome',type:'track',duration:180,libraryStatus:'missing'}));document.addEventListener('alpine:init',()=>{Alpine.store('app',{offlineMode:false,user:{username:'fixture'}});Alpine.store('jam',{});});});
 await page.addScriptTag({path:path.join(root,'frontend/js/api.js')});await page.addScriptTag({path:path.join(root,'frontend/js/views/music-cinema.js')});await page.addScriptTag({path:path.join(root,'frontend/vendor/alpine-3.14.1.min.js')});
 const cover=page.locator('#home button>span').first();await expect(cover).toBeVisible().catch(async error=>{console.log(errors);console.log(await page.evaluate(()=>({sections:artView.recSections,items:artView.recommendationItems().length})));throw error;});
 await expect.poll(()=>cover.evaluate(el=>getComputedStyle(el).backgroundImage),{timeout:15000}).toContain('/cover/_hd?');
 await expect.poll(()=>page.locator('#songs button>span').first().evaluate(el=>getComputedStyle(el).backgroundImage),{timeout:15000}).toContain('/cover/_hd?');
 const pixel=await cover.evaluate(async el=>{const url=getComputedStyle(el).backgroundImage.match(/url\("?([^"\)]+)/)[1],img=new Image();img.src=url;await img.decode();const canvas=document.createElement('canvas');canvas.width=canvas.height=1;const c=canvas.getContext('2d');c.drawImage(img,0,0,1,1);return [...c.getImageData(0,0,1,1).data];});expect(pixel).toEqual([0,0,255,255]);
 expect(albums).not.toContain('Album 59');expect(fetches).toBeLessThan(30);
 expect(await page.evaluate(()=>artView.musicArtworkFallbackCacheKey())).toContain('_v3:');expect(errors).toEqual([]);
 await page.screenshot({path:info.outputPath('catalogue-covers-'+width+'.png')});
 }finally{await browser.close();}
});
