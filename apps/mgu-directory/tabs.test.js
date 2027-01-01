'use strict';

const assert = require('assert').strict || require('assert');
const tabs = require('./tabs');

function main() {
  assert.strictEqual(tabs.INFO, 0);
  assert.strictEqual(tabs.CATALOG, 1);
  assert.strictEqual(tabs.SETTINGS, 2);
  assert.strictEqual(tabs.ADD_REPO, 3);
  assert.strictEqual(tabs.ABOUT, 4);

  assert.deepStrictEqual(tabs.select(tabs.INFO, tabs.CATALOG), { page: tabs.CATALOG, resetCatalog: true },
    'selecting Catalog from another tab opens the Catalog root');
  assert.deepStrictEqual(tabs.select(tabs.ABOUT, tabs.CATALOG), { page: tabs.CATALOG, resetCatalog: true },
    'selecting Catalog from About opens the Catalog root');
  assert.deepStrictEqual(tabs.select(tabs.CATALOG, tabs.CATALOG), { page: tabs.CATALOG, resetCatalog: true },
    'selecting Catalog while inside a Catalog detail returns to the Catalog root');
  assert.strictEqual(tabs.select(tabs.INFO, tabs.INFO), null, 'selecting the active Info tab is a no-op');
  assert.strictEqual(tabs.select(tabs.SETTINGS, tabs.SETTINGS), null, 'selecting the active Settings tab is a no-op');
  assert.strictEqual(tabs.select(tabs.ADD_REPO, tabs.ADD_REPO), null, 'selecting the active Recommend repo tab is a no-op');
  assert.strictEqual(tabs.select(tabs.ABOUT, tabs.ABOUT), null, 'selecting the active About tab is a no-op');
  assert.deepStrictEqual(tabs.select(tabs.INFO, tabs.SETTINGS), { page: tabs.SETTINGS, resetCatalog: false });
  assert.deepStrictEqual(tabs.select(tabs.SETTINGS, tabs.ADD_REPO), { page: tabs.ADD_REPO, resetCatalog: false });
  assert.deepStrictEqual(tabs.select(tabs.ADD_REPO, tabs.ABOUT), { page: tabs.ABOUT, resetCatalog: false });
  assert.deepStrictEqual(tabs.select(tabs.SETTINGS, tabs.ABOUT), { page: tabs.ABOUT, resetCatalog: false });
  assert.deepStrictEqual(tabs.select(tabs.INFO, tabs.ABOUT), { page: tabs.ABOUT, resetCatalog: false });
  assert.deepStrictEqual(tabs.select(tabs.CATALOG, tabs.INFO), { page: tabs.INFO, resetCatalog: false });
  for (const invalid of [-1, 5, 1.5, '1', null, undefined]) {
    assert.strictEqual(tabs.select(tabs.INFO, invalid), null, 'invalid tab index ignored: ' + String(invalid));
  }

  console.log('ok - Catalog tab reset behavior');
  console.log('all tabs tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
