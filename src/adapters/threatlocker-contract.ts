import { requireThat } from '../errors.ts';
import { array, object } from '../model.ts';
import { uuid } from '../orchestrator/types.ts';
export const TL_ORIGIN='https://portal.threatlocker.com';
export const TL_API='https://portalapi.c.threatlocker.com';
export const TL_LIST='/portalApi/Computer/ComputerGetByAllParameters';
export const TL_CONTEXT='browser-automate:threatlocker:session:v1';
export const TL_RESULT='browser-automate:threatlocker:inventory:v1';
export interface TLConfig {schema:1;organizationId:string;organizationName:string;maxPages:number}
export function tlConfig(value:unknown):TLConfig {
  const c=object(value);
  requireThat(Object.keys(c).every(k=>['schema','organizationId','organizationName','maxPages'].includes(k)) && c.schema===1 && uuid(c.organizationId) && typeof c.organizationName==='string' && c.organizationName.trim().length>0 && c.organizationName.length<=200 && Number.isSafeInteger(c.maxPages) && Number(c.maxPages)>=1 && Number(c.maxPages)<=100,'configuration_invalid');
  return c as unknown as TLConfig;
}
export interface TLSession {schema:1;capturedAt:string;storageState:{cookies:Record<string,unknown>[];origins:{origin:string;localStorage:{name:string;value:string}[]}[]};sessionStorage:{origin:string;values:Record<string,string>}[];locale:string;timezone:string;organizationId:string}
const domains=new Set(['threatlocker.com','.threatlocker.com','portal.threatlocker.com','.portal.threatlocker.com','portalapi.c.threatlocker.com','.portalapi.c.threatlocker.com']);
const pairs=(v:unknown)=>array(v,300).map(v=>{const p=object(v);requireThat(typeof p.name==='string'&&p.name.length<=500&&typeof p.value==='string'&&p.value.length<=200000,'state_invalid');return {name:p.name,value:p.value};});
export function tlSession(input:unknown,config:TLConfig):TLSession {
  let s=object(input);
  if(s.format==='scrapeyy-session'){
    requireThat(s.version===1 && array(s.origins,1)[0]===TL_ORIGIN,'state_invalid');
    const source=object(s.source), storage=array(s.storage,1).map(object);
    requireThat(storage.length===1&&storage[0].origin===TL_ORIGIN&&!('indexedDB' in storage[0]),'state_invalid');
    const cookies=array(s.cookies,300).map(v=>{
      const c=object(v);requireThat(typeof c.hostOnly==='boolean'&&typeof c.domain==='string'&&(c.partitionKey===undefined||c.partitionKey===null)&&(c.firstPartyDomain===undefined||c.firstPartyDomain==='')&&typeof c.session==='boolean','state_invalid');
      const host=c.domain.replace(/^\./,'');requireThat(host==='threatlocker.com'||host==='portal.threatlocker.com','state_invalid');
      requireThat(!c.hostOnly||host==='portal.threatlocker.com','state_invalid');
      const sameSites:Record<string,string|undefined>={no_restriction:'None',lax:'Lax',strict:'Strict',unspecified:undefined};
      requireThat(typeof c.sameSite==='string'&&Object.hasOwn(sameSites,c.sameSite),'state_invalid');
      return {name:c.name,value:c.value,domain:c.hostOnly?host:'.'+host,path:c.path,expires:c.session?-1:c.expirationDate,httpOnly:c.httpOnly,secure:c.secure,sameSite:sameSites[c.sameSite]};
    });
    const local=pairs(storage[0].localStorage),ss=pairs(storage[0].sessionStorage);
    requireThat(new Set(local.map(x=>x.name)).size===local.length&&new Set(ss.map(x=>x.name)).size===ss.length,'state_invalid');
    s={schema:1,capturedAt:s.createdAt,storageState:{cookies,origins:[{origin:TL_ORIGIN,localStorage:local}]},sessionStorage:[{origin:TL_ORIGIN,values:Object.fromEntries(ss.map(p=>[p.name,p.value]))}],locale:source.locale,timezone:source.timezone,organizationId:config.organizationId};
  }
  requireThat(s.schema===1&&s.organizationId===config.organizationId,'account_mismatch');
  requireThat(typeof s.capturedAt==='string'&&Number.isFinite(Date.parse(s.capturedAt))&&Date.parse(s.capturedAt)<=Date.now()+300000,'state_invalid');
  requireThat(typeof s.locale==='string'&&s.locale.length<40&&typeof s.timezone==='string'&&s.timezone.length<100,'state_invalid');
  try{new Intl.Locale(s.locale);new Intl.DateTimeFormat('en',{timeZone:s.timezone});}catch{requireThat(false,'state_invalid');}
  const state=object(s.storageState),cookies=array(state.cookies,300);
  requireThat(cookies.length>0,'state_invalid');
  for(const v of cookies){const c=object(v);requireThat(Object.keys(c).every(k=>['name','value','domain','path','expires','secure','httpOnly','sameSite'].includes(k))&&domains.has(String(c.domain))&&typeof c.name==='string'&&c.name.length<=500&&typeof c.value==='string'&&c.value.length<=100000&&typeof c.path==='string'&&c.path.startsWith('/')&&c.path.length<=2000&&typeof c.secure==='boolean'&&typeof c.httpOnly==='boolean'&&typeof c.expires==='number'&&Number.isFinite(c.expires)&&(c.expires===-1||(c.expires>0&&c.expires<=253402300799))&&(c.sameSite===undefined||['None','Lax','Strict'].includes(String(c.sameSite))),'state_invalid');}
  const origins=array(state.origins,1);for(const v of origins){const o=object(v);requireThat(o.origin===TL_ORIGIN&&!('indexedDB'in o),'state_invalid');const ps=pairs(o.localStorage);requireThat(new Set(ps.map(p=>p.name)).size===ps.length,'state_invalid');}
  for(const v of array(s.sessionStorage,1)){const o=object(v),values=object(o.values);requireThat(o.origin===TL_ORIGIN&&Object.keys(values).length<=300&&Object.entries(values).every(([k,v])=>k.length<=500&&typeof v==='string'&&v.length<=200000),'state_invalid');}
  requireThat(Buffer.byteLength(JSON.stringify(s))<=2*1024*1024,'state_invalid');
  return s as unknown as TLSession;
}
export function tlIdentity(input:unknown,c:TLConfig){
  const auth=object(input),org=object(auth.managedOrganization),user=object(auth.user);
  requireThat(uuid(user.userId)&&user.canLogin===true,'authentication_required');
  requireThat(org.organizationId===c.organizationId&&org.name===c.organizationName,'account_mismatch');
}
const ZERO='00000000-0000-0000-0000-000000000000';
export function tlBody(page:number){return {pageSize:25,pageNumber:page,searchText:'',computerGroup:ZERO,orderBy:'computername',computerId:ZERO,childOrganizations:false,showLastCheckIn:true,isAscending:true,searchBy:1,kindOfAction:'',hasComputerPassword:false,showDeleted:false,threatlockerVersion:'All',IsExport:false,orgHasAppControl:false,maintenanceModeButtonsEnabled:false,advancedSearchParameters:[{disableRule:false,disableSearchValue:false}]};}
export interface TLDevice {id:string;hostname:string;organizationId:string;group:string;operatingSystem:string;agentVersion:string;mode:string;lastCheckin:string|null;maintenanceEnd:string|null}
const string=(v:unknown)=>{requireThat(typeof v==='string'&&v.length<=500);return v;};
const date=(v:unknown)=>{if(v===null||v==='')return null;requireThat(typeof v==='string'&&/^\d{4}-\d\d-\d\dT/.test(v)&&Number.isFinite(Date.parse(v)));return v;};
export function tlPage(value:unknown,c:TLConfig):{total:number;devices:TLDevice[]}{
  const rows=array(value,25).map(object);requireThat(rows.length>0,'incomplete_scope'); // Empty responses have no independently verifiable total.
  const total=rows[0].totalRows;requireThat(Number.isSafeInteger(total)&&Number(total)>=rows.length&&Number(total)<=c.maxPages*25,'incomplete_scope');
  const devices=rows.map(r=>{requireThat(r.organizationId===c.organizationId,'account_mismatch');requireThat(uuid(r.computerId)&&r.totalRows===total&&r.isDeleted===false);
    return {id:String(r.computerId),hostname:string(r.hostname),organizationId:c.organizationId,group:string(r.group),operatingSystem:string(r.operatingSystem),agentVersion:string(r.threatLockerVersion),mode:string(r.mode),lastCheckin:date(r.lastCheckin),maintenanceEnd:date(r.maintenanceEndDate)};});
  return {total:Number(total),devices};
}
export async function tlCollect(c:TLConfig,read:(page:number)=>Promise<unknown>,signal:AbortSignal){
  const pass=async()=>{const all:TLDevice[]=[];let total:number|undefined;for(let page=1;page<=c.maxPages;page++){
    requireThat(!signal.aborted,'collection_cancelled');const result=tlPage(await read(page),c);
    requireThat(total===undefined||total===result.total,'incomplete_scope');total=result.total;
    requireThat(result.devices.length===Math.min(25,total-all.length),'incomplete_scope');all.push(...result.devices);
    requireThat(new Set(all.map(d=>d.id)).size===all.length,'incomplete_scope');if(all.length===total)return all;
  }requireThat(false,'incomplete_scope');};
  const first=await pass(),second=await pass();
  const stable=(rows:TLDevice[])=>JSON.stringify(rows.map(({lastCheckin,...d})=>d).sort((a,b)=>a.id.localeCompare(b.id)));
  requireThat(stable(first)===stable(second),'incomplete_scope');return second;
}
const reads=new Set(['/portalApi/Authentication','/portalApi/Permission/PermissionsMopGet','/portalApi/CustomBannerMessage/CustomBannerMessageGetByOrganizationId','/portalApi/OnlineDevices/OnlineDevicesGetByParameters','/portalApi/ComputerGroup/ComputerGroupGetGroupAndComputer','/portalApi/Computer/ComputerGetThreatlockerVersions','/portalApi/Computer/ComputerGetOperatingSystems','/portalApi/AgentSetting/AgentSettingGetMaintenanceTimeRestrictions','/portalApi/User/UserGetAllTimezones','/portalApi/UserProfilePicture/UserProfilePictureGet','/portalApi/Product/ProductGetByOrganizationId','/portalApi/Organization/v2/OrganizationGetById','/portalApi/TWPolicy/TWPolicyGetCountByOrganizationId','/portalApi/BannerAlert/BannerAlertGetAllActiveAlerts','/portalApi/BannerAlert/BannerAlertGetEmergencyAlerts','/portalApi/ApprovalRequest/ApprovalRequestGetCount','/portalApi/Organization/OrganizationGetPendingDeployById','/portalApi/InternalEscalation/OrganizationHasInternalEscalation']);
export function tlAllowed(url:string,method:string,body:string|null,c:TLConfig){
  try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||(u.port&&u.port!=='443'))return false;
    if(u.origin===TL_API){if(method==='OPTIONS')return reads.has(u.pathname)||u.pathname===TL_LIST;if(method==='GET')return reads.has(u.pathname)&&!u.search;
      if(method==='POST'&&u.pathname===TL_LIST&&!u.search){const b=JSON.parse(body??'null');if(!b||!Number.isSafeInteger(b.pageNumber)||b.pageNumber<1||b.pageNumber>c.maxPages)return false;const expected=tlBody(b.pageNumber);return Object.keys(b).length===Object.keys(expected).length&&Object.entries(expected).every(([k,v])=>JSON.stringify(b[k])===JSON.stringify(v));}return false;}
    return method==='GET'&&((u.origin===TL_ORIGIN&&(['/','/devices'].includes(u.pathname)||/\.(?:js|css|json|svg|png|ico|jpg|webp|woff2?|ttf)$/.test(u.pathname)))||(u.hostname==='static.threatlocker.com'&&/\.(?:js|css|svg|png|ico|jpg|webp|woff2?|ttf)$/.test(u.pathname)));
  }catch{return false;}
}
export function tlInventory(value:unknown,c:TLConfig){
  const r=object(value);requireThat(r.schema===1&&r.kind==='threatlocker_inventory'&&r.complete===true&&uuid(r.runId));
  requireThat(r.organizationId===c.organizationId,'account_mismatch');
  const devices=array(r.devices,c.maxPages*25).map(v=>{const d=object(v);requireThat(uuid(d.id)&&d.organizationId===c.organizationId,'account_mismatch');return {id:String(d.id),organizationId:c.organizationId,hostname:string(d.hostname),group:string(d.group),operatingSystem:string(d.operatingSystem),agentVersion:string(d.agentVersion),mode:string(d.mode),lastCheckin:date(d.lastCheckin),maintenanceEnd:date(d.maintenanceEnd)};});
  requireThat(devices.length>0&&new Set(devices.map(d=>d.id)).size===devices.length,'incomplete_scope');
  const startedAt=date(r.startedAt),finishedAt=date(r.finishedAt);requireThat(startedAt&&finishedAt&&Date.parse(finishedAt)>=Date.parse(startedAt));
  return {schema:1,kind:'threatlocker_inventory',runId:r.runId,organizationId:c.organizationId,complete:true,startedAt,finishedAt,devices};
}
