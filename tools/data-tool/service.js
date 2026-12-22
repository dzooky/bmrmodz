'use strict';
// Experimental read-only Data Tool. No vehicle requests at boot or from status.
// Every read requires a specifically allowed ECU/DID. Responses are not
// presented as verified until vehicle testing confirms them.
const fs=require('fs'), net=require('net'), path=require('path');
const {READS,getRead}=require('./profiles');
const signalEnvironment=require('./signal-environment');
const diagnosticReport=require('./diagnostic-report');
const configCheck=require('./config-check');
const {createGenerator}=require('./someip-generate');
const someipSetup=require('./someip-setup');
const someipAudit=require('./someip-audit');
const ccFeasibility=require('./cc-feasibility');
const {createRunner}=require('./signal-isolate');
const {createEngine}=require('./cds-engine');
const {createEndpoint,observePeer}=require('./secure-ipc');
const identitySurvey=require('./identity-survey');
const dataCatalog=require('./data-catalog');
const brokerSelfTest=require('./broker-self-test');
const authFeasibility=require('./auth-feasibility');
const nativePeerFeasibility=require('./native-peer-feasibility');
const SOCKET=process.env.BMRMODZ_DATA_SOCKET||'/run/bmrmodz-data-tool/ctl.sock';
const GAP_MS=200, CACHE_MS=500;
function serve(factory,socketPath,options){
  const socket=socketPath||SOCKET;
  let transport=null,queue=Promise.resolve(),lastRequest=0;
  const signalRunner=options&&options.signalRunner||createRunner();
  const generator=options&&options.generator||createGenerator();
  const osaGenerator=require('./someip-generate').createOsaGenerator();
  const ccGearGenerator=require('./someip-generate').createGearGenerator();
  const ccGearRunner=require('./cc-gear-runner').createRunner();
  const ccTasuGenerator=require('./someip-generate').createTasuGenerator();
  const ccTasuRunner=options&&options.ccTasuRunner||require('./cc-tasu-runner').createRunner();
  const ccNativeReader=options&&options.ccNativeReader||require('./cc-native-client').create();
  const ccClimateReader=options&&options.ccClimateReader||require('./cc-native-client').create({climate:true});
  const cdsEngine=options&&options.cdsEngine||createEngine({generator,osaGenerator});
  // Experimental secure listener must never be a prerequisite for legacy tool health.
  // It is disabled by default until MGU socket lifecycle/peer identity are verified.
  let secureEndpoint={inspect:()=>({present:false,mode:null,ownerOnly:false}),close:()=>{}};
  if(options&&options.secureEndpoint)secureEndpoint=options.secureEndpoint;
  else if(process.env.BMRMODZ_SECURE_IPC_EXPERIMENT==='1'){
    try{
      const raw=process.env.BMRMODZ_SECURE_IPC_TARGET_UID;
      const uid=raw===undefined?undefined:/^[1-9][0-9]*$/.test(raw)?Number(raw):NaN;
      secureEndpoint=createEndpoint(options&&options.secureSocket||process.env.BMRMODZ_SECURE_IPC_SOCKET,
        {targetUid:uid});
    }
    catch(_){/* Fail closed: no secure data endpoint, retain legacy diagnostics. */}
  }
  let schedulerTestBusy=false;
  const inflight=new Map(),cache=new Map();
  const stats={sent:0,ok:0,timeout:0,error:0,coalesced:0,cacheHits:0};
  // Passive Tool-only UDS read telemetry. Never reads ECU from status.
  // These fields do not observe independent DPF, OSA or other TASU clients.
  const readHealth={lastSuccessAt:null,lastFailureAt:null,lastError:null,
    lastEcu:null,lastDid:null,lastSource:null,lastSampleAt:null};
  function success(ecu,did,at){
    readHealth.lastSuccessAt=at;readHealth.lastSampleAt=at;
    readHealth.lastEcu=ecu;readHealth.lastDid=did;readHealth.lastSource='ecu';
  }
  function failure(error){
    readHealth.lastFailureAt=new Date().toISOString();
    // Fixed error categories only: do not expose raw transport, payload or VIN.
    readHealth.lastError=error;
  }
  function healthSnapshot(){
    const age=readHealth.lastSampleAt?Math.max(0,Date.now()-Date.parse(readHealth.lastSampleAt)):null;
    return {scope:'data-tool-uds-only',lastSuccessAt:readHealth.lastSuccessAt,
      lastFailureAt:readHealth.lastFailureAt,lastError:readHealth.lastError,
      lastEcu:readHealth.lastEcu,lastDid:readHealth.lastDid,
      lastSampleAt:readHealth.lastSampleAt,lastSource:readHealth.lastSource,sampleAgeMs:age,
      freshness:age===null?'missing':age<CACHE_MS?'fresh':'stale',
      cacheWindowMs:CACHE_MS,stats:Object.assign({},stats)};
  }
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  function read(ecu,did,withTrace){
    const group=getRead(ecu,did);
    if(!group)return Promise.resolve({ok:false,error:'ECU/DID not allowlisted'});
    const key=ecu+':'+did+(withTrace?':trace':'');
    const cached=withTrace?null:cache.get(key);
    if(cached&&Date.now()-cached.at<CACHE_MS){stats.cacheHits++;readHealth.lastSource='cache';return Promise.resolve(Object.assign({cached:true},cached.reply));}
    if(inflight.has(key)){stats.coalesced++;return inflight.get(key);}
    const request=queue.then(async()=>{
      const remaining=lastRequest+GAP_MS-Date.now();
      if(remaining>0)await sleep(remaining);
      lastRequest=Date.now();
      stats.sent++;
      const trace=withTrace?{}:null;
      const attach=result=>withTrace?Object.assign(result,{trace}):result;
      try {
        if(!transport)transport=factory();
        const reply=await transport.read(ecu,did,trace);
        if(!reply){stats.timeout++;failure('No matching response');return attach({ok:false,error:'No matching response',ecu,did});}
        if(reply[0]===0x7f){stats.error++;failure('UDS negative response');return attach({ok:false,error:'UDS negative response',ecu,did,nrc:reply[2]});}
        if(reply[0]!==0x62||reply[1]!==did>>8||reply[2]!==(did&255)){stats.error++;failure('Unexpected response');return attach({ok:false,error:'Unexpected response',ecu,did});}
        stats.ok++;
        const result={ok:true,ecu,did,group,uds:reply,at:new Date().toISOString()};
        success(ecu,did,result.at);
        if(!withTrace)cache.set(key,{at:Date.now(),reply:result});
        return attach(result);
      }catch(e){stats.error++;
        const category=e&&e.message==='TASU rejected request'?'TASU rejected request':'Transport or TASU command error';
        failure(category);
        return attach({ok:false,ecu,did,error:withTrace?category:String(e&&e.message||e)});
      }
    });
    queue=request.then(()=>{},()=>{});
    inflight.set(key,request);
    request.then(()=>inflight.delete(key),()=>inflight.delete(key));
    return request;
  }
  // Manual TASU lifecycle experiment. No vehicle request is sent on open/close.
  // Serialized with UDS reads so closing cannot interrupt a queued Tool request.
  function tasuIdleProbe(mode){
    if(mode!=='open'&&mode!=='close')return Promise.resolve({ok:false,error:'Unsupported TASU probe mode'});
    const operation=queue.then(async()=>{
      try{
        if(mode==='open'){
          if(!transport)transport=factory();
          // Only create the helper and subscribe to TASU; do not call read().
          await transport.init();
          return {ok:true,mode:'open',transportReady:!!transport.ready,vehicleReads:0};
        }
        if(transport&&transport.close)transport.close();
        transport=null;
        return {ok:true,mode:'close',transportReady:false,vehicleReads:0};
      }catch(e){
        if(mode==='open'){
          try{if(transport&&transport.close)transport.close();}catch(_){}
          transport=null;
        }
        return {ok:false,mode,error:'TASU lifecycle probe failed',transportReady:!!(transport&&transport.ready),vehicleReads:0};
      }
    });
    queue=operation.then(()=>{},()=>{});
    return operation;
  }
  // Explicit-only front contact test; queued with all existing Tool reads.
  function ccFrontContact(contact){
    const op=queue.then(async()=>{
      if(!transport)transport=factory();
      if(typeof transport.readFrontContact!=='function')return {ok:false,error:'Unsupported adapter'};
      const state=await transport.readFrontContact(contact);
      return {ok:state===0||state===1,state:state===1?'latched':state===0?'unlatched':'unknown'};
    }).catch(e=>({ok:false,error:String(e.message||e).slice(0,120)}));
    queue=op.then(()=>{},()=>{});
    return op;
  }
  // Manual-only native TASU experiment through the same service queue.
  // Never register in the public data API before actual service permissions
  // and both fixed contacts have been validated in a real vehicle.
  function ccTasuProbe(){
    const operation=queue.then(async()=>{
      const ready=ccTasuGenerator.inspect();
      if(!ready.ok)return {ok:false,stage:'config-not-generated',
        accessVerified:false,config:ready.stage||'unavailable'};
      return ccTasuRunner.run();
    }).catch(()=>({ok:false,stage:'probe-error',accessVerified:false}));
    queue=operation.then(()=>{},()=>{});
    return operation;
  }
  const publicRuntime=require('./public-runtime').createRuntime(read,cdsEngine);
  const capabilities=()=>({
    uds:{mode:'read-only-experimental',reads:READS,controls:'not implemented'},
    signals:{mode:'demand-driven-experimental',stagingOnly:true,aclRegistration:'unverified',fields:['oil','coolant','rpm']},
    background:{mode:'on-demand-only',reason:'No unattended ECU polling in feasibility build'}
  });
  try{fs.mkdirSync(path.dirname(socket),{recursive:true});}catch(e){if(e.code!=='EEXIST')throw e;}
  try{fs.unlinkSync(socket);}catch(e){if(e.code!=='ENOENT')throw e;}
  const server=net.createServer(client=>{
    client.setEncoding('utf8');let buffer='',lines=0,apiSession=null,apiBusy=false;
    client.on('error',()=>client.destroy());
    client.on('data',async chunk=>{
      buffer+=chunk;
      if(buffer.length>8192){client.destroy();return;}
      let n;while((n=buffer.indexOf('\n'))>=0){
        if(++lines>100&&!apiSession){client.destroy();return;}
        const raw=buffer.slice(0,n);buffer=buffer.slice(n+1);let req,reply;
        try{
          req=JSON.parse(raw);
          if(!req||typeof req!=='object')throw new Error('Invalid request');
          if(apiSession||req.op==='apiHello'){
            if(apiBusy){client.destroy();return;}
            if(!apiSession)apiSession=publicRuntime.attach(client);
            if(!apiSession){client.destroy();return;}
            apiBusy=true;try{reply=await apiSession.request(req);}finally{apiBusy=false;}
          }else if(req.op==='status')reply={ok:true,tool:'bmrmodz-data-tool',version:'0.1.81',transportReady:!!(transport&&transport.ready),stats,readHealth:healthSnapshot(),capabilities:capabilities()};
          else if(req.op==='capabilities')reply={ok:true,capabilities:capabilities()};
          else if(req.op==='tasuIdleProbe')reply=await tasuIdleProbe(req.mode);
          else if(req.op==='schedulerLiveTest'){
            if(Object.keys(req).length!==1||schedulerTestBusy)reply={ok:false,error:'Fixed diagnostic test unavailable'};
            else{
              schedulerTestBusy=true;
              try{reply=await require('./scheduler-live-test').run(read);}
              finally{schedulerTestBusy=false;}
            }
          }
          else if(req.op==='schedulerProfileTest'||req.op==='schedulerMixedProfileTest'){
            if(Object.keys(req).length!==1||schedulerTestBusy)reply={ok:false,error:'Fixed diagnostic test unavailable'};
            else{
              schedulerTestBusy=true;
              try{reply=await require('./scheduler-profile-test').run(read,{cancel:()=>client.destroyed,mixed:req.op==='schedulerMixedProfileTest'});}
              finally{schedulerTestBusy=false;}
            }
          }
          else if(req.op==='schedulerCompare'){
            if(Object.keys(req).length!==1||schedulerTestBusy)reply={ok:false,error:'Fixed diagnostic test unavailable'};
            else{
              schedulerTestBusy=true;
              try{reply=await require('./scheduler-compare').run(read,()=>client.destroyed);}
              finally{schedulerTestBusy=false;}
            }
          }
          else if(req.op==='brokerPlan')reply={ok:true,broker:dataCatalog.describe()};
          else if(req.op==='brokerSelfTest'){
            // Explicit one-shot synthetic broker + local IPC loopback only.
            // No vehicle reads and no secured data gateway is enabled.
            const broker=await brokerSelfTest.run();
            // Inspect the authenticated-by-kernel *capability* of the already
            // connected diagnostics socket. This is NOT app authentication.
            // Never try binding a second Unix socket during normal diagnostics.
            const observed=observePeer(client);
            const ipc={ok:true,mode:'existing-diagnostic-connection',
              transportConfirmed:true,kernelCredentialsAvailable:observed.kernelCredentialsAvailable,
              kernelCredentialsObserved:observed.kernelCredentialsObserved,
              applicationIdentityVerified:false,productionAccessEnabled:false,
              productionDataGatewayEnabled:false,legacySocketProductionSafe:false};
            reply={ok:true,mode:'explicit-test-only',broker,ipc,
              productionAccessEnabled:false,applicationIdentityVerified:false};
          }
          else if(req.op==='authFeasibility')reply=authFeasibility.inspect({socket:client});
          else if(req.op==='nativePeerFeasibility')reply=nativePeerFeasibility.inspect();
          else if(req.op==='nativePeerProbe')reply=await require('./native-peer-runner').run(client,path.dirname(socket));
          else if(req.op==='processBoundaryProbe'){
            reply=await require('./native-process-boundary').run(client,path.dirname(socket));
            if(reply.ok===true)reply.packageSurvey=await require('./package-boundary').run(client,path.dirname(socket));
          }
          else if(req.op==='identitySurvey')reply=identitySurvey.inspectService(socket);
          else if(req.op==='securityCheck')reply={ok:true,secureSocket:secureEndpoint.inspect(),
            peerIdentityVerified:false,productionAccessEnabled:false,
            legacyDiagnosticSocket:true};
          else if(req.op==='signalEnvironment')reply=signalEnvironment.inspect();
          else if(req.op==='configCheck')reply=configCheck.inspect();
          else if(req.op==='someipSetup')reply=someipSetup.inspect();
          else if(req.op==='someipAudit')reply=someipAudit.inspect();
          else if(req.op==='cdsStatus'&&Object.keys(req).length===1)reply=cdsEngine.status();
          else if(req.op==='cdsDemand')reply=cdsEngine.demand(req.consumer);
          else if(req.op==='cdsSnapshot')reply=cdsEngine.snapshot(req.consumer);
          else if(req.op==='cdsRelease')reply=cdsEngine.release(req.consumer);
          else if(req.op==='osaSignalGenerate'&&Object.keys(req).length===1)reply=await osaGenerator.run();
          else if(req.op==='someipGenerate')reply=await generator.run();
          else if(req.op==='someipGenerated')reply=generator.inspect();
          else if(req.op==='ccPlan')reply=ccFeasibility.plan();
          else if(req.op==='ccTasuGenerate'&&Object.keys(req).length===1)reply=await ccTasuGenerator.run();
          else if(req.op==='ccTasuProbe'&&Object.keys(req).length===1)reply=await ccTasuProbe();
          else if(req.op==='ccClimateSnapshot'&&Object.keys(req).length===1){
            const task=queue.then(()=>ccClimateReader.snapshot());
            queue=task.then(()=>{},()=>{});
            reply=await task;
          }
          else if(req.op==='ccNativeSnapshot'&&Object.keys(req).length===1){
            // Serialized with other Tool vehicle requests; no unsolicited polling.
            const task=queue.then(()=>ccNativeReader.snapshot());
            queue=task.then(()=>{},()=>{});
            reply=await task;
          }
          else if(req.op==='ccGearSourceAudit'&&Object.keys(req).length===1)reply=require('./cc-generator-audit').inspect();
           else if(req.op==='ccAccessAudit'&&Object.keys(req).length===1)reply=require('./cc-access-audit').inspect();
          else if(req.op==='ccGearGenerate'&&Object.keys(req).length===1)reply=await ccGearGenerator.run();
          else if(req.op==='ccGearProbe'&&Object.keys(req).length===1)reply=await ccGearRunner.run();
          else if(req.op==='ccFrontContact'&&Object.keys(req).length===2&&(req.contact===1||req.contact===2))reply=await ccFrontContact(req.contact);
          else if(req.op==='report')reply=diagnosticReport.create({version:'0.1.81',transportReady:!!(transport&&transport.ready),stats,capabilities:capabilities()});
          else if(req.op==='signalStaging' && req.mode==='sample')reply=await signalRunner.run('staging',req.field);
          else if(req.op==='signalNative' && req.mode==='load')reply=await signalRunner.run('load');
          else if(req.op==='signalNative' && req.mode==='sample')reply=await signalRunner.run('sample',req.field);
          else if(req.op==='readTrace'&&((req.ecu===0x12&&req.did===0x44BB)||(req.ecu===0x18&&req.did===0x6000)))reply=await read(req.ecu,req.did,true);
          else if(req.op==='read'&&Number.isInteger(req.ecu)&&Number.isInteger(req.did))reply=await read(req.ecu,req.did);
          else reply={ok:false,error:'Unsupported request'};
        }catch(e){reply={ok:false,error:String(e.message||e)};}
        if(!client.destroyed)client.write(JSON.stringify(reply)+'\n');
      }
    });
  });
  server.listen(socket,()=>fs.chmodSync(socket,0o666));
  function close(){publicRuntime.close();secureEndpoint.close();cdsEngine.close();server.close();if(transport&&transport.close)transport.close();try{fs.unlinkSync(socket);}catch(_){}}
  return {server,read,close,stats};
}
if(require.main===module){
  const instance=serve(()=>require('./transport').createTransport());
  process.on('SIGTERM',()=>{instance.close();process.exit(0);});
  process.on('SIGINT',()=>{instance.close();process.exit(0);});
}
module.exports={serve};
