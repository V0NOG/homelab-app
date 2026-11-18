const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const vm=require('node:vm');
test('metadata refresh repeats after the asynchronous scan and stops after account change',()=>{
 let token='user-one',events=[],timers=[];const cancelled=new Set();
 const ctx=vm.createContext({window:{dispatchEvent:event=>events.push(event)},localStorage:{getItem:key=>key==='hl_token'?token:null},CustomEvent:class{constructor(type,{detail}){this.type=type;this.detail=detail;}},setTimeout(fn,delay){const task={fn,delay};timers.push(task);return task;},clearTimeout:task=>cancelled.add(task)});
 vm.runInContext(fs.readFileSync('frontend/js/api.js','utf8')+'\nwindow.api=API;',ctx);
 ctx.window.api.musicMetadataChanged();assert.equal(events.length,1);assert.deepEqual(timers.map(t=>t.delay),[3000,12000]);
 timers[0].fn();assert.equal(events.length,2);assert.equal(events[1].type,'pimedia:music-changed');
 token='other-user';timers[1].fn();assert.equal(events.length,2);
 ctx.window.api.musicMetadataChanged();assert.equal(cancelled.size,2);assert.equal(events.length,3);
});
