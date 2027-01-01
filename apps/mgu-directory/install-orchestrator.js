'use strict';

// Repo Explorer installation orchestrator.
//
// Talks only through the unprivileged Updater client operations
// (`source-ensure`, `install`, `status`) and the state stream. The Updater
// remains the owner of sources, components, dependencies and installations.
// Persistent intent lives in operation-journal.js and is reconciled against
// the live state after connect/reconnect or an OAP process restart.

const EventEmitter = require('events');
const resolver = require('./component-resolver');

const ACTIVE_PHASES = [
    'ensure-pending',
    'source-wait',
    'resolve-pending',
    'install-pending',
    'install-sent',
    'installing',
    'needs-restart'
];

const DEFAULT_TIMEOUTS = {
    connectMs: 15000,
    statusMs: 5000,
    sourceRequestMs: 10000,
    sourceWaitMs: 45000,
    sourceConfirmMs: 15000,
    sourceConfirmPollMs: 1000,
    installRequestMs: 10000,
    installWaitMs: 300000
};

const RETRYABLE_CODES = [
    'timeout',
    'updater_unavailable',
    'disconnected',
    'unsupported_updater',
    'rate_limited',
    'source_unavailable',
    'invalid_response',
    'updater_error',
    'journal_error',
    'missing_capability',
    'conflict'
];

function orchError(code, message) {
    const error = new Error(message || code);
    error.code = code;
    return error;
}

function isStateMessage(msg) {
    return resolver.isPlainObject(msg) && msg.type === 'state' &&
        Array.isArray(msg.sources) && Array.isArray(msg.components);
}

function intentIdFor(app) {
    return app.repositoryKey + ':' + (app.key || app.packageId);
}

function create(options) {
    const opts = options || {};
    const client = opts.client;
    const catalog = opts.catalog;
    const journal = opts.journal;
    if (!client || !catalog || !journal) throw new Error('install orchestrator needs client, catalog and journal');

    const timeouts = Object.assign({}, DEFAULT_TIMEOUTS, opts.timeouts || {});
    const log = opts.log || null;
    const events = new EventEmitter();
    events.setMaxListeners(100);

    let state = null;
    let stateFresh = false;
    let connected = false;
    let disposed = false;
    let started = false;
    let journalState = { version: 1, updatedAt: 0, items: [] };
    const active = new Map();          // intentId -> { intentId, item, promise }
    const failures = new Map();        // intentId -> last error code in this process
    const sourceFlights = new Map();   // sourceKey -> shared source-ensure promise
    const activeAdds = new Map();      // sourceKey -> in-flight addRepository promise
    let stateRefreshFlight = null;     // shared in-flight status refresh

    function warn(message) {
        if (log && typeof log.warn === 'function') {
            try { log.warn('Repo Explorer updater: ' + message); } catch (error) { /* ignore */ }
        }
    }

    function emitChange() {
        events.emit('change');
    }

    function validateItem(item) {
        if (!item || typeof item !== 'object') return null;
        const app = catalog.getApplication(item.appKey);
        if (!app || app.packageId !== item.packageId) return null;
        if (item.repositoryKey && app.repositoryKey !== item.repositoryKey) return null;
        const repo = catalog.getRepositoryForApplication(app);
        if (!repo || repo.key !== app.repositoryKey) return null;
        const sourceDef = resolver.normalizeSource(repo);
        if (!sourceDef || !resolver.sameSource(item.source, sourceDef)) return null;
        return { app: app, repo: repo, sourceDef: sourceDef };
    }

    function snapshotItem(item) {
        const source = resolver.normalizeSource(item.source);
        if (!source) throw new Error('journal item has no valid source');
        const out = {
            intentId: item.intentId,
            repositoryKey: item.repositoryKey,
            source: source,
            packageId: item.packageId,
            appKey: item.appKey,
            title: item.title,
            phase: item.phase,
            attempts: item.attempts || 0,
            requestedAt: item.requestedAt || Date.now(),
            updatedAt: Date.now()
        };
        if (item.sourceId) out.sourceId = item.sourceId;
        if (item.rowId) out.rowId = item.rowId;
        if (item.lastErrorCode) out.lastErrorCode = item.lastErrorCode;
        if (item.completedAt) out.completedAt = item.completedAt;
        return out;
    }

    function persistItem(item) {
        const snap = snapshotItem(item);
        const next = journal.update(current => {
            const items = (Array.isArray(current.items) ? current.items : []).filter(x => x && x.intentId !== item.intentId);
            items.push(snap);
            current.items = items;
        });
        journalState = next;
    }

    function removeJournalItem(intentId) {
        if (!journalState.items.some(item => item.intentId === intentId)) return;
        try {
            journalState = journal.update(current => {
                current.items = (Array.isArray(current.items) ? current.items : []).filter(item => item.intentId !== intentId);
            });
        } catch (error) {
            warn('journal remove failed: ' + String(error && error.message || error));
            journalState.items = journalState.items.filter(item => item.intentId !== intentId);
        }
    }

    function findJournalItem(intentId) {
        for (const item of journalState.items) {
            if (item && item.intentId === intentId) return item;
        }
        return null;
    }

    function pruneJournal() {
        const kept = [];
        let changed = false;
        for (const item of journalState.items) {
            if (!item || item.phase === 'installed' || !validateItem(item)) {
                changed = true;
                continue;
            }
            kept.push(item);
        }
        if (!changed) return;
        try {
            journalState = journal.update(current => { current.items = kept; });
        } catch (error) {
            warn('journal prune failed: ' + String(error && error.message || error));
            journalState = { version: 1, updatedAt: Date.now(), items: kept };
        }
    }

    function loadJournal() {
        try {
            journalState = journal.load();
        } catch (error) {
            warn('journal load failed: ' + String(error && error.message || error));
            journalState = { version: 1, updatedAt: 0, items: [] };
        }
        try {
            if (journal.recovery) {
                const recovery = journal.recovery();
                if (recovery && recovery.recovered) warn('journal recovered: ' + recovery.reason);
            }
        } catch (error) { /* ignore */ }
        pruneJournal();
    }

    function setPhase(item, phase, updates) {
        item.phase = phase;
        if (updates) {
            Object.keys(updates).forEach(key => {
                const value = updates[key];
                if (value === undefined || value === null) delete item[key];
                else item[key] = value;
            });
        }
        item.updatedAt = Date.now();
        try {
            persistItem(item);
        } catch (error) {
            warn('journal write failed: ' + String(error && error.message || error));
        }
        emitChange();
    }

    function finishSuccess(item, row, sourceId) {
        failures.delete(item.intentId);
        removeJournalItem(item.intentId);
        emitChange();
        const pending = !!(row.pendingReboot || row.nextStart);
        return {
            ok: true,
            status: pending ? 'restart_required' : 'installed',
            intentId: item.intentId,
            appKey: item.appKey,
            rowId: row.id,
            sourceId: row.source || sourceId || item.sourceId || null,
            version: row.installed || null,
            restartRequired: pending
        };
    }

    function finishFailure(item, code, message) {
        const safeCode = typeof code === 'string' && code ? code.slice(0, 64) : 'updater_error';
        item.phase = 'failed';
        item.lastErrorCode = safeCode;
        item.completedAt = Date.now();
        failures.set(item.intentId, safeCode);
        try {
            persistItem(item);
        } catch (error) {
            warn('journal failure write failed: ' + String(error && error.message || error));
        }
        emitChange();
        return {
            ok: false,
            status: 'failed',
            code: safeCode,
            message: message ? String(message).slice(0, 200) : safeCode,
            intentId: item.intentId,
            appKey: item.appKey
        };
    }

    function nextChange(ms) {
        return new Promise((resolve, reject) => {
            if (disposed) return reject(orchError('disposed', 'orchestrator disposed'));
            const total = ms > 0 ? ms : 1;
            let done = false;
            const cleanup = () => {
                clearTimeout(timer);
                events.removeListener('state', onEvent);
                events.removeListener('connection', onEvent);
                events.removeListener('dispose', onDispose);
            };
            const onEvent = () => {
                if (done) return;
                done = true;
                cleanup();
                resolve();
            };
            const onDispose = () => {
                if (done) return;
                done = true;
                cleanup();
                reject(orchError('disposed', 'orchestrator disposed'));
            };
            const timer = setTimeout(() => {
                if (done) return;
                done = true;
                cleanup();
                reject(orchError(connected ? 'timeout' : 'updater_unavailable', 'timed out waiting for updater'));
            }, total);
            events.on('state', onEvent);
            events.on('connection', onEvent);
            events.on('dispose', onDispose);
        });
    }

    function waitFor(predicate, ms, timeoutCode) {
        if (predicate()) return Promise.resolve();
        return new Promise((resolve, reject) => {
            if (disposed) return reject(orchError('disposed', 'orchestrator disposed'));
            const total = ms > 0 ? ms : 1;
            let done = false;
            const cleanup = () => {
                clearTimeout(timer);
                events.removeListener('state', onEvent);
                events.removeListener('connection', onEvent);
                events.removeListener('dispose', onDispose);
            };
            const finish = error => {
                if (done) return;
                done = true;
                cleanup();
                if (error) reject(error);
                else resolve();
            };
            const onEvent = () => {
                if (disposed) return;
                if (predicate()) finish();
            };
            const onDispose = () => finish(orchError('disposed', 'orchestrator disposed'));
            const timer = setTimeout(() => {
                if (predicate()) return finish();
                const code = typeof timeoutCode === 'function'
                    ? timeoutCode()
                    : (timeoutCode || (connected ? 'timeout' : 'updater_unavailable'));
                finish(orchError(code, 'timed out waiting for updater'));
            }, total);
            events.on('state', onEvent);
            events.on('connection', onEvent);
            events.on('dispose', onDispose);
        });
    }

    async function ensureReady(ms) {
        const total = ms === undefined ? timeouts.connectMs : ms;
        await waitFor(() => connected && stateFresh, total, () => (connected ? 'timeout' : 'updater_unavailable'));
    }

    function requestSourceEnsure(input, sourceDef) {
        const key = resolver.sourceKey(sourceDef);
        if (sourceFlights.has(key)) return sourceFlights.get(key);
        const promise = Promise.resolve().then(() => client.sourceEnsure(input, timeouts.sourceRequestMs));
        sourceFlights.set(key, promise);
        const clear = () => { if (sourceFlights.get(key) === promise) sourceFlights.delete(key); };
        promise.then(clear, clear);
        return promise;
    }

    function mapSourceEnsureError(error) {
        const code = error && typeof error.code === 'string' && error.code ? error.code : 'updater_error';
        const message = String(error && error.message || '');
        if (code === 'updater_error' && /unknown op/i.test(message) && /source-ensure/.test(message)) {
            return orchError('unsupported_updater', 'Updater does not support source-ensure');
        }
        if (code === 'closed' || code === 'disconnected') return orchError('updater_unavailable', 'Updater unavailable');
        if (code === 'invalid_response') return orchError('invalid_response', 'unexpected source-ensure response');
        return orchError(code, message || code);
    }

    function addFailure(repositoryKey, code, message) {
        const safeCode = typeof code === 'string' && code ? code.slice(0, 64) : 'updater_error';
        return {
            ok: false,
            status: 'failed',
            repositoryKey: repositoryKey,
            code: safeCode,
            message: message ? String(message).slice(0, 200) : safeCode
        };
    }

    async function runStateRefresh() {
        if (!connected) throw orchError('updater_unavailable', 'Updater unavailable');
        let msg;
        try {
            msg = await client.status(timeouts.statusMs);
        } catch (error) {
            const code = error && (error.code === 'disconnected' || error.code === 'closed')
                ? 'updater_unavailable'
                : 'updater_error';
            throw orchError(code, error && error.message || 'updater status failed');
        }
        if (!connected) throw orchError('updater_unavailable', 'Updater unavailable');
        if (!isStateMessage(msg) || !applyState(msg)) {
            throw orchError('invalid_response', 'updater status did not return state');
        }
        return state;
    }

    function refreshState() {
        if (stateRefreshFlight) return stateRefreshFlight;
        const promise = Promise.resolve().then(runStateRefresh);
        stateRefreshFlight = promise;
        const clear = () => { if (stateRefreshFlight === promise) stateRefreshFlight = null; };
        promise.then(clear, clear);
        return promise;
    }

    // Public, safe state refresh for UI synchronization. It never rejects and
    // never treats an unavailable Updater as an empty Store source list.
    function refreshSources() {
        if (disposed) return Promise.resolve({ ok: false, code: 'disposed', message: 'orchestrator disposed' });
        if (!connected) return Promise.resolve({ ok: false, code: 'updater_unavailable', message: 'Updater unavailable' });
        return refreshState().then(
            current => ({ ok: true, state: current }),
            error => ({
                ok: false,
                code: error && typeof error.code === 'string' && error.code ? error.code : 'updater_error',
                message: String(error && error.message || error)
            })
        );
    }

    async function waitForListedSource(sourceDef, sourceId) {
        const deadline = Date.now() + timeouts.sourceConfirmMs;
        const pollMs = Math.max(10, Math.min(
            Number.isFinite(timeouts.sourceConfirmPollMs) && timeouts.sourceConfirmPollMs > 0
                ? timeouts.sourceConfirmPollMs : DEFAULT_TIMEOUTS.sourceConfirmPollMs,
            timeouts.sourceConfirmMs > 0 ? timeouts.sourceConfirmMs : DEFAULT_TIMEOUTS.sourceConfirmPollMs));
        for (;;) {
            if (connected && stateFresh && state && Array.isArray(state.sources)) {
                const byId = sourceId
                    ? state.sources.find(entry => entry && entry.id === sourceId)
                    : null;
                const listed = byId || resolver.findMatchingSource(state.sources, sourceDef);
                if (listed) return listed;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                throw orchError(connected ? 'timeout' : 'updater_unavailable', 'source confirmation timed out');
            }
            const waitMs = Math.min(remaining, pollMs);
            try {
                await nextChange(waitMs);
            } catch (error) {
                if (error && error.code === 'disposed') throw error;
                // A state event did not arrive within the poll slice: ask the
                // authoritative Updater state again instead of assuming the ACK
                // alone means the source was added.
                if (connected) {
                    try {
                        await refreshState();
                    } catch (refreshError) {
                        if (refreshError && refreshError.code === 'disposed') throw refreshError;
                    }
                }
            }
        }
    }

    async function runAddRepository(repo, sourceDef) {
        await ensureReady(timeouts.connectMs);
        await refreshState();
        const existing = resolver.findMatchingSource(state.sources, sourceDef);
        if (existing) {
            return {
                ok: true,
                status: 'existing',
                repositoryKey: repo.key,
                sourceId: existing.id,
                sourceStatus: existing.status || null
            };
        }
        const input = resolver.sourceInput(sourceDef);
        if (!input) throw orchError('invalid_catalog', 'invalid catalog source');
        let ack;
        try {
            ack = await requestSourceEnsure(input, sourceDef);
        } catch (error) {
            throw mapSourceEnsureError(error);
        }
        if (!resolver.isPlainObject(ack) || ack.type !== 'source' || ack.op !== 'source-ensure' ||
            ack.ok !== true || !resolver.isPlainObject(ack.source) ||
            typeof ack.source.id !== 'string' || !ack.source.id.trim()) {
            throw orchError('invalid_response', 'unexpected source-ensure response');
        }
        const sourceId = ack.source.id.trim();
        // Confirm the result against the authoritative source list from the
        // Updater; never report success from the ACK alone.
        await refreshState();
        const listed = await waitForListedSource(sourceDef, sourceId);
        const existed = ack.existing === true || ack.added === false;
        return {
            ok: true,
            status: existed ? 'existing' : 'added',
            repositoryKey: repo.key,
            sourceId: listed.id || sourceId,
            sourceStatus: listed.status || null
        };
    }

    function mapInstallError(error) {
        const code = error && typeof error.code === 'string' && error.code ? error.code : 'updater_error';
        const message = String(error && error.message || '');
        if (code === 'updater_error') {
            if (/unknown op/i.test(message)) return orchError('unsupported_updater', message);
            if (/is not in any source|is in no source|not in any source/i.test(message)) return orchError('component_not_found', message);
            if (/is for |this head unit/i.test(message)) return orchError('incompatible', message);
            if (/needs a |install .* first/i.test(message)) return orchError('missing_capability', message);
            if (/queued or running/i.test(message)) return orchError('conflict', message);
            if (/is installed, and no source/i.test(message)) return orchError('component_not_found', message);
            if (/blocked/i.test(message)) return orchError('blocked', message);
        }
        if (code === 'invalid_response') return orchError('invalid_response', message);
        return orchError(code, message || code);
    }

    async function doEnsure(item, info) {
        await ensureReady(timeouts.connectMs);
        const existing = resolver.findMatchingSource(state.sources, info.sourceDef);
        if (existing) {
            setPhase(item, 'source-wait', { sourceId: existing.id });
            return;
        }
        const input = resolver.sourceInput(info.sourceDef);
        if (!input) throw orchError('invalid_request', 'invalid catalog source');
        let ack;
        try {
            ack = await requestSourceEnsure(input, info.sourceDef);
        } catch (error) {
            if (error && (error.code === 'disconnected' || error.code === 'closed')) {
                await ensureReady(timeouts.connectMs);
                return;
            }
            throw mapSourceEnsureError(error);
        }
        if (!resolver.isPlainObject(ack) || ack.type !== 'source' || ack.op !== 'source-ensure' ||
            ack.ok !== true || !resolver.isPlainObject(ack.source) || typeof ack.source.id !== 'string' || !ack.source.id.trim()) {
            throw orchError('invalid_response', 'unexpected source-ensure response');
        }
        setPhase(item, 'source-wait', { sourceId: ack.source.id });
    }

    async function doWaitSource(item, info) {
        const deadline = Date.now() + timeouts.sourceWaitMs;
        for (;;) {
            if (!connected || !stateFresh) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) throw orchError(connected ? 'timeout' : 'updater_unavailable', 'source check timed out');
                await nextChange(remaining);
                continue;
            }
            let source = null;
            if (item.sourceId) {
                source = state.sources.find(entry => entry && entry.id === item.sourceId) || null;
            }
            if (!source) source = resolver.findMatchingSource(state.sources, info.sourceDef);
            if (!source) {
                if (!item.sourceId) {
                    setPhase(item, 'ensure-pending', { sourceId: undefined, rowId: undefined });
                    return;
                }
                // The source-ensure ACK/source id is known: wait for the
                // Updater state to list it instead of sending a duplicate
                // source-ensure request while the state is still stale.
                const waitRemaining = deadline - Date.now();
                if (waitRemaining <= 0) throw orchError(connected ? 'timeout' : 'updater_unavailable', 'source check timed out');
                await nextChange(waitRemaining);
                continue;
            }
            if (source.id && source.id !== item.sourceId) {
                setPhase(item, 'source-wait', { sourceId: source.id });
            }
            const status = source.status;
            if (status === 'ok') {
                setPhase(item, 'resolve-pending');
                return;
            }
            if (status === 'error' || status === 'auth-needed' || status === 'offline') {
                const code = status === 'error' ? 'source_error' : (status === 'auth-needed' ? 'source_auth_needed' : 'source_offline');
                throw orchError(code, 'source check failed: ' + status);
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw orchError(connected ? 'timeout' : 'updater_unavailable', 'source check timed out');
            await nextChange(remaining);
        }
    }

    async function doResolve(item, info) {
        await ensureReady(timeouts.connectMs);
        let source = null;
        if (item.sourceId) {
            source = state.sources.find(entry => entry && entry.id === item.sourceId) || null;
        }
        if (!source) source = resolver.findMatchingSource(state.sources, info.sourceDef);
        if (!source) {
            setPhase(item, 'ensure-pending', { sourceId: undefined, rowId: undefined });
            return;
        }
        if (source.id !== item.sourceId) setPhase(item, 'resolve-pending', { sourceId: source.id });
        if (source.status !== 'ok') {
            setPhase(item, 'source-wait', { sourceId: source.id });
            return;
        }
        const resolved = resolver.resolveComponent(state, source.id, item.packageId);
        if (!resolved.ok) {
            throw orchError(resolved.code, resolved.code === 'ambiguous_component' ? 'ambiguous component match' : 'component not found in source');
        }
        const row = resolved.row;
        const cls = resolver.classifyComponent(row, state);
        if (cls.state === 'error') throw orchError('component_error', 'component reports an error');
        if (cls.state === 'blocked') throw orchError('blocked', 'component is blocked');
        if (cls.state === 'incompatible') throw orchError('incompatible', 'component is not compatible');
        if (cls.state === 'installed' || cls.state === 'restart_required') return finishSuccess(item, row, source.id);
        if (cls.state === 'installing') {
            setPhase(item, 'installing', { sourceId: source.id, rowId: row.id });
            return;
        }
        setPhase(item, 'install-pending', { sourceId: source.id, rowId: row.id });
    }

    async function doInstall(item, info) {
        await ensureReady(timeouts.connectMs);
        let source = null;
        if (item.sourceId) {
            source = state.sources.find(entry => entry && entry.id === item.sourceId) || null;
        }
        if (!source) source = resolver.findMatchingSource(state.sources, info.sourceDef);
        if (!source) {
            setPhase(item, 'ensure-pending', { sourceId: undefined, rowId: undefined });
            return;
        }
        if (source.status !== 'ok') {
            setPhase(item, 'source-wait', { sourceId: source.id });
            return;
        }
        let row = null;
        if (item.rowId) {
            row = state.components.find(entry => entry && entry.id === item.rowId) || null;
        }
        if (!row) {
            const resolved = resolver.resolveComponent(state, source.id, item.packageId);
            if (!resolved.ok) {
                throw orchError(resolved.code, resolved.code === 'ambiguous_component' ? 'ambiguous component match' : 'component not found in source');
            }
            row = resolved.row;
        }
        if (!row || typeof row.id !== 'string' || !row.id) throw orchError('invalid_response', 'component has no id');
        const cls = resolver.classifyComponent(row, state);
        if (cls.state === 'error') throw orchError('component_error', 'component reports an error');
        if (cls.state === 'blocked') throw orchError('blocked', 'component is blocked');
        if (cls.state === 'incompatible') throw orchError('incompatible', 'component is not compatible');
        if (cls.state === 'installed' || cls.state === 'restart_required') return finishSuccess(item, row, source.id);
        if (cls.state === 'installing') {
            setPhase(item, 'installing', { sourceId: source.id, rowId: row.id });
            return;
        }
        if (item.sourceId !== source.id || item.rowId !== row.id) {
            setPhase(item, 'install-pending', { sourceId: source.id, rowId: row.id });
        }
        let response;
        try {
            response = await client.install(row.id, timeouts.installRequestMs);
        } catch (error) {
            if (error && (error.code === 'disconnected' || error.code === 'closed')) {
                await ensureReady(timeouts.connectMs);
                return;
            }
            throw mapInstallError(error);
        }
        if (!isStateMessage(response)) throw orchError('invalid_response', 'install did not return a valid state');
        applyState(response);
        setPhase(item, 'install-sent', { sourceId: source.id, rowId: row.id });
    }

    async function doWaitInstall(item, info) {
        const deadline = Date.now() + timeouts.installWaitMs;
        for (;;) {
            if (!connected || !stateFresh) {
                const remaining = deadline - Date.now();
                if (remaining <= 0) throw orchError(connected ? 'timeout' : 'updater_unavailable', 'installation timed out');
                await nextChange(remaining);
                continue;
            }
            let source = null;
            if (item.sourceId) {
                source = state.sources.find(entry => entry && entry.id === item.sourceId) || null;
            }
            let row = null;
            if (item.rowId) {
                row = state.components.find(entry => entry && entry.id === item.rowId) || null;
            }
            if (!row) {
                const sourceForResolve = source || resolver.findMatchingSource(state.sources, info.sourceDef);
                if (sourceForResolve && sourceForResolve.status === 'ok') {
                    const resolved = resolver.resolveComponent(state, sourceForResolve.id, item.packageId);
                    if (resolved.ok) row = resolved.row;
                    else if (resolved.code === 'ambiguous_component') throw orchError('ambiguous_component', 'ambiguous component match');
                    else throw orchError('component_not_found', 'component no longer listed');
                } else {
                    throw orchError('component_not_found', 'component not found');
                }
            }
            if (row.id !== item.rowId) setPhase(item, item.phase, { rowId: row.id });
            const cls = resolver.classifyComponent(row, state);
            if (cls.state === 'error') throw orchError('component_error', 'component reports an error');
            if (cls.state === 'blocked') throw orchError('blocked', 'component is blocked');
            if (cls.state === 'incompatible') throw orchError('incompatible', 'component is not compatible');
            if (cls.state === 'installed' || cls.state === 'restart_required') {
                return finishSuccess(item, row, row.source || item.sourceId);
            }
            if (cls.state === 'installing') {
                if (item.phase !== 'installing') setPhase(item, 'installing', { rowId: row.id });
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) throw orchError(connected ? 'timeout' : 'updater_unavailable', 'installation timed out');
            await nextChange(remaining);
        }
    }

    async function doNeedsRestart(item, info) {
        await ensureReady(timeouts.connectMs);
        let source = null;
        if (item.sourceId) {
            source = state.sources.find(entry => entry && entry.id === item.sourceId) || null;
        }
        if (!source) source = resolver.findMatchingSource(state.sources, info.sourceDef);
        if (!source) throw orchError('stale_intent', 'source no longer listed');
        const resolved = resolver.resolveComponent(state, source.id, item.packageId);
        if (!resolved.ok) throw orchError(resolved.code === 'ambiguous_component' ? 'ambiguous_component' : 'stale_intent', 'component no longer listed');
        const cls = resolver.classifyComponent(resolved.row, state);
        if (cls.state === 'installed' || cls.state === 'restart_required') {
            return finishSuccess(item, resolved.row, source.id);
        }
        throw orchError('stale_intent', 'component state does not match restart request');
    }

    async function drive(item, info) {
        for (;;) {
            if (disposed) throw orchError('disposed', 'orchestrator disposed');
            let result;
            switch (item.phase) {
            case 'ensure-pending': result = await doEnsure(item, info); break;
            case 'source-wait': result = await doWaitSource(item, info); break;
            case 'resolve-pending': result = await doResolve(item, info); break;
            case 'install-pending': result = await doInstall(item, info); break;
            case 'install-sent':
            case 'installing': result = await doWaitInstall(item, info); break;
            case 'needs-restart': result = await doNeedsRestart(item, info); break;
            default: throw orchError('stale_intent', 'unknown journal phase: ' + item.phase);
            }
            if (result) return result;
        }
    }

    function runOperation(item, info) {
        return drive(item, info).catch(error => {
            if (error && error.code === 'disposed') {
                return { ok: false, status: 'failed', code: 'disposed', intentId: item.intentId, appKey: item.appKey };
            }
            const code = error && typeof error.code === 'string' && error.code ? error.code : 'updater_error';
            return finishFailure(item, code, error && error.message);
        });
    }

    function launch(item, info) {
        const entry = { intentId: item.intentId, item: item, promise: null };
        active.set(item.intentId, entry);
        emitChange();
        entry.promise = Promise.resolve().then(() => runOperation(item, info)).then(result => {
            if (active.get(item.intentId) === entry) active.delete(item.intentId);
            emitChange();
            return result;
        }, error => {
            if (active.get(item.intentId) === entry) active.delete(item.intentId);
            const failure = finishFailure(item, 'updater_error', error && error.message);
            emitChange();
            return failure;
        });
        return entry.promise;
    }

    function resumePending() {
        if (disposed || !connected || !stateFresh) return;
        for (const item of journalState.items.slice()) {
            if (!item || ACTIVE_PHASES.indexOf(item.phase) < 0) continue;
            if (active.has(item.intentId)) continue;
            const info = validateItem(item);
            if (!info) {
                removeJournalItem(item.intentId);
                continue;
            }
            launch(item, info);
            emitChange();
        }
    }

    function applyState(msg) {
        if (disposed) return false;
        if (!isStateMessage(msg)) {
            events.emit('protocol-error', 'invalid_state');
            return false;
        }
        if (!connected) return false;
        state = msg;
        stateFresh = true;
        events.emit('state', msg);
        emitChange();
        resumePending();
        return true;
    }

    function onConnect() {
        if (disposed) return;
        connected = true;
        stateFresh = false;
        events.emit('connection');
        emitChange();
        try {
            const result = client.status ? client.status(timeouts.statusMs) : null;
            if (result && typeof result.then === 'function') {
                result.then(msg => { if (!disposed) applyState(msg); }).catch(() => {});
            } else if (result) {
                applyState(result);
            }
        } catch (error) { /* status is best effort; state events still arrive */ }
    }

    function onDown() {
        if (disposed) return;
        if (!connected && !stateFresh) return;
        connected = false;
        stateFresh = false;
        events.emit('connection');
        emitChange();
    }

    function onStateEvent(msg) {
        applyState(msg);
    }

    function start() {
        if (started || disposed) return api;
        started = true;
        loadJournal();
        client.on('connect', onConnect);
        client.on('down', onDown);
        client.on('close', onDown);
        client.on('state', onStateEvent);
        if (client.connected) onConnect();
        else {
            try { client.connect(); } catch (error) { warn('connect failed: ' + String(error && error.message || error)); }
        }
        return api;
    }

    function installApplication(appKey) {
        if (disposed) return Promise.resolve({ ok: false, status: 'failed', code: 'disposed' });
        const app = catalog.getApplication(appKey);
        if (!app) return Promise.resolve({ ok: false, status: 'failed', code: 'invalid_catalog' });
        const repo = catalog.getRepositoryForApplication(app);
        const sourceDef = repo ? resolver.normalizeSource(repo) : null;
        if (!repo || !sourceDef) return Promise.resolve({ ok: false, status: 'failed', code: 'invalid_catalog' });
        const intentId = intentIdFor(app);
        const running = active.get(intentId);
        if (running) return running.promise;
        const existing = findJournalItem(intentId);
        const now = Date.now();
        const item = {
            intentId: intentId,
            repositoryKey: app.repositoryKey,
            source: sourceDef,
            packageId: app.packageId,
            appKey: app.key,
            title: app.title,
            phase: 'ensure-pending',
            attempts: Math.min(100, ((existing && existing.attempts) || 0) + 1),
            requestedAt: (existing && existing.requestedAt) || now,
            updatedAt: now
        };
        failures.delete(intentId);
        try {
            persistItem(item);
        } catch (error) {
            failures.set(intentId, 'journal_error');
            emitChange();
            return Promise.resolve({ ok: false, status: 'failed', code: 'journal_error', intentId: intentId, appKey: app.key });
        }
        return launch(item, { app: app, repo: repo, sourceDef: sourceDef });
    }

    function addRepository(repositoryKey) {
        if (disposed) return Promise.resolve(addFailure(repositoryKey, 'disposed'));
        const repo = catalog.getRepository(repositoryKey);
        if (!repo) return Promise.resolve(addFailure(repositoryKey, 'invalid_catalog'));
        const sourceDef = resolver.normalizeSource(repo);
        if (!sourceDef) return Promise.resolve(addFailure(repo.key, 'invalid_catalog'));
        const key = resolver.sourceKey(sourceDef);
        if (!key) return Promise.resolve(addFailure(repo.key, 'invalid_catalog'));
        const pending = activeAdds.get(key);
        if (pending) return pending;
        const promise = runAddRepository(repo, sourceDef).then(result => {
            if (activeAdds.get(key) === promise) activeAdds.delete(key);
            return result;
        }, error => {
            if (activeAdds.get(key) === promise) activeAdds.delete(key);
            const code = error && typeof error.code === 'string' && error.code ? error.code : 'updater_error';
            return addFailure(repo.key, code, error && error.message);
        });
        activeAdds.set(key, promise);
        return promise;
    }

    function failureStatus(code, extra) {
        const safeCode = typeof code === 'string' && code ? code : 'updater_error';
        let stateName = 'failed';
        if (safeCode === 'incompatible') stateName = 'incompatible';
        else if (safeCode === 'blocked') stateName = 'blocked';
        return Object.assign({
            state: stateName,
            code: safeCode,
            canInstall: false,
            canRetry: RETRYABLE_CODES.indexOf(safeCode) >= 0
        }, extra || {});
    }

    function statusFor(appKey) {
        const app = catalog.getApplication(appKey);
        if (!app) return failureStatus('invalid_catalog');
        const repo = catalog.getRepositoryForApplication(app);
        const sourceDef = repo ? resolver.normalizeSource(repo) : null;
        if (!sourceDef) return failureStatus('invalid_catalog');
        const intentId = intentIdFor(app);
        const activeEntry = active.get(intentId);
        const journalItem = findJournalItem(intentId);
        if (!connected || !stateFresh) {
            return {
                state: 'updater_unavailable',
                code: 'updater_unavailable',
                canInstall: false,
                canRetry: false,
                pending: !!activeEntry
            };
        }
        const source = resolver.findMatchingSource(state.sources, sourceDef);
        let row = null;
        let rowClass = null;
        if (source && source.status === 'ok') {
            const resolved = resolver.resolveComponent(state, source.id, app.packageId);
            if (resolved.ok) {
                row = resolved.row;
                rowClass = resolver.classifyComponent(row, state);
            } else if (resolved.code === 'ambiguous_component') {
                return failureStatus('ambiguous_component', { sourceId: source.id, pending: !!activeEntry });
            }
        }
        if (rowClass) {
            if (rowClass.state === 'installed') {
                return { state: 'installed', code: null, version: rowClass.version || row.installed || null, sourceId: source.id, rowId: row.id, canInstall: false, canRetry: false };
            }
            if (rowClass.state === 'restart_required') {
                return { state: 'restart_required', code: null, version: rowClass.version || row.installed || null, sourceId: source.id, rowId: row.id, canInstall: false, canRetry: false };
            }
            if (rowClass.state === 'error') {
                return failureStatus('component_error', { sourceId: source.id, rowId: row.id, pending: !!activeEntry });
            }
            if (rowClass.state === 'blocked') {
                return { state: 'blocked', code: 'blocked', sourceId: source.id, rowId: row.id, canInstall: false, canRetry: false, pending: !!activeEntry };
            }
            if (rowClass.state === 'incompatible') {
                return { state: 'incompatible', code: 'incompatible', sourceId: source.id, rowId: row.id, canInstall: false, canRetry: false, pending: !!activeEntry };
            }
            if (rowClass.state === 'installing') {
                return { state: row && row.queued ? 'queued' : 'installing', code: null, sourceId: source.id, rowId: row.id, canInstall: false, canRetry: false, pending: true };
            }
        }
        if (activeEntry) {
            const phase = activeEntry.item.phase;
            if (phase === 'ensure-pending' || phase === 'source-wait' || phase === 'resolve-pending' || phase === 'needs-restart') {
                return { state: 'checking', code: null, pending: true, canInstall: false, canRetry: false };
            }
            return { state: 'installing', code: null, pending: true, canInstall: false, canRetry: false };
        }
        const memoryFailure = failures.get(intentId);
        if (memoryFailure) return failureStatus(memoryFailure);
        if (journalItem && journalItem.phase === 'failed') return failureStatus(journalItem.lastErrorCode || 'updater_error');
        if (rowClass && rowClass.state === 'available') {
            return { state: 'available', code: null, sourceId: source.id, rowId: row.id, canInstall: true, canRetry: false };
        }
        if (source) {
            if (source.status === 'ok') return failureStatus('component_not_found', { sourceId: source.id });
            if (!source.status || source.status === 'checking') {
                return { state: 'checking', code: null, sourceId: source.id, canInstall: false, canRetry: false };
            }
            if (source.status === 'error' || source.status === 'auth-needed' || source.status === 'offline') {
                const code = source.status === 'error' ? 'source_error' : (source.status === 'auth-needed' ? 'source_auth_needed' : 'source_offline');
                return failureStatus(code, { sourceId: source.id });
            }
            return { state: 'checking', code: null, sourceId: source.id, canInstall: false, canRetry: false };
        }
        return { state: 'not_available', code: null, canInstall: true, canRetry: false };
    }

    function pendingCount() {
        return active.size;
    }

    function repositoryInStore(repositoryKey) {
        const repo = catalog.getRepository(repositoryKey);
        if (!repo) {
            return {
                known: false,
                present: false,
                repositoryKey: typeof repositoryKey === 'string' ? repositoryKey : '',
                sourceId: null,
                code: 'invalid_catalog'
            };
        }
        const sourceDef = resolver.normalizeSource(repo);
        if (!sourceDef) {
            return { known: false, present: false, repositoryKey: repo.key, sourceId: null, code: 'invalid_catalog' };
        }
        if (!connected || !stateFresh || !state || !Array.isArray(state.sources)) {
            return { known: false, present: false, repositoryKey: repo.key, sourceId: null, code: 'updater_unavailable' };
        }
        const source = resolver.findMatchingSource(state.sources, sourceDef);
        return {
            known: true,
            present: !!source,
            repositoryKey: repo.key,
            sourceId: source && typeof source.id === 'string' && source.id ? source.id : null,
            code: null
        };
    }

    function sourceCount() {
        if (!connected || !stateFresh || !state || !Array.isArray(state.sources)) return null;
        return state.sources.length;
    }

    function dispose() {
        if (disposed) return;
        disposed = true;
        try {
            if (client.removeListener) {
                client.removeListener('connect', onConnect);
                client.removeListener('down', onDown);
                client.removeListener('close', onDown);
                client.removeListener('state', onStateEvent);
            }
        } catch (error) { /* ignore */ }
        events.emit('dispose');
        active.clear();
        sourceFlights.clear();
        activeAdds.clear();
    }

    const api = {
        on: function (event, listener) { events.on(event, listener); return function () { events.removeListener(event, listener); }; },
        off: function (event, listener) { events.removeListener(event, listener); },
        start: start,
        addRepository: addRepository,
        installApplication: installApplication,
        statusFor: statusFor,
        pendingCount: pendingCount,
        repositoryInStore: repositoryInStore,
        refreshSources: refreshSources,
        sourceCount: sourceCount,
        dispose: dispose,
        connected: function () { return connected; },
        state: function () { return state; }
    };
    return api;
}

module.exports = { create: create, ACTIVE_PHASES: ACTIVE_PHASES, DEFAULT_TIMEOUTS: DEFAULT_TIMEOUTS };
