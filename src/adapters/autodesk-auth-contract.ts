import { createHash } from 'node:crypto';
import { object } from '../model.ts';
import { requireThat } from '../errors.ts';
import { AD_CLIENT, adSession, adToken } from './autodesk-contract.ts';
import type { ADSession, ADConfig } from './autodesk-contract.ts';

export function adCache(session: ADSession) {
  const [key,raw] = Object.entries(session.sessionStorage[0].values).find(([k])=>k.startsWith('@@authspasdk@@::'))!;
  const cache=object(JSON.parse(raw)), body=object(cache.body);
  return { key, cache, body };
}
export function adRefresh(session: ADSession): string | null {
  const value=adCache(session).body.refresh_token;
  requireThat(value===undefined || typeof value==='string'&&value.length>=20&&value.length<=32000,'state_invalid');
  return typeof value==='string'?value:null;
}
export const adDigest = (token: string) => createHash('sha256').update(token).digest('hex');
const scopes = (value: unknown) => {
  const parts=Array.isArray(value)?value:typeof value==='string'?value.split(' '):[];
  requireThat(parts.length>0&&parts.length<=30&&parts.every(s=>typeof s==='string'&&/^[a-zA-Z0-9:_./-]{1,120}$/.test(s))&&new Set(parts).size===parts.length,'state_invalid');
  return [...parts as string[]].sort();
};
export function adClient(session: ADSession) {
  const {body}=adCache(session), claims=object(JSON.parse(Buffer.from(adToken(session).token.split('.')[1],'base64url').toString()));
  requireThat(body.client_id===AD_CLIENT&&claims.client_id===AD_CLIENT&&typeof body.scope==='string'&&JSON.stringify(scopes(body.scope))===JSON.stringify(scopes(claims.scope)),'state_invalid');
  return { client: AD_CLIENT, scope: body.scope };
}
export interface ADAuthResponse { status: number; text: string; nonce?: string; receivedAt: string }
export function adRotated(session: ADSession, config: ADConfig, response: ADAuthResponse): ADSession {
  requireThat(response.status===200,'authentication_required');
  requireThat(typeof response.text==='string'&&response.text.length<=128000&&Number.isFinite(Date.parse(response.receivedAt))&&Date.parse(response.receivedAt)<=Date.now()+300000,'source_schema_invalid');
  const body=object(JSON.parse(response.text)), old=adToken(session), {client,scope}=adClient(session), {key,cache}=adCache(session);
  requireThat(typeof body.access_token==='string'&&body.access_token.length<=32000&&typeof body.refresh_token==='string'&&body.refresh_token.length>=20&&body.refresh_token.length<=32000&&
    body.token_type==='Bearer'&&Number.isSafeInteger(body.expires_in)&&Number(body.expires_in)>=60&&Number(body.expires_in)<=86400,'source_schema_invalid');
  const claims=object(JSON.parse(Buffer.from(body.access_token.split('.')[1],'base64url').toString()));
  requireThat(claims.userid===old.userId&&claims.client_id===client&&JSON.stringify(scopes(claims.scope))===JSON.stringify(scopes(scope)),'account_mismatch');
  if (response.nonce || body.id_token!==undefined) {
    requireThat(typeof body.id_token==='string'&&body.id_token.length<=32000,'source_schema_invalid');
    const id=object(JSON.parse(Buffer.from(body.id_token.split('.')[1],'base64url').toString()));
    requireThat(id.userid===old.userId&&(id.aud===client||Array.isArray(id.aud)&&id.aud.includes(client))&&(!response.nonce||id.nonce===response.nonce),'account_mismatch');
  }
  const { bootstrap: _bootstrap, ...product }=session;
  const updated=adSession({...product,capturedAt:new Date().toISOString(),sessionStorage:[{origin:session.sessionStorage[0].origin,values:{...session.sessionStorage[0].values,
    [key]:JSON.stringify({...cache,body:{client_id:client,scope,access_token:body.access_token,refresh_token:body.refresh_token,token_type:body.token_type,...(body.id_token?{id_token:body.id_token}:{})},
      expiresAt:Math.floor(Date.parse(response.receivedAt)/1000)+Number(body.expires_in)-2})}}]},config);
  requireThat(adToken(updated).token!==old.token&&Date.parse(adToken(updated).expiresAt)>Date.now()+30000,'authentication_required');
  requireThat(!adRefresh(session)||adRefresh(updated)!==adRefresh(session),'authentication_required');
  return updated;
}
