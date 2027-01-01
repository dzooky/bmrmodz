'use strict';
const net = require('net');

// Vehicle equipment comes only from the centralized Background Tool API.
// NC never reads Car Equipment directly and never parses raw VO codes.
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 3000;
const RELOAD_TIMEOUT_MS = 22000;
const MAX_REPLY_BYTES = 65536;

function errorText(value, fallback) {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

function errorResult(error) {
  return {
    status: 'error',
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: null,
    cached: null,
    error: errorText(error, 'Vehicle equipment unavailable')
  };
}

function unavailableResult(error) {
  return {
    status: 'unavailable',
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: null,
    cached: null,
    error: errorText(error, 'Vehicle equipment unavailable')
  };
}

function parseEquipmentReply(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    return errorResult('Background Tool unavailable');
  }
  if (reply.ok !== true || reply.api !== 1) {
    return errorResult(reply.error || 'Background Tool equipment unavailable');
  }
  if (reply.status !== 'available' && reply.status !== 'unavailable' && reply.status !== 'error') {
    return errorResult('Invalid Background Tool equipment reply');
  }
  const lastSuccessAt = typeof reply.lastSuccessAt === 'string' && reply.lastSuccessAt
    ? reply.lastSuccessAt : null;
  const cached = typeof reply.cached === 'boolean' ? reply.cached : null;
  const error = typeof reply.error === 'string' && reply.error ? reply.error : null;
  if (reply.status === 'available') {
    if (typeof reply.kombiAvailable !== 'boolean' || typeof reply.hudAvailable !== 'boolean') {
      return errorResult('Invalid Background Tool equipment reply');
    }
    return {
      status: 'available',
      kombiAvailable: reply.kombiAvailable,
      hudAvailable: reply.hudAvailable,
      lastSuccessAt: lastSuccessAt,
      cached: cached,
      error: error
    };
  }
  return {
    status: reply.status,
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: lastSuccessAt,
    cached: cached,
    error: error
  };
}

function parseReloadReply(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
    return { ok: false, fresh: false, available: false, error: 'Background Tool unavailable' };
  }
  if (reply.ok !== true) {
    return {
      ok: false, fresh: false, available: false,
      error: errorText(reply.error, 'Background Tool reload failed')
    };
  }
  if (typeof reply.fresh !== 'boolean' || typeof reply.available !== 'boolean') {
    return { ok: false, fresh: false, available: false, error: 'Invalid Background Tool reload reply' };
  }
  const fresh = reply.fresh === true && reply.available === true;
  return {
    ok: true,
    fresh: fresh,
    available: fresh,
    error: fresh ? null : errorText(reply.error, 'Reload failed')
  };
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
    socket.on('connect', () => {
      try { socket.write(JSON.stringify(payload) + '\n'); }
      catch (error) { finish(null); }
    });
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
  const opts = options || {};
  try {
    const reply = await request({ api: 1, op: 'equipment' }, {
      socket: opts.socket,
      timeoutMs: opts.timeoutMs
    });
    if (!reply) return errorResult('Background Tool unavailable');
    return parseEquipmentReply(reply);
  } catch (error) {
    return errorResult(String(error && error.message || error));
  }
}

async function reload(options) {
  const opts = options || {};
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : RELOAD_TIMEOUT_MS;
  try {
    const reply = await request({ api: 1, op: 'reloadEquipment' }, {
      socket: opts.socket,
      timeoutMs: timeoutMs
    });
    if (!reply) return { ok: false, fresh: false, available: false, error: 'Background Tool unavailable' };
    return parseReloadReply(reply);
  } catch (error) {
    return { ok: false, fresh: false, available: false, error: String(error && error.message || error) };
  }
}

module.exports = {
  SOCKET,
  TIMEOUT_MS,
  RELOAD_TIMEOUT_MS,
  MAX_REPLY_BYTES,
  errorResult,
  unavailableResult,
  parseEquipmentReply,
  parseReloadReply,
  request,
  read,
  reload
};
