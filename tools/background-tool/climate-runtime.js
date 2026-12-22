'use strict';

const { create: createAdapter } = require('./climate-adapter');

const FRESH_MS = 5000;
const GEARS = ['P', 'R', 'N', 'D'];

function fresh(sampledAt, at) {
    return Number.isFinite(sampledAt) && sampledAt <= at && at - sampledAt <= FRESH_MS;
}

function sample(field, at) {
    return field && field.valid === true && fresh(field.sampledAt, at) ? field.value : undefined;
}

function samples(fields, at, valid) {
    const result = Object.create(null);
    for (const [name, field] of Object.entries(fields || {})) {
        const value = sample(field, at);
        if (valid(value)) result[name] = value;
    }
    return result;
}

// The caller must already authenticate this input and own the vehicle transport.
// A socket request or ordinary Background Tool rule cannot supply these callbacks.
function createClimateRuntime({ policy: initialPolicy, createPolicy, readSnapshot, transport, closeSource, sourceStatus, now = Date.now }) {
    let policy = initialPolicy;
    const createdAt = now();
    let lastAction = null;
    let closed = false, busy = false, cycle = null, lastId = null, lastStart = -Infinity, state = 'waiting';

    function stopCycle() {
        adapter.end();
        if (policy) policy.stop();
        cycle = null;
        lastAction = null;
    }

    function hasOwnership(info, at) {
        const lease = info.ownership;
        return lease && lease.owner === 'background-tool' &&
            typeof lease.id === 'string' && !!lease.id &&
            Number.isFinite(lease.expiresAt) && lease.expiresAt > at;
    }

    function sameCycle(info) {
        return cycle && info.cycle.id === cycle.id && info.cycle.eventAt === cycle.startedAt;
    }

    function freshSnapshot(info, at) {
        return info && fresh(info.sampledAt, at) && info.cycle &&
            typeof info.cycle.id === 'string' && !!info.cycle.id &&
            Number.isFinite(info.cycle.eventAt) && info.cycle.eventAt <= at;
    }

    const adapter = createAdapter({
        seatRequest: transport.seatRequest, wheelState: transport.wheelState,
        wheelOn: transport.wheelOn, delay: transport.delay, now,
        async gate(key, position) {
            const info = await readSnapshot();
            const at = now();
            if (closed || !freshSnapshot(info, at) || info.cycle.event !== 'start' ||
                !sameCycle(info) || !hasOwnership(info, at) || info.ownership.id !== cycle.leaseId) return null;
            const job = cycle.jobs.find(item => item.key === key);
            const current = (info.jobs || []).find(item => item.key === key);
            if (!job || !current || ['threshold', 'level', 'sensor', 'position', 'mode'].some(name => job[name] !== current[name])) return null;
            const deadline = policy.status().deadline;
            return {
                sampledAt: at,
                engineRunning: sample(info.engineRunning, at) === true,
                enabled: info.enabled === true && (deadline === null || at < deadline),
                equipment: !!info.equipment && info.equipment[key] === true,
                belt: sample(info.belts && info.belts[position], at),
            };
        },
    });

    async function tick() {
        if (closed || busy) return;
        busy = true;
        try {
            const info = await readSnapshot();
            const at = now();
            if (closed) return;
            if (!freshSnapshot(info, at)) { state = 'waiting-for-data'; return; }
            const event = info.cycle;
            if (event.event === 'end' && cycle && event.id === cycle.id && event.eventAt >= cycle.startedAt) {
                stopCycle();
                state = 'waiting-for-start';
                return;
            }
            if (cycle && (!hasOwnership(info, at) || info.ownership.id !== cycle.leaseId || info.enabled !== true)) {
                stopCycle();
                state = 'waiting-for-ownership';
                return;
            }
            if (event.event !== 'start' || info.enabled !== true || !hasOwnership(info, at)) return;
            if (cycle && event.id !== cycle.id && event.eventAt > cycle.startedAt) stopCycle();
            if (!cycle) {
                // After a restart, only an observed new drive may start another attempt.
                if (event.id === lastId || event.eventAt < createdAt || event.eventAt <= lastStart) return;
                const jobs = (info.jobs || []).filter(job => job && info.equipment && info.equipment[job.key] === true);
                if (!jobs.length) return;
                if (createPolicy) policy = createPolicy({ waitMinutes: info.waitMinutes });
                policy.start(jobs, event.eventAt);
                if (!adapter.begin(event.id)) { policy.stop(); return; }
                cycle = { id: event.id, startedAt: event.eventAt, leaseId: info.ownership.id, jobs };
                lastId = event.id;
                lastStart = event.eventAt;
            }
            if (!sameCycle(info)) return;
            state = 'active';
            const engineRunning = sample(info.engineRunning, at);
            if (engineRunning !== true) return;
            const gear = sample(info.gear, at);
            const intents = policy.tick({
                at, engineRunning,
                gear: GEARS.includes(gear) ? gear : undefined,
                rpm: sample(info.rpm, at),
                temperatures: samples(info.temperatures, at, Number.isFinite),
                belts: samples(info.belts, at, value => value === 'latched' || value === 'unlatched'),
            });
            for (const intent of intents) {
                if (closed) break;
                const result = await adapter.run(intent);
                lastAction = result.status;
                if (!closed) policy.acknowledge(intent.key, result.ok);
            }
        } catch (error) {
            state = 'waiting-for-data';
        } finally {
            busy = false;
        }
    }

    return {
        tick,
        health: () => sourceStatus ? { configured: true, state, stage: sourceStatus(), lastAction } : { configured: true, state },
        close() {
            if (closed) return;
            closed = true;
            stopCycle();
            if (closeSource) closeSource();
            state = 'closed';
        },
    };
}

module.exports = { createClimateRuntime };
