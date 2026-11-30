import { randomUUID } from 'node:crypto';
import type { Tx } from './db.ts';
import { ensure } from './types.ts';
import type { Actor, Runtime, Job, SessionRow } from './types.ts';

export interface Trial {
  id:string; runtime_id:string; status:string; adapter_version:string; target_hours:number;
  started_at:Date; target_at:Date; hard_stop_at:Date; last_success_at:Date;
  expected_session:string; successful_checks:number; max_gap_seconds:number; gap_limit_seconds:number;
}
export function continuityDecision(t:Trial, job:Pick<Job,'kind'|'workflow_version'|'expected_current'|'session_id'> & {started_at:Date}, summary:Record<string,unknown>, now:Date) {
  const gap=(now.getTime()-t.last_success_at.getTime())/1000;
  if(now<t.last_success_at)return {status:'inconclusive',reason:'clock_regressed',gap};
  if(now>t.hard_stop_at||gap>t.gap_limit_seconds)return {status:'inconclusive',reason:'observation_gap',gap};
  if(job.kind==='verify'||job.expected_current!==t.expected_session||job.session_id!==t.expected_session)return {status:'inconclusive',reason:'session_lineage_changed',gap};
  if(job.workflow_version!==t.adapter_version)return {status:'inconclusive',reason:'adapter_changed',gap};
  if(summary.evidence!=='live_isolated'||summary.complete!==true)return {status:'inconclusive',reason:'complete_live_read_required',gap};
  // The outcome is continued access, independent of token-date changes or renewal implementation.
  return {status:job.started_at>=t.target_at?'passed':'running',reason:job.started_at>=t.target_at?'observed_without_new_session':null,gap};
}
export async function activeTrial(tx:Tx,r:Runtime):Promise<Trial|undefined>{
  // Callers already hold the runtime lock; keep runtime-first ordering everywhere.
  return (await tx.query("SELECT * FROM continuity_trials WHERE runtime_id=$1 AND status='running' FOR UPDATE",[r.id])).rows[0];
}
export async function stopTrial(tx:Tx,r:Runtime,status:'passed'|'failed'|'inconclusive'|'stopped',reason:string){
  const ended=await tx.query("UPDATE continuity_trials SET status=$2,reason=$3,finished_at=clock_timestamp() WHERE runtime_id=$1 AND status='running' RETURNING id",[r.id,status,reason]);
  if(!ended.rowCount)return;
  await tx.query("UPDATE runtimes SET desired_state=CASE WHEN desired_state='disabled' THEN 'disabled' ELSE 'paused' END,maintenance_enabled=false,next_session_check_at=NULL,next_check_at=NULL,next_renewal_at=NULL WHERE id=$1",[r.id]);
  await tx.query("UPDATE jobs SET state='cancelled',reason='continuity_test_ended',finished_at=clock_timestamp() WHERE runtime_id=$1 AND state='queued'",[r.id]);
  await tx.query("UPDATE jobs SET cancel_requested=true WHERE runtime_id=$1 AND state='running'",[r.id]);
  await tx.query("INSERT INTO events(runtime_id,actor,kind,reason) VALUES($1,'continuity-test',$2,$3)",[r.id,'continuity_'+status,reason]);
}
export async function startTrial(tx:Tx,r:Runtime,actor:Actor,hours:unknown,allowSynthetic:boolean){
  ensure(typeof hours==='number'&&[24,72,168].includes(hours),'invalid_trial_duration');
  ensure(['lenovo','threatlocker'].includes(r.site)||(r.site==='synthetic'&&allowSynthetic&&r.tier==='test'),'adapter_pending');
  ensure(r.adapter_version&&r.config_blob&&r.current_session&&r.desired_state==='paused'&&r.health==='healthy','fresh_verification_required');
  ensure(r.health_interval_seconds===300,'five_minute_cadence_required');
  ensure(!await activeTrial(tx,r),'continuity_already_running');
  ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id])).rowCount,'runtime_busy');
  const s=(await tx.query("SELECT s.* FROM sessions s JOIN runtimes r ON r.current_session=s.id WHERE r.id=$1 AND s.state='verified' AND s.verifier_version=r.adapter_version AND (s.expires_at IS NULL OR s.expires_at>clock_timestamp()) AND r.last_verified_at>clock_timestamp()-interval '15 minutes'",[r.id])).rows[0] as SessionRow|undefined;
  ensure(s,'fresh_verification_required');
  const trial=(await tx.query(`INSERT INTO continuity_trials(id,runtime_id,actor,adapter_version,target_hours,target_at,hard_stop_at,initial_session,expected_session,original_clocks,last_success_at)
    VALUES($1,$2,$3,$4,$5,clock_timestamp()+$5::integer*interval '1 hour',clock_timestamp()+$5::integer*interval '1 hour'+interval '15 minutes',$6,$6,$7,$8) RETURNING *`,[randomUUID(),r.id,actor.id,r.adapter_version,hours,s.id,s.clocks,r.last_verified_at])).rows[0];
  await tx.query("UPDATE runtimes SET desired_state='enabled',next_check_at=clock_timestamp(),next_renewal_at=NULL WHERE id=$1",[r.id]);
  await tx.query("INSERT INTO events(runtime_id,actor,kind,reason) VALUES($1,$2,'continuity_started',$3)",[r.id,actor.id,`${hours}_hours`]);
  return trial;
}
export async function trialSuccess(tx:Tx,r:Runtime,job:Job,accepted:SessionRow,summary:Record<string,unknown>){
  const t=await activeTrial(tx,r);if(!t)return;
  const row=(await tx.query('SELECT clock_timestamp() AS now,started_at FROM jobs WHERE id=$1',[job.id])).rows[0];
  const d=continuityDecision(t,{...job,started_at:row.started_at},summary,row.now);
  if(d.status==='inconclusive'){await stopTrial(tx,r,'inconclusive',d.reason!);return;}
  await tx.query('UPDATE continuity_trials SET expected_session=$2,last_success_at=$3,successful_checks=successful_checks+1,max_gap_seconds=GREATEST(max_gap_seconds,$4) WHERE id=$1',[t.id,accepted.id,row.now,d.gap]);
  if(d.status==='passed')await stopTrial(tx,r,'passed',d.reason!);
}
export async function trialTick(tx:Tx,r:Runtime):Promise<boolean>{
  const t=await activeTrial(tx,r);if(!t)return false;
  const now=(await tx.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
  let reason:string|undefined;
  if(r.desired_state!=='enabled')reason='runtime_stopped';
  else if(r.current_session!==t.expected_session)reason='session_lineage_changed';
  else if(r.health_interval_seconds!==300)reason='cadence_changed';
  else if(r.adapter_version!==t.adapter_version)reason='adapter_changed';
  else if(now<t.last_success_at)reason='clock_regressed';
  else if(now>t.hard_stop_at||(now.getTime()-t.last_success_at.getTime())/1000>t.gap_limit_seconds)reason='observation_gap';
  if(reason){await stopTrial(tx,r,'inconclusive',reason);return true;}
  return false;
}
