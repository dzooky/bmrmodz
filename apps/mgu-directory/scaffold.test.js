'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const app = require('./app.json');

const DESCRIPTION = 'Explore and install applications from curated MGU repositories.';
const NOTICE = [
  'This application is still in development phase and not ready for public use.',
  'We still working on it and will be available soon.',
  'Thank you'
];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const REQUIRED_FILES = [
  'app.json',
  'main.js',
  'catalog.js',
  'catalog-data.js',
  'catalog-cache.js',
  'catalog-sync.js',
  'browser.js',
  'layout.js',
  'images.js',
  'tabs.js',
  'png.js',
  'translations.js',
  'updater-client.js',
  'operation-journal.js',
  'component-resolver.js',
  'install-status.js',
  'install-orchestrator.js',
  'language.js',
  'categories.js',
  'sorting.js',
  'labels.js',
  'emoji-icons.js',
  'availability.js',
  'discovery.js',
  'github-cache.js',
  'app-icons.js',
  'notification-test.js',
  'notification-settings-sync.js',
  'icon.png',
  'brmodz_logo.png',
  'qr_report_bug.png',
  'qr_request_feature.png',
  'qr_instagram.png',
  'qr_facebook.png',
  'qr_kofi.png',
  'repo_suggestion_qr.png',
  'catalog-icon-app-update-manager.png',
  'catalog-icon-climate-comfort.png',
  'catalog-icon-data-provider.png',
  'catalog-icon-dpf-status.png',
  'catalog-icon-oil-service-assistant.png',
  'catalog-icon-spritmonitor.png',
  'updater-client.test.js',
  'operation-journal.test.js',
  'catalog.test.js',
  'catalog-cache.test.js',
  'catalog-sync.test.js',
  'browser.test.js',
  'layout.test.js',
  'images.test.js',
  'tabs.test.js',
  'translations.test.js',
  'component-resolver.test.js',
  'install-status.test.js',
  'install-orchestrator.test.js',
  'language.test.js',
  'notification-test.test.js',
  'notification-settings-sync.test.js',
  'categories.test.js',
  'sorting.test.js',
  'availability.test.js',
  'discovery.test.js',
  'github-cache.test.js',
  'app-icons.test.js',
  'emoji-icons.test.js',
  'scaffold.test.js'
];

function main() {
  for (const file of REQUIRED_FILES) {
    assert.ok(fs.statSync(path.join(__dirname, file)).size > 0, 'missing or empty file ' + file);
  }

  assert.strictEqual(app.id, 'mgu-directory', 'package identity must stay mgu-directory');
  assert.strictEqual(app.title, 'Repo Explorer');
  assert.strictEqual(app.description, DESCRIPTION);
  assert.strictEqual(app.version, '0.6.23');
  assert.strictEqual(Object.prototype.hasOwnProperty.call(app, 'devOnly'), false);
  assert.strictEqual(app.vendor, 'custom');
  assert.strictEqual(app.loggingId, 'MGD1');
  assert.strictEqual(app.mguInternet, true, 'availability checks need internet access');
  assert.deepStrictEqual(app.config, { customSettings: true });
  assert.strictEqual(app.screens.length, 1);
  assert.strictEqual(app.screens[0].name, 'MAIN');
  assert.strictEqual(app.screens[0].kind, 'canvas');
  assert.strictEqual(app.screens[0].title, 'Repo Explorer');
  assert.deepStrictEqual(app.screens[0].buttons, []);
  const settingKeys = app.settings.map(item => item.key);
  assert.deepStrictEqual(settingKeys, ['language', 'notifications', 'testNotification']);
  const languageSetting = app.settings.find(item => item.key === 'language');
  assert.strictEqual(languageSetting.type, 'choice');
  assert.strictEqual(languageSetting.default, 'auto');
  assert.deepStrictEqual(languageSetting.options.map(option => option[0]),
    ['en', 'de', 'es', 'fr', 'hu', 'pl', 'sk', 'cs', 'it', 'ru', 'da', 'el', 'zh-CN', 'nl', 'nb', 'pt', 'ro', 'sl', 'fi', 'sv', 'tr', 'uk']);
  const notificationsSetting = app.settings.find(item => item.key === 'notifications');
  assert.strictEqual(notificationsSetting.type, 'bool');
  assert.strictEqual(notificationsSetting.default, false);
  const testSetting = app.settings.find(item => item.key === 'testNotification');
  assert.strictEqual(testSetting.type, 'action');
  assert.strictEqual(testSetting.label, 'Show notification message');
  assert.strictEqual(testSetting.actionLabel, 'Run');
  const signal = app.signals['de.bmw.infotainment.hmi.hmicontext.HMIContext'];
  assert.ok(signal, 'automatic iDrive language signal must be present');
  assert.strictEqual(signal._instances, 'HMI_CID');
  assert.strictEqual(signal.currentDisplayLanguage, 'rs');
  assert.ok(app.requires['idrive7-renderd'], 'renderer dependency missing');
  assert.ok(app.requires['mgu-inputgate'], 'input gate dependency missing');
  assert.strictEqual(app.requires['bmrmodz-notification'], '0.3.7');
  assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.26');

  const mainJs = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  for (const line of NOTICE) {
    assert.ok(mainJs.includes(line), 'development notice line missing: ' + line);
  }
  assert.ok(mainJs.includes("mgu.run("), 'main.js must use the kit mgu.run entry point');
  assert.ok(mainJs.includes("ctx.hideButton('BTN_SETTINGS')"), 'Settings button must be hidden');
  assert.ok(mainJs.includes('G.panel('), 'panel renderer missing');
  assert.ok(mainJs.includes('G.frame('), 'frame renderer missing');
  assert.ok(mainJs.includes('cv.tabInfo ='), 'tab bar metadata missing');
  assert.ok(mainJs.includes("ui.image('MAIN_GFX'"), 'MAIN_GFX frame output missing');
  assert.ok(mainJs.includes("ctx.loop('MAIN'"), 'render loop missing');
  const languageJs = fs.readFileSync(path.join(__dirname, 'language.js'), 'utf8');
  assert.ok(languageJs.includes('idriveLanguage.watch(ctx'), 'iDrive language watcher missing');
  assert.ok(languageJs.includes('setRuntimeTranslations(catalog)'), 'runtime translations missing');
  assert.ok(mainJs.includes('Language.start(ctx)'), 'Language settings module must be started');
  assert.ok(mainJs.includes("{ font: 'bold', spacing: 1 }"), 'title typography missing');
  assert.ok(mainJs.includes("const TABS = ['Info', 'Catalog', 'Settings', 'Recommend repo', 'About'];"), 'Recommend repo must be after Settings and before About');
  assert.ok(mainJs.includes('const INFO = 0;'), 'Info must be the first page index');
  assert.ok(mainJs.includes('const SETTINGS = 2;'), 'Settings page index must be 2');
  assert.ok(mainJs.includes('const ADD_REPO = 3;'), 'Recommend repo page index must be 3');
  assert.ok(mainJs.includes('const ABOUT = 4;'), 'About page index must be 4');
  assert.ok(mainJs.includes('const BACK_BUTTON_Y = 474;'), 'Back button must sit at the bottom of the panel');
  assert.ok(mainJs.includes('const CATALOG_CONTENT_BOTTOM = 460;'), 'Catalog content must end above the bottom back button');
  assert.strictEqual(mainJs.split('drawBackButton(cv, theme);').length - 1, 2, 'Back button must be drawn on catalog detail screens and via the application list action row');
  assert.ok(mainJs.includes('function drawApplicationListActions('), 'Application list bottom actions must be wired');
  assert.ok(mainJs.includes('drawApplicationListActions(cv, theme, repo.key);'), 'Application list must draw Back and Add repo to store together');
  assert.ok(mainJs.includes('drawButton(cv, theme, x, BACK_BUTTON_Y, width, 38, label,'),
    'Add repo to store must be centered horizontally on the bottom action row');
  assert.ok(mainJs.includes('function drawAddRepoStatus('), 'Add repo to store status text must be wired');
  assert.ok(mainJs.includes('else if (page === ADD_REPO) drawAddRepo(cv, theme);'), 'Recommend repo page renderer must be wired');
  assert.ok(mainJs.includes('let page = INFO;'), 'Info must be the initial screen');
  assert.ok(mainJs.includes("require('./catalog')"), 'catalog provider must be used');
  assert.ok(mainJs.includes("require('./browser')"), 'catalog browser must be used');
  assert.ok(mainJs.includes("require('./layout')"), 'layout helpers must be used');
  assert.ok(mainJs.includes("require('./images')"), 'image loader must be used');
  assert.ok(mainJs.includes("require('./tabs')"), 'tab selection helper must be used');
  assert.ok(mainJs.includes("require('./updater-client')"), 'Updater client must be wired');
  assert.ok(mainJs.includes("require('./operation-journal')"), 'operation journal must be wired');
  assert.ok(mainJs.includes("require('./install-orchestrator')"), 'install orchestrator must be wired');
  assert.ok(mainJs.includes("require('./install-status')"), 'install status mapping must be wired');
  assert.ok(mainJs.includes("require('./kit/settings-canvas')"), 'Settings canvas must be wired');
  assert.ok(mainJs.includes("require('./language')"), 'Language settings module must be wired');
  assert.ok(mainJs.includes("require('./labels')"), 'Repository labels module must be wired');
  assert.ok(mainJs.includes("require('./emoji-icons')"), 'Colorful emoji icons module must be wired');
  assert.ok(mainJs.includes('emojiIcons.drawLabel('), 'Repository label badges must draw the emoji indicator');
  assert.ok(mainJs.includes('emojiIcons.drawCategory(cv, item.meta.id'), 'Category filter badges must draw the emoji indicator');
  assert.ok(mainJs.includes('emojiIcons.drawCategory(cv, categoryId'), 'Repository category badges must draw the emoji indicator');
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(mainJs),
    'MGU fonts lack emoji glyphs; main must draw supported vector indicators instead of literal emoji text');
  assert.ok(mainJs.includes("require('./categories')"), 'Repository categories module must be wired');
  assert.ok(mainJs.includes('drawCategoryFilters('), 'Category filter UI must be wired');
  assert.ok(mainJs.includes('filterRepositories('), 'Category filtering must be used');
  assert.ok(mainJs.includes('toggleCategoryFilter('), 'Category buttons must toggle multi-select state');
  assert.ok(mainJs.includes("require('./sorting')"), 'Repository sorting module must be wired');
  assert.ok(mainJs.includes('sortRepositories('), 'Repository sorting must be used');
  assert.ok(mainJs.includes('drawSortButton('), 'MGU Store style sort control must be wired');
  assert.ok(mainJs.includes('drawSortPanel('), 'MGU Store style sort panel must be wired');
  assert.ok(mainJs.includes('drawSortIcon('), 'MGU Store style sort icon must be drawn');
  assert.ok(mainJs.includes("state.enabledCategories"), 'Catalog must read multi-select category state');
  assert.ok(mainJs.includes("state.sort"), 'Catalog must read the selected sort state');
  assert.ok(mainJs.includes('function repositoryOwner('), 'Secondary repository owner helper must be wired');
  assert.ok(mainJs.includes('repositoryOwner(repo)'), 'Repository cards must render the secondary owner identifier');
  assert.ok(mainJs.includes("require('./availability')"), 'Repository availability module must be wired');
  assert.ok(mainJs.includes('checkRepositories('), 'Startup repository availability check must be started');
  assert.ok(mainJs.includes('filterVisibleRepositories('), 'Catalog must hide unavailable repositories');
  assert.ok(mainJs.includes('startAvailabilityChecks();'), 'Availability checks must start on launch');
  assert.ok(mainJs.includes('repositoryStars['), 'Automatic GitHub star counts must be stored in memory');
  assert.ok(mainJs.includes('sorting.sortRepositories(filtered, state.sort, repositoryStars)'),
    'Automatic stars must feed repository sorting');
  assert.ok(mainJs.includes('delete repositoryStars[key]'), 'Unavailable or failed star refreshes must clear stale values');
  assert.ok(mainJs.includes('starsCount'), 'Repository cards must render the retrieved star count');
  assert.ok(mainJs.includes("require('./discovery')"), 'Application discovery module must be wired');
  assert.ok(mainJs.includes('discoverRepositories('), 'Automatic application discovery must run on startup');
  assert.ok(mainJs.includes('startApplicationDiscovery();'), 'Application discovery must start on launch');
  assert.ok(mainJs.includes("require('./github-cache')"), 'GitHub ETag cache module must be wired');
  assert.ok(mainJs.includes('cache: githubCache'), 'Repository metadata and discovery requests must use the ETag cache');
  assert.ok(mainJs.includes('repositoryApplicationCounts'), 'Repository cards must use the discovered application count');
  assert.ok(mainJs.includes('repositoryToolCounts'), 'Tool component counts must be stored separately from applications');
  assert.ok(mainJs.includes("t('Tools')"), 'Tool component counts must use a translated label');
  assert.ok(mainJs.includes('buildWithApplications('), 'Discovered applications must populate the live catalog');
  assert.ok(mainJs.includes("require('./catalog-cache')"), 'External catalog cache module must be wired');
  assert.ok(mainJs.includes("require('./catalog-sync')"), 'External catalog sync module must be wired');
  assert.ok(mainJs.includes('catalogSyncModule.startupCatalog('), 'Startup must prefer a validated external catalog cache over the bundled fallback');
  assert.ok(mainJs.includes('catalogSyncModule.syncCatalog('), 'External catalog check must run on launch');
  assert.ok(mainJs.includes('startCatalogSync();'), 'External catalog check must start on launch');
  assert.ok(mainJs.includes('catalogModule.buildWithApplications('), 'Catalog rebuilds must keep the active repository data');
  assert.ok(!mainJs.includes('setInterval('), 'Repo Explorer must not add periodic catalog timers');
  assert.ok(mainJs.includes("'Number of installable apps'"), 'Info card must show the installable applications total');
  assert.ok(mainJs.includes('installableApplicationCount('), 'Info installable apps total must be computed dynamically');
  assert.ok(mainJs.includes("require('./notification-test')"), 'Notification test module must be wired');
  assert.ok(mainJs.includes("require('./notification-settings-sync')"), 'Central notification settings sync must be wired');
  assert.ok(mainJs.includes("app: 'mgu-directory'"), 'Central notification settings must use the Repo Explorer app id');
  assert.ok(mainJs.includes('notificationSync.start()'), 'Central notification settings sync must start');
  assert.ok(mainJs.includes("settingsCanvas.draw("), 'Settings page renderer missing');
  assert.ok(mainJs.includes("ctx.settings.onAction('testNotification'"), 'Test notification action must be wired');
  assert.ok(mainJs.includes('installApplication(app.key)'), 'application detail must trigger the install action');
  assert.ok(mainJs.includes('statusFor(app.key)'), 'application detail must read orchestrator status');
  assert.ok(mainJs.includes('UpdaterClient'), 'UpdaterClient must be instantiated');
  assert.ok(mainJs.includes('layout.clipRectToViewport('), 'row targets must be clipped to the viewport');
  assert.ok(mainJs.includes("require('./app-icons')"), 'Application icon resolver must be wired');
  assert.ok(mainJs.includes('appIcons.preload(repository, result.applications)'), 'Discovered applications must preload their real icons');
  assert.ok(mainJs.includes('appIcons.runs(app.key, 56, 56)'), 'Application list must render the resolved application icon');
  assert.ok(mainJs.includes('appIcons.runs(app.key, 88, 88)'), 'Application detail must render the resolved application icon');
  assert.ok(mainJs.includes('layout.iconOffset('), 'icon indentation must come from decoded icon runs');
  assert.ok(mainJs.includes("t('No repositories are available yet.')"), 'empty catalog message missing');
  assert.ok(mainJs.includes("t('No applications are available in this repository.')"), 'empty repository message missing');
  assert.ok(mainJs.includes('function drawInfo('), 'Info screen renderer missing');
  assert.ok(mainJs.includes('function drawRepositoryList('), 'repository list renderer missing');
  assert.ok(mainJs.includes('function drawApplicationList('), 'application list renderer missing');
  assert.ok(!mainJs.includes('function drawRepositoryDetail('), 'repository description page must be removed');
  assert.ok(mainJs.includes("openApplications(repo.key)"), 'repository cards must open the application list directly');
  assert.ok(mainJs.includes('function drawApplicationDetail('), 'application detail renderer missing');
  assert.ok(mainJs.includes('function drawAbout('), 'About renderer missing');
  assert.ok(mainJs.includes('function drawAddRepo('), 'Recommend repo renderer missing');
  assert.ok(mainJs.includes("const ADD_REPO_QR_FILE = 'repo_suggestion_qr.png';"), 'Recommend repo QR asset must be wired');
  assert.ok(mainJs.includes('const ADD_REPO_QR_SIZE = 200;'), 'Recommend repo QR display size must match the About-style layout');
  assert.ok(mainJs.includes('imageRuns(ADD_REPO_QR_FILE, ADD_REPO_QR_SIZE, ADD_REPO_QR_SIZE)'),
    'Recommend repo must use the existing image loading mechanism for the QR code');
  assert.ok(mainJs.includes("cv.fillRect(qrX, qrY, ADD_REPO_QR_SIZE, ADD_REPO_QR_SIZE, '#ffffff')"),
    'Recommend repo QR must use the About-style white slot');
  assert.ok(mainJs.includes('run.color !== 0xffffffff'),
    'Recommend repo QR must omit white modules like the About feedback QR codes');
  assert.ok(mainJs.includes('drawRuns(cv, qrRuns'), 'Recommend repo QR code must be drawn with the existing run renderer');
  assert.ok(mainJs.includes("t('Add repo to store')"), 'Application list button label must be localized');
  assert.ok(mainJs.includes('requestAddRepository(repositoryKey)'),
    'Add repo to store button must trigger the repository request');
  assert.ok(mainJs.includes('updater.addRepository(repositoryKey)'),
    'Add repo to store must go through the Updater orchestrator');
  assert.ok(mainJs.includes("'add-repo-to-store:' + repositoryKey"),
    'Add repo to store button must have a repository-scoped target');
  assert.ok(mainJs.includes('updater.repositoryInStore(repositoryKey)'),
    'Store repository membership must come from Updater state');
  assert.ok(mainJs.includes('updater.refreshSources()'),
    'Store repository state refresh must use the Updater client');
  assert.ok(mainJs.includes('if (repositoryInStore(repositoryKey)) {'),
    'Add repo to store must be hidden when the repository is already in Store');
  assert.ok(mainJs.includes('drawAddRepoStatus(cv, theme, repositoryKey, null)'),
    'Add repo success status must remain renderable without the button');
  const openApplicationsBlock = mainJs.slice(mainJs.indexOf('function openApplications(key)'), mainJs.indexOf('function openApplication(key)'));
  const goBackBlock = mainJs.slice(mainJs.indexOf('function goBack()'), mainJs.indexOf('function addRepositoryState('));
  assert.ok(openApplicationsBlock.includes('refreshStoreSources();'),
    'Entering a repository detail must refresh Store sources');
  assert.ok(goBackBlock.includes("if (next.name === 'applications') refreshStoreSources();"),
    'Returning to a repository detail must refresh Store sources');
  assert.ok(mainJs.includes('ui.onVisible(function (name, visible) {'),
    'Returning to Repo Explorer must refresh Store sources');
  assert.ok(mainJs.includes("if (name === 'MAIN' && visible) refreshStoreSources();"),
    'Foreground visibility must trigger Store source refresh');
  assert.ok(mainJs.includes('function drawAddRepoStatus('), 'Add repo status helper must be present');
  for (const statusKey of ['Adding repository...', 'Repository added successfully.',
    'Repository already exists in Store.', 'Failed to add repository.']) {
    assert.ok(mainJs.includes("'" + statusKey + "'"), 'Add repo status key missing in main.js: ' + statusKey);
  }
  assert.ok(!mainJs.includes('addStoreX'), 'Recommend repo card must not keep the old placeholder button');
  assert.ok(mainJs.includes('ctx.onTab('), 'tab navigation callback missing');
  assert.ok(mainJs.includes('ctx.onScroll('), 'scroll callback missing');
  assert.ok(mainJs.includes('cv.target('), 'page targets must be registered for controller/touch');
  assert.ok(mainJs.includes("'repo:' + repo.key, 16"), 'repository focus ring must use the card corner radius');
  assert.ok(mainJs.includes("'app:' + app.key, 16"), 'application focus ring must use the card corner radius');
  for (const forbidden of ['source-ensure', 'updater.sock', 'net.createConnection', 'install(']) {
    assert.ok(!mainJs.includes(forbidden), 'main.js must not contain raw protocol/socket usage: ' + forbidden);
  }

  for (const file of ['icon.png', 'brmodz_logo.png', 'qr_report_bug.png', 'qr_request_feature.png',
    'qr_instagram.png', 'qr_facebook.png', 'qr_kofi.png', 'repo_suggestion_qr.png',
    'catalog-icon-app-update-manager.png', 'catalog-icon-climate-comfort.png',
    'catalog-icon-data-provider.png', 'catalog-icon-dpf-status.png',
    'catalog-icon-oil-service-assistant.png', 'catalog-icon-spritmonitor.png']) {
    const png = fs.readFileSync(path.join(__dirname, file));
    assert.deepStrictEqual(Array.from(png.slice(0, 8)), PNG_SIGNATURE, file + ' must be a PNG');
  }
  const suggestionQr = fs.readFileSync(path.join(__dirname, 'repo_suggestion_qr.png'));
  assert.strictEqual(suggestionQr.readUInt32BE(16), 50, 'repo suggestion QR width');
  assert.strictEqual(suggestionQr.readUInt32BE(20), 50, 'repo suggestion QR height');
  assert.strictEqual(suggestionQr[25], 2, 'repo suggestion QR must be RGB like About feedback QRs');
  const icon = fs.readFileSync(path.join(__dirname, 'icon.png'));
  assert.strictEqual(icon.readUInt32BE(16), 128, 'icon width');
  assert.strictEqual(icon.readUInt32BE(20), 128, 'icon height');

  const clientSource = fs.readFileSync(path.join(__dirname, 'updater-client.js'), 'utf8');
  assert.ok(clientSource.includes('/dev/shm/mgu-updater/updater.sock'), 'default updater socket path missing');
  assert.ok(clientSource.includes("'source-ensure'"), 'source-ensure wrapper missing');
  assert.ok(clientSource.includes("'install'"), 'install wrapper missing');
  assert.ok(!clientSource.includes('updater-secret'), 'client must never reference the store secret');

  console.log('ok - Repo Explorer scaffold');
  console.log('all scaffold tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
