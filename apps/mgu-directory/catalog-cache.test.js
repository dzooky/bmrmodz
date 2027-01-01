'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const catalogCache = require('./catalog-cache');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-catalog-cache-'));
}

function removeDir(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    const stat = fs.lstatSync(file);
    if (stat.isDirectory()) removeDir(file);
    else fs.unlinkSync(file);
  }
  fs.rmdirSync(dir);
}

function sampleCatalog() {
  return {
    schemaVersion: 1,
    catalogId: 'test-catalog',
    catalogVersion: '1.0.0',
    publishedAt: '2027-01-01T00:00:00Z',
    development: false,
    repositories: [
      {
        key: 'repo-one',
        type: 'github',
        repo: 'Owner/Repo',
        channel: 'branch:main',
        title: 'Repo One',
        description: 'First sample repository.',
        labels: ['app'],
        categories: ['driving_data_diagnostics']
      }
    ],
    applications: []
  };
}

function fsWith(overrides) {
  const copy = Object.create(fs);
  Object.keys(overrides).forEach(name => { copy[name] = overrides[name]; });
  return copy;
}

function tmpFiles(dir) {
  return fs.readdirSync(dir).filter(name => name.indexOf('.tmp') >= 0);
}

const tests = [];

function test(name, fn) {
  tests.push([name, fn]);
}

test('missing cache reads as null and no data dir never writes', () => {
  const dir = tempDir();
  try {
    const cache = catalogCache.create(dir);
    assert.strictEqual(cache.read(), null);
    const memoryOnly = catalogCache.create(null);
    assert.strictEqual(memoryOnly.read(), null);
    assert.strictEqual(memoryOnly.write({
      catalog: sampleCatalog(), etag: '"e"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: null
    }), false);
  } finally {
    removeDir(dir);
  }
});

test('valid write is atomic, 0600 and reloads as the same catalog', () => {
  const dir = tempDir();
  try {
    const cache = catalogCache.create(dir);
    const sourceUrl = 'https://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json';
    assert.strictEqual(cache.write({
      catalog: sampleCatalog(), etag: '"etag-1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: sourceUrl
    }), true);
    const file = path.join(dir, catalogCache.FILE_NAME);
    const stat = fs.statSync(file);
    assert.ok(stat.isFile(), 'cache file must exist');
    assert.strictEqual(stat.mode & 0o777, 0o600, 'cache file must use mode 0600');
    assert.deepStrictEqual(tmpFiles(dir), [], 'cache write must not leave temporary files');
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.strictEqual(stored.version, catalogCache.VERSION);
    const reloaded = catalogCache.create(dir).read();
    assert.deepStrictEqual(reloaded, {
      sourceUrl: sourceUrl,
      etag: '"etag-1"',
      fetchedAt: '2027-01-01T00:00:00.000Z',
      catalog: sampleCatalog()
    });
  } finally {
    removeDir(dir);
  }
});

test('write creates a missing data directory and defaults fetchedAt', () => {
  const dir = tempDir();
  try {
    const nested = path.join(dir, 'nested', 'data');
    const cache = catalogCache.create(nested, { now: () => '2027-01-03T00:00:00.000Z' });
    assert.strictEqual(cache.read(), null);
    assert.strictEqual(cache.write({ catalog: sampleCatalog(), etag: null }), true);
    const stored = catalogCache.create(nested).read();
    assert.strictEqual(stored.fetchedAt, '2027-01-03T00:00:00.000Z');
    assert.strictEqual(stored.etag, null);
    assert.strictEqual(stored.sourceUrl, null);
  } finally {
    removeDir(dir);
  }
});

test('corrupt, invalid, wrong-version and oversized cache files are ignored', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    fs.writeFileSync(file, 'not json');
    assert.strictEqual(catalogCache.create(dir).read(), null);
    fs.writeFileSync(file, JSON.stringify({ version: 1, catalog: { schemaVersion: 1 } }));
    assert.strictEqual(catalogCache.create(dir).read(), null);
    const invalidSchema = sampleCatalog();
    invalidSchema.repositories[0].extra = true;
    fs.writeFileSync(file, JSON.stringify({
      version: 1, sourceUrl: null, etag: null, fetchedAt: null, catalog: invalidSchema
    }));
    assert.strictEqual(catalogCache.create(dir).read(), null);
    fs.writeFileSync(file, JSON.stringify({ version: 2, catalog: sampleCatalog() }));
    assert.strictEqual(catalogCache.create(dir).read(), null);
    fs.writeFileSync(file, 'x'.repeat(catalogCache.MAX_FILE_BYTES + 1));
    assert.strictEqual(catalogCache.create(dir).read(), null);
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: sampleCatalog(), etag: null, fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: null
    }), true);
    assert.ok(catalogCache.create(dir).read(), 'a later valid write must replace an ignored cache');
  } finally {
    removeDir(dir);
  }
});

test('interrupted write keeps the previous valid cache', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: sampleCatalog(), etag: '"etag-1"', fetchedAt: '2027-01-01T00:00:00.000Z',
      sourceUrl: 'https://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json'
    }), true);
    const before = fs.readFileSync(file, 'utf8');
    const next = sampleCatalog();
    next.catalogVersion = '1.0.1';
    next.repositories[0].title = 'Updated Repo One';

    const interruptedRename = catalogCache.create(dir, {
      fs: fsWith({ renameSync: function () { throw new Error('simulated interruption before rename'); } })
    });
    assert.strictEqual(interruptedRename.write({
      catalog: next, etag: '"etag-2"', fetchedAt: '2027-01-02T00:00:00.000Z',
      sourceUrl: 'https://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json'
    }), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'previous cache must stay after a failed rename');
    assert.deepStrictEqual(tmpFiles(dir), [], 'temporary file must be cleaned up after a failed rename');

    const interruptedWrite = catalogCache.create(dir, {
      fs: fsWith({ writeFileSync: function () { throw new Error('simulated interrupted write'); } })
    });
    assert.strictEqual(interruptedWrite.write({
      catalog: next, etag: '"etag-2"', fetchedAt: '2027-01-02T00:00:00.000Z', sourceUrl: null
    }), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'previous cache must stay after a failed write');
    assert.deepStrictEqual(tmpFiles(dir), [], 'temporary file must be cleaned up after a failed write');

    const stillValid = catalogCache.create(dir).read();
    assert.strictEqual(stillValid.catalog.catalogVersion, '1.0.0');
    assert.strictEqual(stillValid.etag, '"etag-1"');
  } finally {
    removeDir(dir);
  }
});

test('invalid catalog is never written over a valid cache', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    const cache = catalogCache.create(dir);
    assert.strictEqual(cache.write({
      catalog: sampleCatalog(), etag: '"etag-1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: null
    }), true);
    const before = fs.readFileSync(file, 'utf8');
    const invalid = sampleCatalog();
    invalid.repositories[0].extra = true;
    assert.strictEqual(cache.write({
      catalog: invalid, etag: '"etag-2"', fetchedAt: '2027-01-02T00:00:00.000Z', sourceUrl: null
    }), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
    assert.strictEqual(cache.write({ catalog: null }), false);
    assert.strictEqual(cache.write(null), false);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
  } finally {
    removeDir(dir);
  }
});

function main() {
  for (const [name, fn] of tests) {
    fn();
    console.log('ok - ' + name);
  }
  console.log('all catalog-cache tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
