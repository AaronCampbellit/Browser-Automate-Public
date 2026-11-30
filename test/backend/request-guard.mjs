// Actual HTTP redirects, not Playwright-fulfilled responses. Invented provider
// runs inside the same network-none container as sandboxed Chromium.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {chromium} from 'playwright';
import {guardPage} from '../../src/request-guard.ts';
import {rcAllowed,rcUrl,RC_ORIGIN} from '../../src/adapters/rocketcyber-contract.ts';
import {rcFixtureConfig} from '../rocketcyber-fixtures.ts';
import {tlAllowed,tlConfig,tlBody,TL_API,TL_ORIGIN,TL_LIST} from '../../src/adapters/threatlocker-contract.ts';
import {allowedRequest,LIST_PAGE} from '../../src/browser.ts';
let status=302,target='/users/sign_out',startPath='',hits=[],frameBody=null;
const server=createServer((req,res)=>{hits.push({url:req.url,method:req.method});if(req.url===startPath){res.writeHead(status,{location:target});res.end();}else{res.writeHead(200,{'content-type':'text/html'});res.end(req.url==='/frame-page'&&frameBody?frameBody:'<html>Invented response</html>');}});
let browser;
try{
 await new Promise(r=>server.listen(0,'0.0.0.0',r));const local='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,chromiumSandbox:true,args:['--site-per-process']});
 const cases=[
  {name:'RocketCyber',origin:RC_ORIGIN,start:new URL(rcUrl(rcFixtureConfig,1)).pathname+new URL(rcUrl(rcFixtureConfig,1)).search,bad:'/users/sign_out',good:new URL(rcUrl(rcFixtureConfig,2)).pathname+new URL(rcUrl(rcFixtureConfig,2)).search,allow:q=>rcAllowed(q.url,q.method,rcFixtureConfig)},
  {name:'Lenovo',origin:new URL(LIST_PAGE).origin,start:new URL(LIST_PAGE).pathname,bad:'/logout',good:'/us/lenovopro/en/',allow:q=>allowedRequest(q.url,q.method,q.resourceType)},
 ];
 for(const c of cases){
  const navigate=async(path,successful=false)=>{
   const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
   try{
    await guardPage(context,page,q=>{const u=new URL(q.url);return u.origin===local&&c.allow({...q,url:c.origin+u.pathname+u.search});});
    const pending=page.goto(local+path);
    if(successful)await pending;else await pending.catch(()=>{});
   }finally{await context.close();}
  };
  for(const code of [301,302,303,307,308]){
   status=code;startPath=c.start;target=c.bad;hits=[];
   await navigate(c.start);assert.deepEqual(hits.map(h=>h.url),[c.start]);
   hits=[];await navigate(c.bad);assert.equal(hits.length,0);
   target=c.good;hits=[];await navigate(c.start,true);assert.deepEqual(hits.map(h=>h.url),[c.start,c.good]);
   target=local.replace('127.0.0.1','localhost')+c.good;hits=[];
   await navigate(c.start);assert.deepEqual(hits.map(h=>h.url),[c.start]);
  }
  console.log('PASS: '+c.name+' direct and redirected forbidden paths/origins blocked; approved redirects retained');
 }
 for(const code of [301,302,303,307,308]){
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
  await guardPage(context,page,(_q,redirected)=>!redirected);
  status=code;startPath='/entry';target='/redirected';hits=[];
  await page.goto(local+startPath).catch(()=>{});assert.deepEqual(hits.map(h=>h.url),[startPath]);await context.close();
 }
 console.log('PASS: action/authentication transport rejects implicit redirects; explicit reviewed routing remains required');
 const cfg=tlConfig({schema:1,organizationId:'11111111-1111-4111-8111-111111111111',organizationName:'Invented organization',maxPages:4});
 const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
 await guardPage(context,page,q=>{const u=new URL(q.url);return u.origin===local&&tlAllowed((u.pathname.startsWith('/portalApi/')?TL_API:TL_ORIGIN)+u.pathname+u.search,q.method,q.postData,cfg);});
 startPath=TL_LIST;target='/portalApi/Computer/ComputerUpdateMaintenanceMode';
 for(const code of [307,308]){
  status=code;await page.goto(local+'/devices');hits=[];
  await page.evaluate(async({path,body})=>fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(()=>null,()=>null),{path:TL_LIST,body:tlBody(1)});
  assert.deepEqual(hits,[{url:TL_LIST,method:'POST'}]);
 }
 await context.close();console.log('PASS: ThreatLocker 307/308 redirects cannot forward an approved read POST to a mutation');
 // Real network iframe redirects use the same per-hop guard as the main page.
 for(const code of [301,302,303,307,308]){
  for(const approved of [false,true]){
   const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
   await guardPage(context,page,q=>new URL(q.url).origin===local&&!new URL(q.url).pathname.startsWith('/forbidden'),approved?[local]:[]);
   status=code;startPath='/frame-start';target='/forbidden-logout';hits=[];
   frameBody='<iframe src="/frame-start"></iframe>';
   await page.goto(local+'/frame-page');
   assert.deepEqual(hits.map(h=>h.url),approved?['/frame-page','/frame-start']:['/frame-page']);
   target='/frame-good';hits=[];await page.reload();
   assert.deepEqual(hits.map(h=>h.url),approved?['/frame-page','/frame-start','/frame-good']:['/frame-page']);
   target=local.replace('127.0.0.1','localhost')+'/frame-good';hits=[];await page.reload();
   assert.deepEqual(hits.map(h=>h.url),approved?['/frame-page','/frame-start']:['/frame-page']);
   await context.close();
  }
 }
 console.log('PASS: frames remain blocked by default; approved frames retain all redirect path/origin checks');
 // Deliberately allow a different site in this fixture: it must fail closed
 // before a new renderer can execute unguarded subresource requests.
 {
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
  const other=local.replace('127.0.0.1','127.0.0.2');
  await guardPage(context,page,()=>true,[other]);
  startPath='';hits=[];frameBody='<iframe src="'+other+'/frame-good"></iframe>';
  const closed=page.waitForEvent('close',{timeout:5000});
  await page.goto(local+'/frame-page').catch(()=>{});await closed;
  await context.close();
 }
 console.log('PASS: frames requiring a separate renderer close the guarded page');
}finally{await browser?.close();await new Promise(r=>server.close(r));}
