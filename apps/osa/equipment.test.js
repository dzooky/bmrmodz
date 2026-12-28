'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { interpretEquipment } = require('./equipment');

function check(results, expected, label) {
    const equipment = interpretEquipment(results);
    assert.strictEqual(equipment.supported, expected.cluster, label + ': cluster');
    assert.strictEqual(equipment.hudAvailable, expected.hud, label + ': HUD');
    assert.strictEqual(equipment.notificationTestAvailable, expected.test, label + ': notification test');
    assert.strictEqual(equipment.confirmed, expected.confirmed, label + ': confirmed');
    assert.ok(!('hudTestAvailable' in equipment), label + ': legacy 6BA state must be removed');
    return equipment;
}

// Unified Car Equipment interpretation shared with DPF and App Update Manager.
check({ '6WB': true, '6U3': false, '610': false },
    { cluster: true, hud: false, test: true, confirmed: true }, '6WB only');
check({ '6WB': false, '6U3': true, '610': false },
    { cluster: true, hud: false, test: true, confirmed: true }, '6U3 only');
check({ '6WB': false, '6U3': false, '610': true },
    { cluster: false, hud: true, test: true, confirmed: true }, '610 only');
check({ '6WB': true, '6U3': false, '610': true },
    { cluster: true, hud: true, test: true, confirmed: true }, '6WB + 610');
check({ '6WB': false, '6U3': true, '610': true },
    { cluster: true, hud: true, test: true, confirmed: true }, '6U3 + 610');
check({ '6WB': false, '6U3': false, '610': false },
    { cluster: false, hud: false, test: false, confirmed: true }, 'no supported equipment');
check({ '6WB': false, '6U3': false, '610': false },
    { cluster: false, hud: false, test: false, confirmed: true }, 'explicit false results');
for (const [results, label] of [
    [{}, 'missing results'],
    [{ '6WB': undefined, '6U3': undefined, '610': undefined }, 'undefined results'],
    [{ '6WB': null, '6U3': null, '610': null }, 'null results'],
    [{ '6WB': 'unknown', '6U3': 'unknown', '610': 'unknown' }, 'unknown results']
]) {
    check(results, { cluster: false, hud: false, test: false, confirmed: false }, label);
}
const partial = interpretEquipment({ '6WB': true, '6U3': 'unknown', '610': false });
assert.strictEqual(partial.supported, true, 'Confirmed 6WB counts even with unresolved 6U3');
assert.strictEqual(partial.confirmed, false, 'Unresolved equipment triggers the existing retry');

// Unconfirmed global state must not block independently confirmed equipment.
check({ '6WB': true, '6U3': 'unknown', '610': 'unknown' },
    { cluster: true, hud: false, test: true, confirmed: false }, 'confirmed 6WB with unknown 6U3 and HUD');
check({ '6WB': 'unknown', '6U3': true, '610': 'unknown' },
    { cluster: true, hud: false, test: true, confirmed: false }, 'confirmed 6U3 with unknown 6WB and HUD');
check({ '6WB': 'unknown', '6U3': false, '610': true },
    { cluster: false, hud: true, test: true, confirmed: false }, 'confirmed HUD with unknown cluster');
check({ '6WB': false, '6U3': 'unknown', '610': true },
    { cluster: false, hud: true, test: true, confirmed: false }, 'confirmed HUD with unknown 6U3');
check({ '6WB': 'unknown', '6U3': false, '610': 'unknown' },
    { cluster: false, hud: false, test: false, confirmed: false }, 'unknown cluster and HUD must not enable settings');
check({ '6WB': false, '6U3': 'unknown', '610': 'unknown' },
    { cluster: false, hud: false, test: false, confirmed: false }, 'unknown HUD must not enable HUD settings');

// 6BA in the input must have no effect on any state.
const without6ba = interpretEquipment({ '6WB': false, '6U3': false, '610': false });
const with6ba = interpretEquipment({ '6WB': false, '6U3': false, '610': false, '6BA': true });
assert.deepStrictEqual(with6ba, without6ba, '6BA must have no effect');
assert.deepStrictEqual(interpretEquipment({ '6WB': true, '6U3': false, '610': false, '6BA': false }),
    interpretEquipment({ '6WB': true, '6U3': false, '610': false }), '6BA false must have no effect');
assert.deepStrictEqual(interpretEquipment({ '6WB': false, '6U3': true, '610': true, '6BA': false }),
    interpretEquipment({ '6WB': false, '6U3': true, '610': true }), '6BA with 6U3 + 610 must have no effect');

const appText = fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8');
const app = JSON.parse(appText);
assert.ok(!appText.includes('6BA'), 'app.json must not reference 6BA');
assert.ok(!app.settings.some(s => s.key === 'hudTestAvailable'), 'Legacy 6BA availability state must be removed');
for (const key of ['cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable']) {
    const state = app.settings.find(s => s.key === key);
    assert.ok(state, 'Missing hidden state ' + key);
    assert.strictEqual(state.type, 'bool');
    assert.strictEqual(state.default, false);
    assert.strictEqual(state.hidden, true);
}
assert.ok(!app.settings.some(s => s.key === 'hudTest'), 'Only one notification test button may remain');
const clusterTest = app.settings.find(s => s.key === 'clusterBcTest');
assert.deepStrictEqual(clusterTest.when, { notificationTestAvailable: true });
assert.strictEqual(clusterTest.type, 'action');
assert.strictEqual(clusterTest.label, 'Show notification message');
assert.strictEqual(clusterTest.actionLabel, 'Run');
const duration = app.settings.find(s => s.key === 'notificationDuration');
assert.deepStrictEqual(duration.when, { notificationTestAvailable: true },
    'Duration is shown only when a notification target is detected');
assert.deepStrictEqual(app.settings.find(s => s.key === 'oilHud').when, { hudAvailable: true },
    'HUD notification setting follows 610 availability');
assert.deepStrictEqual(app.settings.find(s => s.key === 'oilCluster').when, { cluster6wbAvailable: true },
    'Cluster notification setting follows 6WB/6U3 availability');

function shown(values, key) {
    const s = app.settings.find(entry => entry.key === key);
    return !s.hidden && (!s.when || Object.keys(s.when).every(k => [].concat(s.when[k]).includes(values[k])));
}
const visibilityCases = [
    [{ '6WB': true, '6U3': false, '610': false }, { cluster: true, hud: false, test: true }, '6WB only'],
    [{ '6WB': false, '6U3': true, '610': false }, { cluster: true, hud: false, test: true }, '6U3 only'],
    [{ '6WB': false, '6U3': false, '610': true }, { cluster: false, hud: true, test: true }, '610 only'],
    [{ '6WB': true, '6U3': false, '610': true }, { cluster: true, hud: true, test: true }, '6WB + 610'],
    [{ '6WB': false, '6U3': true, '610': true }, { cluster: true, hud: true, test: true }, '6U3 + 610'],
    [{ '6WB': false, '6U3': false, '610': false }, { cluster: false, hud: false, test: false }, 'no equipment'],
    [{}, { cluster: false, hud: false, test: false }, 'missing results'],
    [{ '6WB': undefined, '6U3': undefined, '610': undefined }, { cluster: false, hud: false, test: false }, 'undefined results'],
    [{ '6WB': false, '6U3': false, '610': false, '6BA': true }, { cluster: false, hud: false, test: false }, '6BA only'],
    [{ '6WB': true, '6U3': 'unknown', '610': 'unknown' }, { cluster: true, hud: false, test: true }, '6WB confirmed with unknown HUD'],
    [{ '6WB': 'unknown', '6U3': true, '610': 'unknown' }, { cluster: true, hud: false, test: true }, '6U3 confirmed with unknown HUD'],
    [{ '6WB': 'unknown', '6U3': false, '610': true }, { cluster: false, hud: true, test: true }, '610 confirmed with unknown cluster'],
    [{ '6WB': 'unknown', '6U3': false, '610': 'unknown' }, { cluster: false, hud: false, test: false }, 'unknown must not enable any setting']
];
for (const [results, expected, label] of visibilityCases) {
    const equipment = interpretEquipment(results);
    const values = {
        cluster6wbAvailable: equipment.supported,
        hudAvailable: equipment.hudAvailable,
        notificationTestAvailable: equipment.notificationTestAvailable
    };
    assert.strictEqual(shown(values, 'oilCluster'), expected.cluster, label + ': cluster setting');
    assert.strictEqual(shown(values, 'oilHud'), expected.hud, label + ': HUD setting');
    assert.strictEqual(shown(values, 'clusterBcTest'), expected.test, label + ': Show notification message');
    assert.strictEqual(shown(values, 'notificationDuration'), expected.test, label + ': duration');
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const equipmentSource = fs.readFileSync(path.join(__dirname, 'equipment.js'), 'utf8');
assert.ok(!appText.includes('6BA') && !main.includes('6BA') && !equipmentSource.includes('6BA'),
    '6BA must be removed completely');
assert.ok(!main.includes('hudTestAvailable') && !equipmentSource.includes('hudTestAvailable') &&
    !equipmentSource.includes('hud6ba'), 'Legacy 6BA variables must be removed');
assert.ok(main.includes("CarEquipment.check(['6WB', '6U3', '610'], { timeout: 12000 })"),
    'Unified equipment check must read 6WB, 6U3 and 610 only');
assert.ok(main.includes("'cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable'"),
    'Hidden availability values must be cleared with settings.set at startup');
assert.ok(main.includes("ctx.settings.get('hudAvailable') === true"),
    'Derived availability must follow the current cluster and HUD equipment state');
assert.ok(main.includes("ctx.settings.set('hudAvailable', equipment.hudAvailable)"));
assert.ok(main.includes("ctx.settings.set('hudAvailable', false)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', equipment.notificationTestAvailable)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', false)"));
assert.ok(main.includes("if (!equipment.confirmed) scheduleEquipmentCheck();"),
    'Unconfirmed data must only schedule the retry');
assert.ok(!/if\s*\([^)]*confirmed[^)]*\)\s*\{?[^}]*ctx\.settings\.set/.test(main),
    'Global confirmed state must not gate the independent equipment settings');
assert.ok(!main.includes("onAction('hudTest'"), 'Test HUD message action must be removed');
assert.ok(main.includes("onAction('clusterBcTest'"),
    'Show notification message must remain the single preview action');
assert.ok(main.includes('notificationConfig.selectPreviewTargets({'),
    'Show notification message must use equipment and user target settings');
assert.ok(main.includes("oilNotification.show(log, getLanguage(), oilWarmTarget(), 'preview', targets, notificationDurationMs())"),
    'Show notification message must route the configured preview targets');
assert.ok(main.includes('hud: ctx.settings.values.hudAvailable === true'),
    'Preview routing must use 610 HUD availability only');
console.log('OSA unified equipment detection, 6BA removal and notification visibility passed');
