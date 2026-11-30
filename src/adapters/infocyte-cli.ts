import { guardPage } from '../request-guard.ts';
import {chromium} from 'playwright';
import type {Browser,BrowserContext} from 'playwright';
import {createServer,createConnection} from 'node:net';
import {EncryptedFiles} from '../crypto.ts';
import {readPrivate} from '../private-files.ts';
import {Failure,requireThat,safeFailure} from '../errors.ts';
import {retryRead} from '../read-retry.ts';
import {retryAfter} from '../browser.ts';
import {edrConfig,edrSession,edrIdentity,edrAllowed,edrCollect,edrInventory,EDR_CONTEXT,EDR_RESULT} from './infocyte-contract.ts';
const encrypted=new EncryptedFiles('/credentials/key.pem'),abort=new AbortController();let browser:Browser|undefined,stage='browser_start';
const bridge=createServer(client=>{const upstream=createConnection('/egress/proxy.sock');client.on('error',()=>upstream.destroy());upstream.on('error',()=>client.destroy());client.pipe(upstream).pipe(client);});
const timer=setTimeout(()=>{abort.abort();void browser?.close();},300000);
try{
  requireThat(['collect','verify-session'].includes(process.argv[2]),'configuration_invalid');
  const c=edrConfig(JSON.parse(readPrivate('/credentials/config.json').toString())),session=edrSession(encrypted.read('/state/'+(process.argv[2]==='verify-session'?'session-candidate.enc':'session.enc'),EDR_CONTEXT),c,process.argv[2]==='verify-session');
  await new Promise<void>(resolve=>bridge.listen(18080,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:false,chromiumSandbox:true,proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
  const context=await browser.newContext({storageState:session.storageState as unknown as Awaited<ReturnType<BrowserContext['storageState']>>,locale:session.locale,timezoneId:session.timezone,javaScriptEnabled:false,serviceWorkers:'block',acceptDownloads:false});
  await context.route('**/*',route=>edrAllowed(route.request().url(),route.request().method(),c)?route.fallback():route.abort('blockedbyclient'));
  const page=await context.newPage(); await guardPage(context,page,q=>edrAllowed(q.url,q.method,c));stage='navigation';await page.goto(c.origin+'/organizations/devices',{waitUntil:'domcontentloaded',timeout:30000});
  const token=session.sessionStorage[0].values['auth-token'],startedAt=new Date().toISOString();
  const read=async(path:string)=>retryRead(async()=>{
    stage=path==='/api/users/me'?'identity':'inventory';
    const response=await page.evaluate(async({url,token})=>{
      const r=await fetch(url,{headers:{Authorization:token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(25000)});
      const reader=r.body?.getReader();let length=0;const parts:Uint8Array[]=[];
      if(reader)while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>8*1024*1024){await reader.cancel();throw Error('response_limit');}parts.push(value);}
      const bytes=new Uint8Array(length);let offset=0;for(const part of parts){bytes.set(part,offset);offset+=part.length;}
      return {status:r.status,text:new TextDecoder().decode(bytes),after:r.headers.get('retry-after')};
    },{url:c.origin+path,token}).catch(()=>{throw new Failure('network_error');});
    requireThat(![401,403].includes(response.status),'authentication_required');if(response.status===429)throw new Failure('rate_limited',retryAfter(response.after));if(response.status>=500)throw new Failure('source_unavailable');requireThat(response.status===200);try{return JSON.parse(response.text);}catch{throw new Failure('source_schema_invalid');}
  },abort.signal);
  const userId=session.userId??edrIdentity(await read('/api/users/me'),c);
  const result=edrInventory({schema:1,kind:'infocyte_inventory',origin:c.origin,userId,startedAt,finishedAt:new Date().toISOString(),complete:true,...await edrCollect(c,read,userId,abort.signal)},c);
  result.finishedAt=new Date().toISOString();requireThat(!abort.signal.aborted,'collection_cancelled');stage='save_state';
  const updated=edrSession({...session,userId,capturedAt:new Date().toISOString(),storageState:await context.storageState()},c);
  encrypted.write('/data/inventory.enc',result,EDR_RESULT);encrypted.write('/state/session.enc',updated,EDR_CONTEXT);
  console.log(JSON.stringify({outcome:'success',complete:true,deviceCount:result.devices.length,organizationCount:result.organizations.length}));
}catch(error){console.log(JSON.stringify({outcome:'failed',code:abort.signal.aborted?'collection_cancelled':safeFailure(error).code,stage}));process.exitCode=1;}
finally{clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
