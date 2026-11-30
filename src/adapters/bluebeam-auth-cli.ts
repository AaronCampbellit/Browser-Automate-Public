import { guardPage } from '../request-guard.ts';
import { chromium } from 'playwright';import type { Browser } from 'playwright';
import { createServer,createConnection } from 'node:net';import { randomBytes,createHash } from 'node:crypto';
import { EncryptedFiles } from '../crypto.ts';import { readPrivate } from '../private-files.ts';import { requireThat,safeFailure } from '../errors.ts';
import { BB_ORIGIN,BB_ISSUER,BB_CLIENT,BB_TOKEN_URL,BB_CONTEXT,BB_AUTH_CONTEXT,bbConfig,bbSession } from './bluebeam-contract.ts';
import type { BBAuthResponse } from './bluebeam-auth-contract.ts';
const encrypted=new EncryptedFiles('/credentials/key.pem');let browser:Browser|undefined,response:BBAuthResponse|undefined,tokenRequests=0,policyFailed=false;
const bridge=createServer(c=>{const u=createConnection('/egress/proxy.sock');c.on('error',()=>u.destroy());u.on('error',()=>c.destroy());c.pipe(u).pipe(c);});
const timer=setTimeout(()=>void browser?.close(),90000);
try{
 requireThat(process.argv[2]==='renew','configuration_invalid');const c=bbConfig(JSON.parse(readPrivate('/credentials/config.json').toString())),s=bbSession(encrypted.read('/state/auth-input.enc',BB_CONTEXT),c),refresh=s.credentials?.refreshToken,bootstrap=!refresh&&!!s.bootstrap;
 requireThat(refresh||bootstrap,'authentication_required');const state=randomBytes(32).toString('base64url'),nonce=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url'),redirect=BB_ORIGIN+'/org-admin/auth';
 const authorize=BB_ISSUER+'/v1/authorize?'+new URLSearchParams({client_id:BB_CLIENT,code_challenge_method:'S256',code_challenge:challenge,redirect_uri:redirect,response_type:'code',scope:'openid offline_access profile email',state,nonce,prompt:'none'});
 let next:string|null=null,callback:Record<string,string>|null=null;
 await new Promise<void>(r=>bridge.listen(18080,'127.0.0.1',r));browser=await chromium.launch({headless:false,chromiumSandbox:true,proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
 const context=await browser.newContext({storageState:{cookies:(bootstrap?s.bootstrap!.cookies:[]) as never[],origins:[]},locale:s.locale,timezoneId:s.timezone,javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false});
 await context.route('**/*',async route=>{try{
  const q=route.request(),u=new URL(q.url());if(u.username||u.password||u.hash)return route.abort('blockedbyclient');
  if(q.method()==='GET'&&u.origin===BB_ORIGIN&&u.pathname==='/org-admin/auth'){
   if(u.search){requireThat(bootstrap&&[...u.searchParams].length<=4&&new Set([...u.searchParams.keys()]).size===[...u.searchParams].length&&u.searchParams.get('state')===state,'challenge_required');callback=Object.fromEntries(u.searchParams);}
   return route.fulfill({contentType:'text/html',body:'<html></html>'});
  }
  if(bootstrap&&q.method()==='GET'&&q.url()===authorize){const r=await route.fetch({maxRedirects:0,timeout:25000}),location=r.headers().location;
   if([301,302,303,307,308].includes(r.status())&&location){next=new URL(location,q.url()).href;return route.fulfill({contentType:'text/html',body:'<html></html>'});}return route.fulfill({response:r});}
  if(q.url()===BB_TOKEN_URL){if(q.method()==='OPTIONS')return route.fallback();
   // The public Bluebeam web client sends this literal protocol parameter.
   // Account authorization comes from PKCE or the current refresh credential.
   const expected:Record<string,string>|null=refresh?{client_id:BB_CLIENT,client_secret:'secret',refresh_token:refresh,grant_type:'refresh_token'}:callback?.code&&callback.state===state?
    {client_id:BB_CLIENT,client_secret:'secret',code_verifier:verifier,code:callback.code,grant_type:'authorization_code',redirect_uri:redirect,scope:'openid offline_access'}:null;
   const form=new URLSearchParams(q.postData()??'');if(q.method()==='POST'&&tokenRequests===0&&expected&&[...form].length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>form.get(k)===v)){
    tokenRequests++;const r=await route.fetch({maxRedirects:0,timeout:25000}),text=await r.text();requireThat(text.length<=128000,'source_schema_invalid');response={status:r.status(),text,receivedAt:new Date().toISOString(),...(bootstrap?{nonce}:{})};encrypted.write('/data/bluebeam-auth-response.enc',response,BB_AUTH_CONTEXT);return route.fulfill({response:r});}
  }
  return route.abort('blockedbyclient');
 }catch{policyFailed=true;return route.abort('blockedbyclient').catch(()=>{});}});
 const page=await context.newPage();await guardPage(context,page,(_q,redirected)=>!redirected);await page.goto(redirect,{waitUntil:'domcontentloaded',timeout:25000});
 if(bootstrap){next=authorize;for(let n=0;n<4&&!callback&&next;n++){const target:string=next;next=null;await page.goto(target,{waitUntil:'domcontentloaded',timeout:25000}).catch(()=>{});}requireThat(callback&&!(callback as Record<string,string>).error&&(callback as Record<string,string>).state===state&&typeof (callback as Record<string,string>).code==='string','challenge_required');}
 const form:Record<string,string>=refresh?{client_id:BB_CLIENT,client_secret:'secret',refresh_token:refresh,grant_type:'refresh_token'}:{client_id:BB_CLIENT,client_secret:'secret',code_verifier:verifier,code:(callback as unknown as Record<string,string>).code,grant_type:'authorization_code',redirect_uri:redirect,scope:'openid offline_access'};
 await page.evaluate(async({url,form})=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},body:new URLSearchParams(form),credentials:'omit',redirect:'error',signal:AbortSignal.timeout(25000)});return r.status;},{url:BB_TOKEN_URL,form}).catch(()=>{});
 requireThat(!policyFailed&&response&&tokenRequests===1,'network_error');console.log(JSON.stringify({outcome:'success',authResponseSaved:true,mechanism:bootstrap?'silent_pkce':'refresh_token'}));
}catch(error){console.log(JSON.stringify({outcome:'failed',code:safeFailure(error).code}));process.exitCode=1;}
finally{clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
