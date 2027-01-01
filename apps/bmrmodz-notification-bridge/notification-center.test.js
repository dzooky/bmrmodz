'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const { create, USE_CASE_ID, PARAM, RESPONSE } = require('./notification-center');

const iconName = 'bmrmodz-notification-bridge_icon.png';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(fn, timeout) {
  const end = Date.now() + (timeout || 1000);
  while (Date.now() < end) {
    if (fn()) return;
    await wait(5);
  }
  throw new Error('waitFor timeout');
}

function makeHarness(options) {
  const opts = options || {};
  const factory = new EventEmitter();
  let sessions = 0;
  let factoryCalls = 0;
  let failCreate = opts.failCreate || 0;
  let failFactory = !!opts.failFactory;
  let current = null;
  const createCalls = [];
  const procedures = [];
  const keepAlives = [];
  const aborts = [];
  const unsubscribes = [];

  function makeProxy(token, sessionIndex) {
    const listeners = {};
    const proxy = {
      calls: [],
      heartBeat: {
        subscribe: async fn => { listeners.heartBeat = fn; return 100 + sessionIndex; },
        unsubscribe: async id => { unsubscribes.push(['heartBeat', id]); }
      },
      notify: {
        subscribe: async fn => { listeners.notify = fn; return 200 + sessionIndex; },
        unsubscribe: async id => { unsubscribes.push(['notify', id]); }
      },
      interactionState: { getValue: async () => 'READY' },
      init: async () => {},
      waitUntilAvailable: async () => {},
      start: async args => { createCalls.push({ op: 'start', args: args }); },
      abort: async args => { aborts.push(args); },
      keepAlive: async args => {
        keepAlives.push(args);
        if (opts.keepAliveFail && opts.keepAliveFail()) {
          const error = new Error('keepAlive failed');
          error.code = 'SOMEIP_ERROR';
          throw error;
        }
      },
      proceed: async args => {
        const map = args.responseParameters;
        const command = map.get(PARAM.COMMAND);
        proxy.calls.push({ command: command, map: map, token: args.token });
        procedures.push({ command: command, map: map, token: args.token });
        if (command === 'createResource') {
          if (!opts.noResourceReply) listeners.notify({ interactionState: 'BUSY', interactionParameters: new Map([[RESPONSE.RESOURCE, 'r1']]) });
        } else if (command === 'createBanner') {
          listeners.notify({ interactionState: 'BUSY', interactionParameters: new Map([[RESPONSE.BANNER, 'b1']]) });
        } else if (command === 'createNotification') {
          listeners.notify({ interactionState: 'BUSY', interactionParameters: new Map([[RESPONSE.NOTIFICATION, 'n1']]) });
        }
      },
      emitNotify: msg => listeners.notify(msg),
      emitHeartBeat: () => listeners.heartBeat(),
      getListeners: () => listeners
    };
    return proxy;
  }

  factory.create = async useCaseId => {
    createCalls.push({ op: 'factory.create', useCaseId: useCaseId });
    if (failCreate > 0) {
      failCreate--;
      const error = new Error('provider unavailable');
      throw error;
    }
    const sessionIndex = ++sessions;
    const token = 1000 + sessionIndex;
    const proxy = makeProxy(token, sessionIndex);
    current = proxy;
    return { proxy: proxy, token: token };
  };

  const app = {
    getUseCaseFactory: async () => {
      factoryCalls++;
      if (failFactory) {
        const error = new Error('factory registry unavailable');
        error.code = 'SOME_EIP_UNAVAILABLE';
        throw error;
      }
      return factory;
    },
    rhmiApplication: opts.noRhmi ? null : {
      getResourceBundle: () => ({
        getResourceHandle: name => {
          assert.equal(name, iconName);
          return 42;
        }
      })
    }
  };

  const log = { info() {}, warn() {}, error() {} };
  const center = create({
    app: app,
    log: log,
    iconName: iconName,
    requestTimeoutMs: opts.requestTimeoutMs || 200,
    reconnectBaseMs: opts.reconnectBaseMs || 10,
    reconnectMaxMs: opts.reconnectMaxMs || 40
  });
  return {
    center: center,
    factory: factory,
    app: app,
    getCurrent: () => current,
    getCreateCalls: () => createCalls,
    getProcedures: () => procedures,
    getKeepAlives: () => keepAlives,
    getAborts: () => aborts,
    getUnsubscribes: () => unsubscribes,
    getFactoryCalls: () => factoryCalls,
    getSessions: () => sessions
  };
}

async function testLifecycleAndCommands() {
  const h = makeHarness();
  try {
    await h.center.start();
    assert.equal(h.center.status().state, 'READY');
    assert.equal(h.getFactoryCalls(), 1);
    assert.equal(h.getSessions(), 1);
    assert.equal(h.getCreateCalls()[0].useCaseId, USE_CASE_ID);
    assert.equal(h.getCreateCalls()[1].op, 'start');
    assert.equal(h.getCreateCalls()[1].args.token, 1001);
    assert.equal(h.getKeepAlives().length, 0);
    h.getCurrent().emitHeartBeat();
    await waitFor(() => h.getKeepAlives().length === 1);
    assert.equal(h.getKeepAlives()[0].token, 1001);

    const created = await h.center.show({
      title: 'DPF/OPF Monitor', text: 'Regeneration requested',
      bannerTitle: 'DPF/OPF Monitor', bannerText: 'Regeneration requested',
      deletable: true
    });
    assert.deepStrictEqual(created, { notificationId: 'n1', resourceId: 'r1', bannerId: 'b1' });
    const calls = h.getCurrent().calls;
    assert.equal(calls.length, 3);
    assert.equal(calls[0].command, 'createResource');
    assert.deepStrictEqual(Array.from(calls[0].map.keys()), [100, 18, 24, 32, 34]);
    assert.equal(calls[0].map.get(18), 'true');
    assert.equal(calls[0].map.get(24), '42');
    assert.equal(calls[0].map.get(32), 'false');
    assert.equal(calls[0].map.get(34), 'true');
    assert.equal(calls[1].command, 'createBanner');
    assert.equal(calls[1].map.get(40), '42');
    assert.equal(calls[1].map.get(41), 'DPF/OPF Monitor');
    assert.equal(calls[1].map.get(42), 'Regeneration requested');
    assert.equal(calls[2].command, 'createNotification');
    assert.deepStrictEqual(Array.from(calls[2].map.keys()), [100, 1, 2, 4, 5, 18, 60]);
    assert.equal(calls[2].map.get(1), 'DPF/OPF Monitor');
    assert.equal(calls[2].map.get(2), 'Regeneration requested');
    assert.equal(calls[2].map.get(4), 'r1');
    assert.equal(calls[2].map.get(5), 'b1');
    assert.equal(calls[2].map.get(18), 'true');
    assert.equal(calls[2].map.get(60), '1');

    const updated = await h.center.update({
      notificationId: 'n1', title: 'DPF/OPF Monitor', text: 'Regeneration in progress',
      resourceId: 'r1', bannerId: 'b1'
    });
    assert.deepStrictEqual(updated, { notificationId: 'n1' });
    const updateCall = calls[3];
    assert.equal(updateCall.command, 'updateNotification');
    assert.deepStrictEqual(Array.from(updateCall.map.keys()), [100, 1, 2, 3, 4, 5]);
    assert.equal(updateCall.map.get(1), 'DPF/OPF Monitor');
    assert.equal(updateCall.map.get(2), 'Regeneration in progress');
    assert.equal(updateCall.map.get(3), 'n1');
    assert.equal(updateCall.map.get(4), 'r1');
    assert.equal(updateCall.map.get(5), 'b1');

    const destroyed = await h.center.destroy('n1');
    assert.deepStrictEqual(destroyed, { notificationId: 'n1' });
    const destroyCall = calls[4];
    assert.equal(destroyCall.command, 'destroyNotification');
    assert.deepStrictEqual(Array.from(destroyCall.map.keys()), [100, 3]);
    assert.equal(destroyCall.map.get(3), 'n1');

    let clicked = null, clickedResource = null, deleted = null, deletedResource = null, updatedEvent = null;
    h.center.on('click', event => { if (event.notificationId) clicked = event; else clickedResource = event; });
    h.center.on('deleted', event => { if (event.notificationId) deleted = event; else deletedResource = event; });
    h.center.on('updated', event => { updatedEvent = event; });
    h.getCurrent().emitNotify({
      interactionState: 'BUSY',
      interactionParameters: new Map([
        [RESPONSE.CLICKED_NOTIFICATION, 'n9'],
        [RESPONSE.CLICKED_RESOURCE, 'r9'],
        [RESPONSE.DELETED_NOTIFICATION, 'n10'],
        [RESPONSE.DELETED_RESOURCE, 'r10'],
        [RESPONSE.UPDATED, 'n11']
      ])
    });
    assert.equal(clicked.notificationId, 'n9');
    assert.equal(clickedResource.resourceId, 'r9');
    assert.equal(deleted.notificationId, 'n10');
    assert.equal(deletedResource.resourceId, 'r10');
    assert.equal(updatedEvent.notificationId, 'n11');
  } finally {
    h.center.stop();
  }
}

async function testIconFallbackAndSessionDestroy() {
  const h = makeHarness({ noRhmi: true });
  try {
    await h.center.start();
    const first = h.getCurrent();
    await h.center.show({ title: 'T', text: 'X', bannerTitle: 'T', bannerText: 'X' });
    assert.equal(first.calls[0].map.get(24), '');
    first.emitNotify({ interactionState: 'FINISHED', interactionParameters: new Map() });
    await waitFor(() => h.center.status().state === 'RECONNECTING');
    await waitFor(() => h.center.status().state === 'READY');
    assert.equal(h.getSessions(), 2);
    assert(h.getAborts().length >= 1);
    assert.equal(h.getUnsubscribes().length >= 2, true);
    await h.center.show({ title: 'T2', text: 'X2', bannerTitle: 'T2', bannerText: 'X2' });
    assert.equal(h.getCurrent().calls[0].command, 'createResource');
  } finally {
    h.center.stop();
  }
}

async function testProviderUnavailableAndHeartbeatFailure() {
  const h = makeHarness({ failCreate: 1, keepAliveFail: (() => { let n = 0; return () => ++n === 1; })() });
  try {
    await h.center.start();
    assert.equal(h.center.status().state, 'RECONNECTING');
    await waitFor(() => h.center.status().state === 'READY');
    assert.equal(h.getSessions(), 1);
    const first = h.getCurrent();
    first.emitHeartBeat();
    await waitFor(() => h.getAborts().length >= 1 && h.center.status().state === 'RECONNECTING');
    await waitFor(() => h.center.status().state === 'READY');
    assert.equal(h.getSessions(), 2);
  } finally {
    h.center.stop();
  }
}

async function testFactoryFailureIsSticky() {
  const h = makeHarness({ failFactory: true });
  try {
    await h.center.start();
    assert.equal(h.center.status().state, 'FACTORY_FAILED');
    assert.equal(h.getFactoryCalls(), 1);
    let error = null;
    try {
      await h.center.show({ title: 'T', text: 'X', bannerTitle: 'T', bannerText: 'X' });
    } catch (e) {
      error = e;
    }
    assert(error);
    assert.equal(error.code, 'FACTORY_INIT_FAILED');
    await wait(60);
    assert.equal(h.getFactoryCalls(), 1);
    assert.equal(h.center.status().state, 'FACTORY_FAILED');
  } finally {
    h.center.stop();
  }
}

async function testTimeoutRecovery() {
  const h = makeHarness({ noResourceReply: true, requestTimeoutMs: 25 });
  try {
    await h.center.start();
    let error = null;
    try {
      await h.center.show({ title: 'T', text: 'X', bannerTitle: 'T', bannerText: 'X' });
    } catch (e) {
      error = e;
    }
    assert(error);
    assert.equal(error.code, 'TIMEOUT');
    assert(h.getAborts().length >= 1);
    assert.equal(h.center.status().state, 'RECONNECTING');
  } finally {
    h.center.stop();
  }
}

(async () => {
  await testLifecycleAndCommands();
  await testIconFallbackAndSessionDestroy();
  await testProviderUnavailableAndHeartbeatFailure();
  await testFactoryFailureIsSticky();
  await testTimeoutRecovery();
  console.log('Notification Center session, response IDs, heartbeat, recovery and sticky factory failure PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
