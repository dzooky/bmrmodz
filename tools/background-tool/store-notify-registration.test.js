'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const reg = require('./store-notify-registration');

const good = {
  backgroundUpdates: true,
  notifyUpdates: true,
  notifyKombi: true,
  notifyHud: true,
  automaticInstall: true,
  automaticRestart: false,
  cluster6wbAvailable: true,
  hudAvailable: false,
  notificationFlashes: 3,
  language: 'sk',
  targets: ['kombi'],
  timing: { blinkMs: 500, durationMs: 2500 },
  message: 'Wi-Fi pripojené'
};
assert.deepEqual(reg.normalize(good), good);
// Older app handoffs without the automatic-install switches keep them OFF.
assert.deepEqual(reg.normalize(Object.assign({}, good, { automaticInstall: undefined, automaticRestart: undefined })),
  Object.assign({}, good, { automaticInstall: false, automaticRestart: false }));
assert.deepEqual(reg.normalize(Object.assign({}, good, { automaticInstall: 'yes', automaticRestart: 1 })),
  Object.assign({}, good, { automaticInstall: false, automaticRestart: false }));
assert.deepEqual(reg.normalize(Object.assign({}, good, { notificationFlashes: 5, timing: { blinkMs: 500, durationMs: 4500 } })).timing,
  { blinkMs: 500, durationMs: 4500 });
const durationGood = Object.assign({}, good, {
  notificationFlashes: undefined,
  notificationDuration: 4,
  timing: { blinkMs: 0, durationMs: 4000 }
});
delete durationGood.notificationFlashes;
assert.deepEqual(reg.normalize(durationGood), durationGood);
const duration3 = Object.assign({}, good, {
  notificationFlashes: undefined,
  notificationDuration: 3,
  timing: { blinkMs: 0, durationMs: 3000 }
});
delete duration3.notificationFlashes;
assert.deepEqual(reg.normalize(duration3), duration3);
const app0118 = {
  backgroundUpdates: true,
  notifyUpdates: true,
  notifyKombi: true,
  notifyHud: true,
  automaticInstall: true,
  automaticRestart: false,
  cluster6wbAvailable: true,
  hudAvailable: true,
  notificationDuration: 3,
  language: 'sk',
  targets: ['kombi', 'hud'],
  timing: { blinkMs: 0, durationMs: 3000 },
  message: 'Internet connected'
};
assert.deepEqual(reg.normalize(app0118), app0118);
for (const seconds of [1, 5]) {
  const boundary = Object.assign({}, duration3, {
    notificationDuration: seconds,
    timing: { blinkMs: 0, durationMs: seconds * 1000 }
  });
  assert.deepEqual(reg.normalize(boundary), boundary);
}
for (const badTiming of [
  { blinkMs: 0, durationMs: 2500 },
  { blinkMs: 500, durationMs: 4000 }
]) {
  assert.throws(() => reg.normalize(Object.assign({}, durationGood, { timing: badTiming })));
}
for (const badDuration of [0, 6, 'x', undefined]) {
  const bad = Object.assign({}, durationGood, { notificationDuration: badDuration });
  if (badDuration === undefined) {
    assert.throws(() => reg.normalize(bad));
  } else {
    assert.throws(() => reg.normalize(bad));
  }
}
for (const bad of [
  Object.assign({}, good, { notificationFlashes: 0 }),
  Object.assign({}, good, { notificationFlashes: 6 }),
  Object.assign({}, good, { timing: { blinkMs: 500, durationMs: 500 } }),
  Object.assign({}, good, { message: '' }),
  Object.assign({}, good, { message: 'x'.repeat(91) }),
  Object.assign({}, good, { targets: ['kombi', 'kombi'] }),
  Object.assign({}, good, { targets: ['unknown'] })
]) assert.throws(() => reg.normalize(bad));
assert.equal(reg.normalize(Object.assign({}, good, { language: 'xx' })).language, 'xx');
assert.equal(reg.normalize(Object.assign({}, good, { language: 'sk-SK' })).language, 'sk-SK');
assert.equal(reg.normalize(Object.assign({}, good, { language: '' })).language, 'en');
assert.equal(reg.normalize(Object.assign({}, good, { language: undefined })).language, 'en');
assert.equal(reg.normalize(Object.assign({}, good, { language: 'bad language' })).language, 'en');

// The protected proof accepts the new App Update Manager package identity and
// rejects the former private-test package name.
function proofFixture(pkgName) {
  const directory = '/var/opt/public/oap/oap_12260/data';
  const paths = {
    '/var/opt/public/oap/oap_12260': { dir: true, uid: 12201, gid: 12201, mode: 0o755, size: 0 },
    '/proc/self/fd/10/source': { dir: true, uid: 12201, gid: 12201, mode: 0o755, size: 0 },
    '/proc/self/fd/11/package.json': {
      dir: false, uid: 12201, gid: 12201, mode: 0o644, size: 120,
      content: JSON.stringify({ name: pkgName, version: '0.2.0' })
    },
    '/proc/self/fd/10/data': { dir: true, uid: 12260, gid: 12260, mode: 0o700, size: 0 },
    [`/proc/self/fd/13/${reg.HANDOFF}`]: {
      dir: false, uid: 12260, gid: 12260, mode: 0o600, size: 200,
      content: JSON.stringify({ token: 'c'.repeat(64), issuedAt: 1000, settings: app0118 })
    }
  };
  let nextFd = 10;
  const opened = {};
  function statFor(path, info) {
    return {
      uid: info.uid, gid: info.gid, mode: info.mode, size: info.size,
      isDirectory: () => info.dir, isFile: () => !info.dir
    };
  }
  const io = {
    constants: fs.constants,
    realpathSync: value => value,
    openSync: name => {
      if (!paths[name]) throw Error('missing fake path ' + name);
      const fd = nextFd++;
      opened[fd] = paths[name];
      return fd;
    },
    fstatSync: fd => statFor('', opened[fd]),
    readFileSync: fd => opened[fd].content,
    closeSync: fd => { delete opened[fd]; }
  };
  return { directory, io };
}
const acceptedProof = proofFixture('app-update-manager');
assert.deepEqual(reg.readProof(acceptedProof.directory, acceptedProof.io).settings, app0118);
const legacyProof = proofFixture('mgu-store-notify');
assert.throws(() => reg.readProof(legacyProof.directory, legacyProof.io), /Unauthorized app/);

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-reg-'));
  const file = path.join(dir, 'registration.json');
  let now = 100000;
  const token = 'a'.repeat(64);
  const issuedAt = now - 1000;
  const proof = () => ({ token, issuedAt, settings: good });
  const store = reg.create(file, { proof, now: () => now });
  assert.equal(store.status(), 'waiting-for-registration');
  assert.deepEqual(store.register({ directory: '/tmp/app', token }), { ok: true, registered: true });
  assert.equal(store.status(), 'registered');
  assert.deepEqual(store.settings(), good);
  const stat = fs.statSync(file);
  assert.equal(stat.mode & 0o777, 0o600);
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!/ssid|psk|password/i.test(text));
  assert.equal(store.register({ directory: '/tmp/app', token: 'b'.repeat(64) }).ok, false);
  now += 60000;
  assert.equal(store.register({ directory: '/tmp/app', token }).ok, false, 'stale registration accepted');
  const changed = Object.assign({}, good, { notificationFlashes: 5, timing: { blinkMs: 500, durationMs: 4500 } });
  const store2 = reg.create(file, { proof: () => ({ token, issuedAt: now, settings: changed }), now: () => now });
  assert.equal(store2.register({ directory: '/tmp/app', token }).ok, true);
  assert.equal(store2.settings().notificationFlashes, 5);
  for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
  fs.rmdirSync(dir);
  console.log('app-update-manager registration handoff tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
