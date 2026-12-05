import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOUBLE_TAP_ACTION_BYTE,
  HARDWARE_SETTING_SUB,
  HEADUP_MODE_BYTE,
  NAVIGATION_DIRECTION_BYTE,
  OPCODE,
  SCREEN_MODE_BYTE,
  TELEPROMPTER_MODE_BYTE,
  buildBatteryQueryPacket,
  buildBmpPackets,
  buildBrightnessPacket,
  buildBrightnessQueryPacket,
  buildClearPacket,
  buildDashboardLayoutPacket,
  buildDashboardSchedulePacket,
  buildDashboardStocksPacket,
  buildDashboardTimeSyncPacket,
  buildDashboardVisibilityPacket,
  buildDeviceInfoQueryPacket,
  buildDisplayPositionPacket,
  buildDisplayPositionQueryPacket,
  buildDoubleTapActionPacket,
  buildHardwareCountdownPacket,
  buildHardwareSettingQueryPacket,
  buildHeadUpAnglePacket,
  buildHeadUpMicDisablePacket,
  buildHeadUpModePacket,
  buildHeartbeatPacket,
  buildInitPacket,
  buildLiveTextDashboardProbePacket,
  buildLiveTextInitPacket,
  buildLiveTextKeepalivePacket,
  buildLiveTextPackets,
  buildLongPressEnablePacket,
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
  buildNotificationAutoDisplayPacket,
  buildNotificationPackets,
  buildQuickNoteAddPacket,
  buildQuickNoteDeletePacket,
  buildReadbackQueryPacket,
  buildSerialNumberQueryPacket,
  buildSilentModePacket,
  buildSilentModeQueryPacket,
  buildSystemStatusQueryPacket,
  buildTeleprompterExitPacket,
  buildTeleprompterInitPackets,
  buildTeleprompterPositionPacket,
  buildTeleprompterSyncPacket,
  buildTeleprompterTextPackets,
  buildTextPackets,
  buildUnpairPacket,
  buildWearDetectionPacket,
  buildWhitelistPackets,
  createCountdownHeader,
  decodeInboundPacket,
  detectSideFromName,
  isEvenG1DeviceName,
  matchTeleprompterProgress,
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

test('createCountdownHeader renders minutes above the threshold and 5s/1s M:SS below it', () => {
  const minutes = createCountdownHeader({ target: Date.now() + 604000 });
  assert.equal(minutes(), '10min');
  assert.equal(minutes.tickMs, 60000);

  const mid = createCountdownHeader({ target: Date.now() + 184000 });
  assert.equal(mid(), '3min');
  assert.equal(mid.tickMs, 60000);

  const seconds5 = createCountdownHeader({ target: Date.now() + 179500 });
  assert.equal(seconds5(), '2:55');
  assert.equal(seconds5.tickMs, 5000);

  const fromDuration5 = createCountdownHeader({ totalMs: 64500 });
  assert.equal(fromDuration5(), '1:00');
  assert.equal(fromDuration5.tickMs, 5000);

  const last5 = createCountdownHeader({ totalMs: 4500 });
  assert.equal(last5(), '0:05');
  assert.equal(last5.tickMs, 5000);

  const exact1s = createCountdownHeader({ target: Date.now() + 179500, secondsStepSeconds: 1 });
  assert.equal(exact1s(), '2:59');
  assert.equal(exact1s.tickMs, 1000);

  const done = createCountdownHeader({ target: Date.now() - 1000, finishedText: 'GO' });
  assert.equal(done(), 'GO');
  assert.equal(done.tickMs, Number.POSITIVE_INFINITY);

  assert.throws(() => createCountdownHeader({}));
  assert.throws(() => createCountdownHeader({ totalMs: 60000, secondsBelowMs: 500 }));
  assert.throws(() => createCountdownHeader({ totalMs: 60000, secondsStepSeconds: 0 }));
});

test('live text 0x52/0x53, dashboard widgets, timer 0x07, dwell 0x4F, settings 0x26, unpair 0x47, and readback builders', () => {
  assert.deepEqual(buildLiveTextDashboardProbePacket(), new Uint8Array([0x50, 0x06, 0x00, 0x00, 0x01, 0x01]));
  assert.deepEqual(buildLiveTextInitPacket(), new Uint8Array([0x52, 0x06, 0x00, 0x00, 0x01, 0x01]));
  assert.deepEqual(buildLiveTextKeepalivePacket(5), new Uint8Array([0x53, 0x06, 0x00, 0x05, 0x03, 0x00]));

  const live = buildLiveTextPackets('Line 1\nLine 2\nLine 3\nLine 4', 10, { visibleRows: 2, flags: 0x01 });
  assert.equal(live.packets.length, 2);
  assert.equal(live.nextSeq, 12);
  assert.equal(live.visibleText, 'Line 3\nLine 4');
  assert.equal(live.packets[0][0], OPCODE.LIVE_TEXT);
  assert.equal(live.packets[0][3], 10);
  assert.equal(live.packets[0][9], 0x00);
  assert.equal(live.packets[1][0], OPCODE.LIVE_TEXT);
  assert.equal(live.packets[1][3], 11);
  assert.equal(live.packets[1][9], 0x01);
  assert.equal(new TextDecoder().decode(live.packets[1].slice(12, -1)), 'Line 3\nLine 4');

  const sched = buildDashboardSchedulePacket(
    [{ title: 'Sync', time: '09:30', location: 'Room 1' }],
    { displayMode: 2, area: 1 },
    7,
  );
  assert.equal(sched[0], OPCODE.DASHBOARD_SYNC);
  assert.equal(sched[1] | (sched[2] << 8), sched.length);
  assert.equal(sched[3], 7);
  assert.equal(sched[4], 0x03);
  assert.equal(sched[9], 2);
  assert.equal(sched[10], 1);
  assert.equal(sched[12], 1);

  const stocks = buildDashboardStocksPacket(
    [{ code: 'AAPL', company: 'Apple', price: '210', change: '+2', rate: '+1%' }],
    { displayMode: 1, area: 2 },
    8,
  );
  assert.equal(stocks[0], OPCODE.DASHBOARD_SYNC);
  assert.equal(stocks[1] | (stocks[2] << 8), stocks.length);
  assert.equal(stocks[4], 0x04);
  assert.equal(stocks[12], 1);

  assert.deepEqual(buildDashboardLayoutPacket(2, 3, 9), new Uint8Array([0x06, 0x07, 0x00, 9, 0x06, 2, 3]));
  assert.deepEqual(buildHardwareCountdownPacket(90, true), new Uint8Array([0x07, 90, 0x00, 0x00, 0x00, 0x01]));
  assert.deepEqual(buildHardwareCountdownPacket(0, false), new Uint8Array([0x07, 0x00, 0x00, 0x00, 0x00, 0x00]));
  assert.throws(() => buildHardwareCountdownPacket(-1), RangeError);

  assert.deepEqual(buildNotificationAutoDisplayPacket(1, 12), new Uint8Array([0x4f, 0x01, 12]));
  assert.deepEqual(buildNotificationAutoDisplayPacket(0, 999), new Uint8Array([0x4f, 0x00, 255]));

  assert.deepEqual(buildLongPressEnablePacket(true, 3), new Uint8Array([0x26, 0x06, 0x00, 3, 0x07, 0x01]));
  assert.deepEqual(buildHeadUpMicDisablePacket(true, 4), new Uint8Array([0x26, 0x06, 0x00, 4, 0x08, 0x01]));
  assert.deepEqual(buildUnpairPacket(), new Uint8Array([OPCODE.UNPAIR]));

  assert.deepEqual(buildBrightnessQueryPacket(), new Uint8Array([OPCODE.BRIGHTNESS_QUERY]));
  assert.deepEqual(buildDisplayPositionQueryPacket(), new Uint8Array([OPCODE.DISPLAY_POSITION_QUERY]));
  assert.deepEqual(buildSystemStatusQueryPacket(), new Uint8Array([OPCODE.SYSTEM_STATUS_QUERY]));
  assert.deepEqual(buildSerialNumberQueryPacket('glasses'), new Uint8Array([OPCODE.GLASSES_SN_QUERY]));
  assert.deepEqual(buildSerialNumberQueryPacket('device'), new Uint8Array([OPCODE.DEVICE_SN_QUERY]));
  assert.deepEqual(buildDeviceInfoQueryPacket('ios'), new Uint8Array([OPCODE.BATTERY, 0x02]));
  assert.deepEqual(
    buildHardwareSettingQueryPacket('longPressEnabled'),
    new Uint8Array([OPCODE.HARDWARE_SETTING_QUERY, HARDWARE_SETTING_SUB.longPressEnabled]),
  );
  assert.deepEqual(buildReadbackQueryPacket(0x32), new Uint8Array([0x32]));
});

test('decodeInboundPacket decodes case/charging/brightness/quickNote/readbacks and deviceInfo', () => {
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([0xf5, 0x08])), {
    type: 'caseState',
    side: 'left',
    docked: true,
    lidOpen: true,
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([0xf5, 0x0b])), {
    type: 'caseState',
    side: 'left',
    docked: true,
    lidOpen: false,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0xf5, 0x09, 0x01])), {
    type: 'chargingState',
    side: 'right',
    charging: true,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0xf5, 0x0e, 0x00])), {
    type: 'caseChargingState',
    side: 'right',
    charging: false,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0xf5, 0x0f, 77])), {
    type: 'caseBattery',
    side: 'right',
    percent: 77,
  });
  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([0xf5, 0x0a, 64])), {
    type: 'battery',
    side: 'left',
    percent: 64,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0xf5, 0x12, 30])), {
    type: 'brightness',
    side: 'right',
    level: 30,
  });
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0xf5, 0x20])), {
    type: 'doubleTapAction',
    side: 'right',
  });

  // 0x21 QuickNote release: 15-byte single
  const singleNote = new Uint8Array([0x21, 0x0f, 0x00, 0x05, 0x01, 0x00, 0x00, 1, 2, 3, 4, 5, 6, 7, 8]);
  const decSingle = decodeInboundPacket('right', singleNote);
  assert.equal(decSingle?.type, 'quickNotePress');
  assert.equal(decSingle.variant, 'single');
  assert.equal(decSingle.seq, 5);
  assert.equal(decSingle.records.length, 1);
  assert.equal(decSingle.records[0].uidHex, '0102030405060708');

  // 0x21 QuickNote release: list dump (2 records of 9B each starting at offset 6)
  const listNote = new Uint8Array(24);
  listNote[0] = 0x21;
  listNote[1] = 24;
  listNote[3] = 9;
  listNote[5] = 2; // count = 2
  listNote[6] = 1; // slot 1
  listNote[7] = 10; // timestamp LE = 10
  listNote.set([0xaa, 0xbb, 0xcc, 0xdd], 11);
  listNote[15] = 2; // slot 2
  listNote[16] = 20;
  listNote.set([0x11, 0x22, 0x33, 0x44], 20);
  const decList = decodeInboundPacket('right', listNote);
  assert.equal(decList?.variant, 'list');
  assert.equal(decList?.records.length, 2);
  assert.equal(decList?.records[0].timestamp, 10);
  assert.equal(decList?.records[1].uidHex, '11223344');

  // 0x29 brightness query response
  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0x29, 0x65, 25, 0x01])), {
    type: 'brightness',
    side: 'right',
    level: 25,
    auto: true,
  });

  // 0x2C extended 15-byte firmware & battery info
  const devInfoPkt = new Uint8Array([0x2c, 0x66, 88, 0, 0, 0, 0, 1, 6, 6, 1, 6, 6, 2, 1]);
  const decDev = decodeInboundPacket('right', devInfoPkt);
  assert.equal(decDev?.type, 'battery');
  assert.equal(decDev?.percent, 88);
  assert.equal(decDev?.deviceInfo?.masterFirmware, '1.6.6');
  assert.equal(decDev?.deviceInfo?.slaveFirmware, '1.6.6');
  assert.equal(decDev?.deviceInfo?.bleFirmware, '2.1');

  // 0x33 / 0x34 serial numbers
  const snBytes = new TextEncoder().encode('SN123456\0');
  const gsPkt = new Uint8Array([0x33, 0xc9, ...snBytes]);
  assert.equal(decodeInboundPacket('left', gsPkt)?.serial, 'SN123456');
  assert.equal(decodeInboundPacket('left', gsPkt)?.kind, 'glasses');
  const dsPkt = new Uint8Array([0x34, 0x66, ...snBytes]);
  assert.equal(decodeInboundPacket('right', dsPkt)?.kind, 'device');

  // 0x39 system status & 0x3B display position & 0x3F hardware setting & 0x32 generic readback
  const sys = decodeInboundPacket('right', new Uint8Array([0x39, 0x00, 0x01]));
  assert.equal(sys?.type, 'systemStatus');
  assert.equal(sys?.idle, true);
  assert.equal(sys?.screenId, 0);

  const pos = decodeInboundPacket('right', new Uint8Array([0x3b, 0xc9, 4, 7]));
  assert.equal(pos?.type, 'displayPosition');
  assert.equal(pos?.height, 4);
  assert.equal(pos?.depth, 7);

  assert.deepEqual(decodeInboundPacket('right', new Uint8Array([0x3f, 0x07, 0xc9, 0x01])), {
    type: 'hardwareSetting',
    side: 'right',
    sub: 0x07,
    value: 1,
  });

  assert.deepEqual(decodeInboundPacket('left', new Uint8Array([0x32, 0x1e, 0x00])), {
    type: 'readback',
    side: 'left',
    opcode: 0x32,
    payload: new Uint8Array([0x32, 0x1e, 0x00]),
  });
});

test('matchTeleprompterProgress tracks forward speech without jumping backward', () => {
  const lines = [
    'Welcome everyone to today’s keynote',
    'Our hardware roadmap begins with lenses',
    'Waveguide optics cut bezel glare significantly',
    'Finally we ship progressive web bluetooth',
  ];

  // Matches line 1 cleanly
  assert.equal(matchTeleprompterProgress('hardware roadmap begins', lines, 0), 1);
  // Ignores earlier lines once currentIndex has moved past them
  assert.equal(matchTeleprompterProgress('welcome everyone keynote', lines, 2), 2);
  // Advances forward across lookahead window
  assert.equal(matchTeleprompterProgress('waveguide optics cut glare', lines, 1, { lookaheadLines: 3 }), 2);
  // Respects minMatchWords unless single distinctive 5+ char hit on <=2-word line
  assert.equal(matchTeleprompterProgress('only lenses', lines, 0, { minMatchWords: 2 }), 0);
  // Stops at last line
  assert.equal(matchTeleprompterProgress('progressive web bluetooth', lines, 2), 3);
});

test('native teleprompter 0x09 builders encode single/multi-chunk init, position, text updates, exit, and 0x25 sync', () => {
  const initSingle = buildTeleprompterInitPackets(
    'Hello G1',
    { mode: 'ai', countdownSeconds: 5, progressPercent: 25, timestampMs: 1_700_000_000_000 },
    7,
  );
  assert.equal(initSingle.length, 1);
  const p = initSingle[0];
  assert.equal(p[0], OPCODE.TELEPROMPTER);
  assert.equal(p[1] | (p[2] << 8), p.length);
  assert.equal(p.length, 20 + 8);
  assert.equal(p[3], 7);
  assert.equal(p[4], 0x01);
  assert.equal(p[5] | (p[6] << 8), 1);
  assert.equal(p[7] | (p[8] << 8), 1);
  assert.equal(p[9], 5);
  assert.equal(p[10], TELEPROMPTER_MODE_BYTE.ai);
  assert.equal(p[11], 25);
  assert.equal(new TextDecoder().decode(p.slice(12, -8)), 'Hello G1');
  assert.equal(new DataView(p.buffer).getBigInt64(p.length - 8, true), 1_700_000_000_000n);

  const initMulti = buildTeleprompterInitPackets('a'.repeat(350), { mode: 'auto' }, 9);
  assert.equal(initMulti.length, 3);
  assert.equal(initMulti[0][1] | (initMulti[0][2] << 8), initMulti[0].length);
  assert.equal(initMulti[0].length, 12 + 170);
  assert.equal(initMulti[0][5] | (initMulti[0][6] << 8), 3);
  assert.equal(initMulti[0][7] | (initMulti[0][8] << 8), 1);
  assert.equal(initMulti[2][7] | (initMulti[2][8] << 8), 3);
  assert.equal(initMulti[2].length, 20 + 10);

  const pos = buildTeleprompterPositionPacket(42, 120, 8, 1_700_000_000_123);
  assert.equal(pos.length, 16);
  assert.equal(pos[0], 0x09);
  assert.equal(pos[1] | (pos[2] << 8), 16);
  assert.equal(pos[4], 0x02);
  assert.equal(pos[5], 42);
  assert.equal(pos[6] | (pos[7] << 8), 120);

  const upd = buildTeleprompterTextPackets('Next lines', { progressPercent: 80, markPosition: 300, highlight: true }, 11);
  assert.equal(upd.length, 1);
  assert.equal(upd[0][4], 0x07);
  assert.equal(upd[0][9], 80);
  assert.equal(upd[0][10] | (upd[0][11] << 8), 300);

  assert.deepEqual(buildTeleprompterExitPacket(12), new Uint8Array([0x09, 0x06, 0x00, 12, 0x05, 0x01]));
  assert.deepEqual(buildTeleprompterSyncPacket(13), new Uint8Array([0x25, 0x06, 0x00, 13, 0x04, 0x00]));
});
