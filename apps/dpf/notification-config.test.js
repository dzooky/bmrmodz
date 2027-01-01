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

const targetCases = [
    [{ clusterAvailable: true, clusterEnabled: true, hudAvailable: true, hudEnabled: true }, ['kombi', 'hud']],
    [{ clusterAvailable: true, clusterEnabled: true, hudAvailable: true, hudEnabled: false }, ['kombi']],
    [{ clusterAvailable: true, clusterEnabled: false, hudAvailable: true, hudEnabled: true }, ['hud']],
    [{ clusterAvailable: true, clusterEnabled: false, hudAvailable: true, hudEnabled: false }, []],
    [{ clusterAvailable: false, clusterEnabled: true, hudAvailable: true, hudEnabled: true }, ['hud']],
    [{ clusterAvailable: false, clusterEnabled: true, hudAvailable: false, hudEnabled: true }, []]
];
for (const [settings, expected] of targetCases) {
    assert.deepStrictEqual(config.selectTargets(settings), expected);
}
assert.deepStrictEqual(config.normalizeTargets('kombi'), ['kombi']);
assert.deepStrictEqual(config.normalizeTargets('hud'), ['hud']);
assert.deepStrictEqual(config.normalizeTargets(['hud', 'kombi', 'hud']), ['kombi', 'hud']);
assert.deepStrictEqual(config.normalizeTargets('both'), []);
assert.deepStrictEqual(config.normalizeTargets(undefined), []);

const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
assert.strictEqual(app.version, '0.1.129');
assert.strictEqual(app.requires['bmrmodz-notification'], '0.3.6');
assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.26');
const duration = app.settings.find(s => s.key === 'notificationDuration');
assert.ok(duration, 'Legacy notification duration setting must stay for migration');
assert.strictEqual(duration.label, 'Notification display duration');
assert.strictEqual(duration.type, 'choice');
assert.strictEqual(duration.default, '3');
assert.deepStrictEqual(duration.options.map(o => o[0]), ['1', '2', '3', '4', '5']);
assert.strictEqual(duration.hidden, true, 'Duration is managed in Notification Center, legacy setting stays hidden');
for (const key of ['regenCluster', 'regenHud']) {
    const legacy = app.settings.find(s => s.key === key);
    assert.ok(legacy, 'Legacy target setting must stay for migration: ' + key);
    assert.strictEqual(legacy.hidden, true, 'Legacy target setting must be hidden: ' + key);
}
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.ok(main.includes('clusterEnabled: true') && main.includes('hudEnabled: true'),
    'Available equipment alone selects notification targets; Notification Center owns target enablement');

// Existing Settings framework persists every non-notification setting to settings.json.
const mgu = fs.readFileSync(path.join(__dirname, '../../kit/runtime/mgu.js'), 'utf8');
assert.match(mgu, /this\.file = path\.join\(DATA_DIR, 'settings\.json'\)/);
assert.match(mgu, /fs\.writeFileSync\(this\.file, JSON\.stringify\(this\.values/);
assert.match(mgu, /Object\.assign\(this\.values, JSON\.parse\(fs\.readFileSync\(this\.file/);
console.log('DPF notification settings defaults, targets and persistence path passed');
