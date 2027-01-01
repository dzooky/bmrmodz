'use strict';
const bootstrap = require('./online-bootstrap');

const ICON_NAME = 'bmrmodz-notification-bridge_icon.png';

function noop() {}

function create(options) {
  const opts = options || {};
  const startBridge = opts.startBridge || bootstrap.start;
  const iconName = opts.iconName || ICON_NAME;
  let bridge = null;
  let attempted = false;

  function logFor(context) {
    return (context && context.log) || opts.log || { info: noop, warn: noop, error: noop };
  }

  return {
    get bridge() { return bridge; },
    get started() { return attempted; },
    onlineAppReady(context) {
      if (attempted) return bridge;
      attempted = true;
      const appContext = context || {};
      const log = logFor(appContext);
      if (!appContext.app) {
        log.warn('notification-bridge: startup skipped (no OnlineApp)');
        return null;
      }
      try {
        bridge = startBridge({
          app: appContext.app,
          log: log,
          dataDir: appContext.dataDir,
          iconName: iconName,
          version: appContext.spec && appContext.spec.version,
          externalLifecycle: true
        });
      } catch (error) {
        bridge = null;
        log.error('notification-bridge: bridge start failed: ' + String(error && error.message || error));
      }
      return bridge;
    },
    shutdown(context) {
      const log = logFor(context);
      if (!bridge || typeof bridge.shutdown !== 'function') return Promise.resolve();
      try {
        return Promise.resolve(bridge.shutdown('mainapp')).catch(error => {
          log.warn('notification-bridge: shutdown failed: ' + String(error && error.message || error));
        });
      } catch (error) {
        log.warn('notification-bridge: shutdown failed: ' + String(error && error.message || error));
        return Promise.resolve();
      }
    }
  };
}

module.exports = { create, ICON_NAME };
