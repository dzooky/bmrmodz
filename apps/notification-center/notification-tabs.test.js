'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const client = require('./notification-settings');
const view = require('./notification-settings-view');

function fakeCanvas() {
  const calls = { text: [], roundRect: [], targets: [] };
  return {
    calls: calls,
    text(value, x, y, size, color, options) {
      calls.text.push({ value: value, x: x, y: y, size: size, color: color, options: options || {} });
    },
    textWidth(value, size) { return String(value).length * size * 0.55; },
    roundRect(x, y, w, h, r, color) { calls.roundRect.push({ x: x, y: y, w: w, h: h, r: r, color: color }); },
    target(x, y, w, h, run, key, r) { calls.targets.push({ x: x, y: y, w: w, h: h, run: run, key: key, r: r }); }
  };
}
const theme = { bg: '#000', text: '#fff', dim: '#888', sel: '#e1001a' };

function socketPath(tag) {
  return path.join(os.tmpdir(), 'nc-notify-settings-' + process.pid + '-' + Date.now() + '-' + tag + '.sock');
}

async function withServer(tag, responder, fn) {
  const file = socketPath(tag);
  const requests = [];
  const sockets = new Set();
  const server = net.createServer(connection => {
    sockets.add(connection);
    connection.on('close', () => sockets.delete(connection));
    let raw = '';
    connection.on('data', chunk => {
      raw += chunk;
      const newline = raw.indexOf('\n');
      if (newline < 0) return;
      const request = JSON.parse(raw.slice(0, newline));
      requests.push(request);
      const reply = responder(request, requests.length);
      if (reply === null) return;
      if (reply === undefined) { connection.end(); return; }
      connection.end(typeof reply === 'string' ? reply : JSON.stringify(reply) + '\n');
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(file, resolve); });
  try {
    return await fn({ socket: file, requests: requests });
  } finally {
    for (const connection of sockets) connection.destroy();
    await new Promise(resolve => server.close(resolve));
    try { fs.unlinkSync(file); } catch (error) { /* ignored */ }
  }
}

function settingsReply(overrides) {
  const apps = {
    osa: { kombi: 0, hud: 0 },
    dpf: { kombi: 3, hud: 0 },
    'app-update-manager': { kombi: 3, hud: 3 },
    'mgu-directory': { kombi: 0, hud: 0 }
  };
  for (const app of Object.keys(overrides || {})) apps[app] = overrides[app];
  return { ok: true, api: 1, version: 1, settings: { apps: apps } };
}

async function testClient() {
  assert.deepStrictEqual(client.VALUES, [0, 1, 2, 3, 4, 5]);
  assert.deepStrictEqual(client.OPTION_LABELS, ['Disabled', '1 sec', '2 sec', '3 sec', '4 sec', '5 sec']);
  assert.deepStrictEqual(client.TARGETS, ['kombi', 'hud']);
  assert.deepStrictEqual(client.parseSettings(settingsReply()), {
    status: 'available',
    apps: {
      osa: { kombi: 0, hud: 0 },
      dpf: { kombi: 3, hud: 0 },
      'app-update-manager': { kombi: 3, hud: 3 },
      'mgu-directory': { kombi: 0, hud: 0 }
    }
  });
  for (const bad of [
    null, {}, { ok: false }, { ok: true, api: 2, settings: { apps: {} } },
    { ok: true, api: 1, settings: null },
    { ok: true, api: 1, settings: { apps: { osa: { kombi: 0, hud: 0 } } } },
    { ok: true, api: 1, settings: { apps: {
      osa: { kombi: 6, hud: 0 }, dpf: { kombi: 3, hud: 0 }, 'app-update-manager': { kombi: 3, hud: 3 },
      'mgu-directory': { kombi: 0, hud: 0 }
    } } },
    { ok: true, api: 1, settings: { apps: {
      osa: { kombi: 0, hud: 0 }, dpf: { kombi: 3, hud: 0 }, 'app-update-manager': { kombi: 3, hud: 3 }
    } } }
  ]) {
    assert.strictEqual(client.parseSettings(bad), null);
    assert.deepStrictEqual(client.parseSettingsReply(bad), client.unavailable());
  }
  assert.deepStrictEqual(client.parseSettingsReply({ ok: true, api: 1, settings: { apps: {} } }), client.unavailable());

  await withServer('read', () => settingsReply({ dpf: { kombi: 1, hud: 5 } }), async env => {
    const state = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.strictEqual(state.status, 'available');
    assert.deepStrictEqual(state.apps.dpf, { kombi: 1, hud: 5 });
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'notificationSettings' });
  });
  await withServer('set', (request, count) => count === 1 ? settingsReply({ osa: { kombi: 4, hud: 0 } }) : settingsReply(), async env => {
    const state = await client.set('osa', 'kombi', 4, { socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(env.requests[0], {
      api: 1, op: 'setNotificationSetting', app: 'osa', target: 'kombi', value: 4
    });
    assert.deepStrictEqual(state.apps.osa, { kombi: 4, hud: 0 });
    assert.strictEqual(await client.set('osa-dev', 'kombi', 4, { socket: env.socket, timeoutMs: 500 }), null);
    assert.strictEqual(await client.set('osa', 'kombi', 6, { socket: env.socket, timeoutMs: 500 }), null);
    assert.strictEqual(env.requests.length, 1);
  });
  await withServer('legacy', () => ({ ok: false, error: 'READ_ONLY' }), async env => {
    assert.deepStrictEqual(await client.read({ socket: env.socket, timeoutMs: 500 }), client.unavailable());
  });
  await withServer('badjson', () => '{bad\n', async env => {
    assert.deepStrictEqual(await client.read({ socket: env.socket, timeoutMs: 500 }), client.unavailable());
  });
  await withServer('close', () => undefined, async env => {
    assert.deepStrictEqual(await client.read({ socket: env.socket, timeoutMs: 500 }), client.unavailable());
  });
  await withServer('timeout', () => null, async env => {
    assert.deepStrictEqual(await client.read({ socket: env.socket, timeoutMs: 80 }), client.unavailable());
  });
  const missing = path.join(os.tmpdir(), 'nc-notify-missing-' + process.pid + '-' + Date.now() + '.sock');
  assert.deepStrictEqual(await client.read({ socket: missing, timeoutMs: 100 }), client.unavailable());

  // Pure value updates affect only the selected application and target.
  const base = client.parseSettings(settingsReply());
  const changed = client.withValue(base, 'dpf', 'hud', 4);
  assert.deepStrictEqual(changed.apps.dpf, { kombi: 3, hud: 4 });
  assert.deepStrictEqual(changed.apps.osa, base.apps.osa);
  assert.deepStrictEqual(changed.apps['app-update-manager'], base.apps['app-update-manager']);
  assert.deepStrictEqual(base.apps.dpf, { kombi: 3, hud: 0 }, 'original state is not mutated');
  assert.strictEqual(client.valueFor(changed, 'dpf', 'hud'), 4);
  assert.strictEqual(client.valueFor(base, 'dpf', 'hud'), 0);
}

function software(statuses) {
  return {
    status: 'available',
    items: client.NOTIFYING_APPS.map(app => ({
      id: app.id, label: app.label, status: statuses[app.id] || 'unknown'
    }))
  };
}

function testView() {
  assert.deepStrictEqual(view.OPTIONS.map(option => [option.value, option.label]), [
    [0, 'Disabled'], [1, '1 sec'], [2, '2 sec'], [3, '3 sec'], [4, '4 sec'], [5, '5 sec']
  ]);

  // Only confirmed installed applications are shown, in fixed order and with full names.
  const cv = fakeCanvas();
  const selections = [];
  const state = client.parseSettings(settingsReply({ dpf: { kombi: 3, hud: 5 }, osa: { kombi: 2, hud: 0 }, 'app-update-manager': { kombi: 0, hud: 1 } }));
  const rendered = view.render(cv, theme, value => value, {
    software: software({ osa: 'installed', dpf: 'installed', 'app-update-manager': 'missing' }),
    settings: state
  }, 'HUD', (app, target, value) => selections.push([app, target, value]));
  assert.deepStrictEqual(rendered.rows.map(row => [row.app, row.target, row.value]), [
    ['osa', 'hud', 0], ['dpf', 'hud', 5]
  ]);
  assert.strictEqual(rendered.targets.length, 12);
  assert.ok(cv.calls.text.some(entry => entry.value === 'Oil Service Assistant'));
  assert.ok(cv.calls.text.some(entry => entry.value === 'DPF Status'));
  assert.ok(!cv.calls.text.some(entry => entry.value === 'App Update Manager'));
  for (const label of ['Disabled', '1 sec', '2 sec', '3 sec', '4 sec', '5 sec']) {
    assert.ok(cv.calls.text.some(entry => entry.value === label), label);
  }
  const dpfHudFour = cv.calls.targets.find(entry => entry.key === 'nc-notification-hud-dpf-4');
  assert.ok(dpfHudFour);
  dpfHudFour.run();
  assert.deepStrictEqual(selections, [['dpf', 'hud', 4]]);
  // Selected buttons use the theme selection colour: one selected per visible row.
  const selectedCount = cv.calls.roundRect.filter(entry => entry.color === theme.sel).length;
  assert.strictEqual(selectedCount, 2);

  // Cluster and HUD values are independent and use their own target key.
  assert.ok(cv.calls.targets.find(entry => entry.key === 'nc-notification-hud-dpf-5'));
  const clusterCanvas = fakeCanvas();
  const cluster = view.render(clusterCanvas, theme, value => value, {
    software: software({ osa: 'installed', dpf: 'installed', 'app-update-manager': 'missing' }),
    settings: state
  }, 'Cluster', () => {});
  assert.deepStrictEqual(cluster.rows.map(row => [row.app, row.target, row.value]), [
    ['osa', 'kombi', 2], ['dpf', 'kombi', 3]
  ]);
  assert.ok(clusterCanvas.calls.targets.find(entry => entry.key === 'nc-notification-kombi-dpf-3'));

  // Missing and unknown applications are not shown.
  const unknownCanvas = fakeCanvas();
  const unknown = view.render(unknownCanvas, theme, value => value, {
    software: software({ osa: 'unknown', dpf: 'missing', 'app-update-manager': 'installed' }),
    settings: state
  }, 'Cluster', () => {});
  assert.deepStrictEqual(unknown.rows.map(row => row.app), ['app-update-manager']);
  assert.strictEqual(unknown.rows[0].target, 'kombi');
  assert.strictEqual(unknown.rows[0].value, 0);

  // Repo Explorer uses the mgu-directory id and gets its own row and targets once installed.
  const repoCanvas = fakeCanvas();
  const repoState = client.parseSettings(settingsReply({ 'mgu-directory': { kombi: 2, hud: 5 } }));
  const repo = view.render(repoCanvas, theme, value => value, {
    software: software({ 'mgu-directory': 'installed' }),
    settings: repoState
  }, 'HUD', () => {});
  assert.deepStrictEqual(repo.rows.map(row => [row.app, row.label, row.target, row.value]), [
    ['mgu-directory', 'Repo Explorer', 'hud', 5]
  ]);
  assert.ok(repoCanvas.calls.text.some(entry => entry.value === 'Repo Explorer'));
  assert.ok(repoCanvas.calls.targets.find(entry => entry.key === 'nc-notification-hud-mgu-directory-5'));
  assert.strictEqual(repoCanvas.calls.roundRect.filter(entry => entry.color === theme.sel).length, 1);
  const repoClusterCanvas = fakeCanvas();
  const repoCluster = view.render(repoClusterCanvas, theme, value => value, {
    software: software({ 'mgu-directory': 'installed' }),
    settings: repoState
  }, 'Cluster', () => {});
  assert.deepStrictEqual(repoCluster.rows.map(row => [row.app, row.target, row.value]), [
    ['mgu-directory', 'kombi', 2]
  ]);
  assert.ok(repoClusterCanvas.calls.targets.find(entry => entry.key === 'nc-notification-kombi-mgu-directory-2'));

  // No installed application or unavailable settings render a localized message only.
  const noneCanvas = fakeCanvas();
  const none = view.render(noneCanvas, theme, value => value, {
    software: software({}), settings: state
  }, 'Cluster', () => {});
  assert.deepStrictEqual(none.targets, []);
  assert.ok(noneCanvas.calls.text.some(entry => entry.value === 'No installed applications'));

  for (const [status, key] of [['unavailable', 'Notification settings unavailable'], ['checking', 'Checking notification settings...']]) {
    const messageCanvas = fakeCanvas();
    const result = view.render(messageCanvas, theme, value => value, {
      software: software({ dpf: 'installed' }), settings: { status: status, apps: client.emptyApps() }
    }, 'HUD', () => {});
    assert.deepStrictEqual(result.targets, []);
    assert.deepStrictEqual(result.rows, []);
    assert.ok(messageCanvas.calls.text.some(entry => entry.value === key), key);
  }
}

(async () => {
  await testClient();
  testView();
  console.log('Notification Center per-application Cluster/HUD settings client, filtering, independence and rendering PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
