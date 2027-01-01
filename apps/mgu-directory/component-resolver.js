'use strict';

// Pure helpers that map the curated catalog onto MGU Updater's state:
// repository definitions, existing sources, exact component rows and their
// install eligibility. No I/O and no socket access here.

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cleanGithubRepository(value) {
    if (!isNonEmptyString(value)) return '';
    return value.trim().replace(/\/+$/, '');
}

// Canonical owner/repo identity used only for comparisons; display names are
// never used to identify a repository. GitHub owner and repository names are
// case-insensitive and a trailing slash does not change the repository.
function normalizeRepositoryIdentity(value) {
    if (!isNonEmptyString(value)) return '';
    const cleaned = value.trim()
        .replace(/[?#].*$/, '')
        .replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '')
        .replace(/\/+$/, '');
    const parts = cleaned.split('/');
    if (parts.length !== 2 || !parts[0] || !parts[1]) return '';
    return cleaned.toLowerCase();
}

// Clean repository/source definition stored in the journal and sent to the
// Updater: only the fields relevant to the source type.
function normalizeSource(repo) {
    if (!repo || typeof repo !== 'object') return null;
    if (repo.type === 'github') {
        const repository = cleanGithubRepository(repo.repo);
        if (!repository) return null;
        const def = { type: 'github', repo: repository };
        if (isNonEmptyString(repo.channel)) def.channel = repo.channel.trim();
        return def;
    }
    if (repo.type === 'https') {
        if (!isNonEmptyString(repo.url)) return null;
        return { type: 'https', url: repo.url.trim() };
    }
    return null;
}

function sourceInput(sourceDef) {
    if (!sourceDef) return null;
    if (sourceDef.type === 'github') {
        const repository = cleanGithubRepository(sourceDef.repo);
        if (!repository) return null;
        const input = { type: 'github', repo: repository };
        if (isNonEmptyString(sourceDef.channel)) input.channel = sourceDef.channel.trim();
        return input;
    }
    if (sourceDef.type === 'https') {
        if (!isNonEmptyString(sourceDef.url)) return null;
        return { type: 'https', url: sourceDef.url.trim() };
    }
    return null;
}

function sourceKey(sourceDef) {
    if (!sourceDef) return '';
    if (sourceDef.type === 'github') {
        const identity = normalizeRepositoryIdentity(sourceDef.repo);
        return identity ? 'github:' + identity : '';
    }
    if (sourceDef.type === 'https' && isNonEmptyString(sourceDef.url)) return 'https:' + sourceDef.url.trim();
    return '';
}

function sameSource(a, b) {
    const left = normalizeSource(a);
    const right = normalizeSource(b);
    if (!left || !right || left.type !== right.type) return false;
    if (left.type === 'github') {
        return normalizeRepositoryIdentity(left.repo) === normalizeRepositoryIdentity(right.repo) &&
            (left.channel || null) === (right.channel || null);
    }
    return left.url === right.url;
}

// Updater state source entries carry `label` (repo for github, url for https),
// not the stored `repo`/`url` fields. Match without modifying the source.
function findMatchingSource(sources, sourceDef) {
    if (!Array.isArray(sources)) return null;
    const def = normalizeSource(sourceDef);
    if (!def) return null;
    for (const source of sources) {
        if (!source || typeof source !== 'object' || source.type !== def.type) continue;
        if (def.type === 'github') {
            const label = typeof source.label === 'string' && source.label.trim()
                ? source.label
                : (typeof source.repo === 'string' ? source.repo : '');
            const identity = normalizeRepositoryIdentity(label);
            if (identity && identity === normalizeRepositoryIdentity(def.repo)) return source;
        } else if (def.type === 'https') {
            if (typeof source.label === 'string' && source.label === def.url) return source;
        }
    }
    return null;
}

// The listed component identity: renamed rows keep the original in listedId
// and carry the installable alias in id.
function listedIdOf(row) {
    if (!row || typeof row !== 'object') return '';
    if (typeof row.listedId === 'string' && row.listedId) return row.listedId;
    return typeof row.id === 'string' ? row.id : '';
}

function resolveComponent(state, sourceId, packageId) {
    if (!state || !Array.isArray(state.components) || !isNonEmptyString(sourceId) || !isNonEmptyString(packageId)) {
        return { ok: false, code: 'component_not_found' };
    }
    const matches = state.components.filter(row =>
        row && typeof row === 'object' && row.source === sourceId && listedIdOf(row) === packageId);
    if (matches.length === 0) return { ok: false, code: 'component_not_found' };
    if (matches.length > 1) return { ok: false, code: 'ambiguous_component', matches: matches.slice() };
    return { ok: true, row: matches[0] };
}

function classifyComponent(row, state) {
    if (!row || typeof row !== 'object') return { state: 'not_found' };
    if (row.error) return { state: 'error', code: 'component_error' };
    if (row.blocked) return { state: 'blocked', code: 'blocked' };
    if (row.compat === 'no') return { state: 'incompatible', code: 'incompatible' };
    const busy = state && state.busy && typeof state.busy === 'object' ? state.busy : null;
    const busyHere = !!(busy && busy.id === row.id);
    if (row.pendingReboot || row.nextStart) return { state: 'restart_required', version: row.installed || null };
    if (row.installed) {
        return { state: 'installed', version: row.installed, update: row.status === 'update' };
    }
    if (row.queued || busyHere) {
        return { state: 'installing', queued: !!row.queued, phase: busyHere && busy.phase ? busy.phase : null };
    }
    return { state: 'available' };
}

module.exports = {
    normalizeRepositoryIdentity,
    normalizeSource,
    sourceInput,
    sourceKey,
    sameSource,
    findMatchingSource,
    listedIdOf,
    resolveComponent,
    classifyComponent,
    isPlainObject
};
