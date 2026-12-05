import test from 'node:test';
import assert from 'node:assert/strict';
import { EvenG1Client } from '../dist/index.js';
import {
  HARDWARE_SETTING_SUB,
  NUS_RX_CHAR_UUID,
  NUS_SERVICE_UUID,
  NUS_TX_CHAR_UUID,
  OPCODE,
  SCREEN_MODE_BYTE,
  TELEPROMPTER_MODE_BYTE,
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
    assert.deepEqual(leftDev.writesWithoutResponse[0], new Uint8Array([OPCODE.INIT, 0x01]));
    assert.deepEqual(rightDev.writesWithoutResponse[0], new Uint8Array([OPCODE.INIT, 0x01]));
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
    assert.deepEqual(rightDev.writesWithResponse[0], new Uint8Array([OPCODE.INIT, 0x01]));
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

test('showScrollingText renders a fixed header line above the sliding window', async () => {
  const rightDev = createMockDevice('Even G1_42_R_1');
  setMockBluetooth({
    async requestDevice() {
      return rightDev;
    },
  });

  const client = new EvenG1Client();
  try {
    await client.pairArm('right');
    const baseline = rightDev.writesWithoutResponse.length;
    const scroller = await client.showScrollingText('L1\nL2\nL3\nL4\nL5', {
      linesPerPage: 3,
      lineIntervalMs: 100,
      headerLine: 'TIME',
    });

    const textPackets = () =>
      rightDev.writesWithoutResponse
        .slice(baseline)
        .filter((w) => w[0] === OPCODE.SEND_TEXT)
        .map((w) => new TextDecoder().decode(w.slice(9)));

    const first = textPackets();
    assert.equal(first[0], 'TIME\nL1\nL2');

    await new Promise((r) => setTimeout(r, 350));
    const packets = textPackets();
    assert.ok(packets.length >= 3, `expected several scrolled pages, got ${packets.length}`);
    const joined = packets.join('|');
    assert.ok(joined.includes('TIME\nL2\nL3'));
    assert.ok(joined.includes('TIME\nL3\nL4'));
    for (const packet of packets) {
      assert.ok(packet.startsWith('TIME\n'), `header must stay fixed, got ${packet}`);
    }

    await scroller.stop(true);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('showScrollingText re-renders dynamic headers even without scrolling content', async () => {
  const rightDev = createMockDevice('Even G1_42_R_2');
  setMockBluetooth({
    async requestDevice() {
      return rightDev;
    },
  });

  const client = new EvenG1Client();
  try {
    await client.pairArm('right');
    const baseline = rightDev.writesWithoutResponse.length;
    let tick = 0;
    const header = () => `T${(tick += 1)}`;
    header.tickMs = 100;
    const scroller = await client.showScrollingText('S1\nS2', {
      linesPerPage: 5,
      lineIntervalMs: 10000,
      headerLine: header,
    });

    await new Promise((r) => setTimeout(r, 350));
    const packets = rightDev.writesWithoutResponse
      .slice(baseline)
      .filter((w) => w[0] === OPCODE.SEND_TEXT)
      .map((w) => new TextDecoder().decode(w.slice(9)));
    assert.ok(packets.length >= 3, `expected repeated header re-renders, got ${packets.length}`);
    const values = new Set(packets);
    assert.ok(values.size >= 3, 'expected the dynamic header value to change between renders');
    for (const packet of packets) {
      assert.ok(packet.endsWith('\nS1\nS2'), `body must stay static, got ${packet}`);
    }

    await scroller.stop(true);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('connectTimeoutMs validation and timeout rejects hanging gatt.connect cleanly', async () => {
  assert.throws(() => new EvenG1Client({ connectTimeoutMs: 0 }), RangeError);
  assert.throws(() => new EvenG1Client({ connectTimeoutMs: -10 }), RangeError);
  assert.throws(() => new EvenG1Client({ connectTimeoutMs: Number.NaN }), RangeError);

  const hangingDev = createMockDevice('Even G1_42_L_HANG');
  let disconnectCalled = false;
  const origDisconnect = hangingDev.gatt.disconnect.bind(hangingDev.gatt);
  hangingDev.gatt.disconnect = () => {
    disconnectCalled = true;
    origDisconnect();
  };
  hangingDev.gatt.connect = () => new Promise(() => {});

  setMockBluetooth({
    async requestDevice() {
      return hangingDev;
    },
  });

  const client = new EvenG1Client({ connectTimeoutMs: 50 });
  try {
    await assert.rejects(
      () => client.pairArm('left'),
      /Timed out during gatt\.connect for "Even G1_42_L_HANG" after 50ms/,
    );
    assert.equal(disconnectCalled, true);
    assert.deepEqual(client.connectionState, { left: false, right: false, status: 'disconnected' });
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('attachDevice retries once on transient non-timeout GATT connect failure', async () => {
  const dev = createMockDevice('Even G1_42_L_RETRY');
  const origConnect = dev.gatt.connect.bind(dev.gatt);
  let attempts = 0;
  dev.gatt.connect = async () => {
    attempts += 1;
    if (attempts === 1) {
      throw new Error('GATT Server is disconnected. Cannot retrieve services.');
    }
    return origConnect();
  };

  setMockBluetooth({
    async requestDevice() {
      return dev;
    },
  });

  const client = new EvenG1Client({ connectTimeoutMs: 500 });
  try {
    const side = await client.pairArm('left');
    assert.equal(side, 'left');
    assert.equal(attempts, 2);
    assert.deepEqual(client.connectionState, { left: true, right: false, status: 'partial' });
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('reconnect watches advertisements before calling gatt.connect', async () => {
  const dev = createMockDevice('Even G1_42_R_ADV');
  const origConnect = dev.gatt.connect.bind(dev.gatt);
  let advObserved = false;
  let connectBeforeAdv = false;
  const advListeners = new Set();

  dev.gatt.connect = async () => {
    if (!advObserved) {
      connectBeforeAdv = true;
      throw new Error('Bluetooth Device is no longer in range.');
    }
    return origConnect();
  };

  const origAdd = dev.addEventListener.bind(dev);
  const origRemove = dev.removeEventListener.bind(dev);
  dev.addEventListener = (type, fn, opts) => {
    if (type === 'advertisementreceived') {
      advListeners.add({ fn, once: Boolean(opts?.once) });
      return;
    }
    origAdd(type, fn);
  };
  dev.removeEventListener = (type, fn) => {
    if (type === 'advertisementreceived') {
      for (const entry of advListeners) {
        if (entry.fn === fn) advListeners.delete(entry);
      }
      return;
    }
    origRemove(type, fn);
  };
  dev.watchAdvertisements = async () => {
    setTimeout(() => {
      advObserved = true;
      for (const entry of Array.from(advListeners)) {
        if (entry.once) advListeners.delete(entry);
        entry.fn({});
      }
    }, 15);
  };

  setMockBluetooth({
    async getDevices() {
      return [dev];
    },
  });

  const client = new EvenG1Client({ connectTimeoutMs: 500 });
  try {
    const state = await client.reconnect();
    assert.equal(connectBeforeAdv, false);
    assert.deepEqual(state, { left: false, right: true, status: 'partial' });
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('reconnect attaches immediately when gatt.connected is already true', async () => {
  const dev = createMockDevice('Even G1_5_L_ALREADY');
  await dev.gatt.connect();
  let watchCalled = false;
  dev.watchAdvertisements = async () => {
    watchCalled = true;
  };

  setMockBluetooth({
    async getDevices() {
      return [dev];
    },
  });

  const client = new EvenG1Client({ connectTimeoutMs: 500 });
  try {
    const state = await client.reconnect();
    assert.equal(watchCalled, false);
    assert.deepEqual(state, { left: true, right: false, status: 'partial' });
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('reconnect attaches both arms in parallel and falls back when watchAdvertisements is unavailable', async () => {
  const leftDev = createMockDevice('Even G1_5_L_PAR');
  const rightDev = createMockDevice('Even G1_5_R_PAR');

  setMockBluetooth({
    async getDevices() {
      return [rightDev, leftDev];
    },
  });

  const client = new EvenG1Client({ connectTimeoutMs: 500 });
  try {
    const state = await client.reconnect();
    assert.deepEqual(state, { left: true, right: true, status: 'connected' });
    assert.deepEqual(leftDev.writesWithoutResponse[0], new Uint8Array([OPCODE.INIT, 0x01]));
    assert.deepEqual(rightDev.writesWithoutResponse[0], new Uint8Array([OPCODE.INIT, 0x01]));
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

function createConnectedPair() {
  const autoAck = async (pkt, rx) => {
    const op = pkt[0];
    if (op === OPCODE.BMP_END || op === OPCODE.MIC_CONTROL || op === OPCODE.SEND_TEXT || op === OPCODE.NOTIFICATION || op === OPCODE.WHITELIST) {
      queueMicrotask(() => rx.emitNotify(new Uint8Array([op, OPCODE.ACK_SUCCESS])));
    } else if (op === OPCODE.BMP_CRC) {
      queueMicrotask(() => rx.emitNotify(new Uint8Array([op, 0x00, 0x00, 0x00, 0x00, OPCODE.ACK_SUCCESS])));
    }
  };
  const leftDev = createMockDevice('Even G1_42_L_PAIR', { onWrite: autoAck });
  const rightDev = createMockDevice('Even G1_42_R_PAIR', { onWrite: autoAck });
  let picks = 0;
  setMockBluetooth({
    async requestDevice() {
      picks += 1;
      return picks === 1 ? leftDev : rightDev;
    },
  });
  return { leftDev, rightDev };
}

async function pairBothArms(client, leftDev, rightDev) {
  await client.pairArm('left');
  await client.pairArm('right');
  assert.equal(client.connectionState.status, 'connected');
  assert.ok(leftDev.gatt.connected && rightDev.gatt.connected);
}

test('showBitmap streams 0x15 chunks, 0x20 end, and 0x16 CRC to both arms with progress', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();
  const progressEvents = [];

  try {
    await pairBothArms(client, leftDev, rightDev);
    const rgba = new Uint8ClampedArray(576 * 136 * 4);
    await client.showBitmap(
      { data: rgba, width: 576, height: 136 },
      { packetDelayMs: 0, onProgress: (p) => progressEvents.push(p) },
    );

    const leftOpcodes = leftDev.writesWithoutResponse.map((w) => w[0]);
    const rightOpcodes = rightDev.writesWithoutResponse.map((w) => w[0]);
    assert.equal(leftOpcodes.filter((op) => op === OPCODE.BMP_DATA).length, 51);
    assert.equal(rightOpcodes.filter((op) => op === OPCODE.BMP_DATA).length, 51);
    assert.equal(leftOpcodes.includes(OPCODE.BMP_END), true);
    assert.equal(leftOpcodes.includes(OPCODE.BMP_CRC), true);
    assert.equal(rightOpcodes.includes(OPCODE.BMP_END), true);
    assert.equal(rightOpcodes.includes(OPCODE.BMP_CRC), true);
    assert.equal(progressEvents.length, 102);
    assert.equal(progressEvents[50].side, 'left');
    assert.equal(progressEvents[50].percent, 100);
    assert.equal(progressEvents[101].side, 'right');
    assert.equal(progressEvents[101].percent, 100);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('showBitmap concurrent flag streams to both arms in parallel', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();
  const progressEvents = [];

  try {
    await pairBothArms(client, leftDev, rightDev);
    const rgba = new Uint8ClampedArray(576 * 136 * 4);
    await client.showBitmap(
      { data: rgba, width: 576, height: 136 },
      { packetDelayMs: 0, concurrent: true, onProgress: (p) => progressEvents.push(p) },
    );

    const leftOps = leftDev.writesWithoutResponse.map((w) => w[0]);
    const rightOps = rightDev.writesWithoutResponse.map((w) => w[0]);
    assert.equal(leftOps.filter((op) => op === OPCODE.BMP_DATA).length, 51);
    assert.equal(rightOps.filter((op) => op === OPCODE.BMP_DATA).length, 51);
    assert.equal(leftOps.includes(OPCODE.BMP_END), true);
    assert.equal(leftOps.includes(OPCODE.BMP_CRC), true);
    assert.equal(rightOps.includes(OPCODE.BMP_END), true);
    assert.equal(rightOps.includes(OPCODE.BMP_CRC), true);
    assert.equal(progressEvents.length, 102);

    // Both arms must have been in flight at the same time: the right arm's
    // first write lands before the left arm's last one.
    const sides = progressEvents.map((e) => e.side);
    const rightFirstIdx = sides.indexOf('right');
    const leftLastIdx = sides.lastIndexOf('left');
    assert.ok(
      rightFirstIdx !== -1 && rightFirstIdx < leftLastIdx,
      'expected interleaved progress across arms',
    );

    // Each arm's own stream must stay strictly ordered despite interleaving.
    for (const side of ['left', 'right']) {
      const seq = progressEvents.filter((e) => e.side === side).map((e) => e.sentPackets);
      assert.deepEqual(seq, Array.from({ length: 51 }, (_, i) => i + 1));
    }
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('startBitmapAnimation advances frames, supports pause/resume, stepping, and stop', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();
  const frameEvents = [];

  try {
    await pairBothArms(client, leftDev, rightDev);
    const makeFrame = (v) => {
      const rgba = new Uint8ClampedArray(576 * 136 * 4);
      for (let i = 0; i < rgba.length; i += 4) rgba[i] = v;
      return { image: { data: rgba, width: 576, height: 136 }, label: `F${v}` };
    };

    const anim = await client.startBitmapAnimation(
      [makeFrame(10), makeFrame(60), makeFrame(120)],
      { frameDurationMs: 80, packetDelayMs: 0, onFrame: (info) => frameEvents.push(info) },
    );
    assert.equal(anim.frameCount, 3);
    assert.equal(anim.currentIndex, 0);
    assert.equal(anim.isPlaying, true);
    assert.equal(frameEvents[0].label, 'F10');

    await new Promise((r) => setTimeout(r, 400));
    assert.ok(anim.currentIndex >= 1, `expected playback to advance, got ${anim.currentIndex}`);

    anim.pause();
    assert.equal(anim.isPaused, true);
    const writesAtPause = leftDev.writesWithoutResponse.length;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(leftDev.writesWithoutResponse.length, writesAtPause, 'paused animation must not stream');

    await anim.prev();
    assert.ok(anim.currentIndex >= 0);
    assert.equal(anim.isPlaying, false);

    anim.resume();
    assert.equal(anim.isPlaying, true);
    await new Promise((r) => setTimeout(r, 250));
    assert.ok(leftDev.writesWithoutResponse.length > writesAtPause, 'resumed animation streams again');

    await anim.stop(true);
    assert.equal(anim.isPlaying, false);
    const clearWrites = leftDev.writesWithoutResponse.filter((w) => w[0] === OPCODE.CLEAR_EXIT).length;
    assert.ok(clearWrites >= 1, 'expected clear screen on stop(true)');
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('startBitmapAnimation loops, jumps via goTo, and supports live setFrames', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();

  try {
    await pairBothArms(client, leftDev, rightDev);
    const makeFrame = (v) => {
      const rgba = new Uint8ClampedArray(576 * 136 * 4);
      for (let i = 0; i < rgba.length; i += 4) rgba[i] = v;
      return { image: { data: rgba, width: 576, height: 136 }, label: `F${v}` };
    };

    const anim = await client.startBitmapAnimation(
      [makeFrame(10), makeFrame(60)],
      { frameDurationMs: 60, packetDelayMs: 0, loop: true },
    );

    await new Promise((r) => setTimeout(r, 450));
    const endWrites = leftDev.writesWithoutResponse.filter((w) => w[0] === OPCODE.BMP_END).length;
    assert.ok(endWrites >= 4, `expected looping frame stream, got ${endWrites} frames`);

    await anim.goTo(0);
    assert.equal(anim.currentIndex, 0);

    await anim.setFrames([makeFrame(200), makeFrame(210), makeFrame(220)]);
    assert.equal(anim.frameCount, 3);
    assert.ok(anim.currentIndex <= 2);
    anim.pause();
    const before = anim.currentIndex;
    await anim.next();
    assert.equal(anim.currentIndex, (before + 1) % 3);

    await anim.stop(true);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('notifications, quick notes, geometry two-step commit, dashboard, settings, navigation, and raw command', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();

  try {
    await pairBothArms(client, leftDev, rightDev);

    await client.sendNotification({ title: 'Ping', message: 'Check G1' });
    await client.setNotificationWhitelist([{ id: 'com.test', name: 'Test' }]);
    await client.setQuickNote(1, 'Todo', 'Call Alex');
    await client.deleteQuickNote(1);
    await client.setDisplayPosition(6, 4, { commitDelayMs: 5 });
    await client.setDashboardVisible(true, 3);
    await client.syncDashboard({ temperature: 21, timeFormat: '24h' });
    await client.setHeadUpAngle(30);
    await client.setHeadUpMode('none');
    await client.setDoubleTapAction('transcribe');
    await client.setWearDetection(false);
    await client.sendRawCommand(new Uint8Array([0x39, 0x04, 0x00, 0x00]), { target: 'right' });

    const leftWrites = leftDev.writesWithoutResponse;
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.NOTIFICATION));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.WHITELIST));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.QUICK_NOTE && w[9] === 1));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.DASHBOARD_SYNC && w.length === 22));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.HEADUP_ANGLE && w[1] === 30));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.HEADUP_MODE && w[5] === 0x02));
    assert.ok(leftWrites.some((w) => w[0] === OPCODE.WEAR_DETECTION && w[1] === 0));

    // Verify two-step preview=1 then preview=0 for setDisplayPosition
    const geomWrites = leftWrites.filter((w) => w[0] === OPCODE.SETTINGS && w[1] === 0x08);
    assert.equal(geomWrites.length, 2);
    assert.equal(geomWrites[0][5], 0x01);
    assert.equal(geomWrites[1][5], 0x00);

    // Navigation lifecycle + cleanup via stop / clearScreen
    const nav = await client.startNavigation(
      { direction: 'left', roadName: 'King St', turnDistance: '80m' },
      { bootstrapMaps: false, syncIntervalMs: 0 },
    );
    assert.equal(nav.isActive, true);
    await nav.update({ direction: 'straight', roadName: 'Queen St', turnDistance: '10m' });
    await nav.arrive('Reached Queen St');
    assert.equal(nav.isActive, false);

    const nav2 = await client.startNavigation(
      { direction: 'right', roadName: '1st Ave' },
      { bootstrapMaps: true, packetDelayMs: 0, syncIntervalMs: 0 },
    );
    assert.equal(nav2.isActive, true);
    await client.clearScreen();
    assert.equal(nav2.isActive, false);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('startMicrophone observer delivers 0xF1 LC3 chunks, isolates errors, and cleans up on stop/disconnect', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();

  try {
    await pairBothArms(client, leftDev, rightDev);

    const receivedPrimary = [];
    const receivedSecondary = [];
    const clientEvents = [];
    const stateChanges = [];
    const errors = [];

    client.on('audioData', (chunk) => clientEvents.push(chunk));

    const mic = await client.startMicrophone({
      onData: (chunk) => {
        receivedPrimary.push(chunk);
        throw new Error('observer boom');
      },
      onStateChange: (active) => stateChanges.push(active),
      onError: (err) => errors.push(err.message),
    });

    assert.equal(mic.isActive, true);
    assert.equal(mic.side, 'right');
    assert.deepEqual(stateChanges, [true]);
    assert.ok(
      rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.MIC_CONTROL && w[1] === 0x01),
    );

    const unsubSecondary = mic.subscribe((chunk) => receivedSecondary.push(chunk));

    // Simulate two inbound 0xF1 LC3 frames from right arm
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.MIC_AUDIO, 0x01, 0xde, 0xad, 0xbe, 0xef]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.MIC_AUDIO, 0x02, 0xca, 0xfe]));

    assert.equal(mic.packetCount, 2);
    assert.equal(mic.bytesReceived, 6);
    assert.equal(receivedPrimary.length, 2);
    assert.equal(receivedSecondary.length, 2);
    assert.equal(clientEvents.length, 2);
    assert.deepEqual(receivedSecondary[0].data, new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
    assert.deepEqual(errors, ['observer boom', 'observer boom']);

    unsubSecondary();
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.MIC_AUDIO, 0x03, 0x99]));
    assert.equal(receivedSecondary.length, 2);
    assert.equal(mic.packetCount, 3);

    await mic.stop();
    assert.equal(mic.isActive, false);
    assert.deepEqual(stateChanges, [true, false]);
    assert.ok(
      rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.MIC_CONTROL && w[1] === 0x00),
    );

    // Second mic session should automatically notify onStateChange(false) when disconnect() is called
    const secondStates = [];
    const mic2 = await client.startMicrophone({
      onData: () => {},
      onStateChange: (active) => secondStates.push(active),
    });
    assert.equal(mic2.isActive, true);
    client.disconnect();
    assert.equal(mic2.isActive, false);
    assert.deepEqual(secondStates, [true, false]);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('requestSilentMode queries 0x2B and emits silentMode event on response', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();
  const silentEvents = [];

  try {
    await pairBothArms(client, leftDev, rightDev);
    client.on('silentMode', (ev) => silentEvents.push(ev));

    await client.requestSilentMode('right');
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.SILENT_MODE_QUERY));

    rightDev.rx.emitNotify(new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x0c]));
    leftDev.rx.emitNotify(new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x0a]));

    assert.deepEqual(silentEvents, [
      { side: 'right', enabled: true },
      { side: 'left', enabled: false },
    ]);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('autoSyncTime sends 0x06 time sync on connect/reconnect by default and syncTime pushes to both arms', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client();

  try {
    await pairBothArms(client, leftDev, rightDev);
    assert.equal(leftDev.writesWithoutResponse[0][0], OPCODE.INIT);
    assert.equal(leftDev.writesWithoutResponse[1][0], OPCODE.DASHBOARD_SYNC);
    assert.equal(leftDev.writesWithoutResponse[1].length, 22);
    assert.equal(rightDev.writesWithoutResponse[0][0], OPCODE.INIT);
    assert.equal(rightDev.writesWithoutResponse[1][0], OPCODE.DASHBOARD_SYNC);

    const beforeLeft = leftDev.writesWithoutResponse.length;
    await client.syncTime(new Date('2026-12-04T15:30:00Z'));
    assert.equal(leftDev.writesWithoutResponse.length, beforeLeft + 1);
    assert.equal(leftDev.writesWithoutResponse[beforeLeft][0], OPCODE.DASHBOARD_SYNC);
    assert.equal(leftDev.writesWithoutResponse[beforeLeft].length, 22);
  } finally {
    client.disconnect();
    restoreNavigator();
  }

  // Opt-out via autoSyncTime: false
  const devNoSync = createMockDevice('Even G1_5_L_NOSYNC');
  setMockBluetooth({
    async requestDevice() {
      return devNoSync;
    },
  });
  const manualClient = new EvenG1Client({ autoSyncTime: false });
  try {
    await manualClient.pairArm('left');
    assert.equal(devNoSync.writesWithoutResponse.length, 1);
    assert.equal(devNoSync.writesWithoutResponse[0][0], OPCODE.INIT);
  } finally {
    manualClient.disconnect();
    restoreNavigator();
  }
});

test('startLiveText 0x52/0x53, widgets 0x06, timer 0x07, dwell 0x4F, settings 0x26, and unpair 0x47', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client({ autoSyncTime: false });

  try {
    await pairBothArms(client, leftDev, rightDev);

    const live = await client.startLiveText('Initial', { keepaliveIntervalMs: 60, initDelayMs: 0 });
    assert.equal(live.isActive, true);
    assert.equal(live.text, 'Initial');
    await live.append(' words');
    assert.equal(live.text, 'Initial words');
    await live.update('Updated caption');
    assert.equal(live.text, 'Updated caption');
    await new Promise((r) => setTimeout(r, 85));
    await live.stop(true);
    assert.equal(live.isActive, false);

    // Clear (0x18) runs before right-arm-only dashboard probe (0x50), then 0x52 init, then text (seq=1, flags=0x00)
    const rightOps = rightDev.writesWithoutResponse.map((w) => w[0]);
    const clearIdx = rightOps.indexOf(OPCODE.CLEAR_EXIT);
    const probeIdx = rightOps.indexOf(OPCODE.DASHBOARD_STATE);
    const liveInitIdx = rightDev.writesWithoutResponse.findIndex((w) => w[0] === OPCODE.LIVE_TEXT && w[4] === 0x01);
    const firstTextIdx = rightDev.writesWithoutResponse.findIndex((w) => w[0] === OPCODE.LIVE_TEXT && w[4] === 0x02);
    assert.ok(clearIdx >= 0 && clearIdx < probeIdx, 'expected 0x18 clear before 0x50 probe');
    assert.ok(probeIdx < liveInitIdx, 'expected right-arm 0x50 probe before 0x52 init');
    assert.ok(!leftDev.writesWithoutResponse.some((w) => w[0] === OPCODE.DASHBOARD_STATE), '0x50 probe is right-arm only');
    assert.equal(rightDev.writesWithoutResponse[firstTextIdx][3], 1, 'first 0x52 fragment seq must start at 1');
    assert.equal(rightDev.writesWithoutResponse[firstTextIdx][9], 0x00, 'fragment 1 flags must be 0x00');
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.LIVE_TEXT_KEEPALIVE));
    assert.ok(rightDev.writesWithoutResponse.filter((w) => w[0] === OPCODE.CLEAR_EXIT).length >= 2);

    await client.setDashboardSchedule([{ title: 'Standup', time: '09:30', location: 'Zoom' }]);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.DASHBOARD_SYNC && w[4] === 0x03));

    await client.setDashboardStocks([{ code: 'NVDA', company: 'NVIDIA', price: '140', change: '+2', rate: '+1%' }]);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.DASHBOARD_SYNC && w[4] === 0x04));

    await client.setDashboardLayout(1, 2);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.DASHBOARD_SYNC && w[4] === 0x06));

    await client.setHardwareCountdown(45, true);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.COUNTDOWN_TIMER && w[1] === 45 && w[5] === 1));

    await client.setNotificationAutoDisplay(1, 10);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.NOTIFICATION_AUTO_DISPLAY && w[1] === 1 && w[2] === 10));

    await client.setLongPressEnabled(false);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.SETTINGS && w[4] === 0x07 && w[5] === 0x00));

    await client.setHeadUpMicDisabled(true);
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.SETTINGS && w[4] === 0x08 && w[5] === 0x01));

    await client.unpair('right');
    assert.ok(rightDev.writesWithoutResponse.some((w) => w[0] === OPCODE.UNPAIR));
    assert.deepEqual(client.connectionState, { left: true, right: false, status: 'partial' });

    await client.unpair('both');
    assert.ok(leftDev.writesWithoutResponse.some((w) => w[0] === OPCODE.UNPAIR));
    assert.deepEqual(client.connectionState, { left: false, right: false, status: 'disconnected' });
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('syncState, readback queries, and inbound 0xF5/0x21 notifications emit typed client events', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client({ autoSyncTime: false });

  try {
    await pairBothArms(client, leftDev, rightDev);

    const events = {
      brightness: [],
      battery: [],
      deviceInfo: [],
      silentMode: [],
      displayPosition: [],
      systemStatus: [],
      serialNumber: [],
      hardwareSetting: [],
      readback: [],
      caseState: [],
      caseBattery: [],
      chargingState: [],
      caseChargingState: [],
      doubleTapAction: [],
      quickNotePress: [],
    };
    for (const key of Object.keys(events)) {
      client.on(key, (ev) => events[key].push(ev));
    }

    await client.syncState('right');
    await client.requestSerialNumber('glasses', 'left');
    await client.requestReadback(0x32, 'right');

    const sentOpcodes = rightDev.writesWithoutResponse.map((w) => w[0]);
    for (const expected of [
      OPCODE.BATTERY,
      OPCODE.SILENT_MODE_QUERY,
      OPCODE.BRIGHTNESS_QUERY,
      OPCODE.DISPLAY_POSITION_QUERY,
      OPCODE.SYSTEM_STATUS_QUERY,
      OPCODE.HARDWARE_SETTING_QUERY,
      0x32,
    ]) {
      assert.ok(sentOpcodes.includes(expected), `expected readback 0x${expected.toString(16)}`);
    }
    assert.ok(leftDev.writesWithoutResponse.some((w) => w[0] === OPCODE.GLASSES_SN_QUERY));

    rightDev.rx.emitNotify(new Uint8Array([OPCODE.BRIGHTNESS_QUERY, 0x65, 22, 0x01]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.BATTERY, 0x66, 91, 0, 0, 0, 0, 1, 6, 6, 1, 6, 6, 2, 0]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x0a]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.DISPLAY_POSITION_QUERY, 0xc9, 5, 3]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.SYSTEM_STATUS_QUERY, 0x01, 0x00]));
    leftDev.rx.emitNotify(new Uint8Array([OPCODE.GLASSES_SN_QUERY, 0xc9, ...new TextEncoder().encode('G1_L_001\0')]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.HARDWARE_SETTING_QUERY, HARDWARE_SETTING_SUB.longPressEnabled, 0xc9, 0x01]));
    rightDev.rx.emitNotify(new Uint8Array([0x32, 0x10]));
    leftDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x08]));
    leftDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x0f, 82]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x09, 0x01]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x0e, 0x00]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.TOUCH_EVENT, 0x20]));
    rightDev.rx.emitNotify(new Uint8Array([OPCODE.QUICK_NOTE_RELEASE, 0x0f, 0, 3, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]));

    assert.equal(events.brightness[0].level, 22);
    assert.equal(events.brightness[0].auto, true);
    assert.equal(events.battery[0].percent, 91);
    assert.equal(events.deviceInfo[0].masterFirmware, '1.6.6');
    assert.equal(events.silentMode[0].enabled, false);
    assert.equal(events.displayPosition[0].height, 5);
    assert.equal(events.systemStatus[0].idle, false);
    assert.equal(events.serialNumber[0].serial, 'G1_L_001');
    assert.equal(events.hardwareSetting[0].sub, HARDWARE_SETTING_SUB.longPressEnabled);
    assert.equal(events.readback[0].opcode, 0x32);
    assert.deepEqual(events.caseState[0], { side: 'left', docked: true, lidOpen: true });
    assert.deepEqual(events.caseBattery[0], { side: 'left', percent: 82 });
    assert.deepEqual(events.chargingState[0], { side: 'right', charging: true });
    assert.deepEqual(events.caseChargingState[0], { side: 'right', charging: false });
    assert.deepEqual(events.doubleTapAction[0], { side: 'right' });
    assert.equal(events.quickNotePress[0].variant, 'single');
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('showScrollingText autoAdvance: false supports jumpToLine() and onLineChange progress tracking', async () => {
  const rightDev = createMockDevice('Even G1_42_R_JUMP');
  setMockBluetooth({
    async requestDevice() {
      return rightDev;
    },
  });

  const client = new EvenG1Client({ autoSyncTime: false });
  const changes = [];
  try {
    await client.pairArm('right');
    const scroller = await client.showScrollingText('L1\nL2\nL3\nL4', {
      linesPerPage: 2,
      lineIntervalMs: 100,
      autoAdvance: false,
      onLineChange: (info) => changes.push(info),
    });

    assert.equal(scroller.currentLineIndex, 0);
    assert.equal(scroller.totalLines, 4);
    assert.deepEqual(scroller.lines, ['L1', 'L2', 'L3', 'L4']);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].lineIndex, 0);

    const writesAfterInit = rightDev.writesWithoutResponse.length;
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(rightDev.writesWithoutResponse.length, writesAfterInit, 'autoAdvance: false must not auto-scroll');

    await scroller.jumpToLine(2);
    assert.equal(scroller.currentLineIndex, 2);
    assert.equal(changes[changes.length - 1].lineIndex, 2);
    assert.deepEqual(changes[changes.length - 1].visibleLines, ['L3', 'L4']);

    await scroller.stop(true);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('showScrollingText opens with 0x31 and uses clean 0x51 swaps concurrently on subsequent renders', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client({ autoSyncTime: false });

  try {
    await pairBothArms(client, leftDev, rightDev);
    const base = rightDev.writesWithoutResponse.length;
    const scroller = await client.showScrollingText('A\nB\nC', {
      linesPerPage: 2,
      lineIntervalMs: 100,
    });

    await new Promise((r) => setTimeout(r, 260));
    await scroller.stop(false);

    const screenBytes = rightDev.writesWithoutResponse
      .slice(base)
      .filter((w) => w[0] === OPCODE.SEND_TEXT)
      .map((w) => w[4]);
    assert.ok(screenBytes.length >= 2);
    assert.equal(screenBytes[0], SCREEN_MODE_BYTE.streaming);
    for (let i = 1; i < screenBytes.length; i += 1) {
      assert.equal(screenBytes[i], SCREEN_MODE_BYTE.interactive);
    }
    const leftTextCount = leftDev.writesWithoutResponse.filter((w) => w[0] === OPCODE.SEND_TEXT).length;
    assert.equal(leftTextCount, screenBytes.length);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('startTeleprompter 0x09 sends clear, init, position, updateText, 0x25 sync, and exit cleanly', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client({ autoSyncTime: false });

  try {
    await pairBothArms(client, leftDev, rightDev);
    const tp = await client.startTeleprompter('Opening line', {
      mode: 'ai',
      countdownSeconds: 2,
      progressPercent: 10,
      initDelayMs: 0,
      syncIntervalMs: 40,
    });

    assert.equal(tp.isActive, true);
    assert.equal(tp.text, 'Opening line');

    await tp.setPosition(45, 12);
    await tp.updateText('Next segment', { progressPercent: 75, highlight: true });
    await new Promise((r) => setTimeout(r, 95));
    await tp.stop(true);
    assert.equal(tp.isActive, false);

    const rWrites = rightDev.writesWithoutResponse;
    assert.ok(rWrites.some((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x01 && w[10] === TELEPROMPTER_MODE_BYTE.ai));
    assert.ok(rWrites.some((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x02 && w[5] === 45));
    assert.ok(rWrites.some((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x07 && w[9] === 75));
    assert.ok(rWrites.some((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x05));
    assert.ok(rWrites.some((w) => w[0] === OPCODE.HEARTBEAT && w[4] === 0x04));
    assert.ok(rWrites.filter((w) => w[0] === OPCODE.CLEAR_EXIT).length >= 2);
    assert.ok(leftDev.writesWithoutResponse.some((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x01));
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});

test('startTeleprompter talkDurationMs drives ambient 0% -> 100% progress updates cleanly', async () => {
  const { leftDev, rightDev } = createConnectedPair();
  const client = new EvenG1Client({ autoSyncTime: false });
  const progressEvents = [];

  try {
    await pairBothArms(client, leftDev, rightDev);
    const tp = await client.startTeleprompter('Three-minute thesis script', {
      mode: 'ai',
      talkDurationMs: 200,
      progressIntervalMs: 50,
      initDelayMs: 0,
      syncIntervalMs: 0,
      onProgress: (info) => progressEvents.push(info),
    });

    await new Promise((r) => setTimeout(r, 270));
    assert.ok(progressEvents.length >= 2, `expected multiple progress ticks, got ${progressEvents.length}`);
    assert.equal(progressEvents[progressEvents.length - 1].progressPercent, 100);
    assert.equal(tp.progressPercent, 100);

    await tp.updateText('Closing remarks', { highlight: true });
    const latestUpdate = rightDev.writesWithoutResponse
      .slice()
      .reverse()
      .find((w) => w[0] === OPCODE.TELEPROMPTER && w[4] === 0x07);
    assert.ok(latestUpdate, 'expected 0x07 update packet');
    assert.equal(latestUpdate[9], 100, 'updateText without explicit progressPercent preserves current ambient %');

    await tp.stop(true);
    assert.equal(tp.isActive, false);
  } finally {
    client.disconnect();
    restoreNavigator();
  }
});
