import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {EncryptedFiles} from '../src/crypto.ts';
import {TL_CONTEXT} from '../src/adapters/threatlocker-contract.ts';
const root=resolve(import.meta.dirname,'..');
for(const mode of ['cancelled-seed','success','wrong-account','expired','transient','headers-unavailable','seed-network','inventory-network','final-identity-network','unsupported-body']){
  const stage=mkdtempSync(join(tmpdir(),'rba-tl-browser-')),name='rba-tl-fixture-'+randomUUID();
  try{
    for(const d of ['credentials','state','data'])mkdirSync(join(stage,d),{mode:0o700});
    const key=join(stage,'credentials/key.pem');writeFileSync(key,generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
    const organizationId='11111111-1111-4111-8111-111111111111';
    writeFileSync(join(stage,'credentials/config.json'),JSON.stringify({schema:1,organizationId,organizationName:'Invented organization',maxPages:4}),{mode:0o600});
    new EncryptedFiles(key).write(join(stage,'state/session-candidate.enc'),{schema:1,capturedAt:new Date().toISOString(),organizationId,locale:'en-US',timezone:'UTC',storageState:{cookies:[{name:'ThreatLockerAuthorization',value:'invented-cookie',domain:'.threatlocker.com',path:'/',expires:-1,httpOnly:true,secure:true}],origins:[]},sessionStorage:[]},TL_CONTEXT);
    const args=['run','--name',name,'--rm','--init','--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${root}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','-e',`RBA_FIXTURE_MODE=${mode}`,'-e','XDG_CONFIG_HOME=/tmp/pw-config','-e','XDG_CACHE_HOME=/tmp/pw-cache','--mount',`type=bind,src=${root},dst=/runner,readonly`];
    for(const d of ['credentials','state','data'])args.push('--mount',`type=bind,src=${stage}/${d},dst=/${d}${d==='credentials'?',readonly':''}`);
    args.push('-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','xvfb-run','-a','node','test/backend/threatlocker-browser.mjs');
    const run=spawnSync('docker',args,{stdio:'inherit',timeout:90000});if(run.status!==0)throw new Error('browser_fixture_failed');
  }finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});rmSync(stage,{recursive:true,force:true});}
}
