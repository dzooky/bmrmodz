'use strict';
const installedApps = require('./installed-apps');

const EQUIPMENT_ROWS = Object.freeze([
  { key: 'kombi', label: 'Cluster' },
  { key: 'hud', label: 'Head-Up Display (HUD)' }
]);

const STATUS_TEXT = Object.freeze({
  hardware: {
    checking: 'Checking vehicle equipment...',
    available: 'Vehicle equipment detected',
    unavailable: 'Vehicle equipment unavailable',
    error: 'Vehicle equipment error'
  },
  software: {
    checking: 'Checking installed applications...',
    available: 'Installed applications checked',
    unavailable: 'Installation status unavailable'
  }
});

function hardwareItems(status) {
  return EQUIPMENT_ROWS.map(item => ({ key: item.key, label: item.label, status: status }));
}

function softwareItems(statuses) {
  const source = statuses || {};
  return installedApps.NOTIFYING_APPS.map(app => {
    const state = source[app.id];
    return {
      id: app.id,
      label: app.label,
      status: state === 'installed' || state === 'missing' ? state : 'unknown'
    };
  });
}

function initialState() {
  return {
    hardware: { status: 'checking', items: hardwareItems('unknown') },
    software: { status: 'checking', items: softwareItems({}) }
  };
}

function equipmentInstalled(hardware, key) {
  if (!hardware || hardware.status !== 'available') return false;
  const items = Array.isArray(hardware.items) ? hardware.items : [];
  return items.some(item => item && item.key === key && item.status === 'installed');
}

function clusterAvailable(hardware) {
  return equipmentInstalled(hardware, 'kombi');
}

function hudAvailable(hardware) {
  return equipmentInstalled(hardware, 'hud');
}

function notificationTestAvailable(hardware) {
  return clusterAvailable(hardware) || hudAvailable(hardware);
}

function tabsForState(hardware) {
  const tabs = ['Info'];
  if (clusterAvailable(hardware)) tabs.push('Cluster');
  if (hudAvailable(hardware)) tabs.push('HUD');
  tabs.push('About');
  return tabs;
}

function unavailableState(hardwareStatus, softwareStatus) {
  return {
    hardware: { status: hardwareStatus || 'unavailable', items: hardwareItems('unknown') },
    software: { status: softwareStatus || 'unavailable', items: softwareItems({}) }
  };
}

function interpretEquipment(result) {
  const data = result && typeof result === 'object' && !Array.isArray(result) ? result : null;
  const status = data && (data.status === 'available' || data.status === 'unavailable' || data.status === 'error')
    ? data.status : 'error';
  if (status === 'available' &&
      typeof data.kombiAvailable === 'boolean' && typeof data.hudAvailable === 'boolean') {
    return {
      status: 'available',
      items: EQUIPMENT_ROWS.map(row => {
        const value = row.key === 'kombi' ? data.kombiAvailable : data.hudAvailable;
        return { key: row.key, label: row.label, status: value === true ? 'installed' : 'missing' };
      })
    };
  }
  return {
    status: status === 'unavailable' ? 'unavailable' : 'error',
    items: hardwareItems('unknown')
  };
}

async function checkEquipment(client) {
  const source = client || require('./equipment-client');
  try {
    return interpretEquipment(await source.read());
  } catch (error) {
    return interpretEquipment({ status: 'error' });
  }
}

async function reloadEquipment(client) {
  const source = client || require('./equipment-client');
  let operation = null;
  let operationError = null;
  try {
    operation = await source.reload();
  } catch (error) {
    operationError = String(error && error.message || error);
  }
  let equipment = null;
  try {
    equipment = await source.read();
  } catch (error) {
    equipment = {
      status: 'error', kombiAvailable: null, hudAvailable: null,
      lastSuccessAt: null, cached: null, error: String(error && error.message || error)
    };
  }
  const fresh = !!(operation && operation.ok === true && operation.fresh === true &&
    operation.available === true && equipment && equipment.status === 'available');
  const state = fresh ? interpretEquipment(equipment) : interpretEquipment({ status: 'error' });
  const error = fresh ? null : (operationError || (operation && operation.error) ||
    (equipment && equipment.error) || 'Reload failed');
  return { fresh: fresh, error: error, state: state, equipment: equipment };
}

function interpretInstalledApps(result) {
  const available = !!(result && result.status === 'available');
  const statuses = result && result.apps ? result.apps : {};
  const items = softwareItems(statuses).map(item => (
    !available && item.status === 'missing' ? Object.assign({}, item, { status: 'unknown' }) : item
  ));
  return { status: available ? 'available' : 'unavailable', items: items };
}

async function checkInstalledApplications(readApps) {
  try {
    const result = typeof readApps === 'function' ? await readApps() : await readApps;
    return interpretInstalledApps(result);
  } catch (error) {
    return interpretInstalledApps(null);
  }
}

function drawUnconfirmed(cv, x, y) {
  const color = '#ff5555';
  cv.arc(x, y, 9, 12, 0, 360, color);
  cv.polyline([[x - 7, y - 7], [x + 7, y + 7]], 3, color);
}

function drawStatus(cv, theme, x, y, status) {
  if (status === 'installed') {
    cv.polyline([[x - 12, y - 1], [x - 4, y + 7], [x + 12, y - 9]], 4, '#55d884');
  } else if (status === 'missing') {
    cv.text('-', x, y + 13, 19, theme.dim, { align: 'center' });
  } else {
    drawUnconfirmed(cv, x, y);
  }
}

function fitText(cv, value, maxWidth, size, minSize, options) {
  let current = size;
  while (current > minSize && cv.textWidth(value, current, options) > maxWidth) current--;
  return current;
}

function render(cv, theme, translate, state, spec, actions) {
  const t = translate || (value => value);
  const current = state || initialState();
  if (spec) {
    cv.text(spec.title, 64, 92, 26, theme.text, { font: 'bold', spacing: 1, literal: true });
    cv.text(t('Version') + ' ' + spec.version, 1536, 92, 17, theme.dim, { align: 'right', literal: true });
  }
  const sections = [
    { title: 'HARDWARE', kind: 'hardware', top: 134, firstRow: 174 },
    { title: 'SOFTWARE', kind: 'software', top: 266, firstRow: 306 }
  ];
  for (const section of sections) {
    const data = current[section.kind] || { status: 'unavailable', items: [] };
    cv.text(t(section.title), 66, section.top, 19, theme.dim, { literal: true });
    const statusKey = STATUS_TEXT[section.kind][data.status] || STATUS_TEXT[section.kind].unavailable;
    const statusText = t(statusKey);
    cv.text(statusText, 800, section.top, 17, theme.dim, { align: 'center', literal: true });
    cv.text(t('Installed'), 1450, section.top, 19, theme.dim, { align: 'center', literal: true });
    (data.items || []).forEach((item, index) => {
      const y = section.firstRow + index * 44;
      cv.fillRect(55, y - 25, 1490, 1, theme.dim);
      const label = t(item.label);
      const size = fitText(cv, label, 1350, 22, 15, { literal: true });
      cv.text(label, 66, y + 13, size, theme.text, { literal: true });
      drawStatus(cv, theme, 1450, y, item.status);
    });
  }
  if (actions && typeof actions.onReload === 'function') {
    const x = 1325, y = 472, w = 220, h = 36;
    const busy = actions.reloading === true;
    cv.roundRect(x, y, w, h, 10, '#ffffff19');
    const label = t(busy ? 'Reloading...' : 'Reload Equipment');
    const size = fitText(cv, label, w - 24, 18, 12, { align: 'center' });
    cv.text(label, x + w / 2, y + 24, size, busy ? theme.dim : theme.text, { align: 'center' });
    if (!busy) cv.target(x, y, w, h, actions.onReload, 'reload-vo', 10);
    if (actions.status) {
      const status = t(actions.status);
      const statusSize = fitText(cv, status, 540, 17, 12, { align: 'right' });
      cv.text(status, x - 18, y + 23, statusSize, theme.dim, { align: 'right' });
    }
  }
}

module.exports = {
  EQUIPMENT_ROWS,
  STATUS_TEXT,
  initialState,
  clusterAvailable,
  hudAvailable,
  notificationTestAvailable,
  tabsForState,
  unavailableState,
  interpretEquipment,
  checkEquipment,
  reloadEquipment,
  interpretInstalledApps,
  checkInstalledApplications,
  drawUnconfirmed,
  render
};
