'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const bridge = require('./bridge-server');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 1000);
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
    client.on('connect', () => client.write((typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n'));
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

function halfClosedQuery(socket, payload, timeoutMs) {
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
    client.on('connect', () => client.end((typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n'));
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

function makeCenter() {
  const center = new EventEmitter();
  center.state = 'READY';
  center.sessionStarted = true;
  center.factoryFatal = false;
  center.lastError = '';
  center.calls = { show: [], update: [], destroy: [] };
  center.showImpl = async item => ({ notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
  center.status = () => ({
    state: center.state,
    sessionStarted: center.sessionStarted,
    factoryFatal: center.factoryFatal,
    lastError: center.lastError,
    iconName: 'bmrmodz-notification-bridge_icon.png'
  });
  center.show = async item => {
    center.calls.show.push(item);
    return center.showImpl(item);
  };
  center.update = async item => {
    center.calls.update.push(item);
    return { notificationId: item.notificationId };
  };
  center.destroy = async id => {
    center.calls.destroy.push(id);
    return { notificationId: id };
  };
  return center;
}

function listen(server) {
  return new Promise((resolve, reject) => {
    const srv = server.start();
    srv.once('listening', () => resolve(srv));
    srv.once('error', reject);
  });
}

function setup(options) {
  const opts = options || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-bridge-'));
  fs.chmodSync(dir, 0o700);
  const socket = path.join(dir, 'bridge.sock');
  const center = opts.center || makeCenter();
  const log = { info() {}, warn() {}, error() {} };
  const server = bridge.create({
    socket: socket,
    center: center,
    log: log,
    maxQueue: opts.maxQueue,
    clientTimeoutMs: 5000,
    version: '0.1.1'
  });
  return { dir: dir, socket: socket, center: center, server: server };
}

function cleanup(ctx) {
  return Promise.resolve()
    .then(() => ctx.server.close())
    .then(() => {
      try { fs.unlinkSync(ctx.socket); } catch (e) {}
      try { fs.rmdirSync(ctx.dir); } catch (e) {}
    });
}

async function testPermissionsAndCommands() {
  const ctx = setup();
  let srv;
  try {
    srv = await listen(ctx.server);
    const st = fs.statSync(ctx.socket);
    assert.equal(st.mode & 0o777, 0o600);
    if (typeof process.getuid === 'function') assert.equal(st.uid, process.getuid());

    const status = await query(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.state, 'READY');
    assert.equal(status.sessionStarted, true);
    assert.equal(status.version, '0.1.1');

    ctx.center.showImpl = async item => ({ notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
    const first = await query(ctx.socket, {
      api: 1, op: 'notify', id: 'req-1', app: 'dpf',
      title: 'DPF/OPF Monitor', text: 'Regeneration requested'
    });
    assert.equal(first.ok, true);
    assert.equal(first.status, 'created');
    assert.equal(first.notificationId, 'n1');
    assert.equal(ctx.center.calls.show.length, 1);
    assert.equal(ctx.center.calls.show[0].bannerTitle, 'DPF/OPF Monitor');
    assert.equal(ctx.center.calls.show[0].text, 'Regeneration requested');

    const duplicate = await query(ctx.socket, {
      api: 1, op: 'notify', id: 'req-1', app: 'dpf',
      title: 'DPF/OPF Monitor', text: 'Regeneration requested'
    });
    assert.equal(duplicate.ok, true);
    assert.equal(duplicate.status, 'duplicate');
    assert.equal(duplicate.duplicate, true);
    assert.equal(ctx.center.calls.show.length, 1);

    const updated = await query(ctx.socket, {
      api: 1, op: 'update', id: 'req-2', app: 'dpf',
      notificationId: 'n1', title: 'DPF/OPF Monitor', text: 'Regeneration running'
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.status, 'updated');
    assert.equal(ctx.center.calls.update.length, 1);
    assert.equal(ctx.center.calls.update[0].resourceId, 'r1');
    assert.equal(ctx.center.calls.update[0].bannerId, 'b1');

    const clicked = await query(ctx.socket, { api: 1, op: 'status' });
    assert.equal(clicked.ok, true);

    const destroyed = await query(ctx.socket, {
      api: 1, op: 'destroy', id: 'req-3', app: 'dpf', notificationId: 'n1'
    });
    assert.equal(destroyed.ok, true);
    assert.equal(destroyed.status, 'destroyed');
    assert.deepStrictEqual(ctx.center.calls.destroy, ['n1']);

    const stale = await query(ctx.socket, {
      api: 1, op: 'update', id: 'req-4', app: 'dpf',
      notificationId: 'n1', title: 'T', text: 'X'
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_NOTIFICATION_ID');

    const unsupported = await query(ctx.socket, {
      api: 1, op: 'notify', id: 'req-5', app: 'dpf', title: 'T', text: 'X', withBanner: false
    });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.code, 'UNSUPPORTED_OPTION');
    const unsupportedType = await query(ctx.socket, {
      api: 1, op: 'notify', id: 'req-6', app: 'dpf', title: 'T', text: 'X', notificationType: '2'
    });
    assert.equal(unsupportedType.ok, false);
    assert.equal(unsupportedType.code, 'UNSUPPORTED_OPTION');
  } finally {
    await cleanup(ctx);
  }
}

async function testInvalidRequestsAndSize() {
  const ctx = setup();
  try {
    await listen(ctx.server);
    const badJson = await query(ctx.socket, '{bad');
    assert.equal(badJson.ok, false);
    assert.equal(badJson.code, 'INVALID_REQUEST');
    const badApi = await query(ctx.socket, { api: 2, op: 'status' });
    assert.equal(badApi.code, 'INVALID_REQUEST');
    const badOp = await query(ctx.socket, { api: 1, op: 'unknown' });
    assert.equal(badOp.code, 'INVALID_REQUEST');
    const missingText = await query(ctx.socket, { api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T' });
    assert.equal(missingText.code, 'INVALID_REQUEST');
    const badApp = await query(ctx.socket, { api: 1, op: 'notify', id: 'x', app: 'BAD', title: 'T', text: 'X' });
    assert.equal(badApp.code, 'INVALID_REQUEST');
    const badTtl = await query(ctx.socket, { api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', ttlMs: 1 });
    assert.equal(badTtl.code, 'INVALID_REQUEST');
    const tooLarge = await query(ctx.socket, JSON.stringify({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X'.repeat(20000) }));
    assert.equal(tooLarge.ok, false);
    assert.equal(tooLarge.code, 'INVALID_REQUEST');
  } finally {
    await cleanup(ctx);
  }
}

async function testQueueAndConcurrency() {
  const ctx = setup({ maxQueue: 2 });
  const pending = [];
  ctx.center.showImpl = item => new Promise(resolve => {
    pending.push({ item: item, resolve: resolve });
  });
  try {
    await listen(ctx.server);
    const first = query(ctx.socket, { api: 1, op: 'notify', id: 'q1', app: 'dpf', title: 'A', text: 'A', ttlMs: 5000 });
    await waitFor(() => pending.length === 1);
    const second = query(ctx.socket, { api: 1, op: 'notify', id: 'q2', app: 'dpf', title: 'B', text: 'B', ttlMs: 5000 });
    await waitFor(() => ctx.server.status().queueDepth === 1);
    const third = query(ctx.socket, { api: 1, op: 'notify', id: 'q3', app: 'dpf', title: 'C', text: 'C', ttlMs: 5000 });
    await waitFor(() => ctx.server.status().queueDepth === 2);
    const fourth = await query(ctx.socket, { api: 1, op: 'notify', id: 'q4', app: 'dpf', title: 'D', text: 'D' });
    assert.equal(fourth.ok, false);
    assert.equal(fourth.code, 'QUEUE_FULL');
    assert.equal(pending.length, 1);
    pending[0].resolve({ notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
    const firstReply = await first;
    assert.equal(firstReply.ok, true);
    await waitFor(() => pending.length === 2);
    assert.equal(pending[1].item.id, 'q2');
    pending[1].resolve({ notificationId: 'n2', resourceId: 'r2', bannerId: 'b2' });
    const secondReply = await second;
    assert.equal(secondReply.ok, true);
    assert.equal(secondReply.id, 'q2');
    await waitFor(() => pending.length === 3);
    assert.equal(pending[2].item.id, 'q3');
    pending[2].resolve({ notificationId: 'n3', resourceId: 'r3', bannerId: 'b3' });
    const thirdReply = await third;
    assert.equal(thirdReply.ok, true);
    assert.equal(thirdReply.id, 'q3');
  } finally {
    await cleanup(ctx);
  }
}

async function testQueueTtlAndShutdown() {
  const ctx = setup({ maxQueue: 2 });
  const pending = [];
  ctx.center.showImpl = item => new Promise(resolve => pending.push({ item: item, resolve: resolve }));
  try {
    await listen(ctx.server);
    const first = query(ctx.socket, { api: 1, op: 'notify', id: 't1', app: 'dpf', title: 'A', text: 'A', ttlMs: 5000 });
    await waitFor(() => pending.length === 1);
    const second = query(ctx.socket, { api: 1, op: 'notify', id: 't2', app: 'dpf', title: 'B', text: 'B', ttlMs: 1000 });
    await waitFor(() => ctx.server.status().queueDepth === 1);
    await wait(1150);
    const expired = await second;
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'QUEUE_EXPIRED');
    pending[0].resolve({ notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
    assert.equal((await first).ok, true);

    const third = query(ctx.socket, { api: 1, op: 'notify', id: 't3', app: 'dpf', title: 'C', text: 'C', ttlMs: 5000 });
    await waitFor(() => pending.length === 2);
    const closing = ctx.server.close();
    const closedReply = await third;
    assert.equal(closedReply.ok, false);
    assert.equal(closedReply.code, 'SHUTTING_DOWN');
    await closing;
    assert.equal(fs.existsSync(ctx.socket), false);
  } finally {
    await cleanup(ctx);
  }
}

async function testStaleSocketAndUnsafeFile() {
  const ctx = setup();
  try {
    // A real stale Unix socket left by a killed process, owned by this UID.
    const script = "const net=require('net');const s=net.createServer();s.listen(process.argv[1],()=>{process.kill(process.pid,'SIGKILL');});";
    const { execFileSync } = require('child_process');
    try { execFileSync(process.execPath, ['-e', script, ctx.socket], { stdio: 'ignore' }); } catch (e) {}
    assert.equal(fs.lstatSync(ctx.socket).isSocket(), true);
    const srv = await listen(ctx.server);
    const status = await query(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.ok, true);
    await ctx.server.close();
    try { fs.unlinkSync(ctx.socket); } catch (e) {}

    fs.writeFileSync(ctx.socket, 'not a socket');
    const second = bridge.create({ socket: ctx.socket, center: ctx.center, log: { info() {}, warn() {}, error() {} } });
    let error = null;
    try { second.start(); } catch (e) { error = e; }
    assert(error);
    assert.equal(error.code, 'UNSAFE_SOCKET');
    try { fs.unlinkSync(ctx.socket); } catch (e) {}
    assert(srv);
  } finally {
    await cleanup(ctx);
  }
}

async function testClickAndSessionLossClearsNotifications() {
  const ctx = setup();
  try {
    await listen(ctx.server);
    ctx.center.showImpl = async () => ({ notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
    const created = await query(ctx.socket, { api: 1, op: 'notify', id: 'c1', app: 'dpf', title: 'T', text: 'X' });
    assert.equal(created.ok, true);
    ctx.center.emit('click', { notificationId: 'n1', resourceId: null });
    const status = await query(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.lastClick.notificationId, 'n1');
    assert.equal(status.lastClick.app, 'dpf');
    assert.equal(status.lastClick.known, true);
    ctx.center.state = 'RECONNECTING';
    ctx.center.sessionStarted = false;
    ctx.center.emit('state', { state: 'RECONNECTING', error: 'lost' });
    const notReady = await query(ctx.socket, { api: 1, op: 'notify', id: 'c2', app: 'dpf', title: 'T', text: 'X' });
    assert.equal(notReady.ok, false);
    assert.equal(notReady.code, 'NOT_READY');
    ctx.center.state = 'READY';
    ctx.center.sessionStarted = true;
    const stale = await query(ctx.socket, {
      api: 1, op: 'update', id: 'c3', app: 'dpf', notificationId: 'n1', title: 'T', text: 'X'
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_NOTIFICATION_ID');
  } finally {
    await cleanup(ctx);
  }
}

async function testHalfClosedRequestGetsAsyncReply() {
  const ctx = setup();
  let resolveShow = null;
  ctx.center.showImpl = item => new Promise(resolve => { resolveShow = resolve; });
  try {
    await listen(ctx.server);
    const pending = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'hc-1', app: 'dpf',
      title: 'Half close', text: 'Reply after client FIN'
    });
    await waitFor(() => resolveShow);
    await wait(50);
    resolveShow({ notificationId: 'n-hc', resourceId: 'r-hc', bannerId: 'b-hc' });
    const reply = await pending;
    assert.equal(reply.ok, true);
    assert.equal(reply.status, 'created');
    assert.equal(reply.notificationId, 'n-hc');
    assert.equal(ctx.center.calls.show.length, 1);
  } finally {
    await cleanup(ctx);
  }
}

(async () => {
  await testPermissionsAndCommands();
  await testInvalidRequestsAndSize();
  await testQueueAndConcurrency();
  await testQueueTtlAndShutdown();
  await testStaleSocketAndUnsafeFile();
  await testClickAndSessionLossClearsNotifications();
  await testHalfClosedRequestGetsAsyncReply();
  console.log('Bridge socket permissions, protocol, commands, queue/timeout, stale socket and shutdown PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
