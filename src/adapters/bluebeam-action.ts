import { generateKeyPairSync } from 'node:crypto';import { join,resolve } from 'node:path';import{rmSync,existsSync}from'node:fs';
import{EncryptedFiles}from'../crypto.ts';import{privateDirectory,atomicPrivate}from'../private-files.ts';import{ensure}from'../orchestrator/types.ts';
import type{Job,Runtime}from'../orchestrator/types.ts';import type{Control}from'../orchestrator/control.ts';import type{Settings}from'../orchestrator/config.ts';
import{Actions}from'../orchestrator/actions.ts';import{bluebeam}from'./bluebeam.ts';import{runPython}from'./lenovo.ts';import type{AdapterResult}from'./lenovo.ts';
import{bbConfig,bbSession,bbInventory,BB_CONTEXT,BB_RESULT}from'./bluebeam-contract.ts';import type{BBInventory}from'./bluebeam-contract.ts';
import{BB_ACTION_CONTEXT,BB_ACTION_RESPONSE,bbMatching,bbCreated}from'./bluebeam-action-contract.ts';
export async function bluebeamAction(control:Control,settings:Settings,runtime:Runtime,job:Job,saved:unknown,signal:AbortSignal,execute:typeof runPython=runPython):Promise<AdapterResult>{
 const actions=new Actions(control),request=await actions.inspect(job);
 let output=await bluebeam(control,settings,runtime,{...job,kind:'health'},saved,signal,execute);const before=output.result as BBInventory;
 if(request.a.job_phase==='preview'){await actions.stage(job,before);return{...output,summary:{...output.summary,actionPhase:'preview'}};}
 let outcome:'created'|'already_exists'|'present';
 if(request.a.job_phase==='reconcile'){bbCreated(before,request.input);outcome='present';}
 else if(bbMatching(before,request.input).length)outcome='already_exists';
 else {
  ensure((request.preview as {operation:string}).operation==='create','action_precondition_changed');
  const grant=await actions.arm(job),config=bbConfig(control.config(runtime)),stage=join(settings.workDir,job.id);privateDirectory(stage);let retain=false;
  try{
   for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(config));const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
   enc.write(join(stage,'state/session.enc'),output.session,BB_CONTEXT);enc.write(join(stage,'state/action-input.enc'),{input:request.input,until:grant.until},BB_ACTION_CONTEXT);
   try{await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'act'},signal);}
   finally{if(existsSync(join(stage,'data/action-response.enc'))){retain=true;await actions.archive(job,enc.read(join(stage,'data/action-response.enc'),BB_ACTION_RESPONSE));retain=false;}}
   const snapshot=bbInventory(enc.read(join(stage,'data/inventory.enc'),BB_RESULT),config),result=enc.read(join(stage,'data/action-result.enc'),BB_ACTION_CONTEXT) as {outcome:string};ensure(['created','already_exists'].includes(result.outcome),'action_result_invalid');outcome=result.outcome as 'created'|'already_exists';ensure(snapshot.userId===before.userId&&snapshot.subject===before.subject,'account_mismatch');
   output={session:bbSession(enc.read(join(stage,'state/session.enc'),BB_CONTEXT),config),result:snapshot,summary:{evidence:'live_isolated',complete:true,userCount:snapshot.users.length,licenseCount:snapshot.licenses.length}};
  }finally{if(!retain)rmSync(stage,{recursive:true,force:true});}
 }
 ensure(!signal.aborted,'collection_cancelled');await actions.stage(job,output.result as BBInventory,outcome);return{...output,summary:{...output.summary,actionPhase:request.a.job_phase,actionOutcome:outcome}};
}
