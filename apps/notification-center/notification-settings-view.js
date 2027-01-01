'use strict';
const installedApps = require('./installed-apps');
const settingsClient = require('./notification-settings');

// Cluster/HUD per-application rows. Uses the same inline horizontal selector
// style as the DPF Status notification duration setting.
const ROW = Object.freeze({
  x: 60, top: 150, width: 1480, height: 66, gap: 8, radius: 14,
  buttonWidth: 150, buttonHeight: 44, buttonGap: 13, buttonRadius: 10,
  labelSize: 26, buttonFont: 19
});
const OPTIONS = Object.freeze(settingsClient.VALUES.map((value, index) => ({
  value: value,
  label: settingsClient.OPTION_LABELS[index]
})));

function fit(cv, value, size, maxWidth, options) {
  let current = size;
  let text = String(value);
  const opts = Object.assign({ literal: true }, options || {});
  while (current > 14 && cv.textWidth(text, current, opts) > maxWidth) current--;
  return { text: text, size: current };
}

function installedApplications(software) {
  const items = software && Array.isArray(software.items) ? software.items : [];
  return installedApps.NOTIFYING_APPS.filter(app => items.some(item => item && item.id === app.id && item.status === 'installed'));
}

function render(cv, theme, translate, view, page, onSelect) {
  const t = translate || (value => value);
  const target = String(page).toLowerCase() === 'hud' ? 'hud' : 'kombi';
  const state = view && view.settings;
  const select = typeof onSelect === 'function' ? onSelect : () => {};
  if (!state || state.status !== 'available') {
    const key = state && state.status === 'checking' ? 'Checking notification settings...' : 'Notification settings unavailable';
    const message = t(key);
    const fitted = fit(cv, message, 22, 1200);
    cv.text(fitted.text, 800, 290, fitted.size, theme.dim, { align: 'center', literal: true });
    return { rows: [], targets: [] };
  }
  const apps = installedApplications(view && view.software);
  if (!apps.length) {
    const message = t('No installed applications');
    const fitted = fit(cv, message, 22, 1200);
    cv.text(fitted.text, 800, 290, fitted.size, theme.dim, { align: 'center', literal: true });
    return { rows: [], targets: [] };
  }
  const rows = [];
  const targets = [];
  const totalButtonsWidth = OPTIONS.length * ROW.buttonWidth + (OPTIONS.length - 1) * ROW.buttonGap;
  apps.forEach((app, index) => {
    const y = ROW.top + index * (ROW.height + ROW.gap);
    const cy = y + ROW.height / 2;
    const current = state.apps[app.id] ? state.apps[app.id][target] : null;
    cv.roundRect(ROW.x, y, ROW.width, ROW.height, ROW.radius, '#ffffff12');
    const startX = ROW.x + ROW.width - 24 - totalButtonsWidth;
    const label = t(app.label);
    const labelWidth = Math.max(120, startX - 24 - (ROW.x + 26));
    const fitted = fit(cv, label, ROW.labelSize, labelWidth);
    cv.text(fitted.text, ROW.x + 26, cy + 9, fitted.size, theme.text, { literal: true });
    const by = cy - ROW.buttonHeight / 2;
    OPTIONS.forEach((option, optionIndex) => {
      const bx = startX + optionIndex * (ROW.buttonWidth + ROW.buttonGap);
      const selected = option.value === current;
      const selection = theme.sel || theme.accent || '#e1001a';
      cv.roundRect(bx, by, ROW.buttonWidth, ROW.buttonHeight, ROW.buttonRadius,
        selected ? selection : '#ffffff18');
      const caption = fit(cv, t(option.label), ROW.buttonFont, ROW.buttonWidth - 16);
      cv.text(caption.text, bx + ROW.buttonWidth / 2, by + ROW.buttonHeight / 2 + 7, caption.size, theme.text,
        { align: 'center', literal: true });
      const key = 'nc-notification-' + target + '-' + app.id + '-' + option.value;
      targets.push({ key: key, app: app.id, target: target, value: option.value });
      if (typeof cv.target === 'function') {
        cv.target(bx, by, ROW.buttonWidth, ROW.buttonHeight,
          () => select(app.id, target, option.value), key, 10);
      }
    });
    rows.push({ app: app.id, label: app.label, target: target, value: current });
  });
  return { rows: rows, targets: targets };
}

module.exports = {
  ROW,
  OPTIONS,
  installedApplications,
  render
};
