'use strict';

// Manual test notification for App Update Manager. Uses the same showText path,
// timing and target rules as normal notifications; the single action sends to
// every detected and user-enabled target (KOMBI and/or HUD).

const notifications = require('./notifications');

const TEST_MESSAGES = Object.freeze({
    kombi: 'App Update Manager \u2013 KOMBI TEST',
    hud: 'App Update Manager \u2013 HUD TEST'
});

const STATUS = Object.freeze({
    notificationsDisabled: 'Notifications disabled',
    kombiDisabled: 'KOMBI notifications disabled',
    hudDisabled: 'HUD notifications disabled',
    kombiUnavailable: 'KOMBI not available',
    hudUnavailable: 'HUD not available',
    noTarget: 'No enabled notification target',
    sending: 'Sending test...',
    sent: 'Test notification sent',
    failed: 'Test notification failed'
});

function read(settings, key) {
    if (!settings) return undefined;
    if (typeof settings.get === 'function') return settings.get(key);
    return settings[key];
}

function check(settings, target) {
    if (target !== 'kombi' && target !== 'hud') throw Error('Unknown notification target: ' + target);
    if (target === 'kombi') {
        if (read(settings, 'cluster6wbAvailable') !== true)
            return { ok: false, statusKey: STATUS.kombiUnavailable };
        if (read(settings, 'notifyKombi') !== true)
            return { ok: false, statusKey: STATUS.kombiDisabled };
    } else {
        if (read(settings, 'hudAvailable') !== true)
            return { ok: false, statusKey: STATUS.hudUnavailable };
        if (read(settings, 'notifyHud') !== true)
            return { ok: false, statusKey: STATUS.hudDisabled };
    }
    return { ok: true };
}

function payload(settings, target, id) {
    const state = check(settings, target);
    if (!state.ok) throw Error(state.statusKey);
    const timing = notifications.displayTiming(notifications.durationSeconds(settings));
    return {
        api: 1,
        op: 'showText',
        app: 'app-update-manager',
        id: id || '',
        target,
        durationMs: timing.durationMs,
        ttlMs: Math.max(15000, timing.durationMs + 5000),
        segments: [{ text: TEST_MESSAGES[target], color: '#FFFFFF', blinkMs: timing.blinkMs }]
    };
}

function defaultRequest(requestPayload) {
    return require('./kit/notification-tool').request(requestPayload);
}

async function sendTarget(settings, target, options) {
    const state = check(settings, target);
    if (!state.ok) return state;
    const id = options.id || ('aum-test-' + target + '-' + Date.now());
    const requestPayload = payload(settings, target, id);
    const request = options.request || defaultRequest;
    try {
        const reply = await request(requestPayload);
        if (reply && reply.ok) return { ok: true, status: reply.status || 'queued' };
        if (target === 'hud' && reply && reply.code === 'HUD_UNAVAILABLE')
            return { ok: false, statusKey: STATUS.hudUnavailable };
        return { ok: false, statusKey: STATUS.failed };
    } catch (error) {
        return { ok: false, statusKey: STATUS.failed, error: String(error && error.message || error) };
    }
}

async function send(settings, target, options) {
    return sendTarget(settings, target, options || {});
}

async function sendEnabled(settings, options) {
    options = options || {};
    const targets = notifications.displayTargets(settings);
    if (!targets.length) return { ok: false, statusKey: STATUS.noTarget, targets: [] };
    const baseId = options.id || ('aum-test-' + Date.now());
    const results = await Promise.all(targets.map(target =>
        sendTarget(settings, target, Object.assign({}, options, { id: baseId + '-' + target }))));
    const failed = results.find(result => !result.ok);
    if (failed) return { ok: false, statusKey: failed.statusKey || STATUS.failed, results, targets };
    return { ok: true, status: results[0].status || 'queued', results, targets };
}

module.exports = { TEST_MESSAGES, STATUS, check, payload, send, sendEnabled };
