import {assisted,assistedInput,LENOVO_HANDOFF,LENOVO_VERIFY_QUOTE} from '../adapters/lenovo-assisted-contract.ts';
import { LENOVO_CART,LENOVO_QUOTE,LENOVO_NATIVE_CART,LENOVO_NATIVE_QUOTE,cartWorkflow,nativeCommerce,commerce,commerceInput,rejectedCart } from '../adapters/lenovo-commerce-contract.ts';
import { LENOVO_SEARCH,searchInput } from '../adapters/lenovo-search-contract.ts';
import { randomUUID } from 'node:crypto';
import { transaction } from './db.ts';
import type { Tx } from './db.ts';
import type { Control } from './control.ts';
import type { Actor,Job,Runtime } from './types.ts';
import { ensure,uuid } from './types.ts';
import { BB_ACTION,actionHash,bbCreateUser,bbActionPreview,bbMatching,bbCreated } from '../adapters/bluebeam-action-contract.ts';
import type { BBCreateUser } from '../adapters/bluebeam-action-contract.ts';
import { bbConfig } from '../adapters/bluebeam-contract.ts';
import type { BBInventory } from '../adapters/bluebeam-contract.ts';
import { AD_ACTION,adCreateUser,adActionPreview,adMatching,adCreated,adSafety } from '../adapters/autodesk-action-contract.ts';
import { adConfig } from '../adapters/autodesk-contract.ts';
import type { ADInventory } from '../adapters/autodesk-contract.ts';

type ActionInventory=BBInventory|ADInventory;
export const actionCatalog=[
 {id:LENOVO_SEARCH,site:'lenovo',label:'Search Lenovo devices by spec'},
 {id:LENOVO_HANDOFF,site:'lenovo',label:'Prepare assisted Lenovo quote'},
 {id:LENOVO_VERIFY_QUOTE,site:'lenovo',label:'Verify saved Lenovo quote'},
 {id:LENOVO_NATIVE_CART,site:'lenovo',label:'Add selected device to cart'},
 {id:LENOVO_NATIVE_QUOTE,site:'lenovo',label:'Save selected cart as quote'},
 {id:LENOVO_CART,site:'lenovo',label:'Add selected device to cart'},
 {id:LENOVO_QUOTE,site:'lenovo',label:'Save selected cart as quote'},
 {id:BB_ACTION,site:'bluebeam',label:'Create Bluebeam user'},
 {id:AD_ACTION,site:'autodesk',label:'Create Autodesk user'}
] as const;
const registration=(r:Runtime)=>actionCatalog.find(entry=>entry.site===r.site)??null;
function actionAccess(actor:Actor,workflow:string){ensure(actor.actionWorkflows===undefined||actor.actionWorkflows.includes(workflow),'integration_workflow_denied',403);}
function workflow(r:Runtime){const entry=registration(r);ensure(entry,'action_not_supported');return entry.id;}
function bound(r:Runtime,a:any){ensure(actionCatalog.some(entry=>entry.site===r.site&&entry.id===a.workflow),'action_changed');}
function actionInput(r:Runtime,value:unknown):BBCreateUser{ensure(registration(r),'action_not_supported');return r.site==='autodesk'?adCreateUser(value):bbCreateUser(value);}
function scoped(r:Runtime,snapshot:ActionInventory,config:unknown){
 ensure(snapshot.complete===true,'action_result_missing');
 if(r.site==='autodesk'){const c=adConfig(config);ensure(snapshot.kind==='autodesk_inventory'&&snapshot.teamId===c.teamId&&snapshot.teamName===c.teamName,'action_changed');}
 else {ensure(r.site==='bluebeam','action_not_supported');const c=bbConfig(config);ensure(snapshot.kind==='bluebeam_inventory'&&snapshot.organizationId===c.organizationId&&snapshot.organizationName===c.organizationName,'action_changed');}
}
function preview(r:Runtime,snapshot:ActionInventory,input:BBCreateUser,safety?:unknown){if(r.site==='autodesk'){ensure(snapshot.kind==='autodesk_inventory','action_changed');const proof=safety==null?null:adSafety(safety,{schema:1,teamId:snapshot.teamId,teamName:snapshot.teamName,maxPages:100},input);return adActionPreview(snapshot,input,proof);}ensure(r.site==='bluebeam'&&snapshot.kind==='bluebeam_inventory','action_changed');return bbActionPreview(snapshot,input);}
function matching(r:Runtime,snapshot:ActionInventory,input:BBCreateUser){if(r.site==='autodesk'){ensure(snapshot.kind==='autodesk_inventory','action_changed');return adMatching(snapshot,input);}ensure(r.site==='bluebeam'&&snapshot.kind==='bluebeam_inventory','action_changed');return bbMatching(snapshot,input);}
function created(r:Runtime,snapshot:ActionInventory,input:BBCreateUser){if(r.site==='autodesk'){ensure(snapshot.kind==='autodesk_inventory','action_changed');return adCreated(snapshot,input);}ensure(r.site==='bluebeam'&&snapshot.kind==='bluebeam_inventory','action_changed');return bbCreated(snapshot,input);}

export class Actions {
 readonly control:Control;
 constructor(control:Control){this.control=control;}
 input(r:Runtime,a:any):BBCreateUser{bound(r,a);return actionInput(r,this.control.blobs.get(r,a.input_blob,'config'));}
 executable(r:Runtime,a:any){bound(r,a);ensure(a.preview_blob,'action_result_missing');const p=this.control.blobs.get(r,a.preview_blob,'result') as {canExecute?:boolean};ensure(p.canExecute!==false,'action_preview_blocked');if(nativeCommerce(a.workflow))ensure((p as {transport?:string}).transport==='chromium','preview_changed');}
 async row(tx:Tx|Control['db'],r:Runtime,id:string,actor?:Actor){ensure(uuid(id),'not_found',404);const a=(await tx.query('SELECT a.*,(SELECT reason FROM jobs WHERE id=a.job_id) AS reason FROM runtime_actions a WHERE id=$1 AND runtime_id=$2',[id,r.id])).rows[0];ensure(a,'not_found',404);bound(r,a);if(actor)actionAccess(actor,a.workflow);return a;}
 async forJob(tx:Tx|Control['db'],r:Runtime,job:Job){const a=(await tx.query('SELECT a.*,j.phase AS job_phase FROM runtime_actions a JOIN action_jobs j ON j.action_id=a.id WHERE j.job_id=$1 AND a.runtime_id=$2',[job.id,r.id])).rows[0];ensure(a,'action_missing');bound(r,a);return a;}
 async fence(tx:Tx,job:Job){const r=await this.control.runtime(tx,job.runtime_id,undefined,'viewer',true);const j=(await tx.query(`SELECT * FROM jobs WHERE id=$1 AND runtime_id=$2 AND owner=$3 AND generation=$4 AND state='running' AND NOT cancel_requested AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp()`,[job.id,r.id,job.owner,job.generation])).rows[0];ensure(j&&r.generation===job.generation&&r.current_session===job.expected_current&&r.desired_state!=='disabled','stale_publication');return{r,j};}
 async list(actor:Actor,runtimeId:string,query=new URLSearchParams()){const r=await this.control.runtime(this.control.db,runtimeId,actor);const allowed=actor.actionWorkflows??null;
  const before=query.get('before'),state=query.get('state')??'all';ensure(before===null||uuid(before),'invalid_cursor',400);ensure(['all','open','closed'].includes(state),'invalid_action_state',400);
  const scoped=`WITH scoped AS (SELECT a.*,state IN ('previewing','ready','queued','running','submitting','uncertain') AS is_open FROM runtime_actions a WHERE runtime_id=$1 AND ($2::text[] IS NULL OR workflow=ANY($2)))`;
  const counts=(await this.control.db.query(`${scoped} SELECT count(*)::int AS total,count(*) FILTER(WHERE is_open)::int AS open,count(*) FILTER(WHERE NOT is_open)::int AS closed FROM scoped`,[r.id,allowed])).rows[0];
  const rows=(await this.control.db.query(`${scoped} SELECT a.*,(SELECT reason FROM jobs WHERE id=a.job_id) AS reason FROM scoped a WHERE ($3='all' OR is_open=($3='open')) AND ($4::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM scoped WHERE id=$4)) ORDER BY created_at DESC,id DESC LIMIT 101`,[r.id,allowed,state,before])).rows;
  return{catalog:actionCatalog.filter(entry=>entry.site===r.site&&(!commerce(entry.id)||nativeCommerce(entry.id))&&(!allowed||allowed.includes(entry.id))).map(entry=>({...entry,confirmationRequired:entry.id!==LENOVO_SEARCH&&!assisted(entry.id),...(entry.id===LENOVO_SEARCH||assisted(entry.id)?{readOnly:true}:entry.site==='lenovo'?{}:{role:'Regular user',license:'None'})})),actions:rows.slice(0,100).map(a=>this.view(r,a)),nextCursor:rows.length>100?rows[99].id:null,counts};}
 async detail(actor:Actor,runtimeId:string,id:string){const r=await this.control.runtime(this.control.db,runtimeId,actor);return this.view(r,await this.row(this.control.db,r,id,actor));}
 view(r:Runtime,a:any){return{reason:a.reason??null,id:a.id,workflow:a.workflow,state:a.state,phase:a.phase,jobId:a.job_id,createdAt:a.created_at,updatedAt:a.updated_at,confirmedAt:a.confirmed_at,submittedAt:a.submitted_at,previewExpiresAt:a.preview_expires_at,previewHash:a.preview_hash,input:assisted(a.workflow)?assistedInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config')):commerce(a.workflow)?commerceInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config')):r.site==='lenovo'?searchInput(this.control.blobs.get(r,a.input_blob,'config')):this.input(r,a),preview:a.preview_blob?this.control.blobs.get(r,a.preview_blob,'result'):null,result:a.result_blob?this.control.blobs.get(r,a.result_blob,'result'):null};}
 async prepare(actor:Actor,runtimeId:string,workflow:unknown,value:unknown,key:unknown){
  ensure(typeof workflow==='string'&&actionCatalog.some(a=>a.id===workflow)&&typeof key==='string'&&/^[a-zA-Z0-9:_-]{8,100}$/.test(key),'invalid_action',400);
  return transaction(this.control.db,async tx=>{const r=await this.control.runtime(tx,runtimeId,actor,'admin',true);ensure(actionCatalog.some(entry=>entry.site===r.site&&entry.id===workflow),'action_not_supported');actionAccess(actor,workflow);ensure(!commerce(workflow)||nativeCommerce(workflow),'lenovo_manual_handoff_required');const input=assisted(workflow)?assistedInput(workflow,value):commerce(workflow)?commerceInput(workflow,value):r.site==='lenovo'?searchInput(value):actionInput(r,value),hash=actionHash(input);
   const old=(await tx.query('SELECT * FROM runtime_actions WHERE runtime_id=$1 AND idempotency_key=$2',[r.id,key])).rows[0];if(old){ensure(old.workflow===workflow&&old.input_hash===hash,'idempotency_conflict');return this.view(r,old);}
   ensure(r.current_session&&r.config_blob&&r.health!=='needs_login','verified_session_required');
   if(assisted(workflow))await this.assistedSource(tx,r,workflow,input,actor);
   if(commerce(workflow))await this.commerceSource(tx,r,workflow,input,actor);
   const id=randomUUID(),blob=randomUUID();this.control.blobs.put(r,blob,'config',input);
   const a=(await tx.query(`INSERT INTO runtime_actions(id,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,idempotency_key,state,phase) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'previewing','preview') RETURNING *`,[id,r.id,workflow,actor.id,blob,hash,commerce(workflow)?actionHash(['lenovo',r.id,'cart-and-quote']):r.site==='lenovo'?hash:actionHash([r.site==='autodesk'?adConfig(this.control.config(r)).teamId:bbConfig(this.control.config(r)).organizationId,'email' in input?input.email:null]),r.config_blob,key])).rows[0];
   const job=await this.queue(tx,r,actor.id,a,'preview');await this.control.event(tx,r,actor.id,'action_preview_requested',String(workflow),job.id);return this.view(r,{...a,job_id:job.id});
  });
 }
 async queue(tx:Tx,r:Runtime,actor:string,a:any,phase:'preview'|'execute'|'reconcile'){
  bound(r,a);const job=await this.control.enqueueTx(tx,r,actor,'action',null,'action:'+a.id+':'+phase+':'+randomUUID(),null,'check');
  await tx.query('INSERT INTO action_jobs(job_id,action_id,phase) VALUES($1,$2,$3)',[job.id,a.id,phase]);await tx.query('UPDATE runtime_actions SET job_id=$2,phase=$3,updated_at=clock_timestamp() WHERE id=$1',[a.id,job.id,phase]);
  if(phase==='execute')await tx.query('UPDATE jobs SET deadline_at=LEAST(deadline_at,$2) WHERE id=$1',[job.id,a.preview_expires_at]);return job;
 }
 async confirm(actor:Actor,runtimeId:string,id:string,hash:unknown){
  return transaction(this.control.db,async tx=>{const r=await this.control.runtime(tx,runtimeId,actor,'admin',true),a=await this.row(tx,r,id,actor);ensure(!commerce(a.workflow)||nativeCommerce(a.workflow),'lenovo_manual_handoff_required');ensure(a.workflow!==LENOVO_SEARCH&&!assisted(a.workflow),'action_not_supported');ensure(typeof hash==='string'&&hash===a.preview_hash,'preview_changed');this.executable(r,a);
   if(['queued','running','submitting','succeeded'].includes(a.state))return this.view(r,a);
   ensure(a.state==='ready'&&a.config_blob===r.config_blob&&(await tx.query('SELECT $1::timestamptz>clock_timestamp() AS fresh',[a.preview_expires_at])).rows[0].fresh,'preview_expired');
   ensure(!(await tx.query("SELECT 1 FROM runtime_actions WHERE runtime_id=$1 AND resource_hash=$2 AND state IN ('queued','running','submitting','uncertain') AND id<>$3",[r.id,a.resource_hash,a.id])).rowCount,'action_resource_busy');
   const job=await this.queue(tx,r,actor.id,a,'execute');await tx.query("UPDATE runtime_actions SET state='queued',confirmed_by=$2,confirmed_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",[a.id,actor.id]);await this.control.event(tx,r,actor.id,'action_confirmed',a.workflow,job.id);return this.view(r,await this.row(tx,r,id));
  });
 }
 async reconcile(actor:Actor,runtimeId:string,id:string){return transaction(this.control.db,async tx=>{const r=await this.control.runtime(tx,runtimeId,actor,'admin',true),a=await this.row(tx,r,id,actor);ensure(a.state==='uncertain','action_not_uncertain');await this.queue(tx,r,actor.id,a,'reconcile');await tx.query("UPDATE runtime_actions SET state='running',updated_at=clock_timestamp() WHERE id=$1",[a.id]);await this.control.event(tx,r,actor.id,'action_reconciliation_requested');return this.view(r,await this.row(tx,r,id));});}
 async cancel(actor:Actor,runtimeId:string,id:string){const r=await this.control.runtime(this.control.db,runtimeId,actor,'admin'),a=await this.row(this.control.db,r,id,actor);if(['previewing','queued','running','submitting'].includes(a.state))await this.control.cancel(actor,r.id,a.job_id);else await transaction(this.control.db,async tx=>{const locked=await this.control.runtime(tx,r.id,actor,'admin',true),live=await this.row(tx,locked,id,actor);ensure(live.state==='ready','action_not_cancellable');await tx.query("UPDATE runtime_actions SET state='cancelled',updated_at=clock_timestamp() WHERE id=$1",[id]);await this.control.event(tx,locked,actor.id,'action_cancelled');});}
 async inspect(job:Job){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(a.job_id===job.id&&a.config_blob===r.config_blob,'action_changed');if(a.job_phase==='execute')ensure(a.state==='queued'&&a.confirmed_at&&(await tx.query('SELECT $1::timestamptz>clock_timestamp() AS fresh',[a.preview_expires_at])).rows[0].fresh,'preview_expired');return{a,input:this.input(r,a),preview:a.preview_blob?this.control.blobs.get(r,a.preview_blob,'result'):null};});}
 async arm(job:Job){return transaction(this.control.db,async tx=>{const {r,j}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(!commerce(a.workflow)||nativeCommerce(a.workflow),'lenovo_manual_handoff_required');ensure(a.job_id===job.id&&a.job_phase==='execute'&&a.state==='queued'&&a.confirmed_at&&a.preview_hash&&a.config_blob===r.config_blob&&!a.submitted_at,'action_not_confirmed');this.executable(r,a);ensure((await tx.query('SELECT $1::timestamptz>clock_timestamp() AS fresh',[a.preview_expires_at])).rows[0].fresh,'preview_expired');
  const until=new Date(Math.min(j.lease_until.getTime(),Date.now()+20000)).toISOString();await tx.query("UPDATE runtime_actions SET state='submitting',submitted_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",[a.id]);await this.control.event(tx,r,job.actor,'action_submission_reserved',a.workflow,job.id);return{until,input:assisted(a.workflow)?assistedInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config')):commerce(a.workflow)?commerceInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config')):this.input(r,a),preview:this.control.blobs.get(r,a.preview_blob,'result')};});}
 async archive(job:Pick<Job,'id'|'runtime_id'>,response:unknown){await transaction(this.control.db,async tx=>{const r=await this.control.runtime(tx,job.runtime_id,undefined,'viewer',true),a=await this.forJob(tx,r,job as Job);if(a.response_blob)return;const blob=randomUUID();this.control.blobs.put(r,blob,'result',response);await tx.query('UPDATE runtime_actions SET response_blob=$2,updated_at=clock_timestamp() WHERE id=$1',[a.id,blob]);});}
 async archivePolicy(job:Pick<Job,'id'|'runtime_id'>,evidence:unknown){await transaction(this.control.db,async tx=>{const r=await this.control.runtime(tx,job.runtime_id,undefined,'viewer',true),a=await this.forJob(tx,r,job as Job);const work=(await tx.query('SELECT policy_blob FROM action_jobs WHERE job_id=$1 AND action_id=$2 FOR UPDATE',[job.id,a.id])).rows[0];ensure(work,'action_missing');if(work.policy_blob)return;const blob=randomUUID();this.control.blobs.put(r,blob,'result',evidence);await tx.query('UPDATE action_jobs SET policy_blob=$2 WHERE job_id=$1',[job.id,blob]);});}
 async assistedSource(tx:Tx|Control['db'],r:Runtime,w:string,input:any,actor?:Actor){
  const source=await this.row(tx,r,w===LENOVO_HANDOFF?input.searchActionId:input.handoffActionId,actor);ensure(source.workflow===(w===LENOVO_HANDOFF?LENOVO_SEARCH:LENOVO_HANDOFF)&&source.state==='succeeded'&&source.result_blob&&source.config_blob===r.config_blob,'action_source_invalid');
  const result=this.control.blobs.get(r,source.result_blob,'result') as any;ensure(result.complete===true,'action_source_invalid');
  if(w===LENOVO_HANDOFF){ensure(result.devices?.some((d:any)=>d.sku===input.sku&&d.purchasable===true),'action_source_invalid');return{searchInput:searchInput(result.input),handoff:null};}
  ensure(result.workflow===LENOVO_HANDOFF&&result.device?.sku===result.input?.sku,'action_source_invalid');return{searchInput:null,handoff:result};
 }
 async inspectAssisted(job:Job){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(assisted(a.workflow)&&a.job_id===job.id&&a.config_blob===r.config_blob&&a.job_phase==='preview','action_changed');const input=assistedInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config'));return{workflow:a.workflow,input,source:await this.assistedSource(tx,r,a.workflow,input)};});}
 async stageAssisted(job:Job,value:any){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(assisted(a.workflow)&&a.job_id===job.id&&a.config_blob===r.config_blob&&a.job_phase==='preview'&&value?.workflow===a.workflow&&value.complete===true,'action_result_invalid');const blob=randomUUID();this.control.blobs.put(r,blob,'result',value);await tx.query('UPDATE runtime_actions SET result_blob=$2 WHERE id=$1',[a.id,blob]);});}
 async commerceSource(tx:Tx|Control['db'],r:Runtime,workflow:string,input:any,actor?:Actor){
  const source=await this.row(tx,r,cartWorkflow(workflow)?input.searchActionId:input.cartActionId,actor);
  ensure(source.workflow===(cartWorkflow(workflow)?LENOVO_SEARCH:nativeCommerce(workflow)?LENOVO_NATIVE_CART:LENOVO_CART)&&source.state==='succeeded'&&source.result_blob&&source.config_blob===r.config_blob,'action_source_invalid');
  const result=this.control.blobs.get(r,source.result_blob,'result') as any;
  if(cartWorkflow(workflow)){const device=result.devices?.find((d:any)=>d.sku===input.sku);ensure(result.complete===true&&device&&device.purchasable===true,'action_source_invalid');return{device,searchInput:searchInput(result.input)};}
  ensure(result.cart?.lines?.length===1,'action_source_invalid');return{cart:result.cart};
 }
 async inspectCommerce(job:Job){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(commerce(a.workflow)&&a.job_id===job.id&&a.config_blob===r.config_blob,'action_changed');if(a.job_phase==='execute')ensure(nativeCommerce(a.workflow)&&a.state==='queued'&&a.confirmed_at&&!a.submitted_at&&(await tx.query('SELECT $1::timestamptz>clock_timestamp() AS fresh',[a.preview_expires_at])).rows[0].fresh,'action_not_confirmed');
  const input=commerceInput(a.workflow,this.control.blobs.get(r,a.input_blob,'config'));
  return{a,input,source:await this.commerceSource(tx,r,a.workflow,input),preview:a.preview_blob?this.control.blobs.get(r,a.preview_blob,'result'):null,receipt:a.response_blob?this.control.blobs.get(r,a.response_blob,'result'):null};});}
 async stageCommerce(job:Job,value:unknown){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(commerce(a.workflow)&&a.job_id===job.id&&a.config_blob===r.config_blob,'action_changed');
  const result=value as any;if(result?.outcome==='rejected'){
   ensure(a.workflow===LENOVO_NATIVE_CART&&a.job_phase==='reconcile'&&a.response_blob&&a.preview_blob,'action_result_invalid');
   const preview=this.control.blobs.get(r,a.preview_blob,'result') as any;
   ensure(rejectedCart(this.control.blobs.get(r,a.response_blob,'result'),preview.cart,result.cart,result.confirmationCart),'action_result_invalid');
  }
  const blob=randomUUID();this.control.blobs.put(r,blob,'result',value);
  if(a.job_phase==='preview')await tx.query("UPDATE runtime_actions SET preview_blob=$2,preview_hash=$3,preview_expires_at=clock_timestamp()+interval '10 minutes' WHERE id=$1",[a.id,blob,actionHash([a.workflow,a.id,a.input_hash,value])]);
  else await tx.query('UPDATE runtime_actions SET result_blob=$2 WHERE id=$1',[a.id,blob]);
 });}
 async inspectSearch(job:Job){return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(r.site==='lenovo'&&a.workflow===LENOVO_SEARCH&&a.job_id===job.id&&a.config_blob===r.config_blob&&a.job_phase==='preview','action_changed');return searchInput(this.control.blobs.get(r,a.input_blob,'config'));});}
 async stageSearch(job:Job,value:unknown){return transaction(this.control.db,async tx=>{
  const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(r.site==='lenovo'&&a.workflow===LENOVO_SEARCH&&a.job_id===job.id&&a.config_blob===r.config_blob&&a.job_phase==='preview','action_changed');
  const result=value as {workflow:string;complete:boolean;input:unknown;devices:unknown[]};ensure(result&&result.workflow===LENOVO_SEARCH&&result.complete===true&&Array.isArray(result.devices)&&actionHash(searchInput(result.input))===a.input_hash,'action_result_invalid');
  const blob=randomUUID();this.control.blobs.put(r,blob,'result',value);await tx.query('UPDATE runtime_actions SET result_blob=$2 WHERE id=$1',[a.id,blob]);
 });}
 async stage(job:Job,snapshot:ActionInventory,outcome?:'created'|'already_exists'|'present',safety?:unknown){
  return transaction(this.control.db,async tx=>{const {r}=await this.fence(tx,job),a=await this.forJob(tx,r,job);ensure(a.job_id===job.id&&a.config_blob===r.config_blob,'stale_publication');scoped(r,snapshot,this.control.config(r));const input=this.input(r,a),blob=randomUUID();
   if(a.job_phase==='preview'){const value=preview(r,snapshot,input,safety);this.control.blobs.put(r,blob,'result',value);await tx.query('UPDATE runtime_actions SET preview_blob=$2,preview_hash=$3,preview_expires_at=clock_timestamp()+interval \'10 minutes\' WHERE id=$1',[a.id,blob,actionHash([a.workflow,a.id,a.input_hash,value])]);}
   else {ensure(outcome,'action_result_missing');if(outcome!=='already_exists')created(r,snapshot,input);else ensure(matching(r,snapshot,input).length,'action_result_missing');const result={outcome,message:outcome==='already_exists'?'User already exists. Completed successfully without changing the user or sending another invitation.':outcome==='present'?`User presence, regular role and ${r.site==='autodesk'?'no product assignments':'no license'} verified after an uncertain submission. Attribution to the original request remains uncertain.`:r.site==='autodesk'?'User created and verified as a regular user with no product assignments.':'User created and verified as a regular user without a license.',users:matching(r,snapshot,input),verifiedAt:snapshot.finishedAt};this.control.blobs.put(r,blob,'result',result);await tx.query('UPDATE runtime_actions SET result_blob=$2 WHERE id=$1',[a.id,blob]);}
  });
 }
 async complete(tx:Tx,r:Runtime,job:Job){if(job.kind!=='action')return;const a=await this.forJob(tx,r,job);ensure(a.job_id===job.id,'stale_publication');if(a.workflow===LENOVO_SEARCH||assisted(a.workflow)){ensure(a.result_blob,'action_result_missing');await tx.query("UPDATE runtime_actions SET state='succeeded',updated_at=clock_timestamp() WHERE id=$1",[a.id]);await this.control.event(tx,r,job.actor,'action_completed',null,job.id);return;}ensure(a.job_phase==='preview'?a.preview_blob&&a.preview_hash:a.result_blob,'action_result_missing');const rejected=commerce(a.workflow)&&a.job_phase==='reconcile'&&(this.control.blobs.get(r,a.result_blob,'result') as any)?.outcome==='rejected';await tx.query("UPDATE runtime_actions SET state=$2,updated_at=clock_timestamp() WHERE id=$1",[a.id,a.job_phase==='preview'?'ready':rejected?'failed':'succeeded']);if(a.job_phase!=='preview')await tx.query('UPDATE incidents SET resolved_at=clock_timestamp() WHERE action_id=$1 AND resolved_at IS NULL',[a.id]);await this.control.event(tx,r,job.actor,a.job_phase==='preview'?'action_preview_ready':rejected?'action_rejection_verified':'action_completed',null,job.id);}
 async failed(tx:Tx,r:Runtime,jobId:string){const a=(await tx.query('SELECT a.*,work.state AS job_state FROM runtime_actions a JOIN action_jobs j ON j.action_id=a.id JOIN jobs work ON work.id=j.job_id WHERE j.job_id=$1 AND a.runtime_id=$2 AND a.job_id=$1',[jobId,r.id])).rows[0];if(!a)return;bound(r,a);await tx.query("UPDATE runtime_actions SET state=$2,updated_at=clock_timestamp() WHERE id=$1",[a.id,a.submitted_at?'uncertain':a.job_state==='cancelled'?'cancelled':'failed']);if(a.submitted_at)await this.control.incident(tx,r,'action_submission_uncertain',a.id);}
 async tick(tx:Tx,r:Runtime){const failed=(await tx.query("SELECT a.job_id FROM runtime_actions a JOIN jobs j ON j.id=a.job_id WHERE a.runtime_id=$1 AND a.state IN ('previewing','queued','running','submitting') AND j.state IN ('failed','cancelled')",[r.id])).rows;for(const a of failed)await this.failed(tx,r,a.job_id);await tx.query("UPDATE runtime_actions SET state='expired',updated_at=clock_timestamp() WHERE runtime_id=$1 AND state='ready' AND preview_expires_at<=clock_timestamp()",[r.id]);}
}
