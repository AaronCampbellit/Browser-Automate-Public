import { generateKeyPairSync } from 'node:crypto';
import { join,resolve } from 'node:path';
import { rmSync,existsSync } from 'node:fs';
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
import type { Device } from './lenovo-search-contract.ts';
import { COMMERCE_CONTEXT,COMMERCE_RESPONSE,cartWorkflow,nativeCommerce,selectedCart } from './lenovo-commerce-contract.ts';
import type { Cart } from './lenovo-commerce-contract.ts';
export async function lenovoCommerce(control:Control,settings:Settings,runtime:Runtime,job:Job,saved:unknown,signal:AbortSignal,execute:typeof runPython=runPython){
 const actions=new Actions(control),request=await actions.inspectCommerce(job),phase=request.a.job_phase;
 ensure(nativeCommerce(request.a.workflow)||phase==='reconcile','lenovo_manual_handoff_required');
 const output=await lenovo(control,settings,runtime,{...job,kind:'health'},saved,signal,execute),stage=join(settings.workDir,job.id);let retain=false;
 try{
  privateDirectory(stage);for(const d of ['credentials','state','data','egress'])privateDirectory(join(stage,d));atomicPrivate(join(stage,'credentials/key.pem'),generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}));atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(parseConfig(control.config(runtime))));
  const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));enc.write(join(stage,'state/session.enc'),output.session,SESSION_CONTEXT);
  const run=async(mode:'native-act'|'action-preflight',extras:object={})=>{
   enc.write(join(stage,'state/action-input.enc'),{workflow:request.a.workflow,input:request.input,...extras},COMMERCE_CONTEXT);
   try{await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:mode},signal);}
   finally{if(existsSync(join(stage,'data/action-response.enc'))){retain=true;await actions.archive(job,enc.read(join(stage,'data/action-response.enc'),COMMERCE_RESPONSE));retain=false;}}
   ensure(!signal.aborted,'collection_cancelled');return enc.read(join(stage,'data/action-result.enc'),COMMERCE_CONTEXT) as any;
  };
  if(phase==='reconcile'){
   const result=await run('action-preflight',{reconcile:true,receipt:request.receipt,expectedCart:(request.preview as any)?.cart});await actions.stageCommerce(job,result);return output;
  }
  let device:Device|undefined;
  if(cartWorkflow(request.a.workflow)){
   ensure('sku'in request.input&&request.source.searchInput,'action_source_invalid');enc.write(join(stage,'state/search-input.enc'),request.source.searchInput,SEARCH_CONTEXT);
   await execute(resolve(import.meta.dirname,'../..'),stage,runtime,{...job,kind:'search'},signal);
   const search=enc.read(join(stage,'data/search-result.enc'),SEARCH_CONTEXT) as {complete:boolean;devices:Device[]};device=search.devices.find(d=>d.sku===('sku'in request.input?request.input.sku:''));ensure(search.complete===true&&device,'device_no_longer_available');
  }
  const observed=await run('action-preflight'),cart=observed.cart as Cart,isCart=cartWorkflow(request.a.workflow);
  const alreadyPresent='sku'in request.input&&selectedCart(cart,request.input.sku,request.input.quantity);
  const canExecute=isCart?cart.lines.length===0||alreadyPresent:cart.fingerprint===request.source.cart?.fingerprint&&cart.lines.length===1;
  const preview={transport:'chromium',canExecute,operation:isCart?(alreadyPresent?'already_present':'add_to_cart'):'create_quote',cart,device:device??null,input:request.input,blockers:canExecute?[]:['cart_contains_unrelated_or_changed_items'],message:isCart?'Add this exact SKU and quantity to the account cart. The actual cart price will be reviewed separately before quoting.':'Save these exact cart contents as a new Lenovo quote. Lenovo may send its normal quote notification; quote follow-up is disabled. No order is placed.'};
  if(phase==='preview')await actions.stageCommerce(job,preview);
  else{
   const approved=request.preview as typeof preview;ensure(canExecute&&approved.canExecute&&cart.fingerprint===approved.cart.fingerprint&&(!isCart||device?.price===approved.device?.price&&device?.url===approved.device?.url),'action_precondition_changed');
   if(alreadyPresent)await actions.stageCommerce(job,{cart,outcome:'already_present',message:'The selected device and quantity are already in the cart; nothing was added.'});
   else{const grant=await actions.arm(job),result=await run('native-act',{until:grant.until,expectedCart:cart,...(isCart?{deviceUrl:device!.url}:{})});await actions.stageCommerce(job,result);}
  }
  return {...output,summary:{...output.summary,actionPhase:phase}};
 }finally{if(!retain)rmSync(stage,{recursive:true,force:true});}
}
