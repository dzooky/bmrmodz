'use strict';

const assert = require('assert').strict || require('assert');
const catalog = require('./catalog');
const browser = require('./browser');
const categories = require('./categories');

function main() {
  const data = catalog.buildBundledWithApplications([
    {
      key: 'app-update-manager', repositoryKey: 'bmrmodz-dev', packageId: 'app-update-manager',
      title: 'App Update Manager', description: 'Automatic update management for MGU applications.'
    },
    {
      key: 'dpf', repositoryKey: 'bmrmodz-dev', packageId: 'dpf',
      title: 'DPF Status', description: 'Read-only BMW DPF monitoring.'
    },
    {
      key: 'climate-comfort', repositoryKey: 'bmrmodz-dev', packageId: 'climate-comfort',
      title: 'Climate Comfort', description: 'Climate controls preview.'
    }
  ]);
  const nav = browser.create(data);
  const allCategories = categories.CATEGORY_IDS.slice();
  const root = {
    name: 'repositories', repositoryKey: null, applicationKey: null,
    enabledCategories: allCategories, sort: 'default'
  };

  assert.deepStrictEqual(nav.state(), root, 'all categories enabled and Default sort by default');
  assert.deepStrictEqual(nav.back(), root, 'back at the root keeps the repository list');
  assert.deepStrictEqual(nav.openApplications('missing-repository'), root, 'unknown repositories are ignored');
  assert.deepStrictEqual(nav.openApplications('bmrmodz-dev'), {
    name: 'applications', repositoryKey: 'bmrmodz-dev', applicationKey: null,
    enabledCategories: allCategories, sort: 'default'
  }, 'opening a repository goes straight to its application list');
  assert.deepStrictEqual(nav.openApplication('missing-application'), {
    name: 'applications', repositoryKey: 'bmrmodz-dev', applicationKey: null,
    enabledCategories: allCategories, sort: 'default'
  }, 'unknown applications are ignored');
  assert.deepStrictEqual(nav.openApplication('app-update-manager'), {
    name: 'application', repositoryKey: 'bmrmodz-dev', applicationKey: 'app-update-manager',
    enabledCategories: allCategories, sort: 'default'
  });
  assert.deepStrictEqual(nav.back(), {
    name: 'applications', repositoryKey: 'bmrmodz-dev', applicationKey: null,
    enabledCategories: allCategories, sort: 'default'
  });
  assert.deepStrictEqual(nav.back(), root, 'back from the application list returns to repositories');

  const direct = nav.openApplication('dpf');
  assert.deepStrictEqual(direct, {
    name: 'application', repositoryKey: 'bmrmodz-dev', applicationKey: 'dpf',
    enabledCategories: allCategories, sort: 'default'
  });
  assert.deepStrictEqual(nav.back(), {
    name: 'applications', repositoryKey: 'bmrmodz-dev', applicationKey: null,
    enabledCategories: allCategories, sort: 'default'
  });

  // Returned state copies must not expose internal arrays or fields.
  const copy = nav.state();
  copy.repositoryKey = 'mutated';
  copy.enabledCategories.push('games');
  assert.strictEqual(nav.state().repositoryKey, 'bmrmodz-dev', 'state() must return a copy');
  assert.deepStrictEqual(nav.state().enabledCategories, allCategories, 'enabled categories must be copied');

  // Individual category toggling, multiple selection and all disabled.
  assert.deepStrictEqual(nav.toggleCategoryFilter('games').enabledCategories,
    ['instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming', 'vehicle_functions']);
  assert.deepStrictEqual(nav.toggleCategoryFilter('vehicle_functions').enabledCategories,
    ['instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming']);
  assert.deepStrictEqual(nav.toggleCategoryFilter('games').enabledCategories,
    ['instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming', 'games']);
  assert.deepStrictEqual(nav.toggleCategoryFilter('unknown').enabledCategories,
    ['instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming', 'games'],
    'unknown category toggle is ignored');
  assert.deepStrictEqual(nav.setEnabledCategories([]).enabledCategories, [], 'all categories can be disabled');
  assert.deepStrictEqual(nav.setEnabledCategories(['games', 'games', 'unknown', 'vehicle_functions']).enabledCategories,
    ['games', 'vehicle_functions'], 'category selection is normalised');
  assert.deepStrictEqual(nav.setEnabledCategories('invalid').enabledCategories, ['games', 'vehicle_functions'],
    'invalid selection shape is ignored by the browser state');
  assert.deepStrictEqual(nav.setEnabledCategories(categories.CATEGORY_IDS).enabledCategories, allCategories);

  // Sorting choice: every option accepted, invalid ignored.
  for (const sortId of ['default', 'updated', 'alphabetical', 'stars']) {
    assert.strictEqual(nav.setSort(sortId).sort, sortId);
  }
  assert.strictEqual(nav.setSort('unknown').sort, 'stars', 'unknown sort is ignored');
  assert.strictEqual(nav.setSort(null).sort, 'stars', 'invalid sort is ignored');

  // Category selections and sort survive repository/application navigation,
  // back navigation and leaving/reopening the Catalog (browser.reset).
  nav.setEnabledCategories(['vehicle_functions', 'games']);
  nav.setSort('updated');
  const preserved = {
    name: 'applications', repositoryKey: 'bmrmodz-dev', applicationKey: null,
    enabledCategories: ['games', 'vehicle_functions'], sort: 'updated'
  };
  assert.deepStrictEqual(nav.openApplications('bmrmodz-dev'), preserved);
  assert.deepStrictEqual(nav.openApplication('climate-comfort'), {
    name: 'application', repositoryKey: 'bmrmodz-dev', applicationKey: 'climate-comfort',
    enabledCategories: ['games', 'vehicle_functions'], sort: 'updated'
  });
  assert.deepStrictEqual(nav.back(), preserved);
  assert.deepStrictEqual(nav.back(), {
    name: 'repositories', repositoryKey: null, applicationKey: null,
    enabledCategories: ['games', 'vehicle_functions'], sort: 'updated'
  });
  assert.deepStrictEqual(nav.reset(), {
    name: 'repositories', repositoryKey: null, applicationKey: null,
    enabledCategories: ['games', 'vehicle_functions'], sort: 'updated'
  }, 'leaving and reopening Catalog keeps category selections and sort');
  assert.deepStrictEqual(nav.openApplications('missing-repository').enabledCategories, ['games', 'vehicle_functions']);
  assert.strictEqual(nav.state().sort, 'updated');

  // Explicit selection changes while navigating still preserve the other state.
  nav.reset();
  nav.setSort('alphabetical');
  nav.toggleCategoryFilter('games');
  assert.deepStrictEqual(nav.state().enabledCategories, ['vehicle_functions']);
  assert.strictEqual(nav.state().sort, 'alphabetical');
  nav.setEnabledCategories([]);
  assert.deepStrictEqual(nav.state().enabledCategories, []);
  assert.strictEqual(nav.state().sort, 'alphabetical');

  assert.throws(() => browser.create(null), /needs a catalog provider/);
  console.log('ok - catalog browser navigation, category selection and sort state');
  console.log('all browser tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
