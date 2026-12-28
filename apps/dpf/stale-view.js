'use strict';

// Stale value presentation helpers. Stale values stay visible with their normal
// gauge colours, are marked with the localized STALE indicator and are excluded
// from calculations, gauge scales, markers and state decisions.
const STATE_TEXT = {
    active: 'IN PROGRESS',
    requested: 'REQUESTED',
    idle: 'NOT NEEDED'
};
const STATE_COLOR = {
    active: 'ok',
    requested: 'warn',
    idle: 'dim'
};

function isStale(reading, now) {
    return !!(reading && Number.isFinite(reading.at) && Number.isFinite(reading.validityMs) &&
        now - reading.at > reading.validityMs);
}

function isFresh(reading, now) {
    return !!(reading && Number.isFinite(reading.at) && Number.isFinite(reading.validityMs) &&
        reading.validityMs > 0 && now >= reading.at && now - reading.at <= reading.validityMs);
}

function freshReadings(readings, now) {
    const result = {};
    if (!readings) return result;
    for (const key of Object.keys(readings)) {
        if (isFresh(readings[key], now)) result[key] = readings[key];
    }
    return result;
}

function regenStatusView(result, lastKnown) {
    if (result && result.state && STATE_TEXT[result.state]) {
        return { text: STATE_TEXT[result.state], color: STATE_COLOR[result.state], stale: false };
    }
    if (result && result.available === false && lastKnown && STATE_TEXT[lastKnown]) {
        return { text: STATE_TEXT[lastKnown], color: STATE_COLOR[lastKnown], stale: true };
    }
    return { text: 'UNKNOWN', color: 'warn', stale: false };
}

module.exports = {
    STATE_TEXT,
    STATE_COLOR,
    isStale,
    isFresh,
    freshReadings,
    regenStatusView
};
