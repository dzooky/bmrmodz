'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { create, desired, desiredResult } = require('./background-registration');
const { Engine } = require('../../tools/background-tool/engine');
const { createStore } = require('../../tools/background-tool/store');

function input(overrides) {
    return Object.assign({
        enabled: true,
        equipment: true,
        engine: 'B57',
        targets: ['kombi'],
        durationSeconds: '3',
        translate: x => x
    }, overrides || {});
}

const MODE = 'dpf.b57.mode', REQUEST = 'dpf.b57.request';
const COUNT = 'dpf.b57.regen_count', TEMP = 'dpf.b57.temp';
const RESULT_KEY = 'dpf:regen-result', PRIMARY_KEY = 'dpf:regen';
const WAIT_MS = 120000;
const scenario = input();
const primary = desired(scenario).rule;
const resultRule = desiredResult(scenario).rule;

function samples(now, values) {
    const at = values.at === undefined ? now : values.at;
    const sample = (field, value, valid, sampledAt) => ({
        valid: valid !== false && value !== undefined,
        value: value === undefined ? null : value,
        sampledAt: value === undefined || valid === false ? NaN : sampledAt
    });
    const out = {
        [MODE]: sample('mode', values.mode, values.modeValid, values.modeAt === undefined ? at : values.modeAt),
        [REQUEST]: sample('request', values.request, values.requestValid,
            values.requestAt === undefined ? at : values.requestAt),
        [COUNT]: sample('count', values.count, values.countValid, values.countAt === undefined ? at : values.countAt)
    };
    if (values.temp === undefined || values.tempValid === false) {
        out[TEMP] = { valid: false, value: null, sampledAt: NaN };
    } else {
        out[TEMP] = sample('temp', values.temp, true, values.tempAt === undefined ? at : values.tempAt);
    }
    return out;
}

function makeHarness() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpf-result-'));
    const file = path.join(dir, 'rules.json');
    const store = createStore(file);
    const events = [];
    let engine;
    function attach(loaded) {
        engine = new Engine(store.save, async (action, key) => {
            events.push({
                key,
                target: action.name,
                text: action.payload.segments.map(segment => segment.text).join('')
            });
        });
        if (loaded) engine.rules = store.load();
        else {
            engine.register(primary);
            engine.register(resultRule);
        }
    }
    attach(false);
    async function tick(now, values) {
        await engine.tick(samples(now, values), now);
    }
    async function restart() { attach(true); }
    function resultEvents() {
        return events.filter(event => event.key === RESULT_KEY).map(event => event.target + ':' + event.text);
    }
    function primaryEvents() {
        return events.filter(event => event.key === PRIMARY_KEY)
            .map(event => event.target + ':' + event.text.replace('DPF Regeneration: ', ''));
    }
    function cleanup() {
        if (fs.existsSync(file)) fs.unlinkSync(file);
        if (fs.existsSync(dir)) fs.rmdirSync(dir);
    }
    function row() { return store.load().get(RESULT_KEY); }
    return { file, store, events, tick, restart, resultEvents, primaryEvents, row, cleanup };
}

async function activeAt(h, start, count) {
    await h.tick(start, { mode: 0, request: 0, count, temp: 200 });
    await h.tick(start + 1000, { mode: 0, request: 4, count, temp: 215 });
    await h.tick(start + 2000, { mode: 2, request: 4, count, temp: 250 });
    await h.tick(start + 3000, { mode: 2, request: 4, count, temp: 310 });
}

async function pendingAt(h, start, count) {
    await h.tick(start, { mode: 0, request: 0, count, temp: 180 });
    return start;
}

(async () => {
    // 1. New valid sample after IDLE with baseline + 1 -> SUCCESS (before the 120 s wait).
    const success = makeHarness();
    try {
        await activeAt(success, 10000, 16);
        assert.deepStrictEqual(success.primaryEvents(), ['kombi:Requested', 'kombi:Started']);
        assert.deepStrictEqual(success.row().captures, { regenCount: 16, tempStart: 250, tempPeak: 310 });
        const pendingAtTime = await pendingAt(success, 14000, 16);
        assert.strictEqual(success.row().stateId, 'pending');
        assert.strictEqual(success.row().stateEnteredAt, pendingAtTime, 'pending entry keeps the IDLE sample timestamp');
        assert.deepStrictEqual(success.row().captures.regenCount, 16, 'baseline survives into pending');
        assert.deepStrictEqual(success.resultEvents(), [], 'entering pending sends no result');
        await success.tick(15000, { mode: 0, request: 0, count: 17, temp: 190 });
        assert.deepStrictEqual(success.resultEvents(), ['kombi:Regeneration completed successfully']);
        assert.strictEqual(success.row().stateId, 'completed');
        assert.strictEqual(success.row().captures.tempEnd, 190);
        assert.strictEqual(success.primaryEvents().length, 2, 'SUCCESS does not duplicate REQUESTED/STARTED');
    } finally { success.cleanup(); }

    // 2. New post-IDLE sample unchanged before 120 s -> PENDING, no INTERRUPTED.
    const waiting = makeHarness();
    try {
        await activeAt(waiting, 10000, 16);
        await pendingAt(waiting, 14000, 16);
        await waiting.tick(16000, { mode: 0, request: 0, count: 16, temp: 195 });
        assert.deepStrictEqual(waiting.resultEvents(), []);
        assert.strictEqual(waiting.row().stateId, 'pending');
        await waiting.tick(14000 + WAIT_MS - 1, { mode: 0, request: 0, count: 16, temp: 195, countAt: 16000 });
        assert.deepStrictEqual(waiting.resultEvents(), [], '119 999 ms is still pending');
        assert.strictEqual(waiting.row().stateId, 'pending');
    } finally { waiting.cleanup(); }

    // 3. Post-IDLE unchanged sample after >= 120 s -> INTERRUPTED once.
    const interrupted = makeHarness();
    try {
        await activeAt(interrupted, 10000, 16);
        await pendingAt(interrupted, 14000, 16);
        await interrupted.tick(16000, { mode: 0, request: 0, count: 16, temp: 195 });
        await interrupted.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 16, temp: 195, countAt: 16000 });
        assert.deepStrictEqual(interrupted.resultEvents(), ['kombi:Regeneration interrupted']);
        assert.strictEqual(interrupted.row().stateId, 'interrupted');
        await interrupted.tick(160000, { mode: 0, request: 0, count: 16, temp: 195, countAt: 16000 });
        assert.strictEqual(interrupted.resultEvents().length, 1, 'INTERRUPTED is sent only once');
    } finally { interrupted.cleanup(); }

    // 4. Cached 44B8 sample from before IDLE never decides success or interruption.
    const cached = makeHarness();
    try {
        await activeAt(cached, 10000, 16);
        // mode/request confirm IDLE at 14000; count was sampled at 13000 (before IDLE), value 17.
        await cached.tick(14000, { mode: 0, request: 0, count: 17, countAt: 13000, temp: 180 });
        assert.strictEqual(cached.row().stateId, 'pending');
        assert.strictEqual(cached.row().stateEnteredAt, 14000);
        assert.deepStrictEqual(cached.resultEvents(), [], 'pre-IDLE cached sample cannot produce a result');
        await cached.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 17, countAt: 13000, temp: 180 });
        assert.deepStrictEqual(cached.resultEvents(), [], 'pre-IDLE cached sample stays non-decisive after 120 s');
        assert.strictEqual(cached.row().stateId, 'pending');
    } finally { cached.cleanup(); }

    // 5. After 120 s with no usable new sample -> still PENDING.
    const noNewSample = makeHarness();
    try {
        await activeAt(noNewSample, 10000, 16);
        // Same 44B8 sample timestamp as the IDLE samples: not strictly after pending entry.
        await noNewSample.tick(14000, { mode: 0, request: 0, count: 16, countAt: 14000, temp: 195 });
        await noNewSample.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 16, countAt: 14000, temp: 195 });
        assert.deepStrictEqual(noNewSample.resultEvents(), []);
        assert.strictEqual(noNewSample.row().stateId, 'pending');
    } finally { noNewSample.cleanup(); }

    // 6. Sentinel 0xFFFF never produces a result, either as end sample or baseline.
    const sentinel = makeHarness();
    try {
        await activeAt(sentinel, 10000, 16);
        await pendingAt(sentinel, 14000, 16);
        await sentinel.tick(16000, { mode: 0, request: 0, count: 0xFFFF, temp: 195 });
        await sentinel.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 0xFFFF, countAt: 16000, temp: 195 });
        assert.deepStrictEqual(sentinel.resultEvents(), []);
        assert.strictEqual(sentinel.row().stateId, 'pending');
    } finally { sentinel.cleanup(); }
    const sentinelBaseline = makeHarness();
    try {
        await sentinelBaseline.tick(10000, { mode: 0, request: 0, count: 16, temp: 200 });
        await sentinelBaseline.tick(11000, { mode: 2, request: 4, count: 0xFFFF, temp: 250 });
        assert.strictEqual(sentinelBaseline.row().captures, undefined, '0xFFFF cannot be captured as baseline');
        await sentinelBaseline.tick(12000, { mode: 0, request: 0, count: 17, temp: 200 });
        assert.deepStrictEqual(sentinelBaseline.resultEvents(), []);
    } finally { sentinelBaseline.cleanup(); }

    // 7. Counter decrease/reset -> no result, remains pending.
    const reset = makeHarness();
    try {
        await activeAt(reset, 10000, 16);
        await pendingAt(reset, 14000, 16);
        await reset.tick(16000, { mode: 0, request: 0, count: 15, temp: 195 });
        await reset.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 15, countAt: 16000, temp: 195 });
        assert.deepStrictEqual(reset.resultEvents(), []);
        assert.strictEqual(reset.row().stateId, 'pending');
    } finally { reset.cleanup(); }

    // 8. Counter jump by more than one -> no result, remains pending.
    const jump = makeHarness();
    try {
        await activeAt(jump, 10000, 16);
        await pendingAt(jump, 14000, 16);
        await jump.tick(16000, { mode: 0, request: 0, count: 18, temp: 195 });
        await jump.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 18, countAt: 16000, temp: 195 });
        assert.deepStrictEqual(jump.resultEvents(), []);
        assert.strictEqual(jump.row().stateId, 'pending');
    } finally { jump.cleanup(); }

    // 9. Communication loss during pending: no false result and pending context survives.
    const loss = makeHarness();
    try {
        await activeAt(loss, 10000, 16);
        await pendingAt(loss, 14000, 16);
        await loss.tick(15000, { mode: 0, request: 0, count: 17, temp: 195, modeValid: false });
        assert.deepStrictEqual(loss.resultEvents(), []);
        assert.strictEqual(loss.row().stateId, 'pending');
        assert.strictEqual(loss.row().captures.regenCount, 16);
        // Valid sample after the gap is not treated as a fresh IDLE transition; result still waits.
        await loss.tick(16000, { mode: 0, request: 0, count: 17, temp: 195 });
        assert.deepStrictEqual(loss.resultEvents(), [], 'resync does not emit delayed result on first valid tick');
        assert.strictEqual(loss.row().stateId, 'pending');
        assert.strictEqual(loss.row().stateEnteredAt, 14000, 'pending entry time preserved across gap');
        await loss.tick(17000, { mode: 0, request: 0, count: 17, temp: 195, countAt: 16000 });
        assert.deepStrictEqual(loss.resultEvents(), ['kombi:Regeneration completed successfully']);
    } finally { loss.cleanup(); }

    // 10. Background Tool restart during pending: persisted state, baseline and entry time survive.
    const restart = makeHarness();
    try {
        await activeAt(restart, 10000, 16);
        await pendingAt(restart, 14000, 16);
        await restart.restart();
        assert.strictEqual(restart.row().stateId, 'pending');
        assert.strictEqual(restart.row().stateEnteredAt, 14000);
        assert.strictEqual(restart.row().captures.regenCount, 16);
        await restart.tick(16000, { mode: 0, request: 0, count: 16, temp: 195 });
        assert.deepStrictEqual(restart.resultEvents(), []);
        assert.strictEqual(restart.row().stateId, 'pending');
        assert.strictEqual(restart.row().stateEnteredAt, 14000, 'restart preserves pending entry time');
        await restart.tick(14000 + WAIT_MS, { mode: 0, request: 0, count: 16, temp: 195, countAt: 16000 });
        assert.deepStrictEqual(restart.resultEvents(), ['kombi:Regeneration interrupted']);
        await restart.restart();
        await restart.tick(160000, { mode: 0, request: 0, count: 16, temp: 195, countAt: 16000 });
        assert.strictEqual(restart.resultEvents().length, 1, 'restart after result does not duplicate it');
    } finally { restart.cleanup(); }
    const restartSuccess = makeHarness();
    try {
        await activeAt(restartSuccess, 10000, 16);
        await pendingAt(restartSuccess, 14000, 16);
        await restartSuccess.restart();
        await restartSuccess.tick(16000, { mode: 0, request: 0, count: 17, temp: 195 });
        assert.deepStrictEqual(restartSuccess.resultEvents(), [], 'first resynced tick keeps pending');
        await restartSuccess.tick(17000, { mode: 0, request: 0, count: 17, temp: 195, countAt: 16000 });
        assert.deepStrictEqual(restartSuccess.resultEvents(), ['kombi:Regeneration completed successfully']);
    } finally { restartSuccess.cleanup(); }

    // 11. Repeated ticks without duplicate notifications and cached pre-IDLE sample ignored.
    const duplicate = makeHarness();
    try {
        await activeAt(duplicate, 10000, 16);
        await pendingAt(duplicate, 14000, 16);
        await duplicate.tick(15000, { mode: 0, request: 0, count: 17, temp: 190 });
        assert.deepStrictEqual(duplicate.resultEvents(), ['kombi:Regeneration completed successfully']);
        await duplicate.tick(16000, { mode: 0, request: 0, count: 17, temp: 190, countAt: 15000 });
        await duplicate.tick(17000, { mode: 0, request: 0, count: 17, temp: 190, countAt: 15000 });
        assert.strictEqual(duplicate.resultEvents().length, 1);
    } finally { duplicate.cleanup(); }

    // 12. A new regeneration cycle after a previous result works with a fresh baseline.
    const nextCycle = makeHarness();
    try {
        await activeAt(nextCycle, 10000, 16);
        await pendingAt(nextCycle, 14000, 16);
        await nextCycle.tick(15000, { mode: 0, request: 0, count: 17, temp: 190 });
        assert.deepStrictEqual(nextCycle.resultEvents(), ['kombi:Regeneration completed successfully']);
        await activeAt(nextCycle, 20000, 17);
        assert.strictEqual(nextCycle.row().captures.regenCount, 17, 'new active cycle captures a new baseline');
        await pendingAt(nextCycle, 24000, 17);
        await nextCycle.tick(25000, { mode: 0, request: 0, count: 17, temp: 190, countAt: 25000 });
        await nextCycle.tick(24000 + WAIT_MS, { mode: 0, request: 0, count: 17, temp: 190, countAt: 25000 });
        assert.deepStrictEqual(nextCycle.resultEvents(), [
            'kombi:Regeneration completed successfully',
            'kombi:Regeneration interrupted'
        ]);
    } finally { nextCycle.cleanup(); }

    // 13. Existing REQUESTED/STARTED behavior is unchanged in the primary rule.
    const primaryCheck = makeHarness();
    try {
        await activeAt(primaryCheck, 10000, 16);
        assert.deepStrictEqual(primaryCheck.primaryEvents(), ['kombi:Requested', 'kombi:Started']);
        await pendingAt(primaryCheck, 14000, 16);
        assert.deepStrictEqual(primaryCheck.primaryEvents(), ['kombi:Requested', 'kombi:Started']);
    } finally { primaryCheck.cleanup(); }

    // 14. B47 remains without automatic regeneration detection.
    assert.deepStrictEqual(desiredResult(input({ engine: 'B47' })), {
        api: 1, op: 'unregister', appId: 'dpf', ruleId: 'regen-result'
    });
    assert.strictEqual(desiredResult(input({ engine: null })), null);

    // Active seen without a previously observed low state never captures a baseline or emits a result.
    const noLow = makeHarness();
    try {
        await noLow.tick(10000, { mode: 2, request: 4, count: 16, temp: 250 });
        assert.strictEqual(noLow.row().captures, undefined, 'active without prior low has no baseline');
        await noLow.tick(11000, { mode: 0, request: 0, count: 17, temp: 200 });
        assert.deepStrictEqual(noLow.resultEvents(), []);
    } finally { noLow.cleanup(); }

    // Optional 44EF absence does not block pending result.
    const noTemp = makeHarness();
    try {
        await noTemp.tick(10000, { mode: 0, request: 0, count: 16, temp: undefined });
        await noTemp.tick(11000, { mode: 0, request: 4, count: 16, temp: undefined });
        await noTemp.tick(12000, { mode: 2, request: 4, count: 16, temp: undefined });
        assert.deepStrictEqual(noTemp.row().captures, { regenCount: 16 });
        await noTemp.tick(14000, { mode: 0, request: 0, count: 16, temp: undefined });
        assert.strictEqual(noTemp.row().stateId, 'pending');
        assert.strictEqual(noTemp.row().captures.tempStart, undefined);
        assert.strictEqual(noTemp.row().captures.tempPeak, undefined);
        await noTemp.tick(15000, { mode: 0, request: 0, count: 17, temp: undefined });
        assert.deepStrictEqual(noTemp.resultEvents(), ['kombi:Regeneration completed successfully']);
        assert.strictEqual(noTemp.row().captures.tempEnd, undefined);
    } finally { noTemp.cleanup(); }

    // Closed DPF app: rules registered once, then evaluated solely by Background Tool.
    const closedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dpf-closed-'));
    const closedFile = path.join(closedDir, 'rules.json');
    const closedStore = createStore(closedFile);
    const closedEvents = [];
    const sent = [];
    const appSettings = input({ targets: ['kombi', 'hud'] });
    const registration = create({ info() {}, warn() {} }, () => appSettings, async message => {
        sent.push(message);
        return { ok: true };
    });
    try {
        await registration.sync();
        assert.deepStrictEqual(sent.map(message => message.rule.ruleId), ['regen', 'regen-result']);
        let closedEngine = new Engine(closedStore.save, async (action, key) => closedEvents.push({
            key, target: action.name, text: action.payload.segments.map(s => s.text).join('')
        }));
        sent.forEach(message => closedEngine.register(message.rule));
        const tick = async (now, values) => closedEngine.tick(samples(now, values), now);
        await tick(10000, { mode: 0, request: 0, count: 20, temp: 200 });
        await tick(11000, { mode: 2, request: 4, count: 20, temp: 250 });
        await tick(14000, { mode: 0, request: 0, count: 20, temp: 180 });
        await tick(15000, { mode: 0, request: 0, count: 21, temp: 180 });
        assert.deepStrictEqual(closedEvents.filter(e => e.key === RESULT_KEY).map(e => e.target + ':' + e.text), [
            'kombi:Regeneration completed successfully',
            'hud:Regeneration completed successfully'
        ]);
        closedEngine = new Engine(closedStore.save, async (action, key) => closedEvents.push({
            key, target: action.name, text: action.payload.segments.map(s => s.text).join('')
        }));
        closedEngine.rules = closedStore.load();
        await closedEngine.tick(samples(16000, { mode: 0, request: 0, count: 21, temp: 180 }), 16000);
        await closedEngine.tick(samples(17000, { mode: 0, request: 0, count: 21, temp: 180 }), 17000);
        assert.strictEqual(closedEvents.filter(e => e.key === RESULT_KEY).length, 2,
            'closed-app result remains single and is not replayed after restart');
    } finally {
        if (fs.existsSync(closedFile)) fs.unlinkSync(closedFile);
        if (fs.existsSync(closedDir)) fs.rmdirSync(closedDir);
    }

    console.log('DPF regeneration pending result cycle, timing, safety, persistence and closed-app tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
