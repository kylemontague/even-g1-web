import { imageToG1Bmp } from './bmp.js';
import {
  NUS_RX_CHAR_UUID,
  NUS_SERVICE_UUID,
  NUS_TX_CHAR_UUID,
  OPCODE,
  buildBatteryQueryPacket,
  buildBmpPackets,
  buildBrightnessPacket,
  buildClearPacket,
  buildDashboardTimeSyncPacket,
  buildDashboardVisibilityPacket,
  buildDisplayPositionPacket,
  buildDoubleTapActionPacket,
  buildHeadUpAnglePacket,
  buildHeadUpModePacket,
  buildHeartbeatPacket,
  buildInitPacket,
  buildMicControlPacket,
  buildNavArrivedPacket,
  buildNavBlankMiniMap,
  buildNavBlankPanoramicMap,
  buildNavExitPacket,
  buildNavInitPacket,
  buildNavMiniMapPackets,
  buildNavPanoramicPackets,
  buildNavSyncPacket,
  buildNavTripStatusPacket,
  buildNotificationPackets,
  buildQuickNoteAddPacket,
  buildQuickNoteDeletePacket,
  buildSilentModePacket,
  buildSilentModeQueryPacket,
  buildTextPackets,
  buildWearDetectionPacket,
  buildWhitelistPackets,
  decodeInboundPacket,
  detectSideFromName,
  isEvenG1DeviceName,
  paginateLines,
  wrapLines,
} from './protocol.js';
import type {
  AppWhitelistEntry,
  ArmSide,
  BleWriteMode,
  BmpImageSource,
  BmpSendOptions,
  ConnectionState,
  DashboardSyncOptions,
  DisplayPositionOptions,
  DoubleTapAction,
  EvenG1ClientOptions,
  G1EventMap,
  G1Notification,
  HeadUpMode,
  MicAudioChunk,
  MicStreamController,
  MicStreamObserver,
  MicStreamOptions,
  NavigationController,
  NavigationInfo,
  NavigationStartOptions,
  PageController,
  PaginatedTextOptions,
  QuickNoteSlot,
  RawCommandOptions,
  ScrollController,
  ScrollingHeaderFn,
  ScrollingTextOptions,
  StaticTextOptions,
} from './types.js';

interface ArmConnection {
  device: BluetoothDevice;
  tx: BluetoothRemoteGATTCharacteristic;
  rx: BluetoothRemoteGATTCharacteristic;
  onNotify: (e: Event) => void;
  onDisconnect: () => void;
}

interface AckWaiter {
  opcode: number;
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
}

type Listener<K extends keyof G1EventMap> = (payload: G1EventMap[K]) => void;

class GattTimeoutError extends Error {
  constructor(step: string, deviceName: string | undefined, timeoutMs: number) {
    super(
      `Timed out during ${step} for "${deviceName ?? 'Even G1'}" after ${timeoutMs}ms. For first-time pairing, place the glasses in the plugged-in charging case for 5s, open the lid to enter pairing mode, and ensure no phone or other app is connected.`,
    );
    this.name = 'GattTimeoutError';
  }
}

function assertArmSide(side: ArmSide): void {
  if (side !== 'left' && side !== 'right') {
    throw new RangeError(`Invalid arm side: ${String(side)}. Expected 'left' or 'right'.`);
  }
}

export class EvenG1Client {
  private readonly writeMode: BleWriteMode;
  private readonly connectTimeoutMs: number;
  private readonly autoSyncTime: boolean;
  private arms: Partial<Record<ArmSide, ArmConnection>> = {};
  private listeners = new Map<keyof G1EventMap, Set<Listener<any>>>();
  private ackWaiters: Partial<Record<ArmSide, AckWaiter>> = {};
  private txQueue: Promise<void> = Promise.resolve();

  private activeDisplayCleanup: (() => void) | null = null;
  private activeMicCleanup: (() => void) | null = null;
  private activeMicSide: ArmSide | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private textSeq = 0;
  private notifySeq = 0;
  private settingsSeq = 0;
  private timeSeq = 0;
  private navSeq = 0x40;
  private heartbeatSeq = 0;

  constructor(options: EvenG1ClientOptions = {}) {
    const mode = options.writeMode ?? 'withoutResponse';
    if (mode !== 'withoutResponse' && mode !== 'withResponse') {
      throw new RangeError(
        `Invalid writeMode: ${String(mode)}. Expected 'withoutResponse' or 'withResponse'.`,
      );
    }
    const timeout = options.connectTimeoutMs ?? 30_000;
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new RangeError(
        `Invalid connectTimeoutMs: ${String(options.connectTimeoutMs)}. Expected a positive finite number.`,
      );
    }
    this.writeMode = mode;
    this.connectTimeoutMs = timeout;
    this.autoSyncTime = options.autoSyncTime ?? true;
  }

  // --- Connection State & Events ---

  get connectionState(): ConnectionState {
    const left = Boolean(this.arms.left?.device.gatt?.connected);
    const right = Boolean(this.arms.right?.device.gatt?.connected);
    const status = left && right ? 'connected' : left || right ? 'partial' : 'disconnected';
    return { left, right, status };
  }

  on<K extends keyof G1EventMap>(event: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => this.off(event, listener);
  }

  off<K extends keyof G1EventMap>(event: K, listener: Listener<K>): void {
    this.listeners.get(event)?.delete(listener);
  }

  private emit<K extends keyof G1EventMap>(event: K, payload: G1EventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        if (typeof reportError === 'function') {
          reportError(err);
        } else {
          console.error(err);
        }
      }
    }
  }

  // --- Pairing & Discovery ---

  /**
   * Opens a targeted Web Bluetooth picker for Even G1 glasses.
   * Must be called inside a user gesture (e.g. button click).
   * Call once for 'left' and once for 'right' (browser security requires separate prompts).
   */
  async pairArm(expectedSide: ArmSide): Promise<ArmSide> {
    assertArmSide(expectedSide);
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported in this browser.');
    }

    const device = await navigator.bluetooth.requestDevice({
      filters: [
        { namePrefix: 'Even G1' },
        { namePrefix: 'G1_' },
      ],
      optionalServices: [NUS_SERVICE_UUID],
    });

    const detected = detectSideFromName(device.name);
    const side = detected ?? expectedSide;
    await this.attachDevice(side, device);
    return side;
  }

  /**
   * Attempts silent reconnection to previously permitted G1 arms.
   * Requires browser support for `navigator.bluetooth.getDevices()`.
   */
  async reconnect(): Promise<ConnectionState> {
    if (typeof navigator === 'undefined' || !navigator.bluetooth?.getDevices) {
      return this.connectionState;
    }

    const permitted = await navigator.bluetooth.getDevices();
    const g1Devices = permitted.filter((d) => isEvenG1DeviceName(d.name));
    const targets: Partial<Record<ArmSide, BluetoothDevice>> = {};
    const unassigned: BluetoothDevice[] = [];

    for (const device of g1Devices) {
      const detected = detectSideFromName(device.name);
      if (detected) {
        if (!this.arms[detected]?.device.gatt?.connected && !targets[detected]) {
          targets[detected] = device;
        }
      } else {
        unassigned.push(device);
      }
    }

    for (const device of unassigned) {
      const fallbackSide: ArmSide | null =
        !this.arms.left?.device.gatt?.connected && !targets.left
          ? 'left'
          : !this.arms.right?.device.gatt?.connected && !targets.right
            ? 'right'
            : null;
      if (fallbackSide) {
        targets[fallbackSide] = device;
      }
    }

    const reconnectTimeoutMs = Math.min(this.connectTimeoutMs, 10_000);
    const fallbackTimeoutMs = Math.min(this.connectTimeoutMs, 6_000);

    await Promise.allSettled(
      (['left', 'right'] as const).map(async (side) => {
        const device = targets[side];
        if (!device) return;

        try {
          if (device.gatt?.connected) {
            await this.attachDevice(side, device, reconnectTimeoutMs);
            return;
          }

          // Web Bluetooth getDevices() handles normally require observing an advertisement before gatt.connect().
          const seen = await this.waitForAdvertisement(device, 4_000);
          if (seen) {
            await this.attachDevice(side, device, reconnectTimeoutMs);
            return;
          }

          // Fallback for browsers without watchAdvertisements() or peripherals already linked by the OS.
          await this.attachDeviceOnce(side, device, fallbackTimeoutMs);
        } catch {
          // Device may be asleep in its case, out of range, or held by another host; skip silently.
        }
      }),
    );

    return this.connectionState;
  }

  disconnect(): void {
    this.clearActiveDisplay();
    this.clearActiveMic();
    this.stopHeartbeat();
    for (const side of ['left', 'right'] as const) {
      this.detachArm(side, true);
    }
    this.emit('connectionChange', this.connectionState);
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    step: string,
    deviceName?: string,
    timeoutMs = this.connectTimeoutMs,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new GattTimeoutError(step, deviceName, timeoutMs));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private async waitForAdvertisement(device: BluetoothDevice, timeoutMs = 3_000): Promise<boolean> {
    if (typeof device.watchAdvertisements !== 'function') {
      return false;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAdvertisement: (() => void) | undefined;

    try {
      const seenPromise = new Promise<boolean>((resolve) => {
        onAdvertisement = () => resolve(true);
        device.addEventListener('advertisementreceived', onAdvertisement, { once: true });
        timer = setTimeout(() => resolve(false), timeoutMs);
      });
      await device.watchAdvertisements({ signal: controller.signal });
      return await seenPromise;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAdvertisement) {
        device.removeEventListener('advertisementreceived', onAdvertisement);
      }
      controller.abort();
    }
  }

  private async attachDevice(
    side: ArmSide,
    device: BluetoothDevice,
    timeoutMs = this.connectTimeoutMs,
  ): Promise<void> {
    try {
      await this.attachDeviceOnce(side, device, timeoutMs);
    } catch (err) {
      if (err instanceof GattTimeoutError) throw err;
      // OS BLE bonding or stale GATT sessions can interrupt the first connect; settle briefly and retry once.
      await new Promise((resolve) => setTimeout(resolve, 250));
      await this.attachDeviceOnce(side, device, timeoutMs);
    }
  }

  private async attachDeviceOnce(
    side: ArmSide,
    device: BluetoothDevice,
    timeoutMs = this.connectTimeoutMs,
  ): Promise<void> {
    if (!device.gatt) {
      throw new Error('Bluetooth device does not expose a GATT server.');
    }

    if (this.arms[side]) {
      this.detachArm(side, false);
    }

    let rx: BluetoothRemoteGATTCharacteristic | undefined;
    let onNotify: ((e: Event) => void) | undefined;
    let onDisconnect: (() => void) | undefined;

    try {
      const server = await this.withTimeout(
        device.gatt.connect(),
        'gatt.connect',
        device.name,
        timeoutMs,
      );

      if (!device.gatt.connected || server.connected === false) {
        throw new Error('GATT server disconnected immediately after connect.');
      }

      const service = await this.withTimeout(
        server.getPrimaryService(NUS_SERVICE_UUID),
        'getPrimaryService(NUS)',
        device.name,
        timeoutMs,
      );
      const tx = await this.withTimeout(
        service.getCharacteristic(NUS_TX_CHAR_UUID),
        'getCharacteristic(TX)',
        device.name,
        timeoutMs,
      );
      rx = await this.withTimeout(
        service.getCharacteristic(NUS_RX_CHAR_UUID),
        'getCharacteristic(RX)',
        device.name,
        timeoutMs,
      );

      onNotify = (event: Event) => {
        const value = (event.target as BluetoothRemoteGATTCharacteristic).value;
        if (!value) return;
        const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        this.handleInbound(side, bytes);
      };

      onDisconnect = () => {
        if (this.activeMicSide === side) {
          this.clearActiveMic();
        }
        this.detachArm(side, false);
        if (this.connectionState.status === 'disconnected') {
          this.stopHeartbeat();
        }
        this.emit('connectionChange', this.connectionState);
      };

      rx.addEventListener('characteristicvaluechanged', onNotify);
      device.addEventListener('gattserverdisconnected', onDisconnect);
      await this.withTimeout(
        rx.startNotifications(),
        'startNotifications(RX)',
        device.name,
        timeoutMs,
      );
      await this.withTimeout(
        this.writeCharacteristic(tx, buildInitPacket()),
        'init(0x4D)',
        device.name,
        timeoutMs,
      );
      if (this.autoSyncTime) {
        const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
        await this.withTimeout(
          this.writeCharacteristic(tx, buildDashboardTimeSyncPacket({ date: new Date() }, seq)),
          'timeSync(0x06)',
          device.name,
          timeoutMs,
        );
      }

      this.arms[side] = { device, tx, rx, onNotify, onDisconnect };
      this.ensureHeartbeat();
      this.emit('connectionChange', this.connectionState);
    } catch (err) {
      if (rx && onNotify) {
        rx.removeEventListener('characteristicvaluechanged', onNotify);
      }
      if (onDisconnect) {
        device.removeEventListener('gattserverdisconnected', onDisconnect);
      }
      try {
        // Call disconnect() unconditionally so pending CoreBluetooth/Web Bluetooth connects are cancelled on timeout.
        device.gatt.disconnect();
      } catch {
        // Ignore disconnect errors during cleanup.
      }
      throw err;
    }
  }

  private detachArm(side: ArmSide, disconnectGatt: boolean): void {
    const waiter = this.ackWaiters[side];
    if (waiter) {
      clearTimeout(waiter.timer);
      delete this.ackWaiters[side];
      waiter.resolve();
    }

    const arm = this.arms[side];
    if (!arm) return;
    arm.rx.removeEventListener('characteristicvaluechanged', arm.onNotify);
    arm.device.removeEventListener('gattserverdisconnected', arm.onDisconnect);
    if (disconnectGatt && arm.device.gatt?.connected) {
      arm.device.gatt.disconnect();
    }
    delete this.arms[side];
  }

  // --- Display Strategies ---

  private clearActiveDisplay(): void {
    const cleanup = this.activeDisplayCleanup;
    this.activeDisplayCleanup = null;
    cleanup?.();
  }

  private clearActiveMic(): void {
    const cleanup = this.activeMicCleanup;
    this.activeMicCleanup = null;
    this.activeMicSide = null;
    cleanup?.();
  }

  private reportObserverError(err: unknown): void {
    if (typeof reportError === 'function') {
      reportError(err);
    } else {
      console.error(err);
    }
  }

  /** Displays a single static screen of wrapped text (truncated to 1 page). */
  async showStaticText(text: string, options: StaticTextOptions = {}): Promise<void> {
    this.clearActiveDisplay();
    const { mode = 'static', charsPerLine = 40, linesPerPage = 5 } = options;
    const page = paginateLines(wrapLines(text, charsPerLine), linesPerPage)[0];
    await this.sendTextPage(page, mode, 1, 1);
  }

  /**
   * Wraps long text into pages, displays page 1, and returns a controller.
   * When `bindTouchNavigation` is true, uses 0x51 mode so left/right single taps turn pages.
   */
  async showPaginatedText(
    text: string,
    options: PaginatedTextOptions = {},
  ): Promise<PageController> {
    this.clearActiveDisplay();

    const {
      charsPerLine = 40,
      linesPerPage = 5,
      bindTouchNavigation = true,
    } = options;

    const pages = paginateLines(wrapLines(text, charsPerLine), linesPerPage);
    const mode = bindTouchNavigation ? 'interactive' : 'static';
    let currentIndex = 0;

    const render = async (idx: number) => {
      currentIndex = Math.max(0, Math.min(pages.length - 1, idx));
      await this.sendTextPage(pages[currentIndex], mode, currentIndex + 1, pages.length);
    };

    await render(0);

    let unsubscribeTap: (() => void) | null = null;
    if (bindTouchNavigation) {
      unsubscribeTap = this.on('tap', ({ side, count }) => {
        if (count !== 1) return;
        if (side === 'right' && currentIndex < pages.length - 1) {
          void render(currentIndex + 1).catch(() => {});
        }
        if (side === 'left' && currentIndex > 0) {
          void render(currentIndex - 1).catch(() => {});
        }
      });
    }

    const destroy = () => {
      unsubscribeTap?.();
      unsubscribeTap = null;
      if (this.activeDisplayCleanup === destroy) {
        this.activeDisplayCleanup = null;
      }
    };
    this.activeDisplayCleanup = destroy;

    return {
      get currentPage() { return currentIndex + 1; },
      get totalPages() { return pages.length; },
      next: () => render(currentIndex + 1),
      prev: () => render(currentIndex - 1),
      goTo: (pageIndex) => {
        if (!Number.isFinite(pageIndex)) return Promise.resolve();
        return render(Math.floor(pageIndex));
      },
      destroy,
    };
  }

  /**
   * Teleprompter-style scrolling: shifts a 5-line sliding window down by 1 line per interval.
   */
  async showScrollingText(
    text: string,
    options: ScrollingTextOptions = {},
  ): Promise<ScrollController> {
    this.clearActiveDisplay();

    const {
      charsPerLine = 40,
      linesPerPage = 5,
      lineIntervalMs = 1400,
      loop = false,
      headerLine,
    } = options;

    const headerFn: ScrollingHeaderFn | null =
      typeof headerLine === 'function'
        ? headerLine
        : headerLine !== undefined
          ? () => headerLine
          : null;

    const safeLinesPerPage =
      Number.isFinite(linesPerPage) && linesPerPage >= 1 ? Math.floor(linesPerPage) : 5;
    const safeIntervalMs = Number.isFinite(lineIntervalMs)
      ? Math.max(100, Math.floor(lineIntervalMs))
      : 1400;

    const bodyLinesPerPage = headerFn ? Math.max(0, safeLinesPerPage - 1) : safeLinesPerPage;
    const lines = wrapLines(text, charsPerLine);
    const maxOffset = bodyLinesPerPage > 0 ? Math.max(0, lines.length - bodyLinesPerPage) : 0;
    let offset = 0;
    let paused = false;
    let stopped = false;
    let inFlight = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let currentInterval = 0;

    const stopTimer = () => {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      if (this.activeDisplayCleanup === stopTimer) {
        this.activeDisplayCleanup = null;
      }
    };

    const renderWindow = async () => {
      const slice = lines.slice(offset, offset + bodyLinesPerPage).join('\n');
      const body = headerFn ? (slice ? `${headerFn()}\n${slice}` : headerFn()) : slice;
      await this.sendTextPage(body, 'streaming', 1, 1);
    };

    /**
     * A header function can declare its own refresh cadence via a `tickMs`
     * property (see `createCountdownHeader`). The effective interval is the
     * smaller of the scroll interval and the header cadence, re-evaluated on
     * every tick so an adaptive header (minutes -> seconds) can speed up.
     */
    const desiredInterval = (): number => {
      const tick = headerFn?.tickMs;
      const headerTick = typeof tick === 'number' && tick > 0 ? tick : Number.POSITIVE_INFINITY;
      return Math.min(safeIntervalMs, headerTick);
    };

    const applyInterval = (ms: number) => {
      if (timer) clearInterval(timer);
      currentInterval = ms;
      timer = setInterval(tick, ms);
    };

    const tick = () => {
      if (paused || stopped || inFlight) return;
      const desired = Math.max(100, desiredInterval());
      if (!Number.isFinite(desired)) {
        if (maxOffset === 0) {
          stopTimer();
          return;
        }
        if (currentInterval !== safeIntervalMs) applyInterval(safeIntervalMs);
      } else if (desired !== currentInterval) {
        applyInterval(desired);
      }
      if (maxOffset > 0) {
        if (offset < maxOffset) {
          offset += 1;
        } else if (loop) {
          offset = 0;
        } else {
          stopTimer();
          return;
        }
      }
      inFlight = true;
      void renderWindow()
        .catch(() => {})
        .finally(() => {
          inFlight = false;
        });
    };

    await renderWindow();

    const headerTick = headerFn?.tickMs;
    const hasDynamicHeader =
      headerFn !== null && typeof headerTick === 'number' && headerTick > 0;
    if (maxOffset > 0 || hasDynamicHeader) {
      this.activeDisplayCleanup = stopTimer;
      applyInterval(Math.max(100, desiredInterval()));
    }

    return {
      get isPaused() { return paused; },
      pause: () => { paused = true; },
      resume: () => { paused = false; },
      stop: async (clear = false) => {
        stopTimer();
        if (clear) await this.clearScreen();
      },
    };
  }

  async clearScreen(): Promise<void> {
    this.clearActiveDisplay();
    await this.enqueueTx(() => this.sendBothArms(buildClearPacket()));
  }

  /** Sets display brightness (0-42) or enables auto-brightness (right arm command). */
  async setBrightness(level: number, auto = false): Promise<void> {
    const packet = buildBrightnessPacket(level, auto);
    await this.enqueueTx(() => this.writeArm('right', packet));
  }

  async setSilentMode(enabled: boolean): Promise<void> {
    await this.enqueueTx(() => this.sendBothArms(buildSilentModePacket(enabled)));
  }

  /** Queries current Silent Mode status (`0x2B`); result arrives via `'silentMode'` event. */
  async requestSilentMode(side?: ArmSide): Promise<void> {
    if (side !== undefined) {
      assertArmSide(side);
    }
    const targetSide: ArmSide =
      side ?? (this.arms.right?.device.gatt?.connected ? 'right' : 'left');
    await this.enqueueTx(() => this.writeArm(targetSide, buildSilentModeQueryPacket()));
  }

  /** Requests battery percentage; results arrive via the 'battery' event. */
  async requestBattery(side: ArmSide = 'right'): Promise<void> {
    assertArmSide(side);
    await this.enqueueTx(() => this.writeArm(side, buildBatteryQueryPacket()));
  }

  /**
   * Converts an image, canvas, RGBA buffer, or raw 576x136 1-bit BMP and streams it
   * to both connected arms (`0x15` packets -> `0x20` end -> `0x16` CRC32-XZ).
   */
  async showBitmap(source: BmpImageSource, options: BmpSendOptions = {}): Promise<void> {
    this.clearActiveDisplay();
    const bmp = await imageToG1Bmp(source, options);
    const { dataPackets, endPacket, crcPacket } = buildBmpPackets(bmp);
    const rawDelay = options.packetDelayMs ?? 8;
    const packetDelayMs = Number.isFinite(rawDelay)
      ? Math.max(0, Math.min(100, Math.floor(rawDelay)))
      : 8;

    await this.enqueueTx(async () => {
      for (const side of ['left', 'right'] as const) {
        if (!this.arms[side]?.device.gatt?.connected) continue;

        for (let i = 0; i < dataPackets.length; i++) {
          await this.writeArm(side, dataPackets[i]);
          if (options.onProgress) {
            try {
              options.onProgress({
                side,
                sentPackets: i + 1,
                totalPackets: dataPackets.length,
                percent: Math.round(((i + 1) / dataPackets.length) * 100),
              });
            } catch (err) {
              this.reportObserverError(err);
            }
          }
          if (packetDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, packetDelayMs));
          }
        }

        const endAck = this.waitForAck(side, OPCODE.BMP_END, 3000);
        await this.writeArm(side, endPacket);
        await endAck;

        const crcAck = this.waitForAck(side, OPCODE.BMP_CRC, 2000);
        await this.writeArm(side, crcPacket);
        await crcAck;
      }
    });
  }

  /** Sends a native NCS-formatted notification card (`0x4B`, chunked at 176 bytes). */
  async sendNotification(notification: G1Notification): Promise<void> {
    const seq = (this.notifySeq = (this.notifySeq + 1) & 0xff);
    const packets = buildNotificationPackets(notification, seq);
    await this.enqueueTx(async () => {
      for (const packet of packets) {
        await this.sendBothArms(packet, true);
      }
    });
  }

  /** Updates the glasses' app notification whitelist (`0x04`). */
  async setNotificationWhitelist(apps: AppWhitelistEntry[]): Promise<void> {
    const packets = buildWhitelistPackets(apps);
    await this.enqueueTx(async () => {
      for (const packet of packets) {
        await this.sendBothArms(packet, true);
      }
    });
  }

  /** Adds or updates a persistent Quick Note (`0x1E`) in slot `1..4`. */
  async setQuickNote(slot: QuickNoteSlot, title: string, text: string): Promise<void> {
    const packet = buildQuickNoteAddPacket(slot, title, text);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Deletes a persistent Quick Note (`0x1E`) in slot `1..4`. */
  async deleteQuickNote(slot: QuickNoteSlot): Promise<void> {
    const packet = buildQuickNoteDeletePacket(slot);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /**
   * Adjusts virtual display height (`0..8`) and depth (`1..9`) using the firmware's
   * two-step preview (`preview=1`) and commit (`preview=0`) sequence (`0x26 0x08`).
   */
  async setDisplayPosition(
    height: number,
    depth: number,
    options: DisplayPositionOptions = {},
  ): Promise<void> {
    const rawDelay = options.commitDelayMs ?? 350;
    const commitDelayMs = Number.isFinite(rawDelay)
      ? Math.max(0, Math.min(5000, Math.floor(rawDelay)))
      : 350;

    const previewSeq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
    const previewPacket = buildDisplayPositionPacket(height, depth, true, previewSeq);
    const commitSeq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
    const commitPacket = buildDisplayPositionPacket(height, depth, false, commitSeq);

    await this.enqueueTx(async () => {
      await this.sendBothArms(previewPacket);
      if (commitDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, commitDelayMs));
      }
      await this.sendBothArms(commitPacket);
    });
  }

  /** Shows or hides the G1 dashboard at position `0..8` (`0x26 0x07`). */
  async setDashboardVisible(visible: boolean, position = 0): Promise<void> {
    const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
    const packet = buildDashboardVisibilityPacket(visible, position, seq);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Syncs local clock, timezone, weather icon, and temperature to the dashboard (`0x06`). */
  async syncDashboard(options: DashboardSyncOptions = {}): Promise<void> {
    const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
    const packet = buildDashboardTimeSyncPacket(options, seq);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Synchronizes the glasses' local date and time (`0x06 0x16`). Called automatically on connect unless `autoSyncTime: false`. */
  async syncTime(
    date: Date = new Date(),
    options: Omit<DashboardSyncOptions, 'date'> = {},
  ): Promise<void> {
    await this.syncDashboard({ ...options, date });
  }

  /** Configures head-up wake angle (`0..60` degrees, `0x0B`). */
  async setHeadUpAngle(angle: number): Promise<void> {
    const packet = buildHeadUpAnglePacket(angle);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Configures persistent head-up display mode (`'dashboard' | 'none'`, `0x08`). */
  async setHeadUpMode(mode: HeadUpMode): Promise<void> {
    const packet = buildHeadUpModePacket(mode);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Configures persistent double-tap temple gesture action (`0x26 0x06`). */
  async setDoubleTapAction(action: DoubleTapAction): Promise<void> {
    const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
    const packet = buildDoubleTapActionPacket(action, seq);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /** Enables or disables optical/capacitive wear detection (`0x27`). */
  async setWearDetection(enabled: boolean): Promise<void> {
    const packet = buildWearDetectionPacket(enabled);
    await this.enqueueTx(() => this.sendBothArms(packet));
  }

  /**
   * Starts a turn-by-turn navigation card session (`0x0A`) with optional blank map bootstrap
   * and periodic master SYNC keepalive, returning a controller for updates and arrival/exit.
   */
  async startNavigation(
    info: NavigationInfo,
    options: NavigationStartOptions = {},
  ): Promise<NavigationController> {
    this.clearActiveDisplay();

    const bootstrapMaps = options.bootstrapMaps ?? true;
    const rawDelay = options.packetDelayMs ?? 4;
    const packetDelayMs = Number.isFinite(rawDelay)
      ? Math.max(0, Math.min(50, Math.floor(rawDelay)))
      : 4;
    const rawSyncMs = options.syncIntervalMs ?? 5000;
    const syncIntervalMs = Number.isFinite(rawSyncMs) ? Math.max(0, Math.floor(rawSyncMs)) : 5000;

    const nextSeq = () => {
      const s = this.navSeq & 0xff;
      this.navSeq = (this.navSeq + 1) & 0xff;
      return s;
    };

    const sendMapSequence = async (miniMap: Uint8Array, panoramic: Uint8Array) => {
      const miniRes = buildNavMiniMapPackets(this.navSeq, miniMap);
      this.navSeq = miniRes.nextSeq;
      const panoRes = buildNavPanoramicPackets(this.navSeq, panoramic);
      this.navSeq = panoRes.nextSeq;
      const allMapPackets = [...miniRes.packets, ...panoRes.packets];

      for (const side of ['left', 'right'] as const) {
        if (!this.arms[side]?.device.gatt?.connected) continue;
        for (const packet of allMapPackets) {
          await this.writeArm(side, packet);
          if (packetDelayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, packetDelayMs));
          }
        }
      }
    };

    const initialTripPacket = buildNavTripStatusPacket(nextSeq(), info);
    await this.enqueueTx(async () => {
      await this.sendBothArms(buildClearPacket());
      await this.sendBothArms(buildNavInitPacket(nextSeq()));
      await this.sendBothArms(buildNavSyncPacket(nextSeq()));
      if (bootstrapMaps) {
        const mini = options.miniMapBytes ?? buildNavBlankMiniMap();
        const pano = options.panoramicMapBytes ?? buildNavBlankPanoramicMap();
        await sendMapSequence(mini, pano);
      }
      await this.sendBothArms(initialTripPacket);
      await this.sendBothArms(buildNavSyncPacket(nextSeq()));
    });

    let active = true;
    let syncTimer: ReturnType<typeof setInterval> | null = null;

    const stopTimerOnly = () => {
      active = false;
      if (syncTimer !== null) {
        clearInterval(syncTimer);
        syncTimer = null;
      }
      if (this.activeDisplayCleanup === stopTimerOnly) {
        this.activeDisplayCleanup = null;
      }
    };

    this.activeDisplayCleanup = stopTimerOnly;

    if (syncIntervalMs > 0) {
      syncTimer = setInterval(() => {
        if (!active) return;
        const targetSide: ArmSide = this.arms.right?.device.gatt?.connected ? 'right' : 'left';
        const packet = buildNavSyncPacket(nextSeq());
        void this.enqueueTx(() => this.writeArm(targetSide, packet)).catch(() => {});
      }, syncIntervalMs);
    }

    return {
      get isActive() {
        return active;
      },
      update: async (nextInfo: NavigationInfo) => {
        if (!active) return;
        const tripPacket = buildNavTripStatusPacket(nextSeq(), nextInfo);
        await this.enqueueTx(async () => {
          await this.sendBothArms(tripPacket);
          await this.sendBothArms(buildNavSyncPacket(nextSeq()));
        });
      },
      arrive: async (prompt = 'Arrived') => {
        if (!active) return;
        const arrivedPacket = buildNavArrivedPacket(nextSeq(), prompt);
        stopTimerOnly();
        await this.enqueueTx(() => this.sendBothArms(arrivedPacket));
      },
      stop: async () => {
        const wasActive = active;
        stopTimerOnly();
        if (!wasActive) return;
        await this.enqueueTx(async () => {
          await this.sendBothArms(buildNavExitPacket(nextSeq()));
          await this.sendBothArms(buildClearPacket());
        });
      },
    };
  }

  /**
   * Opens the glasses microphone (`0x0E 0x01`), subscribes optional initial observer(s) to
   * continuous inbound LC3 audio frames (`0xF1`), and returns a stream controller.
   */
  async startMicrophone(
    observer?: MicStreamObserver | ((chunk: MicAudioChunk) => void),
    options: MicStreamOptions = {},
  ): Promise<MicStreamController> {
    if (options.side !== undefined) {
      assertArmSide(options.side);
    }
    const targetSide: ArmSide =
      options.side ??
      (this.arms.right?.device.gatt?.connected
        ? 'right'
        : this.arms.left?.device.gatt?.connected
          ? 'left'
          : 'right');

    this.clearActiveMic();

    const observers = new Set<MicStreamObserver>();
    const normalizeObserver = (
      obs: MicStreamObserver | ((chunk: MicAudioChunk) => void),
    ): MicStreamObserver => (typeof obs === 'function' ? { onData: obs } : obs);

    if (observer) {
      observers.add(normalizeObserver(observer));
    }

    let active = true;
    let packetCount = 0;
    let bytesReceived = 0;

    const unsubscribeAudio = this.on('audioData', (chunk) => {
      if (!active) return;
      packetCount += 1;
      bytesReceived += chunk.data.length;
      for (const entry of Array.from(observers)) {
        try {
          entry.onData(chunk);
        } catch (err) {
          if (entry.onError) {
            try {
              entry.onError(err instanceof Error ? err : new Error(String(err)));
            } catch (nestedErr) {
              this.reportObserverError(nestedErr);
            }
          } else {
            this.reportObserverError(err);
          }
        }
      }
    });

    const teardown = () => {
      if (!active) return;
      active = false;
      unsubscribeAudio();
      for (const entry of Array.from(observers)) {
        try {
          entry.onStateChange?.(false);
        } catch (err) {
          this.reportObserverError(err);
        }
      }
      observers.clear();
      if (this.activeMicCleanup === teardown) {
        this.activeMicCleanup = null;
        this.activeMicSide = null;
      }
    };

    this.activeMicSide = targetSide;
    this.activeMicCleanup = teardown;

    try {
      await this.enqueueTx(async () => {
        if (this.arms[targetSide]?.device.gatt?.connected) {
          const ack = this.waitForAck(targetSide, OPCODE.MIC_CONTROL, 1000);
          await this.writeArm(targetSide, buildMicControlPacket(true));
          await ack;
        } else {
          await this.writeArm(targetSide, buildMicControlPacket(true));
        }
      });
    } catch (err) {
      teardown();
      throw err;
    }

    for (const entry of Array.from(observers)) {
      try {
        entry.onStateChange?.(true);
      } catch (err) {
        this.reportObserverError(err);
      }
    }

    return {
      get isActive() {
        return active;
      },
      get side() {
        return targetSide;
      },
      get packetCount() {
        return packetCount;
      },
      get bytesReceived() {
        return bytesReceived;
      },
      subscribe: (nextObserver) => {
        const normalized = normalizeObserver(nextObserver);
        if (!active) {
          try {
            normalized.onStateChange?.(false);
          } catch (err) {
            this.reportObserverError(err);
          }
          return () => {};
        }
        observers.add(normalized);
        return () => {
          observers.delete(normalized);
        };
      },
      stop: async () => {
        const wasActive = active;
        teardown();
        if (wasActive && this.arms[targetSide]?.device.gatt?.connected) {
          await this.stopMicrophone(targetSide);
        }
      },
    };
  }

  /** Stops microphone streaming (`0x0E 0x00`) and tears down any active mic observers. */
  async stopMicrophone(side?: ArmSide): Promise<void> {
    if (side !== undefined) {
      assertArmSide(side);
    }
    const targetSide: ArmSide = side ?? this.activeMicSide ?? 'right';
    this.clearActiveMic();
    await this.enqueueTx(() => this.writeArm(targetSide, buildMicControlPacket(false)));
  }

  /** Low-level escape hatch to write a raw packet to `'left'`, `'right'`, or `'both'` arms. */
  async sendRawCommand(packet: Uint8Array, options: RawCommandOptions = {}): Promise<void> {
    const target = options.target ?? 'both';
    if (target !== 'both') {
      assertArmSide(target);
      await this.enqueueTx(() => this.writeArm(target, packet));
      return;
    }
    await this.enqueueTx(() => this.sendBothArms(packet, Boolean(options.waitForLeftAck)));
  }

  // --- Low-Level Transport & Keepalive ---

  private enqueueTx<T>(task: () => Promise<T>): Promise<T> {
    const run = this.txQueue.then(task, task);
    this.txQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async sendTextPage(
    text: string,
    mode: 'static' | 'interactive' | 'streaming',
    currentPage: number,
    totalPages: number,
  ): Promise<void> {
    const packets = buildTextPackets({
      text,
      seq: (this.textSeq = (this.textSeq + 1) & 0xff),
      mode,
      currentPage,
      totalPages,
    });

    await this.enqueueTx(async () => {
      for (const packet of packets) {
        await this.sendBothArms(packet, true);
      }
    });
  }

  /**
   * Sends a packet to left arm first, waits for ACK (with timeout fallback), then right arm.
   */
  private async sendBothArms(packet: Uint8Array, waitForLeftAck = false): Promise<void> {
    if (this.arms.left) {
      const ackPromise = waitForLeftAck ? this.waitForAck('left', packet[0] ?? 0, 150) : null;
      await this.writeArm('left', packet);
      if (ackPromise) await ackPromise;
    }
    if (this.arms.right) {
      await this.writeArm('right', packet);
    }
  }

  private async writeArm(side: ArmSide, data: Uint8Array): Promise<void> {
    const arm = this.arms[side];
    if (!arm?.device.gatt?.connected) return;
    await this.writeCharacteristic(arm.tx, data);
  }

  private async writeCharacteristic(
    tx: BluetoothRemoteGATTCharacteristic,
    data: Uint8Array,
  ): Promise<void> {
    if (this.writeMode === 'withResponse') {
      await tx.writeValueWithResponse(data as BufferSource);
    } else {
      await tx.writeValueWithoutResponse(data as BufferSource);
    }
  }

  private waitForAck(side: ArmSide, expectedOpcode: number, timeoutMs: number): Promise<void> {
    const existing = this.ackWaiters[side];
    if (existing) {
      clearTimeout(existing.timer);
      delete this.ackWaiters[side];
      existing.resolve();
    }

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delete this.ackWaiters[side];
        resolve();
      }, timeoutMs);

      this.ackWaiters[side] = {
        opcode: expectedOpcode,
        timer,
        resolve: () => {
          clearTimeout(timer);
          delete this.ackWaiters[side];
          resolve();
        },
      };
    });
  }

  private handleInbound(side: ArmSide, bytes: Uint8Array): void {
    this.emit('raw', { side, opcode: bytes[0] ?? 0, payload: bytes.slice() });

    const decoded = decodeInboundPacket(side, bytes);
    if (!decoded) return;

    switch (decoded.type) {
      case 'ack': {
        const waiter = this.ackWaiters[side];
        if (waiter && waiter.opcode === decoded.opcode) {
          waiter.resolve();
        }
        break;
      }
      case 'tap':
        this.emit('tap', { side: decoded.side, count: decoded.count });
        break;
      case 'longPressStart':
        this.emit('longPressStart', { side: decoded.side });
        break;
      case 'longPressEnd':
        this.emit('longPressEnd', { side: decoded.side });
        break;
      case 'headTilt':
        this.emit('headTilt', { side: decoded.side, direction: decoded.direction });
        break;
      case 'wearState':
        this.emit('wearState', { side: decoded.side, worn: decoded.worn });
        break;
      case 'battery':
        this.emit('battery', { side: decoded.side, percent: decoded.percent });
        break;
      case 'silentMode':
        this.emit('silentMode', { side: decoded.side, enabled: decoded.enabled });
        break;
      case 'audioData':
        this.emit('audioData', {
          side: decoded.side,
          seq: decoded.seq,
          data: decoded.data,
          timestamp: Date.now(),
        });
        break;
    }
  }

  private ensureHeartbeat(): void {
    if (this.heartbeatTimer) return;
    // G1 firmware drops idle links after ~32s; EvenDemoApp pulses 0x25 every 8s.
    this.heartbeatTimer = setInterval(() => {
      this.heartbeatSeq = (this.heartbeatSeq + 1) & 0xff;
      const packet = buildHeartbeatPacket(this.heartbeatSeq);
      void this.enqueueTx(() => this.sendBothArms(packet, false)).catch(() => {});
    }, 8_000);
  }

  private stopHeartbeat(): void {
    if (!this.heartbeatTimer) return;
    clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
