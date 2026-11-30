import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, existsSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Control } from '../../src/orchestrator/control.ts';
import type { DB } from '../../src/orchestrator/db.ts';
import { transaction } from '../../src/orchestrator/db.ts';
import type { Actor, Runtime } from '../../src/orchestrator/types.ts';
import type { Settings } from '../../src/orchestrator/config.ts';
import { Collections } from '../../src/orchestrator/collections.ts';
import { Integrations } from '../../src/orchestrator/integrations.ts';
import { signWebhook } from '../../src/orchestrator/webhook-transport.ts';
import { SessionManager } from '../../src/orchestrator/session-manager.ts';
import { SessionCaptures } from '../../src/orchestrator/session-captures.ts';
import { AuthConnections } from '../../src/orchestrator/auth-connections.ts';
import { api } from '../../src/api/server.ts';
import { lenovoFixtureConfig, lenovoFixtureSession, lenovoFixtureSnapshot } from '../lenovo-fixtures.ts';
import { k1FixtureConfig, k1FixtureSession } from '../kaseyaone-fixtures.ts';
import { rcFixtureConfig } from '../rocketcyber-fixtures.ts';

export function registerCollectionIntegrationTests({control,db,config,admin,viewer}:{control:Control;db:DB;config:Settings;admin:Actor;viewer:Actor}){
 const collections=new Collections(control),integrations=new Integrations(control);
 const capsule=()=>({account:'invented-account',authenticated:true,expiresAt:new Date(Date.now()+3600000).toISOString()});
 async function runtime(){return control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'synthetic',tier:'test',label:'Integration fixture',config:{account:'invented-account'}});}
 async function publish(r:Runtime,records=3){
  const value=capsule(),s=await control.import(admin,r.id,value);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());
  const c=await control.claim(randomUUID());assert.equal(c?.runtime.id,r.id);assert.ok(c);await control.complete(c.job,value,{records},{complete:true});return control.runtime(db,r.id);
 }
 async function withApi(fn:(url:string,auth:Record<string,string>,post:(path:string,value:unknown,headers?:Record<string,string>)=>Promise<Response>)=>Promise<void>){
  const token='invented-integration-admin',apiConfig={...config,users:[{...admin,tokenHash:createHash('sha256').update(token).digest('hex')},{...viewer,tokenHash:createHash('sha256').update('invented-integration-viewer').digest('hex')}]};
  const server=api(apiConfig,control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;apiConfig.origin=url;
  const post=(path:string,value:unknown,headers:Record<string,string>={})=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
  try{const login=await post('/api/login',{token},{Origin:url});const auth={Origin:url,Cookie:login.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':(await login.json()).csrf};await fn(url,auth,post);}finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
 }
 const feed=(id:string,type?:string)=>integrations.events({...viewer,runtimes:[id]},new URLSearchParams({limit:'100',...(type?{type}:{})}));
 async function failed(r:Runtime,reason='network_error',purpose:'runtime'|'session'|'check'='runtime'){
  await control.setState(admin,r.id,'enabled');
  if(purpose==='session')await new SessionManager(control).policy(admin,'runtime',r.id,true,300);
  if(purpose==='runtime')await control.enqueue(admin,r.id,'collect',null,randomUUID());else await new SessionManager(control).check(admin,'runtime',r.id);
  const c=await control.claim(randomUUID());assert.equal(c?.runtime.id,r.id);assert.ok(c);await control.fail(c.job,reason);await control.setState(admin,r.id,'paused');return c.job;
 }

 test('accepted collections keep immutable scoped JSON, exact values and change-only notifications across newer runs',async()=>{
  const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Export fixture',config:lenovoFixtureConfig});
  const hook=await integrations.createWebhook(admin,{label:'Changes fixture',url:'https://receiver.example.test/events',ownerIds:[r.id],eventTypes:['collection.changed']});
  const session=lenovoFixtureSession();
  async function save(snapshot:ReturnType<typeof lenovoFixtureSnapshot>){const s=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);await control.complete(c.job,session,snapshot,{complete:true});}
  const original=lenovoFixtureSnapshot(2);Object.assign(original,{credentials:'must-not-export'});await save(original);
  const first=(await collections.list(viewer,r.id)).collections[0],doc=await collections.get(viewer,r.id,first.id) as any;
  assert.equal(doc.data.orders[0].orderId,'900719925474099100');assert.equal(doc.data.orders[0].lines[0].quantity,'2.125');assert.equal(doc.data.orders[0].lines[0].shipments[0].estimatedArrivalDate,null);
  assert.ok(!JSON.stringify(doc).includes('must-not-export'));assert.ok(!JSON.stringify(doc).includes('accountBinding'));
  const reordered=structuredClone(original);reordered.orders.reverse();reordered.startedAt=reordered.finishedAt=new Date().toISOString();await save(reordered);
  assert.equal((await collections.list(viewer,r.id)).collections[0].changed,false);
  reordered.orders[0].lines[0].status.label='Shipped';await save(reordered);
  const history=await collections.list(viewer,r.id);assert.equal(history.collections.length,3);assert.equal(history.collections[0].changed,true);
  assert.deepEqual(await collections.get(viewer,r.id,first.id),doc);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM webhook_deliveries WHERE endpoint_id=$1',[hook.id])).rows[0].n,2);
  await assert.rejects(collections.get({...viewer,runtimes:[]},r.id,first.id),/not_found/);
  await assert.rejects(collections.get({...viewer,tenant:'other'},r.id,first.id),/not_found/);
  const row=(await db.query('SELECT blob_id FROM collections WHERE id=$1',[first.id])).rows[0];assert.ok(!readFileSync(join(config.blobDir,row.blob_id+'.enc'),'utf8').includes('PART-0'));
  await integrations.updateWebhook(admin,hook.id,{enabled:false});
 });

 test('publication rollback and stale owners cannot create collection events or webhook deliveries',async()=>{
  const r=await publish(await runtime()),before=(await feed(r.id)).events.length,source=randomUUID();
  await assert.rejects(transaction(db,async tx=>{const locked=await control.runtime(tx,r.id,undefined,'viewer',true);await collections.archive(tx,locked,null,{records:4},source);throw new Error('rollback_fixture');}),/rollback_fixture/);
  assert.equal((await collections.list(viewer,r.id)).collections.length,1);assert.equal((await feed(r.id)).events.length,before);
  await control.setState(admin,r.id,'enabled');await control.enqueue(admin,r.id,'collect',null,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);
  await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);
  await assert.rejects(control.complete(c.job,capsule(),{records:8},{complete:true}),/stale_publication/);
  assert.equal((await collections.list(viewer,r.id)).collections.length,1);await control.tick();await control.setState(admin,r.id,'paused');
 });

 test('failures bypass data-change filtering, share incident identity and resolve after a verified recovery',async()=>{
  const r=await publish(await runtime()),hook=await integrations.createWebhook(admin,{label:'Failure fixture',url:'https://receiver.example.test/events',ownerIds:[r.id],eventTypes:['collection.changed','collection.failed','incident.resolved']});
  await failed(r);await failed(r);
  const failures=(await feed(r.id,'collection.failed')).events;assert.equal(failures.length,2);assert.equal(failures[0].data.incidentId,failures[1].data.incidentId);assert.notEqual(failures[0].id,failures[1].id);
  await publish(r);
  assert.equal((await feed(r.id,'collection.changed')).events.length,1);assert.equal((await feed(r.id,'incident.resolved')).events.length,1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM webhook_deliveries WHERE endpoint_id=$1',[hook.id])).rows[0].n,3);
  await integrations.updateWebhook(admin,hook.id,{enabled:false});
 });

 test('scheduler queue deadlines, worker loss, session checks and expiry generate durable failures without duplicate expiry',async()=>{
  const r=await publish(await runtime());await control.setState(admin,r.id,'enabled');
  const q=await control.enqueue(admin,r.id,'collect',null,randomUUID());await db.query("UPDATE jobs SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",[q.id]);await control.tick();
  assert.ok((await feed(r.id,'collection.failed')).events.some(e=>e.data.reason==='queue_deadline'));
  await control.enqueue(admin,r.id,'collect',null,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);await db.query("UPDATE jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1",[c.job.id]);await control.tick();
  assert.ok((await feed(r.id,'collection.failed')).events.some(e=>e.data.reason==='worker_lost'));
  await publish(r);await failed(r,'source_unavailable','check');assert.equal((await feed(r.id,'session.check_failed')).events.length,1);
  await db.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE id=(SELECT current_session FROM runtimes WHERE id=$1)",[r.id]);await control.tick();await control.tick();
  assert.equal((await feed(r.id,'session.expired')).events.length,1);
 });

 test('renewal and verification failures stay distinct, while an operator cancellation is not a failure alert',async()=>{
  const r=await publish(await runtime());await control.setState(admin,r.id,'enabled');await db.query("UPDATE runtimes SET renewal_capability='validated' WHERE id=$1",[r.id]);
  await control.enqueue(admin,r.id,'renew',null,randomUUID());const c=await control.claim(randomUUID());assert.ok(c);await control.fail(c.job,'renewal_failed');
  assert.equal((await feed(r.id,'session.renewal_failed')).events.length,1);
  const value=capsule(),s=await control.import(admin,r.id,value);await control.enqueue(admin,r.id,'verify',s.id,randomUUID());const v=await control.claim(randomUUID());assert.ok(v);await control.fail(v.job,'account_mismatch');
  assert.equal((await feed(r.id,'session.verification_failed')).events.length,1);
  const queued=await control.enqueue(admin,r.id,'collect',null,randomUUID());await control.cancel(admin,r.id,queued.id);
  assert.equal((await feed(r.id,'collection.failed')).events.length,0);await control.setState(admin,r.id,'paused');
 });

 test('shared login failures, capture deadlines and root expiry are scoped and export no session material',async()=>{
  const auth=new AuthConnections(control),connection=await auth.create(admin,'Integration root',{...k1FixtureConfig,organizationId:'fixture-'+randomUUID()});
  await auth.upload(admin,connection.id,k1FixtureSession(100001));const c=await auth.claim(randomUUID());assert.ok(c);await auth.finish(c.job,{session:k1FixtureSession(100001)});
  await auth.check(admin,connection.id);const check=await auth.claim(randomUUID());assert.ok(check);await auth.fail(check.job,'refresh_rejected');
  assert.equal((await feed(connection.id,'session.check_failed')).events.length,1);
  const captures=new SessionCaptures(control,true),r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Capture deadline fixture',config:lenovoFixtureConfig}),capture=await captures.request(admin,'runtime',r.id);await db.query("UPDATE session_captures SET deadline_at=clock_timestamp()-interval '1 second' WHERE id=$1",[capture.id]);await captures.tick();
  assert.equal((await feed(r.id,'session.capture_failed')).events.length,1);
  const rootEvents=JSON.stringify(await feed(connection.id));assert.ok(!rootEvents.includes('invented-access'));assert.ok(!rootEvents.includes('refreshToken'));
  const restricted=await feed(r.id);assert.ok(restricted.events.every(e=>e.owner.id===r.id));
  await db.query("UPDATE auth_connections SET health='healthy' WHERE id=$1",[connection.id]);await db.query("UPDATE auth_sessions SET refresh_expires_at=clock_timestamp()-interval '1 second' WHERE id=(SELECT current_session FROM auth_connections WHERE id=$1)",[connection.id]);await auth.tick();await auth.tick();
  assert.equal((await feed(connection.id,'session.expired')).events.length,1);
 });

 test('collection schedule edits are independent of upkeep and creation uses the requested cadence after enable',async()=>{
  const r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'synthetic',tier:'test',label:'Schedule fixture',config:{account:'invented-account'},collectionIntervalSeconds:1800});
  await publish(r);await control.setState(admin,r.id,'enabled');let current=await control.runtime(db,r.id);assert.equal(current.health_interval_seconds,1800);assert.ok(current.next_check_at!.getTime()-Date.now()>1700000);
  await new SessionManager(control).policy(admin,'runtime',r.id,true,300);const old=await control.runtime(db,r.id);
  const schedule=await collections.schedule(admin,r.id,86400);assert.equal(schedule.intervalSeconds,86400);current=await control.runtime(db,r.id);
  assert.equal(current.maintenance_interval_seconds,old.maintenance_interval_seconds);assert.equal(current.next_session_check_at?.toISOString(),old.next_session_check_at?.toISOString());
  await assert.rejects(collections.schedule(viewer,r.id,300),/forbidden/);await assert.rejects(collections.schedule({...admin,runtimes:[]},r.id,300),/not_found/);
  await control.setState(admin,r.id,'paused');await collections.schedule(admin,r.id,300);await control.startContinuity(admin,r.id,24);await assert.rejects(collections.schedule(admin,r.id,300),/continuity_still_running/);await control.setState(admin,r.id,'paused');
 });

 test('action-enabled credentials require explicit known workflows and preserve existing read-only defaults',async()=>{
  const r=await runtime(),normal=await integrations.createToken(admin,{label:'Unchanged default fixture',ownerIds:[r.id]});
  assert.deepEqual(normal.permissions,['collections:read','events:read','status:read']);assert.deepEqual(normal.actionWorkflows,[]);
  assert.deepEqual((await integrations.authenticate('Bearer '+normal.token)).actor.actionWorkflows,[]);
  for(const actionWorkflows of [undefined,null,[],['*'],['autodesk.delete_user@1'],['autodesk.create_user@1','autodesk.create_user@1'],['autodesk.create_user@1',3]]){
   await assert.rejects(integrations.createToken(admin,{label:'Bad workflow fixture',ownerIds:[r.id],permissions:['actions:write'],actionWorkflows}),/invalid_action_scope/);
  }
  await assert.rejects(integrations.createToken(admin,{label:'Missing permission fixture',ownerIds:[r.id],actionWorkflows:['autodesk.create_user@1']}),/action_permission_required/);
  await withApi(async(url,auth,post)=>{
   const response=await post('/api/integrations/tokens',{label:'Scoped action fixture',ownerIds:[r.id],permissions:['actions:read','actions:write'],actionWorkflows:['autodesk.create_user@1']},auth);
   assert.equal(response.status,201);const key=await response.json();assert.deepEqual(key.actionWorkflows,['autodesk.create_user@1']);
   const listing=await (await fetch(url+'/api/integrations/tokens',{headers:auth})).json();assert.ok(listing.actionCatalog.some((a:any)=>a.id==='autodesk.create_user@1'));
   assert.deepEqual(listing.tokens.find((t:any)=>t.id===key.id).actionWorkflows,['autodesk.create_user@1']);assert.ok(!JSON.stringify(listing).includes(key.token));
  });
 });

 test('integration credentials enforce owner/tenant/permission/expiry boundaries and never bypass browser CSRF',async()=>{
  const r=await publish(await runtime()),other=await publish(await runtime());
  const token=await integrations.createToken(admin,{label:'Read fixture',ownerIds:[r.id]});
  const stored=(await db.query('SELECT token_hash FROM integration_tokens WHERE id=$1',[token.id])).rows[0];assert.notEqual(stored.token_hash,token.token);assert.ok(!JSON.stringify(await integrations.tokens(admin)).includes(token.token));
  await withApi(async(url,auth,post)=>{
   const service={Authorization:'Bearer '+token.token};
   let response=await fetch(url+`/api/runtimes/${r.id}/collections/latest?download=1`,{headers:service});assert.equal(response.status,200);assert.match(response.headers.get('content-disposition')!,/^attachment; filename="collection-/);assert.equal((await response.json()).runtime.id,r.id);
   assert.equal((await fetch(url+`/api/runtimes/${other.id}/collections/latest`,{headers:service})).status,404);
   assert.equal((await fetch(url+'/api/integrations/status',{headers:service})).status,200);
   assert.equal((await fetch(url+'/api/runtimes',{headers:service})).status,403);
   assert.equal((await post(`/api/runtimes/${r.id}/schedule`,{intervalSeconds:900},service)).status,403);
   assert.equal((await fetch(url+'/api/integrations/tokens',{headers:service})).status,403);
   assert.equal((await post(`/api/runtimes/${r.id}/schedule`,{intervalSeconds:900},{...auth,'X-CSRF-Token':'wrong'})).status,403);
   const edit=await integrations.createToken(admin,{label:'Schedule fixture',ownerIds:[r.id],permissions:['schedules:write']});
   assert.equal((await post(`/api/runtimes/${r.id}/schedule`,{intervalSeconds:900},{Authorization:'Bearer '+edit.token})).status,200);
   assert.equal((await post(`/api/runtimes/${r.id}/state`,{state:'disabled'},{Authorization:'Bearer '+edit.token})).status,403);
   await integrations.revokeToken(admin,token.id);assert.equal((await fetch(url+'/api/integrations/status',{headers:service})).status,401);
   await db.query("UPDATE integration_tokens SET expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[edit.id]);assert.equal((await post(`/api/runtimes/${r.id}/schedule`,{intervalSeconds:900},{Authorization:'Bearer '+edit.token})).status,401);
   const login=await post('/api/login',{token:'invented-integration-viewer'},{Origin:url}),viewerHeaders={Origin:url,Cookie:login.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':(await login.json()).csrf};
   assert.equal((await post('/api/integrations/tokens',{label:'Bad fixture',ownerIds:null},viewerHeaders)).status,403);
  });
  await assert.rejects(integrations.createToken(admin,{label:'Bad scope',ownerIds:[randomUUID()]}),/invalid_owner_scope/);
  await assert.rejects(integrations.createToken({...admin,runtimes:[r.id]},{label:'Bad expansion',ownerIds:null}),/forbidden/);
 });

 test('creation API applies its collection schedule and write grants cannot submit arbitrary browser jobs',async()=>{
  const scoped=await runtime();await assert.rejects(integrations.createToken(admin,{label:'Scoped runtime creation fixture',ownerIds:[scoped.id],permissions:['runtimes:write']}),/runtime_creation_requires_tenant_scope/);
  const key=await integrations.createToken(admin,{label:'Provision fixture',ownerIds:null,permissions:['runtimes:write']});
  await withApi(async(url,auth,post)=>{
   const result=await post('/api/runtimes',{site:'synthetic',tier:'test',label:'Created through API',accountRef:randomUUID(),config:{account:'invented-account'},collectionIntervalSeconds:1200},{Authorization:'Bearer '+key.token});assert.equal(result.status,201);const created=await result.json();assert.equal(created.collectionIntervalSeconds,1200);assert.equal(created.state,'paused');
   assert.equal((await post(`/api/runtimes/${created.id}/jobs`,{kind:'collect',idempotencyKey:randomUUID()},{Authorization:'Bearer '+key.token})).status,403);
   assert.equal((await post('/api/runtimes',{site:'shell',label:'Bad',accountRef:'bad'},auth)).status,400);
   assert.equal((await fetch(url+'/integrations.js')).status,200);
  });
 });

 test('webhook retries use stable event IDs and exact signed bodies with durable attempt history after restart',async()=>{
  const r=await runtime(),hook=await integrations.createWebhook(admin,{label:'Retry fixture',url:'https://receiver.example.test/events?key=invented-private',ownerIds:[r.id],eventTypes:['collection.changed']});await publish(r);
  const seen:{body:string;headers:Record<string,string>}[]=[];
  const transport=async(url:string,body:string,headers:Record<string,string>)=>{assert.match(url,/key=invented-private/);assert.equal(headers['webhook-signature'],signWebhook(hook.secret,headers['webhook-id'],headers['webhook-timestamp'],body));seen.push({body,headers});return seen.length===1?503:204;};
  assert.equal(await integrations.dispatchOne(transport),true);const first=(await integrations.deliveries(admin,hook.id)).deliveries[0];assert.equal(first.state,'queued');assert.equal(first.attemptCount,1);
  await db.query('UPDATE webhook_deliveries SET next_attempt_at=clock_timestamp() WHERE id=$1',[first.id]);await new Integrations(control).dispatchOne(transport);
  assert.equal(seen.length,2);assert.equal(seen[0].body,seen[1].body);assert.equal(seen[0].headers['webhook-id'],seen[1].headers['webhook-id']);
  const done=(await integrations.deliveries(admin,hook.id)).deliveries[0];assert.equal(done.state,'delivered');assert.equal(done.attempts.length,2);
  const listing=JSON.stringify(await integrations.webhooks(admin));assert.ok(!listing.includes(hook.secret));assert.ok(!listing.includes('invented-private'));
  await integrations.resend(admin,done.id);await integrations.dispatchOne(transport);assert.equal(seen[2].headers['webhook-id'],seen[0].headers['webhook-id']);
  await integrations.updateWebhook(admin,hook.id,{enabled:false});
 });

 test('webhook claims exclude parallel delivery, reclaim interrupted attempts and expose exhausted failures for manual resend',async()=>{
  const r=await runtime(),hook=await integrations.createWebhook(admin,{label:'Claim fixture',url:'https://receiver.example.test/events',ownerIds:[r.id],eventTypes:['collection.changed']});await publish(r);
  let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let started!:()=>void;const called=new Promise<void>(resolve=>{started=resolve;});
  const running=integrations.dispatchOne(async()=>{started();await gate;return 200;});await called;assert.equal(await integrations.dispatchOne(async()=>{throw new Error('duplicate delivery');}),false);release();await running;
  const d=(await integrations.deliveries(admin,hook.id)).deliveries[0];await integrations.resend(admin,d.id);
  await db.query("UPDATE webhook_deliveries SET state='sending',lease_until=clock_timestamp()-interval '1 second',owner=$2,cycle_attempts=7 WHERE id=$1",[d.id,randomUUID()]);
  await integrations.dispatchOne(async()=>302);
  const exhausted=(await integrations.deliveries(admin,hook.id)).deliveries[0];assert.equal(exhausted.state,'failed');assert.equal(exhausted.lastStatus,302);
  assert.equal((await feed(r.id,'webhook.delivery_failed')).events.length,1);
  await integrations.updateWebhook(admin,hook.id,{enabled:false});await assert.rejects(integrations.resend(admin,d.id),/delivery_not_resendable/);assert.equal(await integrations.dispatchOne(async()=>200),false);
  await integrations.updateWebhook(admin,hook.id,{enabled:true});await integrations.resend(admin,d.id);await integrations.dispatchOne(async()=>200);assert.equal((await integrations.deliveries(admin,hook.id)).deliveries[0].state,'delivered');await integrations.updateWebhook(admin,hook.id,{enabled:false});
 });

 test('event catch-up is scoped, paginated and commit ordered rather than dependent on webhook delivery order',async()=>{
  const r=await runtime();await publish(r);await publish(r,4);
  const actor={...viewer,runtimes:[r.id]},first=await integrations.events(actor,new URLSearchParams({limit:'1'}));assert.equal(first.events.length,1);assert.equal(first.hasMore,true);
  const next=await integrations.events(actor,new URLSearchParams({limit:'100',after:first.nextCursor}));assert.ok(next.events.length>0);assert.ok(next.events.every(e=>BigInt(e.cursor)>BigInt(first.nextCursor)));
  await assert.rejects(integrations.event({...viewer,runtimes:[]},first.events[0].id),/not_found/);
  const left=await db.connect(),right=await db.connect();try{
   await left.query('BEGIN');await right.query('BEGIN');const owner=await control.runtime(db,r.id);
   await left.query('SELECT rba_emit($1,\'runtime\',$2,$3,\'synthetic\',\'job.failed\',$4)',[admin.tenant,r.id,owner.label,{reason:'first_fixture'}]);
   let committed=false;const pending=right.query('SELECT rba_emit($1,\'runtime\',$2,$3,\'synthetic\',\'job.failed\',$4)',[admin.tenant,r.id,owner.label,{reason:'second_fixture'}]).then(async()=>{await right.query('COMMIT');committed=true;});
   await new Promise(resolve=>setTimeout(resolve,50));assert.equal(committed,false);await left.query('COMMIT');await pending;
   const events=(await feed(r.id,'job.failed')).events;assert.deepEqual(events.map(e=>e.data.reason),['first_fixture','second_fixture']);
  }finally{await left.query('ROLLBACK');await right.query('ROLLBACK');left.release();right.release();}
 });

 test('worker and scheduler health generate one failure and one recovery per transition, with tenant-safe system events',async()=>{
  const before=(await integrations.events(viewer,new URLSearchParams({type:'worker.failed',limit:'100'}))).events.length;
  await integrations.component('worker',true);await integrations.component('worker',true);await integrations.component('worker',false);
  const feed=await integrations.events(viewer,new URLSearchParams({type:'worker.failed',limit:'100'}));assert.equal(feed.events.length,before+1);
  await integrations.component('scheduler',true);await integrations.component('scheduler',false);
  assert.ok((await integrations.events(viewer,new URLSearchParams({type:'scheduler.recovered',limit:'100'}))).events.length>0);
  assert.equal((await integrations.events({...viewer,runtimes:[]},new URLSearchParams({type:'worker.failed'}))).events.length,0);
 });

 test('retained latest snapshots are seeded once without exposing storage IDs, and complete history is paginated',async()=>{
  const r=await runtime(),source=randomUUID();control.blobs.put(r,source,'result',{records:6});await db.query('UPDATE runtimes SET result_blob=$2 WHERE id=$1',[r.id,source]);
  await collections.backfill();await collections.backfill();let history=await collections.list(viewer,r.id);assert.equal(history.collections.length,1);assert.notEqual(history.collections[0].id,source);
  await transaction(db,async tx=>{const locked=await control.runtime(tx,r.id,undefined,'viewer',true);for(let i=0;i<51;i++)await collections.archive(tx,locked,null,{records:i},randomUUID());});
  history=await collections.list(viewer,r.id);assert.equal(history.collections.length,50);assert.ok(history.nextCursor);const older=await collections.list(viewer,r.id,history.nextCursor);assert.equal(older.collections.length,2);assert.equal(older.nextCursor,null);
  const doc=await collections.get(viewer,r.id,older.collections[1].id) as any;assert.equal(doc.data.records,6);assert.equal(doc.jobId,null);
  await assert.rejects(collections.list(viewer,r.id,'9999999999999999999'),/invalid_cursor/);
 });

 test('default retention keeps exactly the newest 100 and reclaims both expired collection files after commit',async()=>{
  const r=await runtime();assert.equal(r.collection_retention_limit,100);
  let first:any,last:any;
  await transaction(db,async tx=>{
   const locked=await control.runtime(tx,r.id,undefined,'viewer',true);
   for(let i=1;i<=101;i++){
    const source=randomUUID();control.blobs.put(r,source,'result',{records:i});
    const id=await collections.archive(tx,locked,null,{records:i},source);
    const row=(await tx.query('SELECT * FROM collections WHERE id=$1',[id])).rows[0];if(i===1)first=row;last=row;
    await tx.query('UPDATE runtimes SET result_blob=$2 WHERE id=$1',[r.id,source]);
   }
  });
  const history=await collections.list(viewer,r.id);assert.equal(history.retentionLimit,100);assert.equal(history.retainedCount,100);assert.equal(history.collections.length,50);
  const older=await collections.list(viewer,r.id,history.nextCursor!);assert.equal(older.collections.length,50);assert.equal(older.collections.at(-1).sequence,'2');assert.equal(older.nextCursor,null);
  assert.equal(history.collections[0].sequence,'101');await assert.rejects(collections.get(viewer,r.id,first.id),/collection_not_found/);
  const path=(id:string)=>join(config.blobDir,id+'.enc');assert.ok(existsSync(path(first.blob_id)));assert.ok(existsSync(path(first.source_blob)));
  await collections.maintain();assert.equal(existsSync(path(first.blob_id)),false);assert.equal(existsSync(path(first.source_blob)),false);
  assert.ok(existsSync(path(last.blob_id)));assert.ok(existsSync(path(last.source_blob)));assert.equal((await collections.get(viewer,r.id,'latest') as any).data.records,101);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM collection_blob_deletions WHERE runtime_id=$1',[r.id])).rows[0].n,0);
 });

 test('lowering collection limits is scoped, immediate and preserves latest results, sessions and failed-read timestamps',async()=>{
  const r=await publish(await runtime()),other=await publish(await runtime());await publish(r,4);const latestRuntime=await publish(r,5);
  const latest=await collections.get(viewer,r.id,'latest'),sessionCount=(await db.query('SELECT count(*)::int AS n FROM sessions WHERE runtime_id=$1',[r.id])).rows[0].n;
  await assert.rejects(collections.retention(viewer,r.id,1),/forbidden/);await assert.rejects(collections.retention({...admin,role:'operator'},r.id,1),/forbidden/);
  await assert.rejects(collections.retention({...admin,tenant:'other'},r.id,1),/not_found/);await assert.rejects(collections.retention({...admin,runtimes:[]},r.id,1),/not_found/);
  assert.deepEqual(await collections.retention(admin,r.id,2),{limit:2,removed:1});assert.equal((await collections.list(viewer,r.id)).retainedCount,2);
  await collections.maintain();await failed(r);await collections.maintain();assert.deepEqual(await collections.get(viewer,r.id,'latest'),latest);
  assert.equal((await control.runtime(db,r.id)).current_session,latestRuntime.current_session);assert.equal((await control.runtime(db,r.id)).result_blob,latestRuntime.result_blob);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sessions WHERE runtime_id=$1',[r.id])).rows[0].n,sessionCount);
  assert.ok(control.blobs.get(latestRuntime,latestRuntime.current_session!,'session'));assert.equal((await collections.list(viewer,other.id)).retainedCount,1);
  await collections.retention(admin,r.id,10);assert.equal((await collections.list(viewer,r.id)).retainedCount,2);
  assert.ok((await control.detail(viewer,r.id)).events.some(e=>e.kind==='collection_retention_changed'));
 });

 test('retention of one preserves change detection, increasing identities and rollback safety at the limit',async()=>{
  const r=await publish(await runtime());await collections.retention(admin,r.id,1);
  const before=(await db.query('SELECT * FROM collections WHERE runtime_id=$1',[r.id])).rows[0];
  await assert.rejects(transaction(db,async tx=>{
   const locked=await control.runtime(tx,r.id,undefined,'viewer',true);await collections.archive(tx,locked,null,{records:8},randomUUID());throw new Error('rollback_fixture');
  }),/rollback_fixture/);
  await collections.maintain();assert.ok(existsSync(join(config.blobDir,before.blob_id+'.enc')));assert.ok(existsSync(join(config.blobDir,before.source_blob+'.enc')));
  assert.equal((await collections.list(viewer,r.id)).collections[0].id,before.id);
  await publish(r);await publish(r);await collections.maintain();const latest=await collections.get(viewer,r.id,'latest') as any;
  assert.equal(latest.collectionSequence,'3');assert.equal(latest.changed,false);assert.notEqual(latest.collectionId,before.id);assert.equal((await collections.list(viewer,r.id)).retainedCount,1);
  assert.equal((await feed(r.id,'collection.changed')).events.length,1);await collections.backfill();assert.equal((await collections.list(viewer,r.id)).retainedCount,1);
 });

 test('collection cleanup retries failures and missing files while protecting the current raw result',async()=>{
  const r=await publish(await runtime()),first=(await db.query('SELECT * FROM collections WHERE runtime_id=$1',[r.id])).rows[0];
  const newest=await publish(r,4);await db.query('UPDATE runtimes SET result_blob=$2 WHERE id=$1',[r.id,first.source_blob]);await collections.retention(admin,r.id,1);
  const remove=control.blobs.removeResult;let attempted=false;
  control.blobs.removeResult=function(owner,id){if(id===first.blob_id){attempted=true;throw new Error('invented_cleanup_failure');}return remove.call(this,owner,id);};
  try{await collections.maintain();}finally{control.blobs.removeResult=remove;}
  assert.equal(attempted,true);assert.ok(existsSync(join(config.blobDir,first.source_blob+'.enc')));assert.ok(existsSync(join(config.blobDir,first.blob_id+'.enc')));
  // Simulate a crash after unlink but before the queue acknowledgement commits.
  unlinkSync(join(config.blobDir,first.blob_id+'.enc'));await db.query('UPDATE runtimes SET result_blob=$2 WHERE id=$1',[r.id,newest.result_blob]);
  await collections.maintain();await collections.maintain();assert.equal(existsSync(join(config.blobDir,first.source_blob+'.enc')),false);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM collection_blob_deletions WHERE runtime_id=$1',[r.id])).rows[0].n,0);assert.equal((await collections.get(viewer,r.id,'latest') as any).data.records,4);
 });

 test('maintenance trims existing paused history and skips files held by an active reader',async()=>{
  const r=await publish(await runtime()),old=(await db.query('SELECT * FROM collections WHERE runtime_id=$1',[r.id])).rows[0];
  await publish(r,4);await db.query('UPDATE runtimes SET collection_retention_limit=1 WHERE id=$1',[r.id]);
  const reader=await db.connect();
  try{
   await reader.query('BEGIN');await control.runtime(reader,r.id,viewer,'viewer','share');
   await collections.maintain();assert.equal((await collections.list(viewer,r.id)).retainedCount,2);assert.ok(existsSync(join(config.blobDir,old.blob_id+'.enc')));
   await reader.query('COMMIT');
  }finally{await reader.query('ROLLBACK');reader.release();}
  await collections.maintain();assert.equal((await collections.list(viewer,r.id)).retainedCount,1);assert.equal(existsSync(join(config.blobDir,old.blob_id+'.enc')),false);
  assert.equal(existsSync(join(config.blobDir,old.source_blob+'.enc')),false);assert.equal((await control.runtime(db,r.id)).desired_state,'paused');
 });

 test('collection retention API checks admin, CSRF, input, integration grants and runtime creation settings',async()=>{
  const r=await publish(await runtime());
  await withApi(async(url,auth,post)=>{
   const path=`/api/runtimes/${r.id}/collection-retention`;
   for(const limit of [0,10001,1.5,'100',null])assert.equal((await post(path,{limit},auth)).status,400);
   assert.equal((await post(path,{limit:2,extra:true},auth)).status,400);assert.equal((await post(path,{limit:2},{Cookie:auth.Cookie,Origin:url})).status,403);
   const login=await post('/api/login',{token:'invented-integration-viewer'},{Origin:url}),viewerAuth={Origin:url,Cookie:login.headers.get('set-cookie')!.split(';')[0],'X-CSRF-Token':(await login.json()).csrf};
   assert.equal((await post(path,{limit:2},viewerAuth)).status,403);
   assert.equal((await post(path,{limit:2},auth)).status,200);assert.equal((await control.runtime(db,r.id)).collection_retention_limit,2);
   const credential=await integrations.createToken(admin,{label:'Retention boundary fixture',ownerIds:[r.id],permissions:['schedules:write']});
   assert.equal((await post(path,{limit:3},{Authorization:'Bearer '+credential.token})).status,403);
   const created=await post('/api/runtimes',{site:'synthetic',tier:'test',accountRef:randomUUID(),label:'Retention creation fixture',config:{account:'invented-account'},collectionRetentionLimit:7},auth);
   assert.equal(created.status,201);const value=await created.json();assert.equal(value.collectionRetentionLimit,7);assert.equal((await control.runtime(db,value.id)).collection_retention_limit,7);
  });
 });

 test('incident APIs preserve owner scope and a UUID cursor across equal timestamps, and management changes are audited',async()=>{
  const r=await runtime();await transaction(db,async tx=>{for(let i=0;i<102;i++)await tx.query("INSERT INTO incidents(id,runtime_id,reason,opened_at) VALUES($1,$2,$3,'2026-10-28T00:00:00Z')",[randomUUID(),r.id,'fixture_'+i]);});
  const actor={...viewer,runtimes:[r.id]},first=await integrations.incidents(actor);assert.equal(first.incidents.length,100);assert.ok(first.nextCursor);const second=await integrations.incidents(actor,first.nextCursor);assert.equal(second.incidents.length,2);assert.equal(new Set([...first.incidents,...second.incidents].map(i=>i.id)).size,102);
  assert.equal((await integrations.incidents({...viewer,runtimes:[]})).incidents.length,0);
  const token=await integrations.createToken(admin,{label:'Audit fixture',ownerIds:[r.id]});await integrations.revokeToken(admin,token.id);const audit=await integrations.audit(admin);assert.ok(audit.audit.some(a=>a.kind==='token_created'&&a.resourceId===token.id));assert.ok(!JSON.stringify(audit).includes(token.token));await assert.rejects(integrations.audit(viewer),/forbidden/);
 });

 test('failed shared recovery notifies the product without granting access to the root incident or session',async()=>{
  const auth=new AuthConnections(control),root=await auth.create(admin,'Recovery root fixture',{...k1FixtureConfig,organizationId:'recovery-'+randomUUID()});await auth.upload(admin,root.id,k1FixtureSession(100002));const accepted=await auth.claim(randomUUID());assert.ok(accepted);await auth.finish(accepted.job,{session:k1FixtureSession(100002)});
  const product=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'rocketcyber',tier:'test',label:'Recovery product fixture',config:rcFixtureConfig});await auth.link(admin,product.id,root.id);await auth.recover(admin,product.id);const job=await auth.claim(randomUUID());assert.ok(job);await auth.fail(job.job,'product_sso_failed');
  const productEvents=(await feed(product.id,'session.recovery_failed')).events;assert.equal(productEvents.length,1);assert.equal(productEvents[0].data.incidentId,undefined);assert.equal(productEvents[0].data.reason,'product_sso_failed');
  assert.equal((await feed(root.id,'session.recovery_failed')).events.length,1);await assert.rejects(auth.detail({...viewer,runtimes:[product.id]},root.id),/not_found/);
 });
}
