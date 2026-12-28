'use strict';
const assert=require('assert'),{Engine}=require('./engine');
(async()=>{let saved,events=[];const e=new Engine(x=>{saved=x;},async(a,k)=>events.push(k));
const r={api:1,appId:'test',ruleId:'oil',fields:[{name:'oil',freshnessMs:5000}],condition:{field:'oil',op:'gte',value:80},trigger:'rising',actions:[{type:'notification',name:'test',payload:{}}]};
e.register(r);e.register(r);assert.equal(e.rules.size,1);
const sample=(value,valid=true,sampledAt=1000)=>({oil:{value,valid,sampledAt}});
await e.tick(sample(79),1000);await e.tick(sample(80),1000);await e.tick(sample(81),1000);assert.equal(events.length,1);
await e.tick(sample(0,false),1000);await e.tick(sample(81),1000);assert.equal(events.length,1);
await e.tick(sample(0,true,0),20000);await e.tick(sample(81),1000);assert.equal(events.length,1);
await e.tick(sample(79),1000);await e.tick(sample(80),1000);assert.equal(events.length,2);
e.register(Object.assign({},r,{ruleId:'other',fields:[{name:'oil',freshnessMs:10000}]}));assert.equal(e.demand().oil,5000);
e.unregister('test','oil');assert.equal(e.demand().oil,10000);assert.equal(saved.size,1);
assert.throws(()=>e.register(Object.assign({},r,{condition:{field:'oil',op:'constructor',value:1}})));
console.log('Background engine tests passed');})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{let events=0;const e=new Engine(()=>{},async()=>{events++;});const rule={api:1,appId:'test',ruleId:'h',fields:[{name:'oil',freshnessMs:5000}],condition:{field:'oil',op:'gte',value:80},rearm:{field:'oil',op:'lte',value:78},trigger:'rising',actions:[{type:'notification',name:'test',payload:{}}]};e.register(rule);for(const value of [79,80,79,80,78,79,80])await e.tick({oil:{value,valid:true,sampledAt:1000}},1000);assert.equal(events,2);assert.throws(()=>e.register(Object.assign({},rule,{trigger:'once'})));console.log('Hysteresis tests passed');})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 const assert=require('assert'),{Engine,validate}=require('./engine');
 let saved=new Map(),events=[];
 const action=text=>({type:'notification',name:'kombi',payload:{text}});
 const rule={api:1,appId:'test',ruleId:'memory',fields:[{name:'mode',freshnessMs:5000},{name:'count',freshnessMs:60000}],trigger:'state',states:[
  {id:'active',condition:{field:'mode',op:'bitSet',value:2},from:['idle'],capture:{base:'count'},track:{peak:{field:'count',mode:'max'}},actions:[]},
  {id:'done',condition:{all:[{field:'mode',op:'bitClear',value:2},{field:'count',op:'deltaEq',variable:'base',value:1}]},from:['active'],actions:[action('Done')]},
  {id:'idle',condition:{field:'mode',op:'bitClear',value:2},actions:[]}
 ]};
 assert.doesNotThrow(()=>validate(rule));
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i? s:Object.assign({},s,{capture:{base:'missing'}}))})),'capture field must be declared');
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i? s:Object.assign({},s,{capture:{base:'count'},track:{base:{field:'count',mode:'max'}}}))})),'capture and track names must be distinct');
 assert.throws(()=>validate(Object.assign({},rule,{fields:rule.fields.concat([{name:'temp',freshnessMs:10000,optional:'yes'}])})),'optional must be boolean');
 assert.throws(()=>validate(Object.assign({},rule,{fields:rule.fields.concat([{name:'temp',freshnessMs:10000,optional:true}]),states:rule.states.map((s,i)=>i===1?Object.assign({},s,{condition:{all:[{field:'mode',op:'bitClear',value:2},{field:'count',op:'deltaEq',variable:'missing',value:1}]}}):s)})),'delta variable must be captured');
 const e=new Engine(x=>{saved=x;},async a=>events.push(a.payload.text));
 e.register(rule);let t=100000;
 const tick=async(mode,count,engine=e,valid=true)=>engine.tick({mode:{valid,value:mode,sampledAt:t},count:{valid,value:count,sampledAt:t}},t);
 await tick(0,10);assert.strictEqual(saved.get('test:memory').stateId,'idle');
 await tick(2,10);assert.deepStrictEqual(saved.get('test:memory').captures,{base:10,peak:10});
 t+=1000;await tick(2,12);assert.strictEqual(saved.get('test:memory').captures.peak,12,'track max persists while state matches');
 // Resync during active preserves captured context; later transition still compares against the baseline.
 await tick(2,12,e,false);assert.strictEqual(saved.get('test:memory').resync,true);
 t+=1000;await tick(2,12);assert.strictEqual(saved.get('test:memory').resync,undefined);
 assert.deepStrictEqual(saved.get('test:memory').captures,{base:10,peak:12});
 t+=1000;await tick(0,11);assert.deepStrictEqual(events,['Done']);
 t+=1000;await tick(0,11);assert.deepStrictEqual(events,['Done'],'same state does not repeat');
 // Reloaded persisted state starts in silent resync and must not replay the result.
 const restarted=new Engine(x=>{saved=x;},async a=>events.push(a.payload.text));
 restarted.rules=new Map(Array.from(saved.entries()).map(([k,v])=>[k,Object.assign({},v,{resync:true})]));
 t+=1000;await tick(0,11,restarted);assert.deepStrictEqual(events,['Done']);
 // Optional field is demanded but does not invalidate required state evaluation when missing.
 const optionalRule={api:1,appId:'test',ruleId:'optional',fields:[{name:'mode',freshnessMs:5000},{name:'temp',freshnessMs:10000,optional:true}],trigger:'state',states:[
  {id:'cold',condition:{field:'mode',op:'eq',value:0},actions:[action('Cold')]}
 ]};
 const optional=new Engine(()=>{},async a=>events.push(a.payload.text));
 optional.register(optionalRule);t=200000;
 await optional.tick({mode:{valid:true,value:0,sampledAt:t},temp:{valid:false,value:null,sampledAt:NaN}},t);
 assert.strictEqual(events.at(-1),'Cold','missing optional field must not block required conditions');
 console.log('State capture, track, delta comparison, optional fields and resync memory passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 const assert=require('assert'),{Engine,validate}=require('./engine');
 const mode='mode',count='count';
 const action=text=>({type:'notification',name:'kombi',payload:{text}});
 const rule={api:1,appId:'test',ruleId:'pending',fields:[{name:mode,freshnessMs:5000},{name:count,freshnessMs:60000,optional:true}],trigger:'state',states:[
  {id:'result',condition:{all:[{field:mode,op:'eq',value:0},{field:count,op:'deltaEq',variable:'base',value:0,afterStateEntry:true,minStateAgeMs:120000}]},from:['pending'],requireFrom:true,actions:[action('Result')]},
  {id:'active',condition:{field:mode,op:'eq',value:2},from:['idle'],actions:[],capture:{base:count}},
  {id:'pending',condition:{field:mode,op:'eq',value:0},from:['active'],requireFrom:true,entryTimeFrom:[mode],actions:[]},
  {id:'idle',condition:{field:mode,op:'eq',value:0},actions:[]}
 ]};
 assert.doesNotThrow(()=>validate(rule));
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i===2?Object.assign({},s,{requireFrom:true,from:undefined}):s)})),'requireFrom needs from');
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i===2?Object.assign({},s,{entryTimeFrom:['missing']}):s)})),'entryTimeFrom needs declared field');
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i===0?Object.assign({},s,{condition:{all:rule.states[0].condition.all,minStateAgeMs:1000}}):s)})),'timing options belong to comparison leaves');
 assert.throws(()=>validate(Object.assign({},rule,{states:rule.states.map((s,i)=>i===0?Object.assign({},s,{condition:{all:[{field:mode,op:'eq',value:0},{field:count,op:'deltaEq',variable:'base',value:0,minStateAgeMs:-1}]}}):s)})),'invalid wait');
 assert.throws(()=>validate({api:1,appId:'test',ruleId:'r',fields:[{name:mode,freshnessMs:5000}],condition:{field:mode,op:'eq',value:0,afterStateEntry:true},trigger:'once',actions:[action('x')]}),'non-state rules cannot use state timing');
 let saved=new Map(),events=[];
 const e=new Engine(x=>{saved=x;},async a=>events.push(a.payload.text));
 e.register(rule);
 const tick=async(now,m,c,at,engine=e)=>{const sample=(v,vAt)=>({valid:true,value:v,sampledAt:vAt});await engine.tick({mode:sample(m,at),count:sample(c,at)},now);};
 let t=1000,at=1000;
 await tick(t,0,10,at);assert.strictEqual(saved.get('test:pending').stateId,'idle');
 t+=1000;at=t;await tick(t,2,10,at);assert.strictEqual(saved.get('test:pending').captures.base,10);
 t+=1000;at=t;await tick(t,0,10,at);assert.strictEqual(saved.get('test:pending').stateId,'pending');
 assert.strictEqual(saved.get('test:pending').stateEnteredAt,at,'pending entry uses the Data Tool sample timestamp');
 // Old cached count sample at the entry timestamp is not a new sample.
 t+=1000;await tick(t,0,10,at);assert.deepStrictEqual(events,[]);
 // Newer count sample before the wait interval is still pending.
 t+=1000;at=t;await tick(t,0,10,at);assert.deepStrictEqual(events,[]);
 // Simulated restart preserves pending timing and resync does not fire on the first valid tick.
 const restarted=new Engine(x=>{saved=x;},async a=>events.push(a.payload.text));
 restarted.rules=new Map(Array.from(saved.entries()).map(([k,v])=>[k,Object.assign({},v,{resync:true})]));
 const pendingEntry=saved.get('test:pending').stateEnteredAt;
 t=pendingEntry+120000;at=t-1000;await tick(t,0,10,at,restarted);
 assert.deepStrictEqual(events,[]);assert.strictEqual(saved.get('test:pending').stateId,'pending');
 assert.strictEqual(saved.get('test:pending').stateEnteredAt,pendingEntry);
 t+=1000;await tick(t,0,10,at,restarted);assert.deepStrictEqual(events,['Result']);
 console.log('Pending state timing, captured sample freshness, requireFrom and resync persistence passed');
})().catch(e=>{console.error(e);process.exitCode=1;});

(async()=>{
 const assert=require('assert'),{Engine}=require('./engine');let events=[],saved=new Map();
 const e=new Engine(x=>{saved=x;},async(a)=>events.push(a.payload.text));
 const mode='dpf.b57.mode',request='dpf.b57.request';
 const action=text=>({type:'notification',name:'kombi',payload:{text}});
 const active={field:mode,op:'bitSet',value:2},inactive={field:mode,op:'bitClear',value:2};
 const rule={api:1,appId:'dpf',ruleId:'regen',fields:[{name:mode,freshnessMs:5000},{name:request,freshnessMs:5000}],trigger:'state',states:[
 {id:'active',condition:active,actions:[action('Started')],repeat:{delayMs:3000,intervalMs:60000,actions:[action('In Progress')]}},
 {id:'requested',condition:{all:[inactive,{field:request,op:'gte',value:4},{field:request,op:'lte',value:6}]},actions:[action('Requested')]},
 {id:'idle',condition:inactive,from:['active'],actions:[action('Finished')]}]};
 e.register(rule);let time=100000;
 async function tick(m,r,t,valid=true,engine=e){time=t;await engine.tick({[mode]:{valid,value:m,sampledAt:t},[request]:{valid,value:r,sampledAt:t}},t);}
 await tick(0,0,time);assert.deepStrictEqual(events,[]);
 await tick(0,4,time+1000);await tick(2,4,time+1000);assert.deepStrictEqual(events,['Requested','Started']);
 await tick(2,4,time+3000);await tick(2,4,time+60000);assert.deepStrictEqual(events,['Requested','Started','In Progress','In Progress']);
 await tick(0,0,time+1000,false);assert.equal(events.length,4);
 const restarted=new Engine(x=>{saved=x;},async(a)=>events.push(a.payload.text));restarted.rules=saved;
 await tick(0,0,time+1000,true,restarted);assert.equal(events.length,4,'no delayed transition action after gap/restart');
 await tick(2,4,time+1000,true,restarted);assert.equal(events[4],'Started','normal transition works after resync');
 await tick(2,4,time+4000,true,restarted);assert.equal(events[5],'In Progress','recurrence works after resync');
 await tick(0,0,time+1000,true,restarted);assert.equal(events[6],'Finished','normal state action still fires after resync');
 console.log('Declarative state transitions, resync and recurrence passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
