# macOS Local Setup Guide

Home Dashboard runs natively on macOS (Apple Silicon and Intel) with **Node.js 24.14+** and an optional local **MediaMTX** gateway for RTSP cameras. No global package installation, Homebrew setup, or administrator password is required.

## 1. Start the Dashboard

Double-click **Start-Dashboard.command** in Finder, or run from Terminal:

```sh
npm run start:local
```

- Installs `public/vendor/hls.min.js` (SHA-512 verified) if missing so Chromium and Firefox browsers support HLS playback alongside Safari.
- Installs `runtime/mediamtx-v1.21.4/mediamtx` (SHA-256 verified) automatically when a local gateway configuration is present.
- Prints a **one-time 16-character setup code** in Terminal on first launch.

Open **http://localhost:4173**, enter the one-time setup code to create your owner login, and optionally enroll **Touch ID / Passkey** when prompted.

## 2. Connect Local RTSP Cameras

### Option A — In-Dashboard Wansview RTSP Setup
1. Ensure this Mac is on the same local network as your camera(s).
2. In the Wansview mobile app, open **Camera Settings → Local Application → RTSP**, enable RTSP, and copy the generated local `rtsp://...` URL.
3. Open **http://localhost:4173/cameras**, click **Connect Wansview**, paste the RTSP URL(s) into the masked fields, and click **Save & check Wi-Fi**.
4. Press **View camera** to verify live playback.

### Option B — Terminal First-Time Setup
Alternatively, before configuring any gateway, double-click **Setup-Cameras.command** or run:

```sh
npm run cameras:install
npm run cameras:setup
```

Both paths store stream URLs and gateway credentials exclusively in `secrets/mediamtx-wansview.yml` and `secrets/config.json` with `0600` file permissions, excluded from git and catalog exports.

## 3. Optional Wyze Bridge Integration

Compatible Wyze cameras without native RTSP can be routed locally via [docker-wyze-bridge](https://github.com/mrlt8/docker-wyze-bridge) with authentication enabled, feeding verified local stream paths into your private MediaMTX configuration and `cameraAliases` list in `secrets/config.json`.

## Troubleshooting

- **macOS Gatekeeper prompt on MediaMTX:** Review the [official MediaMTX v1.21.4 release](https://github.com/bluenviron/mediamtx/releases/tag/v1.21.4) and approve per normal macOS security settings; keep Gatekeeper enabled.
- **Port conflict on startup:** Stop any earlier launcher instance so loopback ports `4173` and `8888` are free.
- **Camera stream does not start:** Confirm the host is on the same LAN subnet as the camera, the camera's DHCP IP has not changed, and the stream uses browser-compatible H.264/H.265 video.
