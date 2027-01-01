'use strict';

// Daily Repo Monitor for Repo Explorer.
//
// Reads catalog/catalog.json and catalog/repositories.txt, adds repositories
// that are new in the list (explicit removal is a separate operation), runs
// the Repo Explorer discovery against every catalog repository and stores the
// discovered applications in catalog/catalog.json. Invalid list lines,
// unavailable repositories and discovery failures are reported without
// aborting the remaining repositories.

const fs = require('fs');
const path = require('path');
const https = require('https');
const urlModule = require('url');

const repositoriesModule = require('./repositories');
const catalogValidate = require('./catalog-validate');
const discovery = require('./discovery');

const CATALOG_PATH = path.join(__dirname, 'catalog.json');
const LIST_PATH = path.join(__dirname, 'repositories.txt');
const DISCOVERY_TIMEOUT_MS = 5000;
const DISCOVERY_CONCURRENCY = 2;
const API_TIMEOUT_MS = 8000;
const MAX_API_BODY_CHARS = 262144;
const GITHUB_API_HOST = 'api.github.com';
const USER_AGENT = 'BMRMODZ-RepoMonitor/1.0';
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PACKAGE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function serializeCatalog(catalog) {
    return JSON.stringify(catalog, null, 2) + '\n';
}

function writeFileAtomic(file, text) {
    const tmp = file + '.tmp' + process.pid + '-' + Date.now();
    try {
        fs.writeFileSync(tmp, text);
        fs.renameSync(tmp, file);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch (_) { /* ignored */ }
        throw error;
    }
}

function readCatalogText(file) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (error) {
        throw new Error('catalog file ' + file + ' cannot be read: ' + String(error && error.message || error));
    }
    return text;
}

function parseAndValidateCatalog(text) {
    let catalog;
    try {
        catalog = JSON.parse(text);
    } catch (error) {
        throw new Error('catalog is not valid JSON: ' + String(error && error.message || error));
    }
    const errors = catalogValidate.validateCatalog(catalog);
    if (errors.length > 0) throw new Error('catalog is invalid: ' + errors.join('; '));
    return catalog;
}

function readListText(file, allowMissing) {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch (error) {
        if (allowMissing && error && error.code === 'ENOENT') return '';
        throw new Error('repository list ' + file + ' cannot be read: ' + String(error && error.message || error));
    }
}

// Reads minimal repository metadata from the public GitHub REST API. The
// token is optional; when present it raises the API rate limit for the run.
function defaultFetchRepositoryMetadata(repo, options) {
    const opts = options || {};
    const token = typeof opts.token === 'string' ? opts.token.trim() : '';
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : API_TIMEOUT_MS;
    return new Promise(resolve => {
        let settled = false;
        let request = null;
        const finish = value => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        let parsed;
        try {
            parsed = urlModule.parse('https://' + GITHUB_API_HOST + '/repos/' + repo);
        } catch (_) {
            finish({ ok: false, code: 'invalid_repository' });
            return;
        }
        const headers = {
            'User-Agent': USER_AGENT,
            'Accept': 'application/vnd.github+json'
        };
        if (token) headers.Authorization = 'Bearer ' + token;
        try {
            request = https.request({
                hostname: GITHUB_API_HOST,
                port: 443,
                path: parsed.path,
                method: 'GET',
                agent: false,
                headers: headers
            }, response => {
                const status = response && response.statusCode;
                let body = '';
                if (typeof response.setEncoding === 'function') response.setEncoding('utf8');
                response.on('data', chunk => {
                    if (body.length < MAX_API_BODY_CHARS) body += String(chunk);
                });
                response.on('end', () => {
                    if (status === 200) {
                        let data;
                        try {
                            data = JSON.parse(body);
                        } catch (_) {
                            finish({ ok: false, code: 'invalid_response', status: status });
                            return;
                        }
                        if (!data || typeof data !== 'object' || Array.isArray(data)) {
                            finish({ ok: false, code: 'invalid_response', status: status });
                            return;
                        }
                        finish({
                            ok: true,
                            status: status,
                            metadata: {
                                full_name: typeof data.full_name === 'string' ? data.full_name : null,
                                name: typeof data.name === 'string' ? data.name : null,
                                description: typeof data.description === 'string' ? data.description : '',
                                default_branch: typeof data.default_branch === 'string' ? data.default_branch : null,
                                pushed_at: typeof data.pushed_at === 'string' ? data.pushed_at : null
                            }
                        });
                        return;
                    }
                    if (status === 404) {
                        finish({ ok: false, code: 'not_found', status: status });
                        return;
                    }
                    if (status === 403 || status === 429) {
                        finish({ ok: false, code: 'rate_limited', status: status });
                        return;
                    }
                    finish({ ok: false, code: 'http_error', status: status });
                });
                response.on('error', error => finish({ ok: false, code: 'network', error: String(error && error.message || error) }));
                response.on('aborted', () => finish({ ok: false, code: 'network', error: 'response aborted' }));
            });
        } catch (error) {
            finish({ ok: false, code: 'network', error: String(error && error.message || error) });
            return;
        }
        request.on('error', error => finish({ ok: false, code: 'network', error: String(error && error.message || error) }));
        request.setTimeout(timeoutMs, () => {
            finish({ ok: false, code: 'timeout' });
            try { request.destroy(); } catch (_) { /* ignored */ }
        });
        try {
            request.end();
        } catch (error) {
            finish({ ok: false, code: 'network', error: String(error && error.message || error) });
        }
    });
}

function uniqueApplicationKey(base, usedKeys) {
    let candidate = base;
    let suffix = 2;
    while (usedKeys.has(candidate) || !KEY_RE.test(candidate)) {
        const tag = '-' + suffix;
        candidate = base.slice(0, 64 - tag.length).replace(/-+$/g, '') + tag;
        suffix++;
    }
    return candidate;
}

// Converts one discovered application into the strict catalog application
// schema. Invalid entries are skipped (reported by the caller).
function toCatalogApplication(app, repositoryKey, usedKeys) {
    if (!app || typeof app !== 'object' || Array.isArray(app)) return null;
    if (typeof app.key !== 'string' || !KEY_RE.test(app.key)) return null;
    if (typeof app.packageId !== 'string' || !PACKAGE_ID_RE.test(app.packageId)) return null;
    const title = typeof app.title === 'string' ? app.title.trim() : '';
    const description = typeof app.description === 'string' ? app.description.trim() : '';
    if (!title || !description) return null;
    let key = app.key;
    if (usedKeys.has(key)) {
        const base = (repositoryKey + '-' + key).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-');
        const trimmed = base.slice(0, 64).replace(/^-+|-+$/g, '');
        if (!trimmed) return null;
        key = uniqueApplicationKey(trimmed, usedKeys);
    }
    usedKeys.add(key);
    const entry = {
        key: key,
        repositoryKey: repositoryKey,
        packageId: app.packageId,
        title: title,
        description: description
    };
    if (typeof app.version === 'string' && SEMVER_RE.test(app.version)) entry.version = app.version;
    if (typeof app.compatibility === 'string' && app.compatibility.trim()) entry.compatibility = app.compatibility.trim();
    return entry;
}

function detectChannel(discoverRepositories, probeBase, candidates, options) {
    let index = 0;
    let lastResult = null;
    function next() {
        if (index >= candidates.length) return Promise.resolve({ channel: null, lastResult: lastResult });
        const channel = candidates[index++];
        const probe = Object.assign({}, probeBase, { channel: channel });
        return Promise.resolve()
            .then(() => discoverRepositories([probe], Object.assign({}, options, { concurrency: 1 })))
            .catch(() => null)
            .then(results => {
                const result = results && results[probe.key] ? results[probe.key] : null;
                if (result) lastResult = result;
                if (result && result.ok) return { channel: channel, lastResult: result };
                return next();
            });
    }
    return next();
}

async function runMonitor(options) {
    const opts = options || {};
    const catalogPath = opts.catalogFile || CATALOG_PATH;
    const listPath = opts.listFile || LIST_PATH;
    const token = typeof opts.token === 'string' ? opts.token.trim() : '';
    const fetchMetadata = typeof opts.fetchRepositoryMetadata === 'function'
        ? opts.fetchRepositoryMetadata
        : defaultFetchRepositoryMetadata;
    const discoverRepositories = typeof opts.discoverRepositories === 'function'
        ? opts.discoverRepositories
        : discovery.discoverRepositories;
    const log = opts.log || function () {};

    const catalogText = readCatalogText(catalogPath);
    const catalog = parseAndValidateCatalog(catalogText);
    const listText = readListText(listPath, false);
    const parsedList = repositoriesModule.parseRepositoryList(listText);

    const report = {
        added: [],
        unavailable: [],
        invalidLines: parsedList.invalid,
        duplicates: parsedList.duplicates,
        discoveryFailed: [],
        ignoredApplications: []
    };

    const repositories = catalog.repositories.slice();
    const usedKeys = new Set();
    repositories.forEach(repo => {
        if (repo && typeof repo.key === 'string') usedKeys.add(repo.key);
    });
    const existingByRepo = new Map();
    repositories.forEach(repo => {
        if (repo && repo.type === 'github' && typeof repo.repo === 'string') {
            existingByRepo.set(repo.repo.toLowerCase(), repo);
        }
    });

    const planned = repositoriesModule.planNewRepositories(catalog, parsedList);
    for (let i = 0; i < planned.length; i++) {
        const repo = planned[i];
        let metaResult;
        try {
            metaResult = await fetchMetadata(repo, { token: token, timeoutMs: API_TIMEOUT_MS });
        } catch (error) {
            metaResult = { ok: false, code: 'network', error: String(error && error.message || error) };
        }
        if (!metaResult || !metaResult.ok) {
            report.unavailable.push({
                repo: repo,
                stage: 'metadata',
                code: (metaResult && metaResult.code) || 'error',
                error: metaResult && metaResult.error
            });
            log('unavailable (metadata): ' + repo + ' ' + ((metaResult && metaResult.code) || 'error'));
            continue;
        }
        const metadata = metaResult.metadata || {};
        const canonicalRepo = repositoriesModule.isValidRepo(metadata.full_name)
            ? metadata.full_name
            : repo;
        if (existingByRepo.has(canonicalRepo.toLowerCase())) continue;
        const key = repositoriesModule.makeRepositoryKey(canonicalRepo, usedKeys);
        const branch = typeof metadata.default_branch === 'string' && metadata.default_branch.trim()
            ? metadata.default_branch.trim()
            : 'main';
        const candidates = ['branch:' + branch];
        if (candidates.indexOf('releases') < 0) candidates.push('releases');
        const detection = await detectChannel(
            discoverRepositories,
            { key: key, type: 'github', repo: canonicalRepo },
            candidates,
            { timeoutMs: DISCOVERY_TIMEOUT_MS, token: token }
        );
        if (!detection.channel) {
            const code = detection.lastResult && detection.lastResult.code ? detection.lastResult.code : 'discovery_failed';
            report.unavailable.push({ repo: canonicalRepo, stage: 'discovery', code: code });
            log('unavailable (discovery): ' + canonicalRepo + ' ' + code);
            continue;
        }
        const entry = repositoriesModule.buildRepositoryEntry({
            repo: canonicalRepo,
            metadata: metadata,
            channel: detection.channel,
            usedKeys: usedKeys
        });
        usedKeys.add(entry.key);
        repositories.push(entry);
        existingByRepo.set(entry.repo.toLowerCase(), entry);
        report.added.push({ repo: entry.repo, key: entry.key, channel: entry.channel });
        log('added repository: ' + entry.repo + ' (' + entry.key + ', ' + entry.channel + ')');
    }

    let results;
    try {
        results = await discoverRepositories(repositories, {
            concurrency: DISCOVERY_CONCURRENCY,
            timeoutMs: DISCOVERY_TIMEOUT_MS,
            token: token
        });
    } catch (error) {
        throw new Error('repository discovery failed: ' + String(error && error.message || error));
    }
    if (!results || typeof results !== 'object') results = {};

    const previousApplications = Array.isArray(catalog.applications) ? catalog.applications : [];
    const previousByRepo = new Map();
    previousApplications.forEach(app => {
        if (!app || typeof app.repositoryKey !== 'string') return;
        if (!previousByRepo.has(app.repositoryKey)) previousByRepo.set(app.repositoryKey, []);
        previousByRepo.get(app.repositoryKey).push(app);
    });

    const applicationKeys = new Set();
    const applications = [];
    repositories.forEach(repo => {
        const result = results[repo.key];
        if (!result || !result.ok) {
            const code = result && result.code ? result.code : 'unavailable';
            report.discoveryFailed.push({
                key: repo.key,
                repo: repo.repo || null,
                code: code,
                error: result && result.error ? String(result.error) : null
            });
            log('discovery failed: ' + repo.key + ' ' + code);
            const preserved = previousByRepo.get(repo.key) || [];
            preserved.forEach(app => {
                if (!app || typeof app.key !== 'string' || applicationKeys.has(app.key)) return;
                applicationKeys.add(app.key);
                applications.push(app);
            });
            return;
        }
        const discovered = Array.isArray(result.applications) ? result.applications.slice() : [];
        discovered.sort((left, right) => {
            const a = left && typeof left.key === 'string' ? left.key : '';
            const b = right && typeof right.key === 'string' ? right.key : '';
            return a < b ? -1 : (a > b ? 1 : 0);
        });
        let skipped = 0;
        discovered.forEach(app => {
            const entry = toCatalogApplication(app, repo.key, applicationKeys);
            if (!entry) {
                skipped++;
                return;
            }
            applications.push(entry);
        });
        if (skipped > 0) {
            report.ignoredApplications.push({ repositoryKey: repo.key, count: skipped });
            log('ignored ' + skipped + ' invalid application(s): ' + repo.key);
        }
    });

    const nextCatalog = Object.assign({}, catalog, {
        repositories: repositories,
        applications: applications
    });
    const errors = catalogValidate.validateCatalog(nextCatalog);
    if (errors.length > 0) throw new Error('generated catalog is invalid: ' + errors.join('; '));

    const nextCatalogText = serializeCatalog(nextCatalog);
    const changed = nextCatalogText !== catalogText;
    let written = false;
    if (!opts.dryRun && changed) {
        writeFileAtomic(catalogPath, nextCatalogText);
        written = true;
        log('catalog updated: ' + repositories.length + ' repositories, ' + applications.length + ' applications');
    }
    const summary = formatSummary(report, nextCatalog, changed);
    return {
        changed: changed,
        written: written,
        catalog: nextCatalog,
        report: report,
        summary: summary
    };
}

function removeRepository(options) {
    const opts = options || {};
    const catalogPath = opts.catalogFile || CATALOG_PATH;
    const listPath = opts.listFile || LIST_PATH;
    const target = repositoriesModule.parseRepositoryReference(opts.remove);
    if (!target) throw new Error('invalid repository reference: ' + String(opts.remove));
    const catalogText = readCatalogText(catalogPath);
    const catalog = parseAndValidateCatalog(catalogText);
    const listText = readListText(listPath, true);
    const removal = repositoriesModule.removeRepositoryFromCatalog(catalog, target);
    const nextCatalog = removal.catalog;
    const errors = catalogValidate.validateCatalog(nextCatalog);
    if (errors.length > 0) throw new Error('generated catalog is invalid: ' + errors.join('; '));
    const nextCatalogText = serializeCatalog(nextCatalog);
    const listResult = repositoriesModule.removeFromList(listText, target);
    const catalogChanged = nextCatalogText !== catalogText;
    const listChanged = listResult.text !== listText;
    let writtenCatalog = false;
    let writtenList = false;
    if (!opts.dryRun) {
        if (catalogChanged) {
            writeFileAtomic(catalogPath, nextCatalogText);
            writtenCatalog = true;
        }
        if (listChanged) {
            writeFileAtomic(listPath, listResult.text);
            writtenList = true;
        }
    }
    const report = {
        repository: target,
        removedRepositories: removal.removedRepositories,
        removedKeys: removal.removedKeys,
        removedApplications: removal.removedApplications,
        removedListLines: listResult.removed,
        changed: catalogChanged || listChanged
    };
    return {
        changed: report.changed,
        writtenCatalog: writtenCatalog,
        writtenList: writtenList,
        catalog: nextCatalog,
        report: report,
        summary: formatRemovalSummary(report)
    };
}

function formatSummary(report, catalog, changed) {
    const lines = [];
    lines.push('## Repo Monitor report');
    lines.push('');
    lines.push('- Catalog: ' + (changed ? 'updated' : 'unchanged'));
    lines.push('- Repositories: ' + catalog.repositories.length + ', applications: ' + catalog.applications.length);
    lines.push('- Added repositories: ' + report.added.length);
    lines.push('- Unavailable repositories: ' + report.unavailable.length);
    lines.push('- Discovery failures: ' + report.discoveryFailed.length);
    lines.push('- Invalid list lines: ' + report.invalidLines.length);
    lines.push('- Duplicate list entries ignored: ' + report.duplicates.length);
    if (report.added.length > 0) {
        lines.push('');
        lines.push('### Added repositories');
        report.added.forEach(item => {
            lines.push('- ' + item.repo + ' (`' + item.key + '`, ' + item.channel + ')');
        });
    }
    if (report.unavailable.length > 0) {
        lines.push('');
        lines.push('### Unavailable repositories');
        report.unavailable.forEach(item => {
            lines.push('- ' + item.repo + ': ' + item.stage + ' `' + item.code + '`' +
                (item.error ? ' (' + item.error + ')' : ''));
        });
    }
    if (report.discoveryFailed.length > 0) {
        lines.push('');
        lines.push('### Discovery failures (previous applications preserved)');
        report.discoveryFailed.forEach(item => {
            lines.push('- ' + item.key + (item.repo ? ' (' + item.repo + ')' : '') + ': `' + item.code + '`' +
                (item.error ? ' (' + item.error + ')' : ''));
        });
    }
    if (report.invalidLines.length > 0) {
        lines.push('');
        lines.push('### Invalid repositories.txt lines');
        report.invalidLines.forEach(item => {
            lines.push('- line ' + item.line + ': `' + item.text + '` (`' + item.code + '`)');
        });
    }
    if (report.duplicates.length > 0) {
        lines.push('');
        lines.push('### Duplicate URLs ignored');
        report.duplicates.forEach(item => {
            lines.push('- line ' + item.line + ': ' + item.repo + ' (first listed on line ' + item.firstLine + ')');
        });
    }
    if (report.ignoredApplications.length > 0) {
        lines.push('');
        lines.push('### Ignored invalid application entries');
        report.ignoredApplications.forEach(item => {
            lines.push('- ' + item.repositoryKey + ': ' + item.count + ' invalid');
        });
    }
    return lines.join('\n') + '\n';
}

function formatRemovalSummary(report) {
    const lines = [];
    lines.push('## Repo Monitor report');
    lines.push('');
    lines.push('- Repository: ' + report.repository);
    lines.push('- Catalog entries removed: ' + report.removedRepositories);
    lines.push('- Applications removed: ' + report.removedApplications);
    lines.push('- repositories.txt lines removed: ' + report.removedListLines);
    lines.push('- Catalog or list changed: ' + (report.changed ? 'yes' : 'no'));
    return lines.join('\n') + '\n';
}

function parseCliArgs(argv) {
    const args = { dryRun: false };
    const takeValue = (name, value) => {
        if (typeof value !== 'string' || !value) throw new Error('missing value for --' + name);
        args[name] = value;
    };
    for (let i = 0; i < argv.length; i++) {
        const value = argv[i];
        if (value === '--dry-run') {
            args.dryRun = true;
        } else if (value === '--catalog' || value === '--list' || value === '--remove' || value === '--summary' || value === '--token') {
            takeValue(value.slice(2), argv[++i]);
        } else if (value.indexOf('--') === 0 && value.indexOf('=') > 0) {
            const index = value.indexOf('=');
            const name = value.slice(2, index);
            if (['catalog', 'list', 'remove', 'summary', 'token'].indexOf(name) < 0) {
                throw new Error('unknown option: ' + value);
            }
            takeValue(name, value.slice(index + 1));
        } else {
            throw new Error('unknown argument: ' + value);
        }
    }
    return args;
}

async function main(argv) {
    const args = parseCliArgs(argv || []);
    const token = args.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
    const options = {
        catalogFile: args.catalog,
        listFile: args.list,
        token: token,
        dryRun: args.dryRun,
        log: function (message) { console.log(message); }
    };
    let result;
    if (args.remove) {
        result = removeRepository(Object.assign({}, options, { remove: args.remove }));
    } else {
        result = await runMonitor(options);
    }
    process.stdout.write(result.summary);
    if (args.summary) fs.appendFileSync(args.summary, result.summary);
    return result;
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(error => {
        console.error('Repo Monitor failed: ' + String(error && error.message || error));
        process.exitCode = 1;
    });
}

module.exports = {
    CATALOG_PATH,
    LIST_PATH,
    DISCOVERY_TIMEOUT_MS,
    API_TIMEOUT_MS,
    serializeCatalog,
    writeFileAtomic,
    readCatalogText,
    parseAndValidateCatalog,
    readListText,
    defaultFetchRepositoryMetadata,
    detectChannel,
    toCatalogApplication,
    runMonitor,
    removeRepository,
    formatSummary,
    parseCliArgs,
    main
};
