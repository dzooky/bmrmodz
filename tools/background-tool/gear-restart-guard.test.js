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

function settings(overrides) {
    return Object.assign({
        backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
        automaticInstall: true, automaticRestart: true,
        language: 'sk', targets: ['kombi', 'hud'],
        timing: { blinkMs: 0, durationMs: 3000 }
    }, overrides || {});
}

function pendingState(bootId) {
    const at = 1000;
    return {
        version: 1,
        task: null,
        pendingRestart: {
            id: 'mgr-gear-1',
            createdAt: at,
            bootId: bootId || 'boot-1',
            cycleId: 'cycle-1',
            status: 'pending',
            origin: 'external',
            observedAt: at,
            verificationError: '',
            components: [{
                id: 'app-a', title: 'App A', targetVersion: '2.0.0', kind: 'app',
                source: 's-test', origin: 'updater', reason: 'pendingReboot',
                observedAt: at, installedVersion: '1.0.0'
            }],
            notice: {
                id: 'msn-restart-seed', sentTargets: [], done: false,
                lastAttemptAt: null, cycleId: 'cycle-1'
            },
            waitingNotice: {
                id: 'msn-waitp-seed', sentTargets: [], done: false,
                lastAttemptAt: null, cycleId: 'cycle-1'
            },
            lastGearKey: '',
            restartRequestedAt: null,
            restartRequestedBoot: null,
            restartBlockedLog: ''
        },
        savedAt: at
    };
}

function makeRuntime(options) {
    options = options || {};
    const dir = options.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'bt-gear-guard-'));
    const stateFile = path.join(dir, 'task-state.json');
    if (!fs.existsSync(stateFile)) {
        fs.writeFileSync(stateFile, JSON.stringify(options.initial || pendingState(options.bootId)), { mode: 0o600 });
    }
    const notices = [];
    const logs = [];
    const events = [];
    let gearReadCount = 0;
    let restartCount = 0;
    let wallNow = options.now === undefined ? 1000 : options.now;
    let settingsValue = settings(options.settings);
    let gearValue = options.gear === undefined ? { valid: true, value: 'D' } : options.gear;
    let gearQueue = options.gearQueue || null;
    const envState = {
        type: 'state', online: true, rebooting: false, safeMode: null,
        components: []
    };
    const runtime = taskRuntime.create({
        stateFile,
        now: () => wallNow,
        log: line => logs.push(line),
        bootId: options.bootId || 'boot-1',
        requestStatus: async () => envState,
        requestInstall: async () => {},
        getSettings: () => settingsValue,
        notifier: {
            text: (kind, values, reg) => messages.formatTaskMessage(kind, values || {}, reg && reg.language),
            send: async spec => {
                notices.push(spec);
                events.push('notice:' + spec.id);
                return { sentTargets: spec.targets.slice(), targets: spec.targets.slice() };
            }
        },
        readGear: typeof options.readGear === 'function'
            ? async () => {
                gearReadCount++;
                return options.readGear(gearReadCount, runtime);
            }
            : async () => {
                gearReadCount++;
                if (gearQueue && gearQueue.length) return gearQueue.shift();
                if (gearValue instanceof Error) throw gearValue;
                return gearValue;
            },
        requestRestart: typeof options.requestRestart === 'function'
            ? async () => { restartCount++; events.push('restart'); return options.requestRestart(restartCount); }
            : (async () => { restartCount++; events.push('restart'); }),
        readDeployPending: () => ({ ok: true, entries: [] })
    });
    return {
        dir, stateFile, runtime, notices, logs,
        events() { return events; },
        setGear(value) { gearValue = value; },
        setGearQueue(list) { gearQueue = list; },
        setSettings(next) { settingsValue = Object.assign({}, settingsValue, next || {}); },
        advance(ms) { wallNow += ms; },
        gearReads() { return gearReadCount; },
        restarts() { return restartCount; },
        saved() { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); },
        waitingNotices() { return notices.filter(n => String(n.id).indexOf('msn-waitp') === 0); },
        restartNotices() { return notices.filter(n => String(n.id).indexOf('msn-restart') === 0); },
        restartingNotices() { return notices.filter(n => String(n.id).indexOf('msn-reboot') === 0); },
        cleanup() { runtime.close(); removeDir(dir); }
    };
}

(async () => {
    // 1. P + automaticRestart=true -> restart permitted, with a fresh second
    //    P verification immediately before requestRestart; same-boot repeat
    //    does not request again. Engine running is not a condition.
    {
        const h = makeRuntime({ gear: { valid: true, value: 'P', engineRunning: true, rpm: 1500 } });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 1, 'confirmed P permits one restart');
        assert.equal(h.gearReads(), 2, 'P is re-verified immediately before requestRestart');
        assert.equal(h.waitingNotices().length, 0);
        const rebooting = h.restartingNotices();
        assert.equal(rebooting.length, 1, 'restarting notice sent before the restart');
        assert.deepEqual(rebooting[0].targets, ['kombi', 'hud']);
        assert.equal(rebooting[0].text, 'Prebieha reštart MGU.');
        assert.equal(rebooting[0].blinkMs, 0);
        assert.equal(rebooting[0].durationMs, 3000);
        const events = h.events();
        assert.ok(events.indexOf('restart') > events.findIndex(event => event.indexOf('notice:msn-reboot') === 0),
            'restarting notice must be delivered before requestRestart');
        const saved = h.saved();
        assert.equal(saved.pendingRestart.restartRequestedBoot, 'boot-1');
        assert.equal(saved.pendingRestart.lastGearKey, 'gear-P');
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 1, 'same boot does not repeat the restart request');
        assert.equal(h.gearReads(), 2);
        h.cleanup();
    }

    // 2. D/N/R + automaticRestart=true -> waiting for P, no restart, a single
    //    understandable waiting notification per target per wake cycle, with
    //    no repeats on later polls and a reminder only in a new wake cycle.
    {
        const h = makeRuntime({ gear: { valid: true, value: 'D' } });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0);
        assert.equal(h.restartingNotices().length, 0, 'no restarting notice while waiting for P');
        let waiting = h.waitingNotices();
        assert.equal(waiting.length, 1);
        assert.deepEqual(waiting[0].targets, ['kombi', 'hud']);
        assert.equal(waiting[0].text, 'Reštart MGU čaká na zaradenie P.');
        assert.equal(waiting[0].blinkMs, 0);
        assert.equal(waiting[0].durationMs, 3000);
        assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-D');
        await h.runtime.tick({ cycleId: 'cycle-1' });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.waitingNotices().length, 1, 'polling does not repeat the waiting notice');
        for (const value of ['N', 'R']) {
            h.setGear({ valid: true, value });
            await h.runtime.tick({ cycleId: 'cycle-1' });
            assert.equal(h.restarts(), 0, value + ' must not restart');
            assert.equal(h.waitingNotices().length, 1, value + ' keeps the cycle dedup');
            assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-' + value);
        }
        h.advance(1000);
        await h.runtime.tick({ cycleId: 'cycle-2' });
        waiting = h.waitingNotices();
        assert.equal(waiting.length, 2, 'a new wake cycle repeats the waiting notice');
        assert.deepEqual(waiting[1].targets, ['kombi', 'hud']);
        assert.ok(String(waiting[1].id).indexOf('cycle-2') < 0);
        assert.notEqual(waiting[1].id, waiting[0].id);
        h.cleanup();
    }

    // 3. D -> P transition performs the restart after the fresh P confirmation.
    {
        const h = makeRuntime({ gear: { valid: true, value: 'D' } });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0);
        assert.equal(h.waitingNotices().length, 1);
        h.setGear({ valid: true, value: 'P' });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 1);
        assert.equal(h.gearReads(), 3, 'one D read followed by two P reads');
        assert.equal(h.waitingNotices().length, 1);
        assert.equal(h.restartingNotices().length, 1);
        assert.equal(h.restartingNotices()[0].text, 'Prebieha reštart MGU.');
        h.cleanup();
    }

    // 4. P changes before requestRestart -> blocked; the second immediate
    //    verification sees a non-P selector and never calls requestRestart.
    {
        const h = makeRuntime({ gearQueue: [{ valid: true, value: 'P' }, { valid: true, value: 'D' }] });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0, 'P changing to D before requestRestart blocks restart');
        assert.equal(h.gearReads(), 2);
        assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-D');
        assert.equal(h.saved().pendingRestart.restartRequestedBoot, null);
        assert.equal(h.waitingNotices().length, 1);
        assert.equal(h.restartingNotices().length, 0, 'no restarting notice when the restart is blocked');
        h.cleanup();
    }
    {
        const h = makeRuntime({ gearQueue: [{ valid: true, value: 'P' }, { valid: false, value: null }] });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0, 'P changing to unavailable before requestRestart blocks restart');
        assert.equal(h.gearReads(), 2);
        assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-unknown');
        assert.equal(h.waitingNotices().length, 0);
        assert.equal(h.restartingNotices().length, 0);
        h.cleanup();
    }

    // 5. Unknown, unavailable, throwing or malformed selector state can never
    //    request a restart, and the pendingRestart remains persisted.
    {
        const cases = [
            { valid: false, value: null },
            { valid: true, value: 'X' },
            null,
            new Error('data tool unavailable')
        ];
        for (const gearValue of cases) {
            const h = makeRuntime({ gear: gearValue });
            await h.runtime.tick({ cycleId: 'cycle-1' });
            await h.runtime.tick({ cycleId: 'cycle-1' });
            assert.equal(h.restarts(), 0, 'unavailable/invalid gear never restarts');
            assert.ok(h.saved().pendingRestart, 'pendingRestart survives');
            assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-unknown');
            assert.equal(h.waitingNotices().length, 0);
            h.cleanup();
        }
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-gear-none-'));
        const stateFile = path.join(dir, 'task-state.json');
        fs.writeFileSync(stateFile, JSON.stringify(pendingState('boot-1')));
        const runtime = taskRuntime.create({
            stateFile, now: () => 1000, log: () => {}, bootId: 'boot-1',
            requestStatus: async () => ({ type: 'state', online: true, rebooting: false, safeMode: null, components: [] }),
            requestInstall: async () => {},
            getSettings: () => settings({ automaticRestart: true }),
            notifier: { text: (kind, values, reg) => messages.formatTaskMessage(kind, values || {}, reg && reg.language), send: async spec => ({ sentTargets: spec.targets.slice(), targets: spec.targets.slice() }) },
            readGear: null,
            requestRestart: async () => { throw Error('must not restart without gear source'); }
        });
        await runtime.tick({ cycleId: 'cycle-1' });
        const savedNoGear = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(savedNoGear.pendingRestart);
        assert.equal(savedNoGear.pendingRestart.restartBlockedLog, 'gear-unavailable');
        runtime.close();
        removeDir(dir);
    }

    // 6. automaticRestart=false only notifies the required restart; gear is
    //    never read and restart is never requested.
    {
        const h = makeRuntime({ settings: { automaticRestart: false }, gear: { valid: true, value: 'P' } });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.gearReads(), 0);
        assert.equal(h.restarts(), 0);
        assert.equal(h.waitingNotices().length, 0);
        assert.equal(h.restartingNotices().length, 0, 'no restarting notice when automatic restart is off');
        const notices = h.restartNotices();
        assert.equal(notices.length, 1);
        assert.equal(notices[0].text, 'Nutný reštart MGU');
        assert.deepEqual(notices[0].targets, ['kombi', 'hud']);
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restartNotices().length, 1);
        assert.ok(h.saved().pendingRestart);
        h.cleanup();
    }

    // 7. Service restart during the wait for P preserves pendingRestart,
    //    dedup and resumes gear monitoring; shifting to P then restarts once.
    {
        const h1 = makeRuntime({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'bt-gear-restart-')) });
        await h1.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h1.restarts(), 0);
        assert.equal(h1.waitingNotices().length, 1);
        const saved1 = h1.saved();
        assert.ok(saved1.pendingRestart);
        assert.equal(saved1.pendingRestart.waitingNotice.done, true);
        const dir = h1.dir;
        h1.runtime.close();

        const h2 = makeRuntime({ dir, gear: { valid: true, value: 'D' } });
        await h2.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h2.restarts(), 0);
        assert.equal(h2.waitingNotices().length, 0, 'same wake cycle after service restart is deduplicated');
        assert.ok(h2.saved().pendingRestart);
        h2.setGear({ valid: true, value: 'P' });
        await h2.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h2.restarts(), 1, 'after service restart, P executes the restart once');
        assert.equal(h2.restartingNotices().length, 1);
        assert.equal(h2.restartingNotices()[0].text, 'Prebieha reštart MGU.');
        assert.ok(h2.saved().pendingRestart);
        h2.cleanup();
    }

    // 8. New message is translated for every supported language and respected
    //    target flags for the waiting notice.
    {
        assert.equal(messages.formatTaskMessage('restartWaitingP', {}, 'sk'), 'Reštart MGU čaká na zaradenie P.');
        assert.equal(messages.formatTaskMessage('restartWaitingP', {}, 'en'), 'Restart pending: shift to P.');
        assert.equal(messages.formatTaskMessage('restartWaitingP', {}, 'de'), 'Neustart ausstehend: auf P schalten.');
        const keys = Object.keys(messages.KEYS).map(kind => messages.KEYS[kind]).sort();
        for (const language of Object.keys(messages.TRANSLATIONS)) {
            assert.deepEqual(Object.keys(messages.TRANSLATIONS[language]).sort(), keys, language);
        }
        const h = makeRuntime({
            gear: { valid: true, value: 'D' },
            settings: { notifyHud: false, notifyKombi: true, language: 'en' }
        });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.waitingNotices().length, 1);
        assert.deepEqual(h.waitingNotices()[0].targets, ['kombi']);
        assert.equal(h.waitingNotices()[0].text, 'Restart pending: shift to P.');
        h.cleanup();
    }

    // 9. D -> P -> D: P is observed on the first read of the next evaluation
    //    but the selector has already left P before the immediate second
    //    check; no restart is requested and the waiting notice stays deduplicated.
    {
        const h = makeRuntime({
            gearQueue: [
                { valid: true, value: 'D' },
                { valid: true, value: 'P' },
                { valid: true, value: 'D' }
            ]
        });
        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0);
        assert.equal(h.gearReads(), 1);
        assert.equal(h.waitingNotices().length, 1);
        assert.equal(h.saved().pendingRestart.lastGearKey, 'gear-D');

        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0, 'D -> P -> D before requestRestart must not restart');
        assert.equal(h.gearReads(), 3, 'P is followed by the immediate D confirmation read');
        const saved = h.saved();
        assert.equal(saved.pendingRestart.lastGearKey, 'gear-D');
        assert.equal(saved.pendingRestart.restartRequestedAt, null);
        assert.equal(saved.pendingRestart.restartRequestedBoot, null);
        assert.equal(h.waitingNotices().length, 1, 'waiting notice remains deduplicated');

        await h.runtime.tick({ cycleId: 'cycle-1' });
        assert.equal(h.restarts(), 0);
        assert.equal(h.gearReads(), 4);
        assert.equal(h.waitingNotices().length, 1);
        assert.equal(h.restartingNotices().length, 0);
        assert.ok(h.saved().pendingRestart);
        h.cleanup();
    }

    console.log('Gear P automatic restart guard checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
