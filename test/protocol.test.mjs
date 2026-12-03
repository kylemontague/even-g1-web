import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OPCODE,
  SCREEN_MODE_BYTE,
  buildBatteryQueryPacket,
  buildBrightnessPacket,
  buildClearPacket,
  buildHeartbeatPacket,
  buildSilentModePacket,
  buildTextPackets,
  decodeInboundPacket,
  detectSideFromName,
  paginateLines,
  wrapLines,
} from '../dist/protocol.js';

test('detectSideFromName infers left, right, or null', () => {
  assert.equal(detectSideFromName('Even G1_42_L_1A2B'), 'left');
  assert.equal(detectSideFromName('Even G1_42_r_1A2B'), 'right');
  assert.equal(detectSideFromName('Even G1_L'), 'left');
  assert.equal(detectSideFromName('Even G1_R'), 'right');
  assert.equal(detectSideFromName('Even G1'), null);
  assert.equal(detectSideFromName(undefined), null);
});

test('wrapLines wraps paragraphs, preserves blank lines, splits oversized words, and bounds charsPerLine', () => {
  assert.deepEqual(wrapLines('hello world\n\nfoo bar baz', 8), [
    'hello',
    'world',
    '',
    'foo bar',
    'baz',
  ]);
  assert.deepEqual(wrapLines('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
  assert.deepEqual(wrapLines('hello world', 0), ['hello world']);
  assert.deepEqual(wrapLines('hello world', -5), ['hello world']);
  assert.deepEqual(wrapLines('hello world', Number.NaN), ['hello world']);
});

test('paginateLines splits lines and prevents infinite loops on invalid linesPerPage', () => {
  assert.deepEqual(paginateLines(['a', 'b', 'c'], 2), ['a\nb', 'c']);
  assert.deepEqual(paginateLines([], 5), ['']);
  assert.deepEqual(paginateLines(['a', 'b'], 0), ['a\nb']);
  assert.deepEqual(paginateLines(['a', 'b'], -2), ['a\nb']);
  assert.deepEqual(paginateLines(['a', 'b'], Number.NaN), ['a\nb']);
});

test('buildTextPackets preserves multi-byte UTF-8 boundaries, clamps pages, and enforces 255-packet limit', () => {
  const emptyPackets = buildTextPackets({
    text: '',
    seq: 7,
    mode: 'static',
    currentPage: 1,
    totalPages: 1,
  });
  assert.equal(emptyPackets.length, 1);
  assert.equal(emptyPackets[0][0], OPCODE.SEND_TEXT);
  assert.equal(emptyPackets[0][1], 7);
  assert.equal(emptyPackets[0][2], 1);
  assert.equal(emptyPackets[0][3], 0);
  assert.equal(emptyPackets[0][4], SCREEN_MODE_BYTE.static);

  const emojiText = 'a' + '😀'.repeat(50) + '日本語テスト';
  const packets = buildTextPackets({
    text: emojiText,
    seq: 257,
    mode: 'interactive',
    currentPage: 0,
    totalPages: 999,
  });
  assert.equal(packets.length, 2);
  assert.equal(packets[0][1], 1);
  assert.equal(packets[0][4], SCREEN_MODE_BYTE.interactive);
  assert.equal(packets[0][7], 1);
  assert.equal(packets[0][8], 255);

  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reconstructed = packets.map((p) => decoder.decode(p.slice(9))).join('');
  assert.equal(reconstructed, emojiText);

  assert.throws(
    () =>
      buildTextPackets({
        text: 'x'.repeat(256 * 180),
        seq: 1,
        mode: 'streaming',
        currentPage: 1,
        totalPages: 1,
      }),
    RangeError,
  );
});

test('packet builders encode expected bytes and validate brightness', () => {
  assert.deepEqual(buildHeartbeatPacket(0x1ab), new Uint8Array([OPCODE.HEARTBEAT, 0x06, 0x00, 0xab, 0x04, 0xab]));
  assert.deepEqual(buildClearPacket(), new Uint8Array([OPCODE.CLEAR_EXIT]));
  assert.deepEqual(buildSilentModePacket(true), new Uint8Array([OPCODE.SILENT_MODE, 0x0c]));
  assert.deepEqual(buildSilentModePacket(false), new Uint8Array([OPCODE.SILENT_MODE, 0x0a]));
  assert.deepEqual(buildBatteryQueryPacket(), new Uint8Array([OPCODE.BATTERY, 0x01]));

  assert.deepEqual(buildBrightnessPacket(-10, false), new Uint8Array([OPCODE.BRIGHTNESS, 0, 0]));
  assert.deepEqual(buildBrightnessPacket(99, true), new Uint8Array([OPCODE.BRIGHTNESS, 42, 1]));
  assert.deepEqual(buildBrightnessPacket(21.6, false), new Uint8Array([OPCODE.BRIGHTNESS, 22, 0]));
  assert.throws(() => buildBrightnessPacket(Number.NaN), RangeError);
  assert.throws(() => buildBrightnessPacket(Number.POSITIVE_INFINITY), RangeError);
});

test('decodeInboundPacket decodes touch, sensor, battery, and ACK packets safely', () => {
  assert.equal(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT])), null);
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT, 0x01])), {
    type: 'tap',
    side: 'left',
    count: 1,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([OPCODE.TOUCH_EVENT, 0x00])), {
    type: 'tap',
    side: 'right',
    count: 2,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([OPCODE.TOUCH_EVENT, 0x04])), {
    type: 'tap',
    side: 'right',
    count: 3,
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT, 0x17])), {
    type: 'longPressStart',
    side: 'left',
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT, 0x18])), {
    type: 'longPressEnd',
    side: 'left',
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([OPCODE.TOUCH_EVENT, 0x02])), {
    type: 'headTilt',
    side: 'right',
    direction: 'up',
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([OPCODE.TOUCH_EVENT, 0x03])), {
    type: 'headTilt',
    side: 'right',
    direction: 'down',
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT, 0x06])), {
    type: 'wearState',
    side: 'left',
    worn: true,
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.TOUCH_EVENT, 0x07])), {
    type: 'wearState',
    side: 'left',
    worn: false,
  });

  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([OPCODE.BATTERY, 0x66, 85])), {
    type: 'battery',
    side: 'right',
    percent: 85,
  });
  assert.equal(decodeInboundPacket('right', new Uint8Array([OPCODE.BATTERY, 0x66, 101])), null);

  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.SEND_TEXT, OPCODE.ACK_SUCCESS])), {
    type: 'ack',
    side: 'left',
    opcode: OPCODE.SEND_TEXT,
    ok: true,
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([OPCODE.SEND_TEXT, 0xca])), {
    type: 'ack',
    side: 'left',
    opcode: OPCODE.SEND_TEXT,
    ok: false,
  });
});
