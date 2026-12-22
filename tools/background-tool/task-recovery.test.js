'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const recovery = require('./task-recovery');
const manifest = require('./component.json');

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

function writeTask(file, task) {
    fs.writeFileSync(file, JSON.stringify({
        version: 1, task, pendingRestart: null, savedAt: 1000
    }), { mode: 0o600 });
}

function makeFakeSystemctl(dir) {
    const script = path.join(dir, 'fake-systemctl.sh');
    fs.writeFileSync(script, [
        '#!/bin/sh',
        'echo "$*" >> "$FAKE_SYSTEMCTL_LOG"',
        'if [ "$1" = "is-active" ]; then',
        '  if [ "$FAKE_SYSTEMCTL_ACTIVE" = "1" ]; then exit 0; else exit 3; fi',
        'fi',
        'exit 0'
    ].join('\n') + '\n', { mode: 0o755 });
    fs.chmodSync(script, 0o755);
    return script;
}

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

(async () => {
    // Manifest/units: recovery files and the activate hook ship with the
    // tool, but the recovery service/timer are installed outside Deploy's
    // unit ownership so a rollback to 0.3.7 cannot remove them.
    assert.equal(manifest.version, '0.3.16');
    assert.ok(manifest.files.some(file => file.path === 'task-recovery.js'));
    assert.ok(manifest.files.some(file => file.path === 'pending-restart-observer.js'));
    assert.ok(manifest.files.some(file => file.path === 'gear-source.js'));
    assert.ok(manifest.files.some(file => file.path === 'restart-executor.js'));
    assert.ok(manifest.files.some(file => file.path === 'activate.js'));
    assert.ok(manifest.files.some(file => file.path === 'bmrmodz-background-tool-recovery.service'));
    assert.ok(manifest.files.some(file => file.path === 'bmrmodz-background-tool-recovery.timer'));
    assert.ok(!manifest.units.some(unit => unit.name === 'bmrmodz-background-tool-recovery.service'));
    assert.ok(!manifest.units.some(unit => unit.name === 'bmrmodz-background-tool-recovery.timer'));
    assert.ok(!manifest.enable.some(entry => entry.unit === 'bmrmodz-background-tool-recovery.timer'));
    assert.equal(manifest.restart.indexOf('bmrmodz-background-tool-recovery.timer'), -1);
    assert.deepEqual(manifest.activate, ['node', 'activate.js']);
    const serviceUnit = fs.readFileSync(path.join(__dirname, 'bmrmodz-background-tool.service'), 'utf8');
    assert.ok(/^Restart=always$/m.test(serviceUnit));
    const timerUnit = fs.readFileSync(path.join(__dirname, 'bmrmodz-background-tool-recovery.timer'), 'utf8');
    assert.ok(/^OnUnitActiveSec=30s$/m.test(timerUnit));
    assert.ok(/^Unit=bmrmodz-background-tool-recovery\.service$/m.test(timerUnit));
    const recoveryUnit = fs.readFileSync(path.join(__dirname, 'bmrmodz-background-tool-recovery.service'), 'utf8');
    assert.ok(recoveryUnit.indexOf('/var/opt/bmrmodz-background-tool/recovery/task-recovery.js') >= 0);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-recovery-'));
    const stateFile = path.join(dir, 'task-state.json');
    const logFile = path.join(dir, 'systemctl.log');
    const socketPath = path.join(dir, 'ctl.sock');
    const fakeSystemctl = makeFakeSystemctl(dir);
    process.env.FAKE_SYSTEMCTL_LOG = logFile;
    function calls() {
        try { return fs.readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean); }
        catch (_) { return []; }
    }
    function resetCalls() { try { fs.unlinkSync(logFile); } catch (_) {} }
    const options = {
        stateFile, socket: socketPath, unit: 'bmrmodz-background-tool.service',
        systemctl: fakeSystemctl, timeoutMs: 300, log: () => {}
    };

    // No persisted task: nothing to do, no systemctl calls.
    process.env.FAKE_SYSTEMCTL_ACTIVE = '0';
    let result = await recovery.runRecovery(options);
    assert.equal(result.action, 'none');
    assert.equal(result.reason, 'no-active-task');
    assert.deepEqual(calls(), []);

    // Finished task: nothing to do.
    writeTask(stateFile, { cycleId: 'c-done', status: 'completed', targets: [] });
    result = await recovery.runRecovery(options);
    assert.equal(result.action, 'none');
    assert.deepEqual(calls(), []);

    // Unfinished task + inactive service: independent timer restarts service.
    writeTask(stateFile, { cycleId: 'c-active', status: 'waiting-updater', targets: [] });
    resetCalls();
    process.env.FAKE_SYSTEMCTL_ACTIVE = '0';
    result = await recovery.runRecovery(options);
    assert.equal(result.action, 'restart');
    assert.equal(result.reason, 'service-inactive');
    assert.equal(result.ok, true);
    assert.deepEqual(calls(), [
        'is-active --quiet bmrmodz-background-tool.service',
        'restart bmrmodz-background-tool.service'
    ]);

    // Healthy service control socket: no restart.
    resetCalls();
    process.env.FAKE_SYSTEMCTL_ACTIVE = '1';
    const server = net.createServer(socket => {
        socket.setEncoding('utf8');
        socket.on('data', () => socket.end(JSON.stringify({ ok: true, api: 1 }) + '\n'));
        socket.on('error', () => {});
    });
    await new Promise(resolve => server.listen(socketPath, resolve));
    result = await recovery.runRecovery(options);
    assert.equal(result.action, 'none');
    assert.equal(result.reason, 'service-healthy');
    assert.deepEqual(calls(), ['is-active --quiet bmrmodz-background-tool.service']);
    result = await recovery.runRecovery(options);
    assert.equal(result.action, 'none');

    // Active service whose control socket does not answer: restart it.
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(socketPath); } catch (_) {}
    resetCalls();
    result = await recovery.runRecovery(options);
    assert.equal(result.action, 'restart');
    assert.equal(result.reason, 'service-unhealthy');
    assert.deepEqual(calls(), [
        'is-active --quiet bmrmodz-background-tool.service',
        'restart bmrmodz-background-tool.service'
    ]);

    // Old (downgraded 0.3.7) service cannot observe external requests:
    // recovery records the Updater/MGU Deploy pending reboot in task-state
    // and reloads the service once; repeated runs are idempotent.
    {
        try { fs.unlinkSync(stateFile); } catch (_) {}
        process.env.FAKE_SYSTEMCTL_ACTIVE = '1';
        const oldServer = net.createServer(socket => {
            socket.setEncoding('utf8');
            socket.on('data', () => socket.end(JSON.stringify({ ok: true, api: 1, version: '0.3.7' }) + '\n'));
            socket.on('error', () => {});
        });
        await new Promise(resolve => oldServer.listen(socketPath, resolve));
        const updaterState = {
            type: 'state', online: true, rebooting: false, safeMode: null,
            components: [{
                id: 'bmrmodz-background-tool', kind: 'tool', title: 'Background Tool',
                installed: '0.3.7', version: '0.1.11', status: 'newer',
                pendingReboot: true, nextStart: null, source: 's-d891'
            }]
        };
        const deployState = {
            ok: true,
            entries: [{ id: 'bmrmodz-background-tool', reason: 'recmgr entry takes effect after reboot', boot: 'boot-2' }]
        };
        const oldOptions = Object.assign({}, options, {
            bootId: 'boot-2', now: () => 7000,
            requestUpdaterStatus: async () => updaterState,
            readDeployPending: () => deployState
        });
        resetCalls();
        let oldResult = await recovery.runRecovery(oldOptions);
        assert.equal(oldResult.action, 'restart');
        assert.equal(oldResult.reason, 'pending-restart-reload');
        assert.equal(oldResult.ok, true);
        assert.deepEqual(calls(), [
            'is-active --quiet bmrmodz-background-tool.service',
            'restart bmrmodz-background-tool.service'
        ]);
        let oldSaved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.ok(oldSaved.pendingRestart);
        assert.equal(oldSaved.pendingRestart.origin, 'external');
        assert.equal(oldSaved.pendingRestart.bootId, 'boot-2');
        const oldComponent = oldSaved.pendingRestart.components.find(item => item.id === 'bmrmodz-background-tool');
        assert.equal(oldComponent.reason, 'recmgr entry takes effect after reboot');
        assert.equal(oldComponent.source, 's-d891');
        assert.equal(oldComponent.origin, 'updater+mgu-deploy');
        assert.equal(oldComponent.installedVersion, '0.3.7');
        const oldIdentity = oldSaved.pendingRestart.id;
        const oldNotice = oldSaved.pendingRestart.notice.id;

        resetCalls();
        oldResult = await recovery.runRecovery(oldOptions);
        assert.equal(oldResult.action, 'none');
        assert.equal(oldResult.reason, 'service-healthy');
        assert.deepEqual(calls(), ['is-active --quiet bmrmodz-background-tool.service']);
        oldSaved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(oldSaved.pendingRestart.id, oldIdentity);
        assert.equal(oldSaved.pendingRestart.notice.id, oldNotice);

        // Pending restart alone keeps recovery working even when the service
        // is inactive.
        process.env.FAKE_SYSTEMCTL_ACTIVE = '0';
        resetCalls();
        oldResult = await recovery.runRecovery(oldOptions);
        assert.equal(oldResult.action, 'restart');
        assert.equal(oldResult.reason, 'service-inactive');
        assert.deepEqual(calls(), [
            'is-active --quiet bmrmodz-background-tool.service',
            'restart bmrmodz-background-tool.service'
        ]);

        // Corrupt state is never overwritten or acted on blindly.
        fs.writeFileSync(stateFile, '{');
        resetCalls();
        const corrupt = await recovery.runRecovery(oldOptions);
        assert.equal(corrupt.action, 'none');
        assert.equal(corrupt.reason, 'state-unreadable');
        assert.deepEqual(calls(), []);
        await new Promise(resolve => oldServer.close(resolve));
        try { fs.unlinkSync(socketPath); } catch (_) {}
    }

    await flush();
    removeDir(dir);
    console.log('Background Tool task recovery watchdog checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
