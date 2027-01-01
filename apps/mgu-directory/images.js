'use strict';

// Small cached PNG run loader for the offline catalog UI.
// Missing or undecodable assets return null instead of breaking rendering;
// dependencies are injected so tests can cover these paths without the kit.

const fs = require('fs');
const path = require('path');

function create(options) {
    const opts = options || {};
    const baseDir = opts.baseDir || __dirname;
    const decode = opts.decode;
    const rasterRuns = opts.rasterRuns;
    const existsSync = opts.existsSync || fs.existsSync;
    const joinPath = opts.join || path.join;
    const cache = new Map();

    function runs(file, width, height) {
        const key = String(file) + '|' + width + 'x' + height;
        if (cache.has(key)) return cache.get(key);
        let result = null;
        try {
            if (typeof file === 'string' && file && typeof decode === 'function' && typeof rasterRuns === 'function') {
                const full = joinPath(baseDir, file);
                if (existsSync(full)) {
                    const list = rasterRuns(decode(full, width, height));
                    if (Array.isArray(list) && list.length > 0) result = list;
                }
            }
        } catch (error) {
            result = null;
        }
        cache.set(key, result);
        return result;
    }

    return { runs: runs };
}

module.exports = { create: create };
