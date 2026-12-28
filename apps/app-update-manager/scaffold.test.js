'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const app = require('./app.json');
const translations = require('./translations');
const info = require('./info');
const equipment = require('./equipment');

const LANGS = ['cs', 'da', 'de', 'el', 'es', 'fi', 'fr', 'hu', 'it', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'zh-CN'];
const KEYS = [
  'Info', 'Settings', 'Version', 'Language', 'On', 'Off', 'Back', 'Done', 'Auto',
  'Automatic update management for MGU applications.',
  'Automatically checks for available updates when your vehicle wakes up.',
  'Installs updates automatically and notifies you about progress and required restarts.',
  'Keep your MGU applications up to date – automatically.',
  'Background update checking status', 'Automatic installation status', 'Automatic restart status',
  'Last update check',
  'Repositories checked', 'Number of available updates', 'Enabled', 'Disabled', 'Never', 'Not available',
  'Checking for updates',
  'Updates available', 'Installing updates', 'Installation completed',
  'Installation completed with errors', 'No updates available', 'Background Updates',
  'Notifications', 'Automatic Installation', 'Enable background updates',
  'Notify about updates', '6WB or 6U3 cluster detected', 'Head-up display detected',
  'Notification test target detected',
  'KOMBI notifications', 'HUD notifications', 'Automatic installation',
  'Automatic MGU restart', 'Number of notification flashes',
  'Notification display duration', '1 second', '2 seconds', '3 seconds', '4 seconds', '5 seconds',
  'Show notification message', 'Run', 'No enabled notification target',
  'One notification test button follows equipment and enabled targets',
  'Notification targets and display duration',
  '1', '2', '3', '4', '5',
  'About', 'Developed by dzooky@bmrmodz', "WHAT'S NEW", 'Report a bug', 'Request a feature', 'Support BMRMODZ',
  'Initial local application scaffold with Info and Settings pages.',
  'Vehicle equipment detection and emulator equipment controls.',
  'Flat Settings list without group click-through.',
  'KOMBI and HUD toggles appear only after notifications are enabled.',
  'Removed Check all repositories.',
  "Added About page with QR links and What's New.",
  'Short app list name MGU Store Notify; full title remains inside the app.',
  'New application icon.',
  'Added Automatic MGU restart setting.',
  'Added Number of notification flashes setting.',
  'Added localized update notification texts.',
  '{count} updates are available.',
  'Installing app/tool: {app_name}',
  'All apps and tools have been installed successfully.',
  'An MGU restart is required.',
  'MGU is restarting.',
  'An error occurred while installing updates.',
  'Internet connected',
  'Added passive check of the existing internet connection.',
  'Added Wi-Fi connected notification and removed Check interval setting.',
  'Test KOMBI notification', 'Test HUD notification', 'Test',
  'Notifications disabled', 'KOMBI notifications disabled', 'HUD notifications disabled',
  'KOMBI not available', 'HUD not available', 'Sending test...',
  'Test notification sent', 'Test notification failed',
  'Added KOMBI and HUD test notifications.',
  'Live iDrive language changes are now sent to Background Tool.',
  'Automatic update installation and restart notification are now active.',
  'Keep your apps up to date!',
  'App Update Manager automatically monitors your installed applications and keeps them updated whenever new updates are available.',
  'Automatic update checks',
  'Checks for updates when your vehicle wakes up.',
  'Installs available updates automatically when enabled.',
  'Automatic restart',
  'Restarts the MGU automatically when required and enabled.',
  'KOMBI & HUD notifications',
  'Keeps you informed about updates and required restarts.',
  'OK', 'Next page', 'Previous page',
  'Renamed to App Update Manager.',
  'Added a first-launch welcome popup and automatic restart status.',
  'Info page loads the current Background Tool status on every app start.'
];

assert.equal(app.id, 'app-update-manager');
assert.equal(app.title, 'App Update Manager');
assert.equal(app.description, 'Automatic update management for MGU applications.');
assert.equal(app.screens[0].title, 'App Update Manager');
assert.equal(app.version, '0.2.1');
assert.equal(app.loggingId, 'AUM1');
assert.ok(!app.settings.some(item => item.group), 'settings must be shown flat without group click-through');
assert.deepEqual(app.requires, {
  'idrive7-renderd': '2.1.19',
  'mgu-inputgate': '1.2.1',
  'bmrmodz-car-equipment': '0.1.5',
  'bmrmodz-background-tool': '0.3.16',
  'bmrmodz-notification': '0.3.5'
});

function setting(key) {
  const found = app.settings.find(item => item.key === key);
  assert.ok(found, 'missing setting ' + key);
  return found;
}
assert.equal(setting('language').default, 'auto');
assert.ok(!app.settings.some(item => item.key === 'backgroundUpdates'),
  'background update checking is permanently enabled and has no setting');
assert.ok(!app.settings.some(item => item.key === 'notifyUpdates'),
  'update notifications follow detected equipment and have no setting');
assert.equal(setting('notificationDuration').type, 'choice');
assert.equal(setting('notificationDuration').default, '3');
assert.deepEqual(setting('notificationDuration').options.map(option => option[0]), ['1', '2', '3', '4', '5']);
assert.deepEqual(setting('notificationDuration').options.map(option => option[1]),
  ['1 second', '2 seconds', '3 seconds', '4 seconds', '5 seconds']);
assert.deepEqual(setting('notificationDuration').when,
  { notificationTestAvailable: true });
assert.ok(!app.settings.some(item => item.key === 'notificationFlashes'));
assert.equal(setting('cluster6wbAvailable').type, 'bool');
assert.equal(setting('cluster6wbAvailable').default, false);
assert.equal(setting('cluster6wbAvailable').hidden, true);
assert.equal(setting('hudAvailable').type, 'bool');
assert.equal(setting('hudAvailable').default, false);
assert.equal(setting('hudAvailable').hidden, true);
assert.ok(!app.settings.some(item => item.key === 'hudTestAvailable'),
  'legacy 6BA availability state must be removed');
assert.equal(setting('notificationTestAvailable').type, 'bool');
assert.equal(setting('notificationTestAvailable').default, false);
assert.equal(setting('notificationTestAvailable').hidden, true);
assert.equal(setting('notifyKombi').type, 'bool');
assert.equal(setting('notifyKombi').default, true);
assert.deepEqual(setting('notifyKombi').when, { cluster6wbAvailable: true });
assert.equal(setting('notifyHud').type, 'bool');
assert.equal(setting('notifyHud').default, true);
assert.deepEqual(setting('notifyHud').when, { hudAvailable: true });
assert.ok(!app.settings.some(item => item.key === 'testKombi' || item.key === 'testHud'));
assert.equal(setting('testNotification').type, 'action');
assert.equal(setting('testNotification').label, 'Show notification message');
assert.equal(setting('testNotification').actionLabel, 'Run');
assert.deepEqual(setting('testNotification').when,
  { notificationTestAvailable: true });
assert.equal(setting('automaticInstall').type, 'bool');
assert.equal(setting('automaticInstall').default, false);
assert.equal(setting('automaticRestart').type, 'bool');
assert.equal(setting('automaticRestart').default, false);
assert.deepEqual(setting('automaticRestart').when, { automaticInstall: true });

const sameAsEnglishAllowed = new Set(['Info', 'Version', 'Auto', 'Notifications', 'Test', 'OK', '1', '2', '3', '4', '5']);
assert.deepEqual(Object.keys(translations).sort(), LANGS.slice().sort());
for (const code of LANGS) {
  const catalog = translations[code];
  assert.deepEqual(Object.keys(catalog).sort(), KEYS.slice().sort(), code + ' keys differ');
  for (const key of KEYS) {
    assert.equal(typeof catalog[key], 'string', code + ': ' + key);
    assert.ok(catalog[key].trim(), code + ': ' + key + ' is empty');
    if (!sameAsEnglishAllowed.has(key)) assert.notEqual(catalog[key], key, code + ': ' + key + ' is not translated');
    if (key.includes('{count}')) assert.ok(catalog[key].includes('{count}'), code + ': {count} placeholder');
    if (key.includes('{app_name}')) assert.ok(catalog[key].includes('{app_name}'), code + ': {app_name} placeholder');
  }
}

// Every setting label, group and option label except the native language names must be localized.
const shown = new Set();
shown.add(setting('language').label);
for (const item of app.settings) {
  if (item.key === 'language') continue;
  if (item.label) shown.add(item.label);
  if (item.group) shown.add(item.group);
  for (const option of item.options || []) shown.add(option[1]);
}
for (const code of LANGS) {
  for (const text of shown) {
    assert.ok(Object.prototype.hasOwnProperty.call(translations[code], text), code + ' lacks UI text ' + text);
    assert.ok(translations[code][text].trim(), code + ' has empty UI text ' + text);
  }
}
assert.deepEqual(setting('language').options.map(option => option[0]),
  ['en', 'de', 'es', 'fr', 'hu', 'pl', 'sk', 'cs', 'it', 'ru', 'da', 'el', 'zh-CN', 'nl', 'nb', 'pt', 'ro', 'sl', 'fi', 'sv', 'tr', 'uk']);

const settings = values => ({ get: key => values[key] });
const defaults = {
  automaticInstall: false,
  automaticRestart: false
};
assert.deepEqual(info.view(settings(defaults), null), {
  backgroundChecking: 'Not available',
  automaticInstallation: 'Disabled',
  automaticRestart: 'Disabled',
  lastUpdateCheck: 'Not available',
  checkedSources: 'Not available',
  availableUpdates: 'Not available'
});
assert.deepEqual(info.view(settings({ backgroundUpdates: false, automaticInstall: true, automaticRestart: false })), {
  backgroundChecking: 'Not available',
  automaticInstallation: 'Enabled',
  automaticRestart: 'Disabled',
  lastUpdateCheck: 'Not available',
  checkedSources: 'Not available',
  availableUpdates: 'Not available'
});
const runtimeStatus = {
  reachable: true,
  store: {
    registered: true,
    lastUpdateCheck: new Date(2026, 11, 21, 19, 12).getTime(),
    repositoriesChecked: 8,
    availableUpdates: 3,
    cycleStatus: 'notified'
  }
};
assert.deepEqual(info.view(settings({ automaticInstall: true, automaticRestart: true }), runtimeStatus), {
  backgroundChecking: 'Enabled',
  automaticInstallation: 'Enabled',
  automaticRestart: 'Enabled',
  lastUpdateCheck: '2026-12-21 19:12',
  checkedSources: 8,
  availableUpdates: 3
});
assert.deepEqual(info.view(settings(defaults), {
  reachable: true,
  store: { registered: false, lastUpdateCheck: null, repositoriesChecked: null, availableUpdates: null, cycleStatus: null }
}), {
  backgroundChecking: 'Not available',
  automaticInstallation: 'Disabled',
  automaticRestart: 'Disabled',
  lastUpdateCheck: 'Never',
  checkedSources: 'Not available',
  availableUpdates: 'Not available'
});

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const notice = [
  'Automatically checks for available updates when your vehicle wakes up.',
  'Installs updates automatically and notifies you about progress and required restarts.',
  'Keep your MGU applications up to date – automatically.'
];
for (const line of notice) assert.ok(main.includes(line), 'notice line missing: ' + line);
assert.ok(main.includes('t(line)'), 'notice must use localized texts');
assert.ok(main.includes('loadBackgroundInfo()'), 'Info status must load on app start');
assert.ok(!main.includes('BACKGROUND_INFO_MS') && !main.includes('30000'),
  'Info status must not poll every 30 seconds');
assert.ok(!main.includes('refreshBackgroundInfo(false)'), 'Info status must not reload on page switching');
assert.ok(main.includes('renderAbout'), 'About page renderer must be present');
assert.ok(main.includes("TABS = ['Info', 'Settings', 'About']"), 'About tab must be present');
for (const file of ['brmodz_logo.png', 'qr_facebook.png', 'qr_instagram.png', 'qr_report_bug.png', 'qr_request_feature.png']) {
  assert.ok(fs.statSync(path.join(__dirname, file)).size > 0, 'missing About asset ' + file);
}
assert.ok(!main.includes('checker') && !main.includes('background-tool') && !main.includes('notification-tool'),
  'background checking and automatic installation must not be implemented in the scaffold');
assert.ok(!fs.existsSync(path.join(__dirname, 'PROGRESS.md')) && !fs.existsSync(path.join(__dirname, 'ROADMAP.md')), 'internal planning docs must not be distributed');

// Unified equipment interpretation shared with OSA and DPF: cluster = 6WB or 6U3,
// HUD = 610, notification test = either detected target; 6BA has no effect.
assert.deepEqual(equipment.interpret({ results: { '6WB': true, '6U3': false, '610': false } }),
  {
    cluster: true, hudAvailable: false, notificationTestAvailable: true,
    confirmed: true, results: { sixWb: true, sixU3: false, hud: false }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': false, '6U3': true, '610': false } }),
  {
    cluster: true, hudAvailable: false, notificationTestAvailable: true,
    confirmed: true, results: { sixWb: false, sixU3: true, hud: false }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': false, '6U3': false, '610': true } }),
  {
    cluster: false, hudAvailable: true, notificationTestAvailable: true,
    confirmed: true, results: { sixWb: false, sixU3: false, hud: true }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': true, '6U3': false, '610': true } }),
  {
    cluster: true, hudAvailable: true, notificationTestAvailable: true,
    confirmed: true, results: { sixWb: true, sixU3: false, hud: true }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': false, '6U3': true, '610': true } }),
  {
    cluster: true, hudAvailable: true, notificationTestAvailable: true,
    confirmed: true, results: { sixWb: false, sixU3: true, hud: true }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': false, '6U3': false, '610': false } }),
  {
    cluster: false, hudAvailable: false, notificationTestAvailable: false,
    confirmed: true, results: { sixWb: false, sixU3: false, hud: false }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': false, '6U3': false, '610': false, '6BA': true } }),
  equipment.interpret({ results: { '6WB': false, '6U3': false, '610': false } }),
  '6BA with no supported equipment must have no effect');
assert.deepEqual(equipment.interpret({ results: { '6WB': true, '6U3': false, '610': false, '6BA': true } }),
  equipment.interpret({ results: { '6WB': true, '6U3': false, '610': false } }),
  '6BA with 6WB must have no effect');
assert.equal(equipment.interpret({ results: { '6WB': 'unknown', '6U3': false, '610': false } }).confirmed, false);
assert.equal(equipment.interpret({ results: {} }).confirmed, false, 'missing results are not confirmed');
assert.equal(equipment.interpret({ results: { '6WB': undefined, '6U3': undefined, '610': undefined } }).confirmed, false);
assert.equal(equipment.interpret({ results: { '6WB': null, '6U3': null, '610': null } }).confirmed, false);
assert.equal(equipment.interpret({ results: { '6WB': true, '6U3': 'unknown', '610': false } }).cluster, true);
// Unconfirmed global state must not block independently confirmed equipment.
assert.deepEqual(equipment.interpret({ results: { '6WB': true, '6U3': 'unknown', '610': 'unknown' } }),
  {
    cluster: true, hudAvailable: false, notificationTestAvailable: true,
    confirmed: false, results: { sixWb: true, sixU3: 'unknown', hud: 'unknown' }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': 'unknown', '6U3': true, '610': 'unknown' } }),
  {
    cluster: true, hudAvailable: false, notificationTestAvailable: true,
    confirmed: false, results: { sixWb: 'unknown', sixU3: true, hud: 'unknown' }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': 'unknown', '6U3': false, '610': true } }),
  {
    cluster: false, hudAvailable: true, notificationTestAvailable: true,
    confirmed: false, results: { sixWb: 'unknown', sixU3: false, hud: true }
  });
assert.deepEqual(equipment.interpret({ results: { '6WB': 'unknown', '6U3': false, '610': 'unknown' } }),
  {
    cluster: false, hudAvailable: false, notificationTestAvailable: false,
    confirmed: false, results: { sixWb: 'unknown', sixU3: false, hud: 'unknown' }
  });
assert.ok(!/if\s*\([^)]*confirmed[^)]*\)\s*\{?[^}]*settings\.set/.test(
    fs.readFileSync(path.join(__dirname, 'equipment.js'), 'utf8')),
  'Global confirmed state must not gate the independent equipment settings');
assert.ok(!fs.readFileSync(path.join(__dirname, 'equipment.js'), 'utf8').includes('6BA'),
  'equipment.js must not reference 6BA');
assert.ok(!fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8').includes('6BA'),
  'app.json must not reference 6BA');

(async () => {
  const previewValues = {
    cluster6wbAvailable: true, hudAvailable: false,
    notificationTestAvailable: true
  };
  let checked = false;
  const preview = equipment.start({
    isPreview: true,
    settings: {
      values: previewValues,
      set() { throw new Error('preview must not overwrite equipment settings'); }
    },
    log: { info() {}, warn() {} }
  }, { client: { check() { checked = true; return Promise.resolve({ results: {} }); } } });
  assert.equal(preview.refresh(), false);
  assert.equal(checked, false);
  assert.deepEqual(previewValues, {
    cluster6wbAvailable: true, hudAvailable: false,
    notificationTestAvailable: true
  });

  const defaults = {};
  equipment.start({ isPreview: true, settings: { values: defaults }, log: { info() {}, warn() {} } });
  assert.deepEqual(defaults, {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  });

  const values = {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  };
  let response = { results: { '6WB': false, '6U3': false, '610': true } };
  const ctx = {
    isPreview: false,
    settings: { values, set(key, value) { values[key] = value; } },
    log: { info() {}, warn() {} }
  };
  const car = equipment.start(ctx, {
    retryMs: 100000,
    client: {
      check(codes) {
        assert.deepEqual(codes, equipment.CODES);
        return Promise.resolve(response);
      }
    }
  });
  assert.deepEqual(equipment.CODES, ['6WB', '6U3', '610']);
  assert.equal(await car.refresh(), true);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: true,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': true, '6U3': false, '610': false } };
  assert.equal(await car.refresh(true), true);
  assert.deepEqual(values, {
    cluster6wbAvailable: true, hudAvailable: false,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': false, '6U3': true, '610': true } };
  assert.equal(await car.refresh(true), true);
  assert.deepEqual(values, {
    cluster6wbAvailable: true, hudAvailable: true,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': false, '6U3': false, '610': false } };
  assert.equal(await car.refresh(true), true);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  });
  response = { results: { '6WB': false, '6U3': false, '610': false, '6BA': true } };
  assert.equal(await car.refresh(true), true);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  });
  response = { results: {} };
  assert.equal(await car.refresh(true), false);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  });
  // Unconfirmed global state must still publish independently confirmed equipment.
  response = { results: { '6WB': true, '6U3': 'unknown', '610': 'unknown' } };
  assert.equal(await car.refresh(true), false);
  assert.deepEqual(values, {
    cluster6wbAvailable: true, hudAvailable: false,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': 'unknown', '6U3': true, '610': 'unknown' } };
  assert.equal(await car.refresh(true), false);
  assert.deepEqual(values, {
    cluster6wbAvailable: true, hudAvailable: false,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': 'unknown', '6U3': false, '610': true } };
  assert.equal(await car.refresh(true), false);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: true,
    notificationTestAvailable: true
  });
  response = { results: { '6WB': 'unknown', '6U3': false, '610': 'unknown' } };
  assert.equal(await car.refresh(true), false);
  assert.deepEqual(values, {
    cluster6wbAvailable: false, hudAvailable: false,
    notificationTestAvailable: false
  });
  car.stop();
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(!main.includes('6BA') && !main.includes('hudTestAvailable'),
    'main.js must not reference 6BA or the legacy HUD test state');

  console.log('app-update-manager scaffold, settings, translations, equipment and info state checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
