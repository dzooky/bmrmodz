'use strict';
const assert = require('assert');
const protocol = require('./bridge-protocol');

function valid(req) {
  const result = protocol.parseLine(JSON.stringify(req));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.request;
}
function invalid(req, code) {
  const result = protocol.parseLine(typeof req === 'string' ? req : JSON.stringify(req));
  assert.equal(result.ok, false);
  assert.equal(result.code, code || 'INVALID_REQUEST');
}

const status = valid({ api: 1, op: 'status' });
assert.deepStrictEqual(status, { api: 1, op: 'status' });

const notify = valid({
  api: 1, op: 'notify', id: 'req-1', app: 'dpf',
  title: 'DPF/OPF Monitor', text: 'Regeneration requested',
  notificationType: '1', withBanner: true, deletable: false, ttlMs: 5000
});
assert.equal(notify.bannerTitle, 'DPF/OPF Monitor');
assert.equal(notify.bannerText, 'Regeneration requested');
assert.equal(notify.notificationType, '1');
assert.equal(notify.withBanner, true);
assert.equal(notify.deletable, false);
assert.equal(notify.ttlMs, 5000);

const defaults = valid({ api: 1, op: 'notify', id: 'req-2', app: 'osa', title: 'Oil', text: 'Warm' });
assert.equal(defaults.deletable, true);
assert.equal(defaults.ttlMs, protocol.DEFAULT_TTL_MS);
assert.equal(defaults.bannerTitle, 'Oil');
assert.equal(defaults.bannerText, 'Warm');

const update = valid({ api: 1, op: 'update', id: 'req-3', app: 'osa', notificationId: 'n1', title: 'Oil', text: 'Done' });
assert.equal(update.ttlMs, protocol.DEFAULT_TTL_MS);
const destroy = valid({ api: 1, op: 'destroy', id: 'req-4', app: 'osa', notificationId: 'n1' });
assert.equal(destroy.notificationId, 'n1');

invalid('{bad');
invalid({ api: 2, op: 'status' });
invalid({ api: 1, op: 'nope' });
invalid({ api: 1, op: 'status', extra: 1 });
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', withBanner: false }, 'UNSUPPORTED_OPTION');
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', notificationType: '2' }, 'UNSUPPORTED_OPTION');
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', ttlMs: 999 });
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', ttlMs: 60001 });
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'X', extra: 1 });
invalid({ api: 1, op: 'notify', id: 'bad id', app: 'dpf', title: 'T', text: 'X' });
invalid({ api: 1, op: 'notify', id: 'x', app: 'DPF', title: 'T', text: 'X' });
invalid({ api: 1, op: 'notify', id: 'x', app: 'dpf', title: 'T', text: 'line\nbreak' });
invalid({ api: 1, op: 'update', id: 'x', app: 'dpf', notificationId: 'n1', title: 'T', text: 'X', extra: 1 });
assert.equal(protocol.parseLine('x'.repeat(protocol.MAX_REQUEST_BYTES + 1)).ok, false);
console.log('Bridge protocol defaults, field validation, unsupported options and size limit PASS');
