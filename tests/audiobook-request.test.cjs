const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function phone(request) {
  const source = fs.readFileSync('frontend/js/phone/pm3.js', 'utf8');
  const ctx = { URLSearchParams, S: { ui: {} }, API: { torrentDownload: request },
    renders: 0, notices: [], render() { ctx.renders++; }, refresh() {}, toast(s) { ctx.notices.push(s); } };
  vm.createContext(ctx);
  vm.runInContext(source.slice(source.indexOf('  function audioRequestKey'), source.indexOf('  R.audiofind =')), ctx);
  return ctx;
}
const item = { title: 'White Nights', magnet: 'magnet:?xt=urn:btih:abc&dn=White', info_hash: 'abc' };
test('busy feedback is immediate and repeated taps submit once, including after acceptance', async () => {
  let resolve, calls = 0;
  const ctx = phone(() => { calls++; return new Promise(r => { resolve = r; }); });
  const pending = ctx.getAudiobook(item);
  assert.equal(ctx.S.ui[ctx.audioRequestKey(item)], 'busy');
  assert.equal(ctx.renders, 1);
  await ctx.getAudiobook({ ...item, magnet: item.magnet + '&tr=tracker' });
  assert.equal(calls, 1);
  resolve({ success: true }); await pending;
  await ctx.getAudiobook(item);
  assert.equal(calls, 1); assert.equal(ctx.notices.length, 1);
  assert.equal(ctx.S.ui[ctx.audioRequestKey(item)], 'done');
});
test('failed request unlocks Retry and state follows the release, not its search index', async () => {
  let calls = 0;
  const ctx = phone(async () => { if (++calls === 1) throw new Error('Network unavailable'); });
  await ctx.getAudiobook(item);
  assert.equal(ctx.S.ui[ctx.audioRequestKey(item)], 'error');
  assert.equal(ctx.S.ui[ctx.audioRequestKey({ magnet: 'magnet:?xt=urn:btih:other' })], undefined);
  await ctx.getAudiobook(item);
  assert.equal(calls, 2); assert.equal(ctx.S.ui[ctx.audioRequestKey(item)], 'done');
});
