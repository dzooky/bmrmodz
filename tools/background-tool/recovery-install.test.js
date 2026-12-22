'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const activate = require('./activate');

function mkdirp(dir) {
    const parts = path.resolve(dir).split(path.sep);
    let current = '';
    for (const part of parts) {
        if (!part) { current = path.sep; continue; }
        current = path.join(current || path.sep, part);
        try { fs.mkdirSync(current); } catch (error) {
            if (!error || error.code !== 'EEXIST') throw error;
        }
    }
}

function removeDir(dir) {
    let entries;
    try { entries = fs.readdirSync(dir); } catch (_) { return; }
    for (const name of entries) {
        const file = path.join(dir, name);
        try {
            const stat = fs.lstatSync(file);
            if (stat.isDirectory()) removeDir(file);
            else fs.unlinkSync(file);
        } catch (_) {}
    }
    try { fs.rmdirSync(dir); } catch (_) {}
}

(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-activate-'));
    const root = path.join(dir, 'root');
    const etc = path.join(root, 'etc');
    const systemdDir = path.join(etc, 'systemd', 'system');
    const varOpt = path.join(root, 'var', 'opt');
    const recmgrFile = path.join(etc, 'recmgr-restartlist.conf');
    mkdirp(path.dirname(recmgrFile));
    const recmgrOriginal = [
        '[WhitelistExitSuccess]',
        'stock-service',
        'bmrmodz-background-tool',
        '',
        '[Whitelist]',
        'stock-service',
        'bmrmodz-background-tool',
        '',
        '[ForceRestartList]',
        'hmi',
        ''
    ].join('\n');
    fs.writeFileSync(recmgrFile, recmgrOriginal);

    // Name insertion adds to both whitelist sections only once, preserves
    // other entries and sections, and handles missing names.
    let next = activate.addRecmgrNames(recmgrOriginal, ['bmrmodz-background-tool-recovery']);
    next = activate.addRecmgrNames(next, ['bmrmodz-background-tool-recovery']);
    const lines = next.split('\n');
    assert.equal(lines.filter(line => line === 'bmrmodz-background-tool-recovery').length, 2);
    assert.ok(next.indexOf('[WhitelistExitSuccess]') >= 0 && next.indexOf('[Whitelist]') >= 0);
    assert.ok(next.indexOf('stock-service') >= 0 && next.indexOf('hmi') >= 0);
    const forceIndex = next.indexOf('[ForceRestartList]');
    assert.equal(next.slice(forceIndex).indexOf('bmrmodz-background-tool-recovery'), -1);
    assert.equal(activate.addRecmgrNames('no sections', ['bmrmodz-background-tool-recovery']), 'no sections');

    // Root read-only detection for the rootfs window.
    assert.equal(activate.rootIsReadOnly('/dev/root / ext4 ro,relatime 0 0\n'), true);
    assert.equal(activate.rootIsReadOnly('/dev/root / ext4 rw,relatime 0 0\n'), false);

    const calls = [];
    const logs = [];
    const options = {
        root,
        varOpt,
        systemdDir,
        recmgrFile,
        sourceDir: __dirname,
        log: line => logs.push(line),
        runSystemctl: args => { calls.push(args.join(' ')); }
    };
    const result = activate.install(options);
    assert.equal(result.status, 'recovery installed');
    assert.equal(result.version, '0.3.16');
    assert.equal(result.recmgrChanged, true);
    const recoveryDir = path.join(varOpt, 'bmrmodz-background-tool', 'recovery');
    assert.ok(fs.existsSync(path.join(recoveryDir, 'task-recovery.js')));
    assert.ok(fs.existsSync(path.join(recoveryDir, 'pending-restart-observer.js')));
    assert.equal(fs.readFileSync(path.join(recoveryDir, 'version'), 'utf8').trim(), '0.3.16');
    assert.equal(fs.statSync(path.join(recoveryDir, 'task-recovery.js')).mode & 0o777, 0o644);

    const serviceUnit = fs.readFileSync(path.join(systemdDir, activate.RECOVERY_SERVICE), 'utf8');
    const timerUnit = fs.readFileSync(path.join(systemdDir, activate.RECOVERY_TIMER), 'utf8');
    assert.ok(serviceUnit.indexOf('/var/opt/bmrmodz-background-tool/recovery/task-recovery.js') >= 0);
    assert.ok(serviceUnit.indexOf('LimitCORE=1') >= 0);
    assert.ok(/^OnUnitActiveSec=30s$/m.test(timerUnit));
    assert.equal(fs.readlinkSync(path.join(systemdDir, 'multi-user.target.wants', activate.RECOVERY_TIMER)),
        '../' + activate.RECOVERY_TIMER);
    const recmgr = fs.readFileSync(recmgrFile, 'utf8');
    assert.equal(recmgr.split('\n').filter(line => line === 'bmrmodz-background-tool-recovery').length, 2);
    assert.deepEqual(calls, [
        'daemon-reload',
        'reset-failed bmrmodz-background-tool-recovery.service bmrmodz-background-tool-recovery.timer',
        'enable bmrmodz-background-tool-recovery.timer',
        'restart bmrmodz-background-tool-recovery.timer'
    ]);
    assert.ok(logs.some(line => /recovery installed version=0\.3\.16/.test(line)));

    // Idempotent second run: no duplicate recmgr entries, same units, no new
    // state; daemon-reload/restart still refresh the timer safely.
    const calls2 = [];
    const result2 = activate.install(Object.assign({}, options, {
        runSystemctl: args => { calls2.push(args.join(' ')); }
    }));
    assert.equal(result2.recmgrChanged, false);
    assert.equal(fs.readFileSync(recmgrFile, 'utf8'), recmgr);
    assert.deepEqual(calls2, calls);
    assert.equal(fs.readFileSync(path.join(systemdDir, activate.RECOVERY_TIMER), 'utf8'), timerUnit);

    // A missing recmgr file is skipped safely; the recovery units still install.
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-activate2-'));
    const calls3 = [];
    const result3 = activate.install({
        root: dir2,
        systemdDir: path.join(dir2, 'etc/systemd/system'),
        recmgrFile: path.join(dir2, 'etc/recmgr-restartlist.conf'),
        sourceDir: __dirname,
        runSystemctl: args => { calls3.push(args.join(' ')); }
    });
    assert.equal(result3.recmgrChanged, false);
    assert.equal(calls3.length, 4);
    assert.ok(fs.existsSync(path.join(dir2, 'etc/systemd/system', activate.RECOVERY_TIMER)));

    // Rootfs window remounts only when / is read-only and restores ro afterwards.
    const mounts = path.join(dir2, 'mounts');
    fs.writeFileSync(mounts, 'rootfs / rootfs ro,relatime 0 0\n');
    const commands = [];
    activate.withWritableRoot({
        root: '/',
        mountsFile: mounts,
        runCommand: (command, args) => { commands.push(command + ' ' + args.join(' ')); }
    }, () => {
        commands.push('write');
    });
    assert.deepEqual(commands, [
        'mount -o remount,rw /',
        'write',
        'sync ',
        'mount -o remount,ro /'
    ]);

    removeDir(dir);
    removeDir(dir2);
    console.log('Recovery activate installation checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
