'use strict';

// Repository sorting options, using the same interaction model as MGU Store's
// sort panel. Sort keys are stable internal IDs; display text is translated
// in translations.js using keys derived from those IDs.

const DEFAULT_SORT = 'default';

const SORT_OPTIONS = Object.freeze([
    Object.freeze({ id: 'default', text: 'Default', key: 'sort.default' }),
    Object.freeze({ id: 'updated', text: 'Updated', key: 'sort.updated' }),
    Object.freeze({ id: 'alphabetical', text: 'Alphabetical', key: 'sort.alphabetical' }),
    Object.freeze({ id: 'stars', text: 'Stars', key: 'sort.stars' })
]);

const SORT_IDS = Object.freeze(SORT_OPTIONS.map(option => option.id));

function isSortId(id) {
    return typeof id === 'string' && SORT_IDS.indexOf(id) >= 0;
}

function sortMeta(id) {
    if (!isSortId(id)) return null;
    return SORT_OPTIONS.find(option => option.id === id) || null;
}

function displayText(id, translate) {
    const meta = sortMeta(id);
    if (!meta) return '';
    const value = typeof translate === 'function' ? translate(meta.key) : meta.key;
    return value === meta.key ? meta.text : value;
}

function updatedTime(repository) {
    if (!repository || typeof repository.updatedAt !== 'string' || !repository.updatedAt.trim()) return null;
    const value = Date.parse(repository.updatedAt);
    return Number.isFinite(value) ? value : null;
}

function starsValue(repository, starsByKey) {
    if (!repository) return null;
    let value;
    if (starsByKey && typeof starsByKey === 'object') {
        // Automatic GitHub stars are the source of truth; never fall back to a
        // static catalog value when a star lookup map is supplied.
        value = Object.prototype.hasOwnProperty.call(starsByKey, repository.key) ? starsByKey[repository.key] : null;
    } else {
        value = repository.stars;
    }
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function titleValue(repository) {
    if (!repository || typeof repository.title !== 'string' || !repository.title.trim()) return null;
    return repository.title.trim();
}

function compareTitles(a, b) {
    const left = titleValue(a);
    const right = titleValue(b);
    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left.localeCompare(right, undefined, { sensitivity: 'base', numeric: true });
}

function sortRepositories(repositories, sortId, starsByKey) {
    const list = Array.isArray(repositories) ? repositories.slice() : [];
    const id = isSortId(sortId) ? sortId : DEFAULT_SORT;
    if (id === DEFAULT_SORT || list.length < 2) return list;
    const decorated = list.map((repository, index) => ({ repository: repository, index: index }));
    decorated.sort((left, right) => {
        const a = left.repository;
        const b = right.repository;
        let difference = 0;
        if (id === 'updated') {
            const ta = updatedTime(a);
            const tb = updatedTime(b);
            if (ta === null && tb === null) difference = 0;
            else if (ta === null) difference = 1;
            else if (tb === null) difference = -1;
            else difference = tb - ta;
        } else if (id === 'alphabetical') {
            difference = compareTitles(a, b);
        } else if (id === 'stars') {
            const sa = starsValue(a, starsByKey);
            const sb = starsValue(b, starsByKey);
            if (sa === null && sb === null) difference = 0;
            else if (sa === null) difference = 1;
            else if (sb === null) difference = -1;
            else difference = sb - sa;
        }
        if (difference !== 0) return difference;
        return left.index - right.index;
    });
    return decorated.map(entry => entry.repository);
}

module.exports = {
    DEFAULT_SORT,
    SORT_IDS,
    SORT_OPTIONS,
    isSortId,
    sortMeta,
    displayText,
    updatedTime,
    starsValue,
    sortRepositories
};
