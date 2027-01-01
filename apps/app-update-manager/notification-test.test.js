'use strict';

const assert = require('assert').strict || require('assert');
const notifications = require('./notifications');
const test = require('./notification-test');

const base = {
    notifyKombi: true, notifyHud: true,
    cluster6wbAvailable: true, hudAvailable: true, notificationDuration: '3'
};
const settings = values => ({ get: key => values[key], values });

// Payload: exact target text, solid display and legacy duration placeholder (Notification Tool applies the central duration).
{
    const kombi = test.payload(settings(base), 'kombi', 'id-k');
    assert.equal(kombi.api, 1);
    assert.equal(kombi.op, 'showText');
    assert.equal(kombi.app, 'app-update-manager');
    assert.equal(kombi.id, 'id-k');
    assert.equal(kombi.target, 'kombi');
    assert.equal(kombi.segments[0].text, 'App Update Manager \u2013 KOMBI TEST');
    assert.equal(kombi.segments[0].color, '#FFFFFF');
    assert.equal(kombi.segments[0].blinkMs, 0);
    assert.equal(kombi.durationMs, 3000);
    assert.ok(kombi.ttlMs >= 15000);
    const hud = test.payload(settings(base), 'hud', 'id-h');
    assert.equal(hud.target, 'hud');
    assert.equal(hud.segments[0].text, 'App Update Manager \u2013 HUD TEST');
    assert.equal(hud.segments.length, 1);
}

{
    const p = test.payload(settings(Object.assign({}, base, { notificationDuration: '5' })), 'kombi', 'id');
    assert.deepEqual({ blinkMs: p.segments[0].blinkMs, durationMs: p.durationMs },
        notifications.displayTiming(5));
}

// Availability only gates each target; legacy local notify flags and Notification Center Disabled replies are handled.
(async () => {
    assert.equal(test.check(settings(Object.assign({}, base, { notifyKombi: false })), 'kombi').ok, true,
        'legacy notifyKombi must not gate KOMBI');
    assert.equal(test.check(settings(Object.assign({}, base, { notifyHud: false })), 'hud').ok, true,
        'legacy notifyHud must not gate HUD');
    for (const [key, expected] of [
        ['cluster6wbAvailable', test.STATUS.kombiUnavailable]
    ]) {
        const values = Object.assign({}, base, { [key]: false });
        assert.equal(test.check(settings(values), 'kombi').statusKey, expected, key);
        let called = 0;
        const result = await test.send(settings(values), 'kombi', { request: async () => { called++; return { ok: true }; } });
        assert.equal(called, 0, key + ' must not send');
        assert.equal(result.ok, false);
        assert.equal(result.statusKey, expected);
    }
    for (const [key, expected] of [
        ['hudAvailable', test.STATUS.hudUnavailable]
    ]) {
        const values = Object.assign({}, base, { [key]: false });
        assert.equal(test.check(settings(values), 'hud').statusKey, expected, key);
        let called = 0;
        const result = await test.send(settings(values), 'hud', { request: async () => { called++; return { ok: true }; } });
        assert.equal(called, 0, key + ' must not send');
        assert.equal(result.ok, false);
        assert.equal(result.statusKey, expected);
    }

    // Single action sends to every available target with unique IDs.
    const calls = [];
    const both = await test.sendEnabled(settings(base), {
        id: 'both', request: async p => { calls.push(p); return { ok: true, status: 'queued' }; }
    });
    assert.equal(both.ok, true);
    assert.deepEqual(both.targets, ['kombi', 'hud']);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map(p => p.target), ['kombi', 'hud']);
    assert.deepEqual(calls.map(p => p.id), ['both-kombi', 'both-hud']);
    assert.ok(calls.every(p => p.op === 'showText'));
    assert.ok(calls.every(p => p.durationMs === 3000));
    assert.ok(calls.every(p => p.segments[0].blinkMs === 0));
    assert.equal(calls[0].segments[0].text, 'App Update Manager \u2013 KOMBI TEST');
    assert.equal(calls[1].segments[0].text, 'App Update Manager \u2013 HUD TEST');

    // Available equipment selects targets regardless of legacy local notify flags.
    for (const [values, expected] of [
        [{ cluster6wbAvailable: true, hudAvailable: false }, ['kombi']],
        [{ cluster6wbAvailable: false, hudAvailable: true }, ['hud']],
        [{ notifyKombi: false, notifyHud: false, cluster6wbAvailable: true, hudAvailable: true }, ['kombi', 'hud']]
    ]) {
        const oneCalls = [];
        const result = await test.sendEnabled(settings(Object.assign({}, base, values)), {
            id: 'one', request: async p => { oneCalls.push(p); return { ok: true, status: 'queued' }; }
        });
        assert.equal(result.ok, true);
        assert.deepEqual(result.targets, expected);
        assert.deepEqual(oneCalls.map(p => p.target), expected);
        assert.deepEqual(oneCalls.map(p => p.id), expected.map(t => 'one-' + t));
    }

    // No available equipment: no request and a clear status.
    {
        let called = 0;
        const result = await test.sendEnabled(settings(Object.assign({}, base, { cluster6wbAvailable: false, hudAvailable: false })), {
            request: async () => { called++; return { ok: true }; }
        });
        assert.equal(result.ok, false);
        assert.equal(result.statusKey, test.STATUS.noTarget);
        assert.deepEqual(result.targets, []);
        assert.equal(called, 0);
    }

    // Notification Center Disabled reply is reported per target without retrying or pretending success.
    {
        const disabled = await test.send(settings(base), 'kombi', {
            request: async () => ({ ok: true, status: 'disabled' })
        });
        assert.equal(disabled.ok, false);
        assert.equal(disabled.statusKey, test.STATUS.kombiDisabled);
        const disabledHud = await test.send(settings(base), 'hud', {
            request: async () => ({ ok: true, status: 'disabled' })
        });
        assert.equal(disabledHud.ok, false);
        assert.equal(disabledHud.statusKey, test.STATUS.hudDisabled);
        const partial = await test.sendEnabled(settings(base), {
            id: 'disabled-hud', request: async p => p.target === 'hud'
                ? { ok: true, status: 'disabled' } : { ok: true, status: 'queued' }
        });
        assert.equal(partial.ok, false);
        assert.equal(partial.statusKey, test.STATUS.hudDisabled);
        assert.deepEqual(partial.results.map(r => r.ok), [true, false]);
    }

    // Reply failures map to understandable statuses.
    const failed = await test.send(settings(base), 'kombi', { request: async () => ({ ok: false, error: 'busy' }) });
    assert.equal(failed.statusKey, test.STATUS.failed);
    const thrown = await test.send(settings(base), 'hud', { request: async () => { throw Error('down'); } });
    assert.equal(thrown.statusKey, test.STATUS.failed);
    const noHud = await test.send(settings(base), 'hud', { request: async () => ({ ok: false, code: 'HUD_UNAVAILABLE' }) });
    assert.equal(noHud.statusKey, test.STATUS.hudUnavailable);
    const partial = await test.sendEnabled(settings(base), {
        id: 'partial', request: async p => p.target === 'hud'
            ? { ok: false, code: 'HUD_UNAVAILABLE' } : { ok: true, status: 'queued' }
    });
    assert.equal(partial.ok, false);
    assert.equal(partial.statusKey, test.STATUS.hudUnavailable);
    assert.deepEqual(partial.results.map(r => r.ok), [true, false]);

    console.log('app-update-manager single test notification action checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
