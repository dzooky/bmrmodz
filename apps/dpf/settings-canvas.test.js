'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
const duration = app.settings.find(setting => setting.key === 'notificationDuration');
const sheet = require('../../kit/runtime/sheet');
const canvasKit = require('../../kit/runtime/canvas');
const i18n = require('../../kit/runtime/i18n');
const fonts = require('../../kit/runtime/fonts');
const translations = require('./translations');
const notificationConfig = require('./notification-config');

const moduleContext = {
    module: { exports: {} },
    require(name) {
        if (name === './kit/sheet') return sheet;
        if (name === './kit/canvas') return canvasKit;
        if (name === './kit/i18n') return i18n;
        throw new Error('Unexpected import: ' + name);
    }
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'settings-canvas.js'), 'utf8'), moduleContext);
const createSettingsCanvas = moduleContext.module.exports;

const theme = { bg: '#101010', text: '#ffffff', dim: '#bbbbbb', sel: '#e1001a', accent: '#4488ff' };
const DISPLAY = { width: 1600, height: 520 };

function textWidth(value, size, options) {
    const text = String(value);
    const font = fonts.get(((options && options.font) || 'label'), size, text);
    return font ? fonts.measure(font, text) * (size / font.size) : text.length * size * 0.55;
}

function createCanvas() {
    const view = {
        extra: 0, scroll: false,
        texts: [], roundRects: [], targets: {}, targetList: [], targetKeys: [],
        clear() { return this; },
        roundRect(x, y, w, h, radius, color) {
            this.roundRects.push({ x, y, w, h, radius, color });
            return this;
        },
        strokeRoundRect() { return this; },
        clip() { return this; },
        noclip() { return this; },
        circle() { return this; },
        line() { return this; },
        text(value, x, y, size, color, options) {
            this.texts.push({ value: String(value), x, y, size, color, options: options || {} });
            return textWidth(value, size, options);
        },
        textWidth,
        target(x, y, w, h, run, key, priority) {
            assert.ok(!this.targets[key], 'duplicate target key ' + key);
            const target = { x, y, w, h, run, key, priority };
            this.targets[key] = target;
            this.targetList.push(target);
            this.targetKeys.push(key);
        }
    };
    return view;
}

function createSettings(overrides) {
    const values = {};
    for (const setting of app.settings) values[setting.key] = setting.default;
    Object.assign(values, overrides || {});
    const setCalls = [];
    const cycled = [];
    return {
        schema: app.settings,
        values,
        actionStatus: {},
        setCalls,
        cycled,
        get(key) { return values[key]; },
        set(key, value) { values[key] = value; setCalls.push([key, value]); },
        shown(setting) {
            if (!setting || setting.hidden) return false;
            if (!setting.when) return true;
            return Object.keys(setting.when).every(key => [].concat(setting.when[key]).indexOf(values[key]) >= 0);
        },
        display(key) {
            const setting = app.settings.find(entry => entry.key === key);
            const value = values[key];
            if (!setting) return String(value);
            if (setting.type === 'action') return setting.hint || '';
            if (setting.type === 'choice') {
                const option = (setting.options || []).find(entry => entry[0] === value);
                return option ? option[1] : String(value);
            }
            if (setting.type === 'bool') return value ? 'On' : 'Off';
            return String(value);
        },
        cycle(key) {
            const setting = app.settings.find(entry => entry.key === key);
            cycled.push(key);
            if (!setting || setting.type === 'action' || setting.type === 'bool') return;
            const options = setting.type === 'choice' ? setting.options.map(option => option[0]) : setting.steps || [];
            const index = options.indexOf(values[key]);
            if (options.length) values[key] = options[(index + 1) % options.length];
        }
    };
}

function baseSettings(overrides) {
    return createSettings(Object.assign({
        language: 'auto',
        cluster6wbAvailable: true,
        hudAvailable: true,
        notificationTestAvailable: true,
        regenCluster: true,
        regenHud: false,
        notificationDuration: '3'
    }, overrides || {}));
}

function render(settings) {
    let closed = 0;
    const page = createSettingsCanvas(settings, app.version, () => { closed++; });
    const canvas = createCanvas();
    page.draw(canvas, theme);
    return { page, canvas, closed: () => closed };
}

function buttonColor(canvas, key) {
    const target = canvas.targets[key];
    assert.ok(target, 'missing button target ' + key);
    const rect = canvas.roundRects.find(entry => entry.x === target.x && entry.y === target.y &&
        entry.w === target.w && entry.h === target.h && typeof entry.color === 'string');
    assert.ok(rect, 'missing button background ' + key);
    return rect.color;
}

assert.equal(duration.hidden, true, 'legacy notification duration must be hidden');
for (const key of ['regenCluster', 'regenHud']) {
    const legacy = app.settings.find(setting => setting.key === key);
    assert.ok(legacy, 'legacy setting must stay for migration: ' + key);
    assert.equal(legacy.hidden, true, 'legacy target setting must be hidden: ' + key);
}

// Notification Center owns target/duration settings; DPF Settings no longer renders the old controls.
const initial = baseSettings();
const initialView = render(initial);
assert.ok(!Object.keys(initialView.canvas.targets).some(key => key.startsWith('notification-duration-')),
    'legacy inline duration selector must not be rendered');
assert.ok(!initialView.canvas.texts.some(entry => entry.value === 'Notification display duration'),
    'legacy duration row label must not be rendered');
assert.ok(!Object.keys(initialView.canvas.targets).includes('settings-row-regenCluster'),
    'legacy cluster toggle must not be rendered');
assert.ok(!Object.keys(initialView.canvas.targets).includes('settings-row-regenHud'),
    'legacy HUD toggle must not be rendered');

// The remaining rows keep their existing row behavior (sub-list and action).
const other = baseSettings({ language: 'sk' });
const otherView = render(other);
assert.ok(otherView.canvas.targets['settings-row-regenNotificationTest'], 'preview action row must remain');
otherView.canvas.targets['settings-row-regenNotificationTest'].run();
assert.deepEqual(other.cycled, ['regenNotificationTest'], 'action row must keep triggering its action');
otherView.canvas.targets['settings-row-language'].run();
const languageOpen = createCanvas();
otherView.page.draw(languageOpen, theme);
assert.ok(languageOpen.texts.some(entry => entry.value === 'Back'), 'language sub-list must open');
assert.ok(languageOpen.texts.some(entry => entry.value === 'Deutsch'), 'language options must render');

// Every supported language renders the remaining settings without truncation or overflow.
for (const code of Object.keys(translations)) {
    i18n.setRuntimeTranslations(translations[code]);
    const languageCanvas = render(baseSettings()).canvas;
    assert.ok(!languageCanvas.texts.some(entry => entry.value === translations[code][duration.label]),
        code + ' legacy duration row must stay hidden');
    for (const text of languageCanvas.texts) {
        assert.ok(!text.value.endsWith('...'), code + ' must not truncate visible text: ' + text.value);
    }
    for (const target of languageCanvas.targetList) {
        assert.ok(target.x >= 0 && target.x + target.w <= DISPLAY.width, code + ' button must fit display width');
        assert.ok(target.y >= 0 && target.y + target.h <= DISPLAY.height, code + ' button must fit display height');
    }
}
i18n.setRuntimeTranslations(null);

// Source wiring keeps the DPF-local settings canvas and legacy pacing lookup only.
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.match(main, /const createSettingsCanvas = require\('\.\/settings-canvas'\);/);
assert.match(main, /const notificationDurationSeconds = \(\) => ctx\.settings\.get\('notificationDuration'\);/);
assert.match(main, /notificationConfig\.durationMs\(notificationDurationSeconds\(\)\)/);
assert.ok(!main.includes("require('./kit/settings-canvas')"),
    'DPF Settings must keep using the app-local settings canvas');

console.log('DPF legacy notification settings hidden; remaining settings canvas behavior PASS');
