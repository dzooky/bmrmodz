'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const client = require('./equipment-client');

function socketPath(tag) {
  return path.join(os.tmpdir(), 'nc-equipment-' + process.pid + '-' + Date.now() + '-' + tag + '.sock');
}

async function withServer(tag, responder, fn) {
  const file = socketPath(tag);
  const requests = [];
  const sockets = new Set();
  const server = net.createServer(connection => {
    sockets.add(connection);
    connection.on('close', () => sockets.delete(connection));
    let raw = '';
    connection.on('data', chunk => {
      raw += chunk;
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
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(file, resolve); });
  try {
    return await fn({ socket: file, requests: requests });
  } finally {
    for (const connection of sockets) connection.destroy();
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(file); } catch (error) { /* ignored */ }
  }
}

function equipmentReply(overrides) {
  return Object.assign({
    ok: true, api: 1, status: 'available', kombiAvailable: true, hudAvailable: false,
    lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: false, source: 'vehicle_order', error: null
  }, overrides || {});
}

function testNormalization() {
  assert.strictEqual(client.SOCKET, '/run/bmrmodz-background-tool/ctl.sock');
  assert.strictEqual(client.TIMEOUT_MS, 3000);
  assert.strictEqual(client.RELOAD_TIMEOUT_MS, 22000);
  const source = fs.readFileSync(path.join(__dirname, 'equipment-client.js'), 'utf8');
  assert(!source.includes('car-equipment'));
  assert(!source.includes('/var/opt/'));
  assert(!source.includes("6BA"));
  assert(!source.includes("6WB") && !source.includes("6U3") && !source.includes("610"));

  const combinations = [
    [true, true, ['installed', 'installed']],
    [true, false, ['installed', 'missing']],
    [false, true, ['missing', 'installed']],
    [false, false, ['missing', 'missing']]
  ];
  for (const [kombi, hud, statuses] of combinations) {
    const parsed = client.parseEquipmentReply(equipmentReply({ kombiAvailable: kombi, hudAvailable: hud }));
    assert.deepStrictEqual(parsed, {
      status: 'available',
      kombiAvailable: kombi,
      hudAvailable: hud,
      lastSuccessAt: '2026-12-29T10:00:00.000Z',
      cached: false,
      error: null
    });
    assert.strictEqual(parsed.kombiAvailable, statuses[0] === 'installed');
    assert.strictEqual(parsed.hudAvailable, statuses[1] === 'installed');
  }

  const unavailable = client.parseEquipmentReply(equipmentReply({
    status: 'unavailable', kombiAvailable: true, hudAvailable: false,
    lastSuccessAt: null, cached: true, error: 'Not loaded'
  }));
  assert.deepStrictEqual(unavailable, {
    status: 'unavailable', kombiAvailable: null, hudAvailable: null,
    lastSuccessAt: null, cached: true, error: 'Not loaded'
  });
  const error = client.parseEquipmentReply(equipmentReply({
    status: 'error', kombiAvailable: true, hudAvailable: true,
    lastSuccessAt: null, cached: null, error: 'Car Equipment unavailable'
  }));
  assert.deepStrictEqual(error, {
    status: 'error', kombiAvailable: null, hudAvailable: null,
    lastSuccessAt: null, cached: null, error: 'Car Equipment unavailable'
  });

  for (const bad of [
    null, [], 'text', {}, { ok: false, error: 'READ_ONLY' }, { ok: true, api: 2 },
    { ok: true, api: 1, status: 'weird' },
    { ok: true, api: 1, status: 'available', kombiAvailable: true, hudAvailable: null },
    { ok: true, api: 1, status: 'available', kombiAvailable: null, hudAvailable: false }
  ]) {
    const parsed = client.parseEquipmentReply(bad);
    assert.strictEqual(parsed.status, 'error');
    assert.strictEqual(parsed.kombiAvailable, null);
    assert.strictEqual(parsed.hudAvailable, null);
    assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
  }

  assert.deepStrictEqual(client.parseReloadReply({ ok: true, api: 1, fresh: true, available: true, error: null }),
    { ok: true, fresh: true, available: true, error: null });
  assert.deepStrictEqual(client.parseReloadReply({ ok: true, api: 1, fresh: false, available: false, error: 'Vehicle order not refreshed' }),
    { ok: true, fresh: false, available: false, error: 'Vehicle order not refreshed' });
  assert.deepStrictEqual(client.parseReloadReply({ ok: true, api: 1, fresh: true, available: false, error: null }),
    { ok: true, fresh: false, available: false, error: 'Reload failed' });
  for (const bad of [null, [], 'text', {}, { ok: false, error: 'READ_ONLY' }, { ok: true, api: 1, fresh: true }, { ok: true, api: 1, available: true }]) {
    const parsed = client.parseReloadReply(bad);
    assert.strictEqual(parsed.fresh, false);
    assert.strictEqual(parsed.available, false);
    assert.ok(typeof parsed.error === 'string' && parsed.error.length > 0);
  }
}

async function testReadAndReload() {
  await withServer('read', (request) => equipmentReply({ kombiAvailable: true, hudAvailable: true }), async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'available');
    assert.strictEqual(result.kombiAvailable, true);
    assert.strictEqual(result.hudAvailable, true);
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'equipment' });
  });

  await withServer('unavailable', () => equipmentReply({
    status: 'unavailable', kombiAvailable: null, hudAvailable: null,
    lastSuccessAt: null, cached: false, error: 'Not loaded'
  }), async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'unavailable');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
  });

  await withServer('error', () => equipmentReply({
    status: 'error', kombiAvailable: null, hudAvailable: null,
    lastSuccessAt: null, cached: null, error: 'Car Equipment unavailable'
  }), async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.kombiAvailable, null);
    assert.strictEqual(result.hudAvailable, null);
  });

  await withServer('badjson', () => '{broken\n', async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.kombiAvailable, null);
  });

  await withServer('timeout', () => null, async env => {
    const result = await client.read({ socket: env.socket, timeoutMs: 80 });
    assert.strictEqual(result.status, 'error');
    assert.strictEqual(result.hudAvailable, null);
    assert.strictEqual(env.requests.length, 1);
  });

  const missing = socketPath('missing');
  const missingRead = await client.read({ socket: missing, timeoutMs: 100 });
  assert.strictEqual(missingRead.status, 'error');
  assert.strictEqual(missingRead.kombiAvailable, null);
  assert.strictEqual(missingRead.hudAvailable, null);
  const missingReload = await client.reload({ socket: missing, timeoutMs: 100 });
  assert.strictEqual(missingReload.ok, false);
  assert.strictEqual(missingReload.fresh, false);
  assert.strictEqual(missingReload.available, false);

  await withServer('reload-ok', request => {
    assert.deepStrictEqual(request, { api: 1, op: 'reloadEquipment' });
    return { ok: true, api: 1, fresh: true, available: true, error: null };
  }, async env => {
    const result = await client.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { ok: true, fresh: true, available: true, error: null });
  });

  await withServer('reload-failed', () => ({ ok: true, api: 1, fresh: false, available: false, error: 'Vehicle order not refreshed' }), async env => {
    const result = await client.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { ok: true, fresh: false, available: false, error: 'Vehicle order not refreshed' });
  });

  await withServer('reload-bg-error', () => ({ ok: false, error: 'READ_ONLY' }), async env => {
    const result = await client.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { ok: false, fresh: false, available: false, error: 'READ_ONLY' });
  });

  await withServer('reload-malformed', () => '{broken\n', async env => {
    const result = await client.reload({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, { ok: false, fresh: false, available: false, error: 'Background Tool unavailable' });
  });

  await withServer('reload-timeout', () => null, async env => {
    const result = await client.reload({ socket: env.socket, timeoutMs: 80 });
    assert.deepStrictEqual(result, { ok: false, fresh: false, available: false, error: 'Background Tool unavailable' });
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'reloadEquipment' });
  });
}

(async () => {
  testNormalization();
  await testReadAndReload();
  console.log('Notification Center Background Tool equipment client read/reload normalization and failure checks PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
