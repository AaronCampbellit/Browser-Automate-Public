import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import { failureDiagnostics, networkFailure } from '../diagnostics.ts';
import { retryRead } from '../read-retry.ts';
import { retryAfter } from '../browser.ts';
import { tlConfig,tlSession,tlIdentity,tlCollect,tlBody,tlAllowed,TL_ORIGIN,TL_API,TL_LIST,TL_CONTEXT,TL_RESULT } from './threatlocker-contract.ts';

const encrypted=new EncryptedFiles('/credentials/key.pem');
let browser:Browser|undefined;
let page:Page|undefined;
const diagnostics:Record<string,unknown>={stage:'browser_start',blockedAuthenticationRequests:0,blockedRequiredRequests:0,inventoryRequestObserved:false,browserPageClosed:false,browserDisconnected:false};
const bridge=createServer(client=>{const upstream=createConnection('/egress/proxy.sock');client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());client.pipe(upstream).pipe(client);});
const abort=new AbortController();
const timer=setTimeout(()=>{abort.abort();void browser?.close();},300000);
let identityVerified=false;
try {
  requireThat(['collect','verify-session'].includes(process.argv[2]),'configuration_invalid');
  const config=tlConfig(JSON.parse(readPrivate('/credentials/config.json').toString()));
  const session=tlSession(encrypted.read('/state/'+(process.argv[2]==='verify-session'?'session-candidate.enc':'session.enc'),TL_CONTEXT),config);
  await new Promise<void>(resolve=>bridge.listen(18080,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:false,chromiumSandbox:true,proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
  browser.on('disconnected',()=>{diagnostics.browserDisconnected=true;});
  const context=await browser.newContext({storageState:session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>,locale:session.locale,timezoneId:session.timezone,serviceWorkers:'block',acceptDownloads:false});
  await context.addInitScript(list=>{for(const s of list)if(location.origin===s.origin)for(const [k,v] of Object.entries(s.values))sessionStorage.setItem(k,v);},session.sessionStorage);
  context.on('response',response=>{
    const u=new URL(response.url());if(u.origin!==TL_API)return;
    if(u.pathname==='/portalApi/Authentication')diagnostics.authenticationHttpStatus=response.status();
    if(u.pathname===TL_LIST)diagnostics.inventoryHttpStatus=response.status();
  });
  context.on('requestfailed',request=>{
    const failure=request.failure()?.errorText??'';
    if(!/BLOCKED_BY_CLIENT|ERR_ABORTED/.test(failure))diagnostics.networkFailure=networkFailure(failure);
  });
  await context.route('**/*',async route=>{
    const q=route.request(),u=new URL(q.url());
    if(!tlAllowed(q.url(),q.method(),q.postData(),config)){
      if(u.origin===TL_API&&/^\/portalApi\/(AuthToken\/|Authentication)/.test(u.pathname))diagnostics.blockedAuthenticationRequests=Number(diagnostics.blockedAuthenticationRequests)+1;
      if(u.origin===TL_API&&u.pathname===TL_LIST&&q.method()==='POST')diagnostics.blockedRequiredRequests=Number(diagnostics.blockedRequiredRequests)+1;
      return route.abort('blockedbyclient');
    }
    // Do not suspend a portal-owned request behind identity verification: the
    // portal can cancel it meanwhile, invalidating the CDP interception. Deny
    // it immediately; our complete scoped reads start after verified identity.
    if(u.origin===TL_API&&u.pathname===TL_LIST&&q.method()==='POST'&&!identityVerified)return route.abort('blockedbyclient');
    return route.fallback({headers:{...q.headers(),'cache-control':'no-cache','pragma':'no-cache'}});
  });
  page=await context.newPage();
  page.on('close',()=>{diagnostics.browserPageClosed=true;});
  await guardPage(context,page,q=>{
    const allowed=tlAllowed(q.url,q.method,q.postData,config),u=new URL(q.url);
    if(!allowed&&u.origin===TL_API&&u.pathname===TL_LIST&&q.method==='POST')diagnostics.blockedRequiredRequests=Number(diagnostics.blockedRequiredRequests)+1;
    return allowed&&(q.url!==TL_API+TL_LIST||q.method!=='POST'||identityVerified);
  });
  const activePage=page;
  const authWait=page.waitForResponse(r=>r.url()===TL_API+'/portalApi/Authentication'&&r.request().method()==='GET',{timeout:45000});
  const requestWait=page.waitForRequest(r=>r.url()===TL_API+TL_LIST&&r.method()==='POST'&&tlAllowed(r.url(),r.method(),r.postData(),config),{timeout:45000});
  // Install rejection handlers immediately while navigation is pending.
  void authWait.catch(()=>{});void requestWait.catch(()=>{});
  diagnostics.stage='navigation';
  await page.goto(TL_ORIGIN+'/devices',{waitUntil:'domcontentloaded',timeout:45000});
  diagnostics.stage='authentication';
  const auth=await authWait;
  requireThat(auth.status()!==401&&auth.status()!==403,'authentication_required');requireThat(auth.ok(),'source_unavailable');
  const authText=await auth.text();requireThat(authText.length<=2*1024*1024);tlIdentity(JSON.parse(authText),config);identityVerified=true;
  diagnostics.stage='inventory_request';
  const initial=await requestWait.catch(error=>{
    if(error instanceof Error&&error.name==='TimeoutError'){
      if(Number(diagnostics.blockedRequiredRequests)>0)throw new Failure('source_schema_invalid');
      diagnostics.networkFailure='timeout';throw new Failure('network_error');
    }
    throw error;
  });
  diagnostics.inventoryRequestObserved=true;
  // The portal's application headers are already present on the intercepted
  // request. Raw-header retrieval depends on a later browser event, even if the
  // bootstrap request fails. Browser-managed cookies/origin remain browser-owned.
  const headers=Object.fromEntries(Object.entries(initial.headers()).filter(([key])=>!['host','cookie','content-length','connection','origin','referer','user-agent','accept-encoding'].includes(key)&&!key.startsWith('sec-')));
  const read=async(path:string,body:unknown|null)=>retryRead(async()=>{
    const response=await activePage.evaluate(async({url,headers,body})=>{
      const response=await fetch(url,{method:body?'POST':'GET',credentials:'include',cache:'no-store',redirect:'error',headers,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000)});
      const reader=response.body?.getReader();let length=0;const chunks:Uint8Array[]=[];
      if(reader)while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>4*1024*1024){await reader.cancel();throw new Error('response_limit');}chunks.push(value);}
      const buffer=new Uint8Array(length);let offset=0;for(const part of chunks){buffer.set(part,offset);offset+=part.length;}
      return {status:response.status,text:new TextDecoder().decode(buffer),after:response.headers.get('retry-after')};
    },{url:TL_API+path,headers,body}).catch(()=>{throw new Failure('network_error');});
    requireThat(response.status!==401&&response.status!==403&&response.status!==440,'authentication_required');
    if(response.status===429)throw new Failure('rate_limited',retryAfter(response.after));
    if(response.status>=500)throw new Failure('source_unavailable');
    requireThat(response.status===200,'source_schema_invalid');
    try{return JSON.parse(response.text);}catch{throw new Failure('source_schema_invalid');}
  },abort.signal);
  diagnostics.stage='inventory';
  const startedAt=new Date().toISOString();const devices=await tlCollect(config,page=>read(TL_LIST,tlBody(page)),abort.signal);
  diagnostics.stage='final_identity';
  tlIdentity(await read('/portalApi/Authentication',null),config);
  diagnostics.stage='save_state';
  const updated=tlSession({...session,capturedAt:new Date().toISOString(),storageState:await context.storageState(),sessionStorage:[await page.evaluate(()=>({origin:location.origin,values:Object.fromEntries(Object.entries(sessionStorage))}))]},config);
  encrypted.write('/state/session.enc',updated,TL_CONTEXT);
  encrypted.write('/data/inventory.enc',{schema:1,kind:'threatlocker_inventory',runId:randomUUID(),organizationId:config.organizationId,startedAt,finishedAt:new Date().toISOString(),complete:true,devices},TL_RESULT);
  console.log(JSON.stringify({outcome:'success',deviceCount:devices.length,complete:true}));
}catch(error){
  let failure=safeFailure(error);
  if(abort.signal.aborted)failure=new Failure('collection_cancelled');
  else if(failure.code==='source_unavailable'&&await page?.locator('input[type="password"]').first().isVisible().catch(()=>false))failure=new Failure('authentication_required');
  console.log(JSON.stringify({outcome:'failed',code:failure.code,diagnostics:failureDiagnostics(diagnostics)}));process.exitCode=1;
}
finally{clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
