'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testModule = require('./store-notify-test');

const BOOT_TIME_MS = 4000000;
const CHECKED_AT = 4001000;

function writeJson(file, value) {
    fs.writeFileSync(file, JSON.stringify(value));
}

function removeDir(dir) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of entries) {
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isDirectory()) removeDir(file);
            else fs.unlinkSync(file);
        } catch (_) {}
    }
    try { fs.rmdirSync(dir); } catch (_) {}
}

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

function component(id, extra) {
    return Object.assign({
        id, kind: 'app', title: id, version: '2.0.0', installed: '1.0.0', status: 'update',
        compat: 'yes', blocked: null, nextStart: null, pendingReboot: false, queued: false,
        source: 's1', error: null
    }, extra || {});
}

function updaterState(components, extra) {
    return Object.assign({
        type: 'state',
        online: true,
        updater: { version: '0.8.86' },
        unit: { hmi: 'ID7' },
        catalog: { commit: 'abc123', checkedAt: CHECKED_AT, checking: false, error: null },
        components,
        busy: null,
        rebooting: false,
        safeMode: null
    }, extra || {});
}

function baseHandoff(overrides) {
    return Object.assign({
        backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
        automaticInstall: false, automaticRestart: false,
        cluster6wbAvailable: true, hudAvailable: true, notificationDuration: 3,
        language: 'sk', targets: ['kombi', 'hud'],
        timing: { blinkMs: 0, durationMs: 3000 }, message: 'Internet connected'
    }, overrides || {});
}

function makeEnv(overrides) {
    overrides = overrides || {};
    const dir = overrides.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'bt-auto-'));
    const regFile = path.join(dir, 'store-notify-test-registration.json');
    const stateFile = path.join(dir, 'store-notify-test-state.json');
    const taskFile = path.join(dir, 'task-state.json');
    const leaseFile = path.join(dir, 'lease.json');
    const statusFile = path.join(dir, 'status.json');
    const rendererSocket = path.join(dir, 'renderer.sock');
    const settings = baseHandoff(overrides.settings);
    writeJson(regFile, { version: 1, settings });
    fs.chmodSync(regFile, 0o600);
    let wallNow = 5000000;
    let monoNow = 0;
    let boottimeNow = 0;
    const logs = [];
    const notifications = [];
    const installs = [];
    const updaterRequests = [];
    const checkRequests = [];
    const replyGate = [];
    const handlers = { updater: null, install: null, notify: null };
    const envState = updaterState(overrides.components || []);
    envState.components = envState.components.map(item => Object.assign({}, item));
    let rendererServer = null;
    const env = {
        dir, regFile, stateFile, taskFile, leaseFile, statusFile, rendererSocket,
        handlers, notifications, installs, updaterRequests, checkRequests, replyGate,
        stateDir: dir,
        bootId: overrides.bootId === undefined ? 'boot-1' : overrides.bootId,
        bootTimeMs: BOOT_TIME_MS,
        now: () => wallNow,
        mono: () => monoNow,
        readBoottime: () => boottimeNow,
        log: line => logs.push(line),
        requestUpdaterStatus: async () => {
            updaterRequests.push(1);
            if (handlers.updater) return handlers.updater();
            return updaterState(envState.components.map(item => Object.assign({}, item)));
        },
        requestUpdaterCheck: async () => {
            checkRequests.push(1);
            return updaterState(envState.components.map(item => Object.assign({}, item)), {
                catalog: { commit: 'abc123', checkedAt: CHECKED_AT, checking: true, error: null }
            });
        },
        requestUpdaterInstall: async id => {
            installs.push(id);
            if (handlers.install) return handlers.install(id, envState);
            const row = envState.components.find(item => item.id === id);
            if (row) {
                row.installed = row.version;
                row.status = 'installed';
            }
            return updaterState(envState.components.map(item => Object.assign({}, item)));
        },
        requestNotification: async payload => {
            if (payload.op === 'status') return { ok: true, rendererCheck: { ok: true }, hudSupported: true };
            notifications.push(payload);
            if (handlers.notify) return handlers.notify(payload);
            return { ok: true, status: 'queued' };
        },
        setInterval: () => ({ unref() {} }),
        clearInterval: () => {},
        pollMs: 1000,
        onlineDebounceMs: 1000,
        offlineDebounceMs: 10000,
        notificationTimeoutMs: 3000,
        notificationRetryMs: 2000,
        updaterCheckRetryMs: 30000,
        wakeGapMs: 30000,
        pendingRebootPollMs: overrides.pendingRebootPollMs === undefined ? 0 : overrides.pendingRebootPollMs,
        readDeployPending: overrides.readDeployPending || (() => ({ ok: true, entries: [] })),
        readGear: typeof overrides.readGear === 'function' ? overrides.readGear : null,
        requestRestart: typeof overrides.requestRestart === 'function' ? overrides.requestRestart : null
    };
    const mod = testModule.create(env);
    const t = {
        env, mod, logs, notifications, installs, updaterRequests, checkRequests, replyGate,
        handlers, envState, dir, regFile, stateFile, taskFile, leaseFile, statusFile, rendererSocket,
        state() { return updaterState(envState.components.map(item => Object.assign({}, item))); },
        writeOnline() {
            writeJson(statusFile, { state: 'online', wifi: { link: 'online', ssid: 'Secret' } });
            writeJson(leaseFile, {
                interface: 'wlan0', ip: '192.0.2.10', prefix: 24, router: '192.0.2.1',
                dns: ['192.0.2.53'], updated: new Date(wallNow).toISOString()
            });
        },
        async step(ms) {
            const advance = ms === undefined ? 1000 : ms;
            wallNow += advance;
            monoNow += advance;
            boottimeNow += advance;
            return mod.wakeTick();
        },
        async start() { mod.start(); await flush(); },
        async rendererUp() {
            if (rendererServer) return;
            try { fs.unlinkSync(rendererSocket); } catch (_) {}
            rendererServer = net.createServer();
            await new Promise((resolve, reject) => {
                rendererServer.once('error', reject);
                rendererServer.listen(rendererSocket, resolve);
            });
        },
        async cleanup() {
            try { mod.close(); } catch (_) {}
            if (rendererServer) {
                await new Promise(resolve => rendererServer.close(resolve));
                rendererServer = null;
            }
            try { fs.unlinkSync(rendererSocket); } catch (_) {}
            removeDir(dir);
        }
    };
    return t;
}

async function runTicks(t, count) {
    for (let i = 0; i < count; i++) {
        await t.step(1000);
        await flush();
    }
}

(async () => {
    // 1. Automatic installation OFF: updates are only checked and notified,
    //    blinking per the registered user settings, and no install is issued.
    {
        const t = makeEnv({ components: [component('app-a'), component('tool-b', { kind: 'tool' })] });
        await t.rendererUp();
        t.writeOnline();
        await t.start();
        await runTicks(t, 3);
        assert.equal(t.installs.length, 0);
        assert.equal(t.notifications.length, 2);
        assert.deepEqual(t.notifications.map(item => item.target).sort(), ['hud', 'kombi']);
        for (const notice of t.notifications) {
            assert.equal(notice.segments[0].text, 'Sú dostupné 2 aktualizácie.');
            assert.equal(notice.durationMs, 3000);
            assert.equal(notice.segments[0].blinkMs, 0);
        }
        assert.equal(fs.existsSync(t.taskFile), false);
        await t.cleanup();
    }

    // 2. Automatic installation ON: the availability notice is sent first
    //    (installation waits for delivery so it cannot overtake the notice),
    //    then sequential per-component installs through the updater API,
    //    localized progress notices without blinking, and every notice
    //    delivered to HUD and KOMBI concurrently with the same text and
    //    display mode.
    {
        const t = makeEnv({
            settings: { automaticInstall: true },
            components: [
                component('store-app', { title: 'Store' }),
                component('app-a', { title: 'App A' }),
                component('tool-b', { kind: 'tool', title: 'Tool B' })
            ]
        });
        t.writeOnline();
        await t.rendererUp();
        // Hold every notification reply so we can prove both targets were
        // requested before either reply arrived and no install starts before
        // the availability notice is delivered.
        t.handlers.notify = payload => new Promise(resolve => {
            t.replyGate.push(() => resolve({ ok: true, status: 'queued' }));
        });
        await t.start();
        const step1 = t.step(1000);
        for (let n = 0; n < 10 && t.replyGate.length < 2; n++) await flush();
        assert.equal(t.replyGate.length, 2, 'both targets must be requested before either reply');
        const pair = t.notifications.slice(t.notifications.length - 2);
        assert.deepEqual(pair.map(item => item.target).sort(), ['hud', 'kombi']);
        assert.equal(pair[0].segments[0].text, pair[1].segments[0].text);
        assert.equal(pair[0].durationMs, pair[1].durationMs);
        assert.equal(pair[0].segments[0].blinkMs, pair[1].segments[0].blinkMs);
        assert.equal(pair[0].segments[0].text, 'Sú dostupné 3 aktualizácie.');
        assert.equal(pair[0].durationMs, 3000);
        assert.equal(pair[0].segments[0].blinkMs, 0);
        assert.equal(pair[0].id.indexOf('msn-upd-'), 0);
        assert.deepEqual(t.installs, [], 'installation must not start before the availability notice is sent');
        const release = t.replyGate.splice(0);
        release.forEach(fn => fn());
        await step1;
        assert.deepEqual(t.installs, [], 'installation waits for the delivered availability notice');
        assert.equal(t.notifications.length, 2);

        // The next tick starts the automatic installation; replies flow freely.
        t.handlers.notify = () => ({ ok: true, status: 'queued' });
        for (let i = 0; i < 8; i++) {
            const pending = t.step(1000);
            await flush();
            let settled = false;
            pending.then(() => { settled = true; });
            for (let n = 0; n < 12 && !settled && t.replyGate.length; n++) {
                const release2 = t.replyGate.splice(0);
                release2.forEach(fn => fn());
                await flush();
            }
            await pending;
            if (t.mod.taskStatus().task && t.mod.taskStatus().task.status === 'completed') break;
        }
        assert.deepEqual(t.installs, ['app-a', 'tool-b', 'store-app']);
        const task = t.mod.taskStatus().task;
        assert.equal(task.status, 'completed');
        assert.equal(task.installedCount, 3);
        const availability = t.notifications.filter(item => String(item.id).indexOf('msn-upd-') === 0);
        assert.equal(availability.length, 2, 'availability notice goes to both targets once');
        for (const notice of availability) {
            assert.equal(notice.segments[0].text, 'Sú dostupné 3 aktualizácie.');
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.durationMs, 3000);
        }
        const progress = t.notifications.filter(item => String(item.id).indexOf('msn-progress') === 0);
        assert.equal(progress.length, 6);
        const progressTexts = Array.from(new Set(progress.map(item => item.segments[0].text))).sort();
        assert.deepEqual(progressTexts, [
            'Inštaluje sa aplikácia: App A',
            'Inštaluje sa aplikácia: Store',
            'Inštaluje sa nástroj: Tool B'
        ]);
        for (const notice of progress) {
            assert.equal(notice.durationMs, 3000);
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.id.indexOf('-kombi') >= 0 || notice.id.indexOf('-hud') >= 0, true);
        }
        const completion = t.notifications.filter(item => String(item.id).indexOf('msn-done') === 0);
        assert.equal(completion.length, 2);
        assert.equal(completion[0].segments[0].text, 'Všetky aplikácie a nástroje boli úspešne nainštalované.');
        assert.equal(completion[0].segments[0].blinkMs, 0);
        assert.equal(completion[0].durationMs, 3000);
        assert.equal(completion[1].durationMs, completion[0].durationMs);
        assert.equal(completion[1].segments[0].blinkMs, 0);
        const saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.equal(saved.task.partial, false);
        assert.equal(JSON.parse(fs.readFileSync(t.stateFile, 'utf8')).status, 'installed');
        await t.cleanup();
    }

    // 2c. Automatic installation ON without any enabled notification target:
    //     the availability notice is skipped and installation still proceeds.
    {
        const t = makeEnv({
            settings: { automaticInstall: true, targets: [], notifyUpdates: false },
            components: [component('tool-b', { kind: 'tool', title: 'Tool B' })]
        });
        t.writeOnline();
        await t.start();
        await runTicks(t, 6);
        assert.deepEqual(t.installs, ['tool-b']);
        assert.equal(t.mod.taskStatus().task.status, 'completed');
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(line => /update notification skipped cycle=/.test(line)));
        await t.cleanup();
    }

    // 2b. Legacy blocked task (0.3.7 stopped after Updater/Uplink was briefly
    //     offline) resumes after service restart, verifies the installed
    //     dependency, skips it and installs the remaining component.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-auto-legacy-'));
        fs.writeFileSync(path.join(dir, 'store-notify-test-state.json'), JSON.stringify({
            version: 3, bootId: 'boot-1', cycleId: 'cycle-legacy', wake: false,
            wakeOffsetMs: 0, minCheckedAt: 4000000, minLeaseUpdatedMs: 0,
            checkedAt: CHECKED_AT, updateCount: 2, status: 'blocked',
            sentTargets: [], savedAt: 5000000
        }));
        fs.writeFileSync(path.join(dir, 'task-state.json'), JSON.stringify({
            version: 1,
            task: {
                cycleId: 'cycle-legacy', bootId: 'boot-1', wake: false,
                createdAt: 5000000, updatedAt: 5001000, status: 'blocked',
                reason: 'updater-unstable: updater offline',
                targets: [
                    { id: 'mgu-uplink', kind: 'tool', title: 'Internet uplink', source: 's1',
                        fromVersion: '0.7.29', targetVersion: '0.7.30', status: 'requested',
                        error: null, attempts: 1, requestedAt: 5000500, completedAt: null },
                    { id: 'tool-b', kind: 'tool', title: 'Tool B', source: 's1',
                        fromVersion: '1.0.0', targetVersion: '2.0.0', status: 'pending',
                        error: null, attempts: 0, requestedAt: null, completedAt: null }
                ],
                currentId: null, verificationPending: false,
                availabilityNotice: { id: 'msn-avail-old', sentTargets: ['kombi', 'hud'], done: true, lastAttemptAt: 5000600 },
                completionNotice: null, recovery: null,
                installedCount: 0, failedCount: 0, total: 2, partial: false
            },
            pendingRestart: null, savedAt: 5001000
        }));
        const t = makeEnv({
            dir,
            settings: { automaticInstall: true },
            components: [
                component('mgu-uplink', { kind: 'tool', title: 'Internet uplink', installed: '0.7.30', status: 'installed' }),
                component('tool-b', { kind: 'tool', title: 'Tool B' })
            ]
        });
        t.writeOnline();
        t.handlers.updater = () => updaterState(t.envState.components.map(item => Object.assign({}, item)));
        await t.start();
        await runTicks(t, 6);
        assert.deepEqual(t.installs, ['tool-b']);
        const saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 2);
        assert.ok(t.logs.some(line => /automatic install resuming after restart cycle=cycle-legacy/.test(line)));
        assert.equal(t.notifications.some(item => String(item.id).indexOf('msn-avail') === 0), false);
        assert.equal(JSON.parse(fs.readFileSync(t.stateFile, 'utf8')).status, 'installed');
        await t.cleanup();
    }

    // 3. Required restart with automatic restart OFF: pending restart persists
    //    in task-state.json, the exact localized blinking notice goes to both
    //    targets once, is deduplicated across wake cycles, and closes only
    //    after the reboot is verified.
    {
        const t = makeEnv({
            settings: { automaticInstall: true, automaticRestart: false },
            components: [component('tool-b', { kind: 'tool', title: 'Tool B' })]
        });
        t.writeOnline();
        await t.rendererUp();
        t.handlers.install = async (id, state) => {
            const row = state.components.find(item => item.id === id);
            row.installed = row.version;
            row.status = 'installed';
            row.pendingReboot = true;
            return updaterState(state.components.map(item => Object.assign({}, item)));
        };
        await t.start();
        await runTicks(t, 6);
        const restartNotices = t.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0);
        assert.equal(restartNotices.length, 2, 'one notice per target, issued simultaneously');
        assert.deepEqual(restartNotices.map(item => item.target).sort(), ['hud', 'kombi']);
        for (const notice of restartNotices) {
            assert.equal(notice.segments[0].text, 'Nutný reštart MGU');
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.durationMs, 3000);
        }
        let saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(saved.task.status, 'completed');
        assert.equal(JSON.parse(fs.readFileSync(t.stateFile, 'utf8')).status, 'installed');
        const countBefore = restartNotices.length;

        // New wake cycle / service restart in the same boot: no duplicate notice.
        const t2 = makeEnv({
            dir: t.dir, bootId: 'boot-1',
            settings: { automaticInstall: true, automaticRestart: false },
            components: [component('tool-b', { kind: 'tool', title: 'Tool B' })]
        });
        t2.envState.components[0].installed = '2.0.0';
        t2.envState.components[0].status = 'installed';
        t2.envState.components[0].pendingReboot = true;
        t2.writeOnline();
        await t2.start();
        await runTicks(t2, 2);
        assert.equal(t2.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 0);
        assert.ok(JSON.parse(fs.readFileSync(t.taskFile, 'utf8')).pendingRestart);
        await t2.cleanup();
        await t.cleanup();

        // New boot after the successful restart: updater no longer reports a
        // pending reboot, so the pending state is closed without another notice.
        // Recreate the directory state because cleanup removed t.dir.
        // (t2.cleanup removed the shared directory; verify before cleanup instead
        // is done below in a separate isolated check.)
        assert.equal(countBefore, 2);
    }

    // 4. After a reboot the pending restart is closed when the actual updater
    //    state confirms the update was applied.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-auto-boot-'));
        const t = makeEnv({ dir, settings: { automaticInstall: true, automaticRestart: false },
            components: [component('tool-b', { kind: 'tool' })] });
        t.writeOnline();
        await t.rendererUp();
        t.handlers.install = async (id, state) => {
            const row = state.components.find(item => item.id === id);
            row.installed = row.version;
            row.status = 'installed';
            row.pendingReboot = true;
            return updaterState(state.components.map(item => Object.assign({}, item)));
        };
        await t.start();
        await runTicks(t, 6);
        assert.ok(JSON.parse(fs.readFileSync(t.taskFile, 'utf8')).pendingRestart);
        try { t.mod.close(); } catch (_) {}
        // New boot, updater state shows the applied update and no pending restart.
        const t2 = makeEnv({ dir, bootId: 'boot-2',
            settings: { automaticInstall: true, automaticRestart: false },
            components: [component('tool-b', { kind: 'tool', installed: '2.0.0', status: 'installed' })] });
        t2.writeOnline();
        await t2.start();
        await runTicks(t2, 4);
        assert.equal(JSON.parse(fs.readFileSync(t2.taskFile, 'utf8')).pendingRestart, null);
        assert.equal(t2.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 0);
        await t2.cleanup();
        await t.cleanup();
    }

    // 5. automaticRestart=true integration: waiting for P notifies without
    //    restarting, deduplicates during polling, then executes exactly once
    //    after P is freshly confirmed.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-auto-gear-'));
        let gear = { valid: true, value: 'D' };
        let restarts = 0;
        const t = makeEnv({
            dir, pendingRebootPollMs: 0,
            settings: { automaticInstall: true, automaticRestart: true, language: 'sk' },
            components: [component('tool-b', { kind: 'tool', title: 'Tool B' })],
            readGear: async () => gear,
            requestRestart: async () => { restarts++; }
        });
        t.writeOnline();
        await t.rendererUp();
        t.handlers.install = async (id, state) => {
            const row = state.components.find(item => item.id === id);
            row.installed = row.version;
            row.status = 'installed';
            row.pendingReboot = true;
            return updaterState(state.components.map(item => Object.assign({}, item)));
        };
        await t.start();
        await runTicks(t, 9);
        const waiting = t.notifications.filter(item => String(item.id).indexOf('msn-waitp') === 0);
        assert.equal(restarts, 0, 'D must wait and not restart');
        assert.equal(waiting.length, 2, 'waiting notice sent to both targets once');
        assert.deepEqual(waiting.map(item => item.target).sort(), ['hud', 'kombi']);
        for (const notice of waiting) {
            assert.equal(notice.segments[0].text, 'Reštart MGU čaká na zaradenie P.');
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.durationMs, 3000);
        }
        assert.equal(t.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 0);
        assert.ok(JSON.parse(fs.readFileSync(t.taskFile, 'utf8')).pendingRestart);
        await runTicks(t, 2);
        assert.equal(t.notifications.filter(item => String(item.id).indexOf('msn-waitp') === 0).length, 2, 'polling is deduplicated');
        gear = { valid: true, value: 'P' };
        await runTicks(t, 2);
        assert.equal(restarts, 1, 'confirmed P executes one restart');
        const rebooting = t.notifications.filter(item => String(item.id).indexOf('msn-reboot') === 0);
        assert.equal(rebooting.length, 2, 'restarting notice sent to both targets once before the restart');
        for (const notice of rebooting) {
            assert.equal(notice.segments[0].text, 'Prebieha reštart MGU.');
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.durationMs, 3000);
        }
        assert.ok(JSON.parse(fs.readFileSync(t.taskFile, 'utf8')).pendingRestart);
        await t.cleanup();
    }

    // 6. A pending restart observed during normal runtime (for example a
    //    Store downgrade) stays dormant: no gear test, notice or restart
    //    until the next MGU boot/wake cycle arms it.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-auto-gate-'));
        let deployEntries = [];
        let restarts = 0;
        const t = makeEnv({
            dir,
            pendingRebootPollMs: 1000,
            settings: { automaticInstall: true, automaticRestart: true, language: 'sk' },
            components: [],
            readDeployPending: () => ({ ok: true, entries: deployEntries }),
            readGear: async () => ({ valid: true, value: 'P' }),
            requestRestart: async () => { restarts++; }
        });
        t.writeOnline();
        await t.rendererUp();
        await t.start();
        await runTicks(t, 2);
        const cycleState = JSON.parse(fs.readFileSync(t.stateFile, 'utf8'));
        assert.equal(cycleState.status, 'none');
        assert.equal(cycleState.fresh, false);

        // External pending reboot appears while the MGU is simply running.
        t.envState.components = [component('tool-x', {
            kind: 'tool', title: 'Tool X', status: 'installed',
            installed: '1.0.0', version: '1.0.0', pendingReboot: true
        })];
        deployEntries = [{ id: 'tool-x', reason: 'recmgr entry takes effect after reboot', boot: 'boot-1' }];
        await runTicks(t, 4);
        let saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.ok(saved.pendingRestart, 'pending restart is recorded');
        assert.equal(saved.pendingRestart.armed, false);
        assert.equal(restarts, 0, 'no restart during normal runtime');
        const restartNoticeIds = t.notifications.filter(item => /^msn-(reboot|restart|waitp)/.test(String(item.id)));
        assert.equal(restartNoticeIds.length, 0, 'no restart or gear notice outside a wake/boot cycle');
        assert.ok(t.logs.some(line => /pending restart waiting for wake or boot cycle=/.test(line)));

        // Next boot is a fresh cycle: the pending restart is armed and P runs it.
        try { t.mod.close(); } catch (_) {}
        const t2 = makeEnv({
            dir,
            bootId: 'boot-2',
            settings: { automaticInstall: true, automaticRestart: true, language: 'sk' },
            components: [component('tool-x', {
                kind: 'tool', title: 'Tool X', status: 'installed',
                installed: '1.0.0', version: '1.0.0', pendingReboot: true
            })],
            readDeployPending: () => ({
                ok: true,
                entries: [{ id: 'tool-x', reason: 'recmgr entry takes effect after reboot', boot: 'boot-2' }]
            }),
            readGear: async () => ({ valid: true, value: 'P' }),
            requestRestart: async () => { restarts++; }
        });
        t2.writeOnline();
        await t2.start();
        await runTicks(t2, 3);
        assert.equal(restarts, 1, 'the fresh boot cycle processes the pending restart after the gear test');
        saved = JSON.parse(fs.readFileSync(t2.taskFile, 'utf8'));
        assert.equal(saved.pendingRestart.armed, true);
        const rebooting = t2.notifications.filter(item => String(item.id).indexOf('msn-reboot') === 0);
        assert.equal(rebooting.length, 2);
        for (const notice of rebooting) assert.equal(notice.segments[0].text, 'Prebieha reštart MGU.');
        await t2.cleanup();
        await t.cleanup();
    }

    console.log('Background Tool automatic install integration checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
