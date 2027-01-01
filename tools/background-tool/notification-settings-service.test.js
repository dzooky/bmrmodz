'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { serve } = require('./service');
const notificationSettings = require('./notification-settings');

function ask(socket, req) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let raw = '';
    c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
    c.on('data', x => { raw += x; });
    c.on('end', () => { try { resolve(JSON.parse(raw)); } catch (e) { reject(e); } });
    c.on('error', reject);
  });
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function cleanup(dir) {
  for (const name of fs.readdirSync(dir)) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-notify-policy-'));
  const socket = path.join(dir, 'ctl.sock');
  const nt = path.join(dir, 'nt.sock');
  const received = [];
  const fake = net.createServer(c => {
    let raw = '';
    c.on('data', x => {
      raw += x;
      const n = raw.indexOf('\n');
      if (n < 0) return;
      received.push(JSON.parse(raw.slice(0, n)));
      c.end(JSON.stringify({ ok: true, status: 'queued' }) + '\n');
    });
  });
  await new Promise(r => fake.listen(nt, r));
  const store = notificationSettings.create({ file: path.join(dir, 'notification-settings.json'), root: path.join(dir, 'missing-oap') });
  const connect = async () => ({
    close() {},
    async request(r) {
      if (r.op === 'catalog') return { ok: true, fields: [{ name: 'dpf.b57.request', minFreshnessMs: 5000 }] };
      if (r.op === 'snapshot') return { ok: true, active: true, fields: { 'dpf.b57.request': { valid: true, raw: 0, sampledAt: new Date().toISOString() } } };
      return { ok: true };
    }
  });
  const s = serve({ socket, state: path.join(dir, 'rules.json'), notificationSocket: nt, connect, notificationSettings: store });
  await new Promise(r => s.server.once('listening', r));
  const action = target => ({
    type: 'notification', name: target,
    payload: { durationMs: 6000, ttlMs: 10000, segments: [{ text: 'Policy', color: '#00FF00', blinkMs: 0 }] }
  });
  const rule = ruleId => ({
    api: 1, appId: 'dpf', ruleId,
    fields: [{ name: 'dpf.b57.request', freshnessMs: 5000 }],
    condition: { field: 'dpf.b57.request', op: 'gte', value: 0 },
    trigger: 'once', actions: [action('kombi'), action('hud')]
  });
  try {
    const status = await ask(socket, { api: 1, op: 'status' });
    assert.ok(status.features.includes('notification-settings'));

    // Global settings operations and validation.
    const initial = await ask(socket, { api: 1, op: 'notificationSettings' });
    assert.strictEqual(initial.ok, true);
    assert.strictEqual(initial.api, 1);
    assert.deepStrictEqual(initial.settings, notificationSettings.defaults());
    for (const bad of [
      { api: 1, op: 'setNotificationSetting', app: 'spritmonitor', target: 'kombi', value: 3 },
      { api: 1, op: 'setNotificationSetting', app: 'osa-dev', target: 'kombi', value: 3 },
      { api: 1, op: 'setNotificationSetting', app: 'osa', target: 'cluster', value: 3 },
      { api: 1, op: 'setNotificationSetting', app: 'osa', target: 'kombi', value: 6 },
      { api: 1, op: 'setNotificationSetting', app: 'osa', target: 'kombi', value: 2.5 },
      { api: 1, op: 'notificationSettings', extra: true }
    ]) {
      const reply = await ask(socket, bad);
      assert.strictEqual(reply.ok, false, JSON.stringify(bad));
    }

    // dpf: KOMBI disabled, HUD 2 seconds -> only HUD is delivered and duration is overridden.
    let saved = await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'kombi', value: 0 });
    assert.strictEqual(saved.ok, true);
    saved = await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'hud', value: 2 });
    assert.strictEqual(saved.ok, true);
    assert.deepStrictEqual(saved.settings.apps.dpf, { kombi: 0, hud: 2 });
    assert.deepStrictEqual(saved.settings.apps.osa, { kombi: 0, hud: 0 }, 'changes stay independent');
    assert.deepStrictEqual(saved.settings.apps['app-update-manager'], { kombi: 3, hud: 3 }, 'changes stay independent');

    assert.strictEqual((await ask(socket, { api: 1, op: 'register', appId: 'dpf', rule: rule('r1') })).ok, true);
    await sleep(2300);
    assert.strictEqual(received.length, 1);
    assert.strictEqual(received[0].app, 'dpf');
    assert.strictEqual(received[0].target, 'hud');
    assert.strictEqual(received[0].durationMs, 2000);
    assert.ok(received[0].ttlMs >= 7000);
    assert.strictEqual((await ask(socket, { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'r1' })).ok, true);

    // Separate application/target values: dpf KOMBI 5, HUD 4 -> both delivered with own durations.
    await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'kombi', value: 5 });
    await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'hud', value: 4 });
    assert.strictEqual((await ask(socket, { api: 1, op: 'register', appId: 'dpf', rule: rule('r2') })).ok, true);
    await sleep(2300);
    assert.strictEqual(received.length, 3);
    const byTarget = {};
    for (const item of received.slice(1)) byTarget[item.target] = item.durationMs;
    assert.deepStrictEqual(byTarget, { kombi: 5000, hud: 4000 });
    assert.strictEqual((await ask(socket, { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'r2' })).ok, true);

    // Both disabled -> nothing delivered; rule stays healthy.
    await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'kombi', value: 0 });
    await ask(socket, { api: 1, op: 'setNotificationSetting', app: 'dpf', target: 'hud', value: 0 });
    assert.strictEqual((await ask(socket, { api: 1, op: 'register', appId: 'dpf', rule: rule('r3') })).ok, true);
    await sleep(2300);
    assert.strictEqual(received.length, 3);
    const health = await ask(socket, { api: 1, op: 'status' });
    assert.strictEqual(health.failures, 0);
  } finally {
    s.close();
    await new Promise(r => s.server.once('close', r));
    await new Promise(r => fake.close(r));
    cleanup(dir);
  }
  console.log('Central notification settings API and rule delivery policy checks PASS');
})().catch(e => { console.error(e); process.exitCode = 1; });
