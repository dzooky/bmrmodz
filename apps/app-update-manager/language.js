'use strict';

const { t, setRuntimeTranslations } = require('./kit/i18n');
const idriveLanguage = require('./kit/idrive-language');
const catalogs = require('./translations');

function start(ctx, onChange) {
    const { settings, log } = ctx;
    const languageSetting = settings.item('language');
    const languages = languageSetting.options.map(option => option.slice());
    const listeners = [];
    let detected = 'en';
    let language = 'en';
    let previousLanguage = null;
    let notifiedLanguage = null;
    if (typeof onChange === 'function') listeners.push(onChange);

    function apply() {
        const previous = previousLanguage;
        const preference = settings.get('language');
        const requested = preference === 'auto' ? detected : preference;
        const catalog = Object.prototype.hasOwnProperty.call(catalogs, requested) ? catalogs[requested] : null;
        language = catalog ? requested : 'en';
        setRuntimeTranslations(catalog);
        languageSetting.options = languages.map(([code, label]) =>
            code === detected ? ['auto', label + ' (' + t('Auto').toLowerCase() + ')'] : [code, label]);
        if (preference === detected && settings.get('language') !== 'auto') {
            settings.set('language', 'auto');
        }
        previousLanguage = language;
        if (previous === null || previous === language || language === notifiedLanguage) return;
        notifiedLanguage = language;
        const changed = listeners.slice();
        for (const listener of changed) {
            try { listener(language, previous); } catch (_) {}
        }
    }

    apply();
    settings.onChange(key => {
        if (key === 'language') apply();
    });
    try {
        idriveLanguage.watch(ctx, value => {
            detected = value;
            apply();
        });
    } catch (error) {
        log.warn('App Update Manager language detection: ' + String(error && error.message || error));
    }
    function current() { return language; }
    current.subscribe = function(listener) {
        if (typeof listener !== 'function') return function() {};
        listeners.push(listener);
        let active = true;
        return function() {
            if (!active) return;
            active = false;
            const index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
        };
    };
    return current;
}

module.exports = { start };
