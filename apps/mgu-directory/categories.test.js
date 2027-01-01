'use strict';

const assert = require('assert').strict || require('assert');
const categories = require('./categories');
const translations = require('./translations');
const catalog = require('./catalog');

function repo(key, categoryIds) {
  return { key: key, categories: categoryIds };
}

function ids(repositories) {
  return repositories.map(item => item.key);
}

function main() {
  assert.deepStrictEqual(categories.CATEGORY_IDS, [
    'instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming', 'games', 'vehicle_functions'
  ]);
  assert.deepStrictEqual(categories.FILTERS.map(item => item.id), categories.CATEGORY_IDS);
  assert.deepStrictEqual(categories.FILTERS.map(item => item.text), [
    'Instrument Cluster & HUD', 'Driving Data & Diagnostics', 'Media & Streaming', 'Games', 'Vehicle Functions'
  ]);
  assert.strictEqual(categories.FILTERS.some(item => item.id === 'all' || item.text === 'All'), false,
    'there must be no separate All button or category');
  assert.deepStrictEqual(categories.DEFAULT_FILTERS, categories.CATEGORY_IDS,
    'all five categories must be enabled by default');
  assert.ok(Object.isFrozen(categories.DEFAULT_FILTERS));

  assert.strictEqual(categories.isCategoryId('games'), true);
  assert.strictEqual(categories.isCategoryId('all'), false);
  assert.strictEqual(categories.isCategoryId('unknown'), false);
  assert.strictEqual(categories.categoryMeta('games').text, 'Games');
  assert.strictEqual(categories.categoryMeta('all'), null);

  // Selection normalisation and toggles.
  assert.deepStrictEqual(categories.normalizeFilters(undefined), categories.CATEGORY_IDS);
  assert.deepStrictEqual(categories.normalizeFilters('games'), categories.CATEGORY_IDS);
  assert.deepStrictEqual(categories.normalizeFilters([]), []);
  assert.deepStrictEqual(categories.normalizeFilters(['games', 'games', 'unknown', 'vehicle_functions']),
    ['games', 'vehicle_functions']);
  assert.deepStrictEqual(categories.normalizeFilters(['vehicle_functions', 'instrument_cluster_hud']),
    ['instrument_cluster_hud', 'vehicle_functions']);
  assert.deepStrictEqual(categories.toggleCategory(categories.DEFAULT_FILTERS, 'games'),
    ['instrument_cluster_hud', 'driving_data_diagnostics', 'media_streaming', 'vehicle_functions']);
  const withoutGames = categories.toggleCategory(categories.DEFAULT_FILTERS, 'games');
  assert.deepStrictEqual(categories.toggleCategory(withoutGames, 'games'), categories.CATEGORY_IDS);
  assert.deepStrictEqual(categories.toggleCategory([], 'games'), ['games']);
  assert.deepStrictEqual(categories.toggleCategory([], 'unknown'), []);
  const allDisabled = categories.CATEGORY_IDS.reduce((current, id) => categories.toggleCategory(current, id),
    categories.DEFAULT_FILTERS);
  assert.deepStrictEqual(allDisabled, [], 'every category can be disabled');

  const repositories = [
    repo('multi', ['driving_data_diagnostics', 'vehicle_functions', 'instrument_cluster_hud']),
    repo('media', ['media_streaming']),
    repo('games', ['games', 'driving_data_diagnostics']),
    repo('vehicle', ['vehicle_functions']),
    repo('no-categories', [])
  ];
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, categories.DEFAULT_FILTERS)),
    ['multi', 'media', 'games', 'vehicle'], 'all categories enabled shows every eligible repository');
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['driving_data_diagnostics'])), ['multi', 'games']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['vehicle_functions'])), ['multi', 'vehicle']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['instrument_cluster_hud'])), ['multi']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['media_streaming'])), ['media']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['games'])), ['games']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['media_streaming', 'games'])), ['media', 'games']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['games', 'vehicle_functions'])), ['multi', 'games', 'vehicle']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['games', 'vehicle_functions', 'media_streaming'])),
    ['multi', 'media', 'games', 'vehicle']);
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, [])), [],
    'all categories disabled shows no repositories');
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, ['unknown'])), [],
    'only unknown categories means nothing enabled');
  assert.deepStrictEqual(ids(categories.filterRepositories(repositories, 'invalid')), ['multi', 'media', 'games', 'vehicle'],
    'invalid selection shape falls back to all categories');
  assert.deepStrictEqual(categories.filterRepositories(null, categories.DEFAULT_FILTERS), []);
  assert.strictEqual(categories.matchesCategories(repositories[0], ['games']), false);
  assert.strictEqual(categories.matchesCategories(repositories[0], ['games', 'media_streaming']), false);
  assert.strictEqual(categories.matchesCategories(repositories[0], ['games', 'vehicle_functions']), true);
  assert.strictEqual(categories.matchesCategories(null, categories.DEFAULT_FILTERS), false);

  for (const selection of [
    categories.DEFAULT_FILTERS,
    ['media_streaming', 'vehicle_functions'],
    ['games', 'driving_data_diagnostics'],
    ['instrument_cluster_hud', 'media_streaming', 'games']
  ]) {
    const result = ids(categories.filterRepositories(repositories, selection));
    assert.strictEqual(new Set(result).size, result.length, 'filtering must not duplicate repositories');
  }
  const multiInOne = ids(categories.filterRepositories(repositories, ['driving_data_diagnostics', 'vehicle_functions']));
  assert.deepStrictEqual(multiInOne, ['multi', 'games', 'vehicle']);
  assert.strictEqual(multiInOne.filter(key => key === 'multi').length, 1,
    'a multi-category repository appears only once when several of its categories are enabled');

  // English fallback and translated display names.
  assert.strictEqual(categories.displayText('games', () => 'category.games'), 'Games');
  assert.strictEqual(categories.displayText('games', () => 'Hry'), 'Hry');
  assert.strictEqual(categories.displayText('unknown', () => 'x'), '');
  for (const code of Object.keys(translations)) {
    for (const filter of categories.FILTERS) {
      const value = translations[code][filter.key];
      assert.ok(typeof value === 'string' && value.trim(), code + ' missing category translation ' + filter.key);
      assert.notStrictEqual(value, filter.key, code + ' category translation is still a key: ' + filter.key);
    }
    assert.strictEqual(Object.prototype.hasOwnProperty.call(translations[code], 'category.all'), false,
      code + ' must not keep the removed All category translation');
  }

  // Bundled BMRMODZ belongs to all three approved categories and appears once.
  const bundled = catalog.loadBundled();
  const bmrmodz = bundled.getRepository('bmrmodz-dev');
  assert.deepStrictEqual(bmrmodz.categories, ['driving_data_diagnostics', 'vehicle_functions', 'instrument_cluster_hud']);
  const bundledKeys = (selection) => categories.filterRepositories(bundled.listRepositories(), selection).map(item => item.key);
  assert.deepStrictEqual(bundledKeys(categories.DEFAULT_FILTERS),
    ['bmrmodz-dev', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps', 'isaakbruno2-carplay-map-cluster', 'penguindukeydauto-idrive7-evahud', 'cruzen991-cluster', 'sergshamiryan-mgu-gear-cluster', 'justanotherpu-waze-hud', 'vizualyse-idrive-apps', 'impossible43-vlad-mgu-apps', 'noth4m4d-mgu-hamadstools', 'cauliflowermossgrape-idrive7-apps', 'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps', 'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7', 'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases', 'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon', 'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3']);
  assert.deepStrictEqual(bundledKeys(['driving_data_diagnostics']), ['bmrmodz-dev', 'cauliflowermossgrape-idrive7-apps', 'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps', 'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7', 'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases', 'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon', 'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3']);
  assert.deepStrictEqual(bundledKeys(['vehicle_functions']), ['bmrmodz-dev', 'cauliflowermossgrape-idrive7-apps', 'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps', 'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7', 'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases', 'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon', 'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3']);
  assert.deepStrictEqual(bundledKeys(['instrument_cluster_hud']),
    ['bmrmodz-dev', 'robertnisipeanu-idrive-apps', 'bimmer-lab-apps', 'isaakbruno2-carplay-map-cluster', 'penguindukeydauto-idrive7-evahud', 'cruzen991-cluster', 'sergshamiryan-mgu-gear-cluster', 'justanotherpu-waze-hud', 'vizualyse-idrive-apps', 'impossible43-vlad-mgu-apps', 'noth4m4d-mgu-hamadstools', 'cauliflowermossgrape-idrive7-apps']);
  assert.deepStrictEqual(bundledKeys(['driving_data_diagnostics', 'vehicle_functions']), ['bmrmodz-dev', 'cauliflowermossgrape-idrive7-apps', 'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps', 'pinguinooo-idrive7-apps', 'justanotherpu-mgu-apps', 'benspa900-mon-vitals-idrive7', 'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases', 'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon', 'evangoyuk-mgu-store-apps', 'sembsa-idrive7-ambient', 'istt1899-x3']);
  assert.deepStrictEqual(bundledKeys(['media_streaming']), ['noth4m4d-mgu-hamadstools', 'namelsmissing-mgu-apps', 'aurelmarius-bmw-apps', 'arefahmad-idrive7-apps', 'pinguinooo-idrive7-apps', 'hexlay-idrive7-custom-apps', 'justanotherpu-ridetube', 'justanotherpu-ridewatch', 'justanotherpu-moonride', 'pllanaio-mgu-browser', 'drake1804-bube-releases', 'aurelmarius-bmw-games', 'iabadia-idrive-games', 'mistergahan-mgu-backgammon', 'istt1899-x3']);
  assert.deepStrictEqual(bundledKeys(['games']), ['cauliflowermossgrape-idrive7-apps', 'aurelmarius-bmw-games']);
  const idrive = bundled.getRepository('robertnisipeanu-idrive-apps');
  assert.strictEqual(idrive.title, 'iDrive Apps');
  const bimmer = bundled.getRepository('bimmer-lab-apps');
  assert.strictEqual(bimmer.title, 'Bimmer Lab Apps');
  const carplay = bundled.getRepository('isaakbruno2-carplay-map-cluster');
  assert.strictEqual(carplay.title, 'CarPlay Map Cluster');
  const eva = bundled.getRepository('penguindukeydauto-idrive7-evahud');
  assert.strictEqual(eva.title, 'EVA HUD');
  const cluster = bundled.getRepository('cruzen991-cluster');
  assert.strictEqual(cluster.title, 'ARC Cluster');
  const gear = bundled.getRepository('sergshamiryan-mgu-gear-cluster');
  assert.strictEqual(gear.title, 'Gear on Cluster');
  const waze = bundled.getRepository('justanotherpu-waze-hud');
  assert.strictEqual(waze.title, 'Waze HUD');
  const vizualyse = bundled.getRepository('vizualyse-idrive-apps');
  assert.strictEqual(vizualyse.title, 'Vizualyse iDrive Apps');
  const vlad = bundled.getRepository('impossible43-vlad-mgu-apps');
  assert.strictEqual(vlad.title, 'Vlad MGU Apps');
  const hamad = bundled.getRepository('noth4m4d-mgu-hamadstools');
  assert.strictEqual(hamad.title, 'Hamad\'s MGU Tools');
  const idriveCustom = bundled.getRepository('cauliflowermossgrape-idrive7-apps');
  assert.strictEqual(idriveCustom.title, 'iDrive Custom Apps');
  const mguApps = bundled.getRepository('namelsmissing-mgu-apps');
  assert.strictEqual(mguApps.title, 'MGU Apps');
  const bmwApps = bundled.getRepository('aurelmarius-bmw-apps');
  assert.strictEqual(bmwApps.title, 'BMW Apps');
  const arefApps = bundled.getRepository('arefahmad-idrive7-apps');
  assert.strictEqual(arefApps.title, 'iDrive 7 Apps');
  const pinguApps = bundled.getRepository('pinguinooo-idrive7-apps');
  assert.strictEqual(pinguApps.title, 'iDrive 7 Apps');
  const systemTools = bundled.getRepository('justanotherpu-mgu-apps');
  assert.strictEqual(systemTools.title, 'MGU System Tools');
  const monVitals = bundled.getRepository('benspa900-mon-vitals-idrive7');
  assert.strictEqual(monVitals.title, 'Mon Vitals iDrive 7');
  const hexlayApps = bundled.getRepository('hexlay-idrive7-custom-apps');
  assert.strictEqual(hexlayApps.title, 'iDrive 7 Custom Apps');
  const rideTube = bundled.getRepository('justanotherpu-ridetube');
  assert.strictEqual(rideTube.title, 'RideTube');
  const rideWatch = bundled.getRepository('justanotherpu-ridewatch');
  assert.strictEqual(rideWatch.title, 'RideWatch');
  const moonride = bundled.getRepository('justanotherpu-moonride');
  assert.strictEqual(moonride.title, 'Moonride');
  const browser = bundled.getRepository('pllanaio-mgu-browser');
  assert.strictEqual(browser.title, 'MGU Browser');
  const bube = bundled.getRepository('drake1804-bube-releases');
  assert.strictEqual(bube.title, 'Bube Releases');
  const bmwGames = bundled.getRepository('aurelmarius-bmw-games');
  assert.strictEqual(bmwGames.title, 'BMW Games');
  const idriveGames = bundled.getRepository('iabadia-idrive-games');
  assert.strictEqual(idriveGames.title, 'iDrive Games');
  const mguGames = bundled.getRepository('mistergahan-mgu-backgammon');
  assert.strictEqual(mguGames.title, 'MGU Games');
  const storeApps = bundled.getRepository('evangoyuk-mgu-store-apps');
  assert.strictEqual(storeApps.title, 'MGU Store Apps');
  const ambient = bundled.getRepository('sembsa-idrive7-ambient');
  assert.strictEqual(ambient.title, 'iDrive 7 Ambient');
  const x3 = bundled.getRepository('istt1899-x3');
  assert.strictEqual(x3.title, 'X3 MGU Apps');

  console.log('ok - repository categories and multi-select filtering');
  console.log('all category tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
