'use strict';

const net = require('net');

// Read-only Background Tool status used by the Info page. Only the small
// App Update Manager summary is accepted; no control operation is performed.
const SOCKET = '/run/bmrmodz-background-tool/ctl.sock';
const TIMEOUT_MS = 1800;

function normalize(reply) {
    if (!reply || !reply.ok || !reply.storeNotify || typeof reply.storeNotify !== 'object')
        return { reachable: true, store: null };
    const value = reply.storeNotify;
    const numberOrNull = input => typeof input === 'number' && Number.isFinite(input) && input >= 0 ? input : null;
    const integerOrNull = input => typeof input === 'number' && Number.isInteger(input) && input >= 0 ? input : null;
    return {
        reachable: true,
        store: {
            registered: value.registered === true,
            lastUpdateCheck: numberOrNull(value.lastUpdateCheck),
            repositoriesChecked: integerOrNull(value.repositoriesChecked),
            availableUpdates: integerOrNull(value.availableUpdates),
            cycleStatus: typeof value.cycleStatus === 'string' ? value.cycleStatus : null
        }
    };
}

function requestStatus(socketPath, timeoutMs) {
    return new Promise(resolve => {
        const socket = net.createConnection(socketPath);
        let incoming = '', done = false;
        const finish = value => {
            if (done) return;
            done = true;
            socket.destroy();
            resolve(value);
        };
        socket.setTimeout(timeoutMs || TIMEOUT_MS, () => finish({ reachable: false, store: null }));
        socket.on('error', () => finish({ reachable: false, store: null }));
        socket.on('end', () => finish({ reachable: false, store: null }));
        socket.on('connect', () => socket.write(JSON.stringify({ api: 1, op: 'status' }) + '\n'));
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            if (done) return;
            incoming += chunk;
            if (incoming.length > 8192) return finish({ reachable: false, store: null });
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            try {
                finish(normalize(JSON.parse(incoming.slice(0, end))));
            } catch (_) {
                finish({ reachable: false, store: null });
            }
        });
    });
}

function read(socketPath, timeoutMs) {
    return requestStatus(socketPath || SOCKET, timeoutMs).then(result => result,
        () => ({ reachable: false, store: null }));
}

module.exports = { SOCKET, TIMEOUT_MS, normalize, requestStatus, read };
