'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { serve } = require('./service');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmr-notification-settings-'));
const ctl = path.join(dir, 'ctl.sock');
const renderer = path.join(dir, 'render.sock');
const background = path.join(dir, 'background.sock');
let central = {
  osa: { kombi: 0, hud: 0 },
  dpf: { kombi: 0, hud: 0 },
  'app-update-manager': { kombi: 3, hud: 3 },
  'mgu-directory': { kombi: 0, hud: 0 }
};
let requests = 0;
const fakeRenderer = net.createServer(c => {
  let bytes = Buffer.alloc(0);
  const send = value => {
    const body = Buffer.from(JSON.stringify(value));
    const h = Buffer.alloc(5);
    h.writeUInt32LE(body.length + 1, 0);
    h[4] = 0x4a;
    c.write(Buffer.concat([h, body]));
  };
  c.on('data', part => {
    bytes = Buffer.concat([bytes, part]);
    while (bytes.length >= 5) {
      const length = bytes.readUInt32LE(0) + 4;
      if (bytes.length < length) break;
      const p = bytes.slice(0, length);
      const value = p[4] === 0x4a ? JSON.parse(p.slice(5).toString('utf8')) : null;
      if (value && value.op === 'hello') send({ ev: 'hello', backend: 'test', targets: 'panel:800x480,hud:800x480' });
      bytes = bytes.slice(length);
    }
  });
});
const fakeBackground = net.createServer(c => {
  let raw = '';
  c.on('data', chunk => {
    raw += chunk.toString('utf8');
    const n = raw.indexOf('\n');
    if (n < 0) return;
    const req = JSON.parse(raw.slice(0, n));
    requests++;
    if (req.op === 'notificationSettings') {
      c.end(JSON.stringify({ ok: true, api: 1, version: 1, settings: { apps: central } }) + '\n');
    } else {
      c.end(JSON.stringify({ ok: false, error: 'READ_ONLY' }) + '\n');
    }
  });
});
function request(payload) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(ctl);
    let data = '';
    c.on('connect', () => c.write(JSON.stringify(payload) + '\n'));
    c.on('data', chunk => {
      data += chunk.toString('utf8');
      const n = data.indexOf('\n');
      if (n >= 0) { c.destroy(); resolve(JSON.parse(data.slice(0, n))); }
    });
    c.on('error', reject);
  });
}
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function text(target, id, app, durationMs) {
  return {
    api: 1, op: 'showText', target, app: app || 'dpf', id,
    durationMs: durationMs || 4000, ttlMs: 15000,
    segments: [{ text: 'Central policy', color: '#FFFFFF', blinkMs: 0 }]
  };
}
(async () => {
  await new Promise(resolve => fakeRenderer.listen(renderer, resolve));
  await new Promise(resolve => fakeBackground.listen(background, resolve));
  const tool = serve({ socket: ctl, renderer, backgroundSocket: background, signals: false });
  await new Promise(resolve => tool.server.once('listening', resolve));
  try {
    // Disabled target is acknowledged without queueing or rendering.
    const disabled = await request(text('kombi', 'disabled'));
    assert.deepStrictEqual({ ok: disabled.ok, status: disabled.status, target: disabled.target },
      { ok: true, status: 'disabled', target: 'kombi' });
    let status = await request({ op: 'status' });
    assert.strictEqual(status.active, false);
    assert.strictEqual(status.queued, 0);
    assert.strictEqual(status.stats.accepted, 0);
    assert.strictEqual(status.stats.disabled, 1);
    assert.ok(requests >= 1, 'central settings queried');

    // Enabled target uses the centrally configured duration (1 second), not the sender's 4 seconds.
    central.dpf.kombi = 1;
    const enabled = await request(text('kombi', 'enabled', 'dpf', 4000));
    assert.strictEqual(enabled.status, 'queued');
    await sleep(300);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, true, 'rendering started');
    await sleep(1200);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, false, 'central 1 second duration overrides 4 second request');
    assert.strictEqual(status.queued, 0);

    // Application/target independence: osa stays disabled while hud on dpf uses its own duration.
    central.dpf.hud = 2;
    const osaDisabled = await request(text('hud', 'osa-hud', 'osa', 1000));
    assert.strictEqual(osaDisabled.status, 'disabled');
    const dpfHud = await request(text('hud', 'dpf-hud', 'dpf', 5000));
    assert.strictEqual(dpfHud.status, 'queued');
    await sleep(300);
    status = await request({ op: 'status' });
    assert.ok(status.activeTargets.includes('hud'));
    await sleep(2200);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, false);

    // Repo Explorer (mgu-directory) is centrally managed as well: disabled HUD and 1 second KOMBI.
    central['mgu-directory'].kombi = 1;
    const mgdHud = await request(text('hud', 'mgd-hud', 'mgu-directory', 1000));
    assert.strictEqual(mgdHud.status, 'disabled');
    const mgdKombi = await request(text('kombi', 'mgd-kombi', 'mgu-directory', 5000));
    assert.strictEqual(mgdKombi.status, 'queued');
    await sleep(300);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, true, 'Repo Explorer notification started');
    await sleep(1200);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, false, 'Repo Explorer central 1 second duration overrides 5 second request');

    // Unmanaged app ids keep the legacy request unchanged.
    central.dpf.kombi = 0;
    const legacy = await request(text('kombi', 'legacy', 'example', 700));
    assert.strictEqual(legacy.status, 'queued');
    await sleep(900);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, false);
  } finally {
    tool.close();
    await new Promise(resolve => fakeBackground.close(resolve));
    await new Promise(resolve => fakeRenderer.close(resolve));
    for (const name of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, name)); } catch (_) {} }
    try { fs.rmdirSync(dir); } catch (_) {}
  }
  console.log('Notification Tool central per-app target and duration policy PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
