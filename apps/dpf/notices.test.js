'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const translations = require('./translations');

const noticeSource = fs.readFileSync(path.join(__dirname, 'welcome-preview.js'), 'utf8');

function loadModule(translate) {
    const context = {
        module: { exports: {} },
        require(name) {
            if (name === './kit/canvas') return { withAlpha: color => color };
            if (name === './kit/i18n') return { t: translate || (text => text) };
            throw new Error('Unexpected import: ' + name);
        },
    };
    vm.runInNewContext(noticeSource, context);
    return context.module.exports;
}

const { start } = loadModule();

function settings(saved = {}) {
    const setCalls = [];
    return {
        saved,
        setCalls,
        get: key => saved[key],
        set: (key, value) => { saved[key] = value; setCalls.push([key, value]); },
        onChange() {},
    };
}

function view(notices, textWidth) {
    const labels = [], texts = [], actions = {};
    notices.draw({
        fillRect() {}, roundRect() {}, strokeRoundRect() {}, circle() {},
        text(value, x, y, size, color, options) {
            labels.push(value);
            texts.push({ value: String(value), x, y, size, options: options || {} });
        },
        textWidth(value, size) {
            return textWidth ? textWidth(String(value), size) : String(value).length;
        },
        target(x, y, w, h, run, key) { actions[key] = run; },
    }, {}, () => {});
    return { labels, texts, actions };
}

// (g) Existing behavior: fresh welcome, legacy old-version release notice, missed old versions.
const current = '0.1.90';
const freshOld = settings();
const welcome = start(freshOld, { version: current, existing: false });
assert.strictEqual(view(welcome).labels[0], 'Welcome to DPF Status');
assert.strictEqual(view(start(freshOld, { version: current, existing: true })).labels[0], 'Welcome to DPF Status');
view(welcome).actions['notice-next']();
assert.strictEqual(start(freshOld, { version: current, existing: true }).active(), false);
assert.strictEqual(start(freshOld, { version: '0.1.91', existing: true }).active(), false);

const legacy = settings({ previewWelcome: 'welcome' });
const update = start(legacy, { version: current, existing: true });
assert.strictEqual(view(update).labels[0], "What's New");
assert(view(update).labels.includes('See About for full details.'));
assert.strictEqual(update.buttonLabel(), 'OK');
view(update).actions['notice-next']();
assert.strictEqual(start(legacy, { version: current, existing: true }).active(), false);

const skipped = settings();
assert.strictEqual(view(start(skipped, { version: '0.1.91', existing: true })).labels[0], "What's New");
assert.strictEqual(start(settings(), { version: '0.1.89', existing: true }).active(), false);

// (e) Existing preview update scenario and new notification scenario.
const previewSettings = settings({ previewWelcome: 'update' });
const preview = start(previewSettings);
const popUp = view(preview);
assert.strictEqual(popUp.labels[0], "What's New");
popUp.actions['notice-next']();
assert.strictEqual(previewSettings.get('previewWelcome'), 'dashboard');
assert.strictEqual(preview.active(), false);

const previewNotificationSettings = settings({ previewWelcome: 'notification', notifications: false });
const previewNotification = start(previewNotificationSettings);
const notificationPopup = view(previewNotification);
assert.strictEqual(notificationPopup.labels[0], 'Notification System Updated');
assert.strictEqual(previewNotification.buttonLabel(), 'Got it');
notificationPopup.actions['notice-next']();
assert.strictEqual(previewNotificationSettings.get('previewWelcome'), 'dashboard');
assert.strictEqual(previewNotification.active(), false);
assert.strictEqual(previewNotificationSettings.get('notifications'), false);
assert.deepStrictEqual(Array.from(previewNotificationSettings.get('previewNoticeState').acknowledged),
    ['notification-system-update-v1']);

// (a) Fresh install shows welcome, then the notification announcement.
// (b) The acknowledgment is stored in appNoticeState only.
// (c) Acknowledging never changes settings.notifications.
const fresh = settings({ notifications: false });
const freshNotices = start(fresh, { version: '0.1.128', existing: false });
assert.strictEqual(freshNotices.active(), true);
const freshWelcome = view(freshNotices);
assert.strictEqual(freshWelcome.labels[0], 'Welcome to DPF Status');
assert.strictEqual(freshNotices.buttonLabel(), 'Next page');
freshWelcome.actions['notice-next']();
const freshAnnouncement = view(freshNotices);
assert.strictEqual(freshAnnouncement.labels[0], 'Notification System Updated');
assert.strictEqual(freshNotices.buttonLabel(), 'Got it');
assert.strictEqual(freshAnnouncement.labels[freshAnnouncement.labels.length - 1], 'Got it');
freshAnnouncement.actions['notice-next']();
assert.strictEqual(freshNotices.active(), false);
assert.strictEqual(fresh.get('notifications'), false);
assert.ok(fresh.setCalls.every(([key]) => key === 'appNoticeState'));
assert.deepStrictEqual(Array.from(fresh.get('appNoticeState').acknowledged),
    ['welcome', 'notification-system-update-v1']);

// (a) Upgrade: first run after the update shows the one-time announcement.
const upgrade = settings({
    notifications: true,
    appNoticeState: {
        sinceVersion: '0.1.126',
        welcome: false,
        acknowledged: ['whats-new-0.1.90'],
    },
});
const upgraded = start(upgrade, { version: '0.1.128', existing: true });
const upgradeView = view(upgraded);
assert.strictEqual(upgradeView.labels[0], 'Notification System Updated');
assert.strictEqual(upgraded.buttonLabel(), 'Got it');
assert.strictEqual(upgradeView.labels[upgradeView.labels.length - 1], 'Got it');
upgradeView.actions['notice-next']();
assert.strictEqual(upgraded.active(), false);
assert.strictEqual(upgrade.get('notifications'), true);
assert.deepStrictEqual(upgrade.setCalls.map(([key]) => key), ['appNoticeState']);
assert.deepStrictEqual(Array.from(upgrade.get('appNoticeState').acknowledged),
    ['whats-new-0.1.90', 'notification-system-update-v1']);

// (b) Subsequent starts at the same or newer app version do not show it again.
assert.strictEqual(start(upgrade, { version: '0.1.128', existing: true }).active(), false);
assert.strictEqual(start(upgrade, { version: '0.1.129', existing: true }).active(), false);

// Upgrade order when legacy release notices are still unacknowledged: old notice, then announcement.
const legacyUpgradeSettings = settings();
const legacyUpgrade = start(legacyUpgradeSettings, { version: '0.1.128', existing: true });
const legacyUpgradeFirst = view(legacyUpgrade);
assert.strictEqual(legacyUpgradeFirst.labels[0], "What's New");
assert.strictEqual(legacyUpgrade.buttonLabel(), 'Next page');
legacyUpgradeFirst.actions['notice-next']();
const legacyUpgradeSecond = view(legacyUpgrade);
assert.strictEqual(legacyUpgradeSecond.labels[0], 'Notification System Updated');
assert.strictEqual(legacyUpgrade.buttonLabel(), 'Got it');
legacyUpgradeSecond.actions['notice-next']();
assert.deepStrictEqual(Array.from(legacyUpgradeSettings.get('appNoticeState').acknowledged),
    ['whats-new-0.1.90', 'notification-system-update-v1']);

// (f) Versions older than 0.1.128 never show the announcement.
for (const version of ['0.1.127', '0.1.126', '0.1.125', '0.1.90', '0.1.82']) {
    const oldSettings = settings({
        appNoticeState: {
            sinceVersion: '0.1.82',
            welcome: false,
            acknowledged: ['whats-new-0.1.90'],
        },
    });
    const oldNotices = start(oldSettings, { version, existing: true });
    assert.strictEqual(oldNotices.active(), false, 'version ' + version + ' must not show announcement');
}
const oldBlank = settings();
const oldRelease = start(oldBlank, { version: '0.1.127', existing: true });
const oldReleaseView = view(oldRelease);
assert.strictEqual(oldReleaseView.labels[0], "What's New");
assert.ok(!oldReleaseView.labels.includes('Notification System Updated'));
assert.strictEqual(oldRelease.buttonLabel(), 'OK');

// All 21 locales: translated announcement renders within the body bounds and uses the translated Got it label.
const popupKeys = [
    'Notification System Updated',
    'Notifications in BMRMODZ apps have been updated.',
    'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
    'Got it',
    'Added a one-time notice about the new notification system.',
    'Updated the notification system announcement text.',
];
const englishSources = new Set(popupKeys.concat(['OK', 'Next page', 'Previous page']));
const localeCodes = Object.keys(translations);
assert.strictEqual(localeCodes.length, 21);
for (const code of localeCodes) {
    const catalog = translations[code];
    for (const key of popupKeys) {
        assert.ok(catalog[key] && catalog[key].trim(), code + ' empty ' + key);
        assert.notStrictEqual(catalog[key], key, code + ' untranslated ' + key);
    }
    const { start: startLocalized } = loadModule(value =>
        Object.prototype.hasOwnProperty.call(catalog, value) ? catalog[value] : value);
    const localizedSettings = settings({
        notifications: false,
        appNoticeState: { sinceVersion: '0.1.127', welcome: false, acknowledged: ['whats-new-0.1.90'] },
    });
    const localized = startLocalized(localizedSettings, { version: '0.1.128', existing: true });
    assert.strictEqual(localized.buttonLabel(), 'Got it', code + ' buttonLabel');
    const rendered = view(localized, (value, size) => value.length * size * 0.58);
    assert.ok(rendered.texts.length > 0, code + ' must draw text');
    const title = rendered.texts.find(entry => entry.y === 88);
    assert.ok(title, code + ' title missing');
    assert.strictEqual(title.value, catalog['Notification System Updated'], code + ' title translation');
    for (const entry of rendered.texts) {
        assert.ok(entry.value.trim(), code + ' empty drawn text');
        assert.ok(!englishSources.has(entry.value), code + ' untranslated drawn text: ' + entry.value);
    }
    const body = rendered.texts.filter(entry => entry.x === 248 && entry.y > 120 && entry.y < 408);
    assert.ok(body.length >= 2, code + ' body lines missing');
    assert.ok(body[body.length - 1].y <= 390,
        code + ' last body line ' + body[body.length - 1].y + ' exceeds 390');
    const translatedBody = popupKeys.slice(1, 3).map(key => catalog[key]);
    for (const entry of body) {
        assert.ok(translatedBody.some(line => line.includes(entry.value)),
            code + ' body line not translated: ' + entry.value);
    }
    const button = rendered.texts.find(entry => entry.y === 441 && entry.options.align === 'center');
    assert.ok(button, code + ' button label missing');
    assert.strictEqual(button.value, catalog['Got it'], code + ' button label translation');
    assert.notStrictEqual(button.value, 'Got it', code + ' button label untranslated');
}

console.log('DPF welcome, notification announcement, acknowledgment, localization, and preview dismissal passed.');
