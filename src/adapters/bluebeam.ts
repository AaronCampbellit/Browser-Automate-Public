import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { rmSync, existsSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory, atomicPrivate } from '../private-files.ts';
import { ensure } from '../orchestrator/types.ts';
import type { Runtime, Job } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
import { runPython } from './lenovo.ts';
import type { AdapterResult } from './lenovo.ts';
import { bbConfig, bbSession, bbToken, bbInventory, BB_CONTEXT, BB_RESULT, BB_AUTH_CONTEXT } from './bluebeam-contract.ts';

import { bbRefresh } from './bluebeam-auth-contract.ts';
import type { BBAuthResponse } from './bluebeam-auth-contract.ts';
import { BluebeamTokens } from '../orchestrator/bluebeam-tokens.ts';

export async function bluebeam(control: Control, settings: Settings, runtime: Runtime, job: Job, session: unknown, signal: AbortSignal, execute: typeof runPython = runPython): Promise<AdapterResult> {
  ensure(['verify','collect','health','renew'].includes(job.kind), 'renewal_unvalidated');
  const config = bbConfig(control.config(runtime)), stage = join(settings.workDir, job.id); privateDirectory(stage);
  let retainStage=false;
  try {
    for (const d of ['credentials','state','data','egress']) privateDirectory(join(stage, d));
    atomicPrivate(join(stage, 'credentials/key.pem'), generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
    atomicPrivate(join(stage, 'credentials/config.json'), JSON.stringify(config));
    const crypto = new EncryptedFiles(join(stage, 'credentials/key.pem')), tokens=new BluebeamTokens(control);
    const original=bbSession(session,config);let current=await tokens.resolve(job,original), renewalStatus='not_needed';
    const priorIdentity=current.credentials?bbToken(current).userId:null;
    const refresh=bbRefresh(current), bootstrap=!refresh&&!!current.bootstrap;
    if(bootstrap||refresh&&(job.kind==='renew'||Date.parse(bbToken(current).expiresAt)<=Date.now()+600000)) {
      await tokens.begin(job,current);crypto.write(join(stage,'state/auth-input.enc'),current,BB_CONTEXT);
      let failure:unknown;
      try{await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'renew'},signal);}catch(error){failure=error;}
      if(existsSync(join(stage,'data/bluebeam-auth-response.enc'))) {
        retainStage=true;
        const response=crypto.read(join(stage,'data/bluebeam-auth-response.enc'),BB_AUTH_CONTEXT) as BBAuthResponse;
        await tokens.archive(job,response);retainStage=false;
        current=await tokens.checkpoint(job,current,response);renewalStatus=bootstrap?'bootstrapped':'refreshed';
      }else{if(failure)throw failure;ensure(false,'authentication_required');}
    }else if(!refresh)renewalStatus='unavailable';
    const {bootstrap:_bootstrap,...product}=current;current=bbSession(product,config);
    crypto.write(join(stage, 'state', job.kind === 'verify' ? 'session-candidate.enc' : 'session.enc'), current, BB_CONTEXT);
    await execute(resolve(import.meta.dirname, '../..'), stage, runtime, {...job,kind:job.kind==='renew'?'health':job.kind}, signal);
    const result = bbInventory(crypto.read(join(stage, 'data/inventory.enc'), BB_RESULT), config);
    const updated = bbSession(crypto.read(join(stage, 'state/session.enc'), BB_CONTEXT), config);
    ensure((!priorIdentity||result.userId===priorIdentity) && result.userId === bbToken(updated).userId, 'account_mismatch');
    return { session: updated, result, summary: { evidence: 'live_isolated', complete: true, userCount: result.users.length, licenseCount: result.licenses.length,
      assignmentCount: result.users.filter(u=>u.subscription||u.serialNumber).length, renewalCount: result.renewals.length, unlistedAssignmentCount: result.unlistedAssignmentSerials.length, renewalStatus } };
  } finally { if(!retainStage)rmSync(stage, { recursive: true, force: true }); }
}
