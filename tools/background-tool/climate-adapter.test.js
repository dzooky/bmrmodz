'use strict';
const assert=require('assert'),{create}=require('./climate-adapter');
(async()=>{
 let t=10000,allowed=true,writes=0,heat=false,seat=0;
 const a=create({now:()=>t,delay:async ms=>{t+=ms;},gate:async()=>({engineRunning:true,enabled:true,equipment:true,belt:allowed?'latched':'unlatched',sampledAt:t}),
 wheelState:async()=>({coded:true,available:true,heating:heat,sampledAt:t}),
 wheelOn:async(i,m,p)=>{assert.equal(m,'requestHeating');assert.equal(p.heating,true);writes++;heat=true;},
 seatRequest:async(ecu,sid,data)=>{assert.equal(ecu,0x78);if(sid===0x22){const u=[0x62,0xd8,0xdb];u[22]=seat;return u;}if(data[4]===1){writes++;seat=seat===0?3:seat-1;}return [0x71,...data.slice(0,3)];}});
 assert.equal((await a.run({key:'steeringHeating',level:1})).ok,false);
 assert(a.begin('test'));allowed=false;
 assert.equal((await a.run({key:'steeringHeating',level:1})).status,'gate');assert.equal(writes,0);
 allowed=true;assert.equal((await a.run({key:'steeringHeating',level:1})).status,'verified-on');
 assert.equal((await a.run({key:'steeringHeating',level:1})).status,'blocked');assert.equal(writes,1);
 assert.equal((await a.run({key:'frontLeftHeating',level:2})).status,'verified-level');assert.equal(seat,2);assert.equal(writes,3);
 assert.equal((await a.run({key:'frontLeftHeating',level:2})).status,'blocked');
 assert.equal((await a.run({key:'raw',level:1})).status,'unsupported');a.end();
 assert.equal((await a.run({key:'rearLeftHeating',level:1})).status,'blocked');
 console.log('PASS climate adapter core');
})().catch(e=>{console.error(e);process.exitCode=1;});
