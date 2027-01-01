'use strict';

// External repository catalog synchronization for Repo Explorer.
//
// The external manifest is a GitHub Release asset of dzooky/bmrmodz with
// the stable tag `catalog`. Only the repository list (repositories[]) is taken
// from it; applications are still discovered at runtime from each repository.
// All data is validated with the same catalog schema as the bundled fallback
// before it is used or cached. HTTPS only, restricted redirect hosts, bounded
// response size and timeout; a failed check never replaces the current catalog
// or the cached one.

const urlModule = require('url');
const catalogModule = require('./catalog');

const CATALOG_URL = 'https://github.com/dzooky/bmrmodz/releases/download/catalog/catalog.json';
const CATALOG_HOST = 'github.com';
// GitHub release asset downloads redirect to GitHub-owned asset hosts only.
const ALLOWED_REDIRECT_HOSTS = [
    'github.com',
    'objects.githubusercontent.com',
    'release-assets.githubusercontent.com',
    'github-releases.githubusercontent.com'
];
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 4;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const TARGET_MANIFEST_BYTES = 256 * 1024;
const MAX_ETAG_CHARS = 256;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const USER_AGENT = 'BMRMODZ-RepoExplorer/0.3.0';

function errorResult(code, error, httpStatus) {
    return {
        status: 'error',
        code: code,
        httpStatus: typeof httpStatus === 'number' ? httpStatus : null,
        error: String(error && error.message || error || '')
    };
}

function parseHttpsUrl(value) {
    if (typeof value !== 'string' || !value) return null;
    let parsed;
    try {
        parsed = urlModule.parse(value);
    } catch (_) {
        return null;
    }
    if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname || !parsed.path) return null;
    if (parsed.auth) return null;
    return parsed;
}

function isAllowedCatalogUrl(value) {
    const parsed = parseHttpsUrl(value);
    if (!parsed) return false;
    return parsed.hostname.toLowerCase() === CATALOG_HOST;
}

function isAllowedRedirectUrl(value) {
    const parsed = parseHttpsUrl(value);
    if (!parsed) return false;
    return ALLOWED_REDIRECT_HOSTS.indexOf(parsed.hostname.toLowerCase()) >= 0;
}

function fetchCatalog(url, options) {
    const opts = options || {};
    const httpsModule = opts.https || require('https');
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const maxRedirects = Number.isInteger(opts.maxRedirects) && opts.maxRedirects >= 0 ? opts.maxRedirects : MAX_REDIRECTS;
    const maxBytes = Number.isFinite(opts.maxBytes) && opts.maxBytes > 0 ? opts.maxBytes : MAX_MANIFEST_BYTES;
    const userAgent = typeof opts.userAgent === 'string' && opts.userAgent ? opts.userAgent : USER_AGENT;
    const etag = typeof opts.etag === 'string' && opts.etag && opts.etag.length <= MAX_ETAG_CHARS ? opts.etag : null;

    const initial = parseHttpsUrl(url);
    if (!initial) return Promise.resolve(errorResult('invalid_url'));
    if (!isAllowedCatalogUrl(url)) return Promise.resolve(errorResult('blocked_host'));
    const seen = new Set([url]);

    function fetchOnce(targetUrl, targetParsed, redirectsLeft) {
        return new Promise(resolve => {
            let settled = false;
            let timer = null;
            let req = null;
            const finish = value => {
                if (settled) return;
                settled = true;
                if (timer !== null) clearTimeout(timer);
                resolve(value);
            };
            const requestOptions = {
                hostname: targetParsed.hostname,
                port: targetParsed.port || 443,
                path: targetParsed.path,
                method: 'GET',
                agent: false,
                headers: {
                    'User-Agent': userAgent,
                    'Accept': 'application/json, */*'
                }
            };
            if (etag) requestOptions.headers['If-None-Match'] = etag;
            if (typeof opts.lookup === 'function') requestOptions.lookup = opts.lookup;
            try {
                req = httpsModule.request(requestOptions, response => {
                    const status = response && response.statusCode;
                    const headers = response && response.headers ? response.headers : {};
                    if (REDIRECT_STATUSES.indexOf(status) >= 0) {
                        if (typeof response.resume === 'function') response.resume();
                        const location = typeof headers.location === 'string' ? headers.location : '';
                        if (!location || redirectsLeft <= 0) {
                            finish(errorResult('redirect_limit', null, status));
                            return;
                        }
                        let nextUrl;
                        try {
                            nextUrl = urlModule.resolve(targetUrl, location);
                        } catch (error) {
                            finish(errorResult('invalid_redirect', error, status));
                            return;
                        }
                        if (!isAllowedRedirectUrl(nextUrl)) {
                            finish(errorResult('unsafe_redirect', null, status));
                            return;
                        }
                        if (seen.has(nextUrl)) {
                            finish(errorResult('redirect_loop', null, status));
                            return;
                        }
                        seen.add(nextUrl);
                        if (timer !== null) {
                            clearTimeout(timer);
                            timer = null;
                        }
                        const nextParsed = parseHttpsUrl(nextUrl);
                        fetchOnce(nextUrl, nextParsed, redirectsLeft - 1).then(finish);
                        return;
                    }
                    if (status === 304) {
                        if (typeof response.resume === 'function') response.resume();
                        finish({ status: 'not_modified', httpStatus: 304 });
                        return;
                    }
                    if (status !== 200) {
                        if (typeof response.resume === 'function') response.resume();
                        const code = status === 404 ? 'not_found'
                            : (status === 403 || status === 429 ? 'rate_limited' : 'http_error');
                        finish(errorResult(code, null, status));
                        return;
                    }
                    let body = '';
                    let totalBytes = 0;
                    let overflow = false;
                    if (typeof response.setEncoding === 'function') response.setEncoding('utf8');
                    response.on('data', chunk => {
                        if (overflow) return;
                        const text = String(chunk);
                        totalBytes += Buffer.byteLength(text, 'utf8');
                        if (totalBytes > maxBytes) {
                            overflow = true;
                            body = '';
                            finish(errorResult('too_large', new Error('catalog response is too large'), status));
                            try {
                                if (typeof response.destroy === 'function') response.destroy();
                            } catch (_) { /* ignored */ }
                            return;
                        }
                        body += text;
                    });
                    response.on('end', () => {
                        if (overflow) return;
                        const responseEtag = typeof headers.etag === 'string' && headers.etag &&
                            headers.etag.length <= MAX_ETAG_CHARS ? headers.etag : null;
                        finish({
                            status: 'ok',
                            httpStatus: 200,
                            body: body,
                            etag: responseEtag,
                            bytes: Buffer.byteLength(body, 'utf8')
                        });
                    });
                    response.on('error', error => finish(errorResult('network', error, status)));
                    response.on('aborted', () => finish(errorResult('network', new Error('catalog response aborted'), status)));
                });
            } catch (error) {
                finish(errorResult('network', error));
                return;
            }
            req.on('error', error => finish(errorResult('network', error)));
            if (typeof req.setTimeout === 'function') {
                req.setTimeout(timeoutMs, () => {
                    const error = new Error('GitHub catalog request timed out');
                    error.code = 'ETIMEDOUT';
                    finish(errorResult('timeout', error));
                    try { req.destroy(); } catch (_) { /* ignored */ }
                });
            }
            timer = setTimeout(() => {
                const error = new Error('GitHub catalog request timed out');
                error.code = 'ETIMEDOUT';
                finish(errorResult('timeout', error));
                try { req.destroy(); } catch (_) { /* ignored */ }
            }, timeoutMs);
            try {
                req.end();
            } catch (error) {
                finish(errorResult('network', error));
            }
        });
    }

    return fetchOnce(url, initial, maxRedirects);
}

function parseManifest(text) {
    if (typeof text !== 'string' || !text.trim()) return { ok: false, code: 'invalid_json' };
    if (Buffer.byteLength(text, 'utf8') > MAX_MANIFEST_BYTES) return { ok: false, code: 'too_large' };
    let raw;
    try {
        raw = JSON.parse(text);
    } catch (_) {
        return { ok: false, code: 'invalid_json' };
    }
    let errors;
    try {
        errors = catalogModule.validateCatalog(raw);
    } catch (error) {
        return { ok: false, code: 'invalid_schema', errors: [String(error && error.message || error)] };
    }
    if (errors.length > 0) return { ok: false, code: 'invalid_schema', errors: errors };
    return { ok: true, catalog: raw };
}

// Startup selection: a validated local cache of the external catalog is used
// immediately when present; otherwise the bundled fallback catalog is used.
function startupCatalog(options) {
    const opts = options || {};
    const url = typeof opts.url === 'string' && opts.url ? opts.url : CATALOG_URL;
    let cached = null;
    if (opts.cache && typeof opts.cache.read === 'function') {
        try {
            cached = opts.cache.read();
        } catch (_) {
            cached = null;
        }
    }
    if (cached && cached.catalog && (!cached.sourceUrl || cached.sourceUrl === url)) {
        return { source: 'cache', catalog: cached.catalog, entry: cached };
    }
    return { source: 'bundled', catalog: catalogModule.bundledData(), entry: null };
}

// One external catalog check. Returns without throwing:
//   { status: 'updated', catalog, etag, fetchedAt, stored }
//   { status: 'not_modified', cached, etag }
//   { status: 'invalid', code, errors }
//   { status: 'unavailable', code, httpStatus }
async function syncCatalog(options) {
    const opts = options || {};
    const url = typeof opts.url === 'string' && opts.url ? opts.url : CATALOG_URL;
    const cache = opts.cache && typeof opts.cache.read === 'function' ? opts.cache : null;
    const log = opts.log || { info() {}, warn() {} };
    let cached = null;
    if (cache) {
        try {
            cached = cache.read();
        } catch (_) {
            cached = null;
        }
        if (cached && cached.sourceUrl && cached.sourceUrl !== url) cached = null;
    }
    const etag = cached && cached.etag ? cached.etag : null;
    let response;
    try {
        response = await fetchCatalog(url, {
            etag: etag,
            lookup: opts.lookup,
            https: opts.https,
            timeoutMs: opts.timeoutMs,
            maxRedirects: opts.maxRedirects
        });
    } catch (error) {
        response = errorResult('network', error);
    }
    if (response.status === 'not_modified') {
        return { status: 'not_modified', httpStatus: 304, cached: !!cached, etag: etag };
    }
    if (response.status !== 'ok') {
        return {
            status: 'unavailable',
            code: response.code || 'error',
            httpStatus: response.httpStatus || null
        };
    }
    if (typeof response.bytes === 'number' && response.bytes > TARGET_MANIFEST_BYTES) {
        try {
            log.warn('Repo Explorer catalog: manifest is larger than the 256 KiB target (' + response.bytes + ' bytes)');
        } catch (_) { /* ignored */ }
    }
    const parsed = parseManifest(response.body);
    if (!parsed.ok) {
        return { status: 'invalid', code: parsed.code, errors: parsed.errors || [] };
    }
    const fetchedAt = typeof opts.now === 'function' ? opts.now() : new Date().toISOString();
    let stored = false;
    if (cache && typeof cache.write === 'function') {
        stored = cache.write({
            catalog: parsed.catalog,
            etag: response.etag || null,
            fetchedAt: fetchedAt,
            sourceUrl: url
        });
    }
    return {
        status: 'updated',
        catalog: parsed.catalog,
        etag: response.etag || null,
        fetchedAt: fetchedAt,
        stored: stored
    };
}

module.exports = {
    CATALOG_URL,
    CATALOG_HOST,
    ALLOWED_REDIRECT_HOSTS,
    DEFAULT_TIMEOUT_MS,
    MAX_REDIRECTS,
    MAX_MANIFEST_BYTES,
    TARGET_MANIFEST_BYTES,
    MAX_ETAG_CHARS,
    USER_AGENT,
    isAllowedCatalogUrl,
    isAllowedRedirectUrl,
    fetchCatalog,
    parseManifest,
    startupCatalog,
    syncCatalog
};
