'use strict';

/**
 * Oil Service Assistant
 *
 * All live vehicle values are supplied by the shared Data Tool.
 */
const mgu = require('./kit/mgu');
const G = require('./kit/gauges');
const managedData = require('./managed-data');
const Language = require('./language');
const { t: translate } = require('./kit/i18n');
const { withAlpha } = require('./kit/canvas');
const createSettingsCanvas = require('./kit/settings-canvas');
const oilNotification = require('./oil-notification');
const notificationSettingsSync = require('./notification-settings-sync');
const notificationConfig = require('./notification-config');
const { interpretEquipment } = require('./equipment');
const equipmentClient = require('./equipment-client');
const telemetryClient = require('./telemetry-client');
const fs = require('fs');
const path = require('path');
const { decode: decodePng } = require('./png');

const W = 1600, H = 520;
const ENGINE_RUNNING_RPM = 300;

mgu.run({
    async start(ctx) {
        const { ui, log } = ctx;
        ctx.hideButton('BTN_SETTINGS');
        if (!ctx.isPreview && ctx.dataDir) telemetryClient.reportLaunch('osa', { dataDir: ctx.dataDir });
        const settingsCanvas = createSettingsCanvas(ctx.settings, ctx.spec.version, () => switchPage(0));
        const release = ctx.isPreview ? null : {
            version: ctx.spec.version,
            existing: fs.existsSync(ctx.settings.file) || fs.existsSync(path.join(ctx.dataDir, 'osa-warmup-history.json')),
        };
        const notices = require('./notices').start(ctx.settings, release);
        const getLanguage = Language.start(ctx);
        let page = 0;
        let nativePageButtonLabel = null;
        // Cluster output is disabled until VO confirms 6WB or Live Cockpit Professional (6U3).
        // Never overwrite the user's notification preference when equipment is unresolved.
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
                refreshClusterEquipment().catch(error => log.warn('OSA Car Equipment retry: ' + error));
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
                log.info('OSA Vehicle equipment: status=' + equipment.status + ', KOMBI=' + supported +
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
                log.warn('OSA Vehicle equipment: ' + String(error && error.message || error));
                scheduleEquipmentCheck();
                return false;
            } finally { equipmentChecking = false; }
        }
        ctx.settings.actionStatus = {};
        refreshClusterEquipment().catch(error => log.warn('OSA Car Equipment: ' + error));
        const equipmentPoll = setInterval(() => {
            refreshClusterEquipment().catch(error => log.warn('OSA Vehicle equipment refresh: ' + error));
        }, 30000);
        if (typeof equipmentPoll.unref === 'function') equipmentPoll.unref();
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
        function fitText(cv, text, x, y, size, color, width, options = {}) {
            while (size > 12 && cv.textWidth(text, size, options) > width) size--;
            cv.text(text, x, y, size, color, options);
        }

        let aboutScroll = 0;
        let maxAboutScroll = 0;
        let aboutLogoRuns;
        let aboutLayers;
        function renderAbout(cv, t) {
            if (!aboutLayers) {
                aboutLogoRuns = rasterRuns(decodePng(path.join(__dirname, 'brmodz_logo.png'), 300, 124));
                const feedback = [
                    ['osa_about_bug', 'qr_report_bug.png', 104, 104, 740, 383, 'Report a bug'],
                    ['osa_about_feature', 'qr_request_feature.png', 104, 104, 874, 383, 'Request a feature']
                ];
                const hasFeedback = feedback.every(([, file]) => fs.existsSync(path.join(__dirname, file)));
                const y = hasFeedback ? 375 : 390;
                const links = [
                    ['osa_about_instagram', 'qr_instagram.png', 116, 120, hasFeedback ? 302 : 420, y, hasFeedback ? 'Instagram' : null],
                    ['osa_about_facebook', 'qr_facebook.png', 116, 120, hasFeedback ? 448 : 582, y, hasFeedback ? 'Facebook' : null],
                    ['osa_about_kofi', 'qr_kofi.png', 116, 120, hasFeedback ? 594 : 744, y, 'Support BMRMODZ']
                ];
                aboutLayers = links.concat(hasFeedback ? feedback : []).map(([key, file, width, height, x, y, label]) => {
                    const runs = rasterRuns(decodePng(path.join(__dirname, file), width, height));
                    const feedback = key === 'osa_about_bug' || key === 'osa_about_feature';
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
                if (label) fitText(cv, label, x + width / 2, 512, 15, t.text, 155, { align: 'center' });
            });
            cv.text('OIL SERVICE ASSISTANT', 640, 225, 30, t.text,
                { align: 'center', font: 'bold', spacing: 2.5 });
            fitText(cv, 'Monitors engine oil, coolant and transmission oil temperatures.', 640, 258, 19, t.dim, 890, { align: 'center' });
            fitText(cv, 'Shows live estimates for reaching target temperatures.', 640, 285, 19, t.dim, 890, { align: 'center' });
            fitText(cv, 'Saves warm-up history locally for comparison with previous sessions.', 640, 312, 19, t.dim, 890, { align: 'center' });

            const newsX = 1120;
            const milestones = [
                ['0.2.86', 'Added privacy-friendly activation telemetry reporting.'],
                ['0.2.85', 'Updated the notification system announcement text.'],
                ['0.2.84', 'Added a one-time notice about the new notification system.'],
                ['0.2.83', 'Vehicle equipment detection now uses Background Tool.'],
                ['0.2.82', 'Removed the Reload Equipment action; equipment detection still refreshes automatically.'],
                ['0.2.81', 'Notifications can now be switched on or off with one setting.'],
                ['0.2.80', 'Notification targets and duration are now managed in Notification Center.'],
                ['0.2.79', 'Ko-fi support QR code in About'],
                ['0.2.78', 'Oil notification re-arms after engine cooling'],
                ['0.2.77', 'One notification test button follows equipment and enabled targets'],
                ['0.2.76', 'Show notification message requires an available target'],
                ['0.2.74', 'Notification targets and display duration'],
                ['0.2.73', 'HUD oil notification'],
                ['0.2.72', 'Oil test message drawn by Notification Tool'],
                ['0.2.71', 'Engine data connection diagnostics'],
                ['0.2.70', 'Welcome on first launch and notices after important updates'],
                ['0.2.70', 'Gauge titles follow the selected language'],
                ['0.2.66', 'Oil temperature notification at every engine start'],
                ['0.2.65', 'Background oil temperature notifications'],
                ['0.2.64', 'Data Tool integration'],
                ['0.2.63', 'Reliable oil temperature reached notification'],
                ['0.2.61', 'Changed cluster notification preview from toggle to Run action'],
                ['0.2.60', 'Migrated KOMBI oil notifications to the shared Notification Tool'],
                ['0.2.52', 'Show cluster notification setting only when VO contains 6WB'],
                ['0.2.51', 'Each language appears once; iDrive language marked (auto)'],
                ['0.2.50', 'Scrollable release history'],
                ['0.2.49', 'Settings tab in Standard layout'],
                ['0.2.46', 'App language in Settings'],
                ['0.2.45', 'Aligned the cluster message with DPF Status'],
                ['0.2.44', 'Raised the oil warm-up message in the map area'],
                ['0.2.43', 'Transparent message at the cluster bottom edge'],
                ['0.2.42', 'Bottom-edge cluster message test with black background'],
                ['0.2.41', 'English oil warm-up message on the cluster'],
                ['0.2.40', 'Passive cluster capture and lower message test'],
                ['0.2.39', 'Transparent background for cluster messages'],
                ['0.2.38', 'Cluster message above factory notifications'],
                ['0.2.37', 'Lower cluster message placement test'],
                ['0.2.36', 'Four-second oil warm-up message on the cluster'],
                ['0.2.35', 'Timed BC test with temporary map replacement'],
                ['0.2.34', 'Map test records slot and layer states'],
                ['0.2.33', 'BC test in the cluster map area'],
                ['0.2.32', 'Three-phase BC diagnostics and refined oil drop'],
                ['0.2.31', 'Cluster BC test and slimmer oil drop'],
                ['0.2.30', 'Oil warm-up alert and cluster toggle'],
                ['0.2.29', 'Oil drop preview below the coolant gauge'],
                ['0.2.28', 'Turbo icon placement preview on the cluster'],
                ['0.2.27', 'Larger engine oil gauge'],
                ['0.2.26', 'Redesigned About and release milestones'],
                ['0.2.25', 'Feedback QR codes'],
                ['0.2.23', 'Recovery after stalled HMI frames'],
                ['0.2.21', 'Logo and social QR codes'],
                ['0.2.0', 'Transmission warm-up and cool-down history'],
                ['0.1.9', 'Saved warm-up history and statistics'],
                ['0.1.8', 'Outside temperature on Engine page'],
                ['0.1.7', 'Adaptive engine warm-up estimates'],
                ['0.1.0', 'First standalone OSA app']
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
                const options = { literal: true };
                const text = translate(label);
                const measured = cv.textWidth(text, 14, options);
                cv.text(text, newsX + 66, y, Math.min(14, 14 * 362 / Math.max(1, measured)), t.dim, options);
            });
            cv.noclip();
            const bar = { x: 1563, y: top, w: 6, h: bottom - top };
            if (maxAboutScroll > 0) {
                const thumb = bar.h * bar.h / (bar.h + maxAboutScroll);
                cv.roundRect(bar.x, bar.y + aboutScroll / maxAboutScroll * (bar.h - thumb), bar.w, thumb, 3, t.dim);
            }
            cv.scroll = { y: top, bar };

            cv.text('Developed by dzooky@bmrmodz', 640, aboutLayers.length > 2 ? 363 : 372, 18, t.text, { align: 'center', font: 'bold' });
        }
        const HISTORY_FILE = path.join(ctx.dataDir, 'osa-warmup-history.json');
        const MAX_HISTORY = 300;
        let history = [];
        let atfHistory = [];
        let pendingCool = null;
        try {
            const saved = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
            if (Array.isArray(saved)) {
                history = saved.filter((x) => x && !x.kind && G.isNum(x.outside) && G.isNum(x.oilStart) && G.isNum(x.coolantStart) && G.isNum(x.oilMin) && G.isNum(x.coolantMin));
                atfHistory = saved.filter((x) => x && x.kind === 'atf-warm' && G.isNum(x.startTemp) && G.isNum(x.minutes));
                atfHistory = atfHistory.concat(saved.filter((x) => x && x.kind === 'atf-cool' && G.isNum(x.startTemp) && G.isNum(x.minutes)));
                const pending = saved.find((x) => x && x.kind === 'atf-cool-pending' && G.isNum(x.startTemp) && G.isNum(x.startedAt));
                if (pending) pendingCool = { startTemp: pending.startTemp, startedAt: pending.startedAt };
            }
        } catch (e) { /* first run or no history yet */ }
        const saveHistory = () => {
            const tmp = HISTORY_FILE + '.tmp';
            try {
                const rows = history.slice(-MAX_HISTORY).concat(atfHistory.slice(-MAX_HISTORY));
                if (pendingCool) rows.push({ kind: 'atf-cool-pending', startTemp: pendingCool.startTemp, startedAt: pendingCool.startedAt });
                fs.writeFileSync(tmp, JSON.stringify(rows));
                fs.renameSync(tmp, HISTORY_FILE);
            }
            catch (e) { log.warn('OSA history save: ' + e); try { fs.unlinkSync(tmp); } catch (ignore) {} }
        };
        let atfWasRunning = null;
        let atfWarmSession = null;
        let atfCoolSession = pendingCool;
        const updateAtfHistory = (d) => {
            const running = G.isNum(d.rpm) ? d.rpm >= ENGINE_RUNNING_RPM : null;
            const atf = d.atf;
            const now = Date.now();
            if (running === null) return;
            if (running) {
                if (atfCoolSession) {
                    // A new engine run ends an interrupted cooling observation.
                    atfCoolSession = null;
                    pendingCool = null;
                    saveHistory();
                }
                if (!atfWarmSession && G.isNum(atf) && atf < 30) {
                    atfWarmSession = { start: mono(), startTemp: atf, outside: G.isNum(d.outside) ? d.outside : null };
                }
                if (atfWarmSession && G.isNum(atf) && atf >= 30) {
                    atfHistory.push({ kind: 'atf-warm', at: now, outside: atfWarmSession.outside,
                        startTemp: atfWarmSession.startTemp, minutes: (mono() - atfWarmSession.start) / 60000 });
                    atfHistory = atfHistory.slice(-MAX_HISTORY);
                    saveHistory();
                    log.info('OSA ATF warm-up history saved');
                    atfWarmSession = null;
                }
            } else {
                if (atfWasRunning === true) {
                    atfWarmSession = null;
                    if (G.isNum(atf) && atf > 40) {
                        atfCoolSession = { startTemp: atf, startedAt: now };
                        pendingCool = atfCoolSession;
                        saveHistory();
                    }
                }
                if (atfCoolSession && G.isNum(atf) && atf <= 30) {
                    atfHistory.push({ kind: 'atf-cool', at: now, startTemp: atfCoolSession.startTemp,
                        minutes: Math.max(0, (now - atfCoolSession.startedAt) / 60000) });
                    atfHistory = atfHistory.slice(-MAX_HISTORY);
                    atfCoolSession = null;
                    pendingCool = null;
                    saveHistory();
                    log.info('OSA ATF cool-down history saved');
                }
            }
            atfWasRunning = running;
        };
        const atfAverage = (kind) => {
            const rows = atfHistory.filter((x) => x.kind === kind);
            return rows.length ? rows.reduce((sum, x) => sum + x.minutes, 0) / rows.length : null;
        };
        let warmSession = null;
        let currentStart = null;
        let sessionDone = false;
        const similarHistory = (targetOil, targetCoolant) => {
            if (!currentStart) return null;
            for (let tol = 1; tol <= 5; tol++) {
                const matches = history.filter((x) => Math.abs(x.outside - currentStart.outside) <= tol && Math.abs(x.oilStart - currentStart.oilStart) <= tol && Math.abs(x.coolantStart - currentStart.coolantStart) <= tol && x.oilTarget === targetOil && x.coolantTarget === targetCoolant);
                if (matches.length) {
                    return {
                        oil: matches.reduce((sum, x) => sum + x.oilMin, 0) / matches.length,
                        coolant: matches.reduce((sum, x) => sum + x.coolantMin, 0) / matches.length,
                        count: matches.length, tolerance: tol
                    };
                }
            }
            return null;
        };
        const updateWarmHistory = (d, oilTarget, coolantTarget) => {
            const now = mono();
            if (d.demo || !G.isNum(d.rpm)) { warmSession = null; return; }
            if (d.rpm >= ENGINE_RUNNING_RPM) {
                // A completed warm-up has no active session until the engine stops.
                // Without this guard the next render dereferences warmSession=null.
                if (sessionDone) return;
                if (!warmSession) {
                    if (!G.isNum(d.oil) || !G.isNum(d.coolant) || !G.isNum(d.outside)) return;
                    warmSession = { start: now, outside: d.outside, oilStart: d.oil, coolantStart: d.coolant,
                        oilTarget, coolantTarget, oilAt: null, coolantAt: null };
                    currentStart = { outside: d.outside, oilStart: d.oil, coolantStart: d.coolant };
                }
                if (warmSession.oilAt === null && G.isNum(d.oil) && d.oil >= warmSession.oilTarget) warmSession.oilAt = (now - warmSession.start) / 60000;
                if (warmSession.coolantAt === null && G.isNum(d.coolant) && d.coolant >= warmSession.coolantTarget) warmSession.coolantAt = (now - warmSession.start) / 60000;
                if (warmSession.oilAt !== null && warmSession.coolantAt !== null) {
                    history.push({ at: Date.now(), outside: warmSession.outside, oilStart: warmSession.oilStart,
                        coolantStart: warmSession.coolantStart, oilTarget: warmSession.oilTarget,
                        coolantTarget: warmSession.coolantTarget, oilMin: warmSession.oilAt, coolantMin: warmSession.coolantAt });
                    if (history.length > MAX_HISTORY) history = history.slice(-MAX_HISTORY);
                    saveHistory();
                    log.info('OSA warm-up history saved (' + history.length + ' records)');
                    warmSession = null;
                    sessionDone = true;
                }
            } else {
                // Engine stopped: discard an incomplete session and arm the next start.
                warmSession = null;
                sessionDone = false;
            }
        };
        const mono = () => { const h = process.hrtime(); return h[0] * 1000 + h[1] / 1e6; };
        const car = managedData.create({onStatus: (scope, status) => {
            const message = 'OSA Data Tool ' + scope + ': ' + status;
            if (status === 'ready') log.info(message);
            else log.warn(message);
        }});
        const oilWarmTarget = () => Number(ctx.settings.get('warmOil')) || 80;
        // Notification Center owns target and duration decisions; only detected equipment limits targets.
        const notificationTargets = () => notificationConfig.selectTargets({
            cluster: ctx.settings.values.cluster6wbAvailable === true,
            hud: ctx.settings.values.hudAvailable === true
        });
        const notificationDurationSeconds = () => ctx.settings.get('notificationDuration');
        const notificationDurationMs = () => notificationConfig.durationMs(notificationDurationSeconds());
        const previewTargets = () => notificationTargets();
        const notificationSync = notificationSettingsSync.create({
            app: 'osa',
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
                log.warn('OSA notification settings sync: ' + String(error && error.message || error)));
        }
        // Preview is a user-requested display sample; no oil temperature or DDE is needed.
        ctx.settings.onAction('clusterBcTest', () => {
            const targets = previewTargets();
            if (!targets.length) {
                log.info('OSA notification preview: no enabled available target');
                return;
            }
            // Manual preview is independent of live engine temperature.
            oilNotification.show(log, getLanguage(), oilWarmTarget(), 'preview', targets, notificationDurationMs());
        });
        const background = require('./background-registration');
        background.start(log, () => ({
            enabled: notificationSync.isEnabled(),
            equipment: backgroundEquipment,
            targets: notificationTargets(),
            durationSeconds: notificationDurationSeconds(),
            target: oilWarmTarget(),
            language: getLanguage()
        }), ctx.settings);
        const hist = [];
        let lastHist = 0;
        // Keep the calculated heating rate stable between samples. The display
        // refreshes faster than the vehicle signals, so update this only on a
        // new temperature sample rather than on every rendered frame.
        const rateState = {
            oil: { sample: 0, rate: null },
            coolant: { sample: 0, rate: null }
        };
        car.onSample((d) => {
            const now = mono();
            if (now - lastHist > 5000 && (G.isNum(d.oil) || G.isNum(d.coolant))) {
                lastHist = now;
                hist.push([now, d.oil, d.coolant]);
                while (hist.length > 240) hist.shift();
            }
        }, () => {
            hist.length = 0;
            lastHist = 0;
            rateState.oil = { sample: 0, rate: null };
            rateState.coolant = { sample: 0, rate: null };
        });

        const TYPICAL = { oil: { drive: 4, idle: 1.5 }, coolant: { drive: 7, idle: 3 } };
        function measured(idx) {
            const last = hist.length ? hist[hist.length - 1][0] : 0;
            const pts = hist.filter((h) => G.isNum(h[idx]) && last - h[0] < 180000);
            if (pts.length < 4) return { rate: null, span: 0 };
            const n = pts.length;
            const mx = pts.reduce((a, p) => a + p[0], 0) / n;
            const my = pts.reduce((a, p) => a + p[idx], 0) / n;
            let num = 0, den = 0;
            pts.forEach((p) => { num += (p[0] - mx) * (p[idx] - my); den += (p[0] - mx) * (p[0] - mx); });
            return { rate: den ? num / den * 60000 : null, span: pts[n - 1][0] - pts[0][0] };
        }
        function eta(key, temp, target, d) {
            if (!G.isNum(temp)) return { state: 'none' };
            if (temp >= target) return { state: 'ready' };
            if (G.isNum(d.rpm) && d.rpm < 300) return { state: 'off' };
            const m = measured(key === 'oil' ? 1 : 2);
            const typ = TYPICAL[key][G.isNum(d.speed) && d.speed > 10 ? 'drive' : 'idle'];
            const w = G.clamp(m.span / 120000, 0, 1);
            const sample = hist.length ? hist[hist.length - 1][0] : 0;
            const state = rateState[key];
            if (sample && sample !== state.sample) {
                state.sample = sample;
                // Ignore implausible one-window spikes, then ease toward the
                // measured B57 warm-up rate instead of letting ETA jump.
                const ceiling = key === 'oil' ? 10 : 15;
                const observed = G.isNum(m.rate) ? G.clamp(m.rate, -1.5, ceiling) : typ;
                const candidate = w * observed + (1 - w) * typ;
                state.rate = G.isNum(state.rate) ? state.rate * 0.7 + candidate * 0.3 : candidate;
            }
            const rate = G.isNum(state.rate) ? state.rate : typ;
            if (w > 0.8 && rate < 0.15) return { state: 'stalled', rate };
            return { state: 'warming', min: (target - temp) / Math.max(0.15, rate), rate, est: w < 0.5 };
        }
        function etaRow(cv, t, y, label, e, target, historical) {
            fitText(cv, label, 952, y, 22, t.dim, 360, { font: 'bold', spacing: 1 });
            let big, color = t.text, unit = '', right = '';
            if (e.state === 'ready') { big = 'READY'; color = t.ok; }
            else if (e.state === 'off') { big = 'ENGINE OFF'; color = t.dim; }
            else if (e.state === 'stalled') { big = 'NOT WARMING'; color = t.warn; right = 'drive to warm up'; }
            else if (e.state === 'warming') { big = e.min > 60 ? '>60' : '~' + Math.max(1, Math.round(e.min)); unit = 'min'; }
            else { big = '--'; color = t.dim; }
            const bw = cv.text(big, 952, y + 54, unit ? 52 : 38, color, { font: unit || big === '--' ? 'num' : 'bold', spacing: unit ? 0 : 1 });
            if (unit) cv.text('min', 960 + bw, y + 54, 25, t.dim);
            const targetText = translate('Target temperature') + ': ' + Math.round(target) + ' °C';
            fitText(cv, targetText, 1552, y, 21, t.dim, 220, { align: 'right' });
            if (right) cv.text(right, 1552, y + 48, 21, t.dim, { align: 'right' });
            if (historical !== null && historical !== undefined) {
                const histText = '(' + Math.max(1, Math.round(historical)) + ' min)';
                cv.text(histText, 1552, y + 54, 24, t.dim, { align: 'right', font: 'num' });
            }
            if (e.state === 'warming' && e.est) cv.text('estimate', 1552, y + 48, 18, t.dim, { align: 'right' });
        }

        const tabs = ['Engine', 'Transmission', 'Statistics', 'Settings', 'About'];

        function render() {
            const t = ctx.theme();
            const cv = ctx.canvas(W, H).clear(t.bg);

            const d = car.data();
            const oilTarget = oilWarmTarget();
            const coolantTarget = Number(ctx.settings.get('warmCoolant')) || 80;
            updateWarmHistory(d, oilTarget, coolantTarget);
            updateAtfHistory(d);

            if (page === 0) {
                const oil = G.isNum(d.oil) ? d.oil : null;
                const status = oil === null ? 'Oil temperature unavailable' : (d.demo ? 'DEMO DATA' : 'LIVE');
                const statusColor = oil === null ? t.dim : (d.demo ? t.warn : t.ok);

                // Engine page keeps BOTH Warm-Up temperature gauges:
                // engine oil and engine coolant. Transmission page is oil-only.
                G.segBar(cv, t, 24, 44, 880, 250, {
                    label: translate('Engine oil'),
                    value: oil,
                    unit: '°C',
                    decimals: 0,
                    min: 0,
                    max: 150,
                    step: 10,
                    scale: { every: 25 },
                    zones: [
                        { from: 120, to: 135, color: 'warn' },
                        { from: 135, to: 160, color: 'crit' }
                    ],
                    ramp: 'hot',
                    limit: 120
                });
                G.segBar(cv, t, 24, 311, 880, 200, {
                    label: translate('Coolant'),
                    value: G.isNum(d.coolant) ? d.coolant : null,
                    unit: '°C',
                    decimals: 0,
                    min: 0,
                    max: 150,
                    step: 10,
                    scale: { every: 25 },
                    zones: [
                        { from: 105, to: 120, color: 'warn' },
                        { from: 120, to: 150, color: 'crit' }
                    ],
                    ramp: 'hot',
                    limit: 105
                });

                const historical = similarHistory(oilTarget, coolantTarget);
                G.panel(cv, t, 928, 44, 648, 468, null);
                cv.roundRect(952, 70, 600, 60, 10, withAlpha(statusColor, 0.22));
                fitText(cv, status, 1252, 110, status.length > 14 ? 30 : 38, statusColor, 550, {
                    align: 'center', font: 'bold', spacing: 2
                });
                cv.text('OUTSIDE TEMPERATURE', 952, 170, 22, t.dim, { font: 'bold', spacing: 1.5 });
                const outsideText = G.isNum(d.outside) ? ((d.outside > 0 ? '+' : '') + d.outside.toFixed(1)) : '--';
                cv.text(outsideText, 952, 225, 42, G.isNum(d.outside) ? t.text : t.dim, { font: 'num' });
                cv.text('°C', 1045, 225, 25, t.dim);
                etaRow(cv, t, 270, 'OIL READY IN', eta('oil', d.oil, oilTarget, d), oilTarget, historical ? historical.oil : null);
                etaRow(cv, t, 370, 'COOLANT READY IN', eta('coolant', d.coolant, coolantTarget, d), coolantTarget, historical ? historical.coolant : null);
                cv.text('Data Tool', 952, 475, 17, t.dim);
            } else if (page === 1) {
                const live = G.isNum(d.atf);
                const value = live ? d.atf : null;
                const status = live ? 'LIVE' : 'WAITING FOR DATA';
                const statusColor = live ? t.ok : t.dim;

                // Match the Engine oil page layout; only the data source and
                // transmission-specific temperature zones differ.
                G.segBar(cv, t, 24, 44, 880, 225, {
                    label: translate('Oil'),
                    value,
                    unit: '°C',
                    decimals: 0,
                    min: 0,
                    max: 150,
                    step: 10,
                    scale: { every: 25 },
                    zones: [
                        { from: 90, to: 110, color: 'warn' },
                        { from: 110, to: 150, color: 'crit' }
                    ],
                    ramp: 'hot',
                    limit: 110
                });

                G.panel(cv, t, 928, 44, 648, 468, null);
                cv.roundRect(952, 70, 600, 60, 10, withAlpha(statusColor, 0.22));
                fitText(cv, status, 1252, 110, status.length > 14 ? 30 : 38, statusColor, 550, {
                    align: 'center', font: 'bold', spacing: 2
                });

                cv.text('TRANSMISSION OIL TEMPERATURE', 952, 170, 22, t.dim, {
                    font: 'bold', spacing: 1.5
                });
                cv.text(value === null ? '--' : String(Math.round(value)), 952, 245, 62, value === null ? t.dim : t.text, {
                    font: 'num'
                });
                cv.text('°C', value === null ? 1010 : 1018, 245, 27, t.dim);

                const engineRunning = G.isNum(d.rpm) && d.rpm >= ENGINE_RUNNING_RPM;
                const atfMode = value !== null && value < 30 ? 'heat'
                    : (value !== null && value > 40 && !engineRunning ? 'cool' : null);
                if (atfMode === 'heat') {
                    cv.text('ATF HEAT-UP · TO 30°C', 952, 345, 20, t.dim, { font: 'bold', spacing: 1 });
                    const warmAvg = atfAverage('atf-warm');
                    const warmElapsed = atfWarmSession ? Math.max(1, Math.round((mono() - atfWarmSession.start) / 60000)) : null;
                    cv.text(atfWarmSession ? (translate('Elapsed') + ': ' + warmElapsed + ' min') :
                        (warmAvg === null ? 'COLLECTING DATA' : translate('Average') + ': ' + Math.round(warmAvg) + ' min'), 952, 385, 26, atfWarmSession ? t.text : t.dim);
                } else if (atfMode === 'cool') {
                    cv.text('ATF COOL-DOWN · TO 30°C', 952, 345, 20, t.dim, { font: 'bold', spacing: 1 });
                    const coolAvg = atfAverage('atf-cool');
                    const coolElapsed = atfCoolSession ? Math.max(1, Math.round((Date.now() - atfCoolSession.startedAt) / 60000)) : null;
                    cv.text(atfCoolSession ? (translate('Elapsed') + ': ' + coolElapsed + ' min') :
                        (coolAvg === null ? 'COLLECTING DATA' : translate('Average') + ': ' + Math.round(coolAvg) + ' min'), 952, 385, 26, atfCoolSession ? t.text : t.dim);
                } else {
                    cv.text('SERVICE TEMPERATURE MONITOR', 952, 345, 20, t.dim, { font: 'bold', spacing: 1 });
                    cv.text('HEAT <30°C  ·  COOL >40°C + ENGINE OFF', 952, 385, 20, t.dim);
                }
                cv.text('One service mode at a time · HEAT / COOL', 952, 445, 18, t.dim);
                cv.text('Data Tool', 952, 475, 17, t.dim);
            } else if (page === 2) {
                G.panel(cv, t, 24, 44, 1552, 468, null);
                const statsHistory = history.filter((x) => x.oilTarget === oilTarget && x.coolantTarget === coolantTarget);
                cv.text('ENGINE WARM-UP HISTORY', 64, 95, 27, t.text, { font: 'bold', spacing: 2 });
                cv.text('RECORDS', 64, 145, 18, t.dim, { font: 'bold' });
                cv.text(String(statsHistory.length), 64, 205, 42, t.text, { font: 'num' });
                const avgOil = statsHistory.length ? statsHistory.reduce((s, x) => s + x.oilMin, 0) / statsHistory.length : null;
                const avgCoolant = statsHistory.length ? statsHistory.reduce((s, x) => s + x.coolantMin, 0) / statsHistory.length : null;
                fitText(cv, 'OIL AVERAGE', 300, 145, 18, t.dim, 247, { font: 'bold' });
                cv.text(avgOil === null ? '--' : Math.round(avgOil) + ' min', 300, 205, 32, avgOil === null ? t.dim : t.text, { font: 'num' });
                cv.text('COOLANT AVERAGE', 570, 145, 18, t.dim, { font: 'bold' });
                cv.text(avgCoolant === null ? '--' : Math.round(avgCoolant) + ' min', 570, 205, 32, avgCoolant === null ? t.dim : t.text, { font: 'num' });
                cv.text('TRANSMISSION ATF HISTORY', 64, 285, 27, t.text, { font: 'bold', spacing: 2 });
                const warmRows = atfHistory.filter((x) => x.kind === 'atf-warm');
                const coolRows = atfHistory.filter((x) => x.kind === 'atf-cool');
                fitText(cv, 'WARM-UP RECORDS', 64, 345, 18, t.dim, 220, { font: 'bold' });
                cv.text(String(warmRows.length), 64, 400, 30, t.text, { font: 'num' });
                cv.text('AVERAGE TO 30°C', 300, 345, 18, t.dim, { font: 'bold' });
                cv.text(atfAverage('atf-warm') === null ? '--' : Math.round(atfAverage('atf-warm')) + ' min', 300, 400, 30, t.text, { font: 'num' });
                fitText(cv, 'COOL-DOWN RECORDS', 700, 345, 18, t.dim, 244, { font: 'bold' });
                cv.text(String(coolRows.length), 700, 400, 30, t.text, { font: 'num' });
                cv.text('AVERAGE TO 30°C', 960, 345, 18, t.dim, { font: 'bold' });
                cv.text(atfAverage('atf-cool') === null ? '--' : Math.round(atfAverage('atf-cool')) + ' min', 960, 400, 30, t.text, { font: 'num' });
                cv.text('ATF warm-up starts below 30°C; cool-down starts above 40°C after engine stop.', 64, 470, 18, t.dim);
            } else if (page === 3) {
                settingsCanvas.draw(cv, t);
            } else if (page === 4) {
                renderAbout(cv, t);
            }

            if (cv.standardSettingsTab) {
                cv.tabInfo = { tabs, sel: page, badges: [] };
                G.frame(cv, t, ['Engine', 'Transmission', 'Statistics', 'Settings', 'About'],
                    page === 3 ? 4 : page, []);
            } else {
                cv.tabInfo = null;
                G.frame(cv, t, tabs, page, []);
            }
            const pageButtonLabel = notices.active() ? notices.buttonLabel() : translate('Next page');
            if (pageButtonLabel && pageButtonLabel !== nativePageButtonLabel) {
                nativePageButtonLabel = pageButtonLabel;
                ui.text('BTN_PAGE', pageButtonLabel);
            }
            notices.draw(cv, t, render);
            return ui.image('MAIN_GFX', cv);
        }

        ctx.onScroll(delta => {
            if (notices.active()) return false;
            if (page === 3) return settingsCanvas.scroll(delta);
            if (page !== 4) return false;
            const next = Math.max(0, Math.min(maxAboutScroll, aboutScroll + delta));
            if (next === aboutScroll) return false;
            aboutScroll = next;
            return true;
        });

        const switchPage = (next) => {
            if (notices.active()) return;
            page = (next + 5) % 5;

            return render();
        };

        function pageBy(direction) {
            if (notices.active()) {
                if (direction > 0) notices.next();
                else notices.previous();
                return render();
            }
            return switchPage(page + direction);
        }
        ui.onClick('BTN_PAGE', () => pageBy(1));
        ui.onClick('BTN_PREV', () => pageBy(-1));
        ctx.onTab((i) => {
            if (i !== page && i >= 0 && i < tabs.length) return switchPage(i);
        });

        ui.onVisible((name, on) => {
            if (name === 'MAIN' && on) refreshClusterEquipment().catch(error => log.warn('OSA Car Equipment: ' + error));
            if (name === 'MAIN') car.setVisible(on);
        });
        car.setVisible(ui.isVisible('MAIN'));
        const dataTimer = setInterval(() => car.poll(), 250);
        dataTimer.unref();
        car.poll();

        ctx.loop('MAIN', 4, render);
        render()
            .then(() => log.info('OSA first frame rendered'))
            .catch((e) => log.warn('OSA first render: ' + e));
    },
});
