import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const root=resolve(import.meta.dirname,'..'),name='rba-redirect-fixture-'+randomUUID();
try{
    const args = ['run', '--name', name, '--rm', '--init', '--network', 'none', '--user', `${process.getuid!()}:${process.getgid!()}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--security-opt', `seccomp=${root}/seccomp-profile.json`, '--read-only', '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777', '--shm-size', '512m', '--pids-limit', '256', '--memory', '2g', '--cpus', '2', '-e', 'XDG_CONFIG_HOME=/tmp/pw-config', '-e', 'XDG_CACHE_HOME=/tmp/pw-cache', '--mount', `type=bind,src=${root},dst=/runner,readonly`];
    args.push('-w','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','node','test/backend/request-guard.mjs');
const run=spawnSync('docker',args,{stdio:'inherit',timeout:90000});if(run.status!==0)throw Error('request_guard_fixture_failed');
}finally{spawnSync('docker',['rm','-f',name],{stdio:'ignore',timeout:10000});}
