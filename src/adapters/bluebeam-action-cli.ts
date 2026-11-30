import { guardPage } from '../request-guard.ts';
import{chromium}from'playwright';import type{Browser}from'playwright';import{createServer,createConnection}from'node:net';
import{EncryptedFiles}from'../crypto.ts';import{readPrivate}from'../private-files.ts';import{requireThat,Failure,safeFailure}from'../errors.ts';import{object}from'../model.ts';import{retryRead}from'../read-retry.ts';import{retryAfter}from'../browser.ts';
import{bbConfig,bbSession,bbToken,bbCollect,bbInventory,bbRequest,BB_ORIGIN,BB_ISSUER,BB_API,BB_CONTEXT,BB_RESULT}from'./bluebeam-contract.ts';
import{bbCreateUser,bbCreateRequest,bbActionAllowed,bbMatching,bbCreated,BB_ACTION_CONTEXT,BB_ACTION_RESPONSE}from'./bluebeam-action-contract.ts';
const enc=new EncryptedFiles('/credentials/key.pem'),abort=new AbortController();let browser:Browser|undefined,issued=0;
const bridge=createServer(c=>{const u=createConnection('/egress/proxy.sock');c.on('error',()=>u.destroy());u.on('error',()=>c.destroy());c.pipe(u).pipe(c);});const timer=setTimeout(()=>{abort.abort();void browser?.close();},180000);
try{
 requireThat(process.argv[2]==='act','configuration_invalid');const c=bbConfig(JSON.parse(readPrivate('/credentials/config.json').toString())),s=bbSession(enc.read('/state/session.enc',BB_CONTEXT),c),auth=bbToken(s),grant=object(enc.read('/state/action-input.enc',BB_ACTION_CONTEXT)),input=bbCreateUser(grant.input);
 requireThat(Object.keys(grant).length===2&&typeof grant.until==='string'&&Number.isFinite(Date.parse(grant.until)),'configuration_invalid');
 requireThat(Date.parse(auth.expiresAt)>Date.now()+30000,'authentication_required');await new Promise<void>(r=>bridge.listen(18080,'127.0.0.1',r));browser=await chromium.launch({headless:false,chromiumSandbox:true,proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
 const context=await browser.newContext({storageState:s.storageState as never,locale:s.locale,timezoneId:s.timezone,javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false});let armed=false;
 await context.route('**/*',async route=>{const q=route.request();if(q.method()==='OPTIONS'&&[BB_API,BB_ISSUER+'/v1/userinfo'].includes(q.url()))return route.fallback();
  if(!bbActionAllowed(q.url(),q.method(),q.postData(),c,input,armed))return route.abort('blockedbyclient');
  if(q.method()==='POST'&&q.postData()===JSON.stringify(bbCreateRequest(c,input))){
   if(issued||!armed||abort.signal.aborted||Date.now()>=Date.parse(String(grant.until)))return route.abort('blockedbyclient');issued++;armed=false;
   try{const r=await route.fetch({maxRedirects:0,timeout:25000}),text=await r.text();enc.write('/data/action-response.enc',{status:r.status(),text,receivedAt:new Date().toISOString()},BB_ACTION_RESPONSE);return route.fulfill({response:r});}catch{return route.abort('blockedbyclient').catch(()=>{});}
  }return route.fallback();
 });
 const page=await context.newPage();await guardPage(context,page,(_q,redirected)=>!redirected);const entry=await page.goto(BB_ORIGIN+'/org-admin/home',{waitUntil:'domcontentloaded',timeout:25000});requireThat(entry?.status()===200&&page.url()===BB_ORIGIN+'/org-admin/home','authentication_required');
 const fetchOwned=async(url:string,body?:unknown)=>page.evaluate(async({url,body,token})=>{
  const r=await fetch(url,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json','x-bluebeam-client-id':'org-admin-web'}:{})},...(body?{body:JSON.stringify(body)}:{}),credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)});
  const reader=r.body?.getReader(),parts:Uint8Array[]=[];let size=0;if(reader)while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>8*1024*1024){await reader.cancel();throw Error('response_limit');}parts.push(value);}const bytes=new Uint8Array(size);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}return{status:r.status,text:new TextDecoder().decode(bytes),after:r.headers.get('retry-after')};
 },{url,body,token:auth.token}).catch(()=>{throw new Failure('network_error');});
 const read=(url:string,body?:unknown)=>retryRead(async()=>{const r=await fetchOwned(url,body);requireThat(![401,403].includes(r.status),'authentication_required');if(r.status===429)throw new Failure('rate_limited',retryAfter(r.after));if(r.status>=500)throw new Failure('source_unavailable');requireThat(r.status===200);const p=object(JSON.parse(r.text));requireThat(!body||!p.errors&&p.data);return body?p.data:p;},abort.signal);
 const collect=async()=>bbInventory(await bbCollect(c,auth,(op,after)=>read(BB_API,bbRequest(c,op,after)),()=>read(BB_ISSUER+'/v1/userinfo'),abort.signal),c);
 const before=await collect();requireThat(['org','it','super'].includes(before.adminRole),'permission_denied');let inventory=before,outcome:'created'|'already_exists'='already_exists';
 if(!bbMatching(before,input).length){
  requireThat(Date.now()<Date.parse(String(grant.until))&&!abort.signal.aborted,'collection_cancelled');armed=true;
  // Exactly one native add-user mutation. No license assignment, role update,
  // resend-invitation, alternate mutation or automatic mutation retry is allowed.
  const response=await fetchOwned(BB_API,bbCreateRequest(c,input));requireThat(issued===1&&response.status===200,'source_schema_invalid');const body=object(JSON.parse(response.text)),duplicate=Array.isArray(body.errors)&&body.errors.some(e=>String(object(e).message??'').includes('ResourceExists'));requireThat(duplicate||!body.errors&&object(body.data).addUserV2,'source_schema_invalid');outcome=duplicate?'already_exists':'created';
  let verified=false;for(let n=0;n<3;n++){if(n)await new Promise(r=>setTimeout(r,1500));inventory=await collect();if(bbMatching(inventory,input).length){if(outcome==='created')bbCreated(inventory,input);verified=true;break;}}requireThat(verified,'incomplete_scope');
 }
 requireThat(!abort.signal.aborted,'collection_cancelled');const state=await context.storageState();state.cookies=state.cookies.filter(p=>['.bluebeam.com','app.bluebeam.com','.app.bluebeam.com'].includes(p.domain));state.origins=state.origins.filter(p=>p.origin===BB_ORIGIN);
 enc.write('/data/inventory.enc',inventory,BB_RESULT);enc.write('/state/session.enc',bbSession({...s,capturedAt:new Date().toISOString(),storageState:state},c),BB_CONTEXT);enc.write('/data/action-result.enc',{outcome},BB_ACTION_CONTEXT);
 console.log(JSON.stringify({outcome:'success',complete:true,actionOutcome:outcome,submissions:issued}));
}catch(e){console.log(JSON.stringify({outcome:'failed',code:safeFailure(e).code,submissions:issued}));process.exitCode=1;}
finally{clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
