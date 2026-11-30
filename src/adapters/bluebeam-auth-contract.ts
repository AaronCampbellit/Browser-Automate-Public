import { createHash } from 'node:crypto';
import { object } from '../model.ts';
import { requireThat } from '../errors.ts';
import { BB_CLIENT,BB_ISSUER,bbSession,bbToken } from './bluebeam-contract.ts';
import type { BBSession,BBConfig } from './bluebeam-contract.ts';
export const bbRefresh=(s:BBSession)=>s.credentials?.refreshToken??null;
export const bbDigest=(s:string)=>createHash('sha256').update(s).digest('hex');
export interface BBAuthResponse {status:number;text:string;receivedAt:string;nonce?:string}
export function bbRotated(s:BBSession,c:BBConfig,r:BBAuthResponse):BBSession {
 requireThat(r.status===200,'authentication_required');requireThat(typeof r.text==='string'&&r.text.length<=128000&&typeof r.receivedAt==='string'&&Number.isFinite(Date.parse(r.receivedAt))&&Date.parse(r.receivedAt)<=Date.now()+300000,'source_schema_invalid');
 const body=object(JSON.parse(r.text));requireThat(['access_token','id_token','refresh_token'].every(k=>typeof body[k]==='string'&&body[k].length>=20&&body[k].length<=32000)&&typeof body.token_type==='string'&&body.token_type.toLowerCase()==='bearer','source_schema_invalid');
 const access=object(JSON.parse(Buffer.from(String(body.access_token).split('.')[1],'base64url').toString())),id=object(JSON.parse(Buffer.from(String(body.id_token).split('.')[1],'base64url').toString()));
 requireThat(access.iss===BB_ISSUER&&id.iss===BB_ISSUER&&access.bbid===id.bbid&&(id.aud===BB_CLIENT||Array.isArray(id.aud)&&id.aud.includes(BB_CLIENT))&&(s.credentials||typeof r.nonce==='string'&&r.nonce.length>0)&&(!r.nonce||id.nonce===r.nonce),'account_mismatch');
 requireThat((access.cid===undefined||access.cid===BB_CLIENT)&&(access.client_id===undefined||access.client_id===BB_CLIENT),'account_mismatch');
 if(s.credentials){const old=bbToken(s),oldAccess=object(JSON.parse(Buffer.from(old.token.split('.')[1],'base64url').toString()));requireThat(old.subject===id.sub&&old.userId===id.bbid&&old.token!==body.access_token&&s.credentials.refreshToken!==body.refresh_token,'account_mismatch');
  const scope=(a:Record<string,unknown>)=>{const v=a.scp??a.scope;return Array.isArray(v)?[...v].sort():typeof v==='string'?v.split(' ').sort():null;};requireThat(JSON.stringify(scope(oldAccess))===JSON.stringify(scope(access)),'account_mismatch');}
 const {bootstrap:_bootstrap,...product}=s;
 const next=bbSession({...product,capturedAt:new Date().toISOString(),credentials:{accessToken:body.access_token,idToken:body.id_token,refreshToken:body.refresh_token}},c);
 requireThat(Date.parse(bbToken(next).expiresAt)>Date.now()+30000,'authentication_required');return next;
}
