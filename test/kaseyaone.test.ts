import { test } from 'node:test';
import assert from 'node:assert/strict';
import { k1Session,k1Identity,k1Auth,k1Diagnostics,K1Policy,K1_UI,K1_API } from '../src/adapters/kaseyaone-contract.ts';
import { RC_ORIGIN } from '../src/adapters/rocketcyber-contract.ts';
import { k1FixtureConfig,k1FixtureSession,k1FixtureExport } from './kaseyaone-fixtures.ts';
import { rcFixtureConfig } from './rocketcyber-fixtures.ts';

test('KaseyaOne imports only original-origin state and preserves cookie scope and clocks',()=>{
  const source=k1FixtureExport();source.cookies.push({name:'invented',value:'cookie',domain:'.one.kaseya.com',hostOnly:true,path:'/',session:false,expirationDate:2000000000,secure:true,httpOnly:true,sameSite:'strict'} as never);
  const s=k1Session(source);assert.equal(s.storageState.cookies[0].domain,'one.kaseya.com');assert.equal(s.storageState.cookies[0].expires,2000000000);assert.equal(s.storageState.cookies[0].httpOnly,true);assert.equal(s.storageState.origins[0].origin,K1_UI);assert.equal(s.sessionStorage[0].values.invented,'preserve-at-original-origin');assert.equal(k1Auth(s).refreshToken,'invented-refresh-1');
  for(const change of [()=>({...source,origins:[K1_UI,RC_ORIGIN]}),()=>({...source,cookies:[{...(source.cookies[0] as Record<string,unknown>),partitionKey:{topLevelSite:K1_UI}}]}),()=>({...k1FixtureSession(),storageState:{cookies:[],origins:[{origin:RC_ORIGIN,localStorage:[]}]}}),()=>({...k1FixtureSession(),inputs:{foreign:'state'}})])assert.throws(()=>k1Session(change()),/state_invalid/);
});
test('KaseyaOne requires live company and user matches, independent of token claims',()=>{
  assert.doesNotThrow(()=>k1Identity({organizationId:'INVENTED-COMPANY',userEmail:'OPERATOR@example.invalid',userId:'invented-user'},k1FixtureConfig));
  assert.throws(()=>k1Identity({organizationId:'other',userEmail:k1FixtureConfig.userEmail,userId:'invented-user'},k1FixtureConfig),/account_mismatch/);
  assert.throws(()=>k1Identity({organizationId:k1FixtureConfig.organizationId,userEmail:'other@example.invalid',userId:'invented-user'},k1FixtureConfig),/account_mismatch/);
});
test('KaseyaOne policy bounds native refresh to one POST and denies product access in ordinary checks',()=>{
  const p=new K1Policy(),body=JSON.stringify({refreshToken:'invented'});
  assert.equal(p.allow(K1_API+'/api/v2/user-info','GET','fetch'),true);
  assert.equal(p.allow(K1_API+'/api/v1/refresh-token','POST','fetch',body),true);
  assert.equal(p.allow(K1_API+'/api/v1/refresh-token','POST','fetch',body),false);
  for(const [url,method]of [[RC_ORIGIN+'/','GET'],[K1_API+'/api/v1/user/delete','POST'],[K1_API+'/api/v2/user-info?export=1','GET'],['https://evil.invalid/','GET'],[K1_UI+':444/','GET'],[K1_UI+'/logout','GET']])assert.equal(p.allow(url,method,'document'),false);
});
test('KaseyaOne SSO binds target, redirect, state, authorization and callback; no device actions',()=>{
  const p=new K1Policy(rcFixtureConfig),params={client_id:'invented-client',redirect_uri:RC_ORIGIN+'/user/auth/it_complete/callback',response_mode:'form_post',response_type:'code',scope:'openid',state:'invented-state'};
  const url=K1_UI+'/connect/authorize?'+new URLSearchParams(params);
  assert.equal(new K1Policy().allow(url,'GET','document'),false);
  assert.equal(p.allow(url.replace('app.rocketcyber.com','evil.invalid'),'GET','document'),false);
  assert.equal(p.allow(url,'GET','document'),true);
  const body={clientId:params.client_id,redirectUri:params.redirect_uri,responseMode:params.response_mode,responseType:params.response_type,scope:params.scope,state:params.state,nonce:'invented-nonce',productTenantMappingId:'invented-mapping'};
  assert.equal(p.allow(K1_API+'/api/v1/connect/authorize','POST','fetch',JSON.stringify({...body,state:'other'})),false);
  assert.equal(p.allow(K1_API+'/api/v1/connect/authorize','POST','fetch',JSON.stringify(body)),true);
  assert.equal(p.allow(RC_ORIGIN+'/user/auth/it_complete/callback','POST','document','code=invented&state=other'),false);
  assert.equal(p.allow(RC_ORIGIN+'/user/auth/it_complete/callback','POST','document','code=invented&error=denied&state=invented-state'),false);
  assert.equal(p.callbackProblem,'provider_error');
  assert.equal(p.allow(RC_ORIGIN+'/user/auth/it_complete/callback','GET','document'),false);
  assert.equal(p.allow(RC_ORIGIN+'/user/auth/it_complete/callback','POST','document','code=invented&error=&state=invented-state'),true);
  assert.equal(p.allow(RC_ORIGIN+'/user/auth/it_complete/callback','POST','document','code=invented&state=invented-state'),false);
  assert.equal(p.allow(RC_ORIGIN+'/devices/delete','POST','fetch',''),false);
  assert.equal(p.allow(RC_ORIGIN+'/devices','GET','document'),false);
});

test('authentication diagnostics retain phases and bounded counters without provider data',()=>{
 const d=k1Diagnostics({stage:'product_sso',callbackProblem:'state_mismatch',pageErrors:20000,blocked:{callback:1,other:Infinity,providerSecret:'invented-secret'},token:'invented-token',url:'https://example.invalid/private',body:'invented-body'});
 assert.equal(d.callbackProblem,'state_mismatch');assert.equal(d.pageErrors,10000);assert.equal(d.blocked.callback,1);assert.equal(d.blocked.other,0);assert.ok(!JSON.stringify(d).includes('invented'));
});
