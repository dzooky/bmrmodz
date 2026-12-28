'use strict';
const net=require('net');
const notificationConfig=require('./notification-config');
const appId='dpf',ruleId='regen',resultRuleId='regen-result',mode='dpf.b57.mode',requestField='dpf.b57.request';
const countField='dpf.b57.regen_count',tempField='dpf.b57.temp';
const COUNT_SENTINEL=0xFFFF;
function request(msg){return new Promise((resolve,reject)=>{
 const s=net.createConnection('/run/bmrmodz-background-tool/ctl.sock');let data='',done=false;
 function finish(e,v){if(done)return;done=true;s.destroy();if(e)reject(e);else resolve(v);}
 s.setTimeout(3000);s.on('timeout',()=>finish(Error('BG timeout')));s.on('error',finish);s.on('end',()=>finish(Error('BG closed')));
 s.on('connect',()=>s.write(JSON.stringify(msg)+'\n'));s.setEncoding('utf8');s.on('data',x=>{data+=x;if(data.length>20000)return finish(Error('Oversized reply'));const i=data.indexOf('\n');if(i>=0){try{finish(null,JSON.parse(data.slice(0,i)));}catch(e){finish(e);}}});
});}
function desired(s){
 const engine=s.engine||(s.profile&&s.profile.engine);
 if(!s.enabled||s.equipment===false||engine==='B47')return {api:1,op:'unregister',appId,ruleId};
 if(s.equipment!==true||engine!=='B57')return null; // Unresolved VO or DDE profile must not register B57 rules.
 const targets=notificationConfig.normalizeTargets(s.targets);
 if(!targets.length)return {api:1,op:'unregister',appId,ruleId};
 const t=s.translate;
 const durationMs=notificationConfig.durationMs(s.durationSeconds);
 const action=(target,label,color)=>({type:'notification',name:target,payload:{durationMs,ttlMs:10000,segments:[{text:t('DPF Regeneration:')+' ',color:'#ffffff',blinkMs:0},{text:t(label),color,blinkMs:0}]}});
 const actions=(label,color)=>targets.map(target=>action(target,label,color));
 const modeValid={field:mode,op:'ne',value:4294967295};
 const inactive={field:mode,op:'bitClear',value:2};
 // Active is reported only after a low sample was observed (entered from idle/requested/unknown);
 // the initial undefined state and silence after gaps/restarts follow the engine resync rules.
 // Live In Progress and Finished are intentionally absent.
 return {api:1,op:'register',appId,rule:{api:1,appId,ruleId,fields:[{name:requestField,freshnessMs:5000},{name:mode,freshnessMs:5000}],trigger:'state',states:[
  {id:'active',condition:{all:[{field:mode,op:'bitSet',value:2},modeValid]},from:['idle','requested','unknown'],actions:actions('Started','#ff2a2a')},
  {id:'requested',condition:{all:[inactive,modeValid,{field:requestField,op:'gte',value:4},{field:requestField,op:'lte',value:6}]},actions:actions('Requested','#ffd700')},
  {id:'idle',condition:{all:[inactive,modeValid,{field:requestField,op:'eq',value:0}]},actions:[]},
  {id:'unknown',condition:{all:[inactive,modeValid]},actions:[]}
 ]}};
}
function desiredResult(s){
 const engine=s.engine||(s.profile&&s.profile.engine);
 if(!s.enabled||s.equipment===false||engine==='B47')return {api:1,op:'unregister',appId,ruleId:resultRuleId};
 if(s.equipment!==true||engine!=='B57')return null;
 const targets=notificationConfig.normalizeTargets(s.targets);
 if(!targets.length)return {api:1,op:'unregister',appId,ruleId:resultRuleId};
 const t=s.translate;
 const durationMs=notificationConfig.durationMs(s.durationSeconds);
 const resultAction=(target,label,color)=>({type:'notification',name:target,payload:{durationMs,ttlMs:10000,segments:[{text:t(label),color,blinkMs:0}]}});
 const resultActions=(label,color)=>targets.map(target=>resultAction(target,label,color));
 const modeValid={field:mode,op:'ne',value:4294967295};
 const inactive={field:mode,op:'bitClear',value:2};
 const requestZero={field:requestField,op:'eq',value:0};
 // 0xFFFF is rejected as the 2-byte all-FF sentinel until the counter's real
 // unavailable value is verified on a vehicle. Valid values stay 0..65534.
 const countValid={field:countField,op:'lt',value:COUNT_SENTINEL};
 const delta=(value)=>({field:countField,op:'deltaEq',variable:'regenCount',value});
 const WAIT_MS=120000;
 const fields=[
  {name:requestField,freshnessMs:5000},
  {name:mode,freshnessMs:5000},
  {name:countField,freshnessMs:60000,optional:true},
  {name:tempField,freshnessMs:10000,optional:true}
 ];
 const newSample=(value,delayMs)=>Object.assign({field:countField,op:'deltaEq',variable:'regenCount',value,afterStateEntry:true},
  delayMs===undefined?{}:{minStateAgeMs:delayMs});
 const completed={id:'completed',condition:{all:[requestZero,inactive,modeValid,countValid,newSample(1)]},from:['pending'],requireFrom:true,actions:resultActions('Regeneration completed successfully','#23dc5a'),capture:{tempEnd:tempField}};
 const interrupted={id:'interrupted',condition:{all:[requestZero,inactive,modeValid,countValid,newSample(0,WAIT_MS)]},from:['pending'],requireFrom:true,actions:resultActions('Regeneration interrupted','#ff2a2a'),capture:{tempEnd:tempField}};
 const active={id:'active',condition:{all:[{field:mode,op:'bitSet',value:2},modeValid,countValid]},from:['idle','requested','unknown'],actions:[],capture:{regenCount:countField,tempStart:tempField},track:{tempPeak:{field:tempField,mode:'max'}}};
 const pending={id:'pending',condition:{all:[inactive,modeValid]},from:['active'],requireFrom:true,entryTimeFrom:[mode,requestField],actions:[]};
 const requested={id:'requested',condition:{all:[inactive,modeValid,{field:requestField,op:'gte',value:4},{field:requestField,op:'lte',value:6}]},actions:[]};
 const idle={id:'idle',condition:{all:[inactive,modeValid,requestZero]},actions:[]};
 const unknown={id:'unknown',condition:{all:[inactive,modeValid]},actions:[]};
 // Keep the primary request/start rule independent: a missing 44B8 or 44EF sample
 // must not suppress REQUESTED/STARTED notifications.
 return {api:1,op:'register',appId,rule:{api:1,appId,ruleId:resultRuleId,fields,trigger:'state',states:[completed,interrupted,active,pending,requested,idle,unknown]}};
}
function create(log,get,send=request){let busy=false,accepted=new Map();
 async function sync(){if(busy)return;busy=true;try{const s=get();const messages=[desired(s),desiredResult(s)].filter(Boolean);for(const msg of messages){const key=msg.ruleId||(msg.rule&&msg.rule.ruleId)||msg.op;const json=JSON.stringify(msg);if(accepted.get(key)===json)continue;const reply=await send(msg);if(!reply||!reply.ok)throw Error(reply&&reply.error||'Registration rejected');accepted.set(key,json);log.info('DPF BG '+msg.op+' accepted');}}catch(e){log.warn('DPF BG registration: '+e.message);}finally{busy=false;}}
 return {sync};
}
function start(log,get,settings){if(process.env.MGU_RENDERD_SOCKET&&/mgu-emu-/.test(process.env.MGU_RENDERD_SOCKET))return;const c=create(log,get);settings.onChange(()=>c.sync());c.sync();setInterval(()=>c.sync(),1000).unref();}
module.exports={desired,desiredResult,create,start};
