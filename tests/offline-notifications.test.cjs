const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function harness() {
  const source = fs.readFileSync('frontend/js/app.js', 'utf8');
  const start = source.indexOf("  Alpine.store('offlineDownloads', {");
  const end = source.indexOf("  Alpine.store('offlineDownloads').hydrate();", start);
  const notices = [], toasts = [], os = [], timers = new Map(), stores = {};
  let owner = 'alice', seq = 0;
  stores.app = { notify: x => notices.push(x), toast: (...x) => toasts.push(x), showBrowserNotification: (...x) => os.push(x) };
  const context = { Alpine: { store: (key, value) => value ? stores[key] = value : stores[key] },
    API: {cacheIdentity: () => owner}, document: {hidden: false},
    window: {dispatchEvent() {}}, CustomEvent: class {},
    localStorage: {getItem: () => '[]', setItem() {}},
    setTimeout: fn => {timers.set(++seq, fn); return seq}, clearTimeout: id => timers.delete(id) };
  vm.runInNewContext(source.slice(start, end), context);
  return {queue: stores.offlineDownloads, notices, toasts, os, context, owner: value => owner = value,
    tick: () => {const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn())}};
}
for (const kind of ['music', 'manga', 'book', 'video', 'audiobook', 'podcast']) {
 test(`bulk ${kind} saves emit one summary, not a notification per item or progress tick`, () => {
   const h = harness();
   for(let i=0;i<30;i++) h.queue.upsert({id: String(i), kind, title: kind+i, status: 'active'});
   for(let i=0;i<30;i++) {
     h.queue.upsert({id:String(i), progress:50});
     h.queue.complete(String(i));
     if(i<29) h.tick();
   }
   assert.equal(h.notices.length,0);
   h.tick();
   assert.equal(h.notices.length,1);
   assert.equal(h.toasts.length,1);
   assert.match(h.notices[0].detail,/30 downloads ready offline/);
   h.queue.complete('29'); h.tick();
   assert.equal(h.notices.length,1);
 });
}
test('music imports arriving across queue polls produce one completion summary', () => {
 const source = fs.readFileSync('frontend/js/app.js', 'utf8');
 const start = source.indexOf('    _collectMusicCompletion(name, owner) {');
 const end = source.indexOf('    _handleQueueNotifications(', start);
 const timers = new Map(), notices = [], toasts = [];
 let seq = 0;
 const context = { API: { cacheIdentity: () => 'alice' }, document: { hidden: false },
   window: { webkit: null }, setTimeout: callback => { timers.set(++seq, callback); return seq; },
   clearTimeout: id => timers.delete(id) };
 const handler = vm.runInNewContext('({' + source.slice(start, end) + '})', context);
 handler.toast = (...args) => toasts.push(args);
 handler.notify = note => notices.push(note);
 for (let i = 0; i < 8; i++) handler._collectMusicCompletion(`Song ${i}`, 'alice');
 assert.equal(timers.size, 1);
 [...timers.values()][0]();
 assert.equal(toasts.length, 1);
 assert.equal(toasts[0][2].title, '8 songs added to your library');
 assert.equal(notices.length, 0);
});
test('failures are included in the summary and background alerts are silent', () => {
 const h=harness();h.context.document.hidden=true;
 h.queue.upsert({id:'a',status:'active'});h.queue.upsert({id:'b',status:'active'});
 h.queue.complete('a');h.queue.fail('b','No storage');h.tick();
 assert.equal(h.notices.length,1);assert.match(h.notices[0].detail,/1 failed/);
 assert.equal(h.toasts.length,0);assert.equal(h.os[0][2].silent,true);
 assert.equal(h.os[0][2].tag,'offline-summary');
});
test('sequential saves coalesce and account changes cannot deliver an old summary', () => {
 const h=harness();h.queue.upsert({id:'a',status:'active'});h.queue.complete('a');
 h.queue.upsert({id:'b',status:'active'});h.tick();assert.equal(h.notices.length,0);
 h.queue.complete('b');h.owner('bob');h.tick();assert.equal(h.notices.length,0);
});
test('iOS raw transfers never schedule per-file alerts or system progress cards', () => {
 const source=fs.readFileSync('mobile/ios/Atrium/AtriumRelay.swift','utf8').split('final class AtriumTransfers:')[1].split('private final class RelayResponse:')[0];
 assert.doesNotMatch(source,/AtriumNotifications.post|AtriumDownloadProgress.shared.begin\(/);
 const native=fs.readFileSync('mobile/ios/Atrium/AtriumApp.swift','utf8');
 assert.doesNotMatch(native,/content.sound = .default/);
 assert.match(native,/content.interruptionLevel = .passive/);
});

test('podcast transfer history and grouped notices stay with the downloading account', () => {
 const h = harness();
 h.queue.upsert({id:'episode',kind:'podcast',owner:'alice',title:'Private episode',status:'active'});
 assert.equal(h.queue.items[0].title,'Private episode');
 h.owner('bob');
 h.queue.complete('episode',{owner:'alice'});
 h.queue.clearDone(); h.tick();
 assert.equal(h.queue.items.length,0);
 assert.equal(h.notices.length,0);
 h.owner('alice');
 assert.equal(h.queue.items[0].status,'done');
});
