'use strict';

// Serialized automatic update task runtime for MGU Store Notify.
//
// The runtime never downloads, verifies, installs or reboots by itself. It
// drives the existing MGU Updater public socket API one component at a time:
// request `install <id>`, wait for the updater to finish its own
// download -> SHA-256 verify -> install -> verify sequence, then check the
// component's real state before moving to the next one. Task state is kept
// atomically in task-state.json so a service restart or a head-unit reboot
// verifies the actual state before anything is requested again.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pendingObserver = require('./pending-restart-observer');

const STATE_VERSION = 1;
const FINAL_TASK_STATUSES = ['completed', 'completed-with-errors', 'failed', 'blocked'];
const TASK_STATUSES = ['pending', 'running', 'waiting-updater', 'waiting-online'].concat(FINAL_TASK_STATUSES);
const TARGET_STATUSES = ['pending', 'requesting', 'requested', 'installed', 'failed', 'superseded'];
const LEGACY_TRANSIENT_BLOCK = /^(?:updater-unstable|updater-unavailable)(?::|$)/i;
const CRITICAL_IDS = ['mgu-updater', 'mgu-deploy', 'mgu-uplink', 'mgu-python', 'app-privacy', 'mgu-render', 'robertn_store', 'dzooky_store'];
const STORE_IDS = ['robertn_store', 'dzooky_store'];
const PROGRESS_DURATION_MS = 2500;
const DEFAULT_NOTIFICATION_DURATION_MS = PROGRESS_DURATION_MS;
const MIN_NOTIFICATION_DURATION_MS = 500;
const MAX_NOTIFICATION_DURATION_MS = 15000;
const ACTIVE_LOCKS = new Set();

function errorText(error) {
    return String(error && error.message || error).slice(0, 160);
}

function shortHash(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function isStoreComponent(id, title) {
    const value = String(id || '');
    if (STORE_IDS.indexOf(value) >= 0) return true;
    if (title && String(title).toLowerCase() === 'store') return true;
    return /(?:^|[-_])store(?:$|[-_])/i.test(value) && !/notify/i.test(value);
}

function isCriticalComponent(id, title) {
    const value = String(id || '');
    if (CRITICAL_IDS.indexOf(value) >= 0) return true;
    return isStoreComponent(value, title);
}

// Matches MGU Store's startPending: an app change queued for the next start
// (iDrive 8), or an older updater's pending restart of an app update.
function startPending(row) {
    if (!row || typeof row !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(row, 'nextStart')) return row.nextStart === 'install';
    return row.pendingReboot === true && row.kind === 'app' &&
        (row.status === 'update' || row.status === 'available');
}

// Same real-update filter as the existing update notification count, applied
// to every installed component kind, including apps, tools, libraries, the
// Store and any other component the MGU Store updates.
function isUpdatableComponent(row) {
    return !!row && typeof row === 'object' &&
        row.status === 'update' &&
        typeof row.installed === 'string' && row.installed.length > 0 &&
        row.compat !== 'no' && !row.blocked && !startPending(row);
}

function collectTitles(row) {
    const out = {};
    if (!row || !row.texts || typeof row.texts !== 'object' || Array.isArray(row.texts)) return out;
    let count = 0;
    for (const language of Object.keys(row.texts)) {
        if (count >= 64) break;
        const entry = row.texts[language];
        if (!entry || typeof entry !== 'object') continue;
        const title = entry.title;
        if (typeof title !== 'string') continue;
        const clean = title.trim().slice(0, 120);
        if (!clean || !/^[A-Za-z0-9_-]{2,16}$/.test(language)) continue;
        out[language] = clean;
        count++;
    }
    return out;
}

function usableTitle(value, id) {
    if (typeof value !== 'string') return '';
    const clean = value.trim().slice(0, 120);
    if (!clean) return '';
    if (id && clean.toLowerCase() === String(id).toLowerCase()) return '';
    return clean;
}

function targetTitle(row) {
    const id = row && typeof row.id === 'string' ? row.id : '';
    const base = usableTitle(row && row.title, id);
    if (base) return base;
    const titles = collectTitles(row);
    if (usableTitle(titles.en, id)) return titles.en;
    const first = Object.keys(titles).map(key => usableTitle(titles[key], id)).find(Boolean);
    return first || '';
}

function resolveTargetTitle(target, language) {
    if (!target || typeof target !== 'object') return '';
    const id = typeof target.id === 'string' ? target.id : '';
    const titles = target.titles && typeof target.titles === 'object' ? target.titles : null;
    if (titles && typeof language === 'string' && language) {
        const exactKey = Object.keys(titles).find(key => key.toLowerCase() === language.toLowerCase());
        if (exactKey) {
            const exact = usableTitle(titles[exactKey], id);
            if (exact) return exact;
        }
        const base = language.toLowerCase().split('-')[0];
        const baseKey = Object.keys(titles).find(key => key.toLowerCase().split('-')[0] === base);
        if (baseKey) {
            const matched = usableTitle(titles[baseKey], id);
            if (matched) return matched;
        }
    }
    const baseTitle = usableTitle(target.title, id);
    if (baseTitle) return baseTitle;
    if (titles) {
        if (usableTitle(titles.en, id)) return titles.en;
        const first = Object.keys(titles).map(key => usableTitle(titles[key], id)).find(Boolean);
        if (first) return first;
    }
    // Never fall back to the repository name / internal component id for a
    // user-visible progress notification.
    return '';
}

function refreshTargetTitle(target, row) {
    if (!target || !row || typeof row !== 'object') return;
    target.kind = typeof row.kind === 'string' && row.kind ? row.kind : null;
    const titles = collectTitles(row);
    if (Object.keys(titles).length) target.titles = titles;
    const title = targetTitle(row);
    if (title) target.title = title;
}

function collectTargets(state) {
    if (!state || typeof state !== 'object' || !Array.isArray(state.components)) return null;
    const seen = Object.create(null);
    const targets = [];
    for (const row of state.components) {
        if (!isUpdatableComponent(row) || typeof row.id !== 'string' || !row.id) continue;
        if (seen[row.id]) continue;
        seen[row.id] = true;
        targets.push({
            id: row.id,
            kind: typeof row.kind === 'string' ? row.kind : null,
            title: targetTitle(row),
            titles: collectTitles(row),
            source: typeof row.source === 'string' ? row.source : null,
            fromVersion: row.installed,
            targetVersion: typeof row.version === 'string' && row.version ? row.version : row.installed,
            installedVersion: null,
            status: 'pending',
            error: null,
            attempts: 0,
            requestedAt: null,
            completedAt: null
        });
    }
    // MGU Store last: its update can restart the Store/MainApp and must not
    // cut off the components still waiting in this task.
    const normal = targets.filter(target => !isStoreComponent(target.id, target.title));
    const store = targets.filter(target => isStoreComponent(target.id, target.title));
    return normal.concat(store);
}

function findRow(state, target) {
    if (!state || !Array.isArray(state.components)) return null;
    let fallback = null;
    for (const row of state.components) {
        if (!row || row.id !== target.id) continue;
        if (!target.source || row.source === target.source) return row;
        if (!fallback && !row.blocked) fallback = row;
    }
    return fallback;
}

function parseSemver(value) {
    if (typeof value !== 'string') return null;
    const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(value.trim());
    if (!match) return null;
    const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
    return parts.every(Number.isSafeInteger) ? parts : null;
}

function compareSemver(left, right) {
    for (let i = 0; i < 3; i++) {
        if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
    }
    return 0;
}

function rowInstalled(row, target) {
    if (!row || !target || row.error) return false;
    if (row.blocked) return false;
    if (row.compat === 'no') return false;
    if (row.id !== target.id) return false;
    if ((row.source == null ? null : row.source) !== (target.source == null ? null : target.source)) return false;
    if (row.status !== 'installed' && row.status !== 'newer') return false;
    const installed = parseSemver(row.installed);
    const wanted = parseSemver(target.targetVersion);
    if (!installed || !wanted) return false;
    return compareSemver(installed, wanted) >= 0;
}

function rowNeedsRestart(row) {
    return !!row && (row.pendingReboot === true || row.nextStart === 'install' || row.nextStart === 'remove');
}

function isStableUpdater(state) {
    return !!state && state.type === 'state' && Array.isArray(state.components) &&
        state.rebooting !== true && !state.safeMode && state.online !== false;
}

function updaterBusy(state) {
    if (!state || typeof state !== 'object') return false;
    if (state.busy) return true;
    if (!Array.isArray(state.components)) return false;
    return state.components.some(component => component && component.queued === true);
}

function unstableReason(state) {
    if (!state || typeof state !== 'object') return 'invalid updater state';
    if (state.type !== 'state') return 'invalid updater state type';
    if (!Array.isArray(state.components)) return 'components unavailable';
    if (state.rebooting === true) return 'updater restarting';
    if (state.safeMode) return 'safe mode active';
    if (state.online === false) return 'updater offline';
    return 'updater state unstable';
}

function maxProgress(text) {
    const chars = Array.from(String(text || ''));
    return chars.length > 90 ? chars.slice(0, 87).join('').replace(/\s+$/, '') + '...' : chars.join('');
}

// Component kinds come from the authoritative Updater/catalog metadata:
// only "app" and "tool" get a specific label; missing or other kinds keep the
// neutral installing wording instead of guessing from the id or title.
function progressMessageKind(kind) {
    if (kind === 'app') return 'installingApp';
    if (kind === 'tool') return 'installingTool';
    return 'installing';
}

// Every Background Tool notification is rendered without blinking. Display
// duration comes from the current MGU Store Notify handoff `timing.durationMs`
// (validated to the Notification Tool 500..15000 ms range), with a safe
// 2500 ms fallback when missing or invalid.
function notificationTiming(reg) {
    const t = reg && reg.timing;
    const duration = t && t.durationMs;
    if (Number.isInteger(duration) && duration >= MIN_NOTIFICATION_DURATION_MS &&
        duration <= MAX_NOTIFICATION_DURATION_MS) {
        return { blinkMs: 0, durationMs: duration };
    }
    return { blinkMs: 0, durationMs: DEFAULT_NOTIFICATION_DURATION_MS };
}

function classifyInstallRequestError(error) {
    const message = String(error && (error.updaterError || error.message) || error).slice(0, 160);
    const code = error && error.code ? String(error.code) : '';
    if (code === 'UPDATER_REFUSED' ||
        /(?:is not in any source|is blocked|is for iDrive|needs a |installed, and no source|unknown op|not installable|already installed)/i.test(message))
        return { kind: 'refused', message };
    if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' ||
        /(?:^|[^A-Z])(?:ENOENT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)(?:[^A-Z]|$)/.test(message))
        return { kind: 'not-sent', message };
    if (/head unit is restarting|rebooting/i.test(message))
        return { kind: 'not-sent', message };
    if (/forbidden|safe mode|invalid reply|too large/i.test(message))
        return { kind: 'critical', message };
    if (/timeout|closed|socket|unavailable|EPIPE|ECONNRESET|ENOTCONN/i.test(message))
        return { kind: 'ambiguous', message };
    // An unknown failure after the request was persisted is treated as an
    // uncertain install outcome: never blindly resend the next time.
    return { kind: 'ambiguous', message };
}

function normalizeGear(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { valid: false, value: null };
    const stage = value.value;
    if (value.valid === true && ['P', 'R', 'N', 'D'].indexOf(stage) >= 0) return { valid: true, value: stage };
    return { valid: false, value: null };
}

function normalizeTask(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.cycleId !== 'string' || !raw.cycleId) return null;
    if (!Array.isArray(raw.targets)) return null;
    const targets = [];
    for (const target of raw.targets) {
        if (!target || typeof target !== 'object' || typeof target.id !== 'string' || !target.id) return null;
        if (TARGET_STATUSES.indexOf(target.status) < 0) return null;
        const titles = {};
        if (target.titles && typeof target.titles === 'object' && !Array.isArray(target.titles)) {
            let count = 0;
            for (const language of Object.keys(target.titles)) {
                if (count >= 64) break;
                const value = target.titles[language];
                if (typeof value !== 'string' || !value.trim() || !/^[A-Za-z0-9_-]{2,16}$/.test(language)) continue;
                titles[language] = value.trim().slice(0, 120);
                count++;
            }
        }
        targets.push({
            id: target.id,
            kind: typeof target.kind === 'string' ? target.kind : null,
            title: typeof target.title === 'string' && target.title ? target.title : target.id,
            titles,
            source: typeof target.source === 'string' ? target.source : null,
            fromVersion: typeof target.fromVersion === 'string' ? target.fromVersion : null,
            targetVersion: typeof target.targetVersion === 'string' ? target.targetVersion : null,
            installedVersion: typeof target.installedVersion === 'string' ? target.installedVersion : null,
            status: target.status,
            error: target.error == null ? null : String(target.error).slice(0, 160),
            attempts: Number.isInteger(target.attempts) && target.attempts >= 0 ? target.attempts : 0,
            requestedAt: typeof target.requestedAt === 'number' ? target.requestedAt : null,
            completedAt: typeof target.completedAt === 'number' ? target.completedAt : null
        });
    }
    let status = typeof raw.status === 'string' ? raw.status : 'pending';
    if (TASK_STATUSES.indexOf(status) < 0) return null;
    let reason = raw.reason == null ? null : String(raw.reason).slice(0, 200);
    // Older 0.3.7 builds stopped the workflow when Uplink/Updater temporarily
    // vanished. Treat those transient dependency blocks as resumable waiting.
    if (status === 'blocked' && reason && LEGACY_TRANSIENT_BLOCK.test(reason)) {
        status = 'waiting-updater';
        reason = null;
    }
    return {
        cycleId: raw.cycleId,
        bootId: typeof raw.bootId === 'string' ? raw.bootId : '',
        wake: raw.wake === true,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
        status,
        reason,
        targets,
        currentId: typeof raw.currentId === 'string' ? raw.currentId : null,
        verificationPending: raw.verificationPending === true,
        availabilityNotice: normalizeNotice(raw.availabilityNotice),
        completionNotice: raw.completionNotice ? normalizeCompletionNotice(raw.completionNotice) : null,
        recovery: raw.recovery && typeof raw.recovery === 'object' ? raw.recovery : null,
        installedCount: Number.isInteger(raw.installedCount) && raw.installedCount >= 0 ? raw.installedCount : 0,
        failedCount: Number.isInteger(raw.failedCount) && raw.failedCount >= 0 ? raw.failedCount : 0,
        total: Number.isInteger(raw.total) && raw.total >= 0 ? raw.total : targets.length,
        partial: raw.partial === true
    };
}

function normalizeNotice(raw) {
    if (!raw || typeof raw !== 'object') return { id: '', sentTargets: [], done: false, lastAttemptAt: null, cycleId: null };
    return {
        id: typeof raw.id === 'string' ? raw.id : '',
        sentTargets: Array.isArray(raw.sentTargets)
            ? raw.sentTargets.filter(target => target === 'kombi' || target === 'hud')
            : [],
        done: raw.done === true,
        lastAttemptAt: typeof raw.lastAttemptAt === 'number' ? raw.lastAttemptAt : null,
        cycleId: typeof raw.cycleId === 'string' && raw.cycleId ? raw.cycleId : null
    };
}

function normalizeCompletionNotice(raw) {
    return {
        id: typeof raw.id === 'string' ? raw.id : '',
        kind: raw.kind === 'error' ? 'error' : 'completed',
        sentTargets: Array.isArray(raw.sentTargets)
            ? raw.sentTargets.filter(target => target === 'kombi' || target === 'hud')
            : [],
        done: raw.done === true,
        lastAttemptAt: typeof raw.lastAttemptAt === 'number' ? raw.lastAttemptAt : null
    };
}

function normalizePendingRestart(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    if (typeof raw.id !== 'string' || !raw.id) return null;
    const components = [];
    if (Array.isArray(raw.components)) {
        for (const component of raw.components) {
            if (!component || typeof component !== 'object') continue;
            if (typeof component.id !== 'string' || !component.id) continue;
            const normalized = pendingObserver.normalizeComponent(component);
            if (normalized) components.push(normalized);
        }
    }
    const origin = ['task', 'external', 'mixed'].indexOf(raw.origin) >= 0 ? raw.origin : 'task';
    return {
        id: raw.id,
        createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : 0,
        bootId: typeof raw.bootId === 'string' ? raw.bootId : '',
        cycleId: typeof raw.cycleId === 'string' ? raw.cycleId : null,
        status: 'pending',
        origin,
        armed: raw.armed !== false,
        observedAt: typeof raw.observedAt === 'number' ? raw.observedAt :
            (typeof raw.createdAt === 'number' ? raw.createdAt : 0),
        verificationError: typeof raw.verificationError === 'string' ? raw.verificationError : '',
        components,
        notice: normalizeNotice(raw.notice),
        waitingNotice: normalizeNotice(raw.waitingNotice),
        restartingNotice: normalizeNotice(raw.restartingNotice),
        lastGearKey: typeof raw.lastGearKey === 'string' ? raw.lastGearKey : '',
        restartRequestedAt: typeof raw.restartRequestedAt === 'number' ? raw.restartRequestedAt : null,
        restartRequestedBoot: typeof raw.restartRequestedBoot === 'string' ? raw.restartRequestedBoot : null,
        restartBlockedLog: typeof raw.restartBlockedLog === 'string' ? raw.restartBlockedLog : ''
    };
}

function normalizePersisted(raw) {
    if (!raw || typeof raw !== 'object' || raw.version !== STATE_VERSION) return null;
    const state = { version: STATE_VERSION, task: null, pendingRestart: null, savedAt: null };
    if (raw.task) {
        state.task = normalizeTask(raw.task);
        if (!state.task) return null;
    }
    if (raw.pendingRestart) {
        state.pendingRestart = normalizePendingRestart(raw.pendingRestart);
        if (!state.pendingRestart) return null;
    }
    return state;
}

function create(options) {
    options = options || {};
    const stateFile = options.stateFile || path.join(options.stateDir, 'task-state.json');
    const now = options.now || Date.now;
    const log = options.log || (() => {});
    const bootId = options.bootId === undefined ? '' : String(options.bootId);
    const requestStatus = options.requestStatus;
    const requestInstall = options.requestInstall;
    const getSettings = options.getSettings || (() => null);
    const notifier = options.notifier || {};
    const readGear = typeof options.readGear === 'function' ? options.readGear : null;
    const requestRestart = typeof options.requestRestart === 'function' ? options.requestRestart : null;
    const readDeployPending = typeof options.readDeployPending === 'function'
        ? options.readDeployPending
        : (options.deployStateFile
            ? (() => pendingObserver.readDeployPending({ deployStateFile: options.deployStateFile }))
            : (() => ({ ok: true, entries: [] })));
    if (typeof requestStatus !== 'function' || typeof requestInstall !== 'function')
        throw Error('Task runtime needs requestStatus and requestInstall');
    if (typeof notifier.text !== 'function' || typeof notifier.send !== 'function')
        throw Error('Task runtime needs a notifier');

    let state = loadPersisted();
    let inflight = null;
    let lastExternalDeployError = '';
    let lastExternalObserveError = '';
    let lastDormantPendingKey = '';
    const lockFile = stateFile + '.lock';
    const lockToken = process.pid + '-' + bootId + '-' + crypto.randomBytes(6).toString('hex');

    function loadPersisted() {
        try {
            const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            const parsed = normalizePersisted(raw);
            if (!parsed) throw Error('invalid task state');
            return parsed;
        } catch (error) {
            if (error && error.code !== 'ENOENT') log('task state unreadable');
            return { version: STATE_VERSION, task: null, pendingRestart: null, savedAt: null };
        }
    }

    function reloadIfNewer() {
        try {
            const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            const parsed = normalizePersisted(raw);
            if (parsed && parsed.savedAt && (!state.savedAt || parsed.savedAt >= state.savedAt) &&
                JSON.stringify(parsed) !== JSON.stringify(state)) {
                state = parsed;
                return true;
            }
        } catch (_) {}
        return false;
    }

    function pidAlive(pid) {
        if (!Number.isInteger(pid) || pid <= 0) return false;
        try { process.kill(pid, 0); return true; }
        catch (error) { return !!(error && error.code === 'EPERM'); }
    }

    function acquireLock() {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const fd = fs.openSync(lockFile, 'wx', 0o600);
                try {
                    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, bootId, token: lockToken }));
                    fs.fsyncSync(fd);
                } finally { fs.closeSync(fd); }
                ACTIVE_LOCKS.add(lockToken);
                return true;
            } catch (error) {
                if (!error || error.code !== 'EEXIST') return false;
                let current = null;
                let ageMs = 0;
                try { current = JSON.parse(fs.readFileSync(lockFile, 'utf8')); } catch (_) {}
                try { ageMs = Date.now() - fs.statSync(lockFile).mtimeMs; } catch (_) {}
                if (!current && ageMs < 5000) return false;
                const stale = !current || typeof current !== 'object' ||
                    (current.bootId && current.bootId !== bootId) ||
                    !pidAlive(current.pid) ||
                    (current.pid === process.pid && !ACTIVE_LOCKS.has(current.token));
                if (!stale) return false;
                try { fs.unlinkSync(lockFile); } catch (_) {}
            }
        }
        return false;
    }

    function releaseLock() {
        if (!ACTIVE_LOCKS.has(lockToken)) return;
        try {
            const current = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
            if (current && current.token === lockToken) fs.unlinkSync(lockFile);
        } catch (_) {}
        ACTIVE_LOCKS.delete(lockToken);
    }

    function withLockSync(fn) {
        if (!acquireLock()) return { busy: true, reason: 'task-lock-busy' };
        try { reloadIfNewer(); return fn(); }
        finally { releaseLock(); }
    }

    function persist() {
        state.savedAt = now();
        const tmp = stateFile + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
        try {
            fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
            fs.renameSync(tmp, stateFile);
        } catch (_) {
            try { fs.unlinkSync(tmp); } catch (__) {}
            log('task state write error');
        }
    }

    function settings() {
        const value = getSettings();
        return value && typeof value === 'object' ? value : null;
    }

    function formatText(kind, values) {
        const reg = settings();
        return notifier.text(kind, values || {}, reg);
    }

    function makeTask(cycleId, wake, updaterState, recovery) {
        const targets = collectTargets(updaterState);
        if (!targets || !targets.length) return null;
        const at = now();
        return {
            cycleId,
            bootId,
            wake: wake === true,
            createdAt: at,
            updatedAt: at,
            status: 'pending',
            reason: null,
            targets,
            currentId: null,
            verificationPending: true,
            availabilityNotice: { id: '', sentTargets: [], done: true, lastAttemptAt: null },
            completionNotice: null,
            recovery: recovery || null,
            installedCount: 0,
            failedCount: 0,
            total: targets.length,
            partial: false
        };
    }

    function restartComponent(item, row) {
        const source = item || {};
        const updaterRow = row && typeof row === 'object' ? row : null;
        let reason = source.reason;
        if (!reason && updaterRow) {
            if (typeof updaterRow.nextStart === 'string' && updaterRow.nextStart) reason = 'nextStart:' + updaterRow.nextStart;
            else if (updaterRow.pendingReboot === true) reason = 'pendingReboot';
        }
        return pendingObserver.normalizeComponent({
            id: source.id,
            title: source.title || (updaterRow && updaterRow.title) || source.id,
            targetVersion: source.targetVersion || (updaterRow && updaterRow.version) || null,
            kind: source.kind || (updaterRow && updaterRow.kind) || null,
            source: source.source || (updaterRow && updaterRow.source) || null,
            origin: source.origin || 'task',
            reason: reason || 'pendingReboot',
            observedAt: typeof source.observedAt === 'number' ? source.observedAt : now(),
            installedVersion: source.installedVersion || (updaterRow && updaterRow.installed) || null
        });
    }

    function addPendingRestart(components, cycleId) {
        const list = Array.isArray(components) ? components : [components];
        if (!state.pendingRestart) {
            const id = 'mgr-' + now() + '-' + crypto.randomBytes(5).toString('hex');
            state.pendingRestart = {
                id,
                createdAt: now(),
                bootId,
                cycleId: cycleId || (state.task && state.task.cycleId) || null,
                status: 'pending',
                origin: 'task',
                armed: true,
                observedAt: now(),
                verificationError: '',
                components: [],
                notice: {
                    id: 'msn-restart-' + shortHash(id),
                    sentTargets: [],
                    done: false,
                    lastAttemptAt: null,
                    cycleId: cycleId || (state.task && state.task.cycleId) || null
                },
                waitingNotice: {
                    id: 'msn-waitp-' + shortHash(id),
                    sentTargets: [],
                    done: false,
                    lastAttemptAt: null,
                    cycleId: cycleId || (state.task && state.task.cycleId) || null
                },
                lastGearKey: '',
                restartRequestedAt: null,
                restartRequestedBoot: null,
                restartBlockedLog: ''
            };
            log('pending restart recorded cycle=' + (state.pendingRestart.cycleId || 'unknown') +
                ' components=' + list.map(item => item && item.id).filter(Boolean).join(',') + ' origin=task');
        }
        for (const item of list) {
            if (!item || typeof item.id !== 'string' || !item.id) continue;
            const existing = state.pendingRestart.components.find(component => component.id === item.id);
            const normalized = restartComponent(item, item.row);
            if (!normalized) continue;
            if (existing) {
                for (const field of ['targetVersion', 'kind', 'source', 'reason', 'observedAt', 'installedVersion']) {
                    if ((existing[field] === undefined || existing[field] === null || existing[field] === '') &&
                        normalized[field] !== undefined && normalized[field] !== null && normalized[field] !== '') {
                        existing[field] = normalized[field];
                    }
                }
                continue;
            }
            state.pendingRestart.components.push(normalized);
        }
        state.pendingRestart.observedAt = now();
        if (state.pendingRestart.armed !== true) state.pendingRestart.armed = true;
        if (state.pendingRestart.restartBlockedLog === 'restart-not-authorized' ||
            state.pendingRestart.restartBlockedLog === 'gear-unavailable') {
            // A new pending restart is a new fact; log the blocker again if needed.
            state.pendingRestart.restartBlockedLog = '';
        }
    }

    function observeLocked(updaterState, context) {
        context = context || {};
        const result = pendingObserver.mergePendingRestart(state, updaterState, {
            bootId,
            now: now(),
            cycleId: context.cycleId,
            armed: context.fresh === true,
            readDeployPending: () => readDeployPending()
        });
        if (result.error) {
            if (lastExternalObserveError !== result.error) {
                lastExternalObserveError = result.error;
                log('pending restart observation skipped reason=' + result.error);
            }
        } else {
            lastExternalObserveError = '';
        }
        if (result.events && result.events.length) {
            for (const line of result.events) log(line);
        }
        if (result.deployOk === false && result.deployError) {
            if (lastExternalDeployError !== result.deployError) {
                lastExternalDeployError = result.deployError;
                log('pending restart deploy state unavailable error=' + result.deployError);
            }
        } else if (result.deployOk === true) {
            lastExternalDeployError = '';
        }
        if (result.changed) persist();
        return result;
    }

    function observe(updaterState, context) {
        if (!pendingObserver.isStableUpdaterState(updaterState)) {
            const reason = unstableReason(updaterState);
            if (lastExternalObserveError !== reason) {
                lastExternalObserveError = reason;
                log('pending restart observation skipped reason=' + reason);
            }
            return { busy: false, changed: false, error: 'updater-unstable', reason };
        }
        return withLockSync(function observeExternalLocked() {
            return Object.assign({ busy: false }, observeLocked(updaterState, context || {}));
        });
    }

    function reconcileExistingTask(existing, updaterState) {
        const at = now();
        const verified = verifyTask(existing, updaterState);
        if (verified.blocked) return { blocked: verified.blocked, detail: verified.detail };
        if (verified.ambiguous) return { ambiguous: verified.ambiguous, detail: verified.detail };
        const summary = { previousCycleId: existing.cycleId, verifiedAt: at,
            installed: verified.summary.installed.slice(),
            pending: verified.summary.pending.concat(verified.summary.waiting),
            failed: verified.summary.failed.slice() };
        const current = existing.targets.find(target =>
            target.status === 'requested' || target.status === 'requesting');
        existing.currentId = current ? current.id : null;
        existing.recovery = summary;
        log('task recovery verified cycle=' + existing.cycleId +
            ' installed=' + (summary.installed.length ? summary.installed.join(',') : 'none') +
            ' pending=' + (summary.pending.length ? summary.pending.join(',') : 'none') +
            ' failed=' + (summary.failed.length ? summary.failed.join(',') : 'none'));
        return { ok: true, summary, waiting: verified.summary.waiting.length > 0 };
    }

    const RECOVERABLE_BLOCK = /^(?:verify-uncertain|install-result-ambiguous)(?::|$)/;

    function reconcileBlockedTask(task, updaterState) {
        const original = task;
        if (!task || task.status !== 'blocked') return { ok: false, reason: 'not-blocked' };
        if (!task.reason || !RECOVERABLE_BLOCK.test(task.reason))
            return { ok: false, reason: 'block-reason-not-recoverable' };
        const working = JSON.parse(JSON.stringify(task));
        const at = now();
        const pendingAdditions = [];
        const summary = { installed: [], failed: [], failedErrors: [], superseded: [], resolved: [], unresolved: [] };
        for (const target of working.targets) {
            if (!target || typeof target !== 'object') {
                summary.unresolved.push('invalid-target');
                continue;
            }
            if (target.status === 'installed') { summary.installed.push(target.id); continue; }
            if (target.status === 'failed') {
                summary.failed.push(target.id);
                summary.failedErrors.push({ id: target.id, error: target.error || null });
                continue;
            }
            if (target.status === 'superseded') { summary.superseded.push(target.id); continue; }
            if (target.status === 'pending') {
                target.status = 'superseded';
                target.error = 'superseded by blocked-task recovery (not attempted)';
                target.completedAt = at;
                summary.superseded.push(target.id);
                continue;
            }
            if (target.status === 'requested' || target.status === 'requesting') {
                const row = findRow(updaterState, target);
                if (!row) { summary.unresolved.push(target.id + ':component-missing'); continue; }
                refreshTargetTitle(target, row);
                if (row.error) {
                    if (isCriticalComponent(target.id, target.title)) {
                        summary.unresolved.push(target.id + ':component-critical');
                        continue;
                    }
                    target.status = 'failed';
                    target.error = String(row.error).slice(0, 160);
                    target.completedAt = at;
                    summary.failed.push(target.id);
                    summary.failedErrors.push({ id: target.id, error: target.error });
                    continue;
                }
                if (rowInstalled(row, target)) {
                    target.status = 'installed';
                    target.error = null;
                    target.installedVersion = row.installed;
                    target.completedAt = at;
                    summary.installed.push(target.id);
                    summary.resolved.push(target.id);
                    if (rowNeedsRestart(row)) pendingAdditions.push({
                        id: target.id, title: target.title, targetVersion: target.targetVersion, row
                    });
                    continue;
                }
                if (row.status === 'update') {
                    if (updaterBusy(updaterState) || row.queued === true || updaterState.online === false)
                        summary.unresolved.push(target.id + ':updater-busy');
                    else
                        summary.unresolved.push(target.id + ':install-result-ambiguous');
                    continue;
                }
                summary.unresolved.push(target.id + ':verify-uncertain');
                continue;
            }
            summary.unresolved.push(target.id + ':' + String(target.status || 'invalid'));
        }
        if (summary.unresolved.length)
            return { ok: false, reason: 'unresolved-targets', summary };
        state.task = working;
        if (pendingAdditions.length) addPendingRestart(pendingAdditions, working.cycleId);
        finalizeExistingTask(working);
        working.recovery = Object.assign({}, working.recovery && typeof working.recovery === 'object' ? working.recovery : {}, {
            blockedRecoveredAt: at,
            blockedRecovery: {
                originalReason: original.reason,
                blockedCycleId: original.cycleId,
                resolved: summary.resolved.slice(),
                superseded: summary.superseded.slice(),
                failed: summary.failedErrors.slice()
            }
        });
        persist();
        log('blocked task recovered cycle=' + original.cycleId +
            ' resolved=' + (summary.resolved.length ? summary.resolved.join(',') : 'none') +
            ' superseded=' + (summary.superseded.length ? summary.superseded.join(',') : 'none') +
            ' installed=' + summary.installed.length + ' failed=' + summary.failed.length +
            ' status=' + working.status);
        return { ok: true, task: working, summary };
    }

    function begin(input) {
        input = input || {};
        const cycleId = typeof input.cycleId === 'string' ? input.cycleId : '';
        if (!cycleId) throw Error('Task cycle id required');
        return withLockSync(function beginLocked() {
            const updaterState = input.state;
            if (!isStableUpdater(updaterState)) {
                return { started: false, reason: 'updater-unstable', task: state.task };
            }
            const existing = state.task;
            let previousRecovery = null;
            let recoveredBlocked = false;
            if (existing) {
                if (existing.cycleId === cycleId) {
                    if (FINAL_TASK_STATUSES.indexOf(existing.status) >= 0) {
                        return { started: false, alreadyFinal: true, status: existing.status, task: existing };
                    }
                    const verified = reconcileExistingTask(existing, updaterState);
                    if (verified.blocked) {
                        blockTask(verified.blocked, verified.detail);
                        return { started: false, resumed: true, blocked: true, task: state.task };
                    }
                    if (verified.ambiguous) {
                        blockTask('install-result-ambiguous', verified.detail);
                        return { started: false, resumed: true, blocked: true, task: state.task };
                    }
                    const totals = taskCounts(existing);
                    if (totals.pending === 0 && totals.requested === 0) {
                        finalizeExistingTask(existing);
                        persist();
                        return { started: false, resumed: true, final: true, task: state.task };
                    }
                    existing.status = verified.waiting ? 'waiting-updater' : 'pending';
                    existing.reason = verified.waiting ? 'updater-waiting' : null;
                    log('task resuming cycle=' + cycleId + ' targets=' + existing.targets.length);
                    persist();
                    return { started: true, resumed: true, task: state.task };
                }
                if (existing.status === 'blocked') {
                    if (input.fresh !== true) {
                        return { started: false, blocked: true, reason: 'previous-task-blocked', task: existing };
                    }
                    const recovered = reconcileBlockedTask(existing, updaterState);
                    if (!recovered.ok) {
                        log('blocked task recovery refused cycle=' + existing.cycleId +
                            ' reason=' + recovered.reason +
                            (recovered.summary && recovered.summary.unresolved.length
                                ? ' unresolved=' + recovered.summary.unresolved.join(',') : ''));
                        return { started: false, blocked: true, reason: 'previous-task-blocked', task: existing };
                    }
                    recoveredBlocked = true;
                    previousRecovery = {
                        previousCycleId: existing.cycleId,
                        blockedCycleId: existing.cycleId,
                        blockedRecovered: true,
                        originalReason: existing.reason,
                        resolved: recovered.summary.resolved.slice(),
                        superseded: recovered.summary.superseded.slice(),
                        failed: recovered.summary.failedErrors.slice(),
                        installed: recovered.summary.installed.slice()
                    };
                } else {
                    // A different wake cycle found an earlier task: verify the
                    // actual updater state before starting this cycle's task.
                    const verified = reconcileExistingTask(existing, updaterState);
                    if (verified.blocked) {
                        blockTask(verified.blocked, verified.detail);
                        return { started: false, blocked: true, task: state.task };
                    }
                    if (verified.ambiguous) {
                        blockTask('install-result-ambiguous', verified.detail);
                        return { started: false, blocked: true, task: state.task };
                    }
                    if (verified.waiting && FINAL_TASK_STATUSES.indexOf(existing.status) < 0) {
                        existing.status = 'waiting-updater';
                        existing.reason = 'updater-waiting';
                        persist();
                        return { started: false, resumed: true, waiting: true, task: existing };
                    }
                    previousRecovery = verified.summary;
                    log('previous task superseded cycle=' + existing.cycleId + ' by=' + cycleId);
                }
            }
            const task = makeTask(cycleId, input.wake, updaterState, previousRecovery);
            if (!task) {
                if (!recoveredBlocked) {
                    state.task = null;
                    persist();
                }
                return { started: false, reason: 'no-updates', targets: [] };
            }
            state.task = task;
            persist();
            log('task started cycle=' + cycleId + ' targets=' + task.targets.length +
                ' ids=' + task.targets.map(target => target.id).join(','));
            return { started: true, task, targets: task.targets.map(target => target.id) };
        });
    }

    function taskCounts(task) {
        const counts = { installed: 0, failed: 0, pending: 0, requested: 0 };
        for (const target of task.targets) {
            if (target.status === 'installed') counts.installed++;
            else if (target.status === 'failed') counts.failed++;
            else if (target.status === 'requested' || target.status === 'requesting') counts.requested++;
            else counts.pending++;
        }
        return counts;
    }

    function waitTask(task, status, reason) {
        if (!task) return;
        if (task.status === status && task.reason === reason) return;
        task.status = status;
        task.reason = reason;
        task.updatedAt = now();
        log('task waiting cycle=' + task.cycleId + ' status=' + status + ' reason=' + reason);
        persist();
    }

    function blockTask(reason, detail) {
        const task = state.task;
        if (!task) return;
        const counts = taskCounts(task);
        task.status = 'blocked';
        task.reason = String(reason || 'blocked') + (detail ? ': ' + String(detail).slice(0, 140) : '');
        task.updatedAt = now();
        task.installedCount = counts.installed;
        task.failedCount = counts.failed;
        task.total = task.targets.length;
        task.partial = counts.installed > 0 && counts.installed < task.targets.length;
        log('task blocked cycle=' + task.cycleId + ' reason=' + task.reason +
            ' installed=' + counts.installed + ' failed=' + counts.failed + ' total=' + task.targets.length);
        persist();
    }

    function finalizeExistingTask(task) {
        const counts = taskCounts(task);
        task.installedCount = counts.installed;
        task.failedCount = counts.failed;
        task.total = task.targets.length;
        task.currentId = null;
        task.updatedAt = now();
        let status;
        if (counts.failed === 0 && counts.installed === task.targets.length) status = 'completed';
        else if (counts.installed > 0) status = 'completed-with-errors';
        else status = 'failed';
        task.status = status;
        task.reason = status === 'completed' ? null : task.reason;
        task.partial = status === 'completed-with-errors' || (counts.installed > 0 && counts.failed > 0);
        const partial = task.partial ? ' partial=true' : '';
        log('task finished cycle=' + task.cycleId + ' status=' + task.status +
            ' installed=' + counts.installed + ' failed=' + counts.failed +
            ' total=' + task.targets.length + partial);
        // Any failed component means the task is never reported as a full success.
        if (task.status === 'completed' && counts.failed > 0) task.status = 'completed-with-errors';
    }

    function verifyTask(task, updaterState) {
        const at = now();
        const summary = { installed: [], pending: [], failed: [], waiting: [] };
        for (const target of task.targets) {
            if (target.status === 'installed') {
                summary.installed.push(target.id);
                continue;
            }
            if (target.status === 'failed' || target.status === 'superseded') {
                if (target.status === 'failed') summary.failed.push(target.id);
                continue;
            }
            const row = findRow(updaterState, target);
            if (!row) return { blocked: 'component-missing', detail: target.id };
            refreshTargetTitle(target, row);
            if (rowInstalled(row, target)) {
                target.status = 'installed';
                target.error = null;
                target.installedVersion = row.installed;
                target.completedAt = at;
                if (rowNeedsRestart(row)) addPendingRestart([{
                    id: target.id, title: target.title, targetVersion: target.targetVersion, row
                }], task.cycleId);
                summary.installed.push(target.id);
            } else if (row.error) {
                target.status = 'failed';
                target.error = String(row.error).slice(0, 160);
                target.completedAt = at;
                summary.failed.push(target.id);
                if (isCriticalComponent(target.id, target.title))
                    return { blocked: 'component-critical', detail: target.id + ' ' + target.error };
            } else if (row.status === 'update') {
                const wasRequested = target.status === 'requested' || target.status === 'requesting';
                if (wasRequested) {
                    // The request may have outlived the old Background Tool
                    // process. Empty busy/queued and a momentary uplink loss
                    // are transient; wait and re-check before deciding.
                    if (updaterBusy(updaterState) || row.queued === true || updaterState.online === false) {
                        summary.waiting.push(target.id);
                    } else {
                        return { ambiguous: target.id,
                            detail: target.id + ' is still version ' + String(row.installed || '') +
                                ' after an install request' };
                    }
                } else {
                    target.status = 'pending';
                    summary.pending.push(target.id);
                }
            } else {
                return { blocked: 'verify-uncertain', detail: target.id + ' status=' + String(row.status || '') };
            }
        }
        task.verificationPending = false;
        task.updatedAt = at;
        if (summary.installed.length || summary.pending.length || summary.failed.length || summary.waiting.length) {
            log('task verified cycle=' + task.cycleId +
                ' installed=' + (summary.installed.length ? summary.installed.join(',') : 'none') +
                ' pending=' + (summary.pending.length ? summary.pending.join(',') : 'none') +
                ' waiting=' + (summary.waiting.length ? summary.waiting.join(',') : 'none') +
                ' failed=' + (summary.failed.length ? summary.failed.join(',') : 'none'));
        }
        return { ok: true, summary };
    }

    function allowedNoticeTargets(reg) {
        if (!reg || !Array.isArray(reg.targets)) return [];
        return reg.targets.filter(target => {
            if (target !== 'kombi' && target !== 'hud') return false;
            if (target === 'hud') return reg.notifyHud !== false;
            return reg.notifyKombi !== false;
        });
    }

    async function sendNoticeRecord(record, spec, reg) {
        const targets = allowedNoticeTargets(reg);
        if (!record.id) record.id = spec.idPrefix + '-' + shortHash(String(spec.seed || now()));
        if (!targets.length) {
            if (spec.doneWhenNoTargets) record.done = true;
            return { sentTargets: [], targets: [] };
        }
        const unsent = targets.filter(target => record.sentTargets.indexOf(target) < 0);
        if (!unsent.length) {
            record.done = true;
            return { sentTargets: [], targets };
        }
        record.lastAttemptAt = now();
        let result = null;
        try {
            result = await notifier.send({
                id: record.id,
                text: spec.text,
                durationMs: spec.durationMs,
                blinkMs: 0,
                color: '#FFFFFF',
                targets: unsent,
                settings: reg
            });
        } catch (error) {
            log(spec.logKind + ' notice error error=' + errorText(error));
            result = null;
        }
        const sent = result && Array.isArray(result.sentTargets) ? result.sentTargets : [];
        for (const target of sent) {
            if (unsent.indexOf(target) >= 0 && record.sentTargets.indexOf(target) < 0)
                record.sentTargets.push(target);
        }
        record.done = targets.every(target => record.sentTargets.indexOf(target) >= 0);
        if (record.done) {
            log(spec.logKind + ' notice sent targets=' + record.sentTargets.join(',') +
                ' id=' + record.id + (record.kind ? ' kind=' + record.kind : ''));
        } else {
            const missing = targets.filter(target => record.sentTargets.indexOf(target) < 0);
            log(spec.logKind + ' notice not sent targets=' + missing.join(','));
        }
        return { sentTargets: sent, targets };
    }

    function sendProgressNotice(task, target, attempt) {
        const reg = settings();
        if (!reg) return;
        const configuredDurationMs = notificationTiming(reg).durationMs;
        let appName = '';
        if (typeof notifier.title === 'function')
            appName = usableTitle(notifier.title(target, reg), target.id);
        if (!appName) appName = resolveTargetTitle(target, reg && reg.language);
        if (!appName) {
            log('progress notice skipped id=' + target.id + ' reason=no-user-facing-title');
            return;
        }
        const text = maxProgress(notifier.text(progressMessageKind(target.kind), { app_name: appName }, reg));
        return sendNoticeRecord({
            id: 'msn-progress-' + shortHash(String(task.cycleId) + '|' + target.id + '|' + attempt),
            sentTargets: [],
            done: false
        }, {
            idPrefix: 'msn-progress',
            seed: String(task.cycleId) + '|' + target.id + '|' + attempt,
            text,
            durationMs: configuredDurationMs,
            blinkMs: 0,
            logKind: 'progress',
            doneWhenNoTargets: true
        }, reg);
    }

    async function sendCompletionNotice(task) {
        if (!task || !task.completionNotice || task.completionNotice.done) return;
        const reg = settings();
        if (!reg) return;
        const kind = task.completionNotice.kind === 'error' ? 'error' : 'completed';
        const text = notifier.text(kind, {}, reg);
        const configuredDurationMs = notificationTiming(reg).durationMs;
        await sendNoticeRecord(task.completionNotice, {
            idPrefix: 'msn-done',
            seed: task.cycleId + '|' + kind,
            text,
            durationMs: configuredDurationMs,
            blinkMs: 0,
            logKind: 'completion',
            doneWhenNoTargets: true
        }, reg);
        persist();
    }

    async function scheduleCompletionNotice(task) {
        if (!task) return;
        const kind = task.status === 'completed' ? 'completed' : 'error';
        task.completionNotice = {
            id: 'msn-done-' + shortHash(String(task.cycleId) + '|' + kind),
            kind,
            sentTargets: [],
            done: false,
            lastAttemptAt: null
        };
        persist();
        await sendCompletionNotice(task);
    }

    async function notifyProgress(task, target, attempt) {
        // Progress is informational and must not block or fail installation.
        try { await sendProgressNotice(task, target, attempt); }
        catch (error) { log('progress notice error id=' + target.id + ' error=' + errorText(error)); }
    }

    function reconcilePendingRestart(updaterState) {
        const pending = state.pendingRestart;
        if (!pending || pending.bootId === bootId) return;
        const verified = pendingObserver.verifyPendingRestart(pending, updaterState, {
            bootId,
            readDeployPending: () => readDeployPending()
        });
        if (verified.sameBoot) return;
        if (verified.error) {
            const error = String(verified.error).slice(0, 160);
            if (pending.verificationError !== error) {
                pending.verificationError = error;
                persist();
            }
            if (pending.restartBlockedLog !== 'boot-verify-unavailable') {
                pending.restartBlockedLog = 'boot-verify-unavailable';
                log('pending restart verification unavailable error=' + error);
                persist();
            }
            return;
        }
        pending.verificationError = '';
        if (verified.resolved) {
            log('pending restart resolved after boot cycle=' + (pending.cycleId || 'unknown') +
                ' bootId=' + bootId + ' components=' +
                (pending.components || []).map(component => component.id).join(','));
            state.pendingRestart = null;
            persist();
            return;
        }
        pending.components = verified.remainingComponents;
        pending.bootId = bootId;
        pending.observedAt = now();
        pending.restartBlockedLog = '';
        persist();
        log('pending restart persists after boot components=' +
            verified.remainingComponents.map(component => component.id).join(',') +
            ' updater=' + (verified.updaterPending.length ? verified.updaterPending.join(',') : 'none') +
            ' deploy=' + (verified.deployPending.length ? verified.deployPending.join(',') : 'none'));
    }

    function ensureNoticeCycle(pending, field, context, idPrefix, seedSuffix, label) {
        if (!pending[field] || typeof pending[field] !== 'object' || Array.isArray(pending[field]))
            pending[field] = normalizeNotice(null);
        const notice = pending[field];
        const cycleId = context && typeof context.cycleId === 'string' && context.cycleId ? context.cycleId : null;
        if (!notice.id) notice.id = idPrefix + '-' + shortHash(String(pending.id) + seedSuffix);
        if (cycleId && notice.cycleId !== cycleId) {
            if (!notice.cycleId && notice.sentTargets.length) {
                // A legacy (0.3.7) notice without cycle metadata: keep the
                // already-sent dedup for this cycle and remind on the next.
                notice.cycleId = cycleId;
                log(label + ' cycle adopted cycle=' + cycleId);
                persist();
                return;
            }
            notice.cycleId = cycleId;
            notice.sentTargets = [];
            notice.done = false;
            notice.lastAttemptAt = null;
            notice.id = idPrefix + '-' + shortHash(String(pending.id) + seedSuffix + '|' + cycleId);
            log(label + ' reminder cycle=' + cycleId + ' id=' + notice.id);
            persist();
        }
    }

    function ensurePendingNoticeCycle(pending, context) {
        ensureNoticeCycle(pending, 'notice', context, 'msn-restart', '', 'pending restart notice');
    }

    function ensureWaitingNoticeCycle(pending, context) {
        ensureNoticeCycle(pending, 'waitingNotice', context, 'msn-waitp', '|waiting', 'pending restart waiting notice');
    }

    async function notifyWaitingForP(pending, context, reg) {
        const t = notificationTiming(reg);
        const text = notifier.text('restartWaitingP', {}, reg);
        const before = JSON.stringify(pending.waitingNotice);
        ensureWaitingNoticeCycle(pending, context);
        await sendNoticeRecord(pending.waitingNotice, {
            idPrefix: 'msn-waitp',
            seed: pending.id + '|waiting|' + (pending.waitingNotice.cycleId || ''),
            text,
            durationMs: t.durationMs,
            blinkMs: 0,
            logKind: 'restart waiting P',
            doneWhenNoTargets: false
        }, reg);
        if (JSON.stringify(pending.waitingNotice) !== before) persist();
    }

    async function notifyRestarting(pending, context, reg) {
        const t = notificationTiming(reg);
        const text = notifier.text('restarting', {}, reg);
        const before = JSON.stringify(pending.restartingNotice);
        ensureNoticeCycle(pending, 'restartingNotice', context, 'msn-reboot', '|restarting', 'restarting notice');
        await sendNoticeRecord(pending.restartingNotice, {
            idPrefix: 'msn-reboot',
            seed: pending.id + '|restarting|' + (pending.restartingNotice.cycleId || ''),
            text,
            durationMs: t.durationMs,
            blinkMs: 0,
            logKind: 'restarting',
            doneWhenNoTargets: true
        }, reg);
        if (JSON.stringify(pending.restartingNotice) !== before) persist();
    }

    async function handlePendingRestart(context) {
        const pending = state.pendingRestart;
        if (!pending) return;
        const task = state.task;
        if (task && FINAL_TASK_STATUSES.indexOf(task.status) < 0) return;
        // Automatic restart actions are armed only by a fresh MGU boot or
        // wake cycle. A pending restart observed during normal runtime (for
        // example a Store downgrade) waits for the next wake or boot.
        const fresh = !context || context.fresh !== false;
        if (!fresh && pending.armed !== true) {
            if (lastDormantPendingKey !== pending.id) {
                lastDormantPendingKey = pending.id;
                log('pending restart waiting for wake or boot cycle=' +
                    ((context && context.cycleId) || 'unknown'));
            }
            return;
        }
        if (fresh && pending.armed !== true) {
            pending.armed = true;
            persist();
        }
        lastDormantPendingKey = '';
        const reg = settings();
        if (!reg) return;
        const autoRestart = reg.automaticRestart === true;
        if (!autoRestart) {
            const t = notificationTiming(reg);
            const text = notifier.text('restartRequired', {}, reg);
            const before = JSON.stringify(pending.notice);
            ensurePendingNoticeCycle(pending, context);
            await sendNoticeRecord(pending.notice, {
                idPrefix: 'msn-restart',
                seed: pending.id + '|' + (pending.notice.cycleId || ''),
                text,
                durationMs: t.durationMs,
                blinkMs: 0,
                logKind: 'restart required',
                doneWhenNoTargets: false
            }, reg);
            if (JSON.stringify(pending.notice) !== before) persist();
            return;
        }
        if (!requestRestart) {
            if (pending.restartBlockedLog !== 'restart-not-authorized') {
                pending.restartBlockedLog = 'restart-not-authorized';
                log('pending restart blocked reason=restart-not-authorized');
                persist();
            }
            return;
        }
        if (!readGear) {
            if (pending.restartBlockedLog !== 'gear-unavailable') {
                pending.restartBlockedLog = 'gear-unavailable';
                log('pending restart blocked reason=gear-unavailable');
                persist();
            }
            return;
        }
        if (pending.restartRequestedAt !== null && pending.restartRequestedBoot === bootId) return;
        async function deferRestart(gear) {
            const key = gear.valid ? 'gear-' + gear.value : 'gear-unknown';
            if (pending.lastGearKey !== key) {
                pending.lastGearKey = key;
                log('pending restart deferred reason=' + key);
                persist();
            }
            // A valid non-P selector waits for P and informs the user without
            // repeating the notice on every poll; unknown/unavailable stays
            // silent and can never request a restart.
            if (gear.valid && gear.value !== 'P') await notifyWaitingForP(pending, context, reg);
        }
        let rawGear = null;
        try { rawGear = await readGear(); } catch (_) { rawGear = null; }
        const gear = normalizeGear(rawGear);
        if (!gear.valid || gear.value !== 'P') {
            await deferRestart(gear);
            return;
        }
        // P was observed: re-read the selector immediately before
        // requestRestart so a change since the first sample blocks it.
        let confirmRaw = null;
        try { confirmRaw = await readGear(); } catch (_) { confirmRaw = null; }
        const confirmed = normalizeGear(confirmRaw);
        if (!confirmed.valid || confirmed.value !== 'P') {
            await deferRestart(confirmed);
            return;
        }
        // Tell the user before an automatic restart; the notice is
        // best-effort and never blocks the confirmed restart.
        await notifyRestarting(pending, context, reg);
        try {
            await requestRestart();
            pending.restartRequestedAt = now();
            pending.restartRequestedBoot = bootId;
            pending.lastGearKey = 'gear-P';
            pending.restartBlockedLog = '';
            persist();
            log('pending restart requested gear=P');
        } catch (error) {
            pending.restartRequestedAt = now();
            pending.restartRequestedBoot = null;
            pending.restartBlockedLog = 'restart-failed';
            persist();
            log('pending restart request failed error=' + errorText(error));
        }
    }

    async function runTaskTick(task, updaterState) {
        let guard = 0;
        while (guard++ <= task.targets.length + 6) {
            if (task.verificationPending) {
                const verified = verifyTask(task, updaterState);
                if (verified.blocked) {
                    blockTask(verified.blocked, verified.detail);
                    return;
                }
                if (verified.ambiguous) {
                    blockTask('install-result-ambiguous', verified.detail);
                    return;
                }
                persist();
            }
            const current = task.targets.find(target =>
                target.status === 'requested' || target.status === 'requesting');
            if (current) {
                const row = findRow(updaterState, current);
                if (!row) {
                    blockTask('component-missing', current.id);
                    return;
                }
                refreshTargetTitle(current, row);
                if (updaterBusy(updaterState) || row.queued === true) {
                    waitTask(task, 'waiting-updater', 'updater-busy');
                    return;
                }
                if (row.error) {
                    current.status = 'failed';
                    current.error = String(row.error).slice(0, 160);
                    current.completedAt = now();
                    task.currentId = null;
                    task.updatedAt = now();
                    log('install failed id=' + current.id + ' error=' + current.error);
                    persist();
                    if (isCriticalComponent(current.id, current.title)) {
                        blockTask('component-critical', current.id + ' ' + current.error);
                        return;
                    }
                    // Safe component failure while the updater stays stable:
                    // keep the failure recorded and continue with the next one.
                    continue;
                }
                if (rowInstalled(row, current)) {
                    current.status = 'installed';
                    current.error = null;
                    current.installedVersion = row.installed;
                    current.completedAt = now();
                    task.currentId = null;
                    if (rowNeedsRestart(row)) addPendingRestart([{
                        id: current.id, title: current.title, targetVersion: current.targetVersion, row
                    }], task.cycleId);
                    task.updatedAt = now();
                    log('install verified id=' + current.id + ' version=' + current.targetVersion +
                        (row.installed !== current.targetVersion ? ' installed=' + row.installed : ''));
                    persist();
                    continue;
                }
                if (row.status === 'update') {
                    // The request was persisted before it was sent. A stable,
                    // idle updater still reporting the old version is an
                    // ambiguous result: stop safely, never send a blind retry.
                    blockTask('install-result-ambiguous', current.id + ' still version ' +
                        String(row.installed || '') + ' after install request');
                    return;
                }
                blockTask('verify-uncertain', current.id + ' status=' + String(row.status || ''));
                return;
            }
            const next = task.targets.find(target => target.status === 'pending');
            if (!next) {
                finalizeExistingTask(task);
                persist();
                await scheduleCompletionNotice(task);
                return;
            }
            const row = findRow(updaterState, next);
            if (!row) {
                blockTask('component-missing', next.id);
                return;
            }
            refreshTargetTitle(next, row);
            if (updaterBusy(updaterState) || row.queued === true) {
                waitTask(task, 'waiting-updater', 'updater-busy');
                return;
            }
            if (row.error) {
                next.status = 'failed';
                next.error = String(row.error).slice(0, 160);
                next.completedAt = now();
                task.updatedAt = now();
                log('install failed id=' + next.id + ' error=' + next.error);
                persist();
                if (isCriticalComponent(next.id, next.title)) {
                    blockTask('component-critical', next.id + ' ' + next.error);
                    return;
                }
                continue;
            }
            if (rowInstalled(row, next)) {
                next.status = 'installed';
                next.error = null;
                next.installedVersion = row.installed;
                next.completedAt = now();
                if (rowNeedsRestart(row)) addPendingRestart([{
                    id: next.id, title: next.title, targetVersion: next.targetVersion, row
                }], task.cycleId);
                task.updatedAt = now();
                log('install verified id=' + next.id + ' version=' + next.targetVersion +
                    (row.installed !== next.targetVersion ? ' installed=' + row.installed : ''));
                persist();
                continue;
            }
            if (row.status !== 'update') {
                blockTask('verify-uncertain', next.id + ' status=' + String(row.status || ''));
                return;
            }
            // Announce the install before persisting the request boundary so a
            // notification failure or interruption cannot leave a false
            // 'requesting' state for a request that was never sent.
            next.attempts++;
            await notifyProgress(task, next, next.attempts);
            next.status = 'requesting';
            next.requestedAt = now();
            next.error = null;
            task.currentId = next.id;
            task.status = 'running';
            task.reason = null;
            task.updatedAt = now();
            persist();
            log('install requesting id=' + next.id + ' attempt=' + next.attempts);
            try {
                await requestInstall(next.id);
            } catch (error) {
                const classified = classifyInstallRequestError(error);
                const message = classified.message;
                if (classified.kind === 'not-sent') {
                    // The updater socket was unavailable or the head unit was
                    // restarting before the request could be delivered; put the
                    // component back to pending and retry after recovery.
                    next.status = 'pending';
                    next.requestedAt = null;
                    task.currentId = null;
                    task.updatedAt = now();
                    log('install request deferred id=' + next.id + ' error=' + message);
                    waitTask(task, 'waiting-updater', 'request-not-sent');
                    return;
                }
                if (classified.kind === 'refused') {
                    next.status = 'failed';
                    next.error = message;
                    next.completedAt = now();
                    task.currentId = null;
                    task.updatedAt = now();
                    log('install refused id=' + next.id + ' error=' + message);
                    persist();
                    if (isCriticalComponent(next.id, next.title)) {
                        blockTask('updater-error', message);
                        return;
                    }
                    continue;
                }
                if (classified.kind === 'critical') {
                    next.status = 'failed';
                    next.error = message;
                    next.completedAt = now();
                    task.currentId = null;
                    task.updatedAt = now();
                    log('install request failed id=' + next.id + ' error=' + message);
                    blockTask('updater-error', message);
                    return;
                }
                // Ambiguous transport outcome: the request was persisted as
                // 'requesting'. Do not resend; wait for the updater (it may be
                // restarting after a self/dependency update) and verify the
                // real component version on a later tick.
                task.status = 'waiting-updater';
                task.reason = 'install-result-uncertain: ' + message;
                task.updatedAt = now();
                log('install request outcome uncertain id=' + next.id + ' error=' + message);
                persist();
                return;
            }
            next.status = 'requested';
            task.currentId = next.id;
            task.status = 'running';
            task.reason = null;
            task.updatedAt = now();
            persist();
            log('install requested id=' + next.id + ' attempt=' + next.attempts);
            return;
        }
        const counts = taskCounts(task);
        if (counts.pending === 0 && counts.requested === 0) {
            finalizeExistingTask(task);
            persist();
            await scheduleCompletionNotice(task);
        }
    }

    async function runTick(context) {
        const task = state.task;
        const pending = state.pendingRestart;
        const taskActive = !!task && FINAL_TASK_STATUSES.indexOf(task.status) < 0;
        const bootCheck = !!pending && pending.bootId !== bootId;
        if (!taskActive && !bootCheck) {
            if (task && task.completionNotice && !task.completionNotice.done)
                await sendCompletionNotice(task);
            if (pending) await handlePendingRestart(context);
            return;
        }
        let updaterState = null;
        let fetchError = null;
        try {
            updaterState = await requestStatus();
        } catch (error) {
            fetchError = errorText(error);
        }
        if (fetchError) {
            if (taskActive) waitTask(state.task, 'waiting-online', 'updater-unavailable');
            else if (pending && pending.restartBlockedLog !== 'boot-verify-unavailable') {
                pending.restartBlockedLog = 'boot-verify-unavailable';
                pending.verificationError = 'updater-unavailable: ' + fetchError;
                log('pending restart verification unavailable error=' + fetchError);
                persist();
            }
            return;
        }
        if (!isStableUpdater(updaterState)) {
            if (taskActive) waitTask(state.task, 'waiting-updater',
                'updater-unstable: ' + unstableReason(updaterState));
            else if (pending) {
                const error = 'updater-unstable: ' + unstableReason(updaterState);
                if (pending.verificationError !== error) {
                    pending.verificationError = error;
                    pending.restartBlockedLog = 'boot-verify-unavailable';
                    log('pending restart verification unavailable error=' + error);
                    persist();
                }
            }
            return;
        }
        if (pending && pending.bootId !== bootId) {
            observeLocked(updaterState, context);
            if (state.pendingRestart && state.pendingRestart.bootId !== bootId)
                reconcilePendingRestart(updaterState);
        }
        if (taskActive && state.task) await runTaskTick(state.task, updaterState);
        observeLocked(updaterState, context);
        if (state.pendingRestart && state.pendingRestart.bootId !== bootId)
            reconcilePendingRestart(updaterState);
        if (state.pendingRestart) await handlePendingRestart(context);
    }

    function tick(context) {
        if (inflight) return inflight;
        const run = (async () => {
            if (!acquireLock()) {
                log('task state busy: another workflow holds the lock');
                return;
            }
            try {
                reloadIfNewer();
                await runTick(context);
            } finally {
                releaseLock();
            }
        })().catch(error => {
            log('task runtime error error=' + errorText(error));
        }).then(() => { inflight = null; });
        inflight = run;
        return run;
    }

    function status() {
        const task = state.task;
        return {
            task: task ? JSON.parse(JSON.stringify(task)) : null,
            pendingRestart: state.pendingRestart ? JSON.parse(JSON.stringify(state.pendingRestart)) : null,
            savedAt: state.savedAt
        };
    }

    return {
        begin,
        tick,
        observe,
        status,
        task: () => state.task,
        pendingRestart: () => state.pendingRestart,
        savedState: () => state,
        close: () => {}
    };
}

module.exports = {
    create,
    STATE_VERSION,
    FINAL_TASK_STATUSES,
    PROGRESS_DURATION_MS,
    DEFAULT_NOTIFICATION_DURATION_MS,
    MIN_NOTIFICATION_DURATION_MS,
    MAX_NOTIFICATION_DURATION_MS,
    notificationTiming,
    collectTargets,
    isUpdatableComponent,
    isStableUpdater,
    isCriticalComponent,
    isStoreComponent,
    rowInstalled,
    rowNeedsRestart,
    normalizeGear
};
