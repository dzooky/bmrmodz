'use strict';

const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const path = require('path');
const POSITIONS = ['frontLeft', 'frontRight', 'rearLeft', 'rearRight'];
const KEYS = ['appEnabled', 'temperatureSource', 'rearTemperatureSource', 'steeringTemperatureSource',
    'steeringHeatingTemperature', 'seatBeltCheckMinutes'];
for (const position of POSITIONS) {
    for (const mode of ['Heating', 'Ventilation']) {
        KEYS.push(position + mode + 'Level', position + mode + 'Temperature');
    }
}

function send(directory, token) {
    return new Promise(resolve => {
        const socket = net.createConnection('/run/bmrmodz-background-tool/ctl.sock');
        let incoming = '', complete = false;
        const finish = result => {
            if (complete) return;
            complete = true;
            socket.destroy();
            resolve(result);
        };
        socket.setTimeout(1800, () => finish(false));
        socket.on('error', () => finish(false));
        socket.on('end', () => finish(false));
        socket.on('connect', () => socket.write(JSON.stringify({ api: 1, op: 'registerClimate', directory, token }) + '\n'));
        socket.on('data', chunk => {
            incoming += chunk.toString('utf8');
            if (incoming.length > 4096) return finish(false);
            const end = incoming.indexOf('\n');
            if (end >= 0) {
                try { finish(JSON.parse(incoming.slice(0, end)).ok === true); }
                catch (_) { finish(false); }
            }
        });
    });
}

function create(ctx, publish = send) {
    const target = path.join(ctx.dataDir, 'background-climate-request.json');
    let revision = 0, submitted = -1, working = false, retry = null;
    async function submit() {
        if (working || submitted === revision) return;
        working = true;
        const pending = revision, token = crypto.randomBytes(32).toString('hex');
        const temporary = target + '.' + token;
        try {
            const settings = ctx.settings.get('appEnabled') === true ? {} : null;
            if (settings) for (const name of KEYS) settings[name] = ctx.settings.get(name);
            fs.writeFileSync(temporary, JSON.stringify({ token, issuedAt: Date.now(), settings }), { flag: 'wx', mode: 0o600 });
            fs.renameSync(temporary, target);
            if (await publish(ctx.dataDir, token)) submitted = pending;
        } catch (_) {
            try { fs.unlinkSync(temporary); } catch (_) {}
        } finally {
            working = false;
            if (submitted !== revision) {
                retry = setTimeout(submit, 2000);
                if (retry.unref) retry.unref();
            }
        }
    }
    ctx.settings.onChange(name => {
        if (!KEYS.includes(name)) return;
        revision++;
        clearTimeout(retry);
        submit();
    });
    submit();
}

module.exports = { create };
