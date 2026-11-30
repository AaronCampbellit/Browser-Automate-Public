import { requireThat } from '../errors.ts';
import { array,object } from '../model.ts';
export const EDR_CONTEXT='browser-automate:infocyte:session:v1';
export const EDR_RESULT='browser-automate:infocyte:inventory:v1';
export interface EDRConfig {schema:1;origin:string;userEmail:string;maxPages:number}
export function edrOrigin(input:unknown):string{
  requireThat(typeof input==='string','configuration_invalid');let u:URL;
  try{u=new URL(input);}catch{requireThat(false,'configuration_invalid');}
  requireThat(u.origin===input&&u.protocol==='https:'&&/^[a-z0-9][a-z0-9-]{0,62}\.infocyte\.com$/.test(u.hostname)&&!u.port,'configuration_invalid');return u.origin;
}
export function edrConfig(input:unknown):EDRConfig{
  const v=object(input);requireThat(v.schema===1&&Object.keys(v).every(k=>['schema','origin','userEmail','maxPages'].includes(k))&&typeof v.userEmail==='string'&&/^[^\s@]{1,200}@[^\s@]{1,200}$/.test(v.userEmail)&&Number.isInteger(v.maxPages)&&Number(v.maxPages)>=1&&Number(v.maxPages)<=100,'configuration_invalid');
  return {schema:1,origin:edrOrigin(v.origin),userEmail:v.userEmail.toLowerCase(),maxPages:Number(v.maxPages)};
}
const id=(v:unknown):v is string=>typeof v==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(v);
const text=(v:unknown,max=500)=>{requireThat(typeof v==='string'&&v.length<=max);return v;};
export interface EDRSession {schema:1;capturedAt:string;origin:string;userId:string;locale:string;timezone:string;storageState:{cookies:Record<string,unknown>[];origins:{origin:string;localStorage:{name:string;value:string}[]}[]};sessionStorage:{origin:string;values:Record<string,string>}[]}
export type EDRCandidate = Omit<EDRSession, 'userId'> & {userId:null};
export function edrSession(input:unknown,c:EDRConfig):EDRSession;
export function edrSession(input:unknown,c:EDRConfig,allowPending:boolean):EDRSession|EDRCandidate;
export function edrSession(input:unknown,c:EDRConfig,allowPending=false):EDRSession|EDRCandidate{
  let s=object(input);
  if(s.format==='scrapeyy-session'){
    requireThat(allowPending&&s.version===1&&array(s.origins,1)[0]===c.origin,'state_invalid');
    const storage=array(s.storage,1).map(object),source=object(s.source);
    requireThat(storage.length===1&&storage[0].origin===c.origin&&!('indexedDB' in storage[0]),'state_invalid');
    const pairs=(input:unknown)=>{const rows=array(input,300).map(object);requireThat(rows.every(p=>typeof p.name==='string'&&p.name.length<=500&&typeof p.value==='string'&&p.value.length<=200000)&&new Set(rows.map(p=>p.name)).size===rows.length,'state_invalid');return rows.map(p=>({name:p.name as string,value:p.value as string}));};
    const local=pairs(storage[0].localStorage),ss=pairs(storage[0].sessionStorage);
    const same:Record<string,string|undefined>={no_restriction:'None',lax:'Lax',strict:'Strict',unspecified:undefined};
    const cookies=array(s.cookies,300).map(object).map(p=>{
      requireThat(typeof p.domain==='string'&&typeof p.hostOnly==='boolean'&&typeof p.session==='boolean'&&p.partitionKey==null&&!p.firstPartyDomain&&typeof p.sameSite==='string'&&Object.hasOwn(same,p.sameSite),'state_invalid');
      return {name:p.name,value:p.value,domain:(p.hostOnly?'':'.')+p.domain.replace(/^\./,''),path:p.path,expires:p.session?-1:p.expirationDate,secure:p.secure,httpOnly:p.httpOnly,...(same[p.sameSite]?{sameSite:same[p.sameSite]}:{})};
    });
    // The full verifier resolves this principal from /api/users/me against the
    // independently configured email, then pins it for both inventory passes.
    s={schema:1,capturedAt:s.createdAt,origin:c.origin,userId:null,locale:source.locale,timezone:source.timezone,
      storageState:{cookies,origins:[{origin:c.origin,localStorage:local}]},sessionStorage:[{origin:c.origin,values:Object.fromEntries(ss.map(p=>[p.name,p.value]))}]};
  }
  requireThat(s.schema===1&&s.origin===c.origin&&(id(s.userId)||allowPending&&s.userId===null),'account_mismatch');
  requireThat(Object.keys(s).every(k=>['schema','capturedAt','origin','userId','locale','timezone','storageState','sessionStorage'].includes(k))&&typeof s.capturedAt==='string'&&Number.isFinite(Date.parse(s.capturedAt))&&Date.parse(s.capturedAt)<=Date.now()+300000&&typeof s.locale==='string'&&s.locale.length<40&&typeof s.timezone==='string'&&s.timezone.length<100,'state_invalid');
  try{new Intl.Locale(s.locale);new Intl.DateTimeFormat('en',{timeZone:s.timezone});}catch{requireThat(false,'state_invalid');}
  const host=new URL(c.origin).hostname,state=object(s.storageState),cookies=array(state.cookies,300).map(v=>{
    const p=object(v);requireThat(Object.keys(p).every(k=>['name','value','domain','path','expires','secure','httpOnly','sameSite'].includes(k))&&[host,'.'+host].includes(String(p.domain))&&typeof p.name==='string'&&p.name.length<=500&&typeof p.value==='string'&&p.value.length<=100000&&typeof p.path==='string'&&p.path.startsWith('/')&&p.path.length<=2000&&typeof p.secure==='boolean'&&typeof p.httpOnly==='boolean'&&typeof p.expires==='number'&&Number.isFinite(p.expires)&&(p.expires===-1||p.expires>0&&p.expires<=253402300799)&&(p.sameSite===undefined||['Lax','Strict','None'].includes(String(p.sameSite))),'state_invalid');return p;
  });
  requireThat(new Set(cookies.map(p=>JSON.stringify([p.name,p.domain,p.path]))).size===cookies.length,'state_invalid');
  const origins=array(state.origins,1).map(v=>{const o=object(v);requireThat(o.origin===c.origin&&Object.keys(o).every(k=>['origin','localStorage'].includes(k)),'state_invalid');const pairs=array(o.localStorage,300).map(v=>{const p=object(v);return {name:text(p.name),value:text(p.value,200000)};});requireThat(new Set(pairs.map(p=>p.name)).size===pairs.length,'state_invalid');return {origin:c.origin,localStorage:pairs};});
  const ss=array(s.sessionStorage,1).map(v=>{const o=object(v),values=object(o.values);requireThat(o.origin===c.origin&&Object.keys(values).length<=300&&Object.entries(values).every(([k,v])=>k.length<=500&&typeof v==='string'&&v.length<=200000),'state_invalid');return {origin:c.origin,values:values as Record<string,string>};});
  requireThat(ss.length===1&&typeof ss[0].values['auth-token']==='string'&&ss[0].values['auth-token'].length>0&&ss[0].values['auth-token'].length<=32000&&Buffer.byteLength(JSON.stringify(s))<=2*1024*1024,'state_invalid');
  return {schema:1,capturedAt:s.capturedAt,origin:c.origin,userId:s.userId,locale:s.locale,timezone:s.timezone,storageState:{cookies,origins},sessionStorage:ss};
}
export function edrExpiry(s:EDRSession|EDRCandidate){const value=s.sessionStorage[0].values['auth-ttl'];return value&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;}
export function edrIdentity(input:unknown,c:EDRConfig,expectedId?:string){const v=object(input);requireThat(id(v.id)&&typeof v.email==='string'&&v.email.toLowerCase()===c.userEmail&&v.enabled===true&&(!expectedId||v.id===expectedId),'account_mismatch');return v.id;}
export const EDR_FIELDS=['id','name','hostname','ip','os','version','status','heartbeat','organizationId','locationId','authorized'];
export function edrPath(entity:'agentDetails'|'organizationDetails',page:number,c:EDRConfig){requireThat(Number.isInteger(page)&&page>=0&&page<c.maxPages,'incomplete_scope');return '/api/'+entity+'?filter='+encodeURIComponent(JSON.stringify({fields:entity==='agentDetails'?EDR_FIELDS:['id','name'],order:['id ASC'],limit:100,skip:page*100}));}
export function edrAllowed(raw:string,method:string,c:EDRConfig){
  try{const u=new URL(raw);if(method!=='GET'||u.origin!==c.origin||u.username||u.password||u.hash)return false;
    if(['/organizations/devices','/api/users/me','/api/agentDetails/count','/api/organizationDetails/count'].includes(u.pathname))return !u.search;
    if(!['/api/agentDetails','/api/organizationDetails'].includes(u.pathname)||[...u.searchParams].length!==1||!u.searchParams.has('filter'))return false;
    const filter=JSON.parse(u.searchParams.get('filter')!),page=filter.skip/100;return raw===c.origin+edrPath(u.pathname.endsWith('/agentDetails')?'agentDetails':'organizationDetails',page,c);
  }catch{return false;}
}
export interface EDRDevice {id:string;hostname:string;name:string;organizationId:string;organizationName:string;locationId:string|null;ipv4Address:string|null;operatingSystem:string|null;agentVersion:string|null;status:string|null;lastSeen:string|null;authorized:boolean|null}
export async function edrCollect(c:EDRConfig,read:(path:string)=>Promise<unknown>,userId:string,signal:AbortSignal){
  const count=async(entity:string)=>{const value=object(await read('/api/'+entity+'/count'));requireThat(Number.isSafeInteger(value.count)&&Number(value.count)>=0&&Number(value.count)<=c.maxPages*100,'incomplete_scope');return Number(value.count);};
  const snapshot=async()=>{
    const organizations:{id:string;name:string}[]=[],devices:Record<string,unknown>[]=[];
    for(const [entity,target]of [['organizationDetails',organizations],['agentDetails',devices]] as const){
      const expected=await count(entity),seen=new Set<string>();
      for(let page=0;page<Math.max(1,Math.ceil(expected/100));page++){
        requireThat(!signal.aborted,'collection_cancelled');const rows=array(await read(edrPath(entity,page,c)),100).map(object);
        requireThat(rows.length===Math.min(100,expected-page*100),'incomplete_scope');
        for(const row of rows){requireThat(id(row.id)&&!seen.has(row.id),'incomplete_scope');seen.add(row.id);if(entity==='organizationDetails')(target as {id:string;name:string}[]).push({id:row.id,name:text(row.name)});else (target as Record<string,unknown>[]).push(row);}
      }
      requireThat(expected===await count(entity)&&seen.size===expected,'incomplete_scope');
    }
    const names=new Map(organizations.map(o=>[o.id,o.name]));
    const optional=(v:unknown)=>v==null?null:text(v,1000);
    const mapped=devices.map(v=>{requireThat(id(v.id)&&id(v.organizationId)&&names.has(v.organizationId),'account_mismatch');const name=text(v.name),last=optional(v.heartbeat);requireThat(last===null||Number.isFinite(Date.parse(last)));return {id:v.id,hostname:optional(v.hostname)??name,name,organizationId:v.organizationId,organizationName:names.get(v.organizationId)!,locationId:v.locationId==null?null:text(v.locationId),ipv4Address:optional(v.ip),operatingSystem:optional(v.os),agentVersion:optional(v.version),status:optional(v.status),lastSeen:last,authorized:typeof v.authorized==='boolean'?v.authorized:null};});
    return {organizations,devices:mapped};
  };
  edrIdentity(await read('/api/users/me'),c,userId);const first=await snapshot(),second=await snapshot();
  requireThat(JSON.stringify(first.organizations)===JSON.stringify(second.organizations)&&JSON.stringify(first.devices.map(d=>[d.id,d.organizationId]))===JSON.stringify(second.devices.map(d=>[d.id,d.organizationId])),'incomplete_scope');
  edrIdentity(await read('/api/users/me'),c,userId);return second;
}
export function edrInventory(input:unknown,c:EDRConfig){const v=object(input);requireThat(v.schema===1&&v.kind==='infocyte_inventory'&&v.origin===c.origin&&id(v.userId)&&v.complete===true&&typeof v.startedAt==='string'&&Number.isFinite(Date.parse(v.startedAt))&&typeof v.finishedAt==='string'&&Number.isFinite(Date.parse(v.finishedAt)));const organizations=array(v.organizations,c.maxPages*100).map(o=>{const r=object(o);requireThat(id(r.id));return {id:r.id,name:text(r.name)};}),names=new Map(organizations.map(o=>[o.id,o.name]));requireThat(names.size===organizations.length);
  const devices=array(v.devices,c.maxPages*100).map(d=>{const r=object(d);requireThat(id(r.id)&&id(r.organizationId)&&names.get(r.organizationId)===r.organizationName);for(const k of ['hostname','name','organizationName'])text(r[k]);for(const k of ['locationId','ipv4Address','operatingSystem','agentVersion','status','lastSeen'])requireThat(r[k]===null||typeof r[k]==='string'&&String(r[k]).length<=1000);requireThat(r.authorized===null||typeof r.authorized==='boolean');return Object.fromEntries(['id','hostname','name','organizationId','organizationName','locationId','ipv4Address','operatingSystem','agentVersion','status','lastSeen','authorized'].map(k=>[k,r[k]])) as unknown as EDRDevice;});requireThat(new Set(devices.map(d=>d.id)).size===devices.length);return {schema:1,kind:'infocyte_inventory',origin:c.origin,userId:v.userId,startedAt:v.startedAt,finishedAt:v.finishedAt,complete:true,organizations,devices};}
