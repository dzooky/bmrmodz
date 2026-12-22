'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const observer = require('./pending-restart-observer');

function cleanup(dir) {
    for (const name of fs.readdirSync(dir)) {
        try { fs.unlinkSync(path.join(dir, name)); } catch (_) {}
    }
    try { fs.rmdirSync(dir); } catch (_) {}
}

function updaterState(components) {
    return {
        type: 'state',
        online: true,
        rebooting: false,
        safeMode: null,
        components
    };
}

function row(id, extra) {
    return Object.assign({
        id,
        kind: 'tool',
        title: id,
        version: '2.0.0',
        installed: '1.0.0',
        status: 'installed',
        source: 's-test',
        pendingReboot: false,
        nextStart: null,
        error: null,
        queued: false
    }, extra || {});
}

function writeDeployFile(dir, pending, name) {
    const file = path.join(dir, name || 'deploy-state.json');
    fs.writeFileSync(file, JSON.stringify({
        pending_reboot: pending,
        tools: { 'bmrmodz-background-tool': { version: '0.3.7' } }
    }));
    return file;
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-observer-'));

    // 1. Deploy state file is read only as pending_reboot entries; an old
    //    boot's entry is ignored while the current boot's entry supplies the
    //    reason for the updater's pendingReboot row.
    const deployFile = writeDeployFile(dir, [
        { id: 'bmrmodz-background-tool', reason: 'recmgr entry takes effect after reboot', boot: 'boot-1' },
        { id: 'removed-on-old-boot', reason: 'starts at the next boot', boot: 'boot-0' }
    ]);
    const deployRead = observer.readDeployPending({ deployStateFile: deployFile });
    assert.equal(deployRead.ok, true);
    assert.equal(deployRead.entries.length, 2);
    assert.deepEqual(observer.readDeployPending({ deployStateFile: path.join(dir, 'missing.json') }),
        { ok: false, error: 'deploy state missing' });
    fs.writeFileSync(path.join(dir, 'bad.json'), '{');
    assert.equal(observer.readDeployPending({ deployStateFile: path.join(dir, 'bad.json') }).ok, false);

    const updater = updaterState([
        row('bmrmodz-background-tool', {
            title: 'Background Tool', installed: '0.3.7', version: '0.1.11', status: 'newer',
            source: 's-d891', pendingReboot: true
        }),
        row('app-remove', { kind: 'app', installed: '1.0.0', version: '1.0.0', status: 'installed', nextStart: 'remove' }),
        row('normal-app', { kind: 'app' })
    ]);
    const state = { version: 1, task: null, pendingRestart: null, savedAt: null };
    let result = observer.mergePendingRestart(state, updater, {
        bootId: 'boot-1', now: 1000, cycleId: 'msn-cycle-1', deployStateFile: deployFile
    });
    assert.equal(result.changed, true);
    assert.equal(result.created, true);
    assert.equal(result.deployOk, true);
    assert.ok(state.pendingRestart);
    assert.equal(state.pendingRestart.origin, 'external');
    assert.equal(state.pendingRestart.createdAt, 1000);
    assert.equal(state.pendingRestart.bootId, 'boot-1');
    assert.equal(state.pendingRestart.observedAt, 1000);
    assert.equal(state.pendingRestart.notice.cycleId, 'msn-cycle-1');
    assert.equal(state.pendingRestart.components.length, 2, 'deploy entry from the old boot is ignored');
    const bg = state.pendingRestart.components.find(item => item.id === 'bmrmodz-background-tool');
    assert.deepEqual({
        id: bg.id, title: bg.title, targetVersion: bg.targetVersion, kind: bg.kind,
        source: bg.source, origin: bg.origin, reason: bg.reason, observedAt: bg.observedAt,
        installedVersion: bg.installedVersion
    }, {
        id: 'bmrmodz-background-tool', title: 'Background Tool', targetVersion: '0.1.11', kind: 'tool',
        source: 's-d891', origin: 'updater+mgu-deploy', reason: 'recmgr entry takes effect after reboot',
        observedAt: 1000, installedVersion: '0.3.7'
    });
    const app = state.pendingRestart.components.find(item => item.id === 'app-remove');
    assert.equal(app.origin, 'updater');
    assert.equal(app.reason, 'nextStart:remove');
    assert.ok(result.events.some(line => /pending restart recorded origin=external/.test(line)));
    assert.ok(result.events.some(line => /id=bmrmodz-background-tool/.test(line)));

    // Repeated identical observation changes nothing: no new id, notice,
    // timestamp or duplicate component.
    const pendingId = state.pendingRestart.id;
    const noticeId = state.pendingRestart.notice.id;
    result = observer.mergePendingRestart(state, updater, {
        bootId: 'boot-1', now: 2000, cycleId: 'msn-cycle-1', deployStateFile: deployFile
    });
    assert.equal(result.changed, false);
    assert.equal(state.pendingRestart.id, pendingId);
    assert.equal(state.pendingRestart.notice.id, noticeId);
    assert.equal(state.pendingRestart.observedAt, 1000);
    assert.equal(state.pendingRestart.components.length, 2);

    // A newly reported component is merged into the same pending restart and
    // does not recreate the notice or identity.
    const updater2 = updaterState(updater.components.concat([
        row('new-app', { kind: 'app', pendingReboot: true, source: null })
    ]));
    result = observer.mergePendingRestart(state, updater2, {
        bootId: 'boot-1', now: 3000, cycleId: 'msn-cycle-2', deployStateFile: deployFile
    });
    assert.equal(result.changed, true);
    assert.deepEqual(result.added, ['new-app']);
    assert.equal(state.pendingRestart.id, pendingId);
    assert.equal(state.pendingRestart.notice.id, noticeId);
    assert.equal(state.pendingRestart.components.length, 3);
    assert.equal(state.pendingRestart.observedAt, 3000);
    // A deploy-only entry is captured with its own origin and reason.
    const deployOnlyFile = writeDeployFile(dir, [
        { id: 'deploy-only-tool', reason: 'the new version runs from its next start', boot: 'boot-1' }
    ], 'deploy-only.json');
    const emptyUpdater = updaterState([]);
    result = observer.mergePendingRestart(state, emptyUpdater, {
        bootId: 'boot-1', now: 3500, cycleId: 'msn-cycle-2', deployStateFile: deployOnlyFile
    });
    assert.equal(result.changed, true);
    const deployOnly = state.pendingRestart.components.find(item => item.id === 'deploy-only-tool');
    assert.equal(deployOnly.origin, 'mgu-deploy');
    assert.equal(deployOnly.reason, 'the new version runs from its next start');

    // Unstable updater state never creates or clears pending state.
    const beforeUnstable = JSON.stringify(state);
    result = observer.mergePendingRestart(state, { type: 'state', online: true, components: null }, {
        bootId: 'boot-1', now: 4000, deployStateFile: deployFile
    });
    assert.equal(result.changed, false);
    assert.equal(result.error, 'updater-unstable');
    assert.equal(JSON.stringify(state), beforeUnstable);
    // Offline internet is not an ambiguous local pending state.
    const offlineState = { version: 1, task: null, pendingRestart: null, savedAt: null };
    const offlineUpdater = updaterState([
        row('offline-app', { pendingReboot: true, status: 'installed', installed: '1.0.0', version: '1.0.0' })
    ]);
    offlineUpdater.online = false;
    result = observer.mergePendingRestart(offlineState, offlineUpdater, {
        bootId: 'boot-1', now: 4500, readDeployPending: () => ({ ok: true, entries: [] })
    });
    assert.equal(result.changed, true);
    assert.equal(offlineState.pendingRestart.components[0].id, 'offline-app');

    // 2. Upgrade compatibility: an old 0.3.7-style pendingRestart without
    //    metadata is enriched from the live observation without resetting
    //    its identity or notice deduplication.
    const legacy = {
        version: 1,
        task: null,
        pendingRestart: {
            id: 'mgr-old', createdAt: 500, bootId: 'boot-0', cycleId: null, status: 'pending',
            components: [{ id: 'bmrmodz-background-tool', title: 'Background Tool', targetVersion: null }],
            notice: { id: 'msn-restart-old', sentTargets: ['kombi', 'hud'], done: true, lastAttemptAt: 600 },
            lastGearKey: '', restartRequestedAt: null, restartRequestedBoot: null, restartBlockedLog: ''
        },
        savedAt: 600
    };
    result = observer.mergePendingRestart(legacy, updater, {
        bootId: 'boot-1', now: 5000, cycleId: 'msn-cycle-3', deployStateFile: deployFile
    });
    assert.equal(result.changed, true);
    assert.deepEqual(result.updated, ['bmrmodz-background-tool']);
    assert.equal(result.created, false);
    assert.equal(legacy.pendingRestart.id, 'mgr-old');
    assert.equal(legacy.pendingRestart.notice.id, 'msn-restart-old');
    assert.deepEqual(legacy.pendingRestart.notice.sentTargets, ['kombi', 'hud']);
    const enriched = legacy.pendingRestart.components.find(item => item.id === 'bmrmodz-background-tool');
    assert.equal(enriched.reason, 'recmgr entry takes effect after reboot');
    assert.equal(enriched.source, 's-d891');
    assert.equal(enriched.origin, 'updater+mgu-deploy');
    assert.equal(enriched.installedVersion, '0.3.7');

    // Deploy unavailable still records external requests from updater fields.
    const state3 = { version: 1, task: null, pendingRestart: null, savedAt: null };
    result = observer.mergePendingRestart(state3, updater, {
        bootId: 'boot-1', now: 6000, readDeployPending: () => ({ ok: false, error: 'missing' })
    });
    assert.equal(result.changed, true);
    assert.equal(result.deployOk, false);
    assert.equal(result.deployError, 'missing');
    assert.equal(state3.pendingRestart.components.length, 2);
    assert.equal(state3.pendingRestart.components[0].reason, 'pendingReboot');

    // 3. Verification after a real boot change requires both sources clear.
    const pending = state.pendingRestart;
    let verified = observer.verifyPendingRestart(pending, updater, { bootId: 'boot-1', deployStateFile: deployFile });
    assert.equal(verified.sameBoot, true);
    assert.equal(verified.resolved, false);
    assert.equal(verified.remainingComponents.length, pending.components.length);

    const clearedRows = updaterState(pending.components.map(item => row(item.id, {
        kind: item.kind || 'tool', installed: item.installedVersion || '1.0.0',
        version: item.installedVersion || '1.0.0', status: 'installed', pendingReboot: false
    })));
    verified = observer.verifyPendingRestart(pending, clearedRows, {
        bootId: 'boot-2', readDeployPending: () => ({ ok: true, entries: [] })
    });
    assert.equal(verified.resolved, true);
    assert.deepEqual(verified.remainingComponents, []);

    verified = observer.verifyPendingRestart(pending, clearedRows, {
        bootId: 'boot-2',
        readDeployPending: () => ({ ok: true, entries: [{ id: 'new-app', reason: 'x', boot: 'boot-2' }] })
    });
    assert.equal(verified.resolved, false);
    assert.deepEqual(verified.remainingComponents.map(item => item.id), ['new-app']);

    verified = observer.verifyPendingRestart(pending, updaterState([row('bmrmodz-background-tool', { pendingReboot: true })]), {
        bootId: 'boot-2', readDeployPending: () => ({ ok: true, entries: [] })
    });
    assert.equal(verified.resolved, false);
    assert.deepEqual(verified.remainingComponents.map(item => item.id), ['bmrmodz-background-tool']);

    verified = observer.verifyPendingRestart(pending, clearedRows, {
        bootId: 'boot-2', readDeployPending: () => ({ ok: false, error: 'deploy state missing' })
    });
    assert.equal(verified.resolved, false);
    assert.ok(verified.error.indexOf('deploy-unavailable') === 0);
    assert.equal(verified.remainingComponents.length, pending.components.length);

    verified = observer.verifyPendingRestart(pending, { type: 'state', online: true, components: null }, {
        bootId: 'boot-2', readDeployPending: () => ({ ok: true, entries: [] })
    });
    assert.equal(verified.resolved, false);
    assert.equal(verified.error, 'updater-unstable');

    // A removed component with no deploy entry is confirmed resolved.
    verified = observer.verifyPendingRestart({
        id: 'mgr-removed', createdAt: 1, bootId: 'boot-1', components: [{ id: 'removed-app' }]
    }, clearedRows, {
        bootId: 'boot-2', readDeployPending: () => ({ ok: true, entries: [] })
    });
    assert.equal(verified.resolved, true);

    // 4. Updater status socket helper (used by the recovery watchdog).
    const socketPath = path.join(dir, 'updater.sock');
    const server = net.createServer(socket => {
        socket.setEncoding('utf8');
        socket.on('data', () => {
            socket.write(JSON.stringify({ type: 'state', online: true, components: [row('x', { pendingReboot: true })] }) + '\n');
        });
        socket.on('error', () => {});
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
    const read = await observer.readUpdaterStatus(socketPath, 1000);
    assert.equal(read.type, 'state');
    assert.equal(read.components[0].pendingReboot, true);
    await new Promise(resolve => server.close(resolve));
    let failed = false;
    try { await observer.readUpdaterStatus(socketPath, 300); } catch (_) { failed = true; }
    assert.equal(failed, true);

    cleanup(dir);
    console.log('Pending restart observer checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
