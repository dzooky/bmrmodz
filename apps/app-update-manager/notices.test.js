'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const context = {
    module: { exports: {} },
    require(name) {
        if (name === './kit/canvas') return { withAlpha: color => color };
        if (name === './kit/i18n') return { t: text => text };
        throw new Error('Unexpected import: ' + name);
    },
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'notices.js'), 'utf8'), context);
const { start } = context.module.exports;

function settings(saved = {}) {
    const listeners = [];
    const sets = [];
    return {
        get: key => saved[key],
        set: (key, value) => { sets.push({ key, value }); saved[key] = value; },
        sets,
        onChange(fn) { listeners.push(fn); },
        change(key, value) {
            saved[key] = value;
            listeners.forEach(fn => fn(key));
        },
        saved,
    };
}

function view(notices) {
    const labels = [], actions = {};
    notices.draw({
        w: 1600, h: 520,
        fillRect() {}, roundRect() {}, strokeRoundRect() {}, arc() {}, line() {}, polyline() {},
        text(value) { labels.push(value); },
        textWidth(value) { return value.length; },
        target(x, y, w, h, run, key) { actions[key] = run; },
    }, { panelTop: '', panelEdge: '', text: '', dim: '', track: '' }, () => {});
    return { labels, actions };
}

const current = '0.2.0';
const fresh = settings();
const welcome = start(fresh, { version: current, existing: false });
assert.equal(view(welcome).labels[0], 'App Update Manager');
assert.equal(view(welcome).labels[1], 'Keep your apps up to date!');
assert(view(welcome).labels.includes('Automatic update checks'));
assert(view(welcome).labels.includes('Automatic restart'));
assert(view(welcome).labels.includes('KOMBI & HUD notifications'));
view(welcome).actions['notice-next']();
assert.equal(start(fresh, { version: current, existing: false }).active(), false);
assert.equal(JSON.stringify(fresh.saved.appNoticeState.acknowledged), JSON.stringify(['welcome']));

const upgrade = settings();
assert.equal(start(upgrade, { version: current, existing: true }).active(), false);

// Release 0.2.6: a fresh install shows welcome then the notification announcement.
const freshNew = settings();
const freshPopup = start(freshNew, { version: '0.2.6', existing: false });
assert.equal(freshPopup.active(), true);
let freshView = view(freshPopup);
assert.equal(freshView.labels[1], 'Keep your apps up to date!');
assert(freshView.labels.includes('Next page'));
freshView.actions['notice-next']();
freshView = view(freshPopup);
assert.equal(freshView.labels[0], 'Notification System Updated');
assert(freshView.labels.includes('Notifications in BMRMODZ apps have been updated.'));
assert(freshView.labels.includes('To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.'));
assert(freshView.labels.includes('Got it'));
assert(!freshView.labels.includes('OK'));
freshView.actions['notice-next']();
assert.equal(freshPopup.active(), false);
assert.equal(JSON.stringify(freshNew.saved.appNoticeState.acknowledged), JSON.stringify(['welcome', 'notification-system-update-v1']));

// Existing install updated to 0.2.6: only the announcement, acknowledged in appNoticeState.
const updated = settings({ notifications: true });
const updatedPopup = start(updated, { version: '0.2.6', existing: true });
assert.equal(updatedPopup.active(), true);
let updatedView = view(updatedPopup);
assert.equal(updatedView.labels[0], 'Notification System Updated');
assert(updatedView.labels.includes('Got it'));
updatedView.actions['notice-next']();
assert.equal(updatedPopup.active(), false);
assert.equal(JSON.stringify(updated.saved.appNoticeState.acknowledged), JSON.stringify(['notification-system-update-v1']));
assert.equal(updated.saved.notifications, true, 'acknowledging a notice must not change notification preferences');
assert(updated.sets.every(call => call.key === 'appNoticeState'),
    'acknowledging a notice may only write appNoticeState');
assert.equal(updated.sets.some(call => call.key === 'notifications'), false);

// Later starts and newer app versions no longer show an acknowledged announcement.
assert.equal(start(updated, { version: '0.2.6', existing: true }).active(), false);
assert.equal(start(updated, { version: '0.2.7', existing: true }).active(), false);
assert.equal(start(updated, { version: '0.3.0', existing: true }).active(), false);
assert.equal(JSON.stringify(updated.saved.appNoticeState.acknowledged), JSON.stringify(['notification-system-update-v1']));

// Older app versions below 0.2.6 do not show the announcement.
const olderExisting = settings();
assert.equal(start(olderExisting, { version: '0.2.5', existing: true }).active(), false);
const olderFresh = settings();
const olderPopup = start(olderFresh, { version: '0.2.5', existing: false });
assert(olderPopup.active());
const olderView = view(olderPopup);
assert.equal(olderView.labels[1], 'Keep your apps up to date!');
assert(!olderView.labels.includes('Notification System Updated'));
olderView.actions['notice-next']();
assert.equal(JSON.stringify(olderFresh.saved.appNoticeState.acknowledged), JSON.stringify(['welcome']));

const preview = settings({ previewNoticeScenario: 'first' });
const popup = start(preview);
assert.equal(view(popup).labels[0], 'App Update Manager');
assert.equal(view(popup).labels[1], 'Keep your apps up to date!');
view(popup).actions['notice-next']();
assert.equal(popup.active(), false);
preview.change('previewNoticeScenario', 'ordinary');
assert.equal(popup.active(), false);
preview.change('previewNoticeScenario', 'notification');
assert.equal(popup.active(), true);
const previewNotification = view(popup);
assert.equal(previewNotification.labels[0], 'Notification System Updated');
assert(previewNotification.labels.includes('Got it'));
previewNotification.actions['notice-next']();
assert.equal(popup.active(), false);
assert.equal(JSON.stringify(preview.saved.previewNoticeState.acknowledged), JSON.stringify(['notification-system-update-v1']));
preview.change('previewNoticeScenario', 'ordinary');
assert.equal(popup.active(), false);
preview.change('previewNoticeScenario', 'first');
assert.equal(popup.active(), true);
assert.equal(view(popup).labels[0], 'App Update Manager');
assert.equal(start(settings({ previewNoticeScenario: 'ordinary' })).active(), false);

console.log('app-update-manager welcome, notification announcement, acknowledgment and preview scenario checks passed.');
