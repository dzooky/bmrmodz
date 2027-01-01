'use strict';

// Local-only activation telemetry counters owned by Background Tool.
// Activation cycles are the existing MGU boot/wake cycles and their cycleId.
// No vehicle identifiers, timestamps, GUIDs or diagnostic data are stored here.
const fs = require('fs');

const FILE_NAME = 'activation-telemetry.json';
const SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 65536;
const MAX_TRACKED_APPS = 64;
const MAX_COUNTER = 9007199254740991;
const APP_ID_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const ACTIVATION_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const RESERVED_APP_IDS = Object.freeze([
    'diagnostics', 'background-test', 'background-tool',
    '__proto__', 'prototype', 'constructor'
]);
// BMRMODZ applications allowed to report launch events. Dev/autostart helper
// applications are included so local integration tests remain possible; any
// third-party installed application is still rejected.
const AUTHORIZED_APPS = Object.freeze([
    'osa', 'dpf', 'spritmonitor', 'climate-comfort', 'app-update-manager',
    'mgu-directory', 'bmrmodz-notification-bridge', 'data-diagnostics',
    'data-native-provider', 'osa-engine-diagnostics', 'provider-visibility-test',
    'rse-diagnostics', 'strobe-light-dev'
]);

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validAppId(value) {
    return typeof value === 'string' && APP_ID_RE.test(value) &&
        RESERVED_APP_IDS.indexOf(value) < 0;
}

function authorizedAppId(value) {
    return validAppId(value) && AUTHORIZED_APPS.indexOf(value) >= 0;
}

function validActivationId(value) {
    return typeof value === 'string' && ACTIVATION_ID_RE.test(value);
}

function validCounter(value) {
    return typeof value === 'number' && Number.isInteger(value) &&
        value >= 0 && value <= MAX_COUNTER;
}

function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function defaults() {
    return {
        schemaVersion: SCHEMA_VERSION,
        totalActivations: 0,
        currentActivationId: null,
        currentApps: {},
        appActivations: {},
        appLaunches: {}
    };
}

function cloneState(state) {
    const copy = {
        schemaVersion: SCHEMA_VERSION,
        totalActivations: state.totalActivations,
        currentActivationId: state.currentActivationId,
        currentApps: {},
        appActivations: {},
        appLaunches: {}
    };
    Object.keys(state.currentApps).forEach(key => { copy.currentApps[key] = true; });
    Object.keys(state.appActivations).forEach(key => { copy.appActivations[key] = state.appActivations[key]; });
    Object.keys(state.appLaunches).forEach(key => { copy.appLaunches[key] = state.appLaunches[key]; });
    return copy;
}

function normalizeBooleanMap(input) {
    if (!isPlainObject(input)) return null;
    const keys = Object.keys(input);
    if (keys.length > MAX_TRACKED_APPS) return null;
    const out = {};
    for (const key of keys) {
        if (!validAppId(key) || input[key] !== true) return null;
        out[key] = true;
    }
    return out;
}

function normalizeCounterMap(input) {
    if (!isPlainObject(input)) return null;
    const keys = Object.keys(input);
    if (keys.length > MAX_TRACKED_APPS) return null;
    const out = {};
    for (const key of keys) {
        if (!validAppId(key) || !validCounter(input[key])) return null;
        out[key] = input[key];
    }
    return out;
}

function normalizeState(input) {
    if (!isPlainObject(input) || input.schemaVersion !== SCHEMA_VERSION) return null;
    if (!validCounter(input.totalActivations)) return null;
    if (!(input.currentActivationId === null || validActivationId(input.currentActivationId))) return null;
    if (input.currentActivationId !== null && input.totalActivations === 0) return null;
    const currentApps = normalizeBooleanMap(input.currentApps);
    const appActivations = normalizeCounterMap(input.appActivations);
    const appLaunches = normalizeCounterMap(input.appLaunches);
    if (!currentApps || !appActivations || !appLaunches) return null;
    if (input.currentActivationId === null && Object.keys(currentApps).length > 0) return null;
    const names = {};
    Object.keys(currentApps).forEach(key => { names[key] = true; });
    Object.keys(appActivations).forEach(key => { names[key] = true; });
    Object.keys(appLaunches).forEach(key => { names[key] = true; });
    if (Object.keys(names).length > MAX_TRACKED_APPS) return null;
    return {
        schemaVersion: SCHEMA_VERSION,
        totalActivations: input.totalActivations,
        currentActivationId: input.currentActivationId,
        currentApps: currentApps,
        appActivations: appActivations,
        appLaunches: appLaunches
    };
}

function readStateFile(io, file) {
    let stat;
    try {
        stat = io.lstatSync(file);
    } catch (error) {
        return { found: false, state: null };
    }
    if (!stat || typeof stat.isFile !== 'function' || !stat.isFile() ||
        typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink() ||
        typeof stat.size !== 'number' || stat.size > MAX_FILE_BYTES) {
        return { found: true, state: null };
    }
    try {
        const parsed = JSON.parse(io.readFileSync(file, 'utf8'));
        return { found: true, state: normalizeState(parsed) };
    } catch (_) {
        return { found: true, state: null };
    }
}

function writeStateFile(io, file, state) {
    const tmp = file + '.tmp';
    try {
        const stale = io.lstatSync(tmp);
        if (stale) io.unlinkSync(tmp);
    } catch (error) {
        if (error && error.code !== 'ENOENT') throw error;
    }
    let fd;
    try {
        fd = io.openSync(tmp, 'wx', 0o600);
        io.writeFileSync(fd, JSON.stringify(state));
        if (typeof io.fsyncSync === 'function') io.fsyncSync(fd);
        io.closeSync(fd);
        fd = undefined;
        io.renameSync(tmp, file);
    } catch (error) {
        if (fd !== undefined) {
            try { io.closeSync(fd); } catch (_) { /* ignored */ }
        }
        try { io.unlinkSync(tmp); } catch (_) { /* ignored */ }
        throw error;
    }
}

function create(options) {
    options = options || {};
    if (typeof options.file !== 'string' || !options.file) {
        throw Error('Activation telemetry file required');
    }
    const file = options.file;
    const io = options.io || fs;
    const consent = typeof options.consent === 'function'
        ? options.consent
        : function () { return false; };
    let state = null;

    function load() {
        if (state) return;
        const result = readStateFile(io, file);
        state = result.state || defaults();
    }

    function isEnabled() {
        try { return consent() === true; } catch (_) { return false; }
    }

    function persist(next) {
        writeStateFile(io, file, next);
        state = next;
    }

    function beginActivation(activationId) {
        load();
        if (!isEnabled()) return { ok: false, error: 'TELEMETRY_DISABLED' };
        if (!validActivationId(activationId)) return { ok: false, error: 'INVALID_ACTIVATION' };
        if (state.currentActivationId === activationId) return { ok: true, changed: false };
        if (!validCounter(state.totalActivations + 1)) return { ok: false, error: 'COUNTER_LIMIT' };
        const next = cloneState(state);
        next.totalActivations += 1;
        next.currentActivationId = activationId;
        next.currentApps = {};
        try {
            persist(next);
        } catch (_) {
            return { ok: false, error: 'TELEMETRY_UNAVAILABLE' };
        }
        return { ok: true, changed: true };
    }

    function recordLaunch(appId, activationId) {
        load();
        if (!isEnabled()) return { ok: false, error: 'TELEMETRY_DISABLED' };
        if (!validAppId(appId)) return { ok: false, error: 'INVALID_APP_ID' };
        if (!validActivationId(activationId)) return { ok: false, error: 'ACTIVATION_UNAVAILABLE' };
        const next = cloneState(state);
        if (next.currentActivationId !== activationId) {
            if (!validCounter(next.totalActivations + 1)) return { ok: false, error: 'COUNTER_LIMIT' };
            next.totalActivations += 1;
            next.currentActivationId = activationId;
            next.currentApps = {};
        }
        const known = {};
        Object.keys(next.currentApps).forEach(key => { known[key] = true; });
        Object.keys(next.appActivations).forEach(key => { known[key] = true; });
        Object.keys(next.appLaunches).forEach(key => { known[key] = true; });
        if (!hasOwn(known, appId) && Object.keys(known).length >= MAX_TRACKED_APPS) {
            return { ok: false, error: 'APP_LIMIT' };
        }
        const firstInActivation = !hasOwn(next.currentApps, appId);
        if (firstInActivation) {
            const activations = hasOwn(next.appActivations, appId) ? next.appActivations[appId] : 0;
            if (!validCounter(activations + 1)) return { ok: false, error: 'COUNTER_LIMIT' };
            next.currentApps[appId] = true;
            next.appActivations[appId] = activations + 1;
        }
        const launches = hasOwn(next.appLaunches, appId) ? next.appLaunches[appId] : 0;
        if (!validCounter(launches + 1)) return { ok: false, error: 'COUNTER_LIMIT' };
        next.appLaunches[appId] = launches + 1;
        try {
            persist(next);
        } catch (_) {
            return { ok: false, error: 'TELEMETRY_UNAVAILABLE' };
        }
        return {
            ok: true,
            activationId: next.currentActivationId,
            firstInActivation: firstInActivation
        };
    }

    function getState() {
        load();
        return cloneState(state);
    }

    return {
        file: file,
        getState: getState,
        isEnabled: isEnabled,
        beginActivation: beginActivation,
        recordLaunch: recordLaunch
    };
}

module.exports = {
    FILE_NAME: FILE_NAME,
    SCHEMA_VERSION: SCHEMA_VERSION,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_TRACKED_APPS: MAX_TRACKED_APPS,
    MAX_COUNTER: MAX_COUNTER,
    AUTHORIZED_APPS: AUTHORIZED_APPS,
    defaults: defaults,
    validAppId: validAppId,
    authorizedAppId: authorizedAppId,
    validActivationId: validActivationId,
    normalizeState: normalizeState,
    create: create
};
