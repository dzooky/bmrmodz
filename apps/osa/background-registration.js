'use strict';
const net=require('net');
const {warmupLabel}=require('./cluster-locales');
const notificationConfig=require('./notification-config');
const appId='osa',ruleId='oil-warm',field='engine.oilTemperature',rpm='engine.rpm';
function request(msg){return new Promise((resolve,reject)=>{
 const s=net.createConnection('/run/bmrmodz-background-tool/ctl.sock');let data='',done=false;
 function finish(e,v){if(done)return;done=true;s.destroy();if(e)reject(e);else resolve(v);}
 s.setTimeout(3000);s.on('timeout',()=>finish(Error('BG timeout')));s.on('error',finish);s.on('end',()=>finish(Error('BG closed')));
 s.on('connect',()=>s.write(JSON.stringify(msg)+'\n'));s.setEncoding('utf8');s.on('data',x=>{data+=x;if(data.length>20000)return finish(Error('Oversized reply'));const i=data.indexOf('\n');if(i>=0){try{finish(null,JSON.parse(data.slice(0,i)));}catch(e){finish(e);}}});
});}
function desired(s){
 if(!s.enabled)return {api:1,op:'unregister',appId,ruleId};
 if(s.equipment===false)return {api:1,op:'unregister',appId,ruleId};
 if(s.equipment!==true)return null; // Unknown/unavailable/error VO must preserve existing registration.
 if(!Number.isFinite(s.target)||s.target<60||s.target>100)throw Error('Invalid oil target');
 const targets=notificationConfig.normalizeTargets(s.targets);
 if(!targets.length)return {api:1,op:'unregister',appId,ruleId};
 const durationMs=notificationConfig.durationMs(s.durationSeconds);
 const action=target=>({type:'notification',name:target,payload:{durationMs,ttlMs:10000,segments:[{text:warmupLabel(s.language)+' ',color:'#ffffff',blinkMs:0},{text:String(s.target)+' °C',color:'#ffb547',blinkMs:0}]}});
 // Re-arm when the engine stops (including ramp-down below running speed) or
 // when the oil cools 2 °C below the target. The oil-cooling re-arm prevents a
 // persisted fired latch from suppressing the next drive when no RPM=0 sample
 // was observed while the head unit was asleep or the engine was off.
 const rearm={any:[{field:rpm,op:'lt',value:300},{field,op:'lte',value:s.target-2}]};
 return {api:1,op:'register',appId,rule:{api:1,appId,ruleId,fields:[{name:field,freshnessMs:5000},{name:rpm,freshnessMs:5000}],condition:{all:[{field:rpm,op:'gte',value:300},{field,op:'gte',value:s.target}]},rearm,trigger:'rising',actions:targets.map(action)}};
}
function create(log,get,send=request){let busy=false,accepted='';
 async function sync(){if(busy)return;busy=true;try{const msg=desired(get());if(!msg)return;const key=JSON.stringify(msg);if(key===accepted)return;const reply=await send(msg);if(!reply||!reply.ok)throw Error(reply&&reply.error||'Registration rejected');accepted=key;log.info('OSA BG '+msg.op+' accepted');}catch(e){log.warn('OSA BG registration: '+e.message);}finally{busy=false;}}
 return {sync};
}
function start(log,get,settings){if(process.env.MGU_RENDERD_SOCKET&&/mgu-emu-/.test(process.env.MGU_RENDERD_SOCKET))return;const c=create(log,get);settings.onChange(()=>c.sync());c.sync();setInterval(()=>c.sync(),1000).unref();}
module.exports={desired,create,start};
