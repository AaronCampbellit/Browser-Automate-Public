import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {existsSync} from 'node:fs';
import type {Control} from '../../src/orchestrator/control.ts';
import type {Settings} from '../../src/orchestrator/config.ts';
import type {Actor} from '../../src/orchestrator/types.ts';
import {ControlError} from '../../src/orchestrator/types.ts';
import {Actions} from '../../src/orchestrator/actions.ts';
import {EncryptedFiles,SESSION_CONTEXT} from '../../src/crypto.ts';
import {SnapshotStore} from '../../src/storage.ts';
import {lenovoCommerce} from '../../src/adapters/lenovo-commerce.ts';
import type {runPython} from '../../src/adapters/lenovo.ts';
import {LENOVO_SEARCH,SEARCH_CONTEXT,searchInput} from '../../src/adapters/lenovo-search-contract.ts';
import {LENOVO_NATIVE_CART,LENOVO_NATIVE_QUOTE,LENOVO_CART,COMMERCE_CONTEXT,COMMERCE_RESPONSE,cartSnapshot,cartWorkflow} from '../../src/adapters/lenovo-commerce-contract.ts';
import {actionHash} from '../../src/adapters/bluebeam-action-contract.ts';
import {lenovoFixtureConfig,lenovoFixtureSession,lenovoFixtureSnapshot} from '../lenovo-fixtures.ts';
import {assistedDevice} from '../lenovo-assisted-fixtures.ts';
import {commerceCart} from '../lenovo-commerce-fixtures.ts';

export function registerLenovoNativeCommerceTests(control:Control,config:Settings,admin:Actor){
 async function fixture(){
  const actions=new Actions(control),r=await control.create({tenant:admin.tenant,accountRef:randomUUID(),site:'lenovo',tier:'test',label:'Invented native Lenovo',config:lenovoFixtureConfig}),session=lenovoFixtureSession();
  const candidate=await control.import(admin,r.id,session);await control.enqueue(admin,r.id,'verify',candidate.id,randomUUID());
  const verified=await control.claim(randomUUID());assert.ok(verified);await control.complete(verified.job,session,lenovoFixtureSnapshot(0),{complete:true});
  const search=await actions.prepare(admin,r.id,LENOVO_SEARCH,{},randomUUID()),sj=await control.claim(randomUUID());assert.ok(sj);
  const result={workflow:LENOVO_SEARCH,complete:true,input:searchInput({}),devices:[assistedDevice]};await actions.stageSearch(sj.job,result);await control.complete(sj.job,session,lenovoFixtureSnapshot(0),{complete:true});
  const input={searchActionId:search.id,sku:assistedDevice.sku,quantity:1},state={filled:false,price:assistedDevice.price,url:assistedDevice.url,deny:false,receiptComplete:true},modes:string[]=[];
  const execute:typeof runPython=async(_root,stage,_runtime,job)=>{
   modes.push(job.kind);const enc=new EncryptedFiles(join(stage,'credentials/key.pem'));
   if(job.kind==='health'){new SnapshotStore(join(stage,'data'),enc).commit(lenovoFixtureSnapshot(0));enc.write(join(stage,'state/session.enc'),session,SESSION_CONTEXT);}
   else if(job.kind==='search')enc.write(join(stage,'data/search-result.enc'),{...result,devices:[{...assistedDevice,price:state.price,url:state.url}]},SEARCH_CONTEXT);
   else {
    const p=enc.read(join(stage,'state/action-input.enc'),COMMERCE_CONTEXT) as any;
    if(job.kind==='action-preflight')enc.write(join(stage,'data/action-result.enc'),{cart:cartSnapshot(commerceCart(state.filled)),...(p.reconcile?state.deny&&!state.filled?{outcome:'rejected',confirmationCart:cartSnapshot(commerceCart(false)),message:'Rejection and unchanged empty cart verified.'}:{outcome:'present',message:'Presence verified; attribution remains uncertain.'}:{})},COMMERCE_CONTEXT);
    else{
     assert.equal(job.kind,'native-act');assert.ok(Date.parse(p.until)>Date.now());
     if(cartWorkflow(p.workflow))assert.equal(p.deviceUrl,state.url);
     const receipt={status:state.deny?403:200,text:state.deny?'Access Denied':'{"status":200,"data":{"id":"12345"}}',bodyComplete:state.receiptComplete};enc.write(join(stage,'data/action-response.enc'),receipt,COMMERCE_RESPONSE);
     if(state.deny)throw new ControlError('permission_denied');
     state.filled=true;const cart=cartSnapshot(commerceCart(true));
     enc.write(join(stage,'data/action-result.enc'),cartWorkflow(p.workflow)?{cart,outcome:'added',message:'Selected device verified in cart.'}:{quote:{id:'12345',quoteNumber:'QTEST12345',url:'https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=12345',...cart},outcome:'created',message:'Quote saved and verified.'},COMMERCE_CONTEXT);
    }
   }return {outcome:'success'};
  };
  const run=async(failure?:string)=>{
   const claim=await control.claim(randomUUID());assert.ok(claim);assert.equal(claim.runtime.id,r.id);
   if(failure){await assert.rejects(lenovoCommerce(control,config,claim.runtime,claim.job,session,new AbortController().signal,execute),new RegExp(failure));await control.fail(claim.job,failure);}
   else{const out=await lenovoCommerce(control,config,claim.runtime,claim.job,session,new AbortController().signal,execute);await control.complete(claim.job,out.session,out.result,out.summary);}
   assert.equal(existsSync(join(config.workDir,claim.job.id)),false);
  };
  const preview=async()=>{const a=await actions.prepare(admin,r.id,LENOVO_NATIVE_CART,input,randomUUID());await run();return actions.detail(admin,r.id,a.id);};
  return {r,actions,search,input,state,modes,run,preview};
 }
 test('Lenovo native cart then quote require independent previews, exact workflow grants and one canonical submission each',async()=>{
  const f=await fixture(),{r,actions}=f,oldGrant={...admin,actionWorkflows:[LENOVO_SEARCH,LENOVO_CART]};
  await assert.rejects(actions.prepare(oldGrant,r.id,LENOVO_NATIVE_CART,f.input,randomUUID()),/integration_workflow_denied/);
  await assert.rejects(actions.prepare({...admin,actionWorkflows:[LENOVO_NATIVE_CART]},r.id,LENOVO_NATIVE_CART,f.input,randomUUID()),/integration_workflow_denied/);
  await assert.rejects(actions.prepare(admin,r.id,LENOVO_NATIVE_CART,{...f.input,sku:'WRONG01'},randomUUID()),/action_source_invalid/);
  const a=await f.preview();assert.equal(a.state,'ready');assert.equal(a.submittedAt,null);assert.equal((a.preview as any).transport,'chromium');
  await assert.rejects(actions.confirm(oldGrant,r.id,a.id,a.previewHash),/integration_workflow_denied/);
  await assert.rejects(actions.confirm(admin,r.id,a.id,'wrong'),/preview_changed/);
  await actions.confirm(admin,r.id,a.id,a.previewHash);await actions.confirm(admin,r.id,a.id,a.previewHash);await f.run();
  assert.equal((await actions.detail(admin,r.id,a.id)).state,'succeeded');assert.equal(f.modes.filter(x=>x==='native-act').length,1);
  const quoteInput={cartActionId:a.id,quoteName:'Invented quote',quoteDescription:'Invented description'},q=await actions.prepare(admin,r.id,LENOVO_NATIVE_QUOTE,quoteInput,randomUUID());await f.run();
  const qp=await actions.detail(admin,r.id,q.id);assert.equal(qp.state,'ready');assert.equal(qp.submittedAt,null);assert.equal(f.modes.filter(x=>x==='native-act').length,1);
  await actions.confirm(admin,r.id,q.id,qp.previewHash);await f.run();const saved=await actions.detail(admin,r.id,q.id);assert.equal(saved.state,'succeeded');assert.equal((saved.result as any).quote.id,'12345');assert.equal(f.modes.filter(x=>x==='native-act').length,2);
  const rows=(await control.db.query('SELECT response_blob FROM runtime_actions WHERE id=ANY($1::uuid[])',[[a.id,q.id]])).rows;assert.ok(rows.every(x=>x.response_blob));
 });
 test('Lenovo native actions preserve legacy resource locks and unknown submissions reconcile without replay',async()=>{
  const f=await fixture(),{r,actions}=f,a=await f.preview(),owner=await control.runtime(control.db,r.id),legacyId=randomUUID(),blob=randomUUID();
  control.blobs.put(owner,blob,'config',f.input);
  await control.db.query("INSERT INTO runtime_actions(id,runtime_id,workflow,actor,input_blob,input_hash,resource_hash,config_blob,idempotency_key,state,phase,submitted_at) VALUES($1,$2,$3,$4,$5,'invented',$6,$7,$8,'uncertain','execute',clock_timestamp())",[legacyId,r.id,LENOVO_CART,admin.id,blob,actionHash(['lenovo',r.id,'cart-and-quote']),owner.config_blob,randomUUID()]);
  await assert.rejects(actions.confirm(admin,r.id,a.id,a.previewHash),/action_resource_busy/);assert.equal((await actions.detail(admin,r.id,legacyId)).state,'uncertain');
  // Separate invented runtime for the denial test; never unlock the legacy record.
  const d=await fixture(),p=await d.preview();d.state.deny=true;await d.actions.confirm(admin,d.r.id,p.id,p.previewHash);await d.run('permission_denied');
  const uncertain=await d.actions.detail(admin,d.r.id,p.id);assert.equal(uncertain.state,'uncertain');assert.ok(uncertain.submittedAt);
  const row=(await control.db.query('SELECT response_blob FROM runtime_actions WHERE id=$1',[p.id])).rows[0];assert.equal((control.blobs.get(await control.runtime(control.db,d.r.id),row.response_blob,'result') as any).status,403);
  d.state.filled=true;await d.actions.reconcile(admin,d.r.id,p.id);await d.run();assert.equal((await d.actions.detail(admin,d.r.id,p.id)).state,'succeeded');assert.equal(d.modes.filter(x=>x==='native-act').length,1);
  assert.equal((await actions.detail(admin,r.id,legacyId)).state,'uncertain');
 });
 test('A truncated Lenovo denial cannot release the cart lock through negative reconciliation',async()=>{
  const f=await fixture(),a=await f.preview();f.state.deny=true;f.state.receiptComplete=false;
  await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);await f.run('permission_denied');
  await f.actions.reconcile(admin,f.r.id,a.id);await f.run('action_result_invalid');
  assert.equal((await f.actions.detail(admin,f.r.id,a.id)).state,'uncertain');
  const next=await f.preview();await assert.rejects(f.actions.confirm(admin,f.r.id,next.id,next.previewHash),/action_resource_busy/);
  assert.equal(f.modes.filter(x=>x==='native-act').length,1);
 });
 test('Complete Lenovo cart denials reconcile as failed without replay and require a new confirmation',async()=>{
  const f=await fixture(),a=await f.preview();f.state.deny=true;await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);await f.run('permission_denied');
  const before=(await control.db.query('SELECT response_blob,submitted_at,confirmed_at FROM runtime_actions WHERE id=$1',[a.id])).rows[0];
  await f.actions.reconcile(admin,f.r.id,a.id);await f.run();const rejected=await f.actions.detail(admin,f.r.id,a.id);
  assert.equal(rejected.state,'failed');assert.equal((rejected.result as any).outcome,'rejected');assert.equal(f.modes.filter(x=>x==='native-act').length,1);
  assert.deepEqual((await control.db.query('SELECT response_blob,submitted_at,confirmed_at FROM runtime_actions WHERE id=$1',[a.id])).rows[0],before);
  assert.equal((await control.db.query('SELECT 1 FROM incidents WHERE action_id=$1 AND resolved_at IS NULL',[a.id])).rowCount,0);
  await assert.rejects(f.actions.confirm(admin,f.r.id,a.id,a.previewHash),/preview_expired/);
  const next=await f.preview();assert.equal(next.state,'ready');assert.equal(next.submittedAt,null);assert.equal(f.modes.filter(x=>x==='native-act').length,1);
  f.state.deny=false;await f.actions.confirm(admin,f.r.id,next.id,next.previewHash);await f.run();assert.equal((await f.actions.detail(admin,f.r.id,next.id)).state,'succeeded');assert.equal((await f.actions.detail(admin,f.r.id,a.id)).state,'failed');
 });
 test('Lenovo native actions reject changed prices before reservation and recognize an already-present device without a write',async()=>{
  const f=await fixture(),a=await f.preview();f.state.price=9999;await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);await f.run('action_precondition_changed');
  const failed=await f.actions.detail(admin,f.r.id,a.id);assert.equal(failed.submittedAt,null);assert.equal(failed.state,'failed');assert.equal(f.modes.includes('native-act'),false);
  f.state.filled=true;const present=await f.preview();assert.equal((present.preview as any).operation,'already_present');await f.actions.confirm(admin,f.r.id,present.id,present.previewHash);await f.run();assert.equal((await f.actions.detail(admin,f.r.id,present.id)).submittedAt,null);assert.equal(f.modes.includes('native-act'),false);
 });
 test('Lenovo native product navigation cannot change after its preview',async()=>{
  const f=await fixture(),a=await f.preview();f.state.url=f.state.url.replace('/invented/','/changed/');
  await f.actions.confirm(admin,f.r.id,a.id,a.previewHash);await f.run('action_precondition_changed');
  const failed=await f.actions.detail(admin,f.r.id,a.id);assert.equal(failed.submittedAt,null);assert.equal(failed.state,'failed');assert.equal(f.modes.includes('native-act'),false);
 });
}
