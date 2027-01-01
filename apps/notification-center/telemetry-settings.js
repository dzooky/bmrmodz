'use strict';
const net = require('net');

// Background Tool telemetry consent client. The default is disabled whenever
// Background Tool is unavailable, old or returns an invalid reply.
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 2000;
const MAX_REPLY_BYTES = 65536;

function checking() {
    return { status: 'checking', enabled: null };
}

function unavailable() {
    return { status: 'unavailable', enabled: null };
}

function parseSettings(reply) {
    if (!reply || typeof reply !== 'object' || reply.ok !== true || reply.api !== 1) return null;
    if (reply.version !== undefined && reply.version !== 1) return null;
    if (typeof reply.enabled !== 'boolean') return null;
    return { status: 'available', enabled: reply.enabled };
}

function parseSettingsReply(reply) {
    return parseSettings(reply) || unavailable();
}

function request(payload, options) {
    const opts = options || {};
    const socketPath = opts.socket || SOCKET;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : TIMEOUT_MS;
    return new Promise(resolve => {
        let done = false;
        let buffer = '';
        let socket;
        const finish = value => {
            if (done) return;
            done = true;
            try { if (socket) socket.destroy(); } catch (error) { /* ignored */ }
            resolve(value);
        };
        try {
            socket = net.createConnection(socketPath);
        } catch (error) {
            finish(null);
            return;
        }
        socket.setTimeout(timeoutMs, () => finish(null));
        socket.on('connect', () => {
            try { socket.write(JSON.stringify(payload) + '\n'); }
            catch (error) { finish(null); }
        });
        socket.on('data', chunk => {
            buffer += chunk;
            if (Buffer.byteLength(buffer, 'utf8') > MAX_REPLY_BYTES) {
                finish(null);
                return;
            }
            const newline = buffer.indexOf('\n');
            if (newline < 0) return;
            try { finish(JSON.parse(buffer.slice(0, newline))); }
            catch (error) { finish(null); }
        });
        socket.on('end', () => finish(null));
        socket.on('close', () => finish(null));
        socket.on('error', () => finish(null));
    });
}

async function read(options) {
    try {
        const reply = await request({ api: 1, op: 'telemetrySettings' }, options);
        return parseSettingsReply(reply);
    } catch (error) {
        return unavailable();
    }
}

async function set(enabled, options) {
    if (typeof enabled !== 'boolean') return null;
    try {
        const reply = await request({ api: 1, op: 'setTelemetryConsent', enabled: enabled }, options);
        return parseSettings(reply);
    } catch (error) {
        return null;
    }
}

module.exports = {
    SOCKET,
    TIMEOUT_MS,
    MAX_REPLY_BYTES,
    checking,
    unavailable,
    parseSettings,
    parseSettingsReply,
    request,
    read,
    set
};
