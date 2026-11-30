import { requireThat } from '../errors.ts';
import { array, object } from '../model.ts';
import {failureDiagnostics} from '../diagnostics.ts';
import { rcConfig, RC_ORIGIN } from './rocketcyber-contract.ts';
import type { RCConfig } from './rocketcyber-contract.ts';

export const K1_UI = 'https://one.kaseya.com';
export const K1_API = 'https://portal-api.one.kaseya.com';
export const K1_CONTEXT = 'browser-automate:kaseyaone:session:v1';
export const K1_ISSUANCE = 'browser-automate:kaseyaone:issuance:v1';
export interface K1Issuance { state: 'unsent' | 'submitted' | 'response_saved'; finalized: boolean; status?: number; body?: string; candidate?: K1Session }
export const K1_DIAGNOSTICS = 'browser-automate:kaseyaone:diagnostics:v1';
export function k1Diagnostics(input:unknown):Record<string,unknown>&{blocked:Record<string,number>;pageErrors:number;callbackProblem:string}{
  const v=input&&typeof input==='object'&&!Array.isArray(input)?input as Record<string,unknown>:{},blocked=v.blocked&&typeof v.blocked==='object'&&!Array.isArray(v.blocked)?v.blocked as Record<string,unknown>:{};
  const counts=Object.fromEntries(['kaseyaone','rocketcyber','cdn','other','authForm','authorize','callback','asset'].map(k=>[k,Number.isSafeInteger(blocked[k])&&Number(blocked[k])>=0?Math.min(Number(blocked[k]),10000):0]));
  return {...failureDiagnostics(v),stage:['browser_start','identity','product_sso'].includes(String(v.stage))?String(v.stage):'unknown',ssoButtonFound:v.ssoButtonFound===true,ssoFormFound:v.ssoFormFound===true,authorizationStarted:v.authorizationStarted===true,authorizationAccepted:v.authorizationAccepted===true,callbackSubmitted:v.callbackSubmitted===true,callbackProblem:['unexpected_method','unexpected_fields','missing_body','missing_code','state_mismatch','authorization_missing','duplicate','provider_error','none'].includes(String(v.callbackProblem))?String(v.callbackProblem):'none',pageErrors:Number.isSafeInteger(v.pageErrors)?Math.max(0,Math.min(Number(v.pageErrors),10000)):0,blocked:counts};
}
export interface K1Config { schema: 1; organizationId: string; userEmail: string }
export interface K1Session {
  schema: 1; capturedAt: string; locale: string; timezone: string;
  storageState: { cookies: Record<string, unknown>[]; origins: { origin: string; localStorage: { name: string; value: string }[] }[] };
  sessionStorage: { origin: string; values: Record<string, string> }[];
}
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
export function k1Config(input: unknown): K1Config {
  const c = object(input);
  requireThat(c.schema === 1 && Object.keys(c).every(k => ['schema', 'organizationId', 'userEmail'].includes(k)) && id(c.organizationId) && typeof c.userEmail === 'string' && /^[^\s@]{1,200}@[^\s@]{1,200}$/.test(c.userEmail), 'configuration_invalid');
  return { schema: 1, organizationId: c.organizationId.toLowerCase(), userEmail: c.userEmail.toLowerCase() };
}
const scopedDomain = (v: unknown) => ['one.kaseya.com', '.one.kaseya.com', 'portal-api.one.kaseya.com', '.portal-api.one.kaseya.com'].includes(String(v));
export const k1Cookie = (v: Record<string, unknown>) => scopedDomain(v.domain);
function pairs(input: unknown) {
  const values = array(input, 300).map(v => {
    const p = object(v); requireThat(typeof p.name === 'string' && p.name.length <= 500 && typeof p.value === 'string' && p.value.length <= 200000, 'state_invalid');
    return { name: p.name, value: p.value };
  });
  requireThat(new Set(values.map(p => p.name)).size === values.length, 'state_invalid'); return values;
}
export function k1Auth(session: K1Session) {
  let value: unknown;
  try { value = JSON.parse(session.storageState.origins.find(o => o.origin === K1_UI)?.localStorage.find(p => p.name === 'auth_data')?.value ?? ''); } catch { requireThat(false, 'state_invalid'); }
  const a = object(value);
  requireThat(['accessToken', 'refreshToken'].every(k => typeof a[k] === 'string' && a[k].length > 0 && a[k].length <= 32000) && ['expirationAccessTokenDate', 'expirationRefreshTokenDate'].every(k => typeof a[k] === 'string' && Number.isFinite(Date.parse(a[k]))), 'state_invalid');
  return a as { accessToken: string; refreshToken: string; expirationAccessTokenDate: string; expirationRefreshTokenDate: string };
}
export function k1Session(input: unknown): K1Session {
  let s = object(input);
  if (s.format === 'scrapeyy-session') {
    const origins = array(s.origins, 2), source = object(s.source), storage = array(s.storage, 2).map(object);
    requireThat(s.version === 1 && origins.includes(K1_UI) && origins.every(o => [K1_UI, K1_API].includes(String(o))) && new Set(origins).size === origins.length, 'state_invalid');
    const same: Record<string, string | undefined> = { no_restriction: 'None', lax: 'Lax', strict: 'Strict', unspecified: undefined };
    const cookies = array(s.cookies, 300).map(v => {
      const p = object(v), host = String(p.domain).replace(/^\./, '');
      requireThat(typeof p.hostOnly === 'boolean' && typeof p.session === 'boolean' && p.partitionKey == null && !p.firstPartyDomain && Object.hasOwn(same, String(p.sameSite)), 'state_invalid');
      // Parent-domain analytics are not authentication material for this connection.
      if (host === 'kaseya.com' && !p.hostOnly) return null;
      requireThat(['one.kaseya.com', 'portal-api.one.kaseya.com'].includes(host), 'state_invalid');
      return { name: p.name, value: p.value, domain: p.hostOnly ? host : '.' + host, path: p.path, expires: p.session ? -1 : p.expirationDate, secure: p.secure, httpOnly: p.httpOnly, ...(same[String(p.sameSite)] ? { sameSite: same[String(p.sameSite)] } : {}) };
    }).filter(v => v !== null);
    s = { schema: 1, capturedAt: s.createdAt, locale: source.locale, timezone: source.timezone, storageState: { cookies, origins: storage.map(o => { requireThat(!('indexedDB' in o), 'state_invalid'); return { origin: o.origin, localStorage: pairs(o.localStorage) }; }) }, sessionStorage: storage.map(o => ({ origin: o.origin, values: Object.fromEntries(pairs(o.sessionStorage).map(p => [p.name, p.value])) })) };
  }
  requireThat(s.schema === 1 && Object.keys(s).every(k => ['schema', 'capturedAt', 'locale', 'timezone', 'storageState', 'sessionStorage'].includes(k)), 'state_invalid');
  requireThat(typeof s.capturedAt === 'string' && Number.isFinite(Date.parse(s.capturedAt)) && Date.parse(s.capturedAt) <= Date.now() + 300000 && typeof s.locale === 'string' && s.locale.length < 40 && typeof s.timezone === 'string' && s.timezone.length < 100, 'state_invalid');
  try { new Intl.Locale(s.locale); new Intl.DateTimeFormat('en', { timeZone: s.timezone }); } catch { requireThat(false, 'state_invalid'); }
  const state = object(s.storageState);
  requireThat(Object.keys(state).every(k => ['cookies', 'origins'].includes(k)), 'state_invalid');
  const cookies = array(state.cookies, 300).map(v => {
    const p = object(v);
    requireThat(Object.keys(p).every(k => ['name', 'value', 'domain', 'path', 'expires', 'secure', 'httpOnly', 'sameSite'].includes(k)) && scopedDomain(p.domain) && typeof p.name === 'string' && p.name.length <= 500 && typeof p.value === 'string' && p.value.length <= 100000 && typeof p.path === 'string' && p.path.startsWith('/') && p.path.length <= 2000 && typeof p.secure === 'boolean' && typeof p.httpOnly === 'boolean' && typeof p.expires === 'number' && Number.isFinite(p.expires) && (p.expires === -1 || p.expires > 0 && p.expires <= 253402300799) && (p.sameSite === undefined || ['Lax', 'Strict', 'None'].includes(String(p.sameSite))), 'state_invalid');
    return p;
  });
  const origins = array(state.origins, 2).map(v => { const o = object(v); requireThat([K1_UI, K1_API].includes(String(o.origin)) && Object.keys(o).every(k => ['origin', 'localStorage'].includes(k)), 'state_invalid'); return { origin: String(o.origin), localStorage: pairs(o.localStorage) }; });
  requireThat(new Set(origins.map(o => o.origin)).size === origins.length, 'state_invalid');
  const sessionStorage = array(s.sessionStorage, 2).map(v => { const o = object(v), values = object(o.values); requireThat([K1_UI, K1_API].includes(String(o.origin)) && Object.keys(values).length <= 300 && Object.entries(values).every(([k, v]) => k.length <= 500 && typeof v === 'string' && v.length <= 200000), 'state_invalid'); return { origin: String(o.origin), values: values as Record<string, string> }; });
  requireThat(new Set(sessionStorage.map(o => o.origin)).size === sessionStorage.length, 'state_invalid');
  const result = { schema: 1 as const, capturedAt: s.capturedAt, locale: s.locale, timezone: s.timezone, storageState: { cookies, origins }, sessionStorage };
  requireThat(Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024, 'state_invalid'); k1Auth(result); return result;
}
export function k1Identity(value: unknown, expected: K1Config) {
  const v = object(value);
  requireThat(String(v.organizationId).toLowerCase() === expected.organizationId && typeof v.userEmail === 'string' && v.userEmail.toLowerCase() === expected.userEmail && id(v.userId), 'account_mismatch');
}

// A recovery context can authorize exactly one product redirect and matching form_post.
// Normal product collectors never receive this policy or KaseyaOne credentials.
export class K1Policy {
  refreshes = 0; authorization: Record<string, string> | null = null; authorized = false; callback = false;
  callbackProblem='none';
  target: RCConfig | null;
  constructor(target: unknown = null) { this.target = target ? rcConfig(target) : null; }
  allow(url: string, method: string, type: string, body: string | null = null): boolean {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:' || u.username || u.password || u.hash) return false;
      if (u.origin === K1_UI && method === 'GET') {
        if (u.pathname === '/connect/authorize') {
          if (!this.target || this.authorization) return false;
          const p = Object.fromEntries(u.searchParams);
          if (Object.keys(p).sort().join(',') !== 'client_id,redirect_uri,response_mode,response_type,scope,state' || [...u.searchParams].length !== 6 || p.redirect_uri !== RC_ORIGIN + '/user/auth/it_complete/callback' || p.response_type !== 'code' || p.response_mode !== 'form_post' || !p.client_id || !p.state || Object.values(p).some(v => v.length > 2000)) return false;
          this.authorization = p; return true;
        }
        return ['/', '/dashboard', '/login'].includes(u.pathname) && type === 'document' || ['script', 'stylesheet', 'font', 'image'].includes(type) && /^\/[a-zA-Z0-9_./-]+\.(?:js|css|woff2?|ttf|svg|png|ico)$/.test(u.pathname) || type === 'fetch' && /^\/assets\/[a-zA-Z0-9_./-]+\.json$/.test(u.pathname);
      }
      if (u.origin === K1_API) {
        const read = ['/api/v2/user-info', '/api/v1/login/status', '/api/v1/user/theme-settings', '/api/v1/user/menu-settings/state'].includes(u.pathname) && !u.search;
        const connectRead = this.authorization && (u.pathname === `/api/v2/connect/${this.authorization.client_id}/tenants` || new RegExp('^/api/v1/connect/' + this.authorization.client_id.replace(/[^a-zA-Z0-9_-]/g, '') + '/tenants/[a-zA-Z0-9_-]+$').test(u.pathname));
        if (method === 'GET' && (read || connectRead)) return true;
        if (method === 'OPTIONS') return read || !!connectRead || ['/api/v1/refresh-token', '/api/v1/connect/authorize'].includes(u.pathname) && !u.search;
        if (method !== 'POST' || u.search) return false;
        const v = object(JSON.parse(body ?? ''));
        if (u.pathname === '/api/v1/refresh-token' && Object.keys(v).join(',') === 'refreshToken' && typeof v.refreshToken === 'string' && v.refreshToken.length > 0 && v.refreshToken.length < 32000 && this.refreshes === 0) { this.refreshes++; return true; }
        const a = this.authorization;
        if (u.pathname !== '/api/v1/connect/authorize' || !a || this.authorized || Object.keys(v).sort().join(',') !== 'clientId,nonce,productTenantMappingId,redirectUri,responseMode,responseType,scope,state') return false;
        if (v.clientId !== a.client_id || v.redirectUri !== a.redirect_uri || v.responseMode !== a.response_mode || v.responseType !== a.response_type || v.scope !== a.scope || v.state !== a.state || !(v.nonce===null || typeof v.nonce==='string'&&v.nonce.length<=2000) || typeof v.productTenantMappingId !== 'string' || v.productTenantMappingId.length > 200) return false;
        this.authorized = true; return true;
      }
      if (this.target && u.origin === RC_ORIGIN) {
        if(u.pathname==='/user/auth/it_complete/callback'){
          const p=new URLSearchParams(body??''),v=Object.fromEntries(p);
          const keys=Object.keys(v).sort().join(','),shape=(keys==='code,state'&&[...p].length===2)||(keys==='code,error,state'&&[...p].length===3&&v.error==='');
          this.callbackProblem=method!=='POST'||!!u.search?'unexpected_method':!this.authorized?'authorization_missing':this.callback?'duplicate':body===null?'missing_body':v.error||p.has('error_description')?'provider_error':!shape?'unexpected_fields':v.state!==this.authorization?.state?'state_mismatch':!v.code||v.code.length>=16000?'missing_code':'none';
          if(this.callbackProblem!=='none')return false;
        }
        if (method === 'GET') return type === 'document' && ['/', '/users/sign_in', '/user/sign_in', '/user/auth/it_complete/callback'].includes(u.pathname) && !u.search || ['script', 'stylesheet', 'font', 'image'].includes(type) && /^\/(?:assets|packs)\/[a-zA-Z0-9_./-]+$/.test(u.pathname);
        if (method !== 'POST' || u.search) return false;
        const p = new URLSearchParams(body ?? ''), v = Object.fromEntries(p);
        if (u.pathname === '/user/auth/it_complete' && !this.authorization) return [...p].length === 2 && Object.keys(v).sort().join(',') === 'authenticity_token,state' && Object.values(v).every(v => v.length > 0 && v.length < 2000);
        if (u.pathname === '/user/auth/it_complete/callback' && this.callbackProblem==='none') { this.callback = true; return true; }
      }
      return false;
    } catch { return false; }
  }
}
