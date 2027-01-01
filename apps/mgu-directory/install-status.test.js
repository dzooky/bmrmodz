'use strict';

const assert = require('assert').strict || require('assert');
const status = require('./install-status');
const translations = require('./translations');

function main() {
  assert.strictEqual(status.labelKey({ state: 'updater_unavailable' }), 'Updater unavailable');
  assert.strictEqual(status.labelKey({ state: 'checking' }), 'Checking repository...');
  assert.strictEqual(status.labelKey({ state: 'not_available' }), 'Not yet available in Updater');
  assert.strictEqual(status.labelKey({ state: 'available' }), 'Available for installation');
  assert.strictEqual(status.labelKey({ state: 'queued' }), 'Installing...');
  assert.strictEqual(status.labelKey({ state: 'installing' }), 'Installing...');
  assert.strictEqual(status.labelKey({ state: 'installed' }), 'Installed');
  assert.strictEqual(status.labelKey({ state: 'restart_required' }), 'Restart required');
  assert.strictEqual(status.labelKey({ state: 'incompatible', code: 'incompatible' }), 'Not compatible with this vehicle');
  assert.strictEqual(status.labelKey({ state: 'blocked', code: 'blocked' }), 'Not available for installation');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'unsupported_updater' }), 'Updater update required');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'component_not_found' }), 'Application not found in repository');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'ambiguous_component' }), 'Application not found in repository');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'source_error' }), 'Repository check failed');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'source_auth_needed' }), 'Repository check failed');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'source_offline' }), 'Repository check failed');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'unauthorized' }), 'Repository check failed');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'timeout' }), 'Installation failed');
  assert.strictEqual(status.labelKey({ state: 'failed', code: 'component_error' }), 'Installation failed');

  assert.strictEqual(status.actionLabelKey({ state: 'available', canInstall: true }), 'Install');
  assert.strictEqual(status.actionLabelKey({ state: 'not_available', canInstall: true }), 'Install');
  assert.strictEqual(status.actionLabelKey({ state: 'failed', code: 'timeout', canRetry: true }), 'Retry');
  assert.strictEqual(status.actionLabelKey({ state: 'installed', canInstall: false, canRetry: false }), null);
  assert.strictEqual(status.actionLabelKey({ state: 'failed', code: 'blocked', canInstall: false, canRetry: false }), null);

  assert.strictEqual(status.colourKey({ state: 'installed' }), 'text');
  assert.strictEqual(status.colourKey({ state: 'failed', code: 'timeout' }), 'crit');
  assert.strictEqual(status.colourKey({ state: 'restart_required' }), 'warn');
  assert.strictEqual(status.colourKey({ state: 'updater_unavailable' }), 'warn');
  assert.strictEqual(status.colourKey({ state: 'checking' }), 'dim');

  for (const key of ['Updater unavailable', 'Checking repository...', 'Not yet available in Updater', 'Available for installation',
    'Installing...', 'Installed', 'Restart required', 'Installation failed', 'Updater update required',
    'Not compatible with this vehicle', 'Not available for installation', 'Application not found in repository',
    'Repository check failed', 'Install', 'Retry']) {
    for (const language of Object.keys(translations)) {
      assert.ok(translations[language][key] && translations[language][key].trim(), language + ' missing ' + key);
    }
  }
  console.log('all install-status tests passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack || error);
  process.exitCode = 1;
}
