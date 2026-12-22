'use strict';

const assert = require('assert');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');
const registration = require('./store-notify-registration');
const translations = require('./translations');

const HAS_KIT = fs.existsSync(path.join(__dirname, 'kit', 'i18n.js'));
const kitI18n = HAS_KIT ? require('./kit/i18n') : require('../../kit/runtime/i18n');
const { t } = kitI18n;

function loadLanguage() {
    if (HAS_KIT) return require('./language');
    const appDir = __dirname;
    const original = Module._load;
    Module._load = function(request, parent, isMain) {
        if (parent && parent.filename === path.join(appDir, 'language.js')) {
            if (request === './kit/i18n') return require('../../kit/runtime/i18n');
            if (request === './kit/idrive-language') return require('../../kit/runtime/idrive-language');
        }
        return original.call(this, request, parent, isMain);
    };
    try { return require('./language'); }
    finally { Module._load = original; }
}
const Language = loadLanguage();

const FIELDS = [
    'automaticInstall', 'automaticRestart', 'backgroundUpdates', 'cluster6wbAvailable',
    'hudAvailable', 'language', 'message', 'notificationDuration', 'notifyHud',
    'notifyKombi', 'notifyUpdates', 'targets', 'timing'
];

function wait(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

function removeDir(dir) {
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name);
        const stat = fs.lstatSync(file);
        if (stat.isDirectory()) removeDir(file);
        else fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
}

function fakeContext(options) {
    options = options || {};
    const listeners = [];
    const warnings = [];
    let value = options.language || 'auto';
    const codes = ['en'].concat(Object.keys(translations));
    const languageOptions = codes.map(code => [code, code]);
    const settings = {
        values: Object.assign({
            backgroundUpdates: true, notifyUpdates: true, notifyKombi: true, notifyHud: false,
            cluster6wbAvailable: true, hudAvailable: false, notificationDuration: '3'
        }, options.values || {}),
        item(key) {
            assert.equal(key, 'language');
            return { options: languageOptions.map(option => option.slice()) };
        },
        get(key) {
            return key === 'language' ? value : this.values[key];
        },
        set(key, next) {
            if (key === 'language') value = next;
            listeners.forEach(fn => fn(key));
        },
        onChange(fn) { listeners.push(fn); },
        change(key, next) {
            if (key === 'language') value = next;
            else this.values[key] = next;
            listeners.forEach(fn => fn(key));
        }
    };
    let signalHandlers = null;
    const ctx = {
        settings,
        dataDir: options.dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'msn-lang-')),
        log: { info() {}, warn(msg) { warnings.push(msg); } },
        warnings,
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
    return ctx;
}

(async () => {
    // Auto mode follows HMIContext currentDisplayLanguage; subscribers get only
    // effective-language changes, including HMI enum aliases.
    {
        const ctx = fakeContext({ language: 'auto' });
        const language = Language.start(ctx);
        assert.equal(language(), 'en');
        const events = [];
        const unsubscribe = language.subscribe((next, previous) => events.push([next, previous]));

        ctx.emitHmiLanguage('SLOWAKISCH');
        assert.equal(language(), 'sk');
        assert.deepEqual(events, [['sk', 'en']]);
        assert.equal(ctx.settings.get('language'), 'auto');

        ctx.emitHmiLanguage('SLOWAKISCH');
        assert.equal(language(), 'sk');
        assert.equal(events.length, 1, 'unchanged HMI language must not notify');

        ctx.emitHmiLanguage('SPANISCH__US');
        assert.equal(language(), 'es');
        assert.deepEqual(events[events.length - 1], ['es', 'sk']);

        ctx.emitHmiLanguage('KANTONESISCH_SIMPLE');
        assert.equal(language(), 'zh-CN');
        ctx.emitHmiLanguage('FLAEMISCH');
        assert.equal(language(), 'nl');

        // Manual app language overrides HMI; later HMI changes do not alter it.
        ctx.settings.change('language', 'en');
        assert.equal(language(), 'en');
        const manualEvents = events.length;
        ctx.emitHmiLanguage('DEUTSCH');
        assert.equal(language(), 'en');
        assert.equal(events.length, manualEvents, 'manual language must keep precedence');

        // Manual change to another language notifies once; same value does not.
        ctx.settings.change('language', 'de');
        assert.equal(language(), 'de');
        assert.equal(events.length, manualEvents + 1);
        const fixedEvents = events.length;
        ctx.settings.change('language', 'de');
        assert.equal(events.length, fixedEvents, 'unchanged effective language must not notify');

        // Returning to auto applies the current HMI language.
        ctx.settings.change('language', 'auto');
        assert.equal(language(), 'de');
        assert.equal(ctx.settings.get('language'), 'auto');

        const beforeUnsubscribe = events.length;
        unsubscribe();
        ctx.settings.change('language', 'sk');
        assert.equal(language(), 'sk');
        assert.equal(events.length, beforeUnsubscribe, 'unsubscribe must stop notifications');
    }

    // Optional callback form works too and the HMIContext alias SPANISCH maps to es.
    {
        const ctx = fakeContext({ language: 'auto' });
        const events = [];
        const language = Language.start(ctx, (next, previous) => events.push([next, previous]));
        ctx.emitHmiLanguage('SPANISCH');
        assert.equal(language(), 'es');
        assert.deepEqual(events, [['es', 'en']]);
    }

    // End-to-end with the real registration handoff:
    // auto HMI change republishes once, all existing fields remain present,
    // manual choice wins, and unchanged effective language never duplicates.
    {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msn-lang-reg-'));
        const ctx = fakeContext({ language: 'auto', dataDir: dir });
        const language = Language.start(ctx);
        const calls = [];
        const publish = async (directory, token) => {
            calls.push({ directory, token });
            return true;
        };
        registration.create(ctx, language, key => t(key), publish);
        await wait(30);
        const handoff = path.join(dir, 'store-notify-test-request.json');
        let saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
        assert.equal(calls.length, 1);
        assert.equal(saved.settings.language, 'en');
        assert.equal(saved.settings.message, 'Internet connected');
        assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);

        ctx.emitHmiLanguage('SLOWAKISCH');
        await wait(30);
        assert.equal(language(), 'sk');
        assert.equal(calls.length, 2, 'auto HMI language change must resend handoff once');
        saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
        assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);
        assert.equal(saved.settings.language, 'sk');
        assert.equal(saved.settings.message, 'Internet pripojený');

        ctx.emitHmiLanguage('SLOWAKISCH');
        await wait(30);
        assert.equal(calls.length, 2, 'repeated same HMI language must not resend');

        ctx.settings.change('language', 'en');
        await wait(30);
        assert.equal(language(), 'en');
        assert.equal(calls.length, 3, 'manual language change must resend exactly once');
        saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
        assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);
        assert.equal(saved.settings.language, 'en');
        assert.equal(saved.settings.message, 'Internet connected');

        ctx.emitHmiLanguage('DEUTSCH');
        await wait(30);
        assert.equal(language(), 'en');
        assert.equal(calls.length, 3, 'manual language must not resend on HMI change');

        ctx.settings.change('language', 'de');
        await wait(30);
        assert.equal(language(), 'de');
        assert.equal(calls.length, 4);
        saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
        assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);
        assert.equal(saved.settings.language, 'de');
        assert.equal(saved.settings.message, translations.de['Internet connected']);

        ctx.settings.change('language', 'auto');
        await wait(30);
        assert.equal(language(), 'de');
        assert.equal(calls.length, 4, 'auto returning to same effective language must not resend');

        ctx.emitHmiLanguage('POLNISCH');
        await wait(30);
        assert.equal(language(), 'pl');
        assert.equal(calls.length, 5);
        saved = JSON.parse(fs.readFileSync(handoff, 'utf8'));
        assert.deepEqual(Object.keys(saved.settings).sort(), FIELDS);
        assert.equal(saved.settings.language, 'pl');
        assert.equal(saved.settings.message, translations.pl['Internet connected']);
        removeDir(dir);
    }

    console.log('app-update-manager language change handoff tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
