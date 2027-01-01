'use strict';

const assert = require('assert').strict || require('assert');
const EventEmitter = require('events');
const discovery = require('./discovery');

function repo(key, repository) {
  return {
    key: key || 'test-repo',
    type: 'github',
    repo: repository === undefined ? 'dzooky/bmrmodz' : repository,
    channel: 'branch:main'
  };
}

function manifestText(path, file) {
  return JSON.stringify({
    schema: 1,
    apps: { path: path || 'apps/*', manifest: file || 'app.json', mguHmi: ['ID7'] }
  });
}

function appText(id, title, version) {
  return JSON.stringify({
    id: id,
    title: title || id,
    description: 'Description for ' + id,
    version: version || '1.2.3'
  });
}

function fakeFetch(files) {
  const calls = [];
  function fetchText(url) {
    calls.push(url);
    const value = files[url];
    if (value === undefined) {
      const error = new Error('HTTP 404');
      error.status = 404;
      return Promise.reject(error);
    }
    if (value instanceof Error) return Promise.reject(value);
    return Promise.resolve(typeof value === 'function' ? value() : value);
  }
  fetchText.calls = calls;
  return fetchText;
}

function filesFor(repository, fileMap) {
  const [owner, name] = repository.split('/');
  const files = {};
  Object.keys(fileMap).forEach(key => {
    const path = key;
    if (path.indexOf('contents:') === 0) {
      files['https://api.github.com/repos/' + owner + '/' + name + '/contents' +
        (path === 'contents:' ? '' : '/' + path.slice('contents:'.length)) + '?ref=main'] = fileMap[key];
    } else {
      files['https://raw.githubusercontent.com/' + owner + '/' + name + '/main/' + path] = fileMap[key];
    }
  });
  return files;
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test('URL helpers and branch extraction', () => {
  assert.deepStrictEqual(discovery.branchFor(repo('r', 'a/b')), 'main');
  assert.strictEqual(discovery.branchFor({ channel: 'branch:feature/x' }), 'feature/x');
  assert.strictEqual(discovery.branchFor({ channel: 'releases' }), 'main');
  assert.strictEqual(discovery.rawUrl('dzooky/bmrmodz', 'main', 'apps/dpf/app.json'),
    'https://raw.githubusercontent.com/dzooky/bmrmodz/main/apps/dpf/app.json');
  assert.strictEqual(discovery.rawUrl('dzooky/bmrmodz', 'feature/x', 'mgu-repo.json'),
    'https://raw.githubusercontent.com/dzooky/bmrmodz/feature/x/mgu-repo.json');
  assert.strictEqual(discovery.contentsUrl('bimmer-lab/apps', 'main', 'apps'),
    'https://api.github.com/repos/bimmer-lab/apps/contents/apps?ref=main');
  assert.strictEqual(discovery.rawUrl('bad', 'main', 'x'), null);
  assert.strictEqual(discovery.contentsUrl('bad', 'main', 'apps'), null);
});

test('manifest and application manifest parsing', () => {
  const manifest = discovery.parseManifest(manifestText('apps/*', 'app.json'));
  assert.strictEqual(manifest.ok, true);
  assert.strictEqual(manifest.apps.path, 'apps/*');
  assert.strictEqual(manifest.apps.manifest, 'app.json');
  assert.deepStrictEqual(manifest.apps.mguHmi, ['ID7']);
  const defaultManifest = discovery.parseManifest(JSON.stringify({ schema: 1, apps: { path: 'apps/*' } }));
  assert.strictEqual(defaultManifest.ok, true);
  assert.strictEqual(defaultManifest.apps.manifest, 'app.json');
  assert.strictEqual(discovery.parseManifest('not json').ok, false);
  assert.strictEqual(discovery.parseManifest('{"schema":1}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"../apps/*","manifest":"app.json"}}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"apps/*/sub","manifest":"app.json"}}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"apps/*","manifest":"../app.json"}}').code, 'invalid_manifest');
  const excludedManifest = discovery.parseManifest(JSON.stringify({
    schema: 1, apps: { path: 'apps/*', manifest: 'app.json', exclude: ['mx_turncamera'] }
  }));
  assert.strictEqual(excludedManifest.ok, true);
  assert.deepStrictEqual(excludedManifest.apps.exclude, ['mx_turncamera']);
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"apps/*","exclude":"mx_turncamera"}}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"apps/*","exclude":[""]}}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseManifest('{"apps":{"path":"apps/*","exclude":["apps/x"]}}').code, 'invalid_manifest');

  const plan = discovery.planApplicationDirectories('apps/*');
  assert.strictEqual(plan.match('apps/dpf'), true);
  assert.strictEqual(plan.match('apps/dpf/sub'), false);
  assert.strictEqual(plan.match('other/dpf'), false);

  const app = discovery.parseApplicationManifest(appText('cluster_themes', 'Cluster Themes', '0.19.11'));
  assert.deepStrictEqual(app, {
    key: 'cluster-themes', packageId: 'cluster_themes', title: 'Cluster Themes',
    description: 'Description for cluster_themes', version: '0.19.11'
  });
  assert.strictEqual(discovery.parseApplicationManifest('not json'), null);
  assert.strictEqual(discovery.parseApplicationManifest('{"id":"x"}'), null);
  assert.strictEqual(discovery.parseApplicationManifest('{"id":"BAD ID","title":"T","description":"D"}'), null);
  assert.strictEqual(discovery.parseApplicationManifest('{"id":"x","title":"T","description":"D","version":"1.2"}'), null);
  assert.strictEqual(discovery.parseApplicationManifest('{"id":"x","title":"","description":"D"}'), null);
  const prefixed = discovery.parseAlternativeApplicationManifest(
    JSON.stringify({ schema: 1, id: 'vizualyse_cast', version: '0.4.1' }),
    'apps/vizualyse_cast', 'Vizualyse/idrive-apps');
  assert.strictEqual(prefixed.title, 'Cast');
  assert.strictEqual(prefixed.description, 'Cast');
  const unprefixed = discovery.parseAlternativeApplicationManifest(
    JSON.stringify({ schema: 1, id: 'robertn_waze_cluster', version: '0.11.7' }),
    'apps/robertn_waze_cluster', 'robertnisipeanu/idrive-apps');
  assert.strictEqual(unprefixed.title, 'Robertn Waze Cluster');
  const mguHmiApp = discovery.parseApplicationManifest(JSON.stringify({
    id: 'ambient_config', title: 'Ambient config', description: 'Ambient light app',
    version: '2.8.37', mguHmi: ['ID7', 'ID8']
  }));
  assert.strictEqual(mguHmiApp.compatibility, 'ID7, ID8', 'mguHmi must feed compatibility when no compatibility field is present');
  const explicitCompatibility = discovery.parseApplicationManifest(JSON.stringify({
    id: 'x', title: 'X', description: 'D', compatibility: 'ID7 only', mguHmi: ['ID8']
  }));
  assert.strictEqual(explicitCompatibility.compatibility, 'ID7 only');
  const noCompatibility = discovery.parseApplicationManifest(JSON.stringify({
    id: 'y', title: 'Y', description: 'D', mguHmi: []
  }));
  assert.strictEqual(noCompatibility.compatibility, undefined);
});

test('idrive7-apps layout discovers only apps with mguHmi compatibility and ignores native tools', async () => {
  const files = filesFor('cauliflowermossgrape/idrive7-apps', {
    'mgu-repo.json': JSON.stringify({
      schema: 1,
      apps: { path: 'apps/*', manifest: 'app.json', icon: 'icon.png' },
      tools: [
        { id: 'idrive7-renderd', path: 'kit/renderd/prebuilt' },
        { id: 'mgu-inputgate', path: 'kit/renderd/inputgate/tool' }
      ]
    }),
    'contents:apps': JSON.stringify([
      { path: 'apps/ambient_config', type: 'dir' },
      { path: 'apps/flex_fuel', type: 'dir' },
      { path: 'apps/not_an_app', type: 'file' }
    ]),
    'apps/ambient_config/app.json': JSON.stringify({
      id: 'ambient_config', title: 'Ambient config', description: 'Any colour on the ambient light',
      version: '2.8.37', mguHmi: ['ID7', 'ID8'],
      requires: { 'idrive7-renderd': '2.1.18', 'mgu-inputgate': '1.1.0' }
    }),
    'apps/flex_fuel/app.json': JSON.stringify({
      id: 'flex_fuel', title: 'Flex Fuel', description: 'Ethanol content of the fuel',
      version: '0.16.1', mguHmi: ['ID7']
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('cauliflowermossgrape-idrive7-apps', 'cauliflowermossgrape/idrive7-apps'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['ambient-config', 'flex-fuel']);
  assert.deepStrictEqual(result.applications.map(app => app.compatibility), ['ID7, ID8', 'ID7']);
  assert.strictEqual(result.applications[0].title, 'Ambient config');
  assert.strictEqual(result.applications[0].description, 'Any colour on the ambient light');
  assert.strictEqual(result.applications[0].version, '2.8.37');
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('renderd') >= 0 || url.indexOf('inputgate') >= 0), false,
    'native renderer/controller tools must not be discovered as applications');
});

test('discovery reads manifest, lists application directories and reads app.json metadata', async () => {
  const files = filesFor('dzooky/bmrmodz', {
    'mgu-repo.json': manifestText('apps/*', 'app.json'),
    'contents:apps': JSON.stringify([
      { name: 'dpf', path: 'apps/dpf', type: 'dir' },
      { name: 'osa', path: 'apps/osa', type: 'dir' },
      { name: 'invalid', path: 'apps/invalid', type: 'dir' },
      { name: 'missing', path: 'apps/missing', type: 'dir' },
      { name: 'README.md', path: 'apps/README.md', type: 'file' }
    ]),
    'apps/dpf/app.json': appText('dpf', 'DPF Status', '0.1.128'),
    'apps/osa/app.json': appText('osa', 'Oil Service Assistant', '0.2.85'),
    'apps/invalid/app.json': 'not json'
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(repo('bmrmodz-dev', 'dzooky/bmrmodz'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['dpf', 'osa']);
  assert.strictEqual(result.applications[0].packageId, 'dpf');
  assert.strictEqual(result.applications[0].title, 'DPF Status');
  assert.strictEqual(result.applications[0].description, 'Description for dpf');
  assert.strictEqual(result.applications[0].version, '0.1.128');
  assert.strictEqual(result.applications[0].repositoryKey, 'bmrmodz-dev');
  assert.strictEqual(result.errors.length, 2, 'invalid and missing manifests are reported but skipped');
  assert.ok(result.errors.some(error => error.code === 'invalid_application_manifest'));
  assert.ok(result.errors.some(error => error.code === 'application_manifest_missing'));
  assert.ok(fetchText.calls.indexOf('https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json') >= 0);
  assert.ok(fetchText.calls.indexOf('https://api.github.com/repos/dzooky/bmrmodz/contents/apps?ref=main') >= 0);
});

test('underscore application ids map to valid catalog keys while package ids stay unchanged', async () => {
  const files = filesFor('bimmer-lab/apps', {
    'mgu-repo.json': manifestText('apps/*', 'app.json'),
    'contents:apps': JSON.stringify([
      { path: 'apps/cluster_themes', type: 'dir' },
      { path: 'apps/idrive_hud_widgets', type: 'dir' }
    ]),
    'apps/cluster_themes/app.json': appText('cluster_themes', 'Cluster Themes', '0.19.11'),
    'apps/idrive_hud_widgets/app.json': appText('idrive_hud_widgets', 'HUD Widgets', '0.15.10')
  });
  const result = await discovery.discoverRepositoryApplications(repo('bimmer-lab-apps', 'bimmer-lab/apps'),
    { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['cluster-themes', 'idrive-hud-widgets']);
  assert.deepStrictEqual(result.applications.map(app => app.packageId), ['cluster_themes', 'idrive_hud_widgets']);
  assert.deepStrictEqual(result.applications.map(app => app.title), ['Cluster Themes', 'HUD Widgets']);
});

test('alternative format apps/*/mgu-app.json works without mgu-repo.json (iDrive Apps)', async () => {
  const files = filesFor('robertnisipeanu/idrive-apps', {
    'contents:apps': JSON.stringify([
      { name: 'robertn_waze_cluster', path: 'apps/robertn_waze_cluster', type: 'dir' }
    ]),
    'apps/robertn_waze_cluster/mgu-app.json': JSON.stringify({
      schema: 1, id: 'robertn_waze_cluster', version: '0.11.7', tree: 'package', modules: ['src/app.js']
    })
  });
  const result = await discovery.discoverRepositoryApplications(
    repo('robertnisipeanu-idrive-apps', 'robertnisipeanu/idrive-apps'), { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(result.applications.length, 1);
  assert.deepStrictEqual(result.applications[0], {
    key: 'robertn-waze-cluster',
    packageId: 'robertn_waze_cluster',
    title: 'Robertn Waze Cluster',
    description: 'Robertn Waze Cluster',
    version: '0.11.7',
    repositoryKey: 'robertnisipeanu-idrive-apps'
  });
  assert.strictEqual(result.manifest.format, 'mgu-app');
  assert.strictEqual(result.manifest.path, 'apps/*');
  assert.strictEqual(result.manifest.manifest, 'mgu-app.json');
  const catalog = require('./catalog');
  const built = catalog.buildBundledWithApplications(result.applications);
  assert.strictEqual(built.listApplications('robertnisipeanu-idrive-apps').length, 1);
  assert.strictEqual(built.listApplications('robertnisipeanu-idrive-apps')[0].packageId, 'robertn_waze_cluster');
});

test('alternative singular app/*/mgu-app.json works and ignores producer/native/packages dirs', async () => {
  const files = filesFor('isaakbruno2/carplay-map-cluster', {
    // The apps listing does not exist; the singular app directory does.
    'contents:app': JSON.stringify([
      { name: 'carplay_map_toggle', path: 'app/carplay_map_toggle', type: 'dir' }
    ]),
    'app/carplay_map_toggle/mgu-app.json': JSON.stringify({
      schema: 1, id: 'carplay_map_toggle', version: '0.1.0', tree: 'carplay_map_toggle@0.1.0'
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('isaakbruno2-carplay-map-cluster', 'isaakbruno2/carplay-map-cluster'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(result.applications[0].key, 'carplay-map-toggle');
  assert.strictEqual(result.applications[0].packageId, 'carplay_map_toggle');
  assert.strictEqual(result.applications[0].title, 'CarPlay Map Toggle');
  assert.strictEqual(result.applications[0].version, '0.1.0');
  assert.ok(fetchText.calls.indexOf('https://raw.githubusercontent.com/isaakbruno2/carplay-map-cluster/main/mgu-repo.json') >= 0);
  assert.ok(fetchText.calls.indexOf('https://api.github.com/repos/isaakbruno2/carplay-map-cluster/contents/apps?ref=main') >= 0);
  assert.ok(fetchText.calls.indexOf('https://api.github.com/repos/isaakbruno2/carplay-map-cluster/contents/app?ref=main') >= 0);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/producer') >= 0 || url.indexOf('/native') >= 0 ||
    url.indexOf('/packages') >= 0), false, 'producer/native/packages must not be read as apps');
});

test('nested <component>/app/<application>/app.json layout discovers both Hamad tools apps', async () => {
  const files = filesFor('noth4m4d/mgu-hamadstools', {
    'contents:': JSON.stringify([
      { path: 'airplay', type: 'dir' },
      { path: 'wazecards', type: 'dir' },
      { path: 'kit-patches', type: 'dir' },
      { path: 'tools', type: 'dir' },
      { path: 'README.md', type: 'file' }
    ]),
    'contents:airplay/app': JSON.stringify([
      { path: 'airplay/app/apm_airplay', type: 'dir' }
    ]),
    'contents:wazecards/app': JSON.stringify([
      { path: 'wazecards/app/wzc_wazecards', type: 'dir' }
    ]),
    'airplay/app/apm_airplay/app.json': JSON.stringify({
      id: 'apm_airplay',
      title: 'AirPlay',
      description: 'Your iPhone\'s screen on the central display, by AirPlay screen mirroring, while parked.',
      version: '1.0.6'
    }),
    'wazecards/app/wzc_wazecards/app.json': JSON.stringify({
      id: 'wzc_wazecards',
      title: 'Waze Cards',
      description: 'Waze\'s turn and arrival cards, or Waze\'s map with them, on the instrument cluster while Waze guides on the central screen.',
      version: '1.0.1'
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.packageId).sort(), ['apm_airplay', 'wzc_wazecards']);
  const airplay = result.applications.find(app => app.packageId === 'apm_airplay');
  const waze = result.applications.find(app => app.packageId === 'wzc_wazecards');
  assert.deepStrictEqual(airplay, {
    key: 'apm-airplay',
    packageId: 'apm_airplay',
    title: 'AirPlay',
    description: 'Your iPhone\'s screen on the central display, by AirPlay screen mirroring, while parked.',
    version: '1.0.6',
    repositoryKey: 'noth4m4d-mgu-hamadstools'
  });
  assert.deepStrictEqual(waze, {
    key: 'wzc-wazecards',
    packageId: 'wzc_wazecards',
    title: 'Waze Cards',
    description: 'Waze\'s turn and arrival cards, or Waze\'s map with them, on the instrument cluster while Waze guides on the central screen.',
    version: '1.0.1',
    repositoryKey: 'noth4m4d-mgu-hamadstools'
  });
  assert.strictEqual(result.manifest.path, '*/app/*');
  assert.strictEqual(result.manifest.manifest, 'app.json');
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('raw.githubusercontent.com') >= 0 &&
    (url.indexOf('/receiver/') >= 0 || url.indexOf('/service/') >= 0 || url.indexOf('/tool/') >= 0 ||
      url.indexOf('/airplay/tool') >= 0 || url.indexOf('/wazecards/tool') >= 0 ||
      url.indexOf('/kit-patches/') >= 0 || url.indexOf('/tools/') >= 0)), false,
  'native services, tools and unrelated directories must not be read as apps');
});

test('nested discovery isolates invalid manifests and rejects duplicate package ids', async () => {
  const files = filesFor('noth4m4d/mgu-hamadstools', {
    'contents:': JSON.stringify([
      { path: 'airplay', type: 'dir' },
      { path: 'wazecards', type: 'dir' }
    ]),
    'contents:airplay/app': JSON.stringify([
      { path: 'airplay/app/apm_airplay', type: 'dir' },
      { path: 'airplay/app/broken', type: 'dir' }
    ]),
    'contents:wazecards/app': JSON.stringify([
      { path: 'wazecards/app/wzc_wazecards', type: 'dir' },
      { path: 'wazecards/app/duplicate', type: 'dir' }
    ]),
    'airplay/app/apm_airplay/app.json': JSON.stringify({
      id: 'apm_airplay', title: 'AirPlay', description: 'AirPlay mirroring.', version: '1.0.6'
    }),
    'airplay/app/broken/app.json': JSON.stringify({ id: 'broken', title: 'Broken' }),
    'wazecards/app/wzc_wazecards/app.json': JSON.stringify({
      id: 'wzc_wazecards', title: 'Waze Cards', description: 'Waze cards.', version: '1.0.1'
    }),
    'wazecards/app/duplicate/app.json': JSON.stringify({
      id: 'apm_airplay', title: 'AirPlay Duplicate', description: 'Duplicate.', version: '9.9.9'
    })
  });
  const result = await discovery.discoverRepositoryApplications(
    repo('noth4m4d-mgu-hamadstools', 'noth4m4d/mgu-hamadstools'), { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.ok(result.errors.some(error => error.code === 'invalid_application_manifest'));
  assert.ok(result.errors.some(error => error.code === 'duplicate_application_id'));
});

test('mgu-repo.json components layout discovers kind=app only and ignores kind=tool', async () => {
  const manifest = JSON.stringify({
    schema: 1,
    components: [
      {
        id: 'vlad_carplay_mirror', kind: 'app', path: 'apps/vlad_carplay_mirror',
        title: 'CarPlay Map Mirror', mguHmi: ['ID7']
      },
      {
        id: 'vlad-carplay-mirror', kind: 'tool', path: 'tools/vlad-carplay-mirror',
        optional: true, mguHmi: ['ID7']
      }
    ]
  });
  const files = {
    'https://raw.githubusercontent.com/Impossible43/vlad-mgu-apps/main/mgu-repo.json': manifest,
    'https://raw.githubusercontent.com/Impossible43/vlad-mgu-apps/main/apps/vlad_carplay_mirror/mgu-app.json': JSON.stringify({
      schema: 1,
      id: 'vlad_carplay_mirror',
      version: '0.1.3',
      tree: 'vlad_carplay_mirror@0.1.3',
      title: 'CarPlay Map Mirror'
    })
  };
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('impossible43-vlad-mgu-apps', 'Impossible43/vlad-mgu-apps'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.deepStrictEqual(result.applications, [{
    key: 'vlad-carplay-mirror',
    packageId: 'vlad_carplay_mirror',
    title: 'CarPlay Map Mirror',
    description: 'CarPlay Map Mirror',
    version: '0.1.3',
    compatibility: 'ID7',
    repositoryKey: 'impossible43-vlad-mgu-apps'
  }]);
  assert.strictEqual(result.manifest.format, 'mgu-app');
  assert.strictEqual(result.manifest.manifest, 'mgu-app.json');
  assert.strictEqual(result.manifest.path, 'components');
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/tools/') >= 0), false,
    'native tool components must not be read as applications');
  assert.strictEqual(discovery.parseManifest('{"schema":1,"components":[{"id":"t","kind":"tool","path":"tools/t"}]}').code,
    'invalid_manifest', 'a components-only manifest with no app components is not an application repository');
});

test('mgu-repo.json apps + components counts apps and tools separately and follows upstream changes', async () => {
  const manifestTextValue = JSON.stringify({
    schema: 1,
    apps: { path: 'apps/*', manifest: 'app.json', mguHmi: ['ID7'] },
    components: [
      {
        id: 'sample-hud-bridge', kind: 'tool', path: 'sample-hud', uninstallable: true,
        requires: { 'mgu-deploy': '0.7.17', 'cluster-render': '0.8.13' }
      }
    ]
  });
  const files = filesFor('sample/mixed-repo', {
    'mgu-repo.json': manifestTextValue,
    'contents:apps': JSON.stringify([
      { path: 'apps/sample_vitals', type: 'dir' },
      { path: 'apps/sample_diag', type: 'dir' },
      { path: 'apps/README.md', type: 'file' }
    ]),
    'apps/sample_vitals/app.json': JSON.stringify({
      id: 'sample_vitals', title: 'Sample Vitals', description: 'Vitals dashboard', version: '1.0.0'
    }),
    'apps/sample_diag/app.json': JSON.stringify({
      id: 'sample_diag', title: 'Sample Diag', description: 'Read-only diagnostics', version: '0.2.0'
    }),
    'sample-hud/component.json': JSON.stringify({
      id: 'sample-hud-bridge', kind: 'tool', title: 'Sample HUD Bridge',
      description: 'Native HUD helper', version: '0.13.0', mguHmi: ['ID7'],
      requires: { 'mgu-deploy': '0.7.17', 'cluster-render': '0.8.13' },
      uninstallable: true
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('sample-mixed-repo', 'sample/mixed-repo'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.strictEqual(result.toolCount, 1);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['sample-diag', 'sample-vitals']);
  assert.deepStrictEqual(result.applications.map(app => app.version), ['0.2.0', '1.0.0']);
  assert.deepStrictEqual(result.tools, [{
    id: 'sample-hud-bridge',
    kind: 'tool',
    path: 'sample-hud',
    uninstallable: true,
    requires: { 'mgu-deploy': '0.7.17', 'cluster-render': '0.8.13' },
    compatibility: 'ID7',
    title: 'Sample HUD Bridge',
    description: 'Native HUD helper',
    version: '0.13.0'
  }]);
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/kit/') >= 0 || url.indexOf('/tools/') >= 0), false,
    'kit and tools directories must not be read as applications');
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('apps/README.md') >= 0), false);

  const updatedFiles = filesFor('sample/mixed-repo', {
    'mgu-repo.json': manifestTextValue,
    'contents:apps': JSON.stringify([
      { path: 'apps/sample_vitals', type: 'dir' },
      { path: 'apps/sample_diag', type: 'dir' },
      { path: 'apps/sample_extra', type: 'dir' }
    ]),
    'apps/sample_vitals/app.json': JSON.stringify({
      id: 'sample_vitals', title: 'Sample Vitals', description: 'Vitals dashboard', version: '1.0.1'
    }),
    'apps/sample_diag/app.json': JSON.stringify({
      id: 'sample_diag', title: 'Sample Diag', description: 'Read-only diagnostics', version: '0.2.0'
    }),
    'apps/sample_extra/app.json': JSON.stringify({
      id: 'sample_extra', title: 'Sample Extra', description: 'New upstream app', version: '0.1.0'
    }),
    'sample-hud/component.json': JSON.stringify({
      id: 'sample-hud-bridge', kind: 'tool', title: 'Sample HUD Bridge',
      description: 'Native HUD helper', version: '0.14.0', mguHmi: ['ID7'],
      requires: { 'mgu-deploy': '0.7.17', 'cluster-render': '0.8.13' },
      uninstallable: true
    })
  });
  const updated = await discovery.discoverRepositoryApplications(
    repo('sample-mixed-repo', 'sample/mixed-repo'), { fetchText: fakeFetch(updatedFiles) });
  assert.strictEqual(updated.ok, true);
  assert.strictEqual(updated.count, 3);
  assert.strictEqual(updated.toolCount, 1);
  const updatedVitals = updated.applications.find(app => app.key === 'sample-vitals');
  assert.strictEqual(updatedVitals.version, '1.0.1');
  assert.strictEqual(updated.tools[0].version, '0.14.0');
});

test('GitHub Release catalog discovers kind=app components and ignores tools', async () => {
  const catalogUrl = 'https://github.com/example/release-repo/releases/download/catalog/catalog.json';
  const fetchText = fakeFetch({
    [catalogUrl]: JSON.stringify({
      schema: 2,
      components: [
        {
          id: 'sample_app', kind: 'app', title: 'Sample App',
          description: 'Application metadata from the release catalog',
          version: '1.2.3', mguHmi: ['ID7'], icon: 'sample_app.png',
          artifact: { name: 'sample_app@1.2.3.tgz', size: 123, sha256: 'abc', url: 'artifact.tgz' }
        },
        {
          id: 'sample-tool', kind: 'tool', title: 'Sample Tool',
          description: 'Native helper metadata', version: '2.0.0', mguHmi: ['ID7'],
          optional: true, internet: true,
          artifact: { name: 'sample-tool@2.0.0.tgz', size: 456, sha256: 'def', url: 'tool.tgz' }
        }
      ]
    })
  });
  const releaseRepo = Object.assign(repo('example-release-repo', 'example/release-repo'), { channel: 'releases' });
  const result = await discovery.discoverRepositoryApplications(releaseRepo, { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(result.toolCount, 1);
  assert.deepStrictEqual(result.applications, [{
    key: 'sample-app',
    packageId: 'sample_app',
    title: 'Sample App',
    description: 'Application metadata from the release catalog',
    version: '1.2.3',
    compatibility: 'ID7',
    repositoryKey: 'example-release-repo'
  }]);
  assert.deepStrictEqual(result.tools, [{
    id: 'sample-tool',
    kind: 'tool',
    title: 'Sample Tool',
    description: 'Native helper metadata',
    version: '2.0.0',
    compatibility: 'ID7',
    optional: true,
    internet: true
  }]);
  assert.strictEqual(result.manifest.format, 'release-catalog');
  assert.strictEqual(result.manifest.tag, 'catalog');
  assert.strictEqual(result.manifest.manifest, 'catalog.json');
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(fetchText.calls, [catalogUrl],
    'release catalog discovery must not fall back to directory scanning when the catalog exists');
  assert.strictEqual(discovery.releaseCatalogUrl('example/release-repo'), catalogUrl);
  assert.strictEqual(discovery.parseReleaseCatalog('{"schema":2}').code, 'invalid_manifest');
});

test('legacy GitHub Release mgu-store.json fallback discovers latest apps and ignores historical versions', async () => {
  const base = 'https://github.com/example/legacy-release';
  const fetchText = fakeFetch({
    [base + '/releases']:
      '<a href="/example/legacy-release/releases/tag/v1.2.3">v1.2.3</a>' +
      '<a href="/example/legacy-release/releases/tag/v1.1.0">v1.1.0</a>',
    [base + '/releases/download/v1.2.3/mgu-store.json']: JSON.stringify({
      apps: {
        sample_app: { title: 'Sample App', description: 'Legacy store application' },
        other_app: { title: 'Other App', description: 'Second legacy application' }
      }
    }),
    [base + '/releases/expanded_assets/v1.2.3']:
      '<a href="/example/legacy-release/releases/download/v1.2.3/sample_app%401.2.3.tgz">current</a>' +
      '<a href="/example/legacy-release/releases/download/v1.2.3/other_app%400.4.0.tgz">other</a>' +
      '<a href="/example/legacy-release/releases/download/v1.2.3/sample_app%401.1.0.tgz">historical</a>' +
      '<a href="/example/legacy-release/releases/download/v1.2.3/sample_app.png">icon</a>'
  });
  const legacyRepo = Object.assign(repo('example-legacy-release', 'example/legacy-release'), { channel: 'releases' });
  const result = await discovery.discoverRepositoryApplications(legacyRepo, { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.strictEqual(result.toolCount, 0);
  assert.strictEqual(result.manifest.format, 'mgu-store-release');
  assert.strictEqual(result.manifest.tag, 'v1.2.3');
  assert.deepStrictEqual(result.applications, [
    {
      key: 'sample-app', packageId: 'sample_app', title: 'Sample App',
      description: 'Legacy store application', version: '1.2.3',
      repositoryKey: 'example-legacy-release'
    },
    {
      key: 'other-app', packageId: 'other_app', title: 'Other App',
      description: 'Second legacy application', version: '0.4.0',
      repositoryKey: 'example-legacy-release'
    }
  ]);
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('v1.1.0') >= 0), false,
    'historical release tags must not be used');
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('api.github.com') >= 0), false,
    'legacy release fallback must not rely on GitHub API listing');
  assert.strictEqual(discovery.parseLegacyStoreCatalog('{"apps":[]}').code, 'invalid_manifest');
});

test('root catalog.json schema 2 discovers apps and tools dynamically without nested or release duplicates', async () => {
  const mguRepoUrl = 'https://raw.githubusercontent.com/istt1899/x3/main/mgu-repo.json';
  const catalogUrl = 'https://raw.githubusercontent.com/istt1899/x3/main/catalog.json';
  const components = [
    { id: 'marku_x3_coding', kind: 'app', version: '0.2.0', title: 'Bimmer Code', description: 'Coding research', mguHmi: ['ID7'], requires: { 'mgu-deploy': '0.7.11' }, uninstallable: true },
    { id: 'jap_ridetube', kind: 'app', version: '0.4.1', title: 'RideTube', description: 'Video in the car', mguHmi: ['ID7'] },
    { id: 'marku_vk_video', kind: 'app', version: '0.1.8', title: 'VK Видео', description: 'VK video', mguHmi: ['ID7'] },
    { id: 'marku_rutube', kind: 'app', version: '0.1.8', title: 'RUTUBE', description: 'RUTUBE video', mguHmi: ['ID7'] },
    { id: 'marku_kaluga_cameras', kind: 'app', version: '0.13.34', title: 'Яндекс Стрелка', description: 'Speed cameras', mguHmi: ['ID7'] },
    { id: 'marku_x3_health', kind: 'app', version: '0.2.0', title: 'Здоровье X3', description: 'Vehicle diagnostics', mguHmi: ['ID7'] },
    { id: 'marku_x3_warm', kind: 'app', version: '0.2.0', title: 'Тёплый старт', description: 'Warm-up monitoring', mguHmi: ['ID7'] },
    { id: 'marku_daily_hud', kind: 'app', version: '0.2.0', title: 'Только важное', description: 'Daily HUD', mguHmi: ['ID7'] },
    { id: 'marku_x3_home', kind: 'app', version: '0.2.0', title: 'X3 ↔ Дом', description: 'Home Assistant integration', mguHmi: ['ID7'] },
    { id: 'marku_x3_trips', kind: 'app', version: '0.2.0', title: 'Поездки и расходы', description: 'Trip tracking', mguHmi: ['ID7'] },
    { id: 'marku_ambient_studio', kind: 'app', version: '1.0.9', title: 'Студия света', description: 'Ambient light studio', mguHmi: ['ID7'] },
    { id: 'jap-ridetube-d', kind: 'tool', version: '0.4.7', title: 'MGU Video service', requires: { 'mgu-deploy': '0.7.11' } },
    { id: 'jap-node22', kind: 'tool', version: '22.23.4', title: 'Node.js 22', author: 'JustAnotherPU', optional: true, vendor: 'Shared runtime', source: 'JustAnotherPU/mgu-apps' },
    { id: 'marku-kaluga-cameras', kind: 'tool', version: '0.13.19', title: 'Сервис камер Атлас', optional: true, internet: true },
    { id: 'cluster-render', kind: 'tool', version: '0.8.24', title: 'Cluster renderer' },
    { id: 'waze-on-cluster', kind: 'tool', version: '0.14.24', title: 'Waze on cluster' },
    { id: 'marku-home-bridge', kind: 'tool', version: '0.1.0', title: 'X3 Home bridge', internet: true }
  ];
  const files = {
    [catalogUrl]: JSON.stringify({ schema: 2, components: components }),
    'https://raw.githubusercontent.com/istt1899/x3/main/media/core/catalog.json':
      JSON.stringify({ schema: 2, components: [{ id: 'duplicate_app', kind: 'app', version: '1.0.0', title: 'Duplicate', description: 'Nested duplicate' }] }),
    'https://raw.githubusercontent.com/istt1899/x3/main/mgu-apps/dist/publish/mgu-five-apps/catalog.json':
      JSON.stringify({ schema: 2, components: [{ id: 'marku_x3_coding', kind: 'app', version: '9.9.9', title: 'Bimmer Code', description: 'Nested stale copy' }] }),
    'https://raw.githubusercontent.com/istt1899/x3/main/mgu-coder/dist/publish/x3-coding/catalog.json':
      JSON.stringify({ schema: 2, components: [{ id: 'nested_tool', kind: 'tool', version: '1.0.0', title: 'Nested tool' }] }),
    'https://raw.githubusercontent.com/istt1899/x3/main/waze-strelka/catalog.json':
      JSON.stringify({ schema: 2, components: [{ id: 'nested_camera', kind: 'app', version: '0.0.1', title: 'Nested camera', description: 'Nested build' }] }),
    'https://github.com/istt1899/x3/releases/download/catalog/catalog.json':
      JSON.stringify({ schema: 2, components: [{ id: 'marku_x3_coding', kind: 'app', version: '8.8.8', title: 'Bimmer Code', description: 'Release copy' }] }),
    'https://github.com/istt1899/x3/releases/download/marku_x3_coding@0.2.0/marku_x3_coding@0.2.0.tgz': 'historical archive'
  };
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(repo('istt1899-x3', 'istt1899/x3'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.code, 'ok');
  assert.strictEqual(result.manifest.format, 'root-catalog');
  assert.strictEqual(result.manifest.path, 'catalog.json');
  assert.strictEqual(result.count, 11);
  assert.strictEqual(result.toolCount, 6);
  assert.strictEqual(result.tools.length, 6);
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(result.applications.map(app => app.packageId), components
    .filter(component => component.kind === 'app').map(component => component.id));
  assert.deepStrictEqual(result.applications.map(app => app.version), components
    .filter(component => component.kind === 'app').map(component => component.version));
  assert.deepStrictEqual(result.tools.map(tool => tool.id), components
    .filter(component => component.kind === 'tool').map(component => component.id));
  assert.deepStrictEqual(result.tools.map(tool => tool.version), components
    .filter(component => component.kind === 'tool').map(component => component.version));
  assert.ok(result.applications.every(app => app.repositoryKey === 'istt1899-x3'));
  assert.ok(result.tools.every(tool => tool.kind === 'tool'));
  const coding = result.applications.find(app => app.packageId === 'marku_x3_coding');
  assert.deepStrictEqual(coding, {
    key: 'marku-x3-coding', packageId: 'marku_x3_coding', title: 'Bimmer Code',
    description: 'Coding research', version: '0.2.0', compatibility: 'ID7', repositoryKey: 'istt1899-x3'
  });
  const nodeTool = result.tools.find(tool => tool.id === 'jap-node22');
  assert.strictEqual(nodeTool.author, 'JustAnotherPU');
  assert.strictEqual(nodeTool.vendor, 'Shared runtime');
  assert.strictEqual(nodeTool.source, 'JustAnotherPU/mgu-apps');
  assert.strictEqual(nodeTool.optional, true);
  assert.strictEqual(nodeTool.version, '22.23.4');
  assert.deepStrictEqual(result.tools.find(tool => tool.id === 'jap-ridetube-d').requires,
    { 'mgu-deploy': '0.7.11' });
  assert.strictEqual(new Set(result.applications.map(app => app.packageId)).size, result.applications.length);
  assert.strictEqual(new Set(result.tools.map(tool => tool.id)).size, result.tools.length);
  assert.deepStrictEqual(fetchText.calls, [mguRepoUrl, catalogUrl],
    'root catalog discovery must read only the branch root catalog, not nested catalogs, releases or assets');
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('catalog.json') >= 0 && url !== catalogUrl), false);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/releases/') >= 0 || url.indexOf('api.github.com') >= 0 || url.indexOf('.tgz') >= 0), false);

  // A later catalog update changes discovered versions without code changes.
  const updatedComponents = components.map(component => {
    if (component.id === 'marku_x3_coding') return Object.assign({}, component, { version: '0.3.0' });
    if (component.id === 'jap-ridetube-d') return Object.assign({}, component, { version: '0.5.0' });
    return component;
  });
  const updatedFetch = fakeFetch(Object.assign({}, files, {
    [catalogUrl]: JSON.stringify({ schema: 2, components: updatedComponents })
  }));
  const updated = await discovery.discoverRepositoryApplications(repo('istt1899-x3', 'istt1899/x3'),
    { fetchText: updatedFetch });
  assert.strictEqual(updated.ok, true);
  assert.strictEqual(updated.count, 11);
  assert.strictEqual(updated.toolCount, 6);
  assert.strictEqual(updated.applications.find(app => app.packageId === 'marku_x3_coding').version, '0.3.0');
  assert.strictEqual(updated.tools.find(tool => tool.id === 'jap-ridetube-d').version, '0.5.0');
  assert.deepStrictEqual(updatedFetch.calls, [mguRepoUrl, catalogUrl]);
});

test('root catalog.json rejects invalid data and tolerates malformed entries and missing optional metadata', async () => {
  const catalogUrl = 'https://raw.githubusercontent.com/example/root-catalog/main/catalog.json';
  const undefinedChannelRepo = repo('root-catalog', 'example/root-catalog');
  const invalidJson = await discovery.discoverRepositoryApplications(undefinedChannelRepo, {
    fetchText: fakeFetch({ [catalogUrl]: 'not json' })
  });
  assert.strictEqual(invalidJson.ok, false);
  assert.strictEqual(invalidJson.code, 'invalid_manifest');
  assert.strictEqual(invalidJson.count, null);
  assert.deepStrictEqual(invalidJson.applications, []);
  assert.deepStrictEqual(invalidJson.tools, []);

  const wrongSchema = await discovery.discoverRepositoryApplications(undefinedChannelRepo, {
    fetchText: fakeFetch({ [catalogUrl]: JSON.stringify({ schema: 1, components: [] }) })
  });
  assert.strictEqual(wrongSchema.ok, false);
  assert.strictEqual(wrongSchema.code, 'invalid_manifest');
  assert.strictEqual(discovery.parseReleaseCatalog('{"schema":1,"components":[]}').code, 'invalid_manifest');
  assert.strictEqual(discovery.parseReleaseCatalog('{"schema":"2","components":[]}').code, 'invalid_manifest');

  const mixed = JSON.stringify({
    schema: 2,
    components: [
      { id: 'minimal_app', kind: 'app', title: 'Minimal App', description: 'No version metadata' },
      { id: 'minimal_app', kind: 'app', title: 'Duplicate App', description: 'Duplicate id' },
      { id: 'minimal-tool', kind: 'tool' },
      { id: 'malformed app id', kind: 'app', title: 'Bad Id', description: 'Bad id' },
      { kind: 'tool', title: 'Missing id' },
      { id: 'bad_version_app', kind: 'app', version: '1.2', title: 'Bad Version', description: 'Invalid version' },
      { id: 'external-tool', kind: 'tool', version: 'bad', author: 'OtherAuthor' },
      { id: 'duplicate_tool', kind: 'tool', title: 'First duplicate' },
      { id: 'duplicate_tool', kind: 'tool', title: 'Second duplicate' },
      { id: 'ignored_component', kind: 'library', title: 'Ignored kind' }
    ]
  });
  const mixedResult = await discovery.discoverRepositoryApplications(undefinedChannelRepo, {
    fetchText: fakeFetch({ [catalogUrl]: mixed })
  });
  assert.strictEqual(mixedResult.ok, true);
  assert.strictEqual(mixedResult.count, 1);
  assert.strictEqual(mixedResult.toolCount, 3);
  assert.deepStrictEqual(mixedResult.applications, [{
    key: 'minimal-app', packageId: 'minimal_app', title: 'Minimal App',
    description: 'No version metadata', repositoryKey: 'root-catalog'
  }]);
  const minimalTool = mixedResult.tools.find(tool => tool.id === 'minimal-tool');
  assert.deepStrictEqual(minimalTool, { id: 'minimal-tool', kind: 'tool' });
  const externalTool = mixedResult.tools.find(tool => tool.id === 'external-tool');
  assert.strictEqual(externalTool.author, 'OtherAuthor');
  assert.strictEqual('version' in externalTool, false, 'invalid optional tool version must be ignored');
  assert.strictEqual(mixedResult.tools.find(tool => tool.id === 'duplicate_tool').title, 'First duplicate');
  const errorCodes = mixedResult.errors.map(error => error.code).sort();
  assert.deepStrictEqual(errorCodes, [
    'duplicate_application_id', 'duplicate_component_id',
    'invalid_application_manifest', 'invalid_application_manifest',
    'invalid_component_manifest'
  ]);
});

test('mgu-repo.json components support custom app manifest/path and ignore native tools and template folders', async () => {
  const files = filesFor('example/custom-layout', {
    'mgu-repo.json': JSON.stringify({
      schema: 1,
      components: [
        {
          id: 'custom_app', kind: 'app', path: 'apps/custom_folder',
          manifest: 'store.json', mguHmi: ['ID7']
        },
        { id: 'native_helper', kind: 'tool', path: 'native/native_helper' }
      ]
    }),
    'apps/custom_folder/store.json': JSON.stringify({
      id: 'custom_app',
      title: 'Custom App',
      description: 'Application stored in a custom manifest file',
      version: '0.6.74'
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('example-custom-layout', 'example/custom-layout'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.deepStrictEqual(result.applications, [{
    key: 'custom-app',
    packageId: 'custom_app',
    title: 'Custom App',
    description: 'Application stored in a custom manifest file',
    version: '0.6.74',
    compatibility: 'ID7',
    repositoryKey: 'example-custom-layout'
  }]);
  assert.strictEqual(result.manifest.path, 'components');
  assert.deepStrictEqual(result.errors, []);
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/native/') >= 0 || url.indexOf('/_template/') >= 0), false,
    'native tools and template folders must not be discovered as applications');
});

test('mgu-repo.json apps.exclude leaves only regular applications (ARC Cluster)', async () => {
  const manifest = JSON.stringify({
    schema: 1,
    apps: {
      path: 'apps/*',
      manifest: 'app.json',
      icon: 'icon.png',
      mguHmi: ['ID7'],
      exclude: ['mx_turncamera']
    },
    components: [{ id: 'mx_turncamera', kind: 'app', path: 'apps/mx_turncamera', manifest: 'app.json' }],
    tools: [{ id: 'turncamera-video', path: 'native/turncamera-video/package' }]
  });
  const files = {
    'https://raw.githubusercontent.com/cruzen991/Cluster/main/mgu-repo.json': manifest,
    'https://api.github.com/repos/cruzen991/Cluster/contents/apps?ref=main': JSON.stringify([
      { path: 'apps/mx_classic_cluster', type: 'dir' },
      { path: 'apps/mx_turncamera', type: 'dir' }
    ]),
    'https://raw.githubusercontent.com/cruzen991/Cluster/main/apps/mx_classic_cluster/app.json': JSON.stringify({
      id: 'mx_classic_cluster',
      title: 'ARC Cluster',
      description: 'Custom gauges on the instrument cluster: the Arc layout (a round tach, big readouts) and Half Moon (a wide arc of blocks)',
      version: '0.22.0'
    }),
    'https://raw.githubusercontent.com/cruzen991/Cluster/main/apps/mx_turncamera/app.json': appText('mx_turncamera', 'TurnCamera', '0.1.0')
  };
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('cruzen991-cluster', 'cruzen991/Cluster'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['mx-classic-cluster']);
  assert.deepStrictEqual(result.applications[0], {
    key: 'mx-classic-cluster',
    packageId: 'mx_classic_cluster',
    title: 'ARC Cluster',
    description: 'Custom gauges on the instrument cluster: the Arc layout (a round tach, big readouts) and Half Moon (a wide arc of blocks)',
    version: '0.22.0',
    repositoryKey: 'cruzen991-cluster'
  });
  assert.deepStrictEqual(result.manifest.exclude, ['mx_turncamera']);
  assert.strictEqual(fetchText.calls.indexOf('https://raw.githubusercontent.com/cruzen991/Cluster/main/apps/mx_turncamera/app.json'), -1,
    'excluded component manifest must not be read as a regular application');
  assert.strictEqual(fetchText.calls.some(url => url.indexOf('/native/') >= 0 || url.indexOf('turncamera-video') >= 0), false,
    'supporting tools/native components must not be read as applications');
});

test('approved fallback discovers apps/*/app.json without mgu-repo.json (EVA HUD)', async () => {
  const files = filesFor('PenguinDukeYDAuto/idrive7-EVAHUD', {
    'contents:apps': JSON.stringify([
      { name: 'eva_hud', path: 'apps/eva_hud', type: 'dir' }
    ]),
    'apps/eva_hud/app.json': JSON.stringify({
      id: 'eva_hud',
      title: 'EVA',
      description: 'NERV battle display on the windshield HUD and the instrument cluster: giant gear, rev bar, speed and full-screen title-card alerts',
      version: '0.5.3'
    })
  });
  const fetchText = fakeFetch(files);
  const result = await discovery.discoverRepositoryApplications(
    repo('penguindukeydauto-idrive7-evahud', 'PenguinDukeYDAuto/idrive7-EVAHUD'), { fetchText: fetchText });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.deepStrictEqual(result.applications[0], {
    key: 'eva-hud',
    packageId: 'eva_hud',
    title: 'EVA',
    description: 'NERV battle display on the windshield HUD and the instrument cluster: giant gear, rev bar, speed and full-screen title-card alerts',
    version: '0.5.3',
    repositoryKey: 'penguindukeydauto-idrive7-evahud'
  });
  assert.strictEqual(result.manifest.format, 'app-json');
  assert.strictEqual(result.manifest.path, 'apps/*');
  assert.strictEqual(result.manifest.manifest, 'app.json');
  // mgu-repo.json and mgu-app.json were absent (404), then app.json was read.
  assert.ok(fetchText.calls.indexOf('https://raw.githubusercontent.com/PenguinDukeYDAuto/idrive7-EVAHUD/main/mgu-repo.json') >= 0);
  assert.ok(fetchText.calls.indexOf('https://raw.githubusercontent.com/PenguinDukeYDAuto/idrive7-EVAHUD/main/apps/eva_hud/mgu-app.json') >= 0);
  assert.ok(fetchText.calls.indexOf('https://raw.githubusercontent.com/PenguinDukeYDAuto/idrive7-EVAHUD/main/apps/eva_hud/app.json') >= 0);
});

test('app.json fallback rejects invalid manifests and prevents duplicates', async () => {
  const files = filesFor('owner/repo', {
    'contents:apps': JSON.stringify([
      { path: 'apps/valid', type: 'dir' },
      { path: 'apps/invalid', type: 'dir' },
      { path: 'apps/duplicate', type: 'dir' },
      { path: 'apps/not-an-app', type: 'file' }
    ]),
    'apps/valid/app.json': appText('valid_app', 'Valid App', '1.0.0'),
    'apps/invalid/app.json': JSON.stringify({ id: 'broken_app', title: 'Broken' }),
    'apps/duplicate/app.json': appText('valid_app', 'Duplicate App', '2.0.0')
  });
  const result = await discovery.discoverRepositoryApplications(repo('fallback-repo', 'owner/repo'),
    { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(result.applications[0].key, 'valid-app');
  assert.strictEqual(result.applications[0].title, 'Duplicate App');
  assert.ok(result.errors.some(error => error.code === 'invalid_application_manifest'));
  assert.ok(result.errors.some(error => error.code === 'duplicate_application_id'));
});

test('alternative manifests: title from manifest, directory fallback, invalid and duplicate handling', async () => {
  const files = filesFor('owner/repo', {
    'contents:apps': JSON.stringify([
      { path: 'apps/with_title', type: 'dir' },
      { path: 'apps/no_title', type: 'dir' },
      { path: 'apps/broken', type: 'dir' },
      { path: 'apps/missing_manifest', type: 'dir' },
      { path: 'apps/with_title_duplicate', type: 'dir' },
      { path: 'apps/README.md', type: 'file' }
    ]),
    'apps/with_title/mgu-app.json': JSON.stringify({ id: 'with_title', title: 'Readable Title', version: '1.0.0' }),
    'apps/no_title/mgu-app.json': JSON.stringify({ id: 'no_title', version: '1.0.0' }),
    'apps/broken/mgu-app.json': 'not json',
    'apps/with_title_duplicate/mgu-app.json': JSON.stringify({ id: 'with_title', title: 'Duplicate' })
  });
  const result = await discovery.discoverRepositoryApplications(repo('alt-repo', 'owner/repo'),
    { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['no-title', 'with-title']);
  assert.strictEqual(result.applications[0].title, 'No Title');
  assert.strictEqual(result.applications[1].title, 'Readable Title');
  assert.ok(result.errors.some(error => error.code === 'invalid_application_manifest'));
  assert.ok(result.errors.some(error => error.code === 'application_manifest_missing'));
  assert.ok(result.errors.some(error => error.code === 'duplicate_application_id'));
  assert.strictEqual(result.errors.length, 3);
});

test('alternative format distinguishes zero apps from unknown count', async () => {
  const empty = await discovery.discoverRepositoryApplications(repo('empty', 'owner/empty'), {
    fetchText: fakeFetch(filesFor('owner/empty', {
      'contents:apps': JSON.stringify([])
    }))
  });
  assert.strictEqual(empty.ok, true);
  assert.strictEqual(empty.count, 0);
  assert.deepStrictEqual(empty.applications, []);

  const missing = await discovery.discoverRepositoryApplications(repo('missing', 'owner/missing'), {
    fetchText: fakeFetch({})
  });
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.count, null);
  assert.strictEqual(missing.code, 'manifest_missing');

  const failed = new Error('HTTP 500');
  failed.status = 500;
  const unavailable = await discovery.discoverRepositoryApplications(repo('failed', 'owner/failed'), {
    fetchText: fakeFetch({
      'https://raw.githubusercontent.com/owner/failed/main/mgu-repo.json': (() => {
        const error = new Error('HTTP 404');
        error.status = 404;
        return Promise.reject(error);
      })(),
      'https://api.github.com/repos/owner/failed/contents/apps?ref=main': failed,
      'https://api.github.com/repos/owner/failed/contents/app?ref=main': failed
    })
  });
  assert.strictEqual(unavailable.ok, false);
  assert.strictEqual(unavailable.count, null);
  assert.strictEqual(unavailable.code, 'listing_unavailable');
});

test('alternative format supports rate-limited listings via live tree page', async () => {
  const limited = new Error('HTTP 403');
  limited.status = 403;
  const files = filesFor('robertnisipeanu/idrive-apps', {
    'apps/robertn_waze_cluster/mgu-app.json': JSON.stringify({ id: 'robertn_waze_cluster', version: '0.11.7' })
  });
  // Contents API is rate-limited (or HTML tree page is used after 403).
  files['https://api.github.com/repos/robertnisipeanu/idrive-apps/contents/apps?ref=main'] = limited;
  files['https://github.com/robertnisipeanu/idrive-apps/tree/main/apps'] =
    '<script>{"payload":{"tree":{"items":[{"name":"robertn_waze_cluster","path":"apps/robertn_waze_cluster","contentType":"directory"}]},"totalCount":1}}</script>';
  const result = await discovery.discoverRepositoryApplications(
    repo('robertnisipeanu-idrive-apps', 'robertnisipeanu/idrive-apps'), { fetchText: fakeFetch(files) });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 1);
  assert.strictEqual(result.applications[0].key, 'robertn-waze-cluster');
});

test('a transient app manifest fetch failure is retried and does not lower the count', async () => {
  const files = filesFor('dzooky/bmrmodz', {
    'mgu-repo.json': manifestText('apps/*', 'app.json'),
    'contents:apps': JSON.stringify([
      { path: 'apps/app-one', type: 'dir' },
      { path: 'apps/app-two', type: 'dir' }
    ]),
    'apps/app-one/app.json': appText('app-one', 'App One'),
    'apps/app-two/app.json': appText('app-two', 'App Two')
  });
  const baseFetch = fakeFetch(files);
  let failedOnce = false;
  const fetchText = url => {
    if (url.indexOf('/apps/app-two/app.json') >= 0 && !failedOnce) {
      failedOnce = true;
      const error = new Error('GitHub request timed out');
      error.code = 'ETIMEDOUT';
      return Promise.reject(error);
    }
    return baseFetch(url);
  };
  const result = await discovery.discoverRepositoryApplications(repo('bmrmodz-dev', 'dzooky/bmrmodz'), { fetchText: fetchText });
  assert.strictEqual(failedOnce, true);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 2);
  assert.deepStrictEqual(result.applications.map(app => app.key), ['app-one', 'app-two']);
  assert.deepStrictEqual(result.errors, []);
});

test('missing manifest, invalid manifest and listing errors are graceful', async () => {
  const missing = await discovery.discoverRepositoryApplications(repo('idrive', 'robertnisipeanu/idrive-apps'),
    { fetchText: fakeFetch({}) });
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.code, 'manifest_missing');
  assert.strictEqual(missing.count, null);
  assert.deepStrictEqual(missing.applications, []);

  const offline = new Error('connect ECONNREFUSED');
  offline.code = 'ECONNREFUSED';
  const unavailable = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: () => Promise.reject(offline)
  });
  assert.strictEqual(unavailable.ok, false);
  assert.strictEqual(unavailable.code, 'manifest_unavailable');
  assert.strictEqual(unavailable.count, null);

  const invalidManifest = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch({ 'https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json': 'not json' })
  });
  assert.strictEqual(invalidManifest.code, 'invalid_manifest');
  assert.strictEqual(invalidManifest.count, null);

  const missingPath = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch({
      'https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json': manifestText()
    })
  });
  assert.strictEqual(missingPath.ok, false);
  assert.strictEqual(missingPath.code, 'apps_path_missing');
  assert.strictEqual(missingPath.count, null);

  const listError = new Error('HTTP 500');
  listError.status = 500;
  const invalidListing = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch({
      'https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json': manifestText(),
      'https://api.github.com/repos/dzooky/bmrmodz/contents/apps?ref=main': '{"message":"error"}'
    })
  });
  assert.strictEqual(invalidListing.ok, false);
  assert.strictEqual(invalidListing.code, 'invalid_listing');
  assert.strictEqual(invalidListing.count, null);
  const listingUnavailable = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch({
      'https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json': manifestText(),
      'https://api.github.com/repos/dzooky/bmrmodz/contents/apps?ref=main': listError
    })
  });
  assert.strictEqual(listingUnavailable.ok, false);
  assert.strictEqual(listingUnavailable.code, 'listing_unavailable');
  assert.strictEqual(listingUnavailable.count, null);

  // Rate-limited API listing falls back to the live GitHub tree page.
  const rateLimited = new Error('HTTP 403');
  rateLimited.status = 403;
  const fallbackFiles = filesFor('dzooky/bmrmodz', {
    'mgu-repo.json': manifestText('apps/*', 'app.json'),
    'contents:apps': rateLimited,
    'apps/dpf/app.json': appText('dpf', 'DPF Status')
  });
  fallbackFiles['https://github.com/dzooky/bmrmodz/tree/main/apps'] =
    '<script>{"payload":{"tree":{"items":[{"name":"dpf","path":"apps/dpf","contentType":"directory"}]},"totalCount":1}}</script>';
  const fallback = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch(fallbackFiles)
  });
  assert.strictEqual(fallback.ok, true);
  assert.strictEqual(fallback.count, 1);
  assert.strictEqual(fallback.applications[0].key, 'dpf');
});

test('empty directory, duplicate ids and non-GitHub repositories', async () => {
  const empty = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch(filesFor('dzooky/bmrmodz', {
      'mgu-repo.json': manifestText('apps/*', 'app.json'),
      'contents:apps': JSON.stringify([{ path: 'apps/readme', type: 'file' }])
    }))
  });
  assert.strictEqual(empty.ok, true);
  assert.strictEqual(empty.count, 0);
  assert.deepStrictEqual(empty.applications, []);

  const duplicate = await discovery.discoverRepositoryApplications(repo(), {
    fetchText: fakeFetch(filesFor('dzooky/bmrmodz', {
      'mgu-repo.json': manifestText('apps/*', 'app.json'),
      'contents:apps': JSON.stringify([
        { path: 'apps/one', type: 'dir' },
        { path: 'apps/two', type: 'dir' }
      ]),
      'apps/one/app.json': appText('same', 'One'),
      'apps/two/app.json': appText('same', 'Two')
    }))
  });
  assert.strictEqual(duplicate.ok, true);
  assert.strictEqual(duplicate.count, 1);
  assert.strictEqual(duplicate.errors[0].code, 'duplicate_application_id');

  const notGithub = await discovery.discoverRepositoryApplications({ key: 'x', type: 'https', url: 'https://example.org/catalog.json' }, {});
  assert.strictEqual(notGithub.code, 'not_github');
  const badRepo = await discovery.discoverRepositoryApplications(repo('x', 'invalid'), {});
  assert.strictEqual(badRepo.code, 'invalid_repository');
});

test('batch discovery keeps independent results and deduplicates keys', async () => {
  const files = {
    'https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json': manifestText('apps/*', 'app.json'),
    'https://api.github.com/repos/dzooky/bmrmodz/contents/apps?ref=main': JSON.stringify([
      { path: 'apps/dpf', type: 'dir' }
    ]),
    'https://raw.githubusercontent.com/dzooky/bmrmodz/main/apps/dpf/app.json': appText('dpf', 'DPF Status')
  };
  const seen = {};
  const results = await discovery.discoverRepositories([
    repo('a', 'dzooky/bmrmodz'),
    repo('a', 'dzooky/bmrmodz'),
    repo('missing', 'robertnisipeanu/idrive-apps')
  ], {
    fetchText: fakeFetch(files),
    concurrency: 2,
    onResult: (repository, result) => { seen[repository.key] = result.code; }
  });
  assert.strictEqual(results.a.ok, true);
  assert.strictEqual(results.a.count, 1);
  assert.strictEqual(results.missing.ok, false);
  assert.strictEqual(results.missing.code, 'manifest_missing');
  assert.deepStrictEqual(seen, { a: 'ok', missing: 'manifest_missing' });
});

test('default fetch reads 200 text and rejects non-2xx with status', async () => {
  function fakeHttps(status, body) {
    return {
      request(options, callback) {
        const req = new EventEmitter();
        req.setTimeout = () => {};
        req.end = () => {
          const response = new EventEmitter();
          response.statusCode = status;
          response.resume = () => {};
          response.setEncoding = () => {};
          callback(response);
          if (status === 200) {
            response.emit('data', body);
            response.emit('end');
          }
        };
        req.destroy = () => {};
        return req;
      }
    };
  }
  const ok = await discovery.defaultFetchText('https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json',
    { https: fakeHttps(200, '{"schema":1}') });
  assert.strictEqual(ok, '{"schema":1}');
  await assert.rejects(discovery.defaultFetchText('https://raw.githubusercontent.com/dzooky/bmrmodz/main/mgu-repo.json',
    { https: fakeHttps(404, 'Not Found') }), error => error && error.status === 404);
  await assert.rejects(discovery.defaultFetchText('not a url', {}), /invalid URL/);

  // Conditional GitHub API request reuses cached body on 304.
  let conditionalHeaders = null;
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
  const cachedBody = JSON.stringify([{ path: 'apps/dpf', type: 'dir' }]);
  const cached = await discovery.defaultFetchText('https://api.github.com/repos/dzooky/bmrmodz/contents/apps?ref=main', {
    https: fake304,
    cache: {
      get: () => ({ etag: '"contents-v1"', body: cachedBody }),
      set: () => { throw new Error('304 must not overwrite the cache'); },
      remove: () => { throw new Error('304 must not remove the cache'); }
    }
  });
  assert.strictEqual(cached, cachedBody);
  assert.strictEqual(conditionalHeaders['If-None-Match'], '"contents-v1"');

  // GitHub release asset downloads redirect from github.com to the release-assets host.
  const seenHosts = [];
  const redirectHttps = {
    request(options, callback) {
      seenHosts.push(options.hostname + options.path);
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.destroy = () => {};
      req.end = () => {
        const response = new EventEmitter();
        response.resume = () => {};
        response.setEncoding = () => {};
        if (seenHosts.length === 1) {
          response.statusCode = 302;
          response.headers = {
            location: 'https://release-assets.githubusercontent.com/asset/catalog.json?token=1'
          };
          callback(response);
          return;
        }
        response.statusCode = 200;
        callback(response);
        response.emit('data', '{"schema":2,"components":[]}');
        response.emit('end');
      };
      return req;
    }
  };
  const redirected = await discovery.defaultFetchText(
    'https://github.com/example/release-repo/releases/download/catalog/catalog.json',
    { https: redirectHttps });
  assert.strictEqual(redirected, '{"schema":2,"components":[]}');
  assert.deepStrictEqual(seenHosts, [
    'github.com/example/release-repo/releases/download/catalog/catalog.json',
    'release-assets.githubusercontent.com/asset/catalog.json?token=1'
  ]);
});

async function main() {
  for (const [name, fn] of tests) {
    await fn();
    console.log('ok - ' + name);
  }
  console.log('all discovery tests passed');
}

main().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
