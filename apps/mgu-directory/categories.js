'use strict';

// Stable repository category identifiers and filter order. Display text is
// translated in translations.js using keys derived from the stable IDs.
// Categories are multi-select toggles: all are enabled by default.

const { CATEGORY_EMOJI } = require('./emoji-icons');

const CATEGORY_IDS = Object.freeze([
    'instrument_cluster_hud',
    'driving_data_diagnostics',
    'media_streaming',
    'games',
    'vehicle_functions'
]);

const CATEGORIES = Object.freeze({
    instrument_cluster_hud: Object.freeze({
        id: 'instrument_cluster_hud',
        text: 'Instrument Cluster & HUD',
        key: 'category.instrument_cluster_hud',
        emoji: CATEGORY_EMOJI.instrument_cluster_hud
    }),
    driving_data_diagnostics: Object.freeze({
        id: 'driving_data_diagnostics',
        text: 'Driving Data & Diagnostics',
        key: 'category.driving_data_diagnostics',
        emoji: CATEGORY_EMOJI.driving_data_diagnostics
    }),
    media_streaming: Object.freeze({
        id: 'media_streaming',
        text: 'Media & Streaming',
        key: 'category.media_streaming',
        emoji: CATEGORY_EMOJI.media_streaming
    }),
    games: Object.freeze({
        id: 'games',
        text: 'Games',
        key: 'category.games',
        emoji: CATEGORY_EMOJI.games
    }),
    vehicle_functions: Object.freeze({
        id: 'vehicle_functions',
        text: 'Vehicle Functions',
        key: 'category.vehicle_functions',
        emoji: CATEGORY_EMOJI.vehicle_functions
    })
});

const FILTERS = Object.freeze(CATEGORY_IDS.map(id => CATEGORIES[id]));
const DEFAULT_FILTERS = Object.freeze(CATEGORY_IDS.slice());

function isCategoryId(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(CATEGORIES, id);
}

function categoryMeta(id) {
    return isCategoryId(id) ? CATEGORIES[id] : null;
}

// Returns the enabled categories in canonical order without duplicates.
// A non-array value falls back to all categories enabled; an empty array means
// every category is disabled.
function normalizeFilters(filters) {
    if (!Array.isArray(filters)) return DEFAULT_FILTERS.slice();
    const selected = new Set();
    filters.forEach(id => {
        if (isCategoryId(id)) selected.add(id);
    });
    return CATEGORY_IDS.filter(id => selected.has(id));
}

function toggleCategory(filters, categoryId) {
    const current = normalizeFilters(filters);
    if (!isCategoryId(categoryId)) return current;
    if (current.indexOf(categoryId) >= 0) return current.filter(id => id !== categoryId);
    return normalizeFilters(current.concat(categoryId));
}

function matchesCategories(repository, filters) {
    if (!repository || !Array.isArray(repository.categories)) return false;
    const selected = normalizeFilters(filters);
    if (selected.length === 0) return false;
    return selected.some(id => repository.categories.indexOf(id) >= 0);
}

function filterRepositories(repositories, filters) {
    if (!Array.isArray(repositories)) return [];
    const selected = normalizeFilters(filters);
    if (selected.length === 0) return [];
    return repositories.filter(repository => matchesCategories(repository, selected));
}

function displayText(id, translate) {
    const meta = categoryMeta(id);
    if (!meta) return '';
    const value = typeof translate === 'function' ? translate(meta.key) : meta.key;
    return value === meta.key ? meta.text : value;
}

module.exports = {
    CATEGORY_IDS,
    CATEGORIES,
    FILTERS,
    DEFAULT_FILTERS,
    isCategoryId,
    categoryMeta,
    normalizeFilters,
    toggleCategory,
    matchesCategories,
    filterRepositories,
    displayText
};
