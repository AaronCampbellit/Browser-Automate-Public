import {SessionObservations} from './session-observations.ts';
import { randomUUID } from 'node:crypto';
import type { DB, Tx } from './db.ts';
import { transaction } from './db.ts';
import { ensure, authorize } from './types.ts';
import type { Actor, Runtime, Job, SessionRow, Kind } from './types.ts';
import { Blobs } from '../session-store/blobs.ts';
import { catalog, validateCandidate } from '../adapters/catalog.ts';
import type { ValidatedSession } from '../adapters/catalog.ts';
import { startTrial, stopTrial, trialSuccess, trialTick } from './continuity.ts';
import { failureDiagnostics } from '../diagnostics.ts';
import { tlConfig, tlInventory } from '../adapters/threatlocker-contract.ts';
import { rcConfig, rcInventory } from '../adapters/rocketcyber-contract.ts';
import { edrConfig,edrInventory,edrSession } from '../adapters/infocyte-contract.ts';
import { adConfig, adInventory, adSession, adToken } from '../adapters/autodesk-contract.ts';
import { bbConfig,bbSession,bbInventory,bbToken } from '../adapters/bluebeam-contract.ts';
import { BluebeamTokens } from './bluebeam-tokens.ts';
import { Actions } from './actions.ts';
import { AutodeskTokens } from './autodesk-tokens.ts';
import { lenovoOrders } from '../adapters/lenovo-orders.ts';
import { parseConfig } from '../config.ts';
import { Collections, collectionInterval, collectionRetention } from './collections.ts';

export class Control {
  db: DB; blobs: Blobs; allowSynthetic: boolean;
  constructor(db: DB, blobs: Blobs, allowSynthetic = false) { this.db = db; this.blobs = blobs; this.allowSynthetic = allowSynthetic; }
  async runtime(tx: Tx | DB, id: string, actor?: Actor, role: 'viewer' | 'operator' | 'admin' = 'viewer', lock: boolean|'share' = false): Promise<Runtime> {
    const r = (await tx.query('SELECT * FROM runtimes WHERE id=$1' + (lock==='share' ? ' FOR SHARE' : lock ? ' FOR UPDATE' : ''), [id])).rows[0] as Runtime;
    ensure(r, 'not_found', 404); if (actor) authorize(actor, r, role); return r;
  }
  async event(tx: Tx, r: Runtime, actor: string, kind: string, reason: string | null = null, job: string | null = null) {
    await tx.query('INSERT INTO events(runtime_id,actor,kind,reason,job_id) VALUES($1,$2,$3,$4,$5)', [r.id,actor,kind,reason,job]);
    if(['session_imported','attended_capture_verifying','session_revoked'].includes(kind)||(kind==='desired_state_changed'&&reason!=='enabled')||(kind==='session_policy_changed'&&reason?.startsWith('paused')))await new SessionObservations(this).end(tx,'runtime',r.id,'stopped',kind==='session_imported'?'new_session_imported':kind);
  }
  async create(input: { tenant: string; accountRef: string; site: Runtime['site']; label: string; tier: Runtime['tier']; config?: unknown; collectionIntervalSeconds?: number; collectionRetentionLimit?: number; actorId?:string }) {
    const interval=collectionInterval(input.collectionIntervalSeconds??300);
    const retention=collectionRetention(input.collectionRetentionLimit??100);
    ensure(input.site !== 'synthetic' || (this.allowSynthetic && input.tier === 'test'), 'synthetic_disabled');
    ensure(/^[a-zA-Z0-9_-]{1,80}$/.test(input.accountRef) && /^[a-zA-Z0-9_-]{1,80}$/.test(input.tenant) && input.label.length <= 80, 'invalid_runtime');
    return transaction(this.db, async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(7286242)');
      const existing = (await tx.query('SELECT id FROM runtimes WHERE tenant_id=$1 AND site=$2 AND account_ref=$3', [input.tenant,input.site,input.accountRef])).rows[0];
      if (existing) return this.runtime(tx, existing.id);
      const id = randomUUID(), configId = input.config ? randomUUID() : null;
      const r = (await tx.query(`INSERT INTO runtimes(id,tenant_id,account_ref,site,label,tier,adapter_version,renewal_capability,config_blob,health_interval_seconds,collection_retention_limit)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`, [id,input.tenant,input.accountRef,input.site,input.label,input.tier,catalog[input.site].version,input.site === 'lenovo' ? 'unverified' : 'unknown',configId,interval,retention])).rows[0] as Runtime;
      if (configId) this.blobs.put(r,configId,'config',input.config);
      await this.event(tx,r,input.actorId??'local-admin','runtime_created'); return r;
    });
  }
  config(r: Runtime) { ensure(r.config_blob, 'account_configuration_required'); return this.blobs.get(r,r.config_blob,'config'); }
  async createFromApi(actor:Actor,input:Record<string,unknown>){
    ensure(actor.role==='admin'&&actor.runtimes==='*','forbidden',403);
    ensure(typeof input.site==='string'&&Object.hasOwn(catalog,input.site),'invalid_site',400);
    ensure(typeof input.accountRef==='string'&&typeof input.label==='string'&&['main','test'].includes(String(input.tier??'main')),'invalid_runtime',400);
    const site=input.site as Runtime['site'];let config:unknown;
    if(input.config!==undefined)config=site==='lenovo'?parseConfig(input.config):site==='threatlocker'?tlConfig(input.config):site==='rocketcyber'?rcConfig(input.config):site==='infocyte'?edrConfig(input.config):site==='autodesk'?adConfig(input.config):site==='bluebeam'?bbConfig(input.config):input.config;
    const r=await this.create({tenant:actor.tenant,accountRef:input.accountRef,label:input.label,site,tier:(input.tier??'main') as Runtime['tier'],config,collectionIntervalSeconds:collectionInterval(input.collectionIntervalSeconds??300),collectionRetentionLimit:collectionRetention(input.collectionRetentionLimit??100),actorId:actor.id});
    return {id:r.id,state:r.desired_state,collectionIntervalSeconds:r.health_interval_seconds,collectionRetentionLimit:r.collection_retention_limit};
  }
  async configure(actor:Actor,runtimeId:string,value:unknown){
    return transaction(this.db,async tx=>{
      const r=await this.runtime(tx,runtimeId,actor,'admin',true);
      ensure(['threatlocker','rocketcyber','infocyte','autodesk','bluebeam'].includes(r.site),'configuration_not_supported');
      ensure(!r.config_blob&&!r.current_session&&r.desired_state==='paused','account_already_configured');
      ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id])).rowCount,'runtime_busy');
      const config=r.site==='bluebeam'?bbConfig(value):r.site==='autodesk'?adConfig(value):r.site==='infocyte'?edrConfig(value):r.site==='rocketcyber'?rcConfig(value):tlConfig(value),id=randomUUID();this.blobs.put(r,id,'config',config);
      await tx.query('UPDATE runtimes SET config_blob=$2,adapter_version=$3,renewal_capability=$4 WHERE id=$1',[r.id,id,catalog[r.site].version,r.site==='rocketcyber'?'unverified':'unsupported']);
      await this.event(tx,r,actor.id,'account_configured');
    });
  }
  async inventory(actor:Actor,runtimeId:string){
    return transaction(this.db,async tx=>{
    const r=await this.runtime(tx,runtimeId,actor,'viewer','share');ensure(['threatlocker','rocketcyber','infocyte','autodesk','bluebeam'].includes(r.site),'inventory_not_supported');
    if(!r.result_blob)return {snapshot:null};
    const saved=this.blobs.get(r,r.result_blob,'result');
    return {snapshot:r.site==='bluebeam'?bbInventory(saved,bbConfig(this.config(r))):r.site==='autodesk'?adInventory(saved,adConfig(this.config(r))):r.site==='infocyte'?edrInventory(saved,edrConfig(this.config(r))):r.site==='rocketcyber'?rcInventory(saved,rcConfig(this.config(r))):tlInventory(saved,tlConfig(this.config(r)))};
    });
  }
  async orders(actor:Actor,runtimeId:string){
    return transaction(this.db,async tx=>{
    const r=await this.runtime(tx,runtimeId,actor,'viewer','share');ensure(r.site==='lenovo','orders_not_supported');
    if(!r.result_blob)return {snapshot:null};
    return {snapshot:lenovoOrders(this.blobs.get(r,r.result_blob,'result'),parseConfig(this.config(r)))};
    });
  }
  async insertSession(tx: Tx, r: Runtime, value: ValidatedSession, state: string, parent: string | null): Promise<SessionRow> {
    if(r.site==='bluebeam')await new BluebeamTokens(this).eligible(tx,r,bbSession(value.value,bbConfig(this.config(r))));
    if(r.site==='autodesk')await new AutodeskTokens(this).eligible(tx,r,adSession(value.value,adConfig(this.config(r))));
    const id = randomUUID(); this.blobs.put(r,id,'session',value.value);
    const s = (await tx.query(`INSERT INTO sessions(id,runtime_id,version,parent_id,blob_id,key_id,state,clocks,expires_at)
      VALUES($1,$2,$3,$4,$1,$5,$6,$7,$8) RETURNING *`, [id,r.id,r.next_version,parent,this.blobs.keyId,state,value.clocks,value.expiresAt])).rows[0] as SessionRow;
    await tx.query('UPDATE runtimes SET next_version=next_version+1 WHERE id=$1', [r.id]); return s;
  }
  async startContinuity(actor:Actor,runtimeId:string,hours:unknown){
    return transaction(this.db,async tx=>{const r=await this.runtime(tx,runtimeId,actor,'admin',true);await this.authIdle(tx,r);return startTrial(tx,r,actor,hours,this.allowSynthetic);});
  }
  async import(actor: Actor, runtimeId: string, value: unknown) {
    return transaction(this.db, async tx => {
      const r = await this.runtime(tx,runtimeId,actor,'admin',true);
      await this.authIdle(tx,r);
      const valid = validateCandidate(r,this.config(r),value,this.allowSynthetic);
      await stopTrial(tx,r,'inconclusive','new_session_imported');
      const s = await this.insertSession(tx,r,valid,'candidate',r.current_session);
      await this.event(tx,r,actor.id,'session_imported'); return { id: s.id, version: s.version, state: s.state, expiresAt: s.expires_at };
    });
  }
  async authIdle(tx: Tx, r: Runtime, authJobId: string | null = null, captureId: string | null = null) {
    ensure(!(await tx.query("SELECT 1 FROM auth_jobs WHERE runtime_id=$1 AND state IN ('queued','running') AND ($2::uuid IS NULL OR id<>$2)", [r.id,authJobId])).rowCount,'runtime_busy');
    ensure(!(await tx.query("SELECT 1 FROM session_captures WHERE runtime_id=$1 AND state IN ('queued','running') AND ($2::uuid IS NULL OR id<>$2)",[r.id,captureId])).rowCount,'runtime_busy');
  }
  async enqueueTx(tx: Tx, r: Runtime, actor: string, kind: Kind, candidate: string | null, key: string, authJobId: string | null = null, purpose: Job['purpose'] = 'runtime', captureId: string | null = null): Promise<Job> {
    const previous = (await tx.query('SELECT * FROM jobs WHERE runtime_id=$1 AND idempotency_key=$2', [r.id,key])).rows[0] as Job | undefined;
    if (previous) { ensure(previous.kind === kind && previous.purpose===purpose && (!candidate || previous.session_id === candidate), 'idempotency_conflict'); return previous; }
    await this.authIdle(tx,r,authJobId,captureId);
    ensure(r.adapter_version && r.config_blob, 'adapter_pending');
    ensure(r.desired_state !== 'disabled', 'runtime_disabled');
    ensure(purpose==='runtime'||['health','renew'].includes(kind)||kind==='action'&&purpose==='check','invalid_job',400);
    ensure(kind === 'verify' || r.desired_state === 'enabled' || purpose==='check' || (purpose==='session'&&r.maintenance_enabled), 'runtime_paused');
    ensure(kind !== 'renew' || ['validated','native_refresh'].includes(r.renewal_capability), 'renewal_unvalidated');
    ensure(kind === 'verify' || r.health !== 'needs_login', 'authentication_required');
    const sid = kind === 'verify' ? candidate : r.current_session;
    ensure(sid, 'session_required');
    const s = (await tx.query('SELECT *, expires_at <= clock_timestamp() AS expired FROM sessions WHERE id=$1 AND runtime_id=$2', [sid,r.id])).rows[0];
    ensure(s && (kind === 'verify' ? s.state === 'candidate' : s.state === 'verified'), 'session_ineligible');
    ensure(!s.expired, 'session_expired');
    ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')", [r.id])).rowCount, 'runtime_busy');
    const j = (await tx.query(`INSERT INTO jobs(id,runtime_id,actor,kind,workflow_version,session_id,expected_current,idempotency_key,deadline_at,purpose)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,clock_timestamp()+interval '15 minutes',$9) RETURNING *`, [randomUUID(),r.id,actor,kind,r.adapter_version,sid,r.current_session,key,purpose])).rows[0] as Job;
    await this.event(tx,r,actor,'job_queued',kind,j.id); return j;
  }
  async enqueue(actor: Actor, runtimeId: string, kind: Kind, candidate: string | null, key: string) {
    ensure(['verify','collect','health','renew'].includes(kind) && /^[a-zA-Z0-9:_-]{8,120}$/.test(key), 'invalid_job', 400);
    return transaction(this.db, async tx => this.enqueueTx(tx,await this.runtime(tx,runtimeId,actor,'operator',true),actor.id,kind,candidate,key));
  }
  async setState(actor: Actor, runtimeId: string, state: Runtime['desired_state']) {
    ensure(['enabled','paused','disabled'].includes(state), 'invalid_state', 400);
    await transaction(this.db, async tx => {
      const r = await this.runtime(tx,runtimeId,actor,'admin',true);
      if (state === 'enabled') {
        ensure(r.adapter_version && r.current_session, 'verified_session_required');
        const s = (await tx.query("SELECT *, expires_at <= clock_timestamp() AS expired FROM sessions WHERE id=$1 AND state='verified'", [r.current_session])).rows[0];
        ensure(s && !s.expired && r.health !== 'needs_login', 'verified_session_required');
        ensure(r.last_verified_at && Date.now()-r.last_verified_at.getTime() < 15*60000, 'fresh_verification_required');
      }
      await tx.query(`UPDATE runtimes SET desired_state=$2,next_check_at=CASE WHEN $2='enabled' THEN clock_timestamp()+health_interval_seconds*interval '1 second' ELSE NULL END,
        maintenance_enabled=CASE WHEN $2='disabled' THEN false ELSE maintenance_enabled END,
        next_session_check_at=CASE WHEN $2='disabled' THEN NULL ELSE next_session_check_at END,
        next_renewal_at=CASE WHEN $2='enabled' OR (maintenance_enabled AND $2<>'disabled') THEN next_renewal_at ELSE NULL END WHERE id=$1`, [r.id,state]);
      if (state !== 'enabled') {
        await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='runtime_paused' WHERE runtime_id=$1 AND state IN ('queued','running')", [r.id]);
        await stopTrial(tx,r,'stopped','operator_stopped');
        await tx.query("UPDATE jobs SET state='cancelled',reason='runtime_paused',finished_at=clock_timestamp() WHERE runtime_id=$1 AND state='queued' AND ($2='disabled' OR purpose='runtime')", [r.id,state]);
        await tx.query("UPDATE jobs SET cancel_requested=true WHERE runtime_id=$1 AND state='running' AND ($2='disabled' OR purpose='runtime')", [r.id,state]);
        if(state==='disabled')await tx.query("UPDATE session_captures SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='runtime_disabled' WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id]);
      }
      await this.event(tx,r,actor.id,'desired_state_changed',state);
    });
  }
  async revoke(actor: Actor, runtimeId: string, sessionId: string) {
    await transaction(this.db, async tx => {
      const r = await this.runtime(tx,runtimeId,actor,'admin',true);
      ensure((await tx.query("UPDATE sessions SET state='revoked' WHERE id=$1 AND runtime_id=$2 RETURNING id", [sessionId,r.id])).rowCount, 'not_found', 404);
      if(r.site==='bluebeam'&&r.current_session===sessionId)await new BluebeamTokens(this).revoke(tx,r);
      if(r.site==='autodesk'&&r.current_session===sessionId)await new AutodeskTokens(this).revoke(tx,r);
      if (r.current_session === sessionId) await tx.query("UPDATE runtimes SET current_session=NULL,health='needs_login',desired_state='paused',maintenance_enabled=false,next_session_check_at=NULL,next_check_at=NULL,next_renewal_at=NULL WHERE id=$1", [r.id]);
      await tx.query("UPDATE session_captures SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='session_revoked' WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id]);
      await stopTrial(tx,r,'stopped','session_revoked');
      await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='session_revoked' WHERE runtime_id=$1 AND state IN ('queued','running')", [r.id]);
      // Every active job is fenced, including a replacement verifier using this accepted baseline.
      await tx.query('UPDATE runtimes SET generation=generation+1 WHERE id=$1', [r.id]);
      await tx.query("UPDATE jobs SET cancel_requested=true WHERE runtime_id=$1 AND state='running'", [r.id]);
      await tx.query("UPDATE jobs SET state='cancelled',reason='session_revoked',finished_at=clock_timestamp() WHERE runtime_id=$1 AND state='queued'", [r.id]);
      await this.event(tx,r,actor.id,'session_revoked');
    });
  }
  async cancel(actor: Actor, runtimeId: string, jobId: string) {
    await transaction(this.db, async tx => {
      const r = await this.runtime(tx,runtimeId,actor,'operator',true);
      const changed = await tx.query(`UPDATE jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,
        finished_at=CASE WHEN state='queued' THEN clock_timestamp() ELSE finished_at END,reason='cancel_requested'
        WHERE id=$1 AND runtime_id=$2 AND state IN ('queued','running')`, [jobId,r.id]);
      ensure(changed.rowCount, 'job_not_active'); await this.event(tx,r,actor.id,'job_cancel_requested',null,jobId);
    });
  }
  async incident(tx: Tx, r: Runtime, reason: string, actionId: string | null = null) {
    await tx.query('INSERT INTO incidents(id,runtime_id,reason,action_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [randomUUID(),r.id,reason,actionId]);
  }
  async tick() {
    await transaction(this.db, async tx => {
      // Runtime-first locking is shared by import, dispatch, completion and revocation.
      const runtimes = (await tx.query('SELECT * FROM runtimes ORDER BY id FOR UPDATE SKIP LOCKED')).rows as Runtime[];
      for (const r of runtimes) {
        if(await trialTick(tx,r))continue;
        const abandoned = (await tx.query(`UPDATE jobs SET state='failed',reason='worker_lost',finished_at=clock_timestamp()
          WHERE runtime_id=$1 AND state='running' AND (lease_until < clock_timestamp() OR deadline_at < clock_timestamp()) RETURNING *`, [r.id])).rows;
        for (const j of abandoned) {
          await tx.query("UPDATE sessions SET state='candidate' WHERE id=$1 AND state='verifying'", [j.session_id]);
          await tx.query("UPDATE runtimes SET generation=generation+1,health='degraded',desired_state='paused',maintenance_enabled=false,next_session_check_at=NULL,next_check_at=NULL,next_renewal_at=NULL WHERE id=$1", [r.id]);
          if(r.site==='bluebeam')await new BluebeamTokens(this).interrupt(tx,r,j.id);
          if(r.site==='autodesk')await new AutodeskTokens(this).interrupt(tx,r,j.id);
          await this.event(tx,r,'scheduler','job_failed','worker_lost',j.id); await this.incident(tx,r,'worker_lost'); await stopTrial(tx,r,'inconclusive','worker_lost');
        }
        await tx.query("UPDATE jobs SET state='failed',reason='queue_deadline',finished_at=clock_timestamp() WHERE runtime_id=$1 AND state='queued' AND deadline_at < clock_timestamp()", [r.id]);
        const expired = (await tx.query("UPDATE sessions SET state='expired' WHERE id=$1 AND state='verified' AND expires_at<=clock_timestamp() RETURNING id", [r.current_session])).rowCount;
        if (expired) {
          await tx.query("UPDATE runtimes SET health='needs_login',next_session_check_at=NULL,next_check_at=NULL,next_renewal_at=NULL WHERE id=$1", [r.id]);
          await tx.query("UPDATE jobs SET cancel_requested=true WHERE runtime_id=$1 AND state='running'", [r.id]);
          await this.event(tx,r,'scheduler','session_expired'); await this.incident(tx,r,'session_expired'); await stopTrial(tx,r,'failed','provider_deadline_reached');
        }
        await new Actions(this).tick(tx,r);
        const active = (await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running') UNION ALL SELECT 1 FROM auth_jobs WHERE runtime_id=$1 AND state IN ('queued','running') UNION ALL SELECT 1 FROM session_captures WHERE runtime_id=$1 AND state IN ('queued','running')", [r.id])).rowCount;
        if (abandoned.length || r.desired_state === 'disabled' || (r.desired_state !== 'enabled'&&!r.maintenance_enabled) || !r.adapter_version || !r.current_session || active || expired || r.health === 'needs_login') continue;
        const due = (await tx.query(`SELECT next_check_at <= clock_timestamp() AND desired_state='enabled' AS health,
          next_session_check_at<=clock_timestamp() AND maintenance_enabled AS maintenance,
          next_renewal_at <= clock_timestamp() AND renewal_capability IN ('validated','native_refresh') AS renew FROM runtimes WHERE id=$1`, [r.id])).rows[0];
        const s = (await tx.query("SELECT 1 FROM sessions WHERE id=$1 AND state='verified' AND (expires_at IS NULL OR expires_at>clock_timestamp())", [r.current_session])).rowCount;
        if (!s || (!due.health && !due.renew && !due.maintenance)) continue;
        const kind = due.renew ? 'renew' : 'health';
        // Renewal has priority; otherwise a due collection keeps its own pause
        // and failure semantics even when session upkeep is also enabled/due.
        const purpose = due.renew ? (r.maintenance_enabled?'session':'runtime') : due.health?'runtime':'session';
        await this.enqueueTx(tx,r,'scheduler',kind,null,`schedule:${kind}:${randomUUID()}`,null,purpose);
        await tx.query(`UPDATE runtimes SET
          next_check_at=CASE WHEN $2 THEN clock_timestamp()+health_interval_seconds*interval '1 second' ELSE next_check_at END,
          next_session_check_at=CASE WHEN $3 THEN clock_timestamp()+maintenance_interval_seconds*interval '1 second' ELSE next_session_check_at END,
          next_renewal_at=CASE WHEN $4 THEN NULL ELSE next_renewal_at END WHERE id=$1`, [r.id,!due.renew&&purpose==='runtime',!due.renew&&purpose==='session',!!due.renew]);
      }
    });
  }
  async claim(owner: string): Promise<{ job: Job; runtime: Runtime; session: SessionRow } | null> {
    return transaction(this.db, async tx => {
      const r = (await tx.query(`SELECT r.* FROM runtimes r JOIN jobs waiting ON waiting.runtime_id=r.id AND waiting.state='queued'
        WHERE NOT EXISTS(SELECT 1 FROM auth_jobs a WHERE a.runtime_id=r.id AND a.state IN ('queued','running'))
        AND NOT EXISTS(SELECT 1 FROM session_captures c WHERE c.runtime_id=r.id AND c.state IN ('queued','running'))
        ORDER BY waiting.queued_at,waiting.id,r.id FOR UPDATE OF r SKIP LOCKED LIMIT 1`)).rows[0] as Runtime | undefined;
      if (!r) return null;
      if(await trialTick(tx,r))return null;
      const j = (await tx.query("SELECT *,deadline_at<=clock_timestamp() AS deadline_expired FROM jobs WHERE runtime_id=$1 AND state='queued' FOR UPDATE", [r.id])).rows[0] as Job;
      const s = (await tx.query('SELECT *,expires_at<=clock_timestamp() AS expired FROM sessions WHERE id=$1 AND runtime_id=$2', [j.session_id,r.id])).rows[0];
      const invalid = (j as Job & { deadline_expired:boolean }).deadline_expired || r.desired_state === 'disabled' || (j.kind !== 'verify' && r.desired_state !== 'enabled' && j.purpose!=='check' && !(j.purpose==='session'&&r.maintenance_enabled)) || (j.purpose==='session'&&!r.maintenance_enabled) || !s || s.expired ||
        !['candidate','verified'].includes(s.state) || r.current_session !== j.expected_current || r.adapter_version !== j.workflow_version ||
        (j.kind !== 'verify' && r.health === 'needs_login') || (j.kind === 'renew' && !['validated','native_refresh'].includes(r.renewal_capability));
      if (invalid) {
        await tx.query("UPDATE jobs SET state='failed',reason='admission_changed',finished_at=clock_timestamp() WHERE id=$1", [j.id]);
        await this.event(tx,r,'worker','job_failed','admission_changed',j.id); return null;
      }
      await tx.query('UPDATE runtimes SET generation=generation+1 WHERE id=$1', [r.id]);
      const job = (await tx.query(`UPDATE jobs SET state='running',owner=$2,generation=$3,started_at=clock_timestamp(),
        deadline_at=LEAST(deadline_at,clock_timestamp()+interval '12 minutes'),lease_until=clock_timestamp()+interval '30 seconds'
        WHERE id=$1 RETURNING *`, [j.id,owner,r.generation+1])).rows[0] as Job;
      if (j.kind === 'verify') await tx.query("UPDATE sessions SET state='verifying' WHERE id=$1", [s.id]);
      await this.event(tx,r,'worker','job_started',j.kind,j.id); return { job,runtime: {...r,generation:r.generation+1},session:s };
    });
  }
  async heartbeat(owner: string, job?: Job): Promise<boolean> {
    await this.db.query('INSERT INTO workers(id) VALUES($1) ON CONFLICT(id) DO UPDATE SET heartbeat_at=clock_timestamp()', [owner]);
    if (!job) return true;
    const updated = await this.db.query(`UPDATE jobs j SET lease_until=clock_timestamp()+interval '30 seconds' FROM runtimes r
      WHERE j.id=$1 AND j.owner=$2 AND j.generation=$3 AND j.state='running' AND j.cancel_requested=false
      AND j.lease_until>clock_timestamp() AND j.deadline_at>clock_timestamp() AND r.id=j.runtime_id AND r.generation=j.generation`, [job.id,owner,job.generation]);
    return !!updated.rowCount;
  }
  async complete(job: Job, candidate: unknown, result: unknown, summary: Record<string, number | string | boolean | null>) {
    return transaction(this.db, async tx => {
      const r = await this.runtime(tx,job.runtime_id,undefined,'viewer',true);
      const live = (await tx.query(`SELECT * FROM jobs WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running'
        AND cancel_requested=false AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() FOR UPDATE`, [job.id,job.owner,job.generation])).rows[0];
      ensure(live && r.generation === job.generation && r.current_session === job.expected_current, 'stale_publication');
      const source = (await tx.query('SELECT * FROM sessions WHERE id=$1 AND runtime_id=$2', [job.session_id,r.id])).rows[0];
      ensure(source && ['verifying','verified'].includes(source.state), 'session_ineligible');
      const valid = validateCandidate(r,this.config(r),candidate,this.allowSynthetic);
      if(r.site==='infocyte')edrSession(valid.value,edrConfig(this.config(r)));
      const future = (await tx.query('SELECT $1::timestamptz IS NULL OR $1::timestamptz>clock_timestamp() AS valid', [valid.expiresAt])).rows[0].valid;
      ensure(future, 'session_expired');
      if(r.site==='bluebeam')await new BluebeamTokens(this).adopt(tx,r,bbSession(valid.value,bbConfig(this.config(r))));
      if(r.site==='autodesk')await new AutodeskTokens(this).adopt(tx,r,adSession(valid.value,adConfig(this.config(r))));
      const accessDeadline=r.site==='bluebeam'?bbToken(bbSession(valid.value,bbConfig(this.config(r)))).expiresAt:r.site==='autodesk'?adToken(adSession(valid.value,adConfig(this.config(r)))).expiresAt:valid.expiresAt;
      const s = await this.insertSession(tx,r,valid,'verified',job.session_id);
      const resultId = randomUUID(); this.blobs.put(r,resultId,'result',result);
      await new Collections(this).archive(tx,r,job,result,resultId);
      await tx.query("UPDATE sessions SET state='superseded' WHERE id=ANY($1::uuid[]) AND state IN ('verified','verifying')", [[r.current_session,job.session_id].filter(Boolean)]);
      await tx.query('UPDATE sessions SET verified_at=clock_timestamp(),verifier_version=$2 WHERE id=$1', [s.id,job.workflow_version]);
      await tx.query(`UPDATE runtimes SET current_session=$2,result_blob=$3,health='healthy',consecutive_failures=0,last_verified_at=clock_timestamp(),
        next_check_at=CASE WHEN desired_state='enabled' THEN clock_timestamp()+health_interval_seconds*interval '1 second' ELSE NULL END,
        next_session_check_at=CASE WHEN maintenance_enabled AND desired_state<>'disabled' THEN clock_timestamp()+maintenance_interval_seconds*interval '1 second' END,
        next_renewal_at=CASE WHEN (desired_state='enabled' OR maintenance_enabled) AND renewal_capability IN ('validated','native_refresh') AND $4::timestamptz>clock_timestamp()+interval '10 minutes'
          THEN $4::timestamptz-interval '10 minutes' ELSE NULL END WHERE id=$1`, [r.id,s.id,resultId,accessDeadline]);
      await tx.query("UPDATE jobs SET state='succeeded',finished_at=clock_timestamp(),result=$2,reason=NULL WHERE id=$1", [job.id,summary]);
      await tx.query('UPDATE incidents SET resolved_at=clock_timestamp() WHERE runtime_id=$1 AND resolved_at IS NULL AND action_id IS NULL AND reason<>$2', [r.id,'action_submission_uncertain']);
      await this.event(tx,r,job.actor,'job_succeeded',job.kind,job.id);
      await new Actions(this).complete(tx,r,job);
      if(summary.evidence==='live_isolated'&&summary.complete===true)await new SessionObservations(this).success(tx,'runtime',r.id,job.expected_current,s.id,live.started_at,['refreshed','bootstrapped','full'].includes(String(summary.renewalStatus)));
      await trialSuccess(tx,r,job,s,summary); return s;
    });
  }
  async fail(job: Job, reason: string, diagnostics?: unknown) {
    await transaction(this.db, async tx => {
      const r = await this.runtime(tx,job.runtime_id,undefined,'viewer',true);
      const updated = (await tx.query(`UPDATE jobs SET state=CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END,
        reason=$4,result=$5,finished_at=clock_timestamp() WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running' RETURNING *`, [job.id,job.owner,job.generation,reason,failureDiagnostics(diagnostics)])).rows[0];
      if (!updated) return;
      if(!updated.cancel_requested&&job.kind!=='action')await new SessionObservations(this).end(tx,'runtime',r.id,['authentication_required','challenge_required','session_expired','account_mismatch'].includes(reason)?'failed':'inconclusive',reason,job.id);
      const checkpointRetry=r.site==='bluebeam'&&job.kind==='verify'&&!!(await tx.query("SELECT 1 FROM bluebeam_auth_attempts a JOIN jobs j ON j.id=a.job_id WHERE j.runtime_id=$1 AND j.session_id=$2 AND a.state='checkpointed'",[r.id,job.session_id])).rowCount;
      await tx.query("UPDATE sessions SET state=CASE WHEN $2 THEN 'candidate' ELSE 'rejected' END WHERE id=$1 AND state='verifying'", [job.session_id,updated.cancel_requested||checkpointRetry]);
      // A failed replacement does not downgrade the previously accepted session.
      if (r.generation === job.generation && !updated.cancel_requested && job.kind!=='action' && (job.kind !== 'verify' || !r.current_session)) {
        const health = ['authentication_required','challenge_required','session_expired'].includes(reason) ? 'needs_login' : 'degraded';
        await tx.query(`UPDATE runtimes SET health=$2,consecutive_failures=consecutive_failures+1,
          desired_state=CASE WHEN consecutive_failures>=2 AND $2<>'needs_login' THEN 'paused' ELSE desired_state END,
          maintenance_enabled=CASE WHEN consecutive_failures>=2 AND $2<>'needs_login' THEN false ELSE maintenance_enabled END,
          next_session_check_at=CASE WHEN $2='needs_login' OR consecutive_failures>=2 OR NOT maintenance_enabled OR desired_state='disabled' THEN NULL ELSE clock_timestamp()+interval '15 minutes' END,
          next_check_at=CASE WHEN $2='needs_login' OR consecutive_failures>=2 OR desired_state<>'enabled' THEN NULL ELSE clock_timestamp()+interval '15 minutes' END,
          next_renewal_at=NULL WHERE id=$1`, [r.id,health]);
      }
      if (!updated.cancel_requested) await this.incident(tx,r,reason);
      await new Actions(this).failed(tx,r,job.id);
      if(r.site==='bluebeam')await new BluebeamTokens(this).interrupt(tx,r,job.id);
      if(r.site==='autodesk')await new AutodeskTokens(this).interrupt(tx,r,job.id);
      await this.event(tx,r,job.actor,'job_failed',reason,job.id);
      await stopTrial(tx,r,updated.cancel_requested?'stopped':['authentication_required','challenge_required','session_expired','account_mismatch'].includes(reason)?'failed':'inconclusive',updated.cancel_requested?'operator_stopped':['authentication_required','challenge_required','session_expired','account_mismatch'].includes(reason)?reason:'read_not_verified');
    });
  }
  async overview(actor: Actor) {
    const rows = (await this.db.query(`SELECT r.id,r.tenant_id,r.label,r.site,r.tier,r.desired_state,r.adapter_version,r.renewal_capability,r.health,(r.config_blob IS NOT NULL) AS configured,
      (SELECT json_build_object('status',t.status,'target_hours',t.target_hours,'target_at',t.target_at) FROM continuity_trials t WHERE t.runtime_id=r.id AND t.archived_at IS NULL ORDER BY t.started_at DESC LIMIT 1) AS continuity,
      r.last_verified_at,r.next_check_at,r.next_renewal_at,r.health_interval_seconds,r.collection_retention_limit,r.maintenance_enabled,r.maintenance_interval_seconds,r.next_session_check_at,r.consecutive_failures,(r.result_blob IS NOT NULL) AS has_result,r.current_session,s.expires_at,s.state AS session_state,
      s.clocks,(r.last_verified_at IS NULL OR r.last_verified_at < clock_timestamp()-interval '15 minutes') AS stale,
      CASE WHEN s.state='expired' OR s.expires_at<=clock_timestamp() THEN 'needs_login' WHEN r.health='healthy' AND s.expires_at<clock_timestamp()+interval '10 minutes' THEN 'expiring' ELSE r.health END AS effective_health,
      ((SELECT count(*)::int FROM jobs j WHERE j.runtime_id=r.id AND j.state IN ('queued','running'))+
       (SELECT count(*)::int FROM auth_jobs j WHERE j.runtime_id=r.id AND j.state IN ('queued','running'))+
       (SELECT count(*)::int FROM session_captures j WHERE j.runtime_id=r.id AND j.state IN ('queued','running'))) AS active_jobs
      FROM runtimes r LEFT JOIN sessions s ON s.id=r.current_session WHERE r.tenant_id=$1 ORDER BY r.tier,r.label`, [actor.tenant])).rows;
    const runtimes = rows.filter(r => actor.runtimes === '*' || actor.runtimes.includes(r.id));
    const worker = (await this.db.query("SELECT max(heartbeat_at) AS last_heartbeat, COALESCE(bool_or(heartbeat_at>clock_timestamp()-interval '30 seconds'),false) AS online FROM workers")).rows[0];
    return { serverTime: new Date().toISOString(), runtimes, worker, role: actor.role, actor: actor.id };
  }
  async detail(actor: Actor, id: string) {
    await this.runtime(this.db,id,actor);
    const [sessions,jobs,events,incidents,trials] = await Promise.all([
      this.db.query('SELECT id,version,parent_id,key_id,state,clocks,expires_at,imported_at,verified_at,verifier_version FROM sessions WHERE runtime_id=$1 ORDER BY version DESC LIMIT 100', [id]),
      this.db.query('SELECT id,kind,purpose,workflow_version,actor,state,reason,queued_at,started_at,finished_at,deadline_at,lease_until,cancel_requested,result FROM jobs WHERE runtime_id=$1 ORDER BY queued_at DESC LIMIT 100', [id]),
      this.db.query('SELECT kind,reason,actor,at,job_id FROM events WHERE runtime_id=$1 ORDER BY id DESC LIMIT 100', [id]),
      this.db.query('SELECT id,reason,action_id,opened_at,resolved_at,acknowledged_at FROM incidents WHERE runtime_id=$1 ORDER BY opened_at DESC LIMIT 100', [id]),
      this.db.query('SELECT id,status,reason,target_hours,started_at,target_at,hard_stop_at,finished_at,last_success_at,successful_checks,max_gap_seconds,gap_limit_seconds FROM continuity_trials WHERE runtime_id=$1 AND archived_at IS NULL ORDER BY started_at DESC LIMIT 20',[id])
    ]);
    return { sessions:sessions.rows,jobs:jobs.rows,events:events.rows,incidents:incidents.rows,trials:trials.rows };
  }
  async archiveTrials(actor: Actor, runtimeId: string) {
    return transaction(this.db, async tx => {
      const r=await this.runtime(tx,runtimeId,actor,'admin',true);
      ensure(!(await tx.query("SELECT 1 FROM continuity_trials WHERE runtime_id=$1 AND status='running'",[r.id])).rowCount,'continuity_still_running');
      const archived=await tx.query("UPDATE continuity_trials SET archived_at=clock_timestamp() WHERE runtime_id=$1 AND status<>'running' AND archived_at IS NULL RETURNING id",[r.id]);
      if(archived.rowCount)await this.event(tx,r,actor.id,'continuity_archived');
      return {archived:archived.rowCount??0};
    });
  }
  async acknowledge(actor: Actor, runtimeId: string, incidentId: string) {
    await transaction(this.db, async tx => {
      const r = await this.runtime(tx,runtimeId,actor,'operator',true);
      ensure((await tx.query('UPDATE incidents SET acknowledged_at=clock_timestamp(),acknowledged_by=$3 WHERE id=$1 AND runtime_id=$2', [incidentId,r.id,actor.id])).rowCount, 'not_found', 404);
      await this.event(tx,r,actor.id,'incident_acknowledged');
    });
  }
}
