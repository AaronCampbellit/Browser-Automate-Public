import { createHash, randomUUID } from 'node:crypto';
import type { Control } from './control.ts';
import type { Tx } from './db.ts';
import { transaction } from './db.ts';
import { ensure, uuid } from './types.ts';
import type { Actor, Runtime, Job } from './types.ts';
import { lenovoOrders } from '../adapters/lenovo-orders.ts';
import { parseConfig } from '../config.ts';
import { tlInventory, tlConfig } from '../adapters/threatlocker-contract.ts';
import { rcInventory, rcConfig } from '../adapters/rocketcyber-contract.ts';
import { edrInventory, edrConfig } from '../adapters/infocyte-contract.ts';
import { adInventory, adConfig } from '../adapters/autodesk-contract.ts';
import { bbInventory, bbConfig } from '../adapters/bluebeam-contract.ts';

// Inventory arrays represent sets of records. Sorting a copy removes provider page/order
// jitter without discarding provider timestamps, IDs, exact quantities or unknowns.
export function canonical(value: unknown): string {
 if(Array.isArray(value))return '['+value.map(canonical).sort().join(',')+']';
 if(value!==null&&typeof value==='object')return '{'+Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>JSON.stringify(k)+':'+canonical(v)).join(',')+'}';
 return JSON.stringify(value);
}
export function collectionHash(data: Record<string,unknown>): string {
 const {startedAt,finishedAt,runId,...facts}=data;
 return createHash('sha256').update(canonical(facts)).digest('hex');
}
export function collectionInterval(value: unknown): number {
 ensure(Number.isInteger(value)&&Number(value)>=300&&Number(value)<=86400,'invalid_collection_interval',400);
 return Number(value);
}
export function collectionRetention(value: unknown): number {
 ensure(Number.isInteger(value)&&Number(value)>=1&&Number(value)<=10000,'invalid_collection_retention',400);
 return Number(value);
}
export class Collections {
 private control:Control;
 constructor(control:Control){this.control=control;}
 project(r:Runtime,result:unknown):Record<string,unknown>{
  const c=this.control.config(r);
  if(r.site==='lenovo')return lenovoOrders(result,parseConfig(c));
  if(r.site==='threatlocker')return tlInventory(result,tlConfig(c));
  if(r.site==='rocketcyber')return rcInventory(result,rcConfig(c));
  if(r.site==='infocyte')return edrInventory(result,edrConfig(c));
  if(r.site==='autodesk')return {...adInventory(result,adConfig(c))};
  if(r.site==='bluebeam')return {...bbInventory(result,bbConfig(c))};
  ensure(this.control.allowSynthetic&&r.site==='synthetic','adapter_pending');
  const v=result as Record<string,unknown>;
  return {schemaVersion:'synthetic.v1',complete:true,records:Number.isSafeInteger(v.records)?v.records:0};
 }
 async archive(tx:Tx,r:Runtime,job:Job|null,result:unknown,sourceBlob:string){
  const exists=(await tx.query('SELECT id FROM collections WHERE runtime_id=$1 AND source_blob=$2',[r.id,sourceBlob])).rows[0];
  if(exists)return exists.id as string;
  const data=this.project(r,result), hash=collectionHash(data);
  const previous=(await tx.query('SELECT content_hash,sequence,blob_id FROM collections WHERE runtime_id=$1 ORDER BY sequence DESC LIMIT 1',[r.id])).rows[0];
  const id=randomUUID(),blob=randomUUID(),sequence=BigInt(previous?.sequence??0)+1n;
  const counts:Record<string,number>={};
  for(const [key,v] of Object.entries(data))if(Array.isArray(v))counts[key]=v.length;
  if(r.site==='synthetic')counts.records=Number(data.records);
  const now=new Date().toISOString(),startedAt=typeof data.startedAt==='string'?data.startedAt:now,finishedAt=typeof data.finishedAt==='string'?data.finishedAt:now;
  // Compare with the same algorithm across upgrades without rewriting immutable exports.
  const previousData=previous ? (this.control.blobs.get(r,previous.blob_id,'result') as {data:Record<string,unknown>}).data : null;
  const schema=String(data.schemaVersion??`${r.site}_inventory.v${data.schema??1}`),changed=!previousData||collectionHash(previousData)!==hash;
  const document={schemaVersion:'rba.collection.v1',collectionId:id,collectionSequence:String(sequence),
   runtime:{id:r.id,label:r.label,source:r.site,accountRef:r.account_ref},jobId:job?.id??null,
   dataSchemaVersion:schema,startedAt,finishedAt,complete:true,changed,contentHash:hash,recordCounts:counts,data};
  this.control.blobs.put(r,blob,'result',document);
  await tx.query(`INSERT INTO collections(id,runtime_id,job_id,blob_id,source_blob,sequence,schema_version,content_hash,changed,started_at,finished_at,counts)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[id,r.id,job?.id??null,blob,sourceBlob,String(sequence),schema,hash,changed,startedAt,finishedAt,counts]);
  await this.prune(tx,r);
  return id;
 }
 // Callers hold the runtime lock, including publication and policy changes.
 async prune(tx:Tx,r:Runtime){
  const removed=(await tx.query(`DELETE FROM collections WHERE id IN
   (SELECT id FROM collections WHERE runtime_id=$1 ORDER BY sequence DESC OFFSET $2)
   RETURNING blob_id,source_blob`,[r.id,r.collection_retention_limit])).rows;
  const blobs=[...new Set(removed.flatMap(row=>[row.blob_id,row.source_blob]))];
  if(blobs.length)await tx.query(`INSERT INTO collection_blob_deletions(runtime_id,blob_id)
   SELECT $1,unnest($2::uuid[]) ON CONFLICT(blob_id) DO NOTHING`,[r.id,blobs]);
  return removed.length;
 }
 async retention(actor:Actor,runtimeId:string,value:unknown){
  const limit=collectionRetention(value);
  return transaction(this.control.db,async tx=>{
   const r=await this.control.runtime(tx,runtimeId,actor,'admin',true);
   await tx.query('UPDATE runtimes SET collection_retention_limit=$2 WHERE id=$1',[r.id,limit]);
   const removed=await this.prune(tx,{...r,collection_retention_limit:limit});
   await this.control.event(tx,r,actor.id,'collection_retention_changed',String(limit));
   return {limit,removed};
  });
 }
 async maintain(){
  // Reconcile pre-existing excess history as well as durable deletion retries.
  const owners=(await this.control.db.query(`SELECT id FROM runtimes r WHERE
   EXISTS(SELECT 1 FROM collection_blob_deletions d WHERE d.runtime_id=r.id) OR
   EXISTS(SELECT 1 FROM collections c WHERE c.runtime_id=r.id ORDER BY sequence DESC OFFSET r.collection_retention_limit LIMIT 1)
   ORDER BY id LIMIT 20`)).rows;
  for(const {id} of owners){
   await transaction(this.control.db,async tx=>{
    const r=(await tx.query('SELECT * FROM runtimes WHERE id=$1 FOR UPDATE SKIP LOCKED',[id])).rows[0] as Runtime|undefined;
    if(r)await this.prune(tx,r);
   });
   // This transaction can only see deletion requests whose prune committed.
   await transaction(this.control.db,async tx=>{
   const r=(await tx.query('SELECT * FROM runtimes WHERE id=$1 FOR UPDATE SKIP LOCKED',[id])).rows[0] as Runtime|undefined;
   if(!r)return;
   const rows=(await tx.query(`SELECT d.blob_id FROM collection_blob_deletions d WHERE d.runtime_id=$1
    AND NOT EXISTS(SELECT 1 FROM runtimes WHERE result_blob=d.blob_id)
    AND NOT EXISTS(SELECT 1 FROM collections WHERE blob_id=d.blob_id OR source_blob=d.blob_id)
    AND NOT EXISTS(SELECT 1 FROM runtime_actions WHERE result_blob=d.blob_id OR response_blob=d.blob_id)
    ORDER BY queued_at,blob_id LIMIT 200 FOR UPDATE OF d`,[r.id])).rows;
   for(const row of rows){
    try{this.control.blobs.removeResult(r,row.blob_id);}
    catch{console.error('collection_retention_cleanup_failed');continue;}
    await tx.query('DELETE FROM collection_blob_deletions WHERE blob_id=$1',[row.blob_id]);
   }
   });
  }
 }
 async backfill(){
  const ids=(await this.control.db.query('SELECT id FROM runtimes WHERE result_blob IS NOT NULL AND NOT EXISTS(SELECT 1 FROM collections c WHERE c.runtime_id=runtimes.id AND c.source_blob=runtimes.result_blob) ORDER BY id')).rows;
  for(const {id} of ids)await transaction(this.control.db,async tx=>{
   const r=await this.control.runtime(tx,id,undefined,'viewer',true);
   if(r.result_blob)await this.archive(tx,r,null,this.control.blobs.get(r,r.result_blob,'result'),r.result_blob);
  });
 }
 async list(actor:Actor,runtimeId:string,before?:string){
  const r=await this.control.runtime(this.control.db,runtimeId,actor);
  ensure(before===undefined||/^[1-9][0-9]{0,18}$/.test(before)&&BigInt(before)<=9223372036854775807n,'invalid_cursor',400);
  const rows=(await this.control.db.query(`SELECT id,job_id AS "jobId",sequence::text,schema_version AS "dataSchemaVersion",content_hash AS "contentHash",changed,
   started_at AS "startedAt",finished_at AS "finishedAt",counts AS "recordCounts" FROM collections
   WHERE runtime_id=$1 AND ($2::bigint IS NULL OR collections.sequence<$2) ORDER BY collections.sequence DESC LIMIT 51`,[runtimeId,before??null])).rows;
  const count=(await this.control.db.query('SELECT count(*)::int AS n FROM collections WHERE runtime_id=$1',[r.id])).rows[0].n;
  return {collections:rows.slice(0,50),nextCursor:rows.length>50?rows[49].sequence:null,retentionLimit:r.collection_retention_limit,retainedCount:count};
 }
 async get(actor:Actor,runtimeId:string,id:string){
  return transaction(this.control.db,async tx=>{
  const r=await this.control.runtime(tx,runtimeId,actor,'viewer','share');
  ensure(id==='latest'||uuid(id),'not_found',404);
  const row=(await tx.query(`SELECT blob_id FROM collections WHERE runtime_id=$1 ${id==='latest'?'ORDER BY sequence DESC LIMIT 1':'AND id=$2'}`,id==='latest'?[r.id]:[r.id,id])).rows[0];
  ensure(row,'collection_not_found',404);
  return this.control.blobs.get(r,row.blob_id,'result');
  });
 }
 async schedule(actor:Actor,runtimeId:string,interval:unknown){
  const seconds=collectionInterval(interval);
  return transaction(this.control.db,async tx=>{
   const r=await this.control.runtime(tx,runtimeId,actor,'admin',true);
   ensure(!(await tx.query("SELECT 1 FROM continuity_trials WHERE runtime_id=$1 AND status='running'",[r.id])).rowCount,'continuity_still_running');
   const row=(await tx.query(`UPDATE runtimes SET health_interval_seconds=$2,
    next_check_at=CASE WHEN desired_state='enabled' THEN clock_timestamp()+$2::integer*interval '1 second' END
    WHERE id=$1 RETURNING health_interval_seconds AS "intervalSeconds",next_check_at AS "nextRunAt",desired_state AS state`,[r.id,seconds])).rows[0];
   await this.control.event(tx,r,actor.id,'collection_schedule_changed',`${seconds}s`);return row;
  });
 }
}
