'use strict';
const assert=require('assert'),fs=require('fs'),net=require('net'),os=require('os'),path=require('path');
const {serve,WIDTH,HEIGHT}=require('./service');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bmr-notification-'));
const ctl=path.join(dir,'ctl.sock'),renderer=path.join(dir,'render.sock'),packets=[];
const fake=net.createServer(c=>{
  let bytes=Buffer.alloc(0);
  const send=value=>{const body=Buffer.from(JSON.stringify(value));const h=Buffer.alloc(5);h.writeUInt32LE(body.length+1,0);h[4]=0x4a;c.write(Buffer.concat([h,body]));};
  c.on('data',part=>{
    bytes=Buffer.concat([bytes,part]);
    while(bytes.length>=5){
      const length=bytes.readUInt32LE(0)+4;if(bytes.length<length)break;
      const p=bytes.slice(0,length);
      const value=p[4]===0x4a?JSON.parse(p.slice(5).toString('utf8')):null;
      packets.push({type:p[4],value});
      if(value&&value.op==='hello')send({ev:'hello',backend:'test',targets:'panel:800x480,hud:800x480'});
      bytes=bytes.slice(length);
    }
  });
});
function request(payload){return new Promise((resolve,reject)=>{
  const c=net.createConnection(ctl);let data='';
  const bytes=Buffer.from(JSON.stringify(payload)+'\n');
  c.on('connect',()=>{
    let offset=0;
    (function send(){
      if(offset>=bytes.length)return;
      const n=Math.min(8192,bytes.length-offset);
      c.write(bytes.slice(offset,offset+n),()=>{offset+=n;setImmediate(send);});
    })();
  });
  c.on('data',chunk=>{
    data+=chunk.toString('utf8');const n=data.indexOf('\n');
    if(n>=0){c.destroy();resolve(JSON.parse(data.slice(0,n)));}
  });
  c.on('error',reject);
});}
function sleep(ms){return new Promise(resolve=>setTimeout(resolve,ms));}
function removeDir(dir){
  let entries;try{entries=fs.readdirSync(dir);}catch(_){return;}
  for(const name of entries){
    const file=path.join(dir,name);
    try{const stat=fs.lstatSync(file);if(stat.isDirectory())removeDir(file);else fs.unlinkSync(file);}catch(_){}
  }
  try{fs.rmdirSync(dir);}catch(_){}
}
(async()=>{
  await new Promise(resolve=>fake.listen(renderer,resolve));
  const tool=serve({socket:ctl,renderer,signals:false});
  await new Promise(resolve=>tool.server.once('listening',resolve));
  const data={op:'show',app:'dpf',target:'kombi',durationMs:600,blinkMs:100,repeat:2,repeatIntervalMs:100,rgba:Buffer.alloc(WIDTH*HEIGHT*4).toString('base64')};
  assert.strictEqual((await request(Object.assign({},data,{target:'panel'}))).ok,false);
  assert.strictEqual((await request(data)).status,'sent_to_renderer');
  assert.strictEqual((await request(data)).error,'busy');
  await sleep(1350);
  assert.strictEqual(packets[0].value.op,'hello');
  assert.strictEqual(packets[1].value.op,'layer');
  assert.ok(packets.filter(p=>p.type===0x46).length>=10,'multiple blink frames');
  assert.ok(packets.some(p=>p.value&&p.value.op==='drop'),'renderer drop');
  assert.strictEqual((await request({op:'status'})).active,false);
  const hudShow=Object.assign({},data,{target:'hud'});
  assert.strictEqual((await request(hudShow)).status,'sent_to_renderer');
  await sleep(700);
  assert.ok(packets.some(p=>p.value&&p.value.op==='layer'&&p.value.target==='hud'),'hud layer');
  const hudLayer=packets.filter(p=>p.value&&p.value.op==='layer'&&p.value.target==='hud').pop().value;
  assert.deepStrictEqual({x:hudLayer.x,y:hudLayer.y,w:hudLayer.w,h:hudLayer.h},{x:380,y:307,w:300,h:53},'hud place bottom-right');
  assert.strictEqual(hudLayer.contend,1,'hud layer contends for the slot');
  const text={api:1,op:'showText',target:'kombi',app:'diagnostics',id:'one',durationMs:600,ttlMs:5000,segments:[{text:'Test: ',color:'#FFFFFF',blinkMs:0},{text:'Slow',color:'#FF3030',blinkMs:250}]};
  assert.strictEqual((await request(text)).status,'queued');
  assert.strictEqual((await request(text)).status,'duplicate');
  assert.strictEqual((await request(Object.assign({},text,{id:'two'}))).status,'queued');
  assert.strictEqual((await request(data)).error,'busy');
  await sleep(1450);
  const status=await request({op:'status'});
  assert.strictEqual(status.stats.accepted,2);
  assert.strictEqual(status.stats.submitted,2);
  assert.strictEqual(status.queued,0);
  assert.strictEqual(status.active,false);
  const render=require('./text-renderer').prepare(text.segments);
  const on=render.frameAt(0),off=render.frameAt(250);
  assert.ok(!on.equals(off));
  assert.ok(off.some(v=>v>0),'static segment remains');
  assert.ok(on.equals(render.frameAt(500)));
  assert.strictEqual(render.nextAt(250),500);
  const manifest=require('./component.json');
  for(const file of manifest.files)assert.ok(fs.existsSync(path.join(__dirname,file.from)),file.from);
  assert.strictEqual(manifest.version,'0.3.5');
  assert.strictEqual(status.version,manifest.version);
  assert.strictEqual(status.rendererCheck.ok,true);
  assert.strictEqual((await request({op:'selfTest'})).rendererCheck.ok,true);
  const invalid=await request(Object.assign({},text,{id:'bad',segments:[]}));
  assert.strictEqual(invalid.code,'TEXT_PREPARE_FAILED');
  const rejected=await request({op:'status'});
  assert.strictEqual(rejected.stats.rejected,1);
  assert.strictEqual(rejected.lastError,'Invalid segments');
  assert.strictEqual(rejected.stats.accepted,2);
  // KOMBI and HUD are independent display targets: both start in the same
  // renderer cycle instead of waiting for the other target's duration.
  const dualBase={api:1,op:'showText',app:'diagnostics',durationMs:1200,ttlMs:5000,
    segments:[{text:'Both displays',color:'#FFFFFF',blinkMs:0}]};
  const dualStart=packets.length;
  assert.strictEqual((await request(Object.assign({},dualBase,{target:'kombi',id:'dual-k'}))).status,'queued');
  assert.strictEqual((await request(Object.assign({},dualBase,{target:'hud',id:'dual-h'}))).status,'queued');
  await sleep(250);
  const dualPackets=packets.slice(dualStart);
  assert.ok(dualPackets.some(p=>p.value&&p.value.op==='layer'&&p.value.target==='panel'),'kombi layer started');
  assert.ok(dualPackets.some(p=>p.value&&p.value.op==='layer'&&p.value.target==='hud'),'hud layer started while kombi still active');
  assert.ok(dualPackets.some(p=>p.type===0x46),'frame sent while both targets active');
  const dualStatus=await request({op:'status'});
  assert.deepStrictEqual(dualStatus.activeTargets.slice().sort(),['hud','kombi']);
  assert.strictEqual(dualStatus.active,true);
  assert.strictEqual(dualStatus.queued,0);
  await sleep(1400);
  const dualDone=await request({op:'status'});
  assert.strictEqual(dualDone.active,false);
  assert.strictEqual(dualDone.queued,0);
  tool.close();await new Promise(resolve=>fake.close(resolve));
  removeDir(dir);
  console.log('Notification Tool mocked renderer: passed');
})().catch(error=>{console.error(error);process.exitCode=1;fake.close();});
