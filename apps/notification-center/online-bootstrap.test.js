'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const bootstrap = require('./online-bootstrap');

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fakeApp(startResult) {
  const app = new EventEmitter();
  app.started = 0;
  app.initializedCount = 0;
  app.active = 0;
  app.start = async () => {
    app.started++;
    if (startResult) throw new Error(startResult);
  };
  app.initialized = async () => { app.initializedCount++; };
  app.registerActive = async () => { app.active++; };
  return app;
}

async function normalLifecycle() {
  const app = fakeApp();
  const calls = [];
  const server = {
    start() { calls.push('server.start'); },
    close() { calls.push('server.close'); return Promise.resolve(); }
  };
  const center = {
    start() { calls.push('center.start'); return Promise.resolve(); },
    stop() { calls.push('center.stop'); }
  };
  let exited = 0;
  const api = bootstrap.create({ app: app, server: server, center: center, exit: () => { exited++; } });
  api.start();
  await wait(20);
  assert.equal(app.started, 1);
  assert.equal(app.initializedCount, 1);
  assert.equal(app.active >= 1, true);
  assert(calls.indexOf('server.start') >= 0);
  assert(calls.indexOf('center.start') >= 0);
  app.emit('appStatusProxyReady');
  await wait(10);
  assert(app.active >= 2);
  await api.shutdown('test');
  assert(calls.indexOf('server.close') >= 0);
  assert(calls.indexOf('center.stop') >= 0);
  await wait(250);
  assert.equal(exited, 1);
}

async function startFailureKeepsProcessSafe() {
  const app = fakeApp('boom');
  const calls = [];
  const server = {
    start() { calls.push('server.start'); },
    close() { calls.push('server.close'); return Promise.resolve(); }
  };
  const center = {
    start() { calls.push('center.start'); return Promise.resolve(); },
    stop() { calls.push('center.stop'); }
  };
  let exited = 0;
  const api = bootstrap.create({ app: app, server: server, center: center, exit: () => { exited++; } });
  api.start();
  await wait(20);
  assert.equal(app.started, 1);
  assert.equal(app.initializedCount, 0);
  assert.equal(calls.indexOf('center.start'), -1);
  await api.shutdown('failure');
  await wait(250);
  assert.equal(exited, 1);
}

async function externalMguRunLifecycle() {
  const app = fakeApp();
  const calls = [];
  const server = {
    start() { calls.push('server.start'); },
    close() { calls.push('server.close'); return Promise.resolve(); }
  };
  const center = {
    start() { calls.push('center.start'); return Promise.resolve(); },
    stop() { calls.push('center.stop'); }
  };
  let exited = 0;
  const api = bootstrap.create({
    app: app,
    server: server,
    center: center,
    externalLifecycle: true,
    exit: () => { exited++; }
  });
  api.start();
  await wait(20);
  assert.equal(app.started, 0, 'mgu.run owns app.start');
  assert.equal(app.initializedCount, 0, 'mgu.run owns app.initialized');
  assert.equal(app.active, 0, 'mgu.run owns registerActive');
  assert(calls.indexOf('server.start') >= 0);
  assert(calls.indexOf('center.start') >= 0);
  app.emit('shutdown');
  await wait(20);
  assert(calls.indexOf('server.close') >= 0);
  assert(calls.indexOf('center.stop') >= 0);
  assert.equal(exited, 0, 'external lifecycle owner exits the process');
}

(async () => {
  await normalLifecycle();
  await startFailureKeepsProcessSafe();
  await externalMguRunLifecycle();
  console.log('OnlineApp app-local bootstrap, autostart lifecycle, external mgu.run lifecycle and safe shutdown PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
