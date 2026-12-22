'use strict';
// Private adapter core. No public socket registration or native transport is enabled.
const SEATS=Object.freeze({
 frontLeftHeating:[19,0x1b,'frontLeft'],frontRightHeating:[20,0x1c,'frontRight'],
 frontLeftVentilation:[21,0x1d,'frontLeft'],frontRightVentilation:[22,0x1e,'frontRight'],
 rearLeftHeating:[23,0x22,'rearLeft'],rearRightHeating:[24,0x23,'rearRight'],
 rearLeftVentilation:[25,0x24,'rearLeft'],rearRightVentilation:[26,0x25,'rearRight']
});
const BODY='de.bmw.body.steeringwheelcomfort.SteeringWheelClimate';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function create({gate,seatRequest,wheelState,wheelOn,now=Date.now,delay=sleep}){
 let cycle=null,busy=false;
 const attempted=new Set();
 function begin(id){if(busy||typeof id!=='string'||!id||id===cycle)return false;cycle=id;attempted.clear();return true;}
 function end(){cycle=null;}
 async function run(job){
  if(!job||!cycle||busy||attempted.has(job.key))return {ok:false,status:'blocked'};
  const wheel=job.key==='steeringHeating',spec=Object.prototype.hasOwnProperty.call(SEATS,job.key)?SEATS[job.key]:null;
  if((!wheel&&!spec)||!Number.isInteger(job.level)||job.level<1||job.level>3||(wheel&&job.level!==1))return {ok:false,status:'unsupported'};
  const id=cycle,position=wheel?'frontLeft':spec[2];
  async function ready(){
   if(cycle!==id)return false;
   const g=await gate(job.key,position);
   return cycle===id&&g&&g.engineRunning===true&&g.enabled===true&&g.equipment===true&&g.belt==='latched'&&Number.isFinite(g.sampledAt)&&now()-g.sampledAt>=0&&now()-g.sampledAt<=5000;
  }
  busy=true;
  let pressed=false;
  async function req(sid,data){
   const u=await seatRequest(0x78,sid,data);
   const echo=data.slice(0,sid===0x31?3:2);
   if(!Array.isArray(u)||u[0]!==sid+0x40||!echo.every((v,i)=>u[i+1]===v))throw Error('IHKA reply invalid');
   return u;
  }
  async function level(){
   const u=await req(0x22,[0xd8,0xdb]),n=u[3+spec[0]];
   if(!Number.isInteger(n)||n<0||n>3)throw Error('IHKA level invalid');
   return n;
  }
  try{
   if(!await ready())return {ok:false,status:'gate'};
   if(wheel){
    const s=await wheelState();
    if(!s||s.coded!==true||s.available!==true||typeof s.heating!=='boolean'||!Number.isFinite(s.sampledAt)||now()-s.sampledAt<0||now()-s.sampledAt>3000)return {ok:false,status:'wheel-state'};
    if(s.heating){attempted.add(job.key);return {ok:true,status:'already-on'};}
    if(!await ready()||now()-s.sampledAt>3000)return {ok:false,status:'gate'};
    attempted.add(job.key);
    await wheelOn(BODY,'requestHeating',{requestor:[0,0,0,0,0],heating:true});
    for(let i=0;i<5;i++){
     await delay(1000);
     const v=await wheelState();
     if(v&&v.heating===true&&Number.isFinite(v.sampledAt)&&v.sampledAt>=s.sampledAt&&now()-v.sampledAt>=0&&now()-v.sampledAt<=3000)return {ok:true,status:'verified-on'};
    }
    return {ok:false,status:'unconfirmed'};
   }
   let n=await level();
   // Do not change a manually activated seat.
   if(n!==0){attempted.add(job.key);return {ok:true,status:'already-on'};}
   const seen=new Set(),payload=[1,0xa1,0x26,spec[1]];
   while(n!==job.level&&!seen.has(n)){
    if(!await ready())return {ok:false,status:'gate'};
    seen.add(n);attempted.add(job.key);pressed=true;
    try{await req(0x31,payload.concat(1));await delay(300);}
    finally{await req(0x31,payload.concat(0));}
    let next=n;
    for(const ms of [350,500,700]){await delay(ms);next=await level();if(next!==n)break;}
    if(next===n)throw Error('IHKA level unchanged');
    n=next;
   }
   if(n!==job.level)throw Error('IHKA target not reached');
   if(pressed){await req(0x31,[2,0xa1,0x26]);pressed=false;}
   return {ok:true,status:'verified-level'};
  }catch(e){return {ok:false,status:'failed'};}
  finally{
   if(pressed){try{await req(0x31,[1,0xa1,0x26,spec[1],0]);}catch(_){}try{await req(0x31,[2,0xa1,0x26]);}catch(_){}}
   busy=false;
  }
 }
 return {begin,end,run};
}
module.exports={create};
