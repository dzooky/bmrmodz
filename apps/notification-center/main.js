'use strict';

const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const { t, setRuntimeTranslations } = require('./kit/i18n');
const idriveLanguage = require('./kit/idrive-language');
const { decode: decodePng, rasterRuns } = require('./png');
const translations = require('./translations');
const bridgeLifecycle = require('./lifecycle').create();
const installedApps = require('./installed-apps');
const notificationSettingsClient = require('./notification-settings');
const notificationSettingsView = require('./notification-settings-view');
const telemetrySettingsClient = require('./telemetry-settings');
const telemetrySettingsView = require('./telemetry-settings-view');
const overview = require('./overview');
const equipmentClient = require('./equipment-client');

const W = 1600;
const H = 520;
const MAIN = 'MAIN';
const INFO = 'Info';
const ABOUT = 'About';
const CLUSTER = 'Cluster';
const HUD = 'HUD';
const TELEMETRY = 'Telemetry';
const DESCRIPTION = 'Central notification management for BMRMODZ applications.';
const RELEASES = [
    ['0.2.12', 'Added opt-in telemetry consent to settings.'],
    ['0.2.11', 'Added Repo Explorer to the installed applications and notification settings.'],
    ['0.2.10', 'Renamed the KOMBI hardware label to Cluster.'],
    ['0.2.9', 'Vehicle equipment is now read through the Background Tool and can be reloaded from Info.'],
    ['0.2.8', 'Added per-application notification settings for Cluster and HUD.'],
    ['0.2.7', 'Corrected the DPF application name to DPF Status.'],
    ['0.2.6', 'Installed applications are detected through the Background Tool.'],
    ['0.2.5', 'Head-Up Display detection uses code 610 and the vehicle order can be reloaded.'],
    ['0.2.4', 'Added vehicle equipment emulator controls.'],
    ['0.2.3', 'Cluster and HUD tabs appear only when supported by the vehicle equipment.'],
    ['0.2.2', 'Info tab shows vehicle equipment and installed BMRMODZ applications.'],
    ['0.2.1', 'Fixes notification delivery after installation and device restart.'],
    ['0.2.0', 'Renamed to Notification Center with a new icon and Info/About screens.'],
    ['0.1.1', 'Reply to half-closed request sockets.'],
    ['0.1.0', 'Initial native BMW Notification Center bridge.']
];

function text(cv, value, x, y, size, colour, options) {
    cv.text(value, x, y, size, colour, Object.assign({ literal: true }, options || {}));
}

function textWidth(cv, value, size, options) {
    return cv.textWidth(value, size, Object.assign({ literal: true }, options || {}));
}

function fitText(cv, value, maxWidth, size, minSize, options) {
    let fitted = String(value);
    let current = size;
    while (current > minSize && textWidth(cv, fitted, current, options) > maxWidth) current--;
    return { value: fitted, size: current };
}

function applyLanguage(language) {
    const catalog = language && language !== 'en' && Object.prototype.hasOwnProperty.call(translations, language)
        ? translations[language]
        : null;
    setRuntimeTranslations(catalog);
}

mgu.run({
    onlineAppReady(appContext) {
        bridgeLifecycle.onlineAppReady(appContext);
    },
    onShutdown(appContext) {
        return bridgeLifecycle.shutdown(appContext);
    },
    start(ctx) {
        const { ui, log } = ctx;

        if (!bridgeLifecycle.started) {
            log.info('Notification Center preview mode: Bridge startup skipped (no OnlineApp hook)');
        }

        applyLanguage('en');
        try {
            idriveLanguage.watch(ctx, value => applyLanguage(value));
        } catch (error) {
            log.warn('Notification Center language detection: ' + String(error && error.message || error));
        }

        ctx.hideButton('BTN_SETTINGS');

        let page = INFO;
        let aboutLayers = null;
        let aboutLogoRuns = null;
        let aboutScroll = 0;
        let maxAboutScroll = 0;
        let overviewState = overview.initialState();
        let notificationSettings = notificationSettingsClient.checking();
        let settingsSaving = 0;
        let telemetrySettings = telemetrySettingsClient.checking();
        let telemetrySaving = 0;
        let telemetryError = false;
        let nextOverviewRead = 0;
        let lastOverviewAttempt = 0;
        let refreshInFlight = false;
        let refreshToken = 0;
        let refreshTimer = null;
        let voReloading = false;
        let voReloadStatus = '';
        let voReloadStatusTimer = null;
        const REFRESH_INTERVAL_MS = 30000;
        const MIN_FORCE_REFRESH_MS = 5000;

        // Compatibility outputs only: the authoritative equipment state comes from BG.
        function syncEquipmentSettings(hardware) {
            const available = hardware && hardware.status === 'available';
            const cluster = available && overview.clusterAvailable(hardware);
            const hud = available && overview.hudAvailable(hardware);
            const testAvailable = cluster || hud;
            if (ctx.settings.get('cluster6wbAvailable') !== cluster) ctx.settings.set('cluster6wbAvailable', cluster);
            if (ctx.settings.get('hudAvailable') !== hud) ctx.settings.set('hudAvailable', hud);
            if (ctx.settings.get('notificationTestAvailable') !== testAvailable) ctx.settings.set('notificationTestAvailable', testAvailable);
        }

        function stopRefreshTimer() {
            if (refreshTimer) {
                clearInterval(refreshTimer);
                refreshTimer = null;
            }
        }

        function startRefreshTimer() {
            if (refreshTimer) return;
            refreshTimer = setInterval(() => {
                refreshOverview(false).catch(error =>
                    log.warn('Notification Center overview: ' + String(error && error.message || error)));
            }, REFRESH_INTERVAL_MS);
            if (typeof refreshTimer.unref === 'function') refreshTimer.unref();
        }

        async function refreshOverview(force) {
            if (refreshInFlight || voReloading) return;
            const now = Date.now();
            if (!force && now < nextOverviewRead) return;
            if (force && lastOverviewAttempt > 0 && now - lastOverviewAttempt < MIN_FORCE_REFRESH_MS) return;
            refreshInFlight = true;
            const token = ++refreshToken;
            lastOverviewAttempt = now;
            nextOverviewRead = now + REFRESH_INTERVAL_MS;
            overviewState = Object.assign({}, overviewState, { hardware: overview.initialState().hardware });
            try {
                const [hardware, installed, settings, telemetry] = await Promise.all([
                    overview.checkEquipment(equipmentClient),
                    ctx.isPreview
                        ? Promise.resolve(overview.interpretInstalledApps(null))
                        : overview.checkInstalledApplications(() => installedApps.read()),
                    ctx.isPreview
                        ? Promise.resolve(notificationSettingsClient.unavailable())
                        : notificationSettingsClient.read(),
                    ctx.isPreview
                        ? Promise.resolve(telemetrySettingsClient.unavailable())
                        : telemetrySettingsClient.read()
                ]);
                if (token !== refreshToken) return;
                if (hardware.status !== 'available') {
                    log.warn('Notification Center vehicle equipment: ' + hardware.status +
                        (hardware.error ? ' (' + hardware.error + ')' : ''));
                }
                if (installed.status !== 'available' && !ctx.isPreview) log.warn('Notification Center installed applications: unavailable');
                if (settings.status !== 'available' && !ctx.isPreview) log.warn('Notification Center notification settings: unavailable');
                if (telemetry.status !== 'available' && !ctx.isPreview) log.warn('Notification Center telemetry settings: unavailable');
                overviewState = { hardware: hardware, software: installed };
                if (!settingsSaving) notificationSettings = settings;
                if (!telemetrySaving) {
                    telemetrySettings = telemetry;
                    if (telemetry.status === 'available') telemetryError = false;
                }
                syncEquipmentSettings(hardware);
            } catch (error) {
                if (token !== refreshToken) return;
                log.warn('Notification Center overview: ' + String(error && error.message || error));
                overviewState = overview.unavailableState('error', 'unavailable');
                if (!settingsSaving) notificationSettings = notificationSettingsClient.unavailable();
                if (!telemetrySaving) telemetrySettings = telemetrySettingsClient.unavailable();
                syncEquipmentSettings(overviewState.hardware);
            } finally {
                if (token === refreshToken) refreshInFlight = false;
            }
        }

        async function saveNotificationSetting(appId, target, value) {
            if (settingsSaving || notificationSettings.status !== 'available') return;
            if (notificationSettingsClient.valueFor(notificationSettings, appId, target) === value) return;
            notificationSettings = notificationSettingsClient.withValue(notificationSettings, appId, target, value);
            settingsSaving++;
            try {
                const updated = await notificationSettingsClient.set(appId, target, value);
                if (updated && updated.status === 'available') {
                    if (settingsSaving === 1) notificationSettings = updated;
                    log.info('Notification Center setting saved: ' + appId + ' ' + target + '=' + value);
                } else {
                    log.warn('Notification Center setting save failed: Background Tool unavailable');
                    if (settingsSaving === 1) notificationSettings = await notificationSettingsClient.read();
                }
            } catch (error) {
                log.warn('Notification Center setting save failed: ' + String(error && error.message || error));
                if (settingsSaving === 1) notificationSettings = await notificationSettingsClient.read();
            } finally {
                settingsSaving--;
            }
        }

        async function saveTelemetryConsent(enabled) {
            if (typeof enabled !== 'boolean' || telemetrySaving || telemetrySettings.status !== 'available') return;
            telemetrySaving++;
            telemetryError = false;
            try {
                const updated = await telemetrySettingsClient.set(enabled);
                if (!updated || updated.status !== 'available') {
                    telemetrySettings = await telemetrySettingsClient.read();
                    telemetryError = true;
                    log.warn('Notification Center telemetry consent update failed');
                    return;
                }
                const fresh = await telemetrySettingsClient.read();
                telemetrySettings = fresh;
                if (fresh.status !== 'available') {
                    telemetryError = true;
                    log.warn('Notification Center telemetry settings refresh failed');
                    return;
                }
                if (fresh.enabled !== enabled) {
                    telemetryError = true;
                    log.warn('Notification Center telemetry consent state mismatch');
                    return;
                }
                log.info('Notification Center telemetry consent: ' + (fresh.enabled ? 'enabled' : 'disabled'));
            } catch (error) {
                telemetrySettings = await telemetrySettingsClient.read();
                telemetryError = true;
                log.warn('Notification Center telemetry consent update failed: ' +
                    String(error && error.message || error));
            } finally {
                telemetrySaving--;
            }
        }

        async function reloadEquipment() {
            if (voReloading) return;
            voReloading = true;
            const token = ++refreshToken;
            refreshInFlight = false;
            voReloadStatus = '';
            if (voReloadStatusTimer) {
                clearTimeout(voReloadStatusTimer);
                voReloadStatusTimer = null;
            }
            log.info('Notification Center manual equipment reload pressed');
            try {
                const result = await overview.reloadEquipment(equipmentClient);
                if (token !== refreshToken) return;
                overviewState = Object.assign({}, overviewState, { hardware: result.state });
                syncEquipmentSettings(result.state);
                const now = Date.now();
                lastOverviewAttempt = now;
                nextOverviewRead = now + REFRESH_INTERVAL_MS;
                if (!result.fresh) {
                    log.warn('Notification Center equipment reload failed: ' + (result.error || 'VO not refreshed'));
                }
                voReloadStatus = result.fresh ? 'Equipment refreshed' : 'Reload failed';
                log.info('Notification Center manual equipment reload finished: ' + (result.fresh ? 'success' : 'failed'));
            } catch (error) {
                if (token === refreshToken) {
                    const failed = overview.unavailableState('error', 'unavailable').hardware;
                    overviewState = Object.assign({}, overviewState, { hardware: failed });
                    syncEquipmentSettings(failed);
                    lastOverviewAttempt = Date.now();
                    nextOverviewRead = lastOverviewAttempt + REFRESH_INTERVAL_MS;
                    voReloadStatus = 'Reload failed';
                }
                log.warn('Notification Center manual equipment reload: ' + String(error && error.message || error));
            } finally {
                voReloading = false;
                if (voReloadStatus) {
                    if (voReloadStatusTimer) clearTimeout(voReloadStatusTimer);
                    voReloadStatusTimer = setTimeout(() => {
                        voReloadStatus = '';
                        voReloadStatusTimer = null;
                    }, 5000);
                    if (typeof voReloadStatusTimer.unref === 'function') voReloadStatusTimer.unref();
                }
            }
        }

        const availableTabs = () => {
            const tabs = overview.tabsForState(overviewState.hardware);
            const aboutIndex = tabs.indexOf(ABOUT);
            if (aboutIndex >= 0) tabs.splice(aboutIndex, 0, TELEMETRY);
            else tabs.push(TELEMETRY);
            return tabs;
        };

        function loadAboutArtwork() {
            if (aboutLayers) return;
            aboutLogoRuns = rasterRuns(decodePng(path.join(__dirname, 'brmodz_logo.png'), 300, 124));
            const feedback = [
                ['about_bug', 'qr_report_bug.png', 104, 104, 756, 383, 'Report a bug'],
                ['about_feature', 'qr_request_feature.png', 104, 104, 904, 383, 'Request a feature']
            ];
            const hasFeedback = feedback.every(([, file]) => fs.existsSync(path.join(__dirname, file)));
            const y = hasFeedback ? 375 : 390;
            const links = [
                ['about_instagram', 'qr_instagram.png', 116, 120, hasFeedback ? 272 : 418, y, 'Instagram'],
                ['about_facebook', 'qr_facebook.png', 116, 120, hasFeedback ? 436 : 582, y, 'Facebook'],
                ['about_kofi', 'qr_kofi.png', 116, 120, hasFeedback ? 596 : 746, y, 'Support BMRMODZ']
            ];
            aboutLayers = links.concat(hasFeedback ? feedback : []).map(([key, file, width, height, x, yPos, label]) => {
                const runs = rasterRuns(decodePng(path.join(__dirname, file), width, height));
                const isFeedback = key === 'about_bug' || key === 'about_feature';
                return {
                    runs: isFeedback ? runs.filter(run => run.color !== 0xffffffff) : runs,
                    x, y: yPos, width, height, label, feedback: isFeedback
                };
            });
        }

        function renderAbout(cv, theme, spec) {
            loadAboutArtwork();
            G.panel(cv, theme, 24, 44, 1552, 468, null);
            const scale = cv.place ? cv.place.scale : 1;
            const pixelEdge = coordinate => Math.round(coordinate * scale) / scale;
            const drawRect = (x, y, width, height, color) => {
                const left = pixelEdge(x);
                const top = pixelEdge(y);
                const right = pixelEdge(x + width);
                const bottom = pixelEdge(y + height);
                cv.fillRect(left, top, right - left, bottom - top, color);
            };
            const drawRuns = (runs, x, y) => {
                runs.forEach(run => drawRect(x + run.x, y + run.y, run.width, run.height, run.color));
            };
            drawRuns(aboutLogoRuns, 490, 58);
            aboutLayers.forEach(({ runs, x, y, width, height, label, feedback }) => {
                if (feedback) drawRect(x, y, width, height, 0xffffffff);
                drawRuns(runs, x, y);
                if (label) {
                    const fitted = fitText(cv, t(label), 155, 15, 10);
                    text(cv, fitted.value, x + width / 2, 512, fitted.size, theme.text, { align: 'center' });
                }
            });
            text(cv, spec.title.toUpperCase(), 640, 225, 30, theme.text,
                { align: 'center', font: 'bold', spacing: 2.5 });
            const description = fitText(cv, t(DESCRIPTION), 890, 19, 13);
            text(cv, description.value, 640, 258, description.size, theme.dim, { align: 'center' });
            text(cv, t('Version') + ' ' + spec.version, 640, 289, 17, theme.dim, { align: 'center' });
            text(cv, t('Developed by dzooky@bmrmodz'), 640, 321, 18, theme.text,
                { align: 'center', font: 'bold' });

            const newsX = 1120;
            text(cv, t("WHAT'S NEW"), newsX, 80, 22, theme.text, { font: 'bold' });
            const top = 94, bottom = 498, rowHeight = 24;
            maxAboutScroll = Math.max(0, 105 + (RELEASES.length - 1) * rowHeight - bottom);
            aboutScroll = Math.min(aboutScroll, maxAboutScroll);
            cv.clip(newsX, top, 430, bottom - top);
            RELEASES.forEach(([release, note], index) => {
                const y = 105 + index * rowHeight - aboutScroll;
                if (y < top || y > bottom) return;
                text(cv, release, newsX, y, 14, theme.text, { font: 'bold' });
                const fitted = fitText(cv, t(note), 362, 14, 10);
                text(cv, fitted.value, newsX + 66, y, fitted.size, theme.dim);
            });
            cv.noclip();
            const bar = { x: 1563, y: top, w: 6, h: bottom - top };
            if (maxAboutScroll > 0) {
                const thumb = bar.h * bar.h / (bar.h + maxAboutScroll);
                cv.roundRect(bar.x, bar.y + aboutScroll / maxAboutScroll * (bar.h - thumb), bar.w, thumb, 3, theme.dim);
            }
            cv.scroll = { y: top, bar };
        }

        ctx.onTab(index => {
            const tabs = availableTabs();
            if (!Number.isInteger(index) || index < 0 || index >= tabs.length) return;
            if (tabs[index] !== page) {
                page = tabs[index];
                if (page === INFO || page === TELEMETRY) {
                    refreshOverview(true).catch(error =>
                        log.warn('Notification Center overview: ' + String(error && error.message || error)));
                }
            }
        });

        if (typeof ui.onVisible === 'function') {
            ui.onVisible((name, visible) => {
                if (name !== MAIN) return;
                if (visible) {
                    refreshOverview(true).catch(error =>
                        log.warn('Notification Center overview: ' + String(error && error.message || error)));
                    startRefreshTimer();
                } else {
                    stopRefreshTimer();
                }
            });
        }
        if (typeof ui.isVisible === 'function' && ui.isVisible(MAIN)) startRefreshTimer();

        ctx.onScroll(delta => {
            if (page !== ABOUT) return false;
            const next = Math.max(0, Math.min(maxAboutScroll, aboutScroll + delta));
            if (next === aboutScroll) return false;
            aboutScroll = next;
            return true;
        });

        function render() {
            const theme = ctx.theme();
            const tabs = availableTabs();
            if (tabs.indexOf(page) < 0) page = INFO;
            const cv = ctx.canvas(W, H).clear(theme.bg);
            if (page === ABOUT) {
                renderAbout(cv, theme, ctx.spec);
            } else if (page === CLUSTER || page === HUD) {
                G.panel(cv, theme, 24, 44, 1552, 468, null);
                notificationSettingsView.render(cv, theme, t, {
                    software: overviewState.software,
                    settings: notificationSettings
                }, page, (appId, target, value) => {
                    saveNotificationSetting(appId, target, value).catch(error =>
                        log.warn('Notification Center setting save failed: ' + String(error && error.message || error)));
                });
            } else if (page === TELEMETRY) {
                G.panel(cv, theme, 24, 44, 1552, 468, null);
                telemetrySettingsView.render(cv, theme, t, {
                    settings: telemetrySettings,
                    saving: telemetrySaving > 0,
                    error: telemetryError
                }, {
                    onEnable: () => {
                        saveTelemetryConsent(true).catch(error =>
                            log.warn('Notification Center telemetry consent failed: ' + String(error && error.message || error)));
                    },
                    onDisable: () => {
                        saveTelemetryConsent(false).catch(error =>
                            log.warn('Notification Center telemetry consent failed: ' + String(error && error.message || error)));
                    },
                    onNotNow: () => {
                        saveTelemetryConsent(false).catch(error =>
                            log.warn('Notification Center telemetry consent failed: ' + String(error && error.message || error)));
                    }
                });
            } else {
                G.panel(cv, theme, 24, 44, 1552, 468, null);
                overview.render(cv, theme, t, overviewState, ctx.spec, {
                    reloading: voReloading,
                    status: voReloadStatus,
                    onReload: reloadEquipment
                });
            }
            const labels = tabs.map(label => t(label));
            const selected = tabs.indexOf(page);
            cv.tabInfo = { tabs: labels.slice(), sel: selected, badges: [] };
            G.frame(cv, theme, labels, selected, []);
            return ui.image('MAIN_GFX', cv);
        }

        ctx.loop(MAIN, 4, () => render());
        refreshOverview(true).catch(error => log.warn('Notification Center overview: ' + String(error && error.message || error)));
        render().catch(error => log.warn('Notification Center render: ' + String(error && error.message || error)));
    }
});
