'use strict';

const BODY = 'de.bmw.body.steeringwheelcomfort.SteeringWheelClimate';
const BUTTONS = new Set([0x1b, 0x1c, 0x1d, 0x1e, 0x22, 0x23, 0x24, 0x25]);
const TIMEOUT = 3000;

function wheelState(raw, depth = 0) {
    if (!raw || typeof raw !== 'object' || depth > 4) return null;
    if (typeof raw.heating === 'boolean' && typeof raw.functionalityCoded === 'boolean' &&
        typeof raw.availability === 'boolean') {
        return { heating: raw.heating, coded: raw.functionalityCoded, available: raw.availability };
    }
    for (const value of Object.values(raw)) {
        const decoded = wheelState(value, depth + 1);
        if (decoded) return decoded;
    }
    return null;
}

function seatCommand(req) {
    const count = Object.keys(req).length;
    if (req.op === 'ccSeatStatus' && count === 1) return [0x22, [0xd8, 0xdb]];
    if (req.op === 'ccSeatStop' && count === 1) return [0x31, [2, 0xa1, 0x26]];
    if (req.op === 'ccSeatButton' && count === 3 && BUTTONS.has(req.button) &&
        typeof req.pressed === 'boolean') return [0x31, [1, 0xa1, 0x26, req.button, Number(req.pressed)]];
    return null;
}

function create({ signals, log, Diag, now = Date.now }) {
    let sub, sample, opening, idle, notify, generation = 0, closed = false;

    function resetWheel() {
        generation++;
        if (notify) notify(false);
        clearTimeout(idle);
        const prior = sub;
        sub = null;
        sample = null;
        if (prior && typeof prior.shutdown === 'function') {
            Promise.resolve().then(() => prior.shutdown()).catch(() => {});
        }
    }

    function freshWheel() {
        return sample && now() >= sample.sampledAt && now() - sample.sampledAt <= TIMEOUT ? sample : null;
    }

    async function openWheel() {
        if (sub) return;
        if (!opening) {
            const watchId = ++generation;
            opening = Promise.resolve().then(() => signals.watch(BODY, '1', {
                heatingState(raw) {
                    if (closed || watchId !== generation) return;
                    const state = wheelState(raw);
                    sample = state ? Object.assign(state, { sampledAt: now() }) : null;
                    if (notify && sample) notify(true);
                },
            }, log)).then(result => {
                sub = result;
                if (closed || !sub || !sub.proxy || sub.available === false || sub.error) {
                    resetWheel();
                    throw Error('OEM service unavailable');
                }
            }).then(() => { opening = null; }, error => { opening = null; throw error; });
        }
        await opening;
    }

    async function seat(command) {
        const [sid, data] = command;
        const Diagnostic = Diag || require('./kit/diag').Diag;
        const diag = new Diagnostic(signals, log);
        diag.quiet = true;
        try {
            await diag.init();
            if (!diag.p) throw Error('TASU unavailable');
            const echo = data.slice(0, sid === 0x31 ? 3 : 2);
            const reply = await diag.physical(0x78, sid, data, 1500, bytes => {
                return Array.isArray(bytes) && ((bytes[0] === sid + 0x40 &&
                    echo.every((value, index) => bytes[index + 1] === value)) ||
                    (bytes[0] === 0x7f && bytes[1] === sid));
            }, { maxRetries: 0, callTimeoutMs: 2000, hardTimeoutMs: 3500 });
            if (!Array.isArray(reply) || reply.length > 64 || reply[0] !== sid + 0x40 ||
                !echo.every((value, index) => reply[index + 1] === value)) throw Error('Invalid IHKA reply');
            return reply;
        } finally {
            if (diag.p && typeof diag.p.shutdown === 'function') {
                try { await Promise.resolve(diag.p.shutdown()); } catch (_) {}
            }
        }
    }

    let seatTail = Promise.resolve(), held = null, releaseTimer = null;

    function queueSeat(run) {
        const result = seatTail.then(run);
        seatTail = result.catch(() => {});
        return result;
    }

    async function releaseHeld() {
        if (held === null) return;
        clearTimeout(releaseTimer);
        const button = held;
        try {
            await seat([0x31, [1, 0xa1, 0x26, button, 0]]);
        } finally {
            held = null;
            await seat([0x31, [2, 0xa1, 0x26]]);
        }
    }

    function executeSeat(command) {
        return queueSeat(async () => {
            if (closed) throw Error('Controller closed');
            const [sid, data] = command;
            if (sid !== 0x31) return seat(command);
            if (data[0] === 2) {
                if (held !== null) await releaseHeld();
                return seat(command);
            }
            const button = data[3];
            if (data[4] === 1) {
                if (held !== null) throw Error('Seat button already held');
                held = button;
                releaseTimer = setTimeout(() => {
                    queueSeat(releaseHeld).catch(() => {});
                }, 4500);
                return seat(command);
            }
            if (held !== null && held !== button) throw Error('Seat release mismatch');
            const reply = await seat(command);
            clearTimeout(releaseTimer);
            held = null;
            return reply;
        });
    }

    async function execute(req) {
        if (closed || !req || Array.isArray(req) || typeof req !== 'object') throw Error('Invalid operation');
        const command = seatCommand(req);
        if (command) return executeSeat(command);
        if (Object.keys(req).length !== 1 || !['ccWheelState', 'ccWheelOn'].includes(req.op)) {
            throw Error('Invalid operation');
        }
        if (req.op === 'ccWheelState') {
            await openWheel();
            clearTimeout(idle);
            idle = setTimeout(resetWheel, 12000);
            if (!freshWheel()) {
                await new Promise(resolve => {
                    const timer = setTimeout(finish, TIMEOUT);
                    function finish() {
                        clearTimeout(timer);
                        notify = null;
                        resolve();
                    }
                    notify = finish;
                });
            }
            return freshWheel();
        }
        const state = freshWheel();
        if (!sub || !state || !state.coded || !state.available || state.heating) throw Error('OEM state not ready');
        sample = null;
        await signals.call(sub.proxy, 'requestHeating', { requestor: [0, 0, 0, 0, 0], heating: true }, TIMEOUT);
        return true;
    }

    return { execute, close() { closed = true; resetWheel(); queueSeat(releaseHeld).catch(() => {}); } };
}

module.exports = { create };
