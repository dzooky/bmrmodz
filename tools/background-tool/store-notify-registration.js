'use strict';

// Verified registration handoff for the MGU Store Notify Wi-Fi test draft.
// The source text is written by the installed app into its own data directory
// (0600, owned by its app uid) and referenced by a private operation on the
// Background Tool socket. No SSID, password or other network credential is
// accepted or stored here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HANDOFF = 'store-notify-test-request.json';
const INSTALLER = [0, 12201];
const TOKEN = /^[a-f0-9]{64}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const TARGETS = ['kombi', 'hud'];

function normalize(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid settings');
    const message = typeof input.message === 'string' ? input.message.trim() : '';
    if (!message || Array.from(message).length > 90) throw Error('Invalid message');
    const language = typeof input.language === 'string' && LANGUAGE.test(input.language) ? input.language : 'en';
    if (!Array.isArray(input.targets) || input.targets.length > 2) throw Error('Invalid targets');
    const targets = [];
    for (const target of input.targets) {
        if (TARGETS.indexOf(target) < 0 || targets.indexOf(target) >= 0) throw Error('Invalid targets');
        targets.push(target);
    }
    const timing = input.timing;
    const common = {
        backgroundUpdates: input.backgroundUpdates === true,
        notifyUpdates: input.notifyUpdates === true,
        notifyKombi: input.notifyKombi === true,
        notifyHud: input.notifyHud === true,
        automaticInstall: input.automaticInstall === true,
        automaticRestart: input.automaticRestart === true,
        cluster6wbAvailable: input.cluster6wbAvailable === true,
        hudAvailable: input.hudAvailable === true
    };
    if (input.notificationDuration !== undefined) {
        const raw = input.notificationDuration;
        const duration = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
        if (!Number.isInteger(duration) || duration < 1 || duration > 5) throw Error('Invalid duration');
        const expectedDuration = duration * 1000;
        if (!timing || timing.blinkMs !== 0 || timing.durationMs !== expectedDuration) throw Error('Invalid timing');
        return Object.assign(common, {
            notificationDuration: duration,
            language,
            targets,
            timing: { blinkMs: 0, durationMs: expectedDuration },
            message
        });
    }
    // Backward compatibility for older app registration handoffs.
    const flashes = input.notificationFlashes;
    if (!Number.isInteger(flashes) || flashes < 1 || flashes > 5) throw Error('Invalid flash count');
    const expectedBlink = 500;
    const expectedDuration = (2 * flashes - 1) * expectedBlink;
    if (!timing || timing.blinkMs !== expectedBlink || timing.durationMs !== expectedDuration ||
        expectedDuration < 500 || expectedDuration > 15000) throw Error('Invalid timing');
    return Object.assign(common, {
        notificationFlashes: flashes,
        language,
        targets,
        timing: { blinkMs: expectedBlink, durationMs: expectedDuration },
        message
    });
}

function readProof(directory, io) {
    io = io || fs;
    const actual = io.realpathSync(directory);
    const match = /^\/var\/opt\/(?:public\/oap\/|oap\/)?oap_(\d{5})\/data$/.exec(actual);
    const uid = match && Number(match[1]);
    if (!uid || uid < 12203 || uid >= 65534) throw Error('Invalid app package path');
    function dir(name, accept, use) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isDirectory() || !accept(stat)) throw Error('Invalid app directory');
            return use('/proc/self/fd/' + fd);
        } finally { io.closeSync(fd); }
    }
    function file(name, accepts, size) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isFile() || !accepts(stat) || stat.size > size) throw Error('Invalid app file');
            return JSON.parse(io.readFileSync(fd, 'utf8'));
        } finally { io.closeSync(fd); }
    }
    const protectedInstall = stat => INSTALLER.indexOf(stat.uid) >= 0 && (stat.mode & 0o022) === 0;
    return dir(path.dirname(actual), protectedInstall, parent =>
        dir(path.join(parent, 'source'), protectedInstall, source => {
            const pkg = file(path.join(source, 'package.json'), protectedInstall, 16384);
            if (!pkg || pkg.name !== 'app-update-manager') throw Error('Unauthorized app');
            return dir(path.join(parent, 'data'), stat =>
                (stat.uid === uid || stat.uid === 12201) && (stat.mode & 0o007) === 0 &&
                (stat.gid === uid || (stat.uid === uid && (stat.mode & 0o020) === 0)), data =>
                file(path.join(data, HANDOFF), stat => stat.uid === uid && (stat.mode & 0o777) === 0o600, 8192));
        })
    );
}

function create(file, options) {
    options = options || {};
    const now = options.now || Date.now;
    const proof = options.proof || readProof;
    let current = null;
    let hasState = false;
    try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 16384) throw Error('Invalid registration store');
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (saved.version === 1) {
            current = normalize(saved.settings);
            hasState = true;
        }
    } catch (error) {
        if (error.code !== 'ENOENT') process.stderr.write('Unable to load App Update Manager test registration\n');
    }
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
        if (!req || typeof req.directory !== 'string' || req.directory.length > 240 ||
            typeof req.token !== 'string' || !TOKEN.test(req.token)) {
            return { ok: false, error: 'INVALID_REGISTRATION' };
        }
        try {
            const incoming = proof(req.directory);
            const age = now() - incoming.issuedAt;
            if (!Number.isFinite(age) || age < 0 || age > 30000 ||
                typeof incoming.token !== 'string' || !TOKEN.test(incoming.token) ||
                !crypto.timingSafeEqual(Buffer.from(incoming.token), Buffer.from(req.token))) {
                throw Error('Invalid registration authorization');
            }
            const next = normalize(incoming.settings);
            if (!hasState || JSON.stringify(current) !== JSON.stringify(next)) write(next);
            current = next;
            hasState = true;
            return { ok: true, registered: true };
        } catch (_) {
            return { ok: false, error: 'REGISTRATION_REJECTED' };
        }
    }
    return {
        register,
        settings: () => current,
        status: () => current ? 'registered' : hasState ? 'invalid' : 'waiting-for-registration'
    };
}

module.exports = { create, normalize, readProof, HANDOFF };
