'use strict';
const assert = require('assert');
const Module = require('module');
const originalLoad = Module._load;
let calls = [];
let replies = [];
Module._load = function(request, parent, isMain) {
    if (request === './kit/notification-tool') return {
        request: payload => {
            calls.push(payload);
            return Promise.resolve(replies.length ? replies.shift() : { ok: true, status: 'queued' });
        }
    };
    if (request === './kit/i18n') return { t: x => x };
    return originalLoad.apply(this, arguments);
};
let regen;
try {
    regen = require('./regen-message');
} finally {
    Module._load = originalLoad;
}
const { createIndicator, testMessage, start } = regen;
const expected = ['Requested', 'Started', 'In Progress', 'Finished'];

for (const durationMs of [1000, 2000, 3000, 4000, 5000]) {
    for (let i = 0; i < expected.length; i++) {
        const base = i * durationMs;
        for (const elapsed of [base, base + Math.floor(durationMs / 2), base + durationMs - 1]) {
            const message = testMessage(elapsed, durationMs);
            assert.ok(message);
            assert.strictEqual(message.text, expected[i]);
            assert.ok(!('blinkMs' in message), 'No blinking metadata');
            assert.ok(!('durationMs' in message), 'No fixed duration in the message');
        }
    }
    assert.strictEqual(testMessage(4 * durationMs, durationMs), null);
}
assert.strictEqual(testMessage(0).text, 'Requested');
assert.strictEqual(testMessage(2999).text, 'Requested');
assert.strictEqual(testMessage(3000).text, 'Started');

const indicator = createIndicator(1000);
assert.strictEqual(indicator('requested', 0).text, 'Requested');
assert.strictEqual(indicator('requested', 999).text, 'Requested');
assert.strictEqual(indicator('requested', 1000), null);
assert.strictEqual(indicator('active', 2000).text, 'Started');
assert.strictEqual(indicator('active', 2999).text, 'Started');
assert.strictEqual(indicator('active', 3000).text, 'In Progress');
assert.strictEqual(indicator('active', 3999).text, 'In Progress');
assert.strictEqual(indicator('active', 4000), null);
assert.strictEqual(indicator('active', 62000), null, 'No periodic In Progress repetition');
assert.strictEqual(indicator('idle', 62000).text, 'Finished');
assert.strictEqual(indicator('idle', 62999).text, 'Finished');
assert.strictEqual(indicator('idle', 63000), null);

const log = { info() {}, warn() {} };
async function flush() {
    await new Promise(resolve => setImmediate(resolve));
}
async function scenario(options) {
    const previousNow = Date.now;
    const previousInterval = global.setInterval;
    const previousTimeout = global.setTimeout;
    const previousCalls = calls;
    const previousReplies = replies;
    const clock = 100000;
    calls = [];
    replies = (options.responses || []).slice();
    Date.now = () => clock;
    global.setInterval = () => ({ unref() {} });
    global.setTimeout = fn => { queueMicrotask(fn); return { unref() {} }; };
    try {
        start(log, () => options.message, () => options.targets, () => options.durationMs);
        await flush();
        return calls.slice();
    } finally {
        Date.now = previousNow;
        global.setInterval = previousInterval;
        global.setTimeout = previousTimeout;
        calls = previousCalls;
        replies = previousReplies;
    }
}

(async () => {
    const message = { text: 'Requested', colour: '#ffd700' };
    for (const seconds of [1, 2, 3, 4, 5]) {
        const sent = await scenario({ message, targets: ['kombi', 'hud'], durationMs: seconds * 1000 });
        assert.strictEqual(sent.length, 2);
        assert.deepStrictEqual(sent.map(call => call.target), ['kombi', 'hud']);
        assert.ok(sent.every(call => call.durationMs === seconds * 1000));
        assert.ok(sent.every(call => call.segments.every(segment => segment.blinkMs === 0)));
        assert.ok(sent[0].id !== sent[1].id, 'IDs must differ for Notification Tool deduplication');
        assert.ok(sent[0].id.endsWith('-kombi'));
        assert.ok(sent[1].id.endsWith('-hud'));
    }
    const defaultDuration = await scenario({ message, targets: ['kombi'], durationMs: undefined });
    assert.strictEqual(defaultDuration[0].durationMs, 3000);
    assert.strictEqual((await scenario({ message, targets: ['kombi'], durationMs: 3000 })).length, 1);
    assert.strictEqual((await scenario({ message, targets: ['hud'], durationMs: 3000 })).length, 1);
    assert.strictEqual((await scenario({ message, targets: [], durationMs: 3000 })).length, 0);

    const fallback = await scenario({
        message, targets: ['hud'], durationMs: 2000,
        responses: [{ ok: false, code: 'HUD_UNAVAILABLE' }, { ok: true, status: 'queued' }]
    });
    assert.deepStrictEqual(fallback.map(call => call.target), ['hud', 'kombi']);
    assert.ok(fallback[0].id.endsWith('-hud'));
    assert.ok(fallback[1].id.endsWith('-kombi'));

    const bothUnavailable = await scenario({
        message, targets: ['kombi', 'hud'], durationMs: 2000,
        responses: [{ ok: true, status: 'queued' }, { ok: false, code: 'HUD_UNAVAILABLE' }]
    });
    assert.deepStrictEqual(bothUnavailable.map(call => call.target), ['kombi', 'hud'],
        'No duplicate KOMBI fallback when KOMBI was already sent');

    console.log('DPF regen message targets, unique IDs, durations, no-blink and HUD fallback passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
