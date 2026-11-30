import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adFixtureConfig as c,adFixtureExport,adFixtureRefreshSession,adFixtureAuthResponse } from './autodesk-fixtures.ts';
import { AD_ORIGIN,adSession,adToken } from '../src/adapters/autodesk-contract.ts';
import { adRotated,adRefresh,adClient } from '../src/adapters/autodesk-auth-contract.ts';
test('Autodesk refresh binds principal/client/scopes and uses the provider response deadline, removing bootstrap state',()=>{
  const s=adFixtureRefreshSession(20),r=adFixtureAuthResponse(),updated=adRotated(s,c,r);
  assert.ok(Date.parse(adToken(updated).expiresAt)>Date.now()+3500000);assert.notEqual(adRefresh(updated),adRefresh(s));assert.equal(adRefresh(s),'invented-original-refresh-token-000000000');
  for(const field of ['userid','client_id','scope']){const bad=structuredClone(r),b=JSON.parse(bad.text),a=JSON.parse(Buffer.from(b.access_token.split('.')[1],'base64url').toString());a[field]=field==='scope'?['openid']: 'wrong';b.access_token=['invented',Buffer.from(JSON.stringify(a)).toString('base64url'),'signature'].join('.');bad.text=JSON.stringify(b);assert.throws(()=>adRotated(s,c,bad));}
  for(const change of [(b:any)=>b.refresh_token=adRefresh(s),(b:any)=>b.expires_in=0,(b:any)=>b.token_type='other']){const bad=structuredClone(r),b=JSON.parse(bad.text);change(b);bad.text=JSON.stringify(b);assert.throws(()=>adRotated(s,c,bad));}
  assert.throws(()=>adRotated(s,c,{...r,status:400}),/authentication_required/);
});
test('Autodesk multi-origin capture preserves original identity cookie attributes and keeps product state scoped',()=>{
  const raw:any=adFixtureExport();raw.origins.push('https://idp.auth.autodesk.com');raw.cookies.push({...raw.cookies[0],domain:'idp.auth.autodesk.com',name:'identity',path:'/as',hostOnly:true,httpOnly:true});
  const s=adSession(raw,c);assert.equal(s.bootstrap?.cookies.length,2);assert.equal(s.bootstrap?.cookies[1].domain,'idp.auth.autodesk.com');assert.equal(s.bootstrap?.cookies[1].path,'/as');
  assert.ok(s.storageState.cookies.every(p=>p.domain==='manage.autodesk.com'));assert.deepEqual(s.storageState.origins.map(o=>o.origin),[AD_ORIGIN]);
  const updated=adRotated(s,c,adFixtureAuthResponse(undefined,'invented-nonce'));assert.equal(updated.bootstrap,undefined);
  for(const change of [(v:any)=>v.cookies[1].partitionKey={},(v:any)=>v.cookies[1].domain='sibling.autodesk.com',(v:any)=>v.cookies.push(v.cookies[1]),(v:any)=>v.storage.push({origin:'https://other.invalid'})]){const bad=structuredClone(raw);change(bad);assert.throws(()=>adSession(bad,c));}
  const wrong=adFixtureAuthResponse(undefined,'nonce'),body=JSON.parse(wrong.text);const id=JSON.parse(Buffer.from(body.id_token.split('.')[1],'base64url').toString());id.nonce='different';body.id_token=['invented',Buffer.from(JSON.stringify(id)).toString('base64url'),'signature'].join('.');wrong.text=JSON.stringify(body);assert.throws(()=>adRotated(s,c,wrong),/account_mismatch/);
  const badClient=adFixtureRefreshSession();const key=Object.keys(badClient.sessionStorage[0].values)[0],cache=JSON.parse(badClient.sessionStorage[0].values[key]);cache.body.client_id='other';badClient.sessionStorage[0].values[key]=JSON.stringify(cache);assert.throws(()=>adClient(badClient));
});
