'use strict';

// Persistent local cache of the external repository catalog manifest.
//
// The cache is best-effort: a missing, unreadable, corrupted or invalid cache
// file is treated as "no cache" and never breaks startup or rendering. Writes
// are atomic (temporary file in the same directory, fsync, rename) with mode
// 0600, so an interrupted write never replaces the previous valid catalog, and
// a catalog that fails validation is never written at all.

const fs = require('fs');
const path = require('path');
const catalogModule = require('./catalog');

const FILE_NAME = 'catalog-cache.json';
const VERSION = 1;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ETAG_CHARS = 256;
const MAX_SOURCE_URL_CHARS = 512;
const MAX_FETCHED_AT_CHARS = 40;

function create(dataDir, options) {
    const opts = options || {};
    const io = opts.fs || fs;
    const dir = typeof dataDir === 'string' && dataDir.trim() ? dataDir : null;
    const file = dir ? path.join(dir, FILE_NAME) : null;
    const now = typeof opts.now === 'function' ? opts.now : function () { return new Date().toISOString(); };
    let tempCounter = 0;

    function ensureDir(target) {
        if (io.existsSync(target)) return;
        const parent = path.dirname(target);
        if (parent && parent !== target) ensureDir(parent);
        try {
            io.mkdirSync(target, 0o700);
        } catch (error) {
            if (error && error.code === 'EEXIST') return;
            throw error;
        }
    }

    function read() {
        if (!file) return null;
        try {
            if (!io.existsSync(file)) return null;
            const stat = io.statSync(file);
            if (!stat || typeof stat.isFile !== 'function' || !stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
            const parsed = JSON.parse(io.readFileSync(file, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
            if (parsed.version !== VERSION) return null;
            const catalog = parsed.catalog;
            if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return null;
            if (catalogModule.validateCatalog(catalog).length > 0) return null;
            return {
                sourceUrl: typeof parsed.sourceUrl === 'string' && parsed.sourceUrl && parsed.sourceUrl.length <= MAX_SOURCE_URL_CHARS
                    ? parsed.sourceUrl : null,
                etag: typeof parsed.etag === 'string' && parsed.etag && parsed.etag.length <= MAX_ETAG_CHARS
                    ? parsed.etag : null,
                fetchedAt: typeof parsed.fetchedAt === 'string' && parsed.fetchedAt && parsed.fetchedAt.length <= MAX_FETCHED_AT_CHARS
                    ? parsed.fetchedAt : null,
                catalog: catalog
            };
        } catch (_) {
            return null;
        }
    }

    function write(entry) {
        if (!file || !dir || !entry || typeof entry !== 'object') return false;
        const catalog = entry.catalog;
        if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) return false;
        if (catalogModule.validateCatalog(catalog).length > 0) return false;
        const payload = {
            version: VERSION,
            sourceUrl: typeof entry.sourceUrl === 'string' && entry.sourceUrl
                ? entry.sourceUrl.slice(0, MAX_SOURCE_URL_CHARS) : null,
            etag: typeof entry.etag === 'string' && entry.etag ? entry.etag.slice(0, MAX_ETAG_CHARS) : null,
            fetchedAt: typeof entry.fetchedAt === 'string' && entry.fetchedAt
                ? entry.fetchedAt.slice(0, MAX_FETCHED_AT_CHARS) : now(),
            catalog: catalog
        };
        let data;
        try {
            data = JSON.stringify(payload);
        } catch (_) {
            return false;
        }
        if (typeof data !== 'string' || Buffer.byteLength(data, 'utf8') > MAX_FILE_BYTES) return false;
        let tmp = null;
        let fd;
        try {
            ensureDir(dir);
            tempCounter++;
            tmp = file + '.tmp' + process.pid + '-' + Date.now() + '-' + tempCounter;
            fd = io.openSync(tmp, 'wx', 0o600);
            io.writeFileSync(fd, data);
            if (typeof io.fsyncSync === 'function') io.fsyncSync(fd);
            io.closeSync(fd);
            fd = undefined;
            io.renameSync(tmp, file);
            tmp = null;
            return true;
        } catch (_) {
            if (fd !== undefined) {
                try { io.closeSync(fd); } catch (__) { /* ignored */ }
            }
            if (tmp) {
                try { io.unlinkSync(tmp); } catch (__) { /* ignored */ }
            }
            return false;
        }
    }

    return { read: read, write: write };
}

module.exports = {
    create: create,
    FILE_NAME: FILE_NAME,
    VERSION: VERSION,
    MAX_FILE_BYTES: MAX_FILE_BYTES,
    MAX_ETAG_CHARS: MAX_ETAG_CHARS
};
