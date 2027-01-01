'use strict';

const assert = require('assert').strict || require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const catalog = require('./catalog');
const catalogCache = require('./catalog-cache');
const catalogSync = require('./catalog-sync');
const discovery = require('./discovery');
const catalogData = require('./catalog-data');

const CATALOG_URL = 'https://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-catalog-sync-'));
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

function fakeHttps(plans) {
  const calls = [];
  const list = Array.isArray(plans) ? plans.slice() : [plans];
  return {
    calls: calls,
    request(options, callback) {
      const index = Math.min(calls.length, list.length - 1);
      const plan = list[index];
      calls.push({ hostname: options.hostname, path: options.path, headers: options.headers });
      const req = new EventEmitter();
      let timeoutCallback = null;
      req.setTimeout = function (ms, cb) { timeoutCallback = cb; };
      req.destroy = function () {};
      req.end = function () {
        if (plan.requestError) {
          req.emit('error', plan.requestError);
          return;
        }
        if (plan.timeout) {
          if (timeoutCallback) timeoutCallback();
          return;
        }
        const response = new EventEmitter();
        response.statusCode = plan.statusCode;
        response.headers = plan.headers || {};
        response.resume = function () {};
        response.setEncoding = function () {};
        response.destroy = function () {};
        callback(response);
        if (typeof plan.body === 'string') {
          response.emit('data', plan.body);
          response.emit('end');
        }
      };
      return req;
    }
  };
}

const tests = [];

function test(name, fn) {
  tests.push([name, fn]);
}

test('catalog URL is the stable GitHub Release catalog asset', () => {
  assert.strictEqual(catalogSync.CATALOG_URL, CATALOG_URL);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl(CATALOG_URL), true);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl('http://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json'), false);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl('https://raw.githubusercontent.com/dzooky/bmrmodz/main/catalog.json'), false);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl('https://evil.example/catalog.json'), false);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl('https://user:secret@github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json'), false);
  assert.strictEqual(catalogSync.isAllowedCatalogUrl('not a url'), false);
  assert.strictEqual(catalogSync.isAllowedRedirectUrl('https://release-assets.githubusercontent.com/asset/catalog.json?token=1'), true);
  assert.strictEqual(catalogSync.isAllowedRedirectUrl('https://objects.githubusercontent.com/asset/catalog.json'), true);
  assert.strictEqual(catalogSync.isAllowedRedirectUrl('https://evil.example/catalog.json'), false);
  assert.strictEqual(catalogSync.isAllowedRedirectUrl('http://release-assets.githubusercontent.com/asset/catalog.json'), false);
});

test('fetch sends no conditional header without an ETag and follows GitHub asset redirects', async () => {
  const https = fakeHttps([
    { statusCode: 302, headers: { location: 'https://release-assets.githubusercontent.com/asset/catalog.json?token=1' } },
    { statusCode: 200, headers: { etag: '"manifest-v1"' }, body: JSON.stringify(sampleCatalog()) }
  ]);
  const result = await catalogSync.fetchCatalog(CATALOG_URL, { https: https, lookup: function () {} });
  assert.strictEqual(result.status, 'ok');
  assert.strictEqual(result.httpStatus, 200);
  assert.strictEqual(result.etag, '"manifest-v1"');
  assert.deepStrictEqual(JSON.parse(result.body), sampleCatalog());
  assert.deepStrictEqual(https.calls.map(call => call.hostname), ['github.com', 'release-assets.githubusercontent.com']);
  assert.strictEqual(https.calls[0].headers['If-None-Match'], undefined);
});

test('fetch sends If-None-Match and reports HTTP 304', async () => {
  const https = fakeHttps({ statusCode: 304 });
  const result = await catalogSync.fetchCatalog(CATALOG_URL, { https: https, etag: '"manifest-v1"' });
  assert.deepStrictEqual(result, { status: 'not_modified', httpStatus: 304 });
  assert.strictEqual(https.calls[0].headers['If-None-Match'], '"manifest-v1"');
});

test('fetch rejects foreign hosts, unsafe redirects, loops and oversized bodies', async () => {
  const blocked = await catalogSync.fetchCatalog(
    'https://raw.githubusercontent.com/dzooky/bmrmodz/main/catalog.json',
    { https: fakeHttps({ statusCode: 200, body: '{}' }) });
  assert.strictEqual(blocked.status, 'error');
  assert.strictEqual(blocked.code, 'blocked_host');

  const redirectHttps = fakeHttps({ statusCode: 302, headers: { location: 'https://evil.example/catalog.json' } });
  const redirected = await catalogSync.fetchCatalog(CATALOG_URL, { https: redirectHttps });
  assert.strictEqual(redirected.status, 'error');
  assert.strictEqual(redirected.code, 'unsafe_redirect');
  assert.strictEqual(redirectHttps.calls.length, 1, 'unsafe redirect target must never be requested');

  const insecureHttps = fakeHttps({ statusCode: 302, headers: { location: 'http://release-assets.githubusercontent.com/asset/catalog.json' } });
  assert.strictEqual((await catalogSync.fetchCatalog(CATALOG_URL, { https: insecureHttps })).code, 'unsafe_redirect');

  const loopHttps = fakeHttps({ statusCode: 302, headers: { location: CATALOG_URL } });
  assert.strictEqual((await catalogSync.fetchCatalog(CATALOG_URL, { https: loopHttps })).code, 'redirect_loop');

  const tooLargeHttps = fakeHttps({ statusCode: 200, body: 'x'.repeat(catalogSync.MAX_MANIFEST_BYTES + 1) });
  assert.strictEqual((await catalogSync.fetchCatalog(CATALOG_URL, { https: tooLargeHttps })).code, 'too_large');

  const serverError = await catalogSync.fetchCatalog(CATALOG_URL, { https: fakeHttps({ statusCode: 503 }) });
  assert.strictEqual(serverError.status, 'error');
  assert.strictEqual(serverError.code, 'http_error');
  assert.strictEqual(serverError.httpStatus, 503);

  assert.strictEqual((await catalogSync.fetchCatalog(CATALOG_URL, { https: fakeHttps({ statusCode: 404 }) })).code, 'not_found');
  assert.strictEqual((await catalogSync.fetchCatalog(CATALOG_URL, { https: fakeHttps({ statusCode: 403 }) })).code, 'rate_limited');

  const network = await catalogSync.fetchCatalog(CATALOG_URL, { https: fakeHttps({ requestError: new Error('ENETUNREACH') }) });
  assert.strictEqual(network.status, 'error');
  assert.strictEqual(network.code, 'network');
});

test('fetch reports timeouts', async () => {
  const https = fakeHttps({ timeout: true });
  const result = await catalogSync.fetchCatalog(CATALOG_URL, { https: https, timeoutMs: 50 });
  assert.strictEqual(result.status, 'error');
  assert.strictEqual(result.code, 'timeout');
});

test('manifest parsing validates JSON and the existing catalog schema', () => {
  assert.deepStrictEqual(catalogSync.parseManifest('not json'), { ok: false, code: 'invalid_json' });
  assert.deepStrictEqual(catalogSync.parseManifest(''), { ok: false, code: 'invalid_json' });
  const arrayErrors = catalogSync.parseManifest('[]');
  assert.strictEqual(arrayErrors.ok, false);
  assert.strictEqual(arrayErrors.code, 'invalid_schema');

  const ok = catalogSync.parseManifest(JSON.stringify(sampleCatalog()));
  assert.strictEqual(ok.ok, true);
  assert.deepStrictEqual(ok.catalog, sampleCatalog());

  const unknownField = sampleCatalog();
  unknownField.repositories[0].extra = true;
  const rejected = catalogSync.parseManifest(JSON.stringify(unknownField));
  assert.strictEqual(rejected.ok, false);
  assert.strictEqual(rejected.code, 'invalid_schema');
  assert.ok(rejected.errors.some(error => error.indexOf('repositories[0].extra is not a catalog field') >= 0));

  const unknownTop = sampleCatalog();
  unknownTop.something = 1;
  const topRejected = catalogSync.parseManifest(JSON.stringify(unknownTop));
  assert.strictEqual(topRejected.code, 'invalid_schema');
  assert.ok(topRejected.errors.some(error => error.indexOf('catalog.something is not a catalog field') >= 0));

  const tooLarge = catalogSync.parseManifest('{"x":"' + 'a'.repeat(catalogSync.MAX_MANIFEST_BYTES) + '"}');
  assert.deepStrictEqual(tooLarge, { ok: false, code: 'too_large' });
});

test('first launch without cache uses the bundled catalog', () => {
  const dir = tempDir();
  try {
    const startup = catalogSync.startupCatalog({ cache: catalogCache.create(dir) });
    assert.strictEqual(startup.source, 'bundled');
    assert.strictEqual(startup.catalog, catalog.bundledData());
    const built = catalog.buildWithApplications(startup.catalog, []);
    assert.strictEqual(built.listRepositories().length, 30, 'bundled fallback must keep the original 30 repositories');
    assert.strictEqual(built.development, true);
    assert.strictEqual(built.listApplications().length, 0);
  } finally {
    removeDir(dir);
  }
});

test('valid local cache is used at startup', () => {
  const dir = tempDir();
  try {
    const cached = sampleCatalog();
    cached.catalogVersion = '9.9.9';
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: cached, etag: '"etag-1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: catalogSync.CATALOG_URL
    }), true);
    const startup = catalogSync.startupCatalog({ cache: catalogCache.create(dir) });
    assert.strictEqual(startup.source, 'cache');
    assert.deepStrictEqual(startup.catalog, cached);
    assert.strictEqual(startup.entry.etag, '"etag-1"');
    const built = catalog.buildWithApplications(startup.catalog, []);
    assert.strictEqual(built.listRepositories().length, 1);
    assert.strictEqual(built.catalogVersion, '9.9.9');
  } finally {
    removeDir(dir);
  }
});

test('corrupt cache and cache for another catalog URL fall back to bundled data', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    fs.writeFileSync(file, '{broken');
    assert.strictEqual(catalogSync.startupCatalog({ cache: catalogCache.create(dir) }).source, 'bundled');
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: sampleCatalog(), etag: '"e"', fetchedAt: '2027-01-01T00:00:00.000Z',
      sourceUrl: 'https://github.com/other/repo/releases/download/catalog/catalog.json'
    }), true);
    assert.strictEqual(catalogSync.startupCatalog({ cache: catalogCache.create(dir) }).source, 'bundled');
  } finally {
    removeDir(dir);
  }
});

test('successful external catalog load updates the cache and returns the catalog', async () => {
  const dir = tempDir();
  try {
    const manifest = sampleCatalog();
    const https = fakeHttps({ statusCode: 200, headers: { etag: '"manifest-v1"' }, body: JSON.stringify(manifest) });
    const result = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: https,
      now: () => '2027-01-02T03:04:05.000Z'
    });
    assert.strictEqual(result.status, 'updated');
    assert.deepStrictEqual(result.catalog, manifest);
    assert.strictEqual(result.etag, '"manifest-v1"');
    assert.strictEqual(result.stored, true);
    const cached = catalogCache.create(dir).read();
    assert.strictEqual(cached.sourceUrl, catalogSync.CATALOG_URL);
    assert.strictEqual(cached.etag, '"manifest-v1"');
    assert.strictEqual(cached.fetchedAt, '2027-01-02T03:04:05.000Z');
    assert.deepStrictEqual(cached.catalog, manifest);
    assert.strictEqual(catalogSync.startupCatalog({ cache: catalogCache.create(dir) }).source, 'cache');
    const built = catalog.buildWithApplications(result.catalog, []);
    assert.strictEqual(built.getRepository('repo-one').title, 'Repo One');
    assert.strictEqual(built.listApplications().length, 0);
  } finally {
    removeDir(dir);
  }
});

test('HTTP 304 keeps the current cached catalog untouched', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: sampleCatalog(), etag: '"manifest-v1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: catalogSync.CATALOG_URL
    }), true);
    const before = fs.readFileSync(file, 'utf8');
    const https = fakeHttps({ statusCode: 304 });
    const result = await catalogSync.syncCatalog({ cache: catalogCache.create(dir), https: https });
    assert.strictEqual(result.status, 'not_modified');
    assert.strictEqual(result.cached, true);
    assert.strictEqual(https.calls[0].headers['If-None-Match'], '"manifest-v1"');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'HTTP 304 must not rewrite the cache');
    const startup = catalogSync.startupCatalog({ cache: catalogCache.create(dir) });
    assert.strictEqual(startup.source, 'cache');
    assert.strictEqual(startup.catalog.catalogVersion, '1.0.0');
  } finally {
    removeDir(dir);
  }
});

test('unavailable server keeps the last valid cached catalog', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    const manifest = sampleCatalog();
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: manifest, etag: '"manifest-v1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: catalogSync.CATALOG_URL
    }), true);
    const before = fs.readFileSync(file, 'utf8');

    const offline = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: fakeHttps({ requestError: new Error('ENETUNREACH') })
    });
    assert.strictEqual(offline.status, 'unavailable');
    assert.strictEqual(offline.code, 'network');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);

    const timeout = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: fakeHttps({ timeout: true }),
      timeoutMs: 40
    });
    assert.strictEqual(timeout.status, 'unavailable');
    assert.strictEqual(timeout.code, 'timeout');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);

    const serverError = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: fakeHttps({ statusCode: 500 })
    });
    assert.strictEqual(serverError.status, 'unavailable');
    assert.strictEqual(serverError.httpStatus, 500);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);

    assert.deepStrictEqual(catalogSync.startupCatalog({ cache: catalogCache.create(dir) }).catalog, manifest);
  } finally {
    removeDir(dir);
  }
});

test('invalid JSON and invalid schema never touch the cache', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, catalogCache.FILE_NAME);
    assert.strictEqual(catalogCache.create(dir).write({
      catalog: sampleCatalog(), etag: '"manifest-v1"', fetchedAt: '2027-01-01T00:00:00.000Z', sourceUrl: catalogSync.CATALOG_URL
    }), true);
    const before = fs.readFileSync(file, 'utf8');

    const badJson = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: fakeHttps({ statusCode: 200, headers: { etag: '"bad"' }, body: '{"schemaVersion": 1, ' })
    });
    assert.strictEqual(badJson.status, 'invalid');
    assert.strictEqual(badJson.code, 'invalid_json');
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'invalid JSON must not overwrite the valid cache');

    const unknownFields = sampleCatalog();
    unknownFields.repositories[0].extra = true;
    const badSchema = await catalogSync.syncCatalog({
      cache: catalogCache.create(dir),
      https: fakeHttps({ statusCode: 200, headers: { etag: '"bad"' }, body: JSON.stringify(unknownFields) })
    });
    assert.strictEqual(badSchema.status, 'invalid');
    assert.strictEqual(badSchema.code, 'invalid_schema');
    assert.ok(badSchema.errors.some(error => error.indexOf('repositories[0].extra is not a catalog field') >= 0));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'invalid schema must not overwrite the valid cache');

    const spy = {
      read: () => null,
      write: () => { throw new Error('invalid data must never be written'); }
    };
    const noCache = await catalogSync.syncCatalog({
      cache: spy,
      https: fakeHttps({ statusCode: 200, body: 'not json' })
    });
    assert.strictEqual(noCache.status, 'invalid');
    assert.strictEqual(noCache.code, 'invalid_json');
  } finally {
    removeDir(dir);
  }
});

test('existing application discovery and runtime merge stay unchanged', async () => {
  const manifest = sampleCatalog();
  const repository = {
    key: manifest.repositories[0].key,
    type: 'github',
    repo: 'Owner/Repo',
    channel: 'branch:main'
  };
  const files = {};
  files['https://raw.githubusercontent.com/Owner/Repo/main/mgu-repo.json'] = JSON.stringify({
    schema: 1,
    components: [{ id: 'demo_app', kind: 'app', path: 'apps/demo_app', mguHmi: ['ID7'] }]
  });
  files['https://raw.githubusercontent.com/Owner/Repo/main/apps/demo_app/app.json'] = JSON.stringify({
    id: 'demo_app', title: 'Demo App', description: 'Demo application.', version: '1.2.3'
  });
  const discovered = await discovery.discoverRepositoryApplications(repository, {
    fetchText: url => {
      if (Object.prototype.hasOwnProperty.call(files, url)) return Promise.resolve(files[url]);
      const error = new Error('not found');
      error.status = 404;
      return Promise.reject(error);
    }
  });
  assert.strictEqual(discovered.ok, true);
  assert.strictEqual(discovered.applications.length, 1);
  assert.strictEqual(discovered.applications[0].key, 'demo-app');
  assert.strictEqual(discovered.applications[0].version, '1.2.3');
  const merged = catalog.buildWithApplications(manifest, discovered.applications.map(app =>
    Object.assign({}, app, { repositoryKey: repository.key })));
  assert.strictEqual(merged.listRepositories().length, 1);
  assert.strictEqual(merged.listApplications('repo-one').length, 1);
  assert.strictEqual(merged.getApplication('demo-app').title, 'Demo App');
  assert.strictEqual(merged.getRepositoryForApplication('demo-app').key, 'repo-one');
});

test('published repository manifest matches the bundled repository list', () => {
  const manifestPath = path.join(__dirname, '..', '..', 'catalog', 'catalog.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  assert.deepStrictEqual(catalog.validateCatalog(manifest), []);
  assert.strictEqual(manifest.schemaVersion, 1);
  assert.strictEqual(manifest.catalogId, 'bmrmodz-mgu-catalog');
  assert.strictEqual(manifest.development, false);
  assert.strictEqual(manifest.applications.length, 0);
  assert.strictEqual(manifest.repositories.length, 30);
  assert.deepStrictEqual(manifest.repositories, catalogData.repositories,
    'external manifest must keep all 30 bundled repositories and metadata unchanged');
  const built = catalog.buildWithApplications(manifest, []);
  assert.strictEqual(built.listRepositories().length, 30);
  assert.strictEqual(built.listApplications().length, 0);
  assert.strictEqual(built.catalogId, 'bmrmodz-mgu-catalog');
});

async function main() {
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok - ' + name);
  }
  console.log('all catalog-sync tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
