'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, desired, desiredResult } = require('./background-registration');
const { Engine } = require('../../tools/background-tool/engine');
const publicApi = require('../../tools/background-tool/public-api');
const { createStore } = require('../../tools/background-tool/store');

function input(overrides) {
    return Object.assign({
        enabled: true,
        equipment: true,
        engine: 'B57',
        targets: ['kombi', 'hud'],
        durationSeconds: '3',
        translate: x => x
    }, overrides || {});
}

const both = desired(input());
assert.strictEqual(both.op, 'register');
const states = Object.fromEntries(both.rule.states.map(state => [state.id, state]));
assert.strictEqual(states.active.repeat, undefined, 'No periodic repeat of In Progress');
assert.deepStrictEqual(states.active.from, ['idle', 'requested', 'unknown'],
    'Active is reported only after a low state was observed');
assert.deepStrictEqual(states.active.actions.map(a => a.name), ['kombi', 'hud']);
assert.deepStrictEqual(states.active.actions.map(a => a.payload.segments[1].text), ['Started', 'Started']);
assert.deepStrictEqual(states.requested.actions.map(a => a.name), ['kombi', 'hud']);
assert.deepStrictEqual(states.requested.actions.map(a => a.payload.segments[1].text), ['Requested', 'Requested']);
assert.deepStrictEqual(states.idle.actions, []);
assert.deepStrictEqual(states.unknown.actions, []);
for (const state of both.rule.states) {
    for (const action of state.actions) {
        assert.strictEqual(action.type, 'notification');
        assert.strictEqual(action.payload.durationMs, 3000);
        assert.strictEqual(action.payload.ttlMs, 10000);
        assert.deepStrictEqual(action.payload.segments.map(s => s.blinkMs), [0, 0], 'Every segment is solid');
        assert.strictEqual(action.payload.segments[0].text, 'DPF Regeneration: ');
        assert.notStrictEqual(action.payload.segments[1].text, 'In Progress', 'No live In Progress notification');
        assert.notStrictEqual(action.payload.segments[1].text, 'Finished', 'No unconfirmed Finished notification');
    }
}
// Invalid sentinels cannot trigger active or requested states.
const activeText = JSON.stringify(states.active.condition);
const requestedText = JSON.stringify(states.requested.condition);
assert.ok(activeText.includes('4294967295'), '467E all-FF sentinel rejected in active');
assert.ok(requestedText.includes('4294967295'), '467E all-FF sentinel rejected in requested');
assert.ok(!requestedText.includes('"value":255'), '44BB all-FF is outside requested range');
// Background Tool public API accepts the two-action active state for both targets.
let registered = null;
assert.deepStrictEqual(publicApi.request(both, { request(req) { registered = req.rule; return { ok: true }; } }), { ok: true });
assert.strictEqual(registered.states.find(s => s.id === 'active').actions.length, 2);

for (const seconds of [1, 2, 3, 4, 5]) {
    const rule = desired(input({ durationSeconds: String(seconds) })).rule;
    const actions = rule.states.flatMap(state => state.actions);
    assert.ok(actions.length > 0);
    for (const action of actions) {
        assert.strictEqual(action.payload.durationMs, seconds * 1000);
        assert.deepStrictEqual(action.payload.segments.map(s => s.blinkMs), [0, 0]);
    }
}
assert.strictEqual(desired(input({ durationSeconds: undefined })).rule.states[0].actions[0].payload.durationMs, 3000);

const onlyKombi = desired(input({ targets: ['kombi'] })).rule;
assert.ok(onlyKombi.states.flatMap(s => s.actions).every(a => a.name === 'kombi'));
assert.deepStrictEqual(onlyKombi.states.find(s => s.id === 'active').actions.map(a => a.payload.segments[1].text),
    ['Started']);
const onlyHud = desired(input({ targets: ['hud'] })).rule;
assert.ok(onlyHud.states.flatMap(s => s.actions).every(a => a.name === 'hud'));
assert.deepStrictEqual(onlyHud.states.find(s => s.id === 'active').actions.map(a => a.payload.segments[1].text),
    ['Started']);
assert.deepStrictEqual(desired(input({ targets: [] })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.deepStrictEqual(desired(input({ enabled: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.strictEqual(desired(input({ equipment: null })), null);
assert.deepStrictEqual(desired(input({ equipment: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.deepStrictEqual(desired(input({ engine: 'B47' })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.strictEqual(desired(input({ engine: null })), null, 'Unknown DDE profile must not register B57 rules');

const result = desiredResult(input());
assert.strictEqual(result.op, 'register');
assert.strictEqual(result.rule.ruleId, 'regen-result');
assert.deepStrictEqual(result.rule.fields.map(field => [field.name, field.freshnessMs, field.optional || false]), [
    ['dpf.b57.request', 5000, false],
    ['dpf.b57.mode', 5000, false],
    ['dpf.b57.regen_count', 60000, true],
    ['dpf.b57.temp', 10000, true]
], 'completion rule demands optional 44B8 and 44EF without blocking the primary rule');
const resultStates = Object.fromEntries(result.rule.states.map(state => [state.id, state]));
assert.deepStrictEqual(Object.keys(resultStates), ['completed', 'interrupted', 'active', 'pending', 'requested', 'idle', 'unknown']);
assert.deepStrictEqual(resultStates.active.from, ['idle', 'requested', 'unknown']);
assert.strictEqual(resultStates.active.capture.regenCount, 'dpf.b57.regen_count');
assert.strictEqual(resultStates.active.capture.tempStart, 'dpf.b57.temp');
assert.strictEqual(resultStates.active.track.tempPeak.field, 'dpf.b57.temp');
assert.strictEqual(resultStates.active.track.tempPeak.mode, 'max');
assert.strictEqual(resultStates.pending.requireFrom, true);
assert.deepStrictEqual(resultStates.pending.from, ['active']);
assert.deepStrictEqual(resultStates.pending.entryTimeFrom, ['dpf.b57.mode', 'dpf.b57.request']);
assert.deepStrictEqual(resultStates.pending.actions, []);
assert.strictEqual(resultStates.completed.requireFrom, true);
assert.strictEqual(resultStates.interrupted.requireFrom, true);
assert.deepStrictEqual(resultStates.completed.from, ['pending']);
assert.deepStrictEqual(resultStates.interrupted.from, ['pending']);
assert.deepStrictEqual(resultStates.completed.actions.map(a => a.name), ['kombi', 'hud']);
assert.strictEqual(resultStates.completed.actions[0].payload.segments[0].text, 'Regeneration completed successfully');
assert.strictEqual(resultStates.interrupted.actions[0].payload.segments[0].text, 'Regeneration interrupted');
const completedText = JSON.stringify(resultStates.completed.condition);
const interruptedText = JSON.stringify(resultStates.interrupted.condition);
for (const text of [completedText, interruptedText]) {
    assert.ok(text.includes('"field":"dpf.b57.request","op":"eq","value":0'));
    assert.ok(text.includes('"field":"dpf.b57.mode","op":"bitClear","value":2'));
    assert.ok(text.includes('"field":"dpf.b57.mode","op":"ne","value":4294967295'));
    assert.ok(text.includes('"field":"dpf.b57.regen_count","op":"lt","value":65535'));
    assert.ok(text.includes('"afterStateEntry":true'));
}
assert.ok(completedText.includes('"op":"deltaEq","variable":"regenCount","value":1'));
assert.ok(interruptedText.includes('"op":"deltaEq","variable":"regenCount","value":0'));
assert.ok(interruptedText.includes('"minStateAgeMs":120000'));
assert.ok(!completedText.includes('"minStateAgeMs"'));
let resultRegistered = null;
assert.deepStrictEqual(publicApi.request(result, { request(req) { resultRegistered = req.rule; return { ok: true }; } }), { ok: true });
assert.strictEqual(resultRegistered.ruleId, 'regen-result');
assert.deepStrictEqual(desiredResult(input({ targets: [] })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen-result' });
assert.deepStrictEqual(desiredResult(input({ enabled: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen-result' });
assert.strictEqual(desiredResult(input({ equipment: null })), null);
assert.deepStrictEqual(desiredResult(input({ equipment: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen-result' });
assert.deepStrictEqual(desiredResult(input({ engine: 'B47' })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen-result' });
assert.strictEqual(desiredResult(input({ engine: null })), null);

(async () => {
    const s = { enabled: true, equipment: null, engine: null };
    const calls = [];
    let fail = false;
    const c = create({ info() {}, warn() {} }, () => s, async msg => {
        calls.push(msg);
        return { ok: !fail };
    });
    await c.sync();
    assert.strictEqual(calls.length, 0);
    s.equipment = true;
    s.targets = ['kombi', 'hud'];
    s.durationSeconds = '5';
    s.translate = x => x;
    await c.sync();
    assert.strictEqual(calls.length, 0, 'Unknown DDE profile must wait for identification');
    s.engine = 'B57';
    fail = true;
    await c.sync();
    assert.strictEqual(calls.length, 1, 'first registration failure stops the sync round');
    fail = false;
    await c.sync();
    assert.strictEqual(calls.length, 3, 'both primary and result rules register after retry');
    assert.deepStrictEqual(calls.slice(1).map(msg => msg.rule && msg.rule.ruleId), ['regen', 'regen-result']);
    await c.sync();
    assert.strictEqual(calls.length, 3, 'idempotent accepted rules are not resent');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpf-bg-'));
    const file = path.join(dir, 'rules.json');
    const store = createStore(file);
    const events = [];
    const record = async (action, key) => {
        if (key === 'dpf:regen') events.push(action.name + ':' + action.payload.segments[1].text);
    };
    try {
        let engine = new Engine(store.save, record);
        engine.register(both.rule);
        const tick = async (mode, request, t, valid = true, eng = engine) => eng.tick({
            'dpf.b57.mode': { value: mode, valid, sampledAt: t },
            'dpf.b57.request': { value: request, valid, sampledAt: t }
        }, t);
        await tick(0, 0, 10000);
        await tick(0, 4, 11000);
        await tick(2, 4, 12000);
        await tick(2, 4, 75000);
        // Background Tool restart while the persisted state was active.
        engine = new Engine(store.save, record);
        engine.rules = store.load();
        await tick(2, 4, 76000);
        await tick(2, 4, 77000, false);
        await tick(0, 0, 78000);
        await tick(0, 0, 79000);
        await tick(0, 4, 80000);
        await tick(0, 0, 81000);
        await tick(2, 4, 82000);
        await tick(2, 4, 83000, false);
        await tick(2, 4, 84000);
        await tick(0, 0, 85000);
        await tick(0, 0, 86000);
        assert.deepStrictEqual(events, [
            'kombi:Requested', 'hud:Requested',
            'kombi:Started', 'hud:Started',
            'kombi:Requested', 'hud:Requested',
            'kombi:Started', 'hud:Started'
        ], 'no Finished after active->idle, no delayed notifications after gaps/restart, no duplicate Started after reconnect');

        // Restart while previously active, first valid sample is idle: no delayed Finished.
        await tick(2, 4, 87000);
        const beforeRestartCount = events.length;
        engine = new Engine(store.save, record);
        engine.rules = store.load();
        await tick(0, 0, 88000);
        assert.strictEqual(events.length, beforeRestartCount,
            'restart with idle first sample must not fire Finished or replay Started');
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }

    // Initial active without a previously observed low value stays silent.
    const initialEvents = [];
    const initial = new Engine(() => {}, async action => initialEvents.push(action.payload.segments[1].text));
    initial.register(both.rule);
    const initialTick = async (mode, request, t) => initial.tick({
        'dpf.b57.mode': { value: mode, valid: true, sampledAt: t },
        'dpf.b57.request': { value: request, valid: true, sampledAt: t }
    }, t);
    await initialTick(2, 4, 1000);
    await initialTick(2, 4, 2000);
    assert.deepStrictEqual(initialEvents, [], 'initial active must not notify before a low sample');
    await initialTick(0, 0, 3000);
    await initialTick(2, 4, 4000);
    assert.deepStrictEqual(initialEvents, ['Started', 'Started'],
        'low idle then active fires normally');

    // Sentinels and unknown request values never notify as idle/active/requested by themselves.
    const guardEvents = [];
    const guard = new Engine(() => {}, async action => guardEvents.push(action.payload.segments[1].text));
    guard.register(both.rule);
    const guardTick = async (mode, request, t) => guard.tick({
        'dpf.b57.mode': { value: mode, valid: true, sampledAt: t },
        'dpf.b57.request': { value: request, valid: true, sampledAt: t }
    }, t);
    await guardTick(0, 0, 1000);
    await guardTick(0xFFFFFFFF, 4, 2000);
    await guardTick(0, 0, 3000);
    await guardTick(0, 0xFF, 4000);
    await guardTick(0, 7, 5000);
    assert.deepStrictEqual(guardEvents, [], 'sentinel mode/request and unknown request are silent');
    await guardTick(0, 4, 6000);
    assert.deepStrictEqual(guardEvents, ['Requested', 'Requested']);

    s.translate = x => 'SK ' + x;
    await c.sync();
    const translatedPrimary = calls.slice().reverse().find(msg => msg.rule && msg.rule.ruleId === 'regen');
    const translatedResult = calls.slice().reverse().find(msg => msg.rule && msg.rule.ruleId === 'regen-result');
    assert.strictEqual(translatedPrimary.rule.states[0].actions[0].payload.segments[1].text, 'SK Started');
    assert.strictEqual(translatedResult.rule.states[0].actions[0].payload.segments[0].text, 'SK Regeneration completed successfully');
    assert.strictEqual(translatedResult.rule.states[1].actions[0].payload.segments[0].text, 'SK Regeneration interrupted');
    s.enabled = false;
    const beforeDisable = calls.length;
    await c.sync();
    assert.deepStrictEqual(calls.slice(beforeDisable).map(msg => [msg.op, msg.ruleId]), [
        ['unregister', 'regen'], ['unregister', 'regen-result']
    ]);
    console.log('DPF BG targets, durations, no-blink, no-Finished, resync and lifecycle passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
