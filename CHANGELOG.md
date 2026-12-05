# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- `showScrollingText({ headerLine })`: fixed header line rendered above the sliding teleprompter window (string, or function re-evaluated per tick with an optional `tickMs` cadence the scroller honours).
- `createCountdownHeader({ target | totalMs, secondsBelowMs?, finishedText? })`: countdown header renderer — whole minutes (`10min`) once per minute, switching to `M:SS` per-second below the threshold (default 3 minutes); computed from the wall clock so it stays accurate under BLE latency.
- LC3-to-PCM decoding for the microphone stream (`even-g1-web/lc3`): `Lc3StreamDecoder` wraps `startMicrophone()` and emits streaming/coalesced float32 (or int16) PCM chunks while the LC3 stream is active. Backed by a vendored liblc3 (Apache-2.0) freestanding WASM module (~125 KB, embedded as base64 — still zero npm dependencies).
- Frame-boundary reassembly: raw `0xF1` payloads are byte-queued and sliced only at LC3 frame boundaries (200-byte frames straddle 190-byte BLE notifications; chunk-boundary slicing caused clicks).
- Packet-loss handling: notification `seq` gaps trigger liblc3 packet-loss concealment (PLC) and deterministic arithmetic re-synchronisation from the constant notification size (`notificationBytes`, default 190). Unknown notification sizes mark the stream `degraded` instead.
- All codec parameters are tunable config (`sampleRateHz`, `frameDurationUs`, `frameBytes`, `pcmFormat`, `chunkMs`, `maxPlcFrames`, `notificationBytes`) with defaults matching the currently reverse-engineered G1 stream (16 kHz, 10 ms, 200-byte frames).
- Low-level stateful `Lc3Decoder` (float32 decode + `conceal()` PLC) and `Lc3Encoder` (int16 encode, used for round-trip tests), plus `scripts/build-lc3-wasm.sh` to regenerate the vendored WASM from a pinned google/liblc3 checkout.
- Error-handling modes: `mode: 'raw'` (default — decode through an unrecoverable desync and flag it) or `mode: 'assist'` (stop decoding misaligned data, conceal to silence, and optionally auto-restart the mic stream with `restartOnDesync`, `restartCooldownMs`, and `maxRestarts` guards). `Lc3LossInfo` gains `reason: 'lost' | 'desync'`; the controller exposes `misaligned` and `restarts`.
- `scripts/analyze-lc3-capture.mjs` probe that brute-forces sample rate / frame duration / start offset against a raw `.lc3` capture, scores decodes, flags ambiguous candidates, and exports WAV files for listening.
- Playground "Mic PCM" tab: live LC3→PCM decoding with tunable codec parameters, raw/assist mode toggle, decode stats (frames, concealment, losses, restarts), a live level meter, and `.wav` export.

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
