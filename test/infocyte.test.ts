import test from 'node:test';import assert from 'node:assert/strict';
import {edrConfig,edrSession,edrExpiry,edrIdentity,edrCollect,edrAllowed,edrPath} from '../src/adapters/infocyte-contract.ts';
import {EDRK1Policy} from '../src/adapters/infocyte-sso.ts';
import {K1_UI,K1_API,K1Policy} from '../src/adapters/kaseyaone-contract.ts';
import {edrFixtureConfig as c,edrFixtureSession,edrFixtureUser,edrFixtureRead} from './infocyte-fixtures.ts';
test('EDR binds one HTTPS tenant and principal and preserves original encrypted session scope/clocks',()=>{
  const s=edrFixtureSession();assert.deepEqual(edrSession(s,c),s);assert.equal(edrExpiry(edrSession(s,c)),new Date(s.sessionStorage[0].values['auth-ttl']).toISOString());
  for(const origin of ['https://other.invalid','https://x.infocyte.com.evil.invalid','http://x.infocyte.com','https://x.infocyte.com:8443','https://user@x.infocyte.com','https://x.infocyte.com/path','https://x.infocyte.com?x=1'])assert.throws(()=>edrConfig({...c,origin}));
  assert.throws(()=>edrIdentity({...edrFixtureUser,email:'other@example.invalid'},c));assert.throws(()=>edrIdentity({...edrFixtureUser,enabled:false},c));
  const bad=edrFixtureSession();bad.storageState.cookies[0].domain='.infocyte.com';assert.throws(()=>edrSession(bad,c));
  const foreign=edrFixtureSession();foreign.sessionStorage[0].origin='https://one.kaseya.com';assert.throws(()=>edrSession(foreign,c));
  const partitioned=edrFixtureSession();Object.assign(partitioned.storageState.cookies[0],{partitionKey:'https://invented.invalid'});assert.throws(()=>edrSession(partitioned,c));
});
test('EDR exact read policy blocks mutations, token issuance, cross-tenant access and altered scope',()=>{
  assert.equal(edrAllowed(c.origin+edrPath('agentDetails',0,c),'GET',c),true);
  for(const [path,method]of [['/api/agents/delete','POST'],['/api/users/me/refreshAccessToken','GET'],['/api/users/me/logout','GET'],['/api/users/login','POST'],['/api/agentDetails?filter={}','GET'],['/api/agentDetails/count?where={}','GET']])assert.equal(edrAllowed(c.origin+path,method,c),false);
  assert.equal(edrAllowed('https://other.infocyte.com/api/users/me','GET',c),false);assert.equal(edrAllowed(c.origin+edrPath('agentDetails',0,c).replace('skip','unexpected'),'GET',c),false);
});
test('EDR enumerates and counts every organization/device twice, rejecting drift, duplicates and principal changes',async()=>{
  const read=async(path:string)=>edrFixtureRead(path),signal=new AbortController().signal;
  const result=await edrCollect(c,read,edrFixtureUser.id,signal);assert.equal(result.devices.length,101);assert.equal(result.organizations.length,2);assert.ok(!JSON.stringify(result).includes('must-not-be-retained'));
  await assert.rejects(edrCollect(c,async path=>path==='/api/users/me'?{...edrFixtureUser,id:'different'}:read(path),edrFixtureUser.id,signal),/account_mismatch/);
  await assert.rejects(edrCollect(c,async path=>{const data=edrFixtureRead(path);if(Array.isArray(data)&&path.startsWith('/api/agentDetails?'))return data.slice(1);return data;},edrFixtureUser.id,signal),/incomplete_scope/);
  let lists=0;await assert.rejects(edrCollect(c,async path=>{const data=edrFixtureRead(path);if(Array.isArray(data)&&path.startsWith('/api/agentDetails?')){lists++;if(lists===4)Object.assign(data[0],{organizationId:'org-two'});}return data;},edrFixtureUser.id,signal),/incomplete_scope/);
});
test('EDR SSO binds authorization, query callback and one native code exchange to one product',()=>{
  const params={client_id:'invented-client',scope:'profile openid',response_type:'code',redirect_uri:c.origin+'/k1callback',state:'invented-state'};
  const p=new EDRK1Policy(c);assert.equal(new K1Policy().allow(c.origin+'/login','GET','document'),false);
  assert.equal(p.allow(c.origin+'/css/login.invented.css','GET','stylesheet'),true);assert.equal(p.allow(c.origin+'/css/login.invented.css','POST','stylesheet'),false);
  assert.equal(p.allow(K1_UI+'/connect/authorize?'+new URLSearchParams(params),'GET','document'),true);
  const body={clientId:params.client_id,scope:params.scope,responseType:'code',redirectUri:params.redirect_uri,state:params.state,nonce:null,productTenantMappingId:'invented-mapping',responseMode:'query'};
  assert.equal(p.allow(K1_API+'/api/v1/connect/authorize','POST','fetch',JSON.stringify({...body,state:'wrong'})),false);
  assert.equal(p.allow(K1_API+'/api/v1/connect/authorize','POST','fetch',JSON.stringify(body)),true);
  assert.equal(p.allow(c.origin+'/k1callback?code=invented-code&state=wrong','GET','document'),false);
  assert.equal(p.allow(c.origin+'/k1callback?code=invented-code&state=invented-state','GET','document'),true);
  assert.equal(p.allow(c.origin+'/api/users/login','POST','fetch',JSON.stringify({code:'wrong',state:params.state,origin:'k1'})),false);
  const exchange=JSON.stringify({code:'invented-code',state:params.state,origin:'k1'});assert.equal(p.allow(c.origin+'/api/users/login','POST','fetch',exchange),true);assert.equal(p.allow(c.origin+'/api/users/login','POST','fetch',exchange),false);
  assert.equal(p.allow(c.origin+'/api/agentDetails','GET','fetch'),false);assert.equal(p.allow('https://other.infocyte.com/login','GET','document'),false);
});
