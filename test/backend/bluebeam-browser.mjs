// Invented transport; production CLI and sandboxed network-none Chromium.
import{chromium}from'playwright';import assert from'node:assert/strict';import{existsSync}from'node:fs';import{EncryptedFiles}from'../../src/crypto.ts';
import{BB_ORIGIN,BB_API,BB_ISSUER,BB_CONTEXT,BB_RESULT,BB_QUERIES}from'../../src/adapters/bluebeam-contract.ts';import{bbFixtureRead,bbFixtureProfile}from'../bluebeam-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE,calls=[];let profiles=0,userReads=0;const launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{const browser=await launch(options),newContext=browser.newContext.bind(browser);browser.newContext=async options=>{
 assert.equal(options.javaScriptEnabled,false);assert.equal(options.serviceWorkers,'block');const context=await newContext(options);
 await context.route('**/*',route=>{const q=route.request(),url=q.url();calls.push(url);
 if(url===BB_ORIGIN+'/org-admin/home')return route.fulfill({contentType:'text/html',body:'<html><script>fetch("/remove-user",{method:"DELETE"})</script></html>'});
 if(q.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':BB_ORIGIN,'access-control-allow-methods':'POST, GET','access-control-allow-headers':'authorization,content-type,x-bluebeam-client-id,cache-control'}});
 assert.ok(q.headers().authorization?.startsWith('Bearer invented.'));if(mode==='expired')return route.fulfill({status:401,json:{error:'expired'}});
 let data;if(url===BB_ISSUER+'/v1/userinfo'){assert.equal(q.method(),'GET');data=bbFixtureProfile();profiles++;if(mode==='wrong-account'||mode==='principal-change'&&profiles===2)data.sub='other';return route.fulfill({json:data,headers:{'access-control-allow-origin':BB_ORIGIN}});}
 assert.equal(url,BB_API);assert.equal(q.method(),'POST');assert.equal(q.headers()['x-bluebeam-client-id'],'org-admin-web');const body=q.postDataJSON(),op=Object.keys(BB_QUERIES).find(k=>BB_QUERIES[k]===body.query);assert.ok(op);data=bbFixtureRead(op,body.variables.after);
 if(op==='users'){userReads++;if(mode==='duplicate-page'&&userReads===2)data.organizationMembers.users[0].bbId='person-000';if(mode==='assignment-change'&&userReads===3)data.organizationMembers.users[0].assignedSubscription=null;}
 return route.fulfill({json:{data},headers:{'access-control-allow-origin':BB_ORIGIN}});
 });return context;};return browser;};
process.argv[2]='verify-session';await import('../../src/adapters/bluebeam-cli.ts');
if(mode==='success'){assert.equal(process.exitCode,undefined);const crypto=new EncryptedFiles('/credentials/key.pem'),r=crypto.read('/data/inventory.enc',BB_RESULT),s=crypto.read('/state/session.enc',BB_CONTEXT);assert.equal(r.users.length,101);assert.equal(r.licenses.length,1);assert.equal(r.renewals.length,1);assert.equal(userReads,4);assert.ok(!JSON.stringify(r).includes('not-collected'));assert.equal(s.bootstrap,undefined);}else{assert.equal(process.exitCode,1);assert.equal(existsSync('/data/inventory.enc'),false);assert.equal(existsSync('/state/session.enc'),false);process.exitCode=0;}
console.log('PASS: Bluebeam browser fixture '+mode);
