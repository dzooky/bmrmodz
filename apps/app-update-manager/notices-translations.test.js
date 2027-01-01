'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const translations = require('./translations');

const LANGS = ['cs', 'da', 'de', 'el', 'es', 'fi', 'fr', 'hu', 'it', 'nb', 'nl', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'tr', 'uk', 'zh-CN'];
assert.deepEqual(Object.keys(translations).sort(), LANGS.slice().sort());

let catalog = translations.sk;
const context = {
    module: { exports: {} },
    require(name) {
        if (name === './kit/canvas') return { withAlpha: color => color };
        if (name === './kit/i18n') {
            return {
                t: key => Object.prototype.hasOwnProperty.call(catalog, key) ? catalog[key] : key
            };
        }
        throw new Error('Unexpected import: ' + name);
    },
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'notices.js'), 'utf8'), context);
const { start } = context.module.exports;

function drawNotice(notice) {
    const texts = [];
    const cv = {
        w: 1600, h: 520,
        fillRect() {}, roundRect() {}, strokeRoundRect() {}, arc() {}, line() {}, polyline() {},
        text(value, x, y, size, color, options) { texts.push({ value, x, y, size, options }); },
        textWidth(value, size) { return value.length * size * 0.58; },
        target() {},
    };
    notice.draw(cv, {
        panelTop: '#111111', panelEdge: '#222222', text: '#ffffff', dim: '#999999',
        track: '#333333', bg: '#000000', accent2: '#33d17a'
    }, () => {});
    return texts;
}

const normalized = value => value.replace(/\s+/g, ' ').trim();

for (const code of LANGS) {
    catalog = translations[code];
    const settings = () => {
        const saved = {};
        return {
            get: key => saved[key],
            set: (key, value) => { saved[key] = value; },
            onChange() {},
        };
    };
    const notice = start(settings(), { version: '0.2.6', existing: true });
    assert.equal(notice.active(), true, code + ': announcement must be active');
    const texts = drawNotice(notice);
    const title = texts.find(item => item.y === 88);
    assert.ok(title, code + ': missing title');
    assert.equal(title.value, catalog['Notification System Updated'], code + ': title translation');

    const body = texts.filter(item => item.y >= 154 && item.y < 400);
    assert.ok(body.length > 0, code + ': missing body lines');
    const expectedBody = normalized([
        catalog['Notifications in BMRMODZ apps have been updated.'],
        catalog['To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.']
    ].join(' '));
    assert.equal(normalized(body.map(item => item.value).join(' ')), expectedBody, code + ': body translations');
    const lastLine = body[body.length - 1];
    assert.ok(lastLine.y <= 390, code + ': last text line ' + lastLine.y + ' exceeds body bottom 390');
    const button = texts.find(item => item.y > 400);
    assert.ok(button, code + ': missing button');
    assert.equal(button.value, catalog['Got it'], code + ': Got it button translation');
}

console.log('app-update-manager notification announcement translations and layout checks passed for all 21 languages.');
