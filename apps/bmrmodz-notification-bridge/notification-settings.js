'use strict';
const net = require('net');
const { APP_IDS, NOTIFYING_APPS } = require('./installed-apps');

// Central per-application notification settings live in Background Tool.
// Value 0 means Disabled; 1..5 is the display duration in seconds.
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 2000;
const MAX_REPLY_BYTES = 65536;
const TARGETS = Object.freeze(['kombi', 'hud']);
const VALUES = Object.freeze([0, 1, 2, 3, 4, 5]);
const OPTION_LABELS = Object.freeze(['Disabled', '1 sec', '2 sec', '3 sec', '4 sec', '5 sec']);

function emptyApps() {
  const apps = {};
  for (const id of APP_IDS) apps[id] = { kombi: 0, hud: 0 };
  return apps;
}

function checking() {
  return { status: 'checking', apps: emptyApps() };
}

function unavailable() {
  return { status: 'unavailable', apps: emptyApps() };
}

function validValue(value) {
  return Number.isInteger(value) && value >= 0 && value <= 5;
}

function parseSettings(reply) {
  if (!reply || typeof reply !== 'object' || reply.ok !== true || reply.api !== 1) return null;
  if (!reply.settings || typeof reply.settings !== 'object' || Array.isArray(reply.settings)) return null;
  const source = reply.settings.apps;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const apps = emptyApps();
  for (const id of APP_IDS) {
    const row = source[id];
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
    for (const target of TARGETS) {
      if (!validValue(row[target])) return null;
      apps[id][target] = row[target];
    }
  }
  return { status: 'available', apps: apps };
}

function parseSettingsReply(reply) {
  const parsed = parseSettings(reply);
  return parsed || unavailable();
}

function request(payload, options) {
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
    socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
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

async function read(options) {
  try {
    const reply = await request({ api: 1, op: 'notificationSettings' }, options);
    return parseSettingsReply(reply);
  } catch (error) {
    return unavailable();
  }
}

async function set(app, target, value, options) {
  if (APP_IDS.indexOf(app) < 0 || TARGETS.indexOf(target) < 0 || !validValue(value)) return null;
  try {
    const reply = await request({ api: 1, op: 'setNotificationSetting', app: app, target: target, value: value }, options);
    return parseSettings(reply);
  } catch (error) {
    return null;
  }
}

function valueFor(state, app, target) {
  if (!state || state.status !== 'available' || !state.apps || !state.apps[app]) return null;
  const value = state.apps[app][target];
  return validValue(value) ? value : null;
}

function withValue(state, app, target, value) {
  if (!state || state.status !== 'available' || APP_IDS.indexOf(app) < 0 || TARGETS.indexOf(target) < 0 || !validValue(value)) return state;
  const apps = {};
  for (const id of APP_IDS) apps[id] = { kombi: state.apps[id].kombi, hud: state.apps[id].hud };
  apps[app][target] = value;
  return { status: 'available', apps: apps };
}

module.exports = {
  SOCKET,
  TIMEOUT_MS,
  TARGETS,
  VALUES,
  OPTION_LABELS,
  NOTIFYING_APPS,
  emptyApps,
  checking,
  unavailable,
  parseSettings,
  parseSettingsReply,
  request,
  read,
  set,
  valueFor,
  withValue
};
