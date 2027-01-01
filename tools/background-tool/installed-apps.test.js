'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const detector = require('./installed-apps');
const manifest = require('./component.json');

function mkdirp(dir) {
  if (fs.existsSync(dir)) return;
  mkdirp(path.dirname(dir));
  fs.mkdirSync(dir);
}

function write(root, relative, content) {
  const file = path.join(root, relative);
  mkdirp(path.dirname(file));
  fs.writeFileSync(file, content);
}

function removeTree(target) {
  let stat;
  try {
    stat = fs.lstatSync(target);
  } catch (error) {
    return;
  }
  if (stat.isSymbolicLink() || stat.isFile()) {
    fs.unlinkSync(target);
    return;
  }
  for (const entry of fs.readdirSync(target)) removeTree(path.join(target, entry));
  fs.rmdirSync(target);
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bt-installed-apps-'));
}

function writeApp(root, uid, name) {
  write(root, 'oap_' + uid + '/source/package.json', JSON.stringify({ name: name, version: '1.0.0' }));
}

function writeRegistry(root, lines) {
  write(root, 'oap_12201/security/uids.txt', lines.join('\n') + '\n');
}

function check(result, status, source, expected) {
  assert.equal(result.status, status);
  assert.equal(result.source, source);
  assert.deepStrictEqual(Object.keys(result.apps).sort(), ['app-update-manager', 'dpf', 'mgu-directory', 'osa']);
  for (const id of ['osa', 'dpf', 'app-update-manager', 'mgu-directory']) {
    assert.equal(result.apps[id], expected[id], id + ' state');
  }
}

(async () => {
  assert.deepStrictEqual(detector.APPS, ['osa', 'dpf', 'app-update-manager', 'mgu-directory']);
  assert.equal(manifest.version, '0.3.26');
  assert.ok(manifest.files.some(file => file.path === 'installed-apps.js'));
  assert.equal(detector.parseRegistry(''), null);
  assert.equal(detector.parseRegistry('# comment\nbad line\n'), null);
  assert.equal(detector.parseRegistry('12260=dpf\n12260=osa\n'), null, 'duplicate UID is invalid');
  assert.deepStrictEqual(Array.from(detector.parseRegistry('# comment\n\n12260=dpf\n')), ['dpf']);

  // Exact registry matches only: osa-dev, osa-engine-diagnostics, dpf_monitor and spritmonitor are excluded.
  const root1 = tempRoot();
  try {
    writeRegistry(root1, [
      '12201=mgu-store',
      '12243=app-update-manager',
      '12247=mgu-directory',
      '12250=osa-dev',
      '12255=osa-engine-diagnostics',
      '12256=dpf_monitor',
      '12259=spritmonitor',
      '12260=dpf'
    ]);
    check(detector.read({ root: root1 }), 'available', 'oap-registry',
      { osa: 'missing', dpf: 'installed', 'app-update-manager': 'installed', 'mgu-directory': 'installed' });

    writeRegistry(root1, ['12243=app-update-manager', '12250=osa', '12260=dpf']);
    check(detector.read({ root: root1 }), 'available', 'oap-registry',
      { osa: 'installed', dpf: 'installed', 'app-update-manager': 'installed', 'mgu-directory': 'missing' });

    // Fresh read, no cache: replacing the registry changes the next result.
    writeRegistry(root1, ['12250=osa']);
    check(detector.read({ root: root1 }), 'available', 'oap-registry',
      { osa: 'installed', dpf: 'missing', 'app-update-manager': 'missing', 'mgu-directory': 'missing' });
  } finally {
    removeTree(root1);
  }

  // Invalid registry falls back to package metadata and keeps oap_12201 out of the scan.
  const root2 = tempRoot();
  try {
    write(root2, 'oap_12201/security/uids.txt', '12260=dpf\nbroken line\n');
    write(root2, 'oap_12201/not-an-app.txt', 'ignored');
    writeApp(root2, 12250, 'osa');
    writeApp(root2, 12260, 'dpf');
    writeApp(root2, 12259, 'spritmonitor');
    write(root2, 'oap_99999/readme.txt', 'not a package');
    check(detector.read({ root: root2 }), 'unavailable', 'installed-packages',
      { osa: 'installed', dpf: 'installed', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
    // The non-package oap_99999 above makes the scan incomplete, so remove it to test the complete scan.
    removeTree(path.join(root2, 'oap_99999'));
    check(detector.read({ root: root2 }), 'available', 'installed-packages',
      { osa: 'installed', dpf: 'installed', 'app-update-manager': 'missing', 'mgu-directory': 'missing' });
  } finally {
    removeTree(root2);
  }

  // Partial fallback scans preserve confirmed installed values and never produce missing.
  const root3 = tempRoot();
  try {
    writeApp(root3, 12250, 'osa');
    write(root3, 'oap_12260/source/package.json', '{ invalid');
    check(detector.read({ root: root3 }), 'unavailable', 'installed-packages',
      { osa: 'installed', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  } finally {
    removeTree(root3);
  }

  const root4 = tempRoot();
  const outside4 = tempRoot();
  try {
    writeApp(root4, 12250, 'osa');
    writeApp(outside4, 12260, 'dpf');
    fs.symlinkSync(path.join(outside4, 'oap_12260'), path.join(root4, 'oap_12260'));
    check(detector.read({ root: root4 }), 'unavailable', 'installed-packages',
      { osa: 'installed', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  } finally {
    removeTree(root4);
    removeTree(outside4);
  }

  const root5 = tempRoot();
  const outside5 = tempRoot();
  try {
    writeApp(root5, 12250, 'osa');
    writeApp(outside5, 12260, 'dpf');
    mkdirp(path.join(root5, 'oap_12260'));
    fs.symlinkSync(path.join(outside5, 'oap_12260', 'source'), path.join(root5, 'oap_12260', 'source'));
    check(detector.read({ root: root5 }), 'unavailable', 'installed-packages',
      { osa: 'installed', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  } finally {
    removeTree(root5);
    removeTree(outside5);
  }

  const root6 = tempRoot();
  const outside6 = tempRoot();
  try {
    writeApp(root6, 12250, 'osa');
    write(outside6, 'package.json', JSON.stringify({ name: 'dpf' }));
    mkdirp(path.join(root6, 'oap_12260', 'source'));
    fs.symlinkSync(path.join(outside6, 'package.json'), path.join(root6, 'oap_12260', 'source', 'package.json'));
    check(detector.read({ root: root6 }), 'unavailable', 'installed-packages',
      { osa: 'installed', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  } finally {
    removeTree(root6);
    removeTree(outside6);
  }

  // Invalid names, missing package files and oversized manifests make the scan incomplete.
  const root7 = tempRoot();
  try {
    write(root7, 'oap_12250/source/package.json', JSON.stringify({ name: 'bad name' }));
    write(root7, 'oap_12260/readme.txt', 'missing source');
    write(root7, 'oap_12243/source/package.json', JSON.stringify({ name: 'app-update-manager', padding: 'x'.repeat(70000) }));
    check(detector.read({ root: root7 }), 'unavailable', 'installed-packages',
      { osa: 'unknown', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  } finally {
    removeTree(root7);
  }

  // Registry symlink is not followed; fallback still works.
  const root8 = tempRoot();
  const outside8 = tempRoot();
  try {
    write(outside8, 'uids.txt', '12250=osa\n');
    mkdirp(path.join(root8, 'oap_12201', 'security'));
    fs.symlinkSync(path.join(outside8, 'uids.txt'), path.join(root8, 'oap_12201', 'security', 'uids.txt'));
    writeApp(root8, 12260, 'dpf');
    check(detector.read({ root: root8 }), 'available', 'installed-packages',
      { osa: 'missing', dpf: 'installed', 'app-update-manager': 'missing', 'mgu-directory': 'missing' });
  } finally {
    removeTree(root8);
    removeTree(outside8);
  }

  // Missing root and a throwing IO layer never throw out of the detector.
  const missingRoot = path.join(os.tmpdir(), 'bt-installed-apps-missing-' + process.pid + '-' + Date.now());
  check(detector.read({ root: missingRoot }), 'unavailable', 'unavailable',
    { osa: 'unknown', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  const throwingIo = {
    lstatSync() { throw new Error('lstat failed'); },
    readFileSync() { throw new Error('read failed'); },
    readdirSync() { throw new Error('readdir failed'); }
  };
  check(detector.read({ root: root7, io: throwingIo }), 'unavailable', 'unavailable',
    { osa: 'unknown', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });
  check(detector.unavailable(), 'unavailable', 'unavailable',
    { osa: 'unknown', dpf: 'unknown', 'app-update-manager': 'unknown', 'mgu-directory': 'unknown' });

  console.log('Installed applications detection, fallback, partial/unavailable and exact allowlist checks PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
