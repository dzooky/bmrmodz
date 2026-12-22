'use strict';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { serve } = require('./service');
const { create, readProof, APP_NAME } = require('./climate-registration');
const { create: createPublisher } = require('../../apps/climate-comfort/climate-registration');
const ccManifest = require('../../apps/climate-comfort/app.json');

assert.strictEqual(APP_NAME, 'climate-comfort');
assert.strictEqual(ccManifest.id, 'climate-comfort');
assert.strictEqual(ccManifest.requires['bmrmodz-background-tool'], '0.3.16');
const obsoleteIdentity = ['cc', 'dev'].join('-');
assert.ok(!fs.readFileSync(path.join(__dirname, 'climate-registration.js'), 'utf8').includes(obsoleteIdentity));


function productionProofIo(root, packageName) {
    const constants = fs.constants;
    let nextFd = 100;
    const fds = new Map();
    const fakeRoot = '/var/opt/public/oap/oap_12203';
    const realRoot = fs.realpathSync(root);
    const statFor = (real) => {
        const st = fs.statSync(real);
        const rel = path.relative(realRoot, real);
        let uid = 12203, gid = 12203, mode = st.isDirectory() ? 0o040700 : 0o100600;
        if (st.isDirectory() && (rel === '' || rel === 'source')) { uid = 12201; gid = 12201; mode = 0o040700; }
        if (st.isFile() && rel === path.join('source', 'package.json')) { uid = 12201; gid = 12201; mode = 0o100644; }
        return { isDirectory: () => st.isDirectory(), isFile: () => st.isFile(), size: st.size, uid, gid, mode };
    };
    const translate = (name) => {
        if (name.startsWith(fakeRoot)) return path.join(realRoot, name.slice(fakeRoot.length));
        const match = /^\/proc\/self\/fd\/(\d+)(\/.*)?$/.exec(name);
        if (match && fds.has(Number(match[1]))) return path.join(fds.get(Number(match[1])), match[2] || '');
        return name;
    };
    return {
        constants,
        realpathSync: () => path.join(fakeRoot, 'data'),
        openSync(name) {
            const real = translate(name);
            const fd = nextFd++;
            fds.set(fd, real);
            fds.set('stat:' + fd, statFor(real));
            return fd;
        },
        fstatSync(fd) { return fds.get('stat:' + fd); },
        readFileSync(fd, enc) { return fs.readFileSync(fds.get(fd), enc); },
        closeSync(fd) { fds.delete(fd); fds.delete('stat:' + fd); },
    };
}

function verifyProductionProof() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-proof-'));
    try {
        fs.mkdirSync(path.join(dir, 'source'));
        fs.mkdirSync(path.join(dir, 'data'));
        const handoff = path.join(dir, 'data', 'background-climate-request.json');
        const payload = {
            token: 'b'.repeat(64), issuedAt: Date.now(),
            settings: { appEnabled: true, temperatureSource: 'outside', frontLeftHeatingLevel: 2, seatBeltCheckMinutes: 4 },
        };
        fs.writeFileSync(path.join(dir, 'source', 'package.json'), JSON.stringify({ name: 'climate-comfort' }));
        fs.writeFileSync(handoff, JSON.stringify(payload));
        const incoming = readProof('/var/opt/public/oap/oap_12203/data', productionProofIo(dir, 'climate-comfort'));
        assert.strictEqual(incoming.settings.frontLeftHeatingLevel, 2);
        fs.writeFileSync(path.join(dir, 'source', 'package.json'), JSON.stringify({ name: 'other-app' }));
        assert.throws(() => readProof('/var/opt/public/oap/oap_12203/data', productionProofIo(dir, 'other-app')), /Unauthorized Climate Comfort caller/);
    } finally {
        for (const sub of ['source', 'data']) {
            for (const f of fs.readdirSync(path.join(dir, sub))) fs.unlinkSync(path.join(dir, sub, f));
            fs.rmdirSync(path.join(dir, sub));
        }
        fs.rmdirSync(dir);
    }
}

function ask(socket, request) {
    return new Promise((resolve, reject) => {
        const client = net.createConnection(socket);
        let raw = '';
        client.setEncoding('utf8');
        client.on('error', reject);
        client.on('connect', () => client.write(JSON.stringify(request) + '\n'));
        client.on('data', part => { raw += part; });
        client.on('end', () => { try { resolve(JSON.parse(raw)); } catch (error) { reject(error); } });
    });
}

async function main() {
    verifyProductionProof();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-registered-'));
    const socket = path.join(dir, 'bg.sock'), state = path.join(dir, 'rules.json');
    const saved = path.join(dir, 'climate.json'), handoff = path.join(dir, 'background-climate-request.json');
    let service;
    try {
        let reads = 0;
        const registration = create(saved, { proof(directory) {
            assert.equal(directory, dir);
            reads++;
            assert.equal(fs.statSync(handoff).mode & 0o777, 0o600);
            return JSON.parse(fs.readFileSync(handoff, 'utf8'));
        } });
        service = serve({ socket, state, climateRegistration: registration });
        await new Promise(resolve => service.server.once('listening', resolve));
        assert.equal(registration.status(), 'waiting-for-registration');
        assert.equal(reads, 0);
        assert.equal((await ask(socket, { api: 1, op: 'registerClimate', directory: dir, token: 'a'.repeat(64) })).ok, false);
        assert.equal((await ask(socket, { api: 1, op: 'registerClimate', appId: 'climate-comfort', settings: { appEnabled: true } })).ok, false);

        const settings = { appEnabled: true, temperatureSource: 'outside', frontLeftHeatingLevel: 2, seatBeltCheckMinutes: 4 };
        let changed, publishResult;
        createPublisher({ dataDir: dir, settings: { get: key => settings[key], onChange: fn => { changed = fn; } } }, (directory, token) => {
            publishResult = ask(socket, { api: 1, op: 'registerClimate', directory, token }).then(value => value.ok);
            return publishResult;
        });
        assert.equal(await publishResult, true);
        assert.equal(registration.settings().frontLeftHeatingLevel, 2);
        assert.equal(registration.settings().seatBeltCheckMinutes, 4);
        assert.equal(registration.status(), 'registered');
        const activeReads = reads;
        fs.unlinkSync(handoff);
        const restarted = create(saved, { proof() { throw Error('Startup must not check CC'); } });
        assert.deepStrictEqual(restarted.settings(), registration.settings());
        assert.equal(reads, activeReads, 'saved CC settings require no access to the app');
        settings.appEnabled = false;
        changed('appEnabled');
        assert.equal(await publishResult, true);
        assert.equal(registration.settings(), null);
        assert.equal(create(saved).status(), 'cc-disabled');
        console.log('Public Climate Comfort publishes authenticated settings and disable over IPC; Background Tool reloads without CC PASS');
    } finally {
        if (service) await new Promise(resolve => { service.server.once('close', resolve); service.close(); });
        for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
        fs.rmdirSync(dir);
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
