'use strict';

// Checks whether catalog GitHub repositories are still publicly accessible and
// reads their current GitHub star count from the repository API. Only an
// explicit HTTP 404 hides a repository; network, timeout, rate-limit and
// server errors are temporary and never change visibility or invent stars.

const AVAILABLE = 'available';
const NOT_FOUND = 'not_found';
const TEMPORARY_ERROR = 'temporary_error';

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 16;
const GITHUB_HOST = 'api.github.com';
const MAX_RESPONSE_CHARS = 131072;

function result(status, extra) {
    return Object.assign({ status: status }, extra || {});
}

function normalizeStars(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

function parseStars(body) {
    try {
        const data = JSON.parse(body);
        return data && typeof data === 'object' ? normalizeStars(data.stargazers_count) : null;
    } catch (_) {
        return null;
    }
}

function parseStarCountFromHtml(html) {
    if (typeof html !== 'string') return null;
    const embedded = /"stargazerCount"\s*:\s*(\d+)/.exec(html);
    if (embedded) return normalizeStars(Number(embedded[1]));
    const labelled = /aria-label="([0-9,]+) users starred this repository"/.exec(html);
    if (labelled) return normalizeStars(Number(labelled[1].replace(/,/g, '')));
    return null;
}

function fetchWebStars(repository, timeoutMs, options) {
    const apiPath = githubApiPath(repository);
    if (!apiPath) return Promise.resolve(null);
    const url = 'https://github.com' + apiPath.slice('/repos'.length);
    let discovery;
    try {
        discovery = require('./discovery');
    } catch (_) {
        return Promise.resolve(null);
    }
    return Promise.resolve(discovery.defaultFetchText(url, {
        timeoutMs: timeoutMs,
        lookup: options.lookup,
        https: options.https
    })).then(html => parseStarCountFromHtml(html), () => null);
}

function classifyStatus(status, stars) {
    if (status === 200) return result(AVAILABLE, { httpStatus: 200, stars: normalizeStars(stars) });
    if (status === 404) return result(NOT_FOUND, { httpStatus: 404 });
    if (status === 403 || status === 429) return result(TEMPORARY_ERROR, { httpStatus: status, code: 'rate_limit' });
    if (typeof status === 'number' && status >= 500) return result(TEMPORARY_ERROR, { httpStatus: status, code: 'server_error' });
    return result(TEMPORARY_ERROR, { httpStatus: typeof status === 'number' ? status : null, code: 'unexpected_status' });
}

function githubApiPath(repository) {
    const parts = String(repository || '').split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    return '/repos/' + encodeURIComponent(parts[0]) + '/' + encodeURIComponent(parts[1]);
}

function uplinkLookup(dataDir) {
    const fs = require('fs');
    const path = require('path');
    const dns = require('dns');
    const net = require('net');
    return (hostname, options, callback) => {
        let lease = null;
        const dir = dataDir ? String(dataDir) : '';
        const candidates = [];
        if (dir) candidates.push(path.join(dir, 'uplink.json'));
        candidates.push('/run/mgu-uplink/lease.json');
        for (const file of candidates) {
            try {
                const candidate = JSON.parse(fs.readFileSync(file, 'utf8'));
                if (candidate && Array.isArray(candidate.dns)) {
                    lease = candidate;
                    break;
                }
            } catch (_) { /* try the next lease location */ }
        }
        const servers = lease ? lease.dns.filter(ip => net.isIP(ip)) : [];
        if (!servers.length) return dns.lookup(hostname, options, callback);
        const resolver = new dns.Resolver();
        resolver.setServers(servers);
        const timer = setTimeout(() => resolver.cancel(), 6000);
        resolver.resolve4(hostname, (error, addresses) => {
            clearTimeout(timer);
            if (error) return callback(error);
            if (!addresses || !addresses.length) return callback(new Error('No address from the MGU uplink.'));
            if (options && options.all) return callback(null, addresses.map(address => ({ address: address, family: 4 })));
            callback(null, addresses[0], 4);
        });
    };
}

function defaultRequest(repository, timeoutMs, options) {
    const opts = options || {};
    const https = opts.https || require('https');
    const path = githubApiPath(repository);
    if (!path) return Promise.reject(new Error('invalid GitHub repository: ' + String(repository)));
    const requestOptions = {
        hostname: GITHUB_HOST,
        port: 443,
        path: path,
        method: 'GET',
        agent: false,
        headers: {
            'User-Agent': 'BMRMODZ-RepoExplorer/0.3.0',
            'Accept': 'application/vnd.github+json'
        }
    };
    if (typeof opts.lookup === 'function') requestOptions.lookup = opts.lookup;
    const cache = opts.cache && typeof opts.cache.get === 'function' ? opts.cache : null;
    const cacheKey = 'https://' + GITHUB_HOST + path;
    const cached = cache ? cache.get(cacheKey) : null;
    if (cached && cached.etag) requestOptions.headers['If-None-Match'] = cached.etag;
    return new Promise((resolve, reject) => {
        let settled = false;
        const finish = (error, value) => {
            if (settled) return;
            settled = true;
            if (error) reject(error);
            else resolve(value);
        };
        let req;
        try {
            req = https.request(requestOptions, response => {
                const status = response && response.statusCode;
                if (status === 304 && cached && typeof cached.body === 'string') {
                    finish(null, { status: 200, stars: parseStars(cached.body) });
                    return;
                }
                if (status === 403 || status === 429) {
                    // GitHub REST API rate limit: read the live repository page
                    // as a fallback instead of showing no stars or stale data.
                    if (response && typeof response.resume === 'function') response.resume();
                    fetchWebStars(repository, timeoutMs, opts).then(stars => {
                        if (stars !== null) finish(null, { status: 200, stars: stars });
                        else finish(null, { status: status, stars: null });
                    }, () => finish(null, { status: status, stars: null }));
                    return;
                }
                if (!response || typeof response.on !== 'function' || status !== 200) {
                    if (status === 404 && cache && typeof cache.remove === 'function') cache.remove(cacheKey);
                    if (response && typeof response.resume === 'function') response.resume();
                    finish(null, { status: status, stars: null });
                    return;
                }
                let body = '';
                let truncated = false;
                if (typeof response.setEncoding === 'function') response.setEncoding('utf8');
                response.on('data', chunk => {
                    if (truncated) return;
                    body += String(chunk);
                    if (body.length > MAX_RESPONSE_CHARS) {
                        truncated = true;
                        body = '';
                    }
                });
                response.on('end', () => {
                    const etag = response.headers && typeof response.headers.etag === 'string' ? response.headers.etag : '';
                    if (!truncated && etag && cache && typeof cache.set === 'function') cache.set(cacheKey, etag, body);
                    finish(null, { status: status, stars: truncated ? null : parseStars(body) });
                });
                response.on('error', error => finish(error));
                response.on('aborted', () => finish(new Error('GitHub response aborted')));
            });
        } catch (error) {
            finish(error);
            return;
        }
        req.on('error', error => finish(error));
        if (typeof req.setTimeout === 'function') {
            req.setTimeout(timeoutMs, () => {
                const error = new Error('GitHub request timed out');
                error.code = 'ETIMEDOUT';
                finish(error);
                try { req.destroy(); } catch (_) { /* ignored */ }
            });
        }
        req.end();
    });
}

function withDeadline(promise, timeoutMs) {
    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            const error = new Error('GitHub request timed out');
            error.code = 'ETIMEDOUT';
            reject(error);
        }, timeoutMs);
        Promise.resolve(promise).then(value => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(value);
        }, error => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
    });
}

async function checkGithubRepository(repository, options) {
    const opts = options || {};
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const request = typeof opts.request === 'function'
        ? opts.request
        : (repositoryName, timeout) => defaultRequest(repositoryName, timeout, opts);
    let response;
    try {
        response = await withDeadline(Promise.resolve().then(() => request(repository, timeoutMs)), timeoutMs);
    } catch (error) {
        const timedOut = !!(error && error.code === 'ETIMEDOUT');
        return result(TEMPORARY_ERROR, {
            code: timedOut ? 'timeout' : 'network',
            error: String(error && error.message || error)
        });
    }
    if (response && typeof response === 'object') {
        return classifyStatus(response.status, response.stars);
    }
    return classifyStatus(response);
}

async function checkRepositories(repositories, options) {
    const opts = options || {};
    const requestedConcurrency = Number.isFinite(opts.concurrency) && opts.concurrency > 0
        ? Math.floor(opts.concurrency) : DEFAULT_CONCURRENCY;
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, requestedConcurrency));
    const results = {};
    const byKey = new Map();
    const bySource = new Map();
    const jobs = [];

    (Array.isArray(repositories) ? repositories : []).forEach(repository => {
        if (!repository || typeof repository.key !== 'string' || !repository.key) return;
        if (byKey.has(repository.key)) return;
        byKey.set(repository.key, repository);
        if (repository.type !== 'github' || typeof repository.repo !== 'string' || !repository.repo.trim()) {
            const skipped = result(AVAILABLE, { skipped: true, stars: null });
            results[repository.key] = skipped;
            return;
        }
        const sourceKey = repository.repo.trim().toLowerCase();
        let job = bySource.get(sourceKey);
        if (!job) {
            job = { repository: repository.repo.trim(), keys: [], result: null };
            bySource.set(sourceKey, job);
            jobs.push(job);
        }
        job.keys.push(repository.key);
    });

    let cursor = 0;
    async function worker() {
        while (true) {
            const job = jobs[cursor++];
            if (!job) return;
            let outcome;
            try {
                outcome = await checkGithubRepository(job.repository, {
                    request: opts.request,
                    timeoutMs: opts.timeoutMs,
                    https: opts.https,
                    lookup: opts.lookup
                });
            } catch (error) {
                outcome = result(TEMPORARY_ERROR, {
                    code: 'unexpected',
                    error: String(error && error.message || error)
                });
            }
            job.result = outcome;
            job.keys.forEach(key => {
                results[key] = outcome;
                if (typeof opts.onResult === 'function') {
                    try { opts.onResult(byKey.get(key), outcome, key); } catch (_) { /* ignored */ }
                }
            });
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(concurrency, jobs.length); i++) workers.push(worker());
    await Promise.all(workers);
    return results;
}

function applyVisibilityResult(visibility, key, outcome) {
    const next = Object.assign({}, visibility || {});
    if (!key || !outcome) return next;
    if (outcome.status === NOT_FOUND) next[key] = false;
    else if (outcome.status === AVAILABLE) next[key] = true;
    // TEMPORARY_ERROR and skipped results keep the previous visibility state.
    return next;
}

function filterVisibleRepositories(repositories, visibility) {
    if (!Array.isArray(repositories)) return [];
    const state = visibility || {};
    return repositories.filter(repository => !repository || state[repository.key] !== false);
}

module.exports = {
    AVAILABLE,
    NOT_FOUND,
    TEMPORARY_ERROR,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
    GITHUB_HOST,
    classifyStatus,
    normalizeStars,
    parseStars,
    parseStarCountFromHtml,
    githubApiPath,
    uplinkLookup,
    defaultRequest,
    checkGithubRepository,
    checkRepositories,
    applyVisibilityResult,
    filterVisibleRepositories
};
