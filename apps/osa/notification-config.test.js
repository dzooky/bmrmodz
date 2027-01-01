'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const config = require('./notification-config');

assert.deepStrictEqual(config.DURATION_SECONDS, [1, 2, 3, 4, 5]);
assert.strictEqual(config.DURATION_DEFAULT_SECONDS, 3);
for (const seconds of config.DURATION_SECONDS) {
    assert.strictEqual(config.durationMs(String(seconds)), seconds * 1000);
    assert.strictEqual(config.durationMs(seconds), seconds * 1000);
    assert.strictEqual(config.normalizeDurationMs(seconds * 1000), seconds * 1000);
}
for (const invalid of [undefined, null, '', 0, 6, '0', '6', 'abc', NaN]) {
    assert.strictEqual(config.durationMs(invalid), 3000);
}
for (const invalid of [undefined, 999, 1500, 5001, '3000']) {
    assert.strictEqual(config.normalizeDurationMs(invalid), 3000);
}

assert.deepStrictEqual(config.selectTargets({ cluster: true, hud: true }), ['kombi', 'hud']);
assert.deepStrictEqual(config.selectTargets({ cluster: true, hud: false }), ['kombi']);
assert.deepStrictEqual(config.selectTargets({ cluster: false, hud: true }), ['hud']);
assert.deepStrictEqual(config.selectTargets({ cluster: false, hud: false }), []);
assert.deepStrictEqual(config.selectTargets({}), []);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: true, hud: true }, { cluster: true, hud: true }), ['kombi', 'hud']);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: true, hud: true }, { cluster: true, hud: false }), ['kombi']);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: true, hud: true }, { cluster: false, hud: true }), ['hud']);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: true, hud: false }, { cluster: true, hud: true }), ['kombi']);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: false, hud: true }, { cluster: true, hud: true }), ['hud']);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: false, hud: false }, { cluster: true, hud: true }), []);
assert.deepStrictEqual(config.selectPreviewTargets(
    { cluster: true, hud: true }, { cluster: false, hud: false }), []);
assert.deepStrictEqual(config.selectPreviewTargets({}, {}), []);
assert.deepStrictEqual(config.selectPreviewTargets({ cluster: true, hud: true }), []);
assert.deepStrictEqual(config.normalizeTargets('kombi'), ['kombi']);
assert.deepStrictEqual(config.normalizeTargets('hud'), ['hud']);
assert.deepStrictEqual(config.normalizeTargets(['hud', 'kombi', 'hud']), ['kombi', 'hud']);
assert.deepStrictEqual(config.normalizeTargets('both'), []);
assert.deepStrictEqual(config.normalizeTargets(undefined), []);

const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
assert.strictEqual(app.version, '0.2.86');
assert.strictEqual(app.requires['bmrmodz-notification'], '0.3.6');
assert.strictEqual(app.requires['bmrmodz-data-tool'], '0.1.81');
assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.26');
const previewScenario = app.config.previewEquipment.find(item => item.key === 'previewNoticeScenario');
assert.ok(previewScenario, 'Preview notice scenario setting must stay present');
assert.deepStrictEqual(previewScenario.options.map(o => o[0]),
    ['first', 'ordinary', 'one', 'multiple', 'notification']);
assert.deepStrictEqual(previewScenario.options.find(o => o[0] === 'notification'),
    ['notification', 'Notification update']);
const duration = app.settings.find(s => s.key === 'notificationDuration');
assert.ok(duration, 'Legacy notification duration setting must stay for migration');
assert.strictEqual(duration.label, 'Notification display duration');
assert.strictEqual(duration.type, 'choice');
assert.strictEqual(duration.default, '3');
assert.deepStrictEqual(duration.options.map(o => o[0]), ['1', '2', '3', '4', '5']);
assert.strictEqual(duration.hidden, true, 'Duration is managed in Notification Center; legacy setting stays hidden');
for (const key of ['oilCluster', 'oilHud']) {
    const legacy = app.settings.find(s => s.key === key);
    assert.ok(legacy, 'Legacy target setting must stay for migration: ' + key);
    assert.strictEqual(legacy.hidden, true, 'Legacy target setting must stay hidden: ' + key);
}
assert.strictEqual(app.settings.find(s => s.key === 'oilHud').hint,
    'Also show oil notifications on the head-up display');

const catalogs = require('./locales');
const languageCodes = app.settings.find(s => s.key === 'language').options
    .map(([key]) => key).filter(key => key !== 'en' && key !== 'auto');
assert.deepStrictEqual(Object.keys(catalogs).sort(), languageCodes.sort());
const keys = [
    'Notification display duration',
    '1 second', '2 seconds', '3 seconds', '4 seconds', '5 seconds',
    'Also show oil notifications on the head-up display',
    'Notification targets and display duration',
    'Show notification message requires an available target',
    'One notification test button follows equipment and enabled targets',
    'Oil notification re-arms after engine cooling',
    'Notification targets and duration are now managed in Notification Center.',
    'Notifications can now be switched on or off with one setting.',
    'Removed the Reload Equipment action; equipment detection still refreshes automatically.',
    'Vehicle equipment detection now uses Background Tool.',
    'Support BMRMODZ', 'Ko-fi support QR code in About',
    'Notification System Updated',
    'Notifications in BMRMODZ apps have been updated.',
    'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
    'Got it',
    'Added a one-time notice about the new notification system.',
    'Updated the notification system announcement text.'
];
const obsoleteKeys = [
    'Notification System Update',
    'A new notification system is now available!',
    'Please install this application update to enable integration with the new BMRMODZ Notification Center.',
    'After installation, you can centrally manage notifications and configure KOMBI and HUD notification destinations according to your vehicle equipment.',
    'Update the app to enjoy the new notification features.'
];
const reference = Object.keys(catalogs[languageCodes[0]]).sort();
for (const code of languageCodes) {
    for (const key of obsoleteKeys) assert.ok(!Object.prototype.hasOwnProperty.call(catalogs[code], key), code + ' still has obsolete popup key ' + key);
    assert.deepStrictEqual(Object.keys(catalogs[code]).sort(), reference, code + ' keys differ');
    for (const key of keys) {
        assert.strictEqual(typeof catalogs[code][key], 'string', code + ': ' + key);
        assert.ok(catalogs[code][key].trim(), code + ': ' + key);
        assert.notStrictEqual(catalogs[code][key], key, code + ' untranslated ' + key);
    }
}

// Existing Settings framework persists every non-notification setting to settings.json.
const mgu = fs.readFileSync(path.join(__dirname, '../../kit/runtime/mgu.js'), 'utf8');
assert.match(mgu, /this\.file = path\.join\(DATA_DIR, 'settings\.json'\)/);
assert.match(mgu, /fs\.writeFileSync\(this\.file, JSON\.stringify\(this\.values/);
assert.match(mgu, /Object\.assign\(this\.values, JSON\.parse\(fs\.readFileSync\(this\.file/);
console.log('OSA notification settings defaults, targets, translations and persistence path passed');
