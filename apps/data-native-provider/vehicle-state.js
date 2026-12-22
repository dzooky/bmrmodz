'use strict';

const { decode } = require('./gear');
const OFF = new Set([1, 2, 3, 5, 7, 12, 'PARKEN_BN_NIO', 'PARKEN_BN_IO',
    'STANDFUNKTIONEN_KUNDE_NICHT_IM_FZG', 'WOHNEN', 'PRUEFEN_ANALYSE_DIAGNOSE', 'FAHRBEREITSCHAFT_BEENDEN']);
const DEFINITIONS = [
    ['condition', 'de.bmw.infrastructure.VehicleCondition', 'VehicleCondition', data => {
        const value = data && data.statusConditionVehicle;
        if (value === 10 || value === 'FAHREN') return 'drive';
        if (OFF.has(value)) return 'off';
        if (value === 8 || value === 'FAHRBEREITSCHAFT_HERSTELLEN') return 'starting';
        return null;
    }],
    ['gear', 'de.bmw.infrastructure.VehicleInformation', 'DataPowerTrain2', data => decode('DataPowerTrain2', data)],
];

function create(signals, log, now = Date.now) {
    const entries = DEFINITIONS.map(([key, iface, field, decode]) => ({
        key, iface, field, decode, reading: null, connection: null, pending: null, generation: 0,
    }));
    let timer, closed = false;

    function reset(entry) {
        entry.generation++;
        const previous = entry.connection;
        entry.connection = null;
        entry.reading = null;
        if (previous && typeof previous.shutdown === 'function') {
            Promise.resolve().then(() => previous.shutdown()).catch(() => {});
        }
    }

    function connect(entry) {
        if (entry.connection || entry.pending || closed) return;
        const generation = ++entry.generation;
        entry.pending = Promise.resolve().then(() => signals.watch(entry.iface, '1', {
            [entry.field](data) {
                if (entry.generation !== generation) return;
                const value = entry.decode(data);
                if (value !== 'starting') entry.reading = value;
            },
        }, log)).then(connection => {
            if (entry.generation === generation) {
                entry.connection = connection;
                if (!connection || connection.error) reset(entry);
            } else if (connection && typeof connection.shutdown === 'function') {
                return connection.shutdown();
            }
        }).catch(() => {
            if (entry.generation === generation) reset(entry);
        }).then(() => { entry.pending = null; });
    }

    function snapshot() {
        if (closed) return {};
        clearTimeout(timer);
        timer = setTimeout(() => entries.forEach(reset), 20000);
        const fields = {};
        for (const entry of entries) {
            connect(entry);
            if (!entry.connection || entry.connection.available !== true || !entry.reading) continue;
            fields[entry.key] = { valid: true, value: entry.reading, sampledAt: now() };
        }
        return fields;
    }

    return { snapshot, close() { closed = true; clearTimeout(timer); entries.forEach(reset); } };
}
module.exports = { create };
