'use strict';

const notification = require('./kit/notification-tool');
const { t } = require('./kit/i18n');
const notificationConfig = require('./notification-config');
const PREFIX = 'DPF Regeneration:';
const REQUESTED = { text: 'Requested', colour: '#ffd700' };
const STARTED = { text: 'Started', colour: '#ff2a2a' };
const ACTIVE = { text: 'In Progress', colour: '#ff2a2a' };
const COMPLETE = { text: 'Finished', colour: '#23dc5a' };
const MESSAGES = [REQUESTED, STARTED, ACTIVE, COMPLETE];

// Manual preview: four distinct alerts, each shown continuously for durationMs.
function testMessage(elapsed, durationMs) {
    const duration = notificationConfig.normalizeDurationMs(durationMs);
    if (!(elapsed >= 0)) return null;
    const index = Math.floor(elapsed / duration);
    return index < MESSAGES.length ? MESSAGES[index] : null;
}

// Automatic foreground state machine: each alert is shown once, without blinking.
function createIndicator(durationMs) {
    const duration = notificationConfig.normalizeDurationMs(durationMs);
    let previous = null;
    let message = null;
    let startedAt = 0;
    return (state, now) => {
        if (state !== previous) {
            message = state === 'requested' ? REQUESTED : state === 'active' ? STARTED
                : state === 'idle' && previous === 'active' ? COMPLETE : null;
            startedAt = now;
            previous = state;
        }
        const elapsed = now - startedAt;
        if (state === 'active') {
            if (elapsed < duration) return STARTED;
            return elapsed < duration * 2 ? ACTIVE : null;
        }
        if (!message || elapsed >= duration) return null;
        return message;
    };
}

function start(log, getMessage, getTargets, getDurationMs) {
    let lastKey = null;
    let lastShownAt = -Infinity;
    let sequence = 0;
    function poll() {
        const message = getMessage();
        if (!message || !message.text) return;
        const targets = notificationConfig.normalizeTargets(
            typeof getTargets === 'function' ? getTargets() : 'kombi');
        if (!targets.length) return;
        const translated = t(message.text);
        const key = translated + ':' + message.colour;
        const now = Date.now();
        const durationMs = notificationConfig.normalizeDurationMs(
            typeof getDurationMs === 'function' ? getDurationMs() : undefined);
        if (key === lastKey && now - lastShownAt < durationMs - 100) return;
        lastKey = key;
        lastShownAt = now;
        const event = ++sequence;
        const segments = [
            { text: t(PREFIX) + ' ', color: '#ffffff', blinkMs: 0 },
            { text: translated, color: message.colour, blinkMs: 0 }
        ];
        const id = 'dpf-' + Date.now() + '-' + event;
        const ttlMs = Math.min(60000, Math.max(5000, durationMs + 5000));
        function send(target, attempt, fallback) {
            if (event !== sequence) return; // A newer regeneration event supersedes retries.
            const useTarget = fallback ? 'kombi' : target;
            const requestId = id + '-' + useTarget;
            Promise.resolve().then(() => notification.request({
                api: 1, op: 'showText', target: useTarget, app: 'dpf', id: requestId,
                durationMs, ttlMs, segments
            }))
                .then(result => {
                    if (result && result.ok) {
                        if (attempt === 0) log.info('DPF Notification Tool accepted (' + useTarget + '): ' + translated);
                        return;
                    }
                    if (!fallback && target === 'hud' && result && result.code === 'HUD_UNAVAILABLE' &&
                        targets.indexOf('kombi') < 0)
                        return send('hud', 0, true); // HUD-only mode: keep the alert on the cluster.
                    if (result && result.error === 'busy' && attempt < 5) {
                        const timer = setTimeout(() => send(target, attempt + 1, fallback), 150);
                        timer.unref();
                    } else log.warn('DPF Notification Tool (' + useTarget + '): ' +
                        (result && (result.error || result.code) || 'no response'));
                }).catch(error => log.warn('DPF Notification Tool send failed (' + useTarget + '): ' +
                    String(error && error.message || error)));
        }
        targets.forEach(target => send(target, 0, false));
    }
    poll();
    setInterval(poll, 250).unref();
}

module.exports = { start, createIndicator, testMessage };
