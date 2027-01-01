'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const githubCache = require('./github-cache');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-cache-'));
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

function main() {
  const dir = tempDir();
  try {
    const cache = githubCache.create(dir);
    const url = 'https://api.github.com/repos/dzooky/bmrmodz';
    assert.strictEqual(cache.get(url), null);
    cache.set(url, '"etag-1"', '{"stargazers_count":7}');
    assert.deepStrictEqual(cache.get(url), { etag: '"etag-1"', body: '{"stargazers_count":7}' });
    const file = path.join(dir, githubCache.FILE_NAME);
    assert.ok(fs.existsSync(file), 'cache file must be written');
    assert.strictEqual(fs.readdirSync(dir).filter(name => name.indexOf('.tmp') >= 0).length, 0,
      'cache write must not leave temporary files');

    const reloaded = githubCache.create(dir);
    assert.deepStrictEqual(reloaded.get(url), { etag: '"etag-1"', body: '{"stargazers_count":7}' });
    reloaded.remove(url);
    assert.strictEqual(reloaded.get(url), null);
    assert.strictEqual(githubCache.create(dir).get(url), null);

    // Invalid entries and oversized bodies are ignored without throwing.
    reloaded.set('https://api.github.com/x', '', 'body');
    reloaded.set('https://api.github.com/x', 'etag', 'x'.repeat(githubCache.MAX_BODY_CHARS + 1));
    assert.strictEqual(reloaded.get('https://api.github.com/x'), null);
    fs.writeFileSync(file, 'not json');
    assert.strictEqual(githubCache.create(dir).get(url), null);
    fs.writeFileSync(file, JSON.stringify({ version: 1, entries: { a: { etag: '"e"', body: 'b' } } }));
    assert.deepStrictEqual(githubCache.create(dir).get('a'), { etag: '"e"', body: 'b' });

    // More than MAX_ENTRIES keeps only the newest entries.
    const trimmed = githubCache.create(dir);
    for (let i = 0; i < githubCache.MAX_ENTRIES + 5; i++) {
      trimmed.set('https://api.github.com/r/' + i, '"e' + i + '"', '{}');
    }
    assert.strictEqual(trimmed.get('https://api.github.com/r/0'), null);
    assert.ok(trimmed.get('https://api.github.com/r/' + (githubCache.MAX_ENTRIES + 4)));

    // No dataDir: in-memory cache works for the current process without files.
    const empty = githubCache.create(null);
    empty.set(url, '"e"', '{}');
    assert.deepStrictEqual(empty.get(url), { etag: '"e"', body: '{}' });
  } finally {
    removeDir(dir);
  }
  console.log('ok - GitHub ETag cache persistence and limits');
  console.log('all github-cache tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
