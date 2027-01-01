'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const Module = require('module');
const path = require('path');

function loadLanguage() {
    const original = Module._load;
    Module._load = function (request, parent, isMain) {
        if (parent && parent.filename === path.join(__dirname, 'language.js')) {
            if (request === './kit/i18n') return require('../../kit/runtime/i18n');
            if (request === './kit/idrive-language') return require('../../kit/runtime/idrive-language');
        }
        return original.call(this, request, parent, isMain);
    };
    try { return require('./language'); }
    finally { Module._load = original; }
}

const Language = loadLanguage();
const app = require('./app.json');

function fakeContext(preference) {
    const listeners = [];
    let value = preference || 'auto';
    const languageItem = { options: app.settings.find(s => s.key === 'language').options.map(option => option.slice()) };
    const settings = {
        item(key) {
            assert.equal(key, 'language');
            return languageItem;
        },
        get(key) { return key === 'language' ? value : undefined; },
        set(key, next) {
            if (key === 'language') value = next;
            listeners.forEach(fn => fn(key));
        },
        onChange(fn) { listeners.push(fn); }
    };
    let signalHandlers = null;
    const ctx = {
        settings,
        log: { info() {}, warn() {} },
        signals: {
            watch(iface, instance, handlers, log) {
                assert.equal(iface, 'de.bmw.infotainment.hmi.hmicontext.HMIContext');
                assert.equal(instance, 'HMI_CID');
                assert.equal(typeof log.warn, 'function');
                signalHandlers = handlers;
                return Promise.resolve();
            }
        },
        emitHmiLanguage(value) {
            assert.ok(signalHandlers, 'HMIContext watch not registered');
            signalHandlers.currentDisplayLanguage(value);
        }
    };
    return { ctx, settings };
}

const { ctx, settings } = fakeContext('auto');
const language = Language.start(ctx);
assert.equal(language(), 'en');
assert.equal(settings.item('language').options.find(option => option[0] === 'auto')[1].includes(' (auto)'), true);
ctx.emitHmiLanguage('SLOWAKISCH');
assert.equal(language(), 'sk');
assert.equal(settings.get('language'), 'auto');
assert.equal(settings.item('language').options.find(option => option[0] === 'auto')[1].includes(' (auto)'), true);
settings.set('language', 'de');
assert.equal(language(), 'de');
ctx.emitHmiLanguage('POLNISCH');
assert.equal(language(), 'de', 'manual language overrides HMI language');
settings.set('language', 'auto');
assert.equal(language(), 'pl');
ctx.emitHmiLanguage('SPANISCH__US');
assert.equal(language(), 'es');

console.log('ok - Repo Explorer language setting');
console.log('all language tests passed');
