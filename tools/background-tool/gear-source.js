'use strict';

// Read-only gearbox selector source for the automatic restart guard.
//
// Uses the existing Data Tool local diagnostic operation ccClimateSnapshot
// (already used by the Climate Comfort background source). Its fields.gear
// comes from the existing Data Native Provider app, which decodes
// de.bmw.infrastructure.VehicleInformation.DataPowerTrain2
// (statusGearSelectionDrive) into P/R/N/D. A missing, invalid, conflicting,
// stale (>5 s) or unavailable sample is reported as invalid; no gear state is
// inferred from engine RPM, speed, numeric gears or any other signal.

const net = require('net');

const DATA_SOCKET = '/run/bmrmodz-data-tool/ctl.sock';
const FRESH_MS = 5000;
const VALID = ['P', 'R', 'N', 'D'];
const MAX_REPLY_BYTES = 16000;

function request(socketPath, payload, timeoutMs) {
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
        const deadline = setTimeout(() => finish(Error('gear source timeout')), timeoutMs || 5000);
        if (deadline && typeof deadline.unref === 'function') deadline.unref();
        socket.on('error', error => finish(Error(String(error && error.code || error && error.message || error))));
        socket.on('end', () => finish(Error('gear source closed')));
        socket.setEncoding('utf8');
        socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > MAX_REPLY_BYTES) return finish(Error('gear source reply too large'));
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            try { finish(null, JSON.parse(incoming.slice(0, end))); }
            catch (error) { finish(error); }
        });
    });
}

// Validates only the existing Data Tool ccClimateSnapshot fields.gear sample.
function validateGearReply(reply, at) {
    if (!reply || reply.ok !== true || !reply.fields || typeof reply.fields !== 'object') {
        return { valid: false, value: null };
    }
    const gear = reply.fields.gear;
    if (!gear || gear.valid !== true || VALID.indexOf(gear.value) < 0) {
        return { valid: false, value: null };
    }
    const sampledAt = gear.sampledAt;
    if (typeof sampledAt !== 'number' || !Number.isFinite(sampledAt)) {
        return { valid: false, value: null };
    }
    if (!Number.isFinite(at) || sampledAt > at || at - sampledAt > FRESH_MS) {
        return { valid: false, value: null };
    }
    return { valid: true, value: gear.value, sampledAt };
}

function create(options) {
    const opts = options || {};
    const socketPath = opts.socket || DATA_SOCKET;
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : 5000;
    const now = opts.now || Date.now;
    const requestFn = typeof opts.request === 'function'
        ? opts.request
        : payload => request(socketPath, payload, timeoutMs);
    async function read() {
        let reply;
        try { reply = await requestFn({ op: 'ccClimateSnapshot' }); }
        catch (_) { return { valid: false, value: null }; }
        return validateGearReply(reply, now());
    }
    return { read };
}

module.exports = {
    DATA_SOCKET,
    FRESH_MS,
    VALID,
    request,
    validateGearReply,
    create
};
