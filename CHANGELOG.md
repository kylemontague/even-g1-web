# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
