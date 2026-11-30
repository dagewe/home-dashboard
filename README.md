# Home Dashboard

A private, self-hosted home application dashboard with warm charcoal bento cards, a compact floating navigation rail, WebAuthn Passkey / Touch ID sign-in, optional service reachability checks, and authenticated local HLS camera viewing.

Built with **Node.js 24.14+** (`node:http`, `node:sqlite`, `node:crypto`), browser ES modules, local CSS tokens, and locally vendored `hls.js`—requiring **zero external npm dependencies**, no frontend build step, no external fonts, and no runtime CDNs.

## Quick Start

From the project folder:

```sh
npm start
```

- **Design preview (in-memory, no login required):** Open **http://localhost:4173/preview** (or double-click `preview.html` directly).
- **Private persistent dashboard:** Open **http://localhost:4173**. On first launch, copy the **one-time 16-character setup code** printed in Terminal to create your owner login and optionally enroll **Passkey / Touch ID** in one tap. Once claimed, browser registration permanently closes (`409`).
- **Combined macOS launcher (dashboard + MediaMTX gateway):** Run `npm run start:local` or double-click `Start-Dashboard.command`.

To reset owner credentials locally from Terminal at any time:

```sh
npm run owner
```

The development server listens only on loopback (`127.0.0.1`) and enforces canonical `Host`/`Origin` checks (`http://localhost:4173` by default so WebAuthn Passkeys work natively).

## Features

- **Bento Overview & Catalog:** Persistent service cards, categories, tags, instant search (`⌘K`), favorites, and custom ordering stored in SQLite (`WAL` mode).
- **Hardened Authentication & Passkeys:**
  - Zero-dependency WebAuthn Level 2/3 verifier (`ES256`, `EdDSA`, `RS256`) supporting Touch ID, Face ID, Windows Hello, and hardware security keys, including `rpIdHash`, mandatory `UV` biometric/PIN verification, single-use challenges, and `signCount` clone detection.
  - Asynchronous `scrypt` password hashing (`N=32768, r=8, p=3`), progressive brute-force cooldowns (`30s` → `2m` → `15m` with `Retry-After`), opaque revocable `HttpOnly; SameSite=Lax` sessions, and strict CSRF + `Origin` verification.
  - **Settings → Security:** Manage passkeys, rotate passwords (automatically revoking other sessions), inspect/revoke active device sessions, and review bounded security audit events.
- **Optional Service Health Checks:** Allowlisted outbound HTTP checks with DNS IP pinning, redirect blocking, and Online / Degraded / Offline / Unknown / Stale thresholds.
- **Authenticated Camera Proxy & Lifecycle Controls:**
  - Same-origin authenticated HLS proxy (`/api/v1/cameras/:id/hls/*`) backed by a private loopback MediaMTX gateway—upstream RTSP URLs and gateway credentials stay in mode-`0600` server files and never enter browser code or exports.
  - Click-to-start muted playback (native HLS in Safari; bundled `hls.js` in Chromium/Firefox), 4-feed per-tab cap, and automatic teardown on navigation, logout, or 30 seconds in a hidden tab.
- **Portable Export & Safe Restore:** Secret-free versioned JSON catalog export, validated import preview, transactional replacement, and consistent SQLite backup (`npm run backup -- /path/to/backup.sqlite`).

## Optional Service Checks

Service checks are disabled until an operator explicitly allowlists destinations in `secrets/config.json` (adapt `deploy/config.example.json`):

```json
{
  "checkTargets": [
    {
      "id": "media-server",
      "label": "Media server",
      "origin": "http://media.home.arpa:8096",
      "addresses": ["192.168.50.20"]
    }
  ],
  "cameraAliases": [],
  "gateway": null
}
```

All resolved DNS answers must match the approved literal IPs, and no HTTP redirects are followed.

## Camera Gateway Setup

1. Install the official MediaMTX binary under `runtime/` (macOS checksum-verified installer included):
   ```sh
   npm run cameras:install
   npm run hls:install
   ```
2. **In-dashboard Wansview RTSP setup:** Sign in, open **Cameras → Connect Wansview**, and paste each camera's local `rtsp://...` stream URL from the Wansview app (`Settings → Local Application → RTSP`). Credentials are saved exclusively to `secrets/mediamtx-wansview.yml` (`0600`) and hot-reloaded by MediaMTX without restarting.
3. **Manual / generic RTSP or Wyze Bridge setup:** Adapt `deploy/mediamtx.example.yml` to a protected local config file, bind HLS strictly to `127.0.0.1:8888` with internal read authentication, and list approved `cameraAliases` and `gateway` credentials in `secrets/config.json`.

## Verification

```sh
npm run check
npm test
```

## Production / LAN Deployment

Production requires an explicit HTTPS origin behind a local reverse proxy such as Caddy (see `deploy/Caddyfile.example`):

```sh
NODE_ENV=production HD_ORIGIN=https://dashboard.home.arpa HD_HOST=127.0.0.1 npm start
```

Environment variables: `HD_PORT` (default `4173`), `HD_HOST` (default `127.0.0.1`), `HD_ORIGIN`, `HD_DATA_DIR` (default `data`), and `HD_CONFIG` (default `secrets/config.json`). Production disables `/preview`, enables `Strict-Transport-Security`, and issues `Secure` `__Host-hd_session` cookies.

## Project Documentation

- [Product requirements](product-requirements.md)
- [Design system](design-system.md)
- [Architecture](architecture.md)
- [macOS local setup](mac-setup.md)
- [AI contributor guide](ai-agents.md)
