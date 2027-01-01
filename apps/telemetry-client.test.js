'use strict';
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const client = require('./telemetry-client');
const { serve: serveBackgroundTool } = require('../tools/background-tool/service');

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bmr-telemetry-client-' + tag + '-'));
}
function cleanup(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of names) {
    const file = path.join(dir, name);
    try { fs.unlinkSync(file); } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}
function shortPath(tag) {
  return path.join(os.tmpdir(), 'btc-' + process.pid + '-' + Date.now() + '-' + Math.floor(Math.random() * 1e6) + '-' + tag + '.sock');
}

function withServer(tag, onRequest, fn) {
  return (async () => {
    const socket = shortPath(tag);
    const sockets = new Set();
    const requests = [];
    const server = net.createServer(connection => {
      sockets.add(connection);
      connection.on('close', () => sockets.delete(connection));
      connection.on('error', () => {});
      let raw = '';
      connection.on('data', chunk => {
        raw += chunk.toString('utf8');
        const newline = raw.indexOf('\n');
        if (newline < 0) return;
        let request = null;
        try { request = JSON.parse(raw.slice(0, newline)); } catch (_) { /* ignored */ }
        requests.push(request);
        const outcome = onRequest ? onRequest(request, connection) : { reply: { ok: true, api: 1 } };
        if (outcome && outcome.reply !== undefined) {
          if (outcome.reply === null) return;
          connection.end(JSON.stringify(outcome.reply) + '\n');
        }
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socket, resolve);
    });
    try {
      return await fn({ socket: socket, requests: requests });
    } finally {
      for (const connection of sockets) {
        try { connection.destroy(); } catch (_) { /* ignored */ }
      }
      await new Promise(resolve => server.close(resolve));
      try { fs.unlinkSync(socket); } catch (_) { /* ignored */ }
    }
  })();
}

(async () => {
  // Valid proof creation, request contract, 0600 permission, atomic proof and cleanup.
  {
    const dir = tempDir('valid');
    let proofSnapshot = null;
    let requestSnapshot = null;
    try {
      await withServer('valid', (request) => {
        requestSnapshot = request;
        const proofPath = path.join(dir, client.PROOF_FILE);
        const stat = fs.statSync(proofPath);
        proofSnapshot = {
          mode: stat.mode & 0o777,
          body: JSON.parse(fs.readFileSync(proofPath, 'utf8')),
          leftovers: fs.readdirSync(dir).filter(name => name.indexOf('.tmp-') >= 0)
        };
        return { reply: { ok: true, api: 1 } };
      }, async env => {
        const result = await client.reportLaunch('osa', {
          dataDir: dir, socket: env.socket, timeoutMs: 500, now: () => 1700000000000
        });
        assert.deepStrictEqual(result, { ok: true });
        assert.strictEqual(env.requests.length, 1);
      });
      assert.deepStrictEqual(Object.keys(requestSnapshot).sort(), ['api', 'appId', 'directory', 'op', 'token']);
      assert.strictEqual(requestSnapshot.api, 1);
      assert.strictEqual(requestSnapshot.op, 'appLaunch');
      assert.strictEqual(requestSnapshot.appId, 'osa');
      assert.strictEqual(requestSnapshot.directory, dir);
      assert.ok(/^[a-f0-9]{64}$/.test(requestSnapshot.token));
      assert.strictEqual(proofSnapshot.mode, 0o600);
      assert.deepStrictEqual(proofSnapshot.body, { token: requestSnapshot.token, issuedAt: 1700000000000 });
      assert.deepStrictEqual(proofSnapshot.leftovers, []);
      assert.strictEqual(fs.existsSync(path.join(dir, client.PROOF_FILE)), false,
        'proof is cleaned up after Background Tool replies');
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Correct appId and directory for another application.
  {
    const dir = tempDir('dpf');
    try {
      let captured = null;
      await withServer('dpf', (request) => {
        captured = request;
        return { reply: { ok: true, api: 1 } };
      }, async env => {
        assert.deepStrictEqual(await client.reportLaunch('dpf', {
          dataDir: dir, socket: env.socket, timeoutMs: 500
        }), { ok: true });
      });
      assert.strictEqual(captured.appId, 'dpf');
      assert.strictEqual(captured.directory, dir);
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // No duplicate report during the same process startup.
  {
    const dir = tempDir('once');
    try {
      await withServer('once', () => ({ reply: { ok: true, api: 1 } }), async env => {
        const first = client.reportLaunch('osa', { dataDir: dir, socket: env.socket, timeoutMs: 500 });
        const second = client.reportLaunch('osa', { dataDir: dir, socket: env.socket, timeoutMs: 500 });
        assert.deepStrictEqual(await Promise.all([first, second]),
          [{ ok: true }, { ok: false, reason: 'ALREADY_REPORTED' }]);
        assert.strictEqual(env.requests.length, 1, 'duplicate startup call must not send twice');
      });
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Background Tool unavailable: resolves silently without throwing.
  {
    const dir = tempDir('unavailable');
    try {
      const missing = shortPath('missing');
      const result = await client.reportLaunch('osa', { dataDir: dir, socket: missing, timeoutMs: 100 });
      assert.deepStrictEqual(result, { ok: false, reason: 'UNAVAILABLE' });
      assert.strictEqual(fs.existsSync(path.join(dir, client.PROOF_FILE)), true,
        'proof remains safely for a possible delayed read when no reply arrived');
      assert.strictEqual(fs.existsSync(path.dirname(missing)), true);
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Socket timeout: bounded and silent.
  {
    const dir = tempDir('timeout');
    try {
      await withServer('timeout', () => ({ reply: null }), async env => {
        const started = Date.now();
        const result = await client.reportLaunch('osa', { dataDir: dir, socket: env.socket, timeoutMs: 80 });
        const elapsed = Date.now() - started;
        assert.deepStrictEqual(result, { ok: false, reason: 'UNAVAILABLE' });
        assert.ok(elapsed < 1000, 'socket timeout must be short and non-blocking: ' + elapsed);
        assert.strictEqual(env.requests.length, 1);
        assert.strictEqual(fs.existsSync(path.join(dir, client.PROOF_FILE)), true,
          'proof is left on timeout in case Background Tool still reads it');
      });
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Consent disabled: real Background Tool rejects without counting and app continues.
  {
    const dir = tempDir('disabled');
    const socket = path.join(dir, 'bg.sock');
    const state = path.join(dir, 'rules.json');
    const service = serveBackgroundTool({
      socket: socket,
      state: state,
      connect: async () => { throw Error('Unexpected Data Tool connection'); }
    });
    try {
      await new Promise((resolve, reject) => {
        service.server.once('listening', resolve);
        service.server.once('error', reject);
      });
      const result = await client.reportLaunch('osa', { dataDir: dir, socket: socket, timeoutMs: 500 });
      assert.deepStrictEqual(result, { ok: false, reason: 'TELEMETRY_DISABLED' });
      assert.strictEqual(fs.existsSync(path.join(dir, 'activation-telemetry.json')), false);
    } finally {
      service.close();
      await new Promise(resolve => service.server.once('close', resolve));
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Invalid arguments and proof write failure never throw to the application.
  {
    const dir = tempDir('failure');
    try {
      assert.deepStrictEqual(await client.reportLaunch('osa', {}), { ok: false, reason: 'INVALID_DATA_DIR' });
      assert.deepStrictEqual(await client.reportLaunch('Bad App', { dataDir: dir }),
        { ok: false, reason: 'INVALID_APP' });
      const failingIo = Object.assign({}, fs, {
        renameSync: function () { throw Error('simulated atomic rename failure'); }
      });
      const result = await client.reportLaunch('osa', {
        dataDir: dir, socket: shortPath('unused'), timeoutMs: 100, fs: failingIo
      });
      assert.deepStrictEqual(result, { ok: false, reason: 'PROOF_WRITE_FAILED' });
      assert.deepStrictEqual(fs.readdirSync(dir), [], 'failed proof write leaves no temporary file');
    } finally {
      cleanup(dir);
      client.resetForTests();
    }
  }

  // Static integration checks for all applications transferred in this release.
  const integrations = [
    { dir: 'osa', id: 'osa', call: "if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('osa', { dataDir: ctx.dataDir });" },
    { dir: 'dpf', id: 'dpf', call: "if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('dpf', { dataDir: ctx.dataDir });" },
    { dir: 'app-update-manager', id: 'app-update-manager', call: "if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('app-update-manager', { dataDir: ctx.dataDir });" },
    { dir: 'mgu-directory', id: 'mgu-directory', call: "if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('mgu-directory', { dataDir: ctx.dataDir });" }
  ];
  for (const integration of integrations) {
    const appDir = path.join(__dirname, integration.dir);
    const source = fs.readFileSync(path.join(appDir, 'main.js'), 'utf8');
    const manifest = JSON.parse(fs.readFileSync(path.join(appDir, 'app.json'), 'utf8'));
    assert.ok(source.includes("const telemetryClient = require('./telemetry-client');"), integration.id + ': require helper');
    assert.strictEqual(source.split('telemetryClient.reportLaunch(').length - 1, 1,
      integration.id + ': exactly one launch report call');
    assert.ok(source.includes(integration.call), integration.id + ': startup report call');
    assert.ok(source.indexOf(integration.call) > source.indexOf('start(ctx)'),
      integration.id + ': report is inside start(ctx)');
    assert.strictEqual(manifest.id, integration.id);
    assert.strictEqual(manifest.requires['bmrmodz-background-tool'], '0.3.26',
      integration.id + ': minimum Background Tool version');
    assert.strictEqual(fs.existsSync(path.join(appDir, 'telemetry-client.js')), false,
      integration.id + ': must not duplicate shared helper');
  }
  const buildSource = fs.readFileSync(path.join(__dirname, '..', 'kit', 'tools', 'build.py'), 'utf8');
  assert.ok(buildSource.includes("os.path.join(APPS, 'telemetry-client.js')"),
    'build tooling must include the shared helper in packages');
  assert.ok(buildSource.includes("require('./telemetry-client')"),
    'build tooling must detect apps using the shared helper');

  console.log('Shared telemetry client, startup integration, proof, timeout and consent tests PASS');
})().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
