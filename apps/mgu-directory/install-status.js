'use strict';

// User-facing labels, actions and tones for install status values. The raw
// Updater state and protocol errors stay internal; status codes map to
// localized catalog keys.

function labelKey(status) {
    if (!status || typeof status !== 'object') return 'Installation failed';
    switch (status.state) {
    case 'updater_unavailable': return 'Updater unavailable';
    case 'checking': return 'Checking repository...';
    case 'not_available': return 'Not yet available in Updater';
    case 'available': return 'Available for installation';
    case 'queued':
    case 'installing': return 'Installing...';
    case 'installed': return 'Installed';
    case 'restart_required': return 'Restart required';
    case 'incompatible': return 'Not compatible with this vehicle';
    case 'blocked': return 'Not available for installation';
    case 'failed': return failureLabelKey(status.code);
    default: return 'Installation failed';
    }
}

function failureLabelKey(code) {
    switch (code) {
    case 'unsupported_updater': return 'Updater update required';
    case 'incompatible': return 'Not compatible with this vehicle';
    case 'blocked': return 'Not available for installation';
    case 'component_not_found':
    case 'ambiguous_component':
    case 'stale_intent': return 'Application not found in repository';
    case 'source_error':
    case 'source_auth_needed':
    case 'source_offline':
    case 'source_unavailable':
    case 'unauthorized':
    case 'rate_limited':
    case 'invalid_repo':
    case 'invalid_channel':
    case 'invalid_url':
    case 'blocked_host':
    case 'invalid_request':
    case 'invalid_response': return 'Repository check failed';
    case 'updater_unavailable':
    case 'disconnected': return 'Updater unavailable';
    default: return 'Installation failed';
    }
}

function actionLabelKey(status) {
    if (!status || typeof status !== 'object') return null;
    if (status.canRetry) return 'Retry';
    if (status.canInstall) return 'Install';
    return null;
}

function colourKey(status) {
    if (!status || typeof status !== 'object') return 'crit';
    if (status.state === 'failed' || status.state === 'incompatible' || status.state === 'blocked') return 'crit';
    if (status.state === 'updater_unavailable' || status.state === 'restart_required') return 'warn';
    if (status.state === 'checking' || status.state === 'not_available' || status.state === 'queued' || status.state === 'installing') return 'dim';
    return 'text';
}

module.exports = { labelKey, failureLabelKey, actionLabelKey, colourKey };
