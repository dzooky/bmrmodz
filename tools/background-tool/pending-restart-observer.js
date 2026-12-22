'use strict';

// Shared observer for restart requests reported by the MGU Updater and the
// MGU Deploy tool. Used by the Background Tool task runtime and by the
// version-independent recovery watchdog. It only reads existing state:
// the updater's public status socket answer and the deploy tool's persisted
// pending_reboot list. Node 8 compatible; no secrets or raw payloads logged.

const fs = require('fs');
const net = require('net');
const crypto = require('crypto');

const DEFAULT_DEPLOY_STATE = '/var/opt/mgu-deploy/state.json';
const MAX_FIELD = 160;
const ORIGINS = ['task', 'external', 'mixed'];
const COMPONENT_ORIGINS = ['task', 'updater', 'mgu-deploy', 'updater+mgu-deploy'];

function text(value, max) {
    if (typeof value !== 'string') return '';
    const clean = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.slice(0, max || MAX_FIELD);
}

function textOrNull(value, max) {
    const clean = text(value, max);
    return clean || null;
}

function numberOrNull(value) {
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function shortHash(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function isStableUpdaterState(state) {
    // `online` is only internet reachability: pending_reboot/nextStart are
    // local state and stay authoritative while the unit is offline.
    return !!state && typeof state === 'object' && state.type === 'state' &&
        Array.isArray(state.components) && state.rebooting !== true &&
        !state.safeMode;
}

function updaterNeedsRestart(row) {
    if (!row || typeof row !== 'object') return false;
    if (row.pendingReboot === true) return true;
    return typeof row.nextStart === 'string' && row.nextStart.length > 0;
}

function readDeployPending(options) {
    options = options || {};
    const file = options.deployStateFile ||
        (typeof process.env.BMRMODZ_DEPLOY_STATE === 'string' && process.env.BMRMODZ_DEPLOY_STATE) ||
        DEFAULT_DEPLOY_STATE;
    let raw;
    try {
        raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        const code = error && error.code;
        return { ok: false, error: code === 'ENOENT' ? 'deploy state missing' : text(error && error.message || error, 120) };
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.pending_reboot)) {
        return { ok: false, error: 'pending_reboot unavailable' };
    }
    const entries = [];
    for (const item of raw.pending_reboot) {
        if (!item || typeof item !== 'object') continue;
        const id = text(item.id, 128);
        if (!id) continue;
        entries.push({
            id,
            reason: textOrNull(item.reason, MAX_FIELD),
            boot: textOrNull(item.boot, 128)
        });
    }
    return { ok: true, entries };
}

function deployEntriesForBoot(result, bootId) {
    if (!result || result.ok !== true || !Array.isArray(result.entries)) return null;
    const boot = typeof bootId === 'string' ? bootId : '';
    return result.entries.filter(entry => {
        if (!entry || typeof entry.id !== 'string' || !entry.id) return false;
        if (entry.boot && boot && entry.boot !== boot) return false;
        return true;
    });
}

function makeComponent(entry) {
    return {
        id: text(entry.id, 128),
        title: text(entry.title, 120) || text(entry.id, 128),
        targetVersion: textOrNull(entry.targetVersion, 80),
        kind: textOrNull(entry.kind, 40),
        source: textOrNull(entry.source, 120),
        origin: COMPONENT_ORIGINS.indexOf(entry.origin) >= 0 ? entry.origin : 'updater',
        reason: textOrNull(entry.reason, MAX_FIELD),
        observedAt: numberOrNull(entry.observedAt),
        installedVersion: textOrNull(entry.installedVersion, 80)
    };
}

function collectPendingComponents(updaterState, deployResult, options) {
    options = options || {};
    if (!isStableUpdaterState(updaterState)) {
        return { error: 'updater-unstable', components: [] };
    }
    const at = numberOrNull(options.now) === null ? Date.now() : options.now;
    const bootId = typeof options.bootId === 'string' ? options.bootId : '';
    const deployEntries = deployEntriesForBoot(deployResult, bootId);
    const deployById = Object.create(null);
    if (deployEntries) {
        for (const entry of deployEntries) {
            if (!deployById[entry.id]) deployById[entry.id] = entry;
        }
    }
    const components = [];
    const seen = Object.create(null);
    for (const row of updaterState.components) {
        if (!row || typeof row !== 'object') continue;
        const id = text(row.id, 128);
        if (!id || seen[id] || !updaterNeedsRestart(row)) continue;
        seen[id] = true;
        const deployEntry = deployById[id];
        let reason = deployEntry && deployEntry.reason;
        if (!reason && typeof row.nextStart === 'string' && row.nextStart) reason = 'nextStart:' + row.nextStart;
        if (!reason) reason = row.pendingReboot === true ? 'pendingReboot' : 'restart-required';
        components.push(makeComponent({
            id,
            title: text(row.title, 120) || id,
            targetVersion: textOrNull(row.version, 80),
            kind: textOrNull(row.kind, 40),
            source: textOrNull(row.source, 120),
            origin: deployEntry ? 'updater+mgu-deploy' : 'updater',
            reason,
            observedAt: at,
            installedVersion: textOrNull(row.installed, 80)
        }));
    }
    if (deployEntries) {
        for (const deployEntry of deployEntries) {
            if (seen[deployEntry.id]) continue;
            seen[deployEntry.id] = true;
            components.push(makeComponent({
                id: deployEntry.id,
                title: deployEntry.id,
                targetVersion: null,
                kind: null,
                source: null,
                origin: 'mgu-deploy',
                reason: deployEntry.reason || 'pending_reboot',
                observedAt: at,
                installedVersion: null
            }));
        }
    }
    return {
        components,
        deployOk: !!(deployResult && deployResult.ok === true),
        deployError: deployResult && deployResult.ok !== true ? (text(deployResult.error, 120) || 'unavailable') : ''
    };
}

function resolveDeployResult(options) {
    if (options && options.deployResult !== undefined) return options.deployResult;
    if (options && typeof options.readDeployPending === 'function') {
        try {
            return options.readDeployPending();
        } catch (error) {
            return { ok: false, error: text(error && error.message || error, 120) };
        }
    }
    if (options && typeof options.deployStateFile === 'string' && options.deployStateFile) {
        return readDeployPending({ deployStateFile: options.deployStateFile });
    }
    return { ok: false, error: 'not configured' };
}

function normalizeNotice(raw) {
    const notice = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    return {
        id: typeof notice.id === 'string' ? notice.id : '',
        sentTargets: Array.isArray(notice.sentTargets)
            ? notice.sentTargets.filter(target => target === 'kombi' || target === 'hud')
            : [],
        done: notice.done === true,
        lastAttemptAt: numberOrNull(notice.lastAttemptAt),
        cycleId: typeof notice.cycleId === 'string' && notice.cycleId ? notice.cycleId : null
    };
}

function normalizeComponent(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const id = text(raw.id, 128);
    if (!id) return null;
    return makeComponent({
        id,
        title: text(raw.title, 120) || id,
        targetVersion: textOrNull(raw.targetVersion, 80),
        kind: textOrNull(raw.kind, 40),
        source: textOrNull(raw.source, 120),
        origin: COMPONENT_ORIGINS.indexOf(raw.origin) >= 0 ? raw.origin : 'task',
        reason: textOrNull(raw.reason, MAX_FIELD),
        observedAt: numberOrNull(raw.observedAt),
        installedVersion: textOrNull(raw.installedVersion, 80)
    });
}

// Creates or extends state.pendingRestart with entries currently reported as
// pending reboot by updater/deploy. Identical repeated observations change
// nothing (no new id, notice, timestamp or duplicate component).
function mergePendingRestart(state, updaterState, options) {
    options = options || {};
    if (!state || typeof state !== 'object') return { changed: false, error: 'invalid state', events: [] };
    if (!isStableUpdaterState(updaterState)) {
        return { changed: false, error: 'updater-unstable', events: [] };
    }
    const at = numberOrNull(options.now) === null ? Date.now() : options.now;
    const bootId = typeof options.bootId === 'string' ? options.bootId : '';
    const cycleId = typeof options.cycleId === 'string' && options.cycleId ? options.cycleId : null;
    const deploy = resolveDeployResult(options);
    const collected = collectPendingComponents(updaterState, deploy, { now: at, bootId });
    if (collected.error) return { changed: false, error: collected.error, events: [] };
    const entries = collected.components;
    if (!entries.length) {
        return { changed: false, components: [], deployOk: collected.deployOk, deployError: collected.deployError, events: [] };
    }
    const events = [];
    const added = [];
    const updated = [];
    let created = false;
    let changed = false;
    let pending = state.pendingRestart;
    if (!pending || typeof pending !== 'object' || Array.isArray(pending)) {
        const id = 'mgr-' + at + '-' + crypto.randomBytes(5).toString('hex');
        pending = {
            id,
            createdAt: at,
            bootId,
            cycleId,
            status: 'pending',
            origin: 'external',
            armed: options.armed === true,
            observedAt: at,
            verificationError: '',
            components: [],
            notice: {
                id: 'msn-restart-' + shortHash(id + (cycleId ? '|' + cycleId : '')),
                sentTargets: [],
                done: false,
                lastAttemptAt: null,
                cycleId: cycleId
            },
            waitingNotice: {
                id: 'msn-waitp-' + shortHash(id + (cycleId ? '|waiting|' + cycleId : '')),
                sentTargets: [],
                done: false,
                lastAttemptAt: null,
                cycleId: cycleId
            },
            lastGearKey: '',
            restartRequestedAt: null,
            restartRequestedBoot: null,
            restartBlockedLog: ''
        };
        state.pendingRestart = pending;
        created = true;
        changed = true;
    } else {
        if (!Array.isArray(pending.components)) { pending.components = []; changed = true; }
        if (!pending.notice || typeof pending.notice !== 'object' || Array.isArray(pending.notice)) {
            pending.notice = normalizeNotice(null);
            changed = true;
        } else {
            const notice = normalizeNotice(pending.notice);
            if (JSON.stringify(notice) !== JSON.stringify(pending.notice)) {
                pending.notice = notice;
                changed = true;
            }
        }
        if (!pending.waitingNotice || typeof pending.waitingNotice !== 'object' || Array.isArray(pending.waitingNotice)) {
            pending.waitingNotice = normalizeNotice(null);
            changed = true;
        } else {
            const waitingNotice = normalizeNotice(pending.waitingNotice);
            if (JSON.stringify(waitingNotice) !== JSON.stringify(pending.waitingNotice)) {
                pending.waitingNotice = waitingNotice;
                changed = true;
            }
        }
        if (typeof pending.origin !== 'string' || ORIGINS.indexOf(pending.origin) < 0) {
            pending.origin = 'task';
            changed = true;
        }
        if (numberOrNull(pending.observedAt) === null) {
            pending.observedAt = numberOrNull(pending.createdAt) === null ? at : pending.createdAt;
            changed = true;
        }
        if (typeof pending.verificationError !== 'string') { pending.verificationError = ''; changed = true; }
        if (options.armed === true && pending.armed !== true) { pending.armed = true; changed = true; }
    }
    for (const entry of entries) {
        let existing = null;
        for (const component of pending.components) {
            if (component && component.id === entry.id) { existing = component; break; }
        }
        if (!existing) {
            pending.components.push(makeComponent(entry));
            added.push(entry.id);
            changed = true;
            events.push('pending restart component recorded origin=' + entry.origin +
                ' id=' + entry.id + ' source=' + (entry.source || 'none') +
                ' reason=' + (entry.reason || 'none') + ' observedAt=' + at);
            continue;
        }
        const normalized = normalizeComponent(existing);
        if (!normalized) {
            existing.id = entry.id;
            existing.title = entry.title;
            changed = true;
        }
        if (typeof existing.title !== 'string' || !existing.title) { existing.title = entry.title; changed = true; }
        let touched = false;
        const fill = ['targetVersion', 'kind', 'source', 'reason', 'observedAt', 'installedVersion'];
        for (const field of fill) {
            const current = existing[field];
            const incoming = entry[field];
            if ((current === undefined || current === null || current === '') &&
                incoming !== undefined && incoming !== null && incoming !== '') {
                existing[field] = incoming; touched = true;
            }
        }
        if (entry.reason && existing.reason !== entry.reason) { existing.reason = entry.reason; touched = true; }
        if (entry.installedVersion && existing.installedVersion !== entry.installedVersion) {
            existing.installedVersion = entry.installedVersion; touched = true;
        }
        if (entry.targetVersion && existing.targetVersion !== entry.targetVersion) {
            existing.targetVersion = entry.targetVersion; touched = true;
        }
        if (!existing.origin || COMPONENT_ORIGINS.indexOf(existing.origin) < 0) {
            existing.origin = entry.origin; touched = true;
        } else if (existing.origin !== 'task' && existing.origin !== entry.origin) {
            existing.origin = entry.origin; touched = true;
        }
        if (existing.origin === 'task' && entry.origin !== 'task') {
            // Keep task origin on components installed by this runtime, but
            // they are also externally visible now.
            if (!existing.source && entry.source) { existing.source = entry.source; touched = true; }
        }
        if (touched) {
            changed = true;
            updated.push(entry.id);
            events.push('pending restart component updated id=' + entry.id +
                ' origin=' + (existing.origin || 'unknown') + ' reason=' + (existing.reason || 'none'));
        }
    }
    if (created) {
        events.unshift('pending restart recorded origin=external components=' +
            entries.map(entry => entry.id).join(',') + ' bootId=' + (bootId || 'unknown') +
            ' cycle=' + (cycleId || 'unknown'));
    } else if (added.length) {
        events.unshift('pending restart updated components=' + added.join(',') +
            ' bootId=' + (bootId || 'unknown') + ' cycle=' + (cycleId || 'unknown'));
        if (pending.origin === 'task') pending.origin = 'mixed';
    }
    if (changed) pending.observedAt = at;
    return {
        changed,
        created,
        added,
        updated,
        pendingRestart: pending,
        deployOk: collected.deployOk,
        deployError: collected.deployError,
        events
    };
}

// Verifies a persisted pending restart after a real boot change. Clearing it
// requires both the updater and the deploy tool to report the component as
// no longer pending; any unavailable or unstable source keeps it safely.
function verifyPendingRestart(pendingRestart, updaterState, options) {
    options = options || {};
    const pending = pendingRestart && typeof pendingRestart === 'object' ? pendingRestart : null;
    if (!pending) return { sameBoot: false, resolved: false, remainingComponents: [], updaterPending: [], deployPending: [], error: 'no-pending' };
    const components = [];
    if (Array.isArray(pending.components)) {
        for (const component of pending.components) {
            const normalized = normalizeComponent(component);
            if (normalized) components.push(normalized);
        }
    }
    const bootId = typeof options.bootId === 'string' ? options.bootId : '';
    if (pending.bootId === bootId) {
        return {
            sameBoot: true,
            resolved: false,
            remainingComponents: components,
            updaterPending: [],
            deployPending: [],
            error: ''
        };
    }
    if (!isStableUpdaterState(updaterState)) {
        return { sameBoot: false, resolved: false, remainingComponents: components, updaterPending: [], deployPending: [], error: 'updater-unstable' };
    }
    const deploy = resolveDeployResult(options);
    const updatePending = [];
    for (const row of updaterState.components) {
        if (!row || typeof row !== 'object' || typeof row.id !== 'string') continue;
        if (updaterNeedsRestart(row) || row.status === 'update' || row.error) {
            if (updatePending.indexOf(row.id) < 0) updatePending.push(row.id);
        }
    }
    if (!deploy || deploy.ok !== true) {
        return {
            sameBoot: false,
            resolved: false,
            remainingComponents: components,
            updaterPending: updatePending,
            deployPending: [],
            error: 'deploy-unavailable' + (deploy && deploy.error ? ': ' + text(deploy.error, 100) : '')
        };
    }
    const deployEntries = deployEntriesForBoot(deploy, bootId);
    const deployPending = [];
    if (deployEntries) {
        for (const entry of deployEntries) {
            if (deployPending.indexOf(entry.id) < 0) deployPending.push(entry.id);
        }
    }
    const remaining = [];
    for (const component of components) {
        if (updatePending.indexOf(component.id) >= 0 || deployPending.indexOf(component.id) >= 0) {
            remaining.push(component);
        }
    }
    return {
        sameBoot: false,
        resolved: remaining.length === 0,
        remainingComponents: remaining,
        updaterPending: updatePending,
        deployPending,
        error: ''
    };
}

function readUpdaterStatus(socketPath, timeoutMs) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socketPath);
        let incoming = '';
        let done = false;
        const finish = (error, value) => {
            if (done) return;
            done = true;
            try { socket.destroy(); } catch (_) {}
            if (error) reject(error); else resolve(value);
        };
        socket.setTimeout(timeoutMs || 2500, () => finish(Error('updater socket timeout')));
        socket.on('error', error => finish(Error(text(error && error.code || error && error.message || error, 120) || 'updater socket error')));
        socket.on('end', () => finish(Error('updater socket closed')));
        socket.on('connect', () => {
            try { socket.write(JSON.stringify({ op: 'status' }) + '\n'); }
            catch (error) { finish(Error('updater request failed')); }
        });
        socket.setEncoding('utf8');
        socket.on('data', chunk => {
            incoming += chunk;
            if (incoming.length > 2 * 1024 * 1024) return finish(Error('updater reply too large'));
            let end;
            while ((end = incoming.indexOf('\n')) >= 0) {
                const line = incoming.slice(0, end);
                incoming = incoming.slice(end + 1);
                if (!line.trim()) continue;
                let message;
                try { message = JSON.parse(line); } catch (_) { continue; }
                if (message && message.type === 'state') return finish(null, message);
                if (message && message.type === 'error')
                    return finish(Error(text(message.error || 'updater request refused', 120)));
            }
        });
    });
}

module.exports = {
    DEFAULT_DEPLOY_STATE,
    MAX_FIELD,
    text,
    isStableUpdaterState,
    updaterNeedsRestart,
    readDeployPending,
    deployEntriesForBoot,
    collectPendingComponents,
    normalizeNotice,
    normalizeComponent,
    mergePendingRestart,
    verifyPendingRestart,
    readUpdaterStatus
};
