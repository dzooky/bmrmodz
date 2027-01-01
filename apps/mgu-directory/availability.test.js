'use strict';

const assert = require('assert').strict || require('assert');
const EventEmitter = require('events');
const availability = require('./availability');
const categories = require('./categories');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function repo(key, repository, type) {
  return {
    key,
    type: type || 'github',
    repo: repository === undefined ? 'dzooky/' + key : repository,
    categories: ['driving_data_diagnostics']
  };
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('GitHub API endpoint is the repository resource', () => {
  assert.strictEqual(availability.githubApiPath('dzooky/bmrmodz'), '/repos/dzooky/bmrmodz');
  assert.strictEqual(availability.githubApiPath('owner/repo.name'), '/repos/owner/repo.name');
  assert.strictEqual(availability.githubApiPath('bad'), null);
  assert.strictEqual(availability.githubApiPath('a/b/c'), null);
  assert.strictEqual(availability.githubApiPath(''), null);
  assert.strictEqual(availability.GITHUB_HOST, 'api.github.com');
});

test('status classification distinguishes availability and temporary errors', () => {
  assert.deepStrictEqual(availability.classifyStatus(200), { status: 'available', httpStatus: 200, stars: null });
  assert.deepStrictEqual(availability.classifyStatus(200, 607), { status: 'available', httpStatus: 200, stars: 607 });
  assert.deepStrictEqual(availability.classifyStatus(200, 0), { status: 'available', httpStatus: 200, stars: 0 });
  assert.deepStrictEqual(availability.classifyStatus(200, -1), { status: 'available', httpStatus: 200, stars: null });
  assert.deepStrictEqual(availability.classifyStatus(200, '5'), { status: 'available', httpStatus: 200, stars: null });
  assert.deepStrictEqual(availability.classifyStatus(200, 1.5), { status: 'available', httpStatus: 200, stars: null });
  assert.strictEqual(availability.normalizeStars(0), 0);
  assert.strictEqual(availability.normalizeStars(7), 7);
  assert.strictEqual(availability.normalizeStars(null), null);
  assert.strictEqual(availability.parseStars('{"stargazers_count":607}'), 607);
  assert.strictEqual(availability.parseStars('{"stargazers_count":0}'), 0);
  assert.strictEqual(availability.parseStars('{"stargazers_count":"607"}'), null);
  assert.strictEqual(availability.parseStars('not json'), null);
  assert.strictEqual(availability.parseStarCountFromHtml('{"stargazerCount":608,"watcherCount":0}'), 608);
  assert.strictEqual(availability.parseStarCountFromHtml('<span aria-label="1,234 users starred this repository">'), 1234);
  assert.strictEqual(availability.parseStarCountFromHtml('<html>no stars</html>'), null);
  assert.deepStrictEqual(availability.classifyStatus(404), { status: 'not_found', httpStatus: 404 });
  assert.strictEqual(availability.classifyStatus(403).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(403).code, 'rate_limit');
  assert.strictEqual(availability.classifyStatus(429).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(429).code, 'rate_limit');
  assert.strictEqual(availability.classifyStatus(500).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(500).code, 'server_error');
  assert.strictEqual(availability.classifyStatus(503).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(401).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(301).status, 'temporary_error');
  assert.strictEqual(availability.classifyStatus(undefined).status, 'temporary_error');
});

test('repository check classifies HTTP results and reads stars', async () => {
  const ok = await availability.checkGithubRepository('dzooky/demo', { request: () => Promise.resolve(200) });
  assert.deepStrictEqual(ok, { status: 'available', httpStatus: 200, stars: null });
  const withStars = await availability.checkGithubRepository('dzooky/demo', {
    request: () => Promise.resolve({ status: 200, stars: 607 })
  });
  assert.deepStrictEqual(withStars, { status: 'available', httpStatus: 200, stars: 607 });
  const zeroStars = await availability.checkGithubRepository('dzooky/demo', {
    request: () => Promise.resolve({ status: 200, stars: 0 })
  });
  assert.deepStrictEqual(zeroStars, { status: 'available', httpStatus: 200, stars: 0 });
  const badStars = await availability.checkGithubRepository('dzooky/demo', {
    request: () => Promise.resolve({ status: 200, stars: '607' })
  });
  assert.deepStrictEqual(badStars, { status: 'available', httpStatus: 200, stars: null });
  const missing = await availability.checkGithubRepository('dzooky/demo', { request: () => Promise.resolve(404) });
  assert.deepStrictEqual(missing, { status: 'not_found', httpStatus: 404 });
  const rate = await availability.checkGithubRepository('dzooky/demo', { request: () => Promise.resolve(403) });
  assert.strictEqual(rate.status, 'temporary_error');
  assert.strictEqual(rate.code, 'rate_limit');
  const limited = await availability.checkGithubRepository('dzooky/demo', { request: () => Promise.resolve(429) });
  assert.strictEqual(limited.status, 'temporary_error');
  assert.strictEqual(limited.code, 'rate_limit');
  const server = await availability.checkGithubRepository('dzooky/demo', { request: () => Promise.resolve(502) });
  assert.strictEqual(server.status, 'temporary_error');
  assert.strictEqual(server.code, 'server_error');
});

test('network errors and timeouts are temporary and never not_found', async () => {
  const refused = await availability.checkGithubRepository('dzooky/demo', {
    request: () => Promise.reject(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))
  });
  assert.strictEqual(refused.status, 'temporary_error');
  assert.strictEqual(refused.code, 'network');

  const dns = await availability.checkGithubRepository('dzooky/demo', {
    request: () => Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))
  });
  assert.strictEqual(dns.status, 'temporary_error');
  assert.strictEqual(dns.code, 'network');

  const pending = deferred();
  const timedOut = await availability.checkGithubRepository('dzooky/demo', {
    request: () => pending.promise,
    timeoutMs: 25
  });
  assert.strictEqual(timedOut.status, 'temporary_error');
  assert.strictEqual(timedOut.code, 'timeout');

  const syncThrow = await availability.checkGithubRepository('dzooky/demo', {
    request: () => { throw new Error('socket failure'); }
  });
  assert.strictEqual(syncThrow.status, 'temporary_error');
  assert.strictEqual(syncThrow.code, 'network');
});

test('default request uses lightweight GitHub endpoint, lookup and timeout', async () => {
  const calls = [];
  const responseBodies = {
    '/repos/dzooky/bmrmodz': JSON.stringify({ stargazers_count: 7 }),
    '/repos/robertnisipeanu/idrive-apps': JSON.stringify({ stargazers_count: 607 }),
    '/repos/dzooky/zero-stars': JSON.stringify({ stargazers_count: 0 }),
    '/repos/dzooky/bad-json': 'not json',
    '/repos/dzooky/no-stars': JSON.stringify({ full_name: 'dzooky/no-stars' })
  };
  const fakeHttps = {
    request(options, callback) {
      calls.push(options);
      const req = new EventEmitter();
      req.destroyed = false;
      req.setTimeout = (ms, fn) => { req.timeoutMs = ms; req.timeoutFn = fn; };
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = options.path.indexOf('dzooky/missing') >= 0 ? 404 : 200;
        response.resume = () => { response.resumed = true; };
        response.setEncoding = () => {};
        callback(response);
        if (response.statusCode === 200) {
          response.emit('data', responseBodies[options.path] || '{}');
          response.emit('end');
        }
      };
      req.destroy = () => { req.destroyed = true; };
      return req;
    }
  };
  const lookup = (host, options, callback) => callback(null, '127.0.0.1', 4);
  const result = await availability.defaultRequest('dzooky/bmrmodz', 4321, { https: fakeHttps, lookup: lookup });
  assert.deepStrictEqual(result, { status: 200, stars: 7 });
  assert.strictEqual(calls.length, 1);
  assert.strictEqual(calls[0].hostname, 'api.github.com');
  assert.strictEqual(calls[0].port, 443);
  assert.strictEqual(calls[0].method, 'GET');
  assert.strictEqual(calls[0].path, '/repos/dzooky/bmrmodz');
  assert.strictEqual(calls[0].agent, false);
  assert.strictEqual(calls[0].lookup, lookup);
  assert.strictEqual(calls[0].headers['User-Agent'], 'BMRMODZ-RepoExplorer/0.3.0');
  assert.ok(calls[0].headers['Accept'].indexOf('application/vnd.github') >= 0);

  assert.deepStrictEqual(await availability.defaultRequest('robertnisipeanu/idrive-apps', 4321, { https: fakeHttps }),
    { status: 200, stars: 607 });
  assert.deepStrictEqual(await availability.defaultRequest('dzooky/zero-stars', 4321, { https: fakeHttps }),
    { status: 200, stars: 0 });
  assert.deepStrictEqual(await availability.defaultRequest('dzooky/bad-json', 4321, { https: fakeHttps }),
    { status: 200, stars: null });
  assert.deepStrictEqual(await availability.defaultRequest('dzooky/no-stars', 4321, { https: fakeHttps }),
    { status: 200, stars: null });

  // checkGithubRepository forwards the injected HTTPS client and lookup.
  const viaCheck = await availability.checkGithubRepository('dzooky/bmrmodz', {
    https: fakeHttps, lookup: lookup, timeoutMs: 4321
  });
  assert.deepStrictEqual(viaCheck, { status: 'available', httpStatus: 200, stars: 7 });
  assert.strictEqual(calls[calls.length - 1].lookup, lookup);

  const missing = await availability.defaultRequest('dzooky/missing', 4321, { https: fakeHttps });
  assert.deepStrictEqual(missing, { status: 404, stars: null });

  // Conditional request revalidates ETag and uses cached body on 304.
  let conditionalHeaders = null;
  const cachedBody = JSON.stringify({ stargazers_count: 608 });
  const fake304 = {
    request(options, callback) {
      conditionalHeaders = options.headers;
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = 304;
        response.resume = () => {};
        response.setEncoding = () => {};
        callback(response);
      };
      req.destroy = () => {};
      return req;
    }
  };
  const cached = await availability.defaultRequest('dzooky/bmrmodz', 100, {
    https: fake304,
    cache: {
      get: () => ({ etag: '"repo-v1"', body: cachedBody }),
      set: () => { throw new Error('304 must not overwrite the cache'); },
      remove: () => { throw new Error('304 must not remove the cache'); }
    }
  });
  assert.deepStrictEqual(cached, { status: 200, stars: 608 });
  assert.strictEqual(conditionalHeaders['If-None-Match'], '"repo-v1"');

  // Socket timeout rejects with ETIMEDOUT and destroys the request.
  let requestRef;
  const slowHttps = {
    request(options, callback) {
      requestRef = new EventEmitter();
      requestRef.setTimeout = (ms, fn) => { requestRef.timeoutFn = fn; };
      requestRef.end = () => {};
      requestRef.destroy = () => { requestRef.destroyed = true; };
      return requestRef;
    }
  };
  const resultPromise = availability.defaultRequest('dzooky/slow', 100, { https: slowHttps });
  await new Promise(resolve => setImmediate(resolve));
  requestRef.timeoutFn();
  await assert.rejects(resultPromise, error => error && error.code === 'ETIMEDOUT');
  assert.strictEqual(requestRef.destroyed, true);

  await assert.rejects(availability.defaultRequest('invalid', 100, { https: fakeHttps }), /invalid GitHub repository/);
});

test('rate-limited API falls back to live GitHub page for current stars', async () => {
  const requests = [];
  const fakeHttps = {
    request(options, callback) {
      requests.push(options.hostname + options.path);
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.end = () => {
        const response = new EventEmitter();
        response.resume = () => {};
        response.setEncoding = () => {};
        if (options.hostname === 'api.github.com') {
          response.statusCode = 403;
          callback(response);
        } else if (options.hostname === 'github.com') {
          response.statusCode = 200;
          response.headers = {};
          callback(response);
          response.emit('data', '<script>{"payload":{"stargazerCount":181,"watcherCount":2}}</script>');
          response.emit('end');
        } else {
          response.statusCode = 404;
          callback(response);
        }
      };
      req.destroy = () => {};
      return req;
    }
  };
  // defaultRequest passes the injected https client through to the web fallback.
  const result = await availability.defaultRequest('bimmer-lab/apps', 500, { https: fakeHttps });
  assert.deepStrictEqual(result, { status: 200, stars: 181 });
  assert.ok(requests.indexOf('api.github.com/repos/bimmer-lab/apps') >= 0);
  assert.ok(requests.indexOf('github.com/bimmer-lab/apps') >= 0);
});

test('mixed results keep checking independently and deduplicate per startup', async () => {
  const requestCalls = [];
  const repos = [
    repo('available', 'dzooky/available'),
    repo('missing', 'dzooky/missing'),
    repo('offline', 'dzooky/offline'),
    repo('slow', 'dzooky/slow'),
    repo('limited', 'dzooky/limited'),
    repo('broken', 'dzooky/broken'),
    repo('duplicate-key', 'dzooky/available'),
    repo('same-source', 'dzooky/available'),
    repo('https-source', null, 'https')
  ];
  const outcomes = {};
  const request = (name) => {
    requestCalls.push(name);
    if (name === 'dzooky/available') return Promise.resolve(200);
    if (name === 'dzooky/missing') return Promise.resolve(404);
    if (name === 'dzooky/offline') return Promise.reject(Object.assign(new Error('ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    if (name === 'dzooky/slow') return new Promise(() => {});
    if (name === 'dzooky/limited') return Promise.resolve(403);
    if (name === 'dzooky/broken') return Promise.resolve(500);
    return Promise.resolve(200);
  };
  const results = await availability.checkRepositories(repos, {
    request: request,
    timeoutMs: 30,
    concurrency: 4,
    onResult: (repository, outcome) => { outcomes[repository.key] = outcome; }
  });
  assert.strictEqual(results.available.status, 'available');
  assert.strictEqual(results.missing.status, 'not_found');
  assert.deepStrictEqual(results['duplicate-key'], results.available);
  assert.deepStrictEqual(results['same-source'], results.available);
  assert.strictEqual(results.offline.status, 'temporary_error');
  assert.strictEqual(results.slow.status, 'temporary_error');
  assert.strictEqual(results.slow.code, 'timeout');
  assert.strictEqual(results.limited.status, 'temporary_error');
  assert.strictEqual(results.broken.status, 'temporary_error');
  assert.strictEqual(results['https-source'].status, 'available');
  assert.strictEqual(results['https-source'].skipped, true);
  assert.strictEqual(outcomes.missing.status, 'not_found');
  assert.strictEqual(outcomes.offline.status, 'temporary_error');

  // Each GitHub source is requested exactly once; 404 is never retried.
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/available').length, 1);
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/missing').length, 1);
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/offline').length, 1);
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/slow').length, 1);
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/limited').length, 1);
  assert.strictEqual(requestCalls.filter(name => name === 'dzooky/broken').length, 1);
  assert.strictEqual(requestCalls.length, 6);
});

test('concurrency is bounded and runs requests in parallel', async () => {
  const repos = [];
  for (let i = 0; i < 12; i++) repos.push(repo('repo-' + i));
  let active = 0;
  let maxActive = 0;
  const seen = new Set();
  const started = [];
  const request = name => {
    seen.add(name);
    active++;
    maxActive = Math.max(maxActive, active);
    started.push(name);
    return new Promise(resolve => setTimeout(() => {
      active--;
      resolve(200);
    }, 5));
  };
  const results = await availability.checkRepositories(repos, {
    request: request,
    timeoutMs: 500,
    concurrency: 3
  });
  assert.strictEqual(seen.size, 12);
  assert.strictEqual(Object.keys(results).length, 12);
  assert.ok(maxActive <= 3, 'max active requests ' + maxActive + ' exceeded concurrency');
  assert.ok(maxActive >= 2, 'requests did not run in parallel');
  for (const item of repos) assert.strictEqual(results[item.key].status, 'available');

  // Excessive concurrency is clamped to the module maximum.
  let maxClamped = 0;
  let activeClamped = 0;
  const many = [];
  for (let i = 0; i < availability.MAX_CONCURRENCY + 4; i++) many.push(repo('clamp-' + i));
  await availability.checkRepositories(many, {
    timeoutMs: 500,
    concurrency: 1000,
    request: () => {
      activeClamped++;
      maxClamped = Math.max(maxClamped, activeClamped);
      return new Promise(resolve => setTimeout(() => { activeClamped--; resolve(200); }, 2));
    }
  });
  assert.ok(maxClamped <= availability.MAX_CONCURRENCY, 'concurrency was not clamped');
});

test('a failing request does not interrupt other repositories', async () => {
  const repos = [repo('a'), repo('b'), repo('c')];
  const request = name => {
    if (name === 'dzooky/a') throw new Error('unexpected synchronous failure');
    if (name === 'dzooky/b') return Promise.resolve(200);
    return Promise.resolve(404);
  };
  const results = await availability.checkRepositories(repos, { request: request, concurrency: 2, timeoutMs: 100 });
  assert.strictEqual(results.a.status, 'temporary_error');
  assert.strictEqual(results.b.status, 'available');
  assert.strictEqual(results.c.status, 'not_found');
});

test('temporary errors preserve visibility and only explicit 404 hides', () => {
  let visibility = {};
  visibility = availability.applyVisibilityResult(visibility, 'available', { status: 'available' });
  assert.strictEqual(visibility.available, true);
  visibility = availability.applyVisibilityResult(visibility, 'missing', { status: 'not_found' });
  assert.strictEqual(visibility.missing, false);
  visibility = availability.applyVisibilityResult(visibility, 'network', { status: 'temporary_error', code: 'network' });
  assert.strictEqual(Object.prototype.hasOwnProperty.call(visibility, 'network'), false);
  visibility = availability.applyVisibilityResult(visibility, 'missing', { status: 'temporary_error', code: 'rate_limit' });
  assert.strictEqual(visibility.missing, false, 'temporary error keeps previous hidden state');
  visibility = availability.applyVisibilityResult(visibility, 'missing', { status: 'available' });
  assert.strictEqual(visibility.missing, true, 'available restores visibility');

  const all = [repo('one'), repo('two'), repo('three')];
  const state = { two: false, three: true };
  const visible = availability.filterVisibleRepositories(all, state);
  assert.deepStrictEqual(visible.map(item => item.key), ['one', 'three']);
  assert.strictEqual(all.length, 3, 'original repository list is not modified');
  assert.strictEqual(visible[0], all[0], 'repositories are passed through untouched');
  assert.deepStrictEqual(availability.filterVisibleRepositories(all, {}).map(item => item.key), ['one', 'two', 'three']);
  assert.deepStrictEqual(availability.filterVisibleRepositories(null, {}), []);
});

test('category filters combine with availability filtering without duplicates', () => {
  const repositories = [
    { key: 'multi', categories: ['driving_data_diagnostics', 'vehicle_functions', 'instrument_cluster_hud'] },
    { key: 'missing', categories: ['driving_data_diagnostics', 'vehicle_functions'] },
    { key: 'media', categories: ['media_streaming'] }
  ];
  const visibility = { missing: false };
  const visible = availability.filterVisibleRepositories(repositories, visibility);
  assert.deepStrictEqual(visible.map(item => item.key), ['multi', 'media']);

  const filter = (selection) => categories.filterRepositories(visible, selection).map(item => item.key);
  assert.deepStrictEqual(filter(categories.DEFAULT_FILTERS), ['multi', 'media']);
  assert.deepStrictEqual(filter(['driving_data_diagnostics']), ['multi']);
  assert.deepStrictEqual(filter(['vehicle_functions']), ['multi']);
  assert.deepStrictEqual(filter(['instrument_cluster_hud']), ['multi']);
  assert.deepStrictEqual(filter(['media_streaming']), ['media']);
  assert.deepStrictEqual(filter(['games']), []);
  assert.deepStrictEqual(filter(['games', 'media_streaming']), ['media']);
  assert.deepStrictEqual(filter([]), [], 'all categories disabled shows nothing');
  for (const meta of categories.FILTERS) {
    const result = filter([meta.id]);
    assert.strictEqual(new Set(result).size, result.length, meta.id + ' returned duplicates');
  }
  const allCategoriesResult = filter(categories.DEFAULT_FILTERS);
  assert.strictEqual(new Set(allCategoriesResult).size, allCategoriesResult.length, 'multi-select returned duplicates');
  assert.deepStrictEqual(categories.filterRepositories(repositories, categories.DEFAULT_FILTERS).map(item => item.key),
    ['multi', 'missing', 'media'], 'availability filtering does not mutate catalog data');
});

test('uplink lookup falls back to the system resolver without a lease', done => {
  const lookup = availability.uplinkLookup('/definitely/missing/dir');
  lookup('localhost', { all: false }, (error, address, family) => {
    try {
      assert.strictEqual(error, null);
      assert.ok(address === '127.0.0.1' || address === '::1', 'unexpected address ' + address);
      done();
    } catch (assertionError) {
      done(assertionError);
    }
  });
});

async function main() {
  for (const [name, fn] of tests) {
    if (fn.length > 0) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('test timed out: ' + name)), 3000);
        const finish = error => {
          clearTimeout(timer);
          if (error) reject(error); else resolve();
        };
        try { fn(finish); } catch (error) { finish(error); }
      });
    } else {
      await fn();
    }
    console.log('ok - ' + name);
  }
  console.log('all availability tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
