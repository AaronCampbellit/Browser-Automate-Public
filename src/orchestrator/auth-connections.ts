import {SessionObservations} from './session-observations.ts';
import { createHash, randomUUID } from 'node:crypto';
import { transaction } from './db.ts';
import type { Tx } from './db.ts';
import { authorize, ensure } from './types.ts';
import type { Actor, Runtime } from './types.ts';
import type { Control } from './control.ts';
import { validateCandidate } from '../adapters/catalog.ts';
import { scopeScrapeyy } from '../scrapeyy-scope.ts';
import { kaseyaoneImportScope } from '../adapters/session-import-scopes.ts';
import { k1Auth, k1Config, k1Session,k1Diagnostics } from '../adapters/kaseyaone-contract.ts';
import type { K1Session, K1Issuance } from '../adapters/kaseyaone-contract.ts';
import { stopTrial } from './continuity.ts';

export interface Connection {
  id: string; tenant_id: string; provider: 'kaseyaone'; label: string; config_blob: string;
  current_session: string | null; generation: number; next_version: number;
  desired_state: 'enabled' | 'paused' | 'disabled'; health: string;
  last_verified_at: Date | null; last_refresh_at: Date | null; next_check_at: Date | null;
  health_interval_seconds: number; pending_session: string | null; transient_failures: number;
}
export interface AuthJob {
  id: string; connection_id: string; actor: string; kind: 'verify' | 'health' | 'recover';
  session_id: string; expected_current: string | null; generation: number; owner: string;
  runtime_id: string | null; runtime_generation: number | null; runtime_session: string | null;
  state: string; deadline_at: Date; lease_until: Date; cancel_requested: boolean;
}
export interface AuthOutput { issuance?:K1Issuance; receiptBlob?:string; session?: K1Session; refreshed?: boolean; product?: unknown; failure?: string;diagnostics?:unknown }
export class AuthConnections {
  control: Control;
  constructor(control: Control) { this.control = control; }
  get db() { return this.control.db; }
  get blobs() { return this.control.blobs; }
  async connection(tx: Tx | typeof this.db, id: string, actor?: Actor, role: 'viewer' | 'operator' | 'admin' = 'viewer', lock = false): Promise<Connection> {
    const c = (await tx.query('SELECT * FROM auth_connections WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [id])).rows[0];
    ensure(c, 'not_found', 404); if (actor) authorize(actor, c, role); return c;
  }
  config(c: Connection) { return k1Config(this.blobs.get(c, c.config_blob, 'config')); }
  async event(tx: Tx, c: Connection, actor: string, kind: string, reason: string | null = null) {
    await tx.query('INSERT INTO auth_events(connection_id,actor,kind,reason) VALUES($1,$2,$3,$4)', [c.id, actor, kind, reason]);
    if(kind==='session_revoked'||kind==='connection_revoked'||kind==='attended_capture_verifying'||kind==='new_session_imported'||(kind==='connection_state_changed'&&reason!=='enabled')||(kind==='session_policy_changed'&&reason?.startsWith('paused')))await new SessionObservations(this.control).end(tx,'connection',c.id,'stopped',kind);
  }
  async incident(tx:Tx,c:Connection,reason:string){
    await tx.query('INSERT INTO auth_incidents(id,connection_id,reason) VALUES($1,$2,$3) ON CONFLICT(connection_id,reason) WHERE resolved_at IS NULL DO NOTHING',[randomUUID(),c.id,reason]);
  }
  async create(actor: Actor, label: unknown, config: unknown) {
    ensure(actor.role === 'admin' && actor.runtimes === '*', 'forbidden', 403);
    ensure(typeof label === 'string' && label.trim().length > 0 && label.length <= 80, 'invalid_label', 400);
    const expected = k1Config(config), hash = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
    return transaction(this.db, async tx => {
      await tx.query('SELECT pg_advisory_xact_lock(7286243)');
      ensure(!(await tx.query('SELECT 1 FROM auth_connections WHERE tenant_id=$1 AND identity_hash=$2', [actor.tenant, hash])).rowCount, 'connection_already_exists');
      const id = randomUUID(), blob = randomUUID();
      const c = (await tx.query("INSERT INTO auth_connections(id,tenant_id,provider,label,identity_hash,config_blob) VALUES($1,$2,'kaseyaone',$3,$4,$5) RETURNING *", [id, actor.tenant, label.trim(), hash, blob])).rows[0] as Connection;
      this.blobs.put(c, blob, 'config', expected); await this.event(tx, c, actor.id, 'connection_created'); return { id };
    });
  }
  async list(actor: Actor) {
    const scope = actor.runtimes === '*' ? null : actor.runtimes;
    return (await this.db.query(`SELECT c.id,c.provider,c.label,c.desired_state,c.health,c.last_verified_at,c.last_refresh_at,c.next_check_at,c.health_interval_seconds,
      c.current_session,c.pending_session,c.transient_failures,c.current_session IS NOT NULL AS connected,s.access_expires_at,s.refresh_expires_at,
      CASE WHEN s.refresh_expires_at<=clock_timestamp() THEN 'needs_login' WHEN c.health='healthy' AND c.last_verified_at<clock_timestamp()-interval '15 minutes' THEN 'stale' ELSE c.health END AS effective_health,
      ((SELECT count(*)::int FROM auth_jobs j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))+
      (SELECT count(*)::int FROM session_captures j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))) AS active_jobs
      FROM auth_connections c LEFT JOIN auth_sessions s ON s.id=COALESCE(c.pending_session,c.current_session)
      WHERE c.tenant_id=$1 AND ($2::uuid[] IS NULL OR c.id=ANY($2)) ORDER BY c.created_at`, [actor.tenant, scope])).rows;
  }
  async detail(actor: Actor, id: string) {
    const c = await this.connection(this.db, id, actor), all = await this.list(actor);
    const links = (await this.db.query(`SELECT r.id,r.label,r.site FROM auth_links l JOIN runtimes r ON r.id=l.runtime_id
      WHERE l.connection_id=$1 AND r.tenant_id=$2 AND ($3::uuid[] IS NULL OR r.id=ANY($3)) ORDER BY r.label`, [id, actor.tenant, actor.runtimes === '*' ? null : actor.runtimes])).rows;
    const sessions = (await this.db.query('SELECT id,version,parent_id,state,created_at,verified_at,access_expires_at,refresh_expires_at FROM auth_sessions WHERE connection_id=$1 ORDER BY version DESC LIMIT 100', [id])).rows;
    // A product-scoped actor does not gain connection access from a link.
    const jobs = (await this.db.query('SELECT id,kind,state,queued_at,finished_at,reason,result FROM auth_jobs WHERE connection_id=$1 ORDER BY queued_at DESC LIMIT 20', [id])).rows;
    const events = (await this.db.query('SELECT actor,kind,reason,at FROM auth_events WHERE connection_id=$1 ORDER BY id DESC LIMIT 20', [id])).rows;
    const incidents=(await this.db.query('SELECT id,reason,opened_at,resolved_at,acknowledged_at FROM auth_incidents WHERE connection_id=$1 ORDER BY opened_at DESC LIMIT 100',[id])).rows;
    return { connection: all.find(v => v.id === id), identity: this.config(c), links, sessions, jobs, events,incidents };
  }
  async insert(tx: Tx, c: Connection, value: unknown, state: 'candidate' | 'verified', parent: string | null, source: string | null = null) {
    const valid = k1Session(value), auth = k1Auth(valid), id = randomUUID();
    const digest = createHash('sha256').update(auth.refreshToken).digest('hex');
    // The unique digest serializes competing owners, including different tenants.
    await tx.query('INSERT INTO auth_refresh_tokens(digest,connection_id) VALUES($1,$2) ON CONFLICT(digest) DO NOTHING',[digest,c.id]);
    ensure((await tx.query('SELECT 1 FROM auth_refresh_tokens WHERE digest=$1 AND connection_id=$2',[digest,c.id])).rowCount,'refresh_lineage_owned');
    const seen=(await tx.query('SELECT id,state FROM auth_sessions WHERE token_digest=$1 AND connection_id=$2',[digest,c.id])).rows;
    ensure(!seen.length||seen.some(s=>(s.id===c.current_session&&s.state==='verified'&&['healthy','retrying'].includes(c.health))||
      (s.id===source&&s.state==='candidate')),'refresh_lineage_retired');
    this.blobs.put(c, id, 'session', valid);
    const session = (await tx.query(`INSERT INTO auth_sessions(id,connection_id,version,parent_id,blob_id,state,access_expires_at,refresh_expires_at,verified_at,token_digest)
      VALUES($1,$2,$3,$4,$1,$5,$6,$7,CASE WHEN $5='verified' THEN clock_timestamp() END,$8) RETURNING *`, [id, c.id, c.next_version, parent, state, auth.expirationAccessTokenDate, auth.expirationRefreshTokenDate,createHash('sha256').update(auth.refreshToken).digest('hex')])).rows[0];
    await tx.query('UPDATE auth_connections SET next_version=next_version+1 WHERE id=$1', [c.id]); return session;
  }
  async idle(tx: Tx, c: Connection, captureId:string|null=null) {
    ensure(!(await tx.query("SELECT 1 FROM auth_jobs WHERE connection_id=$1 AND state IN ('queued','running')", [c.id])).rowCount, 'connection_busy');
    ensure(c.desired_state !== 'disabled', 'connection_disabled');
    ensure(!(await tx.query("SELECT 1 FROM session_captures WHERE connection_id=$1 AND state IN ('queued','running') AND ($2::uuid IS NULL OR id<>$2)",[c.id,captureId])).rowCount,'connection_busy');
  }
  async queue(tx: Tx, c: Connection, actor: string, kind: AuthJob['kind'], session: string, r?: Runtime,captureId:string|null=null) {
    await this.idle(tx, c,captureId);
    const s = (await tx.query('SELECT * FROM auth_sessions WHERE id=$1 AND connection_id=$2 AND refresh_expires_at>clock_timestamp()', [session, c.id])).rows[0];
    ensure(s && (kind === 'verify' ? s.state === 'candidate' : s.state === 'verified'), 'session_ineligible');
    if (kind !== 'verify') ensure(c.health==='healthy'||kind==='health'&&c.health==='retrying', 'authentication_required');
    const job = (await tx.query(`INSERT INTO auth_jobs(id,connection_id,actor,kind,session_id,expected_current,runtime_id,runtime_generation,runtime_session)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [randomUUID(), c.id, actor, kind, session, c.current_session, r?.id ?? null, r?.generation ?? null, r?.current_session ?? null])).rows[0] as AuthJob;
    await this.event(tx, c, actor, 'job_queued', kind); return { id: job.id, state: job.state };
  }
  async upload(actor: Actor, id: string, value: unknown) {
    return transaction(this.db, async tx => {
      const c = await this.connection(tx, id, actor, 'admin', true);
      return this.uploadTx(tx,c,actor.id,value);
    });
  }
  async uploadTx(tx:Tx,c:Connection,actor:string,value:unknown,captureId:string|null=null){
      value=scopeScrapeyy(value,kaseyaoneImportScope);
      await this.idle(tx,c,captureId);const id=c.id;
      const digest=createHash('sha256').update(k1Auth(k1Session(value)).refreshToken).digest('hex');
      const seen=(await tx.query('SELECT id,state FROM auth_sessions WHERE connection_id=$1 AND token_digest=$2',[id,digest])).rows;
      const current=seen.some(s=>s.id===c.current_session&&s.state==='verified')&&c.health==='healthy';
      ensure(!seen.length||current,'refresh_lineage_retired');
      await this.event(tx,c,actor,'new_session_imported');
      const s = await this.insert(tx, c, value, 'candidate', c.current_session);
      return this.queue(tx, c, actor, 'verify', s.id,undefined,captureId);
  }
  async check(actor: Actor, id: string) {
    return transaction(this.db, async tx => {
      let c=await this.connection(tx,id,actor,'operator',true);ensure(c.current_session||c.pending_session,'session_required');ensure(['healthy','retrying','retry_exhausted'].includes(c.health),'authentication_required');
      if(c.health==='retry_exhausted'){
        // Only the evidence-gated retry branch can produce this state. A manual
        // check reopens its bounded budget without enabling a paused owner.
        await tx.query("UPDATE auth_connections SET health='retrying',transient_failures=0 WHERE id=$1",[c.id]);c={...c,health:'retrying',transient_failures:0};
      }
      return this.queue(tx,c,actor.id,c.pending_session?'verify':'health',(c.pending_session??c.current_session)!);
    });
  }
  async state(actor: Actor, id: string, state: unknown) {
    ensure(['enabled', 'paused', 'disabled'].includes(String(state)), 'invalid_state', 400);
    await transaction(this.db, async tx => {
      const c = await this.connection(tx, id, actor, 'admin', true);
      if (state === 'enabled') {
        ensure(c.health === 'healthy' && c.current_session && c.last_verified_at && Date.now() - c.last_verified_at.getTime() < 900000, 'fresh_verification_required');
        ensure((await tx.query("SELECT 1 FROM auth_sessions WHERE id=$1 AND state='verified' AND refresh_expires_at>clock_timestamp()", [c.current_session])).rowCount, 'session_ineligible');
      } else {
        await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='connection_paused' WHERE connection_id=$1 AND state IN ('queued','running')", [id]);
      }
      if(state==='disabled')await tx.query("UPDATE session_captures SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='connection_disabled' WHERE connection_id=$1 AND state IN ('queued','running')",[id]);
      await tx.query("UPDATE auth_connections SET desired_state=$2,next_check_at=CASE WHEN $2='enabled' THEN clock_timestamp()+health_interval_seconds*interval '1 second' END WHERE id=$1", [id, state]);
      await this.event(tx, c, actor.id, 'connection_state_changed', String(state));
    });
  }
  async revoke(actor: Actor, id: string) {
    await transaction(this.db, async tx => {
      const c = await this.connection(tx, id, actor, 'admin', true);
      await tx.query("UPDATE auth_connections SET current_session=NULL,pending_session=NULL,transient_failures=0,health='needs_login',desired_state='paused',generation=generation+1,next_check_at=NULL WHERE id=$1", [id]);
      await tx.query("UPDATE auth_sessions SET state='revoked' WHERE connection_id=$1 AND state IN ('candidate','verified')", [id]);
      await tx.query("UPDATE auth_jobs SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='connection_revoked' WHERE connection_id=$1 AND state IN ('queued','running')", [id]);
      await tx.query("UPDATE session_captures SET cancel_requested=true,state=CASE WHEN state='queued' THEN 'cancelled' ELSE state END,reason='connection_revoked' WHERE connection_id=$1 AND state IN ('queued','running')",[id]);
      await this.event(tx, c, actor.id, 'connection_revoked');
    });
  }
  async link(actor: Actor, runtimeId: string, connectionId: string | null) {
    await transaction(this.db, async tx => {
      const r = await this.control.runtime(tx, runtimeId, actor, 'admin', true);
      await this.control.authIdle(tx,r);
      if (connectionId) {
        const old=(await tx.query('SELECT connection_id FROM auth_links WHERE runtime_id=$1',[r.id])).rows[0];
        if(old)await this.connection(tx,old.connection_id,actor,'admin');
        const c = await this.connection(tx, connectionId, actor, 'admin', true);
        ensure(r.tenant_id === c.tenant_id && ['rocketcyber','infocyte'].includes(r.site) && r.config_blob, 'recovery_adapter_pending');
        await tx.query('INSERT INTO auth_links(runtime_id,connection_id) VALUES($1,$2) ON CONFLICT(runtime_id) DO UPDATE SET connection_id=$2,linked_at=clock_timestamp()', [r.id, c.id]);
        await this.event(tx, c, actor.id, 'runtime_linked');
      } else {
        const old=(await tx.query('SELECT connection_id FROM auth_links WHERE runtime_id=$1',[r.id])).rows[0];
        if(old)await this.connection(tx,old.connection_id,actor,'admin',true);
        await tx.query('DELETE FROM auth_links WHERE runtime_id=$1', [r.id]);
      }
      await this.control.event(tx, r, actor.id, connectionId ? 'authentication_linked' : 'authentication_unlinked');
    });
  }
  async linked(actor: Actor, runtimeId: string) {
    const r = await this.control.runtime(this.db, runtimeId, actor);
    const v = (await this.db.query(`SELECT c.id,c.label,c.provider,c.health,c.desired_state,
      ((SELECT count(*)::int FROM auth_jobs j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))+
      (SELECT count(*)::int FROM session_captures j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))) AS connection_jobs,
      (SELECT count(*)::int FROM auth_jobs j WHERE j.runtime_id=$1 AND j.state IN ('queued','running')) AS active_jobs
      FROM auth_links l JOIN auth_connections c ON c.id=l.connection_id WHERE l.runtime_id=$1 AND c.tenant_id=$2`, [r.id, r.tenant_id])).rows[0];
    return v ?? null;
  }
  async recover(actor: Actor, runtimeId: string) {
    return transaction(this.db, async tx => {
      const r = await this.control.runtime(tx, runtimeId, actor, 'operator', true);
      await this.control.authIdle(tx,r);
      const link = (await tx.query('SELECT connection_id FROM auth_links WHERE runtime_id=$1', [r.id])).rows[0]; ensure(link, 'connection_required');
      const c = await this.connection(tx, link.connection_id, actor, 'operator', true);
      ensure(r.tenant_id === c.tenant_id && ['rocketcyber','infocyte'].includes(r.site) && r.adapter_version && r.config_blob, 'recovery_adapter_pending');
      ensure(r.desired_state !== 'disabled', 'runtime_disabled'); ensure(c.current_session, 'session_required');
      ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')", [r.id])).rowCount, 'runtime_busy');
      await this.idle(tx, c);
      await stopTrial(tx, r, 'inconclusive', 'authentication_recovery');
      await tx.query('UPDATE runtimes SET generation=generation+1 WHERE id=$1', [r.id]);
      return this.queue(tx, c, actor.id, 'recover', c.current_session, { ...r, generation: r.generation + 1 });
    });
  }
  async claim(owner: string) {
    const candidates = (await this.db.query("SELECT id,connection_id,runtime_id FROM auth_jobs WHERE state='queued' ORDER BY queued_at LIMIT 10")).rows;
    for (const candidate of candidates) {
      const claimed = await transaction(this.db, async tx => {
        let runtime: Runtime | undefined;
        if (candidate.runtime_id) {
          runtime = (await tx.query('SELECT * FROM runtimes WHERE id=$1 FOR UPDATE SKIP LOCKED', [candidate.runtime_id])).rows[0]; if (!runtime) return null;
        }
        const c = (await tx.query('SELECT * FROM auth_connections WHERE id=$1 FOR UPDATE SKIP LOCKED', [candidate.connection_id])).rows[0] as Connection | undefined; if (!c) return null;
        const j = (await tx.query("SELECT *,deadline_at<=clock_timestamp() AS expired FROM auth_jobs WHERE id=$1 AND state='queued' FOR UPDATE", [candidate.id])).rows[0]; if (!j) return null;
        const s = (await tx.query('SELECT *,refresh_expires_at<=clock_timestamp() AS expired FROM auth_sessions WHERE id=$1 AND connection_id=$2', [j.session_id, c.id])).rows[0];
        const link = runtime ? (await tx.query('SELECT 1 FROM auth_links WHERE runtime_id=$1 AND connection_id=$2', [runtime.id, c.id])).rowCount : true;
        if (j.expired || !s || s.expired || !['candidate', 'verified'].includes(s.state) || c.desired_state === 'disabled' || c.current_session !== j.expected_current || (j.kind !== 'verify' && !['healthy','retrying'].includes(c.health)) || (runtime && (!link || runtime.desired_state === 'disabled' || runtime.generation !== j.runtime_generation || runtime.current_session !== j.runtime_session))) {
          await tx.query("UPDATE auth_jobs SET state='failed',reason='admission_changed',finished_at=clock_timestamp() WHERE id=$1", [j.id]); return null;
        }
        await tx.query('UPDATE auth_connections SET generation=generation+1 WHERE id=$1', [c.id]);
        const job = (await tx.query(`UPDATE auth_jobs SET state='running',owner=$2,generation=$3,started_at=clock_timestamp(),
          deadline_at=LEAST(deadline_at,clock_timestamp()+interval '12 minutes'),lease_until=clock_timestamp()+interval '30 seconds' WHERE id=$1 RETURNING *`, [j.id, owner, c.generation + 1])).rows[0] as AuthJob;
        await this.event(tx, c, 'worker', 'job_started', job.kind); return { job, connection: { ...c, generation: c.generation + 1 }, session: s, runtime };
      });
      if (claimed) return claimed;
    }
    return null;
  }
  async heartbeat(job: AuthJob) {
    await this.control.heartbeat(job.owner);
    return !!(await this.db.query(`UPDATE auth_jobs j SET lease_until=clock_timestamp()+interval '30 seconds' FROM auth_connections c
      WHERE j.id=$1 AND j.owner=$2 AND j.generation=$3 AND j.state='running' AND NOT j.cancel_requested
      AND j.lease_until>clock_timestamp() AND j.deadline_at>clock_timestamp() AND c.id=j.connection_id AND c.generation=j.generation
      AND c.current_session IS NOT DISTINCT FROM j.expected_current
      AND (j.runtime_id IS NULL OR EXISTS(SELECT 1 FROM runtimes r JOIN auth_links l ON l.runtime_id=r.id
        WHERE r.id=j.runtime_id AND r.generation=j.runtime_generation AND r.current_session IS NOT DISTINCT FROM j.runtime_session AND r.desired_state<>'disabled' AND l.connection_id=c.id))`, [job.id, job.owner, job.generation])).rowCount;
  }
  async archiveIssuance(jobId:string,connectionId:string,issuance:K1Issuance){
    return transaction(this.db,async tx=>{
      const c=await this.connection(tx,connectionId,undefined,'viewer',true);
      ensure((await tx.query('SELECT 1 FROM auth_jobs WHERE id=$1 AND connection_id=$2',[jobId,connectionId])).rowCount,'auth_checkpoint_conflict');
      const prior=(await tx.query('SELECT blob_id FROM auth_issuances WHERE job_id=$1',[jobId])).rows[0];if(prior)return prior.blob_id as string;
      const id=randomUUID();this.blobs.put(c,id,'session',issuance);
      await tx.query('INSERT INTO auth_issuances(job_id,connection_id,blob_id,state) VALUES($1,$2,$3,$4)',[jobId,c.id,id,['unsent','submitted','response_saved'].includes(issuance.state)?issuance.state:'unknown']);return id;
    });
  }
  async finish(job: AuthJob, output: AuthOutput) {
    return transaction(this.db, async tx => {
      // Product first, then connection, then job: all recovery operations share this order.
      const r = job.runtime_id ? await this.control.runtime(tx, job.runtime_id, undefined, 'viewer', true) : null;
      const c = await this.connection(tx, job.connection_id, undefined, 'viewer', true);
      const live = (await tx.query(`SELECT * FROM auth_jobs WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running'
        AND NOT cancel_requested AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp() FOR UPDATE`, [job.id, job.owner, job.generation])).rows[0];
      ensure(live && c.generation === job.generation && c.current_session === job.expected_current, 'stale_auth_job');
      let verifier: string | null = null, failure = output.failure,recoveryDecision='verified';
      const issuance=output.issuance;
      if(output.receiptBlob)await tx.query('INSERT INTO auth_issuances(job_id,connection_id,blob_id,state) VALUES($1,$2,$3,$4) ON CONFLICT(job_id) DO NOTHING',[job.id,c.id,output.receiptBlob,['unsent','submitted','response_saved'].includes(issuance?.state??'')?issuance!.state:'unknown']);
      if (output.session) {
        const s = await this.insert(tx, c, output.session, 'verified', job.session_id, job.session_id);
        await tx.query("UPDATE auth_sessions SET state='superseded' WHERE id=ANY($1::uuid[]) AND state IN ('candidate','verified')", [[job.session_id, c.current_session].filter(Boolean)]);
        await tx.query(`UPDATE auth_connections SET current_session=$2,pending_session=NULL,transient_failures=0,health='healthy',last_verified_at=clock_timestamp(),
          last_refresh_at=CASE WHEN $3 THEN clock_timestamp() ELSE last_refresh_at END,
          next_check_at=CASE WHEN desired_state='enabled' THEN clock_timestamp()+health_interval_seconds*interval '1 second' END WHERE id=$1`, [c.id, s.id, !!output.refreshed||c.pending_session===job.session_id]);
        const recovered=await tx.query('UPDATE auth_incidents SET resolved_at=clock_timestamp() WHERE connection_id=$1 AND resolved_at IS NULL RETURNING id',[c.id]);
        if(recovered.rowCount)await this.event(tx,c,'worker','connection_recovered');
        await this.event(tx, c, 'worker', 'identity_verified', output.refreshed ? 'native_refresh' : null);
        await new SessionObservations(this.control).success(tx,'connection',c.id,job.expected_current,s.id,live.started_at,!!output.refreshed||c.pending_session===job.session_id);
      } else {
        failure ??= 'authentication_required';
        await new SessionObservations(this.control).end(tx,'connection',c.id,['authentication_required','challenge_required'].includes(failure)?'failed':'inconclusive',failure,job.id);
        const transient=['network_error','source_unavailable','collection_timeout','runner_unavailable'].includes(failure);
        const unsent=issuance?.finalized===true&&issuance.state==='unsent';
        let pending=c.pending_session;
        // Credentials are checkpointed independently of account verification. They
        // may only run the identity verifier, never become accepted on receipt alone.
        if(issuance?.candidate){
          const candidate=await this.insert(tx,c,issuance.candidate,'candidate',job.session_id,job.session_id);
          pending=candidate.id;
          await tx.query("UPDATE auth_sessions SET state='superseded' WHERE id=$1",[job.session_id]);
        }
        const candidateSafe=!!issuance?.candidate||(pending===job.session_id&&unsent);
        const oldSafe=job.kind!=='verify'&&unsent;
        const deadline=(await tx.query('SELECT refresh_expires_at FROM auth_sessions WHERE id=$1',[pending??job.session_id])).rows[0]?.refresh_expires_at;
        const delay=[30,120,300][c.transient_failures];
        const retry=transient&&(candidateSafe||oldSafe)&&delay!==undefined&&deadline&&deadline.getTime()>Date.now()+(delay+30)*1000;
        if(retry){
          recoveryDecision='retry_scheduled';
          await tx.query("UPDATE auth_connections SET health='retrying',pending_session=$2,transient_failures=transient_failures+1,next_check_at=CASE WHEN desired_state='enabled' THEN clock_timestamp()+$3*interval '1 second' END WHERE id=$1",[c.id,pending,delay]);
          await this.event(tx,c,'worker','connection_retry_scheduled',failure);
        }else{
          const uncertain=!!issuance&&issuance.state!=='unsent'&&![401,403].includes(issuance.status??0)&&!issuance.candidate;
          if(uncertain){pending=null;await tx.query("UPDATE auth_sessions SET state='rejected' WHERE id=$1 AND state='candidate'",[job.session_id]);}
          recoveryDecision=uncertain?'refresh_unknown':transient&&(candidateSafe||oldSafe)?'retry_exhausted':'sign_in_required';
          await tx.query("UPDATE auth_connections SET health=$2,pending_session=$3,next_check_at=NULL WHERE id=$1",[c.id,uncertain?'refresh_unknown':transient&&(candidateSafe||oldSafe)?'retry_exhausted':'needs_login',pending]);
          if(!pending)await tx.query("UPDATE auth_sessions SET state='rejected' WHERE id=$1 AND state='candidate'",[job.session_id]);
        }
        await this.incident(tx,c,failure);
      }
      if (r && !failure) {
        const linked = (await tx.query('SELECT 1 FROM auth_links WHERE runtime_id=$1 AND connection_id=$2', [r.id, c.id])).rowCount;
        if (!output.product || !linked || r.generation !== job.runtime_generation || r.current_session !== job.runtime_session || r.desired_state === 'disabled') failure = 'admission_changed';
        else {
          await tx.query('SAVEPOINT product_handoff');
          try {
            const valid = validateCandidate(r, this.control.config(r), output.product, this.control.allowSynthetic);
            const s = await this.control.insertSession(tx, r, valid, 'candidate', r.current_session);
            const j = await this.control.enqueueTx(tx, r, job.actor, 'verify', s.id, 'auth-recovery:' + job.id, job.id);
            verifier = j.id; await this.control.event(tx, r, job.actor, 'authentication_recovery_verifying', null, j.id);
          } catch {
            await tx.query('ROLLBACK TO SAVEPOINT product_handoff'); failure='product_verification_not_queued';
          }
          await tx.query('RELEASE SAVEPOINT product_handoff');
        }
      }
      await tx.query(`UPDATE auth_jobs SET state=$2,reason=$3,result=$4,finished_at=clock_timestamp() WHERE id=$1`, [job.id, failure ? 'failed' : 'succeeded', failure ?? null, { identityVerified: !!output.session, refreshed: !!output.refreshed, ...(verifier ? { productVerification: 'queued', verifierJobId: verifier } : {}),diagnostics:{...k1Diagnostics(output.diagnostics),recoveryDecision} }]);
      await this.event(tx, c, 'worker', failure ? 'job_failed' : 'job_succeeded', failure ?? (verifier ? 'product_verification_queued' : null));
      return { verifierJobId: verifier };
    });
  }
  async fail(job: AuthJob, reason: string) {
    // A rejected/expired lease cannot publish state. If it might have rotated tokens,
    // quarantine that lineage until an operator supplies a current session.
    await transaction(this.db, async tx => {
      const c = await this.connection(tx, job.connection_id, undefined, 'viewer', true);
      const changed = await tx.query("UPDATE auth_jobs SET state='failed',reason=$4,finished_at=clock_timestamp() WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running'", [job.id, job.owner, job.generation, reason]);
      if (changed.rowCount && c.generation === job.generation) {
        await new SessionObservations(this.control).end(tx,'connection',c.id,'inconclusive',reason,job.id);
        await tx.query("UPDATE auth_connections SET health='needs_login',desired_state='paused',next_check_at=NULL,generation=generation+1 WHERE id=$1", [c.id]);
        await this.incident(tx,c,reason);
        await this.event(tx, c, 'worker', 'job_failed', reason);
      }
    });
  }
  async tick() {
    await transaction(this.db, async tx => {
      const connections = (await tx.query('SELECT * FROM auth_connections ORDER BY id FOR UPDATE SKIP LOCKED')).rows as Connection[];
      for (const c of connections) {
        const lost = (await tx.query(`UPDATE auth_jobs SET state='failed',reason='worker_lost',finished_at=clock_timestamp()
          WHERE connection_id=$1 AND state='running' AND (lease_until<=clock_timestamp() OR deadline_at<=clock_timestamp()) RETURNING id`, [c.id])).rowCount;
        await tx.query("UPDATE auth_jobs SET state='failed',reason='queue_deadline',finished_at=clock_timestamp() WHERE connection_id=$1 AND state='queued' AND deadline_at<=clock_timestamp()", [c.id]);
        const expired = (c.pending_session||c.current_session) && (await tx.query('SELECT 1 FROM auth_sessions WHERE id=$1 AND refresh_expires_at<=clock_timestamp()', [c.pending_session??c.current_session])).rowCount;
        if (lost || (expired&&c.health!=='needs_login')) {
          await tx.query("UPDATE auth_connections SET health='needs_login',desired_state='paused',next_check_at=NULL,generation=generation+1 WHERE id=$1", [c.id]);
          await this.incident(tx,c,lost?'worker_lost':'refresh_deadline');
          await this.event(tx, c, 'scheduler', 'connection_paused', lost ? 'worker_lost' : 'refresh_deadline'); continue;
        }
        const due = (await tx.query('SELECT next_check_at<=clock_timestamp() AS due FROM auth_connections WHERE id=$1', [c.id])).rows[0].due;
        if (due && c.desired_state === 'enabled' && ['healthy','retrying'].includes(c.health) && (c.current_session||c.pending_session) && !(await tx.query("SELECT 1 FROM auth_jobs WHERE connection_id=$1 AND state IN ('queued','running') UNION ALL SELECT 1 FROM session_captures WHERE connection_id=$1 AND state IN ('queued','running')", [c.id])).rowCount) {
          await this.queue(tx, c, 'scheduler', c.pending_session?'verify':'health', (c.pending_session??c.current_session)!);
          await tx.query("UPDATE auth_connections SET next_check_at=clock_timestamp()+health_interval_seconds*interval '1 second' WHERE id=$1", [c.id]);
        }
      }
    });
    // Automatic recovery is opt-in through enabling the shared connection and
    // the product. One attempt per failed product lineage prevents login loops.
    // Acquire runtime locks in recover(), outside the connection-only transaction.
    const due=(await this.db.query(`SELECT r.id,r.tenant_id FROM runtimes r JOIN auth_links l ON l.runtime_id=r.id
      JOIN auth_connections c ON c.id=l.connection_id WHERE (r.desired_state='enabled' OR (r.maintenance_enabled AND r.desired_state='paused')) AND r.health='needs_login'
      AND c.desired_state='enabled' AND c.health='healthy'
      AND NOT EXISTS(SELECT 1 FROM auth_jobs j WHERE j.runtime_id=r.id AND j.runtime_session IS NOT DISTINCT FROM r.current_session)
      AND NOT EXISTS(SELECT 1 FROM auth_jobs j WHERE j.connection_id=c.id AND j.state IN ('queued','running'))
      AND NOT EXISTS(SELECT 1 FROM session_captures j WHERE (j.runtime_id=r.id OR j.connection_id=c.id) AND j.state IN ('queued','running'))
      AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.runtime_id=r.id AND j.state IN ('queued','running')) ORDER BY r.id`)).rows;
    for(const r of due) {
      try { await this.recover({id:'scheduler',role:'operator',tenant:r.tenant_id,runtimes:'*'},r.id); }
      catch(error) { if(!(error instanceof Error)||!['connection_busy','runtime_busy','session_ineligible','authentication_required'].includes(error.message))throw error; }
    }
  }
}
