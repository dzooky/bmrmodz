'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const backgroundStatus = require('./background-status');

assert.deepEqual(backgroundStatus.normalize(null), { reachable: true, store: null });
assert.deepEqual(backgroundStatus.normalize({ ok: true }), { reachable: true, store: null });
assert.deepEqual(backgroundStatus.normalize({ ok: true, storeNotify: 'bad' }), { reachable: true, store: null });
const summary = backgroundStatus.normalize({
    ok: true,
    storeNotify: {
        registered: true,
        lastUpdateCheck: 1797880354495,
        repositoriesChecked: 8,
        availableUpdates: 2,
        cycleStatus: 'installed',
        extra: 'ignored'
    }
});
assert.deepEqual(summary, {
    reachable: true,
    store: {
        registered: true,
        lastUpdateCheck: 1797880354495,
        repositoriesChecked: 8,
        availableUpdates: 2,
        cycleStatus: 'installed'
    }
});
assert.deepEqual(backgroundStatus.normalize({
    ok: true,
    storeNotify: {
        registered: false, lastUpdateCheck: -1, repositoriesChecked: 'x', availableUpdates: null, cycleStatus: 5
    }
}), {
    reachable: true,
    store: {
        registered: false,
        lastUpdateCheck: null,
        repositoriesChecked: null,
        availableUpdates: null,
        cycleStatus: null
    }
});

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aum-bg-'));
    const socketPath = path.join(dir, 'ctl.sock');
    let requestReceived = null;
    let reply = {
        registered: true,
        lastUpdateCheck: 1797880354495,
        repositoriesChecked: 8,
        availableUpdates: 2,
        cycleStatus: 'installed'
    };
    const server = net.createServer(socket => {
        let incoming = '';
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            incoming += chunk;
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            requestReceived = JSON.parse(incoming.slice(0, end));
            socket.end(JSON.stringify({ ok: true, storeNotify: reply }) + '\n');
        });
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(socketPath, resolve);
    });
    const result = await backgroundStatus.read(socketPath, 1000);
    assert.deepEqual(requestReceived, { api: 1, op: 'status' });
    assert.equal(result.reachable, true);
    assert.deepEqual(result.store, {
        registered: true,
        lastUpdateCheck: 1797880354495,
        repositoriesChecked: 8,
        availableUpdates: 2,
        cycleStatus: 'installed'
    });
    // A new read returns the current Background Tool state without any cache.
    reply = {
        registered: true,
        lastUpdateCheck: 1797880999000,
        repositoriesChecked: 7,
        availableUpdates: 0,
        cycleStatus: 'none'
    };
    const fresh = await backgroundStatus.read(socketPath, 1000);
    assert.deepEqual(fresh.store, {
        registered: true,
        lastUpdateCheck: 1797880999000,
        repositoriesChecked: 7,
        availableUpdates: 0,
        cycleStatus: 'none'
    });
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(socketPath); } catch (_) {}
    try { fs.rmdirSync(dir); } catch (_) {}

    const missing = await backgroundStatus.read('/tmp/aum-no-such-socket', 200);
    assert.deepEqual(missing, { reachable: false, store: null });
    console.log('app-update-manager Background Tool Info status checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
