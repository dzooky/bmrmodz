'use strict';

const assert = require('assert').strict || require('assert');
const sorting = require('./sorting');
const categories = require('./categories');
const translations = require('./translations');
const catalog = require('./catalog');

function ids(repositories) {
  return repositories.map(item => item.key);
}

function repo(key, extra) {
  return Object.assign({ key: key, title: key, categories: ['games'] }, extra || {});
}

function main() {
  assert.deepStrictEqual(sorting.SORT_IDS, ['default', 'updated', 'alphabetical', 'stars']);
  assert.deepStrictEqual(sorting.SORT_OPTIONS.map(option => option.id), ['default', 'updated', 'alphabetical', 'stars']);
  assert.deepStrictEqual(sorting.SORT_OPTIONS.map(option => option.text),
    ['Default', 'Updated', 'Alphabetical', 'Stars']);
  assert.deepStrictEqual(sorting.SORT_OPTIONS.map(option => option.key),
    ['sort.default', 'sort.updated', 'sort.alphabetical', 'sort.stars']);
  assert.strictEqual(sorting.DEFAULT_SORT, 'default');
  assert.strictEqual(sorting.isSortId('default'), true);
  assert.strictEqual(sorting.isSortId('stars'), true);
  assert.strictEqual(sorting.isSortId('newest'), false);
  assert.strictEqual(sorting.isSortId(''), false);
  assert.strictEqual(sorting.isSortId(null), false);
  assert.strictEqual(sorting.sortMeta('stars').text, 'Stars');
  assert.strictEqual(sorting.sortMeta('unknown'), null);

  // English fallback and translations for every supported language.
  assert.strictEqual(sorting.displayText('stars', () => 'sort.stars'), 'Stars');
  assert.strictEqual(sorting.displayText('updated', () => 'Aktualizované'), 'Aktualizované');
  assert.strictEqual(sorting.displayText('unknown', () => 'x'), '');
  for (const code of Object.keys(translations)) {
    for (const option of sorting.SORT_OPTIONS) {
      const value = translations[code][option.key];
      assert.ok(typeof value === 'string' && value.trim(), code + ' missing sort translation ' + option.key);
      assert.notStrictEqual(value, option.key, code + ' sort translation is still a key: ' + option.key);
    }
  }

  // Default preserves original catalog order and returns a new array.
  const original = [
    repo('first', { updatedAt: '2026-01-01T00:00:00Z', stars: 1 }),
    repo('second', { updatedAt: '2026-03-01T00:00:00Z', stars: 9 }),
    repo('third', { updatedAt: '2026-02-01T00:00:00Z', stars: 5 })
  ];
  const defaultSorted = sorting.sortRepositories(original, 'default');
  assert.deepStrictEqual(ids(defaultSorted), ['first', 'second', 'third']);
  assert.notStrictEqual(defaultSorted, original);
  defaultSorted.push(repo('extra'));
  assert.strictEqual(original.length, 3, 'sorting must not mutate the input array');
  assert.deepStrictEqual(ids(sorting.sortRepositories(original, 'invalid')), ['first', 'second', 'third'],
    'unknown sort falls back to Default');
  assert.deepStrictEqual(sorting.sortRepositories(null, 'stars'), []);
  assert.deepStrictEqual(sorting.sortRepositories(undefined, 'alphabetical'), []);

  // Updated: newest updatedAt first; missing/invalid dates last; ties stable.
  const updatedRaw = [
    repo('old', { updatedAt: '2025-01-02T03:04:05Z' }),
    repo('missing-a', {}),
    repo('newest', { updatedAt: '2026-12-28T07:48:53Z' }),
    repo('invalid', { updatedAt: 'not-a-date' }),
    repo('middle', { updatedAt: '2026-06-01T00:00:00Z' }),
    repo('tie-newest-a', { updatedAt: '2026-12-28T07:48:53Z' }),
    repo('missing-b', { updatedAt: null })
  ];
  assert.deepStrictEqual(ids(sorting.sortRepositories(updatedRaw, 'updated')),
    ['newest', 'tie-newest-a', 'middle', 'old', 'missing-a', 'invalid', 'missing-b'],
    'newest first, missing values last, equal timestamps keep catalog order');
  assert.deepStrictEqual(sorting.updatedTime({ updatedAt: '2026-12-28T07:48:53Z' }), Date.parse('2026-12-28T07:48:53Z'));
  assert.strictEqual(sorting.updatedTime({ updatedAt: 'invalid' }), null);
  assert.strictEqual(sorting.updatedTime({}), null);
  assert.strictEqual(sorting.updatedTime(null), null);

  // Alphabetical: title A-Z, missing titles last, case-insensitive stable ties.
  const alphabeticalRaw = [
    repo('z', { title: 'Zulu' }),
    repo('missing-title', { title: '   ' }),
    repo('b', { title: 'beta' }),
    repo('a', { title: 'Alpha' }),
    repo('same-a', { title: 'Beta' }),
    repo('c', { title: 'Charlie' })
  ];
  assert.deepStrictEqual(ids(sorting.sortRepositories(alphabeticalRaw, 'alphabetical')),
    ['a', 'b', 'same-a', 'c', 'z', 'missing-title'],
    'A-Z with missing titles last and equal titles in catalog order');

  // Stars: highest first; missing last; zero is a valid value; ties stable.
  const starsRaw = [
    repo('zero-a', { stars: 0 }),
    repo('missing-a', {}),
    repo('five', { stars: 5 }),
    repo('null-stars', { stars: null }),
    repo('zero-b', { stars: 0 }),
    repo('seven', { stars: 7 }),
    repo('missing-b', { stars: '12' }),
    repo('negative', { stars: -1 })
  ];
  assert.deepStrictEqual(ids(sorting.sortRepositories(starsRaw, 'stars')),
    ['seven', 'five', 'zero-a', 'zero-b', 'missing-a', 'null-stars', 'missing-b', 'negative'],
    'highest stars first, zero valid, missing/invalid values last, equal values keep catalog order');
  assert.strictEqual(sorting.starsValue({ stars: 0 }), 0);
  assert.strictEqual(sorting.starsValue({ stars: 7 }), 7);
  assert.strictEqual(sorting.starsValue({ stars: null }), null);
  assert.strictEqual(sorting.starsValue({}), null);

  // Equal values are stable in both orders regardless of input order.
  const stableRaw = [
    repo('one', { stars: 3, updatedAt: '2026-01-01T00:00:00Z', title: 'Same' }),
    repo('two', { stars: 3, updatedAt: '2026-01-01T00:00:00Z', title: 'same' }),
    repo('three', { stars: 3, updatedAt: '2026-01-01T00:00:00Z', title: 'SAME' })
  ];
  for (const sortId of ['stars', 'updated', 'alphabetical']) {
    assert.deepStrictEqual(ids(sorting.sortRepositories(stableRaw, sortId)), ['one', 'two', 'three'],
      sortId + ' must be stable for equal values');
  }

  // Filtering happens before sorting; multi-category matches stay in match order.
  const combined = [
    repo('low-new', { title: 'Zeta', categories: ['games'], stars: 2, updatedAt: '2026-05-01T00:00:00Z' }),
    repo('high-old', { title: 'Alpha', categories: ['games', 'vehicle_functions'], stars: 10, updatedAt: '2025-05-01T00:00:00Z' }),
    repo('hidden-high', { title: 'Beta', categories: ['media_streaming'], stars: 99, updatedAt: '2026-12-01T00:00:00Z' }),
    repo('mid-new', { title: 'Gamma', categories: ['vehicle_functions'], stars: 5, updatedAt: '2026-10-01T00:00:00Z' })
  ];
  const filtered = categories.filterRepositories(combined, ['games', 'vehicle_functions']);
  assert.deepStrictEqual(ids(filtered), ['low-new', 'high-old', 'mid-new']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(filtered, 'stars')), ['high-old', 'mid-new', 'low-new']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(filtered, 'updated')), ['mid-new', 'low-new', 'high-old']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(filtered, 'alphabetical')), ['high-old', 'mid-new', 'low-new']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(filtered, 'default')), ['low-new', 'high-old', 'mid-new']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(categories.filterRepositories(combined, ['media_streaming']), 'stars')),
    ['hidden-high']);

  // The bundled catalog uses real GitHub metadata for updatedAt and stars.
  const bundled = catalog.loadBundled();
  const bmrmodz = bundled.getRepository('bmrmodz-dev');
  assert.strictEqual(bmrmodz.updatedAt, '2026-12-28T07:48:53Z');
  assert.strictEqual(bmrmodz.stars, null, 'bundled catalog contains no static stars');
  assert.strictEqual(sorting.updatedTime(bmrmodz), Date.parse('2026-12-28T07:48:53Z'));
  const bundledRepos = bundled.listRepositories();
  const bundledKeys = [
    'bmrmodz-dev', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps',
    'isaakbruno2-carplay-map-cluster', 'penguindukeydauto-idrive7-evahud', 'cruzen991-cluster',
    'sergshamiryan-mgu-gear-cluster', 'justanotherpu-waze-hud', 'vizualyse-idrive-apps',
    'impossible43-vlad-mgu-apps', 'noth4m4d-mgu-hamadstools', 'cauliflowermossgrape-idrive7-apps',
    'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps',
    'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7',
    'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch',
    'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases',
    'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon',
    'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3'
  ];
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'updated')),
    ['bmrmodz-dev', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps',
      'isaakbruno2-carplay-map-cluster', 'penguindukeydauto-idrive7-evahud', 'cruzen991-cluster',
      'sergshamiryan-mgu-gear-cluster', 'justanotherpu-waze-hud', 'vizualyse-idrive-apps',
      'impossible43-vlad-mgu-apps', 'noth4m4d-mgu-hamadstools', 'cauliflowermossgrape-idrive7-apps',
      'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps',
      'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7',
      'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch',
      'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases',
      'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon',
      'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'stars')),
    bundledKeys);
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'alphabetical')),
    ['cruzen991-cluster', 'bimmer-lab-apps', 'bmrmodz-dev', 'aurelmarius-bmw-apps',
      'aurelmarius-bmw-games', 'drake1804-bube-releases', 'isaakbruno2-carplay-map-cluster',
      'penguindukeydauto-idrive7-evahud', 'sergshamiryan-mgu-gear-cluster',
      'noth4m4d-mgu-hamadstools', 'sembsa-idrive7-ambient', 'arefahmad-idrive7-apps',
      'pinguinooo-idrive7-apps', 'hexlay-idrive7-custom-apps', 'robertnisipeanu-idrive-apps',
      'cauliflowermossgrape-idrive7-apps', 'iabadia-idrive-games', 'namelsmissing-mgu-apps',
      'pllanaio-mgu-browser', 'mistergahan-mgu-backgammon', 'evangoyuk-mgu-store-apps',
      'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7', 'justanotherpu-moonride',
      'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'vizualyse-idrive-apps',
      'impossible43-vlad-mgu-apps', 'justanotherpu-waze-hud', 'istt1899-x3']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'default')),
    bundledKeys);
  // Sorting uses the automatically retrieved star map when supplied.
  const dynamicStars = {
    'bmrmodz-dev': 7,
    'robertnisipeanu-idrive-apps': 608,
    'bimmer-lab-apps': 181,
    'isaakbruno2-carplay-map-cluster': 21,
    'penguindukeydauto-idrive7-evahud': 42,
    'cruzen991-cluster': 50,
    'sergshamiryan-mgu-gear-cluster': 15,
    'justanotherpu-waze-hud': 12,
    'vizualyse-idrive-apps': 25,
    'impossible43-vlad-mgu-apps': 8,
    'noth4m4d-mgu-hamadstools': 30,
    'cauliflowermossgrape-idrive7-apps': 944,
    'namelsmissing-mgu-apps': 66,
    'aurelmarius-bmw-apps': 40,
    'arefahmad-idrive7-apps': 32,
    'pinguinooo-idrive7-apps': 23,
    'justanotherpu-mgu-apps': 20,
    'benspa900-mon-vitals-idrive7': 0,
    'hexlay-idrive7-custom-apps': 43,
    'justanotherpu-ridetube': 76,
    'justanotherpu-ridewatch': 10,
    'justanotherpu-moonride': 14,
    'pllanaio-mgu-browser': 13,
    'drake1804-bube-releases': 9,
    'aurelmarius-bmw-games': 39,
    'iabadia-idrive-games': 9,
    'mistergahan-mgu-backgammon': 0,
    'evangoyuk-mgu-store-apps': 9,
    'sembsa-idrive7-ambient': 6,
    'istt1899-x3': 8
  };
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'stars', dynamicStars)),
    ['cauliflowermossgrape-idrive7-apps', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps',
      'justanotherpu-ridetube', 'namelsmissing-mgu-apps', 'cruzen991-cluster',
      'hexlay-idrive7-custom-apps', 'penguindukeydauto-idrive7-evahud',
      'aurelmarius-bmw-apps', 'aurelmarius-bmw-games', 'arefahmad-idrive7-apps',
      'noth4m4d-mgu-hamadstools', 'vizualyse-idrive-apps', 'pinguinooo-idrive7-apps',
      'isaakbruno2-carplay-map-cluster', 'justanotherpu-mgu-apps',
      'sergshamiryan-mgu-gear-cluster', 'justanotherpu-moonride', 'pllanaio-mgu-browser',
      'justanotherpu-waze-hud', 'justanotherpu-ridewatch', 'drake1804-bube-releases',
      'iabadia-idrive-games', 'evangoyuk-mgu-store-apps', 'impossible43-vlad-mgu-apps',
      'istt1899-x3', 'bmrmodz-dev', 'sembsa-idrive7-ambient', 'benspa900-mon-vitals-idrive7',
      'mistergahan-mgu-backgammon']);
  assert.deepStrictEqual(ids(sorting.sortRepositories(bundledRepos, 'stars', { 'bmrmodz-dev': 7 })),
    ['bmrmodz-dev', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps',
      'isaakbruno2-carplay-map-cluster', 'penguindukeydauto-idrive7-evahud', 'cruzen991-cluster',
      'sergshamiryan-mgu-gear-cluster', 'justanotherpu-waze-hud', 'vizualyse-idrive-apps',
      'impossible43-vlad-mgu-apps', 'noth4m4d-mgu-hamadstools', 'cauliflowermossgrape-idrive7-apps',
      'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps',
      'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7',
      'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch',
      'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases',
      'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon',
      'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3'],
    'missing automatic stars sort last');
  assert.deepStrictEqual(ids(sorting.sortRepositories(
    [{ key: 'a', title: 'A', stars: 99 }, { key: 'b', title: 'B', stars: 1 }],
    'stars', { a: 0, b: 3 }
  )), ['b', 'a'], 'automatic stars override any catalog value and zero is valid');
  assert.strictEqual(sorting.starsValue({ key: 'a', stars: 99 }, { a: 3 }), 3);
  assert.strictEqual(sorting.starsValue({ key: 'a', stars: 99 }, {}), null);

  console.log('ok - repository sorting and stable comparators');
  console.log('all sorting tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
