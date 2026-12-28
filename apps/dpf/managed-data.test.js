'use strict';
const assert=require('assert'),{create}=require('./managed-data');
const b57Validity=k=>/\.(request|mode)$/.test(k)?15000:/\.pressure$/.test(k)?9000:/\.temp$/.test(k)?30000:180000;
const b57Row=(k,t,raw=1)=>({valid:true,raw,validityMs:b57Validity(k),sampledAt:new Date(t).toISOString()});

(async()=>{
 let t=100000,fields=[],calls=[],closed=0;
 const managed=create({now:()=>t,connect:async()=>({close(){closed++;},async request(req){
  calls.push(req.op);
  if(req.op==='catalog')return {ok:true,engine:'B57'};
  if(req.op==='demand'){fields=req.fields;assert.deepStrictEqual(Object.keys(req.freshnessMs).sort(),fields.slice().sort());return {ok:true};}
  if(req.op==='snapshot')return {ok:true,active:true,fields:Object.fromEntries(fields.map(k=>[k,b57Row(k,t)]))};
 }})});
 let r=await managed.poll(true);
 assert.strictEqual(Object.keys(r.readings).length,14,'all 14 B57 fields must be accepted');
 assert.strictEqual(r.readings.SOOT.value,0.01525902);
 assert.strictEqual(r.readings.TEMP.value,0.03128099-50);
 assert.strictEqual(r.readings.PRESSURE.value,0.1);
 assert.strictEqual(r.readings.TEMP.validityMs,30000);
 assert.strictEqual(r.readings.PRESSURE.validityMs,9000);
 assert.strictEqual(r.readings.MODE.validityMs,15000);
 assert.strictEqual(r.readings.REQUEST.validityMs,15000);
 t+=500;await managed.poll(true);assert.strictEqual(calls.filter(x=>x==='demand').length,1);
 t+=5000;await managed.poll(true);assert.strictEqual(calls.filter(x=>x==='demand').length,2);
 r=await managed.poll(false);assert.deepStrictEqual(Object.keys(r.readings),[]);assert.strictEqual(closed,1);
 console.log('Managed DPF demand, all-field decoding, renewal and release PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 let t=200000,fields=[];
 const overrides={
  'dpf.b57.mode':{valid:true,raw:0xFFFFFFFF,validityMs:15000,sampledAt:new Date(t).toISOString()},
  'dpf.b57.request':{valid:true,raw:0xFF,validityMs:15000,sampledAt:new Date(t).toISOString()},
  'dpf.b57.temp':{valid:false,raw:1,validityMs:30000,sampledAt:new Date(t).toISOString()},
  'dpf.b57.pressure':{valid:true,raw:1,validityMs:9000,sampledAt:new Date(t-20000).toISOString()},
  'dpf.b57.runtime':{valid:true,raw:1,validityMs:30000,sampledAt:new Date(t).toISOString()},
  'dpf.b57.remaining':{valid:true,raw:1,validityMs:180000,sampledAt:new Date(t+5000).toISOString()}
 };
 const managed=create({now:()=>t,connect:async()=>({close(){},async request(req){
  if(req.op==='catalog')return {ok:true,engine:'B57'};
  if(req.op==='demand'){fields=req.fields;return {ok:true};}
  if(req.op==='snapshot')return {ok:true,active:true,fields:Object.fromEntries(fields.map(k=>[k,overrides[k]||b57Row(k,t)]))};
 }})});
 const r=await managed.poll(true);
 for(const key of ['MODE','REQUEST','TEMP','PRESSURE','RUNTIME','REMAINING']) assert.strictEqual(r.readings[key],undefined,key+' must be rejected');
 assert.ok(r.readings.SOOT && r.readings.ASH && r.readings.SINCE,'valid fields remain available');
 assert.strictEqual(Object.keys(r.readings).length,8);
 console.log('Managed DPF invalid, sentinel, mismatched and stale samples rejected PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 let t=300000;
 const plan=require('./data-demand-plan').plan('0F2678');
 const b47Validity=k=>/\.pressure$/.test(k)?9000:/\.temp$/.test(k)?30000:180000;
 const managed=create({now:()=>t,connect:async()=>({close(){},async request(req){
  if(req.op==='catalog')return {ok:true,engine:'B47'};
  if(req.op==='demand')return {ok:true};
  if(req.op==='snapshot')return {ok:true,active:true,fields:Object.fromEntries(plan.fields.map(k=>[k,{valid:true,raw:1,validityMs:b47Validity(k),sampledAt:new Date(t).toISOString()}]))};
 }})});
 const r=await managed.poll(true);
 assert.strictEqual(plan.fields.length,4,'public B47 profile uses the four validated Overview fields');
 assert.strictEqual(Object.keys(r.readings).length,4,'B47 profile keeps its 4 validated fields');
 assert.strictEqual(r.readings.MODE,undefined);
 assert.strictEqual(r.readings.REQUEST,undefined);
 assert.strictEqual(r.readings['REGEN COUNT'],undefined);
 assert.strictEqual(r.readings.PRESSURE,undefined);
 assert.strictEqual(r.readings.TEMP,undefined);
 assert.strictEqual(r.readings['SOOT CALCULATED'],undefined);
 assert.ok(r.readings.SOOT && r.readings.ASH && r.readings.SINCE && r.readings.AVERAGE);
 console.log('Managed DPF B47 unchanged production profile PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 let t=400000,demands=0,snapshots=0;
 const managed=create({now:()=>t,connect:async()=>({close(){},async request(req){
  if(req.op==='catalog')return {ok:true,engine:'B57'};
  if(req.op==='demand'){demands++;return {ok:true};}
  if(req.op==='snapshot'){snapshots++;return {ok:true,active:false,fields:{}};}
 }})});
 let r=await managed.poll(true);
 assert.ok(r.error,'inactive snapshot is an error');
 t+=1000;r=await managed.poll(true);assert.strictEqual(r.error,undefined,'backoff suppresses immediate retry');
 t+=5000;r=await managed.poll(true);assert.strictEqual(snapshots,2);
 assert.ok(demands>=2);
 console.log('Managed DPF inactive snapshot backoff PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
