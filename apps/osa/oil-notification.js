'use strict';

// Oil Service Assistant owns the temperature trigger and localized message.
// The shared Notification Tool alone owns KOMBI/HUD rendering and timing.
const notification = require('./kit/notification-tool');
const { warmupLabel } = require('./cluster-locales');
const notificationConfig = require('./notification-config');

function createWarmupMessage(getDurationMs) {
    const windowMs = () => notificationConfig.normalizeDurationMs(
        typeof getDurationMs === 'function' ? getDurationMs() : getDurationMs);
    let previousTarget = null;
    let armed = false;
    let reachedAt = null;
    return (temperature, target, now) => {
        if (target !== previousTarget) {
            previousTarget = target;
            armed = true; // An already warm engine is eligible for an immediate notification.
            reachedAt = null;
        }
        if (reachedAt !== null && now - reachedAt < windowMs()) return null;
        if (temperature <= target - 2) armed = true;
        if (!armed || temperature < target) return null;
        armed = false;
        reachedAt = now;
        return target;
    };
}

const MAX_SEND_ATTEMPTS = 5;
const RETRY_MS = 500;
let sequence = 0;

function show(log, language, target, kind, display, durationMs) {
    const requested = display === undefined || display === null ? 'kombi' : display;
    const targets = notificationConfig.normalizeTargets(requested);
    if (!targets.length) return Promise.resolve(false);
    const duration = notificationConfig.normalizeDurationMs(durationMs);
    const segments = [
        { text: warmupLabel(language) + ' ', color: '#ffffff', blinkMs: 0 },
        { text: String(target) + ' °C', color: '#ffb547', blinkMs: 0 }
    ];
    const baseId = 'osa-' + Date.now() + '-' + (++sequence);

    async function deliver(targetName) {
        let output = targetName;
        for (let attempt = 1; attempt <= MAX_SEND_ATTEMPTS; attempt++) {
            try {
                // Text is rendered by the Notification Tool so its position and timing
                // stay identical to automatic background notifications.
                const result = await notification.request({
                    api: 1, op: 'showText', target: output, app: 'osa',
                    id: baseId + '-' + output, durationMs: duration, ttlMs: 15000, segments
                });
                if (result && result.ok) {
                    log.info('OSA Notification Tool accepted ' + kind + ' oil warm-up message on ' + output +
                        ' (attempt ' + attempt + ', ' + (result.status || 'queued') + ')');
                    return true;
                }
                if (output === 'hud' && result && result.code === 'HUD_UNAVAILABLE') {
                    if (targets.indexOf('kombi') >= 0) {
                        log.warn('OSA HUD unavailable; KOMBI was already requested, no duplicate fallback');
                        return false;
                    }
                    // HUD-only mode: no HUD service/socket, keep the alert on the cluster.
                    output = 'kombi';
                    log.warn('OSA HUD unavailable, falling back to the cluster');
                    continue;
                }
                log.warn('OSA Notification Tool ' + kind + ' ' + output + ' attempt ' + attempt + '/' + MAX_SEND_ATTEMPTS + ': ' +
                    (result && (result.error || result.code) || 'no response'));
            } catch (error) {
                log.warn('OSA Notification Tool ' + kind + ' ' + output + ' attempt ' + attempt + '/' + MAX_SEND_ATTEMPTS +
                    ' send failed: ' + String(error && error.message || error));
            }
            if (attempt < MAX_SEND_ATTEMPTS)
                await new Promise(resolve => setTimeout(resolve, RETRY_MS));
        }
        log.warn('OSA Notification Tool ' + kind + ' ' + output + ': delivery exhausted after ' + MAX_SEND_ATTEMPTS + ' attempts');
        return false;
    }

    return Promise.all(targets.map(deliver)).then(results => results.every(Boolean));
}

function start(log, getSample, getLanguage, getDurationMs) {
    if (process.env.MGU_RENDERD_SOCKET && /mgu-emu-/.test(process.env.MGU_RENDERD_SOCKET)) return;
    const warmupMessage = createWarmupMessage(getDurationMs);
    let pending = null;
    let sending = false;
    let deliveryExhausted = false;
    function poll() {
        try {
            const sample = getSample();
            if (!sample || sample.demo || !Number.isFinite(sample.oil) ||
                !Number.isFinite(sample.target)) return;
            // Track temperature independently of the output preference. This avoids
            // missing a threshold while Settings or Notification Tool is unavailable.
            const message = warmupMessage(sample.oil, sample.target, Date.now());
            if (message !== null) {
                pending = message;
                deliveryExhausted = false;
                log.info('OSA oil threshold reached: ' + sample.oil + ' °C (target ' + message + ' °C)');
            }
            if (sample.oil <= sample.target - 2 && !sending) pending = null;
            if (pending === null || !sample.enabled || sending || deliveryExhausted) return;
            sending = true;
            const current = pending;
            Promise.resolve()
                .then(() => show(log, getLanguage(), current, 'automatic', sample.display,
                    typeof getDurationMs === 'function' ? getDurationMs() : getDurationMs))
                .then(success => {
                    if (pending === current) {
                        if (success) pending = null;
                        else deliveryExhausted = true;
                    }
                })
                .catch(error => {
                    deliveryExhausted = true;
                    log.warn('OSA oil notification delivery failed: ' + String(error && error.message || error));
                })
                .finally(() => { sending = false; });
        } catch (error) {
            log.warn('OSA oil notification polling: ' + String(error && error.message || error));
        }
    }
    poll();
    setInterval(poll, 250).unref();
}

module.exports = { start, show, createWarmupMessage };
