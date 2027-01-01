'use strict';

// Protected launch proof reader for activation telemetry. It reuses the
// ownership/path convention of Store Notify and Climate Comfort registration
// handoffs: the application writes a short-lived token into its own protected
// data directory and sends the directory and token over the local socket.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const HANDOFF = 'activation-telemetry-request.json';
const TOKEN = /^[a-f0-9]{64}$/;
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const INSTALLER = [0, 12201];
const MAX_PROOF_BYTES = 2048;
const MAX_PACKAGE_BYTES = 16384;
const MAX_PROOF_AGE_MS = 30000;

function readProof(directory, io) {
    io = io || fs;
    const actual = io.realpathSync(directory);
    const match = /^\/var\/opt\/(?:public\/oap\/|oap\/)?oap_(\d{5})\/data$/.exec(actual);
    const uid = match && Number(match[1]);
    if (!uid || uid < 12203 || uid >= 65534) throw Error('Invalid telemetry package path');
    function dir(name, accept, use) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isDirectory() || !accept(stat)) throw Error('Invalid telemetry directory');
            return use('/proc/self/fd/' + fd);
        } finally {
            io.closeSync(fd);
        }
    }
    function file(name, accepts, size) {
        const fd = io.openSync(name, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        try {
            const stat = io.fstatSync(fd);
            if (!stat.isFile() || !accepts(stat) || stat.size > size) throw Error('Invalid telemetry file');
            return JSON.parse(io.readFileSync(fd, 'utf8'));
        } finally {
            io.closeSync(fd);
        }
    }
    const protectedInstall = stat => INSTALLER.indexOf(stat.uid) >= 0 && (stat.mode & 0o022) === 0;
    const appDir = path.dirname(actual);
    return dir(appDir, protectedInstall, parent =>
        dir(path.join(parent, 'source'), protectedInstall, source => {
            const pkg = file(path.join(source, 'package.json'), protectedInstall, MAX_PACKAGE_BYTES);
            if (!pkg || typeof pkg.name !== 'string' || !PACKAGE_NAME.test(pkg.name)) {
                throw Error('Invalid telemetry package');
            }
            return dir(path.join(parent, 'data'), stat =>
                (stat.uid === uid || stat.uid === 12201) && (stat.mode & 0o007) === 0 &&
                (stat.gid === uid || (stat.uid === uid && (stat.mode & 0o020) === 0)), data => {
                const proof = file(path.join(data, HANDOFF),
                    stat => stat.uid === uid && (stat.mode & 0o777) === 0o600, MAX_PROOF_BYTES);
                if (!proof || typeof proof !== 'object' || Array.isArray(proof) ||
                    typeof proof.token !== 'string' || !TOKEN.test(proof.token) ||
                    typeof proof.issuedAt !== 'number' || !Number.isFinite(proof.issuedAt) ||
                    !Number.isInteger(proof.issuedAt) || proof.issuedAt < 0) {
                    throw Error('Invalid telemetry proof');
                }
                return { appId: pkg.name, token: proof.token, issuedAt: proof.issuedAt };
            });
        })
    );
}

function validateProof(proof, expectedAppId, now) {
    if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return false;
    if (typeof expectedAppId !== 'string' || !expectedAppId) return false;
    if (typeof proof.appId !== 'string' || proof.appId !== expectedAppId) return false;
    if (typeof proof.token !== 'string' || !TOKEN.test(proof.token)) return false;
    if (typeof proof.issuedAt !== 'number' || !Number.isFinite(proof.issuedAt) ||
        !Number.isInteger(proof.issuedAt) || proof.issuedAt < 0) return false;
    const current = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
    const age = current - proof.issuedAt;
    return Number.isFinite(age) && age >= 0 && age <= MAX_PROOF_AGE_MS;
}

function tokenMatches(expected, actual) {
    if (typeof expected !== 'string' || typeof actual !== 'string' ||
        !TOKEN.test(expected) || !TOKEN.test(actual)) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual));
}

module.exports = {
    HANDOFF: HANDOFF,
    TOKEN: TOKEN,
    MAX_PROOF_AGE_MS: MAX_PROOF_AGE_MS,
    readProof: readProof,
    validateProof: validateProof,
    tokenMatches: tokenMatches
};
