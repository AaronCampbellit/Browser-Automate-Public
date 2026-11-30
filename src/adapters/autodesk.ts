import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { rmSync, existsSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory, atomicPrivate } from '../private-files.ts';
import { ensure, ControlError } from '../orchestrator/types.ts';
import {Failure} from '../errors.ts';
import {failureDiagnostics} from '../diagnostics.ts';
import type { Runtime, Job } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
import { runPython } from './lenovo.ts';
import type { AdapterResult } from './lenovo.ts';
import { adConfig, adSession, adToken, adInventory, AD_CONTEXT, AD_RESULT, AD_AUTH_CONTEXT } from './autodesk-contract.ts';

import { adRefresh } from './autodesk-auth-contract.ts';
import type { ADAuthResponse } from './autodesk-auth-contract.ts';
import { AutodeskTokens } from '../orchestrator/autodesk-tokens.ts';

export async function autodesk(control: Control, settings: Settings, runtime: Runtime, job: Job, session: unknown, signal: AbortSignal, execute: typeof runPython = runPython): Promise<AdapterResult> {
  ensure(['verify','collect','health','renew'].includes(job.kind), 'renewal_unvalidated');
  const config = adConfig(control.config(runtime)), stage = join(settings.workDir, job.id); privateDirectory(stage);
  let retainStage=false,issuanceStarted=false;const diagnostics:Record<string,unknown>={refreshAttempted:false,credentialCheckpointed:false,recoveryAttempted:false};
  try {
    for (const d of ['credentials','state','data','egress']) privateDirectory(join(stage, d));
    atomicPrivate(join(stage, 'credentials/key.pem'), generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
    atomicPrivate(join(stage, 'credentials/config.json'), JSON.stringify(config));
    const crypto = new EncryptedFiles(join(stage, 'credentials/key.pem')), tokens=new AutodeskTokens(control);
    const original=adSession(session,config);let current=await tokens.resolve(job,original), renewalStatus='not_needed';
    const refresh=adRefresh(current), bootstrap=!refresh&&!!current.bootstrap;
    const rotate=async()=>{
      issuanceStarted=true;
      await tokens.begin(job,current);crypto.write(join(stage,'state/auth-input.enc'),current,AD_CONTEXT);
      let failure:unknown;
      try{await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'renew'},signal);}catch(error){failure=error;}
      if(existsSync(join(stage,'data/auth-response.enc'))) {
        retainStage=true;
        const response=crypto.read(join(stage,'data/auth-response.enc'),AD_AUTH_CONTEXT) as ADAuthResponse;
        await tokens.archive(job,response);retainStage=false;
        diagnostics.refreshAttempted=true;diagnostics.refreshHttpStatus=response.status;diagnostics.refreshAccepted=response.status===200;
        try{const parsed=JSON.parse(response.text);const safe=failureDiagnostics({providerError:parsed?.error});if(safe?.providerError)diagnostics.providerError=safe.providerError;}catch{}
        try{current=await tokens.checkpoint(job,current,response);}catch(error){
          throw new ControlError(error instanceof ControlError||error instanceof Failure?error.message:'authentication_required',409,failureDiagnostics({...diagnostics,stage:'token_refresh',endpoint:'token'}));
        }
        diagnostics.credentialCheckpointed=true;renewalStatus=bootstrap?'bootstrapped':'refreshed';
      }else{if(failure)throw failure;ensure(false,'authentication_required');}
    };
    if(bootstrap||refresh&&(job.kind==='renew'||Date.parse(adToken(current).expiresAt)<=Date.now()+600000))await rotate();
    else if(!refresh)renewalStatus='unavailable';
    const {bootstrap:_bootstrap,...product}=current;current=adSession(product,config);
    const collect=async()=>{
      crypto.write(join(stage, 'state', job.kind === 'verify' ? 'session-candidate.enc' : 'session.enc'), current, AD_CONTEXT);
      await execute(resolve(import.meta.dirname, '../..'), stage, runtime, {...job,kind:job.kind==='renew'?'health':job.kind}, signal);
    };
    try{await collect();}catch(error){
      // One known-authentication failure may use the still-ready canonical refresh
      // credential. Never repeat issuance after a response, uncertainty or cancellation.
      if(!(error instanceof ControlError)||error.message!=='authentication_required'||job.kind==='verify'||issuanceStarted||!adRefresh(current)||signal.aborted)throw error;
      const trigger=failureDiagnostics(error.diagnostics);diagnostics.recoveryAttempted=true;diagnostics.recoveryStage=trigger?.stage;diagnostics.recoveryEndpoint=trigger?.endpoint;diagnostics.recoveryHttpStatus=trigger?.httpStatus;await rotate();await collect();
    }
    const result = adInventory(crypto.read(join(stage, 'data/inventory.enc'), AD_RESULT), config);
    const updated = adSession(crypto.read(join(stage, 'state/session.enc'), AD_CONTEXT), config);
    ensure(result.userId === adToken(original).userId && result.userId === adToken(updated).userId, 'account_mismatch');
    return { session: updated, result, summary: { evidence: 'live_isolated', complete: true, userCount: result.users.length, productCount: result.products.length,
      assignmentCount: result.users.reduce((n,u) => n + u.assignments.length, 0), unlistedAssignmentPoolCount: result.unlistedAssignmentPools.length, renewalStatus,recoveryAttempted:diagnostics.recoveryAttempted===true,...(typeof diagnostics.recoveryStage==='string'?{recoveryStage:diagnostics.recoveryStage}:{}),...(typeof diagnostics.recoveryHttpStatus==='number'?{recoveryHttpStatus:diagnostics.recoveryHttpStatus}:{}) } };
  } catch(error){
    if(error instanceof ControlError||error instanceof Failure)throw new ControlError(error.message,409,failureDiagnostics({...diagnostics,...(error instanceof ControlError&&error.diagnostics&&typeof error.diagnostics==='object'?error.diagnostics:{})}));
    throw error;
  } finally { if(!retainStage)rmSync(stage, { recursive: true, force: true }); }
}
