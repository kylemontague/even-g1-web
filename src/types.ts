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
  /** Automatically advance lines on `lineIntervalMs` timer. Set `false` for voice/manual driving via `jumpToLine()`. Default: `true`. */
  autoAdvance?: boolean;
  /** Called on initial render and whenever the top line index changes. */
  onLineChange?: (info: ScrollLineChangeInfo) => void;
}

export interface ScrollLineChangeInfo {
  lineIndex: number;
  totalLines: number;
  visibleLines: string[];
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
  readonly currentLineIndex: number;
  readonly totalLines: number;
  readonly lines: readonly string[];
  pause(): void;
  resume(): void;
  jumpToLine(lineIndex: number): Promise<void>;
  stop(clear?: boolean): Promise<void>;
}

export interface LiveTextOptions {
  /** Wrap width used to keep only the trailing visible rows on-lens. Default: `43`. */
  charsPerLine?: number;
  /** Visible text rows kept on screen (host-scrolled). Default: `3`. */
  visibleRows?: number;
  /** Send `0x18` clear before opening `0x52` so prior `0x4E` screens release. Default: `true`. */
  clearFirst?: boolean;
  /** Settle delay in ms after `0x18` clear and `0x52` init before streaming text. Default: `120`. */
  initDelayMs?: number;
  /** `0x53` session keepalive interval in ms (`0` disables). Default: `5000`. */
  keepaliveIntervalMs?: number;
  /** `0x52` flags byte (`0x00` normal, `0x01` paragraph/confirm bit). Default: `0x00`. */
  flags?: number;
}

export interface LiveTextController {
  readonly isActive: boolean;
  readonly text: string;
  update(text: string): Promise<void>;
  append(delta: string): Promise<void>;
  stop(clear?: boolean): Promise<void>;
}

export interface DashboardScheduleItem {
  title: string;
  time: string;
  location?: string;
}

export interface DashboardStockItem {
  code: string;
  company: string;
  price: string;
  change: string;
  rate: string;
}

export interface DashboardWidgetOptions {
  /** Persisted firmware dashboard display mode byte (`0..255`). Default: `0`. */
  displayMode?: number;
  /** Persisted custom display area value (`0..255`). Default: `0`. */
  area?: number;
}

export type HardwareSettingSub =
  | 'doubleTap'
  | 'brightnessPercent'
  | 'longPressEnabled'
  | 'headUpMicDisabled'
  | number;

export interface QuickNoteReleaseRecord {
  slot: number;
  timestamp: number;
  uidHex: string;
  raw: Uint8Array;
}

export interface QuickNoteReleaseEvent {
  side: ArmSide;
  seq: number;
  variant: 'single' | 'list';
  records: QuickNoteReleaseRecord[];
}

export interface G1EventMap {
  connectionChange: ConnectionState;
  tap: { side: ArmSide; count: 1 | 2 | 3 };
  longPressStart: { side: ArmSide };
  longPressEnd: { side: ArmSide };
  doubleTapAction: { side: ArmSide };
  quickNotePress: QuickNoteReleaseEvent;
  headTilt: { side: ArmSide; direction: 'up' | 'down' };
  wearState: { side: ArmSide; worn: boolean };
  battery: { side: ArmSide; percent: number };
  chargingState: { side: ArmSide; charging: boolean };
  caseState: { side: ArmSide; docked: boolean; lidOpen: boolean };
  caseChargingState: { side: ArmSide; charging: boolean };
  caseBattery: { side: ArmSide; percent: number };
  silentMode: { side: ArmSide; enabled: boolean };
  brightness: { side: ArmSide; level: number; auto?: boolean };
  displayPosition: { side: ArmSide; height: number; depth: number; raw: Uint8Array };
  systemStatus: { side: ArmSide; idle: boolean; screenId: number; raw: Uint8Array };
  serialNumber: { side: ArmSide; kind: 'glasses' | 'device'; serial: string; raw: Uint8Array };
  deviceInfo: {
    side: ArmSide;
    masterFirmware: string;
    slaveFirmware: string;
    bleFirmware: string;
    raw: Uint8Array;
  };
  hardwareSetting: { side: ArmSide; sub: number; value: number };
  readback: { side: ArmSide; opcode: number; payload: Uint8Array };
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

/**
 * One frame of a bitmap animation. `image` accepts anything `showBitmap()`
 * accepts (canvas, image, RGBA buffer, or pre-encoded raw BMP bytes);
 * `durationMs` overrides the animation's default frame duration, and
 * `label` is surfaced through `onFrame` (e.g. a chord name).
 */
export interface BitmapAnimationFrame {
  image: BmpImageSource;
  durationMs?: number;
  label?: string;
}

export interface BitmapFrameInfo {
  /** 0-based index of the frame now on screen. */
  index: number;
  total: number;
  label?: string;
  startedAt: number;
}

export interface BitmapAnimationOptions extends BmpEncodeOptions {
  /** Default per-frame display duration in milliseconds. Default: `1000`. Minimum: `50`. */
  frameDurationMs?: number;
  /** Restart from frame 0 after the last frame. Default: `false`. */
  loop?: boolean;
  /** Advance automatically after start. Default: `true`; `false` shows frame 0 and waits. */
  autoplay?: boolean;
  /** Stream each frame to both arms in parallel (~2x faster per frame). Default: `false`. */
  concurrent?: boolean;
  /** Inter-packet delay in milliseconds (`0`-`100`). Default: `8`. */
  packetDelayMs?: number;
  /** Fires once a frame is fully on screen. */
  onFrame?: (info: BitmapFrameInfo) => void;
}

export interface BitmapAnimationController {
  readonly frameCount: number;
  /** 0-based index of the frame currently on screen. */
  readonly currentIndex: number;
  readonly isPlaying: boolean;
  readonly isPaused: boolean;
  /** Freezes playback on the current frame; the display keeps showing it. */
  pause(): void;
  resume(): void;
  stop(clear?: boolean): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  goTo(index: number): Promise<void>;
  /** Replaces the frame list live (e.g. a song-synced chord sequence) and re-renders the current index. */
  setFrames(frames: BitmapAnimationFrame[]): Promise<void>;
}

export interface BmpSendOptions extends BmpEncodeOptions {
  /** Inter-packet delay in milliseconds (`0`–`100`). Default: `8`. */
  packetDelayMs?: number;
  /** Optional per-packet progress callback during 0x15 transfer. */
  onProgress?: (progress: BmpTransferProgress) => void;
  /**
   * Stream the bitmap to both arms at the same time instead of left-then-right
   * sequence. Each arm keeps its own strictly sequential write loop (per-GATT
   * connection rules), but the two streams overlap, roughly halving wall time.
   * The arms share the Bluetooth radio, so per-stream pacing becomes slightly
   * less even. Defaults to `false` (sequential) until validated on hardware.
   */
  concurrent?: boolean;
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

export type TeleprompterWorkMode = 'manual' | 'auto' | 'ai';

export interface NativeTeleprompterProgressInfo {
  progressPercent: number;
  elapsedMs: number;
  remainingMs: number;
}

export interface NativeTeleprompterOptions {
  /** Left-column firmware mode icon: `'manual'` (0), `'auto'` (1), or `'ai'` animated mic (2). Default: `'manual'`. */
  mode?: TeleprompterWorkMode;
  /** Optional start countdown in seconds (`0..60`) shown on firmware before text begins. Default: `0` (immediate). */
  countdownSeconds?: number;
  /** Initial right-edge vertical progress bar (`0..100`). Default: `0`. */
  progressPercent?: number;
  /**
   * Optional target talk duration in ms (e.g. `3 * 60_000` for a 3-minute talk).
   * When positive, automatically fills the right-edge progress bar (`0x09 sub 0x02`) from `0%` to `100%`
   * after any `countdownSeconds` finishes while the bottom-left firmware elapsed timer counts up.
   */
  talkDurationMs?: number;
  /** Check cadence in ms for `talkDurationMs` progress updates (min `50` ms, default `2000` ms). */
  progressIntervalMs?: number;
  /** Called whenever talk-time progress advances to a new integer percentage. */
  onProgress?: (info: NativeTeleprompterProgressInfo) => void;
  /** Clear any active display surface (`0x18`) before `0x09` init. Default: `true`. */
  clearFirst?: boolean;
  /** Settle delay in ms after `0x18` clear before `0x09` init. Default: `100`. */
  initDelayMs?: number;
  /** `0x25 sub 0x04` teleprompter sync keepalive interval in ms (`0` disables). Default: `4000`. */
  syncIntervalMs?: number;
}

export interface NativeTeleprompterUpdateOptions {
  /** Vertical progress bar (`0..100`). Default: preserves current `progressPercent`. */
  progressPercent?: number;
  /** Highlight / scroll mark byte offset (`uint16`). Default: preserves current `markPosition`. */
  markPosition?: number;
  /** When `true`, sends `0x09 sub 0x07` (AI dark-light split highlight) instead of `0x09 sub 0x03`. Default: `false`. */
  highlight?: boolean;
}

export interface NativeTeleprompterController {
  readonly isActive: boolean;
  readonly text: string;
  readonly progressPercent: number;
  updateText(text: string, options?: NativeTeleprompterUpdateOptions): Promise<void>;
  setPosition(progressPercent: number, markPosition?: number): Promise<void>;
  stop(clear?: boolean): Promise<void>;
}
