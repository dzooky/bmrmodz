'use strict';

const net = require('net');
const BODY = 'de.bmw.body.steeringwheelcomfort.SteeringWheelClimate';
const NATIVE_CLIENT = '/var/opt/bmrmodz-data-tool/current/cc-native-client.js';

function create({ locate = () => require(NATIVE_CLIENT).locate(), network = net } = {}) {
    function request(command) {
        return new Promise((resolve, reject) => {
            const target = locate();
            if (!target || target.ok !== true) return reject(Error('Native Data Provider unavailable'));
            const client = network.createConnection(target.socket);
            let data = '', done = false;
            const deadline = setTimeout(() => finish(Error('Native command timed out')), 10000);
            function finish(error, value) {
                if (done) return;
                done = true;
                clearTimeout(deadline);
                client.destroy();
                if (error) reject(error);
                else resolve(value);
            }
            client.setEncoding('utf8');
            client.on('connect', () => client.write(JSON.stringify(command) + '\n'));
            client.on('error', finish);
            client.on('end', () => finish(Error('Native connection closed')));
            client.on('data', part => {
                data += part;
                if (data.length > 4096) return finish(Error('Invalid native response'));
                const newline = data.indexOf('\n');
                if (newline < 0) return;
                try {
                    const reply = JSON.parse(data.slice(0, newline));
                    if (!reply || reply.ok !== true || reply.op !== command.op) throw Error('Native command rejected');
                    finish(null, reply.value);
                } catch (error) { finish(error); }
            });
        });
    }

    async function seatRequest(ecu, sid, data) {
        if (ecu === 0x78 && Array.isArray(data)) {
            if (sid === 0x22 && data.length === 2 && data[0] === 0xd8 && data[1] === 0xdb) {
                return request({ op: 'ccSeatStatus' });
            }
            if (sid === 0x31 && data[1] === 0xa1 && data[2] === 0x26) {
                if (data.length === 3 && data[0] === 2) return request({ op: 'ccSeatStop' });
                if (data.length === 5 && data[0] === 1 && (data[4] === 0 || data[4] === 1)) {
                    return request({ op: 'ccSeatButton', button: data[3], pressed: data[4] === 1 });
                }
            }
        }
        throw Error('Unsupported IHKA command');
    }

    async function wheelOn(service, method, payload) {
        if (service !== BODY || method !== 'requestHeating' || !payload ||
            payload.heating !== true || !Array.isArray(payload.requestor) ||
            payload.requestor.length !== 5 || !payload.requestor.every(value => value === 0)) {
            throw Error('Unsupported steering command');
        }
        return request({ op: 'ccWheelOn' });
    }
    return { seatRequest, wheelState: () => request({ op: 'ccWheelState' }), wheelOn };
}

module.exports = { create };
