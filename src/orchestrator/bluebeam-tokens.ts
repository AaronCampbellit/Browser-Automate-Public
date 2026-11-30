import { randomUUID } from 'node:crypto';
import { transaction } from './db.ts';
import type { Tx } from './db.ts';
import type { Control } from './control.ts';
import type { Job, Runtime } from './types.ts';
import { ensure } from './types.ts';
import { bbConfig, bbSession, bbToken } from '../adapters/bluebeam-contract.ts';
import type { BBSession } from '../adapters/bluebeam-contract.ts';
import { bbRefresh, bbDigest, bbRotated } from '../adapters/bluebeam-auth-contract.ts';
import type { BBAuthResponse } from '../adapters/bluebeam-auth-contract.ts';

export class BluebeamTokens {
  readonly control:Control;
  constructor(control:Control) { this.control=control; }
  async row(tx: Tx, digest: string) { return (await tx.query('SELECT * FROM bluebeam_tokens WHERE digest=$1',[digest])).rows[0]; }
  async leaf(tx: Tx, r: Runtime, digest: string) {
    let row=await this.row(tx,digest);
    for(let n=0;row&&n<32;n++) {
      ensure(row.runtime_id===r.id,'credential_owner_conflict');
      const next=(await tx.query('SELECT * FROM bluebeam_tokens WHERE parent_digest=$1',[row.digest])).rows[0];
      if(!next)return row;row=next;
    }
    ensure(!row,'refresh_lineage_invalid');return undefined;
  }
  async eligible(tx: Tx, r: Runtime, session: BBSession) {
    const token=bbRefresh(session);if(!token)return;
    const row=await this.row(tx,bbDigest(token));
    ensure(!row||row.runtime_id===r.id,'credential_owner_conflict');
    ensure(!row||row.state==='ready','refresh_lineage_retired');
  }
  async active(job: Job, fn: (tx: Tx,r: Runtime)=>Promise<BBSession>): Promise<BBSession> {
    return transaction(this.control.db,async tx=>{
      const r=await this.control.runtime(tx,job.runtime_id,undefined,'viewer',true);
      const live=(await tx.query(`SELECT 1 FROM jobs WHERE id=$1 AND owner=$2 AND generation=$3 AND state='running'
        AND NOT cancel_requested AND lease_until>clock_timestamp() AND deadline_at>clock_timestamp()`,[job.id,job.owner,job.generation])).rowCount;
      ensure(live&&r.generation===job.generation&&r.current_session===job.expected_current,'stale_publication');
      return fn(tx,r);
    });
  }
  async resolve(job: Job, input: BBSession) {
    return this.active(job,async(tx,r)=>{
      if(job.kind==='verify'){
        await this.eligible(tx,r,input);
        if(!input.credentials&&job.session_id){
          const checkpoint=(await tx.query(`SELECT t.digest FROM bluebeam_tokens t JOIN jobs j ON j.id=t.job_id
            JOIN bluebeam_auth_attempts a ON a.job_id=j.id WHERE t.runtime_id=$1 AND j.session_id=$2
            AND t.parent_digest IS NULL AND a.state='checkpointed' ORDER BY j.queued_at DESC LIMIT 1`,[r.id,job.session_id])).rows[0];
          if(checkpoint){const leaf=await this.leaf(tx,r,checkpoint.digest);ensure(leaf?.state==='ready','refresh_lineage_uncertain');
            const saved=bbSession(this.control.blobs.get(r,leaf.blob_id,'session'),bbConfig(this.control.config(r)));
            const {bootstrap:_bootstrap,...product}=input;return bbSession({...product,capturedAt:saved.capturedAt,credentials:saved.credentials},bbConfig(this.control.config(r)));}
        }
        return input;
      }
      const token=bbRefresh(input);if(!token)return input;
      const leaf=await this.leaf(tx,r,bbDigest(token));
      ensure(!leaf||leaf.state==='ready','refresh_lineage_uncertain');
      if(!leaf||leaf.digest===bbDigest(token))return input;
      const saved=bbSession(this.control.blobs.get(r,leaf.blob_id,'session'),bbConfig(this.control.config(r)));
      return bbSession({...input,capturedAt:saved.capturedAt,credentials:saved.credentials},bbConfig(this.control.config(r)));
    });
  }
  async begin(job: Job, session: BBSession) {
    return this.active(job,async(tx,r)=>{
      const token=bbRefresh(session), digest=token?bbDigest(token):null;
      const accepted=r.current_session?(await tx.query('SELECT blob_id FROM sessions WHERE id=$1',[r.current_session])).rows[0]:null;
      const old=accepted?bbRefresh(bbSession(this.control.blobs.get(r,accepted.blob_id,'session'),bbConfig(this.control.config(r)))):null;
      const head=old?await this.leaf(tx,r,bbDigest(old)):null;
      const canonical=job.kind!=='verify'||!!digest&&(digest===(head?.digest??(old?bbDigest(old):null)));
      if(digest) {
        await this.eligible(tx,r,session);
        const blob=randomUUID();this.control.blobs.put(r,blob,'session',session);
        const reserved=await tx.query(`INSERT INTO bluebeam_tokens(digest,runtime_id,blob_id,state,job_id) VALUES($1,$2,$3,'inflight',$4)
          ON CONFLICT(digest) DO UPDATE SET state='inflight',job_id=$4,updated_at=clock_timestamp()
          WHERE bluebeam_tokens.runtime_id=$2 AND bluebeam_tokens.state='ready' RETURNING digest`,[digest,r.id,blob,job.id]);
        ensure(reserved.rowCount,'credential_owner_conflict');
      }
      await tx.query("INSERT INTO bluebeam_auth_attempts(job_id,runtime_id,source_digest,canonical,state) VALUES($1,$2,$3,$4,'started')",[job.id,r.id,digest,canonical]);
      await this.control.event(tx,r,'worker','native_auth_started',digest?'refresh':'bootstrap',job.id);return session;
    });
  }
  async archive(job: Pick<Job,'id'|'runtime_id'>, response: BBAuthResponse) {
    // Retain the encrypted response before parsing or full inventory work. It
    // remains evidence even when cancellation fences credential publication.
    await transaction(this.control.db,async tx=>{
      const r=await this.control.runtime(tx,job.runtime_id,undefined,'viewer',true);
      const attempt=(await tx.query('SELECT * FROM bluebeam_auth_attempts WHERE job_id=$1 AND runtime_id=$2',[job.id,r.id])).rows[0];
      ensure(attempt,'auth_checkpoint_conflict');if(attempt.response_blob)return;
      const blob=randomUUID();this.control.blobs.put(r,blob,'session',response);
      await tx.query('UPDATE bluebeam_auth_attempts SET response_blob=$2,updated_at=clock_timestamp() WHERE job_id=$1',[job.id,blob]);
    });
  }
  async checkpoint(job: Job, session: BBSession, response: BBAuthResponse) {
    await this.archive(job,response);
    return this.active(job,async(tx,r)=>{
      const attempt=(await tx.query("SELECT * FROM bluebeam_auth_attempts WHERE job_id=$1 AND state='started'",[job.id])).rows[0];
      ensure(attempt,'auth_checkpoint_conflict');
      if(attempt.source_digest) {
        const old=await this.row(tx,attempt.source_digest);ensure(old?.state==='inflight'&&old.job_id===job.id&&old.runtime_id===r.id,'refresh_lineage_retired');
      }
      const updated=bbRotated(session,bbConfig(this.control.config(r)),this.control.blobs.get(r,attempt.response_blob,'session') as BBAuthResponse), digest=bbDigest(bbRefresh(updated)!);
      ensure(!await this.row(tx,digest),'refresh_lineage_retired');
      const blob=randomUUID();this.control.blobs.put(r,blob,'session',updated);
      await tx.query("INSERT INTO bluebeam_tokens(digest,runtime_id,parent_digest,blob_id,state,job_id) VALUES($1,$2,$3,$4,'ready',$5)",[digest,r.id,attempt.source_digest,blob,job.id]);
      if(attempt.source_digest)await tx.query("UPDATE bluebeam_tokens SET state='retired',updated_at=clock_timestamp() WHERE digest=$1",[attempt.source_digest]);
      await tx.query("UPDATE bluebeam_auth_attempts SET state='checkpointed',updated_at=clock_timestamp() WHERE job_id=$1",[job.id]);
      await this.control.event(tx,r,'worker','native_auth_checkpointed',null,job.id);return updated;
    });
  }
  async adopt(tx: Tx,r: Runtime,session: BBSession) {
    ensure(!session.bootstrap,'bootstrap_not_completed');await this.eligible(tx,r,session);
    const token=bbRefresh(session), digest=token?bbDigest(token):null;
    if(r.current_session) {
      const accepted=(await tx.query('SELECT blob_id FROM sessions WHERE id=$1',[r.current_session])).rows[0];
      const old=bbRefresh(bbSession(this.control.blobs.get(r,accepted.blob_id,'session'),bbConfig(this.control.config(r))));
      const leaf=old?await this.leaf(tx,r,bbDigest(old)):null;
      if(old&&!leaf&&bbDigest(old)!==digest) {
        const blob=randomUUID();this.control.blobs.put(r,blob,'session',this.control.blobs.get(r,accepted.blob_id,'session'));
        await tx.query("INSERT INTO bluebeam_tokens(digest,runtime_id,blob_id,state) VALUES($1,$2,$3,'revoked')",[bbDigest(old),r.id,blob]);
      }
      if(leaf&&leaf.digest!==digest&&leaf.state==='ready')await tx.query("UPDATE bluebeam_tokens SET state='revoked',updated_at=clock_timestamp() WHERE digest=$1",[leaf.digest]);
    }
    if(digest&&!await this.row(tx,digest)) {
      const blob=randomUUID();this.control.blobs.put(r,blob,'session',session);
      await tx.query("INSERT INTO bluebeam_tokens(digest,runtime_id,blob_id,state) VALUES($1,$2,$3,'ready')",[digest,r.id,blob]);
    }
    await tx.query('UPDATE runtimes SET renewal_capability=$2 WHERE id=$1',[r.id,token?'native_refresh':'unsupported']);
  }
  async interrupt(tx: Tx,r: Runtime,jobId: string) {
    const attempt=(await tx.query("UPDATE bluebeam_auth_attempts SET state='uncertain',updated_at=clock_timestamp() WHERE job_id=$1 AND state='started' RETURNING *",[jobId])).rows[0];
    if(!attempt)return;
    if(attempt.source_digest)await tx.query("UPDATE bluebeam_tokens SET state='uncertain',updated_at=clock_timestamp() WHERE digest=$1 AND state='inflight' AND job_id=$2",[attempt.source_digest,jobId]);
    if(attempt.canonical) {
      await tx.query("UPDATE runtimes SET health='needs_login',desired_state='paused',maintenance_enabled=false,next_check_at=NULL,next_session_check_at=NULL,next_renewal_at=NULL WHERE id=$1",[r.id]);
      await this.control.incident(tx,r,'refresh_lineage_uncertain');
    }
  }
  async revoke(tx: Tx,r: Runtime) {
    await tx.query("UPDATE bluebeam_tokens SET state='revoked',updated_at=clock_timestamp() WHERE runtime_id=$1 AND state IN ('ready','inflight')",[r.id]);
  }
}
