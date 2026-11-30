import { parseConfig } from '../config.ts';
import { validateSession } from '../session.ts';
import { sessionClocks } from '../renewal.ts';
import { scrapeyyLenovoSession } from '../scrapeyy-import.ts';
import { ensure } from '../orchestrator/types.ts';
import type { Runtime } from '../orchestrator/types.ts';
import { tlConfig, tlSession } from './threatlocker-contract.ts';
import { rcConfig, rcSession } from './rocketcyber-contract.ts';
import { edrConfig,edrSession,edrExpiry } from './infocyte-contract.ts';
import { adConfig, adSession, adToken } from './autodesk-contract.ts';
import { adRefresh } from './autodesk-auth-contract.ts';
import { bbConfig,bbSession,bbToken } from './bluebeam-contract.ts';
import { scopeScrapeyy } from '../scrapeyy-scope.ts';
import type { ScrapeyyScope } from '../scrapeyy-scope.ts';
import { lenovoImportScope, threatlockerImportScope, rocketcyberImportScope, infocyteImportScope, autodeskImportScope, bluebeamImportScope } from './session-import-scopes.ts';
interface AdapterRegistration { version: string; label: string; ready: boolean; uploadScope: ((config: unknown) => ScrapeyyScope) | null }
export const catalog = {
  lenovo: { version: 'lenovo-orders@0.3.0', label: 'Lenovo Pro US', ready: true, uploadScope: () => lenovoImportScope },
  threatlocker: { version: 'threatlocker-inventory@0.1.0', label: 'ThreatLocker', ready: true, uploadScope: () => threatlockerImportScope },
  rocketcyber: { version: 'rocketcyber-inventory@0.1.0', label: 'RocketCyber', ready: true, uploadScope: () => rocketcyberImportScope },
  infocyte: { version: 'infocyte-inventory@0.1.0',label:'Datto EDR',ready:true, uploadScope: infocyteImportScope },
  bluebeam: {version:'bluebeam-inventory@0.1.0',label:'Bluebeam Admin',ready:true, uploadScope: () => bluebeamImportScope},
  autodesk: { version: 'autodesk-inventory@0.2.0', label: 'Autodesk Admin', ready: true, uploadScope: () => autodeskImportScope },
  synthetic: { version: 'synthetic@1', label: 'Synthetic test', ready: true, uploadScope: null }
} satisfies Record<string, AdapterRegistration>;
export interface ValidatedSession { value: unknown; clocks: Record<string, unknown>; expiresAt: string | null }
export function validateCandidate(runtime: Runtime, config: unknown, value: unknown, allowSynthetic: boolean): ValidatedSession {
  const scope = catalog[runtime.site]?.uploadScope;
  if (scope) value = scopeScrapeyy(value, scope(config));
  if(runtime.site==='bluebeam'){const session=bbSession(value,bbConfig(config)),expiry=session.credentials?bbToken(session).expiresAt:null;return {value:session,clocks:{accessToken:{expiresAt:expiry},refreshToken:{present:!!session.credentials?.refreshToken,expiresAt:null},serverAuthentication:{expiresAt:null}},expiresAt:session.credentials?null:new Date(Date.parse(session.capturedAt)+3600000).toISOString()};}
  if (runtime.site === 'autodesk') {
    const session = adSession(value, adConfig(config)), accessExpiry = adToken(session).expiresAt, refresh = !!adRefresh(session);
    return { value: session, clocks: { accessToken: { expiresAt: accessExpiry }, refreshToken: { present: refresh, expiresAt: null }, serverAuthentication: { expiresAt: null } },
      expiresAt: refresh ? null : session.bootstrap ? new Date(Date.parse(session.capturedAt)+3600000).toISOString() : accessExpiry };
  }
  if(runtime.site==='infocyte'){const session=edrSession(value,edrConfig(config),true),expiresAt=edrExpiry(session);return {value:session,clocks:{providerToken:{expiresAt}},expiresAt};}
  if (runtime.site === 'rocketcyber') {
    const session = rcSession(value, rcConfig(config));
    return { value: session, clocks: { serverAuthentication: { expiresAt: null } }, expiresAt: null };
  }
  if(runtime.site==='threatlocker'){
    const session=tlSession(value,tlConfig(config));
    // Browser retention dates do not establish the server's login deadline.
    const dates=session.storageState.cookies.filter(c=>['ThreatLockerAuthorization','ThreatLockerAuthorizationShared'].includes(String(c.name))).map(c=>Number(c.expires)).filter(v=>v>0);
    return {value:session,clocks:{browserAuthRetention:{expiresAt:dates.length?new Date(Math.min(...dates)*1000).toISOString():null},serverAuthentication:{expiresAt:null}},expiresAt:null};
  }
  if (runtime.site === 'lenovo') {
    const expected = parseConfig(config);
    const session = (value as { format?: string })?.format === 'scrapeyy-session'
      ? scrapeyyLenovoSession(value, expected.customerId) : validateSession(value, expected.customerId);
    ensure(Number.isFinite(Date.parse(session.capturedAt)) && Date.parse(session.capturedAt) <= Date.now() + 300000, 'state_invalid', 400);
    ensure(session.storageState.origins.every(o => !('indexedDB' in o)) && session.storageState.cookies.every(c => !('partitionKey' in c)), 'unsupported_storage', 400);
    const clocks = sessionClocks(session);
    return { value: session, clocks: { ...clocks }, expiresAt: clocks.limitingExpiryAt };
  }
  ensure(runtime.site === 'synthetic' && runtime.tier === 'test' && allowSynthetic, 'adapter_pending');
  const c = config as { account: string }, s = value as { account: string; expiresAt: string | null; authenticated: boolean };
  ensure(s && s.account === c.account, 'account_mismatch', 400);
  ensure(s.expiresAt === null || (typeof s.expiresAt === 'string' && Number.isFinite(Date.parse(s.expiresAt))), 'state_invalid', 400);
  ensure(typeof s.authenticated === 'boolean', 'state_invalid', 400);
  return { value: s, clocks: { synthetic: { expiresAt: s.expiresAt } }, expiresAt: s.expiresAt };
}
