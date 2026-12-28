'use strict';
const assert = require('assert');
const { forDde } = require('./dde-profiles');
const regen = require('./regen-state');
const b57 = forDde('0F1FE8'), b47 = forDde('0F2678');
const now = 100000;
const sample = (raw, at = now, validityMs = 15000) => ({ raw, at, validityMs });

assert.strictEqual(b57.engine, 'B57');
assert.strictEqual(b47.engine, 'B47');
assert.strictEqual(regen.enabled(b57), true);
assert.strictEqual(regen.enabled(b47), false);

// Initial active value without any previously observed low value is not ACTIVE.
let baseline = regen.baselineFor('0F1FE8');
baseline = regen.observeBaseline({ identity: '0F1FE8', profile: b57, reading: sample(0x02), now, baseline });
assert.strictEqual(baseline.modeSeenLow, false);
let result = regen.evaluate({ profile: b57, readings: { MODE: sample(0x02), REQUEST: sample(0) }, now, modeSeenLow: baseline.modeSeenLow });
assert.strictEqual(result.state, null);
assert.strictEqual(result.reason, 'active-not-armed');
assert.strictEqual(result.available, true);

// A valid low sample arms ACTIVE.
baseline = regen.observeBaseline({ identity: '0F1FE8', profile: b57, reading: sample(0), now, baseline });
assert.strictEqual(baseline.modeSeenLow, true);
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0x02), REQUEST: sample(4) }, now, modeSeenLow: baseline.modeSeenLow });
assert.strictEqual(result.state, 'active');

// Active followed by idle is idle; no completion state exists in detection.
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, 'idle');

// Reset the baseline when the engine identity changes.
let other = regen.observeBaseline({ identity: '0F2678', profile: b47, reading: sample(0), now, baseline });
assert.strictEqual(other.identity, '0F2678');
assert.strictEqual(other.modeSeenLow, false);
other = regen.observeBaseline({ identity: '0F1FE8', profile: b57, reading: sample(0), now, baseline: other });
assert.strictEqual(other.modeSeenLow, false);
other = regen.observeBaseline({ identity: '0F1FE8', profile: b57, reading: sample(0), now, baseline: other });
assert.strictEqual(other.modeSeenLow, true);

// Sentinels are rejected as invalid raw values.
assert.strictEqual(regen.validRaw(b57, 'MODE', 0xFFFFFFFF), false);
assert.strictEqual(regen.validRaw(b57, 'MODE', 0xFFFFFFFE), true);
assert.strictEqual(regen.validRaw(b57, 'REQUEST', 0xFF), false);
assert.strictEqual(regen.validRaw(b57, 'REQUEST', 0), true);
assert.strictEqual(regen.validRaw(b47, 'MODE', 0xFFFFFFFF), true, 'B47 validation unchanged');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0xFFFFFFFF), REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'invalid-mode');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(0xFF) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'invalid-request');

// Unknown 44BB values are UNKNOWN, never IDLE.
for (const raw of [1, 2, 3, 7, 254]) {
    result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(raw) }, now, modeSeenLow: true });
    assert.strictEqual(result.state, null, '44BB ' + raw + ' must be unknown');
    assert.strictEqual(result.available, true);
    assert.strictEqual(result.reason, 'unknown-request');
}
for (const raw of [4, 5, 6]) {
    result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(raw) }, now, modeSeenLow: true });
    assert.strictEqual(result.state, 'requested', '44BB ' + raw + ' is requested');
}
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, 'idle');

// Invalid, stale or missing samples cannot produce a state.
result = regen.evaluate({ profile: b57, readings: { REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'missing-mode');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(2, now - 20000), REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'stale-mode');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0), REQUEST: sample(0, now - 20000) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'stale-request');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'missing-request');
result = regen.evaluate({ profile: b57, readings: { MODE: sample(2), REQUEST: sample(0, now - 20000) }, now, modeSeenLow: true });
assert.strictEqual(result.state, 'active', 'fresh valid MODE alone may report active');

// B47 regeneration detection remains disabled.
result = regen.evaluate({ profile: b47, readings: { MODE: sample(2), REQUEST: sample(0) }, now, modeSeenLow: true });
assert.strictEqual(result.state, null);
assert.strictEqual(result.available, false);
assert.strictEqual(result.reason, 'disabled');
baseline = regen.observeBaseline({ identity: '0F2678', profile: b47, reading: sample(0), now, baseline: regen.baselineFor('0F2678') });
assert.strictEqual(baseline.modeSeenLow, false);

console.log('B57 regeneration detection safety tests passed');
