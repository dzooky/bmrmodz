'use strict';

// Add Repository operation for the Repo Explorer catalog.
//
// Used by the manually triggered Add Repository workflow. The operation
// validates the supplied GitHub repository URL, category, labels and
// description, verifies the repository exists and is public, rejects
// duplicates against catalog/repositories.txt and catalog/catalog.json,
// creates the repository entry with the manually supplied metadata, runs the
// same Repo Monitor channel detection and discovery for the new repository,
// validates the resulting catalog and writes both catalog files.
// Nothing is modified when any validation or discovery step fails.

const fs = require('fs');
const path = require('path');

const repositoriesModule = require('./repositories');
const catalogValidate = require('./catalog-validate');
const discovery = require('./discovery');
const monitor = require('./repo-monitor');

const CATALOG_PATH = monitor.CATALOG_PATH;
const LIST_PATH = monitor.LIST_PATH;
const DISCOVERY_TIMEOUT_MS = monitor.DISCOVERY_TIMEOUT_MS;
const API_TIMEOUT_MS = monitor.API_TIMEOUT_MS;
const DEFAULT_LABELS = ['unknown_test'];
const TESTING_LABELS = ['car_tested', 'not_car_tested', 'unknown_test'];

class AddRepositoryError extends Error {
    constructor(code, message, details) {
        super(message);
        this.name = 'AddRepositoryError';
        this.code = code;
        this.details = details || null;
    }
}

function validateCategory(input) {
    const value = typeof input === 'string' ? input.trim() : '';
    if (!value || !catalogValidate.isCategoryId(value)) {
        throw new AddRepositoryError(
            'invalid_category',
            'Invalid category: ' + (value || '(empty)') + '. Valid categories: ' + catalogValidate.CATEGORY_IDS.join(', ') + '.'
        );
    }
    return value;
}

function parseLabelsInput(input) {
    if (input === undefined || input === null) return { labels: DEFAULT_LABELS.slice(), isDefault: true };
    const raw = Array.isArray(input) ? input : String(input).split(',');
    const labels = [];
    const seen = new Set();
    raw.forEach(item => {
        if (typeof item !== 'string') return;
        const value = item.trim();
        if (!value || seen.has(value)) return;
        seen.add(value);
        labels.push(value);
    });
    if (labels.length === 0) return { labels: DEFAULT_LABELS.slice(), isDefault: true };
    const unknown = labels.filter(id => !catalogValidate.isLabelId(id));
    if (unknown.length > 0) {
        throw new AddRepositoryError(
            'invalid_labels',
            'Invalid labels: ' + unknown.join(', ') + '. Valid labels: ' + catalogValidate.LABEL_IDS.join(', ') + '.'
        );
    }
    const testing = labels.filter(id => TESTING_LABELS.indexOf(id) >= 0);
    if (testing.length > 1) {
        throw new AddRepositoryError(
            'invalid_labels',
            'At most one testing label is allowed, got: ' + testing.join(', ') + '.'
        );
    }
    return { labels: labels, isDefault: false };
}

function normalizeManualDescription(value) {
    return typeof value === 'string' ? value.trim() : '';
}

function duplicateCheck(catalog, parsedList, repoLower) {
    const catalogMatch = (catalog.repositories || []).some(repo =>
        repo && repo.type === 'github' && typeof repo.repo === 'string' && repo.repo.toLowerCase() === repoLower);
    if (catalogMatch) {
        throw new AddRepositoryError(
            'duplicate_catalog',
            'Repository ' + repoLower + ' is already present in catalog/catalog.json.'
        );
    }
    const listMatch = (parsedList.entries || []).some(entry =>
        entry && typeof entry.repo === 'string' && entry.repo.toLowerCase() === repoLower);
    if (listMatch) {
        throw new AddRepositoryError(
            'duplicate_list',
            'Repository ' + repoLower + ' is already listed in catalog/repositories.txt.'
        );
    }
}

function appendListUrl(listText, url) {
    const base = listText.length === 0 ? '' : (listText.endsWith('\n') ? listText : listText + '\n');
    return base + url + '\n';
}

function sortByKey(left, right) {
    const a = left && typeof left.key === 'string' ? left.key : '';
    const b = right && typeof right.key === 'string' ? right.key : '';
    return a < b ? -1 : (a > b ? 1 : 0);
}

async function addRepository(options) {
    const opts = options || {};
    const catalogPath = opts.catalogFile || CATALOG_PATH;
    const listPath = opts.listFile || LIST_PATH;
    const token = typeof opts.token === 'string' ? opts.token.trim() : '';
    const fetchMetadata = typeof opts.fetchRepositoryMetadata === 'function'
        ? opts.fetchRepositoryMetadata
        : monitor.defaultFetchRepositoryMetadata;
    const discoverRepositories = typeof opts.discoverRepositories === 'function'
        ? opts.discoverRepositories
        : discovery.discoverRepositories;

    /* ---- 1. Local input validation before any file or network access ---- */
    const parsedUrl = repositoriesModule.parseRepositoryUrl(opts.repositoryUrl);
    if (!parsedUrl.ok) {
        throw new AddRepositoryError(
            'invalid_url',
            'Invalid GitHub repository URL: ' + String(opts.repositoryUrl === undefined ? '' : opts.repositoryUrl) +
                '. Expected https://github.com/<owner>/<repository>.'
        );
    }
    const category = validateCategory(opts.category);
    const labelsResult = parseLabelsInput(opts.labels);
    const manualDescription = normalizeManualDescription(opts.description);

    /* ---- 2. Load and validate the current catalog and list ---- */
    const catalogText = monitor.readCatalogText(catalogPath);
    const catalog = monitor.parseAndValidateCatalog(catalogText);
    const listText = monitor.readListText(listPath, false);
    const parsedList = repositoriesModule.parseRepositoryList(listText);
    duplicateCheck(catalog, parsedList, parsedUrl.repo.toLowerCase());

    /* ---- 3. Verify existence/public access and read GitHub metadata ---- */
    let metaResult;
    try {
        metaResult = await fetchMetadata(parsedUrl.repo, { token: token, timeoutMs: API_TIMEOUT_MS });
    } catch (error) {
        metaResult = { ok: false, code: 'network', error: String(error && error.message || error) };
    }
    if (!metaResult || !metaResult.ok) {
        const code = metaResult && metaResult.code ? metaResult.code : 'error';
        if (code === 'not_found') {
            throw new AddRepositoryError(
                'not_found',
                'Repository ' + parsedUrl.repo + ' does not exist or is not publicly accessible.'
            );
        }
        throw new AddRepositoryError(
            'metadata_unavailable',
            'Could not retrieve GitHub metadata for ' + parsedUrl.repo + ' (' + code + ').'
        );
    }
    const metadata = metaResult.metadata && typeof metaResult.metadata === 'object' ? metaResult.metadata : {};
    const canonicalRepo = repositoriesModule.isValidRepo(metadata.full_name) ? metadata.full_name : parsedUrl.repo;
    duplicateCheck(catalog, parsedList, canonicalRepo.toLowerCase());

    /* ---- 4. Distribution channel detection with the Repo Monitor logic ---- */
    const usedRepositoryKeys = new Set();
    catalog.repositories.forEach(repo => {
        if (repo && typeof repo.key === 'string') usedRepositoryKeys.add(repo.key);
    });
    const key = repositoriesModule.makeRepositoryKey(canonicalRepo, usedRepositoryKeys);
    const branch = typeof metadata.default_branch === 'string' && metadata.default_branch.trim()
        ? metadata.default_branch.trim()
        : 'main';
    const candidates = ['branch:' + branch, 'releases'];
    const detection = await monitor.detectChannel(
        discoverRepositories,
        { key: key, type: 'github', repo: canonicalRepo },
        candidates,
        { timeoutMs: DISCOVERY_TIMEOUT_MS, token: token }
    );
    if (!detection.channel) {
        const code = detection.lastResult && detection.lastResult.code ? detection.lastResult.code : 'discovery_failed';
        throw new AddRepositoryError(
            'discovery_failed',
            'Repository ' + canonicalRepo + ' has no supported repository layout (' + code + '). Nothing was changed.'
        );
    }
    const entryMetadata = Object.assign({}, metadata, {
        description: manualDescription || (typeof metadata.description === 'string' ? metadata.description : '')
    });
    const entry = repositoriesModule.buildRepositoryEntry({
        repo: canonicalRepo,
        metadata: entryMetadata,
        channel: detection.channel,
        usedKeys: usedRepositoryKeys
    });
    entry.labels = labelsResult.labels.slice();
    entry.categories = [category];

    /* ---- 5. Discover applications of the new repository (Repo Monitor logic) ---- */
    let discoveryResults;
    try {
        discoveryResults = await discoverRepositories([entry], {
            concurrency: 1,
            timeoutMs: DISCOVERY_TIMEOUT_MS,
            token: token
        });
    } catch (error) {
        throw new AddRepositoryError(
            'discovery_failed',
            'Discovery failed for ' + canonicalRepo + ': ' + String(error && error.message || error) + '. Nothing was changed.'
        );
    }
    const result = discoveryResults && discoveryResults[entry.key] ? discoveryResults[entry.key] : null;
    if (!result || !result.ok) {
        const code = result && result.code ? result.code : 'unavailable';
        throw new AddRepositoryError(
            'discovery_failed',
            'Discovery failed for ' + canonicalRepo + ' (' + code + '). Nothing was changed.'
        );
    }
    const discoveredErrors = Array.isArray(result.errors) ? result.errors : [];
    if (discoveredErrors.length > 0) {
        throw new AddRepositoryError(
            'partial_discovery',
            'Discovery for ' + canonicalRepo + ' was partial (' +
                discoveredErrors.map(item => String(item && item.path || '?') + '=' + String(item && item.code || 'error')).join(', ') +
                '). Nothing was changed.'
        );
    }
    const discoveredApps = (Array.isArray(result.applications) ? result.applications : []).slice().sort(sortByKey);
    const usedApplicationKeys = new Set();
    (catalog.applications || []).forEach(app => {
        if (app && typeof app.key === 'string') usedApplicationKeys.add(app.key);
    });
    const newApplications = [];
    let skippedApplications = 0;
    discoveredApps.forEach(app => {
        const converted = monitor.toCatalogApplication(app, entry.key, usedApplicationKeys);
        if (!converted) {
            skippedApplications++;
            return;
        }
        newApplications.push(converted);
    });
    if (skippedApplications > 0) {
        throw new AddRepositoryError(
            'partial_discovery',
            'Discovery for ' + canonicalRepo + ' returned ' + skippedApplications +
                ' invalid application(s). Nothing was changed.'
        );
    }

    /* ---- 6. Build and validate the complete resulting catalog ---- */
    const nextCatalog = Object.assign({}, catalog, {
        repositories: (catalog.repositories || []).concat([entry]),
        applications: (catalog.applications || []).concat(newApplications)
    });
    const validationErrors = catalogValidate.validateCatalog(nextCatalog);
    if (validationErrors.length > 0) {
        throw new AddRepositoryError(
            'invalid_catalog',
            'Resulting catalog is invalid: ' + validationErrors.join('; ') + '. Nothing was changed.'
        );
    }
    const nextCatalogText = monitor.serializeCatalog(nextCatalog);
    const nextListText = appendListUrl(listText, repositoriesModule.GITHUB_URL_PREFIX + entry.repo);

    /* ---- 7. Write with an optimistic concurrency guard ---- */
    if (typeof opts.beforeWrite === 'function') await opts.beforeWrite();
    if (!opts.dryRun) {
        const currentCatalogText = monitor.readCatalogText(catalogPath);
        const currentListText = monitor.readListText(listPath, false);
        if (currentCatalogText !== catalogText || currentListText !== listText) {
            throw new AddRepositoryError(
                'concurrent_modification',
                'catalog/catalog.json or catalog/repositories.txt changed while this run was in progress. Nothing was published; run Add Repository again.'
            );
        }
        monitor.writeFileAtomic(catalogPath, nextCatalogText);
        monitor.writeFileAtomic(listPath, nextListText);
    }

    const summaryData = {
        repo: entry.repo,
        key: entry.key,
        channel: entry.channel,
        title: entry.title,
        description: entry.description,
        categories: entry.categories.slice(),
        labels: entry.labels.slice(),
        labelsDefaulted: labelsResult.isDefault,
        applications: newApplications.map(app => ({
            key: app.key,
            title: app.title,
            version: typeof app.version === 'string' ? app.version : null
        })),
        dryRun: !!opts.dryRun
    };
    return {
        repository: {
            repo: entry.repo,
            key: entry.key,
            channel: entry.channel,
            title: entry.title,
            description: entry.description,
            categories: entry.categories.slice(),
            labels: entry.labels.slice()
        },
        applications: summaryData.applications,
        applicationCount: newApplications.length,
        catalog: nextCatalog,
        changed: true,
        written: !opts.dryRun,
        summary: formatAddSummary(summaryData)
    };
}

function formatAddSummary(data) {
    const lines = [];
    lines.push('## Add Repository report');
    lines.push('');
    lines.push('- Repository successfully added: **' + data.repo + '** (`' + data.key + '`)');
    lines.push('- Distribution channel: `' + data.channel + '`');
    lines.push('- Category: `' + data.categories.join('`, `') + '`');
    lines.push('- Labels: ' + data.labels.map(label => '`' + label + '`').join(', ') +
        (data.labelsDefaulted ? ' (default)' : ''));
    lines.push('- Description: ' + data.description);
    lines.push('- Discovered applications: ' + data.applications.length);
    data.applications.forEach(app => {
        lines.push('  - ' + app.title + (app.version ? ' ' + app.version : '') + ' (`' + app.key + '`)');
    });
    lines.push('- Catalog files updated: ' + (data.dryRun ? 'no (dry run)' : 'yes (catalog/catalog.json, catalog/repositories.txt)'));
    return lines.join('\n') + '\n';
}

function formatAddFailure(error) {
    const message = error && error.message ? error.message : String(error);
    return '## Add Repository report\n\n' +
        '- **Failed:** ' + message + '\n' +
        '- Result: nothing was published; existing catalog entries are preserved.\n';
}

function parseCliArgs(argv) {
    const args = { dryRun: false };
    const flags = {
        '--repository-url': 'repositoryUrl',
        '--category': 'category',
        '--labels': 'labels',
        '--description': 'description',
        '--token': 'token',
        '--catalog': 'catalog',
        '--list': 'list',
        '--summary': 'summary'
    };
    for (let i = 0; i < argv.length; i++) {
        const value = argv[i];
        if (value === '--dry-run') {
            args.dryRun = true;
        } else if (Object.prototype.hasOwnProperty.call(flags, value)) {
            if (i + 1 >= argv.length) throw new Error('missing value for ' + value);
            args[flags[value]] = argv[++i];
        } else if (value.indexOf('--') === 0 && value.indexOf('=') > 0) {
            const index = value.indexOf('=');
            const flag = value.slice(0, index);
            if (!Object.prototype.hasOwnProperty.call(flags, flag)) throw new Error('unknown option: ' + flag);
            args[flags[flag]] = value.slice(index + 1);
        } else {
            throw new Error('unknown argument: ' + value);
        }
    }
    return args;
}

async function main(argv) {
    const args = parseCliArgs(argv || []);
    const token = args.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
    try {
        const result = await addRepository({
            repositoryUrl: args.repositoryUrl,
            category: args.category,
            labels: args.labels,
            description: args.description,
            token: token,
            catalogFile: args.catalog,
            listFile: args.list,
            dryRun: args.dryRun,
            log: function (message) { console.log(message); }
        });
        process.stdout.write(result.summary);
        if (args.summary) fs.appendFileSync(args.summary, result.summary);
        return result;
    } catch (error) {
        const message = error && error.message ? error.message : String(error);
        process.stderr.write('Add Repository failed: ' + message + '\n');
        if (args.summary) {
            try {
                fs.appendFileSync(args.summary, formatAddFailure(error));
            } catch (_) { /* ignored */ }
        }
        throw error;
    }
}

if (require.main === module) {
    main(process.argv.slice(2)).catch(() => {
        process.exitCode = 1;
    });
}

module.exports = {
    AddRepositoryError,
    DEFAULT_LABELS,
    validateCategory,
    parseLabelsInput,
    appendListUrl,
    addRepository,
    formatAddSummary,
    formatAddFailure,
    parseCliArgs,
    main
};
