'use strict';

// Configuration state shown on the Info page combined with the read-only
// Background Tool status summary when available.
const NOT_AVAILABLE = 'Not available';

function formatTimestamp(ms) {
    const date = new Date(ms);
    const pad = value => (value < 10 ? '0' : '') + value;
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
        ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function view(settings, status) {
    const automaticInstallation = !!settings.get('automaticInstall');
    const automaticRestart = !!settings.get('automaticRestart');
    const store = status && status.reachable === true && status.store ? status.store : null;
    if (!store) {
        return {
            backgroundChecking: NOT_AVAILABLE,
            automaticInstallation: automaticInstallation ? 'Enabled' : 'Disabled',
            automaticRestart: automaticRestart ? 'Enabled' : 'Disabled',
            lastUpdateCheck: NOT_AVAILABLE,
            checkedSources: NOT_AVAILABLE,
            availableUpdates: NOT_AVAILABLE
        };
    }
    const checked = typeof store.lastUpdateCheck === 'number' && store.lastUpdateCheck > 0;
    return {
        backgroundChecking: store.registered === true ? 'Enabled' : NOT_AVAILABLE,
        automaticInstallation: automaticInstallation ? 'Enabled' : 'Disabled',
        automaticRestart: automaticRestart ? 'Enabled' : 'Disabled',
        lastUpdateCheck: checked ? formatTimestamp(store.lastUpdateCheck) : 'Never',
        checkedSources: typeof store.repositoriesChecked === 'number' ? store.repositoriesChecked : NOT_AVAILABLE,
        availableUpdates: typeof store.availableUpdates === 'number' ? store.availableUpdates : NOT_AVAILABLE
    };
}

module.exports = { view, NOT_AVAILABLE };
