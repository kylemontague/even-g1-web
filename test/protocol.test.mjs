import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOUBLE_TAP_ACTION_BYTE,
  HEADUP_MODE_BYTE,
  NAVIGATION_DIRECTION_BYTE,
  OPCODE,
  SCREEN_MODE_BYTE,
  buildBatteryQueryPacket,
  buildBmpPackets,
  buildBrightnessPacket,
  buildClearPacket,
  buildDashboardTimeSyncPacket,
  buildDashboardVisibilityPacket,
  buildDisplayPositionPacket,
  buildDoubleTapActionPacket,
  buildHeadUpAnglePacket,
  buildHeadUpModePacket,
  buildHeartbeatPacket,
  buildInitPacket,
  buildMicControlPacket,
  buildNavArrivedPacket,
  buildNavBlankMiniMap,
  buildNavBlankPanoramicMap,
  buildNavExitPacket,
  buildNavInitPacket,
  buildNavMiniMapPackets,
  buildNavPanoramicPackets,
  buildNavSyncPacket,
  buildNavTripStatusPacket,
  buildNotificationPackets,
  buildQuickNoteAddPacket,
  buildQuickNoteDeletePacket,
  buildSilentModePacket,
  buildSilentModeQueryPacket,
  buildTextPackets,
  buildWearDetectionPacket,
  buildWhitelistPackets,
  createCountdownHeader,
  decodeInboundPacket,
  detectSideFromName,
  isEvenG1DeviceName,
  paginateLines,
  parseChannelFromName,
  truncateUtf8,
  wrapLines,
} from '../dist/protocol.js';
import { crc32 } from '../dist/bmp.js';

test('isEvenG1DeviceName and parseChannelFromName recognize G1 advertising names', () => {
  assert.equal(isEvenG1DeviceName('Even G1_5_L_47AF55'), true);
  assert.equal(isEvenG1DeviceName('G1_45_R_92333'), true);
  assert.equal(isEvenG1DeviceName('Even G1'), true);
  assert.equal(isEvenG1DeviceName('Other Device'), false);
  assert.equal(isEvenG1DeviceName(undefined), false);

  assert.equal(parseChannelFromName('Even G1_5_L_47AF55'), '5');
  assert.equal(parseChannelFromName('G1_45_R_92333'), '45');
  assert.equal(parseChannelFromName('Even G1'), null);
  assert.equal(parseChannelFromName('Foo_45_L_92333'), null);
});

test('detectSideFromName infers left, right, or null', () => {
  assert.equal(detectSideFromName('Even G1_42_L_1A2B'), 'left');
  assert.equal(detectSideFromName('Even G1_42_r_1A2B'), 'right');
  assert.equal(detectSideFromName('Even G1_l'), 'left');
  assert.equal(detectSideFromName('Even G1-R'), 'right');
  assert.equal(detectSideFromName('Even G1 Left'), 'left');
  assert.equal(detectSideFromName('Even G1 Right'), 'right');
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
  assert.deepEqual(buildInitPacket(), new Uint8Array([OPCODE.INIT, 0x01]));
  assert.deepEqual(buildHeartbeatPacket(0x1ab), new Uint8Array([OPCODE.HEARTBEAT, 0x06, 0x00, 0xab, 0x04, 0xab]));
  assert.deepEqual(buildClearPacket(), new Uint8Array([OPCODE.CLEAR_EXIT]));
  assert.deepEqual(buildSilentModePacket(true), new Uint8Array([OPCODE.SILENT_MODE, 0x0c]));
  assert.deepEqual(buildSilentModePacket(false), new Uint8Array([OPCODE.SILENT_MODE, 0x0a]));
  assert.deepEqual(buildBatteryQueryPacket(), new Uint8Array([OPCODE.BATTERY, 0x01]));
  assert.deepEqual(buildSilentModeQueryPacket(), new Uint8Array([OPCODE.SILENT_MODE_QUERY]));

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

  assert.deepEqual(
    decodeInboundPacket('right', new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x0c])),
    { type: 'silentMode', side: 'right', enabled: true },
  );
  assert.deepEqual(
    decodeInboundPacket('left', new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x0a])),
    { type: 'silentMode', side: 'left', enabled: false },
  );
  assert.equal(
    decodeInboundPacket('left', new Uint8Array([OPCODE.SILENT_MODE_QUERY, 0x69, 0x99])),
    null,
  );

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

  // Inbound LC3 microphone audio frame (0xF1) returns defensive copy
  const audioFrame = new Uint8Array([OPCODE.MIC_AUDIO, 0x07, 0xaa, 0xbb, 0xcc]);
  const decodedAudio = decodeInboundPacket('right', audioFrame);
  assert.deepEqual(decodedAudio, {
    type: 'audioData',
    side: 'right',
    seq: 0x07,
    data: new Uint8Array([0xaa, 0xbb, 0xcc]),
  });
  audioFrame[2] = 0x00;
  assert.equal(decodedAudio.data[0], 0xaa);

  // 6-byte BMP CRC ACK checks byte[5] === 0xc9
  assert.deepEqual(
    decodeInboundPacket('left', new Uint8Array([OPCODE.BMP_CRC, 0x01, 0x02, 0x03, 0x04, 0xc9])),
    { type: 'ack', side: 'left', opcode: OPCODE.BMP_CRC, ok: true },
  );
});

test('BMP packets include storage address on index 0, 0x20 end marker, and 0x16 CRC32-XZ', () => {
  const bmp = new Uint8Array(9854).fill(0x5a);
  const { dataPackets, endPacket, crcPacket } = buildBmpPackets(bmp);

  assert.equal(dataPackets.length, Math.ceil(9854 / 194));
  assert.deepEqual(dataPackets[0].slice(0, 6), new Uint8Array([0x15, 0x00, 0x00, 0x1c, 0x00, 0x00]));
  assert.equal(dataPackets[0].length, 6 + 194);
  assert.deepEqual(dataPackets[1].slice(0, 2), new Uint8Array([0x15, 0x01]));
  assert.equal(dataPackets[1].length, 2 + 194);
  assert.deepEqual(endPacket, new Uint8Array([0x20, 0x0d, 0x0e]));

  const crcInput = new Uint8Array(4 + bmp.length);
  crcInput.set([0x00, 0x1c, 0x00, 0x00], 0);
  crcInput.set(bmp, 4);
  const expectedCrc = crc32(crcInput);
  assert.equal(crcPacket.length, 5);
  assert.equal(crcPacket[0], OPCODE.BMP_CRC);
  assert.equal(new DataView(crcPacket.buffer).getUint32(1, false), expectedCrc);
});

test('notification, whitelist, and quick note builders chunk UTF-8 and encode slots cleanly', () => {
  const notifyPackets = buildNotificationPackets(
    {
      msgId: 42,
      appIdentifier: 'com.test.app',
      displayName: 'Calendar',
      title: 'Meeting 🚀',
      subtitle: 'Room 4B',
      message: 'x'.repeat(250),
      timestamp: 1_700_000_000_000,
    },
    3,
  );
  assert.ok(notifyPackets.length >= 2);
  for (let i = 0; i < notifyPackets.length; i++) {
    assert.equal(notifyPackets[i][0], OPCODE.NOTIFICATION);
    assert.equal(notifyPackets[i][1], 3);
    assert.equal(notifyPackets[i][2], notifyPackets.length);
    assert.equal(notifyPackets[i][3], i);
  }
  const decodedJson = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      new Uint8Array(notifyPackets.flatMap((p) => Array.from(p.slice(4)))),
    ),
  );
  assert.equal(decodedJson.type, 'Add');
  assert.equal(decodedJson.ncs_notification.title, 'Meeting 🚀');
  assert.equal(decodedJson.ncs_notification.msg_id, 42);

  const wlPackets = buildWhitelistPackets([{ id: 'com.example.chat', name: 'Chat' }]);
  assert.equal(wlPackets[0][0], OPCODE.WHITELIST);
  const wlJson = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      new Uint8Array(wlPackets.flatMap((p) => Array.from(p.slice(3)))),
    ),
  );
  assert.equal(wlJson.app.list[0].id, 'com.example.chat');

  const addNote = buildQuickNoteAddPacket(2, 'Gate', 'B14', 0x55);
  assert.equal(addNote[0], OPCODE.QUICK_NOTE);
  assert.equal(addNote[3], 0x55);
  assert.equal(addNote[9], 2);
  assert.deepEqual(addNote.slice(10, 16), new Uint8Array([0x01, 4, ...new TextEncoder().encode('Gate')]));
  assert.throws(() => buildQuickNoteAddPacket(5, 'bad', 'slot'), RangeError);

  const delNote = buildQuickNoteDeletePacket(4);
  assert.equal(delNote.length, 16);
  assert.equal(delNote[0], OPCODE.QUICK_NOTE);
  assert.equal(delNote[9], 4);
  assert.throws(() => buildQuickNoteDeletePacket(0), RangeError);
});

test('geometry, dashboard, settings, mic, and navigation 0x0A builders match G1 wire format', () => {
  assert.deepEqual(
    buildDisplayPositionPacket(7, 3, true, 0x12),
    new Uint8Array([0x26, 0x08, 0x00, 0x12, 0x02, 0x01, 7, 3]),
  );
  assert.deepEqual(
    buildDisplayPositionPacket(99, 0, false, 1),
    new Uint8Array([0x26, 0x08, 0x00, 0x01, 0x02, 0x00, 8, 1]),
  );

  assert.deepEqual(
    buildDashboardVisibilityPacket(true, 5, 2),
    new Uint8Array([0x26, 0x07, 0x00, 0x02, 0x02, 0x01, 5]),
  );

  const timePacket = buildDashboardTimeSyncPacket(
    { date: new Date('2026-06-01T12:00:00Z'), weatherIcon: 3, temperature: -5, temperatureUnit: 'fahrenheit', timeFormat: '12h' },
    9,
  );
  assert.equal(timePacket.length, 22);
  assert.deepEqual(timePacket.slice(0, 5), new Uint8Array([0x06, 0x16, 0x00, 0x09, 0x01]));
  assert.equal(timePacket[17], 3);
  assert.equal(new DataView(timePacket.buffer).getInt8(18), -5);
  assert.equal(timePacket[19], 1);
  assert.equal(timePacket[20], 1);
  assert.equal(timePacket[21], 0x02);

  assert.deepEqual(buildHeadUpAnglePacket(80), new Uint8Array([0x0b, 60, 0x01]));
  assert.deepEqual(
    buildHeadUpModePacket('none'),
    new Uint8Array([0x08, 0x06, 0x00, 0x00, 0x03, HEADUP_MODE_BYTE.none]),
  );
  assert.deepEqual(
    buildDoubleTapActionPacket('transcribe', 4),
    new Uint8Array([0x26, 0x06, 0x00, 0x04, 0x05, DOUBLE_TAP_ACTION_BYTE.transcribe]),
  );
  assert.deepEqual(buildWearDetectionPacket(false), new Uint8Array([0x27, 0x00]));
  assert.deepEqual(buildMicControlPacket(true), new Uint8Array([0x0e, 0x01]));

  assert.deepEqual(buildNavInitPacket(0x40), new Uint8Array([0x0a, 0x06, 0x00, 0x40, 0x00, 0x01]));
  assert.deepEqual(buildNavSyncPacket(0x41), new Uint8Array([0x0a, 0x06, 0x00, 0x41, 0x04, 0x01]));
  assert.deepEqual(buildNavExitPacket(0x42), new Uint8Array([0x0a, 0x06, 0x00, 0x42, 0x05, 0x01]));

  const arrived = buildNavArrivedPacket(0x43, 'Done');
  assert.deepEqual(arrived, new Uint8Array([0x0a, 10, 0x00, 0x43, 0x06, 0x02, ...truncateUtf8('Done', 63)]));

  const trip = buildNavTripStatusPacket(0x44, {
    direction: 'right',
    timeRemaining: '10m',
    distanceRemaining: '1km',
    roadName: 'Main St',
    turnDistance: '50m',
    speed: '5km/h',
  });
  assert.equal(trip[0], 0x0a);
  assert.equal(trip[1] | (trip[2] << 8), trip.length);
  assert.equal(trip[4], 0x01);
  assert.equal(trip[5], NAVIGATION_DIRECTION_BYTE.right);
  assert.equal(trip[6] | (trip[7] << 8), 244);
  assert.equal(trip[8] | (trip[9] << 8), 68);

  const mini = buildNavBlankMiniMap();
  const miniPkts = buildNavMiniMapPackets(1, mini);
  assert.equal(miniPkts.packets.length, 1);
  assert.equal(miniPkts.packets[0][4], 0x02);

  const pano = buildNavBlankPanoramicMap();
  assert.equal(pano.length, 16592);
  const panoPkts = buildNavPanoramicPackets(1, pano);
  assert.equal(panoPkts.packets.length, 90);
  assert.equal(panoPkts.packets[0][4], 0x03);
});

test('createCountdownHeader renders minutes above the threshold and M:SS below it', () => {
  const minutes = createCountdownHeader({ target: Date.now() + 604000 });
  assert.equal(minutes(), '10min');
  assert.equal(minutes.tickMs, 60000);

  const mid = createCountdownHeader({ target: Date.now() + 184000 });
  assert.equal(mid(), '3min');
  assert.equal(mid.tickMs, 60000);

  const seconds = createCountdownHeader({ target: Date.now() + 179500 });
  assert.equal(seconds(), '2:59');
  assert.equal(seconds.tickMs, 1000);

  const fromDuration = createCountdownHeader({ totalMs: 64500 });
  assert.equal(fromDuration(), '1:04');
  assert.equal(fromDuration.tickMs, 1000);

  const done = createCountdownHeader({ target: Date.now() - 1000, finishedText: 'GO' });
  assert.equal(done(), 'GO');
  assert.equal(done.tickMs, Number.POSITIVE_INFINITY);

  assert.throws(() => createCountdownHeader({}));
  assert.throws(() => createCountdownHeader({ totalMs: 60000, secondsBelowMs: 500 }));
});
