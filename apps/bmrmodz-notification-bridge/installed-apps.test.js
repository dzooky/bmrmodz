'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const installedApps = require('./installed-apps');

function socketPath(tag) {
  return path.join(os.tmpdir(), 'nc-bg-' + process.pid + '-' + Date.now() + '-' + tag + '.sock');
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
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, resolve);
  });
  try {
    return await fn({ socket: file, requests: requests });
  } finally {
    for (const connection of sockets) connection.destroy();
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(file); } catch (error) { /* ignored */ }
  }
}

async function testNormalization() {
  assert.deepStrictEqual(installedApps.NOTIFYING_APPS, [
    { id: 'osa', label: 'Oil Service Assistant' },
    { id: 'dpf', label: 'DPF Status' },
    { id: 'app-update-manager', label: 'App Update Manager' },
    { id: 'mgu-directory', label: 'Repo Explorer' }
  ]);
  assert.deepStrictEqual(installedApps.APP_IDS, ['osa', 'dpf', 'app-update-manager', 'mgu-directory']);

  const source = fs.readFileSync(path.join(__dirname, 'installed-apps.js'), 'utf8');
  assert(!source.includes("require('fs')") && !source.includes('child_process'));
  assert(!source.includes('/var/opt/public/oap'));
  assert(!source.includes('spritmonitor'));
  assert(!source.includes('osa-dev'));

  const available = installedApps.parseStatusReply({
    ok: true, api: 1,
    installedApps: {
      status: 'available', source: 'oap-registry',
      apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'installed', 'mgu-directory': 'installed', spritmonitor: 'installed' }
    }
  });
  assert.deepStrictEqual(available, {
    status: 'available', source: 'oap-registry',
    apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'installed', 'mgu-directory': 'installed' }
  });

  const partial = installedApps.parseStatusReply({
    ok: true, api: 1,
    installedApps: {
      status: 'unavailable', source: 'installed-packages',
      apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'weird', 'mgu-directory': 'installed' }
    }
  });
  assert.deepStrictEqual(partial, {
    status: 'unavailable', source: 'installed-packages',
    apps: { osa: 'installed', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'installed' }
  });

  for (const reply of [
    null,
    {},
    { ok: false },
    { ok: true, api: 2 },
    { ok: true, api: 1 },
    { ok: true, api: 1, installedApps: null },
    { ok: true, api: 1, installedApps: { status: 'available', source: 'unavailable', apps: {} } },
    { ok: true, api: 1, installedApps: { status: 'nonsense', source: 'oap-registry', apps: {} } },
    { ok: true, api: 1, installedApps: { status: 'available', source: 'nonsense', apps: {} } },
    { ok: true, api: 1, installedApps: { status: 'available', source: 'oap-registry', apps: [] } }
  ]) {
    assert.deepStrictEqual(installedApps.parseStatusReply(reply), installedApps.unavailable());
  }
}

async function testSocketClient() {
  // Valid reply, exact global status request, fresh result on every call.
  await withServer('ok', (request, count) => ({
    ok: true, api: 1,
    installedApps: count === 1
      ? { status: 'available', source: 'oap-registry', apps: { osa: 'installed', dpf: 'installed', 'app-update-manager': 'missing', 'mgu-directory': 'missing' } }
      : { status: 'available', source: 'oap-registry', apps: { osa: 'missing', dpf: 'installed', 'app-update-manager': 'installed', 'mgu-directory': 'installed' } }
  }), async env => {
    const first = await installedApps.read({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(first, {
      status: 'available', source: 'oap-registry',
      apps: { osa: 'installed', dpf: 'installed', 'app-update-manager': 'missing', 'mgu-directory': 'missing' }
    });
    const second = await installedApps.read({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(second, {
      status: 'available', source: 'oap-registry',
      apps: { osa: 'missing', dpf: 'installed', 'app-update-manager': 'installed', 'mgu-directory': 'installed' }
    });
    assert.equal(env.requests.length, 2);
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'status' });
    assert.deepStrictEqual(env.requests[1], { api: 1, op: 'status' });
  });

  // Legacy Background Tool without installedApps, malformed JSON and closed replies fail safely.
  await withServer('legacy', () => ({ ok: true, api: 1, version: '0.3.19' }), async env => {
    assert.deepStrictEqual(await installedApps.read({ socket: env.socket, timeoutMs: 500 }), installedApps.unavailable());
  });
  await withServer('badjson', () => '{not json\n', async env => {
    assert.deepStrictEqual(await installedApps.read({ socket: env.socket, timeoutMs: 500 }), installedApps.unavailable());
  });
  await withServer('close', () => undefined, async env => {
    // Accept and close without a response.
    const result = await installedApps.read({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(result, installedApps.unavailable());
    assert.equal(env.requests.length, 1);
  });

  // Timeout with an open connection.
  await withServer('timeout', () => null, async env => {
    const result = await installedApps.read({ socket: env.socket, timeoutMs: 80 });
    assert.deepStrictEqual(result, installedApps.unavailable());
    assert.equal(env.requests.length, 1);
  });

  // Missing socket fails safely.
  const missing = path.join(os.tmpdir(), 'nc-bg-missing-' + process.pid + '-' + Date.now() + '.sock');
  assert.deepStrictEqual(await installedApps.read({ socket: missing, timeoutMs: 100 }), installedApps.unavailable());
}

(async () => {
  await testNormalization();
  await testSocketClient();
  console.log('Installed applications client, normalization, error and fresh-read checks PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
