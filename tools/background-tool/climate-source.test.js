'use strict';
const assert = require('assert');
Object.fromEntries = undefined;
Promise.prototype.finally = undefined;
const { create: createSource } = require('./climate-source');
const { createClimateRuntime } = require('./climate-runtime');
const { validateClimate } = require('../data-tool/cc-native-client');

async function main() {
    let time = 10000, drive = 'drive', belt = 'unlatched', engine = 1500, calls = 0, active = false;
    let saved = {
        appEnabled: true, temperatureSource: 'outside', frontLeftHeatingLevel: 3,
        frontLeftHeatingTemperature: 20, seatBeltCheckMinutes: 4,
    };
    const sample = value => ({ valid: true, value, sampledAt: time });
    const readNative = async () => validateClimate({ ok: true, op: 'ccClimateSnapshot', fields: {
        condition: sample(drive), gear: sample('D'), frontLeft: sample(belt),
        rearLeft: { ...sample('latched'), sampledAt: time - 5001 },
    } }, time);
    assert.strictEqual((await readNative()).fields.rearLeft, undefined);
    const source = createSource({
        now: () => time, settings: () => saved,
        readNative,
        readEquipment: async () => ({ ok: true, results: { '494': true } }),
        connect: async (_app, _socket, scope) => {
            assert.strictEqual(scope, 'cds', 'only the selected sensor scope is required');
            active = true;
            return {
                close() { active = false; },
                async request(req) {
                    if (req.op === 'demand') {
                        assert.deepStrictEqual(req.fields.sort(), ['engine.rpm', 'environment.outsideTemperature']);
                        return { ok: true };
                    }
                    const field = value => ({ valid: true, value, sampledAt: new Date(time).toISOString() });
                    return { ok: true, active: true, fields: {
                        'engine.rpm': field(engine), 'environment.outsideTemperature': field(8),
                    } };
                },
            };
        },
    });
    let level = 0;
    const runtime = createClimateRuntime({
        readSnapshot: source.readSnapshot, createPolicy: source.createPolicy, closeSource: source.close, now: () => time,
        transport: { delay: async () => {}, async seatRequest(ecu, sid, data) {
            assert.strictEqual(ecu, 0x78);
            if (sid === 0x22) {
                const reply = [0x62, ...data, ...Array(24).fill(0)];
                reply[22] = level;
                return reply;
            }
            if (data[4] === 1) { calls++; level = 3; }
            return [0x71, ...data.slice(0, 3)];
        } },
    });
    await runtime.tick();
    assert.equal(active, false, 'service restart during drive does not trigger CC');
    drive = 'off'; time += 1000;
    await runtime.tick();
    drive = 'drive'; time += 1000;
    await runtime.tick();
    assert.equal(active, true);
    assert.equal(calls, 0);
    engine = 0; belt = 'latched'; time += 1000;
    await runtime.tick();
    assert.equal(calls, 0, 'start-stop pause cannot trigger or rearm CC');
    engine = 950; time += 180000;
    await runtime.tick();
    assert.equal(calls, 1, 'four minute setting leaves a three minute wait eligible');
    level = 0; time += 1000;
    await runtime.tick();
    assert.equal(calls, 1, 'one attempt per trip');
    drive = 'off'; time += 1000;
    await runtime.tick();
    assert.equal(active, false);
    drive = 'drive'; time += 1000;
    await runtime.tick();
    assert.equal(calls, 2, 'new drive can trigger CC once');
    saved = null;
    await runtime.tick();
    assert.equal(active, false, 'disabling CC tears down its demands');
    runtime.close();
    console.log('Production CC settings, drive cycle, Data Tool demand and adapter integration PASS');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
