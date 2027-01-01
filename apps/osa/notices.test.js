'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let translate = text => text;
const context = {
    module: { exports: {} },
    require(name) {
        if (name === './kit/canvas') return { withAlpha: color => color };
        if (name === './kit/i18n') return { t: text => translate(text) };
        throw new Error('Unexpected import: ' + name);
    },
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'notices.js'), 'utf8'), context);
const { start } = context.module.exports;

function settings(saved = {}) {
    const calls = [];
    return {
        calls,
        get: key => saved[key],
        set: (key, value) => { calls.push([key, value]); saved[key] = value; },
        onChange() {},
    };
}

function view(notices) {
    const labels = [], actions = {}, texts = [];
    notices.draw({
        fillRect() {}, roundRect() {}, strokeRoundRect() {}, circle() {},
        text(value, x, y, size) {
            labels.push(value);
            texts.push({ value, x, y, size });
        },
        textWidth(value, size) { return String(value).length * (size || 1) * 0.58; },
        target(x, y, w, h, run, key) { actions[key] = run; },
    }, {}, () => {});
    return { labels, actions, texts };
}

const current = '0.2.70';
const fresh = settings();
const welcome = start(fresh, { version: current, existing: false });
assert.strictEqual(view(welcome).labels[0], 'Welcome to Oil Service Assistant');
assert.strictEqual(view(start(fresh, { version: current, existing: true })).labels[0], 'Welcome to Oil Service Assistant');
view(welcome).actions['notice-next']();
assert.strictEqual(start(fresh, { version: current, existing: true }).active(), false);
assert.strictEqual(start(fresh, { version: '0.2.72', existing: true }).active(), false);

const legacy = settings({ previewNoticeScenario: 'first' });
const update = start(legacy, { version: current, existing: true });
assert.strictEqual(view(update).labels[0], "What's New");
assert(view(update).labels.includes('See About for full details.'));
view(update).actions['notice-next']();
assert.strictEqual(start(legacy, { version: current, existing: true }).active(), false);

const skipped = settings();
assert.strictEqual(view(start(skipped, { version: '0.2.72', existing: true })).labels[0], "What's New");
assert.strictEqual(start(settings(), { version: '0.2.69', existing: true }).active(), false);

const preview = start(settings({ previewNoticeScenario: 'multiple' }));
const first = view(preview);
assert.strictEqual(first.labels[0], 'Important Notice');
first.actions['notice-next']();
const second = view(preview);
assert.strictEqual(second.labels[0], "What's New");
second.actions['notice-previous']();
assert.strictEqual(view(preview).labels[0], 'Important Notice');

// First start after updating from 0.2.83 shows the notification announcement.
const upgraded = settings({
    appNoticeState: { sinceVersion: '0.2.83', welcome: false, acknowledged: [] },
});
const announcement = start(upgraded, { version: '0.2.85', existing: true });
assert.strictEqual(announcement.active(), true);
const announcementView = view(announcement);
assert.strictEqual(announcementView.labels[0], 'Notification System Updated');
assert.strictEqual(announcementView.labels[1], 'Notifications in BMRMODZ apps have been updated.');
assert.ok(announcementView.labels.includes('Got it'));
assert.ok(!announcementView.labels.includes('OK'));
assert.strictEqual(announcement.buttonLabel(), 'Got it');

// Fresh installation shows the welcome followed by the announcement on the last page.
const freshInstall = settings();
const freshNotices = start(freshInstall, { version: '0.2.85', existing: false });
const freshWelcome = view(freshNotices);
assert.strictEqual(freshWelcome.labels[0], 'Welcome to Oil Service Assistant');
assert.ok(!freshWelcome.labels.includes('Got it'));
assert.strictEqual(freshNotices.buttonLabel(), 'Next page');
freshWelcome.actions['notice-next']();
const freshAnnouncement = view(freshNotices);
assert.strictEqual(freshAnnouncement.labels[0], 'Notification System Updated');
assert.ok(freshAnnouncement.labels.includes('Got it'));
assert.strictEqual(freshNotices.buttonLabel(), 'Got it');
freshAnnouncement.actions['notice-next']();
assert.strictEqual(start(freshInstall, { version: '0.2.85', existing: true }).active(), false);

// Acknowledgment is stored in appNoticeState only and does not change Notifications.
const tracked = settings({
    appNoticeState: { sinceVersion: '0.2.83', welcome: false, acknowledged: [] },
    notifications: true,
});
const trackedNotices = start(tracked, { version: '0.2.85', existing: true });
assert.strictEqual(trackedNotices.active(), true);
view(trackedNotices).actions['notice-next']();
assert.strictEqual(trackedNotices.active(), false);
assert.deepStrictEqual(tracked.get('appNoticeState').acknowledged, ['notification-system-update-v1']);
assert.strictEqual(tracked.get('notifications'), true);
assert.ok(tracked.calls.every(([key]) => key === 'appNoticeState'), 'Only appNoticeState may be written');
assert.ok(!tracked.calls.some(([key]) => key === 'notifications'), 'Acknowledgment must not change Notifications');
assert.strictEqual(start(tracked, { version: '0.2.85', existing: true }).active(), false);
assert.strictEqual(start(tracked, { version: '0.2.86', existing: true }).active(), false);

// Preview notification scenario renders the announcement and acknowledges it.
const notificationPreview = start(settings({ previewNoticeScenario: 'notification' }));
assert.strictEqual(notificationPreview.active(), true);
const notificationPreviewView = view(notificationPreview);
assert.strictEqual(notificationPreviewView.labels[0], 'Notification System Updated');
assert.ok(notificationPreviewView.labels.includes('Got it'));
notificationPreviewView.actions['notice-next']();
assert.strictEqual(notificationPreview.active(), false);

// Versions older than 0.2.85 never show the announcement.
for (const version of ['0.2.70', '0.2.83', '0.2.84']) {
    const old = settings({
        appNoticeState: { sinceVersion: version, welcome: false, acknowledged: [] },
    });
    assert.strictEqual(start(old, { version, existing: true }).active(), false,
        version + ' must not show the notification announcement');
}
const oldFresh = settings();
const oldFreshNotices = start(oldFresh, { version: '0.2.84', existing: false });
assert.strictEqual(view(oldFreshNotices).labels[0], 'Welcome to Oil Service Assistant');
view(oldFreshNotices).actions['notice-next']();
assert.strictEqual(start(oldFresh, { version: '0.2.84', existing: true }).active(), false);

// All 21 localized catalogs render translated announcement text within the card.
const catalogs = require('./locales');
const languages = Object.keys(catalogs);
assert.strictEqual(languages.length, 21);
const popupKeys = [
    'Notification System Updated',
    'Notifications in BMRMODZ apps have been updated.',
    'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
    'Got it',
];
const englishBody = popupKeys.slice(1, 3);
for (const code of languages) {
    const catalog = catalogs[code];
    for (const key of popupKeys) {
        assert.strictEqual(typeof catalog[key], 'string', code + ': ' + key);
        assert.ok(catalog[key].trim(), code + ': ' + key);
        assert.notStrictEqual(catalog[key], key, code + ' untranslated ' + key);
    }
    translate = text => Object.prototype.hasOwnProperty.call(catalog, text) ? catalog[text] : text;
    const localized = start(settings({ previewNoticeScenario: 'notification' }));
    const rendered = view(localized);
    const title = rendered.texts.find(entry => entry.x === 248 && entry.y === 88);
    assert.ok(title, code + ': title must be drawn');
    assert.strictEqual(title.value, catalog['Notification System Updated'], code + ': translated title');
    const body = rendered.texts.filter(entry => entry.x === 248 && entry.y > 154);
    assert.ok(body.length > 0, code + ': body lines must be drawn');
    assert.strictEqual(body.map(entry => entry.value).join(' '),
        englishBody.map(key => catalog[key]).join(' '), code + ': translated body');
    for (const entry of body) {
        assert.ok(entry.y <= 390, code + ': body line ' + JSON.stringify(entry.value) + ' exceeds bottom at ' + entry.y);
    }
    const lastLine = body.reduce((max, entry) => entry.y > max.y ? entry : max, body[0]);
    assert.ok(lastLine.y <= 390, code + ': last body line y=' + lastLine.y + ' must stay at or above 390');
    const button = rendered.texts.find(entry => entry.x === 1242 && entry.y === 441);
    assert.ok(button, code + ': button label must be drawn');
    assert.strictEqual(button.value, catalog['Got it'], code + ': translated button label');
}
translate = text => text;

const mainSource = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.ok(mainSource.includes('notices.active() ? notices.buttonLabel() : translate(\'Next page\')'),
    'Native page button label must follow the popup button (Got it on the final announcement page)');
assert.ok(mainSource.includes("ui.text('BTN_PAGE', pageButtonLabel)"),
    'Native page button label must be updated while the popup changes');

console.log('OSA welcome, legacy upgrades, notification announcement, acknowledgment, preview paging and 21 localized popups passed.');
