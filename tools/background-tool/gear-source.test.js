'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const gearSource = require('./gear-source');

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

function reply(gear, ok) {
    return { ok: ok !== false, op: 'ccClimateSnapshot', fields: gear === undefined ? {} : { gear } };
}

(async () => {
    const NOW = 10000;
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'P', sampledAt: NOW }), NOW),
        { valid: true, value: 'P', sampledAt: NOW });
    assert.equal(gearSource.validateGearReply(reply({ valid: true, value: 'R', sampledAt: NOW }), NOW).value, 'R');
    assert.equal(gearSource.validateGearReply(reply({ valid: true, value: 'N', sampledAt: NOW }), NOW).value, 'N');
    assert.equal(gearSource.validateGearReply(reply({ valid: true, value: 'D', sampledAt: NOW }), NOW).value, 'D');
    // Boundary freshness accepted; older, future and malformed rejected.
    assert.equal(gearSource.validateGearReply(reply({ valid: true, value: 'P', sampledAt: NOW - 5000 }), NOW).valid, true);
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'P', sampledAt: NOW - 5001 }), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'P', sampledAt: NOW + 1 }), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'P' }), NOW), { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: false, value: 'P', sampledAt: NOW }), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'X', sampledAt: NOW }), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: null, sampledAt: NOW }), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply(undefined), NOW), { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(reply({ valid: true, value: 'P', sampledAt: NOW }, false), NOW),
        { valid: false, value: null });
    assert.deepEqual(gearSource.validateGearReply(null, NOW), { valid: false, value: null });

    // Injected request path: exact existing ccClimateSnapshot operation.
    let requested = null;
    let at = 1000;
    let answer = reply({ valid: true, value: 'P', sampledAt: 1000 });
    const source = gearSource.create({
        now: () => at,
        request: async payload => { requested = payload; if (answer instanceof Error) throw answer; return answer; }
    });
    assert.deepEqual(await source.read(), { valid: true, value: 'P', sampledAt: 1000 });
    assert.deepEqual(requested, { op: 'ccClimateSnapshot' });
    at = 6001;
    assert.deepEqual(await source.read(), { valid: false, value: null }, 'stale selector sample is invalid');
    at = 7000;
    answer = new Error('offline');
    assert.deepEqual(await source.read(), { valid: false, value: null }, 'request failure is unavailable');
    answer = reply({ valid: true, value: 'NP', sampledAt: 7000 });
    assert.deepEqual(await source.read(), { valid: false, value: null }, 'ambiguous NP stays invalid');

    // Default Unix socket request path against a local server.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-gear-'));
    const socketPath = path.join(dir, 'data.sock');
    const server = net.createServer(client => {
        client.setEncoding('utf8');
        client.on('data', () => {
            client.end(JSON.stringify(reply({ valid: true, value: 'D', sampledAt: 2000 })) + '\n');
        });
        client.on('error', () => {});
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(socketPath, resolve));
    const socketSource = gearSource.create({ socket: socketPath, now: () => 2000, timeoutMs: 1000 });
    assert.deepEqual(await socketSource.read(), { valid: true, value: 'D', sampledAt: 2000 });
    await new Promise(resolve => server.close(resolve));
    assert.deepEqual(await socketSource.read(), { valid: false, value: null }, 'missing socket is unavailable');

    removeDir(dir);

    // A Data Tool that accepts the request but never answers must hit the
    // configured timeout and fail closed without hanging or crashing. The
    // accepted connection, server and socket directory are closed afterwards.
    {
        const timeoutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-gear-timeout-'));
        const timeoutPath = path.join(timeoutDir, 'slow.sock');
        const accepted = [];
        const slowServer = net.createServer(client => {
            accepted.push(client);
            client.on('error', () => {});
        });
        let listening = false;
        try {
            await new Promise((resolve, reject) => {
                slowServer.once('error', reject);
                slowServer.listen(timeoutPath, () => {
                    listening = true;
                    resolve();
                });
            });
            const timeoutSource = gearSource.create({
                socket: timeoutPath,
                now: () => 2000,
                timeoutMs: 80
            });
            const started = Date.now();
            const result = await timeoutSource.read();
            const elapsed = Date.now() - started;
            assert.equal(accepted.length, 1, 'timeout test server accepted the request');
            assert.deepEqual(result, { valid: false, value: null }, 'timeout must fail closed');
            assert.ok(elapsed >= 60, 'timeout uses the configured deadline: ' + elapsed + 'ms');
            assert.ok(elapsed < 2000, 'timeout does not hang: ' + elapsed + 'ms');
        } finally {
            for (const client of accepted) {
                try { client.destroy(); } catch (_) {}
            }
            if (listening) {
                await new Promise(resolve => slowServer.close(resolve));
            }
            removeDir(timeoutDir);
        }
    }

    console.log('Vehicle gear source validation checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
