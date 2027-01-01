'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const app = require('./app.json');
const translations = require('./translations');
const overview = require('./overview');

const LANGS = ['sk', 'cs', 'de', 'es', 'fr', 'hu', 'pl', 'it', 'ru', 'da', 'el', 'zh-CN', 'nl', 'nb', 'pt', 'ro', 'sl', 'fi', 'sv', 'tr', 'uk'];
const KEYS = [
  'Info', 'About', 'Version', 'Developed by dzooky@bmrmodz', "WHAT'S NEW",
  'Report a bug', 'Request a feature', 'Support BMRMODZ',
  'Central notification management for BMRMODZ applications.',
  'Notifications from BMRMODZ applications are displayed in the native BMW Notification Center.',
  'Notification settings are not available yet.',
  'Info tab shows vehicle equipment and installed BMRMODZ applications.',
  'Cluster and HUD tabs appear only when supported by the vehicle equipment.',
  'Installed applications are detected through the Background Tool.',
  'Head-Up Display detection uses code 610 and the vehicle order can be reloaded.',
  'Added vehicle equipment emulator controls.',
  'Reload', 'Reloading...', 'Equipment refreshed', 'Reload failed',
  'Reload Equipment', 'Renamed the KOMBI hardware label to Cluster.',
  'Checking vehicle equipment...', 'Vehicle equipment detected',
  'Vehicle equipment unavailable', 'Vehicle equipment error',
  'Vehicle equipment is now read through the Background Tool and can be reloaded from Info.',
  'Oil Service Assistant', 'DPF Status', 'App Update Manager', 'Repo Explorer',
  'Added Repo Explorer to the installed applications and notification settings.',
  'Corrected the DPF application name to DPF Status.',
  'Fixes notification delivery after installation and device restart.',
  'Renamed to Notification Center with a new icon and Info/About screens.',
  'Reply to half-closed request sockets.',
  'Initial native BMW Notification Center bridge.',
  'HARDWARE', 'SOFTWARE', 'Installed',
  'Multifunctional Instrument Display', 'BMW Live Cockpit Professional', 'Head-Up Display (HUD)',
  'Checking vehicle order...', 'Vehicle order detected', 'Vehicle order unavailable',
  'Checking installed applications...', 'Installed applications checked', 'Installation status unavailable',
  'Cluster', 'HUD',
  'Disabled', '1 sec', '2 sec', '3 sec', '4 sec', '5 sec',
  'Notification settings unavailable', 'Checking notification settings...', 'No installed applications',
  'Added per-application notification settings for Cluster and HUD.',
  'Telemetry', 'Telemetry settings unavailable', 'Checking telemetry settings...',
  'Enable telemetry', 'Not now', 'Disable telemetry', 'Saving...',
  'Telemetry consent could not be updated.',
  'Added opt-in telemetry consent to settings.'
];

assert.deepStrictEqual(Object.keys(translations).sort(), LANGS.slice().sort());
assert.deepStrictEqual(overview.EQUIPMENT_ROWS.map(row => row.key), ['kombi', 'hud'], 'internal hardware keys must remain unchanged');
assert.deepStrictEqual(overview.EQUIPMENT_ROWS.map(row => row.label), ['Cluster', 'Head-Up Display (HUD)']);
for (const lang of LANGS) {
  for (const key of KEYS) {
    assert.ok(typeof translations[lang][key] === 'string' && translations[lang][key].trim(), lang + ': ' + key);
  }
  assert.strictEqual(translations[lang][overview.EQUIPMENT_ROWS[0].label], translations[lang]['Cluster'], lang + ': Cluster hardware label translation');
  assert.notEqual(translations[lang]['Notification settings are not available yet.'], 'Notification settings are not available yet.', lang);
  for (const key of ['Disabled', '1 sec', '2 sec', '3 sec', '4 sec', '5 sec',
    'Notification settings unavailable', 'Checking notification settings...', 'No installed applications',
    'Added per-application notification settings for Cluster and HUD.',
    'Reload Equipment', 'Checking vehicle equipment...', 'Vehicle equipment detected',
    'Vehicle equipment unavailable', 'Vehicle equipment error',
    'Vehicle equipment is now read through the Background Tool and can be reloaded from Info.']) {
    assert.ok(typeof translations[lang][key] === 'string' && translations[lang][key].trim(), lang + ': ' + key);
  }
  assert.notEqual(translations[lang]['Reload Equipment'], 'Reload Equipment', lang);
  assert.notEqual(translations[lang]['Vehicle equipment detected'], 'Vehicle equipment detected', lang);
  assert.notEqual(translations[lang]['Renamed the KOMBI hardware label to Cluster.'], 'Renamed the KOMBI hardware label to Cluster.', lang);
  assert.notEqual(translations[lang]['Added Repo Explorer to the installed applications and notification settings.'], 'Added Repo Explorer to the installed applications and notification settings.', lang);
  assert.strictEqual(translations[lang]['Repo Explorer'], 'Repo Explorer', lang + ': Repo Explorer product name');
  assert.ok(!Object.prototype.hasOwnProperty.call(translations[lang], 'KOMBI'), lang + ': obsolete KOMBI translation key must be removed');
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert(main.includes("const MAIN = 'MAIN'"));
assert(main.includes("const INFO = 'Info'"));
assert(main.includes("const ABOUT = 'About'"));
assert(main.includes("const CLUSTER = 'Cluster'"));
assert(main.includes("const HUD = 'HUD'"));
assert(main.includes('overview.tabsForState(overviewState.hardware)'));
assert(main.includes('const tabs = availableTabs();'));
assert(main.includes('if (tabs.indexOf(page) < 0) page = INFO;'));
assert(main.includes('page = tabs[index];'));
assert(main.includes('page === CLUSTER || page === HUD'));
assert(main.includes("const DESCRIPTION = 'Central notification management for BMRMODZ applications.';"));
assert(main.includes('ctx.onTab('));
assert(main.includes('ctx.onScroll('));
assert(main.includes('cv.tabInfo = { tabs: labels.slice(), sel: selected, badges: [] };'));
assert(main.indexOf('cv.tabInfo =') < main.indexOf('G.frame(cv, theme, labels, selected, [])'));
const settingsTabBranch = main.match(/else if \(page === CLUSTER \|\| page === HUD\) \{([\s\S]*?)\n            \}/);
assert(settingsTabBranch, 'Cluster/HUD render branch must exist');
assert(settingsTabBranch[1].includes('G.panel(cv, theme, 24, 44, 1552, 468, null);'));
assert(settingsTabBranch[1].includes('notificationSettingsView.render(cv, theme, t, {'));
assert(settingsTabBranch[1].includes('saveNotificationSetting(appId, target, value)'));
assert(main.includes("require('./notification-settings-view')"));
assert(main.includes("require('./notification-settings')"));
assert(main.includes("require('./telemetry-settings-view')"));
assert(main.includes("require('./telemetry-settings')"));
assert(main.includes("const TELEMETRY = 'Telemetry'"));
assert(main.includes('telemetrySettingsClient.read()'));
assert(main.includes('telemetrySettingsClient.set(enabled)'));
assert(main.includes('telemetrySettingsView.render(cv, theme, t, {'));
const telemetryClientSource = fs.readFileSync(path.join(__dirname, 'telemetry-settings.js'), 'utf8');
assert(telemetryClientSource.includes("op: 'telemetrySettings'"));
assert(telemetryClientSource.includes("op: 'setTelemetryConsent'"));
assert(main.includes('notificationSettingsClient.read()'));
assert(main.includes('notificationSettingsClient.set(appId, target, value)'));
assert(main.includes('notificationSettingsClient.withValue(notificationSettings, appId, target, value)'));
assert(main.includes("require('./kit/i18n')"));
assert(main.includes('setRuntimeTranslations'));
assert(main.includes('idriveLanguage.watch(ctx'));
assert(main.includes('G.panel(cv, theme, 24, 44, 1552, 468, null)'));
for (const asset of ['brmodz_logo.png', 'qr_instagram.png', 'qr_facebook.png', 'qr_kofi.png', 'qr_report_bug.png', 'qr_request_feature.png']) {
  const data = fs.readFileSync(path.join(__dirname, asset));
  assert.equal(data.slice(0, 8).toString('hex'), '89504e470d0a1a0a', asset);
  assert(main.includes(asset), 'main must use ' + asset);
}
for (const line of [
  'Notifications from BMRMODZ applications are displayed in the native BMW Notification Center.',
  'Notification settings are not available yet.'
]) assert(translations.sk[line] !== line);

assert(main.includes("require('./equipment-client')"));
assert(!main.includes("require('./kit/car-equipment')"));
assert(!main.includes('CarEquipment'));
assert(!main.includes('overview.checkVehicleOrder'));
assert(!main.includes('overview.reloadVehicleOrder'));
assert(main.includes('overview.checkEquipment(equipmentClient)'));
assert(main.includes('overview.reloadEquipment(equipmentClient)'));
assert(main.includes('overview.render(cv, theme, t, overviewState, ctx.spec, {'));
assert(main.includes('async function reloadEquipment()'));
assert(main.includes('onReload: reloadEquipment'));
assert(main.includes('function syncEquipmentSettings(hardware)'));
assert(main.includes("ctx.settings.set('cluster6wbAvailable', cluster)"));
assert(main.includes("ctx.settings.set('hudAvailable', hud)"));
assert(main.includes("ctx.settings.set('notificationTestAvailable', testAvailable)"));
assert(main.includes('refreshOverview('));
assert(main.includes('installedApps.read()'));
assert(!main.includes('function drawInfo('));
assert(main.includes("ctx.loop(MAIN, 4"));
assert(main.includes('ui.onVisible((name, visible)'));
assert(main.includes('startRefreshTimer()'));
assert(main.includes('stopRefreshTimer()'));
assert(main.includes('MIN_FORCE_REFRESH_MS'));
assert(main.includes('REFRESH_INTERVAL_MS = 30000'));
assert(main.includes('refreshInFlight'));
assert(main.includes('refreshToken'));
assert(main.includes('if (refreshInFlight || voReloading) return;'));
assert(main.includes('if (voReloading) return;'));
assert(main.includes('if (token !== refreshToken) return;'));
assert(main.includes('voReloadStatus = result.fresh ? \'Equipment refreshed\' : \'Reload failed\';'));
assert(main.includes('voReloading = true;'));
assert(main.includes('voReloading = false;'));
assert(!main.includes('emu6WB') && !main.includes('emu6U3') && !main.includes('emu610'));
assert(main.includes("['0.2.12', 'Added opt-in telemetry consent to settings.']"));
assert(main.includes("['0.2.11', 'Added Repo Explorer to the installed applications and notification settings.']"));
assert(main.includes("['0.2.10', 'Renamed the KOMBI hardware label to Cluster.']"));
assert(main.includes("['0.2.9', 'Vehicle equipment is now read through the Background Tool and can be reloaded from Info.']"));
assert(main.includes("['0.2.8', 'Added per-application notification settings for Cluster and HUD.']"));
assert(main.includes("['0.2.7', 'Corrected the DPF application name to DPF Status.']"));
assert(main.includes("['0.2.6', 'Installed applications are detected through the Background Tool.']"));
assert(main.includes("['0.2.5', 'Head-Up Display detection uses code 610 and the vehicle order can be reloaded.']"));
assert(main.includes("['0.2.4', 'Added vehicle equipment emulator controls.']"));
assert(main.includes("['0.2.3', 'Cluster and HUD tabs appear only when supported by the vehicle equipment.']"));
assert(main.includes("['0.2.2', 'Info tab shows vehicle equipment and installed BMRMODZ applications.']"));
assert(main.includes("['0.2.1', 'Fixes notification delivery after installation and device restart.']"));
assert(main.includes("['0.2.0', 'Renamed to Notification Center with a new icon and Info/About screens.']"));
assert(main.includes('onlineAppReady(appContext)'));
assert(main.includes('onShutdown(appContext)'));
assert(!main.includes('bridgeBootstrap.start('));
assert.equal(app.settings.filter(item => !item.hidden).length, 0, 'no visible notification settings in this version');
assert(app.settings.some(item => item.key === 'cluster6wbAvailable' && item.hidden === true), 'emulator VO controls detect hidden availability setting');
assert(!main.includes('6BA'), 'main.js must not reference 6BA');
assert(!JSON.stringify(translations).includes('6BA'), 'translations must not reference 6BA');
assert(!main.includes('if (ctx.isPreview) {\n            overviewState = overview.unavailableState();'));
console.log('Notification Center two-tab UI, Background Tool equipment integration, translations, assets and bridge attachment PASS');
