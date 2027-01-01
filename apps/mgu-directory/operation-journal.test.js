'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const journal = require('./operation-journal');

let dirCounter = 0;

function makeDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-journal-' + (++dirCounter) + '-'));
}

function removeDir(dir) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) removeDir(file);
    else fs.unlinkSync(file);
  }
  fs.rmdirSync(dir);
}

function onlyJournalFile(dir) {
  return fs.readdirSync(dir).filter(name => !name.startsWith('.'));
}

const sampleItem = (overrides) => Object.assign({
  intentId: 'bmrmodz-dev:app-update-manager',
  repositoryKey: 'bmrmodz-dev',
  source: { type: 'github', repo: 'dzooky/bmrmodz', channel: 'branch' },
  packageId: 'app-update-manager',
  appKey: 'app-update-manager',
  title: 'App Update Manager',
  phase: 'install-pending',
  attempts: 1,
  requestedAt: 1700000000000,
  updatedAt: 1700000001000
}, overrides || {});

const tests = [];

function test(name, fn) {
  tests.push([name, fn]);
}

test('missing file loads as clean empty state', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const state = j.load();
    assert.deepStrictEqual(state, { version: 1, updatedAt: 0, items: [] });
    assert.strictEqual(j.recovery().recovered, false);
  } finally {
    removeDir(dir);
  }
});

test('save/load roundtrip is atomic and 0600 with no temp files left', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const saved = j.save({
      version: 1,
      updatedAt: 1700000002000,
      items: [sampleItem()]
    });
    assert.strictEqual(saved.version, 1);
    assert.strictEqual(saved.updatedAt, 1700000002000);
    assert.strictEqual(saved.items.length, 1);
    assert.deepStrictEqual(fs.readdirSync(dir), [journal.JOURNAL_NAME]);
    if (process.platform !== 'win32') {
      assert.strictEqual(fs.statSync(path.join(dir, journal.JOURNAL_NAME)).mode & 0o777, 0o600);
    }
    const loaded = j.load();
    assert.deepStrictEqual(loaded, saved);
    assert.strictEqual(j.recovery().recovered, false);
  } finally {
    removeDir(dir);
  }
});

test('malformed, truncated and wrong-type journal files recover safely', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const file = path.join(dir, journal.JOURNAL_NAME);
    const cases = [
      ['{not json', 'malformed-json'],
      ['{"version":1,"items":[{"intentId":"a"', 'malformed-json'],
      ['{"version":2,"items":[]}', 'invalid-content'],
      ['[]', 'invalid-content'],
      ['null', 'invalid-content'],
      ['{"version":1,"items":"nope"}', 'invalid-content']
    ];
    for (const [content, reason] of cases) {
      fs.writeFileSync(file, content);
      const state = j.load();
      assert.deepStrictEqual(state, { version: 1, updatedAt: 0, items: [] });
      assert.strictEqual(j.recovery().recovered, true);
      assert.strictEqual(j.recovery().reason, reason);
    }
  } finally {
    removeDir(dir);
  }
});

test('oversized journal file recovers empty without being parsed', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const file = path.join(dir, journal.JOURNAL_NAME);
    fs.writeFileSync(file, JSON.stringify({ version: 1, items: [], pad: 'x'.repeat(70000) }));
    const state = j.load();
    assert.deepStrictEqual(state, { version: 1, updatedAt: 0, items: [] });
    assert.strictEqual(j.recovery().recovered, true);
    assert.strictEqual(j.recovery().reason, 'too-large');
  } finally {
    removeDir(dir);
  }
});

test('partially valid items keep valid entries and drop invalid or duplicate ones', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const file = path.join(dir, journal.JOURNAL_NAME);
    fs.writeFileSync(file, JSON.stringify({
      version: 1,
      updatedAt: 5,
      items: [
        { intentId: 'a', packageId: 'app-a', phase: 'install-pending' },
        { intentId: 'a', packageId: 'app-a2', phase: 'install-pending' },
        { intentId: 'b', packageId: 'app-b', phase: 'not-a-phase' },
        { intentId: 'c', packageId: 'app-c', phase: 'failed', attempts: 2 },
        { packageId: 'app-d', phase: 'failed' }
      ]
    }));
    const state = j.load();
    assert.strictEqual(state.updatedAt, 5);
    assert.strictEqual(state.items.length, 2);
    assert.strictEqual(state.items[0].intentId, 'a');
    assert.strictEqual(state.items[0].packageId, 'app-a');
    assert.strictEqual(state.items[1].intentId, 'c');
    assert.strictEqual(state.items[1].attempts, 2);
    assert.strictEqual(j.recovery().recovered, true);
  } finally {
    removeDir(dir);
  }
});

test('secrets, credentials and unknown fields are never persisted', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    j.save({
      version: 1,
      updatedAt: 1700000003000,
      items: [sampleItem({
        secret: 'SUPERSECRETVALUE',
        token: 'TOKENVALUE',
        password: 'PASSWORDVALUE',
        credentials: 'CREDENTIALSVALUE',
        uid: 12242,
        gid: 12242,
        path: '/etc/shadow',
        unknown: 'UNKNOWNVALUE',
        source: {
          type: 'github',
          repo: 'dzooky/bmrmodz',
          channel: 'branch',
          secret: 'SOURCESECRETVALUE',
          auth: 'AUTHVALUE'
        }
      })]
    });
    const raw = fs.readFileSync(path.join(dir, journal.JOURNAL_NAME), 'utf8');
    for (const forbidden of ['SUPERSECRETVALUE', 'TOKENVALUE', 'PASSWORDVALUE', 'CREDENTIALSVALUE', 'UNKNOWNVALUE', 'SOURCESECRETVALUE', 'AUTHVALUE', '/etc/shadow', 'secret', 'token', 'password']) {
      assert.strictEqual(raw.indexOf(forbidden), -1, 'journal leaked ' + forbidden);
    }
    const item = j.load().items[0];
    assert.deepStrictEqual(item.source, { type: 'github', repo: 'dzooky/bmrmodz', channel: 'branch' });
    assert.strictEqual(item.secret, undefined);
    assert.strictEqual(item.uid, undefined);
    assert.strictEqual(item.path, undefined);
  } finally {
    removeDir(dir);
  }
});

test('URL credentials and non-https URLs are rejected from stored sources', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const saved = j.save({
      version: 1,
      updatedAt: 1700000004000,
      items: [
        sampleItem({ intentId: 'u1', source: { type: 'https', url: 'https://user:pass@example.com/repo.git' } }),
        sampleItem({ intentId: 'u2', source: { type: 'https', url: 'http://example.com/repo.git' } }),
        sampleItem({ intentId: 'u3', source: { type: 'https', url: 'https://example.com/repo.git' } })
      ]
    });
    const raw = fs.readFileSync(path.join(dir, journal.JOURNAL_NAME), 'utf8');
    assert.strictEqual(raw.indexOf('pass'), -1);
    assert.strictEqual(raw.indexOf('http://'), -1);
    assert.strictEqual(saved.items[0].source, undefined);
    assert.strictEqual(saved.items[1].source, undefined);
    assert.deepStrictEqual(saved.items[2].source, { type: 'https', url: 'https://example.com/repo.git' });
  } finally {
    removeDir(dir);
  }
});

test('field lengths, attempts and item count are bounded', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const items = [];
    for (let i = 0; i < 80; i++) {
      items.push(sampleItem({ intentId: 'id-' + i, attempts: 5000, title: 'T'.repeat(500), phase: 'installed' }));
    }
    const saved = j.save({ version: 1, updatedAt: 1700000005000, items });
    assert.ok(saved.items.length <= journal.MAX_ITEMS);
    assert.strictEqual(saved.items[0].attempts, 100);
    assert.strictEqual(saved.items[0].title.length, 200);
    const negative = j.save({ version: 1, updatedAt: 1700000006000, items: [sampleItem({ phase: 'failed', attempts: -5 })] });
    assert.strictEqual(negative.items[0].attempts, 0);
    const unknownPhase = j.save({ version: 1, updatedAt: 1700000007000, items: [sampleItem({ phase: 'bogus' })] });
    assert.strictEqual(unknownPhase.items.length, 0);
  } finally {
    removeDir(dir);
  }
});

test('update reads, mutates and writes atomically; clear removes the journal', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    j.save({ version: 1, updatedAt: 1700000008000, items: [] });
    const updated = j.update(state => {
      state.items.push(sampleItem({ intentId: 'a:b', phase: 'ensure-pending' }));
    });
    assert.strictEqual(updated.items.length, 1);
    assert.ok(updated.updatedAt > 1700000008000);
    assert.strictEqual(j.load().items.length, 1);

    const returned = j.update(state => Object.assign({}, state, {
      items: state.items.concat([sampleItem({ intentId: 'c:d', phase: 'failed' })])
    }));
    assert.strictEqual(returned.items.length, 2);
    assert.strictEqual(j.load().items.length, 2);
    assert.deepStrictEqual(fs.readdirSync(dir), [journal.JOURNAL_NAME]);

    j.clear();
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    assert.deepStrictEqual(j.load(), { version: 1, updatedAt: 0, items: [] });
    j.clear();
  } finally {
    removeDir(dir);
  }
});

test('failed write keeps the previous journal intact and leaves no temp file', () => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    console.log('  (skipped write failure check as root)');
    return;
  }
  const dir = makeDir();
  try {
    const j = journal.create(dir);
    const first = j.save({ version: 1, updatedAt: 1700000009000, items: [sampleItem()] });
    const file = path.join(dir, journal.JOURNAL_NAME);
    const original = fs.readFileSync(file, 'utf8');
    fs.chmodSync(dir, 0o500);
    try {
      assert.throws(() => j.save({ version: 1, updatedAt: 1700000010000, items: [sampleItem({ phase: 'failed' })] }));
    } finally {
      fs.chmodSync(dir, 0o700);
    }
    assert.strictEqual(fs.readFileSync(file, 'utf8'), original);
    assert.deepStrictEqual(fs.readdirSync(dir), [journal.JOURNAL_NAME]);
    assert.deepStrictEqual(j.load(), first);
    assert.deepStrictEqual(onlyJournalFile(dir), [journal.JOURNAL_NAME]);
  } finally {
    removeDir(dir);
  }
});

test('oversized save is rejected before writing', () => {
  const dir = makeDir();
  try {
    const j = journal.create(dir, { maxBytes: 512 });
    assert.throws(() => j.save({
      version: 1,
      updatedAt: 1700000011000,
      items: [sampleItem({ title: 'T'.repeat(400) })]
    }), error => error && error.code === 'journal_too_large');
    assert.deepStrictEqual(fs.readdirSync(dir), []);
  } finally {
    removeDir(dir);
  }
});

function main() {
  for (const [name, fn] of tests) {
    fn();
    console.log('ok - ' + name);
  }
  console.log('all operation-journal tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
