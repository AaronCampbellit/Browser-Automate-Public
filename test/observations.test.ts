import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, chmodSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Observations, validateObservations } from '../src/orchestrator/observations.ts';
import type { ObservationSource } from '../src/orchestrator/observations.ts';
import type { Actor } from '../src/orchestrator/types.ts';
import type { Settings } from '../src/orchestrator/config.ts';
import type { Control } from '../src/orchestrator/control.ts';
import { api } from '../src/api/server.ts';

const id='10000000-0000-4000-8000-000000000001';
const actor: Actor={id:'fixture',tenant:'fixture',role:'viewer',runtimes:'*'};
const fixture=()=>{
  const dir=mkdtempSync(join(tmpdir(),'rba-observations-')), file=join(dir,'report.json');
  const source: ObservationSource={id,tenant:'fixture',label:'Example test',site:'lenovo',progressFile:file};
  const report={schema:1,status:'running',hardDeadline:'2030-01-01T00:00:00Z',
    originalLenovoClocks:{limitingExpiryAt:'2029-01-02T00:00:00Z',token:'DO_NOT_EXPOSE'},
    sites:{lenovo:{phase:'idle_no_browser',lastAuthenticatedSuccess:'2029-01-01T00:00:00Z',idleDue:'2029-01-01T01:00:00Z',renewalQualified:true,token:'DO_NOT_EXPOSE'}},
    events:[{site:'lenovo',phase:'fresh-activity1',outcome:'authenticated',finishedAt:'2029-01-01T00:00:00Z',cookie:'DO_NOT_EXPOSE'},
      {site:'rocketcyber',phase:'idle35',outcome:'authenticated'}]};
  writeFileSync(file,JSON.stringify(report),{mode:0o600});
  return {dir,file,source,report};
};
test('observations expose only scoped, normalized evidence and never qualify renewal',()=>{
  const f=fixture();try{
    const reader=new Observations([f.source]), result=reader.detail(actor,id);
    assert.equal(result.phase,'idle_no_browser');assert.equal(result.renewal_capability,'unverified');
    assert.equal(result.events.length,1);assert.equal(result.checkpoints.length,1);
    assert.equal(result.last_authenticated_at,'2029-01-01T00:00:00.000Z');
    assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE'));assert.ok(!JSON.stringify(result).includes(f.dir));
    assert.deepEqual(reader.list({...actor,tenant:'other'}),[]);
    assert.deepEqual(reader.list({...actor,runtimes:[]}),[]);
    assert.throws(()=>reader.detail({...actor,runtimes:[]},id),/not_found/);
    assert.equal(reader.list({...actor,runtimes:[id]}).length,1);
    f.report.sites.lenovo.phase='DO_NOT_EXPOSE';f.report.events[0].outcome='DO_NOT_EXPOSE';
    f.report.hardDeadline='2020-01-01T00:00:00Z';writeFileSync(f.file,JSON.stringify(f.report));
    const updated=reader.detail(actor,id);assert.equal(updated.report_overdue,true);assert.equal(updated.phase,'unknown');
    assert.ok(!JSON.stringify(updated).includes('DO_NOT_EXPOSE'));
  }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('missing, malformed, oversized and unsafe reports stay visible as unavailable',()=>{
  const f=fixture();try{
    const reader=new Observations([f.source]);
    for(const content of ['{','{}',JSON.stringify({...f.report,schema:2}),' '.repeat(512*1024+1)]){
      writeFileSync(f.file,content);assert.equal(reader.detail(actor,id).source_state,'unavailable');
    }
    writeFileSync(f.file,JSON.stringify(f.report));chmodSync(f.file,0o644);
    assert.equal(reader.detail(actor,id).source_state,'unavailable');
    chmodSync(f.file,0o600);assert.equal(reader.detail(actor,id).source_state,'available');
    const link=join(f.dir,'link');symlinkSync(f.file,link);
    assert.equal(new Observations([{...f.source,progressFile:link}]).detail(actor,id).source_state,'unavailable');
    const parent=join(f.dir,'parent');symlinkSync(f.dir,parent);
    assert.equal(new Observations([{...f.source,progressFile:join(parent,'report.json')}]).detail(actor,id).source_state,'unavailable');
    rmSync(f.file);assert.equal(reader.detail(actor,id).source_state,'unavailable');
    assert.throws(()=>validateObservations([f.source,f.source]),/invalid_observations/);
    assert.throws(()=>validateObservations([{...f.source,progressFile:'relative.json'}]),/invalid_observations/);
  }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('authenticated overview includes observations and their endpoint is read-only for admins too',async()=>{
  const f=fixture(), token='invented-observation-token';
  const config={origin:'http://127.0.0.1',observations:[f.source],users:[{...actor,role:'admin',tokenHash:createHash('sha256').update(token).digest('hex')}]} as Settings;
  const control={overview:async()=>({runtimes:[],worker:{online:false}})} as unknown as Control;
  const server=api(config,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  config.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try{
    assert.equal((await fetch(`${config.origin}/api/observations/${id}`)).status,401);
    const login=await fetch(`${config.origin}/api/login`,{method:'POST',headers:{Origin:config.origin,'Content-Type':'application/json'},body:JSON.stringify({token})});
    const {csrf}=await login.json() as {csrf:string};const cookie=login.headers.get('set-cookie')!.split(';')[0];
    const headers={Cookie:cookie,Origin:config.origin,'X-CSRF-Token':csrf,'Content-Type':'application/json'};
    const list=await fetch(`${config.origin}/api/runtimes`,{headers});
    assert.equal(((await list.json()) as {runtimes:unknown[]}).runtimes.length,1);
    assert.equal((await fetch(`${config.origin}/api/observations/${id}`,{headers})).status,200);
    const rejected=await fetch(`${config.origin}/api/observations/${id}`,{method:'POST',headers,body:'{}'});
    assert.equal(rejected.status,405);assert.deepEqual(await rejected.json(),{error:'observation_read_only'});
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(f.dir,{recursive:true,force:true});}
});
