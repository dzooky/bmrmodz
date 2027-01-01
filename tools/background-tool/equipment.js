'use strict';

// Central vehicle equipment detection for BMRMODZ applications.
// Background Tool consumes the existing read-only Car Equipment VO source,
// normalizes the equipment state and remains the single API for apps/NC.
const net = require('net');

const DEFAULT_SOCKET = '/run/bmrmodz-car-equipment/ctl.sock';
const TIMEOUT_MS = 1500;
const RELOAD_TIMEOUT_MS = 15000;
const CODES = Object.freeze(['6WB', '6U3', '610']);
const MAX_REPLY_BYTES = 65536;
const reloads = new Map();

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

function unavailableResult(error) {
  return {
    status: 'unavailable',
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: null,
    cached: null,
    source: 'vehicle_order',
    error: error || 'Vehicle order unavailable'
  };
}

function errorResult(error) {
  return {
    status: 'error',
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: null,
    cached: null,
    source: null,
    error: error || 'Vehicle equipment source unavailable'
  };
}

function normalizeReply(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || reply.ok !== true ||
      !reply.results || typeof reply.results !== 'object' || Array.isArray(reply.results)) {
    return { result: errorResult('Invalid vehicle equipment reply'), valid: false };
  }
  const results = reply.results;
  const lastSuccessAt = typeof reply.updatedAt === 'string' && reply.updatedAt ? reply.updatedAt : null;
  const cached = typeof reply.cached === 'boolean' ? reply.cached : null;
  const error = typeof reply.error === 'string' && reply.error ? reply.error : null;
  const confirmed = CODES.every(code => typeof results[code] === 'boolean');
  if (confirmed) {
    return {
      valid: true,
      result: {
        status: 'available',
        kombiAvailable: results['6WB'] === true || results['6U3'] === true,
        hudAvailable: results['610'] === true,
        lastSuccessAt: lastSuccessAt,
        cached: cached,
        source: 'vehicle_order',
        error: error
      }
    };
  }
  const waiting = CODES.some(code => results[code] === 'waiting');
  if (waiting || error) {
    return { valid: false, result: unavailableResult(error || 'Vehicle order not available') };
  }
  return { valid: false, result: errorResult('Invalid vehicle equipment results') };
}

async function read(options) {
  const opts = options || {};
  const socket = opts.socket || DEFAULT_SOCKET;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
  const reply = await request(socket, { op: 'check', codes: CODES.slice() }, timeoutMs);
  if (!reply) return errorResult('Car Equipment unavailable');
  return normalizeReply(reply).result;
}

function normalizeReloadReply(reply) {
  if (!reply) return { fresh: false, available: false, error: 'Car Equipment unavailable' };
  if (typeof reply !== 'object' || Array.isArray(reply)) {
    return { fresh: false, available: false, error: 'Invalid Car Equipment reload reply' };
  }
  const fresh = reply.ok === true && reply.fresh === true && reply.available === true && reply.cached !== true;
  if (fresh) return { fresh: true, available: true, error: null };
  const error = typeof reply.error === 'string' && reply.error
    ? reply.error
    : reply.ok !== true
      ? 'Car Equipment reload failed'
      : reply.available !== true ? 'Vehicle order unavailable' : 'Vehicle order not refreshed';
  return { fresh: false, available: false, error: error };
}

function reload(options) {
  const opts = options || {};
  const socket = opts.socket || DEFAULT_SOCKET;
  if (reloads.has(socket)) return reloads.get(socket);
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : RELOAD_TIMEOUT_MS;
  const operation = request(socket, { op: 'reload' }, timeoutMs).then(normalizeReloadReply);
  let tracked = null;
  tracked = operation.then(
    result => {
      if (reloads.get(socket) === tracked) reloads.delete(socket);
      return result;
    },
    error => {
      if (reloads.get(socket) === tracked) reloads.delete(socket);
      throw error;
    }
  );
  reloads.set(socket, tracked);
  return tracked;
}

module.exports = {
  CODES: CODES,
  DEFAULT_SOCKET: DEFAULT_SOCKET,
  TIMEOUT_MS: TIMEOUT_MS,
  RELOAD_TIMEOUT_MS: RELOAD_TIMEOUT_MS,
  normalizeReply: normalizeReply,
  normalizeReloadReply: normalizeReloadReply,
  read: read,
  reload: reload
};
