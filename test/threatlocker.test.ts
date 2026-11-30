import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tlConfig,tlSession,tlIdentity,tlPage,tlBody,tlAllowed,tlCollect,TL_API,TL_LIST,TL_ORIGIN} from '../src/adapters/threatlocker-contract.ts';
import {validateCandidate} from '../src/adapters/catalog.ts';
import type {Runtime} from '../src/orchestrator/types.ts';
const org='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const config=tlConfig({schema:1,organizationId:org,organizationName:'Invented organization',maxPages:4});
export const tlFixture=()=>({schema:1,capturedAt:new Date().toISOString(),organizationId:org,locale:'en-US',timezone:'UTC',storageState:{cookies:[{name:'ThreatLockerAuthorization',value:'invented-cookie',domain:'.threatlocker.com',path:'/',expires:-1,httpOnly:true,secure:true,sameSite:'Lax'}],origins:[{origin:TL_ORIGIN,localStorage:[]}]},sessionStorage:[{origin:TL_ORIGIN,values:{}}]});
const device=(n:number,total=27)=>({computerId:`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`,organizationId:org,hostname:`EXAMPLE-${n}`,group:'Example',operatingSystem:'Example OS',threatLockerVersion:'1.0',mode:'Secure',lastCheckin:'2026-01-01T00:00:00Z',maintenanceEndDate:null,isDeleted:false,totalRows:total,secret:'must-not-persist'});
const page=(p:number)=>Array.from({length:p===1?25:2},(_,n)=>device(n+(p-1)*25));
test('ThreatLocker import preserves cookie/storage scope and keeps server expiry unknown',()=>{
  const s=tlFixture();const accepted=tlSession(s,config);assert.deepEqual(accepted,s);
  const c=validateCandidate({site:'threatlocker'} as Runtime,config,s,false);assert.equal(c.expiresAt,null);
  const portable={format:'scrapeyy-session',version:1,createdAt:s.capturedAt,source:{locale:'en-US',timezone:'UTC'},origins:[TL_ORIGIN],cookies:[{name:'test',value:'fixture',domain:'portal.threatlocker.com',hostOnly:true,path:'/',secure:true,httpOnly:true,session:false,expirationDate:1999999999,sameSite:'unspecified',partitionKey:null}],storage:[{origin:TL_ORIGIN,localStorage:[],sessionStorage:[{name:'session-test',value:'fixture'}]}]};
  const imported=tlSession(portable,config);assert.equal(imported.storageState.cookies[0].domain,'portal.threatlocker.com');assert.equal(imported.storageState.cookies[0].expires,1999999999);assert.equal(imported.storageState.cookies[0].sameSite,undefined);assert.equal(imported.sessionStorage[0].values['session-test'],'fixture');
});
test('ThreatLocker rejects wrong bindings, foreign state and unsupported storage',()=>{
  for(const mutate of [
    (s:ReturnType<typeof tlFixture>)=>{s.organizationId=other;},
    (s:ReturnType<typeof tlFixture>)=>{s.storageState.cookies[0].domain='.evil.invalid';},
    (s:ReturnType<typeof tlFixture>)=>{Object.assign(s.storageState.cookies[0],{partitionKey:'https://example.invalid'});},
    (s:ReturnType<typeof tlFixture>)=>{Object.assign(s.storageState.cookies[0],{url:'https://evil.invalid'});},
    (s:ReturnType<typeof tlFixture>)=>{s.storageState.cookies[0].expires=Number.MAX_VALUE;},
    (s:ReturnType<typeof tlFixture>)=>{Object.assign(s.storageState.origins[0],{indexedDB:[]});},
    (s:ReturnType<typeof tlFixture>)=>{s.sessionStorage[0].origin='https://evil.invalid';},
    (s:ReturnType<typeof tlFixture>)=>{s.capturedAt='invalid';}
  ]){const s=tlFixture();mutate(s);assert.throws(()=>tlSession(s,config));}
  assert.throws(()=>tlConfig({...config,url:'https://evil.invalid'}));
});
test('ThreatLocker checks authenticated managed organization independently of session claims',()=>{
  const auth={user:{userId:other,canLogin:true},managedOrganization:{organizationId:org,name:config.organizationName}};
  tlIdentity(auth,config);
  assert.throws(()=>tlIdentity({...auth,managedOrganization:{...auth.managedOrganization,organizationId:other}},config),/account_mismatch/);
  assert.throws(()=>tlIdentity({...auth,user:{userId:other,canLogin:false}},config),/authentication_required/);
});
test('ThreatLocker traverses every page twice, excludes private fields, tolerates check-in progress',async()=>{
  const calls:number[]=[];const result=await tlCollect(config,async p=>{calls.push(p);return page(p).map(d=>({...d,lastCheckin:calls.length>2?'2026-01-01T00:01:00Z':d.lastCheckin}));},new AbortController().signal);
  assert.deepEqual(calls,[1,2,1,2]);assert.equal(result.length,27);assert.ok(!JSON.stringify(result).includes('must-not-persist'));
});
test('ThreatLocker rejects missing/repeated pages, changing totals, changed modes and wrong organization',async()=>{
  const failures=[
    (p:number,n:number)=>p===2?[]:page(p),
    (p:number,n:number)=>p===2?page(1).slice(0,2):page(p),
    (p:number,n:number)=>page(p).map(d=>({...d,totalRows:p===2?28:27})),
    (p:number,n:number)=>page(p).map(d=>({...d,mode:n>2?'Monitor':'Secure'})),
    (p:number,n:number)=>page(p).map(d=>({...d,organizationId:other}))
  ];
  for(const fail of failures){let n=0;await assert.rejects(tlCollect(config,async p=>fail(p,++n),new AbortController().signal));}
  assert.throws(()=>tlPage([],config),/incomplete_scope/);
  assert.throws(()=>tlPage(page(1),{...config,maxPages:1}),/incomplete_scope/);
  const abort=new AbortController();abort.abort();await assert.rejects(tlCollect(config,async()=>{throw new Error('must not request');},abort.signal),/collection_cancelled/);
});
test('ThreatLocker request policy permits only reviewed reads and exact bounded inventory bodies',()=>{
  assert.equal(tlAllowed(TL_API+TL_LIST,'POST',JSON.stringify(tlBody(1)),config),true);
  assert.equal(tlAllowed(TL_API+'/portalApi/Authentication','GET',null,config),true);
  for(const patch of [{childOrganizations:true},{IsExport:true},{pageNumber:5},{pageSize:100},{searchText:'different'},{computerId:other},{extra:'value'}])assert.equal(tlAllowed(TL_API+TL_LIST,'POST',JSON.stringify({...tlBody(1),...patch}),config),false);
  for(const url of [TL_API+'/portalApi/Computer/ComputerUpdateMaintenanceMode',TL_ORIGIN+'/logout','http://portal.threatlocker.com/devices','https://portalapi.c.threatlocker.com.evil.invalid'+TL_LIST,TL_API+TL_LIST+'?extra=1'])assert.equal(tlAllowed(url,'POST',JSON.stringify(tlBody(1)),config),false);
});
