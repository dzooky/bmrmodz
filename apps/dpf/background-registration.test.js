'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, desired } = require('./background-registration');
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
assert.deepStrictEqual(states.active.actions.map(a => a.name), ['kombi', 'hud', 'kombi', 'hud']);
assert.deepStrictEqual(states.active.actions.map(a => a.payload.segments[1].text),
    ['Started', 'Started', 'In Progress', 'In Progress']);
assert.deepStrictEqual(states.requested.actions.map(a => a.name), ['kombi', 'hud']);
assert.deepStrictEqual(states.idle.actions.map(a => a.name), ['kombi', 'hud']);
for (const action of Object.values(states).flatMap(state => state.actions)) {
    assert.strictEqual(action.type, 'notification');
    assert.strictEqual(action.payload.durationMs, 3000);
    assert.strictEqual(action.payload.ttlMs, 10000);
    assert.deepStrictEqual(action.payload.segments.map(s => s.blinkMs), [0, 0], 'Every segment is solid');
    assert.strictEqual(action.payload.segments[0].text, 'DPF Regeneration: ');
}
// Background Tool public API accepts the four-action state for both targets.
let registered = null;
assert.deepStrictEqual(publicApi.request(both, { request(req) { registered = req.rule; return { ok: true }; } }), { ok: true });
assert.strictEqual(registered.states.find(s => s.id === 'active').actions.length, 4);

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
    ['Started', 'In Progress']);
const onlyHud = desired(input({ targets: ['hud'] })).rule;
assert.ok(onlyHud.states.flatMap(s => s.actions).every(a => a.name === 'hud'));
assert.deepStrictEqual(onlyHud.states.find(s => s.id === 'active').actions.map(a => a.payload.segments[1].text),
    ['Started', 'In Progress']);
assert.deepStrictEqual(desired(input({ targets: [] })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.deepStrictEqual(desired(input({ enabled: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.strictEqual(desired(input({ equipment: null })), null);
assert.deepStrictEqual(desired(input({ equipment: false })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.deepStrictEqual(desired(input({ engine: 'B47' })), { api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen' });
assert.strictEqual(desired(input({ engine: null })), null, 'Unknown DDE profile must not register B57 rules');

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
    fail = false;
    await c.sync();
    assert.strictEqual(calls.length, 2);
    await c.sync();
    assert.strictEqual(calls.length, 2);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpf-bg-'));
    const file = path.join(dir, 'rules.json');
    const store = createStore(file);
    const events = [];
    try {
        let engine = new Engine(store.save, async (action, key) => {
            if (key === 'dpf:regen') events.push(action.name + ':' + action.payload.segments[1].text);
        });
        engine.register(both.rule);
        const tick = async (mode, request, t, valid = true) => engine.tick({
            'dpf.b57.mode': { value: mode, valid, sampledAt: t },
            'dpf.b57.request': { value: request, valid, sampledAt: t }
        }, t);
        await tick(0, 0, 10000);
        await tick(0, 4, 11000);
        await tick(2, 4, 12000);
        await tick(2, 4, 75000);
        await tick(0, 0, 76000, false);
        await tick(0, 0, 77000);
        engine = new Engine(store.save, async (action, key) => {
            if (key === 'dpf:regen') events.push(action.name + ':' + action.payload.segments[1].text);
        });
        engine.rules = store.load();
        await tick(0, 4, 78000);
        assert.deepStrictEqual(events, [
            'kombi:Requested', 'hud:Requested',
            'kombi:Started', 'hud:Started', 'kombi:In Progress', 'hud:In Progress',
            'kombi:Finished', 'hud:Finished',
            'kombi:Requested', 'hud:Requested'
        ]);
    } finally {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        fs.rmdirSync(dir);
    }

    s.translate = x => 'SK ' + x;
    await c.sync();
    assert.strictEqual(calls.at(-1).rule.states[0].actions[0].payload.segments[1].text, 'SK Started');
    s.enabled = false;
    await c.sync();
    assert.strictEqual(calls.at(-1).op, 'unregister');
    console.log('DPF BG targets, durations, no-blink, no-repeat and lifecycle passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
