'use strict';

// Vehicle Order equipment detection, matching OSA/DPF Car Equipment usage:
// 6WB or 6U3 enables cluster (KOMBI) notifications and 610 enables HUD
// notifications; either detected target enables the notification test controls.
const CODES = ['6WB', '6U3', '610'];
const RETRY_MS = 10000;

function interpret(checked) {
    const results = (checked && checked.results) || {};
    const sixWb = results['6WB'];
    const sixU3 = results['6U3'];
    const hud = results['610'];
    const cluster = sixWb === true || sixU3 === true;
    const hudAvailable = hud === true;
    const notificationTestAvailable = cluster || hudAvailable;
    const confirmed = [sixWb, sixU3, hud].every(value => value === true || value === false);
    return {
        cluster,
        hudAvailable,
        notificationTestAvailable,
        confirmed,
        results: { sixWb, sixU3, hud }
    };
}

function start(ctx, options) {
    const { settings, log } = ctx;
    const opts = options || {};
    const retryMs = opts.retryMs || RETRY_MS;

    // Emulator/preview: the hidden availability settings are controlled directly by
    // preview controls; do not query the real Car Equipment socket or overwrite them.
    if (ctx.isPreview) {
        for (const key of ['cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable']) {
            if (typeof settings.values[key] !== 'boolean') settings.values[key] = false;
        }
        return { refresh: () => false, stop() {} };
    }

    let client = opts.client || null;
    const equipmentClient = () => client || (client = require('./kit/car-equipment'));
    let checking = false;
    let checkedAt = 0;
    let retry = null;

    function scheduleRetry() {
        if (retry) return;
        retry = setTimeout(() => {
            retry = null;
            refresh().catch(error => log.warn('App Update Manager Car Equipment retry: ' + error));
        }, retryMs);
        if (retry && typeof retry.unref === 'function') retry.unref();
    }

    async function refresh(force = false) {
        if (checking || (!force && Date.now() - checkedAt < retryMs)) return false;
        checking = true;
        checkedAt = Date.now();
        try {
            const checked = await equipmentClient().check(CODES, { timeout: 12000 });
            const parsed = interpret(checked);
            if (settings.values.cluster6wbAvailable !== parsed.cluster)
                settings.set('cluster6wbAvailable', parsed.cluster);
            if (settings.values.hudAvailable !== parsed.hudAvailable)
                settings.set('hudAvailable', parsed.hudAvailable);
            if (settings.values.notificationTestAvailable !== parsed.notificationTestAvailable)
                settings.set('notificationTestAvailable', parsed.notificationTestAvailable);
            log.info('App Update Manager Car Equipment VO: 6WB=' + parsed.results.sixWb +
                ', 6U3=' + parsed.results.sixU3 + ', 610=' + parsed.results.hud);
            if (!parsed.confirmed) scheduleRetry();
            else if (retry) { clearTimeout(retry); retry = null; }
            return parsed.confirmed;
        } catch (error) {
            if (settings.values.cluster6wbAvailable !== false) settings.set('cluster6wbAvailable', false);
            if (settings.values.hudAvailable !== false) settings.set('hudAvailable', false);
            if (settings.values.notificationTestAvailable !== false) settings.set('notificationTestAvailable', false);
            log.warn('App Update Manager Car Equipment: ' + String(error && error.message || error));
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

module.exports = { CODES, RETRY_MS, interpret, start };
