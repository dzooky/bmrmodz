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
assert.strictEqual(app.version, '0.2.79');
assert.strictEqual(app.requires['bmrmodz-notification'], '0.3.5');
assert.strictEqual(app.requires['bmrmodz-data-tool'], '0.1.81');
assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.16');
const duration = app.settings.find(s => s.key === 'notificationDuration');
assert.ok(duration, 'Missing notification duration setting');
assert.strictEqual(duration.label, 'Notification display duration');
assert.strictEqual(duration.type, 'choice');
assert.strictEqual(duration.default, '3');
assert.deepStrictEqual(duration.options.map(o => o[0]), ['1', '2', '3', '4', '5']);
assert.deepStrictEqual(duration.when, { notificationTestAvailable: true },
    'Duration is shown only when a notification target is detected');
assert.ok(!duration.hidden);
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
    'Support BMRMODZ', 'Ko-fi support QR code in About'
];
const reference = Object.keys(catalogs[languageCodes[0]]).sort();
for (const code of languageCodes) {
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
