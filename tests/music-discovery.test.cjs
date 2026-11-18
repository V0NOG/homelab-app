const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function setup() {
  const ctx=vm.createContext({window:{matchMedia:()=>({matches:false})},localStorage:{getItem:()=>null},console});
  vm.runInContext(fs.readFileSync('frontend/js/api.js','utf8')+';this.api=API;',ctx);
  vm.runInContext(fs.readFileSync('frontend/js/views/music-cinema.js','utf8')+';this.view=musicCinemaView();',ctx);
  return ctx;
}
test('desktop/tablet recommendations exclude familiar sections and imported songs without loading a library',()=>{
  const {api,view}=setup();
  const item=(id,extra={})=>({id,type:'track',artist:{name:'Artist'},track:{name:id},...extra});
  view.recSections=[{group:'library',items:[item('old')]},{group:'discover',items:[item('owned',{libraryStatus:'in_library'}),item('imported',{libraryStatus:'missing',queueStatus:{status:'IMPORTED'}}),item('new'),item('new')]}];
  assert.deepEqual(Array.from(view.recommendationItems(),x=>x.id),['new']);
  assert.equal(api.musicRecommendationOwned({libraryStatus:'missing',queueStatus:{status:'DONE'}}),true);
  assert.equal(view.recSections[1].items.length,4); // filtering does not mutate cached payloads
  view.recSections=[];
  assert.equal(view.recommendationItems().length,0);
});
test('discovery still excludes a matching song already loaded from the library',()=>{
  const {view}=setup();
  view.libraryItems=[{id:'local',title:'Song',artist:'Artist',source:'navidrome'}];
  view.recSections=[{group:'discover',items:[{id:'provider',type:'track',track:{name:'Song (Official Audio)'},artist:{name:'Artist'},libraryStatus:'missing'}]}];
  assert.equal(view.recommendationItems().length,0);
});

function offlineSetup() {
  let account='one',resolve;
  const revoked=[],queued=[];
  const player={_xfUnlock(){},enqueue(song){queued.push(song);return true;}};
  const ctx=vm.createContext({window:{matchMedia:()=>({matches:false}),PiMediaOffline:{musicObjectUrl:()=>new Promise(r=>resolve=r)}},localStorage:{getItem:()=>null},Alpine:{store:()=>player},booksView:()=>({}),API:{cacheIdentity:()=>account},URL:{revokeObjectURL:url=>revoked.push(url)}});
  vm.runInContext(fs.readFileSync('frontend/js/views/offline-page.js','utf8')+';this.view=offlineView();',ctx);
  return {view:ctx.view,queued,revoked,switchAccount(){account='two'},resolve(){resolve({item:{id:'saved',title:'Saved song'},url:'blob:audio'})}};
}
test('offline swipe queues a local audio URL and retains it for playback',async()=>{
  const s=offlineSetup();const pending=s.view.enqueueOfflineMusic({id:'saved'});s.resolve();
  assert.equal(await pending,true);assert.equal(s.queued[0].streamUrl,'blob:audio');
  assert.deepEqual(Array.from(s.view._playerObjectUrls),['blob:audio']);assert.equal(s.revoked.length,0);
});
test('offline queue lookup cannot cross accounts and releases its unused audio URL',async()=>{
  const s=offlineSetup();const pending=s.view.enqueueOfflineMusic({id:'saved'});s.switchAccount();s.resolve();
  assert.equal(await pending,false);assert.equal(s.queued.length,0);assert.deepEqual(s.revoked,['blob:audio']);
});
