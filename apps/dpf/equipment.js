'use strict';

// Interpret the central Background Tool vehicle equipment result for feature visibility.
// kombiAvailable is derived by Background Tool from 6WB or 6U3; hudAvailable from 610.
// Failed/unavailable detection never confirms missing equipment (confirmed=false, detected=null).
function interpretEquipment(result) {
    const status = result && typeof result.status === 'string' ? result.status : 'error';
    const confirmed = status === 'available' &&
        typeof result.kombiAvailable === 'boolean' &&
        typeof result.hudAvailable === 'boolean';
    const cluster = confirmed && result.kombiAvailable === true;
    const hudAvailable = confirmed && result.hudAvailable === true;
    return {
        status,
        confirmed,
        supported: cluster,
        hudAvailable,
        notificationTestAvailable: cluster || hudAvailable,
        kombiDetected: confirmed ? result.kombiAvailable : null,
        hudDetected: confirmed ? result.hudAvailable : null,
        lastSuccessAt: result && typeof result.lastSuccessAt === 'string' ? result.lastSuccessAt : null,
        error: result && typeof result.error === 'string' ? result.error : null
    };
}

module.exports = { interpretEquipment };
