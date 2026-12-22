'use strict';

// Read-only steering side probe (diagnostic, DEV only).
//
// The vehicle order (gateway DID 0x3F06) carries the type code and the
// national-market version; BMW's vehicle profile (DID 0x3F09) is the only
// documented place that names the steering side. This module reads both and
// reports what the car answers so the profile's format can be verified on a
// car before anything uses it. It decides nothing on its own.

const { decodeHeader, decodeVehicleOrder } = require('./vehicle-order');

const GATEWAY = 0x10;
const ORDER_DID = 0x3F06;
const PROFILE_DID = 0x3F09;
const TOP = 135;
const BOTTOM = 450;
const STEP = 24;

// National-market versions and the side they are sold with. Code 804
// (Commonwealth) covers both sides, so it stays unknown rather than guessed.
const NATIONAL_SIDE = new Map([
    ['801', ['left', 'Germany / Austria']],
    ['802', ['left', 'Korea']],
    ['807', ['right', 'Japan']],
    ['808', ['left', 'Israel']],
    ['809', ['left', 'Denmark']],
    ['810', ['right', 'Australia']],
    ['811', ['left', 'Belgium']],
    ['812', ['right', 'Great Britain / Ireland']],
    ['813', ['left', 'France']],
    ['814', ['left', 'Italy']],
    ['816', ['left', 'Eastern Europe']],
    ['819', ['left', 'Spain']],
    ['820', ['left', 'Latin America']],
    ['821', ['left', 'Egypt']],
    ['822', ['left', 'Gulf']],
    ['824', ['right', 'South Africa']],
    ['827', ['left', 'Scandinavia']],
    ['830', ['left', 'Northern countries']],
    ['833', ['right', 'Singapore']],
    ['838', ['left', 'Canada']],
    ['846', ['left', 'Taiwan']],
    ['8AA', ['left', 'China']],
    ['8LA', ['right', 'India']],
]);

const RHD_NATIONAL = new Map(Array.from(NATIONAL_SIDE).filter(([, entry]) => entry[0] === 'right')
    .map(([code, entry]) => [code, entry[1]]));

const hex2 = value => (value & 0xFF).toString(16).toUpperCase().padStart(2, '0');

function replyState(reply) {
    if (reply === null) return 'no answer';
    if (reply === undefined) return 'cancelled';
    if (!reply.length) return 'empty reply';
    if (reply[0] === 0x7F && reply.length >= 3) return 'refused, NRC ' + hex2(reply[2]);
    return reply.length + ' bytes';
}

function hexLines(bytes) {
    const lines = [];
    for (let offset = 0; offset < bytes.length; offset += 16) {
        const chunk = Array.prototype.slice.call(bytes, offset, offset + 16);
        lines.push(offset.toString(16).toUpperCase().padStart(4, '0') + ': ' +
            chunk.map(hex2).join(' '));
    }
    return lines;
}

function nationalVersions(codes) {
    if (!codes) return [];
    return Array.from(codes).filter(code => RHD_NATIONAL.has(code));
}

// The steering side from the vehicle order's national-market version. A car
// keeps the market it was built for, so this survives being imported.
function nationalSide(codes) {
    if (!codes || !codes.size) return { side: 'unknown', reason: 'the vehicle order is unavailable' };
    const found = [];
    for (const code of codes) {
        const entry = NATIONAL_SIDE.get(code);
        if (entry) found.push({ code, side: entry[0], market: entry[1] });
    }
    if (!found.length) {
        return { side: 'unknown', reason: 'no listed national-market version' };
    }
    const right = found.find(entry => entry.side === 'right');
    return right || found[0];
}

// The same decision from a Car Equipment check result ({ code: true|false }).
function sideFromResults(results) {
    const present = new Set();
    if (results && typeof results === 'object') {
        for (const code of NATIONAL_SIDE.keys()) {
            if (results[code] === true) present.add(code);
        }
    }
    return nationalSide(present);
}

function describeOrder(reply) {
    const lines = ['Vehicle order, DID 3F06: ' + replyState(reply)];
    if (!reply || reply[0] === 0x7F) return lines;
    const header = decodeHeader(reply);
    if (!header) {
        lines.push('The header did not decode as a standard vehicle order.');
    } else {
        lines.push('Version ' + hex2(header.version) + ', built ' + header.date + ', series ' + header.series);
        lines.push('Type code ' + header.type + ', paint ' + header.paint + ', upholstery ' + header.upholstery);
    }
    const codes = decodeVehicleOrder(reply);
    if (!codes) {
        lines.push('The SALAPA list did not decode.');
        return lines;
    }
    const side = nationalSide(codes);
    if (side.side === 'unknown') {
        lines.push('Steering side: unknown, ' + side.reason + '.');
        lines.push('Right-hand-drive national versions: ' + Array.from(RHD_NATIONAL.keys()).join(', ') + '.');
    } else {
        lines.push('Steering side: ' + (side.side === 'right' ? 'right-hand drive' : 'left-hand drive') +
            ' (national version ' + side.code + ', ' + side.market + ').');
    }
    return lines;
}

function describeProfile(reply) {
    const lines = ['Vehicle profile, DID 3F09: ' + replyState(reply)];
    if (!reply || reply[0] === 0x7F) return lines;
    lines.push('Raw reply, 16 bytes a line:');
    return lines.concat(hexLines(reply));
}

function report(order, profile) {
    return {
        ok: !!(order && order[0] === 0x62) || !!(profile && profile[0] === 0x62),
        lines: describeOrder(order).concat([''], describeProfile(profile), [''],
            ['The steering side comes from the vehicle order\'s national-market version.',
             'The vehicle profile is reported for reference; this build does not interpret it.']),
    };
}

async function read(link, log) {
    if (!link) return { ok: false, lines: ['Diagnostics are not available in preview.'] };
    let initError = null;
    try {
        if (!link.ready) await link.init();
    } catch (error) {
        initError = error;
    }
    if (!link.ready) {
        const why = String(initError && (initError.message || initError) || link.error || 'no diagnostic link');
        if (log) log.warn('Steering side test: diagnostics unavailable: ' + why);
        return {
            ok: false,
            lines: [
                'Diagnostics unavailable: ' + why,
                'The gateway needs the diagnostic link (TASU) with the car awake.',
            ],
        };
    }
    const order = await link.read(GATEWAY, ORDER_DID, 3000);
    if (log) log.info('Steering side test: 22 3F06 ' + replyState(order) +
        (order && order.length ? ' ' + Array.prototype.map.call(order, hex2).join('') : ''));
    const profile = await link.read(GATEWAY, PROFILE_DID, 4000);
    if (log) log.info('Steering side test: 22 3F09 ' + replyState(profile) +
        (profile && profile.length ? ' ' + Array.prototype.map.call(profile, hex2).join('') : ''));
    return report(order, profile);
}

function maxScroll(value) {
    const lines = value && value.lines ? value.lines.length : 0;
    return Math.max(0, lines * STEP - (BOTTOM - TOP));
}

function render(cv, theme, value, scroll) {
    cv.text('Steering side test (read-only)', 66, 86, 27, theme.text);
    cv.text('Vehicle order 3F06 and vehicle profile 3F09, as the car answers them', 66, 117, 18, theme.dim);
    const lines = value && value.lines ? value.lines : ['Press Steering test on My Car.'];
    cv.clip(55, TOP, 1490, BOTTOM - TOP);
    lines.forEach((line, index) => {
        const y = TOP + 20 + index * STEP - scroll;
        if (y - 18 >= TOP && y <= BOTTOM) {
            const width = cv.textWidth(line, 17);
            cv.text(line, 66, y, Math.min(17, 1460 * 17 / Math.max(1, width)), theme.text);
        }
    });
    cv.noclip();
    if (!(value && value.ok)) cv.text('No usable answer yet.', 66, 497, 17, theme.dim);
    const max = maxScroll(value);
    if (max > 0) {
        const bar = { x: 1555, y: TOP, w: 6, h: BOTTOM - TOP };
        const height = Math.max(20, bar.h * bar.h / (bar.h + max));
        cv.scroll = { y: TOP, bar };
        cv.roundRect(bar.x, bar.y + scroll / max * (bar.h - height), bar.w, height, 3, theme.dim);
    }
}

module.exports = { GATEWAY, ORDER_DID, PROFILE_DID, RHD_NATIONAL, NATIONAL_SIDE, replyState, hexLines,
    nationalVersions, nationalSide, sideFromResults, report, read, maxScroll, render };
