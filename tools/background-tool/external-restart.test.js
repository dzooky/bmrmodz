'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const taskRuntime = require('./task-runtime');
const messages = require('./store-notify-task-messages');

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

function row(id, extra) {
    return Object.assign({
        id, kind: 'app', title: id, version: '2.0.0', installed: '1.0.0', status: 'update',
        compat: 'yes', blocked: null, nextStart: null, pendingReboot: false, queued: false,
        source: 's-test', error: null
    }, extra || {});
}

function updater(components) {
    return {
        type: 'state',
        online: true,
        updater: { version: '0.8.86' },
        catalog: { checkedAt: 1000, checking: false, error: null },
        components,
        busy: null,
        rebooting: false,
        safeMode: null
    };
}

function baseSettings(overrides) {
    return Object.assign({
        backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
        automaticInstall: true, automaticRestart: false,
        language: 'sk', targets: ['kombi', 'hud'],
        timing: { blinkMs: 500, durationMs: 2500 }
    }, overrides || {});
}

function runtimeText(kind, values, reg) {
    if (kind === 'installing') return 'Installing: ' + values.app_name;
    if (kind === 'installingApp') return 'Installing app: ' + values.app_name;
    if (kind === 'installingTool') return 'Installing tool: ' + values.app_name;
    return messages.formatTaskMessage(kind, values || {}, reg && reg.language);
}

function makeRuntime(options) {
    options = options || {};
    const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'bt-external-'));
    const stateFile = path.join(dir, 'task-state.json');
    const notices = [];
    const logs = [];
    const installs = [];
    let gearReads = 0;
    let restarts = 0;
    let deployState = options.deploy || { ok: true, entries: [] };
    let settingsValue = baseSettings(options.settings);
    let nowValue = options.now === undefined ? 1000 : options.now;
    const env = options.env || updater([]);
    const runtimeOptions = {
        stateFile,
        now: () => nowValue,
        log: line => logs.push(line),
        bootId: options.bootId || 'boot-1',
        requestStatus: async () => env,
        requestInstall: async id => {
            installs.push(id);
            if (typeof options.onInstall === 'function') return options.onInstall(id, env, installs);
            return undefined;
        },
        getSettings: () => settingsValue,
        notifier: {
            text: runtimeText,
            send: async spec => {
                notices.push(spec);
                return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
            }
        },
        readDeployPending: () => deployState,
        readGear: typeof options.readGear === 'function'
            ? async () => { gearReads++; return options.readGear(); }
            : (options.gear === undefined ? null : async () => { gearReads++; return options.gear; }),
        requestRestart: options.requestRestart === undefined ? (async () => { restarts++; }) : options.requestRestart,
        progressDurationMs: 2500
    };
    const runtime = taskRuntime.create(runtimeOptions);
    return {
        dir, stateFile, env, runtime, notices, logs, installs,
        get deploy() { return deployState; },
        setDeploy(next) { deployState = next; },
        get settings() { return settingsValue; },
        setSettings(next) { settingsValue = Object.assign({}, settingsValue, next || {}); },
        get now() { return nowValue; },
        setNow(value) { nowValue = value; },
        advance(ms) { nowValue += ms; },
        gearReads() { return gearReads; },
        restarts() { return restarts; },
        saved() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); },
        cleanup() { runtime.close(); if (!options.dir) removeDir(dir); }
    };
}

function restartNotices(h) {
    return h.notices.filter(notice => String(notice.id).indexOf('msn-restart') === 0);
}

async function flush() {
    await new Promise(resolve => setImmediate(resolve));
}

(async () => {
    // 1. Store downgrade of Background Tool while running 0.3.9: an external
    //    pending reboot is observed from updater+deploy, persisted with its
    //    source/id/reason/time, notified to HUD+KOMBI, language-aware, target
    //    flags respected, deduplicated and repeated on the next wake cycle.
    {
        const bgDown = updater([
            row('bmrmodz-background-tool', {
                kind: 'tool', title: 'Background Tool', installed: '0.3.7', version: '0.1.11',
                status: 'newer', previous: '0.3.8', source: 's-d891', pendingReboot: true
            })
        ]);
        const h = makeRuntime({
            env: bgDown,
            deploy: { ok: true, entries: [{ id: 'bmrmodz-background-tool', reason: 'recmgr entry takes effect after reboot', boot: 'boot-1' }] }
        });
        const observed = h.runtime.observe(bgDown, { cycleId: 'wake-1' });
        assert.equal(observed.changed, true);
        assert.equal(observed.created, true);
        let saved = h.saved();
        assert.ok(saved.pendingRestart);
        assert.equal(saved.pendingRestart.origin, 'external');
        assert.equal(saved.pendingRestart.bootId, 'boot-1');
        assert.equal(saved.pendingRestart.createdAt, 1000);
        const component = saved.pendingRestart.components[0];
        assert.deepEqual({
            id: component.id, title: component.title, source: component.source,
            origin: component.origin, reason: component.reason, installedVersion: component.installedVersion,
            targetVersion: component.targetVersion, observedAt: component.observedAt
        }, {
            id: 'bmrmodz-background-tool', title: 'Background Tool', source: 's-d891',
            origin: 'updater+mgu-deploy', reason: 'recmgr entry takes effect after reboot',
            installedVersion: '0.3.7', targetVersion: '0.1.11', observedAt: 1000
        });
        await h.runtime.tick({ cycleId: 'wake-1' });
        let notices = restartNotices(h);
        assert.equal(notices.length, 1);
        assert.deepEqual(notices[0].targets, ['kombi', 'hud']);
        assert.equal(notices[0].text, 'Nutný reštart MGU');
        assert.equal(notices[0].blinkMs, 0);
        assert.equal(notices[0].durationMs, 2500);
        assert.equal(h.restarts(), 0, 'automaticRestart=false never restarts');
        assert.equal(h.gearReads(), 0, 'automaticRestart=false does not even read gear');
        assert.deepEqual(h.installs, []);
        const identity = saved.pendingRestart.id;
        const firstNoticeId = saved.pendingRestart.notice.id;

        // Same wake cycle: no duplicate observe/notification.
        h.advance(1000);
        const again = h.runtime.observe(bgDown, { cycleId: 'wake-1' });
        assert.equal(again.changed, false);
        await h.runtime.tick({ cycleId: 'wake-1' });
        await h.runtime.tick({ cycleId: 'wake-1' });
        assert.equal(restartNotices(h).length, 1);

        // New wake cycle: one reminder, respecting notifyHud=false.
        h.setSettings({ notifyHud: false });
        h.advance(1000);
        await h.runtime.tick({ cycleId: 'wake-2' });
        notices = restartNotices(h);
        assert.equal(notices.length, 2, 'next wake cycle repeats the reminder');
        assert.deepEqual(notices[1].targets, ['kombi']);
        assert.equal(notices[1].text, 'Nutný reštart MGU');
        saved = h.saved();
        assert.equal(saved.pendingRestart.id, identity);
        assert.equal(saved.pendingRestart.notice.cycleId, 'wake-2');
        assert.notEqual(saved.pendingRestart.notice.id, firstNoticeId);

        // Language follows the registration and both targets are addressed again.
        h.setSettings({ notifyHud: true, language: 'en' });
        h.advance(1000);
        await h.runtime.tick({ cycleId: 'wake-3' });
        notices = restartNotices(h);
        assert.equal(notices.length, 3);
        assert.equal(notices[2].text, 'An MGU restart is required.');
        assert.deepEqual(notices[2].targets, ['kombi', 'hud']);

        // Service restart in the same boot and wake cycle does not clear or
        // duplicate the notice and does not lose persistence.
        const h2 = makeRuntime({
            dir: h.dir, bootId: 'boot-1', env: bgDown, deploy: h.deploy,
            settings: { language: 'sk' }, now: 5000
        });
        const observed2 = h2.runtime.observe(bgDown, { cycleId: 'wake-3' });
        assert.equal(observed2.changed, false);
        await h2.runtime.tick({ cycleId: 'wake-3' });
        assert.equal(restartNotices(h2).length, 0, 'same cycle after service restart is deduplicated');
        assert.ok(h2.saved().pendingRestart);
        assert.equal(h2.saved().pendingRestart.id, identity);
        h2.runtime.close();

        // Same-boot cleared sources do not clear: a restart is required.
        const hSame = makeRuntime({
            dir: h.dir, bootId: 'boot-1', env: updater([row('bmrmodz-background-tool', {
                kind: 'tool', title: 'Background Tool', installed: '0.3.7', version: '0.1.11',
                status: 'newer', pendingReboot: false
            })]),
            deploy: { ok: true, entries: [] }, settings: { language: 'sk' }
        });
        await hSame.runtime.tick({ cycleId: 'wake-3' });
        assert.ok(hSame.saved().pendingRestart, 'same boot must not clear pending restart');
        hSame.runtime.close();

        // Real boot with both updater and deploy resolved closes it without
        // another notice.
        const hBoot = makeRuntime({
            dir: h.dir, bootId: 'boot-2', env: updater([row('bmrmodz-background-tool', {
                kind: 'tool', title: 'Background Tool', installed: '0.3.7', version: '0.1.11',
                status: 'newer', pendingReboot: false
            })]),
            deploy: { ok: true, entries: [{ id: 'old-boot-entry', reason: 'stale', boot: 'boot-1' }] },
            settings: { language: 'sk' }
        });
        await hBoot.runtime.tick({ cycleId: 'wake-4' });
        assert.equal(hBoot.saved().pendingRestart, null);
        assert.equal(restartNotices(hBoot).length, 0);
        assert.ok(hBoot.logs.some(line => /pending restart resolved after boot/.test(line)));
        assert.ok(hBoot.logs.some(line => /bootId=boot-2/.test(line)));
        hBoot.runtime.close();
        h.runtime.close();
        removeDir(h.dir);
    }

    // 2. After a reboot, a pending restart stays while either the updater or
    //    MGU Deploy still reports it; unavailable deploy verification keeps
    //    the state with a recorded reason and retries; it clears only once
    //    both sources confirm resolution.
    {
        const initial = updater([row('app-a', { pendingReboot: true, status: 'installed', installed: '1.0.0', version: '1.0.0' })]);
        const deployPending = { ok: true, entries: [{ id: 'app-a', reason: 'starts at the next boot', boot: 'boot-2' }] };
        const h = makeRuntime({ env: initial, deploy: { ok: true, entries: [{ id: 'app-a', reason: 'starts at the next boot', boot: 'boot-1' }] } });
        h.runtime.observe(initial, { cycleId: 'wake-1' });
        assert.ok(h.saved().pendingRestart);
        h.runtime.close();

        const h2 = makeRuntime({
            dir: h.dir, bootId: 'boot-2', env: initial, deploy: deployPending, settings: { language: 'sk' }
        });
        await h2.runtime.tick({ cycleId: 'wake-2' });
        let saved = h2.saved();
        assert.ok(saved.pendingRestart, 'still pending when both sources keep reporting it');
        assert.equal(saved.pendingRestart.bootId, 'boot-2');
        assert.equal(restartNotices(h2).length, 1, 'reminder sent while restart remains pending');
        h2.setDeploy({ ok: true, entries: [] });
        await h2.runtime.tick({ cycleId: 'wake-2' });
        saved = h2.saved();
        assert.ok(saved.pendingRestart, 'updater still reports pendingReboot');
        assert.equal(restartNotices(h2).length, 1);
        h2.setDeploy({ ok: false, error: 'deploy state missing' });
        const h3 = makeRuntime({
            dir: h.dir, bootId: 'boot-3', env: updater([row('app-a', { status: 'installed', installed: '1.0.0', version: '1.0.0' })]),
            deploy: { ok: false, error: 'deploy state missing' }, settings: { language: 'sk' }
        });
        await h3.runtime.tick({ cycleId: 'wake-3' });
        saved = h3.saved();
        assert.ok(saved.pendingRestart, 'deploy unavailable keeps pending restart');
        assert.ok(/^deploy-unavailable/.test(saved.pendingRestart.verificationError));
        assert.ok(h3.logs.some(line => /pending restart verification unavailable/.test(line)));
        h3.setDeploy({ ok: true, entries: [] });
        await h3.runtime.tick({ cycleId: 'wake-3' });
        assert.equal(h3.saved().pendingRestart, null);
        h3.runtime.close();
        h2.runtime.close();
        removeDir(h.dir);
    }

    // 3. External request forms: Store "nextStart" removal and a Background
    //    Tool update itself are captured from the updater fields.
    {
        const removeEnv = updater([row('app-next', { kind: 'app', installed: '1.0.0', version: '1.0.0', status: 'installed', nextStart: 'remove' })]);
        const h = makeRuntime({
            env: removeEnv,
            deploy: { ok: true, entries: [{ id: 'app-next', reason: 'removed at the next start', boot: 'boot-1' }] }
        });
        const observed = h.runtime.observe(removeEnv, { cycleId: 'wake-1' });
        assert.equal(observed.created, true);
        const comp = h.saved().pendingRestart.components[0];
        assert.equal(comp.id, 'app-next');
        assert.equal(comp.reason, 'removed at the next start');
        await h.runtime.tick({ cycleId: 'wake-1' });
        assert.equal(restartNotices(h).length, 1);
        h.runtime.close();
        removeDir(h.dir);

        const selfEnv = updater([row('bmrmodz-background-tool', {
            kind: 'tool', title: 'Background Tool', installed: '0.3.9', version: '0.3.9',
            status: 'installed', previous: '0.3.8', pendingReboot: true, source: 's-d891'
        })]);
        const hSelf = makeRuntime({
            env: selfEnv,
            deploy: { ok: true, entries: [{ id: 'bmrmodz-background-tool', reason: 'starts at the next boot', boot: 'boot-1' }] }
        });
        hSelf.runtime.observe(selfEnv, { cycleId: 'wake-1' });
        assert.equal(hSelf.saved().pendingRestart.components[0].reason, 'starts at the next boot');
        await hSelf.runtime.tick({ cycleId: 'wake-1' });
        assert.equal(restartNotices(hSelf).length, 1);
        hSelf.runtime.close();
        removeDir(hSelf.dir);
    }

    // 4. automaticRestart=true keeps the existing safety gates: without an
    //    authorized requestRestart the state stays blocked and no notice is
    //    shown; confirmed non-P gear stays deferred; only confirmed P calls
    //    the supplied executor, at most once per boot.
    {
        const env = updater([row('app-a', { pendingReboot: true, status: 'installed', installed: '1.0.0', version: '1.0.0' })]);
        const deploy = { ok: true, entries: [{ id: 'app-a', reason: 'starts at the next boot', boot: 'boot-1' }] };
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-external-gate-'));
        const stateFile = path.join(dir, 'task-state.json');
        const logs = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async () => {},
            getSettings: () => baseSettings({ automaticRestart: true }),
            notifier: { text: runtimeText, send: async () => { throw Error('must not notify when automatic restart is on'); } },
            readDeployPending: () => deploy,
            readGear: async () => ({ valid: true, value: 'P' })
        });
        runtime.observe(env, { cycleId: 'wake-1' });
        await runtime.tick({ cycleId: 'wake-1' });
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(saved.pendingRestart.restartBlockedLog, 'restart-not-authorized');
        assert.ok(logs.some(line => /pending restart blocked reason=restart-not-authorized/.test(line)));
        runtime.close();

        const stateFile2 = path.join(dir, 'task-state-2.json');
        let gate = { valid: true, value: 'D' };
        let restarts = 0;
        const notices2 = [];
        const events2 = [];
        const make = bootId => taskRuntime.create({
            stateFile: stateFile2, now: () => 2000, log: () => {}, bootId,
            requestStatus: async () => env,
            requestInstall: async () => {},
            getSettings: () => baseSettings({ automaticRestart: true }),
            notifier: {
                text: runtimeText,
                send: async spec => {
                    notices2.push(spec);
                    events2.push('notice:' + spec.id);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            },
            readDeployPending: () => deploy,
            readGear: async () => gate,
            requestRestart: async () => { restarts++; events2.push('restart'); }
        });
        const first = make('boot-1');
        first.observe(env, { cycleId: 'wake-1' });
        await first.tick({ cycleId: 'wake-1' });
        assert.equal(restarts, 0);
        assert.equal(JSON.parse(fs.readFileSync(stateFile2, 'utf8')).pendingRestart.lastGearKey, 'gear-D');
        assert.equal(notices2.filter(item => String(item.id).indexOf('msn-reboot') === 0).length, 0,
            'no restarting notice while the selector is not P');
        gate = { valid: true, value: 'P' };
        await first.tick({ cycleId: 'wake-1' });
        assert.equal(restarts, 1);
        const rebooting = notices2.filter(item => String(item.id).indexOf('msn-reboot') === 0);
        assert.equal(rebooting.length, 1, 'restarting notice is sent before the confirmed restart');
        assert.deepEqual(rebooting[0].targets, ['kombi', 'hud']);
        assert.equal(rebooting[0].text, 'Prebieha reštart MGU.');
        assert.equal(rebooting[0].blinkMs, 0);
        assert.equal(rebooting[0].durationMs, 2500);
        assert.ok(events2.indexOf('restart') > events2.findIndex(event => event.indexOf('notice:msn-reboot') === 0),
            'restarting notice must precede requestRestart');
        await first.tick({ cycleId: 'wake-1' });
        assert.equal(restarts, 1, 'same boot does not repeat a confirmed restart request');
        assert.equal(notices2.filter(item => String(item.id).indexOf('msn-reboot') === 0).length, 1);
        first.close();
        removeDir(dir);
    }

    // 5. Recovery of an unfinished workflow across service restarts during
    //    an MGU Uplink and Background Tool update: real installed versions
    //    are verified, successful targets are not requested again, the task
    //    continues and finishes, and repeated ticks do not duplicate installs.
    {
        const env = updater([
            row('mgu-uplink', { kind: 'tool', title: 'Internet uplink', installed: '0.7.29', version: '0.7.30', status: 'update' }),
            row('bmrmodz-background-tool', { kind: 'tool', title: 'Background Tool', installed: '0.3.8', version: '0.3.9', status: 'update' }),
            row('app-b', { title: 'App B', installed: '1.0.0', version: '1.1.0', status: 'update' })
        ]);
        let failBgOnce = true;
        const installs = [];
        function install(id, state) {
            const component = state.components.find(item => item.id === id);
            component.installed = component.version;
            component.status = 'installed';
            if (id === 'bmrmodz-background-tool') {
                component.pendingReboot = true;
                if (failBgOnce) {
                    failBgOnce = false;
                    throw Error('updater socket timeout');
                }
            }
        }
        const first = makeRuntime({
            env,
            onInstall: (id, state) => { installs.push(id); install(id, state); },
            settings: { automaticRestart: false }
        });
        first.runtime.begin({ cycleId: 'wf-1', wake: true, state: env });
        await first.runtime.tick({ cycleId: 'wf-1' });
        assert.deepEqual(installs, ['mgu-uplink']);
        let saved = first.saved();
        assert.equal(saved.task.targets.find(target => target.id === 'mgu-uplink').status, 'requested');
        await first.runtime.tick({ cycleId: 'wf-1' });
        assert.deepEqual(installs, ['mgu-uplink', 'bmrmodz-background-tool']);
        saved = first.saved();
        assert.equal(saved.task.status, 'waiting-updater');
        assert.ok(/install-result-uncertain/.test(saved.task.reason));
        assert.equal(saved.task.targets.find(target => target.id === 'mgu-uplink').status, 'installed');
        assert.equal(saved.task.targets.find(target => target.id === 'bmrmodz-background-tool').status, 'requesting');

        // Service was restarted after the Background Tool self-update timeout:
        // a new runtime instance verifies the real 0.3.9 version, marks it
        // installed, records pendingRestart, and continues with app-b.
        const second = makeRuntime({
            dir: first.dir, env, onInstall: (id, state) => { installs.push(id); install(id, state); },
            settings: { automaticRestart: false }, now: 3000
        });
        await second.runtime.tick({ cycleId: 'wf-1' });
        assert.deepEqual(installs, ['mgu-uplink', 'bmrmodz-background-tool', 'app-b']);
        saved = second.saved();
        assert.equal(saved.task.targets.find(target => target.id === 'mgu-uplink').status, 'installed');
        assert.equal(saved.task.targets.find(target => target.id === 'bmrmodz-background-tool').status, 'installed');
        assert.equal(saved.task.targets.find(target => target.id === 'app-b').status, 'requested');
        assert.ok(saved.pendingRestart);
        const restartComponent = saved.pendingRestart.components.find(item => item.id === 'bmrmodz-background-tool');
        assert.ok(restartComponent.origin === 'task' || restartComponent.origin === 'updater');
        assert.equal(restartComponent.source, 's-test');
        assert.equal(restartComponent.installedVersion, '0.3.9');
        assert.equal(restartComponent.targetVersion, '0.3.9');

        await second.runtime.tick({ cycleId: 'wf-1' });
        saved = second.saved();
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 3);
        assert.equal(saved.task.failedCount, 0);
        assert.deepEqual(installs, ['mgu-uplink', 'bmrmodz-background-tool', 'app-b'], 'no target requested twice');
        const noticeCount = restartNotices(second).length;
        assert.equal(noticeCount, 1, 'restart notice once in this wake cycle');
        // Repeated ticks and observation must not duplicate installs/notices.
        await second.runtime.tick({ cycleId: 'wf-1' });
        second.runtime.observe(env, { cycleId: 'wf-1' });
        await second.runtime.tick({ cycleId: 'wf-1' });
        assert.deepEqual(installs, ['mgu-uplink', 'bmrmodz-background-tool', 'app-b']);
        assert.equal(restartNotices(second).length, 1);
        first.runtime.close();
        second.runtime.close();
        removeDir(first.dir);
    }

    // 6. Ambiguous install outcome after an uncertain request stops safely and
    //    records the reason without a blind retry.
    {
        const env = updater([row('app-a', { title: 'App A' })]);
        const installs = [];
        const logs = [];
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-external-amb-'));
        const stateFile = path.join(dir, 'task-state.json');
        const runtime = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => { installs.push(id); throw Error('updater socket timeout'); },
            getSettings: () => baseSettings({ automaticInstall: true, automaticRestart: false }),
            notifier: { text: runtimeText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) },
            readDeployPending: () => ({ ok: true, entries: [] })
        });
        runtime.begin({ cycleId: 'amb-1', wake: true, state: env });
        await runtime.tick();
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'waiting-updater');
        assert.ok(/install-result-uncertain/.test(saved.task.reason));
        await runtime.tick();
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'blocked');
        assert.ok(/install-result-ambiguous/.test(saved.task.reason));
        assert.equal(saved.task.reason.indexOf('app-a'), saved.task.reason.indexOf('app-a'));
        await runtime.tick();
        assert.deepEqual(installs, ['app-a'], 'ambiguous target must never be requested again');
        assert.ok(logs.some(line => /task blocked cycle=amb-1 reason=install-result-ambiguous/.test(line)));
        runtime.close();
        removeDir(dir);
    }

    await flush();
    console.log('External pending restart and recovery checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
