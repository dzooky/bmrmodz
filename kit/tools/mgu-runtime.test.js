'use strict';
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 1500);
  while (Date.now() < end) {
    if (fn()) return;
    await wait(5);
  }
  throw new Error('waitFor timeout');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mgu-runtime-test-'));
const kitDir = path.join(root, 'source', 'javascript', 'kit');
fs.mkdirSync(kitDir, { recursive: true });
fs.mkdirSync(path.join(root, 'data'), { recursive: true });
fs.mkdirSync(path.join(root, 'rhmiData', 'resources'), { recursive: true });
fs.writeFileSync(path.join(root, 'rhmiData', 'application.json'), JSON.stringify({ application: { entryPoints: [] } }));
const runtimePath = path.join(kitDir, 'mgu.js');
fs.copyFileSync(path.join(__dirname, '..', 'runtime', 'mgu.js'), runtimePath);
fs.writeFileSync(path.join(kitDir, 'app-spec.json'), JSON.stringify({
  id: 'mgu-runtime-test',
  title: 'Runtime Test',
  version: '0.2.1',
  screens: [{ name: 'MAIN', kind: 'canvas', title: 'Runtime Test', buttons: [] }],
  settings: [],
  config: { customSettings: false },
  startWidget: null,
  stateIds: { MAIN: 1 }
}));

const sdkErrors = [];
const sdkLogger = {
  info() {},
  warn() {},
  error(...args) { sdkErrors.push(args.map(x => String(x)).join(' ')); },
  debug() {}
};

let activeConfig = { startReason: 'ENTRY_POINT', rhmi: true, startError: null };
class FakeOnlineApp extends EventEmitter {
  constructor() {
    super();
    this.startCount = 0;
    this.activeCount = 0;
    this.initializedCount = 0;
    this.startReason = 'UNKNOWN';
    this.rhmiApplication = null;
    FakeOnlineApp.instances.push(this);
  }
  async start() {
    this.startCount++;
    FakeOnlineApp.calls.push('start');
    if (activeConfig.startError) throw new Error(activeConfig.startError);
    this.startReason = activeConfig.startReason;
    if (activeConfig.rhmi) {
      this.rhmiApplication = {
        getByName() { return undefined; },
        on() {},
        mapEntryState() { return Promise.resolve(); },
        openEntryState() { return Promise.resolve(); },
        getResourceBundle() { return null; }
      };
    }
  }
  async registerActive() {
    this.activeCount++;
    FakeOnlineApp.calls.push('registerActive');
  }
  async initialized() {
    this.initializedCount++;
    FakeOnlineApp.calls.push('initialized');
  }
  getLastExecutedEntryPointUuid() { return null; }
}
FakeOnlineApp.instances = [];
FakeOnlineApp.calls = [];
FakeOnlineApp.reset = config => {
  activeConfig = Object.assign({ startReason: 'ENTRY_POINT', rhmi: true, startError: null }, config || {});
  FakeOnlineApp.instances = [];
  FakeOnlineApp.calls = [];
};

class FakeDisplay {
  constructor() {
    this.sheet = null;
    this.gpu = { waiting: false };
  }
}

const stubs = {
  './themes': { theme: () => ({ bg: 0, text: 0, dim: 0 }) },
  './i18n': { t: value => value },
  './notifications': { read: () => false, write() {} },
  './display': { Display: FakeDisplay },
  './hmi-text': { HmiText: class HmiText { set() { return Promise.resolve(); } } },
  './sheet': { listSheet: () => ({}) },
  './signals': { watch: async () => ({}), proxy: async () => null }
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'oap-sdk') return { OnlineApp: FakeOnlineApp, logging: { getSDKLogger: () => sdkLogger } };
  if (parent && parent.filename === runtimePath && Object.prototype.hasOwnProperty.call(stubs, request)) return stubs[request];
  return originalLoad.apply(this, arguments);
};
const runtime = require(runtimePath);

const realExit = process.exit;
let exitCalls = [];
process.exit = code => { exitCalls.push({ code: code, at: Date.now() }); };

async function configStateWithoutHookKeepsBehavior() {
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  let starts = 0;
  const result = await runtime.run({ start() { starts++; } });
  await wait(10);
  assert.strictEqual(result, undefined);
  assert.equal(starts, 0);
  assert.equal(FakeOnlineApp.instances.length, 1);
  const app = FakeOnlineApp.instances[0];
  assert.equal(app.startCount, 1);
  assert.equal(app.activeCount, 1);
  assert.equal(app.initializedCount, 0);
}

async function configStateHookStartsHeadlessService() {
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  let hookCalls = 0;
  let startCalls = 0;
  let seenContext = null;
  const result = await runtime.run({
    onlineAppReady(context) {
      hookCalls++;
      seenContext = context;
      FakeOnlineApp.calls.push('onlineAppReady');
    },
    start() { startCalls++; }
  });
  await wait(10);
  assert.strictEqual(result, undefined);
  assert.equal(hookCalls, 1);
  assert.equal(startCalls, 0, 'no RHMI UI start on CONFIG_STATE');
  assert.equal(FakeOnlineApp.instances.length, 1, 'exactly one OnlineApp');
  const app = FakeOnlineApp.instances[0];
  assert.strictEqual(seenContext.app, app);
  assert.equal(seenContext.dataDir, path.join(root, 'data'));
  assert.equal(seenContext.spec.version, '0.2.1');
  assert.equal(app.startCount, 1);
  assert.equal(app.activeCount, 1);
  assert.equal(app.initializedCount, 0);
  assert(FakeOnlineApp.calls.indexOf('start') < FakeOnlineApp.calls.indexOf('onlineAppReady'));
  assert(FakeOnlineApp.calls.indexOf('registerActive') < FakeOnlineApp.calls.indexOf('onlineAppReady'));
}

async function hookFailureIsContained() {
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  sdkErrors.length = 0;
  await runtime.run({
    onlineAppReady() { throw new Error('bridge hook failure'); }
  });
  await wait(20);
  assert.equal(FakeOnlineApp.instances.length, 1);
  assert.equal(exitCalls.length, 0, 'hook failure does not exit the process');
  assert(sdkErrors.some(message => message.indexOf('bridge hook failure') >= 0));

  sdkErrors.length = 0;
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  await runtime.run({
    onlineAppReady() { return Promise.reject(new Error('async bridge hook failure')); }
  });
  await wait(20);
  assert.equal(exitCalls.length, 0, 'hook rejection does not exit the process');
  assert(sdkErrors.some(message => message.indexOf('async bridge hook failure') >= 0));
}

async function normalStartHookBeforeUiAndInitializedOnce() {
  FakeOnlineApp.reset({ startReason: 'ENTRY_POINT', rhmi: true });
  const order = [];
  let ctx = null;
  const result = await runtime.run({
    onlineAppReady() {
      order.push('hook');
      FakeOnlineApp.calls.push('hook');
    },
    start(appCtx) {
      order.push('ui');
      FakeOnlineApp.calls.push('ui');
      ctx = appCtx;
    }
  });
  assert.deepStrictEqual(order, ['hook', 'ui']);
  assert.equal(FakeOnlineApp.instances.length, 1);
  const app = FakeOnlineApp.instances[0];
  assert.strictEqual(result.app, app);
  assert.strictEqual(ctx.app, app);
  assert.equal(app.startCount, 1);
  assert.equal(app.activeCount, 1);
  assert.equal(app.initializedCount, 1);
  const calls = FakeOnlineApp.calls;
  assert(calls.indexOf('start') < calls.indexOf('hook'));
  assert(calls.indexOf('hook') < calls.indexOf('ui'));
  assert(calls.indexOf('ui') < calls.indexOf('initialized'));
  assert.equal(calls.filter(call => call === 'start').length, 1);
  assert.equal(calls.filter(call => call === 'initialized').length, 1);
}

async function normalStartWithoutHookUnchanged() {
  FakeOnlineApp.reset({ startReason: 'ENTRY_POINT', rhmi: true });
  let starts = 0;
  const result = await runtime.run({ start() { starts++; } });
  assert(result && result.app === FakeOnlineApp.instances[0]);
  const app = FakeOnlineApp.instances[0];
  assert.equal(starts, 1);
  assert.equal(app.startCount, 1);
  assert.equal(app.initializedCount, 1);
  assert.equal(app.activeCount, 1);
}

async function shutdownHookAwaitsCleanupAndDoesNotUse200msTimer() {
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  const events = [];
  let finishCleanup = null;
  await runtime.run({
    onlineAppReady() {},
    onShutdown() {
      events.push('cleanup-start');
      return new Promise(resolve => {
        finishCleanup = () => { events.push('cleanup-end'); resolve(); };
      });
    }
  });
  const app = FakeOnlineApp.instances[0];
  exitCalls = [];
  app.emit('shutdown');
  await wait(300);
  assert.deepStrictEqual(events, ['cleanup-start']);
  assert.equal(exitCalls.length, 0, 'process waits for async cleanup past the old 200 ms timer');
  finishCleanup();
  await waitFor(() => exitCalls.length === 1);
  assert.deepStrictEqual(events, ['cleanup-start', 'cleanup-end']);
  assert.equal(exitCalls[0].code, 0);
  app.emit('shutdown');
  await wait(50);
  assert.equal(exitCalls.length, 1, 'shutdown is handled once');
}

async function shutdownHookTimeoutIsBounded() {
  FakeOnlineApp.reset({ startReason: 'CONFIG_STATE', rhmi: false });
  await runtime.run({
    onlineAppReady() {},
    onShutdown() { return new Promise(() => {}); }
  });
  const app = FakeOnlineApp.instances[0];
  exitCalls = [];
  const start = Date.now();
  app.emit('shutdown');
  await waitFor(() => exitCalls.length === 1, 1600);
  const elapsed = exitCalls[0].at - start;
  assert(elapsed >= 950 && elapsed < 1500, 'shutdown hook timeout exits around 1000 ms, got ' + elapsed);
  assert.equal(exitCalls[0].code, 0);
}

async function noHookShutdownKeeps200msBehavior() {
  FakeOnlineApp.reset({ startReason: 'ENTRY_POINT', rhmi: true });
  await runtime.run({ start() {} });
  const app = FakeOnlineApp.instances[0];
  exitCalls = [];
  const start = Date.now();
  app.emit('shutdown');
  await wait(80);
  assert.equal(exitCalls.length, 0);
  await waitFor(() => exitCalls.length === 1, 400);
  const elapsed = exitCalls[0].at - start;
  assert(elapsed >= 170 && elapsed < 500, 'non-hook apps keep the 200 ms shutdown timer, got ' + elapsed);
  app.emit('shutdown');
  await wait(50);
  assert.equal(exitCalls.length, 1);
}

(async () => {
  try {
    await configStateWithoutHookKeepsBehavior();
    await configStateHookStartsHeadlessService();
    await hookFailureIsContained();
    await normalStartHookBeforeUiAndInitializedOnce();
    await normalStartWithoutHookUnchanged();
    await shutdownHookAwaitsCleanupAndDoesNotUse200msTimer();
    await shutdownHookTimeoutIsBounded();
    await noHookShutdownKeeps200msBehavior();
    console.log('Runtime optional onlineAppReady/onShutdown hooks, CONFIG_STATE, single OnlineApp, failure isolation, shutdown ordering/timeout and no-hook compatibility PASS');
  } finally {
    process.exit = realExit;
    Module._load = originalLoad;
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (e) {}
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
