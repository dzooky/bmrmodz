'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testModule = require('./store-notify-test');

const BOOT_TIME_MS = 1500000;
const OLD_CHECKED_AT = 1400000;
const FRESH_CHECKED_AT = 1560000;

const baseSettings = {
    backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
    cluster6wbAvailable: true, hudAvailable: true, notificationDuration: 3,
    language: 'sk', targets: ['kombi', 'hud'],
    timing: { blinkMs: 0, durationMs: 3000 }, message: 'Internet connected'
};

function writeJson(file, value) {
    fs.writeFileSync(file, JSON.stringify(value));
}

function removeDir(dir) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of entries) {
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isDirectory()) removeDir(file);
            else fs.unlinkSync(file);
        } catch (_) {}
    }
    try { fs.rmdirSync(dir); } catch (_) {}
}

function flush() {
    return new Promise(resolve => setImmediate(resolve));
}

const leaseDefaults = {
    interface: 'wlan0', ip: '192.0.2.10', prefix: 24, router: '192.0.2.1',
    dns: ['192.0.2.53'], leaseSeconds: 7200, updated: 't1',
    ssid: 'SecretNet', psk: 'secret'
};

function component(id, extra) {
    return Object.assign({
        id, kind: 'app', title: id, version: '2.0.0', installed: '1.0.0', status: 'update',
        compat: 'yes', blocked: null, nextStart: null, pendingReboot: false, queued: false
    }, extra || {});
}

function updaterState(extra) {
    return Object.assign({
        type: 'state',
        online: true,
        updater: { version: '0.8.86' },
        unit: { hmi: 'ID7' },
        catalog: { commit: 'abc123', checkedAt: FRESH_CHECKED_AT, checking: false, error: null },
        components: []
    }, extra || {});
}

function iso(ms) {
    return new Date(ms).toISOString();
}

function makeWakeEnv(overrides) {
    return makeEnv(Object.assign({
        wallNow: 5000000,
        bootTimeMs: 4000000,
        onlineDebounceMs: 1000,
        offlineDebounceMs: 10000,
        notificationTimeoutMs: 3000,
        notificationRetryMs: 2000,
        updaterCheckRetryMs: 30000
    }, overrides || {}));
}

async function initNotifiedWakeEnv(t, count, checkedAt) {
    await t.rendererUp();
    const updater = { checkedAt, count };
    t.handlers.updater = () => updaterState({
        catalog: { commit: 'c', checkedAt: updater.checkedAt, checking: false, error: null },
        components: Array.from({ length: updater.count }, (_, i) => component('u' + i))
    });
    t.handlers.check = () => updaterState({
        catalog: { commit: 'c', checkedAt: updater.checkedAt, checking: true, error: null },
        components: []
    });
    t.writeOnline({ updated: iso(t.time()) });
    await t.trigger('startup');
    await t.step(1000);
    return updater;
}

const EXPECTED_UPDATE_TEXTS = {
    en: { 1: '1 update is available.', 2: '2 updates are available.' },
    de: { 1: '1 Aktualisierung ist verfügbar.', 2: '2 Aktualisierungen sind verfügbar.' },
    es: { 1: 'Hay 1 actualización disponible.', 2: 'Hay 2 actualizaciones disponibles.' },
    fr: { 1: '1 mise à jour est disponible.', 2: '2 mises à jour sont disponibles.' },
    hu: { 1: '1 frissítés érhető el.', 2: '2 frissítés érhető el.' },
    pl: {
        1: 'Dostępna 1 aktualizacja.', 2: 'Dostępne 2 aktualizacje.',
        5: 'Dostępnych jest 5 aktualizacji.', 12: 'Dostępnych jest 12 aktualizacji.',
        22: 'Dostępne 22 aktualizacje.'
    },
    sk: {
        1: 'Je dostupná 1 aktualizácia.', 2: 'Sú dostupné 2 aktualizácie.',
        5: 'Sú dostupné 5 aktualizácie.'
    },
    cs: {
        1: 'Je dostupná 1 aktualizace.', 2: 'Jsou dostupné 2 aktualizace.',
        5: 'Je dostupných 5 aktualizací.'
    },
    it: { 1: '1 aggiornamento è disponibile.', 2: '2 aggiornamenti sono disponibili.' },
    ru: {
        1: 'Доступно 1 обновление.', 2: 'Доступно 2 обновления.',
        5: 'Доступно 5 обновлений.', 11: 'Доступно 11 обновлений.',
        21: 'Доступно 21 обновление.'
    },
    da: { 1: '1 opdatering er tilgængelig.', 2: '2 opdateringer er tilgængelige.' },
    el: { 1: 'Διατίθεται 1 ενημέρωση.', 2: 'Διατίθενται 2 ενημερώσεις.' },
    'zh-CN': { 1: '有 1 个更新可用。', 2: '有 2 个更新可用。' },
    nl: { 1: '1 update is beschikbaar.', 2: '2 updates zijn beschikbaar.' },
    nb: { 1: '1 oppdatering er tilgjengelig.', 2: '2 oppdateringer er tilgjengelige.' },
    pt: { 1: '1 atualização está disponível.', 2: '2 atualizações estão disponíveis.' },
    ro: {
        1: 'Este disponibilă 1 actualizare.', 2: 'Sunt disponibile 2 actualizări.',
        19: 'Sunt disponibile 19 actualizări.', 20: 'Sunt disponibile 20 de actualizări.'
    },
    sl: {
        1: 'Na voljo je 1 posodobitev.', 2: 'Na voljo sta 2 posodobitvi.',
        3: 'Na voljo so 3 posodobitve.', 5: 'Na voljo je 5 posodobitev.'
    },
    fi: { 1: '1 päivitys on saatavilla.', 2: '2 päivitystä on saatavilla.' },
    sv: { 1: '1 uppdatering är tillgänglig.', 2: '2 uppdateringar är tillgängliga.' },
    tr: { 1: '1 güncelleme mevcut.', 2: '2 güncelleme mevcut.' },
    uk: {
        1: 'Доступне 1 оновлення.', 2: 'Доступно 2 оновлення.',
        5: 'Доступно 5 оновлень.', 21: 'Доступне 21 оновлення.'
    }
};

function makeEnv(overrides) {
    overrides = overrides || {};
    const dir = overrides.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'bt-sn-'));
    const regFile = path.join(dir, 'store-notify-test-registration.json');
    const stateFile = path.join(dir, 'store-notify-test-state.json');
    const leaseFile = path.join(dir, 'lease.json');
    const statusFile = path.join(dir, 'status.json');
    const rendererSocket = path.join(dir, 'renderer.sock');
    const settings = Object.assign({}, baseSettings, overrides.settings);
    let proofSettings = Object.assign({}, settings);
    let proofToken = 'a'.repeat(64);
    if (!overrides.noRegistration) {
        if (overrides.rawRegistration !== undefined)
            fs.writeFileSync(regFile, String(overrides.rawRegistration), { mode: 0o600 });
        else
            writeJson(regFile, { version: 1, settings });
        fs.chmodSync(regFile, 0o600);
    }
    let wallNow = overrides.wallNow === undefined ? 2000000 : overrides.wallNow;
    let monoNow = overrides.monoNow === undefined ? 0 : overrides.monoNow;
    let boottimeNow = overrides.boottimeNow === undefined ? 0 : overrides.boottimeNow;
    const logs = [];
    const notifications = [];
    const statusRequests = [];
    const updaterRequests = [];
    const checkRequests = [];
    const intervals = [];
    let rendererServer = null;
    const handlers = { status: null, notify: null, updater: null, check: null };
    const env = {
        dir, regFile, stateFile, leaseFile, statusFile, rendererSocket,
        handlers, notifications, statusRequests, updaterRequests, checkRequests, intervals,
        stateDir: dir, registrationFile: regFile, stateFile,
        leaseFile, statusFile, rendererSocket,
        bootId: overrides.bootId === undefined ? 'test-boot-1' : overrides.bootId,
        bootTimeMs: overrides.bootTimeMs === undefined ? BOOT_TIME_MS : overrides.bootTimeMs,
        now: () => wallNow,
        mono: () => monoNow,
        readBoottime: () => boottimeNow,
        log: line => logs.push(line),
        registrationProof: () => ({ token: proofToken, issuedAt: wallNow, settings: proofSettings }),
        requestUpdaterStatus: async () => {
            updaterRequests.push(1);
            if (handlers.updater) return handlers.updater();
            throw Error('ENOENT updater socket');
        },
        requestUpdaterCheck: async () => {
            checkRequests.push(1);
            if (handlers.check) return handlers.check();
            throw Error('ENOENT updater socket');
        },
        requestNotification: async payload => {
            if (payload.op === 'status') {
                statusRequests.push(payload);
                if (handlers.status) return handlers.status(payload);
                return { ok: true, rendererCheck: { ok: true }, hudSupported: true };
            }
            notifications.push(payload);
            if (handlers.notify) return handlers.notify(payload);
            return { ok: true, status: 'queued' };
        },
        setInterval: (fn, ms) => { const timer = { fn, ms, cleared: false }; intervals.push(timer); return timer; },
        clearInterval: timer => { timer.cleared = true; },
        pollMs: overrides.pollMs === undefined ? 1000 : overrides.pollMs,
        onlineDebounceMs: overrides.onlineDebounceMs === undefined ? 2000 : overrides.onlineDebounceMs,
        offlineDebounceMs: overrides.offlineDebounceMs === undefined ? 10000 : overrides.offlineDebounceMs,
        notificationTimeoutMs: overrides.notificationTimeoutMs === undefined ? 15000 : overrides.notificationTimeoutMs,
        notificationRetryMs: overrides.notificationRetryMs === undefined ? 15000 : overrides.notificationRetryMs,
        updaterCheckRetryMs: overrides.updaterCheckRetryMs === undefined ? 30000 : overrides.updaterCheckRetryMs,
        wakeGapMs: overrides.wakeGapMs === undefined ? 30000 : overrides.wakeGapMs,
        pendingRebootPollMs: overrides.pendingRebootPollMs === undefined ? 0 : overrides.pendingRebootPollMs,
        readDeployPending: overrides.readDeployPending || (() => ({ ok: true, entries: [] }))
    };
    const mod = testModule.create(env);
    const t = {
        env, mod, logs, notifications, statusRequests, updaterRequests, checkRequests, intervals, handlers,
        dir, taskFile: path.join(dir, 'task-state.json'),
        mono: () => monoNow,
        time: () => wallNow,
        boottime: () => boottimeNow,
        setMono(value) { monoNow = value; },
        setWall(value) { wallNow = value; },
        setBoottime(value) { boottimeNow = value; },
        advance(ms) { wallNow += ms; monoNow += ms; boottimeNow += ms; },
        suspend(ms) { wallNow += ms; boottimeNow += ms; },
        async step(ms) {
            const advance = ms === undefined ? env.pollMs : ms;
            wallNow += advance;
            monoNow += advance;
            boottimeNow += advance;
            return mod.wakeTick();
        },
        async steps(count, ms) {
            for (let i = 0; i < count; i++) await this.step(ms);
        },
        async trigger(reason) { return mod.trigger(reason || 'startup'); },
        updateRegistration(next) {
            proofSettings = Object.assign({}, proofSettings, next || {});
            proofToken = proofToken === 'a'.repeat(64) ? 'b'.repeat(64) : 'a'.repeat(64);
            return mod.register({ directory: '/tmp/app', token: proofToken });
        },
        async start() {
            mod.start();
            await flush();
        },
        writeStatus(state, link, extra) {
            writeJson(statusFile, Object.assign({ state, wifi: { link, ssid: 'SecretNet', networks: [{ ssid: 'SecretNet' }] } }, extra || {}));
        },
        writeLease(extra) {
            writeJson(leaseFile, Object.assign({}, leaseDefaults, extra || {}));
        },
        writeOnline(extra) {
            this.writeStatus('online', 'online');
            this.writeLease(extra);
        },
        removeLease() { try { fs.unlinkSync(leaseFile); } catch (_) {} },
        removeStatus() { try { fs.unlinkSync(statusFile); } catch (_) {} },
        async rendererUp() {
            if (rendererServer) return;
            try { fs.unlinkSync(rendererSocket); } catch (_) {}
            rendererServer = net.createServer();
            await new Promise((resolve, reject) => {
                rendererServer.once('error', reject);
                rendererServer.listen(rendererSocket, resolve);
            });
        },
        async stop() {
            try { mod.close(); } catch (_) {}
            if (rendererServer) {
                await new Promise(resolve => rendererServer.close(resolve));
                rendererServer = null;
            }
            try { fs.unlinkSync(rendererSocket); } catch (_) {}
        },
        async cleanup() {
            await this.stop();
            removeDir(dir);
        }
    };
    return t;
}

(async () => {
    assert.equal(testModule.countAvailableUpdates(updaterState({ components: null })), null);
    assert.equal(testModule.countAvailableUpdates(updaterState({
        components: [
            component('a'),
            component('b', { status: 'available', installed: null }),
            component('c', { compat: 'no' }),
            component('d', { blocked: 'held by another source' }),
            component('e', { nextStart: 'install' }),
            component('f', { status: 'installed' }),
            component('g', { status: 'newer' }),
            component('h', { installed: '' }),
            component('i', { compat: 'unknown' })
        ]
    })), 2);
    assert.equal(testModule.formatUpdateMessage(4), '4 updates are available.');
    assert.deepEqual(testModule.SUPPORTED_LANGUAGES.slice().sort(), Object.keys(EXPECTED_UPDATE_TEXTS).sort());
    for (const code of testModule.SUPPORTED_LANGUAGES) {
        for (const countText of Object.keys(EXPECTED_UPDATE_TEXTS[code])) {
            const count = Number(countText);
            const expected = EXPECTED_UPDATE_TEXTS[code][countText];
            const actual = testModule.formatUpdateMessage(count, code);
            assert.equal(actual, expected, code + ' count=' + count);
            assert.ok(Array.from(actual).length > 0 && Array.from(actual).length <= 90,
                code + ' text length out of range');
        }
    }
    const aliases = [
        ['en', ['en-US', 'EN', 'en_GB']],
        ['de', ['de-DE', 'DE']],
        ['es', ['es-ES', 'es-US']],
        ['fr', ['fr-FR', 'fr-CA']],
        ['pl', ['pl-PL']],
        ['sk', ['sk-SK', 'SK']],
        ['cs', ['cs-CZ']],
        ['zh-CN', ['zh_CN', 'zh', 'zh-Hans']],
        ['nb', ['nb-NO', 'no']],
        ['pt', ['pt-PT', 'pt-BR']],
        ['ru', ['ru-RU']],
        ['uk', ['uk-UA']]
    ];
    for (const [canonical, list] of aliases) {
        for (const alias of list) {
            assert.equal(testModule.canonicalLanguage(alias), canonical, 'alias ' + alias);
            assert.equal(testModule.formatUpdateMessage(1, alias), EXPECTED_UPDATE_TEXTS[canonical][1],
                'alias text ' + alias);
        }
    }
    assert.equal(testModule.canonicalLanguage(undefined), 'en');
    assert.equal(testModule.canonicalLanguage(''), 'en');
    assert.equal(testModule.canonicalLanguage('xx-YY'), 'en');
    assert.equal(testModule.formatUpdateMessage(3, 'xx'), '3 updates are available.');
    assert.equal(testModule.formatUpdateMessage(1, undefined), '1 update is available.');

    // Localized notification text for every supported language, all plural forms,
    // unknown/unavailable language fallback, and runtime language updates.
    {
        for (const code of testModule.SUPPORTED_LANGUAGES) {
            for (const count of [1, 2]) {
                const t = makeEnv({ settings: { language: code } });
                await t.rendererUp();
                const components = [];
                for (let i = 0; i < count; i++) components.push(component('update_' + i));
                t.handlers.updater = () => updaterState({ components });
                t.writeOnline();
                await t.trigger('startup');
                await t.step(1000);
                await t.step(1000);
                assert.equal(t.notifications.length, 2, 'language=' + code + ' count=' + count);
                assert.deepEqual(t.notifications.map(x => x.target), ['kombi', 'hud']);
                for (const n of t.notifications)
                    assert.equal(n.segments[0].text, EXPECTED_UPDATE_TEXTS[code][count],
                        'language=' + code + ' count=' + count);
                await t.cleanup();
            }
        }
        const unknown = makeEnv({ settings: { language: 'xx' } });
        await unknown.rendererUp();
        unknown.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        unknown.writeOnline();
        await unknown.trigger('startup');
        await unknown.step(1000);
        await unknown.step(1000);
        assert.equal(unknown.notifications[0].segments[0].text, '2 updates are available.');
        await unknown.cleanup();

        const missing = makeEnv({ settings: { language: undefined } });
        await missing.rendererUp();
        missing.handlers.updater = () => updaterState({ components: [component('a')] });
        missing.writeOnline();
        await missing.trigger('startup');
        await missing.step(1000);
        await missing.step(1000);
        assert.equal(missing.notifications[0].segments[0].text, '1 update is available.');
        await missing.cleanup();
    }

    // 1. Uplink detection stays active, connection notification is gone.
    //    Fresh MGU Store catalog result counts only real installed-component updates,
    //    excludes available/blocked/incompatible/start-pending rows, and notifies KOMBI + HUD.
    {
        const t = makeEnv();
        await t.rendererUp();
        t.handlers.updater = () => updaterState({
            components: [
                component('real_update'),
                component('revision_update', { installed: '1.0.0', version: '1.0.0' }),
                component('unknown_compat', { compat: 'unknown' }),
                component('incompatible', { compat: 'no' }),
                component('blocked', { blocked: 'held by another source' }),
                component('next_start', { nextStart: 'install' }),
                component('available_only', { status: 'available', installed: null }),
                component('installed_only', { status: 'installed', installed: '2.0.0' }),
                component('newer_only', { status: 'newer', installed: '3.0.0' }),
                component('pending_app_no_nextstart', { pendingReboot: true, kind: 'app', nextStart: undefined })
            ]
        });
        await t.start();
        assert.equal(t.intervals.length, 1);
        assert.ok(t.logs.some(x => /wake trigger reason=startup/.test(x)));
        assert.ok(t.logs.some(x => /uplink status unavailable/.test(x)));
        assert.ok(t.logs.some(x => /lease offline/.test(x)));

        t.writeStatus('searching', 'scanning');
        await t.step();
        assert.ok(t.logs.some(x => /uplink state=searching wifi\.link=scanning/.test(x)));
        t.writeStatus('error', 'failed');
        await t.step();
        assert.ok(t.logs.some(x => /uplink state=error wifi\.link=failed/.test(x)));
        t.writeStatus('connecting', 'connecting');
        await t.step();
        assert.ok(t.logs.some(x => /uplink state=connecting wifi\.link=connecting/.test(x)));
        t.writeStatus('online', 'connected');
        await t.step();
        assert.equal(t.notifications.length, 0, 'status online without lease is not online');
        assert.equal(t.updaterRequests.length, 0);
        t.writeLease();
        await t.step();
        assert.ok(t.logs.some(x => /lease online interface=wlan0/.test(x)));
        assert.equal(t.notifications.length, 0, 'online debounce keeps waiting');
        assert.equal(t.updaterRequests.length, 0);
        await t.step();
        assert.equal(t.notifications.length, 0);
        assert.equal(t.updaterRequests.length, 0);
        await t.step();
        assert.ok(t.logs.some(x => /uplink online confirmed/.test(x)));
        assert.equal(t.updaterRequests.length, 1);
        assert.equal(t.notifications.length, 2);
        assert.deepEqual(t.notifications.map(x => x.target), ['kombi', 'hud']);
        for (const n of t.notifications) {
            assert.equal(n.op, 'showText');
            assert.equal(n.app, 'app-update-manager');
            assert.equal(n.durationMs, 3000);
            assert.equal(n.ttlMs, 15000);
            assert.equal(n.segments[0].text, 'Sú dostupné 4 aktualizácie.');
            assert.equal(n.segments[0].blinkMs, 0);
            assert.ok(/^msn-upd-[a-f0-9]{24}$/.test(n.id));
        }
        assert.notEqual(t.notifications[0].id, t.notifications[1].id);
        assert.ok(t.logs.some(x => /store catalog ready updates=4 checkedAt=1560000/.test(x)));
        assert.ok(t.logs.some(x => /update notification started cycle=.* updates=4/.test(x)));
        assert.ok(t.logs.some(x => /notification target=kombi status=queued/.test(x)));
        assert.ok(t.logs.some(x => /update notification complete .* targets=kombi,hud/.test(x)));
        assert.ok(!t.logs.some(x => /update notification started .*updates=9/.test(x)));
        const joined = t.logs.join('\n');
        assert.ok(!/SecretNet|secret|ssid|psk|password|networks/i.test(joined), 'sensitive fields leaked');
        const savedRaw = fs.readFileSync(t.env.stateFile, 'utf8');
        const saved = JSON.parse(savedRaw);
        assert.equal(saved.version, 3);
        assert.equal(saved.bootId, 'test-boot-1');
        assert.equal(saved.checkedAt, FRESH_CHECKED_AT);
        assert.equal(saved.updateCount, 4);
        assert.equal(saved.status, 'notified');
        assert.deepEqual(saved.sentTargets, ['kombi', 'hud']);
        assert.ok(!/SecretNet|secret|ssid|psk/i.test(savedRaw));
        assert.equal(fs.statSync(t.env.stateFile).mode & 0o777, 0o600);
        await t.steps(3, 1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 1, 'handled boot must stop querying the updater');
        await t.cleanup();
    }

    // 2. Zero updates: no notification, state records the boot as handled,
    //    and later catalog reloads during the same boot do not notify.
    {
        const t = makeEnv();
        await t.rendererUp();
        t.handlers.updater = () => updaterState({
            components: [
                component('available_only', { status: 'available', installed: null }),
                component('blocked_update', { blocked: 'blocked' }),
                component('incompatible_update', { compat: 'no' })
            ]
        });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.ok(t.logs.some(x => /store catalog ready updates=0/.test(x)));
        assert.ok(t.logs.some(x => /no updates available; notification skipped/.test(x)));
        assert.equal(t.notifications.length, 0);
        assert.equal(t.updaterRequests.length, 1);
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'none');
        assert.equal(saved.updateCount, 0);
        assert.deepEqual(saved.sentTargets, []);
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'new', checkedAt: FRESH_CHECKED_AT + 5000, checking: false, error: null },
            components: [component('later_update')]
        });
        await t.steps(3, 1000);
        assert.equal(t.notifications.length, 0);
        assert.equal(t.updaterRequests.length, 1);
        await t.cleanup();
    }

    // 3. Delayed catalog check and successful evaluation;
    //    checking/stale/error states wait, repeated catalog reloads and short outage do not duplicate.
    {
        const t = makeEnv();
        await t.rendererUp();
        const sequence = [
            updaterState({ catalog: { commit: null, checkedAt: 0, checking: false, error: null }, components: [] }),
            updaterState({ catalog: { commit: 'old', checkedAt: OLD_CHECKED_AT, checking: false, error: null }, components: [] }),
            updaterState({ catalog: { commit: 'err', checkedAt: FRESH_CHECKED_AT, checking: false, error: 'source failed' }, components: [] }),
            updaterState({ catalog: { commit: 'checking', checkedAt: OLD_CHECKED_AT, checking: true, error: null }, components: [] }),
            updaterState({ components: [component('a'), component('b'), component('c')] })
        ];
        t.handlers.updater = () => sequence.shift() || updaterState({ components: [component('later')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000); // online confirmed, query 1 unchecked
        assert.ok(t.logs.some(x => /store catalog waiting reason=catalog not checked/.test(x)));
        assert.equal(t.notifications.length, 0);
        await t.step(1000); // query 2 stale
        assert.ok(t.logs.some(x => /store catalog waiting reason=catalog predates boot/.test(x)));
        await t.step(1000); // query 3 error
        assert.ok(t.logs.some(x => /store catalog waiting reason=catalog check error/.test(x)));
        await t.step(1000); // query 4 checking
        assert.ok(t.logs.some(x => /store catalog waiting reason=check in progress/.test(x)));
        assert.equal(t.notifications.length, 0);
        await t.step(1000); // query 5 ready -> notify
        assert.equal(t.updaterRequests.length, 5);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[0].segments[0].text, 'Sú dostupné 3 aktualizácie.');
        assert.ok(t.logs.some(x => /update notification complete/.test(x)));
        // repeated catalog reloads in the same boot
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'reload', checkedAt: FRESH_CHECKED_AT + 10000, checking: false, error: null },
            components: [component('a'), component('b'), component('c'), component('d')]
        });
        await t.steps(3, 1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 5);
        // short Wi-Fi outage and reconnect in the same boot
        t.removeLease();
        t.writeStatus('searching', 'scanning');
        await t.steps(2, 1000);
        t.writeOnline({ updated: 't2' });
        await t.steps(3, 1000);
        assert.ok(t.logs.some(x => /offline debounced after/.test(x)));
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 5);
        await t.cleanup();
    }

    // 3b. Updater socket unavailable / malformed state: retries without crash or spam.
    {
        const t = makeEnv();
        await t.rendererUp();
        let call = 0;
        t.handlers.updater = () => {
            call++;
            if (call <= 2) throw Error('ENOENT updater socket');
            if (call === 3) return { type: 'state', online: true, catalog: { checkedAt: FRESH_CHECKED_AT, checking: false, error: null }, components: null };
            if (call === 4) return { type: 'state', online: false, catalog: { checkedAt: FRESH_CHECKED_AT, checking: false, error: null }, components: [] };
            return updaterState({ components: [component('a')] });
        };
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000); // query 1 error
        assert.ok(t.logs.some(x => /store updater unavailable/.test(x)));
        await t.step(1000); // query 2 same error -> dedup log
        assert.equal(t.logs.filter(x => /store updater unavailable/.test(x)).length, 1);
        await t.step(1000); // query 3 malformed components
        assert.ok(t.logs.some(x => /store catalog waiting reason=components unavailable/.test(x)));
        await t.step(1000); // query 4 updater offline
        assert.ok(t.logs.some(x => /store catalog waiting reason=updater offline/.test(x)));
        assert.equal(t.notifications.length, 0);
        await t.step(1000); // query 5 ready -> notify once
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[0].segments[0].text, 'Je dostupná 1 aktualizácia.');
        await t.cleanup();
    }

    // 4. Wi-Fi outage before the catalog check: waits for reconnection and fresh online state.
    //    Long outage after handling does not re-query or duplicate.
    {
        const t = makeEnv({ onlineDebounceMs: 1000, offlineDebounceMs: 5000 });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        t.writeOnline();
        await t.trigger('startup');
        t.removeLease();
        t.writeStatus('searching', 'scanning');
        await t.step(1000); // offline window starts, still not confirmed
        assert.equal(t.updaterRequests.length, 0, 'updater must not be queried while offline');
        t.writeOnline({ updated: 't2' });
        await t.step(1000);
        assert.ok(t.logs.some(x => /offline debounced after/.test(x)));
        assert.equal(t.notifications.length, 0);
        await t.step(1000); // stable online -> updater -> notify
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[0].segments[0].text, 'Sú dostupné 2 aktualizácie.');
        assert.equal(t.updaterRequests.length, 1);
        t.removeLease();
        t.writeStatus('searching', 'scanning');
        await t.step(1000);
        await t.steps(5, 1000);
        assert.ok(t.logs.some(x => /uplink offline confirmed/.test(x)));
        t.writeOnline({ updated: 't3' });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 1);
        await t.cleanup();
    }

    // 4b. Catalog check finishing while internet is confirmed offline does not notify until online returns.
    {
        const t = makeEnv({ onlineDebounceMs: 1000, offlineDebounceMs: 2000 });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        assert.equal(t.updaterRequests.length, 1);
        assert.equal(t.notifications.length, 2);
        // fresh connection with no internet at first, then online
        const t2 = makeEnv({ onlineDebounceMs: 1000, offlineDebounceMs: 2000 });
        await t2.rendererUp();
        t2.handlers.updater = () => updaterState({ components: [component('a')] });
        t2.writeStatus('searching', 'scanning');
        await t2.trigger('startup');
        await t2.steps(3, 1000);
        assert.ok(t2.logs.some(x => /uplink offline confirmed/.test(x)) || !t2.logs.some(x => /uplink online confirmed/.test(x)));
        assert.equal(t2.updaterRequests.length, 0);
        t2.writeOnline();
        await t2.step(1000);
        assert.equal(t2.updaterRequests.length, 0, 'online debounce still pending');
        await t2.step(1000);
        assert.equal(t2.updaterRequests.length, 1);
        assert.equal(t2.notifications.length, 2);
        await t.cleanup();
        await t2.cleanup();
    }

    // 5. Background Tool restart in the same MGU boot:
    //    completed notification is not repeated; partial progress resumes only unsent targets.
    {
        const t1 = makeEnv();
        await t1.rendererUp();
        t1.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        t1.writeOnline();
        await t1.trigger('startup');
        await t1.step(1000);
        await t1.step(1000);
        assert.equal(t1.notifications.length, 2);
        const dir = t1.env.dir;
        await t1.stop();

        const t2 = makeEnv({ dir });
        await t2.rendererUp();
        t2.handlers.updater = () => { throw Error('must not query updater after handled boot'); };
        await t2.trigger('startup');
        await t2.steps(2, 1000);
        assert.ok(t2.logs.some(x => /update notification already handled for boot status=notified/.test(x)));
        assert.equal(t2.notifications.length, 0);
        assert.equal(t2.updaterRequests.length, 0);
        await t2.cleanup();
    }
    {
        const t1 = makeEnv();
        await t1.rendererUp();
        t1.handlers.updater = () => updaterState({ components: [component('a'), component('b'), component('c')] });
        t1.handlers.notify = payload => {
            if (payload.target === 'hud') throw Error('hud down');
            return { ok: true, status: 'queued' };
        };
        t1.writeOnline();
        await t1.trigger('startup');
        await t1.step(1000);
        await t1.step(1000);
        assert.equal(t1.notifications.length, 2);
        const saved = JSON.parse(fs.readFileSync(t1.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'pending');
        assert.deepEqual(saved.sentTargets, ['kombi']);
        const dir = t1.env.dir;
        await t1.stop();

        const t2 = makeEnv({ dir });
        await t2.rendererUp();
        t2.handlers.updater = () => { throw Error('must not query updater after restart resume'); };
        await t2.trigger('startup');
        assert.equal(t2.updaterRequests.length, 0);
        assert.equal(t2.notifications.length, 1);
        assert.equal(t2.notifications[0].target, 'hud');
        assert.equal(t2.notifications[0].segments[0].text, 'Sú dostupné 3 aktualizácie.');
        assert.ok(t2.logs.some(x => /update notification resuming cycle=.* sent=kombi remaining=hud/.test(x)));
        const after = JSON.parse(fs.readFileSync(t2.env.stateFile, 'utf8'));
        assert.equal(after.status, 'notified');
        assert.deepEqual(after.sentTargets, ['kombi', 'hud']);
        await t2.cleanup();
    }

    // 6. New MGU boot evaluates and notifies again; old version 1 state is ignored safely.
    {
        const t1 = makeEnv();
        await t1.rendererUp();
        t1.handlers.updater = () => updaterState({ components: [component('a')] });
        t1.writeOnline();
        await t1.trigger('startup');
        await t1.step(1000);
        await t1.step(1000);
        assert.equal(t1.notifications.length, 2);
        const dir = t1.env.dir;
        await t1.stop();

        const t2 = makeEnv({ dir, bootId: 'test-boot-2', bootTimeMs: 2000000, wallNow: 2100000 });
        await t2.rendererUp();
        t2.handlers.updater = () => updaterState({
            catalog: { commit: 'new', checkedAt: 2060000, checking: false, error: null },
            components: [component('a'), component('b')]
        });
        t2.writeOnline();
        await t2.trigger('startup');
        await t2.step(1000);
        await t2.step(1000);
        assert.equal(t2.updaterRequests.length, 1);
        assert.equal(t2.notifications.length, 2);
        assert.equal(t2.notifications[0].segments[0].text, 'Sú dostupné 2 aktualizácie.');
        const saved = JSON.parse(fs.readFileSync(t2.env.stateFile, 'utf8'));
        assert.equal(saved.bootId, 'test-boot-2');
        assert.equal(saved.updateCount, 2);
        assert.equal(saved.status, 'notified');
        await t2.cleanup();
    }
    {
        const t = makeEnv();
        await t.rendererUp();
        writeJson(t.env.stateFile, {
            version: 1, bootId: 'test-boot-1', leaseHash: 'a'.repeat(64),
            sentTargets: ['kombi', 'hud'], savedAt: 2000000
        });
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.version, 3);
        assert.equal(saved.status, 'notified');
        await t.cleanup();
    }

    // 6b. Language change between MGU boots changes the notification text.
    {
        const t1 = makeEnv({ settings: { language: 'sk' } });
        await t1.rendererUp();
        t1.handlers.updater = () => updaterState({ components: [component('a')] });
        t1.writeOnline();
        await t1.trigger('startup');
        await t1.step(1000);
        await t1.step(1000);
        assert.equal(t1.notifications[0].segments[0].text, 'Je dostupná 1 aktualizácia.');
        const dir = t1.env.dir;
        await t1.stop();

        const t2 = makeEnv({
            dir, bootId: 'test-boot-2', bootTimeMs: 2000000, wallNow: 2100000,
            settings: { language: 'en' }
        });
        await t2.rendererUp();
        t2.handlers.updater = () => updaterState({
            catalog: { commit: 'new', checkedAt: 2060000, checking: false, error: null },
            components: [component('a'), component('b')]
        });
        t2.writeOnline();
        await t2.trigger('startup');
        await t2.step(1000);
        await t2.step(1000);
        assert.equal(t2.notifications.length, 2);
        assert.equal(t2.notifications[0].segments[0].text, '2 updates are available.');
        assert.equal(JSON.parse(fs.readFileSync(t2.env.stateFile, 'utf8')).bootId, 'test-boot-2');
        await t2.stop();

        const t3 = makeEnv({
            dir, bootId: 'test-boot-3', bootTimeMs: 2500000, wallNow: 2600000,
            settings: { language: 'sk' }
        });
        await t3.rendererUp();
        t3.handlers.updater = () => updaterState({
            catalog: { commit: 'newer', checkedAt: 2560000, checking: false, error: null },
            components: [component('a'), component('b'), component('c')]
        });
        t3.writeOnline();
        await t3.trigger('startup');
        await t3.step(1000);
        await t3.step(1000);
        assert.equal(t3.notifications.length, 2);
        assert.equal(t3.notifications[0].segments[0].text, 'Sú dostupné 3 aktualizácie.');
        assert.equal(JSON.parse(fs.readFileSync(t3.env.stateFile, 'utf8')).bootId, 'test-boot-3');
        await t3.cleanup();
    }

    // 6c. App language handoff updates while Background Tool is running:
    //     auto-mode car language change and manual app language selection are
    //     both picked up without a Background Tool restart or stale language.
    {
        const t = makeEnv({ settings: { language: 'sk' } });
        await t.rendererUp();
        const queue = [
            updaterState({ catalog: { commit: 'old', checkedAt: OLD_CHECKED_AT, checking: true, error: null }, components: [] }),
            updaterState({ components: [component('a')] })
        ];
        t.handlers.updater = () => queue.shift();
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000); // online confirmed, catalog check in progress
        assert.equal(t.notifications.length, 0);
        assert.equal(t.updaterRequests.length, 1);
        const autoUpdate = t.updateRegistration({ language: 'de' }); // car/auto language change -> app handoff
        assert.equal(autoUpdate.ok, true);
        await t.step(1000); // fresh catalog -> uses updated handoff language
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[0].segments[0].text, EXPECTED_UPDATE_TEXTS.de[1]);
        await t.cleanup();
    }
    {
        const t = makeEnv({ settings: { language: 'sk' } });
        await t.rendererUp();
        const queue = [
            updaterState({ catalog: { commit: 'old', checkedAt: OLD_CHECKED_AT, checking: true, error: null }, components: [] }),
            updaterState({ components: [component('a'), component('b')] })
        ];
        t.handlers.updater = () => queue.shift();
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        const manualUpdate = t.updateRegistration({ language: 'fr' }); // manual app language selection
        assert.equal(manualUpdate.ok, true);
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[0].segments[0].text, EXPECTED_UPDATE_TEXTS.fr[2]);
        await t.cleanup();
    }

    // 7. Notification readiness checks and bounded retries are preserved.
    {
        const t = makeEnv({ notificationTimeoutMs: 5000 });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        t.handlers.status = () => { throw Error('ENOENT notification socket'); };
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /notification not ready .*reason=notification socket unavailable/.test(x)));
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.equal(t.logs.filter(x => /notification not ready .*notification socket unavailable/.test(x)).length, 1);
        t.handlers.status = null;
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.ok(t.logs.some(x => /update notification complete/.test(x)));
        await t.cleanup();
    }
    {
        const t = makeEnv({ notificationTimeoutMs: 6000 });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.handlers.status = () => ({ ok: true, rendererCheck: { ok: true }, hudSupported: false });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 1, 'unavailable HUD must not block KOMBI');
        assert.equal(t.notifications[0].target, 'kombi');
        assert.ok(t.logs.some(x => /notification not ready .*reason=HUD renderer unavailable/.test(x)));
        assert.deepEqual(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).sentTargets, ['kombi']);
        t.handlers.status = () => ({ ok: true, rendererCheck: { ok: true }, hudSupported: true });
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.notifications[1].target, 'hud');
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'notified');
        await t.cleanup();
    }
    {
        const t = makeEnv({ notificationTimeoutMs: 3000, notificationRetryMs: 2000 });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.handlers.status = () => { throw Error('down'); };
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        await t.steps(3, 1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /notification attempt failed cycle=.*reason=timeout/.test(x)));
        let saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'pending');
        assert.deepEqual(saved.sentTargets, []);
        assert.equal(t.updaterRequests.length, 1);
        t.handlers.status = null;
        await t.step(1000);
        assert.equal(t.notifications.length, 0, 'retry waits for its backoff window');
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.ok(t.logs.some(x => /notification retry started cycle=/.test(x)));
        saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'notified');
        await t.cleanup();
    }

    // 8. Send failure / non-queued reply is never marked sent; a later retry window can succeed.
    {
        const t = makeEnv({ notificationTimeoutMs: 3000, notificationRetryMs: 2000, settings: { targets: ['kombi'] } });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        t.handlers.notify = () => ({ ok: true, status: 'weird' });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 1);
        assert.ok(!t.logs.some(x => /update notification complete/.test(x)));
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'pending');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 3);
        assert.equal(t.logs.filter(x => /notification target=kombi failed/.test(x)).length, 1);
        await t.step(1000);
        assert.ok(t.logs.some(x => /notification attempt failed cycle=.*reason=timeout/.test(x)));
        assert.ok(!t.logs.some(x => /update notification complete/.test(x)));
        let saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'pending');
        assert.deepEqual(saved.sentTargets, []);
        await t.step(1000);
        assert.equal(t.notifications.length, 3, 'retry waits for its backoff window');
        t.handlers.notify = null;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        assert.ok(t.logs.some(x => /update notification complete/.test(x)));
        saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'notified');
        assert.deepEqual(saved.sentTargets, ['kombi']);
        await t.cleanup();
    }

    // 9. Settings gating remains; legacy notificationFlashes handoffs are
    //    still accepted and their duration is used with blinkMs forced to 0.
    {
        const t = makeEnv({ settings: { backgroundUpdates: false } });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /backgroundUpdates=false; check skipped/.test(x)));
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.status, 'pending');
        assert.equal(saved.sentTargets.length, 0);
        await t.cleanup();
    }
    {
        const t = makeEnv({ settings: { notifyUpdates: false, targets: [] } });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /notification skipped reason=notifyUpdates=false/.test(x)));
        await t.cleanup();
    }
    {
        const t = makeEnv({ noRegistration: true });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /registration missing; notification skipped/.test(x)));
        await t.cleanup();
    }
    {
        const t = makeEnv({ rawRegistration: '{"version":1,"settings":' });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /registration missing; notification skipped/.test(x)));
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'pending');
        await t.cleanup();
    }
    {
        const t = makeEnv({ settings: {
            targets: ['kombi', 'hud'], notifyHud: true, hudAvailable: true,
            notificationDuration: undefined, notificationFlashes: 5,
            timing: { blinkMs: 500, durationMs: 4500 }
        } });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a'), component('b'), component('c')] });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        for (const n of t.notifications) {
            assert.equal(n.durationMs, 4500);
            assert.equal(n.ttlMs, 15000);
            assert.equal(n.segments[0].blinkMs, 0);
            assert.equal(n.segments[0].text, 'Sú dostupné 3 aktualizácie.');
        }
        await t.cleanup();
    }

    // 9b. Duration handoff update while Background Tool is running: the next
    //     notification uses the new timing.durationMs for KOMBI and HUD with
    //     blinkMs 0 and no manual configuration or event-loop/restart.
    {
        const t = makeEnv({ settings: { language: 'sk' } }); // 0.1.18 handoff, 3 s
        await t.rendererUp();
        const queue = [
            updaterState({ catalog: { commit: 'old', checkedAt: OLD_CHECKED_AT, checking: true, error: null }, components: [] }),
            updaterState({ components: [component('a')] })
        ];
        t.handlers.updater = () => queue.shift();
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000); // online confirmed, catalog check in progress
        assert.equal(t.notifications.length, 0);
        const updated = t.updateRegistration({
            notificationDuration: 4,
            timing: { blinkMs: 0, durationMs: 4000 }
        });
        assert.equal(updated.ok, true);
        await t.step(1000); // fresh catalog uses the updated duration
        assert.equal(t.notifications.length, 2);
        assert.deepEqual(t.notifications.map(item => item.target).sort(), ['hud', 'kombi']);
        for (const n of t.notifications) {
            assert.equal(n.durationMs, 4000);
            assert.equal(n.ttlMs, 15000);
            assert.equal(n.segments[0].blinkMs, 0);
            assert.equal(n.segments[0].text, 'Je dostupná 1 aktualizácia.');
        }
        await t.cleanup();
    }

    // 10. Real resume detection (CLOCK_BOOTTIME vs monotonic): starts a new wake
    //     cycle, rejects the pre-wake catalog and requests a new check once.
    {
        const t = makeWakeEnv();
        const updater = await initNotifiedWakeEnv(t, 1, 4001000);
        let saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.version, 3);
        assert.equal(saved.wake, false);
        assert.equal(saved.status, 'notified');
        const firstCycleId = saved.cycleId;
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 1);

        t.suspend(120000);
        await t.step(1000);
        assert.ok(t.logs.some(x => /wake detected reason=resume source=boottime sleepGapMs=120000/.test(x)));
        assert.ok(t.logs.some(x => /wake cycle started cycle=.* mode=wake/.test(x)));
        assert.ok(t.logs.some(x => /uplink lease predates wake/.test(x)));
        assert.equal(t.notifications.length, 2, 'wake detection alone must not notify');
        assert.equal(t.checkRequests.length, 0);
        saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'pending');
        assert.notEqual(saved.cycleId, firstCycleId);

        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, 1);
        await t.step(1000);
        assert.ok(t.logs.some(x => /store catalog waiting reason=catalog predates wake/.test(x)));
        assert.ok(t.logs.some(x => /store catalog check requested/.test(x)));
        assert.equal(t.checkRequests.length, 1);
        assert.equal(t.notifications.length, 2, 'old catalog must not be used after wake');
        assert.equal(t.updaterRequests.length, 2);

        updater.checkedAt = t.time() + 1000;
        updater.count = 2;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        assert.equal(t.notifications[2].segments[0].text, 'Sú dostupné 2 aktualizácie.');
        assert.equal(t.notifications[3].segments[0].text, 'Sú dostupné 2 aktualizácie.');
        assert.ok(t.logs.some(x => /wake cycle finished .* result=notified/.test(x)));
        saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'notified');
        assert.equal(saved.updateCount, 2);
        assert.equal(saved.checkedAt, updater.checkedAt);
        assert.deepEqual(saved.sentTargets, ['kombi', 'hud']);
        assert.notEqual(saved.cycleId, firstCycleId);
        await t.steps(3, 1000);
        assert.equal(t.notifications.length, 4);
        assert.equal(t.updaterRequests.length, 3);
        await t.cleanup();
    }

    // 10b. Multiple wake cycles: each gets a fresh catalog and one notification per target;
    //      repeated ticks do not duplicate.
    {
        const t = makeWakeEnv();
        const updater = await initNotifiedWakeEnv(t, 1, 4001000);
        const cycleIds = [JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).cycleId];
        assert.equal(t.notifications.length, 2);

        t.suspend(90000);
        await t.step(1000);
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.checkRequests.length, 1);
        assert.equal(t.notifications.length, 2);
        updater.checkedAt = t.time() + 1000;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        let saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        cycleIds.push(saved.cycleId);
        assert.equal(saved.status, 'notified');
        assert.equal(saved.wake, true);
        await t.steps(2, 1000);
        assert.equal(t.notifications.length, 4);
        const updaterAfterFirstWake = t.updaterRequests.length;
        const checksAfterFirstWake = t.checkRequests.length;
        await t.steps(2, 1000);
        assert.equal(t.notifications.length, 4);
        assert.equal(t.updaterRequests.length, updaterAfterFirstWake);
        assert.equal(t.checkRequests.length, checksAfterFirstWake);

        t.suspend(60000);
        await t.step(1000);
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.checkRequests.length, checksAfterFirstWake + 1);
        assert.equal(t.notifications.length, 4);
        updater.checkedAt = t.time() + 1000;
        updater.count = 3;
        await t.step(1000);
        assert.equal(t.notifications.length, 6);
        saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'notified');
        assert.equal(saved.updateCount, 3);
        assert.notEqual(saved.cycleId, cycleIds[0]);
        assert.notEqual(saved.cycleId, cycleIds[1]);
        await t.cleanup();
    }

    // 10c. Service restart in the same wake cycle does not duplicate; a new MGU boot does.
    {
        const t = makeWakeEnv();
        const updater = await initNotifiedWakeEnv(t, 1, 4001000);
        t.suspend(120000);
        await t.step(1000);
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        updater.checkedAt = t.time() + 1000;
        updater.count = 2;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'notified');
        const dir = t.env.dir;
        const wall = t.time();
        const mono = t.mono();
        const boottime = t.boottime();
        await t.stop();

        const t2 = makeWakeEnv({ dir, wallNow: wall, monoNow: mono, boottimeNow: boottime });
        t2.handlers.updater = () => { throw Error('must not query updater for handled wake cycle'); };
        t2.handlers.check = () => { throw Error('must not request check for handled wake cycle'); };
        await t2.trigger('startup');
        await t2.steps(2, 1000);
        assert.ok(t2.logs.some(x => /wake cycle already handled cycle=.* status=notified/.test(x)));
        assert.equal(t2.notifications.length, 0);
        assert.equal(t2.updaterRequests.length, 0);
        assert.equal(t2.checkRequests.length, 0);
        assert.equal(JSON.parse(fs.readFileSync(t2.env.stateFile, 'utf8')).cycleId, saved.cycleId);
        await t2.stop();

        const newWall = wall + 100000;
        const t3 = makeWakeEnv({
            dir, bootId: 'test-boot-2', wallNow: newWall,
            monoNow: mono + 1000, boottimeNow: boottime + 101000
        });
        await t3.rendererUp();
        t3.handlers.updater = () => updaterState({
            catalog: { commit: 'boot2', checkedAt: newWall + 1000, checking: false, error: null },
            components: [component('fresh')]
        });
        t3.writeOnline({ updated: iso(t3.time()) });
        await t3.trigger('startup');
        await t3.step(1000);
        assert.equal(t3.notifications.length, 2);
        const boot2 = JSON.parse(fs.readFileSync(t3.env.stateFile, 'utf8'));
        assert.equal(boot2.bootId, 'test-boot-2');
        assert.equal(boot2.wake, false);
        assert.equal(boot2.status, 'notified');
        await t3.cleanup();
    }

    // 10d. False wake from a system time jump: CLOCK_BOOTTIME shows no sleep,
    //      so the wall jump is logged and ignored.
    {
        const t = makeWakeEnv();
        await initNotifiedWakeEnv(t, 1, 4001000);
        const before = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        const starts = t.logs.filter(x => /wake cycle started/.test(x)).length;
        const updaterCount = t.updaterRequests.length;
        const checkCount = t.checkRequests.length;
        t.setWall(t.time() + 120000);
        await t.step(1000);
        assert.ok(t.logs.some(x => /wake clock jump ignored source=wall/.test(x)));
        assert.ok(!t.logs.some(x => /wake detected reason=resume/.test(x)));
        assert.equal(t.logs.filter(x => /wake cycle started/.test(x)).length, starts);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.updaterRequests.length, updaterCount);
        assert.equal(t.checkRequests.length, checkCount);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).cycleId, before.cycleId);
        t.setWall(t.time() - 120000);
        await t.step(1000);
        assert.equal(t.logs.filter(x => /wake cycle started/.test(x)).length, starts);
        assert.equal(t.notifications.length, 2);
        await t.cleanup();
    }

    // 10e. Stale Uplink lease after wake blocks online confirmation and catalog work
    //      until a lease updated after the wake cycle appears.
    {
        const t = makeWakeEnv();
        const updater = await initNotifiedWakeEnv(t, 1, 4001000);
        t.suspend(120000);
        await t.step(1000);
        const updaterBefore = t.updaterRequests.length;
        t.writeOnline({ updated: iso(t.time() - 60000) });
        await t.step(1000);
        await t.step(1000);
        assert.ok(t.logs.some(x => /uplink lease predates wake/.test(x)));
        assert.equal(t.updaterRequests.length, updaterBefore);
        assert.equal(t.checkRequests.length, 0);
        assert.equal(t.notifications.length, 2);
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.checkRequests.length, 1);
        assert.equal(t.notifications.length, 2);
        updater.checkedAt = t.time() + 1000;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        await t.cleanup();
    }

    // 10f. Wake without internet waits for confirmed online, then requests a fresh catalog.
    {
        const t = makeWakeEnv();
        const updater = await initNotifiedWakeEnv(t, 1, 4001000);
        t.suspend(120000);
        await t.step(1000);
        t.removeLease();
        t.writeStatus('searching', 'scanning');
        await t.steps(3, 1000);
        assert.equal(t.updaterRequests.length, 1);
        assert.equal(t.checkRequests.length, 0);
        assert.equal(t.notifications.length, 2);
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.checkRequests.length, 1);
        assert.equal(t.notifications.length, 2);
        updater.checkedAt = t.time() + 1000;
        await t.step(1000);
        assert.equal(t.notifications.length, 4);
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'notified');
        await t.cleanup();
    }

    // 10g. Wake while a notification readiness request is in flight:
    //      the old attempt is discarded and the new wake cycle starts cleanly.
    {
        const t = makeWakeEnv();
        await t.rendererUp();
        const updater = { checkedAt: 4001000, count: 1 };
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'c', checkedAt: updater.checkedAt, checking: false, error: null },
            components: [component('u0')]
        });
        t.handlers.check = () => updaterState({ catalog: { checkedAt: updater.checkedAt, checking: true, error: null }, components: [] });
        let releaseStatus;
        t.handlers.status = () => new Promise(resolve => { releaseStatus = resolve; });
        t.writeOnline({ updated: iso(t.time()) });
        await t.trigger('startup');
        const firstStep = t.step(1000);
        await flush();
        assert.equal(typeof releaseStatus, 'function');
        t.suspend(120000);
        const wakeStep = t.step(1000);
        await wakeStep;
        releaseStatus({ ok: true, rendererCheck: { ok: true }, hudSupported: true });
        await firstStep;
        assert.equal(t.notifications.length, 0, 'old in-flight request must not notify after wake');
        t.handlers.status = null;
        t.writeOnline({ updated: iso(t.time()) });
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.checkRequests.length, 1);
        updater.checkedAt = t.time() + 1000;
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        const saved = JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8'));
        assert.equal(saved.wake, true);
        assert.equal(saved.status, 'notified');
        await t.cleanup();
    }

    // 10h. Registration delivered after catalog evaluation unblocks the pending cycle;
    //      skipped settings are also not permanently terminal in the process.
    {
        const t = makeWakeEnv({ noRegistration: true });
        await t.rendererUp();
        const updater = { checkedAt: 4001000, count: 1 };
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'c', checkedAt: updater.checkedAt, checking: false, error: null },
            components: [component('u0')]
        });
        t.handlers.check = () => updaterState({ catalog: { checkedAt: updater.checkedAt, checking: true, error: null }, components: [] });
        t.writeOnline({ updated: iso(t.time()) });
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.equal(t.logs.filter(x => /registration missing; notification skipped/.test(x)).length, 1);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'pending');
        const result = t.updateRegistration({});
        assert.equal(result.ok, true);
        await flush();
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(t.logs.filter(x => /registration missing; notification skipped/.test(x)).length, 1);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'notified');
        await t.cleanup();
    }
    {
        const t = makeWakeEnv({ settings: { backgroundUpdates: false } });
        await t.rendererUp();
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'c', checkedAt: 4001000, checking: false, error: null },
            components: [component('u0')]
        });
        t.handlers.check = () => updaterState({ catalog: { checkedAt: 4001000, checking: true, error: null }, components: [] });
        t.writeOnline({ updated: iso(t.time()) });
        await t.trigger('startup');
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'pending');
        const result = t.updateRegistration({ backgroundUpdates: true });
        assert.equal(result.ok, true);
        await flush();
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'notified');
        await t.cleanup();
    }

    // 10i. Late renderer readiness: retries and delivers both targets once ready.
    {
        const t = makeWakeEnv({ notificationTimeoutMs: 3000, notificationRetryMs: 2000 });
        const updater = { checkedAt: 4001000, count: 1 };
        t.handlers.updater = () => updaterState({
            catalog: { commit: 'c', checkedAt: updater.checkedAt, checking: false, error: null },
            components: [component('u0')]
        });
        t.handlers.check = () => updaterState({ catalog: { checkedAt: updater.checkedAt, checking: true, error: null }, components: [] });
        t.writeOnline({ updated: iso(t.time()) });
        await t.trigger('startup');
        await t.step(1000);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /notification not ready .*reason=renderer socket unavailable/.test(x)));
        await t.rendererUp();
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        assert.equal(JSON.parse(fs.readFileSync(t.env.stateFile, 'utf8')).status, 'notified');
        await t.cleanup();
    }

    {
        const t = makeEnv({ settings: { targets: ['kombi'] } });
        await t.rendererUp();
        let releaseStatus;
        t.handlers.updater = () => updaterState({ components: [component('a'), component('b')] });
        t.handlers.status = () => new Promise(resolve => { releaseStatus = resolve; });
        t.writeOnline();
        await t.trigger('startup');
        await t.step(1000);
        const pending = t.step(1000);
        await flush();
        assert.equal(typeof releaseStatus, 'function');
        const overlapping = t.mod.trigger('resume');
        releaseStatus({ ok: true, rendererCheck: { ok: true }, hudSupported: true });
        await pending;
        await overlapping;
        assert.equal(t.notifications.length, 1);
        assert.equal(t.updaterRequests.length, 1);
        await t.step(1000);
        assert.equal(t.notifications.length, 1);
        await t.cleanup();
    }

    // 11. Missing/invalid Uplink JSON files do not crash, notify or leak sensitive data.
    {
        const t = makeEnv();
        await t.rendererUp();
        t.handlers.updater = () => updaterState({ components: [component('a')] });
        fs.writeFileSync(t.env.statusFile, '{"state":"online","wifi":{"link":"online","ssid":"SecretNet"');
        fs.writeFileSync(t.env.leaseFile, '{"ip":"192.0.2.10","ssid":"SecretNet","psk":"secret"');
        await t.trigger('startup');
        await t.steps(3, 1000);
        assert.equal(t.updaterRequests.length, 0);
        assert.equal(t.notifications.length, 0);
        assert.ok(t.logs.some(x => /uplink status unavailable/.test(x)));
        assert.ok(t.logs.some(x => /lease parse error/.test(x)));
        assert.equal(t.logs.filter(x => /lease parse error/.test(x)).length, 1);
        const joined = t.logs.join('\n');
        assert.ok(!/SecretNet|secret|ssid|psk/i.test(joined));
        t.writeOnline();
        await t.step(1000);
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.length, 2);
        await t.cleanup();
    }

    // 12. Default logger writes prefixed lines to stderr only, once per line.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-sn-log-'));
        let out = '', err = '';
        const oldOut = process.stdout.write, oldErr = process.stderr.write;
        process.stdout.write = chunk => { out += String(chunk); return true; };
        process.stderr.write = chunk => { err += String(chunk); return true; };
        let mod;
        try {
            mod = testModule.create({
                stateDir: dir, leaseFile: path.join(dir, 'lease.json'), statusFile: path.join(dir, 'status.json'),
                rendererSocket: path.join(dir, 'renderer.sock'), bootId: 'log-test', bootTimeMs: BOOT_TIME_MS,
                now: () => 1000, mono: () => 0,
                setInterval: () => ({ unref() {} }), clearInterval: () => {}
            });
            await mod.trigger('startup');
        } finally {
            process.stdout.write = oldOut;
            process.stderr.write = oldErr;
            if (mod) mod.close();
            removeDir(dir);
        }
        assert.equal(out, '');
        const lines = err.trim().split('\n');
        assert.ok(lines.length >= 2);
        assert.ok(lines.every(line => line.startsWith('app-update-manager-test: ')));
        assert.equal(lines.filter(line => /wake trigger reason=startup/.test(line)).length, 1);
        assert.ok(lines.some(line => /uplink status unavailable/.test(line)));
    }

    // 13. External pending restart from MGU Store/deploy is recorded when no
    //     automatic update task or notification cycle is active, notifies HUD
    //     and KOMBI, is repeated on the next wake cycle, survives a service
    //     restart in the same cycle, and closes only after a real boot where
    //     both the updater and deploy report it resolved.
    {
        const deploy = {
            ok: true,
            entries: [{ id: 'bmrmodz-background-tool', reason: 'recmgr entry takes effect after reboot', boot: 'test-boot-1' }]
        };
        const t = makeEnv({
            pendingRebootPollMs: 1000,
            readDeployPending: () => deploy,
            settings: { language: 'sk' }
        });
        t.handlers.updater = () => updaterState({
            components: [component('bmrmodz-background-tool', {
                kind: 'tool', title: 'Background Tool', installed: '0.3.7', version: '0.1.11',
                status: 'newer', pendingReboot: true
            })]
        });
        await t.start();
        await t.step(1000);
        let restarts = t.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0);
        assert.equal(restarts.length, 2, 'external pending restart notifies both targets');
        assert.deepEqual(restarts.map(item => item.target).sort(), ['hud', 'kombi']);
        for (const notice of restarts) {
            assert.equal(notice.segments[0].text, 'Nutný reštart MGU');
            assert.equal(notice.segments[0].blinkMs, 0);
            assert.equal(notice.durationMs, 3000);
        }
        let saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.ok(saved.pendingRestart);
        assert.equal(saved.pendingRestart.origin, 'external');
        assert.equal(saved.pendingRestart.components[0].reason, 'recmgr entry takes effect after reboot');
        assert.equal(saved.pendingRestart.components[0].source, null);

        // No duplicate in the same wake cycle (tick and poll again).
        await t.step(1000);
        await t.step(1000);
        assert.equal(t.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 2);

        // Suspend/resume starts a new wake cycle: one reminder to both targets.
        t.suspend(40000);
        await t.mod.wakeTick();
        restarts = t.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0);
        assert.equal(restarts.length, 4, 'next wake cycle repeats the restart notification');
        assert.deepEqual(restarts.slice(-2).map(item => item.target).sort(), ['hud', 'kombi']);
        saved = JSON.parse(fs.readFileSync(t.taskFile, 'utf8'));
        assert.ok(saved.pendingRestart);

        // A real new boot with both sources resolved clears the pending state.
        try { t.mod.close(); } catch (_) {}
        const t2 = makeEnv({
            dir: t.dir, bootId: 'test-boot-2', pendingRebootPollMs: 1000,
            readDeployPending: () => ({ ok: true, entries: [] }),
            settings: { language: 'sk' }
        });
        t2.handlers.updater = () => updaterState({
            components: [component('bmrmodz-background-tool', {
                kind: 'tool', title: 'Background Tool', installed: '0.3.7', version: '0.1.11',
                status: 'newer', pendingReboot: false
            })]
        });
        await t2.start();
        await t2.step(1000);
        saved = JSON.parse(fs.readFileSync(t2.taskFile, 'utf8'));
        assert.equal(saved.pendingRestart, null);
        assert.ok(t2.logs.some(line => /pending restart resolved after boot/.test(line)));
        assert.equal(t2.notifications.filter(item => String(item.id).indexOf('msn-restart') === 0).length, 0);
        await t2.cleanup();
    }

    // 14. Read-only Info summary: last catalog check, checked repositories and
    //     available update count; no extra updater/notification activity.
    {
        assert.equal(testModule.checkedRepositoryCount(updaterState({
            sources: [{ id: 's1', type: 'github' }, { id: 's2', type: 'https' }, { id: 'u', type: 'usb' }]
        })), 2);
        assert.equal(testModule.checkedRepositoryCount(updaterState({})), null);
        const t = makeEnv({ settings: { language: 'sk' }, onlineDebounceMs: 1000, notificationTimeoutMs: 3000 });
        try {
            await t.rendererUp();
            t.handlers.updater = () => updaterState({
                sources: [{ id: 's1', type: 'github' }, { id: 's2', type: 'https' }, { id: 'u', type: 'usb' }],
                components: [component('u1'), component('u2')]
            });
            t.writeOnline({ updated: iso(t.time()) });
            await t.trigger('startup');
            await t.step(1000);
            const info = t.mod.infoStatus();
            assert.equal(info.registered, true);
            assert.equal(info.lastUpdateCheck, FRESH_CHECKED_AT);
            assert.equal(info.repositoriesChecked, 2);
            assert.equal(info.availableUpdates, 2);
            assert.equal(info.cycleStatus, 'notified');
        } finally {
            await t.cleanup();
        }
    }

    console.log('app-update-manager online detection and update notification checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
