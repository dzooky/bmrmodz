'use strict';
/**
 * DPF Settings on the application's own canvas.
 *
 * Keeps the shared OSA sheet layout for the regular rows, but shows the
 * Notification display duration options as an inline horizontal selector
 * matching Climate Comfort's "Time to check seatbelt" controls.
 */
const { pill, toggle, TOP } = require('./kit/sheet');
const { withAlpha } = require('./kit/canvas');
const { t: translate } = require('./kit/i18n');

const W = 1600, BOTTOM = 512;
const ROW_H = 66, GAP = 8;
const INLINE_KEY = 'notificationDuration';
const DURATION_BUTTON = { w: 150, h: 44, gap: 13, radius: 10, font: 19 };

function fit(r, s, size, w, font) {
    s = translate(String(s));
    if (r.textWidth(s, size, { font }) <= w) return s;
    while (s.length > 1 && r.textWidth(s + '...', size, { font }) > w) s = s.slice(0, -1);
    return s + '...';
}

function chevron(r, t, x, y, c) {
    r.line(x, y - 9, x + 9, y, 3, c);
    r.line(x + 9, y, x, y + 9, 3, c);
}

function values(s) {
    if (s.type === 'choice') return (s.options || []).map((o) => [o[0], o[1]]);
    if (s.type === 'number') {
        const text = (v) => (s.labels && s.labels[String(v)] !== undefined ? s.labels[String(v)] : String(v) + (s.unit ? ' ' + s.unit : ''));
        return (s.steps || []).map((v) => [v, text(v) + (s.markDefault && v === s.default ? ' (default)' : '')]);
    }
    return null;
}

function createSettingsCanvas(settings, version, onDone) {
    const scrollState = Object.create(null);

    function drawList(r, t, key, rows, focus, y0, controller) {
        const S = t.sel || t.accent, bottom = BOTTOM + (r.extra || 0), H = bottom - y0;
        const total = rows.length * (ROW_H + GAP) - GAP;
        const fy = focus * (ROW_H + GAP);
        const st = scrollState[key] || (scrollState[key] = { y: 0, show: 0, focus: -1, drag: false });
        if (st.focus !== focus) {
            st.focus = focus;
            if (fy < st.y) st.y = fy;
            if (fy + ROW_H > st.y + H) st.y = fy + ROW_H - H;
        }
        st.y = Math.max(0, Math.min(st.y, Math.max(0, total - H)));
        st.show = st.drag || Math.abs(st.y - st.show) < 0.5 ? st.y : st.show + (st.y - st.show) * 0.35;
        const sy = st.show;
        const targets = [];
        r.clip(0, y0, W, H);
        rows.forEach((row, i) => {
            const y = y0 + i * (ROW_H + GAP) - sy;
            if (y + ROW_H < y0 || y > bottom) return;
            const x = 40, w = W - 80, on = i === focus && controller;
            r.roundRect(x, y, w, ROW_H, 14, on ? withAlpha(S, 0.22) : withAlpha('#ffffff', 0.05));
            if (on) r.strokeRoundRect(x, y, w, ROW_H, 14, 2, S);
            const cy = y + ROW_H / 2;
            if (row.kind === 'inline') {
                const buttonW = DURATION_BUTTON.w, gap = DURATION_BUTTON.gap;
                const count = row.options.length;
                const totalButtons = count * buttonW + Math.max(0, count - 1) * gap;
                const startX = x + w - 28 - totalButtons;
                const labelWidth = Math.max(80, startX - 24 - (x + 28));
                r.text(fit(r, row.label, 28, labelWidth), x + 28, cy + 10, 28, t.text);
                const by = cy - DURATION_BUTTON.h / 2;
                const selectionColor = t.sel || t.accent || '#e1001a';
                row.options.forEach((option, optionIndex) => {
                    const bx = startX + optionIndex * (buttonW + gap);
                    const selected = option[0] === row.selected;
                    r.roundRect(bx, by, buttonW, DURATION_BUTTON.h, DURATION_BUTTON.radius,
                        selected ? selectionColor : '#ffffff18');
                    r.text(fit(r, option[1], DURATION_BUTTON.font, buttonW - 16),
                        bx + buttonW / 2, by + DURATION_BUTTON.h / 2 + 7, DURATION_BUTTON.font, t.text,
                        { align: 'center' });
                    const ty = Math.max(by, y0);
                    const th = Math.min(by + DURATION_BUTTON.h, bottom) - ty;
                    if (th > 0) targets.push({
                        i, x: bx, y: ty, w: buttonW, h: th,
                        inlineKey: row.key, inlineValue: option[0],
                        key: 'notification-duration-' + option[0]
                    });
                });
                return;
            }
            let right = x + w - 28;
            if (row.kind === 'toggle') { toggle(r, t, right - 76, cy - 19, row.on); right -= 100; }
            else if (row.kind === 'action') {
                const buttonW = 160;
                pill(r, t, right - buttonW, cy - 22, buttonW, 44, translate(row.actionLabel || 'Run'), on || row.value === 'Reloading...');
                right -= buttonW + 20;
            } else if (row.kind === 'more') { chevron(r, t, right - 9, cy, t.dim); right -= 34; }
            else if (row.kind === 'radio') {
                r.circle(right - 15, cy, 15, row.on ? S : withAlpha('#ffffff', 0.25));
                r.circle(right - 15, cy, row.on ? 6 : 12, row.on ? '#ffffff' : t.bg);
                right -= 44;
            }
            const valueSize = row.key === 'language' ? 32 : 26;
            const vw = row.value != null ? Math.min(560, r.textWidth(String(row.value), valueSize)) : 0;
            if (row.value != null) r.text(fit(r, row.value, valueSize, 560), right, cy + 10, valueSize, row.on && row.kind === 'radio' ? t.text : t.dim, { align: 'right' });
            r.text(fit(r, row.label, 28, right - vw - 40 - (x + 28)), x + 28, cy + 10, 28, t.text);
            targets.push({
                i, x, y: Math.max(y, y0), w, h: Math.min(y + ROW_H, bottom) - Math.max(y, y0),
                key: row.key ? 'settings-row-' + row.key : undefined
            });
        });
        r.noclip();
        if (total > H) {
            const bh = Math.max(40, H * H / total), by = y0 + (H - bh) * (sy / (total - H));
            r.roundRect(W - 22, by, 6, bh, 3, withAlpha('#ffffff', 0.3));
        }
        return targets;
    }

    const offered = () => (settings.shown ? settings.schema.filter((s) => settings.shown(s)) : settings.schema.filter((s) => !s.hidden));
    const entries = (group) => {
        const out = [];
        offered().forEach((s) => {
            if (group) { if (s.group === group) out.push(s); return; }
            if (!s.group) { out.push(s); return; }
            if (!out.some((e) => e.group === s.group)) out.push({ group: s.group, items: [] });
        });
        return out;
    };

    const sh = {
        title: 'Settings',
        focus: 0, open: null, sub: 0, group: null, gfocus: 0, controller: false,
        rows() {
            if (this.open) {
                const cur = settings.get(this.open.key);
                return values(this.open).map((v) => ({ label: v[1], kind: 'radio', on: v[0] === cur }));
            }
            return entries(this.group).map((s) => (s.group && !s.key ? { label: s.group, kind: 'more' }
                : s.type === 'bool' ? { key: s.key, label: s.label, kind: 'toggle', on: !!settings.get(s.key) }
                    : s.type === 'action' ? { key: s.key, label: s.label, kind: 'action', actionLabel: s.actionLabel || 'Run', value: settings.actionStatus && settings.actionStatus[s.key] || null }
                        : s.key === INLINE_KEY && values(s) ? {
                            key: s.key, label: s.label, kind: 'inline',
                            options: values(s), selected: settings.get(s.key)
                        }
                            : { key: s.key, label: s.label, value: settings.display(s.key), kind: values(s) ? 'more' : null }));
        },
        draw(r, t) {
            r.clear(t.bg);
            const rows = this.rows();
            if (!this.open) this.focus = Math.min(this.focus, rows.length - 1);
            if (this.open || this.group) r.text(this.open ? this.open.label : this.group, 44, TOP + 40, 32, t.text, { font: 'bold' });
            else if (version) r.text(translate('Version') + ' ' + version, 44, TOP + 38, 24, t.dim);
            const targets = [];
            const bw = 150, bx = W - 40 - bw, by = TOP + 8;
            pill(r, t, bx, by, bw, 46, this.open || this.group ? 'Back' : 'Done', this.controller && (this.open ? this.sub : this.focus) === -1);
            targets.push({ x: bx - 10, y: by - 6, w: bw + 20, h: 58, act: () => this.back() });
            const rects = drawList(r, t, this.key(), rows, this.open ? this.sub : this.focus, TOP + 74, this.controller);
            rects.forEach((q) => targets.push(Object.assign(q, {
                act: q.inlineValue !== undefined
                    ? () => {
                        this.focus = q.i;
                        if (settings.get(q.inlineKey) !== q.inlineValue) settings.set(q.inlineKey, q.inlineValue);
                        return null;
                    }
                    : () => { if (this.open) this.sub = q.i; else this.focus = q.i; return this.choose(); }
            })));
            return targets;
        },
        key() { return this.open ? 'v_' + this.open.key : this.group ? 'g_' + this.group : 'settings'; },
        top() { return (this.open ? this.sub : this.focus) === -1; },
        scroll(dy) {
            const st = scrollState[this.key()];
            if (st) { st.y += dy; st.drag = true; }
        },
        release() { const st = scrollState[this.key()]; if (st) st.drag = false; },
        move(d) {
            this.controller = true;
            const n = this.rows().length;
            if (this.open) this.sub = Math.max(-1, Math.min(n - 1, this.sub + d));
            else this.focus = Math.max(-1, Math.min(n - 1, this.focus + d));
        },
        press() {
            this.controller = true;
            if ((this.open ? this.sub : this.focus) === -1) { const r = this.back(); if (this.open === null) this.focus = Math.max(0, this.focus); return r; }
            return this.choose();
        },
        choose() {
            if (this.open) {
                const v = values(this.open)[this.sub];
                if (v && v[0] !== settings.get(this.open.key)) settings.set(this.open.key, v[0]);
                this.open = null;
                return null;
            }
            const s = entries(this.group)[this.focus];
            if (!s) return null;
            if (s.group && !s.key) { this.group = s.group; this.gfocus = this.focus; this.focus = 0; return null; }
            if (s.type === 'bool') settings.set(s.key, !settings.get(s.key));
            else if (values(s)) {
                this.open = s;
                this.sub = Math.max(0, values(s).findIndex((v) => v[0] === settings.get(s.key)));
            } else settings.cycle(s.key);
            return null;
        },
        back() {
            if (this.open) { this.open = null; return null; }
            if (this.group) { this.group = null; this.focus = this.gfocus; return null; }
            return 'close';
        },
    };

    return {
        draw(cv, theme) {
            const targets = sh.draw(cv, theme);
            targets.forEach((target, index) => {
                if (target.h <= 0) return;
                cv.target(target.x, target.y, target.w, target.h, () => {
                    const result = target.act();
                    if (result === 'close') onDone();
                }, target.key || ('settings-canvas-' + index), 10);
            });
            cv.scroll = true;
        },
        scroll(delta) {
            sh.scroll(delta);
            return true;
        },
    };
}

module.exports = createSettingsCanvas;
