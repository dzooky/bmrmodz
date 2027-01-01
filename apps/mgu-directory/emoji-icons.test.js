'use strict';

const assert = require('assert').strict || require('assert');
const fs = require('fs');
const path = require('path');
const emojiIcons = require('./emoji-icons');
const { LABEL_IDS, LABELS } = require('./labels');
const { CATEGORY_IDS, CATEGORIES } = require('./categories');
const { Canvas } = require('../../kit/runtime/canvas');

const EXPECTED_LABELS = {
  app: '📱',
  root_tool: '🔧',
  changes_car: '🚗',
  internet: '🌐',
  car_tested: '✅',
  not_car_tested: '🚫',
  unknown_test: '❔',
  no_source: '📦'
};

const EXPECTED_CATEGORIES = {
  instrument_cluster_hud: '🖥️',
  driving_data_diagnostics: '📊',
  media_streaming: '🎵',
  games: '🎮',
  vehicle_functions: '🚗'
};

function render(draw) {
  const cv = new Canvas(24, 24);
  cv.clear([0, 0, 0, 0]);
  draw(cv);
  let pixels = 0;
  let maxChroma = 0;
  for (let i = 0; i < cv.d.length; i += 4) {
    if (cv.d[i + 3] === 0) continue;
    pixels++;
    const r = cv.d[i], g = cv.d[i + 1], b = cv.d[i + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    if (chroma > maxChroma) maxChroma = chroma;
  }
  return { pixels: pixels, maxChroma: maxChroma };
}

function main() {
  assert.deepStrictEqual(emojiIcons.LABEL_EMOJI, EXPECTED_LABELS);
  assert.deepStrictEqual(emojiIcons.CATEGORY_EMOJI, EXPECTED_CATEGORIES);
  assert.deepStrictEqual(Object.keys(emojiIcons.LABEL_EMOJI).sort(), LABEL_IDS.slice().sort());
  assert.deepStrictEqual(Object.keys(emojiIcons.CATEGORY_EMOJI).sort(), CATEGORY_IDS.slice().sort());
  for (const id of LABEL_IDS) {
    assert.strictEqual(LABELS[id].emoji, EXPECTED_LABELS[id], 'label emoji mapping: ' + id);
    const rendered = render(cv => emojiIcons.drawLabel(cv, id, 12, 12, 16));
    assert.ok(rendered.pixels >= 20, 'label icon must draw visible pixels: ' + id);
    assert.ok(rendered.maxChroma >= 60, 'label icon must be colorful: ' + id);
  }
  for (const id of CATEGORY_IDS) {
    assert.strictEqual(CATEGORIES[id].emoji, EXPECTED_CATEGORIES[id], 'category emoji mapping: ' + id);
    const rendered = render(cv => emojiIcons.drawCategory(cv, id, 12, 12, 16));
    assert.ok(rendered.pixels >= 20, 'category icon must draw visible pixels: ' + id);
    assert.ok(rendered.maxChroma >= 60, 'category icon must be colorful: ' + id);
  }
  const source = fs.readFileSync(path.join(__dirname, 'emoji-icons.js'), 'utf8');
  assert.ok(source.includes("cv.text('?'"), 'question mark uses the supported font glyph');
  assert.ok(!/cv\.text\([^)]*[\u{1F300}-\u{1FAFF}]/u.test(source), 'emoji code points must not be passed to cv.text');
  assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(source.split('const EMOJI =')[1].split('function drawPhone')[1]),
    'emoji characters are metadata only; drawing uses supported canvas primitives');
  console.log('all emoji-icons tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
