'use strict';

// Interpret the existing Car Equipment VO results for OSA feature visibility.
// Cluster requires 6WB or 6U3; HUD requires 610. Both are detected independently.
function interpretEquipment(results) {
    const r = results || {};
    const sixWb = r['6WB'];
    const sixU3 = r['6U3'];
    const hud = r['610'];
    const cluster = sixWb === true || sixU3 === true;
    const hudAvailable = hud === true;
    return {
        sixWb,
        sixU3,
        hud,
        supported: cluster,
        hudAvailable,
        notificationTestAvailable: cluster || hudAvailable,
        confirmed: [sixWb, sixU3, hud].every(value => value === true || value === false)
    };
}

module.exports = { interpretEquipment };
