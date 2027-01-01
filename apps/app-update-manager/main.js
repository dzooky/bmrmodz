'use strict';

const fs = require('fs');
const path = require('path');
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const createSettingsCanvas = require('./kit/settings-canvas');
const { t } = require('./kit/i18n');
const { decode: decodePng, rasterRuns } = require('./png');
const Language = require('./language');
const Equipment = require('./equipment');
const info = require('./info');
const backgroundStatus = require('./background-status');
const storeNotifyRegistration = require('./store-notify-registration');
const notificationTest = require('./notification-test');
const notificationSettingsSync = require('./notification-settings-sync');
const telemetryClient = require('./telemetry-client');

const W = 1600;
const H = 520;
const INFO = 0;
const SETTINGS = 1;
const ABOUT = 2;
const TABS = ['Info', 'Settings', 'About'];
const NOTICE = [
    'Automatically checks for available updates when your vehicle wakes up.',
    'Installs updates automatically and notifies you about progress and required restarts.',
    'Keep your MGU applications up to date – automatically.'
];
const RELEASES = [
    ['0.2.7', 'Added privacy-friendly activation telemetry reporting.'],
    ['0.2.6', 'Updated the notification system announcement text.'],
    ['0.2.5', 'Added a one-time notice about the new notification system.'],
    ['0.2.4', 'Vehicle equipment detection now uses Background Tool.'],
    ['0.2.3', 'Notifications can now be switched on or off with one setting.'],
    ['0.2.2', 'Notification targets and duration are now managed in Notification Center.'],
    ['0.2.1', 'Info page loads the current Background Tool status on every app start.'],
    ['0.2.0', 'Renamed to App Update Manager.'],
    ['0.2.0', 'Added a first-launch welcome popup and automatic restart status.'],
    ['0.1.16', 'One notification test button follows equipment and enabled targets'],
    ['0.1.16', 'Notification targets and display duration'],
    ['0.1.15', 'Automatic update installation and restart notification are now active.'],
    ['0.1.14', 'Live iDrive language changes are now sent to Background Tool.'],
    ['0.1.13', 'Added KOMBI and HUD test notifications.'],
    ['0.1.12', 'Added passive check of the existing internet connection.'],
    ['0.1.11', 'Added Wi-Fi connected notification and removed Check interval setting.'],
    ['0.1.10', 'Added localized update notification texts.'],
    ['0.1.9', 'Added Number of notification flashes setting.'],
    ['0.1.8', 'Added Automatic MGU restart setting.'],
    ['0.1.7', 'New application icon.'],
    ['0.1.6', 'Short app list name MGU Store Notify; full title remains inside the app.'],
    ['0.1.5', 'Added About page with QR links and What\'s New.'],
    ['0.1.4', 'Removed Check all repositories.'],
    ['0.1.3', 'KOMBI and HUD toggles appear only after notifications are enabled.'],
    ['0.1.2', 'Flat Settings list without group click-through.'],
    ['0.1.1', 'Vehicle equipment detection and emulator equipment controls.'],
    ['0.1.0', 'Initial local application scaffold with Info and Settings pages.']
];

function appTitle(spec) {
    return (spec.screens && spec.screens[0] && spec.screens[0].title) || spec.title;
}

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

function drawInfo(cv, theme, settings, spec, status) {
    const state = info.view(settings, status);
    const x = 64;
    const right = 1536;

    text(cv, 'App Update Manager', x, 94, 30, theme.text, { font: 'bold', spacing: 1 });
    const version = t('Version') + ' ' + spec.version;
    text(cv, version, right, 94, 20, theme.dim, { align: 'right' });

    const description = fitText(cv, t(spec.description), 1400, 20, 14);
    text(cv, description.value, x, 136, description.size, theme.text);

    NOTICE.forEach((line, index) => {
        const fitted = fitText(cv, t(line), 1400, 20, 13, {});
        text(cv, fitted.value, x, 184 + index * 30, fitted.size, theme.dim);
    });

    cv.fillRect(x, 278, right - x, 1, theme.panelEdge);

    const rows = [
        ['Background update checking status', state.backgroundChecking],
        ['Automatic installation status', state.automaticInstallation],
        ['Automatic restart status', state.automaticRestart],
        ['Last update check', state.lastUpdateCheck],
        ['Repositories checked', String(state.checkedSources)],
        ['Number of available updates', String(state.availableUpdates)]
    ];
    rows.forEach(([labelKey, valueText], index) => {
        const y = 306 + index * 33;
        const label = fitText(cv, t(labelKey), 650, 21, 14);
        text(cv, label.value, x, y, label.size, theme.dim);
        const value = fitText(cv, t(valueText), 760, 21, 14);
        text(cv, value.value, 760, y, value.size, theme.text);
    });
}

mgu.run({
    start(ctx) {
        const { ui, log } = ctx;
        ctx.hideButton('BTN_SETTINGS');
        if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('app-update-manager', { dataDir: ctx.dataDir });
        const language = Language.start(ctx);
        const equipment = Equipment.start(ctx);
        let storeRegistrationPromise = null;
        const notificationSync = notificationSettingsSync.create({
            app: 'app-update-manager',
            settings: ctx.settings,
            dataDir: ctx.dataDir,
            log,
            getEquipment: () => ({
                cluster: ctx.settings.values.cluster6wbAvailable === true,
                hud: ctx.settings.values.hudAvailable === true
            }),
            onEffectiveChange: () => {
                if (storeRegistrationPromise && typeof storeRegistrationPromise.resubmit === 'function')
                    storeRegistrationPromise.resubmit();
            }
        });
        ctx.notificationEnabled = () => notificationSync.isEnabled();
        if (!ctx.isPreview) {
            notificationSync.start().catch(error =>
                log.warn('App Update Manager notification settings sync: ' + String(error && error.message || error)));
        }
        const release = ctx.isPreview ? null : {
            version: ctx.spec.version,
            existing: fs.existsSync(ctx.settings.file) ||
                fs.existsSync(path.join(ctx.dataDir, 'store-notify-test-request.json'))
        };
        const notices = require('./notices').start(ctx.settings, release);
        let backgroundInfo = null;
        let backgroundInfoSequence = 0;
        function loadBackgroundInfo() {
            if (ctx.isPreview) return Promise.resolve(backgroundInfo);
            const sequence = ++backgroundInfoSequence;
            return backgroundStatus.read().then(result => {
                if (sequence === backgroundInfoSequence) {
                    backgroundInfo = result;
                    const store = result && result.reachable && result.store ? result.store : null;
                    log.info('App Update Manager Background status: ' + (store
                        ? 'registered=' + store.registered + ' lastUpdateCheck=' + store.lastUpdateCheck +
                            ' repositoriesChecked=' + store.repositoriesChecked + ' availableUpdates=' + store.availableUpdates
                        : 'unavailable'));
                }
                return result;
            }).catch(error => {
                if (sequence === backgroundInfoSequence) {
                    backgroundInfo = { reachable: false, store: null };
                    log.warn('App Update Manager Background status failed: ' + String(error && error.message || error));
                }
                return backgroundInfo;
            });
        }
        if (!ctx.isPreview) {
            const registration = storeRegistrationPromise = storeNotifyRegistration.create(ctx, language, key => t(key));
            Promise.resolve(registration).then(() => loadBackgroundInfo()).catch(error => {
                log.warn('App Update Manager Background status load: ' + String(error && error.message || error));
                return loadBackgroundInfo();
            });
        } else {
            loadBackgroundInfo();
        }
        Promise.resolve(equipment.refresh()).catch(error => log.warn('App Update Manager Car Equipment: ' + error));
        const equipmentPoll = setInterval(() => {
            Promise.resolve(equipment.refresh()).catch(error =>
                log.warn('App Update Manager Vehicle equipment refresh: ' + error));
        }, 20000);
        if (typeof equipmentPoll.unref === 'function') equipmentPoll.unref();
        ui.onVisible((name, visible) => {
            if (name === 'MAIN' && visible) {
                loadBackgroundInfo();
                notificationSync.syncNow().catch(error =>
                    log.warn('App Update Manager notification settings sync: ' + String(error && error.message || error)));
                Promise.resolve(equipment.refresh()).catch(error => log.warn('App Update Manager Car Equipment: ' + error));
            }
        });

        let page = INFO;
        const settingsCanvas = createSettingsCanvas(ctx.settings, ctx.spec.version, () => { page = INFO; });
        ctx.settings.actionStatus = {};
        ctx.settings.onAction('testNotification', () => {
            ctx.settings.actionStatus.testNotification = notificationTest.STATUS.sending;
            log.info('App Update Manager test notification requested');
            return notificationTest.sendEnabled(ctx.settings).then(result => {
                if (result.ok) {
                    ctx.settings.actionStatus.testNotification = notificationTest.STATUS.sent;
                    log.info('App Update Manager test notification sent: targets=' + result.targets.join(',') +
                        ' status=' + (result.status || 'queued'));
                } else {
                    ctx.settings.actionStatus.testNotification = result.statusKey || notificationTest.STATUS.failed;
                    log.warn('App Update Manager test notification not sent: targets=' +
                        (result.targets || []).join(',') + ' reason=' +
                        (result.statusKey || notificationTest.STATUS.failed));
                }
            }).catch(error => {
                ctx.settings.actionStatus.testNotification = notificationTest.STATUS.failed;
                log.warn('App Update Manager test notification failed: error=' +
                    String(error && error.message || error));
            });
        });
        const tabLabels = () => TABS.map(label => t(label));

        let aboutLogoRuns;
        let aboutLayers;
        let aboutScroll = 0;
        let maxAboutScroll = 0;

        function renderAbout(cv, theme) {
            if (!aboutLayers) {
                aboutLogoRuns = rasterRuns(decodePng(path.join(__dirname, 'brmodz_logo.png'), 300, 124));
                const feedback = [
                    ['about_bug', 'qr_report_bug.png', 104, 104, 756, 383, 'Report a bug'],
                    ['about_feature', 'qr_request_feature.png', 104, 104, 904, 383, 'Request a feature']
                ];
                const hasFeedback = feedback.every(([, file]) => fs.existsSync(path.join(__dirname, file)));
                const y = hasFeedback ? 375 : 390;
                const links = [
                    ['about_instagram', 'qr_instagram.png', 116, 120, hasFeedback ? 272 : 418, y, hasFeedback ? 'Instagram' : null],
                    ['about_facebook', 'qr_facebook.png', 116, 120, hasFeedback ? 436 : 582, y, hasFeedback ? 'Facebook' : null],
                    ['about_kofi', 'qr_kofi.png', 116, 120, hasFeedback ? 596 : 746, y, 'Support BMRMODZ']
                ];
                aboutLayers = links.concat(hasFeedback ? feedback : []).map(([key, file, width, height, x, y, label]) => {
                    const runs = rasterRuns(decodePng(path.join(__dirname, file), width, height));
                    const isFeedback = key === 'about_bug' || key === 'about_feature';
                    return {
                        runs: isFeedback ? runs.filter(run => run.color !== 0xffffffff) : runs,
                        x, y, width, height, label, feedback: isFeedback
                    };
                });
            }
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
            text(cv, appTitle(ctx.spec).toUpperCase(), 640, 225, 30, theme.text,
                { align: 'center', font: 'bold', spacing: 2.5 });
            const description = fitText(cv, t(ctx.spec.description), 890, 19, 13);
            text(cv, description.value, 640, 258, description.size, theme.dim, { align: 'center' });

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
            text(cv, t('Developed by dzooky@bmrmodz'), 640, aboutLayers.length > 2 ? 363 : 372, 18, theme.text,
                { align: 'center', font: 'bold' });
        }

        ctx.onTab(index => {
            if (notices.active()) return;
            if (!Number.isInteger(index) || index < INFO || index > ABOUT || index === page) return;
            page = index;
        });

        ctx.onScroll(delta => {
            if (notices.active()) return false;
            if (page === SETTINGS) return settingsCanvas.scroll(delta);
            if (page !== ABOUT) return false;
            const next = Math.max(0, Math.min(maxAboutScroll, aboutScroll + delta));
            if (next === aboutScroll) return false;
            aboutScroll = next;
            return true;
        });

        function render() {
            const theme = ctx.theme();
            const cv = ctx.canvas(W, H).clear(theme.bg);
            if (page === SETTINGS) {
                settingsCanvas.draw(cv, theme);
            } else if (page === ABOUT) {
                renderAbout(cv, theme);
            } else {
                G.panel(cv, theme, 24, 44, 1552, 468, null);
                drawInfo(cv, theme, ctx.settings, ctx.spec, backgroundInfo);
            }
            const tabs = tabLabels();
            cv.tabInfo = { tabs: tabs.slice(), sel: page, badges: [] };
            G.frame(cv, theme, tabs, page, []);
            notices.draw(cv, theme, render);
            return ui.image('MAIN_GFX', cv);
        }

        ctx.loop('MAIN', 4, render);
        render().catch(error => log.warn('App Update Manager render: ' + String(error && error.message || error)));
    }
});
