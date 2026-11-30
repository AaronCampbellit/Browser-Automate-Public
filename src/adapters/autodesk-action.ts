import { generateKeyPairSync } from 'node:crypto';
import { join,resolve } from 'node:path';
import { rmSync,existsSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory,atomicPrivate } from '../private-files.ts';
import { ensure } from '../orchestrator/types.ts';
import type { Job,Runtime } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
import { Actions } from '../orchestrator/actions.ts';
import { autodesk } from './autodesk.ts';
import { runPython } from './lenovo.ts';
import type { AdapterResult } from './lenovo.ts';
import { adConfig,adSession,adInventory,AD_CONTEXT,AD_RESULT } from './autodesk-contract.ts';
import type { ADInventory } from './autodesk-contract.ts';
import { AD_ACTION_CONTEXT,AD_ACTION_RESPONSE,adMatching,adCreated,adSafety } from './autodesk-action-contract.ts';
import type { ADActionSafety } from './autodesk-action-contract.ts';

export async function autodeskAction(control:Control,settings:Settings,runtime:Runtime,job:Job,saved:unknown,signal:AbortSignal,execute:typeof runPython=runPython):Promise<AdapterResult>{
 const actions=new Actions(control),request=await actions.inspect(job),config=adConfig(control.config(runtime));
 let output=await autodesk(control,settings,runtime,{...job,kind:'health'},saved,signal,execute);
 const initial=output.result as ADInventory;
 let safety:ADActionSafety|undefined;
 // A separate read-only browser proves team defaults and classification. No
 // submission permit exists during this phase, including for a confirmed job.
 if(request.a.job_phase!=='reconcile'&&!adMatching(initial,request.input).length){
  const stage=join(settings.workDir,job.id);privateDirectory(stage);let retain=false;
  try{
   for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));
   atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));
   atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(config));const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
   enc.write(join(stage,'state/session.enc'),output.session,AD_CONTEXT);enc.write(join(stage,'state/action-input.enc'),{input:request.input},AD_ACTION_CONTEXT);
   await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'action-preflight'},signal);
   safety=adSafety(enc.read(join(stage,'data/action-safety.enc'),AD_ACTION_CONTEXT),config,request.input);
   const snapshot=adInventory(enc.read(join(stage,'data/inventory.enc'),AD_RESULT),config);
   ensure(snapshot.userId===initial.userId,'account_mismatch');
   output={...output,session:adSession(enc.read(join(stage,'state/session.enc'),AD_CONTEXT),config),result:snapshot};
  }finally{
   if(existsSync(join(stage,'data/action-policy.enc'))){retain=true;await actions.archivePolicy(job,new EncryptedFiles(join(stage,'credentials/key.pem')).read(join(stage,'data/action-policy.enc'),AD_ACTION_CONTEXT));retain=false;}
   if(!retain)rmSync(stage,{recursive:true,force:true});
  }
 }
 const before=output.result as ADInventory;
 if(request.a.job_phase==='preview'){
  await actions.stage(job,before,undefined,safety);return{...output,summary:{...output.summary,actionPhase:'preview'}};
 }
 let outcome:'created'|'already_exists'|'present';
 if(request.a.job_phase==='reconcile'){
  const observed=adCreated(before,request.input),proof=adSafety((request.preview as {safety:unknown}).safety,config,request.input,false);
  ensure(observed.guest===proof.guest,'action_precondition_changed');outcome='present';
 }else if(adMatching(before,request.input).length)outcome='already_exists';
 else{
  const preview=request.preview as {operation:string;safety:unknown};ensure(preview.operation==='create','action_precondition_changed');
  const previous=adSafety(preview.safety,config,request.input,false);
  ensure(safety&&safety.blockers.length===0&&safety.defaultAssignmentCount===0&&safety.fingerprint===previous.fingerprint,'action_precondition_changed');
  const grant=await actions.arm(job),stage=join(settings.workDir,job.id);privateDirectory(stage);let retain=false;
  try{
   for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));
   atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));
   atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(config));const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
   enc.write(join(stage,'state/session.enc'),output.session,AD_CONTEXT);enc.write(join(stage,'state/action-input.enc'),{input:request.input,until:grant.until,safety},AD_ACTION_CONTEXT);
   try{await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'act'},signal);}
   finally{if(existsSync(join(stage,'data/action-policy.enc'))){retain=true;await actions.archivePolicy(job,enc.read(join(stage,'data/action-policy.enc'),AD_ACTION_CONTEXT));retain=false;}if(existsSync(join(stage,'data/action-response.enc'))){retain=true;await actions.archive(job,enc.read(join(stage,'data/action-response.enc'),AD_ACTION_RESPONSE));retain=false;}}
   const snapshot=adInventory(enc.read(join(stage,'data/inventory.enc'),AD_RESULT),config),result=enc.read(join(stage,'data/action-result.enc'),AD_ACTION_CONTEXT) as {outcome:string};
   ensure(['created','already_exists'].includes(result.outcome),'action_result_invalid');outcome=result.outcome as 'created'|'already_exists';
   ensure(snapshot.userId===initial.userId,'account_mismatch');if(outcome==='created')ensure(adCreated(snapshot,request.input).guest===safety.guest,'action_precondition_changed');
   output={session:adSession(enc.read(join(stage,'state/session.enc'),AD_CONTEXT),config),result:snapshot,summary:{evidence:'live_isolated',complete:true,userCount:snapshot.users.length,productCount:snapshot.products.length,assignmentCount:snapshot.users.reduce((n,u)=>n+u.assignments.length,0)}};
  }finally{if(!retain)rmSync(stage,{recursive:true,force:true});}
 }
 ensure(!signal.aborted,'collection_cancelled');await actions.stage(job,output.result as ADInventory,outcome);
 return{...output,summary:{...output.summary,actionPhase:request.a.job_phase,actionOutcome:outcome}};
}
