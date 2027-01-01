'use strict';
const net = require('net');

// Applications shown in the SOFTWARE section of Notification Center.
// The detection itself belongs to Background Tool; this is only the UI allowlist.
const NOTIFYING_APPS = Object.freeze([
  { id: 'osa', label: 'Oil Service Assistant' },
  { id: 'dpf', label: 'DPF Status' },
  { id: 'app-update-manager', label: 'App Update Manager' },
  { id: 'mgu-directory', label: 'Repo Explorer' }
]);
const APP_IDS = Object.freeze(NOTIFYING_APPS.map(app => app.id));
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 2000;
const MAX_REPLY_BYTES = 65536;

function unknownApps() {
  const apps = {};
  APP_IDS.forEach(id => { apps[id] = 'unknown'; });
  return apps;
}

function unavailable() {
  return { status: 'unavailable', source: 'unavailable', apps: unknownApps() };
}

function normalizeInstalledApps(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return unavailable();
  if (value.status !== 'available' && value.status !== 'unavailable') return unavailable();
  if (value.source !== 'oap-registry' && value.source !== 'installed-packages' && value.source !== 'unavailable') return unavailable();
  if (value.status === 'available' && value.source === 'unavailable') return unavailable();
  if (!value.apps || typeof value.apps !== 'object' || Array.isArray(value.apps)) return unavailable();
  const status = value.status === 'available' ? 'available' : 'unavailable';
  const result = { status: status, source: value.source, apps: unknownApps() };
  for (const id of APP_IDS) {
    const state = value.apps[id];
    if (state === 'installed') result.apps[id] = 'installed';
    else if (state === 'missing' && status === 'available') result.apps[id] = 'missing';
    else result.apps[id] = 'unknown';
  }
  return result;
}

function parseStatusReply(reply) {
  if (!reply || typeof reply !== 'object' || reply.ok !== true || reply.api !== 1) return unavailable();
  return normalizeInstalledApps(reply.installedApps);
}

function queryStatus(options) {
  const opts = options || {};
  const socketPath = opts.socket || SOCKET;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
  return new Promise(resolve => {
    let done = false;
    let buffer = '';
    let socket;
    const finish = value => {
      if (done) return;
      done = true;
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
    socket.on('connect', () => socket.write(JSON.stringify({ api: 1, op: 'status' }) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_REPLY_BYTES) {
        finish(null);
        return;
      }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        finish(JSON.parse(buffer.slice(0, newline)));
      } catch (error) {
        finish(null);
      }
    });
    socket.on('end', () => finish(null));
    socket.on('close', () => finish(null));
    socket.on('error', () => finish(null));
  });
}

async function read(options) {
  try {
    return parseStatusReply(await queryStatus(options));
  } catch (error) {
    return unavailable();
  }
}

module.exports = {
  NOTIFYING_APPS,
  APP_IDS,
  SOCKET,
  TIMEOUT_MS,
  unknownApps,
  unavailable,
  normalizeInstalledApps,
  parseStatusReply,
  queryStatus,
  read
};
