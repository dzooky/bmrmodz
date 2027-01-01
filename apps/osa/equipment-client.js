'use strict';
const net = require('net');

// Vehicle equipment availability is owned by Background Tool.
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 2000;
const MAX_REPLY_BYTES = 65536;

function errorResult(error) {
  return {
    status: 'error',
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: null,
    cached: null,
    source: null,
    error: error || 'Background Tool equipment unavailable'
  };
}

function request(payload, options) {
  const opts = options || {};
  const socketPath = opts.socket || SOCKET;
  const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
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

function normalizeReply(reply) {
  if (!reply || typeof reply !== 'object' || reply.ok !== true || reply.api !== 1 ||
      (reply.status !== 'available' && reply.status !== 'unavailable' && reply.status !== 'error')) {
    return errorResult('Invalid Background Tool equipment reply');
  }
  if (reply.status === 'available') {
    if (typeof reply.kombiAvailable !== 'boolean' || typeof reply.hudAvailable !== 'boolean') {
      return errorResult('Invalid Background Tool equipment values');
    }
    return {
      status: 'available',
      kombiAvailable: reply.kombiAvailable,
      hudAvailable: reply.hudAvailable,
      lastSuccessAt: typeof reply.lastSuccessAt === 'string' && reply.lastSuccessAt ? reply.lastSuccessAt : null,
      cached: typeof reply.cached === 'boolean' ? reply.cached : null,
      source: typeof reply.source === 'string' && reply.source ? reply.source : null,
      error: typeof reply.error === 'string' && reply.error ? reply.error : null
    };
  }
  return {
    status: reply.status,
    kombiAvailable: null,
    hudAvailable: null,
    lastSuccessAt: typeof reply.lastSuccessAt === 'string' && reply.lastSuccessAt ? reply.lastSuccessAt : null,
    cached: typeof reply.cached === 'boolean' ? reply.cached : null,
    source: typeof reply.source === 'string' && reply.source ? reply.source : null,
    error: typeof reply.error === 'string' && reply.error ? reply.error : (reply.status === 'error' ? 'Vehicle equipment unavailable' : 'Vehicle order unavailable')
  };
}

async function read(options) {
  try {
    const reply = await request({ api: 1, op: 'equipment' }, options);
    if (!reply) return errorResult('Background Tool equipment unavailable');
    return normalizeReply(reply);
  } catch (error) {
    return errorResult(String(error && error.message || error));
  }
}

module.exports = { SOCKET, TIMEOUT_MS, errorResult, normalizeReply, request, read };
