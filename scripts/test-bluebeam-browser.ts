import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EncryptedFiles } from '../src/crypto.ts';
import { BB_CONTEXT, bbSession } from '../src/adapters/bluebeam-contract.ts';
import { bbFixtureConfig, bbFixtureSession, bbFixtureExport } from '../test/bluebeam-fixtures.ts';
const root = resolve(import.meta.dirname, '..');
for (const mode of ['refresh','refresh-expired','refresh-rejected','refresh-wrong-identity','refresh-redirect','bootstrap','bootstrap-login-required','bootstrap-state-mismatch','success','wrong-account','expired','duplicate-page','principal-change','assignment-change']) {
  const stage = mkdtempSync(join(tmpdir(), 'rba-bluebeam-browser-')), name = 'rba-bluebeam-fixture-' + randomUUID();
  try {
    for (const d of ['credentials','state','data']) mkdirSync(join(stage,d),{mode:0o700});
    const key = join(stage,'credentials/key.pem');writeFileSync(key,generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    writeFileSync(join(stage,'credentials/config.json'),JSON.stringify(bbFixtureConfig),{mode:0o600});const auth=mode.startsWith('refresh')||mode.startsWith('bootstrap');
    let session=bbFixtureSession();if(mode.startsWith('refresh'))session=bbFixtureSession(mode==='refresh-expired'?-60:30);
    if(mode.startsWith('bootstrap')){session=bbSession(bbFixtureExport(),bbFixtureConfig);}
    new EncryptedFiles(key).write(join(stage,auth?'state/auth-input.enc':'state/session-candidate.enc'),session,BB_CONTEXT);
    const args=['run','--name',name,'--rm','--init','--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${root}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','-e',`RBA_FIXTURE_MODE=${mode}`,'-e','XDG_CONFIG_HOME=/tmp/pw-config','-e','XDG_CACHE_HOME=/tmp/pw-cache','--mount',`type=bind,src=${root},dst=/runner,readonly`];
    for(const d of ['credentials','state','data'])args.push('--mount',`type=bind,src=${stage}/${d},dst=/${d}${d==='credentials'?',readonly':''}`);
    args.push('-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','xvfb-run','-a','node',auth?'test/backend/bluebeam-auth-browser.mjs':'test/backend/bluebeam-browser.mjs');
    const run=spawnSync('docker',args,{stdio:'inherit',timeout:90000});if(run.status!==0)throw Error('browser_fixture_failed');
  }finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});rmSync(stage,{recursive:true,force:true});}
}
