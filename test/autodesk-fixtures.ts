import { AD_ORIGIN, AD_API, AD_PROFILE, AD_CATALOG, AD_CLIENT, adSession } from '../src/adapters/autodesk-contract.ts';
export const adFixtureConfig = { schema: 1 as const, teamId: '1002', teamName: 'Example Architecture', maxPages: 10 };
export const adFixtureUserId = 'INVENTEDADMIN';
export function adFixtureExport() {
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const token = ['invented', Buffer.from(JSON.stringify({ userid: adFixtureUserId, client_id:AD_CLIENT, scope:['user:read','openid'], exp: expiry })).toString('base64url'), 'invented-signature'].join('.');
  return { format: 'scrapeyy-session', version: 1, createdAt: new Date().toISOString(), source: { browser: 'invented', locale: 'en-US', timezone: 'UTC' },
    origins: [AD_ORIGIN], cookies: [{ name: 'invented-host-cookie', value: 'must-not-be-retained', domain: 'manage.autodesk.com', path: '/uma', hostOnly: true, session: false,
      expirationDate: expiry + 1000, secure: true, httpOnly: true, sameSite: 'unspecified', partitionKey: null }], storage: [{ origin: AD_ORIGIN,
      localStorage: [{ name: 'selectedTeamId', value: adFixtureConfig.teamId }], sessionStorage: [{ name: '@@authspasdk@@::invented::default::user:read',
        value: JSON.stringify({ body: { access_token: token, client_id:AD_CLIENT, scope:'user:read openid' }, expiresAt: expiry }) }] }], warnings: [] };
}
export const adFixtureSession = () => adSession(adFixtureExport(), adFixtureConfig);
export function adFixtureRead(raw: string): unknown {
  const u = new URL(raw);
  if (raw === AD_PROFILE) return { userId: adFixtureUserId, emailId: 'admin@example.invalid', emailVerified: false, private: 'must-not-be-retained' };
  if (raw === AD_CATALOG) return [{ itemData: { itemCode: 'EXAMPLE', itemName: 'Example Design' } }, { itemData: { itemCode: 'UNRELATED / CODE', itemName: 'Unrelated product' } }];
  if (u.origin !== AD_API) throw Error('fixture_unexpected_host');
  if (u.pathname.endsWith('/teams')) return { pagination: { limit: 1000 }, tenants: [{ oxygenId: adFixtureConfig.teamId,
    contextId: `urn:adsk.aum:prd:tenant.oxygenId:${adFixtureConfig.teamId}`, alias: adFixtureConfig.teamName, tenantUser: { role: 'primaryadmin' } }] };
  if (u.pathname.endsWith('/seatpools')) return { results: [{ pool: { type: 'EP', key: 'EXAMPLE-LICENSE' }, offering: { plc: 'EXAMPLE' }, seats: { purchased: 3, assigned: 1 },
    subscriptions: [{ id: 'subscription-1', seats: 3, startDate: '2026-01-01', endDate: '2027-01-01', hardEndDate: '2027-01-31', disabled: false,
      purchaser: 'must-not-be-retained', eccSerialNumber: 'must-not-be-retained' }] }], servicePlans: {} };
  if (u.pathname.endsWith('/users')) {
    const offset = Number(u.searchParams.get('offset')), total = 101;
    return { pagination: { limit: 100, offset, totalResults: total, ...(offset === 0 ? { nextUrl: 'https://untrusted.example.invalid/never-follow' } : {}) },
      users: Array.from({ length: Math.min(100, total - offset) }, (_,j) => {
        const i = offset + j;
        return { oxygenId: 'user-' + String(i).padStart(4,'0'), firstName: 'Example', lastName: String(i), email: `person${i}@example.invalid`, role: 'user', guest: false,
          synced: false, assignments: i < 2 ? [{ pool: { type: 'EP', key: i === 0 ? 'EXAMPLE-LICENSE' : 'UNLISTED-TRIAL' } }] : [], groupAssignments: [], private: 'must-not-be-retained' };
      }) };
  }
  throw Error('fixture_unexpected_path');
}

export function adFixtureRefreshSession(seconds=3600,refresh='invented-original-refresh-token-000000000') {
  const s=adFixtureSession(),key=Object.keys(s.sessionStorage[0].values).find(k=>k.startsWith('@@authspasdk@@::'))!,v=JSON.parse(s.sessionStorage[0].values[key]);
  const a=JSON.parse(Buffer.from(v.body.access_token.split('.')[1],'base64url').toString());a.exp=Math.floor(Date.now()/1000)+seconds;
  v.body.access_token=['invented',Buffer.from(JSON.stringify(a)).toString('base64url'),'signature'].join('.');v.expiresAt=a.exp;v.body.refresh_token=refresh;
  s.sessionStorage[0].values[key]=JSON.stringify(v);return s;
}
let authSequence=0;
export function adFixtureAuthResponse(refresh='invented-replacement-refresh-token-111111',nonce?:string) {
  const token=adFixtureRefreshSession(3600,refresh),cache=JSON.parse(Object.values(token.sessionStorage[0].values).find(v=>v.includes('access_token'))!);
  const claims=JSON.parse(Buffer.from(cache.body.access_token.split('.')[1],'base64url').toString());claims.jti='response-'+(++authSequence);cache.body.access_token=['invented',Buffer.from(JSON.stringify(claims)).toString('base64url'),'signature'].join('.');
  const id={userid:adFixtureUserId,aud:AD_CLIENT,nonce};
  return {status:200,receivedAt:new Date().toISOString(),...(nonce?{nonce}:{}),text:JSON.stringify({access_token:cache.body.access_token,refresh_token:refresh,token_type:'Bearer',expires_in:3599,
    ...(nonce?{id_token:['invented',Buffer.from(JSON.stringify(id)).toString('base64url'),'signature'].join('.')}:{})})};
}
