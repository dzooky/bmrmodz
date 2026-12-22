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

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

function row(id, extra) {
    return Object.assign({
        id, kind: 'app', title: id, version: '2.0.0', installed: '1.0.0', status: 'update',
        compat: 'yes', blocked: null, nextStart: null, pendingReboot: false, queued: false,
        source: 's1', error: null
    }, extra || {});
}

function updater(components, extra) {
    return Object.assign({
        type: 'state',
        online: true,
        updater: { version: '0.8.86' },
        catalog: { checkedAt: 1000, checking: false, error: null },
        components,
        busy: null,
        rebooting: false,
        safeMode: null
    }, extra || {});
}

function makeSettings(overrides) {
    return Object.assign({
        backgroundUpdates: true,
        automaticInstall: true,
        automaticRestart: false,
        notifyUpdates: true,
        language: 'sk',
        targets: ['kombi', 'hud'],
        timing: { blinkMs: 0, durationMs: 3000 }
    }, overrides || {});
}

function taskText(kind, values, reg) {
    if (kind === 'available') return (values.count + ' updates');
    if (kind === 'installing') return 'Installing: ' + values.app_name;
    if (kind === 'installingApp') return 'Installing app: ' + values.app_name;
    if (kind === 'installingTool') return 'Installing tool: ' + values.app_name;
    return messages.formatTaskMessage(kind, values || {}, reg && reg.language);
}

function makeHarness(options) {
    options = options || {};
    const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-'));
    const stateFile = path.join(dir, 'task-state.json');
    const notices = [];
    const installs = [];
    const logs = [];
    let settings = makeSettings(options.settings);
    let wall = options.now === undefined ? 5000 : options.now;
    const env = options.updater || updater([]);
    const runtimeOptions = {
        stateFile,
        now: () => wall,
        log: line => logs.push(line),
        bootId: options.bootId === undefined ? 'boot-1' : options.bootId,
        requestStatus: options.requestStatus || (async () => env),
        requestInstall: options.requestInstall || (async id => { installs.push(id); }),
        getSettings: () => settings,
        notifier: {
            text: (kind, values, reg) => {
                if (kind === 'available') return (values.count + ' updates');
                if (kind === 'installing') return 'Installing: ' + values.app_name;
                if (kind === 'installingApp') return 'Installing app: ' + values.app_name;
                if (kind === 'installingTool') return 'Installing tool: ' + values.app_name;
                if (kind === 'restartRequired') return messages.formatTaskMessage('restartRequired', {}, reg && reg.language);
                if (kind === 'restartWaitingP') return messages.formatTaskMessage('restartWaitingP', {}, reg && reg.language);
                if (kind === 'completed') return messages.formatTaskMessage('completed', {}, reg && reg.language);
                if (kind === 'error') return messages.formatTaskMessage('error', {}, reg && reg.language);
                return kind;
            },
            send: options.send || (async spec => {
                notices.push(spec);
                return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
            })
        },
        readGear: options.readGear || null,
        requestRestart: options.requestRestart || null,
        progressDurationMs: options.progressDurationMs,
        readDeployPending: options.readDeployPending || (() => ({ ok: true, entries: [] })),
        stateDir: dir
    };
    const runtime = taskRuntime.create(runtimeOptions);
    return {
        dir, stateFile, env, runtime, notices, installs, logs,
        now: () => wall,
        advance(ms) { wall += ms; },
        setSettings(next) { settings = Object.assign({}, settings, next || {}); },
        setState(next) { Object.assign(env, next); },
        stateFileJson() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); },
        cleanup() { runtime.close(); if (!options.dir) removeDir(dir); }
    };
}

async function tickUntil(h, predicate, max) {
    const limit = max || 20;
    for (let i = 0; i < limit; i++) {
        await h.runtime.tick();
        await flush();
        if (predicate()) return true;
        h.advance(1000);
    }
    return false;
}

(async () => {
    // 1. Every updatable component kind is selected, the Store last, and the
    //    sequential download -> verify -> install flow waits for the updater
    //    to become idle before requesting the next component.
    {
        const components = [
            row('robertn_store', { title: 'Store', source: 'store' }),
            row('lib-a', { kind: 'library', title: 'Library' }),
            row('tool-a', { kind: 'tool', title: 'Tool' }),
            row('app-a', { title: 'App' }),
            row('blocked', { blocked: 'held' }),
            row('incompatible', { compat: 'no' }),
            row('next-start', { nextStart: 'install' }),
            row('available-only', { status: 'available', installed: null })
        ];
        const targets = taskRuntime.collectTargets(updater(components));
        assert.deepEqual(targets.map(target => target.id), ['lib-a', 'tool-a', 'app-a', 'robertn_store']);
        assert.equal(targets[0].kind, 'library');
        assert.deepEqual(taskRuntime.collectTargets(updater(null)), null);

        const h = makeHarness();
        h.env.components = components.filter(component =>
            ['lib-a', 'tool-a', 'app-a', 'robertn_store'].indexOf(component.id) >= 0);
        const phases = [];
        const requestInstall = async id => {
            h.installs.push(id);
            phases.push('download:' + id);
            // The workflow must be persisted before the install request is sent.
            const snapshot = JSON.parse(fs.readFileSync(h.stateFile, 'utf8'));
            assert.equal(snapshot.task.status, 'running');
            assert.equal(snapshot.task.currentId, id);
            assert.equal(snapshot.task.targets.find(target => target.id === id).status, 'requesting');
            h.env.busy = { id, op: 'install', phase: 'download' };
            // Simulate an asynchronous updater: finish only when the test
            // explicitly completes the component after its verify/install.
            h.pending = id;
        };
        h.runtime = taskRuntime.create({
            stateFile: h.stateFile, now: h.now, log: line => h.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => h.env,
            requestInstall,
            getSettings: () => makeSettings(),
            notifier: {
                text: taskText,
                send: async spec => { h.notices.push(spec); return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() }; }
            }
        });
        const started = h.runtime.begin({ cycleId: 'cycle-1', wake: true, state: h.env });
        assert.equal(started.started, true);
        assert.deepEqual(started.targets, ['lib-a', 'tool-a', 'app-a', 'robertn_store']);
        await h.runtime.tick();
        assert.deepEqual(h.installs, ['lib-a']);
        assert.equal(h.env.busy.id, 'lib-a');
        // Busy mid-download/verify/install: no next component is requested.
        h.env.busy = { id: 'lib-a', op: 'install', phase: 'verify' };
        phases.push('verify:lib-a');
        await h.runtime.tick();
        assert.deepEqual(h.installs, ['lib-a']);
        h.env.busy = { id: 'lib-a', op: 'install', phase: 'install' };
        phases.push('install:lib-a');
        await h.runtime.tick();
        assert.deepEqual(h.installs, ['lib-a']);
        // Actual state now shows lib-a installed and the updater idle.
        h.env.busy = null;
        h.env.components.find(component => component.id === 'lib-a').installed = '2.0.0';
        h.env.components.find(component => component.id === 'lib-a').status = 'installed';
        await h.runtime.tick();
        assert.deepEqual(h.installs, ['lib-a', 'tool-a']);
        const progress = h.notices.filter(notice => String(notice.id).indexOf('msn-progress') === 0);
        assert.ok(progress.length >= 2);
        assert.ok(progress.every(notice => notice.durationMs === 3000));
        assert.ok(progress.every(notice => notice.blinkMs === 0));
        // Complete the remaining components one by one.
        for (const id of ['tool-a', 'app-a', 'robertn_store']) {
            h.env.busy = null;
            const component = h.env.components.find(item => item.id === id);
            component.installed = '2.0.0';
            component.status = 'installed';
            await h.runtime.tick();
        }
        await h.runtime.tick();
        const saved = h.stateFileJson();
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 4);
        assert.equal(saved.task.failedCount, 0);
        assert.equal(saved.task.partial, false);
        assert.equal(fs.statSync(h.stateFile).mode & 0o777, 0o600);
        // automaticInstall ON shows individual progress only, never the
        // aggregate update-count availability notification.
        const availability = h.notices.find(notice => String(notice.id).indexOf('msn-avail') === 0);
        assert.equal(availability, undefined);
        assert.ok(progress.every(notice => notice.text.indexOf('Installing') === 0));
        assert.ok(progress.some(notice => notice.text === 'Installing: Library'));
        assert.ok(h.notices.every(notice => notice.targets.length === 2));
        h.cleanup();
    }

    // 2. Recoverable app/tool failure is recorded, the next component is still
    //    installed, and partial success is never reported as full success.
    {
        const h = makeHarness();
        h.env.components = [row('app-a'), row('tool-b', { kind: 'tool' })];
        h.runtime = taskRuntime.create({
            stateFile: h.stateFile, now: h.now, log: line => h.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => h.env,
            requestInstall: async id => {
                h.installs.push(id);
                const component = h.env.components.find(item => item.id === id);
                if (id === 'app-a') {
                    component.error = 'download failed: HTTP 500';
                    component.status = 'update';
                    component.queued = false;
                } else {
                    component.installed = '2.0.0';
                    component.status = 'installed';
                }
            },
            getSettings: () => makeSettings(),
            notifier: {
                text: taskText,
                send: async spec => { h.notices.push(spec); return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() }; }
            }
        });
        const begin = h.runtime.begin({ cycleId: 'cycle-2', wake: true, state: h.env });
        assert.equal(begin.started, true);
        await h.runtime.tick(); // requests app-a
        assert.deepEqual(h.installs, ['app-a']);
        await h.runtime.tick(); // sees app-a error, continues -> requests tool-b
        assert.deepEqual(h.installs, ['app-a', 'tool-b']);
        await h.runtime.tick(); // verifies tool-b and finalizes
        await h.runtime.tick();
        const saved = h.stateFileJson();
        assert.equal(saved.task.status, 'completed-with-errors');
        assert.equal(saved.task.partial, true);
        assert.equal(saved.task.installedCount, 1);
        assert.equal(saved.task.failedCount, 1);
        assert.equal(saved.task.targets.find(target => target.id === 'app-a').status, 'failed');
        assert.equal(saved.task.targets.find(target => target.id === 'tool-b').status, 'installed');
        assert.ok(h.logs.some(line => /task blocked/.test(line)) === false);
        const completion = h.notices.find(notice => String(notice.id).indexOf('msn-done') === 0);
        assert.ok(completion);
        assert.equal(completion.durationMs, 3000);
        assert.equal(completion.blinkMs, 0);
        h.cleanup();
    }

    // 3. Critical component failure and an unstable updater stop installation.
    {
        const h = makeHarness();
        h.env.components = [row('mgu-updater', { kind: 'tool', title: 'Updater' }), row('app-a')];
        h.runtime = taskRuntime.create({
            stateFile: h.stateFile, now: h.now, log: line => h.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => h.env,
            requestInstall: async id => {
                h.installs.push(id);
                const component = h.env.components.find(item => item.id === id);
                component.error = 'updater self update failed';
                component.status = 'update';
            },
            getSettings: () => makeSettings(),
            notifier: { text: (kind, values) => kind, send: async () => ({ sentTargets: [], targets: [] }) }
        });
        h.runtime.begin({ cycleId: 'cycle-3', wake: true, state: h.env });
        await h.runtime.tick();
        await h.runtime.tick();
        const saved = h.stateFileJson();
        assert.equal(saved.task.status, 'blocked');
        assert.ok(/component-critical/.test(saved.task.reason));
        assert.deepEqual(h.installs, ['mgu-updater']);
        h.cleanup();

        const t = makeHarness();
        t.env.components = [row('app-a'), row('app-b')];
        t.runtime = taskRuntime.create({
            stateFile: t.stateFile, now: t.now, log: line => t.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => t.env,
            requestInstall: async id => {
                t.installs.push(id);
                const component = t.env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
                if (id === 'app-a') t.env.rebooting = true;
            },
            getSettings: () => makeSettings(),
            notifier: { text: (kind, values) => kind, send: async () => ({ sentTargets: [], targets: [] }) }
        });
        t.runtime.begin({ cycleId: 'cycle-3b', wake: true, state: t.env });
        await t.runtime.tick();
        await t.runtime.tick();
        // Updater rebooting/offline is transient: wait, do not block the task.
        let stopped = t.stateFileJson();
        assert.equal(stopped.task.status, 'waiting-updater');
        assert.ok(/updater-unstable/.test(stopped.task.reason));
        assert.deepEqual(t.installs, ['app-a']);
        t.env.rebooting = false;
        await t.runtime.tick();
        assert.deepEqual(t.installs, ['app-a', 'app-b']);
        await t.runtime.tick();
        await t.runtime.tick();
        stopped = t.stateFileJson();
        assert.equal(stopped.task.status, 'completed');
        assert.equal(stopped.task.installedCount, 2);
        assert.equal(t.logs.some(line => /task blocked/.test(line)), false);
        t.cleanup();
    }

    // 3c. Updater socket/connection failure waits for recovery instead of
    //     stopping the workflow, then continues with the unfinished update.
    {
        const t = makeHarness();
        t.env.components = [row('app-a', { title: 'App A' })];
        let failures = 2;
        t.runtime = taskRuntime.create({
            stateFile: t.stateFile, now: t.now, log: line => t.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => {
                if (failures-- > 0) throw Error('ENOENT updater socket');
                return t.env;
            },
            requestInstall: async id => {
                t.installs.push(id);
                const component = t.env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
            },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        t.runtime.begin({ cycleId: 'cycle-3c', wake: true, state: t.env });
        await t.runtime.tick();
        let saved = t.stateFileJson();
        assert.equal(saved.task.status, 'waiting-online');
        assert.ok(/updater-unavailable/.test(saved.task.reason));
        assert.deepEqual(t.installs, []);
        await t.runtime.tick();
        assert.equal(t.stateFileJson().task.status, 'waiting-online');
        await t.runtime.tick();
        assert.deepEqual(t.installs, ['app-a']);
        await t.runtime.tick();
        await t.runtime.tick();
        saved = t.stateFileJson();
        assert.equal(saved.task.status, 'completed');
        assert.equal(t.logs.some(line => /task blocked/.test(line)), false);
        t.cleanup();
    }

    // 3d. Ambiguous install outcome is never blindly retried: it waits for the
    //     updater, verifies the real version, and either recovers (self/dependency
    //     update survived the connection drop) or stops safely as ambiguous.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-amb-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env = updater([row('app-a', { title: 'App A' }), row('app-b', { title: 'App B' })]);
        const installs = [];
        const logs = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => {
                installs.push(id);
                const savedNow = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
                assert.equal(savedNow.task.targets.find(target => target.id === id).status, 'requesting');
                if (id === 'app-a') {
                    // The updater restarted after applying the update; the
                    // socket reply timed out while the real version changed.
                    const component = env.components.find(item => item.id === id);
                    component.installed = '2.0.0';
                    component.status = 'installed';
                }
                throw Error('updater socket timeout');
            },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        runtime.begin({ cycleId: 'cycle-3d', wake: true, state: env });
        await runtime.tick();
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'waiting-updater');
        assert.ok(/install-result-uncertain/.test(saved.task.reason));
        assert.equal(saved.task.targets.find(target => target.id === 'app-a').status, 'requesting');
        await runtime.tick(); // verifies app-a is really installed, then requests app-b
        assert.deepEqual(installs, ['app-a', 'app-b']);
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.targets.find(target => target.id === 'app-a').status, 'installed');
        assert.equal(saved.task.targets.find(target => target.id === 'app-b').status, 'requesting');
        // app-b was not installed despite the timeout: stable idle => block.
        await runtime.tick();
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'blocked');
        assert.ok(/install-result-ambiguous/.test(saved.task.reason));
        await runtime.tick();
        assert.deepEqual(installs, ['app-a', 'app-b'], 'ambiguous target is not requested again');
        removeDir(dir);
    }

    // 3e. A request that was definitely not sent (socket unavailable/restarting)
    //     returns the target to pending and retries after the connection recovers.
    {
        const t = makeHarness();
        t.env.components = [row('app-a', { title: 'App A' })];
        let attempts = 0;
        t.runtime = taskRuntime.create({
            stateFile: t.stateFile, now: t.now, log: line => t.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => t.env,
            requestInstall: async id => {
                attempts++;
                if (attempts === 1) throw Error('connect ENOENT /dev/shm/mgu-updater/updater.sock');
                const component = t.env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
            },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        t.runtime.begin({ cycleId: 'cycle-3e', wake: true, state: t.env });
        await t.runtime.tick();
        let saved = t.stateFileJson();
        assert.equal(saved.task.status, 'waiting-updater');
        assert.ok(/request-not-sent/.test(saved.task.reason));
        assert.equal(saved.task.targets[0].status, 'pending');
        await t.runtime.tick();
        await t.runtime.tick();
        saved = t.stateFileJson();
        assert.equal(saved.task.status, 'completed');
        assert.equal(attempts, 2);
        t.cleanup();
    }

    // 4. After a restart, an unfinished task verifies the real state before
    //    requesting anything: an already installed component is not repeated.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-rec-'));
        const stateFile = path.join(dir, 'task-state.json');
        const firstEnv = updater([row('app-a'), row('app-b')]);
        const logs1 = [];
        const first = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs1.push(line), bootId: 'boot-1',
            requestStatus: async () => firstEnv,
            requestInstall: async () => {},
            getSettings: () => makeSettings(),
            notifier: {
                text: (kind, values) => kind,
                send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() })
            }
        });
        first.begin({ cycleId: 'cycle-4', wake: true, state: firstEnv });
        await first.tick(); // app-a requested
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.targets.find(target => target.id === 'app-a').status, 'requested');

        // Service restarts in the same cycle: app-a is actually installed,
        // app-b is still pending. Only app-b may be requested.
        const secondEnv = updater([
            row('app-a', { installed: '2.0.0', status: 'installed' }),
            row('app-b')
        ]);
        const installs2 = [];
        const second = taskRuntime.create({
            stateFile, now: () => 2000, log: line => logs1.push(line), bootId: 'boot-1',
            requestStatus: async () => secondEnv,
            requestInstall: async id => {
                installs2.push(id);
                const component = secondEnv.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
            },
            getSettings: () => makeSettings(),
            notifier: {
                text: (kind, values) => kind,
                send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() })
            }
        });
        const resumed = second.begin({ cycleId: 'cycle-4', wake: true, state: secondEnv });
        assert.equal(resumed.started, true);
        assert.equal(resumed.resumed, true);
        await second.tick();
        assert.deepEqual(installs2, ['app-b']);
        await second.tick();
        await second.tick();
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 2);
        assert.ok(logs1.some(line => /task recovery verified cycle=cycle-4 installed=app-a pending=app-b/.test(line)));
        removeDir(dir);
    }

    // 4b. New boot/cycle with an interrupted old task verifies actual state
    //     and does not repeat an already installed component.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-rec2-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env1 = updater([row('app-a'), row('app-b')]);
        const first = taskRuntime.create({
            stateFile, now: () => 1000, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => env1,
            requestInstall: async () => {},
            getSettings: () => makeSettings(),
            notifier: { text: kind => kind, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        first.begin({ cycleId: 'cycle-4b-old', wake: true, state: env1 });
        await first.tick();

        const env2 = updater([
            row('app-a', { installed: '2.0.0', status: 'installed' }),
            row('app-b')
        ]);
        const installs = [];
        const second = taskRuntime.create({
            stateFile, now: () => 2000, log: () => {}, bootId: 'boot-2',
            requestStatus: async () => env2,
            requestInstall: async id => {
                installs.push(id);
                env2.components.find(item => item.id === id).installed = '2.0.0';
                env2.components.find(item => item.id === id).status = 'installed';
            },
            getSettings: () => makeSettings(),
            notifier: { text: kind => kind, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        const begun = second.begin({ cycleId: 'cycle-4b-new', wake: false, state: env2 });
        assert.equal(begun.started, true);
        assert.equal(begun.task.recovery.installed.indexOf('app-a') >= 0, true);
        await second.tick();
        assert.deepEqual(installs, ['app-b']);
        await second.tick();
        await second.tick();
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 1);
        removeDir(dir);
    }

    // 4c. Uncertain recovery state stops instead of repeating an install.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-rec3-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env1 = updater([row('app-a')]);
        const first = taskRuntime.create({
            stateFile, now: () => 1000, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => env1, requestInstall: async () => {},
            getSettings: () => makeSettings(),
            notifier: { text: kind => kind, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        first.begin({ cycleId: 'cycle-4c', wake: true, state: env1 });
        await first.tick();
        const env2 = updater([]);
        const installs = [];
        const second = taskRuntime.create({
            stateFile, now: () => 2000, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => env2, requestInstall: async id => { installs.push(id); },
            getSettings: () => makeSettings(),
            notifier: { text: kind => kind, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        const resumed = second.begin({ cycleId: 'cycle-4c', wake: true, state: env2 });
        assert.equal(resumed.blocked, true);
        await second.tick();
        assert.deepEqual(installs, []);
        assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).task.status, 'blocked');
        removeDir(dir);
    }

    // 4d. A legacy 0.3.7 task blocked by a transient updater/uplink outage is
    //     migrated back to waiting, verifies that the dependency is already
    //     installed, skips it and continues with the remaining unfinished items.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-legacy-'));
        const stateFile = path.join(dir, 'task-state.json');
        const legacy = {
            version: 1,
            task: {
                cycleId: 'legacy-cycle', bootId: 'boot-old', wake: false,
                createdAt: 1000, updatedAt: 2000, status: 'blocked',
                reason: 'updater-unstable: updater offline',
                targets: [
                    { id: 'mgu-uplink', kind: 'tool', title: 'Internet uplink', source: 'mgu-store',
                        fromVersion: '0.7.29', targetVersion: '0.7.30', status: 'requested', error: null,
                        attempts: 1, requestedAt: 1500, completedAt: null },
                    { id: 'app-b', kind: 'app', title: 'App B', source: 's1',
                        fromVersion: '1.0.0', targetVersion: '2.0.0', status: 'pending', error: null,
                        attempts: 0, requestedAt: null, completedAt: null }
                ],
                currentId: null, verificationPending: false,
                availabilityNotice: { id: 'msn-avail-old', sentTargets: ['kombi', 'hud'], done: true, lastAttemptAt: 1500 },
                completionNotice: null, recovery: null,
                installedCount: 0, failedCount: 0, total: 2, partial: false
            },
            pendingRestart: null, savedAt: 2000
        };
        fs.writeFileSync(stateFile, JSON.stringify(legacy), { mode: 0o600 });
        const env = updater([
            row('mgu-uplink', { kind: 'tool', title: 'Internet uplink', source: 'mgu-store', installed: '0.7.30', status: 'installed' }),
            row('app-b', { title: 'App B' })
        ]);
        const installs = [];
        const notices = [];
        const logs = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 5000, log: line => logs.push(line), bootId: 'boot-new',
            requestStatus: async () => env,
            requestInstall: async id => {
                installs.push(id);
                const component = env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
            },
            getSettings: () => makeSettings(),
            notifier: {
                text: taskText,
                send: async spec => { notices.push(spec); return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() }; }
            }
        });
        // tick without begin: recovery runs from the persisted task directly.
        await runtime.tick();
        assert.deepEqual(installs, ['app-b'], 'already installed uplink must be skipped');
        await runtime.tick();
        await runtime.tick();
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.equal(saved.task.installedCount, 2);
        assert.equal(saved.task.targets.find(target => target.id === 'mgu-uplink').status, 'installed');
        assert.equal(notices.some(notice => String(notice.id).indexOf('msn-avail') === 0), false);
        assert.ok(logs.some(line => /install verified id=mgu-uplink version=0\.7\.30/.test(line)));
        removeDir(dir);
    }

    // 4e. Concurrent workflow protection: while one task-runtime instance holds
    //     the cross-process lock during an install request, another instance
    //     neither starts the task nor sends a duplicate install request.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-lock-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env = updater([row('app-a', { title: 'App A' })]);
        let releaseInstall;
        const installs1 = [];
        const logs1 = [];
        const logs2 = [];
        const first = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs1.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: id => {
                installs1.push(id);
                return new Promise(resolve => { releaseInstall = resolve; });
            },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        first.begin({ cycleId: 'cycle-lock', wake: true, state: env });
        const firstTick = first.tick();
        for (let i = 0; i < 20 && !releaseInstall; i++) await flush();
        assert.deepEqual(installs1, ['app-a']);
        assert.ok(fs.existsSync(stateFile + '.lock'));
        const installs2 = [];
        const second = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs2.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => { installs2.push(id); },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        const busyBegin = second.begin({ cycleId: 'cycle-lock', wake: true, state: env });
        assert.equal(busyBegin.busy, true);
        await second.tick();
        assert.deepEqual(installs2, []);
        assert.ok(logs2.some(line => /task state busy/.test(line)));
        const component = env.components.find(item => item.id === 'app-a');
        component.installed = '2.0.0';
        component.status = 'installed';
        releaseInstall();
        await firstTick;
        await first.tick();
        await first.tick();
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.equal(fs.existsSync(stateFile + '.lock'), false);
        assert.deepEqual(installs2, []);
        removeDir(dir);
    }

    // 4f. Progress notification names come from the updater catalog/localized
    //     texts, never from the repository/internal id; long names are limited
    //     to 90 characters and a component without any user-facing title skips
    //     the progress notice instead of showing its id.
    {
        const t = makeHarness();
        const longTitle = 'Very long application display name that must be truncated cleanly for the cluster display';
        t.env.components = [
            row('repo-internal', { title: 'repo-internal' }),
            row('cluster-render', {
                kind: 'tool', title: 'Cluster renderer',
                texts: { sk: { title: 'Vykresľovanie prístrojovej dosky' }, en: { title: 'Cluster renderer' } }
            }),
            row('ambient_config', { title: 'Ambient config', texts: { 'zh-CN': { title: '氛围灯设置' } } }),
            row('long-name', { title: longTitle })
        ];
        t.runtime = taskRuntime.create({
            stateFile: t.stateFile, now: t.now, log: line => t.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => t.env,
            requestInstall: async id => {
                t.installs.push(id);
                const component = t.env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
            },
            getSettings: () => makeSettings({ language: 'sk' }),
            notifier: {
                text: (kind, values, reg) => messages.formatTaskMessage(kind, values || {}, reg && reg.language),
                send: async spec => {
                    t.notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            }
        });
        t.runtime.begin({ cycleId: 'cycle-titles', wake: true, state: t.env });
        for (let i = 0; i < 10; i++) {
            await t.runtime.tick();
            if (t.stateFileJson().task.status === 'completed') break;
        }
        const progress = t.notices.filter(notice => String(notice.id).indexOf('msn-progress') === 0);
        const texts = progress.map(notice => notice.text);
        assert.ok(texts.indexOf('Inštaluje sa nástroj: Vykresľovanie prístrojovej dosky') >= 0, JSON.stringify(texts));
        assert.ok(texts.indexOf('Inštaluje sa aplikácia: Ambient config') >= 0, JSON.stringify(texts));
        assert.ok(!texts.some(text => /repo-internal|cluster-render|ambient_config/.test(text)), JSON.stringify(texts));
        assert.equal(progress.length, 3, 'id-only component skips progress notice');
        for (const text of texts) assert.ok(Array.from(text).length <= 90, text);
        assert.ok(texts.some(text => text.endsWith('...')));
        assert.ok(t.logs.some(line => /progress notice skipped id=repo-internal reason=no-user-facing-title/.test(line)));
        t.cleanup();
    }

    // 4g. Progress text labels applications and tools from authoritative
    //     Updater row.kind metadata, uses the dynamic row title, falls back to
    //     neutral wording for an unknown or missing kind, skips missing titles,
    //     and repeated ticks for the same installation request do not send a
    //     duplicate progress notification.
    {
        const t = makeHarness();
        t.env.components = [
            row('dpf', { kind: 'app', title: 'DPF Status' }),
            row('bmrmodz-background-tool', { kind: 'tool', title: 'Background Tool' }),
            row('lib-x', { kind: 'library', title: 'Lib X' }),
            row('unknown-kind', { kind: 'unknown', title: 'Unknown Kind' }),
            row('missing-kind', { kind: undefined, title: 'Missing Kind' }),
            row('no-title', { kind: 'app', title: 'no-title' })
        ];
        t.runtime = taskRuntime.create({
            stateFile: t.stateFile, now: t.now, log: line => t.logs.push(line), bootId: 'boot-1',
            requestStatus: async () => t.env,
            requestInstall: async id => {
                t.installs.push(id);
                t.env.busy = { id, op: 'install', phase: 'download' };
            },
            getSettings: () => makeSettings({ language: 'sk' }),
            notifier: {
                text: (kind, values, reg) => messages.formatTaskMessage(kind, values || {}, reg && reg.language),
                send: async spec => {
                    t.notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            }
        });
        const progress = () => t.notices.filter(notice => String(notice.id).indexOf('msn-progress') === 0);
        const expected = [
            { id: 'dpf', text: 'Inštaluje sa aplikácia: DPF Status', kind: 'app' },
            { id: 'bmrmodz-background-tool', text: 'Inštaluje sa nástroj: Background Tool', kind: 'tool' },
            { id: 'lib-x', text: 'Inštaluje sa: Lib X', kind: 'library' },
            { id: 'unknown-kind', text: 'Inštaluje sa: Unknown Kind', kind: 'unknown' },
            { id: 'missing-kind', text: 'Inštaluje sa: Missing Kind', kind: null }
        ];
        t.runtime.begin({ cycleId: 'cycle-kinds', wake: true, state: t.env });
        await t.runtime.tick();
        for (let i = 0; i < expected.length; i++) {
            const exp = expected[i];
            const items = progress();
            assert.equal(items.length, i + 1, 'one progress notice per install request');
            assert.equal(items[i].text, exp.text);
            assert.equal(t.stateFileJson().task.currentId, exp.id);
            assert.equal(t.stateFileJson().task.targets.find(target => target.id === exp.id).kind, exp.kind);
            await t.runtime.tick();
            await t.runtime.tick();
            assert.equal(progress().length, i + 1, 'repeated ticks for the same request do not duplicate progress');
            const component = t.env.components.find(item => item.id === exp.id);
            component.installed = '2.0.0';
            component.status = 'installed';
            t.env.busy = null;
            await t.runtime.tick();
        }
        // The sixth component has no user-facing title: its request proceeds
        // but the progress notice is skipped rather than showing the id.
        assert.equal(progress().length, expected.length, 'missing title skips progress');
        assert.equal(t.stateFileJson().task.currentId, 'no-title');
        assert.ok(t.logs.some(line => /progress notice skipped id=no-title reason=no-user-facing-title/.test(line)));
        const noTitle = t.env.components.find(item => item.id === 'no-title');
        noTitle.installed = '2.0.0';
        noTitle.status = 'installed';
        t.env.busy = null;
        await t.runtime.tick();
        assert.equal(t.stateFileJson().task.status, 'completed');
        assert.deepEqual(t.installs, expected.map(item => item.id).concat('no-title'));
        t.cleanup();
    }

    // 5. Required restart: exact blinking restart notice when automatic restart
    //    is off, deduplicated across wake cycles/suspend, persists across a
    //    reboot and is closed only after the reboot is verified.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-rst-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env = updater([row('tool-a', { kind: 'tool' })]);
        const notices = [];
        const logs = [];
        const make = (bootId, nowValue) => taskRuntime.create({
            stateFile, now: () => nowValue, log: line => logs.push(line), bootId,
            requestStatus: async () => env,
            requestInstall: async id => {
                const component = env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
                component.pendingReboot = true;
            },
            getSettings: () => makeSettings({ automaticRestart: false }),
            notifier: {
                text: taskText,
                send: async spec => {
                    notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            }
        });
        const rt = make('boot-1', 1000);
        rt.begin({ cycleId: 'cycle-5', wake: true, state: env });
        await rt.tick();
        await rt.tick();
        await rt.tick();
        await rt.tick();
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.status, 'completed');
        assert.ok(saved.pendingRestart);
        const restartNotices = () => notices.filter(notice => String(notice.id).indexOf('msn-restart') === 0);
        assert.equal(restartNotices().length, 1, 'restart notice must be sent once to both targets');
        const notice = restartNotices()[0];
        assert.equal(notice.text, 'Nutný reštart MGU');
        assert.equal(notice.blinkMs, 0);
        assert.equal(notice.durationMs, 3000);
        assert.deepEqual(notice.targets, ['kombi', 'hud']);
        // Two messages per target (HUD + KOMBI) with the same text/mode.
        assert.equal(notice.targets.length, 2);

        // Suspend/resume and service restart in the same boot: no duplicate.
        env.components[0].pendingReboot = true;
        const rt2 = make('boot-1', 2000);
        await rt2.tick();
        await rt2.tick();
        assert.equal(restartNotices().length, 1);
        assert.ok(JSON.parse(fs.readFileSync(stateFile, 'utf8')).pendingRestart);

        // Full reboot while the update is still pending: state survives and
        // the already-sent notice is not duplicated.
        const rt3 = make('boot-2', 3000);
        await rt3.tick();
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(restartNotices().length, 1);

        // After the successful restart the updater reports the update applied:
        // the pending state is closed.
        env.components[0].pendingReboot = false;
        const rt4 = make('boot-3', 4000);
        await rt4.tick();
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.pendingRestart, null);
        assert.ok(logs.some(line => /pending restart resolved after boot/.test(line)));
        assert.equal(restartNotices().length, 1);
        removeDir(dir);
    }

    // 5b. Notification timing is dynamic and never blinks: 3 s from the
    //     MGU Store Notify 0.1.18 handoff, another configured duration,
    //     setting change without runtime restart, same value for both targets,
    //     dedup, and safe fallback for missing/invalid duration values.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-timing-'));
        const stateFile = path.join(dir, 'task-state.json');
        const at = 1000;
        fs.writeFileSync(stateFile, JSON.stringify({
            version: 1, task: null,
            pendingRestart: {
                id: 'mgr-timing-1', createdAt: at, bootId: 'boot-1', cycleId: 'cycle-1',
                status: 'pending', origin: 'external', observedAt: at, verificationError: '',
                components: [{ id: 'app-a', title: 'App A', targetVersion: '2.0.0', kind: 'app', source: 's', origin: 'updater', reason: 'pendingReboot', observedAt: at, installedVersion: '1.0.0' }],
                notice: { id: 'msn-restart-seed', sentTargets: [], done: false, lastAttemptAt: null, cycleId: 'cycle-1' },
                waitingNotice: { id: 'msn-waitp-seed', sentTargets: [], done: false, lastAttemptAt: null, cycleId: 'cycle-1' },
                lastGearKey: '', restartRequestedAt: null, restartRequestedBoot: null, restartBlockedLog: ''
            }, savedAt: at
        }), { mode: 0o600 });
        const notices = [];
        let wall = 1000;
        let liveSettings = makeSettings({
            automaticRestart: false, language: 'sk',
            timing: { blinkMs: 0, durationMs: 3000 }
        });
        const rt = taskRuntime.create({
            stateFile, now: () => wall, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => updater([]),
            requestInstall: async () => {},
            getSettings: () => liveSettings,
            notifier: {
                text: taskText,
                send: async spec => { notices.push(spec); return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() }; }
            },
            readDeployPending: () => ({ ok: true, entries: [] })
        });
        const restartNotices = () => notices.filter(notice => String(notice.id).indexOf('msn-restart') === 0);
        await rt.tick({ cycleId: 'cycle-1' });
        assert.equal(restartNotices().length, 1);
        assert.deepEqual(restartNotices()[0].targets, ['kombi', 'hud']);
        assert.equal(restartNotices()[0].durationMs, 3000);
        assert.equal(restartNotices()[0].blinkMs, 0);
        await rt.tick({ cycleId: 'cycle-1' });
        assert.equal(restartNotices().length, 1, 'same cycle remains deduplicated');

        // A settings update while the runtime keeps running changes the next
        // wake-cycle notice; both targets receive the same configured duration.
        liveSettings = Object.assign({}, liveSettings, { timing: { blinkMs: 500, durationMs: 4200 } });
        wall += 1000;
        await rt.tick({ cycleId: 'cycle-2' });
        assert.equal(restartNotices().length, 2);
        assert.deepEqual(restartNotices()[1].targets, ['kombi', 'hud']);
        assert.equal(restartNotices()[1].durationMs, 4200);
        assert.equal(restartNotices()[1].blinkMs, 0);
        assert.notEqual(restartNotices()[1].id, restartNotices()[0].id);

        // Invalid and missing configured durations use the safe default 2500 ms;
        // blink remains disabled even if stale metadata contains blinkMs 500.
        liveSettings = Object.assign({}, liveSettings, { timing: { blinkMs: 500, durationMs: 100 } });
        wall += 1000;
        await rt.tick({ cycleId: 'cycle-3' });
        assert.equal(restartNotices().length, 3);
        assert.equal(restartNotices()[2].durationMs, 2500);
        assert.equal(restartNotices()[2].blinkMs, 0);
        liveSettings = Object.assign({}, liveSettings, { timing: undefined });
        wall += 1000;
        await rt.tick({ cycleId: 'cycle-4' });
        assert.equal(restartNotices().length, 4);
        assert.equal(restartNotices()[3].durationMs, 2500);
        assert.equal(restartNotices()[3].blinkMs, 0);

        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: 3000 } }), { blinkMs: 0, durationMs: 3000 });
        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: 500 } }), { blinkMs: 0, durationMs: 500 });
        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: 15000 } }), { blinkMs: 0, durationMs: 15000 });
        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: 499 } }), { blinkMs: 0, durationMs: 2500 });
        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: 15001 } }), { blinkMs: 0, durationMs: 2500 });
        assert.deepEqual(taskRuntime.notificationTiming({ timing: { durationMs: '3000' } }), { blinkMs: 0, durationMs: 2500 });
        assert.deepEqual(taskRuntime.notificationTiming({}), { blinkMs: 0, durationMs: 2500 });
        assert.deepEqual(taskRuntime.notificationTiming(null), { blinkMs: 0, durationMs: 2500 });
        rt.close();
        removeDir(dir);
    }

    // 6. Restart execution is gated on a reliably confirmed P selector and an
    //    explicitly provided authorized restart executor; D/R/N/unknown stay
    //    deferred, and no production reboot path is invented.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-gear-'));
        const stateFile = path.join(dir, 'task-state.json');
        const env = updater([row('app-a')]);
        const notices = [];
        const events = [];
        let gear = { valid: true, value: 'D' };
        let restarts = 0;
        const logs = [];
        const make = (bootId, restartHandler) => taskRuntime.create({
            stateFile, now: () => 5000, log: line => logs.push(line), bootId,
            requestStatus: async () => env,
            requestInstall: async id => {
                const component = env.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
                component.pendingReboot = true;
            },
            getSettings: () => makeSettings({ automaticRestart: true }),
            notifier: {
                text: taskText,
                send: async spec => {
                    notices.push(spec);
                    events.push('notice:' + spec.id);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            },
            readGear: async () => gear,
            requestRestart: restartHandler
        });
        const rt = make('boot-1', async () => { restarts++; events.push('restart'); });
        rt.begin({ cycleId: 'cycle-6', wake: true, state: env });
        for (let i = 0; i < 5; i++) await rt.tick();
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(restarts, 0, 'D must not restart');
        // Auto restart is enabled: no "restart required" prompt is requested.
        assert.equal(notices.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 0);
        assert.equal(notices.filter(item => String(item.id).indexOf('msn-reboot') === 0).length, 0,
            'no restarting notice while waiting for P');
        for (const stage of [{ valid: true, value: 'R' }, { valid: true, value: 'N' },
            { valid: false, value: null }, null, { valid: true, value: 'X' }]) {
            gear = stage;
            await rt.tick();
            assert.equal(restarts, 0, 'non-P or invalid gear must not restart');
        }
        gear = { valid: true, value: 'P' };
        await rt.tick();
        assert.equal(restarts, 1);
        const rebooting = notices.filter(item => String(item.id).indexOf('msn-reboot') === 0);
        assert.equal(rebooting.length, 1, 'restarting notice is sent to both enabled targets before the restart');
        assert.deepEqual(rebooting[0].targets, ['kombi', 'hud']);
        assert.equal(rebooting[0].text, 'Prebieha reštart MGU.');
        assert.equal(rebooting[0].blinkMs, 0);
        assert.equal(rebooting[0].durationMs, 3000);
        assert.ok(events.indexOf('restart') > events.findIndex(event => event.indexOf('notice:msn-reboot') === 0),
            'restarting notice must precede requestRestart');
        // Same boot: no repeated restart request or notice.
        await rt.tick();
        assert.equal(restarts, 1);
        assert.equal(notices.filter(item => String(item.id).indexOf('msn-reboot') === 0).length, 1);
        // Successful reboot: updater reports no pending change, state closes.
        env.components[0].pendingReboot = false;
        const rtAfter = make('boot-2', async () => { restarts++; });
        await rtAfter.tick();
        assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).pendingRestart, null);
        assert.equal(restarts, 1);

        // Without an authorized restart executor the pending state stays and
        // is logged as blocked; no bypass of the updater secret is attempted.
        const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-gear2-'));
        const stateFile2 = path.join(dir2, 'task-state.json');
        const env2 = updater([row('app-a')]);
        const logs2 = [];
        const blocked = taskRuntime.create({
            stateFile: stateFile2, now: () => 6000, log: line => logs2.push(line), bootId: 'boot-1',
            requestStatus: async () => env2,
            requestInstall: async id => {
                const component = env2.components.find(item => item.id === id);
                component.installed = '2.0.0';
                component.status = 'installed';
                component.pendingReboot = true;
            },
            getSettings: () => makeSettings({ automaticRestart: true }),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) },
            readGear: async () => ({ valid: true, value: 'P' })
        });
        blocked.begin({ cycleId: 'cycle-6b', wake: true, state: env2 });
        for (let i = 0; i < 5; i++) await blocked.tick();
        assert.ok(JSON.parse(fs.readFileSync(stateFile2, 'utf8')).pendingRestart);
        assert.ok(logs2.some(line => /pending restart blocked reason=restart-not-authorized/.test(line)));
        removeDir(dir);
        removeDir(dir2);
    }

    // 7. Existing language behavior is preserved and the Slovak restart notice
    //    is exactly the requested text.
    {
        assert.equal(messages.formatTaskMessage('restartRequired', {}, 'sk'), 'Nutný reštart MGU');
        assert.equal(messages.formatTaskMessage('restarting', {}, 'sk'), 'Prebieha reštart MGU.');
        assert.equal(messages.formatTaskMessage('restarting', {}, 'en'), 'MGU is restarting.');
        assert.equal(require('./store-notify-test').formatTaskMessage('restartRequired', {}, 'sk-SK'), 'Nutný reštart MGU');
        assert.equal(messages.formatTaskMessage('installing', { app_name: 'MGU Store' }, 'sk'),
            'Inštaluje sa: MGU Store');
        assert.equal(messages.formatTaskMessage('installing', { app_name: 'MGU Store' }, 'en'),
            'Installing: MGU Store');
        assert.equal(messages.formatTaskMessage('installingApp', { app_name: 'DPF Status' }, 'sk'),
            'Inštaluje sa aplikácia: DPF Status');
        assert.equal(messages.formatTaskMessage('installingTool', { app_name: 'Background Tool' }, 'sk'),
            'Inštaluje sa nástroj: Background Tool');
        assert.equal(messages.formatTaskMessage('installingApp', { app_name: 'DPF Status' }, 'en'),
            'Installing app: DPF Status');
        assert.equal(messages.formatTaskMessage('installingTool', { app_name: 'Background Tool' }, 'en'),
            'Installing tool: Background Tool');
        assert.equal(messages.formatTaskMessage('installingApp', { app_name: 'DPF Status' }, 'de'),
            'App wird installiert: DPF Status');
        assert.equal(messages.formatTaskMessage('installingTool', { app_name: 'Background Tool' }, 'zh-CN'),
            '正在安装工具：Background Tool');
        assert.equal(messages.formatTaskMessage('restartRequired', {}, 'de'), 'Ein MGU-Neustart ist erforderlich.');
        assert.ok(messages.formatTaskMessage('installing', { app_name: 'X' }, 'xx').indexOf('X') >= 0);
        assert.ok(messages.formatTaskMessage('installingApp', { app_name: 'X' }, 'xx').indexOf('X') >= 0);
        assert.ok(messages.formatTaskMessage('installingTool', { app_name: 'X' }, 'xx').indexOf('X') >= 0);
        assert.equal(messages.MAX_MESSAGE_CHARS, 90);
        const keys = Object.keys(messages.KEYS).map(kind => messages.KEYS[kind]).sort();
        for (const language of Object.keys(messages.TRANSLATIONS)) {
            const catalog = messages.TRANSLATIONS[language];
            assert.deepEqual(Object.keys(catalog).sort(), keys, language + ' key set differs');
            for (const key of keys) {
                assert.ok(typeof catalog[key] === 'string' && catalog[key].trim(), language + ' empty ' + key);
                if (key.includes('{app_name}')) assert.ok(catalog[key].includes('{app_name}'), language + ' app placeholder');
                if (key.includes('{count}')) assert.ok(catalog[key].includes('{count}'), language + ' count placeholder');
            }
            for (const kind of ['installing', 'installingApp', 'installingTool']) {
                const formatted = messages.formatTaskMessage(kind, { app_name: 'Á'.repeat(200) }, language);
                assert.ok(Array.from(formatted).length <= 90, language + ' too long');
                assert.ok(formatted.endsWith('...'), language + ' ellipsis');
            }
        }
    }

    // 8. Automatic pending-restart actions wait for a fresh MGU boot/wake
    //    cycle: a pending restart observed during normal runtime stays dormant
    //    (no gear test, notice or restart) until the next boot or wake.
    {
        const env = updater([row('app-a', { pendingReboot: true, status: 'installed', installed: '1.0.0', version: '1.0.0' })]);
        const deploy = { ok: true, entries: [{ id: 'app-a', reason: 'starts at the next boot', boot: 'boot-1' }] };
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-wakegate-'));
        const stateFile = path.join(dir, 'task-state.json');
        const notices = [];
        const logs = [];
        let restarts = 0;
        let gearReads = 0;
        const runtime = taskRuntime.create({
            stateFile, now: () => 1000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async () => {},
            getSettings: () => makeSettings({ automaticRestart: true }),
            notifier: {
                text: taskText,
                send: async spec => {
                    notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            },
            readGear: async () => { gearReads++; return { valid: true, value: 'P' }; },
            requestRestart: async () => { restarts++; },
            readDeployPending: () => deploy
        });
        runtime.observe(env, { cycleId: 'cycle-old', wake: false, fresh: false });
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(saved.pendingRestart.armed, false);
        for (let i = 0; i < 3; i++) await runtime.tick({ cycleId: 'cycle-old', wake: false, fresh: false });
        assert.equal(restarts, 0, 'no restart outside a wake or boot cycle');
        assert.equal(gearReads, 0, 'gear is not tested outside a wake or boot cycle');
        assert.equal(notices.length, 0, 'no notice outside a wake or boot cycle');
        assert.ok(logs.some(line => /pending restart waiting for wake or boot cycle=cycle-old/.test(line)));
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.pendingRestart.armed, false);

        // A fresh wake cycle arms the pending restart and runs the gear test.
        await runtime.tick({ cycleId: 'cycle-wake', wake: true, fresh: true });
        assert.equal(gearReads, 2, 'P is verified before the restart in the fresh cycle');
        assert.equal(restarts, 1);
        const rebooting = notices.filter(item => String(item.id).indexOf('msn-reboot') === 0);
        assert.equal(rebooting.length, 1);
        saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.pendingRestart.armed, true);
        runtime.close();
        removeDir(dir);
    }

    // 8b. automaticRestart=false follows the same wake/boot gate: the
    //     restart-required notice is sent only inside a fresh cycle.
    {
        const env = updater([row('app-a', { pendingReboot: true, status: 'installed', installed: '1.0.0', version: '1.0.0' })]);
        const deploy = { ok: true, entries: [{ id: 'app-a', reason: 'starts at the next boot', boot: 'boot-1' }] };
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-wakegate2-'));
        const stateFile = path.join(dir, 'task-state.json');
        const notices = [];
        let gearReads = 0;
        const runtime = taskRuntime.create({
            stateFile, now: () => 2000, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async () => {},
            getSettings: () => makeSettings({ automaticRestart: false }),
            notifier: {
                text: taskText,
                send: async spec => {
                    notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            },
            readGear: async () => { gearReads++; return { valid: true, value: 'P' }; },
            requestRestart: async () => { throw Error('must not restart'); },
            readDeployPending: () => deploy
        });
        runtime.observe(env, { cycleId: 'cycle-old', wake: false, fresh: false });
        await runtime.tick({ cycleId: 'cycle-old', wake: false, fresh: false });
        assert.equal(notices.length, 0, 'no restart-required notice outside a wake or boot cycle');
        assert.equal(gearReads, 0);
        await runtime.tick({ cycleId: 'cycle-wake', wake: true, fresh: true });
        const required = notices.filter(item => String(item.id).indexOf('msn-restart') === 0);
        assert.equal(required.length, 1);
        assert.equal(required[0].text, 'Nutný reštart MGU');
        assert.equal(gearReads, 0);
        runtime.close();
        removeDir(dir);
    }

    // 9. rowInstalled(): exact and newer installed versions are accepted,
    //    older/invalid/foreign/blocked/error/incompatible rows are rejected.
    {
        const target = { id: 'comp', source: 's1', targetVersion: '1.2.3' };
        const rowOf = extra => row('comp', Object.assign({
            kind: 'tool', installed: '1.2.3', version: '1.2.3', status: 'installed'
        }, extra || {}));
        assert.equal(taskRuntime.rowInstalled(rowOf(), target), true, 'exact version');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2.4' }), target), true, 'newer patch');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.3.0' }), target), true, 'newer minor');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '2.0.0' }), target), true, 'newer major');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2.3', status: 'newer' }), target), true, 'status newer');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2.2' }), target), false, 'older rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2' }), target), false, 'invalid installed semver');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2.3-beta' }), target), false, 'prerelease rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '01.2.3' }), target), false, 'leading zero rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ installed: '1.2.x' }), target), false, 'non-numeric rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf(), { id: 'comp', source: 's1', targetVersion: '1.2' }), false, 'invalid target semver');
        assert.equal(taskRuntime.rowInstalled(rowOf({ source: 'other' }), target), false, 'different source rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ id: 'other' }), target), false, 'different id rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ error: 'failed' }), target), false, 'error rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ blocked: 'held' }), target), false, 'blocked rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ compat: 'no' }), target), false, 'compat no rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ status: 'update' }), target), false, 'update rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ status: 'available' }), target), false, 'available rejected');
        assert.equal(taskRuntime.rowInstalled(rowOf({ status: 'installed' }), { id: 'comp', source: null, targetVersion: '1.2.3' }), false,
            'missing source must not match a sourced row');
    }

    const legacyTaskFixture = (overrides) => Object.assign({
        cycleId: 'legacy-cycle', bootId: 'boot-1', wake: false,
        createdAt: 1000, updatedAt: 2000, status: 'blocked',
        reason: 'verify-uncertain: cluster-render status=installed',
        targets: [
            { id: 'idrive7-renderd', kind: 'tool', title: 'idrive7-renderd', source: 'idrive7-apps',
                fromVersion: '2.1.19', targetVersion: '2.1.20', status: 'installed', error: null,
                attempts: 1, requestedAt: 1100, completedAt: 1200 },
            { id: 'mgu-inputgate', kind: 'tool', title: 'mgu-inputgate', source: 'idrive7-apps',
                fromVersion: '1.2.2', targetVersion: '1.3.0', status: 'installed', error: null,
                attempts: 1, requestedAt: 1200, completedAt: 1300 },
            { id: 'ambient_config', kind: 'app', title: 'ambient_config', source: 'idrive7-apps',
                fromVersion: '2.8.21', targetVersion: '2.8.23', status: 'failed',
                error: 'no internet (the uplink is down)', attempts: 1, requestedAt: 1300, completedAt: 1400 },
            { id: 'redline', kind: 'app', title: 'redline', source: 'idrive7-apps',
                fromVersion: '2.1.31', targetVersion: '2.1.34', status: 'failed',
                error: 'install failed: the app manager could not update redline 2.1.34: APP_NOT_INSTALLED',
                attempts: 1, requestedAt: 1400, completedAt: 1500 },
            { id: 'service', kind: 'app', title: 'service', source: 'idrive7-apps',
                fromVersion: '1.7.11', targetVersion: '1.7.11', status: 'installed', error: null,
                attempts: 1, requestedAt: 1500, completedAt: 1600 },
            { id: 'car_vitals', kind: 'app', title: 'car_vitals', source: 'idrive7-apps',
                fromVersion: '2.28.15', targetVersion: '2.28.15', status: 'installed', error: null,
                attempts: 1, requestedAt: 1600, completedAt: 1650 },
            { id: 'dtc_scanner', kind: 'app', title: 'dtc_scanner', source: 'idrive7-apps',
                fromVersion: '2.15.10', targetVersion: '2.15.10', status: 'installed', error: null,
                attempts: 1, requestedAt: 1650, completedAt: 1700 },
            { id: 'live_data', kind: 'app', title: 'live_data', source: 'idrive7-apps',
                fromVersion: '1.2.20', targetVersion: '1.2.20', status: 'installed', error: null,
                attempts: 1, requestedAt: 1700, completedAt: 1750 },
            { id: 'warmup', kind: 'app', title: 'warmup', source: 'idrive7-apps',
                fromVersion: '1.12.13', targetVersion: '1.12.13', status: 'installed', error: null,
                attempts: 1, requestedAt: 1750, completedAt: 1800 },
            { id: 'cluster-render', kind: 'tool', title: 'cluster-render', source: 'idrive-apps',
                fromVersion: '0.9.12', targetVersion: '0.9.14', status: 'requested', error: null,
                attempts: 1, requestedAt: 1600, completedAt: null },
            { id: 'waze-on-cluster', kind: 'tool', title: 'waze-on-cluster', source: 'idrive-apps',
                fromVersion: '0.17.1', targetVersion: '0.17.2', status: 'pending', error: null,
                attempts: 0, requestedAt: null, completedAt: null },
            { id: 'dpf_monitor', kind: 'app', title: 'dpf_monitor', source: 'mgu-apps',
                fromVersion: '0.2.8', targetVersion: '0.2.8', status: 'pending', error: null,
                attempts: 0, requestedAt: null, completedAt: null }
        ],
        currentId: 'cluster-render', verificationPending: true,
        availabilityNotice: { id: 'msn-avail-old', sentTargets: ['kombi', 'hud'], done: true, lastAttemptAt: 1500 },
        completionNotice: null, recovery: null,
        installedCount: 0, failedCount: 0, total: 12, partial: false
    }, overrides || {});

    const legacyPendingRestart = () => ({
        id: 'mgr-1797690560718-424e9cd0f6',
        createdAt: 1797690560718,
        bootId: 'boot-1',
        cycleId: 'legacy-cycle',
        status: 'pending',
        origin: 'external',
        armed: true,
        observedAt: 1797793709836,
        verificationError: '',
        components: [{
            id: 'idrive7-renderd', title: 'idrive7-renderd', targetVersion: '2.1.20', kind: 'tool',
            source: 'idrive7-apps', origin: 'updater+mgu-deploy',
            reason: 'the new version runs from its next start',
            observedAt: 1797690560718, installedVersion: '2.1.20'
        }],
        notice: {
            id: 'msn-restart-f865c6ba5d35428a06432deb', sentTargets: [], done: false,
            lastAttemptAt: null, cycleId: 'legacy-cycle'
        },
        waitingNotice: {
            id: 'msn-waitp-09bde273d0de4521452e935b', sentTargets: [], done: false,
            lastAttemptAt: null, cycleId: 'legacy-cycle'
        },
        restartingNotice: { id: '', sentTargets: [], done: false, lastAttemptAt: null, cycleId: null },
        lastGearKey: 'gear-unknown',
        restartRequestedAt: null,
        restartRequestedBoot: null,
        restartBlockedLog: ''
    });

    const legacyUpdater = () => updater([
        row('cluster-render', { kind: 'tool', title: 'cluster-render', source: 'idrive-apps',
            installed: '0.10.0', version: '0.10.0', status: 'installed' }),
        row('idrive7-renderd', { kind: 'tool', title: 'idrive7-renderd', source: 'idrive7-apps',
            installed: '2.1.20', version: '2.1.20', status: 'installed', pendingReboot: true }),
        row('mgu-inputgate', { kind: 'tool', title: 'mgu-inputgate', source: 'idrive7-apps',
            installed: '1.3.0', version: '1.3.0', status: 'installed' }),
        row('ambient_config', { title: 'ambient_config', source: 'idrive7-apps',
            installed: '2.8.21', version: '2.8.25', status: 'update' }),
        row('redline', { title: 'redline', source: 'idrive7-apps',
            installed: '2.1.31', version: '2.2.2', status: 'update' }),
        row('waze-on-cluster', { kind: 'tool', title: 'waze-on-cluster', source: 'idrive-apps',
            installed: '0.17.1', version: '0.19.1', status: 'update' })
    ]);

    // 10. Blocked task recovery (real car shape): newer cluster-render accepted,
    //     pending superseded, failed errors kept, successful installs never
    //     repeated, pendingRestart preserved, fresh task from current catalog.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-recover-'));
        const stateFile = path.join(dir, 'task-state.json');
        const pendingRestart = legacyPendingRestart();
        fs.writeFileSync(stateFile, JSON.stringify({
            version: 1, task: legacyTaskFixture(), pendingRestart, savedAt: 2000
        }), { mode: 0o600 });
        const env = legacyUpdater();
        const installs = [];
        const logs = [];
        const notices = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 3000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => { installs.push(id); },
            getSettings: () => makeSettings(),
            notifier: {
                text: taskText,
                send: async spec => {
                    notices.push(spec);
                    return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
                }
            }
        });
        const result = runtime.begin({ cycleId: 'cycle-new', wake: true, fresh: true, state: env });
        assert.equal(result.started, true);
        assert.deepEqual(installs, [], 'recovery itself must not send any install request');
        assert.ok(logs.some(line => /task finished cycle=legacy-cycle status=completed-with-errors/.test(line)));
        assert.ok(logs.some(line => /blocked task recovered cycle=legacy-cycle resolved=cluster-render superseded=waze-on-cluster,dpf_monitor installed=8 failed=2 status=completed-with-errors/.test(line)));
        assert.ok(logs.some(line => /task started cycle=cycle-new targets=3 ids=ambient_config,redline,waze-on-cluster/.test(line)));
        let saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.deepEqual(saved.pendingRestart, pendingRestart, 'pendingRestart must be preserved exactly');
        assert.equal(saved.task.cycleId, 'cycle-new');
        assert.deepEqual(saved.task.targets.map(target => target.id), ['ambient_config', 'redline', 'waze-on-cluster']);
        assert.deepEqual(saved.task.targets.map(target => target.targetVersion), ['2.8.25', '2.2.2', '0.19.1']);
        assert.equal(saved.task.targets.some(target => [
            'idrive7-renderd', 'mgu-inputgate', 'cluster-render', 'service',
            'car_vitals', 'dtc_scanner', 'live_data', 'warmup'
        ].indexOf(target.id) >= 0), false, 'successful installed targets must not be repeated');
        assert.equal(saved.task.recovery.blockedRecovered, true);
        assert.equal(saved.task.recovery.blockedCycleId, 'legacy-cycle');
        assert.deepEqual(saved.task.recovery.resolved, ['cluster-render']);
        assert.deepEqual(saved.task.recovery.superseded, ['waze-on-cluster', 'dpf_monitor']);
        assert.deepEqual(saved.task.recovery.failed, [
            { id: 'ambient_config', error: 'no internet (the uplink is down)' },
            { id: 'redline', error: 'install failed: the app manager could not update redline 2.1.34: APP_NOT_INSTALLED' }
        ]);
        await runtime.tick();
        assert.deepEqual(installs, ['ambient_config'], 'new task continues with the current catalog target only');
        runtime.close();
        removeDir(dir);
    }

    // 10b. Recovery without a newer catalog update keeps the finalized old task
    //      in state (so the recovered target's actual installed version and the
    //      original failures remain visible) and preserves pendingRestart.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-recover-only-'));
        const stateFile = path.join(dir, 'task-state.json');
        const pendingRestart = legacyPendingRestart();
        fs.writeFileSync(stateFile, JSON.stringify({
            version: 1, task: legacyTaskFixture(), pendingRestart, savedAt: 2000
        }), { mode: 0o600 });
        const env = updater([
            row('cluster-render', { kind: 'tool', title: 'cluster-render', source: 'idrive-apps',
                installed: '0.10.0', version: '0.10.0', status: 'installed' })
        ]);
        const installs = [];
        const logs = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 3000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => { installs.push(id); },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        const result = runtime.begin({ cycleId: 'cycle-none', wake: true, fresh: true, state: env });
        assert.equal(result.started, false);
        assert.equal(result.reason, 'no-updates');
        assert.deepEqual(installs, []);
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(saved.task.cycleId, 'legacy-cycle');
        assert.equal(saved.task.status, 'completed-with-errors');
        assert.equal(saved.task.partial, true);
        const recovered = saved.task.targets.find(target => target.id === 'cluster-render');
        assert.equal(recovered.status, 'installed');
        assert.equal(recovered.installedVersion, '0.10.0');
        assert.equal(saved.task.targets.find(target => target.id === 'idrive7-renderd').status, 'installed');
        assert.equal(saved.task.targets.find(target => target.id === 'ambient_config').status, 'failed');
        assert.equal(saved.task.targets.find(target => target.id === 'ambient_config').error, 'no internet (the uplink is down)');
        assert.equal(saved.task.targets.find(target => target.id === 'waze-on-cluster').status, 'superseded');
        assert.equal(saved.task.targets.find(target => target.id === 'dpf_monitor').status, 'superseded');
        assert.deepEqual(saved.pendingRestart, pendingRestart);
        assert.ok(logs.some(line => /blocked task recovered cycle=legacy-cycle resolved=cluster-render/.test(line)));
        runtime.close();
        removeDir(dir);
    }

    // 11. Recovery refuses ambiguous, old-version, non-fresh and unsafe-block states
    //     (fail closed, state unchanged, no install request, pendingRestart kept).
    {
        const cases = [
            {
                name: 'ambiguous requested still update',
                rows: [row('cluster-render', { kind: 'tool', source: 'idrive-apps', installed: '0.9.12', version: '0.9.14', status: 'update' })],
                fresh: true,
                expected: /blocked task recovery refused cycle=legacy-cycle reason=unresolved-targets unresolved=cluster-render:install-result-ambiguous/
            },
            {
                name: 'installed older than target',
                rows: [row('cluster-render', { kind: 'tool', source: 'idrive-apps', installed: '0.9.13', version: '0.9.14', status: 'installed' })],
                fresh: true,
                expected: /blocked task recovery refused cycle=legacy-cycle reason=unresolved-targets unresolved=cluster-render:verify-uncertain/
            },
            {
                name: 'non-fresh cycle',
                rows: [row('cluster-render', { kind: 'tool', source: 'idrive-apps', installed: '0.10.0', version: '0.10.0', status: 'installed' })],
                fresh: false,
                expected: null
            },
            {
                name: 'unsafe block reason',
                reason: 'component-critical: mgu-updater failed',
                rows: [row('cluster-render', { kind: 'tool', source: 'idrive-apps', installed: '0.10.0', version: '0.10.0', status: 'installed' })],
                fresh: true,
                expected: /blocked task recovery refused cycle=legacy-cycle reason=block-reason-not-recoverable/
            },
            {
                name: 'critical requested component error',
                taskOverrides: {
                    targets: [{
                        id: 'mgu-updater', kind: 'tool', title: 'mgu-updater', source: 'mgu-store',
                        fromVersion: '0.8.90', targetVersion: '0.8.92', status: 'requested', error: null,
                        attempts: 1, requestedAt: 1000, completedAt: null
                    }]
                },
                rows: [row('mgu-updater', { kind: 'tool', source: 'mgu-store', installed: '0.8.90', version: '0.8.92', status: 'installed', error: 'update failed' })],
                fresh: true,
                expected: /blocked task recovery refused cycle=legacy-cycle reason=unresolved-targets unresolved=mgu-updater:component-critical/
            }
        ];
        for (const item of cases) {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-recover-refuse-'));
            const stateFile = path.join(dir, 'task-state.json');
            const task = legacyTaskFixture(Object.assign(item.taskOverrides || {}, item.reason ? { reason: item.reason } : {}));
            const pendingRestart = legacyPendingRestart();
            fs.writeFileSync(stateFile, JSON.stringify({ version: 1, task, pendingRestart, savedAt: 2000 }), { mode: 0o600 });
            const env = updater(item.rows);
            const installs = [];
            const logs = [];
            const runtime = taskRuntime.create({
                stateFile, now: () => 3000, log: line => logs.push(line), bootId: 'boot-1',
                requestStatus: async () => env,
                requestInstall: async id => { installs.push(id); },
                getSettings: () => makeSettings(),
                notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
            });
            const result = runtime.begin({ cycleId: 'cycle-new', wake: true, fresh: item.fresh, state: env });
            assert.equal(result.started, false, item.name);
            assert.equal(result.blocked, true, item.name);
            assert.equal(result.reason, 'previous-task-blocked', item.name);
            assert.deepEqual(installs, [], item.name + ': no install request');
            const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            assert.equal(saved.task.status, 'blocked', item.name + ': task stays blocked');
            assert.equal(saved.task.cycleId, 'legacy-cycle', item.name);
            assert.deepEqual(saved.pendingRestart, pendingRestart, item.name + ': pendingRestart preserved');
            if (item.expected) assert.ok(logs.some(line => item.expected.test(line)), item.name + ': ' + logs.join(' | '));
            runtime.close();
            removeDir(dir);
        }
    }

    // 12. Recovery handles requested, requesting, pending, failed and installed
    //     together; a non-critical requested failure becomes failed, a newer
    //     requested version records the real installed version.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-task-recover-mixed-'));
        const stateFile = path.join(dir, 'task-state.json');
        const pendingRestart = legacyPendingRestart();
        const task = legacyTaskFixture({
            cycleId: 'legacy-cycle', reason: 'install-result-ambiguous: comp-c still old',
            targets: [
                { id: 'comp-a', kind: 'tool', title: 'A', source: 's1', fromVersion: '1.0.0', targetVersion: '1.0.0', status: 'installed', error: null, attempts: 1, requestedAt: 1000, completedAt: 1100 },
                { id: 'comp-d', kind: 'app', title: 'D', source: 's1', fromVersion: '1.0.0', targetVersion: '2.0.0', status: 'failed', error: 'original failure', attempts: 1, requestedAt: 1100, completedAt: 1200 },
                { id: 'comp-b', kind: 'tool', title: 'B', source: 's1', fromVersion: '1.0.0', targetVersion: '2.0.0', status: 'requested', error: null, attempts: 1, requestedAt: 1200, completedAt: null },
                { id: 'comp-c', kind: 'app', title: 'C', source: 's1', fromVersion: '3.0.0', targetVersion: '3.1.0', status: 'requesting', error: null, attempts: 1, requestedAt: 1300, completedAt: null },
                { id: 'comp-e', kind: 'app', title: 'E', source: 's1', fromVersion: '4.0.0', targetVersion: '4.1.0', status: 'pending', error: null, attempts: 0, requestedAt: null, completedAt: null }
            ]
        });
        fs.writeFileSync(stateFile, JSON.stringify({ version: 1, task, pendingRestart, savedAt: 2000 }), { mode: 0o600 });
        const env = updater([
            row('comp-a', { kind: 'tool', title: 'A', source: 's1', installed: '1.0.0', version: '1.0.0', status: 'installed' }),
            row('comp-b', { kind: 'tool', title: 'B', source: 's1', installed: '2.1.0', version: '2.1.0', status: 'installed' }),
            row('comp-c', { title: 'C', source: 's1', installed: '3.0.0', version: '3.1.0', status: 'installed', error: 'updater component error' }),
            row('comp-x', { title: 'X', source: 's1', installed: '1.0.0', version: '2.0.0', status: 'update' })
        ]);
        const installs = [];
        const logs = [];
        const runtime = taskRuntime.create({
            stateFile, now: () => 3000, log: line => logs.push(line), bootId: 'boot-1',
            requestStatus: async () => env,
            requestInstall: async id => { installs.push(id); },
            getSettings: () => makeSettings(),
            notifier: { text: taskText, send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) }
        });
        const result = runtime.begin({ cycleId: 'cycle-new', wake: true, fresh: true, state: env });
        assert.equal(result.started, true);
        assert.deepEqual(installs, []);
        assert.ok(logs.some(line => /blocked task recovered cycle=legacy-cycle resolved=comp-b superseded=comp-e installed=2 failed=2 status=completed-with-errors/.test(line)));
        const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.deepEqual(saved.pendingRestart, pendingRestart);
        assert.equal(saved.task.cycleId, 'cycle-new');
        assert.deepEqual(saved.task.targets.map(target => target.id), ['comp-x']);
        assert.equal(saved.task.recovery.blockedRecovered, true);
        assert.deepEqual(saved.task.recovery.resolved, ['comp-b']);
        assert.deepEqual(saved.task.recovery.superseded, ['comp-e']);
        assert.deepEqual(saved.task.recovery.failed, [
            { id: 'comp-d', error: 'original failure' },
            { id: 'comp-c', error: 'updater component error' }
        ]);
        await runtime.tick();
        assert.deepEqual(installs, ['comp-x']);
        runtime.close();
        removeDir(dir);
    }

    console.log('Background Tool automatic update task runtime checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
