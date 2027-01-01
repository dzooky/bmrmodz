'use strict';
const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const originalLoad = Module._load;
let calls = [];
let responder = () => ({ ok: true, status: 'queued' });
Module._load = function(request, parent, isMain) {
    if (request === './kit/notification-tool') return {
        request: payload => {
            calls.push(payload);
            return Promise.resolve(responder(payload));
        }
    };
    if (request === './cluster-locales') return {
        warmupLabel: lang => lang === 'sk' ? 'Olej zohriaty' : 'Oil warmed up'
    };
    return originalLoad.apply(this, arguments);
};
let oil;
try {
    oil = require('./oil-notification');
} finally {
    Module._load = originalLoad;
}
const { createWarmupMessage, start, show } = oil;
const log = { info() {}, warn() {} };

const warmDefault = createWarmupMessage();
assert.strictEqual(warmDefault(70, 80, 0), null);
assert.strictEqual(warmDefault(79, 80, 100), null);
assert.strictEqual(warmDefault(80, 80, 200), 80);
assert.strictEqual(warmDefault(81, 80, 3200), null);
assert.strictEqual(warmDefault(81, 80, 5000), null);
assert.strictEqual(warmDefault(78, 80, 6000), null);
assert.strictEqual(warmDefault(80, 80, 8000), 80);
const warmFive = createWarmupMessage(5000);
assert.strictEqual(warmFive(90, 80, 1000), 80);
assert.strictEqual(warmFive(90, 80, 5999), null);
assert.strictEqual(warmFive(90, 80, 6000), null);
assert.strictEqual(warmFive(77, 80, 7000), null);
assert.strictEqual(warmFive(80, 80, 7500), 80);

async function flush() {
    await new Promise(resolve => setImmediate(resolve));
}

(async () => {
    calls = [];
    responder = () => ({ ok: true, status: 'queued' });
    assert.strictEqual(await show(log, 'sk', 80, 'preview', ['kombi', 'hud'], 4000), true);
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(calls.map(c => c.target), ['kombi', 'hud']);
    assert.ok(calls[0].id.endsWith('-kombi'));
    assert.ok(calls[1].id.endsWith('-hud'));
    assert.ok(calls[0].id !== calls[1].id, 'Unique IDs for Notification Tool deduplication');
    for (const call of calls) {
        assert.strictEqual(call.app, 'osa');
        assert.strictEqual(call.api, 1);
        assert.strictEqual(call.op, 'showText');
        assert.strictEqual(call.durationMs, 4000);
        assert.strictEqual(call.ttlMs, 15000);
        assert.strictEqual(call.segments[0].text, 'Olej zohriaty ');
        assert.strictEqual(call.segments[1].text, '80 °C');
        assert.deepStrictEqual(call.segments.map(s => s.blinkMs), [0, 0]);
    }

    for (const seconds of [1, 2, 3, 4, 5]) {
        calls = [];
        await show(log, 'en', 80, 'preview', ['kombi', 'hud'], seconds * 1000);
        assert.ok(calls.every(c => c.durationMs === seconds * 1000));
        assert.ok(calls.every(c => c.segments.every(s => s.blinkMs === 0)));
    }
    calls = [];
    await show(log, 'en', 80, 'preview', 'kombi');
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].durationMs, 3000, 'Default duration is 3 seconds');
    calls = [];
    await show(log, 'en', 80, 'preview', 'hud', 2000);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].target, 'hud');
    calls = [];
    assert.strictEqual(await show(log, 'en', 80, 'preview', [], 3000), false);
    assert.strictEqual(calls.length, 0);

    calls = [];
    responder = payload => payload.target === 'hud'
        ? { ok: false, code: 'HUD_UNAVAILABLE' } : { ok: true, status: 'queued' };
    assert.strictEqual(await show(log, 'en', 80, 'preview', 'hud', 2000), true);
    assert.deepStrictEqual(calls.map(c => c.target), ['hud', 'kombi']);
    assert.ok(calls[0].id.endsWith('-hud'));
    assert.ok(calls[1].id.endsWith('-kombi'));

    calls = [];
    responder = payload => payload.target === 'hud'
        ? { ok: false, code: 'HUD_UNAVAILABLE' } : { ok: true, status: 'queued' };
    assert.strictEqual(await show(log, 'en', 80, 'preview', ['kombi', 'hud'], 2000), false);
    assert.deepStrictEqual(calls.map(c => c.target), ['kombi', 'hud'],
        'HUD failure must not create a duplicate KOMBI fallback when KOMBI was already requested');

    calls = [];
    responder = () => ({ ok: true, status: 'disabled' });
    assert.strictEqual(await show(log, 'en', 80, 'preview', ['kombi', 'hud'], 2000), true,
        'Central Disabled is an accepted result, not a delivery failure');
    assert.deepStrictEqual(calls.map(c => c.target), ['kombi', 'hud']);

    calls = [];
    responder = () => ({ ok: true, status: 'queued' });
    const sample = { enabled: true, oil: 70, target: 80, display: ['kombi', 'hud'] };
    const previousInterval = global.setInterval;
    const previousNow = Date.now;
    let interval;
    let clock = 1000;
    Date.now = () => clock;
    global.setInterval = fn => { interval = fn; return { unref() {} }; };
    try {
        start(log, () => sample, () => 'sk', () => 2000);
        assert.strictEqual(calls.length, 0);
        sample.oil = 80;
        interval();
        await flush();
        assert.strictEqual(calls.length, 2, 'Automatic foreground threshold sends both targets');
        assert.deepStrictEqual(calls.map(c => c.target), ['kombi', 'hud']);
        assert.ok(calls.every(c => c.durationMs === 2000));
        assert.ok(calls.every(c => c.segments.every(s => s.blinkMs === 0)));
    } finally {
        Date.now = previousNow;
        global.setInterval = previousInterval;
    }

    const app = JSON.parse(fs.readFileSync(__dirname + '/app.json', 'utf8'));
    const main = fs.readFileSync(__dirname + '/main.js', 'utf8');
    assert.strictEqual(app.version, '0.2.86');
    assert.strictEqual(app.requires['bmrmodz-data-tool'], '0.1.81');
    assert.strictEqual(app.requires['bmrmodz-notification'], '0.3.6');
    assert.strictEqual(app.requires['bmrmodz-background-tool'], '0.3.26');
    assert(!main.includes("require('./kit/car')"));
    assert(!main.includes("require('./transmission')"));
    assert.strictEqual(Object.keys(app.signals).length, 1);
    assert(!app.settings.some(s => s.key === 'clusterLowerTest' || s.key === 'clusterPassiveTest'));
    assert(!main.includes('turboIconPreview'));
    assert(!main.includes('cluster-render'));
    assert(!main.includes('oilNotification.start('));
    assert(main.includes("oilNotification.show(log, getLanguage(), oilWarmTarget(), 'preview', targets, notificationDurationMs())"));
    assert(!main.includes("onAction('hudTest'"));
    assert(main.includes('notificationConfig.selectTargets({'));
    assert(main.includes('targets: notificationTargets()'));
    assert(main.includes('durationSeconds: notificationDurationSeconds()'));
    const testAction = app.settings.find(s => s.key === 'clusterBcTest');
    assert.strictEqual(testAction.type, 'action');
    assert.strictEqual(testAction.label, 'Show notification message');
    assert.strictEqual(testAction.actionLabel, 'Run');
    assert(main.includes("ctx.settings.onAction('clusterBcTest'"));
    assert(!main.includes("ctx.settings.get('clusterBcTest')"));
    assert(!main.includes("ctx.settings.set('clusterBcTest')"));
    console.log('OSA notifications: targets, unique IDs, durations, no-blink, HUD fallback and preview wiring passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
