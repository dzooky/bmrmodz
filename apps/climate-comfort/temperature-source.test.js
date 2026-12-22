'use strict';
// The steering wheel reads the driver's inside sensor: left in a left-hand-drive
// car, right in a right-hand-drive one.
const assert = require('assert');
const temperatureFor = require('./temperature-source');

function settings(values) {
    return { get: key => values[key] };
}
const readings = { outside: 5, frontLeft: 11, frontRight: 22, rearLeft: 33, rearRight: 44 };
const inside = settings({ steeringTemperatureSource: 'inside' });

assert.deepStrictEqual(
    (() => { const r = temperatureFor(inside, {}, readings, 'steering', 'left'); return [r.sensor, r.value, r.label]; })(),
    ['frontLeft', 11, 'Inside']);
assert.deepStrictEqual(
    (() => { const r = temperatureFor(inside, {}, readings, 'steering', 'right'); return [r.sensor, r.value, r.label]; })(),
    ['frontRight', 22, 'Inside']);
// Unknown side keeps the previous left-hand-drive behaviour.
assert.strictEqual(temperatureFor(inside, {}, readings, 'steering').sensor, 'frontLeft');
assert.strictEqual(temperatureFor(inside, {}, readings, 'steering', 'unknown').sensor, 'frontLeft');
// The outside source is the same on both sides.
assert.strictEqual(temperatureFor(settings({ steeringTemperatureSource: 'outside' }), {}, readings, 'steering', 'right').sensor, 'outside');
// Seat positions do not use the steering side.
assert.strictEqual(temperatureFor(inside, { fourZoneClimate: true }, readings, 'frontRight', 'left').sensor, 'frontRight');
assert.strictEqual(temperatureFor(inside, {}, readings, 'rearRight', 'left').sensor, 'frontRight');
assert.strictEqual(temperatureFor(inside, { fourZoneClimate: false }, readings, 'rearLeft', 'left').sensor, 'frontLeft');
// A missing reading stays null instead of guessing.
assert.strictEqual(temperatureFor(inside, {}, {}, 'steering', 'right').value, null);

console.log('CC DEV steering side temperature source PASS');
