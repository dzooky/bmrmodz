'use strict';

// Pure text and layout helpers for Repo Explorer.
// Measurement is passed in so the UI and the tests use the same wrapping,
// fitting, viewport clipping and icon indentation rules.

function fitText(measure, value, maxWidth, size, minSize, options) {
    let fitted = String(value);
    let current = size;
    while (current > minSize && measure(fitted, current, options || {}) > maxWidth) current--;
    return { value: fitted, size: current };
}

function wrapText(measure, value, maxWidth, size, maxLines, options) {
    const opts = options || {};
    const limit = maxLines === undefined || maxLines === null ? Infinity : maxLines;
    const words = String(value).split(/\s+/).filter(function (word) { return word.length > 0; });
    const lines = [];
    let index = 0;
    while (index < words.length && lines.length < limit) {
        let line = words[index++];
        if (measure(line, size, opts) > maxWidth) {
            line = fitText(measure, line, maxWidth, size, Math.max(8, Math.floor(size * 0.6)), opts).value;
            lines.push(line);
            continue;
        }
        while (index < words.length) {
            const candidate = line + ' ' + words[index];
            if (measure(candidate, size, opts) > maxWidth) break;
            line = candidate;
            index++;
        }
        lines.push(line);
    }
    if (index < words.length && lines.length > 0) {
        let last = lines[lines.length - 1];
        while (last.length > 1 && measure(last + '...', size, opts) > maxWidth) last = last.slice(0, -1).replace(/\s+$/, '');
        lines[lines.length - 1] = last + '...';
    }
    return lines;
}

function clipRectToViewport(x, y, w, h, top, bottom) {
    if (!(w > 0) || !(h > 0) || !(bottom > top)) return null;
    const y0 = Math.max(y, top);
    const y1 = Math.min(y + h, bottom);
    if (!(y1 > y0)) return null;
    return { x: x, y: y0, w: w, h: y1 - y0 };
}

function iconOffset(runs, plain, withIcon) {
    return runs && runs.length > 0 ? withIcon : plain;
}

// Wrapped release notes for the About page. Each entry keeps its version on
// the first line; notes wrap inside the available column instead of being
// shrunk below a readable size.
function layoutReleases(measure, releases, translate, options) {
    const opts = options || {};
    const size = opts.size || 14;
    const lineHeight = opts.lineHeight || 20;
    const rowGap = opts.rowGap === undefined ? 4 : opts.rowGap;
    const maxWidth = opts.maxWidth || 362;
    const entries = [];
    let cursor = 0;
    (releases || []).forEach(function (entry) {
        const note = translate ? translate(entry[1]) : String(entry[1]);
        const lines = wrapText(measure, note, maxWidth, size, Infinity, {});
        entries.push({ version: entry[0], lines: lines, y: cursor });
        cursor += Math.max(1, lines.length) * lineHeight + rowGap;
    });
    return {
        entries: entries,
        height: entries.length ? Math.max(0, cursor - rowGap) : 0,
        lineHeight: lineHeight,
        maxWidth: maxWidth,
        size: size
    };
}

// Temporary repository-list scroll position, anchored to the first visible
// repository so the position stays sensible if the list changes while the
// user is away. Items are plain { key } objects in displayed order.
function captureListScroll(scroll, items, options) {
    const opts = options || {};
    const top = opts.top === undefined ? 0 : opts.top;
    const rowHeight = Number.isFinite(opts.rowHeight) && opts.rowHeight > 0 ? opts.rowHeight : 0;
    const gap = Number.isFinite(opts.gap) && opts.gap > 0 ? opts.gap : 0;
    const step = rowHeight + gap;
    const list = Array.isArray(items) ? items : [];
    const saved = Number.isFinite(scroll) && scroll > 0 ? scroll : 0;
    let anchorKey = null;
    let anchorOffset = 0;
    if (step > 0) {
        for (let index = 0; index < list.length; index++) {
            const item = list[index];
            const key = item && typeof item.key === 'string' ? item.key : '';
            if (!key) continue;
            const y = top + index * step - saved;
            if (y + rowHeight > top) {
                anchorKey = key;
                anchorOffset = y - top;
                break;
            }
        }
    }
    return { scroll: saved, anchorKey: anchorKey, anchorOffset: anchorOffset };
}

function restoreListScroll(snapshot, items, maxScroll, options) {
    const opts = options || {};
    const rowHeight = Number.isFinite(opts.rowHeight) && opts.rowHeight > 0 ? opts.rowHeight : 0;
    const gap = Number.isFinite(opts.gap) && opts.gap > 0 ? opts.gap : 0;
    const step = rowHeight + gap;
    const limit = Number.isFinite(maxScroll) && maxScroll > 0 ? maxScroll : 0;
    const saved = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot : {};
    let target = Number.isFinite(saved.scroll) && saved.scroll > 0 ? saved.scroll : 0;
    if (saved.anchorKey && step > 0 && Array.isArray(items)) {
        let anchorIndex = -1;
        for (let index = 0; index < items.length; index++) {
            if (items[index] && items[index].key === saved.anchorKey) {
                anchorIndex = index;
                break;
            }
        }
        if (anchorIndex >= 0) {
            const offset = Number.isFinite(saved.anchorOffset) ? saved.anchorOffset : 0;
            target = anchorIndex * step - offset;
        }
    }
    if (!Number.isFinite(target) || target < 0) return 0;
    return target > limit ? limit : target;
}

// Repository card header geometry: the optional Store checkmark sits
// immediately after the fitted title and before the category badges. It only
// consumes a small amount of additional horizontal space when visible.
function repositoryHeadingLayout(titleX, titleWidth, rowY, options) {
    const opts = options || {};
    const gap = opts.gap === undefined ? 14 : opts.gap;
    const checkSize = opts.checkSize === undefined ? 16 : opts.checkSize;
    const titleEnd = titleX + (Number.isFinite(titleWidth) && titleWidth > 0 ? titleWidth : 0);
    if (!opts.check) return { check: null, categoryX: titleEnd + gap };
    const checkX = titleEnd + 4;
    return {
        check: {
            x: checkX,
            y: rowY + (opts.checkYOffset === undefined ? 21 : opts.checkYOffset),
            size: checkSize
        },
        categoryX: checkX + checkSize + 6
    };
}

module.exports = {
    fitText: fitText,
    wrapText: wrapText,
    clipRectToViewport: clipRectToViewport,
    iconOffset: iconOffset,
    layoutReleases: layoutReleases,
    captureListScroll: captureListScroll,
    restoreListScroll: restoreListScroll,
    repositoryHeadingLayout: repositoryHeadingLayout
};
