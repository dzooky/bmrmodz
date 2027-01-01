'use strict';
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const telemetryModule = require('./activation-telemetry');
const createStoreNotifyTest = require('./store-notify-test').create;
const { serve } = require('./service');

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bt-activation-telemetry-' + tag + '-'));
}
function cleanup(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of entries) {
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) cleanup(file); else fs.unlinkSync(file);
    } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}
function readState(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Direct counter lifecycle: activation begin, repeated same cycle, new cycle.
{
  const dir = tempDir('counters');
  const file = path.join(dir, 'activation-telemetry.json');
  let enabled = true;
  const telemetry = telemetryModule.create({ file, consent: () => enabled });
  assert.deepStrictEqual(telemetry.getState(), telemetryModule.defaults());
  assert.deepStrictEqual(telemetry.beginActivation('msn-a1'), { ok: true, changed: true });
  let state = telemetry.getState();
  assert.strictEqual(state.totalActivations, 1);
  assert.strictEqual(state.currentActivationId, 'msn-a1');
  assert.deepStrictEqual(state.currentApps, {});
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);

  const first = telemetry.recordLaunch('osa', 'msn-a1');
  assert.strictEqual(first.ok, true);
  assert.strictEqual(first.firstInActivation, true);
  state = telemetry.getState();
  assert.deepStrictEqual(state.currentApps, { osa: true });
  assert.strictEqual(state.appActivations.osa, 1);
  assert.strictEqual(state.appLaunches.osa, 1);

  const second = telemetry.recordLaunch('osa', 'msn-a1');
  assert.strictEqual(second.ok, true);
  assert.strictEqual(second.firstInActivation, false);
  state = telemetry.getState();
  assert.strictEqual(state.appActivations.osa, 1);
  assert.strictEqual(state.appLaunches.osa, 2);

  // Service restart reuses the same cycleId and preserves currentApps/counters.
  const restarted = telemetryModule.create({ file, consent: () => true });
  assert.deepStrictEqual(restarted.beginActivation('msn-a1'), { ok: true, changed: false });
  state = restarted.getState();
  assert.strictEqual(state.totalActivations, 1);
  assert.deepStrictEqual(state.currentApps, { osa: true });
  const afterRestart = restarted.recordLaunch('osa', 'msn-a1');
  assert.strictEqual(afterRestart.ok, true);
  assert.strictEqual(afterRestart.firstInActivation, false);
  state = restarted.getState();
  assert.strictEqual(state.appActivations.osa, 1);
  assert.strictEqual(state.appLaunches.osa, 3);

  // A different cycleId increments totalActivations exactly once and resets currentApps.
  assert.deepStrictEqual(restarted.beginActivation('msn-a2'), { ok: true, changed: true });
  assert.deepStrictEqual(restarted.beginActivation('msn-a2'), { ok: true, changed: false });
  state = restarted.getState();
  assert.strictEqual(state.totalActivations, 2);
  assert.strictEqual(state.currentActivationId, 'msn-a2');
  assert.deepStrictEqual(state.currentApps, {});
  restarted.recordLaunch('osa', 'msn-a2');
  state = restarted.getState();
  assert.strictEqual(state.appActivations.osa, 2);
  assert.strictEqual(state.appLaunches.osa, 4);
  cleanup(dir);
}

// Consent gate: disabled does nothing, enabling starts from the current activation.
{
  const dir = tempDir('consent');
  const file = path.join(dir, 'activation-telemetry.json');
  let enabled = false;
  const telemetry = telemetryModule.create({ file, consent: () => enabled });
  assert.strictEqual(telemetry.beginActivation('msn-1').ok, false);
  assert.strictEqual(telemetry.recordLaunch('osa', 'msn-1').ok, false);
  assert.strictEqual(fs.existsSync(file), false, 'disabled consent must not create telemetry state');
  assert.strictEqual(telemetry.getState().totalActivations, 0);

  enabled = true;
  assert.deepStrictEqual(telemetry.beginActivation('msn-2'), { ok: true, changed: true });
  let state = telemetry.getState();
  assert.strictEqual(state.totalActivations, 1);
  assert.strictEqual(state.currentActivationId, 'msn-2');
  assert.deepStrictEqual(state.currentApps, {});
  assert.deepStrictEqual(state.appActivations, {});
  assert.deepStrictEqual(state.appLaunches, {});
  telemetry.recordLaunch('osa', 'msn-2');
  state = telemetry.getState();
  assert.strictEqual(state.appActivations.osa, 1);
  assert.strictEqual(state.appLaunches.osa, 1);

  // Disabling immediately stops counting and enabling again does not reconstruct old events.
  enabled = false;
  assert.strictEqual(telemetry.beginActivation('msn-3').ok, false);
  assert.strictEqual(telemetry.recordLaunch('dpf', 'msn-3').ok, false);
  assert.deepStrictEqual(telemetry.getState(), state);
  enabled = true;
  telemetry.beginActivation('msn-3');
  state = telemetry.getState();
  assert.strictEqual(state.totalActivations, 2);
  assert.strictEqual(state.currentActivationId, 'msn-3');
  assert.deepStrictEqual(state.currentApps, {});
  assert.strictEqual(state.appLaunches.dpf, undefined, 'disabled launches must not be reconstructed');
  assert.strictEqual(state.appActivations.dpf, undefined);
  cleanup(dir);
}

// Validation, invalid app IDs, missing/corrupted state recovery and bounded growth.
{
  assert.strictEqual(telemetryModule.validAppId('osa'), true);
  assert.strictEqual(telemetryModule.validAppId('app-update-manager'), true);
  for (const bad of ['', 'OSA', 'bad id', 'a'.repeat(33), 'diagnostics',
    'background-test', '__proto__', 'constructor', null, 12]) {
    assert.strictEqual(telemetryModule.validAppId(bad), false, 'invalid app id: ' + String(bad));
  }
  assert.strictEqual(telemetryModule.validActivationId('msn-1700000000000-abcd1234'), true);
  assert.strictEqual(telemetryModule.validActivationId('bad id'), false);
  assert.strictEqual(telemetryModule.validActivationId(''), false);

  const dir = tempDir('validation');
  const file = path.join(dir, 'activation-telemetry.json');
  const telemetry = telemetryModule.create({ file, consent: () => true });
  telemetry.beginActivation('msn-v1');
  const before = telemetry.getState();
  for (const bad of ['', 'OSA', 'bad id', 'diagnostics', 'background-test', 'constructor', 12, null]) {
    assert.strictEqual(telemetry.recordLaunch(bad, 'msn-v1').error, 'INVALID_APP_ID');
  }
  assert.deepStrictEqual(telemetry.getState(), before);

  // Missing state starts at defaults.
  assert.deepStrictEqual(telemetryModule.create({
    file: path.join(dir, 'missing.json'), consent: () => true
  }).getState(), telemetryModule.defaults());

  // Corrupted and invalid states reset safely to defaults.
  const corrupt = path.join(dir, 'corrupt.json');
  fs.writeFileSync(corrupt, '{broken');
  assert.deepStrictEqual(telemetryModule.create({ file: corrupt, consent: () => true }).getState(),
    telemetryModule.defaults());
  const invalidStates = [
    { schemaVersion: 2, totalActivations: 0, currentActivationId: null, currentApps: {}, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: -1, currentActivationId: null, currentApps: {}, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 1.5, currentActivationId: null, currentApps: {}, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 0, currentActivationId: 'msn-1', currentApps: {}, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 1, currentActivationId: null, currentApps: { osa: true }, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 1, currentActivationId: 'msn-1', currentApps: { 'Bad ID': true }, appActivations: {}, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 1, currentActivationId: 'msn-1', currentApps: {}, appActivations: { osa: -1 }, appLaunches: {} },
    { schemaVersion: 1, totalActivations: 1, currentActivationId: 'msn-1', currentApps: {}, appActivations: {}, appLaunches: { osa: '1' } }
  ];
  for (const invalid of invalidStates) {
    fs.writeFileSync(corrupt, JSON.stringify(invalid));
    assert.deepStrictEqual(telemetryModule.create({ file: corrupt, consent: () => true }).getState(),
      telemetryModule.defaults());
  }
  const hugeApps = {};
  for (let i = 0; i < telemetryModule.MAX_TRACKED_APPS + 1; i++) hugeApps['app' + i] = 1;
  assert.strictEqual(telemetryModule.normalizeState({
    schemaVersion: 1, totalActivations: 1, currentActivationId: 'msn-1',
    currentApps: {}, appActivations: {}, appLaunches: hugeApps
  }), null, 'unbounded app maps are rejected');

  // Recovery rewrites a valid atomic state on the first accepted event.
  const recovered = telemetryModule.create({ file: corrupt, consent: () => true });
  assert.strictEqual(recovered.beginActivation('msn-recovered').ok, true);
  assert.strictEqual(recovered.recordLaunch('osa', 'msn-recovered').ok, true);
  assert.strictEqual(readState(corrupt).totalActivations, 1);
  assert.strictEqual(readState(corrupt).appLaunches.osa, 1);
  assert.strictEqual(fs.existsSync(corrupt + '.tmp'), false);
  cleanup(dir);
}

// Atomic persistence, fsync and interrupted write cleanup.
{
  const dir = tempDir('atomic');
  const file = path.join(dir, 'activation-telemetry.json');
  let fsyncs = 0;
  const spyIo = Object.assign({}, fs, {
    fsyncSync: function (fd) { fsyncs++; return fs.fsyncSync(fd); }
  });
  const telemetry = telemetryModule.create({ file, io: spyIo, consent: () => true });
  telemetry.beginActivation('msn-atomic');
  assert.ok(fsyncs >= 1, 'state write must fsync before rename');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepStrictEqual(readState(file).totalActivations, 1);

  // Stale interrupted temporary file is removed and does not corrupt the state.
  fs.writeFileSync(file + '.tmp', 'partial write');
  telemetry.recordLaunch('osa', 'msn-atomic');
  assert.strictEqual(fs.existsSync(file + '.tmp'), false);
  assert.strictEqual(readState(file).appLaunches.osa, 1);

  // A failed atomic write returns an error, keeps previous state and cleans the temporary file.
  const failingFile = path.join(dir, 'failing.json');
  const good = telemetryModule.create({ file: failingFile, consent: () => true });
  good.beginActivation('msn-good');
  const before = good.getState();
  const brokenIo = Object.assign({}, fs, {
    renameSync: function () { throw Error('simulated interrupted write'); }
  });
  const failing = telemetryModule.create({ file: failingFile, io: brokenIo, consent: () => true });
  const failed = failing.recordLaunch('osa', 'msn-good');
  assert.strictEqual(failed.ok, false);
  assert.strictEqual(failed.error, 'TELEMETRY_UNAVAILABLE');
  assert.deepStrictEqual(failing.getState(), before);
  assert.deepStrictEqual(readState(failingFile), before);
  assert.strictEqual(fs.existsSync(failingFile + '.tmp'), false);
  cleanup(dir);
}

// Concurrent launch requests must not lose increments.
(async () => {
  {
    const dir = tempDir('concurrent');
    const file = path.join(dir, 'activation-telemetry.json');
    const telemetry = telemetryModule.create({ file, consent: () => true });
    telemetry.beginActivation('msn-concurrent');
    await Promise.all(Array.from({ length: 16 }, () => Promise.resolve().then(() => {
      return telemetry.recordLaunch('osa', 'msn-concurrent');
    })));
    const state = telemetry.getState();
    assert.strictEqual(state.totalActivations, 1);
    assert.strictEqual(state.appActivations.osa, 1);
    assert.strictEqual(state.appLaunches.osa, 16);
    assert.strictEqual(readState(file).appLaunches.osa, 16);
    cleanup(dir);
  }

  // Integration with the existing store-notify boot/wake cycle lifecycle.
  {
    const dir = tempDir('lifecycle');
    const file = path.join(dir, 'activation-telemetry.json');
    function makeStore(bootId, monoValue, boottimeValue, telemetry) {
      const wall = 1700000000000;
      return createStoreNotifyTest({
        stateDir: dir,
        bootId: bootId,
        bootTimeMs: wall - 1000,
        now: () => wall,
        mono: () => monoValue,
        readBoottime: () => boottimeValue,
        log: () => {},
        leaseFile: path.join(dir, 'missing-lease.json'),
        statusFile: path.join(dir, 'missing-status.json'),
        rendererSocket: path.join(dir, 'missing-renderer.sock'),
        notificationSocket: path.join(dir, 'missing-notification.sock'),
        updaterSocket: path.join(dir, 'missing-updater.sock'),
        requestNotification: async () => ({ ok: false }),
        requestUpdaterStatus: async () => ({ type: 'state', online: false }),
        requestUpdaterCheck: async () => ({}),
        requestUpdaterInstall: async () => ({}),
        readDeployPending: () => [],
        pendingRebootPollMs: 0,
        wakeGapMs: 30000,
        setInterval: () => null,
        clearInterval: () => {},
        telemetry: telemetry
      });
    }
    const telemetry = telemetryModule.create({ file, consent: () => true });
    const store1 = makeStore('boot-test-1', 500, 1500, telemetry);
    await store1.trigger('startup');
    await new Promise(resolve => setImmediate(resolve));
    let state = telemetry.getState();
    assert.strictEqual(state.totalActivations, 1, 'first boot creates one activation');
    assert.strictEqual(state.currentActivationId, store1.activationId());
    assert.ok(/^msn-/.test(state.currentActivationId));
    telemetry.recordLaunch('osa', store1.activationId());
    store1.close();

    // Background Tool restart in the same boot/cycle reuses cycleId without incrementing.
    const telemetry2 = telemetryModule.create({ file, consent: () => true });
    const store2 = makeStore('boot-test-1', 500, 1500, telemetry2);
    await store2.trigger('startup');
    await new Promise(resolve => setImmediate(resolve));
    state = telemetry2.getState();
    assert.strictEqual(state.totalActivations, 1, 'same cycle restart must not increment');
    assert.strictEqual(state.currentActivationId, store1.activationId());
    assert.deepStrictEqual(state.currentApps, { osa: true });
    store2.close();

    // New boot (different bootId/cycleId) increments exactly once.
    const telemetry3 = telemetryModule.create({ file, consent: () => true });
    const store3 = makeStore('boot-test-2', 600, 1600, telemetry3);
    await store3.trigger('startup');
    await new Promise(resolve => setImmediate(resolve));
    state = telemetry3.getState();
    assert.strictEqual(state.totalActivations, 2);
    assert.notStrictEqual(state.currentActivationId, store1.activationId());
    assert.strictEqual(state.currentActivationId, store3.activationId());
    store3.close();
    cleanup(dir);
  }

  // Service API: consent gate, authorization, invalid requests and concurrent launches.
  {
    const dir = tempDir('service');
    const socket = path.join(dir, 'ctl.sock');
    const activation = { id: 'msn-service-1' };
    const clock = 1700000000000;
    const tokenOsa = 'a'.repeat(64);
    const tokenDpf = 'b'.repeat(64);
    const osaDir = '/var/opt/public/oap/oap_12255/data';
    const dpfDir = '/var/opt/public/oap/oap_12260/data';
    const proofs = {};
    proofs[osaDir] = { appId: 'osa', token: tokenOsa, issuedAt: clock };
    proofs[dpfDir] = { appId: 'dpf', token: tokenDpf, issuedAt: clock };
    const proofReader = directory => {
      if (!proofs[directory]) throw Error('missing proof');
      return proofs[directory];
    };
    const launchRequest = (appId, directory, token) => ({
      api: 1, op: 'appLaunch', appId,
      directory: directory || (appId === 'osa' ? osaDir : dpfDir),
      token: token || (appId === 'osa' ? tokenOsa : tokenDpf)
    });
    const storeNotify = {
      register: () => ({ ok: false, error: 'UNSUPPORTED' }),
      start: function () {},
      close: function () {},
      infoStatus: () => null,
      activationId: () => activation.id
    };
    const s = serve({
      socket,
      state: path.join(dir, 'rules.json'),
      connect: async () => { throw Error('Unexpected connection'); },
      storeNotify,
      telemetryProof: proofReader,
      now: () => clock
    });
    const ask = req => new Promise((resolve, reject) => {
      const c = net.createConnection(socket);
      let raw = '', result, failure = null;
      function parse() {
        if (result === undefined && failure === null) {
          try { result = JSON.parse(raw); } catch (error) { failure = error; }
        }
      }
      c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
      c.on('data', chunk => {
        raw += chunk;
        if (raw.indexOf('\n') >= 0) { parse(); c.end(); }
      });
      c.on('end', parse);
      c.on('error', error => { if (failure === null) failure = error; });
      c.on('close', () => { if (failure) reject(failure); else resolve(result); });
    });
    const waitClose = () => new Promise(resolve => s.server.once('close', resolve));
    try {
      await new Promise((resolve, reject) => {
        s.server.once('listening', resolve);
        s.server.once('error', reject);
      });
      const status = await ask({ api: 1, op: 'status' });
      assert.ok(status.features.indexOf('activation-telemetry') >= 0);
      assert.deepStrictEqual(status.telemetry, { enabled: false });
      assert.deepStrictEqual(await ask({ api: 1, op: 'telemetrySettings' }),
        { ok: true, api: 1, version: 1, enabled: false });

      // Disabled consent: no counting, no state file.
      assert.strictEqual((await ask(launchRequest('osa'))).error, 'TELEMETRY_DISABLED');
      assert.strictEqual(fs.existsSync(path.join(dir, 'activation-telemetry.json')), false);

      // Invalid consent requests are rejected.
      for (const bad of [
        { api: 1, op: 'telemetrySettings', extra: true },
        { api: 1, op: 'setTelemetryConsent' },
        { api: 1, op: 'setTelemetryConsent', enabled: 'true' },
        { api: 1, op: 'setTelemetryConsent', enabled: true, extra: 1 }
      ]) {
        assert.strictEqual((await ask(bad)).ok, false, JSON.stringify(bad));
      }

      // Enabling consent counts the current activation only, without historical launches.
      assert.deepStrictEqual(await ask({ api: 1, op: 'setTelemetryConsent', enabled: true }),
        { ok: true, api: 1, version: 1, enabled: true });
      let saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.totalActivations, 1);
      assert.strictEqual(saved.currentActivationId, 'msn-service-1');
      assert.deepStrictEqual(saved.currentApps, {});
      assert.deepStrictEqual(saved.appLaunches, {});
      assert.strictEqual(fs.statSync(path.join(dir, 'telemetry-settings.json')).mode & 0o777, 0o600);
      assert.deepStrictEqual((await ask({ api: 1, op: 'telemetrySettings' })).enabled, true);
      assert.deepStrictEqual((await ask({ api: 1, op: 'status' })).telemetry, { enabled: true });

      // Invalid appId / missing proof / extra fields / third-party apps are rejected.
      assert.strictEqual((await ask(launchRequest('Bad ID'))).error, 'INVALID_APP_ID');
      assert.strictEqual((await ask(launchRequest('constructor'))).error, 'INVALID_APP_ID');
      assert.strictEqual((await ask(Object.assign({}, launchRequest('osa'), { activationId: 'fake' }))).error,
        'INVALID_REQUEST');
      assert.strictEqual((await ask({ api: 1, op: 'appLaunch', appId: 'osa' })).error, 'INVALID_REQUEST');
      assert.strictEqual((await ask({ api: 1, op: 'appLaunch' })).error, 'INVALID_REQUEST');
      assert.strictEqual((await ask({
        api: 1, op: 'appLaunch', appId: 'jap_ridetube',
        directory: '/var/opt/public/oap/oap_12259/data', token: 'c'.repeat(64)
      })).error, 'APP_NOT_AUTHORIZED', 'third-party applications are not telemetry clients');

      // Authorized launches update counters; repeat launch increments only appLaunches.
      assert.deepStrictEqual(await ask(launchRequest('osa')), { ok: true, api: 1 });
      saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.appActivations.osa, 1);
      assert.strictEqual(saved.appLaunches.osa, 1);
      await ask(launchRequest('osa'));
      saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.appActivations.osa, 1);
      assert.strictEqual(saved.appLaunches.osa, 2);

      // Concurrent launch requests within the documented 8-connection limit all persist.
      const parallel = await Promise.all(Array.from({ length: 8 }, () =>
        ask(launchRequest('dpf'))));
      assert.ok(parallel.every(reply => reply.ok === true));
      saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.appActivations.dpf, 1);
      assert.strictEqual(saved.appLaunches.dpf, 8);

      // Disabling stops counting immediately.
      await ask({ api: 1, op: 'setTelemetryConsent', enabled: false });
      const beforeDisabled = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual((await ask(launchRequest('osa'))).error, 'TELEMETRY_DISABLED');
      assert.deepStrictEqual(readState(path.join(dir, 'activation-telemetry.json')), beforeDisabled);
    } finally {
      s.close();
      await waitClose();
    }

    // Service restart with the same activationId does not increment totalActivations.
    const s2 = serve({
      socket,
      state: path.join(dir, 'rules.json'),
      connect: async () => { throw Error('Unexpected connection'); },
      storeNotify,
      telemetryProof: proofReader,
      now: () => clock
    });
    const ask2 = req => new Promise((resolve, reject) => {
      const c = net.createConnection(socket);
      let raw = '', result, failure = null;
      function parse() {
        if (result === undefined && failure === null) {
          try { result = JSON.parse(raw); } catch (error) { failure = error; }
        }
      }
      c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
      c.on('data', chunk => {
        raw += chunk;
        if (raw.indexOf('\n') >= 0) { parse(); c.end(); }
      });
      c.on('end', parse);
      c.on('error', error => { if (failure === null) failure = error; });
      c.on('close', () => { if (failure) reject(failure); else resolve(result); });
    });
    const waitClose2 = () => new Promise(resolve => s2.server.once('close', resolve));
    try {
      await new Promise((resolve, reject) => {
        s2.server.once('listening', resolve);
        s2.server.once('error', reject);
      });
      await ask2({ api: 1, op: 'setTelemetryConsent', enabled: true });
      await ask2(launchRequest('osa'));
      let saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.totalActivations, 1, 'same cycle after service restart must not increment');
      assert.strictEqual(saved.appLaunches.osa, 3);

      // A new activationId increments totalActivations exactly once.
      activation.id = 'msn-service-2';
      await ask2(launchRequest('osa'));
      await ask2(launchRequest('osa'));
      saved = readState(path.join(dir, 'activation-telemetry.json'));
      assert.strictEqual(saved.totalActivations, 2);
      assert.strictEqual(saved.currentActivationId, 'msn-service-2');
      assert.strictEqual(saved.appActivations.osa, 2);
      assert.strictEqual(saved.appLaunches.osa, 5);
    } finally {
      s2.close();
      await waitClose2();
      cleanup(dir);
    }
  }

  console.log('Activation and app launch telemetry tests passed');
})().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
