'use strict';
// Single central KOMBI layer; does not guarantee restoration of factory BC slots.
const net=require('net'),fs=require('fs'),path=require('path');
const SOCKET=process.env.BMRMODZ_NOTIFICATION_SOCKET||'/run/bmrmodz-notification/ctl.sock';
const RENDERER=process.env.BMRMODZ_CLUSTER_RENDER_SOCKET||'/dev/shm/cluster-render/render.sock';
const BACKGROUND_SOCKET=process.env.BMRMODZ_BACKGROUND_TOOL_SOCKET||'/run/bmrmodz-background-tool/ctl.sock';
const VERSION='0.3.7';
const WIDTH=430,HEIGHT=76,MAX_REQUEST=256*1024;
const TARGETS=['kombi','hud'];
// Applications whose notification target and display duration are managed centrally
// by Notification Center through Background Tool.
const CENTRAL_APPS=['osa','dpf','app-update-manager','mgu-directory'];
const CENTRAL_TIMEOUT_MS=400;
function centralSetting(socketPath,app,target){
  return new Promise(resolve=>{
    let socket=null,done=false,buffer='';
    const finish=value=>{if(done)return;done=true;try{if(socket)socket.destroy();}catch(_){}resolve(value);};
    try{socket=net.createConnection(socketPath);}catch(_){finish(null);return;}
    socket.setTimeout(CENTRAL_TIMEOUT_MS,()=>finish(null));
    socket.on('connect',()=>socket.write(JSON.stringify({api:1,op:'notificationSettings'})+'\n'));
    socket.on('data',chunk=>{
      buffer+=chunk.toString('utf8');
      if(buffer.length>8192)return finish(null);
      const n=buffer.indexOf('\n');if(n<0)return;
      try{
        const reply=JSON.parse(buffer.slice(0,n));
        const row=reply&&reply.ok===true&&reply.api===1&&reply.settings&&reply.settings.apps?reply.settings.apps[app]:null;
        const value=row&&row[target];
        finish(Number.isInteger(value)&&value>=0&&value<=5?value:null);
      }catch(_){finish(null);}
    });
    socket.on('error',()=>finish(null));socket.on('end',()=>finish(null));socket.on('close',()=>finish(null));
  });
}
// iDrive 7 scene 800x480 with the glass window 120..680 x 120..360; smaller scenes (iDrive 8 style
// "hud:353x203") are used whole. The layer is placed after cluster-render's hello names the scene.
function hudScene(targets){
  const m=/(?:^|,)\s*hud:(\d+)x(\d+)/.exec(String(targets||''));
  return m?{w:+m[1],h:+m[2]}:null;
}
function hudPlace(scene){
  if(!scene||scene.w>=800){
    const w=300,h=53;
    return {x:680-w,y:360-h,w,h};
  }
  const scale=Math.min(1,scene.w/WIDTH);
  const w=Math.round(WIDTH*scale),h=Math.round(HEIGHT*scale);
  return {x:Math.max(0,scene.w-w-4),y:Math.max(0,scene.h-h-4),w,h};
}
function packet(type,body){
  const header=Buffer.alloc(5);header.writeUInt32LE(body.length+1,0);header[4]=type;
  return Buffer.concat([header,body]);
}
function command(value){return packet(0x4a,Buffer.from(JSON.stringify(value)));}
function frame(pixels,id){
  const body=Buffer.alloc(14+pixels.length);body.writeUInt32LE(1,0);body.writeUInt32LE(id,4);
  pixels.copy(body,14);return packet(0x46,body);
}
function valid(req){
  if(!req||req.op!=='show'||!TARGETS.includes(req.target))return 'Unsupported target or operation';
  if(typeof req.app!=='string'||!/^[a-z][a-z0-9_-]{0,31}$/.test(req.app))return 'Invalid app';
  if(!Number.isInteger(req.durationMs)||req.durationMs<500||req.durationMs>15000)return 'Invalid duration';
  if(!Number.isInteger(req.blinkMs)||req.blinkMs<0||req.blinkMs>3000)return 'Invalid blink interval';
  if(!Number.isInteger(req.repeat)||req.repeat<1||req.repeat>10)return 'Invalid repeat count';
  if(!Number.isInteger(req.repeatIntervalMs)||req.repeatIntervalMs<0||req.repeatIntervalMs>60000)return 'Invalid repeat interval';
  if(req.durationMs*req.repeat+req.repeatIntervalMs*(req.repeat-1)>120000)return 'Notification too long';
  if(typeof req.rgba!=='string'||req.rgba.length!==Math.ceil(WIDTH*HEIGHT*4/3)*4)return 'Invalid frame size';
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(req.rgba))return 'Invalid frame encoding';
  return null;
}
function serve(options){
  options=options||{};
  const target=options.socket||SOCKET,renderer=options.renderer||RENDERER;
  const backgroundSocket=options.backgroundSocket||BACKGROUND_SOCKET;
  let closing=false;
  const active=Object.create(null),releasing=Object.create(null);
  const queue=[],seen=new Map(),stats={accepted:0,submitted:0,failed:0,expired:0,rejected:0,disabled:0};
  let lastError='',rendererCheck=null,targetsSeen='';
  function checkRenderer(){
    const files={};for(const name of ['text-renderer.js','canvas.js','fonts.js','fonts/bold.json','fonts/label.json','fonts/cjk.json'])files[name]=fs.existsSync(path.join(__dirname,name));
    try{for(const name of Object.keys(files))if(!files[name])throw Error('Missing '+name);
      const f=require('./text-renderer').prepare([{text:'Test',color:'#FFFFFF',blinkMs:0}]).frameAt(0);
      if(f.length!==WIDTH*HEIGHT*4||!f.some(v=>v>0))throw Error('Empty or invalid frame');
      rendererCheck={ok:true,files};
    }catch(e){rendererCheck={ok:false,files,error:String(e.message).slice(0,240)};}
    return rendererCheck;
  }
  function hudAvailable(){
    try{return fs.statSync(renderer).isSocket();}catch(_){return false;}
  }
  function rejectText(reply,error,code){stats.rejected++;lastError=String(error).slice(0,240);return reply({ok:false,error:lastError,code});}

  function busyTarget(t){return !!(active[t]||releasing[t]);}
  function drain(){
    if(closing)return;
    for(let i=0;i<queue.length;){
      const item=queue[i];
      if(item.expires<=Date.now()){queue.splice(i,1);stats.expired++;continue;}
      // One active message per display target; KOMBI and HUD are independent
      // renderer layers and start in the same turn so both are visible together.
      if(busyTarget(item.req.target)){i++;continue;}
      queue.splice(i,1);
      show(item.req,result=>{if(result.ok)stats.submitted++;else{stats.failed++;lastError=result.error||'Renderer submission failed';}},item.render);
    }
  }
  function validTextRequest(req){
    return !!(req&&req.api===1&&TARGETS.includes(req.target)&&typeof req.app==='string'&&/^[a-z][a-z0-9_-]{0,31}$/.test(req.app)&&typeof req.id==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(req.id)&&Number.isInteger(req.durationMs)&&req.durationMs>=500&&req.durationMs<=15000&&Number.isInteger(req.ttlMs)&&req.ttlMs>=1000&&req.ttlMs<=60000);
  }
  function enqueue(req,reply){
    if(!validTextRequest(req))return rejectText(reply,'Invalid text request','INVALID_REQUEST');
    if(req.target==='hud'&&!hudAvailable())return rejectText(reply,'HUD renderer unavailable','HUD_UNAVAILABLE');
    const now=Date.now(),key=req.app+':'+req.id;for(const [k,v] of seen)if(v<=now)seen.delete(k);
    if(seen.has(key))return reply({ok:true,status:'duplicate'});
    if(queue.length>=16||seen.size>=256)return rejectText(reply,'queue full','QUEUE_FULL');
    let render;try{render=require('./text-renderer').prepare(req.segments);}catch(e){return rejectText(reply,e.message,'TEXT_PREPARE_FAILED');}
    seen.set(key,now+Math.max(req.ttlMs,req.durationMs)+60000);queue.push({req,render,expires:now+req.ttlMs});stats.accepted++;reply({ok:true,status:'queued'});drain();
  }
  function enqueueWithCentralPolicy(req,reply){
    if(!validTextRequest(req)||CENTRAL_APPS.indexOf(req.app)<0)return enqueue(req,reply);
    centralSetting(backgroundSocket,req.app,req.target).then(value=>{
      if(value===0){stats.disabled++;return reply({ok:true,status:'disabled',target:req.target});}
      if(value===null)return enqueue(req,reply);
      const durationMs=value*1000;
      return enqueue(Object.assign({},req,{durationMs,ttlMs:Math.max(req.ttlMs,durationMs+5000)}),reply);
    }).catch(()=>enqueue(req,reply));
  }
  function release(targetName,session){
    const current=active[targetName];
    if(session&&current!==session)return;
    active[targetName]=null;
    if(!current)return;
    releasing[targetName]=true;
    const released=()=>{releasing[targetName]=false;drain();};
    current.timers.forEach(clearTimeout);
    if(!current.socket.destroyed){
      try{current.socket.write(command({op:'drop',ref:1}));current.socket.end();}
      catch(err){current.socket.destroy();}
      const forced=setTimeout(()=>current.socket.destroy(),1000);forced.unref();
      current.socket.once('close',()=>clearTimeout(forced));
    }
    if(current.socket.destroyed)setImmediate(released);else current.socket.once('close',released);
  }
  function show(req,reply,render){
    if(closing)return reply({ok:false,error:'busy'});
    if(!req||!TARGETS.includes(req.target))return reply({ok:false,error:'Unsupported target or operation'});
    const targetName=req.target;
    if(active[targetName]||releasing[targetName]||(!render&&queue.some(item=>item.req.target===targetName)))return reply({ok:false,error:'busy'});
    const error=render?null:valid(req);if(error)return reply({ok:false,error});
    const pixels=render?render.frameAt(0):Buffer.from(req.rgba,'base64');
    if(pixels.length!==WIDTH*HEIGHT*4)return reply({ok:false,error:'Invalid decoded frame'});
    const socket=net.createConnection(renderer),session={target:targetName,socket,timers:[],replied:false,frame:0,started:false,scene:null};
    active[targetName]=session;
    const isActive=()=>active[targetName]===session;
    function respond(value){if(!session.replied){session.replied=true;reply(value);}}
    function after(ms,fn){const timer=setTimeout(fn,ms);timer.unref();session.timers.push(timer);}
    function draw(data){
      if(!isActive()||socket.destroyed)return;
      if(socket.writableLength>WIDTH*HEIGHT*8||socket.bufferSize>WIDTH*HEIGHT*8){stats.failed++;lastError='Renderer backpressure';release(targetName,session);return;}
      session.frame=(session.frame+1)>>>0;socket.write(frame(data,session.frame));
    }
    function begin(){
      if(session.started||!isActive()||socket.destroyed)return;
      session.started=true;
      const place=req.target==='hud'?hudPlace(session.scene):{x:745,y:532,w:WIDTH,h:HEIGHT};
      const layer={op:'layer',ref:1,kind:'image',target:req.target==='hud'?'hud':'panel',
        class:'overlay',x:place.x,y:place.y,w:place.w,h:place.h,iw:WIDTH,ih:HEIGHT,exclusive:0,
        contend:req.target==='hud'?1:0};
      socket.write(command(layer));
      if(render){
        const started=Date.now();draw(pixels);
        function advance(){if(!isActive())return;const elapsed=Date.now()-started;if(elapsed>=req.durationMs)return release(targetName,session);draw(render.frameAt(elapsed));after(Math.max(1,Math.min(req.durationMs,render.nextAt(elapsed))-elapsed),advance);}
        after(Math.min(req.durationMs,render.nextAt(0)),advance);
        respond({ok:true,status:'sent_to_renderer',target:req.target});return;
      }
      const transparent=Buffer.alloc(pixels.length);
      for(let i=0;i<req.repeat;i++){
        const start=i*(req.durationMs+req.repeatIntervalMs);
        after(start,()=>draw(pixels));
        if(req.blinkMs){
          for(let offset=req.blinkMs;offset<req.durationMs;offset+=req.blinkMs)
            after(start+offset,((on)=>()=>draw(on?pixels:transparent))(Math.floor(offset/req.blinkMs)%2===0));
        }
        if(i+1<req.repeat)after(start+req.durationMs,()=>draw(transparent));
      }
      const total=req.repeat*req.durationMs+(req.repeat-1)*req.repeatIntervalMs;
      after(total,()=>{if(isActive())release(targetName,session);});
      respond({ok:true,status:'sent_to_renderer',target:req.target});
    }
    const deadline=setTimeout(()=>{
      respond({ok:false,error:'Renderer timeout'});if(isActive())release(targetName,session);
    },3000);
    deadline.unref();session.timers.push(deadline);
    socket.once('connect',()=>{
      clearTimeout(deadline);if(!isActive())return socket.destroy();
      socket.write(command({op:'hello',app:'bmrmodz-notification',proto:1}));
      // KOMBI does not depend on the scene; HUD waits for hello to learn the scene size, with a fallback.
      if(req.target!=='hud')begin();
      else after(800,()=>{if(!session.started&&isActive()){lastError='hello timeout, default HUD scene';begin();}});
    });
    let inbuf=Buffer.alloc(0);
    socket.on('data',chunk=>{
      if(!isActive())return;
      inbuf=inbuf.length?Buffer.concat([inbuf,chunk]):chunk;
      while(inbuf.length>=5){
        const len=inbuf.readUInt32LE(0);
        if(len<1||len>65536){inbuf=Buffer.alloc(0);break;}
        if(inbuf.length<4+len)break;
        const type=inbuf[4],body=inbuf.slice(5,4+len);inbuf=inbuf.slice(4+len);
        if(type!==0x4a)continue;
        let ev;try{ev=JSON.parse(body.toString('utf8'));}catch(_){continue;}
        if(ev&&ev.ev==='hello'){
          targetsSeen=String(ev.targets||'').slice(0,240);
          session.scene=hudScene(ev.targets);
          try{console.log('[notification] cluster-render targets: '+targetsSeen);}catch(_){}
          if(req.target==='hud')begin();
        }
      }
    });
    socket.once('error',err=>{
      respond({ok:false,error:'Renderer unavailable: '+(err.code||err.message)});
      if(isActive())release(targetName,session);
    });
    socket.once('close',()=>{
      if(isActive()){respond({ok:false,error:'Renderer disconnected'});release(targetName,session);}
    });
  }
  try{fs.mkdirSync(path.dirname(target));}catch(err){if(err.code!=='EEXIST')throw err;}
  try{fs.unlinkSync(target);}catch(err){if(err.code!=='ENOENT')throw err;}
  const server=net.createServer(client=>{
    client.setTimeout(4000,()=>client.destroy());
    client.setEncoding('utf8');let buffer='',processed=false;
    client.on('data',chunk=>{
      if(processed)return;buffer+=chunk;
      if(buffer.length>MAX_REQUEST){processed=true;client.end(JSON.stringify({ok:false,error:'Request too large'})+'\n');return;}
      const n=buffer.indexOf('\n');if(n<0)return;processed=true;let req;
      try{req=JSON.parse(buffer.slice(0,n));}
      catch(err){client.end(JSON.stringify({ok:false,error:'Invalid JSON'})+'\n');return;}
      const reply=value=>{if(!client.destroyed)client.end(JSON.stringify(value)+'\n');};
      if(req&&req.op==='status')return reply({ok:true,version:VERSION,api:1,rendererCheck:rendererCheck||checkRenderer(),lastError,active:TARGETS.some(t=>!!active[t]||!!releasing[t]),activeTargets:TARGETS.filter(t=>!!active[t]),target:'kombi',targets:TARGETS.slice(),hudSupported:hudAvailable(),hudScene:targetsSeen,queued:queue.length,stats:Object.assign({},stats)});
      if(req&&req.op==='selfTest')return reply({ok:true,version:VERSION,rendererCheck:checkRenderer()});
      if(req&&req.op==='showText')return enqueueWithCentralPolicy(req,reply);
      show(req,reply);
    });
    client.on('error',()=>{});
  });
  server.maxConnections=16;
  server.listen(target,()=>fs.chmodSync(target,0o666));
  function close(){
    if(closing)return;closing=true;TARGETS.forEach(t=>{if(active[t])release(t);});server.close();
    try{fs.unlinkSync(target);}catch(err){if(err.code!=='ENOENT')throw err;}
  }
  if(options.signals!==false){process.on('SIGINT',close);process.on('SIGTERM',close);}
  return {server,close};
}
if(require.main===module)serve();
module.exports={serve,valid,WIDTH,HEIGHT};
