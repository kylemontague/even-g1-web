export type ArmSide = 'left' | 'right';

export type BleWriteMode = 'withoutResponse' | 'withResponse';

export interface EvenG1ClientOptions {
  /**
   * GATT characteristic write mode for outbound NUS packets.
   * - 'withoutResponse' (default): Fastest throughput via `writeValueWithoutResponse`.
   * - 'withResponse': Fallback via `writeValueWithResponse` for host Bluetooth stacks that reject unacknowledged writes.
   */
  writeMode?: BleWriteMode;
  /**
   * Timeout in milliseconds for each GATT connection/discovery step (`connect`, service/characteristic
   * lookup, `startNotifications`, and init handshake). Defaults to `30000` (30s).
   */
  connectTimeoutMs?: number;
  /**
   * Automatically synchronize local date and time (`0x06 0x16`) whenever an arm connects or reconnects.
   * Defaults to `true`.
   */
  autoSyncTime?: boolean;
}

export type ConnectionStatus = 'disconnected' | 'partial' | 'connected';

export interface ConnectionState {
  left: boolean;
  right: boolean;
  status: ConnectionStatus;
}

/**
 * Display modes mapped to Even G1 0x4E screen status bytes:
 * - 'static' (0x71): Clean text screen. Firmware suppresses single-tap forwarding.
 * - 'interactive' (0x51): Keeps text up AND forwards single taps (0xF5 0x01) to the app.
 * - 'streaming' (0x31): Live/updating text mode (Even AI style).
 */
export type TextDisplayMode = 'static' | 'interactive' | 'streaming';

export interface StaticTextOptions {
  mode?: TextDisplayMode;
  charsPerLine?: number;
  linesPerPage?: number;
}

export interface PaginatedTextOptions {
  charsPerLine?: number;
  linesPerPage?: number;
  /** Automatically bind left-tap = prev page, right-tap = next page (uses 'interactive' mode). */
  bindTouchNavigation?: boolean;
}

/**
 * A dynamic header-line renderer. It may expose a `tickMs` number property
 * declaring how often it needs to be re-rendered (see
 * `createCountdownHeader`); the scroller ticks at the smaller of
 * `lineIntervalMs` and `tickMs`.
 */
export type ScrollingHeaderFn = (() => string) & { tickMs?: number };

/**
 * Fixed header line rendered above the scrolling window. A string header is
 * static; a function header is re-evaluated on every tick so it can render
 * live values (e.g. a countdown from `createCountdownHeader`).
 */
export type ScrollingHeaderLine = string | ScrollingHeaderFn;

export interface ScrollingTextOptions {
  charsPerLine?: number;
  linesPerPage?: number;
  /** Milliseconds between each 1-line advance. Default: 1400ms. */
  lineIntervalMs?: number;
  loop?: boolean;
  /** Fixed header line; consumes one of the `linesPerPage` display lines. */
  headerLine?: ScrollingHeaderLine;
}

export interface PageController {
  readonly currentPage: number;
  readonly totalPages: number;
  next(): Promise<void>;
  prev(): Promise<void>;
  goTo(pageIndex: number): Promise<void>;
  /** Unbinds touch listeners without clearing the screen. */
  destroy(): void;
}

export interface ScrollController {
  readonly isPaused: boolean;
  pause(): void;
  resume(): void;
  stop(clear?: boolean): Promise<void>;
}

export interface G1EventMap {
  connectionChange: ConnectionState;
  tap: { side: ArmSide; count: 1 | 2 | 3 };
  longPressStart: { side: ArmSide };
  longPressEnd: { side: ArmSide };
  headTilt: { side: ArmSide; direction: 'up' | 'down' };
  wearState: { side: ArmSide; worn: boolean };
  battery: { side: ArmSide; percent: number };
  silentMode: { side: ArmSide; enabled: boolean };
  audioData: MicAudioChunk;
  /** Escape hatch for unmapped or firmware-specific opcodes. */
  raw: { side: ArmSide; opcode: number; payload: Uint8Array };
}

export type BmpDitherMode = 'none' | 'floyd-steinberg';

export type BmpFitMode = 'contain' | 'cover' | 'stretch';

export interface BmpEncodeOptions {
  /** Luminance threshold (0–255) for 1-bit quantization. Default: `128`. */
  threshold?: number;
  /** Dithering algorithm applied prior to 1-bit packing. Default: `'floyd-steinberg'`. */
  dither?: BmpDitherMode;
  /** Invert foreground/background luminance before quantizing. Default: `false`. */
  invert?: boolean;
  /** Alpha threshold (0–255); pixels below this alpha become transparent/off. Default: `128`. */
  alphaThreshold?: number;
  /** Scaling behavior when resizing non-576x136 sources onto the G1 canvas. Default: `'contain'`. */
  fit?: BmpFitMode;
  /** Safe inset padding in pixels (`0`–`48`) around the drawn image to avoid waveguide edge cropping. Default: `12` in `imageToG1Bmp`/`showBitmap`. */
  padding?: number;
  /** Vertical offset in pixels (`-136`–`136`; positive shifts down, negative shifts up). Default: `12` in `imageToG1Bmp`/`showBitmap` (`0` in `encodeMonochromeBmp`). */
  offsetY?: number;
}

export interface RgbaImageLike {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

export type BmpImageSource =
  | Uint8Array
  | RgbaImageLike
  | HTMLCanvasElement
  | OffscreenCanvas
  | HTMLImageElement
  | ImageBitmap;

export interface BmpTransferProgress {
  side: ArmSide;
  sentPackets: number;
  totalPackets: number;
  percent: number;
}

export interface BmpSendOptions extends BmpEncodeOptions {
  /** Inter-packet delay in milliseconds (`0`–`100`). Default: `8`. */
  packetDelayMs?: number;
  /** Optional per-packet progress callback during 0x15 transfer. */
  onProgress?: (progress: BmpTransferProgress) => void;
}

export interface G1Notification {
  title: string;
  message: string;
  subtitle?: string;
  appIdentifier?: string;
  displayName?: string;
  msgId?: number;
  timestamp?: number | Date;
}

export interface AppWhitelistEntry {
  id: string;
  name: string;
}

export type QuickNoteSlot = 1 | 2 | 3 | 4;

export type NavigationDirection =
  | 'straightDot'
  | 'straight'
  | 'right'
  | 'left'
  | 'slightRight'
  | 'slightLeft'
  | 'sharpRight'
  | 'sharpLeft'
  | 'uTurnLeft'
  | 'uTurnRight'
  | 'merge'
  | number;

export interface NavigationInfo {
  direction: NavigationDirection;
  /** Max 63 UTF-8 bytes (truncated cleanly at codepoint boundary if longer). */
  roadName?: string;
  /** Max 23 UTF-8 bytes, e.g. `'46m'`. */
  turnDistance?: string;
  /** Max 23 UTF-8 bytes, e.g. `'2.2km'`. */
  distanceRemaining?: string;
  /** Max 23 UTF-8 bytes, e.g. `'12 min'`. */
  timeRemaining?: string;
  /** Max 23 UTF-8 bytes, e.g. `'4.8km/h'`. */
  speed?: string;
  /** Marker X coordinate (uint16 LE, default `244`). */
  x?: number;
  /** Marker Y coordinate (uint16 LE, default `68`). */
  y?: number;
}

export interface NavigationStartOptions {
  /** Send blank mini-map + blank panoramic map on start so firmware enters RUNNING state. Default: `true`. */
  bootstrapMaps?: boolean;
  /** Optional custom RLE/raw mini-map bytes (overrides blank mini-map). */
  miniMapBytes?: Uint8Array;
  /** Optional custom 16,592-byte panoramic map (overrides blank panoramic map). */
  panoramicMapBytes?: Uint8Array;
  /** Inter-packet delay in milliseconds (`0`–`50`) when uploading map packets. Default: `4`. */
  packetDelayMs?: number;
  /** Master-arm SYNC keepalive interval in ms (`0` disables keepalive timer). Default: `5000`. */
  syncIntervalMs?: number;
}

export interface NavigationController {
  readonly isActive: boolean;
  update(info: NavigationInfo): Promise<void>;
  arrive(prompt?: string): Promise<void>;
  stop(): Promise<void>;
}

export interface DisplayPositionOptions {
  /** Delay between preview (preview=1) and commit (preview=0) writes in ms. Default: `350`. */
  commitDelayMs?: number;
}

export interface DashboardSyncOptions {
  date?: Date;
  weatherIcon?: number;
  temperature?: number;
  temperatureUnit?: 'celsius' | 'fahrenheit';
  timeFormat?: '24h' | '12h';
}

export type HeadUpMode = 'dashboard' | 'none';

export type DoubleTapAction = 'none' | 'translate' | 'teleprompter' | 'dashboard' | 'transcribe';

export interface RawCommandOptions {
  target?: ArmSide | 'both';
  waitForLeftAck?: boolean;
}

export interface MicAudioChunk {
  side: ArmSide;
  seq: number;
  /** Defensive copy of raw LC3 audio payload (typically 200 bytes @ 16 kHz mono). */
  data: Uint8Array;
  timestamp: number;
}

export interface MicStreamObserver {
  onData: (chunk: MicAudioChunk) => void;
  onStateChange?: (active: boolean) => void;
  onError?: (error: Error) => void;
}

export interface MicStreamOptions {
  /** Target arm for mic control (0x0E). Defaults to `'right'` if connected, else `'left'`. */
  side?: ArmSide;
}

export interface MicStreamController {
  readonly isActive: boolean;
  readonly side: ArmSide;
  readonly packetCount: number;
  readonly bytesReceived: number;
  subscribe(observer: MicStreamObserver | ((chunk: MicAudioChunk) => void)): () => void;
  stop(): Promise<void>;
}
