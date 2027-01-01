'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const equipment = require('./equipment');

async function withServer(tag, responder, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-equip-' + tag + '-'));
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
      Promise.resolve().then(() => responder(request, requests.length)).then(reply => {
        if (reply === null) return;
        if (reply === undefined) { connection.end(); return; }
        connection.end(typeof reply === 'string' ? reply : JSON.stringify(reply) + '\n');
      }, () => { connection.destroy(); });
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  try {
    return await fn({ socket, requests });
  } finally {
    await new Promise(resolve => server.close(resolve));
    for (const name of fs.readdirSync(dir)) { try { fs.unlinkSync(path.join(dir, name)); } catch (_) {} }
    try { fs.rmdirSync(dir); } catch (_) {}
  }
}

(async () => {
  assert.deepStrictEqual(equipment.CODES, ['6WB', '6U3', '610']);
  assert.strictEqual(equipment.DEFAULT_SOCKET, '/run/bmrmodz-car-equipment/ctl.sock');
  assert.strictEqual(equipment.TIMEOUT_MS, 1500);
  assert.strictEqual(equipment.RELOAD_TIMEOUT_MS, 15000);

  // Confirmed available and confirmed unavailable values remain booleans.
  for (const [results, expected] of [
    [{ '6WB': true, '6U3': false, '610': false }, { kombi: true, hud: false }],
    [{ '6WB': false, '6U3': true, '610': false }, { kombi: true, hud: false }],
    [{ '6WB': false, '6U3': false, '610': true }, { kombi: false, hud: true }],
    [{ '6WB': true, '6U3': false, '610': true }, { kombi: true, hud: true }],
    [{ '6WB': false, '6U3': true, '610': true }, { kombi: true, hud: true }],
    [{ '6WB': false, '6U3': false, '610': false }, { kombi: false, hud: false }],
    [{ '6WB': false, '6U3': false, '610': false, '6BA': true }, { kombi: false, hud: false }]
  ]) {
    await withServer('available', () => ({
      ok: true, results: results, cached: true, source: 'vehicle_order',
      updatedAt: '2026-12-29T10:00:00.000Z', error: null
    }), async env => {
      const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
      assert.strictEqual(result.status, 'available');
      assert.strictEqual(result.kombiAvailable, expected.kombi);
      assert.strictEqual(result.hudAvailable, expected.hud);
      assert.strictEqual(result.lastSuccessAt, '2026-12-29T10:00:00.000Z');
      assert.strictEqual(result.cached, true);
      assert.strictEqual(result.source, 'vehicle_order');
      assert.deepStrictEqual(env.requests[0], { op: 'check', codes: ['6WB', '6U3', '610'] });
      assert.ok(!('6BA' in env.requests[0]));
    });
  }

  // No valid VO yet: detection unavailable, booleans null (never confirmed missing).
  await withServer('waiting', () => ({
    ok: true, results: { '6WB': 'waiting', '6U3': 'waiting', '610': 'waiting' },
    cached: false, source: 'vehicle_order', updatedAt: null, error: 'Not loaded'
  }), async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'unavailable');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
    assert.strictEqual(result.lastSuccessAt, null);
    assert.strictEqual(result.error, 'Not loaded');
  });

  // Partial/mixed results are not treated as confirmed missing equipment.
  await withServer('partial', () => ({
    ok: true, results: { '6WB': true, '6U3': 'waiting', '610': false },
    cached: false, source: 'vehicle_order', updatedAt: null, error: null
  }), async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'unavailable');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
  });

  // Source failure/protocol problems are distinct from confirmed unavailable equipment.
  await withServer('invalid', () => ({ ok: false, error: 'bad request' }), async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
  });
  await withServer('badjson', () => '{broken\n', async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
  });
  await withServer('close', () => undefined, async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.kombiAvailable, null);
  });
  await withServer('timeout', () => null, async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 80 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.hudAvailable, null);
  });
  const missing = path.join(os.tmpdir(), 'bt-equip-missing-' + process.pid + '-' + Date.now() + '.sock');
  const missingResult = await equipment.read({ socket: missing, timeoutMs: 100 });
  assert.strictEqual(missingResult.status, 'error');
  assert.strictEqual(missingResult.kombiAvailable, null);
  assert.strictEqual(missingResult.hudAvailable, null);

  // Read remains cache-only and never requests a reload.
  await withServer('read-only', request => {
    if (request.op !== 'check') throw Error('unexpected operation');
    return {
      ok: true, results: { '6WB': true, '6U3': false, '610': false }, cached: true,
      source: 'vehicle_order', updatedAt: '2026-12-29T10:00:00.000Z', error: null
    };
  }, async env => {
    const result = await equipment.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'available');
    assert.deepStrictEqual(env.requests, [{ op: 'check', codes: ['6WB', '6U3', '610'] }]);
  });

  // Explicit reload reports fresh only for a confirmed new gateway read.
  await withServer('reload-fresh', request => {
    assert.deepStrictEqual(request, { op: 'reload' });
    return {
      ok: true, available: true, cached: false, source: 'vehicle_order',
      updatedAt: '2026-12-29T10:05:00.000Z', error: null, fresh: true
    };
  }, async env => {
    const result = await equipment.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { fresh: true, available: true, error: null });
    assert.strictEqual(env.requests.length, 1);
  });

  // Cached, incomplete, failed and malformed reload replies must never be fresh.
  for (const [reply, expected] of [
    [{ ok: true, available: true, cached: true, fresh: false, error: null },
      { fresh: false, available: false, error: 'Vehicle order not refreshed' }],
    [{ ok: true, available: true, cached: true, fresh: true },
      { fresh: false, available: false, error: 'Vehicle order not refreshed' }],
    [{ ok: true, available: true, cached: true },
      { fresh: false, available: false, error: 'Vehicle order not refreshed' }],
    [{ ok: true, fresh: true, available: false },
      { fresh: false, available: false, error: 'Vehicle order unavailable' }],
    [{ ok: true, fresh: true },
      { fresh: false, available: false, error: 'Vehicle order unavailable' }],
    [{ ok: false, available: true, fresh: true, error: 'reload failed' },
      { fresh: false, available: false, error: 'reload failed' }],
    [{ ok: false, error: 'bad request' },
      { fresh: false, available: false, error: 'bad request' }]
  ]) {
    await withServer('reload-rejected', () => reply, async env => {
      const result = await equipment.reload({ socket: env.socket, timeoutMs: 500 });
      assert.deepStrictEqual(result, expected);
    });
  }
  await withServer('reload-malformed', () => '{broken\n', async env => {
    const result = await equipment.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { fresh: false, available: false, error: 'Car Equipment unavailable' });
  });
  await withServer('reload-array', () => '[]\n', async env => {
    const result = await equipment.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { fresh: false, available: false, error: 'Invalid Car Equipment reload reply' });
  });
  await withServer('reload-timeout', () => null, async env => {
    const result = await equipment.reload({ socket: env.socket, timeoutMs: 80 });
    assert.deepStrictEqual(result, { fresh: false, available: false, error: 'Car Equipment unavailable' });
    assert.deepStrictEqual(env.requests[0], { op: 'reload' });
  });
  await withServer('reload-closed', () => undefined, async env => {
    const result = await equipment.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { fresh: false, available: false, error: 'Car Equipment unavailable' });
  });
  const missingReload = await equipment.reload({ socket: missing, timeoutMs: 100 });
  assert.deepStrictEqual(missingReload, { fresh: false, available: false, error: 'Car Equipment unavailable' });

  // Concurrent reload calls share one Car Equipment request; a later call starts a new one.
  await withServer('reload-single-flight', () => new Promise(resolve => setTimeout(() => resolve({
    ok: true, available: true, cached: false, source: 'vehicle_order',
    updatedAt: '2026-12-29T10:05:00.000Z', error: null, fresh: true
  }), 80)), async env => {
    const results = await Promise.all([
      equipment.reload({ socket: env.socket, timeoutMs: 500 }),
      equipment.reload({ socket: env.socket, timeoutMs: 500 }),
      equipment.reload({ socket: env.socket, timeoutMs: 500 })
    ]);
    assert.strictEqual(env.requests.length, 1, 'concurrent reloads must share one Car Equipment request');
    for (const result of results) assert.deepStrictEqual(result, { fresh: true, available: true, error: null });
    await equipment.reload({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(env.requests.length, 2, 'completed reload must clear single-flight state');
  });

  console.log('Background Tool central vehicle equipment API available/unavailable/error and reload semantics PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
