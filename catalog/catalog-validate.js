'use strict';

// Catalog schema validation for the Repo Monitor.
//
// Mirrors the catalog validation of apps/mgu-directory/catalog.js in the
// BMRMODZ DEV repository (bmrmodzdev). The published catalog/catalog.json is
// validated with this module before it is written, so Repo Explorer always
// receives a catalog it accepts with its strict schema.

const SCHEMA_VERSION = 1;

const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PACKAGE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const CHANNEL_RE = /^(releases|tags|branch|branch:[A-Za-z0-9._][A-Za-z0-9._/-]{0,199})$/;
const HTTPS_RE = /^https:\/\/[^/\s]+\/\S*$/;
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const ASSET_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.png$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const CATALOG_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const CATALOG_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

const LABEL_IDS = Object.freeze([
    'app',
    'root_tool',
    'changes_car',
    'internet',
    'car_tested',
    'not_car_tested',
    'unknown_test',
    'no_source'
]);

const CATEGORY_IDS = Object.freeze([
    'instrument_cluster_hud',
    'driving_data_diagnostics',
    'media_streaming',
    'games',
    'vehicle_functions'
]);

const CATALOG_FIELDS = [
    'schemaVersion', 'catalogId', 'catalogVersion', 'publishedAt',
    'development', 'repositories', 'applications'
];
const REPOSITORY_FIELDS = ['key', 'type', 'repo', 'channel', 'url', 'title', 'description', 'stars', 'updatedAt', 'labels', 'categories'];
const APPLICATION_FIELDS = [
    'key', 'repositoryKey', 'packageId', 'title', 'description',
    'version', 'compatibility', 'icon', 'screenshots'
];

function isLabelId(id) {
    return typeof id === 'string' && LABEL_IDS.indexOf(id) >= 0;
}

function isCategoryId(id) {
    return typeof id === 'string' && CATEGORY_IDS.indexOf(id) >= 0;
}

function isPlainObject(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

function has(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}

function isHttpsCatalogUrl(value) {
    if (typeof value !== 'string' || !HTTPS_RE.test(value)) return false;
    const rest = value.slice('https://'.length);
    const slash = rest.indexOf('/');
    const authority = slash < 0 ? rest : rest.slice(0, slash);
    return authority.length > 0 && authority.indexOf('@') < 0;
}

function checkUnknownFields(object, allowed, label, errors) {
    Object.keys(object).forEach(key => {
        if (allowed.indexOf(key) < 0) errors.push(label + '.' + key + ' is not a catalog field');
    });
}

function validateCatalog(raw) {
    const errors = [];
    if (!isPlainObject(raw)) return ['catalog must be an object'];
    checkUnknownFields(raw, CATALOG_FIELDS, 'catalog', errors);
    if (raw.schemaVersion !== SCHEMA_VERSION) errors.push('catalog.schemaVersion must be ' + SCHEMA_VERSION);
    if (has(raw, 'catalogId') && (typeof raw.catalogId !== 'string' || !CATALOG_ID_RE.test(raw.catalogId))) {
        errors.push('catalog.catalogId must be a lower-case catalog identifier');
    }
    if (has(raw, 'catalogVersion') && (typeof raw.catalogVersion !== 'string' || !CATALOG_VERSION_RE.test(raw.catalogVersion))) {
        errors.push('catalog.catalogVersion must be a non-empty version string');
    }
    if (has(raw, 'publishedAt') && (typeof raw.publishedAt !== 'string' ||
        !TIMESTAMP_RE.test(raw.publishedAt) || !Number.isFinite(Date.parse(raw.publishedAt)))) {
        errors.push('catalog.publishedAt must be an ISO 8601 UTC timestamp');
    }
    if (typeof raw.development !== 'boolean') errors.push('catalog.development must be a boolean');
    if (!Array.isArray(raw.repositories)) errors.push('catalog.repositories must be an array');
    if (!Array.isArray(raw.applications)) errors.push('catalog.applications must be an array');
    if (!Array.isArray(raw.repositories) || !Array.isArray(raw.applications)) return errors;

    const repositoryKeys = new Set();
    raw.repositories.forEach((repo, index) => {
        const label = 'repositories[' + index + ']';
        if (!isPlainObject(repo)) {
            errors.push(label + ' must be an object');
            return;
        }
        checkUnknownFields(repo, REPOSITORY_FIELDS, label, errors);
        if (has(repo, 'category')) {
            errors.push(label + '.category is not allowed; use categories');
        }
        if (!has(repo, 'categories')) {
            errors.push(label + '.categories is required');
        } else if (!Array.isArray(repo.categories)) {
            errors.push(label + '.categories must be an array');
        } else if (repo.categories.length === 0) {
            errors.push(label + '.categories must contain at least one category');
        } else {
            const seenCategories = new Set();
            repo.categories.forEach(entry => {
                if (!isCategoryId(entry)) {
                    errors.push(label + '.categories contains unknown category: ' + String(entry));
                    return;
                }
                if (seenCategories.has(entry)) {
                    errors.push(label + '.categories contains duplicate category: ' + entry);
                    return;
                }
                seenCategories.add(entry);
            });
        }
        if (typeof repo.key !== 'string' || !KEY_RE.test(repo.key)) {
            errors.push(label + '.key must be a lower-case catalog key');
        } else if (repositoryKeys.has(repo.key)) {
            errors.push('duplicate repository key: ' + repo.key);
        } else {
            repositoryKeys.add(repo.key);
        }
        if (!isNonEmptyString(repo.title)) errors.push(label + '.title must be a non-empty string');
        if (!isNonEmptyString(repo.description)) errors.push(label + '.description must be a non-empty string');
        if (has(repo, 'labels')) {
            if (!Array.isArray(repo.labels)) {
                errors.push(label + '.labels must be an array');
            } else {
                const seen = new Set();
                const testing = [];
                repo.labels.forEach(entry => {
                    if (!isLabelId(entry)) {
                        errors.push(label + '.labels contains unknown label: ' + String(entry));
                        return;
                    }
                    if (seen.has(entry)) {
                        errors.push(label + '.labels contains duplicate label: ' + entry);
                        return;
                    }
                    seen.add(entry);
                    if (entry === 'car_tested' || entry === 'not_car_tested' || entry === 'unknown_test') testing.push(entry);
                });
                if (testing.length > 1) {
                    errors.push(label + '.labels must contain at most one testing label');
                }
            }
        }
        if (repo.type === 'github') {
            if (typeof repo.repo !== 'string' || !REPO_RE.test(repo.repo)) {
                errors.push(label + '.repo must be a GitHub <owner>/<repository> identifier');
            }
            if (has(repo, 'url')) errors.push(label + '.url is not allowed for a github repository');
            if (has(repo, 'channel') && (typeof repo.channel !== 'string' || !CHANNEL_RE.test(repo.channel))) {
                errors.push(label + '.channel must be releases, tags, branch or branch:<name>');
            }
            if (has(repo, 'stars') && (!Number.isInteger(repo.stars) || repo.stars < 0)) {
                errors.push(label + '.stars must be a non-negative integer');
            }
            if (has(repo, 'updatedAt') && (typeof repo.updatedAt !== 'string' ||
                !TIMESTAMP_RE.test(repo.updatedAt) || !Number.isFinite(Date.parse(repo.updatedAt)))) {
                errors.push(label + '.updatedAt must be a GitHub ISO 8601 UTC timestamp');
            }
        } else if (repo.type === 'https') {
            if (!isHttpsCatalogUrl(repo.url)) {
                errors.push(label + '.url must be an https:// catalog URL');
            }
            if (has(repo, 'repo')) errors.push(label + '.repo is not allowed for an https repository');
            if (has(repo, 'channel')) errors.push(label + '.channel is not allowed for an https repository');
            if (has(repo, 'stars')) errors.push(label + '.stars is only allowed for a github repository');
            if (has(repo, 'updatedAt')) errors.push(label + '.updatedAt is only allowed for a github repository');
        } else {
            errors.push(label + '.type must be github or https');
        }
    });

    const applicationKeys = new Set();
    raw.applications.forEach((app, index) => {
        const label = 'applications[' + index + ']';
        if (!isPlainObject(app)) {
            errors.push(label + ' must be an object');
            return;
        }
        checkUnknownFields(app, APPLICATION_FIELDS, label, errors);
        if (typeof app.key !== 'string' || !KEY_RE.test(app.key)) {
            errors.push(label + '.key must be a lower-case catalog key');
        } else if (applicationKeys.has(app.key)) {
            errors.push('duplicate application key: ' + app.key);
        } else {
            applicationKeys.add(app.key);
        }
        if (typeof app.repositoryKey !== 'string' || !app.repositoryKey) {
            errors.push(label + '.repositoryKey must name a catalog repository');
        } else if (!repositoryKeys.has(app.repositoryKey)) {
            errors.push(label + '.repositoryKey references unknown repository: ' + app.repositoryKey);
        }
        if (typeof app.packageId !== 'string' || !PACKAGE_ID_RE.test(app.packageId)) {
            errors.push(label + '.packageId is not a valid package id: ' + String(app.packageId));
        }
        if (!isNonEmptyString(app.title)) errors.push(label + '.title must be a non-empty string');
        if (!isNonEmptyString(app.description)) errors.push(label + '.description must be a non-empty string');
        if (has(app, 'version') && (typeof app.version !== 'string' || !SEMVER_RE.test(app.version))) {
            errors.push(label + '.version must be a x.y.z version');
        }
        if (has(app, 'compatibility') && !isNonEmptyString(app.compatibility)) {
            errors.push(label + '.compatibility must be a non-empty string');
        }
        if (has(app, 'icon') && (typeof app.icon !== 'string' || !ASSET_RE.test(app.icon))) {
            errors.push(label + '.icon must be a bundled PNG file name');
        }
        if (has(app, 'screenshots')) {
            if (!Array.isArray(app.screenshots)) {
                errors.push(label + '.screenshots must be an array');
            } else {
                app.screenshots.forEach((file, shotIndex) => {
                    if (typeof file !== 'string' || !ASSET_RE.test(file)) {
                        errors.push(label + '.screenshots[' + shotIndex + '] must be a bundled PNG file name');
                    }
                });
            }
        }
    });

    return errors;
}

module.exports = {
    SCHEMA_VERSION,
    KEY_RE,
    PACKAGE_ID_RE,
    REPO_RE,
    CHANNEL_RE,
    SEMVER_RE,
    LABEL_IDS,
    CATEGORY_IDS,
    isLabelId,
    isCategoryId,
    validateCatalog
};
