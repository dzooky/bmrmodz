'use strict';

const COLLECTED_KEYS = Object.freeze([
    'Installed/enabled repository statistics where applicable',
    'Application installation state',
    'Application launch counts',
    'Application usage across MGU activation cycles'
]);
const NOT_COLLECTED_KEYS = Object.freeze([
    'VIN, name or email',
    'GPS or routes',
    'Diagnostic data'
]);

function fitText(cv, value, maxWidth, size, minSize, options) {
    let current = size;
    let text = String(value);
    const opts = Object.assign({ literal: true }, options || {});
    while (current > minSize && cv.textWidth(text, current, opts) > maxWidth) current--;
    return { value: text, size: current };
}

function wrapLines(cv, value, maxWidth, size) {
    const words = String(value).split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    const options = { literal: true };
    for (const word of words) {
        const candidate = line ? line + ' ' + word : word;
        if (line && cv.textWidth(candidate, size, options) > maxWidth) {
            lines.push(line);
            line = word;
        } else {
            line = candidate;
        }
    }
    if (line) lines.push(line);
    return lines.length ? lines : [''];
}

function fitLines(cv, value, maxWidth, maxLines, maxSize, minSize) {
    for (let size = maxSize; size >= minSize; size--) {
        const lines = wrapLines(cv, value, maxWidth, size);
        if (lines.length <= maxLines) return { lines: lines, size: size };
    }
    return { lines: wrapLines(cv, value, maxWidth, minSize).slice(0, maxLines), size: minSize };
}

function stateMessage(t, settings) {
    if (!settings || settings.status === 'checking') return 'Checking telemetry settings...';
    if (settings.status !== 'available') return 'Telemetry settings unavailable';
    return settings.enabled === true
        ? 'Telemetry is enabled. Counting starts from the current activation.'
        : 'Telemetry is disabled. No data is collected.';
}

function drawButton(cv, theme, x, y, w, h, label, primary, run, key, disabled) {
    const accent = theme.sel || theme.accent || '#e1001a';
    cv.roundRect(x, y, w, h, 12, primary ? accent : '#ffffff19');
    const fitted = fitText(cv, label, w - 28, 20, 13, { align: 'center' });
    cv.text(fitted.value, x + w / 2, y + h / 2 + 7, fitted.size,
        disabled ? theme.dim : theme.text, { align: 'center', literal: true });
    if (disabled || typeof run !== 'function' || typeof cv.target !== 'function') return null;
    cv.target(x, y, w, h, run, key, 10);
    return { key: key, run: run, x: x, y: y, w: w, h: h };
}

function render(cv, theme, translate, view, actions) {
    const t = translate || (value => value);
    const handlers = actions || {};
    const settings = view && view.settings ? view.settings : { status: 'checking', enabled: null };
    const saving = !!(view && view.saving);
    const error = !!(view && view.error);
    const targets = [];

    cv.text(t('Telemetry'), 64, 96, 26, theme.text, { font: 'bold', literal: true });

    const leftX = 64;
    const leftW = 696;
    let y = 136;
    const intro = fitLines(cv, t('BMRMODZ telemetry is opt-in and disabled by default.'), leftW, 2, 20, 14);
    intro.lines.forEach((line, index) => {
        cv.text(line, leftX, y + index * (intro.size + 5), intro.size, theme.text, { literal: true });
    });
    y += intro.lines.length * (intro.size + 5) + 16;

    cv.text(t('When enabled, telemetry collects:'), leftX, y, 19, theme.text, { font: 'bold', literal: true });
    y += 30;
    for (const key of COLLECTED_KEYS) {
        const fitted = fitText(cv, '• ' + t(key), leftW, 17, 12);
        cv.text(fitted.value, leftX, y, fitted.size, theme.dim, { literal: true });
        y += 27;
    }
    y += 10;
    cv.text(t('Telemetry never collects:'), leftX, y, 19, theme.text, { font: 'bold', literal: true });
    y += 30;
    for (const key of NOT_COLLECTED_KEYS) {
        const fitted = fitText(cv, '• ' + t(key), leftW, 17, 12);
        cv.text(fitted.value, leftX, y, fitted.size, theme.dim, { literal: true });
        y += 27;
    }

    const rightX = 800;
    const rightW = 724;
    const note = fitLines(cv, t('An activation is an MGU boot/wake cycle, not necessarily one journey.'),
        rightW, 2, 19, 14);
    note.lines.forEach((line, index) => {
        cv.text(line, rightX, 136 + index * (note.size + 5), note.size, theme.text, { literal: true });
    });
    const boxY = 216;
    const boxH = 150;
    cv.roundRect(rightX, boxY, rightW, boxH, 14, '#ffffff12');
    const state = fitLines(cv, t(stateMessage(t, settings)), rightW - 56, 2, 21, 15);
    state.lines.forEach((line, index) => {
        cv.text(line, rightX + 28, boxY + 52 + index * (state.size + 5), state.size, theme.text, { literal: true });
    });
    if (error) {
        const message = fitText(cv, t('Telemetry consent could not be updated.'), rightW - 56, 17, 12);
        cv.text(message.value, rightX + 28, boxY + 126, message.size, '#ff5555', { literal: true });
    }

    const buttonY = boxY + boxH + 24;
    if (saving) {
        const target = drawButton(cv, theme, rightX, buttonY, 340, 54,
            t('Saving...'), false, null, null, true);
        if (target) targets.push(target);
    } else if (settings.status === 'available') {
        if (settings.enabled === true) {
            const target = drawButton(cv, theme, rightX, buttonY, 340, 54,
                t('Disable telemetry'), false,
                () => { if (typeof handlers.onDisable === 'function') handlers.onDisable(); },
                'nc-telemetry-disable', false);
            if (target) targets.push(target);
        } else {
            const enable = drawButton(cv, theme, rightX, buttonY, 340, 54,
                t('Enable telemetry'), true,
                () => { if (typeof handlers.onEnable === 'function') handlers.onEnable(); },
                'nc-telemetry-enable', false);
            if (enable) targets.push(enable);
            const notNow = drawButton(cv, theme, rightX + 370, buttonY, 250, 54,
                t('Not now'), false,
                () => {
                    if (typeof handlers.onNotNow === 'function') handlers.onNotNow();
                    else if (typeof handlers.onDisable === 'function') handlers.onDisable();
                },
                'nc-telemetry-not-now', false);
            if (notNow) targets.push(notNow);
        }
    }
    return { status: settings.status, enabled: settings.enabled === true, targets: targets };
}

module.exports = {
    COLLECTED_KEYS,
    NOT_COLLECTED_KEYS,
    fitText,
    wrapLines,
    fitLines,
    stateMessage,
    render
};
