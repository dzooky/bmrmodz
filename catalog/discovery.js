'use strict';

// Discovers applications from a GitHub repository's mgu-repo.json manifest
// structure. The repository URL is the source of truth: no application lists
// or counts are stored in the bundled catalog.
//
// This is the Repo Monitor copy of apps/mgu-directory/discovery.js from the
// BMRMODZ DEV repository (bmrmodzdev), with one addition: an optional
// `token` option attaches a GitHub token to api.github.com / github.com
// requests so the daily GitHub Actions run is not limited by the anonymous
// GitHub API rate limit. Keep it in sync with the app copy.

const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_CONCURRENCY = 2;
const MAX_CONCURRENCY = 8;
const MAX_TEXT_CHARS = 1048576;
const GITHUB_HOST = 'api.github.com';
const GITHUB_WEB_HOST = 'github.com';
const RAW_HOST = 'raw.githubusercontent.com';
const MANIFEST_FILE = 'mgu-repo.json';
const RELEASE_CATALOG_TAG = 'catalog';
const RELEASE_CATALOG_FILE = 'catalog.json';
const LEGACY_RELEASE_STORE_FILE = 'mgu-store.json';
const DEFAULT_APP_MANIFEST = 'app.json';
const ALTERNATIVE_MANIFEST = 'mgu-app.json';
const ALTERNATIVE_BASES = ['apps', 'app'];
const MAX_REDIRECTS = 4;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];
const USER_AGENT = 'BMRMODZ-RepoExplorer/0.3.0';

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PACKAGE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function parseJson(text) {
    try {
        return JSON.parse(String(text));
    } catch (_) {
        return undefined;
    }
}

function splitRepository(repository) {
    const parts = typeof repository === 'string' ? repository.trim().split('/') : [];
    if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
    if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(parts[0])) return null;
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(parts[1])) return null;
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
    const repo = splitRepository(repository);
    if (!repo || typeof branch !== 'string' || !branch || typeof filePath !== 'string' || !filePath) return null;
    return 'https://' + RAW_HOST + '/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name) +
        '/' + encodePath(branch) + '/' + encodePath(filePath);
}

function contentsUrl(repository, branch, directory) {
    const repo = splitRepository(repository);
    if (!repo) return null;
    const suffix = directory ? '/' + encodePath(directory) : '';
    const query = branch ? '?ref=' + encodeURIComponent(branch) : '';
    return 'https://' + GITHUB_HOST + '/repos/' + encodeURIComponent(repo.owner) + '/' +
        encodeURIComponent(repo.name) + '/contents' + suffix + query;
}

function treePageUrl(repository, branch, directory) {
    const repo = splitRepository(repository);
    if (!repo || !branch) return null;
    const suffix = directory ? '/' + encodePath(directory) : '';
    return 'https://' + GITHUB_WEB_HOST + '/' + encodeURIComponent(repo.owner) + '/' +
        encodeURIComponent(repo.name) + '/tree/' + encodePath(branch) + suffix;
}

function extractJsonArray(text, start) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (escape) escape = false;
            else if (ch === '\\') escape = true;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '[') depth++;
        else if (ch === ']') {
            depth--;
            if (depth === 0) return text.slice(start, i + 1);
        }
    }
    return null;
}

function parseTreePageDirectories(html) {
    if (typeof html !== 'string') return null;
    const treeIndex = html.indexOf('"tree":');
    if (treeIndex < 0) return null;
    const itemsIndex = html.indexOf('"items":', treeIndex);
    if (itemsIndex < 0) return null;
    const arrayStart = html.indexOf('[', itemsIndex);
    if (arrayStart < 0) return null;
    const raw = extractJsonArray(html, arrayStart);
    if (!raw) return null;
    let items;
    try {
        items = JSON.parse(raw);
    } catch (_) {
        return null;
    }
    if (!Array.isArray(items)) return null;
    const directories = [];
    items.forEach(item => {
        if (!item || typeof item !== 'object') return;
        if (item.contentType !== 'directory' && item.type !== 'dir') return;
        if (typeof item.path === 'string' && item.path) directories.push(item.path);
        else if (typeof item.name === 'string' && item.name) directories.push(item.name);
    });
    return directories;
}

function safeRelativePath(value) {
    if (typeof value !== 'string' || !value.trim() || value.indexOf('\\') >= 0) return false;
    const parts = value.trim().split('/');
    return parts.every(part => part.length > 0 && SEGMENT_RE.test(part) && part !== '.' && part !== '..');
}

function validPattern(pattern) {
    if (typeof pattern !== 'string' || !pattern.trim() || pattern.indexOf('\\') >= 0) return false;
    const parts = pattern.trim().split('/');
    if (!parts.length || parts.some(part => !part)) return false;
    const stars = parts.filter(part => part.indexOf('*') >= 0);
    if (stars.length > 1) return false;
    if (stars.length === 1 && (stars[0] !== '*' || parts[parts.length - 1] !== '*')) return false;
    return parts.every(part => part === '*' || (SEGMENT_RE.test(part) && part !== '.' && part !== '..'));
}

function parseManifest(text) {
    const data = parseJson(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, code: 'invalid_manifest' };
    }
    if (data.apps !== undefined) {
        const apps = data.apps;
        if (!apps || typeof apps !== 'object' || Array.isArray(apps)) {
            return { ok: false, code: 'invalid_manifest' };
        }
        const pattern = typeof apps.path === 'string' ? apps.path.trim() : '';
        const manifestInput = apps.manifest === undefined ? DEFAULT_APP_MANIFEST : apps.manifest;
        const manifest = typeof manifestInput === 'string' ? manifestInput.trim() : '';
        if (!validPattern(pattern) || !safeRelativePath(manifest) || manifest.indexOf('*') >= 0) {
            return { ok: false, code: 'invalid_manifest' };
        }
        const plan = planApplicationDirectories(pattern);
        if (!plan) return { ok: false, code: 'invalid_manifest' };
        let exclude = [];
        if (Object.prototype.hasOwnProperty.call(apps, 'exclude')) {
            if (!Array.isArray(apps.exclude) ||
                apps.exclude.some(entry => typeof entry !== 'string' || !entry.trim() ||
                    entry.indexOf('/') >= 0 || entry.indexOf('\\') >= 0)) {
                return { ok: false, code: 'invalid_manifest' };
            }
            const seenExclude = new Set();
            apps.exclude.forEach(entry => {
                const value = entry.trim();
                if (!seenExclude.has(value)) {
                    seenExclude.add(value);
                    exclude.push(value);
                }
            });
        }
        const head = data.apps.mguHmi;
        let componentApps = [];
        let tools = [];
        if (Array.isArray(data.components)) {
            for (const component of data.components) {
                if (!component || typeof component !== 'object' || Array.isArray(component) ||
                    typeof component.id !== 'string' || !component.id.trim() ||
                    typeof component.path !== 'string' || !safeRelativePath(component.path)) {
                    return { ok: false, code: 'invalid_manifest' };
                }
                if (component.manifest !== undefined &&
                    (typeof component.manifest !== 'string' || !safeRelativePath(component.manifest) || component.manifest.indexOf('*') >= 0)) {
                    return { ok: false, code: 'invalid_manifest' };
                }
                const mguHmi = Array.isArray(component.mguHmi)
                    ? component.mguHmi.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
                    : [];
                const entry = {
                    id: component.id.trim(),
                    kind: component.kind === 'tool' ? 'tool' : 'app',
                    path: component.path.trim(),
                    manifest: typeof component.manifest === 'string' && component.manifest.trim() ? component.manifest.trim() : null,
                    mguHmi: mguHmi,
                    requires: component.requires && typeof component.requires === 'object' && !Array.isArray(component.requires)
                        ? component.requires : null,
                    uninstallable: component.uninstallable === true
                };
                if (component.kind === 'app') componentApps.push(entry);
                else if (component.kind === 'tool') tools.push(entry);
            }
        }
        return {
            ok: true,
            kind: 'apps',
            apps: {
                path: pattern,
                manifest: manifest,
                icon: typeof apps.icon === 'string' && safeRelativePath(apps.icon) ? apps.icon.trim() : null,
                exclude: exclude,
                mguHmi: Array.isArray(head) ? head.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()) : []
            },
            componentApps: componentApps,
            tools: tools
        };
    }
    if (Array.isArray(data.components)) {
        const apps = [];
        const tools = [];
        for (const component of data.components) {
            if (!component || typeof component !== 'object' || Array.isArray(component)) {
                return { ok: false, code: 'invalid_manifest' };
            }
            if (typeof component.id !== 'string' || !component.id.trim() ||
                typeof component.path !== 'string' || !safeRelativePath(component.path)) {
                return { ok: false, code: 'invalid_manifest' };
            }
            if (component.kind !== 'app' && component.kind !== 'tool') continue;
            if (component.manifest !== undefined &&
                (typeof component.manifest !== 'string' || !safeRelativePath(component.manifest) || component.manifest.indexOf('*') >= 0)) {
                return { ok: false, code: 'invalid_manifest' };
            }
            const mguHmi = Array.isArray(component.mguHmi)
                ? component.mguHmi.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
                : [];
            const entry = {
                id: component.id.trim(),
                kind: component.kind,
                path: component.path.trim(),
                manifest: typeof component.manifest === 'string' && component.manifest.trim() ? component.manifest.trim() : null,
                mguHmi: mguHmi,
                requires: component.requires && typeof component.requires === 'object' && !Array.isArray(component.requires)
                    ? component.requires : null,
                uninstallable: component.uninstallable === true
            };
            if (component.kind === 'app') apps.push(entry);
            else tools.push(entry);
        }
        if (apps.length === 0) return { ok: false, code: 'invalid_manifest' };
        return { ok: true, kind: 'components', components: apps, tools: tools };
    }
    return { ok: false, code: 'invalid_manifest' };
}

function planApplicationDirectories(pattern) {
    const parts = pattern.split('/');
    const star = parts.indexOf('*');
    if (star >= 0) {
        const base = parts.slice(0, star).join('/');
        return {
            base: base,
            match: function (dirPath) {
                const prefix = base ? base + '/' : '';
                if (dirPath.indexOf(prefix) !== 0) return false;
                const rest = dirPath.slice(prefix.length);
                return rest.length > 0 && rest.indexOf('/') < 0;
            }
        };
    }
    const parent = parts.slice(0, -1).join('/');
    return {
        base: parent,
        match: function (dirPath) { return dirPath === pattern; }
    };
}

function applicationKeyForId(id) {
    if (KEY_RE.test(id)) return id;
    const normalized = id.replace(/_/g, '-');
    return KEY_RE.test(normalized) ? normalized : null;
}

function manifestCompatibility(data) {
    if (typeof data.compatibility === 'string' && data.compatibility.trim()) return data.compatibility.trim();
    if (Array.isArray(data.mguHmi)) {
        const values = data.mguHmi.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim());
        if (values.length > 0) return values.join(', ');
    }
    return null;
}

function parseApplicationManifest(text) {
    const data = parseJson(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    if (!id || !PACKAGE_ID_RE.test(id)) return null;
    const key = applicationKeyForId(id);
    if (!key) return null;
    const title = typeof data.title === 'string' ? data.title.trim() : '';
    const description = typeof data.description === 'string' ? data.description.trim() : '';
    if (!title || !description) return null;
    if (data.version !== undefined && (typeof data.version !== 'string' || !SEMVER_RE.test(data.version))) return null;
    const compatibility = manifestCompatibility(data);
    const app = {
        key: key,
        packageId: id,
        title: title,
        description: description
    };
    if (typeof data.version === 'string') app.version = data.version;
    if (compatibility) app.compatibility = compatibility;
    return app;
}

function copyMetadataField(target, source, field) {
    if (source && typeof source[field] === 'string' && source[field].trim()) {
        target[field] = source[field].trim();
    }
}

function toolRecord(component, manifestData) {
    const tool = {
        id: component.id,
        kind: 'tool'
    };
    if (typeof component.path === 'string' && component.path.trim()) tool.path = component.path.trim();
    if (component.uninstallable === true) tool.uninstallable = true;
    if (component.optional === true) tool.optional = true;
    if (component.internet === true) tool.internet = true;
    if (component.requires && typeof component.requires === 'object' && !Array.isArray(component.requires)) {
        tool.requires = component.requires;
    }
    ['author', 'vendor', 'source'].forEach(field => copyMetadataField(tool, component, field));
    const componentCompatibility = manifestCompatibility(component);
    if (componentCompatibility) tool.compatibility = componentCompatibility;
    if (manifestData && typeof manifestData === 'object' && !Array.isArray(manifestData)) {
        if (typeof manifestData.title === 'string' && manifestData.title.trim()) tool.title = manifestData.title.trim();
        if (typeof manifestData.description === 'string' && manifestData.description.trim()) tool.description = manifestData.description.trim();
        if (typeof manifestData.version === 'string' && SEMVER_RE.test(manifestData.version)) tool.version = manifestData.version;
        const compatibility = manifestCompatibility(manifestData);
        if (compatibility) tool.compatibility = compatibility;
        if (manifestData.requires && typeof manifestData.requires === 'object' && !Array.isArray(manifestData.requires)) {
            tool.requires = manifestData.requires;
        }
        if (manifestData.uninstallable === true) tool.uninstallable = true;
        if (manifestData.optional === true) tool.optional = true;
        if (manifestData.internet === true) tool.internet = true;
        ['author', 'vendor', 'source'].forEach(field => copyMetadataField(tool, manifestData, field));
    }
    return tool;
}

function releaseCatalogUrl(repository) {
    const repo = splitRepository(repository);
    if (!repo) return null;
    return 'https://' + GITHUB_WEB_HOST + '/' + encodeURIComponent(repo.owner) + '/' +
        encodeURIComponent(repo.name) + '/releases/download/' + RELEASE_CATALOG_TAG + '/' +
        RELEASE_CATALOG_FILE;
}

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractReleaseTagsFromHtml(html, repository) {
    const repo = splitRepository(repository);
    if (!repo || typeof html !== 'string') return [];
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
    }
    return tags;
}

function extractReleaseAssetNamesFromHtml(html, repository, tag) {
    const repo = splitRepository(repository);
    if (!repo || typeof html !== 'string' || typeof tag !== 'string' || !tag) return [];
    const prefix = '/' + escapeRegExp(repo.owner) + '/' + escapeRegExp(repo.name) + '/releases/download/';
    const re = new RegExp(prefix + '([^"\'?#<>\\s]+)', 'gi');
    const names = [];
    let match;
    while ((match = re.exec(html)) !== null) {
        const rest = match[1];
        const slash = rest.indexOf('/');
        if (slash <= 0 || slash >= rest.length - 1) continue;
        let assetTag;
        let assetName;
        try {
            assetTag = decodeURIComponent(rest.slice(0, slash));
            assetName = decodeURIComponent(rest.slice(slash + 1));
        } catch (_) {
            continue;
        }
        if (assetTag !== tag || !assetName) continue;
        if (names.indexOf(assetName) < 0) names.push(assetName);
    }
    return names;
}

function compareVersions(left, right) {
    const a = left.split('.').map(Number);
    const b = right.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

function legacyAssetVersions(assetNames) {
    const versions = {};
    (Array.isArray(assetNames) ? assetNames : []).forEach(name => {
        const match = /^([a-z0-9][a-z0-9_-]{0,63})@(\d+\.\d+\.\d+)\.tgz$/.exec(name);
        if (!match) return;
        const id = match[1];
        const version = match[2];
        if (!versions[id] || compareVersions(version, versions[id]) > 0) versions[id] = version;
    });
    return versions;
}

function parseLegacyStoreCatalog(text, versions) {
    const data = parseJson(text);
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        !data.apps || typeof data.apps !== 'object' || Array.isArray(data.apps)) {
        return { ok: false, code: 'invalid_manifest', applications: [], tools: [], errors: [] };
    }
    const applications = [];
    const errors = [];
    Object.keys(data.apps).forEach(id => {
        const meta = data.apps[id];
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
            errors.push({ path: LEGACY_RELEASE_STORE_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        if (!PACKAGE_ID_RE.test(id)) {
            errors.push({ path: LEGACY_RELEASE_STORE_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        const key = applicationKeyForId(id);
        if (!key) {
            errors.push({ path: LEGACY_RELEASE_STORE_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        const title = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : '';
        const description = typeof meta.description === 'string' && meta.description.trim()
            ? meta.description.trim() : title;
        if (!title || !description) {
            errors.push({ path: LEGACY_RELEASE_STORE_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        const app = {
            key: key,
            packageId: id,
            title: title,
            description: description
        };
        if (versions && typeof versions[id] === 'string' && SEMVER_RE.test(versions[id])) {
            app.version = versions[id];
        }
        const compatibility = manifestCompatibility(meta);
        if (compatibility) app.compatibility = compatibility;
        applications.push(app);
    });
    return { ok: true, applications: applications, tools: [], errors: errors };
}

function parseReleaseCatalog(text) {
    const data = parseJson(text);
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.schema !== 2 ||
        !Array.isArray(data.components)) {
        return { ok: false, code: 'invalid_manifest', applications: [], tools: [], errors: [] };
    }
    const applications = [];
    const tools = [];
    const errors = [];
    const seen = new Set();
    const seenTools = new Set();
    data.components.forEach((component, index) => {
        if (!component || typeof component !== 'object' || Array.isArray(component)) {
            errors.push({ path: RELEASE_CATALOG_FILE + '#components[' + index + ']', code: 'invalid_application_manifest' });
            return;
        }
        if (component.kind === 'tool') {
            const toolId = typeof component.id === 'string' ? component.id.trim() : '';
            if (!toolId || !PACKAGE_ID_RE.test(toolId)) {
                errors.push({ path: RELEASE_CATALOG_FILE + '#components[' + index + ']', code: 'invalid_component_manifest' });
                return;
            }
            if (seenTools.has(toolId)) {
                errors.push({ path: RELEASE_CATALOG_FILE + '#' + toolId, code: 'duplicate_component_id' });
                return;
            }
            seenTools.add(toolId);
            tools.push(toolRecord(component, component));
            return;
        }
        if (component.kind !== 'app') return;
        const id = typeof component.id === 'string' ? component.id.trim() : '';
        const key = id ? applicationKeyForId(id) : null;
        if (!id || !PACKAGE_ID_RE.test(id) || !key) {
            errors.push({ path: RELEASE_CATALOG_FILE + '#components[' + index + ']', code: 'invalid_application_manifest' });
            return;
        }
        const title = typeof component.title === 'string' ? component.title.trim() : '';
        const description = typeof component.description === 'string' ? component.description.trim() : '';
        if (!title || !description) {
            errors.push({ path: RELEASE_CATALOG_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        if (component.version !== undefined && (typeof component.version !== 'string' || !SEMVER_RE.test(component.version))) {
            errors.push({ path: RELEASE_CATALOG_FILE + '#' + id, code: 'invalid_application_manifest' });
            return;
        }
        if (seen.has(key)) {
            errors.push({ path: id, code: 'duplicate_application_id' });
            return;
        }
        seen.add(key);
        const compatibility = manifestCompatibility(component);
        const app = {
            key: key,
            packageId: id,
            title: title,
            description: description
        };
        if (typeof component.version === 'string') app.version = component.version;
        if (compatibility) app.compatibility = compatibility;
        applications.push(app);
    });
    return { ok: true, applications: applications, tools: tools, errors: errors };
}

const FALLBACK_TOKEN_CASE = Object.freeze({
    carplay: 'CarPlay',
    idrive: 'iDrive',
    bmw: 'BMW',
    mgu: 'MGU',
    hud: 'HUD',
    osa: 'OSA',
    dpf: 'DPF'
});

function fallbackTitleFromDirectory(directoryPath, repository) {
    const parts = String(directoryPath || '').split('/').filter(Boolean);
    const basename = parts.length ? parts[parts.length - 1] : '';
    let tokens = basename.split(/[_-]+/).filter(Boolean);
    const repo = splitRepository(repository);
    if (tokens.length > 1 && repo && tokens[0].toLowerCase() === repo.owner.toLowerCase()) {
        tokens = tokens.slice(1);
    }
    if (tokens.length === 0) return 'Application';
    return tokens.map(token => {
        const lower = token.toLowerCase();
        if (FALLBACK_TOKEN_CASE[lower]) return FALLBACK_TOKEN_CASE[lower];
        return lower.charAt(0).toUpperCase() + lower.slice(1);
    }).join(' ');
}

// Alternative format: apps/*/mgu-app.json (or app/*/mgu-app.json), allowed
// without a root mgu-repo.json. mgu-app.json is not required to carry the
// title/description fields of app.json; the title falls back to the directory.
function parseAlternativeApplicationManifest(text, directoryPath, repository) {
    const data = parseJson(text);
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    const id = typeof data.id === 'string' ? data.id.trim() : '';
    if (!id || !PACKAGE_ID_RE.test(id)) return null;
    const key = applicationKeyForId(id);
    if (!key) return null;
    let title = '';
    if (typeof data.title === 'string' && data.title.trim()) title = data.title.trim();
    else if (typeof data.name === 'string' && data.name.trim()) title = data.name.trim();
    else title = fallbackTitleFromDirectory(directoryPath, repository);
    let description = '';
    if (typeof data.description === 'string' && data.description.trim()) description = data.description.trim();
    else if (typeof data.summary === 'string' && data.summary.trim()) description = data.summary.trim();
    else description = title;
    if (data.version !== undefined && (typeof data.version !== 'string' || !SEMVER_RE.test(data.version))) return null;
    const compatibility = manifestCompatibility(data);
    const app = {
        key: key,
        packageId: id,
        title: title,
        description: description
    };
    if (typeof data.version === 'string') app.version = data.version;
    if (compatibility) app.compatibility = compatibility;
    return app;
}

function defaultFetchText(url, options) {
    const opts = options || {};
    const httpsModule = opts.https || require('https');
    const urlModule = require('url');
    let parsed;
    try {
        parsed = urlModule.parse(url);
    } catch (error) {
        return Promise.reject(error);
    }
    if (!parsed || !parsed.hostname || !parsed.path || parsed.protocol !== 'https:') {
        return Promise.reject(new Error('invalid URL'));
    }
    const timeoutMs = Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
    const cache = parsed.hostname === GITHUB_HOST && opts.cache && typeof opts.cache.get === 'function' ? opts.cache : null;
    const seen = new Set([url]);
    const token = typeof opts.token === 'string' && opts.token.trim() ? opts.token.trim() : '';

    function fetchOnce(targetUrl, targetParsed, redirectsLeft) {
        const requestOptions = {
            hostname: targetParsed.hostname,
            port: targetParsed.port || 443,
            path: targetParsed.path,
            method: 'GET',
            agent: false,
            headers: {
                'User-Agent': USER_AGENT,
                'Accept': targetParsed.hostname === GITHUB_HOST ? 'application/vnd.github+json' : '*/*'
            }
        };
        if (token && (targetParsed.hostname === GITHUB_HOST || targetParsed.hostname === GITHUB_WEB_HOST)) {
            requestOptions.headers.Authorization = 'Bearer ' + token;
        }
        if (typeof opts.lookup === 'function') requestOptions.lookup = opts.lookup;
        const useCache = !!cache && targetUrl === url;
        const cached = useCache ? cache.get(url) : null;
        if (cached && cached.etag) requestOptions.headers['If-None-Match'] = cached.etag;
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
            let req;
            try {
                req = httpsModule.request(requestOptions, response => {
                    const status = response && response.statusCode;
                    if (status === 304 && cached && typeof cached.body === 'string') {
                        finish(null, cached.body);
                        return;
                    }
                    if (!response || typeof response.on !== 'function') {
                        finish(new Error('GitHub response unavailable'));
                        return;
                    }
                    if (REDIRECT_STATUSES.indexOf(status) >= 0) {
                        const location = response.headers && typeof response.headers.location === 'string' ? response.headers.location : '';
                        if (typeof response.resume === 'function') response.resume();
                        if (!location || redirectsLeft <= 0) {
                            finish(new Error('GitHub redirect limit reached'));
                            return;
                        }
                        let nextUrl;
                        let nextParsed;
                        try {
                            nextUrl = urlModule.resolve(targetUrl, location);
                            nextParsed = urlModule.parse(nextUrl);
                        } catch (error) {
                            finish(error);
                            return;
                        }
                        if (!nextParsed || nextParsed.protocol !== 'https:' || !nextParsed.hostname) {
                            finish(new Error('GitHub redirect must stay on HTTPS'));
                            return;
                        }
                        if (seen.has(nextUrl)) {
                            finish(new Error('GitHub redirect loop'));
                            return;
                        }
                        seen.add(nextUrl);
                        if (timer !== null) clearTimeout(timer);
                        timer = null;
                        fetchOnce(nextUrl, nextParsed, redirectsLeft - 1).then(
                            value => finish(null, value),
                            error => finish(error)
                        );
                        return;
                    }
                    if (typeof status !== 'number' || status < 200 || status >= 300) {
                        if (status === 404 && useCache && typeof cache.remove === 'function') cache.remove(url);
                        if (typeof response.resume === 'function') response.resume();
                        const error = new Error('GitHub request failed (HTTP ' + status + ')');
                        error.status = status;
                        finish(error);
                        return;
                    }
                    let body = '';
                    let overflow = false;
                    if (typeof response.setEncoding === 'function') response.setEncoding('utf8');
                    response.on('data', chunk => {
                        if (overflow) return;
                        body += String(chunk);
                        if (body.length > MAX_TEXT_CHARS) {
                            overflow = true;
                            body = '';
                        }
                    });
                    response.on('end', () => {
                        if (overflow) {
                            const error = new Error('GitHub response is too large');
                            error.code = 'too_large';
                            finish(error);
                            return;
                        }
                        const etag = response.headers && typeof response.headers.etag === 'string' ? response.headers.etag : '';
                        if (etag && useCache && typeof cache.set === 'function') cache.set(url, etag, body);
                        finish(null, body);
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
            timer = setTimeout(() => {
                const error = new Error('GitHub request timed out');
                error.code = 'ETIMEDOUT';
                finish(error);
                try { req.destroy(); } catch (_) { /* ignored */ }
            }, timeoutMs);
            req.end();
        });
    }

    return fetchOnce(url, parsed, MAX_REDIRECTS);
}

function isTransientFetchError(error) {
    if (!error) return true;
    if (error.code === 'too_large') return false;
    if (typeof error.status === 'number' && error.status >= 400 && error.status < 500 && error.status !== 429) {
        return false;
    }
    return true;
}

async function fetchTextWithRetry(fetchText, url, fetchOptions, attempts) {
    const limit = attempts || 3;
    let lastError = null;
    for (let attempt = 0; attempt < limit; attempt++) {
        try {
            return await fetchText(url, fetchOptions);
        } catch (error) {
            lastError = error;
            if (!isTransientFetchError(error) || attempt === limit - 1) throw error;
            await new Promise(resolve => setTimeout(resolve, 120));
        }
    }
    throw lastError;
}

function mapWithConcurrency(items, limit, worker) {
    return new Promise(resolve => {
        const results = new Array(items.length);
        let cursor = 0;
        let active = 0;
        let completed = 0;
        if (!items.length) {
            resolve(results);
            return;
        }
        function next() {
            while (active < limit && cursor < items.length) {
                const index = cursor++;
                active++;
                Promise.resolve().then(() => worker(items[index], index)).then(value => {
                    results[index] = value;
                }, () => {
                    results[index] = null;
                }).then(() => {
                    active--;
                    completed++;
                    if (completed === items.length) resolve(results);
                    else next();
                });
            }
        }
        next();
    });
}

async function fetchDirectoryEntries(repository, branch, directory, fetchText, fetchOptions) {
    const url = contentsUrl(repository, branch, directory);
    try {
        const text = await fetchTextWithRetry(fetchText, url, fetchOptions);
        const data = parseJson(text);
        if (!Array.isArray(data)) {
            return { ok: false, code: 'invalid_listing', error: new Error('invalid directory listing') };
        }
        return { ok: true, entries: data };
    } catch (error) {
        const status = error && error.status;
        if (status === 403 || status === 429) {
            // GitHub REST API rate limit: fall back to the live repository tree
            // page (still the GitHub repository URL, never cached/stale data).
            const fallbackUrl = treePageUrl(repository, branch, directory);
            if (fallbackUrl) {
                try {
                    const html = await fetchTextWithRetry(fetchText, fallbackUrl, fetchOptions);
                    const htmlDirectories = parseTreePageDirectories(html);
                    if (Array.isArray(htmlDirectories)) {
                        return { ok: true, entries: htmlDirectories.map(entryPath => ({ path: entryPath, type: 'dir' })) };
                    }
                } catch (_) { /* keep the original error below */ }
            }
        }
        return { ok: false, code: status === 404 ? 'not_found' : 'listing_unavailable', error: error };
    }
}

async function readDirectoryApplicationManifest(repository, branch, dirPath, manifestOverride, fetchText, fetchOptions, errors) {
    if (manifestOverride) {
        const overridePath = dirPath + '/' + manifestOverride;
        try {
            const text = await fetchTextWithRetry(fetchText, rawUrl(repository.repo, branch, overridePath), fetchOptions);
            const app = manifestOverride === ALTERNATIVE_MANIFEST
                ? parseAlternativeApplicationManifest(text, dirPath, repository.repo)
                : parseApplicationManifest(text);
            if (!app) {
                errors.push({ path: overridePath, code: 'invalid_application_manifest' });
                return null;
            }
            app.repositoryKey = repository.key;
            return { app: app, manifest: manifestOverride };
        } catch (error) {
            errors.push({
                path: overridePath,
                code: error && error.status === 404 ? 'application_manifest_missing' : 'application_manifest_unavailable'
            });
            return null;
        }
    }
    const alternativePath = dirPath + '/' + ALTERNATIVE_MANIFEST;
    try {
        const text = await fetchTextWithRetry(fetchText, rawUrl(repository.repo, branch, alternativePath), fetchOptions);
        const app = parseAlternativeApplicationManifest(text, dirPath, repository.repo);
        if (!app) {
            errors.push({ path: alternativePath, code: 'invalid_application_manifest' });
            return null;
        }
        app.repositoryKey = repository.key;
        return { app: app, manifest: ALTERNATIVE_MANIFEST };
    } catch (error) {
        if (!error || error.status !== 404) {
            errors.push({ path: alternativePath, code: 'application_manifest_unavailable' });
            return null;
        }
    }
    // Approved fallback for repositories without mgu-repo.json/mgu-app.json:
    // standard app.json directly under apps/* (strict standard validation).
    const standardPath = dirPath + '/' + DEFAULT_APP_MANIFEST;
    try {
        const text = await fetchTextWithRetry(fetchText, rawUrl(repository.repo, branch, standardPath), fetchOptions);
        const app = parseApplicationManifest(text);
        if (!app) {
            errors.push({ path: standardPath, code: 'invalid_application_manifest' });
            return null;
        }
        app.repositoryKey = repository.key;
        return { app: app, manifest: DEFAULT_APP_MANIFEST };
    } catch (error) {
        errors.push({
            path: standardPath,
            code: error && error.status === 404 ? 'application_manifest_missing' : 'application_manifest_unavailable'
        });
        return null;
    }
}

function collectDiscoveredApplications(discovered, errors) {
    const applications = [];
    const seen = new Set();
    const manifestsUsed = new Set();
    discovered.forEach(entry => {
        if (!entry || !entry.app) return;
        const app = entry.app;
        if (seen.has(app.key)) {
            errors.push({ path: app.key, code: 'duplicate_application_id' });
            return;
        }
        seen.add(app.key);
        manifestsUsed.add(entry.manifest);
        applications.push(app);
    });
    let manifestFile = ALTERNATIVE_MANIFEST;
    let format = 'mgu-app';
    if (manifestsUsed.size === 1 && manifestsUsed.has(DEFAULT_APP_MANIFEST)) {
        manifestFile = DEFAULT_APP_MANIFEST;
        format = 'app-json';
    } else if (manifestsUsed.size > 1) {
        manifestFile = ALTERNATIVE_MANIFEST + '/' + DEFAULT_APP_MANIFEST;
        format = 'mixed';
    }
    return { applications: applications, manifestFile: manifestFile, format: format };
}

async function discoverNestedApplications(repository, branch, fetchText, fetchOptions) {
    // Explicit nested layout support: <top>/app/<application>/mgu-app.json
    // (or app.json). Depth is fixed and only component-like top directories
    // that actually contain an `app` child are inspected.
    const root = await fetchDirectoryEntries(repository.repo, branch, '', fetchText, fetchOptions);
    if (!root.ok) return null;
    const topDirectories = root.entries
        .filter(entry => entry && (entry.type === 'dir' || entry.contentType === 'directory') &&
            typeof entry.path === 'string' && entry.path.indexOf('/') < 0 && entry.path.charAt(0) !== '.')
        .map(entry => entry.path)
        .sort()
        .slice(0, 16);
    if (topDirectories.length === 0) return null;
    const appLists = await mapWithConcurrency(topDirectories, 4, async top => {
        const listing = await fetchDirectoryEntries(repository.repo, branch, top + '/app', fetchText, fetchOptions);
        if (!listing.ok) return [];
        const prefix = top + '/app/';
        return listing.entries
            .filter(entry => entry && (entry.type === 'dir' || entry.contentType === 'directory') &&
                typeof entry.path === 'string' && entry.path.indexOf(prefix) === 0 &&
                entry.path.slice(prefix.length).length > 0 && entry.path.slice(prefix.length).indexOf('/') < 0)
            .map(entry => entry.path);
    });
    const directories = [];
    const seen = new Set();
    appLists.forEach(list => list.forEach(dirPath => {
        if (!seen.has(dirPath)) {
            seen.add(dirPath);
            directories.push(dirPath);
        }
    }));
    directories.sort();
    if (directories.length === 0) return null;
    const errors = [];
    const discovered = await mapWithConcurrency(directories, 4, async dirPath => {
        return readDirectoryApplicationManifest(repository, branch, dirPath, null, fetchText, fetchOptions, errors);
    });
    const collected = collectDiscoveredApplications(discovered, errors);
    return {
        ok: true,
        code: 'ok',
        manifest: {
            repository: repository.repo,
            branch: branch,
            format: collected.format,
            path: '*/app/*',
            manifest: collected.manifestFile,
            mguHmi: []
        },
        applications: collected.applications,
        count: collected.applications.length,
        tools: [],
        toolCount: 0,
        errors: errors
    };
}

async function readToolComponent(repository, branch, component, fetchText, fetchOptions) {
    const manifestFile = component.manifest || 'component.json';
    let data = null;
    try {
        const text = await fetchTextWithRetry(fetchText,
            rawUrl(repository.repo, branch, component.path + '/' + manifestFile), fetchOptions);
        data = parseJson(text);
    } catch (_) {
        data = null;
    }
    return toolRecord(component, data);
}

async function discoverComponentApplications(repository, branch, components, tools, fetchText, fetchOptions) {
    const errors = [];
    const discovered = await mapWithConcurrency(components, 4, async component => {
        const entry = await readDirectoryApplicationManifest(repository, branch, component.path, component.manifest,
            fetchText, fetchOptions, errors);
        if (entry && entry.app && !entry.app.compatibility && Array.isArray(component.mguHmi) && component.mguHmi.length > 0) {
            entry.app.compatibility = component.mguHmi.join(', ');
        }
        return entry;
    });
    const collected = collectDiscoveredApplications(discovered, errors);
    const toolRecords = (Array.isArray(tools) ? tools : []).map(component => toolRecord(component, component));
    return {
        ok: true,
        code: 'ok',
        manifest: {
            repository: repository.repo,
            branch: branch,
            format: collected.format,
            path: 'components',
            manifest: collected.manifestFile,
            mguHmi: []
        },
        applications: collected.applications,
        count: collected.applications.length,
        tools: toolRecords,
        toolCount: toolRecords.length,
        errors: errors
    };
}

async function discoverAlternativeApplications(repository, branch, fetchText, fetchOptions) {
    let entries = null;
    let baseUsed = null;
    let failureCode = 'manifest_missing';
    for (const base of ALTERNATIVE_BASES) {
        const listing = await fetchDirectoryEntries(repository.repo, branch, base, fetchText, fetchOptions);
        if (listing.ok) {
            if (listing.entries.length > 0) {
                entries = listing.entries;
                baseUsed = base;
                break;
            }
            if (entries === null) {
                entries = listing.entries;
                baseUsed = base;
            }
            continue;
        }
        if (listing.code === 'not_found') continue;
        if (failureCode === 'manifest_missing') failureCode = listing.code;
    }
    if (entries === null) {
        const nested = await discoverNestedApplications(repository, branch, fetchText, fetchOptions);
        if (nested) return nested;
        return { ok: false, code: failureCode, applications: [], count: null, tools: [], toolCount: null, errors: [] };
    }
    const prefix = baseUsed + '/';
    const directories = entries
        .filter(entry => entry && (entry.type === 'dir' || entry.contentType === 'directory') &&
            typeof entry.path === 'string' && entry.path.indexOf(prefix) === 0 &&
            entry.path.slice(prefix.length).length > 0 && entry.path.slice(prefix.length).indexOf('/') < 0)
        .map(entry => entry.path)
        .sort();
    const errors = [];
    const discovered = await mapWithConcurrency(directories, 4, async dirPath => {
        return readDirectoryApplicationManifest(repository, branch, dirPath, null, fetchText, fetchOptions, errors);
    });
    const collected = collectDiscoveredApplications(discovered, errors);
    return {
        ok: true,
        code: 'ok',
        manifest: {
            repository: repository.repo,
            branch: branch,
            format: collected.format,
            path: prefix + '*',
            manifest: collected.manifestFile,
            mguHmi: []
        },
        applications: collected.applications,
        count: collected.applications.length,
        tools: [],
        toolCount: 0,
        errors: errors
    };
}

async function discoverReleaseCatalogApplications(repository, branch, fetchText, fetchOptions) {
    const catalogUrl = releaseCatalogUrl(repository.repo);
    const manifest = {
        repository: repository.repo,
        branch: branch,
        format: 'release-catalog',
        tag: RELEASE_CATALOG_TAG,
        path: 'releases/download/' + RELEASE_CATALOG_TAG + '/' + RELEASE_CATALOG_FILE,
        manifest: RELEASE_CATALOG_FILE,
        mguHmi: []
    };
    if (!catalogUrl) return { ok: false, code: 'invalid_repository', applications: [], count: null, tools: [], toolCount: null, errors: [], manifest: manifest };
    let text;
    try {
        text = await fetchTextWithRetry(fetchText, catalogUrl, fetchOptions);
    } catch (error) {
        const status = error && error.status;
        return {
            ok: false,
            code: status === 404 ? 'manifest_missing' : 'manifest_unavailable',
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: [],
            manifest: manifest,
            error: String(error && error.message || error)
        };
    }
    const parsed = parseReleaseCatalog(text);
    if (!parsed.ok) {
        return {
            ok: false,
            code: parsed.code,
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: parsed.errors,
            manifest: manifest
        };
    }
    parsed.applications.forEach(app => {
        app.repositoryKey = repository.key;
    });
    return {
        ok: true,
        code: 'ok',
        manifest: manifest,
        applications: parsed.applications,
        count: parsed.applications.length,
        tools: parsed.tools || [],
        toolCount: (parsed.tools || []).length,
        errors: parsed.errors
    };
}

async function discoverRootCatalogApplications(repository, branch, fetchText, fetchOptions) {
    const catalogUrl = rawUrl(repository.repo, branch, RELEASE_CATALOG_FILE);
    const manifest = {
        repository: repository.repo,
        branch: branch,
        format: 'root-catalog',
        path: RELEASE_CATALOG_FILE,
        manifest: RELEASE_CATALOG_FILE,
        mguHmi: []
    };
    function fail(code, error) {
        return {
            ok: false,
            code: code,
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: [],
            manifest: manifest,
            error: String(error && error.message || error || '')
        };
    }
    if (!catalogUrl) return fail('invalid_repository', null);
    let text;
    try {
        text = await fetchTextWithRetry(fetchText, catalogUrl, fetchOptions);
    } catch (error) {
        return fail(error && error.status === 404 ? 'manifest_missing' : 'manifest_unavailable', error);
    }
    const parsed = parseReleaseCatalog(text);
    if (!parsed.ok) {
        return {
            ok: false,
            code: parsed.code,
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: parsed.errors,
            manifest: manifest
        };
    }
    parsed.applications.forEach(app => {
        app.repositoryKey = repository.key;
    });
    return {
        ok: true,
        code: 'ok',
        manifest: manifest,
        applications: parsed.applications,
        count: parsed.applications.length,
        tools: parsed.tools || [],
        toolCount: (parsed.tools || []).length,
        errors: parsed.errors
    };
}

async function discoverLegacyReleaseApplications(repository, branch, fetchText, fetchOptions) {
    const repo = splitRepository(repository.repo);
    const manifest = {
        repository: repository.repo,
        branch: branch,
        format: 'mgu-store-release',
        tag: null,
        path: null,
        manifest: LEGACY_RELEASE_STORE_FILE,
        mguHmi: []
    };
    function fail(code, error) {
        return {
            ok: false,
            code: code,
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: [],
            manifest: manifest,
            error: String(error && error.message || error || '')
        };
    }
    if (!repo) return fail('invalid_repository', null);
    const base = 'https://' + GITHUB_WEB_HOST + '/' + encodeURIComponent(repo.owner) + '/' + encodeURIComponent(repo.name);
    let releasesHtml;
    try {
        releasesHtml = await fetchTextWithRetry(fetchText, base + '/releases', fetchOptions);
    } catch (error) {
        return fail(error && error.status === 404 ? 'manifest_missing' : 'manifest_unavailable', error);
    }
    const tags = extractReleaseTagsFromHtml(releasesHtml, repository.repo);
    if (tags.length === 0) return fail('manifest_missing', null);
    const tag = tags[0];
    manifest.tag = tag;
    manifest.path = 'releases/download/' + tag + '/' + LEGACY_RELEASE_STORE_FILE;
    let storeText;
    try {
        storeText = await fetchTextWithRetry(fetchText,
            base + '/releases/download/' + encodeURIComponent(tag) + '/' + LEGACY_RELEASE_STORE_FILE, fetchOptions);
    } catch (error) {
        return fail(error && error.status === 404 ? 'manifest_missing' : 'manifest_unavailable', error);
    }
    let assetNames = [];
    try {
        const assetsHtml = await fetchTextWithRetry(fetchText,
            base + '/releases/expanded_assets/' + encodeURIComponent(tag), fetchOptions);
        assetNames = extractReleaseAssetNamesFromHtml(assetsHtml, repository.repo, tag);
    } catch (_) {
        assetNames = [];
    }
    const parsed = parseLegacyStoreCatalog(storeText, legacyAssetVersions(assetNames));
    if (!parsed.ok) {
        return {
            ok: false,
            code: parsed.code,
            applications: [],
            count: null,
            tools: [],
            toolCount: null,
            errors: parsed.errors,
            manifest: manifest
        };
    }
    parsed.applications.forEach(app => {
        app.repositoryKey = repository.key;
    });
    return {
        ok: true,
        code: 'ok',
        manifest: manifest,
        applications: parsed.applications,
        count: parsed.applications.length,
        tools: parsed.tools || [],
        toolCount: 0,
        errors: parsed.errors
    };
}

async function discoverRepositoryApplications(repository, options) {
    const opts = options || {};
    function fail(code, extra) {
        return Object.assign({ ok: false, code: code, applications: [], count: null, tools: [], toolCount: null, errors: [] }, extra || {});
    }
    if (!repository || repository.type !== 'github') return fail('not_github');
    const repoParts = splitRepository(repository.repo);
    if (!repoParts) return fail('invalid_repository');
    const branch = typeof opts.branch === 'string' && opts.branch.trim() ? opts.branch.trim() : branchFor(repository);
    const fetchText = typeof opts.fetchText === 'function' ? opts.fetchText : defaultFetchText;
    const fetchOptions = {
        timeoutMs: opts.timeoutMs,
        lookup: opts.lookup,
        https: opts.https,
        cache: opts.cache,
        token: opts.token
    };
    if (repository.channel === 'releases') {
        const releaseResult = await discoverReleaseCatalogApplications(repository, branch, fetchText, fetchOptions);
        if (releaseResult.ok || releaseResult.code !== 'manifest_missing') return releaseResult;
    }
    const meta = { repository: repository.repo, branch: branch };
    let manifestText;
    try {
        manifestText = await fetchTextWithRetry(fetchText, rawUrl(repository.repo, branch, MANIFEST_FILE), fetchOptions);
    } catch (error) {
        if (error && error.status === 404) {
            // No standard mgu-repo.json: try the schema 2 root catalog.json.
            const rootCatalog = await discoverRootCatalogApplications(repository, branch, fetchText, fetchOptions);
            if (rootCatalog.ok || rootCatalog.code !== 'manifest_missing') return rootCatalog;
            if (repository.channel === 'releases') {
                const legacy = await discoverLegacyReleaseApplications(repository, branch, fetchText, fetchOptions);
                if (legacy.ok || legacy.code !== 'manifest_missing') return legacy;
            }
            // No standard mgu-repo.json: try the alternative mgu-app.json layout.
            return discoverAlternativeApplications(repository, branch, fetchText, fetchOptions);
        }
        return fail('manifest_unavailable', {
            manifest: meta,
            error: String(error && error.message || error)
        });
    }
    const parsed = parseManifest(manifestText);
    if (!parsed.ok) return fail(parsed.code, { manifest: meta });
    if (parsed.kind === 'components') {
        return discoverComponentApplications(repository, branch, parsed.components, parsed.tools, fetchText, fetchOptions);
    }
    const plan = planApplicationDirectories(parsed.apps.path);
    if (!plan) return fail('invalid_manifest', { manifest: meta });
    const listingResult = await fetchDirectoryEntries(repository.repo, branch, plan.base, fetchText, fetchOptions);
    if (!listingResult.ok) {
        return fail(listingResult.code === 'not_found' ? 'apps_path_missing' : listingResult.code, {
            manifest: { repository: repository.repo, branch: branch, path: parsed.apps.path },
            error: String(listingResult.error && listingResult.error.message || 'listing unavailable')
        });
    }
    const listing = listingResult.entries;
    const excluded = new Set(parsed.apps.exclude || []);
    const directories = listing
        .filter(entry => entry && (entry.type === 'dir' || entry.contentType === 'directory') &&
            typeof entry.path === 'string' && plan.match(entry.path) &&
            !excluded.has(entry.path) && !excluded.has(entry.path.split('/').pop()))
        .map(entry => entry.path)
        .sort();

    const errors = [];
    const discovered = await mapWithConcurrency(directories, 4, async dirPath => {
        const manifestPath = dirPath + '/' + parsed.apps.manifest;
        try {
            const text = await fetchTextWithRetry(fetchText, rawUrl(repository.repo, branch, manifestPath), fetchOptions);
            const app = parseApplicationManifest(text);
            if (!app) {
                errors.push({ path: manifestPath, code: 'invalid_application_manifest' });
                return null;
            }
            app.repositoryKey = repository.key;
            return app;
        } catch (error) {
            errors.push({
                path: manifestPath,
                code: error && error.status === 404 ? 'application_manifest_missing' : 'application_manifest_unavailable'
            });
            return null;
        }
    });
    const componentApps = (Array.isArray(parsed.componentApps) ? parsed.componentApps : [])
        .filter(component => !excluded.has(component.path) && !excluded.has(component.path.split('/').pop()));
    const componentDiscovered = await mapWithConcurrency(componentApps, 4, async component => {
        const entry = await readDirectoryApplicationManifest(repository, branch, component.path, component.manifest,
            fetchText, fetchOptions, errors);
        if (entry && entry.app && !entry.app.compatibility && Array.isArray(component.mguHmi) && component.mguHmi.length > 0) {
            entry.app.compatibility = component.mguHmi.join(', ');
        }
        return entry;
    });
    const applications = [];
    const seen = new Set();
    discovered.concat(componentDiscovered.map(entry => entry && entry.app ? entry.app : null)).forEach(app => {
        if (!app) return;
        if (seen.has(app.key)) {
            errors.push({ path: app.key, code: 'duplicate_application_id' });
            return;
        }
        seen.add(app.key);
        applications.push(app);
    });
    const tools = await mapWithConcurrency(Array.isArray(parsed.tools) ? parsed.tools : [], 4, async component => {
        return readToolComponent(repository, branch, component, fetchText, fetchOptions);
    });
    return {
        ok: true,
        code: 'ok',
        manifest: {
            repository: repository.repo,
            branch: branch,
            path: parsed.apps.path,
            manifest: parsed.apps.manifest,
            exclude: parsed.apps.exclude.slice(),
            mguHmi: parsed.apps.mguHmi.slice()
        },
        applications: applications,
        count: applications.length,
        tools: tools.filter(Boolean),
        toolCount: tools.filter(Boolean).length,
        errors: errors
    };
}

async function discoverRepositories(repositories, options) {
    const opts = options || {};
    const requested = Number.isFinite(opts.concurrency) && opts.concurrency > 0 ? Math.floor(opts.concurrency) : DEFAULT_CONCURRENCY;
    const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, requested));
    const results = {};
    const jobs = [];
    (Array.isArray(repositories) ? repositories : []).forEach(repository => {
        if (!repository || typeof repository.key !== 'string' || !repository.key) return;
        if (results[repository.key]) return;
        results[repository.key] = null;
        jobs.push(repository);
    });
    let cursor = 0;
    async function worker() {
        while (true) {
            const repository = jobs[cursor++];
            if (!repository) return;
            let result;
            try {
                result = await discoverRepositoryApplications(repository, opts);
            } catch (error) {
                result = {
                    ok: false,
                    code: 'discovery_error',
                    applications: [],
                    count: null,
                    tools: [],
                    toolCount: null,
                    errors: [],
                    error: String(error && error.message || error)
                };
            }
            results[repository.key] = result;
            if (typeof opts.onResult === 'function') {
                try { opts.onResult(repository, result); } catch (_) { /* ignored */ }
            }
        }
    }
    const workers = [];
    for (let index = 0; index < Math.min(concurrency, jobs.length); index++) workers.push(worker());
    await Promise.all(workers);
    return results;
}

module.exports = {
    DEFAULT_TIMEOUT_MS,
    DEFAULT_CONCURRENCY,
    MAX_CONCURRENCY,
    MANIFEST_FILE,
    RELEASE_CATALOG_TAG,
    RELEASE_CATALOG_FILE,
    LEGACY_RELEASE_STORE_FILE,
    parseManifest,
    parseReleaseCatalog,
    parseLegacyStoreCatalog,
    releaseCatalogUrl,
    extractReleaseTagsFromHtml,
    extractReleaseAssetNamesFromHtml,
    planApplicationDirectories,
    parseApplicationManifest,
    parseAlternativeApplicationManifest,
    fallbackTitleFromDirectory,
    rawUrl,
    contentsUrl,
    treePageUrl,
    parseTreePageDirectories,
    branchFor,
    defaultFetchText,
    discoverRepositoryApplications,
    discoverRepositories
};
