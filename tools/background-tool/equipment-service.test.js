'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const service = require('./service');
const { serve } = service;

function ask(socket, req, timeoutMs) {
  return new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let raw = '';
    let done = false;
    let timer = null;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      c.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    timer = setTimeout(() => finish(Error('client timeout')), timeoutMs || 5000);
    c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
    c.on('data', x => { raw += x; });
    c.on('end', () => {
      try { finish(null, JSON.parse(raw)); }
      catch (error) { finish(error); }
    });
    c.on('error', error => finish(error));
  });
}
function cleanup(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}

(async () => {
  assert.strictEqual(service.DEFAULT_CONNECTION_TIMEOUT_MS, 2500);
  assert.ok(service.RELOAD_CONNECTION_TIMEOUT_MS >= 20000 && service.RELOAD_CONNECTION_TIMEOUT_MS <= 25000);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-equipment-service-'));
  const socket = path.join(dir, 'ctl.sock');
  let current = {
    status: 'available', kombiAvailable: true, hudAvailable: false,
    lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: true, source: 'vehicle_order', error: null
  };
  let mode = 'ok';
  let reloadCalls = 0;
  let reloadResult = { fresh: true, available: true, error: null };
  let reloadFailure = null;
  let reloadDelayMs = 0;
  const source = {
    read() {
      if (mode === 'throw') return Promise.reject(new Error('source down'));
      if (mode === 'delay') return new Promise(resolve => setTimeout(() => resolve(current), 2800));
      return Promise.resolve(current);
    },
    reload() {
      reloadCalls++;
      if (reloadFailure) return Promise.reject(new Error(reloadFailure));
      const result = Object.assign({}, reloadResult);
      if (reloadDelayMs > 0) {
        return new Promise(resolve => setTimeout(() => resolve(result), reloadDelayMs));
      }
      return Promise.resolve(result);
    }
  };
  const s = serve({ socket, state: path.join(dir, 'rules.json'), notificationSocket: path.join(dir, 'nt.sock'), connect: async () => { throw Error('unused'); }, equipment: source });
  await new Promise(resolve => s.server.once('listening', resolve));
  try {
    const status = await ask(socket, { api: 1, op: 'status' });
    assert.ok(status.features.includes('vehicle-equipment'));
    assert.ok(status.features.includes('equipment-reload'));
    const first = await ask(socket, { api: 1, op: 'equipment' });
    assert.deepStrictEqual(first, Object.assign({ ok: true, api: 1 }, current));

    current = {
      status: 'unavailable', kombiAvailable: null, hudAvailable: null,
      lastSuccessAt: null, cached: false, source: 'vehicle_order', error: 'Not loaded'
    };
    const second = await ask(socket, { api: 1, op: 'equipment' });
    assert.strictEqual(second.status, 'unavailable');
    assert.strictEqual(second.kombiAvailable, null);
    assert.strictEqual(second.hudAvailable, null);

    current = {
      status: 'error', kombiAvailable: null, hudAvailable: null,
      lastSuccessAt: null, cached: null, source: null, error: 'Car Equipment unavailable'
    };
    const third = await ask(socket, { api: 1, op: 'equipment' });
    assert.strictEqual(third.status, 'error');
    assert.strictEqual(third.kombiAvailable, null);

    mode = 'throw';
    const fourth = await ask(socket, { api: 1, op: 'equipment' });
    assert.strictEqual(fourth.ok, true);
    assert.strictEqual(fourth.status, 'error');
    assert.strictEqual(fourth.kombiAvailable, null);
    assert.strictEqual(fourth.hudAvailable, null);
    assert.ok(/source down/.test(fourth.error));
    mode = 'ok';

    const invalid = await ask(socket, { api: 1, op: 'equipment', extra: true });
    assert.strictEqual(invalid.ok, false);

    // Explicit reload success and failure contracts.
    reloadResult = { fresh: true, available: true, error: null };
    let beforeReload = reloadCalls;
    const reloaded = await ask(socket, { api: 1, op: 'reloadEquipment' });
    assert.deepStrictEqual(reloaded, { ok: true, api: 1, fresh: true, available: true, error: null });
    assert.strictEqual(reloadCalls, beforeReload + 1);

    reloadResult = { fresh: false, available: true, error: 'Vehicle order not refreshed' };
    const notFresh = await ask(socket, { api: 1, op: 'reloadEquipment' });
    assert.deepStrictEqual(notFresh, { ok: true, api: 1, fresh: false, available: false, error: 'Vehicle order not refreshed' });

    reloadResult = { fresh: true, available: false, error: 'Vehicle order unavailable' };
    const notAvailable = await ask(socket, { api: 1, op: 'reloadEquipment' });
    assert.deepStrictEqual(notAvailable, { ok: true, api: 1, fresh: false, available: false, error: 'Vehicle order unavailable' });

    reloadFailure = 'reload exploded';
    const failed = await ask(socket, { api: 1, op: 'reloadEquipment' });
    assert.deepStrictEqual(failed, { ok: true, api: 1, fresh: false, available: false, error: 'reload exploded' });
    reloadFailure = null;
    reloadResult = { fresh: true, available: true, error: null };

    beforeReload = reloadCalls;
    const badReload = await ask(socket, { api: 1, op: 'reloadEquipment', extra: true });
    assert.deepStrictEqual(badReload, { ok: false, error: 'INVALID_REQUEST' });
    assert.strictEqual(reloadCalls, beforeReload, 'invalid reload request must not call Car Equipment');
    const badApi = await ask(socket, { api: 2, op: 'reloadEquipment' });
    assert.deepStrictEqual(badApi, { ok: false, error: 'INVALID_REQUEST' });

    // Reload keeps the connection alive beyond the normal short socket timeout.
    reloadDelayMs = 2700;
    const slowReload = await ask(socket, { api: 1, op: 'reloadEquipment' }, 6000);
    assert.deepStrictEqual(slowReload, { ok: true, api: 1, fresh: true, available: true, error: null });
    reloadDelayMs = 0;

    // Normal non-reload requests retain the existing short socket timeout.
    mode = 'delay';
    const started = Date.now();
    let shortTimedOut = false;
    try {
      await ask(socket, { api: 1, op: 'equipment' }, 5000);
    } catch (_) {
      shortTimedOut = true;
    }
    const elapsed = Date.now() - started;
    assert.strictEqual(shortTimedOut, true, 'normal request must still be closed by the short timeout');
    assert.ok(elapsed >= 2300 && elapsed < 4500, 'normal timeout elapsed ' + elapsed + ' ms');
    mode = 'ok';
  } finally {
    s.close();
    await new Promise(resolve => s.server.once('close', resolve));
    cleanup(dir);
  }
  console.log('Background Tool equipment API integration and reload timeout/contract PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
