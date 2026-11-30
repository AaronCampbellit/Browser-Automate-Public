import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AD_API, AD_ORIGIN, AD_CATALOG, AD_PROFILE, adConfig, adSession, adToken, adAllowed, adCollect, adInventory, adUsersPath, adPoolsPath, adTeamsPath } from '../src/adapters/autodesk-contract.ts';
import { adFixtureConfig as c, adFixtureRead, adFixtureExport, adFixtureSession, adFixtureUserId as uid } from './autodesk-fixtures.ts';
const collect = (read = adFixtureRead, signal = new AbortController().signal) => adCollect(c, async url => read(url), uid, signal);
test('Autodesk import preserves source cookie scope, expiry and large original-origin storage', () => {
  const raw = adFixtureExport(); raw.storage[0].localStorage.push({ name: 'large-provider-catalog', value: 'x'.repeat(630000) });
  const s = adSession(raw,c), cookie = s.storageState.cookies[0];
  assert.equal(cookie.domain,'manage.autodesk.com'); assert.equal(cookie.path,'/uma'); assert.equal(cookie.expires,raw.cookies[0].expirationDate);
  assert.equal(cookie.httpOnly,true); assert.equal(cookie.sameSite,undefined); assert.equal(adToken(s).userId,uid);
  assert.ok(Date.parse(adToken(s).expiresAt) < Number(cookie.expires) * 1000);
  const sessionCookie=adFixtureExport(); sessionCookie.cookies[0].session=true;assert.equal(adSession(sessionCookie,c).storageState.cookies[0].expires,-1);
});
test('Autodesk importer rejects foreign origins, broadened host scope, partitioned state and duplicate storage', () => {
  for (const change of [(v:any)=>v.origins.push('https://unreviewed.autodesk.com'),(v:any)=>v.storage[0].origin='https://other.autodesk.com',
    (v:any)=>v.cookies[0].domain='accounts.autodesk.com',(v:any)=>v.cookies[0].partitionKey={topLevelSite:AD_ORIGIN},
    (v:any)=>v.storage[0].localStorage.push(v.storage[0].localStorage[0])]) { const raw=adFixtureExport();change(raw);assert.throws(()=>adSession(raw,c)); }
  assert.throws(()=>adSession({...adFixtureSession(),teamId:'999'},c),/account_mismatch/);
  assert.throws(()=>adConfig({...c,origin:'https://other.invalid'}),/configuration_invalid/);
});
test('Autodesk policy permits only exact account-scoped reads and fixed public catalog', () => {
  const allowed=[AD_ORIGIN+'/uma/user-list/users',AD_PROFILE,AD_CATALOG,AD_API+adTeamsPath(uid),AD_API+adUsersPath(c,0),AD_API+adPoolsPath(c)];
  for(const url of allowed){assert.equal(adAllowed(url,'GET',c,uid),true);for(const method of ['POST','PUT','DELETE','PATCH'])assert.equal(adAllowed(url,method,c,uid),false);}
  for(const url of [AD_API+adUsersPath({...c,teamId:'999'},0),AD_API+'/api/v1/assignintent',AD_API+adUsersPath(c,0)+'&filter[role]=user',
    AD_PROFILE+'?extra=1',AD_CATALOG+'?token=secret',AD_ORIGIN+'/logout','https://accounts.autodesk.com/authorize',AD_API+adTeamsPath('another-user')])assert.equal(adAllowed(url,'GET',c,uid),false);
});
test('Autodesk collector verifies identity and admin team twice, reads both pages twice and retains unlisted assignments', async () => {
  const calls:string[]=[];const result=await collect(url=>{calls.push(url);return adFixtureRead(url);});
  assert.equal(result.users.length,101);assert.equal(result.products.length,1);assert.equal(result.products[0].purchased,3);
  assert.equal(result.users.reduce((n,u)=>n+u.assignments.length,0),2);assert.deepEqual(result.unlistedAssignmentPools,[{poolKey:'UNLISTED-TRIAL',poolType:'EP'}]);
  assert.equal(calls.filter(u=>new URL(u).pathname.endsWith('/users')).length,4);assert.equal(calls.filter(u=>u===AD_PROFILE).length,2);
  assert.ok(!JSON.stringify(result).includes('must-not-be-retained'));assert.ok(!calls.some(u=>u.includes('untrusted.example.invalid')));
  assert.deepEqual(adInventory(result,c),result);
});
test('Autodesk verification rejects wrong principal, wrong team label and non-admin roles', async () => {
  for(const mode of ['principal','team','role'])await assert.rejects(collect(url=>{
    const v:any=adFixtureRead(url);if(mode==='principal'&&url===AD_PROFILE)v.userId='wrong';
    if(url.includes('/apigee/users/')){if(mode==='team')v.tenants[0].alias='Wrong company';if(mode==='role')v.tenants[0].tenantUser.role='user';}return v;
  }),/account_mismatch|permission_denied/);
});
test('Autodesk rejects repeated or truncated pages, inconsistent counts and changed assignments', async () => {
  for(const mode of ['duplicate','truncated','count','assignment']){
    let reads=0;
    await assert.rejects(collect(url=>{const v:any=adFixtureRead(url);if(new URL(url).pathname.endsWith('/users')){reads++;
      if(mode==='duplicate'&&reads===2)v.users[0].oxygenId='user-0000';if(mode==='truncated'&&reads===1)v.users.pop();
      if(mode==='count'&&reads===2)v.pagination.totalResults=102;if(mode==='assignment'&&reads===3)v.users[0].assignments=[];
    }return v;}),/incomplete_scope/);
  }
});
test('Autodesk rejects changed admin identity at the end and cancellation', async () => {
  let profiles=0;await assert.rejects(collect(url=>{const v:any=adFixtureRead(url);if(url===AD_PROFILE&&++profiles===2)v.userId='changed';return v;}),/account_mismatch/);
  const abort=new AbortController();abort.abort();await assert.rejects(collect(adFixtureRead,abort.signal),/collection_cancelled/);
});
test('Autodesk result validation rejects missing unknown-pool coverage and wrong team', async () => {
  const result=await collect();assert.throws(()=>adInventory({...result,unlistedAssignmentPools:[]},c),/incomplete_scope/);
  assert.throws(()=>adInventory({...result,teamId:'999'},c),/account_mismatch/);
});
