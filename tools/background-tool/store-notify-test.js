'use strict';

// MGU Store Notify: passive online detector and update-availability notification.
//
// Keeps the existing read-only MGU Uplink 0.7.29 status.json/lease.json
// detection for the current online state, but no longer sends a connection
// notification. Once per MGU boot, after internet is confirmed and the MGU
// Store updater has completed a fresh catalog check, it reads the updater's
// public read-only status socket and notifies the number of real updates for
// installed components.
//
// Notification language comes from the existing registration handoff's
// `language`, derived by the app from HMIContext currentDisplayLanguage (the
// same HMI source the MGU Store uses on iDrive 7) and respecting the app's
// auto/manual language rules. All supported app language codes are mapped;
// unknown or unavailable language falls back to English.
//
// Never logs SSIDs, saved networks, passwords or raw status.json/updater data.

const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const registrationModule = require('./store-notify-registration');
const taskRuntimeModule = require('./task-runtime');
const pendingObserver = require('./pending-restart-observer');
const taskMessages = require('./store-notify-task-messages');
const createTaskRuntime = taskRuntimeModule.create;
const FINAL_TASK_STATUSES = taskRuntimeModule.FINAL_TASK_STATUSES;

const PREFIX = 'app-update-manager-test: ';
const WAKE_GAP_MS = 30000;
const POLL_MS = 1000;
const ONLINE_DEBOUNCE_MS = 2000;
const OFFLINE_DEBOUNCE_MS = 10000;
const NOTIFICATION_TIMEOUT_MS = 15000;
const NOTIFICATION_RETRY_MS = 15000;
const UPDATER_TIMEOUT_MS = 2500;
const UPDATER_CHECK_RETRY_MS = 30000;
const PENDING_REBOOT_POLL_MS = 10000;
const DEFAULT_LEASE_FILE = '/run/mgu-uplink/lease.json';
const DEFAULT_STATUS_FILE = '/run/mgu-uplink/status.json';
const DEFAULT_RENDERER_SOCKET = '/dev/shm/cluster-render/render.sock';
const NOTIFICATION_SOCKET = '/run/bmrmodz-notification/ctl.sock';
const UPDATER_SOCKET = '/dev/shm/mgu-updater/updater.sock';
const MAX_LEASE_BYTES = 4096;
const MAX_STATUS_BYTES = 262144;
const MAX_UPDATER_BYTES = 2 * 1024 * 1024;

const STATE_VALUES = ['searching', 'connecting', 'online', 'error'];
const LINK_VALUES = ['off', 'unavailable', 'failed', 'idle', 'scanning', 'connecting', 'connected', 'online'];
const TARGETS = ['kombi', 'hud'];
const STATE_STATUSES = ['pending', 'failed', 'notified', 'none', 'skipped'];
const CYCLE_STATUSES = ['pending', 'notified', 'none', 'installing', 'installed', 'partial', 'blocked', 'failed'];

function errorText(error) {
    return String(error && error.message || error).slice(0, 160);
}

function socketRequest(socketPath, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath);
        let incoming = '';
        let done = false;
        const finish = (error, value) => {
            if (done) return;
            done = true;
            socket.destroy();
            if (error) reject(error); else resolve(value);
        };
        socket.setTimeout(timeoutMs || 3000, () => finish(Error('socket timeout')));
        socket.on('error', finish);
        socket.on('end', () => finish(Error('socket closed')));
        socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > 8192) return finish(Error('socket reply too large'));
            const end = incoming.indexOf('\n');
            if (end < 0) return;
            try { finish(null, JSON.parse(incoming.slice(0, end))); }
            catch (error) { finish(error); }
        });
    });
}

function updaterSocketRequest(socketPath, request, timeoutMs) {
    const payload = typeof request === 'string' ? { op: request } : request;
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath);
        let incoming = '';
        let done = false;
        const finish = (error, value) => {
            if (done) return;
            done = true;
            socket.destroy();
            if (error) reject(error); else resolve(value);
        };
        socket.setTimeout(timeoutMs || UPDATER_TIMEOUT_MS, () => finish(Error('updater socket timeout')));
        socket.on('error', finish);
        socket.on('end', () => finish(Error('updater socket closed')));
        socket.on('connect', () => socket.write(JSON.stringify(payload) + '\n'));
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > MAX_UPDATER_BYTES) return finish(Error('updater reply too large'));
            let end;
            while ((end = incoming.indexOf('\n')) >= 0) {
                const line = incoming.slice(0, end);
                incoming = incoming.slice(end + 1);
                if (!line.trim()) continue;
                let message;
                try { message = JSON.parse(line); } catch (_) { continue; }
                if (message && message.type === 'state') return finish(null, message);
                if (message && message.type === 'error')
                    return finish(Error(String(message.error || 'updater request refused').slice(0, 160)));
            }
        });
    });
}

function normalizeState(value) {
    if (STATE_VALUES.indexOf(value) >= 0) return value;
    if (value === 'trust-needed' || value === 'busy') return 'connecting';
    return 'unknown';
}

function normalizeLink(value) {
    if (LINK_VALUES.indexOf(value) >= 0) return value;
    return 'unknown';
}

function safeInterface(value) {
    return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,16}$/.test(value) ? value : 'unknown';
}

function readBootId() {
    try { return fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(); }
    catch (_) { return ''; }
}

function readBootTimeMs() {
    try {
        const text = fs.readFileSync('/proc/stat', 'utf8');
        const match = /^btime\s+(\d+)\s*$/m.exec(text);
        if (match) return Number(match[1]) * 1000;
    } catch (_) {}
    try {
        const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').split(/\s+/)[0]);
        if (Number.isFinite(uptime)) return Date.now() - Math.round(uptime * 1000);
    } catch (_) {}
    return 0;
}

// CLOCK_BOOTTIME via /proc/uptime (includes suspend time, unlike the
// CLOCK_MONOTONIC source of process.hrtime). Returns null if unavailable.
function readBoottimeMs() {
    try {
        const uptime = Number(fs.readFileSync('/proc/uptime', 'utf8').trim().split(/\s+/)[0]);
        if (Number.isFinite(uptime) && uptime >= 0) return Math.round(uptime * 1000);
    } catch (_) {}
    return null;
}

// Uplink writes RFC3339Nano UTC timestamps in lease.updated.
function parseLeaseUpdated(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'string') return 0;
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(value.trim());
    if (!match) return 0;
    const fraction = match[7] ? Number((match[7] + '000').slice(0, 3)) : 0;
    let time = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]),
        Number(match[4]), Number(match[5]), Number(match[6]), fraction);
    if (match[8] !== 'Z') {
        const sign = match[8][0] === '-' ? -1 : 1;
        const offset = (Number(match[8].slice(1, 3)) * 60 + Number(match[8].slice(4, 6))) * 60000;
        time -= sign * offset;
    }
    return Number.isFinite(time) ? time : 0;
}

function sleepOffsetMs(boottime, monoValue) {
    if (typeof boottime !== 'number' || !Number.isFinite(boottime) ||
        typeof monoValue !== 'number' || !Number.isFinite(monoValue)) return null;
    return Math.round(boottime - monoValue);
}

// Matches MGU Store's current update count: updater status "update" for an
// installed component, excluding blocked, incompatible ("compat":"no") and
// next-start/restart-pending updates. "available" rows are not updates.
function checkedRepositoryCount(state) {
    if (!state || typeof state !== 'object' || !Array.isArray(state.sources)) return null;
    let count = 0;
    for (const source of state.sources) {
        if (!source || typeof source !== 'object') continue;
        if (source.usb === true || source.type === 'usb') continue;
        count++;
    }
    return count;
}

function countAvailableUpdates(state) {
    if (!state || typeof state !== 'object' || !Array.isArray(state.components)) return null;
    let count = 0;
    for (const component of state.components) {
        if (!component || typeof component !== 'object') continue;
        if (component.status !== 'update') continue;
        if (typeof component.installed !== 'string' || !component.installed) continue;
        if (component.compat === 'no') continue;
        if (component.blocked) continue;
        if (Object.prototype.hasOwnProperty.call(component, 'nextStart')) {
            if (component.nextStart === 'install') continue;
        } else if (component.pendingReboot === true && component.kind === 'app') {
            continue;
        }
        count++;
    }
    return count;
}

const SUPPORTED_LANGUAGES = Object.freeze([
    'en', 'de', 'es', 'fr', 'hu', 'pl', 'sk', 'cs', 'it', 'ru', 'da',
    'el', 'zh-CN', 'nl', 'nb', 'pt', 'ro', 'sl', 'fi', 'sv', 'tr', 'uk'
]);

const UPDATE_MESSAGES = {
    en: {
        one: '{count} update is available.',
        other: '{count} updates are available.'
    },
    de: {
        one: '{count} Aktualisierung ist verfügbar.',
        other: '{count} Aktualisierungen sind verfügbar.'
    },
    es: {
        one: 'Hay {count} actualización disponible.',
        other: 'Hay {count} actualizaciones disponibles.'
    },
    fr: {
        one: '{count} mise à jour est disponible.',
        other: '{count} mises à jour sont disponibles.'
    },
    hu: {
        one: '{count} frissítés érhető el.',
        other: '{count} frissítés érhető el.'
    },
    pl: {
        one: 'Dostępna {count} aktualizacja.',
        few: 'Dostępne {count} aktualizacje.',
        many: 'Dostępnych jest {count} aktualizacji.'
    },
    sk: {
        one: 'Je dostupná {count} aktualizácia.',
        other: 'Sú dostupné {count} aktualizácie.'
    },
    cs: {
        one: 'Je dostupná {count} aktualizace.',
        few: 'Jsou dostupné {count} aktualizace.',
        many: 'Je dostupných {count} aktualizací.'
    },
    it: {
        one: '{count} aggiornamento è disponibile.',
        other: '{count} aggiornamenti sono disponibili.'
    },
    ru: {
        one: 'Доступно {count} обновление.',
        few: 'Доступно {count} обновления.',
        many: 'Доступно {count} обновлений.'
    },
    da: {
        one: '{count} opdatering er tilgængelig.',
        other: '{count} opdateringer er tilgængelige.'
    },
    el: {
        one: 'Διατίθεται {count} ενημέρωση.',
        other: 'Διατίθενται {count} ενημερώσεις.'
    },
    'zh-CN': {
        other: '有 {count} 个更新可用。'
    },
    nl: {
        one: '{count} update is beschikbaar.',
        other: '{count} updates zijn beschikbaar.'
    },
    nb: {
        one: '{count} oppdatering er tilgjengelig.',
        other: '{count} oppdateringer er tilgjengelige.'
    },
    pt: {
        one: '{count} atualização está disponível.',
        other: '{count} atualizações estão disponíveis.'
    },
    ro: {
        one: 'Este disponibilă {count} actualizare.',
        few: 'Sunt disponibile {count} actualizări.',
        many: 'Sunt disponibile {count} de actualizări.'
    },
    sl: {
        one: 'Na voljo je {count} posodobitev.',
        two: 'Na voljo sta {count} posodobitvi.',
        few: 'Na voljo so {count} posodobitve.',
        many: 'Na voljo je {count} posodobitev.'
    },
    fi: {
        one: '{count} päivitys on saatavilla.',
        other: '{count} päivitystä on saatavilla.'
    },
    sv: {
        one: '{count} uppdatering är tillgänglig.',
        other: '{count} uppdateringar är tillgängliga.'
    },
    tr: {
        one: '{count} güncelleme mevcut.',
        other: '{count} güncelleme mevcut.'
    },
    uk: {
        one: 'Доступне {count} оновлення.',
        few: 'Доступно {count} оновлення.',
        many: 'Доступно {count} оновлень.'
    }
};

function canonicalLanguage(language) {
    if (typeof language !== 'string') return 'en';
    const raw = language.trim().replace(/_/g, '-').toLowerCase();
    if (!raw) return 'en';
    for (const code of SUPPORTED_LANGUAGES) {
        if (code.toLowerCase() === raw) return code;
    }
    if (raw === 'zh' || raw === 'zh-hans') return 'zh-CN';
    if (raw === 'no') return 'nb';
    const base = raw.split('-')[0];
    if (base === 'zh') return 'zh-CN';
    if (base === 'no') return 'nb';
    for (const code of SUPPORTED_LANGUAGES) {
        if (code.toLowerCase() === base) return code;
    }
    return 'en';
}

function pluralCategory(language, count) {
    const n = Math.abs(Number(count) || 0);
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (language === 'ru' || language === 'uk') {
        if (mod10 === 1 && mod100 !== 11) return 'one';
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
        return 'many';
    }
    if (language === 'pl') {
        if (n === 1) return 'one';
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'few';
        return 'many';
    }
    if (language === 'cs')
        return n === 1 ? 'one' : (n >= 2 && n <= 4 ? 'few' : 'many');
    if (language === 'sk')
        return n === 1 ? 'one' : 'other';
    if (language === 'ro') {
        if (n === 1) return 'one';
        return (n === 0 || (mod100 >= 2 && mod100 <= 19)) ? 'few' : 'many';
    }
    if (language === 'sl') {
        if (mod100 === 1) return 'one';
        if (mod100 === 2) return 'two';
        if (mod100 === 3 || mod100 === 4) return 'few';
        return 'many';
    }
    if (language === 'zh-CN') return 'other';
    return n === 1 ? 'one' : 'other';
}

function formatUpdateMessage(count, language) {
    const code = canonicalLanguage(language);
    const messages = UPDATE_MESSAGES[code] || UPDATE_MESSAGES.en;
    const category = pluralCategory(code, count);
    const template = messages[category] || messages.other || messages.one;
    return template.replace(/\{count\}/g, String(count));
}

function formatTaskMessage(kind, values, language) {
    return taskMessages.formatTaskMessage(kind, values, canonicalLanguage(language));
}

function create(options) {
    options = options || {};
    const stateDir = options.stateDir;
    const registrationFile = options.registrationFile || path.join(stateDir, 'store-notify-test-registration.json');
    const stateFile = options.stateFile || path.join(stateDir, 'store-notify-test-state.json');
    const taskStateFile = options.taskStateFile || path.join(stateDir, 'task-state.json');
    const leaseFile = options.leaseFile || DEFAULT_LEASE_FILE;
    const statusFile = options.statusFile || DEFAULT_STATUS_FILE;
    const rendererSocket = options.rendererSocket || DEFAULT_RENDERER_SOCKET;
    const notificationSocket = options.notificationSocket || NOTIFICATION_SOCKET;
    const updaterSocket = options.updaterSocket || UPDATER_SOCKET;
    const bootId = options.bootId !== undefined ? String(options.bootId) : readBootId();
    const bootTimeMs = options.bootTimeMs !== undefined ? Number(options.bootTimeMs) : readBootTimeMs();
    const now = options.now || Date.now;
    const mono = options.mono || (() => {
        const t = process.hrtime();
        return t[0] * 1000 + t[1] / 1e6;
    });
    const readBoottime = options.readBoottime || readBoottimeMs;
    // systemd's DefaultStandardOutput is null on this unit; stderr reaches
    // the journal independently of DefaultStandardOutput, once per line.
    const log = options.log || (line => process.stderr.write(PREFIX + line + '\n'));
    const requestNotification = options.requestNotification ||
        (payload => socketRequest(notificationSocket, payload, 3000));
    const requestUpdaterStatus = options.requestUpdaterStatus ||
        (() => updaterSocketRequest(updaterSocket, 'status', options.updaterTimeoutMs));
    const requestUpdaterCheck = options.requestUpdaterCheck ||
        (() => updaterSocketRequest(updaterSocket, 'check', options.updaterTimeoutMs));
    const requestUpdaterInstall = options.requestUpdaterInstall ||
        (id => updaterSocketRequest(updaterSocket, { op: 'install', id }, options.updaterTimeoutMs));
    const readDeployPending = typeof options.readDeployPending === 'function'
        ? options.readDeployPending
        : (() => pendingObserver.readDeployPending({ deployStateFile: options.deployStateFile }));
    const pendingRebootPollMs = options.pendingRebootPollMs === undefined
        ? PENDING_REBOOT_POLL_MS : Number(options.pendingRebootPollMs);
    const wakeGapMs = options.wakeGapMs === undefined ? WAKE_GAP_MS : options.wakeGapMs;
    const pollMs = options.pollMs === undefined ? POLL_MS : options.pollMs;
    const onlineDebounceMs = options.onlineDebounceMs === undefined ? ONLINE_DEBOUNCE_MS : options.onlineDebounceMs;
    const offlineDebounceMs = options.offlineDebounceMs === undefined ? OFFLINE_DEBOUNCE_MS : options.offlineDebounceMs;
    const notificationTimeoutMs = options.notificationTimeoutMs === undefined ? NOTIFICATION_TIMEOUT_MS : options.notificationTimeoutMs;
    const notificationRetryMs = options.notificationRetryMs === undefined ? NOTIFICATION_RETRY_MS : options.notificationRetryMs;
    const updaterCheckRetryMs = options.updaterCheckRetryMs === undefined ? UPDATER_CHECK_RETRY_MS : options.updaterCheckRetryMs;
    const intervalFn = options.setInterval || setInterval;
    const clearIntervalFn = options.clearInterval || clearInterval;
    const registration = registrationModule.create(registrationFile, {
        now, log, proof: options.registrationProof
    });
    const notificationSettings = options.notificationSettings || null;
    const telemetry = options.telemetry || null;
    function centralAppSettings() {
        if (!notificationSettings || typeof notificationSettings.resolve !== 'function') return null;
        try {
            const row = notificationSettings.resolve('app-update-manager');
            return row && Number.isInteger(row.kombi) && Number.isInteger(row.hud) ? row : null;
        } catch (_) { return null; }
    }
    function effectiveSettings(reg) {
        if (!reg) return reg;
        const central = centralAppSettings();
        if (!central) return reg;
        const targets = [];
        if (reg.cluster6wbAvailable === true && central.kombi > 0) targets.push('kombi');
        if (reg.hudAvailable === true && central.hud > 0) targets.push('hud');
        return Object.assign({}, reg, {
            notifyKombi: central.kombi > 0,
            notifyHud: central.hud > 0,
            targets: targets
        });
    }
    function durationForTarget(reg, target) {
        const central = centralAppSettings();
        const value = central && Number.isInteger(central[target]) ? central[target] : 0;
        if (value > 0) return value * 1000;
        return taskRuntimeModule.notificationTiming(reg).durationMs;
    }

    function taskText(kind, values, reg) {
        const language = reg && reg.language;
        if (kind === 'available') return formatUpdateMessage(values && values.count || 0, language);
        return formatTaskMessage(kind, values || {}, language);
    }

    async function taskSend(spec) {
        const reg = effectiveSettings(registration.settings());
        if (!reg) return { sentTargets: [], targets: [], error: 'registration-missing' };
        const allowed = Array.isArray(reg.targets)
            ? TARGETS.filter(target => reg.targets.indexOf(target) >= 0 &&
                (target === 'hud' ? reg.notifyHud !== false : reg.notifyKombi !== false))
            : [];
        const wanted = Array.isArray(spec.targets)
            ? allowed.filter(target => spec.targets.indexOf(target) >= 0)
            : allowed;
        if (!wanted.length) return { sentTargets: [], targets: allowed };
        const results = await Promise.all(wanted.map(async target => {
            const durationMs = durationForTarget(reg, target);
            const payload = {
                api: 1,
                op: 'showText',
                app: 'app-update-manager',
                id: String(spec.id || 'msn-task') + '-' + target,
                target,
                durationMs,
                ttlMs: Math.max(15000, durationMs + 5000),
                segments: [{
                    text: taskMessages.truncateMessage(spec.text),
                    color: spec.color || '#FFFFFF',
                    blinkMs: 0
                }]
            };
            try {
                const reply = await requestNotification(payload);
                if (reply && reply.ok === true &&
                    (reply.status === 'queued' || reply.status === 'duplicate')) return target;
            } catch (error) {
                log('task notification target=' + target + ' error=' + errorText(error));
            }
            return null;
        }));
        return { sentTargets: results.filter(Boolean), targets: allowed };
    }

    const taskRuntime = createTaskRuntime({
        stateFile: taskStateFile,
        now, log, bootId,
        requestStatus: requestUpdaterStatus,
        requestInstall: requestUpdaterInstall,
        getSettings: () => effectiveSettings(registration.settings()),
        notifier: {
            text: (kind, values, reg) => taskText(kind, values, reg),
            send: taskSend
        },
        readGear: typeof options.readGear === 'function' ? options.readGear : null,
        requestRestart: typeof options.requestRestart === 'function' ? options.requestRestart : null,
        readDeployPending
    });

    function autoInstallEnabled() {
        const reg = registration.settings();
        return !!(reg && reg.automaticInstall === true && reg.backgroundUpdates !== false);
    }

    function sampleBoottime() {
        try {
            const value = Number(readBoottime());
            return Number.isFinite(value) && value >= 0 ? value : null;
        } catch (_) { return null; }
    }

    let timer = null;
    let stopped = false;
    let started = false;
    let lastWall = now();
    let lastMono = mono();
    let lastBoottime = sampleBoottime();
    let lastStatusKey = '';
    let lastLeaseOnline = null;
    let lastLeaseError = '';
    let lastLeaseStaleLogKey = '';
    let onlineSince = null;
    let offlineSince = null;
    let onlineConfirmed = false;
    let lastUpdaterLogKey = '';
    let updaterInflight = null;
    let lastPendingPollMono = null;
    let pendingPollInflight = null;
    let lastPendingPollError = '';
    let activeCycle = null;
    let inflight = null;
    let cycle = null;
    let cycleInitialized = false;
    let savedState = loadPersisted();

    function readStatus() {
        let text;
        try {
            const stat = fs.statSync(statusFile);
            if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_STATUS_BYTES)
                return { state: 'unknown', link: 'unknown' };
            text = fs.readFileSync(statusFile, 'utf8');
        } catch (_) {
            return { state: 'unknown', link: 'unknown' };
        }
        try {
            const data = JSON.parse(text);
            return {
                state: normalizeState(data && data.state),
                link: normalizeLink(data && data.wifi && data.wifi.link)
            };
        } catch (_) {
            return { state: 'unknown', link: 'unknown' };
        }
    }

    function readLease() {
        let text;
        try {
            const stat = fs.statSync(leaseFile);
            if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_LEASE_BYTES) return null;
            text = fs.readFileSync(leaseFile, 'utf8');
        } catch (error) {
            if (error.code === 'ENOENT') { lastLeaseError = ''; return null; }
            if (lastLeaseError !== 'read') { log('lease read error'); lastLeaseError = 'read'; }
            return null;
        }
        try {
            const lease = JSON.parse(text);
            if (!lease || typeof lease !== 'object' || typeof lease.ip !== 'string' || !lease.ip) return null;
            const parts = [lease.interface, lease.ip, lease.prefix, lease.router,
                Array.isArray(lease.dns) ? lease.dns.join(',') : '', lease.updated]
                .map(value => value == null ? '' : String(value)).join('|');
            lastLeaseError = '';
            return {
                interface: safeInterface(lease.interface),
                key: crypto.createHash('sha256').update(parts).digest('hex'),
                updatedMs: parseLeaseUpdated(lease.updated)
            };
        } catch (_) {
            if (lastLeaseError !== 'parse') { log('lease parse error'); lastLeaseError = 'parse'; }
            return null;
        }
    }

    function loadPersisted() {
        try {
            const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
            if (!saved || typeof saved !== 'object') return null;
            if (saved.version === 3) {
                if (typeof saved.bootId !== 'string' || !saved.bootId || saved.bootId !== bootId) return null;
                if (typeof saved.cycleId !== 'string' || !saved.cycleId ||
                    typeof saved.wakeOffsetMs !== 'number' || !Number.isFinite(saved.wakeOffsetMs) ||
                    typeof saved.minCheckedAt !== 'number' || !Number.isFinite(saved.minCheckedAt) || saved.minCheckedAt < 0 ||
                    typeof saved.minLeaseUpdatedMs !== 'number' || !Number.isFinite(saved.minLeaseUpdatedMs) || saved.minLeaseUpdatedMs < 0 ||
                    CYCLE_STATUSES.indexOf(saved.status) < 0 ||
                    !(saved.checkedAt === null || (typeof saved.checkedAt === 'number' && Number.isFinite(saved.checkedAt) && saved.checkedAt >= 0)) ||
                    !(saved.updateCount === null || (typeof saved.updateCount === 'number' && Number.isInteger(saved.updateCount) && saved.updateCount >= 0)) ||
                    !(saved.sourceCount === undefined || saved.sourceCount === null ||
                        (typeof saved.sourceCount === 'number' && Number.isInteger(saved.sourceCount) && saved.sourceCount >= 0))) {
                    throw Error('invalid state');
                }
                if ((saved.checkedAt === null) !== (saved.updateCount === null)) throw Error('invalid state');
                return {
                    version: 3,
                    bootId: saved.bootId,
                    cycleId: saved.cycleId,
                    wake: saved.wake === true,
                    wakeOffsetMs: saved.wakeOffsetMs,
                    minCheckedAt: saved.minCheckedAt,
                    minLeaseUpdatedMs: saved.minLeaseUpdatedMs,
                    checkedAt: saved.checkedAt,
                    updateCount: saved.updateCount,
                    sourceCount: typeof saved.sourceCount === 'number' ? saved.sourceCount : null,
                    status: saved.status,
                    sentTargets: Array.isArray(saved.sentTargets)
                        ? saved.sentTargets.filter(target => TARGETS.indexOf(target) >= 0)
                        : [],
                    notifyBeforeInstall: saved.notifyBeforeInstall === true,
                    notifyDone: saved.notifyDone === true,
                    fresh: typeof saved.fresh === 'boolean'
                        ? saved.fresh
                        : ['notified', 'none', 'installed', 'partial', 'blocked', 'failed'].indexOf(saved.status) < 0
                };
            }
            if (saved.version === 2) {
                if (typeof saved.bootId !== 'string' || !saved.bootId || saved.bootId !== bootId) return null;
                if (typeof saved.checkedAt !== 'number' || !Number.isFinite(saved.checkedAt) ||
                    typeof saved.updateCount !== 'number' || !Number.isInteger(saved.updateCount) || saved.updateCount < 0 ||
                    STATE_STATUSES.indexOf(saved.status) < 0) {
                    throw Error('invalid state');
                }
                const status = saved.status === 'notified' ? 'notified' : (saved.status === 'none' ? 'none' : 'pending');
                const offset = sleepOffsetMs(lastBoottime, lastMono);
                return {
                    version: 3,
                    bootId: saved.bootId,
                    cycleId: 'msn-migrated-' + String(saved.checkedAt),
                    wake: false,
                    wakeOffsetMs: offset === null ? 0 : offset,
                    minCheckedAt: bootTimeMs,
                    minLeaseUpdatedMs: 0,
                    checkedAt: saved.checkedAt,
                    updateCount: saved.updateCount,
                    sourceCount: null,
                    status,
                    sentTargets: Array.isArray(saved.sentTargets)
                        ? saved.sentTargets.filter(target => TARGETS.indexOf(target) >= 0)
                        : [],
                    notifyBeforeInstall: false,
                    notifyDone: false,
                    fresh: false
                };
            }
            return null;
        } catch (error) {
            if (error && error.code !== 'ENOENT') log('update state unreadable');
            return null;
        }
    }

    function writePersistedState(state) {
        const tmp = stateFile + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
        try {
            fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
            fs.renameSync(tmp, stateFile);
        } catch (_) {
            try { fs.unlinkSync(tmp); } catch (__) {}
            log('update state write error');
        }
    }

    function saveCycleState(status) {
        if (!cycle) return;
        cycle.status = status || cycle.status;
        writePersistedState({
            version: 3,
            bootId,
            cycleId: cycle.id,
            wake: cycle.wake,
            wakeOffsetMs: cycle.wakeOffsetMs,
            minCheckedAt: cycle.minCheckedAt,
            minLeaseUpdatedMs: cycle.minLeaseUpdatedMs,
            checkedAt: cycle.checkedAt,
            updateCount: cycle.updateCount,
            sourceCount: typeof cycle.sourceCount === 'number' ? cycle.sourceCount : null,
            status: cycle.status,
            sentTargets: cycle.sentTargets.slice(),
            notifyBeforeInstall: cycle.notifyBeforeInstall === true,
            notifyDone: cycle.notifyDone === true,
            fresh: cycle.fresh === true,
            savedAt: now()
        });
    }

    function logStatus(status) {
        const key = status.state + '|' + status.link;
        if (key === lastStatusKey) return;
        lastStatusKey = key;
        if (status.state === 'unknown' && status.link === 'unknown') log('uplink status unavailable');
        else log('uplink state=' + status.state + ' wifi.link=' + status.link);
    }

    function pollUplink() {
        if (stopped) return;
        const status = readStatus();
        logStatus(status);
        const lease = readLease();
        const minLease = cycle && cycle.minLeaseUpdatedMs > 0 ? cycle.minLeaseUpdatedMs : 0;
        let leaseFresh = !!lease;
        if (lease && minLease > 0 && (!lease.updatedMs || lease.updatedMs < minLease)) leaseFresh = false;
        if (lease && !leaseFresh) {
            const key = (cycle ? cycle.id : 'none') + '|' + lease.key;
            if (lastLeaseStaleLogKey !== key) {
                lastLeaseStaleLogKey = key;
                log('uplink lease predates wake cycle=' + (cycle ? cycle.id : 'unknown'));
            }
        } else if (leaseFresh) {
            lastLeaseStaleLogKey = '';
        }
        const online = status.state === 'online' && !!lease && leaseFresh;
        if (lastLeaseOnline !== online) {
            lastLeaseOnline = online;
            if (online) log('lease online interface=' + lease.interface);
            else log('lease offline');
        }
        const m = mono();
        if (online) {
            if (offlineSince !== null) {
                const duration = Math.round(m - offlineSince);
                if (duration < offlineDebounceMs) log('offline debounced after ' + duration + 'ms');
                offlineSince = null;
            }
            if (!onlineConfirmed) {
                if (onlineSince === null) onlineSince = m;
                else if (m - onlineSince >= onlineDebounceMs) {
                    onlineConfirmed = true;
                    onlineSince = null;
                    log('uplink online confirmed');
                }
            }
        } else {
            onlineSince = null;
            if (offlineSince === null) offlineSince = m;
            else if (m - offlineSince >= offlineDebounceMs && onlineConfirmed) {
                onlineConfirmed = false;
                log('uplink offline confirmed');
            }
        }
    }

    function isRendererSocketReady() {
        try { return fs.statSync(rendererSocket).isSocket(); }
        catch (_) { return false; }
    }

    function notificationPayload(reg, target, attempt) {
        const text = formatUpdateMessage(attempt.updateCount, reg.language);
        const durationMs = durationForTarget(reg, target);
        const id = 'msn-upd-' + crypto.createHash('sha256')
            .update(String(bootId) + '|' + String(attempt.id) + '|' + String(attempt.checkedAt) + '|' + target)
            .digest('hex').slice(0, 24);
        return {
            api: 1,
            op: 'showText',
            app: 'app-update-manager',
            id,
            target,
            durationMs,
            ttlMs: Math.max(15000, durationMs + 5000),
            segments: [{ text, color: '#FFFFFF', blinkMs: 0 }]
        };
    }

    function syncSent(attempt) {
        if (!attempt || !cycle) return;
        cycle.sentTargets = TARGETS.filter(target => attempt.targetSent[target]);
    }

    function completeNotificationCycle(attempt) {
        if (!attempt || attempt !== activeCycle || attempt.finished) return;
        attempt.finished = true;
        syncSent(attempt);
        cycle.checkedAt = attempt.checkedAt;
        cycle.updateCount = attempt.updateCount;
        cycle.evaluated = true;
        const targets = attempt.currentTargets.length ? attempt.currentTargets : TARGETS.filter(t => attempt.targetSent[t]);
        activeCycle = null;
        log('update notification complete cycle=' + attempt.id + ' updates=' + attempt.updateCount +
            ' targets=' + targets.join(','));
        if (cycle.notifyBeforeInstall && autoInstallEnabled()) {
            cycle.notifyDone = true;
            cycle.status = 'pending';
            saveCycleState('pending');
            return;
        }
        cycle.status = 'notified';
        cycle.fresh = false;
        saveCycleState('notified');
        log('wake cycle finished cycle=' + attempt.id + ' result=notified');
    }

    // automaticInstall waits for the availability notice, but an impossible or
    // unavailable notification must never block the installation forever.
    function skipNotificationForInstall(attempt, reason) {
        if (!attempt || attempt !== activeCycle || attempt.finished) return false;
        if (!cycle || !cycle.notifyBeforeInstall || !autoInstallEnabled()) return false;
        attempt.finished = true;
        syncSent(attempt);
        cycle.checkedAt = attempt.checkedAt;
        cycle.updateCount = attempt.updateCount;
        cycle.evaluated = true;
        activeCycle = null;
        cycle.notifyDone = true;
        cycle.status = 'pending';
        saveCycleState('pending');
        log('update notification skipped cycle=' + attempt.id + ' reason=' + reason +
            '; automatic install continues');
        return true;
    }

    function noteBaseNotReady(attempt, reason) {
        if (attempt.lastReadinessLog !== reason) {
            attempt.lastReadinessLog = reason;
            log('notification not ready cycle=' + attempt.id + ' reason=' + reason);
        }
        if (mono() >= attempt.attemptDeadline) scheduleNotificationRetry(attempt, 'timeout');
    }

    function noteTargetNotReady(attempt, target, reason) {
        if (attempt.lastTargetReadiness[target] !== reason) {
            attempt.lastTargetReadiness[target] = reason;
            log('notification not ready cycle=' + attempt.id + ' target=' + target + ' reason=' + reason);
        }
    }

    function scheduleNotificationRetry(attempt, reason) {
        if (!attempt || attempt !== activeCycle || attempt.finished) return;
        if (skipNotificationForInstall(attempt, reason || 'timeout')) return;
        if (attempt.retryAtMono > mono()) return;
        attempt.retryAtMono = mono() + notificationRetryMs;
        attempt.attemptDeadline = 0;
        const unsent = attempt.currentTargets.filter(target => !attempt.targetSent[target]);
        log('notification attempt failed cycle=' + attempt.id + ' reason=' + reason +
            ' retryingInMs=' + notificationRetryMs + (unsent.length ? ' unsent=' + unsent.join(',') : ''));
    }

    async function attemptNotify(attempt) {
        if (stopped || attempt !== activeCycle || attempt.finished) return;
        const reg = effectiveSettings(registration.settings());
        function blocked(key, line) {
            if (attempt.blockedLogKey !== key) {
                attempt.blockedLogKey = key;
                log(line);
            }
            if (cycle && cycle.notifyBeforeInstall && autoInstallEnabled() &&
                skipNotificationForInstall(attempt, key)) return;
            // Keep a fresh attempt window for when registration/settings become usable.
            attempt.attemptDeadline = mono() + notificationTimeoutMs;
            attempt.retryAtMono = 0;
        }
        if (!reg) {
            blocked('registration-missing', 'registration missing; notification skipped');
            return;
        }
        if (!reg.backgroundUpdates) {
            blocked('background-off', 'backgroundUpdates=false; check skipped');
            return;
        }
        if (!reg.notifyUpdates) {
            blocked('notify-off', 'notification skipped reason=notifyUpdates=false');
            return;
        }
        const allowedTargets = Array.isArray(reg.targets)
            ? TARGETS.filter(target => reg.targets.indexOf(target) >= 0)
            : [];
        if (!allowedTargets.length) {
            blocked('no-target', 'notification skipped reason=no-allowed-target');
            return;
        }
        attempt.blockedLogKey = '';
        attempt.currentTargets = allowedTargets;
        if (allowedTargets.every(target => attempt.targetSent[target])) {
            completeNotificationCycle(attempt);
            return;
        }
        if (mono() >= attempt.attemptDeadline) {
            scheduleNotificationRetry(attempt, 'timeout');
            return;
        }
        let status;
        try {
            status = await requestNotification({ api: 1, op: 'status' });
        } catch (_) {
            if (!stopped && attempt === activeCycle && !attempt.finished)
                noteBaseNotReady(attempt, 'notification socket unavailable');
            return;
        }
        if (stopped || attempt !== activeCycle || attempt.finished) return;
        let baseReason = '';
        if (!status || status.ok !== true || !status.rendererCheck || status.rendererCheck.ok !== true)
            baseReason = 'Notification Tool not ready';
        else if (!isRendererSocketReady())
            baseReason = 'renderer socket unavailable';
        if (baseReason) {
            noteBaseNotReady(attempt, baseReason);
            return;
        }
        attempt.lastReadinessLog = '';
        if (mono() >= attempt.attemptDeadline) {
            scheduleNotificationRetry(attempt, 'timeout');
            return;
        }
        const text = formatUpdateMessage(attempt.updateCount, reg.language);
        // Send every ready target in the same turn so HUD and KOMBI show the
        // same text and display mode simultaneously; neither waits for the
        // other's reply before its request is issued.
        const readyTargets = [];
        for (const target of allowedTargets) {
            if (attempt.targetSent[target]) continue;
            if (target === 'hud' && status.hudSupported !== true) {
                noteTargetNotReady(attempt, target, 'HUD renderer unavailable');
                continue;
            }
            attempt.lastTargetReadiness[target] = '';
            readyTargets.push(target);
        }
        let sentChanged = false;
        await Promise.all(readyTargets.map(async target => {
            if (stopped || attempt !== activeCycle || attempt.finished) return;
            const payload = notificationPayload(reg, target, attempt);
            let reply;
            try {
                reply = await requestNotification(payload);
            } catch (error) {
                log('notification target=' + target + ' error=' + errorText(error));
                reply = null;
            }
            if (stopped || attempt !== activeCycle || attempt.finished) return;
            if (reply && reply.ok === true &&
                (reply.status === 'queued' || reply.status === 'duplicate')) {
                attempt.targetSent[target] = true;
                attempt.lastSendError[target] = '';
                syncSent(attempt);
                sentChanged = true;
                log('notification target=' + target + ' status=' + reply.status +
                    ' chars=' + Array.from(text).length + ' durationMs=' + durationForTarget(reg, target) +
                    ' blinkMs=0 cycle=' + attempt.id);
            } else {
                const failure = 'code=' + (reply && reply.code || '') +
                    (reply && reply.status ? ' status=' + reply.status : '') +
                    ' error=' + (reply && reply.error || 'no reply');
                if (attempt.lastSendError[target] !== failure) {
                    attempt.lastSendError[target] = failure;
                    log('notification target=' + target + ' failed ' + failure);
                }
            }
        }));
        if (stopped || attempt !== activeCycle || attempt.finished) return;
        if (sentChanged) saveCycleState('pending');
        const unsent = allowedTargets.filter(target => !attempt.targetSent[target]);
        if (!unsent.length) {
            completeNotificationCycle(attempt);
        } else if (mono() >= attempt.attemptDeadline) {
            scheduleNotificationRetry(attempt, 'timeout');
        }
    }

    function launchAttempt(attempt) {
        if (stopped || !attempt || attempt !== activeCycle || attempt.finished || attempt.inflight) return;
        if (mono() < attempt.retryAtMono) return;
        if (attempt.attemptDeadline === 0) {
            attempt.attemptNumber++;
            attempt.attemptDeadline = mono() + notificationTimeoutMs;
            attempt.retryAtMono = 0;
            log('notification retry started cycle=' + attempt.id + ' attempt=' + attempt.attemptNumber);
        }
        attempt.inflight = true;
        let p;
        p = attemptNotify(attempt).catch(error => {
            log('notification error cycle=' + attempt.id + ' error=' + errorText(error));
        }).then(() => {
            attempt.inflight = false;
            if (inflight === p) inflight = null;
        });
        inflight = p;
    }

    function beginNotificationCycle(resumed) {
        if (!cycle || typeof cycle.updateCount !== 'number' || cycle.updateCount <= 0) return;
        activeCycle = {
            id: cycle.id,
            updateCount: cycle.updateCount,
            checkedAt: cycle.checkedAt,
            currentTargets: [],
            targetSent: Object.create(null),
            attemptNumber: 1,
            attemptDeadline: mono() + notificationTimeoutMs,
            retryAtMono: 0,
            inflight: false,
            finished: false,
            lastReadinessLog: '',
            lastTargetReadiness: Object.create(null),
            lastSendError: Object.create(null),
            blockedLogKey: ''
        };
        for (const target of cycle.sentTargets) {
            if (TARGETS.indexOf(target) >= 0) activeCycle.targetSent[target] = true;
        }
        const reg = effectiveSettings(registration.settings());
        const allowed = reg && Array.isArray(reg.targets)
            ? TARGETS.filter(target => reg.targets.indexOf(target) >= 0)
            : [];
        const restored = TARGETS.filter(target => activeCycle.targetSent[target]);
        log('update notification started cycle=' + activeCycle.id + ' updates=' + activeCycle.updateCount +
            ' checkedAt=' + activeCycle.checkedAt + (resumed ? ' resumed=true' : ''));
        if (restored.length && allowed.length) {
            const remaining = allowed.filter(target => !activeCycle.targetSent[target]);
            if (remaining.length)
                log('update notification resuming cycle=' + activeCycle.id + ' sent=' + restored.join(',') +
                    ' remaining=' + remaining.join(','));
            else {
                log('notification duplicate suppressed after restart cycle=' + activeCycle.id);
                completeNotificationCycle(activeCycle);
                return;
            }
        }
        launchAttempt(activeCycle);
    }

    function beginTelemetryActivation() {
        if (!telemetry || typeof telemetry.beginActivation !== 'function' || !cycle) return;
        try {
            telemetry.beginActivation(cycle.id);
        } catch (_) { /* telemetry must not affect the existing lifecycle */ }
    }

    function createCycle(wake, wakeOffset, minCheckedAt, minLeaseUpdatedMs) {
        if (cycle && cycle.status === 'pending')
            log('wake cycle ended cycle=' + cycle.id + ' reason=superseded-by-wake');
        cycle = {
            id: 'msn-' + now() + '-' + crypto.randomBytes(4).toString('hex'),
            wake: !!wake,
            wakeOffsetMs: typeof wakeOffset === 'number' && Number.isFinite(wakeOffset) ? wakeOffset : 0,
            minCheckedAt: Math.max(0, Number(minCheckedAt) || 0),
            minLeaseUpdatedMs: Math.max(0, Number(minLeaseUpdatedMs) || 0),
            checkedAt: null,
            updateCount: null,
            sourceCount: null,
            status: 'pending',
            sentTargets: [],
            evaluated: false,
            notifyBeforeInstall: false,
            notifyDone: false,
            fresh: true,
            lastCheckRequestMono: null
        };
        activeCycle = null;
        onlineConfirmed = false;
        onlineSince = null;
        offlineSince = null;
        lastLeaseOnline = null;
        lastLeaseError = '';
        lastLeaseStaleLogKey = '';
        lastUpdaterLogKey = '';
        saveCycleState('pending');
        beginTelemetryActivation();
        log('wake cycle started cycle=' + cycle.id + ' mode=' + (cycle.wake ? 'wake' : 'boot') +
            ' minCheckedAt=' + cycle.minCheckedAt +
            (cycle.wake ? ' wakeOffsetMs=' + cycle.wakeOffsetMs : ''));
    }

    function enterAutoInstall(state, checkedAt) {
        const result = taskRuntime.begin({
            cycleId: cycle.id,
            wake: cycle.wake,
            fresh: cycle.fresh === true,
            state,
            checkedAt
        });
        if (result && result.alreadyFinal) {
            applyTaskFinalStatus(result.task);
            return;
        }
        if (result && result.blocked) {
            cycle.status = 'blocked';
            cycle.fresh = false;
            saveCycleState('blocked');
            log('automatic install blocked cycle=' + cycle.id + ' reason=task recovery blocked');
            log('wake cycle finished cycle=' + cycle.id + ' result=blocked');
            return;
        }
        if (!result || (!result.started && !result.resumed)) {
            const reason = result && result.reason || 'unknown';
            // Transient updater/connection/lock states are not terminal: keep
            // the evaluated cycle pending and retry on the next packet.
            if (result && (result.busy || reason === 'task-lock-busy' || reason === 'updater-unstable')) {
                log('automatic install waiting cycle=' + cycle.id + ' reason=' + reason);
                return;
            }
            cycle.status = reason === 'no-updates' ? 'none' : 'failed';
            cycle.fresh = false;
            saveCycleState(cycle.status);
            log('automatic install not started cycle=' + cycle.id +
                ' reason=' + reason);
            log('wake cycle finished cycle=' + cycle.id + ' result=' + cycle.status);
            return;
        }
        cycle.status = 'installing';
        saveCycleState('installing');
        log('automatic install ' + (result.resumed ? 'resumed' : 'started') +
            ' cycle=' + cycle.id + ' updates=' + (cycle.updateCount || 0) +
            ' targets=' + (result.task ? result.task.targets.length : 0));
    }

    function applyTaskFinalStatus(task) {
        if (!cycle || !task || task.cycleId !== cycle.id) return false;
        const mapped = task.status === 'completed' ? 'installed'
            : task.status === 'completed-with-errors' ? 'partial'
                : task.status === 'failed' ? 'failed'
                    : task.status === 'blocked' ? 'blocked' : null;
        if (!mapped || cycle.status === mapped) return false;
        cycle.status = mapped;
        cycle.fresh = false;
        saveCycleState(mapped);
        log('automatic install finished cycle=' + cycle.id + ' status=' + task.status +
            ' installed=' + task.installedCount + ' failed=' + task.failedCount +
            (task.partial ? ' partial=true' : ''));
        log('wake cycle finished cycle=' + cycle.id + ' result=' + mapped +
            (task.partial ? ' partial=true' : ''));
        return true;
    }

    function syncTaskCycle() {
        if (!cycle || (cycle.status !== 'installing' && cycle.status !== 'blocked')) return;
        const task = taskRuntime.task();
        if (!task || task.cycleId !== cycle.id) return;
        if (FINAL_TASK_STATUSES.indexOf(task.status) >= 0) applyTaskFinalStatus(task);
    }

    function ensureCycle() {
        if (cycleInitialized) return;
        cycleInitialized = true;
        const saved = savedState;
        savedState = null;
        const currentOffset = sleepOffsetMs(lastBoottime, lastMono);
        if (saved) {
            const offsetDelta = currentOffset !== null && Number.isFinite(saved.wakeOffsetMs)
                ? currentOffset - saved.wakeOffsetMs : 0;
            if (offsetDelta > wakeGapMs) {
                const minCheckedAt = Math.max(bootTimeMs, lastWall);
                log('wake detected reason=resume source=boottime-offline sleepGapMs=' + Math.round(offsetDelta));
                createCycle(true, currentOffset, minCheckedAt, minCheckedAt);
                return;
            }
            cycle = {
                id: saved.cycleId,
                wake: saved.wake,
                wakeOffsetMs: saved.wakeOffsetMs,
                minCheckedAt: saved.minCheckedAt || bootTimeMs,
                minLeaseUpdatedMs: saved.minLeaseUpdatedMs || 0,
                checkedAt: saved.checkedAt,
                updateCount: saved.updateCount,
                sourceCount: typeof saved.sourceCount === 'number' ? saved.sourceCount : null,
                status: saved.status,
                sentTargets: saved.sentTargets.slice(),
                evaluated: typeof saved.checkedAt === 'number' && saved.checkedAt > 0 && typeof saved.updateCount === 'number',
                notifyBeforeInstall: saved.notifyBeforeInstall === true,
                notifyDone: saved.notifyDone === true,
                fresh: saved.fresh === true,
                lastCheckRequestMono: null
            };
            beginTelemetryActivation();
            const resumable = taskRuntime.task();
            if ((cycle.status === 'blocked' || cycle.status === 'installing') &&
                resumable && resumable.cycleId === cycle.id &&
                FINAL_TASK_STATUSES.indexOf(resumable.status) < 0) {
                // An older build stopped after a dependency such as Uplink or
                // Updater was briefly unavailable; task-runtime migrates that
                // state to waiting and continues it without a new cycle.
                cycle.status = 'installing';
                saveCycleState('installing');
                log('automatic install resuming after restart cycle=' + cycle.id +
                    ' updates=' + cycle.updateCount + ' status=' + resumable.status);
                return;
            }
            if (cycle.status === 'notified' || cycle.status === 'none' ||
                cycle.status === 'installed' || cycle.status === 'partial' ||
                cycle.status === 'blocked' || cycle.status === 'failed') {
                if (cycle.wake)
                    log('wake cycle already handled cycle=' + cycle.id + ' status=' + cycle.status);
                else
                    log('update notification already handled for boot status=' + cycle.status);
                return;
            }
            if (cycle.status === 'installing') {
                const task = taskRuntime.task();
                if (!task || task.cycleId !== cycle.id) {
                    cycle.status = 'blocked';
                    cycle.fresh = false;
                    saveCycleState('blocked');
                    log('automatic install state missing cycle=' + cycle.id);
                    log('wake cycle finished cycle=' + cycle.id + ' result=blocked');
                    return;
                }
                if (FINAL_TASK_STATUSES.indexOf(task.status) >= 0) {
                    applyTaskFinalStatus(task);
                    return;
                }
                log('automatic install resuming after restart cycle=' + cycle.id +
                    ' updates=' + cycle.updateCount);
                return;
            }
            if (cycle.evaluated) {
                if (cycle.updateCount === 0) {
                    cycle.status = 'none';
                    cycle.fresh = false;
                    saveCycleState('none');
                    log('no updates available; notification skipped');
                    log('wake cycle finished cycle=' + cycle.id + ' result=no-updates');
                    return;
                }
                if (autoInstallEnabled()) {
                    if (cycle.notifyBeforeInstall && !cycle.notifyDone) {
                        log('update notification resuming after restart updates=' + cycle.updateCount +
                            ' sent=' + (cycle.sentTargets.length ? cycle.sentTargets.join(',') : 'none'));
                        beginNotificationCycle(true);
                    } else {
                        log('automatic install waiting for fresh updater state cycle=' + cycle.id);
                    }
                    return;
                }
                log('update notification resuming after restart updates=' + cycle.updateCount +
                    ' sent=' + (cycle.sentTargets.length ? cycle.sentTargets.join(',') : 'none'));
                beginNotificationCycle(true);
            } else {
                log('wake cycle resumed cycle=' + cycle.id + ' waiting for fresh catalog');
            }
            return;
        }
        createCycle(false, currentOffset === null ? 0 : currentOffset, bootTimeMs, 0);
    }

    function noteUpdater(key, line) {
        if (lastUpdaterLogKey === key) return;
        lastUpdaterLogKey = key;
        log(line);
    }

    async function requestCheckForCycle(token) {
        if (stopped || !cycle || cycle.id !== token || !cycle.wake) return;
        const m = mono();
        if (cycle.lastCheckRequestMono !== null && m - cycle.lastCheckRequestMono < updaterCheckRetryMs) return;
        cycle.lastCheckRequestMono = m;
        try {
            await requestUpdaterCheck();
            if (!stopped && cycle && cycle.id === token) log('store catalog check requested cycle=' + cycle.id);
        } catch (error) {
            if (!stopped && cycle && cycle.id === token)
                log('store catalog check request failed cycle=' + cycle.id + ' error=' + errorText(error));
        }
    }

    function handleUpdaterState(state, token) {
        if (stopped || !cycle || cycle.id !== token || cycle.evaluated) return null;
        const canCheck = () => !!(cycle && cycle.wake && onlineConfirmed);
        const wait = (key, line, allowCheck) => {
            noteUpdater('wait|' + key, line);
            return { requestCheck: !!(allowCheck !== false && canCheck()) };
        };
        if (!state || state.type !== 'state')
            return wait('invalid', 'store catalog waiting reason=invalid updater state', false);
        if (state.online !== true)
            return wait('offline', 'store catalog waiting reason=updater offline', false);
        const catalog = state.catalog;
        if (!catalog || typeof catalog !== 'object')
            return wait('catalog', 'store catalog waiting reason=catalog unavailable', true);
        if (catalog.checking === true)
            return wait('checking', 'store catalog waiting reason=check in progress', false);
        const checkedAt = typeof catalog.checkedAt === 'number' && Number.isFinite(catalog.checkedAt)
            ? catalog.checkedAt : 0;
        if (!checkedAt)
            return wait('unchecked', 'store catalog waiting reason=catalog not checked', true);
        const minFresh = Math.max(bootTimeMs || 0, cycle.minCheckedAt || 0);
        if (checkedAt < minFresh) {
            return wait(cycle.wake ? 'predates-wake' : 'stale',
                'store catalog waiting reason=' + (cycle.wake ? 'catalog predates wake' : 'catalog predates boot'),
                cycle.wake);
        }
        if (catalog.error)
            return wait('error', 'store catalog waiting reason=catalog check error', cycle.wake);
        const updateCount = countAvailableUpdates(state);
        if (updateCount === null)
            return wait('components', 'store catalog waiting reason=components unavailable', false);
        lastUpdaterLogKey = '';
        cycle.checkedAt = checkedAt;
        cycle.updateCount = updateCount;
        cycle.sourceCount = checkedRepositoryCount(state);
        cycle.evaluated = true;
        cycle.sentTargets = [];
        if (updateCount === 0) {
            cycle.status = 'none';
            cycle.fresh = false;
            saveCycleState('none');
            log('store catalog ready updates=0 checkedAt=' + checkedAt + ' cycle=' + cycle.id);
            log('no updates available; notification skipped');
            log('wake cycle finished cycle=' + cycle.id + ' result=no-updates');
            return null;
        }
        log('store catalog ready updates=' + updateCount + ' checkedAt=' + checkedAt + ' cycle=' + cycle.id);
        cycle.status = 'pending';
        cycle.sentTargets = [];
        cycle.notifyBeforeInstall = autoInstallEnabled();
        cycle.notifyDone = false;
        saveCycleState('pending');
        beginNotificationCycle(false);
        return null;
    }

    function pollUpdater() {
        if (stopped || updaterInflight) return updaterInflight || Promise.resolve();
        const token = cycle ? cycle.id : null;
        const p = (async () => {
            let state;
            try {
                state = await requestUpdaterStatus();
            } catch (error) {
                if (!stopped && cycle && cycle.id === token) {
                    const detail = errorText(error);
                    noteUpdater('error|' + detail, 'store updater unavailable error=' + detail);
                }
                return;
            }
            if (stopped || !cycle || cycle.id !== token || cycle.evaluated) return;
            const action = handleUpdaterState(state, token);
            if (action && action.requestCheck) await requestCheckForCycle(token);
            if (inflight) await inflight;
        })();
        updaterInflight = p;
        const clear = () => { if (updaterInflight === p) updaterInflight = null; };
        p.then(clear, clear);
        return p;
    }

    function startAutoTaskFromUpdater() {
        if (stopped || updaterInflight) return updaterInflight || Promise.resolve();
        const token = cycle ? cycle.id : null;
        const p = (async () => {
            let state;
            try {
                state = await requestUpdaterStatus();
            } catch (error) {
                if (!stopped && cycle && cycle.id === token) {
                    const detail = errorText(error);
                    noteUpdater('error|' + detail, 'store updater unavailable error=' + detail);
                }
                return;
            }
            if (stopped || !cycle || cycle.id !== token || cycle.status !== 'pending' ||
                cycle.evaluated !== true || !autoInstallEnabled()) return;
            if (!taskRuntimeModule.isStableUpdater(state)) {
                noteUpdater('auto-unstable', 'automatic install waiting reason=updater unstable');
                return;
            }
            const count = countAvailableUpdates(state);
            if (count === null) return;
            const checkedAt = state.catalog && typeof state.catalog.checkedAt === 'number'
                ? state.catalog.checkedAt : cycle.checkedAt;
            cycle.checkedAt = checkedAt;
            cycle.updateCount = count;
            cycle.sourceCount = checkedRepositoryCount(state);
            cycle.evaluated = true;
            cycle.sentTargets = [];
            if (count === 0) {
                cycle.status = 'none';
                cycle.fresh = false;
                saveCycleState('none');
                log('no updates available; automatic install skipped');
                log('wake cycle finished cycle=' + cycle.id + ' result=no-updates');
                return;
            }
            lastUpdaterLogKey = '';
            log('store catalog ready updates=' + count + ' checkedAt=' + checkedAt + ' cycle=' + cycle.id);
            enterAutoInstall(state, checkedAt);
        })();
        updaterInflight = p;
        const clear = () => { if (updaterInflight === p) updaterInflight = null; };
        p.then(clear, clear);
        return p;
    }

    function tickNotifications() {
        if (!cycle) return Promise.resolve();
        if (cycle.status !== 'pending') return Promise.resolve();
        if (cycle.evaluated && autoInstallEnabled()) {
            if (cycle.notifyBeforeInstall && !cycle.notifyDone) {
                if (!activeCycle) {
                    if (cycle.updateCount > 0) beginNotificationCycle(true);
                } else if (!activeCycle.inflight && mono() >= activeCycle.retryAtMono) {
                    launchAttempt(activeCycle);
                }
                return inflight || Promise.resolve();
            }
            const existing = taskRuntime.task();
            if (existing && existing.cycleId === cycle.id) {
                enterAutoInstallForExisting(existing);
                return Promise.resolve();
            }
            return startAutoTaskFromUpdater();
        }
        if (!cycle.evaluated) {
            if (!onlineConfirmed) return Promise.resolve();
            if (updaterInflight) {
                const previous = updaterInflight;
                return previous.then(() => {
                    if (stopped || !cycle || cycle.evaluated || !onlineConfirmed) return;
                    if (updaterInflight) return updaterInflight;
                    return pollUpdater();
                });
            }
            return pollUpdater();
        }
        if (!activeCycle) {
            if (cycle.updateCount > 0) beginNotificationCycle(false);
            return inflight || Promise.resolve();
        }
        if (!activeCycle.inflight && mono() >= activeCycle.retryAtMono) launchAttempt(activeCycle);
        return inflight || Promise.resolve();
    }

    function enterAutoInstallForExisting(task) {
        if (!cycle || !task || task.cycleId !== cycle.id) return;
        if (FINAL_TASK_STATUSES.indexOf(task.status) >= 0) {
            applyTaskFinalStatus(task);
            return;
        }
        cycle.status = 'installing';
        saveCycleState('installing');
        log('automatic install resumed cycle=' + cycle.id + ' updates=' + cycle.updateCount);
    }

    function pendingCycleContext() {
        return {
            cycleId: cycle ? cycle.id : null,
            wake: !!(cycle && cycle.wake),
            fresh: !!(cycle && cycle.fresh)
        };
    }

    function pollPendingRestart(force) {
        if (stopped || typeof taskRuntime.observe !== 'function') return Promise.resolve();
        if (!force && (!Number.isFinite(pendingRebootPollMs) || pendingRebootPollMs <= 0)) return Promise.resolve();
        const m = mono();
        if (!force && lastPendingPollMono !== null && m - lastPendingPollMono < pendingRebootPollMs) {
            return pendingPollInflight || Promise.resolve();
        }
        if (pendingPollInflight) return pendingPollInflight;
        lastPendingPollMono = m;
        let p;
        p = (async () => {
            let state;
            try {
                state = await requestUpdaterStatus();
            } catch (error) {
                const detail = errorText(error);
                if (lastPendingPollError !== detail) {
                    lastPendingPollError = detail;
                    log('pending restart observation unavailable error=' + detail);
                }
                return;
            }
            if (stopped) return;
            lastPendingPollError = '';
            const context = pendingCycleContext();
            try {
                taskRuntime.observe(state, context);
            } catch (error) {
                log('pending restart observation error error=' + errorText(error));
                return;
            }
            if (stopped) return;
            if (taskRuntime.status().pendingRestart) await taskRuntime.tick(context);
        })().catch(error => {
            log('pending restart poll error error=' + errorText(error));
        }).then(() => {
            if (pendingPollInflight === p) pendingPollInflight = null;
        });
        pendingPollInflight = p;
        return p;
    }

    function tick() {
        if (stopped) return Promise.resolve();
        ensureCycle();
        pollUplink();
        const context = pendingCycleContext();
        const wasInstalling = !!cycle && cycle.status === 'installing';
        return taskRuntime.tick(context)
            .then(() => {
                if (stopped) return;
                syncTaskCycle();
                return tickNotifications();
            })
            .then(() => {
                if (stopped) return;
                syncTaskCycle();
                if (!cycle) return;
                const startedNow = !wasInstalling && cycle.status === 'installing';
                if (startedNow || (cycle.evaluated && cycle.status === 'pending' && autoInstallEnabled())) {
                    return taskRuntime.tick(context).then(() => {
                        if (!stopped) syncTaskCycle();
                    });
                }
            })
            .then(() => {
                if (stopped) return;
                return pollPendingRestart(false);
            });
    }

    function trigger(reason) {
        if (stopped) return Promise.resolve();
        log('wake trigger reason=' + reason);
        return tick();
    }

    function handleWake(info) {
        lastPendingPollMono = null;
        const offset = sleepOffsetMs(info.boottime, info.mono);
        const minCheckedAt = Math.max(bootTimeMs || 0, Math.floor(info.wall - Math.max(0, info.monoDelta || 0)));
        if (info.source === 'boottime') {
            log('wake detected reason=resume source=boottime sleepGapMs=' +
                Math.round(info.bootDelta - info.monoDelta) +
                ' monoDeltaMs=' + Math.round(info.monoDelta) +
                ' wallDeltaMs=' + Math.round(info.wallDelta));
        } else {
            log('wake detected reason=resume source=wall-fallback wallDeltaMs=' +
                Math.round(info.wallDelta) + ' monoDeltaMs=' + Math.round(info.monoDelta));
        }
        createCycle(true, offset === null ? 0 : offset, minCheckedAt, minCheckedAt);
    }

    function wakeTick() {
        if (stopped) return Promise.resolve();
        const wall = now();
        const mon = mono();
        const boottime = sampleBoottime();
        const wallDelta = wall - lastWall;
        const monoDelta = mon - lastMono;
        const bootDelta = boottime !== null && lastBoottime !== null ? boottime - lastBoottime : null;
        lastWall = wall;
        lastMono = mon;
        lastBoottime = boottime;
        if (bootDelta !== null) {
            if (bootDelta - monoDelta > wakeGapMs) {
                handleWake({
                    source: 'boottime', wall, mono: mon, boottime,
                    monoDelta, bootDelta, wallDelta
                });
            } else if (wallDelta - monoDelta > wakeGapMs) {
                log('wake clock jump ignored source=wall wallDeltaMs=' + Math.round(wallDelta) +
                    ' monoDeltaMs=' + Math.round(monoDelta));
            }
        } else if (wallDelta - monoDelta > wakeGapMs) {
            handleWake({ source: 'wall-fallback', wall, mono: mon, boottime: null, monoDelta, bootDelta: null, wallDelta });
        }
        return tick();
    }

    function start() {
        if (started || stopped) return;
        started = true;
        lastWall = now();
        lastMono = mono();
        lastBoottime = sampleBoottime();
        lastPendingPollMono = null;
        trigger('startup');
        timer = intervalFn(wakeTick, pollMs);
        if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function close() {
        if (stopped) return;
        stopped = true;
        if (timer) clearIntervalFn(timer);
        timer = null;
    }

    function registerRequest(req) {
        const result = registration.register(req);
        if (result && result.ok && !stopped && cycle && cycle.evaluated && cycle.status === 'pending') {
            if (activeCycle) {
                activeCycle.blockedLogKey = '';
                activeCycle.lastReadinessLog = '';
                activeCycle.lastTargetReadiness = Object.create(null);
                activeCycle.attemptDeadline = mono() + notificationTimeoutMs;
                activeCycle.retryAtMono = 0;
            }
            const p = tick();
            if (p && typeof p.catch === 'function') p.catch(() => {});
        }
        return result;
    }

    function infoStatus() {
        const current = cycle || savedState;
        const registered = registration.status() === 'registered';
        if (!current) {
            return {
                registered,
                lastUpdateCheck: null,
                repositoriesChecked: null,
                availableUpdates: null,
                cycleStatus: null
            };
        }
        const checked = typeof current.checkedAt === 'number' && Number.isFinite(current.checkedAt) && current.checkedAt > 0;
        const task = taskRuntime.task();
        let availableUpdates = null;
        if (checked && typeof current.updateCount === 'number') {
            if (current.status === 'installed' || current.status === 'none') availableUpdates = 0;
            else if (current.status === 'partial' && task && Number.isInteger(task.failedCount)) availableUpdates = task.failedCount;
            else availableUpdates = current.updateCount;
        }
        return {
            registered,
            lastUpdateCheck: checked ? current.checkedAt : null,
            repositoriesChecked: Number.isInteger(current.sourceCount) && current.sourceCount >= 0
                ? current.sourceCount : null,
            availableUpdates,
            cycleStatus: typeof current.status === 'string' ? current.status : null
        };
    }

    return {
        register: registerRequest,
        registration,
        start,
        close,
        trigger,
        wakeTick,
        infoStatus,
        activationId: () => cycle ? cycle.id : (savedState ? savedState.cycleId : null),
        taskStatus: () => taskRuntime.status()
    };
}

module.exports = {
    create,
    PREFIX,
    WAKE_GAP_MS,
    POLL_MS,
    ONLINE_DEBOUNCE_MS,
    OFFLINE_DEBOUNCE_MS,
    NOTIFICATION_TIMEOUT_MS,
    NOTIFICATION_RETRY_MS,
    UPDATER_TIMEOUT_MS,
    UPDATER_CHECK_RETRY_MS,
    PENDING_REBOOT_POLL_MS,
    DEFAULT_LEASE_FILE,
    DEFAULT_STATUS_FILE,
    DEFAULT_RENDERER_SOCKET,
    UPDATER_SOCKET,
    SUPPORTED_LANGUAGES,
    canonicalLanguage,
    checkedRepositoryCount,
    countAvailableUpdates,
    formatUpdateMessage,
    formatTaskMessage
};
