import type { ArmSide, TextDisplayMode } from './types.js';

export const NUS_SERVICE_UUID = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_TX_CHAR_UUID = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // Write to glasses
export const NUS_RX_CHAR_UUID = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // Notify from glasses

export const OPCODE = {
  BRIGHTNESS: 0x01,
  SILENT_MODE: 0x03,
  CLEAR_EXIT: 0x18,
  HEARTBEAT: 0x25,
  BATTERY: 0x2c,
  SEND_TEXT: 0x4e,
  TOUCH_EVENT: 0xf5,
  ACK_SUCCESS: 0xc9,
} as const;

export const SCREEN_MODE_BYTE: Record<TextDisplayMode, number> = {
  streaming: 0x31,
  interactive: 0x51,
  static: 0x71,
};

const MAX_TEXT_CHUNK_BYTES = 180;
const encoder = new TextEncoder();

/** Infer arm side from standard Even G1 advertisement names (e.g. "Even G1_42_L_1A2B"). */
export function detectSideFromName(name?: string): ArmSide | null {
  if (!name) return null;
  if (/_L_/i.test(name) || name.endsWith('_L')) return 'left';
  if (/_R_/i.test(name) || name.endsWith('_R')) return 'right';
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
  const chunks: Uint8Array[] = [];

  if (bytes.length === 0) {
    chunks.push(new Uint8Array(0));
  } else {
    let offset = 0;
    while (offset < bytes.length) {
      let end = Math.min(offset + MAX_TEXT_CHUNK_BYTES, bytes.length);
      if (end < bytes.length) {
        // Back off from UTF-8 continuation bytes (10xxxxxx) so multi-byte characters stay intact.
        while (end > offset && (bytes[end] & 0xc0) === 0x80) {
          end -= 1;
        }
        if (end === offset) {
          end = Math.min(offset + MAX_TEXT_CHUNK_BYTES, bytes.length);
        }
      }
      chunks.push(bytes.slice(offset, end));
      offset = end;
    }
  }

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

export function buildBatteryQueryPacket(): Uint8Array {
  return new Uint8Array([OPCODE.BATTERY, 0x01]);
}

export type DecodedInboundEvent =
  | { type: 'tap'; side: ArmSide; count: 1 | 2 | 3 }
  | { type: 'longPressStart'; side: ArmSide }
  | { type: 'longPressEnd'; side: ArmSide }
  | { type: 'headTilt'; side: ArmSide; direction: 'up' | 'down' }
  | { type: 'wearState'; side: ArmSide; worn: boolean }
  | { type: 'battery'; side: ArmSide; percent: number }
  | { type: 'ack'; side: ArmSide; opcode: number; ok: boolean };

/** Translates raw NUS RX notifications into high-level events. */
export function decodeInboundPacket(side: ArmSide, data: Uint8Array): DecodedInboundEvent | null {
  if (data.length < 2) return null;
  const [opcode, sub] = data;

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
      case 0x17: return { type: 'longPressStart', side };
      case 0x18: return { type: 'longPressEnd', side };
      default: return null;
    }
  }

  if (opcode === OPCODE.BATTERY && data.length >= 3 && sub === 0x66) {
    if (data[2] > 100) return null;
    return { type: 'battery', side, percent: data[2] };
  }

  if (sub === OPCODE.ACK_SUCCESS || sub === 0xca) {
    return { type: 'ack', side, opcode, ok: sub === OPCODE.ACK_SUCCESS };
  }

  return null;
}
