'use strict';
const fsDefault = require('fs');
const netDefault = require('net');
const path = require('path');
const protocol = require('./bridge-protocol');

const SOCKET_NAME = 'bmrmodz-notification-bridge.sock';
const DEFAULT_MAX_QUEUE = 8;
const DEFAULT_CLIENT_TIMEOUT_MS = 65000;
const SEEN_TTL_MS = 60000;
const MAX_SEEN = 256;
const MAX_NOTIFICATIONS = 256;

const RETRYABLE = {
  NOT_READY: true,
  PROVIDER_UNAVAILABLE: true,
  SESSION_LOST: true,
  BUSY: true,
  QUEUE_FULL: true,
  SHUTTING_DOWN: true,
  INVALID_REQUEST: false,
  UNSUPPORTED_OPTION: false,
  FACTORY_INIT_FAILED: false,
  QUEUE_EXPIRED: false,
  TIMEOUT: false,
  HMI_REJECTED: false,
  STALE_NOTIFICATION_ID: false,
  INTERNAL: false
};

function noop() {}

function makeError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function errorResponse(error) {
  const code = error && error.code ? String(error.code) : 'INTERNAL';
  return {
    ok: false,
    code: code,
    error: String(error && error.message || error || 'Internal error').slice(0, 240),
    retryable: RETRYABLE[code] === true
  };
}

function create(options) {
  const opts = options || {};
  const io = opts.fs || fsDefault;
  const network = opts.net || netDefault;
  const clock = opts.now || Date.now;
  const log = opts.log || { info: noop, warn: noop, error: noop };
  const center = opts.center;
  const socket = opts.socket || (opts.dataDir ? path.join(opts.dataDir, SOCKET_NAME) : null);
  const maxQueue = opts.maxQueue === undefined ? DEFAULT_MAX_QUEUE : opts.maxQueue;
  const clientTimeoutMs = opts.clientTimeoutMs === undefined ? DEFAULT_CLIENT_TIMEOUT_MS : opts.clientTimeoutMs;
  const version = opts.version || '0.1.1';
  const uid = opts.uid === undefined ? (typeof process.getuid === 'function' ? process.getuid() : -1) : opts.uid;

  if (!center) throw new Error('Notification Center client is required');
  if (!socket) throw new Error('Socket path is required');

  let server = null;
  let closing = false;
  let active = null;
  const queue = [];
  const clients = new Set();
  const notifications = new Map();
  const seen = new Map();
  const stats = { created: 0, failed: 0, rejected: 0, duplicates: 0, queueExpired: 0, reconnects: 0 };
  let lastClick = null;

  function pruneSeen() {
    const now = clock();
    for (const entry of seen) {
      if (entry[1].expiresAt <= now) seen.delete(entry[0]);
    }
    while (seen.size > MAX_SEEN) {
      const first = seen.keys().next();
      if (first.done) break;
      seen.delete(first.value);
    }
  }

  function rememberNotification(notificationId, mapping) {
    notifications.set(notificationId, mapping);
    while (notifications.size > MAX_NOTIFICATIONS) {
      const first = notifications.keys().next();
      if (first.done) break;
      notifications.delete(first.value);
    }
  }

  function findByResource(resourceId) {
    for (const entry of notifications) {
      if (entry[1].resourceId === resourceId) return entry[1];
    }
    return null;
  }

  function centerState() {
    if (typeof center.status === 'function') return center.status();
    if (typeof center.getStatus === 'function') return center.getStatus();
    return { state: 'UNKNOWN', sessionStarted: false, factoryFatal: false, lastError: '' };
  }

  function statusReply() {
    const cs = centerState();
    const state = cs.state || 'UNKNOWN';
    const activeId = active && active.req ? active.req.id : null;
    return Object.assign({}, cs, {
      ok: true,
      version: version,
      state: state,
      sessionStarted: !!cs.sessionStarted,
      queueDepth: queue.length,
      activeRequestId: activeId,
      counters: Object.assign({}, stats),
      lastClick: lastClick
    });
  }

  function settle(item, error, value) {
    if (!item || item.done) return;
    item.done = true;
    if (item.timer) {
      clearTimeout(item.timer);
      item.timer = null;
    }
    const index = queue.indexOf(item);
    if (index >= 0) queue.splice(index, 1);
    if (active === item) active = null;
    if (error) item.reject(error);
    else item.resolve(value);
  }

  function readyOrError() {
    const cs = centerState();
    if (cs.factoryFatal || cs.state === 'FACTORY_FAILED') {
      return {
        ok: false,
        code: 'FACTORY_INIT_FAILED',
        error: String(cs.lastError || 'UseCaseFactory initialization failed').slice(0, 240),
        retryable: false
      };
    }
    if (cs.state !== 'READY' || cs.sessionStarted === false) {
      return {
        ok: false,
        code: cs.state === 'INITIALIZING' || cs.state === 'RECONNECTING' ? 'NOT_READY' : 'PROVIDER_UNAVAILABLE',
        error: String(cs.lastError || ('Notification Center state: ' + String(cs.state || 'UNKNOWN'))).slice(0, 240),
        retryable: true
      };
    }
    return null;
  }

  async function execute(req) {
    if (req.op === 'status') return statusReply();
    const unavailable = readyOrError();
    if (unavailable) {
      stats.rejected++;
      return unavailable;
    }

    if (req.op === 'notify') {
      pruneSeen();
      const key = req.app + ':' + req.id;
      const prior = seen.get(key);
      if (prior) {
        stats.duplicates++;
        return Object.assign({}, prior.result, { status: 'duplicate', duplicate: true });
      }
      try {
        const created = await center.show({
          id: req.id,
          app: req.app,
          title: req.title,
          text: req.text,
          bannerTitle: req.bannerTitle,
          bannerText: req.bannerText,
          notificationType: '1',
          withBanner: true,
          deletable: req.deletable
        });
        if (!created || !created.notificationId) throw makeError('HMI_REJECTED', 'Notification Center returned no notificationId');
        const notificationId = String(created.notificationId);
        const resourceId = String(created.resourceId || '');
        const bannerId = String(created.bannerId || '');
        rememberNotification(notificationId, {
          app: req.app,
          requestId: req.id,
          title: req.title,
          text: req.text,
          notificationId: notificationId,
          resourceId: resourceId,
          bannerId: bannerId,
          createdAt: clock()
        });
        const result = {
          ok: true,
          status: 'created',
          id: req.id,
          notificationId: notificationId,
          resourceId: resourceId,
          bannerId: bannerId
        };
        seen.set(key, { expiresAt: clock() + SEEN_TTL_MS, result: result });
        stats.created++;
        return result;
      } catch (error) {
        stats.failed++;
        return errorResponse(error);
      }
    }

    if (req.op === 'update') {
      const mapping = notifications.get(req.notificationId);
      if (!mapping || mapping.app !== req.app) {
        stats.rejected++;
        return errorResponse(makeError('STALE_NOTIFICATION_ID', 'Unknown or stale notificationId'));
      }
      try {
        await center.update({
          notificationId: req.notificationId,
          title: req.title,
          text: req.text,
          resourceId: mapping.resourceId,
          bannerId: mapping.bannerId
        });
        mapping.title = req.title;
        mapping.text = req.text;
        return { ok: true, status: 'updated', id: req.id, notificationId: req.notificationId };
      } catch (error) {
        if (error && (error.code === 'STALE_NOTIFICATION_ID' || error.code === 'SESSION_LOST')) {
          notifications.delete(req.notificationId);
        }
        stats.failed++;
        return errorResponse(error);
      }
    }

    if (req.op === 'destroy') {
      const mapping = notifications.get(req.notificationId);
      if (!mapping || mapping.app !== req.app) {
        stats.rejected++;
        return errorResponse(makeError('STALE_NOTIFICATION_ID', 'Unknown or stale notificationId'));
      }
      try {
        await center.destroy(req.notificationId);
        notifications.delete(req.notificationId);
        return { ok: true, status: 'destroyed', id: req.id, notificationId: req.notificationId };
      } catch (error) {
        if (error && (error.code === 'STALE_NOTIFICATION_ID' || error.code === 'SESSION_LOST')) {
          notifications.delete(req.notificationId);
        }
        stats.failed++;
        return errorResponse(error);
      }
    }

    stats.rejected++;
    return errorResponse(makeError('INVALID_REQUEST', 'Unsupported operation'));
  }

  function drain() {
    if (active || closing) return;
    while (queue.length) {
      const item = queue.shift();
      if (item.done) continue;
      if (clock() >= item.expiresAt) {
        stats.queueExpired++;
        settle(item, makeError('QUEUE_EXPIRED', 'Request expired in queue'));
        continue;
      }
      active = item;
      if (item.timer) {
        clearTimeout(item.timer);
        item.timer = null;
      }
      Promise.resolve()
        .then(() => execute(item.req))
        .then(
          result => { settle(item, null, result); drain(); },
          error => { settle(item, null, errorResponse(error)); drain(); }
        );
      return;
    }
  }

  function enqueue(req) {
    return new Promise((resolve, reject) => {
      if (closing) return reject(makeError('SHUTTING_DOWN', 'Notification Bridge is shutting down'));
      if (queue.length >= maxQueue) return reject(makeError('QUEUE_FULL', 'Bridge queue is full'));
      const item = {
        req: req,
        resolve: resolve,
        reject: reject,
        done: false,
        expiresAt: clock() + (req.ttlMs || protocol.DEFAULT_TTL_MS),
        timer: null
      };
      item.timer = setTimeout(() => {
        if (item.done || active === item) return;
        stats.queueExpired++;
        settle(item, makeError('QUEUE_EXPIRED', 'Request expired in queue'));
      }, Math.max(1, item.expiresAt - clock()));
      queue.push(item);
      drain();
    });
  }

  function handle(req) {
    if (req.op === 'status') return Promise.resolve(statusReply());
    return enqueue(req);
  }

  function send(client, value) {
    if (!client || client.destroyed || !client.writable) return;
    try { client.end(JSON.stringify(value) + '\n'); } catch (error) { try { client.destroy(); } catch (e) {} }
  }

  function onConnection(client) {
    clients.add(client);
    client.setEncoding('utf8');
    client.setTimeout(clientTimeoutMs, () => client.destroy());
    let buffer = '';
    let handled = false;
    client.on('error', noop);
    client.on('close', () => clients.delete(client));
    client.on('data', chunk => {
      if (handled) return;
      buffer += chunk;
      if (buffer.length > protocol.MAX_REQUEST_BYTES) {
        handled = true;
        stats.rejected++;
        send(client, errorResponse(makeError('INVALID_REQUEST', 'Request too large')));
        return;
      }
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      handled = true;
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      const parsed = protocol.parseLine(line);
      if (!parsed.ok) {
        stats.rejected++;
        send(client, { ok: false, code: parsed.code, error: parsed.error, retryable: false });
        return;
      }
      handle(parsed.request).then(
        result => send(client, result),
        error => { stats.rejected++; send(client, errorResponse(error)); }
      );
    });
  }

  function start() {
    if (server) throw makeError('INVALID_STATE', 'Bridge server already started');
    if (closing) throw makeError('SHUTTING_DOWN', 'Bridge server is closed');
    const dir = path.dirname(socket);
    const stat = io.statSync(dir);
    if (!stat.isDirectory() || (stat.mode & 0o007) !== 0) throw makeError('UNSAFE_DATA_DIR', 'Unsafe app data directory');
    try {
      const prior = io.lstatSync(socket);
      if (!prior.isSocket() || prior.uid !== uid || prior.isSymbolicLink && prior.isSymbolicLink()) {
        throw makeError('UNSAFE_SOCKET', 'Unsafe existing bridge socket');
      }
      io.unlinkSync(socket);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    // Keep our write side open when a client half-closes after sending its request,
    // so asynchronous notify/update/destroy replies can still be delivered.
    server = network.createServer({ allowHalfOpen: true }, onConnection);
    server.on('error', error => {
      try { log.warn('notification-bridge: socket server error: ' + String(error && error.message || error)); } catch (e) {}
    });
    server.listen(socket, () => {
      try { io.chmodSync(socket, 0o600); } catch (error) {
        try { log.warn('notification-bridge: socket chmod failed: ' + String(error && error.message || error)); } catch (e) {}
      }
      try { log.info('notification-bridge: listening on ' + socket); } catch (e) {}
    });
    return server;
  }

  function close() {
    closing = true;
    const error = makeError('SHUTTING_DOWN', 'Notification Bridge is shutting down');
    for (const item of queue.slice()) settle(item, error);
    queue.length = 0;
    if (active) settle(active, error);
    const finish = () => {
      try { io.unlinkSync(socket); } catch (e) {}
    };
    if (!server) {
      finish();
      return Promise.resolve();
    }
    const current = server;
    server = null;
    return new Promise(resolve => {
      let done = false;
      const doneOnce = () => {
        if (done) return;
        done = true;
        finish();
        resolve();
      };
      try {
        current.close(doneOnce);
      } catch (e) {
        doneOnce();
        return;
      }
      // Give pending request rejections a chance to write SHUTTING_DOWN,
      // then tear down any client that keeps the server open.
      const timer = setTimeout(() => {
        for (const client of Array.from(clients)) {
          try { client.destroy(); } catch (e) {}
        }
        clients.clear();
      }, 250);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
  }

  function onCenterClick(event) {
    if (!event) return;
    let mapping = null;
    if (event.notificationId) mapping = notifications.get(event.notificationId) || null;
    else if (event.resourceId) mapping = findByResource(event.resourceId);
    lastClick = {
      at: new Date(clock()).toISOString(),
      notificationId: event.notificationId || null,
      resourceId: event.resourceId || null,
      app: mapping ? mapping.app : null,
      requestId: mapping ? mapping.requestId : null,
      known: !!mapping
    };
    try { log.info('notification-bridge: click ' + JSON.stringify(lastClick)); } catch (e) {}
  }

  function onCenterDeleted(event) {
    if (!event) return;
    if (event.notificationId) notifications.delete(event.notificationId);
    if (event.resourceId) {
      const mapping = findByResource(event.resourceId);
      if (mapping) notifications.delete(mapping.notificationId);
    }
  }

  function onCenterState(info) {
    if (!info) return;
    if (info.state === 'RECONNECTING' || info.state === 'FACTORY_FAILED' || info.state === 'STOPPED') {
      notifications.clear();
      seen.clear();
    }
    if (info.state === 'RECONNECTING') stats.reconnects++;
  }

  if (typeof center.on === 'function') {
    center.on('click', onCenterClick);
    center.on('deleted', onCenterDeleted);
    center.on('state', onCenterState);
  }

  return {
    start: start,
    close: close,
    handle: handle,
    status: statusReply,
    socket: socket
  };
}

module.exports = {
  create,
  SOCKET_NAME,
  DEFAULT_MAX_QUEUE,
  DEFAULT_CLIENT_TIMEOUT_MS,
  RETRYABLE
};
