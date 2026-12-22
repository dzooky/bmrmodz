'use strict';
// Steering side probe: FA header decoding, national-version mapping and report.
const assert = require('assert');
const { decodeHeader, decodeVehicleOrder } = require('./vehicle-order');
const { replyState, hexLines, nationalVersions, nationalSide, sideFromResults, report, RHD_NATIONAL } = require('./steering-side');

function faBytes(header, codes) {
    const bits = [];
    const value = (v, count) => { for (let i = count - 1; i >= 0; i--) bits.push((v >> i) & 1); };
    const text = s => { for (const ch of s) value(ch.charCodeAt(0) - 0x20, 6); };
    value(0x01, 8);
    text(header.date);
    text(header.series);
    text(header.type);
    text(header.paint);
    text(header.upholstery);
    value(0x8, 4);
    codes.forEach(code => text(code));
    value(0, 2);
    const bytes = [];
    for (let i = 0; i < bits.length; i += 8) {
        let b = 0;
        for (let j = 0; j < 8; j++) b = (b << 1) | (bits[i + j] || 0);
        bytes.push(b);
    }
    return bytes;
}
function reply(fa) {
    return Buffer.from([0x62, 0x3F, 0x06, (fa.length >> 8) & 0xFF, fa.length & 0xFF].concat(fa));
}

const fa = faBytes({ date: '1224', series: 'F020', type: '5F31', paint: '0475', upholstery: 'LCBA' },
    ['609', '812', '6WB']);
const order = reply(fa);
const header = decodeHeader(order);
assert.deepStrictEqual(header, {
    version: 1, date: '1224', series: 'F020', type: '5F31', paint: '0475', upholstery: 'LCBA',
});
const codes = decodeVehicleOrder(order);
assert.ok(codes instanceof Set);
assert.deepStrictEqual(Array.from(codes).sort(), ['609', '6WB', '812']);
assert.deepStrictEqual(nationalVersions(codes), ['812']);
assert.ok(RHD_NATIONAL.get('812').includes('Ireland'));
assert.deepStrictEqual(nationalSide(codes), { code: '812', side: 'right', market: 'Great Britain / Ireland' });

// A left-hand-drive market lists no right-hand-drive national version.
const left = reply(faBytes({ date: '1224', series: 'F020', type: '5F31', paint: '0475', upholstery: 'LCBA' },
    ['609', '801']));
assert.deepStrictEqual(nationalVersions(decodeVehicleOrder(left)), []);
assert.deepStrictEqual(nationalSide(decodeVehicleOrder(left)),
    { code: '801', side: 'left', market: 'Germany / Austria' });
assert.deepStrictEqual(nationalSide(new Set(['804'])).side, 'unknown');
assert.strictEqual(nationalSide(new Set(['999'])).side, 'unknown');
assert.strictEqual(nationalSide(null).side, 'unknown');

// Car Equipment check results ({ code: boolean }) resolve the same way.
assert.strictEqual(sideFromResults({ '801': true, '812': false, '609': true }).side, 'left');
assert.strictEqual(sideFromResults({ '812': true, '609': true }).side, 'right');
assert.strictEqual(sideFromResults({ '804': true }).side, 'unknown');
assert.strictEqual(sideFromResults({ '801': 'waiting' }).side, 'unknown');
assert.strictEqual(sideFromResults(null).side, 'unknown');

assert.strictEqual(replyState(null), 'no answer');
assert.strictEqual(replyState(undefined), 'cancelled');
assert.strictEqual(replyState(Buffer.from([0x7F, 0x22, 0x31])), 'refused, NRC 31');
assert.strictEqual(replyState(Buffer.from([0x62, 0x3F, 0x09])), '3 bytes');
assert.deepStrictEqual(hexLines(Buffer.from([0, 1, 0xAB, 0xFF])), ['0000: 00 01 AB FF']);

const ok = report(order, Buffer.from([0x62, 0x3F, 0x09, 0x00, 0x01, 0x02]));
assert.strictEqual(ok.ok, true);
const text = ok.lines.join('\n');
assert.ok(text.includes('Type code 5F31'));
assert.ok(text.includes('Steering side: right-hand drive (national version 812, Great Britain / Ireland).'));
assert.ok(text.includes('0000: 62 3F 09 00 01 02'));
assert.ok(text.includes('The steering side comes from the vehicle order\'s national-market version.'));

assert.strictEqual(report(null, null).ok, false);
assert.ok(report(null, null).lines.join('\n').includes('Vehicle profile, DID 3F09: no answer'));

// A real G031 car (left-hand drive, national version 801). The reply holds no VIN.
const real = Buffer.from('623F0600B6034174909D04D14D186A4145D5B3ABA984638918E5476AD24D0494612C214B4892DA14B6892DA34D04934924D24D35164E18D38734E4CD44125115D44585124144935126145115154D4556528854AD952D554BA252EB54D17534614D51535C954D6554615863561B15875561D9587A564B959365908564505955166185A18D68655A1AD68D45A6A16BB75B54D6D585B79174505D7557C975F349841162155886B62BB58C996349998616645599166645C48506500000001488CBA7A3E5539E497365B831008B0F32DD940BFB', 'hex');
assert.strictEqual(real.length, 209);
const realHeader = decodeHeader(real);
assert.strictEqual(realHeader.type, '31AJ');
assert.strictEqual(realHeader.series, 'G031');
assert.strictEqual(realHeader.paint, '0475');
assert.strictEqual(decodeVehicleOrder(real).size, 71);
assert.strictEqual(nationalSide(decodeVehicleOrder(real)).side, 'left');
assert.strictEqual(nationalSide(decodeVehicleOrder(real)).code, '801');

// read(): an unavailable diagnostic link must be reported, not thrown.
(async () => {
    const { read } = require('./steering-side');
    const unavailable = { ready: false, error: 'TASU proxy unavailable', async init() {} };
    const first = await read(unavailable, null);
    assert.strictEqual(first.ok, false);
    assert.ok(first.lines[0].startsWith('Diagnostics unavailable: TASU proxy unavailable'), first.lines[0]);

    const thrown = { ready: false, async init() { throw new Error('no diagnostic link'); } };
    const second = await read(thrown, null);
    assert.ok(second.lines[0].startsWith('Diagnostics unavailable: no diagnostic link'), second.lines[0]);

    const calls = [];
    const ready = {
        ready: true,
        async read(target, did) {
            calls.push([target, did]);
            if (did === 0x3F06) return order;
            if (did === 0x3F09) return Buffer.from([0x62, 0x3F, 0x09, 0x01, 0x02]);
            return null;
        },
    };
    const third = await read(ready, null);
    assert.deepStrictEqual(calls, [[0x10, 0x3F06], [0x10, 0x3F09]]);
    assert.strictEqual(third.ok, true);
    assert.ok(third.lines.join('\n').includes('Steering side: right-hand drive'));

    console.log('CC DEV steering side read link handling PASS');
})().catch(error => { console.error(error); process.exitCode = 1; });


