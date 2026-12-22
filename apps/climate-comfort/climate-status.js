'use strict';
const net = require('net');
const LABELS = {
    starting: 'Starting Background Tool',
    'waiting-for-registration': 'Waiting for CC to send its settings',
    'cc-disabled': 'Climate Comfort is disabled',
    'checking-vehicle-state': 'Checking BMW drive state',
    'data-tool-unavailable': 'Data Tool unavailable',
    'provider-unavailable': 'Data Provider unavailable',
    'vehicle-state-unavailable': 'BMW drive state unavailable',
    'waiting-for-start': 'Waiting for engine start',
    'waiting-for-next-drive': 'Waiting for a new drive cycle',
    'waiting-for-rpm': 'Engine RPM unavailable',
    'waiting-for-engine': 'Waiting for engine to run',
    'no-jobs': 'No configured function with confirmed equipment',
    'waiting-for-temperature': 'Selected temperature unavailable',
    'waiting-for-belt': 'Waiting for an eligible seat belt',
    ready: 'Vehicle inputs ready',
};
const ACTIONS = {
    'verified-on': 'Steering wheel heating switched on',
    'verified-level': 'Seat level confirmed',
    'already-on': 'Function already on',
    'wheel-state': 'Steering wheel state unavailable',
    gate: 'Activation condition changed',
    failed: 'Native command failed',
    unconfirmed: 'Native command result unconfirmed',
};

function poll(update, connect = net.createConnection) {
    const socket = connect('/run/bmrmodz-background-tool/ctl.sock');
    let buffer = '', complete = false;
    function finish(message) {
        if (complete) return;
        complete = true;
        socket.destroy();
        update(message);
    }
    const unavailable = () => finish('Background Tool unavailable');
    socket.setTimeout(1800, unavailable);
    socket.on('error', unavailable);
    socket.on('end', unavailable);
    socket.on('connect', () => socket.write('{"api":1,"op":"status"}\n'));
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > 6000) return unavailable();
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        try {
            const value = JSON.parse(buffer.slice(0, end));
            if (!value.ok || !value.climate) return unavailable();
            const { stage, lastAction } = value.climate;
            const phase = LABELS[stage];
            const action = ACTIONS[lastAction];
            const label = phase === LABELS.ready && action ? action : phase;
            finish(label || 'Update Background Tool to view CC status');
        } catch (_) { unavailable(); }
    });
}
module.exports = { poll };
