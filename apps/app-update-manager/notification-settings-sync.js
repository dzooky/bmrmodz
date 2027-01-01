'use strict';

// Synchronizes the single application Notifications setting with the central
// Background Tool per-application KOMBI/HUD notification settings.
const fs = require('fs');
const net = require('net');
const path = require('path');

const SETTING_KEY = 'notifications';
const DEFAULT_DURATION_SECONDS = 3;
const DEFAULT_SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 1500;
const MAX_REPLY_BYTES = 65536;
const SYNC_INTERVAL_MS = 5000;
const PENDING_FILE = 'notification-settings-sync.json';
const AVAILABILITY_KEYS = ['cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable'];

function request(socketPath, payload, timeoutMs) {
  return new Promise(resolve => {
    let settled = false;
    let buffer = '';
    let socket = null;
    const finish = value => {
      if (settled) return;
      settled = true;
      try { if (socket) socket.destroy(); } catch (error) { /* ignored */ }
      resolve(value);
    };
    try {
      socket = net.createConnection(socketPath);
    } catch (error) {
      finish(null);
      return;
    }
    socket.setTimeout(timeoutMs, () => finish(null));
    socket.on('connect', () => {
      try { socket.write(JSON.stringify(payload) + '\n'); }
      catch (error) { finish(null); }
    });
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_REPLY_BYTES) {
        finish(null);
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try { finish(JSON.parse(buffer.slice(0, newline))); }
      catch (error) { finish(null); }
    });
    socket.on('end', () => finish(null));
    socket.on('close', () => finish(null));
    socket.on('error', () => finish(null));
  });
}

function validRow(row) {
  return !!(row && typeof row === 'object' && !Array.isArray(row) &&
    Number.isInteger(row.kombi) && row.kombi >= 0 && row.kombi <= 5 &&
    Number.isInteger(row.hud) && row.hud >= 0 && row.hud <= 5);
}

function create(options) {
  const opts = options || {};
  const app = opts.app;
  const settings = opts.settings;
  if (typeof app !== 'string' || !app) throw Error('Notification settings app id required');
  if (!settings || typeof settings.get !== 'function' || typeof settings.set !== 'function') {
    throw Error('Notification settings source required');
  }
  const log = opts.log || { info() {}, warn() {} };
  const socketPath = opts.socket || DEFAULT_SOCKET;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
  const intervalMs = Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? opts.intervalMs : SYNC_INTERVAL_MS;
  const dataDir = typeof opts.dataDir === 'string' && opts.dataDir ? opts.dataDir : null;
  const pendingFile = dataDir ? path.join(dataDir, PENDING_FILE) : null;
  const getEquipment = typeof opts.getEquipment === 'function'
    ? opts.getEquipment
    : () => ({ cluster: false, hud: false });

  let applyingRemote = false;
  let userBusy = false;
  let pendingLocalValue = null;
  let pendingOff = false;
  let confirmed = false;
  let stopped = false;
  let syncing = null;
  let timer = null;
  let syncTimer = null;
  let lastEffective = null;

  if (pendingFile) {
    try {
      const saved = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
      if (saved && saved.pendingOff === true) pendingOff = true;
    } catch (error) { /* no pending synchronization */ }
  }

  function equipment() {
    const value = getEquipment() || {};
    return { cluster: value.cluster === true, hud: value.hud === true };
  }

  function deriveEnabled(row, available) {
    if (!row) return false;
    return !!((available.cluster && row.kombi > 0) || (available.hud && row.hud > 0));
  }

  function setLocal(value) {
    const next = value === true;
    if (settings.get(SETTING_KEY) === next) return false;
    applyingRemote = true;
    try { settings.set(SETTING_KEY, next); }
    finally { applyingRemote = false; }
    return true;
  }

  function publishEffective() {
    const value = isEnabled();
    if (value === lastEffective) return;
    lastEffective = value;
    if (typeof opts.onEffectiveChange === 'function') {
      try { opts.onEffectiveChange(value); }
      catch (error) { log.warn('Notification settings effective state: ' + String(error && error.message || error)); }
    }
  }

  function savePending(flag) {
    pendingOff = flag === true;
    if (!pendingFile) return;
    try {
      if (pendingOff) {
        fs.writeFileSync(pendingFile, JSON.stringify({ pendingOff: true }), { mode: 0o600 });
      } else {
        try { fs.unlinkSync(pendingFile); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    } catch (error) {
      log.warn('Notification settings pending state: ' + String(error && error.message || error));
    }
  }

  async function readCentral() {
    const reply = await request(socketPath, { api: 1, op: 'notificationSettings' }, timeoutMs);
    if (!reply || reply.ok !== true || reply.api !== 1 || !reply.settings ||
        !reply.settings.apps || !reply.settings.apps[app]) return null;
    const row = reply.settings.apps[app];
    return validRow(row) ? { kombi: row.kombi, hud: row.hud } : null;
  }

  async function setTarget(target, value) {
    const reply = await request(socketPath, {
      api: 1, op: 'setNotificationSetting', app: app, target: target, value: value
    }, timeoutMs);
    return !!(reply && reply.ok === true);
  }

  async function disableCentral() {
    const kombi = await setTarget('kombi', 0);
    const hud = await setTarget('hud', 0);
    return kombi && hud;
  }

  async function flushPendingOff() {
    if (!pendingOff) return true;
    const ok = await disableCentral();
    if (ok) savePending(false);
    return ok;
  }

  async function syncNow() {
    if (stopped) return { ok: false, stopped: true };
    if (userBusy) return { ok: false, busy: true };
    if (syncing) return syncing;
    syncing = (async () => {
      try {
        if (pendingOff) {
          const disabled = await flushPendingOff();
          if (!disabled) {
            confirmed = true;
            setLocal(false);
            publishEffective();
            return { ok: false, pendingOff: true };
          }
        }
        const row = await readCentral();
        if (!row) {
          // Central state is unavailable: fail safe, never leave a stale ON state.
          confirmed = false;
          setLocal(false);
          publishEffective();
          return { ok: false, unavailable: true };
        }
        const available = equipment();
        const enabled = deriveEnabled(row, available);
        confirmed = true;
        setLocal(enabled);
        publishEffective();
        return { ok: true, row: row, enabled: enabled };
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  async function applyUserChange(value) {
    if (userBusy) {
      pendingLocalValue = value === true;
      return;
    }
    userBusy = true;
    try {
      if (value !== true) {
        confirmed = true;
        setLocal(false);
        savePending(true);
        const ok = await flushPendingOff();
        if (!ok) log.warn('Notification settings OFF not yet synchronized with Background Tool');
        return;
      }
      if (pendingOff) savePending(false);
      const available = equipment();
      const targets = [];
      if (available.cluster) targets.push('kombi');
      if (available.hud) targets.push('hud');
      if (!targets.length) {
        log.warn('Notification setting ON ignored: no available KOMBI or HUD destination');
        confirmed = true;
        setLocal(false);
        return;
      }
      let allOk = true;
      for (const target of targets) {
        const ok = await setTarget(target, DEFAULT_DURATION_SECONDS);
        if (!ok) allOk = false;
      }
      if (!allOk) log.warn('Notification settings ON partially synchronized with Background Tool');
      const row = await readCentral();
      if (row) {
        confirmed = true;
        setLocal(deriveEnabled(row, equipment()));
      } else if (allOk) {
        confirmed = true;
        setLocal(true);
      } else {
        confirmed = false;
        setLocal(false);
      }
    } finally {
      publishEffective();
      userBusy = false;
      const queued = pendingLocalValue;
      pendingLocalValue = null;
      if (queued !== null) {
        Promise.resolve().then(() => applyUserChange(queued)).catch(error =>
          log.warn('Notification settings sync: ' + String(error && error.message || error)));
      }
    }
  }

  function schedule(delayMs) {
    if (stopped) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncNow().catch(error => log.warn('Notification settings sync: ' + String(error && error.message || error)));
    }, delayMs === undefined ? 50 : delayMs);
    if (typeof syncTimer.unref === 'function') syncTimer.unref();
  }

  if (typeof settings.onChange === 'function') {
    settings.onChange((key, value) => {
      if (stopped) return;
      if (key === SETTING_KEY) {
        if (applyingRemote) return;
        if (userBusy) {
          pendingLocalValue = value === true;
          return;
        }
        applyUserChange(value).catch(error =>
          log.warn('Notification settings change: ' + String(error && error.message || error)));
        return;
      }
      if (AVAILABILITY_KEYS.indexOf(key) >= 0) schedule();
    });
  }

  function start() {
    stopped = false;
    if (!timer) {
      timer = setInterval(() => {
        syncNow().catch(error => log.warn('Notification settings sync: ' + String(error && error.message || error)));
      }, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
    }
    return syncNow();
  }

  function stop() {
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  }

  function isEnabled() {
    return !pendingOff && settings.get(SETTING_KEY) === true;
  }

  return {
    syncNow: syncNow,
    start: start,
    stop: stop,
    isEnabled: isEnabled,
    applyUserChange: applyUserChange,
    equipment: equipment,
    app: app
  };
}

module.exports = {
  create: create,
  SETTING_KEY: SETTING_KEY,
  DEFAULT_DURATION_SECONDS: DEFAULT_DURATION_SECONDS,
  DEFAULT_SOCKET: DEFAULT_SOCKET,
  SYNC_INTERVAL_MS: SYNC_INTERVAL_MS,
  PENDING_FILE: PENDING_FILE
};
