'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { interpretEquipment } = require('./equipment');

function check(result, expected, label) {
    const equipment = interpretEquipment(result);
    const expectedStatus = expected.status || (result && typeof result.status === 'string' ? result.status : 'error');
    assert.strictEqual(equipment.status, expectedStatus, label + ': status');
    assert.strictEqual(equipment.supported, expected.cluster, label + ': cluster');
    assert.strictEqual(equipment.hudAvailable, expected.hud, label + ': HUD');
    assert.strictEqual(equipment.notificationTestAvailable, expected.test, label + ': notification test');
    assert.strictEqual(equipment.confirmed, expected.confirmed, label + ': confirmed');
    assert.strictEqual(equipment.kombiDetected, expected.kombiDetected === undefined ? null : expected.kombiDetected, label + ': kombiDetected');
    assert.strictEqual(equipment.hudDetected, expected.hudDetected === undefined ? null : expected.hudDetected, label + ': hudDetected');
    assert.ok(!('hudTestAvailable' in equipment), label + ': legacy 6BA state must be removed');
    return equipment;
}

const available = (kombi, hud) => ({ status: 'available', kombiAvailable: kombi, hudAvailable: hud, lastSuccessAt: '2026-12-29T10:00:00.000Z', error: null });

// Background Tool normalized equipment interpretation.
check(available(true, false), { cluster: true, hud: false, test: true, confirmed: true, kombiDetected: true, hudDetected: false }, 'KOMBI only');
check(available(true, true), { cluster: true, hud: true, test: true, confirmed: true, kombiDetected: true, hudDetected: true }, 'KOMBI + HUD');
check(available(false, true), { cluster: false, hud: true, test: true, confirmed: true, kombiDetected: false, hudDetected: true }, 'HUD only');
check(available(false, false), { cluster: false, hud: false, test: false, confirmed: true, kombiDetected: false, hudDetected: false }, 'confirmed unavailable equipment');
for (const status of ['unavailable', 'error']) {
    check({ status: status, kombiAvailable: null, hudAvailable: null, lastSuccessAt: null, error: 'VO failed' },
        { cluster: false, hud: false, test: false, confirmed: false }, status + ' must not confirm missing equipment');
}
// Malformed/unconfirmed values never enable features and never become confirmed missing.
for (const result of [
    null, {}, { status: 'available' }, { status: 'available', kombiAvailable: null, hudAvailable: false },
    { status: 'available', kombiAvailable: true, hudAvailable: undefined }, { status: 'nonsense', kombiAvailable: true, hudAvailable: true }
]) {
    check(result, { cluster: false, hud: false, test: false, confirmed: false }, 'invalid/unconfirmed result');
}
// 6BA or any raw VO code in a BG reply cannot affect the normalized availability.
assert.deepStrictEqual(
    interpretEquipment(Object.assign({ '6BA': true, '6WB': true, '610': false }, available(true, false))),
    interpretEquipment(available(true, false)),
    '6BA and raw codes must not affect HUD/equipment interpretation');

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
assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.26');
assert.ok(!('bmrmodz-car-equipment' in app.requires), 'Source app must not directly depend on Car Equipment');
const testAction = app.settings.find(s => s.key === 'clusterBcTest');
assert.ok(testAction);
assert.deepStrictEqual(testAction.when, { notificationTestAvailable: true });
assert.strictEqual(testAction.type, 'action');
assert.strictEqual(testAction.label, 'Show notification message');
assert.strictEqual(testAction.actionLabel, 'Run');

function shown(values, key) {
    const s = app.settings.find(entry => entry.key === key);
    return !s.hidden && (!s.when || Object.keys(s.when).every(k => [].concat(s.when[k]).includes(values[k])));
}
const visibilityCases = [
    [available(true, false), { cluster: true, hud: false, test: true }, 'KOMBI only'],
    [available(true, true), { cluster: true, hud: true, test: true }, 'KOMBI + HUD'],
    [available(false, true), { cluster: false, hud: true, test: true }, 'HUD only'],
    [available(false, false), { cluster: false, hud: false, test: false }, 'confirmed none'],
    [{ status: 'unavailable', kombiAvailable: null, hudAvailable: null }, { cluster: false, hud: false, test: false }, 'unavailable'],
    [{ status: 'error', kombiAvailable: null, hudAvailable: null }, { cluster: false, hud: false, test: false }, 'failed']
];
for (const [result, expected, label] of visibilityCases) {
    const equipment = interpretEquipment(result);
    const values = {
        cluster6wbAvailable: equipment.supported,
        hudAvailable: equipment.hudAvailable,
        notificationTestAvailable: equipment.notificationTestAvailable
    };
    assert.strictEqual(shown(values, 'oilCluster'), false, label + ': legacy cluster setting stays hidden');
    assert.strictEqual(shown(values, 'oilHud'), false, label + ': legacy HUD setting stays hidden');
    assert.strictEqual(shown(values, 'clusterBcTest'), expected.test, label + ': Show notification message');
    assert.strictEqual(shown(values, 'notificationDuration'), false, label + ': legacy duration stays hidden');
}

const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
const equipmentSource = fs.readFileSync(path.join(__dirname, 'equipment.js'), 'utf8');
assert.ok(!appText.includes('6BA') && !main.includes('6BA') && !equipmentSource.includes('6BA'),
    '6BA must be removed completely');
assert.ok(!main.includes('hudTestAvailable') && !equipmentSource.includes('hudTestAvailable') &&
    !equipmentSource.includes('hud6ba'), 'Legacy 6BA variables must be removed');
assert.ok(!main.includes("require('./kit/car-equipment')") && !main.includes('CarEquipment'),
    'DPF must not load or query Vehicle Order independently');
assert.ok(!main.includes("op: 'reload'") && !main.includes("op: 'check'") && !main.includes("['6WB', '6U3', '610']"),
    'DPF must not request raw VO codes or reload the VO');
assert.ok(main.includes("require('./equipment-client')") && main.includes('equipmentClient.read()'),
    'Equipment availability must come from Background Tool');
assert.ok(main.includes('const equipment = interpretEquipment(result);'),
    'Equipment interpretation must consume the Background Tool result');
assert.ok(main.includes('async function refreshClusterEquipment()') &&
    main.includes('if (!confirmed) scheduleEquipmentCheck();'),
    'Internal equipment refresh and retry mechanism must remain intact');
assert.ok(main.includes("if (name === 'MAIN' && on) refreshClusterEquipment()"),
    'Equipment refresh on visibility must remain intact');
assert.ok(main.includes('backgroundEquipment = supported || hudAvailable ? true : confirmed ? false : null;') &&
    main.includes('equipment: backgroundEquipment,'),
    'Unconfirmed VO must not be treated as confirmed missing equipment in background registration');
assert.ok(main.includes("ctx.settings.set('hudAvailable', hudAvailable)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', equipment.notificationTestAvailable)"));
assert.ok(main.includes("ctx.settings.set('notificationTestAvailable', false)"));
assert.ok(main.includes("onAction('clusterBcTest'"),
    'Show notification message must be the single preview action');
assert.ok(!app.settings.some(s => s.key === 'reloadEquipment'));
assert.ok(!main.includes("onAction('reloadEquipment'") && !main.includes("actionStatus.reloadEquipment"),
    'Reload Equipment UI handler must be removed');
assert.ok(!main.includes("onAction('hudTest'"), 'Test HUD message action must be removed');
assert.ok(main.includes('hud: ctx.settings.values.hudAvailable === true'));
assert.ok(main.includes('cluster: ctx.settings.values.cluster6wbAvailable === true'));
assert.ok(main.includes('notificationConfig.selectTargets({'));
assert.ok(main.includes('cluster: ctx.settings.values.cluster6wbAvailable === true') &&
    main.includes('hud: ctx.settings.values.hudAvailable === true'));
assert.ok(main.includes('enabled: notificationSync.isEnabled(),'));
assert.ok(!main.includes('enabled: true,'));
assert.ok(!main.includes("ctx.settings.get('oilCluster')") && !main.includes("ctx.settings.get('oilHud')"));
assert.ok(!main.includes('notificationConfig.selectPreviewTargets({'));
assert.ok(main.includes("oilNotification.show(log, getLanguage(), oilWarmTarget(), 'preview', targets, notificationDurationMs())"));
console.log('OSA central Background Tool equipment consumption, unconfirmed failure distinction and notification visibility passed');
