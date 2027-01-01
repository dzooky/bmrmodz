'use strict';

const { withAlpha } = require('./kit/canvas');
const { t } = require('./kit/i18n');

const SCENARIO = 'previewNoticeScenario';
const PREVIEW_STATE = 'previewNoticeState';
const RELEASE_STATE = 'appNoticeState';
const welcome = {
    id: 'welcome',
    title: 'Welcome to Oil Service Assistant',
    lines: [
        'The app monitors the temperatures of the engine oil, coolant and automatic transmission oil.',
        'If you enable notifications, the app alerts you when the engine oil reaches the set temperature.',
    ],
};
const background = {
    id: 'background-oil',
    title: 'Important Notice',
    lines: ['Background oil temperature notifications'],
};
const update0270 = {
    id: 'whats-new-0.2.70',
    version: '0.2.70',
    title: "What's New",
    bullets: true,
    footer: 'See About for full details.',
    lines: [
        'Automatic vehicle equipment check',
        'Background oil temperature monitoring',
        'KOMBI alert when the oil reaches the target temperature',
    ],
};
const notificationUpdate = {
    id: 'notification-system-update-v1',
    version: '0.2.85',
    announcement: true,
    button: 'Got it',
    title: 'Notification System Updated',
    lines: [
        'Notifications in BMRMODZ apps have been updated.',
        'To get the most out of the new notification system and access all its features, install the BMRMODZ Notification Center and configure it according to your preferences.',
    ],
};
const scenarios = {
    first: [welcome],
    ordinary: [],
    one: [update0270],
    multiple: [background, update0270],
    notification: [notificationUpdate],
};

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

function compareVersions(left, right) {
    const a = left.split(/[.+-]/);
    const b = right.split(/[.+-]/);
    for (let i = 0; i < 3; i++) {
        const difference = Number(a[i]) - Number(b[i]);
        if (difference) return difference;
    }
    return 0;
}

function start(settings, release) {
    let index = 0;
    const scenario = () => settings.get(SCENARIO);
    const stateKey = release ? RELEASE_STATE : PREVIEW_STATE;
    const releaseNotices = [update0270];
    if (release && !settings.get(stateKey)) {
        settings.set(stateKey, {
            // Legacy builds did not record a version in app data.
            sinceVersion: release.existing ? '0.2.66' : release.version,
            welcome: !release.existing,
            acknowledged: [],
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
                releaseNotices.filter(notice =>
                    compareVersions(notice.version, profile.sinceVersion) > 0 &&
                    compareVersions(notice.version, release.version) <= 0),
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
            acknowledged: profile.acknowledged.concat(queue.map(notice => notice.id)),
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
        const highlight = theme.accent2 || theme.text;
        const text = { font: 'bold' };
        const center = { align: 'center', font: 'bold' };
        cv.fillRect(0, 0, cv.w, cv.h, withAlpha('#000000', 0.72));
        cv.roundRect(290, 84, 1020, 374, 18, theme.panelTop);
        cv.strokeRoundRect(290, 84, 1020, 374, 18, 2, theme.panelEdge);
        cv.text(notice.title, 338, 174, 42, theme.text, text);
        cv.fillRect(338, 194, 44, 4, highlight);
        const literal = { literal: true };
        const x = notice.bullets ? 359 : 338;
        const width = 1262 - x, lineHeight = 32, paragraphGap = 10;
        const bodyHeight = notice.footer ? 116 : 138;
        const paragraphs = notice.lines.map(t);
        let size = 29;
        const wrap = () => paragraphs.map(paragraph => wrapParagraph(cv, paragraph, size, width, literal));
        let rows = wrap();
        const fits = () => rows.reduce((count, paragraph) => count + paragraph.length, 0) * lineHeight + (rows.length - 1) * paragraphGap <= bodyHeight
            && rows.every(paragraph => paragraph.every(line => cv.textWidth(line, size, literal) <= width));
        while (size > 18 && !fits()) {
            size--;
            rows = wrap();
        }
        let y = 233;
        for (const paragraph of rows) {
            if (notice.bullets) cv.circle(342, y - size * 0.33, 3, theme.text);
            for (const line of paragraph) {
                cv.text(line, x, y, size, theme.text, literal);
                y += lineHeight;
            }
            y += paragraphGap;
        }
        if (notice.footer) cv.text(notice.footer, 338, 349, 21, theme.dim);
        cv.fillRect(338, notice.footer ? 365 : 354, 924, 1, theme.panelEdge);
        if (queue.length > 1) {
            cv.text((index + 1) + ' / ' + queue.length, 800, 412, 25, theme.dim, center);
            if (index > 0) button(338, t('Previous page'), previous, false, 'notice-previous');
        }
        button(1032, index < queue.length - 1 ? t('Next page') : t('OK'), next, true, 'notice-next');

        function button(x, label, run, primary, key) {
            const y = 376, width = 230, height = 56;
            cv.roundRect(x, y, width, height, 9, primary ? highlight : theme.track);
            cv.text(label, x + width / 2, y + 36, 24, primary ? theme.bg : theme.text, center);
            cv.target(x, y, width, height, () => {
                run();
                return repaint();
            }, key, 9, theme.text);
        }
    }

    function buttonLabel() {
        const queue = pending();
        if (!queue.length) return null;
        const notice = queue[index];
        if (notice.announcement && index >= queue.length - 1) return t(notice.button || 'OK');
        return t(index < queue.length - 1 ? 'Next page' : 'OK');
    }

    return { active: () => pending().length > 0, next, previous, draw, buttonLabel };
}

module.exports = { start };
