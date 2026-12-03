import test from 'node:test';
import assert from 'node:assert/strict';
import { EvenG1Client } from '../dist/index.js';
import {
  NUS_RX_CHAR_UUID,
  NUS_SERVICE_UUID,
  NUS_TX_CHAR_UUID,
  OPCODE,
} from '../dist/protocol.js';

const originalNavigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

function setMockBluetooth(bluetooth) {
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: bluetooth === undefined ? {} : { bluetooth },
  });
}

function restoreNavigator() {
  if (originalNavigatorDescriptor) {
    Object.defineProperty(globalThis, 'navigator', originalNavigatorDescriptor);
  } else {
    delete globalThis.navigator;
  }
}

function createMockDevice(name, options = {}) {
  const deviceListeners = new Map();
  const rxListeners = new Map();
  const writesWithoutResponse = [];
  const writesWithResponse = [];
  let connected = false;
  let activeWrite = false;

  const recordWrite = async (target, buf, rx) => {
    if (activeWrite) {
      throw new Error('GATT operation already in progress');
    }
    activeWrite = true;
    await Promise.resolve();
    const copy = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).slice();
    target.push(copy);
    activeWrite = false;
    if (options.onWrite) {
      await options.onWrite(copy, rx);
    }
  };

  const rx = {
    uuid: NUS_RX_CHAR_UUID,
    value: null,
    addEventListener(type, fn) {
      if (!rxListeners.has(type)) rxListeners.set(type, new Set());
      rxListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      rxListeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return rxListeners.get(type)?.size ?? 0;
    },
    async startNotifications() {
      if (options.failStartNotifications) {
        throw new Error('startNotifications failed');
      }
    },
    emitNotify(bytes) {
      rx.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      for (const fn of Array.from(rxListeners.get('characteristicvaluechanged') ?? [])) {
        fn({ target: rx });
      }
    },
  };

  const tx = {
    uuid: NUS_TX_CHAR_UUID,
    writeValueWithoutResponse(buf) {
      return recordWrite(writesWithoutResponse, buf, rx);
    },
    writeValueWithResponse(buf) {
      return recordWrite(writesWithResponse, buf, rx);
    },
  };

  const service = {
    async getCharacteristic(uuid) {
      if (uuid === NUS_TX_CHAR_UUID) return tx;
      if (uuid === NUS_RX_CHAR_UUID) return rx;
      throw new Error(`Unknown characteristic ${uuid}`);
    },
  };

  const gatt = {
    get connected() {
      return connected;
    },
    async connect() {
      connected = true;
      return {
        async getPrimaryService(uuid) {
          assert.equal(uuid, NUS_SERVICE_UUID);
          return service;
        },
      };
    },
    disconnect() {
      connected = false;
    },
  };

  return {
    name,
    gatt,
    rx,
    writesWithoutResponse,
    writesWithResponse,
    addEventListener(type, fn) {
      if (!deviceListeners.has(type)) deviceListeners.set(type, new Set());
      deviceListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      deviceListeners.get(type)?.delete(fn);
    },
    listenerCount(type) {
      return deviceListeners.get(type)?.size ?? 0;
    },
  };
}

test('constructor validates writeMode and runtime checks reject invalid ArmSide / missing Web Bluetooth', async () => {
  assert.doesNotThrow(() => new EvenG1Client());
  assert.doesNotThrow(() => new EvenG1Client({ writeMode: 'withoutResponse' }));
  assert.doesNotThrow(() => new EvenG1Client({ writeMode: 'withResponse' }));
  assert.throws(() => new EvenG1Client({ writeMode: 'invalid' }), RangeError);

  setMockBluetooth(undefined);
  try {
    const client = new EvenG1Client();
    await assert.rejects(() => client.pairArm('__proto__'), RangeError);
    await assert.rejects(() => client.requestBattery('constructor'), RangeError);
    await assert.rejects(() => client.pairArm('left'), /Web Bluetooth is not supported/);
    assert.deepEqual(await client.reconnect(), { left: false, right: false, status: 'disconnected' });
  } finally {
    restoreNavigator();
  }
});

test('attachDevice cleans up listeners and disconnects GATT when startNotifications rejects', async () => {
  const failingDev = createMockDevice('Even G1_01_L_AAAA', { failStartNotifications: true });
  setMockBluetooth({
    async requestDevice() {
      return failingDev;
    },
  });

  const client = new EvenG1Client();
  try {
    await assert.rejects(() => client.pairArm('left'), /startNotifications failed/);
    assert.equal(failingDev.rx.listenerCount('characteristicvaluechanged'), 0);
    assert.equal(failingDev.listenerCount('gattserverdisconnected'), 0);
    assert.equal(failingDev.gatt.connected, false);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('client isolates throwing listeners, clones raw payloads, serializes writes, and verifies ACK opcodes', async () => {
  const ackLog = [];
  const leftDev = createMockDevice('Even G1_42_L_1A2B', {
    async onWrite(pkt, rx) {
      if (pkt[0] === OPCODE.SEND_TEXT) {
        rx.emitNotify(new Uint8Array([OPCODE.BATTERY, OPCODE.ACK_SUCCESS]));
        ackLog.push('wrong-opcode-ignored');
        setTimeout(() => {
          ackLog.push('matching-opcode-acked');
          rx.emitNotify(new Uint8Array([OPCODE.SEND_TEXT, OPCODE.ACK_SUCCESS]));
        }, 15);
      }
    },
  });
  const rightDev = createMockDevice('Even G1_42_R_1A2B');

  let picks = 0;
  setMockBluetooth({
    async requestDevice() {
      picks += 1;
      return picks === 1 ? leftDev : rightDev;
    },
  });

  const client = new EvenG1Client();
  try {
    await client.pairArm('left');
    await client.pairArm('right');
    assert.deepEqual(client.connectionState, { left: true, right: true, status: 'connected' });

    const taps = [];
    client.on('raw', ({ payload }) => {
      payload[0] = 0x00;
      payload[1] = 0x00;
    });
    client.on('tap', () => {
      throw new Error('intentional listener error');
    });
    client.on('tap', (ev) => taps.push(ev));

    const origError = console.error;
    console.error = () => {};
    try {
      leftDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x01]));
    } finally {
      console.error = origError;
    }
    assert.deepEqual(taps, [{ side: 'left', count: 1 }]);

    await Promise.all([
      client.showStaticText('Hello world'),
      client.setBrightness(20),
      client.clearScreen(),
      client.setSilentMode(true),
      client.requestBattery('right'),
    ]);

    assert.deepEqual(ackLog, ['wrong-opcode-ignored', 'matching-opcode-acked']);
    assert.ok(leftDev.writesWithoutResponse.some((w) => w[0] === OPCODE.SEND_TEXT));
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.BRIGHTNESS && w[1] === 20));
    assert.equal(leftDev.writesWithResponse.length, 0);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('writeMode withResponse routes all writes through writeValueWithResponse', async () => {
  const rightDev = createMockDevice('Even G1_42_R_9999');
  setMockBluetooth({
    async requestDevice() {
      return rightDev;
    },
  });

  const client = new EvenG1Client({ writeMode: 'withResponse' });
  try {
    await client.pairArm('right');
    await client.showStaticText('Acked write test');
    await client.setBrightness(15);

    assert.equal(rightDev.writesWithoutResponse.length, 0);
    assert.ok(rightDev.writesWithResponse.some((w) => w[0] === OPCODE.SEND_TEXT));
    assert.ok(rightDev.writesWithResponse.some((w) => w[0] === OPCODE.BRIGHTNESS && w[1] === 15));
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('switching display modes, clearScreen, and disconnect automatically clean up prior pagers and scrollers', async () => {
  const rightDev = createMockDevice('Even G1_42_R_7777');
  setMockBluetooth({
    async requestDevice() {
      return rightDev;
    },
  });

  const client = new EvenG1Client();
  try {
    await client.pairArm('right');

    // 1. Pager A should be unbound automatically when showStaticText() runs
    const pagerA = await client.showPaginatedText('Line 1\nLine 2\nLine 3\nLine 4\nLine 5\nLine 6', {
      linesPerPage: 3,
      bindTouchNavigation: true,
    });
    assert.equal(pagerA.totalPages, 2);

    await client.showStaticText('Notice overrides pager');
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x01]));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pagerA.currentPage, 1);

    // 2. Pager B should be unbound automatically when clearScreen() runs
    const pagerB = await client.showPaginatedText('Page 1\nPage 2', {
      linesPerPage: 1,
      bindTouchNavigation: true,
    });
    await client.clearScreen();
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x01]));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pagerB.currentPage, 1);

    // 3. Scroller timer should stop automatically when another display mode or disconnect() runs
    await client.showScrollingText('L1\nL2\nL3\nL4', {
      linesPerPage: 1,
      lineIntervalMs: 100,
      loop: true,
    });
    const writesBefore = rightDev.writesWithoutResponse.length;
    await client.showStaticText('Stops scroller');
    const writesAfterStatic = rightDev.writesWithoutResponse.length;
    assert.equal(writesAfterStatic, writesBefore + 1);

    await new Promise((r) => setTimeout(r, 250));
    assert.equal(rightDev.writesWithoutResponse.length, writesAfterStatic);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});
