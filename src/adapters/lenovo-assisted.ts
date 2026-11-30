import {generateKeyPairSync} from 'node:crypto';import {join,resolve} from 'node:path';import {rmSync} from 'node:fs';
import {EncryptedFiles,SESSION_CONTEXT} from '../crypto.ts';import {privateDirectory,atomicPrivate} from '../private-files.ts';import {parseConfig} from '../config.ts';
import {ensure} from '../orchestrator/types.ts';import type {Job,Runtime} from '../orchestrator/types.ts';import type {Control} from '../orchestrator/control.ts';import type {Settings} from '../orchestrator/config.ts';import {Actions} from '../orchestrator/actions.ts';
import {lenovo,runPython} from './lenovo.ts';import {SEARCH_CONTEXT} from './lenovo-search-contract.ts';import type {Device} from './lenovo-search-contract.ts';
import {ASSISTED_CONTEXT,LENOVO_HANDOFF,handoffResult} from './lenovo-assisted-contract.ts';
export async function lenovoAssisted(control:Control,settings:Settings,runtime:Runtime,job:Job,saved:unknown,signal:AbortSignal,execute:typeof runPython=runPython){
 const actions=new Actions(control),request=await actions.inspectAssisted(job),output=await lenovo(control,settings,runtime,{...job,kind:'health'},saved,signal,execute),stage=join(settings.workDir,job.id);
 try{
  privateDirectory(stage);for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(parseConfig(control.config(runtime))));const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));enc.write(join(stage,'state/session.enc'),output.session,SESSION_CONTEXT);
  let result:unknown;
  if(request.workflow===LENOVO_HANDOFF){ensure('sku'in request.input&&request.source.searchInput,'action_source_invalid');enc.write(join(stage,'state/search-input.enc'),request.source.searchInput,SEARCH_CONTEXT);await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'search'},signal);const search=enc.read(join(stage,'data/search-result.enc'),SEARCH_CONTEXT) as {complete:boolean;devices:Device[]};const d=search.devices.find(x=>'sku'in request.input&&x.sku===request.input.sku);ensure(search.complete&&d,'device_no_longer_available');result=handoffResult(request.input,d);}
  else{enc.write(join(stage,'state/assisted-input.enc'),{input:request.input,handoff:request.source.handoff},ASSISTED_CONTEXT);await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'quote-read'},signal);result=enc.read(join(stage,'data/assisted-result.enc'),ASSISTED_CONTEXT);}
  ensure(!signal.aborted,'collection_cancelled');await actions.stageAssisted(job,result);return{...output,summary:{...output.summary,actionPhase:'assisted_read'}};
 }finally{rmSync(stage,{recursive:true,force:true});}
}
