'use strict';

// This resolver is shared by the display and automatic activation.
// driverSide ('left' or 'right') picks the driver's inside sensor for the
// steering wheel: the wheel sits on the driver's side, not always on the left.
function temperatureFor(settings, equipment, readings, position, driverSide) {
    const rear = position.indexOf('rear') === 0;
    const steering = position === 'steering';
    const key = steering ? 'steeringTemperatureSource' : rear ? 'rearTemperatureSource' : 'temperatureSource';
    const source = settings.get(key) === 'outside' ? 'outside' : 'inside';
    let sensor = position;
    let label = 'Inside';
    if (source === 'outside') {
        sensor = 'outside';
        label = 'Outside';
    } else if (steering) {
        sensor = driverSide === 'right' ? 'frontRight' : 'frontLeft';
    } else if (rear && equipment.fourZoneClimate !== true) {
        sensor = position === 'rearLeft' ? 'frontLeft' : 'frontRight';
        label = 'Inside (front)';
    }
    const value = readings[sensor];
    return { value: Number.isFinite(value) ? value : null, label, source, sensor };
}

module.exports = temperatureFor;
