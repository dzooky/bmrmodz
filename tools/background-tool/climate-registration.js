'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const POSITIONS = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'];
const TOKEN = /^[a-f0-9]{64}$/;
const HANDOFF = 'background-climate-request.json';
const INSTALLER = [0, 12201];
const APP_NAME = 'climate-comfort';

function normalize(settings) {
    if (settings === null) return null;
    if (!settings || settings.appEnabled !== true || Array.isArray(settings)) throw Error('Invalid CC settings');
    const normalized = { appEnabled: true };
    const number = (key, min, max, whole) => {
        const value = settings[key];
        if (Number.isFinite(value) && value >= min && value <= max && (!whole || Number.isInteger(value))) {
            normalized[key] = value;
        }
    };
    for (const position of POSITIONS) {
        for (const mode of ['Heating', 'Ventilation']) {
            const name = position + mode;
            number(name + 'Level', 0, 3, true);
            number(name + 'Temperature', mode === 'Heating' ? 0 : 10, mode === 'Heating' ? 20 : 40, false);
        }
    }
    number('steeringHeatingTemperature', 0, 20, false);
    number('seatBeltCheckMinutes', 1, 5, true);
    for (const key of ['temperatureSource', 'rearTemperatureSource', 'steeringTemperatureSource']) {
        normalized[key] = settings[key] === 'outside' ? 'outside' : 'inside';
    }
    return normalized;
}

function readProof(directory, io = fs) {
    const actual = io.realpathSync(directory);
    const match = /^\/var\/opt\/(?:public\/oap\/|oap\/)?oap_(\d{5})\/data$/.exec(actual);
    const uid = match && Number(match[1]);
    if (!uid || uid < 12203 || uid >= 65534) throw Error('Invalid CC package path');
    function dir(name, accept, use) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isDirectory() || !accept(stat)) throw Error('Invalid CC directory');
            return use('/proc/self/fd/' + fd);
        } finally { io.closeSync(fd); }
    }
    function file(name, accepts, size) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isFile() || !accepts(stat) || stat.size > size) throw Error('Invalid CC file');
            return JSON.parse(io.readFileSync(fd, 'utf8'));
        } finally { io.closeSync(fd); }
    }
    const protectedInstall = stat => INSTALLER.includes(stat.uid) && (stat.mode & 0o022) === 0;
    return dir(path.dirname(actual), protectedInstall, parent => {
        const pkg = dir(path.join(parent, 'source'), protectedInstall, source =>
            file(path.join(source, 'package.json'), protectedInstall, 16384));
        if (!pkg || pkg.name !== APP_NAME) throw Error('Unauthorized Climate Comfort caller');
        return dir(path.join(parent, 'data'), stat =>
            (stat.uid === uid || stat.uid === 12201) && (stat.mode & 0o007) === 0 &&
            (stat.gid === uid || (stat.uid === uid && (stat.mode & 0o020) === 0)), data =>
            file(path.join(data, HANDOFF), stat => stat.uid === uid && (stat.mode & 0o777) === 0o600, 8192));
    });
}

function create(file, { proof = readProof, now = Date.now } = {}) {
    let current = null, hasState = false;
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 8192) throw Error('Invalid climate rule store');
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (saved.version === 1) { current = normalize(saved.settings); hasState = true; }
    } catch (error) {
        if (error.code !== 'ENOENT') process.stderr.write('Unable to load CC registration\n');
    }
    let acceptedToken = null;
    function write(settings) {
        const tmp = file + '.' + crypto.randomBytes(12).toString('hex');
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            try {
                fs.writeFileSync(fd, JSON.stringify({ version: 1, settings }));
                fs.fsyncSync(fd);
            } finally { fs.closeSync(fd); }
            fs.renameSync(tmp, file);
        } catch (error) {
            try { fs.unlinkSync(tmp); } catch (_) {}
            throw error;
        }
    }
    function register(req) {
        if (Object.keys(req).length !== 4 || typeof req.directory !== 'string' ||
            req.directory.length > 240 || typeof req.token !== 'string' || !TOKEN.test(req.token)) {
            return { ok: false, error: 'INVALID_CC_REGISTRATION' };
        }
        try {
            const incoming = proof(req.directory);
            const age = now() - incoming.issuedAt;
            if (!Number.isFinite(age) || age < 0 || age > 30000 || typeof incoming.token !== 'string' ||
                !TOKEN.test(incoming.token) || !crypto.timingSafeEqual(Buffer.from(incoming.token), Buffer.from(req.token))) {
                throw Error('Invalid registration authorization');
            }
            if (acceptedToken !== req.token) {
                const next = normalize(incoming.settings);
                if (!hasState || JSON.stringify(current) !== JSON.stringify(next)) write(next);
                hasState = true;
                current = next;
                acceptedToken = req.token;
            }
            return { ok: true, registered: current !== null };
        } catch (_) {
            return { ok: false, error: 'CC_REGISTRATION_REJECTED' };
        }
    }
    return { register, settings: () => current, status: () => current ? 'registered' : hasState ? 'cc-disabled' : 'waiting-for-registration' };
}

module.exports = { create, readProof, APP_NAME };
