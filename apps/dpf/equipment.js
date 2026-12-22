'use strict';

// Interpret the existing Car Equipment VO results for DPF feature visibility.
function interpretEquipment(results) {
    const r = results || {};
    const sixWb = r['6WB'];
    const sixU3 = r['6U3'];
    const hud = r['610'];
    const hud6ba = r['6BA'];
    return {
        sixWb,
        sixU3,
        hud,
        hud6ba,
        supported: sixWb === true || sixU3 === true,
        hudAvailable: hud === true || hud6ba === true,
        hudTestAvailable: hud6ba === true,
        notificationTestAvailable: sixWb === true || sixU3 === true || hud6ba === true,
        confirmed: [sixWb, sixU3, hud, hud6ba].every(value => value === true || value === false)
    };
}

module.exports = { interpretEquipment };
