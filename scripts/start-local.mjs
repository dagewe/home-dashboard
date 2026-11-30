import { existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig } from '../server/config.mjs';
import { Store } from '../server/store.mjs';
import { mediaBinary, installMediaMTX } from './install-mediamtx.mjs';
import { hlsTarget, installHls } from './install-hls.mjs';

class LocalStartupError extends Error {}
try {
  const config = loadConfig();
  if (config.production) throw new LocalStartupError('Use the documented production startup for a LAN deployment. This launcher is for local Mac access.');
  const gatewayFile = join(dirname(resolve(process.env.HD_CONFIG || 'secrets/config.json')), 'mediamtx-wansview.yml');
  const managedGateway = config.gateway?.origin === 'http://127.0.0.1:8888' && existsSync(gatewayFile);
  if (managedGateway && !existsSync(mediaBinary)) {
    try { await installMediaMTX(); }
    catch { throw new LocalStartupError('The local camera gateway could not be installed. Check this Mac’s internet connection and retry this launcher in your regular Terminal.'); }
  }
  if (!existsSync(hlsTarget)) {
    try { await installHls(); } catch { /* Safari native HLS continues to work even offline */ }
  }
  const store = new Store(config.dataDir);
  store.close();
  const children = new Set(); let stopping = false;
  const stop = code => {
    if (stopping) return;
    stopping = true; process.exitCode = code;
    for (const child of children) child.kill('SIGTERM');
    setTimeout(() => { for (const child of children) child.kill('SIGKILL'); }, 5000).unref();
  };
  const launch = (command, args, label, stdio) => {
    const child = spawn(command, args, { stdio }); children.add(child);
    child.on('error', () => { console.error(`${label} could not start. Check its installation and local port availability.`); stop(1); });
    child.on('close', (code, signal) => {
      children.delete(child);
      if (!stopping) {
        if (code !== 0 || signal) console.error(`${label} stopped. Check its configuration and local port availability.`);
        stop(code === 0 ? 0 : 1);
      }
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop(0));
  // Gateway diagnostics can contain private source URLs; never forward them to logs.
  if (managedGateway) launch(mediaBinary, [gatewayFile], 'Camera gateway', 'ignore');
  launch(process.execPath, ['server/index.mjs'], 'Dashboard', 'inherit');
  console.log('Keep this Terminal window open. Press Control-C to stop the processes started here.');
} catch (error) {
  console.error(error instanceof LocalStartupError ? error.message : 'Could not start. Check the protected configuration, data permissions, and local runtime.');
  process.exitCode = 1;
}
