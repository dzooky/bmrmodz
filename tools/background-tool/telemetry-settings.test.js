'use strict';
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const settings = require('./telemetry-settings');

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bt-telemetry-settings-' + tag + '-'));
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

assert.strictEqual(settings.FILE_NAME, 'telemetry-settings.json');
assert.deepStrictEqual(settings.defaults(), { version: 1, enabled: false });
assert.deepStrictEqual(settings.normalize({ version: 1, enabled: true }), { version: 1, enabled: true });
assert.strictEqual(settings.normalize({ version: 2, enabled: true }), null);
assert.strictEqual(settings.normalize({ version: 1, enabled: 'true' }), null);
assert.strictEqual(settings.normalize(null), null);

{
  const dir = tempDir('default');
  const file = path.join(dir, 'telemetry-settings.json');
  const store = settings.create({ file });
  assert.strictEqual(store.enabled(), false, 'telemetry consent defaults to disabled');
  assert.strictEqual(fs.existsSync(file), false, 'missing consent file is not created by default');
  assert.deepStrictEqual(store.get(), { version: 1, enabled: false });
  assert.throws(() => store.setEnabled('yes'), /Invalid telemetry consent/);

  const saved = store.setEnabled(true);
  assert.deepStrictEqual(saved, { version: 1, enabled: true });
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, enabled: true });
  const reopened = settings.create({ file });
  assert.strictEqual(reopened.enabled(), true);
  reopened.setEnabled(false);
  assert.strictEqual(settings.create({ file }).enabled(), false);
  cleanup(dir);
}

{
  const dir = tempDir('corrupt');
  const file = path.join(dir, 'telemetry-settings.json');
  fs.writeFileSync(file, '{broken');
  const store = settings.create({ file });
  assert.strictEqual(store.enabled(), false, 'corrupted consent falls back to disabled');
  fs.writeFileSync(file, JSON.stringify({ version: 1, enabled: true, extra: true }));
  assert.strictEqual(settings.create({ file }).enabled(), true, 'unknown optional fields are ignored');
  fs.writeFileSync(file, JSON.stringify({ version: 1, enabled: true, padding: 'x'.repeat(5000) }));
  assert.strictEqual(settings.create({ file }).enabled(), false, 'oversized consent file falls back to disabled');
  cleanup(dir);
}

{
  const dir = tempDir('atomic');
  const file = path.join(dir, 'telemetry-settings.json');
  const store = settings.create({ file });
  store.setEnabled(true);
  fs.writeFileSync(file + '.tmp', 'stale partial write');
  store.setEnabled(false);
  assert.strictEqual(fs.existsSync(file + '.tmp'), false, 'stale interrupted tmp file is cleaned up');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { version: 1, enabled: false });

  const dir2 = tempDir('failure');
  const file2 = path.join(dir2, 'telemetry-settings.json');
  const brokenIo = Object.assign({}, fs, {
    renameSync: function () { throw Error('simulated interrupted rename'); }
  });
  const failing = settings.create({ file: file2, io: brokenIo });
  assert.throws(() => failing.setEnabled(true), /simulated interrupted rename/);
  assert.strictEqual(failing.enabled(), false, 'failed write does not change cached consent');
  assert.strictEqual(fs.existsSync(file2), false, 'failed write does not leave a final file');
  assert.strictEqual(fs.existsSync(file2 + '.tmp'), false, 'failed write cleans its temporary file');
  cleanup(dir);
  cleanup(dir2);
}

console.log('Telemetry consent settings tests passed');
