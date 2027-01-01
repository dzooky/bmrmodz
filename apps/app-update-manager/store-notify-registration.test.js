'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const registration = require('./store-notify-registration');
const notifications = require('./notifications');
const translations = require('./translations');

const LANGS = ['cs', 'da', 'de', 'el', 'es', 'fi', 'fr', 'hu', 'it', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'zh-CN'];
const FIELDS = [
    'automaticInstall', 'automaticRestart', 'backgroundUpdates', 'cluster6wbAvailable',
    'hudAvailable', 'language', 'message', 'notificationDuration', 'notifyHud',
    'notifyKombi', 'notifyUpdates', 'targets', 'timing'
];

function removeDir(dir) {
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        const stat = fs.lstatSync(file);
        if (stat.isDirectory()) removeDir(file);
        else fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
}

function settings(values, onChange) {
    return {
        values,
        get(key) { return values[key]; },
        onChange(fn) { this.listeners.push(fn); },
        listeners: [],
        change(key, value) {
            values[key] = value;
            (onChange || this.listeners).forEach(fn => fn(key));
        }
    };
}

const translate = key => translations.sk[key] || key;
const values = {
    backgroundUpdates: true, notifications: true, notifyUpdates: false, notifyKombi: true, notifyHud: false,
    automaticInstall: true, automaticRestart: true,
    cluster6wbAvailable: true, hudAvailable: false, notificationDuration: '4'
};
const ctx = { settings: settings(values) };
const desired = registration.desired(ctx, () => 'sk', translate);
assert.deepEqual(Object.keys(desired).sort(), FIELDS);
assert.equal(desired.backgroundUpdates, true);
assert.equal(desired.notifyUpdates, true, 'notifyUpdates follows the Notifications setting');
assert.equal(registration.desired({ settings: settings({
    backgroundUpdates: true, notifications: false, notifyKombi: true, notifyHud: true,
    cluster6wbAvailable: true, hudAvailable: true, notificationDuration: '3'
}) }, () => 'sk', translate).notifyUpdates, false,
  'Notifications OFF disables update notifications even when equipment is available');
assert.equal(desired.automaticInstall, true);
assert.equal(desired.automaticRestart, true);
assert.equal(desired.notificationDuration, 4);
assert.deepEqual(desired.targets, ['kombi']);
assert.deepEqual(desired.timing, { blinkMs: 0, durationMs: 4000 });
assert.equal(desired.message, 'Internet pripojený');
assert.equal(desired.language, 'sk');
assert.equal(Object.prototype.hasOwnProperty.call(desired, 'ssid'), false);
assert.equal(Object.prototype.hasOwnProperty.call(desired, 'psk'), false);

const both = registration.desired({ settings: {
    get: key => ({ backgroundUpdates: true, notifications: true, notifyUpdates: true, notifyKombi: true, notifyHud: true,
        notificationDuration: '1' })[key],
    values: { cluster6wbAvailable: true, hudAvailable: true }
} }, () => 'sk', translate);
assert.deepEqual(both.targets, ['kombi', 'hud']);
assert.deepEqual(both.timing, notifications.displayTiming(1));
assert.equal(both.message, translations.sk['Internet connected']);
assert.equal(both.automaticInstall, false);
assert.equal(both.automaticRestart, false);

for (const code of LANGS) {
    assert.equal(typeof translations[code]['Internet connected'], 'string', code + ' missing Internet connected');
    assert.ok(translations[code]['Internet connected'].trim(), code + ' empty Internet connected');
    assert.notEqual(translations[code]['Internet connected'], 'Internet connected', code + ' not translated');
    assert.ok(Array.from(translations[code]['Internet connected']).length <= 90, code + ' too long');
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msn-reg-'));
    let calls = [];
    let currentLanguage = 'sk';
    const local = settings(Object.assign({}, values));
    const app = {
        dataDir: dir,
        settings: local,
        log: { info() {}, warn() {} }
    };
    const subscribe = [];
    const language = () => currentLanguage;
    language.subscribe = fn => {
        subscribe.push(fn);
        return () => {};
    };
    const dynamicTranslate = key => translations[currentLanguage][key] || key;
    const publish = async (directory, token) => {
        calls.push({ directory, token });
        return true;
    };
    registration.create(app, language, dynamicTranslate, publish);
    await wait(30);
    const handoff = path.join(dir, 'store-notify-test-request.json');
    assert.ok(fs.existsSync(handoff), 'handoff file missing');
    const stat = fs.statSync(handoff);
    assert.equal(stat.mode & 0o777, 0o600);
    const saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.deepEqual(Object.keys(saved).sort(), ['issuedAt', 'settings', 'token']);
    assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);
    assert.equal(saved.settings.language, 'sk');
    assert.ok(/^[a-f0-9]{64}$/.test(saved.token));
    assert.equal(typeof saved.issuedAt, 'number');
    assert.equal(saved.settings.message, 'Internet pripojený');
    assert.equal(saved.settings.timing.durationMs, 4000);
    assert.ok(calls.length === 1);
    assert.equal(subscribe.length, 1, 'registration must subscribe to language changes');

    // A settings change republishes with every existing handoff field.
    const beforeDurations = calls.length;
    local.change('notificationDuration', '5');
    await wait(30);
    assert.equal(calls.length, beforeDurations + 1, 'settings change did not republish once');
    const updated = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.deepEqual(Object.keys(updated.settings).sort(), FIELDS);
    assert.equal(updated.settings.notificationDuration, 5);
    assert.deepEqual(updated.settings.timing, notifications.displayTiming(5));

    // Toggling the single Notifications setting republishes notifyUpdates.
    const beforeNotifications = calls.length;
    local.change('notifications', false);
    await wait(30);
    assert.equal(calls.length, beforeNotifications + 1, 'Notifications change must republish once');
    const notificationsOff = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.equal(notificationsOff.settings.notifyUpdates, false);
    local.change('notifications', true);
    await wait(30);
    assert.equal(calls.length, beforeNotifications + 2, 'Notifications ON must republish once');
    const notificationsOn = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.equal(notificationsOn.settings.notifyUpdates, true);

    // Unchanged effective language: no duplicate handoff.
    const beforeSame = calls.length;
    subscribe.forEach(fn => fn());
    await wait(30);
    assert.equal(calls.length, beforeSame, 'unchanged language republished the handoff');

    // Effective language change through the subscription republishes once.
    const beforeLanguage = calls.length;
    currentLanguage = 'de';
    subscribe.forEach(fn => fn());
    await wait(30);
    assert.equal(calls.length, beforeLanguage + 1, 'language change did not republish once');
    const localized = JSON.parse(fs.readFileSync(handoff, 'utf8'));
    assert.deepEqual(Object.keys(localized.settings).sort(), FIELDS);
    assert.equal(localized.settings.language, 'de');
    assert.equal(localized.settings.message, translations.de['Internet connected']);
    assert.equal(localized.token === updated.token, false);

    removeDir(dir);
    console.log('app-update-manager registration tests passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
