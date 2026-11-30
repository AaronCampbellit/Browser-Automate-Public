import { test } from 'node:test';import assert from 'node:assert/strict';
import { BB_ORIGIN,BB_API,BB_ISSUER,BB_TOKEN_URL,bbSession,bbToken,bbConfig,bbRequest,bbAllowed,bbCollect,bbInventory } from '../src/adapters/bluebeam-contract.ts';
import { bbFixtureConfig as c,bbFixtureExport,bbFixtureSession,bbFixtureRead,bbFixtureProfile,bbFixtureSubject,bbFixtureUserId } from './bluebeam-fixtures.ts';
const collect=(read:typeof bbFixtureRead=bbFixtureRead,profile=bbFixtureProfile,signal=new AbortController().signal)=>bbCollect(c,{subject:bbFixtureSubject,userId:bbFixtureUserId},async(op,after)=>read(op,after),async()=>profile(),signal);
test('Bluebeam capture preserves identity cookie scope and selects only original product storage',()=>{
 const raw=bbFixtureExport(),s=bbSession(raw,c);assert.equal(s.bootstrap?.cookies[1].domain,'signin.bluebeam.com');assert.equal(s.bootstrap?.cookies[1].path,'/oauth2');assert.equal(s.bootstrap?.cookies[1].httpOnly,true);assert.equal(s.bootstrap?.cookies[1].expires,raw.cookies[1].expirationDate);
 assert.equal(s.storageState.cookies.length,1);assert.equal(s.storageState.cookies[0].domain,'.bluebeam.com');assert.equal(s.storageState.cookies[0].expires,-1);assert.deepEqual(s.storageState.origins.map(p=>p.origin),[BB_ORIGIN]);assert.equal(bbToken(bbFixtureSession()).subject,bbFixtureSubject);
 for(const change of [(v:any)=>v.origins.push('https://unreviewed.bluebeam.com'),(v:any)=>v.cookies[0].partitionKey={},(v:any)=>v.cookies[1].domain='sibling.bluebeam.com',(v:any)=>v.storage[0].sessionStorage[0].value='99999999-2222-4333-8444-555555555555',(v:any)=>v.storage[0].localStorage.push(v.storage[0].localStorage[0])]){const bad=structuredClone(raw);change(bad);assert.throws(()=>bbSession(bad,c));}
 assert.throws(()=>bbConfig({...c,url:'https://wrong.invalid'}),/configuration_invalid/);
});
test('Bluebeam permits only exact read queries and account-bound pagination, denying GraphQL mutations and issuance in collection',()=>{
 for(const op of ['access','organization','users','totals','renewals'] as const){const body=JSON.stringify(bbRequest(c,op));assert.equal(bbAllowed(BB_API,'POST',body,c),true);assert.equal(bbAllowed(BB_API,'PUT',body,c),false);assert.equal(bbAllowed(BB_API+'?extra=1','POST',body,c),false);assert.equal(bbAllowed(BB_API,'POST',body.replace(c.organizationId,'99999999-2222-4333-8444-555555555555'),c),false);}
 assert.equal(bbAllowed(BB_ORIGIN+'/org-admin/home','GET',null,c),true);assert.equal(bbAllowed(BB_ISSUER+'/v1/userinfo','GET',null,c),true);assert.equal(bbAllowed(BB_TOKEN_URL,'POST','grant_type=refresh_token',c),false);
 for(const body of ['{"query":"mutation RemoveUser { removeUser }","variables":{}}',JSON.stringify({...bbRequest(c,'users'),operationName:'other'}),JSON.stringify({...bbRequest(c,'users'),variables:{id:c.organizationId,first:'100',after:null,filter:[]}})])assert.equal(bbAllowed(BB_API,'POST',body,c),false);
});
test('Bluebeam collects and counts all user pages twice, verifies admin/profile twice, and preserves license/renewal dates and unknowns',async()=>{
 const calls:string[]=[];let profiles=0;const result=await collect((op,after)=>{calls.push(op+':'+after);return bbFixtureRead(op,after);},()=>{profiles++;return bbFixtureProfile();});
 assert.equal(result.users.length,101);assert.equal(result.licenses.length,1);assert.equal(result.renewals.length,1);assert.equal(result.renewals[0].availableSeats,null);assert.equal(result.renewals[0].doNotRenew,false);assert.equal(result.licenses[0].startDate,'2026-01-01');assert.deepEqual(result.unlistedAssignmentSerials,['unlisted-serial']);assert.equal(profiles,2);assert.equal(calls.filter(s=>s.startsWith('users:')).length,4);assert.ok(!JSON.stringify(result).includes('not-collected'));assert.deepEqual(bbInventory(result,c),result);
});
test('Bluebeam refuses wrong organizations, names, administrator roles and profile identities',async()=>{
 for(const kind of ['org','name','role'])await assert.rejects(collect((op,after)=>{const v:any=bbFixtureRead(op,after);if(kind==='org'&&op==='access')v.currentUserAccess.orgId='wrong';if(kind==='name'&&op==='organization')v.organization.name='wrong';if(kind==='role'&&op==='access')v.currentUserAccess.adminType='user';return v;}),/account_mismatch|permission_denied/);
 await assert.rejects(collect(bbFixtureRead,()=>({...bbFixtureProfile(),sub:'other'})),/account_mismatch/);
});
test('Bluebeam rejects repeated/truncated pages, count drift, assignment changes and missing license data',async()=>{
 for(const kind of ['duplicate','truncated','count','assignment','licenses']){let userReads=0;await assert.rejects(collect((op,after)=>{const v:any=bbFixtureRead(op,after);if(op==='users'){userReads++;if(kind==='duplicate'&&userReads===2)v.organizationMembers.users[0].bbId='person-000';if(kind==='truncated'&&userReads===1)v.organizationMembers.users.pop();if(kind==='count'&&userReads===2)v.organizationMembers.totalCount=102;if(kind==='assignment'&&userReads===3)v.organizationMembers.users[0].assignedSubscription=null;}if(kind==='licenses'&&op==='organization')v.organization.subscriptionLicenses=null;return v;}));}
});
test('Bluebeam preserves monotonic login observations without accepting changed plans or cancelled work',async()=>{
 let reads=0;const r=await collect((op,after)=>{const v:any=bbFixtureRead(op,after);if(op==='users'&&++reads===3)v.organizationMembers.users[0].lastLoginDate='2026-10-27T00:00:00Z';return v;});assert.equal(r.users.find(u=>u.id==='person-000')?.lastLoginDate,'2026-10-27T00:00:00Z');
 const abort=new AbortController();abort.abort();await assert.rejects(collect(bbFixtureRead,bbFixtureProfile,abort.signal),/collection_cancelled/);
 assert.throws(()=>bbInventory({...r,unlistedAssignmentSerials:[]},c),/incomplete_scope/);
});
