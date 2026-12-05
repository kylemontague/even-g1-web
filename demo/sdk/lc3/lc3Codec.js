/**
 * Low-level WASM bindings for the vendored liblc3 codec
 * (https://github.com/google/liblc3, Apache-2.0).
 *
 * The module is freestanding (no imports, no libc), so linear memory is
 * managed here with a bump allocator starting at `__heap_base`. All buffers
 * are allocated once up front; codec state lives for the lifetime of the
 * owning `Lc3Decoder` / `Lc3Encoder` instance.
 */
import { LC3_WASM_BASE64 } from './lc3WasmBase64.js';
export const LC3_PCM_FORMAT_S16 = 0;
export const LC3_PCM_FORMAT_FLOAT = 3;
let cachedModulePromise = null;
function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}
function loadModule() {
    if (!cachedModulePromise) {
        cachedModulePromise = WebAssembly.compile(base64ToBytes(LC3_WASM_BASE64));
    }
    return cachedModulePromise;
}
export function resolveLc3Config(config = {}) {
    const sampleRateHz = config.sampleRateHz ?? 16000;
    const frameDurationUs = config.frameDurationUs ?? 10000;
    const frameBytes = config.frameBytes ?? 200;
    if (!Number.isInteger(sampleRateHz) || sampleRateHz <= 0) {
        throw new Error(`Invalid LC3 sample rate: ${sampleRateHz}`);
    }
    if (![2500, 5000, 7500, 10000].includes(frameDurationUs)) {
        throw new Error(`Invalid LC3 frame duration: ${frameDurationUs}us`);
    }
    if (!Number.isInteger(frameBytes) || frameBytes < 20 || frameBytes > 400) {
        throw new Error(`Invalid LC3 frame size: ${frameBytes} bytes`);
    }
    return { sampleRateHz, frameDurationUs, frameBytes };
}
/**
 * One wasm instance per context, with its own linear memory. Freestanding
 * module: allocations come from a bump region starting at `__heap_base`.
 */
class Lc3Context {
    exports;
    heapPtr;
    constructor(module) {
        const instance = new WebAssembly.Instance(module);
        this.exports = instance.exports;
        this.heapPtr = Number(this.exports.__heap_base.value);
    }
    ensureCapacity(bytes) {
        const memory = this.exports.memory;
        let end = this.heapPtr + bytes;
        while (end > memory.buffer.byteLength) {
            memory.grow(1);
            end = this.heapPtr + bytes;
        }
    }
    alloc(bytes, align = 16) {
        const aligned = Math.ceil(this.heapPtr / align) * align;
        this.heapPtr = aligned + bytes;
        this.ensureCapacity(0);
        return aligned;
    }
    writeBytes(offset, bytes) {
        new Uint8Array(this.exports.memory.buffer, offset, bytes.length).set(bytes);
    }
    readBytes(offset, length) {
        return new Uint8Array(this.exports.memory.buffer.slice(offset, offset + length));
    }
}
/** `lc3_decode` return codes. */
export const LC3_DECODE_OK = 0;
/** Decoded with packet loss concealment instead of valid bitstream data. */
export const LC3_DECODE_PLC = 1;
/** Wrong parameters (frame size / config mismatch). */
export const LC3_DECODE_ERROR = -1;
/** Base class owning one wasm context with pre-allocated buffers. */
class Lc3CodecBase {
    config;
    /** PCM samples per frame (`lc3_frame_samples`), resolved on init. */
    frameSamples = 0;
    /** Algorithmic delay in samples (`lc3_delay_samples`). */
    delaySamples = 0;
    /** Resolves once the wasm instance is initialised and ready to decode. */
    ready;
    context;
    constructor(config = {}) {
        this.config = resolveLc3Config(config);
        this.ready = this.init();
    }
    async init() {
        const module = await loadModule();
        const context = new Lc3Context(module);
        const { frameDurationUs, sampleRateHz } = this.config;
        this.frameSamples = context.exports.lc3_frame_samples(frameDurationUs, sampleRateHz);
        this.delaySamples = context.exports.lc3_delay_samples(frameDurationUs, sampleRateHz);
        this.initContext(context);
        this.context = context;
    }
}
/**
 * Stateful LC3 decoder. Feed exactly `frameBytes` per call; each call yields
 * `frameSamples` float32 PCM samples. `conceal()` performs packet loss
 * concealment from the decoder state without input data.
 */
export class Lc3Decoder extends Lc3CodecBase {
    decoderPtr = 0;
    framePtr = 0;
    outputPtr = 0;
    initContext(context) {
        const size = context.exports.lc3_decoder_size(this.config.frameDurationUs, this.config.sampleRateHz);
        const mem = context.alloc(size);
        this.outputPtr = context.alloc(this.frameSamples * 4);
        this.framePtr = context.alloc(this.config.frameBytes);
        this.decoderPtr = context.exports.lc3_setup_decoder(this.config.frameDurationUs, this.config.sampleRateHz, 0, mem);
    }
    /**
     * Decodes one LC3 frame to float32 PCM in [-1, 1]. Returns the status code
     * alongside the samples: `status < 0` means the frame was rejected.
     */
    async decode(frame) {
        await this.ready;
        if (frame.length !== this.config.frameBytes) {
            throw new Error(`LC3 frame must be exactly ${this.config.frameBytes} bytes`);
        }
        const { exports } = this.context;
        this.context.writeBytes(this.framePtr, frame);
        const status = exports.lc3_decode(this.decoderPtr, this.framePtr, this.config.frameBytes, LC3_PCM_FORMAT_FLOAT, this.outputPtr, 1);
        if (status < 0) {
            return { status, samples: new Float32Array(this.frameSamples) };
        }
        return {
            status,
            samples: new Float32Array(exports.memory.buffer.slice(this.outputPtr, this.outputPtr + this.frameSamples * 4)),
        };
    }
    /** Packet-loss concealment: synthetic samples decoded from decoder state. */
    async conceal() {
        await this.ready;
        const { exports } = this.context;
        const status = exports.lc3_decode(this.decoderPtr, 0, this.config.frameBytes, LC3_PCM_FORMAT_FLOAT, this.outputPtr, 1);
        if (status < 0) {
            return new Float32Array(this.frameSamples);
        }
        return new Float32Array(exports.memory.buffer.slice(this.outputPtr, this.outputPtr + this.frameSamples * 4));
    }
}
/**
 * Stateful LC3 encoder producing `frameBytes` frames from `frameSamples`
 * int16 PCM samples. Exposed for round-trip testing and tooling.
 */
export class Lc3Encoder extends Lc3CodecBase {
    encoderPtr = 0;
    inputPtr = 0;
    outputPtr = 0;
    initContext(context) {
        const size = context.exports.lc3_encoder_size(this.config.frameDurationUs, this.config.sampleRateHz);
        const mem = context.alloc(size);
        this.inputPtr = context.alloc(this.frameSamples * 2);
        this.outputPtr = context.alloc(this.config.frameBytes);
        this.encoderPtr = context.exports.lc3_setup_encoder(this.config.frameDurationUs, this.config.sampleRateHz, 0, mem);
    }
    /** Encodes one frame of int16 PCM. Returns null on rejection. */
    async encode(pcm) {
        await this.ready;
        if (pcm.length !== this.frameSamples) {
            throw new Error(`LC3 encoder input must be exactly ${this.frameSamples} samples`);
        }
        const { exports } = this.context;
        new Int16Array(exports.memory.buffer, this.inputPtr, this.frameSamples).set(pcm);
        const status = exports.lc3_encode(this.encoderPtr, LC3_PCM_FORMAT_S16, this.inputPtr, 1, this.config.frameBytes, this.outputPtr);
        if (status < 0)
            return null;
        return this.context.readBytes(this.outputPtr, this.config.frameBytes);
    }
}
