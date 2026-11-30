import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { stdin, stdout } from 'node:process';
import { resolve } from 'node:path';
import { configureWansview, CameraSetupError } from './camera-setup.mjs';

if (!stdin.isTTY) { console.error('Run npm run cameras:setup in an interactive terminal. Stream credentials are entered privately, not as command arguments.'); process.exit(1); }
const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
const rl = createInterface({ input: stdin, output, terminal: true });
const ask = label => { stdout.write(label); return new Promise(resolve => rl.question('', value => { stdout.write('\n'); resolve(value); })); };
try {
  console.log('First-time setup: two Wansview D1 cameras. Run this on the dashboard host with access to the camera LAN.');
  console.log('In Wansview Cloud, copy a generated RTSP URL from each D1. Each URL needs its local-account credentials.');
  console.log('Input is hidden. URLs are saved only in protected server files, outside the dashboard catalog.');
  console.log('This prepares configuration; a local MediaMTX installation is needed for playback.');
  const sources = [await ask('D1 camera 1 RTSP URL (hidden): '), await ask('D1 camera 2 RTSP URL (hidden): ')];
  const result = configureWansview({ sources, configFile: resolve(process.env.HD_CONFIG || 'secrets/config.json'), dataDir: resolve(process.env.HD_DATA_DIR || 'data'), origin: process.env.HD_ORIGIN, port: process.env.HD_PORT || 4173 });
  console.log(`Prepared ${result.cameraCount} camera entries. Private gateway configuration: ${result.gatewayFile}`);
  console.log('With MediaMTX installed, start it using that protected file, then restart the dashboard.');
  console.log('Open Cameras and press View camera to verify each feed. No live connection has been tested by this command.');
} catch (error) {
  console.error(error instanceof CameraSetupError ? error.message : 'Setup failed. Check the protected configuration files and available permissions.');
  process.exitCode = 1;
} finally { rl.close(); }
