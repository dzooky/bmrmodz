'use strict';

// Pure navigation state for the offline catalog browser in Repo Explorer.
// It only reads the catalog provider; it has no Updater or network access.
// Category selections and the sort choice survive navigation, back and
// leaving/reopening the Catalog; they reset only by explicit user action.

const {
    DEFAULT_FILTERS,
    isCategoryId,
    normalizeFilters,
    toggleCategory
} = require('./categories');
const { DEFAULT_SORT, isSortId } = require('./sorting');

function create(catalog) {
    if (!catalog || typeof catalog.getRepository !== 'function' || typeof catalog.getApplication !== 'function') {
        throw new Error('browser needs a catalog provider');
    }

    function root() {
        return {
            name: 'repositories',
            repositoryKey: null,
            applicationKey: null,
            enabledCategories: DEFAULT_FILTERS.slice(),
            sort: DEFAULT_SORT
        };
    }

    let state = root();

    function current() {
        return {
            name: state.name,
            repositoryKey: state.repositoryKey,
            applicationKey: state.applicationKey,
            enabledCategories: state.enabledCategories.slice(),
            sort: state.sort
        };
    }

    function set(next) {
        state = {
            name: next.name,
            repositoryKey: next.repositoryKey,
            applicationKey: next.applicationKey,
            enabledCategories: state.enabledCategories.slice(),
            sort: state.sort
        };
        return current();
    }

    return {
        state: current,
        reset() {
            return set(root());
        },
        toggleCategoryFilter(categoryId) {
            if (!isCategoryId(categoryId)) return current();
            state = Object.assign({}, state, {
                enabledCategories: toggleCategory(state.enabledCategories, categoryId)
            });
            return current();
        },
        setEnabledCategories(filters) {
            if (!Array.isArray(filters)) return current();
            state = Object.assign({}, state, { enabledCategories: normalizeFilters(filters) });
            return current();
        },
        setSort(sortId) {
            if (!isSortId(sortId)) return current();
            state = Object.assign({}, state, { sort: sortId });
            return current();
        },
        openApplications(repositoryKey) {
            const key = repositoryKey === undefined || repositoryKey === null ? state.repositoryKey : repositoryKey;
            if (!catalog.getRepository(key)) return current();
            return set({ name: 'applications', repositoryKey: key, applicationKey: null });
        },
        openApplication(applicationKey) {
            const app = catalog.getApplication(applicationKey);
            if (!app || !catalog.getRepository(app.repositoryKey)) return current();
            return set({ name: 'application', repositoryKey: app.repositoryKey, applicationKey: app.key });
        },
        back() {
            if (state.name === 'applications') return set(root());
            if (state.name === 'application') {
                return set({ name: 'applications', repositoryKey: state.repositoryKey, applicationKey: null });
            }
            return current();
        }
    };
}

module.exports = { create: create };
