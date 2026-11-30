import { generateKeyPairSync } from 'node:crypto';
import { join,resolve } from 'node:path';
import { rmSync } from 'node:fs';
import { EncryptedFiles,SESSION_CONTEXT } from '../crypto.ts';
import { privateDirectory,atomicPrivate } from '../private-files.ts';
import { parseConfig } from '../config.ts';
import { ensure } from '../orchestrator/types.ts';
import type { Job,Runtime } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
import { Actions } from '../orchestrator/actions.ts';
import { lenovo,runPython } from './lenovo.ts';
import { SEARCH_CONTEXT } from './lenovo-search-contract.ts';
export async function lenovoSearch(control:Control,settings:Settings,runtime:Runtime,job:Job,saved:unknown,signal:AbortSignal,execute:typeof runPython=runPython){
 const actions=new Actions(control),input=await actions.inspectSearch(job);
 // Reuse canonical account/scope verification and renewal before borrowing state.
 const output=await lenovo(control,settings,runtime,{...job,kind:'health'},saved,signal,execute),stage=join(settings.workDir,job.id);
 try {
  privateDirectory(stage);for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));
  atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));
  atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(parseConfig(control.config(runtime))));
  const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));enc.write(join(stage,'state/session.enc'),output.session,SESSION_CONTEXT);enc.write(join(stage,'state/search-input.enc'),input,SEARCH_CONTEXT);
  await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{id:job.id,kind:'search'},signal);
  ensure(!signal.aborted,'collection_cancelled');await actions.stageSearch(job,enc.read(join(stage,'data/search-result.enc'),SEARCH_CONTEXT));
  return {...output,summary:{...output.summary,actionPhase:'search'}};
 }finally{rmSync(stage,{recursive:true,force:true});}
}
