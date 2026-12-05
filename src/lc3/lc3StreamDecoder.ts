/**
 * Streaming LC3-to-PCM decoder for the G1 microphone stream.
 *
 * Wraps `EvenG1Client.startMicrophone()` and turns the raw `0xF1` LC3
 * payloads into usable PCM while the stream is active:
 *
 *  - BLE notifications are byte-queued and only ever sliced at LC3 frame
 *    boundaries (frame bytes straddle chunk boundaries, so slicing at chunk
 *    boundaries feeds the decoder corrupt frames and clicks).
 *  - Notification `seq` gaps are detected; missing audio is concealed with
 *    liblc3 packet loss concealment and the frame stream is re-synchronised
 *    (a lost notification shifts the byte stream, since a notification's
 *    payload size is generally not a multiple of the frame size).
 *  - Decoded float32 samples are coalesced into fixed-duration chunks for
 *    downstream consumers such as speech-to-text.
 *
 * All codec parameters are configurable — the defaults reflect the verified
 * Even G1 stream parameters (16 kHz mono, 10 ms / 160 samples per frame,
 * 20 bytes per LC3 frame, 200-byte `0xF1` BLE notifications carrying
 * 10 frames / 100 ms each). Note that Even G1 firmware can stream near-silence
 * on `0x0E` if the glasses are sitting idle on the dashboard; opening a `0x4E`
 * display surface before `start()` (e.g. `showStaticText(..., { mode: 'streaming' })`)
 * wakes the microphone path at full gain.
 */

import type { EvenG1Client } from '../EvenG1Client.js';
import type { ArmSide, MicAudioChunk, MicStreamOptions } from '../types.js';
import {
  Lc3Decoder,
  LC3_DECODE_PLC,
  resolveLc3Config,
  type Lc3CodecConfig,
  type ResolvedLc3Config,
} from './lc3Codec.js';

/** PCM output format of the decoded stream. */
export type Lc3PcmFormat = 'float32' | 'int16';

/**
 * Error-handling policy of the stream decoder:
 *
 *  - `'raw'` (default) keeps decoding through an unrecoverable desync and
 *    reports `degraded: true`; consumers must decide what to do with the
 *    (unreliable) audio themselves.
 *  - `'assist'` treats the decoded signal as the product: once alignment is
 *    lost and cannot be restored, the decoder stops feeding misaligned data
 *    to the codec and emits packet-loss concealment instead (a smooth decay
 *    towards silence), optionally restarting the microphone stream to
 *    recover a clean frame boundary.
 */
export type Lc3StreamMode = 'raw' | 'assist';

export interface Lc3StreamDecoderConfig extends Lc3CodecConfig {
  /** PCM output format. Defaults to `'float32'`. */
  pcmFormat?: Lc3PcmFormat;
  /**
   * Target duration of emitted PCM chunks in milliseconds. `0` emits one
   * chunk per decoded frame. Defaults to 100.
   */
  chunkMs?: number;
  /**
   * Payload size in bytes of one BLE mic notification. The G1 streams a
   * continuous byte stream chunked at a fixed size (`200` bytes on `0xF1`,
   * i.e. 10 consecutive 20-byte LC3 frames = 100 ms), which allows exact
   * arithmetic re-synchronisation after a lost notification. Defaults to
   * 200. When the chunk size is unknown or not constant, frame alignment
   * cannot be restored after a loss and the controller reports
   * `degraded: true` until the mic is restarted.
   */
  notificationBytes?: number;
  /**
   * Maximum number of concealed frames per detected loss event. Defaults
   * to 20 (200 ms at the default frame duration).
   */
  maxPlcFrames?: number;
  /** Maximum byte-queue size during resync, in frames. Defaults to 40 (400 ms). */
  maxQueueFrames?: number;
  /**
   * Error-handling policy. Defaults to `'raw'` (current behaviour: decode
   * through desync and flag it). `'assist'` conceals through unrecoverable
   * desync instead of emitting misaligned audio, and can restart the mic
   * stream to recover. The other `restart*` options only apply in `'assist'`
   * mode.
   */
  mode?: Lc3StreamMode;
  /**
   * `'assist'` mode only. When a desync cannot be resolved, stop the mic and
   * start it again — a fresh stream is the only guaranteed re-alignment.
   * Defaults to `true`.
   */
  restartOnDesync?: boolean;
  /**
   * `'assist'` mode only. Minimum delay between mic restarts, so a hostile
   * RF environment cannot cause a restart loop. Defaults to 2000.
   */
  restartCooldownMs?: number;
  /**
   * `'assist'` mode only. Maximum number of automatic mic restarts per
   * stream; beyond this the decoder stays in concealment (silence) until
   * `stop()`. Defaults to 3.
   */
  maxRestarts?: number;
}

export interface Lc3PcmChunk {
  /** Decoded PCM samples (mono, `sampleRateHz`). */
  data: Float32Array | Int16Array;
  /** Stream-relative start time of this chunk, in milliseconds. */
  startMs: number;
  /** Stream-relative end time of this chunk, in milliseconds. */
  endMs: number;
}

export interface Lc3LossInfo {
  /**
   * `'lost'` for a reconcilable gap (PLC + arithmetic resync), `'desync'`
   * when frame alignment could not be restored.
   */
  reason: 'lost' | 'desync';
  /** Number of consecutive notification sequence numbers that went missing. */
  missingNotifications: number;
  /** Number of frames concealed with PLC for this loss event. */
  concealedFrames: number;
  /** Stream-relative time of the loss, in milliseconds. */
  timeMs: number;
}

export interface Lc3PcmObserver {
  onPcm: (chunk: Lc3PcmChunk) => void;
  onStateChange?: (active: boolean) => void;
  onLoss?: (info: Lc3LossInfo) => void;
  onError?: (error: Error) => void;
}

export interface Lc3PcmStreamController {
  readonly isActive: boolean;
  readonly side: ArmSide;
  /** LC3 frames decoded (including concealed ones). */
  readonly frameCount: number;
  /** Frames replaced with PLC concealment. */
  readonly concealedFrames: number;
  /** Notifications whose sequence numbers went missing. */
  readonly lostNotifications: number;
  /**
   * True when a loss could not be re-synchronised (unknown notification
   * size); decoded audio is unreliable until the mic stream restarts.
   */
  readonly degraded: boolean;
  /**
   * `'assist'` mode only: true while the decoder is latched in concealment
   * after an unrecoverable desync. Output decays to silence instead of
   * misaligned noise until the stream restarts (or `stop()` is called).
   */
  readonly misaligned: boolean;
  /** Number of automatic mic restarts performed (`'assist'` mode). */
  readonly restarts: number;
  subscribe(observer: Lc3PcmObserver | ((chunk: Lc3PcmChunk) => void)): () => void;
  /** Emits any coalesced PCM waiting below the chunk duration. */
  flush(): void;
  stop(): Promise<void>;
}

const DEFAULT_CHUNK_MS = 100;
const DEFAULT_MAX_PLC_FRAMES = 20;
const DEFAULT_MAX_QUEUE_FRAMES = 40;
const DEFAULT_RESTART_COOLDOWN_MS = 2000;
const DEFAULT_MAX_RESTARTS = 3;

function resolveMode(mode: Lc3StreamMode | undefined): Lc3StreamMode {
  if (mode === undefined) return 'raw';
  if (mode !== 'raw' && mode !== 'assist') {
    throw new Error(`Unknown LC3 stream mode: ${String(mode)}`);
  }
  return mode;
}
const DEFAULT_NOTIFICATION_BYTES = 200;

function normalizeObserver(
  obs: Lc3PcmObserver | ((chunk: Lc3PcmChunk) => void),
): Lc3PcmObserver {
  return typeof obs === 'function' ? { onPcm: obs } : obs;
}

/**
 * Growable byte queue used to reassemble LC3 frames from BLE notification
 * payloads of arbitrary size.
 */
class ByteQueue {
  private buffer: Uint8Array;
  private start = 0;
  private end = 0;

  constructor(initialCapacity: number) {
    this.buffer = new Uint8Array(initialCapacity);
  }

  get length(): number {
    return this.end - this.start;
  }

  push(bytes: Uint8Array): void {
    if (this.end + bytes.length > this.buffer.length) {
      const needed = this.length + bytes.length;
      let capacity = this.buffer.length * 2;
      while (capacity < needed) capacity *= 2;
      const next = new Uint8Array(capacity);
      next.set(this.buffer.subarray(this.start, this.end));
      this.end -= this.start;
      this.start = 0;
      this.buffer = next;
    }
    this.buffer.set(bytes, this.end);
    this.end += bytes.length;
  }

  /** Removes and returns up to `max` bytes from the front of the queue. */
  shift(max: number): Uint8Array {
    const count = Math.min(max, this.length);
    const out = this.buffer.slice(this.start, this.start + count);
    this.start += count;
    if (this.start === this.end) {
      this.start = 0;
      this.end = 0;
    }
    return out;
  }

  /** Drops `count` bytes from the front of the queue. */
  drop(count: number): void {
    this.start = Math.min(this.start + count, this.end);
    if (this.start === this.end) {
      this.start = 0;
      this.end = 0;
    }
  }

  clear(): void {
    this.start = 0;
    this.end = 0;
  }
}

export interface Lc3StreamResolvedConfig extends ResolvedLc3Config {
  pcmFormat: Lc3PcmFormat;
  chunkMs: number;
  maxPlcFrames: number;
  maxQueueFrames: number;
  notificationBytes: number | null;
  mode: Lc3StreamMode;
  restartOnDesync: boolean;
  restartCooldownMs: number;
  maxRestarts: number;
}

export class Lc3StreamDecoder {
  readonly config: Lc3StreamResolvedConfig;

  private readonly client: EvenG1Client;
  private decoder: Lc3Decoder | null = null;
  private queue: ByteQueue | null = null;
  private controller: Lc3PcmStreamController | null = null;

  constructor(client: EvenG1Client, config: Lc3StreamDecoderConfig = {}) {
    this.client = client;
    this.config = {
      ...resolveLc3Config(config),
      pcmFormat: config.pcmFormat ?? 'float32',
      chunkMs: config.chunkMs ?? DEFAULT_CHUNK_MS,
      maxPlcFrames: config.maxPlcFrames ?? DEFAULT_MAX_PLC_FRAMES,
      maxQueueFrames: config.maxQueueFrames ?? DEFAULT_MAX_QUEUE_FRAMES,
      notificationBytes:
        config.notificationBytes === undefined
          ? DEFAULT_NOTIFICATION_BYTES
          : config.notificationBytes,
      mode: resolveMode(config.mode),
      restartOnDesync: config.restartOnDesync ?? true,
      restartCooldownMs: config.restartCooldownMs ?? DEFAULT_RESTART_COOLDOWN_MS,
      maxRestarts: config.maxRestarts ?? DEFAULT_MAX_RESTARTS,
    };
    if (this.config.restartCooldownMs < 0) {
      throw new Error('restartCooldownMs must be >= 0');
    }
    if (this.config.maxRestarts < 0) {
      throw new Error('maxRestarts must be >= 0');
    }
  }

  /**
   * Opens the glasses microphone via `startMicrophone()` and returns a
   * controller whose observers receive decoded PCM chunks.
   */
  async start(
    observer?: Lc3PcmObserver | ((chunk: Lc3PcmChunk) => void),
    options: MicStreamOptions = {},
  ): Promise<Lc3PcmStreamController> {
    if (this.controller?.isActive) {
      throw new Error('LC3 stream decoder is already active');
    }
    const decoder = new Lc3Decoder(this.config);
    await decoder.ready;
    this.decoder = decoder;

    const observers = new Set<Lc3PcmObserver>();
    if (observer) observers.add(normalizeObserver(observer));

    let active = true;
    let side: ArmSide = options.side ?? 'right';
    let frameCount = 0;
    let concealedFrames = 0;
    let lostNotifications = 0;

    const maxQueueBytes = Math.max(
      this.config.frameBytes * this.config.maxQueueFrames,
      (this.config.notificationBytes ?? this.config.frameBytes) * 2,
    );
    const queue = new ByteQueue(Math.max(maxQueueBytes * 2, 1024));
    this.queue = queue;

    let expectedSeq: number | null = null;
    let skipBytes = 0;
    let degraded = false;
    let misaligned = false;
    let restarting = false;
    let restarts = 0;
    let lastRestartAt = 0;
    let samplesEmitted = 0;
    let pendingPcm: Float32Array[] = [];
    let pendingSamples = 0;
    const chunkSamples = Math.max(
      1,
      Math.round((this.config.chunkMs * this.config.sampleRateHz) / 1000),
    );
    const frameMs = this.config.frameDurationUs / 1000;

    const emitPcm = (force: boolean) => {
      if (!active) return;
      if (!force && pendingSamples < chunkSamples) return;
      if (pendingSamples === 0) return;
      const merged = new Float32Array(pendingSamples);
      let offset = 0;
      for (const part of pendingPcm) {
        merged.set(part, offset);
        offset += part.length;
      }
      pendingPcm = [];
      pendingSamples = 0;
      const startMs = (samplesEmitted / this.config.sampleRateHz) * 1000;
      samplesEmitted += merged.length;
      const endMs = (samplesEmitted / this.config.sampleRateHz) * 1000;
      const chunk: Lc3PcmChunk = {
        data: this.config.pcmFormat === 'int16' ? floatToInt16(merged) : merged,
        startMs,
        endMs,
      };
      for (const entry of Array.from(observers)) {
        try {
          entry.onPcm(chunk);
        } catch (err) {
          entry.onError?.(err instanceof Error ? err : new Error(String(err)));
        }
      }
    };

    const concealFrames = async (count: number): Promise<void> => {
      for (let i = 0; i < count; i += 1) {
        const samples = await this.decoder!.conceal();
        frameCount += 1;
        concealedFrames += 1;
        pendingPcm.push(samples);
        pendingSamples += samples.length;
      }
    };

    /**
     * A notification went missing, so `missing * notificationBytes` bytes of
     * the continuous LC3 byte stream are gone. LC3 frames straddle
     * notification boundaries and the codec has no sync word, so alignment
     * is restored arithmetically: with a known constant notification size,
     * the next frame boundary is a computable offset in the arriving data
     * (feed through `skipBytes`). Concealment covers the missing audio.
     */
    const handleLoss = async (missing: number): Promise<boolean> => {
      lostNotifications += missing;
      const { frameBytes, notificationBytes } = this.config;
      const queueBytes = queue.length;
      queue.clear();
      expectedSeq = null;

      let concealed = Math.min(missing, this.config.maxPlcFrames);
      let reason: Lc3LossInfo['reason'] = 'lost';
      let desyncAssist = false;
      if (notificationBytes !== null) {
        const missingBytes = missing * notificationBytes;
        concealed = Math.min(
          Math.max(1, Math.round(missingBytes / frameBytes)),
          this.config.maxPlcFrames,
        );
        skipBytes = (((frameBytes - queueBytes - missingBytes) % frameBytes) + frameBytes) % frameBytes;
      } else {
        reason = 'desync';
        if (this.config.mode === 'assist') {
          misaligned = true;
          desyncAssist = true;
        } else {
          degraded = true;
        }
      }
      await concealFrames(concealed);

      if (active) {
        const info: Lc3LossInfo = {
          reason,
          missingNotifications: missing,
          concealedFrames: concealed,
          timeMs: (samplesEmitted / this.config.sampleRateHz) * 1000,
        };
        for (const entry of Array.from(observers)) {
          try {
            entry.onLoss?.(info);
          } catch (err) {
            entry.onError?.(err instanceof Error ? err : new Error(String(err)));
          }
        }
      }

      if (desyncAssist) {
        void attemptRestart();
      }
      return desyncAssist;
    };



    const processChunk = async (chunk: MicAudioChunk): Promise<void> => {
      if (!active) return;
      side = chunk.side;

      if (misaligned) {
        const frames = Math.max(1, Math.round(chunk.data.length / this.config.frameBytes));
        await concealFrames(frames);
        emitPcm(false);
        return;
      }

      if (expectedSeq !== null) {
        const gap = (chunk.seq - expectedSeq + 256) % 256;
        if (gap > 0) {
          const desyncAssist = await handleLoss(gap);
          if (misaligned || desyncAssist) {
            return;
          }
        }
      }
      expectedSeq = (chunk.seq + 1) % 256;

      let data = chunk.data;
      if (skipBytes > 0) {
        if (data.length <= skipBytes) {
          skipBytes -= data.length;
          return;
        }
        data = data.subarray(skipBytes);
        skipBytes = 0;
      }
      queue.push(data);

      const { frameBytes } = this.config;
      const queueCapBytes = Math.max(maxQueueBytes, data.length);
      if (queue.length > queueCapBytes) {
        queue.drop(queue.length - queueCapBytes);
      }

      while (queue.length >= frameBytes) {
        const frame = queue.shift(frameBytes);
        const { status, samples } = await this.decoder!.decode(frame);
        if (status < 0) {
          // Invalid frame: realign by one byte and retry the queue.
          queue.push(frame);
          queue.drop(1);
          continue;
        }
        frameCount += 1;
        if (status === LC3_DECODE_PLC) concealedFrames += 1;
        pendingPcm.push(samples);
        pendingSamples += samples.length;
        emitPcm(false);
      }
    };

    let processing = Promise.resolve();

    const onMicData = (chunk: MicAudioChunk): void => {
      processing = processing
        .then(() => processChunk(chunk))
        .catch((err) => {
          for (const entry of Array.from(observers)) {
            try {
              entry.onError?.(err instanceof Error ? err : new Error(String(err)));
            } catch {
              // Observer error handlers must not break the stream.
            }
          }
        });
    };

    /**
     * Recovers from an unrecoverable desync (`'assist'` mode only) by
     * restarting the microphone: a fresh capture stream is the only way to
     * guarantee a clean LC3 frame boundary. Cooldown and attempt limits keep
     * a hostile RF environment from causing a restart loop.
     */
    const attemptRestart = async (): Promise<void> => {
      if (!active || !misaligned || restarting) return;
      const { restartOnDesync, maxRestarts, restartCooldownMs } = this.config;
      if (!restartOnDesync || restarts >= maxRestarts) return;
      const now = Date.now();
      if (now - lastRestartAt < restartCooldownMs) return;
      restarting = true;
      lastRestartAt = now;
      restarts += 1;
      for (const entry of Array.from(observers)) {
        try {
          entry.onStateChange?.(false);
        } catch {
          // State change handlers must not break the restart.
        }
      }
      try {
        await mic.stop();
        const decoder = new Lc3Decoder(this.config);
        await decoder.ready;
        this.decoder = decoder;
        emitPcm(true);
        expectedSeq = null;
        skipBytes = 0;
        queue.clear();
        misaligned = false;
        mic = await this.client.startMicrophone({ onData: onMicData }, options);
        side = mic.side;
      } catch (err) {
        misaligned = true;
        for (const entry of Array.from(observers)) {
          try {
            entry.onError?.(err instanceof Error ? err : new Error(String(err)));
          } catch {
            // Observer error handlers must not break the restart.
          }
        }
        return;
      } finally {
        restarting = false;
      }
      for (const entry of Array.from(observers)) {
        try {
          entry.onStateChange?.(true);
        } catch {
          // State change handlers must not break the restart.
        }
      }
    };

    let mic = await this.client.startMicrophone({ onData: onMicData }, options);
    side = mic.side;

    const teardown = () => {
      if (!active) return;
      active = false;
      for (const entry of Array.from(observers)) {
        try {
          entry.onStateChange?.(false);
        } catch {
          // State change handlers must not break teardown.
        }
      }
      observers.clear();
      if (this.controller === controller) {
        this.controller = null;
        this.queue = null;
      }
    };

    const controller: Lc3PcmStreamController = {
      get isActive() {
        return active;
      },
      get side() {
        return side;
      },
      get frameCount() {
        return frameCount;
      },
      get concealedFrames() {
        return concealedFrames;
      },
      get lostNotifications() {
        return lostNotifications;
      },
      get degraded() {
        return degraded;
      },
      get misaligned() {
        return misaligned;
      },
      get restarts() {
        return restarts;
      },
      subscribe: (nextObserver) => {
        const normalized = normalizeObserver(nextObserver);
        if (!active) {
          try {
            normalized.onStateChange?.(false);
          } catch {
            // State change handlers must not break subscribe.
          }
          return () => {};
        }
        observers.add(normalized);
        return () => {
          observers.delete(normalized);
        };
      },
      flush: () => {
        emitPcm(true);
      },
      stop: async () => {
        if (!active) return;
        try {
          await mic.stop();
        } finally {
          await processing.catch(() => {});
          emitPcm(true);
          teardown();
        }
      },
    };

    this.controller = controller;

    for (const entry of Array.from(observers)) {
      try {
        entry.onStateChange?.(true);
      } catch {
        // State change handlers must not break start.
      }
    }

    return controller;
  }

  /** Emits any buffered PCM from the active stream, if one exists. */
  flush(): void {
    this.controller?.flush();
  }
}

function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(clamped * 32767);
  }
  return out;
}
