'use strict';

const { withAlpha } = require('./kit/canvas');
const { t } = require('./kit/i18n');

const SCENARIO = 'previewNoticeScenario';
const PREVIEW_STATE = 'previewNoticeState';
const RELEASE_STATE = 'appNoticeState';
const ACCENT = '#33d17a';

const APP_NAME = 'App Update Manager';

const welcome = {
    id: 'welcome',
    appName: APP_NAME,
    title: 'Keep your apps up to date!',
    lines: [
        'App Update Manager automatically monitors your installed applications and keeps them updated whenever new updates are available.'
    ],
    features: [
        ['sync', 'Automatic update checks', 'Checks for updates when your vehicle wakes up.'],
        ['download', 'Automatic installation', 'Installs available updates automatically when enabled.'],
        ['restart', 'Automatic restart', 'Restarts the MGU automatically when required and enabled.'],
        ['display', 'KOMBI & HUD notifications', 'Keeps you informed about updates and required restarts.']
    ]
};

const notificationUpdate = {
    id: 'notification-system-update-v1',
    version: '0.2.6',
    announcement: true,
    button: 'Got it',
    title: 'Notification System Updated',
    lines: [
        'Notifications in BMRMODZ apps have been updated.',
        'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.'
    ]
};

const scenarios = {
    first: [welcome],
    ordinary: [],
    notification: [notificationUpdate]
};

function compareVersions(left, right) {
    const a = left.split(/[.+-]/);
    const b = right.split(/[.+-]/);
    for (let i = 0; i < 3; i++) {
        const difference = Number(a[i]) - Number(b[i]);
        if (difference) return difference;
    }
    return 0;
}

function wrapParagraph(cv, text, size, width, options) {
    const lines = [];
    let line = '';
    for (const word of text.split(/\s+/)) {
        const next = line ? line + ' ' + word : word;
        if (line && cv.textWidth(next, size, options) > width) {
            lines.push(line);
            line = word;
        } else {
            line = next;
        }
    }
    lines.push(line);
    return lines;
}

function fitLine(cv, text, size, minSize, width, options) {
    let current = size;
    while (current > minSize && cv.textWidth(text, current, options) > width) current--;
    return { value: text, size: current };
}

function fitAnnouncementText(cv, value, size, minSize, width, options) {
    let current = size;
    while (current > minSize && cv.textWidth(value, current, options) > width) current--;
    return current;
}

function drawAnnouncement(cv, theme, notice, queue, index, next, previous, repaint) {
    const literal = { literal: true };
    const center = { align: 'center', font: 'bold' };
    const highlight = theme.accent2 || theme.text;
    const cardX = 200, cardY = 32, cardW = 1200, cardH = 456;
    const left = cardX + 48, right = cardX + cardW - 48, width = right - left;
    cv.fillRect(0, 0, 1600, 520, withAlpha('#000000', 0.72));
    cv.roundRect(cardX, cardY, cardW, cardH, 18, theme.panelTop);
    cv.strokeRoundRect(cardX, cardY, cardW, cardH, 18, 2, theme.panelEdge);
    const title = t(notice.title);
    const titleSize = fitAnnouncementText(cv, title, 38, 26, width, { font: 'bold' });
    cv.text(title, left, 88, titleSize, theme.text, { font: 'bold', literal: true });
    cv.fillRect(left, 106, 56, 4, highlight);
    const paragraphs = notice.lines.map(line => t(line));
    const buttonY = 408, buttonH = 50, buttonW = 220;
    const bodyTop = 154, bodyBottom = buttonY - 18;
    let size = 22, lineHeight = 30, paragraphGap = 10;
    let rows = paragraphs.map(paragraph => wrapParagraph(cv, paragraph, size, width, literal));
    const bodyHeight = () => rows.reduce((sum, lines) => sum + lines.length * lineHeight, 0) +
        Math.max(0, rows.length - 1) * paragraphGap;
    while (size > 15 && bodyHeight() > bodyBottom - bodyTop) {
        size--;
        lineHeight = Math.round(size * 1.36);
        paragraphGap = Math.max(6, Math.round(size * 0.45));
        rows = paragraphs.map(paragraph => wrapParagraph(cv, paragraph, size, width, literal));
    }
    let y = bodyTop + size;
    for (const lines of rows) {
        for (const line of lines) {
            if (line) cv.text(line, left, y, size, theme.text, literal);
            y += lineHeight;
        }
        y += paragraphGap;
    }
    if (queue.length > 1) {
        cv.text((index + 1) + ' / ' + queue.length, (left + right) / 2, 440, 20, theme.dim, center);
        if (index > 0) button(left, t('Previous page'), previous, false, 'notice-previous');
    }
    const last = index >= queue.length - 1;
    button(right - buttonW, t(last ? (notice.button || 'OK') : 'Next page'), next, true, 'notice-next');

    function button(x, label, run, primary, key) {
        cv.roundRect(x, buttonY, buttonW, buttonH, 9, primary ? highlight : theme.track);
        cv.text(label, x + buttonW / 2, buttonY + 33, 24, primary ? theme.bg : theme.text, center);
        cv.target(x, buttonY, buttonW, buttonH, () => {
            run();
            return repaint();
        }, key, 9, theme.text);
    }
}

function drawUpdateCheckIcon(cv, cx, cy) {
    const r0 = 12, r1 = 15.5, endAngle = 315;
    cv.arc(cx, cy, r0, r1, 35, endAngle, ACCENT, { round: true });
    const a = endAngle * Math.PI / 180;
    const rm = (r0 + r1) / 2;
    const px = cx + Math.sin(a) * rm;
    const py = cy - Math.cos(a) * rm;
    const tx = Math.cos(a), ty = Math.sin(a);
    const nx = -ty, ny = tx;
    const length = 8, half = 6;
    const tipX = px + tx * length, tipY = py + ty * length;
    cv.line(tipX, tipY, px + nx * half, py + ny * half, 3.5, ACCENT);
    cv.line(tipX, tipY, px - nx * half, py - ny * half, 3.5, ACCENT);
    cv.polyline([[cx - 6, cy], [cx - 1.5, cy + 4.5], [cx + 7, cy - 4.5]], 3.2, ACCENT);
}

function drawDownloadIcon(cv, cx, cy) {
    cv.line(cx, cy - 14, cx, cy + 2, 3.2, ACCENT);
    cv.line(cx - 7, cy - 3, cx, cy + 6, 3.2, ACCENT);
    cv.line(cx + 7, cy - 3, cx, cy + 6, 3.2, ACCENT);
    cv.polyline([[cx - 14, cy + 2], [cx - 14, cy + 13], [cx + 14, cy + 13], [cx + 14, cy + 2]], 3.2, ACCENT);
}

function drawRestartIcon(cv, cx, cy) {
    cv.arc(cx, cy, 9.5, 13, 45, 315, ACCENT, { round: true });
    cv.line(cx, cy - 15, cx, cy - 2, 3.2, ACCENT);
}

function drawDisplayIcon(cv, cx, cy) {
    cv.strokeRoundRect(cx - 15, cy - 11, 30, 21, 3.5, 2.8, ACCENT);
    cv.line(cx, cy + 10, cx, cy + 15, 2.8, ACCENT);
    cv.line(cx - 8, cy + 15, cx + 8, cy + 15, 2.8, ACCENT);
}

function drawIcon(cv, kind, cx, cy) {
    if (kind === 'download') drawDownloadIcon(cv, cx, cy);
    else if (kind === 'restart') drawRestartIcon(cv, cx, cy);
    else if (kind === 'display') drawDisplayIcon(cv, cx, cy);
    else drawUpdateCheckIcon(cv, cx, cy);
}

function start(settings, release) {
    let index = 0;
    const scenario = () => settings.get(SCENARIO);
    const stateKey = release ? RELEASE_STATE : PREVIEW_STATE;
    if (release && !settings.get(stateKey)) {
        settings.set(stateKey, {
            sinceVersion: release.existing ? '0.1.18' : release.version,
            welcome: !release.existing,
            acknowledged: []
        });
    }
    const state = () => {
        const saved = settings.get(stateKey);
        return release || (saved && saved.scenario === scenario())
            ? saved
            : { scenario: scenario(), acknowledged: [] };
    };
    const pending = () => {
        const profile = state();
        const notices = release
            ? (profile.welcome ? [welcome] : []).concat(
                compareVersions(notificationUpdate.version, release.version) <= 0 ? [notificationUpdate] : [])
            : scenarios[scenario()] || [];
        return notices.filter(notice => profile.acknowledged.indexOf(notice.id) < 0);
    };

    function next() {
        const queue = pending();
        if (!queue.length) return;
        if (index < queue.length - 1) {
            index++;
            return;
        }
        const profile = state();
        settings.set(stateKey, Object.assign({}, profile, {
            acknowledged: profile.acknowledged.concat(queue.map(notice => notice.id))
        }));
        index = 0;
    }

    function previous() {
        index = Math.max(0, index - 1);
    }

    settings.onChange(key => {
        if (!release && key === SCENARIO) {
            index = 0;
            settings.set(stateKey, { scenario: scenario(), acknowledged: [] });
        }
    });

    function draw(cv, theme, repaint) {
        const queue = pending();
        if (!queue.length) return;
        const notice = queue[index];
        if (notice.announcement) {
            drawAnnouncement(cv, theme, notice, queue, index, next, previous, repaint);
            return;
        }
        const literal = { literal: true };
        const center = { align: 'center', font: 'bold', literal: true };

        cv.fillRect(0, 0, cv.w, cv.h, withAlpha('#000000', 0.72));
        const cardX = 250, cardY = 52, cardW = 1100, cardH = 460;
        const left = cardX + 48, right = cardX + cardW - 48;
        cv.roundRect(cardX, cardY, cardW, cardH, 18, theme.panelTop);
        cv.strokeRoundRect(cardX, cardY, cardW, cardH, 18, 2, theme.panelEdge);

        cv.text(notice.appName || APP_NAME, left, 94, 20, theme.dim, { font: 'bold', spacing: 1, literal: true });
        cv.text(t(notice.title), left, 132, 34, theme.text, { font: 'bold', literal: true });

        const width = right - left;
        let paragraphSize = 19;
        let paragraphRows = notice.lines.map(line => wrapParagraph(cv, t(line), paragraphSize, width, literal));
        const paragraphHeight = () => paragraphRows.reduce((count, rows) => count + rows.length, 0) * 24;
        while (paragraphSize > 13 && paragraphHeight() > 48) {
            paragraphSize--;
            paragraphRows = notice.lines.map(line => wrapParagraph(cv, t(line), paragraphSize, width, literal));
        }
        let y = 162;
        for (const rows of paragraphRows) {
            for (const line of rows) {
                cv.text(line, left, y, paragraphSize, theme.text, literal);
                y += 24;
            }
        }

        if (notice.features && notice.features.length) {
            cv.fillRect(left, 208, width, 1, theme.panelEdge);
            const top = 238, rowHeight = 50;
            const textX = left + 62;
            notice.features.forEach(([icon, heading, description], row) => {
                const rowY = top + row * rowHeight;
                drawIcon(cv, icon, left + 20, rowY - 2);
                const fittedHeading = fitLine(cv, t(heading), 21, 15, right - textX, { font: 'bold' });
                cv.text(fittedHeading.value, textX, rowY, fittedHeading.size, theme.text, { font: 'bold', literal: true });
                const fittedDescription = fitLine(cv, t(description), 17, 12, right - textX, literal);
                cv.text(fittedDescription.value, textX, rowY + 22, fittedDescription.size, theme.dim, literal);
            });
        }

        const buttonY = 438, buttonW = 220, buttonH = 52;
        const highlight = theme.accent2 || theme.text;
        if (queue.length > 1) {
            cv.text((index + 1) + ' / ' + queue.length, (left + right) / 2, 470, 22, theme.dim, center);
            if (index > 0) button(left, 'Previous page', previous, false, 'notice-previous');
        }
        button(right - buttonW, index < queue.length - 1 ? 'Next page' : 'OK', next, true, 'notice-next');

        function button(x, label, run, primary, key) {
            cv.roundRect(x, buttonY, buttonW, buttonH, 9, primary ? highlight : theme.track);
            cv.text(t(label), x + buttonW / 2, buttonY + 34, 24, primary ? theme.bg : theme.text, center);
            cv.target(x, buttonY, buttonW, buttonH, () => {
                run();
                return repaint();
            }, key, 9, theme.text);
        }
    }

    return { active: () => pending().length > 0, next, previous, draw };
}

module.exports = { start };
