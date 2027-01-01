'use strict';

// Opt-in activation telemetry consent owned by Background Tool.
// The default is always disabled; no telemetry is collected until enabled.
const fs = require('fs');

const FILE_NAME = 'telemetry-settings.json';
const SCHEMA_VERSION = 1;
const MAX_FILE_BYTES = 4096;

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function defaults() {
    return { version: SCHEMA_VERSION, enabled: false };
}

function normalize(input) {
    if (!isPlainObject(input) || input.version !== SCHEMA_VERSION ||
        typeof input.enabled !== 'boolean') {
        return null;
    }
    return { version: SCHEMA_VERSION, enabled: input.enabled };
}

function create(options) {
    options = options || {};
    if (typeof options.file !== 'string' || !options.file) {
        throw Error('Telemetry settings file required');
    }
    const file = options.file;
    const io = options.io || fs;
    let settings = null;

    function load() {
        if (settings) return;
        try {
            const stat = io.lstatSync(file);
            if (!stat || typeof stat.isFile !== 'function' || !stat.isFile() ||
                typeof stat.isSymbolicLink === 'function' && stat.isSymbolicLink() ||
                stat.size > MAX_FILE_BYTES) {
                settings = defaults();
                return;
            }
            const parsed = normalize(JSON.parse(io.readFileSync(file, 'utf8')));
            settings = parsed || defaults();
        } catch (_) {
            settings = defaults();
        }
    }

    function write(next) {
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
            io.writeFileSync(fd, JSON.stringify(next));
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

    return {
        file: file,
        get: function () {
            load();
            return { version: settings.version, enabled: settings.enabled };
        },
        enabled: function () {
            load();
            return settings.enabled === true;
        },
        setEnabled: function (enabled) {
            if (typeof enabled !== 'boolean') throw Error('Invalid telemetry consent');
            load();
            const next = { version: SCHEMA_VERSION, enabled: enabled };
            write(next);
            settings = next;
            return { version: next.version, enabled: next.enabled };
        }
    };
}

module.exports = {
    FILE_NAME: FILE_NAME,
    SCHEMA_VERSION: SCHEMA_VERSION,
    defaults: defaults,
    normalize: normalize,
    create: create
};
