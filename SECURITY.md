# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately through **GitHub Security Advisories** (`Security` → `Advisories` → `Report a vulnerability` in this repository) with:
- A clear description of the issue and affected files/APIs.
- Steps or a minimal proof of concept to reproduce it.
- Any suggested remediation if known.

## Security Model & Scope

- **Secure Contexts:** Web Bluetooth requires `https://` (or `http://localhost` for local development).
- **Even G1 BLE Transport (NUS) & Physical Pairing Gate:** Even G1 hardware requires placing the glasses in a plugged-in charging case for ~5 seconds and opening the lid to enter pairing mode, which mitigates drive-by pairing when worn in public. At the protocol layer, the Nordic UART Service does not implement application-layer cryptographic authentication; pairing relies on the browser's Web Bluetooth device picker (`namePrefix: 'Even G1'` / `'G1_'`) and OS-level Bluetooth bonding.
- **Display Privacy:** Avoid sending secrets, authentication tokens, or sensitive personal data to the glasses display in environments where nearby devices or bystanders could observe them.
- **SDK Hardening:** `even-g1-web` serializes outbound GATT writes, verifies left-arm ACK opcodes, preserves UTF-8 codepoint boundaries across 180-byte packet chunks, bounds line wrapping/pagination/brightness/battery values, isolates event listener exceptions, and defensively clones `raw` inbound packet buffers.
