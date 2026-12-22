'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { interpretEquipment } = require('./equipment');

// Show notification message appears when the car reports 6WB, 6U3 or 6BA.
const allAvailable = interpretEquipment({ '6WB': true, '6U3': true, '610': true, '6BA': true });
assert.strictEqual(allAvailable.notificationTestAvailable, true);
assert.strictEqual(allAvailable.confirmed, true);

const cluster6wb = interpretEquipment({ '6WB': true, '6U3': false, '610': false, '6BA': false });
assert.strictEqual(cluster6wb.notificationTestAvailable, true, '6WB shows Show notification message');
assert.strictEqual(cluster6wb.supported, true);
assert.strictEqual(cluster6wb.confirmed, true);

const cluster6u3 = interpretEquipment({ '6WB': false, '6U3': true, '610': false, '6BA': false });
assert.strictEqual(cluster6u3.notificationTestAvailable, true, '6U3 shows Show notification message');
assert.strictEqual(cluster6u3.supported, true);

const only6ba = interpretEquipment({ '6WB': false, '6U3': false, '610': false, '6BA': true });
assert.strictEqual(only6ba.notificationTestAvailable, true, '6BA shows Show notification message');
assert.strictEqual(only6ba.hudTestAvailable, true);
assert.strictEqual(only6ba.hudAvailable, true, '6BA counts as detected HUD equipment');

const only610 = interpretEquipment({ '6WB': false, '6U3': false, '610': true, '6BA': false });
assert.strictEqual(only610.notificationTestAvailable, false, '610 alone does not show the notification test button');
assert.strictEqual(only610.hudAvailable, true, 'HUD notification setting still follows 610');

const neither = interpretEquipment({ '6WB': false, '6U3': false, '610': false, '6BA': false });
assert.strictEqual(neither.notificationTestAvailable, false);
assert.strictEqual(neither.confirmed, true);

const unknown6wb = interpretEquipment({ '6WB': 'unknown', '6U3': false, '610': false, '6BA': false });
assert.strictEqual(unknown6wb.notificationTestAvailable, false, 'Unresolved 6WB does not count as detected');
assert.strictEqual(unknown6wb.confirmed, false, 'Unresolved equipment triggers the existing retry');

const unknownBoth = interpretEquipment({ '6WB': 'unknown', '6U3': 'unknown', '610': 'unknown', '6BA': 'unknown' });
assert.strictEqual(unknownBoth.notificationTestAvailable, false, 'Unknown equipment must keep the test button hidden');
assert.strictEqual(unknownBoth.confirmed, false);

const unknownBut6ba = interpretEquipment({ '6WB': 'unknown', '6U3': 'unknown', '610': 'unknown', '6BA': true });
assert.strictEqual(unknownBut6ba.notificationTestAvailable, true, 'Confirmed 6BA is enough to show the test button');

const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
for (const key of ['cluster6wbAvailable', 'hudAvailable', 'hudTestAvailable', 'notificationTestAvailable']) {
    const state = app.settings.find(s => s.key === key);
    assert.ok(state, 'Missing hidden state ' + key);
    assert.strictEqual(state.type, 'bool');
    assert.strictEqual(state.default, false);
    assert.strictEqual(state.hidden, true);
}
assert.ok(!app.settings.some(s => s.key === 'regenClusterTest' || s.key === 'regenHudTest'),
    'Only one notification test button may remain');
const testAction = app.settings.find(s => s.key === 'regenNotificationTest');
assert.ok(testAction);
assert.deepStrictEqual(testAction.when, { notificationTestAvailable: true });
assert.strictEqual(testAction.type, 'action');
assert.strictEqual(testAction.label, 'Show notification message');
assert.strictEqual(testAction.hint,
    'Four alerts: Requested (yellow), Started and In Progress (red), Finished (green)');
const duration = app.settings.find(s => s.key === 'notificationDuration');
assert.deepStrictEqual(duration.when, { notificationTestAvailable: true },
    'Duration is shown only when a notification target is detected');
assert.deepStrictEqual(app.settings.find(s => s.key === 'regenHud').when, { hudAvailable: true },
    'HUD notification setting must keep its existing 610 availability condition');
assert.deepStrictEqual(app.settings.find(s => s.key === 'regenCluster').when, { cluster6wbAvailable: true },
    'Cluster notification setting must remain unchanged');

function shown(values, key) {
    const s = app.settings.find(entry => entry.key === key);
    return !s.hidden && (!s.when || Object.keys(s.when).every(k => [].concat(s.when[k]).includes(values[k])));
}
const buttonCases = [
    [{ '6WB': true, '6U3': false, '610': false, '6BA': false }, true, '6WB shows Show notification message'],
    [{ '6WB': false, '6U3': true, '610': false, '6BA': false }, true, '6U3 shows Show notification message'],
    [{ '6WB': false, '6U3': false, '610': false, '6BA': true }, true, '6BA shows Show notification message'],
    [{ '6WB': false, '6U3': false, '610': true, '6BA': false }, false, '610 alone hides Show notification message'],
    [{ '6WB': false, '6U3': false, '610': false, '6BA': false }, false, 'No equipment hides Show notification message'],
    [{ '6WB': 'unknown', '6U3': 'unknown', '610': 'unknown', '6BA': 'unknown' }, false, 'Unknown equipment hides Show notification message']
];
for (const [results, expected, label] of buttonCases) {
    const equipment = interpretEquipment(results);
    const values = { notificationTestAvailable: equipment.notificationTestAvailable };
    assert.strictEqual(shown(values, 'regenNotificationTest'), expected, label);
    assert.strictEqual(shown(values, 'notificationDuration'), expected, label + ' (duration)');
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.ok(main.includes("CarEquipment.check(['6WB', '6U3', '610', '6BA'], { timeout: 12000 })"),
    '6BA must use the existing Car Equipment check mechanism');
assert.ok(main.includes("'cluster6wbAvailable', 'hudAvailable', 'hudTestAvailable', 'notificationTestAvailable'"),
    'Hidden availability values must be cleared with settings.set at startup');
assert.ok(main.includes("ctx.settings.get('hudTestAvailable') === true"),
    'Derived availability must follow the current equipment state');
assert.ok(main.includes("ctx.settings.set('hudTestAvailable', equipment.hudTestAvailable)"));
assert.ok(main.includes("ctx.settings.set('hudTestAvailable', false)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', equipment.notificationTestAvailable)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', false)"));
assert.ok(main.includes("onAction('regenNotificationTest'"),
    'Show notification message must be the single preview action');
assert.ok(!main.includes("onAction('regenHudTest'") && !main.includes("onAction('regenClusterTest'"),
    'The separate KOMBI and HUD preview actions must be removed');
assert.ok(main.includes('hudAvailable: ctx.settings.values.hudAvailable === true || ctx.settings.values.hudTestAvailable === true'),
    'Preview routing must include 6BA HUD detection');
assert.ok(main.includes('clusterTestStartedAt !== null ? previewTargets() : notificationTargets()'),
    'Test messages must route to enabled detected targets and live messages to configured targets');
console.log('DPF notification test visibility, single button and equipment/enabled target routing passed');
