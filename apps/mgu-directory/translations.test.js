'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const app = require('./app.json');
const translations = require('./translations');

const LANGS = ['cs', 'da', 'de', 'el', 'es', 'fi', 'fr', 'hu', 'it', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'zh-CN'];
const DESCRIPTION = 'Explore and install applications from curated MGU repositories.';
const INSTALL_INFO = 'Applications are installed through MGU Updater.';
const NOT_AVAILABLE = 'Not available';
const STORE_REPOSITORIES = 'Number of repositories in Store';
const APP_REPOSITORIES = 'Number of repositories in Repo Explorer';
const INSTALLABLE_APPS = 'Number of installable apps';
const RELEASE_NOTE = 'Added offline development catalog with sample repositories and applications.';
const INSTALL_RELEASE_NOTE = 'Added application installation through MGU Updater.';
const SETTINGS_RELEASE_NOTE = 'Notification Center now manages Repo Explorer notification settings for Cluster and HUD.';
const ADD_REPO_RELEASE_NOTE = 'Added the Recommend repo card with a QR code for suggesting repositories and updated the repository catalog.';
const ICON_FIX_RELEASE_NOTE = 'Fixed external application icon loading across repositories.';
const ICON_CACHE_RELEASE_NOTE = 'Fixed caching of external application icons on MGU.';
const STORE_SYNC_RELEASE_NOTE = 'Repository availability now stays synchronized with MGU Store.';
const LIST_POSITION_RELEASE_NOTE = 'Repository list position is now preserved when returning from a repository.';
const STORE_INDICATOR_RELEASE_NOTE = 'Added a visual indicator for repositories available in MGU Store.';
const EMOJI_INDICATOR_RELEASE_NOTE = 'Added emoji indicators to repository categories and labels.';
const IDRIVE_CUSTOM_APPS_RELEASE_NOTE = 'Added the iDrive Custom Apps repository to the catalog.';
const MGU_APPS_RELEASE_NOTE = 'Added the MGU Apps repository to the catalog.';
const BMW_APPS_RELEASE_NOTE = 'Added the BMW Apps repository to the catalog.';
const IDRIVE7_APPS_RELEASE_NOTE = 'Added the iDrive 7 Apps repository to the catalog.';
const PINGUINOO_IDRIVE7_RELEASE_NOTE = 'Added the pinguinooo/idrive7-apps repository to the catalog.';
const MGU_SYSTEM_TOOLS_RELEASE_NOTE = 'Added the MGU System Tools repository to the catalog.';
const MON_VITALS_RELEASE_NOTE = 'Added the Mon Vitals iDrive 7 repository to the catalog.';
const HEXLAY_CUSTOM_APPS_RELEASE_NOTE = 'Added the iDrive 7 Custom Apps repository to the catalog.';
const RIDETUBE_RELEASE_NOTE = 'Added the RideTube repository to the catalog.';
const RIDEWATCH_RELEASE_NOTE = 'Added the RideWatch repository to the catalog.';
const MOONRIDE_RELEASE_NOTE = 'Added the Moonride repository to the catalog.';
const MGU_BROWSER_RELEASE_NOTE = 'Added the MGU Browser repository to the catalog.';
const BUBE_RELEASES_RELEASE_NOTE = 'Added the Bube Releases repository to the catalog.';
const BMW_GAMES_RELEASE_NOTE = 'Added the BMW Games repository to the catalog.';
const IDRIVE_GAMES_RELEASE_NOTE = 'Added the iDrive Games repository to the catalog.';
const MGU_GAMES_RELEASE_NOTE = 'Added the MGU Games repository to the catalog.';
const MGU_STORE_APPS_RELEASE_NOTE = 'Added the MGU Store Apps repository to the catalog.';
const IDRIVE7_AMBIENT_RELEASE_NOTE = 'Added the iDrive 7 Ambient repository to the catalog.';
const X3_MGU_APPS_RELEASE_NOTE = 'Added the X3 MGU Apps repository to the catalog.';
const TELEMETRY_RELEASE_NOTE = 'Added privacy-friendly activation telemetry reporting.';
const CATALOG_SYNC_RELEASE_NOTE = 'Repository catalog now loads from an external catalog with an offline cache.';
const EMPTY_CATALOG = 'No repositories are available yet.';
const EMPTY_REPOSITORY = 'No applications are available in this repository.';
const STATUS_KEYS = [
  'Updater unavailable',
  'Checking repository...',
  'Not yet available in Updater',
  'Available for installation',
  'Installing...',
  'Installed',
  'Restart required',
  'Installation failed',
  'Updater update required',
  'Not compatible with this vehicle',
  'Not available for installation',
  'Application not found in repository',
  'Repository check failed',
  'Install',
  'Retry'
];
const KEYS = [
  'Info',
  'Catalog',
  'About',
  'Version',
  DESCRIPTION,
  INSTALL_INFO,
  NOT_AVAILABLE,
  STORE_REPOSITORIES,
  APP_REPOSITORIES,
  INSTALLABLE_APPS,
  'Repositories',
  'Applications',
  'Tools',
  'Back',
  'GitHub repository',
  'HTTPS catalog',
  'Compatibility',
  'Catalog data is unavailable.',
  EMPTY_CATALOG,
  EMPTY_REPOSITORY,
  'Settings',
  'Recommend repo',
  'Add repo to store',
  'Adding repository...',
  'Repository added successfully.',
  'Repository already exists in Store.',
  'Failed to add repository.',
  'Suggest a Repository',
  'Found an interesting iDrive project?',
  'Scan the QR code and share its GitHub link with us.',
  'Language',
  'Auto',
  'Done',
  'On',
  'Off',
  'Notifications',
  'Show notification message',
  'Run',
  'Notifications disabled',
  'KOMBI notifications disabled',
  'HUD notifications disabled',
  'KOMBI not available',
  'HUD not available',
  'No enabled notification target',
  'Sending test...',
  'Test notification sent',
  'Test notification failed',
  'App',
  'Root tool',
  'Changes car',
  'Internet',
  'Car tested',
  'Not car tested',
  'Testing unknown',
  'No source',
  'category.instrument_cluster_hud',
  'category.driving_data_diagnostics',
  'category.media_streaming',
  'category.games',
  'category.vehicle_functions',
  'sort.default',
  'sort.updated',
  'sort.alphabetical',
  'sort.stars',
  "WHAT'S NEW",
  'Developed by dzooky@bmrmodz',
  'Report a bug',
  'Request a feature',
  'Instagram',
  'Facebook',
  'Support BMRMODZ',
  RELEASE_NOTE,
  INSTALL_RELEASE_NOTE,
  SETTINGS_RELEASE_NOTE,
  ADD_REPO_RELEASE_NOTE,
  ICON_FIX_RELEASE_NOTE,
  ICON_CACHE_RELEASE_NOTE,
  STORE_SYNC_RELEASE_NOTE,
  LIST_POSITION_RELEASE_NOTE,
  STORE_INDICATOR_RELEASE_NOTE,
  EMOJI_INDICATOR_RELEASE_NOTE,
  IDRIVE_CUSTOM_APPS_RELEASE_NOTE,
  MGU_APPS_RELEASE_NOTE,
  BMW_APPS_RELEASE_NOTE,
  IDRIVE7_APPS_RELEASE_NOTE,
  PINGUINOO_IDRIVE7_RELEASE_NOTE,
  MGU_SYSTEM_TOOLS_RELEASE_NOTE,
  MON_VITALS_RELEASE_NOTE,
  HEXLAY_CUSTOM_APPS_RELEASE_NOTE,
  RIDETUBE_RELEASE_NOTE,
  RIDEWATCH_RELEASE_NOTE,
  MOONRIDE_RELEASE_NOTE,
  MGU_BROWSER_RELEASE_NOTE,
  BUBE_RELEASES_RELEASE_NOTE,
  BMW_GAMES_RELEASE_NOTE,
  IDRIVE_GAMES_RELEASE_NOTE,
  MGU_GAMES_RELEASE_NOTE,
  MGU_STORE_APPS_RELEASE_NOTE,
  IDRIVE7_AMBIENT_RELEASE_NOTE,
  X3_MGU_APPS_RELEASE_NOTE,
  TELEMETRY_RELEASE_NOTE,
  CATALOG_SYNC_RELEASE_NOTE
].concat(STATUS_KEYS);
const NOTICE = [
  'This application is still in development phase and not ready for public use.',
  'We still working on it and will be available soon.',
  'Thank you'
];

function literalTranslationKeys(source) {
  const keys = new Set();
  const patterns = [/\bt\('([^']+)'\)/g, /\bt\("([^"]+)"\)/g];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source)) !== null) keys.add(match[1]);
  }
  return keys;
}

function main() {
  assert.deepStrictEqual(Object.keys(translations).sort(), LANGS.slice().sort(), 'translation languages must match the 21 non-English locales');
  for (const language of LANGS) {
    const table = translations[language];
    assert.deepStrictEqual(Object.keys(table).sort(), KEYS.slice().sort(), language + ' keys must be aligned');
    for (const key of KEYS) {
      const value = table[key];
      assert.ok(typeof value === 'string' && value.trim().length > 0, language + ' has an empty translation for ' + key);
    }
    for (const key of [DESCRIPTION, INSTALL_INFO, NOT_AVAILABLE, STORE_REPOSITORIES, APP_REPOSITORIES, INSTALLABLE_APPS, 'Tools', RELEASE_NOTE, INSTALL_RELEASE_NOTE, SETTINGS_RELEASE_NOTE, ADD_REPO_RELEASE_NOTE, ICON_FIX_RELEASE_NOTE, ICON_CACHE_RELEASE_NOTE, STORE_SYNC_RELEASE_NOTE, LIST_POSITION_RELEASE_NOTE, STORE_INDICATOR_RELEASE_NOTE, EMOJI_INDICATOR_RELEASE_NOTE, IDRIVE_CUSTOM_APPS_RELEASE_NOTE, MGU_APPS_RELEASE_NOTE, BMW_APPS_RELEASE_NOTE, IDRIVE7_APPS_RELEASE_NOTE, PINGUINOO_IDRIVE7_RELEASE_NOTE, MGU_SYSTEM_TOOLS_RELEASE_NOTE, MON_VITALS_RELEASE_NOTE, HEXLAY_CUSTOM_APPS_RELEASE_NOTE, RIDETUBE_RELEASE_NOTE, RIDEWATCH_RELEASE_NOTE, MOONRIDE_RELEASE_NOTE, MGU_BROWSER_RELEASE_NOTE, BUBE_RELEASES_RELEASE_NOTE, BMW_GAMES_RELEASE_NOTE, IDRIVE_GAMES_RELEASE_NOTE, MGU_GAMES_RELEASE_NOTE, MGU_STORE_APPS_RELEASE_NOTE, IDRIVE7_AMBIENT_RELEASE_NOTE, X3_MGU_APPS_RELEASE_NOTE, TELEMETRY_RELEASE_NOTE, CATALOG_SYNC_RELEASE_NOTE, EMPTY_CATALOG, EMPTY_REPOSITORY]) {
      assert.notStrictEqual(table[key], key, language + ' must translate ' + key);
    }
    for (const line of NOTICE) {
      assert.ok(!Object.prototype.hasOwnProperty.call(table, line), language + ' must not translate the development notice');
    }
  }

  const app = require('./app.json');
  const { LABEL_IDS, LABELS } = require('./labels');
  for (const id of LABEL_IDS) {
    assert.ok(LABELS[id] && KEYS.indexOf(LABELS[id].text) >= 0, 'label display text missing from catalogs: ' + id);
  }
  const sorting = require('./sorting');
  for (const option of sorting.SORT_OPTIONS) {
    assert.ok(KEYS.indexOf(option.key) >= 0, 'sort option translation key missing from catalogs: ' + option.key);
    assert.ok(option.text && option.text.trim(), 'sort option display text missing: ' + option.id);
  }
  assert.strictEqual(KEYS.indexOf('category.all'), -1, 'removed All category key must stay out of catalogs');
  for (const code of LANGS) {
    for (const option of sorting.SORT_OPTIONS) {
      assert.notStrictEqual(translations[code][option.key], option.key, code + ' must translate ' + option.key);
    }
  }
  for (const setting of app.settings) {
    if (setting.key === 'language') continue;
    for (const label of [setting.label, setting.actionLabel].filter(Boolean)) {
      assert.ok(KEYS.indexOf(label) >= 0, 'settings text missing from translation catalogs: ' + label);
    }
  }
  const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  for (const key of literalTranslationKeys(mainJs)) {
    assert.ok(KEYS.indexOf(key) >= 0, 'literal translation key missing from catalogs: ' + key);
  }
  assert.strictEqual(app.description, DESCRIPTION);
  assert.ok(mainJs.includes("const DESCRIPTION = '" + DESCRIPTION + "'"), 'Info/About description must not rely on ctx.spec.description');
  assert.ok(mainJs.includes("const INSTALL_INFO = '" + INSTALL_INFO + "'"), 'About install information missing');
  assert.ok(mainJs.includes("'" + STORE_REPOSITORIES + "'"), 'Info Store repository count label missing');
  assert.ok(mainJs.includes("'" + APP_REPOSITORIES + "'"), 'Info Repo Explorer repository count label missing');
  assert.ok(mainJs.includes("'" + INSTALLABLE_APPS + "'"), 'Info installable apps count label missing');
  assert.ok(mainJs.includes("'" + NOT_AVAILABLE + "'"), 'Info unavailable value label missing');
  assert.ok(mainJs.includes(RELEASE_NOTE), 'release note must be shown in What\'s New');
  assert.ok(mainJs.includes(INSTALL_RELEASE_NOTE), '0.3.0 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(SETTINGS_RELEASE_NOTE), '0.3.1 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(ADD_REPO_RELEASE_NOTE), '0.4.0 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(ICON_FIX_RELEASE_NOTE), '0.4.1 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(ICON_CACHE_RELEASE_NOTE), '0.4.2 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(STORE_SYNC_RELEASE_NOTE), '0.5.0 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(LIST_POSITION_RELEASE_NOTE), '0.6.0 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(STORE_INDICATOR_RELEASE_NOTE), '0.6.1 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(EMOJI_INDICATOR_RELEASE_NOTE), '0.6.2 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(IDRIVE_CUSTOM_APPS_RELEASE_NOTE), '0.6.3 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MGU_APPS_RELEASE_NOTE), '0.6.4 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(BMW_APPS_RELEASE_NOTE), '0.6.5 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(IDRIVE7_APPS_RELEASE_NOTE), '0.6.6 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(PINGUINOO_IDRIVE7_RELEASE_NOTE), '0.6.7 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MGU_SYSTEM_TOOLS_RELEASE_NOTE), '0.6.8 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MON_VITALS_RELEASE_NOTE), '0.6.9 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(HEXLAY_CUSTOM_APPS_RELEASE_NOTE), '0.6.10 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(RIDETUBE_RELEASE_NOTE), '0.6.11 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(RIDEWATCH_RELEASE_NOTE), '0.6.12 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MOONRIDE_RELEASE_NOTE), '0.6.13 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MGU_BROWSER_RELEASE_NOTE), '0.6.14 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(BUBE_RELEASES_RELEASE_NOTE), '0.6.15 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(BMW_GAMES_RELEASE_NOTE), '0.6.16 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(IDRIVE_GAMES_RELEASE_NOTE), '0.6.17 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MGU_GAMES_RELEASE_NOTE), '0.6.18 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(MGU_STORE_APPS_RELEASE_NOTE), '0.6.19 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(IDRIVE7_AMBIENT_RELEASE_NOTE), '0.6.20 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(X3_MGU_APPS_RELEASE_NOTE), '0.6.21 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(TELEMETRY_RELEASE_NOTE), '0.6.22 release note must be shown in What\'s New');
  assert.ok(mainJs.includes(CATALOG_SYNC_RELEASE_NOTE), '0.6.23 release note must be shown in What\'s New');
  for (const label of ['Report a bug', 'Request a feature', 'Instagram', 'Facebook', 'Support BMRMODZ']) {
    assert.ok(mainJs.includes(label), 'About label missing in main.js: ' + label);
  }

  console.log('ok - localization key consistency (21 languages, ' + KEYS.length + ' keys)');
  console.log('all translation tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
