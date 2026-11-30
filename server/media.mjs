import http from 'node:http';
import https from 'node:https';
import { pipeline } from 'node:stream/promises';
import { AppError } from './validation.mjs';

export function mediaPath(value) {
  if (!/^[a-zA-Z0-9_.-]+\.(m3u8|mp4|m4s|ts|aac)$/.test(value) || value.includes('..')) throw new AppError(400, 'INVALID_MEDIA_PATH', 'Invalid media resource.');
  return value;
}
export function mediaQuery(params) {
  const clean = new URLSearchParams();
  for (const [key, value] of params) {
    if (!['_HLS_msn', '_HLS_part', '_HLS_skip'].includes(key) || !(key === '_HLS_skip' ? /^(YES|v2)$/.test(value) : /^\d{1,12}$/.test(value)) || clean.has(key)) throw new AppError(400, 'INVALID_MEDIA_QUERY', 'Invalid media request.');
    clean.set(key, value);
  }
  return clean.size ? `?${clean}` : '';
}
export function rewritePlaylist(body, prefix) {
  if (!body.startsWith('#EXTM3U') || body.length > 256 * 1024) throw new AppError(502, 'INVALID_PLAYLIST', 'The camera returned an unsupported playlist.');
  const rewrite = value => {
    const [filename, query = ''] = value.split('?');
    if (value.split('?').length > 2) throw new AppError(502, 'INVALID_PLAYLIST', 'Unsupported playlist reference.');
    try { return `${prefix}${mediaPath(filename)}${mediaQuery(new URLSearchParams(query))}`; }
    catch { throw new AppError(502, 'INVALID_PLAYLIST', 'The camera returned an unsafe playlist reference.'); }
  };
  return body.split(/\r?\n/).map(line => {
    if (!line || line.startsWith('#')) return line.replace(/URI="([^"]*)"/g, (_match, uri) => `URI="${rewrite(uri)}"`);
    return rewrite(line.trim());
  }).join('\n');
}
export async function proxyMedia(req, res, camera, file, params, config) {
  if (!camera.enabled || !config.cameraAliases.includes(camera.streamAlias) || !config.gateway) throw new AppError(404, 'CAMERA_NOT_CONFIGURED', 'This camera is not configured on the server.');
  mediaPath(file);
  const suffix = mediaQuery(params);
  const url = new URL(`/${camera.streamAlias}/${file}${suffix}`, config.gateway.origin);
  await new Promise((resolve, reject) => {
    let settled = false;
    const complete = error => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(); };
    const headers = config.gateway.username ? { Authorization: `Basic ${Buffer.from(`${config.gateway.username}:${config.gateway.password}`).toString('base64')}` } : {};
    const upstream = (url.protocol === 'https:' ? https : http).get(url, { agent: false, headers }, async response => {
      if (response.statusCode !== 200) { response.resume(); complete(new AppError(502, 'CAMERA_UNAVAILABLE', 'The camera stream is unavailable.')); return; }
      try {
        if (file.endsWith('.m3u8')) {
          let size = 0; const chunks = [];
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 256 * 1024) { response.destroy(); throw new AppError(502, 'INVALID_PLAYLIST', 'The camera playlist is too large.'); }
            chunks.push(chunk);
          }
          const rewritten = rewritePlaylist(Buffer.concat(chunks).toString('utf8'), `/api/v1/cameras/${camera.id}/hls/`);
          res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' }); res.end(rewritten);
        } else {
          const mime = file.endsWith('.ts') ? 'video/mp2t' : file.endsWith('.aac') ? 'audio/aac' : 'video/mp4';
          res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
          await pipeline(response, res);
        }
        complete();
      } catch (error) { complete(error instanceof AppError ? error : new AppError(502, 'CAMERA_CONNECTION_LOST', 'Camera connection lost.')); }
    });
    const timer = setTimeout(() => { upstream.destroy(); complete(new AppError(504, 'CAMERA_TIMEOUT', 'The camera took too long to respond.')); }, 25_000);
    res.on('close', () => { upstream.destroy(); complete(); });
    upstream.on('error', () => complete(new AppError(502, 'CAMERA_UNAVAILABLE', 'Could not connect to the camera gateway.')));
  });
}
