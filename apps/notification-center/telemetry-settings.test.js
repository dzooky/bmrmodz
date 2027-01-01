'use strict';
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const client = require('./telemetry-settings');
const view = require('./telemetry-settings-view');
const translations = require('./translations');

const LANGS = ['sk', 'cs', 'de', 'es', 'fr', 'hu', 'pl', 'it', 'ru', 'da', 'el', 'zh-CN', 'nl', 'nb', 'pt', 'ro', 'sl', 'fi', 'sv', 'tr', 'uk'];
const TRANSLATION_KEYS = [
  'Telemetry',
  'BMRMODZ telemetry is opt-in and disabled by default.',
  'When enabled, telemetry collects:',
  'Installed/enabled repository statistics where applicable',
  'Application installation state',
  'Application launch counts',
  'Application usage across MGU activation cycles',
  'Telemetry never collects:',
  'VIN, name or email',
  'GPS or routes',
  'Diagnostic data',
  'An activation is an MGU boot/wake cycle, not necessarily one journey.',
  'Telemetry is disabled. No data is collected.',
  'Telemetry is enabled. Counting starts from the current activation.',
  'Checking telemetry settings...',
  'Telemetry settings unavailable',
  'Enable telemetry',
  'Not now',
  'Disable telemetry',
  'Saving...',
  'Telemetry consent could not be updated.',
  'Added opt-in telemetry consent to settings.'
];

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
  return path.join(os.tmpdir(), 'nc-telemetry-' + process.pid + '-' + Date.now() + '-' + tag + '.sock');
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
    try { fs.unlinkSync(file); } catch (_) { /* ignored */ }
  }
}

function settingsReply(enabled) {
  return { ok: true, api: 1, version: 1, enabled: enabled === true };
}

(async () => {
  // All new user-visible strings are translated into every supported language.
  for (const lang of LANGS) {
    assert.ok(translations[lang], 'missing language ' + lang);
    for (const key of TRANSLATION_KEYS) {
      const value = translations[lang][key];
      assert.ok(typeof value === 'string' && value.trim(), lang + ': ' + key);
      assert.notStrictEqual(value, key, lang + ' untranslated: ' + key);
    }
  }

  // Client parser: default disabled, unavailable and malformed responses stay safe.
  assert.deepStrictEqual(client.checking(), { status: 'checking', enabled: null });
  assert.deepStrictEqual(client.unavailable(), { status: 'unavailable', enabled: null });
  assert.deepStrictEqual(client.parseSettings(settingsReply(false)), { status: 'available', enabled: false });
  assert.deepStrictEqual(client.parseSettings(settingsReply(true)), { status: 'available', enabled: true });
  for (const bad of [
    null, {}, { ok: false }, { ok: true, api: 2, enabled: true },
    { ok: true, api: 1, enabled: 'true' }, { ok: true, api: 1, version: 2, enabled: true }
  ]) {
    assert.strictEqual(client.parseSettings(bad), null);
    assert.deepStrictEqual(client.parseSettingsReply(bad), client.unavailable());
  }

  await withServer('read-disabled', () => settingsReply(false), async env => {
    const state = await client.read({ socket: env.socket, timeoutMs: 500 });
    assert.deepStrictEqual(state, { status: 'available', enabled: false });
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'telemetrySettings' });
  });

  await withServer('read-enabled', () => settingsReply(true), async env => {
    assert.deepStrictEqual(await client.read({ socket: env.socket, timeoutMs: 500 }),
      { status: 'available', enabled: true });
  });

  await withServer('set', (request, count) => {
    if (request.op === 'setTelemetryConsent') return settingsReply(request.enabled === true);
    return settingsReply(true);
  }, async env => {
    assert.deepStrictEqual(await client.set(true, { socket: env.socket, timeoutMs: 500 }),
      { status: 'available', enabled: true });
    assert.deepStrictEqual(env.requests[0], { api: 1, op: 'setTelemetryConsent', enabled: true });
    assert.deepStrictEqual(await client.set(false, { socket: env.socket, timeoutMs: 500 }),
      { status: 'available', enabled: false });
    assert.deepStrictEqual(env.requests[1], { api: 1, op: 'setTelemetryConsent', enabled: false });
    assert.strictEqual(await client.set('true', { socket: env.socket, timeoutMs: 500 }), null);
    assert.strictEqual(env.requests.length, 2);
  });

  await withServer('failed-set', () => ({ ok: false, error: 'TELEMETRY_SETTINGS_UNAVAILABLE' }), async env => {
    assert.strictEqual(await client.set(true, { socket: env.socket, timeoutMs: 500 }), null,
      'failed consent update must not report success');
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
  const missing = path.join(os.tmpdir(), 'nc-telemetry-missing-' + process.pid + '-' + Date.now() + '.sock');
  assert.deepStrictEqual(await client.read({ socket: missing, timeoutMs: 100 }), client.unavailable());
  assert.strictEqual(await client.set(true, { socket: missing, timeoutMs: 100 }), null);

  // View: default disabled state, explicit opt-in, Not now and enabled/disable state.
  {
    const cv = fakeCanvas();
    const actions = [];
    const rendered = view.render(cv, theme, value => value, {
      settings: client.parseSettings(settingsReply(false)), saving: false, error: false
    }, {
      onEnable: () => actions.push('enable'),
      onDisable: () => actions.push('disable'),
      onNotNow: () => actions.push('not-now')
    });
    assert.strictEqual(rendered.status, 'available');
    assert.strictEqual(rendered.enabled, false);
    assert.deepStrictEqual(rendered.targets.map(target => target.key),
      ['nc-telemetry-enable', 'nc-telemetry-not-now']);
    assert.deepStrictEqual(actions, [], 'opening/rendering settings must never opt in');
    const texts = cv.calls.text.map(entry => entry.value);
    assert.ok(texts.includes('Telemetry'));
    assert.ok(texts.includes('BMRMODZ telemetry is opt-in and disabled by default.'));
    assert.ok(texts.includes('Telemetry is disabled. No data is collected.'));
    assert.ok(texts.some(value => value.indexOf('Installed/enabled repository statistics') >= 0));
    assert.ok(texts.some(value => value.indexOf('Application launch counts') >= 0));
    assert.ok(texts.some(value => value.indexOf('Application usage across MGU activation cycles') >= 0));
    assert.ok(texts.some(value => value.indexOf('VIN, name or email') >= 0));
    assert.ok(texts.some(value => value.indexOf('GPS or routes') >= 0));
    assert.ok(texts.some(value => value.indexOf('Diagnostic data') >= 0));
    assert.ok(texts.some(value => value.indexOf('An activation is an MGU boot/wake cycle') >= 0));
    rendered.targets.find(target => target.key === 'nc-telemetry-enable').run();
    rendered.targets.find(target => target.key === 'nc-telemetry-not-now').run();
    assert.deepStrictEqual(actions, ['enable', 'not-now']);
  }

  {
    const cv = fakeCanvas();
    const actions = [];
    const rendered = view.render(cv, theme, value => value, {
      settings: client.parseSettings(settingsReply(true)), saving: false, error: false
    }, {
      onEnable: () => actions.push('enable'),
      onDisable: () => actions.push('disable'),
      onNotNow: () => actions.push('not-now')
    });
    assert.strictEqual(rendered.enabled, true);
    assert.deepStrictEqual(rendered.targets.map(target => target.key), ['nc-telemetry-disable']);
    const enabledText = cv.calls.text.map(entry => entry.value).join(' ').replace(/\s+/g, ' ');
    assert.ok(enabledText.includes('Telemetry is enabled. Counting starts from the current activation.'));
    rendered.targets[0].run();
    assert.deepStrictEqual(actions, ['disable']);
  }

  // Unavailable/checking/saving/error states never offer fake success or enable controls.
  for (const [settings, expected] of [
    [client.checking(), 'Checking telemetry settings...'],
    [client.unavailable(), 'Telemetry settings unavailable']
  ]) {
    const cv = fakeCanvas();
    const rendered = view.render(cv, theme, value => value, { settings: settings, saving: false, error: false }, {});
    assert.deepStrictEqual(rendered.targets, []);
    assert.ok(cv.calls.text.some(entry => entry.value === expected), expected);
  }
  {
    const cv = fakeCanvas();
    const rendered = view.render(cv, theme, value => value, {
      settings: client.parseSettings(settingsReply(false)), saving: true, error: true
    }, { onEnable() { throw Error('must not run while saving'); } });
    assert.deepStrictEqual(rendered.targets, []);
    assert.ok(cv.calls.text.some(entry => entry.value === 'Saving...'));
    assert.ok(cv.calls.text.some(entry => entry.value === 'Telemetry consent could not be updated.'));
  }

  // Main source integration: refresh after changes and failure-safe state handling.
  const main = fs.readFileSync(path.join(__dirname, 'main.js'), 'utf8');
  assert.ok(main.includes('telemetrySettingsClient.read()'));
  assert.ok(main.includes('telemetrySettingsClient.set(enabled)'));
  assert.ok(main.includes('const fresh = await telemetrySettingsClient.read();'));
  assert.ok(main.includes("if (telemetry.status !== 'available' && !ctx.isPreview) log.warn('Notification Center telemetry settings: unavailable');"));
  assert.ok(main.includes("telemetrySettings = await telemetrySettingsClient.read();"));
  assert.ok(main.includes('telemetryError = true;'));
  assert.ok(main.includes('onEnable: () =>'));
  assert.ok(main.includes('onNotNow: () =>'));
  assert.ok(main.includes("['0.2.12', 'Added opt-in telemetry consent to settings.']"));
  assert.ok(main.includes('page === INFO || page === TELEMETRY'));
  assert.ok(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8').includes('"version": "0.2.12"'));
  assert.ok(fs.readFileSync(path.join(__dirname, 'app.json'), 'utf8').includes('"bmrmodz-background-tool": "0.3.25"'));

  console.log('Notification Center telemetry consent client, UI states, translations and integration checks PASS');
})().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
