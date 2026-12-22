'use strict';

// Background Tool activate hook (installed by MGU Deploy on every version
// with this hook). Installs the version-independent recovery watchdog:
//
// - task-recovery.js and pending-restart-observer.js are copied to the
//   unversioned /var/opt/<id>/recovery/ directory, so they remain through an
//   update or rollback of the Background Tool (a rollback to 0.3.7 has no
//   recovery units, activate or recovery files of its own).
// - the recovery service and timer are written directly to
//   /etc/systemd/system (not declared in component.json), so MGU Deploy's
//   unit ownership does not remove them when the tool is rolled back. The
//   unit names are added to recmgr's restart list, enabled and started now.
//
// The hook is idempotent; a failure fails the install and Deploy rolls back.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cp = require('child_process');

const RECOVERY_SERVICE = 'bmrmodz-background-tool-recovery.service';
const RECOVERY_TIMER = 'bmrmodz-background-tool-recovery.timer';
const RECOVERY_NETWORK_NAME = 'bmrmodz-background-tool-recovery';
const RECMGR_SECTIONS = ['WhitelistExitSuccess', 'Whitelist'];

function mkdirp(dir, mode) {
    const parts = path.resolve(dir).split(path.sep);
    let current = '';
    for (const part of parts) {
        if (!part) { current = path.sep; continue; }
        current = current && current !== path.sep ? path.join(current, part) : path.join(current, part);
        let stat = null;
        try { stat = fs.statSync(current); } catch (_) {}
        if (stat) {
            if (!stat.isDirectory()) throw Error('not a directory: ' + current);
            continue;
        }
        fs.mkdirSync(current, mode || 0o755);
        try { fs.chmodSync(current, mode || 0o755); } catch (_) {}
    }
}

function writeFileAtomic(file, data, mode) {
    const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    try {
        fs.writeFileSync(tmp, data, { mode: mode || 0o644 });
        try { fs.chmodSync(tmp, mode || 0o644); } catch (_) {}
        fs.renameSync(tmp, file);
    } catch (error) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        throw error;
    }
}

function rootIsReadOnly(mounts) {
    const lines = String(mounts || '').split('\n');
    for (const line of lines) {
        const fields = line.trim().split(/\s+/);
        if (fields.length < 4) continue;
        if (fields[1] !== '/') continue;
        const options = fields[3].split(',');
        if (options.indexOf('ro') >= 0) return true;
        return false;
    }
    return false;
}

function runCommand(options, command, args) {
    if (typeof options.runCommand === 'function') return options.runCommand(command, args);
    const result = cp.spawnSync(command, args, { encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw Error(command + ' ' + args.join(' ') + ' exited ' + result.status +
            (result.stderr ? ': ' + String(result.stderr).trim().split('\n').slice(-1)[0].slice(0, 120) : ''));
    }
    return result;
}

function withWritableRoot(options, fn) {
    const root = options.root || '/';
    let remounted = false;
    if (root === '/' && options.remount !== false) {
        const mountsFile = options.mountsFile || '/proc/mounts';
        let mounts = '';
        try { mounts = fs.readFileSync(mountsFile, 'utf8'); } catch (_) { mounts = ''; }
        if (rootIsReadOnly(mounts)) {
            runCommand(options, options.mountCommand || 'mount', ['-o', 'remount,rw', '/']);
            remounted = true;
        }
    }
    try {
        return fn();
    } finally {
        if (remounted) {
            try {
                if (typeof options.runCommand === 'function') options.runCommand('sync', []);
                else cp.spawnSync('sync', [], { encoding: 'utf8' });
            } catch (_) {}
            try {
                runCommand(options, options.mountCommand || 'mount', ['-o', 'remount,ro', '/']);
            } catch (_) {}
        }
    }
}

function addRecmgrNames(text, names) {
    let lines = String(text || '').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines = lines.slice(0, -1);
    const wanted = (Array.isArray(names) ? names : [names]).filter(Boolean);
    let changed = false;
    for (const section of RECMGR_SECTIONS) {
        let start = -1;
        for (let i = 0; i < lines.length; i++) {
            if (/^\s*\[([^\]]+)\]\s*$/.test(lines[i]) && RegExp.$1 === section) { start = i; break; }
        }
        if (start < 0) continue;
        let end = lines.length;
        for (let i = start + 1; i < lines.length; i++) {
            if (/^\s*\[([^\]]+)\]\s*$/.test(lines[i])) { end = i; break; }
        }
        const present = new Set();
        for (let i = start + 1; i < end; i++) {
            const value = String(lines[i]).split('#')[0].trim();
            if (value) present.add(value);
        }
        const missing = wanted.filter(name => !present.has(name));
        if (!missing.length) continue;
        let insertAt = end;
        while (insertAt - 1 > start && String(lines[insertAt - 1]).trim() === '') insertAt--;
        lines.splice.apply(lines, [insertAt, 0].concat(missing));
        changed = true;
    }
    if (!changed) return text;
    const eol = /\r\n/.test(String(text)) ? '\r\n' : '\n';
    return lines.join(eol) + eol;
}

function unitFiles(sourceDir) {
    return {
        service: fs.readFileSync(path.join(sourceDir, RECOVERY_SERVICE), 'utf8'),
        timer: fs.readFileSync(path.join(sourceDir, RECOVERY_TIMER), 'utf8')
    };
}

function runSystemctl(options, args, required) {
    const log = options.log || (() => {});
    let fail = '';
    if (typeof options.runSystemctl === 'function') {
        try { options.runSystemctl(args); }
        catch (error) { fail = String(error && error.message || error); }
    } else {
        const result = cp.spawnSync(options.systemctl || 'systemctl', args, { encoding: 'utf8' });
        if (result.error) fail = String(result.error.message || result.error);
        else if (result.status !== 0) {
            fail = 'exited ' + result.status + (result.stderr ? ': ' + String(result.stderr).trim().split('\n').slice(-1)[0].slice(0, 120) : '');
        }
    }
    if (fail && required) throw Error('systemctl ' + args.join(' ') + ' ' + fail);
    if (fail) log('warning: systemctl ' + args.join(' ') + ' ' + fail);
    return !fail;
}

function install(options) {
    options = options || {};
    const root = options.root || '/';
    const varOpt = options.varOpt || (root === '/' ? '/var/opt' : path.join(root, 'var/opt'));
    const systemdDir = options.systemdDir || (root === '/' ? '/etc/systemd/system' : path.join(root, 'etc/systemd/system'));
    const wantsDir = path.join(systemdDir, 'multi-user.target.wants');
    const recmgrFile = options.recmgrFile || (root === '/' ? '/etc/recmgr-restartlist.conf' : path.join(root, 'etc/recmgr-restartlist.conf'));
    const sourceDir = options.sourceDir || __dirname;
    const recoveryDir = path.join(varOpt, 'bmrmodz-background-tool', 'recovery');
    const log = options.log || (() => {});

    const recoveryScript = fs.readFileSync(path.join(sourceDir, 'task-recovery.js'));
    const observerScript = fs.readFileSync(path.join(sourceDir, 'pending-restart-observer.js'));
    const units = unitFiles(sourceDir);
    let version = '';
    try {
        version = String(JSON.parse(fs.readFileSync(path.join(sourceDir, 'component.json'), 'utf8')).version || '');
    } catch (_) {}

    mkdirp(recoveryDir, 0o755);
    writeFileAtomic(path.join(recoveryDir, 'task-recovery.js'), recoveryScript, 0o644);
    writeFileAtomic(path.join(recoveryDir, 'pending-restart-observer.js'), observerScript, 0o644);
    if (version) writeFileAtomic(path.join(recoveryDir, 'version'), version + '\n', 0o644);

    const servicePath = path.join(systemdDir, RECOVERY_SERVICE);
    const timerPath = path.join(systemdDir, RECOVERY_TIMER);
    const linkPath = path.join(wantsDir, RECOVERY_TIMER);
    let recmgrChanged = false;
    withWritableRoot(options, () => {
        mkdirp(systemdDir, 0o755);
        writeFileAtomic(servicePath, units.service, 0o644);
        writeFileAtomic(timerPath, units.timer, 0o644);
        mkdirp(wantsDir, 0o755);
        let existing = null;
        try { existing = fs.readlinkSync(linkPath); } catch (_) {
            try { if (fs.existsSync(linkPath)) fs.unlinkSync(linkPath); } catch (__) {}
        }
        if (existing !== '../' + RECOVERY_TIMER) {
            try { fs.unlinkSync(linkPath); } catch (_) {}
            fs.symlinkSync('../' + RECOVERY_TIMER, linkPath);
        }
        if (fs.existsSync(recmgrFile)) {
            const before = fs.readFileSync(recmgrFile, 'utf8');
            const next = addRecmgrNames(before, [RECOVERY_NETWORK_NAME]);
            if (next !== before) {
                writeFileAtomic(recmgrFile, next, 0o644);
                recmgrChanged = true;
            }
        }
    });

    runSystemctl(options, ['daemon-reload'], true);
    runSystemctl(options, ['reset-failed', RECOVERY_SERVICE, RECOVERY_TIMER], false);
    runSystemctl(options, ['enable', RECOVERY_TIMER], false);
    runSystemctl(options, ['restart', RECOVERY_TIMER], true);
    log('recovery installed version=' + (version || 'unknown') +
        ' stable=' + recoveryDir + ' recmgrChanged=' + (recmgrChanged ? 'true' : 'false'));
    return {
        status: 'recovery installed',
        version,
        recoveryDir,
        unitDir: systemdDir,
        recmgrChanged
    };
}

if (require.main === module) {
    try {
        const result = install({});
        process.stdout.write(JSON.stringify({ status: result.status, version: result.version }) + '\n');
    } catch (error) {
        process.stderr.write('activate: ' + String(error && error.message || error).slice(0, 200) + '\n');
        process.exitCode = 1;
    }
}

module.exports = {
    install,
    addRecmgrNames,
    rootIsReadOnly,
    withWritableRoot,
    RECOVERY_SERVICE,
    RECOVERY_TIMER,
    RECOVERY_NETWORK_NAME
};
