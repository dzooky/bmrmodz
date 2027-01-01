'use strict';

// Persistent store of Repo Explorer operation intent only.
//
// The journal never stores the authoritative installation state: the updater
// state stream is always the source of truth for sources, components,
// progress and errors. The journal only remembers what the user asked for and
// which step the orchestrator reached, so it can reconcile after a restart.
//
// It contains no secrets, credentials, tokens or paths. All writes are atomic
// (temporary file in the same directory, fsync, rename) with mode 0600.

const fs = require('fs');
const path = require('path');

const JOURNAL_NAME = 'mgu-directory-journal.json';
const JOURNAL_VERSION = 1;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_ITEMS = 64;
const ALLOWED_PHASES = [
  'ensure-pending',
  'source-wait',
  'resolve-pending',
  'install-pending',
  'install-sent',
  'installing',
  'installed',
  'needs-restart',
  'failed'
];
const ALLOWED_SOURCE_TYPES = ['github', 'https'];

let tempCounter = 0;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value, maxLength) {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function timestamp(value) {
  if (typeof value !== 'number' || !isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

function attempts(value) {
  if (typeof value !== 'number' || !isFinite(value) || value < 0) return 0;
  return Math.min(100, Math.floor(value));
}

// Only known fields survive; unknown or forbidden keys (secret, token,
// password, credentials, uid, gid, path, ...) are dropped because the
// sanitizer copies an explicit allowlist and never spreads the input.
function sanitizeSource(input) {
  if (!isPlainObject(input)) return null;
  const type = input.type;
  if (typeof type !== 'string' || ALLOWED_SOURCE_TYPES.indexOf(type) < 0) return null;
  const source = { type };
  const repo = text(input.repo, 200);
  if (repo !== undefined) source.repo = repo;
  const channel = text(input.channel, 64);
  if (channel !== undefined) source.channel = channel;
  const url = text(input.url, 1024);
  if (url !== undefined) {
    // URLs with embedded credentials are rejected before they can be stored.
    if (url.indexOf('@') >= 0 && url.indexOf('@') < url.indexOf('/', 8)) return null;
    if (url.toLowerCase().indexOf('https://') !== 0) return null;
    source.url = url;
  }
  if (type === 'github' && !source.repo) return null;
  if (type === 'https' && !source.url) return null;
  return source;
}

function sanitizeItem(input) {
  if (!isPlainObject(input)) return null;
  const item = {};
  item.intentId = text(input.intentId, 200);
  if (!item.intentId) return null;
  const repositoryKey = text(input.repositoryKey, 128);
  if (repositoryKey !== undefined) item.repositoryKey = repositoryKey;
  const source = sanitizeSource(input.source);
  if (source) item.source = source;
  item.packageId = text(input.packageId, 128);
  if (!item.packageId) return null;
  const appKey = text(input.appKey, 128);
  if (appKey !== undefined) item.appKey = appKey;
  const title = text(input.title, 200);
  if (title !== undefined) item.title = title;
  if (typeof input.phase !== 'string' || ALLOWED_PHASES.indexOf(input.phase) < 0) return null;
  item.phase = input.phase;
  const sourceId = text(input.sourceId, 128);
  if (sourceId !== undefined) item.sourceId = sourceId;
  const rowId = text(input.rowId, 256);
  if (rowId !== undefined) item.rowId = rowId;
  item.attempts = attempts(input.attempts);
  const lastErrorCode = text(input.lastErrorCode, 64);
  if (lastErrorCode !== undefined) item.lastErrorCode = lastErrorCode;
  const lastError = text(input.lastError, 500);
  if (lastError !== undefined) item.lastError = lastError;
  const requestedAt = timestamp(input.requestedAt);
  if (requestedAt !== undefined) item.requestedAt = requestedAt;
  const updatedAt = timestamp(input.updatedAt);
  if (updatedAt !== undefined) item.updatedAt = updatedAt;
  const completedAt = timestamp(input.completedAt);
  if (completedAt !== undefined) item.completedAt = completedAt;
  return item;
}

function sanitizeState(input) {
  let recovered = false;
  if (!isPlainObject(input) || input.version !== JOURNAL_VERSION || !Array.isArray(input.items)) {
    return { state: { version: JOURNAL_VERSION, updatedAt: 0, items: [] }, recovered: true };
  }
  const items = [];
  const seen = {};
  for (let i = 0; i < input.items.length && items.length < MAX_ITEMS; i++) {
    const item = sanitizeItem(input.items[i]);
    if (!item || seen[item.intentId]) {
      recovered = true;
      continue;
    }
    seen[item.intentId] = true;
    items.push(item);
  }
  if (input.items.length > MAX_ITEMS) recovered = true;
  const updatedAt = timestamp(input.updatedAt);
  return {
    state: { version: JOURNAL_VERSION, updatedAt: updatedAt === undefined ? 0 : updatedAt, items },
    recovered
  };
}

function emptyState() {
  return { version: JOURNAL_VERSION, updatedAt: 0, items: [] };
}

function ensureDir(dir) {
  if (fs.existsSync(dir)) return;
  const parent = path.dirname(dir);
  if (parent && parent !== dir) ensureDir(parent);
  try {
    fs.mkdirSync(dir);
  } catch (error) {
    if (!error || error.code !== 'EEXIST') throw error;
  }
}

function writeAtomic(target, data) {
  const dir = path.dirname(target);
  const tmp = path.join(dir, '.' + path.basename(target) + '.' + process.pid + '.' + Date.now() + '.' + (++tempCounter) + '.tmp');
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 384); // 0600
    fs.writeSync(fd, data);
    try {
      fs.fsyncSync(fd);
    } catch (error) {
      // Some filesystems do not support fsync on files; the rename still is atomic.
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (closeError) {
        // The original error is the useful one.
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch (unlinkError) {
      // Nothing left to clean up.
    }
    throw error;
  }
}

function create(dataDir, options) {
  const opts = options || {};
  const dir = dataDir;
  if (typeof dir !== 'string' || !dir) throw new Error('operation-journal needs a dataDir');
  const fileName = opts.fileName || JOURNAL_NAME;
  const target = path.join(dir, fileName);
  const maxBytes = opts.maxBytes || MAX_FILE_BYTES;
  let lastRecovery = { recovered: false, reason: null };

  function load() {
    lastRecovery = { recovered: false, reason: null };
    if (!fs.existsSync(target)) return emptyState();
    let stat;
    try {
      stat = fs.lstatSync(target);
    } catch (error) {
      lastRecovery = { recovered: true, reason: 'unreadable' };
      return emptyState();
    }
    if (!stat.isFile() || stat.size > maxBytes) {
      lastRecovery = { recovered: true, reason: !stat.isFile() ? 'not-a-file' : 'too-large' };
      return emptyState();
    }
    let raw;
    try {
      raw = fs.readFileSync(target, 'utf8');
    } catch (error) {
      lastRecovery = { recovered: true, reason: 'unreadable' };
      return emptyState();
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      lastRecovery = { recovered: true, reason: 'malformed-json' };
      return emptyState();
    }
    const result = sanitizeState(parsed);
    if (result.recovered) lastRecovery = { recovered: true, reason: 'invalid-content' };
    return result.state;
  }

  function save(state) {
    const result = sanitizeState(state);
    const normalized = result.state;
    if (normalized.updatedAt === 0) normalized.updatedAt = Date.now();
    const data = JSON.stringify(normalized, null, 2) + '\n';
    if (Buffer.byteLength(data, 'utf8') > maxBytes) {
      const error = new Error('journal too large');
      error.code = 'journal_too_large';
      throw error;
    }
    ensureDir(dir);
    writeAtomic(target, data);
    return normalized;
  }

  function update(mutator) {
    if (typeof mutator !== 'function') throw new Error('operation-journal update needs a function');
    const current = load();
    const next = mutator(current);
    const state = isPlainObject(next) ? next : current;
    state.updatedAt = Date.now();
    return save(state);
  }

  function clear() {
    try {
      fs.unlinkSync(target);
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error;
    }
    lastRecovery = { recovered: false, reason: null };
  }

  return {
    path: target,
    load,
    save,
    update,
    clear,
    recovery() {
      return { recovered: lastRecovery.recovered, reason: lastRecovery.reason };
    }
  };
}

module.exports = {
  create,
  normalize: sanitizeState,
  sanitizeItem,
  ALLOWED_PHASES,
  JOURNAL_VERSION,
  JOURNAL_NAME,
  MAX_FILE_BYTES,
  MAX_ITEMS
};
