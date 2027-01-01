'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');
const catalogModule = require('./catalog');
const operationJournal = require('./operation-journal');
const orchestratorModule = require('./install-orchestrator');
const installStatus = require('./install-status');

// Test fixture: production applications are discovered at runtime, but these
// orchestrator tests verify install flows against a stable catalog fixture.
const bundledCatalog = catalogModule.buildBundledWithApplications([
  {
    key: 'app-update-manager',
    repositoryKey: 'bmrmodz-dev',
    packageId: 'app-update-manager',
    title: 'App Update Manager',
    description: 'Automatic update management for MGU applications.',
    version: '0.2.6'
  },
  {
    key: 'spritmonitor',
    repositoryKey: 'bmrmodz-dev',
    packageId: 'spritmonitor',
    title: 'Spritmonitor',
    description: 'Third-party app for Spritmonitor.de.',
    version: '0.1.46'
  }
]);

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function waitFor(predicate, label, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 1500);
  return new Promise((resolve, reject) => {
    const poll = () => {
      let ok = false;
      try { ok = !!predicate(); } catch (error) { ok = false; }
      if (ok) return resolve();
      if (Date.now() >= deadline) return reject(new Error('timed out waiting for ' + label));
      setTimeout(poll, 5);
    };
    poll();
  });
}

function removeDir(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const st = fs.lstatSync(file);
    if (st.isDirectory()) removeDir(file);
    else fs.unlinkSync(file);
  }
  fs.rmdirSync(dir);
}

function state(sources, components, extra) {
  return Object.assign({ type: 'state', sources: sources || [], components: components || [], busy: null }, extra || {});
}

function source(id, type, label, status, extra) {
  return Object.assign({
    id: id, type: type, label: label, channel: null, status: status, error: null,
    builtin: false, usb: false, checkedAt: 1700000000000, components: 0
  }, extra || {});
}

function row(id, sourceId, listedId, extra) {
  return Object.assign({
    id: id, kind: 'app', title: id, version: '1.0.0', installed: null, status: 'available',
    source: sourceId, listedId: listedId || null, blocked: null, compat: 'yes', error: null,
    queued: false, cancellable: false, pendingReboot: false, nextStart: null, installAs: listedId || id
  }, extra || {});
}

class FakeClient extends EventEmitter {
  constructor(initialState) {
    super();
    this.connected = false;
    this.closed = false;
    this.state = initialState || null;
    this.connectCalls = 0;
    this.statusCalls = 0;
    this.sourceCalls = [];
    this.installCalls = [];
    this.sourceEnsureHandler = null;
    this.installHandler = null;
  }
  connect() {
    this.connectCalls++;
    if (this.connected) return this;
    setImmediate(() => {
      if (this.closed || this.connected) return;
      this.connected = true;
      this.emit('connect');
    });
    return this;
  }
  status() {
    this.statusCalls++;
    return Promise.resolve(this.state);
  }
  sourceEnsure(input, timeout) {
    this.sourceCalls.push(input);
    if (typeof this.sourceEnsureHandler === 'function') return this.sourceEnsureHandler(input, timeout);
    return Promise.reject(Object.assign(new Error('no sourceEnsure handler'), { code: 'invalid_request' }));
  }
  install(id, timeout) {
    this.installCalls.push(id);
    if (typeof this.installHandler === 'function') return this.installHandler(id, timeout);
    return Promise.reject(Object.assign(new Error('no install handler'), { code: 'invalid_request' }));
  }
  emitState(next) {
    this.state = next;
    this.emit('state', next);
  }
  disconnect() {
    if (!this.connected) return;
    this.connected = false;
    this.emit('down');
  }
  reconnect(next) {
    this.connected = true;
    if (next !== undefined) this.state = next;
    this.emit('connect');
    if (next !== undefined) this.emit('state', next);
  }
  close() {
    this.closed = true;
    this.connected = false;
    this.emit('close');
  }
}

function createContext(options) {
  const opts = options || {};
  const dir = opts.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-orch-'));
  const journal = operationJournal.create(dir);
  const catalog = opts.catalog || bundledCatalog;
  const client = new FakeClient(opts.state || null);
  if (opts.configure) opts.configure(client, journal, dir);
  const timeouts = Object.assign({
    connectMs: 400, statusMs: 150, sourceRequestMs: 300, sourceWaitMs: 350, installRequestMs: 300, installWaitMs: 350
  }, opts.timeouts || {});
  const orch = orchestratorModule.create({ client: client, catalog: catalog, journal: journal, timeouts: timeouts });
  orch.start();
  return { dir: dir, journal: journal, client: client, orch: orch, catalog: catalog, ownedDir: !opts.dir };
}

function cleanup(ctx) {
  try { ctx.orch.dispose(); } catch (error) { /* ignore */ }
  try { ctx.client.removeAllListeners(); } catch (error) { /* ignore */ }
  if (ctx.ownedDir) removeDir(ctx.dir);
}

async function ready(ctx) {
  await waitFor(() => ctx.orch.connected(), 'orchestrator connected');
  if (ctx.client.state !== null) await waitFor(() => ctx.orch.state() !== null, 'initial state applied');
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

function sourceAck(id, type, label, channel, status, added, existing) {
  return {
    type: 'source', op: 'source-ensure', ok: true,
    added: added !== false, existing: existing === true,
    source: { id: id, type: type, label: label, channel: channel || null, status: status || 'checking' }
  };
}

const GH = { type: 'github', repo: 'dzooky/bmrmodz', channel: 'branch:main' };

test('GitHub source-ensure request, async source state, exact install id and completion', async () => {
  let journalSawIntent = false;
  let ackResolved = false;
  const ctx = createContext({
    state: state([], []),
    configure(client, journal) {
      client.sourceEnsureHandler = input => {
        const doc = journal.load();
        journalSawIntent = doc.items.some(item => item.appKey === 'app-update-manager' && item.phase === 'ensure-pending');
        return Promise.resolve(sourceAck('src-gh', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
      };
      client.installHandler = id => Promise.resolve(state(
        [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main' })],
        [row(id, 'src-gh', null, { queued: true })]
      ));
    }
  });
  try {
    await ready(ctx);
    const promise = ctx.orch.installApplication('app-update-manager');
    let settled = false;
    promise.then(() => { settled = true; });
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'sourceEnsure request');
    assert.ok(journalSawIntent, 'intent must be persisted before source-ensure is sent');
    assert.deepStrictEqual(ctx.client.sourceCalls[0], GH);
    assert.strictEqual(ctx.client.installCalls.length, 0);

    ctx.client.emitState(state([source('src-gh', 'github', 'dzooky/bmrmodz', 'checking', { channel: 'branch:main' })], []));
    await sleep(25);
    assert.strictEqual(ctx.client.installCalls.length, 0, 'source ACK is not readiness');
    assert.strictEqual(settled, false);
    assert.strictEqual(ctx.orch.statusFor('app-update-manager').state, 'checking');

    ctx.client.emitState(state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null)]
    ));
    await waitFor(() => ctx.client.installCalls.length === 1, 'install request');
    assert.deepStrictEqual(ctx.client.installCalls, ['app-update-manager']);
    await sleep(25);
    assert.strictEqual(settled, false, 'install ACK must not be treated as completion');
    const pendingStatus = ctx.orch.statusFor('app-update-manager');
    assert.ok(pendingStatus.state === 'queued' || pendingStatus.state === 'installing', 'expected queued/installing, got ' + pendingStatus.state);

    ctx.client.emitState(state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
    ));
    const result = await promise;
    assert.deepStrictEqual({ ok: result.ok, status: result.status, rowId: result.rowId, version: result.version },
      { ok: true, status: 'installed', rowId: 'app-update-manager', version: '0.2.6' });
    assert.strictEqual(ctx.orch.statusFor('app-update-manager').state, 'installed');
    assert.strictEqual(ctx.journal.load().items.length, 0);
    assert.strictEqual(ackResolved, false);
  } finally {
    cleanup(ctx);
  }
});

test('HTTPS source-ensure sends only type and url', async () => {
  const httpsCatalog = catalogModule.buildCatalog({
    schemaVersion: 1, development: true,
    repositories: [{ key: 'https-cat', type: 'https', url: 'https://example.org/catalog.json', title: 'HTTPS', description: 'HTTPS catalog.', categories: ['media_streaming'] }],
    applications: [{ key: 'https-app', repositoryKey: 'https-cat', packageId: 'https-app', title: 'HTTPS App', description: 'HTTPS app.' }]
  });
  const ctx = createContext({
    catalog: httpsCatalog,
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = input => Promise.resolve(sourceAck('s-https', 'https', 'https://example.org/catalog.json', null, 'checking', true, false));
      client.installHandler = id => Promise.resolve(state(
        [source('s-https', 'https', 'https://example.org/catalog.json', 'ok', { components: 1 })],
        [row(id, 's-https', null, { installed: '1.0.0', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctx);
    const promise = ctx.orch.installApplication('https-app');
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'https sourceEnsure');
    assert.deepStrictEqual(ctx.client.sourceCalls[0], { type: 'https', url: 'https://example.org/catalog.json' });
    assert.deepStrictEqual(Object.keys(ctx.client.sourceCalls[0]).sort(), ['type', 'url']);
    ctx.client.emitState(state(
      [source('s-https', 'https', 'https://example.org/catalog.json', 'ok', { components: 1 })],
      [row('https-app', 's-https', null)]
    ));
    const result = await promise;
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.status, 'installed');
  } finally {
    cleanup(ctx);
  }
});

test('existing repository is reused without source-ensure and channel change', async () => {
  const existingState = state(
    [source('existing-1', 'github', 'DZOOKY/BMRMODZ', 'ok', { channel: 'releases', components: 1 })],
    [row('app-update-manager', 'existing-1', null)]
  );
  const ctx = createContext({
    state: existingState,
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called for an existing source'));
      client.installHandler = id => Promise.resolve(state(
        [source('existing-1', 'github', 'DZOOKY/BMRMODZ', 'ok', { channel: 'releases', components: 1 })],
        [row(id, 'existing-1', null, { installed: '0.2.6', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.installApplication('app-update-manager');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(ctx.client.sourceCalls.length, 0, 'existing source must not be ensured again');
    assert.deepStrictEqual(ctx.client.installCalls, ['app-update-manager']);
  } finally {
    cleanup(ctx);
  }
});

test('source check failure statuses fail without install', async () => {
  for (const [status, code] of [['error', 'source_error'], ['auth-needed', 'source_auth_needed'], ['offline', 'source_offline']]) {
    const ctx = createContext({
      state: state([], []),
      configure(client) {
        client.sourceEnsureHandler = () => Promise.resolve(sourceAck('src-fail', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
        client.installHandler = () => Promise.reject(new Error('install must not be called'));
      }
    });
    try {
      await ready(ctx);
      const promise = ctx.orch.installApplication('app-update-manager');
      await waitFor(() => ctx.client.sourceCalls.length === 1, 'sourceEnsure called');
      ctx.client.emitState(state([source('src-fail', 'github', 'dzooky/bmrmodz', status, { channel: 'branch:main' })], []));
      const result = await promise;
      assert.strictEqual(result.ok, false);
      assert.strictEqual(result.code, code);
      assert.strictEqual(ctx.client.installCalls.length, 0);
      const doc = ctx.journal.load();
      assert.strictEqual(doc.items[0].phase, 'failed');
      assert.strictEqual(doc.items[0].lastErrorCode, code);
      const view = ctx.orch.statusFor('app-update-manager');
      assert.strictEqual(view.state, 'failed');
      assert.strictEqual(view.code, code);
      assert.strictEqual(installStatus.labelKey(view), 'Repository check failed');
    } finally {
      cleanup(ctx);
    }
  }
});

test('component collision resolves by source and listed ID and installs exact row id', async () => {
  const initial = state(
    [
      source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 3 }),
      source('src-other', 'github', 'other/repo', 'ok', { components: 1 })
    ],
    [
      row('spritmonitor', 'src-other', null, { title: 'Spritmonitor' }),
      row('spritmonitor2', 'src-a', 'spritmonitor', { title: 'Spritmonitor', installed: null }),
      row('other-app', 'src-a', null, { title: 'Other' })
    ]
  );
  const ctx = createContext({
    state: initial,
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = id => Promise.resolve(state(
        initial.sources,
        initial.components.map(item => item.id === id ? row(item.id, item.source, item.listedId, { installed: '0.1.46', status: 'installed' }) : item)
      ));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.installApplication('spritmonitor');
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.rowId, 'spritmonitor2');
    assert.deepStrictEqual(ctx.client.installCalls, ['spritmonitor2'], 'install must use exact components[].id, not listedId');
    assert.strictEqual(ctx.client.sourceCalls.length, 0);
  } finally {
    cleanup(ctx);
  }
});

test('ambiguous component mapping stops safely without install', async () => {
  const initial = state(
    [source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 2 })],
    [
      row('spritmonitor', 'src-a', 'spritmonitor'),
      row('spritmonitor2', 'src-a', 'spritmonitor')
    ]
  );
  const ctx = createContext({
    state: initial,
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = () => Promise.reject(new Error('install must not be called'));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.installApplication('spritmonitor');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'ambiguous_component');
    assert.strictEqual(ctx.client.installCalls.length, 0);
    assert.strictEqual(installStatus.labelKey(ctx.orch.statusFor('spritmonitor')), 'Application not found in repository');
  } finally {
    cleanup(ctx);
  }
});

test('blocked, incompatible and error components are not installed', async () => {
  const variants = [
    { name: 'blocked', extra: { blocked: 'conflict' }, code: 'blocked', state: 'blocked', label: 'Not available for installation' },
    { name: 'incompatible', extra: { compat: 'no' }, code: 'incompatible', state: 'incompatible', label: 'Not compatible with this vehicle' },
    { name: 'error', extra: { error: 'failed' }, code: 'component_error', state: 'failed', label: 'Installation failed' }
  ];
  for (const variant of variants) {
    const initial = state(
      [source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-a', null, variant.extra)]
    );
    const ctx = createContext({
      state: initial,
      configure(client) {
        client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
        client.installHandler = () => Promise.reject(new Error('install must not be called'));
      }
    });
    try {
      await ready(ctx);
      const result = await ctx.orch.installApplication('app-update-manager');
      assert.strictEqual(result.ok, false, variant.name);
      assert.strictEqual(result.code, variant.code, variant.name);
      assert.strictEqual(ctx.client.installCalls.length, 0, variant.name + ': no install request');
      const view = ctx.orch.statusFor('app-update-manager');
      assert.strictEqual(view.state, variant.state, variant.name + ' status state');
      assert.strictEqual(installStatus.labelKey(view), variant.label, variant.name + ' status label');
    } finally {
      cleanup(ctx);
    }
  }
});

test('install ACK without completion, state error and timeout', async () => {
  // State error after queued ACK.
  const initial = state(
    [source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
    [row('app-update-manager', 'src-a', null)]
  );
  const ctx = createContext({
    state: initial,
    timeouts: { installWaitMs: 600 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = id => Promise.resolve(state(
        initial.sources,
        [row(id, 'src-a', null, { queued: true })]
      ));
    }
  });
  try {
    await ready(ctx);
    const promise = ctx.orch.installApplication('app-update-manager');
    await waitFor(() => ctx.client.installCalls.length === 1, 'install request');
    let settled = false;
    promise.then(() => { settled = true; });
    await sleep(30);
    assert.strictEqual(settled, false, 'install ACK alone must not complete');
    ctx.client.emitState(state(initial.sources, [row('app-update-manager', 'src-a', null, { error: 'download failed' })]));
    const result = await promise;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'component_error');
    assert.strictEqual(ctx.client.installCalls.length, 1);
  } finally {
    cleanup(ctx);
  }

  // Timeout when no authoritative completion arrives.
  const ctx2 = createContext({
    state: initial,
    timeouts: { installWaitMs: 90 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = () => Promise.resolve(state(initial.sources, [row('app-update-manager', 'src-a', null)]));
    }
  });
  try {
    await ready(ctx2);
    const result = await ctx2.orch.installApplication('app-update-manager');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'timeout');
    assert.strictEqual(ctx2.client.installCalls.length, 1);
    assert.strictEqual(ctx2.orch.statusFor('app-update-manager').code, 'timeout');
  } finally {
    cleanup(ctx2);
  }
});

test('connection loss and reconnect avoid duplicate source-ensure and install requests', async () => {
  // Loss while waiting for source checking to finish.
  const ctx = createContext({
    state: state([], []),
    timeouts: { connectMs: 500, sourceWaitMs: 900 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve(sourceAck('src-gh', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
      client.installHandler = id => Promise.resolve(state(
        [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
        [row(id, 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctx);
    const promise = ctx.orch.installApplication('app-update-manager');
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'sourceEnsure request');
    ctx.client.emitState(state([source('src-gh', 'github', 'dzooky/bmrmodz', 'checking', { channel: 'branch:main' })], []));
    await sleep(20);
    ctx.client.disconnect();
    await sleep(20);
    assert.strictEqual(ctx.orch.statusFor('app-update-manager').state, 'updater_unavailable');
    ctx.client.reconnect(state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null)]
    ));
    const result = await promise;
    assert.strictEqual(result.ok, true);
    assert.strictEqual(ctx.client.sourceCalls.length, 1, 'no duplicate source-ensure after reconnect');
    assert.strictEqual(ctx.client.installCalls.length, 1);
  } finally {
    cleanup(ctx);
  }

  // Loss while waiting for installation completion.
  const initial = state(
    [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
    [row('app-update-manager', 'src-gh', null)]
  );
  const ctx2 = createContext({
    state: initial,
    timeouts: { connectMs: 500, installWaitMs: 900 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = id => Promise.resolve(state(initial.sources, [row(id, 'src-gh', null, { queued: true })]));
    }
  });
  try {
    await ready(ctx2);
    const promise = ctx2.orch.installApplication('app-update-manager');
    await waitFor(() => ctx2.client.installCalls.length === 1, 'install request');
    await sleep(20);
    ctx2.client.disconnect();
    await sleep(20);
    assert.strictEqual(ctx2.orch.statusFor('app-update-manager').state, 'updater_unavailable');
    ctx2.client.reconnect(state(initial.sources, [row('app-update-manager', 'src-gh', null, { installed: '0.2.6', status: 'installed' })]));
    const result = await promise;
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.status, 'installed');
    assert.strictEqual(ctx2.client.installCalls.length, 1, 'no duplicate install after reconnect');
  } finally {
    cleanup(ctx2);
  }
});

test('duplicate concurrent requests share one operation and one request', async () => {
  let resolveAck;
  const ackPromise = new Promise(resolve => { resolveAck = resolve; });
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => ackPromise;
      client.installHandler = id => Promise.resolve(state(
        [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
        [row(id, 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctx);
    const p1 = ctx.orch.installApplication('app-update-manager');
    const p2 = ctx.orch.installApplication('app-update-manager');
    assert.strictEqual(p1, p2, 'duplicate request must return the active operation promise');
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'single sourceEnsure call');
    await sleep(20);
    assert.strictEqual(ctx.client.sourceCalls.length, 1, 'only one source-ensure request for duplicate intent');
    resolveAck(sourceAck('src-gh', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
    ctx.client.emitState(state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null)]
    ));
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.strictEqual(r1, r2);
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(ctx.client.installCalls.length, 1);
  } finally {
    cleanup(ctx);
  }
});

test('older updater unknown op is reported as unsupported_updater', async () => {
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(Object.assign(new Error('unknown op "source-ensure"'), { code: 'updater_error' }));
      client.installHandler = () => Promise.reject(new Error('install must not be called'));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.installApplication('app-update-manager');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'unsupported_updater');
    assert.strictEqual(ctx.client.installCalls.length, 0);
    const view = ctx.orch.statusFor('app-update-manager');
    assert.strictEqual(view.state, 'failed');
    assert.strictEqual(view.code, 'unsupported_updater');
    assert.strictEqual(installStatus.labelKey(view), 'Updater update required');
  } finally {
    cleanup(ctx);
  }
});

test('unexpected or malformed protocol responses fail safely', async () => {
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve({ type: 'source', op: 'source-ensure', ok: true });
      client.installHandler = () => Promise.reject(new Error('install must not be called'));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.installApplication('app-update-manager');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'invalid_response');
    assert.strictEqual(ctx.orch.statusFor('app-update-manager').code, 'invalid_response');
  } finally {
    cleanup(ctx);
  }

  const initial = state(
    [source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
    [row('app-update-manager', 'src-a', null)]
  );
  const ctx2 = createContext({
    state: initial,
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called'));
      client.installHandler = () => Promise.resolve({ type: 'state' });
    }
  });
  try {
    await ready(ctx2);
    const result = await ctx2.orch.installApplication('app-update-manager');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'invalid_response');
    assert.strictEqual(ctx2.orch.statusFor('app-update-manager').code, 'invalid_response');
  } finally {
    cleanup(ctx2);
  }
});

test('source wait timeout is reported and journaled', async () => {
  const ctx = createContext({
    state: state([], []),
    timeouts: { sourceWaitMs: 90 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve(sourceAck('src-t', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
      client.installHandler = () => Promise.reject(new Error('install must not be called'));
    }
  });
  try {
    await ready(ctx);
    const promise = ctx.orch.installApplication('app-update-manager');
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'sourceEnsure request');
    ctx.client.emitState(state([source('src-t', 'github', 'dzooky/bmrmodz', 'checking', { channel: 'branch:main' })], []));
    const result = await promise;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, 'timeout');
    assert.strictEqual(ctx.orch.statusFor('app-update-manager').code, 'timeout');
    assert.strictEqual(ctx.journal.load().items[0].lastErrorCode, 'timeout');
  } finally {
    cleanup(ctx);
  }
});

test('journal recovery after OAP restart reconciles without duplicate requests', async () => {
  // A: recovered install-sent with state already installed -> no requests.
  const dirA = fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-orch-a-'));
  const journalA = operationJournal.create(dirA);
  journalA.save({
    version: 1, updatedAt: Date.now(),
    items: [{
      intentId: 'bmrmodz-dev:app-update-manager',
      repositoryKey: 'bmrmodz-dev',
      source: GH,
      packageId: 'app-update-manager',
      appKey: 'app-update-manager',
      title: 'App Update Manager',
      phase: 'install-sent',
      sourceId: 'src-gh',
      rowId: 'app-update-manager',
      attempts: 1,
      requestedAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000
    }]
  });
  const ctxA = createContext({
    dir: dirA,
    state: state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
    ),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called during recovery'));
      client.installHandler = () => Promise.reject(new Error('install must not be called during recovery'));
    }
  });
  try {
    await ready(ctxA);
    await waitFor(() => journalA.load().items.length === 0, 'installed recovery clears journal');
    assert.strictEqual(ctxA.client.sourceCalls.length, 0);
    assert.strictEqual(ctxA.client.installCalls.length, 0);
    assert.strictEqual(ctxA.orch.statusFor('app-update-manager').state, 'installed');
  } finally {
    cleanup(ctxA);
    removeDir(dirA);
  }

  // B: startup recovery from ensure-pending resumes ensure and install once.
  const dirB = fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-orch-b-'));
  const journalB = operationJournal.create(dirB);
  journalB.save({
    version: 1, updatedAt: Date.now(),
    items: [{
      intentId: 'bmrmodz-dev:app-update-manager',
      repositoryKey: 'bmrmodz-dev',
      source: GH,
      packageId: 'app-update-manager',
      appKey: 'app-update-manager',
      title: 'App Update Manager',
      phase: 'ensure-pending',
      attempts: 2,
      requestedAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000
    }]
  });
  const ctxB = createContext({
    dir: dirB,
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve(sourceAck('src-gh', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
      client.installHandler = id => Promise.resolve(state(
        [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
        [row(id, 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctxB);
    await waitFor(() => ctxB.client.sourceCalls.length === 1, 'recovered sourceEnsure');
    ctxB.client.emitState(state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null)]
    ));
    await waitFor(() => ctxB.orch.statusFor('app-update-manager').state === 'installed' && journalB.load().items.length === 0, 'recovered flow completed');
    assert.strictEqual(ctxB.client.sourceCalls.length, 1);
    assert.strictEqual(ctxB.client.installCalls.length, 1);
  } finally {
    cleanup(ctxB);
    removeDir(dirB);
  }

  // C: simulate process restart mid-flow: new orchestrator resumes intent without duplicate source-ensure/install.
  const dirC = fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-orch-c-'));
  let pendingAck = null;
  const ctxC1 = createContext({
    dir: dirC,
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => new Promise(resolve => { pendingAck = resolve; });
      client.installHandler = () => Promise.reject(new Error('install must not be called before restart'));
    }
  });
  await ready(ctxC1);
  const first = ctxC1.orch.installApplication('app-update-manager');
  await waitFor(() => ctxC1.client.sourceCalls.length === 1, 'first process sourceEnsure');
  const saved = operationJournal.create(dirC).load();
  assert.strictEqual(saved.items.length, 1);
  assert.strictEqual(saved.items[0].phase, 'ensure-pending');
  ctxC1.orch.dispose();
  ctxC1.client.removeAllListeners();
  if (pendingAck) pendingAck(sourceAck('src-gh', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
  await Promise.resolve(first).catch(() => {});

  const ctxC2 = createContext({
    dir: dirC,
    state: state(
      [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
      [row('app-update-manager', 'src-gh', null)]
    ),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('recovered source exists; no duplicate sourceEnsure'));
      client.installHandler = id => Promise.resolve(state(
        [source('src-gh', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main', components: 1 })],
        [row(id, 'src-gh', null, { installed: '0.2.6', status: 'installed' })]
      ));
    }
  });
  try {
    await ready(ctxC2);
    await waitFor(() => ctxC2.orch.statusFor('app-update-manager').state === 'installed' && operationJournal.create(dirC).load().items.length === 0, 'restart recovery completion');
    assert.strictEqual(ctxC2.client.sourceCalls.length, 0);
    assert.strictEqual(ctxC2.client.installCalls.length, 1);
    assert.strictEqual(ctxC2.client.installCalls[0], 'app-update-manager');
  } finally {
    cleanup(ctxC2);
    removeDir(dirC);
  }
});

test('stale journal entries are dropped safely', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-orch-stale-'));
  const journal = operationJournal.create(dir);
  journal.save({
    version: 1, updatedAt: Date.now(),
    items: [
      { intentId: 'old:unknown', repositoryKey: 'old', source: GH, packageId: 'unknown', appKey: 'unknown', phase: 'ensure-pending', attempts: 1 },
      { intentId: 'old:mismatch', repositoryKey: 'bmrmodz-dev', source: GH, packageId: 'wrong-package', appKey: 'app-update-manager', phase: 'ensure-pending', attempts: 1 }
    ]
  });
  const ctx = createContext({
    dir: dir,
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('stale entries must not cause requests'));
      client.installHandler = () => Promise.reject(new Error('stale entries must not cause requests'));
    }
  });
  try {
    await ready(ctx);
    await waitFor(() => operationJournal.create(dir).load().items.length === 0, 'stale entries removed');
    await sleep(20);
    assert.strictEqual(ctx.client.sourceCalls.length, 0);
    assert.strictEqual(ctx.client.installCalls.length, 0);
  } finally {
    cleanup(ctx);
    removeDir(dir);
  }
});

test('source count follows fresh connected Updater state only', async () => {
  const initial = state(
    [
      source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main' }),
      source('src-b', 'https', 'https://example.org/catalog.json', 'ok')
    ],
    []
  );
  const ctx = createContext({ state: initial });
  try {
    await ready(ctx);
    assert.strictEqual(ctx.orch.sourceCount(), 2, 'counts sources from fresh Updater state');
    ctx.client.disconnect();
    await waitFor(() => !ctx.orch.connected(), 'disconnected');
    assert.strictEqual(ctx.orch.sourceCount(), null, 'disconnected Updater reports no count');
    ctx.client.reconnect(state([source('src-a', 'github', 'dzooky/bmrmodz', 'ok', { channel: 'branch:main' })], []));
    await waitFor(() => ctx.orch.sourceCount() === 1, 'fresh count after reconnect');
  } finally {
    cleanup(ctx);
  }
});

test('addRepository adds each test catalog repository through source-ensure and confirms refreshed state', async () => {
  const cases = [
    ['bmrmodz-dev', 'dzooky/bmrmodz', 'dzooky_bmrmodz'],
    ['robertnisipeanu-idrive-apps', 'robertnisipeanu/idrive-apps', 'robertnisipeanu_idrive-apps'],
    ['vizualyse-idrive-apps', 'Vizualyse/idrive-apps', 'vizualyse_idrive-apps'],
    ['noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools', 'noth4m4d_mgu-hamadstools']
  ];
  for (const [repositoryKey, repo, sourceId] of cases) {
    const ctx = createContext({
      state: state([], []),
      configure(client) {
        client.sourceEnsureHandler = input => {
          assert.deepStrictEqual(input, { type: 'github', repo: repo, channel: 'branch:main' });
          client.state = state([
            source(sourceId, 'github', repo, 'checking', { channel: 'branch:main' })
          ], []);
          return Promise.resolve(sourceAck(sourceId, 'github', repo, 'branch:main', 'checking', true, false));
        };
      }
    });
    try {
      await ready(ctx);
      const result = await ctx.orch.addRepository(repositoryKey);
      assert.deepStrictEqual(result, {
        ok: true, status: 'added', repositoryKey: repositoryKey,
        sourceId: sourceId, sourceStatus: 'checking'
      }, repositoryKey);
      assert.strictEqual(ctx.client.sourceCalls.length, 1, repositoryKey + ': one source-ensure request');
      assert.strictEqual(ctx.client.installCalls.length, 0, repositoryKey + ': add must not install');
      assert.strictEqual(ctx.journal.load().items.length, 0, repositoryKey + ': add must not write an install intent');
      assert.ok(ctx.client.statusCalls >= 3, repositoryKey + ': state list must be reloaded');
      assert.strictEqual(ctx.orch.sourceCount(), 1, repositoryKey + ': confirmed source is listed');
    } finally {
      cleanup(ctx);
    }
  }
});

test('addRepository treats existing repositories as already in Store without changing channel', async () => {
  const existingSources = [
    source('existing-bmrmodz', 'github', 'DZOOKY/BMRMODZ', 'ok', { channel: 'releases' }),
    source('existing-idrive', 'github', 'robertnisipeanu/idrive-apps', 'ok', { channel: 'releases' })
  ];
  const ctx = createContext({
    state: state(existingSources, []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called for existing sources'));
    }
  });
  try {
    await ready(ctx);
    for (const [key, id] of [['bmrmodz-dev', 'existing-bmrmodz'], ['robertnisipeanu-idrive-apps', 'existing-idrive']]) {
      const result = await ctx.orch.addRepository(key);
      assert.strictEqual(result.ok, true, key);
      assert.strictEqual(result.status, 'existing', key);
      assert.strictEqual(result.sourceId, id, key);
    }
    assert.strictEqual(ctx.client.sourceCalls.length, 0, 'existing source must not be ensured again');
    assert.strictEqual(ctx.orch.sourceCount(), 2, 'existing sources must not be duplicated');
    assert.strictEqual(ctx.orch.state().sources[0].channel, 'releases', 'existing channel must stay unchanged');
  } finally {
    cleanup(ctx);
  }
});

test('repeated addRepository clicks share one request and remain idempotent', async () => {
  let resolveAck;
  const pendingAck = new Promise(resolve => { resolveAck = resolve; });
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => pendingAck;
    }
  });
  try {
    await ready(ctx);
    const first = ctx.orch.addRepository('bmrmodz-dev');
    const second = ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(first, second, 'duplicate click must return the active promise');
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'single source-ensure request');
    assert.strictEqual(ctx.client.sourceCalls.length, 1, 'duplicate click must not send a second request');
    ctx.client.state = state([
      source('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'checking', { channel: 'branch:main' })
    ], []);
    resolveAck(sourceAck('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
    const [r1, r2] = await Promise.all([first, second]);
    assert.strictEqual(r1, r2);
    assert.strictEqual(r1.status, 'added');
    assert.strictEqual(ctx.orch.state().sources.length, 1, 'no duplicate source record');
    const again = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(again.status, 'existing');
    assert.strictEqual(ctx.client.sourceCalls.length, 1, 'later click must not request source-ensure again');
  } finally {
    cleanup(ctx);
  }
});

test('addRepository reports an understandable failure when the Updater is unavailable', async () => {
  const ctx = createContext({
    state: state([], []),
    timeouts: { connectMs: 80 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(new Error('sourceEnsure must not be called while disconnected'));
    }
  });
  try {
    await ready(ctx);
    ctx.client.disconnect();
    await waitFor(() => !ctx.orch.connected(), 'orchestrator disconnected');
    const result = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.code, 'updater_unavailable');
    assert.strictEqual(ctx.client.sourceCalls.length, 0);
  } finally {
    cleanup(ctx);
  }
});

test('addRepository rejects invalid, unsupported and malformed sources safely', async () => {
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(Object.assign(new Error('unknown op "source-ensure"'), { code: 'updater_error' }));
    }
  });
  try {
    await ready(ctx);
    const missing = await ctx.orch.addRepository('no-such-repository');
    assert.strictEqual(missing.ok, false);
    assert.strictEqual(missing.code, 'invalid_catalog');
    assert.strictEqual(ctx.client.sourceCalls.length, 0);

    const unsupported = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(unsupported.ok, false);
    assert.strictEqual(unsupported.code, 'unsupported_updater');
    assert.strictEqual(ctx.client.sourceCalls.length, 1);
  } finally {
    cleanup(ctx);
  }

  const ctx2 = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.reject(Object.assign(new Error('repo must be <owner>/<repo>'), { code: 'invalid_repo' }));
    }
  });
  try {
    await ready(ctx2);
    const invalid = await ctx2.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.code, 'invalid_repo');
    assert.strictEqual(ctx2.orch.state().sources.length, 0);
  } finally {
    cleanup(ctx2);
  }

  const ctx3 = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve({ type: 'source', op: 'source-ensure', ok: true });
    }
  });
  try {
    await ready(ctx3);
    const malformed = await ctx3.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(malformed.ok, false);
    assert.strictEqual(malformed.code, 'invalid_response');
  } finally {
    cleanup(ctx3);
  }
});

test('addRepository never reports success without confirmed Updater source state', async () => {
  // The ACK lists a source but the authoritative state never lists it.
  const ctx = createContext({
    state: state([], []),
    timeouts: { sourceConfirmMs: 80 },
    configure(client) {
      client.sourceEnsureHandler = () => Promise.resolve(
        sourceAck('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
    }
  });
  try {
    await ready(ctx);
    const result = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.code, 'timeout');
    assert.strictEqual(ctx.orch.state().sources.length, 0);
  } finally {
    cleanup(ctx);
  }

  // The connection drops while source-ensure is in flight.
  let resolveAck;
  const pendingAck = new Promise(resolve => { resolveAck = resolve; });
  const ctx2 = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => pendingAck;
    }
  });
  try {
    await ready(ctx2);
    const pending = ctx2.orch.addRepository('bmrmodz-dev');
    await waitFor(() => ctx2.client.sourceCalls.length === 1, 'source-ensure in flight');
    ctx2.client.disconnect();
    resolveAck(sourceAck('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
    const result = await pending;
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.status, 'failed');
    assert.strictEqual(result.code, 'updater_unavailable');
    assert.strictEqual(ctx2.orch.state().sources.length, 0);
  } finally {
    cleanup(ctx2);
  }
});

test('repositoryInStore follows fresh Updater state with normalized owner/repo identity', async () => {
  const initial = state([
    source('s-bmr', 'github', ' DZOOKY/BMRMODZ/ ', 'ok', { channel: 'releases' }),
    source('s-title-only', 'github', 'BMRMODZ', 'ok')
  ], []);
  const ctx = createContext({ state: initial });
  try {
    await ready(ctx);
    assert.deepStrictEqual(ctx.orch.repositoryInStore('bmrmodz-dev'), {
      known: true,
      present: true,
      repositoryKey: 'bmrmodz-dev',
      sourceId: 's-bmr',
      code: null
    });
    assert.deepStrictEqual(ctx.orch.repositoryInStore('robertnisipeanu-idrive-apps'), {
      known: true,
      present: false,
      repositoryKey: 'robertnisipeanu-idrive-apps',
      sourceId: null,
      code: null
    });
    assert.strictEqual(ctx.orch.repositoryInStore('no-such-repository').known, false);
    assert.strictEqual(ctx.orch.repositoryInStore('no-such-repository').code, 'invalid_catalog');
    ctx.client.disconnect();
    await waitFor(() => !ctx.orch.connected(), 'disconnected');
    const unavailable = ctx.orch.repositoryInStore('bmrmodz-dev');
    assert.strictEqual(unavailable.known, false, 'unavailable state must stay unknown');
    assert.strictEqual(unavailable.present, false, 'unavailable state must not be treated as installed');
    assert.strictEqual(unavailable.code, 'updater_unavailable');
    ctx.client.reconnect(state([source('s-bmr', 'github', 'DZOOKY/BMRMODZ/', 'ok')], []));
    await waitFor(() => ctx.orch.repositoryInStore('bmrmodz-dev').known === true, 'recovered state');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, true);
  } finally {
    cleanup(ctx);
  }
});

test('refreshSources reloads external Store changes, shares in-flight requests and handles disconnection', async () => {
  const ctx = createContext({ state: state([], []) });
  try {
    await ready(ctx);
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false);
    ctx.client.state = state([source('s-external', 'github', 'dzooky/bmrmodz', 'ok')], []);
    const before = ctx.client.statusCalls;
    const refreshed = await ctx.orch.refreshSources();
    assert.strictEqual(refreshed.ok, true);
    assert.strictEqual(ctx.client.statusCalls, before + 1);
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, true);

    ctx.client.state = state([], []);
    const beforeShared = ctx.client.statusCalls;
    const [a, b] = await Promise.all([ctx.orch.refreshSources(), ctx.orch.refreshSources()]);
    assert.strictEqual(a.ok, true);
    assert.strictEqual(b.ok, true);
    assert.strictEqual(ctx.client.statusCalls, beforeShared + 1, 'concurrent refresh must share one status request');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false);

    ctx.client.disconnect();
    await waitFor(() => !ctx.orch.connected(), 'disconnected');
    const beforeDown = ctx.client.statusCalls;
    const unavailable = await ctx.orch.refreshSources();
    assert.strictEqual(unavailable.ok, false);
    assert.strictEqual(unavailable.code, 'updater_unavailable');
    assert.strictEqual(ctx.client.statusCalls, beforeDown, 'disconnected refresh must not send a request');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false);
  } finally {
    cleanup(ctx);
  }
});

test('addRepository confirmation controls repositoryInStore only after source state is refreshed', async () => {
  let resolveAck;
  const pendingAck = new Promise(resolve => { resolveAck = resolve; });
  const ctx = createContext({
    state: state([], []),
    timeouts: { sourceConfirmMs: 150, sourceConfirmPollMs: 20 },
    configure(client) {
      client.sourceEnsureHandler = () => pendingAck;
    }
  });
  try {
    await ready(ctx);
    let settled = false;
    const adding = ctx.orch.addRepository('bmrmodz-dev');
    adding.then(() => { settled = true; });
    await waitFor(() => ctx.client.sourceCalls.length === 1, 'source-ensure in flight');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false);
    resolveAck(sourceAck('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
    await sleep(20);
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false,
      'ACK alone must not mark the repository as in Store');
    ctx.client.state = state([
      source('dzooky_bmrmodz', 'github', 'DZOOKY/BMRMODZ/', 'checking', { channel: 'branch:main' })
    ], []);
    const result = await adding;
    assert.strictEqual(settled, true);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.status, 'added');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, true,
      'confirmed source hides the button');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').sourceId, 'dzooky_bmrmodz');
  } finally {
    cleanup(ctx);
  }
});

test('failed addRepository keeps repository not in Store and available for retry', async () => {
  let attempts = 0;
  const ctx = createContext({
    state: state([], []),
    configure(client) {
      client.sourceEnsureHandler = () => {
        attempts++;
        if (attempts === 1) return Promise.reject(Object.assign(new Error('denied'), { code: 'rate_limited' }));
        client.state = state([
          source('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'checking', { channel: 'branch:main' })
        ], []);
        return Promise.resolve(sourceAck('dzooky_bmrmodz', 'github', 'dzooky/bmrmodz', 'branch:main', 'checking', true, false));
      };
    }
  });
  try {
    await ready(ctx);
    const failed = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.code, 'rate_limited');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, false,
      'failed add leaves the button available');
    const retried = await ctx.orch.addRepository('bmrmodz-dev');
    assert.strictEqual(retried.ok, true);
    assert.strictEqual(retried.status, 'added');
    assert.strictEqual(ctx.orch.repositoryInStore('bmrmodz-dev').present, true);
    assert.strictEqual(ctx.client.sourceCalls.length, 2);
  } finally {
    cleanup(ctx);
  }
});

async function main() {
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok - ' + name);
  }
  console.log('all install-orchestrator tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
