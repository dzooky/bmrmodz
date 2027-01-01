'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const notifications = require('./notifications');

const KEYS = [
    'backgroundUpdates', 'notifications', 'notifyKombi', 'notifyHud',
    'automaticInstall', 'automaticRestart',
    'cluster6wbAvailable', 'hudAvailable', 'notificationDuration', 'language'
];

function desired(ctx, language, translate) {
    const enabled = typeof ctx.notificationEnabled === 'function'
        ? ctx.notificationEnabled() === true
        : notifications.notificationsEnabled(ctx.settings);
    const values = {
        backgroundUpdates: true, // Background update checking is always enabled.
        notifyUpdates: enabled,
        notifyKombi: ctx.settings.get('notifyKombi') === true,
        notifyHud: ctx.settings.get('notifyHud') === true,
        automaticInstall: ctx.settings.get('automaticInstall') === true,
        automaticRestart: ctx.settings.get('automaticRestart') === true,
        cluster6wbAvailable: ctx.settings.values.cluster6wbAvailable === true,
        hudAvailable: ctx.settings.values.hudAvailable === true,
        notificationDuration: notifications.durationSeconds(ctx.settings)
    };
    values.language = typeof language === 'function' ? language() : 'en';
    values.targets = notifications.displayTargets(values);
    values.timing = notifications.displayTiming(values.notificationDuration);
    values.message = notifications.formatMessage('internetConnected', {}, translate);
    return values;
}

function send(directory, token) {
    return new Promise(resolve => {
        const socket = net.createConnection('/run/bmrmodz-background-tool/ctl.sock');
        let incoming = '', complete = false;
        const finish = result => {
            if (complete) return;
            complete = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(1800, () => finish(false));
        socket.on('error', () => finish(false));
        socket.on('end', () => finish(false));
        socket.on('connect', () => socket.write(JSON.stringify({
            api: 1, op: 'registerStoreNotifyTest', directory, token
        }) + '\n'));
        socket.on('data', chunk => {
            incoming += chunk.toString('utf8');
            if (incoming.length > 4096) return finish(false);
            const end = incoming.indexOf('\n');
            if (end >= 0) {
                try { finish(JSON.parse(incoming.slice(0, end)).ok === true); }
                catch (_) { finish(false); }
            }
        });
    });
}

function create(ctx, language, translate, publish = send) {
    const target = path.join(ctx.dataDir, 'store-notify-test-request.json');
    let revision = 0, submitted = -1, submittedKey = null, working = false, retry = null;
    async function submit() {
        if (working || submitted === revision) return;
        working = true;
        const pending = revision;
        const token = crypto.randomBytes(32).toString('hex');
        const temporary = target + '.' + token;
        try {
            const settings = desired(ctx, language, translate);
            const key = JSON.stringify(settings);
            if (key === submittedKey) {
                submitted = pending;
                return;
            }
            fs.writeFileSync(temporary, JSON.stringify({ token, issuedAt: Date.now(), settings }),
                { flag: 'wx', mode: 0o600 });
            fs.renameSync(temporary, target);
            if (await publish(ctx.dataDir, token)) {
                submitted = pending;
                submittedKey = key;
            }
        } catch (_) {
            try { fs.unlinkSync(temporary); } catch (__) {}
        } finally {
            working = false;
            if (submitted !== revision) {
                retry = setTimeout(submit, 2000);
                if (retry.unref) retry.unref();
            }
        }
    }
    function schedule() {
        revision++;
        clearTimeout(retry);
        submit();
    }
    ctx.settings.onChange(name => {
        if (!KEYS.includes(name)) return;
        schedule();
    });
    if (typeof language === 'function' && typeof language.subscribe === 'function') {
        language.subscribe(schedule);
    }
    const initial = submit();
    initial.resubmit = schedule;
    return initial;
}

module.exports = { create, desired, send, KEYS };
