'use strict';

// Independent task-recovery watchdog for MGU Store Notify automatic updates.
//
// This file is installed outside the versioned Background Tool payload by
// activate.js, so it survives updates and downgrades (including a rollback
// to 0.3.7 that has no recovery units of its own). It restarts the
// Background Tool service when a persisted task or pending restart needs a
// live service, and when an old/downgraded Background Tool cannot observe
// external restart requests itself it merges the Updater/MGU Deploy pending
// reboot into task-state.json and reloads the service. It never downloads,
// verifies or installs components itself: real installed versions are always
// verified by the Background Tool task runtime before any further request,
// and ambiguous states stay untouched.

const fs = require('fs');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');
const pendingObserver = require('./pending-restart-observer');

const FINAL_TASK_STATUSES = ['completed', 'completed-with-errors', 'failed', 'blocked'];
const DEFAULT_STATE = '/var/opt/bmrmodz-background-tool/task-state.json';
const DEFAULT_SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const DEFAULT_UPDATER_SOCKET = '/dev/shm/mgu-updater/updater.sock';
const DEFAULT_UNIT = 'bmrmodz-background-tool.service';
const DEFAULT_SYSTEMCTL = 'systemctl';
const EXTERNAL_FEATURE = 'external-pending-restart';

function errorText(error) {
    return pendingObserver.text(error && error.message || error, 160);
}

function readBootId(file) {
    try {
        return fs.readFileSync(file || '/proc/sys/kernel/random/boot_id', 'utf8').trim();
    } catch (_) {
        return '';
    }
}

function supportsExternalPendingRestart(reply) {
    if (!reply || typeof reply !== 'object') return false;
    if (Array.isArray(reply.features) && reply.features.indexOf(EXTERNAL_FEATURE) >= 0) return true;
    if (typeof reply.version !== 'string') return false;
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(reply.version.trim());
    if (!match) return false;
    const major = Number(match[1]), minor = Number(match[2]), patch = Number(match[3]);
    if (major > 0) return true;
    if (minor > 3) return true;
    return minor === 3 && patch >= 9;
}

function readTaskState(file) {
    let raw;
    try {
        raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (error && error.code === 'ENOENT') {
            return { exists: false, state: null, task: null, pendingRestart: null, error: '' };
        }
        return { exists: false, state: null, task: null, pendingRestart: null, error: errorText(error) };
    }
    try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('not an object');
        return {
            exists: true,
            state: parsed,
            task: parsed.task && typeof parsed.task === 'object' ? parsed.task : null,
            pendingRestart: parsed.pendingRestart && typeof parsed.pendingRestart === 'object' ? parsed.pendingRestart : null,
            error: ''
        };
    } catch (error) {
        return { exists: true, state: null, task: null, pendingRestart: null, error: 'invalid state' };
    }
}

function readActiveTask(file) {
    const info = readTaskState(file);
    if (info.error || !info.task) return null;
    if (typeof info.task.status !== 'string') return null;
    if (FINAL_TASK_STATUSES.indexOf(info.task.status) >= 0) return null;
    return info.task;
}

function hasWork(info) {
    if (!info || info.error) return false;
    const taskActive = !!(info.task && typeof info.task.status === 'string' &&
        FINAL_TASK_STATUSES.indexOf(info.task.status) < 0);
    return taskActive || !!(info.pendingRestart && typeof info.pendingRestart === 'object');
}

function writeTaskStateAtomic(file, state, options) {
    options = options || {};
    if (typeof options.writeStateFile === 'function') {
        options.writeStateFile(file, state);
        return;
    }
    const tmp = file + '.tmp-recovery-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    try {
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(state));
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        throw error;
    }
}

function systemctl(systemctlPath, args) {
    const result = cp.spawnSync(systemctlPath, args, { encoding: 'utf8' });
    return {
        ok: !result.error && result.status === 0,
        status: result.status,
        error: result.error ? String(result.error.message || result.error) : ''
    };
}

function serviceInfo(socketPath, timeoutMs) {
    return new Promise(resolve => {
        let done = false;
        let socket = null;
        let timer = null;
        const finish = (healthy, reply, error) => {
            if (done) return;
            done = true;
            if (timer) clearTimeout(timer);
            if (socket) {
                try { socket.destroy(); } catch (_) {}
            }
            resolve({ healthy: healthy, reply: reply || null, error: error || '' });
        };
        try {
            socket = net.createConnection(socketPath);
        } catch (error) {
            finish(false, null, errorText(error));
            return;
        }
        timer = setTimeout(() => finish(false, null, 'timeout'), timeoutMs || 2000);
        if (timer && typeof timer.unref === 'function') timer.unref();
        socket.setTimeout(timeoutMs || 2000, () => finish(false, null, 'timeout'));
        socket.on('error', error => finish(false, null, errorText(error)));
        socket.on('close', () => { if (!done) finish(false, null, 'closed'); });
        socket.on('connect', () => {
            try { socket.write(JSON.stringify({ api: 1, op: 'status' }) + '\n'); }
            catch (error) { finish(false, null, errorText(error)); }
        });
        let incoming = '';
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > 16384) return finish(false, null, 'reply too large');
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            let reply = null;
            try { reply = JSON.parse(incoming.slice(0, end)); } catch (_) {}
            finish(!!(reply && reply.ok === true), reply, reply ? '' : 'invalid reply');
        });
    });
}

function serviceHealthy(socketPath, timeoutMs) {
    return serviceInfo(socketPath, timeoutMs).then(info => info.healthy);
}

async function observeExternalPending(stateInfo, options) {
    const log = options.log;
    let updater;
    try {
        updater = await options.requestUpdaterStatus();
    } catch (error) {
        return { changed: false, error: 'updater-unavailable: ' + errorText(error) };
    }
    if (!pendingObserver.isStableUpdaterState(updater)) {
        return { changed: false, error: 'updater-unstable' };
    }
    const state = stateInfo.state || { version: 1, task: null, pendingRestart: null, savedAt: null };
    const result = pendingObserver.mergePendingRestart(state, updater, {
        bootId: options.bootId,
        now: options.now(),
        cycleId: null,
        readDeployPending: () => options.readDeployPending()
    });
    if (result.error) return { changed: false, error: result.error };
    if (result.events && result.events.length) {
        for (const line of result.events) log('pending restart ' + line);
    }
    if (result.deployOk === false && result.deployError) {
        log('pending restart deploy state unavailable error=' + result.deployError);
    }
    if (result.changed) {
        state.savedAt = options.now();
        try {
            writeTaskStateAtomic(options.stateFile, state, options);
        } catch (error) {
            log('task state write error error=' + errorText(error));
            return { changed: false, error: 'write failed' };
        }
        stateInfo.state = state;
        stateInfo.exists = true;
        stateInfo.task = state.task && typeof state.task === 'object' ? state.task : null;
        stateInfo.pendingRestart = state.pendingRestart && typeof state.pendingRestart === 'object' ? state.pendingRestart : null;
    }
    return result;
}

async function runRecovery(options) {
    options = options || {};
    const stateFile = options.stateFile || process.env.BMRMODZ_TASK_STATE || DEFAULT_STATE;
    const socketPath = options.socket || process.env.BMRMODZ_BACKGROUND_TOOL_SOCKET || DEFAULT_SOCKET;
    const unit = options.unit || process.env.BMRMODZ_BACKGROUND_TOOL_UNIT || DEFAULT_UNIT;
    const systemctlPath = options.systemctl || process.env.BMRMODZ_SYSTEMCTL || DEFAULT_SYSTEMCTL;
    const log = options.log || (line => process.stderr.write('task-recovery: ' + line + '\n'));
    const bootId = typeof options.bootId === 'string' ? options.bootId : readBootId(options.bootIdFile);
    const now = options.now || Date.now;
    const readDeployPending = typeof options.readDeployPending === 'function'
        ? options.readDeployPending
        : (() => pendingObserver.readDeployPending({ deployStateFile: options.deployStateFile }));
    const requestUpdaterStatus = typeof options.requestUpdaterStatus === 'function'
        ? options.requestUpdaterStatus
        : (() => pendingObserver.readUpdaterStatus(options.updaterSocket || DEFAULT_UPDATER_SOCKET, options.updaterTimeoutMs || 2500));

    const stateInfo = readTaskState(stateFile);
    if (stateInfo.error) {
        log('state unreadable error=' + stateInfo.error);
        return { action: 'none', reason: 'state-unreadable', error: stateInfo.error };
    }
    let work = hasWork(stateInfo);
    let observed = null;
    const probe = await serviceInfo(socketPath, options.timeoutMs);
    const capable = !!(probe.healthy && supportsExternalPendingRestart(probe.reply));
    if (!capable && options.observe !== false) {
        observed = await observeExternalPending(stateInfo, {
            stateFile, bootId, now, log, readDeployPending,
            requestUpdaterStatus,
            writeStateFile: options.writeStateFile
        });
        if (observed && observed.error) {
            if (work || (observed.error.indexOf('updater-unavailable') === 0 && stateInfo.pendingRestart)) {
                log('observation unavailable error=' + observed.error);
            }
        }
        work = hasWork(stateInfo);
    }
    if (!work) return { action: 'none', reason: 'no-active-task' };

    const task = stateInfo.task;
    const pendingRestart = stateInfo.pendingRestart;
    const cycleLabel = task && FINAL_TASK_STATUSES.indexOf(task.status) < 0
        ? String(task.cycleId || 'task') : 'pending-restart';
    const statusLabel = task && FINAL_TASK_STATUSES.indexOf(task.status) < 0
        ? String(task.status || 'pending') : (pendingRestart ? 'pendingRestart' : 'completed');

    const isActive = systemctl(systemctlPath, ['is-active', '--quiet', unit]);
    if (!isActive.ok) {
        const restarted = systemctl(systemctlPath, ['restart', unit]);
        log('task active cycle=' + cycleLabel + ' status=' + statusLabel +
            ' service=' + (restarted.ok ? 'restarted' : 'restart-failed'));
        return { action: 'restart', reason: 'service-inactive', ok: restarted.ok };
    }
    if (!probe.healthy) {
        const restarted = systemctl(systemctlPath, ['restart', unit]);
        log('task active cycle=' + cycleLabel + ' status=' + statusLabel +
            ' service=' + (restarted.ok ? 'restarted' : 'restart-failed') +
            ' reason=health-check-failed');
        return { action: 'restart', reason: 'service-unhealthy', ok: restarted.ok };
    }
    if (observed && observed.changed && !capable) {
        const restarted = systemctl(systemctlPath, ['restart', unit]);
        log('pending restart state reload cycle=' + cycleLabel +
            ' service=' + (restarted.ok ? 'restarted' : 'restart-failed'));
        return { action: 'restart', reason: 'pending-restart-reload', ok: restarted.ok };
    }
    return { action: 'none', reason: 'service-healthy' };
}

if (require.main === module) {
    runRecovery().catch(error => {
        process.stderr.write('task-recovery: error ' + errorText(error) + '\n');
        process.exitCode = 1;
    });
}

module.exports = {
    FINAL_TASK_STATUSES,
    EXTERNAL_FEATURE,
    readTaskState,
    readActiveTask,
    hasWork,
    serviceInfo,
    serviceHealthy,
    supportsExternalPendingRestart,
    writeTaskStateAtomic,
    runRecovery
};
