'use strict';

// Stable repository/application label identifiers and their English display
// text. Translations live in translations.js keyed by the display text.

const { LABEL_EMOJI } = require('./emoji-icons');

const LABEL_IDS = Object.freeze([
    'app',
    'root_tool',
    'changes_car',
    'internet',
    'car_tested',
    'not_car_tested',
    'unknown_test',
    'no_source'
]);

const LABELS = Object.freeze({
    app: Object.freeze({ text: 'App', emoji: LABEL_EMOJI.app }),
    root_tool: Object.freeze({ text: 'Root tool', emoji: LABEL_EMOJI.root_tool }),
    changes_car: Object.freeze({ text: 'Changes car', emoji: LABEL_EMOJI.changes_car }),
    internet: Object.freeze({ text: 'Internet', emoji: LABEL_EMOJI.internet }),
    car_tested: Object.freeze({ text: 'Car tested', emoji: LABEL_EMOJI.car_tested }),
    not_car_tested: Object.freeze({ text: 'Not car tested', emoji: LABEL_EMOJI.not_car_tested }),
    unknown_test: Object.freeze({ text: 'Testing unknown', emoji: LABEL_EMOJI.unknown_test }),
    no_source: Object.freeze({ text: 'No source', emoji: LABEL_EMOJI.no_source })
});

function isLabelId(id) {
    return typeof id === 'string' && Object.prototype.hasOwnProperty.call(LABELS, id);
}

module.exports = { LABEL_IDS, LABELS, isLabelId };
