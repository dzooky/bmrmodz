'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testModule = require('./store-notify-test');

const BOOT_TIME_MS = 1500000;
const FRESH_CHECKED_AT = 1560000;
const baseSettings = {
    backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
    cluster6wbAvailable: true, hudAvailable: true, notificationDuration: 3,
    language: 'en', targets: ['kombi', 'hud'],
    timing: { blinkMs: 0, durationMs: 3000 }, message: 'Internet connected'
};
const leaseDefaults = {
    interface: 'wlan0', ip: '192.0.2.10', prefix: 24, router: '192.0.2.1',
    dns: ['192.0.2.53'], leaseSeconds: 7200, updated: 't1', ssid: 'SecretNet', psk: 'secret'
};
function writeJson(file, value) { fs.writeFileSync(file, JSON.stringify(value)); }
function removeDir(dir) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of entries) {
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isDirectory()) removeDir(file); else fs.unlinkSync(file);
        } catch (_) {}
    }
    try { fs.rmdirSync(dir); } catch (_) {}
}
function flush() { return new Promise(resolve => setImmediate(resolve)); }
function iso(ms) { return new Date(ms).toISOString(); }
function component(id) {
    return { id, kind: 'app', title: id, version: '2.0.0', installed: '1.0.0', status: 'update',
        compat: 'yes', blocked: null, nextStart: null, pendingReboot: false, queued: false };
}
function updaterState(extra) {
    return Object.assign({
        type: 'state', online: true, updater: { version: '0.8.86' }, unit: { hmi: 'ID7' },
        catalog: { commit: 'abc123', checkedAt: FRESH_CHECKED_AT, checking: false, error: null },
        components: []
    }, extra || {});
}

function makeEnv(centralRow, settingsOverrides) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-sn-settings-'));
    const regFile = path.join(dir, 'store-notify-test-registration.json');
    const stateFile = path.join(dir, 'store-notify-test-state.json');
    const leaseFile = path.join(dir, 'lease.json');
    const statusFile = path.join(dir, 'status.json');
    const rendererSocket = path.join(dir, 'renderer.sock');
    const settings = Object.assign({}, baseSettings, settingsOverrides || {});
    writeJson(regFile, { version: 1, settings });
    fs.chmodSync(regFile, 0o600);
    let wallNow = 5000000, monoNow = 0, boottimeNow = 0;
    const logs = [], notifications = [], intervals = [];
    let rendererServer = null;
    const handlers = { updater: null, notify: null };
    let currentCentral = centralRow;
    const notificationSettings = { resolve(app) { return app === 'app-update-manager' ? currentCentral : null; } };
    const env = {
        dir, stateDir: dir, registrationFile: regFile, stateFile, leaseFile, statusFile, rendererSocket,
        notificationSettings,
        bootId: 'test-boot-1', bootTimeMs: BOOT_TIME_MS,
        now: () => wallNow, mono: () => monoNow, readBoottime: () => boottimeNow,
        log: line => logs.push(line),
        requestUpdaterStatus: async () => handlers.updater(),
        requestUpdaterCheck: async () => updaterState({ catalog: { commit: 'c', checkedAt: wallNow, checking: true, error: null }, components: [] }),
        requestNotification: async payload => {
            if (payload.op === 'status') return { ok: true, rendererCheck: { ok: true }, hudSupported: true };
            notifications.push(payload);
            if (handlers.notify) return handlers.notify(payload);
            return { ok: true, status: 'queued' };
        },
        setInterval: (fn, ms) => { const timer = { fn, ms, cleared: false }; intervals.push(timer); return timer; },
        clearInterval: timer => { timer.cleared = true; },
        pollMs: 1000, onlineDebounceMs: 1000, offlineDebounceMs: 10000,
        notificationTimeoutMs: 3000, notificationRetryMs: 2000, updaterCheckRetryMs: 30000,
        wakeGapMs: 30000, pendingRebootPollMs: 0,
        readDeployPending: () => ({ ok: true, entries: [] })
    };
    const mod = testModule.create(env);
    return {
        logs, notifications, handlers,
        setCentral(row) { currentCentral = row; },
        setWall(v) { wallNow = v; },
        step(ms) { wallNow += ms; monoNow += ms; boottimeNow += ms; return mod.wakeTick(); },
        trigger(reason) { return mod.trigger(reason || 'startup'); },
        async rendererUp() {
            rendererServer = net.createServer();
            await new Promise((resolve, reject) => { rendererServer.once('error', reject); rendererServer.listen(rendererSocket, resolve); });
        },
        async run(row) {
            currentCentral = row;
            await this.rendererUp();
            handlers.updater = () => updaterState({ components: [component('u1')] });
            writeJson(statusFile, { state: 'online', wifi: { link: 'online', ssid: 'SecretNet', networks: [{ ssid: 'SecretNet' }] } });
            writeJson(leaseFile, Object.assign({}, leaseDefaults, { updated: iso(wallNow) }));
            await this.trigger('startup');
            await this.step(1000);
            await this.step(1000);
        },
        async cleanup() {
            try { mod.close(); } catch (_) {}
            if (rendererServer) await new Promise(resolve => rendererServer.close(resolve));
            removeDir(dir);
        }
    };
}

(async () => {
    // KOMBI disabled, HUD 2 seconds: only HUD delivered with central duration.
    const one = makeEnv({ kombi: 0, hud: 2 });
    try {
        await one.run({ kombi: 0, hud: 2 });
        assert.strictEqual(one.notifications.length, 1);
        assert.strictEqual(one.notifications[0].target, 'hud');
        assert.strictEqual(one.notifications[0].durationMs, 2000);
        assert.ok(Array.from(one.notifications[0].segments[0].text).length > 0);
    } finally { await one.cleanup(); }

    // Independent durations: KOMBI 5 seconds, HUD 4 seconds, both sent together.
    const both = makeEnv({ kombi: 5, hud: 4 });
    try {
        await both.run({ kombi: 5, hud: 4 });
        assert.strictEqual(both.notifications.length, 2);
        const durations = {};
        for (const notice of both.notifications) durations[notice.target] = notice.durationMs;
        assert.deepStrictEqual(durations, { kombi: 5000, hud: 4000 });
    } finally { await both.cleanup(); }

    // Both disabled: no notification is requested; the update check still completes.
    const none = makeEnv({ kombi: 0, hud: 0 });
    try {
        await none.run({ kombi: 0, hud: 0 });
        assert.strictEqual(none.notifications.length, 0);
        assert.ok(none.logs.some(line => /notification skipped/.test(line)));
    } finally { await none.cleanup(); }

    console.log('App Update Manager background notifications follow central per-target settings and durations PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
