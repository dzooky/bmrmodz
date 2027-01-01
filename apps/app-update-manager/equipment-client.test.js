'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const client = require('./equipment-client');

async function withServer(tag, responder, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'equip-client-' + tag + '-'));
  const socket = path.join(dir, 'ctl.sock');
  const requests = [];
  const server = net.createServer(connection => {
    let raw = '';
    connection.on('data', chunk => {
      raw += chunk.toString('utf8');
      const newline = raw.indexOf('\n');
      if (newline < 0) return;
      const request = JSON.parse(raw.slice(0, newline));
      requests.push(request);
      const reply = responder(request, requests.length);
      if (reply === null) return;
      if (reply === undefined) { connection.end(); return; }
      connection.end(typeof reply === 'string' ? reply : JSON.stringify(reply) + '\n');
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  try { return await fn({ socket, requests }); }
  finally {
    await new Promise(resolve => server.close(resolve));
    for (const name of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, name)); } catch (_) {} }
    try { fs.rmdirSync(dir); } catch (_) {}
  }
}

(async () => {
  assert.strictEqual(client.SOCKET, '/run/bmrmodz-background-tool/ctl.sock');
  for (const [replyStatus, kombi, hud] of [
    ['available', true, false], ['available', false, true],
    ['available', true, true], ['available', false, false]
  ]) {
    await withServer('ok', () => ({
      ok: true, api: 1, status: replyStatus, kombiAvailable: kombi, hudAvailable: hud,
      lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: true, source: 'vehicle_order', error: null
    }), async env => {
      const result = await client.read({ socket: env.socket, timeoutMs: 500 });
      assert.deepStrictEqual(result, {
        status: 'available', kombiAvailable: kombi, hudAvailable: hud,
        lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: true, source: 'vehicle_order', error: null
      });
      assert.deepStrictEqual(env.requests[0], { api: 1, op: 'equipment' });
    });
  }
  for (const status of ['unavailable', 'error']) {
    await withServer(status, () => ({
      ok: true, api: 1, status: status, kombiAvailable: null, hudAvailable: null,
      lastSuccessAt: null, cached: false, source: 'vehicle_order', error: status + ' detail'
    }), async env => {
      const result = await client.read({ socket: env.socket, timeoutMs: 500 });
      assert.strictEqual(result.status, status);
      assert.strictEqual(result.kombiAvailable, null);
      assert.strictEqual(result.hudAvailable, null);
      assert.strictEqual(result.error, status + ' detail');
    });
  }
  // Confirmed unavailable is only represented by status=available with boolean false.
  await withServer('false', () => ({
    ok: true, api: 1, status: 'unavailable', kombiAvailable: false, hudAvailable: false, error: null
  }), async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.kombiAvailable, null, 'unavailable status never confirms missing equipment');
    assert.strictEqual(result.hudAvailable, null);
  });
  for (const bad of [
    null, {}, { ok: false }, { ok: true, api: 2, status: 'available' },
    { ok: true, api: 1, status: 'nonsense' },
    { ok: true, api: 1, status: 'available', kombiAvailable: null, hudAvailable: false },
    { ok: true, api: 1, status: 'available', kombiAvailable: true }
  ]) {
    assert.strictEqual(client.normalizeReply(bad).status, 'error');
    assert.strictEqual(client.normalizeReply(bad).kombiAvailable, null);
  }
  await withServer('badjson', () => '{broken\n', async env => {
    assert.strictEqual((await client.read({ socket: env.socket, timeoutMs: 500 })).status, 'error');
  });
  await withServer('close', () => undefined, async env => {
    assert.strictEqual((await client.read({ socket: env.socket, timeoutMs: 500 })).status, 'error');
  });
  await withServer('timeout', () => null, async env => {
    assert.strictEqual((await client.read({ socket: env.socket, timeoutMs: 80 })).status, 'error');
  });
  const missing = path.join(os.tmpdir(), 'equip-client-missing-' + process.pid + '-' + Date.now() + '.sock');
  const result = await client.read({ socket: missing, timeoutMs: 100 });
  assert.strictEqual(result.status, 'error');
  assert.strictEqual(result.kombiAvailable, null);
  assert.strictEqual(result.hudAvailable, null);
  console.log('Equipment client consumes central Background Tool equipment API with available/unavailable/error distinction PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
