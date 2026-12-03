import { NUS_RX_CHAR_UUID, NUS_SERVICE_UUID, NUS_TX_CHAR_UUID, buildBatteryQueryPacket, buildBrightnessPacket, buildClearPacket, buildHeartbeatPacket, buildSilentModePacket, buildTextPackets, decodeInboundPacket, detectSideFromName, paginateLines, wrapLines, } from './protocol.js';
function assertArmSide(side) {
    if (side !== 'left' && side !== 'right') {
        throw new RangeError(`Invalid arm side: ${String(side)}. Expected 'left' or 'right'.`);
    }
}
export class EvenG1Client {
    writeMode;
    arms = {};
    listeners = new Map();
    ackWaiters = {};
    txQueue = Promise.resolve();
    activeDisplayCleanup = null;
    heartbeatTimer = null;
    textSeq = 0;
    heartbeatSeq = 0;
    constructor(options = {}) {
        const mode = options.writeMode ?? 'withoutResponse';
        if (mode !== 'withoutResponse' && mode !== 'withResponse') {
            throw new RangeError(`Invalid writeMode: ${String(mode)}. Expected 'withoutResponse' or 'withResponse'.`);
        }
        this.writeMode = mode;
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
     */
    async pairArm(expectedSide) {
        assertArmSide(expectedSide);
        if (typeof navigator === 'undefined' || !navigator.bluetooth) {
            throw new Error('Web Bluetooth is not supported in this browser.');
        }
        const device = await navigator.bluetooth.requestDevice({
            filters: [
                { namePrefix: 'Even G1', services: [NUS_SERVICE_UUID] },
                { namePrefix: 'Even G1' },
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
    async reconnect() {
        if (typeof navigator === 'undefined' || !navigator.bluetooth?.getDevices) {
            return this.connectionState;
        }
        const permitted = await navigator.bluetooth.getDevices();
        const g1Devices = permitted.filter((d) => d.name?.startsWith('Even G1'));
        for (const device of g1Devices) {
            const side = detectSideFromName(device.name);
            if (!side || this.arms[side]?.device.gatt?.connected)
                continue;
            try {
                await this.attachDevice(side, device);
            }
            catch {
                // Device may be out of range or asleep in its case; skip silently.
            }
        }
        return this.connectionState;
    }
    disconnect() {
        this.clearActiveDisplay();
        this.stopHeartbeat();
        for (const side of ['left', 'right']) {
            this.detachArm(side, true);
        }
        this.emit('connectionChange', this.connectionState);
    }
    async attachDevice(side, device) {
        if (!device.gatt) {
            throw new Error('Bluetooth device does not expose a GATT server.');
        }
        if (this.arms[side]) {
            this.detachArm(side, false);
        }
        const server = await device.gatt.connect();
        const service = await server.getPrimaryService(NUS_SERVICE_UUID);
        const tx = await service.getCharacteristic(NUS_TX_CHAR_UUID);
        const rx = await service.getCharacteristic(NUS_RX_CHAR_UUID);
        const onNotify = (event) => {
            const value = event.target.value;
            if (!value)
                return;
            const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
            this.handleInbound(side, bytes);
        };
        const onDisconnect = () => {
            this.detachArm(side, false);
            if (this.connectionState.status === 'disconnected') {
                this.stopHeartbeat();
            }
            this.emit('connectionChange', this.connectionState);
        };
        rx.addEventListener('characteristicvaluechanged', onNotify);
        device.addEventListener('gattserverdisconnected', onDisconnect);
        try {
            await rx.startNotifications();
        }
        catch (err) {
            rx.removeEventListener('characteristicvaluechanged', onNotify);
            device.removeEventListener('gattserverdisconnected', onDisconnect);
            if (device.gatt.connected) {
                device.gatt.disconnect();
            }
            throw err;
        }
        this.arms[side] = { device, tx, rx, onNotify, onDisconnect };
        this.ensureHeartbeat();
        this.emit('connectionChange', this.connectionState);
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
        const { charsPerLine = 40, linesPerPage = 5, lineIntervalMs = 1400, loop = false, } = options;
        const safeLinesPerPage = Number.isFinite(linesPerPage) && linesPerPage >= 1 ? Math.floor(linesPerPage) : 5;
        const safeIntervalMs = Number.isFinite(lineIntervalMs)
            ? Math.max(100, Math.floor(lineIntervalMs))
            : 1400;
        const lines = wrapLines(text, charsPerLine);
        const maxOffset = Math.max(0, lines.length - safeLinesPerPage);
        let offset = 0;
        let paused = false;
        let stopped = false;
        let inFlight = false;
        let timer = null;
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
            const slice = lines.slice(offset, offset + safeLinesPerPage).join('\n');
            await this.sendTextPage(slice, 'streaming', 1, 1);
        };
        await renderWindow();
        if (maxOffset > 0) {
            this.activeDisplayCleanup = stopTimer;
            timer = setInterval(() => {
                if (paused || stopped || inFlight)
                    return;
                if (offset < maxOffset) {
                    offset += 1;
                }
                else if (loop) {
                    offset = 0;
                }
                else {
                    stopTimer();
                    return;
                }
                inFlight = true;
                void renderWindow()
                    .catch(() => { })
                    .finally(() => {
                    inFlight = false;
                });
            }, safeIntervalMs);
        }
        return {
            get isPaused() { return paused; },
            pause: () => { paused = true; },
            resume: () => { paused = false; },
            stop: async (clear = false) => {
                stopTimer();
                if (clear)
                    await this.clearScreen();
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
    /** Requests battery percentage; results arrive via the 'battery' event. */
    async requestBattery(side = 'right') {
        assertArmSide(side);
        await this.enqueueTx(() => this.writeArm(side, buildBatteryQueryPacket()));
    }
    // --- Low-Level Transport & Keepalive ---
    enqueueTx(task) {
        const run = this.txQueue.then(task, task);
        this.txQueue = run.then(() => undefined, () => undefined);
        return run;
    }
    async sendTextPage(text, mode, currentPage, totalPages) {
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
        if (this.writeMode === 'withResponse') {
            await arm.tx.writeValueWithResponse(data);
        }
        else {
            await arm.tx.writeValueWithoutResponse(data);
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
            case 'headTilt':
                this.emit('headTilt', { side: decoded.side, direction: decoded.direction });
                break;
            case 'wearState':
                this.emit('wearState', { side: decoded.side, worn: decoded.worn });
                break;
            case 'battery':
                this.emit('battery', { side: decoded.side, percent: decoded.percent });
                break;
        }
    }
    ensureHeartbeat() {
        if (this.heartbeatTimer)
            return;
        // G1 disconnects after ~32s without a 0x25 heartbeat; pulse every 25s.
        this.heartbeatTimer = setInterval(() => {
            this.heartbeatSeq = (this.heartbeatSeq + 1) & 0xff;
            const packet = buildHeartbeatPacket(this.heartbeatSeq);
            void this.enqueueTx(() => this.sendBothArms(packet, false)).catch(() => { });
        }, 25_000);
    }
    stopHeartbeat() {
        if (!this.heartbeatTimer)
            return;
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
    }
}
