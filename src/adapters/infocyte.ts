import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { rmSync } from 'node:fs';
import { EncryptedFiles } from '../crypto.ts';
import { privateDirectory, atomicPrivate } from '../private-files.ts';
import { ensure } from '../orchestrator/types.ts';
import type { Runtime, Job } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
import { runPython } from './lenovo.ts';
import type { AdapterResult } from './lenovo.ts';
import { edrConfig, edrSession, edrInventory, EDR_CONTEXT, EDR_RESULT } from './infocyte-contract.ts';

export async function infocyte(control: Control, settings: Settings, runtime: Runtime, job: Job, session: unknown, signal: AbortSignal, execute: typeof runPython = runPython): Promise<AdapterResult> {
  ensure(['verify', 'collect', 'health'].includes(job.kind), 'renewal_unvalidated');
  const config = edrConfig(control.config(runtime)), stage = join(settings.workDir, job.id); privateDirectory(stage);
  try {
    for (const d of ['credentials', 'state', 'data', 'egress']) privateDirectory(join(stage, d));
    atomicPrivate(join(stage, 'credentials/key.pem'), generateKeyPairSync('rsa', { modulusLength: 3072 }).privateKey.export({ format: 'pem', type: 'pkcs8' }));
    atomicPrivate(join(stage, 'credentials/config.json'), JSON.stringify(config));
    const crypto = new EncryptedFiles(join(stage, 'credentials/key.pem'));
    crypto.write(join(stage, 'state', job.kind === 'verify' ? 'session-candidate.enc' : 'session.enc'), edrSession(session, config, job.kind === 'verify'), EDR_CONTEXT);
    await execute(resolve(import.meta.dirname, '../..'), stage, runtime, job, signal);
    const result = edrInventory(crypto.read(join(stage, 'data/inventory.enc'), EDR_RESULT), config);
    return { session: edrSession(crypto.read(join(stage, 'state/session.enc'), EDR_CONTEXT), config), result, summary: { evidence: 'live_isolated', deviceCount: result.devices.length, complete: true, renewalStatus: 'not_attempted' } };
  } finally { rmSync(stage, { recursive: true, force: true }); }
}
