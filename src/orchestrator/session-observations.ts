import {randomUUID} from 'node:crypto';
import type {Control} from './control.ts';
import type {Actor} from './types.ts';
import {authorize,ensure} from './types.ts';
import type {Tx} from './db.ts';
import {transaction} from './db.ts';

export type ObservationKind='runtime'|'connection';
const horizons=[24,72,168];
export class SessionObservations {
 readonly control:Control;
 constructor(control:Control){this.control=control;}
 private async owner(tx:Tx|Control['db'],actor:Actor,kind:ObservationKind,id:string,admin=false){
  ensure(kind==='runtime'||kind==='connection','invalid_owner_kind',400);
  const owner=kind==='runtime'?await this.control.runtime(tx,id,actor,admin?'admin':'viewer',admin):
   (await tx.query('SELECT * FROM auth_connections WHERE id=$1'+(admin?' FOR UPDATE':''),[id])).rows[0];
  ensure(owner,'not_found',404);authorize(actor,owner,admin?'admin':'viewer');return owner;
 }
 async list(actor:Actor,kind:ObservationKind,id:string){
  await this.owner(this.control.db,actor,kind,id);
  return (await this.control.db.query(`SELECT id,status,reason,first_failure_job,started_at,last_success_at,finished_at,
   successful_checks,renewal_count,max_gap_seconds,passed_hours FROM session_observations
   WHERE owner_kind=$1 AND owner_id=$2 AND tenant_id=$3 ORDER BY started_at DESC LIMIT 20`,[kind,id,actor.tenant])).rows;
 }
 async start(actor:Actor,kind:ObservationKind,id:string){
  return transaction(this.control.db,async tx=>{
   const o=await this.owner(tx,actor,kind,id,true);
   ensure(o.health==='healthy'&&o.current_session&&o.desired_state!=='disabled'&&o.last_verified_at&&Date.now()-o.last_verified_at.getTime()<900000,'fresh_verification_required');
   ensure(kind==='connection'?o.desired_state==='enabled':o.maintenance_enabled&&o.maintenance_interval_seconds<=600,'session_upkeep_required');
   ensure((await tx.query(kind==='runtime'?"SELECT 1 FROM sessions WHERE id=$1 AND state='verified' AND (expires_at IS NULL OR expires_at>clock_timestamp())":"SELECT 1 FROM auth_sessions WHERE id=$1 AND state='verified' AND refresh_expires_at>clock_timestamp()",[o.current_session])).rowCount,'session_ineligible');
   ensure(!(await tx.query("SELECT 1 FROM session_observations WHERE owner_kind=$1 AND owner_id=$2 AND status='running'",[kind,id])).rowCount,'observation_running');
   const observation=randomUUID();
   await tx.query(`INSERT INTO session_observations(id,tenant_id,owner_kind,owner_id,initial_session,current_session,last_success_at)
    VALUES($1,$2,$3,$4,$5,$5,$6)`,[observation,actor.tenant,kind,id,o.current_session,o.last_verified_at]);
   await this.emit(tx,kind,id,'session.observation_started',{observationId:observation});return {id:observation};
  });
 }
 async stop(actor:Actor,kind:ObservationKind,id:string){
  return transaction(this.control.db,async tx=>{await this.owner(tx,actor,kind,id,true);await this.end(tx,kind,id,'stopped','operator_stopped');return {ok:true};});
 }
 private async emit(tx:Tx,kind:ObservationKind,id:string,type:string,data:unknown){
  const o=(await tx.query(kind==='runtime'?'SELECT tenant_id,label,site AS source FROM runtimes WHERE id=$1':'SELECT tenant_id,label,provider AS source FROM auth_connections WHERE id=$1',[id])).rows[0];
  await tx.query('SELECT rba_emit($1,$2,$3,$4,$5,$6,$7)',[o.tenant_id,kind,id,o.label,o.source,type,data]);
 }
 async end(tx:Tx,kind:ObservationKind,id:string,status:'stopped'|'failed'|'inconclusive',reason:string,job:string|null=null){
  const safe=/^[a-z][a-z0-9_]{0,79}$/.test(reason)?reason:'operation_failed';
  const changed=(await tx.query(`UPDATE session_observations SET status=$3,reason=$4,first_failure_job=$5,finished_at=clock_timestamp()
   WHERE owner_kind=$1 AND owner_id=$2 AND status='running' RETURNING id`,[kind,id,status,safe,job])).rows;
  for(const row of changed)await this.emit(tx,kind,id,'session.observation_ended',{observationId:row.id,status,reason:safe,jobId:job});
 }
 async success(tx:Tx,kind:ObservationKind,id:string,expected:string|null,current:string,started:Date,renewed:boolean){
  const o=(await tx.query("SELECT * FROM session_observations WHERE owner_kind=$1 AND owner_id=$2 AND status='running' FOR UPDATE",[kind,id])).rows[0];if(!o)return;
  const now=(await tx.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
  if(o.current_session!==expected){await this.end(tx,kind,id,'inconclusive','session_lineage_changed');return;}
  const gap=Math.ceil((now.getTime()-o.last_success_at.getTime())/1000);
  if(gap>900){await this.end(tx,kind,id,'inconclusive','observation_gap');return;}
  const passed:number[]=[...o.passed_hours];
  for(const hours of horizons){
   const target=o.started_at.getTime()+hours*3600000;
   if(!passed.includes(hours)&&now.getTime()>target+900000){await this.end(tx,kind,id,'inconclusive','checkpoint_missed');return;}
   if(!passed.includes(hours)&&started.getTime()>=target){passed.push(hours);await this.emit(tx,kind,id,'session.observation_milestone',{observationId:o.id,hours});}
  }
  await tx.query(`UPDATE session_observations SET current_session=$2,last_success_at=$3::timestamptz,successful_checks=successful_checks+1,
   renewal_count=renewal_count+$4,max_gap_seconds=GREATEST(max_gap_seconds,$5),passed_hours=$6,
   status=CASE WHEN 168=ANY($6::integer[]) THEN 'completed' ELSE 'running' END,
   finished_at=CASE WHEN 168=ANY($6::integer[]) THEN $3::timestamptz ELSE NULL END WHERE id=$1`,[o.id,current,now,renewed?1:0,gap,passed]);
  if(passed.includes(168))await this.emit(tx,kind,id,'session.observation_ended',{observationId:o.id,status:'completed',passedHours:passed});
 }
 async tick(){
  const candidates=(await this.control.db.query("SELECT owner_kind,owner_id FROM session_observations WHERE status='running' ORDER BY owner_kind,owner_id")).rows;
  for(const candidate of candidates)await transaction(this.control.db,async tx=>{
   // Match publication's owner-first lock order. Never hold an observation row
   // while waiting for an owner or the tenant's commit-ordered event journal.
   const table=candidate.owner_kind==='runtime'?'runtimes':'auth_connections';
   if(!(await tx.query(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE SKIP LOCKED`,[candidate.owner_id])).rowCount)return;
   const o=(await tx.query("SELECT * FROM session_observations WHERE owner_kind=$1 AND owner_id=$2 AND status='running' FOR UPDATE",[candidate.owner_kind,candidate.owner_id])).rows[0];if(!o)return;
   const tableJobs=o.owner_kind==='runtime'?'jobs':'auth_jobs',column=o.owner_kind==='runtime'?'runtime_id':'connection_id';
   const failure=(await tx.query(`SELECT id,reason FROM ${tableJobs} WHERE ${column}=$1 AND state='failed' AND NOT cancel_requested AND finished_at>=$2
    ${o.owner_kind==='runtime'?"AND kind<>'action'":"AND result->'identityVerified' IS DISTINCT FROM 'true'::jsonb"} ORDER BY finished_at,id LIMIT 1`,[o.owner_id,o.started_at])).rows[0];
   if(failure){await this.end(tx,o.owner_kind,o.owner_id,['authentication_required','challenge_required','session_expired','account_mismatch'].includes(failure.reason)?'failed':'inconclusive',failure.reason??'operation_failed',failure.id);return;}
   if((await tx.query("SELECT $1::timestamptz<clock_timestamp()-interval '15 minutes' AS missed",[o.last_success_at])).rows[0].missed)await this.end(tx,o.owner_kind,o.owner_id,'inconclusive','observation_gap');
  });
 }
}
