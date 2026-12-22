'use strict';

const assert = require('assert');
Promise.prototype.finally = undefined;
const { createClimateRuntime } = require('./climate-runtime');
const { create: createPolicy } = require('./activation-plan');
const { createRuntime } = require('./runtime');
const { version } = require('./component.json');

function fixture() {
    let time = 10000, start = time, id = 'trip-1', event = 'start', lease = 'owner-1';
    let belt = 'unlatched', staleBelt = false, staleTemperature = false;
    let gear = 'P', rpm = 750, owned = true, revokeOnGate = false;
    let reads = 0, wheelOn = false, wheelRequests = 0, presses = 0, level = 0;
    const policy = createPolicy({ waitMinutes: 1 });
    const seat = { key: 'frontLeftHeating', position: 'frontLeft', mode: 'Heating',
        threshold: 15, sensor: 'outside', level: 3 };
    const wheel = { key: 'steeringHeating', position: 'frontLeft', mode: 'Heating',
        threshold: 15, sensor: 'outside', level: 1 };
    const runtime = createClimateRuntime({
        policy,
        now: () => time,
        async readSnapshot() {
            reads++;
            const field = (value, stale = false) => ({ value, valid: true, sampledAt: time - (stale ? 5001 : 0) });
            return {
                sampledAt: time, cycle: { id, event, eventAt: start },
                enabled: true,
                ownership: owned && !(revokeOnGate && reads > 1)
                    ? { owner: 'background-tool', id: lease, expiresAt: time + 2000 } : null,
                engineRunning: field(true), gear: field(gear), rpm: field(rpm),
                temperatures: { outside: field(8, staleTemperature) },
                belts: { frontLeft: field(belt, staleBelt) },
                jobs: [seat, wheel], equipment: { frontLeftHeating: true, steeringHeating: true },
            };
        },
        transport: {
            delay: async () => {},
            async seatRequest(ecu, service, data) {
                assert.strictEqual(ecu, 0x78);
                if (service === 0x22) {
                    const reply = [0x62, ...data, ...Array(20).fill(0)];
                    reply[22] = level;
                    return reply;
                }
                if (data[4] === 1) { presses++; level = 3; }
                return [0x71, ...data.slice(0, 3)];
            },
            async wheelState() { return { coded: true, available: true, heating: wheelOn, sampledAt: time }; },
            async wheelOn(_service, method, payload) {
                assert.strictEqual(method, 'requestHeating');
                assert.deepStrictEqual(payload, { requestor: [0, 0, 0, 0, 0], heating: true });
                wheelOn = true;
                wheelRequests++;
            },
        },
    });
    return {
        runtime, policy, count: () => [presses, wheelRequests],
        update(opts) {
            if (opts.time !== undefined) time = opts.time;
            if (opts.start !== undefined) start = opts.start;
            if (opts.id !== undefined) id = opts.id;
            if (opts.event !== undefined) event = opts.event;
            if (opts.lease !== undefined) lease = opts.lease;
            if (opts.belt !== undefined) belt = opts.belt;
            if (opts.staleBelt !== undefined) staleBelt = opts.staleBelt;
            if (opts.staleTemperature !== undefined) staleTemperature = opts.staleTemperature;
            if (opts.gear !== undefined) gear = opts.gear;
            if (opts.rpm !== undefined) rpm = opts.rpm;
            if (opts.owned !== undefined) owned = opts.owned;
            if (opts.revokeOnGate !== undefined) revokeOnGate = opts.revokeOnGate;
            if (opts.reset === true) { wheelOn = false; level = 0; }
        },
    };
}

async function verifyClimate() {
    const f = fixture();
    await f.runtime.tick();
    assert.strictEqual(f.policy.status().deadline, null);
    f.update({ gear: 'D', rpm: 1000, time: 11000 });
    await f.runtime.tick();
    assert.strictEqual(f.policy.status().deadline, null);
    f.update({ rpm: 1001, time: 12000 });
    await f.runtime.tick();
    assert.strictEqual(f.policy.status().deadline, 72000);
    f.update({ belt: 'latched', staleBelt: true });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [0, 0]);
    f.update({ staleBelt: false, time: 13000 });
    await f.runtime.tick();
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [1, 1]);
    assert.deepStrictEqual(f.policy.status().completed, ['frontLeftHeating', 'steeringHeating']);
    f.update({ time: 14000, event: 'end', start: 14000 });
    await f.runtime.tick();
    f.update({ event: 'start', start: 15000, time: 15000, gear: 'P', reset: true });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [1, 1], 'same cycle cannot be restarted');
    f.update({ id: 'trip-2', staleTemperature: true });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [1, 1]);
    f.update({ staleTemperature: false });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [2, 2], 'buckled passengers do not need D');
    f.runtime.close();
    assert.strictEqual(f.runtime.health().state, 'closed');
}

async function verifyBlocked() {
    const f = fixture();
    f.update({ belt: 'latched', start: 9999 });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [0, 0], 'process restart must not replay a prior start');
    f.update({ start: 10000, owned: false });
    await f.runtime.tick();
    assert.deepStrictEqual(f.count(), [0, 0]);
    assert.strictEqual(f.policy.status().active, false);

    const g = fixture();
    g.update({ belt: 'latched', revokeOnGate: true });
    await g.runtime.tick();
    assert.deepStrictEqual(g.count(), [0, 0], 'ownership must still be held at dispatch');
    g.update({ revokeOnGate: false, lease: 'owner-2' });
    await g.runtime.tick();
    await g.runtime.tick();
    assert.deepStrictEqual(g.count(), [0, 0], 'new owner cannot replay the old start');
}

async function verifyScheduling() {
    const store = { load: () => new Map(), save() {} };
    const unconfigured = createRuntime({ store });
    assert.strictEqual(unconfigured.health().version, version);
    assert.deepStrictEqual(unconfigured.health().climate, { configured: false, state: 'unconfigured' });
    unconfigured.close();

    let release, checks = 0, closed = false;
    const pending = new Promise(resolve => { release = resolve; });
    const runtime = createRuntime({
        store,
        climate: {
            tick() { checks++; return pending; },
            health() { return { configured: true, state: 'active' }; },
            close() { closed = true; },
        },
    });
    await runtime.tick();
    await runtime.tick();
    assert.strictEqual(runtime.health().ticks, 2);
    assert.strictEqual(runtime.health().climate.state, 'active');
    assert.strictEqual(checks, 1, 'the pending climate action is not duplicated');
    runtime.close();
    release();
    assert.strictEqual(closed, true);
}

(async () => {
    await verifyClimate();
    await verifyBlocked();
    await verifyScheduling();
    console.log('Background climate integration PASS');
})().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
