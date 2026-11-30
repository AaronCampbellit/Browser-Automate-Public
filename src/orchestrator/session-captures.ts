import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt, randomUUID } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { transaction } from './db.ts';
import type { Actor, Runtime } from './types.ts';
import { ControlError, ensure } from './types.ts';
import type { Control } from './control.ts';
import type { OwnerKind } from './session-manager.ts';
import { AuthConnections } from './auth-connections.ts';
import type { Connection } from './auth-connections.ts';
import type { Settings } from './config.ts';
import { LocalMcp } from '../mcp-client.ts';
import { captureScopedSession } from '../source-export.ts';
import { captureSelectedSession } from '../attended-capture.ts';
import { SESSION_CONTEXT } from '../crypto.ts';
import { validateCandidate } from '../adapters/catalog.ts';
import { stopTrial } from './continuity.ts';

interface Capture {
  id:string;runtime_id:string|null;connection_id:string|null;actor:string;expected_current:string|null;
  generation:number;owner:string;state:string;deadline_at:Date;lease_until:Date;cancel_requested:boolean;
}
export interface CaptureClaim {job:Capture;subject:Runtime|Connection}
export class SessionCaptures {
  control:Control;auth:AuthConnections;available:boolean;
  constructor(control:Control,available:boolean){this.control=control;this.auth=new AuthConnections(control);this.available=available;}
  async subject(tx:Parameters<Control['runtime']>[0],kind:OwnerKind,id:string,actor?:Actor,lock=false){
    return kind==='runtime'?this.control.runtime(tx,id,actor,'admin',lock):this.auth.connection(tx,id,actor,'admin',lock);
  }
  async event(tx:Parameters<Control['event']>[0],s:Runtime|Connection,actor:string,event:string,reason:string|null=null){
    if('site'in s)await this.control.event(tx,s,actor,event,reason);else await this.auth.event(tx,s,actor,event,reason);
  }
  async incident(tx:Parameters<Control['event']>[0],s:Runtime|Connection,reason:string){
    if('site'in s)await this.control.incident(tx,s,reason);else await this.auth.incident(tx,s,reason);
  }
  async request(actor:Actor,kind:OwnerKind,id:string){
    ensure(this.available,'capture_bridge_not_configured');
    return transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,kind,id,actor,true);
      await tx.query('SELECT pg_advisory_xact_lock(7286244)');
      ensure(!(await tx.query("SELECT 1 FROM session_captures WHERE state IN ('queued','running')")).rowCount,'capture_bridge_busy');
      ensure(s.desired_state!=='disabled','owner_disabled');
      if('site'in s){
        ensure(['lenovo','threatlocker','rocketcyber'].includes(s.site)&&s.config_blob,'adapter_pending');
        await this.control.authIdle(tx,s);
        ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[id])).rowCount,'runtime_busy');
        await stopTrial(tx,s,'inconclusive','attended_recovery');
      }else await this.auth.idle(tx,s);
      const table=kind==='runtime'?'runtimes':'auth_connections';
      await tx.query(`UPDATE ${table} SET generation=generation+1 WHERE id=$1`,[id]);
      const capture=(await tx.query(`INSERT INTO session_captures(id,runtime_id,connection_id,actor,expected_current,generation)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id,state,deadline_at`,[randomUUID(),kind==='runtime'?id:null,kind==='connection'?id:null,actor.id,s.current_session,s.generation+1])).rows[0];
      await this.event(tx,s,actor.id,'attended_capture_requested');return capture;
    });
  }
  async cancel(actor:Actor,kind:OwnerKind,id:string,captureId:string){
    await transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,kind,id,actor,true);
      ensure((await tx.query(`UPDATE session_captures SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,
        reason='cancel_requested',finished_at=CASE WHEN state='queued' THEN clock_timestamp() ELSE finished_at END
        WHERE id=$1 AND ${kind==='runtime'?'runtime_id':'connection_id'}=$2 AND state IN ('queued','running')`,[captureId,id])).rowCount,'capture_not_active');
      await this.event(tx,s,actor.id,'attended_capture_cancelled');
    });
  }
  async claim(owner:string):Promise<CaptureClaim|null>{
    const next=(await this.control.db.query("SELECT * FROM session_captures WHERE state='queued' ORDER BY queued_at LIMIT 1")).rows[0] as Capture|undefined;
    if(!next)return null;
    return transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,next.runtime_id?'runtime':'connection',(next.runtime_id??next.connection_id)!,undefined,true);
      const job=(await tx.query("SELECT *,deadline_at<=clock_timestamp() AS expired FROM session_captures WHERE id=$1 AND state='queued' FOR UPDATE",[next.id])).rows[0];
      if(!job)return null;
      if(job.expired||job.cancel_requested||s.desired_state==='disabled'||s.generation!==job.generation||s.current_session!==job.expected_current){
        await tx.query("UPDATE session_captures SET state='failed',reason='admission_changed',finished_at=clock_timestamp() WHERE id=$1",[job.id]);return null;
      }
      const claimed=(await tx.query("UPDATE session_captures SET state='running',owner=$2,started_at=clock_timestamp(),lease_until=clock_timestamp()+interval '30 seconds' WHERE id=$1 RETURNING *",[job.id,owner])).rows[0];
      return {job:claimed,subject:s};
    });
  }
  async heartbeat(job:Capture){
    await this.control.heartbeat(job.owner);
    const table=job.runtime_id?'runtimes':'auth_connections',field=job.runtime_id?'runtime_id':'connection_id';
    return !!(await this.control.db.query(`UPDATE session_captures j SET lease_until=clock_timestamp()+interval '30 seconds' FROM ${table} s
      WHERE j.id=$1 AND j.owner=$2 AND j.generation=$3 AND j.state='running' AND NOT j.cancel_requested
      AND j.lease_until>clock_timestamp() AND j.deadline_at>clock_timestamp() AND s.id=j.${field}
      AND s.generation=j.generation AND s.current_session IS NOT DISTINCT FROM j.expected_current AND s.desired_state<>'disabled'`,[job.id,job.owner,job.generation])).rowCount;
  }
  async finish(job:Capture,value:unknown){
    return transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,job.runtime_id?'runtime':'connection',(job.runtime_id??job.connection_id)!,undefined,true);
      const live=(await tx.query("SELECT 1 FROM session_captures WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running' AND NOT cancel_requested AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() FOR UPDATE",[job.id,job.owner,job.generation])).rowCount;
      ensure(live&&s.generation===job.generation&&s.current_session===job.expected_current&&s.desired_state!=='disabled','stale_capture');
      const captured=(value as {capturedAt?:string})?.capturedAt;
      ensure(captured&&Number.isFinite(Date.parse(captured))&&Math.abs(Date.now()-Date.parse(captured))<=300000,'capture_too_old');
      let verifier:{id:string};
      if('site'in s){
        const valid=validateCandidate(s,this.control.config(s),value,this.control.allowSynthetic);
        const candidate=await this.control.insertSession(tx,s,valid,'candidate',s.current_session);
        verifier=await this.control.enqueueTx(tx,s,job.actor,'verify',candidate.id,'attended-capture:'+job.id,null,'runtime',job.id);
        await this.control.event(tx,s,job.actor,'session_reconnect_requested',null,verifier.id);
      }else verifier=await this.auth.uploadTx(tx,s,job.actor,value,job.id);
      await tx.query("UPDATE session_captures SET state='succeeded',finished_at=clock_timestamp(),verifier_job_id=$2 WHERE id=$1",[job.id,verifier.id]);
      await this.event(tx,s,job.actor,'attended_capture_verifying');return verifier;
    });
  }
  async fail(job:Capture,reason:string){
    await transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,job.runtime_id?'runtime':'connection',(job.runtime_id??job.connection_id)!,undefined,true);
      const changed=(await tx.query("UPDATE session_captures SET state=CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,reason=$3,finished_at=clock_timestamp() WHERE id=$1 AND owner=$2 AND state='running' RETURNING cancel_requested",[job.id,job.owner,reason])).rows[0];
      if(changed){
        if(!changed.cancel_requested)await this.incident(tx,s,reason);
        await this.event(tx,s,job.actor,changed.cancel_requested?'attended_capture_cancelled':'attended_capture_failed',reason);
      }
    });
  }
  async tick(){
    const due=(await this.control.db.query(`SELECT * FROM session_captures WHERE state IN ('queued','running')
      AND (deadline_at<=clock_timestamp() OR state='running' AND lease_until<=clock_timestamp()) ORDER BY queued_at`)).rows as Capture[];
    for(const job of due)await transaction(this.control.db,async tx=>{
      const s=await this.subject(tx,job.runtime_id?'runtime':'connection',(job.runtime_id??job.connection_id)!,undefined,true);
      const changed=(await tx.query(`UPDATE session_captures SET state=CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
        reason=CASE WHEN cancel_requested THEN 'cancel_requested' ELSE 'capture_deadline' END,finished_at=clock_timestamp()
        WHERE id=$1 AND state IN ('queued','running') AND (deadline_at<=clock_timestamp() OR state='running' AND lease_until<=clock_timestamp())
        RETURNING cancel_requested,reason`,[job.id])).rows[0];
      if(changed){if(!changed.cancel_requested)await this.incident(tx,s,changed.reason);await this.event(tx,s,'scheduler',changed.cancel_requested?'attended_capture_cancelled':'attended_capture_failed',changed.reason);}
    });
  }
}
function decryptCapture(envelope:unknown,key:KeyObject,context:string){
  const e=envelope as Record<string,unknown>;let raw:Buffer|undefined,plain:Buffer|undefined;
  try{
    ensure(e?.schema===1&&e.algorithm==='RSA-OAEP-SHA256+A256GCM'&&e.context===context,'invalid_capture');
    const decode=(v:unknown)=>{ensure(typeof v==='string'&&v.length<=4*1024*1024&&/^[A-Za-z0-9+/]+={0,2}$/.test(v),'invalid_capture');return Buffer.from(v,'base64');};
    const encrypted=decode(e.ciphertext),iv=decode(e.iv);ensure(iv.length===12&&encrypted.length>16,'invalid_capture');
    raw=privateDecrypt({key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},decode(e.wrappedKey));ensure(raw.length===32,'invalid_capture');
    const cipher=createDecipheriv('aes-256-gcm',raw,iv);cipher.setAAD(Buffer.from(context));cipher.setAuthTag(encrypted.subarray(-16));
    plain=Buffer.concat([cipher.update(encrypted.subarray(0,-16)),cipher.final()]);ensure(plain.length<=2*1024*1024,'invalid_capture');return JSON.parse(plain.toString());
  }catch{throw new ControlError('invalid_capture');}finally{raw?.fill(0);plain?.fill(0);}
}
export async function runCapture(config:Settings,manager:SessionCaptures,claim:CaptureClaim,signal:AbortSignal){
  ensure(config.attendedCapture,'capture_bridge_not_configured');
  const source=new LocalMcp(config.attendedCapture.endpoint),cancel=()=>{void source.close();};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    ensure(!signal.aborted,'capture_cancelled');
    let tool:string;try{tool=await source.initialize();}catch{throw new ControlError(signal.aborted?'capture_cancelled':'capture_bridge_unavailable');}
    ensure(!signal.aborted,'capture_cancelled');
    const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:3072}),pub=publicKey.export({type:'spki',format:'der'}).toString('base64');
    const s=claim.subject,provider='site'in s?s.site:'kaseyaone';
    const expected='site'in s?manager.control.config(s) as Record<string,unknown>:manager.auth.config(s);
    const binding=String(provider==='lenovo'?(expected as {customerId:string}).customerId:provider==='threatlocker'?(expected as {organizationId:string}).organizationId:provider==='rocketcyber'?(expected as {accountId:string}).accountId:'');
    const context=provider==='lenovo'?SESSION_CONTEXT:'browser-automate:attended-capture:'+claim.job.id;
    const code=provider==='lenovo'?`async(page)=>{const capture=${captureScopedSession.toString()};return capture(page,${JSON.stringify(binding)},${JSON.stringify(pub)});}`:
      `async(page)=>{const capture=${captureSelectedSession.toString()};return capture(page,${JSON.stringify(provider)},${JSON.stringify(binding)},${JSON.stringify(pub)},${JSON.stringify(context)});}`;
    let result:{ok?:boolean;code?:string;envelope?:unknown};
    try{result=await source.run(tool,code) as typeof result;}catch{throw new ControlError(signal.aborted?'capture_cancelled':'capture_not_completed');}
    ensure(!signal.aborted,'capture_cancelled');
    const codes=['select_provider_tab','select_authenticated_lenovo_tab','attended_sign_in_required','authenticated_source_required','source_account_unverified','source_state_too_large','unsupported_storage'];
    ensure(result?.ok===true,result&&codes.includes(result.code??'')?result.code!:'source_capture_failed');
    return decryptCapture(result.envelope,privateKey,context);
  }finally{signal.removeEventListener('abort',cancel);await source.close();}
}
export async function workCaptureOnce(control:Control,config:Settings,owner:string,stop?:AbortSignal,runner=runCapture){
  const manager=new SessionCaptures(control,!!config.attendedCapture),claim=await manager.claim(owner);if(!claim)return false;
  const abort=new AbortController(),cancel=()=>abort.abort();stop?.addEventListener('abort',cancel,{once:true});if(stop?.aborted)cancel();let checking=false;
  const timer=setInterval(async()=>{if(checking)return;checking=true;try{if(!await manager.heartbeat(claim.job))cancel();}catch{cancel();}finally{checking=false;}},5000);
  const deadline=setTimeout(cancel,Math.max(0,claim.job.deadline_at.getTime()-Date.now()));
  try{ensure(!abort.signal.aborted,'capture_cancelled');const value=await runner(config,manager,claim,abort.signal);ensure(!abort.signal.aborted,'capture_cancelled');await manager.finish(claim.job,value);}
  catch(error){await manager.fail(claim.job,error instanceof ControlError?error.message:'source_capture_failed');}
  finally{clearInterval(timer);clearTimeout(deadline);stop?.removeEventListener('abort',cancel);}
  return true;
}
