export type ArmSide = 'left' | 'right';

export type BleWriteMode = 'withoutResponse' | 'withResponse';

export interface EvenG1ClientOptions {
  /**
   * GATT characteristic write mode for outbound NUS packets.
   * - 'withoutResponse' (default): Fastest throughput via `writeValueWithoutResponse`.
   * - 'withResponse': Fallback via `writeValueWithResponse` for host Bluetooth stacks that reject unacknowledged writes.
   */
  writeMode?: BleWriteMode;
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

export interface ScrollingTextOptions {
  charsPerLine?: number;
  linesPerPage?: number;
  /** Milliseconds between each 1-line advance. Default: 1400ms. */
  lineIntervalMs?: number;
  loop?: boolean;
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
  /** Escape hatch for unmapped or firmware-specific opcodes. */
  raw: { side: ArmSide; opcode: number; payload: Uint8Array };
}
