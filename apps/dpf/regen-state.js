'use strict';

// B57 regeneration detection safety. B47 regeneration stays disabled in its profile.
const MODE_SENTINEL = 0xFFFFFFFF;
const REQUEST_SENTINEL = 0xFF;
const ACTIVE_MASK = 0x02;
const REQUESTED_CODES = [4, 5, 6];

function enabled(profile) {
    return !!(profile && profile.engine === 'B57' && profile.regeneration === true);
}

function validRaw(profile, name, raw) {
    if (!enabled(profile)) return true;
    if (!Number.isInteger(raw)) return false;
    if (name === 'MODE') return raw >= 0 && raw <= MODE_SENTINEL && raw !== MODE_SENTINEL;
    if (name === 'REQUEST') return raw >= 0 && raw <= 0xFF && raw !== REQUEST_SENTINEL;
    return true;
}

function fresh(reading, now) {
    return !!(reading && Number.isFinite(reading.at) && Number.isFinite(reading.validityMs) &&
        reading.validityMs > 0 && now >= reading.at && now - reading.at <= reading.validityMs);
}

function baselineFor(identity) {
    return { identity: identity || null, modeSeenLow: false };
}

// Learn the low baseline per engine identity. Any identity change resets it.
function observeBaseline({ identity, profile, reading, now, baseline }) {
    if (!baseline || baseline.identity !== identity) return baselineFor(identity);
    const next = { identity: baseline.identity, modeSeenLow: baseline.modeSeenLow === true };
    if (!enabled(profile) || !reading || !fresh(reading, now)) return next;
    if (!validRaw(profile, 'MODE', reading.raw)) return next;
    if ((reading.raw & ACTIVE_MASK) === 0) next.modeSeenLow = true;
    return next;
}

function evaluate({ profile, readings, now, modeSeenLow }) {
    if (!enabled(profile)) return { state: null, available: false, reason: 'disabled' };
    const mode = readings && readings.MODE;
    if (!mode) return { state: null, available: false, reason: 'missing-mode' };
    if (!validRaw(profile, 'MODE', mode.raw)) return { state: null, available: false, reason: 'invalid-mode' };
    if (!fresh(mode, now)) return { state: null, available: false, reason: 'stale-mode' };
    if ((mode.raw & ACTIVE_MASK) !== 0) {
        return modeSeenLow === true
            ? { state: 'active', available: true, reason: 'active' }
            : { state: null, available: true, reason: 'active-not-armed' };
    }
    const request = readings && readings.REQUEST;
    if (!request) return { state: null, available: false, reason: 'missing-request' };
    if (!validRaw(profile, 'REQUEST', request.raw)) return { state: null, available: false, reason: 'invalid-request' };
    if (!fresh(request, now)) return { state: null, available: false, reason: 'stale-request' };
    if (request.raw === 0) return { state: 'idle', available: true, reason: 'idle' };
    if (REQUESTED_CODES.indexOf(request.raw) >= 0) return { state: 'requested', available: true, reason: 'requested' };
    return { state: null, available: true, reason: 'unknown-request' };
}

module.exports = {
    MODE_SENTINEL,
    REQUEST_SENTINEL,
    ACTIVE_MASK,
    REQUESTED_CODES,
    enabled,
    validRaw,
    fresh,
    baselineFor,
    observeBaseline,
    evaluate
};
