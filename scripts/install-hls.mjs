import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { download } from './install-mediamtx.mjs';

export const hlsVersion = '1.7.4';
export const hlsTarballUrl = `https://registry.npmjs.org/hls.js/-/hls.js-${hlsVersion}.tgz`;
export const hlsSha512Base64 = '3GlxGdPvT2YHvQYOt+yOzT/DEior/qJVNIylHA77kgeoBTdQQqi70GwefNEUmHQeNGyjC8U62+bruqW/Tpm+tg==';
export const vendorDir = resolve('public/vendor');
export const hlsTarget = join(vendorDir, 'hls.min.js');

export async function installHls() {
  if (existsSync(hlsTarget) && lstatSync(hlsTarget).isFile()) {
    console.log(`hls.js already exists at ${hlsTarget}`);
    return;
  }
  console.log(`Downloading official hls.js ${hlsVersion} and verifying SHA-512 integrity…`);
  const bytes = await download(hlsTarballUrl, 15 * 1024 * 1024);
  const actual = createHash('sha512').update(bytes).digest('base64');
  if (actual !== hlsSha512Base64) throw new Error('hls.js SHA-512 verification failed. Nothing was installed.');
  mkdirSync(vendorDir, { recursive: true });
  const temporary = mkdtempSync(join(vendorDir, '.hls-'));
  try {
    const archive = join(temporary, `hls.js-${hlsVersion}.tgz`);
    writeFileSync(archive, bytes, { mode: 0o600 });
    const result = spawnSync('/usr/bin/tar', ['-xzf', archive, '-C', temporary, 'package/dist/hls.min.js', 'package/LICENSE'], { stdio: 'pipe' });
    const extractedJs = join(temporary, 'package/dist/hls.min.js');
    const extractedLicense = join(temporary, 'package/LICENSE');
    if (result.status !== 0 || !existsSync(extractedJs)) throw new Error('Could not extract verified hls.js bundle.');
    copyFileSync(extractedJs, hlsTarget);
    if (existsSync(extractedLicense)) copyFileSync(extractedLicense, join(vendorDir, 'hls.LICENSE'));
    console.log(`Installed locally: ${hlsTarget}`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await installHls(); }
  catch (error) {
    console.error(error.cause ? 'hls.js download failed. Check internet access and retry.' : error.message);
    process.exitCode = 1;
  }
}
