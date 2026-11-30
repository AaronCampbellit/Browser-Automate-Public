import { requireThat } from '../errors.ts';
import { array,object } from '../model.ts';

export const BB_ORIGIN='https://app.bluebeam.com';
export const BB_ISSUER='https://signin.bluebeam.com/oauth2/aus24bywt5tBmY0ky4x7';
export const BB_TOKEN_URL='https://login.bluebeam.com/connect/token';
export const BB_API='https://bes-orga-p-01-ue1.bluebeam.com/graphql';
export const BB_CLIENT='0ffecb78-d422-4087-be1a-f6b919997141';
export const BB_CONTEXT='browser-automate:bluebeam:session:v1';
export const BB_RESULT='browser-automate:bluebeam:inventory:v1';
export const BB_AUTH_CONTEXT='browser-automate:bluebeam:auth-response:v1';
export const BB_ORIGINS=[BB_ORIGIN,'https://signin.bluebeam.com','https://login.bluebeam.com'];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(v);
export interface BBConfig {schema:1;organizationId:string;organizationName:string;maxPages:number}
export function bbConfig(input:unknown):BBConfig {
 const v=object(input);requireThat(v.schema===1&&Object.keys(v).every(k=>['schema','organizationId','organizationName','maxPages'].includes(k))&&uuid(v.organizationId)&&
  typeof v.organizationName==='string'&&v.organizationName.trim().length>0&&v.organizationName.length<=200&&!/[\u0000-\u001f\u007f]/.test(v.organizationName)&&Number.isSafeInteger(v.maxPages)&&Number(v.maxPages)>=1&&Number(v.maxPages)<=100,'configuration_invalid');
 return{schema:1,organizationId:v.organizationId.toLowerCase(),organizationName:v.organizationName.trim(),maxPages:Number(v.maxPages)};
}
export interface BBCredentials {accessToken:string;idToken:string;refreshToken:string}
export interface BBSession {schema:1;capturedAt:string;organizationId:string;locale:string;timezone:string;
 storageState:{cookies:Record<string,unknown>[];origins:{origin:string;localStorage:{name:string;value:string}[]}[]};sessionStorage:{origin:string;values:Record<string,string>}[];
 credentials?:BBCredentials;bootstrap?:{cookies:Record<string,unknown>[]}}
const pairs=(v:unknown)=>{const p=array(v,300).map(v=>{const p=object(v);requireThat(Object.keys(p).every(k=>['name','value'].includes(k))&&typeof p.name==='string'&&p.name.length<=500&&typeof p.value==='string'&&p.value.length<=1024*1024,'state_invalid');return{name:p.name,value:p.value};});requireThat(new Set(p.map(x=>x.name)).size===p.length,'state_invalid');return p;};
function cookies(v:unknown,auth=false) {
 const allowed=auth?['.bluebeam.com','app.bluebeam.com','.app.bluebeam.com','signin.bluebeam.com','.signin.bluebeam.com','login.bluebeam.com','.login.bluebeam.com']:['.bluebeam.com','app.bluebeam.com','.app.bluebeam.com'];
 const rows=array(v,300).map(v=>{const p=object(v);requireThat(Object.keys(p).every(k=>['name','value','domain','path','expires','secure','httpOnly','sameSite'].includes(k))&&allowed.includes(String(p.domain))&&
  typeof p.name==='string'&&p.name.length<=500&&typeof p.value==='string'&&p.value.length<=100000&&typeof p.path==='string'&&p.path.startsWith('/')&&p.path.length<=2000&&typeof p.expires==='number'&&Number.isFinite(p.expires)&&(p.expires===-1||p.expires>0&&p.expires<=253402300799)&&
  typeof p.secure==='boolean'&&typeof p.httpOnly==='boolean'&&(p.sameSite===undefined||['Lax','Strict','None'].includes(String(p.sameSite))),'state_invalid');return p;});
 requireThat(new Set(rows.map(p=>JSON.stringify([p.name,p.domain,p.path]))).size===rows.length,'state_invalid');return rows;
}
export function bbSession(input:unknown,c:BBConfig):BBSession {
 let v=object(input);
 if(v.format==='scrapeyy-session') {
  const origins=array(v.origins,3);requireThat(v.version===1&&origins.includes(BB_ORIGIN)&&origins.every(o=>BB_ORIGINS.includes(String(o)))&&new Set(origins).size===origins.length,'state_invalid');
  const storage=array(v.storage,3).map(object);requireThat(storage.every(s=>origins.includes(s.origin)&&!('indexedDB'in s))&&new Set(storage.map(s=>s.origin)).size===storage.length,'state_invalid');
  const app=storage.find(s=>s.origin===BB_ORIGIN),source=object(v.source);requireThat(app,'state_invalid');
  const same:Record<string,string|undefined>={no_restriction:'None',lax:'Lax',strict:'Strict',unspecified:undefined};
  const all=cookies(array(v.cookies,300).map(v=>{const p=object(v);requireThat(typeof p.hostOnly==='boolean'&&typeof p.session==='boolean'&&typeof p.domain==='string'&&(p.partitionKey===undefined||p.partitionKey===null)&&!p.firstPartyDomain&&typeof p.sameSite==='string'&&Object.hasOwn(same,p.sameSite),'state_invalid');
   const host=p.domain.replace(/^\./,'');requireThat(!p.hostOnly||BB_ORIGINS.some(o=>new URL(o).hostname===host),'state_invalid');
   return{name:p.name,value:p.value,domain:p.hostOnly?host:'.'+host,path:p.path,expires:p.session?-1:p.expirationDate,secure:p.secure,httpOnly:p.httpOnly,...(same[p.sameSite]?{sameSite:same[p.sameSite]}:{})};}),true);
  v={schema:1,capturedAt:v.createdAt,organizationId:c.organizationId,locale:source.locale,timezone:source.timezone,storageState:{cookies:all.filter(p=>['.bluebeam.com','app.bluebeam.com','.app.bluebeam.com'].includes(String(p.domain))),origins:[{origin:BB_ORIGIN,localStorage:pairs(app.localStorage)}]},
   sessionStorage:[{origin:BB_ORIGIN,values:Object.fromEntries(pairs(app.sessionStorage).map(p=>[p.name,p.value]))}],bootstrap:{cookies:all}};
 }
 requireThat(v.schema===1&&v.organizationId===c.organizationId,'account_mismatch');
 requireThat(Object.keys(v).every(k=>['schema','capturedAt','organizationId','locale','timezone','storageState','sessionStorage','credentials','bootstrap'].includes(k))&&typeof v.capturedAt==='string'&&Number.isFinite(Date.parse(v.capturedAt))&&Date.parse(v.capturedAt)<=Date.now()+300000&&
  typeof v.locale==='string'&&v.locale.length<=40&&typeof v.timezone==='string'&&v.timezone.length<=100&&Buffer.byteLength(JSON.stringify(v))<=4*1024*1024,'state_invalid');
 try{new Intl.Locale(v.locale);new Intl.DateTimeFormat('en',{timeZone:v.timezone});}catch{requireThat(false,'state_invalid');}
 const state=object(v.storageState);requireThat(Object.keys(state).every(k=>['cookies','origins'].includes(k)),'state_invalid');
 const origins=array(state.origins,1).map(v=>{const p=object(v);requireThat(p.origin===BB_ORIGIN&&Object.keys(p).every(k=>['origin','localStorage'].includes(k)),'state_invalid');return{origin:BB_ORIGIN,localStorage:pairs(p.localStorage)};});
 const ss=array(v.sessionStorage,1).map(v=>{const p=object(v),values=object(p.values);requireThat(p.origin===BB_ORIGIN&&Object.keys(p).every(k=>['origin','values'].includes(k))&&Object.keys(values).length<=300&&Object.entries(values).every(([k,v])=>k.length<=500&&typeof v==='string'&&v.length<=1024*1024),'state_invalid');return{origin:BB_ORIGIN,values:values as Record<string,string>};});
 requireThat(ss.length===1&&(!ss[0].values.loggedInAccountId||ss[0].values.loggedInAccountId.toLowerCase()===c.organizationId),'account_mismatch');
 const session:BBSession={schema:1,capturedAt:v.capturedAt,organizationId:c.organizationId,locale:v.locale,timezone:v.timezone,storageState:{cookies:cookies(state.cookies),origins},sessionStorage:ss};
 if(v.credentials!==undefined){const p=object(v.credentials);requireThat(Object.keys(p).length===3&&['accessToken','idToken','refreshToken'].every(k=>typeof p[k]==='string'&&p[k].length>=20&&p[k].length<=32000),'state_invalid');session.credentials=p as unknown as BBCredentials;bbToken(session);}
 if(v.bootstrap!==undefined){const b=object(v.bootstrap);requireThat(Object.keys(b).length===1&&Date.now()-Date.parse(session.capturedAt)<3600000,'state_invalid');session.bootstrap={cookies:cookies(b.cookies,true)};}
 requireThat(session.credentials||session.bootstrap,'authentication_required');return session;
}
export function bbToken(s:BBSession){requireThat(s.credentials,'authentication_required');try{const a=object(JSON.parse(Buffer.from(s.credentials.accessToken.split('.')[1],'base64url').toString())),id=object(JSON.parse(Buffer.from(s.credentials.idToken.split('.')[1],'base64url').toString()));
 requireThat(typeof a.sub==='string'&&a.sub.length<=128&&typeof id.sub==='string'&&id.sub.length<=128&&a.iss===BB_ISSUER&&id.iss===BB_ISSUER&&Number.isSafeInteger(a.exp)&&Number(a.exp)>0&&Number(a.exp)<=253402300799,'state_invalid');
 requireThat(a.aud==='api://bluebeam'&&a.cid===BB_CLIENT&&id.aud===BB_CLIENT&&typeof id.bbid==='string'&&id.bbid===a.bbid&&id.bbid.length>0&&id.bbid.length<=128,'state_invalid');
 const userId=id.bbid;return{token:s.credentials.accessToken,userId,subject:id.sub,expiresAt:new Date(Number(a.exp)*1000).toISOString()};
 }catch{requireThat(false,'state_invalid');}}

export const BB_QUERIES={
 access:'query BBAccess($id:ID){currentUserAccess(organizationId:$id){adminType orgId orgadmin{key value}}}',
 organization:'query BBOrganization($id:ID!){organization(organizationId:$id){id name type region activeSubscription parent{id} children{id} subscriptionLicenses{serialNumber productName productVersion product contractStatus startDate endDate lastModifiedDate subsAvailable subsTotal subName reference consumingOrganization{id name} ownerOrganization{id name}}}}',
 users:'query BBUsers($id:ID!,$first:ID,$after:ID){organizationMembers(organizationId:$id,paging:{first:$first,after:$after}){totalCount pageInfo{hasNextPage endCursor startCursor} users{bbId awsServerRegion homeRegion emailAddress firstName lastName adminType createdDate lastLoginDate licenseAssignedAtDate isScim status serialNumber isUnpaidCollaborator assignedSubscription{serialNumber productName startDate endDate subsTotal subsAvailable contractStatus}}}}',
 totals:'query BBTotals($id:ID!){organizationSubscriptionTotals(organizationId:$id){unpaidCollaboratorsCount totalSeats totalUsedSeats totalRemainingSeats currentPlans{name totalSeats usedSeats remainingSeats}}}',
 renewals:'query BBRenewals($id:ID!){upcomingLicenseRenewals(accountId:$id){accountId licenses{accountName product serialNumber startDate endDate totalSubs doNotRenew lastUpdated availableSubs}}}'
} as const;
export type BBOperation=keyof typeof BB_QUERIES;
export function bbRequest(c:BBConfig,operation:BBOperation,after:string|null=null){return{query:BB_QUERIES[operation],variables:{id:c.organizationId,...(operation==='users'?{first:'100',after}:{})}};}
export function bbAllowed(url:string,method:string,body:string|null,c:BBConfig):boolean {
 if(method==='GET')return[BB_ORIGIN+'/org-admin/home',BB_ISSUER+'/v1/userinfo'].includes(url);
 if(method!=='POST'||url!==BB_API||!body||body.length>12000)return false;
 try{const v=object(JSON.parse(body)),vars=object(v.variables);if(Object.keys(v).length!==2||vars.id!==c.organizationId)return false;
  for(const op of Object.keys(BB_QUERIES) as BBOperation[]){if(v.query!==BB_QUERIES[op])continue;
   if(op==='users'&&vars.after!==null&&(typeof vars.after!=='string'||vars.after.length>2000))return false;
   return JSON.stringify(v)===JSON.stringify(bbRequest(c,op,vars.after as string|null));
  }return false;
 }catch{return false;}
}
const str=(v:unknown,nullable=false,max=500):string|null=>{if(nullable&&(v===undefined||v===null||v===''))return null;requireThat(typeof v==='string'&&v.length<=max&&!/[\u0000-\u001f\u007f]/.test(v),'source_schema_invalid');return v;};
const id=(v:unknown)=>{const s=str(v)!;requireThat(s.length>0&&s.length<=200&&!/[/?#\s]/.test(s));return s;};
const count=(v:unknown,nullable=false,signed=false):number|null=>{if(nullable&&v==null)return null;requireThat(Number.isSafeInteger(v)&&Number(v)>=(signed?-1000000:0)&&Number(v)<=1000000);return Number(v);};
const bool=(v:unknown):boolean|null=>{if(v==null)return null;requireThat(typeof v==='boolean');return v;};
const date=(v:unknown):string|null=>{const s=str(v,true,100);requireThat(s===null||Number.isFinite(Date.parse(s)));return s;};
const unique=<T>(rows:T[],key:(v:T)=>string)=>{requireThat(new Set(rows.map(key)).size===rows.length,'incomplete_scope');return rows;};
const stable=<T>(rows:T[])=>rows.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
export interface BBSubscription {serialNumber:string;productName:string|null;startDate:string|null;endDate:string|null;totalSeats:number|null;availableSeats:number|null;status:string|null}
export interface BBUser {id:string;region:string|null;homeRegion:string|null;email:string;firstName:string|null;lastName:string|null;adminType:string|null;status:string|null;createdDate:string|null;lastLoginDate:string|null;licenseAssignedAtDate:string|null;scim:boolean|null;unpaidCollaborator:boolean|null;serialNumber:string|null;subscription:BBSubscription|null}
export interface BBLicense extends BBSubscription {productVersion:string|null;product:string|null;lastModifiedDate:string|null;subscriptionName:string|null;reference:string|null;owner:{id:string;name:string|null}|null;consumer:{id:string;name:string|null}|null}
export interface BBPlan {name:string;totalSeats:number|null;usedSeats:number|null;remainingSeats:number|null}
export interface BBRenewal {accountName:string|null;product:string|null;serialNumber:string;startDate:string|null;endDate:string|null;totalSeats:number|null;availableSeats:number|null;doNotRenew:boolean|null;lastUpdated:string|null}
export interface BBInventory {schema:1;kind:'bluebeam_inventory';organizationId:string;organizationName:string;userId:string;subject:string;adminRole:string;region:string;organizationType:string|null;activeSubscription:boolean|null;parentId:string|null;childIds:string[];
 startedAt:string;finishedAt:string;complete:true;users:BBUser[];licenses:BBLicense[];renewals:BBRenewal[];plans:BBPlan[];totals:{totalSeats:number|null;usedSeats:number|null;remainingSeats:number|null;unpaidCollaborators:number|null};unlistedAssignmentSerials:string[]}
export function bbSubscription(input:unknown):BBSubscription {
 const p=object(input);return{serialNumber:id(p.serialNumber),productName:str(p.productName,true),startDate:date(p.startDate),endDate:date(p.endDate),totalSeats:count(p.subsTotal,true),availableSeats:count(p.subsAvailable,true,true),status:str(p.contractStatus,true)};
}
function bbLicense(input:unknown):BBLicense {
 const p=object(input),party=(v:unknown)=>{if(v==null)return null;const p=object(v);return{id:id(p.id),name:str(p.name,true)};};
 return{...bbSubscription(p),productVersion:str(p.productVersion,true),product:str(p.product,true),lastModifiedDate:date(p.lastModifiedDate),subscriptionName:str(p.subName,true),reference:str(p.reference,true),owner:party(p.ownerOrganization),consumer:party(p.consumingOrganization)};
}
export function bbUsersPage(input:unknown):{total:number;more:boolean;cursor:string|null;users:BBUser[]} {
 const data=object(input),p=object(data.organizationMembers),page=object(p.pageInfo),total=count(p.totalCount)!;
 requireThat(typeof page.hasNextPage==='boolean'&&total<=10000,'incomplete_scope');
 const rows=array(p.users,100).map(v=>{const p=object(v);return{id:id(p.bbId),region:str(p.awsServerRegion,true),homeRegion:str(p.homeRegion,true),email:str(p.emailAddress)!,firstName:str(p.firstName,true),lastName:str(p.lastName,true),adminType:str(p.adminType,true),status:str(p.status,true),createdDate:date(p.createdDate),lastLoginDate:date(p.lastLoginDate),licenseAssignedAtDate:date(p.licenseAssignedAtDate),scim:bool(p.isScim),unpaidCollaborator:bool(p.isUnpaidCollaborator),serialNumber:str(p.serialNumber,true),subscription:p.assignedSubscription==null?null:bbSubscription(p.assignedSubscription)};});
 unique(rows,u=>JSON.stringify([u.id,u.region]));const cursor=page.endCursor==null?null:str(page.endCursor,false,2000);
 requireThat(!page.hasNextPage||rows.length===100&&!!cursor,'incomplete_scope');
 return{total,more:page.hasNextPage,cursor,users:rows};
}
export function bbIdentity(input:unknown,subject:string,userId:string){const p=object(input);requireThat(p.sub===subject&&p.bbid===userId&&typeof p.email==='string'&&p.email.length>0,'account_mismatch');}
export function bbAdmin(input:unknown,c:BBConfig):string {
 const p=object(object(input).currentUserAccess);requireThat(p.orgId===c.organizationId,'account_mismatch');
 const role=str(p.adminType)!;requireThat(['org','it','super','helpdesk','org_partner','org_partner_view'].includes(role),'permission_denied');return role;
}
export type BBRead=(operation:BBOperation,after?:string|null)=>Promise<unknown>;
export async function bbCollect(c:BBConfig,auth:{userId:string;subject:string},read:BBRead,profile:()=>Promise<unknown>,signal:AbortSignal):Promise<BBInventory> {
 const startedAt=new Date().toISOString();const identity=async()=>{requireThat(!signal.aborted,'collection_cancelled');bbIdentity(await profile(),auth.subject,auth.userId);return bbAdmin(await read('access'),c);};
 const adminRole=await identity();
 const pass=async()=>{
  requireThat(!signal.aborted,'collection_cancelled');const org=object(object(await read('organization')).organization);requireThat(org.id===c.organizationId&&org.name===c.organizationName,'account_mismatch');
  const licenses=stable(unique(array(org.subscriptionLicenses,10000).map(bbLicense),p=>JSON.stringify([p.serialNumber,p.productName,p.owner?.id,p.consumer?.id,p.subscriptionName])));
  const t=object(object(await read('totals')).organizationSubscriptionTotals),plans=stable(unique(array(t.currentPlans,1000).map(v=>{const p=object(v);return{name:id(p.name),totalSeats:count(p.totalSeats,true),usedSeats:count(p.usedSeats,true),remainingSeats:count(p.remainingSeats,true,true)};}),p=>p.name));
  const renewalGroups=array(object(await read('renewals')).upcomingLicenseRenewals,1).map(object);requireThat(renewalGroups.every(p=>p.accountId===c.organizationId),'account_mismatch');
  const renewals=stable(renewalGroups.flatMap(p=>array(p.licenses,10000)).map(v=>{const p=object(v);return{accountName:str(p.accountName,true),product:str(p.product,true),serialNumber:id(p.serialNumber),startDate:date(p.startDate),endDate:date(p.endDate),totalSeats:count(p.totalSubs,true),availableSeats:count(p.availableSubs,true,true),doNotRenew:bool(p.doNotRenew),lastUpdated:date(p.lastUpdated)};}));
  const users:BBUser[]=[],seen=new Set<string>();let after:string|null=null,total:number|undefined,finished=false;
  for(let page=0;page<c.maxPages;page++) {
   requireThat(!signal.aborted,'collection_cancelled');const p=bbUsersPage(await read('users',after));requireThat(total===undefined||total===p.total,'incomplete_scope');total=p.total;users.push(...p.users);
   requireThat(users.length<=total&&total<=c.maxPages*100,'incomplete_scope');
   if(!p.more){requireThat(users.length===total,'incomplete_scope');finished=true;break;}
   requireThat(p.cursor&&!seen.has(p.cursor),'incomplete_scope');seen.add(p.cursor);after=p.cursor;
  }
  requireThat(finished,'incomplete_scope');unique(users,u=>JSON.stringify([u.id,u.region]));stable(users);
  return{users,licenses,renewals,plans,totals:{totalSeats:count(t.totalSeats,true),usedSeats:count(t.totalUsedSeats,true),remainingSeats:count(t.totalRemainingSeats,true,true),unpaidCollaborators:count(t.unpaidCollaboratorsCount,true)},
   region:id(org.region),organizationType:str(org.type,true),activeSubscription:bool(org.activeSubscription),parentId:org.parent==null?null:id(object(org.parent).id),childIds:array(org.children,10000).map(v=>id(object(v).id)).sort()};
 };
 const first=await pass(),second=await pass();const facts=(p:typeof first)=>({...p,users:p.users.map(({lastLoginDate:_login,...p})=>p)});
 requireThat(JSON.stringify(facts(first))===JSON.stringify(facts(second)),'incomplete_scope');
 const logins=new Map(first.users.map(u=>[JSON.stringify([u.id,u.region]),u.lastLoginDate]));
 for(const u of second.users){const before=logins.get(JSON.stringify([u.id,u.region]));requireThat(!before||!!u.lastLoginDate&&Date.parse(u.lastLoginDate)>=Date.parse(before),'incomplete_scope');}
 requireThat(await identity()===adminRole,'account_mismatch');
 const serials=new Set(second.licenses.map(p=>p.serialNumber)),unlistedAssignmentSerials=[...new Set(second.users.flatMap(u=>[u.serialNumber,u.subscription?.serialNumber].filter((v):v is string=>!!v&&!serials.has(v))))].sort();
 return{schema:1,kind:'bluebeam_inventory',organizationId:c.organizationId,organizationName:c.organizationName,userId:auth.userId,subject:auth.subject,adminRole,startedAt,finishedAt:new Date().toISOString(),complete:true,...second,unlistedAssignmentSerials};
}
export function bbInventory(input:unknown,c:BBConfig):BBInventory {
 const v=object(input);requireThat(v.schema===1&&v.kind==='bluebeam_inventory'&&v.complete===true&&v.organizationId===c.organizationId&&v.organizationName===c.organizationName,'account_mismatch');
 const sub=(p:Record<string,unknown>)=>({serialNumber:p.serialNumber,productName:p.productName,startDate:p.startDate,endDate:p.endDate,subsTotal:p.totalSeats,subsAvailable:p.availableSeats,contractStatus:p.status});
 const users=array(v.users,c.maxPages*100).map(x=>{const p=object(x);return bbUsersPage({organizationMembers:{totalCount:1,pageInfo:{hasNextPage:false,endCursor:null},users:[{bbId:p.id,awsServerRegion:p.region,homeRegion:p.homeRegion,emailAddress:p.email,firstName:p.firstName,lastName:p.lastName,adminType:p.adminType,status:p.status,createdDate:p.createdDate,lastLoginDate:p.lastLoginDate,licenseAssignedAtDate:p.licenseAssignedAtDate,isScim:p.scim,isUnpaidCollaborator:p.unpaidCollaborator,serialNumber:p.serialNumber,assignedSubscription:p.subscription==null?null:sub(object(p.subscription))}]}}).users[0];});
 unique(users,u=>JSON.stringify([u.id,u.region]));
 const licenses=array(v.licenses,10000).map(x=>{const p=object(x);return bbLicense({...sub(p),product:p.product,productVersion:p.productVersion,lastModifiedDate:p.lastModifiedDate,subName:p.subscriptionName,reference:p.reference,ownerOrganization:p.owner,consumingOrganization:p.consumer});});
 unique(licenses,p=>JSON.stringify([p.serialNumber,p.productName,p.owner?.id,p.consumer?.id,p.subscriptionName]));
 const renewals=array(v.renewals,10000).map(x=>{const p=object(x);return{accountName:str(p.accountName,true),product:str(p.product,true),serialNumber:id(p.serialNumber),startDate:date(p.startDate),endDate:date(p.endDate),totalSeats:count(p.totalSeats,true),availableSeats:count(p.availableSeats,true,true),doNotRenew:bool(p.doNotRenew),lastUpdated:date(p.lastUpdated)};});
 const plans=array(v.plans,1000).map(x=>{const p=object(x);return{name:id(p.name),totalSeats:count(p.totalSeats,true),usedSeats:count(p.usedSeats,true),remainingSeats:count(p.remainingSeats,true,true)};});unique(plans,p=>p.name);
 const totals=object(v.totals),serials=new Set(licenses.map(p=>p.serialNumber)),unlistedAssignmentSerials=[...new Set(users.flatMap(u=>[u.serialNumber,u.subscription?.serialNumber].filter((v):v is string=>!!v&&!serials.has(v))))].sort();
 requireThat(JSON.stringify(v.unlistedAssignmentSerials)===JSON.stringify(unlistedAssignmentSerials),'incomplete_scope');
 requireThat(typeof v.startedAt==='string'&&typeof v.finishedAt==='string'&&Number.isFinite(Date.parse(v.startedAt))&&Number.isFinite(Date.parse(v.finishedAt))&&Date.parse(v.finishedAt)>=Date.parse(v.startedAt),'source_schema_invalid');
 return{schema:1,kind:'bluebeam_inventory',organizationId:c.organizationId,organizationName:c.organizationName,userId:id(v.userId),subject:id(v.subject),adminRole:id(v.adminRole),region:id(v.region),organizationType:str(v.organizationType,true),activeSubscription:bool(v.activeSubscription),parentId:v.parentId==null?null:id(v.parentId),childIds:array(v.childIds,10000).map(id),startedAt:v.startedAt,finishedAt:v.finishedAt,complete:true,users,licenses,renewals,plans,
  totals:{totalSeats:count(totals.totalSeats,true),usedSeats:count(totals.usedSeats,true),remainingSeats:count(totals.remainingSeats,true,true),unpaidCollaborators:count(totals.unpaidCollaborators,true)},unlistedAssignmentSerials};
}
