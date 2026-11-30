import { chromium } from 'playwright';
import type { Browser, BrowserContext } from 'playwright';
import { createServer, createConnection } from 'node:net';
import { EncryptedFiles } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { rmSync } from 'node:fs';
import { Failure, requireThat, safeFailure } from '../errors.ts';
import {remainingSeconds,networkFailure} from '../diagnostics.ts';
import { k1Auth, k1Config, k1Session, k1Identity, k1Cookie, K1Policy, K1_UI, K1_API, K1_CONTEXT,K1_ISSUANCE,K1_DIAGNOSTICS,k1Diagnostics } from './kaseyaone-contract.ts';
import { rcConfig, rcSession, RC_CONTEXT, RC_ORIGIN } from './rocketcyber-contract.ts';
import {edrConfig,edrSession,edrIdentity,EDR_CONTEXT} from './infocyte-contract.ts';
import {EDRK1Policy} from './infocyte-sso.ts';

const encrypted = new EncryptedFiles('/credentials/key.pem');
const bridge = createServer(client => { const upstream = createConnection('/egress/proxy.sock'); client.on('error', () => upstream.destroy()); upstream.on('error', () => client.destroy()); client.pipe(upstream).pipe(client); });
const issuance:import('./kaseyaone-contract.ts').K1Issuance={state:'unsent',finalized:false};
let original:import('./kaseyaone-contract.ts').K1Session|undefined;
const receiptTasks=new Set<Promise<void>>();
const journal=()=>encrypted.write('/state/issuance.enc',issuance,K1_ISSUANCE);
const drainReceipts=async()=>{await Promise.all([...receiptTasks]);};
let context:BrowserContext|undefined;
let browser: Browser | undefined, stage = 'browser_start', refreshed = false;
let policy:K1Policy|undefined,ssoButtonFound=false,ssoFormFound=false,pageErrors=0;
const blocked:Record<string,number>={},diagnostics:Record<string,unknown>={refreshAttempted:false,refreshAccepted:false,refreshRequests:0,blockedRefreshRequests:0,blockedRequiredRequests:0};
const timer = setTimeout(() => { void browser?.close(); }, 300000);
try {
  const mode = process.argv[2]; requireThat(['collect', 'verify-session', 'recover'].includes(mode), 'configuration_invalid');
  const input = JSON.parse(readPrivate('/credentials/config.json').toString());
  const config=k1Config(input.identity),edr=mode==='recover'&&input.target?.provider==='infocyte'?edrConfig({schema:input.target.schema,origin:input.target.origin,userEmail:input.target.userEmail,maxPages:input.target.maxPages}):null;
  const target = mode === 'recover'&&!edr ? rcConfig(input.target) : null;
  requireThat(!!(target||edr) === !!input.target, 'configuration_invalid');
  const session = k1Session(encrypted.read('/state/' + (mode === 'verify-session' ? 'session-candidate.enc' : 'session.enc'), K1_CONTEXT));
  original=session;journal();
  const initial=k1Auth(session);diagnostics.accessRemainingSeconds=remainingSeconds(initial.expirationAccessTokenDate);diagnostics.refreshRemainingSeconds=remainingSeconds(initial.expirationRefreshTokenDate);
  policy = edr?new EDRK1Policy(edr):new K1Policy(target);
  await new Promise<void>(resolve => bridge.listen(18080, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: false, chromiumSandbox: true, proxy: { server: 'http://127.0.0.1:18080' }, timeout: 25000 });
  const activeContext = context = await browser.newContext({ storageState: session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>, locale: session.locale, timezoneId: session.timezone, serviceWorkers: 'block', acceptDownloads: false });
  activeContext.on('requestfailed',q=>{if(q.url().startsWith(K1_API+'/'))diagnostics.networkFailure=networkFailure(q.failure()?.errorText??'');});
  const archiveReceipt=(status:number,body:string)=>{
      requireThat(Buffer.byteLength(body)<=1024*1024,'source_schema_invalid');
      issuance.state='response_saved';issuance.status=status;issuance.body=body;journal();diagnostics.refreshResponseSaved=true;
      if(status!==200)return;
      const {permissions:_permissions,...auth}=JSON.parse(body);
      const candidate=k1Session({...session,capturedAt:new Date().toISOString(),storageState:{...session.storageState,origins:session.storageState.origins.map(o=>o.origin!==K1_UI?o:{...o,localStorage:o.localStorage.map(p=>p.name==='auth_data'?{name:p.name,value:JSON.stringify(auth)}:p)})}});
      requireThat(k1Auth(candidate).refreshToken!==initial.refreshToken,'state_invalid');
      issuance.candidate=candidate;journal();diagnostics.credentialCheckpointed=true;
  };
  await activeContext.addInitScript(()=>{for(const name of ['Worker','SharedWorker'])Object.defineProperty(window,name,{value:class{constructor(){throw new Error('Workers disabled');}},writable:false,configurable:false});});
  await activeContext.addInitScript(list => { for (const s of list) if (location.origin === s.origin) for (const [k, v] of Object.entries(s.values)) sessionStorage.setItem(k, v); }, session.sessionStorage);
  const approvedPages=new Set<import('playwright').Page>();
  let callbackStatus:number|null=null;
  const responseStatus=(url:string,status:number,method:string|undefined)=>{
    if(url===K1_API+'/api/v1/refresh-token'&&method==='POST'){refreshed=status===200;diagnostics.refreshHttpStatus=status;diagnostics.refreshAccepted=refreshed;}
    if(url===RC_ORIGIN+'/user/auth/it_complete/callback')callbackStatus=status;
  };
  // Playwright routing skips subsequent HTTP redirect hops. CDP Fetch checks
  // every hop before network access, including native cross-origin form redirects.
  // The outer route rejects workers and pages that lack that mandatory interceptor.
  await activeContext.route('**/*',route=>{
    try { return approvedPages.has(route.request().frame().page())&&!route.request().frame().parentFrame()?route.fallback():route.abort('blockedbyclient'); }
    catch { return route.abort('blockedbyclient'); }
  });
  const newPage=async()=>{
    const page=await activeContext.newPage(),cdp=await activeContext.newCDPSession(page);
    page.on('pageerror',()=>pageErrors++);
    const methods=new Map<string,string>(),refreshResponses=new Map<string,(complete:boolean)=>void>();
    cdp.on('Network.loadingFinished',event=>refreshResponses.get(event.requestId)?.(true));
    cdp.on('Network.loadingFailed',event=>refreshResponses.get(event.requestId)?.(false));
    cdp.on('Network.responseReceived',event=>{
      responseStatus(event.response.url,event.response.status,methods.get(event.requestId));
      if(event.response.url!==K1_API+'/api/v1/refresh-token'||methods.get(event.requestId)!=='POST')return;
      diagnostics.refreshResponseReceived=true;
      let timeout:ReturnType<typeof setTimeout>;
      const complete=new Promise<boolean>(resolve=>{refreshResponses.set(event.requestId,resolve);timeout=setTimeout(()=>resolve(false),25000);});
      const task=(async()=>{if(!await complete)return;const result=await cdp.send('Network.getResponseBody',{requestId:event.requestId});archiveReceipt(event.response.status,result.base64Encoded?Buffer.from(result.body,'base64').toString('utf8'):result.body);})().catch(()=>{}).finally(()=>{clearTimeout(timeout);refreshResponses.delete(event.requestId);});
      receiptTasks.add(task);void task.finally(()=>receiptTasks.delete(task));
    });
    cdp.on('Network.requestWillBeSent',event=>{if(event.redirectResponse)responseStatus(event.redirectResponse.url,event.redirectResponse.status,methods.get(event.requestId));methods.set(event.requestId,event.request.method);});
    cdp.on('Fetch.requestPaused',event=>{void(async()=>{
      const q=event.request,allowed=policy!.allow(q.url,q.method,event.resourceType.toLowerCase(),q.postData??null);
      if(!allowed){const u=new URL(q.url),scope=[K1_UI,K1_API].includes(u.origin)?'kaseyaone':u.origin===RC_ORIGIN?'rocketcyber':u.hostname==='cdnjs.cloudflare.com'?'cdn':'other',kind=u.pathname==='/user/auth/it_complete'?'authForm':u.pathname==='/connect/authorize'||u.pathname==='/api/v1/connect/authorize'?'authorize':u.pathname==='/user/auth/it_complete/callback'?'callback':['Script','Stylesheet','Font','Image'].includes(event.resourceType)?'asset':'other';blocked[scope]=(blocked[scope]??0)+1;blocked[kind]=(blocked[kind]??0)+1;}
      if(q.url===K1_API+'/api/v1/refresh-token'&&q.method==='POST'){
        if(allowed){issuance.state='submitted';issuance.candidate=undefined;journal();diagnostics.refreshAttempted=true;diagnostics.refreshRequests=Number(diagnostics.refreshRequests)+1;rmSync('/state/checkpoint.enc',{force:true});}
        else diagnostics.blockedRefreshRequests=Number(diagnostics.blockedRefreshRequests)+1;
      }
      if(!allowed&&[K1_API+'/api/v1/refresh-token',K1_API+'/api/v2/user-info',K1_API+'/api/v1/login/status'].includes(q.url))diagnostics.blockedRequiredRequests=Number(diagnostics.blockedRequiredRequests)+1;
      await cdp.send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:event.requestId}:{requestId:event.requestId,errorReason:'BlockedByClient'});
    })().catch(()=>{void page.close();});});
    await cdp.send('Network.setCacheDisabled',{cacheDisabled:true});
    await cdp.send('Network.enable');
    await cdp.send('Fetch.enable',{patterns:[{urlPattern:'*',requestStage:'Request'}]});
    approvedPages.add(page);return page;
  };
  const page = await newPage(); stage = 'identity';
  await page.goto(K1_UI + '/', { waitUntil: 'domcontentloaded', timeout: 35000 });
  const verifyIdentity=async()=>{
    // The website owns refresh and storage updates. This independent read checks
    // the resulting access token without issuing or retrying a refresh POST.
    const until=Date.now()+45000;
    while(true){
      const result=await page.evaluate(async api=>{
        const auth=JSON.parse(localStorage.getItem('auth_data')??'null');
        if(!auth?.accessToken)return {status:401,value:null};
        try{
          const response=await fetch(api+'/api/v2/user-info',{headers:{Authorization:'Bearer '+auth.accessToken},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
          const text=await response.text();if(text.length>1024*1024)return {status:0,value:null};
          return {status:response.status,value:response.ok?JSON.parse(text):null};
        }catch{return {status:0,value:null};}
      },K1_API);
      diagnostics.identityHttpStatus=result.status||undefined;
      if(result.status===200){try{k1Identity(result.value,config);}catch(error){rmSync('/state/checkpoint.enc',{force:true});throw error;}return;}
      requireThat(result.status===401&&Date.now()<until,result.status===0?'network_error':result.status===403?'permission_denied':result.status>=500?'source_unavailable':'authentication_required');
      await page.waitForTimeout(500);
    }
  };
  await verifyIdentity();
  // The reviewed native request body is exactly {refreshToken}. Start before
  // access expiry to preserve retry time; the existing policy admits one POST.
  if(policy.refreshes===0&&Date.parse(initial.expirationAccessTokenDate)-Date.now()<=600000){
    await page.evaluate(async api=>{const a=JSON.parse(localStorage.getItem('auth_data')??'null');const r=await fetch(api+'/api/v1/refresh-token',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:a.refreshToken}),redirect:'error',signal:AbortSignal.timeout(25000)});if(r.ok){const {permissions:_permissions,...auth}=await r.json();localStorage.setItem('auth_data',JSON.stringify(auth));}},K1_API);
    await drainReceipts();await verifyIdentity();
  }
  const save = async () => {
    await drainReceipts();
    const state = await activeContext.storageState();
    const updated = k1Session({ ...session, capturedAt: new Date().toISOString(), storageState: { cookies: state.cookies.filter(k1Cookie), origins: state.origins.filter(o => [K1_UI, K1_API].includes(o.origin)) } });
    if(issuance.state!=='unsent')requireThat(issuance.state==='response_saved'&&issuance.status===200&&k1Auth(updated).refreshToken!==initial.refreshToken,'authentication_required');
    encrypted.write('/state/checkpoint.enc', { session: updated, refreshed }, K1_CONTEXT);
  };
  await save();
  if(edr){
    stage='product_sso';const app=await newPage();await app.goto(edr.origin+'/login',{waitUntil:'domcontentloaded',timeout:35000});
    const signIn=app.getByRole('button',{name:'Log In with KaseyaOne',exact:true});await signIn.waitFor({state:'visible',timeout:30000});ssoButtonFound=true;await signIn.click({timeout:10000});
    await app.waitForFunction(()=>!!sessionStorage.getItem('auth-token'),{},{timeout:60000});
    requireThat(policy instanceof EDRK1Policy&&policy.callback&&policy.exchanged,'authentication_required');
    const identity=await app.evaluate(async origin=>{const r=await fetch(origin+'/api/users/me',{headers:{Authorization:sessionStorage.getItem('auth-token')??''},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});const text=await r.text();if(r.status!==200||text.length>1024*1024)return null;const u=JSON.parse(text);return {id:u.id,email:u.email,enabled:u.enabled};},edr.origin);
    const userId=edrIdentity(identity,edr);await verifyIdentity();await save();
    const state=await activeContext.storageState(),host=new URL(edr.origin).hostname;
    const product=edrSession({schema:1,capturedAt:new Date().toISOString(),origin:edr.origin,userId,locale:session.locale,timezone:session.timezone,
      storageState:{cookies:state.cookies.filter(c=>[host,'.'+host].includes(c.domain)),origins:state.origins.filter(o=>o.origin===edr.origin)},
      sessionStorage:[await app.evaluate(()=>({origin:location.origin,values:Object.fromEntries(Object.entries(sessionStorage))}))]},edr);
    encrypted.write('/data/product.enc',product,EDR_CONTEXT);
  }
  if (target) {
    stage = 'product_sso';
    const app = await newPage();
    await app.goto(RC_ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
    const signIn=app.locator('button#itc-login[aria-label="Login with KaseyaOne"]');
    ssoButtonFound=await signIn.isVisible();if(ssoButtonFound)await signIn.click({timeout:10000});
    // Some deployments present the native IT Complete form instead of submitting it automatically.
    const form = app.locator('form[action="/user/auth/it_complete"]');
    ssoFormFound=!!await form.count();if (ssoFormFound) await form.evaluate((f: HTMLFormElement) => f.requestSubmit()).catch(() => {});
    const until=Date.now()+60000;
    while(callbackStatus===null&&Date.now()<until)await app.waitForTimeout(100);
    requireThat(policy.callback && callbackStatus!==null && callbackStatus >= 200 && callbackStatus < 400, 'authentication_required');
    await app.waitForURL(u => u.origin === RC_ORIGIN && u.pathname === '/', { waitUntil: 'domcontentloaded', timeout: 20000 });
    await verifyIdentity(); await save();
    const state = await activeContext.storageState();
    const product = rcSession({ schema: 1, capturedAt: new Date().toISOString(), accountId: target.accountId, locale: session.locale, timezone: session.timezone, storageState: { cookies: state.cookies.filter(c => ['app.rocketcyber.com', '.app.rocketcyber.com', '.rocketcyber.com'].includes(c.domain)), origins: state.origins.filter(o => o.origin === RC_ORIGIN) }, sessionStorage: [] }, target);
    encrypted.write('/data/product.enc', product, RC_CONTEXT);
  }
  console.log(JSON.stringify({ outcome: 'success', identityVerified: true, refreshed, productVerification: target||edr ? 'required' : null }));
} catch (error) {
  console.log(JSON.stringify({ outcome: 'failed', code: safeFailure(error).code, stage })); process.exitCode = 1;
} finally {
  await drainReceipts();
  if(context&&original&&issuance.state==='response_saved'&&issuance.status===200&&!issuance.candidate){
    try{const state=await context.storageState(),candidate=k1Session({...original,capturedAt:new Date().toISOString(),storageState:{cookies:state.cookies.filter(k1Cookie),origins:state.origins.filter(o=>[K1_UI,K1_API].includes(o.origin))}});if(k1Auth(candidate).refreshToken!==k1Auth(original).refreshToken){issuance.candidate=candidate;journal();diagnostics.credentialCheckpointed=true;}}catch{}
  }
  try{encrypted.write('/data/diagnostics.enc',k1Diagnostics({...diagnostics,stage,ssoButtonFound,ssoFormFound,authorizationStarted:!!policy?.authorization,authorizationAccepted:!!policy?.authorized,callbackSubmitted:!!policy?.callback,callbackProblem:policy?.callbackProblem,pageErrors,blocked}),K1_DIAGNOSTICS);}catch{}
  // Close all request producers before asserting that nothing was submitted.
  await drainReceipts();clearTimeout(timer);await browser?.close().catch(()=>{});await drainReceipts();
  issuance.finalized=true;try{journal();}catch{}
  bridge.close();
}
