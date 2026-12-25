/* The BLE code against a fake radio: firmware version and what a write leaves in memory. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = {
    window: {}, console: { log() {}, error() {} }, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Math, Number,
    Promise, setTimeout, clearTimeout
};
vm.createContext(context);
vm.runInContext(`${fs.readFileSync('docs/js/ble.js', 'utf8')}\nwindow.BLE = BLE;`, context);
const BLE = context.window.BLE;

function fakeService(answer) {
    const listeners = new Set();
    const notify = {
        startNotifications: async () => {},
        addEventListener: (_, f) => listeners.add(f),
        removeEventListener: (_, f) => listeners.delete(f)
    };
    const write = {
        writeValue: async (data) => {
            assert.equal(new TextDecoder().decode(data), 'AT+GMR\r\n');
            if (answer) {
                const value = new DataView(new TextEncoder().encode(answer).buffer);
                for (const f of listeners) f({ target: { value } });
            }
        }
    };
    return { listeners, getCharacteristic: async (id) => ({ 0xFF21: notify, 0xFF22: write })[id] };
}

async function main() {
    BLE.service = fakeService('+VERSION: TID H3 SLAVE Module V1.0.50\r\nOK');
    assert.equal(await BLE.readFirmwareVersion(200), 'V1.0.50');
    assert.equal(BLE.service.listeners.size, 0);

    BLE.service = fakeService(null); // a radio that does not answer
    assert.equal(await BLE.readFirmwareVersion(20), null);
    BLE.service = { getCharacteristic: async () => { throw new Error('not found'); } }; // or without the characteristic
    assert.equal(await BLE.readFirmwareVersion(20), null);

    // Writing back what was read leaves every byte as it was, also after the end of each range
    const original = Uint8Array.from({ length: 0x4000 }, (_, i) => (i * 7 + (i >> 8)) & 0xFF);
    for (const mode of ['all', 'settings', 'channels', 'fm']) {
        const radio = original.slice();
        const written = new Set();
        BLE.connected = true;
        BLE.delay = async () => {};
        BLE.waitForAck = async () => true;
        BLE.writeString = async () => {};
        BLE.write = async (p) => {
            if (p[0] !== 0x57 || p.length !== 37) return;
            const addr = p[1] << 8 | p[2];
            assert.equal(p.slice(4, 36).reduce((a, b) => a + b, 0) & 0xFF, p[36]);
            radio.set(p.slice(4, 36), addr);
            written.add(addr);
        };
        let progress = 0;
        await BLE.writeMemory(original, (v) => { progress = v; }, mode);
        assert.ok(written.size > 0);
        assert.equal(progress, 1);
        assert.deepEqual(radio, original, mode);
    }
    console.log('BLE session tests passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
