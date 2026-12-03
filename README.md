# even-g1-web

Minimal, zero-dependency Web Bluetooth TypeScript SDK for **Even Realities G1** smart glasses.

`even-g1-web` abstracts dual-arm Nordic UART Service (NUS) BLE discovery, left-first ACK sequencing, 25-second keepalive heartbeats, UTF-8-safe multi-packet framing, and TouchBar/sensor decoding into a clean, typed browser API.

---

## Features

- **Zero runtime dependencies** — Pure TypeScript compiled to native ES modules (`dist/`) with full `.d.ts` declarations.
- **Dual-arm orchestration** — Pairs left and right temples independently (as required by Web Bluetooth), tracks per-arm connection state, and sequences left-arm ACKed writes before right-arm writes.
- **Three display strategies** — Static notices (`0x71`), interactive paginated notes with automatic TouchBar paging (`0x51`), and teleprompter-style scrolling (`0x31`).
- **Typed hardware & gesture events** — Listen for single/double/triple temple taps, long-press start/end, head tilt up/down, wear-state detection, battery reports, and raw BLE payloads.
- **Hardened transport** — Serialized GATT write queue, opcode-verified ACK matching, UTF-8 boundary-preserving 180-byte packet chunking, and bounded pagination/wrapping helpers.

---

## Requirements & Browser Support

- **Browser:** Chromium-based desktop or Android browser supporting [Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API) (Chrome, Edge, Opera). Safari and Firefox do not currently ship Web Bluetooth.
- **Secure context:** Must be served over `https://` (or `http://localhost` during local development).
- **Silent reconnection (`reconnect()`):** Uses `navigator.bluetooth.getDevices()`, which requires persistent Web Bluetooth permissions (e.g., an installed PWA or Chrome's `chrome://flags/#enable-web-bluetooth-new-permissions-backend` flag).
- **Node.js (build only):** Node 18+ with TypeScript `^5.7.0` if compiling from source.

---

## Installation

### Option 1: Download from GitHub Releases

Download the latest packaged build from the [GitHub Releases](https://github.com/kylemontague/even-g1-web/releases/latest) page.

### Option 2: Build from Source

```bash
git clone https://github.com/kylemontague/even-g1-web.git
cd even-g1-web
npm install
npm run build
```

### Option 3: Drop-in TypeScript Source

Copy the `src/` directory directly into your TypeScript workspace and install `@types/web-bluetooth` as a dev dependency:

```bash
npm install --save-dev @types/web-bluetooth
```

---

## Quick Start

### 1. Scanning, Selecting & Connecting Both Arms

Calling `pairArm()` opens the browser's Web Bluetooth device picker filtered to nearby `Even G1` devices so the user can select an arm (pairing if needed) and connect its GATT service. Because Web Bluetooth requires a separate user gesture per device prompt, wire separate buttons for the left and right arms, and optionally call `reconnect()` on load:

```ts
import { EvenG1Client } from 'even-g1-web';

const g1 = new EvenG1Client();

// Track dual-arm connection state ('disconnected' | 'partial' | 'connected')
g1.on('connectionChange', ({ left, right, status }) => {
  console.log(`G1 status: ${status} (L:${left}, R:${right})`);
});

// Scan for nearby Even G1 glasses, let the user select an arm in the browser
// picker (pairing if needed), and connect its GATT service.
// Web Bluetooth requires a separate user click for each arm.
async function scanAndConnect(expectedSide: 'left' | 'right') {
  try {
    const connectedSide = await g1.pairArm(expectedSide);
    console.log(`Connected ${connectedSide} arm`);
  } catch (err) {
    console.error(`Failed to connect ${expectedSide} arm:`, err);
  }
}

document.getElementById('pair-left')?.addEventListener('click', () => {
  void scanAndConnect('left');
});

document.getElementById('pair-right')?.addEventListener('click', () => {
  void scanAndConnect('right');
});

// Optional: silently reconnect previously permitted arms on page load
await g1.reconnect();

// Disconnect both arms and stop the keepalive heartbeat
// g1.disconnect();
```

### 2. Displaying Content

```ts
// Static notice (single screen, truncated to 1 page)
await g1.showStaticText('Meeting starts in 5 minutes.');

// Multi-page notes with automatic left/right TouchBar paging
const pager = await g1.showPaginatedText(longArticleText, {
  bindTouchNavigation: true,
});

// Programmatic paging & cleanup
await pager.next();
await pager.prev();
await pager.goTo(0);
pager.destroy(); // Unbinds tap listeners without clearing the glasses display

// Teleprompter-style 1-line sliding window scrolling
const scroller = await g1.showScrollingText(speechScript, {
  lineIntervalMs: 1800,
  loop: false,
});

scroller.pause();
scroller.resume();
await scroller.stop(true); // Stops timer and clears the screen
```

### 3. Listening to Glasses Inputs & Hardware Controls

```ts
g1.on('tap', ({ side, count }) => {
  if (count === 2) void g1.clearScreen();
  console.log(`${side} temple tapped ${count}x`);
});

g1.on('longPressStart', ({ side }) => console.log(`Hold started on ${side}`));
g1.on('longPressEnd', ({ side }) => console.log(`Hold ended on ${side}`));
g1.on('headTilt', ({ direction }) => console.log(`Head tilted ${direction}`));
g1.on('wearState', ({ worn }) => console.log(worn ? 'Glasses put on' : 'Removed'));
g1.on('battery', ({ side, percent }) => console.log(`${side} battery: ${percent}%`));

// Device commands
await g1.setBrightness(24, false); // Manual level 0..42 (or auto = true)
await g1.setSilentMode(true);
await g1.requestBattery('right');
await g1.clearScreen();
g1.disconnect();
```

If a host Bluetooth stack rejects unacknowledged writes, pass `writeMode: 'withResponse'` to the constructor:

```ts
const g1 = new EvenG1Client({ writeMode: 'withResponse' });
```

You can also import protocol helpers and UUIDs directly via the `./protocol` subpath export:

```ts
import { wrapLines, paginateLines, NUS_SERVICE_UUID, OPCODE } from 'even-g1-web/protocol';
```

---

## API Reference

### `EvenG1Client`

| Method / Property | Signature | Description |
| :--- | :--- | :--- |
| `constructor` | `new EvenG1Client(options?: EvenG1ClientOptions)` | Creates a client. Supports `writeMode?: 'withoutResponse' \| 'withResponse'` (default `'withoutResponse'`). |
| `connectionState` | `get connectionState(): ConnectionState` | Current `{ left, right, status }` (`'disconnected' \| 'partial' \| 'connected'`). |
| `on` | `on<K>(event: K, listener): () => void` | Subscribe to an event in `G1EventMap`. Returns an unsubscribe function. |
| `off` | `off<K>(event: K, listener): void` | Unsubscribe a previously registered listener. |
| `pairArm` | `pairArm(expectedSide: ArmSide): Promise<ArmSide>` | Opens the Web Bluetooth device picker (must run in a user gesture). Detects `_L_` / `_R_` from advertisement name, falling back to `expectedSide`. |
| `reconnect` | `reconnect(): Promise<ConnectionState>` | Silently reconnects previously permitted G1 arms via `navigator.bluetooth.getDevices()`. |
| `disconnect` | `disconnect(): void` | Cleans up any active pager/scroller, stops the keepalive heartbeat, removes GATT listeners, and disconnects both arms. |
| `showStaticText` | `showStaticText(text: string, options?: StaticTextOptions): Promise<void>` | Stops any prior active pager/scroller, word-wraps `text`, and displays page 1. Defaults: `mode: 'static'`, `charsPerLine: 40`, `linesPerPage: 5`. |
| `showPaginatedText` | `showPaginatedText(text: string, options?: PaginatedTextOptions): Promise<PageController>` | Stops any prior active pager/scroller, splits text into pages, displays page 1, and optionally binds left/right single taps to prev/next page. |
| `showScrollingText` | `showScrollingText(text: string, options?: ScrollingTextOptions): Promise<ScrollController>` | Stops any prior active pager/scroller and streams a sliding 5-line teleprompter window at `lineIntervalMs` (default `1400ms`, min `100ms`). |
| `clearScreen` | `clearScreen(): Promise<void>` | Cleans up any active pager/scroller and sends the `0x18` clear/exit command to both connected arms. |
| `setBrightness` | `setBrightness(level: number, auto?: boolean): Promise<void>` | Sets display brightness (`0`–`42`) or enables auto-brightness on the right arm. |
| `setSilentMode` | `setSilentMode(enabled: boolean): Promise<void>` | Toggles silent mode (`0x03`) on both connected arms. |
| `requestBattery` | `requestBattery(side?: ArmSide): Promise<void>` | Queries battery percentage (`0x2C`, default `'right'`). Result arrives via `'battery'` event. |

### Display Modes (`TextDisplayMode`)

| Mode | Screen Byte | Behavior |
| :--- | :--- | :--- |
| `'static'` | `0x71` | Standard clean text screen. Firmware suppresses single-tap forwarding (`0xF5 0x01`). |
| `'interactive'` | `0x51` | Keeps text rendered while forwarding single taps to the web app (default for `showPaginatedText`). |
| `'streaming'` | `0x31` | Live/updating text mode used for teleprompter scrolling and incremental updates. |

### Events (`G1EventMap`)

| Event | Payload | Notes |
| :--- | :--- | :--- |
| `connectionChange` | `{ left: boolean; right: boolean; status: ConnectionStatus }` | Emitted on arm attach, disconnect, or `client.disconnect()`. |
| `tap` | `{ side: ArmSide; count: 1 \| 2 \| 3 }` | Temple touch bar taps. Single taps (`count: 1`) require `'interactive'` (`0x51`) or `'streaming'` (`0x31`) mode. |
| `longPressStart` | `{ side: ArmSide }` | TouchBar press-and-hold started (`0xF5 0x17`). |
| `longPressEnd` | `{ side: ArmSide }` | TouchBar press-and-hold released (`0xF5 0x18`). |
| `headTilt` | `{ side: ArmSide; direction: 'up' \| 'down' }` | Head-up (`0x02`) or head-down (`0x03`) dashboard gesture. |
| `wearState` | `{ side: ArmSide; worn: boolean }` | Glasses put on (`0x06`) or taken off (`0x07`). |
| `battery` | `{ side: ArmSide; percent: number }` | Battery percentage (`0`–`100`) returned after `requestBattery()`. |
| `raw` | `{ side: ArmSide; opcode: number; payload: Uint8Array }` | Escape hatch receiving a defensive copy of every inbound NUS notification. |

---

## Protocol & Hardware Notes

- **BLE Service & Characteristics (Nordic UART Service):**
  - Service: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
  - TX (write to glasses): `6e400002-b5a3-f393-e0a9-e50e24dcca9e`
  - RX (notify from glasses): `6e400003-b5a3-f393-e0a9-e50e24dcca9e`
- **Dual-arm ordering & keepalive:** Text packets (`0x4E`, max 180 UTF-8 bytes per chunk, max 255 chunks per page) are written to the left arm first, waiting up to 150 ms for a matching `0x4E` ACK (`0xC9`/`0xCA`) before writing to the right arm. A `0x25` heartbeat is sent every 25 seconds because G1 firmware drops idle links after ~32 seconds.
- **Write mode option:** `EvenG1Client` defaults to `writeMode: 'withoutResponse'`. Pass `new EvenG1Client({ writeMode: 'withResponse' })` if a host Bluetooth stack rejects unacknowledged writes.
- **Automatic display session cleanup:** Calling `showStaticText()`, `showPaginatedText()`, `showScrollingText()`, `clearScreen()`, or `disconnect()` automatically tears down any previously active pager tap binding or teleprompter interval.

---

## Security Considerations

- **HTTPS required:** Web Bluetooth is restricted to secure contexts (`https://` or `localhost`), protecting application code from active network tampering.
- **BLE peripheral trust:** The Even G1 NUS protocol does not include application-layer cryptographic authentication. Pairing relies on the browser's Web Bluetooth device picker and OS BLE bonding; `requestDevice` filters by `namePrefix: 'Even G1'`, so users should confirm they select their own glasses in crowded environments.
- **Display confidentiality:** Avoid sending secrets, one-time codes, or sensitive personal data to the glasses display if bystanders or shared hardware could observe them.
- **Input & transport hardening:** The SDK validates `ArmSide`, brightness finiteness, page/packet bounds (max 255 chunks/page), UTF-8 multi-byte boundaries, and battery ranges (`0`–`100`), serializes concurrent GATT writes, isolates listener exceptions, and clones `raw` notification buffers.

---

## Development & GitHub Pages

```bash
npm install
npm run typecheck   # Type-check without emitting
npm run build       # Compile ES modules + declarations to dist/ and browser bundle to demo/sdk/
npm test            # Run zero-dependency node:test unit & mocked BLE suite
```

[`index.html`](index.html) provides both a documentation landing page for **GitHub Pages** (`https://kylemontague.github.io/even-g1-web/`, via Settings → Pages → Deploy from branch) and a **Live Web Bluetooth SDK Playground** powered by `demo/sdk/` (automatically updated by `npm run build`). Visitors on GitHub Pages—or locally via `npx serve .` / `python3 -m http.server` on `http://localhost`—can scan and pair their Even G1 arms, test `static`, `interactive`, `paginated`, and `scrolling` modes, adjust brightness/silent mode, and inspect real-time hardware events before integrating the SDK.

## License

Released under the [MIT License](LICENSE).
