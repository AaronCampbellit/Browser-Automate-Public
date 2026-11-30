import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { transaction } from './db.ts';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { settings } from './config.ts';
import { pool, migrate } from './db.ts';
import { Control } from './control.ts';
import { Blobs } from '../session-store/blobs.ts';
import { EncryptedFiles, SESSION_CONTEXT } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { parseConfig } from '../config.ts';
import { SnapshotStore } from '../storage.ts';
import { digest } from '../model.ts';
import { ensure } from './types.ts';
import type { Actor } from './types.ts';

try {
  const { values }=parseArgs({ options:{ 'lenovo-private':{type:'string'} },strict:true });
  const config=settings(), db=pool(config.databaseUrl);
  try {
    await migrate(db);
    const control=new Control(db,new Blobs(config.blobDir,config.keyFile,config.keyId),!!config.allowSynthetic);
    const actor:Actor={ id:'local-admin',role:'admin',tenant:'default',runtimes:'*' };
    let expected:unknown;
    if(values['lenovo-private']) expected=parseConfig(JSON.parse(readPrivate(join(values['lenovo-private'],'credentials/config.json')).toString()));
    for(const site of ['lenovo','threatlocker','rocketcyber'] as const){
      const labels={lenovo:'Lenovo Pro US',threatlocker:'ThreatLocker',rocketcyber:'RocketCyber'};
      const runtime=await control.create({tenant:'default',accountRef:'primary',site,label:labels[site],tier:'main',config:site==='lenovo'?expected:undefined});
      if(site==='lenovo'&&expected&&values['lenovo-private']) {
        if (!runtime.config_blob) {
          await transaction(db,async tx=>{
            const current=await control.runtime(tx,runtime.id,actor,'admin',true);
            ensure(!current.config_blob && !current.current_session,'account_configuration_exists');
            const id=randomUUID();control.blobs.put(current,id,'config',expected);
            await tx.query('UPDATE runtimes SET config_blob=$2 WHERE id=$1',[current.id,id]);
            await control.event(tx,current,actor.id,'account_configured');
          });
        }
        const legacyCrypto=new EncryptedFiles(join(values['lenovo-private'],'credentials/key.pem'));
        // Retain accepted observations independently of the now-expired session.
        // The first new verifier must compare against this history too.
        if (!runtime.result_blob && existsSync(join(values['lenovo-private'],'data/last-success.json'))) {
          const snapshot=new SnapshotStore(join(values['lenovo-private'],'data'),legacyCrypto).last();
          ensure(snapshot && snapshot.accountBinding===digest(['lenovo_pro_us',parseConfig(expected).customerId]),'account_mismatch');
          await transaction(db,async tx=>{
            const current=await control.runtime(tx,runtime.id,actor,'admin',true);
            ensure(!(await tx.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[current.id])).rowCount,'runtime_busy');
            if (!current.result_blob) {
              const id=randomUUID();control.blobs.put(current,id,'result',snapshot);
              await tx.query('UPDATE runtimes SET result_blob=$2 WHERE id=$1',[current.id,id]);
              await control.event(tx,current,actor.id,'accepted_history_imported');
            }
          });
        }
        const stateFile=join(values['lenovo-private'],'state/session.enc');
        const any=(await db.query('SELECT 1 FROM sessions WHERE runtime_id=$1',[runtime.id])).rowCount;
        if(!any&&existsSync(stateFile)) {
          const session=await control.import(actor,runtime.id,legacyCrypto.read(stateFile,SESSION_CONTEXT));
          if(session.expiresAt&&session.expiresAt.getTime()<=Date.now()) await db.query("UPDATE runtimes SET health='needs_login' WHERE id=$1",[runtime.id]);
        }
      }
    }
    console.log('registry_ready: main records registered; existing desired states preserved; imports remain candidates');
  } finally {await db.end();}
} catch {console.error('admin_setup_failed');process.exitCode=1;}
