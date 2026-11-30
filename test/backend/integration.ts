import {registerLenovoNativeCommerceTests} from './lenovo-native-commerce.ts';
import {ControlError} from '../../src/orchestrator/types.ts';
import {Integrations} from '../../src/orchestrator/integrations.ts';
import {SessionObservations} from '../../src/orchestrator/session-observations.ts';
import { registerAutodeskActionTests } from './autodesk-actions.ts';
import { registerCollectionIntegrationTests } from './collection-integrations.ts';
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, generateKeyPairSync, createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { pool, migrate, transaction } from '../../src/orchestrator/db.ts';
import { Control } from '../../src/orchestrator/control.ts';
import { uploadSession } from '../../src/orchestrator/session-upload.ts';
import { uploadFixtures, broadenCapture } from '../session-upload-fixtures.ts';
import { validateCandidate } from '../../src/adapters/catalog.ts';
import { Blobs } from '../../src/session-store/blobs.ts';
import { workOnce, cleanup } from '../../src/orchestrator/worker.ts';
import { lenovo } from '../../src/adapters/lenovo.ts';
import { EncryptedFiles, SESSION_CONTEXT } from '../../src/crypto.ts';
import { SnapshotStore } from '../../src/storage.ts';
import type { Snapshot } from '../../src/collector.ts';
import { digest } from '../../src/model.ts';
import { api } from '../../src/api/server.ts';
import type { Actor, Runtime } from '../../src/orchestrator/types.ts';
import type { Settings } from '../../src/orchestrator/config.ts';
import { SessionManager } from '../../src/orchestrator/session-manager.ts';
import { SessionCaptures,workCaptureOnce,runCapture } from '../../src/orchestrator/session-captures.ts';
import {edrFixtureConfig,edrFixtureSession,edrFixtureUser,edrFixtureRead} from '../infocyte-fixtures.ts';
import {edrCollect,EDR_CONTEXT,EDR_RESULT} from '../../src/adapters/infocyte-contract.ts';
import {infocyte} from '../../src/adapters/infocyte.ts';
import {lenovoFixtureConfig,lenovoFixtureSession,lenovoFixtureSnapshot} from '../lenovo-fixtures.ts';
import { adFixtureConfig, adFixtureSession, adFixtureRead, adFixtureUserId,adFixtureRefreshSession,adFixtureAuthResponse } from '../autodesk-fixtures.ts';
import { adCollect, AD_CONTEXT, AD_RESULT, AD_AUTH_CONTEXT,adToken } from '../../src/adapters/autodesk-contract.ts';
import { AutodeskTokens } from '../../src/orchestrator/autodesk-tokens.ts';
import { adDigest,adRefresh } from '../../src/adapters/autodesk-auth-contract.ts';
import { autodesk } from '../../src/adapters/autodesk.ts';

import { bbFixtureConfig,bbFixtureSession,bbFixtureRead,bbFixtureProfile,bbFixtureUserId,bbFixtureSubject,bbFixtureAuthResponse,bbFixtureExport } from '../bluebeam-fixtures.ts';
import { bbCollect,bbSession,bbToken,BB_CONTEXT,BB_RESULT,BB_AUTH_CONTEXT } from '../../src/adapters/bluebeam-contract.ts';
import { bbDigest,bbRefresh } from '../../src/adapters/bluebeam-auth-contract.ts';
import { BluebeamTokens } from '../../src/orchestrator/bluebeam-tokens.ts';
import { Actions } from '../../src/orchestrator/actions.ts';
import { bluebeamAction } from '../../src/adapters/bluebeam-action.ts';
import { BB_ACTION,BB_ACTION_CONTEXT,BB_ACTION_RESPONSE } from '../../src/adapters/bluebeam-action-contract.ts';
import { bluebeam } from '../../src/adapters/bluebeam.ts';

assert.ok(process.env.RBA_TEST_DATABASE_URL, 'Run npm run test:backend with private RBA_SETTINGS');
const db=pool(process.env.RBA_TEST_DATABASE_URL!), root=mkdtempSync(join(tmpdir(),'browser-automate-control-test-'));
const key=join(root,'key.pem'), blobDir=join(root,'blobs'), workDir=join(root,'work');
mkdirSync(blobDir,{mode:0o700});mkdirSync(workDir,{mode:0o700});
writeFileSync(key,generateKeyPairSync('rsa',{modulusLength:3072}).privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
const blobs=new Blobs(blobDir,key,'test-key'), control=new Control(db,blobs,true);
const admin:Actor={id:'test-admin',role:'admin',tenant:'fixture',runtimes:'*'};
const viewer:Actor={...admin,id:'test-viewer',role:'viewer'};
const config:Settings={databaseUrl:process.env.RBA_TEST_DATABASE_URL!,blobDir,workDir,keyFile:key,keyId:'test-key',port:8787,origin:'http://127.0.0.1:8787',allowSynthetic:true,users:[]};
const future=()=>new Date(Date.now()+3600000).toISOString();
const capsule=(authenticated=true,expiresAt:string|null=future())=>({account:'invented-account',authenticated,expiresAt,secret:'fixture-cookie-only'});
async function runtime(tenant='fixture') {return control.create({tenant,accountRef:randomUUID(),site:'synthetic',tier:'test',label:'Fixture runtime',config:{account:'invented-account'}});}
async function verify(r:Runtime, value:unknown=capsule()) {
  const imported=await control.import(admin,r.id,value);
  const j=await control.enqueue(admin,r.id,'verify',imported.id,randomUUID());
  const claimed=await control.claim(randomUUID());assert.equal(claimed?.job.id,j.id);
  const result=r.site==='autodesk'?await adCollect(adFixtureConfig,async url=>adFixtureRead(url),adFixtureUserId,new AbortController().signal):r.site==='bluebeam'?await bbCollect(bbFixtureConfig,{userId:bbFixtureUserId,subject:bbFixtureSubject},async(op,after)=>bbFixtureRead(op,after),async()=>bbFixtureProfile(),new AbortController().signal):{evidence:'synthetic',records:3};
  assert.ok(claimed); await control.complete(claimed.job,value,result,{evidence:'synthetic',recordCount:3});
  return control.runtime(db,r.id);
}
before(async()=>{await migrate(db);await migrate(db);});
after(async()=>{await db.end();rmSync(root,{recursive:true,force:true});});

test('encrypted candidate is scoped, private and durable across manager restart',async()=>{
  const r=await runtime(), s=await control.import(admin,r.id,capsule());
  const row=(await db.query('SELECT * FROM sessions WHERE id=$1',[s.id])).rows[0];
  assert.equal(row.state,'candidate');assert.equal((await control.runtime(db,r.id)).current_session,null);
  assert.ok(!readFileSync(join(blobDir,`${row.blob_id}.enc`),'utf8').includes('fixture-cookie-only'));
  const replacement=new Control(db,new Blobs(blobDir,key,'test-key'),true);
  assert.equal((await replacement.detail(admin,r.id)).sessions.length,1);
  const other=await runtime();assert.throws(()=>blobs.get(other,row.blob_id,'session'));
  assert.throws(()=>new Blobs(blobDir,key,'different-key').get(r,row.blob_id,'session'));
  await assert.rejects(control.import(admin,r.id,{...capsule(),account:'wrong'}),/account_mismatch/);
  await assert.rejects(control.detail({...admin,tenant:'another'},r.id),/not_found/);
  await assert.rejects(control.import(viewer,r.id,capsule()),/forbidden/);
  await assert.rejects(control.detail({...admin,runtimes:[]},r.id),/not_found/);
});

test('import, synthetic verification, enable and collection publish atomic versions',async()=>{
  let r=await runtime();const s=await control.import(admin,r.id,capsule());
  await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  assert.equal(await workOnce(control,config,randomUUID()),true);
  r=await control.runtime(db,r.id);assert.ok(r.current_session);assert.equal(r.health,'healthy');
  await control.setState(admin,r.id,'enabled');
  const key=randomUUID(), j=await control.enqueue(admin,r.id,'collect',null,key);
  assert.equal((await control.enqueue(admin,r.id,'collect',null,key)).id,j.id);
  await assert.rejects(control.enqueue(admin,r.id,'health',null,key),/idempotency_conflict/);
  await assert.rejects(control.enqueue(admin,r.id,'collect',null,randomUUID()),/runtime_busy/);
  await workOnce(control,config,randomUUID());
  const next=await control.runtime(db,r.id);assert.notEqual(next.current_session,r.current_session);
  assert.equal((await db.query('SELECT state FROM sessions WHERE id=$1',[r.current_session])).rows[0].state,'superseded');
  assert.equal((await control.detail(admin,r.id)).jobs[0].result.evidence,'synthetic');
  await control.setState(admin,r.id,'paused');
});

test('failed replacement preserves accepted state and result',async()=>{
  const r=await verify(await runtime()), old=r.current_session, result=r.result_blob;
  const bad=await control.import(admin,r.id,capsule(false));
  await control.enqueue(admin,r.id,'verify',bad.id,randomUUID());
  await workOnce(control,config,randomUUID());
  const after=await control.runtime(db,r.id);assert.equal(after.current_session,old);assert.equal(after.result_blob,result);assert.equal(after.health,'healthy');
  assert.equal((await db.query('SELECT state FROM sessions WHERE id=$1',[bad.id])).rows[0].state,'rejected');
});

test('known expiry blocks dispatch, unknown clocks remain explicit and renewal is gated',async()=>{
  const r=await runtime(), s=await control.import(admin,r.id,capsule(true,new Date(Date.now()-1000).toISOString()));
  await assert.rejects(control.enqueue(admin,r.id,'verify',s.id,randomUUID()),/session_expired/);
  const unknown=await verify(await runtime(),capsule(true,null));await control.setState(admin,unknown.id,'enabled');
  await assert.rejects(control.enqueue(admin,unknown.id,'renew',null,randomUUID()),/renewal_unvalidated/);
  const summary=await control.overview(admin);assert.equal(summary.runtimes.find(r=>r.id===unknown.id).expires_at,null);
  assert.equal(summary.runtimes.find(r=>r.id===unknown.id).next_renewal_at,null);
  await control.setState(admin,unknown.id,'paused');
  const expiring=await verify(await runtime());await control.setState(admin,expiring.id,'enabled');
  await db.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expiring.current_session]);
  await control.tick();await control.tick();
  assert.equal((await control.runtime(db,expiring.id)).health,'needs_login');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM incidents WHERE runtime_id=$1 AND reason='session_expired'",[expiring.id])).rows[0].n,1);
  await assert.rejects(control.enqueue(admin,expiring.id,'collect',null,randomUUID()),/authentication_required/);
});

test('two claimers cannot own one runtime, stale lease cannot publish or heartbeat',async()=>{
  const r=await runtime(), s=await control.import(admin,r.id,capsule());
  await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  const claims=await Promise.all([control.claim(randomUUID()),control.claim(randomUUID())]);
  assert.equal(claims.filter(Boolean).length,1);const job=claims.find(Boolean)!.job;
  await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);
  assert.equal(await control.heartbeat(job.owner,job),false);
  await control.tick();assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
  await assert.rejects(control.complete(job,capsule(),{},{}),/stale_publication/);
  assert.equal((await control.runtime(db,r.id)).current_session,null);
  await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  await workOnce(control,config,randomUUID());assert.ok((await control.runtime(db,r.id)).current_session);
});

test('revocation during a job fences publication and never restores revoked credentials',async()=>{
  const r=await verify(await runtime());await control.setState(admin,r.id,'enabled');
  await control.enqueue(admin,r.id,'collect',null,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
  await control.revoke(admin,r.id,r.current_session!);
  assert.equal(await control.heartbeat(c.job.owner,c.job),false);
  await assert.rejects(control.complete(c.job,capsule(),{},{}),/stale_publication/);
  await control.fail(c.job,'collection_cancelled');
  const next=await control.runtime(db,r.id);assert.equal(next.current_session,null);assert.equal(next.health,'needs_login');assert.equal(next.desired_state,'paused');
});

test('concurrent scheduler passes deduplicate, survive restart, and pause cancels queued checks',async()=>{
  const r=await verify(await runtime());await control.setState(admin,r.id,'enabled');
  await db.query("UPDATE runtimes SET next_check_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[r.id]);
  await Promise.all([control.tick(),new Control(db,blobs,true).tick(),control.tick()]);
  const count=(await db.query("SELECT count(*)::int AS n FROM jobs WHERE runtime_id=$1 AND state='queued'",[r.id])).rows[0].n;assert.equal(count,1);
  await control.setState(admin,r.id,'paused');assert.equal((await control.detail(admin,r.id)).jobs[0].state,'cancelled');
});

test('cancellation during verification cannot publish; candidate remains available',async()=>{
  const r=await runtime(), s=await control.import(admin,r.id,capsule());const job=await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  const c=await control.claim(randomUUID());assert.ok(c);await control.cancel(admin,r.id,job.id);
  await assert.rejects(control.complete(c.job,capsule(),{},{}),/stale_publication/);
  await control.fail(c.job,'collection_cancelled');assert.equal((await db.query('SELECT state FROM sessions WHERE id=$1',[s.id])).rows[0].state,'candidate');
});

test('main targets are paused with honest readiness and synthetic cannot be main',async()=>{
  for(const site of ['lenovo','threatlocker','rocketcyber'] as const){
    const r=await control.create({tenant:'fixture',site,accountRef:'primary',label:site,tier:'main'});
    assert.equal(r.desired_state,'paused');assert.equal(r.current_session,null);assert.equal(r.renewal_capability,site==='lenovo'?'unverified':'unknown');
    await assert.rejects(control.setState(admin,r.id,'enabled'),/verified_session_required/);
  }
  await assert.rejects(control.create({tenant:'fixture',site:'synthetic',accountRef:'primary',label:'Invalid',tier:'main'}),/synthetic_disabled/);
});

test('session upload atomically queues reconnect, retries idempotently and preserves an accepted session on failure',async()=>{
  let r=await verify(await runtime());
  const original=r.current_session,value=capsule(),key=randomUUID();
  await assert.rejects(uploadSession(control,viewer,r.id,value,key),/forbidden/);
  await assert.rejects(uploadSession(control,{...admin,tenant:'other'},r.id,value,key),/not_found/);
  await assert.rejects(uploadSession(control,admin,r.id,capsule(true,new Date(Date.now()-1000).toISOString()),key),/session_expired/);
  assert.equal((await control.runtime(db,r.id)).next_version,r.next_version);
  const uploaded=await uploadSession(control,admin,r.id,value,key);
  assert.equal(uploaded.job.state,'queued');assert.equal(uploaded.session.state,'candidate');
  assert.equal((await control.runtime(db,r.id)).current_session,original);
  const retried=await uploadSession(control,admin,r.id,value,key);
  assert.equal(retried.job.id,uploaded.job.id);assert.equal(retried.session.id,uploaded.session.id);
  await assert.rejects(uploadSession(control,admin,r.id,capsule(false),key),/idempotency_conflict/);
  const beforeBusy=(await control.detail(admin,r.id)).sessions.length;
  await assert.rejects(uploadSession(control,admin,r.id,value,randomUUID()),/runtime_busy/);
  assert.equal((await control.detail(admin,r.id)).sessions.length,beforeBusy);
  await workOnce(control,config,randomUUID());
  r=await control.runtime(db,r.id);assert.notEqual(r.current_session,original);assert.equal(r.desired_state,'paused');
  assert.equal((await uploadSession(control,admin,r.id,value,key)).job.state,'succeeded');
  const accepted=r.current_session,result=r.result_blob;
  const invalid=await uploadSession(control,admin,r.id,capsule(false),randomUUID());
  await workOnce(control,config,randomUUID());
  const failed=await control.detail(admin,r.id);
  assert.equal(failed.jobs.find(j=>j.id===invalid.job.id).reason,'authentication_required');
  assert.equal((await control.runtime(db,r.id)).current_session,accepted);
  assert.equal((await control.runtime(db,r.id)).result_blob,result);
  assert.equal(failed.events.some(e=>e.kind==='session_reconnect_requested'&&e.job_id===invalid.job.id),true);
  await control.setState(admin,r.id,'disabled');
  await assert.rejects(uploadSession(control,admin,r.id,value,randomUUID()),/runtime_disabled/);
});

test('all provider upload APIs scope broad captures before encrypted staging and preserve verifier gating',async()=>{
  const token='invented-upload-admin',apiConfig={...config,users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')}]},server=api(apiConfig,control);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+(server.address() as AddressInfo).port;apiConfig.origin=url;
  try{
    const login=await fetch(url+'/api/login',{method:'POST',headers:{Origin:url,'Content-Type':'application/json'},body:JSON.stringify({token})});
    const me=await login.json() as {csrf:string};
    assert.equal(login.status,200);
    const headers={Origin:url,'Content-Type':'application/json',Cookie:login.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':me.csrf};
    for(const [site,fixture] of Object.entries(uploadFixtures)){
      const raw=fixture.raw(),value=broadenCapture(raw),key=randomUUID();
      if(site==='kaseyaone'){
        const entry=value.storage[0].localStorage.find((p:any)=>p.name==='auth_data');
        const data=JSON.parse(entry.value);data.refreshToken+='-'+randomUUID();entry.value=JSON.stringify(data);
        const c=await auth.create(admin,'Broad KaseyaOne upload',{...k1FixtureConfig,organizationId:randomUUID()});
        const response=await fetch(url+`/api/connections/${c.id}/session-upload`,{method:'POST',headers,body:JSON.stringify({session:value})});
        assert.equal(response.status,202);const job=await response.json() as {id:string};
        const saved=(await db.query('SELECT s.* FROM auth_sessions s JOIN auth_jobs j ON j.session_id=s.id WHERE j.id=$1',[job.id])).rows[0];
        assert.ok(!JSON.stringify(blobs.get(await auth.connection(db,c.id),saved.blob_id,'session')).includes('discard-me'));
        assert.equal((await auth.connection(db,c.id)).current_session,null);
        await new SessionManager(control).cancel(admin,'connection',c.id,job.id);continue;
      }
      const r=await control.create({tenant:admin.tenant,site:site as Runtime['site'],tier:'main',accountRef:randomUUID(),label:'Broad '+site,config:fixture.config});
      const response=await fetch(url+`/api/runtimes/${r.id}/session-upload`,{method:'POST',headers,body:JSON.stringify({session:value,idempotencyKey:key})});
      assert.equal(response.status,202,site);const uploaded=await response.json() as {job:{id:string};session:{id:string}};
      const saved=(await db.query('SELECT * FROM sessions WHERE id=$1',[uploaded.session.id])).rows[0];
      const capsule=blobs.get(r,saved.blob_id,'session');
      assert.deepEqual(capsule,validateCandidate(r,fixture.config,raw,false).value);
      assert.equal((await control.runtime(db,r.id)).current_session,null);
      assert.equal(saved.state,'candidate');
      value.warnings=['different ignored metadata'];value.cookies.at(-1).value='another ignored value';
      assert.equal((await uploadSession(control,admin,r.id,value,key)).job.id,uploaded.job.id);
      value.cookies[0].value+='changed';
      await assert.rejects(uploadSession(control,admin,r.id,value,key),/idempotency_conflict/);
      await control.cancel(admin,r.id,uploaded.job.id);
      const staged=await control.import(admin,r.id,broadenCapture(raw));
      assert.equal(staged.state,'candidate');
    }
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('an EDR import with an unresolved principal cannot publish',async()=>{
  const fixture=uploadFixtures.infocyte,r=await control.create({tenant:admin.tenant,site:'infocyte',tier:'main',accountRef:randomUUID(),label:'Pending EDR identity',config:fixture.config});
  const raw=fixture.raw(),uploaded=await uploadSession(control,admin,r.id,broadenCapture(raw),randomUUID());
  const claimed=await control.claim(randomUUID());assert.equal(claimed?.job.id,uploaded.job.id);
  const pending=validateCandidate(r,fixture.config,raw,false).value;
  await assert.rejects(control.complete(claimed!.job,pending,{},{}),/account_mismatch/);
  assert.equal((await control.runtime(db,r.id)).current_session,null);
  await control.fail(claimed!.job,'account_mismatch');
});

test('concurrent uploads queue one reconnect and replacing a trial stops its old session lineage',async()=>{
  const r=await verify(await runtime(),capsule(true,null));
  const results=await Promise.allSettled([uploadSession(control,admin,r.id,capsule(),randomUUID()),uploadSession(control,admin,r.id,capsule(),randomUUID())]);
  assert.equal(results.filter(v=>v.status==='fulfilled').length,1);
  const rejected=results.find(v=>v.status==='rejected');assert.ok(rejected&&rejected.status==='rejected');assert.match(rejected.reason.message,/runtime_busy/);
  const queued=(await control.detail(admin,r.id)).jobs.find(j=>j.state==='queued');assert.ok(queued);await control.cancel(admin,r.id,queued.id);
  const trial=await control.startContinuity(admin,r.id,24);
  const uploaded=await uploadSession(control,admin,r.id,capsule(),randomUUID());
  assert.equal(uploaded.job.state,'queued');
  const ended=(await db.query('SELECT status,reason FROM continuity_trials WHERE id=$1',[trial.id])).rows[0];
  assert.equal(ended.status,'inconclusive');assert.equal(ended.reason,'new_session_imported');
  assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
  await control.cancel(admin,r.id,uploaded.job.id);
});

test('API enforces login, origin, CSRF, roles and tenant scope without leaking session values',async()=>{
  const r=await runtime(), token='invented-test-admin-token', viewerToken='invented-test-viewer-token';
  const apiConfig={...config,users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')},{...viewer,tokenHash:createHash('sha256').update(viewerToken).digest('hex')}]};
  const server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  apiConfig.origin=url;
  const headers={Origin:url,'Content-Type':'application/json'};
  try{
    assert.equal((await fetch(url+'/api/runtimes',{headers})).status,401);
    assert.equal((await fetch(url+'/api/login',{method:'POST',headers:{...headers,Origin:'http://evil.invalid'},body:JSON.stringify({token})})).status,403);
    const login=await fetch(url+'/api/login',{method:'POST',headers,body:JSON.stringify({token})});assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie')!.split(';')[0], csrf=(await login.json()).csrf;
    const auth={...headers,Cookie:cookie,'X-CSRF-Token':csrf};
    assert.equal((await fetch(url+`/api/runtimes/${r.id}/sessions`,{method:'POST',headers:{...auth,'X-CSRF-Token':'wrong'},body:JSON.stringify({session:capsule()})})).status,403);
    const imported=await fetch(url+`/api/runtimes/${r.id}/sessions`,{method:'POST',headers:auth,body:JSON.stringify({session:capsule()})});assert.equal(imported.status,201);
    const info=await fetch(url+`/api/runtimes/${r.id}`,{headers:auth});const text=await info.text();assert.ok(!text.includes('fixture-cookie-only'));assert.ok(!text.includes('invented-account'));assert.ok(!text.includes('blob_id'));
    const other=await runtime('other-tenant');assert.equal((await fetch(url+`/api/runtimes/${other.id}`,{headers:auth})).status,404);
    const vlogin=await fetch(url+'/api/login',{method:'POST',headers,body:JSON.stringify({token:viewerToken})});
    const vauth={...headers,Cookie:vlogin.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':(await vlogin.json()).csrf};
    assert.equal((await fetch(url+`/api/runtimes/${r.id}/sessions`,{method:'POST',headers:vauth,body:JSON.stringify({session:capsule()})})).status,403);
    const uploadBody=JSON.stringify({session:capsule(),idempotencyKey:randomUUID()});
    assert.equal((await fetch(url+`/api/runtimes/${r.id}/session-upload`,{method:'POST',headers:vauth,body:uploadBody})).status,403);
    assert.equal((await fetch(url+`/api/runtimes/${r.id}/session-upload`,{method:'POST',headers:{...auth,'X-CSRF-Token':'wrong'},body:uploadBody})).status,403);
    assert.equal((await fetch(url+`/api/runtimes/${other.id}/session-upload`,{method:'POST',headers:auth,body:uploadBody})).status,404);
    const reconnect=await fetch(url+`/api/runtimes/${r.id}/session-upload`,{method:'POST',headers:auth,body:uploadBody});assert.equal(reconnect.status,202);
    const receiptText=await reconnect.text();assert.ok(!receiptText.includes('fixture-cookie-only'));assert.ok(!receiptText.includes('invented-account'));
    const receipt=JSON.parse(receiptText);assert.equal(receipt.job.state,'queued');await control.cancel(admin,r.id,receipt.job.id);
    const managed=await fetch(url+'/api/session-manager',{headers:auth});assert.equal(managed.status,200);assert.ok(!(await managed.text()).includes('fixture-cookie-only'));
    const policyUrl=url+`/api/session-manager/runtime/${r.id}/policy`,policyBody=JSON.stringify({enabled:false,intervalSeconds:300});
    assert.equal((await fetch(policyUrl,{method:'POST',headers:vauth,body:policyBody})).status,403);
    assert.equal((await fetch(policyUrl,{method:'POST',headers:{...auth,'X-CSRF-Token':'wrong'},body:policyBody})).status,403);
    assert.equal((await fetch(policyUrl,{method:'POST',headers:auth,body:policyBody})).status,200);
    assert.equal((await fetch(policyUrl,{method:'POST',headers:auth,body:JSON.stringify({enabled:false,intervalSeconds:300,endpoint:'http://unrelated.invalid/mcp'})})).status,400);
    assert.equal((await fetch(url+`/api/session-manager/runtime/${other.id}`,{headers:auth})).status,404);
    assert.equal((await fetch(url+`/api/runtimes/${r.id}/jobs`,{method:'POST',headers:auth,body:JSON.stringify({kind:'shell',idempotencyKey:randomUUID(),command:'invalid'})})).status,400);
    assert.equal((await fetch(url+'/',{headers})).headers.get('content-security-policy')?.includes("frame-ancestors 'none'"),true);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('blob failure before commit rolls back metadata and accepted pointer',async()=>{
  const r=await verify(await runtime()), candidate=await control.import(admin,r.id,capsule());
  await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
  const versionBefore=(await control.runtime(db,r.id)).next_version;
  const original=blobs.put;
  blobs.put=function(runtime,id,kind,value){if(kind==='result')throw new Error('injected_store_failure');return original.call(this,runtime,id,kind,value);};
  try {await assert.rejects(control.complete(c.job,capsule(),{},{}),/injected_store_failure/);}finally{blobs.put=original;}
  const next=await control.runtime(db,r.id);assert.equal(next.current_session,r.current_session);assert.equal(next.next_version,versionBefore);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM sessions WHERE runtime_id=$1 AND state='verified'",[r.id])).rows[0].n,1);
  await control.fail(c.job,'storage_error');
});

test('queue deadline prevents claiming, and three transport failures stop automatic work',async()=>{
  const r=await verify(await runtime());await control.setState(admin,r.id,'enabled');
  const j=await control.enqueue(admin,r.id,'collect',null,randomUUID());
  await db.query("UPDATE jobs SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",[j.id]);
  assert.equal(await control.claim(randomUUID()),null);
  for(let n=0;n<3;n++){
    await control.enqueue(admin,r.id,'collect',null,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);await control.fail(c.job,'network_error');
  }
  const next=await control.runtime(db,r.id);assert.equal(next.desired_state,'paused');assert.equal(next.next_check_at,null);assert.equal(next.current_session,r.current_session);
});

test('Lenovo bridge uses a private per-job key, carries history and cleans up on success or failure (mock runner)',async()=>{
  const r=await control.create({tenant:'fixture',accountRef:randomUUID(),site:'lenovo',label:'Fixture Lenovo',tier:'test',config:{schema:1,customerId:'invented-customer',timezone:'America/Chicago'}});
  const session={schema:1,capturedAt:new Date().toISOString(),baseline:{customerId:'invented-customer'},locale:'en-US',timezone:'America/Chicago',storageState:{cookies:[],origins:[]},sessionStorage:{origin:'https://account.lenovo.com',values:{}}};
  const candidate=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
  const snapshot:Snapshot={schemaVersion:'lenovo_orders.v1',connectorVersion:'0.3.0',origin:'live_private',accountBinding:digest(['lenovo_pro_us','invented-customer']),runId:randomUUID(),startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),scope:{kind:'placed_date',dateFrom:'2026-07-25',dateTo:'2026-10-22',days:90,timezone:'America/Chicago'},coverage:{complete:true,ordersListed:0,ordersCollected:0,listPages:2,listPasses:2},orders:[]};
  const output=await lenovo(control,config,c.runtime,c.job,session,new AbortController().signal,async(_root,stage)=>{
    assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));
    assert.deepEqual(crypto.read(join(stage,'state/session-candidate.enc'),SESSION_CONTEXT),session);
    crypto.write(join(stage,'state/session.enc'),session,SESSION_CONTEXT);
    new SnapshotStore(join(stage,'data'),crypto).commit(snapshot);
    return {outcome:'success',renewal:{status:'not_attempted'}};
  });
  assert.equal(existsSync(join(workDir,c.job.id)),false);await control.complete(c.job,output.session,output.result,{evidence:'mock_runner'});
  const accepted=await control.runtime(db,r.id);await control.setState(admin,r.id,'enabled');
  await control.enqueue(admin,r.id,'collect',null,randomUUID());const next=await control.claim(randomUUID());assert.ok(next);
  await assert.rejects(lenovo(control,config,next.runtime,next.job,session,new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));
    assert.equal(new SnapshotStore(join(stage,'data'),crypto).last()?.runId,snapshot.runId);
    throw new Error('injected_runner_failure');
  }),/injected_runner_failure/);
  assert.equal(existsSync(join(workDir,next.job.id)),false);assert.equal((await control.runtime(db,r.id)).current_session,accepted.current_session);
  await control.fail(next.job,'network_error');await control.setState(admin,r.id,'paused');
});

test('Lenovo orders API returns only accepted scoped facts, including after a disconnect or failed read',async()=>{
  const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',label:'Invented Lenovo orders',tier:'test',config:lenovoFixtureConfig});
  assert.deepEqual(await control.orders(viewer,r.id),{snapshot:null});
  const session=lenovoFixtureSession(),candidate=await control.import(admin,r.id,session);
  await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const claim=await control.claim(randomUUID());assert.equal(claim?.runtime.id,r.id);
  const saved=lenovoFixtureSnapshot(1);Object.assign(saved,{secret:'must-not-expose'});Object.assign(saved.orders[0],{address:'must-not-expose'});
  await control.complete(claim!.job,session,saved,{complete:true,orderCount:1,lineCount:2});
  const accepted=await control.orders(viewer,r.id);assert.equal(accepted.snapshot?.orders.length,1);
  assert.ok(!JSON.stringify(accepted).includes('must-not-expose'));assert.ok(!JSON.stringify(accepted).includes('accountBinding'));
  await assert.rejects(control.orders({...viewer,runtimes:[]},r.id),/not_found/);await assert.rejects(control.orders({...viewer,tenant:'other'},r.id),/not_found/);
  await control.setState(admin,r.id,'enabled');await control.enqueue(admin,r.id,'collect',null,randomUUID());const failed=await control.claim(randomUUID());await control.fail(failed!.job,'network_error');
  assert.deepEqual(await control.orders(viewer,r.id),accepted);await control.revoke(admin,r.id,(await control.runtime(db,r.id)).current_session!);assert.deepEqual(await control.orders(viewer,r.id),accepted);
  const token='invented-order-viewer-token',apiConfig={...config,users:[{...viewer,tokenHash:createHash('sha256').update(token).digest('hex')}]};
  const server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));apiConfig.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try{
    const path=apiConfig.origin+`/api/runtimes/${r.id}/orders`;assert.equal((await fetch(path)).status,401);
    const login=await fetch(apiConfig.origin+'/api/login',{method:'POST',headers:{Origin:apiConfig.origin,'Content-Type':'application/json'},body:JSON.stringify({token})});
    const headers={Cookie:login.headers.get('set-cookie')!.split(';')[0]};const response=await fetch(path,{headers});assert.equal(response.status,200);assert.deepEqual(await response.json(),accepted);
    const other=await control.create({tenant:'other',accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Other Lenovo',config:lenovoFixtureConfig});assert.equal((await fetch(apiConfig.origin+`/api/runtimes/${other.id}/orders`,{headers})).status,404);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

if(process.env.RBA_BROWSER_TESTS==='1')test('browser drives complete import-to-collection flow with a synthetic provider',async()=>{
  const { spawn }=await import('node:child_process');
  const { resolve }=await import('node:path');
  const browserActor:Actor={...admin,tenant:'browser-fixture'};
  const lenovoRuntime=await control.create({tenant:browserActor.tenant,accountRef:'lenovo-orders',site:'lenovo',label:'Lenovo orders browser fixture',tier:'test',config:lenovoFixtureConfig});
  const lenovoSession=lenovoFixtureSession(),lenovoCandidate=await control.import(browserActor,lenovoRuntime.id,lenovoSession);
  await control.enqueue(browserActor,lenovoRuntime.id,'verify',lenovoCandidate.id,randomUUID());const lenovoClaim=await control.claim(randomUUID());assert.equal(lenovoClaim?.runtime.id,lenovoRuntime.id);
  await control.complete(lenovoClaim!.job,lenovoSession,lenovoFixtureSnapshot(),{evidence:'mock_runner',complete:true,orderCount:21,lineCount:22});
  // Browsing accepted orders is independent of whether a login remains connected.
  await control.revoke(browserActor,lenovoRuntime.id,(await control.runtime(db,lenovoRuntime.id)).current_session!);
  await control.create({tenant:browserActor.tenant,accountRef:'primary',site:'synthetic',label:'Browser fixture',tier:'test',config:{account:'invented-account'}});
  await control.create({tenant:browserActor.tenant,accountRef:'primary',site:'threatlocker',label:'ThreatLocker browser fixture',tier:'test'});
  await control.create({tenant:browserActor.tenant,accountRef:'primary',site:'rocketcyber',label:'RocketCyber browser fixture',tier:'test'});
  const {rcFixtureConfig,rcFixtureSession,rcFixturePage}=await import('../rocketcyber-fixtures.ts');
  const {rcPage}=await import('../../src/adapters/rocketcyber-contract.ts');
  let rocket=await control.create({tenant:browserActor.tenant,accountRef:'inventory',site:'rocketcyber',label:'RocketCyber inventory fixture',tier:'test',config:rcFixtureConfig});
  const session=rcFixtureSession(), imported=await control.import(browserActor,rocket.id,session);await control.enqueue(browserActor,rocket.id,'verify',imported.id,randomUUID());
  const claimed=(await control.claim(randomUUID()))!;assert.equal(claimed.runtime.id,rocket.id);
  const at=new Date().toISOString();
  await control.complete(claimed.job,session,{schema:1,kind:'rocketcyber_inventory',runId:randomUUID(),accountId:rcFixtureConfig.accountId,complete:true,startedAt:at,finishedAt:at,devices:rcPage(rcFixturePage(1,26),rcFixtureConfig,1).devices},{evidence:'mock_runner',complete:true,deviceCount:26});
  // Retained inventory must not imply that a Main login is connected or healthy.
  await db.query("UPDATE runtimes SET current_session=NULL,last_verified_at=NULL,health='unknown' WHERE id=$1",[rocket.id]);
  const history=(await control.overview(browserActor)).runtimes.find(r=>r.id===rocket.id);
  assert.equal(history.has_result,true);assert.equal(history.current_session,null);assert.equal(history.effective_health,'unknown');
  const browserAuth=new AuthConnections(control),shared=await browserAuth.create(browserActor,'KaseyaOne browser fixture',k1FixtureConfig);
  await browserAuth.upload(browserActor,shared.id,k1FixtureSession());const rootClaim=await browserAuth.claim(randomUUID());assert.ok(rootClaim);await browserAuth.finish(rootClaim.job,{session:k1FixtureSession(),refreshed:true});
  const edr=await control.create({tenant:browserActor.tenant,accountRef:'edr',site:'infocyte',label:'Datto EDR browser fixture',tier:'test',config:edrFixtureConfig});
  const edrCandidate=await control.import(browserActor,edr.id,edrFixtureSession());await control.enqueue(browserActor,edr.id,'verify',edrCandidate.id,randomUUID());const edrClaim=await control.claim(randomUUID());assert.equal(edrClaim?.runtime.id,edr.id);
  const edrInventory=await edrCollect(edrFixtureConfig,async path=>edrFixtureRead(path),edrFixtureUser.id,new AbortController().signal);
  await control.complete(edrClaim!.job,edrFixtureSession(),{schema:1,kind:'infocyte_inventory',origin:edrFixtureConfig.origin,userId:edrFixtureUser.id,startedAt:at,finishedAt:at,complete:true,...edrInventory},{evidence:'mock_runner',complete:true,deviceCount:101});await browserAuth.link(browserActor,edr.id,shared.id);
  const ad=await control.create({tenant:browserActor.tenant,accountRef:'autodesk',site:'autodesk',label:'Autodesk browser fixture',tier:'test',config:adFixtureConfig});
  const adSession=adFixtureRefreshSession(3600,'invented-browser-refresh-token-000000000'),adCandidate=await control.import(browserActor,ad.id,adSession);await control.enqueue(browserActor,ad.id,'verify',adCandidate.id,randomUUID());
  const adClaim=await control.claim(randomUUID());assert.equal(adClaim?.runtime.id,ad.id);
  const adResult=await adCollect(adFixtureConfig,async url=>adFixtureRead(url),adFixtureUserId,new AbortController().signal);
  await control.complete(adClaim!.job,adSession,adResult,{evidence:'mock_runner',complete:true,userCount:101,productCount:1,assignmentCount:2});
  const {AD_ACTION,adReadActionSafety}=await import('../../src/adapters/autodesk-action-contract.ts');
  const {adActionFixtureRead}=await import('../autodesk-action-fixtures.ts');
  const adActionInput={firstName:'Example',lastName:'Person',email:'example-autodesk-action@example.invalid',role:'user' as const,license:null};
  const adBrowserActions=new Actions(control);
  await adBrowserActions.prepare(browserActor,ad.id,AD_ACTION,adActionInput,randomUUID());
  const adActionClaim=await control.claim(randomUUID());assert.ok(adActionClaim);assert.equal(adActionClaim.runtime.id,ad.id);
  const adSafety=await adReadActionSafety(adFixtureConfig,adActionInput,async url=>adActionFixtureRead(url),new AbortController().signal);
  await adBrowserActions.stage(adActionClaim.job,adResult,undefined,adSafety);
  await control.complete(adActionClaim.job,adSession,adResult,{evidence:'mock_runner',complete:true,actionPhase:'preview'});
  const bb=await control.create({tenant:browserActor.tenant,accountRef:'bluebeam',site:'bluebeam',label:'Bluebeam browser fixture',tier:'test',config:bbFixtureConfig});
  const bbSession=bbFixtureSession(3600,'invented-browser-bluebeam-refresh-token'),bbCandidate=await control.import(browserActor,bb.id,bbSession);await control.enqueue(browserActor,bb.id,'verify',bbCandidate.id,randomUUID());const bbClaim=await control.claim(randomUUID());assert.equal(bbClaim?.runtime.id,bb.id);
  await control.complete(bbClaim!.job,bbSession,await bbResult(),{evidence:'mock_runner',complete:true,userCount:101,licenseCount:1,assignmentCount:2,renewalCount:1});
  const browserActions=new Actions(control),prepared=await browserActions.prepare(browserActor,bb.id,BB_ACTION,{firstName:'Example',lastName:'Person',email:'example-action@example.invalid',role:'user',license:null},randomUUID()),actionClaim=await control.claim(randomUUID());assert.ok(actionClaim);assert.equal(actionClaim.runtime.id,bb.id);
  await browserActions.stage(actionClaim.job,await bbResult());await control.complete(actionClaim.job,bbSession,await bbResult(),{evidence:'mock_runner',complete:true,actionPhase:'preview'});
  const {Integrations}=await import('../../src/orchestrator/integrations.ts');const uiIntegrations=new Integrations(control);
  await uiIntegrations.createToken(browserActor,{label:'Older active browser key',ownerIds:null,permissions:['status:read']});
  for(let n=0;n<101;n++){const k=await uiIntegrations.createToken(browserActor,{label:'Revoked browser key '+n,ownerIds:null,permissions:['status:read']});await uiIntegrations.revokeToken(browserActor,k.id);}
  // Invented durable history: the older uncertain action must keep its recovery
  // control while the independent terminal history spans multiple pages.
  await db.query(`INSERT INTO runtime_actions(id,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,idempotency_key,state,phase,created_at)
    SELECT $2::uuid,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,($2::uuid)::text,'uncertain','execute',clock_timestamp()-interval '1 hour' FROM runtime_actions WHERE id=$1`,[prepared.id,randomUUID()]);
  for(let n=0;n<101;n++)await db.query(`INSERT INTO runtime_actions(id,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,idempotency_key,state,phase)
    SELECT $2::uuid,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,($2::uuid)::text,'cancelled','preview' FROM runtime_actions WHERE id=$1`,[prepared.id,randomUUID()]);
  const token='invented-browser-fixture-token';writeFileSync(join(root,'login-token'),token,{mode:0o600});
  const apiConfig={...config,users:[{...browserActor,tokenHash:createHash('sha256').update(token).digest('hex')}]};
  const server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  apiConfig.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const workerId=randomUUID();let working:Promise<boolean>|undefined;
  const timer=setInterval(()=>{if(!working)working=workOnce(control,config,workerId).finally(()=>{working=undefined;});},100);
  const repo=resolve(import.meta.dirname,'../..');
  try {
    const child=spawn('docker',['run','--rm','--init','--network','host','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',`seccomp=${repo}/seccomp-profile.json`,'--read-only','--tmpfs','/tmp:rw,nosuid,nodev,size=512m,mode=1777','--shm-size','512m','--pids-limit','256','--memory','2g','--cpus','2','--env','XDG_CONFIG_HOME=/tmp/pw-config','--env','XDG_CACHE_HOME=/tmp/pw-cache','--env',`RBA_UI_ORIGIN=${apiConfig.origin}`,'--mount',`type=bind,src=${repo},dst=/runner,readonly`,'--mount',`type=bind,src=${root}/login-token,dst=/credentials/login-token,readonly`,'--workdir','/runner','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','node','test/backend/ui-flow.mjs'],{stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',chunk=>{output+=chunk.toString();});child.stderr.on('data',chunk=>{output+=chunk.toString();});
    const code=await new Promise<number|null>((resolve,reject)=>{child.on('exit',resolve);child.on('error',reject);});
    assert.equal(code,0,output);assert.match(output,/PASS:/);
  }finally {clearInterval(timer);await working;await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('local cutover retains accepted history and idempotently stages an unverified candidate',async()=>{
  const { execFile }=await import('node:child_process');const { promisify }=await import('node:util');
  const legacy=join(root,'standalone');mkdirSync(legacy,{mode:0o700});
  for(const dir of ['credentials','state','data'])mkdirSync(join(legacy,dir),{mode:0o700});
  writeFileSync(join(legacy,'credentials/key.pem'),readFileSync(key),{mode:0o600});
  writeFileSync(join(legacy,'credentials/config.json'),JSON.stringify({schema:1,customerId:'invented-migration-account',timezone:'America/Chicago'}),{mode:0o600});
  const source=new EncryptedFiles(join(legacy,'credentials/key.pem'));
  source.write(join(legacy,'state/session.enc'),{schema:1,capturedAt:new Date().toISOString(),baseline:{customerId:'invented-migration-account'},locale:'en-US',timezone:'America/Chicago',storageState:{cookies:[],origins:[]},sessionStorage:{origin:'https://account.lenovo.com',values:{}}},SESSION_CONTEXT);
  const snapshot:Snapshot={schemaVersion:'lenovo_orders.v1',connectorVersion:'0.3.0',origin:'live_private',accountBinding:digest(['lenovo_pro_us','invented-migration-account']),runId:randomUUID(),startedAt:new Date().toISOString(),finishedAt:new Date().toISOString(),scope:{kind:'placed_date',dateFrom:'2026-07-25',dateTo:'2026-10-22',days:90,timezone:'America/Chicago'},coverage:{complete:true,ordersListed:0,ordersCollected:0,listPages:2,listPasses:2},orders:[]};
  new SnapshotStore(join(legacy,'data'),source).commit(snapshot);
  const settingsFile=join(root,'settings.json');writeFileSync(settingsFile,JSON.stringify({...config,users:[{...admin,tokenHash:'0'.repeat(64)}]}),{mode:0o600});
  const command=new URL('../../src/orchestrator/admin.ts',import.meta.url).pathname;
  for(let n=0;n<2;n++)await promisify(execFile)(process.execPath,[command,'--lenovo-private',legacy],{env:{...process.env,RBA_SETTINGS:settingsFile}});
  const r=(await db.query("SELECT * FROM runtimes WHERE tenant_id='default' AND site='lenovo'")).rows[0] as Runtime;
  assert.equal(r.current_session,null);assert.equal(r.desired_state,'paused');assert.equal(r.last_verified_at,null);assert.ok(r.result_blob);
  assert.equal((blobs.get(r,r.result_blob,'result') as Snapshot).runId,snapshot.runId);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sessions WHERE runtime_id=$1',[r.id])).rows[0].n,1);
});

if(process.env.RBA_BROWSER_TESTS==='1')test('expired worker cleanup removes only its labeled orphan container and stage',async()=>{
  const { execFile }=await import('node:child_process');const { promisify }=await import('node:util');const execute=promisify(execFile);
  const r=await runtime(), s=await control.import(admin,r.id,capsule());await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
  const stage=join(workDir,c.job.id);mkdirSync(stage,{mode:0o700});
  const name=`rba-cleanup-test-${randomUUID()}`;
  await execute('docker',['run','-d','--rm','--name',name,'--label',`rba.job-id=${c.job.id}`,'--network','none','--user',`${process.getuid!()}:${process.getgid!()}`,'--cap-drop','ALL','--security-opt','no-new-privileges','--read-only','mcr.microsoft.com/playwright:v1.64.1-noble@sha256:7852dc5a7d72f5fe458a597d690f6c42fbc8e9e26ddfa95f8e6ef552558d9bbf','node','-e','setTimeout(()=>{},60000)']);
  try {
    await cleanup(control,config);assert.equal(existsSync(stage),true);
    await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);
    await control.tick();await cleanup(control,config);assert.equal(existsSync(stage),false);
    const listed=await execute('docker',['ps','-aq','--filter',`name=${name}`]);assert.equal(listed.stdout.trim(),'');
    assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
  }finally {await execute('docker',['rm','-f',name]).catch(()=>{});}
});

test('ThreatLocker configured identity, encrypted import, adapter handoff and scoped inventory',async()=>{
  const {threatlocker}=await import('../../src/adapters/threatlocker.ts');
  const {TL_CONTEXT,TL_RESULT}=await import('../../src/adapters/threatlocker-contract.ts');
  const org=randomUUID(), c={schema:1,organizationId:org,organizationName:'Example organization',maxPages:100};
  let r=await control.create({tenant:'fixture',site:'threatlocker',accountRef:randomUUID(),label:'Example TL',tier:'test'});
  await assert.rejects(control.configure(viewer,r.id,c),/forbidden/);
  await assert.rejects(control.configure({...admin,tenant:'different'},r.id,c),/not_found/);
  await control.configure(admin,r.id,c);r=await control.runtime(db,r.id);
  await assert.rejects(control.configure(admin,r.id,c),/account_already_configured/);
  assert.equal(r.adapter_version,'threatlocker-inventory@0.1.0');assert.equal(r.desired_state,'paused');assert.equal(r.renewal_capability,'unsupported');
  const s={schema:1,capturedAt:new Date().toISOString(),organizationId:org,locale:'en-US',timezone:'UTC',storageState:{cookies:[{name:'ThreatLockerAuthorization',value:'private-fixture-cookie',domain:'.threatlocker.com',path:'/',expires:-1,httpOnly:true,secure:true}],origins:[]},sessionStorage:[]};
  await assert.rejects(control.import(admin,r.id,{...s,organizationId:randomUUID()}),/account_mismatch/);
  const imported=await control.import(admin,r.id,s);await control.enqueue(admin,r.id,'verify',imported.id,randomUUID());
  const claim=(await control.claim(randomUUID()))!;assert.equal(claim.runtime.id,r.id);
  const runId=randomUUID(),at=new Date().toISOString();
  const snapshot={schema:1,kind:'threatlocker_inventory',runId,organizationId:org,complete:true,startedAt:at,finishedAt:at,devices:[{id:randomUUID(),organizationId:org,hostname:'EXAMPLE-ONE',group:'Example',operatingSystem:'Example OS',agentVersion:'1',mode:'Secure',lastCheckin:at,maintenanceEnd:null,secret:'not-visible'}],secret:'not-visible'};
  const result=await threatlocker(control,config,r,claim.job,s,new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));
    assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    assert.deepEqual(crypto.read(join(stage,'state/session-candidate.enc'),TL_CONTEXT),s);
    crypto.write(join(stage,'state/session.enc'),s,TL_CONTEXT);crypto.write(join(stage,'data/inventory.enc'),snapshot,TL_RESULT);return {outcome:'success'};
  });
  assert.equal(existsSync(join(workDir,claim.job.id)),false);await control.complete(claim.job,result.session,result.result,result.summary);
  const view=await control.inventory(viewer,r.id);assert.equal((view.snapshot&&'devices' in view.snapshot?view.snapshot.devices.length:undefined),1);assert.ok(!JSON.stringify(view).includes('not-visible'));assert.ok(!JSON.stringify(view).includes('private-fixture-cookie'));
  await assert.rejects(control.inventory({...viewer,runtimes:[]},r.id),/not_found/);
  await control.setState(admin,r.id,'enabled');await assert.rejects(control.enqueue(admin,r.id,'renew',null,randomUUID()),/renewal_unvalidated/);await control.setState(admin,r.id,'paused');
  const accepted=await control.runtime(db,r.id),replacement=await control.import(admin,r.id,s);await control.enqueue(admin,r.id,'verify',replacement.id,randomUUID());const failed=(await control.claim(randomUUID()))!;
  await assert.rejects(threatlocker(control,config,accepted,failed.job,s,new AbortController().signal,async()=>{throw new Error('fixture_failure');}));
  assert.equal(existsSync(join(workDir,failed.job.id)),false);await control.fail(failed.job,'incomplete_scope');
  assert.equal((await control.runtime(db,r.id)).current_session,accepted.current_session);assert.equal((await control.runtime(db,r.id)).result_blob,accepted.result_blob);
});

test('RocketCyber binds account, isolates the runner, publishes minimal inventory and preserves accepted state on failure',async()=>{
  const {rocketcyber}=await import('../../src/adapters/rocketcyber.ts');
  const {RC_CONTEXT,RC_RESULT,rcPage}=await import('../../src/adapters/rocketcyber-contract.ts');
  const {rcFixtureConfig:c,rcFixtureSession,rcFixturePage}=await import('../rocketcyber-fixtures.ts');
  let r=await control.create({tenant:'fixture',site:'rocketcyber',accountRef:randomUUID(),label:'Invented RocketCyber',tier:'test'});
  await assert.rejects(control.configure(viewer,r.id,c),/forbidden/);
  await assert.rejects(control.configure({...admin,tenant:'different'},r.id,c),/not_found/);
  await assert.rejects(control.configure(admin,r.id,{...c,url:'https://evil.invalid'}),/configuration_invalid/);
  await control.configure(admin,r.id,c);r=await control.runtime(db,r.id);assert.equal(r.adapter_version,'rocketcyber-inventory@0.1.0');assert.equal(r.renewal_capability,'unverified');assert.equal(r.desired_state,'paused');
  await assert.rejects(control.configure(admin,r.id,c),/account_already_configured/);
  const session=rcFixtureSession();await assert.rejects(control.import(admin,r.id,{...session,accountId:'99999'}),/account_mismatch/);
  const s=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const claimed=(await control.claim(randomUUID()))!;assert.equal(claimed.runtime.id,r.id);
  const at=new Date().toISOString(),snapshot={schema:1,kind:'rocketcyber_inventory',runId:randomUUID(),accountId:c.accountId,complete:true,startedAt:at,finishedAt:at,devices:rcPage(rcFixturePage(1,1),c,1).devices,secret:'not-visible'};
  const output=await rocketcyber(control,config,r,claimed.job,session,new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    assert.deepEqual(crypto.read(join(stage,'state/session-candidate.enc'),RC_CONTEXT),session);
    assert.ok(!existsSync(join(stage,'credentials/settings.json')));crypto.write(join(stage,'state/session.enc'),session,RC_CONTEXT);crypto.write(join(stage,'data/inventory.enc'),snapshot,RC_RESULT);return {outcome:'success'};
  });
  assert.equal(existsSync(join(workDir,claimed.job.id)),false);await control.complete(claimed.job,output.session,output.result,{...output.summary,evidence:'mock_runner'});
  const inventory=await control.inventory(viewer,r.id);assert.equal((inventory.snapshot&&'devices' in inventory.snapshot?inventory.snapshot.devices.length:undefined),1);assert.ok(!JSON.stringify(inventory).includes('not-visible'));assert.ok(!JSON.stringify(inventory).includes('invented-cookie'));
  await assert.rejects(control.inventory({...viewer,runtimes:[]},r.id),/not_found/);
  const accepted=await control.runtime(db,r.id),replacement=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',replacement.id,randomUUID());const failed=(await control.claim(randomUUID()))!;
  await assert.rejects(rocketcyber(control,config,accepted,failed.job,session,new AbortController().signal,async()=>{throw Error('injected_failure');}));
  await control.fail(failed.job,'incomplete_scope');assert.equal(existsSync(join(workDir,failed.job.id)),false);const after=await control.runtime(db,r.id);assert.equal(after.current_session,accepted.current_session);assert.equal(after.result_blob,accepted.result_blob);
  await control.setState(admin,r.id,'enabled');await assert.rejects(control.enqueue(admin,r.id,'renew',null,randomUUID()),/renewal_unvalidated/);await control.setState(admin,r.id,'paused');
});

test('initial failed authentication reports needs login while failed replacement preserves an accepted session',async()=>{
  const r=await runtime(),s=await control.import(admin,r.id,capsule(false));await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  await workOnce(control,config,randomUUID());const failed=await control.runtime(db,r.id);
  assert.equal(failed.health,'needs_login');assert.equal(failed.current_session,null);assert.equal(failed.desired_state,'paused');
});

test('continuity trial is admin scoped, bounded, persistent and cancelled by pause or new import',async()=>{
  let r=await verify(await runtime(),capsule(true,null));
  await assert.rejects(control.startContinuity(viewer,r.id,24),/forbidden/);
  await assert.rejects(control.startContinuity({...admin,tenant:'elsewhere'},r.id,24),/not_found/);
  await assert.rejects(control.startContinuity(admin,r.id,1),/invalid_trial_duration/);
  const t=await control.startContinuity(admin,r.id,24);
  assert.equal(+t.hard_stop_at-+t.target_at,900000);assert.equal(t.status,'running');
  await assert.rejects(control.startContinuity(admin,r.id,24));
  const restarted=new Control(db,blobs,true);
  assert.equal((await restarted.detail(admin,r.id)).trials[0].status,'running');
  await restarted.setState(admin,r.id,'paused');
  assert.equal((await restarted.detail(admin,r.id)).trials[0].status,'stopped');
  await restarted.startContinuity(admin,r.id,72);
  await restarted.import(admin,r.id,capsule(true,null));
  assert.equal((await restarted.detail(admin,r.id)).trials[0].reason,'new_session_imported');
  assert.equal((await restarted.runtime(db,r.id)).desired_state,'paused');
});

test('archiving completed trials removes portal results while retaining evidence and protecting active trials',async()=>{
  const r=await verify(await runtime(),capsule(true,null));
  const t=await control.startContinuity(admin,r.id,24);
  await assert.rejects(control.archiveTrials(viewer,r.id),/forbidden/);
  await assert.rejects(control.archiveTrials({...admin,tenant:'another'},r.id),/not_found/);
  await assert.rejects(control.archiveTrials(admin,r.id),/continuity_still_running/);
  await control.setState(admin,r.id,'paused');
  const before=await control.runtime(db,r.id);
  assert.equal((await control.archiveTrials(admin,r.id)).archived,1);
  assert.equal((await control.archiveTrials(admin,r.id)).archived,0);
  assert.equal((await control.detail(admin,r.id)).trials.length,0);
  assert.equal((await control.overview(admin)).runtimes.find(v=>v.id===r.id).continuity,null);
  const stored=(await db.query('SELECT * FROM continuity_trials WHERE id=$1',[t.id])).rows[0];
  assert.ok(stored.archived_at);assert.equal(stored.status,'stopped');
  assert.equal((await control.runtime(db,r.id)).current_session,before.current_session);
  assert.equal((await control.runtime(db,r.id)).result_blob,before.result_blob);
});

test('continuity success follows accepted lineage and a complete read started after the target, without renewal',async()=>{
  let r=await verify(await runtime(),capsule(true,null));
  const t=await control.startContinuity(admin,r.id,24);
  // Compress elapsed time in this disposable fixture database only.
  await db.query("UPDATE continuity_trials SET started_at=clock_timestamp()-interval '25 hours',target_at=clock_timestamp()-interval '1 minute',hard_stop_at=clock_timestamp()+interval '14 minutes' WHERE id=$1",[t.id]);
  const queued=await control.enqueue(admin,r.id,'health',null,randomUUID()),claim=await control.claim(randomUUID());
  assert.equal(claim?.job.id,queued.id);assert.ok(claim);
  await control.complete(claim.job,capsule(true,null),{fixture:true},{evidence:'live_isolated',complete:true,renewalStatus:'unchanged'});
  const saved=(await control.detail(admin,r.id)).trials[0];
  assert.equal(saved.status,'passed');assert.equal(saved.successful_checks,1);
  r=await control.runtime(db,r.id);assert.equal(r.desired_state,'paused');assert.equal(r.next_check_at,null);
  assert.notEqual(r.renewal_capability,'validated');assert.notEqual(r.current_session,t.initial_session);
});

test('continuity records auth failure separately from transport failure and preserves accepted state',async()=>{
  for(const [reason,expected] of [['authentication_required','failed'],['source_unavailable','inconclusive']]){
    let r=await verify(await runtime(),capsule(true,null));const accepted=r.current_session;
    await control.startContinuity(admin,r.id,24);
    const q=await control.enqueue(admin,r.id,'health',null,randomUUID()),claim=await control.claim(randomUUID());assert.equal(claim?.job.id,q.id);assert.ok(claim);
    await control.fail(claim.job,reason,{stage:'authentication',authenticationHttpStatus:reason==='authentication_required'?403:503,providerBody:'private',cookie:'private'});
    assert.equal((await control.detail(admin,r.id)).trials[0].status,expected);
    assert.deepEqual((await control.detail(admin,r.id)).jobs[0].result,{stage:'authentication',authenticationHttpStatus:reason==='authentication_required'?403:503});
    r=await control.runtime(db,r.id);assert.equal(r.current_session,accepted);assert.equal(r.desired_state,'paused');
  }
});

test('missed observation window prevents dispatch after restart and duplicate ticks cannot restart the trial',async()=>{
  const r=await verify(await runtime(),capsule(true,null)),t=await control.startContinuity(admin,r.id,24);
  await db.query("UPDATE continuity_trials SET last_success_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[t.id]);
  await Promise.all([control.tick(),new Control(db,blobs,true).tick()]);
  assert.equal((await control.detail(admin,r.id)).trials[0].reason,'observation_gap');
  assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
  assert.equal((await db.query("SELECT 1 FROM jobs WHERE runtime_id=$1 AND state IN ('queued','running')",[r.id])).rowCount,0);
});

test('claim refuses a trial read after an observation gap even before the scheduler runs',async()=>{
  const r=await verify(await runtime(),capsule(true,null)),t=await control.startContinuity(admin,r.id,24);
  await control.enqueue(admin,r.id,'health',null,randomUUID());
  await db.query("UPDATE continuity_trials SET last_success_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[t.id]);
  assert.equal(await control.claim(randomUUID()),null);
  assert.equal((await control.detail(admin,r.id)).trials[0].status,'inconclusive');
  assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
});

// Shared authentication fixtures use the real database and mocked browser results.
import { AuthConnections } from '../../src/orchestrator/auth-connections.ts';
import { k1FixtureConfig,k1FixtureSession as baseK1Session,k1FixtureAuth as baseK1Auth } from '../kaseyaone-fixtures.ts';
import { rcFixtureConfig,rcFixtureSession,rcFixturePage } from '../rocketcyber-fixtures.ts';
import { rcPage } from '../../src/adapters/rocketcyber-contract.ts';
let k1Namespace=randomUUID();
beforeEach(()=>{k1Namespace=randomUUID();});
const k1FixtureAuth=(version=1)=>({...baseK1Auth(version),refreshToken:`invented-${k1Namespace}-${version}`});
const k1FixtureSession=(version=1)=>{const s=baseK1Session(version);s.storageState.origins[0].localStorage[0].value=JSON.stringify(k1FixtureAuth(version));return s;};
const auth=new AuthConnections(control);
async function connection(verified=true){
  const {id}=await auth.create(admin,'Invented shared login',{...k1FixtureConfig,organizationId:randomUUID()});
  if(verified){await auth.upload(admin,id,k1FixtureSession());const c=await auth.claim(randomUUID());assert.equal(c?.connection.id,id);await auth.finish(c!.job,{session:k1FixtureSession(),refreshed:true});}
  return auth.connection(db,id);
}
async function acceptedRocket(){
  let r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'rocketcyber',tier:'test',label:'Invented linked product',config:rcFixtureConfig});
  const s=await control.import(admin,r.id,rcFixtureSession());await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.equal(c?.runtime.id,r.id);
  const at=new Date().toISOString();await control.complete(c!.job,rcFixtureSession(),{schema:1,kind:'rocketcyber_inventory',runId:randomUUID(),accountId:rcFixtureConfig.accountId,complete:true,startedAt:at,finishedAt:at,devices:rcPage(rcFixturePage(1,1),rcFixtureConfig,1).devices},{complete:true,evidence:'mock_runner'});
  return control.runtime(db,r.id);
}
test('shared connections encrypt identity/state, deduplicate identity and enforce independent connection permissions',async()=>{
  const c=await connection(),r=await acceptedRocket();
  await assert.rejects(auth.create(admin,'Duplicate',auth.config(c)),/connection_already_exists/);
  await assert.rejects(auth.create(viewer,'Denied',k1FixtureConfig),/forbidden/);
  await assert.rejects(auth.upload(viewer,c.id,k1FixtureSession()),/forbidden/);
  await assert.rejects(auth.link({...admin,runtimes:[r.id]},r.id,c.id),/not_found/);
  await assert.rejects(auth.link({...admin,tenant:'other'},r.id,c.id),/not_found/);
  await auth.link(admin,r.id,c.id);
  assert.equal((await auth.linked({...viewer,runtimes:[r.id]},r.id)).label,c.label);
  assert.equal((await auth.list({...admin,runtimes:[r.id]})).length,0);
  await assert.rejects(auth.detail({...admin,runtimes:[r.id]},c.id),/not_found/);
  const publicDetail=await auth.detail(admin,c.id);assert.equal(publicDetail.links.length,1);
  assert.ok(!JSON.stringify(publicDetail).includes('invented-refresh'));
  assert.ok(!readFileSync(join(blobDir,c.config_blob+'.enc'),'utf8').includes(auth.config(c).userEmail));
  assert.throws(()=>blobs.get(r,c.config_blob,'config'));
  assert.equal((await auth.detail({...admin,runtimes:[c.id]},c.id)).links.length,0);
});
test('one KaseyaOne token owner excludes duplicate claims, uploads, and product jobs during recovery',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);
  const attempts=await Promise.allSettled([auth.recover(admin,r.id),auth.recover(admin,r.id)]);assert.equal(attempts.filter(v=>v.status==='fulfilled').length,1);
  await assert.rejects(uploadSession(control,admin,r.id,rcFixtureSession(),randomUUID()),/runtime_busy/);
  await assert.rejects(control.enqueue(admin,r.id,'verify',r.current_session,randomUUID()),/runtime_busy/);
  await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/connection_busy/);
  const claims=await Promise.all([auth.claim(randomUUID()),auth.claim(randomUUID())]);assert.equal(claims.filter(Boolean).length,1);
  const j=claims.find(Boolean)!.job;assert.equal(await auth.heartbeat(j),true);
  await auth.finish(j,{session:k1FixtureSession(),failure:'authentication_required'});
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  assert.equal((await auth.connection(db,c.id)).health,'healthy');
});
test('recovered product is only a candidate until its full verifier succeeds; rejected handoff retains rotated root',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await auth.recover(admin,r.id);
  const claim=await auth.claim(randomUUID());assert.ok(claim);
  const updated=k1FixtureSession();updated.storageState.origins[0].localStorage[0].value=JSON.stringify(k1FixtureAuth(2));
  const handoff=await auth.finish(claim.job,{session:updated,refreshed:true,product:rcFixtureSession()});assert.ok(handoff.verifierJobId);
  assert.notEqual((await auth.connection(db,c.id)).current_session,c.current_session);
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  const verify=await control.claim(randomUUID());assert.equal(verify?.job.id,handoff.verifierJobId);
  await control.fail(verify!.job,'account_mismatch');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  await auth.recover(admin,r.id);const malformed=await auth.claim(randomUUID());assert.ok(malformed);
  const before=(await auth.connection(db,c.id)).current_session;
  await auth.finish(malformed.job,{session:updated,refreshed:true,product:{invalid:true}});
  const after=await auth.connection(db,c.id);assert.notEqual(after.current_session,before);assert.equal(after.health,'healthy');
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  assert.equal((await auth.detail(admin,c.id)).jobs[0].reason,'product_verification_not_queued');
});
test('lost KaseyaOne lease quarantines uncertain refresh lineage and cannot affect working product health',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
  await db.query("UPDATE auth_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[claim.job.id]);
  assert.equal(await auth.heartbeat(claim.job),false);await auth.tick();
  await assert.rejects(auth.finish(claim.job,{session:k1FixtureSession()}),/stale_auth_job/);
  const after=await auth.connection(db,c.id);assert.equal(after.current_session,c.current_session);assert.equal(after.health,'needs_login');assert.equal(after.desired_state,'paused');
  assert.equal((await control.runtime(db,r.id)).health,'healthy');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  await assert.rejects(auth.check(admin,c.id),/authentication_required/);
  await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/refresh_lineage_retired/);
});
test('connection revocation and product pause fence recovery without revoking other product sessions',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await auth.recover(admin,r.id);let claim=await auth.claim(randomUUID());assert.ok(claim);
  await control.setState(admin,r.id,'paused');assert.equal(await auth.heartbeat(claim.job),false);
  await assert.rejects(auth.finish(claim.job,{session:k1FixtureSession(),product:rcFixtureSession()}),/stale_auth_job/);await auth.fail(claim.job,'collection_cancelled');
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/refresh_lineage_retired/);await auth.upload(admin,c.id,k1FixtureSession(3));claim=await auth.claim(randomUUID());await auth.finish(claim!.job,{session:k1FixtureSession(3)});
  await auth.recover(admin,r.id);claim=await auth.claim(randomUUID());await auth.revoke(admin,c.id);assert.equal(await auth.heartbeat(claim!.job),false);
  await assert.rejects(auth.finish(claim!.job,{session:k1FixtureSession(),product:rcFixtureSession()}),/stale_auth_job/);await auth.fail(claim!.job,'collection_cancelled');
  assert.equal((await control.runtime(db,r.id)).health,'healthy');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
});
test('shared health scheduler deduplicates and automatically attempts one recovery per failed product lineage',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await control.setState(admin,r.id,'enabled');await auth.state(admin,c.id,'enabled');
  await db.query("UPDATE runtimes SET health='needs_login',next_check_at=NULL WHERE id=$1",[r.id]);
  await Promise.all([auth.tick(),auth.tick()]);let claim=await auth.claim(randomUUID());assert.equal(claim?.job.kind,'recover');
  await auth.finish(claim!.job,{session:k1FixtureSession(),failure:'authentication_required'});
  await auth.tick();assert.equal(await auth.claim(randomUUID()),null);
  await db.query("UPDATE auth_connections SET next_check_at=clock_timestamp()-interval '1 minute' WHERE id=$1",[c.id]);
  await Promise.all([auth.tick(),auth.tick()]);claim=await auth.claim(randomUUID());assert.equal(claim?.job.kind,'health');
  await auth.finish(claim!.job,{session:k1FixtureSession(),refreshed:true});
  await control.setState(admin,r.id,'paused');await auth.state(admin,c.id,'paused');
});
test('KaseyaOne runner stages private per-job state and preserves a verified root checkpoint on product failure',async()=>{
  const {kaseyaone}=await import('../../src/adapters/kaseyaone.ts');const {K1_CONTEXT}=await import('../../src/adapters/kaseyaone-contract.ts');
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await auth.recover(admin,r.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
  const output=await kaseyaone(auth,config,claim.connection,claim.job,k1FixtureSession(),r,new AbortController().signal,async(_root,stage,owner,job)=>{
    assert.equal(owner.site,'kaseyaone');assert.equal(job.linkedRuntimeId,r.id);
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    assert.equal(k1FixtureConfig.userEmail,JSON.parse(readFileSync(join(stage,'credentials/config.json'),'utf8')).identity.userEmail);
    const s=crypto.read(join(stage,'state/session.enc'),K1_CONTEXT);crypto.write(join(stage,'state/checkpoint.enc'),{session:s,refreshed:true},K1_CONTEXT);throw Error('private-provider-details');
  });
  assert.equal(output.failure,'runner_unavailable');assert.equal(output.refreshed,true);assert.ok(output.session);assert.equal(existsSync(join(workDir,claim.job.id)),false);
  await auth.finish(claim.job,output);assert.equal((await auth.connection(db,c.id)).health,'healthy');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
});

test('KaseyaOne retries only finalized unsent transport failures, bounds attempts, and preserves enabled intent',async()=>{
 const c=await connection();await auth.state(admin,c.id,'enabled');
 for(let attempt=0;attempt<4;attempt++){
  if(attempt===0)await auth.check(admin,c.id);else{await db.query("UPDATE auth_connections SET next_check_at=clock_timestamp()-interval '1 second' WHERE id=$1",[c.id]);await Promise.all([auth.tick(),auth.tick()]);}
  const claim=await auth.claim(randomUUID());assert.equal(claim?.connection.id,c.id);
  await auth.finish(claim!.job,{failure:'network_error',issuance:{state:'unsent',finalized:true}});
  const state=await auth.connection(db,c.id);assert.equal(state.current_session,c.current_session);assert.equal(state.desired_state,'enabled');
  assert.equal(state.health,attempt<3?'retrying':'retry_exhausted');assert.equal(state.transient_failures,Math.min(attempt+1,3));
 }
 await auth.tick();assert.equal(await auth.claim(randomUUID()),null);await auth.state(admin,c.id,'paused');await auth.check(admin,c.id);const manual=await auth.claim(randomUUID());assert.ok(manual);await auth.finish(manual.job,{session:k1FixtureSession()});assert.equal((await auth.connection(db,c.id)).desired_state,'paused');
});
test('KaseyaOne diagnostics cannot authorize retry without finalized issuance evidence',async()=>{
 const c=await connection();await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
 await auth.finish(claim.job,{failure:'network_error',diagnostics:{refreshAttempted:false,refreshRequests:0},issuance:{state:'submitted',finalized:true}});
 assert.equal((await auth.connection(db,c.id)).health,'refresh_unknown');await assert.rejects(auth.check(admin,c.id),/authentication_required/);
 await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/refresh_lineage_retired/);
});
test('KaseyaOne preserves rotated credentials before identity verification and only retries the saved candidate after restart',async()=>{
 const c=await connection();await auth.state(admin,c.id,'enabled');await auth.check(admin,c.id);let claim=await auth.claim(randomUUID());assert.ok(claim);
 const receipt=randomUUID(),issuance={state:'response_saved' as const,finalized:true,status:200,body:JSON.stringify(k1FixtureAuth(2)),candidate:k1FixtureSession(2)};
 blobs.put(c,receipt,'session',issuance);await auth.finish(claim.job,{failure:'network_error',issuance,receiptBlob:receipt});
 const pending=await auth.connection(db,c.id);assert.equal(pending.current_session,c.current_session);assert.ok(pending.pending_session);assert.equal(pending.health,'retrying');
 assert.equal((await db.query('SELECT state FROM auth_sessions WHERE id=$1',[c.current_session])).rows[0].state,'superseded');
 assert.equal((await db.query('SELECT blob_id FROM auth_issuances WHERE job_id=$1',[claim.job.id])).rows[0].blob_id,receipt);
 await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/refresh_lineage_retired/);
 await db.query("UPDATE auth_sessions SET refresh_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[c.current_session]);assert.equal((await auth.list(admin)).find(v=>v.id===c.id).effective_health,'retrying');
 const restarted=new AuthConnections(control);await db.query("UPDATE auth_connections SET next_check_at=clock_timestamp()-interval '1 second' WHERE id=$1",[c.id]);await restarted.tick();claim=await restarted.claim(randomUUID());assert.equal(claim?.job.kind,'verify');assert.equal(claim?.job.session_id,pending.pending_session);
 await restarted.finish(claim!.job,{session:k1FixtureSession(2)});const accepted=await restarted.connection(db,c.id);assert.equal(accepted.health,'healthy');assert.equal(accepted.pending_session,null);assert.equal(accepted.transient_failures,0);assert.notEqual(accepted.current_session,c.current_session);await auth.state(admin,c.id,'paused');
});
test('KaseyaOne quarantines a pending candidate whose own refresh submission becomes uncertain',async()=>{
 const c=await connection();await auth.state(admin,c.id,'enabled');await auth.check(admin,c.id);let claim=await auth.claim(randomUUID());assert.ok(claim);
 await auth.finish(claim.job,{failure:'network_error',issuance:{state:'response_saved',finalized:true,status:200,candidate:k1FixtureSession(2)}});const pending=(await auth.connection(db,c.id)).pending_session;assert.ok(pending);
 await auth.check(admin,c.id);claim=await auth.claim(randomUUID());assert.equal(claim?.job.session_id,pending);
 await auth.finish(claim!.job,{failure:'network_error',issuance:{state:'submitted',finalized:true}});const blocked=await auth.connection(db,c.id);assert.equal(blocked.health,'refresh_unknown');assert.equal(blocked.pending_session,null);
 assert.equal((await db.query('SELECT state FROM auth_sessions WHERE id=$1',[pending])).rows[0].state,'rejected');await assert.rejects(auth.check(admin,c.id),/authentication_required/);await assert.rejects(auth.upload(admin,c.id,k1FixtureSession(2)),/refresh_lineage_retired/);await auth.state(admin,c.id,'paused');
});
test('KaseyaOne receipt retention cannot resurrect a revoked owner and paused transport recovery stays paused',async()=>{
 const c=await connection();await auth.check(admin,c.id);let claim=await auth.claim(randomUUID());assert.ok(claim);
 await auth.finish(claim.job,{failure:'network_error',issuance:{state:'unsent',finalized:true}});let state=await auth.connection(db,c.id);assert.equal(state.desired_state,'paused');assert.equal(state.next_check_at,null);
 await auth.check(admin,c.id);claim=await auth.claim(randomUUID());assert.ok(claim);
 const issuance={state:'response_saved' as const,finalized:true,status:200,body:'invented-retained-response',candidate:k1FixtureSession(2)};
 const receipt=await auth.archiveIssuance(claim.job.id,c.id,issuance);await auth.revoke(admin,c.id);
 await assert.rejects(auth.finish(claim.job,{failure:'network_error',issuance,receiptBlob:receipt}),/stale_auth_job/);await auth.fail(claim.job,'collection_cancelled');
 state=await auth.connection(db,c.id);assert.equal(state.current_session,null);assert.equal(state.pending_session,null);assert.equal(state.desired_state,'paused');assert.equal((await db.query('SELECT blob_id FROM auth_issuances WHERE job_id=$1',[claim.job.id])).rows[0].blob_id,receipt);
});
test('KaseyaOne archive failure retains the private job key until orphan receipts are durably saved',async()=>{
 const {K1_ISSUANCE}=await import('../../src/adapters/kaseyaone-contract.ts');const {kaseyaone}=await import('../../src/adapters/kaseyaone.ts');const c=await connection();await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
 const archive=auth.archiveIssuance;auth.archiveIssuance=async()=>{throw new Error('storage_error');};
 try{await assert.rejects(kaseyaone(auth,config,claim.connection,claim.job,k1FixtureSession(),undefined,new AbortController().signal,async(_root,stage)=>{const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));crypto.write(join(stage,'state/issuance.enc'),{state:'response_saved',finalized:true,status:200,body:'invented-private-response',candidate:k1FixtureSession(2)},K1_ISSUANCE);throw new ControlError('network_error');}),/storage_error/);}finally{auth.archiveIssuance=archive;}
 assert.equal(existsSync(join(workDir,claim.job.id,'credentials/key.pem')),true);await auth.fail(claim.job,'storage_error');await cleanup(control,config);
 assert.equal(existsSync(join(workDir,claim.job.id)),false);const saved=(await db.query('SELECT blob_id FROM auth_issuances WHERE job_id=$1',[claim.job.id])).rows[0];assert.ok(saved);assert.equal((blobs.get(c,saved.blob_id,'session') as {body:string}).body,'invented-private-response');
 assert.equal((await auth.connection(db,c.id)).health,'needs_login');await assert.rejects(auth.check(admin,c.id),/authentication_required/);
});
test('KaseyaOne never retries an unfinalized journal',async()=>{
 const c=await connection();await auth.state(admin,c.id,'enabled');await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
 await auth.finish(claim.job,{failure:'network_error',issuance:{state:'unsent',finalized:false}});assert.equal((await auth.connection(db,c.id)).health,'needs_login');await auth.state(admin,c.id,'paused');
});

const manager=new SessionManager(control,true),captures=new SessionCaptures(control,true);
test('Session Manager keeps upkeep independent of paused collection and one-off checks never enable schedules',async()=>{
  const r=await verify(await runtime());
  await assert.rejects(manager.policy(viewer,'runtime',r.id,true,300),/forbidden/);
  await assert.rejects(manager.policy(admin,'runtime',r.id,true,299),/invalid_policy/);
  await manager.check({...admin,role:'operator'},'runtime',r.id);let claim=await control.claim(randomUUID());assert.ok(claim);assert.equal(claim.job.purpose,'check');
  await control.complete(claim.job,capsule(),{},{});let saved=await control.runtime(db,r.id);
  assert.equal(saved.desired_state,'paused');assert.equal(saved.maintenance_enabled,false);assert.equal(saved.next_check_at,null);assert.equal(saved.next_session_check_at,null);
  await manager.policy(admin,'runtime',r.id,true,300,600);
  await db.query("UPDATE runtimes SET next_session_check_at=clock_timestamp()-interval '1 second' WHERE id=$1",[r.id]);
  await Promise.all([control.tick(),control.tick()]);claim=await control.claim(randomUUID());assert.ok(claim);assert.equal(claim.job.purpose,'session');
  await control.setState(admin,r.id,'paused');assert.equal(await control.heartbeat(claim.job.owner,claim.job),true);
  await control.complete(claim.job,capsule(),{},{});saved=await control.runtime(db,r.id);
  assert.equal(saved.desired_state,'paused');assert.equal(saved.maintenance_enabled,true);assert.equal(saved.next_check_at,null);assert.ok(saved.next_session_check_at);
  await assert.rejects(control.enqueue(admin,r.id,'collect',null,randomUUID()),/runtime_paused/);
  await assert.rejects(control.enqueue(admin,r.id,'renew',null,randomUUID()),/runtime_paused/);
  await manager.policy(admin,'runtime',r.id,false,300);assert.equal((await control.runtime(db,r.id)).next_session_check_at,null);
  await control.setState(admin,r.id,'disabled');await assert.rejects(manager.check(admin,'runtime',r.id),/runtime_disabled/);
});
test('pausing upkeep fences active publication and repeated transport failures stop both schedules',async()=>{
  const r=await verify(await runtime());await manager.policy(admin,'runtime',r.id,true,300);
  await db.query('UPDATE runtimes SET next_session_check_at=clock_timestamp() WHERE id=$1',[r.id]);await control.tick();const active=await control.claim(randomUUID());assert.ok(active);
  await manager.policy(admin,'runtime',r.id,false,300);assert.equal(await control.heartbeat(active.job.owner,active.job),false);
  await assert.rejects(control.complete(active.job,capsule(),{},{}),/stale_publication/);await control.fail(active.job,'collection_cancelled');
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  await manager.policy(admin,'runtime',r.id,true,300);
  for(let n=0;n<3;n++){
    await db.query('UPDATE runtimes SET next_session_check_at=clock_timestamp() WHERE id=$1',[r.id]);await control.tick();const claim=await control.claim(randomUUID());assert.ok(claim);await control.fail(claim.job,'network_error');
  }
  const saved=await control.runtime(db,r.id);assert.equal(saved.maintenance_enabled,false);assert.equal(saved.next_session_check_at,null);assert.equal(saved.current_session,r.current_session);
  await control.tick();assert.equal(await control.claim(randomUUID()),null);
});
test('Session Manager respects independently scoped owners and preserves honest deadlines and trial policy',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);
  const scoped={...admin,runtimes:[r.id]},summary=await manager.overview(scoped);assert.equal(summary.owners.length,1);assert.equal(summary.owners[0].kind,'runtime');
  assert.ok(!JSON.stringify(summary).includes('invented-refresh'));assert.ok(!JSON.stringify(summary).includes(auth.config(c).userEmail));
  await assert.rejects(manager.detail(scoped,'connection',c.id),/not_found/);await assert.rejects(manager.detail({...admin,tenant:'other'},'runtime',r.id),/not_found/);
  assert.equal(summary.retention,'retain_all');assert.equal(summary.notifications,'portal_incidents');
  await assert.rejects(manager.policy(admin,'connection',c.id,true,900),/invalid_policy/);
  await manager.policy(admin,'connection',c.id,true,600);assert.equal((await auth.connection(db,c.id)).health_interval_seconds,600);await manager.policy(admin,'connection',c.id,false,300);
  await db.query("UPDATE runtimes SET last_verified_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[r.id]);await assert.rejects(manager.policy(admin,'runtime',r.id,true,300),/fresh_verification_required/);
  const trial=await verify(await runtime(),capsule(true,null));await control.startContinuity(admin,trial.id,24);
  await assert.rejects(manager.policy(admin,'runtime',trial.id,true,300),/continuity_still_running/);await control.setState(admin,trial.id,'paused');
});
test('attended capture reserves the existing owner, deduplicates claims and hands off to the full verifier',async()=>{
  const r=await acceptedRocket(),request=await captures.request(admin,'runtime',r.id);
  await assert.rejects(captures.request(admin,'runtime',r.id),/capture_bridge_busy/);
  await assert.rejects(control.import(admin,r.id,rcFixtureSession()),/runtime_busy/);
  await assert.rejects(uploadSession(control,admin,r.id,rcFixtureSession(),randomUUID()),/runtime_busy/);
  await assert.rejects(manager.check(admin,'runtime',r.id),/runtime_busy/);
  const claims=await Promise.all([captures.claim(randomUUID()),captures.claim(randomUUID())]);assert.equal(claims.filter(Boolean).length,1);const claim=claims.find(Boolean)!;
  assert.equal(claim.job.id,request.id);assert.equal(await captures.heartbeat(claim.job),true);
  const verifier=await captures.finish(claim.job,rcFixtureSession());assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  const queued=await control.claim(randomUUID());assert.equal(queued?.job.id,verifier.id);assert.equal(queued?.job.kind,'verify');
  await control.fail(queued!.job,'account_mismatch');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);assert.equal((await control.runtime(db,r.id)).result_blob,r.result_blob);
  const detail=await manager.detail(admin,'runtime',r.id);assert.equal(detail.captures[0].verifier_job_id,verifier.id);assert.ok(!JSON.stringify(detail).includes('invented-cookie'));
});
test('capture cancellation, revocation and lost leases prevent late handoffs and preserve accepted state',async()=>{
  const r=await acceptedRocket();await assert.rejects(captures.request(viewer,'runtime',r.id),/forbidden/);await assert.rejects(captures.request({...admin,tenant:'other'},'runtime',r.id),/not_found/);
  const first=await captures.request(admin,'runtime',r.id);await captures.cancel(admin,'runtime',r.id,first.id);assert.equal(await captures.claim(randomUUID()),null);
  await captures.request(admin,'runtime',r.id);let claim=await captures.claim(randomUUID());assert.ok(claim);
  await captures.cancel(admin,'runtime',r.id,claim.job.id);assert.equal(await captures.heartbeat(claim.job),false);await assert.rejects(captures.finish(claim.job,rcFixtureSession()),/stale_capture/);await captures.fail(claim.job,'capture_cancelled');
  await captures.request(admin,'runtime',r.id);claim=await captures.claim(randomUUID());assert.ok(claim);
  await db.query("UPDATE session_captures SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[claim.job.id]);await captures.tick();await assert.rejects(captures.finish(claim.job,rcFixtureSession()),/stale_capture/);
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  await captures.request(admin,'runtime',r.id);claim=await captures.claim(randomUUID());assert.ok(claim);await control.revoke(admin,r.id,r.current_session!);
  await assert.rejects(captures.finish(claim.job,rcFixtureSession()),/stale_capture/);await captures.fail(claim.job,'capture_cancelled');assert.equal((await control.runtime(db,r.id)).current_session,null);
});
test('shared captures obey rotating-token lineage and cannot compete with product recovery',async()=>{
  const c=await connection(),r=await acceptedRocket();await auth.link(admin,r.id,c.id);await captures.request(admin,'connection',c.id);
  await assert.rejects(auth.check(admin,c.id),/connection_busy/);await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/connection_busy/);await assert.rejects(auth.recover(admin,r.id),/connection_busy/);
  const claim=await captures.claim(randomUUID());assert.ok(claim);const verifier=await captures.finish(claim.job,k1FixtureSession(3));
  assert.equal((await auth.connection(db,c.id)).current_session,c.current_session);
  const checked=await auth.claim(randomUUID());assert.equal(checked?.job.id,verifier.id);await auth.finish(checked!.job,{session:k1FixtureSession(3)});
  const accepted=(await auth.connection(db,c.id)).current_session;await captures.request(admin,'connection',c.id);const replay=await captures.claim(randomUUID());assert.ok(replay);
  await assert.rejects(captures.finish(replay.job,k1FixtureSession()),/refresh_lineage_retired/);await captures.fail(replay.job,'refresh_lineage_retired');
  assert.equal((await auth.connection(db,c.id)).current_session,accepted);assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
});
test('shared incidents notify once per transition, acknowledge with scope, and resolve after verified recovery',async()=>{
  const c=await connection();await db.query("UPDATE auth_sessions SET refresh_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[c.current_session]);
  await auth.tick();await auth.tick();let detail=await auth.detail(admin,c.id);assert.equal(detail.incidents.length,1);assert.equal(detail.events.filter(e=>e.kind==='connection_paused').length,1);
  await assert.rejects(manager.acknowledge(viewer,'connection',c.id,detail.incidents[0].id),/forbidden/);await manager.acknowledge({...admin,role:'operator'},'connection',c.id,detail.incidents[0].id);
  assert.ok((await auth.detail(admin,c.id)).incidents[0].acknowledged_at);
  await auth.upload(admin,c.id,k1FixtureSession(4));const claim=await auth.claim(randomUUID());await auth.finish(claim!.job,{session:k1FixtureSession(4)});
  detail=await auth.detail(admin,c.id);assert.ok(detail.incidents[0].resolved_at);assert.equal(detail.events.filter(e=>e.kind==='connection_recovered').length,1);
});
test('capture worker normalizes private bridge failures without downgrading accepted state',async()=>{
  const r=await acceptedRocket();await captures.request(admin,'runtime',r.id);
  await workCaptureOnce(control,config,randomUUID(),undefined,async()=>{throw Error('private-bridge-secret');});
  const detail=await manager.detail(admin,'runtime',r.id);assert.equal(detail.captures[0].reason,'source_capture_failed');assert.ok(!JSON.stringify(detail).includes('private-bridge-secret'));assert.equal((await control.runtime(db,r.id)).health,'healthy');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
});
test('attended MCP handoff transfers only ciphertext and queues the canonical product verifier (mock source)',async()=>{
  const {createServer}=await import('node:http'),r=await acceptedRocket(),fixture=rcFixtureSession();let calls=0;
  const bridge=createServer(async(req,res)=>{
    if(req.method!=='POST'){res.writeHead(405);res.end();return;}
    let body='';for await(const chunk of req)body+=chunk;const message=JSON.parse(body);
    if(message.id===undefined){res.writeHead(202);res.end();return;}
    let result:unknown;
    if(message.method==='initialize')result={protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'Invented bridge',version:'1'}};
    else if(message.method==='tools/list')result={tools:[{name:'browser_run_code',inputSchema:{type:'object'}}]};
    else{
      calls++;assert.equal(message.params.name,'browser_run_code');assert.ok(!message.params.arguments.code.includes('invented-cookie'));
      const execute=new Function('return ('+message.params.arguments.code+')')();
      const envelope=await execute({url:()=> 'https://app.rocketcyber.com/devices',evaluate:async()=>({origin:'https://app.rocketcyber.com',localStorage:fixture.storageState.origins[0].localStorage,values:fixture.sessionStorage[0].values,locale:'en-US',timezone:'UTC',login:false}),context:()=>({cookies:async()=>fixture.storageState.cookies})});
      assert.equal(envelope.ok,true);assert.ok(!JSON.stringify(envelope).includes('invented-cookie'));
      result={content:[{type:'text',text:JSON.stringify(envelope)}]};
    }
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  await new Promise<void>(resolve=>bridge.listen(0,'127.0.0.1',resolve));
  try{
    await captures.request(admin,'runtime',r.id);
    await workCaptureOnce(control,{...config,attendedCapture:{endpoint:`http://localhost:${(bridge.address() as AddressInfo).port}/mcp`}},randomUUID(),undefined,runCapture);
    const detail=await manager.detail(admin,'runtime',r.id);assert.equal(calls,1);assert.equal(detail.captures[0].state,'succeeded');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
    const verification=await control.claim(randomUUID());assert.equal(verification?.job.id,detail.captures[0].verifier_job_id);await control.fail(verification!.job,'account_mismatch');
  }finally{bridge.closeAllConnections();await new Promise<void>(resolve=>bridge.close(()=>resolve()));}
});
test('missing source bridge reports an actionable failure and leaves managed continuity alone',async()=>{
  const r=await acceptedRocket();await captures.request(admin,'runtime',r.id);
  await workCaptureOnce(control,{...config,attendedCapture:{endpoint:'http://localhost:1/mcp'}},randomUUID());
  const detail=await manager.detail(admin,'runtime',r.id);assert.equal(detail.captures[0].reason,'capture_bridge_unavailable');
  assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);assert.equal((await control.runtime(db,r.id)).health,'healthy');
  assert.equal((await manager.overview({...admin,runtimes:[r.id]})).owners[0].open_incidents,1);
});

test('EDR runtime keeps immutable tenant binding, uses shared SSO and accepts only a full isolated verifier',async()=>{
  const c=await connection(),r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'infocyte',tier:'test',label:'Invented EDR'});
  await assert.rejects(control.configure(viewer,r.id,edrFixtureConfig),/forbidden/);await control.configure(admin,r.id,edrFixtureConfig);await assert.rejects(control.configure(admin,r.id,edrFixtureConfig),/account_already_configured/);
  await auth.link(admin,r.id,c.id);await auth.recover(admin,r.id);const claimed=await auth.claim(randomUUID());assert.equal(claimed?.runtime?.id,r.id);
  const {kaseyaone}=await import('../../src/adapters/kaseyaone.ts'),{K1_CONTEXT}=await import('../../src/adapters/kaseyaone-contract.ts');
  const output=await kaseyaone(auth,config,claimed!.connection,claimed!.job,k1FixtureSession(),claimed!.runtime,new AbortController().signal,async(_root,stage,_owner,job)=>{
    assert.equal(job.linkedRuntimeId,r.id);const privateConfig=JSON.parse(readFileSync(join(stage,'credentials/config.json'),'utf8'));assert.equal(privateConfig.target.provider,'infocyte');assert.equal(privateConfig.target.origin,edrFixtureConfig.origin);
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));crypto.write(join(stage,'state/checkpoint.enc'),{session:k1FixtureSession(),refreshed:false},K1_CONTEXT);crypto.write(join(stage,'data/product.enc'),edrFixtureSession(),EDR_CONTEXT);return {outcome:'success'};
  });
  const handoff=await auth.finish(claimed!.job,output);assert.ok(handoff.verifierJobId);assert.equal((await control.runtime(db,r.id)).current_session,null);
  const verify=await control.claim(randomUUID());assert.equal(verify?.job.id,handoff.verifierJobId);assert.ok(verify);
  const result=await infocyte(control,config,verify.runtime,verify.job,edrFixtureSession(),new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    const value=await edrCollect(edrFixtureConfig,async path=>edrFixtureRead(path),edrFixtureUser.id,new AbortController().signal),at=new Date().toISOString();
    crypto.write(join(stage,'state/session.enc'),edrFixtureSession(),EDR_CONTEXT);crypto.write(join(stage,'data/inventory.enc'),{schema:1,kind:'infocyte_inventory',origin:edrFixtureConfig.origin,userId:edrFixtureUser.id,complete:true,startedAt:at,finishedAt:at,...value},EDR_RESULT);return {outcome:'success'};
  });
  await control.complete(verify.job,result.session,result.result,{...result.summary,evidence:'mock_runner'});const accepted=await control.runtime(db,r.id);assert.equal(accepted.health,'healthy');assert.equal(accepted.desired_state,'paused');
  const edrSnapshot=(await control.inventory(admin,r.id)).snapshot;assert.ok(edrSnapshot&&'devices' in edrSnapshot);assert.equal(edrSnapshot.devices.length,101);await assert.rejects(control.inventory({...admin,tenant:'other'},r.id),/not_found/);
  assert.equal((await manager.overview({...admin,runtimes:[r.id]})).owners[0].capture_supported,false);
});
test('invalid EDR handoff retains a verified rotating KaseyaOne checkpoint and accepted product history',async()=>{
  const c=await connection(),r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'infocyte',tier:'test',label:'EDR invalid handoff',config:edrFixtureConfig});await auth.link(admin,r.id,c.id);await auth.recover(admin,r.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
  const {kaseyaone}=await import('../../src/adapters/kaseyaone.ts'),{K1_CONTEXT}=await import('../../src/adapters/kaseyaone-contract.ts');
  const output=await kaseyaone(auth,config,claim.connection,claim.job,k1FixtureSession(),claim.runtime,new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));crypto.write(join(stage,'state/checkpoint.enc'),{session:k1FixtureSession(4),refreshed:true},K1_CONTEXT);crypto.write(join(stage,'data/product.enc'),{...edrFixtureSession(),origin:'https://other.infocyte.com'},EDR_CONTEXT);return {outcome:'success'};
  });
  assert.ok(output.session);assert.equal(output.product,undefined);assert.equal(output.failure,'product_session_invalid');await auth.finish(claim.job,output);assert.equal((await auth.connection(db,c.id)).health,'healthy');assert.notEqual((await auth.connection(db,c.id)).current_session,c.current_session);assert.equal((await control.runtime(db,r.id)).current_session,null);
});

test('Autodesk candidates require immutable team configuration, full isolated verification and scoped inventory access',async()=>{
  let r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'autodesk',tier:'test',label:'Invented Autodesk'});
  await assert.rejects(control.configure(viewer,r.id,adFixtureConfig),/forbidden/);
  await assert.rejects(control.configure(admin,r.id,{...adFixtureConfig,teamId:'invalid'}),/configuration_invalid/);
  await control.configure(admin,r.id,adFixtureConfig);r=await control.runtime(db,r.id);
  assert.equal(r.desired_state,'paused');assert.equal(r.renewal_capability,'unsupported');
  await assert.rejects(control.configure(admin,r.id,adFixtureConfig),/account_already_configured/);
  await assert.rejects(control.import(admin,r.id,{...adFixtureSession(),teamId:'999'}),/account_mismatch/);
  const session=adFixtureSession(),uploaded=await uploadSession(control,admin,r.id,session,randomUUID());
  assert.equal((await control.runtime(db,r.id)).current_session,null);const claimed=await control.claim(randomUUID());assert.equal(claimed?.job.id,uploaded.job.id);assert.ok(claimed);
  const output=await autodesk(control,config,r,claimed.job,session,new AbortController().signal,async(_root,stage)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));assert.notEqual(readFileSync(join(stage,'credentials/key.pem'),'utf8'),readFileSync(key,'utf8'));
    assert.deepEqual(crypto.read(join(stage,'state/session-candidate.enc'),AD_CONTEXT),session);assert.ok(!existsSync(join(stage,'credentials/settings.json')));
    crypto.write(join(stage,'state/session.enc'),session,AD_CONTEXT);
    crypto.write(join(stage,'data/inventory.enc'),await adCollect(adFixtureConfig,async url=>adFixtureRead(url),adFixtureUserId,new AbortController().signal),AD_RESULT);return{outcome:'success'};
  });
  assert.equal(existsSync(join(workDir,claimed.job.id)),false);await control.complete(claimed.job,output.session,output.result,{...output.summary,evidence:'mock_runner'});
  const accepted=await control.runtime(db,r.id),inventory=await control.inventory(viewer,r.id);assert.ok(inventory.snapshot&&'products' in inventory.snapshot);
  assert.equal(inventory.snapshot.users.length,101);assert.equal(inventory.snapshot.products.length,1);assert.ok(!JSON.stringify(inventory).includes('must-not-be-retained'));
  await assert.rejects(control.inventory({...viewer,tenant:'other'},r.id),/not_found/);await assert.rejects(control.inventory({...viewer,runtimes:[]},r.id),/not_found/);
  const manager=new SessionManager(control);await manager.policy(admin,'runtime',r.id,true,300);assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
  await manager.policy(admin,'runtime',r.id,false,300);await manager.check(admin,'runtime',r.id);const check=await control.claim(randomUUID());assert.equal(check?.job.purpose,'check');assert.ok(check);
  await control.fail(check.job,'network_error');const candidate=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const failed=await control.claim(randomUUID());assert.ok(failed);
  await assert.rejects(autodesk(control,config,await control.runtime(db,r.id),failed.job,session,new AbortController().signal,async()=>{throw Error('injected_failure');}));
  await control.fail(failed.job,'authentication_required');const retained=await control.runtime(db,r.id);assert.equal(retained.current_session,accepted.current_session);assert.equal(retained.result_blob,accepted.result_blob);
  assert.equal((await control.inventory(viewer,r.id)).snapshot?.kind,'autodesk_inventory');
});

async function adVerified(value=adFixtureRefreshSession(30,'invented-original-'+randomUUID())) {
  const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'autodesk',tier:'test',label:'Invented native refresh',config:adFixtureConfig});
  return {runtime:await verify(r,value),value};
}
async function adClaim(r:Runtime,kind:'health'|'renew'='health') {
  await new SessionManager(control).check(admin,'runtime',r.id);
  const claimed=await control.claim(randomUUID());assert.equal(claimed?.runtime.id,r.id);assert.ok(claimed);return claimed;
}
const adResult=()=>adCollect(adFixtureConfig,async url=>adFixtureRead(url),adFixtureUserId,new AbortController().signal);
function adExecute(nextRefresh:string,failInventory=false,seen:string[]=[]):NonNullable<Parameters<typeof autodesk>[6]> {
  return async(_root,stage,_r,job)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));
    if(job.kind==='renew'){
      const session=crypto.read(join(stage,'state/auth-input.enc'),AD_CONTEXT) as ReturnType<typeof adFixtureRefreshSession>;
      seen.push(adRefresh(session)!);crypto.write(join(stage,'data/auth-response.enc'),adFixtureAuthResponse(nextRefresh),AD_AUTH_CONTEXT);return {outcome:'success'};
    }
    if(failInventory)throw Error('invented transport failure');
    const s=crypto.read(join(stage,'state',job.kind==='verify'?'session-candidate.enc':'session.enc'),AD_CONTEXT);
    crypto.write(join(stage,'state/session.enc'),s,AD_CONTEXT);crypto.write(join(stage,'data/inventory.enc'),await adResult(),AD_RESULT);return {outcome:'success'};
  };
}
test('Autodesk scheduled native renewal retains unknown refresh lifetime and rejects retired/cross-owner imports',async()=>{
  const {runtime:r,value}=await adVerified();assert.equal(r.renewal_capability,'native_refresh');
  const row=(await db.query('SELECT * FROM sessions WHERE id=$1',[r.current_session])).rows[0];assert.equal(row.expires_at,null);assert.equal(row.clocks.accessToken.expiresAt,adToken(value).expiresAt);
  await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);
  await db.query("UPDATE runtimes SET next_renewal_at=clock_timestamp()-interval '1 second' WHERE id=$1",[r.id]);await control.tick();
  const c=await control.claim(randomUUID());assert.equal(c?.runtime.id,r.id);assert.equal(c?.job.kind,'renew');assert.ok(c);
  const next='invented-rotated-'+randomUUID(),seen:string[]=[];
  const output=await autodesk(control,config,c.runtime,c.job,value,new AbortController().signal,adExecute(next,false,seen));await control.complete(c.job,output.session,output.result,output.summary);
  assert.deepEqual(seen,[adRefresh(value)]);assert.equal(output.summary.renewalStatus,'refreshed');
  const current=await control.runtime(db,r.id);assert.ok(current.next_renewal_at);assert.equal(current.renewal_capability,'native_refresh');
  await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);
  const other=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'autodesk',tier:'test',label:'Duplicate owner',config:adFixtureConfig});
  await assert.rejects(control.import(admin,other.id,output.session),/credential_owner_conflict/);
  const detail=JSON.stringify(await new SessionManager(control).detail(viewer,'runtime',r.id));assert.ok(!detail.includes(next));assert.ok(!detail.includes('access_token'));
  await control.setState(admin,r.id,'disabled');
});
test('Autodesk rotation survives a later inventory failure and a new manager retries with the checkpoint',async()=>{
  const {runtime:r,value}=await adVerified(),c=await adClaim(r),next='invented-checkpoint-'+randomUUID(),seen:string[]=[];
  await assert.rejects(autodesk(control,config,c.runtime,c.job,value,new AbortController().signal,adExecute(next,true,seen)));
  await control.fail(c.job,'network_error');const failed=await control.runtime(db,r.id);assert.equal(failed.current_session,r.current_session);assert.equal(failed.result_blob,r.result_blob);assert.equal(failed.health,'degraded');
  const again=await adClaim(failed),newControl=new Control(db,new Blobs(blobDir,key,'test-key'),true);
  const output=await autodesk(newControl,config,again.runtime,again.job,value,new AbortController().signal,adExecute('must-not-be-used',false,seen));
  assert.equal(output.summary.renewalStatus,'not_needed');assert.deepEqual(seen,[adRefresh(value)]);assert.equal(adRefresh(output.session as any),next);
  await newControl.complete(again.job,output.session,output.result,output.summary);assert.equal((await control.runtime(db,r.id)).health,'healthy');
});
test('Autodesk uncertain rotation is fenced on cancellation or worker loss, retaining encrypted raw response',async()=>{
  for(const lost of [false,true]){
    const {runtime:r,value}=await adVerified(),c=await adClaim(r),tokens=new AutodeskTokens(control);await tokens.begin(c.job,value);
    if(lost){await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);await control.tick();}
    else {await control.cancel(admin,r.id,c.job.id);await assert.rejects(tokens.checkpoint(c.job,value,adFixtureAuthResponse('invented-cancelled-'+randomUUID())),/stale_publication/);await control.fail(c.job,'collection_cancelled');
      const a=(await db.query('SELECT response_blob FROM autodesk_auth_attempts WHERE job_id=$1',[c.job.id])).rows[0];assert.ok(a.response_blob);assert.ok(!readFileSync(join(blobDir,a.response_blob+'.enc'),'utf8').includes('refresh_token'));}
    const state=await control.runtime(db,r.id);assert.equal(state.health,'needs_login');assert.equal(state.desired_state,'paused');assert.equal(state.current_session,r.current_session);assert.equal(state.result_blob,r.result_blob);
    await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);await assert.rejects(tokens.resolve(c.job,value),/stale_publication/);
  }
});
test('Autodesk refresh response with changed identity is retained but cannot replace accepted credentials',async()=>{
  const {runtime:r,value}=await adVerified(),c=await adClaim(r),tokens=new AutodeskTokens(control);await tokens.begin(c.job,value);
  const bad=adFixtureAuthResponse('invented-wrong-'+randomUUID()),b=JSON.parse(bad.text),a=JSON.parse(Buffer.from(b.access_token.split('.')[1],'base64url').toString());a.userid='WRONG';b.access_token=['invented',Buffer.from(JSON.stringify(a)).toString('base64url'),'signature'].join('.');bad.text=JSON.stringify(b);
  await assert.rejects(tokens.checkpoint(c.job,value,bad),/account_mismatch/);await control.fail(c.job,'account_mismatch');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  assert.equal((await db.query('SELECT state FROM autodesk_tokens WHERE digest=$1',[adDigest(adRefresh(value)!)] )).rows[0].state,'uncertain');
});

test('Autodesk failed replacement preserves the working owner while retaining its separate rotated candidate',async()=>{
  const {runtime:r,value}=await adVerified(adFixtureRefreshSession(3600,'invented-original-'+randomUUID()));
  const candidate=adFixtureRefreshSession(30,'invented-new-candidate-'+randomUUID()),s=await control.import(admin,r.id,candidate);
  await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);assert.equal(c.runtime.id,r.id);
  await assert.rejects(autodesk(control,config,c.runtime,c.job,candidate,new AbortController().signal,adExecute('invented-candidate-checkpoint-'+randomUUID(),true)));
  await control.fail(c.job,'network_error');const after=await control.runtime(db,r.id);assert.equal(after.current_session,r.current_session);assert.equal(after.result_blob,r.result_blob);assert.equal(after.health,'healthy');
  assert.equal((await db.query('SELECT state FROM autodesk_tokens WHERE digest=$1',[adDigest(adRefresh(value)!)] )).rows[0].state,'ready');
});
test('Autodesk cleanup archives an orphan rotation response before deleting its per-job key',async()=>{
  const {runtime:r,value}=await adVerified(),c=await adClaim(r),tokens=new AutodeskTokens(control);await tokens.begin(c.job,value);
  const stage=join(workDir,c.job.id);mkdirSync(stage,{mode:0o700});mkdirSync(join(stage,'credentials'),{mode:0o700});mkdirSync(join(stage,'data'),{mode:0o700});
  writeFileSync(join(stage,'credentials/key.pem'),readFileSync(key),{mode:0o600});
  new EncryptedFiles(join(stage,'credentials/key.pem')).write(join(stage,'data/auth-response.enc'),adFixtureAuthResponse('invented-orphan-'+randomUUID()),AD_AUTH_CONTEXT);
  await control.fail(c.job,'worker_error');await cleanup(control,config);assert.equal(existsSync(stage),false);
  const attempt=(await db.query('SELECT * FROM autodesk_auth_attempts WHERE job_id=$1',[c.job.id])).rows[0];assert.equal(attempt.state,'uncertain');assert.ok(attempt.response_blob);
  assert.ok((blobs.get(r,attempt.response_blob,'session') as {text:string}).text.includes('invented-orphan'));
});

test('Autodesk cutover retires a replaced pre-ledger credential and simultaneous owners cannot reserve the same token',async()=>{
  const {runtime:r,value}=await adVerified(adFixtureRefreshSession(3600,'invented-legacy-'+randomUUID()));
  await db.query('DELETE FROM autodesk_tokens WHERE runtime_id=$1',[r.id]);
  const next=adFixtureRefreshSession(3600,'invented-fresh-'+randomUUID()),s=await control.import(admin,r.id,next);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  const c=await control.claim(randomUUID());assert.ok(c);await control.complete(c.job,next,await adResult(),{complete:true});await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);
  const same=adFixtureRefreshSession(30,'invented-simultaneous-'+randomUUID()),owners:Runtime[]=[];
  for(let n=0;n<2;n++){
    const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'autodesk',tier:'test',label:'Simultaneous candidate',config:adFixtureConfig});
    const s=await control.import(admin,r.id,same);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());owners.push(r);
  }
  const claims=[await control.claim(randomUUID()),await control.claim(randomUUID())];assert.ok(claims[0]&&claims[1]);
  const tokens=new AutodeskTokens(control),results=await Promise.allSettled(claims.map(c=>tokens.begin(c!.job,same)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
  for(const c of claims)await control.fail(c!.job,'collection_cancelled');
});

async function bbVerified(value=bbFixtureSession(30,'invented-original-'+randomUUID())) {
  const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'bluebeam',tier:'test',label:'Invented native refresh',config:bbFixtureConfig});
  return {runtime:await verify(r,value),value};
}
async function bbClaim(r:Runtime,kind:'health'|'renew'='health') {
  await new SessionManager(control).check(admin,'runtime',r.id);
  const claimed=await control.claim(randomUUID());assert.equal(claimed?.runtime.id,r.id);assert.ok(claimed);return claimed;
}
const bbResult=()=>bbCollect(bbFixtureConfig,{userId:bbFixtureUserId,subject:bbFixtureSubject},async(op,after)=>bbFixtureRead(op,after),async()=>bbFixtureProfile(),new AbortController().signal);
function bbExecute(nextRefresh:string,failInventory=false,seen:string[]=[]):NonNullable<Parameters<typeof bluebeam>[6]> {
  return async(_root,stage,_r,job)=>{
    const crypto=new EncryptedFiles(join(stage,'credentials/key.pem'));
    if(job.kind==='renew'){
      const session=crypto.read(join(stage,'state/auth-input.enc'),BB_CONTEXT) as ReturnType<typeof bbFixtureSession>;
      seen.push(bbRefresh(session)!);crypto.write(join(stage,'data/bluebeam-auth-response.enc'),bbFixtureAuthResponse(nextRefresh,session.bootstrap?'invented-bootstrap-nonce':undefined),BB_AUTH_CONTEXT);return {outcome:'success'};
    }
    if(failInventory)throw Error('invented transport failure');
    const s=crypto.read(join(stage,'state',job.kind==='verify'?'session-candidate.enc':'session.enc'),BB_CONTEXT);
    crypto.write(join(stage,'state/session.enc'),s,BB_CONTEXT);crypto.write(join(stage,'data/inventory.enc'),await bbResult(),BB_RESULT);return {outcome:'success'};
  };
}
test('Bluebeam scheduled native renewal retains unknown refresh lifetime and rejects retired/cross-owner imports',async()=>{
  const {runtime:r,value}=await bbVerified();assert.equal(r.renewal_capability,'native_refresh');
  const row=(await db.query('SELECT * FROM sessions WHERE id=$1',[r.current_session])).rows[0];assert.equal(row.expires_at,null);assert.equal(row.clocks.accessToken.expiresAt,bbToken(value).expiresAt);
  await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);
  await db.query("UPDATE runtimes SET next_renewal_at=clock_timestamp()-interval '1 second' WHERE id=$1",[r.id]);await control.tick();
  const c=await control.claim(randomUUID());assert.equal(c?.runtime.id,r.id);assert.equal(c?.job.kind,'renew');assert.ok(c);
  const next='invented-rotated-'+randomUUID(),seen:string[]=[];
  const output=await bluebeam(control,config,c.runtime,c.job,value,new AbortController().signal,bbExecute(next,false,seen));await control.complete(c.job,output.session,output.result,output.summary);
  assert.deepEqual(seen,[bbRefresh(value)]);assert.equal(output.summary.renewalStatus,'refreshed');
  const current=await control.runtime(db,r.id);assert.ok(current.next_renewal_at);assert.equal(current.renewal_capability,'native_refresh');
  await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);
  const other=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'bluebeam',tier:'test',label:'Duplicate owner',config:bbFixtureConfig});
  await assert.rejects(control.import(admin,other.id,output.session),/credential_owner_conflict/);
  const detail=JSON.stringify(await new SessionManager(control).detail(viewer,'runtime',r.id));assert.ok(!detail.includes(next));assert.ok(!detail.includes('access_token'));
  await control.setState(admin,r.id,'disabled');
});
test('Bluebeam rotation survives a later inventory failure and a new manager retries with the checkpoint',async()=>{
  const {runtime:r,value}=await bbVerified(),c=await bbClaim(r),next='invented-checkpoint-'+randomUUID(),seen:string[]=[];
  await assert.rejects(bluebeam(control,config,c.runtime,c.job,value,new AbortController().signal,bbExecute(next,true,seen)));
  await control.fail(c.job,'network_error');const failed=await control.runtime(db,r.id);assert.equal(failed.current_session,r.current_session);assert.equal(failed.result_blob,r.result_blob);assert.equal(failed.health,'degraded');
  const again=await bbClaim(failed),newControl=new Control(db,new Blobs(blobDir,key,'test-key'),true);
  const output=await bluebeam(newControl,config,again.runtime,again.job,value,new AbortController().signal,bbExecute('must-not-be-used',false,seen));
  assert.equal(output.summary.renewalStatus,'not_needed');assert.deepEqual(seen,[bbRefresh(value)]);assert.equal(bbRefresh(output.session as any),next);
  await newControl.complete(again.job,output.session,output.result,output.summary);assert.equal((await control.runtime(db,r.id)).health,'healthy');
});
test('Bluebeam uncertain rotation is fenced on cancellation or worker loss, retaining encrypted raw response',async()=>{
  for(const lost of [false,true]){
    const {runtime:r,value}=await bbVerified(),c=await bbClaim(r),tokens=new BluebeamTokens(control);await tokens.begin(c.job,value);
    if(lost){await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);await control.tick();}
    else {await control.cancel(admin,r.id,c.job.id);await assert.rejects(tokens.checkpoint(c.job,value,bbFixtureAuthResponse('invented-cancelled-'+randomUUID())),/stale_publication/);await control.fail(c.job,'collection_cancelled');
      const a=(await db.query('SELECT response_blob FROM bluebeam_auth_attempts WHERE job_id=$1',[c.job.id])).rows[0];assert.ok(a.response_blob);assert.ok(!readFileSync(join(blobDir,a.response_blob+'.enc'),'utf8').includes('refresh_token'));}
    const state=await control.runtime(db,r.id);assert.equal(state.health,'needs_login');assert.equal(state.desired_state,'paused');assert.equal(state.current_session,r.current_session);assert.equal(state.result_blob,r.result_blob);
    await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);await assert.rejects(tokens.resolve(c.job,value),/stale_publication/);
  }
});
test('Bluebeam refresh response with changed identity is retained but cannot replace accepted credentials',async()=>{
  const {runtime:r,value}=await bbVerified(),c=await bbClaim(r),tokens=new BluebeamTokens(control);await tokens.begin(c.job,value);
  const bad=bbFixtureAuthResponse('invented-wrong-'+randomUUID()),b=JSON.parse(bad.text),a=JSON.parse(Buffer.from(b.access_token.split('.')[1],'base64url').toString());a.bbid='WRONG';b.access_token=['invented',Buffer.from(JSON.stringify(a)).toString('base64url'),'signature'].join('.');bad.text=JSON.stringify(b);
  await assert.rejects(tokens.checkpoint(c.job,value,bad),/account_mismatch/);await control.fail(c.job,'account_mismatch');assert.equal((await control.runtime(db,r.id)).current_session,r.current_session);
  assert.equal((await db.query('SELECT state FROM bluebeam_tokens WHERE digest=$1',[bbDigest(bbRefresh(value)!)] )).rows[0].state,'uncertain');
});

test('Bluebeam failed replacement preserves the working owner while retaining its separate rotated candidate',async()=>{
  const {runtime:r,value}=await bbVerified(bbFixtureSession(3600,'invented-original-'+randomUUID()));
  const candidate=bbFixtureSession(30,'invented-new-candidate-'+randomUUID()),s=await control.import(admin,r.id,candidate);
  await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);assert.equal(c.runtime.id,r.id);
  await assert.rejects(bluebeam(control,config,c.runtime,c.job,candidate,new AbortController().signal,bbExecute('invented-candidate-checkpoint-'+randomUUID(),true)));
  await control.fail(c.job,'network_error');const after=await control.runtime(db,r.id);assert.equal(after.current_session,r.current_session);assert.equal(after.result_blob,r.result_blob);assert.equal(after.health,'healthy');
  assert.equal((await db.query('SELECT state FROM bluebeam_tokens WHERE digest=$1',[bbDigest(bbRefresh(value)!)] )).rows[0].state,'ready');
});
test('Bluebeam cleanup archives an orphan rotation response before deleting its per-job key',async()=>{
  const {runtime:r,value}=await bbVerified(),c=await bbClaim(r),tokens=new BluebeamTokens(control);await tokens.begin(c.job,value);
  const stage=join(workDir,c.job.id);mkdirSync(stage,{mode:0o700});mkdirSync(join(stage,'credentials'),{mode:0o700});mkdirSync(join(stage,'data'),{mode:0o700});
  writeFileSync(join(stage,'credentials/key.pem'),readFileSync(key),{mode:0o600});
  new EncryptedFiles(join(stage,'credentials/key.pem')).write(join(stage,'data/bluebeam-auth-response.enc'),bbFixtureAuthResponse('invented-orphan-'+randomUUID()),BB_AUTH_CONTEXT);
  await control.fail(c.job,'worker_error');await cleanup(control,config);assert.equal(existsSync(stage),false);
  const attempt=(await db.query('SELECT * FROM bluebeam_auth_attempts WHERE job_id=$1',[c.job.id])).rows[0];assert.equal(attempt.state,'uncertain');assert.ok(attempt.response_blob);
  assert.ok((blobs.get(r,attempt.response_blob,'session') as {text:string}).text.includes('invented-orphan'));
});

test('Bluebeam cutover retires a replaced pre-ledger credential and simultaneous owners cannot reserve the same token',async()=>{
  const {runtime:r,value}=await bbVerified(bbFixtureSession(3600,'invented-legacy-'+randomUUID()));
  await db.query('DELETE FROM bluebeam_tokens WHERE runtime_id=$1',[r.id]);
  const next=bbFixtureSession(3600,'invented-fresh-'+randomUUID()),s=await control.import(admin,r.id,next);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  const c=await control.claim(randomUUID());assert.ok(c);await control.complete(c.job,next,await bbResult(),{complete:true});await assert.rejects(control.import(admin,r.id,value),/refresh_lineage_retired/);
  const same=bbFixtureSession(30,'invented-simultaneous-'+randomUUID()),owners:Runtime[]=[];
  for(let n=0;n<2;n++){
    const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'bluebeam',tier:'test',label:'Simultaneous candidate',config:bbFixtureConfig});
    const s=await control.import(admin,r.id,same);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());owners.push(r);
  }
  const claims=[await control.claim(randomUUID()),await control.claim(randomUUID())];assert.ok(claims[0]&&claims[1]);
  const tokens=new BluebeamTokens(control),results=await Promise.allSettled(claims.map(c=>tokens.begin(c!.job,same)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);
  for(const c of claims)await control.fail(c!.job,'collection_cancelled');
});

test('Bluebeam bootstrap checkpoints product credentials before complete verification and exposes scoped retained inventory',async()=>{
 const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'bluebeam',tier:'test',label:'Invented Bluebeam bootstrap'});
 await control.configure(admin,r.id,bbFixtureConfig);await assert.rejects(control.configure(admin,r.id,bbFixtureConfig),/already_configured/);
 const value=bbSession(bbFixtureExport(),bbFixtureConfig),s=await control.import(admin,r.id,value);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
 const result=await bluebeam(control,config,c.runtime,c.job,value,new AbortController().signal,bbExecute('invented-bootstrap-'+randomUUID()));await control.complete(c.job,result.session,result.result,result.summary);
 assert.equal(result.summary.renewalStatus,'bootstrapped');assert.equal((result.session as any).bootstrap,undefined);const inventory=await control.inventory(viewer,r.id);assert.ok(inventory.snapshot&&'licenses' in inventory.snapshot);assert.equal(inventory.snapshot.users.length,101);assert.equal(inventory.snapshot.licenses.length,1);
 await assert.rejects(control.inventory({...viewer,tenant:'other'},r.id),/not_found/);await assert.rejects(control.inventory({...viewer,runtimes:[]},r.id),/not_found/);
 const accepted=await control.runtime(db,r.id);await control.revoke(admin,r.id,accepted.current_session!);assert.deepEqual(await control.inventory(viewer,r.id),inventory);
});

 test('Bluebeam bootstrap retry reuses its encrypted issued credential after inventory failure',async()=>{
 const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'bluebeam',tier:'test',label:'Bootstrap retry',config:bbFixtureConfig}),value=bbSession(bbFixtureExport(),bbFixtureConfig),s=await control.import(admin,r.id,value);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);const seen:string[]=[],next='invented-bootstrap-checkpoint-'+randomUUID();
 await assert.rejects(bluebeam(control,config,c.runtime,c.job,value,new AbortController().signal,bbExecute(next,true,seen)));await control.fail(c.job,'network_error');assert.equal((await control.runtime(db,r.id)).current_session,null);
 await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const second=await control.claim(randomUUID());assert.ok(second);await assert.rejects(bluebeam(control,config,second.runtime,second.job,value,new AbortController().signal,bbExecute('must-not-issue',true,seen)));await control.fail(second.job,'network_error');
 await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const retry=await control.claim(randomUUID());assert.ok(retry);const output=await bluebeam(control,config,retry.runtime,retry.job,value,new AbortController().signal,bbExecute('must-not-issue',false,seen));assert.equal(seen.length,1);assert.equal(bbRefresh(output.session as any),next);await control.complete(retry.job,output.session,output.result,output.summary);
 });


const actionInput={email:'example-action@example.invalid',firstName:'Example',lastName:'Person',role:'user',license:null};
async function actionFixture(){
 const {runtime:r,value}=await bbVerified(bbFixtureSession(3600,'invented-action-'+randomUUID()));let inventory=await bbResult();const mutations:string[]=[];let failAfterSubmission=false;
 const execute:typeof import('../../src/adapters/lenovo.ts').runPython=async(_root,stage,_r,job)=>{
  const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
  if(job.kind==='act'){
   const grant=enc.read(join(stage,'state/action-input.enc'),BB_ACTION_CONTEXT) as any;mutations.push(grant.input.email);
   inventory={...inventory,users:[...inventory.users,{...inventory.users[0],id:'invented-new-user',region:'US_EAST_1',email:grant.input.email,firstName:grant.input.firstName,lastName:grant.input.lastName,adminType:'user',status:'Pending',serialNumber:null,subscription:null}]};
   enc.write(join(stage,'data/action-response.enc'),{status:200,text:'{"data":{"addUserV2":{"bbId":"invented-new-user"}}}'},BB_ACTION_RESPONSE);
   if(failAfterSubmission)throw Error('invented timeout after submission');
   enc.write(join(stage,'data/action-result.enc'),{outcome:'created'},BB_ACTION_CONTEXT);
  }
  enc.write(join(stage,'data/inventory.enc'),inventory,BB_RESULT);return{outcome:'success'};
 };
 const actions=new Actions(control);
 async function run(){const claimed=await control.claim(randomUUID());assert.ok(claimed);assert.equal(claimed.runtime.id,r.id);const s=blobs.get(claimed.runtime,claimed.session.blob_id,'session');try{const output=await bluebeamAction(control,config,claimed.runtime,claimed.job,s,new AbortController().signal,execute);await control.complete(claimed.job,output.session,output.result,output.summary);return claimed;}catch(e){await control.fail(claimed.job,'network_error');throw e;}}
 async function preview(input=actionInput,key=randomUUID()){const a=await actions.prepare(admin,r.id,BB_ACTION,input,key);await run();return(await actions.list(admin,r.id)).actions.find(x=>x.id===a.id)!;}
 return{r,value,actions,run,preview,mutations,setFail:(v:boolean)=>{failAfterSubmission=v;}};
}
test('runtime action previews require admin scope, fixed workflow and immutable idempotent input; they never create users',async()=>{
 const f=await actionFixture();for(const actor of [viewer,{...admin,role:'operator' as const},{...admin,tenant:'other'},{...admin,runtimes:[] as string[]}])await assert.rejects(f.actions.prepare(actor,f.r.id,BB_ACTION,actionInput,randomUUID()),/forbidden|not_found/);
 const key=randomUUID(),a=await f.actions.prepare(admin,f.r.id,BB_ACTION,actionInput,key);assert.equal((await f.actions.prepare(admin,f.r.id,BB_ACTION,actionInput,key)).id,a.id);
 await assert.rejects(f.actions.prepare(admin,f.r.id,BB_ACTION,{...actionInput,email:'other@example.invalid'},key),/idempotency_conflict/);await assert.rejects(control.enqueue(admin,f.r.id,'action',null,randomUUID()),/invalid_job/);
 await f.run();const ready=(await f.actions.list(viewer,f.r.id)).actions[0];assert.equal(ready.state,'ready');assert.equal((ready.preview as any).operation,'create');assert.deepEqual(f.mutations,[]);assert.ok(ready.previewHash);assert.ok(!JSON.stringify(ready).includes('invented-action-'));
 await assert.rejects(f.actions.confirm(viewer,f.r.id,a.id,ready.previewHash),/forbidden/);await assert.rejects(f.actions.confirm(admin,f.r.id,a.id,'wrong'),/preview_changed/);
});
test('confirmed create-user actions execute once and repeat as a successful existing-user notification without a second mutation',async()=>{
 const f=await actionFixture(),preview=await f.preview();const a=await f.actions.confirm(admin,f.r.id,preview.id,preview.previewHash),again=await f.actions.confirm(admin,f.r.id,preview.id,preview.previewHash);assert.equal(a.jobId,again.jobId);await f.run();
 const done=(await f.actions.list(viewer,f.r.id)).actions.find(a=>a.id===preview.id)!;assert.equal(done.state,'succeeded');assert.equal((done.result as any).outcome,'created');assert.deepEqual(f.mutations,[actionInput.email]);assert.equal((await control.inventory(viewer,f.r.id)).snapshot?.kind,'bluebeam_inventory');
 assert.equal((await f.actions.confirm(admin,f.r.id,done.id,done.previewHash)).state,'succeeded');
 const repeat=await f.preview();assert.equal((repeat.preview as any).operation,'already_exists');await f.actions.confirm(admin,f.r.id,repeat.id,repeat.previewHash);await f.run();const repeated=(await f.actions.list(viewer,f.r.id)).actions.find(a=>a.id===repeat.id)!;assert.equal((repeated.result as any).outcome,'already_exists');assert.match((repeated.result as any).message,/Completed successfully/);assert.equal(f.mutations.length,1);
});
test('an expired preview or disabled/revoked runtime cannot authorize a write',async()=>{
 const f=await actionFixture(),a=await f.preview();await db.query("UPDATE runtime_actions SET preview_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[a.id]);await assert.rejects(f.actions.confirm(admin,f.r.id,a.id,a.previewHash),/preview_expired/);
 const b=await f.preview();await control.setState(admin,f.r.id,'disabled');await assert.rejects(f.actions.confirm(admin,f.r.id,b.id,b.previewHash),/runtime_disabled/);assert.equal(f.mutations.length,0);
});
test('post-submission failure is retained as uncertain, blocks another write, and reconciles read-only without replay',async()=>{
 const f=await actionFixture(),a=await f.preview(),old=await control.runtime(db,f.r.id);await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);f.setFail(true);await assert.rejects(f.run());
 const uncertain=(await f.actions.list(admin,f.r.id)).actions.find(x=>x.id===a.id)!;assert.equal(uncertain.state,'uncertain');assert.equal((await control.runtime(db,f.r.id)).current_session,old.current_session);const row=(await db.query('SELECT response_blob FROM runtime_actions WHERE id=$1',[a.id])).rows[0];assert.ok(row.response_blob);assert.ok(!readFileSync(join(blobDir,row.response_blob+'.enc'),'utf8').includes('addUserV2'));
 const next=await f.preview();assert.equal((await db.query("SELECT count(*)::int AS n FROM incidents WHERE action_id=$1 AND resolved_at IS NULL",[a.id])).rows[0].n,1);await assert.rejects(f.actions.confirm(admin,f.r.id,next.id,next.previewHash),/action_resource_busy/);f.setFail(false);await f.actions.reconcile(admin,f.r.id,a.id);await f.run();const after=(await f.actions.list(admin,f.r.id)).actions.find(x=>x.id===a.id)!;assert.equal(after.state,'succeeded');assert.equal((after.result as any).outcome,'present');assert.equal(f.mutations.length,1);assert.equal((await db.query('SELECT count(*)::int AS n FROM incidents WHERE action_id=$1 AND resolved_at IS NULL',[a.id])).rows[0].n,0);
});
test('lost action workers fence submission and preserve uncertain operation state without repeating it',async()=>{
 const f=await actionFixture(),a=await f.preview();await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);const c=await control.claim(randomUUID());assert.ok(c);await f.actions.arm(c.job);await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);await control.tick();
 assert.equal((await f.actions.list(admin,f.r.id)).actions[0].state,'uncertain');await assert.rejects(f.actions.arm(c.job),/stale_publication/);await assert.rejects(f.actions.stage(c.job,await bbResult(),'created'),/stale_publication/);
});
test('cancelled unsubmitted action previews cannot be confirmed or dispatched',async()=>{
 const f=await actionFixture(),a=await f.preview();await f.actions.cancel(admin,f.r.id,a.id);await assert.rejects(f.actions.confirm(admin,f.r.id,a.id,a.previewHash),/preview_expired/);assert.equal(f.mutations.length,0);
});

test('action API requires scoped admin, Origin/CSRF and a matching preview; arbitrary workflows and direct action jobs are rejected',async()=>{
 const f=await actionFixture(),token='invented-action-admin-token',viewerToken='invented-action-viewer-token',apiConfig={...config,users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')},{...viewer,tokenHash:createHash('sha256').update(viewerToken).digest('hex')}]},server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));apiConfig.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 try{
 const login=async(token:string)=>{const r=await fetch(apiConfig.origin+'/api/login',{method:'POST',headers:{Origin:apiConfig.origin,'Content-Type':'application/json'},body:JSON.stringify({token})});return{Cookie:r.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':(await r.json()).csrf,Origin:apiConfig.origin,'Content-Type':'application/json'};};const auth=await login(token),readOnly=await login(viewerToken),path=apiConfig.origin+`/api/runtimes/${f.r.id}/actions`,input={workflow:BB_ACTION,input:actionInput,idempotencyKey:randomUUID()};
 const post=(url:string,body:unknown,headers=auth)=>fetch(url,{method:'POST',headers,body:JSON.stringify(body)});
 assert.equal((await fetch(path)).status,401);assert.equal((await post(path,input,readOnly)).status,403);assert.equal((await post(path,input,{...auth,Origin:'https://evil.invalid'})).status,403);assert.equal((await post(path,input,{...auth,'X-CSRF-Token':'wrong'})).status,403);assert.equal((await post(path,{...input,workflow:'arbitrary.script'})).status,400);
 const response=await post(path,input);assert.equal(response.status,202);const queued=await response.json();await f.run();const ready=(await f.actions.list(admin,f.r.id)).actions[0];assert.equal(ready.id,queued.id);assert.equal((await post(path+'/'+ready.id+'/confirm',{previewHash:'wrong'})).status,409);assert.equal((await post(path+'/'+ready.id+'/confirm',{previewHash:ready.previewHash},readOnly)).status,403);assert.equal((await post(path+'/'+ready.id+'/confirm',{previewHash:ready.previewHash,input:{role:'org'}})).status,400);
 assert.equal((await post(path+'/'+ready.id+'/confirm',{previewHash:ready.previewHash})).status,202);assert.equal((await post(path+'/'+ready.id+'/cancel',{})).status,200);assert.equal(f.mutations.length,0);await control.tick();
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
test('orphan action cleanup archives its encrypted response before deleting the job key',async()=>{
 const f=await actionFixture(),a=await f.preview();await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);const c=await control.claim(randomUUID());assert.ok(c);await f.actions.arm(c.job);
 const stage=join(workDir,c.job.id);mkdirSync(stage,{mode:0o700});mkdirSync(join(stage,'credentials'),{mode:0o700});mkdirSync(join(stage,'data'),{mode:0o700});writeFileSync(join(stage,'credentials/key.pem'),readFileSync(key),{mode:0o600});
 new EncryptedFiles(join(stage,'credentials/key.pem')).write(join(stage,'data/action-response.enc'),{status:200,text:'invented-private-action-response'},BB_ACTION_RESPONSE);await control.fail(c.job,'network_error');await cleanup(control,config);assert.equal(existsSync(stage),false);
 const row=(await db.query('SELECT * FROM runtime_actions WHERE id=$1',[a.id])).rows[0];assert.equal(row.state,'uncertain');assert.ok(row.response_blob);assert.equal((blobs.get(f.r,row.response_blob,'result') as any).text,'invented-private-action-response');assert.ok(!JSON.stringify(await f.actions.detail(viewer,f.r.id,a.id)).includes('invented-private-action-response'));
});

registerAutodeskActionTests({control,db,config,blobs,admin,viewer});
registerCollectionIntegrationTests({control,db,config,admin,viewer});

test('audit: global refresh ownership rejects cross-tenant retired, active and racing tokens',async()=>{
 const c=await connection(),other={...admin,tenant:'other-'+randomUUID()},config=auth.config(c);
 const b=await auth.create(other,'Other tenant',config);
 await assert.rejects(auth.upload(other,b.id,k1FixtureSession()),/refresh_lineage_owned/);
 await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);
 await auth.finish(claim.job,{session:k1FixtureSession(2),refreshed:true});
 await assert.rejects(auth.upload(admin,c.id,k1FixtureSession()),/refresh_lineage_retired/);
 await assert.rejects(auth.upload(other,b.id,k1FixtureSession()),/refresh_lineage_owned/);
 await assert.rejects(auth.upload(other,b.id,k1FixtureSession(2)),/refresh_lineage_owned/);
 // Publication cannot resurrect a retired token either.
 await auth.check(admin,c.id);const old=await auth.claim(randomUUID());assert.ok(old);
 await assert.rejects(auth.finish(old.job,{session:k1FixtureSession()}),/refresh_lineage_retired/);await auth.fail(old.job,'authentication_required');
 const d=await auth.create(admin,'Race owner',{...config,organizationId:randomUUID()});
 const race=await Promise.allSettled([auth.upload(other,b.id,k1FixtureSession(3)),auth.upload(admin,d.id,k1FixtureSession(3))]);
 assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
 const loser=race.find(r=>r.status==='rejected') as PromiseRejectedResult;assert.match(loser.reason.message,/refresh_lineage_owned/);
 const winner=await auth.claim(randomUUID());assert.ok(winner);await auth.fail(winner.job,'authentication_required');
});

test('audit: auth and capture lease heartbeats also refresh worker health',async()=>{
 const c=await connection();await auth.check(admin,c.id);const a=await auth.claim(randomUUID());assert.ok(a);
 const stale=async(owner:string)=>{await control.heartbeat(owner);await db.query("UPDATE workers SET heartbeat_at=clock_timestamp()-interval '100 seconds' WHERE id=$1",[owner]);};
 const fresh=async(owner:string)=>assert.equal((await db.query("SELECT heartbeat_at>clock_timestamp()-interval '5 seconds' AS fresh FROM workers WHERE id=$1",[owner])).rows[0].fresh,true);
 await stale(a.job.owner);assert.equal(await auth.heartbeat(a.job),true);await fresh(a.job.owner);await auth.finish(a.job,{session:k1FixtureSession()});
 await captures.request(admin,'connection',c.id);const capture=await captures.claim(randomUUID());assert.ok(capture);
 await stale(capture.job.owner);assert.equal(await captures.heartbeat(capture.job),true);await fresh(capture.job.owner);await captures.fail(capture.job,'capture_cancelled');
});

test('audit: failed login floods cannot block valid tokens or exhaust another identity sessions',async()=>{
 const token='invented-flood-admin',viewerToken='invented-flood-viewer',cfg={...config,users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')},{...viewer,tokenHash:createHash('sha256').update(viewerToken).digest('hex')}]};
 const server=api(cfg,control);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));cfg.origin=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
 const login=(token:string)=>fetch(cfg.origin+'/api/login',{method:'POST',headers:{Origin:cfg.origin,'Content-Type':'application/json'},body:JSON.stringify({token})});
 try{
  for(let n=0;n<10;n++)assert.equal((await login('invalid-'+n)).status,401);
  assert.equal((await login('invalid')).status,429);
  const valid=await login(token);assert.equal(valid.status,200);const cookie=valid.headers.get('set-cookie')!.split(';')[0];
  for(let n=0;n<105;n++)assert.equal((await login(viewerToken)).status,200);
  assert.equal((await fetch(cfg.origin+'/api/me',{headers:{Cookie:cookie}})).status,200);
  assert.equal((await login(token)).status,200);
 }finally{await new Promise<void>(r=>server.close(()=>r()));}
});

test('audit: RocketCyber run IDs preserve immutable history without creating change events',async()=>{
 const {Collections,canonical}=await import('../../src/orchestrator/collections.ts');
 const r=await acceptedRocket(),collections=new Collections(control),before=await collections.get(admin,r.id,'latest') as any;
 const data={...before.data,runId:randomUUID(),startedAt:new Date().toISOString(),finishedAt:new Date().toISOString()};
 // Model an existing export hashed with the old algorithm; do not rewrite its blob.
 const {startedAt,finishedAt,...legacy}=before.data;
 await db.query('UPDATE collections SET content_hash=$2 WHERE runtime_id=$1',[r.id,createHash('sha256').update(canonical(legacy)).digest('hex')]);
 const s=await control.import(admin,r.id,rcFixtureSession());await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);await control.complete(c.job,rcFixtureSession(),data,{complete:true});
 const after=await collections.get(admin,r.id,'latest') as any;assert.equal(after.changed,false);assert.notEqual(after.data.runId,before.data.runId);
 assert.deepEqual(await collections.get(admin,r.id,before.collectionId),before);
 assert.equal((await db.query("SELECT count(*)::int AS n FROM integration_events WHERE owner_id=$1 AND type='collection.changed'",[r.id])).rows[0].n,1);
});

test('audit: ownership migration backfills history and aborts conflicting legacy owners',async()=>{
 await connection();const second=await auth.create(admin,'Second migration owner',{...k1FixtureConfig,organizationId:randomUUID()});
 await auth.upload(admin,second.id,k1FixtureSession(7));const claim=await auth.claim(randomUUID());assert.ok(claim);await auth.finish(claim.job,{session:k1FixtureSession(7)});
 const tx=await db.connect();try{
  await tx.query('BEGIN');
  const fk=(await tx.query("SELECT conname FROM pg_constraint WHERE conrelid='auth_sessions'::regclass AND confrelid='auth_refresh_tokens'::regclass")).rows[0].conname;
  assert.match(fk,/^[a-z_]+$/);await tx.query(`ALTER TABLE auth_sessions DROP CONSTRAINT ${fk}`);await tx.query('DROP TABLE auth_refresh_tokens');
  await tx.query('SAVEPOINT legacy');const sql=readFileSync(new URL('../../migrations/017_auth_token_ownership.sql',import.meta.url),'utf8');await tx.query(sql);
  assert.equal((await tx.query('SELECT count(*)::int AS n FROM auth_sessions s LEFT JOIN auth_refresh_tokens t ON t.digest=s.token_digest AND t.connection_id=s.connection_id WHERE t.digest IS NULL')).rows[0].n,0);
  await tx.query('ROLLBACK TO SAVEPOINT legacy');
  const rows=(await tx.query('SELECT id,token_digest,connection_id FROM auth_sessions ORDER BY connection_id LIMIT 1')).rows;
  const other=(await tx.query('SELECT id FROM auth_sessions WHERE connection_id<>$1 LIMIT 1',[rows[0].connection_id])).rows[0];
  await tx.query('UPDATE auth_sessions SET token_digest=$2 WHERE id=$1',[other.id,rows[0].token_digest]);await assert.rejects(tx.query(sql),/duplicate key/);
 }finally{await tx.query('ROLLBACK');tx.release();}
});

test('audit: action migration restores hidden uncertain alerts from legacy incident history',async()=>{
 const f=await actionFixture(),a=await f.preview();await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);f.setFail(true);await assert.rejects(f.run());
 const tx=await db.connect();try{
  await tx.query('BEGIN');await tx.query('DROP INDEX one_open_action_incident');await tx.query('ALTER TABLE incidents DROP COLUMN action_id');
  await tx.query('UPDATE incidents SET resolved_at=clock_timestamp()');
  await tx.query('CREATE UNIQUE INDEX one_open_incident ON incidents(runtime_id,reason) WHERE resolved_at IS NULL');
  await tx.query(readFileSync(new URL('../../migrations/018_action_incidents.sql',import.meta.url),'utf8'));
  assert.equal((await tx.query('SELECT count(*)::int AS n FROM incidents WHERE action_id=$1 AND resolved_at IS NULL',[a.id])).rows[0].n,1);
 }finally{await tx.query('ROLLBACK');tx.release();}
});

test('follow-up: due schedules preserve failure subscriptions and independent pause controls',async()=>{
 const {Integrations}=await import('../../src/orchestrator/integrations.ts');const integrations=new Integrations(control);
 for(const due of ['collection','session','both','renewal']){
  const r=await verify(await runtime());await control.setState(admin,r.id,'enabled');await manager.policy(admin,'runtime',r.id,true,3600,300);
  const hook=await integrations.createWebhook(admin,{label:'Collection failure fixture',url:'https://receiver.example.invalid/events',ownerIds:[r.id],eventTypes:['collection.failed']});
  await db.query(`UPDATE runtimes SET next_check_at=clock_timestamp()+CASE WHEN $2 THEN interval '-1 second' ELSE interval '1 hour' END,
   next_session_check_at=clock_timestamp()+CASE WHEN $3 THEN interval '-1 second' ELSE interval '1 hour' END,
   renewal_capability=CASE WHEN $4 THEN 'validated' ELSE renewal_capability END,next_renewal_at=CASE WHEN $4 THEN clock_timestamp()-interval '1 second' END WHERE id=$1`,[r.id,due!=='session',due==='session'||due==='both',due==='renewal']);
  const before=await control.runtime(db,r.id);await control.tick();const c=await control.claim(randomUUID());assert.ok(c);assert.equal(c.runtime.id,r.id);
  const collection=due==='collection'||due==='both';assert.equal(c.job.purpose,collection?'runtime':'session');assert.equal(c.job.kind,due==='renewal'?'renew':'health');
  const scheduled=await control.runtime(db,r.id);
  if(collection)assert.deepEqual(scheduled.next_session_check_at,before.next_session_check_at);else assert.deepEqual(scheduled.next_check_at,before.next_check_at);
  if(due==='collection'){await manager.policy(admin,'runtime',r.id,false,3600);assert.equal(await control.heartbeat(c.job.owner,c.job),true);}
  if(due==='session'){await control.setState(admin,r.id,'paused');assert.equal(await control.heartbeat(c.job.owner,c.job),true);}
  await control.fail(c.job,'network_error');
  const type=collection?'collection.failed':due==='renewal'?'session.renewal_failed':'session.check_failed';
  assert.equal((await integrations.events(admin,new URLSearchParams({ownerId:r.id,type}))).events.length,1);
  assert.equal((await db.query('SELECT count(*)::int n FROM webhook_deliveries WHERE endpoint_id=$1',[hook.id])).rows[0].n,collection?1:0);
  await control.setState(admin,r.id,'disabled');
 }
});

test('follow-up: older eligible jobs run before newer work regardless of runtime id',async()=>{
 const owners=[await verify(await runtime()),await verify(await runtime())].sort((a,b)=>a.id.localeCompare(b.id));
 const [low,high]=owners;for(const r of owners)await control.setState(admin,r.id,'enabled');
 const older=await control.enqueue(admin,high.id,'collect',null,randomUUID());await control.enqueue(admin,low.id,'collect',null,randomUUID());
 const c=await control.claim(randomUUID());assert.equal(c?.job.id,older.id);assert.ok(c);await control.complete(c.job,capsule(),{records:3},{complete:true});
 // A locked oldest owner must not block an unrelated eligible owner.
 await control.enqueue(admin,high.id,'collect',null,randomUUID());const tx=await db.connect();
 try{await tx.query('BEGIN');await tx.query('SELECT id FROM runtimes WHERE id=$1 FOR UPDATE',[low.id]);const next=await control.claim(randomUUID());assert.equal(next?.runtime.id,high.id);assert.ok(next);await control.complete(next.job,capsule(),{records:3},{complete:true});}finally{await tx.query('ROLLBACK');tx.release();}
 const last=await control.claim(randomUUID());assert.equal(last?.runtime.id,low.id);assert.ok(last);await control.complete(last.job,capsule(),{records:3},{complete:true});
 for(const r of owners)await control.setState(admin,r.id,'disabled');
});

test('follow-up: uncertain actions remain discoverable and reconcilable beyond 100 newer actions',async()=>{
 const f=await actionFixture(),old=await f.preview();await f.actions.confirm(admin,f.r.id,old.id,old.previewHash);f.setFail(true);await assert.rejects(f.run());
 for(let n=0;n<101;n++){const a=await f.actions.prepare(admin,f.r.id,BB_ACTION,{...actionInput,email:`cancelled-${n}@example.invalid`},randomUUID());await f.actions.cancel(admin,f.r.id,a.id);}
 await control.tick();const open=await f.actions.list(admin,f.r.id,new URLSearchParams({state:'open'}));assert.deepEqual(open.actions.map(a=>a.id),[old.id]);assert.equal(open.counts.open,1);assert.equal(open.counts.closed,101);
 const first=await f.actions.list(admin,f.r.id,new URLSearchParams({state:'closed'}));assert.equal(first.actions.length,100);assert.ok(first.nextCursor);
 const second=await f.actions.list(admin,f.r.id,new URLSearchParams({state:'closed',before:first.nextCursor}));assert.equal(second.actions.length,1);assert.equal(second.nextCursor,null);assert.equal(new Set([...first.actions,...second.actions].map(a=>a.id)).size,101);
 const full=await f.actions.list(admin,f.r.id);assert.ok(full.nextCursor);const older=await f.actions.list(admin,f.r.id,new URLSearchParams({before:full.nextCursor}));assert.ok(older.actions.some(a=>a.id===old.id));
 assert.equal((await f.actions.list({...admin,actionWorkflows:[]},f.r.id)).counts.total,0);
 await assert.rejects(f.actions.list(admin,f.r.id,new URLSearchParams({before:'invalid'})),/invalid_cursor/);
 await assert.rejects(f.actions.list(admin,f.r.id,new URLSearchParams({state:'invalid'})),/invalid_action_state/);
 await f.actions.reconcile(admin,f.r.id,old.id);f.setFail(false);await f.run();assert.equal((await f.actions.detail(admin,f.r.id,old.id)).state,'succeeded');assert.equal(f.mutations.length,1);
});

test('follow-up: credential filters and cursors expose every active key without leaking tenants',async()=>{
 const {Integrations}=await import('../../src/orchestrator/integrations.ts');const service=new Integrations(control),actor={...admin,tenant:'credential-pages-'+randomUUID()};
 const create=(label:string)=>service.createToken(actor,{label,ownerIds:null,permissions:['status:read'],expiresInDays:1});
 const old=await create('Active original');for(let n=0;n<101;n++){const k=await create('Revoked '+n);await service.revokeToken(actor,k.id);}
 const expired=await create('Expired');await db.query("UPDATE integration_tokens SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[expired.id]);
 const active=await service.tokens(actor,new URLSearchParams({state:'active'}));assert.deepEqual(active.tokens.map(t=>t.id),[old.id]);assert.deepEqual(active.counts,{total:103,active:1,revoked:101,expired:1});
 assert.equal((await service.authenticate('Bearer '+old.token)).actor.tenant,actor.tenant);
 // Tied timestamps must paginate without skipping or duplicating identifiers.
 await db.query("UPDATE integration_tokens SET created_at='2026-01-01T00:00:00Z' WHERE tenant_id=$1",[actor.tenant]);
 const first=await service.tokens(actor);assert.equal(first.tokens.length,100);assert.ok(first.nextCursor);const second=await service.tokens(actor,new URLSearchParams({before:first.nextCursor}));assert.equal(second.tokens.length,3);assert.equal(second.nextCursor,null);assert.equal(new Set([...first.tokens,...second.tokens].map(t=>t.id)).size,103);
 assert.equal((await service.tokens({...actor,tenant:'empty'},new URLSearchParams({before:old.id}))).counts.total,0);
 await assert.rejects(service.tokens(viewer),/forbidden/);await assert.rejects(service.tokens(actor,new URLSearchParams({before:'invalid'})),/invalid_cursor/);await assert.rejects(service.tokens(actor,new URLSearchParams({state:'invalid'})),/invalid_token_state/);
 await service.revokeToken(actor,old.id);await assert.rejects(service.authenticate('Bearer '+old.token),/invalid_integration_token/);assert.equal((await service.tokens(actor,new URLSearchParams({state:'active'}))).tokens.length,0);
});

test('Lenovo search uses scoped idempotent actions and completes read-only without confirmation',async()=>{
 const {LENOVO_SEARCH,searchInput,searchCatalog}=await import('../../src/adapters/lenovo-search-contract.ts');
 const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Invented Lenovo search',config:lenovoFixtureConfig});
 const session=lenovoFixtureSession(),candidate=await control.import(admin,r.id,session);
 await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const verified=await control.claim(randomUUID());assert.ok(verified);await control.complete(verified.job,session,lenovoFixtureSnapshot(0),{complete:true});
 const actions=new Actions(control),input=searchInput({minMemoryGB:32}),key=randomUUID();
 await assert.rejects(actions.prepare(viewer,r.id,LENOVO_SEARCH,input,key));
 await assert.rejects(actions.prepare({...admin,actionWorkflows:[]},r.id,LENOVO_SEARCH,input,key),/integration_workflow_denied/);
 const a=await actions.prepare(admin,r.id,LENOVO_SEARCH,input,key);assert.equal((await actions.prepare(admin,r.id,LENOVO_SEARCH,input,key)).id,a.id);
 await assert.rejects(actions.prepare(admin,r.id,LENOVO_SEARCH,{minMemoryGB:16},key),/idempotency_conflict/);
 assert.equal((await actions.list(admin,r.id)).catalog[0]!.confirmationRequired,false);
 const claimed=await control.claim(randomUUID());assert.ok(claimed);assert.deepEqual(await actions.inspectSearch(claimed.job),input);
 const result=await searchCatalog(input,async()=>({data:{page:1,pageSize:40,pageCount:0,count:0,currencyCode:'USD',data:[]}}),new AbortController().signal);
 const {lenovoSearch}=await import('../../src/adapters/lenovo-search.ts');
 const {SEARCH_CONTEXT}=await import('../../src/adapters/lenovo-search-contract.ts');const phases:string[]=[];
 const output=await lenovoSearch(control,config,claimed.runtime,claimed.job,session,new AbortController().signal,async(_root,stage,_runtime,job)=>{
  phases.push(job.kind);const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
  if(job.kind==='health'){new SnapshotStore(join(stage,'data'),enc).commit(lenovoFixtureSnapshot(0));enc.write(join(stage,'state/session.enc'),session,SESSION_CONTEXT);}
  else {assert.equal(job.kind,'search');assert.deepEqual(enc.read(join(stage,'state/search-input.enc'),SEARCH_CONTEXT),input);assert.deepEqual(enc.read(join(stage,'state/session.enc'),SESSION_CONTEXT),session);enc.write(join(stage,'data/search-result.enc'),result,SEARCH_CONTEXT);}
  return {outcome:'success'};
 });assert.deepEqual(phases,['health','search']);assert.equal(existsSync(join(workDir,claimed.job.id)),false);
 await control.complete(claimed.job,output.session,output.result,output.summary);
 const detail=await actions.detail(admin,r.id,a.id);assert.equal(detail.state,'succeeded');assert.equal(detail.submittedAt,null);assert.equal(detail.confirmedAt,null);assert.deepEqual(detail.result,result);
 await assert.rejects(actions.confirm(admin,r.id,a.id,'anything'),/action_not_supported/);
 const cancelled=await actions.prepare(admin,r.id,LENOVO_SEARCH,input,randomUUID());await actions.cancel(admin,r.id,cancelled.id);await control.tick();
 assert.equal((await actions.detail(admin,r.id,cancelled.id)).state,'cancelled');
 await control.setState(admin,r.id,'disabled');await assert.rejects(actions.prepare(admin,r.id,LENOVO_SEARCH,input,randomUUID()));
});

test('Lenovo assisted handoff and quote verification are scoped, read-only and preserve uncertain writes',async()=>{
 const {LENOVO_SEARCH,SEARCH_CONTEXT,searchInput}=await import('../../src/adapters/lenovo-search-contract.ts');
 const {LENOVO_HANDOFF,LENOVO_VERIFY_QUOTE,ASSISTED_CONTEXT,verifyQuote}=await import('../../src/adapters/lenovo-assisted-contract.ts');
 const {assistedDevice,assistedQuote}=await import('../lenovo-assisted-fixtures.ts');const {lenovoAssisted}=await import('../../src/adapters/lenovo-assisted.ts');
 const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Invented assisted Lenovo',config:lenovoFixtureConfig});
 const session=lenovoFixtureSession(),candidate=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());const verified=await control.claim(randomUUID());assert.ok(verified);await control.complete(verified.job,session,lenovoFixtureSnapshot(0),{complete:true});
 const actions=new Actions(control),search=await actions.prepare(admin,r.id,LENOVO_SEARCH,{},randomUUID()),sj=await control.claim(randomUUID());assert.ok(sj);
 const result={workflow:LENOVO_SEARCH,complete:true,input:searchInput({}),devices:[assistedDevice]};await actions.stageSearch(sj.job,result);await control.complete(sj.job,session,lenovoFixtureSnapshot(0),{complete:true});
 const input={searchActionId:search.id,sku:assistedDevice.sku,quantity:1,quoteName:'Invented replacement',quoteDescription:'Invented business laptop'};
 await assert.rejects(actions.prepare(admin,r.id,'lenovo.add_device_to_cart@1',{searchActionId:search.id,sku:input.sku,quantity:1},randomUUID()),/lenovo_manual_handoff_required/);
 await assert.rejects(actions.prepare({...admin,actionWorkflows:[LENOVO_HANDOFF]},r.id,LENOVO_HANDOFF,input,randomUUID()),/integration_workflow_denied/);
 await assert.rejects(actions.prepare(admin,r.id,LENOVO_HANDOFF,{...input,sku:'WRONG01'},randomUUID()),/action_source_invalid/);
 const legacyId=randomUUID(),legacyBlob=randomUUID(),legacyInput={searchActionId:search.id,sku:input.sku,quantity:1},owner=await control.runtime(db,r.id);control.blobs.put(owner,legacyBlob,'config',legacyInput);
 await db.query("INSERT INTO runtime_actions(id,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,idempotency_key,state,phase,submitted_at) VALUES($1,$2,'lenovo.add_device_to_cart@1',$3,$4,'invented','invented-cart',$5,$6,'uncertain','execute',clock_timestamp())",[legacyId,r.id,admin.id,legacyBlob,owner.config_blob,randomUUID()]);
 await assert.rejects(actions.confirm(admin,r.id,legacyId,'anything'),/lenovo_manual_handoff_required/);
 const key=randomUUID(),a=await actions.prepare(admin,r.id,LENOVO_HANDOFF,input,key);assert.equal((await actions.prepare(admin,r.id,LENOVO_HANDOFF,input,key)).id,a.id);
 assert.equal((await actions.list(admin,r.id)).catalog.length,5);assert.equal((await actions.list(admin,r.id)).catalog.filter(x=>x.confirmationRequired).length,2);
 const modes:string[]=[];const execute:typeof import('../../src/adapters/lenovo.ts').runPython=async(_root,stage,_r,job)=>{modes.push(job.kind);const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));if(job.kind==='health'){new SnapshotStore(join(stage,'data'),enc).commit(lenovoFixtureSnapshot(0));enc.write(join(stage,'state/session.enc'),session,SESSION_CONTEXT);}else if(job.kind==='search')enc.write(join(stage,'data/search-result.enc'),result,SEARCH_CONTEXT);else{assert.equal(job.kind,'quote-read');const p=enc.read(join(stage,'state/assisted-input.enc'),ASSISTED_CONTEXT) as any;enc.write(join(stage,'data/assisted-result.enc'),verifyQuote(assistedQuote(),p.handoff,'900719925474099999'),ASSISTED_CONTEXT);}return{outcome:'success'};};
 const run=async()=>{const claim=await control.claim(randomUUID());assert.ok(claim);const out=await lenovoAssisted(control,config,claim.runtime,claim.job,session,new AbortController().signal,execute);await control.complete(claim.job,out.session,out.result,out.summary);};
 await run();const handoff=await actions.detail(admin,r.id,a.id);assert.equal(handoff.state,'succeeded');assert.equal((handoff.result as any).status,'awaiting_manual_save');assert.equal(handoff.submittedAt,null);await assert.rejects(actions.confirm(admin,r.id,a.id,'x'),/action_not_supported/);
 const q=await actions.prepare(admin,r.id,LENOVO_VERIFY_QUOTE,{handoffActionId:a.id,quoteReference:'QTEST12345'},randomUUID());await run();const checked=await actions.detail(admin,r.id,q.id);assert.equal((checked.result as any).verified,true);assert.equal(checked.confirmedAt,null);assert.equal(checked.submittedAt,null);assert.deepEqual(modes,['health','search','health','quote-read']);assert.equal((await actions.detail(admin,r.id,legacyId)).state,'uncertain');
});


test('Autodesk performs exactly one canonical recovery refresh after a 401 and preserves checkpoint diagnostics',async()=>{
 const {runtime:r,value}=await adVerified(adFixtureRefreshSession(3600,'invented-ready-'+randomUUID())),c=await adClaim(r);
 const seen:string[]=[],next='invented-new-'+randomUUID();let reads=0;
 const execute:typeof import('../../src/adapters/lenovo.ts').runPython=async(...args)=>{if(args[3].kind!=='renew'&&++reads===1)throw new ControlError('authentication_required',409,{stage:'identity',httpStatus:401,endpoint:'profile'});return adExecute(next,false,seen)(...args);};
 const out=await autodesk(control,config,c.runtime,c.job,value,new AbortController().signal,execute);
 assert.equal(out.summary.recoveryAttempted,true);assert.equal(out.summary.renewalStatus,'refreshed');assert.equal(reads,2);assert.equal(seen.length,1);
 await control.complete(c.job,out.session,out.result,out.summary);await control.setState(admin,r.id,'disabled');
});
test('Autodesk permission failure does not consume refresh; a second 401 cannot repeat rotation',async()=>{
 for(const reason of ['permission_denied','authentication_required']){
  const {runtime:r,value}=await adVerified(adFixtureRefreshSession(3600,'invented-ready-'+randomUUID())),c=await adClaim(r),seen:string[]=[];
  const execute:typeof import('../../src/adapters/lenovo.ts').runPython=async(...args)=>{if(args[3].kind==='renew')return adExecute('invented-new-'+randomUUID(),false,seen)(...args);throw new ControlError(reason,409,{stage:'users',httpStatus:reason==='permission_denied'?403:401});};
  let error:ControlError|undefined;try{await autodesk(control,config,c.runtime,c.job,value,new AbortController().signal,execute);}catch(e){assert.ok(e instanceof ControlError);error=e;}
  assert.ok(error);assert.equal(seen.length,reason==='permission_denied'?0:1);assert.equal((error.diagnostics as any).httpStatus,reason==='permission_denied'?403:401);
  await control.fail(c.job,error.message,error.diagnostics);await control.setState(admin,r.id,'disabled');
 }
});
test('a third product login failure retains recovery intent while an unhealthy shared login waits for recovery',async()=>{
 const r=await acceptedRocket(),c=await connection();await auth.link(admin,r.id,c.id);await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);
 await auth.state(admin,c.id,'paused');
 for(const reason of ['source_schema_invalid','source_unavailable','authentication_required']){
  await new SessionManager(control).check(admin,'runtime',r.id);const claim=await control.claim(randomUUID());assert.ok(claim);assert.equal(claim.runtime.id,r.id);await control.fail(claim.job,reason);
 }
 const failed=await control.runtime(db,r.id);assert.equal(failed.health,'needs_login');assert.equal(failed.desired_state,'enabled');assert.equal(failed.maintenance_enabled,true);assert.equal(failed.next_check_at,null);
 await auth.tick();assert.equal((await db.query("SELECT count(*)::int AS n FROM auth_jobs WHERE runtime_id=$1",[r.id])).rows[0].n,0);
 await auth.state(admin,c.id,'enabled');await auth.tick();assert.equal((await db.query("SELECT count(*)::int AS n FROM auth_jobs WHERE runtime_id=$1 AND kind='recover' AND state='queued'",[r.id])).rows[0].n,1);
 await control.setState(admin,r.id,'disabled');await auth.state(admin,c.id,'paused');
});
test('passive observations retain lineage, bounded gaps and after-target reads without changing production schedules',async()=>{
 const {runtime:r,value}=await adVerified(adFixtureRefreshSession(3600,'invented-observe-'+randomUUID()));const manager=new SessionManager(control),monitor=new SessionObservations(control);
 await control.setState(admin,r.id,'enabled');await manager.policy(admin,'runtime',r.id,true,300);
 await assert.rejects(monitor.start(viewer,'runtime',r.id),/forbidden/);await assert.rejects(monitor.list({...viewer,runtimes:[]},'runtime',r.id),/not_found/);
 const o=await monitor.start(admin,'runtime',r.id);await assert.rejects(monitor.start(admin,'runtime',r.id),/observation_running/);
 await db.query("UPDATE session_observations SET started_at=clock_timestamp()-interval '24 hours',last_success_at=clock_timestamp() WHERE id=$1",[o.id]);
 const claim=await adClaim(await control.runtime(db,r.id));const out=await autodesk(control,config,claim.runtime,claim.job,value,new AbortController().signal,adExecute('invented-not-needed'));
 await control.complete(claim.job,out.session,out.result,out.summary);let observed=(await monitor.list(viewer,'runtime',r.id))[0];assert.deepEqual(observed.passed_hours,[24]);assert.equal(observed.successful_checks,1);
 // The fixed seven-day checkpoint only counts an actual after-target job.
 await db.query("UPDATE session_observations SET started_at=clock_timestamp()-interval '168 hours',passed_hours=ARRAY[24,72],last_success_at=clock_timestamp() WHERE id=$1",[o.id]);
 const again=await adClaim(await control.runtime(db,r.id));const next=await autodesk(control,config,again.runtime,again.job,out.session,new AbortController().signal,adExecute('invented-not-needed'));await control.complete(again.job,next.session,next.result,next.summary);
 observed=(await monitor.list(viewer,'runtime',r.id))[0];assert.equal(observed.status,'completed');assert.deepEqual(observed.passed_hours,[24,72,168]);assert.equal((await control.runtime(db,r.id)).desired_state,'enabled');
 const gap=await monitor.start(admin,'runtime',r.id);await db.query("UPDATE session_observations SET last_success_at=clock_timestamp()-interval '16 minutes' WHERE id=$1",[gap.id]);await monitor.tick();assert.equal((await monitor.list(viewer,'runtime',r.id))[0].reason,'observation_gap');
 await monitor.start(admin,'runtime',r.id);await control.import(admin,r.id,value);assert.equal((await monitor.list(viewer,'runtime',r.id))[0].status,'stopped');await control.setState(admin,r.id,'disabled');
});
test('passive shared-login observation counts identity-verified native rotation and stops on a failed check',async()=>{
 const c=await connection();await auth.state(admin,c.id,'enabled');const monitor=new SessionObservations(control),o=await monitor.start(admin,'connection',c.id);
 await auth.check(admin,c.id);const claim=await auth.claim(randomUUID());assert.ok(claim);await auth.finish(claim.job,{session:k1FixtureSession(2),refreshed:true});
 const observed=(await monitor.list(viewer,'connection',c.id))[0];assert.equal(observed.renewal_count,1);assert.equal(observed.successful_checks,1);assert.equal(observed.id,o.id);
 await auth.check(admin,c.id);const bad=await auth.claim(randomUUID());assert.ok(bad);await auth.finish(bad.job,{failure:'authentication_required',diagnostics:{stage:'identity',refreshAttempted:true,refreshHttpStatus:401,token:'invented-secret'}});
 assert.equal((await monitor.list(viewer,'connection',c.id))[0].status,'failed');
 const events=(await new Integrations(control).events({...viewer,runtimes:[c.id]},new URLSearchParams({type:'session.check_failed',limit:'100'}))).events;
 assert.equal((events[0].data as any).diagnostics.refreshHttpStatus,401);assert.ok(!JSON.stringify(events).includes('invented-secret'));
});


test('observation requires an after-target read and rejects gaps, changed lineage and cancelled-owner resurrection',async()=>{
 const {runtime:r}=await adVerified(adFixtureRefreshSession(3600,'invented-edge-'+randomUUID())),monitor=new SessionObservations(control);
 await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);const o=await monitor.start(admin,'runtime',r.id);
 await db.query("UPDATE session_observations SET started_at=clock_timestamp()-interval '24 hours',last_success_at=clock_timestamp() WHERE id=$1",[o.id]);
 await transaction(db,tx=>monitor.success(tx,'runtime',r.id,r.current_session,r.current_session!,new Date(Date.now()-60000),false));assert.deepEqual((await monitor.list(viewer,'runtime',r.id))[0].passed_hours,[]);
 await transaction(db,tx=>monitor.success(tx,'runtime',r.id,randomUUID(),r.current_session!,new Date(),false));assert.equal((await monitor.list(viewer,'runtime',r.id))[0].reason,'session_lineage_changed');
 await monitor.start(admin,'runtime',r.id);await control.setState(admin,r.id,'disabled');assert.equal((await monitor.list(viewer,'runtime',r.id))[0].status,'stopped');await assert.rejects(monitor.start(admin,'runtime',r.id),/fresh_verification_required/);
});
test('failure notifications project diagnostic values and expose missing coverage without disclosing webhook destinations',async()=>{
 const {runtime:r}=await adVerified(),integrations=new Integrations(control);let status=await integrations.status({...viewer,runtimes:[r.id]});assert.equal(status.owners[0].notifications.configured,false);
 const hook=await integrations.createWebhook(admin,{label:'Invented renewal alerts',url:'https://receiver.example.test/session?private=must-not-export',ownerIds:[r.id]});
 status=await integrations.status({...viewer,runtimes:[r.id]});assert.equal(status.owners[0].notifications.configured,true);assert.ok(!JSON.stringify(status).includes('must-not-export'));
 const c=await adClaim(r);await control.fail(c.job,'permission_denied',{stage:'catalog',httpStatus:403,refreshAttempted:false,token:'must-not-export',providerError:'must-not-export'});
 const events=(await integrations.events({...viewer,runtimes:[r.id]},new URLSearchParams({type:'session.check_failed',limit:'100'}))).events;
 assert.deepEqual((events[0].data as any).diagnostics,{stage:'catalog',httpStatus:403,refreshAttempted:false});assert.ok(!JSON.stringify(events).includes('must-not-export'));await integrations.updateWebhook(admin,hook.id,{enabled:false});await control.setState(admin,r.id,'disabled');
});

test('observation maintenance skips a publishing owner and records queue failure without changing its schedules',async()=>{
 const {runtime:r}=await adVerified(),monitor=new SessionObservations(control);await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);await monitor.start(admin,'runtime',r.id);
 const lock=await db.connect();try{await lock.query('BEGIN');await lock.query('SELECT id FROM runtimes WHERE id=$1 FOR UPDATE',[r.id]);await lock.query("SELECT pg_advisory_xact_lock(hashtextextended('rba:integration-events:'||$1,0))",[r.tenant_id]);await monitor.tick();assert.equal((await monitor.list(viewer,'runtime',r.id))[0].status,'running');}finally{await lock.query('ROLLBACK');lock.release();}
 const j=await control.enqueue(admin,r.id,'health',null,randomUUID());await db.query("UPDATE jobs SET state='failed',reason='queue_deadline',finished_at=clock_timestamp() WHERE id=$1",[j.id]);await monitor.tick();const ended=(await monitor.list(viewer,'runtime',r.id))[0];assert.equal(ended.status,'inconclusive');assert.equal(ended.first_failure_job,j.id);assert.equal((await control.runtime(db,r.id)).desired_state,'enabled');await control.setState(admin,r.id,'disabled');
});
test('observation API requires admin and CSRF, supports polling and stops without disabling upkeep',async()=>{
 const {runtime:r}=await adVerified();await control.setState(admin,r.id,'enabled');await new SessionManager(control).policy(admin,'runtime',r.id,true,300);
 const token=randomUUID(),apiConfig={...config,origin:'http://127.0.0.1:8787',users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')}]};
 const server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;apiConfig.origin=url;
 const post=(path:string,body:unknown,headers:Record<string,string>)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 try{const login=await post('/api/login',{token},{Origin:url}),cookie=login.headers.get('set-cookie')!.split(';')[0],authHeaders={Origin:url,Cookie:cookie,'X-CSRF-Token':(await login.json()).csrf},path=`/api/session-manager/runtime/${r.id}`;
  assert.equal((await post(path+'/observe',{},authHeaders)).status,201);assert.equal((await post(path+'/stop-observation',{}, {...authHeaders,'X-CSRF-Token':'wrong'})).status,403);
  const detail=await (await fetch(url+path,{headers:{Cookie:cookie}})).json();assert.equal(detail.observations[0].status,'running');assert.equal((await post(path+'/stop-observation',{},authHeaders)).status,200);assert.equal((await control.runtime(db,r.id)).maintenance_enabled,true);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));await control.setState(admin,r.id,'disabled');}
});

registerLenovoNativeCommerceTests(control,config,admin);
