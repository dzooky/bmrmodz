'use strict';

// Notification text and presentation helpers for App Update Manager.
// Notification Tool owns rendering; showText displays solid text for the
// configured duration (blinkMs=0).
const MAX_MESSAGE_CHARS = 90;
const DURATION_DEFAULT_SECONDS = 3;
const DURATION_SECONDS = [1, 2, 3, 4, 5];

// English source keys in translations.js; callers translate with kit/i18n.t.
const MESSAGE_KEYS = Object.freeze({
    available: '{count} updates are available.',
    installing: 'Installing app/tool: {app_name}',
    completed: 'All apps and tools have been installed successfully.',
    restartRequired: 'An MGU restart is required.',
    restarting: 'MGU is restarting.',
    error: 'An error occurred while installing updates.',
    internetConnected: 'Internet connected'
});

function read(settings, key) {
    if (!settings) return undefined;
    if (typeof settings.get === 'function') return settings.get(key);
    return settings[key];
}

function normalizedDurationSeconds(value) {
    const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
    return Number.isInteger(number) && DURATION_SECONDS.indexOf(number) >= 0
        ? number : DURATION_DEFAULT_SECONDS;
}

function durationSeconds(settings) {
    return normalizedDurationSeconds(read(settings, 'notificationDuration'));
}

function durationMs(value) {
    return normalizedDurationSeconds(value) * 1000;
}

function displayTiming(value) {
    return { blinkMs: 0, durationMs: durationMs(value) };
}

function notificationsEnabled(settings) {
    return read(settings, 'cluster6wbAvailable') === true || read(settings, 'hudAvailable') === true;
}

function displayTargets(settings) {
    const targets = [];
    if (read(settings, 'notifyKombi') === true && read(settings, 'cluster6wbAvailable') === true)
        targets.push('kombi');
    if (read(settings, 'notifyHud') === true && read(settings, 'hudAvailable') === true)
        targets.push('hud');
    return targets;
}

function truncateMessage(text, max) {
    const limit = Number.isInteger(max) && max > 3 ? max : MAX_MESSAGE_CHARS;
    const chars = Array.from(String(text));
    if (chars.length <= limit) return String(text);
    return chars.slice(0, limit - 3).join('').replace(/\s+$/, '') + '...';
}

function formatMessage(kind, values, translate) {
    const source = MESSAGE_KEYS[kind];
    if (!source) throw Error('Unknown notification message: ' + kind);
    const translated = typeof translate === 'function' ? translate(source) : source;
    const template = typeof translated === 'string' && translated ? translated : source;
    const data = values || {};
    const text = template.replace(/\{([a-z_]+)\}/g, (match, name) =>
        Object.prototype.hasOwnProperty.call(data, name) ? String(data[name]) : match);
    return truncateMessage(text, MAX_MESSAGE_CHARS);
}

module.exports = {
    MAX_MESSAGE_CHARS,
    DURATION_DEFAULT_SECONDS,
    DURATION_SECONDS,
    MESSAGE_KEYS,
    durationSeconds,
    durationMs,
    displayTiming,
    notificationsEnabled,
    displayTargets,
    truncateMessage,
    formatMessage
};
