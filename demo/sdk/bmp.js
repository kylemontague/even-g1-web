export const G1_BMP_WIDTH = 576;
export const G1_BMP_HEIGHT = 136;
export const G1_BMP_HEADER_BYTES = 62;
export const G1_BMP_ROW_BYTES = G1_BMP_WIDTH / 8; // 72 bytes per row
export const G1_BMP_TOTAL_BYTES = G1_BMP_HEADER_BYTES + G1_BMP_ROW_BYTES * G1_BMP_HEIGHT; // 9854 bytes
export const DEFAULT_BMP_PADDING = 12;
export const DEFAULT_BMP_OFFSET_Y = 12;
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();
/** Computes standard IEEE 802.3 / CRC32-XZ checksum (unsigned 32-bit integer). */
export function crc32(data) {
    let crc = 0xffffffff;
    for (let i = 0; i < data.length; i++) {
        crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}
/** Validates whether `data` is a 576x136 1-bit monochrome BMP with a 62-byte header. */
export function isValidG1Bmp(data) {
    if (data.length !== G1_BMP_TOTAL_BYTES)
        return false;
    if (data[0] !== 0x42 || data[1] !== 0x4d)
        return false;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const pixelOffset = view.getUint32(10, true);
    const width = view.getInt32(18, true);
    const height = view.getInt32(22, true);
    const bpp = view.getUint16(28, true);
    return pixelOffset === G1_BMP_HEADER_BYTES && width === G1_BMP_WIDTH && Math.abs(height) === G1_BMP_HEIGHT && bpp === 1;
}
function clampByte(value, fallback) {
    if (value === undefined || !Number.isFinite(value))
        return fallback;
    return Math.max(0, Math.min(255, Math.round(value)));
}
/**
 * Encodes an RGBA pixel buffer (must match `576x136`) into an Even G1 1-bit monochrome BMP.
 * Rows are packed bottom-up with MSB-first pixel ordering and a standard 62-byte BMP header.
 */
export function encodeMonochromeBmp(rgba, width, height, options = {}) {
    if (width !== G1_BMP_WIDTH || height !== G1_BMP_HEIGHT) {
        throw new RangeError(`Expected ${G1_BMP_WIDTH}x${G1_BMP_HEIGHT} RGBA buffer, received ${width}x${height}.`);
    }
    if (rgba.length < width * height * 4) {
        throw new RangeError(`RGBA buffer too short: expected at least ${width * height * 4} bytes, received ${rgba.length}.`);
    }
    const threshold = clampByte(options.threshold, 128);
    const alphaThreshold = clampByte(options.alphaThreshold, 128);
    const dither = options.dither ?? 'floyd-steinberg';
    const invert = options.invert === true;
    const rawOffsetY = options.offsetY ?? 0;
    const offsetY = Number.isFinite(rawOffsetY)
        ? Math.max(-height, Math.min(height, Math.round(rawOffsetY)))
        : 0;
    const luminance = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
        const srcY = y - offsetY;
        for (let x = 0; x < width; x++) {
            let lum = 0;
            if (srcY >= 0 && srcY < height) {
                const p = (srcY * width + x) * 4;
                const alpha = rgba[p + 3];
                lum =
                    alpha < alphaThreshold
                        ? 0
                        : (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) * (alpha / 255);
            }
            if (invert) {
                lum = 255 - lum;
            }
            luminance[y * width + x] = lum;
        }
    }
    const out = new Uint8Array(G1_BMP_TOTAL_BYTES);
    const view = new DataView(out.buffer);
    const pixelBytes = G1_BMP_ROW_BYTES * G1_BMP_HEIGHT;
    // BITMAPFILEHEADER (14 bytes)
    out[0] = 0x42; // 'B'
    out[1] = 0x4d; // 'M'
    view.setUint32(2, G1_BMP_TOTAL_BYTES, true);
    view.setUint32(10, G1_BMP_HEADER_BYTES, true);
    // BITMAPINFOHEADER (40 bytes)
    view.setUint32(14, 40, true);
    view.setInt32(18, G1_BMP_WIDTH, true);
    view.setInt32(22, G1_BMP_HEIGHT, true); // Positive height = bottom-up row order
    view.setUint16(26, 1, true); // Planes
    view.setUint16(28, 1, true); // 1 bit per pixel
    view.setUint32(30, 0, true); // BI_RGB (uncompressed)
    view.setUint32(34, pixelBytes, true);
    // 2-color palette (8 bytes) matching Even G1 firmware & EvenDemoApp assets:
    // index 0 = lit (white/waveguide on), index 1 = dark (black/waveguide off)
    out[54] = 0xff;
    out[55] = 0xff;
    out[56] = 0xff;
    out[57] = 0x00;
    out[58] = 0x00;
    out[59] = 0x00;
    out[60] = 0x00;
    out[61] = 0x00;
    for (let y = 0; y < height; y++) {
        const rowStart = y * width;
        const bmpRowOffset = G1_BMP_HEADER_BYTES + (height - 1 - y) * G1_BMP_ROW_BYTES;
        for (let x = 0; x < width; x++) {
            const idx = rowStart + x;
            const oldVal = luminance[idx];
            const lit = oldVal >= threshold ? 1 : 0;
            // Dark pixel maps to palette index 1; lit pixel remains 0 (palette index 0).
            if (lit === 0) {
                out[bmpRowOffset + (x >> 3)] |= 1 << (7 - (x & 7));
            }
            if (dither === 'floyd-steinberg') {
                const err = oldVal - (lit === 1 ? 255 : 0);
                if (x + 1 < width) {
                    luminance[idx + 1] += err * (7 / 16);
                }
                if (y + 1 < height) {
                    const nextRow = idx + width;
                    if (x > 0) {
                        luminance[nextRow - 1] += err * (3 / 16);
                    }
                    luminance[nextRow] += err * (5 / 16);
                    if (x + 1 < width) {
                        luminance[nextRow + 1] += err * (1 / 16);
                    }
                }
            }
        }
    }
    return out;
}
/** Decodes a 576x136 1-bit Even G1 BMP back into an RGBA pixel buffer (useful for HUD canvas previewing). */
export function decodeG1BmpToRgba(bmp, onColor = [164, 244, 193], offColor = [4, 20, 12]) {
    if (!isValidG1Bmp(bmp)) {
        throw new RangeError('Invalid Even G1 576x136 1-bit BMP.');
    }
    const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
    const rawHeight = view.getInt32(22, true);
    const topDown = rawHeight < 0;
    const zeroIsOn = bmp[54] + bmp[55] + bmp[56] >= bmp[58] + bmp[59] + bmp[60];
    const rgba = new Uint8ClampedArray(G1_BMP_WIDTH * G1_BMP_HEIGHT * 4);
    for (let y = 0; y < G1_BMP_HEIGHT; y++) {
        const fileRow = topDown ? y : G1_BMP_HEIGHT - 1 - y;
        const rowOffset = G1_BMP_HEADER_BYTES + fileRow * G1_BMP_ROW_BYTES;
        for (let x = 0; x < G1_BMP_WIDTH; x++) {
            const bit = (bmp[rowOffset + (x >> 3)] >> (7 - (x & 7))) & 1;
            const isOn = zeroIsOn ? bit === 0 : bit === 1;
            const color = isOn ? onColor : offColor;
            const p = (y * G1_BMP_WIDTH + x) * 4;
            rgba[p] = color[0];
            rgba[p + 1] = color[1];
            rgba[p + 2] = color[2];
            rgba[p + 3] = 255;
        }
    }
    return rgba;
}
function isRgbaImageLike(source) {
    if (!source || typeof source !== 'object')
        return false;
    const candidate = source;
    return (typeof candidate.width === 'number' &&
        typeof candidate.height === 'number' &&
        (candidate.data instanceof Uint8ClampedArray || candidate.data instanceof Uint8Array));
}
function createScratchCanvas() {
    if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(G1_BMP_WIDTH, G1_BMP_HEIGHT);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx)
            return { canvas, ctx };
    }
    if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = G1_BMP_WIDTH;
        canvas.height = G1_BMP_HEIGHT;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (ctx)
            return { canvas, ctx };
    }
    throw new Error('2D canvas rendering context is required to convert images into 576x136 G1 BMP.');
}
function clampSignedInt(value, min, max, fallback) {
    if (value === undefined || !Number.isFinite(value))
        return fallback;
    return Math.max(min, Math.min(max, Math.round(value)));
}
function computeDrawRect(srcWidth, srcHeight, fit, padding = 0, offsetY = 0) {
    const safePad = clampSignedInt(padding, 0, 48, 0);
    const safeOffsetY = clampSignedInt(offsetY, -G1_BMP_HEIGHT, G1_BMP_HEIGHT, 0);
    const availW = Math.max(1, G1_BMP_WIDTH - safePad * 2);
    const availH = Math.max(1, G1_BMP_HEIGHT - safePad * 2);
    if (fit === 'stretch' || srcWidth <= 0 || srcHeight <= 0) {
        return { dx: safePad, dy: safePad + safeOffsetY, dw: availW, dh: availH };
    }
    const scaleX = availW / srcWidth;
    const scaleY = availH / srcHeight;
    const scale = fit === 'cover' ? Math.max(scaleX, scaleY) : Math.min(scaleX, scaleY);
    const dw = srcWidth * scale;
    const dh = srcHeight * scale;
    const dx = safePad + (availW - dw) / 2;
    const dy = safePad + (availH - dh) / 2 + safeOffsetY;
    return { dx, dy, dw, dh };
}
function getSourceDimensions(source) {
    if ('naturalWidth' in source) {
        return { width: source.naturalWidth || source.width, height: source.naturalHeight || source.height };
    }
    return { width: source.width, height: source.height };
}
async function waitForImageReady(img) {
    if (typeof img.decode === 'function') {
        await img.decode();
        return;
    }
    if (img.complete)
        return;
    await new Promise((resolve, reject) => {
        const onLoad = () => {
            cleanup();
            resolve();
        };
        const onError = () => {
            cleanup();
            reject(new Error('Failed to load HTMLImageElement for G1 BMP conversion.'));
        };
        const cleanup = () => {
            img.removeEventListener('load', onLoad);
            img.removeEventListener('error', onError);
        };
        img.addEventListener('load', onLoad);
        img.addEventListener('error', onError);
    });
}
/**
 * Converts a raw 1-bit BMP buffer, RGBA image buffer, canvas, `HTMLImageElement`, or `ImageBitmap`
 * into a 9,854-byte Even G1 576x136 1-bit monochrome BMP.
 */
export async function imageToG1Bmp(source, options = {}) {
    if (source instanceof Uint8Array) {
        if (!isValidG1Bmp(source)) {
            throw new RangeError(`Raw BMP buffer must be a valid ${G1_BMP_WIDTH}x${G1_BMP_HEIGHT} 1-bit BMP (${G1_BMP_TOTAL_BYTES} bytes).`);
        }
        return source.slice();
    }
    const padding = clampSignedInt(options.padding, 0, 48, DEFAULT_BMP_PADDING);
    const offsetY = clampSignedInt(options.offsetY, -G1_BMP_HEIGHT, G1_BMP_HEIGHT, DEFAULT_BMP_OFFSET_Y);
    if (isRgbaImageLike(source)) {
        const canCanvasResize = (typeof OffscreenCanvas !== 'undefined' || typeof document !== 'undefined') &&
            typeof ImageData !== 'undefined';
        if (source.width === G1_BMP_WIDTH &&
            source.height === G1_BMP_HEIGHT &&
            (padding === 0 || !canCanvasResize)) {
            return encodeMonochromeBmp(source.data, G1_BMP_WIDTH, G1_BMP_HEIGHT, {
                ...options,
                offsetY,
            });
        }
        const { ctx } = createScratchCanvas();
        if (typeof ImageData === 'undefined') {
            throw new Error('ImageData is required to resize non-576x136 RGBA buffers.');
        }
        const tempCanvas = typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(source.width, source.height)
            : Object.assign(document.createElement('canvas'), {
                width: source.width,
                height: source.height,
            });
        const tempCtx = tempCanvas.getContext('2d');
        if (!tempCtx || !('putImageData' in tempCtx)) {
            throw new Error('Failed to obtain temporary 2D context for image resizing.');
        }
        const clamped = new Uint8ClampedArray(source.data.length);
        clamped.set(source.data);
        tempCtx.putImageData(new ImageData(clamped, source.width, source.height), 0, 0);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, G1_BMP_WIDTH, G1_BMP_HEIGHT);
        const { dx, dy, dw, dh } = computeDrawRect(source.width, source.height, options.fit ?? 'contain', padding, offsetY);
        ctx.drawImage(tempCanvas, dx, dy, dw, dh);
        const resized = ctx.getImageData(0, 0, G1_BMP_WIDTH, G1_BMP_HEIGHT);
        return encodeMonochromeBmp(resized.data, G1_BMP_WIDTH, G1_BMP_HEIGHT, {
            ...options,
            offsetY: 0,
        });
    }
    if (typeof HTMLImageElement !== 'undefined' && source instanceof HTMLImageElement) {
        await waitForImageReady(source);
    }
    const { width, height } = getSourceDimensions(source);
    const { ctx } = createScratchCanvas();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, G1_BMP_WIDTH, G1_BMP_HEIGHT);
    const { dx, dy, dw, dh } = computeDrawRect(width, height, options.fit ?? 'contain', padding, offsetY);
    ctx.drawImage(source, dx, dy, dw, dh);
    const imageData = ctx.getImageData(0, 0, G1_BMP_WIDTH, G1_BMP_HEIGHT);
    return encodeMonochromeBmp(imageData.data, G1_BMP_WIDTH, G1_BMP_HEIGHT, {
        ...options,
        offsetY: 0,
    });
}
