'use strict';

const net = require('net');
const { create: createPolicy } = require('./activation-plan');
const CODES = ['248', '4NB', '453', '454', '4HA', '494'];
const POSITIONS = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'];
const DATA_SOCKET = '/run/bmrmodz-data-tool/ctl.sock';
const EQUIPMENT_SOCKET = '/run/bmrmodz-car-equipment/ctl.sock';

function request(socket, payload) {
    return new Promise((resolve, reject) => {
        const connection = net.createConnection(socket);
        const deadline = setTimeout(() => finish(Error('Vehicle service timed out')), 14000);
        let incoming = '', done = false;
        function finish(error, value) {
            if (done) return;
            done = true;
            clearTimeout(deadline);
            connection.destroy();
            if (error) reject(error);
            else resolve(value);
        }
        connection.setEncoding('utf8');
        connection.on('connect', () => connection.write(JSON.stringify(payload) + '\n'));
        connection.on('error', finish);
        connection.on('end', () => finish(Error('Incomplete vehicle service response')));
        connection.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > 16000) return finish(Error('Oversized vehicle service response'));
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            try { finish(null, JSON.parse(incoming.slice(0, end))); }
            catch (error) { finish(error); }
        });
    });
}

function jobsFor(settings, codes) {
    const jobs = [];
    for (const position of POSITIONS) {
        const front = position.startsWith('front');
        for (const mode of ['Heating', 'Ventilation']) {
            const equipped = mode === 'Heating'
                ? codes['4HA'] === true || (front && codes['494'] === true)
                : codes[front ? '453' : '454'] === true;
            const key = position + mode, level = settings[key + 'Level'];
            const threshold = settings[key + 'Temperature'];
            if (!equipped || !Number.isInteger(level) || level < 1 || level > 3 ||
                !Number.isFinite(threshold) || threshold < (mode === 'Heating' ? 0 : 10) ||
                threshold > (mode === 'Heating' ? 20 : 40)) continue;
            const configuredSource = settings[front ? 'temperatureSource' : 'rearTemperatureSource'];
            const sensor = configuredSource === 'outside' ? 'outside' :
                front || codes['4NB'] === true ? position : position.replace('rear', 'front');
            jobs.push({ key, position, mode, level, threshold, sensor });
        }
    }
    const limit = settings.steeringHeatingTemperature;
    if (codes['248'] === true && Number.isFinite(limit) && limit >= 0 && limit <= 20) {
        const sensor = settings.steeringTemperatureSource === 'outside' ? 'outside' : 'frontLeft';
        jobs.push({ key: 'steeringHeating', position: 'frontLeft', mode: 'Heating', level: 1, threshold: limit, sensor });
    }
    return jobs;
}

function create({ connect, now = Date.now, settings = () => null, registrationStatus = () => 'waiting-for-registration',
    readNative = () => request(DATA_SOCKET, { op: 'ccClimateSnapshot' }),
    readEquipment = () => request(EQUIPMENT_SOCKET, { op: 'check', codes: CODES }) }) {
    const groups = [
        { scope: 'cds', fields: { rpm: 'engine.rpm', outside: 'environment.outsideTemperature' }, freshness: 1000 },
        { scope: 'ihka', fields: { frontLeft: 'climate.frontLeftFootwell', frontRight: 'climate.frontRightFootwell',
            rearLeft: 'climate.rearLeftFootwell', rearRight: 'climate.rearRightFootwell' }, freshness: 5000 },
    ];
    const ownershipId = 'background-tool-' + process.pid + '-' + now();
    let condition = null, cycle, codes = {}, equipmentAt = -Infinity, waitMinutes = 3, closed = false;

    let stage = 'starting';
    const getSettings = settings;

    function release(group) {
        if (group.client) group.client.close();
        group.client = null;
        group.renewed = -Infinity;
    }

    async function collect(group, wanted) {
        const names = Object.keys(group.fields).filter(key => wanted.has(key));
        if (!names.length) { release(group); return {}; }
        try {
            if (!group.client) {
                group.client = await connect('background-tool', undefined, group.scope);
                group.renewed = -Infinity;
            }
            if (closed) { release(group); return {}; }
            const fields = names.map(key => group.fields[key]);
            const demand = fields.join(',');
            if (now() - group.renewed >= 5000 || group.demand !== demand) {
                const freshnessMs = {};
                for (const name of fields) freshnessMs[name] = group.freshness;
                const outcome = await group.client.request({ op: 'demand', fields, freshnessMs });
                if (!outcome || !outcome.ok) throw Error('Data demand rejected');
                group.demand = demand;
                group.renewed = now();
            }
            const result = await group.client.request({ op: 'snapshot' });
            if (!result || !result.ok || !result.active) throw Error('Missing Data Tool snapshot');
            const samples = {};
            for (const name of names) {
                const sample = result.fields[group.fields[name]];
                if (sample && sample.valid === true && Number.isFinite(sample.value)) {
                    samples[name] = { valid: true, sampledAt: Date.parse(sample.sampledAt), value: sample.value };
                }
            }
            return samples;
        } catch (_) { release(group); return {}; }
    }

    function reset() {
        condition = null;
        cycle = null;
        groups.forEach(release);
    }

    async function readSnapshot() {
        const saved = !closed && getSettings();
        if (!saved) { stage = registrationStatus(); reset(); return null; }
        stage = 'checking-vehicle-state';
        const native = await readNative().catch(() => null);
        const fields = native && native.ok && native.fields;
        const at = now();
        const signal = fields && fields.condition;
        if (!signal || signal.valid !== true || !Number.isFinite(signal.sampledAt) ||
            signal.sampledAt > at || at - signal.sampledAt > 5000) {
            stage = !native ? 'data-tool-unavailable' : native.stage ? 'provider-unavailable' : 'vehicle-state-unavailable';
            reset();
            return null;
        }
        if (signal.value !== condition) {
            if (signal.value === 'drive' && condition === 'off') {
                cycle = { id: ownershipId + '-' + at, event: 'start', eventAt: at };
                waitMinutes = Number.isInteger(saved.seatBeltCheckMinutes) &&
                    saved.seatBeltCheckMinutes >= 1 && saved.seatBeltCheckMinutes <= 5 ? saved.seatBeltCheckMinutes : 3;
            } else if (signal.value === 'off' && cycle) {
                cycle = { ...cycle, event: 'end', eventAt: at };
            }
            condition = signal.value;
        }
        if (!cycle) { stage = condition === 'off' ? 'waiting-for-start' : 'waiting-for-next-drive'; return null; }
        if (cycle.event === 'end') { stage = 'waiting-for-start'; groups.forEach(release); return { sampledAt: now(), cycle }; }
        if (now() - equipmentAt >= 30000) {
            const result = await readEquipment().catch(() => null);
            codes = result && result.ok && result.results || {};
            equipmentAt = now();
        }
        const jobs = jobsFor(saved, codes);
        const wanted = new Set(jobs.map(job => job.sensor));
        if (jobs.length) wanted.add('rpm');
        const [cds, ihka] = await Promise.all(groups.map(group => collect(group, wanted)));
        if (closed || JSON.stringify(getSettings()) !== JSON.stringify(saved)) return null;
        const rpm = cds.rpm;
        const equipment = {};
        for (const job of jobs) equipment[job.key] = true;
        if (!jobs.length) stage = 'no-jobs';
        else if (!rpm || now() - rpm.sampledAt > 5000) stage = 'waiting-for-rpm';
        else if (rpm.value < 300) stage = 'waiting-for-engine';
        else if (!jobs.some(job => (cds[job.sensor] || ihka[job.sensor]) &&
            now() - (cds[job.sensor] || ihka[job.sensor]).sampledAt <= 5000)) stage = 'waiting-for-temperature';
        else if (!jobs.some(job => fields[job.position] && fields[job.position].value === 'latched')) stage = 'waiting-for-belt';
        else stage = 'ready';
        return {
            sampledAt: now(), enabled: true, cycle, jobs, waitMinutes,
            ownership: { owner: 'background-tool', id: ownershipId, expiresAt: now() + 5000 },
            engineRunning: rpm && { ...rpm, value: rpm.value >= 300 }, rpm,
            gear: fields.gear, belts: fields,
            temperatures: { ...cds, ...ihka },
            equipment,
        };
    }

    return { readSnapshot, createPolicy, status: () => stage, close() { closed = true; reset(); } };
}

module.exports = { create, jobsFor };
