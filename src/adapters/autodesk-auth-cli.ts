import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { randomBytes, createHash } from 'node:crypto';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import {failureDiagnostics,networkFailure} from '../diagnostics.ts';
import { AD_ORIGIN, AD_CONTEXT, AD_AUTH_CONTEXT, AD_TOKEN_URL, adConfig, adSession } from './autodesk-contract.ts';
import { adClient, adRefresh } from './autodesk-auth-contract.ts';
import type { ADAuthResponse } from './autodesk-auth-contract.ts';

const encrypted=new EncryptedFiles('/credentials/key.pem');
let browser:Browser|undefined, response:ADAuthResponse|undefined, tokenRequests=0, policyFailed=false, blockedRequiredRequests=0;
let transportFailure:string|undefined, tokenReceipt:Promise<void>|undefined;
let refreshResponseReceived=false, refreshResponseSaved=false;
const deadline=Date.now()+90000;
const bridge=createServer(client=>{const up=createConnection('/egress/proxy.sock');client.on('error',()=>up.destroy());up.on('error',()=>client.destroy());client.pipe(up).pipe(client);});
const timer=setTimeout(()=>void browser?.close(),90000);
try {
  requireThat(process.argv[2]==='renew','configuration_invalid');
  const config=adConfig(JSON.parse(readPrivate('/credentials/config.json').toString())), session=adSession(encrypted.read('/state/auth-input.enc',AD_CONTEXT),config),
    {client,scope}=adClient(session), refresh=adRefresh(session), bootstrap=!refresh&&!!session.bootstrap;
  requireThat(!!refresh||bootstrap,'authentication_required');
  const state=randomBytes(32).toString('base64url'), nonce=randomBytes(32).toString('base64url'), verifier=randomBytes(48).toString('base64url'),
    challenge=createHash('sha256').update(verifier).digest('base64url'), redirect=AD_ORIGIN+'/auth/empty-page';
  const params={client_id:client,response_type:'code',redirect_uri:redirect,scope,code_challenge:challenge,code_challenge_method:'S256',state,nonce,prompt:'none'};
  const authorize='https://developer.api.autodesk.com/authentication/v2/authorize?'+new URLSearchParams(params);
  let next:string|null=null, signin:string|null=null, resume:string|null=null, callback:Record<string,string>|null=null;
  await new Promise<void>(r=>bridge.listen(18080,'127.0.0.1',r));
  browser=await chromium.launch({headless:false,chromiumSandbox:true,proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
  const context=await browser.newContext({storageState:{cookies:(bootstrap?session.bootstrap!.cookies:[]) as never[],origins:[]},locale:session.locale,timezoneId:session.timezone,
    javaScriptEnabled:bootstrap,serviceWorkers:'block',acceptDownloads:false});
  context.on('page',p=>{if(context.pages().length>1)void p.close();});
  await context.route('**/*',async route=>{
    try {
    const q=route.request(),u=new URL(q.url());
    if(u.username||u.password||u.hash)return route.abort('blockedbyclient');
    if(q.method()==='GET'&&u.origin===AD_ORIGIN&&u.pathname==='/auth/empty-page') {
      if(u.search){const entries=[...u.searchParams];requireThat(bootstrap&&entries.length<=4&&new Set(entries.map(([k])=>k)).size===entries.length&&u.searchParams.get('state')===state,'challenge_required');
        callback=Object.fromEntries(entries);}
      return route.fulfill({contentType:'text/html',body:'<html><title>Autodesk session check</title></html>'});
    }
    if(q.url()===AD_TOKEN_URL) {
      if(q.method()==='OPTIONS')return route.fallback();
      const expected=refresh?{grant_type:'refresh_token',client_id:client,scope,refresh_token:refresh}:callback?.code&&callback.state===state?
        {grant_type:'authorization_code',client_id:client,scope,code:callback.code,code_verifier:verifier,redirect_uri:redirect}:null;
      const form=new URLSearchParams(q.postData()??'');
      if(q.method()==='POST'&&tokenRequests===0&&expected&&[...form].length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>form.get(k)===v)) {
        // Keep the receipt alive independently of the page fetch. A page abort
        // must not close the browser while route.fetch is receiving rotation.
        const remaining=deadline-Date.now()-1000;requireThat(remaining>0,'network_error');
        tokenRequests++;
        tokenReceipt=(async()=>{
          const r=await route.fetch({maxRedirects:0,timeout:Math.min(25000,remaining)});
          refreshResponseReceived=true;
          const text=await r.text();requireThat(text.length<=128000,'source_schema_invalid');
          response={status:r.status(),text,receivedAt:new Date().toISOString(),...(bootstrap?{nonce}:{})};
          // Save before parsing, page delivery or attempting inventory.
          encrypted.write('/data/auth-response.enc',response,AD_AUTH_CONTEXT);refreshResponseSaved=true;
          // Page cancellation after a durable receipt cannot invalidate it.
          await route.fulfill({response:r}).catch(()=>{});
        })().catch(async error=>{
          policyFailed=true;if(error instanceof Error&&!(error instanceof Failure))transportFailure=networkFailure(error.message);
          await route.abort('blockedbyclient').catch(()=>{});
        });
        await tokenReceipt;return;
      }
    }
    const idp=bootstrap&&q.method()==='GET'&&u.origin==='https://idp.auth.autodesk.com'&&u.pathname==='/as/authorize'&&
      [...u.searchParams].length===Object.keys(params).length&&Object.entries(params).every(([k,v])=>u.searchParams.get(k)===v);
    const flow=bootstrap&&signin&&u.origin==='https://idp.auth.autodesk.com'&&u.pathname==='/as/flows/'+new URL(signin).searchParams.get('flowId')&&!u.search&&['GET','OPTIONS'].includes(q.method());
    if(bootstrap&&(q.method()==='GET'&&q.url()===authorize||idp||flow||q.method()==='GET'&&q.url()===resume)) {
      const r=await route.fetch({maxRedirects:0,timeout:25000}),location=r.headers().location;
      if(flow&&q.method()==='GET'&&r.status()===200) {
        const text=await r.text();requireThat(text.length<=128000,'source_schema_invalid');
        const f=JSON.parse(text),v=new URL(f.resumeUrl);
        requireThat(f.status==='RESUME'&&f.id===new URL(signin!).searchParams.get('flowId')&&v.origin==='https://idp.auth.autodesk.com'&&v.pathname==='/as/resume/'+f.id&&!v.search,'challenge_required');resume=v.href;
      }
      if([301,302,303,307,308].includes(r.status())&&location) {
        next=new URL(location,q.url()).href;const target=new URL(next);
        if(idp&&target.origin==='https://signin.autodesk.com'&&target.pathname==='/'&&[...target.searchParams].length===1&&target.searchParams.has('flowId'))signin=next;
        // Route interception skips server redirect hops. Follow each hop locally
        // so every subsequent URL must pass this policy too.
        return route.fulfill({status:200,contentType:'text/html',body:'<html></html>'});
      }
      return route.fulfill({response:r});
    }
    if(bootstrap&&q.method()==='GET'&&signin&&(q.url()===signin||u.origin==='https://signin.autodesk.com'&&!u.search&&/\.(?:js|css)$/.test(u.pathname))) {
      const r=await route.fetch({maxRedirects:0,timeout:25000});requireThat(r.status()===200,'source_unavailable');return route.fulfill({response:r});
    }
    if(q.url()===AD_TOKEN_URL||q.resourceType()==='document')blockedRequiredRequests++;
    return route.abort('blockedbyclient');
    }catch(error) {policyFailed=true;if(error instanceof Error&&!(error instanceof Failure))transportFailure=networkFailure(error.message);return route.abort('blockedbyclient').catch(()=>{});}
  });
  const page=await context.newPage();await guardPage(context,page,(_q,redirected)=>!redirected);await page.goto(redirect,{waitUntil:'domcontentloaded',timeout:25000});
  if(bootstrap) {
    next=authorize;
    for(let hop=0;hop<30&&!callback;hop++) {
      if(next){const target:string=next;next=null;await page.goto(target,{waitUntil:'domcontentloaded',timeout:25000}).catch(()=>{});}
      else await page.waitForTimeout(500);
    }
    requireThat(callback&&!(callback as Record<string,string>).error&&(callback as Record<string,string>).state===state&&typeof (callback as Record<string,string>).code==='string','challenge_required');
  }
  const form:Record<string,string>=refresh?{grant_type:'refresh_token',client_id:client,scope,refresh_token:refresh}:
    {grant_type:'authorization_code',client_id:client,scope,code:(callback as unknown as Record<string,string>).code,code_verifier:verifier,redirect_uri:redirect};
  await page.evaluate(async({url,form})=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(form),
    credentials:'omit',redirect:'error',signal:AbortSignal.timeout(35000)});return r.status;},{url:AD_TOKEN_URL,form}).catch(()=>{});
  await tokenReceipt;
  requireThat(!policyFailed&&refreshResponseSaved&&response&&tokenRequests===1,'network_error');
  console.log(JSON.stringify({outcome:'success',authResponseSaved:true,mechanism:bootstrap?'silent_pkce':'refresh_token'}));
} catch(error) {console.log(JSON.stringify({outcome:'failed',code:safeFailure(error).code,diagnostics:failureDiagnostics({stage:'token_refresh',endpoint:'token',refreshAttempted:tokenRequests>0,refreshRequests:tokenRequests,refreshHttpStatus:response?.status,refreshAccepted:response?.status===200,refreshResponseReceived,refreshResponseSaved,blockedRequiredRequests,networkFailure:transportFailure})}));process.exitCode=1;}
finally{await tokenReceipt;clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
