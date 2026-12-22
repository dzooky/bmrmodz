'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const executor = require('./restart-executor');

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

function updaterState(extra) {
    return Object.assign({ type: 'state', busy: null, rebooting: false, safeMode: null, components: [] }, extra || {});
}

(async () => {
    assert.equal(executor.updaterIdleReason(updaterState()), '');
    assert.equal(executor.updaterIdleReason(updaterState({ busy: { id: 'x' } })), 'updater busy');
    assert.equal(executor.updaterIdleReason(updaterState({ rebooting: true })), 'updater restarting');
    assert.equal(executor.updaterIdleReason(updaterState({ safeMode: { reason: 'x' } })), 'safe mode active');
    assert.equal(executor.updaterIdleReason(updaterState({ components: [{ id: 'a', queued: true }] })), 'updater queue busy');
    assert.equal(executor.updaterIdleReason(null), 'updater unavailable');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-restart-exec-'));
    const lockFile = path.join(dir, 'lock');
    fs.writeFileSync(lockFile, '1234 boot-1\n');
    assert.equal(executor.deployLockHeld(lockFile, 'boot-1', () => true), true);
    assert.equal(executor.deployLockHeld(lockFile, 'boot-2', () => true), false);
    assert.equal(executor.deployLockHeld(lockFile, 'boot-1', () => false), false);
    assert.equal(executor.deployLockHeld(path.join(dir, 'missing'), 'boot-1', () => true), false);

    const marker = path.join(dir, 'restart-requested');
    executor.markRestart(marker, 'boot-1');
    assert.equal(fs.readFileSync(marker, 'utf8'), 'boot-1\n');

    // Successful authorized restart: marker written, then nsm_control called.
    const calls = [];
    const requestRestart = executor.create({
        bootId: 'boot-1',
        readUpdaterStatus: async () => updaterState(),
        deployLockHeld: () => false,
        markRestart: boot => { calls.push('mark:' + boot); },
        runCommand: () => { calls.push('command'); }
    });
    await requestRestart();
    assert.deepEqual(calls, ['mark:boot-1', 'command']);

    // Busy updater, active deploy lock or missing boot id fail closed before
    // writing the marker or invoking the restart command.
    for (const bad of [
        { readUpdaterStatus: async () => updaterState({ busy: { id: 'x' } }), error: /updater busy/ },
        { readUpdaterStatus: async () => updaterState({ rebooting: true }), error: /updater restarting/ },
        { readUpdaterStatus: async () => { throw Error('ENOENT'); }, error: /updater unavailable/ }
    ]) {
        const seen = [];
        const fn = executor.create({
            bootId: 'boot-1',
            readUpdaterStatus: bad.readUpdaterStatus,
            deployLockHeld: () => false,
            markRestart: () => seen.push('mark'),
            runCommand: () => seen.push('command')
        });
        let caught = null;
        try { await fn(); } catch (error) { caught = error; }
        assert.ok(caught && bad.error.test(caught.message), caught && caught.message);
        assert.deepEqual(seen, []);
    }
    {
        const seen = [];
        const fn = executor.create({
            bootId: 'boot-1',
            readUpdaterStatus: async () => updaterState(),
            deployLockHeld: () => true,
            markRestart: () => seen.push('mark'),
            runCommand: () => seen.push('command')
        });
        let caught = null;
        try { await fn(); } catch (error) { caught = error; }
        assert.ok(caught && /deploy in progress/.test(caught.message));
        assert.deepEqual(seen, []);
    }
    {
        const seen = [];
        const fn = executor.create({
            bootId: '',
            readUpdaterStatus: async () => updaterState(),
            deployLockHeld: () => false,
            markRestart: () => seen.push('mark'),
            runCommand: () => seen.push('command')
        });
        let caught = null;
        try { await fn(); } catch (error) { caught = error; }
        assert.ok(caught && /boot id unavailable/.test(caught.message));
        assert.deepEqual(seen, []);
    }

    // nsm_control refusal marker and non-zero exit are reported as failures.
    let caught = null;
    try {
        executor.create({
            bootId: 'boot-1',
            readUpdaterStatus: async () => updaterState(),
            deployLockHeld: () => false,
            markRestart: () => {},
            runCommand: () => { throw Error('restart refused: system is busy'); }
        });
        await executor.create({
            bootId: 'boot-1',
            readUpdaterStatus: async () => updaterState(),
            deployLockHeld: () => false,
            markRestart: () => {},
            runCommand: () => { throw Error('restart refused: system is busy'); }
        })();
    } catch (error) { caught = error; }
    assert.ok(caught && /restart refused/.test(caught.message));

    removeDir(dir);
    console.log('Authorized automatic restart executor checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
