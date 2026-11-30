import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..'),name='rba-search-fixture-'+randomUUID();
try{
 const args=['run','--rm','--init','--name',name,'--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${root}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','-e','XDG_CONFIG_HOME=/tmp/pw-config','-e','XDG_CACHE_HOME=/tmp/pw-cache','--mount',`type=bind,src=${root},dst=/runner,readonly`,'-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','xvfb-run','-a','node','test/backend/lenovo-search-browser.mjs'];
 const run=spawnSync('docker',args,{stdio:'inherit',timeout:120000});process.exitCode=run.status??1;
}finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:15000});}
