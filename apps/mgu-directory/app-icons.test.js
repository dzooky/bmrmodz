'use strict';

const assert = require('assert').strict || require('assert');
const EventEmitter = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const appIcons = require('./app-icons');

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('stub png data')
]);

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mgd-icons-'));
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

function stubs() {
  return {
    decode: () => ({ stub: true }),
    rasterRuns: () => [{ x: 0, y: 0, width: 1, height: 1, color: 1 }]
  };
}

function repo(key, repository, channel) {
  return { key: key, type: 'github', repo: repository, channel: channel || 'branch:main' };
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('candidate icon paths include real standard and package locations', () => {
  const paths = appIcons.candidateIconPaths({ packageId: 'robertn_waze_cluster', version: '0.11.7' });
  assert.ok(paths.indexOf('apps/robertn_waze_cluster/icon.png') >= 0);
  assert.ok(paths.indexOf('app/robertn_waze_cluster/icon.png') >= 0);
  assert.ok(paths.indexOf('apps/robertn_waze_cluster/package/rhmiData/variantGroups/Common/images/robertn_waze_cluster_icon.png') >= 0);
  assert.ok(paths.indexOf('app/robertn_waze_cluster/robertn_waze_cluster@0.11.7/rhmiData/variantGroups/Common/images/robertn_waze_cluster_icon.png') >= 0);
  assert.deepStrictEqual(appIcons.candidateIconPaths({}), []);
});

test('original BMRMODZ bundled icons are used without fetching', async () => {
  const cacheDir = tempDir();
  try {
    let fetches = 0;
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: () => { fetches++; return Promise.reject(new Error('must not fetch')); }
    }));
    const result = await icons.resolve(repo('bmrmodz-dev', 'dzooky/bmrmodz'),
      { key: 'dpf', packageId: 'dpf', title: 'DPF Status' });
    assert.strictEqual(result.source, 'bundled');
    assert.strictEqual(result.file, 'catalog-icon-dpf-status.png');
    assert.strictEqual(fetches, 0);
    assert.ok(icons.runs('dpf', 56, 56), 'legacy icon must decode through the original bundled image path');
    const all = appIcons.LEGACY_BUNDLED_ICONS;
    assert.deepStrictEqual(Object.keys(all).sort(), [
      'app-update-manager', 'climate-comfort', 'data-native-provider', 'dpf', 'osa', 'spritmonitor'
    ]);
    for (const file of Object.values(all)) {
      assert.ok(fs.existsSync(path.join(__dirname, file)), 'bundled icon missing: ' + file);
    }
  } finally {
    removeDir(cacheDir);
  }
});

test('remote standard app icon downloads once, caches, and works on reload', async () => {
  const cacheDir = tempDir();
  try {
    const calls = [];
    const expected = 'https://raw.githubusercontent.com/bimmer-lab/apps/main/apps/cluster_themes/icon.png';
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        calls.push(url);
        if (url === expected) return Promise.resolve(PNG_BYTES);
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      }
    }));
    const repository = repo('bimmer-lab-apps', 'bimmer-lab/apps');
    const app = { key: 'cluster-themes', packageId: 'cluster_themes', version: '0.19.11' };
    const result = await icons.resolve(repository, app);
    assert.strictEqual(result.source, 'cache');
    assert.deepStrictEqual(calls, [expected]);
    assert.ok(icons.runs('cluster-themes', 56, 56));
    const cachedFile = path.join(cacheDir, 'bimmer-lab-apps__cluster-themes.png');
    assert.ok(fs.existsSync(cachedFile), 'icon must be cached in the app data directory');

    // Reload uses the cached file without another network request.
    const reloaded = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: () => { throw new Error('must not fetch cached icon'); }
    }));
    assert.ok(await reloaded.resolve(repository, app));
    assert.ok(reloaded.runs('cluster-themes', 56, 56));
  } finally {
    removeDir(cacheDir);
  }
});

test('package icons for iDrive Apps and CarPlay Map Cluster are found at real paths', async () => {
  const cacheDir = tempDir();
  try {
    const idriveUrl = 'https://raw.githubusercontent.com/robertnisipeanu/idrive-apps/main/apps/robertn_waze_cluster/package/rhmiData/variantGroups/Common/images/robertn_waze_cluster_icon.png';
    const idriveCalls = [];
    const idrive = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        idriveCalls.push(url);
        if (url === idriveUrl) return Promise.resolve(PNG_BYTES);
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      }
    }));
    const idriveRepo = repo('robertnisipeanu-idrive-apps', 'robertnisipeanu/idrive-apps');
    const idriveApp = { key: 'robertn-waze-cluster', packageId: 'robertn_waze_cluster', version: '0.11.7' };
    assert.strictEqual((await idrive.resolve(idriveRepo, idriveApp)).source, 'cache');
    assert.ok(idrive.runs('robertn-waze-cluster', 56, 56));
    assert.ok(idriveCalls.indexOf(idriveUrl) >= 0);

    const carplayUrl = 'https://raw.githubusercontent.com/isaakbruno2/carplay-map-cluster/main/app/carplay_map_toggle/carplay_map_toggle%400.1.0/rhmiData/variantGroups/Common/images/carplay_map_toggle_icon.png';
    const carplayCalls = [];
    const carplay = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        carplayCalls.push(url);
        if (url === carplayUrl) return Promise.resolve(PNG_BYTES);
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      }
    }));
    const carplayRepo = repo('isaakbruno2-carplay-map-cluster', 'isaakbruno2/carplay-map-cluster');
    const carplayApp = { key: 'carplay-map-toggle', packageId: 'carplay_map_toggle', version: '0.1.0' };
    assert.strictEqual((await carplay.resolve(carplayRepo, carplayApp)).source, 'cache');
    assert.ok(carplay.runs('carplay-map-toggle', 88, 88));
    assert.ok(carplayCalls.indexOf(carplayUrl) >= 0);
  } finally {
    removeDir(cacheDir);
  }
});

test('missing or invalid icons use the standard no-icon fallback without breaking others', async () => {
  const cacheDir = tempDir();
  try {
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        if (url.indexOf('good') >= 0) return Promise.resolve(PNG_BYTES);
        if (url.indexOf('invalid') >= 0) return Promise.resolve(Buffer.from('not a png'));
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      }
    }));
    const repository = repo('test-repo', 'owner/repo');
    const results = await icons.preload(repository, [
      { key: 'good', packageId: 'good' },
      { key: 'invalid', packageId: 'invalid' },
      { key: 'missing', packageId: 'missing' }
    ]);
    assert.strictEqual(results[0].source, 'cache');
    assert.strictEqual(results[1].failed, true);
    assert.strictEqual(results[2].failed, true);
    assert.ok(icons.runs('good', 56, 56));
    assert.strictEqual(icons.runs('invalid', 56, 56), null);
    assert.strictEqual(icons.runs('missing', 56, 56), null);
    assert.strictEqual(icons.runs('unknown', 56, 56), null);
    assert.strictEqual(fs.readdirSync(cacheDir).filter(name => name.indexOf('invalid') >= 0 || name.indexOf('missing') >= 0).length, 0);

    const noCache = appIcons.create(Object.assign(stubs(), { baseDir: __dirname, cacheDir: null }));
    const noCacheResult = await noCache.resolve(repository, { key: 'x', packageId: 'x' });
    assert.strictEqual(noCacheResult.failed, true);
    assert.strictEqual(noCache.runs('x', 56, 56), null);
  } finally {
    removeDir(cacheDir);
  }
});

test('default binary fetch reads PNG bytes and rejects HTTP errors', async () => {
  const fakeHttps = {
    request(options, callback) {
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.end = () => {
        const response = new EventEmitter();
        response.statusCode = options.path.indexOf('missing') >= 0 ? 404 : 200;
        response.resume = () => {};
        response.destroy = () => {};
        callback(response);
        if (response.statusCode === 200) {
          response.emit('data', PNG_BYTES);
          response.emit('end');
        }
      };
      req.destroy = () => {};
      return req;
    }
  };
  const ok = await appIcons.defaultFetchBinary('https://raw.githubusercontent.com/owner/repo/main/icon.png', { https: fakeHttps });
  assert.ok(Buffer.isBuffer(ok) && appIcons.isPngBuffer(ok));
  await assert.rejects(appIcons.defaultFetchBinary('https://raw.githubusercontent.com/owner/repo/main/missing.png', { https: fakeHttps }),
    error => error && error.status === 404);
});

test('remote icon requests pass the MGU uplink DNS lookup to the fetcher', async () => {
  const cacheDir = tempDir();
  try {
    const lookup = () => {};
    const seen = [];
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      lookup: lookup,
      fetchBinary: (url, options) => {
        seen.push({ url: url, lookup: options && options.lookup });
        if (url === 'https://raw.githubusercontent.com/PenguinDukeYDAuto/idrive7-EVAHUD/main/apps/eva_hud/icon.png') {
          return Promise.resolve(PNG_BYTES);
        }
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      }
    }));
    const result = await icons.resolve(repo('penguindukeydauto-idrive7-evahud', 'PenguinDukeYDAuto/idrive7-EVAHUD'),
      { key: 'eva-hud', packageId: 'eva_hud', title: 'EVA', version: '0.5.3' });
    assert.strictEqual(result.source, 'cache');
    assert.strictEqual(seen[0].url,
      'https://raw.githubusercontent.com/PenguinDukeYDAuto/idrive7-EVAHUD/main/apps/eva_hud/icon.png');
    assert.strictEqual(seen[0].lookup, lookup);
    assert.ok(icons.runs('eva-hud', 56, 56));
  } finally {
    removeDir(cacheDir);
  }
});

test('release asset icon fallback loads Hamad MGU Tools icons', async () => {
  const cacheDir = tempDir();
  try {
    const releaseApi = 'https://api.github.com/repos/noth4m4d/mgu-hamadstools/releases?per_page=20';
    const assetUrl = 'https://github.com/noth4m4d/mgu-hamadstools/releases/download/catalog/apm_airplay.png';
    const calls = [];
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        calls.push(url);
        if (url === assetUrl) return Promise.resolve(PNG_BYTES);
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      },
      fetchText: url => {
        if (url === releaseApi) {
          return Promise.resolve(JSON.stringify([{
            tag_name: 'catalog',
            assets: [{ name: 'apm_airplay.png', browser_download_url: assetUrl }]
          }]));
        }
        return Promise.reject(new Error('unexpected URL ' + url));
      }
    }));
    const hardRepo = repo('noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools');
    const result = await icons.resolve(hardRepo,
      { key: 'apm-airplay', packageId: 'apm_airplay', title: 'AirPlay', version: '1.0.6' });
    assert.strictEqual(result.source, 'cache');
    assert.ok(calls.indexOf('https://raw.githubusercontent.com/noth4m4d/mgu-hamadstools/main/apps/apm_airplay/icon.png') >= 0);
    assert.strictEqual(calls[calls.length - 1], assetUrl);
    assert.ok(icons.runs('apm-airplay', 56, 56));
  } finally {
    removeDir(cacheDir);
  }
});

test('release icon fallback reads the releases page when the GitHub API is unavailable', async () => {
  const cacheDir = tempDir();
  try {
    const assetUrl = 'https://github.com/noth4m4d/mgu-hamadstools/releases/download/catalog/wzc_wazecards.png';
    const seen = [];
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: url => {
        if (url === assetUrl) return Promise.resolve(PNG_BYTES);
        const error = new Error('404'); error.status = 404;
        return Promise.reject(error);
      },
      fetchText: url => {
        seen.push(url);
        if (url.indexOf('api.github.com') >= 0) {
          const error = new Error('GitHub request failed (HTTP 403)'); error.status = 403;
          return Promise.reject(error);
        }
        if (url === 'https://github.com/noth4m4d/mgu-hamadstools/releases') {
          return Promise.resolve('<a href="/noth4m4d/mgu-hamadstools/releases/tag/catalog">Catalog</a>');
        }
        if (url === 'https://github.com/noth4m4d/mgu-hamadstools/releases/expanded_assets/catalog') {
          return Promise.resolve('<a href="/noth4m4d/mgu-hamadstools/releases/download/catalog/wzc_wazecards.png">wzc_wazecards.png</a>');
        }
        return Promise.reject(new Error('unexpected URL ' + url));
      }
    }));
    const result = await icons.resolve(repo('noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools'),
      { key: 'wzc-wazecards', packageId: 'wzc_wazecards', title: 'Waze Cards', version: '1.0.1' });
    assert.strictEqual(result.source, 'cache');
    assert.ok(seen.indexOf('https://github.com/noth4m4d/mgu-hamadstools/releases') >= 0);
    assert.ok(icons.runs('wzc-wazecards', 56, 56));
  } finally {
    removeDir(cacheDir);
  }
});

test('release asset URLs outside the repository are rejected', async () => {
  const cacheDir = tempDir();
  try {
    let binaryCalls = 0;
    const icons = appIcons.create(Object.assign(stubs(), {
      baseDir: __dirname,
      cacheDir: cacheDir,
      fetchBinary: () => { binaryCalls++; return Promise.reject(new Error('404')); },
      fetchText: url => {
        if (url.indexOf('api.github.com') >= 0) {
          return Promise.resolve(JSON.stringify([{
            assets: [
              { name: 'apm_airplay.png', browser_download_url: 'https://evil.example/apm_airplay.png' },
              { name: 'apm_airplay.png', browser_download_url: 'http://github.com/noth4m4d/mgu-hamadstools/releases/download/catalog/apm_airplay.png' }
            ]
          }]));
        }
        return Promise.resolve('<html></html>');
      }
    }));
    const result = await icons.resolve(repo('noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools'),
      { key: 'apm-airplay', packageId: 'apm_airplay', version: '1.0.6' });
    assert.strictEqual(result.failed, true);
    assert.ok(binaryCalls > 0, 'raw repository icon paths are still attempted');
    assert.strictEqual(binaryCalls, 6, 'only the six raw GitHub icon candidate paths are requested');
  } finally {
    removeDir(cacheDir);
  }
});

test('default binary fetch uses the supplied lookup and follows HTTPS redirects', async () => {
  const lookup = () => {};
  const calls = [];
  const fakeHttps = {
    request(options, callback) {
      calls.push({ hostname: options.hostname, path: options.path, lookup: options.lookup });
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.end = () => {
        const response = new EventEmitter();
        response.resume = () => {};
        response.destroy = () => {};
        if (options.hostname === 'github.com') {
          response.statusCode = 302;
          response.headers = { location: 'https://release-assets.githubusercontent.com/asset/apm_airplay.png' };
          callback(response);
          return;
        }
        response.statusCode = 200;
        response.headers = {};
        callback(response);
        response.emit('data', PNG_BYTES);
        response.emit('end');
      };
      return req;
    }
  };
  const result = await appIcons.defaultFetchBinary(
    'https://github.com/owner/repo/releases/download/catalog/apm_airplay.png',
    { https: fakeHttps, lookup: lookup });
  assert.ok(Buffer.isBuffer(result) && appIcons.isPngBuffer(result));
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0].hostname, 'github.com');
  assert.strictEqual(calls[1].hostname, 'release-assets.githubusercontent.com');
  assert.strictEqual(calls[0].lookup, lookup);
  assert.strictEqual(calls[1].lookup, lookup);
});

test('default binary fetch rejects non-HTTPS redirects and redirect loops', async () => {
  function fakeHttpsFor(location) {
    return {
      request(options, callback) {
        const req = new EventEmitter();
        req.setTimeout = () => {};
        req.destroy = () => {};
        req.end = () => {
          const response = new EventEmitter();
          response.statusCode = 302;
          response.headers = { location: location };
          response.resume = () => {};
          response.destroy = () => {};
          callback(response);
        };
        return req;
      }
    };
  }
  await assert.rejects(appIcons.defaultFetchBinary(
    'https://github.com/owner/repo/releases/download/catalog/app.png',
    { https: fakeHttpsFor('http://github.com/owner/repo/app.png') }),
  error => /HTTPS/.test(error.message));
  await assert.rejects(appIcons.defaultFetchBinary(
    'https://github.com/owner/repo/releases/download/catalog/app.png',
    { https: fakeHttpsFor('https://github.com/owner/repo/releases/download/catalog/app.png') }),
  error => /loop/.test(error.message));
});

test('release page parsers ignore unrelated links', () => {
  const parsedRepo = { owner: 'noth4m4d', name: 'mgu-hamadstools' };
  assert.deepStrictEqual(
    appIcons.extractReleaseTags('<a href="/noth4m4d/mgu-hamadstools/releases/tag/catalog">x</a>' +
      '<a href="/other/repo/releases/tag/other">y</a>', parsedRepo),
    ['catalog']);
  assert.deepStrictEqual(
    appIcons.extractReleaseAssetUrls(
      '<a href="/noth4m4d/mgu-hamadstools/releases/download/catalog/apm_airplay.png">a</a>' +
      '<a href="/noth4m4d/mgu-hamadstools/releases/download/catalog/other.png">b</a>', parsedRepo, 'apm_airplay.png'),
    ['https://github.com/noth4m4d/mgu-hamadstools/releases/download/catalog/apm_airplay.png']);
});

function withNode8MkdirSync(run) {
  const realMkdirSync = fs.mkdirSync;
  let calls = 0;
  fs.mkdirSync = function (dir) {
    calls++;
    if (fs.existsSync(dir)) {
      const error = new Error("EEXIST: file already exists, mkdir '" + dir + "'");
      error.code = 'EEXIST';
      throw error;
    }
    return realMkdirSync.call(fs, dir);
  };
  return Promise.resolve().then(run).then(value => {
    fs.mkdirSync = realMkdirSync;
    return value;
  }, error => {
    fs.mkdirSync = realMkdirSync;
    throw error;
  }).then(result => {
    return { result: result, calls: calls };
  });
}

test('first and subsequent icons cache successfully without Node 8 recursive mkdir', async () => {
  const root = tempDir();
  const cacheDir = path.join(root, 'app-icons');
  try {
    let writes = 0;
    const outcome = await withNode8MkdirSync(async () => {
      const icons = appIcons.create(Object.assign(stubs(), {
        baseDir: __dirname,
        cacheDir: cacheDir,
        fetchBinary: () => { writes++; return Promise.resolve(PNG_BYTES); }
      }));
      const repository = repo('owner-apps', 'owner/apps');
      const apps = [
        { key: 'app-one', packageId: 'app_one', version: '1.0.0' },
        { key: 'app-two', packageId: 'app_two', version: '1.0.0' },
        { key: 'app-three', packageId: 'app_three', version: '1.0.0' }
      ];
      const first = await icons.resolve(repository, apps[0]);
      assert.strictEqual(first.source, 'cache');
      assert.ok(fs.statSync(cacheDir).isDirectory());
      assert.ok(fs.existsSync(path.join(cacheDir, 'owner-apps__app-one.png')));
      const second = await icons.resolve(repository, apps[1]);
      const third = await icons.resolve(repository, apps[2]);
      assert.strictEqual(second.source, 'cache');
      assert.strictEqual(third.source, 'cache');
      assert.strictEqual(writes, 3);
      for (const app of apps) {
        assert.ok(fs.existsSync(path.join(cacheDir, 'owner-apps__' + app.key + '.png')));
        assert.ok(icons.runs(app.key, 56, 56));
      }
      const reloaded = appIcons.create(Object.assign(stubs(), {
        baseDir: __dirname,
        cacheDir: cacheDir,
        fetchBinary: () => { throw new Error('cached icon must not be fetched again'); }
      }));
      for (const app of apps) {
        const cached = await reloaded.resolve(repository, app);
        assert.strictEqual(cached.source, 'cache');
        assert.ok(reloaded.runs(app.key, 56, 56));
      }
      return apps.length;
    });
    assert.strictEqual(outcome.result, 3);
    assert.strictEqual(outcome.calls, 1, 'cache directory is created once and reused');
    assert.strictEqual(fs.readdirSync(cacheDir).filter(name => name.indexOf('.tmp') >= 0).length, 0);
  } finally {
    removeDir(root);
  }
});

test('concurrent icon preload caches multiple different icons without mkdir races', async () => {
  const root = tempDir();
  const cacheDir = path.join(root, 'nested', 'app-icons');
  try {
    const repository = repo('multi-repo', 'owner/multi');
    const apps = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'].map(name => ({
      key: name,
      packageId: name,
      version: '1.0.0'
    }));
    const outcome = await withNode8MkdirSync(async () => {
      const icons = appIcons.create(Object.assign(stubs(), {
        baseDir: __dirname,
        cacheDir: cacheDir,
        fetchBinary: () => new Promise(resolve => setTimeout(() => resolve(PNG_BYTES), 5))
      }));
      const results = await icons.preload(repository, apps);
      assert.strictEqual(results.length, apps.length);
      results.forEach((result, index) => {
        assert.strictEqual(result.source, 'cache');
        assert.ok(icons.runs(apps[index].key, 88, 88));
      });
      return results.length;
    });
    assert.strictEqual(outcome.result, 5);
    assert.ok(outcome.calls >= 1, 'nested cache directory parents are created explicitly');
    const files = fs.readdirSync(cacheDir).filter(name => name.endsWith('.png')).sort();
    assert.strictEqual(files.length, 5);
    assert.strictEqual(fs.readdirSync(cacheDir).filter(name => name.indexOf('.tmp') >= 0).length, 0);
  } finally {
    removeDir(root);
  }
});

async function main() {
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok - ' + name);
  }
  console.log('all app-icons tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
