'use strict';

const assert = require('assert');
Promise.prototype.finally = undefined;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { create: createBridge } = require('./bridge');
const { create: createControl } = require('./climate-control');
const { create: createTransport } = require('../../tools/background-tool/climate-native-client');
const { create: createAdapter } = require('../../tools/background-tool/climate-adapter');

const body = 'de.bmw.body.steeringwheelcomfort.SteeringWheelClimate';

function query(socket, command) {
    return new Promise((resolve, reject) => {
        const client = net.createConnection(socket);
        let raw = '';
        client.setEncoding('utf8');
        client.on('connect', () => client.write(JSON.stringify(command) + '\n'));
        client.on('data', chunk => { raw += chunk; });
        client.on('error', reject);
        client.on('end', () => { try { resolve(JSON.parse(raw)); } catch (error) { reject(error); } });
    });
}

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-climate-'));
    const socket = path.join(dir, 'climate.sock');
    let watch, level = 0, presses = 0, releases = 0, stops = 0, wheelCalls = 0;
    const state = heating => ({ heatingState: { heating, functionalityCoded: true, availability: true } });

    class Diag {
        async init() { this.p = { shutdown() {} }; }
        async physical(ecu, sid, data, timeout, match) {
            assert.equal(ecu, 0x78);
            let reply;
            if (sid === 0x22) {
                assert.deepStrictEqual(data, [0xd8, 0xdb]);
                reply = [0x62, ...data, ...Array(24).fill(0)];
                reply[22] = level;
            } else {
                assert.equal(sid, 0x31);
                if (data[0] === 2) stops++;
                else if (data[4] === 1) { presses++; level = 3; }
                else releases++;
                reply = [0x71, ...data.slice(0, 3)];
            }
            assert.equal(match(reply), true);
            return reply;
        }
    }

    const proxy = {};
    const signals = {
        async watch(service, instance, fields) {
            assert.equal(service, body);
            assert.equal(instance, '1');
            watch = fields.heatingState;
            watch(state(false));
            return { proxy, shutdown() {} };
        },
        async call(target, method, payload) {
            assert.equal(target, proxy);
            assert.equal(method, 'requestHeating');
            assert.deepStrictEqual(payload, { requestor: [0, 0, 0, 0, 0], heating: true });
            wheelCalls++;
            watch(state(true));
        },
    };
    const controller = createControl({ signals, Diag });
    const bridge = createBridge({
        socket, climate: controller,
        front: async () => ({ frontLeft: { valid: true, value: 'latched' } }),
    });
    const server = bridge.start();
    try {
        await new Promise((resolve, reject) => {
            server.once('listening', resolve);
            server.once('error', reject);
        });
        assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
        assert.equal((await query(socket, { op: 'ccNativeSnapshot' })).fields.frontLeft.value, 'latched');
        const transport = createTransport({ locate: () => ({ ok: true, socket }) });
        assert.equal((await query(socket, { op: 'ccSeatButton', button: 0x26, pressed: true })).ok, false);
        assert.equal((await query(socket, { op: 'ccSeatButton', button: 0x1b, pressed: true, ecu: 1 })).ok, false);
        assert.equal((await query(socket, { op: 'ccWheelOn', heating: false })).ok, false);
        assert.equal((await query(socket, { op: 'ccWheelOn' })).ok, false, 'fresh OEM OFF is required');
        await assert.rejects(transport.seatRequest(1, 0x31, [1, 0xa1, 0x26, 0x1b, 1]));
        assert.deepStrictEqual([presses, releases, stops, wheelCalls], [0, 0, 0, 0]);

        const adapter = createAdapter({
            ...transport, delay: async () => {},
            gate: async () => ({ engineRunning: true, enabled: true, equipment: true, belt: 'latched', sampledAt: Date.now() }),
        });
        adapter.begin('trip-1');
        assert.deepStrictEqual(await adapter.run({ key: 'frontLeftHeating', level: 3 }), { ok: true, status: 'verified-level' });
        assert.deepStrictEqual(await adapter.run({ key: 'steeringHeating', level: 1 }), { ok: true, status: 'verified-on' });
        assert.equal((await query(socket, { op: 'ccWheelOn' })).ok, false);
        assert.deepStrictEqual([presses, releases, stops, wheelCalls], [1, 1, 1, 1]);
        await transport.seatRequest(0x78, 0x31, [1, 0xa1, 0x26, 0x1b, 1]);
        await assert.rejects(transport.seatRequest(0x78, 0x31, [1, 0xa1, 0x26, 0x1c, 1]));
        await new Promise(resolve => setTimeout(resolve, 4600));
        assert.deepStrictEqual([presses, releases, stops], [2, 2, 2], 'timeout releases and stops a held seat button');
        console.log('Background adapter through private OAP socket to TASU and OEM wheel PASS');
    } finally {
        await new Promise(resolve => { server.once('close', resolve); bridge.close(); });
        fs.rmdirSync(dir);
    }
}
async function verifyVehicleState() {
    const { create } = require('./vehicle-state');
    const callbacks = {};
    const vehicle = create({
        async watch(_iface, instance, handlers) {
            assert.equal(instance, '1');
            Object.assign(callbacks, handlers);
            return { available: true, shutdown() {} };
        },
    });
    try {
        assert.deepStrictEqual(vehicle.snapshot(), {});
        await new Promise(resolve => setImmediate(resolve));
        callbacks.VehicleCondition({ statusConditionVehicle: 'PRUEFEN_ANALYSE_DIAGNOSE' });
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: 'P' });
        assert.equal(vehicle.snapshot().condition.value, 'off');
        assert.equal(vehicle.snapshot().gear.value, 'P');
        callbacks.VehicleCondition({ statusConditionVehicle: 8 });
        assert.equal(vehicle.snapshot().condition.value, 'off');
        callbacks.VehicleCondition({ statusConditionVehicle: 'FAHREN' });
        callbacks.DataPowerTrain2({ statusGearSelectionDrive: '_1' });
        assert.equal(vehicle.snapshot().condition.value, 'drive');
        assert.equal(vehicle.snapshot().gear.value, 'D');
        callbacks.VehicleCondition({ statusConditionVehicle: 12 });
        assert.equal(vehicle.snapshot().condition.value, 'off');
        callbacks.VehicleCondition({ statusConditionVehicle: 15 });
        assert.equal(vehicle.snapshot().condition, undefined);
    } finally {
        vehicle.close();
    }
}

verifyVehicleState().then(main).catch(error => { console.error(error); process.exitCode = 1; });
