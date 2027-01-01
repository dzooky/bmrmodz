'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('./notification-settings');

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bt-notify-settings-' + tag + '-'));
}

function cleanup(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of entries) {
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) cleanup(file); else fs.unlinkSync(file);
    } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}

// Defaults and strict validation.
assert.deepStrictEqual(settings.APPS, ['osa', 'dpf', 'app-update-manager', 'mgu-directory']);
assert.deepStrictEqual(settings.TARGETS, ['kombi', 'hud']);
assert.deepStrictEqual(settings.defaults(), {
  apps: {
    osa: { kombi: 0, hud: 0 },
    dpf: { kombi: 3, hud: 0 },
    'app-update-manager': { kombi: 3, hud: 3 },
    'mgu-directory': { kombi: 0, hud: 0 }
  }
});
for (const bad of [null, {}, { version: 1, apps: {} }, { version: 1, apps: { osa: { kombi: 6, hud: 0 } } }]) {
  assert.throws(() => settings.normalize(bad), /Invalid notification settings/);
}

{
  const dir = tempDir('defaults');
  const file = path.join(dir, 'notification-settings.json');
  const store = settings.create({ file, root: path.join(dir, 'missing-oap') });
  assert.deepStrictEqual(store.get(), settings.defaults());
  assert.ok(fs.existsSync(file), 'default settings file is created with safe defaults');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => store.set('spritmonitor', 'kombi', 3), /Invalid notification setting/);
  assert.throws(() => store.set('osa', 'cluster', 3), /Invalid notification setting/);
  assert.throws(() => store.set('osa', 'kombi', 6), /Invalid notification setting/);
  assert.throws(() => store.set('osa', 'kombi', -1), /Invalid notification setting/);
  assert.throws(() => store.set('osa', 'kombi', 1.5), /Invalid notification setting/);
  cleanup(dir);
}

// Independent application/target values survive a new store instance (restart).
{
  const dir = tempDir('independent');
  const file = path.join(dir, 'notification-settings.json');
  const store = settings.create({ file, root: path.join(dir, 'missing-oap') });
  store.set('dpf', 'hud', 5);
  store.set('osa', 'kombi', 1);
  store.set('app-update-manager', 'hud', 0);
  store.set('dpf', 'kombi', 0);
  store.set('mgu-directory', 'kombi', 2);
  assert.deepStrictEqual(store.get().apps, {
    osa: { kombi: 1, hud: 0 },
    dpf: { kombi: 0, hud: 5 },
    'app-update-manager': { kombi: 3, hud: 0 },
    'mgu-directory': { kombi: 2, hud: 0 }
  });
  const reopened = settings.create({ file, root: path.join(dir, 'missing-oap') });
  assert.deepStrictEqual(reopened.get().apps, store.get().apps);
  reopened.set('osa', 'hud', 4);
  assert.deepStrictEqual(reopened.resolve('osa'), { kombi: 1, hud: 4 });
  assert.deepStrictEqual(reopened.resolve('dpf'), { kombi: 0, hud: 5 });
  assert.deepStrictEqual(reopened.resolve('mgu-directory'), { kombi: 2, hud: 0 });
  assert.strictEqual(reopened.resolve('spritmonitor'), null);
  cleanup(dir);
}

// Existing per-app legacy settings are migrated exactly once from the OAP settings files.
{
  const dir = tempDir('migrate');
  const root = path.join(dir, 'oap');
  writeJson(path.join(root, 'oap_12201', 'security', 'uids.txt'), [
    '12243=app-update-manager',
    '12247=mgu-directory',
    '12248=bmrmodz-notification-bridge',
    '12250=osa-dev',
    '12255=osa',
    '12260=dpf'
  ].join('\n') + '\n');
  writeJson(path.join(root, 'oap_12247', 'data', 'settings.json'), {
    notifications: true
  });
  writeJson(path.join(root, 'oap_12255', 'data', 'settings.json'), {
    oilCluster: true, oilHud: false, notificationDuration: '4'
  });
  writeJson(path.join(root, 'oap_12260', 'data', 'settings.json'), {
    regenCluster: false, regenHud: true, notificationDuration: '2'
  });
  writeJson(path.join(root, 'oap_12243', 'data', 'settings.json'), {
    notifyKombi: true, notifyHud: true, notificationDuration: '5'
  });
  // Exact package ids only: osa-dev is not migrated as osa.
  const file = path.join(dir, 'state', 'notification-settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const store = settings.create({ file, root });
  assert.deepStrictEqual(store.get().apps, {
    osa: { kombi: 4, hud: 0 },
    dpf: { kombi: 0, hud: 2 },
    'app-update-manager': { kombi: 5, hud: 5 },
    'mgu-directory': { kombi: 3, hud: 3 }
  });
  // Later legacy changes or user edits must not overwrite the central file.
  store.set('dpf', 'hud', 1);
  writeJson(path.join(root, 'oap_12260', 'data', 'settings.json'), {
    regenCluster: true, regenHud: true, notificationDuration: '5'
  });
  const reopened = settings.create({ file, root });
  assert.deepStrictEqual(reopened.get().apps, {
    osa: { kombi: 4, hud: 0 },
    dpf: { kombi: 0, hud: 1 },
    'app-update-manager': { kombi: 5, hud: 5 },
    'mgu-directory': { kombi: 3, hud: 3 }
  });
  cleanup(dir);
}

// A central file created before an application was added keeps existing rows
// and backfills only the missing application from its legacy settings or defaults.
{
  const dir = tempDir('backfill');
  const root = path.join(dir, 'oap');
  writeJson(path.join(root, 'oap_12201', 'security', 'uids.txt'), [
    '12243=app-update-manager',
    '12247=mgu-directory',
    '12255=osa',
    '12260=dpf'
  ].join('\n') + '\n');
  writeJson(path.join(root, 'oap_12247', 'data', 'settings.json'), { notifications: true });
  const file = path.join(dir, 'notification-settings.json');
  writeJson(file, {
    version: 1,
    apps: {
      osa: { kombi: 1, hud: 0 },
      dpf: { kombi: 2, hud: 4 },
      'app-update-manager': { kombi: 0, hud: 5 }
    }
  });
  const store = settings.create({ file, root });
  assert.deepStrictEqual(store.get().apps, {
    osa: { kombi: 1, hud: 0 },
    dpf: { kombi: 2, hud: 4 },
    'app-update-manager': { kombi: 0, hud: 5 },
    'mgu-directory': { kombi: 3, hud: 3 }
  });
  // The repaired file is persisted so subsequent starts read the same values.
  const reopened = settings.create({ file, root });
  assert.deepStrictEqual(reopened.get().apps, store.get().apps);

  // No legacy Repo Explorer file: the backfilled row uses the safe default.
  const dir2 = tempDir('backfill-default');
  const file2 = path.join(dir2, 'notification-settings.json');
  writeJson(file2, {
    version: 1,
    apps: {
      osa: { kombi: 5, hud: 5 },
      dpf: { kombi: 1, hud: 1 },
      'app-update-manager': { kombi: 4, hud: 4 }
    }
  });
  const store2 = settings.create({ file: file2, root: path.join(dir2, 'missing-oap') });
  assert.deepStrictEqual(store2.get().apps, {
    osa: { kombi: 5, hud: 5 },
    dpf: { kombi: 1, hud: 1 },
    'app-update-manager': { kombi: 4, hud: 4 },
    'mgu-directory': { kombi: 0, hud: 0 }
  });

  // Legacy Repo Explorer notifications=false migrates to both targets disabled.
  const dir3 = tempDir('backfill-off');
  const root3 = path.join(dir3, 'oap');
  writeJson(path.join(root3, 'oap_12201', 'security', 'uids.txt'), '12247=mgu-directory\n');
  writeJson(path.join(root3, 'oap_12247', 'data', 'settings.json'), { notifications: false });
  const file3 = path.join(dir3, 'notification-settings.json');
  const store3 = settings.create({ file: file3, root: root3 });
  assert.deepStrictEqual(store3.get().apps['mgu-directory'], { kombi: 0, hud: 0 });

  // An existing but invalid row still invalidates the file instead of being overwritten.
  const dir4 = tempDir('invalid-row');
  const file4 = path.join(dir4, 'notification-settings.json');
  writeJson(file4, {
    version: 1,
    apps: {
      osa: { kombi: 6, hud: 0 },
      dpf: { kombi: 3, hud: 0 },
      'app-update-manager': { kombi: 3, hud: 3 }
    }
  });
  const store4 = settings.create({ file: file4, root: path.join(dir4, 'missing-oap') });
  assert.deepStrictEqual(store4.get(), settings.defaults());
  cleanup(dir);
  cleanup(dir2);
  cleanup(dir3);
  cleanup(dir4);
}

// Missing legacy files use safe defaults; malformed central file falls back safely.
{
  const dir = tempDir('fallback');
  const file = path.join(dir, 'notification-settings.json');
  writeJson(file, '{broken');
  const store = settings.create({ file, root: path.join(dir, 'missing-oap') });
  assert.deepStrictEqual(store.get(), settings.defaults());
  cleanup(dir);
}

// Package directory fallback is used when the registry is unreadable.
{
  const dir = tempDir('scan');
  const root = path.join(dir, 'oap');
  writeJson(path.join(root, 'oap_12260', 'source', 'package.json'), { name: 'dpf' });
  writeJson(path.join(root, 'oap_12260', 'data', 'settings.json'), {
    regenCluster: true, regenHud: true, notificationDuration: '1'
  });
  const file = path.join(dir, 'notification-settings.json');
  const store = settings.create({ file, root });
  assert.deepStrictEqual(store.get().apps.dpf, { kombi: 1, hud: 1 });
  cleanup(dir);
}

console.log('Central per-application notification settings defaults, validation, persistence and migration PASS');
