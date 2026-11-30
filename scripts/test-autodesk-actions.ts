import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { EncryptedFiles } from '../src/crypto.ts';
import { adReadActionSafety,AD_ACTION_CONTEXT } from '../src/adapters/autodesk-action-contract.ts';
import { adActionFixtureRead } from '../test/autodesk-action-fixtures.ts';
import { AD_CONTEXT } from '../src/adapters/autodesk-contract.ts';
import { adFixtureConfig, adFixtureSession } from '../test/autodesk-fixtures.ts';
const root = resolve(import.meta.dirname, '..');
for (const mode of ['success','existing','duplicate-race','wrong-role','wrong-assignment','network-after-submit','expired-grant','defaults-blocked','policy-changed','preflight','external']) {
  const stage = mkdtempSync(join(tmpdir(), 'rba-autodesk-browser-')), name = 'rba-autodesk-fixture-' + randomUUID();
  try {
    for (const d of ['credentials','state','data']) mkdirSync(join(stage,d),{mode:0o700});
    const key = join(stage,'credentials/key.pem');writeFileSync(key,generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    writeFileSync(join(stage,'credentials/config.json'),JSON.stringify(adFixtureConfig),{mode:0o600});const enc=new EncryptedFiles(key);enc.write(join(stage,'state/session.enc'),adFixtureSession(),AD_CONTEXT);
    const input={email:'example-action@example.invalid',firstName:'Example',lastName:'Person',role:'user',license:null};
    const safety=await adReadActionSafety(adFixtureConfig,input as any,async url=>adActionFixtureRead(url,false,mode==='external'),new AbortController().signal);
    enc.write(join(stage,'state/action-input.enc'),mode==='preflight'?{input}:{input,safety,until:new Date(Date.now()+(mode==='expired-grant'?-1000:20000)).toISOString()},AD_ACTION_CONTEXT);
    const args=['run','--name',name,'--rm','--init','--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${root}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','-e',`RBA_FIXTURE_MODE=${mode}`,'-e','XDG_CONFIG_HOME=/tmp/pw-config','-e','XDG_CACHE_HOME=/tmp/pw-cache','--mount',`type=bind,src=${root},dst=/runner,readonly`];
    for(const d of ['credentials','state','data'])args.push('--mount',`type=bind,src=${stage}/${d},dst=/${d}${d==='credentials'?',readonly':''}`);
    args.push('-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','xvfb-run','-a','node','test/backend/autodesk-action-browser.mjs');
    const run=spawnSync('docker',args,{stdio:'inherit',timeout:90000});if(run.status!==0)throw Error('browser_fixture_failed');
  }finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});rmSync(stage,{recursive:true,force:true});}
}
