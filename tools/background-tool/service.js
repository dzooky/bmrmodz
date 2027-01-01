'use strict';
const fs=require('fs'),net=require('net'),path=require('path');
const publicApi=require('./public-api'),crypto=require('crypto');
const {createRuntime}=require('./runtime'),{createStore}=require('./store');
const {createClimateRuntime}=require('./climate-runtime');
const {create:createNativeClimateTransport}=require('./climate-native-client');
const {create:createClimateSource}=require('./climate-source');
const {create:createClimateRegistration}=require('./climate-registration');
const {create:createStoreNotifyTest}=require('./store-notify-test');
const installedAppsDetector=require('./installed-apps');
const notificationSettingsModule=require('./notification-settings');
const equipmentModule=require('./equipment');
const activationTelemetryModule=require('./activation-telemetry');
const activationTelemetryProof=require('./activation-telemetry-proof');
const telemetrySettingsModule=require('./telemetry-settings');
const DEFAULT_CONNECTION_TIMEOUT_MS=2500;
const RELOAD_CONNECTION_TIMEOUT_MS=20000;
function serve({socket,state,connect,climate,climateRegistration,notificationSocket='/run/bmrmodz-notification/ctl.sock',armMs=15000,storeNotify,installedApps,notificationSettings,equipment,telemetry,telemetrySettings,authorizeTelemetryApp,telemetryProof,now}){
 const settingsStore=notificationSettings||notificationSettingsModule.create({file:path.join(path.dirname(state),'notification-settings.json')});
 const telemetrySettingsStore=telemetrySettings||telemetrySettingsModule.create({file:path.join(path.dirname(state),'telemetry-settings.json')});
 function telemetryEnabled(){try{return telemetrySettingsStore.enabled()===true;}catch(_){return false;}}
 const telemetryStore=telemetry||activationTelemetryModule.create({file:path.join(path.dirname(state),'activation-telemetry.json'),consent:telemetryEnabled});
 const proofReader=typeof telemetryProof==='function'?telemetryProof:activationTelemetryProof.readProof;
 function telemetryNow(){try{const value=typeof now==='function'?now():now;return typeof value==='number'&&Number.isFinite(value)?value:Date.now();}catch(_){return Date.now();}}
 function authorizeTelemetryAppId(appId){
  if(typeof authorizeTelemetryApp==='function'){try{return authorizeTelemetryApp(appId)===true;}catch(_){return false;}}
  return activationTelemetryModule.authorizedAppId(appId);
 }
 function currentActivationId(){
  if(!storeNotify||typeof storeNotify.activationId!=='function')return null;
  try{const id=storeNotify.activationId();return typeof id==='string'&&id?id:null;}catch(_){return null;}
 }
 function handleAppLaunch(req){
  const keys=Object.keys(req);
  if(keys.length!==5||keys.indexOf('api')<0||keys.indexOf('op')<0||keys.indexOf('appId')<0||
     keys.indexOf('directory')<0||keys.indexOf('token')<0)return {ok:false,error:'INVALID_REQUEST'};
  if(typeof req.appId!=='string'||!activationTelemetryModule.validAppId(req.appId))return {ok:false,error:'INVALID_APP_ID'};
  if(typeof req.directory!=='string'||!req.directory||req.directory.length>240||
     typeof req.token!=='string'||!activationTelemetryProof.TOKEN.test(req.token))return {ok:false,error:'INVALID_REQUEST'};
  if(!telemetryEnabled())return {ok:false,error:'TELEMETRY_DISABLED'};
  if(!authorizeTelemetryAppId(req.appId))return {ok:false,error:'APP_NOT_AUTHORIZED'};
  let proof;
  try{proof=proofReader(req.directory);}catch(_){return {ok:false,error:'PROOF_REJECTED'};}
  if(!proof||typeof proof!=='object'||Array.isArray(proof)||typeof proof.appId!=='string')return {ok:false,error:'PROOF_REJECTED'};
  if(proof.appId!==req.appId)return {ok:false,error:'APP_NOT_AUTHORIZED'};
  if(!activationTelemetryProof.validateProof(proof,req.appId,telemetryNow())||
     !activationTelemetryProof.tokenMatches(req.token,proof.token))return {ok:false,error:'PROOF_REJECTED'};
  const activationId=currentActivationId();
  if(!activationId)return {ok:false,error:'ACTIVATION_UNAVAILABLE'};
  let result;
  try{result=telemetryStore.recordLaunch(req.appId,activationId);}catch(_){return {ok:false,error:'TELEMETRY_UNAVAILABLE'};}
  if(!result||result.ok!==true)return {ok:false,error:(result&&result.error)||'TELEMETRY_UNAVAILABLE'};
  return {ok:true,api:1};
 }
 function telemetrySettingsReply(){
  try{return {ok:true,api:1,version:1,enabled:telemetrySettingsStore.enabled()===true};}catch(_){return {ok:false,error:'TELEMETRY_SETTINGS_UNAVAILABLE'};}
 }
 function setTelemetryConsent(req){
  const keys=Object.keys(req);
  if(keys.length!==3||keys.indexOf('api')<0||keys.indexOf('op')<0||keys.indexOf('enabled')<0||typeof req.enabled!=='boolean')return {ok:false,error:'INVALID_TELEMETRY_CONSENT'};
  let next;
  try{next=telemetrySettingsStore.setEnabled(req.enabled);}catch(_){return {ok:false,error:'TELEMETRY_SETTINGS_UNAVAILABLE'};}
  if(next.enabled===true){
   const activationId=currentActivationId();
   if(activationId&&telemetryStore&&typeof telemetryStore.beginActivation==='function'){
    try{telemetryStore.beginActivation(activationId);}catch(_){/* counting starts on the next launch if current activation cannot be started */}
   }
  }
  return {ok:true,api:1,version:1,enabled:next.enabled===true};
 }
 function centralValue(app,target){
  if(notificationSettingsModule.APPS.indexOf(app)<0||notificationSettingsModule.TARGETS.indexOf(target)<0)return null;
  try{const row=settingsStore.resolve(app);return row&&Number.isInteger(row[target])?row[target]:null;}catch(e){return null;}
 }
 let testUntil=0,testHits=0,testArmAt=0,testId='',notificationAccepted=0,notificationError='';
 function notify(payload){return new Promise((resolve,reject)=>{const c=net.createConnection(notificationSocket);let raw='',done=false;const finish=(e,v)=>{if(done)return;done=true;c.destroy();if(e)reject(e);else resolve(v);};c.setTimeout(2500,()=>finish(Error('Notification timeout')));c.on('error',finish);c.on('end',()=>finish(Error('Notification closed')));c.on('connect',()=>c.write(JSON.stringify(payload)+'\n'));c.on('data',x=>{raw+=x.toString('utf8');if(raw.length>8192)return finish(Error('Reply too large'));const n=raw.indexOf('\n');if(n>=0){try{finish(null,JSON.parse(raw.slice(0,n)));}catch(e){finish(e);}}});});}
 const rt=createRuntime({store:createStore(state),connect,climate:climate&&createClimateRuntime(Object.assign({transport:createNativeClimateTransport()},climate)),dispatch:async(a,k)=>{if(k==='diagnostics:reference'&&a.type==='notification'&&a.name==='kombi'&&Date.now()<testUntil){testHits++;try{const reply=await notify(Object.assign({},a.payload,{api:1,op:'showText',app:'background-test',id:testId,target:'kombi'}));if(!reply||!reply.ok||reply.status!=='queued')throw Error(reply&&reply.error||'Notification not queued');notificationAccepted++;}catch(e){notificationError=String(e.message||e);throw e;}return;}if(k==='diagnostics:reference')throw Error('Test inactive');
 const app=k.split(':')[0];if(!publicApi.appId(app))throw Error('Invalid app');
 const payload=Object.assign({},publicApi.notification(a));
 const central=centralValue(app,a.name);
 if(central===0)return; // Disabled for this application and target.
 if(Number.isInteger(central)&&central>0){payload.durationMs=central*1000;payload.ttlMs=Math.max(payload.ttlMs,payload.durationMs+1000);}
 const reply=await notify(Object.assign({},payload,{api:1,op:'showText',app,id:crypto.randomBytes(16).toString('hex'),target:a.name==='hud'?'hud':'kombi'}));if(!reply||!reply.ok||reply.status!=='queued')throw Error(reply&&reply.error||'Notification not queued');}});
 // Never resume an experimental test after restart.
 rt.request({api:1,op:'unregister',ruleId:'reference'},'diagnostics');
 const stopTest=()=>{if(testUntil){testArmAt=0;rt.request({api:1,op:'unregister',ruleId:'reference'},'diagnostics');testUntil=0;}};
 const expiry=setInterval(()=>{try{
 if(testUntil&&Date.now()>=testUntil)stopTest();
 else if(testArmAt&&Date.now()>=testArmAt){testArmAt=0;
 rt.request({api:1,op:'register',rule:{api:1,appId:'diagnostics',ruleId:'reference',fields:[{name:'dpf.b57.request',freshnessMs:5000}],condition:{field:'dpf.b57.request',op:'gte',value:0},trigger:'once',actions:[{type:'notification',name:'kombi',payload:{durationMs:6000,ttlMs:10000,segments:[{text:'Background test: ',color:'#FFFFFF',blinkMs:0},{text:'OK',color:'#00FF00',blinkMs:0}]}}]}},'diagnostics');
 }
 }catch(e){notificationError=String(e.message||e);}},1000);
 function installedAppsStatus(){
  try{
   const detector=installedApps||installedAppsDetector;
   const value=typeof detector==='function'?detector():detector.read();
   if(!value||typeof value!=='object')return installedAppsDetector.unavailable();
   return value;
  }catch(e){return installedAppsDetector.unavailable();}
 }
 function handle(req){
  if(!req||req.api!==1)return {ok:false,error:'INVALID_REQUEST'};
  if(req.op==='registerClimate'&&climateRegistration)return climateRegistration.register(req);
  if(req.op==='registerStoreNotifyTest'&&storeNotify)return storeNotify.register(req);
  if(req.op==='telemetrySettings'){
   if(Object.keys(req).length!==2)return {ok:false,error:'INVALID_REQUEST'};
   return telemetrySettingsReply();
  }
  if(req.op==='setTelemetryConsent')return setTelemetryConsent(req);
  if(req.op==='appLaunch')return handleAppLaunch(req);
  if(req.op==='notificationSettings'){
   if(Object.keys(req).length!==2)return {ok:false,error:'INVALID_REQUEST'};
   try{return {ok:true,api:1,version:1,settings:settingsStore.get()};}catch(e){return {ok:false,error:'NOTIFICATION_SETTINGS_UNAVAILABLE'};}
  }
  if(req.op==='setNotificationSetting'){
   if(Object.keys(req).some(k=>['api','op','app','target','value'].indexOf(k)<0)||
      notificationSettingsModule.APPS.indexOf(req.app)<0||notificationSettingsModule.TARGETS.indexOf(req.target)<0||
      !Number.isInteger(req.value)||notificationSettingsModule.VALUES.indexOf(req.value)<0)return {ok:false,error:'INVALID_NOTIFICATION_SETTING'};
   try{return {ok:true,api:1,settings:settingsStore.set(req.app,req.target,req.value)};}catch(e){return {ok:false,error:'NOTIFICATION_SETTINGS_UNAVAILABLE'};}
  }
  if(req.op==='equipment'){
   if(Object.keys(req).length!==2)return {ok:false,error:'INVALID_REQUEST'};
   const source=equipment&&typeof equipment.read==='function'?equipment:equipmentModule;
   return Promise.resolve().then(()=>source.read()).then(result=>Object.assign({ok:true,api:1},result)).catch(e=>({
    ok:true,api:1,status:'error',kombiAvailable:null,hudAvailable:null,lastSuccessAt:null,cached:null,source:null,error:String(e.message||e)
   }));
  }
  if(req.op==='reloadEquipment'){
   if(Object.keys(req).length!==2)return {ok:false,error:'INVALID_REQUEST'};
   const source=equipment&&typeof equipment.reload==='function'?equipment:(equipment?null:equipmentModule);
   if(!source)return {ok:true,api:1,fresh:false,available:false,error:'Equipment reload unavailable'};
   return Promise.resolve().then(()=>source.reload()).then(result=>{
    const value=result&&typeof result==='object'?result:{};
    const fresh=value.fresh===true&&value.available===true;
    const error=fresh?null:(typeof value.error==='string'&&value.error?value.error:'Vehicle order not refreshed');
    return {ok:true,api:1,fresh:fresh,available:fresh,error:error};
   }).catch(e=>({ok:true,api:1,fresh:false,available:false,error:String(e&&e.message||e)}));
  }
  if(Object.prototype.hasOwnProperty.call(req,'appId')){try{return publicApi.request(req,rt);}catch(e){return {ok:false,error:String(e.message||e).slice(0,180)};}}
  if(Object.keys(req).length!==2)return {ok:false,error:'INVALID_REQUEST'};
  if(req.op==='status')return Object.assign(rt.health(),{features:['external-pending-restart','stable-recovery','gear-p-restart-guard','installed-apps','notification-settings','vehicle-equipment','equipment-reload','activation-telemetry'],installedApps:installedAppsStatus(),telemetry:{enabled:telemetryEnabled()},testActive:testUntil>Date.now(),testHits,testRemainingMs:Math.max(0,testUntil-Date.now()),armRemainingMs:Math.max(0,testArmAt-Date.now()),notificationAccepted,notificationError},storeNotify&&typeof storeNotify.infoStatus==='function'?{storeNotify:storeNotify.infoStatus()}:{storeNotify:null});
  if(req.op==='testStart'){
   if(testUntil>Date.now())return {ok:false,error:'TEST_ACTIVE'};
   stopTest();testHits=0;notificationAccepted=0;notificationError='';testId='bt-'+Date.now();
   testArmAt=Date.now()+armMs;testUntil=testArmAt+120000;return {ok:true};
  }
  if(req.op==='testStop'){stopTest();return {ok:true};}
  return {ok:false,error:'READ_ONLY'};
 }
 let clients=0;
 const server=net.createServer(s=>{if(clients>=8){s.destroy();return;}clients++;s.on('close',()=>clients--);s.on('error',()=>s.destroy());s.setTimeout(DEFAULT_CONNECTION_TIMEOUT_MS,()=>s.destroy());let buf='';s.setEncoding('utf8');s.on('data',chunk=>{buf+=chunk;if(Buffer.byteLength(buf,'utf8')>20000){s.destroy();return;}const n=buf.indexOf('\n');if(n<0)return;let req;try{req=JSON.parse(buf.slice(0,n));}catch(_){if(!s.destroyed)s.end(JSON.stringify({ok:false,error:'READ_ONLY'})+'\n');return;}if(req&&req.op==='reloadEquipment')s.setTimeout(RELOAD_CONNECTION_TIMEOUT_MS,()=>s.destroy());Promise.resolve().then(()=>handle(req)).then(reply=>{if(!s.destroyed){s.setTimeout(0);s.end(JSON.stringify(reply)+'\n');}},()=>{if(!s.destroyed){s.setTimeout(0);s.end(JSON.stringify({ok:false,error:'READ_ONLY'})+'\n');}});});});
 server.on('error',()=>{clearInterval(expiry);rt.close();if(storeNotify)storeNotify.close();});
 server.listen(socket,()=>{fs.chmodSync(socket,0o666);rt.start();if(storeNotify)storeNotify.start();});
 return {server,close(){clearInterval(expiry);rt.close();if(storeNotify)storeNotify.close();server.close();}};
}
if(require.main===module){
 const socket='/run/bmrmodz-background-tool/ctl.sock',state='/var/opt/bmrmodz-background-tool/rules.json';
 const {connect}=require('./data-client');
 // systemd owns the runtime directory; remove only a stale socket in that directory.
 try{if(!fs.lstatSync(socket).isSocket())throw Error('Invalid socket path');fs.unlinkSync(socket);}catch(e){if(e.code!=='ENOENT')throw e;}
 const climateRegistration=createClimateRegistration(path.join(path.dirname(state),'climate-rules.json'));
 const gearSource=require('./gear-source').create();
 const requestRestart=require('./restart-executor').create();
 const notificationSettings=notificationSettingsModule.create({file:path.join(path.dirname(state),'notification-settings.json')});
 const telemetrySettings=telemetrySettingsModule.create({file:path.join(path.dirname(state),'telemetry-settings.json')});
 const telemetry=activationTelemetryModule.create({file:path.join(path.dirname(state),'activation-telemetry.json'),
  consent:()=>{try{return telemetrySettings.enabled()===true;}catch(_){return false;}}});
 const storeNotify=createStoreNotifyTest({stateDir:path.dirname(state),
  notificationSettings,readGear:()=>gearSource.read(),requestRestart,telemetry});
 const source=createClimateSource({connect,settings:climateRegistration.settings,registrationStatus:climateRegistration.status});
 const service=serve({socket,state,connect,climateRegistration,climate:{readSnapshot:source.readSnapshot,
  createPolicy:source.createPolicy,closeSource:source.close,sourceStatus:source.status},storeNotify,notificationSettings,telemetry,telemetrySettings});
 process.on('SIGTERM',()=>service.close());
}
module.exports={serve,DEFAULT_CONNECTION_TIMEOUT_MS,RELOAD_CONNECTION_TIMEOUT_MS};
