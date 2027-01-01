'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const translations = require('./translations');
const required = [
  'Show notification message',
  'One notification test button follows equipment and enabled targets',
  'Notification display duration', '1 second', '2 seconds', '3 seconds', '4 seconds', '5 seconds',
  'Also show regeneration alerts on the head-up display',
  'Notification targets, display duration and 800 °C gauge',
  'Adaptive soot and ash gauge scales',
  'Background regeneration notifications',
  'Supports B57 and B47 DDE with validated soot, ash and distances.',
  'Regeneration status and advanced detail are verified on B57 only.',
  'Additional B47 measurements are not verified yet',
  'Soot, ash and regeneration distances are available in Overview',
  'DISTANCE TO AVG REGEN',
  'Countdown to average; +km after average',
  'B47 core gauges with automatic DDE detection',
  'Started alert translated into all languages',
  'New Started alert on regeneration begin',
  'Cluster notification settings require detected 6WB',
  'Four alerts: Requested (yellow), Started and In Progress (red), Finished (green)',
  'Run',
  'Language selection aligned with OSA',
  'Language handling now uses the OSA controller',
  'Correct Settings text after repeated page renders',
  'Install required Data Tool version for DPF testing',
  "Data Tool read", "Data Tool error", "TASU read", "TASU error",
  "Separate Data Tool and TASU read diagnostics",
  "Diagnostics",
  "DPF DIAGNOSTICS",
  "Diagnostic checks are passive",
  "TASU connection",
  "Data Tool connection",
  "Selected transport",
  "DDE identification",
  "DDE index",
  "Last DDE read",
  "Last DID",
  "Last issue",
  "Not checked",
  "Checking",
  "Responding",
  "Unavailable",
  "No response",
  "Negative response",
  "Identified",
  "Unsupported DDE",
  "Failed",
  "Ready",
  "Legacy TASU",
  "None",
  "TASU unavailable",
  "DDE did not respond",
  "DDE identification failed",
  "Data Tool request failed",
  "Unexpected data length",
  "Built-in DPF connection diagnostics",
  'Longer Data Tool response window for DDE identification',
  'DDE recovery', 'Retrying', 'Recovered',
  'Retry DDE identification after TASU rejection',
  'Avoid competing TASU sessions during Data Tool reads',
  'Restore direct TASU communication without Data Tool',
  'Use Data Tool (experimental)',
  'Experimental Data Tool reads with automatic fallback',
  'English (auto) language value readability',
  'Run button translated into all languages',
  'Additional translations and Detail text sizing',
  'Compare soot with Data Tool', 'Manual soot comparison via Data Tool',
  'Soot comparison', 'Difference', 'Sample age',
  'Compare all DPF data with Data Tool', 'Manual comparison of all DPF data via Data Tool',
  'Data comparison', 'All DPF data comparison via Data Tool', 'Incomplete', 'Correct data comparison result status',
  'Complete missing reference data during manual comparison', 'Manual comparison using scheduler cache',
  'Support BMRMODZ', 'Ko-fi support QR code in About',
  'Safer B57 regeneration status and stale value display',
  'Consistent navigation titles and clearer stale data indicators',
  'TEMP BEFORE DPF',
  'Regeneration completed successfully',
  'Regeneration interrupted',
  'Successful and interrupted regeneration results',
  'Safer regeneration completion check',
  'Notification targets and duration are now managed in Notification Center.',
  'Notifications can now be switched on or off with one setting.',
  'Removed the Reload Equipment action; equipment detection still refreshes automatically.',
  'Vehicle equipment detection now uses Background Tool.',
  'Notification System Updated',
  'Notifications in BMRMODZ apps have been updated.',
  'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
  'Got it',
  'Added a one-time notice about the new notification system.',
  'Updated the notification system announcement text.',
  'Previous page',
  'Next page'
];

test('all 21 non-English DPF locales have aligned nonempty translations', () => {
  const codes = Object.keys(translations);
  assert.equal(codes.length, 21);
  const reference = Object.keys(translations.sk).sort();
  for (const code of codes) {
    const catalog = translations[code];
    assert.deepEqual(Object.keys(catalog).sort(), reference, code + ' keys differ');
    for (const key of reference) {
      assert.equal(typeof catalog[key], 'string', code + ': ' + key);
      assert.ok(catalog[key].trim(), code + ': ' + key);
    }
    for (const key of required) {
      assert.ok(catalog[key], code + ' missing ' + key);
      assert.notEqual(catalog[key], key, code + ' untranslated ' + key);
    }
  }
});

test('navigation tabs and card titles use consistent uppercase localized labels', () => {
  const keys = ['Overview', 'Detail', 'Settings', 'About', 'REGENERATION', 'DPF DETAIL', "WHAT'S NEW",
    'Soot mass', 'Ash mass', 'Since last regen', 'Avg regen interval',
    'Soot mass (measured)', 'Soot mass (calculated)', 'TEMP BEFORE DPF', 'PRESSURE BEFORE DPF',
    'TEMPERATURE BEFORE DPF', 'AVG TEMP DURING REGEN', 'SUCCESSFUL REGENERATIONS',
    'EST. FILTER DISTANCE LEFT', 'ENGINE TIME SINCE REGEN', 'TOTAL REGEN TIME',
    'DIFFERENTIAL PRESSURE', 'REGENERATION PERMISSION', 'STALE', 'AVG STALE'];
  for (const code of Object.keys(translations)) {
    for (const key of keys) {
      const value = translations[code][key];
      assert.ok(value, code + ' missing ' + key);
      assert.equal(value, value.toUpperCase(), code + ' not uppercase: ' + key + ' = ' + value);
    }
    assert.equal(translations[code]['TEMP BEFORE DPF'], translations[code]['TEMPERATURE BEFORE DPF'],
      code + ' TEMP BEFORE DPF must reuse the existing localized title');
  }
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.match(main, /const TABS = \['OVERVIEW', 'DETAIL', 'SETTINGS', 'ABOUT'\]/);
  assert.ok(main.includes("massGauge('SOOT', 'SOOT MASS'"));
  assert.ok(main.includes("massGauge('ASH', 'ASH MASS'"));
  assert.ok(main.includes("translate('SINCE LAST REGEN')"));
  assert.ok(main.includes("'SOOT MASS (MEASURED)'") && main.includes("'SOOT MASS (CALCULATED)'"));
});

test('Slovak and Czech translations use natural localized wording', () => {
  assert.equal(translations.sk['EST. FILTER DISTANCE LEFT'], 'ODHAD ZOSTÁVAJÚCEJ VZDIALENOSTI FILTRA');
  assert.equal(translations.cs['EST. FILTER DISTANCE LEFT'], 'ODHAD ZBÝVAJÍCÍ VZDÁLENOSTI FILTRU');
  assert.equal(translations.sk['Notification display duration'], 'Trvanie zobrazenia notifikácie');
  assert.equal(translations.cs['Notification display duration'], 'Doba zobrazení oznámení');
  assert.equal(translations.sk['Regeneration completed successfully'], 'Regenerácia úspešne ukončená');
  assert.equal(translations.sk['Regeneration interrupted'], 'Regenerácia prerušená');
  assert.equal(translations.sk['Feedback QR codes in About'], 'QR kódy na spätnú väzbu v časti O aplikácii');
  assert.equal(translations.cs['Feedback QR codes in About'], 'QR kódy pro zpětnou vazbu v části O aplikaci');
  assert.ok(!/\bAbout\b/.test(translations.sk['Ko-fi support QR code in About']));
  assert.ok(!/\bAbout\b/.test(translations.cs['Ko-fi support QR code in About']));
  assert.ok(!/\bSettings\b/.test(translations.sk['Correct Settings text after repeated page renders']));
  assert.ok(translations.sk['Soot, ash and regeneration distances are available in Overview'].includes('v prehľade'));
  assert.ok(translations.cs['Soot, ash and regeneration distances are available in Overview'].includes('v přehledu'));
});

test('new Detail B47 texts pass through localization', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(!/Additional B47 measurements are not verified yet'[^;]+literal: true/s.test(main));
  assert.match(main, /page === 'detail' && \(size === 18 \|\| opts\.align === 'right'\)/);
});

test('selected Settings language uses readable type size', () => {
  const sheet = fs.readFileSync(path.join(__dirname, '../../kit/runtime/sheet.js'), 'utf8');
  assert.match(sheet, /row\.key === 'language' \? 32 : 26/);
  assert.match(sheet, /key: s\.key, label: s\.label/);
});

test('DPF Settings uses OSA sheet rendering for English auto language', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = main.indexOf("function render() {");
  const canvas = main.indexOf("const cv = ctx.canvas(W, H).clear(t.bg);", start);
  const sheet = main.indexOf("settingsCanvas.draw(cv, t);", canvas);
  const override = main.indexOf("cv.text = (value, x, y, size, colour, options) =>", canvas);
  assert.ok(canvas >= 0 && sheet > canvas && override > sheet,
    'Settings must render before the DPF-specific auto-fit override');
  const settings = main.slice(canvas, override);
  assert.match(settings, /if \(page === 'settings'\)/);
  assert.match(settings, /return ui\.image\('MAIN_GFX', cv\)/);
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
  assert.deepEqual(app.settings.find(s => s.key === 'language').options[0], ['en', 'English']);
  // Verify DPF's own manifest.
});

test('DPF main Settings renders English auto legibly without changing other language rows', () => {
  const { listSheet } = require('../../kit/runtime/sheet');
  const app = JSON.parse(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8'));
  const language = { ...app.settings.find(s => s.key === 'language') };
  language.options = language.options.map(([code, label]) => code === 'en' ? ['auto', label + ' (auto)'] : [code, label]);
  const canvas = () => {
    const calls = [];
    const r = {
      calls, extra: 0,
      text(value, x, y, size) { calls.push({ value, size }); },
      textWidth(value, size) { return String(value).length * size * 0.5; },
      clear() {}, roundRect() {}, strokeRoundRect() {}, clip() {}, noclip() {},
      circle() {}, line() {}
    };
    return r;
  };
  const theme = { bg: '#000000', text: '#ffffff', dim: '#cccccc', accent: '#4488ff' };
  const current = { value: 'English (auto)' };
  const settings = {
    schema: [language], shown: () => true,
    get: () => 'auto',
    display: () => current.value,
    set() {}, cycle() {}
  };
  const sheet = listSheet(settings, 'Settings', { version: app.version });
  const english = canvas();
  sheet.draw(english, theme);
  assert.ok(english.calls.some(c => c.value === 'English (auto)' && c.size === 32));
  current.value = 'Deutsch';
  const german = canvas();
  sheet.draw(german, theme);
  assert.ok(german.calls.some(c => c.value === 'Deutsch' && c.size === 32));
  sheet.choose(); // open the full language list; list item labels stay at their normal size
  const opened = canvas();
  sheet.draw(opened, theme);
  assert.ok(opened.calls.some(c => c.value === 'English (auto)' && c.size === 28));
});

test('DPF retains production 0.1.74 language controller baseline', () => {
  const crypto = require('crypto');
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const dpf = fs.readFileSync(path.join(__dirname, 'language.js'));
  // Production DPF 0.1.74 Git blob SHA; no cross-app OSA dependency.
  const sha = crypto.createHash('sha1').update('blob ' + dpf.length + String.fromCharCode(0)).update(dpf).digest('hex');
  assert.equal(sha, '926246171ee77fa6c56dac066cb763ddb4a17d71',
    'DPF language controller must retain copied production baseline');
  assert.match(main, /Language\.start\(ctx\)/);
  assert.doesNotMatch(main, /function updateAutomaticLanguage\(/);
  assert.doesNotMatch(main, /function applyLanguage\(/);
});

test('notification announcement is translated in all 21 catalogs', () => {
  const keys = [
    'Notification System Updated',
    'Notifications in BMRMODZ apps have been updated.',
    'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
    'Got it',
    'Added a one-time notice about the new notification system.',
    'Updated the notification system announcement text.'
  ];
  const obsolete = [
    'Notification System Update',
    'A new notification system is now available!',
    'Please install this application update to enable integration with the new BMRMODZ Notification Center.',
    'After installation, you can centrally manage notifications and configure KOMBI and HUD notification destinations according to your vehicle equipment.',
    'Update the app to enjoy the new notification features.'
  ];
  const codes = Object.keys(translations);
  assert.equal(codes.length, 21);
  for (const code of codes) {
    const catalog = translations[code];
    for (const key of keys) {
      assert.equal(typeof catalog[key], 'string', code + ' missing type ' + key);
      assert.ok(catalog[key].trim(), code + ' empty translation ' + key);
      assert.notEqual(catalog[key], key, code + ' untranslated ' + key);
    }
    assert.ok(catalog['To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.']
      .includes('BMRMODZ Notification Center'), code + ' must keep BMRMODZ Notification Center');
    for (const key of obsolete) assert.ok(!Object.prototype.hasOwnProperty.call(catalog, key), code + ' still has obsolete popup key ' + key);
    assert.notEqual(catalog['Previous page'], 'Previous page', code + ' untranslated Previous page');
    assert.notEqual(catalog['Next page'], 'Next page', code + ' untranslated Next page');
  }
});

test('notification popup and What\'s New use the localized strings through t()', () => {
  const source = fs.readFileSync(path.join(__dirname, 'welcome-preview.js'), 'utf8');
  assert.match(source, /id:\s*'notification-system-update-v1'/);
  assert.match(source, /version:\s*'0\.1\.128'/);
  assert.match(source, /announcement:\s*true/);
  assert.match(source, /button:\s*'Got it'/);
  assert.match(source, /title:\s*'Notification System Updated'/);
  for (const line of [
    'Notifications in BMRMODZ apps have been updated.',
    'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.'
  ]) assert.ok(source.includes("'" + line + "'"), 'missing announcement copy: ' + line);
  for (const line of [
    'Notification System Update',
    'A new notification system is now available!',
    'Please install this application update to enable integration with the new BMRMODZ Notification Center.',
    'After installation, you can centrally manage notifications and configure KOMBI and HUD notification destinations according to your vehicle equipment.',
    'Update the app to enjoy the new notification features.'
  ]) assert.ok(!source.includes("'" + line + "'"), 'obsolete announcement copy remains: ' + line);
  assert.match(source, /const title = t\(notice\.title\)/);
  assert.match(source, /notice\.lines\.map\(line => t\(line\)\)/);
  assert.match(source, /t\(last \? \(notice\.button \|\| 'OK'\) : 'Next page'\)/);
  assert.match(source, /t\('Previous page'\)/);
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(main.includes("['0.1.128', 'Updated the notification system announcement text.']"));
  assert.ok(main.includes("['0.1.127', 'Added a one-time notice about the new notification system.']"));
  assert.ok(main.includes("translate(typeof notices.buttonLabel === 'function' ? notices.buttonLabel() : 'OK')"));
});

test('reused DPF Recorder never stacks text auto-fit and Settings retains native font size', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  const start = main.indexOf('function render() {');
  const end = main.indexOf("            if (page === 'detail') {", start);
  assert.ok(start >= 0 && end > start, 'render prefix must be present');
  const prefix = main.slice(start, end);
  assert.match(prefix, /delete cv\.text;/);
  assert.ok(prefix.indexOf('delete cv.text;') < prefix.indexOf("if (page === 'settings')"),
    'must reset the reused Recorder before Settings renders');
  const renderPrefix = new Function(
    'ctx', 'settingsCanvas', 'G', 'ui', 'TABS', 'translate', 'page', 'W', 'H',
    prefix + '\nreturn cv;\n}\nreturn render();'
  );
  const calls = [];
  class FakeRecorder {
    clear() { return this; }
    text(value, x, y, size) { calls.push({ value, size }); return 200; }
    textWidth() { return 200; }
  }
  const recorder = new FakeRecorder();
  const nativeText = recorder.text;
  const ctx = { canvas: () => recorder, theme: () => ({ bg: '#000' }) };
  const settingsCanvas = {
    draw(cv) { cv.text('English (auto)', 1500, 110, 32, '#fff', { align: 'right' }); }
  };
  const G = { frame() {} };
  const ui = { image: () => recorder };
  const args = [ctx, settingsCanvas, G, ui, ['Overview', 'Detail', 'Settings', 'About'], x => x];
  renderPrefix(...args, 'overview', 1600, 520);
  recorder.text('test', 1500, 110, 32, '#fff', { align: 'right' });
  const firstSize = calls.at(-1).size;
  assert.ok(firstSize < 32, 'non-Settings pages must retain width fitting');
  renderPrefix(...args, 'overview', 1600, 520);
  recorder.text('test', 1500, 110, 32, '#fff', { align: 'right' });
  assert.equal(calls.at(-1).size, firstSize, 'auto-fit must not compound across frames');
  renderPrefix(...args, 'settings', 1600, 520);
  assert.equal(calls.at(-1).size, 32, 'Settings language must draw at native size');
  assert.equal(recorder.text, nativeText, 'Settings must use the unmodified Recorder text method');
  renderPrefix(...args, 'overview', 1600, 520);
  renderPrefix(...args, 'settings', 1600, 520);
  assert.equal(calls.at(-1).size, 32, 'font size must survive repeated tab switches');
});
