'use strict';

// Repository list helpers for the daily Repo Monitor.
//
// catalog/repositories.txt is the only manually edited list of repositories:
// one GitHub repository URL per line, blank lines and lines starting with #
// are ignored, duplicates are removed. The list adds repositories to
// catalog/catalog.json; a repository missing from the list stays in the
// catalog until it is removed explicitly.

const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const GITHUB_URL_PREFIX = 'https://github.com/';

function isValidRepo(repo) {
    return typeof repo === 'string' && REPO_RE.test(repo);
}

// Accepts exactly https://github.com/<owner>/<repository>, optionally with a
// trailing slash and a .git suffix. Any other host, scheme, credentials,
// query, fragment or extra path segment is rejected.
function parseRepositoryUrl(text) {
    if (typeof text !== 'string') return { ok: false, code: 'invalid_url' };
    const value = text.trim();
    if (!/^https:\/\/github\.com\//i.test(value)) return { ok: false, code: 'invalid_url' };
    let rest = value.slice(GITHUB_URL_PREFIX.length);
    if (rest.endsWith('/')) rest = rest.slice(0, -1);
    if (rest.toLowerCase().endsWith('.git')) rest = rest.slice(0, -4);
    const parts = rest.split('/');
    if (parts.length !== 2) return { ok: false, code: 'invalid_url' };
    const repo = parts[0] + '/' + parts[1];
    if (!REPO_RE.test(repo)) return { ok: false, code: 'invalid_url' };
    return { ok: true, repo: repo, url: GITHUB_URL_PREFIX + repo };
}

function parseRepositoryList(text) {
    const result = { entries: [], invalid: [], duplicates: [] };
    if (typeof text !== 'string') return result;
    const seen = new Map();
    text.split(/\r?\n/).forEach((rawLine, index) => {
        const line = rawLine.trim();
        if (!line || line.charAt(0) === '#') return;
        const parsed = parseRepositoryUrl(line);
        if (!parsed.ok) {
            result.invalid.push({ line: index + 1, text: line, code: parsed.code });
            return;
        }
        const key = parsed.repo.toLowerCase();
        if (seen.has(key)) {
            result.duplicates.push({ line: index + 1, text: line, repo: parsed.repo, firstLine: seen.get(key) });
            return;
        }
        seen.set(key, index + 1);
        result.entries.push({ repo: parsed.repo, url: parsed.url, line: index + 1 });
    });
    return result;
}

// Accepts a GitHub repository URL or a plain owner/repository reference, used
// by the explicit removal operation.
function parseRepositoryReference(text) {
    if (typeof text !== 'string') return null;
    const value = text.trim();
    const url = parseRepositoryUrl(value);
    if (url.ok) return url.repo;
    if (REPO_RE.test(value) && value.indexOf('://') < 0) return value;
    return null;
}

function sanitizeKeyPart(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function makeRepositoryKey(repo, usedKeys) {
    const used = usedKeys instanceof Set ? usedKeys : new Set(Array.isArray(usedKeys) ? usedKeys : []);
    const parts = String(repo).split('/');
    let base = (sanitizeKeyPart(parts[0]) + '-' + sanitizeKeyPart(parts[1])).replace(/-+/g, '-').replace(/^-+|-+$/g, '');
    if (!base) base = 'repository';
    base = base.slice(0, 64).replace(/-+$/g, '');
    if (!/^[a-z0-9]/.test(base)) base = ('r-' + base).slice(0, 64).replace(/-+$/g, '');
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate) || !KEY_RE.test(candidate)) {
        const tag = '-' + suffix;
        candidate = base.slice(0, 64 - tag.length).replace(/-+$/g, '') + tag;
        suffix++;
    }
    return candidate;
}

function validTimestamp(value) {
    return typeof value === 'string' && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value));
}

// Builds a new catalog repository entry using only the existing catalog
// schema fields. Existing metadata is never overwritten by this helper.
function buildRepositoryEntry(options) {
    const opts = options || {};
    const repo = String(opts.repo);
    const metadata = opts.metadata && typeof opts.metadata === 'object' ? opts.metadata : {};
    const key = makeRepositoryKey(repo, opts.usedKeys);
    const namePart = repo.split('/')[1];
    const title = typeof metadata.name === 'string' && metadata.name.trim() ? metadata.name.trim() : namePart;
    const description = typeof metadata.description === 'string' && metadata.description.trim()
        ? metadata.description.trim()
        : repo;
    const entry = {
        key: key,
        type: 'github',
        repo: repo,
        channel: opts.channel,
        title: title,
        description: description
    };
    if (validTimestamp(metadata.pushed_at)) entry.updatedAt = metadata.pushed_at;
    entry.labels = ['unknown_test'];
    entry.categories = ['vehicle_functions'];
    return entry;
}

// Returns the repositories listed in repositories.txt that are not present in
// the catalog yet, in list order. Existing catalog repositories are preserved
// untouched and repositories missing from the list are never removed here.
function planNewRepositories(catalog, parsedList) {
    const existing = new Set();
    (catalog && Array.isArray(catalog.repositories) ? catalog.repositories : []).forEach(repo => {
        if (repo && repo.type === 'github' && typeof repo.repo === 'string') existing.add(repo.repo.toLowerCase());
    });
    const planned = [];
    const entries = parsedList && Array.isArray(parsedList.entries) ? parsedList.entries : [];
    entries.forEach(entry => {
        if (!entry || typeof entry.repo !== 'string') return;
        const lower = entry.repo.toLowerCase();
        if (existing.has(lower)) return;
        existing.add(lower);
        planned.push(entry.repo);
    });
    return planned;
}

function removeFromList(text, targetRepo) {
    if (typeof text !== 'string') return { text: typeof text === 'string' ? text : '', removed: 0 };
    const target = String(targetRepo).toLowerCase();
    let removed = 0;
    const kept = [];
    text.split(/\r?\n/).forEach(line => {
        const trimmed = line.trim();
        if (trimmed && trimmed.charAt(0) !== '#') {
            const parsed = parseRepositoryUrl(trimmed);
            if (parsed.ok && parsed.repo.toLowerCase() === target) {
                removed++;
                return;
            }
        }
        kept.push(line);
    });
    return { text: kept.join('\n'), removed: removed };
}

// Explicit removal: removes the catalog entry and its applications and reports
// the keys that were removed for the caller's list cleanup.
function removeRepositoryFromCatalog(catalog, targetRepo) {
    const target = String(targetRepo).toLowerCase();
    const repositories = Array.isArray(catalog.repositories) ? catalog.repositories : [];
    const removedEntries = repositories.filter(repo =>
        repo && repo.type === 'github' && typeof repo.repo === 'string' && repo.repo.toLowerCase() === target);
    const removedKeys = new Set(removedEntries.map(repo => repo.key));
    const applications = Array.isArray(catalog.applications) ? catalog.applications : [];
    const keptApplications = applications.filter(app => !app || !removedKeys.has(app.repositoryKey));
    const keptRepositories = repositories.filter(repo => removedKeys.has(repo.key) === false);
    const nextCatalog = Object.assign({}, catalog, {
        repositories: keptRepositories,
        applications: keptApplications
    });
    return {
        catalog: nextCatalog,
        removedRepositories: removedEntries.length,
        removedKeys: Array.from(removedKeys),
        removedApplications: applications.length - keptApplications.length
    };
}

module.exports = {
    REPO_RE,
    KEY_RE,
    GITHUB_URL_PREFIX,
    isValidRepo,
    parseRepositoryUrl,
    parseRepositoryList,
    parseRepositoryReference,
    makeRepositoryKey,
    buildRepositoryEntry,
    planNewRepositories,
    removeFromList,
    removeRepositoryFromCatalog
};
