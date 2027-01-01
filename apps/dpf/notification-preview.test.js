'use strict';
// Test the visible preview action even when no DDE profile has been identified.
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');
const main = fs.readFileSync(__dirname + '/main.js', 'utf8');
const m = main.match(/ctx\.settings\.onAction\('regenNotificationTest', \(\) => \{([\s\S]*?)\n        \}\);/);
assert(m, 'Missing regeneration preview action');
const callbacks = {};
let clock = null;
const sandbox = {
  ctx: {settings: {onAction: (key,cb) => {callbacks[key] = cb;},
    values: {cluster6wbAvailable: true}}},
  // These must not be needed to trigger a manual visual preview:
  profile: undefined,
  log: {info: () => {}},
  previewTargets: () => ['kombi', 'hud'],
  Date: {now: () => 12345},
  clusterTestStartedAt: null
};
vm.runInNewContext("ctx.settings.onAction('regenNotificationTest', () => {" + m[1] + "\n});", sandbox);
callbacks.regenNotificationTest();
assert.strictEqual(sandbox.clusterTestStartedAt,12345,'Preview must run without a DDE');
assert(!m[1].includes('if (profile'),'Preview action must never depend on a DDE profile');
assert(!m[1].includes('profile.regeneration'),'Preview action must never depend on a regeneration state');

const empty = {
  ctx: {settings: {onAction: (key,cb) => {callbacks[key] = cb;}, values: {}}},
  log: {info: () => {}},
  previewTargets: () => [],
  Date: {now: () => 12345},
  clusterTestStartedAt: null
};
vm.runInNewContext("ctx.settings.onAction('regenNotificationTest', () => {" + m[1] + "\n});", empty);
callbacks.regenNotificationTest();
assert.strictEqual(empty.clusterTestStartedAt, null, 'No enabled available target must not start a preview');

assert(!main.includes("onAction('regenHudTest'") && !main.includes("onAction('regenClusterTest'"),
  'Only one notification test button may remain');
assert(main.includes('notificationConfig.selectTargets({') && main.includes('equipment: backgroundEquipment'),
  'Background equipment gate must remain');
assert(main.includes("previewTargets()"), 'Preview must use availability-limited targets');
assert(main.includes('enabled: notificationSync.isEnabled(),'),
  'Background registration must follow the effective single Notifications setting');
assert(!main.includes('enabled: true,'),
  'Background registration must not ignore the effective Notifications state');
assert(main.includes('targets: notificationTargets()') && main.includes('durationSeconds: notificationDurationSeconds()'),
  'Background rule must receive availability-limited targets and legacy duration placeholder');
assert(main.includes('clusterTestStartedAt !== null ? previewTargets() : notificationTargets()'),
  'Foreground previews and live messages use the same availability-limited targets');
assert(main.includes('clusterEnabled: true') && main.includes('hudEnabled: true'),
  'Notification Center owns per-app target enablement; DPF passes only available equipment');
assert(main.includes('notificationDurationMs())'), 'Foreground messages must use the configured duration');
const regenStateSource = fs.readFileSync(__dirname + '/regen-state.js', 'utf8');
assert(main.includes("require('./regen-state')") &&
  regenStateSource.includes("profile.engine === 'B57' && profile.regeneration === true"),
  'Live B47 guard must remain');
assert(!main.includes("': detected'"),'Settings must not expose detected message');
console.log('DPF preview without DDE: passed');
