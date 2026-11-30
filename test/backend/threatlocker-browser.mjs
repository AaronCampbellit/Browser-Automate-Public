// Invented provider responses through the real browser/CLI; Docker has no network.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {EncryptedFiles} from '../../src/crypto.ts';
import {tlBody,TL_API,TL_LIST,TL_ORIGIN,TL_RESULT,TL_CONTEXT} from '../../src/adapters/threatlocker-contract.ts';
const config=JSON.parse(readFileSync('/credentials/config.json','utf8')), mode=process.env.RBA_FIXTURE_MODE??'success';
const org=config.organizationId, calls=[],completedPages=[];let forbidden=0,rawHeaderCalls=0,identityCalls=0;
const outputs=[],log=console.log;console.log=(...args)=>{if(args.length===1&&typeof args[0]==='string'&&args[0].startsWith('{'))outputs.push(JSON.parse(args[0]));log(...args);};
const launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{
  const browser=await launch(options),newContext=browser.newContext.bind(browser);
  browser.newContext=async options=>{
    const context=await newContext(options);
    context.on('request',request=>{
      if(mode==='headers-unavailable'&&request.url()===TL_API+TL_LIST)request.allHeaders=async()=>{rawHeaderCalls++;throw new Error('Synthetic raw header metadata unavailable');};
    });
    const newPage=context.newPage.bind(context);
    context.newPage=async()=>{
      const page=await newPage(),wait=page.waitForRequest.bind(page);
      // Keep the policy-denial regression bounded; the actual browser guard
      // still receives and rejects the invented unsupported request.
      if(mode==='unsupported-body')page.waitForRequest=(predicate,options)=>wait(predicate,{...options,timeout:2500});
      return page;
    };
    await context.route('**/*',async route=>{
      const q=route.request(),u=new URL(q.url());
      const headers={'access-control-allow-origin':TL_ORIGIN,'access-control-allow-credentials':'true','access-control-allow-headers':q.headers()['access-control-request-headers']??'content-type','access-control-allow-methods':'GET,POST,OPTIONS'};
      if(q.method()==='OPTIONS')return route.fulfill({status:204,headers});
      if(u.pathname==='/portalApi/Authentication'&&mode==='expired')return route.fulfill({status:401,headers,json:{}});
      if(u.origin===TL_ORIGIN)return route.fulfill({contentType:'text/html',body:`<script>(async()=>{const auth=fetch('${TL_API}/portalApi/Authentication',{credentials:'include'});${mode==='cancelled-seed'?'':'await auth;'}const controller=new AbortController();${mode==='cancelled-seed'?'setTimeout(()=>controller.abort(),50);':''}await fetch('${TL_API+TL_LIST}',{method:'POST',headers:{'content-type':'application/json','authorization':'Bearer invented-fixture-only','x-tl-session':'invented-header'},credentials:'include',signal:controller.signal,body:JSON.stringify(${JSON.stringify({...tlBody(1),...(mode==='unsupported-body'?{childOrganizations:true}:{})})})}).catch(()=>{});fetch('${TL_API}/portalApi/Computer/ComputerUpdateMaintenanceMode',{method:'POST',body:'{}'}).catch(()=>{});})();</script>`});
      if(u.pathname==='/portalApi/Authentication'){
        identityCalls++;
        if(mode==='cancelled-seed'&&identityCalls===1)await new Promise(resolve=>setTimeout(resolve,200));
        if(mode==='final-identity-network'&&identityCalls===2)return route.abort('connectionreset');
        return route.fulfill({headers,json:{user:{userId:'22222222-2222-4222-8222-222222222222',canLogin:true},managedOrganization:{organizationId:mode==='wrong-account'?'33333333-3333-4333-8333-333333333333':org,name:config.organizationName}}});
      }
      if(u.pathname===TL_LIST){
        assert.equal(q.headers().authorization,'Bearer invented-fixture-only');assert.equal(q.headers()['x-tl-session'],'invented-header');
        assert.deepEqual(q.postDataJSON(),tlBody(q.postDataJSON().pageNumber));
        const p=q.postDataJSON().pageNumber;calls.push(p);
        if(mode==='seed-network'&&calls.length===1)return route.abort('connectionreset');
        if(mode==='inventory-network'&&calls.length===2)return route.abort('connectionreset');
        if(mode==='transient'&&calls.length===2)return route.fulfill({status:503,headers,json:{}});
        completedPages.push(p);
        return route.fulfill({headers,json:Array.from({length:p===1?25:2},(_,i)=>({computerId:`10000000-0000-4000-8000-${String((p-1)*25+i).padStart(12,'0')}`,organizationId:org,hostname:`EXAMPLE-${(p-1)*25+i}`,group:'Example',operatingSystem:'Example OS',threatLockerVersion:'1.0',mode:'Secure',lastCheckin:'2026-01-01T00:00:00Z',maintenanceEndDate:null,isDeleted:false,totalRows:27}))});
      }
      forbidden++;return route.abort();
    });return context;
  };return browser;
};
process.argv[2]='verify-session';await import('../../src/adapters/threatlocker-cli.ts');
assert.equal(forbidden,0);
assert.equal(rawHeaderCalls,0,'bootstrap must not wait for raw browser header metadata');
if(!['wrong-account','expired','unsupported-body'].includes(mode)){
  assert.equal(process.exitCode,undefined);
  const crypto=new EncryptedFiles('/credentials/key.pem'),result=crypto.read('/data/inventory.enc',TL_RESULT);
  assert.equal(result.devices.length,27);assert.equal(result.complete,true);assert.equal(completedPages.filter(p=>p===2).length,2);
  if(mode==='cancelled-seed')assert.deepEqual(calls,[1,2,1,2],'pre-identity cancelled portal request must not reach provider');
  assert.equal(crypto.read('/state/session.enc',TL_CONTEXT).organizationId,org);
}else{
  assert.equal(process.exitCode,1);assert.equal(calls.length,0);assert.equal(existsSync('/data/inventory.enc'),false);assert.equal(existsSync('/state/session.enc'),false);
  assert.equal(outputs.at(-1).code,mode==='wrong-account'?'account_mismatch':mode==='expired'?'authentication_required':'source_schema_invalid');
  if(mode==='unsupported-body'){assert.equal(outputs.at(-1).diagnostics.inventoryRequestObserved,false);assert.equal(outputs.at(-1).diagnostics.networkFailure,undefined);assert.equal(outputs.at(-1).diagnostics.blockedRequiredRequests,1);}
  process.exitCode=0;
}
console.log('PASS: ThreatLocker browser fixture '+mode+'; isolated browser, scoped reads, encrypted output, no provider requests');
