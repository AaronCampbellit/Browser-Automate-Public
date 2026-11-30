import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { existsSync, rmSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory, atomicPrivate } from '../private-files.ts';
import { ControlError } from '../orchestrator/types.ts';
import type { Runtime } from '../orchestrator/types.ts';
import type { Settings } from '../orchestrator/config.ts';
import type { AuthConnections, AuthJob, Connection, AuthOutput } from '../orchestrator/auth-connections.ts';
import { k1Session, K1_CONTEXT,K1_ISSUANCE,K1_DIAGNOSTICS,k1Diagnostics } from './kaseyaone-contract.ts';
import { rcConfig, rcSession, RC_CONTEXT } from './rocketcyber-contract.ts';
import { runPython } from './lenovo.ts';
import {edrConfig,edrSession,EDR_CONTEXT} from './infocyte-contract.ts';

export async function kaseyaone(auth: AuthConnections, settings: Settings, connection: Connection, job: AuthJob, value: unknown, runtime: Runtime | undefined, signal: AbortSignal, execute: typeof runPython = runPython): Promise<AuthOutput> {
  const stage = join(settings.workDir, job.id); privateDirectory(stage);let retainStage=false;
  try {
    for (const d of ['credentials', 'state', 'data', 'egress']) privateDirectory(join(stage, d));
    atomicPrivate(join(stage, 'credentials/key.pem'), generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
    const target = runtime ? runtime.site==='infocyte'?{provider:'infocyte',...edrConfig(auth.control.config(runtime))}:rcConfig(auth.control.config(runtime)) : null;
    atomicPrivate(join(stage, 'credentials/config.json'), JSON.stringify({ identity: auth.config(connection), target }));
    const crypto = new EncryptedFiles(join(stage, 'credentials/key.pem'));
    crypto.write(join(stage, 'state', job.kind === 'verify' ? 'session-candidate.enc' : 'session.enc'), k1Session(value), K1_CONTEXT);
    let failure: string | undefined;
    try { await execute(resolve(import.meta.dirname, '../..'), stage, { id: connection.id, site: 'kaseyaone' }, { id: job.id, kind: job.kind, ...(runtime ? { linkedRuntimeId: runtime.id } : {}) }, signal); }
    catch (error) { failure = error instanceof ControlError ? error.message : 'runner_unavailable'; }
    retainStage=existsSync(join(stage,'state/issuance.enc'));
    let saved: { session?: unknown; refreshed?: boolean } = {};
    if (existsSync(join(stage, 'state/checkpoint.enc'))) saved = crypto.read(join(stage, 'state/checkpoint.enc'), K1_CONTEXT) as typeof saved;
    const session = saved.session ? k1Session(saved.session) : undefined;
    let product:unknown;
    if(target&&existsSync(join(stage,'data/product.enc'))){
      // Preserve a verified rotating root even if product parsing is rejected.
      try{product='provider'in target?edrSession(crypto.read(join(stage,'data/product.enc'),EDR_CONTEXT),edrConfig(auth.control.config(runtime!))):rcSession(crypto.read(join(stage,'data/product.enc'),RC_CONTEXT),target);}
      catch{failure??='product_session_invalid';}
    }
    const diagnostics=existsSync(join(stage,'data/diagnostics.enc'))?k1Diagnostics(crypto.read(join(stage,'data/diagnostics.enc'),K1_DIAGNOSTICS)):undefined;
    retainStage=existsSync(join(stage,'state/issuance.enc'));
    const issuance=retainStage?crypto.read(join(stage,'state/issuance.enc'),K1_ISSUANCE) as import('./kaseyaone-contract.ts').K1Issuance:undefined;
    // Retain encrypted evidence under the host key before destroying the job key.
    let receiptBlob:string|undefined;
    if(issuance){retainStage=true;receiptBlob=await auth.archiveIssuance(job.id,connection.id,issuance);retainStage=false;}
    return { issuance,receiptBlob,session, refreshed: saved.refreshed === true, product, failure,diagnostics };
  } finally { if(!retainStage)rmSync(stage, { recursive: true, force: true }); }
}
