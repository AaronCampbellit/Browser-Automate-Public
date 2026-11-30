import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EncryptedFiles } from '../src/crypto.ts';
import { SESSION_CONTEXT } from '../src/crypto.ts';
import {ASSISTED_CONTEXT} from '../src/adapters/lenovo-assisted-contract.ts';
import {assistedHandoff} from '../test/lenovo-assisted-fixtures.ts';
import { lenovoFixtureConfig, lenovoFixtureSession } from '../test/lenovo-fixtures.ts';
const root = resolve(import.meta.dirname, '..');
for (const mode of ['match','mismatch','wrong-identity','denied','number','wrong-number','redirect']) {
  const stage = mkdtempSync(join(tmpdir(), 'rba-lenovo-assisted-browser-')), name = 'rba-lenovo-assisted-fixture-' + randomUUID();
  try {
    for (const d of ['credentials','state','data']) mkdirSync(join(stage,d),{mode:0o700});
    const key = join(stage,'credentials/key.pem');writeFileSync(key,generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    writeFileSync(join(stage,'credentials/config.json'),JSON.stringify(lenovoFixtureConfig),{mode:0o600});const enc=new EncryptedFiles(key);enc.write(join(stage,'state/session.enc'),lenovoFixtureSession(),SESSION_CONTEXT);
    enc.write(join(stage,'state/assisted-input.enc'),{input:{handoffActionId:'10000000-0000-4000-8000-000000000001',quoteReference:['number','wrong-number'].includes(mode)?'QTEST12345':'900719925474099999'},handoff:assistedHandoff()},ASSISTED_CONTEXT);
    const args=['run','--name',name,'--rm','--init','--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${root}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','-e',`RBA_FIXTURE_MODE=${mode}`,'-e','XDG_CONFIG_HOME=/tmp/pw-config','-e','XDG_CACHE_HOME=/tmp/pw-cache','--mount',`type=bind,src=${root},dst=/runner,readonly`];
    for(const d of ['credentials','state','data'])args.push('--mount',`type=bind,src=${stage}/${d},dst=/${d}${d==='credentials'?',readonly':''}`);
    args.push('-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','xvfb-run','-a','node','test/backend/lenovo-assisted-browser.mjs');
    const run=spawnSync('docker',args,{stdio:'inherit',timeout:90000});if(run.status!==0)throw Error('browser_fixture_failed');
  }finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});rmSync(stage,{recursive:true,force:true});}
}
