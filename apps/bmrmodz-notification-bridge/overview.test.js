'use strict';
const assert = require('assert');
const overview = require('./overview');
const installedApps = require('./installed-apps');

function fakeCanvas() {
  const calls = { text: [], polyline: [], arc: [], fillRect: [], roundRect: [], targets: [] };
  return {
    calls: calls,
    text(value, x, y, size, color, options) {
      calls.text.push({ value: value, x: x, y: y, size: size, color: color, options: options || {} });
    },
    textWidth(value, size) { return String(value).length * size * 0.55; },
    fillRect(x, y, w, h, color) { calls.fillRect.push({ x: x, y: y, w: w, h: h, color: color }); },
    roundRect(x, y, w, h, r, color) { calls.roundRect.push({ x: x, y: y, w: w, h: h, r: r, color: color }); },
    target(x, y, w, h, run, key, r) { calls.targets.push({ x: x, y: y, w: w, h: h, run: run, key: key, r: r }); },
    polyline(points, width, color) { calls.polyline.push({ points: points, width: width, color: color }); },
    arc(x, y, r1, r2, start, end, color) { calls.arc.push({ x: x, y: y, r1: r1, r2: r2, color: color }); }
  };
}
const theme = { bg: '#000', text: '#fff', dim: '#888' };

function bgResult(kombi, hud, extra) {
  return Object.assign({
    status: 'available', kombiAvailable: kombi, hudAvailable: hud,
    lastSuccessAt: '2026-12-29T10:00:00.000Z', cached: false, error: null
  }, extra || {});
}

function testEquipmentInterpretation() {
  assert.deepStrictEqual(overview.EQUIPMENT_ROWS.map(row => row.key), ['kombi', 'hud']);
  assert.deepStrictEqual(overview.EQUIPMENT_ROWS.map(row => row.label), ['Cluster', 'Head-Up Display (HUD)']);
  for (const [kombi, hud, statuses] of [
    [true, true, ['installed', 'installed']],
    [true, false, ['installed', 'missing']],
    [false, true, ['missing', 'installed']],
    [false, false, ['missing', 'missing']]
  ]) {
    const state = overview.interpretEquipment(bgResult(kombi, hud));
    assert.strictEqual(state.status, 'available');
    assert.deepStrictEqual(state.items.map(item => item.key + ':' + item.status), [
      'kombi:' + statuses[0], 'hud:' + statuses[1]
    ]);
    assert.strictEqual(overview.clusterAvailable(state), kombi);
    assert.strictEqual(overview.hudAvailable(state), hud);
    assert.strictEqual(overview.notificationTestAvailable(state), kombi || hud);
    const tabs = overview.tabsForState(state);
    assert.strictEqual(tabs.includes('Cluster'), kombi);
    assert.strictEqual(tabs.includes('HUD'), hud);
    assert.strictEqual(tabs[0], 'Info');
    assert.strictEqual(tabs[tabs.length - 1], 'About');
  }

  // Unless status is available, raw booleans must never be treated as confirmed installed or missing.
  for (const result of [
    bgResult(false, false, { status: 'unavailable' }),
    bgResult(true, true, { status: 'unavailable' }),
    bgResult(true, true, { status: 'error' }),
    { status: 'available', kombiAvailable: null, hudAvailable: null },
    { status: 'available', kombiAvailable: true },
    null,
    {}
  ]) {
    const state = overview.interpretEquipment(result);
    assert.notStrictEqual(state.status, 'available');
    assert(state.items.every(item => item.status === 'unknown'), 'unconfirmed equipment must be unknown');
    assert.strictEqual(overview.clusterAvailable(state), false);
    assert.strictEqual(overview.hudAvailable(state), false);
    assert.strictEqual(overview.notificationTestAvailable(state), false);
    assert.deepStrictEqual(overview.tabsForState(state), ['Info', 'About']);
  }
  assert.strictEqual(overview.interpretEquipment(bgResult(false, false, { status: 'unavailable' })).status, 'unavailable');
  assert.strictEqual(overview.interpretEquipment(bgResult(false, false, { status: 'error' })).status, 'error');
  assert.strictEqual(overview.interpretEquipment(null).status, 'error');
}

async function testEquipmentClientCalls() {
  const seen = [];
  const state = await overview.checkEquipment({
    async read(options) {
      seen.push(options);
      return bgResult(true, false);
    }
  });
  assert.strictEqual(seen.length, 1);
  assert.strictEqual(state.status, 'available');
  assert.strictEqual(overview.clusterAvailable(state), true);
  assert.strictEqual(overview.hudAvailable(state), false);
  const failed = await overview.checkEquipment({ async read() { throw Error('socket unavailable'); } });
  assert.strictEqual(failed.status, 'error');
  assert(failed.items.every(item => item.status === 'unknown'));

  // Reload success requires fresh:true and a separate available read.
  const calls = [];
  const success = await overview.reloadEquipment({
    async reload(options) {
      calls.push(['reload', options]);
      return { ok: true, fresh: true, available: true, error: null };
    },
    async read(options) {
      calls.push(['read', options]);
      return bgResult(true, true);
    }
  });
  assert.deepStrictEqual(calls.map(call => call[0]), ['reload', 'read']);
  assert.strictEqual(success.fresh, true);
  assert.strictEqual(success.error, null);
  assert.strictEqual(success.state.status, 'available');
  assert.strictEqual(overview.clusterAvailable(success.state), true);
  assert.strictEqual(overview.hudAvailable(success.state), true);

  // BG accepting the request (fresh:false) is a failure even if a cached read still says available.
  const cached = await overview.reloadEquipment({
    async reload() { return { ok: true, fresh: false, available: false, error: 'Vehicle order not refreshed' }; },
    async read() { return bgResult(true, true, { cached: true }); }
  });
  assert.strictEqual(cached.fresh, false);
  assert.strictEqual(cached.state.status, 'error');
  assert(cached.state.items.every(item => item.status === 'unknown'));
  assert.strictEqual(cached.error, 'Vehicle order not refreshed');

  // A fresh reload response still needs the subsequent read to be available.
  const readFailed = await overview.reloadEquipment({
    async reload() { return { ok: true, fresh: true, available: true, error: null }; },
    async read() { return { status: 'unavailable', kombiAvailable: null, hudAvailable: null, error: 'Not loaded' }; }
  });
  assert.strictEqual(readFailed.fresh, false);
  assert.strictEqual(readFailed.state.status, 'error');
  assert.strictEqual(readFailed.error, 'Not loaded');

  const readThrew = await overview.reloadEquipment({
    async reload() { return { ok: true, fresh: true, available: true, error: null }; },
    async read() { throw Error('read crashed'); }
  });
  assert.strictEqual(readThrew.fresh, false);
  assert.strictEqual(readThrew.state.status, 'error');
  assert.strictEqual(readThrew.error, 'read crashed');

  // Reload failure still performs the separate read and never presents cached data as fresh.
  const readCalls = [];
  const reloadThrew = await overview.reloadEquipment({
    async reload() { throw Error('reload crashed'); },
    async read() { readCalls.push(1); return bgResult(true, true, { cached: true }); }
  });
  assert.strictEqual(readCalls.length, 1, 'reload failure must still perform the separate read');
  assert.strictEqual(reloadThrew.fresh, false);
  assert.strictEqual(reloadThrew.state.status, 'error');
  assert(reloadThrew.state.items.every(item => item.status === 'unknown'));
  assert.strictEqual(reloadThrew.error, 'reload crashed');
}

async function testInstalledAppsOverview() {
  assert.deepStrictEqual(installedApps.NOTIFYING_APPS.map(app => app.id), ['osa', 'dpf', 'app-update-manager', 'mgu-directory']);
  assert.deepStrictEqual(installedApps.NOTIFYING_APPS.map(app => app.label), [
    'Oil Service Assistant', 'DPF Status', 'App Update Manager', 'Repo Explorer'
  ]);

  const available = overview.interpretInstalledApps({
    status: 'available', source: 'oap-registry',
    apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'unknown', 'mgu-directory': 'installed' }
  });
  assert.equal(available.status, 'available');
  assert.deepStrictEqual(available.items.map(item => item.id + ':' + item.status), [
    'osa:installed', 'dpf:missing', 'app-update-manager:unknown', 'mgu-directory:installed'
  ]);

  const partial = overview.interpretInstalledApps({
    status: 'unavailable', source: 'installed-packages',
    apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'installed', 'mgu-directory': 'missing' }
  });
  assert.equal(partial.status, 'unavailable');
  assert.deepStrictEqual(partial.items.map(item => item.id + ':' + item.status), [
    'osa:installed', 'dpf:unknown', 'app-update-manager:installed', 'mgu-directory:unknown'
  ]);

  const unavailable = overview.interpretInstalledApps(null);
  assert.equal(unavailable.status, 'unavailable');
  assert(unavailable.items.every(item => item.status === 'unknown'));

  const asyncAvailable = await overview.checkInstalledApplications(async () => ({
    status: 'available', source: 'oap-registry',
    apps: { osa: 'missing', dpf: 'installed', 'app-update-manager': 'missing', 'mgu-directory': 'installed' }
  }));
  assert.equal(asyncAvailable.status, 'available');
  assert.deepStrictEqual(asyncAvailable.items.map(item => item.id + ':' + item.status), [
    'osa:missing', 'dpf:installed', 'app-update-manager:missing', 'mgu-directory:installed'
  ]);
  const direct = await overview.checkInstalledApplications({
    status: 'available', source: 'oap-registry',
    apps: { osa: 'installed', dpf: 'installed', 'app-update-manager': 'installed', 'mgu-directory': 'installed' }
  });
  assert.equal(direct.status, 'available');
  const thrown = await overview.checkInstalledApplications(async () => { throw new Error('read failed'); });
  assert.equal(thrown.status, 'unavailable');
  assert(thrown.items.every(item => item.status === 'unknown'));
}

function testRendering() {
  const state = {
    hardware: overview.interpretEquipment(bgResult(true, false)),
    software: overview.interpretInstalledApps({
      status: 'available', source: 'oap-registry',
      apps: { osa: 'installed', dpf: 'missing', 'app-update-manager': 'installed', 'mgu-directory': 'installed' }
    })
  };
  const cv = fakeCanvas();
  overview.render(cv, theme, value => value, state, { title: 'Notification Center', version: '0.2.11' });
  const texts = cv.calls.text.map(item => item.value);
  for (const expected of ['HARDWARE', 'SOFTWARE', 'Installed', 'Vehicle equipment detected',
    'Installed applications checked', 'Cluster', 'Head-Up Display (HUD)',
    'Oil Service Assistant', 'DPF Status', 'App Update Manager', 'Repo Explorer']) {
    assert(texts.indexOf(expected) >= 0, 'missing rendered text: ' + expected);
  }
  assert(texts.indexOf('KOMBI') < 0, 'hardware row must not use the KOMBI label');
  assert.equal(cv.calls.polyline.filter(item => item.color === '#55d884').length, 4,
    'Cluster and three installed applications show checkmarks');
  assert.equal(cv.calls.text.filter(item => item.value === '-').length, 2,
    'HUD and DPF are confirmed missing');
  assert.equal(cv.calls.arc.length, 0, 'no unknown markers when all rows are confirmed');
  assert.equal(cv.calls.fillRect.length, 6, 'one separator per row');
  assert(texts.indexOf('HARDWARE') < texts.indexOf('SOFTWARE'));

  let reloadCalls = 0;
  const onReload = () => { reloadCalls++; };
  const reloadCv = fakeCanvas();
  overview.render(reloadCv, theme, value => value, state, { title: 'Notification Center', version: '0.2.11' }, {
    reloading: false,
    status: 'Equipment refreshed',
    onReload: onReload
  });
  assert.equal(reloadCv.calls.roundRect.length, 1);
  assert.equal(reloadCv.calls.roundRect[0].x + reloadCv.calls.roundRect[0].w, 1545, 'reload button is right-aligned');
  assert.equal(reloadCv.calls.targets.length, 1);
  assert.equal(reloadCv.calls.targets[0].key, 'reload-vo');
  assert.equal(reloadCv.calls.targets[0].run, onReload);
  reloadCv.calls.targets[0].run();
  assert.equal(reloadCalls, 1);
  const reloadTexts = reloadCv.calls.text.map(item => item.value);
  assert(reloadTexts.includes('Reload Equipment'));
  assert(reloadTexts.includes('Equipment refreshed'));

  const busyCv = fakeCanvas();
  overview.render(busyCv, theme, value => value, state, { title: 'Notification Center', version: '0.2.11' }, {
    reloading: true,
    status: '',
    onReload() { reloadCalls++; }
  });
  assert.equal(busyCv.calls.targets.length, 0, 'reload button is not tappable while reloading');
  assert(busyCv.calls.text.some(item => item.value === 'Reloading...'));

  const unavailableState = overview.unavailableState();
  assert.strictEqual(unavailableState.hardware.status, 'unavailable');
  assert.deepStrictEqual(overview.tabsForState(unavailableState.hardware), ['Info', 'About']);
  const errorState = overview.unavailableState('error');
  for (const [current, expectedStatus] of [[unavailableState, 'Vehicle equipment unavailable'], [errorState, 'Vehicle equipment error']]) {
    const testCv = fakeCanvas();
    overview.render(testCv, theme, value => 'T:' + value, current, null);
    const testTexts = testCv.calls.text.map(item => item.value);
    assert(testTexts.indexOf('T:' + expectedStatus) >= 0, 'missing status ' + expectedStatus);
    assert(testTexts.indexOf('T:Installation status unavailable') >= 0);
    assert.equal(testCv.calls.arc.length, 6, 'two hardware and four software rows are unknown');
    assert.equal(testCv.calls.polyline.filter(item => item.color === '#55d884').length, 0, 'no assumed checkmarks');
    assert.equal(testCv.calls.text.filter(item => item.value === '-').length, 0, 'unknown is not shown as missing');
  }
  assert.deepStrictEqual(overview.tabsForState(errorState.hardware), ['Info', 'About']);
}

(async () => {
  testEquipmentInterpretation();
  await testEquipmentClientCalls();
  await testInstalledAppsOverview();
  testRendering();
  console.log('Vehicle equipment overview data, Cluster/HUD rendering, reload handling and installed applications PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
