// Invented provider transport only; production authentication CLI and browser policy.
import { chromium, request } from 'playwright';import assert from 'node:assert/strict';import { createServer } from 'node:http';
import { EncryptedFiles } from '../../src/crypto.ts';
import { AD_CONTEXT,AD_AUTH_CONTEXT,AD_TOKEN_URL,AD_ORIGIN,adSession } from '../../src/adapters/autodesk-contract.ts';
import { adRotated } from '../../src/adapters/autodesk-auth-contract.ts';import { adFixtureConfig,adFixtureAuthResponse } from '../autodesk-fixtures.ts';
import { existsSync } from 'node:fs';
const mode=process.env.RBA_FIXTURE_MODE,bootstrap=mode.startsWith('bootstrap'),responses=new Map(),calls=[];let authorize,nonce,receiptPending=false;
const results=[],log=console.log;console.log=(value)=>{if(typeof value==='string'&&value.startsWith('{'))results.push(JSON.parse(value));log(value);};
const server=createServer((req,res)=>{const value=responses.get(req.url);assert.ok(value);res.writeHead(value.status,value.headers??{});res.end(value.body??'');});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const transport=await request.newContext();const local='http://127.0.0.1:'+server.address().port,launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{
 const browser=await launch(options),newContext=browser.newContext.bind(browser),close=browser.close.bind(browser);
 browser.close=async()=>{assert.equal(receiptPending,false,'browser closed before token receipt settled');return close();};
 browser.newContext=async options=>{
  assert.equal(options.javaScriptEnabled,bootstrap);if(!bootstrap)assert.equal(options.storageState.cookies.length,0);
  const context=await newContext(options),originalRoute=context.route.bind(context),newPage=context.newPage.bind(context);
  if(mode==='refresh-page-abort')context.newPage=async()=>{
   const page=await newPage(),evaluate=page.evaluate.bind(page);
   page.evaluate=(fn,arg)=>arg?.url===AD_TOKEN_URL?evaluate(async({url,form})=>{
    const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(form),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(50)});return r.status;
   },arg):evaluate(fn,arg);return page;
  };
  await originalRoute('**/*',route=>{assert.equal(route.request().method(),'OPTIONS');assert.equal(route.request().url(),AD_TOKEN_URL);return route.fulfill({status:204,headers:{'access-control-allow-origin':AD_ORIGIN,'access-control-allow-methods':'POST','access-control-allow-headers':'content-type'}});});
  context.route=async(pattern,handler)=>originalRoute(pattern,async route=>{
   route.fetch=async options=>{
    assert.equal(options.maxRedirects,0);const q=route.request(),u=new URL(q.url());calls.push(q.url());let value;
    if(u.pathname==='/authentication/v2/authorize'){authorize=u;nonce=u.searchParams.get('nonce');value={status:302,headers:{location:'https://idp.auth.autodesk.com/as/authorize'+u.search}};}
    else if(u.pathname==='/as/authorize')value={status:302,headers:{location:'https://signin.autodesk.com/?flowId=invented-flow'}};
    else if(u.origin==='https://signin.autodesk.com'&&u.pathname==='/')value={status:200,body:'<html><script src="/fixture.js"></script></html>',headers:{'content-type':'text/html'}};
    else if(u.pathname==='/fixture.js')value={status:200,headers:{'content-type':'text/javascript'},body:'fetch("https://idp.auth.autodesk.com/as/flows/invented-flow").then(r=>r.json()).then(r=>location.href=r.resumeUrl); fetch("https://developer.api.autodesk.com/authentication/v2/token",{method:"POST",body:"grant_type=refresh_token&refresh_token=wrong"}).catch(()=>{});'};
    else if(u.pathname==='/as/flows/invented-flow')value={status:200,headers:{'content-type':'application/json','access-control-allow-origin':'https://signin.autodesk.com'},body:JSON.stringify({status:'RESUME',id:'invented-flow',resumeUrl:'https://idp.auth.autodesk.com/as/resume/invented-flow'})};
    else if(u.pathname==='/as/resume/invented-flow')value={status:302,headers:{location:AD_ORIGIN+'/auth/empty-page?'+new URLSearchParams({state:mode==='bootstrap-state-mismatch'?'wrong':authorize.searchParams.get('state'),...(mode==='bootstrap-login-required'?{error:'login_required'}:{code:'invented-code'})})}};
    else if(q.url()===AD_TOKEN_URL){
     assert.ok(options.timeout>0&&options.timeout<=25000);
     if(mode==='refresh-response-lost')throw Error('Timeout fixture token response lost');
     if(mode==='refresh-page-abort'){receiptPending=true;await new Promise(r=>setTimeout(r,250));receiptPending=false;}
     const form=new URLSearchParams(q.postData());assert.equal(form.get('grant_type'),bootstrap?'authorization_code':'refresh_token');
     if(bootstrap){assert.equal(form.get('code'),'invented-code');assert.ok(form.get('code_verifier'));}else assert.ok(form.get('refresh_token').startsWith('invented-original'));
     const response=adFixtureAuthResponse(undefined,nonce);let b=JSON.parse(response.text);
     if(mode==='refresh-wrong-identity'){const a=JSON.parse(Buffer.from(b.access_token.split('.')[1],'base64url').toString());a.userid='other';b.access_token=['invented',Buffer.from(JSON.stringify(a)).toString('base64url'),'signature'].join('.');}
     value={status:mode==='refresh-rejected'?400:mode==='refresh-redirect'?302:200,headers:{'content-type':'application/json','access-control-allow-origin':AD_ORIGIN,...(mode==='refresh-redirect'?{location:'https://unreviewed.invalid/never'}:{})},body:JSON.stringify(b)};
    }else assert.fail('unexpected fixture request');
    const key='/'+responses.size;responses.set(key,value);const result=await transport.get(local+key,{maxRedirects:0});
    if(mode==='refresh-body-lost'&&q.url()===AD_TOKEN_URL)result.text=async()=>{throw Error('ECONNECTIONRESET fixture body lost');};
    return result;
   };
   return handler(route);
  });return context;
 };return browser;
};
process.argv[2]='renew';await import('../../src/adapters/autodesk-auth-cli.ts');
const crypto=new EncryptedFiles('/credentials/key.pem');
if(mode==='refresh-response-lost'||mode==='refresh-body-lost'){
 assert.equal(process.exitCode,1);assert.equal(existsSync('/data/auth-response.enc'),false);assert.equal(calls.filter(u=>u===AD_TOKEN_URL).length,1);
 assert.equal(results.at(-1).code,'network_error');assert.equal(results.at(-1).diagnostics.refreshResponseReceived,mode==='refresh-body-lost');
 assert.equal(results.at(-1).diagnostics.refreshResponseSaved,false);assert.equal(results.at(-1).diagnostics.refreshRequests,1);
 assert.equal(results.at(-1).diagnostics.networkFailure,mode==='refresh-body-lost'?'connection':'timeout');process.exitCode=0;
}else if(mode==='bootstrap-login-required'||mode==='bootstrap-state-mismatch'){
 assert.equal(process.exitCode,1);assert.equal(existsSync('/data/auth-response.enc'),false);assert.equal(calls.filter(u=>u===AD_TOKEN_URL).length,0);process.exitCode=0;
}else{
 assert.equal(process.exitCode,undefined);const response=crypto.read('/data/auth-response.enc',AD_AUTH_CONTEXT),session=adSession(crypto.read('/state/auth-input.enc',AD_CONTEXT),adFixtureConfig);
 assert.equal(calls.filter(u=>u===AD_TOKEN_URL).length,1);
 if(['refresh-rejected','refresh-wrong-identity','refresh-redirect'].includes(mode))assert.throws(()=>adRotated(session,adFixtureConfig,response));
 else {const updated=adRotated(session,adFixtureConfig,response);assert.equal(updated.bootstrap,undefined);assert.ok(JSON.stringify(updated).includes('invented-replacement'));}
}
await transport.dispose();await new Promise(r=>server.close(r));console.log('PASS: Autodesk authentication browser fixture '+mode);
