'use strict';
const assert = require('assert');
const Module = require('module');
const path = require('path');

const mainPath = path.join(__dirname, 'main.js');
const flush = () => new Promise(resolve => setImmediate(resolve));

function fakeCanvas() {
  const texts = [];
  const targets = [];
  const cv = {
    texts: texts,
    targets: targets,
    clear() { return this; },
    text(value, x, y, size, color, options) { texts.push({ value: value, options: options || {} }); },
    textWidth(value, size) { return String(value).length * size * 0.55; },
    fillRect() {},
    roundRect() {},
    polyline() {},
    arc() {},
    target(x, y, w, h, run, key) { targets.push({ key: key, run: run }); }
  };
  return cv;
}

async function testMainRaceAndReload() {
  const readResolvers = [];
  const reloadResolvers = [];
  const equipmentClient = {
    read() { return new Promise(resolve => readResolvers.push(resolve)); },
    reload() { return new Promise(resolve => reloadResolvers.push(resolve)); }
  };
  let impl = null;
  let canvas = null;
  let loopFn = null;
  let visibleHandler = null;
  const values = { cluster6wbAvailable: true, hudAvailable: true, notificationTestAvailable: true };
  const settings = {
    values: values,
    get(key) { return values[key]; },
    set(key, value) { values[key] = value; },
    onChange() {}
  };
  const log = { info() {}, warn() {}, error() {} };
  const ui = {
    onVisible(fn) { visibleHandler = fn; },
    isVisible() { return false; },
    image() { return Promise.resolve(); }
  };
  const ctx = {
    ui: ui,
    log: log,
    settings: settings,
    spec: { title: 'Notification Center', version: '0.2.11' },
    isPreview: true,
    hideButton() {},
    onTab() {},
    onScroll() {},
    loop(name, fps, fn) { loopFn = fn; return { stop() {}, kick() {} }; },
    theme() { return { bg: '#000', text: '#fff', dim: '#888' }; },
    canvas() { canvas = fakeCanvas(); return canvas; }
  };

  const originalLoad = Module._load;
  Module._load = function (request, parent) {
    if (parent && parent.filename === mainPath) {
      if (request === './kit/mgu') return { run(value) { impl = value; }, log: log };
      if (request === './kit/gauges') return { panel() {}, frame() {} };
      if (request === './kit/i18n') return { t: value => value, setRuntimeTranslations() {} };
      if (request === './kit/idrive-language') return { watch() {} };
      if (request === './png') return { decode() { return null; }, rasterRuns() { return []; } };
      if (request === './lifecycle') return { create() { return { started: true, onlineAppReady() {}, shutdown() {} }; } };
      if (request === './equipment-client') return equipmentClient;
    }
    return originalLoad.apply(this, arguments);
  };
  try {
    delete require.cache[mainPath];
    require(mainPath);
  } finally {
    Module._load = originalLoad;
  }
  assert.ok(impl && typeof impl.start === 'function');
  impl.start(ctx);
  assert.strictEqual(readResolvers.length, 1, 'initial refresh started');
  assert.ok(canvas, 'initial render created a canvas');
  const reloadTarget = canvas.targets.find(target => target.key === 'reload-vo');
  assert.ok(reloadTarget, 'reload button target rendered');

  // Concurrent reload clicks must produce only one reload request.
  reloadTarget.run();
  reloadTarget.run();
  assert.strictEqual(reloadResolvers.length, 1, 'duplicate reload clicks must be ignored');
  assert.strictEqual(readResolvers.length, 1, 'reload must wait for its reload operation before reading');

  reloadResolvers[0]({ ok: true, fresh: true, available: true, error: null });
  await flush();
  assert.strictEqual(readResolvers.length, 2, 'reload must perform a separate equipment read');
  readResolvers[1]({
    status: 'available', kombiAvailable: true, hudAvailable: false,
    lastSuccessAt: '2026-12-29T10:10:00.000Z', cached: false, error: null
  });
  await flush();
  await flush();
  assert.deepStrictEqual({
    cluster: values.cluster6wbAvailable,
    hud: values.hudAvailable,
    test: values.notificationTestAvailable
  }, { cluster: true, hud: false, test: true });

  // A stale initial refresh resolving after the reload must not overwrite the newer reload state.
  readResolvers[0]({
    status: 'available', kombiAvailable: true, hudAvailable: true,
    lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: false, error: null
  });
  await flush();
  await flush();
  assert.strictEqual(values.cluster6wbAvailable, true);
  assert.strictEqual(values.hudAvailable, false, 'stale refresh overwrote newer reload state');
  assert.strictEqual(values.notificationTestAvailable, true);

  // A failed reload with cached available data must not present it as fresh/confirmed.
  reloadTarget.run();
  assert.strictEqual(reloadResolvers.length, 2);
  reloadResolvers[1]({ ok: true, fresh: false, available: false, error: 'Vehicle order not refreshed' });
  await flush();
  assert.strictEqual(readResolvers.length, 3, 'failed reload still performs the separate read');
  readResolvers[2]({
    status: 'available', kombiAvailable: true, hudAvailable: true,
    lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: true, error: null
  });
  await flush();
  await flush();
  assert.deepStrictEqual({
    cluster: values.cluster6wbAvailable,
    hud: values.hudAvailable,
    test: values.notificationTestAvailable
  }, { cluster: false, hud: false, test: false }, 'failed reload exposed cached available data');

  // Render the error state and reload status; visibility callback remains safe.
  if (loopFn) loopFn();
  await flush();
  assert.ok(visibleHandler);
  visibleHandler('MAIN', false);
  assert.strictEqual(typeof impl.start, 'function');
}

(async () => {
  await testMainRaceAndReload();
  console.log('Notification Center main refresh/reload race, duplicate prevention and stale-data handling PASS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
