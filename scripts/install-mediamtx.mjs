import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, renameSync, rmSync, lstatSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export const mediaVersion = '1.21.4';
export const mediaDirectory = resolve(`runtime/mediamtx-v${mediaVersion}`);
export const mediaBinary = join(mediaDirectory, 'mediamtx');

export function verifyArchive(bytes, manifest, filename) {
  const entries = manifest.split(/\r?\n/).map(line => line.trim().split(/\s+\*?/));
  const hashes = entries.filter(entry => entry.length === 2 && entry[1] === filename).map(entry => entry[0]);
  if (hashes.length !== 1 || !/^[a-f0-9]{64}$/i.test(hashes[0])) throw new Error('The official checksum manifest does not identify this archive exactly once.');
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[0].toLowerCase()) throw new Error('MediaMTX checksum verification failed. Nothing was installed.');
}

export async function download(url, limit, fetchFn = fetch) {
  const response = await fetchFn(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok || !response.body) throw new Error('The official MediaMTX release could not be downloaded.');
  const chunks = []; let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) throw new Error('The release download exceeded its size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function installMediaMTX() {
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) throw new Error('This installer is for Apple Silicon or Intel Macs.');
  if (existsSync(mediaDirectory)) {
    if (!existsSync(mediaBinary) || !lstatSync(mediaBinary).isFile()) throw new Error('The local MediaMTX folder is incomplete. Review runtime/ before trying again.');
    console.log(`MediaMTX already exists at ${mediaBinary}`); return;
  }
  const filename = `mediamtx_v${mediaVersion}_darwin_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`;
  const release = `https://github.com/bluenviron/mediamtx/releases/download/v${mediaVersion}`;
  console.log(`Downloading MediaMTX ${mediaVersion} for this Mac and checking its SHA-256…`);
  // Only public, fixed upstream release assets are downloaded; no device credentials.
  const manifest = (await download(`${release}/checksums.sha256`, 128 * 1024)).toString('utf8');
  const bytes = await download(`${release}/${filename}`, 100 * 1024 * 1024);
  verifyArchive(bytes, manifest, filename);
  mkdirSync(resolve('runtime'), { recursive: true, mode: 0o700 });
  const temporary = mkdtempSync(resolve('runtime/.mediamtx-'));
  try {
    const archive = join(temporary, filename);
    writeFileSync(archive, bytes, { mode: 0o600 });
    const result = spawnSync('/usr/bin/tar', ['-xzf', archive, '-C', temporary, 'mediamtx', 'LICENSE'], { stdio: 'pipe' });
    const executable = join(temporary, 'mediamtx');
    if (result.status !== 0 || !existsSync(executable) || !lstatSync(executable).isFile()) throw new Error('The verified archive could not be extracted. Nothing was installed.');
    chmodSync(executable, 0o700);
    rmSync(archive);
    writeFileSync(join(temporary, 'release.json'), JSON.stringify({ version: mediaVersion, filename, sha256: createHash('sha256').update(bytes).digest('hex') }, null, 2) + '\n', { mode: 0o600 });
    // Atomic installation; the release's default configuration is never launched.
    renameSync(temporary, mediaDirectory);
    console.log(`Installed locally: ${mediaBinary}`);
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await installMediaMTX(); }
  catch (error) {
    console.error(error.cause ? 'Download failed. Check this Mac’s internet connection and retry in Terminal.' : error.message);
    process.exitCode = 1;
  }
}
