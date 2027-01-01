'use strict';

// Manual test notification for Repo Explorer. Uses the standard Notification
// Tool showText path and sends to every detected target when notifications are
// enabled in Repo Explorer Settings.

const TEST_MESSAGES = Object.freeze({
    kombi: 'Repo Explorer \u2013 KOMBI TEST',
    hud: 'Repo Explorer \u2013 HUD TEST'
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

const DEFAULT_DURATION_MS = 3000;
const TTL_MS = 15000;

function read(settings, key) {
    if (!settings) return undefined;
    if (typeof settings.get === 'function') return settings.get(key);
    return settings[key];
}

function check(settings, target) {
    if (target !== 'kombi' && target !== 'hud') throw Error('Unknown notification target: ' + target);
    if (read(settings, 'notifications') !== true)
        return { ok: false, statusKey: STATUS.notificationsDisabled };
    return { ok: true };
}

function targets(settings) {
    if (read(settings, 'notifications') !== true) return [];
    // The MGU KOMBI cluster is the standard test target; HUD is optional equipment.
    return ['kombi'];
}

function payload(settings, target, id) {
    const state = check(settings, target);
    if (!state.ok) throw Error(state.statusKey);
    return {
        api: 1,
        op: 'showText',
        app: 'mgu-directory',
        id: id || '',
        target,
        durationMs: DEFAULT_DURATION_MS,
        ttlMs: TTL_MS,
        segments: [{ text: TEST_MESSAGES[target], color: '#FFFFFF', blinkMs: 0 }]
    };
}

function defaultRequest(requestPayload) {
    return require('./kit/notification-tool').request(requestPayload);
}

async function sendTarget(settings, target, options) {
    const state = check(settings, target);
    if (!state.ok) return state;
    const opts = options || {};
    const id = opts.id || ('mgd-test-' + target + '-' + Date.now());
    const requestPayload = payload(settings, target, id);
    const request = opts.request || defaultRequest;
    try {
        const reply = await request(requestPayload);
        if (reply && reply.ok && reply.status === 'disabled')
            return { ok: false, statusKey: target === 'hud' ? STATUS.hudDisabled : STATUS.kombiDisabled };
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
    const opts = options || {};
    if (read(settings, 'notifications') !== true) {
        return { ok: false, statusKey: STATUS.notificationsDisabled, targets: [] };
    }
    const list = targets(settings);
    if (!list.length) return { ok: false, statusKey: STATUS.noTarget, targets: [] };
    const baseId = opts.id || ('mgd-test-' + Date.now());
    const results = await Promise.all(list.map(target =>
        sendTarget(settings, target, Object.assign({}, opts, { id: baseId + '-' + target }))));
    const failed = results.find(result => !result.ok);
    if (failed) return { ok: false, statusKey: failed.statusKey || STATUS.failed, results, targets: list };
    return { ok: true, status: results[0].status || 'queued', results, targets: list };
}

module.exports = { TEST_MESSAGES, STATUS, DEFAULT_DURATION_MS, TTL_MS, check, targets, payload, send, sendEnabled };
