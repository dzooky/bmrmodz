'use strict';
// Declarative engine; no arbitrary code, shell or vehicle writes.
const id=s=>typeof s==='string'&&/^[a-zA-Z0-9_.-]{1,96}$/.test(s);
const ops={eq:(a,b)=>a===b,ne:(a,b)=>a!==b,gt:(a,b)=>a>b,gte:(a,b)=>a>=b,lt:(a,b)=>a<b,lte:(a,b)=>a<=b,bitSet:(a,b)=>((a>>>0)&(b>>>0))!==0,bitClear:(a,b)=>((a>>>0)&(b>>>0))===0};
function fieldMapOf(r){const map=Object.create(null);for(const f of r.fields)map[f.name]=f;return map;}
function captureVariables(r){
 const vars=new Set();
 for(const s of (r&&Array.isArray(r.states)?r.states:[])){
  if(s&&s.capture)for(const name of Object.keys(s.capture))vars.add(name);
  if(s&&s.track)for(const name of Object.keys(s.track))vars.add(name);
 }
 return vars;
}
function captureNames(r){return captureVariables(r);}
function sampleFresh(f,s,now){
 return !!(f&&s&&s.valid===true&&Number.isFinite(s.value)&&Number.isFinite(s.sampledAt)&&
  s.sampledAt<=now&&now-s.sampledAt<=3*f.freshnessMs);
}
function validate(r){
 if(!r||r.api!==1||!id(r.appId)||!id(r.ruleId)||!Array.isArray(r.fields)||!r.fields.length||r.fields.length>12)throw Error('Invalid rule');
 const names=new Set();
 for(const f of r.fields){
  if(!f||!id(f.name)||names.has(f.name)||!Number.isInteger(f.freshnessMs)||f.freshnessMs<5000||f.freshnessMs>300000||
   (f.optional!==undefined&&typeof f.optional!=='boolean'))throw Error('Invalid field');
  names.add(f.name);
 }
 let vars=new Set();
 if(r.trigger==='state'){
  if(r.rearm!==undefined||!Array.isArray(r.states)||!r.states.length||r.states.length>8)throw Error('Invalid states');
  const ids=new Set(r.states.map(s=>s&&s.id));if(ids.size!==r.states.length||Array.from(ids).some(x=>!id(x)))throw Error('Invalid state ID');
  for(const s of r.states){
   if(!s||typeof s!=='object'||Array.isArray(s))throw Error('Invalid state');
   if(s.capture!==undefined){
    if(!s.capture||typeof s.capture!=='object'||Array.isArray(s.capture))throw Error('Invalid capture');
    const keys=Object.keys(s.capture);
    if(!keys.length||keys.length>8)throw Error('Invalid capture');
    for(const name of keys)if(!id(name)||!names.has(s.capture[name]))throw Error('Invalid capture');
   }
   if(s.track!==undefined){
    if(!s.track||typeof s.track!=='object'||Array.isArray(s.track))throw Error('Invalid track');
    const keys=Object.keys(s.track);
    if(!keys.length||keys.length>8)throw Error('Invalid track');
    for(const name of keys){
     const spec=s.track[name];
     if(!id(name)||!spec||typeof spec!=='object'||Array.isArray(spec)||!names.has(spec.field)||
      (spec.mode!=='min'&&spec.mode!=='max'))throw Error('Invalid track');
    }
   }
   if(s.capture&&s.track)for(const name of Object.keys(s.capture))if(Object.prototype.hasOwnProperty.call(s.track,name))throw Error('Invalid track');
   if(s.requireFrom!==undefined&&typeof s.requireFrom!=='boolean')throw Error('Invalid previous state');
   if(s.requireFrom===true&&!Array.isArray(s.from))throw Error('Invalid previous state');
   if(s.entryTimeFrom!==undefined){
    if(!Array.isArray(s.entryTimeFrom)||!s.entryTimeFrom.length||s.entryTimeFrom.length>8||
     s.entryTimeFrom.some(name=>typeof name!=='string'||!names.has(name)))throw Error('Invalid entry time');
   }
  }
  vars=captureVariables(r);
  function condition(c,depth){
   if(!c||depth>4||typeof c!=='object'||Array.isArray(c))throw Error('Invalid condition');
   if(c.all||c.any){
    const a=c.all||c.any;
    if(c.all&&c.any||!Array.isArray(a)||!a.length||a.length>8||
     c.afterStateEntry!==undefined||c.minStateAgeMs!==undefined)throw Error('Invalid group');
    a.forEach(x=>condition(x,depth+1));return;
   }
   if(!names.has(c.field))throw Error('Invalid comparison');
   if(c.afterStateEntry!==undefined&&typeof c.afterStateEntry!=='boolean')throw Error('Invalid comparison');
   if(c.minStateAgeMs!==undefined&&(!Number.isInteger(c.minStateAgeMs)||c.minStateAgeMs<0||c.minStateAgeMs>300000))throw Error('Invalid comparison');
   if(c.op==='deltaEq'){
    if(typeof c.variable!=='string'||!vars.has(c.variable)||!Number.isFinite(c.value))throw Error('Invalid comparison');
    return;
   }
   if(!Object.prototype.hasOwnProperty.call(ops,c.op)||!Number.isFinite(c.value))throw Error('Invalid comparison');
   if(['bitSet','bitClear'].includes(c.op)&&(!Number.isInteger(c.value)||c.value<1||c.value>4294967295))throw Error('Invalid bit mask');
  }
  function actions(a,allowEmpty=false){
   if(!Array.isArray(a)||a.length>(4)||(!allowEmpty&&!a.length))throw Error('Invalid actions');
   for(const x of a){if(!x||!['notification','action'].includes(x.type)||!id(x.name)||!x.payload||typeof x.payload!=='object'||Array.isArray(x.payload)||JSON.stringify(x.payload).length>2048)throw Error('Invalid action');}
  }
  for(const s of r.states){
   condition(s.condition,0);actions(s.actions,true);
   if(s.from!==undefined&&(!Array.isArray(s.from)||!s.from.length||s.from.some(x=>!ids.has(x))))throw Error('Invalid previous state');
   if(s.repeat!==undefined){const p=s.repeat;if(!p||!Number.isInteger(p.delayMs)||p.delayMs<1000||p.delayMs>300000||!Number.isInteger(p.intervalMs)||p.intervalMs<10000||p.intervalMs>3600000)throw Error('Invalid repeat');actions(p.actions);}
  }
 }else{
  if(r.rearm!==undefined&&r.trigger!=='rising')throw Error('Rearm requires rising trigger');
  if(!['rising','once'].includes(r.trigger))throw Error('Invalid trigger');
  function condition(c,depth){
   if(!c||depth>4||typeof c!=='object'||Array.isArray(c))throw Error('Invalid condition');
   if(c.all||c.any){
    const a=c.all||c.any;
    if(c.all&&c.any||!Array.isArray(a)||!a.length||a.length>8)throw Error('Invalid group');
    a.forEach(x=>condition(x,depth+1));return;
   }
   if(!names.has(c.field)||!Object.prototype.hasOwnProperty.call(ops,c.op)||!Number.isFinite(c.value)||
    c.afterStateEntry!==undefined||c.minStateAgeMs!==undefined)throw Error('Invalid comparison');
   if(['bitSet','bitClear'].includes(c.op)&&(!Number.isInteger(c.value)||c.value<1||c.value>4294967295))throw Error('Invalid bit mask');
  }
  function actions(a){
   if(!Array.isArray(a)||!a.length||a.length>4)throw Error('Invalid actions');
   for(const x of a){if(!x||!['notification','action'].includes(x.type)||!id(x.name)||!x.payload||typeof x.payload!=='object'||Array.isArray(x.payload)||JSON.stringify(x.payload).length>2048)throw Error('Invalid action');}
  }
  condition(r.condition,0);
  if(r.rearm!==undefined)condition(r.rearm,0);
  actions(r.actions);
 }
 if(JSON.stringify(r).length>16384)throw Error('Rule too large');
 return JSON.parse(JSON.stringify(r));
}
function evaluate(r,samples,now,condition,captures,stateEnteredAt){
 const fields=fieldMapOf(r);
 for(const f of r.fields){
  if(f.optional===true)continue;
  const s=samples[f.name];
  if(!s||s.valid!==true||!Number.isFinite(s.value)||!Number.isFinite(s.sampledAt)||s.sampledAt>now||now-s.sampledAt>3*f.freshnessMs)return null;
 }
 function test(c){
  if(c.all){for(const x of c.all)if(!test(x))return false;return true;}
  if(c.any){for(const x of c.any)if(test(x))return true;return false;}
  const f=fields[c.field],s=samples[c.field];
  if(!sampleFresh(f,s,now))return false;
  if(c.afterStateEntry===true&&(!Number.isFinite(stateEnteredAt)||s.sampledAt<=stateEnteredAt))return false;
  if(c.minStateAgeMs!==undefined&&(!Number.isFinite(stateEnteredAt)||now-stateEnteredAt<c.minStateAgeMs))return false;
  if(c.op==='deltaEq')return !!(captures&&Number.isFinite(captures[c.variable])&&s.value===captures[c.variable]+c.value);
  return ops[c.op](s.value,c.value);
 }
 return test(condition||r.condition);
}
function entryTimeFor(fields,state,samples,now){
 if(!state.entryTimeFrom)return now;
 let latest=-Infinity;
 for(const name of state.entryTimeFrom){
  const s=samples[name];
  if(s&&s.valid===true&&Number.isFinite(s.sampledAt)&&s.sampledAt<=now&&s.sampledAt>latest)latest=s.sampledAt;
 }
 return Number.isFinite(latest)?latest:now;
}
function applyCapture(fields,state,samples,now,base){
 const next=Object.assign({},base),capture=state.capture||{},track=state.track||{};
 for(const name of Object.keys(capture)){
  const f=fields[capture[name]],s=samples[capture[name]];
  if(sampleFresh(f,s,now))next[name]=s.value;else delete next[name];
 }
 for(const name of Object.keys(track)){
  const f=fields[track[name].field],s=samples[track[name].field];
  if(sampleFresh(f,s,now))next[name]=s.value;else delete next[name];
 }
 return next;
}
function updateTrack(fields,state,samples,now,base){
 const next=Object.assign({},base),track=state.track||{};let changed=false;
 for(const name of Object.keys(track)){
  const spec=track[name],f=fields[spec.field],s=samples[spec.field];
  if(!sampleFresh(f,s,now))continue;
  const v=s.value;
  if(!Number.isFinite(next[name])){next[name]=v;changed=true;}
  else if(spec.mode==='max'&&v>next[name]){next[name]=v;changed=true;}
  else if(spec.mode==='min'&&v<next[name]){next[name]=v;changed=true;}
 }
 return {captures:next,changed};
}
function clearStateVars(state,base){
 const next=Object.assign({},base);
 for(const name of Object.keys(state.capture||{}))delete next[name];
 for(const name of Object.keys(state.track||{}))delete next[name];
 return next;
}
class Engine{
 constructor(save,dispatch){this.rules=new Map();this.save=save;this.dispatch=dispatch;}
 key(a,b){return a+':'+b;}
 register(input){const r=validate(input),k=this.key(r.appId,r.ruleId),old=this.rules.get(k);if(old&&JSON.stringify(old.rule)===JSON.stringify(r))return;if(!old&&this.rules.size>=64)throw Error('Rule limit');
 const others=Array.from(this.rules.entries()).filter(([key])=>key!==k).map(([,v])=>v.rule);
 if(others.filter(v=>v.appId===r.appId).length>=8)throw Error('App rule limit');
 const fields=new Set();others.concat([r]).forEach(v=>v.fields.forEach(f=>fields.add(f.name)));
 if(fields.size>11&&r.appId!=='diagnostics'||fields.size>12)throw Error('Shared field limit');const next=new Map(this.rules);next.set(k,{rule:r,last:null,fired:false});this.save(next);this.rules=next;}
 unregister(a,b){if(!this.rules.has(this.key(a,b)))return;const next=new Map(this.rules);next.delete(this.key(a,b));this.save(next);this.rules=next;}
 demand(){const d=Object.create(null);for(const x of this.rules.values())for(const f of x.rule.fields)d[f.name]=Math.min(d[f.name]||Infinity,f.freshnessMs);return d;}
 async stateTick(k,x,samples,now){
  const r=x.rule,fields=fieldMapOf(r),baseCaptures=Object.assign({},x.captures||{});
  const previous=x.stateId||null;
  let state=null,invalid=false;
  for(const s of r.states){
   if(s.requireFrom===true&&previous!==s.id&&(!s.from||!s.from.includes(previous)))continue;
   const match=evaluate(r,samples,now,s.condition,baseCaptures,x.stateEnteredAt);
   if(match===null){invalid=true;break;}
   if(match){state=s;break;}
  }
  // Missing/stale/invalid samples or an unmatched sentinel break continuity: the next
  // valid state is adopted silently, without actions for events missed in between.
  if(invalid||!state){
   if(x.resync!==true){
    const next=new Map(this.rules),row=Object.assign({},x,{resync:true});
    next.set(k,row);this.save(next);this.rules=next;
   }
   return;
  }
  if(x.resync===true){
   if(previous&&state.id!==previous){
    const current=r.states.find(s=>s.id===previous);
    if(current&&evaluate(r,samples,now,current.condition,baseCaptures,x.stateEnteredAt)===true)state=current;
   }
   const same=state.id===x.stateId;
   let captures=baseCaptures;
   if(!same){
    captures=applyCapture(fields,state,samples,now,captures);
    captures=updateTrack(fields,state,samples,now,captures).captures;
   }else captures=updateTrack(fields,state,samples,now,captures).captures;
   const enteredAt=same&&Number.isFinite(x.stateEnteredAt)?x.stateEnteredAt:entryTimeFor(fields,state,samples,now);
   const row={rule:r,last:null,fired:x.fired===true,stateId:state.id,repeatAt:state.repeat?now+state.repeat.delayMs:0,stateEnteredAt:enteredAt};
   if(Object.keys(captures).length)row.captures=captures;
   const next=new Map(this.rules);next.set(k,row);this.save(next);this.rules=next;
   return;
  }
  const changed=previous!==state.id;
  let due=x.repeatAt||0,actions=[],nextCaptures=baseCaptures,enteredAt=x.stateEnteredAt;
  if(changed){
   due=state.repeat?now+state.repeat.delayMs:0;
   enteredAt=entryTimeFor(fields,state,samples,now);
   const allowed=!state.from||state.from.includes(previous);
   if(allowed){
    nextCaptures=applyCapture(fields,state,samples,now,nextCaptures);
    nextCaptures=updateTrack(fields,state,samples,now,nextCaptures).captures;
    actions=state.actions;
   }else{
    nextCaptures=clearStateVars(state,nextCaptures);
    actions=[];
   }
  }else if(state.repeat&&due>0&&now>=due){
   nextCaptures=updateTrack(fields,state,samples,now,nextCaptures).captures;
   actions=state.repeat.actions;due=now+state.repeat.intervalMs;
  }else{
   const tracked=updateTrack(fields,state,samples,now,nextCaptures);
   if(tracked.changed){
    const row={rule:r,last:null,fired:x.fired===true,stateId:x.stateId,repeatAt:x.repeatAt||0,stateEnteredAt:x.stateEnteredAt};
    if(Object.keys(tracked.captures).length)row.captures=tracked.captures;
    const next=new Map(this.rules);next.set(k,row);this.save(next);this.rules=next;
   }
   return;
  }
  const row={rule:r,last:null,fired:x.fired||actions.length>0,stateId:state.id,repeatAt:due,stateEnteredAt:enteredAt};
  if(Object.keys(nextCaptures).length)row.captures=nextCaptures;
  const next=new Map(this.rules);next.set(k,row);this.save(next);this.rules=next;
  for(const a of actions){try{if(this.rules.get(k)!==row)break;await this.dispatch(a,k);}catch(e){/* No ambiguous retries. */}}
 }
 async tick(samples,now){for(const [k,x] of Array.from(this.rules)){try{if(this.rules.get(k)!==x)continue;if(x.rule.trigger==='state'){await this.stateTick(k,x,samples,now);continue;}let result=evaluate(x.rule,samples,now);if(result===null)continue;if(x.last===true&&x.rule.rearm){const reset=evaluate(x.rule,samples,now,x.rule.rearm);if(reset!==true)result=true;else result=false;}const fire=result&&x.last!==true&&!(x.rule.trigger==='once'&&x.fired);if(result===x.last&&!fire)continue;const next=new Map(this.rules);next.set(k,{rule:x.rule,last:result,fired:x.fired||fire});this.save(next);this.rules=next;if(fire)for(const a of x.rule.actions){try{if(this.rules.get(k)!==next.get(k))break;await this.dispatch(a,k);}catch(e){/* Independent action failures; no ambiguous automatic retries. */}}}catch(e){/* Isolate rule failures. */}}}
}
module.exports={Engine,validate,evaluate,captureNames};
