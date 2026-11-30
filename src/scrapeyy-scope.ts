import { requireThat } from './errors.ts';
import { array, object } from './model.ts';

export interface ScrapeyyScope {
  origins: readonly string[];
  storageOrigins?: readonly string[];
  cookieHosts: readonly string[];
  domainCookieHosts: readonly string[];
}

// The export is an untrusted capture, not an authority to grant browser access.
// Select only the adapter's reviewed state before its strict format/account
// validator runs. Never rewrite origins, domains, flags, values or expirations.
export function scopeScrapeyy(input: unknown, scope: ScrapeyyScope): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input) || (input as Record<string, unknown>).format !== 'scrapeyy-session') return input;
  const s = object(input);
  requireThat(s.version === 1 && Buffer.byteLength(JSON.stringify(s)) <= 10 * 1024 * 1024, 'state_invalid');
  const origins = array(s.origins, 512).map(origin => {
    requireThat(typeof origin === 'string' && origin.length <= 2048, 'state_invalid');
    let url: URL;
    try { url = new URL(origin); } catch { requireThat(false, 'state_invalid'); }
    requireThat(['https:', 'http:'].includes(url.protocol) && url.origin === origin, 'state_invalid');
    return origin;
  });
  requireThat(new Set(origins).size === origins.length, 'state_invalid');
  const retainedOrigins = origins.filter(origin => scope.origins.includes(origin));
  requireThat(retainedOrigins.length > 0, 'state_invalid');
  const storage = array(s.storage, 512).map(object).filter(entry => {
    requireThat(typeof entry.origin === 'string', 'state_invalid');
    return (scope.storageOrigins ?? scope.origins).includes(entry.origin);
  });
  requireThat(storage.every(entry => retainedOrigins.includes(String(entry.origin))) &&
    new Set(storage.map(entry => entry.origin)).size === storage.length, 'state_invalid');
  const cookies = array(s.cookies, 5000).map(object).filter(cookie => {
    requireThat(typeof cookie.domain === 'string' && typeof cookie.hostOnly === 'boolean', 'state_invalid');
    const host = cookie.domain.replace(/^\./, '');
    return scope.cookieHosts.includes(host) || !cookie.hostOnly && scope.domainCookieHosts.includes(host);
  });
  requireThat(new Set(cookies.map(cookie => JSON.stringify([cookie.name,
    (cookie.hostOnly ? '' : '.') + String(cookie.domain).replace(/^\./, ''), cookie.path]))).size === cookies.length, 'state_invalid');
  // Drop export-only metadata too; it can contain unrelated URLs or credentials.
  return { format: s.format, version: s.version, createdAt: s.createdAt, source: s.source,
    origins: retainedOrigins, storage, cookies };
}
