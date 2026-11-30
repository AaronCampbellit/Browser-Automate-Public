// Invented SSO provider through the production CLI; Docker networking is disabled.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { EncryptedFiles } from '../../src/crypto.ts';
import { K1_CONTEXT,K1_ISSUANCE,K1_DIAGNOSTICS,K1_UI,K1_API,k1Auth,K1Policy } from '../../src/adapters/kaseyaone-contract.ts';
import {EDR_CONTEXT} from '../../src/adapters/infocyte-contract.ts';
import {edrFixtureConfig,edrFixtureUser} from '../infocyte-fixtures.ts';
import { RC_CONTEXT,RC_ORIGIN } from '../../src/adapters/rocketcyber-contract.ts';
import { k1FixtureConfig,k1FixtureAuth } from '../kaseyaone-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE,recovery=mode.startsWith('recover'),summaries=[],calls=[],edr=mode.startsWith('recover-edr');
const denied=[];const allow=K1Policy.prototype.allow;K1Policy.prototype.allow=function(...args){const ok=mode==='refresh-blocked'&&args[0]===K1_API+'/api/v1/refresh-token'&&args[1]==='POST'?false:allow.apply(this,args);if(!ok)denied.push(args.slice(0,3));return ok;};
const log=console.log;console.log=(...args)=>{try{const v=JSON.parse(args[0]);if(v.outcome)summaries.push(v);}catch{}log(...args);};
const headers={'access-control-allow-origin':K1_UI,'access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
const launch=chromium.launch.bind(chromium);let refreshes=0;
const oauthParams=edr?{client_id:'invented-edr-client',redirect_uri:edrFixtureConfig.origin+'/k1callback',response_type:'code',scope:'profile openid',state:'invented-state'}:{client_id:'invented-client',redirect_uri:RC_ORIGIN+'/user/auth/it_complete/callback',response_mode:'form_post',response_type:'code',scope:'openid',state:'invented-state'};
const authBody={clientId:oauthParams.client_id,redirectUri:oauthParams.redirect_uri,responseMode:edr?'query':oauthParams.response_mode,responseType:oauthParams.response_type,scope:oauthParams.scope,state:oauthParams.state,nonce:null,productTenantMappingId:'invented-mapping'};
chromium.launch=async options=>{
  const browser=await launch(options),newContext=browser.newContext.bind(browser);
  browser.newContext=async options=>{
    const context=await newContext(options),newCDP=context.newCDPSession.bind(context);
    assert.ok(options.storageState.origins.every(o=>o.origin===K1_UI||o.origin===K1_API));
    context.newCDPSession=async page=>{
      const cdp=await newCDP(page),send=cdp.send.bind(cdp),pending=new Map();
      cdp.on('Fetch.requestPaused',event=>pending.set(event.requestId,event));
      cdp.send=async(method,params)=>{
        if(method!=='Fetch.continueRequest')return send(method,params);
        const event=pending.get(params.requestId);pending.delete(params.requestId);
        const request=event.request,q={method:()=>request.method,headers:()=>Object.fromEntries(Object.entries(request.headers).map(([k,v])=>[k.toLowerCase(),v])),postDataJSON:()=>request.postData?.startsWith('{')?JSON.parse(request.postData):Object.fromEntries(new URLSearchParams(request.postData))},u=new URL(request.url);
        const route={fulfill:async({status=200,headers={},contentType,body='',json})=>{if(json!==undefined){body=JSON.stringify(json);contentType='application/json';}return send('Fetch.fulfillRequest',{requestId:params.requestId,responseCode:status,responseHeaders:Object.entries({...headers,...(contentType?{'content-type':contentType}:{})}).map(([name,value])=>({name,value})),body:Buffer.from(body).toString('base64')});}};
        calls.push([u.origin,u.pathname,q.method()]);
      if(q.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(u.origin===K1_API){
        if(u.pathname==='/api/v2/user-info'){
          if(mode==='network-unsent'||mode==='rotate-identity-down'&&q.headers().authorization?.endsWith('invented-access-2'))return send('Fetch.failRequest',{requestId:params.requestId,errorReason:'ConnectionClosed'});
          if(q.headers().authorization?.endsWith('invented-access-1')&&!['fresh','preexpiry','preexpiry-outage'].includes(mode))return route.fulfill({status:401,headers,json:{error:'expired'}});
          return route.fulfill({headers,json:{...k1FixtureConfig,userEmail:mode==='wrong-account'?'other@example.invalid':k1FixtureConfig.userEmail,userId:'invented-user'}});
        }
        if(u.pathname==='/api/v1/refresh-token'){
          assert.equal(q.method(),'POST');assert.deepEqual(q.postDataJSON(),{refreshToken:'invented-refresh-1'});refreshes++;
          return route.fulfill({status:mode==='rejected'?401:mode==='preexpiry-outage'?503:200,headers,json:mode==='rejected'||mode==='preexpiry-outage'?{error:'denied'}:k1FixtureAuth(2)});
        }
        if(u.pathname==='/api/v1/connect/authorize')return route.fulfill({headers,json:{code:'invented-code'}});
      }
      if(u.origin===K1_UI&&u.pathname==='/')return route.fulfill({contentType:'text/html',body:`<html><body><script>(async()=>{let a=JSON.parse(localStorage.auth_data);let r=await fetch('${K1_API}/api/v2/user-info',{headers:{Authorization:'Bearer '+a.accessToken}});if(r.status===401){r=await fetch('${K1_API}/api/v1/refresh-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:a.refreshToken})});if(!r.ok)return;a=await r.json();localStorage.auth_data=JSON.stringify(a);await fetch('${K1_API}/api/v2/user-info',{headers:{Authorization:'Bearer '+a.accessToken}});}})();</script></body></html>`});
      if(edr&&u.origin===edrFixtureConfig.origin){
        if(u.pathname==='/css/login.fixture.css')return route.fulfill({contentType:'text/css',body:'body { color: black; }'});
        if(u.pathname==='/login')return route.fulfill({contentType:'text/html',body:`<html><body><script>const css=document.createElement('link');css.rel='stylesheet';css.href='/css/login.fixture.css';css.onload=()=>{const button=document.createElement('button');button.textContent='Log In with KaseyaOne';button.onclick=()=>{sessionStorage.k1State='invented-state';location.href='${K1_UI}/connect/authorize?${new URLSearchParams(oauthParams)}';};document.body.append(button);};document.head.append(css);</script></body></html>`});
        if(u.pathname==='/k1callback')return route.fulfill({contentType:'text/html',body:`<html><body><script>(async()=>{const p=new URLSearchParams(location.search);const r=await fetch('/api/users/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code:p.get('code'),state:p.get('state'),origin:'k1'})});if(r.ok){const a=await r.json();sessionStorage['auth-token']=a.id;sessionStorage['auth-ttl']=new Date(Date.now()+a.ttl*1000).toUTCString();}})();</script></body></html>`});
        if(u.pathname==='/api/users/login')return route.fulfill({json:{id:'invented-edr-token',ttl:3600}});
        if(u.pathname==='/api/users/me')return route.fulfill({json:{...edrFixtureUser,email:mode==='recover-edr-wrong-principal'?'other@example.invalid':edrFixtureUser.email}});
        throw Error('Unexpected EDR fixture request');
      }
      if(edr&&u.origin===K1_UI&&u.pathname==='/connect/authorize')return route.fulfill({contentType:'text/html',body:`<html><body><script>(async()=>{await fetch('${K1_API}/api/v1/connect/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(authBody)})});location.href='${edrFixtureConfig.origin}/k1callback?code=invented-code&state=${mode==='recover-edr-wrong-state'?'wrong-state':'invented-state'}';})();</script></body></html>`});
      if(u.origin===K1_UI&&u.pathname==='/connect/authorize')return route.fulfill({contentType:'text/html',body:`<html><body><script>(async()=>{await fetch('${K1_API}/api/v1/connect/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(${JSON.stringify(authBody)})});const f=document.createElement('form');f.method='POST';f.action='${RC_ORIGIN}/user/auth/it_complete/callback';for(const[k,v]of Object.entries({code:'invented-code',error:'',state:'${mode==='recover-wrong-state'?'wrong-state':oauthParams.state}'})){const x=document.createElement('input');x.name=k;x.value=v;f.append(x);}document.body.append(f);f.submit();})();</script></body></html>`});
      if(u.origin===RC_ORIGIN&&u.pathname==='/'){
        if(q.headers().cookie?.includes('_console_session=invented-recovered'))return route.fulfill({contentType:'text/html',body:'<html><body>Product session</body></html>'});
        return route.fulfill({contentType:'text/html',body:`<html><body><button id="itc-login" aria-label="Login with KaseyaOne" onclick="document.querySelector('form').requestSubmit()">Login with KaseyaOne</button><form action="/user/auth/it_complete" method="POST"><input name="authenticity_token" value="invented-csrf"><input name="state" value="invented-state"></form></body></html>`});
      }
      if(u.origin===RC_ORIGIN&&u.pathname==='/user/auth/it_complete')return route.fulfill({status:303,headers:{location:K1_UI+'/connect/authorize?'+new URLSearchParams(oauthParams)}});
      if(u.origin===RC_ORIGIN&&u.pathname==='/user/auth/it_complete/callback'){
        assert.deepEqual(q.postDataJSON(),{code:'invented-code',error:'',state:'invented-state'});
        return route.fulfill({status:303,headers:{location:'/', 'set-cookie':'_console_session=invented-recovered; Path=/; Secure; HttpOnly; SameSite=Lax'}});
      }
      throw Error('Unexpected fixture request');
      };return cdp;
    };return context;
  };return browser;
};
process.argv[2]=recovery?'recover':'verify-session';await import('../../src/adapters/kaseyaone-cli.ts');
assert.ok(refreshes<=1);const crypto=new EncryptedFiles('/credentials/key.pem');
if(['fresh','preexpiry','refresh','recover','recover-edr'].includes(mode)){
  if(process.exitCode)console.log(JSON.stringify({calls,denied}));
  assert.equal(process.exitCode,undefined);const checkpoint=crypto.read('/state/checkpoint.enc',K1_CONTEXT);assert.equal(k1Auth(checkpoint.session).refreshToken,mode==='fresh'?'invented-refresh-1':'invented-refresh-2');
  const restored=await launch({headless:false,chromiumSandbox:true});
  try{const c=await restored.newContext({storageState:checkpoint.session.storageState});assert.equal((await c.cookies(RC_ORIGIN)).length,0);await c.route('**/*',r=>r.fulfill({contentType:'text/html',body:'<html></html>'}));const page=await c.newPage();await page.goto(K1_UI);assert.equal(await page.evaluate(()=>JSON.parse(localStorage.auth_data).refreshToken),mode==='fresh'?'invented-refresh-1':'invented-refresh-2');}finally{await restored.close();}
  if(recovery){const product=crypto.read('/data/product.enc',edr?EDR_CONTEXT:RC_CONTEXT);assert.ok(product.storageState.origins.every(o=>o.origin===(edr?edrFixtureConfig.origin:RC_ORIGIN)));assert.ok(!JSON.stringify(product).includes('invented-refresh'));if(edr)assert.equal(product.sessionStorage[0].values['auth-token'],'invented-edr-token');else assert.equal(product.storageState.cookies[0].httpOnly,true);}
}else{assert.equal(process.exitCode,1);assert.equal(existsSync('/data/product.enc'),false);if(mode==='wrong-account'||mode==='rejected'||mode==='refresh-blocked')assert.equal(existsSync('/state/checkpoint.enc'),false);process.exitCode=0;}
assert.equal(calls.filter(([origin,path])=>origin===RC_ORIGIN&&path.includes('devices')).length,0);
const receipt=crypto.read('/state/issuance.enc',K1_ISSUANCE);assert.equal(receipt.finalized,true);
if(mode==='network-unsent'){assert.equal(receipt.state,'unsent');assert.equal(refreshes,0);assert.equal(receipt.candidate,undefined);}
if(mode==='rotate-identity-down'){assert.equal(receipt.state,'response_saved');assert.equal(k1Auth(receipt.candidate).refreshToken,'invented-refresh-2');assert.equal(existsSync('/state/checkpoint.enc'),false);assert.equal(refreshes,1);}
if(mode==='preexpiry-outage'){assert.equal(receipt.status,503);assert.equal(existsSync('/state/checkpoint.enc'),false);assert.equal(receipt.candidate,undefined);}
if(mode==='preexpiry'){assert.equal(receipt.state,'response_saved');assert.equal(refreshes,1);}
const diag=new EncryptedFiles('/credentials/key.pem').read('/data/diagnostics.enc',K1_DIAGNOSTICS);if(mode==='refresh'||mode==='rejected'){assert.equal(diag.refreshAttempted,true);assert.equal(diag.refreshRequests,1);assert.equal(diag.refreshHttpStatus,mode==='rejected'?401:200);assert.equal(diag.refreshAccepted,mode==='refresh');}
if(mode==='refresh-blocked'){assert.equal(diag.refreshAttempted,false);assert.equal(diag.blockedRefreshRequests,1);assert.ok(diag.blockedRequiredRequests>=1);assert.equal(diag.refreshHttpStatus,undefined);assert.equal(refreshes,0);}
console.log('PASS: KaseyaOne browser fixture '+mode+'; scoped native refresh/restart and product callback');
