/* Settings whose place was checked on a radio with firmware 1.0.50 by changing them in its menu. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const context = { window: {}, console, TextEncoder, Uint8Array, ArrayBuffer, Math, Number };
vm.createContext(context);
vm.runInContext(`${fs.readFileSync('docs/js/ble.js', 'utf8')}\nwindow.BLE = BLE;`, context);
const BLE = context.window.BLE;

// The bytes of the radio after the changes: STE on, TX Alarm, step 12.5K on VFO B, scan range from 400 MHz
const radio = new Uint8Array(0x4000);
radio[0x0CA7] = 0x40;
radio[0x0CA8] = 0x04;
radio[0x1F2B] = 0x58; radio[0x1F2C] = 0x02;
radio[0x1F2D] = 0x90; radio[0x1F2E] = 0x01;
radio[0x300A] = 0x24;
radio[0x300C] = 0x20; // keypad locked, Talk Around off

const parsed = BLE.parseSettings(radio, 0);
assert.equal(parsed.ste, true);
assert.equal(parsed.alarmMode, 2);
assert.equal(parsed.stepFreq, 0);
assert.equal(parsed.stepFreqB, 4);
assert.equal(parsed.scanFreqLower, 400);
assert.equal(parsed.scanFreqUpper, 600);
assert.equal(parsed.talkAround, false);

const same = radio.slice();
BLE.encodeSettings(same, 0, parsed);
for (const a of [0x0CA7, 0x0CA8, 0x1F2B, 0x1F2C, 0x1F2D, 0x1F2E, 0x300A, 0x300C]) {
    assert.equal(same[a], radio[a], `0x${a.toString(16)}`);
}

const changed = radio.slice();
BLE.encodeSettings(changed, 0, {
    ...parsed, ste: false, alarmMode: 0, stepFreq: 5, stepFreqB: 0, scanFreqLower: 136, talkAround: true
});
assert.equal(changed[0x0CA7], 0x00);
assert.equal(changed[0x0CA8], 0x50);
assert.equal(changed[0x1F2D], 0x88);
assert.equal(changed[0x1F2E], 0x00);
assert.equal(changed[0x300A], 0x04);
assert.equal(changed[0x300C], 0x21); // the keypad stays locked

console.log('settings mapping tests passed');
