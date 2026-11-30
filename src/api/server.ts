import {SessionObservations} from '../orchestrator/session-observations.ts';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { Control } from '../orchestrator/control.ts';
import { ControlError, ensure, uuid } from '../orchestrator/types.ts';
import type { Actor, Kind, Runtime } from '../orchestrator/types.ts';
import { settings } from '../orchestrator/config.ts';
import type { Settings } from '../orchestrator/config.ts';
import { pool } from '../orchestrator/db.ts';
import { Blobs } from '../session-store/blobs.ts';
import { Failure } from '../errors.ts';
import { Observations } from '../orchestrator/observations.ts';
import { uploadSession } from '../orchestrator/session-upload.ts';
import { AuthConnections } from '../orchestrator/auth-connections.ts';
import { Actions } from '../orchestrator/actions.ts';
import { SessionManager } from '../orchestrator/session-manager.ts';
import { SessionCaptures } from '../orchestrator/session-captures.ts';
import type { OwnerKind } from '../orchestrator/session-manager.ts';
import { Collections } from '../orchestrator/collections.ts';
import { Integrations, integrationLoop } from '../orchestrator/integrations.ts';

async function body(req: IncomingMessage): Promise<Record<string,unknown>> {
  const parts: Buffer[]=[]; let size=0;
  try {
    ensure(req.headers['content-type']?.split(';')[0] === 'application/json','json_required',415);
    for await (const piece of req) { const chunk=Buffer.from(piece); parts.push(chunk); size+=chunk.length; ensure(size<=10*1024*1024,'body_too_large',413); }
    const bytes=Buffer.concat(parts);
    try { const value=JSON.parse(bytes.toString()); ensure(value && typeof value === 'object' && !Array.isArray(value),'invalid_body',400); return value; }
    catch (error) { if (error instanceof ControlError) throw error; throw new ControlError('invalid_json',400); }
    finally { bytes.fill(0); }
  } finally { for (const part of parts) part.fill(0); }
}
function fields(value: Record<string,unknown>, allowed: string[]) { ensure(Object.keys(value).every(k=>allowed.includes(k)),'unknown_field',400); }
function send(res: ServerResponse, status: number, value: unknown) { res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(value)); }
export function api(config: Settings, control: Control) {
  const integrations=new Integrations(control,config.webhookPrivateOrigins),collections=new Collections(control);
  const connections=new AuthConnections(control);
  const manager=new SessionManager(control,!!config.attendedCapture),captures=new SessionCaptures(control,!!config.attendedCapture);
  const observations=new Observations(config.observations);
  const sessions=new Map<string,{ actor:Actor; csrf:string; until:number }>();
  let loginAttempts:number[]=[];
  const assets=new Map([
    ['/',{ type:'text/html; charset=utf-8',file:'index.html' }],
    ['/theme.js',{ type:'text/javascript; charset=utf-8',file:'theme.js' }],
    ['/navigation.js',{ type:'text/javascript; charset=utf-8',file:'navigation.js' }],
    ['/app.js',{ type:'text/javascript; charset=utf-8',file:'app.js' }],
    ['/uuid.js',{ type:'text/javascript; charset=utf-8',file:'uuid.js' }],
    ['/integrations.js',{type:'text/javascript; charset=utf-8',file:'integrations.js'}],
    ['/orders.js',{ type:'text/javascript; charset=utf-8',file:'orders.js' }],
    ['/actions.js',{type:'text/javascript; charset=utf-8',file:'actions.js'}],
    ['/bluebeam.js',{type:'text/javascript; charset=utf-8',file:'bluebeam.js'}],
    ['/autodesk.js',{ type:'text/javascript; charset=utf-8',file:'autodesk.js' }],
    ['/auth.js',{ type:'text/javascript; charset=utf-8',file:'auth.js' }],
    ['/sessions.js',{ type:'text/javascript; charset=utf-8',file:'sessions.js' }],
    ['/recovery-help.html',{ type:'text/html; charset=utf-8',file:'recovery-help.html' }],
    ['/style.css',{ type:'text/css; charset=utf-8',file:'style.css' }]
  ]);
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Referrer-Policy','no-referrer');
    try {
      const origin=new URL(config.origin);
      const secureCookie=origin.protocol === 'https:' ? '; Secure' : '';
      ensure(req.headers.host === origin.host,'invalid_host',403);
      const url=new URL(req.url ?? '/',origin),path=url.pathname,method=req.method;
      if (method === 'GET' && assets.has(path)) {
        const asset=assets.get(path)!; res.writeHead(200,{'Content-Type':asset.type}); res.end(readFileSync(new URL(`../../web/${asset.file}`,import.meta.url))); return;
      }
      ensure(path.startsWith('/api/'),'not_found',404);
      const service=req.headers.authorization?await integrations.authenticate(req.headers.authorization):null;
      if(service)integrations.allowService(method,path,service.permissions);
      if (method !== 'GET'&&!service) ensure(req.headers.origin === config.origin,'origin_rejected',403);
      if (path === '/api/login' && method === 'POST') {
        const input=await body(req); fields(input,['token']);
        ensure(typeof input.token === 'string' && input.token.length<=200,'invalid_login',401);
        const hash=createHash('sha256').update(input.token).digest();
        const user=config.users.find(u=>timingSafeEqual(hash,Buffer.from(u.tokenHash,'hex')));
        // Invalid attempts must not deny valid high-entropy credentials, including
        // when all clients share the trusted reverse proxy's connection address.
        if(!user){
          loginAttempts=loginAttempts.filter(at=>Date.now()-at<60000);
          ensure(loginAttempts.length<10,'login_rate_limited',429);loginAttempts.push(Date.now());
          ensure(false,'invalid_login',401);
        }
        ensure(user,'invalid_login',401);
        for (const [id,s] of sessions) if (s.until<=Date.now()) sessions.delete(id);
        const own=[...sessions].filter(([,s])=>s.actor.id===user.id&&s.actor.tenant===user.tenant);
        if(own.length>=10)sessions.delete(own[0][0]);
        const id=randomBytes(32).toString('hex'), csrf=randomBytes(32).toString('hex');
        const actor:Actor={ id:user.id,role:user.role,tenant:user.tenant,runtimes:user.runtimes };
        sessions.set(id,{ actor,csrf,until:Date.now()+8*3600000 });
        res.setHeader('Set-Cookie',`rba_session=${id}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800${secureCookie}`);
        send(res,200,{ csrf,role:actor.role }); return;
      }
      const id=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith('rba_session='))?.slice(12);
      const auth=service?{actor:service.actor,csrf:'',until:Infinity}:id ? sessions.get(id) : undefined;
      ensure(auth && auth.until>Date.now(),'login_required',401);
      if (method !== 'GET'&&!service) ensure(req.headers['x-csrf-token'] === auth.csrf,'csrf_rejected',403);
      if (path === '/api/logout' && method === 'POST') {
        sessions.delete(id!); res.setHeader('Set-Cookie',`rba_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secureCookie}`); send(res,200,{ ok:true }); return;
      }
      if (path === '/api/me' && method === 'GET') { send(res,200,{ csrf:auth.csrf,role:auth.actor.role }); return; }
      if(path==='/api/integrations/status'&&method==='GET'){send(res,200,await integrations.status(auth.actor));return;}
      if(path==='/api/integrations/incidents'&&method==='GET'){send(res,200,await integrations.incidents(auth.actor,url.searchParams.get('before')??undefined));return;}
      if(path==='/api/integrations/audit'&&method==='GET'){send(res,200,await integrations.audit(auth.actor));return;}
      if(path==='/api/integrations/events'&&method==='GET'){send(res,200,await integrations.events(auth.actor,url.searchParams));return;}
      const eventRoute=/^\/api\/integrations\/events\/([^/]+)$/.exec(path);
      if(eventRoute&&method==='GET'){send(res,200,await integrations.event(auth.actor,eventRoute[1]));return;}
      if(path==='/api/integrations/tokens'){
        if(method==='GET'){send(res,200,await integrations.tokens(auth.actor,url.searchParams));return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);fields(input,['label','ownerIds','permissions','actionWorkflows','expiresInDays']);send(res,201,await integrations.createToken(auth.actor,input));return;
      }
      const tokenRoute=/^\/api\/integrations\/tokens\/([^/]+)\/revoke$/.exec(path);
      if(tokenRoute){ensure(method==='POST','method_not_allowed',405);fields(await body(req),[]);send(res,200,await integrations.revokeToken(auth.actor,tokenRoute[1]));return;}
      if(path==='/api/integrations/webhooks'){
        if(method==='GET'){send(res,200,await integrations.webhooks(auth.actor));return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);fields(input,['label','url','ownerIds','eventTypes']);send(res,201,await integrations.createWebhook(auth.actor,input));return;
      }
      const webhookRoute=/^\/api\/integrations\/webhooks\/([^/]+)(?:\/(deliveries))?$/.exec(path);
      if(webhookRoute){
        if(method==='GET'&&webhookRoute[2]==='deliveries'){send(res,200,await integrations.deliveries(auth.actor,webhookRoute[1],url.searchParams.get('before')??undefined));return;}
        ensure(method==='POST'&&!webhookRoute[2],'method_not_allowed',405);const input=await body(req);fields(input,['enabled','eventTypes']);send(res,200,await integrations.updateWebhook(auth.actor,webhookRoute[1],input));return;
      }
      const resendRoute=/^\/api\/integrations\/deliveries\/([^/]+)\/resend$/.exec(path);
      if(resendRoute){ensure(method==='POST','method_not_allowed',405);fields(await body(req),[]);send(res,200,await integrations.resend(auth.actor,resendRoute[1]));return;}
      const collectionRoute=/^\/api\/runtimes\/([^/]+)\/collections(?:\/([^/]+))?$/.exec(path);
      if(collectionRoute){
        ensure(method==='GET'&&uuid(collectionRoute[1]),'not_found',404);
        if(!collectionRoute[2]){send(res,200,await collections.list(auth.actor,collectionRoute[1],url.searchParams.get('before')??undefined));return;}
        const document=await collections.get(auth.actor,collectionRoute[1],collectionRoute[2]);
        if(url.searchParams.get('download')==='1')res.setHeader('Content-Disposition',`attachment; filename="collection-${(document as {collectionId:string}).collectionId}.json"`);
        send(res,200,document);return;
      }
      const scheduleRoute=/^\/api\/runtimes\/([^/]+)\/schedule$/.exec(path);
      if(scheduleRoute){ensure(uuid(scheduleRoute[1])&&method==='POST','not_found',404);const input=await body(req);fields(input,['intervalSeconds']);send(res,200,await collections.schedule(auth.actor,scheduleRoute[1],input.intervalSeconds));return;}
      const retentionRoute=/^\/api\/runtimes\/([^/]+)\/collection-retention$/.exec(path);
      if(retentionRoute){ensure(uuid(retentionRoute[1])&&method==='POST','not_found',404);const input=await body(req);fields(input,['limit']);send(res,200,await collections.retention(auth.actor,retentionRoute[1],input.limit));return;}
      if(path==='/api/session-manager'&&method==='GET'){send(res,200,await manager.overview(auth.actor));return;}
      const managed=/^\/api\/session-manager\/(runtime|connection)\/([^/]+)(?:\/(policy|check|capture|cancel-capture|cancel|acknowledge|observe|stop-observation))?$/.exec(path);
      if(managed){
        const kind=managed[1] as OwnerKind,id=managed[2];ensure(uuid(id),'not_found',404);
        if(method==='GET'&&!managed[3]){send(res,200,await manager.detail(auth.actor,kind,id));return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);
        switch(managed[3]){
          case 'observe':fields(input,[]);send(res,201,await new SessionObservations(control).start(auth.actor,kind,id));return;
          case 'stop-observation':fields(input,[]);send(res,200,await new SessionObservations(control).stop(auth.actor,kind,id));return;
          case 'policy':fields(input,['enabled','intervalSeconds','collectionIntervalSeconds']);send(res,200,await manager.policy(auth.actor,kind,id,input.enabled,input.intervalSeconds,input.collectionIntervalSeconds));return;
          case 'check':fields(input,[]);send(res,202,await manager.check(auth.actor,kind,id));return;
          case 'capture':fields(input,[]);send(res,202,await captures.request(auth.actor,kind,id));return;
          case 'cancel-capture':fields(input,['captureId']);ensure(uuid(input.captureId),'invalid_reference',400);await captures.cancel(auth.actor,kind,id,input.captureId);break;
          case 'cancel':fields(input,['jobId']);ensure(uuid(input.jobId),'invalid_reference',400);await manager.cancel(auth.actor,kind,id,input.jobId);break;
          case 'acknowledge':fields(input,['incidentId']);ensure(uuid(input.incidentId),'invalid_reference',400);await manager.acknowledge(auth.actor,kind,id,input.incidentId);break;
          default:ensure(false,'not_found',404);
        }
        send(res,200,{ok:true});return;
      }
      if (path === '/api/runtimes' && method === 'GET') {
        const overview=await control.overview(auth.actor);
        send(res,200,{...overview,runtimes:[...overview.runtimes,...observations.list(auth.actor)]}); return;
      }
      if(path==='/api/runtimes'&&method==='POST'){const input=await body(req);fields(input,['site','accountRef','label','tier','config','collectionIntervalSeconds','collectionRetentionLimit']);send(res,201,await control.createFromApi(auth.actor,input));return;}
      if(path==='/api/connections'){
        if(method==='GET'){send(res,200,{connections:await connections.list(auth.actor)});return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);fields(input,['label','organizationId','userEmail']);
        send(res,201,await connections.create(auth.actor,input.label,{schema:1,organizationId:input.organizationId,userEmail:input.userEmail}));return;
      }
      const connection=/^\/api\/connections\/([^/]+)(?:\/(session-upload|check|state|revoke))?$/.exec(path);
      if(connection){
        ensure(uuid(connection[1]),'not_found',404);
        if(method==='GET'&&!connection[2]){send(res,200,await connections.detail(auth.actor,connection[1]));return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);
        switch(connection[2]){
          case 'session-upload':fields(input,['session']);send(res,202,await connections.upload(auth.actor,connection[1],input.session));return;
          case 'check':fields(input,[]);send(res,202,await connections.check(auth.actor,connection[1]));return;
          case 'state':fields(input,['state']);await connections.state(auth.actor,connection[1],input.state);break;
          case 'revoke':fields(input,[]);await connections.revoke(auth.actor,connection[1]);break;
          default:ensure(false,'not_found',404);
        }
        send(res,200,{ok:true});return;
      }
      const authentication=/^\/api\/runtimes\/([^/]+)\/(authentication|reconnect)$/.exec(path);
      if(authentication){
        ensure(uuid(authentication[1]),'not_found',404);
        if(method==='GET'&&authentication[2]==='authentication'){send(res,200,{connection:await connections.linked(auth.actor,authentication[1])});return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);
        if(authentication[2]==='reconnect'){fields(input,[]);send(res,202,await connections.recover(auth.actor,authentication[1]));return;}
        fields(input,['connectionId']);ensure(input.connectionId===null||uuid(input.connectionId),'invalid_reference',400);
        await connections.link(auth.actor,authentication[1],input.connectionId as string|null);send(res,200,{ok:true});return;
      }
      const observed=/^\/api\/observations\/([^/]+)$/.exec(path);
      if (observed) {
        ensure(uuid(observed[1]),'not_found',404);
        const value=observations.detail(auth.actor,observed[1]);
        ensure(method === 'GET','observation_read_only',405); send(res,200,value); return;
      }
      const actionRoute=/^\/api\/runtimes\/([^/]+)\/actions(?:\/([^/]+)(?:\/(confirm|reconcile|cancel))?)?$/.exec(path);
      if(actionRoute){
        const runtimeId=actionRoute[1],actionId=actionRoute[2],command=actionRoute[3],actions=new Actions(control);ensure(uuid(runtimeId)&&(!actionId||uuid(actionId)),'not_found',404);
        if(method==='GET'&&!command){send(res,200,actionId?await actions.detail(auth.actor,runtimeId,actionId):await actions.list(auth.actor,runtimeId,url.searchParams));return;}
        ensure(method==='POST','method_not_allowed',405);const input=await body(req);
        if(!actionId){fields(input,['workflow','input','idempotencyKey']);send(res,202,await actions.prepare(auth.actor,runtimeId,input.workflow,input.input,input.idempotencyKey));return;}
        if(command==='confirm'){fields(input,['previewHash']);send(res,202,await actions.confirm(auth.actor,runtimeId,actionId,input.previewHash));return;}
        if(command==='reconcile'){fields(input,[]);send(res,202,await actions.reconcile(auth.actor,runtimeId,actionId));return;}
        if(command==='cancel'){fields(input,[]);await actions.cancel(auth.actor,runtimeId,actionId);send(res,200,{ok:true});return;}
        ensure(false,'not_found',404);
      }
      const match=/^\/api\/runtimes\/([^/]+)(?:\/(sessions|session-upload|jobs|state|revoke|cancel|acknowledge|configure|inventory|orders|continuity))?$/.exec(path);
      ensure(match && uuid(match[1]),'not_found',404);
      const runtimeId=match[1], action=match[2];
      if(method==='GET'&&action==='inventory'){send(res,200,await control.inventory(auth.actor,runtimeId));return;}
      if(method==='GET'&&action==='orders'){send(res,200,await control.orders(auth.actor,runtimeId));return;}
      if (method === 'GET' && !action) { send(res,200,await control.detail(auth.actor,runtimeId)); return; }
      ensure(method === 'POST','method_not_allowed',405);
      const input=await body(req);
      switch(action) {
        case 'session-upload': {
          fields(input,['session','idempotencyKey']);
          ensure(input.session && typeof input.session==='object' && !Array.isArray(input.session),'session_required',400);
          send(res,202,await uploadSession(control,auth.actor,runtimeId,input.session,input.idempotencyKey)); return;
        }
        case 'continuity': fields(input,['hours']); send(res,201,await control.startContinuity(auth.actor,runtimeId,input.hours)); return;
        case 'configure': fields(input,['organizationId','organizationName','accountId','tableUserId','origin','userEmail','teamId','teamName']); await control.configure(auth.actor,runtimeId,{schema:1,...input,maxPages:100}); break;
        case 'sessions': {
          fields(input,['session']); ensure(input.session && typeof input.session === 'object','session_required',400);
          send(res,201,await control.import(auth.actor,runtimeId,input.session)); return;
        }
        case 'jobs': {
          fields(input,['kind','candidateId','idempotencyKey']); ensure(input.candidateId === undefined || uuid(input.candidateId),'invalid_reference',400);
          ensure(typeof input.kind === 'string' && typeof input.idempotencyKey === 'string','invalid_job',400);
          const job=await control.enqueue(auth.actor,runtimeId,input.kind as Kind,input.candidateId as string ?? null,input.idempotencyKey);
          send(res,202,{ id:job.id,state:job.state }); return;
        }
        case 'state': fields(input,['state']); await control.setState(auth.actor,runtimeId,input.state as Runtime['desired_state']); break;
        case 'revoke': fields(input,['sessionId']); ensure(uuid(input.sessionId),'invalid_reference',400); await control.revoke(auth.actor,runtimeId,input.sessionId); break;
        case 'cancel': fields(input,['jobId']); ensure(uuid(input.jobId),'invalid_reference',400); await control.cancel(auth.actor,runtimeId,input.jobId); break;
        case 'acknowledge': fields(input,['incidentId']); ensure(uuid(input.incidentId),'invalid_reference',400); await control.acknowledge(auth.actor,runtimeId,input.incidentId); break;
        default: throw new ControlError('not_found',404);
      }
      send(res,200,{ ok:true });
    } catch(error) {
      if (!res.headersSent) send(res,error instanceof ControlError ? error.status : error instanceof Failure ? 400 : 500,{ error:error instanceof ControlError || error instanceof Failure ? error.message : 'service_unavailable' });
      else res.end();
    }
  });
  server.requestTimeout=20000; server.headersTimeout=10000; server.maxRequestsPerSocket=100;
  return server;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let db:ReturnType<typeof pool>|undefined;
  let stopIntegrations:(()=>Promise<void>)|undefined;
  try {
    const config=settings();db=pool(config.databaseUrl);
    const control=new Control(db,new Blobs(config.blobDir,config.keyFile,config.keyId),!!config.allowSynthetic);
    await new Collections(control).backfill();
    const server=api(config,control);
    let closing:Promise<void>|undefined;
    const stop=()=>closing??=(async()=>{const deliveries=stopIntegrations?.();await new Promise<void>(resolve=>server.close(()=>resolve()));await deliveries;await db!.end();})();
    server.listen(config.port,config.demoHttp?.bindAddress??'127.0.0.1',()=>{stopIntegrations=integrationLoop(new Integrations(control,config.webhookPrivateOrigins));console.log('api_ready');});
    server.on('error',()=>{console.error('api_start_failed');process.exitCode=1;void stop();});
    process.once('SIGTERM',()=>{void stop();});process.once('SIGINT',()=>{void stop();});
  } catch { console.error('api_start_failed');process.exitCode=1;await stopIntegrations?.();await db?.end(); }
}
