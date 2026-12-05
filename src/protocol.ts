import { crc32 } from './bmp.js';
import type {
  AppWhitelistEntry,
  ArmSide,
  DashboardScheduleItem,
  DashboardStockItem,
  DashboardSyncOptions,
  DashboardWidgetOptions,
  DoubleTapAction,
  G1Notification,
  HardwareSettingSub,
  HeadUpMode,
  LiveTextOptions,
  NativeTeleprompterUpdateOptions,
  NavigationDirection,
  NavigationInfo,
  QuickNoteReleaseRecord,
  QuickNoteSlot,
  TeleprompterWorkMode,
  TextDisplayMode,
} from './types.js';

export const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_TX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // Write to glasses
export const NUS_RX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // Notify from glasses

export const OPCODE = {
  BRIGHTNESS: 0x01,
  SILENT_MODE: 0x03,
  WHITELIST: 0x04,
  DASHBOARD_SYNC: 0x06,
  COUNTDOWN_TIMER: 0x07,
  HEADUP_MODE: 0x08,
  TELEPROMPTER: 0x09,
  NAVIGATION: 0x0a,
  HEADUP_ANGLE: 0x0b,
  MIC_CONTROL: 0x0e,
  BMP_DATA: 0x15,
  BMP_CRC: 0x16,
  CLEAR_EXIT: 0x18,
  QUICK_NOTE: 0x1e,
  BMP_END: 0x20,
  QUICK_NOTE_RELEASE: 0x21,
  HEARTBEAT: 0x25,
  SETTINGS: 0x26,
  WEAR_DETECTION: 0x27,
  BRIGHTNESS_QUERY: 0x29,
  ANTI_SHAKE_QUERY: 0x2a,
  SILENT_MODE_QUERY: 0x2b,
  BATTERY: 0x2c,
  WAKEUP_ANGLE_QUERY: 0x32,
  GLASSES_SN_QUERY: 0x33,
  DEVICE_SN_QUERY: 0x34,
  SYSTEM_STATUS_QUERY: 0x39,
  WEAR_DETECT_QUERY: 0x3a,
  DISPLAY_POSITION_QUERY: 0x3b,
  HARDWARE_SETTING_QUERY: 0x3f,
  UNPAIR: 0x47,
  NOTIFICATION: 0x4b,
  INIT: 0x4d,
  SEND_TEXT: 0x4e,
  NOTIFICATION_AUTO_DISPLAY: 0x4f,
  DASHBOARD_STATE: 0x50,
  LIVE_TEXT: 0x52,
  LIVE_TEXT_KEEPALIVE: 0x53,
  MIC_AUDIO: 0xf1,
  TOUCH_EVENT: 0xf5,
  ACK_SUCCESS: 0xc9,
} as const;

export const HARDWARE_SETTING_SUB = {
  doubleTap: 0x05,
  brightnessPercent: 0x06,
  longPressEnabled: 0x07,
  headUpMicDisabled: 0x08,
} as const;

export const TELEPROMPTER_MODE_BYTE: Record<TeleprompterWorkMode, number> = {
  manual: 0x00,
  auto: 0x01,
  ai: 0x02,
};

export const SCREEN_MODE_BYTE: Record<TextDisplayMode, number> = {
  streaming: 0x31,
  interactive: 0x51,
  static: 0x71,
};

export const NAVIGATION_DIRECTION_BYTE = {
  straightDot: 0x01,
  straight: 0x02,
  right: 0x03,
  left: 0x04,
  slightRight: 0x05,
  slightLeft: 0x06,
  sharpRight: 0x07,
  sharpLeft: 0x08,
  uTurnLeft: 0x09,
  uTurnRight: 0x0a,
  merge: 0x0b,
} as const;

export const HEADUP_MODE_BYTE: Record<HeadUpMode, number> = {
  dashboard: 0x00,
  none: 0x02,
};

export const DOUBLE_TAP_ACTION_BYTE: Record<DoubleTapAction, number> = {
  none: 0x00,
  translate: 0x02,
  teleprompter: 0x03,
  dashboard: 0x04,
  transcribe: 0x05,
};

const MAX_TEXT_CHUNK_BYTES = 180;
const MAX_NOTIFICATION_CHUNK_BYTES = 176;
const MAX_WHITELIST_CHUNK_BYTES = 177;
const BMP_PACKET_PAYLOAD_BYTES = 194;
const BMP_STORAGE_ADDRESS = [0x00, 0x1c, 0x00, 0x00] as const;
const NAV_MAP_CHUNK_BYTES = 185;
const encoder = new TextEncoder();

/** Cuts UTF-8 string bytes to at most `maxBytes` without splitting a multi-byte codepoint. */
export function truncateUtf8(text: string, maxBytes: number): Uint8Array {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return bytes;
  let end = Math.max(0, Math.floor(maxBytes));
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return bytes.slice(0, end);
}

/** Splits UTF-8 byte payloads into chunks on valid codepoint boundaries. */
export function chunkUtf8Bytes(bytes: Uint8Array, maxChunkBytes: number): Uint8Array[] {
  if (bytes.length === 0) return [new Uint8Array(0)];
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let end = Math.min(offset + maxChunkBytes, bytes.length);
    if (end < bytes.length) {
      // Back off from UTF-8 continuation bytes (10xxxxxx) so multi-byte characters stay intact.
      while (end > offset && (bytes[end] & 0xc0) === 0x80) {
        end -= 1;
      }
      if (end === offset) {
        end = Math.min(offset + maxChunkBytes, bytes.length);
      }
    }
    chunks.push(bytes.slice(offset, end));
    offset = end;
  }
  return chunks;
}

/** Checks whether a BLE advertised name matches Even G1 formats (e.g. "Even G1_5_L_47AF55" or "G1_45_L_92333"). */
export function isEvenG1DeviceName(name?: string): boolean {
  if (!name) return false;
  return /^(?:Even\s+)?G\d+_/i.test(name) || /^Even G1\b/i.test(name);
}

/** Extracts the 2nd underscore-delimited channel segment from 4-part G1 names (e.g. "45" from "G1_45_L_92333"). */
export function parseChannelFromName(name?: string): string | null {
  if (!name || !isEvenG1DeviceName(name)) return null;
  const parts = name.split('_');
  if (parts.length !== 4 || !parts[1]) return null;
  return parts[1];
}

/** Infer arm side from standard Even G1 advertisement names (e.g. "Even G1_42_L_1A2B"). */
export function detectSideFromName(name?: string): ArmSide | null {
  if (!name) return null;
  if (/[_ -]L(?:[_ -]|$)/i.test(name) || /\bleft\b/i.test(name)) return 'left';
  if (/[_ -]R(?:[_ -]|$)/i.test(name) || /\bright\b/i.test(name)) return 'right';
  return null;
}

/** Word-wraps text to approximate G1 display width (~40 chars at default 21pt font). */
export function wrapLines(text: string, charsPerLine = 40): string[] {
  const maxChars = Number.isFinite(charsPerLine) && charsPerLine >= 1 ? Math.floor(charsPerLine) : 40;
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    if (!paragraph.trim()) {
      lines.push('');
      continue;
    }
    let current = '';
    for (const rawWord of paragraph.split(/\s+/)) {
      if (!rawWord) continue;
      // Split oversized unbroken tokens so a single long word cannot overflow a display line.
      for (let i = 0; i < rawWord.length; i += maxChars) {
        const word = rawWord.slice(i, i + maxChars);
        if (!current) {
          current = word;
        } else if (current.length + 1 + word.length <= maxChars) {
          current += ` ${word}`;
        } else {
          lines.push(current);
          current = word;
        }
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/** Splits wrapped lines into fixed-height screen pages (default 5 lines/screen). */
export function paginateLines(lines: string[], linesPerPage = 5): string[] {
  const safeLinesPerPage =
    Number.isFinite(linesPerPage) && linesPerPage >= 1 ? Math.floor(linesPerPage) : 5;
  const pages: string[] = [];
  for (let i = 0; i < lines.length; i += safeLinesPerPage) {
    pages.push(lines.slice(i, i + safeLinesPerPage).join('\n'));
  }
  return pages.length ? pages : [''];
}

/** A header-line renderer that declares how often it needs to be re-rendered. */
export type CountdownHeaderFn = (() => string) & { readonly tickMs: number };

export interface CountdownHeaderOptions {
  /** Epoch milliseconds (or `Date`) the countdown ends at. */
  target?: number | Date;
  /** Alternative to `target`: duration in milliseconds from now. */
  totalMs?: number;
  /**
   * Remaining time below which the header switches from minute-granularity
   * (`'3min'`, re-rendered every 60s) to `secondsStepSeconds` granularity
   * (`'2:55'`, `'2:50'`, ...). Defaults to 180000 (3 minutes).
   */
  secondsBelowMs?: number;
  /**
   * Step cadence in seconds once remaining time drops below `secondsBelowMs`.
   * Default: `5` (calm 5-second ticks: `2:55`, `2:50`, ... `0:05`, `0:00`).
   * Pass `1` for every-second ticks (`2:59`, `2:58`, ...).
   */
  secondsStepSeconds?: number;
  /** Text rendered once the countdown reaches zero. Defaults to `'0:00'`. */
  finishedText?: string;
}

/**
 * Builds a `headerLine` renderer for `showScrollingText()` that counts down
 * to a target time. Above `secondsBelowMs` remaining it renders whole minutes
 * (`'10min'`, `'9min'`, ...) and re-renders once per minute; below it,
 * minutes and seconds (`'2:55'`, `'2:50'`, ...) stepped every `secondsStepSeconds`
 * (default `5s` to reduce BLE display churn).
 */
export function createCountdownHeader(options: CountdownHeaderOptions = {}): CountdownHeaderFn {
  const {
    target,
    totalMs,
    secondsBelowMs = 180000,
    secondsStepSeconds = 5,
    finishedText = '0:00',
  } = options;
  if (target === undefined && totalMs === undefined) {
    throw new Error('createCountdownHeader requires target or totalMs');
  }
  const targetMs =
    target !== undefined
      ? target instanceof Date
        ? target.getTime()
        : target
      : Date.now() + (totalMs ?? 0);
  if (!Number.isFinite(targetMs)) {
    throw new Error('createCountdownHeader requires a finite target or totalMs');
  }
  if (!Number.isFinite(secondsBelowMs) || secondsBelowMs < 1000) {
    throw new Error('secondsBelowMs must be a finite number >= 1000');
  }
  if (!Number.isFinite(secondsStepSeconds) || secondsStepSeconds < 1) {
    throw new Error('secondsStepSeconds must be a finite number >= 1');
  }
  const stepSec = Math.max(1, Math.floor(secondsStepSeconds));

  const header = (() => {
    const remaining = targetMs - Date.now();
    if (remaining <= 0) return finishedText;
    if (remaining > secondsBelowMs) {
      return `${Math.floor(remaining / 60000)}min`;
    }
    const rawSec = Math.floor(remaining / 1000);
    const totalSeconds =
      stepSec > 1 ? Math.max(stepSec, Math.floor(rawSec / stepSec) * stepSec) : rawSec;
    return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, '0')}`;
  }) as CountdownHeaderFn;

  Object.defineProperty(header, 'tickMs', {
    get: () => {
      const remaining = targetMs - Date.now();
      if (remaining <= 0) return Number.POSITIVE_INFINITY;
      return remaining > secondsBelowMs ? 60000 : stepSec * 1000;
    },
  });

  return header;
}

function clampUint8Page(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(255, Math.floor(value)));
}

/** Builds chunked 0x4E text packets for a single screen/page. */
export function buildTextPackets(params: {
  text: string;
  seq: number;
  mode: TextDisplayMode;
  currentPage: number; // 1-indexed
  totalPages: number;
}): Uint8Array[] {
  const bytes = encoder.encode(params.text);
  const chunks = chunkUtf8Bytes(bytes, MAX_TEXT_CHUNK_BYTES);

  if (chunks.length > 255) {
    throw new RangeError('Text page exceeds maximum protocol payload size (255 BLE packets).');
  }

  const totalPackages = chunks.length;
  const screenByte = SCREEN_MODE_BYTE[params.mode];
  const currentPage = clampUint8Page(params.currentPage);
  const totalPages = clampUint8Page(params.totalPages);

  return chunks.map((chunk, idx) => {
    const packet = new Uint8Array(9 + chunk.length);
    packet[0] = OPCODE.SEND_TEXT;
    packet[1] = params.seq & 0xff;
    packet[2] = totalPackages & 0xff;
    packet[3] = idx & 0xff;
    packet[4] = screenByte;
    packet[5] = 0x00; // new_char_pos high byte
    packet[6] = 0x00; // new_char_pos low byte
    packet[7] = currentPage & 0xff;
    packet[8] = totalPages & 0xff;
    packet.set(chunk, 9);
    return packet;
  });
}

export function buildInitPacket(): Uint8Array {
  return new Uint8Array([OPCODE.INIT, 0x01]);
}

export function buildHeartbeatPacket(seq: number): Uint8Array {
  const s = seq & 0xff;
  return new Uint8Array([OPCODE.HEARTBEAT, 0x06, 0x00, s, 0x04, s]);
}

export function buildClearPacket(): Uint8Array {
  return new Uint8Array([OPCODE.CLEAR_EXIT]);
}

export function buildBrightnessPacket(level: number, auto = false): Uint8Array {
  if (!Number.isFinite(level)) {
    throw new RangeError('Brightness level must be a finite number.');
  }
  const clamped = Math.max(0, Math.min(42, Math.round(level))); // 0x00..0x2A
  return new Uint8Array([OPCODE.BRIGHTNESS, clamped, auto ? 0x01 : 0x00]);
}

export function buildSilentModePacket(enabled: boolean): Uint8Array {
  return new Uint8Array([OPCODE.SILENT_MODE, enabled ? 0x0c : 0x0a]);
}

export function buildSilentModeQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.SILENT_MODE_QUERY]);
}

export function buildBatteryQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.BATTERY, 0x01]);
}

function formatLocalTimestamp(date: Date): string {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  );
}

/**
 * Builds `0x15` BMP data packets (194-byte chunks with storage address on index 0),
 * `0x20` end marker, and `0x16` big-endian CRC32-XZ verification packet.
 */
export function buildBmpPackets(bmpData: Uint8Array): {
  dataPackets: Uint8Array[];
  endPacket: Uint8Array;
  crcPacket: Uint8Array;
} {
  if (bmpData.length === 0) {
    throw new RangeError('BMP image payload must not be empty.');
  }

  const dataPackets: Uint8Array[] = [];
  for (let offset = 0, idx = 0; offset < bmpData.length; offset += BMP_PACKET_PAYLOAD_BYTES, idx += 1) {
    const slice = bmpData.subarray(offset, Math.min(offset + BMP_PACKET_PAYLOAD_BYTES, bmpData.length));
    if (idx === 0) {
      const packet = new Uint8Array(2 + BMP_STORAGE_ADDRESS.length + slice.length);
      packet[0] = OPCODE.BMP_DATA;
      packet[1] = 0x00;
      packet.set(BMP_STORAGE_ADDRESS, 2);
      packet.set(slice, 2 + BMP_STORAGE_ADDRESS.length);
      dataPackets.push(packet);
    } else {
      const packet = new Uint8Array(2 + slice.length);
      packet[0] = OPCODE.BMP_DATA;
      packet[1] = idx & 0xff;
      packet.set(slice, 2);
      dataPackets.push(packet);
    }
  }

  if (dataPackets.length > 255) {
    throw new RangeError('BMP payload exceeds maximum 255-packet BLE sequence limit.');
  }

  const endPacket = new Uint8Array([OPCODE.BMP_END, 0x0d, 0x0e]);

  // Firmware calculates CRC32-XZ over the 4-byte storage address followed by raw BMP bytes.
  const crcInput = new Uint8Array(BMP_STORAGE_ADDRESS.length + bmpData.length);
  crcInput.set(BMP_STORAGE_ADDRESS, 0);
  crcInput.set(bmpData, BMP_STORAGE_ADDRESS.length);
  const crc = crc32(crcInput);

  const crcPacket = new Uint8Array([
    OPCODE.BMP_CRC,
    (crc >>> 24) & 0xff,
    (crc >>> 16) & 0xff,
    (crc >>> 8) & 0xff,
    crc & 0xff,
  ]);

  return { dataPackets, endPacket, crcPacket };
}

/** Builds chunked `0x4B` notification packets (176-byte UTF-8 JSON payload per packet). */
export function buildNotificationPackets(notification: G1Notification, notifyId = 0): Uint8Array[] {
  const dateObj =
    notification.timestamp instanceof Date
      ? notification.timestamp
      : typeof notification.timestamp === 'number'
        ? new Date(notification.timestamp)
        : new Date();
  const timeSec = Math.floor(dateObj.getTime() / 1000);
  const msgId =
    typeof notification.msgId === 'number' && Number.isFinite(notification.msgId)
      ? Math.floor(notification.msgId)
      : timeSec;

  const json = JSON.stringify({
    ncs_notification: {
      msg_id: msgId,
      type: 1,
      app_identifier: notification.appIdentifier ?? 'com.even.web',
      title: notification.title,
      subtitle: notification.subtitle ?? '',
      message: notification.message,
      time_s: timeSec,
      date: formatLocalTimestamp(dateObj),
      display_name: notification.displayName ?? 'Web',
    },
    type: 'Add',
  });

  const chunks = chunkUtf8Bytes(encoder.encode(json), MAX_NOTIFICATION_CHUNK_BYTES);
  if (chunks.length > 255) {
    throw new RangeError('Notification JSON exceeds maximum 255-packet BLE payload size.');
  }

  const total = chunks.length;
  const idByte = notifyId & 0xff;
  return chunks.map((chunk, idx) => {
    const packet = new Uint8Array(4 + chunk.length);
    packet[0] = OPCODE.NOTIFICATION;
    packet[1] = idByte;
    packet[2] = total & 0xff;
    packet[3] = idx & 0xff;
    packet.set(chunk, 4);
    return packet;
  });
}

/** Builds chunked `0x04` app notification whitelist packets (177-byte chunks). */
export function buildWhitelistPackets(apps: AppWhitelistEntry[]): Uint8Array[] {
  const json = JSON.stringify({
    calendar_enable: true,
    call_enable: true,
    msg_enable: true,
    ios_mail_enable: true,
    app: {
      list: apps.map((entry) => ({ id: entry.id, name: entry.name })),
      enable: true,
    },
  });

  const chunks = chunkUtf8Bytes(encoder.encode(json), MAX_WHITELIST_CHUNK_BYTES);
  if (chunks.length > 255) {
    throw new RangeError('Whitelist JSON exceeds maximum 255-packet BLE payload size.');
  }

  const total = chunks.length;
  return chunks.map((chunk, idx) => {
    const packet = new Uint8Array(3 + chunk.length);
    packet[0] = OPCODE.WHITELIST;
    packet[1] = total & 0xff;
    packet[2] = idx & 0xff;
    packet.set(chunk, 3);
    return packet;
  });
}

function assertQuickNoteSlot(slot: QuickNoteSlot): void {
  if (!Number.isInteger(slot) || slot < 1 || slot > 4) {
    throw new RangeError(`Invalid quick note slot: ${String(slot)}. Expected integer 1..4.`);
  }
}

/** Builds `0x1E` command packet to add or update one of the 4 persistent Quick Note slots. */
export function buildQuickNoteAddPacket(
  slot: QuickNoteSlot,
  title: string,
  text: string,
  versionByte = Math.floor(Date.now() / 1000) & 0xff,
): Uint8Array {
  assertQuickNoteSlot(slot);
  const titleBytes = encoder.encode(title);
  const textBytes = encoder.encode(text);
  if (titleBytes.length > 255 || textBytes.length > 255) {
    throw new RangeError('Quick note title and text must each be <= 255 UTF-8 bytes.');
  }

  const payloadLength = 1 + 1 + 5 + 1 + 1 + 1 + titleBytes.length + 1 + 1 + textBytes.length + 2;
  if (payloadLength > 255) {
    throw new RangeError('Quick note combined payload exceeds 255-byte single-packet limit.');
  }

  const packet = new Uint8Array(12 + titleBytes.length + 2 + textBytes.length);
  let p = 0;
  packet[p++] = OPCODE.QUICK_NOTE;
  packet[p++] = payloadLength & 0xff;
  packet[p++] = 0x00;
  packet[p++] = versionByte & 0xff;
  // Fixed header bytes verified from even_glasses NoteAdd
  packet[p++] = 0x03;
  packet[p++] = 0x01;
  packet[p++] = 0x00;
  packet[p++] = 0x01;
  packet[p++] = 0x00;
  packet[p++] = slot;
  packet[p++] = 0x01;
  packet[p++] = titleBytes.length & 0xff;
  packet.set(titleBytes, p);
  p += titleBytes.length;
  packet[p++] = textBytes.length & 0xff;
  packet[p++] = 0x00;
  packet.set(textBytes, p);
  return packet;
}

/** Builds `0x1E` 16-byte command packet to clear a persistent Quick Note slot (`1..4`). */
export function buildQuickNoteDeletePacket(slot: QuickNoteSlot): Uint8Array {
  assertQuickNoteSlot(slot);
  return new Uint8Array([
    OPCODE.QUICK_NOTE,
    0x10,
    0x00,
    0xe0,
    0x03,
    0x01,
    0x00,
    0x01,
    0x00,
    slot,
    0x00,
    0x01,
    0x00,
    0x01,
    0x00,
    0x00,
  ]);
}

/**
 * Builds `0x26 0x08` display geometry packet for virtual height (`0..8`) and depth (`1..9`).
 * Firmware persists changes using a two-step sequence: `preview=true` followed by `preview=false`.
 */
export function buildDisplayPositionPacket(
  height: number,
  depth: number,
  preview: boolean,
  seq = 0,
): Uint8Array {
  if (!Number.isFinite(height) || !Number.isFinite(depth)) {
    throw new RangeError('Display height and depth must be finite numbers.');
  }
  const h = Math.max(0, Math.min(8, Math.round(height)));
  const d = Math.max(1, Math.min(9, Math.round(depth)));
  return new Uint8Array([
    OPCODE.SETTINGS,
    0x08,
    0x00,
    seq & 0xff,
    0x02,
    preview ? 0x01 : 0x00,
    h,
    d,
  ]);
}

/** Builds `0x26 0x07` dashboard show/hide packet at position `0..8`. */
export function buildDashboardVisibilityPacket(
  visible: boolean,
  position = 0,
  seq = 1,
): Uint8Array {
  if (!Number.isFinite(position)) {
    throw new RangeError('Dashboard position must be a finite number.');
  }
  const clampedPos = Math.max(0, Math.min(8, Math.round(position)));
  return new Uint8Array([
    OPCODE.SETTINGS,
    0x07,
    0x00,
    seq & 0xff,
    0x02,
    visible ? 0x01 : 0x00,
    clampedPos,
  ]);
}

/**
 * Builds `0x06 0x16` 22-byte time and weather sync packet.
 * Encodes local epoch seconds (uint32 LE) and milliseconds (int64 LE) plus weather/format flags.
 */
export function buildDashboardTimeSyncPacket(
  options: DashboardSyncOptions = {},
  seq = 0,
): Uint8Array {
  const date = options.date ?? new Date();
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Dashboard sync date must be a valid Date instance.');
  }

  const utcMs = date.getTime();
  const localOffsetMs = -date.getTimezoneOffset() * 60_000;
  const localMs = utcMs + localOffsetMs;
  const localSec = Math.floor(localMs / 1000) >>> 0;

  const weatherIcon =
    typeof options.weatherIcon === 'number' && Number.isFinite(options.weatherIcon)
      ? Math.max(0, Math.min(255, Math.round(options.weatherIcon)))
      : 0;
  const temp =
    typeof options.temperature === 'number' && Number.isFinite(options.temperature)
      ? Math.max(-128, Math.min(127, Math.round(options.temperature)))
      : 0;

  const packet = new Uint8Array(22);
  const view = new DataView(packet.buffer);
  packet[0] = OPCODE.DASHBOARD_SYNC;
  packet[1] = 0x16;
  packet[2] = 0x00;
  packet[3] = seq & 0xff;
  packet[4] = 0x01;
  view.setUint32(5, localSec, true);
  view.setBigInt64(9, BigInt(Math.trunc(localMs)), true);
  packet[17] = weatherIcon & 0xff;
  view.setInt8(18, temp);
  packet[19] = options.temperatureUnit === 'fahrenheit' ? 0x01 : 0x00;
  packet[20] = options.timeFormat === '12h' ? 0x01 : 0x00;
  packet[21] = 0x02;
  return packet;
}

/** Builds `0x0B` head-up wake angle packet (`0..60` degrees). */
export function buildHeadUpAnglePacket(angle: number): Uint8Array {
  if (!Number.isFinite(angle)) {
    throw new RangeError('Head-up angle must be a finite number.');
  }
  const clamped = Math.max(0, Math.min(60, Math.round(angle)));
  return new Uint8Array([OPCODE.HEADUP_ANGLE, clamped, 0x01]);
}

/** Builds `0x08` persistent head-up display mode packet (`'dashboard'` or `'none'`). */
export function buildHeadUpModePacket(mode: HeadUpMode): Uint8Array {
  const value = HEADUP_MODE_BYTE[mode];
  if (value === undefined) {
    throw new RangeError(`Invalid head-up mode: ${String(mode)}. Expected 'dashboard' or 'none'.`);
  }
  return new Uint8Array([OPCODE.HEADUP_MODE, 0x06, 0x00, 0x00, 0x03, value]);
}

/** Builds `0x26 0x06` persistent double-tap action packet. */
export function buildDoubleTapActionPacket(action: DoubleTapAction, seq = 0): Uint8Array {
  const value = DOUBLE_TAP_ACTION_BYTE[action];
  if (value === undefined) {
    throw new RangeError(`Invalid double-tap action: ${String(action)}.`);
  }
  return new Uint8Array([OPCODE.SETTINGS, 0x06, 0x00, seq & 0xff, 0x05, value]);
}

/** Builds `0x27` wear detection toggle packet. */
export function buildWearDetectionPacket(enabled: boolean): Uint8Array {
  return new Uint8Array([OPCODE.WEAR_DETECTION, enabled ? 0x01 : 0x00]);
}

/** Builds `0x0E` microphone control packet (`0x01` enable, `0x00` disable). */
export function buildMicControlPacket(enabled: boolean): Uint8Array {
  return new Uint8Array([OPCODE.MIC_CONTROL, enabled ? 0x01 : 0x00]);
}

/** Builds `0x50` master-only dashboard-state probe sent before opening a live `0x52` session. */
export function buildLiveTextDashboardProbePacket(): Uint8Array {
  return new Uint8Array([OPCODE.DASHBOARD_STATE, 0x06, 0x00, 0x00, 0x01, 0x01]);
}

/** Builds `0x52` live-streaming text initialization packet. */
export function buildLiveTextInitPacket(): Uint8Array {
  return new Uint8Array([OPCODE.LIVE_TEXT, 0x06, 0x00, 0x00, 0x01, 0x01]);
}

/** Builds `0x53` live-streaming text session keepalive packet (resets firmware 30s timeout). */
export function buildLiveTextKeepalivePacket(seq = 0): Uint8Array {
  return new Uint8Array([OPCODE.LIVE_TEXT_KEEPALIVE, 0x06, 0x00, seq & 0xff, 0x03, 0x00]);
}

/**
 * Builds the 2-packet `0x52` live streaming update (line 1 marker + line 2 visible window).
 * Keeps only the trailing `visibleRows` (default `3`) wrapped lines at `charsPerLine` (default `43`)
 * so text scrolls smoothly upward on the glasses display.
 */
export function buildLiveTextPackets(
  text: string,
  seq = 0,
  options: LiveTextOptions = {},
): { packets: Uint8Array[]; nextSeq: number; visibleText: string } {
  const charsPerLine =
    typeof options.charsPerLine === 'number' && Number.isFinite(options.charsPerLine) && options.charsPerLine >= 1
      ? Math.floor(options.charsPerLine)
      : 43;
  const visibleRows =
    typeof options.visibleRows === 'number' && Number.isFinite(options.visibleRows) && options.visibleRows >= 1
      ? Math.floor(options.visibleRows)
      : 3;
  const flags = (options.flags ?? 0x00) & 0xff;

  const wrapped = wrapLines(text, charsPerLine);
  const visibleLines = wrapped.slice(-visibleRows);
  const visibleText = visibleLines.join('\n');
  const textBytes = truncateUtf8(visibleText, 480);

  const s1 = seq & 0xff;
  const s2 = (seq + 1) & 0xff;
  const line1Packet = new Uint8Array([
    OPCODE.LIVE_TEXT,
    0x0e,
    0x00,
    s1,
    0x02,
    0x02,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
    0x00,
    0x0a,
    0x0a,
  ]);

  const total2 = 13 + textBytes.length;
  const line2Packet = new Uint8Array(total2);
  line2Packet[0] = OPCODE.LIVE_TEXT;
  line2Packet[1] = total2 & 0xff;
  line2Packet[2] = (total2 >> 8) & 0xff;
  line2Packet[3] = s2;
  line2Packet[4] = 0x02;
  line2Packet[5] = 0x02;
  line2Packet[6] = 0x00;
  line2Packet[7] = 0x02;
  line2Packet[8] = 0x00;
  line2Packet[9] = flags;
  line2Packet[10] = 0x00;
  line2Packet[11] = 0x00;
  line2Packet.set(textBytes, 12);
  line2Packet[total2 - 1] = 0x0a;

  return {
    packets: [line1Packet, line2Packet],
    nextSeq: (seq + 2) & 0xff,
    visibleText,
  };
}

function appendTlv(out: number[], tag: number, value: string, maxBytes: number): void {
  const bytes = truncateUtf8(value, maxBytes);
  out.push(tag & 0xff, bytes.length & 0xff, ...bytes);
}

/** Builds `0x06 sub 0x03` dashboard calendar/schedule widget packet (up to 8 records). */
export function buildDashboardSchedulePacket(
  records: DashboardScheduleItem[],
  options: DashboardWidgetOptions = {},
  seq = 0,
): Uint8Array {
  const safeRecords = records.slice(0, 8);
  const displayMode = (options.displayMode ?? 0) & 0xff;
  const area = (options.area ?? 0) & 0xff;
  const body: number[] = [
    seq & 0xff,
    0x03,
    0x01,
    0x00,
    0x01,
    0x00,
    displayMode,
    area,
    0x03,
    safeRecords.length & 0xff,
  ];
  for (const record of safeRecords) {
    appendTlv(body, 0x01, record.title ?? '', 64);
    appendTlv(body, 0x02, record.time ?? '', 32);
    appendTlv(body, 0x03, record.location ?? '', 64);
  }
  const total = 3 + body.length;
  const packet = new Uint8Array(total);
  packet[0] = OPCODE.DASHBOARD_SYNC;
  packet[1] = total & 0xff;
  packet[2] = (total >> 8) & 0xff;
  packet.set(body, 3);
  return packet;
}

/** Builds `0x06 sub 0x04` dashboard stocks widget packet (up to 4 items). */
export function buildDashboardStocksPacket(
  items: DashboardStockItem[],
  options: DashboardWidgetOptions = {},
  seq = 0,
): Uint8Array {
  const safeItems = items.slice(0, 4);
  const displayMode = (options.displayMode ?? 0) & 0xff;
  const area = (options.area ?? 0) & 0xff;
  const body: number[] = [
    seq & 0xff,
    0x04,
    0x01,
    0x00,
    0x01,
    0x00,
    displayMode,
    area,
    0x02,
    safeItems.length & 0xff,
  ];
  for (const item of safeItems) {
    appendTlv(body, 0x01, item.code ?? '', 32);
    appendTlv(body, 0x02, item.company ?? '', 64);
    appendTlv(body, 0x03, item.price ?? '', 16);
    appendTlv(body, 0x04, item.change ?? '', 16);
    appendTlv(body, 0x05, item.rate ?? '', 16);
  }
  const total = 3 + body.length;
  const packet = new Uint8Array(total);
  packet[0] = OPCODE.DASHBOARD_SYNC;
  packet[1] = total & 0xff;
  packet[2] = (total >> 8) & 0xff;
  packet.set(body, 3);
  return packet;
}

/** Builds `0x06 sub 0x06` dashboard layout mode packet (`dispMode`, `area`). */
export function buildDashboardLayoutPacket(displayMode: number, area = 0, seq = 0): Uint8Array {
  return new Uint8Array([
    OPCODE.DASHBOARD_SYNC,
    0x07,
    0x00,
    seq & 0xff,
    0x06,
    displayMode & 0xff,
    area & 0xff,
  ]);
}

/**
 * Builds `0x07` native firmware countdown timer packet (`0x07 <u32 LE seconds> <enable>`).
 * Note: firmware 1.6.6 draws corrupted digits on `0x07`; `createCountdownHeader()` is recommended for legible text countdowns.
 */
export function buildHardwareCountdownPacket(seconds: number, enabled = true): Uint8Array {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError('Countdown seconds must be a non-negative finite number.');
  }
  const secs = Math.min(0xffffffff, Math.floor(seconds)) >>> 0;
  const packet = new Uint8Array(6);
  packet[0] = OPCODE.COUNTDOWN_TIMER;
  new DataView(packet.buffer).setUint32(1, secs, true);
  packet[5] = enabled ? 0x01 : 0x00;
  return packet;
}

/** Builds `0x4F` notification auto-display dwell-time configuration packet. */
export function buildNotificationAutoDisplayPacket(mode: number, staySeconds = 5): Uint8Array {
  if (!Number.isFinite(mode) || !Number.isFinite(staySeconds)) {
    throw new RangeError('Notification auto-display parameters must be finite numbers.');
  }
  const safeStay = Math.max(0, Math.min(255, Math.round(staySeconds)));
  return new Uint8Array([OPCODE.NOTIFICATION_AUTO_DISPLAY, mode & 0xff, safeStay]);
}

/** Builds `0x26 sub 0x07` long-press enable/disable configuration packet. */
export function buildLongPressEnablePacket(enabled: boolean, seq = 0): Uint8Array {
  return new Uint8Array([OPCODE.SETTINGS, 0x06, 0x00, seq & 0xff, 0x07, enabled ? 0x01 : 0x00]);
}

/** Builds `0x26 sub 0x08` head-up mic disable toggle packet (`disabled=true` prevents dashboard mic auto-start). */
export function buildHeadUpMicDisablePacket(disabled: boolean, seq = 0): Uint8Array {
  return new Uint8Array([OPCODE.SETTINGS, 0x06, 0x00, seq & 0xff, 0x08, disabled ? 0x01 : 0x00]);
}

/** Builds `0x47` Bluetooth unpair command. Requires charging-case pairing sequence to re-pair. */
export function buildUnpairPacket(): Uint8Array {
  return new Uint8Array([OPCODE.UNPAIR]);
}

/** Builds `0x29` brightness + auto-brightness readback query packet. */
export function buildBrightnessQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.BRIGHTNESS_QUERY]);
}

/** Builds `0x3B` display height/depth readback query packet. */
export function buildDisplayPositionQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.DISPLAY_POSITION_QUERY]);
}

/** Builds `0x39` per-lens system status readback query packet. */
export function buildSystemStatusQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.SYSTEM_STATUS_QUERY]);
}

/** Builds `0x33` (glasses SN) or `0x34` (device SN) serial number readback query packet. */
export function buildSerialNumberQueryPacket(kind: 'glasses' | 'device' = 'glasses'): Uint8Array {
  return new Uint8Array([kind === 'device' ? OPCODE.DEVICE_SN_QUERY : OPCODE.GLASSES_SN_QUERY]);
}

/** Builds `0x3F <sub>` hardware setting readback query packet. */
export function buildHardwareSettingQueryPacket(sub: HardwareSettingSub): Uint8Array {
  const code = typeof sub === 'number' ? sub : HARDWARE_SETTING_SUB[sub];
  if (typeof code !== 'number' || !Number.isFinite(code)) {
    throw new RangeError(`Invalid hardware setting sub-command: ${String(sub)}.`);
  }
  return new Uint8Array([OPCODE.HARDWARE_SETTING_QUERY, code & 0xff]);
}

/** Builds `0x2C <platform>` device info + firmware version + battery readback query (`1` Android, `2` iOS). */
export function buildDeviceInfoQueryPacket(platform: 'android' | 'ios' = 'android'): Uint8Array {
  return new Uint8Array([OPCODE.BATTERY, platform === 'ios' ? 0x02 : 0x01]);
}

/** Builds a single-byte readback query packet (for opcodes in `0x29..0x3E`). */
export function buildReadbackQueryPacket(opcode: number): Uint8Array {
  if (!Number.isFinite(opcode)) {
    throw new RangeError('Readback opcode must be a finite number.');
  }
  return new Uint8Array([opcode & 0xff]);
}

function frameNavPacket(body: number[]): Uint8Array {
  const total = 3 + body.length;
  const packet = new Uint8Array(total);
  packet[0] = OPCODE.NAVIGATION;
  packet[1] = total & 0xff;
  packet[2] = (total >> 8) & 0xff;
  packet.set(body, 3);
  return packet;
}

export function buildNavInitPacket(seq: number): Uint8Array {
  return frameNavPacket([seq & 0xff, 0x00, 0x01]);
}

export function buildNavSyncPacket(seq: number): Uint8Array {
  return frameNavPacket([seq & 0xff, 0x04, 0x01]);
}

export function buildNavExitPacket(seq: number): Uint8Array {
  return frameNavPacket([seq & 0xff, 0x05, 0x01]);
}

export function buildNavArrivedPacket(seq: number, prompt = 'Arrived', status = 2): Uint8Array {
  const promptBytes = truncateUtf8(prompt, 63);
  return frameNavPacket([seq & 0xff, 0x06, status & 0xff, ...promptBytes]);
}

function resolveNavDirectionByte(direction: NavigationDirection): number {
  if (typeof direction === 'number') {
    if (!Number.isFinite(direction)) {
      throw new RangeError('Navigation direction code must be a finite number.');
    }
    return direction & 0xff;
  }
  const mapped = NAVIGATION_DIRECTION_BYTE[direction];
  if (mapped === undefined) {
    throw new RangeError(`Unknown navigation direction: ${String(direction)}.`);
  }
  return mapped;
}

/** Builds `0x0A` `TRIP_STATUS` packet with firmware-bounded NUL-terminated UTF-8 fields. */
export function buildNavTripStatusPacket(seq: number, info: NavigationInfo): Uint8Array {
  const dirByte = resolveNavDirectionByte(info.direction);
  const x = typeof info.x === 'number' && Number.isFinite(info.x) ? Math.max(0, Math.min(0xffff, Math.round(info.x))) : 244;
  const y = typeof info.y === 'number' && Number.isFinite(info.y) ? Math.max(0, Math.min(0xffff, Math.round(info.y))) : 68;

  const timeBytes = truncateUtf8(info.timeRemaining ?? '', 23);
  const distBytes = truncateUtf8(info.distanceRemaining ?? '', 23);
  const roadBytes = truncateUtf8(info.roadName ?? '', 63);
  const turnBytes = truncateUtf8(info.turnDistance ?? '', 23);
  const speedBytes = truncateUtf8(info.speed ?? '', 23);

  return frameNavPacket([
    seq & 0xff,
    0x01,
    dirByte,
    x & 0xff,
    (x >> 8) & 0xff,
    y & 0xff,
    (y >> 8) & 0xff,
    ...timeBytes,
    0x00,
    ...distBytes,
    0x00,
    ...roadBytes,
    0x00,
    ...turnBytes,
    0x00,
    ...speedBytes,
    0x00,
  ]);
}

/** Generates RLE zero-filled mini-map (4,624 zero bytes = 1 packet). */
export function buildNavBlankMiniMap(): Uint8Array {
  const out: number[] = [];
  for (let remaining = 4624; remaining > 0; remaining -= 255) {
    out.push(remaining > 255 ? 255 : remaining, 0x00);
  }
  return new Uint8Array(out);
}

/** Generates raw 16,592-byte zeroed panoramic map payload for blank navigation sessions. */
export function buildNavBlankPanoramicMap(): Uint8Array {
  return new Uint8Array(16592);
}

/** Builds `0x0A` `MAP_OVERVIEW` (`0x02`) packets in 185-byte chunks (1-based `idx16`). */
export function buildNavMiniMapPackets(
  seqStart: number,
  wireBytes: Uint8Array,
): { packets: Uint8Array[]; nextSeq: number } {
  const totalChunks = Math.max(1, Math.ceil(wireBytes.length / NAV_MAP_CHUNK_BYTES));
  const packets: Uint8Array[] = [];
  let seq = seqStart & 0xff;
  for (let i = 0; i < totalChunks; i++) {
    const start = i * NAV_MAP_CHUNK_BYTES;
    const chunk = wireBytes.subarray(start, Math.min(start + NAV_MAP_CHUNK_BYTES, wireBytes.length));
    const idx = i + 1;
    packets.push(
      frameNavPacket([
        seq,
        0x02,
        totalChunks & 0xff,
        (totalChunks >> 8) & 0xff,
        idx & 0xff,
        (idx >> 8) & 0xff,
        ...chunk,
      ]),
    );
    seq = (seq + 1) & 0xff;
  }
  return { packets, nextSeq: seq };
}

/** Builds `0x0A` `PANORAMIC_MAP` (`0x03`) packets in 185-byte chunks (1-based `idx16`). */
export function buildNavPanoramicPackets(
  seqStart: number,
  wireBytes: Uint8Array,
): { packets: Uint8Array[]; nextSeq: number } {
  const totalChunks = Math.max(1, Math.ceil(wireBytes.length / NAV_MAP_CHUNK_BYTES));
  const packets: Uint8Array[] = [];
  let seq = seqStart & 0xff;
  for (let i = 0; i < totalChunks; i++) {
    const start = i * NAV_MAP_CHUNK_BYTES;
    const chunk = wireBytes.subarray(start, Math.min(start + NAV_MAP_CHUNK_BYTES, wireBytes.length));
    const idx = i + 1;
    packets.push(
      frameNavPacket([
        seq,
        0x03,
        totalChunks & 0xff,
        (totalChunks >> 8) & 0xff,
        idx & 0xff,
        (idx >> 8) & 0xff,
        0x00,
        ...chunk,
      ]),
    );
    seq = (seq + 1) & 0xff;
  }
  return { packets, nextSeq: seq };
}

const READBACK_GENERIC_OPCODES = new Set<number>([
  0x2a,
  0x2d,
  0x2e,
  0x32,
  0x35,
  0x36,
  0x37,
  0x38,
  0x3a,
  0x3c,
  0x3d,
  0x3e,
]);

function toHexString(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function decodeAsciiSerial(bytes: Uint8Array): string {
  const chars: string[] = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x00) break;
    if (b >= 0x20 && b <= 0x7e) chars.push(String.fromCharCode(b));
  }
  return chars.join('').trim();
}

export type DecodedDeviceInfo = {
  masterFirmware: string;
  slaveFirmware: string;
  bleFirmware: string;
  raw: Uint8Array;
};

export type DecodedInboundEvent =
  | { type: 'tap'; side: ArmSide; count: 1 | 2 | 3 }
  | { type: 'longPressStart'; side: ArmSide }
  | { type: 'longPressEnd'; side: ArmSide }
  | { type: 'doubleTapAction'; side: ArmSide }
  | {
      type: 'quickNotePress';
      side: ArmSide;
      seq: number;
      variant: 'single' | 'list';
      records: QuickNoteReleaseRecord[];
    }
  | { type: 'headTilt'; side: ArmSide; direction: 'up' | 'down' }
  | { type: 'wearState'; side: ArmSide; worn: boolean }
  | { type: 'caseState'; side: ArmSide; docked: boolean; lidOpen: boolean }
  | { type: 'chargingState'; side: ArmSide; charging: boolean }
  | { type: 'caseChargingState'; side: ArmSide; charging: boolean }
  | { type: 'caseBattery'; side: ArmSide; percent: number }
  | { type: 'battery'; side: ArmSide; percent: number; deviceInfo?: DecodedDeviceInfo }
  | { type: 'silentMode'; side: ArmSide; enabled: boolean }
  | { type: 'brightness'; side: ArmSide; level: number; auto?: boolean }
  | { type: 'displayPosition'; side: ArmSide; height: number; depth: number; raw: Uint8Array }
  | { type: 'systemStatus'; side: ArmSide; idle: boolean; screenId: number; raw: Uint8Array }
  | { type: 'serialNumber'; side: ArmSide; kind: 'glasses' | 'device'; serial: string; raw: Uint8Array }
  | { type: 'hardwareSetting'; side: ArmSide; sub: number; value: number }
  | { type: 'readback'; side: ArmSide; opcode: number; payload: Uint8Array }
  | { type: 'audioData'; side: ArmSide; seq: number; data: Uint8Array }
  | { type: 'ack'; side: ArmSide; opcode: number; ok: boolean };

/** Translates raw NUS RX notifications into high-level events. */
export function decodeInboundPacket(side: ArmSide, data: Uint8Array): DecodedInboundEvent | null {
  if (data.length < 2) return null;
  const [opcode, sub] = data;

  if (opcode === OPCODE.MIC_AUDIO && data.length >= 3) {
    return { type: 'audioData', side, seq: sub, data: data.slice(2) };
  }

  if (opcode === OPCODE.BMP_CRC && data.length >= 6 && (data[5] === OPCODE.ACK_SUCCESS || data[5] === 0xca)) {
    return { type: 'ack', side, opcode, ok: data[5] === OPCODE.ACK_SUCCESS };
  }

  if (opcode === OPCODE.TOUCH_EVENT) {
    switch (sub) {
      case 0x00: return { type: 'tap', side, count: 2 };
      case 0x01: return { type: 'tap', side, count: 1 };
      case 0x02: return { type: 'headTilt', side, direction: 'up' };
      case 0x03: return { type: 'headTilt', side, direction: 'down' };
      case 0x04:
      case 0x05: return { type: 'tap', side, count: 3 };
      case 0x06: return { type: 'wearState', side, worn: true };
      case 0x07: return { type: 'wearState', side, worn: false };
      case 0x08: return { type: 'caseState', side, docked: true, lidOpen: true };
      case 0x09: return { type: 'chargingState', side, charging: data.length >= 3 ? data[2] !== 0 : true };
      case 0x0a:
        return data.length >= 3 && data[2] <= 100
          ? { type: 'battery', side, percent: data[2] }
          : null;
      case 0x0b: return { type: 'caseState', side, docked: true, lidOpen: false };
      case 0x0e: return { type: 'caseChargingState', side, charging: data.length >= 3 ? data[2] !== 0 : true };
      case 0x0f:
        return data.length >= 3 && data[2] <= 100
          ? { type: 'caseBattery', side, percent: data[2] }
          : null;
      case 0x12:
        return data.length >= 3
          ? { type: 'brightness', side, level: data[2] }
          : null;
      case 0x17: return { type: 'longPressStart', side };
      case 0x18: return { type: 'longPressEnd', side };
      case 0x20: return { type: 'doubleTapAction', side };
      default: return null;
    }
  }

  if (opcode === OPCODE.QUICK_NOTE_RELEASE && data.length >= 7) {
    const frameLen = data[1];
    const seq = data[3] ?? 0;
    if (frameLen === 0x0f && data.length >= 15) {
      const slice = data.slice(7, 15);
      return {
        type: 'quickNotePress',
        side,
        seq,
        variant: 'single',
        records: [{ slot: 1, timestamp: 0, uidHex: toHexString(slice), raw: slice }],
      };
    }
    const count = data[5] ?? 0;
    const records: QuickNoteReleaseRecord[] = [];
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < count; i += 1) {
      const offset = 6 + i * 9;
      if (offset + 9 > data.length) break;
      records.push({
        slot: data[offset],
        timestamp: view.getUint32(offset + 1, true),
        uidHex: toHexString(data.subarray(offset + 5, offset + 9)),
        raw: data.slice(offset + 1, offset + 9),
      });
    }
    return { type: 'quickNotePress', side, seq, variant: 'list', records };
  }

  if (opcode === OPCODE.BRIGHTNESS_QUERY && data.length >= 4 && sub === 0x65) {
    return { type: 'brightness', side, level: data[2], auto: data[3] !== 0 };
  }

  if (opcode === OPCODE.BATTERY && data.length >= 3 && sub === 0x66) {
    if (data[2] > 100) return null;
    const deviceInfo: DecodedDeviceInfo | undefined =
      data.length >= 15
        ? {
            masterFirmware: `${data[7]}.${data[8]}.${data[9]}`,
            slaveFirmware: `${data[10]}.${data[11]}.${data[12]}`,
            bleFirmware: `${data[13]}.${data[14]}`,
            raw: data.slice(),
          }
        : undefined;
    return { type: 'battery', side, percent: data[2], ...(deviceInfo ? { deviceInfo } : {}) };
  }

  if (opcode === OPCODE.SILENT_MODE_QUERY && data.length >= 3 && sub === 0x69) {
    if (data[2] === 0x0c || data[2] === 0x0a) {
      return { type: 'silentMode', side, enabled: data[2] === 0x0c };
    }
    return null;
  }

  if ((opcode === OPCODE.GLASSES_SN_QUERY || opcode === OPCODE.DEVICE_SN_QUERY) && data.length >= 3) {
    const startIdx = sub === OPCODE.ACK_SUCCESS || sub === 0x66 || sub === 0x65 ? 2 : 1;
    const serial = decodeAsciiSerial(data.subarray(startIdx));
    if (!serial) return null;
    return {
      type: 'serialNumber',
      side,
      kind: opcode === OPCODE.DEVICE_SN_QUERY ? 'device' : 'glasses',
      serial,
      raw: data.slice(),
    };
  }

  if (opcode === OPCODE.SYSTEM_STATUS_QUERY && data.length >= 2) {
    return {
      type: 'systemStatus',
      side,
      idle: sub === 0x00,
      screenId: sub,
      raw: data.slice(),
    };
  }

  if (opcode === OPCODE.DISPLAY_POSITION_QUERY && data.length >= 3) {
    const hasPrefix =
      data.length >= 4 && (sub === OPCODE.ACK_SUCCESS || sub === 0x65 || sub === 0x66 || sub === 0x69);
    const height = hasPrefix ? data[2] : data[1];
    const depth = hasPrefix ? data[3] : data[2];
    return {
      type: 'displayPosition',
      side,
      height,
      depth,
      raw: data.slice(),
    };
  }

  if (opcode === OPCODE.HARDWARE_SETTING_QUERY && data.length >= 4 && data[2] === OPCODE.ACK_SUCCESS) {
    return {
      type: 'hardwareSetting',
      side,
      sub: data[1],
      value: data[3],
    };
  }

  if (READBACK_GENERIC_OPCODES.has(opcode)) {
    return { type: 'readback', side, opcode, payload: data.slice() };
  }

  if (sub === OPCODE.ACK_SUCCESS || sub === 0xca) {
    return { type: 'ack', side, opcode, ok: sub === OPCODE.ACK_SUCCESS };
  }

  return null;
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Matches live speech recognition text against wrapped teleprompter lines,
 * scanning strictly forward from `currentIndex` to track speaker progress without jumping back.
 */
export function matchTeleprompterProgress(
  spokenText: string,
  lines: readonly string[],
  currentIndex: number,
  options: { lookaheadLines?: number; minMatchWords?: number } = {},
): number {
  if (!lines.length || !spokenText.trim()) return Math.max(0, currentIndex);
  const spokenWords = normalizeWords(spokenText);
  if (!spokenWords.length) return Math.max(0, currentIndex);

  const start = Math.max(0, Math.min(lines.length - 1, Math.floor(currentIndex)));
  const lookahead = options.lookaheadLines ?? 8;
  const minMatchWords = options.minMatchWords ?? 2;
  const end = Math.min(lines.length - 1, start + Math.max(0, lookahead));
  const tailWords = spokenWords.slice(-8);

  let bestIdx = start;
  let bestScore = 0;

  for (let idx = start; idx <= end; idx += 1) {
    const lineWords = normalizeWords(lines[idx] ?? '');
    if (!lineWords.length) continue;

    // Count ordered word matches from the trailing spoken window into the candidate line.
    let lineCursor = 0;
    let orderedHits = 0;
    let consecutive = 0;
    let maxConsecutive = 0;
    let lastMatchLinePos = -2;

    for (const word of tailWords) {
      let foundAt = -1;
      for (let li = lineCursor; li < lineWords.length; li += 1) {
        if (lineWords[li] === word) {
          foundAt = li;
          break;
        }
      }
      if (foundAt !== -1) {
        orderedHits += 1;
        consecutive = foundAt === lastMatchLinePos + 1 ? consecutive + 1 : 1;
        if (consecutive > maxConsecutive) maxConsecutive = consecutive;
        lastMatchLinePos = foundAt;
        lineCursor = foundAt + 1;
      }
    }

    const singleDistinctiveHit =
      lineWords.length <= 2 &&
      orderedHits === 1 &&
      tailWords.some((w) => w.length >= 5 && lineWords.includes(w));

    if (orderedHits < minMatchWords && !singleDistinctiveHit) continue;

    // Prefer exact/closer forward progress; penalize distant jumps unless clearly stronger.
    const distancePenalty = (idx - start) * 0.25;
    const score = orderedHits * 2 + maxConsecutive - distancePenalty;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}

const TELEPROMPTER_MAX_BYTES = 512;
const TELEPROMPTER_CHUNK_BYTES = 170;

function frameTeleprompterChunkedPackets(
  actionId: number,
  b9: number,
  b10: number,
  b11: number,
  text: string,
  seq = 0,
  timestampMs = Date.now(),
): Uint8Array[] {
  const safeBytes = truncateUtf8(text, TELEPROMPTER_MAX_BYTES);
  const chunks = safeBytes.length > 0 ? chunkUtf8Bytes(safeBytes, TELEPROMPTER_CHUNK_BYTES) : [new Uint8Array(0)];
  const totalChunks = chunks.length;

  return chunks.map((chunk, i) => {
    const chunkIdx = i + 1;
    const isFinal = chunkIdx === totalChunks;
    const totalLen = 12 + chunk.length + (isFinal ? 8 : 0);
    const packet = new Uint8Array(totalLen);
    const view = new DataView(packet.buffer);
    packet[0] = OPCODE.TELEPROMPTER;
    view.setUint16(1, totalLen, true);
    packet[3] = seq & 0xff;
    packet[4] = actionId & 0xff;
    view.setUint16(5, totalChunks, true);
    view.setUint16(7, chunkIdx, true);
    packet[9] = b9 & 0xff;
    packet[10] = b10 & 0xff;
    packet[11] = b11 & 0xff;
    packet.set(chunk, 12);
    if (isFinal) {
      view.setBigInt64(12 + chunk.length, BigInt(Math.trunc(timestampMs)), true);
    }
    return packet;
  });
}

/**
 * Builds `0x09 sub 0x01` native firmware teleprompter init packet(s).
 * Supports up to 512 UTF-8 bytes of visible text chunked safely across BLE packets.
 */
export function buildTeleprompterInitPackets(
  text: string,
  options: {
    mode?: TeleprompterWorkMode;
    countdownSeconds?: number;
    progressPercent?: number;
    timestampMs?: number;
  } = {},
  seq = 0,
): Uint8Array[] {
  const countdown = Number.isFinite(options.countdownSeconds)
    ? Math.max(0, Math.min(60, Math.round(options.countdownSeconds!)))
    : 0;
  const progress = Number.isFinite(options.progressPercent)
    ? Math.max(0, Math.min(100, Math.round(options.progressPercent!)))
    : 0;
  const modeByte = TELEPROMPTER_MODE_BYTE[options.mode ?? 'manual'] & 0x0f;
  return frameTeleprompterChunkedPackets(
    0x01,
    countdown,
    modeByte,
    progress,
    text,
    seq,
    options.timestampMs ?? Date.now(),
  );
}

/** Builds `0x09 sub 0x02` 16-byte position / progress update packet. */
export function buildTeleprompterPositionPacket(
  progressPercent: number,
  markPosition = 0,
  seq = 0,
  timestampMs = Date.now(),
): Uint8Array {
  const progress = Number.isFinite(progressPercent)
    ? Math.max(0, Math.min(100, Math.round(progressPercent)))
    : 0;
  const mark = Number.isFinite(markPosition)
    ? Math.max(0, Math.min(0xffff, Math.floor(markPosition)))
    : 0;
  const packet = new Uint8Array(16);
  const view = new DataView(packet.buffer);
  packet[0] = OPCODE.TELEPROMPTER;
  view.setUint16(1, 16, true);
  packet[3] = seq & 0xff;
  packet[4] = 0x02;
  packet[5] = progress;
  view.setUint16(6, mark, true);
  view.setBigInt64(8, BigInt(Math.trunc(timestampMs)), true);
  return packet;
}

/** Builds `0x09 sub 0x03` (or `0x07` highlight) native teleprompter text update packet(s). */
export function buildTeleprompterTextPackets(
  text: string,
  options: NativeTeleprompterUpdateOptions & { timestampMs?: number } = {},
  seq = 0,
): Uint8Array[] {
  const progress = Number.isFinite(options.progressPercent)
    ? Math.max(0, Math.min(100, Math.round(options.progressPercent!)))
    : 0;
  const mark = Number.isFinite(options.markPosition)
    ? Math.max(0, Math.min(0xffff, Math.floor(options.markPosition!)))
    : 0;
  return frameTeleprompterChunkedPackets(
    options.highlight ? 0x07 : 0x03,
    progress,
    mark & 0xff,
    (mark >> 8) & 0xff,
    text,
    seq,
    options.timestampMs ?? Date.now(),
  );
}

/** Builds `0x09 sub 0x05` native teleprompter exit packet. */
export function buildTeleprompterExitPacket(seq = 0): Uint8Array {
  return new Uint8Array([OPCODE.TELEPROMPTER, 0x06, 0x00, seq & 0xff, 0x05, 0x01]);
}

/** Builds `0x25 sub 0x04` native teleprompter app-sync keepalive packet. */
export function buildTeleprompterSyncPacket(seq = 0): Uint8Array {
  return new Uint8Array([OPCODE.HEARTBEAT, 0x06, 0x00, seq & 0xff, 0x04, 0x00]);
}
