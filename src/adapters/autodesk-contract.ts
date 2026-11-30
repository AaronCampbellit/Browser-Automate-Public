import { requireThat } from '../errors.ts';
import { array, object } from '../model.ts';

export const AD_ORIGIN = 'https://manage.autodesk.com';
export const AD_CONTEXT = 'browser-automate:autodesk:session:v1';
export const AD_RESULT = 'browser-automate:autodesk:inventory:v1';
export const AD_API = 'https://user-access.uma.autodesk.com';
export const AD_PROFILE = 'https://developer.api.autodesk.com/userprofile/v1/users/@me';
export const AD_CATALOG = 'https://cdn-delivery.autodesk.com/items/PRD/fullitemcatalog.json';
export const AD_CLIENT = 'QFL3EYtuolqmLygpiwOhUPQ8ncD68H50';
export const AD_TOKEN_URL = 'https://developer.api.autodesk.com/authentication/v2/token';
export const AD_AUTH_CONTEXT = 'browser-automate:autodesk:auth-response:v1';
export const AD_AUTH_ORIGINS = [AD_ORIGIN, 'https://idp.auth.autodesk.com', 'https://signin.autodesk.com', 'https://authn.autodesk.com', 'https://accounts.autodesk.com'];
export interface ADConfig { schema: 1; teamId: string; teamName: string; maxPages: number }
export function adConfig(input: unknown): ADConfig {
  const v = object(input);
  requireThat(v.schema === 1 && Object.keys(v).every(k => ['schema','teamId','teamName','maxPages'].includes(k)) &&
    typeof v.teamId === 'string' && /^[1-9][0-9]{0,14}$/.test(v.teamId) &&
    typeof v.teamName === 'string' && v.teamName.trim().length > 0 && v.teamName.length <= 200 &&
    !/[\u0000-\u001f\u007f]/.test(v.teamName) && Number.isSafeInteger(v.maxPages) && Number(v.maxPages) >= 1 && Number(v.maxPages) <= 100,
  'configuration_invalid');
  return { schema: 1, teamId: v.teamId, teamName: v.teamName.trim(), maxPages: Number(v.maxPages) };
}
export interface ADSession {
  schema: 1; capturedAt: string; teamId: string; locale: string; timezone: string;
  storageState: { cookies: Record<string, unknown>[]; origins: { origin: string; localStorage: { name: string; value: string }[] }[] };
  sessionStorage: { origin: string; values: Record<string, string> }[];
  bootstrap?: { cookies: Record<string, unknown>[] };
}
const pairs = (input: unknown) => {
  const result = array(input, 300).map(input => {
    const p = object(input);
    requireThat(Object.keys(p).every(k => ['name','value'].includes(k)) && typeof p.name === 'string' && p.name.length <= 500 &&
      typeof p.value === 'string' && p.value.length <= 1024 * 1024, 'state_invalid');
    return { name: p.name, value: p.value };
  });
  requireThat(new Set(result.map(p => p.name)).size === result.length, 'state_invalid'); return result;
};
export function adSession(input: unknown, c: ADConfig): ADSession {
  let s = object(input);
  if (s.format === 'scrapeyy-session') {
    const origins = array(s.origins, 5);
    if (origins.length > 1) {
      requireThat(origins.includes(AD_ORIGIN) && origins.every(o => AD_AUTH_ORIGINS.includes(String(o))) && new Set(origins).size === origins.length, 'state_invalid');
      const storage = array(s.storage, 5).map(object);
      requireThat(storage.every(o => origins.includes(o.origin) && !('indexedDB' in o)) && new Set(storage.map(o => o.origin)).size === storage.length, 'state_invalid');
      const rawCookies = array(s.cookies, 600).map(object), product = adSession({ ...s, origins: [AD_ORIGIN], storage: storage.filter(o => o.origin === AD_ORIGIN),
        cookies: rawCookies.filter(o => ['.autodesk.com','manage.autodesk.com','.manage.autodesk.com'].includes(String(o.domain))) }, c);
      const cookies = rawCookies.map(p => {
        const host = String(p.domain).replace(/^\./, '');
        requireThat(typeof p.hostOnly === 'boolean' && typeof p.session === 'boolean' && (p.partitionKey === undefined || p.partitionKey === null) && !p.firstPartyDomain &&
          (AD_AUTH_ORIGINS.some(o => new URL(o).hostname === host) || !p.hostOnly && ['autodesk.com','auth.autodesk.com'].includes(host)), 'state_invalid');
        const same: Record<string,string|undefined> = { no_restriction:'None', lax:'Lax', strict:'Strict', unspecified:undefined };
        requireThat(typeof p.sameSite === 'string' && Object.hasOwn(same,p.sameSite), 'state_invalid');
        return { name:p.name, value:p.value, domain:p.hostOnly?host:'.'+host, path:p.path, expires:p.session?-1:p.expirationDate,
          secure:p.secure, httpOnly:p.httpOnly, ...(same[p.sameSite]?{sameSite:same[p.sameSite]}:{}) };
      });
      return adSession({ ...product, bootstrap: { cookies } }, c);
    }
    requireThat(s.version === 1 && array(s.origins, 1).length === 1 && (s.origins as unknown[])[0] === AD_ORIGIN, 'state_invalid');
    const source = object(s.source), storage = array(s.storage, 1).map(object);
    requireThat(storage.length === 1 && storage[0].origin === AD_ORIGIN && !('indexedDB' in storage[0]), 'state_invalid');
    const cookies = array(s.cookies, 300).map(input => {
      const p = object(input);
      requireThat(typeof p.hostOnly === 'boolean' && typeof p.domain === 'string' && typeof p.session === 'boolean' &&
        (p.partitionKey === undefined || p.partitionKey === null) && (p.firstPartyDomain === undefined || p.firstPartyDomain === ''), 'state_invalid');
      const host = p.domain.replace(/^\./, '');
      requireThat(['autodesk.com','manage.autodesk.com'].includes(host) && (!p.hostOnly || host === 'manage.autodesk.com'), 'state_invalid');
      const sameSites: Record<string, string | undefined> = { no_restriction: 'None', lax: 'Lax', strict: 'Strict', unspecified: undefined };
      requireThat(typeof p.sameSite === 'string' && Object.hasOwn(sameSites, p.sameSite), 'state_invalid');
      return { name: p.name, value: p.value, domain: p.hostOnly ? host : '.' + host, path: p.path, expires: p.session ? -1 : p.expirationDate,
        secure: p.secure, httpOnly: p.httpOnly, ...(sameSites[p.sameSite] ? { sameSite: sameSites[p.sameSite] } : {}) };
    });
    const local = pairs(storage[0].localStorage), ss = pairs(storage[0].sessionStorage);
    s = { schema: 1, capturedAt: s.createdAt, teamId: c.teamId, locale: source.locale, timezone: source.timezone,
      storageState: { cookies, origins: [{ origin: AD_ORIGIN, localStorage: local }] },
      sessionStorage: [{ origin: AD_ORIGIN, values: Object.fromEntries(ss.map(p => [p.name, p.value])) }] };
  }
  requireThat(s.schema === 1 && s.teamId === c.teamId, 'account_mismatch');
  requireThat(Object.keys(s).every(k => ['schema','capturedAt','teamId','locale','timezone','storageState','sessionStorage','bootstrap'].includes(k)) &&
    typeof s.capturedAt === 'string' && Number.isFinite(Date.parse(s.capturedAt)) && Date.parse(s.capturedAt) <= Date.now() + 300000 &&
    typeof s.locale === 'string' && s.locale.length < 40 && typeof s.timezone === 'string' && s.timezone.length < 100, 'state_invalid');
  try { new Intl.Locale(s.locale); new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { requireThat(false, 'state_invalid'); }
  const state = object(s.storageState);
  requireThat(Object.keys(state).every(k => ['cookies','origins'].includes(k)), 'state_invalid');
  const cookies = array(state.cookies, 300).map(input => {
    const p = object(input);
    requireThat(Object.keys(p).every(k => ['name','value','domain','path','expires','secure','httpOnly','sameSite'].includes(k)) &&
      ['.autodesk.com','manage.autodesk.com','.manage.autodesk.com'].includes(String(p.domain)) &&
      typeof p.name === 'string' && p.name.length <= 500 && typeof p.value === 'string' && p.value.length <= 100000 &&
      typeof p.path === 'string' && p.path.startsWith('/') && p.path.length <= 2000 && typeof p.secure === 'boolean' && typeof p.httpOnly === 'boolean' &&
      typeof p.expires === 'number' && Number.isFinite(p.expires) && (p.expires === -1 || p.expires > 0 && p.expires <= 253402300799) &&
      (p.sameSite === undefined || ['Lax','Strict','None'].includes(String(p.sameSite))), 'state_invalid'); return p;
  });
  requireThat(new Set(cookies.map(p => JSON.stringify([p.name,p.domain,p.path]))).size === cookies.length, 'state_invalid');
  const origins = array(state.origins, 1).map(input => {
    const p = object(input); requireThat(p.origin === AD_ORIGIN && Object.keys(p).every(k => ['origin','localStorage'].includes(k)), 'state_invalid');
    return { origin: AD_ORIGIN, localStorage: pairs(p.localStorage) };
  });
  const ss = array(s.sessionStorage, 1).map(input => {
    const p = object(input), values = object(p.values);
    requireThat(p.origin === AD_ORIGIN && Object.keys(p).every(k => ['origin','values'].includes(k)) && Object.keys(values).length <= 300 &&
      Object.entries(values).every(([k,v]) => k.length <= 500 && typeof v === 'string' && v.length <= 1024 * 1024), 'state_invalid');
    return { origin: AD_ORIGIN, values: values as Record<string, string> };
  });
  requireThat(ss.length === 1 && Buffer.byteLength(JSON.stringify(s)) <= 4 * 1024 * 1024, 'state_invalid');
  const session: ADSession = { schema: 1, capturedAt: s.capturedAt, teamId: c.teamId, locale: s.locale, timezone: s.timezone,
    storageState: { cookies, origins }, sessionStorage: ss };
  if (s.bootstrap !== undefined) {
    const b = object(s.bootstrap), source = array(b.cookies,600).map(object);
    requireThat(Object.keys(b).length === 1 && Date.now()-Date.parse(session.capturedAt) < 3600000 && Buffer.byteLength(JSON.stringify(b)) <= 1024*1024, 'state_invalid');
    requireThat(source.every(p => Object.keys(p).every(k => ['name','value','domain','path','expires','secure','httpOnly','sameSite'].includes(k)) &&
      (AD_AUTH_ORIGINS.some(o => [new URL(o).hostname,'.'+new URL(o).hostname].includes(String(p.domain))) || ['.autodesk.com','.auth.autodesk.com'].includes(String(p.domain))) &&
      typeof p.name==='string' && p.name.length<=500 && typeof p.value==='string' && p.value.length<=100000 && typeof p.path==='string' && p.path.startsWith('/') && p.path.length<=2000 &&
      typeof p.expires==='number' && Number.isFinite(p.expires) && (p.expires===-1 || p.expires>0&&p.expires<=253402300799) && typeof p.secure==='boolean' && typeof p.httpOnly==='boolean' &&
      (p.sameSite===undefined || ['Lax','Strict','None'].includes(String(p.sameSite)))) && new Set(source.map(p=>JSON.stringify([p.name,p.domain,p.path]))).size===source.length, 'state_invalid');
    session.bootstrap = { cookies: source };
  }
  adToken(session); return session;
}
export function adToken(s: ADSession): { token: string; userId: string; expiresAt: string } {
  const caches = Object.entries(s.sessionStorage[0].values).filter(([k]) => k.startsWith('@@authspasdk@@::'));
  requireThat(caches.length === 1, 'state_invalid');
  try {
    const cache = object(JSON.parse(caches[0][1])), body = object(cache.body);
    requireThat(typeof body.access_token === 'string' && body.access_token.length <= 32000 && body.access_token.split('.').length === 3 &&
      Number.isSafeInteger(cache.expiresAt) && Number(cache.expiresAt) > 0, 'state_invalid');
    const claims = object(JSON.parse(Buffer.from(body.access_token.split('.')[1], 'base64url').toString()));
    requireThat(typeof claims.userid === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(claims.userid) &&
      Number.isSafeInteger(claims.exp) && Number(claims.exp) > 0 && Number(claims.exp) <= 253402300799, 'state_invalid');
    // Claims only bind the candidate and expose its deadline. Live account reads establish access.
    return { token: body.access_token, userId: claims.userid, expiresAt: new Date(Math.min(Number(cache.expiresAt), Number(claims.exp)) * 1000).toISOString() };
  } catch { requireThat(false, 'state_invalid'); }
}
const str = (v: unknown, max = 500): string => {
  requireThat(typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v)); return v;
};
const id = (v: unknown): string => { const s = str(v); requireThat(s.length > 0 && !/[/?#\s]/.test(s)); return s; };
const count = (v: unknown): number => { requireThat(Number.isSafeInteger(v) && Number(v) >= 0); return Number(v); };
const date = (v: unknown): string | null => { if (v == null) return null; const s = str(v, 100); requireThat(Number.isFinite(Date.parse(s))); return s; };
const unique = <T>(rows: T[], key: (v: T) => string): T[] => { requireThat(new Set(rows.map(key)).size === rows.length, 'incomplete_scope'); return rows; };
export function adTeamsPath(userId: string, cursor?: string): string {
  return `/api/v1/apigee/users/${encodeURIComponent(id(userId))}/teams?limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`;
}
export function adUsersPath(c: ADConfig, page: number): string {
  requireThat(Number.isSafeInteger(page) && page >= 0 && page < c.maxPages, 'incomplete_scope');
  return `/api/v0/apigee/teams/${c.teamId}/users?limit=100&offset=${page * 100}&sort=%2BfirstName&includeGuests=true&includeAssignments=true`;
}
export function adPoolsPath(c: ADConfig): string {
  return `/api/v1/teams/urn:adsk.aum:prd:tenant.oxygenId:${c.teamId}/seatpools?includeServicePlans=true&includeEpsPool=true`;
}
export function adAllowed(raw: string, method: string, c: ADConfig, userId: string): boolean {
  try {
    const u = new URL(raw); if (u.username || u.password || u.hash || method !== 'GET') return false;
    if ([AD_ORIGIN + '/uma/user-list/users', AD_PROFILE, AD_CATALOG].includes(raw)) return true;
    if (u.origin !== AD_API) return false;
    if (raw === AD_API + adPoolsPath(c)) return true;
    if (u.pathname === `/api/v1/apigee/users/${encodeURIComponent(userId)}/teams`) {
      const cursor = u.searchParams.get('cursor');
      return (!cursor || cursor.length <= 2000) && raw === AD_API + adTeamsPath(userId, cursor ?? undefined);
    }
    const page = Number(u.searchParams.get('offset')) / 100;
    return raw === AD_API + adUsersPath(c, page);
  } catch { return false; }
}
export interface ADAssignment { poolKey: string; poolType: string; source: 'direct' | 'group'; groupId: string | null }
export interface ADUser { id: string; email: string; firstName: string; lastName: string; role: string; guest: boolean; synced: boolean | null; assignments: ADAssignment[] }
export interface ADProduct {
  poolKey: string; poolType: string; productCode: string; productName: string | null; purchased: number | null; assigned: number | null;
  subscriptions: { id: string; seats: number | null; startDate: string | null; endDate: string | null; hardEndDate: string | null; disabled: boolean | null }[];
}
export interface ADInventory {
  schema: 1; kind: 'autodesk_inventory'; teamId: string; teamName: string; userId: string; adminRole: string;
  startedAt: string; finishedAt: string; complete: true; users: ADUser[]; products: ADProduct[];
  unlistedAssignmentPools: { poolKey: string; poolType: string }[];
}
export function adIdentity(input: unknown, userId: string): void {
  const p = object(input); requireThat(p.userId === userId && typeof p.emailId === 'string' && p.emailId.length > 0, 'account_mismatch');
}
export function adUsersPage(input: unknown, c: ADConfig, page: number): { total: number; users: ADUser[] } {
  const v = object(input), p = object(v.pagination), total = count(p.totalResults);
  requireThat(total <= c.maxPages * 100 && p.limit === 100 && p.offset === page * 100 && page * 100 <= total, 'incomplete_scope');
  const rows = array(v.users, 100);
  requireThat(rows.length === Math.min(100, total - page * 100) &&
    (page * 100 + rows.length < total ? typeof p.nextUrl === 'string' && p.nextUrl.length > 0 : p.nextUrl == null), 'incomplete_scope');
  const users = rows.map(input => {
    const v = object(input); requireThat(typeof v.guest === 'boolean');
    const assignments: ADAssignment[] = [];
    for (const [field, source] of [['assignments','direct'],['groupAssignments','group']] as const) {
      for (const input of array(v[field], 2000)) {
        const a = object(input), pool = object(a.pool);
        assignments.push({ poolKey: id(pool.key), poolType: id(pool.type), source, groupId: a.groupId == null ? null : id(a.groupId) });
      }
    }
    unique(assignments, a => JSON.stringify([a.poolType,a.poolKey,a.source,a.groupId]));
    return { id: id(v.oxygenId), email: str(v.email), firstName: str(v.firstName), lastName: str(v.lastName), role: id(v.role), guest: v.guest,
      synced: typeof v.synced === 'boolean' ? v.synced : null, assignments: assignments.sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) };
  });
  return { total, users: unique(users, u => u.id) };
}
export function adProducts(input: unknown, catalog: unknown): ADProduct[] {
  const names = new Map<string, string>();
  for (const input of array(catalog, 20000)) {
    const v = object(input), item = object(v.itemData);
    const code = str(item.itemCode), name = str(item.itemName);
    names.set(code, name);
  }
  const root = object(input);
  requireThat(Object.keys(root).every(k => ['results','servicePlans'].includes(k)), 'incomplete_scope');
  const products = array(root.results, 2000).map(input => {
    const v = object(input), pool = object(v.pool), offering = object(v.offering), seats = object(v.seats);
    const code = id(offering.plc), subscriptions = array(v.subscriptions, 10000).map(input => {
      const s = object(input);
      return { id: id(s.id), seats: s.seats == null ? null : count(s.seats), startDate: date(s.startDate), endDate: date(s.endDate), hardEndDate: date(s.hardEndDate),
        disabled: typeof s.disabled === 'boolean' ? s.disabled : null };
    });
    unique(subscriptions, s => s.id); subscriptions.sort((a,b) => a.id.localeCompare(b.id));
    return { poolKey: id(pool.key), poolType: id(pool.type), productCode: code, productName: names.get(code) ?? null,
      purchased: seats.purchased == null ? null : count(seats.purchased), assigned: seats.assigned == null ? null : count(seats.assigned), subscriptions };
  });
  return unique(products, p => JSON.stringify([p.poolType,p.poolKey])).sort((a,b) => a.poolKey.localeCompare(b.poolKey));
}
export type ADRead = (url: string) => Promise<unknown>;
export async function adCollect(c: ADConfig, read: ADRead, userId: string, signal: AbortSignal): Promise<ADInventory> {
  const startedAt = new Date().toISOString();
  const team = async () => {
    adIdentity(await read(AD_PROFILE), userId);
    const seen = new Set<string>(), cursors = new Set<string>(); let cursor: string | undefined, match: { role: string } | undefined;
    for (let page = 0; page < c.maxPages; page++) {
      requireThat(!signal.aborted, 'collection_cancelled');
      const v = object(await read(AD_API + adTeamsPath(userId, cursor))), p = object(v.pagination);
      requireThat(p.limit === 1000 && Object.keys(p).every(k => ['limit','nextCursor'].includes(k)), 'incomplete_scope');
      for (const input of array(v.tenants, 1000)) {
        const t = object(input), tid = id(t.oxygenId);
        requireThat(!seen.has(tid), 'incomplete_scope'); seen.add(tid);
        if (tid === c.teamId) {
          requireThat(t.alias === c.teamName && t.contextId === `urn:adsk.aum:prd:tenant.oxygenId:${c.teamId}`, 'account_mismatch');
          const role = object(t.tenantUser).role;
          requireThat(role === 'primaryadmin' || role === 'secondaryadmin', 'permission_denied'); match = { role };
        }
      }
      if (p.nextCursor == null) { requireThat(match, 'account_mismatch'); return match.role; }
      cursor = str(p.nextCursor, 2000); requireThat(cursor && !cursors.has(cursor), 'incomplete_scope'); cursors.add(cursor);
    }
    requireThat(false, 'incomplete_scope');
  };
  const adminRole = await team(), catalog = await read(AD_CATALOG);
  const pass = async () => {
    const products = adProducts(await read(AD_API + adPoolsPath(c)), catalog), users: ADUser[] = []; let total: number | undefined;
    for (let page = 0; page < c.maxPages; page++) {
      requireThat(!signal.aborted, 'collection_cancelled');
      const result = adUsersPage(await read(AD_API + adUsersPath(c, page)), c, page);
      requireThat(total === undefined || total === result.total, 'incomplete_scope'); total = result.total;
      users.push(...result.users); unique(users, u => u.id);
      if (users.length === total) return { users: users.sort((a,b) => a.id.localeCompare(b.id)), products };
    }
    requireThat(false, 'incomplete_scope');
  };
  const first = await pass(), second = await pass();
  requireThat(JSON.stringify(first) === JSON.stringify(second), 'incomplete_scope');
  requireThat(await team() === adminRole, 'account_mismatch');
  requireThat(!signal.aborted, 'collection_cancelled');
  const known = new Set(second.products.map(p => JSON.stringify([p.poolType,p.poolKey]))), missing = new Map<string,{poolKey:string;poolType:string}>();
  for (const u of second.users) for (const a of u.assignments) {
    const key = JSON.stringify([a.poolType,a.poolKey]); if (!known.has(key)) missing.set(key, { poolKey: a.poolKey, poolType: a.poolType });
  }
  return { schema: 1, kind: 'autodesk_inventory', teamId: c.teamId, teamName: c.teamName, userId, adminRole,
    startedAt, finishedAt: new Date().toISOString(), complete: true, ...second, unlistedAssignmentPools: [...missing.values()].sort((a,b) => a.poolKey.localeCompare(b.poolKey)) };
}
export function adInventory(input: unknown, c: ADConfig): ADInventory {
  const v = object(input);
  requireThat(v.schema === 1 && v.kind === 'autodesk_inventory' && v.complete === true && v.teamId === c.teamId && v.teamName === c.teamName, 'account_mismatch');
  requireThat(v.adminRole === 'primaryadmin' || v.adminRole === 'secondaryadmin', 'permission_denied');
  const startedAt = date(v.startedAt), finishedAt = date(v.finishedAt);
  requireThat(startedAt && finishedAt && Date.parse(finishedAt) >= Date.parse(startedAt) && Date.parse(finishedAt) <= Date.now() + 300000);
  const rawUsers = array(v.users, c.maxPages * 100).map(object), users: ADUser[] = [];
  for (let start = 0; start < Math.max(1, rawUsers.length); start += 100) {
    const rows = rawUsers.slice(start, start + 100).map(u => ({ ...u, oxygenId: u.id,
      assignments: array(u.assignments, 4000).map(object).filter(a => a.source === 'direct').map(a => ({ pool: { key: a.poolKey, type: a.poolType }, groupId: a.groupId })),
      groupAssignments: array(u.assignments, 4000).map(object).filter(a => a.source === 'group').map(a => ({ pool: { key: a.poolKey, type: a.poolType }, groupId: a.groupId })) }));
    for (const u of rawUsers.slice(start, start + 100)) requireThat(array(u.assignments, 4000).every(a => ['direct','group'].includes(String(object(a).source))));
    users.push(...adUsersPage({ users: rows, pagination: { limit: 100, offset: start, totalResults: rawUsers.length, ...(start + 100 < rawUsers.length ? { nextUrl: 'bounded-next-page' } : {}) } }, c, start / 100).users);
  }
  unique(users, u => u.id);
  const savedProducts = array(v.products, 2000).map(object);
  const products = adProducts({ results: savedProducts.map(p => ({ pool: { key: p.poolKey, type: p.poolType }, offering: { plc: p.productCode },
    seats: { purchased: p.purchased, assigned: p.assigned }, subscriptions: p.subscriptions })) }, savedProducts.map(p => ({ itemData: { itemCode: p.productCode, itemName: p.productName ?? '' } })));
  products.forEach(p => { if (p.productName === '') p.productName = null; });
  const known = new Set(products.map(p => JSON.stringify([p.poolType,p.poolKey]))), missing = new Map<string,{poolKey:string;poolType:string}>();
  for (const u of users) for (const a of u.assignments) {
    const key = JSON.stringify([a.poolType,a.poolKey]); if (!known.has(key)) missing.set(key, { poolKey: a.poolKey, poolType: a.poolType });
  }
  const unlistedAssignmentPools = [...missing.values()].sort((a,b) => a.poolKey.localeCompare(b.poolKey));
  requireThat(JSON.stringify(v.unlistedAssignmentPools) === JSON.stringify(unlistedAssignmentPools), 'incomplete_scope');
  return { schema: 1, kind: 'autodesk_inventory', teamId: c.teamId, teamName: c.teamName, userId: id(v.userId), adminRole: v.adminRole,
    startedAt, finishedAt, complete: true, users, products, unlistedAssignmentPools };
}
