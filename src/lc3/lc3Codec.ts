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

interface Lc3Exports {
  memory: WebAssembly.Memory;
  __heap_base: WebAssembly.Global;
  lc3_frame_samples(dtUs: number, srHz: number): number;
  lc3_delay_samples(dtUs: number, srHz: number): number;
  lc3_decoder_size(dtUs: number, srHz: number): number;
  lc3_encoder_size(dtUs: number, srHz: number): number;
  lc3_setup_decoder(dtUs: number, srHz: number, srPcmHz: number, mem: number): number;
  lc3_setup_encoder(dtUs: number, srHz: number, srPcmHz: number, mem: number): number;
  lc3_decode(
    decoder: number,
    input: number,
    nbytes: number,
    format: number,
    pcm: number,
    stride: number,
  ): number;
  lc3_encode(
    encoder: number,
    format: number,
    pcm: number,
    stride: number,
    nbytes: number,
    out: number,
  ): number;
}

export const LC3_PCM_FORMAT_S16 = 0;
export const LC3_PCM_FORMAT_FLOAT = 3;

let cachedModulePromise: Promise<WebAssembly.Module> | null = null;

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function loadModule(): Promise<WebAssembly.Module> {
  if (!cachedModulePromise) {
    cachedModulePromise = WebAssembly.compile(base64ToBytes(LC3_WASM_BASE64));
  }
  return cachedModulePromise;
}

export interface Lc3CodecConfig {
  /** PCM sample rate in Hz (bitstream sr_hz). Defaults to 16000. */
  sampleRateHz?: number;
  /** LC3 frame duration in microseconds (2500, 5000, 7500 or 10000). Defaults to 10000. */
  frameDurationUs?: number;
  /** Encoded frame size in bytes. Defaults to 20 (Even G1 16 kbps @ 16 kHz, 10 ms). */
  frameBytes?: number;
}

export interface ResolvedLc3Config {
  sampleRateHz: number;
  frameDurationUs: number;
  frameBytes: number;
}

export function resolveLc3Config(config: Lc3CodecConfig = {}): ResolvedLc3Config {
  const sampleRateHz = config.sampleRateHz ?? 16000;
  const frameDurationUs = config.frameDurationUs ?? 10000;
  const frameBytes = config.frameBytes ?? 20;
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
  readonly exports: Lc3Exports;

  private heapPtr: number;

  constructor(module: WebAssembly.Module) {
    const instance = new WebAssembly.Instance(module);
    this.exports = instance.exports as unknown as Lc3Exports;
    this.heapPtr = Number(this.exports.__heap_base.value);
  }

  private ensureCapacity(bytes: number): void {
    const memory = this.exports.memory;
    let end = this.heapPtr + bytes;
    while (end > memory.buffer.byteLength) {
      memory.grow(1);
      end = this.heapPtr + bytes;
    }
  }

  alloc(bytes: number, align = 16): number {
    const aligned = Math.ceil(this.heapPtr / align) * align;
    this.heapPtr = aligned + bytes;
    this.ensureCapacity(0);
    return aligned;
  }

  writeBytes(offset: number, bytes: Uint8Array): void {
    new Uint8Array(this.exports.memory.buffer, offset, bytes.length).set(bytes);
  }

  readBytes(offset: number, length: number): Uint8Array {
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
abstract class Lc3CodecBase {
  readonly config: ResolvedLc3Config;
  /** PCM samples per frame (`lc3_frame_samples`), resolved on init. */
  frameSamples = 0;
  /** Algorithmic delay in samples (`lc3_delay_samples`). */
  delaySamples = 0;

  /** Resolves once the wasm instance is initialised and ready to decode. */
  readonly ready: Promise<void>;

  protected context!: Lc3Context;

  constructor(config: Lc3CodecConfig = {}) {
    this.config = resolveLc3Config(config);
    this.ready = this.init();
  }

  private async init(): Promise<void> {
    const module = await loadModule();
    const context = new Lc3Context(module);
    const { frameDurationUs, sampleRateHz } = this.config;
    this.frameSamples = context.exports.lc3_frame_samples(frameDurationUs, sampleRateHz);
    this.delaySamples = context.exports.lc3_delay_samples(frameDurationUs, sampleRateHz);
    this.initContext(context);
    this.context = context;
  }

  protected abstract initContext(context: Lc3Context): void;
}

/**
 * Stateful LC3 decoder. Feed exactly `frameBytes` per call; each call yields
 * `frameSamples` float32 PCM samples. `conceal()` performs packet loss
 * concealment from the decoder state without input data.
 */
export class Lc3Decoder extends Lc3CodecBase {
  private decoderPtr = 0;
  private framePtr = 0;
  private outputPtr = 0;

  protected initContext(context: Lc3Context): void {
    const size = context.exports.lc3_decoder_size(
      this.config.frameDurationUs,
      this.config.sampleRateHz,
    );
    const mem = context.alloc(size);
    this.outputPtr = context.alloc(this.frameSamples * 4);
    this.framePtr = context.alloc(this.config.frameBytes);
    this.decoderPtr = context.exports.lc3_setup_decoder(
      this.config.frameDurationUs,
      this.config.sampleRateHz,
      0,
      mem,
    );
  }

  /**
   * Decodes one LC3 frame to float32 PCM in [-1, 1]. Returns the status code
   * alongside the samples: `status < 0` means the frame was rejected.
   */
  async decode(frame: Uint8Array): Promise<{ status: number; samples: Float32Array }> {
    await this.ready;
    if (frame.length !== this.config.frameBytes) {
      throw new Error(`LC3 frame must be exactly ${this.config.frameBytes} bytes`);
    }
    const { exports } = this.context;
    this.context.writeBytes(this.framePtr, frame);
    const status = exports.lc3_decode(
      this.decoderPtr,
      this.framePtr,
      this.config.frameBytes,
      LC3_PCM_FORMAT_FLOAT,
      this.outputPtr,
      1,
    );
    if (status < 0) {
      return { status, samples: new Float32Array(this.frameSamples) };
    }
    return {
      status,
      samples: new Float32Array(
        exports.memory.buffer.slice(this.outputPtr, this.outputPtr + this.frameSamples * 4),
      ),
    };
  }

  /** Packet-loss concealment: synthetic samples decoded from decoder state. */
  async conceal(): Promise<Float32Array> {
    await this.ready;
    const { exports } = this.context;
    const status = exports.lc3_decode(
      this.decoderPtr,
      0,
      this.config.frameBytes,
      LC3_PCM_FORMAT_FLOAT,
      this.outputPtr,
      1,
    );
    if (status < 0) {
      return new Float32Array(this.frameSamples);
    }
    return new Float32Array(
      exports.memory.buffer.slice(this.outputPtr, this.outputPtr + this.frameSamples * 4),
    );
  }
}

/**
 * Stateful LC3 encoder producing `frameBytes` frames from `frameSamples`
 * int16 PCM samples. Exposed for round-trip testing and tooling.
 */
export class Lc3Encoder extends Lc3CodecBase {
  private encoderPtr = 0;
  private inputPtr = 0;
  private outputPtr = 0;

  protected initContext(context: Lc3Context): void {
    const size = context.exports.lc3_encoder_size(
      this.config.frameDurationUs,
      this.config.sampleRateHz,
    );
    const mem = context.alloc(size);
    this.inputPtr = context.alloc(this.frameSamples * 2);
    this.outputPtr = context.alloc(this.config.frameBytes);
    this.encoderPtr = context.exports.lc3_setup_encoder(
      this.config.frameDurationUs,
      this.config.sampleRateHz,
      0,
      mem,
    );
  }

  /** Encodes one frame of int16 PCM. Returns null on rejection. */
  async encode(pcm: Int16Array): Promise<Uint8Array | null> {
    await this.ready;
    if (pcm.length !== this.frameSamples) {
      throw new Error(`LC3 encoder input must be exactly ${this.frameSamples} samples`);
    }
    const { exports } = this.context;
    new Int16Array(exports.memory.buffer, this.inputPtr, this.frameSamples).set(pcm);
    const status = exports.lc3_encode(
      this.encoderPtr,
      LC3_PCM_FORMAT_S16,
      this.inputPtr,
      1,
      this.config.frameBytes,
      this.outputPtr,
    );
    if (status < 0) return null;
    return this.context.readBytes(this.outputPtr, this.config.frameBytes);
  }
}
