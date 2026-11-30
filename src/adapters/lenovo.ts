import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { join, resolve } from 'node:path';
import { rmSync } from 'node:fs';
import { EncryptedFiles, SESSION_CONTEXT } from '../crypto.ts';
import { privateDirectory, atomicPrivate } from '../private-files.ts';
import { parseConfig } from '../config.ts';
import { SnapshotStore } from '../storage.ts';
import { compare } from '../collector.ts';
import type { Snapshot } from '../collector.ts';
import { validateSession } from '../session.ts';
import { codes } from '../errors.ts';
import { failureDiagnostics } from '../diagnostics.ts';
import { ControlError, ensure } from '../orchestrator/types.ts';
import type { Job, Runtime } from '../orchestrator/types.ts';
import type { Control } from '../orchestrator/control.ts';
import type { Settings } from '../orchestrator/config.ts';
export interface AdapterResult { session: unknown; result: unknown; summary: Record<string, number | string | boolean | null> }
export async function lenovo(control: Control, settings: Settings, runtime: Runtime, job: Job, session: unknown, signal: AbortSignal, execute: typeof runPython = runPython): Promise<AdapterResult> {
  const stage = join(settings.workDir,job.id), config = parseConfig(control.config(runtime));
  privateDirectory(stage);
  for (const dir of ['credentials','state','data','egress']) privateDirectory(join(stage,dir));
  try {
    // A per-job envelope key prevents a browser/container from reading the manager's blob store.
    const pair = generateKeyPairSync('rsa', { modulusLength:3072 });
    atomicPrivate(join(stage,'credentials/key.pem'),pair.privateKey.export({ format:'pem',type:'pkcs8' }));
    atomicPrivate(join(stage,'credentials/config.json'),JSON.stringify(config));
    const encrypted = new EncryptedFiles(join(stage,'credentials/key.pem'));
    encrypted.write(join(stage,'state',job.kind === 'verify' ? 'session-candidate.enc' : 'session.enc'),session,SESSION_CONTEXT);
    const store = new SnapshotStore(join(stage,'data'),encrypted);
    const previous = runtime.result_blob ? control.blobs.get(runtime,runtime.result_blob,'result') as Snapshot : null;
    if (previous) store.commit(previous);
    const root = resolve(import.meta.dirname,'../..');
    const summary = await execute(root,stage,runtime,job,signal);
    const snapshot = store.last();
    ensure(snapshot && snapshot.runId !== previous?.runId, 'incomplete_scope');
    compare(previous,snapshot);
    const updated = validateSession(encrypted.read(join(stage,'state/session.enc'),SESSION_CONTEXT),config.customerId);
    const renewal = summary.renewal as { status?: string; passportExtended?: boolean; portalExtended?: boolean; reason?: string } | undefined;
    if (job.kind === 'renew') ensure(renewal?.status === 'full', 'renewal_not_extended');
    return { session:updated, result:snapshot, summary: {
      evidence:'live_isolated', orderCount:snapshot.orders.length, complete:true,
      renewalStatus:renewal?.status ?? 'unknown',
      passportExtended:renewal?.passportExtended ?? false, portalExtended:renewal?.portalExtended ?? false,
      renewalReason:renewal?.reason ?? 'unknown',
      lineCount:snapshot.orders.reduce((n,o) => n+o.lines.length,0)
    } };
  } finally { rmSync(stage,{ recursive:true,force:true }); }
}
export function runPython(root: string, stage: string, runtime: { id: string; site: string }, job: { id: string; kind: string; linkedRuntimeId?: string }, signal: AbortSignal): Promise<Record<string,unknown>> {
  return new Promise((resolveResult,reject) => {
    if (signal.aborted) { reject(new ControlError('collection_cancelled')); return; }
    const child = spawn('python3',[join(root,'run-isolated.py'),'--private-dir',stage,'--site',runtime.site,'--mode',job.kind === 'verify' ? 'verify-session' : job.kind === 'renew' ? 'renew' : job.kind === 'recover' ? 'recover' : job.kind === 'quote-read' ? 'quote-read' : job.kind === 'search' ? 'search' : job.kind === 'native-act' ? 'native-act' : job.kind === 'act' ? 'act' : job.kind === 'action-preflight' ? 'action-preflight' : 'collect','--run-id',job.id,'--runtime-id',runtime.id,...(job.linkedRuntimeId?['--linked-runtime-id',job.linkedRuntimeId]:[])],{ cwd:root,stdio:['ignore','pipe','ignore'] });
    let output = '', tooLarge = false;
    const cancel = () => child.kill('SIGTERM');
    signal.addEventListener('abort',cancel,{ once:true });
    const timeout = setTimeout(cancel,690000);
    child.stdout.on('data', (chunk: Buffer) => { if (output.length+chunk.length > 65536) { tooLarge=true; cancel(); } else output+=chunk.toString(); });
    child.once('error',() => { clearTimeout(timeout); signal.removeEventListener('abort',cancel); reject(new ControlError('runner_unavailable')); });
    child.once('close',code => {
      clearTimeout(timeout); signal.removeEventListener('abort',cancel);
      if (signal.aborted) { reject(new ControlError('collection_cancelled')); return; }
      let summary: Record<string,unknown> | undefined;
      for (const line of output.split('\n')) { try { const v=JSON.parse(line); if (['success','failed'].includes(v.outcome)) summary=v; } catch {} }
      if (code !== 0 || tooLarge || summary?.outcome !== 'success') {
        const reason = codes.includes(summary?.code as typeof codes[number]) ? String(summary?.code) : 'runner_unavailable';
        const diagnostics=summary?.diagnostics&&typeof summary.diagnostics==='object'?summary.diagnostics as Record<string,unknown>:{};
        reject(new ControlError(reason,409,failureDiagnostics({...diagnostics,stage:diagnostics.stage??summary?.stage}))); return;
      }
      resolveResult(summary);
    });
  });
}
