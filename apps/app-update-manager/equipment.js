'use strict';

// Vehicle equipment availability is consumed from Background Tool.
// Background Tool derives kombiAvailable from 6WB/6U3 and hudAvailable from 610.
// Failed/unavailable detection remains unconfirmed and is never treated as missing equipment.
const RETRY_MS = 10000;

function interpret(result) {
    const status = result && typeof result.status === 'string' ? result.status : 'error';
    const confirmed = status === 'available' &&
        typeof result.kombiAvailable === 'boolean' &&
        typeof result.hudAvailable === 'boolean';
    const cluster = confirmed && result.kombiAvailable === true;
    const hudAvailable = confirmed && result.hudAvailable === true;
    const notificationTestAvailable = cluster || hudAvailable;
    return {
        status,
        cluster,
        hudAvailable,
        notificationTestAvailable,
        confirmed,
        kombiDetected: confirmed ? result.kombiAvailable : null,
        hudDetected: confirmed ? result.hudAvailable : null,
        lastSuccessAt: result && typeof result.lastSuccessAt === 'string' ? result.lastSuccessAt : null,
        error: result && typeof result.error === 'string' ? result.error : null
    };
}

function start(ctx, options) {
    const { settings, log } = ctx;
    const opts = options || {};
    const retryMs = opts.retryMs || RETRY_MS;

    // Emulator/preview: the hidden availability settings are controlled directly by
    // preview controls; do not query Background Tool or overwrite them.
    if (ctx.isPreview) {
        for (const key of ['cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable']) {
            if (typeof settings.values[key] !== 'boolean') settings.values[key] = false;
        }
        return { refresh: () => false, stop() {} };
    }

    let client = opts.client || null;
    const clientReader = () => client || (client = require('./equipment-client'));
    let checking = false;
    let checkedAt = 0;
    let retry = null;

    function scheduleRetry() {
        if (retry) return;
        retry = setTimeout(() => {
            retry = null;
            refresh().catch(error => log.warn('App Update Manager Vehicle equipment retry: ' + error));
        }, retryMs);
        if (retry && typeof retry.unref === 'function') retry.unref();
    }

    async function refresh(force = false) {
        if (checking || (!force && Date.now() - checkedAt < retryMs)) return false;
        checking = true;
        checkedAt = Date.now();
        try {
            const result = await clientReader().read();
            const parsed = interpret(result);
            if (settings.values.cluster6wbAvailable !== parsed.cluster)
                settings.set('cluster6wbAvailable', parsed.cluster);
            if (settings.values.hudAvailable !== parsed.hudAvailable)
                settings.set('hudAvailable', parsed.hudAvailable);
            if (settings.values.notificationTestAvailable !== parsed.notificationTestAvailable)
                settings.set('notificationTestAvailable', parsed.notificationTestAvailable);
            log.info('App Update Manager Vehicle equipment: status=' + parsed.status +
                ', KOMBI=' + parsed.cluster + ', HUD=' + parsed.hudAvailable +
                ', lastSuccessAt=' + (parsed.lastSuccessAt || 'none') +
                (parsed.error ? ', error=' + parsed.error : ''));
            if (!parsed.confirmed) scheduleRetry();
            else if (retry) { clearTimeout(retry); retry = null; }
            return parsed.confirmed;
        } catch (error) {
            if (settings.values.cluster6wbAvailable !== false) settings.set('cluster6wbAvailable', false);
            if (settings.values.hudAvailable !== false) settings.set('hudAvailable', false);
            if (settings.values.notificationTestAvailable !== false) settings.set('notificationTestAvailable', false);
            log.warn('App Update Manager Vehicle equipment: ' + String(error && error.message || error));
            scheduleRetry();
            return false;
        } finally {
            checking = false;
        }
    }

    return {
        refresh,
        stop() {
            if (retry) { clearTimeout(retry); retry = null; }
        }
    };
}

module.exports = { RETRY_MS, interpret, start };
