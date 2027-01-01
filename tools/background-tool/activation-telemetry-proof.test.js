'use strict';
const assert = require('assert').strict || require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const proofModule = require('./activation-telemetry-proof');
const { serve } = require('./service');

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bt-telemetry-proof-' + tag + '-'));
}
function removeTree(target) {
  let stat;
  try { stat = fs.lstatSync(target); } catch (_) { return; }
  if (stat.isSymbolicLink() || stat.isFile()) { fs.unlinkSync(target); return; }
  for (const name of fs.readdirSync(target)) removeTree(path.join(target, name));
  fs.rmdirSync(target);
}
function cleanup(dir) {
  for (const name of fs.readdirSync(dir)) {
    try { fs.unlinkSync(path.join(dir, name)); } catch (_) { /* ignored */ }
  }
  try { fs.rmdirSync(dir); } catch (_) { /* ignored */ }
}

function proofIo(root, uid, overrides) {
  const opts = overrides || {};
  const fakeRoot = '/var/opt/public/oap/oap_' + uid;
  const realRoot = fs.realpathSync(root);
  let nextFd = 100;
  const fds = new Map();
  const stats = new Map();
  function statFor(real, relative) {
    const st = fs.statSync(real);
    let fileUid = uid, gid = uid, mode = st.isDirectory() ? 0o040700 : 0o100600;
    if (st.isDirectory() && (relative === '' || relative === 'source')) {
      fileUid = 12201; gid = 12201; mode = opts.installerDirMode === undefined ? 0o040755 : opts.installerDirMode;
    }
    if (st.isFile() && relative === path.join('source', 'package.json')) {
      fileUid = 12201; gid = 12201; mode = opts.packageMode === undefined ? 0o100644 : opts.packageMode;
    }
    if (st.isDirectory() && relative === 'data') {
      fileUid = opts.dataUid === undefined ? uid : opts.dataUid;
      gid = opts.dataGid === undefined ? uid : opts.dataGid;
      mode = opts.dataMode === undefined ? 0o040700 : opts.dataMode;
    }
    if (st.isFile() && relative === path.join('data', proofModule.HANDOFF)) {
      fileUid = opts.proofUid === undefined ? uid : opts.proofUid;
      gid = opts.proofGid === undefined ? uid : opts.proofGid;
      mode = opts.proofMode === undefined ? 0o100600 : opts.proofMode;
    }
    return {
      isDirectory: () => st.isDirectory(), isFile: () => st.isFile(), isSymbolicLink: () => false,
      size: st.size, uid: fileUid, gid: gid, mode: mode
    };
  }
  function translate(name) {
    if (name === fakeRoot) return realRoot;
    if (name.indexOf(fakeRoot + '/') === 0) return path.join(realRoot, name.slice(fakeRoot.length + 1));
    const match = /^\/proc\/self\/fd\/(\d+)(\/.*)?$/.exec(name);
    if (match && fds.has(Number(match[1]))) return path.join(fds.get(Number(match[1])), match[2] || '');
    return null;
  }
  return {
    constants: fs.constants,
    realpathSync: () => path.join(fakeRoot, 'data'),
    openSync(name) {
      const real = translate(name);
      if (!real || !fs.existsSync(real)) throw Error('missing fake path ' + name);
      const fd = nextFd++;
      const relative = path.relative(realRoot, real);
      fds.set(fd, real);
      stats.set(fd, statFor(real, relative));
      return fd;
    },
    fstatSync(fd) { return stats.get(fd); },
    readFileSync(fd) { return fs.readFileSync(fds.get(fd), 'utf8'); },
    closeSync(fd) { fds.delete(fd); stats.delete(fd); }
  };
}

function writeProofFixture(root, uid, packageName, proof, overrides) {
  fs.mkdirSync(path.join(root, 'source'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0' }));
  fs.writeFileSync(path.join(root, 'data', proofModule.HANDOFF), JSON.stringify(proof));
  return proofIo(root, uid, overrides);
}

// Proof reader validation of path ownership, permissions and contents.
{
  const root = tempDir('module');
  const token = 'a'.repeat(64);
  const proof = { token, issuedAt: 1000000 };
  try {
    const io = writeProofFixture(root, 12255, 'osa', proof);
    assert.deepStrictEqual(proofModule.readProof('/var/opt/public/oap/oap_12255/data', io), {
      appId: 'osa', token, issuedAt: 1000000
    });

    // Package name identifies the application; another package.json changes identity.
    fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: 'dpf' }));
    assert.strictEqual(proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)).appId, 'dpf');
    assert.strictEqual(proofModule.validateProof(
      proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)), 'osa', 1001000
    ), false, 'proof for another application must not validate for osa');

    // Malformed package name is rejected.
    fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: 'Bad Name' }));
    assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)),
      /Invalid telemetry package/);
    fs.writeFileSync(path.join(root, 'source', 'package.json'), JSON.stringify({ name: 'osa' }));

    // Malformed/missing/invalid proof contents are rejected.
    fs.writeFileSync(path.join(root, 'data', proofModule.HANDOFF), '{broken');
    assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)));
    for (const invalid of [
      {}, { token: 'a'.repeat(63), issuedAt: 1 }, { token: token, issuedAt: 'now' },
      { token: token, issuedAt: 1.5 }, { token: token }, { token: 'G'.repeat(64), issuedAt: 1 },
      { token: token, issuedAt: -1 }
    ]) {
      fs.writeFileSync(path.join(root, 'data', proofModule.HANDOFF), JSON.stringify(invalid));
      assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)),
        JSON.stringify(invalid));
    }
    fs.unlinkSync(path.join(root, 'data', proofModule.HANDOFF));
    assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data', proofIo(root, 12255)));

    // File permissions and ownership must be protected.
    fs.writeFileSync(path.join(root, 'data', proofModule.HANDOFF), JSON.stringify(proof));
    for (const overrides of [
      { proofMode: 0o100644 }, { proofMode: 0o100400 }, { proofUid: 12256 },
      { dataMode: 0o040701 }, { dataUid: 12256, dataGid: 12256 },
      { installerDirMode: 0o040775 }, { packageMode: 0o100664 }
    ]) {
      assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data',
        proofIo(root, 12255, overrides)), JSON.stringify(overrides));
    }

    // Simulated real path escaping the OAP package layout is rejected.
    const badPathIo = proofIo(root, 12255);
    badPathIo.realpathSync = () => '/tmp/oap_12255/data';
    assert.throws(() => proofModule.readProof('/var/opt/public/oap/oap_12255/data', badPathIo),
      /Invalid telemetry package path/);
  } finally {
    removeTree(root);
  }
}

// Freshness, identity and token checks.
{
  const token = 'b'.repeat(64);
  const proof = { appId: 'osa', token, issuedAt: 1000000 };
  assert.strictEqual(proofModule.validateProof(proof, 'osa', 1000000), true);
  assert.strictEqual(proofModule.validateProof(proof, 'osa', 1030000), true);
  assert.strictEqual(proofModule.validateProof(proof, 'osa', 1030001), false, 'stale proof rejected');
  assert.strictEqual(proofModule.validateProof(proof, 'osa', 999999), false, 'future proof rejected');
  assert.strictEqual(proofModule.validateProof(Object.assign({}, proof, { appId: 'dpf' }), 'osa', 1000000), false);
  assert.strictEqual(proofModule.validateProof(Object.assign({}, proof, { token: 'x' }), 'osa', 1000000), false);
  assert.strictEqual(proofModule.validateProof(null, 'osa', 1000000), false);
  assert.strictEqual(proofModule.tokenMatches(token, token), true);
  assert.strictEqual(proofModule.tokenMatches(token, 'b'.repeat(63)), false);
  assert.strictEqual(proofModule.tokenMatches(token, 'c'.repeat(64)), false);
  assert.strictEqual(proofModule.tokenMatches('not-a-token', 'not-a-token'), false);
}

(async () => {
  const dir = tempDir('service');
  const socket = path.join(dir, 'ctl.sock');
  const stateFile = path.join(dir, 'activation-telemetry.json');
  const activation = { id: 'msn-proof-service' };
  const now = { value: 1700000000000 };
  const tokens = {
    osa: '1'.repeat(64),
    dpf: '2'.repeat(64),
    third: '3'.repeat(64)
  };
  const osaDir = '/var/opt/public/oap/oap_12255/data';
  const dpfDir = '/var/opt/public/oap/oap_12260/data';
  const thirdDir = '/var/opt/public/oap/oap_12259/data';
  const proofs = {
    [osaDir]: { appId: 'osa', token: tokens.osa, issuedAt: now.value - 1000 },
    [dpfDir]: { appId: 'dpf', token: tokens.dpf, issuedAt: now.value - 1000 },
    [thirdDir]: { appId: 'jap_ridetube', token: tokens.third, issuedAt: now.value - 1000 }
  };
  const storeNotify = {
    register: () => ({ ok: false, error: 'UNSUPPORTED' }),
    start: function () {},
    close: function () {},
    infoStatus: () => null,
    activationId: () => activation.id
  };
  const s = serve({
    socket,
    state: path.join(dir, 'rules.json'),
    connect: async () => { throw Error('Unexpected connection'); },
    storeNotify,
    telemetryProof: directory => {
      if (!proofs[directory]) throw Error('missing proof');
      return proofs[directory];
    },
    now: () => now.value
  });
  const ask = req => new Promise((resolve, reject) => {
    const c = net.createConnection(socket);
    let raw = '';
    c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
    c.on('data', chunk => { raw += chunk; });
    c.on('end', () => { try { resolve(JSON.parse(raw)); } catch (error) { reject(error); } });
    c.on('error', reject);
  });
  const waitClose = () => new Promise(resolve => s.server.once('close', resolve));
  const launch = (appId, directory, token, extra) => Object.assign({
    api: 1, op: 'appLaunch', appId, directory, token
  }, extra || {});
  const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  try {
    await new Promise((resolve, reject) => {
      s.server.once('listening', resolve);
      s.server.once('error', reject);
    });
    // Disabled consent rejects even valid proof and creates no state.
    assert.strictEqual((await ask(launch('osa', osaDir, tokens.osa))).error, 'TELEMETRY_DISABLED');
    assert.strictEqual(fs.existsSync(stateFile), false);
    await ask({ api: 1, op: 'setTelemetryConsent', enabled: true });
    const initial = readState();

    // Valid proof accepted.
    assert.deepStrictEqual(await ask(launch('osa', osaDir, tokens.osa)), { ok: true, api: 1 });
    let saved = readState();
    assert.strictEqual(saved.appLaunches.osa, 1);
    assert.strictEqual(saved.appActivations.osa, 1);
    // Another authorized application with its own valid proof remains compatible.
    assert.deepStrictEqual(await ask(launch('dpf', dpfDir, tokens.dpf)), { ok: true, api: 1 });
    saved = readState();
    assert.strictEqual(saved.appLaunches.dpf, 1);
    assert.strictEqual(saved.appActivations.dpf, 1);

    const beforeRejected = readState();
    // Missing proof fields.
    assert.strictEqual((await ask({ api: 1, op: 'appLaunch', appId: 'osa' })).error, 'INVALID_REQUEST');
    // Invalid proof token / malformed proof / stale or future proof.
    assert.strictEqual((await ask(launch('osa', osaDir, '9'.repeat(64)))).error, 'PROOF_REJECTED');
    assert.strictEqual((await ask(launch('osa', osaDir, 'bad'))).error, 'INVALID_REQUEST');
    assert.strictEqual((await ask(launch('osa', '/var/opt/missing/data', tokens.osa))).error, 'PROOF_REJECTED');
    proofs[osaDir] = { appId: 'osa', token: tokens.osa, issuedAt: now.value - 30001 };
    assert.strictEqual((await ask(launch('osa', osaDir, tokens.osa))).error, 'PROOF_REJECTED');
    proofs[osaDir] = { appId: 'osa', token: tokens.osa, issuedAt: now.value + 1 };
    assert.strictEqual((await ask(launch('osa', osaDir, tokens.osa))).error, 'PROOF_REJECTED');
    proofs[osaDir] = { appId: 'osa', token: tokens.osa, issuedAt: now.value - 1000 };
    for (const invalid of [
      null, {}, { appId: 'osa', token: tokens.osa }, { appId: 'osa', token: 'x', issuedAt: now.value },
      { appId: 'osa', token: tokens.osa, issuedAt: 'now' }
    ]) {
      proofs[osaDir] = invalid;
      assert.strictEqual((await ask(launch('osa', osaDir, tokens.osa))).error, 'PROOF_REJECTED');
    }
    proofs[osaDir] = { appId: 'osa', token: tokens.osa, issuedAt: now.value - 1000 };

    // Proof belonging to another application is rejected.
    assert.strictEqual((await ask(launch('osa', dpfDir, tokens.dpf))).error, 'APP_NOT_AUTHORIZED');
    assert.strictEqual((await ask(launch('dpf', osaDir, tokens.osa))).error, 'APP_NOT_AUTHORIZED');
    // Third-party application cannot impersonate an authorized app or report itself.
    assert.strictEqual((await ask(launch('osa', thirdDir, tokens.third))).error, 'APP_NOT_AUTHORIZED');
    assert.strictEqual((await ask(launch('jap_ridetube', thirdDir, tokens.third))).error, 'APP_NOT_AUTHORIZED');
    // Client-supplied activation ID is rejected rather than trusted.
    assert.strictEqual((await ask(launch('osa', osaDir, tokens.osa, { activationId: 'fake' }))).error,
      'INVALID_REQUEST');
    assert.deepStrictEqual(readState(), beforeRejected, 'rejected launches must not change counters');
  } finally {
    s.close();
    await waitClose();
    cleanup(dir);
  }
  console.log('Activation telemetry proof handoff security tests passed');
})().catch(error => {
  console.error(error && error.stack || error);
  process.exitCode = 1;
});
