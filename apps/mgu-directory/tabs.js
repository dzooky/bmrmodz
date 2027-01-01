'use strict';

// Tab selection rules for the main screens. Selecting Catalog from another tab
// opens the Catalog root; selecting the active Catalog tab while inside a
// Catalog detail also returns to the Catalog root.

const INFO = 0;
const CATALOG = 1;
const SETTINGS = 2;
const ADD_REPO = 3;
const ABOUT = 4;

function selectTab(page, index) {
    if (!Number.isInteger(index) || index < INFO || index > ABOUT) return null;
    if (index === page) {
        if (index === CATALOG) return { page: page, resetCatalog: true };
        return null;
    }
    return { page: index, resetCatalog: index === CATALOG };
}

module.exports = {
    INFO: INFO,
    CATALOG: CATALOG,
    SETTINGS: SETTINGS,
    ADD_REPO: ADD_REPO,
    ABOUT: ABOUT,
    select: selectTab
};
