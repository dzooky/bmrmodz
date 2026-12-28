'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const view = require('./stale-view');
const { forDde, km } = require('./dde-profiles');
const distanceRecord = require('./distance-record');

const now = 100000;
const reading = (value, at, validityMs = 10000, raw = value) => ({ raw, value, at, validityMs });

// Freshness comes from the sample timestamp, never from repeated UI reads.
assert.strictEqual(view.isFresh(reading(1, now - 10000), now), true);
assert.strictEqual(view.isFresh(reading(1, now - 10001), now), false);
assert.strictEqual(view.isStale(reading(1, now - 10001), now), true);
assert.strictEqual(view.isStale(reading(1, now - 10000), now), false);
assert.strictEqual(view.isStale(null, now), false);
for (let refresh = 0; refresh < 5; refresh++) {
    assert.strictEqual(view.isStale(reading(1, now - 5000), now), false,
        'UI refresh activity must not change freshness');
    assert.strictEqual(view.isStale(reading(1, now - 15000), now), true);
}

// A stale reading stays visible in the reading map but is excluded from fresh calculations.
const readings = {
    AVERAGE: reading(577000, now - 20000, 15000),
    SINCE: reading(250000, now - 1000, 15000),
    SOOT: reading(0, now - 5000, 1000)
};
const fresh = view.freshReadings(readings, now);
assert.deepStrictEqual(Object.keys(fresh), ['SINCE']);
assert.strictEqual(fresh.AVERAGE, undefined);
assert.strictEqual(fresh.SOOT, undefined);
assert.strictEqual(readings.AVERAGE.value, 577000, 'last known stale value remains visible');
assert.strictEqual(readings.SOOT.value, 0, 'last known stale value remains visible');
const b57 = forDde('0F1FE8');
const averageKm = fresh.AVERAGE ? km(fresh.AVERAGE, b57.averageFactor) : null;
const freshDistanceKm = fresh.SINCE ? km(fresh.SINCE, b57.distanceFactor) : null;
assert.strictEqual(averageKm, null, 'stale average must not enter markers');
assert.strictEqual(freshDistanceKm, 250);
const scaler = distanceRecord.create('/tmp/dpf-stale-view-test-unused', { warn() {} });
const scaled = scaler.scale(averageKm, freshDistanceKm);
assert.strictEqual(scaled, Math.ceil(250 * 1.1 / 50) * 50);

// Fresh data restores a fresh reading and removes the stale status flag.
const refreshed = Object.assign({}, readings, { AVERAGE: reading(577000, now - 1000, 15000) });
const freshAgain = view.freshReadings(refreshed, now);
assert.ok(freshAgain.AVERAGE);
assert.ok(freshAgain.SINCE);
assert.strictEqual(view.isStale(refreshed.AVERAGE, now), false);

// Status keeps the last known state with its original colour and a stale flag during gaps.
let result = { state: 'active', available: true };
let status = view.regenStatusView(result, 'active');
assert.deepStrictEqual(status, { text: 'IN PROGRESS', color: 'ok', stale: false });
result = { state: null, available: false, reason: 'stale-mode' };
status = view.regenStatusView(result, 'active');
assert.deepStrictEqual(status, { text: 'IN PROGRESS', color: 'ok', stale: true });
result = { state: null, available: true, reason: 'unknown-request' };
status = view.regenStatusView(result, 'active');
assert.deepStrictEqual(status, { text: 'UNKNOWN', color: 'warn', stale: false });
result = { state: null, available: false, reason: 'disabled' };
status = view.regenStatusView(result, null);
assert.deepStrictEqual(status, { text: 'UNKNOWN', color: 'warn', stale: false });
status = view.regenStatusView({ state: 'idle', available: true }, null);
assert.deepStrictEqual(status, { text: 'NOT NEEDED', color: 'dim', stale: false });

// Stale presentation must preserve chart colours (no inactive theme/muted gauge).
assert.strictEqual(typeof view.inactiveTheme, 'undefined');
assert.strictEqual(typeof view.mutedGauge, 'undefined');
const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.ok(!/inactiveTheme|mutedGauge/.test(mainSource));

console.log('Stale value presentation and exclusion tests passed');
