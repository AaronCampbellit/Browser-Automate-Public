import {test} from 'node:test';import assert from 'node:assert/strict';
import{bbFixtureSession,bbFixtureConfig as c,bbFixtureAuthResponse,bbFixtureExport}from'./bluebeam-fixtures.ts';
import{bbToken,bbSession}from'../src/adapters/bluebeam-contract.ts';import{bbRotated,bbRefresh}from'../src/adapters/bluebeam-auth-contract.ts';
test('Bluebeam native rotation binds both identities, client, audience, scopes and nonce and removes bootstrap cookies',()=>{
 const s=bbFixtureSession(20),r=bbFixtureAuthResponse(),next=bbRotated(s,c,r);assert.notEqual(bbRefresh(next),bbRefresh(s));assert.ok(Date.parse(bbToken(next).expiresAt)>Date.now()+3500000);
 for(const [kind,field]of[['access_token','bbid'],['access_token','cid'],['access_token','aud'],['access_token','scp'],['id_token','sub'],['id_token','aud']]){const bad=structuredClone(r),b=JSON.parse(bad.text),claims=JSON.parse(Buffer.from(b[kind].split('.')[1],'base64url').toString());claims[field]=field==='scp'?['openid']:'wrong';b[kind]=['invented',Buffer.from(JSON.stringify(claims)).toString('base64url'),'signature'].join('.');bad.text=JSON.stringify(b);assert.throws(()=>bbRotated(s,c,bad));}
 assert.throws(()=>bbRotated(s,c,{...r,status:400}));assert.throws(()=>bbRotated(s,c,bbFixtureAuthResponse(bbRefresh(s)!)));
 const raw=bbSession(bbFixtureExport(),c);assert.equal(bbRotated(raw,c,bbFixtureAuthResponse(undefined,'matching')).bootstrap,undefined);const mismatch=bbFixtureAuthResponse(undefined,'matching');mismatch.nonce='wrong';assert.throws(()=>bbRotated(raw,c,mismatch));
});
