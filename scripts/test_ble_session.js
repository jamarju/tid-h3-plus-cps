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

/* The programming protocol as the firmware does it (cps_dispatch): one step at a time, 32-byte blocks. */
function fakeRadio(contents, fault) {
    const memory = contents.slice();
    let state = 0;
    const send = (bytes) => BLE.handleNotification({ target: { value: new DataView(Uint8Array.from(bytes).buffer) } });
    const sum = (bytes) => bytes.reduce((a, b) => a + b, 0) & 0xFF;
    BLE.writeChar = {
        writeValue: async (p) => {
            const addr = p[1] << 8 | p[2];
            if (state === 0) {
                if (p[0] === 0x50 && p.length === 7) { state = 1; send([6]); }
            } else if (state === 1) {
                assert.equal(p[0], 2);
                state = 2;
                send([0x50, 0x33, 0x31, 0x31, 0x38, 0x33, 0xFF, 0xFF]);
            } else if (state === 2) {
                assert.equal(p[0], 6);
                state = 3;
                send([6]);
            } else if (p[0] === 0x52) {
                assert.deepEqual([p.length, p[3], addr % 32], [4, 32, 0]);
                if (fault === 'silent') return;
                const data = memory.slice(addr, addr + 32);
                send([0x57, p[1], p[2], 32, ...data, fault === 'checksum' ? sum(data) ^ 1 : sum(data)]);
            } else {
                assert.deepEqual([p[0], p.length, p[3], addr % 32], [0x57, 37, 32, 0]);
                assert.equal(sum(p.slice(4, 36)), p[36]);
                memory.set(p.slice(4, 36), addr);
                send([6]);
            }
        }
    };
    return { memory };
}

async function main() {
    BLE.service = fakeService('+VERSION: TID H3 SLAVE Module V1.0.50\r\nOK');
    assert.equal(await BLE.readFirmwareVersion(200), 'V1.0.50');
    assert.equal(BLE.service.listeners.size, 0);

    for (const version of ['Silbo 1.0 5837d05', 'Silbo 12.3 5837d05+']) {
        BLE.service = fakeService(`+VERSION: TID H3 SLAVE Module ${version}\r\nOK`);
        assert.equal(await BLE.readFirmwareVersion(200), version);
    }

    BLE.service = fakeService(null); // a radio that does not answer
    assert.equal(await BLE.readFirmwareVersion(20), null);
    BLE.service = { getCharacteristic: async () => { throw new Error('not found'); } }; // or without the characteristic
    assert.equal(await BLE.readFirmwareVersion(20), null);

    // A radio with other contents than the image being written (a file from another radio):
    // only the bytes of each mode change
    const image = Uint8Array.from({ length: 0x4000 }, (_, i) => (i * 7 + (i >> 8)) & 0xFF);
    const target = image.map((v) => v ^ 0xFF); // every bit is different
    const owned = {
        all: [[0x0000, 0x13C0], [0x1800, 0x18E0], [0x1900, 0x1980], [0x1C00, 0x1C40], [0x1F00, 0x1F40], [0x3000, 0x3024]],
        settings: [[0x0C90, 0x0CD0], [0x1800, 0x18E0], [0x1950, 0x1980], [0x1C00, 0x1C40], [0x1F00, 0x1F40], [0x3000, 0x3024]],
        channels: [[0x0000, 0x0C80], [0x0D40, 0x1380], [0x1900, 0x1940]],
        fm: [[0x0CD0, 0x0D34], [0x1940, 0x1944], [0x1970, 0x1974]]
    };
    BLE.connected = true;
    BLE.delay = async () => {};
    BLE.pendingAckCount = 0;
    for (const [mode, ranges] of Object.entries(owned)) {
        const expected = target.slice();
        for (const [start, end] of ranges) expected.set(image.slice(start, end), start);
        if (mode === 'fm') expected[0x0CA2] = (target[0x0CA2] & 0x7F) | (image[0x0CA2] & 0x80);

        const radio = fakeRadio(target);
        let progress = 0;
        await BLE.writeMemory(image, (v) => { progress = v; }, mode);
        assert.equal(progress, 1);
        assert.deepEqual(radio.memory, expected, mode);
        assert.equal(BLE.blockReadResolve, null);
    }

    // If the radio cannot be read, or answers garbage, nothing is written
    for (const fault of ['silent', 'checksum']) {
        const radio = fakeRadio(target, fault);
        const readBlock = BLE.readBlock;
        BLE.readBlock = (addr) => readBlock.call(BLE, addr, 20);
        await assert.rejects(BLE.writeMemory(image, null, 'fm'), /Read failed at address 0x0CA0/);
        BLE.readBlock = readBlock;
        assert.deepEqual(radio.memory, target);
        assert.equal(BLE.blockReadResolve, null);
    }
    // Only the custom firmware says "Silbo"
    for (const [version, format] of [['V1.0.50', 0], [null, 0], ['Silbo', 0], ['Silbo1.0', 0], ['Silbo 1.0 5837d05', 1], ['Silbo 12.3 5837d05+', 12]]) {
        assert.equal(BLE.parseCustomFormat(version), format);
    }

    // Powers: with the stock firmware only bit 4 counts; with the custom one each has its bits, and its H or L
    BLE.customFormat = 0;
    for (let b = 0; b < 256; b++) assert.equal(BLE.decodePower(b), b & 0x10 ? 'HIGH' : 'LOW');
    assert.deepEqual([...BLE.getPowerOptions()].map((p) => BLE.encodePower(p)), [0, 0x10]);
    BLE.customFormat = 1;
    assert.deepEqual([...BLE.getPowerOptions()].map((p) => BLE.encodePower(p)), [0, 0x04, 0x40, 0x44, 0x80, 0x84, 0xD0, 0xD4]);
    for (const p of BLE.getPowerOptions()) assert.equal(BLE.decodePower(BLE.encodePower(p)), p);
    assert.deepEqual([BLE.decodePower(0x94), BLE.decodePower(0xC4)], ['MAX', 'LOW']); // it does not agree with H or L

    // The lock of the custom firmware: it is open after a while, or already, or never
    BLE.delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms / 100));
    for (const opens of [3, 0, Infinity]) {
        let questions = 0, others = 0, told = 0;
        BLE.writeChar = {
            writeValue: async (p) => {
                if (new TextDecoder().decode(p.slice(0, 5)) !== 'H3MSB') { others++; return; }
                assert.deepEqual([p.length, p[5]], [6, 0]); // 1 would ask for a number
                const value = Uint8Array.from([0x4D, 0x42, questions++ >= opens ? 1 : 0, ...new Array(16).fill(7)]);
                BLE.handleNotification({ target: { value: new DataView(value.buffer) } });
            }
        };
        const done = BLE.unlock(() => { told++; }, opens === Infinity ? 50 : 5000);
        await (opens === Infinity ? assert.rejects(done, /nobody pressed MENU/) : done);
        assert.deepEqual([others, told], opens ? [1, 1] : [0, 0]);
        assert.equal(BLE.blockReadResolve, null);
    }
    console.log('BLE session tests passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
