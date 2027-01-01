'use strict';

const assert = require('assert').strict || require('assert');
const notifications = require('./notifications');
const translations = require('./translations');

const LANGS = ['cs', 'da', 'de', 'el', 'es', 'fi', 'fr', 'hu', 'it', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'zh-CN'];

assert.equal(notifications.durationSeconds({}), 3);
assert.equal(notifications.durationSeconds({ notificationDuration: '1' }), 1);
assert.equal(notifications.durationSeconds({ notificationDuration: '5' }), 5);
assert.equal(notifications.durationSeconds({ notificationDuration: '0' }), 3);
assert.equal(notifications.durationSeconds({ notificationDuration: '6' }), 3);
assert.equal(notifications.durationSeconds({ notificationDuration: 'x' }), 3);
assert.equal(notifications.durationSeconds({ get: key => key === 'notificationDuration' ? '4' : undefined }), 4);

for (let seconds = 1; seconds <= 5; seconds++) {
    const timing = notifications.displayTiming(seconds);
    assert.equal(timing.blinkMs, 0);
    assert.equal(timing.durationMs, seconds * 1000);
    assert.equal(notifications.durationMs(String(seconds)), seconds * 1000);
    assert.ok(timing.durationMs >= 1000 && timing.durationMs <= 5000);
}
assert.deepEqual(notifications.displayTiming(99), notifications.displayTiming(3));

const setting = values => ({ get: key => values[key] });
assert.equal(notifications.notificationsEnabled(setting({})), false);
assert.equal(notifications.notificationsEnabled(setting({ notifications: true })), true);
assert.equal(notifications.notificationsEnabled(setting({ notifications: false, cluster6wbAvailable: true, hudAvailable: true })), false,
    'legacy equipment availability must not enable notifications');
assert.equal(notifications.notificationsEnabled(setting({ notifyKombi: true, notifyHud: true, cluster6wbAvailable: true })), false,
    'legacy target toggles must not enable notifications');
// Target availability is equipment-only; Notification Center owns the actual target settings.
assert.deepEqual(notifications.displayTargets(setting({})), []);
assert.deepEqual(notifications.displayTargets(setting({ cluster6wbAvailable: true })), ['kombi']);
assert.deepEqual(notifications.displayTargets(setting({ hudAvailable: true })), ['hud']);
assert.deepEqual(notifications.displayTargets(setting({
    cluster6wbAvailable: true, hudAvailable: true
})), ['kombi', 'hud']);
assert.deepEqual(notifications.displayTargets(setting({
    notifyKombi: false, notifyHud: false, cluster6wbAvailable: true, hudAvailable: true
})), ['kombi', 'hud'], 'legacy local target flags are ignored');
assert.deepEqual(notifications.displayTargets(setting({
    notifyKombi: true, notifyHud: false, cluster6wbAvailable: false, hudAvailable: true
})), ['hud'], 'legacy flags must not hide an available target');
assert.deepEqual(notifications.displayTargets(setting({
    notifyKombi: false, notifyHud: true, cluster6wbAvailable: true, hudAvailable: false
})), ['kombi'], 'legacy flags must not hide an available target');
assert.deepEqual(notifications.displayTargets(setting({
    cluster6wbAvailable: false, hudAvailable: false
})), []);

const messageKinds = Object.keys(notifications.MESSAGE_KEYS);
assert.deepEqual(messageKinds.sort(), ['available', 'completed', 'error', 'installing', 'internetConnected', 'restartRequired', 'restarting']);
for (const kind of messageKinds) {
    const source = notifications.MESSAGE_KEYS[kind];
    assert.ok(source.length <= notifications.MAX_MESSAGE_CHARS, kind + ' source too long');
}

for (const code of LANGS) {
    const catalog = translations[code];
    for (const kind of messageKinds) {
        const source = notifications.MESSAGE_KEYS[kind];
        const text = catalog[source];
        assert.equal(typeof text, 'string', code + ' missing ' + source);
        assert.ok(text.trim(), code + ' empty ' + source);
        assert.notEqual(text, source, code + ' not translated ' + source);
        if (source.includes('{count}')) assert.ok(text.includes('{count}'), code + ' count placeholder ' + source);
        if (source.includes('{app_name}')) assert.ok(text.includes('{app_name}'), code + ' name placeholder ' + source);
        const translate = key => catalog[key] || key;
        const formatted = notifications.formatMessage(kind, { count: 3, app_name: 'App Update Manager' }, translate);
        assert.ok(formatted.length > 0, code + ' empty formatted ' + kind);
        assert.ok(Array.from(formatted).length <= notifications.MAX_MESSAGE_CHARS, code + ' too long ' + kind + ': ' + formatted);
        assert.ok(!/\{[a-z_]+\}/.test(formatted), code + ' unresolved placeholder ' + kind + ': ' + formatted);
        assert.ok(!Object.prototype.hasOwnProperty.call(catalog, 'Available updates: {count}'), code + ' still has old update text');
    }
}

const longText = notifications.formatMessage('installing', { app_name: 'X'.repeat(200) }, key => key);
assert.equal(Array.from(longText).length, notifications.MAX_MESSAGE_CHARS);
assert.ok(longText.endsWith('...'));
assert.equal(notifications.formatMessage('available', { count: 7 }, key => key), '7 updates are available.');
assert.throws(() => notifications.formatMessage('unknown', {}, key => key), /Unknown notification message/);

console.log('app-update-manager notification texts, translations, targets and duration timing checks passed.');
