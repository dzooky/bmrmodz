'use strict';

const assert = require('assert').strict || require('assert');
const notificationTest = require('./notification-test');

const base = { notifications: true };
const settingsFor = values => ({ get: key => values[key], values: values });

(async () => {
    // Notifications OFF blocks test delivery locally.
    {
        let called = 0;
        const result = await notificationTest.sendEnabled(settingsFor({ notifications: false }), {
            request: async () => { called++; return { ok: true }; }
        });
        assert.equal(result.ok, false);
        assert.equal(result.statusKey, notificationTest.STATUS.notificationsDisabled);
        assert.deepEqual(result.targets, []);
        assert.equal(called, 0);
    }

    // Notifications ON sends one standard KOMBI showText message.
    {
        const calls = [];
        const result = await notificationTest.sendEnabled(settingsFor(base), {
            id: 'test',
            request: async payload => { calls.push(payload); return { ok: true, status: 'queued' }; }
        });
        assert.equal(result.ok, true);
        assert.deepEqual(result.targets, ['kombi']);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0], {
            api: 1,
            op: 'showText',
            app: 'mgu-directory',
            id: 'test-kombi',
            target: 'kombi',
            durationMs: 3000,
            ttlMs: 15000,
            segments: [{ text: 'Repo Explorer \u2013 KOMBI TEST', color: '#FFFFFF', blinkMs: 0 }]
        });
    }

    assert.throws(() => notificationTest.payload(settingsFor({ notifications: false }), 'kombi', 'id'),
        /Notifications disabled/);
    assert.throws(() => notificationTest.check(settingsFor(base), 'other'), /Unknown notification target/);
    assert.equal(notificationTest.check(settingsFor(base), 'kombi').ok, true);
    assert.equal(notificationTest.check(settingsFor(base), 'hud').ok, true);

    // Notification Tool replies map to clear statuses.
    {
        const disabled = await notificationTest.send(settingsFor(base), 'kombi', {
            request: async () => ({ ok: true, status: 'disabled' })
        });
        assert.equal(disabled.ok, false);
        assert.equal(disabled.statusKey, notificationTest.STATUS.kombiDisabled);
        const noHud = await notificationTest.send(settingsFor(base), 'hud', {
            request: async () => ({ ok: false, code: 'HUD_UNAVAILABLE' })
        });
        assert.equal(noHud.ok, false);
        assert.equal(noHud.statusKey, notificationTest.STATUS.hudUnavailable);
        const failed = await notificationTest.send(settingsFor(base), 'kombi', {
            request: async () => ({ ok: false, error: 'busy' })
        });
        assert.equal(failed.ok, false);
        assert.equal(failed.statusKey, notificationTest.STATUS.failed);
        const thrown = await notificationTest.send(settingsFor(base), 'kombi', {
            request: async () => { throw new Error('offline'); }
        });
        assert.equal(thrown.ok, false);
        assert.equal(thrown.statusKey, notificationTest.STATUS.failed);
    }

    console.log('ok - Repo Explorer test notification');
    console.log('all notification tests passed');
})().catch(error => {
    console.error(error && error.stack || error);
    process.exitCode = 1;
});
