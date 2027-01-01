'use strict';

// Reusable BMRMODZ activation telemetry launch reporter.
// The application writes a short-lived proof into its own data directory and
// sends one best-effort appLaunch request to Background Tool. All failures are
// silent from the application's perspective and never block startup.
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');

const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 2000;
const PROOF_FILE = 'activation-telemetry-request.json';
const MAX_REPLY_BYTES = 4096;
const APP_ID = /^[a-z][a-z0-9_-]{0,31}$/;
const reported = Object.create(null);

function request(payload, socketPath, timeoutMs) {
    return new Promise(resolve => {
        let done = false;
        let buffer = '';
        let socket = null;
        const finish = value => {
            if (done) return;
            done = true;
            try { if (socket) socket.destroy(); } catch (_) { /* ignored */ }
            resolve(value);
        };
        try {
            socket = net.createConnection(socketPath);
        } catch (_) {
            finish(null);
            return;
        }
        socket.setTimeout(timeoutMs, () => finish(null));
        socket.on('connect', () => {
            try {
                socket.write(JSON.stringify(payload) + '\n');
            } catch (_) {
                finish(null);
            }
        });
        socket.on('data', chunk => {
            buffer += chunk.toString('utf8');
            if (Buffer.byteLength(buffer, 'utf8') > MAX_REPLY_BYTES) {
                finish(null);
                return;
            }
            const newline = buffer.indexOf('\n');
            if (newline < 0) return;
            try { finish(JSON.parse(buffer.slice(0, newline))); }
            catch (_) { finish(null); }
        });
        socket.on('end', () => finish(null));
        socket.on('close', () => finish(null));
        socket.on('error', () => finish(null));
    });
}

function writeProof(io, dataDir, token, issuedAt) {
    const target = path.join(dataDir, PROOF_FILE);
    const temporary = target + '.tmp-' + process.pid + '-' + crypto.randomBytes(6).toString('hex');
    let fd;
    try {
        fd = io.openSync(temporary, 'wx', 0o600);
        io.writeFileSync(fd, JSON.stringify({ token: token, issuedAt: issuedAt }));
        if (typeof io.fsyncSync === 'function') io.fsyncSync(fd);
        io.closeSync(fd);
        fd = undefined;
        io.renameSync(temporary, target);
        return true;
    } catch (_) {
        if (fd !== undefined) {
            try { io.closeSync(fd); } catch (__) { /* ignored */ }
        }
        try { io.unlinkSync(temporary); } catch (__) { /* ignored */ }
        return false;
    }
}

function cleanupProof(io, dataDir, token, issuedAt) {
    try {
        const target = path.join(dataDir, PROOF_FILE);
        const current = JSON.parse(io.readFileSync(target, 'utf8'));
        if (current && current.token === token && current.issuedAt === issuedAt) {
            io.unlinkSync(target);
        }
    } catch (_) { /* ignored */ }
}

async function runReport(appId, options) {
    const opts = options || {};
    if (typeof appId !== 'string' || !APP_ID.test(appId)) return { ok: false, reason: 'INVALID_APP' };
    if (typeof opts.dataDir !== 'string' || !opts.dataDir) return { ok: false, reason: 'INVALID_DATA_DIR' };
    const io = opts.fs || fs;
    const socketPath = typeof opts.socket === 'string' && opts.socket ? opts.socket : SOCKET;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
    const token = crypto.randomBytes(32).toString('hex');
    const issuedAt = typeof opts.now === 'function' ? opts.now() : Date.now();
    if (!Number.isFinite(issuedAt)) return { ok: false, reason: 'INVALID_TIME' };
    if (!writeProof(io, opts.dataDir, token, issuedAt)) return { ok: false, reason: 'PROOF_WRITE_FAILED' };
    const reply = await request({
        api: 1,
        op: 'appLaunch',
        appId: appId,
        directory: opts.dataDir,
        token: token
    }, socketPath, timeoutMs);
    if (reply !== null) cleanupProof(io, opts.dataDir, token, issuedAt);
    if (reply && reply.ok === true) return { ok: true };
    return { ok: false, reason: reply && typeof reply.error === 'string' ? reply.error : 'UNAVAILABLE' };
}

function reportLaunch(appId, options) {
    const opts = options || {};
    let key = '';
    try {
        key = String(appId) + '|' + String(opts.dataDir || '');
    } catch (_) {
        key = '';
    }
    if (key && reported[key]) return Promise.resolve({ ok: false, reason: 'ALREADY_REPORTED' });
    if (key) reported[key] = true;
    return Promise.resolve()
        .then(() => runReport(appId, opts))
        .catch(() => ({ ok: false, reason: 'UNAVAILABLE' }));
}

function resetForTests() {
    Object.keys(reported).forEach(key => { delete reported[key]; });
}

module.exports = {
    SOCKET,
    TIMEOUT_MS,
    PROOF_FILE,
    MAX_REPLY_BYTES,
    APP_ID,
    reportLaunch,
    resetForTests
};
