'use strict';

/** Read-only DPF monitor consuming the managed Data Tool API. */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const fs = require('fs');
const path = require('path');
const { decode: decodePng } = require('./png');
const regenMessage = require('./regen-message');
const notificationConfig = require('./notification-config');
const notificationSettingsSync = require('./notification-settings-sync');
const { interpretEquipment } = require('./equipment');
const equipmentClient = require('./equipment-client');
const telemetryClient = require('./telemetry-client');
const temperatureGauge = require('./temperature-gauge');
const ddeProfiles = require('./dde-profiles');
const managedData = require('./managed-data');
const distanceRecord = require('./distance-record');
const regenState = require('./regen-state');
const staleView = require('./stale-view');
const { t: translate } = require('./kit/i18n');
const Language = require('./language');
const createSettingsCanvas = require('./settings-canvas');

const W = 1600;
const H = 520;
const TABS = ['OVERVIEW', 'DETAIL', 'SETTINGS', 'ABOUT'];

// Duration formatter shared by the Detail measurements (h:mm:ss when needed).
function clock(value) {
    const seconds = Math.max(0, Math.round(Number(value) || 0));
    const h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60) % 60, s = seconds % 60;
    return (h ? h + ':' + String(m).padStart(2, '0') : String(m)) + ':' + String(s).padStart(2, '0');
}

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        ctx.hideButton('BTN_SETTINGS');
        ctx.hideButton('BTN_NOTICE_OK');
        if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('dpf', { dataDir: ctx.dataDir });
        const settingsCanvas = createSettingsCanvas(ctx.settings, ctx.spec.version, () => openPage('overview'));
        const distanceHistory = distanceRecord.create(ctx.dataDir, log);
        const massHistory = distanceRecord.createMass(ctx.dataDir, log);
        const release = ctx.isPreview ? null : {
            version: ctx.spec.version,
            existing: fs.existsSync(ctx.settings.file) || fs.existsSync(path.join(ctx.dataDir, 'dpf-distance-record.json')),
        };
        const notices = require('./welcome-preview').start(ctx.settings, release);
        const syncNoticeButtons = () => {
            ctx.setButtonVisible('BTN_NOTICE_OK', notices.active());
            ctx.setButtonVisible('BTN_SETTINGS', !notices.active());
        };
        syncNoticeButtons();
        let nativeNoticeLabel;
        // Enable cluster messages only when VO confirms 6WB or Live Cockpit Professional (6U3).
        // An unresolved VO is a temporary state, not a reason to overwrite user preferences.
        for (const key of ['cluster6wbAvailable', 'hudAvailable', 'notificationTestAvailable']) {
            if (ctx.settings.get(key) !== false) ctx.settings.set(key, false);
        }
        // Keep the derived test-button and duration visibility in sync with the equipment state,
        // including equipment values changed by the PC emulator panel while the app is running.
        ctx.settings.onChange(() => {
            const available = ctx.settings.get('cluster6wbAvailable') === true ||
                ctx.settings.get('hudAvailable') === true;
            if (ctx.settings.get('notificationTestAvailable') !== available)
                ctx.settings.set('notificationTestAvailable', available);
        });
        let equipmentChecking = false;
        let backgroundEquipment = null;
        let equipmentCheckedAt = 0;
        let equipmentRetry = null;
        function scheduleEquipmentCheck() {
            if (equipmentRetry) return;
            equipmentRetry = setTimeout(() => {
                equipmentRetry = null;
                refreshClusterEquipment().catch(error => log.warn('DPF Car Equipment retry: ' + error));
            }, 10000);
        }
        async function refreshClusterEquipment() {
            if (equipmentChecking || Date.now() - equipmentCheckedAt < 10000) return false;
            equipmentChecking = true;
            equipmentCheckedAt = Date.now();
            try {
                const result = await equipmentClient.read();
                const equipment = interpretEquipment(result);
                const supported = equipment.supported;
                const hudAvailable = equipment.hudAvailable;
                const confirmed = equipment.confirmed;
                backgroundEquipment = supported || hudAvailable ? true : confirmed ? false : null;
                if (ctx.settings.values.cluster6wbAvailable !== supported)
                    ctx.settings.set('cluster6wbAvailable', supported);
                if (ctx.settings.values.hudAvailable !== hudAvailable)
                    ctx.settings.set('hudAvailable', hudAvailable);
                if (ctx.settings.values.notificationTestAvailable !== equipment.notificationTestAvailable)
                    ctx.settings.set('notificationTestAvailable', equipment.notificationTestAvailable);
                // Keep automatic equipment detection silent in Settings.
                log.info('DPF Vehicle equipment: status=' + equipment.status + ', KOMBI=' + supported +
                    ', HUD=' + hudAvailable + ', lastSuccessAt=' + (equipment.lastSuccessAt || 'none') +
                    (equipment.error ? ', error=' + equipment.error : ''));
                if (!confirmed) scheduleEquipmentCheck();
                else if (equipmentRetry) { clearTimeout(equipmentRetry); equipmentRetry = null; }
                return confirmed;
            } catch (error) {
                backgroundEquipment = null;
                if (ctx.settings.values.cluster6wbAvailable !== false)
                    ctx.settings.set('cluster6wbAvailable', false);
                if (ctx.settings.values.hudAvailable !== false)
                    ctx.settings.set('hudAvailable', false);
                if (ctx.settings.values.notificationTestAvailable !== false)
                    ctx.settings.set('notificationTestAvailable', false);
                log.warn('DPF Vehicle equipment: ' + String(error && error.message || error));
                scheduleEquipmentCheck();
                return false;
            } finally { equipmentChecking = false; }
        }
        ctx.settings.actionStatus = {};
        refreshClusterEquipment().catch(error => log.warn('DPF Car Equipment: ' + error));
        const equipmentPoll = setInterval(() => {
            refreshClusterEquipment().catch(error => log.warn('DPF Vehicle equipment refresh: ' + error));
        }, 30000);
        if (typeof equipmentPoll.unref === 'function') equipmentPoll.unref();

        Language.start(ctx);

        const managed = managedData.create();
        let profile = null, identified = false, identifying = true;
        let readAttempted = false, detailReadAttempted = false;
        const readings = {};
        let page = 'overview';
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const detailDids = () => profile ? profile.detail : [];
        const hasReading = key => !!readings[key];
        const hasMeasurements = () => ['SOOT', 'ASH', 'SINCE', 'AVERAGE'].some(hasReading);
        const stale = key => hasReading(key) && staleView.isStale(readings[key], Date.now());
        let regenIdentity = null;
        let regenBaseline = regenState.baselineFor(null);
        let lastKnownRegenState = null;
        let lastDistanceMax = null;
        let lastDistanceAvgAt = null;
        let lastDistanceSinceAt = null;

        function evaluateRegen(now) {
            // Never reuse B57 mode bit semantics on unverified B47 values.
            const seenLow = regenBaseline && regenBaseline.identity === regenIdentity && regenBaseline.modeSeenLow === true;
            return regenState.evaluate({ profile, readings, now: now === undefined ? Date.now() : now, modeSeenLow: seenLow });
        }

        // Notification Center owns target and duration decisions; only detected equipment limits targets.
        const notificationTargets = () => notificationConfig.selectTargets({
            clusterAvailable: ctx.settings.values.cluster6wbAvailable === true,
            clusterEnabled: true,
            hudAvailable: ctx.settings.values.hudAvailable === true,
            hudEnabled: true
        });
        const previewTargets = () => notificationTargets();
        const notificationDurationSeconds = () => ctx.settings.get('notificationDuration');
        const notificationDurationMs = () => notificationConfig.durationMs(notificationDurationSeconds());
        const notificationSync = notificationSettingsSync.create({
            app: 'dpf',
            settings: ctx.settings,
            dataDir: ctx.dataDir,
            log,
            getEquipment: () => ({
                cluster: ctx.settings.values.cluster6wbAvailable === true,
                hud: ctx.settings.values.hudAvailable === true
            })
        });
        if (!ctx.isPreview) {
            notificationSync.start().catch(error =>
                log.warn('DPF notification settings sync: ' + String(error && error.message || error)));
        }
        const background = require('./background-registration');
        background.start(log, () => ({
            enabled: notificationSync.isEnabled(),
            equipment: backgroundEquipment,
            engine: profile && profile.engine,
            targets: notificationTargets(),
            durationSeconds: notificationDurationSeconds(),
            translate
        }), ctx.settings);
        let clusterTestStartedAt = null;
        ctx.settings.onAction('regenNotificationTest', () => {
            const targets = previewTargets();
            if (!targets.length) {
                log.info('DPF notification preview: no enabled available target');
                return;
            }
            // A visual preview must not depend on the DDE profile or regeneration state.
            clusterTestStartedAt = Date.now();
            log.info('DPF notification preview requested (DDE-independent): ' + targets.join(','));
        });
        regenMessage.start(log, () => {
            const now = Date.now();
            if (clusterTestStartedAt !== null) {
                const message = regenMessage.testMessage(now - clusterTestStartedAt, notificationDurationMs());
                if (message) return message;
                clusterTestStartedAt = null;
            }
            return null;
        }, () => clusterTestStartedAt !== null ? previewTargets() : notificationTargets(),
            notificationDurationMs);

        const rasterRuns = src => {
            const d = src.d, w = src.w, h = src.h;
            // Join matching runs across rows to avoid seams inside solid areas.
            let previousRuns = new Map();
            const runs = [];
            const keepRun = run => runs.push(run);
            for (let y = 0; y < h; y++) {
                const currentRuns = new Map();
                let run = -1, last = -1;
                for (let x = 0; x <= w; x++) {
                    let color = -1;
                    if (x < w) {
                        const p = (y * w + x) * 4;
                        const a = Math.round(d[p + 3] / 17) * 17;
                        if (a >= 32) {
                            const r = Math.round(d[p] / 17) * 17;
                            const g = Math.round(d[p + 1] / 17) * 17;
                            const b = Math.round(d[p + 2] / 17) * 17;
                            color = (((r & 255) << 24) | ((g & 255) << 16) | ((b & 255) << 8) | (a & 255)) >>> 0;
                        }
                    }
                    if (color !== last) {
                        if (last !== -1) {
                            const id = run + ':' + x + ':' + last;
                            const rect = previousRuns.get(id);
                            if (rect) {
                                rect.height++;
                                previousRuns.delete(id);
                                currentRuns.set(id, rect);
                            } else {
                                currentRuns.set(id, { x: run, y, width: x - run, height: 1, color: last });
                            }
                        }
                        run = color === -1 ? -1 : x;
                        last = color;
                    }
                }
                previousRuns.forEach(keepRun);
                previousRuns = currentRuns;
            }
            previousRuns.forEach(keepRun);
            return runs;
        };
        let aboutLogoRuns;
        let aboutLayers;
        let aboutScroll = 0;
        let maxAboutScroll = 0;
        function renderAbout(cv, t) {
            if (!aboutLayers) {
                aboutLogoRuns = rasterRuns(decodePng(path.join(__dirname, 'brmodz_logo.png'), 300, 124));
                const feedback = [
                    ['dpf_about_bug', 'qr_report_bug.png', 102, 102, 742, 384, 'Report a bug'],
                    ['dpf_about_feature', 'qr_request_feature.png', 102, 102, 874, 384, 'Request a feature']
                ];
                const hasFeedback = feedback.every(([, file]) => fs.existsSync(path.join(__dirname, file)));
                const y = hasFeedback ? 375 : 390;
                const links = [
                    ['dpf_about_instagram', 'qr_instagram.png', 116, 120, hasFeedback ? 304 : 420, y, hasFeedback ? 'Instagram' : null],
                    ['dpf_about_facebook', 'qr_facebook.png', 116, 120, hasFeedback ? 450 : 582, y, hasFeedback ? 'Facebook' : null],
                    ['dpf_about_kofi', 'qr_kofi.png', 116, 120, hasFeedback ? 596 : 744, y, 'Support BMRMODZ']
                ];
                aboutLayers = links.concat(hasFeedback ? feedback : []).map(([key, file, width, height, x, y, label]) => {
                    const runs = rasterRuns(decodePng(path.join(__dirname, file), width, height));
                    const feedback = key === 'dpf_about_bug' || key === 'dpf_about_feature';
                    return { runs: feedback ? runs.filter(run => run.color !== 0xffffffff) : runs,
                        x, y, width, height, label, feedback };
                });
            }
            G.panel(cv, t, 24, 44, 1552, 468, null);
            // Full-screen iDrive scales the canvas. Align adjacent runs to the
            // same display-pixel boundaries so fractional edges cannot leave seams.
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
                if (label) cv.text(label, x + width / 2, 512, 15, t.text, { align: 'center' });
            });
            cv.text('DPF STATUS', 640, 225, 30, t.text,
                { align: 'center', font: 'bold', spacing: 2.5 });
            cv.text('Read-only diesel particulate filter monitor for BMW iDrive 7.', 640, 258, 19, t.dim, { align: 'center' });
            cv.text('Supports B57 and B47 DDE with validated soot, ash and distances.', 640, 285, 19, t.dim, { align: 'center' });
            cv.text('Regeneration status and advanced detail are verified on B57 only.', 640, 312, 19, t.dim, { align: 'center' });

            const newsX = 1120;
            // Key milestones only: user-visible features, not every diagnostic iteration.
            const milestones = [
                ['0.1.129', 'Added privacy-friendly activation telemetry reporting.'],
                ['0.1.128', 'Updated the notification system announcement text.'],
                ['0.1.127', 'Added a one-time notice about the new notification system.'],
                ['0.1.126', 'Vehicle equipment detection now uses Background Tool.'],
                ['0.1.125', 'Removed the Reload Equipment action; equipment detection still refreshes automatically.'],
                ['0.1.124', 'Notifications can now be switched on or off with one setting.'],
                ['0.1.123', 'Notification targets and duration are now managed in Notification Center.'],
                ['0.1.122', 'Safer regeneration completion check'],
                ['0.1.121', 'Successful and interrupted regeneration results'],
                ['0.1.120', 'Consistent navigation titles and clearer stale data indicators'],
                ['0.1.119', 'Safer B57 regeneration status and stale value display'],
                ['0.1.118', 'Ko-fi support QR code in About'],
                ['0.1.117', 'One notification test button follows equipment and enabled targets'],
                ['0.1.116', 'Notification targets, display duration and 800 °C gauge'],
                ['0.1.104', 'Pressure before DPF now matches ISTA'],
                ['0.1.103', 'Scrollable release history'],
                ['0.1.94', 'Temperature before DPF on the Overview status card'],
                ['0.1.93', 'Regeneration test message drawn by Notification Tool'],
                ['0.1.91', 'Experimental B47 Detail measurements'],
                ['0.1.90', 'Welcome on first launch and notices after important updates'],
                ['0.1.82', 'Background regeneration notifications'],
                ['0.1.76', 'All DPF data comparison via Data Tool'],
                ['0.1.74', 'Restore direct TASU communication without Data Tool'],
                ['0.1.69', 'Built-in DPF connection diagnostics'],
                ['0.1.64', 'Language selection aligned with OSA'],
                ['0.1.38', 'B47 core gauges with automatic DDE detection'],
                ['0.1.36', 'New Started alert on regeneration begin'],
                ['0.1.34', 'Cluster notification settings require detected 6WB'],
                ['0.1.31', 'All 22 iDrive languages'],
                ['0.1.26', 'Cluster regeneration messages'],
                ['0.1.21', 'Feedback QR codes in About'],
                ['0.1.9', 'Three tabs, regen status and distance estimate'],
                ['0.1.6', 'Live readings and periodic refresh'],
                ['0.1.0', 'First read-only DPF diagnostics']
            ];
            cv.text("WHAT'S NEW", newsX, 80, 22, t.text, { font: 'bold' });
            const top = 94, bottom = 498, rowHeight = 24;
            maxAboutScroll = Math.max(0, 105 + (milestones.length - 1) * rowHeight - bottom);
            aboutScroll = Math.min(aboutScroll, maxAboutScroll);
            cv.clip(newsX, top, 430, bottom - top);
            milestones.forEach(([version, label], index) => {
                const y = 105 + index * rowHeight - aboutScroll;
                if (y < top || y > bottom) return;
                cv.text(version, newsX, y, 14, t.text, { font: 'bold' });
                cv.text(label, newsX + 66, y, 14, t.dim);
            });
            cv.noclip();
            const bar = { x: 1563, y: top, w: 6, h: bottom - top };
            if (maxAboutScroll > 0) {
                const thumb = bar.h * bar.h / (bar.h + maxAboutScroll);
                cv.roundRect(bar.x, bar.y + aboutScroll / maxAboutScroll * (bar.h - thumb), bar.w, thumb, 3, t.dim);
            }
            cv.scroll = { y: top, bar };

            cv.text('Developed by dzooky@bmrmodz', 640, aboutLayers.length > 2 ? 363 : 372, 18, t.text,
                { align: 'center', font: 'bold' });
        }

        function renderDetail(cv, t) {
            cv.text('DPF DETAIL', 48, 75, 32, t.text, { font: 'bold' });
            if (profile && !profile.detail.length) {
                cv.text('Additional B47 measurements are not verified yet', 800, 245, 24, t.dim,
                    { align: 'center' });
                cv.text('Soot, ash and regeneration distances are available in Overview',
                    800, 289, 19, t.dim, { align: 'center' });
                return;
            }
            if (!detailDids().some(([key]) => hasReading(key))) {
                const loading = identifying || (identified && !detailReadAttempted);
                cv.text(loading ? 'LOADING DETAIL DATA' : 'NO DETAIL DATA',
                    1552, 75, 18, loading ? t.dim : t.warn, { align: 'right', font: 'bold' });
            }
            const measurement = (key, digits, unit) => hasReading(key)
                ? readings[key].value.toFixed(digits) + ' ' + unit : '--';
            const runtime = hasReading('RUNTIME') ? readings.RUNTIME.raw : undefined;
            const duration = runtime === undefined ? '--' : [
                Math.floor(runtime / 3600),
                Math.floor(runtime / 60) % 60,
                runtime % 60
            ].map(part => String(part).padStart(2, '0')).join(':');
            const regenCount = hasReading('REGEN COUNT')
                ? String(Math.round(readings['REGEN COUNT'].value)) : '--';
            const regenTotal = hasReading('REGEN TOTAL')
                ? clock(readings['REGEN TOTAL'].value) : '--';
            const rows = profile && profile.engine === 'B47' ? [
                ['DIFFERENTIAL PRESSURE', measurement('PRESSURE', 1, 'hPa'), 'PRESSURE'],
                ['TEMPERATURE BEFORE DPF', measurement('TEMP', 1, '°C'), 'TEMP'],
                ['ENGINE TIME SINCE REGEN', duration, 'RUNTIME'],
                ['REGENERATION PERMISSION', 'UNKNOWN', 'LOCK'],
                ['SOOT MASS (MEASURED)', measurement('SOOT', 1, 'g'), 'SOOT'],
                ['SOOT MASS (CALCULATED)', measurement('SOOT CALCULATED', 1, 'g'), 'SOOT CALCULATED']
            ] : [
                ['PRESSURE BEFORE DPF', measurement('PRESSURE', 1, 'hPa'), 'PRESSURE'],
                ['AVG TEMP DURING REGEN', measurement('AVG TEMP', 1, '°C'), 'AVG TEMP'],
                ['SUCCESSFUL REGENERATIONS', regenCount, 'REGEN COUNT'],
                ['EST. FILTER DISTANCE LEFT', measurement('REMAINING', 0, 'km'), 'REMAINING'],
                ['ENGINE TIME SINCE REGEN', duration, 'RUNTIME'],
                ['TOTAL REGEN TIME', regenTotal, 'REGEN TOTAL']
            ];
            rows.forEach(([label, value, key], i) => {
                const x = 48 + (i % 2) * 768;
                const y = 96 + Math.floor(i / 2) * 128;
                const rowStale = stale(key);
                cv.roundRect(x, y, 736, 108, 8, t.panel || t.bg);
                cv.text(label, x + 16, y + 32, 18, t.dim, { font: 'bold' });
                cv.text(value, x + 716, y + 80, 35, t.text, { align: 'right' });
                if (rowStale) cv.text('STALE', x + 16, y + 80, 14, t.warn);
            });
        }

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);
            // Recorder instances are reused across frames. Remove any text auto-fit
            // installed on a prior DPF frame so Settings uses the native OSA renderer.
            delete cv.text;
            // Match OSA: Settings uses the shared sheet renderer without DPF's text auto-fit.
            if (page === 'settings') {
                settingsCanvas.draw(cv, t);
                G.frame(cv, t, TABS.map(label => translate(label)), 2, []);
                return ui.image('MAIN_GFX', cv);
            }
            const drawText = cv.text.bind(cv);
            cv.text = (value, x, y, size, colour, options) => {
                const opts = options || {};
                const text = opts.literal ? String(value) : translate(value);
                let available = opts.align === 'center' ? Math.min(x, W - x) * 2 - 32 : W - x - 24;
                if (page === 'about') available = x >= 1120 ? W - x - 24 : x === 640 ? 880 : 150;
                else if (page === 'detail' && (size === 18 || opts.align === 'right')) available = 700;
                else if (page === 'overview' && x > 1200) available = W - x - 24;
                const measured = cv.textWidth(text, size, { ...opts, literal: true });
                const fitted = measured > available ? size * available / measured : size;
                return drawText(text, x, y, fitted, colour, { ...opts, literal: true });
            };


            if (page === 'detail') {
                renderDetail(cv, t);
                G.frame(cv, t, TABS.map(label => translate(label)), 1, []);
                return ui.image('MAIN_GFX', cv);
            }
            if (page === 'about') {
                renderAbout(cv, t);
                G.frame(cv, t, TABS.map(label => translate(label)), 3, []);
                return ui.image('MAIN_GFX', cv);
            }

            const gutter = 16;
            const leftWidth = W * 0.7;
            const columnWidth = (leftWidth - gutter) / 2;
            const massX = 24;
            const secondX = massX + columnWidth + gutter;
            const statusX = massX + leftWidth + gutter;
            const statusWidth = W - 24 - statusX;
            const distanceWidth = leftWidth;

            // Two mass gauges above one full-width adaptive distance gauge.
            const gaugeHeight = 213;
            const loading = !readAttempted && (identifying || identified);

            const now = Date.now();
            function massGauge(key, label, x) {
                const reading = readings[key];
                const max = massHistory.scale(key);
                const isStale = stale(key);
                const options = {
                    label: translate(label), value: reading ? reading.value : null,
                    unit: 'g', decimals: 2, min: 0, max, step: max / 20,
                    ramp: 'hot', limit: max,
                    scale: { every: max / 5 }
                };
                G.segBar(cv, t, x, 44, columnWidth, gaugeHeight, options);
                if (isStale) cv.text('STALE', x + 18, 110, 15, t.warn, { font: 'bold' });
            }
            massGauge('SOOT', 'SOOT MASS', massX);
            massGauge('ASH', 'ASH MASS', secondX);

            // Only fresh samples may influence scales, markers or derived values.
            const fresh = staleView.freshReadings(readings, now);
            const averageKm = profile && fresh.AVERAGE
                ? ddeProfiles.km(fresh.AVERAGE, profile.averageFactor) : null;
            const freshDistanceKm = profile && fresh.SINCE
                ? ddeProfiles.km(fresh.SINCE, profile.distanceFactor) : null;
            const averageAt = fresh.AVERAGE ? fresh.AVERAGE.at : null;
            const sinceAt = fresh.SINCE ? fresh.SINCE.at : null;
            const newFresh = (averageAt !== null && averageAt !== lastDistanceAvgAt) ||
                (sinceAt !== null && sinceAt !== lastDistanceSinceAt);
            if (lastDistanceMax === null || newFresh) {
                lastDistanceMax = distanceHistory.scale(averageKm, freshDistanceKm);
                lastDistanceAvgAt = averageAt;
                lastDistanceSinceAt = sinceAt;
            }
            const distanceMax = lastDistanceMax;
            const sinceReading = readings.SINCE;
            const distanceKm = sinceReading && profile
                ? ddeProfiles.km(sinceReading, profile.distanceFactor) : null;
            const sinceStale = stale('SINCE');
            const distanceOptions = {
                label: translate('SINCE LAST REGEN'), value: distanceKm, unit: 'km',
                decimals: 1, min: 0, max: distanceMax, step: distanceMax / 16,
                ramp: 'hot', limit: distanceMax, scale: { every: distanceMax / 4 },
                marks: averageKm !== null && averageKm > 0 && averageKm <= distanceMax
                    ? [{ value: averageKm, color: 'warn' }] : []
            };
            G.segBar(cv, t, massX, 286, distanceWidth, 222, distanceOptions);
            if (sinceStale) cv.text('STALE', massX + 18, 352, 15, t.warn, { font: 'bold' });
            else if (hasReading('AVERAGE') && stale('AVERAGE'))
                cv.text('AVG STALE', massX + 18, 352, 15, t.warn, { font: 'bold' });
            else if (!loading && (!hasReading('AVERAGE') || (averageKm !== null && averageKm <= 0)))
                cv.text('AVG UNAVAILABLE', massX + 18, 352, 15, t.dim, { font: 'bold' });

            G.panel(cv, t, statusX, 44, statusWidth, 464, null);
            cv.text('REGENERATION', statusX + 18, 83, 20, t.text, { font: 'bold' });
            // Regeneration statuses are B57-only until B47 state bits are validated.
            const regen = evaluateRegen(now);
            if (regen.state) lastKnownRegenState = regen.state;
            else if (regen.available) lastKnownRegenState = null;
            const status = staleView.regenStatusView(regen, lastKnownRegenState);
            cv.text(status.text, statusX + 18, 150, 30, t[status.color] || t.text, { font: 'bold' });
            if (status.stale) cv.text('STALE', statusX + 18, 184, 15, t.warn, { font: 'bold' });

            const dpfTemp = hasReading('TEMP') ? readings.TEMP.value : null;
            const tempStale = stale('TEMP');
            const tempOptions = temperatureGauge.gauge(dpfTemp, translate('TEMP BEFORE DPF'));
            G.segBar(cv, t, statusX + 18, 286, statusWidth - 36, 222, tempOptions);
            if (tempStale) cv.text('STALE', statusX + statusWidth - 36, 268, 15, t.warn,
                { font: 'bold', align: 'right' });

            G.frame(cv, t, TABS.map(label => translate(label)), 0, []);
            if (notices.active()) {
                const label = translate(typeof notices.buttonLabel === 'function' ? notices.buttonLabel() : 'OK');
                if (label !== nativeNoticeLabel) {
                    nativeNoticeLabel = label;
                    ui.text('BTN_NOTICE_OK', label);
                }
                delete cv.text;
                notices.draw(cv, t, () => {
                    syncNoticeButtons();
                    return render();
                });
            }
            return ui.image('MAIN_GFX', cv);
        }

        function openPage(next) {
            page = next;
            return render();
        }
        ctx.onScroll(delta => {
            if (page === 'settings') return settingsCanvas.scroll(delta);
            if (page !== 'about') return false;
            const next = Math.max(0, Math.min(maxAboutScroll, aboutScroll + delta));
            if (next === aboutScroll) return false;
            aboutScroll = next;
            return true;
        });
        ui.onClick('BTN_NOTICE_OK', () => {
            if (!notices.active()) return;
            notices.next();
            syncNoticeButtons();
            return render();
        });
        if (ctx.isPreview) ctx.settings.onChange(key => {
            if (key === 'previewWelcome') {
                syncNoticeButtons();
                if (notices.active()) return openPage('overview');
            }
        });
        ctx.onTab(index => {
            if (notices.active()) return;
            const next = ['overview', 'detail', 'settings', 'about'][index];
            if (next && next !== page) return openPage(next);
        });
        ui.onVisible((name, visible) => {
            if (name === 'MAIN' && visible) refreshClusterEquipment().catch(error => log.warn('DPF Car Equipment: ' + error));
        });
        ctx.loop('MAIN', 4, render);
        (async () => {
            while (true) {
                const pageVisible = (page === 'overview' || page === 'detail') && ui.isVisible('MAIN');
                const result = await managed.poll(pageVisible);
                if (result.identity) {
                    if (result.identity !== regenIdentity) {
                        regenIdentity = result.identity;
                        regenBaseline = regenState.baselineFor(result.identity);
                        lastKnownRegenState = null;
                    }
                    const nextProfile = ddeProfiles.forDde(result.identity);
                    if (profile !== nextProfile) {
                        for (const key of Object.keys(readings)) delete readings[key];
                        lastDistanceMax = null;
                        lastDistanceAvgAt = null;
                        lastDistanceSinceAt = null;
                        lastKnownRegenState = null;
                    }
                    profile = nextProfile; identified = !!profile;
                    for (const key of Object.keys(result.readings)) {
                        const row = result.readings[key];
                        if (!readings[key] || readings[key].at !== row.at) {
                            readings[key] = row;
                            if (key === 'SINCE') distanceHistory.observe(ddeProfiles.km(row, profile.distanceFactor));
                            if (key === 'SOOT' || key === 'ASH') massHistory.observe(key, row.value);
                        }
                    }
                    regenBaseline = regenState.observeBaseline({
                        identity: regenIdentity,
                        profile,
                        reading: readings.MODE,
                        now: Date.now(),
                        baseline: regenBaseline
                    });
                } else if (result.error) log.warn('DPF Data Tool: ' + result.error);
                if (pageVisible) { identifying = false; readAttempted = true; detailReadAttempted = true; }
                await sleep(500);
            }
        })().catch(e => log.warn('DPF polling: ' + e));
        render().then(() => log.info('DPF Status first frame rendered'))
            .catch(e => log.warn('DPF Status first render: ' + e));
    }
});
