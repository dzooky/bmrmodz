'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const lifecycleFactory = require('./lifecycle');
const bootstrap = require('./online-bootstrap');
const { USE_CASE_ID } = require('./notification-center');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 2000);
  while (Date.now() < end) {
    if (fn()) return;
    await wait(5);
  }
  throw new Error('waitFor timeout');
}

function query(socket, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    let text = '';
    let done = false;
    function finish(error, value) {
      if (done) return;
      done = true;
      try { client.destroy(); } catch (e) {}
      if (error) reject(error); else resolve(value);
    }
    client.setTimeout(timeoutMs || 5000, () => finish(new Error('client timeout')));
    client.on('connect', () => client.write(JSON.stringify(payload) + '\n'));
    client.on('data', chunk => {
      text += String(chunk);
      const end = text.indexOf('\n');
      if (end < 0) return;
      try { finish(null, JSON.parse(text.slice(0, end))); } catch (e) { finish(e); }
    });
    client.on('error', finish);
    client.on('end', () => { if (!done) finish(new Error('connection ended without reply')); });
  });
}

function makeHeadlessApp(options) {
  const opts = options || {};
  const app = new EventEmitter();
  app.rhmiApplication = null;
  app.initializedCalls = 0;
  app.initialized = async () => { app.initializedCalls++; };
  app.startCalls = 0;
  app.start = async () => { app.startCalls++; };
  app.activeCalls = 0;
  app.registerActive = async () => { app.activeCalls++; };
  let factoryCalls = 0;
  const factory = new EventEmitter();
  const proxy = {
    init: async () => {},
    waitUntilAvailable: async () => {},
    heartBeat: { subscribe: async () => 11, unsubscribe: async () => {} },
    notify: { subscribe: async () => 12, unsubscribe: async () => {} },
    interactionState: { getValue: async () => 'READY' },
    start: async () => {},
    abort: async () => {},
    keepAlive: async () => {},
    proceed: async () => {}
  };
  factory.create = async useCaseId => {
    assert.equal(useCaseId, USE_CASE_ID);
    if (opts.failFactory) throw new Error('factory unavailable');
    return { proxy: proxy, token: 77 };
  };
  app.getUseCaseFactory = async () => {
    factoryCalls++;
    return factory;
  };
  app.factoryCalls = () => factoryCalls;
  return app;
}

async function headlessIntegrationAndNoInitialized() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-lifecycle-'));
  fs.chmodSync(dir, 0o700);
  const socket = path.join(dir, 'bmrmodz-notification-bridge.sock');
  let startCalls = 0;
  let startOptions = null;
  const lifecycle = lifecycleFactory.create({
    startBridge(options) {
      startCalls++;
      startOptions = options;
      return bootstrap.start(options);
    }
  });
  const app = makeHeadlessApp();
  const log = { info() {}, warn() {}, error() {} };
  const context = { app: app, log: log, dataDir: dir, spec: { version: '0.2.1' } };
  try {
    const bridge = lifecycle.onlineAppReady(context);
    assert(bridge, 'bridge starts in the headless hook');
    assert.equal(startCalls, 1);
    assert.equal(startOptions.app, app);
    assert.equal(startOptions.log, log);
    assert.equal(startOptions.dataDir, dir);
    assert.equal(startOptions.iconName, 'bmrmodz-notification-bridge_icon.png');
    assert.equal(startOptions.version, '0.2.1');
    assert.equal(startOptions.externalLifecycle, true);
    await waitFor(() => bridge.center.status().state === 'READY' && bridge.center.status().sessionStarted);
    assert.equal(app.initializedCalls, 0, 'UseCaseFactory/session does not require app.initialized()');
    assert.equal(app.startCalls, 0, 'external lifecycle does not call app.start()');
    assert.equal(app.activeCalls, 0, 'external lifecycle does not call registerActive()');
    assert.equal(app.factoryCalls(), 1);
    assert(fs.existsSync(socket), 'headless socket was created');
    assert.equal(fs.statSync(socket).mode & 0o777, 0o600, 'headless socket is owner-only');
    const status = await query(socket, { api: 1, op: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.version, '0.2.1');
    assert.equal(status.state, 'READY');
    assert.equal(status.sessionStarted, true);

    const again = lifecycle.onlineAppReady(context);
    assert.strictEqual(again, bridge, 'repeated hook returns the existing bridge');
    assert.equal(startCalls, 1, 'repeated hook creates no second server/session');
    assert.equal(app.factoryCalls(), 1, 'repeated hook creates no second session');
    const status2 = await query(socket, { api: 1, op: 'status' });
    assert.equal(status2.ok, true);

    await lifecycle.shutdown(context);
    assert(!fs.existsSync(socket), 'shutdown removes the socket');
    assert.equal(lifecycle.bridge.center.status().state, 'STOPPED');
  } finally {
    try { await lifecycle.shutdown(context); } catch (e) {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
}

function missingAppPreviewIsSafe() {
  let startCalls = 0;
  const warnings = [];
  const lifecycle = lifecycleFactory.create({
    startBridge() { startCalls++; return {}; },
    log: { info() {}, warn(message) { warnings.push(message); }, error() {} }
  });
  const bridge = lifecycle.onlineAppReady({ log: { info() {}, warn(message) { warnings.push(message); }, error() {} } });
  assert.equal(bridge, null);
  assert.equal(startCalls, 0, 'emulator without OnlineApp never creates a bridge');
  assert.equal(lifecycle.started, true);
  assert(warnings.some(message => message.indexOf('no OnlineApp') >= 0));
  return Promise.resolve(lifecycle.shutdown());
}

async function startupFailureIsIsolated() {
  let startCalls = 0;
  const errors = [];
  const lifecycle = lifecycleFactory.create({
    startBridge() { startCalls++; throw new Error('simulated bridge failure'); }
  });
  const app = makeHeadlessApp();
  const context = {
    app: app,
    dataDir: '/tmp/unused',
    log: { info() {}, warn() {}, error(message) { errors.push(message); } }
  };
  const bridge = lifecycle.onlineAppReady(context);
  assert.equal(bridge, null);
  assert.equal(startCalls, 1);
  assert(errors.some(message => message.indexOf('simulated bridge failure') >= 0));
  assert.equal(lifecycle.onlineAppReady(context), null);
  assert.equal(startCalls, 1, 'failure is not retried as a duplicate start');
  await lifecycle.shutdown(context);
}

async function shutdownFailureIsIsolated() {
  const warnings = [];
  const lifecycle = lifecycleFactory.create({
    startBridge() {
      return { shutdown() { return Promise.reject(new Error('close failed')); } };
    }
  });
  lifecycle.onlineAppReady({ app: makeHeadlessApp(), log: { info() {}, warn() {}, error() {} } });
  await lifecycle.shutdown({ log: { info() {}, warn(message) { warnings.push(message); }, error() {} } });
  assert(warnings.some(message => message.indexOf('close failed') >= 0));
}

(async () => {
  await headlessIntegrationAndNoInitialized();
  await missingAppPreviewIsSafe();
  await startupFailureIsIsolated();
  await shutdownFailureIsIsolated();
  console.log('Lifecycle headless socket/session, app.initialized independence, idempotency, preview guard and failure isolation PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
