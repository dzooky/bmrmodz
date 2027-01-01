'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const syncModule = require('./notification-settings-sync');

const appId = { dpf: 'dpf', osa: 'osa', 'app-update-manager': 'app-update-manager' }[path.basename(__dirname)];
assert.ok(appId, 'known application id');

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
async function waitFor(predicate, label, timeoutMs) {
  const deadline = Date.now() + (timeoutMs || 1500);
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(15);
  }
  throw Error('Timed out waiting for ' + label);
}
function removeDir(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir); } catch (_) { return; }
  for (const name of entries) {
    const file = path.join(dir, name);
    try {
      const stat = fs.lstatSync(file);
      if (stat.isDirectory()) removeDir(file); else fs.unlinkSync(file);
    } catch (_) {}
  }
  try { fs.rmdirSync(dir); } catch (_) {}
}

function makeSettings(defaults, initial) {
  const values = Object.assign({}, defaults, initial || {});
  return {
    values: values,
    listeners: [],
    setCalls: [],
    get(key) { return this.values[key]; },
    set(key, value) {
      this.values[key] = value;
      this.setCalls.push([key, value]);
      this.listeners.forEach(fn => { try { fn(key, value); } catch (_) {} });
    },
    onChange(fn) { this.listeners.push(fn); }
  };
}

function makeCentral() {
  return {
    osa: { kombi: 0, hud: 0 },
    dpf: { kombi: 0, hud: 0 },
    'app-update-manager': { kombi: 0, hud: 0 }
  };
}

async function withSocket(handler, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-sock-'));
  const socket = path.join(dir, 'ctl.sock');
  const server = net.createServer(connection => {
    let raw = '';
    connection.on('data', chunk => {
      raw += chunk.toString('utf8');
      const newline = raw.indexOf('\n');
      if (newline < 0) return;
      let request;
      try { request = JSON.parse(raw.slice(0, newline)); } catch (_) { connection.end('{"ok":false}\n'); return; }
      const reply = handler(request);
      if (reply === undefined) return;
      connection.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  try {
    return await fn(socket);
  } finally {
    await new Promise(resolve => server.close(resolve));
    removeDir(dir);
  }
}

function bgServer(central, requests) {
  return request => {
    requests.push(request);
    if (request.op === 'notificationSettings') {
      return { ok: true, api: 1, version: 1, settings: { apps: {
        osa: Object.assign({}, central.osa),
        dpf: Object.assign({}, central.dpf),
        'app-update-manager': Object.assign({}, central['app-update-manager'])
      } } };
    }
    if (request.op === 'setNotificationSetting') {
      const row = central[request.app];
      if (!row || (request.target !== 'kombi' && request.target !== 'hud') ||
          !Number.isInteger(request.value) || request.value < 0 || request.value > 5) {
        return { ok: false, error: 'INVALID_NOTIFICATION_SETTING' };
      }
      row[request.target] = request.value;
      return { ok: true, api: 1, settings: { apps: central } };
    }
    return { ok: false, error: 'READ_ONLY' };
  };
}

function createSync(socket, dataDir, settings, equipmentRef, logLines) {
  return syncModule.create({
    app: appId,
    socket: socket,
    timeoutMs: 300,
    intervalMs: 60000,
    dataDir: dataDir,
    settings: settings,
    log: { info() {}, warn(line) { if (logLines) logLines.push(String(line)); } },
    getEquipment: () => equipmentRef.current
  });
}

(async () => {
  // New installation default: local Notifications is OFF and all destinations disabled.
  const defaults = { notifications: false, cluster6wbAvailable: false, hudAvailable: false };
  {
    const central = makeCentral();
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: true, hud: true } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      const result = await sync.start();
      assert.equal(result.ok, true);
      assert.equal(result.enabled, false);
      assert.equal(settings.get('notifications'), false);
      assert.equal(sync.isEnabled(), false);
      // Background registration gate and remote mirror must not write central settings.
      assert.ok(requests.every(req => req.op === 'notificationSettings'));
      sync.stop();
      removeDir(dataDir);
    });
  }

  // Central destinations enabled -> local ON only when the matching hardware is available.
  {
    const central = makeCentral();
    central[appId] = { kombi: 3, hud: 0 };
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: true, hud: false } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      await sync.start();
      assert.equal(settings.get('notifications'), true);
      assert.equal(sync.isEnabled(), true);
      // Unavailable HUD must not keep the application ON when only HUD is enabled.
      central[appId] = { kombi: 0, hud: 4 };
      await sync.syncNow();
      assert.equal(settings.get('notifications'), false);
      assert.equal(sync.isEnabled(), false);
      // Hardware availability change triggers resynchronization without central writes.
      equipmentRef.current = { cluster: false, hud: true };
      await sync.syncNow();
      assert.equal(settings.get('notifications'), true);
      assert.equal(sync.isEnabled(), true);
      // Changes made while the application was closed are reflected on next start.
      sync.stop();
      central[appId] = { kombi: 0, hud: 0 };
      const reopened = createSync(socket, dataDir, settings, equipmentRef);
      await reopened.syncNow();
      assert.equal(settings.get('notifications'), false);
      assert.equal(reopened.isEnabled(), false);
      assert.ok(requests.every(req => req.op === 'notificationSettings'), 'mirror synchronization never writes central settings');
      reopened.stop();
      removeDir(dataDir);
    });
  }

  // User OFF disables both KOMBI and HUD for this application only, without touching other apps.
  {
    const central = makeCentral();
    central[appId] = { kombi: 3, hud: 5 };
    const otherId = appId === 'osa' ? 'dpf' : 'osa';
    central[otherId] = { kombi: 4, hud: 2 };
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: true, hud: true } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      await sync.start();
      assert.equal(settings.get('notifications'), true);
      requests.length = 0;
      settings.set('notifications', false);
      await waitFor(() => requests.filter(r => r.op === 'setNotificationSetting').length === 2, 'OFF central writes');
      await waitFor(() => !sync.applyUserChange ? true : true, 'noop');
      await sleep(50);
      const writes = requests.filter(r => r.op === 'setNotificationSetting');
      assert.deepStrictEqual(writes.map(r => [r.app, r.target, r.value]).sort(), [
        [appId, 'hud', 0], [appId, 'kombi', 0]
      ]);
      assert.deepStrictEqual(central[appId], { kombi: 0, hud: 0 });
      assert.deepStrictEqual(central[otherId], { kombi: 4, hud: 2 }, 'other applications unchanged');
      assert.equal(settings.get('notifications'), false);
      assert.equal(sync.isEnabled(), false);
      await waitFor(() => !fs.existsSync(path.join(dataDir, syncModule.PENDING_FILE)), 'pending OFF cleared');
      sync.stop();
      removeDir(dataDir);
    });
  }

  // User ON enables only available destinations at the default 3 seconds and never enables unavailable hardware.
  {
    const central = makeCentral();
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: true, hud: false } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      await sync.start();
      settings.set('notifications', true);
      await waitFor(() => central[appId].kombi === 3, 'ON enables available KOMBI');
      await sleep(50);
      assert.deepStrictEqual(central[appId], { kombi: 3, hud: 0 });
      const writes = requests.filter(r => r.op === 'setNotificationSetting');
      assert.deepStrictEqual(writes.map(r => [r.target, r.value]), [['kombi', 3]], 'unavailable HUD must not be enabled');
      assert.equal(settings.get('notifications'), true);
      assert.equal(sync.isEnabled(), true);
      sync.stop();
      removeDir(dataDir);
    });
  }

  // ON without any available hardware reverts to OFF and writes nothing.
  {
    const central = makeCentral();
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: false, hud: false } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      await sync.start();
      requests.length = 0;
      settings.set('notifications', true);
      await waitFor(() => settings.get('notifications') === false, 'ON reverts without hardware');
      assert.deepStrictEqual(requests.filter(r => r.op === 'setNotificationSetting'), []);
      assert.deepStrictEqual(central[appId], { kombi: 0, hud: 0 });
      assert.equal(sync.isEnabled(), false);
      sync.stop();
      removeDir(dataDir);
    });
  }

  // Background Tool unavailable: ON fails safe to OFF and a pending OFF survives restart.
  {
    const central = makeCentral();
    const requests = [];
    await withSocket(bgServer(central, requests), async socket => {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-sync-data-'));
      const settings = makeSettings(defaults);
      const equipmentRef = { current: { cluster: true, hud: true } };
      const sync = createSync(socket, dataDir, settings, equipmentRef);
      await sync.start();
      sync.stop();
      // Missing socket: toggle ON must not remain enabled.
      const missing = path.join(os.tmpdir(), 'notify-sync-missing-' + process.pid + '-' + Date.now() + '.sock');
      const offline = createSync(missing, dataDir, settings, equipmentRef);
      settings.set('notifications', true);
      await waitFor(() => settings.get('notifications') === false, 'ON fail-safe OFF');
      assert.equal(offline.isEnabled(), false);
      offline.stop();
      // User OFF cannot reach central: pending OFF persists and is applied before any central state is derived.
      central[appId] = { kombi: 3, hud: 3 };
      const online = createSync(socket, dataDir, settings, equipmentRef);
      await online.syncNow();
      assert.equal(settings.get('notifications'), true);
      online.stop();
      const offlineOff = createSync(missing, dataDir, settings, equipmentRef);
      settings.set('notifications', false);
      await waitFor(() => fs.existsSync(path.join(dataDir, syncModule.PENDING_FILE)), 'pending OFF persisted');
      assert.equal(settings.get('notifications'), false);
      await sleep(400); // let the failed offline request finish before stopping this instance
      offlineOff.stop();
      // New instance must finish OFF before syncing ON from central.
      const resumed = createSync(socket, dataDir, settings, equipmentRef);
      const reply = await resumed.syncNow();
      assert.equal(reply.ok, true);
      assert.equal(settings.get('notifications'), false);
      assert.deepStrictEqual(central[appId], { kombi: 0, hud: 0 });
      assert.equal(fs.existsSync(path.join(dataDir, syncModule.PENDING_FILE)), false);
      resumed.stop();
      removeDir(dataDir);
    });
  }

  // Background registration wiring and the single visible Notifications setting.
  {
    const app = require('./app.json');
    const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
    const notificationSetting = app.settings.find(s => s.key === 'notifications');
    assert.ok(notificationSetting, 'missing Notifications setting');
    assert.equal(notificationSetting.label, 'Notifications');
    assert.equal(notificationSetting.type, 'bool');
    assert.equal(notificationSetting.default, false);
    assert.ok(!notificationSetting.hidden, 'Notifications must be visible');
    assert.ok(main.includes("require('./notification-settings-sync')"));
    assert.ok(main.includes('notificationSync.isEnabled()'));
    assert.ok(main.includes("app: '" + appId + "'"));
    for (const key of appId === 'dpf'
      ? ['regenCluster', 'regenHud', 'notificationDuration']
      : appId === 'osa' ? ['oilCluster', 'oilHud', 'notificationDuration'] : ['notifyKombi', 'notifyHud', 'notificationDuration']) {
      const legacy = app.settings.find(s => s.key === key);
      assert.ok(legacy, 'legacy setting must stay for migration/rollback: ' + key);
      assert.equal(legacy.hidden, true, 'legacy setting must stay hidden: ' + key);
    }
  }

  console.log('Notification settings sync (' + appId + '): default OFF, ON/OFF central mapping, hardware availability, isolation, pending OFF and loop safety PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });
