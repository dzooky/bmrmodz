'use strict';
// Compatibility and central-policy regression tests for Notification Tool 0.3.6.
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { serve, WIDTH, HEIGHT } = require('./service');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmr-notification-compat-'));
const ctl = path.join(dir, 'ctl.sock');
const renderer = path.join(dir, 'render.sock');
const background = path.join(dir, 'background.sock');

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function waitFor(predicate, label, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 5000);
  for (;;) {
    const value = await predicate();
    if (value) return value;
    if (Date.now() >= deadline) throw Error('Timed out waiting for ' + label);
    await sleep(25);
  }
}

function startRenderer(socketPath) {
  const packets = [];
  const sockets = [];
  const server = net.createServer(c => {
    sockets.push(c);
    let bytes = Buffer.alloc(0);
    const send = value => {
      const body = Buffer.from(JSON.stringify(value));
      const header = Buffer.alloc(5);
      header.writeUInt32LE(body.length + 1, 0);
      header[4] = 0x4a;
      c.write(Buffer.concat([header, body]));
    };
    c.on('data', part => {
      bytes = Buffer.concat([bytes, part]);
      while (bytes.length >= 5) {
        const length = bytes.readUInt32LE(0) + 4;
        if (bytes.length < length) break;
        const p = bytes.slice(0, length);
        const value = p[4] === 0x4a ? JSON.parse(p.slice(5).toString('utf8')) : null;
        packets.push({ type: p[4], value });
        if (value && value.op === 'hello') send({ ev: 'hello', backend: 'test', targets: 'panel:800x480,hud:800x480' });
        bytes = bytes.slice(length);
      }
    });
    c.on('error', () => {});
  });
  return new Promise(resolve => server.listen(socketPath, () => resolve({
    packets,
    close: () => new Promise(done => {
      sockets.forEach(c => { try { c.destroy(); } catch (_) {} });
      server.close(done);
    })
  })));
}

function startBackground() {
  let central = {
    osa: { kombi: 0, hud: 0 },
    dpf: { kombi: 0, hud: 0 },
    'app-update-manager': { kombi: 3, hud: 3 }
  };
  let mode = 'normal';
  const ops = [];
  const sockets = [];
  const server = net.createServer(c => {
    sockets.push(c);
    let raw = '';
    c.on('data', chunk => {
      raw += chunk.toString('utf8');
      const n = raw.indexOf('\n');
      if (n < 0) return;
      let req = null;
      try { req = JSON.parse(raw.slice(0, n)); } catch (_) { return; }
      ops.push(req);
      if (mode === 'timeout') return;
      if (mode === 'error') return c.end(JSON.stringify({ ok: false, error: 'BG_UNAVAILABLE' }) + '\n');
      if (mode === 'old') return c.end(JSON.stringify({ ok: true, api: 1 }) + '\n');
      if (req.op === 'notificationSettings') {
        const settings = {
          apps: {
            osa: { kombi: central.osa.kombi, hud: central.osa.hud },
            dpf: { kombi: central.dpf.kombi, hud: central.dpf.hud },
            'app-update-manager': {
              kombi: central['app-update-manager'].kombi,
              hud: central['app-update-manager'].hud
            },
            'mgu-directory': {
              kombi: central['mgu-directory'] ? central['mgu-directory'].kombi : 0,
              hud: central['mgu-directory'] ? central['mgu-directory'].hud : 0
            }
          }
        };
        if (mode === 'missing-row') delete settings.apps.dpf;
        return c.end(JSON.stringify({ ok: true, api: 1, version: 1, settings }) + '\n');
      }
      c.end(JSON.stringify({ ok: false, error: 'READ_ONLY' }) + '\n');
    });
    c.on('error', () => {});
  });
  return new Promise(resolve => server.listen(background, () => resolve({
    ops,
    setCentral(value) { central = value; },
    setMode(value) { mode = value; },
    close: () => new Promise(done => {
      sockets.forEach(c => { try { c.destroy(); } catch (_) {} });
      server.close(() => {
        try { fs.unlinkSync(background); } catch (_) {}
        done();
      });
    })
  })));
}

function request(payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(ctl);
    let data = '', finished = false;
    const finish = (err, value) => {
      if (finished) return;
      finished = true;
      try { c.destroy(); } catch (_) {}
      if (err) reject(err); else resolve(value);
    };
    c.setTimeout(timeoutMs || 4000, () => finish(Error('client timeout')));
    c.on('connect', () => c.write((typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n'));
    c.on('data', chunk => {
      data += chunk.toString('utf8');
      const n = data.indexOf('\n');
      if (n >= 0) {
        try { finish(null, JSON.parse(data.slice(0, n))); }
        catch (error) { finish(error); }
      }
    });
    c.on('error', error => finish(error));
    c.on('end', () => {
      if (!finished && data.indexOf('\n') < 0) finish(Error('closed without reply: ' + JSON.stringify(data)));
    });
  });
}

function text(target, id, app, durationMs) {
  return {
    api: 1, op: 'showText', target, app: app || 'dpf', id,
    durationMs: durationMs === undefined ? 4000 : durationMs, ttlMs: 15000,
    segments: [{ text: 'Compatibility', color: '#FFFFFF', blinkMs: 0 }]
  };
}

function countLayers(rendererState, target) {
  return rendererState.packets.filter(p => p.value && p.value.op === 'layer' && p.value.target === target).length;
}

(async () => {
  const rendererState = await startRenderer(renderer);
  const bg = await startBackground();
  const tool = serve({ socket: ctl, renderer, backgroundSocket: background, signals: false });
  await new Promise(resolve => tool.server.once('listening', resolve));

  try {
    // Static compatibility checks: no 6BA / equipment detection in the tool.
    const source = fs.readFileSync(path.join(__dirname, 'service.js'), 'utf8');
    assert.ok(!/6BA|hudTestAvailable|car-equipment|bmrmodz-car-equipment/.test(source),
      'Notification Tool must not perform vehicle equipment detection or use 6BA');
    assert.strictEqual(require('./component.json').version, '0.3.7');
    assert.ok(source.includes("const VERSION='0.3.7'"));
    assert.ok(source.includes("const CENTRAL_APPS=['osa','dpf','app-update-manager','mgu-directory']"));

    // Both targets disabled: both return disabled without queueing or rendering.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 0, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    bg.setMode('normal');
    const beforeLayers = rendererState.packets.length;
    assert.deepStrictEqual(await request(text('kombi', 'both-off-k', 'osa')),
      { ok: true, status: 'disabled', target: 'kombi' });
    assert.deepStrictEqual(await request(text('hud', 'both-off-h', 'osa')),
      { ok: true, status: 'disabled', target: 'hud' });
    let status = await request({ op: 'status' });
    assert.strictEqual(status.active, false);
    assert.strictEqual(status.queued, 0);
    assert.strictEqual(status.stats.disabled, 2);
    assert.strictEqual(rendererState.packets.length, beforeLayers, 'disabled request reached renderer');

    // KOMBI enabled, HUD disabled; central duration (1 s) overrides requested 4 s.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 1, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    const startedKombi = Date.now();
    assert.strictEqual((await request(text('kombi', 'k-only', 'dpf', 4000))).status, 'queued');
    await waitFor(async () => {
      const s = await request({ op: 'status' });
      return s.active && s.activeTargets.includes('kombi');
    }, 'KOMBI render start', 1500);
    await waitFor(async () => !(await request({ op: 'status' })).active, 'KOMBI 1 s completion', 2500);
    assert.ok(Date.now() - startedKombi < 2500, 'central duration did not override request');
    assert.deepStrictEqual(await request(text('hud', 'k-only-h', 'dpf')),
      { ok: true, status: 'disabled', target: 'hud' });
    assert.ok(countLayers(rendererState, 'panel') >= 1, 'KOMBI layer missing');
    assert.strictEqual(countLayers(rendererState, 'hud'), 0, 'disabled HUD layer was rendered');

    // HUD enabled, KOMBI disabled: HUD uses central duration and KOMBI is disabled.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 0, hud: 1 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    assert.deepStrictEqual(await request(text('kombi', 'h-only-k', 'dpf')),
      { ok: true, status: 'disabled', target: 'kombi' });
    assert.strictEqual((await request(text('hud', 'h-only-h', 'dpf', 4000))).status, 'queued');
    await waitFor(async () => {
      const s = await request({ op: 'status' });
      return s.active && s.activeTargets.includes('hud');
    }, 'HUD render start', 1500);
    await waitFor(async () => !(await request({ op: 'status' })).active, 'HUD 1 s completion', 2500);
    assert.ok(countLayers(rendererState, 'hud') >= 1, 'HUD layer missing');

    // Both destinations enabled simultaneously for the same app (AUM key with hyphen).
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 0, hud: 0 }, 'app-update-manager': { kombi: 1, hud: 1 }
    });
    assert.strictEqual((await request(text('kombi', 'both-on-k', 'app-update-manager', 4000))).status, 'queued');
    assert.strictEqual((await request(text('hud', 'both-on-h', 'app-update-manager', 4000))).status, 'queued');
    await waitFor(async () => {
      const s = await request({ op: 'status' });
      return s.activeTargets.includes('kombi') && s.activeTargets.includes('hud');
    }, 'both targets active', 1500);
    await waitFor(async () => !(await request({ op: 'status' })).active, 'both targets complete', 2500);

    // Invalid duration values are rejected even for centrally managed apps.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 1, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    for (const invalid of [0, 499, 15001, 1000.5, '3000']) {
      const reply = await request(text('kombi', 'bad-duration-' + String(invalid), 'dpf', invalid));
      assert.strictEqual(reply.ok, false);
      assert.strictEqual(reply.code, 'INVALID_REQUEST');
    }
    const noDuration = text('kombi', 'bad-duration-missing', 'dpf');
    delete noDuration.durationMs;
    assert.strictEqual((await request(noDuration)).code, 'INVALID_REQUEST');
    // Missing/invalid identifiers, ttl and segments preserve existing validation.
    const missingId = text('kombi', 'x', 'dpf'); delete missingId.id;
    assert.strictEqual((await request(missingId)).code, 'INVALID_REQUEST');
    const badTtl = Object.assign(text('kombi', 'bad-ttl', 'dpf'), { ttlMs: 999 });
    assert.strictEqual((await request(badTtl)).code, 'INVALID_REQUEST');
    const badSegments = Object.assign(text('kombi', 'bad-seg', 'dpf'), { segments: [] });
    assert.strictEqual((await request(badSegments)).code, 'TEXT_PREPARE_FAILED');

    // Background-style dispatch for a managed app is also centrally gated and timed.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 0, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    assert.strictEqual((await request(text('kombi', 'bg-style-disabled', 'dpf'))).status, 'disabled');
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 1, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    assert.strictEqual((await request(text('kombi', 'bg-style-enabled', 'dpf', 1000))).status, 'queued');
    await waitFor(async () => !(await request({ op: 'status' })).active, 'background-style completion', 2500);

    // Unknown/unavailable BG settings: legacy behavior is kept (not treated as confirmed absence).
    for (const mode of ['error', 'old', 'missing-row', 'timeout']) {
      bg.setMode(mode);
      const started = Date.now();
      const reply = await request(text('kombi', 'fallback-' + mode, 'dpf', 500), 2500);
      assert.strictEqual(reply.status, 'queued', mode + ': fallback must keep legacy behavior');
      if (mode === 'timeout') assert.ok(Date.now() - started >= 350, 'BG query timeout not bounded');
      await waitFor(async () => !(await request({ op: 'status' })).active, mode + ' fallback complete', 2500);
    }
    bg.setMode('normal');

    // Malformed protocol requests and unknown operations are rejected cleanly.
    assert.deepStrictEqual(await request('not-json'), { ok: false, error: 'Invalid JSON' });
    assert.deepStrictEqual(await request({ op: 'unknown' }),
      { ok: false, error: 'Unsupported target or operation' });
    assert.deepStrictEqual(await request({ op: 'show', app: 'dpf', target: 'panel', durationMs: 600, blinkMs: 0, repeat: 1, repeatIntervalMs: 0, rgba: '' }),
      { ok: false, error: 'Unsupported target or operation' });

    // HUD equipment availability is not inferred by Notification Tool: enabled HUD still
    // renders when the renderer supports the HUD layer; no equipment op is queried.
    assert.ok(!bg.ops.some(op => op && op.op === 'equipment'), 'Notification Tool must not perform own equipment detection');
    assert.ok(bg.ops.every(op => op && op.op === 'notificationSettings'), 'unexpected BG operation');

    // Central duration 5 seconds (valid upper bound) overrides a short request.
    bg.setCentral({
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 5, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 0 }
    });
    assert.strictEqual((await request(text('kombi', 'five-seconds', 'dpf', 500))).status, 'queued');
    await sleep(1300);
    status = await request({ op: 'status' });
    assert.strictEqual(status.active, true, '5 second central duration did not override 500 ms request');
    assert.ok(status.activeTargets.includes('kombi'));
  } finally {
    tool.close();
    await bg.close();
    await rendererState.close();
    for (const name of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, name)); } catch (_) {} }
    try { fs.rmdirSync(dir); } catch (_) {}
  }

  // Missing Background Tool socket and missing renderer error handling.
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bmr-notification-missing-'));
  const ctl2 = path.join(dir2, 'ctl.sock');
  const missingRenderer = path.join(dir2, 'missing-render.sock');
  const noBgService = serve({
    socket: ctl2, renderer: missingRenderer, backgroundSocket: path.join(dir2, 'missing-bg.sock'), signals: false
  });
  await new Promise(resolve => noBgService.server.once('listening', resolve));
  const request2 = payload => new Promise((resolve, reject) => {
    const c = net.createConnection(ctl2);
    let data = '';
    c.setTimeout(4000, () => reject(Error('client timeout')));
    c.on('connect', () => {
      const bytes = Buffer.from(JSON.stringify(payload) + '\n');
      let offset = 0;
      (function send() {
        if (offset >= bytes.length) return;
        const n = Math.min(8192, bytes.length - offset);
        c.write(bytes.slice(offset, offset + n), () => { offset += n; setImmediate(send); });
      })();
    });
    c.on('data', chunk => {
      data += chunk.toString('utf8');
      const n = data.indexOf('\n');
      if (n >= 0) { c.destroy(); resolve(JSON.parse(data.slice(0, n))); }
    });
    c.on('error', reject);
  });
  try {
    const missingBg = await request2(text('kombi', 'missing-bg', 'dpf', 500));
    assert.strictEqual(missingBg.status, 'queued', 'missing BG socket must keep legacy request');
    const hudMissing = await request2(text('hud', 'hud-missing-renderer', 'dpf', 1000));
    assert.deepStrictEqual(hudMissing, { ok: false, error: 'HUD renderer unavailable', code: 'HUD_UNAVAILABLE' });
    const kombiMissing = await request2(text('kombi', 'kombi-missing-renderer', 'dpf', 1000));
    assert.strictEqual(kombiMissing.status, 'queued');
    await waitFor(async () => (await request2({ op: 'status' })).stats.failed >= 1,
      'KOMBI renderer failure reported', 1500);
    const failedStatus = await request2({ op: 'status' });
    assert.ok(/Renderer unavailable/.test(failedStatus.lastError), 'KOMBI renderer error must be reported');
    // Legacy show API still works (before renderer connection error) and stays backward compatible.
    const legacy = await request2({
      op: 'show', app: 'dpf', target: 'kombi', durationMs: 600, blinkMs: 0,
      repeat: 1, repeatIntervalMs: 0, rgba: Buffer.alloc(WIDTH * HEIGHT * 4).toString('base64')
    });
    assert.strictEqual(legacy.ok, false);
    assert.ok(/Renderer unavailable/.test(legacy.error));
    const body = await request2({ op: 'status' });
    assert.strictEqual(body.version, '0.3.7');
  } finally {
    noBgService.close();
    for (const name of fs.readdirSync(dir2)) { try { fs.unlinkSync(path.join(dir2, name)); } catch (_) {} }
    try { fs.rmdirSync(dir2); } catch (_) {}
  }

  console.log('Notification Tool compatibility, central policy, fallback and malformed-request checks PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
