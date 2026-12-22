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
    return {
        get: key => saved[key],
        set: (key, value) => { saved[key] = value; },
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

const preview = settings({ previewNoticeScenario: 'first' });
const popup = start(preview);
assert.equal(view(popup).labels[0], 'App Update Manager');
assert.equal(view(popup).labels[1], 'Keep your apps up to date!');
view(popup).actions['notice-next']();
assert.equal(popup.active(), false);
preview.change('previewNoticeScenario', 'ordinary');
assert.equal(popup.active(), false);
preview.change('previewNoticeScenario', 'first');
assert.equal(popup.active(), true);
assert.equal(start(settings({ previewNoticeScenario: 'ordinary' })).active(), false);

console.log('app-update-manager welcome, acknowledgment and preview scenario checks passed.');
