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
  const end = Date.now() + (timeout || 2000);
  while (Date.now() < end) {
    if (fn()) return;
    await wait(5);
  }
  throw new Error('waitFor timeout');
}

function makeCenter() {
  const center = new EventEmitter();
  center.state = 'READY';
  center.sessionStarted = true;
  center.factoryFatal = false;
  center.lastError = '';
  center.calls = { show: [], update: [], destroy: [] };
  center.showImpl = async item => ({
    notificationId: 'n-' + item.id,
    resourceId: 'r-' + item.id,
    bannerId: 'b-' + item.id
  });
  center.updateImpl = async item => ({ notificationId: item.notificationId });
  center.destroyImpl = async id => ({ notificationId: id });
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
    return center.updateImpl(item);
  };
  center.destroy = async id => {
    center.calls.destroy.push(id);
    return center.destroyImpl(id);
  };
  return center;
}

function setup(options) {
  const opts = options || {};
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notification-bridge-halfclose-'));
  fs.chmodSync(dir, 0o700);
  const socket = path.join(dir, 'bridge.sock');
  const center = opts.center || makeCenter();
  const server = bridge.create({
    socket: socket,
    center: center,
    log: { info() {}, warn() {}, error() {} },
    maxQueue: opts.maxQueue,
    clientTimeoutMs: opts.clientTimeoutMs === undefined ? 5000 : opts.clientTimeoutMs,
    version: '0.1.1'
  });
  return { dir: dir, socket: socket, center: center, server: server };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    const srv = server.start();
    srv.once('listening', () => resolve(srv));
    srv.once('error', reject);
  });
}

function cleanup(ctx) {
  return Promise.resolve()
    .then(() => ctx.server.close())
    .then(() => {
      try { fs.unlinkSync(ctx.socket); } catch (e) {}
      try { fs.rmdirSync(ctx.dir); } catch (e) {}
    });
}

function query(socket, payload, halfClose, timeoutMs) {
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
    client.setTimeout(timeoutMs || 5000, () => finish(new Error(
      'client timeout: ' + (payload && payload.op ? payload.op + ' ' + (payload.id || '') : 'request')
    )));
    client.on('connect', () => {
      const line = (typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n';
      if (halfClose) client.end(line);
      else client.write(line);
    });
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
  return query(socket, payload, true, timeoutMs);
}

function persistentSession(socket, payload, timeoutMs) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    let text = '';
    let done = false;
    let parsed = null;
    function finish(error, value) {
      if (done) return;
      done = true;
      try { client.destroy(); } catch (e) {}
      if (error) reject(error); else resolve(value);
    }
    client.setTimeout(timeoutMs || 5000, () => finish(new Error(
      'persistent client timeout: ' + (payload && payload.op ? payload.op + ' ' + (payload.id || '') : 'request')
    )));
    client.on('connect', () => client.write((typeof payload === 'string' ? payload : JSON.stringify(payload)) + '\n'));
    client.on('data', chunk => {
      text += String(chunk);
      const end = text.indexOf('\n');
      if (end < 0) return;
      try { parsed = JSON.parse(text.slice(0, end)); } catch (e) { finish(e); }
    });
    client.on('end', () => {
      if (!parsed) return finish(new Error('persistent connection ended without reply'));
      finish(null, { response: parsed, serverEnded: true });
    });
    client.on('error', finish);
  });
}

function connectClient(socket) {
  return new Promise((resolve, reject) => {
    const client = net.createConnection(socket);
    let settled = false;
    function onError(error) {
      if (settled) return;
      settled = true;
      reject(error);
    }
    client.once('error', onError);
    client.once('connect', () => {
      settled = true;
      client.removeListener('error', onError);
      client.on('error', () => {});
      resolve(client);
    });
  });
}

async function testHalfClosedNotifyUpdateDestroy() {
  const ctx = setup();
  let resolveShow = null;
  ctx.center.showImpl = item => new Promise(resolve => { resolveShow = resolve; });
  ctx.center.updateImpl = async item => {
    await wait(25);
    return { notificationId: item.notificationId };
  };
  ctx.center.destroyImpl = async id => {
    await wait(25);
    return { notificationId: id };
  };
  try {
    await listen(ctx.server);

    const notifyPromise = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'hc-n1', app: 'dpf',
      title: 'Half close notify', text: 'notify reply after FIN'
    });
    await waitFor(() => resolveShow);
    await wait(30);
    resolveShow({ notificationId: 'n-hc', resourceId: 'r-hc', bannerId: 'b-hc' });
    const created = await notifyPromise;
    assert.equal(created.ok, true);
    assert.equal(created.status, 'created');
    assert.equal(created.notificationId, 'n-hc');
    assert.equal(created.resourceId, 'r-hc');
    assert.equal(created.bannerId, 'b-hc');

    const updated = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'update', id: 'hc-u1', app: 'dpf',
      notificationId: 'n-hc', title: 'Updated title', text: 'Updated text'
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.status, 'updated');
    assert.equal(updated.notificationId, 'n-hc');
    assert.equal(ctx.center.calls.update.length, 1);

    const destroyed = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'destroy', id: 'hc-d1', app: 'dpf', notificationId: 'n-hc'
    });
    assert.equal(destroyed.ok, true);
    assert.equal(destroyed.status, 'destroyed');
    assert.equal(destroyed.notificationId, 'n-hc');
    assert.deepStrictEqual(ctx.center.calls.destroy, ['n-hc']);

    const stale = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'update', id: 'hc-u2', app: 'dpf',
      notificationId: 'n-hc', title: 'Stale', text: 'Stale'
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_NOTIFICATION_ID');
  } finally {
    await cleanup(ctx);
  }
}

async function testFullDisconnectBeforeReply() {
  const ctx = setup();
  let resolveShow = null;
  ctx.center.showImpl = item => new Promise(resolve => { resolveShow = resolve; });
  try {
    await listen(ctx.server);
    const client = await connectClient(ctx.socket);
    client.write(JSON.stringify({
      api: 1, op: 'notify', id: 'disc-1', app: 'dpf',
      title: 'Disconnected', text: 'Client gone before reply'
    }) + '\n');
    await waitFor(() => resolveShow);
    client.destroy();
    await wait(30);

    resolveShow({ notificationId: 'n-disc', resourceId: 'r-disc', bannerId: 'b-disc' });
    await wait(40);

    const status = await halfClosedQuery(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.counters.created, 1);
    assert.equal(status.counters.failed, 0);

    const retry = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'disc-1', app: 'dpf',
      title: 'Disconnected', text: 'Client gone before reply'
    });
    assert.equal(retry.ok, true);
    assert.equal(retry.status, 'duplicate');
    assert.equal(retry.duplicate, true);
    assert.equal(retry.notificationId, 'n-disc');
    assert.equal(ctx.center.calls.show.length, 1);
  } finally {
    await cleanup(ctx);
  }
}

async function testPersistentConnectionCompatibility() {
  const ctx = setup();
  ctx.center.showImpl = async item => {
    await wait(25);
    return { notificationId: 'n-p', resourceId: 'r-p', bannerId: 'b-p' };
  };
  try {
    await listen(ctx.server);
    const status = await persistentSession(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.response.ok, true);
    assert.equal(status.serverEnded, true);

    const created = await persistentSession(ctx.socket, {
      api: 1, op: 'notify', id: 'p-1', app: 'dpf',
      title: 'Persistent', text: 'Connection stays open until reply'
    });
    assert.equal(created.response.ok, true);
    assert.equal(created.response.status, 'created');
    assert.equal(created.response.notificationId, 'n-p');
    assert.equal(created.serverEnded, true);

    const updated = await persistentSession(ctx.socket, {
      api: 1, op: 'update', id: 'p-2', app: 'dpf',
      notificationId: 'n-p', title: 'Persistent 2', text: 'Update on persistent socket'
    });
    assert.equal(updated.response.ok, true);
    assert.equal(updated.response.status, 'updated');

    const destroyed = await persistentSession(ctx.socket, {
      api: 1, op: 'destroy', id: 'p-3', app: 'dpf', notificationId: 'n-p'
    });
    assert.equal(destroyed.response.ok, true);
    assert.equal(destroyed.response.status, 'destroyed');
  } finally {
    await cleanup(ctx);
  }
}

async function testSequentialRequests() {
  const ctx = setup();
  let seq = 0;
  ctx.center.showImpl = async item => {
    await wait(10);
    seq += 1;
    return {
      notificationId: 'seq-' + seq,
      resourceId: 'res-' + seq,
      bannerId: 'ban-' + seq
    };
  };
  try {
    await listen(ctx.server);

    const first = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'seq-1', app: 'dpf', title: 'One', text: 'First'
    });
    assert.equal(first.notificationId, 'seq-1');

    const status = await persistentSession(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.response.ok, true);

    const second = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'seq-2', app: 'osa', title: 'Two', text: 'Second'
    });
    assert.equal(second.notificationId, 'seq-2');

    const third = await persistentSession(ctx.socket, {
      api: 1, op: 'notify', id: 'seq-3', app: 'osa', title: 'Three', text: 'Third'
    });
    assert.equal(third.response.notificationId, 'seq-3');

    const updated = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'update', id: 'seq-u', app: 'osa',
      notificationId: 'seq-2', title: 'Two updated', text: 'Updated'
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.status, 'updated');

    const destroyed = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'destroy', id: 'seq-d', app: 'dpf', notificationId: 'seq-1'
    });
    assert.equal(destroyed.ok, true);
    assert.equal(destroyed.status, 'destroyed');

    const stale = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'destroy', id: 'seq-d2', app: 'dpf', notificationId: 'seq-1'
    });
    assert.equal(stale.ok, false);
    assert.equal(stale.code, 'STALE_NOTIFICATION_ID');

    assert.equal(ctx.center.calls.show.length, 3);
    assert.equal(ctx.center.calls.update.length, 1);
    assert.equal(ctx.center.calls.destroy.length, 1);
  } finally {
    await cleanup(ctx);
  }
}

async function testQueueAndTtlWithHalfClosedClients() {
  const ctx = setup({ maxQueue: 1 });
  const pending = [];
  ctx.center.showImpl = item => new Promise(resolve => pending.push({ item: item, resolve: resolve }));
  try {
    await listen(ctx.server);
    const first = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'q1', app: 'dpf', title: 'A', text: 'A', ttlMs: 5000
    });
    await waitFor(() => pending.length === 1);

    const second = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'q2', app: 'dpf', title: 'B', text: 'B', ttlMs: 1000
    });
    await waitFor(() => ctx.server.status().queueDepth === 1);
    await wait(1150);
    const expired = await second;
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'QUEUE_EXPIRED');
    assert.equal(expired.retryable, false);

    const third = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'q3', app: 'dpf', title: 'C', text: 'C', ttlMs: 5000
    });
    await waitFor(() => ctx.server.status().queueDepth === 1);
    const fourth = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'q4', app: 'dpf', title: 'D', text: 'D'
    });
    assert.equal(fourth.ok, false);
    assert.equal(fourth.code, 'QUEUE_FULL');
    assert.equal(fourth.retryable, true);

    pending[0].resolve({ notificationId: 'qn-1', resourceId: 'qr-1', bannerId: 'qb-1' });
    const firstReply = await first;
    assert.equal(firstReply.ok, true);
    assert.equal(firstReply.status, 'created');

    await waitFor(() => pending.length === 2);
    assert.equal(pending[1].item.id, 'q3');
    pending[1].resolve({ notificationId: 'qn-3', resourceId: 'qr-3', bannerId: 'qb-3' });
    const thirdReply = await third;
    assert.equal(thirdReply.ok, true);
    assert.equal(thirdReply.id, 'q3');

    const status = ctx.server.status();
    assert.equal(status.counters.created, 2);
    assert.equal(status.counters.queueExpired, 1);
    assert.equal(status.queueDepth, 0);
  } finally {
    await cleanup(ctx);
  }
}

async function testShutdownDuringUnprocessedHalfClosedRequests() {
  const ctx = setup({ maxQueue: 2 });
  const pending = [];
  ctx.center.showImpl = item => new Promise(resolve => pending.push({ item: item, resolve: resolve }));
  try {
    await listen(ctx.server);
    const active = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'shut-1', app: 'dpf', title: 'A', text: 'A', ttlMs: 5000
    });
    await waitFor(() => pending.length === 1);

    const queued = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'shut-2', app: 'dpf', title: 'B', text: 'B', ttlMs: 5000
    });
    await waitFor(() => ctx.server.status().queueDepth === 1);

    const closing = ctx.server.close();
    const activeReply = await active;
    const queuedReply = await queued;
    assert.equal(activeReply.ok, false);
    assert.equal(activeReply.code, 'SHUTTING_DOWN');
    assert.equal(activeReply.retryable, true);
    assert.equal(queuedReply.ok, false);
    assert.equal(queuedReply.code, 'SHUTTING_DOWN');
    assert.equal(queuedReply.retryable, true);
    await closing;
    assert.equal(fs.existsSync(ctx.socket), false);
    assert.equal(ctx.center.calls.show.length, 1);
  } finally {
    await cleanup(ctx);
  }
}

async function testDuplicateExecutionProtection() {
  const ctx = setup();
  const pending = [];
  ctx.center.showImpl = item => new Promise(resolve => pending.push({ item: item, resolve: resolve }));
  try {
    await listen(ctx.server);

    const first = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'dup-1', app: 'dpf', title: 'Duplicate', text: 'First request'
    });
    await waitFor(() => pending.length === 1);

    const second = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'dup-1', app: 'dpf', title: 'Duplicate', text: 'First request'
    });
    await waitFor(() => ctx.server.status().queueDepth === 1);

    pending[0].resolve({ notificationId: 'n-dup', resourceId: 'r-dup', bannerId: 'b-dup' });
    const firstReply = await first;
    const secondReply = await second;
    assert.equal(firstReply.ok, true);
    assert.equal(firstReply.status, 'created');
    assert.equal(secondReply.ok, true);
    assert.equal(secondReply.status, 'duplicate');
    assert.equal(secondReply.duplicate, true);
    assert.equal(secondReply.notificationId, 'n-dup');
    assert.equal(ctx.center.calls.show.length, 1);

    const third = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'dup-1', app: 'dpf', title: 'Duplicate', text: 'First request'
    });
    assert.equal(third.status, 'duplicate');
    assert.equal(third.duplicate, true);
    assert.equal(ctx.center.calls.show.length, 1);

    const otherApp = halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'dup-1', app: 'osa', title: 'Other app', text: 'Same id, different app'
    });
    await waitFor(() => pending.length === 2);
    pending[1].resolve({ notificationId: 'n-dup-osa', resourceId: 'r-dup-osa', bannerId: 'b-dup-osa' });
    const otherReply = await otherApp;
    assert.equal(otherReply.ok, true);
    assert.equal(otherReply.status, 'created');
    assert.equal(otherReply.notificationId, 'n-dup-osa');
    assert.equal(ctx.center.calls.show.length, 2);
  } finally {
    await cleanup(ctx);
  }
}

async function testClosedAndDestroyedSocketSafety() {
  const ctx = setup();
  try {
    await listen(ctx.server);

    const idleHalfClosed = await connectClient(ctx.socket);
    idleHalfClosed.end();
    await wait(10);

    const destroyed = await connectClient(ctx.socket);
    destroyed.destroy();

    const partial = await connectClient(ctx.socket);
    partial.write('{"api":1,"op":"notify"');
    await wait(10);
    partial.destroy();

    const invalid = await halfClosedQuery(ctx.socket, '{bad');
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'INVALID_REQUEST');

    await wait(40);
    const status = await halfClosedQuery(ctx.socket, { api: 1, op: 'status' });
    assert.equal(status.ok, true);
    assert.equal(status.state, 'READY');

    const created = await halfClosedQuery(ctx.socket, {
      api: 1, op: 'notify', id: 'safe-1', app: 'dpf', title: 'Safe', text: 'After dead sockets'
    });
    assert.equal(created.ok, true);
    assert.equal(created.status, 'created');

    await ctx.server.close();
    assert.equal(fs.existsSync(ctx.socket), false);
  } finally {
    await cleanup(ctx);
  }
}

(async () => {
  await testHalfClosedNotifyUpdateDestroy();
  await testFullDisconnectBeforeReply();
  await testPersistentConnectionCompatibility();
  await testSequentialRequests();
  await testQueueAndTtlWithHalfClosedClients();
  await testShutdownDuringUnprocessedHalfClosedRequests();
  await testDuplicateExecutionProtection();
  await testClosedAndDestroyedSocketSafety();
  console.log('Half-close IPC regression coverage PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
