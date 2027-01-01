'use strict';

const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { t } = require('./kit/i18n');
const Language = require('./language');
const catalogModule = require('./catalog');
const catalogCacheModule = require('./catalog-cache');
const catalogSyncModule = require('./catalog-sync');
const { create: createBrowser } = require('./browser');
const layout = require('./layout');
const tabSelect = require('./tabs').select;
const { decode: decodePng, rasterRuns } = require('./png');
const images = require('./images').create({ decode: decodePng, rasterRuns: rasterRuns, baseDir: __dirname });
const UpdaterClient = require('./updater-client').UpdaterClient;
const operationJournal = require('./operation-journal');
const installOrchestrator = require('./install-orchestrator');
const installStatus = require('./install-status');
const createSettingsCanvas = require('./kit/settings-canvas');
const notificationTest = require('./notification-test');
const notificationSettingsSync = require('./notification-settings-sync');
const telemetryClient = require('./telemetry-client');
const { LABELS, isLabelId } = require('./labels');
const { FILTERS, filterRepositories, displayText } = require('./categories');
const sorting = require('./sorting');
const availability = require('./availability');
const discovery = require('./discovery');
const githubCacheModule = require('./github-cache');
const appIconsModule = require('./app-icons');
const emojiIcons = require('./emoji-icons');

const W = 1600;
const H = 520;
const INFO = 0;
const CATALOG = 1;
const SETTINGS = 2;
const ADD_REPO = 3;
const ABOUT = 4;
const TABS = ['Info', 'Catalog', 'Settings', 'Recommend repo', 'About'];
const BACK_BUTTON_Y = 474;
const CATALOG_CONTENT_BOTTOM = 460;
const NOTICE = [
    'This application is still in development phase and not ready for public use.',
    'We still working on it and will be available soon.',
    'Thank you'
];
const DESCRIPTION = 'Explore and install applications from curated MGU repositories.';
const INSTALL_INFO = 'Applications are installed through MGU Updater.';
const STORE_CHECK_COLOR = '#3ecf8e';
const ADD_REPO_TITLE = 'Suggest a Repository';
const ADD_REPO_FOUND = 'Found an interesting iDrive project?';
const ADD_REPO_SCAN = 'Scan the QR code and share its GitHub link with us.';
const ADD_REPO_QR_FILE = 'repo_suggestion_qr.png';
const ADD_REPO_QR_SIZE = 200;
const ADD_REPO_STATUS_KEYS = {
    adding: 'Adding repository...',
    added: 'Repository added successfully.',
    existing: 'Repository already exists in Store.',
    failed: 'Failed to add repository.'
};
const RELEASES = [
    ['0.6.23', 'Repository catalog now loads from an external catalog with an offline cache.'],
    ['0.6.22', 'Added privacy-friendly activation telemetry reporting.'],
    ['0.6.21', 'Added the X3 MGU Apps repository to the catalog.'],
    ['0.6.20', 'Added the iDrive 7 Ambient repository to the catalog.'],
    ['0.6.19', 'Added the MGU Store Apps repository to the catalog.'],
    ['0.6.18', 'Added the MGU Games repository to the catalog.'],
    ['0.6.17', 'Added the iDrive Games repository to the catalog.'],
    ['0.6.16', 'Added the BMW Games repository to the catalog.'],
    ['0.6.15', 'Added the Bube Releases repository to the catalog.'],
    ['0.6.14', 'Added the MGU Browser repository to the catalog.'],
    ['0.6.13', 'Added the Moonride repository to the catalog.'],
    ['0.6.12', 'Added the RideWatch repository to the catalog.'],
    ['0.6.11', 'Added the RideTube repository to the catalog.'],
    ['0.6.10', 'Added the iDrive 7 Custom Apps repository to the catalog.'],
    ['0.6.9', 'Added the Mon Vitals iDrive 7 repository to the catalog.'],
    ['0.6.8', 'Added the MGU System Tools repository to the catalog.'],
    ['0.6.7', 'Added the pinguinooo/idrive7-apps repository to the catalog.'],
    ['0.6.6', 'Added the iDrive 7 Apps repository to the catalog.'],
    ['0.6.5', 'Added the BMW Apps repository to the catalog.'],
    ['0.6.4', 'Added the MGU Apps repository to the catalog.'],
    ['0.6.3', 'Added the iDrive Custom Apps repository to the catalog.'],
    ['0.6.2', 'Added emoji indicators to repository categories and labels.'],
    ['0.6.1', 'Added a visual indicator for repositories available in MGU Store.'],
    ['0.6.0', 'Repository list position is now preserved when returning from a repository.'],
    ['0.5.0', 'Repository availability now stays synchronized with MGU Store.'],
    ['0.4.2', 'Fixed caching of external application icons on MGU.'],
    ['0.4.1', 'Fixed external application icon loading across repositories.'],
    ['0.4.0', 'Added the Recommend repo card with a QR code for suggesting repositories and updated the repository catalog.'],
    ['0.3.1', 'Notification Center now manages Repo Explorer notification settings for Cluster and HUD.'],
    ['0.3.0', 'Added application installation through MGU Updater.'],
    ['0.2.0', 'Added offline development catalog with sample repositories and applications.']
];

function drawLabelIcon(cv, id, cx, cy, size) {
    emojiIcons.drawLabel(cv, id, cx, cy, size);
}

function categoryText(id) {
    return displayText(id, t);
}

function sortText(id) {
    return sorting.displayText(id, t);
}

function repositoryOwner(repo) {
    if (!repo || repo.type !== 'github' || typeof repo.repo !== 'string') return '';
    const slash = repo.repo.indexOf('/');
    return slash > 0 ? repo.repo.slice(0, slash) : '';
}

// Same vector sort icon as MGU Store's header sort control: a down arrow on
// the left beside an up arrow on the right.
function drawSortIcon(cv, cx, cy, size, color) {
    const k = size / 24;
    const pt = function (x, y) { return [cx + (x - 12) * k, cy + (y - 12) * k]; };
    const width = 2.5 * k;
    cv.polyline([pt(7.4, 4), pt(7.4, 19)], width, color);
    cv.polyline([pt(3.4, 14.8), pt(7.4, 19), pt(11.4, 14.8)], width, color);
    cv.polyline([pt(16.6, 20), pt(16.6, 5)], width, color);
    cv.polyline([pt(12.6, 9.2), pt(16.6, 5), pt(20.6, 9.2)], width, color);
}

function drawCheckIcon(cv, x, y, size, color) {
    const u = size / 16;
    cv.polyline([[x + 3.4 * u, y + 8.4 * u], [x + 6.8 * u, y + 11.8 * u], [x + 12.6 * u, y + 5.2 * u]], 2.2 * u, color);
}

function drawRepositoryLabels(cv, theme, labels, x, y, maxWidth) {
    if (!Array.isArray(labels) || labels.length === 0) return;
    const height = 24;
    const gap = 8;
    const icon = 13;
    const padX = 10;
    let cursor = x;
    labels.forEach(function (id) {
        if (!isLabelId(id) || !LABELS[id]) return;
        const fitted = fitText(cv, t(LABELS[id].text), 190, 13, 10, { font: 'bold' });
        const textWidthValue = textWidth(cv, fitted.value, fitted.size, { font: 'bold' });
        const width = padX + icon + 6 + textWidthValue + padX;
        if (cursor + width > x + maxWidth) return;
        cv.roundRect(cursor, y, width, height, height / 2, G.withAlpha('#ffffff', 0.06));
        cv.strokeRoundRect(cursor, y, width, height, height / 2, 1, G.withAlpha('#ffffff', 0.1));
        drawLabelIcon(cv, id, cursor + padX + icon / 2, y + height / 2, icon);
        text(cv, fitted.value, cursor + padX + icon + 6, y + height / 2 + 4.5, fitted.size, theme.text, { font: 'bold' });
        cursor += width + gap;
    });
}

function text(cv, value, x, y, size, colour, options) {
    cv.text(value, x, y, size, colour, Object.assign({ literal: true }, options || {}));
}

function textWidth(cv, value, size, options) {
    return cv.textWidth(value, size, Object.assign({ literal: true }, options || {}));
}

function measureFor(cv) {
    return function (value, size, options) {
        return cv.textWidth(value, size, Object.assign({ literal: true }, options || {}));
    };
}

function fitText(cv, value, maxWidth, size, minSize, options) {
    return layout.fitText(measureFor(cv), value, maxWidth, size, minSize, options);
}

function wrapText(cv, value, maxWidth, size, maxLines, options) {
    return layout.wrapText(measureFor(cv), value, maxWidth, size, maxLines, options);
}

function imageRuns(file, width, height) {
    return images.runs(file, width, height);
}

function drawRuns(cv, runs, x, y) {
    const scale = cv.place && cv.place.scale ? cv.place.scale : 1;
    const edge = function (coordinate) { return Math.round(coordinate * scale) / scale; };
    runs.forEach(function (run) {
        const left = edge(x + run.x);
        const top = edge(y + run.y);
        const right = edge(x + run.x + run.width);
        const bottom = edge(y + run.y + run.height);
        cv.fillRect(left, top, right - left, bottom - top, run.color);
    });
}

function drawButton(cv, theme, x, y, w, h, label, run, key, primary) {
    const accent = theme.sel || theme.accent || '#e1001a';
    cv.roundRect(x, y, w, h, h / 2, primary ? G.withAlpha(accent, 0.85) : G.withAlpha('#ffffff', 0.07));
    if (!primary) cv.strokeRoundRect(x, y, w, h, h / 2, 1.5, G.withAlpha('#ffffff', 0.3));
    const fitted = fitText(cv, String(label).toUpperCase(), w - h, Math.floor(h * 0.4), 10, { font: 'bold', spacing: 1.5 });
    text(cv, fitted.value, x + w / 2, y + h / 2 + h * 0.15, fitted.size, primary ? '#ffffff' : theme.text,
        { align: 'center', font: 'bold', spacing: 1.5 });
    if (typeof run === 'function') cv.target(x, y, w, h, run, key || label);
}

function drawMenuRow(cv, theme, x, y, w, h, label, run, key) {
    cv.roundRect(x, y, w, h, 16, G.withAlpha('#ffffff', 0.06));
    cv.strokeRoundRect(x, y, w, h, 16, 1, G.withAlpha('#ffffff', 0.14));
    const fitted = fitText(cv, label, w - 48, 21, 14, { font: 'bold' });
    text(cv, fitted.value, x + 24, y + h / 2 + 7, fitted.size, theme.text, { font: 'bold' });
    if (typeof run === 'function') cv.target(x, y, w, h, run, key || label, 16);
}

function drawStar(cv, cx, cy, outer, color) {
    const inner = outer * 0.382;
    const pts = [];
    for (let i = 0; i < 10; i++) {
        const angle = -Math.PI / 2 + i * Math.PI / 5;
        const radius = i % 2 === 0 ? outer : inner;
        pts.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)]);
    }
    for (let i = 0; i < 5; i++) {
        const tip = pts[i * 2];
        const left = pts[(i * 2 + 9) % 10];
        const right = pts[(i * 2 + 1) % 10];
        cv.quad([[cx, cy], left, tip, right], color);
    }
}

function drawScrollbar(cv, theme, top, height, scroll, max) {
    if (!(max > 0)) return;
    const bar = { x: 1562, y: top, w: 6, h: height };
    cv.roundRect(bar.x, bar.y, bar.w, bar.h, 3, G.withAlpha('#ffffff', 0.08));
    const thumb = Math.max(26, bar.h * bar.h / (bar.h + max));
    const thumbY = bar.y + (scroll / max) * (bar.h - thumb);
    cv.roundRect(bar.x, thumbY, bar.w, thumb, 3, theme.dim);
    cv.scroll = { y: top, bar: bar };
}

function appTitle(spec) {
    return (spec.screens && spec.screens[0] && spec.screens[0].title) || spec.title;
}

mgu.run({
    start(ctx) {
        const { ui, log } = ctx;
        ctx.hideButton('BTN_SETTINGS');
        if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('mgu-directory', { dataDir: ctx.dataDir });
        Language.start(ctx);
        const githubCache = githubCacheModule.create(ctx.dataDir);
        let iconLookup;
        try {
            iconLookup = availability.uplinkLookup(ctx.dataDir);
        } catch (_) {
            iconLookup = undefined;
        }
        const appIcons = appIconsModule.create({
            baseDir: __dirname,
            cacheDir: ctx.dataDir ? path.join(ctx.dataDir, 'app-icons') : null,
            decode: decodePng,
            rasterRuns: rasterRuns,
            lookup: iconLookup,
            cache: githubCache,
            log: log
        });

        let catalog = null;
        let browser = null;
        let activeCatalog = null;
        let catalogData = null;
        let catalogCache = null;
        let discoveredByRepository = {};
        let repositoryApplicationCounts = {};
        let repositoryToolCounts = {};
        let discoveryStarted = false;

        function createCatalogProvider() {
            catalog = {
                listRepositories: function () { return activeCatalog.listRepositories(); },
                listApplications: function (repositoryKey) { return activeCatalog.listApplications(repositoryKey); },
                getRepository: function (key) { return activeCatalog.getRepository(key); },
                getApplication: function (key) { return activeCatalog.getApplication(key); },
                getRepositoryForApplication: function (appOrKey) { return activeCatalog.getRepositoryForApplication(appOrKey); }
            };
            browser = createBrowser(catalog);
        }

        // Startup catalog: a validated cache of the external catalog is used
        // immediately when present, otherwise the bundled fallback catalog.
        // Both are local reads; the network check runs once afterwards.
        try {
            catalogCache = catalogCacheModule.create(ctx.dataDir);
            const startup = catalogSyncModule.startupCatalog({ cache: catalogCache });
            catalogData = startup.catalog;
            activeCatalog = catalogModule.buildWithApplications(catalogData, []);
            createCatalogProvider();
            if (startup.source === 'cache') log.info('Repo Explorer catalog: using cached external catalog');
        } catch (error) {
            log.warn('Repo Explorer catalog: ' + String(error && error.message || error));
            catalog = null;
            browser = null;
            activeCatalog = null;
            catalogData = null;
            try {
                catalogData = catalogModule.bundledData();
                activeCatalog = catalogModule.buildWithApplications(catalogData, []);
                createCatalogProvider();
            } catch (fallbackError) {
                catalogData = null;
                activeCatalog = null;
                log.warn('Repo Explorer catalog fallback: ' + String(fallbackError && fallbackError.message || fallbackError));
            }
        }

        // Visibility state from the startup availability check. Only an explicit
        // HTTP 404 hides a repository; temporary errors keep the current state.
        // Star counts and applications come only from GitHub responses.
        let repositoryVisibility = {};
        let repositoryStars = {};
        let availabilityStarted = false;

        function hasOwn(object, key) {
            return !!object && Object.prototype.hasOwnProperty.call(object, key);
        }

        function rebuildDiscoveredCatalog() {
            if (!activeCatalog || !catalogData) return;
            const applications = [];
            const usedKeys = new Set();
            Object.keys(discoveredByRepository).sort().forEach(function (repositoryKey) {
                const discovered = discoveredByRepository[repositoryKey];
                if (!Array.isArray(discovered)) return;
                discovered.forEach(function (app) {
                    if (!app || typeof app.key !== 'string') return;
                    let key = app.key;
                    if (usedKeys.has(key)) {
                        const base = repositoryKey + '-' + key;
                        let candidate = base;
                        let suffix = 2;
                        while (usedKeys.has(candidate)) {
                            candidate = base + '-' + suffix;
                            suffix++;
                        }
                        key = candidate;
                    }
                    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(key)) return;
                    usedKeys.add(key);
                    applications.push(Object.assign({}, app, { key: key, repositoryKey: repositoryKey }));
                });
            });
            try {
                activeCatalog = catalogModule.buildWithApplications(catalogData, applications);
            } catch (error) {
                log.warn('Repo Explorer discovered applications: ' + String(error && error.message || error));
            }
        }

        function startApplicationDiscovery() {
            if (discoveryStarted || !catalog) return;
            discoveryStarted = true;
            const repositories = catalog.listRepositories();
            let lookup;
            try {
                lookup = availability.uplinkLookup(ctx.dataDir);
            } catch (_) {
                lookup = undefined;
            }
            Promise.resolve(discovery.discoverRepositories(repositories, {
                concurrency: 2,
                timeoutMs: discovery.DEFAULT_TIMEOUT_MS,
                lookup: lookup,
                cache: githubCache,
                onResult: function (repository, result) {
                    if (!repository || !result) return;
                    const key = repository.key;
                    if (result.ok && Array.isArray(result.applications)) {
                        discoveredByRepository[key] = result.applications.slice();
                        repositoryApplicationCounts[key] = result.applications.length;
                        repositoryToolCounts[key] = Array.isArray(result.tools)
                            ? result.tools.length
                            : (typeof result.toolCount === 'number' && Number.isInteger(result.toolCount) && result.toolCount >= 0 ? result.toolCount : 0);
                        appIcons.preload(repository, result.applications);
                        if (result.errors && result.errors.length) {
                            log.warn('Repo Explorer discovery: ' + key + ' ignored ' +
                                result.errors.length + ' application manifest issue(s): ' +
                                result.errors.map(function (item) { return (item.path || '?') + '=' + item.code; }).join(', '));
                        }
                    } else {
                        // Keep unknown counts hidden instead of showing stale or invented values.
                        delete discoveredByRepository[key];
                        delete repositoryApplicationCounts[key];
                        delete repositoryToolCounts[key];
                        log.warn('Repo Explorer discovery: ' + key + ' unavailable (' +
                            (result.code || 'error') + ')');
                    }
                    rebuildDiscoveredCatalog();
                }
            })).then(function () {
                startUpdaterWhenReady();
            }).catch(function (error) {
                log.warn('Repo Explorer discovery failed: ' + String(error && error.message || error));
                startUpdaterWhenReady();
            });
        }

        let catalogSyncStarted = false;

        // One external catalog check per app launch, after the cached or
        // bundled catalog is already visible. Discovery and availability checks
        // start only after this check settles, so they always read the final
        // repository list. No timer, no background synchronization.
        function startCatalogSync() {
            if (catalogSyncStarted) return Promise.resolve(null);
            catalogSyncStarted = true;
            function startDiscoveryAndAvailability() {
                startAvailabilityChecks();
                startApplicationDiscovery();
            }
            if (!catalog || !catalogCache) {
                startDiscoveryAndAvailability();
                return Promise.resolve(null);
            }
            let pending;
            try {
                pending = Promise.resolve(catalogSyncModule.syncCatalog({
                    cache: catalogCache,
                    lookup: iconLookup,
                    log: log
                }));
            } catch (error) {
                log.warn('Repo Explorer catalog sync: ' + String(error && error.message || error));
                startDiscoveryAndAvailability();
                return Promise.resolve(null);
            }
            return pending.then(function (result) {
                if (result && result.status === 'updated' && result.catalog) {
                    try {
                        const nextCatalog = catalogModule.buildWithApplications(result.catalog, []);
                        catalogData = result.catalog;
                        activeCatalog = nextCatalog;
                        rebuildDiscoveredCatalog();
                        log.info('Repo Explorer catalog: external catalog applied' +
                            (result.catalog.catalogId ? ' (' + result.catalog.catalogId + ')' : ''));
                    } catch (error) {
                        log.warn('Repo Explorer catalog: external catalog ignored: ' +
                            String(error && error.message || error));
                    }
                } else if (result && result.status === 'not_modified') {
                    log.info('Repo Explorer catalog: external catalog unchanged (HTTP 304)');
                } else if (result && result.status === 'invalid') {
                    log.warn('Repo Explorer catalog: external catalog rejected (' + (result.code || 'invalid') + ')');
                } else {
                    log.warn('Repo Explorer catalog: external catalog unavailable (' +
                        String(result && result.code || 'error') + ')');
                }
            }).catch(function (error) {
                log.warn('Repo Explorer catalog sync failed: ' + String(error && error.message || error));
            }).then(function () {
                startDiscoveryAndAvailability();
            });
        }

        function installableApplicationCount() {
            if (!catalog) return null;
            const visible = renderVisibleRepositories();
            if (visible.length === 0) return 0;
            let known = 0;
            let anyKnown = false;
            visible.forEach(function (repo) {
                if (hasOwn(repositoryApplicationCounts, repo.key)) {
                    const count = repositoryApplicationCounts[repo.key];
                    if (typeof count === 'number' && Number.isInteger(count) && count >= 0) {
                        known += count;
                        anyKnown = true;
                    }
                }
            });
            return anyKnown ? known : null;
        }

        function renderVisibleRepositories() {
            if (!catalog) return [];
            return availability.filterVisibleRepositories(catalog.listRepositories(), repositoryVisibility);
        }

        function startAvailabilityChecks() {
            if (availabilityStarted || !catalog) return;
            availabilityStarted = true;
            const repositories = catalog.listRepositories();
            let lookup;
            try {
                lookup = availability.uplinkLookup(ctx.dataDir);
            } catch (_) {
                lookup = undefined;
            }
            Promise.resolve(availability.checkRepositories(repositories, {
                concurrency: 4,
                timeoutMs: availability.DEFAULT_TIMEOUT_MS,
                lookup: lookup,
                cache: githubCache,
                onResult: function (repository, outcome) {
                    if (!repository || !outcome) return;
                    const key = repository.key;
                    if (outcome.status === availability.AVAILABLE && typeof outcome.stars === 'number' &&
                        Number.isInteger(outcome.stars) && outcome.stars >= 0) {
                        repositoryStars[key] = outcome.stars;
                    } else {
                        // Never keep showing an old or invented count as current.
                        delete repositoryStars[key];
                    }
                    repositoryVisibility = availability.applyVisibilityResult(repositoryVisibility, key, outcome);
                    if (outcome.status === availability.NOT_FOUND) {
                        log.info('Repo Explorer availability: ' + key + ' not found (HTTP 404), hidden');
                        const view = browser ? browser.state() : null;
                        if (view && view.name !== 'repositories' && view.repositoryKey === key) {
                            sortPanelOpen = false;
                            browser.reset();
                            resetCatalogScroll();
                        }
                    } else if (outcome.status === availability.AVAILABLE) {
                        log.info('Repo Explorer availability: ' + key + ' available');
                    } else {
                        log.warn('Repo Explorer availability: ' + key + ' temporary error (' +
                            (outcome.code || 'unknown') + (outcome.httpStatus ? ' HTTP ' + outcome.httpStatus : '') + ')');
                    }
                }
            })).catch(function (error) {
                log.warn('Repo Explorer availability check failed: ' + String(error && error.message || error));
            });
        }

        let updater = null;
        let updaterStarted = false;
        if (!ctx.isPreview && catalog) {
            try {
                const journal = operationJournal.create(ctx.dataDir);
                const client = new UpdaterClient({ appId: 'mgu-directory' });
                client.hello({ version: ctx.spec.version });
                updater = installOrchestrator.create({ client: client, catalog: catalog, journal: journal, log: log });
            } catch (error) {
                updater = null;
                log.warn('Repo Explorer updater: ' + String(error && error.message || error));
            }
        }

        function startUpdaterWhenReady() {
            if (!updater || updaterStarted) return;
            if (Object.keys(repositoryApplicationCounts).length === 0) {
                log.warn('Repo Explorer updater: deferring connection until repository applications are discovered');
                return;
            }
            updaterStarted = true;
            try {
                updater.start();
            } catch (error) {
                updaterStarted = false;
                log.warn('Repo Explorer updater start failed: ' + String(error && error.message || error));
            }
        }

        function statusFor(app) {
            if (updater) return updater.statusFor(app.key);
            return { state: 'updater_unavailable', code: 'updater_unavailable', canInstall: false, canRetry: false };
        }

        function repositoryInStore(repositoryKey) {
            if (!updater || typeof updater.repositoryInStore !== 'function') return false;
            try {
                const storeState = updater.repositoryInStore(repositoryKey);
                return !!(storeState && storeState.known && storeState.present);
            } catch (error) {
                log.warn('Repo Explorer store state lookup failed: ' + String(error && error.message || error));
                return false;
            }
        }

        function refreshStoreSources() {
            if (!updater || !updaterStarted || typeof updater.refreshSources !== 'function') return;
            try {
                const pending = updater.refreshSources();
                if (pending && typeof pending.catch === 'function') {
                    pending.catch(error =>
                        log.warn('Repo Explorer store state refresh failed: ' + String(error && error.message || error)));
                }
            } catch (error) {
                log.warn('Repo Explorer store state refresh failed: ' + String(error && error.message || error));
            }
        }

        if (ui && typeof ui.onVisible === 'function') {
            ui.onVisible(function (name, visible) {
                if (name === 'MAIN' && visible) refreshStoreSources();
            });
        }

        ctx.settings.actionStatus = {};
        const notificationSync = notificationSettingsSync.create({
            app: 'mgu-directory',
            settings: ctx.settings,
            dataDir: ctx.dataDir,
            log: log
        });
        if (!ctx.isPreview) {
            notificationSync.start().catch(error =>
                log.warn('Repo Explorer notification settings sync: ' + String(error && error.message || error)));
        }
        ctx.settings.onAction('testNotification', () => {
            ctx.settings.actionStatus.testNotification = notificationTest.STATUS.sending;
            log.info('Repo Explorer test notification requested');
            return notificationTest.sendEnabled(ctx.settings).then(result => {
                if (result.ok) {
                    ctx.settings.actionStatus.testNotification = notificationTest.STATUS.sent;
                    log.info('Repo Explorer test notification sent: targets=' + result.targets.join(',') +
                        ' status=' + (result.status || 'queued'));
                } else {
                    ctx.settings.actionStatus.testNotification = result.statusKey || notificationTest.STATUS.failed;
                    log.warn('Repo Explorer test notification not sent: targets=' +
                        (result.targets || []).join(',') + ' reason=' +
                        (result.statusKey || notificationTest.STATUS.failed));
                }
            }).catch(error => {
                ctx.settings.actionStatus.testNotification = notificationTest.STATUS.failed;
                log.warn('Repo Explorer test notification failed: error=' +
                    String(error && error.message || error));
            });
        });

        let page = INFO;
        let settingsCanvas = null;
        let catalogScroll = 0;
        let catalogMaxScroll = 0;
        const REPOSITORY_LIST_TOP = 124;
        const REPOSITORY_LIST_BOTTOM = 492;
        const REPOSITORY_LIST_ROW_HEIGHT = 180;
        const REPOSITORY_LIST_GAP = 14;
        let repositoryListReturn = null;
        let pendingRepositoryListRestore = null;
        const addRepositoryStates = new Map();
        let sortPanelOpen = false;
        let aboutScroll = 0;
        let aboutMaxScroll = 0;
        settingsCanvas = createSettingsCanvas(ctx.settings, ctx.spec.version, () => { page = INFO; });

        function resetCatalogScroll() {
            catalogScroll = 0;
            catalogMaxScroll = 0;
            pendingRepositoryListRestore = null;
        }

        function orderedRepositoryList() {
            if (!catalog) return [];
            const state = browser ? browser.state() : { enabledCategories: [], sort: sorting.DEFAULT_SORT };
            const filtered = filterRepositories(renderVisibleRepositories(), state.enabledCategories);
            return sorting.sortRepositories(filtered, state.sort, repositoryStars);
        }

        function captureRepositoryListReturn() {
            return layout.captureListScroll(catalogScroll, orderedRepositoryList(), {
                top: REPOSITORY_LIST_TOP,
                rowHeight: REPOSITORY_LIST_ROW_HEIGHT,
                gap: REPOSITORY_LIST_GAP
            });
        }

        function openApplications(key) {
            if (!browser) return;
            sortPanelOpen = false;
            const previous = browser.state();
            browser.openApplications(key);
            const next = browser.state();
            if (previous.name === 'repositories' && next.name === 'applications') {
                repositoryListReturn = captureRepositoryListReturn();
                resetCatalogScroll();
                refreshStoreSources();
                return;
            }
            resetCatalogScroll();
            if (next.name === 'applications') refreshStoreSources();
        }

        function openApplication(key) {
            if (!browser) return;
            sortPanelOpen = false;
            browser.openApplication(key);
            resetCatalogScroll();
        }

        function goBack() {
            if (!browser) return;
            sortPanelOpen = false;
            const previous = browser.state();
            const next = browser.back();
            if (previous.name === 'applications' && next.name === 'repositories') {
                pendingRepositoryListRestore = repositoryListReturn || { scroll: 0, anchorKey: null, anchorOffset: 0 };
                repositoryListReturn = null;
                catalogScroll = 0;
                catalogMaxScroll = 0;
                return;
            }
            resetCatalogScroll();
            if (next.name === 'applications') refreshStoreSources();
        }

        function addRepositoryState(repositoryKey) {
            return addRepositoryStates.get(repositoryKey) || { state: 'idle', code: null };
        }

        function setAddRepositoryState(repositoryKey, state, code) {
            if (state === 'idle') addRepositoryStates.delete(repositoryKey);
            else addRepositoryStates.set(repositoryKey, { state: state, code: code || null });
        }

        function requestAddRepository(repositoryKey) {
            if (!repositoryKey || !catalog) return;
            if (addRepositoryState(repositoryKey).state === 'adding') return;
            setAddRepositoryState(repositoryKey, 'adding');
            log.info('Repo Explorer add repository: ' + repositoryKey + ' requested');
            if (!updater) {
                setAddRepositoryState(repositoryKey, 'failed', 'updater_unavailable');
                log.warn('Repo Explorer add repository failed: ' + repositoryKey + ' (updater_unavailable)');
                return;
            }
            let pending;
            try {
                pending = Promise.resolve(updater.addRepository(repositoryKey));
            } catch (error) {
                setAddRepositoryState(repositoryKey, 'failed', 'updater_error');
                log.warn('Repo Explorer add repository failed: ' + repositoryKey + ' (' +
                    String(error && error.message || error) + ')');
                return;
            }
            pending.then(function (result) {
                if (result && result.ok && result.status === 'added') {
                    setAddRepositoryState(repositoryKey, 'added');
                    log.info('Repo Explorer add repository: ' + repositoryKey + ' added');
                    refreshStoreSources();
                } else if (result && result.ok && result.status === 'existing') {
                    setAddRepositoryState(repositoryKey, 'existing');
                    log.info('Repo Explorer add repository: ' + repositoryKey + ' already exists');
                    refreshStoreSources();
                } else {
                    const code = result && result.code ? result.code : 'updater_error';
                    setAddRepositoryState(repositoryKey, 'failed', code);
                    log.warn('Repo Explorer add repository failed: ' + repositoryKey + ' (' + code + ')');
                }
            }, function (error) {
                const code = error && error.code ? error.code : 'updater_error';
                setAddRepositoryState(repositoryKey, 'failed', code);
                log.warn('Repo Explorer add repository failed: ' + repositoryKey + ' (' + code + ')');
            });
        }

        function drawInfo(cv, theme) {
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            const x = 64;
            const right = 1536;
            text(cv, 'Repo Explorer', x, 94, 30, theme.text, { font: 'bold', spacing: 1 });
            const version = t('Version') + ' ' + ctx.spec.version;
            text(cv, version, right, 94, 20, theme.dim, { align: 'right' });
            const description = fitText(cv, t(DESCRIPTION), 1400, 20, 14);
            text(cv, description.value, x, 136, description.size, theme.text);
            NOTICE.forEach((line, index) => {
                const fitted = fitText(cv, line, 1400, 20, 13);
                text(cv, fitted.value, x, 184 + index * 30, fitted.size, theme.dim);
            });
            cv.fillRect(x, 278, right - x, 1, theme.panelEdge);
            const storeCount = updater && typeof updater.sourceCount === 'function' ? updater.sourceCount() : null;
            const catalogCount = catalog ? catalog.listRepositories().length : null;
            const installableCount = installableApplicationCount();
            const rows = [
                ['Number of repositories in Store', storeCount === null ? 'Not available' : String(storeCount)],
                ['Number of repositories in Repo Explorer', catalogCount === null ? 'Not available' : String(catalogCount)],
                ['Number of installable apps', installableCount === null ? 'Not available' : String(installableCount)]
            ];
            rows.forEach(([labelKey, valueText], index) => {
                const y = 306 + index * 33;
                const label = fitText(cv, t(labelKey), 650, 21, 14);
                text(cv, label.value, x, y, label.size, theme.dim);
                const value = fitText(cv, t(valueText), 760, 21, 14);
                text(cv, value.value, 760, y, value.size, theme.text);
            });
        }

        let addRepoQrRuns;
        function addRepoQrBlackRuns() {
            if (addRepoQrRuns === undefined) {
                const runs = imageRuns(ADD_REPO_QR_FILE, ADD_REPO_QR_SIZE, ADD_REPO_QR_SIZE);
                // Same rendering shape as the About feedback QR codes: the
                // borderless QR is drawn over a white slot with white modules
                // omitted so only dark modules are painted.
                addRepoQrRuns = runs ? runs.filter(function (run) { return run.color !== 0xffffffff; }) : null;
            }
            return addRepoQrRuns;
        }

        function drawAddRepo(cv, theme) {
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            text(cv, t('Recommend repo'), 64, 94, 28, theme.text, { font: 'bold', spacing: 1 });
            const qrRuns = addRepoQrBlackRuns();
            const qrX = 378;
            const qrY = 178;
            if (qrRuns) {
                cv.fillRect(qrX, qrY, ADD_REPO_QR_SIZE, ADD_REPO_QR_SIZE, '#ffffff');
                drawRuns(cv, qrRuns, qrX, qrY);
            }
            const textX = qrX + ADD_REPO_QR_SIZE + 44;
            const textWidthMax = 600;
            const title = fitText(cv, t(ADD_REPO_TITLE), textWidthMax, 26, 18, { font: 'bold' });
            const foundLines = wrapText(cv, t(ADD_REPO_FOUND), textWidthMax, 20, 2);
            const scanLines = wrapText(cv, t(ADD_REPO_SCAN), textWidthMax, 20, 3);
            const lineHeight = 28;
            const blockHeight = 34 + 12 + (foundLines.length + scanLines.length) * lineHeight + 6;
            let y = 278 - blockHeight / 2 + 24;
            text(cv, title.value, textX, y, title.size, theme.text, { font: 'bold' });
            y += 34;
            foundLines.forEach(function (line) {
                text(cv, line, textX, y, 20, theme.text);
                y += lineHeight;
            });
            y += 6;
            scanLines.forEach(function (line) {
                text(cv, line, textX, y, 20, theme.dim);
                y += lineHeight;
            });
        }

        function drawBackButton(cv, theme) {
            const width = Math.min(280, Math.max(140, textWidth(cv, t('Back').toUpperCase(), 16, { font: 'bold', spacing: 1.5 }) + 56));
            drawButton(cv, theme, 64, BACK_BUTTON_Y, width, 38, t('Back'), goBack, 'catalog-back', false);
            return width;
        }

        function drawAddRepoToStoreButton(cv, theme, repositoryKey) {
            const label = t('Add repo to store');
            const width = Math.min(420, Math.max(220,
                textWidth(cv, label.toUpperCase(), 16, { font: 'bold', spacing: 1.5 }) + 56));
            const x = Math.round((W - width) / 2);
            const state = addRepositoryState(repositoryKey);
            const adding = state.state === 'adding';
            drawButton(cv, theme, x, BACK_BUTTON_Y, width, 38, label,
                adding ? null : function () { requestAddRepository(repositoryKey); },
                'add-repo-to-store:' + repositoryKey, true);
            return { x: x, width: width, right: x + width };
        }

        function drawAddRepoStatus(cv, theme, repositoryKey, buttonRight) {
            const state = addRepositoryState(repositoryKey);
            const key = ADD_REPO_STATUS_KEYS[state.state];
            if (!key) return;
            const maxWidth = typeof buttonRight === 'number'
                ? Math.max(180, 1536 - buttonRight - 24)
                : 1400;
            const fitted = fitText(cv, t(key), maxWidth, 16, 11);
            const colour = state.state === 'failed'
                ? (theme.crit || theme.warn || theme.text)
                : (state.state === 'added' ? theme.text : theme.dim);
            text(cv, fitted.value, 1536, BACK_BUTTON_Y + 25, fitted.size, colour, { align: 'right' });
        }

        function drawApplicationListActions(cv, theme, repositoryKey) {
            drawBackButton(cv, theme);
            if (repositoryInStore(repositoryKey)) {
                const state = addRepositoryState(repositoryKey);
                if (state.state === 'added' || state.state === 'existing') {
                    drawAddRepoStatus(cv, theme, repositoryKey, null);
                }
                return;
            }
            const button = drawAddRepoToStoreButton(cv, theme, repositoryKey);
            drawAddRepoStatus(cv, theme, repositoryKey, button.right);
        }

        function drawCategoryFilters(cv, theme, enabledFilters, x, y, maxWidth, interactive) {
            const height = 30;
            const gap = 8;
            const icon = 14;
            const iconGap = 5;
            const padLeft = 10;
            const padRight = 12;
            let items = [];
            for (let size = 14; size >= 10; size--) {
                items = FILTERS.map(function (meta) {
                    const label = fitText(cv, categoryText(meta.id), 260, size, 8, { font: 'bold' });
                    const labelWidth = textWidth(cv, label.value, label.size, { font: 'bold' });
                    return { meta: meta, label: label, width: padLeft + icon + iconGap + labelWidth + padRight };
                });
                const total = items.reduce(function (sum, item) { return sum + item.width; }, 0) + gap * (items.length - 1);
                if (total <= maxWidth || size === 10) break;
            }
            let cursor = x;
            const selected = theme.sel || theme.accent || '#e1001a';
            const enabledList = Array.isArray(enabledFilters) ? enabledFilters : [];
            items.forEach(function (item) {
                const on = enabledList.indexOf(item.meta.id) >= 0;
                cv.roundRect(cursor, y, item.width, height, height / 2, on ? G.withAlpha(selected, 0.85) : G.withAlpha('#ffffff', 0.06));
                if (!on) cv.strokeRoundRect(cursor, y, item.width, height, height / 2, 1, G.withAlpha('#ffffff', 0.14));
                emojiIcons.drawCategory(cv, item.meta.id, cursor + padLeft + icon / 2, y + height / 2, icon);
                text(cv, item.label.value, cursor + padLeft + icon + iconGap, y + height / 2 + 4.5, item.label.size,
                    on ? '#ffffff' : theme.text, { font: 'bold' });
                if (interactive) {
                    cv.target(cursor, y, item.width, height, function () {
                        if (browser) browser.toggleCategoryFilter(item.meta.id);
                        resetCatalogScroll();
                    }, 'category-filter:' + item.meta.id);
                }
                cursor += item.width + gap;
            });
        }

        function drawSortButton(cv, theme, active) {
            const cx = 1515;
            // Align the sort icon with the category button row (y = 80, height = 30).
            const cy = 95;
            const selected = theme.sel || theme.accent || '#e1001a';
            drawSortIcon(cv, cx, cy, 22, active ? selected : theme.dim);
            cv.target(cx - 21, cy - 21, 42, 42, function () {
                sortPanelOpen = !sortPanelOpen;
            }, 'sort-toggle');
        }

        function drawSortPanel(cv, theme) {
            const panelWidth = 360;
            const panelX = 1536 - panelWidth;
            const panelY = 120;
            const pad = 10;
            const rowHeight = 46;
            const panelHeight = pad * 2 + rowHeight * sorting.SORT_OPTIONS.length;
            const selected = theme.sel || theme.accent || '#e1001a';
            cv.fillRect(24, 114, 1552, 398, G.withAlpha('#000000', 0.32));
            cv.card(panelX, panelY, panelWidth, panelHeight, 18, [
                [0, theme.panelTop || '#1e2632'],
                [1, theme.panelBottom || '#121820']
            ]);
            cv.strokeRoundRect(panelX, panelY, panelWidth, panelHeight, 18, 1, G.withAlpha('#ffffff', 0.18));
            const current = browser ? browser.state().sort : sorting.DEFAULT_SORT;
            const rowX = panelX + pad;
            sorting.SORT_OPTIONS.forEach(function (meta, index) {
                const rowY = panelY + pad + index * rowHeight;
                const cy = rowY + rowHeight / 2;
                const boxSize = Math.round(rowHeight * 0.4);
                const boxX = rowX + boxSize * 0.65;
                const on = meta.id === current;
                if (on) {
                    cv.roundRect(boxX, cy - boxSize / 2, boxSize, boxSize, boxSize * 0.2, selected);
                    drawCheckIcon(cv, boxX, cy - boxSize / 2, boxSize, '#ffffff');
                } else {
                    cv.strokeRoundRect(boxX, cy - boxSize / 2, boxSize, boxSize, boxSize * 0.2, 2, theme.dim);
                }
                const textX = boxX + boxSize * 1.65;
                const label = fitText(cv, sortText(meta.id), panelX + panelWidth - textX - pad - 12, 18, 12);
                text(cv, label.value, textX, cy + label.size * 0.36, label.size, theme.text);
                cv.target(rowX, rowY, panelWidth - 2 * pad, rowHeight, function () {
                    if (browser) browser.setSort(meta.id);
                    resetCatalogScroll();
                }, 'sort-option:' + meta.id);
            });
            cv.target(24, 44, 1552, 468, function () {
                sortPanelOpen = false;
            }, 'sort-dismiss');
        }

        function drawRepositoryList(cv, theme) {
            catalogMaxScroll = 0;
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            const x = 64;
            const right = 1536;
            drawSortButton(cv, theme, sortPanelOpen);

            const state = browser ? browser.state() : { enabledCategories: [], sort: sorting.DEFAULT_SORT };
            drawCategoryFilters(cv, theme, state.enabledCategories, x, 80, right - 60 - x, !sortPanelOpen);

            const repos = orderedRepositoryList();
            if (repos.length === 0) {
                if (pendingRepositoryListRestore) {
                    pendingRepositoryListRestore = null;
                    catalogScroll = 0;
                }
                wrapText(cv, t('No repositories are available yet.'), 1400, 20, 3).forEach(function (line, index) {
                    text(cv, line, x, 156 + index * 30, 20, theme.dim);
                });
            } else {
                const rowHeight = REPOSITORY_LIST_ROW_HEIGHT;
                const gap = REPOSITORY_LIST_GAP;
                const top = REPOSITORY_LIST_TOP;
                const viewBottom = REPOSITORY_LIST_BOTTOM;
                const viewHeight = viewBottom - top;
                const contentHeight = repos.length ? repos.length * (rowHeight + gap) - gap : 0;
                catalogMaxScroll = Math.max(0, contentHeight - viewHeight);
                if (pendingRepositoryListRestore) {
                    catalogScroll = layout.restoreListScroll(pendingRepositoryListRestore, repos, catalogMaxScroll, {
                        top: top,
                        rowHeight: rowHeight,
                        gap: gap
                    });
                    pendingRepositoryListRestore = null;
                } else if (catalogScroll > catalogMaxScroll) {
                    catalogScroll = catalogMaxScroll;
                }

                if (catalogMaxScroll > 0) cv.clip(x, top, right - x, viewHeight);
                repos.forEach(function (repo, index) {
                    const y = top + index * (rowHeight + gap) - catalogScroll;
                    if (y + rowHeight <= top || y >= viewBottom) return;
                    cv.roundRect(x, y, right - x, rowHeight, 16, G.withAlpha('#ffffff', 0.06));
                    cv.strokeRoundRect(x, y, right - x, rowHeight, 16, 1, G.withAlpha('#ffffff', 0.12));
                    const title = fitText(cv, repo.title, 960, 23, 15, { font: 'bold' });
                    const titleWidth = textWidth(cv, title.value, title.size, { font: 'bold' });
                    text(cv, title.value, x + 26, y + 38, title.size, theme.text, { font: 'bold' });
                    const heading = layout.repositoryHeadingLayout(x + 26, titleWidth, y, {
                        check: repositoryInStore(repo.key)
                    });
                    if (heading.check) {
                        drawCheckIcon(cv, heading.check.x, heading.check.y, heading.check.size, STORE_CHECK_COLOR);
                    }
                    const owner = repositoryOwner(repo);
                    if (owner) {
                        const ownerLabel = fitText(cv, owner, 700, 14, 10);
                        text(cv, ownerLabel.value, x + 26, y + 60, ownerLabel.size, theme.dim);
                    }
                    const starsCount = repo.type === 'github' &&
                        typeof repositoryStars[repo.key] === 'number' &&
                        Number.isFinite(repositoryStars[repo.key]) && repositoryStars[repo.key] >= 0
                        ? repositoryStars[repo.key] : null;
                    let categoryCursor = heading.categoryX;
                    const categoryLimit = right - 26 - (starsCount !== null ? 90 : 0);
                    const categoryAccent = theme.accent || '#3d9cff';
                    (repo.categories || []).forEach(function (categoryId) {
                        const label = fitText(cv, categoryText(categoryId), 180, 13, 10, { font: 'bold' });
                        const badgeIcon = 12;
                        const padX = 8;
                        const iconGap = 4;
                        const badgeWidth = padX + badgeIcon + iconGap +
                            textWidth(cv, label.value, label.size, { font: 'bold' }) + padX;
                        if (categoryCursor + badgeWidth > categoryLimit) return;
                        cv.roundRect(categoryCursor, y + 18, badgeWidth, 24, 12, G.withAlpha(categoryAccent, 0.16));
                        emojiIcons.drawCategory(cv, categoryId, categoryCursor + padX + badgeIcon / 2, y + 30, badgeIcon);
                        text(cv, label.value, categoryCursor + padX + badgeIcon + iconGap, y + 34.5,
                            label.size, categoryAccent, { font: 'bold' });
                        categoryCursor += badgeWidth + 6;
                    });
                    const descriptionTop = owner ? 84 : 64;
                    const descriptionStep = owner ? 20 : 22;
                    const descriptionLines = wrapText(cv, repo.description, 1000, 16, 3);
                    descriptionLines.forEach(function (line, lineIndex) {
                        text(cv, line, x + 26, y + descriptionTop + lineIndex * descriptionStep, 16, theme.dim);
                    });
                    // Repository labels sit directly under the description,
                    // following however many lines this repository uses.
                    const labelsY = descriptionTop + (descriptionLines.length - 1) * descriptionStep + 13;
                    drawRepositoryLabels(cv, theme, repo.labels, x + 26, y + labelsY, right - x - 52);
                    if (starsCount !== null) {
                        const stars = fitText(cv, String(starsCount), 160, 15, 11);
                        const starWidth = textWidth(cv, stars.value, stars.size);
                        text(cv, stars.value, right - 26, y + 36, stars.size, theme.text, { align: 'right' });
                        drawStar(cv, right - 26 - starWidth - 12, y + 30.5, 7.5, theme.warn || '#e0a030');
                    }
                    if (repo.type === 'github' && hasOwn(repositoryApplicationCounts, repo.key)) {
                        const appCount = repositoryApplicationCounts[repo.key];
                        if (typeof appCount === 'number' && Number.isInteger(appCount) && appCount >= 0) {
                            const countLabel = fitText(cv, t('Applications') + ' (' + appCount + ')', 330, 15, 11);
                            text(cv, countLabel.value, right - 26, y + 64, countLabel.size, theme.text, { align: 'right' });
                        }
                    }
                    if (repo.type === 'github' && hasOwn(repositoryToolCounts, repo.key)) {
                        const toolCount = repositoryToolCounts[repo.key];
                        if (typeof toolCount === 'number' && Number.isInteger(toolCount) && toolCount > 0) {
                            const toolLabel = fitText(cv, t('Tools') + ' (' + toolCount + ')', 330, 15, 11);
                            text(cv, toolLabel.value, right - 26, y + 88, toolLabel.size, theme.dim, { align: 'right' });
                        }
                    }
                    const visible = layout.clipRectToViewport(x, y, right - x, rowHeight, top, viewBottom);
                    if (visible && !sortPanelOpen) cv.target(visible.x, visible.y, visible.w, visible.h, function () { openApplications(repo.key); }, 'repo:' + repo.key, 16);
                });
                if (catalogMaxScroll > 0) cv.noclip();
                drawScrollbar(cv, theme, top, viewHeight, catalogScroll, catalogMaxScroll);
            }
            if (sortPanelOpen) drawSortPanel(cv, theme);
        }

        function drawApplicationList(cv, theme, view) {
            const repo = catalog.getRepository(view.repositoryKey);
            if (!repo) {
                sortPanelOpen = false;
                browser.reset();
                resetCatalogScroll();
                return drawRepositoryList(cv, theme);
            }
            G.panel(cv, theme, 24, 44, 1552, 468, null);

            const x = 64;
            const right = 1536;
            const apps = catalog.listApplications(repo.key);
            const title = fitText(cv, repo.title, right - x, 22, 16, { font: 'bold' });
            text(cv, title.value, x, 70, title.size, theme.text, { font: 'bold' });
            const subtitle = fitText(cv, t('Applications') + ' (' + apps.length + ')', right - x, 14, 11);
            text(cv, subtitle.value, x, 90, subtitle.size, theme.dim);
            if (hasOwn(repositoryToolCounts, repo.key)) {
                const toolCount = repositoryToolCounts[repo.key];
                if (typeof toolCount === 'number' && Number.isInteger(toolCount) && toolCount > 0) {
                    const toolLabel = fitText(cv, t('Tools') + ' (' + toolCount + ')', 330, 14, 11);
                    text(cv, toolLabel.value, right, 90, toolLabel.size, theme.dim, { align: 'right' });
                }
            }
            cv.fillRect(x, 96, right - x, 1, theme.panelEdge);

            if (apps.length === 0) {
                wrapText(cv, t('No applications are available in this repository.'), 1400, 20, 3).forEach(function (line, index) {
                    text(cv, line, x, 140 + index * 30, 20, theme.dim);
                });
                drawApplicationListActions(cv, theme, repo.key);
                return;
            }
            const rowHeight = 82;
            const gap = 10;
            const top = 102;
            const viewBottom = CATALOG_CONTENT_BOTTOM;
            const viewHeight = viewBottom - top;
            const contentHeight = apps.length ? apps.length * (rowHeight + gap) - gap : 0;
            catalogMaxScroll = Math.max(0, contentHeight - viewHeight);
            if (catalogScroll > catalogMaxScroll) catalogScroll = catalogMaxScroll;

            if (catalogMaxScroll > 0) cv.clip(x, top, right - x, viewHeight);
            apps.forEach(function (app, index) {
                const y = top + index * (rowHeight + gap) - catalogScroll;
                if (y + rowHeight <= top || y >= viewBottom) return;
                cv.roundRect(x, y, right - x, rowHeight, 16, G.withAlpha('#ffffff', 0.06));
                cv.strokeRoundRect(x, y, right - x, rowHeight, 16, 1, G.withAlpha('#ffffff', 0.12));
                const runs = appIcons.runs(app.key, 56, 56) || (app.icon ? imageRuns(app.icon, 56, 56) : null);
                const offset = layout.iconOffset(runs, 24, 92);
                if (runs) drawRuns(cv, runs, x + 20, y + 13);
                const versionText = app.version ? t('Version') + ' ' + app.version : '';
                const versionWidth = versionText ? 180 : 0;
                const titleMax = right - x - offset - 24 - versionWidth;
                const title = fitText(cv, app.title, titleMax, 21, 14, { font: 'bold' });
                text(cv, title.value, x + offset, y + 34, title.size, theme.text, { font: 'bold' });
                if (versionText) {
                    const version = fitText(cv, versionText, 168, 15, 11);
                    text(cv, version.value, right - 24, y + 34, version.size, theme.dim, { align: 'right' });
                }
                const description = fitText(cv, app.description, right - x - offset - 48, 15, 11);
                text(cv, description.value, x + offset, y + 60, description.size, theme.dim);
                const visible = layout.clipRectToViewport(x, y, right - x, rowHeight, top, viewBottom);
                if (visible) cv.target(visible.x, visible.y, visible.w, visible.h, function () { openApplication(app.key); }, 'app:' + app.key, 16);
            });
            if (catalogMaxScroll > 0) cv.noclip();
            drawScrollbar(cv, theme, top, viewHeight, catalogScroll, catalogMaxScroll);
            drawApplicationListActions(cv, theme, repo.key);
        }

        function drawApplicationDetail(cv, theme, view) {
            const app = catalog.getApplication(view.applicationKey);
            if (!app) {
                browser.reset();
                resetCatalogScroll();
                return drawRepositoryList(cv, theme);
            }
            const repo = catalog.getRepositoryForApplication(app);
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            catalogMaxScroll = 0;

            const x = 64;
            const right = 1536;
            const iconRuns = appIcons.runs(app.key, 88, 88) || (app.icon ? imageRuns(app.icon, 88, 88) : null);
            if (iconRuns) drawRuns(cv, iconRuns, x, 58);
            const textX = layout.iconOffset(iconRuns, x, x + 114);
            const title = fitText(cv, app.title, right - textX, 28, 20, { font: 'bold', spacing: 1 });
            text(cv, title.value, textX, 84, title.size, theme.text, { font: 'bold', spacing: 1 });

            let metaY = 112;
            const metaMax = right - textX;
            if (app.version) {
                const line = fitText(cv, t('Version') + ' ' + app.version, metaMax, 16, 12);
                text(cv, line.value, textX, metaY, line.size, theme.dim);
                metaY += 24;
            }
            if (repo) {
                const line = fitText(cv, t('Catalog') + ': ' + repo.title, metaMax, 16, 12);
                text(cv, line.value, textX, metaY, line.size, theme.dim);
                metaY += 24;
            }
            if (app.compatibility) {
                const line = fitText(cv, t('Compatibility') + ': ' + app.compatibility, metaMax, 16, 12);
                text(cv, line.value, textX, metaY, line.size, theme.dim);
                metaY += 24;
            }

            const dividerY = Math.max(160, metaY + 6);
            const actionY = 402;
            const actionH = 58;
            cv.fillRect(x, dividerY, right - x, 1, theme.panelEdge);
            const shotTop = dividerY + 18;
            const shotMaxH = Math.max(0, actionY - 12 - shotTop);
            const shotHeight = Math.min(170, shotMaxH);
            const shotWidth = shotHeight >= 60 ? Math.round(shotHeight * 16 / 9) : 0;
            const shotRuns = app.screenshots.length > 0 && shotWidth > 0
                ? imageRuns(app.screenshots[0], shotWidth, shotHeight) : null;
            const descWidth = shotRuns ? Math.max(300, right - x - shotWidth - 36) : right - x;
            const lines = wrapText(cv, app.description, descWidth, 19, 5);
            lines.forEach(function (line, index) {
                text(cv, line, x, dividerY + 36 + index * 29, 19, theme.text);
            });
            if (shotRuns) {
                drawRuns(cv, shotRuns, right - shotWidth, shotTop);
            }

            const status = statusFor(app);
            const labelKey = installStatus.labelKey(status);
            const actionKey = installStatus.actionLabelKey(status);
            const statusColour = theme[installStatus.colourKey(status)] || theme.text;
            cv.roundRect(x, actionY, right - x, actionH, 16, G.withAlpha('#ffffff', 0.06));
            cv.strokeRoundRect(x, actionY, right - x, actionH, 16, 1, G.withAlpha('#ffffff', 0.14));
            let actionWidth = 0;
            if (actionKey) {
                const actionLabel = t(actionKey);
                actionWidth = Math.min(300, Math.max(150, textWidth(cv, actionLabel.toUpperCase(), 16, { font: 'bold', spacing: 1.5 }) + 56));
                drawButton(cv, theme, right - 24 - actionWidth, actionY + 8, actionWidth, actionH - 16,
                    actionLabel, function () {
                        if (!updater) return;
                        try {
                            Promise.resolve(updater.installApplication(app.key)).catch(function () {});
                        } catch (error) {
                            log.warn('Repo Explorer install: ' + String(error && error.message || error));
                        }
                    }, 'install:' + app.key, true);
            }
            const statusMax = right - x - 48 - (actionWidth ? actionWidth + 20 : 0);
            const statusFit = fitText(cv, t(labelKey), statusMax, 21, 13, { font: 'bold' });
            text(cv, statusFit.value, x + 24, actionY + actionH / 2 + 7, statusFit.size, statusColour, { font: 'bold' });
            drawBackButton(cv, theme);
        }

        function drawCatalog(cv, theme) {
            catalogMaxScroll = 0;
            if (!catalog || !browser) {
                G.panel(cv, theme, 24, 44, 1552, 468, null);
                wrapText(cv, t('Catalog data is unavailable.'), 1400, 22, 3).forEach(function (line, index) {
                    text(cv, line, 64, 120 + index * 32, 22, theme.text);
                });
                return;
            }
            const view = browser.state();
            if (view.name === 'applications') return drawApplicationList(cv, theme, view);
            if (view.name === 'application') return drawApplicationDetail(cv, theme, view);
            return drawRepositoryList(cv, theme);
        }

        let aboutLogoRuns = null;
        let aboutLayers = null;

        function drawAbout(cv, theme) {
            if (!aboutLayers) {
                try {
                    aboutLogoRuns = rasterRuns(decodePng(path.join(__dirname, 'brmodz_logo.png'), 300, 124));
                    const feedback = [
                        ['about_bug', 'qr_report_bug.png', 104, 104, 756, 383, 'Report a bug'],
                        ['about_feature', 'qr_request_feature.png', 104, 104, 904, 383, 'Request a feature']
                    ];
                    const hasFeedback = feedback.every(function (item) { return fs.existsSync(path.join(__dirname, item[1])); });
                    const y = hasFeedback ? 375 : 390;
                    const links = [
                        ['about_instagram', 'qr_instagram.png', 116, 120, hasFeedback ? 272 : 418, y, hasFeedback ? 'Instagram' : null],
                        ['about_facebook', 'qr_facebook.png', 116, 120, hasFeedback ? 436 : 582, y, hasFeedback ? 'Facebook' : null],
                        ['about_kofi', 'qr_kofi.png', 116, 120, hasFeedback ? 596 : 746, y, 'Support BMRMODZ']
                    ];
                    aboutLayers = links.concat(hasFeedback ? feedback : []).filter(function (item) {
                        return fs.existsSync(path.join(__dirname, item[1]));
                    }).map(function (item) {
                        const key = item[0], file = item[1], width = item[2], height = item[3];
                        const px = item[4], py = item[5], label = item[6];
                        const runs = rasterRuns(decodePng(path.join(__dirname, file), width, height));
                        const isFeedback = key === 'about_bug' || key === 'about_feature';
                        return {
                            runs: isFeedback ? runs.filter(function (run) { return run.color !== 0xffffffff; }) : runs,
                            x: px, y: py, width: width, height: height, label: label, feedback: isFeedback
                        };
                    });
                } catch (error) {
                    aboutLogoRuns = null;
                    aboutLayers = [];
                    log.warn('Repo Explorer About assets: ' + String(error && error.message || error));
                }
            }
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            if (aboutLogoRuns) drawRuns(cv, aboutLogoRuns, 490, 58);
            aboutLayers.forEach(function (layer) {
                if (layer.feedback) cv.fillRect(layer.x, layer.y, layer.width, layer.height, '#ffffff');
                drawRuns(cv, layer.runs, layer.x, layer.y);
                if (layer.label) {
                    const fitted = fitText(cv, t(layer.label), 155, 15, 10);
                    text(cv, fitted.value, layer.x + layer.width / 2, 512, fitted.size, theme.text, { align: 'center' });
                }
            });
            text(cv, appTitle(ctx.spec).toUpperCase(), 640, 225, 30, theme.text,
                { align: 'center', font: 'bold', spacing: 2.5 });
            const description = fitText(cv, t(DESCRIPTION), 890, 19, 13);
            text(cv, description.value, 640, 258, description.size, theme.dim, { align: 'center' });
            const installInfo = fitText(cv, t(INSTALL_INFO), 890, 19, 13);
            text(cv, installInfo.value, 640, 285, installInfo.size, theme.dim, { align: 'center' });
            const version = fitText(cv, t('Version') + ' ' + ctx.spec.version, 890, 18, 12);
            text(cv, version.value, 640, 313, version.size, theme.dim, { align: 'center' });

            const newsX = 1120;
            text(cv, t("WHAT'S NEW"), newsX, 80, 22, theme.text, { font: 'bold' });
            const top = 94;
            const bottom = 498;
            const releases = layout.layoutReleases(measureFor(cv), RELEASES, t, {
                size: 14, maxWidth: 362, lineHeight: 20, rowGap: 4
            });
            aboutMaxScroll = Math.max(0, 105 + releases.height - bottom);
            aboutScroll = Math.min(aboutScroll, aboutMaxScroll);
            cv.clip(newsX, top, 430, bottom - top);
            releases.entries.forEach(function (entry) {
                const baseY = 105 + entry.y - aboutScroll;
                if (baseY >= top && baseY <= bottom) {
                    text(cv, entry.version, newsX, baseY, releases.size, theme.text, { font: 'bold' });
                }
                entry.lines.forEach(function (line, lineIndex) {
                    const y = baseY + lineIndex * releases.lineHeight;
                    if (y < top || y > bottom) return;
                    text(cv, line, newsX + 66, y, releases.size, theme.dim);
                });
            });
            cv.noclip();
            const bar = { x: 1563, y: top, w: 6, h: bottom - top };
            if (aboutMaxScroll > 0) {
                const thumb = bar.h * bar.h / (bar.h + aboutMaxScroll);
                cv.roundRect(bar.x, bar.y + aboutScroll / aboutMaxScroll * (bar.h - thumb), bar.w, thumb, 3, theme.dim);
                cv.scroll = { y: top, bar: bar };
            }
            text(cv, t('Developed by dzooky@bmrmodz'), 640, aboutLayers.length > 2 ? 363 : 372, 18, theme.text,
                { align: 'center', font: 'bold' });
        }

        ctx.onTab(function (index) {
            const selection = tabSelect(page, index);
            if (!selection) return;
            page = selection.page;
            sortPanelOpen = false;
            if (selection.resetCatalog) {
                if (browser) browser.reset();
                resetCatalogScroll();
            }
            return render();
        });

        ctx.onScroll(function (delta) {
            if (page === SETTINGS) return settingsCanvas.scroll(delta);
            if (page === ABOUT) {
                const next = Math.max(0, Math.min(aboutMaxScroll, aboutScroll + delta));
                if (next === aboutScroll) return false;
                aboutScroll = next;
                return true;
            }
            if (page === CATALOG) {
                if (sortPanelOpen) return false;
                const next = Math.max(0, Math.min(catalogMaxScroll, catalogScroll + delta));
                if (next === catalogScroll) return false;
                catalogScroll = next;
                return true;
            }
            return false;
        });

        function render() {
            const theme = ctx.theme();
            const cv = ctx.canvas(W, H).clear(theme.bg);
            if (page === SETTINGS) settingsCanvas.draw(cv, theme);
            else if (page === CATALOG) drawCatalog(cv, theme);
            else if (page === ADD_REPO) drawAddRepo(cv, theme);
            else if (page === ABOUT) drawAbout(cv, theme);
            else drawInfo(cv, theme);
            const tabs = TABS.map(function (key) { return t(key); });
            cv.tabInfo = { tabs: tabs.slice(), sel: page, badges: [] };
            G.frame(cv, theme, tabs, page, []);
            return ui.image('MAIN_GFX', cv);
        }

        ctx.loop('MAIN', 4, render);
        render().catch(error => log.warn('Repo Explorer render: ' + String(error && error.message || error)));
        startCatalogSync();
    }
});
