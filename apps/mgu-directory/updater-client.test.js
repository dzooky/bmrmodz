'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { UpdaterClient } = require('./updater-client');

let socketCounter = 0;

function makeSocketPath() {
  return path.join(os.tmpdir(), 'mgd-' + process.pid + '-' + (++socketCounter) + '.sock');
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function once(emitter, event) {
  return new Promise(resolve => emitter.once(event, resolve));
}

function lineReader(socket) {
  let buffer = '';
  const lines = [];
  const waiters = [];
  socket.setEncoding('utf8');
  socket.on('data', chunk => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      const parsed = JSON.parse(line);
      if (waiters.length) waiters.shift()(parsed);
      else lines.push(parsed);
    }
  });
  return {
    pending: () => lines.length,
    next(timeoutMs) {
      if (lines.length) return Promise.resolve(lines.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('mock: expected a client message')), timeoutMs || 1500);
        waiters.push(msg => {
          clearTimeout(timer);
          resolve(msg);
        });
      });
    }
  };
}

function startServer() {
  const sock = makeSocketPath();
  try {
    fs.unlinkSync(sock);
  } catch (error) {
    // Not there yet.
  }
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    const connections = [];
    const connectionWaiters = [];
    const sockets = [];
    server.on('connection', socket => {
      sockets.push(socket);
      socket.on('error', () => {});
      const conn = { socket, reader: lineReader(socket) };
      if (connectionWaiters.length) connectionWaiters.shift()(conn);
      else connections.push(conn);
    });
    server.on('error', reject);
    server.listen(sock, () => {
      resolve({
        sock,
        server,
        connections,
        nextConnection(timeoutMs) {
          if (connections.length) return Promise.resolve(connections.shift());
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('mock: expected a client connection')), timeoutMs || 1500);
            connectionWaiters.push(conn => {
              clearTimeout(timer);
              res(conn);
            });
          });
        },
        close() {
          return new Promise(done => {
            for (const socket of sockets) {
              try {
                socket.destroy();
              } catch (error) {
                // Already gone.
              }
            }
            server.close(() => {
              try {
                fs.unlinkSync(sock);
              } catch (error) {
                // Already removed.
              }
              done();
            });
          });
        }
      });
    });
  });
}

function clientFor(sock, options) {
  return new UpdaterClient(Object.assign({ socketPath: sock, reconnectMs: 60, timeoutMs: 800 }, options || {}));
}

async function connectedClient(server, options) {
  const client = clientFor(server.sock, options);
  const connected = once(client, 'connect');
  client.connect();
  await connected;
  const conn = await server.nextConnection();
  return { client, conn };
}

function stateReply(rid, extra) {
  return Object.assign({ type: 'state', rid, sources: [], components: [], busy: null }, extra || {});
}

function writeLine(socket, payload) {
  socket.write(JSON.stringify(payload) + '\n');
}

async function testConnectHelloStatus(server) {
  const client = clientFor(server.sock);
  client.hello({ version: '0.1.0', language: 'sk', progress: true });
  const connected = once(client, 'connect');
  client.connect();
  client.connect(); // idempotent
  await connected;
  const conn = await server.nextConnection();
  const hello = await conn.reader.next();
  assert.deepStrictEqual(hello, {
    op: 'hello',
    id: 'mgu-directory',
    version: '0.1.0',
    language: 'sk',
    progress: true
  });
  const states = [];
  client.on('state', msg => states.push(msg));
  const pending = client.status();
  const request = await conn.reader.next();
  assert.strictEqual(request.op, 'status');
  assert.ok(typeof request.rid === 'string' && request.rid.startsWith('mgd-'));
  const reply = stateReply(request.rid);
  writeLine(conn.socket, reply);
  const result = await pending;
  assert.deepStrictEqual(result, reply);
  assert.deepStrictEqual(client.state, reply);
  assert.strictEqual(states.length, 1);
  client.close();
  assert.strictEqual(conn.reader.pending(), 0);
}

async function testFragmentedResponses(server) {
  const { client, conn } = await connectedClient(server);
  const pending = client.status();
  const request = await conn.reader.next();
  const progress = { type: 'progress', progress: 12, total: 40 };
  const payload = JSON.stringify(progress) + '\n' + JSON.stringify(stateReply(request.rid, { sources: [{ id: 'repo-1' }] })) + '\n';
  const cuts = [3, 17, 41, 76];
  let last = 0;
  for (const cut of cuts) {
    if (cut <= last || cut >= payload.length) continue;
    conn.socket.write(payload.slice(last, cut));
    last = cut;
    await wait(5);
  }
  conn.socket.write(payload.slice(last));
  const result = await pending;
  assert.strictEqual(result.type, 'state');
  assert.strictEqual(result.rid, request.rid);
  assert.strictEqual(result.sources[0].id, 'repo-1');
  client.close();
}

async function testMultipleMessagesOneChunk(server) {
  const { client, conn } = await connectedClient(server);
  const progressEvents = [];
  const stateEvents = [];
  client.on('progress', msg => progressEvents.push(msg));
  client.on('state', msg => stateEvents.push(msg));
  const pending = client.status();
  const request = await conn.reader.next();
  const reply = stateReply(request.rid, { sources: [{ id: 'first' }] });
  const broadcast = { type: 'state', sources: [{ id: 'second' }], components: [], busy: null };
  conn.socket.write(
    JSON.stringify(reply) + '\n' +
    JSON.stringify({ type: 'progress', progress: 1, total: 2 }) + '\n' +
    JSON.stringify(broadcast) + '\n'
  );
  const result = await pending;
  assert.deepStrictEqual(result, reply);
  assert.strictEqual(progressEvents.length, 1);
  assert.strictEqual(stateEvents.length, 2);
  assert.strictEqual(client.state.sources[0].id, 'second');
  client.close();
}

async function testRidCorrelationOutOfOrder(server) {
  const { client, conn } = await connectedClient(server);
  const statusPending = client.status();
  const statusRequest = await conn.reader.next();
  const installPending = client.install('component-1@src-a');
  const installRequest = await conn.reader.next();
  assert.strictEqual(statusRequest.op, 'status');
  assert.strictEqual(installRequest.op, 'install');
  assert.strictEqual(installRequest.id, 'component-1@src-a');
  assert.notStrictEqual(statusRequest.rid, installRequest.rid);
  writeLine(conn.socket, stateReply(installRequest.rid, { sources: [{ id: 'for-install' }] }));
  writeLine(conn.socket, stateReply(statusRequest.rid, { sources: [{ id: 'for-status' }] }));
  const installResult = await installPending;
  const statusResult = await statusPending;
  assert.strictEqual(installResult.rid, installRequest.rid);
  assert.strictEqual(installResult.sources[0].id, 'for-install');
  assert.strictEqual(statusResult.rid, statusRequest.rid);
  assert.strictEqual(statusResult.sources[0].id, 'for-status');

  const timedOut = client.status(80);
  const timeoutRequest = await conn.reader.next();
  await assert.rejects(timedOut, error => error && error.code === 'timeout' && error.rid === timeoutRequest.rid);
  assert.strictEqual(client.pending.size, 0);
  writeLine(conn.socket, stateReply(timeoutRequest.rid));
  await wait(30);
  assert.strictEqual(client.pending.size, 0);
  client.close();
}

async function testReconnectHelloAndClose(server) {
  const client = clientFor(server.sock, { reconnectMs: 50 });
  client.hello({ version: '0.1.0', language: 'en', progress: true });
  const firstConnect = once(client, 'connect');
  client.connect();
  await firstConnect;
  const conn1 = await server.nextConnection();
  const hello1 = await conn1.reader.next();
  assert.strictEqual(hello1.op, 'hello');
  assert.strictEqual(hello1.id, 'mgu-directory');
  assert.strictEqual(hello1.version, '0.1.0');

  const pendingDuringDrop = client.status();
  const request = await conn1.reader.next();
  assert.strictEqual(request.op, 'status');
  const down = once(client, 'down');
  conn1.socket.destroy();
  await down;
  await assert.rejects(pendingDuringDrop, error => error && error.code === 'disconnected');

  const secondConnect = once(client, 'connect');
  await secondConnect;
  const conn2 = await server.nextConnection();
  const hello2 = await conn2.reader.next();
  assert.deepStrictEqual(hello2, hello1);

  const pending = client.status();
  const request2 = await conn2.reader.next();
  writeLine(conn2.socket, stateReply(request2.rid));
  const result = await pending;
  assert.strictEqual(result.type, 'state');

  const pendingDrop = client.status();
  await conn2.reader.next();
  const down2 = once(client, 'down');
  conn2.socket.destroy();
  await down2;
  await assert.rejects(pendingDrop, error => error && error.code === 'disconnected');

  let closedEvents = 0;
  client.on('close', () => {
    closedEvents++;
  });
  client.close();
  assert.strictEqual(closedEvents, 1);
  await assert.rejects(client.status(), error => error && error.code === 'disconnected');
  let reconnected = false;
  try {
    await server.nextConnection(180);
    reconnected = true;
  } catch (error) {
    // Expected: a closed client must not reconnect.
  }
  assert.strictEqual(reconnected, false);
}

async function testMalformedJson(server) {
  const { client, conn } = await connectedClient(server);
  const malformed = [];
  client.on('malformed', entry => malformed.push(entry));
  const pending = client.status();
  const request = await conn.reader.next();
  conn.socket.write('not-json\n');
  conn.socket.write('123\n');
  conn.socket.write('[]\n');
  conn.socket.write('{"broken":');
  conn.socket.write(' still broken}\n');
  writeLine(conn.socket, stateReply(request.rid, { sources: [{ id: 'after-malformed' }] }));
  const result = await pending;
  assert.strictEqual(result.sources[0].id, 'after-malformed');
  assert.strictEqual(malformed.length, 4);
  client.close();
}

async function testSourceEnsureAndErrors(server) {
  const { client, conn } = await connectedClient(server);
  const sourceEvents = [];
  const replyErrors = [];
  client.on('source', msg => sourceEvents.push(msg));
  client.on('reply-error', entry => replyErrors.push(entry));

  const ensurePending = client.sourceEnsure({
    type: 'github',
    repo: 'dzooky/bmrmodz',
    channel: 'branch',
    uid: 12203,
    secret: 'not-sent'
  });
  const ensureRequest = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(ensureRequest).sort(), ['channel', 'op', 'repo', 'rid', 'type']);
  assert.strictEqual(ensureRequest.op, 'source-ensure');
  assert.strictEqual(ensureRequest.type, 'github');
  assert.strictEqual(ensureRequest.repo, 'dzooky/bmrmodz');
  assert.strictEqual(ensureRequest.channel, 'branch');
  const sourceReply = {
    type: 'source',
    op: 'source-ensure',
    ok: true,
    added: true,
    existing: false,
    source: { id: 'src-1', type: 'github', label: 'dzooky/bmrmodz', channel: 'branch', status: 'checking' },
    rid: ensureRequest.rid
  };
  writeLine(conn.socket, sourceReply);
  const ensured = await ensurePending;
  assert.deepStrictEqual(ensured, sourceReply);
  assert.strictEqual(sourceEvents.length, 1);

  const denied = client.sourceEnsure({ type: 'https', url: 'https://example.com/repo' });
  const deniedRequest = await conn.reader.next();
  assert.strictEqual(deniedRequest.url, 'https://example.com/repo');
  writeLine(conn.socket, {
    type: 'error',
    op: 'source-ensure',
    code: 'rate_limited',
    error: 'too many source requests',
    rid: deniedRequest.rid
  });
  await assert.rejects(denied, error =>
    error && error.code === 'rate_limited' && error.op === 'source-ensure' && error.rid === deniedRequest.rid);
  assert.strictEqual(replyErrors.length, 1);

  const installFailed = client.install('bad-component');
  const installRequest = await conn.reader.next();
  assert.deepStrictEqual(installRequest, { op: 'install', id: 'bad-component', rid: installRequest.rid });
  writeLine(conn.socket, { type: 'error', op: 'install', code: 'unknown_component', error: 'unknown component', rid: installRequest.rid });
  await assert.rejects(installFailed, error => error && error.code === 'unknown_component' && error.op === 'install');
  assert.strictEqual(replyErrors.length, 2);

  await assert.rejects(client.install(''), error => error && error.code === 'invalid_request');
  await assert.rejects(client.sourceEnsure(null), error => error && error.code === 'invalid_request');
  await assert.rejects(client.request({ op: 'status', secret: 'x' }), error => error && error.code === 'invalid_request');
  assert.strictEqual(conn.reader.pending(), 0);
  client.close();
}

async function testDisconnectedRequest() {
  const client = new UpdaterClient({ socketPath: makeSocketPath() });
  await assert.rejects(client.status(), error => error && error.code === 'disconnected');
  client.close();
}

async function testSourceEnsureFieldFiltering(server) {
  const { client, conn } = await connectedClient(server);
  function sourceAck(rid, id) {
    return {
      type: 'source', op: 'source-ensure', ok: true, added: true, existing: false,
      source: { id: id || 'src-filtered', type: 'github', label: 'Owner/Repo', channel: null, status: 'checking' },
      rid: rid
    };
  }

  let pending = client.sourceEnsure({
    type: 'github',
    repo: 'Owner/Repo',
    channel: null,
    url: null,
    uid: 12203,
    package: 'ignored',
    path: '/ignored'
  });
  let request = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(request).sort(), ['op', 'repo', 'rid', 'type']);
  assert.strictEqual(request.repo, 'Owner/Repo');
  writeLine(conn.socket, sourceAck(request.rid));
  await pending;

  pending = client.sourceEnsure({
    type: 'github',
    repo: ' Owner/Repo ',
    channel: '',
    url: 'https://ignored.example/catalog.json'
  });
  request = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(request).sort(), ['op', 'repo', 'rid', 'type']);
  assert.strictEqual(request.repo, 'Owner/Repo');
  assert.strictEqual(request.channel, undefined);
  assert.strictEqual(request.url, undefined);
  writeLine(conn.socket, sourceAck(request.rid));
  await pending;

  pending = client.sourceEnsure({ type: 'github', repo: 'Owner/Repo', channel: '   ' });
  request = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(request).sort(), ['op', 'repo', 'rid', 'type']);
  writeLine(conn.socket, sourceAck(request.rid));
  await pending;

  pending = client.sourceEnsure({ type: 'github', repo: 'Owner/Repo', channel: 'branch:main' });
  request = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(request).sort(), ['channel', 'op', 'repo', 'rid', 'type']);
  assert.strictEqual(request.channel, 'branch:main');
  writeLine(conn.socket, sourceAck(request.rid));
  await pending;

  pending = client.sourceEnsure({
    type: 'https',
    url: ' https://example.org/catalog.json ',
    repo: 'Ignored/Repo',
    channel: 'branch:main'
  });
  request = await conn.reader.next();
  assert.deepStrictEqual(Object.keys(request).sort(), ['op', 'rid', 'type', 'url']);
  assert.strictEqual(request.type, 'https');
  assert.strictEqual(request.url, 'https://example.org/catalog.json');
  assert.strictEqual(request.repo, undefined);
  assert.strictEqual(request.channel, undefined);
  writeLine(conn.socket, {
    type: 'source', op: 'source-ensure', ok: true, added: false, existing: true,
    source: { id: 's-https', type: 'https', label: 'https://example.org/catalog.json', channel: null, status: 'ok' },
    rid: request.rid
  });
  await pending;

  const invalidInputs = [
    null,
    [],
    {},
    { type: 'gitlab' },
    { type: 'github' },
    { type: 'github', repo: '   ' },
    { type: 'github', repo: 5 },
    { type: 'github', repo: 'Owner/Repo', channel: 7 },
    { type: 'https' },
    { type: 'https', url: '' },
    { type: 'https', url: null }
  ];
  for (const input of invalidInputs) {
    await assert.rejects(client.sourceEnsure(input), error => error && error.code === 'invalid_request');
  }
  assert.strictEqual(conn.reader.pending(), 0, 'invalid inputs must not be sent to Updater');

  pending = client.sourceEnsure({ type: 'github', repo: 'Owner/Repo' });
  request = await conn.reader.next();
  writeLine(conn.socket, { type: 'source', op: 'source-ensure', ok: true, rid: request.rid });
  await assert.rejects(pending, error => error && error.code === 'invalid_response');

  pending = client.sourceEnsure({ type: 'github', repo: 'Owner/Repo' });
  request = await conn.reader.next();
  writeLine(conn.socket, {
    type: 'source', op: 'wrong-op', ok: true,
    source: { id: 'src-x', type: 'github', label: 'Owner/Repo', channel: null, status: 'checking' },
    rid: request.rid
  });
  await assert.rejects(pending, error => error && error.code === 'invalid_response');

  client.close();
}

async function main() {
  const tests = [
    ['connect, hello and status', testConnectHelloStatus],
    ['fragmented responses', testFragmentedResponses],
    ['multiple messages in one chunk', testMultipleMessagesOneChunk],
    ['rid correlation and timeout', testRidCorrelationOutOfOrder],
    ['reconnect, hello replay and close', testReconnectHelloAndClose],
    ['malformed JSON tolerance', testMalformedJson],
    ['source-ensure, install wrapper and error replies', testSourceEnsureAndErrors],
    ['source-ensure field filtering and validation', testSourceEnsureFieldFiltering]
  ];
  for (const [name, fn] of tests) {
    const server = await startServer();
    try {
      await fn(server);
      console.log('ok - ' + name);
    } finally {
      await server.close();
    }
  }
  await testDisconnectedRequest();
  console.log('ok - disconnected client rejects request');
  console.log('all updater-client tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
