# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- `showBitmap({ concurrent })`: opt-in parallel bitmap streaming to both arms — each arm keeps its own strictly sequential write loop and ACK verification, but the two streams overlap, roughly halving transfer time. Defaults to `false` (sequential left-then-right) until validated on hardware.
- `startBitmapAnimation(frames, options?)`: experimental e-ink style bitmap animation — pre-encodes and pre-builds `0x15` packet sets for every frame up front, then streams them in sequence (each frame held for `frameDurationMs`, default `1000`, min `50`) with `loop`, `autoplay`, per-frame `durationMs`/`label` overrides, opt-in `concurrent` streaming, `onFrame` progress callbacks, and a `BitmapAnimationController` (`pause()`, `resume()`, `next()`, `prev()`, `goTo()`, `setFrames()` for live sequence swaps, `stop(clear?)`). Any other display session, mode switch, or `disconnect()` cancels the animation via the existing active-display cleanup.
- Playground “Animation (experimental)” tab: guitar-chord frame sequences for all natural majors, minors, and dominant 7ths (A–G, Am–Gm, A7–G7) rendered to 576×136 canvases with landscape fret diagrams (nut on the left, strings running horizontally, fret numbers labelled, open/muted markers), tunable frame duration / packet delay / loop / concurrent controls, transport buttons (start, pause/resume, prev/next, restart, stop), and a live preview canvas mirroring the frame currently on the glasses.

### Fixed
- Playground chord diagrams now draw strings top-to-bottom as high e, B, G, D, A, low E (they were previously inverted), and chord sequence entries are case-normalised per token (e.g. `am`, `AM`, `a7` resolve to `Am`, `A7`) instead of failing on lowercase suffixes.

## [0.4.0] - 2026-12-05

### Added
- Native Teleprompter (`startTeleprompter` / `0x09`) with firmware top-left live clock and mode icon (`'manual'`, `'auto'`, `'ai'` animated mic), optional start countdown, right-edge vertical progress bar (`0..100%`), bottom elapsed-time ticker, optional `talkDurationMs` ambient time-progress driver (`onProgress` callback), `setProgress()`, `updateText()`, and `TELEPROMPTER_MODE_BYTE`.
- Native Live Streaming Text (`startLiveText` / `0x52` init, `0x53` text & keepalive, `0x06 0x07` dashboard probe) returning a `LiveTextController` (`send()`, `stop()`).
- Additional Dashboard & Hardware Controls: `setDashboardSchedule()` (`0x06 0x09`), `setDashboardStocks()` (`0x06 0x0A`), `setDashboardLayout()` (`0x06 0x0C`), `setHardwareCountdown()` (`0x06 0x1A`), `setNotificationAutoDisplay()` (`0x06 0x19`), `setLongPressEnabled()` (`0x26 0x04`), `setHeadUpMicDisabled()` (`0x26 0x05`), and `unpair()` (`0xF5 0x0B`).
- Full State-Sync Readback Queries & Typed Events: `syncState()`, `requestBrightness()` (`0x29`), `requestDisplayPosition()` (`0x3B`), `requestSystemStatus()` (`0x2B`), `requestSerialNumber()` (`0x33` / `0x34`), `requestDeviceInfo()` (`0x23`), `requestHardwareSetting()` (`0x2C`, with `HARDWARE_SETTING_SUB`), and `requestReadback()`; typed events `brightness`, `displayPosition`, `systemStatus`, `serialNumber`, `deviceInfo`, `hardwareSetting`, `readback`, `doubleTapAction`, `quickNotePress` (`0x21`), `chargingState`, `caseState`, `caseChargingState`, and `caseBattery`.
- Speech-aligned teleprompter helper `matchTeleprompterProgress()` plus `showScrollingText({ onLineChange })` and `jumpToLine()`.
- Live PCM audio monitoring, real-time waveform visualization, and Web Speech API live transcription in the Playground Mic PCM tab, plus live transcription and speech-aligned teleprompter recipes in `index.html` and `README.md`.
- Crisp SVG vector diagram presets in the Playground BMP canvas tab.
- Installable Progressive Web App (PWA) support (`manifest.webmanifest`, `sw.js`, `icons/`) and in-page "Install App (PWA)" prompt.
- Chrome Web Bluetooth experimental flags setup callout (`#enable-experimental-web-platform-features` and `#enable-web-bluetooth-new-permissions-backend`) in `index.html` and `README.md` for reliable pairing and silent `reconnect()`.

### Changed
- `showScrollingText()` now streams scroll updates via `0x51` after the initial `0x31` frame (re-initializing with `0x31` on header cadence updates) for steadier, less jittery text rendering.
- `createCountdownHeader()` now defaults to 5-second stepping (`stepSeconds: 5`) below the seconds threshold for calmer BLE refresh cadence.
- Exported `OPCODE`, `HARDWARE_SETTING_SUB`, `TELEPROMPTER_MODE_BYTE`, and `matchTeleprompterProgress` from the root `even-g1-web` package entrypoint.

## [0.3.0] - 2026-12-05

### Added
- `showScrollingText({ headerLine })`: fixed header line rendered above the sliding teleprompter window (string, or function re-evaluated per tick with an optional `tickMs` cadence the scroller honours).
- `createCountdownHeader({ target | totalMs, secondsBelowMs?, finishedText? })`: countdown header renderer — whole minutes (`10min`) once per minute, switching to `M:SS` per-second below the threshold (default 3 minutes); computed from the wall clock so it stays accurate under BLE latency.
- LC3-to-PCM decoding for the microphone stream (`even-g1-web/lc3`): `Lc3StreamDecoder` wraps `startMicrophone()` and emits streaming/coalesced float32 (or int16) PCM chunks while the LC3 stream is active. Backed by a vendored liblc3 (Apache-2.0) freestanding WASM module (~125 KB, embedded as base64 — still zero npm dependencies).
- Frame-boundary reassembly: raw `0xF1` payloads are byte-queued and sliced only at LC3 frame boundaries (`10 × 20`-byte LC3 frames per `200`-byte `0xF1` BLE notification = `100 ms`), avoiding boundary clicks even on non-aligned packet sizes.
- Packet-loss handling: notification `seq` gaps trigger liblc3 packet-loss concealment (PLC) and deterministic arithmetic re-synchronisation from the constant notification size (`notificationBytes`, default `200`). Unknown notification sizes (`null`) mark the stream `degraded` instead.
- All codec parameters are tunable config (`sampleRateHz`, `frameDurationUs`, `frameBytes`, `pcmFormat`, `chunkMs`, `maxPlcFrames`, `notificationBytes`) with defaults matching the verified Even G1 stream (`16 kHz` mono, `10 ms` / `160` samples, `20`-byte frames @ 16 kbps, `200`-byte notifications).
- Low-level stateful `Lc3Decoder` (float32 decode + `conceal()` PLC) and `Lc3Encoder` (int16 encode, used for round-trip tests), plus `scripts/build-lc3-wasm.sh` to regenerate the vendored WASM from a pinned google/liblc3 checkout.
- Error-handling modes: `mode: 'raw'` (default — decode through an unrecoverable desync and flag it) or `mode: 'assist'` (stop decoding misaligned data, conceal to silence, and optionally auto-restart the mic stream with `restartOnDesync`, `restartCooldownMs`, and `maxRestarts` guards). `Lc3LossInfo` gains `reason: 'lost' | 'desync'`; the controller exposes `misaligned` and `restarts`.
- `scripts/analyze-lc3-capture.mjs` offline probe across `[20, 40, 60, 80, 100, 200]`-byte frames, sample rates, and frame durations, writing candidate WAV files for listening (`--scan-offsets` supported for arbitrary byte offsets).
- Playground "Mic PCM" tab: live LC3→PCM decoding with verified defaults, raw/assist mode toggle, decode stats (observed packet size, frames, concealment, losses, restarts, dBFS level), inline `<audio>` playback on stop, `.wav` and raw `.lc3` exports, local `.lc3` capture file decoding, and automatic lens clear (`0x18`) before `"Listening..."` (`0x4E`) display priming and upon stopping the mic.
- Exported `DEFAULT_BMP_PADDING` (`12`) and `DEFAULT_BMP_OFFSET_Y` (`12`) constants from `even-g1-web` and `even-g1-web/bmp`.

### Changed
- `imageToG1Bmp()` and `showBitmap()` (as well as the playground image sliders) now default to a `12 px` safe inset margin (`padding: 12`) and `12 px` vertical offset (`offsetY: 12`) to prevent waveguide edge clipping; pass `{ padding: 0, offsetY: 0 }` for full-bleed output.

### Fixed
- `Lc3StreamDecoder`: raised `ByteQueue` capacity cap so incoming `200`-byte BLE notifications are never truncated when using `20`-byte frames, fixed `controller.stop()` to flush trailing sub-chunk PCM before clearing observers, and eliminated an `'assist'`-mode restart race where `expectedSeq` could be overwritten after `stop()`.

## [0.2.0] - 2026-12-04

### Added
- 1-bit monochrome `576x136` BMP image/diagram encoder and canvas converter (`even-g1-web/bmp`) with Floyd-Steinberg dithering, luminance thresholding, CRC32-XZ verification, and `client.showBitmap()` (`0x15` / `0x20` / `0x16`).
- Native notifications (`sendNotification` / `0x4B`), app whitelist (`setNotificationWhitelist` / `0x04`), persistent Quick Notes slots `1..4` (`setQuickNote`, `deleteQuickNote` / `0x1E`), and turn-by-turn Navigation (`startNavigation` / `0x0A`).
- Display height & depth adjustment (`setDisplayPosition` two-step `0x26 0x08`), dashboard visibility & time/weather sync (`setDashboardVisible` / `0x26 0x07`, `syncDashboard` / `0x06`), head-up angle/mode (`0x0B` / `0x08`), double-tap action (`0x26 0x06`), wear detection (`0x27`), and `sendRawCommand()`.
- Observer-based Microphone Audio Stream API (`startMicrophone`, `stopMicrophone`, `MicStreamController`, and `audioData` event) for continuous `0xF1` LC3 frame capture with automatic cleanup on `disconnect()`.
- Silent Mode status query (`requestSilentMode()` / `0x2B`) and `silentMode` event, plus prominent display-wake banner and explicit enable/disable controls in `index.html`.
- Automatic local date & time synchronization (`0x06 0x16`) on arm connect/reconnect (`autoSyncTime`, default `true`), `syncTime()` helper, and BMP `padding` / `offsetY` positioning controls to avoid waveguide vertical edge clipping.
- Multi-tab Live Web Bluetooth Playground in `index.html` with interactive `576x136` drawing canvas, diagram presets, image upload, notifications, quick notes, navigation, dashboard sync, display geometry, and live microphone stream observer + `.lc3` export.

## [0.1.0] - 2026-12-03

### Added
- Initial release of `even-g1-web`, a zero-dependency Web Bluetooth TypeScript SDK for Even Realities G1 smart glasses.
- Dual-arm BLE discovery (`pairArm`), silent reconnection (`reconnect`), 25-second `0x25` keepalive heartbeat, and left-first ACK-sequenced packet transmission.
- Display strategies: `showStaticText` (`0x71` / `0x51`), `showPaginatedText` (`0x51` with automatic TouchBar paging), and `showScrollingText` (`0x31` teleprompter).
- Hardware controls (`clearScreen`, `setBrightness`, `setSilentMode`, `requestBattery`) and typed event subscriptions (`connectionChange`, `tap`, `longPressStart`, `longPressEnd`, `headTilt`, `wearState`, `battery`, `raw`).
- `EvenG1Client({ writeMode: 'withoutResponse' | 'withResponse' })` constructor option for Bluetooth stacks that require acknowledged GATT writes.
- Automatic cleanup of any active pager tap binding or scrolling interval when switching display modes, clearing the screen, or calling `disconnect()`.
- Subpath export `even-g1-web/protocol` for `wrapLines`, `paginateLines`, packet builders, and NUS UUID/opcode constants.
- Self-contained GitHub Pages documentation and Live Web Bluetooth SDK Playground (`index.html` + `demo/sdk/`).
- Zero-dependency `node:test` unit and mocked Web Bluetooth test suite (`test/`), plus GitHub Actions CI and Release workflows.

### Security
- Enforced positive integer bounds on `wrapLines` / `paginateLines` (preventing infinite-loop DoS) and minimum 100 ms scroll interval with an in-flight guard.
- Preserved multi-byte UTF-8 boundaries across 180-byte BLE chunks, enforced the 255-packet limit, and clamped page headers (`1..255`).
- Serialized concurrent GATT writes, verified ACK opcodes, cloned `raw` inbound notification buffers, isolated listener errors, and validated `ArmSide`, `writeMode`, brightness (`0..42`), and battery (`0..100`) values.
