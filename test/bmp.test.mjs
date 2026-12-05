import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BMP_OFFSET_Y,
  DEFAULT_BMP_PADDING,
  G1_BMP_HEADER_BYTES,
  G1_BMP_HEIGHT,
  G1_BMP_ROW_BYTES,
  G1_BMP_TOTAL_BYTES,
  G1_BMP_WIDTH,
  crc32,
  decodeG1BmpToRgba,
  encodeMonochromeBmp,
  imageToG1Bmp,
  isValidG1Bmp,
} from '../dist/bmp.js';

test('crc32 matches standard IEEE 802.3 / CRC32-XZ check vector', () => {
  const bytes = new TextEncoder().encode('123456789');
  assert.equal(crc32(bytes), 0xcbf43926);
});

test('encodeMonochromeBmp writes a valid 576x136 1-bit bottom-up BMP header and pixels', () => {
  const rgba = new Uint8ClampedArray(G1_BMP_WIDTH * G1_BMP_HEIGHT * 4);
  // Top-left pixel (x=0, y=0) = opaque white (bit 0 in palette[0]=white) -> 0x7f in bottom BMP row
  rgba[0] = 255;
  rgba[1] = 255;
  rgba[2] = 255;
  rgba[3] = 255;
  // Bottom-right pixel (x=575, y=135) = opaque white (bit 0) -> 0xfe in row 0 of BMP
  const br = (135 * G1_BMP_WIDTH + 575) * 4;
  rgba[br] = 255;
  rgba[br + 1] = 255;
  rgba[br + 2] = 255;
  rgba[br + 3] = 255;

  const bmp = encodeMonochromeBmp(rgba, G1_BMP_WIDTH, G1_BMP_HEIGHT, { dither: 'none' });
  assert.equal(bmp.length, G1_BMP_TOTAL_BYTES);
  assert.equal(isValidG1Bmp(bmp), true);

  const view = new DataView(bmp.buffer);
  assert.equal(bmp[0], 0x42);
  assert.equal(bmp[1], 0x4d);
  assert.equal(view.getUint32(2, true), G1_BMP_TOTAL_BYTES);
  assert.equal(view.getUint32(10, true), G1_BMP_HEADER_BYTES);
  assert.equal(view.getInt32(18, true), G1_BMP_WIDTH);
  assert.equal(view.getInt32(22, true), G1_BMP_HEIGHT);
  assert.equal(view.getUint16(28, true), 1);
  // Palette matches Even G1 firmware polarity: index 0 = white, index 1 = black
  assert.deepEqual(Array.from(bmp.subarray(54, 58)), [0xff, 0xff, 0xff, 0x00]);
  assert.deepEqual(Array.from(bmp.subarray(58, 62)), [0x00, 0x00, 0x00, 0x00]);

  const topLeftBmpOffset = G1_BMP_HEADER_BYTES + (G1_BMP_HEIGHT - 1) * G1_BMP_ROW_BYTES;
  assert.equal(bmp[topLeftBmpOffset], 0x7f);
  const bottomRightBmpOffset = G1_BMP_HEADER_BYTES + G1_BMP_ROW_BYTES - 1;
  assert.equal(bmp[bottomRightBmpOffset], 0xfe);

  // Inverted round-trip check
  const inverted = encodeMonochromeBmp(rgba, G1_BMP_WIDTH, G1_BMP_HEIGHT, {
    dither: 'none',
    invert: true,
  });
  assert.equal(inverted[topLeftBmpOffset], 0x80);
  assert.equal(inverted[bottomRightBmpOffset], 0x01);

  const decoded = decodeG1BmpToRgba(bmp, [200, 210, 220], [1, 2, 3]);
  assert.equal(decoded[0], 200);
  assert.equal(decoded[4], 1);
  assert.equal(decoded[br], 200);
});

test('encodeMonochromeBmp handles Floyd-Steinberg dithering and imageToG1Bmp validates inputs', async () => {
  const grayRgba = new Uint8ClampedArray(G1_BMP_WIDTH * G1_BMP_HEIGHT * 4);
  for (let i = 0; i < G1_BMP_WIDTH * G1_BMP_HEIGHT; i++) {
    const p = i * 4;
    grayRgba[p] = 120;
    grayRgba[p + 1] = 120;
    grayRgba[p + 2] = 120;
    grayRgba[p + 3] = 255;
  }

  const dithered = await imageToG1Bmp({
    data: grayRgba,
    width: G1_BMP_WIDTH,
    height: G1_BMP_HEIGHT,
  });
  assert.equal(isValidG1Bmp(dithered), true);
  // 50% gray with Floyd-Steinberg produces a mix of on (0) and off (1) pixels rather than all-0xFF
  const litBytes = dithered.slice(G1_BMP_HEADER_BYTES).filter((b) => b !== 0xff).length;
  assert.ok(litBytes > 1000);

  // Defensive clone when passing valid raw BMP bytes
  const cloned = await imageToG1Bmp(dithered);
  assert.deepEqual(cloned, dithered);
  assert.notEqual(cloned.buffer, dithered.buffer);

  await assert.rejects(() => imageToG1Bmp(new Uint8Array(100)), RangeError);
  assert.throws(() => encodeMonochromeBmp(grayRgba, 100, 100), RangeError);
  assert.throws(() => encodeMonochromeBmp(new Uint8Array(10), G1_BMP_WIDTH, G1_BMP_HEIGHT), RangeError);
});

test('encodeMonochromeBmp offsetY shifts rows vertically with dark fill', () => {
  const rgba = new Uint8ClampedArray(G1_BMP_WIDTH * G1_BMP_HEIGHT * 4);
  // Paint row 0 completely white
  for (let x = 0; x < G1_BMP_WIDTH; x++) {
    const p = x * 4;
    rgba[p] = 255;
    rgba[p + 1] = 255;
    rgba[p + 2] = 255;
    rgba[p + 3] = 255;
  }

  const shiftedDown = encodeMonochromeBmp(rgba, G1_BMP_WIDTH, G1_BMP_HEIGHT, {
    dither: 'none',
    offsetY: 4,
  });
  const row0FileOffset = G1_BMP_HEADER_BYTES + (G1_BMP_HEIGHT - 1 - 0) * G1_BMP_ROW_BYTES;
  const row4FileOffset = G1_BMP_HEADER_BYTES + (G1_BMP_HEIGHT - 1 - 4) * G1_BMP_ROW_BYTES;
  // Original row 0 becomes dark (0xff) and row 4 becomes lit white (0x00)
  assert.equal(shiftedDown[row0FileOffset], 0xff);
  assert.equal(shiftedDown[row4FileOffset], 0x00);
});

test('imageToG1Bmp defaults to 12px padding and 12px offsetY and allows 0 override', async () => {
  assert.equal(DEFAULT_BMP_PADDING, 12);
  assert.equal(DEFAULT_BMP_OFFSET_Y, 12);

  const rgba = new Uint8ClampedArray(G1_BMP_WIDTH * G1_BMP_HEIGHT * 4);
  for (let x = 0; x < G1_BMP_WIDTH; x++) {
    const p = x * 4;
    rgba[p] = 255;
    rgba[p + 1] = 255;
    rgba[p + 2] = 255;
    rgba[p + 3] = 255;
  }

  const row0FileOffset = G1_BMP_HEADER_BYTES + (G1_BMP_HEIGHT - 1 - 0) * G1_BMP_ROW_BYTES;
  const row12FileOffset = G1_BMP_HEADER_BYTES + (G1_BMP_HEIGHT - 1 - 12) * G1_BMP_ROW_BYTES;

  const defaulted = await imageToG1Bmp(
    { data: rgba, width: G1_BMP_WIDTH, height: G1_BMP_HEIGHT },
    { dither: 'none' },
  );
  assert.equal(defaulted[row0FileOffset], 0xff);
  assert.equal(defaulted[row12FileOffset], 0x00);

  const fullBleed = await imageToG1Bmp(
    { data: rgba, width: G1_BMP_WIDTH, height: G1_BMP_HEIGHT },
    { dither: 'none', padding: 0, offsetY: 0 },
  );
  assert.equal(fullBleed[row0FileOffset], 0x00);
});
