'use strict';

// Read-only installed application detection for Notification Center.
// The allowlist is intentionally fixed: no request can query arbitrary apps.
const fs = require('fs');
const path = require('path');

const OAP_ROOT = '/var/opt/public/oap';
const APP_MANAGER_DIR = 'oap_12201';
const REGISTRY_FILE = path.join(APP_MANAGER_DIR, 'security', 'uids.txt');
const APPS = Object.freeze(['osa', 'dpf', 'app-update-manager', 'mgu-directory']);
const REGISTRY_MAX_BYTES = 256 * 1024;
const MANIFEST_MAX_BYTES = 64 * 1024;
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validPackageName(name) {
  return typeof name === 'string' && PACKAGE_NAME.test(name);
}

function isSymlink(stat) {
  return !!(stat && typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink());
}

function readLimitedText(io, file, maxBytes) {
  let stat;
  try {
    stat = io.lstatSync(file);
  } catch (error) {
    return { ok: false };
  }
  if (!stat || typeof stat.isFile !== 'function' || !stat.isFile() || isSymlink(stat)) return { ok: false };
  if (typeof stat.size !== 'number' || stat.size > maxBytes) return { ok: false };
  try {
    const text = io.readFileSync(file, 'utf8');
    if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false };
    return { ok: true, text: text };
  } catch (error) {
    return { ok: false };
  }
}

function parseRegistry(text) {
  if (typeof text !== 'string') return null;
  const names = new Set();
  const uids = new Set();
  let mapped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.charAt(0) === '#') continue;
    const match = /^(\d+)=([^\s=]+)$/.exec(line);
    if (!match) return null;
    const uid = match[1];
    const name = match[2];
    if (!validPackageName(name) || uids.has(uid)) return null;
    uids.add(uid);
    names.add(name);
    mapped++;
  }
  return mapped ? names : null;
}

function readRegistry(registryPath, io) {
  const file = readLimitedText(io, registryPath, REGISTRY_MAX_BYTES);
  if (!file.ok) return { ok: false };
  const names = parseRegistry(file.text);
  return names ? { ok: true, names: names } : { ok: false };
}

function readManifest(appDir, io) {
  const source = path.join(appDir, 'source');
  let sourceStat;
  try {
    sourceStat = io.lstatSync(source);
  } catch (error) {
    return { ok: false };
  }
  if (!sourceStat || typeof sourceStat.isDirectory !== 'function' || !sourceStat.isDirectory() || isSymlink(sourceStat)) {
    return { ok: false };
  }
  const manifestFile = readLimitedText(io, path.join(source, 'package.json'), MANIFEST_MAX_BYTES);
  if (!manifestFile.ok) return { ok: false };
  let manifest;
  try {
    manifest = JSON.parse(manifestFile.text);
  } catch (error) {
    return { ok: false };
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !validPackageName(manifest.name)) {
    return { ok: false };
  }
  return { ok: true, name: manifest.name };
}

function scanPackages(root, io) {
  let entries;
  try {
    entries = io.readdirSync(root);
  } catch (error) {
    return { readable: false, ok: false, names: new Set(), packages: 0 };
  }
  const names = new Set();
  let packages = 0;
  let complete = true;
  for (const entry of entries) {
    if (!/^oap_\d+$/.test(entry)) continue;
    if (entry === APP_MANAGER_DIR) continue;
    const appDir = path.join(root, entry);
    let stat;
    try {
      stat = io.lstatSync(appDir);
    } catch (error) {
      complete = false;
      continue;
    }
    if (!stat || typeof stat.isDirectory !== 'function' || !stat.isDirectory() || isSymlink(stat)) {
      complete = false;
      continue;
    }
    const manifest = readManifest(appDir, io);
    if (!manifest.ok) {
      complete = false;
      continue;
    }
    names.add(manifest.name);
    packages++;
  }
  return { readable: true, ok: complete && packages > 0, names: names, packages: packages };
}

function buildApps(names, complete) {
  const apps = {};
  for (const app of APPS) {
    apps[app] = names.has(app) ? 'installed' : (complete ? 'missing' : 'unknown');
  }
  return apps;
}

function unavailable() {
  return { status: 'unavailable', source: 'unavailable', apps: buildApps(new Set(), false) };
}

function read(options) {
  const opts = options || {};
  const io = opts.io || fs;
  const root = opts.root || OAP_ROOT;
  const registryPath = opts.registry || path.join(root, REGISTRY_FILE);
  try {
    const registry = readRegistry(registryPath, io);
    if (registry.ok) {
      return { status: 'available', source: 'oap-registry', apps: buildApps(registry.names, true) };
    }
    const scan = scanPackages(root, io);
    if (scan.ok) {
      return { status: 'available', source: 'installed-packages', apps: buildApps(scan.names, true) };
    }
    return {
      status: 'unavailable',
      source: scan.readable ? 'installed-packages' : 'unavailable',
      apps: buildApps(scan.names, false)
    };
  } catch (error) {
    return unavailable();
  }
}

module.exports = {
  APPS,
  OAP_ROOT,
  REGISTRY_FILE,
  REGISTRY_MAX_BYTES,
  MANIFEST_MAX_BYTES,
  parseRegistry,
  readRegistry,
  scanPackages,
  read,
  unavailable
};
