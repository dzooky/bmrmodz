'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const fonts = require('../../kit/runtime/fonts');
const translations = require('./translations');
const layout = require('./layout');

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
const ADD_REPO_TITLE = 'Suggest a Repository';
const ADD_REPO_FOUND = 'Found an interesting iDrive project?';
const ADD_REPO_SCAN = 'Scan the QR code and share its GitHub link with us.';
const STATUS_KEYS = [
  'Updater unavailable', 'Checking repository...', 'Not yet available in Updater',
  'Available for installation', 'Installing...', 'Installed', 'Restart required',
  'Installation failed', 'Updater update required', 'Not compatible with this vehicle',
  'Not available for installation', 'Application not found in repository',
  'Repository check failed', 'Install', 'Retry'
];
const RELEASE_WIDTH = 362;
const ABOUT_TOP = 105;
const ABOUT_BOTTOM = 498;

function measure(value, size, options) {
  const opts = options || {};
  const text = String(value);
  const font = fonts.get(opts.font || 'label', size, text);
  if (!font) return 0;
  return fonts.measure(font, text) * (size / font.size) + (opts.spacing || 0) * Math.max(0, text.length - 1);
}

function translator(table) {
  return function (key) {
    return table && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : key;
  };
}

function catalogLanguages() {
  const list = [{ code: 'en', table: null }];
  Object.keys(translations).forEach(code => list.push({ code: code, table: translations[code] }));
  return list;
}

function main() {
  /* ---- Greek release note and every language fit the About column ---- */
  const releaseEntries = [
    ['0.6.23', CATALOG_SYNC_RELEASE_NOTE],
    ['0.6.22', TELEMETRY_RELEASE_NOTE],
    ['0.6.21', X3_MGU_APPS_RELEASE_NOTE],
    ['0.6.20', IDRIVE7_AMBIENT_RELEASE_NOTE],
    ['0.6.19', MGU_STORE_APPS_RELEASE_NOTE],
    ['0.6.18', MGU_GAMES_RELEASE_NOTE],
    ['0.6.17', IDRIVE_GAMES_RELEASE_NOTE],
    ['0.6.16', BMW_GAMES_RELEASE_NOTE],
    ['0.6.15', BUBE_RELEASES_RELEASE_NOTE],
    ['0.6.14', MGU_BROWSER_RELEASE_NOTE],
    ['0.6.13', MOONRIDE_RELEASE_NOTE],
    ['0.6.12', RIDEWATCH_RELEASE_NOTE],
    ['0.6.11', RIDETUBE_RELEASE_NOTE],
    ['0.6.10', HEXLAY_CUSTOM_APPS_RELEASE_NOTE],
    ['0.6.9', MON_VITALS_RELEASE_NOTE],
    ['0.6.8', MGU_SYSTEM_TOOLS_RELEASE_NOTE],
    ['0.6.7', PINGUINOO_IDRIVE7_RELEASE_NOTE],
    ['0.6.6', IDRIVE7_APPS_RELEASE_NOTE],
    ['0.6.5', BMW_APPS_RELEASE_NOTE],
    ['0.6.4', MGU_APPS_RELEASE_NOTE],
    ['0.6.3', IDRIVE_CUSTOM_APPS_RELEASE_NOTE],
    ['0.6.2', EMOJI_INDICATOR_RELEASE_NOTE],
    ['0.6.1', STORE_INDICATOR_RELEASE_NOTE],
    ['0.6.0', LIST_POSITION_RELEASE_NOTE],
    ['0.5.0', STORE_SYNC_RELEASE_NOTE],
    ['0.4.2', ICON_CACHE_RELEASE_NOTE],
    ['0.4.1', ICON_FIX_RELEASE_NOTE],
    ['0.4.0', ADD_REPO_RELEASE_NOTE],
    ['0.3.1', SETTINGS_RELEASE_NOTE],
    ['0.3.0', INSTALL_RELEASE_NOTE],
    ['0.2.0', RELEASE_NOTE]
  ];
  let greekLines = 0;
  for (const entry of catalogLanguages()) {
    const translate = translator(entry.table);
    const release = layout.layoutReleases(measure, releaseEntries, translate, {
      size: 14, maxWidth: RELEASE_WIDTH, lineHeight: 20, rowGap: 4
    });
    assert.strictEqual(release.entries.length, 31, entry.code + ': thirty-one release entries');
    release.entries.forEach((releaseEntry, releaseIndex) => {
      const key = releaseEntries[releaseIndex][1];
      const full = translate(key);
      const lines = releaseEntry.lines;
      assert.ok(lines.length >= 1, entry.code + ': release note must render');
      assert.strictEqual(lines.join(' ').replace(/\s+/g, ' '), full.replace(/\s+/g, ' '),
        entry.code + ': release note must not be truncated: ' + key);
      for (const line of lines) {
        assert.ok(measure(line, 14) <= RELEASE_WIDTH, entry.code + ': release line exceeds ' + RELEASE_WIDTH + ' px: ' + line);
        assert.ok(!line.endsWith('...'), entry.code + ': release note must wrap instead of truncating');
      }
      if (entry.code === 'el' && releaseEntries[releaseIndex][0] === '0.2.0') greekLines = lines.length;
    });
    assert.ok(release.height > 0, entry.code + ': release notes must render with a positive height');
    if (release.height > ABOUT_BOTTOM - ABOUT_TOP) {
      const aboutMain = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
      assert.ok(aboutMain.includes('aboutMaxScroll = Math.max(0, 105 + releases.height - bottom);'),
        entry.code + ': overflowing release notes must remain scrollable in About');
    }
  }
  assert.ok(greekLines >= 2, 'Greek release note should wrap onto at least two lines at 14 px in the 362 px column');

  /* ---- all About/UI labels fit their available widths in every language ---- */
  for (const entry of catalogLanguages()) {
    const translate = translator(entry.table);
    const description = layout.fitText(measure, translate(DESCRIPTION), 890, 19, 13);
    assert.ok(measure(description.value, description.size) <= 890, entry.code + ': About description overflow at ' + description.size + ' px');
    const installInfo = layout.fitText(measure, translate(INSTALL_INFO), 890, 19, 13);
    assert.ok(measure(installInfo.value, installInfo.size) <= 890, entry.code + ': About install info overflow at ' + installInfo.size + ' px');
    const infoDescription = layout.fitText(measure, translate(DESCRIPTION), 1400, 20, 14);
    assert.ok(measure(infoDescription.value, infoDescription.size) <= 1400, entry.code + ': Info description overflow');
    for (const statKey of [STORE_REPOSITORIES, APP_REPOSITORIES, INSTALLABLE_APPS]) {
      const label = layout.fitText(measure, translate(statKey), 650, 21, 14);
      assert.ok(measure(label.value, label.size) <= 650, entry.code + ': Info stat label overflow: ' + statKey);
    }
    const notAvailable = layout.fitText(measure, translate(NOT_AVAILABLE), 760, 21, 14);
    assert.ok(measure(notAvailable.value, notAvailable.size) <= 760, entry.code + ': Info unavailable value overflow');
    for (const label of ['Report a bug', 'Request a feature', 'Support BMRMODZ']) {
      const fitted = layout.fitText(measure, translate(label), 155, 15, 10);
      assert.ok(measure(fitted.value, fitted.size) <= 155, entry.code + ': QR label overflow: ' + label);
    }
    const developer = translate('Developed by dzooky@bmrmodz');
    assert.ok(measure(developer, 18, { font: 'bold' }) <= 450, entry.code + ': developer line overflows its area');
    for (const emptyKey of [EMPTY_CATALOG, EMPTY_REPOSITORY]) {
      const value = translate(emptyKey);
      if (entry.code !== 'en') assert.notStrictEqual(value, emptyKey, entry.code + ': empty state must be translated');
      assert.ok(value.trim().length > 0, entry.code + ': empty state text must not be empty');
      for (const line of layout.wrapText(measure, value, 1400, 20, 3)) {
        assert.ok(measure(line, 20) <= 1400, entry.code + ': empty state line overflows: ' + line);
      }
    }
    for (const statusKey of STATUS_KEYS) {
      const fitted = layout.fitText(measure, translate(statusKey), 1080, 21, 13, { font: 'bold' });
      assert.ok(measure(fitted.value, fitted.size, { font: 'bold' }) <= 1080, entry.code + ': status label overflows: ' + statusKey);
    }
    const addRepoTitle = layout.fitText(measure, translate(ADD_REPO_TITLE), 600, 26, 18, { font: 'bold' });
    if (entry.code !== 'en') assert.notStrictEqual(translate(ADD_REPO_TITLE), ADD_REPO_TITLE,
      entry.code + ': Recommend repo title must be translated');
    assert.ok(measure(addRepoTitle.value, addRepoTitle.size, { font: 'bold' }) <= 600,
      entry.code + ': Recommend repo title overflows');
    const addStoreLabel = layout.fitText(measure, translate('Add repo to store').toUpperCase(), 382, 15, 10, { font: 'bold', spacing: 1.5 });
    if (entry.code !== 'en') assert.notStrictEqual(translate('Add repo to store'), 'Add repo to store',
      entry.code + ': Add repo to store must be translated');
    assert.ok(measure(addStoreLabel.value, addStoreLabel.size, { font: 'bold', spacing: 1.5 }) <= 382,
      entry.code + ': Add repo to store label overflows the application list action button');
    for (const statusKey of ['Adding repository...', 'Repository added successfully.',
      'Repository already exists in Store.', 'Failed to add repository.']) {
      const full = translate(statusKey);
      if (entry.code !== 'en') assert.notStrictEqual(full, statusKey, entry.code + ': add repository status must be translated');
      const fittedStatus = layout.fitText(measure, full, 500, 16, 11);
      assert.ok(measure(fittedStatus.value, fittedStatus.size) <= 500,
        entry.code + ': add repository status overflows: ' + statusKey);
    }
    for (const [key, maxLines] of [[ADD_REPO_FOUND, 2], [ADD_REPO_SCAN, 3]]) {
      const full = translate(key);
      if (entry.code !== 'en') assert.notStrictEqual(full, key, entry.code + ': Recommend repo text must be translated');
      const lines = layout.wrapText(measure, full, 600, 20, maxLines);
      assert.ok(lines.length >= 1 && lines.length <= maxLines, entry.code + ': Recommend repo text must wrap next to the QR code');
      assert.strictEqual(lines.join(' ').replace(/\s+/g, ' '), full.replace(/\s+/g, ' '),
        entry.code + ': Recommend repo text must not be truncated');
      for (const line of lines) {
        assert.ok(measure(line, 20) <= 600, entry.code + ': Recommend repo line overflows: ' + line);
      }
    }
  }
  console.log('ok - About layout fits all languages (Greek release note wraps)');

  /* ---- repository card descriptions wrap inside the card ---- */
  const bundledCatalog = require('./catalog').loadBundled();
  const firstRepo = bundledCatalog.getRepository('bmrmodz-dev');
  assert.strictEqual(firstRepo.title, 'BMRMODZ');
  const cardWidth = 1000;
  const descLines = layout.wrapText(measure, firstRepo.description, cardWidth, 16, 3);
  assert.ok(descLines.length === 3, 'BMRMODZ description should fit in three card lines');
  for (const line of descLines) {
    assert.ok(measure(line, 16) <= cardWidth, 'repository card description line overflows: ' + line);
    assert.ok(!line.endsWith('...'), 'repository card description should wrap without truncation');
  }
  const idrive = bundledCatalog.getRepository('robertnisipeanu-idrive-apps');
  assert.strictEqual(idrive.title, 'iDrive Apps');
  assert.strictEqual(idrive.repo, 'robertnisipeanu/idrive-apps');
  const idriveLines = layout.wrapText(measure, idrive.description, 1000, 16, 3);
  assert.ok(idriveLines.length >= 1 && idriveLines.length <= 3, 'iDrive Apps description must fit in three card lines');
  for (const line of idriveLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive Apps card description line overflows: ' + line);
  }
  const idriveOwner = layout.fitText(measure, 'robertnisipeanu', 700, 14, 10);
  assert.ok(measure(idriveOwner.value, idriveOwner.size) <= 700, 'secondary owner identifier overflows the card');
  const bimmer = bundledCatalog.getRepository('bimmer-lab-apps');
  assert.strictEqual(bimmer.title, 'Bimmer Lab Apps');
  assert.strictEqual(bimmer.repo, 'bimmer-lab/apps');
  const bimmerLines = layout.wrapText(measure, bimmer.description, 1000, 16, 3);
  assert.ok(bimmerLines.length >= 1 && bimmerLines.length <= 3, 'Bimmer Lab Apps description must fit in three card lines');
  for (const line of bimmerLines) {
    assert.ok(measure(line, 16) <= 1000, 'Bimmer Lab Apps card description line overflows: ' + line);
  }
  const bimmerOwner = layout.fitText(measure, 'bimmer-lab', 700, 14, 10);
  assert.ok(measure(bimmerOwner.value, bimmerOwner.size) <= 700, 'Bimmer Lab Apps owner identifier overflows the card');
  const carplay = bundledCatalog.getRepository('isaakbruno2-carplay-map-cluster');
  assert.strictEqual(carplay.title, 'CarPlay Map Cluster');
  assert.strictEqual(carplay.repo, 'isaakbruno2/carplay-map-cluster');
  const carplayLines = layout.wrapText(measure, carplay.description, 1000, 16, 3);
  assert.ok(carplayLines.length >= 1 && carplayLines.length <= 3, 'CarPlay Map Cluster description must fit in three card lines');
  for (const line of carplayLines) {
    assert.ok(measure(line, 16) <= 1000, 'CarPlay Map Cluster card description line overflows: ' + line);
  }
  const carplayOwner = layout.fitText(measure, 'isaakbruno2', 700, 14, 10);
  assert.ok(measure(carplayOwner.value, carplayOwner.size) <= 700, 'CarPlay Map Cluster owner identifier overflows the card');
  const eva = bundledCatalog.getRepository('penguindukeydauto-idrive7-evahud');
  assert.strictEqual(eva.title, 'EVA HUD');
  assert.strictEqual(eva.repo, 'PenguinDukeYDAuto/idrive7-EVAHUD');
  const evaLines = layout.wrapText(measure, eva.description, 1000, 16, 3);
  assert.ok(evaLines.length >= 1 && evaLines.length <= 3, 'EVA HUD description must fit in three card lines');
  for (const line of evaLines) {
    assert.ok(measure(line, 16) <= 1000, 'EVA HUD card description line overflows: ' + line);
  }
  const evaOwner = layout.fitText(measure, 'PenguinDukeYDAuto', 700, 14, 10);
  assert.ok(measure(evaOwner.value, evaOwner.size) <= 700, 'EVA HUD owner identifier overflows the card');
  const cluster = bundledCatalog.getRepository('cruzen991-cluster');
  assert.strictEqual(cluster.title, 'ARC Cluster');
  assert.strictEqual(cluster.repo, 'cruzen991/Cluster');
  const clusterLines = layout.wrapText(measure, cluster.description, 1000, 16, 3);
  assert.ok(clusterLines.length >= 1 && clusterLines.length <= 3, 'ARC Cluster description must fit in three card lines');
  for (const line of clusterLines) {
    assert.ok(measure(line, 16) <= 1000, 'ARC Cluster card description line overflows: ' + line);
  }
  const clusterOwner = layout.fitText(measure, 'cruzen991', 700, 14, 10);
  assert.ok(measure(clusterOwner.value, clusterOwner.size) <= 700, 'ARC Cluster owner identifier overflows the card');
  const gear = bundledCatalog.getRepository('sergshamiryan-mgu-gear-cluster');
  assert.strictEqual(gear.title, 'Gear on Cluster');
  assert.strictEqual(gear.repo, 'sergshamiryan/mgu-gear-cluster');
  const gearLines = layout.wrapText(measure, gear.description, 1000, 16, 3);
  assert.ok(gearLines.length >= 1 && gearLines.length <= 3, 'Gear on Cluster description must fit in three card lines');
  for (const line of gearLines) {
    assert.ok(measure(line, 16) <= 1000, 'Gear on Cluster card description line overflows: ' + line);
  }
  const gearOwner = layout.fitText(measure, 'sergshamiryan', 700, 14, 10);
  assert.ok(measure(gearOwner.value, gearOwner.size) <= 700, 'Gear on Cluster owner identifier overflows the card');
  const waze = bundledCatalog.getRepository('justanotherpu-waze-hud');
  assert.strictEqual(waze.title, 'Waze HUD');
  assert.strictEqual(waze.repo, 'JustAnotherPU/waze-hud');
  const wazeLines = layout.wrapText(measure, waze.description, 1000, 16, 3);
  assert.ok(wazeLines.length >= 1 && wazeLines.length <= 3, 'Waze HUD description must fit in three card lines');
  for (const line of wazeLines) {
    assert.ok(measure(line, 16) <= 1000, 'Waze HUD card description line overflows: ' + line);
  }
  const wazeOwner = layout.fitText(measure, 'JustAnotherPU', 700, 14, 10);
  assert.ok(measure(wazeOwner.value, wazeOwner.size) <= 700, 'Waze HUD owner identifier overflows the card');
  const vizualyse = bundledCatalog.getRepository('vizualyse-idrive-apps');
  assert.strictEqual(vizualyse.title, 'Vizualyse iDrive Apps');
  assert.strictEqual(vizualyse.repo, 'Vizualyse/idrive-apps');
  const vizualyseLines = layout.wrapText(measure, vizualyse.description, 1000, 16, 3);
  assert.ok(vizualyseLines.length >= 1 && vizualyseLines.length <= 3, 'Vizualyse description must fit in three card lines');
  for (const line of vizualyseLines) {
    assert.ok(measure(line, 16) <= 1000, 'Vizualyse card description line overflows: ' + line);
  }
  const vizualyseOwner = layout.fitText(measure, 'Vizualyse', 700, 14, 10);
  assert.ok(measure(vizualyseOwner.value, vizualyseOwner.size) <= 700, 'Vizualyse owner identifier overflows the card');
  const vlad = bundledCatalog.getRepository('impossible43-vlad-mgu-apps');
  assert.strictEqual(vlad.title, 'Vlad MGU Apps');
  assert.strictEqual(vlad.repo, 'Impossible43/vlad-mgu-apps');
  const vladLines = layout.wrapText(measure, vlad.description, 1000, 16, 3);
  assert.ok(vladLines.length >= 1 && vladLines.length <= 3, 'Vlad MGU Apps description must fit in three card lines');
  for (const line of vladLines) {
    assert.ok(measure(line, 16) <= 1000, 'Vlad MGU Apps card description line overflows: ' + line);
  }
  const vladOwner = layout.fitText(measure, 'Impossible43', 700, 14, 10);
  assert.ok(measure(vladOwner.value, vladOwner.size) <= 700, 'Vlad MGU Apps owner identifier overflows the card');
  const hamad = bundledCatalog.getRepository('noth4m4d-mgu-hamadstools');
  assert.strictEqual(hamad.title, 'Hamad\'s MGU Tools');
  assert.strictEqual(hamad.repo, 'noth4m4d/mgu-hamadstools');
  const hamadLines = layout.wrapText(measure, hamad.description, 1000, 16, 3);
  assert.ok(hamadLines.length >= 1 && hamadLines.length <= 3, 'Hamad\'s MGU Tools description must fit in three card lines');
  for (const line of hamadLines) {
    assert.ok(measure(line, 16) <= 1000, 'Hamad\'s MGU Tools card description line overflows: ' + line);
  }
  const hamadOwner = layout.fitText(measure, 'noth4m4d', 700, 14, 10);
  assert.ok(measure(hamadOwner.value, hamadOwner.size) <= 700, 'Hamad\'s MGU Tools owner identifier overflows the card');
  const idriveCustom = bundledCatalog.getRepository('cauliflowermossgrape-idrive7-apps');
  assert.strictEqual(idriveCustom.title, 'iDrive Custom Apps');
  assert.strictEqual(idriveCustom.repo, 'cauliflowermossgrape/idrive7-apps');
  const idriveCustomLines = layout.wrapText(measure, idriveCustom.description, 1000, 16, 3);
  assert.ok(idriveCustomLines.length >= 1 && idriveCustomLines.length <= 3, 'iDrive Custom Apps description must fit in three card lines');
  for (const line of idriveCustomLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive Custom Apps card description line overflows: ' + line);
  }
  const idriveCustomOwner = layout.fitText(measure, 'cauliflowermossgrape', 700, 14, 10);
  assert.ok(measure(idriveCustomOwner.value, idriveCustomOwner.size) <= 700, 'iDrive Custom Apps owner identifier overflows the card');
  const mguApps = bundledCatalog.getRepository('namelsmissing-mgu-apps');
  assert.strictEqual(mguApps.title, 'MGU Apps');
  assert.strictEqual(mguApps.repo, 'NamelsMissing/mgu-apps');
  const mguAppsLines = layout.wrapText(measure, mguApps.description, 1000, 16, 3);
  assert.ok(mguAppsLines.length >= 1 && mguAppsLines.length <= 3, 'MGU Apps description must fit in three card lines');
  for (const line of mguAppsLines) {
    assert.ok(measure(line, 16) <= 1000, 'MGU Apps card description line overflows: ' + line);
  }
  const mguAppsOwner = layout.fitText(measure, 'NamelsMissing', 700, 14, 10);
  assert.ok(measure(mguAppsOwner.value, mguAppsOwner.size) <= 700, 'MGU Apps owner identifier overflows the card');
  const bmwApps = bundledCatalog.getRepository('aurelmarius-bmw-apps');
  assert.strictEqual(bmwApps.title, 'BMW Apps');
  assert.strictEqual(bmwApps.repo, 'aurelmarius/bmw-apps');
  const bmwAppsLines = layout.wrapText(measure, bmwApps.description, 1000, 16, 3);
  assert.ok(bmwAppsLines.length >= 1 && bmwAppsLines.length <= 3, 'BMW Apps description must fit in three card lines');
  for (const line of bmwAppsLines) {
    assert.ok(measure(line, 16) <= 1000, 'BMW Apps card description line overflows: ' + line);
  }
  const bmwAppsOwner = layout.fitText(measure, 'aurelmarius', 700, 14, 10);
  assert.ok(measure(bmwAppsOwner.value, bmwAppsOwner.size) <= 700, 'BMW Apps owner identifier overflows the card');
  const arefApps = bundledCatalog.getRepository('arefahmad-idrive7-apps');
  assert.strictEqual(arefApps.title, 'iDrive 7 Apps');
  assert.strictEqual(arefApps.repo, 'arefahmad/idrive7-apps');
  const arefAppsLines = layout.wrapText(measure, arefApps.description, 1000, 16, 3);
  assert.ok(arefAppsLines.length >= 1 && arefAppsLines.length <= 3, 'iDrive 7 Apps description must fit in three card lines');
  for (const line of arefAppsLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive 7 Apps card description line overflows: ' + line);
  }
  const arefAppsOwner = layout.fitText(measure, 'arefahmad', 700, 14, 10);
  assert.ok(measure(arefAppsOwner.value, arefAppsOwner.size) <= 700, 'iDrive 7 Apps owner identifier overflows the card');
  const pinguApps = bundledCatalog.getRepository('pinguinooo-idrive7-apps');
  assert.strictEqual(pinguApps.title, 'iDrive 7 Apps');
  assert.strictEqual(pinguApps.repo, 'pinguinooo/idrive7-apps');
  const pinguAppsLines = layout.wrapText(measure, pinguApps.description, 1000, 16, 3);
  assert.ok(pinguAppsLines.length >= 1 && pinguAppsLines.length <= 3, 'pinguinooo iDrive 7 Apps description must fit in three card lines');
  for (const line of pinguAppsLines) {
    assert.ok(measure(line, 16) <= 1000, 'pinguinooo iDrive 7 Apps card description line overflows: ' + line);
  }
  const pinguAppsOwner = layout.fitText(measure, 'pinguinooo', 700, 14, 10);
  assert.ok(measure(pinguAppsOwner.value, pinguAppsOwner.size) <= 700, 'pinguinooo iDrive 7 Apps owner identifier overflows the card');
  const systemTools = bundledCatalog.getRepository('justanotherpu-mgu-apps');
  assert.strictEqual(systemTools.title, 'MGU System Tools');
  assert.strictEqual(systemTools.repo, 'JustAnotherPU/mgu-apps');
  const systemToolsLines = layout.wrapText(measure, systemTools.description, 1000, 16, 3);
  assert.ok(systemToolsLines.length >= 1 && systemToolsLines.length <= 3, 'MGU System Tools description must fit in three card lines');
  for (const line of systemToolsLines) {
    assert.ok(measure(line, 16) <= 1000, 'MGU System Tools card description line overflows: ' + line);
  }
  const systemToolsOwner = layout.fitText(measure, 'JustAnotherPU', 700, 14, 10);
  assert.ok(measure(systemToolsOwner.value, systemToolsOwner.size) <= 700, 'MGU System Tools owner identifier overflows the card');
  const monVitals = bundledCatalog.getRepository('benspa900-mon-vitals-idrive7');
  assert.strictEqual(monVitals.title, 'Mon Vitals iDrive 7');
  assert.strictEqual(monVitals.repo, 'benspa900/mon-vitals-idrive7');
  const monVitalsLines = layout.wrapText(measure, monVitals.description, 1000, 16, 3);
  assert.ok(monVitalsLines.length >= 1 && monVitalsLines.length <= 3, 'Mon Vitals iDrive 7 description must fit in three card lines');
  for (const line of monVitalsLines) {
    assert.ok(measure(line, 16) <= 1000, 'Mon Vitals iDrive 7 card description line overflows: ' + line);
  }
  const monVitalsOwner = layout.fitText(measure, 'benspa900', 700, 14, 10);
  assert.ok(measure(monVitalsOwner.value, monVitalsOwner.size) <= 700, 'Mon Vitals iDrive 7 owner identifier overflows the card');
  const hexlayApps = bundledCatalog.getRepository('hexlay-idrive7-custom-apps');
  assert.strictEqual(hexlayApps.title, 'iDrive 7 Custom Apps');
  assert.strictEqual(hexlayApps.repo, 'hexlay/idrive7-custom-apps');
  const hexlayLines = layout.wrapText(measure, hexlayApps.description, 1000, 16, 3);
  assert.ok(hexlayLines.length >= 1 && hexlayLines.length <= 3, 'iDrive 7 Custom Apps description must fit in three card lines');
  for (const line of hexlayLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive 7 Custom Apps card description line overflows: ' + line);
  }
  const hexlayOwner = layout.fitText(measure, 'hexlay', 700, 14, 10);
  assert.ok(measure(hexlayOwner.value, hexlayOwner.size) <= 700, 'iDrive 7 Custom Apps owner identifier overflows the card');
  const rideTube = bundledCatalog.getRepository('justanotherpu-ridetube');
  assert.strictEqual(rideTube.title, 'RideTube');
  assert.strictEqual(rideTube.repo, 'JustAnotherPU/ridetube');
  const rideTubeLines = layout.wrapText(measure, rideTube.description, 1000, 16, 3);
  assert.ok(rideTubeLines.length >= 1 && rideTubeLines.length <= 3, 'RideTube description must fit in three card lines');
  for (const line of rideTubeLines) {
    assert.ok(measure(line, 16) <= 1000, 'RideTube card description line overflows: ' + line);
  }
  const rideTubeOwner = layout.fitText(measure, 'JustAnotherPU', 700, 14, 10);
  assert.ok(measure(rideTubeOwner.value, rideTubeOwner.size) <= 700, 'RideTube owner identifier overflows the card');
  const rideWatch = bundledCatalog.getRepository('justanotherpu-ridewatch');
  assert.strictEqual(rideWatch.title, 'RideWatch');
  assert.strictEqual(rideWatch.repo, 'JustAnotherPU/ridewatch');
  const rideWatchLines = layout.wrapText(measure, rideWatch.description, 1000, 16, 3);
  assert.ok(rideWatchLines.length >= 1 && rideWatchLines.length <= 3, 'RideWatch description must fit in three card lines');
  for (const line of rideWatchLines) {
    assert.ok(measure(line, 16) <= 1000, 'RideWatch card description line overflows: ' + line);
  }
  const rideWatchOwner = layout.fitText(measure, 'JustAnotherPU', 700, 14, 10);
  assert.ok(measure(rideWatchOwner.value, rideWatchOwner.size) <= 700, 'RideWatch owner identifier overflows the card');
  const moonride = bundledCatalog.getRepository('justanotherpu-moonride');
  assert.strictEqual(moonride.title, 'Moonride');
  assert.strictEqual(moonride.repo, 'JustAnotherPU/moonride');
  const moonrideLines = layout.wrapText(measure, moonride.description, 1000, 16, 3);
  assert.ok(moonrideLines.length >= 1 && moonrideLines.length <= 3, 'Moonride description must fit in three card lines');
  for (const line of moonrideLines) {
    assert.ok(measure(line, 16) <= 1000, 'Moonride card description line overflows: ' + line);
  }
  const moonrideOwner = layout.fitText(measure, 'JustAnotherPU', 700, 14, 10);
  assert.ok(measure(moonrideOwner.value, moonrideOwner.size) <= 700, 'Moonride owner identifier overflows the card');
  const browser = bundledCatalog.getRepository('pllanaio-mgu-browser');
  assert.strictEqual(browser.title, 'MGU Browser');
  assert.strictEqual(browser.repo, 'pllanaio/mgu-browser');
  const browserLines = layout.wrapText(measure, browser.description, 1000, 16, 3);
  assert.ok(browserLines.length >= 1 && browserLines.length <= 3, 'MGU Browser description must fit in three card lines');
  for (const line of browserLines) {
    assert.ok(measure(line, 16) <= 1000, 'MGU Browser card description line overflows: ' + line);
  }
  const browserOwner = layout.fitText(measure, 'pllanaio', 700, 14, 10);
  assert.ok(measure(browserOwner.value, browserOwner.size) <= 700, 'MGU Browser owner identifier overflows the card');
  const bube = bundledCatalog.getRepository('drake1804-bube-releases');
  assert.strictEqual(bube.title, 'Bube Releases');
  assert.strictEqual(bube.repo, 'Drake1804/bube-releases');
  const bubeLines = layout.wrapText(measure, bube.description, 1000, 16, 3);
  assert.ok(bubeLines.length >= 1 && bubeLines.length <= 3, 'Bube Releases description must fit in three card lines');
  for (const line of bubeLines) {
    assert.ok(measure(line, 16) <= 1000, 'Bube Releases card description line overflows: ' + line);
  }
  const bubeOwner = layout.fitText(measure, 'Drake1804', 700, 14, 10);
  assert.ok(measure(bubeOwner.value, bubeOwner.size) <= 700, 'Bube Releases owner identifier overflows the card');
  const bmwGames = bundledCatalog.getRepository('aurelmarius-bmw-games');
  assert.strictEqual(bmwGames.title, 'BMW Games');
  assert.strictEqual(bmwGames.repo, 'aurelmarius/bmw-games');
  const bmwGamesLines = layout.wrapText(measure, bmwGames.description, 1000, 16, 3);
  assert.ok(bmwGamesLines.length >= 1 && bmwGamesLines.length <= 3, 'BMW Games description must fit in three card lines');
  for (const line of bmwGamesLines) {
    assert.ok(measure(line, 16) <= 1000, 'BMW Games card description line overflows: ' + line);
  }
  const bmwGamesOwner = layout.fitText(measure, 'aurelmarius', 700, 14, 10);
  assert.ok(measure(bmwGamesOwner.value, bmwGamesOwner.size) <= 700, 'BMW Games owner identifier overflows the card');
  const idriveGames = bundledCatalog.getRepository('iabadia-idrive-games');
  assert.strictEqual(idriveGames.title, 'iDrive Games');
  assert.strictEqual(idriveGames.repo, 'iAbadia/idrive-games');
  const idriveGamesLines = layout.wrapText(measure, idriveGames.description, 1000, 16, 3);
  assert.ok(idriveGamesLines.length >= 1 && idriveGamesLines.length <= 3, 'iDrive Games description must fit in three card lines');
  for (const line of idriveGamesLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive Games card description line overflows: ' + line);
  }
  const idriveGamesOwner = layout.fitText(measure, 'iAbadia', 700, 14, 10);
  assert.ok(measure(idriveGamesOwner.value, idriveGamesOwner.size) <= 700, 'iDrive Games owner identifier overflows the card');
  const mguGames = bundledCatalog.getRepository('mistergahan-mgu-backgammon');
  assert.strictEqual(mguGames.title, 'MGU Games');
  assert.strictEqual(mguGames.repo, 'mistergahan/mgu-backgammon');
  const mguGamesLines = layout.wrapText(measure, mguGames.description, 1000, 16, 3);
  assert.ok(mguGamesLines.length >= 1 && mguGamesLines.length <= 3, 'MGU Games description must fit in three card lines');
  for (const line of mguGamesLines) {
    assert.ok(measure(line, 16) <= 1000, 'MGU Games card description line overflows: ' + line);
  }
  const mguGamesOwner = layout.fitText(measure, 'mistergahan', 700, 14, 10);
  assert.ok(measure(mguGamesOwner.value, mguGamesOwner.size) <= 700, 'MGU Games owner identifier overflows the card');
  const storeApps = bundledCatalog.getRepository('evangoyuk-mgu-store-apps');
  assert.strictEqual(storeApps.title, 'MGU Store Apps');
  assert.strictEqual(storeApps.repo, 'evangoyuk/mgu-store-apps');
  const storeAppsLines = layout.wrapText(measure, storeApps.description, 1000, 16, 3);
  assert.ok(storeAppsLines.length >= 1 && storeAppsLines.length <= 3, 'MGU Store Apps description must fit in three card lines');
  for (const line of storeAppsLines) {
    assert.ok(measure(line, 16) <= 1000, 'MGU Store Apps card description line overflows: ' + line);
  }
  const storeAppsOwner = layout.fitText(measure, 'evangoyuk', 700, 14, 10);
  assert.ok(measure(storeAppsOwner.value, storeAppsOwner.size) <= 700, 'MGU Store Apps owner identifier overflows the card');
  const ambient = bundledCatalog.getRepository('sembsa-idrive7-ambient');
  assert.strictEqual(ambient.title, 'iDrive 7 Ambient');
  assert.strictEqual(ambient.repo, 'sembsa/idrive7-ambient');
  const ambientLines = layout.wrapText(measure, ambient.description, 1000, 16, 3);
  assert.ok(ambientLines.length >= 1 && ambientLines.length <= 3, 'iDrive 7 Ambient description must fit in three card lines');
  for (const line of ambientLines) {
    assert.ok(measure(line, 16) <= 1000, 'iDrive 7 Ambient card description line overflows: ' + line);
  }
  const ambientOwner = layout.fitText(measure, 'sembsa', 700, 14, 10);
  assert.ok(measure(ambientOwner.value, ambientOwner.size) <= 700, 'iDrive 7 Ambient owner identifier overflows the card');
  const x3 = bundledCatalog.getRepository('istt1899-x3');
  assert.strictEqual(x3.title, 'X3 MGU Apps');
  assert.strictEqual(x3.repo, 'istt1899/x3');
  const x3Lines = layout.wrapText(measure, x3.description, 1000, 16, 3);
  assert.ok(x3Lines.length >= 1 && x3Lines.length <= 3, 'X3 MGU Apps description must fit in three card lines');
  for (const line of x3Lines) {
    assert.ok(measure(line, 16) <= 1000, 'X3 MGU Apps card description line overflows: ' + line);
  }
  const x3Owner = layout.fitText(measure, 'istt1899', 700, 14, 10);
  assert.ok(measure(x3Owner.value, x3Owner.size) <= 700, 'X3 MGU Apps owner identifier overflows the card');
  console.log('ok - repository card description wrapping');

  /* ---- category filter labels fit in the Catalog list header ---- */
  const categories = require('./categories');
  assert.strictEqual(categories.FILTERS.length, 5, 'the All button is removed; five category toggles remain');
  for (const entry of catalogLanguages()) {
    const translate = translator(entry.table);
    let items = [];
    for (let size = 14; size >= 10; size--) {
      items = categories.FILTERS.map(filter => {
        const label = layout.fitText(measure, translate(filter.key) === filter.key ? filter.text : translate(filter.key), 260, size, 8, { font: 'bold' });
        return measure(label.value, label.size, { font: 'bold' }) + 41;
      });
      const total = items.reduce((sum, width) => sum + width, 0) + 8 * (items.length - 1);
      if (total <= 1412 || size === 10) break;
    }
    const total = items.reduce((sum, width) => sum + width, 0) + 8 * (items.length - 1);
    assert.ok(total <= 1412, entry.code + ': category filter row overflows Catalog header (' + total + ' px)');
  }
  console.log('ok - category filter row fits all languages');

  /* ---- sort panel option labels fit in the MGU Store style panel ---- */
  const sorting = require('./sorting');
  assert.strictEqual(sorting.SORT_OPTIONS.length, 4);
  for (const entry of catalogLanguages()) {
    const translate = translator(entry.table);
    for (const option of sorting.SORT_OPTIONS) {
      const label = layout.fitText(measure, translate(option.key) === option.key ? option.text : translate(option.key), 287, 18, 12);
      assert.ok(measure(label.value, label.size) <= 287, entry.code + ': sort row label overflows panel: ' + option.id);
      assert.ok(label.value.trim().length > 0, entry.code + ': sort row label is empty: ' + option.id);
    }
  }
  console.log('ok - sort panel labels fit all languages');

  /* ---- empty state UI wiring ---- */
  const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(mainJs.includes("t('No repositories are available yet.')"), 'repo list empty state must use the localized key');
  assert.ok(mainJs.includes("t('No applications are available in this repository.')"), 'application list empty state must use the localized key');
  assert.ok(mainJs.includes('repos.length === 0'), 'repository list must check for an empty catalog');
  assert.ok(mainJs.includes('apps.length === 0'), 'application list must check for an empty repository');
  console.log('ok - empty state messages wired');

  /* ---- viewport target clipping ---- */
  assert.deepStrictEqual(layout.clipRectToViewport(64, 150, 1472, 92, 122, 492), { x: 64, y: 150, w: 1472, h: 92 });
  assert.deepStrictEqual(layout.clipRectToViewport(64, 80, 1472, 92, 122, 492), { x: 64, y: 122, w: 1472, h: 50 });
  assert.deepStrictEqual(layout.clipRectToViewport(64, 450, 1472, 92, 122, 492), { x: 64, y: 450, w: 1472, h: 42 });
  assert.deepStrictEqual(layout.clipRectToViewport(64, 70, 1472, 92, 122, 492), { x: 64, y: 122, w: 1472, h: 40 });
  assert.strictEqual(layout.clipRectToViewport(64, 30, 1472, 92, 122, 492), null);
  assert.strictEqual(layout.clipRectToViewport(64, 492, 1472, 92, 122, 492), null);
  assert.strictEqual(layout.clipRectToViewport(64, 100, 0, 92, 122, 492), null);
  assert.strictEqual(layout.clipRectToViewport(64, 100, 1472, 0, 122, 492), null);
  assert.ok(mainJs.includes('layout.clipRectToViewport('), 'row targets must use the viewport clipping helper');
  assert.ok(mainJs.includes("const visible = layout.clipRectToViewport(x, y, right - x, rowHeight, top, viewBottom);"),
    'both scrolling lists must clip row targets to the viewport');
  console.log('ok - scrolling target clipping');

  /* ---- icon indentation from decoded runs ---- */
  assert.strictEqual(layout.iconOffset(null, 24, 92), 24);
  assert.strictEqual(layout.iconOffset(undefined, 24, 92), 24);
  assert.strictEqual(layout.iconOffset([], 24, 92), 24);
  assert.strictEqual(layout.iconOffset([{ x: 0, y: 0, width: 1, height: 1, color: 1 }], 24, 92), 92);
  assert.strictEqual(layout.iconOffset(null, 64, 178), 64);
  assert.ok(mainJs.includes('layout.iconOffset(runs, 24, 92)'), 'application list must indent from decoded icon runs');
  assert.ok(mainJs.includes('layout.iconOffset(iconRuns, x, x + 114)'), 'application detail must indent from decoded icon runs');
  assert.ok(!mainJs.includes('const offset = app.icon ? 92 : 24'), 'declared icon filename must not control indentation');
  assert.ok(!mainJs.includes('const textX = app.icon ? x + 114 : x'), 'declared icon filename must not control detail indentation');
  console.log('ok - icon indentation and empty-state layout');

  /* ---- repository-list scroll capture and restore ---- */
  const scrollGeometry = { top: 124, rowHeight: 180, gap: 14 };
  const scrollItems = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(key => ({ key: key }));
  const scrollMax = 8 * (180 + 14) - 14 - (492 - 124);
  const topSnapshot = layout.captureListScroll(0, scrollItems, scrollGeometry);
  assert.deepStrictEqual(topSnapshot, { scroll: 0, anchorKey: 'a', anchorOffset: 0 });
  assert.strictEqual(layout.restoreListScroll(topSnapshot, scrollItems, scrollMax, scrollGeometry), 0,
    'opening from the top and returning restores the top');
  const midSnapshot = layout.captureListScroll(250, scrollItems, scrollGeometry);
  assert.strictEqual(midSnapshot.anchorKey, 'b');
  assert.strictEqual(midSnapshot.anchorOffset, -56);
  assert.strictEqual(layout.restoreListScroll(midSnapshot, scrollItems, scrollMax, scrollGeometry), 250,
    'opening from the middle and returning restores the exact scroll position');
  const bottomSnapshot = layout.captureListScroll(scrollMax, scrollItems, scrollGeometry);
  assert.strictEqual(layout.restoreListScroll(bottomSnapshot, scrollItems, scrollMax, scrollGeometry), scrollMax,
    'opening near the bottom and returning restores the exact bottom position');
  const repeated = layout.restoreListScroll(midSnapshot, scrollItems, scrollMax, scrollGeometry);
  const repeatedSnapshot = layout.captureListScroll(repeated, scrollItems, scrollGeometry);
  assert.strictEqual(layout.restoreListScroll(repeatedSnapshot, scrollItems, scrollMax, scrollGeometry), 250,
    'repeated repository detail visits preserve the position');
  const changedItems = [{ key: 'new-top' }, { key: 'a' }, { key: 'b' }, { key: 'c' }, { key: 'd' }];
  const anchored = layout.restoreListScroll(midSnapshot, changedItems, 1000, scrollGeometry);
  assert.strictEqual(anchored, 2 * (180 + 14) - (-56),
    'a changed list restores using the previously visible repository anchor');
  assert.strictEqual(layout.restoreListScroll(midSnapshot, changedItems, 200, scrollGeometry), 200,
    'restored position is clamped when the changed list is shorter');
  assert.strictEqual(layout.restoreListScroll(midSnapshot, [{ key: 'other' }], 400, scrollGeometry), 250,
    'missing anchor falls back to the previously saved scroll position');
  assert.strictEqual(layout.restoreListScroll(null, scrollItems, scrollMax, scrollGeometry), 0,
    'fresh launch starts at the top');
  assert.ok(mainJs.includes('let catalogScroll = 0;'), 'fresh application launch must initialise the repository list at top');
  assert.ok(mainJs.includes('repositoryListReturn = captureRepositoryListReturn();'),
    'opening a repository must remember the repository-list scroll position');
  assert.ok(mainJs.includes('pendingRepositoryListRestore = repositoryListReturn'),
    'BACK from a repository must schedule restoration of the saved position');
  assert.ok(mainJs.includes('catalogScroll = layout.restoreListScroll(pendingRepositoryListRestore, repos, catalogMaxScroll'),
    'repository list must restore the saved position after its layout is ready');
  assert.ok(mainJs.includes("if (previous.name === 'repositories' && next.name === 'applications')"),
    'repository-list scroll is scoped to repository navigation only');
  const openApplicationBody = mainJs.slice(mainJs.indexOf('function openApplication(key)'), mainJs.indexOf('function goBack()'));
  assert.ok(openApplicationBody.includes('resetCatalogScroll();'),
    'application detail and other screens must retain their existing scroll behaviour');
  console.log('ok - repository list scroll position restore');

  /* ---- Store checkmark placement in repository cards ---- */
  const noCheckHeading = layout.repositoryHeadingLayout(90, 120, 200, { check: false });
  assert.deepStrictEqual(noCheckHeading, { check: null, categoryX: 224 });
  const storeHeading = layout.repositoryHeadingLayout(90, 120, 200, { check: true });
  assert.ok(storeHeading.check, 'confirmed Store repository must place a checkmark');
  assert.strictEqual(storeHeading.check.x, 214, 'checkmark starts immediately after the repository name');
  assert.strictEqual(storeHeading.check.y, 221);
  assert.strictEqual(storeHeading.check.size, 16);
  assert.strictEqual(storeHeading.categoryX, 236, 'category badges follow the checkmark');
  assert.ok(storeHeading.check.x > 210 && storeHeading.check.x + storeHeading.check.size <= storeHeading.categoryX,
    'checkmark must sit between the repository name and category badges');
  assert.ok(storeHeading.categoryX >= noCheckHeading.categoryX);
  assert.ok(storeHeading.categoryX - noCheckHeading.categoryX <= 14,
    'visible checkmark must not unnecessarily shift category badges');
  assert.ok(mainJs.includes("const STORE_CHECK_COLOR = '#3ecf8e';"), 'Store checkmark must be green');
  assert.ok(mainJs.includes("return !!(storeState && storeState.known && storeState.present);"),
    'checkmark visibility must require confirmed known Store membership');
  assert.ok(mainJs.includes('layout.repositoryHeadingLayout(x + 26, titleWidth, y, {'),
    'repository cards must use the shared heading layout');
  assert.strictEqual(mainJs.split('layout.repositoryHeadingLayout(').length - 1, 1,
    'Store indicator layout must be applied only in the main repository catalog');
  assert.ok(mainJs.includes('drawCheckIcon(cv, heading.check.x, heading.check.y, heading.check.size, STORE_CHECK_COLOR)'),
    'repository card must draw only the small green checkmark icon');
  assert.ok(!mainJs.includes('IN STORE') && !mainJs.includes('Already in Store'),
    'Store indicator must not add status text');
  assert.ok(mainJs.includes('const categoryLimit = right - 26 - (starsCount !== null ? 90 : 0);'),
    'star rating must stay visually separate from the Store indicator and category badges');
  console.log('ok - Store repository checkmark placement');

  console.log('all layout tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
