// Invented Autodesk responses, production CLI, pinned network-none Chromium.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { EncryptedFiles } from '../../src/crypto.ts';
import { AD_ORIGIN, AD_PROFILE, AD_CATALOG, AD_CONTEXT, AD_RESULT } from '../../src/adapters/autodesk-contract.ts';
import { adFixtureRead } from '../autodesk-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE,calls=[],summaries=[];const log=console.log;console.log=(...args)=>{try{const v=JSON.parse(args[0]);if(v.outcome)summaries.push(v);}catch{}log(...args);};let profiles=0,userReads=0;
const launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{
  const browser=await launch(options),newContext=browser.newContext.bind(browser);
  browser.newContext=async options=>{
    assert.equal(options.javaScriptEnabled,false);assert.equal(options.serviceWorkers,'block');const context=await newContext(options);
    await context.route('**/*',route=>{
      const q=route.request(),url=q.url(),u=new URL(url);assert.equal(q.method(),'GET');calls.push(url);
      if(mode==='entry-unavailable'&&url===AD_ORIGIN+'/uma/user-list/users')return route.fulfill({status:503,body:'invented outage'});
      if(mode==='catalog-denied'&&url===AD_CATALOG||mode==='profile-denied'&&url===AD_PROFILE)return route.fulfill({status:403,body:'invented denial'});
      if(url===AD_ORIGIN+'/uma/user-list/users')return route.fulfill({contentType:'text/html',body:'<html><script>fetch("/api/delete-user",{method:"DELETE"})</script></html>'});
      if(url===AD_CATALOG)assert.equal(q.headers().authorization,undefined);else assert.ok(q.headers().authorization?.startsWith('Bearer invented.'));
      if(mode==='expired')return route.fulfill({status:401,json:{error:'expired'}});
      const data=adFixtureRead(url);
      if(url===AD_PROFILE){profiles++;if(mode==='wrong-account'||mode==='principal-change'&&profiles===2)data.userId='wrong-user';}
      if(u.pathname.endsWith('/users')){userReads++;if(mode==='duplicate-page'&&userReads===2)data.users[0].oxygenId='user-0000';
        if(mode==='assignment-change'&&userReads===3)data.users[0].assignments=[];}
      return route.fulfill({json:data,...(url===AD_PROFILE?{headers:{'set-cookie':'load-balancer=fixture; Path=/; Secure; HttpOnly'}}:{})});
    });return context;
  };return browser;
};
process.argv[2]='verify-session';await import('../../src/adapters/autodesk-cli.ts');
if(mode==='success'){
  assert.equal(process.exitCode,undefined);const crypto=new EncryptedFiles('/credentials/key.pem');
  const result=crypto.read('/data/inventory.enc',AD_RESULT),session=crypto.read('/state/session.enc',AD_CONTEXT);
  assert.equal(result.users.length,101);assert.equal(result.products.length,1);assert.equal(result.unlistedAssignmentPools.length,1);
  assert.equal(calls.filter(p=>new URL(p).pathname.startsWith('/api/')&&new URL(p).pathname.endsWith('/users')).length,4);assert.ok(!JSON.stringify(result).includes('must-not-be-retained'));
  assert.ok(!session.storageState.cookies.some(p=>p.name==='load-balancer'));
}else{if(['catalog-denied','profile-denied'].includes(mode)){assert.equal(summaries.at(-1).code,'permission_denied');assert.equal(summaries.at(-1).diagnostics.httpStatus,403);assert.equal(summaries.at(-1).diagnostics.endpoint,mode==='catalog-denied'?'catalog':'profile');}if(mode==='entry-unavailable'){assert.equal(summaries.at(-1).code,'source_unavailable');assert.equal(summaries.at(-1).diagnostics.httpStatus,503);}assert.equal(process.exitCode,1);assert.equal(existsSync('/data/inventory.enc'),false);assert.equal(existsSync('/state/session.enc'),false);process.exitCode=0;}
console.log('PASS: Autodesk browser fixture '+mode+'; identity, complete users/licenses and scoped encrypted state');
