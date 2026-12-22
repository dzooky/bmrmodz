'use strict';

// Authorized normal head-unit restart executor for automaticRestart=true.
//
// The task runtime calls requestRestart only after a freshly confirmed P
// selector (and re-verification immediately before the call). This module uses
// the same normal Node State Manager request and deploy safe-mode marker as
// the existing Updater/Store and deploy helper. It fails closed when the
// Updater is busy/restarting/safe mode, when MGU Deploy holds its lock for
// this boot, or when the restart command refuses or fails. It never reads the
// Updater's secret.

const fs = require('fs');
const net = require('net');
const crypto = require('crypto');
const cp = require('child_process');

const UPDATER_SOCKET = '/dev/shm/mgu-updater/updater.sock';
const BOOT_ID_FILE = '/proc/sys/kernel/random/boot_id';
const RESTART_REQUESTED = '/var/opt/mgu-deploy/restart-requested';
const DEPLOY_LOCK = '/var/opt/mgu-deploy/lock';
const NSM_CONTROL = '/usr/bin/nsm_control';
const NSM_ARGS = ['--requestRestart', '7', '--normal'];

function readBootId(file) {
    try { return String(fs.readFileSync(file || BOOT_ID_FILE, 'utf8')).trim(); }
    catch (_) { return ''; }
}

function updaterStatus(socketPath, timeoutMs) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath);
        let incoming = '';
        let done = false;
        const finish = (error, value) => {
            if (done) return;
            done = true;
            clearTimeout(deadline);
            try { socket.destroy(); } catch (_) {}
            if (error) reject(error); else resolve(value);
        };
        const deadline = setTimeout(() => finish(Error('updater socket timeout')), timeoutMs || 2500);
        if (deadline && typeof deadline.unref === 'function') deadline.unref();
        socket.on('error', error => finish(Error(String(error && error.code || error && error.message || error))));
        socket.on('end', () => finish(Error('updater socket closed')));
        socket.setEncoding('utf8');
        socket.on('connect', () => socket.write(JSON.stringify({ op: 'status' }) + '\n'));
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > 2 * 1024 * 1024) return finish(Error('updater reply too large'));
            let end;
            while ((end = incoming.indexOf('\n')) >= 0) {
                const line = incoming.slice(0, end);
                incoming = incoming.slice(end + 1);
                if (!line.trim()) continue;
                let message;
                try { message = JSON.parse(line); } catch (_) { continue; }
                if (message && message.type === 'state') return finish(null, message);
                if (message && message.type === 'error')
                    return finish(Error(String(message.error || 'updater refused').slice(0, 120)));
            }
        });
    });
}

function updaterIdleReason(state) {
    if (!state || typeof state !== 'object' || state.type !== 'state') return 'updater unavailable';
    if (state.rebooting === true) return 'updater restarting';
    if (state.safeMode) return 'safe mode active';
    if (state.busy) return 'updater busy';
    if (!Array.isArray(state.components)) return 'updater state unavailable';
    if (state.components.some(component => component && component.queued === true)) return 'updater queue busy';
    return '';
}

function deployLockHeld(lockFile, bootId, pidAlive) {
    let raw;
    try { raw = String(fs.readFileSync(lockFile, 'utf8')).trim(); }
    catch (_) { return false; }
    if (!raw) return false;
    const parts = raw.split(/\s+/);
    const pid = Number(parts[0]);
    const lockBoot = parts[1] || '';
    if (!Number.isInteger(pid) || pid <= 0 || !lockBoot) return false;
    if (bootId && lockBoot !== bootId) return false;
    const alive = typeof pidAlive === 'function' ? pidAlive : defaultPidAlive;
    try { return !!alive(pid); } catch (_) { return false; }
}

function defaultPidAlive(pid) {
    try { process.kill(pid, 0); return true; }
    catch (error) { return !!(error && error.code === 'EPERM'); }
}

function markRestart(file, bootId) {
    const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    try {
        const fd = fs.openSync(tmp, 'wx', 0o644);
        try {
            fs.writeFileSync(fd, bootId + '\n');
            fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
        fs.renameSync(tmp, file);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        throw error;
    }
}

function runNsmControl(options) {
    const opts = options || {};
    const command = opts.command || NSM_CONTROL;
    const args = Array.isArray(opts.args) ? opts.args : NSM_ARGS;
    const result = cp.spawnSync(command, args, {
        encoding: 'utf8',
        timeout: Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 10000
    });
    if (result.error) throw Error('restart command failed: ' + String(result.error.message || result.error).slice(0, 80));
    const output = String(result.stdout || '') + '\n' + String(result.stderr || '');
    const match = /\[Error\.\s*([^\]]*)\]/.exec(output);
    if (match) throw Error('restart refused: ' + String(match[1]).slice(0, 100));
    if (result.status !== 0) throw Error('restart command exited ' + String(result.status));
    return true;
}

function create(options) {
    const opts = options || {};
    const socketPath = opts.updaterSocket || UPDATER_SOCKET;
    const timeoutMs = Number.isFinite(opts.updaterTimeoutMs) ? opts.updaterTimeoutMs : 2500;
    const readStatus = typeof opts.readUpdaterStatus === 'function'
        ? opts.readUpdaterStatus
        : () => updaterStatus(socketPath, timeoutMs);
    const getBootId = () => typeof opts.bootId === 'function'
        ? String(opts.bootId() || '').trim()
        : (typeof opts.bootId === 'string' ? opts.bootId : readBootId(opts.bootIdFile));
    const checkDeployLock = typeof opts.deployLockHeld === 'function'
        ? opts.deployLockHeld
        : boot => deployLockHeld(opts.lockFile || DEPLOY_LOCK, boot, opts.pidAlive);
    const mark = typeof opts.markRestart === 'function'
        ? opts.markRestart
        : boot => markRestart(opts.markerFile || RESTART_REQUESTED, boot);
    const execute = typeof opts.runCommand === 'function'
        ? opts.runCommand
        : () => runNsmControl(opts);

    return async function requestRestart() {
        let state;
        try { state = await readStatus(); }
        catch (_) { throw Error('updater unavailable'); }
        const busy = updaterIdleReason(state);
        if (busy) throw Error(busy);
        const boot = getBootId();
        if (!boot) throw Error('boot id unavailable');
        if (checkDeployLock(boot)) throw Error('deploy in progress');
        mark(boot);
        execute();
    };
}

module.exports = {
    UPDATER_SOCKET,
    BOOT_ID_FILE,
    RESTART_REQUESTED,
    DEPLOY_LOCK,
    NSM_CONTROL,
    NSM_ARGS,
    updaterStatus,
    updaterIdleReason,
    deployLockHeld,
    markRestart,
    runNsmControl,
    create
};
