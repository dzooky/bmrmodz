'use strict';

// Central per-application notification delivery settings owned by Notification Center.
// Value 0 means Disabled; 1..5 is the display duration in seconds.
const fs = require('fs');
const path = require('path');

const APPS = Object.freeze(['osa', 'dpf', 'app-update-manager', 'mgu-directory']);
const TARGETS = Object.freeze(['kombi', 'hud']);
const VALUES = Object.freeze([0, 1, 2, 3, 4, 5]);
const DEFAULTS = Object.freeze({
  osa: Object.freeze({ kombi: 0, hud: 0 }),
  dpf: Object.freeze({ kombi: 3, hud: 0 }),
  'app-update-manager': Object.freeze({ kombi: 3, hud: 3 }),
  'mgu-directory': Object.freeze({ kombi: 0, hud: 0 })
});
// Legacy per-app settings used only once for migration when the central file is missing.
const LEGACY = Object.freeze({
  osa: { keys: ['oilCluster', 'oilHud'], defaults: [false, false] },
  dpf: { keys: ['regenCluster', 'regenHud'], defaults: [true, false] },
  'app-update-manager': { keys: ['notifyKombi', 'notifyHud'], defaults: [true, true] },
  'mgu-directory': { keys: ['notifications', 'notifications'], defaults: [false, false] }
});
const OAP_ROOT = '/var/opt/public/oap';
const REGISTRY_FILE = path.join('oap_12201', 'security', 'uids.txt');
const MAX_FILE_BYTES = 65536;

function clone(settings) {
  const apps = {};
  for (const app of APPS) apps[app] = { kombi: settings.apps[app].kombi, hud: settings.apps[app].hud };
  return { apps: apps };
}

function defaults() {
  const apps = {};
  for (const app of APPS) apps[app] = { kombi: DEFAULTS[app].kombi, hud: DEFAULTS[app].hud };
  return { apps: apps };
}

function validValue(value) {
  return Number.isInteger(value) && value >= 0 && value <= 5;
}

function normalize(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      input.version !== 1 || !input.apps || typeof input.apps !== 'object' || Array.isArray(input.apps)) {
    throw Error('Invalid notification settings');
  }
  const settings = { apps: {} };
  for (const app of APPS) {
    const row = input.apps[app];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid notification settings');
    const out = {};
    for (const target of TARGETS) {
      if (!validValue(row[target])) throw Error('Invalid notification settings');
      out[target] = row[target];
    }
    settings.apps[app] = out;
  }
  return settings;
}

// Accepts a stored file that predates a newly added application: existing rows
// must still be valid, missing rows are reported so they can be backfilled.
function normalizePartial(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      input.version !== 1 || !input.apps || typeof input.apps !== 'object' || Array.isArray(input.apps)) {
    throw Error('Invalid notification settings');
  }
  const settings = { apps: {} };
  const missing = [];
  for (const app of APPS) {
    const row = input.apps[app];
    if (row === undefined) { missing.push(app); continue; }
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid notification settings');
    const out = {};
    for (const target of TARGETS) {
      if (!validValue(row[target])) throw Error('Invalid notification settings');
      out[target] = row[target];
    }
    settings.apps[app] = out;
  }
  return { settings: settings, missing: missing };
}

function durationSeconds(value) {
  const seconds = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return Number.isInteger(seconds) && seconds >= 1 && seconds <= 5 ? seconds : 3;
}

function readJsonFile(io, file) {
  let stat;
  try { stat = io.lstatSync(file); } catch (error) { return null; }
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) return null;
  try {
    const value = JSON.parse(io.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (error) {
    return null;
  }
}

function readRegistryNames(io, root) {
  const text = (function () {
    const file = path.join(root, REGISTRY_FILE);
    let stat;
    try { stat = io.lstatSync(file); } catch (error) { return null; }
    if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > 262144) return null;
    try { return io.readFileSync(file, 'utf8'); } catch (error) { return null; }
  })();
  if (typeof text !== 'string') return null;
  const map = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.charAt(0) === '#') continue;
    const match = /^(\d+)=([^\s=]+)$/.exec(line);
    if (!match) return null;
    if (APPS.indexOf(match[2]) >= 0 && !map[match[2]]) map[match[2]] = match[1];
  }
  return map;
}

function scanPackageNames(io, root) {
  let entries;
  try { entries = io.readdirSync(root); } catch (error) { return null; }
  const map = {};
  for (const entry of entries) {
    if (!/^oap_\d+$/.test(entry) || entry === 'oap_12201') continue;
    const dir = path.join(root, entry);
    let stat;
    try { stat = io.lstatSync(dir); } catch (error) { continue; }
    if (!stat || !stat.isDirectory() || stat.isSymbolicLink()) continue;
    const manifest = readJsonFile(io, path.join(dir, 'source', 'package.json'));
    if (manifest && APPS.indexOf(manifest.name) >= 0 && !map[manifest.name]) map[manifest.name] = entry.slice(4);
  }
  return map;
}

function migrateLegacy(options) {
  const io = options.io || fs;
  const root = options.root || OAP_ROOT;
  const result = defaults();
  const uids = readRegistryNames(io, root) || scanPackageNames(io, root);
  if (!uids) return result;
  for (const app of APPS) {
    const uid = uids[app];
    if (!uid || !/^\d+$/.test(uid)) continue;
    const legacy = readJsonFile(io, path.join(root, 'oap_' + uid, 'data', 'settings.json'));
    if (!legacy) continue;
    const spec = LEGACY[app];
    const duration = durationSeconds(legacy.notificationDuration);
    TARGETS.forEach(function (target, index) {
      let enabled = spec.defaults[index];
      const raw = legacy[spec.keys[index]];
      if (raw === true || raw === false) enabled = raw;
      else if (raw === 'true' || raw === 'false') enabled = raw === 'true';
      result.apps[app][target] = enabled ? duration : 0;
    });
  }
  return result;
}

function create(options) {
  options = options || {};
  if (typeof options.file !== 'string' || !options.file) throw Error('Notification settings file required');
  const file = options.file;
  const io = options.io || fs;
  const migrate = typeof options.migrate === 'function' ? options.migrate : function () { return migrateLegacy(options); };
  let settings = null;

  function write(value) {
    const tmp = file + '.tmp';
    try {
      const stale = io.lstatSync(tmp);
      if (!stale.isFile() || stale.uid !== process.getuid()) throw Error('Invalid notification settings state');
      io.unlinkSync(tmp);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    let fd;
    try {
      fd = io.openSync(tmp, 'wx', 0o600);
      io.writeFileSync(fd, JSON.stringify({ version: 1, apps: value.apps }));
      io.fsyncSync(fd);
      io.closeSync(fd);
      fd = undefined;
      io.renameSync(tmp, file);
    } catch (error) {
      if (fd !== undefined) {
        try { io.closeSync(fd); } catch (_) { /* ignored */ }
        try { io.unlinkSync(tmp); } catch (_) { /* ignored */ }
      }
      throw error;
    }
  }

  function load() {
    if (settings) return;
    let existing = null;
    let repair = [];
    let missing = false;
    try {
      const stat = io.lstatSync(file);
      if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw Error('Invalid notification settings file');
      const parsed = normalizePartial(JSON.parse(io.readFileSync(file, 'utf8')));
      existing = parsed.settings;
      repair = parsed.missing;
    } catch (error) {
      if (error.code === 'ENOENT') missing = true;
    }
    if (existing) {
      if (repair.length) {
        // Newly added applications keep existing values untouched and take their
        // one-time legacy value (when present) or safe default.
        let legacy = null;
        try { legacy = migrate(); } catch (error) { legacy = null; }
        for (const app of repair) {
          const row = legacy && legacy.apps ? legacy.apps[app] : null;
          existing.apps[app] = row && validValue(row.kombi) && validValue(row.hud)
            ? { kombi: row.kombi, hud: row.hud }
            : { kombi: DEFAULTS[app].kombi, hud: DEFAULTS[app].hud };
        }
      }
      settings = clone(existing);
      if (repair.length) {
        try { write(settings); } catch (error) { /* keep repaired in-memory settings */ }
      }
      return;
    }
    try {
      settings = clone(normalize({ version: 1, apps: migrate().apps }));
      if (missing) write(settings);
    } catch (error) {
      settings = defaults();
    }
  }

  return {
    get: function () { load(); return clone(settings); },
    resolve: function (app) {
      if (APPS.indexOf(app) < 0) return null;
      load();
      return { kombi: settings.apps[app].kombi, hud: settings.apps[app].hud };
    },
    set: function (app, target, value) {
      if (APPS.indexOf(app) < 0 || TARGETS.indexOf(target) < 0 || !validValue(value)) {
        throw Error('Invalid notification setting');
      }
      load();
      const next = clone(settings);
      next.apps[app][target] = value;
      write(next);
      settings = next;
      return clone(settings);
    }
  };
}

module.exports = {
  APPS: APPS,
  TARGETS: TARGETS,
  VALUES: VALUES,
  DEFAULTS: DEFAULTS,
  OAP_ROOT: OAP_ROOT,
  defaults: defaults,
  normalize: normalize,
  normalizePartial: normalizePartial,
  migrateLegacy: migrateLegacy,
  create: create
};
