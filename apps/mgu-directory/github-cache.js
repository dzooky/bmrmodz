'use strict';

// Small persistent ETag cache for GitHub REST API responses. Conditional
// requests (If-None-Match) let a later refresh confirm that unchanged data is
// still current without spending the unauthenticated API quota; changed data
// still returns a fresh 200 body. Cache entries are never used on 403/network
// failures, so stale values are not presented as current.

const fs = require('fs');
const path = require('path');

const FILE_NAME = 'github-cache.json';
const MAX_ENTRIES = 64;
const MAX_BODY_CHARS = 262144;

function create(dataDir) {
    const dir = typeof dataDir === 'string' && dataDir.trim() ? dataDir : null;
    const file = dir ? path.join(dir, FILE_NAME) : null;
    let entries = {};

    function load() {
        if (!file) return;
        try {
            if (!fs.existsSync(file)) return;
            const stat = fs.statSync(file);
            if (!stat.isFile() || stat.size > 1024 * 1024) return;
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            if (!parsed || parsed.version !== 1 || !parsed.entries || typeof parsed.entries !== 'object' || Array.isArray(parsed.entries)) {
                return;
            }
            const next = {};
            Object.keys(parsed.entries).slice(0, MAX_ENTRIES).forEach(key => {
                const entry = parsed.entries[key];
                if (!entry || typeof entry !== 'object') return;
                if (typeof entry.etag !== 'string' || !entry.etag || typeof entry.body !== 'string') return;
                if (entry.body.length > MAX_BODY_CHARS) return;
                next[key] = { etag: entry.etag.slice(0, 256), body: entry.body };
            });
            entries = next;
        } catch (_) {
            entries = {};
        }
    }

    function save() {
        if (!file) return;
        try {
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            const tmp = file + '.tmp' + process.pid + '-' + Date.now();
            const data = JSON.stringify({ version: 1, entries: entries });
            fs.writeFileSync(tmp, data, { mode: 0o600 });
            fs.renameSync(tmp, file);
        } catch (_) {
            // A cache write failure must never affect the catalog.
        }
    }

    function trim() {
        const keys = Object.keys(entries);
        if (keys.length <= MAX_ENTRIES) return;
        keys.slice(0, keys.length - MAX_ENTRIES).forEach(key => { delete entries[key]; });
    }

    load();

    return {
        get: function (url) {
            if (typeof url !== 'string' || !Object.prototype.hasOwnProperty.call(entries, url)) return null;
            return entries[url];
        },
        set: function (url, etag, body) {
            if (typeof url !== 'string' || !url || typeof etag !== 'string' || !etag) return;
            if (typeof body !== 'string' || body.length > MAX_BODY_CHARS) return;
            entries[url] = { etag: etag.slice(0, 256), body: body };
            trim();
            save();
        },
        remove: function (url) {
            if (typeof url !== 'string' || !Object.prototype.hasOwnProperty.call(entries, url)) return;
            delete entries[url];
            save();
        }
    };
}

module.exports = { create: create, FILE_NAME: FILE_NAME, MAX_ENTRIES: MAX_ENTRIES, MAX_BODY_CHARS: MAX_BODY_CHARS };
