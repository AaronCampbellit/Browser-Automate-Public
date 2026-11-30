import {K1_ISSUANCE,type K1Issuance} from '../adapters/kaseyaone-contract.ts';
import {SessionObservations} from './session-observations.ts';
import {lenovoAssisted} from '../adapters/lenovo-assisted.ts';
import {assisted} from '../adapters/lenovo-assisted-contract.ts';
import { lenovoCommerce } from '../adapters/lenovo-commerce.ts';
import { LENOVO_SEARCH } from '../adapters/lenovo-search-contract.ts';
import { COMMERCE_RESPONSE } from '../adapters/lenovo-commerce-contract.ts';
import { lenovoSearch } from '../adapters/lenovo-search.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { settings } from './config.ts';
import type { Settings } from './config.ts';
import { pool } from './db.ts';
import { Blobs } from '../session-store/blobs.ts';
import { Control } from './control.ts';
import { ControlError, ensure, uuid } from './types.ts';
import { Failure } from '../errors.ts';
import { Integrations } from './integrations.ts';
import { Collections } from './collections.ts';
import { lenovo } from '../adapters/lenovo.ts';
import { threatlocker } from '../adapters/threatlocker.ts';
import { rocketcyber } from '../adapters/rocketcyber.ts';
import { kaseyaone } from '../adapters/kaseyaone.ts';
import { infocyte } from '../adapters/infocyte.ts';
import { bluebeamAction } from '../adapters/bluebeam-action.ts';
import { Actions } from './actions.ts';
import { BB_ACTION_RESPONSE } from '../adapters/bluebeam-action-contract.ts';
import { bluebeam } from '../adapters/bluebeam.ts';
import { BB_AUTH_CONTEXT } from '../adapters/bluebeam-contract.ts';
import type { BBAuthResponse } from '../adapters/bluebeam-auth-contract.ts';
import { BluebeamTokens } from './bluebeam-tokens.ts';
import { autodeskAction } from '../adapters/autodesk-action.ts';
import { AD_ACTION_CONTEXT,AD_ACTION_RESPONSE } from '../adapters/autodesk-action-contract.ts';
import { autodesk } from '../adapters/autodesk.ts';
import { AuthConnections } from './auth-connections.ts';
import { SessionCaptures,workCaptureOnce } from './session-captures.ts';
import type { AdapterResult } from '../adapters/lenovo.ts';
import { EncryptedFiles } from '../crypto.ts';
import { AD_AUTH_CONTEXT } from '../adapters/autodesk-contract.ts';
import type { ADAuthResponse } from '../adapters/autodesk-auth-contract.ts';
import { AutodeskTokens } from './autodesk-tokens.ts';
import { pathToFileURL } from 'node:url';

export async function workOnce(control: Control, config: Settings, owner: string, stop?: AbortSignal) {
  await control.heartbeat(owner);
  const claimed = await control.claim(owner);
  if (!claimed) return false;
  const { job,runtime,session } = claimed;
  const abort = new AbortController();
  const cancel = () => abort.abort(); stop?.addEventListener('abort',cancel,{ once:true });
  if (stop?.aborted) abort.abort();
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return; checking=true;
    try { if (!await control.heartbeat(owner,job)) abort.abort(); } catch { abort.abort(); } finally { checking=false; }
  },5000);
  const deadline = setTimeout(cancel,Math.max(0,job.deadline_at.getTime()-Date.now()));
  try {
    ensure(!abort.signal.aborted,'collection_cancelled');
    const saved = control.blobs.get(runtime,session.blob_id,'session');
    let output: AdapterResult;
    if(runtime.site==='lenovo'&&job.kind==='action'){const a=await new Actions(control).forJob(control.db,runtime,job);output=await (a.workflow===LENOVO_SEARCH?lenovoSearch:assisted(a.workflow)?lenovoAssisted:lenovoCommerce)(control,config,runtime,job,saved,abort.signal);}
    else if (runtime.site === 'lenovo') output=await lenovo(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='threatlocker') output=await threatlocker(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='rocketcyber') output=await rocketcyber(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='infocyte') output=await infocyte(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='bluebeam'&&job.kind==='action')output=await bluebeamAction(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='bluebeam') output=await bluebeam(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='autodesk'&&job.kind==='action')output=await autodeskAction(control,config,runtime,job,saved,abort.signal);
    else if(runtime.site==='autodesk') output=await autodesk(control,config,runtime,job,saved,abort.signal);
    else {
      ensure(runtime.site === 'synthetic' && config.allowSynthetic && runtime.tier === 'test','adapter_pending');
      const value = saved as { authenticated: boolean };
      ensure(value.authenticated,'authentication_required');
      output={ session:saved,result:{ evidence:'synthetic',records:3 },summary:{ evidence:'synthetic',recordCount:3,complete:true } };
    }
    ensure(!abort.signal.aborted,'collection_cancelled');
    await control.complete(job,output.session,output.result,output.summary);
  } catch (error) {
    const reason = error instanceof ControlError || error instanceof Failure ? error.message : 'worker_error';
    await control.fail(job,reason,error instanceof ControlError?error.diagnostics:undefined);
  } finally { clearInterval(timer); clearTimeout(deadline); stop?.removeEventListener('abort',cancel); }
  return true;
}
const execute=promisify(execFile);
export async function workAuthOnce(control: Control, config: Settings, owner: string, stop?: AbortSignal) {
  const auth=new AuthConnections(control), claimed=await auth.claim(owner); if(!claimed)return false;
  const {job,connection,session,runtime}=claimed,abort=new AbortController();
  const cancel=()=>abort.abort();stop?.addEventListener('abort',cancel,{once:true});if(stop?.aborted)cancel();
  let checking=false;
  const timer=setInterval(async()=>{if(checking)return;checking=true;try{if(!await auth.heartbeat(job))cancel();}catch{cancel();}finally{checking=false;}},5000);
  const deadline=setTimeout(cancel,Math.max(0,job.deadline_at.getTime()-Date.now()));
  try{
    ensure(!abort.signal.aborted,'collection_cancelled');
    const output=await kaseyaone(auth,config,connection,job,auth.blobs.get(connection,session.blob_id,'session'),runtime,abort.signal);
    ensure(!abort.signal.aborted,'collection_cancelled');await auth.finish(job,output);
  }catch(error){await auth.fail(job,error instanceof ControlError||error instanceof Failure?error.message:'worker_error');}
  finally{clearInterval(timer);clearTimeout(deadline);stop?.removeEventListener('abort',cancel);}
  return true;
}
async function docker(args:string[]) {
  try { return await execute('docker',args,{timeout:15000,maxBuffer:65536}); }
  catch { throw new ControlError('container_cleanup_unavailable'); }
}
export async function cleanup(control: Control, config: Settings) {
  // Only this application's UUID staging directories; never touch another project's containers.
  for (const entry of readdirSync(config.workDir,{ withFileTypes:true })) {
    if (!entry.isDirectory() || !uuid(entry.name)) continue;
    const active=(await control.db.query("SELECT 1 FROM jobs WHERE id=$1 AND state='running' AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() UNION ALL SELECT 1 FROM auth_jobs WHERE id=$1 AND state='running' AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp()",[entry.name])).rowCount;
    if (active) continue;
    // Resolve an immutable container ID by this job's label. A new job for the
    // same runtime cannot be killed by a stale stage cleanup.
    const probe=await docker(['ps','-aq','--filter',`label=rba.job-id=${entry.name}`]);
    for (const id of probe.stdout.trim().split('\n').filter(Boolean)) {
      ensure(/^[a-f0-9]{12,64}$/.test(id),'container_cleanup_unavailable');
      await docker(['rm','-f',id]);
    }
    const k1Receipt=join(config.workDir,entry.name,'state/issuance.enc');
    if(existsSync(k1Receipt)){const job=(await control.db.query('SELECT connection_id FROM auth_jobs WHERE id=$1',[entry.name])).rows[0];ensure(job,'auth_checkpoint_conflict');await new AuthConnections(control).archiveIssuance(entry.name,job.connection_id,new EncryptedFiles(join(config.workDir,entry.name,'credentials/key.pem')).read(k1Receipt,K1_ISSUANCE) as K1Issuance);}
    const actionPolicy=join(config.workDir,entry.name,'data/action-policy.enc');
    if(existsSync(actionPolicy)){const job=(await control.db.query('SELECT j.id,j.runtime_id,r.site FROM jobs j JOIN runtimes r ON r.id=j.runtime_id WHERE j.id=$1',[entry.name])).rows[0];ensure(job&&job.site==='autodesk','action_missing');await new Actions(control).archivePolicy(job,new EncryptedFiles(join(config.workDir,entry.name,'credentials/key.pem')).read(actionPolicy,AD_ACTION_CONTEXT));}
    const actionResponse=join(config.workDir,entry.name,'data/action-response.enc');
    if(existsSync(actionResponse)){const job=(await control.db.query('SELECT j.id,j.runtime_id,r.site FROM jobs j JOIN runtimes r ON r.id=j.runtime_id WHERE j.id=$1',[entry.name])).rows[0];ensure(job,'action_missing');await new Actions(control).archive(job,new EncryptedFiles(join(config.workDir,entry.name,'credentials/key.pem')).read(actionResponse,job.site==='lenovo'?COMMERCE_RESPONSE:job.site==='autodesk'?AD_ACTION_RESPONSE:BB_ACTION_RESPONSE));}
    const bbResponse=join(config.workDir,entry.name,'data/bluebeam-auth-response.enc');
    if(existsSync(bbResponse)){const job=(await control.db.query('SELECT id,runtime_id FROM jobs WHERE id=$1',[entry.name])).rows[0];ensure(job,'auth_checkpoint_conflict');const response=new EncryptedFiles(join(config.workDir,entry.name,'credentials/key.pem')).read(bbResponse,BB_AUTH_CONTEXT) as BBAuthResponse;await new BluebeamTokens(control).archive(job,response);}
    const authResponse=join(config.workDir,entry.name,'data/auth-response.enc');
    if(existsSync(authResponse)) {
      const job=(await control.db.query('SELECT id,runtime_id FROM jobs WHERE id=$1',[entry.name])).rows[0];
      ensure(job,'auth_checkpoint_conflict');
      const response=new EncryptedFiles(join(config.workDir,entry.name,'credentials/key.pem')).read(authResponse,AD_AUTH_CONTEXT) as ADAuthResponse;
      await new AutodeskTokens(control).archive(job,response);
    }
    rmSync(join(config.workDir,entry.name),{ recursive:true,force:true });
  }
}
export async function runWorker(config: Settings) {
  const db=pool(config.databaseUrl), control=new Control(db,new Blobs(config.blobDir,config.keyFile,config.keyId),!!config.allowSynthetic), owner=randomUUID();
  const stop=new AbortController();
  process.once('SIGTERM',()=>stop.abort()); process.once('SIGINT',()=>stop.abort());
  let maintenance:Promise<void>|undefined;
  const tick=() => maintenance ??= (async()=>{
    try { await new SessionCaptures(control,!!config.attendedCapture).tick();await control.tick(); await new AuthConnections(control).tick(); await new SessionObservations(control).tick(); await cleanup(control,config); await new Collections(control).maintain(); await new Integrations(control).component('scheduler',false); }
    catch { console.error('scheduler_unavailable');await new Integrations(control).component('scheduler',true).catch(()=>{}); }
  })().finally(()=>{maintenance=undefined;});
  let scheduler:NodeJS.Timeout|undefined;
  try {
    await cleanup(control,config); await tick(); scheduler=setInterval(()=>{ void tick(); },5000); console.log('worker_ready');
    while (!stop.signal.aborted) {
      try {
        const normal=await workOnce(control,config,owner,stop.signal);
        const authentication=!stop.signal.aborted&&await workAuthOnce(control,config,owner,stop.signal);
        const capture=!stop.signal.aborted&&await workCaptureOnce(control,config,owner,stop.signal);
        if(normal||authentication||capture)continue;
      }
      catch { console.error('worker_cycle_failed'); }
      await sleep(1000,undefined,{ signal:stop.signal }).catch(()=>{});
    }
  } finally { clearInterval(scheduler); await maintenance; await db.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runWorker(settings()).catch(()=>{ console.error('worker_start_failed'); process.exitCode=1; });
}
