import { imageToG1Bmp } from './bmp.js';
import { NUS_RX_CHAR_UUID, NUS_SERVICE_UUID, NUS_TX_CHAR_UUID, OPCODE, buildBatteryQueryPacket, buildBmpPackets, buildBrightnessPacket, buildBrightnessQueryPacket, buildClearPacket, buildDashboardLayoutPacket, buildDashboardSchedulePacket, buildDashboardStocksPacket, buildDashboardTimeSyncPacket, buildDashboardVisibilityPacket, buildDeviceInfoQueryPacket, buildDisplayPositionPacket, buildDisplayPositionQueryPacket, buildDoubleTapActionPacket, buildHardwareCountdownPacket, buildHardwareSettingQueryPacket, buildHeadUpAnglePacket, buildHeadUpMicDisablePacket, buildHeadUpModePacket, buildHeartbeatPacket, buildInitPacket, buildLiveTextDashboardProbePacket, buildLiveTextInitPacket, buildLiveTextKeepalivePacket, buildLiveTextPackets, buildLongPressEnablePacket, buildMicControlPacket, buildNavArrivedPacket, buildNavBlankMiniMap, buildNavBlankPanoramicMap, buildNavExitPacket, buildNavInitPacket, buildNavMiniMapPackets, buildNavPanoramicPackets, buildNavSyncPacket, buildNavTripStatusPacket, buildNotificationAutoDisplayPacket, buildNotificationPackets, buildQuickNoteAddPacket, buildQuickNoteDeletePacket, buildReadbackQueryPacket, buildSerialNumberQueryPacket, buildSilentModePacket, buildSilentModeQueryPacket, buildSystemStatusQueryPacket, buildTeleprompterExitPacket, buildTeleprompterInitPackets, buildTeleprompterPositionPacket, buildTeleprompterSyncPacket, buildTeleprompterTextPackets, buildTextPackets, buildUnpairPacket, buildWearDetectionPacket, buildWhitelistPackets, decodeInboundPacket, detectSideFromName, isEvenG1DeviceName, paginateLines, wrapLines, } from './protocol.js';
class GattTimeoutError extends Error {
    constructor(step, deviceName, timeoutMs) {
        super(`Timed out during ${step} for "${deviceName ?? 'Even G1'}" after ${timeoutMs}ms. For first-time pairing, place the glasses in the plugged-in charging case for 5s, open the lid to enter pairing mode, and ensure no phone or other app is connected.`);
        this.name = 'GattTimeoutError';
    }
}
function assertArmSide(side) {
    if (side !== 'left' && side !== 'right') {
        throw new RangeError(`Invalid arm side: ${String(side)}. Expected 'left' or 'right'.`);
    }
}
export class EvenG1Client {
    writeMode;
    connectTimeoutMs;
    autoSyncTime;
    arms = {};
    listeners = new Map();
    ackWaiters = {};
    txQueue = Promise.resolve();
    activeDisplayCleanup = null;
    activeMicCleanup = null;
    activeMicSide = null;
    heartbeatTimer = null;
    textSeq = 0;
    liveTextSeq = 0;
    liveKeepaliveSeq = 0;
    notifySeq = 0;
    settingsSeq = 0;
    timeSeq = 0;
    navSeq = 0x40;
    teleprompterSeq = 0;
    teleprompterSyncSeq = 0;
    heartbeatSeq = 0;
    constructor(options = {}) {
        const mode = options.writeMode ?? 'withoutResponse';
        if (mode !== 'withoutResponse' && mode !== 'withResponse') {
            throw new RangeError(`Invalid writeMode: ${String(mode)}. Expected 'withoutResponse' or 'withResponse'.`);
        }
        const timeout = options.connectTimeoutMs ?? 30_000;
        if (!Number.isFinite(timeout) || timeout <= 0) {
            throw new RangeError(`Invalid connectTimeoutMs: ${String(options.connectTimeoutMs)}. Expected a positive finite number.`);
        }
        this.writeMode = mode;
        this.connectTimeoutMs = timeout;
        this.autoSyncTime = options.autoSyncTime ?? true;
    }
    // --- Connection State & Events ---
    get connectionState() {
        const left = Boolean(this.arms.left?.device.gatt?.connected);
        const right = Boolean(this.arms.right?.device.gatt?.connected);
        const status = left && right ? 'connected' : left || right ? 'partial' : 'disconnected';
        return { left, right, status };
    }
    on(event, listener) {
        let set = this.listeners.get(event);
        if (!set) {
            set = new Set();
            this.listeners.set(event, set);
        }
        set.add(listener);
        return () => this.off(event, listener);
    }
    off(event, listener) {
        this.listeners.get(event)?.delete(listener);
    }
    emit(event, payload) {
        const set = this.listeners.get(event);
        if (!set)
            return;
        for (const fn of Array.from(set)) {
            try {
                fn(payload);
            }
            catch (err) {
                if (typeof reportError === 'function') {
                    reportError(err);
                }
                else {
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
     *
     * For reliable Web Bluetooth pairing and persistent device handles on desktop Chrome,
     * enable `chrome://flags/#enable-experimental-web-platform-features` and
     * `chrome://flags/#enable-web-bluetooth-new-permissions-backend`.
     */
    async pairArm(expectedSide) {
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
     * Requires browser support for `navigator.bluetooth.getDevices()` and persistent
     * BLE permissions — on desktop Chrome, install as a PWA or enable
     * `chrome://flags/#enable-experimental-web-platform-features` and
     * `chrome://flags/#enable-web-bluetooth-new-permissions-backend`.
     */
    async reconnect() {
        if (typeof navigator === 'undefined' || !navigator.bluetooth?.getDevices) {
            return this.connectionState;
        }
        const permitted = await navigator.bluetooth.getDevices();
        const g1Devices = permitted.filter((d) => isEvenG1DeviceName(d.name));
        const targets = {};
        const unassigned = [];
        for (const device of g1Devices) {
            const detected = detectSideFromName(device.name);
            if (detected) {
                if (!this.arms[detected]?.device.gatt?.connected && !targets[detected]) {
                    targets[detected] = device;
                }
            }
            else {
                unassigned.push(device);
            }
        }
        for (const device of unassigned) {
            const fallbackSide = !this.arms.left?.device.gatt?.connected && !targets.left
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
        await Promise.allSettled(['left', 'right'].map(async (side) => {
            const device = targets[side];
            if (!device)
                return;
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
            }
            catch {
                // Device may be asleep in its case, out of range, or held by another host; skip silently.
            }
        }));
        return this.connectionState;
    }
    disconnect() {
        this.clearActiveDisplay();
        this.clearActiveMic();
        this.stopHeartbeat();
        for (const side of ['left', 'right']) {
            this.detachArm(side, true);
        }
        this.emit('connectionChange', this.connectionState);
    }
    async withTimeout(promise, step, deviceName, timeoutMs = this.connectTimeoutMs) {
        let timer;
        try {
            return await Promise.race([
                promise,
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        reject(new GattTimeoutError(step, deviceName, timeoutMs));
                    }, timeoutMs);
                }),
            ]);
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
        }
    }
    async waitForAdvertisement(device, timeoutMs = 3_000) {
        if (typeof device.watchAdvertisements !== 'function') {
            return false;
        }
        const controller = new AbortController();
        let timer;
        let onAdvertisement;
        try {
            const seenPromise = new Promise((resolve) => {
                onAdvertisement = () => resolve(true);
                device.addEventListener('advertisementreceived', onAdvertisement, { once: true });
                timer = setTimeout(() => resolve(false), timeoutMs);
            });
            await device.watchAdvertisements({ signal: controller.signal });
            return await seenPromise;
        }
        catch {
            return false;
        }
        finally {
            if (timer !== undefined)
                clearTimeout(timer);
            if (onAdvertisement) {
                device.removeEventListener('advertisementreceived', onAdvertisement);
            }
            controller.abort();
        }
    }
    async attachDevice(side, device, timeoutMs = this.connectTimeoutMs) {
        try {
            await this.attachDeviceOnce(side, device, timeoutMs);
        }
        catch (err) {
            if (err instanceof GattTimeoutError)
                throw err;
            // OS BLE bonding or stale GATT sessions can interrupt the first connect; settle briefly and retry once.
            await new Promise((resolve) => setTimeout(resolve, 250));
            await this.attachDeviceOnce(side, device, timeoutMs);
        }
    }
    async attachDeviceOnce(side, device, timeoutMs = this.connectTimeoutMs) {
        if (!device.gatt) {
            throw new Error('Bluetooth device does not expose a GATT server.');
        }
        if (this.arms[side]) {
            this.detachArm(side, false);
        }
        let rx;
        let onNotify;
        let onDisconnect;
        try {
            const server = await this.withTimeout(device.gatt.connect(), 'gatt.connect', device.name, timeoutMs);
            if (!device.gatt.connected || server.connected === false) {
                throw new Error('GATT server disconnected immediately after connect.');
            }
            const service = await this.withTimeout(server.getPrimaryService(NUS_SERVICE_UUID), 'getPrimaryService(NUS)', device.name, timeoutMs);
            const tx = await this.withTimeout(service.getCharacteristic(NUS_TX_CHAR_UUID), 'getCharacteristic(TX)', device.name, timeoutMs);
            rx = await this.withTimeout(service.getCharacteristic(NUS_RX_CHAR_UUID), 'getCharacteristic(RX)', device.name, timeoutMs);
            onNotify = (event) => {
                const value = event.target.value;
                if (!value)
                    return;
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
            await this.withTimeout(rx.startNotifications(), 'startNotifications(RX)', device.name, timeoutMs);
            await this.withTimeout(this.writeCharacteristic(tx, buildInitPacket()), 'init(0x4D)', device.name, timeoutMs);
            if (this.autoSyncTime) {
                const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
                await this.withTimeout(this.writeCharacteristic(tx, buildDashboardTimeSyncPacket({ date: new Date() }, seq)), 'timeSync(0x06)', device.name, timeoutMs);
            }
            this.arms[side] = { device, tx, rx, onNotify, onDisconnect };
            this.ensureHeartbeat();
            this.emit('connectionChange', this.connectionState);
        }
        catch (err) {
            if (rx && onNotify) {
                rx.removeEventListener('characteristicvaluechanged', onNotify);
            }
            if (onDisconnect) {
                device.removeEventListener('gattserverdisconnected', onDisconnect);
            }
            try {
                // Call disconnect() unconditionally so pending CoreBluetooth/Web Bluetooth connects are cancelled on timeout.
                device.gatt.disconnect();
            }
            catch {
                // Ignore disconnect errors during cleanup.
            }
            throw err;
        }
    }
    detachArm(side, disconnectGatt) {
        const waiter = this.ackWaiters[side];
        if (waiter) {
            clearTimeout(waiter.timer);
            delete this.ackWaiters[side];
            waiter.resolve();
        }
        const arm = this.arms[side];
        if (!arm)
            return;
        arm.rx.removeEventListener('characteristicvaluechanged', arm.onNotify);
        arm.device.removeEventListener('gattserverdisconnected', arm.onDisconnect);
        if (disconnectGatt && arm.device.gatt?.connected) {
            arm.device.gatt.disconnect();
        }
        delete this.arms[side];
    }
    // --- Display Strategies ---
    clearActiveDisplay() {
        const cleanup = this.activeDisplayCleanup;
        this.activeDisplayCleanup = null;
        cleanup?.();
    }
    clearActiveMic() {
        const cleanup = this.activeMicCleanup;
        this.activeMicCleanup = null;
        this.activeMicSide = null;
        cleanup?.();
    }
    reportObserverError(err) {
        if (typeof reportError === 'function') {
            reportError(err);
        }
        else {
            console.error(err);
        }
    }
    /** Displays a single static screen of wrapped text (truncated to 1 page). */
    async showStaticText(text, options = {}) {
        this.clearActiveDisplay();
        const { mode = 'static', charsPerLine = 40, linesPerPage = 5 } = options;
        const page = paginateLines(wrapLines(text, charsPerLine), linesPerPage)[0];
        await this.sendTextPage(page, mode, 1, 1);
    }
    /**
     * Wraps long text into pages, displays page 1, and returns a controller.
     * When `bindTouchNavigation` is true, uses 0x51 mode so left/right single taps turn pages.
     */
    async showPaginatedText(text, options = {}) {
        this.clearActiveDisplay();
        const { charsPerLine = 40, linesPerPage = 5, bindTouchNavigation = true, } = options;
        const pages = paginateLines(wrapLines(text, charsPerLine), linesPerPage);
        const mode = bindTouchNavigation ? 'interactive' : 'static';
        let currentIndex = 0;
        const render = async (idx) => {
            currentIndex = Math.max(0, Math.min(pages.length - 1, idx));
            await this.sendTextPage(pages[currentIndex], mode, currentIndex + 1, pages.length);
        };
        await render(0);
        let unsubscribeTap = null;
        if (bindTouchNavigation) {
            unsubscribeTap = this.on('tap', ({ side, count }) => {
                if (count !== 1)
                    return;
                if (side === 'right' && currentIndex < pages.length - 1) {
                    void render(currentIndex + 1).catch(() => { });
                }
                if (side === 'left' && currentIndex > 0) {
                    void render(currentIndex - 1).catch(() => { });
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
                if (!Number.isFinite(pageIndex))
                    return Promise.resolve();
                return render(Math.floor(pageIndex));
            },
            destroy,
        };
    }
    /**
     * Teleprompter-style scrolling: shifts a 5-line sliding window down by 1 line per interval.
     */
    async showScrollingText(text, options = {}) {
        this.clearActiveDisplay();
        const { charsPerLine = 40, linesPerPage = 5, lineIntervalMs = 1400, loop = false, headerLine, autoAdvance = true, onLineChange, } = options;
        const headerFn = typeof headerLine === 'function'
            ? headerLine
            : headerLine !== undefined
                ? () => headerLine
                : null;
        const safeLinesPerPage = Number.isFinite(linesPerPage) && linesPerPage >= 1 ? Math.floor(linesPerPage) : 5;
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
        let hasOpenedSurface = false;
        let lastRenderedBody = '';
        let lastScrollAt = Date.now();
        let timer = null;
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
        const renderWindow = async (force = false) => {
            const visibleLines = lines.slice(offset, offset + bodyLinesPerPage);
            const slice = visibleLines.join('\n');
            const body = headerFn ? (slice ? `${headerFn()}\n${slice}` : headerFn()) : slice;
            if (!force && body === lastRenderedBody)
                return;
            // Open once with 0x31 (streaming), then switch to 0x51 (interactive) and write L+R
            // concurrently to eliminate left-eye ACK skew and repeated gutter re-renders.
            const frameMode = hasOpenedSurface ? 'interactive' : 'streaming';
            hasOpenedSurface = true;
            lastRenderedBody = body;
            await this.sendTextPage(body, frameMode, 1, 1, true);
            if (onLineChange) {
                try {
                    onLineChange({
                        lineIndex: offset,
                        totalLines: lines.length,
                        visibleLines: visibleLines.slice(),
                    });
                }
                catch (err) {
                    this.reportObserverError(err);
                }
            }
        };
        /**
         * A header function can declare its own refresh cadence via a `tickMs`
         * property (see `createCountdownHeader`). The effective interval is the
         * smaller of the scroll interval and the header cadence, re-evaluated on
         * every tick so an adaptive header (minutes -> 5s steps) stays accurate.
         */
        const desiredInterval = () => {
            const tick = headerFn?.tickMs;
            const headerTick = typeof tick === 'number' && tick > 0 ? tick : Number.POSITIVE_INFINITY;
            if (!autoAdvance)
                return headerTick;
            return Math.min(safeIntervalMs, headerTick);
        };
        const applyInterval = (ms) => {
            if (timer)
                clearInterval(timer);
            currentInterval = ms;
            timer = setInterval(tick, ms);
        };
        const tick = () => {
            if (paused || stopped || inFlight)
                return;
            const desired = Math.max(100, desiredInterval());
            if (!Number.isFinite(desired)) {
                if (!autoAdvance || maxOffset === 0) {
                    if (timer) {
                        clearInterval(timer);
                        timer = null;
                        currentInterval = 0;
                    }
                    if (maxOffset === 0 && !autoAdvance) {
                        stopTimer();
                    }
                    return;
                }
                if (currentInterval !== safeIntervalMs)
                    applyInterval(safeIntervalMs);
            }
            else if (desired !== currentInterval) {
                applyInterval(desired);
            }
            const now = Date.now();
            const scrollDue = autoAdvance && maxOffset > 0 && now - lastScrollAt >= Math.max(50, safeIntervalMs - 20);
            if (scrollDue) {
                if (offset < maxOffset) {
                    offset += 1;
                    lastScrollAt = now;
                }
                else if (loop) {
                    offset = 0;
                    lastScrollAt = now;
                }
                else {
                    const tickVal = headerFn?.tickMs;
                    const stillTickingHeader = typeof tickVal === 'number' && Number.isFinite(tickVal) && tickVal > 0;
                    if (!stillTickingHeader) {
                        stopTimer();
                        return;
                    }
                }
            }
            inFlight = true;
            void renderWindow(false)
                .catch(() => { })
                .finally(() => {
                inFlight = false;
            });
        };
        await renderWindow(true);
        lastScrollAt = Date.now();
        const headerTick = headerFn?.tickMs;
        const hasDynamicHeader = headerFn !== null && typeof headerTick === 'number' && headerTick > 0;
        this.activeDisplayCleanup = stopTimer;
        if ((autoAdvance && maxOffset > 0) || hasDynamicHeader) {
            applyInterval(Math.max(100, desiredInterval()));
        }
        return {
            get isPaused() { return paused; },
            get currentLineIndex() { return offset; },
            get totalLines() { return lines.length; },
            get lines() { return lines.slice(); },
            pause: () => { paused = true; },
            resume: () => { paused = false; },
            jumpToLine: async (lineIndex) => {
                if (stopped)
                    return;
                const clamped = Number.isFinite(lineIndex)
                    ? Math.max(0, Math.min(maxOffset, Math.floor(lineIndex)))
                    : offset;
                offset = clamped;
                lastScrollAt = Date.now();
                await renderWindow(true);
            },
            stop: async (clear = false) => {
                stopTimer();
                if (clear)
                    await this.clearScreen();
            },
        };
    }
    /**
     * Starts the G1 firmware's native Teleprompter UI (`0x09` / `0x25 sub 0x04`):
     * left-column clock + mode/mic icon, 5-line text column, and right vertical progress bar.
     */
    async startTeleprompter(text, options = {}) {
        this.clearActiveDisplay();
        const clearFirst = options.clearFirst ?? true;
        const rawDelay = options.initDelayMs ?? 100;
        const initDelayMs = Number.isFinite(rawDelay) ? Math.max(0, Math.floor(rawDelay)) : 100;
        const rawSync = options.syncIntervalMs ?? 4000;
        const syncIntervalMs = Number.isFinite(rawSync) ? Math.max(0, Math.floor(rawSync)) : 4000;
        const hasTalkDuration = typeof options.talkDurationMs === 'number' &&
            Number.isFinite(options.talkDurationMs) &&
            options.talkDurationMs > 0;
        const talkDurationMs = hasTalkDuration ? Math.max(100, Math.floor(options.talkDurationMs)) : 0;
        const rawProgressInterval = options.progressIntervalMs ?? 2000;
        const progressIntervalMs = Number.isFinite(rawProgressInterval)
            ? Math.max(50, Math.floor(rawProgressInterval))
            : 2000;
        const countdownSec = Number.isFinite(options.countdownSeconds)
            ? Math.max(0, Math.min(60, Math.round(options.countdownSeconds)))
            : 0;
        let currentText = text;
        let currentProgress = Number.isFinite(options.progressPercent)
            ? Math.max(0, Math.min(100, Math.round(options.progressPercent)))
            : 0;
        let currentMark = 0;
        let active = true;
        let syncTimer = null;
        let progressTimer = null;
        let countdownDelayTimer = null;
        const cleanup = () => {
            active = false;
            if (syncTimer !== null) {
                clearInterval(syncTimer);
                syncTimer = null;
            }
            if (progressTimer !== null) {
                clearInterval(progressTimer);
                progressTimer = null;
            }
            if (countdownDelayTimer !== null) {
                clearTimeout(countdownDelayTimer);
                countdownDelayTimer = null;
            }
            if (this.activeDisplayCleanup === cleanup) {
                this.activeDisplayCleanup = null;
            }
        };
        const seq = (this.teleprompterSeq = (this.teleprompterSeq + 1) & 0xff);
        const initPackets = buildTeleprompterInitPackets(currentText, options, seq);
        await this.enqueueTx(async () => {
            if (clearFirst) {
                await this.sendBothArms(buildClearPacket(), true);
                if (initDelayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, initDelayMs));
                }
            }
            for (const packet of initPackets) {
                await this.sendBothArmsConcurrent(packet);
            }
        });
        this.activeDisplayCleanup = cleanup;
        if (syncIntervalMs > 0) {
            syncTimer = setInterval(() => {
                if (!active)
                    return;
                const syncSeq = (this.teleprompterSyncSeq = (this.teleprompterSyncSeq + 1) & 0xff);
                const syncPkt = buildTeleprompterSyncPacket(syncSeq);
                void this.enqueueTx(() => this.sendBothArmsConcurrent(syncPkt)).catch(() => { });
            }, syncIntervalMs);
        }
        const startTalkProgress = () => {
            if (!active || !hasTalkDuration)
                return;
            const talkStartAt = Date.now();
            const tickProgress = () => {
                if (!active)
                    return;
                const elapsedMs = Math.max(0, Date.now() - talkStartAt);
                const remainingMs = Math.max(0, talkDurationMs - elapsedMs);
                const nextPct = Math.min(100, Math.round((elapsedMs / talkDurationMs) * 100));
                if (nextPct !== currentProgress) {
                    currentProgress = nextPct;
                    const posSeq = (this.teleprompterSeq = (this.teleprompterSeq + 1) & 0xff);
                    const posPkt = buildTeleprompterPositionPacket(currentProgress, currentMark, posSeq);
                    void this.enqueueTx(() => this.sendBothArmsConcurrent(posPkt)).catch(() => { });
                    if (options.onProgress) {
                        try {
                            options.onProgress({
                                progressPercent: currentProgress,
                                elapsedMs,
                                remainingMs,
                            });
                        }
                        catch (err) {
                            this.reportObserverError(err);
                        }
                    }
                }
                if (nextPct >= 100 && progressTimer !== null) {
                    clearInterval(progressTimer);
                    progressTimer = null;
                }
            };
            progressTimer = setInterval(tickProgress, progressIntervalMs);
        };
        if (hasTalkDuration) {
            if (countdownSec > 0) {
                countdownDelayTimer = setTimeout(() => {
                    countdownDelayTimer = null;
                    startTalkProgress();
                }, countdownSec * 1000);
            }
            else {
                startTalkProgress();
            }
        }
        return {
            get isActive() { return active; },
            get text() { return currentText; },
            get progressPercent() { return currentProgress; },
            updateText: async (nextText, updateOptions = {}) => {
                if (!active)
                    return;
                currentText = nextText;
                if (updateOptions.progressPercent !== undefined && Number.isFinite(updateOptions.progressPercent)) {
                    currentProgress = Math.max(0, Math.min(100, Math.round(updateOptions.progressPercent)));
                }
                if (updateOptions.markPosition !== undefined && Number.isFinite(updateOptions.markPosition)) {
                    currentMark = Math.max(0, Math.min(0xffff, Math.floor(updateOptions.markPosition)));
                }
                const nextSeq = (this.teleprompterSeq = (this.teleprompterSeq + 1) & 0xff);
                const pkts = buildTeleprompterTextPackets(currentText, {
                    ...updateOptions,
                    progressPercent: currentProgress,
                    markPosition: currentMark,
                }, nextSeq);
                await this.enqueueTx(async () => {
                    for (const pkt of pkts) {
                        await this.sendBothArmsConcurrent(pkt);
                    }
                });
            },
            setPosition: async (progressPercent, markPosition = currentMark) => {
                if (!active)
                    return;
                if (Number.isFinite(progressPercent)) {
                    currentProgress = Math.max(0, Math.min(100, Math.round(progressPercent)));
                }
                if (Number.isFinite(markPosition)) {
                    currentMark = Math.max(0, Math.min(0xffff, Math.floor(markPosition)));
                }
                const nextSeq = (this.teleprompterSeq = (this.teleprompterSeq + 1) & 0xff);
                const pkt = buildTeleprompterPositionPacket(currentProgress, currentMark, nextSeq);
                await this.enqueueTx(() => this.sendBothArmsConcurrent(pkt));
            },
            stop: async (clear = true) => {
                const wasActive = active;
                cleanup();
                if (!wasActive)
                    return;
                const exitSeq = (this.teleprompterSeq = (this.teleprompterSeq + 1) & 0xff);
                await this.enqueueTx(async () => {
                    await this.sendBothArmsConcurrent(buildTeleprompterExitPacket(exitSeq));
                    if (clear)
                        await this.sendBothArms(buildClearPacket());
                });
            },
        };
    }
    async clearScreen() {
        this.clearActiveDisplay();
        await this.enqueueTx(() => this.sendBothArms(buildClearPacket()));
    }
    /** Sets display brightness (0-42) or enables auto-brightness (right arm command). */
    async setBrightness(level, auto = false) {
        const packet = buildBrightnessPacket(level, auto);
        await this.enqueueTx(() => this.writeArm('right', packet));
    }
    async setSilentMode(enabled) {
        await this.enqueueTx(() => this.sendBothArms(buildSilentModePacket(enabled)));
    }
    /** Queries current Silent Mode status (`0x2B`); result arrives via `'silentMode'` event. */
    async requestSilentMode(side) {
        if (side !== undefined) {
            assertArmSide(side);
        }
        const targetSide = side ?? (this.arms.right?.device.gatt?.connected ? 'right' : 'left');
        await this.enqueueTx(() => this.writeArm(targetSide, buildSilentModeQueryPacket()));
    }
    /** Requests battery percentage; results arrive via the 'battery' event. */
    async requestBattery(side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildBatteryQueryPacket()));
    }
    /**
     * Converts an image, canvas, RGBA buffer, or raw 576x136 1-bit BMP and streams it
     * to both connected arms (`0x15` packets -> `0x20` end -> `0x16` CRC32-XZ).
     */
    async showBitmap(source, options = {}) {
        this.clearActiveDisplay();
        const bmp = await imageToG1Bmp(source, options);
        const { dataPackets, endPacket, crcPacket } = buildBmpPackets(bmp);
        const rawDelay = options.packetDelayMs ?? 8;
        const packetDelayMs = Number.isFinite(rawDelay)
            ? Math.max(0, Math.min(100, Math.floor(rawDelay)))
            : 8;
        await this.streamBmpFrame(buildBmpPackets(bmp), packetDelayMs, options.concurrent === true, options.onProgress);
    }
    /**
     * Streams prebuilt 0x15 data, 0x20 end, and 0x16 CRC packets to the
     * connected arms. Each arm keeps a strictly sequential write loop (one
     * in-flight GATT operation per connection); `concurrent` overlaps the two
     * arms so binocular frames land roughly twice as fast.
     */
    async streamBmpFrame(packets, packetDelayMs, concurrent, onProgress) {
        const { dataPackets, endPacket, crcPacket } = packets;
        await this.enqueueTx(async () => {
            const sendSide = async (side) => {
                if (!this.arms[side]?.device.gatt?.connected)
                    return;
                for (let i = 0; i < dataPackets.length; i++) {
                    await this.writeArm(side, dataPackets[i]);
                    if (onProgress) {
                        try {
                            onProgress({
                                side,
                                sentPackets: i + 1,
                                totalPackets: dataPackets.length,
                                percent: Math.round(((i + 1) / dataPackets.length) * 100),
                            });
                        }
                        catch (err) {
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
            };
            if (concurrent) {
                await Promise.all([sendSide('left'), sendSide('right')]);
            }
            else {
                await sendSide('left');
                await sendSide('right');
            }
        });
    }
    /**
     * Experimental: plays a sequence of bitmap frames on the display,
     * e-ink style. Frames are encoded and packetised up-front; each frame is
     * streamed, held on screen for its duration, then the next frame streams.
     * Supports pause/resume, stepping, jumping, looping, and live frame
     * replacement (`setFrames`) for song-synced sequences such as chords.
     */
    async startBitmapAnimation(frames, options = {}) {
        this.clearActiveDisplay();
        if (!Array.isArray(frames) || frames.length === 0) {
            throw new Error('startBitmapAnimation requires at least one frame');
        }
        const rawFrameDuration = options.frameDurationMs ?? 1000;
        const frameDurationMs = Number.isFinite(rawFrameDuration) && rawFrameDuration >= 50
            ? Math.floor(rawFrameDuration)
            : 1000;
        const loop = options.loop === true;
        const autoplay = options.autoplay !== false;
        const concurrent = options.concurrent === true;
        const onFrame = options.onFrame;
        const rawDelay = options.packetDelayMs ?? 8;
        const packetDelayMs = Number.isFinite(rawDelay)
            ? Math.max(0, Math.min(100, Math.floor(rawDelay)))
            : 8;
        const encodeFrame = async (frame) => {
            if (!frame || frame.image === undefined) {
                throw new Error('each animation frame requires an image');
            }
            const bmp = await imageToG1Bmp(frame.image, options);
            const rawDuration = frame.durationMs ?? frameDurationMs;
            const duration = Number.isFinite(rawDuration) && rawDuration >= 50 ? Math.floor(rawDuration) : frameDurationMs;
            return { packets: buildBmpPackets(bmp), durationMs: duration, label: frame.label };
        };
        let currentFrames = await Promise.all(frames.map(encodeFrame));
        let current = 0;
        let playing = false;
        let paused = false;
        let stopped = false;
        let timer = null;
        let chain = Promise.resolve();
        const cleanup = () => {
            stopped = true;
            playing = false;
            if (timer) {
                clearTimeout(timer);
                timer = null;
            }
            if (this.activeDisplayCleanup === cleanup) {
                this.activeDisplayCleanup = null;
            }
        };
        const showFrame = async (index) => {
            const frame = currentFrames[index];
            await this.streamBmpFrame(frame.packets, packetDelayMs, concurrent);
            if (stopped)
                return;
            if (onFrame) {
                try {
                    onFrame({
                        index,
                        total: currentFrames.length,
                        label: frame.label,
                        startedAt: Date.now(),
                    });
                }
                catch (err) {
                    this.reportObserverError(err);
                }
            }
        };
        const scheduleNext = () => {
            if (stopped || paused || !playing || timer)
                return;
            const delay = Math.max(50, currentFrames[current]?.durationMs ?? frameDurationMs);
            timer = setTimeout(() => {
                timer = null;
                chain = chain
                    .then(async () => {
                    if (stopped || paused || !playing)
                        return;
                    if (current + 1 < currentFrames.length)
                        current += 1;
                    else if (loop)
                        current = 0;
                    else {
                        playing = false;
                        return;
                    }
                    await showFrame(current);
                    scheduleNext();
                })
                    .catch(() => { });
            }, delay);
        };
        await showFrame(0);
        this.activeDisplayCleanup = cleanup;
        if (currentFrames.length > 1 && autoplay) {
            playing = true;
            scheduleNext();
        }
        const controller = {
            get frameCount() {
                return currentFrames.length;
            },
            get currentIndex() {
                return current;
            },
            get isPlaying() {
                return playing && !paused && !stopped;
            },
            get isPaused() {
                return paused && !stopped;
            },
            pause: () => {
                if (stopped)
                    return;
                paused = true;
                if (timer) {
                    clearTimeout(timer);
                    timer = null;
                }
            },
            resume: () => {
                if (stopped)
                    return;
                paused = false;
                playing = true;
                scheduleNext();
            },
            stop: async (clear = false) => {
                const wasStopped = stopped;
                cleanup();
                if (!wasStopped && clear)
                    await this.clearScreen();
            },
            next: () => {
                chain = chain
                    .then(async () => {
                    if (stopped || currentFrames.length < 2)
                        return;
                    current = (current + 1) % currentFrames.length;
                    await showFrame(current);
                    if (playing && !paused)
                        scheduleNext();
                })
                    .catch(() => { });
                return chain;
            },
            prev: () => {
                chain = chain
                    .then(async () => {
                    if (stopped || currentFrames.length < 2)
                        return;
                    current = (current - 1 + currentFrames.length) % currentFrames.length;
                    await showFrame(current);
                    if (playing && !paused)
                        scheduleNext();
                })
                    .catch(() => { });
                return chain;
            },
            goTo: (index) => {
                chain = chain
                    .then(async () => {
                    if (stopped || !Number.isFinite(index))
                        return;
                    current = Math.max(0, Math.min(currentFrames.length - 1, Math.floor(index)));
                    await showFrame(current);
                })
                    .catch(() => { });
                return chain;
            },
            setFrames: async (nextFrames) => {
                if (!Array.isArray(nextFrames) || nextFrames.length === 0) {
                    throw new Error('setFrames requires at least one frame');
                }
                const encoded = await Promise.all(nextFrames.map(encodeFrame));
                currentFrames = encoded;
                current = Math.min(current, currentFrames.length - 1);
                if (stopped)
                    return;
                chain = chain
                    .then(async () => {
                    if (stopped)
                        return;
                    await showFrame(current);
                    if (playing && !paused)
                        scheduleNext();
                })
                    .catch(() => { });
                return chain;
            },
        };
        return controller;
    }
    /** Sends a native NCS-formatted notification card (`0x4B`, chunked at 176 bytes). */
    async sendNotification(notification) {
        const seq = (this.notifySeq = (this.notifySeq + 1) & 0xff);
        const packets = buildNotificationPackets(notification, seq);
        await this.enqueueTx(async () => {
            for (const packet of packets) {
                await this.sendBothArms(packet, true);
            }
        });
    }
    /** Updates the glasses' app notification whitelist (`0x04`). */
    async setNotificationWhitelist(apps) {
        const packets = buildWhitelistPackets(apps);
        await this.enqueueTx(async () => {
            for (const packet of packets) {
                await this.sendBothArms(packet, true);
            }
        });
    }
    /** Sets or cancels a persistent Quick Note (`0x1E`) in slot `1..4`. */
    async setQuickNote(slot, title, text) {
        const packet = buildQuickNoteAddPacket(slot, title, text);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Deletes a persistent Quick Note (`0x1E`) in slot `1..4`. */
    async deleteQuickNote(slot) {
        const packet = buildQuickNoteDeletePacket(slot);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /**
     * Opens the firmware's native low-flicker live-streaming text channel (`0x52` / `0x53`),
     * used for real-time captions and streaming AI replies. Keeps the trailing wrapped rows visible
     * and pulses the `0x53` keepalive every 5 seconds so the firmware 30s timer does not expire.
     */
    async startLiveText(initialText = '', options = {}) {
        this.clearActiveDisplay();
        const clearFirst = options.clearFirst ?? true;
        const rawInitDelay = options.initDelayMs ?? 120;
        const initDelayMs = Number.isFinite(rawInitDelay)
            ? Math.max(0, Math.floor(rawInitDelay))
            : 120;
        const rawKeepalive = options.keepaliveIntervalMs ?? 5000;
        const keepaliveIntervalMs = Number.isFinite(rawKeepalive)
            ? Math.max(0, Math.floor(rawKeepalive))
            : 5000;
        let currentText = initialText;
        let active = true;
        let keepaliveTimer = null;
        const cleanup = () => {
            active = false;
            if (keepaliveTimer !== null) {
                clearInterval(keepaliveTimer);
                keepaliveTimer = null;
            }
            if (this.activeDisplayCleanup === cleanup) {
                this.activeDisplayCleanup = null;
            }
        };
        const waitSettle = async () => {
            if (initDelayMs > 0) {
                await new Promise((resolve) => setTimeout(resolve, initDelayMs));
            }
        };
        await this.enqueueTx(async () => {
            if (clearFirst) {
                await this.sendBothArms(buildClearPacket(), true);
                await waitSettle();
            }
            if (this.arms.right?.device.gatt?.connected) {
                await this.writeArm('right', buildLiveTextDashboardProbePacket());
            }
            await this.sendBothArms(buildLiveTextInitPacket(), false);
            await waitSettle();
            this.liveTextSeq = 1;
        });
        const pushText = async (text) => {
            const { packets, nextSeq } = buildLiveTextPackets(text, this.liveTextSeq, {
                ...options,
                flags: options.flags ?? 0x00,
            });
            this.liveTextSeq = nextSeq === 0 ? 1 : nextSeq;
            await this.enqueueTx(async () => {
                for (const packet of packets) {
                    await this.sendBothArmsConcurrent(packet);
                }
            });
        };
        if (currentText) {
            await pushText(currentText);
        }
        this.activeDisplayCleanup = cleanup;
        if (keepaliveIntervalMs > 0) {
            keepaliveTimer = setInterval(() => {
                if (!active)
                    return;
                this.liveKeepaliveSeq = (this.liveKeepaliveSeq + 1) & 0xff;
                const packet = buildLiveTextKeepalivePacket(this.liveKeepaliveSeq);
                void this.enqueueTx(() => this.sendBothArms(packet, false)).catch(() => { });
            }, keepaliveIntervalMs);
        }
        return {
            get isActive() { return active; },
            get text() { return currentText; },
            update: async (nextText) => {
                if (!active)
                    return;
                currentText = nextText;
                await pushText(currentText);
            },
            append: async (delta) => {
                if (!active || !delta)
                    return;
                currentText = currentText ? `${currentText}${delta}` : delta;
                await pushText(currentText);
            },
            stop: async (clear = false) => {
                cleanup();
                if (clear)
                    await this.clearScreen();
            },
        };
    }
    /** Pushes structured calendar / schedule records (`0x06 sub 0x03`) to the dashboard widget. */
    async setDashboardSchedule(records, options = {}) {
        const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
        const packet = buildDashboardSchedulePacket(records, options, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Pushes structured stocks entries (`0x06 sub 0x04`) to the dashboard widget. */
    async setDashboardStocks(items, options = {}) {
        const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
        const packet = buildDashboardStocksPacket(items, options, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Sets and persists dashboard display mode and custom area (`0x06 sub 0x06`). */
    async setDashboardLayout(displayMode, area = 0) {
        const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
        const packet = buildDashboardLayoutPacket(displayMode, area, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /**
     * Starts or cancels the firmware native countdown timer (`0x07`).
     * Note: firmware 1.6.6 draws corrupted digits on `0x07` (hourglass + alarm still work);
     * use `showScrollingText` + `createCountdownHeader()` for crisp legible timers on fw 1.6.6.
     */
    async setHardwareCountdown(seconds, enabled = true) {
        const packet = buildHardwareCountdownPacket(seconds, enabled);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Configures firmware notification auto-display mode and dwell time (`0x4F`). */
    async setNotificationAutoDisplay(mode, staySeconds = 5) {
        const packet = buildNotificationAutoDisplayPacket(mode, staySeconds);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Enables or disables temple long-press recognition (`0x26 sub 0x07`). */
    async setLongPressEnabled(enabled) {
        const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
        const packet = buildLongPressEnablePacket(enabled, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Enables or disables automatic dashboard mic activation on head-up (`0x26 sub 0x08`). */
    async setHeadUpMicDisabled(disabled) {
        const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
        const packet = buildHeadUpMicDisablePacket(disabled, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /**
     * Sends Bluetooth unpair (`0x47`) to one or both connected arms and disconnects.
     * Warning: re-pairing after unpair requires placing the glasses in the plugged-in charging case for ~5s.
     */
    async unpair(side = 'both') {
        const packet = buildUnpairPacket();
        if (side === 'both') {
            await this.enqueueTx(() => this.sendBothArms(packet));
            this.disconnect();
            return;
        }
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, packet));
        this.detachArm(side, true);
        if (this.connectionState.status === 'disconnected') {
            this.stopHeartbeat();
        }
        this.emit('connectionChange', this.connectionState);
    }
    /** Queries current brightness level & auto-brightness flag (`0x29`); result arrives via `'brightness'` event. */
    async requestBrightness(side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildBrightnessQueryPacket()));
    }
    /** Queries current display height & depth (`0x3B`); result arrives via `'displayPosition'` event. */
    async requestDisplayPosition(side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildDisplayPositionQueryPacket()));
    }
    /** Queries per-lens system status & active screen ID (`0x39`); result arrives via `'systemStatus'` event. */
    async requestSystemStatus(side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildSystemStatusQueryPacket()));
    }
    /** Queries glasses or device serial number (`0x33` / `0x34`); result arrives via `'serialNumber'` event. */
    async requestSerialNumber(kind = 'glasses', side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildSerialNumberQueryPacket(kind)));
    }
    /** Queries device firmware revisions & battery (`0x2C`); emits `'battery'` and (on full frames) `'deviceInfo'`. */
    async requestDeviceInfo(side = 'right', platform = 'android') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildDeviceInfoQueryPacket(platform)));
    }
    /** Queries hardware settings via `0x3F` (double-tap, brightness %, long-press, head-up mic); arrives on `'hardwareSetting'`. */
    async requestHardwareSetting(sub, side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildHardwareSettingQueryPacket(sub)));
    }
    /** Sends any single-byte readback opcode (`0x29..0x3E`); generic responses arrive on `'readback'`. */
    async requestReadback(opcode, side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildReadbackQueryPacket(opcode)));
    }
    /**
     * Queries current device state (battery/firmware, silent mode, brightness, display position,
     * system status, and hardware settings) so companion UIs can populate controls from live hardware state.
     */
    async syncState(side) {
        const targetSide = side ?? (this.arms.right?.device.gatt?.connected ? 'right' : 'left');
        assertArmSide(targetSide);
        await this.enqueueTx(async () => {
            await this.writeArm(targetSide, buildBatteryQueryPacket());
            await this.writeArm(targetSide, buildSilentModeQueryPacket());
            await this.writeArm(targetSide, buildBrightnessQueryPacket());
            await this.writeArm(targetSide, buildDisplayPositionQueryPacket());
            await this.writeArm(targetSide, buildSystemStatusQueryPacket());
            await this.writeArm(targetSide, buildHardwareSettingQueryPacket('doubleTap'));
            await this.writeArm(targetSide, buildHardwareSettingQueryPacket('longPressEnabled'));
            await this.writeArm(targetSide, buildHardwareSettingQueryPacket('headUpMicDisabled'));
        });
    }
    /**
     * Adjusts virtual display height (`0..8`) and depth (`1..9`) using the firmware's
     * two-step preview (`preview=1`) and commit (`preview=0`) sequence (`0x26 0x08`).
     */
    async setDisplayPosition(height, depth, options = {}) {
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
    async setDashboardVisible(visible, position = 0) {
        const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
        const packet = buildDashboardVisibilityPacket(visible, position, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Syncs local clock, timezone, weather icon, and temperature to the dashboard (`0x06`). */
    async syncDashboard(options = {}) {
        const seq = (this.timeSeq = (this.timeSeq + 1) & 0xff);
        const packet = buildDashboardTimeSyncPacket(options, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Synchronizes the glasses' local date and time (`0x06 0x16`). Called automatically on connect unless `autoSyncTime: false`. */
    async syncTime(date = new Date(), options = {}) {
        await this.syncDashboard({ ...options, date });
    }
    /** Configures head-up wake angle (`0..60` degrees, `0x0B`). */
    async setHeadUpAngle(angle) {
        const packet = buildHeadUpAnglePacket(angle);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Configures persistent head-up display mode (`'dashboard' | 'none'`, `0x08`). */
    async setHeadUpMode(mode) {
        const packet = buildHeadUpModePacket(mode);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Configures persistent double-tap temple gesture action (`0x26 0x06`). */
    async setDoubleTapAction(action) {
        const seq = (this.settingsSeq = (this.settingsSeq + 1) & 0xff);
        const packet = buildDoubleTapActionPacket(action, seq);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /** Enables or disables optical/capacitive wear detection (`0x27`). */
    async setWearDetection(enabled) {
        const packet = buildWearDetectionPacket(enabled);
        await this.enqueueTx(() => this.sendBothArms(packet));
    }
    /**
     * Starts a turn-by-turn navigation card session (`0x0A`) with optional blank map bootstrap
     * and periodic master SYNC keepalive, returning a controller for updates and arrival/exit.
     */
    async startNavigation(info, options = {}) {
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
        const sendMapSequence = async (miniMap, panoramic) => {
            const miniRes = buildNavMiniMapPackets(this.navSeq, miniMap);
            this.navSeq = miniRes.nextSeq;
            const panoRes = buildNavPanoramicPackets(this.navSeq, panoramic);
            this.navSeq = panoRes.nextSeq;
            const allMapPackets = [...miniRes.packets, ...panoRes.packets];
            for (const side of ['left', 'right']) {
                if (!this.arms[side]?.device.gatt?.connected)
                    continue;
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
        let syncTimer = null;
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
                if (!active)
                    return;
                const targetSide = this.arms.right?.device.gatt?.connected ? 'right' : 'left';
                const packet = buildNavSyncPacket(nextSeq());
                void this.enqueueTx(() => this.writeArm(targetSide, packet)).catch(() => { });
            }, syncIntervalMs);
        }
        return {
            get isActive() {
                return active;
            },
            update: async (nextInfo) => {
                if (!active)
                    return;
                const tripPacket = buildNavTripStatusPacket(nextSeq(), nextInfo);
                await this.enqueueTx(async () => {
                    await this.sendBothArms(tripPacket);
                    await this.sendBothArms(buildNavSyncPacket(nextSeq()));
                });
            },
            arrive: async (prompt = 'Arrived') => {
                if (!active)
                    return;
                const arrivedPacket = buildNavArrivedPacket(nextSeq(), prompt);
                stopTimerOnly();
                await this.enqueueTx(() => this.sendBothArms(arrivedPacket));
            },
            stop: async () => {
                const wasActive = active;
                stopTimerOnly();
                if (!wasActive)
                    return;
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
    async startMicrophone(observer, options = {}) {
        if (options.side !== undefined) {
            assertArmSide(options.side);
        }
        const targetSide = options.side ??
            (this.arms.right?.device.gatt?.connected
                ? 'right'
                : this.arms.left?.device.gatt?.connected
                    ? 'left'
                    : 'right');
        this.clearActiveMic();
        const observers = new Set();
        const normalizeObserver = (obs) => (typeof obs === 'function' ? { onData: obs } : obs);
        if (observer) {
            observers.add(normalizeObserver(observer));
        }
        let active = true;
        let packetCount = 0;
        let bytesReceived = 0;
        const unsubscribeAudio = this.on('audioData', (chunk) => {
            if (!active)
                return;
            packetCount += 1;
            bytesReceived += chunk.data.length;
            for (const entry of Array.from(observers)) {
                try {
                    entry.onData(chunk);
                }
                catch (err) {
                    if (entry.onError) {
                        try {
                            entry.onError(err instanceof Error ? err : new Error(String(err)));
                        }
                        catch (nestedErr) {
                            this.reportObserverError(nestedErr);
                        }
                    }
                    else {
                        this.reportObserverError(err);
                    }
                }
            }
        });
        const teardown = () => {
            if (!active)
                return;
            active = false;
            unsubscribeAudio();
            for (const entry of Array.from(observers)) {
                try {
                    entry.onStateChange?.(false);
                }
                catch (err) {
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
                }
                else {
                    await this.writeArm(targetSide, buildMicControlPacket(true));
                }
            });
        }
        catch (err) {
            teardown();
            throw err;
        }
        for (const entry of Array.from(observers)) {
            try {
                entry.onStateChange?.(true);
            }
            catch (err) {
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
                    }
                    catch (err) {
                        this.reportObserverError(err);
                    }
                    return () => { };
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
    async stopMicrophone(side) {
        if (side !== undefined) {
            assertArmSide(side);
        }
        const targetSide = side ?? this.activeMicSide ?? 'right';
        this.clearActiveMic();
        await this.enqueueTx(() => this.writeArm(targetSide, buildMicControlPacket(false)));
    }
    /**
     * Low-level escape hatch to write a raw packet to `'left'`, `'right'`, or `'both'` arms.
     *
     * WARNING — Avoid destructive / recovery-hazardous firmware opcodes unless performing hardware recovery:
     * - `0x4A` with bit 0 set: switches the lens into DFU bootloader mode.
     * - `0x26` sub `0x01`: triggers factory user-data reset.
     * - `0x05` / `0x26` sub `0x03`, `0x06`: factory debug & production calibration commands.
     */
    async sendRawCommand(packet, options = {}) {
        const target = options.target ?? 'both';
        if (target !== 'both') {
            assertArmSide(target);
            await this.enqueueTx(() => this.writeArm(target, packet));
            return;
        }
        await this.enqueueTx(() => this.sendBothArms(packet, Boolean(options.waitForLeftAck)));
    }
    // --- Low-Level Transport & Keepalive ---
    enqueueTx(task) {
        const run = this.txQueue.then(task, task);
        this.txQueue = run.then(() => undefined, () => undefined);
        return run;
    }
    async sendTextPage(text, mode, currentPage, totalPages, concurrent = false) {
        const packets = buildTextPackets({
            text,
            seq: (this.textSeq = (this.textSeq + 1) & 0xff),
            mode,
            currentPage,
            totalPages,
        });
        await this.enqueueTx(async () => {
            for (const packet of packets) {
                if (concurrent) {
                    await this.sendBothArmsConcurrent(packet);
                }
                else {
                    await this.sendBothArms(packet, true);
                }
            }
        });
    }
    /**
     * Sends a packet to left and right arms concurrently so binocular updates hit
     * both lenses without an inter-eye ACK stall.
     */
    async sendBothArmsConcurrent(packet) {
        const writes = [];
        if (this.arms.left)
            writes.push(this.writeArm('left', packet));
        if (this.arms.right)
            writes.push(this.writeArm('right', packet));
        await Promise.all(writes);
    }
    /**
     * Sends a packet to left arm first, waits for ACK (with timeout fallback), then right arm.
     */
    async sendBothArms(packet, waitForLeftAck = false) {
        if (this.arms.left) {
            const ackPromise = waitForLeftAck ? this.waitForAck('left', packet[0] ?? 0, 150) : null;
            await this.writeArm('left', packet);
            if (ackPromise)
                await ackPromise;
        }
        if (this.arms.right) {
            await this.writeArm('right', packet);
        }
    }
    async writeArm(side, data) {
        const arm = this.arms[side];
        if (!arm?.device.gatt?.connected)
            return;
        await this.writeCharacteristic(arm.tx, data);
    }
    async writeCharacteristic(tx, data) {
        if (this.writeMode === 'withResponse') {
            await tx.writeValueWithResponse(data);
        }
        else {
            await tx.writeValueWithoutResponse(data);
        }
    }
    waitForAck(side, expectedOpcode, timeoutMs) {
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
    handleInbound(side, bytes) {
        this.emit('raw', { side, opcode: bytes[0] ?? 0, payload: bytes.slice() });
        const decoded = decodeInboundPacket(side, bytes);
        if (!decoded)
            return;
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
            case 'doubleTapAction':
                this.emit('doubleTapAction', { side: decoded.side });
                break;
            case 'quickNotePress':
                this.emit('quickNotePress', {
                    side: decoded.side,
                    seq: decoded.seq,
                    variant: decoded.variant,
                    records: decoded.records,
                });
                break;
            case 'headTilt':
                this.emit('headTilt', { side: decoded.side, direction: decoded.direction });
                break;
            case 'wearState':
                this.emit('wearState', { side: decoded.side, worn: decoded.worn });
                break;
            case 'caseState':
                this.emit('caseState', {
                    side: decoded.side,
                    docked: decoded.docked,
                    lidOpen: decoded.lidOpen,
                });
                break;
            case 'chargingState':
                this.emit('chargingState', { side: decoded.side, charging: decoded.charging });
                break;
            case 'caseChargingState':
                this.emit('caseChargingState', { side: decoded.side, charging: decoded.charging });
                break;
            case 'caseBattery':
                this.emit('caseBattery', { side: decoded.side, percent: decoded.percent });
                break;
            case 'battery':
                this.emit('battery', { side: decoded.side, percent: decoded.percent });
                if (decoded.deviceInfo) {
                    this.emit('deviceInfo', { side: decoded.side, ...decoded.deviceInfo });
                }
                break;
            case 'silentMode':
                this.emit('silentMode', { side: decoded.side, enabled: decoded.enabled });
                break;
            case 'brightness':
                this.emit('brightness', {
                    side: decoded.side,
                    level: decoded.level,
                    ...(decoded.auto !== undefined ? { auto: decoded.auto } : {}),
                });
                break;
            case 'displayPosition':
                this.emit('displayPosition', {
                    side: decoded.side,
                    height: decoded.height,
                    depth: decoded.depth,
                    raw: decoded.raw,
                });
                break;
            case 'systemStatus':
                this.emit('systemStatus', {
                    side: decoded.side,
                    idle: decoded.idle,
                    screenId: decoded.screenId,
                    raw: decoded.raw,
                });
                break;
            case 'serialNumber':
                this.emit('serialNumber', {
                    side: decoded.side,
                    kind: decoded.kind,
                    serial: decoded.serial,
                    raw: decoded.raw,
                });
                break;
            case 'hardwareSetting':
                this.emit('hardwareSetting', {
                    side: decoded.side,
                    sub: decoded.sub,
                    value: decoded.value,
                });
                break;
            case 'readback':
                this.emit('readback', {
                    side: decoded.side,
                    opcode: decoded.opcode,
                    payload: decoded.payload,
                });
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
    ensureHeartbeat() {
        if (this.heartbeatTimer)
            return;
        // G1 firmware drops idle links after ~32s; EvenDemoApp pulses 0x25 every 8s.
        this.heartbeatTimer = setInterval(() => {
            this.heartbeatSeq = (this.heartbeatSeq + 1) & 0xff;
            const packet = buildHeartbeatPacket(this.heartbeatSeq);
            void this.enqueueTx(() => this.sendBothArms(packet, false)).catch(() => { });
        }, 8_000);
    }
    stopHeartbeat() {
        if (!this.heartbeatTimer)
            return;
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
    }
}
