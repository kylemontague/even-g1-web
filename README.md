# even-g1-web

Minimal, zero-dependency Web Bluetooth TypeScript SDK for **Even Realities G1** smart glasses.

`even-g1-web` abstracts dual-arm Nordic UART Service (NUS) BLE discovery, left-first ACK sequencing, 8-second keepalive heartbeats, UTF-8-safe multi-packet framing, 576×136 1-bit BMP image encoding, microphone LC3 audio streaming, and TouchBar/sensor decoding into a clean, typed browser API.

---

## Features

- **Zero runtime dependencies** — Pure TypeScript compiled to native ES modules (`dist/`) with full `.d.ts` declarations.
- **Dual-arm orchestration** — Pairs left and right temples independently (as required by Web Bluetooth), tracks per-arm connection state, and sequences left-arm ACKed writes before right-arm writes.
- **Rich display strategies** — Static notices (`0x71`), interactive paginated notes with automatic TouchBar paging (`0x51`), teleprompter scrolling (`0x31`), 576×136 1-bit monochrome BMP images/diagrams (`0x15` / `0x20` / `0x16`), native notifications (`0x4B`), persistent Quick Notes (`0x1E`), and turn-by-turn navigation (`0x0A`).
- **Display geometry & device settings** — Configure virtual display height (`0..8`) & depth (`1..9`) (`0x26 0x08`), dashboard visibility & time/weather sync (`0x26 0x07` / `0x06`), head-up angle (`0x0B`), head-up mode (`0x08`), double-tap action (`0x26 0x06`), and wear detection (`0x27`).
- **Microphone LC3 stream observer & hardware events** — Subscribe observers to continuous inbound `0xF1` LC3 audio frames via `startMicrophone()`, plus single/double/triple temple taps, long-press start/end, head tilt up/down, wear-state detection, battery reports, and raw BLE payloads.
- **Hardened transport** — Serialized GATT write queue, opcode-verified ACK matching, UTF-8 boundary-preserving packet chunking, and bounded pagination/wrapping helpers.

---

## Requirements & Browser Support

- **Browser:** Chromium-based desktop or Android browser supporting [Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API) (Chrome, Edge, Opera). Safari and Firefox do not currently ship Web Bluetooth.
- **Recommended Chrome Flags (for reliable pairing & Silent Reconnect):** On desktop Chrome, open these flags and enable both (then relaunch Chrome):
  - `chrome://flags/#enable-experimental-web-platform-features` — enables `navigator.bluetooth.getDevices()` and `watchAdvertisements()`
  - `chrome://flags/#enable-web-bluetooth-new-permissions-backend` — persists BLE device permissions across page reloads (also supported when installed as a PWA)
- **Secure context:** Must be served over `https://` (or `http://localhost` during local development).
- **Silent reconnection (`reconnect()`):** Uses `navigator.bluetooth.getDevices()`, which requires persistent Web Bluetooth permissions (e.g., an installed PWA or Chrome's `chrome://flags/#enable-web-bluetooth-new-permissions-backend` + `chrome://flags/#enable-experimental-web-platform-features` flags).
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

Calling `pairArm()` opens the browser's Web Bluetooth device picker filtered to nearby `Even G1` / `G1_` devices so the user can select an arm (pairing if needed) and connect its GATT service. Because Web Bluetooth requires a separate user gesture per device prompt, wire separate buttons for the left and right arms, and optionally call `reconnect()` on load.

> **First-Time Hardware Pairing Mode & Chrome Flags:**
> - **Desktop Chrome recommended:** Enable `chrome://flags/#enable-experimental-web-platform-features` and `chrome://flags/#enable-web-bluetooth-new-permissions-backend` (or install the playground as a PWA) for reliable GATT pairing and persistent Silent Reconnect.
> - **G1 pairing sequence:**
> 1. Disconnect or turn off Bluetooth on any phone running the Even app so it isn't holding the BLE link.
> 2. Fold the glasses (**left temple first**), place them in the charging case, plug the case into USB-C power, and wait **5 seconds**.
> 3. **Open the case lid** (keep the glasses inside the open case) so both arms enter BLE pairing mode.
> 4. Pair the **Left** arm (`Even G1_..._L_...`), then the **Right** arm (`Even G1_..._R_...`).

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

// Teleprompter-style 1-line sliding window scrolling, with a fixed header line
// (the header consumes one of the display lines; the text scrolls beneath it)
const scroller = await g1.showScrollingText(speechScript, {
  lineIntervalMs: 1800,
  loop: false,
  headerLine: createCountdownHeader({ totalMs: 10 * 60_000 }),
});

scroller.pause();
scroller.resume();
await scroller.stop(true); // Stops timer and clears the screen
```

`headerLine` accepts a static string or a function re-evaluated on every tick. `createCountdownHeader({ target | totalMs, secondsBelowMs?, finishedText? })` renders a countdown that shows whole minutes (`10min`, `9min`, ...) re-rendered once per minute, then switches to minute:seconds (`2:59`, `2:58`, ...) re-rendered every second below `secondsBelowMs` (default 3 minutes). The scroller honours the header's `tickMs` cadence automatically and keeps ticking even when the body has no lines left to scroll, so the countdown stays live.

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

### 4. Images, Notifications, Navigation, Geometry & Microphone Streaming

```ts
// Render an image, SVG, <canvas>, RGBA buffer, or raw 576x136 1-bit BMP
await g1.showBitmap(canvasElement, {
  dither: 'floyd-steinberg',
  onProgress: ({ side, percent }) => console.log(`${side}: ${percent}%`),
});

// Notifications (0x4B), Quick Notes (0x1E), & Display Geometry (0x26 0x08)
await g1.sendNotification({ title: 'Standup', message: 'Room 4B in 5m' });
await g1.setQuickNote(1, 'Gate', 'Terminal 2 B14');
await g1.setDisplayPosition(5, 3); // height 0..8, depth 1..9

// Turn-by-turn navigation card (0x0A)
const nav = await g1.startNavigation({
  direction: 'right',
  turnDistance: '120m',
  roadName: 'Market Street',
  timeRemaining: '14 min',
});
await nav.arrive('Arrived');

// Microphone LC3 stream observer API (0x0E control + 0xF1 audio frames)
const mic = await g1.startMicrophone({
  onData: ({ seq, data }) => decoder.feed(data, seq),
  onStateChange: (active) => console.log('Mic streaming:', active),
});
const unsubExtra = mic.subscribe(({ data }) => console.log('Bytes:', data.length));
unsubExtra();
await mic.stop();

// Decoded PCM from the mic stream (vendored liblc3 WASM, no dependencies)
import { Lc3StreamDecoder } from 'even-g1-web/lc3';

// Note: if the glasses sit idle on the dashboard, clear and open a 0x4E
// text screen first so firmware wakes the mic gain path instead of silence.
await g1.clearScreen();
await g1.showStaticText('Listening...', { mode: 'streaming' });

const pcmStream = new Lc3StreamDecoder(g1, {
  mode: 'assist', // optional: 'raw' (default) | 'assist' (conceal + auto-restart on desync)
  // Built-in defaults match the verified G1 stream:
  // sampleRateHz: 16000, frameDurationUs: 10000, frameBytes: 20, notificationBytes: 200, chunkMs: 100
});
const pcm = await pcmStream.start({
  onPcm: ({ data, startMs, endMs }) => feedToTranscriber(data), // Real-time Float32Array @ 16 kHz mono
  onLoss: ({ missingNotifications, concealedFrames }) => console.warn('BLE loss', missingNotifications),
});
// pcm.frameCount / pcm.concealedFrames / pcm.lostNotifications / pcm.degraded
await pcm.stop();
await g1.clearScreen();
```

The decoder byte-queues the raw `0xF1` payloads and only ever slices at LC3 frame boundaries (each 200-byte `0xF1` BLE notification carries 10 consecutive 20-byte LC3 frames = 100 ms of audio, and any mismatched chunk size is also supported without boundary clicks). Lost notifications are concealed with liblc3 packet-loss concealment and, when the notification size is fixed, frame alignment is preserved or restored arithmetically. If the notification size is unknown (`notificationBytes: null`), a loss marks the stream `degraded` until the mic restarts.

#### Error-handling modes

The `mode` option selects what happens when frame alignment is lost and cannot be restored:

- `'raw'` (default) keeps decoding through the desync and flags it (`degraded: true`, `onLoss` with `reason: 'desync'`). Consumers decide what to do with the unreliable audio.
- `'assist'` treats the audio as the product (e.g. speech-to-text): the decoder stops feeding misaligned data to the codec and emits PLC concealment instead, so output decays to silence rather than noise. It then restarts the microphone stream — a fresh capture is the only guaranteed re-alignment — with `restartCooldownMs` (default 2000) and `maxRestarts` (default 3) guarding against restart loops; beyond the cap it stays concealed until `stop()`.

```ts
const pcm = await new Lc3StreamDecoder(g1, {
  notificationBytes: null, // chunk size unknown → desyncs are possible
  mode: 'assist',
}).start({
  onPcm: ({ data }) => feedToTranscriber(data),
  onLoss: ({ reason }) => console.warn('loss:', reason), // 'lost' | 'desync'
});
// pcm.misaligned / pcm.restarts join the existing stream state
```

All codec parameters are configuration, not constants: the defaults reflect the verified Even G1 stream (`16 kHz` mono, `10 ms` / `160` samples, `20` bytes/frame = 16 kbps, `200`-byte `0xF1` notifications = `10` frames / `100 ms` per packet). `Lc3Decoder` / `Lc3Encoder` expose the raw stateful codec for custom pipelines.

#### Recipe: Live Speech-to-Text Transcription (Web Speech API)

In Chromium 135+ / 139+, pipe decoded `onPcm` `Float32Array` chunks into a `MediaStreamAudioDestinationNode` and pass its live audio track directly to `SpeechRecognition.start(audioTrack)` (preferring `processLocally = true` when an on-device language pack is installed) for real-time dictation straight from the glasses microphone:

```ts
import { Lc3StreamDecoder } from 'even-g1-web/lc3';

const ctx = new AudioContext({ sampleRate: 16000 });
await ctx.resume();
const dest = ctx.createMediaStreamDestination();
const keepalive = ctx.createConstantSource();
keepalive.offset.value = 0;
keepalive.connect(dest);
keepalive.start();

const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
const rec = new SpeechRec();
rec.continuous = true;
rec.interimResults = true;
rec.lang = 'en-US';
if ((await SpeechRec.available?.({ langs: ['en-US'], processLocally: true })) === 'available') {
  rec.processLocally = true;
}

rec.onresult = (e) => console.log(Array.from(e.results).map((r) => r[0].transcript).join(' '));

await g1.clearScreen();
await g1.showStaticText('Listening...', { mode: 'streaming' });

let nextTime = 0;
const pcm = await new Lc3StreamDecoder(g1, { mode: 'assist' }).start({
  onPcm: ({ data }) => {
    const buf = ctx.createBuffer(1, data.length, 16000);
    buf.copyToChannel(data, 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(dest);
    const now = ctx.currentTime;
    if (nextTime < now + 0.02) nextTime = now + 0.1;
    src.start(nextTime);
    nextTime += buf.duration;
  },
});
rec.start(dest.stream.getAudioTracks()[0]);
```

#### Recipe: Live Captions (`0x52`)

Use native live-streaming text (`0x52` / `0x53`) for fast incremental captions without sending full-page static frames on every word:

```ts
const live = await g1.startLiveText('Listening...');
await live.append('Hello from Even G1!');
await live.stop(true);
```

#### Recipe: Voice-Following Speaker Teleprompter

Combine `showScrollingText(..., { autoAdvance: false })` with `Lc3StreamDecoder`, Web Speech `SpeechRecognition`, and `matchTeleprompterProgress()` so the teleprompter automatically tracks your spoken progress and jumps to the active line:

```ts
import { matchTeleprompterProgress } from 'even-g1-web/protocol';

const scroller = await g1.showScrollingText(scriptText, {
  autoAdvance: false,
  onLineChange: ({ lineIndex, totalLines }) => {
    console.log(`Progress: ${lineIndex + 1}/${totalLines}`);
  },
});

rec.onresult = (e) => {
  const spoken = Array.from(e.results).map((r) => r[0].transcript).join(' ');
  const nextLine = matchTeleprompterProgress(spoken, scroller.lines, scroller.currentLineIndex);
  if (nextLine > scroller.currentLineIndex) {
    void scroller.jumpToLine(nextLine);
  }
};
```

#### Recipe: Native Firmware Teleprompter (`0x09` / `0x25 sub 0x04`)

Use the firmware's native 2-column teleprompter UI (`startTeleprompter()`) for a left-column clock + mode/mic icon, 5-line text column, and right vertical progress bar:

```ts
const tp = await g1.startTeleprompter(scriptWindow, {
  mode: 'ai',                 // Left column: wall clock + mic wave + elapsed H:MM:SS
  talkDurationMs: 3 * 60_000, // Far-right vertical progress bar fills 0% -> 100% over 3 min
  onProgress: ({ progressPercent }) => console.log(`${progressPercent}%`),
});

await tp.updateText(nextLines, { highlight: true }); // Preserves current talk progress %
await tp.stop(true);
```

#### Recipe: Crisp 1-Bit Vector HUD (No Dithering)

For high-contrast geometric overlays, instrumentation, or schematic wireframes drawn onto a 576×136 `<canvas>`, set `dither: 'none'` and `padding: 0, offsetY: 0` (when your artwork already respects bezel margins) to keep every 1-pixel vector stroke sharp:

```ts
await g1.showBitmap(vectorCanvas, { dither: 'none', threshold: 128, padding: 0, offsetY: 0 });
```

#### Recipe: E-ink Style Bitmap Animation (experimental)

At ~0.5–2 fps, streaming a sequence of full-frame bitmaps gives slow, e-ink style motion — chord charts, metronome cues, timed hints. `startBitmapAnimation()` pre-encodes every frame up front so frame changes cost only the BLE transfer (~0.5 s concurrent / ~1 s sequential), then holds each frame for its duration:

```ts
const frames = [chordA, chordC, chordG].map((canvas, i) => ({
  image: canvas,            // 576x136 <canvas>, image, or raw BMP
  label: ['A', 'C', 'G'][i],
  durationMs: 4_000,        // optional per-frame hold time
}));

const anim = await g1.startBitmapAnimation(frames, {
  frameDurationMs: 1_000,   // default hold time (min 50)
  loop: true,
  concurrent: true,         // opt-in parallel streaming to both arms
  onFrame: ({ index, total, label }) => console.log(`${index + 1}/${total}: ${label}`),
});

anim.pause();               // freezes the hold timer (in-flight frame completes)
anim.resume();
await anim.next();          // manual stepping (also prev(), goTo(index))
await anim.setFrames(newFrames); // live sequence swap (e.g. MIDI/song sync)
await anim.stop(true);      // optionally clear the display
```

Any other display session, mode switch, or `disconnect()` cancels the animation. Try the Playground's **Animation (experimental)** tab for a guitar-chord sequence demo with transport controls and frame-rate tuning.

#### Recipe: Hold-to-Talk Assistant (`0xF5 0x17`/`0x18`)

When disconnected from the Even phone app, the left temple long-press forwards `longPressStart` / `longPressEnd` directly to the connected browser (`setLongPressEnabled(true)` via `0x26 sub 0x07`). Pair it with `Lc3StreamDecoder` and `startLiveText()` for push-to-talk voice capture:

```ts
await g1.setLongPressEnabled(true);
let session = null;
g1.on('longPressStart', async () => {
  await g1.clearScreen();
  await g1.showStaticText('Listening...', { mode: 'streaming' });
  session = await new Lc3StreamDecoder(g1, { mode: 'assist' }).start({ onPcm: feedAudio });
});
g1.on('longPressEnd', async () => {
  await session?.stop();
  session = null;
  await g1.clearScreen();
});
```

If a host Bluetooth stack rejects unacknowledged writes, pass `writeMode: 'withResponse'` to the constructor:

```ts
const g1 = new EvenG1Client({ writeMode: 'withResponse' });
```

You can also import protocol or BMP utilities directly via subpath exports:

```ts
import { wrapLines, paginateLines, NUS_SERVICE_UUID, OPCODE } from 'even-g1-web/protocol';
import { imageToG1Bmp, encodeMonochromeBmp, crc32 } from 'even-g1-web/bmp';
import { Lc3StreamDecoder, Lc3Decoder, Lc3Encoder } from 'even-g1-web/lc3';
```

---

## API Reference

### `EvenG1Client`

| Method / Property | Signature | Description |
| :--- | :--- | :--- |
| `constructor` | `new EvenG1Client(options?: EvenG1ClientOptions)` | Creates a client. Supports `writeMode` (`'withoutResponse'` default), `connectTimeoutMs` (`30000`), and `autoSyncTime` (`true` default — syncs local date/time via `0x06` on connect/reconnect). |
| `connectionState` | `get connectionState(): ConnectionState` | Current `{ left, right, status }` (`'disconnected' \| 'partial' \| 'connected'`). |
| `on` | `on<K>(event: K, listener): () => void` | Subscribe to an event in `G1EventMap`. Returns an unsubscribe function. |
| `off` | `off<K>(event: K, listener): void` | Unsubscribe a previously registered listener. |
| `pairArm` | `pairArm(expectedSide: ArmSide): Promise<ArmSide>` | Opens the Web Bluetooth device picker (must run in a user gesture). Detects `_L_` / `_R_` from advertisement name, falling back to `expectedSide`. |
| `reconnect` | `reconnect(): Promise<ConnectionState>` | Silently reconnects previously permitted G1 arms via `navigator.bluetooth.getDevices()`. |
| `disconnect` | `disconnect(): void` | Cleans up any active pager/scroller, stops the keepalive heartbeat, removes GATT listeners, and disconnects both arms. |
| `showStaticText` | `showStaticText(text: string, options?: StaticTextOptions): Promise<void>` | Stops any prior active pager/scroller, word-wraps `text`, and displays page 1. Defaults: `mode: 'static'`, `charsPerLine: 40`, `linesPerPage: 5`. |
| `showPaginatedText` | `showPaginatedText(text: string, options?: PaginatedTextOptions): Promise<PageController>` | Stops any prior active pager/scroller, splits text into pages, displays page 1, and optionally binds left/right single taps to prev/next page. |
| `showScrollingText` | `showScrollingText(text: string, options?: ScrollingTextOptions): Promise<ScrollController>` | Stops any prior active pager/scroller and streams a sliding 5-line teleprompter window concurrently to both arms (`0x31` open → `0x51` clean swap) with optional fixed `headerLine`, `autoAdvance`, and `jumpToLine()`. |
| `startTeleprompter` | `startTeleprompter(text: string, options?: NativeTeleprompterOptions): Promise<NativeTeleprompterController>` | Starts the firmware's native 2-column teleprompter (`0x09` / `0x25 sub 0x04`) with left clock + mode/mic icon + elapsed `H:MM:SS`, right progress bar, and optional `talkDurationMs` ambient time-remaining pacing (`0%` → `100%`). |
| `startLiveText` | `startLiveText(initialText?: string, options?: LiveTextOptions): Promise<LiveTextController>` | Starts a native incremental live-text stream (`0x18` clear → `0x50` right probe → `0x52` / `0x53`) returning `update()`, `append()`, and `stop(clear?)`. |
| `matchTeleprompterProgress` | `matchTeleprompterProgress(spokenText, lines, currentIndex, options?): number` | Pure fuzzy word-overlap helper (exported from root & `/protocol`) returning the forward line index to jump to. |
| `createCountdownHeader` | `createCountdownHeader(options?: CountdownHeaderOptions): CountdownHeaderFn` | Builds a `headerLine` countdown renderer (`'10min'` minute ticks, then `'2:55'`, `'2:50'`, ... stepped every `secondsStepSeconds` = `5`s below 3 minutes). |
| `showBitmap` | `showBitmap(source: BmpImageSource, options?: BmpSendOptions): Promise<void>` | Converts a canvas, image, RGBA buffer, or raw BMP to 576×136 1-bit monochrome BMP (default `padding: 12`, `offsetY: 12`; pass `0` for full-bleed) and streams `0x15` → `0x20` → `0x16` CRC32-XZ. Pass `concurrent: true` to stream to both arms in parallel (~2× faster); default is sequential until validated on hardware. |
| `startBitmapAnimation` | `startBitmapAnimation(frames: BitmapAnimationFrame[], options?: BitmapAnimationOptions): Promise<BitmapAnimationController>` | Experimental e-ink style animation: pre-encodes every frame's `0x15` packet set, then streams them in sequence, holding each for `frameDurationMs` (default `1000`, min `50`; per-frame override via `durationMs`). Supports `loop`, `autoplay`, opt-in `concurrent` streaming, `packetDelayMs`, `onFrame` callbacks (with `label`), and live control via the returned controller (`pause()`, `resume()`, `next()`, `prev()`, `goTo()`, `setFrames()`, `stop(clear?)`). Cancels automatically on mode switch or `disconnect()`. |
| `sendNotification` | `sendNotification(notification: G1Notification): Promise<void>` | Sends a native NCS notification (`0x4B`) chunked at 176 UTF-8 bytes. |
| `setNotificationWhitelist` | `setNotificationWhitelist(apps: AppWhitelistEntry[]): Promise<void>` | Updates allowed notification app entries (`0x04`). |
| `setNotificationAutoDisplay` | `setNotificationAutoDisplay(mode: number, staySeconds?: number): Promise<void>` | Configures notification banner auto-display mode and dwell duration (`0x4F`). |
| `setHardwareCountdown` | `setHardwareCountdown(seconds: number, enabled?: boolean): Promise<void>` | Sets native hardware countdown timer (`0x07`). Note: fw 1.6.6 renders garbled digits on-lens; prefer `createCountdownHeader()` for readable countdown digits. |
| `setQuickNote` | `setQuickNote(slot: 1 \| 2 \| 3 \| 4, title: string, text: string): Promise<void>` | Adds or updates a persistent dashboard Quick Note (`0x1E`). |
| `deleteQuickNote` | `deleteQuickNote(slot: 1 \| 2 \| 3 \| 4): Promise<void>` | Deletes a persistent Quick Note (`0x1E`). |
| `startNavigation` | `startNavigation(info: NavigationInfo, options?: NavigationStartOptions): Promise<NavigationController>` | Starts turn-by-turn navigation (`0x0A`) with optional blank map bootstrap & SYNC keepalive. |
| `setDashboardVisible` | `setDashboardVisible(visible: boolean, position?: number): Promise<void>` | Shows or hides the G1 dashboard at position `0..8` (`0x26 0x07`). |
| `syncDashboard` | `syncDashboard(options?: DashboardSyncOptions): Promise<void>` | Syncs local clock, timezone, weather icon, and temperature (`0x06 sub 0x01`). |
| `setDashboardSchedule` | `setDashboardSchedule(records: DashboardScheduleItem[], options?): Promise<void>` | Pushes schedule widget entries (`0x06 sub 0x03`). |
| `setDashboardStocks` | `setDashboardStocks(items: DashboardStockItem[], options?): Promise<void>` | Pushes stock ticker cards (`0x06 sub 0x04`). |
| `setDashboardLayout` | `setDashboardLayout(displayMode, area?): Promise<void>` | Updates dashboard dual/minimalist widget layout (`0x06 sub 0x06`). |
| `syncTime` | `syncTime(date?: Date, options?): Promise<void>` | Convenience wrapper calling `syncDashboard()` with the provided or current `Date`. |
| `setDisplayPosition` | `setDisplayPosition(height: number, depth: number, options?: DisplayPositionOptions): Promise<void>` | Sets virtual height (`0..8`) & depth (`1..9`) using two-step preview → commit (`0x26 0x08`). |
| `setHeadUpAngle` | `setHeadUpAngle(angle: number): Promise<void>` | Sets head-tilt wake angle (`0..60°`, `0x0B`). |
| `setHeadUpMode` | `setHeadUpMode(mode: HeadUpMode): Promise<void>` | Sets head-up tilt behavior (`'dashboard' \| 'none'`, `0x08`). |
| `setDoubleTapAction` | `setDoubleTapAction(action: DoubleTapAction): Promise<void>` | Sets persistent double-tap temple action (`0x26 0x06`). |
| `setLongPressEnabled` | `setLongPressEnabled(enabled: boolean): Promise<void>` | Enables/disables temple long-press gesture forwarding (`0x26 sub 0x07`). |
| `setHeadUpMicDisabled` | `setHeadUpMicDisabled(disabled: boolean): Promise<void>` | Toggles voice mic suppression during head-up (`0x26 sub 0x08`). |
| `setWearDetection` | `setWearDetection(enabled: boolean): Promise<void>` | Enables or disables wear detection (`0x27`). |
| `unpair` | `unpair(side?: ArmSide \| 'both'): Promise<void>` | Sends Bluetooth unpair command (`0x47`) to clear bonding on the arm(s). |
| `startMicrophone` | `startMicrophone(observer?, options?): Promise<MicStreamController>` | Opens mic (`0x0E`), subscribes observer(s) to continuous `0xF1` LC3 frames, and returns stream controls. |
| `stopMicrophone` | `stopMicrophone(side?: ArmSide): Promise<void>` | Stops microphone capture (`0x0E 0x00`) and clears active observers. |
| `Lc3StreamDecoder` | `new Lc3StreamDecoder(client, config?).start(observer?, options?): Promise<Lc3PcmStreamController>` | Decodes the mic LC3 stream to streaming float32/int16 PCM chunks via vendored liblc3 WASM, with frame-boundary reassembly, PLC loss concealment, arithmetic re-synchronisation, and `mode: 'raw' \| 'assist'` error handling. |
| `sendRawCommand` | `sendRawCommand(packet: Uint8Array, options?: RawCommandOptions): Promise<void>` | Serialized escape hatch to send custom packets to `'left'`, `'right'`, or `'both'`. See Do-Not-Send warning below before sending custom opcodes. |
| `clearScreen` | `clearScreen(): Promise<void>` | Cleans up any active pager/scroller and sends the `0x18` clear/exit command to both connected arms. |
| `setBrightness` | `setBrightness(level: number, auto?: boolean): Promise<void>` | Sets display brightness (`0`–`42`) or enables auto-brightness on the right arm. |
| `setSilentMode` | `setSilentMode(enabled: boolean): Promise<void>` | Toggles silent mode (`0x03`) on both connected arms (`0x0C` on, `0x0A` off). |
| `requestSilentMode` | `requestSilentMode(side?: ArmSide): Promise<void>` | Queries current Silent Mode state (`0x2B`); result arrives via `'silentMode'` event. |
| `requestBattery` | `requestBattery(side?: ArmSide): Promise<void>` | Queries battery percentage (`0x2C`, default `'right'`). Emits `'battery'` and full `'deviceInfo'` (when extended payload present). |
| `requestBrightness` | `requestBrightness(side?: ArmSide): Promise<void>` | Queries brightness & auto mode (`0x29`); emits `'brightness'`. |
| `requestDisplayPosition` | `requestDisplayPosition(side?: ArmSide): Promise<void>` | Queries display height & depth (`0x3B`); emits `'displayPosition'`. |
| `requestSystemStatus` | `requestSystemStatus(side?: ArmSide): Promise<void>` | Queries worn/docked/silent/lid status (`0x39`); emits `'systemStatus'`. |
| `requestSerialNumber` | `requestSerialNumber(kind?: 'glasses' \| 'device', side?: ArmSide): Promise<void>` | Queries hardware serial (`0x34` / `0x33`); emits `'serialNumber'`. |
| `requestDeviceInfo` | `requestDeviceInfo(side?: ArmSide, platform?): Promise<void>` | Queries firmware version, battery & device info (`0x2C`); emits `'deviceInfo'` & `'battery'`. |
| `requestHardwareSetting` | `requestHardwareSetting(sub: HardwareSettingSub, side?: ArmSide): Promise<void>` | Queries extended hardware setting (`0x3F`, subs `0x05..0x08`); emits `'hardwareSetting'`. |
| `requestReadback` | `requestReadback(opcode: number, side?: ArmSide): Promise<void>` | Sends any supported generic readback query (`0x23..0x3A`); emits `'readback'` and any decoded typed event. |
| `syncState` | `syncState(side?: ArmSide): Promise<void>` | Convenience batch dispatching `requestBrightness`, `requestDeviceInfo`, `requestSilentMode`, `requestDisplayPosition`, `requestSystemStatus`, and `requestHardwareSetting` queries. |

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
| `battery` | `{ side: ArmSide; percent: number }` | Battery percentage (`0`–`100`) returned after `requestBattery()` / `requestDeviceInfo()`. |
| `silentMode` | `{ side: ArmSide; enabled: boolean }` | Current Silent Mode status returned after `requestSilentMode()` (`0x2B`). |
| `brightness` | `{ side: ArmSide; level: number; auto?: boolean }` | Current brightness (`0..42`) & optional auto flag (`0x29` query or `0xF5 0x12` passive event). |
| `caseState` | `{ side: ArmSide; docked: boolean; lidOpen: boolean }` | Charging case dock/lid events (`0xF5 0x08` / `0xF5 0x0B`). |
| `caseBattery` | `{ side: ArmSide; percent: number }` | Charging case battery percentage (`0xF5 0x0F`). |
| `chargingState` | `{ side: ArmSide; charging: boolean }` | Lens charging state notification (`0xF5 0x09`). |
| `caseChargingState` | `{ side: ArmSide; charging: boolean }` | Charging case charging state notification (`0xF5 0x0E`). |
| `doubleTapAction` | `{ side: ArmSide }` | Double-tap action notification (`0xF5 0x20`). |
| `quickNotePress` | `{ side: ArmSide; seq: number; variant: 'single' \| 'list'; records: QuickNoteReleaseRecord[] }` | Right-temple QuickNote long-press release (`0x21`, 15-byte single or 4-slot list dump). |
| `deviceInfo` | `{ side: ArmSide; masterFirmware: string; slaveFirmware: string; bleFirmware: string; raw: Uint8Array }` | Extended firmware versions & device info (`0x2C`). |
| `serialNumber` | `{ side: ArmSide; kind: 'glasses' \| 'device'; serial: string; raw: Uint8Array }` | Hardware serial string (`0x34` / `0x33`). |
| `displayPosition` | `{ side: ArmSide; height: number; depth: number; raw: Uint8Array }` | Virtual height & depth readback (`0x3B`). |
| `systemStatus` | `{ side: ArmSide; idle: boolean; screenId: number; raw: Uint8Array }` | System idle flag & active screen ID (`0x39`). |
| `hardwareSetting` | `{ side: ArmSide; sub: number; value: number }` | Extended setting readback (`0x3F`, subs `0x05..0x08`). |
| `readback` | `{ side: ArmSide; opcode: number; payload: Uint8Array }` | Generic readback response for `0x23..0x3A`. |
| `audioData` | `{ side: ArmSide; seq: number; data: Uint8Array; timestamp: number }` | Defensive copy of inbound `0xF1` LC3 audio frames while microphone streaming is active. |
| `raw` | `{ side: ArmSide; opcode: number; payload: Uint8Array }` | Escape hatch receiving a defensive copy of every inbound NUS notification. |

> [!WARNING]
> **Do-Not-Send Opcodes (`sendRawCommand`):** The SDK intentionally excludes destructive firmware maintenance commands. Never send DFU bootloader / factory mode (`0x4A` bit 0 / OTA flash), user data / QuickNote reset (`0x26 sub 0x01`), or factory hardware debug packets (`0x05`) unless you are performing authorized service recovery.

---

## Protocol & Hardware Notes

- **BLE Service & Characteristics (Nordic UART Service):**
  - Service: `6e400001-b5a3-f393-e0a9-e50e24dcca9e`
  - TX (write to glasses): `6e400002-b5a3-f393-e0a9-e50e24dcca9e`
  - RX (notify from glasses): `6e400003-b5a3-f393-e0a9-e50e24dcca9e`
- **Discovery & init handshake:** `pairArm()` filters for both `Even G1` and `G1_` advertisement prefixes, enables RX notifications, and sends `0x4D 0x01` right after notification setup.
- **Dual-arm ordering & keepalive:** Text packets (`0x4E`, max 180 UTF-8 bytes per chunk, max 255 chunks per page) are written to the left arm first, waiting up to 150 ms for a matching `0x4E` ACK (`0xC9`/`0xCA`) before writing to the right arm. A `0x25` heartbeat is sent every 8 seconds because G1 firmware drops idle links after ~32 seconds.
- **Write mode option:** `EvenG1Client` defaults to `writeMode: 'withoutResponse'`. Pass `new EvenG1Client({ writeMode: 'withResponse' })` if a host Bluetooth stack rejects unacknowledged writes.
- **Automatic display session cleanup:** Calling `showStaticText()`, `showPaginatedText()`, `showScrollingText()`, `clearScreen()`, or `disconnect()` automatically tears down any previously active pager tap binding or teleprompter interval.

---

## Security Considerations

- **HTTPS required:** Web Bluetooth is restricted to secure contexts (`https://` or `localhost`), protecting application code from active network tampering.
- **BLE peripheral trust & physical pairing gate:** Even G1 hardware only enters open BLE pairing mode when docked in a plugged-in charging case for ~5 seconds with the lid opened, preventing unauthorized drive-by pairing in public. However, the NUS protocol itself does not add application-layer cryptographic authentication once connected, and `requestDevice` filters by `namePrefix: 'Even G1'` / `'G1_'`, so users should still confirm they select their own glasses in crowded environments.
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

[`index.html`](index.html) provides both a documentation landing page for **GitHub Pages** (`https://kylemontague.github.io/even-g1-web/`, via Settings → Pages → Deploy from branch) and an **installable PWA Live Web Bluetooth SDK Playground** (`manifest.webmanifest` + `sw.js`) powered by `demo/sdk/` (automatically updated by `npm run build`). Visitors on GitHub Pages—or locally via `npx serve .` / `python3 -m http.server` on `http://localhost`—can install the app, scan and pair their Even G1 arms, test `static`, `interactive`, `paginated`, `scrolling` (including voice-following), and `live` modes, push schedule/stocks/timer/dwell settings, inspect hardware state sync & case events, and verify LC3/PCM pipelines before integrating the SDK.

## License

Released under the [MIT License](LICENSE).
