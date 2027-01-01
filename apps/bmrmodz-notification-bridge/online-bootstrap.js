'use strict';
const fs = require('fs');
const path = require('path');
const notificationCenter = require('./notification-center');
const bridgeServer = require('./bridge-server');

const DEFAULT_ICON_NAME = 'bmrmodz-notification-bridge_icon.png';
const SOCKET_NAME = bridgeServer.SOCKET_NAME;

function noop() {}

function safeStep(log, name, promise) {
  return Promise.resolve()
    .then(() => promise)
    .catch(error => {
      try { log.warn('notification-bridge: ' + name + ' failed: ' + String(error && error.message || error)); } catch (e) {}
      return null;
    });
}

function mapInfoEntry(app, log) {
  try {
    if (!app || !app.rhmiApplication || typeof app.rhmiApplication.mapEntryState !== 'function') return;
    const specPath = path.join(__dirname, 'kit', 'app-spec.json');
    const appPath = path.join(__dirname, '..', '..', 'rhmiData', 'application.json');
    const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
    const stateId = spec && spec.stateIds && spec.stateIds.INFO;
    if (!stateId) return;
    const appDescription = JSON.parse(fs.readFileSync(appPath, 'utf8'));
    const entryPoints = appDescription && appDescription.application && appDescription.application.entryPoints || [];
    for (const entry of entryPoints) {
      if (entry && entry.uuid) {
        Promise.resolve()
          .then(() => app.rhmiApplication.mapEntryState(entry.uuid, stateId))
          .catch(error => { try { log.warn('notification-bridge: map INFO entry failed: ' + String(error && error.message || error)); } catch (e) {} });
      }
    }
  } catch (error) {
    try { log.warn('notification-bridge: INFO entry mapping skipped: ' + String(error && error.message || error)); } catch (e) {}
  }
}

function create(options) {
  const opts = options || {};
  const externalLifecycle = opts.externalLifecycle === true;
  if (externalLifecycle && !opts.app) throw new Error('externalLifecycle requires an OnlineApp instance');
  let sdk = opts.sdk || null;
  if (!sdk && !opts.app) sdk = require('oap-sdk');
  const log = opts.log || (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function'
    ? sdk.logging.getSDKLogger()
    : { info: noop, warn: noop, error: noop });
  const app = opts.app || new sdk.OnlineApp();
  const dataDir = opts.dataDir || path.resolve(__dirname, '..', '..', 'data');
  const socket = opts.socket || path.join(dataDir, SOCKET_NAME);
  const iconName = opts.iconName || DEFAULT_ICON_NAME;
  const center = opts.center || (opts.createCenter
    ? opts.createCenter({ app: app, log: log, socket: socket, dataDir: dataDir, iconName: iconName })
    : notificationCenter.create({
        app: app,
        log: log,
        iconName: iconName,
        requestTimeoutMs: opts.requestTimeoutMs,
        reconnectBaseMs: opts.reconnectBaseMs,
        reconnectMaxMs: opts.reconnectMaxMs
      }));
  const server = opts.server || (opts.createServer
    ? opts.createServer({ socket: socket, center: center, log: log, dataDir: dataDir })
    : bridgeServer.create({
        socket: socket,
        center: center,
        log: log,
        maxQueue: opts.maxQueue,
        clientTimeoutMs: opts.clientTimeoutMs,
        version: opts.version
      }));
  const exit = typeof opts.exit === 'function' ? opts.exit : function () { process.exit(0); };

  let started = false;
  let shutdownPromise = null;

  function active() {
    return Promise.resolve()
      .then(() => (app && typeof app.registerActive === 'function' ? app.registerActive() : null))
      .catch(error => { try { log.warn('notification-bridge: registerActive failed: ' + String(error && error.message || error)); } catch (e) {} });
  }

  function shutdown(reason) {
    if (shutdownPromise) return shutdownPromise;
    try { log.info('notification-bridge: shutdown requested' + (reason ? ' (' + reason + ')' : '')); } catch (e) {}
    shutdownPromise = Promise.resolve()
      .then(() => (server && typeof server.close === 'function' ? server.close() : null))
      .catch(error => { try { log.warn('notification-bridge: server close failed: ' + String(error && error.message || error)); } catch (e) {} })
      .then(() => {
        try { if (center && typeof center.stop === 'function') center.stop(); } catch (error) {
          try { log.warn('notification-bridge: center stop failed: ' + String(error && error.message || error)); } catch (e) {}
        }
      })
      .then(() => {
        try {
          if (app && app.rhmiApplication && typeof app.rhmiApplication.shutdown === 'function') app.rhmiApplication.shutdown();
        } catch (error) {
          try { log.warn('notification-bridge: rhmi shutdown failed: ' + String(error && error.message || error)); } catch (e) {}
        }
      })
      .then(() => {
        if (externalLifecycle) return;
        const timer = setTimeout(exit, 200);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
    return shutdownPromise;
  }

  if (app && typeof app.on === 'function') {
    if (!externalLifecycle) app.on('appStatusProxyReady', active);
    app.on('shutdown', function () { shutdown('mainapp'); });
    app.on('error', function (error) {
      try { log.warn('notification-bridge: OnlineApp error: ' + String(error && error.message || error)); } catch (e) {}
    });
  }

  const api = {
    app: app,
    center: center,
    server: server,
    socket: socket,
    dataDir: dataDir,
    iconName: iconName,
    shutdown: shutdown,
    start: function () {
      if (started) return api;
      started = true;
      try {
        if (server && typeof server.start === 'function') server.start();
      } catch (error) {
        try { log.error('notification-bridge: socket server start failed: ' + String(error && error.message || error)); } catch (e) {}
        return api;
      }
      if (externalLifecycle) {
        if (socket && typeof process.on === 'function') {
          process.once('exit', function () {
            try { fs.unlinkSync(socket); } catch (e) {}
          });
        }
        if (center && typeof center.start === 'function') {
          Promise.resolve(center.start()).catch(error => {
            try { log.warn('notification-bridge: Notification Center start failed: ' + String(error && error.message || error)); } catch (e) {}
          });
        }
        return api;
      }
      Promise.resolve()
        .then(() => app.start())
        .then(() => {
          active();
          return safeStep(log, 'initialized', app.initialized ? app.initialized() : null);
        })
        .then(() => app.registerActive())
        .then(() => {
          mapInfoEntry(app, log);
          if (center && typeof center.start === 'function') {
            return Promise.resolve(center.start()).catch(error => {
              try { log.warn('notification-bridge: Notification Center start failed: ' + String(error && error.message || error)); } catch (e) {}
            });
          }
          return null;
        })
        .catch(error => {
          try { log.error('notification-bridge: OnlineApp start failed: ' + String(error && error.message || error)); } catch (e) {}
        });
      return api;
    }
  };
  return api;
}

function start(options) {
  const bridge = create(options);
  bridge.start();
  return bridge;
}

module.exports = {
  create,
  start,
  DEFAULT_ICON_NAME,
  SOCKET_NAME,
  mapInfoEntry
};
