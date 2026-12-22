'use strict';

// DPF notification settings shared by the foreground and background paths.
const DURATION_DEFAULT_SECONDS = 3;
const DURATION_SECONDS = [1, 2, 3, 4, 5];

function durationMs(value) {
    const seconds = Number(value);
    return (DURATION_SECONDS.indexOf(seconds) >= 0 ? seconds : DURATION_DEFAULT_SECONDS) * 1000;
}

function normalizeDurationMs(value) {
    const ms = Number(value);
    return Number.isInteger(ms) && ms >= 1000 && ms <= 5000 && ms % 1000 === 0
        ? ms : DURATION_DEFAULT_SECONDS * 1000;
}

function selectTargets(settings) {
    const s = settings || {};
    const targets = [];
    if (s.clusterAvailable === true && s.clusterEnabled === true) targets.push('kombi');
    if (s.hudAvailable === true && s.hudEnabled === true) targets.push('hud');
    return targets;
}

function normalizeTargets(value) {
    const values = Array.isArray(value) ? value : [value];
    const targets = [];
    if (values.indexOf('kombi') >= 0) targets.push('kombi');
    if (values.indexOf('hud') >= 0) targets.push('hud');
    return targets;
}

module.exports = {
    DURATION_DEFAULT_SECONDS,
    DURATION_SECONDS,
    durationMs,
    normalizeDurationMs,
    selectTargets,
    normalizeTargets
};
