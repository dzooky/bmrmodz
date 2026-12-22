'use strict';
const assert=require('assert'),fs=require('fs');
const app=require('./app.json'),source=fs.readFileSync(__dirname+'/main.js','utf8');
assert.strictEqual(app.version,'0.1.117');
assert.strictEqual(app.requires['bmrmodz-background-tool'],'0.3.16')
assert.strictEqual(app.requires['bmrmodz-notification'],'0.3.5');
assert.strictEqual(app.requires['bmrmodz-data-tool'],'0.1.81');
assert.ok(!app.settings.some(s=>['experimentalDataTool','compareSoot'].includes(s.key)));
assert.ok(!Object.keys(app.signals).some(k=>k.includes('InternalTasu')));
assert.ok(source.includes("const TABS = ['Overview', 'Detail', 'Settings', 'About']"));
assert.ok(source.includes('await managed.poll(pageVisible)'));
assert.ok(!/ReadOnlyDiag|link\.physical|renderDiagnostics|compareSoot|experimentalDataTool/.test(source));
assert.ok(source.includes('mode.validityMs')&&source.includes('request.validityMs'));
console.log('DPF managed-only source and validity PASS');
