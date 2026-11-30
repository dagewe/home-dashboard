import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { safeIP } from './validation.mjs';

export function publicStatus(service, previous, now = Date.now()) {
  if (!service.checkEnabled) return { state: 'unknown', reason: 'not_configured', lastCheckedAt: null };
  if (!previous) return { state: 'unknown', reason: 'not_checked', lastCheckedAt: null };
  if (now - Date.parse(previous.lastCheckedAt) > 90_000) return { ...previous, state: 'unknown', reason: 'stale' };
  return previous;
}
export function nextStatus(previous, result, now = Date.now()) {
  const base = { lastCheckedAt: new Date(now).toISOString(), latencyMs: result.latencyMs ?? null, lastSuccessAt: previous?.lastSuccessAt || null };
  if (result.ok) return { ...base, state: 'online', reason: 'responding', consecutiveFailures: 0, lastSuccessAt: base.lastCheckedAt };
  if (result.responded) return { ...base, state: 'degraded', reason: result.reason, consecutiveFailures: 0 };
  const failures = (previous?.consecutiveFailures || 0) + 1;
  return { ...base, state: failures >= 3 ? 'offline' : previous?.lastSuccessAt ? 'degraded' : 'unknown', reason: result.reason, consecutiveFailures: failures };
}
export async function approvedAddress(target, resolver = lookup) {
  const endpoint = new URL(target.origin);
  const hostname = endpoint.hostname.replace(/^\[|\]$/g, '');
  const candidates = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await resolver(hostname, { all: true, verbatim: true });
  if (!candidates.length || candidates.some(item => !target.addresses.includes(item.address) || !safeIP(item.address, target.allowLoopback === true))) throw new Error('destination_blocked');
  return candidates[0];
}
export async function checkHTTP(target, path, { resolver, timeout = 5000, requestFn } = {}) {
  const started = performance.now();
  try {
    const address = await Promise.race([approvedAddress(target, resolver), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('timeout')), timeout); timer.unref(); })]);
    const endpoint = new URL(path, target.origin);
    return await new Promise(resolve => {
      let done = false;
      const finish = result => { if (!done) { done = true; clearTimeout(deadline); resolve({ ...result, latencyMs: Math.round(performance.now() - started) }); } };
      const request = (requestFn || (endpoint.protocol === 'https:' ? https : http).request)(endpoint, {
        method: 'GET', agent: false,
        lookup: (_hostname, options, callback) => options.all ? callback(null, [address]) : callback(null, address.address, address.family),
        headers: { 'User-Agent': 'HomeDashboard/0.1', Accept: '*/*' },
      }, response => {
        let bytes = 0;
        response.on('data', chunk => { bytes += chunk.length; if (bytes > 65536) { finish({ responded: true, ok: false, reason: 'response_too_large' }); response.destroy(); } });
        response.on('end', () => finish({ responded: true, ok: response.statusCode >= 200 && response.statusCode < 300, reason: response.statusCode === 401 || response.statusCode === 403 ? 'authentication_required' : `http_${response.statusCode}` }));
        response.on('error', () => finish({ ok: false, reason: 'connection_lost' }));
      });
      const deadline = setTimeout(() => { finish({ ok: false, reason: 'timeout' }); request.destroy(); }, timeout);
      request.on('error', error => finish({ ok: false, reason: error.code === 'ENOTFOUND' ? 'dns_error' : 'connection_failed' }));
      request.end();
    });
  } catch (error) { return { ok: false, reason: error.message === 'destination_blocked' ? 'destination_blocked' : error.message === 'timeout' ? 'timeout' : 'dns_error', latencyMs: Math.round(performance.now() - started) }; }
}
export class Checker {
  constructor(store, config) { this.store = store; this.config = config; this.running = new Map(); this.recent = new Map(); }
  async check(id) {
    if (this.running.has(id)) return this.running.get(id);
    const service = this.store.get('services', id);
    const target = service?.checkEnabled && this.config.checkTargets.find(item => item.id === service.checkTargetId);
    if (!target || this.running.size >= 5 || Date.now() - (this.recent.get(id) || 0) < 10_000) return false;
    this.recent.set(id, Date.now());
    const work = checkHTTP(target, service.checkPath).then(result => {
      const current = this.store.get('services', id);
      if (current && JSON.stringify(current) === JSON.stringify(service)) this.store.setStatus(id, nextStatus(this.store.status(id), result));
    }).finally(() => this.running.delete(id));
    this.running.set(id, work); await work; return true;
  }
  start() {
    this.timer = setInterval(() => {
      const due = this.store.list('services').filter(service => service.checkEnabled && Date.now() - Date.parse(this.store.status(service.id)?.lastCheckedAt || '1970-01-01') > 30_000);
      due.slice(0, Math.max(0, 5 - this.running.size)).forEach(service => { void this.check(service.id); });
    }, 5000);
    this.timer.unref();
  }
  async stop() { clearInterval(this.timer); await Promise.allSettled([...this.running.values()]); }
}
