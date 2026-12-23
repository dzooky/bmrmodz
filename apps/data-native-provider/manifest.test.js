'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path');
const a=require('./app.json');
assert.equal(a.id,'data-native-provider');assert.equal(a.version,'0.1.8');
const wheel=a.signals['de.bmw.body.steeringwheelcomfort.SteeringWheelClimate'];
assert.deepStrictEqual(wheel._methods,['requestHeating']);assert.equal(wheel.heatingState,'s');
assert.equal(a.mguAppStartType,'autostart');
assert.deepStrictEqual(a.signals['com.harman.infotainment.systemfunctions.tasu.tasu.InternalTasu']._methods,['sendTasuRequest']);
assert.equal(a.signals['de.bmw.infrastructure.VehicleInformation'].DataPowerTrain2,'s');
assert.equal(a.signals['de.bmw.infrastructure.VehicleCondition'].VehicleCondition,'s');
assert.equal(a.requires['bmrmodz-data-tool'],'0.1.81');
const build=fs.readFileSync(path.join(__dirname,'../../kit/tools/build.py'),'utf8');
assert(build.includes("pkg['mguAppStartType'] = spec['mguAppStartType']"));
const main=fs.readFileSync(path.join(__dirname,'main.js'),'utf8');
assert(main.indexOf('headless.start(')<main.indexOf('mgu.run('));
assert(main.includes('idriveLanguage.watch(ctx'));
assert(main.includes("G.button(cv,theme,1185,430,300,50,words[5],closeScreen,{key:'close'})"));
assert(main.includes("G.panel(cv,theme,24,44,1552,468,null)"));
assert(main.includes("brmodz_logo.png"));
assert(main.includes("qr_instagram.png"));
assert(main.includes("qr_facebook.png"));
assert(main.includes("qr_kofi.png"));
for(const file of ['brmodz_logo.png','qr_instagram.png','qr_facebook.png','qr_kofi.png']) assert.equal(fs.readFileSync(path.join(__dirname,file)).slice(0,8).toString('hex'),'89504e470d0a1a0a',file);
const releases=require('./releases');
assert.equal(a.signals['de.bmw.infotainment.hmi.hmicontext.HMIContext'].currentDisplayLanguage,'rs');
assert.equal(a.screens.length,1);assert.equal(a.settings.length,0);assert.equal(a.screens[0].coverNativeTitle,true);assert.deepStrictEqual(a.screens[0].buttons,[['BTN_CLOSE','Close']]);assert(main.includes("ctx.ui.close('MAIN')"));assert(!main.includes('process.exit('));
const locales=require('./locales');const codes=require('../osa/app.json').settings.find(s=>s.key==='language').options.map(o=>o[0]);
assert.equal(codes.length,22);assert.deepStrictEqual(Object.keys(locales).sort(),codes.sort());
for(const lines of Object.values(locales)){assert.equal(lines.length,11);assert(lines.every(s=>typeof s==='string'&&s.length>0));}
assert.deepStrictEqual(Object.keys(releases).sort(),codes.sort());
const versions=releases.en.map(item=>item[0]);
for(const code of codes){
 assert.deepStrictEqual(releases[code].map(item=>item[0]),versions,code);
 for(const [,text] of releases[code]) assert.ok(typeof text==='string'&&text.trim(),code);
}
for(const code of codes.filter(c=>c!=='en')){
 for(let i=0;i<versions.length;i++) assert.notStrictEqual(releases[code][i][1],releases.en[i][1],code+' '+versions[i]);
}
console.log('Native provider autostart manifest and supported OAP package metadata PASS');

const icon=fs.readFileSync(path.join(__dirname,'icon.png'));
assert.equal(icon.slice(0,8).toString('hex'),'89504e470d0a1a0a');
assert.equal(icon.readUInt32BE(16),128);assert.equal(icon.readUInt32BE(20),128);
