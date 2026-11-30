import { createHash } from 'node:crypto';
import { object } from '../model.ts';
import { requireThat } from '../errors.ts';
import { BB_API,bbAllowed } from './bluebeam-contract.ts';
import type { BBConfig,BBInventory } from './bluebeam-contract.ts';
export const BB_ACTION='bluebeam.create_user@1';
export const BB_ACTION_CONTEXT='browser-automate:bluebeam:action:v1';
export const BB_ACTION_RESPONSE='browser-automate:bluebeam:action-response:v1';
export interface BBCreateUser {email:string;firstName:string;lastName:string;role:'user';license:null}
export const actionHash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
export function bbCreateUser(value:unknown):BBCreateUser {
 const p=object(value);requireThat(Object.keys(p).length===5&&Object.keys(p).every(k=>['email','firstName','lastName','role','license'].includes(k)),'configuration_invalid');
 requireThat(typeof p.email==='string'&&p.email.length<=254&&/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}$/.test(p.email.trim())&&!/\s/.test(p.email),'configuration_invalid');
 for(const k of ['firstName','lastName'])requireThat(typeof p[k]==='string'&&String(p[k]).trim().length>0&&String(p[k]).length<=100&&!/[\u0000-\u001f\u007f]/.test(String(p[k])),'configuration_invalid');
 requireThat(p.role==='user'&&p.license===null,'configuration_invalid');return{email:p.email.trim().toLowerCase(),firstName:String(p.firstName).trim(),lastName:String(p.lastName).trim(),role:'user',license:null};
}
export const bbMatching=(s:BBInventory,p:BBCreateUser)=>s.users.filter(u=>u.email.toLowerCase()===p.email);
export function bbActionPreview(s:BBInventory,input:BBCreateUser){
 requireThat(['org','it','super'].includes(s.adminRole),'permission_denied');
 requireThat(s.region==='US_EAST_1','configuration_invalid');
 return{workflow:BB_ACTION,organizationId:s.organizationId,organizationName:s.organizationName,input,
  region:'US_EAST_1',preferredLanguage:'en-US',operation:bbMatching(s,input).length?'already_exists':'create',
  invitation:'Bluebeam may send an invitation when the user is added. An existing Bluebeam ID may be accepted immediately.',
  existing:bbMatching(s,input),verifiedAt:s.finishedAt,confirmationRequired:true};
}
export const BB_ADD_USER='mutation RBAAddUser($accountId:String!,$addUserInput:AddUserInputV2!){addUserV2(accountId:$accountId,accountUserInput:$addUserInput){bbId emailAddress firstName lastName adminType awsServerRegion status serialNumber plan}}';
export function bbCreateRequest(c:BBConfig,input:BBCreateUser){return{query:BB_ADD_USER,variables:{accountId:c.organizationId,addUserInput:{adminType:'user',awsServerRegion:'US_EAST_1',emailAddress:input.email,firstName:input.firstName,lastName:input.lastName,preferredLanguage:'en-US'}}};}
export function bbActionAllowed(url:string,method:string,body:string|null,c:BBConfig,p:BBCreateUser,armed:boolean){
 return bbAllowed(url,method,body,c)||armed&&url===BB_API&&method==='POST'&&body===JSON.stringify(bbCreateRequest(c,p));
}
export function bbCreated(s:BBInventory,p:BBCreateUser){const users=bbMatching(s,p);requireThat(users.length===1&&users[0].region==='US_EAST_1'&&users[0].adminType==='user'&&!users[0].serialNumber&&!users[0].subscription,'incomplete_scope');return users[0];}
