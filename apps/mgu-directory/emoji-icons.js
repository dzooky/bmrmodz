'use strict';

// Colorful emoji-style icons for repository categories and labels.
//
// The MGU baked fonts contain no Unicode emoji glyphs (emoji code points fall
// back to '?'), so the icons are drawn with the supported Canvas primitives at
// the exact same small footprint as the previous vector label glyphs. The
// emoji characters are kept as metadata for tests and future font support.

const EMOJI = Object.freeze({
    labels: Object.freeze({
        app: '📱',
        root_tool: '🔧',
        changes_car: '🚗',
        internet: '🌐',
        car_tested: '✅',
        not_car_tested: '🚫',
        unknown_test: '❔',
        no_source: '📦'
    }),
    categories: Object.freeze({
        instrument_cluster_hud: '🖥️',
        driving_data_diagnostics: '📊',
        media_streaming: '🎵',
        games: '🎮',
        vehicle_functions: '🚗'
    })
});

function drawPhone(cv, cx, cy, u) {
    cv.roundRect(cx - 4.6 * u, cy - 7.4 * u, 9.2 * u, 14.8 * u, 2.2 * u, '#334155');
    cv.roundRect(cx - 3.5 * u, cy - 6.1 * u, 7 * u, 11.4 * u, 1.2 * u, '#38bdf8');
    cv.fillRect(cx - 2.6 * u, cy - 4.8 * u, 5.2 * u, 1.2 * u, '#bae6fd');
    cv.circle(cx, cy + 6.3 * u, 0.85 * u, '#e2e8f0');
}

function drawWrench(cv, cx, cy, u) {
    cv.line(cx - 5.2 * u, cy + 5.2 * u, cx + 2.6 * u, cy - 2.6 * u, 3 * u, '#94a3b8');
    cv.line(cx - 5.2 * u, cy + 5.2 * u, cx + 2.6 * u, cy - 2.6 * u, 1.3 * u, '#e2e8f0');
    cv.circle(cx + 3.6 * u, cy - 3.6 * u, 3.6 * u, '#cbd5e1');
    cv.circle(cx + 4.3 * u, cy - 4.3 * u, 1.55 * u, '#334155');
    cv.circle(cx - 5.5 * u, cy + 5.5 * u, 1.3 * u, '#f59e0b');
}

function drawCar(cv, cx, cy, u) {
    cv.roundRect(cx - 4.5 * u, cy - 4.9 * u, 9 * u, 5 * u, 1.7 * u, '#ef4444');
    cv.roundRect(cx - 3.3 * u, cy - 4.1 * u, 3.1 * u, 2.6 * u, 0.6 * u, '#7dd3fc');
    cv.roundRect(cx + 0.2 * u, cy - 4.1 * u, 3.1 * u, 2.6 * u, 0.6 * u, '#7dd3fc');
    cv.roundRect(cx - 6.6 * u, cy - 1.2 * u, 13.2 * u, 5.1 * u, 1.9 * u, '#dc2626');
    cv.fillRect(cx - 5.6 * u, cy - 0.8 * u, 11.2 * u, 0.9 * u, '#f87171');
    cv.circle(cx - 4.2 * u, cy + 3.9 * u, 1.95 * u, '#1f2937');
    cv.circle(cx + 4.2 * u, cy + 3.9 * u, 1.95 * u, '#1f2937');
    cv.circle(cx - 4.2 * u, cy + 3.9 * u, 0.8 * u, '#cbd5e1');
    cv.circle(cx + 4.2 * u, cy + 3.9 * u, 0.8 * u, '#cbd5e1');
    cv.circle(cx - 5.6 * u, cy + 0.6 * u, 0.7 * u, '#fde68a');
}

function drawGlobe(cv, cx, cy, u) {
    cv.circle(cx, cy, 6.8 * u, '#2563eb');
    cv.arc(cx, cy, 6.2 * u, 6.8 * u, 0, 360, '#93c5fd');
    cv.roundRect(cx - 4.3 * u, cy - 4.6 * u, 3.6 * u, 2.8 * u, 1.2 * u, '#22c55e');
    cv.roundRect(cx + 0.4 * u, cy - 1.7 * u, 4.1 * u, 3 * u, 1.3 * u, '#22c55e');
    cv.roundRect(cx - 3.4 * u, cy + 1.7 * u, 3 * u, 2.3 * u, 1 * u, '#16a34a');
    cv.line(cx - 6.2 * u, cy, cx + 6.2 * u, cy, 0.65 * u, '#bfdbfe');
    cv.line(cx, cy - 6.2 * u, cx, cy + 6.2 * u, 0.65 * u, '#bfdbfe');
}

function drawCheckBadge(cv, cx, cy, u) {
    cv.roundRect(cx - 6.5 * u, cy - 6.5 * u, 13 * u, 13 * u, 2.8 * u, '#22c55e');
    cv.polyline([[cx - 3.8 * u, cy + 0.2 * u], [cx - 0.9 * u, cy + 3.1 * u], [cx + 4.2 * u, cy - 3.1 * u]],
        2.1 * u, '#ffffff');
}

function drawProhibited(cv, cx, cy, u) {
    cv.arc(cx, cy, 4.6 * u, 6.7 * u, 0, 360, '#dc2626');
    cv.line(cx - 4.4 * u, cy + 4.4 * u, cx + 4.4 * u, cy - 4.4 * u, 1.9 * u, '#dc2626');
}

function drawQuestion(cv, cx, cy, u) {
    cv.circle(cx, cy, 6.6 * u, '#f59e0b');
    cv.text('?', cx, cy + 3.1 * u, 9.4 * u, '#ffffff', { align: 'center', font: 'bold', literal: true });
}

function drawBox(cv, cx, cy, u) {
    cv.roundRect(cx - 6.2 * u, cy - 2.9 * u, 12.4 * u, 8.8 * u, 1.2 * u, '#d97706');
    cv.roundRect(cx - 6.7 * u, cy - 5.2 * u, 13.4 * u, 3.4 * u, 1 * u, '#f0b35c');
    cv.fillRect(cx - 0.9 * u, cy - 5 * u, 1.8 * u, 2.9 * u, '#fde68a');
    cv.fillRect(cx - 1.5 * u, cy - 0.5 * u, 3 * u, 1.5 * u, '#fef3c7');
    cv.line(cx, cy + 1 * u, cx, cy + 5.2 * u, 0.7 * u, '#92400e');
}

function drawMonitor(cv, cx, cy, u) {
    cv.roundRect(cx - 6.9 * u, cy - 6.4 * u, 13.8 * u, 9.4 * u, 1.8 * u, '#334155');
    cv.roundRect(cx - 5.4 * u, cy - 5 * u, 10.8 * u, 6.6 * u, 0.9 * u, '#38bdf8');
    cv.fillRect(cx - 5.4 * u, cy - 0.5 * u, 10.8 * u, 2.1 * u, '#0ea5e9');
    cv.fillRect(cx - 1.7 * u, cy + 3 * u, 3.4 * u, 1.5 * u, '#94a3b8');
    cv.roundRect(cx - 4.3 * u, cy + 4.3 * u, 8.6 * u, 1.5 * u, 0.75 * u, '#64748b');
}

function drawChart(cv, cx, cy, u) {
    cv.roundRect(cx - 6.5 * u, cy - 6.5 * u, 13 * u, 13 * u, 2.3 * u, '#e2e8f0');
    cv.fillRect(cx - 4.3 * u, cy + 0.8 * u, 2.3 * u, 4.2 * u, '#ef4444');
    cv.fillRect(cx - 0.95 * u, cy - 2.1 * u, 2.3 * u, 7.1 * u, '#22c55e');
    cv.fillRect(cx + 2.4 * u, cy - 4.6 * u, 2.3 * u, 9.6 * u, '#3b82f6');
}

function drawMusic(cv, cx, cy, u) {
    cv.circle(cx - 3.3 * u, cy + 3.8 * u, 2.5 * u, '#ec4899');
    cv.circle(cx + 3.5 * u, cy + 1.7 * u, 2.5 * u, '#a855f7');
    cv.line(cx - 1.6 * u, cy + 3.3 * u, cx - 1.6 * u, cy - 4.8 * u, 1.5 * u, '#f472b6');
    cv.line(cx + 5 * u, cy + 1.2 * u, cx + 5 * u, cy - 5.7 * u, 1.5 * u, '#c084fc');
    cv.quad([[cx - 1.6 * u, cy - 5.4 * u], [cx + 5 * u, cy - 6.7 * u],
        [cx + 5 * u, cy - 4.7 * u], [cx - 1.6 * u, cy - 3.4 * u]], '#f9a8d4');
}

function drawGamepad(cv, cx, cy, u) {
    cv.roundRect(cx - 7 * u, cy - 3.2 * u, 14 * u, 6.4 * u, 3 * u, '#64748b');
    cv.circle(cx - 5.4 * u, cy + 1.4 * u, 2.2 * u, '#64748b');
    cv.circle(cx + 5.4 * u, cy + 1.4 * u, 2.2 * u, '#64748b');
    cv.fillRect(cx - 4.3 * u, cy - 1.8 * u, 1.1 * u, 3.6 * u, '#f8fafc');
    cv.fillRect(cx - 5.6 * u, cy - 0.55 * u, 3.7 * u, 1.1 * u, '#f8fafc');
    cv.circle(cx + 3.1 * u, cy - 1.4 * u, 0.95 * u, '#f87171');
    cv.circle(cx + 4.8 * u, cy + 0.2 * u, 0.95 * u, '#fbbf24');
    cv.circle(cx + 3.1 * u, cy + 1.8 * u, 0.95 * u, '#4ade80');
    cv.circle(cx + 1.4 * u, cy + 0.2 * u, 0.95 * u, '#60a5fa');
}

function drawLabel(cv, id, cx, cy, size) {
    const u = size / 16;
    if (id === 'app') return drawPhone(cv, cx, cy, u);
    if (id === 'root_tool') return drawWrench(cv, cx, cy, u);
    if (id === 'changes_car') return drawCar(cv, cx, cy, u);
    if (id === 'internet') return drawGlobe(cv, cx, cy, u);
    if (id === 'car_tested') return drawCheckBadge(cv, cx, cy, u);
    if (id === 'not_car_tested') return drawProhibited(cv, cx, cy, u);
    if (id === 'unknown_test') return drawQuestion(cv, cx, cy, u);
    if (id === 'no_source') return drawBox(cv, cx, cy, u);
    cv.circle(cx, cy, 5.5 * u, '#3d9cff');
}

function drawCategory(cv, id, cx, cy, size) {
    const u = size / 16;
    if (id === 'instrument_cluster_hud') return drawMonitor(cv, cx, cy, u);
    if (id === 'driving_data_diagnostics') return drawChart(cv, cx, cy, u);
    if (id === 'media_streaming') return drawMusic(cv, cx, cy, u);
    if (id === 'games') return drawGamepad(cv, cx, cy, u);
    if (id === 'vehicle_functions') return drawCar(cv, cx, cy, u);
    cv.circle(cx, cy, 5.5 * u, '#3d9cff');
}

module.exports = {
    EMOJI: EMOJI,
    LABEL_EMOJI: EMOJI.labels,
    CATEGORY_EMOJI: EMOJI.categories,
    drawLabel: drawLabel,
    drawCategory: drawCategory
};
