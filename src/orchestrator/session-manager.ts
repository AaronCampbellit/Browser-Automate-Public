import {SessionObservations} from './session-observations.ts';
import { randomUUID } from 'node:crypto';
import type { Actor } from './types.ts';
import { ensure } from './types.ts';
import { transaction } from './db.ts';
import type { Control } from './control.ts';
import { AuthConnections } from './auth-connections.ts';
import { activeTrial } from './continuity.ts';
import { collectionInterval as validateCollectionInterval } from './collections.ts';

export type OwnerKind = 'runtime' | 'connection';
export class SessionManager {
  control: Control; auth: AuthConnections; captureAvailable: boolean;
  constructor(control:Control,captureAvailable=false){this.control=control;this.auth=new AuthConnections(control);this.captureAvailable=captureAvailable;}
  async overview(actor:Actor){
    const [products,connections]=await Promise.all([this.control.overview(actor),this.auth.list(actor)]);
    const links=(await this.control.db.query(`SELECT l.runtime_id,c.id,c.label,c.health,c.desired_state,
      ((SELECT count(*)::int FROM auth_jobs j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))+
      (SELECT count(*)::int FROM session_captures j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))) AS active_jobs
      FROM auth_links l JOIN auth_connections c ON c.id=l.connection_id WHERE c.tenant_id=$1`,[actor.tenant])).rows;
    const incidents=(await this.control.db.query(`SELECT 'runtime' AS kind,runtime_id AS id,count(*)::int AS count FROM incidents
      WHERE runtime_id=ANY($1::uuid[]) AND resolved_at IS NULL GROUP BY runtime_id
      UNION ALL SELECT 'connection',connection_id,count(*)::int FROM auth_incidents
      WHERE connection_id=ANY($2::uuid[]) AND resolved_at IS NULL GROUP BY connection_id`,[products.runtimes.map(r=>r.id),connections.map(c=>c.id)])).rows;
    const owners=[...products.runtimes.map(r=>({kind:'runtime',...r,capture_supported:['lenovo','threatlocker','rocketcyber'].includes(r.site),maintenance_state:r.maintenance_enabled?'enabled':'paused',
      maintenance_interval_seconds:r.maintenance_interval_seconds,next_session_check_at:r.next_session_check_at,
      recovery:links.find(l=>l.runtime_id===r.id)??null})),
      ...connections.map(c=>({kind:'connection',...c,capture_supported:true,site:c.provider,effective_health:c.effective_health,
        maintenance_state:c.desired_state,maintenance_interval_seconds:c.health_interval_seconds,
        next_session_check_at:c.next_check_at,renewal_capability:'native_refresh',recovery:null}))];
    return {serverTime:products.serverTime,worker:products.worker,role:actor.role,owners:owners.map(o=>({...o,open_incidents:incidents.find(i=>i.kind===o.kind&&i.id===o.id)?.count??0})),
      captureAvailable:this.captureAvailable,retention:'retain_all',notifications:'portal_incidents'};
  }
  async detail(actor:Actor,kind:OwnerKind,id:string){
    const data=kind==='runtime'?await this.control.detail(actor,id):await this.auth.detail(actor,id);
    const captures=(await this.control.db.query(`SELECT id,state,reason,queued_at,started_at,finished_at,deadline_at,cancel_requested,verifier_job_id
      FROM session_captures WHERE ${kind==='runtime'?'runtime_id':'connection_id'}=$1 ORDER BY queued_at DESC LIMIT 100`,[id])).rows;
    return {...data,captures,observations:await new SessionObservations(this.control).list(actor,kind,id)};
  }
  async policy(actor:Actor,kind:OwnerKind,id:string,enabled:unknown,interval:unknown,collectionInterval?:unknown){
    ensure(typeof enabled==='boolean'&&Number.isInteger(interval)&&Number(interval)>=300&&Number(interval)<=3600,'invalid_policy',400);
    return transaction(this.control.db,async tx=>{
      if(kind==='runtime'){
        const r=await this.control.runtime(tx,id,actor,'admin',true);
        ensure(!await activeTrial(tx,r),'continuity_still_running');
        if(collectionInterval!==undefined)validateCollectionInterval(collectionInterval);
        if(enabled){
          ensure(r.desired_state!=='disabled'&&r.adapter_version&&r.current_session&&r.health==='healthy','fresh_verification_required');
          ensure((await tx.query("SELECT 1 FROM sessions WHERE id=$1 AND state='verified' AND (expires_at IS NULL OR expires_at>clock_timestamp()) AND $2::timestamptz>clock_timestamp()-interval '15 minutes'",[r.current_session,r.last_verified_at])).rowCount,'fresh_verification_required');
        }
        await tx.query(`UPDATE runtimes SET maintenance_enabled=$2,maintenance_interval_seconds=$3,
          next_session_check_at=CASE WHEN $2 THEN clock_timestamp()+$3::integer*interval '1 second' END,
          health_interval_seconds=COALESCE($4,health_interval_seconds),
          next_check_at=CASE WHEN desired_state='enabled' THEN clock_timestamp()+COALESCE($4,health_interval_seconds)*interval '1 second' END,
          next_renewal_at=CASE WHEN desired_state='enabled' OR $2 THEN next_renewal_at END WHERE id=$1`,[id,enabled,interval,collectionInterval??null]);
        if(!enabled)await tx.query("UPDATE jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='maintenance_paused',finished_at=CASE WHEN state='queued' THEN clock_timestamp() ELSE finished_at END WHERE runtime_id=$1 AND purpose='session' AND state IN ('queued','running')",[id]);
        await this.control.event(tx,r,actor.id,'session_policy_changed',`${enabled?'enabled':'paused'}_${interval}s`);
      }else{
        ensure(collectionInterval===undefined&&Number(interval)<=600,'invalid_policy',400);
        const c=await this.auth.connection(tx,id,actor,'admin',true);
        if(enabled)ensure(c.desired_state!=='disabled'&&c.current_session&&c.health==='healthy'&&c.last_verified_at&&Date.now()-c.last_verified_at.getTime()<900000&&
          (await tx.query("SELECT 1 FROM auth_sessions WHERE id=$1 AND state='verified' AND refresh_expires_at>clock_timestamp()",[c.current_session])).rowCount,'fresh_verification_required');
        await tx.query("UPDATE auth_connections SET desired_state=CASE WHEN $2 THEN 'enabled' WHEN desired_state='disabled' THEN 'disabled' ELSE 'paused' END,health_interval_seconds=$3,next_check_at=CASE WHEN $2 THEN clock_timestamp()+$3::integer*interval '1 second' END WHERE id=$1",[id,enabled,interval]);
        if(!enabled)await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='maintenance_paused' WHERE connection_id=$1 AND state IN ('queued','running')",[id]);
        await this.auth.event(tx,c,actor.id,'session_policy_changed',`${enabled?'enabled':'paused'}_${interval}s`);
      }
      return {ok:true};
    });
  }
  async check(actor:Actor,kind:OwnerKind,id:string){
    if(kind==='connection')return this.auth.check(actor,id);
    return transaction(this.control.db,async tx=>{
      const r=await this.control.runtime(tx,id,actor,'operator',true);
      // An explicit one-off check does not turn on either schedule.
      const j=await this.control.enqueueTx(tx,r,actor.id,'health',null,randomUUID(),null,'check');
      return {id:j.id,state:j.state};
    });
  }
  async cancel(actor:Actor,kind:OwnerKind,id:string,jobId:string){
    if(kind==='runtime')return this.control.cancel(actor,id,jobId);
    await transaction(this.control.db,async tx=>{
      const c=await this.auth.connection(tx,id,actor,'operator',true);
      ensure((await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,finished_at=CASE WHEN state='queued' THEN clock_timestamp() ELSE finished_at END,reason='cancel_requested' WHERE connection_id=$1 AND id=$2 AND state IN ('queued','running')",[id,jobId])).rowCount,'job_not_active');
      await this.auth.event(tx,c,actor.id,'job_cancel_requested');
    });
  }
  async acknowledge(actor:Actor,kind:OwnerKind,id:string,incidentId:string){
    if(kind==='runtime')return this.control.acknowledge(actor,id,incidentId);
    await transaction(this.control.db,async tx=>{
      const c=await this.auth.connection(tx,id,actor,'operator',true);
      ensure((await tx.query('UPDATE auth_incidents SET acknowledged_at=clock_timestamp(),acknowledged_by=$3 WHERE connection_id=$1 AND id=$2',[id,incidentId,actor.id])).rowCount,'not_found',404);
      await this.auth.event(tx,c,actor.id,'incident_acknowledged');
    });
  }
}
