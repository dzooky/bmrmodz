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

assert.equal(duration.default, '3');
assert.deepEqual(duration.options.map(option => option[0]), ['1', '2', '3', '4', '5']);

// All five existing duration options are shown inline in one horizontal row.
const initial = baseSettings();
const initialView = render(initial);
for (const [value] of duration.options) {
    const key = 'notification-duration-' + value;
    const target = initialView.canvas.targets[key];
    assert.ok(target, 'duration option ' + value + ' must be displayed');
    assert.equal(target.w, 150);
    assert.equal(target.h, 44);
}
const optionTargets = duration.options.map(([value]) => initialView.canvas.targets['notification-duration-' + value]);
assert.ok(optionTargets.every(target => target.y === optionTargets[0].y),
    'all duration options must share one horizontal row');
for (let index = 1; index < optionTargets.length; index++) {
    const previous = optionTargets[index - 1];
    assert.equal(optionTargets[index].x - (previous.x + previous.w), 13, 'consistent button gap');
    assert.equal(optionTargets[index].w, previous.w, 'consistent button width');
    assert.equal(optionTargets[index].h, previous.h, 'consistent button height');
}
assert.equal(buttonColor(initialView.canvas, 'notification-duration-3'), theme.sel,
    'selected duration must be highlighted immediately');
for (const value of ['1', '2', '4', '5']) {
    assert.equal(buttonColor(initialView.canvas, 'notification-duration-' + value), '#ffffff18',
        'unselected duration must use the neutral grey button');
}
assert.ok(initialView.canvas.texts.some(entry => entry.value === 'Notification display duration' && entry.size === 28),
    'the existing setting label must be kept');
for (const [, label] of duration.options) {
    assert.ok(initialView.canvas.texts.some(entry => entry.value === label && entry.size === 19 &&
        entry.options.align === 'center'), 'missing duration option label ' + label);
}

// Tapping each option persists through settings.set and the notification code uses that value.
const saved = baseSettings();
const page = createSettingsCanvas(saved, app.version, () => {});
for (const [value] of duration.options) {
    const canvas = createCanvas();
    page.draw(canvas, theme);
    const before = saved.setCalls.length;
    canvas.targets['notification-duration-' + value].run();
    assert.equal(saved.get('notificationDuration'), value, 'selection must persist');
    assert.deepEqual(saved.setCalls.at(-1), ['notificationDuration', value],
        'selection must use the existing settings.set storage path');
    assert.equal(saved.setCalls.length, before + 1, 'one settings write per changed selection');
    assert.equal(notificationConfig.durationMs(saved.get('notificationDuration')), Number(value) * 1000,
        'notification duration must still follow the selected setting');
    const selectedCanvas = createCanvas();
    page.draw(selectedCanvas, theme);
    assert.equal(buttonColor(selectedCanvas, 'notification-duration-' + value), theme.sel,
        'new selection must be highlighted on the next render');
}

// Selecting the same value does not rewrite storage.
const sameValue = baseSettings({ notificationDuration: '3' });
const samePage = createSettingsCanvas(sameValue, app.version, () => {});
const sameCanvas = createCanvas();
samePage.draw(sameCanvas, theme);
const writesBefore = sameValue.setCalls.length;
sameCanvas.targets['notification-duration-3'].run();
assert.equal(sameValue.setCalls.length, writesBefore, 'selecting the current value is a no-op');

// Reopening the application restores the stored selection.
const stored = Object.assign({}, saved.values);
const reopened = createSettings(stored);
const reopenedCanvas = render(reopened).canvas;
assert.equal(buttonColor(reopenedCanvas, 'notification-duration-' + saved.get('notificationDuration')), theme.sel,
    'stored duration must be highlighted after reopening the application');

// Visibility condition remains driven by the existing setting metadata.
const hidden = baseSettings({ notificationTestAvailable: false });
const hiddenCanvas = render(hidden).canvas;
assert.ok(!Object.keys(hiddenCanvas.targets).some(key => key.startsWith('notification-duration-')),
    'duration selector must stay hidden without a notification target');
assert.ok(!hiddenCanvas.texts.some(entry => entry.value === 'Notification display duration'),
    'duration label must stay hidden without a notification target');

// Other settings keep their existing row behavior (toggle, sub-list and action).
const other = baseSettings();
const otherView = render(other);
otherView.canvas.targets['settings-row-regenCluster'].run();
assert.equal(other.get('regenCluster'), false, 'toggle row must keep toggling through settings');
otherView.canvas.targets['settings-row-regenNotificationTest'].run();
assert.deepEqual(other.cycled, ['regenNotificationTest'], 'action row must keep triggering its action');
otherView.canvas.targets['settings-row-language'].run();
const languageOpen = createCanvas();
otherView.page.draw(languageOpen, theme);
assert.ok(languageOpen.texts.some(entry => entry.value === 'Back'), 'language sub-list must open');
assert.ok(languageOpen.texts.some(entry => entry.value === 'Deutsch'), 'language options must render');

// Every supported language renders translated labels without truncation or overflow.
for (const code of Object.keys(translations)) {
    i18n.setRuntimeTranslations(translations[code]);
    const languageCanvas = render(baseSettings()).canvas;
    const expectedOptions = duration.options.map(([, label]) => translations[code][label]);
    const renderedOptions = duration.options.map(([value]) => {
        const target = languageCanvas.targets['notification-duration-' + value];
        const text = languageCanvas.texts.find(entry => entry.style === undefined &&
            entry.options.align === 'center' && entry.size === 19 &&
            Math.abs(entry.x - (target.x + target.w / 2)) < 0.01);
        return text && text.value;
    });
    assert.deepEqual(renderedOptions, expectedOptions, code + ' duration options must be localized');
    assert.ok(languageCanvas.texts.some(entry => entry.value === translations[code][duration.label]),
        code + ' duration setting label must be localized');
    for (const text of languageCanvas.texts) {
        assert.ok(!text.value.endsWith('...'), code + ' must not truncate visible text: ' + text.value);
    }
    for (const target of languageCanvas.targetList) {
        assert.ok(target.x >= 0 && target.x + target.w <= DISPLAY.width, code + ' button must fit display width');
        assert.ok(target.y >= 0 && target.y + target.h <= DISPLAY.height, code + ' button must fit display height');
    }
    const first = languageCanvas.targets['notification-duration-1'];
    const last = languageCanvas.targets['notification-duration-5'];
    assert.ok(first.x >= 40 && last.x + last.w <= 1560, code + ' duration buttons must fit inside the row');
    const label = languageCanvas.texts.find(entry => entry.size === 28 && entry.y > 300 && entry.value === translations[code][duration.label]);
    assert.ok(label, code + ' duration label must be fully visible');
    const measuredLabel = textWidth(label.value, 28);
    assert.ok(label.x + measuredLabel < first.x - 16, code + ' label must not overlap the duration buttons');
}
i18n.setRuntimeTranslations(null);

// Source wiring uses the DPF-local selector and keeps the existing duration lookup.
const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
assert.match(main, /const createSettingsCanvas = require\('\.\/settings-canvas'\);/);
assert.match(main, /const notificationDurationSeconds = \(\) => ctx\.settings\.get\('notificationDuration'\);/);
assert.match(main, /notificationConfig\.durationMs\(notificationDurationSeconds\(\)\)/);
assert.ok(!main.includes("require('./kit/settings-canvas')"),
    'DPF Settings must use the app-local inline duration selector');

console.log('DPF inline notification duration selector passed');
