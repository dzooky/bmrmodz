'use strict';

// Client for the MGU Updater Unix socket (newline-delimited JSON).
// The updater never receives a secret from this client: Repo Explorer only uses
// the unprivileged operations (status, install and source-ensure), and
// source-ensure is authorised by the kernel's SO_PEERCRED on the socket.

const net = require('net');
const EventEmitter = require('events');

const DEFAULT_SOCKET = '/dev/shm/mgu-updater/updater.sock';
const DEFAULT_APP_ID = 'mgu-directory';
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_RECONNECT_MS = 2000;
const DEFAULT_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

function makeError(code, message, extra) {
  const error = new Error(message || code);
  error.code = code;
  if (extra) Object.assign(error, extra);
  return error;
}

function errorFromReply(msg, fallbackOp) {
  const code = typeof msg.code === 'string' && msg.code ? msg.code : 'updater_error';
  const message = typeof msg.error === 'string' && msg.error ? msg.error : 'updater request failed';
  return makeError(code, message, {
    op: typeof msg.op === 'string' && msg.op ? msg.op : (fallbackOp || null),
    rid: msg.rid === undefined ? null : msg.rid
  });
}

class UpdaterClient extends EventEmitter {
  constructor(options) {
    super();
    const opts = options || {};
    this.socketPath = opts.socketPath || DEFAULT_SOCKET;
    this.reconnectMs = opts.reconnectMs === undefined ? DEFAULT_RECONNECT_MS : opts.reconnectMs;
    this.defaultTimeoutMs = opts.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : opts.timeoutMs;
    this.maxBufferBytes = opts.maxBufferBytes || DEFAULT_MAX_BUFFER_BYTES;
    this.appId = opts.appId || DEFAULT_APP_ID;
    this.version = opts.version || '';
    this.sock = null;
    this.buffer = '';
    this.connected = false;
    this.closed = false;
    this.pending = new Map();
    this.nextId = 1;
    this.reconnectTimer = null;
    this.helloOptions = null;
    this.lastState = null;
  }

  get state() {
    return this.lastState;
  }

  connect() {
    if (this.closed) return this;
    if (this.sock) return this;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this._open();
    return this;
  }

  _open() {
    if (this.closed || this.sock) return;
    let socket;
    try {
      socket = net.createConnection(this.socketPath);
    } catch (error) {
      this._emitError(error);
      this._scheduleReconnect();
      return;
    }
    this.sock = socket;
    this.buffer = '';
    socket.setEncoding('utf8');

    socket.on('connect', () => {
      if (this.sock !== socket) return;
      this.connected = true;
      if (this.helloOptions) this._sendHello();
      this.emit('connect');
    });

    socket.on('data', chunk => {
      if (this.sock !== socket) return;
      this._onData(chunk);
    });

    socket.on('error', error => {
      if (this.sock !== socket) return;
      this._emitError(error);
    });

    socket.on('close', () => {
      if (this.sock !== socket) return;
      this.sock = null;
      this.connected = false;
      this.buffer = '';
      this._rejectPending(makeError('disconnected', 'updater connection closed'));
      this.emit('down');
      if (!this.closed) this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.closed || this.reconnectTimer || !(this.reconnectMs > 0)) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closed) this._open();
    }, this.reconnectMs);
    if (typeof this.reconnectTimer.unref === 'function') this.reconnectTimer.unref();
  }

  _emitError(error) {
    if (this.listenerCount('error') > 0) this.emit('error', error);
  }

  _write(payload) {
    if (!this.connected || !this.sock) return false;
    try {
      this.sock.write(JSON.stringify(payload) + '\n');
      return true;
    } catch (error) {
      this._emitError(error);
      return false;
    }
  }

  hello(options) {
    const opts = options || {};
    const payload = {};
    payload.id = opts.id === undefined ? this.appId : opts.id;
    const version = opts.version === undefined ? this.version : opts.version;
    if (version) payload.version = version;
    if (opts.language !== undefined) payload.language = opts.language;
    if (opts.progress !== undefined) payload.progress = opts.progress === true;
    this.helloOptions = payload;
    if (this.connected) this._sendHello();
    return this;
  }

  _sendHello() {
    if (!this.helloOptions) return;
    const payload = { op: 'hello' };
    for (const key of ['id', 'version', 'language', 'progress']) {
      if (this.helloOptions[key] !== undefined) payload[key] = this.helloOptions[key];
    }
    this._write(payload);
  }

  request(req, timeoutMs) {
    if (!req || typeof req !== 'object' || Array.isArray(req) || typeof req.op !== 'string' || !req.op) {
      return Promise.reject(makeError('invalid_request', 'request needs an op'));
    }
    if (Object.prototype.hasOwnProperty.call(req, 'secret')) {
      return Promise.reject(makeError('invalid_request', 'secret is not allowed'));
    }
    if (!this.connected || !this.sock) {
      return Promise.reject(makeError('disconnected', 'updater not connected'));
    }
    const payload = Object.assign({}, req);
    if (payload.rid === undefined || payload.rid === null) {
      payload.rid = 'mgd-' + this.nextId++;
    }
    const key = String(payload.rid);
    if (this.pending.has(key)) {
      return Promise.reject(makeError('duplicate_rid', 'duplicate request id'));
    }
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, timer: null, op: payload.op };
      const ms = timeoutMs === undefined ? this.defaultTimeoutMs : timeoutMs;
      if (ms > 0) {
        entry.timer = setTimeout(() => {
          if (this.pending.get(key) === entry) {
            this.pending.delete(key);
            reject(makeError('timeout', 'updater request timed out', { op: payload.op, rid: payload.rid }));
          }
        }, ms);
      }
      this.pending.set(key, entry);
      if (!this._write(payload)) {
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);
        reject(makeError('disconnected', 'updater not connected'));
      }
    });
  }

  status(timeoutMs) {
    return this.request({ op: 'status' }, timeoutMs).then(msg => {
      if (!msg || msg.type !== 'state') {
        throw makeError('invalid_response', 'updater status did not return state');
      }
      return msg;
    });
  }

  sourceEnsure(input, timeoutMs) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return Promise.reject(makeError('invalid_request', 'source-ensure needs an object'));
    }
    const type = input.type;
    const req = { op: 'source-ensure' };
    if (type === 'github') {
      if (typeof input.repo !== 'string' || !input.repo.trim()) {
        return Promise.reject(makeError('invalid_request', 'source-ensure github request needs a repo'));
      }
      req.type = 'github';
      req.repo = input.repo.trim();
      if (input.channel !== undefined && input.channel !== null) {
        if (typeof input.channel !== 'string') {
          return Promise.reject(makeError('invalid_request', 'source-ensure channel must be a string'));
        }
        const channel = input.channel.trim();
        if (channel) req.channel = channel;
      }
    } else if (type === 'https') {
      if (typeof input.url !== 'string' || !input.url.trim()) {
        return Promise.reject(makeError('invalid_request', 'source-ensure https request needs a url'));
      }
      req.type = 'https';
      req.url = input.url.trim();
    } else {
      return Promise.reject(makeError('invalid_request', 'source-ensure type must be github or https'));
    }
    return this.request(req, timeoutMs).then(msg => {
      if (!msg || msg.type !== 'source' || msg.op !== 'source-ensure' || msg.ok !== true ||
          !msg.source || typeof msg.source.id !== 'string' || !msg.source.id) {
        throw makeError('invalid_response', 'unexpected source-ensure response');
      }
      return msg;
    });
  }

  install(componentId, timeoutMs) {
    if (typeof componentId !== 'string' || !componentId) {
      return Promise.reject(makeError('invalid_request', 'install needs a component id'));
    }
    return this.request({ op: 'install', id: componentId }, timeoutMs).then(msg => {
      if (!msg || msg.type !== 'state') {
        throw makeError('invalid_response', 'install did not return state');
      }
      return msg;
    });
  }

  _onData(chunk) {
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, 'utf8') > this.maxBufferBytes) {
      this.buffer = '';
      this._emitError(makeError('buffer_overflow', 'updater reply too large'));
      const socket = this.sock;
      if (socket) {
        try {
          socket.destroy();
        } catch (error) {
          // The close event handles the connection state.
        }
      }
      return;
    }
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this._onLine(line);
    }
  }

  _onLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (error) {
      this.emit('malformed', { line: trimmed.slice(0, 200), error });
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      this.emit('malformed', { line: trimmed.slice(0, 200), error: makeError('malformed', 'message is not an object') });
      return;
    }
    this._handleMessage(msg);
  }

  _handleMessage(msg) {
    this.emit('message', msg);
    if (msg.type === 'state') {
      this.lastState = msg;
      this.emit('state', msg);
    } else if (msg.type === 'source') {
      this.emit('source', msg);
    } else if (msg.type === 'progress') {
      this.emit('progress', msg);
    } else if (msg.type === 'probe') {
      this.emit('probe', msg);
    }
    if (msg.type === 'error') {
      this.emit('reply-error', msg, msg.op, msg.rid);
    }
    if (msg.rid !== undefined && msg.rid !== null) {
      const key = String(msg.rid);
      const entry = this.pending.get(key);
      if (entry) {
        this.pending.delete(key);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.type === 'error') {
          entry.reject(errorFromReply(msg, entry.op));
        } else {
          entry.resolve(msg);
        }
      }
    }
  }

  _rejectPending(error) {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.pending.clear();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.sock;
    this.sock = null;
    this.connected = false;
    this.buffer = '';
    this._rejectPending(makeError('closed', 'updater client closed'));
    if (socket) {
      try {
        socket.removeAllListeners();
        socket.destroy();
      } catch (error) {
        // Already closed.
      }
    }
    this.emit('close');
  }
}

module.exports = {
  UpdaterClient,
  DEFAULT_SOCKET,
  DEFAULT_APP_ID,
  DEFAULT_TIMEOUT_MS
};
