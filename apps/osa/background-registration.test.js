'use strict';
const assert = require('assert');
const { create, desired } = require('./background-registration');
const { Engine } = require('../../tools/background-tool/engine');
const publicApi = require('../../tools/background-tool/public-api');

function input(overrides) {
    return Object.assign({
        enabled: true,
        equipment: true,
        target: 80,
        language: 'sk',
        targets: ['kombi', 'hud'],
        durationSeconds: '3'
    }, overrides || {});
}

const both = desired(input());
assert.strictEqual(both.op, 'register');
assert.strictEqual(both.appId, 'osa');
assert.strictEqual(both.rule.ruleId, 'oil-warm');
assert.deepStrictEqual(both.rule.fields.map(f => f.name), ['engine.oilTemperature', 'engine.rpm']);
assert.deepStrictEqual(both.rule.condition.all, [
    { field: 'engine.rpm', op: 'gte', value: 300 },
    { field: 'engine.oilTemperature', op: 'gte', value: 80 }
]);
assert.deepStrictEqual(both.rule.rearm, {
    any: [
        { field: 'engine.rpm', op: 'lt', value: 300 },
        { field: 'engine.oilTemperature', op: 'lte', value: 78 }
    ]
});
assert.strictEqual(both.rule.trigger, 'rising');
assert.deepStrictEqual(both.rule.actions.map(a => a.name), ['kombi', 'hud']);
for (const action of both.rule.actions) {
    assert.strictEqual(action.type, 'notification');
    assert.strictEqual(action.payload.durationMs, 3000);
    assert.strictEqual(action.payload.ttlMs, 10000);
    assert.deepStrictEqual(action.payload.segments.map(s => s.blinkMs), [0, 0], 'Every segment is solid');
    assert.strictEqual(action.payload.segments[0].text, 'Olej zohriaty ');
    assert.strictEqual(action.payload.segments[1].text, '80 °C');
    assert.strictEqual(action.payload.segments[1].color, '#ffb547');
}
let registered = null;
assert.deepStrictEqual(publicApi.request(both, { request(req) { registered = req.rule; return { ok: true }; } }), { ok: true });
assert.deepStrictEqual(registered.actions.map(a => a.name), ['kombi', 'hud']);

for (const seconds of [1, 2, 3, 4, 5]) {
    const rule = desired(input({ durationSeconds: String(seconds) })).rule;
    for (const action of rule.actions) {
        assert.strictEqual(action.payload.durationMs, seconds * 1000);
        assert.deepStrictEqual(action.payload.segments.map(s => s.blinkMs), [0, 0]);
    }
}
assert.strictEqual(desired(input({ durationSeconds: undefined })).rule.actions[0].payload.durationMs, 3000);

assert.deepStrictEqual(desired(input({ targets: ['kombi'] })).rule.actions.map(a => a.name), ['kombi']);
assert.deepStrictEqual(desired(input({ targets: ['hud'] })).rule.actions.map(a => a.name), ['hud']);
assert.deepStrictEqual(desired(input({ targets: [] })), { api: 1, op: 'unregister', appId: 'osa', ruleId: 'oil-warm' });
assert.deepStrictEqual(desired(input({ equipment: false })), { api: 1, op: 'unregister', appId: 'osa', ruleId: 'oil-warm' });
assert.strictEqual(desired(input({ equipment: null })), null, 'Unavailable VO must preserve existing registration');
assert.strictEqual(desired(input({ equipment: undefined })), null, 'Unknown equipment must preserve existing registration');
assert.strictEqual(desired(input({ equipment: 'error' })), null, 'Malformed equipment must preserve existing registration');
assert.deepStrictEqual(desired(input({ enabled: false, equipment: null })), { api: 1, op: 'unregister', appId: 'osa', ruleId: 'oil-warm' },
    'Explicit disable still unregisters when VO is unknown');
assert.deepStrictEqual(desired(input({ enabled: false })), { api: 1, op: 'unregister', appId: 'osa', ruleId: 'oil-warm' });
assert.throws(() => desired(input({ target: NaN })));

(async () => {
    const settings = {
        enabled: false, equipment: true, target: 80, language: 'sk', targets: ['kombi'], durationSeconds: '3'
    };
    const calls = [];
    let fail = false;
    const c = create({ info() {}, warn() {} }, () => settings, async msg => {
        calls.push(msg);
        return { ok: !fail };
    });
    await c.sync();
    assert.strictEqual(calls[0].op, 'unregister');
    await c.sync();
    assert.strictEqual(calls.length, 1);
    settings.enabled = true;
    await c.sync();
    assert.deepStrictEqual(calls[1].rule.actions.map(a => a.name), ['kombi']);
    await c.sync();
    assert.strictEqual(calls.length, 2);
    settings.targets = ['kombi', 'hud'];
    settings.durationSeconds = '5';
    fail = true;
    await c.sync();
    fail = false;
    await c.sync();
    assert.strictEqual(calls.length, 4);
    assert.deepStrictEqual(calls[3].rule.actions.map(a => a.name), ['kombi', 'hud']);
    assert.strictEqual(calls[3].rule.actions[0].payload.durationMs, 5000);
    settings.target = 85;
    await c.sync();
    assert.strictEqual(calls[4].rule.condition.all[1].value, 85);
    settings.language = 'en';
    await c.sync();
    assert.strictEqual(calls[5].rule.actions[0].payload.segments[0].text, 'Oil warmed up ');
    settings.enabled = false;
    await c.sync();
    assert.strictEqual(calls[6].op, 'unregister');

    // Unknown, unavailable and malformed equipment must never remove an existing registration.
    const policy = {
        enabled: true, equipment: true, target: 80, language: 'sk', targets: ['kombi'], durationSeconds: '3'
    };
    const policyCalls = [];
    const pc = create({ info() {}, warn() {} }, () => policy, async msg => {
        policyCalls.push(msg);
        return { ok: true };
    });
    await pc.sync();
    assert.strictEqual(policyCalls.length, 1);
    assert.strictEqual(policyCalls[0].op, 'register');
    policy.equipment = null;
    await pc.sync();
    assert.strictEqual(policyCalls.length, 1, 'VO unavailable must preserve existing registration');
    policy.equipment = 'malformed';
    await pc.sync();
    assert.strictEqual(policyCalls.length, 1, 'Malformed equipment must preserve existing registration');
    policy.equipment = false;
    await pc.sync();
    assert.strictEqual(policyCalls.length, 2);
    assert.strictEqual(policyCalls[1].op, 'unregister');
    policy.equipment = null;
    await pc.sync();
    assert.strictEqual(policyCalls.length, 2, 'Unknown equipment after unregister must not resend');

    let saved = new Map();
    let events = [];
    let t = 100000;
    const make = () => {
        const engine = new Engine(x => { saved = x; }, async action => {
            events.push(action.name + ':' + action.payload.segments[0].text);
        });
        engine.rules = saved;
        return engine;
    };
    let engine = make();
    const rule = desired(input()).rule;
    engine.register(rule);
    const tick = async (rpm, oil, valid = true) => {
        t += 1000;
        await engine.tick({
            'engine.rpm': { value: rpm, valid, sampledAt: t },
            'engine.oilTemperature': { value: oil, valid, sampledAt: t }
        }, t);
    };
    await tick(0, 85);
    assert.strictEqual(events.length, 0);
    await tick(700, 85);
    assert.deepStrictEqual(events, ['kombi:Olej zohriaty ', 'hud:Olej zohriaty ']);
    await tick(700, 79);
    await tick(700, 85);
    assert.strictEqual(events.length, 2, 'A 1 °C dip above the 2 °C hysteresis does not re-arm');
    engine = make();
    engine.register(rule);
    await tick(700, 85);
    assert.strictEqual(events.length, 2, 'Persisted fired state prevents duplicate after restart');
    await tick(0, 85, false);
    await tick(700, 85);
    assert.strictEqual(events.length, 2);
    await tick(0, 85);
    await tick(700, 85);
    assert.strictEqual(events.length, 4);
    await tick(0, 70);
    await tick(700, 70);
    await tick(700, 79);
    assert.strictEqual(events.length, 4);
    await tick(700, 80);
    assert.strictEqual(events.length, 6);

    // Regression: a persisted fired latch must not suppress the next drive
    // when no RPM=0 sample was observed while the car was asleep. Cooling the
    // oil 2 °C below the 90 °C target re-arms the rule and crossing 90 °C fires.
    saved = new Map();
    events = [];
    t = 100000;
    engine = make();
    engine.register(desired(input({ target: 90 })).rule);
    await tick(700, 89.9);
    assert.strictEqual(events.length, 0, 'Below 90 °C must not fire');
    await tick(700, 90);
    assert.deepStrictEqual(events, ['kombi:Olej zohriaty ', 'hud:Olej zohriaty ']);
    engine = make(); // persisted last=true; no tick(0, ...) for the engine stop
    await tick(700, 75);
    assert.strictEqual(events.length, 2, 'Cold oil re-arms without firing');
    await tick(700, 89);
    assert.strictEqual(events.length, 2);
    await tick(700, 90);
    assert.strictEqual(events.length, 4, 'Crossing 90 °C after cold re-arm fires both targets');
    console.log('OSA BG targets, durations, no-blink, re-arm, public API and engine lifecycle passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
