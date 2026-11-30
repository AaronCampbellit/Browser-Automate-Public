import { randomBytes, randomUUID, createHash } from 'node:crypto';
import type { Control } from './control.ts';
import type { Actor } from './types.ts';
import { ControlError, ensure, uuid } from './types.ts';
import { transaction } from './db.ts';
import { webhookUrl, signWebhook, sendWebhook } from './webhook-transport.ts';
import type { WebhookTransport } from './webhook-transport.ts';
import { actionCatalog } from './actions.ts';

export const eventTypes=['session.observation_started','session.observation_milestone','session.observation_ended','collection.changed','collection.completed','collection.failed','job.failed',
 'session.check_failed','session.renewal_failed','session.verification_failed','session.recovery_failed','session.capture_failed','session.expired',
 'runtime.failed','runtime.health_changed','runtime.state_changed','connection.failed','connection.health_changed','connection.state_changed',
 'action.failed','incident.opened','incident.resolved','worker.failed','worker.recovered','scheduler.failed','scheduler.recovered','webhook.delivery_failed'] as const;
export const defaultEvents=['session.observation_ended','collection.changed','collection.failed','session.check_failed','session.renewal_failed','session.verification_failed',
 'session.recovery_failed','session.capture_failed','session.expired','action.failed','runtime.failed','connection.failed','incident.resolved',
 'worker.failed','worker.recovered','scheduler.failed','scheduler.recovered','webhook.delivery_failed'];
export const permissions=['collections:read','events:read','status:read','schedules:write','runtimes:write','actions:read','actions:write'];
const scope=(actor:Actor)=>actor.runtimes==='*'?null:actor.runtimes;
function label(value:unknown):string{ensure(typeof value==='string'&&value.trim().length>0&&value.length<=80&&!/[\x00-\x1f\x7f]/.test(value),'invalid_label',400);return value.trim();}
function array(value:unknown,allowed:readonly string[],code:string):string[]{ensure(Array.isArray(value)&&value.length>0&&value.length<=allowed.length&&value.every(v=>typeof v==='string'&&allowed.includes(v))&&new Set(value).size===value.length,code,400);return value;}
export function eventView(row:any){return {schemaVersion:'rba.event.v1',id:row.id,cursor:String(row.sequence),type:row.type,createdAt:row.created_at,
 owner:{kind:row.owner_kind,id:row.owner_id,label:row.owner_label,source:row.source},data:row.data};}
export class Integrations {
 private control:Control;private allowedPrivateOrigins:string[];
 constructor(control:Control,allowedPrivateOrigins:string[]=[]){this.control=control;this.allowedPrivateOrigins=allowedPrivateOrigins;}
 get db(){return this.control.db;}
 private admin(actor:Actor){ensure(actor.role==='admin'&&actor.runtimes==='*','forbidden',403);}
 private async owners(actor:Actor,value:unknown):Promise<string[]|null>{
  if(value===null){ensure(actor.runtimes==='*','forbidden',403);return null;}
  ensure(Array.isArray(value)&&value.length>0&&value.length<=100&&value.every(uuid)&&new Set(value).size===value.length,'invalid_owner_scope',400);
  const rows=(await this.db.query('SELECT id FROM runtimes WHERE tenant_id=$1 AND id=ANY($2::uuid[]) UNION ALL SELECT id FROM auth_connections WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[actor.tenant,value])).rows;
  ensure(rows.length===value.length&&value.every(id=>actor.runtimes==='*'||actor.runtimes.includes(id)),'invalid_owner_scope',400);return value;
 }
 async tokens(actor:Actor,query=new URLSearchParams()){
  this.admin(actor);const before=query.get('before'),state=query.get('state')??'all';
  ensure(before===null||uuid(before),'invalid_cursor',400);ensure(['all','active','revoked','expired'].includes(state),'invalid_token_state',400);
  const scoped=`WITH scoped AS (SELECT *,CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at<=clock_timestamp() THEN 'expired' ELSE 'active' END AS status FROM integration_tokens WHERE tenant_id=$1)`;
  const counts=(await this.db.query(`${scoped} SELECT count(*)::int AS total,count(*) FILTER(WHERE status='active')::int AS active,count(*) FILTER(WHERE status='revoked')::int AS revoked,count(*) FILTER(WHERE status='expired')::int AS expired FROM scoped`,[actor.tenant])).rows[0];
  const rows=(await this.db.query(`${scoped} SELECT id,label,owner_ids AS "ownerIds",permissions,action_workflows AS "actionWorkflows",created_at AS "createdAt",expires_at AS "expiresAt",revoked_at AS "revokedAt",last_used_at AS "lastUsedAt",status
   FROM scoped WHERE ($2='all' OR status=$2) AND ($3::uuid IS NULL OR (created_at,id)<(SELECT created_at,id FROM scoped WHERE id=$3)) ORDER BY created_at DESC,id DESC LIMIT 101`,[actor.tenant,state,before])).rows;
  return {tokens:rows.slice(0,100),nextCursor:rows.length>100?rows[99].id:null,counts,permissions,actionCatalog};
 }
 async createToken(actor:Actor,input:Record<string,unknown>){
  this.admin(actor);const name=label(input.label),owners=await this.owners(actor,input.ownerIds),grants=array(input.permissions??permissions.slice(0,3),permissions,'invalid_permissions');
  ensure(!grants.includes('runtimes:write')||owners===null,'runtime_creation_requires_tenant_scope',400);
  const hasActions=grants.some(g=>g==='actions:read'||g==='actions:write');
  const workflows=hasActions?array(input.actionWorkflows,actionCatalog.map(a=>a.id),'invalid_action_scope'):[];
  ensure(hasActions||input.actionWorkflows===undefined||Array.isArray(input.actionWorkflows)&&input.actionWorkflows.length===0,'action_permission_required',400);
  const days=input.expiresInDays??90;ensure(Number.isInteger(days)&&Number(days)>=1&&Number(days)<=365,'invalid_token_expiry',400);
  const id=randomUUID(),token='rba_'+randomBytes(32).toString('base64url'),hash=createHash('sha256').update(token).digest('hex');
  await transaction(this.db,async tx=>{
   await tx.query("INSERT INTO integration_tokens(id,tenant_id,label,token_hash,owner_ids,permissions,action_workflows,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+$8::integer*interval '1 day')",[id,actor.tenant,name,hash,owners,grants,workflows,days]);
   await tx.query('INSERT INTO integration_audit(tenant_id,actor,kind,resource_id) VALUES($1,$2,\'token_created\',$3)',[actor.tenant,actor.id,id]);
  });
  return {id,token,permissions:grants,ownerIds:owners,actionWorkflows:workflows};
 }
 async revokeToken(actor:Actor,id:string){this.admin(actor);ensure(uuid(id),'not_found',404);await transaction(this.db,async tx=>{ensure((await tx.query('UPDATE integration_tokens SET revoked_at=COALESCE(revoked_at,clock_timestamp()) WHERE id=$1 AND tenant_id=$2',[id,actor.tenant])).rowCount,'not_found',404);await tx.query('INSERT INTO integration_audit(tenant_id,actor,kind,resource_id) VALUES($1,$2,\'token_revoked\',$3)',[actor.tenant,actor.id,id]);});return {ok:true};}
 async authenticate(header:string){
  ensure(/^Bearer rba_[A-Za-z0-9_-]{43}$/.test(header),'invalid_integration_token',401);
  const hash=createHash('sha256').update(header.slice(7)).digest('hex');
  const row=(await this.db.query('UPDATE integration_tokens SET last_used_at=clock_timestamp() WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp() RETURNING id,tenant_id,owner_ids,permissions,action_workflows',[hash])).rows[0];
  ensure(row,'invalid_integration_token',401);
  const actor:Actor={id:'integration-'+row.id,tenant:row.tenant_id,runtimes:row.owner_ids??'*',role:row.permissions.some((p:string)=>p.endsWith(':write'))?'admin':'viewer',actionWorkflows:row.action_workflows};
  return {actor,permissions:row.permissions as string[]};
 }
 allowService(method:string|undefined,path:string,grants:string[]){
  let required:string|undefined;
  if(method==='GET'&&/^\/api\/runtimes\/[0-9a-f-]+\/collections(?:\/(?:latest|[0-9a-f-]+))?$/.test(path))required='collections:read';
  if(method==='GET'&&/^\/api\/integrations\/events(?:\/[0-9a-f-]+)?$/.test(path))required='events:read';
  if(method==='GET'&&path==='/api/integrations/status')required='status:read';
  if(method==='GET'&&path==='/api/integrations/incidents')required='status:read';
  if(method==='POST'&&/^\/api\/runtimes\/[0-9a-f-]+\/schedule$/.test(path))required='schedules:write';
  if(method==='POST'&&path==='/api/runtimes')required='runtimes:write';
  if(method==='GET'&&/^\/api\/runtimes\/[0-9a-f-]+\/actions(?:\/[0-9a-f-]+)?$/.test(path))required='actions:read';
  if(method==='POST'&&/^\/api\/runtimes\/[0-9a-f-]+\/actions(?:\/[0-9a-f-]+\/(?:confirm|cancel|reconcile))?$/.test(path))required='actions:write';
  ensure(required&&grants.includes(required),'integration_permission_denied',403);
 }
 async events(actor:Actor,query:URLSearchParams){
  const after=query.get('after')??'0',limit=Number(query.get('limit')??50),owner=query.get('ownerId'),type=query.get('type'),recent=query.get('recent')==='1';
  ensure(/^(0|[1-9][0-9]{0,18})$/.test(after)&&BigInt(after)<=9223372036854775807n&&Number.isInteger(limit)&&limit>=1&&limit<=100,'invalid_cursor',400);
  ensure(!owner||uuid(owner),'invalid_owner_scope',400);ensure(!type||eventTypes.includes(type as typeof eventTypes[number]),'invalid_event_type',400);
  const rows=(await this.db.query(`SELECT * FROM integration_events WHERE tenant_id=$1 AND sequence>$2 AND ($3::uuid[] IS NULL OR owner_id=ANY($3))
   AND ($4::uuid IS NULL OR owner_id=$4) AND ($5::text IS NULL OR type=$5) ORDER BY sequence ${recent?'DESC':'ASC'} LIMIT $6`,[actor.tenant,after,scope(actor),owner,type,limit+1])).rows;
  const page=rows.slice(0,limit);return {events:page.map(eventView),nextCursor:page.length?String(recent?page[0].sequence:page.at(-1).sequence):after,hasMore:rows.length>limit};
 }
 async event(actor:Actor,id:string){ensure(uuid(id),'not_found',404);const row=(await this.db.query('SELECT * FROM integration_events WHERE id=$1 AND tenant_id=$2 AND ($3::uuid[] IS NULL OR owner_id=ANY($3))',[id,actor.tenant,scope(actor)])).rows[0];ensure(row,'not_found',404);return eventView(row);}
 async status(actor:Actor){
  const owners=(await this.db.query(`SELECT 'runtime' AS kind,id,label,site AS source,health,desired_state AS state,last_verified_at AS "lastVerifiedAt",
    health_interval_seconds AS "collectionIntervalSeconds",next_check_at AS "nextCollectionAt",next_session_check_at AS "nextSessionCheckAt",next_renewal_at AS "nextRenewalAt",
    (SELECT id FROM collections c WHERE c.runtime_id=r.id ORDER BY sequence DESC LIMIT 1) AS "latestCollectionId",
    (SELECT finished_at FROM collections c WHERE c.runtime_id=r.id ORDER BY sequence DESC LIMIT 1) AS "lastCollectionAt",
    (SELECT count(*)::int FROM incidents i WHERE i.runtime_id=r.id AND resolved_at IS NULL) AS "openIncidents"
   FROM runtimes r WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2))
   UNION ALL SELECT 'connection',id,label,provider,health,desired_state,last_verified_at,NULL,NULL,next_check_at,NULL,NULL,NULL,
    (SELECT count(*)::int FROM auth_incidents i WHERE i.connection_id=c.id AND resolved_at IS NULL)
   FROM auth_connections c WHERE tenant_id=$1 AND ($2::uuid[] IS NULL OR id=ANY($2)) ORDER BY label`,[actor.tenant,scope(actor)])).rows;
  const worker=(await this.db.query("SELECT max(heartbeat_at) AS \"lastHeartbeatAt\",COALESCE(max(heartbeat_at)>clock_timestamp()-interval '90 seconds',false) AS available FROM workers")).rows[0];
   const endpoints=(await this.db.query('SELECT owner_ids,event_types FROM webhook_endpoints WHERE tenant_id=$1 AND enabled',[actor.tenant])).rows;
   for(const owner of owners){const required=['session.check_failed','session.verification_failed','session.capture_failed','session.recovery_failed','session.expired','session.observation_ended','incident.resolved',owner.kind==='connection'?'connection.failed':'runtime.failed',...(owner.kind==='runtime'?['collection.failed','session.renewal_failed']:[])];owner.notifications={configured:required.every(type=>endpoints.some(e=>(e.owner_ids===null||e.owner_ids.includes(owner.id))&&e.event_types.includes(type))),missingEvents:required.filter(type=>!endpoints.some(e=>(e.owner_ids===null||e.owner_ids.includes(owner.id))&&e.event_types.includes(type)))};}
   return {serverTime:new Date().toISOString(),owners:owners.map(o=>({...o,verificationStale:!o.lastVerifiedAt||Date.now()-new Date(o.lastVerifiedAt).getTime()>900000})),worker,canManage:actor.role==='admin'&&actor.runtimes==='*'};
 }
 async incidents(actor:Actor,before?:string){
  ensure(before===undefined||uuid(before),'invalid_cursor',400);
  const rows=(await this.db.query(`WITH scoped AS (
   SELECT i.id,'runtime' AS "ownerKind",r.id AS "ownerId",r.label,CASE WHEN i.reason~'^[a-z][a-z0-9_]{0,79}$' THEN i.reason ELSE 'operation_failed' END AS reason,i.opened_at AS "openedAt",i.resolved_at AS "resolvedAt",i.acknowledged_at AS "acknowledgedAt"
   FROM incidents i JOIN runtimes r ON r.id=i.runtime_id WHERE r.tenant_id=$1 AND ($2::uuid[] IS NULL OR r.id=ANY($2))
   UNION ALL SELECT i.id,'connection',c.id,c.label,CASE WHEN i.reason~'^[a-z][a-z0-9_]{0,79}$' THEN i.reason ELSE 'operation_failed' END,i.opened_at,i.resolved_at,i.acknowledged_at
   FROM auth_incidents i JOIN auth_connections c ON c.id=i.connection_id WHERE c.tenant_id=$1 AND ($2::uuid[] IS NULL OR c.id=ANY($2))
   ) SELECT * FROM scoped WHERE ($3::uuid IS NULL OR ("openedAt",id)<(SELECT "openedAt",id FROM scoped WHERE id=$3)) ORDER BY "openedAt" DESC,id DESC LIMIT 101`,[actor.tenant,scope(actor),before??null])).rows;
  return {incidents:rows.slice(0,100),nextCursor:rows.length>100?rows[99].id:null};
 }
 async audit(actor:Actor){this.admin(actor);return {audit:(await this.db.query('SELECT actor,kind,resource_id AS "resourceId",at FROM integration_audit WHERE tenant_id=$1 ORDER BY id DESC LIMIT 100',[actor.tenant])).rows};}
 async webhooks(actor:Actor){this.admin(actor);return {webhooks:(await this.db.query(`SELECT w.id,w.label,w.destination,w.owner_ids AS "ownerIds",w.event_types AS "eventTypes",w.enabled,w.created_at AS "createdAt",
   (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id=w.id AND d.state='failed') AS "failedDeliveries",
   (SELECT count(*)::int FROM webhook_deliveries d WHERE d.endpoint_id=w.id AND d.state IN ('queued','sending')) AS "pendingDeliveries"
   FROM webhook_endpoints w WHERE tenant_id=$1 ORDER BY created_at`,[actor.tenant])).rows,eventTypes,defaultEvents};}
 async createWebhook(actor:Actor,input:Record<string,unknown>){
  this.admin(actor);const name=label(input.label),owners=await this.owners(actor,input.ownerIds),types=array(input.eventTypes??defaultEvents,eventTypes,'invalid_event_types'),url=webhookUrl(input.url);
  const id=randomUUID(),blob=randomUUID(),secret='whsec_'+randomBytes(32).toString('base64'),owner={id,tenant_id:actor.tenant};
  return transaction(this.db,async tx=>{
   this.control.blobs.put(owner,blob,'config',{url:url.href,secret});
   await tx.query('INSERT INTO webhook_endpoints(id,tenant_id,label,destination,secret_blob,owner_ids,event_types) VALUES($1,$2,$3,$4,$5,$6,$7)',[id,actor.tenant,name,url.origin+url.pathname+(url.search?'?…':''),blob,owners,types]);
   await tx.query('INSERT INTO integration_audit(tenant_id,actor,kind,resource_id) VALUES($1,$2,\'webhook_created\',$3)',[actor.tenant,actor.id,id]);
   return {id,secret};
  });
 }
 async updateWebhook(actor:Actor,id:string,input:Record<string,unknown>){
  this.admin(actor);ensure(uuid(id),'not_found',404);ensure(typeof input.enabled==='boolean','invalid_state',400);
  const types=input.eventTypes===undefined?null:array(input.eventTypes,eventTypes,'invalid_event_types');
  await transaction(this.db,async tx=>{ensure((await tx.query('UPDATE webhook_endpoints SET enabled=$3,event_types=COALESCE($4,event_types) WHERE id=$1 AND tenant_id=$2',[id,actor.tenant,input.enabled,types])).rowCount,'not_found',404);await tx.query('INSERT INTO integration_audit(tenant_id,actor,kind,resource_id) VALUES($1,$2,\'webhook_updated\',$3)',[actor.tenant,actor.id,id]);});return {ok:true};
 }
 async deliveries(actor:Actor,endpointId:string,before?:string){
  this.admin(actor);ensure(uuid(endpointId),'not_found',404);ensure((await this.db.query('SELECT 1 FROM webhook_endpoints WHERE id=$1 AND tenant_id=$2',[endpointId,actor.tenant])).rowCount,'not_found',404);
  ensure(before===undefined||uuid(before),'invalid_cursor',400);
  const rows=(await this.db.query(`SELECT d.id,d.event_id AS "eventId",e.type,d.state,d.attempts AS "attemptCount",d.last_status AS "lastStatus",d.last_error AS "lastError",d.next_attempt_at AS "nextAttemptAt",d.delivered_at AS "deliveredAt",d.created_at AS "createdAt",
   (SELECT COALESCE(jsonb_agg(jsonb_build_object('attempt',a.attempt,'startedAt',a.started_at,'finishedAt',a.finished_at,'status',a.status,'error',a.error) ORDER BY a.attempt),'[]'::jsonb) FROM webhook_attempts a WHERE a.delivery_id=d.id) AS attempts
   FROM webhook_deliveries d JOIN integration_events e ON e.id=d.event_id WHERE endpoint_id=$1
   AND ($2::uuid IS NULL OR (d.created_at,d.id)<(SELECT created_at,id FROM webhook_deliveries WHERE id=$2 AND endpoint_id=$1))
   ORDER BY d.created_at DESC,d.id DESC LIMIT 51`,[endpointId,before??null])).rows;
  return {deliveries:rows.slice(0,50),nextCursor:rows.length>50?rows[49].id:null};
 }
 async resend(actor:Actor,id:string){
  this.admin(actor);ensure(uuid(id),'not_found',404);
  await transaction(this.db,async tx=>{ensure((await tx.query(`UPDATE webhook_deliveries d SET state='queued',cycle_attempts=0,next_attempt_at=clock_timestamp(),lease_until=NULL,owner=NULL
   FROM webhook_endpoints w WHERE d.id=$1 AND w.id=d.endpoint_id AND w.tenant_id=$2 AND w.enabled AND d.state IN ('failed','delivered')`,[id,actor.tenant])).rowCount,'delivery_not_resendable');await tx.query('INSERT INTO integration_audit(tenant_id,actor,kind,resource_id) VALUES($1,$2,\'webhook_resent\',$3)',[actor.tenant,actor.id,id]);});return {ok:true};
 }
 async dispatchOne(transport:WebhookTransport=sendWebhook,signal?:AbortSignal){
  const owner=randomUUID();
  const delivery=await transaction(this.db,async tx=>{
   // An interrupted attempt may have reached its receiver. Retrying keeps the same event ID.
   await tx.query("UPDATE webhook_attempts a SET finished_at=clock_timestamp(),error='delivery_interrupted' FROM webhook_deliveries d WHERE a.delivery_id=d.id AND a.attempt=d.attempts AND d.state='sending' AND d.lease_until<clock_timestamp() AND a.finished_at IS NULL");
   const expired=(await tx.query("UPDATE webhook_deliveries SET state=CASE WHEN cycle_attempts>=8 THEN 'failed' ELSE 'queued' END,last_error='delivery_interrupted',lease_until=NULL,owner=NULL WHERE state='sending' AND lease_until<clock_timestamp() RETURNING id,event_id,endpoint_id,state")).rows;
   for(const d of expired)if(d.state==='failed')await tx.query(`SELECT rba_emit(e.tenant_id,e.owner_kind,e.owner_id,e.owner_label,e.source,'webhook.delivery_failed',
    jsonb_build_object('endpointId',$2::text,'deliveryId',$3::text,'eventId',e.id,'reason','delivery_interrupted')) FROM integration_events e WHERE e.id=$1 AND e.type<>'webhook.delivery_failed'`,[d.event_id,d.endpoint_id,d.id]);
   const d=(await tx.query(`SELECT d.*,w.tenant_id,w.secret_blob,w.enabled FROM webhook_deliveries d JOIN webhook_endpoints w ON w.id=d.endpoint_id
    WHERE d.state='queued' AND d.next_attempt_at<=clock_timestamp() AND w.enabled ORDER BY d.next_attempt_at,d.id FOR UPDATE OF d SKIP LOCKED LIMIT 1`)).rows[0];
   if(!d)return null;
   await tx.query("UPDATE webhook_deliveries SET state='sending',owner=$2,lease_until=clock_timestamp()+interval '30 seconds',attempts=attempts+1,cycle_attempts=cycle_attempts+1 WHERE id=$1",[d.id,owner]);
   await tx.query('INSERT INTO webhook_attempts(delivery_id,attempt) VALUES($1,$2)',[d.id,d.attempts+1]);
   const e=(await tx.query('SELECT * FROM integration_events WHERE id=$1',[d.event_id])).rows[0];return {...d,attempts:d.attempts+1,cycle_attempts:d.cycle_attempts+1,event:e};
  });
  if(!delivery)return false;
  let status:number|null=null,error:string|null=null;
  try{
   const config=this.control.blobs.get({id:delivery.endpoint_id,tenant_id:delivery.tenant_id},delivery.secret_blob,'config') as {url:string;secret:string};
   const body=JSON.stringify(eventView(delivery.event)),timestamp=String(Math.floor(Date.now()/1000));
   status=await transport(config.url,body,{'webhook-id':delivery.event_id,'webhook-timestamp':timestamp,'webhook-signature':signWebhook(config.secret,delivery.event_id,timestamp,body)},this.allowedPrivateOrigins,signal);
   if(status<200||status>=300)error='webhook_http_error';
  }catch(failure){error=failure instanceof ControlError?failure.message:'webhook_delivery_unavailable';}
  await transaction(this.db,async tx=>{
   const current=(await tx.query("SELECT * FROM webhook_deliveries WHERE id=$1 AND state='sending' AND owner=$2 FOR UPDATE",[delivery.id,owner])).rows[0];if(!current)return;
   const success=!error,state=success?'delivered':delivery.cycle_attempts>=8?'failed':'queued';
   const delay=Math.min(3600,5*2**(delivery.cycle_attempts-1))+Math.floor(Math.random()*5);
   await tx.query("UPDATE webhook_deliveries SET state=$2,lease_until=NULL,owner=NULL,last_status=$3,last_error=$4,next_attempt_at=clock_timestamp()+$5::integer*interval '1 second',delivered_at=CASE WHEN $2='delivered' THEN clock_timestamp() ELSE delivered_at END WHERE id=$1",[delivery.id,state,status,error,delay]);
   await tx.query('UPDATE webhook_attempts SET finished_at=clock_timestamp(),status=$3,error=$4 WHERE delivery_id=$1 AND attempt=$2',[delivery.id,delivery.attempts,status,error]);
   if(state==='failed'&&delivery.event.type!=='webhook.delivery_failed')await tx.query('SELECT rba_emit($1,$2,$3,$4,$5,$6,$7)',[delivery.tenant_id,delivery.event.owner_kind,delivery.event.owner_id,delivery.event.owner_label,delivery.event.source,'webhook.delivery_failed',{endpointId:delivery.endpoint_id,deliveryId:delivery.id,eventId:delivery.event_id,reason:error}]);
  });
  return true;
 }
 async component(component:'worker'|'scheduler',failed:boolean){
  await transaction(this.db,async tx=>{
   const tenants=(await tx.query('SELECT tenant_id FROM runtimes UNION SELECT tenant_id FROM auth_connections ORDER BY tenant_id')).rows;
   for(const {tenant_id:tenant} of tenants){
    await tx.query('INSERT INTO integration_health(tenant_id,component,failed) VALUES($1,$2,false) ON CONFLICT DO NOTHING',[tenant,component]);
    const change=(await tx.query('UPDATE integration_health SET failed=$3,changed_at=clock_timestamp() WHERE tenant_id=$1 AND component=$2 AND failed<>$3 RETURNING tenant_id',[tenant,component,failed])).rowCount;
    if(change)await tx.query('SELECT rba_emit($1,\'system\',NULL,$2,\'control-plane\',$3,$4)',[tenant,component,component+(failed?'.failed':'.recovered'),{reason:failed?component+'_unavailable':'health_restored'}]);
   }
  });
 }
 async monitor(){const row=(await this.db.query("SELECT COALESCE(max(heartbeat_at)>clock_timestamp()-interval '90 seconds',false) AS alive FROM workers")).rows[0];await this.component('worker',!row.alive);}
}

// This loop lives in the API process, so it can report a stopped browser worker.
// A complete host/API/database outage still requires an external uptime monitor.
export function integrationLoop(integrations:Integrations){
 const stop=new AbortController();let active:Promise<unknown>|undefined,monitor:Promise<unknown>|undefined;
 const timer=setInterval(()=>{if(!active)active=integrations.dispatchOne(undefined,stop.signal).catch(()=>console.error('webhook_dispatch_unavailable')).finally(()=>{active=undefined;});},1000);
 const healthTimer=setInterval(()=>{if(!monitor)monitor=integrations.monitor().catch(()=>console.error('integration_monitor_unavailable')).finally(()=>{monitor=undefined;});},10000);
 return async()=>{clearInterval(timer);clearInterval(healthTimer);stop.abort();await Promise.allSettled([active,monitor]);};
}
