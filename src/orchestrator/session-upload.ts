import { isDeepStrictEqual } from 'node:util';
import { validateCandidate } from '../adapters/catalog.ts';
import { transaction } from './db.ts';
import { stopTrial } from './continuity.ts';
import { ensure } from './types.ts';
import type { Actor, Job, SessionRow } from './types.ts';
import type { Control } from './control.ts';

// Import and dispatch share the runtime lock and transaction: an upload either
// queues its verifier or leaves the runtime and its accepted session untouched.
export async function uploadSession(control: Control, actor: Actor, runtimeId: string, value: unknown, key: unknown) {
  ensure(typeof key === 'string' && /^[a-zA-Z0-9:_-]{8,100}$/.test(key), 'invalid_upload_key', 400);
  return transaction(control.db, async tx => {
    const r=await control.runtime(tx,runtimeId,actor,'admin',true);
    ensure(r.adapter_version,'adapter_pending');
    const valid=validateCandidate(r,control.config(r),value,control.allowSynthetic);
    const jobKey='session-upload:'+key;
    const previous=(await tx.query('SELECT * FROM jobs WHERE runtime_id=$1 AND idempotency_key=$2',[r.id,jobKey])).rows[0] as Job|undefined;
    let session: SessionRow, job: Job;
    if(previous) {
      const saved=(await tx.query('SELECT * FROM sessions WHERE id=$1 AND runtime_id=$2',[previous.session_id,r.id])).rows[0] as SessionRow|undefined;
      ensure(previous.kind==='verify' && saved && isDeepStrictEqual(control.blobs.get(r,saved.blob_id,'session'),valid.value),'idempotency_conflict');
      session=saved;job=previous;
    } else {
      ensure(r.desired_state!=='disabled','runtime_disabled');
      await control.authIdle(tx,r);
      ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id])).rowCount,'runtime_busy');
      await stopTrial(tx,r,'inconclusive','new_session_imported');
      session=await control.insertSession(tx,r,valid,'candidate',r.current_session);
      job=await control.enqueueTx(tx,r,actor.id,'verify',session.id,jobKey);
      await control.event(tx,r,actor.id,'session_imported');
      await control.event(tx,r,actor.id,'session_reconnect_requested',null,job.id);
    }
    return {
      session:{id:session.id,version:session.version,state:session.state,expiresAt:session.expires_at},
      job:{id:job.id,state:job.state}
    };
  });
}
