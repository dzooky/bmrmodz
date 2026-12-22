'use strict';

// Overview TEMP BEFORE DPF segmented gauge: 0–800 °C, 50 °C segments,
// labelled every 200 °C, same hot-ramp styling as the other Overview gauges.
const TEMP_MAX = 800;

function gauge(value, label) {
    return {
        label: label || 'TEMP BEFORE DPF',
        value,
        unit: '°C',
        decimals: 0,
        min: 0,
        max: TEMP_MAX,
        step: 50,
        ramp: 'hot',
        limit: TEMP_MAX,
        scale: { every: 200 }
    };
}

// Normalized 0..1 bar position used by the gauge; values above 800 clamp at the top.
function position(value) {
    if (typeof value !== 'number' || !isFinite(value)) return null;
    return Math.max(0, Math.min(value, TEMP_MAX)) / TEMP_MAX;
}

module.exports = { TEMP_MAX, gauge, position };
