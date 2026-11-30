import { requireThat } from '../errors.ts';
import { array, object } from '../model.ts';
import { uuid } from '../orchestrator/types.ts';

export const RC_ORIGIN = 'https://app.rocketcyber.com';
export const RC_CONTEXT = 'browser-automate:rocketcyber:session:v1';
export const RC_RESULT = 'browser-automate:rocketcyber:inventory:v1';
export const RC_PAGE_SIZE = 100;
export interface RCConfig { schema: 1; accountId: string; tableUserId: string; maxPages: number }
const accountId = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,14}$/.test(v) && Number.isSafeInteger(Number(v));
const deviceId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{16,64}$/.test(v);
const text = (v: unknown, max = 1000): string => { requireThat(typeof v === 'string' && v.length <= max); return v; };
const optionalText = (v: unknown) => v === null ? null : text(v);
const date = (v: unknown): string | null => { if (v === null || v === '') return null; requireThat(typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v))); return v; };

export function rcConfig(input: unknown): RCConfig {
  const c = object(input);
  requireThat(c.schema === 1 && Object.keys(c).every(k => ['schema', 'accountId', 'tableUserId', 'maxPages'].includes(k)) && accountId(c.accountId) && accountId(c.tableUserId) && Number.isSafeInteger(c.maxPages) && Number(c.maxPages) >= 1 && Number(c.maxPages) <= 100, 'configuration_invalid');
  return c as unknown as RCConfig;
}
export function rcUrl(c: RCConfig, page: number) {
  requireThat(Number.isSafeInteger(page) && page >= 1 && page <= c.maxPages, 'incomplete_scope');
  const u = new URL('/devices', RC_ORIGIN);
  for (const [k, v] of Object.entries({ accountId: c.accountId, config: 'true', page: String(page), pageSize: String(RC_PAGE_SIZE), userId: c.tableUserId })) u.searchParams.set(k, v);
  return u.href;
}
export function rcAllowed(url: string, method: string, c: RCConfig) {
  try {
    const u = new URL(url);
    if (method !== 'GET' || u.origin !== RC_ORIGIN || u.username || u.password || u.hash || u.pathname !== '/devices') return false;
    const page = Number(u.searchParams.get('page'));
    if (!Number.isSafeInteger(page) || page < 1 || page > c.maxPages) return false;
    const expected = new URL(rcUrl(c, page));
    return [...u.searchParams].length === 5 && [...expected.searchParams].every(([k, v]) => u.searchParams.getAll(k).length === 1 && u.searchParams.get(k) === v);
  } catch { return false; }
}

export interface RCSession {
  schema: 1; capturedAt: string; accountId: string; locale: string; timezone: string;
  storageState: { cookies: Record<string, unknown>[]; origins: { origin: string; localStorage: { name: string; value: string }[] }[] };
  sessionStorage: { origin: string; values: Record<string, string> }[];
}
function pairs(v: unknown) {
  const result = array(v, 300).map(v => { const p = object(v); return { name: text(p.name, 500), value: text(p.value, 200000) }; });
  requireThat(new Set(result.map(p => p.name)).size === result.length, 'state_invalid'); return result;
}
export function rcSession(input: unknown, c: RCConfig): RCSession {
  let s = object(input);
  if (s.format === 'scrapeyy-session') {
    const origins = array(s.origins, 2), storage = array(s.storage, 1).map(object), source = object(s.source);
    // An API origin listed as a related origin carries no KaseyaOne state into this collector.
    requireThat(s.version === 1 && origins.includes(RC_ORIGIN) && origins.every(o => [RC_ORIGIN, 'https://portal-api.one.kaseya.com'].includes(String(o))) && new Set(origins).size === origins.length, 'state_invalid');
    requireThat(storage.length === 1 && storage[0].origin === RC_ORIGIN && !('indexedDB' in storage[0]), 'state_invalid');
    const same: Record<string, string | undefined> = { no_restriction: 'None', lax: 'Lax', strict: 'Strict', unspecified: undefined };
    const cookies = array(s.cookies, 300).map(v => {
      const p = object(v), host = String(p.domain).replace(/^\./, '');
      requireThat(typeof p.hostOnly === 'boolean' && typeof p.domain === 'string' && (p.partitionKey == null) && !p.firstPartyDomain && typeof p.session === 'boolean' && typeof p.sameSite === 'string' && Object.hasOwn(same, p.sameSite), 'state_invalid');
      // Ignore unrelated parent Kaseya analytics cookies without widening their scope.
      if (host === 'kaseya.com' && !p.hostOnly) return null;
      requireThat(host === 'app.rocketcyber.com' || host === 'rocketcyber.com' && !p.hostOnly, 'state_invalid');
      return { name: p.name, value: p.value, domain: p.hostOnly ? host : '.' + host, path: p.path, secure: p.secure, httpOnly: p.httpOnly, expires: p.session ? -1 : p.expirationDate, sameSite: same[p.sameSite] };
    }).filter(v => v !== null);
    const localStorage = pairs(storage[0].localStorage), ss = pairs(storage[0].sessionStorage);
    s = { schema: 1, capturedAt: s.createdAt, accountId: c.accountId, locale: source.locale, timezone: source.timezone, storageState: { cookies, origins: [{ origin: RC_ORIGIN, localStorage }] }, sessionStorage: [{ origin: RC_ORIGIN, values: Object.fromEntries(ss.map(p => [p.name, p.value])) }] };
  }
  requireThat(s.schema === 1 && s.accountId === c.accountId, 'account_mismatch');
  requireThat(typeof s.capturedAt === 'string' && Number.isFinite(Date.parse(s.capturedAt)) && Date.parse(s.capturedAt) <= Date.now() + 300000 && typeof s.locale === 'string' && s.locale.length < 40 && typeof s.timezone === 'string' && s.timezone.length < 100, 'state_invalid');
  try { new Intl.Locale(s.locale); new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { requireThat(false, 'state_invalid'); }
  const state = object(s.storageState), cookies = array(state.cookies, 300), origins = array(state.origins, 1);
  requireThat(cookies.length > 0, 'state_invalid');
  for (const v of cookies) {
    const p = object(v);
    requireThat(Object.keys(p).every(k => ['name', 'value', 'domain', 'path', 'expires', 'secure', 'httpOnly', 'sameSite'].includes(k)) && ['app.rocketcyber.com', '.app.rocketcyber.com', '.rocketcyber.com'].includes(String(p.domain)) && typeof p.name === 'string' && p.name.length <= 500 && typeof p.value === 'string' && p.value.length <= 100000 && typeof p.path === 'string' && p.path.startsWith('/') && p.path.length <= 2000 && typeof p.secure === 'boolean' && typeof p.httpOnly === 'boolean' && typeof p.expires === 'number' && Number.isFinite(p.expires) && (p.expires === -1 || p.expires > 0 && p.expires <= 253402300799) && (p.sameSite === undefined || ['Lax', 'Strict', 'None'].includes(String(p.sameSite))), 'state_invalid');
  }
  for (const v of origins) { const o = object(v); requireThat(o.origin === RC_ORIGIN && !('indexedDB' in o), 'state_invalid'); pairs(o.localStorage); }
  for (const v of array(s.sessionStorage, 1)) { const o = object(v), values = object(o.values); requireThat(o.origin === RC_ORIGIN && Object.keys(values).length <= 300 && Object.entries(values).every(([k, v]) => k.length <= 500 && typeof v === 'string' && v.length <= 200000), 'state_invalid'); }
  requireThat(Buffer.byteLength(JSON.stringify(s)) <= 2 * 1024 * 1024, 'state_invalid'); return s as unknown as RCSession;
}

// Executed in Chromium with website JavaScript disabled. Only structured page data is returned.
export function rcDocument() {
  const node = document.querySelector('[data-search-table-metadata-value]');
  const rows = [...document.querySelectorAll('tbody tr[id]')].map(row => ({ id: row.id, comments: row.querySelector('td.comments')?.textContent?.trim() ?? null }));
  return { userId: document.querySelector('meta[name="userId"]')?.getAttribute('content') ?? null, tableUserId: document.querySelector('#customResults')?.getAttribute('data-user') ?? null, clientIds: (document.querySelector('#client_id')?.textContent ?? '').split(',').map(v => v.trim()).filter(Boolean), metadata: node ? JSON.parse(node.getAttribute('data-search-table-metadata-value') ?? 'null') : null, rows, login: !!document.querySelector('input[type="password"]') };
}
export interface RCDevice {
  id: string; organizationId: string; organizationName: string; accountPath: string; hostname: string;
  ipv4Address: string | null; macAddress: string | null; operatingSystem: string | null;
  platform: string | null; family: string | null; version: string | null; edition: string | null;
  architecture: string | null; build: string | null; release: string | null;
  agentVersion: string | null; status: string; lastSeen: string | null; createdAt: string | null; comments: string | null;
}
function scopedPath(input: unknown, organizationId: string, c: RCConfig) {
  const path = text(input), ids = path.split('.');
  requireThat(ids.every(accountId) && ids.includes(c.accountId) && ids.at(-1) === organizationId, 'account_mismatch'); return path;
}
function projectDevice(input: unknown, c: RCConfig): RCDevice {
  const d = object(input); requireThat(deviceId(d.id) && accountId(d.organizationId), 'source_schema_invalid');
  const status = text(d.status); requireThat(['online', 'offline', 'unknown'].includes(status));
  return { id: d.id, organizationId: d.organizationId, organizationName: text(d.organizationName), accountPath: scopedPath(d.accountPath, d.organizationId, c), hostname: text(d.hostname), ipv4Address: optionalText(d.ipv4Address), macAddress: optionalText(d.macAddress), operatingSystem: optionalText(d.operatingSystem), platform: optionalText(d.platform), family: optionalText(d.family), version: optionalText(d.version), edition: optionalText(d.edition), architecture: optionalText(d.architecture), build: optionalText(d.build), release: optionalText(d.release), agentVersion: optionalText(d.agentVersion), status, lastSeen: date(d.lastSeen), createdAt: date(d.createdAt), comments: d.comments === null ? null : text(d.comments, 4000) };
}
export function rcPage(input: unknown, c: RCConfig, page: number) {
  const doc = object(input); requireThat(doc.login !== true && typeof doc.userId === 'string' && /^[a-f0-9]{64}$/.test(doc.userId), 'authentication_required');
  requireThat(doc.tableUserId === c.tableUserId, 'account_mismatch');
  const clients = array(doc.clientIds, 10000); requireThat(clients.length > 0 && clients.every(accountId) && new Set(clients).size === clients.length, 'account_mismatch');
  const m = object(doc.metadata), rows = array(m.data, RC_PAGE_SIZE), extras = array(doc.rows, RC_PAGE_SIZE).map(object);
  requireThat(Number.isSafeInteger(m.totalCount) && Number(m.totalCount) > 0 && Number(m.totalCount) <= c.maxPages * RC_PAGE_SIZE && m.currentPage === page && m.totalPages === Math.ceil(Number(m.totalCount) / RC_PAGE_SIZE) && m.dataCount === rows.length && rows.length === Math.min(RC_PAGE_SIZE, Number(m.totalCount) - (page - 1) * RC_PAGE_SIZE) && extras.length === rows.length && new Set(extras.map(r => r.id)).size === extras.length, 'incomplete_scope');
  const devices = rows.map(v => {
    const r = object(v), organizationId = String(r.customerId); requireThat(Number.isSafeInteger(r.customerId) && clients.includes(organizationId), 'account_mismatch');
    const extra = extras.find(d => d.id === r.id); requireThat(extra && extra.comments !== null, 'incomplete_scope');
    return projectDevice({ ...r, organizationId, organizationName: r.customerName, status: r.connectivity, lastSeen: r.lastConnectedAt, comments: extra.comments === '' ? null : extra.comments }, c);
  });
  return { total: Number(m.totalCount), devices, userId: doc.userId, clientIds: [...clients].sort() };
}
export async function rcCollect(c: RCConfig, read: (page: number) => Promise<unknown>, signal: AbortSignal) {
  let identity: string | undefined;
  const pass = async () => {
    const devices: RCDevice[] = []; let total: number | undefined;
    for (let page = 1; page <= c.maxPages; page++) {
      requireThat(!signal.aborted, 'collection_cancelled'); const result = rcPage(await read(page), c, page);
      const binding = JSON.stringify([result.userId, result.clientIds]); requireThat(identity === undefined || identity === binding, 'account_mismatch'); identity = binding;
      requireThat(total === undefined || total === result.total, 'incomplete_scope'); total = result.total; devices.push(...result.devices);
      requireThat(new Set(devices.map(d => d.id)).size === devices.length, 'incomplete_scope');
      if (devices.length === total) return devices;
    }
    requireThat(false, 'incomplete_scope');
  };
  const first = await pass(), second = await pass();
  // Connectivity and last-seen can advance during pagination. Identity and inventory fields must agree.
  const stable = (rows: RCDevice[]) => JSON.stringify(rows.map(({ status, lastSeen, ...d }) => d).sort((a, b) => a.id.localeCompare(b.id)));
  requireThat(stable(first) === stable(second), 'incomplete_scope'); return second;
}
export function rcInventory(input: unknown, c: RCConfig) {
  const r = object(input); requireThat(r.schema === 1 && r.kind === 'rocketcyber_inventory' && r.complete === true && uuid(r.runId));
  requireThat(r.accountId === c.accountId, 'account_mismatch');
  const devices = array(r.devices, c.maxPages * RC_PAGE_SIZE).map(d => projectDevice(d, c));
  requireThat(devices.length > 0 && new Set(devices.map(d => d.id)).size === devices.length, 'incomplete_scope');
  const startedAt = date(r.startedAt), finishedAt = date(r.finishedAt); requireThat(startedAt && finishedAt && Date.parse(finishedAt) >= Date.parse(startedAt));
  return { schema: 1, kind: 'rocketcyber_inventory', runId: r.runId, accountId: c.accountId, complete: true, startedAt, finishedAt, devices };
}
