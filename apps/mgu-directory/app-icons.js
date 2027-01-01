'use strict';

// UI-level application icon resolver for Repo Explorer.
//
// The original catalog stored a local `icon` file (catalog-icon-*.png) for each
// application; after applications moved to runtime discovery those fields are
// gone. This module resolves the same bundled icons for the original BMRMODZ
// applications and downloads real application icons from their GitHub
// repositories for discovered applications, caching them in the app data
// directory. Missing/unavailable icons fall back to the existing no-icon layout.

const fs = require('fs');
const path = require('path');
const urlModule = require('url');
const httpsModule = require('https');
const imagesModule = require('./images');
const discovery = require('./discovery');

const USER_AGENT = 'BMRMODZ-RepoExplorer/0.3.0';
const DEFAULT_TIMEOUT_MS = 6000;
const MAX_ICON_BYTES = 524288;
const MAX_REDIRECTS = 4;
const MAX_RELEASE_TAGS = 8;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

// Original bundled catalog icon files (BMRMODZ apps).
const LEGACY_BUNDLED_ICONS = Object.freeze({
    'app-update-manager': 'catalog-icon-app-update-manager.png',
    'spritmonitor': 'catalog-icon-spritmonitor.png',
    'climate-comfort': 'catalog-icon-climate-comfort.png',
    'data-native-provider': 'catalog-icon-data-provider.png',
    'dpf': 'catalog-icon-dpf-status.png',
    'osa': 'catalog-icon-oil-service-assistant.png'
});

function parseRepository(value) {
    const parts = typeof value === 'string' ? value.trim().split('/') : [];
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    return { owner: parts[0], name: parts[1] };
}

function branchFor(repository) {
    if (repository && typeof repository.channel === 'string' && repository.channel.indexOf('branch:') === 0) {
        const branch = repository.channel.slice('branch:'.length).trim();
        if (branch) return branch;
    }
    return 'main';
}

function encodePath(value) {
    return String(value).split('/').map(encodeURIComponent).join('/');
}

function rawUrl(repository, branch, filePath) {
    const repo = parseRepository(repository);
    if (!repo || !branch || !filePath) return null;
    return 'https://raw.githubusercontent.com/' + encodeURIComponent(repo.owner) + '/' +
        encodeURIComponent(repo.name) + '/' + encodePath(branch) + '/' + encodePath(filePath);
}

function safeName(value) {
    return String(value || 'icon').replace(/[^A-Za-z0-9._-]/g, '_');
}

function isPngBuffer(buffer) {
    return Buffer.isBuffer(buffer) && buffer.length >= PNG_SIGNATURE.length &&
        buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
}

function candidateIconPaths(app) {
    const id = app && typeof app.packageId === 'string' && app.packageId.trim() ? app.packageId.trim() : '';
    if (!id) return [];
    const bases = ['apps', 'app'];
    const paths = [];
    bases.forEach(base => paths.push(base + '/' + id + '/icon.png'));
    bases.forEach(base => paths.push(base + '/' + id + '/package/rhmiData/variantGroups/Common/images/' + id + '_icon.png'));
    if (typeof app.version === 'string' && app.version.trim()) {
        const version = app.version.trim();
        bases.forEach(base => paths.push(
            base + '/' + id + '/' + id + '@' + version + '/rhmiData/variantGroups/Common/images/' + id + '_icon.png'));
    }
    return paths;
}

function isRedirectStatus(status) {
    return REDIRECT_STATUSES.indexOf(status) >= 0;
}

function defaultFetchBinary(iconUrl, options) {
    const opts = options || {};
    const https = opts.https || httpsModule;
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const maxRedirects = Number.isInteger(opts.maxRedirects) && opts.maxRedirects >= 0 ? opts.maxRedirects : MAX_REDIRECTS;
    const visited = new Set();

    function fetchOnce(targetUrl, redirectsLeft) {
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            const finish = (error, value) => {
                if (settled) return;
                settled = true;
                if (timer !== null) clearTimeout(timer);
                if (error) reject(error);
                else resolve(value);
            };
            let parsed;
            try {
                parsed = urlModule.parse(targetUrl);
            } catch (error) {
                finish(error);
                return;
            }
            if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname || !parsed.path) {
                finish(new Error('invalid icon URL'));
                return;
            }
            const requestOptions = {
                hostname: parsed.hostname,
                port: parsed.port || 443,
                path: parsed.path,
                method: 'GET',
                agent: false,
                headers: {
                    'User-Agent': opts.userAgent || USER_AGENT,
                    'Accept': 'image/png,image/*,*/*'
                }
            };
            if (typeof opts.lookup === 'function') requestOptions.lookup = opts.lookup;
            let req;
            try {
                req = https.request(requestOptions, response => {
                    const status = response && response.statusCode;
                    const headers = response && response.headers;
                    if (isRedirectStatus(status) && headers && typeof headers.location === 'string' && headers.location) {
                        if (typeof response.resume === 'function') response.resume();
                        if (redirectsLeft <= 0) {
                            const error = new Error('icon redirect limit reached');
                            error.status = status;
                            finish(error);
                            return;
                        }
                        let nextUrl;
                        try {
                            nextUrl = urlModule.resolve(targetUrl, headers.location);
                        } catch (error) {
                            finish(error);
                            return;
                        }
                        let nextParsed;
                        try {
                            nextParsed = urlModule.parse(nextUrl);
                        } catch (error) {
                            finish(error);
                            return;
                        }
                        if (!nextParsed || nextParsed.protocol !== 'https:' || !nextParsed.hostname) {
                            const error = new Error('icon redirect must stay on HTTPS');
                            error.status = status;
                            finish(error);
                            return;
                        }
                        if (visited.has(nextUrl)) {
                            finish(new Error('icon redirect loop'));
                            return;
                        }
                        visited.add(nextUrl);
                        fetchOnce(nextUrl, redirectsLeft - 1).then(
                            value => finish(null, value),
                            error => finish(error)
                        );
                        return;
                    }
                    if (typeof status !== 'number' || status < 200 || status >= 300) {
                        if (response && typeof response.resume === 'function') response.resume();
                        const error = new Error('icon request failed (HTTP ' + status + ')');
                        error.status = status;
                        finish(error);
                        return;
                    }
                    const chunks = [];
                    let size = 0;
                    response.on('data', chunk => {
                        if (settled) return;
                        const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                        size += part.length;
                        if (size > MAX_ICON_BYTES) {
                            const error = new Error('icon is too large');
                            error.code = 'too_large';
                            finish(error);
                            try { if (typeof response.destroy === 'function') response.destroy(); } catch (_) { /* ignored */ }
                            return;
                        }
                        chunks.push(part);
                    });
                    response.on('end', () => finish(null, Buffer.concat(chunks)));
                    response.on('error', error => finish(error));
                    response.on('aborted', () => finish(new Error('icon response aborted')));
                });
            } catch (error) {
                finish(error);
                return;
            }
            req.on('error', error => finish(error));
            if (typeof req.setTimeout === 'function') {
                req.setTimeout(timeoutMs, () => {
                    const error = new Error('icon request timed out');
                    error.code = 'ETIMEDOUT';
                    finish(error);
                    try { req.destroy(); } catch (_) { /* ignored */ }
                });
            }
            timer = setTimeout(() => {
                const error = new Error('icon request timed out');
                error.code = 'ETIMEDOUT';
                finish(error);
                try { req.destroy(); } catch (_) { /* ignored */ }
            }, timeoutMs);
            req.end();
        });
    }

    visited.add(iconUrl);
    return fetchOnce(iconUrl, maxRedirects);
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isReleaseAssetUrl(value, repo) {
    if (typeof value !== 'string' || !repo) return false;
    let parsed;
    try {
        parsed = urlModule.parse(value);
    } catch (_) {
        return false;
    }
    if (!parsed || parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return false;
    const expected = '/' + repo.owner + '/' + repo.name + '/releases/download/';
    return typeof parsed.pathname === 'string' &&
        parsed.pathname.toLowerCase().indexOf(expected.toLowerCase()) === 0;
}

function extractReleaseTags(html, repo) {
    if (typeof html !== 'string' || !repo) return [];
    const prefix = '/' + escapeRegExp(repo.owner) + '/' + escapeRegExp(repo.name) + '/releases/';
    const re = new RegExp(prefix + '(?:tag|expanded_assets)/([^"\'?#<>\\s]+)', 'gi');
    const tags = [];
    let match;
    while ((match = re.exec(html)) !== null) {
        let tag;
        try {
            tag = decodeURIComponent(match[1]);
        } catch (_) {
            continue;
        }
        if (tag && tags.indexOf(tag) < 0) tags.push(tag);
        if (tags.length >= MAX_RELEASE_TAGS) break;
    }
    return tags;
}

function extractReleaseAssetUrls(html, repo, assetName) {
    if (typeof html !== 'string' || !repo || !assetName) return [];
    const prefix = '/' + escapeRegExp(repo.owner) + '/' + escapeRegExp(repo.name) + '/releases/download/';
    const re = new RegExp(prefix + '([^"\'?#<>\\s]+)', 'gi');
    const urls = [];
    let match;
    while ((match = re.exec(html)) !== null) {
        const rest = match[1];
        const slash = rest.indexOf('/');
        if (slash <= 0 || slash >= rest.length - 1) continue;
        let decoded;
        try {
            decoded = decodeURIComponent(rest.slice(slash + 1));
        } catch (_) {
            continue;
        }
        if (decoded !== assetName) continue;
        const url = 'https://github.com/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name) +
            '/releases/download/' + rest.slice(0, slash) + '/' + encodeURIComponent(assetName);
        if (isReleaseAssetUrl(url, repo) && urls.indexOf(url) < 0) urls.push(url);
    }
    return urls;
}

async function releaseIconUrls(repository, app, context) {
    if (!repository || repository.type !== 'github') return [];
    const repo = parseRepository(repository.repo);
    if (!repo || !app || typeof app.packageId !== 'string' || !app.packageId) return [];
    const assetName = app.packageId + '.png';
    const base = 'https://github.com/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name);
    const urls = [];
    function add(url) {
        if (isReleaseAssetUrl(url, repo) && urls.indexOf(url) < 0) urls.push(url);
    }

    const apiUrl = 'https://api.github.com/repos/' + encodeURIComponent(repo.owner) + '/' +
        encodeURIComponent(repo.name) + '/releases?per_page=20';
    try {
        const text = await context.fetchText(apiUrl, {
            timeoutMs: context.timeoutMs,
            lookup: context.lookup,
            cache: context.cache
        });
        const releases = JSON.parse(String(text));
        if (Array.isArray(releases)) {
            releases.forEach(release => {
                if (!release || typeof release !== 'object' || !Array.isArray(release.assets)) return;
                release.assets.forEach(asset => {
                    if (!asset || asset.name !== assetName) return;
                    add(asset.browser_download_url);
                });
            });
        }
    } catch (_) { /* rate limit or API unavailable: try the releases page below */ }
    if (urls.length > 0) return urls;

    try {
        const html = await context.fetchText(base + '/releases', {
            timeoutMs: context.timeoutMs,
            lookup: context.lookup,
            cache: null
        });
        const tags = extractReleaseTags(html, repo);
        for (const tag of tags) {
            try {
                const assetsHtml = await context.fetchText(base + '/releases/expanded_assets/' + encodeURIComponent(tag), {
                    timeoutMs: context.timeoutMs,
                    lookup: context.lookup,
                    cache: null
                });
                extractReleaseAssetUrls(assetsHtml, repo, assetName).forEach(add);
                if (urls.length > 0) break;
            } catch (_) { /* try the next release */ }
        }
    } catch (_) { /* no release asset icon */ }
    return urls;
}

function readCachedIcon(file) {
    try {
        if (!fs.existsSync(file)) return null;
        const stat = fs.statSync(file);
        if (!stat.isFile() || stat.size < PNG_SIGNATURE.length || stat.size > MAX_ICON_BYTES) return null;
        const buffer = fs.readFileSync(file);
        return isPngBuffer(buffer) ? buffer : null;
    } catch (_) {
        return null;
    }
}

// Node 8.16.2 (MGU) does not support recursive mkdirSync and treats an
// existing directory as EEXIST, so walk the missing parents explicitly and
// accept EEXIST when another concurrent write created the directory first.
function ensureDirectory(dir) {
    if (typeof dir !== 'string' || !dir) return false;
    try {
        if (fs.existsSync(dir)) return fs.statSync(dir).isDirectory();
    } catch (_) {
        return false;
    }
    const parent = path.dirname(dir);
    if (parent && parent !== dir && !ensureDirectory(parent)) return false;
    try {
        fs.mkdirSync(dir);
    } catch (error) {
        if (!error || error.code !== 'EEXIST') return false;
        try { return fs.statSync(dir).isDirectory(); } catch (_) { return false; }
    }
    return true;
}

function writeCachedIcon(file, buffer) {
    let tmp = null;
    try {
        if (!ensureDirectory(path.dirname(file))) return false;
        tmp = file + '.tmp' + process.pid + '-' + Date.now();
        fs.writeFileSync(tmp, buffer, { mode: 0o600 });
        fs.renameSync(tmp, file);
        return true;
    } catch (_) {
        if (tmp) {
            try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
        }
        return false;
    }
}

function create(options) {
    const opts = options || {};
    const baseDir = opts.baseDir || __dirname;
    const cacheDir = typeof opts.cacheDir === 'string' && opts.cacheDir.trim() ? opts.cacheDir : null;
    const pngModule = (typeof opts.decode !== 'function' || typeof opts.rasterRuns !== 'function') ? require('./png') : null;
    const decode = typeof opts.decode === 'function' ? opts.decode : pngModule.decode;
    const rasterRuns = typeof opts.rasterRuns === 'function' ? opts.rasterRuns : pngModule.rasterRuns;
    const bundledImages = imagesModule.create({ decode: decode, rasterRuns: rasterRuns, baseDir: baseDir });
    const cacheImages = cacheDir
        ? imagesModule.create({ decode: decode, rasterRuns: rasterRuns, baseDir: cacheDir })
        : null;
    const fetchBinary = typeof opts.fetchBinary === 'function' ? opts.fetchBinary : defaultFetchBinary;
    const fetchText = typeof opts.fetchText === 'function'
        ? opts.fetchText
        : (url, requestOptions) => discovery.defaultFetchText(url, requestOptions);
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const lookup = typeof opts.lookup === 'function' ? opts.lookup : undefined;
    const states = new Map();
    const flights = new Map();

    function bundledFile(repository, app) {
        if (!repository || repository.key !== 'bmrmodz-dev') return '';
        const id = app && (app.packageId || app.key);
        return id && LEGACY_BUNDLED_ICONS[id] ? LEGACY_BUNDLED_ICONS[id] : '';
    }

    function cachedFile(repository, app) {
        if (!cacheDir || !repository || typeof repository.key !== 'string') return null;
        const fileName = safeName(repository.key) + '__' + safeName(app.key) + '.png';
        const full = path.join(cacheDir, fileName);
        return readCachedIcon(full) ? { source: 'cache', file: fileName } : null;
    }

    function resolve(repository, app) {
        if (!app || typeof app.key !== 'string' || !app.key) return Promise.resolve(null);
        if (states.has(app.key)) return Promise.resolve(states.get(app.key));
        if (flights.has(app.key)) return flights.get(app.key);
        const bundled = bundledFile(repository, app);
        if (bundled) {
            const entry = { source: 'bundled', file: bundled };
            states.set(app.key, entry);
            return Promise.resolve(entry);
        }
        const cached = cachedFile(repository, app);
        if (cached) {
            states.set(app.key, cached);
            return Promise.resolve(cached);
        }
        const repo = parseRepository(repository && repository.repo);
        if (!repo || !cacheDir) {
            const entry = { failed: true };
            states.set(app.key, entry);
            return Promise.resolve(entry);
        }
        const branch = branchFor(repository);
        const fileName = safeName(repository.key || 'repo') + '__' + safeName(app.key) + '.png';
        const full = path.join(cacheDir, fileName);
        const downloadWith = async function (urls) {
            for (const iconUrl of urls) {
                try {
                    const data = await fetchBinary(iconUrl, { timeoutMs: timeoutMs, lookup: lookup });
                    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
                    if (!isPngBuffer(buffer) || buffer.length > MAX_ICON_BYTES) continue;
                    if (!writeCachedIcon(full, buffer)) continue;
                    return { source: 'cache', file: fileName };
                } catch (_) { /* try the next real icon location */ }
            }
            return null;
        };
        const promise = (async () => {
            const sourceUrls = candidateIconPaths(app)
                .map(relativePath => rawUrl(repository.repo, branch, relativePath))
                .filter(Boolean);
            let entry = await downloadWith(sourceUrls);
            if (!entry) {
                const releaseUrls = await releaseIconUrls(repository, app, {
                    fetchText: fetchText,
                    timeoutMs: timeoutMs,
                    lookup: lookup,
                    cache: opts.cache || null
                });
                entry = await downloadWith(releaseUrls);
            }
            const result = entry || { failed: true };
            states.set(app.key, result);
            return result;
        })();
        flights.set(app.key, promise);
        promise.then(() => flights.delete(app.key), () => flights.delete(app.key));
        return promise;
    }

    function preload(repository, applications) {
        const list = Array.isArray(applications) ? applications : [];
        return Promise.all(list.map(app => resolve(repository, app))).catch(() => []);
    }

    function runs(appKey, width, height) {
        const entry = states.get(appKey);
        if (!entry || entry.failed) return null;
        if (entry.source === 'bundled') return bundledImages.runs(entry.file, width, height);
        if (entry.source === 'cache' && cacheImages) return cacheImages.runs(entry.file, width, height);
        return null;
    }

    return {
        preload: preload,
        resolve: resolve,
        runs: runs,
        candidateIconPaths: candidateIconPaths
    };
}

module.exports = {
    create: create,
    candidateIconPaths: candidateIconPaths,
    defaultFetchBinary: defaultFetchBinary,
    isPngBuffer: isPngBuffer,
    extractReleaseTags: extractReleaseTags,
    extractReleaseAssetUrls: extractReleaseAssetUrls,
    LEGACY_BUNDLED_ICONS: LEGACY_BUNDLED_ICONS
};
