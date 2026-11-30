import {edrConfig} from '../src/adapters/infocyte-contract.ts';
export const edrFixtureConfig=edrConfig({schema:1,origin:'https://invented-tenant.infocyte.com',userEmail:'operator@example.invalid',maxPages:4});
export const edrFixtureUser={id:'invented-user',email:edrFixtureConfig.userEmail,enabled:true};
export const edrFixtureSession=()=>({schema:1,capturedAt:new Date().toISOString(),origin:edrFixtureConfig.origin,userId:edrFixtureUser.id,locale:'en-US',timezone:'UTC',storageState:{cookies:[{name:'fixture',value:'invented-cookie',domain:'invented-tenant.infocyte.com',path:'/',secure:true,httpOnly:true,expires:-1,sameSite:'Lax'}],origins:[]},sessionStorage:[{origin:edrFixtureConfig.origin,values:{'auth-token':'invented-edr-token','auth-ttl':new Date(Date.now()+3600000).toUTCString()}}]});
export const edrFixtureOrganizations=[{id:'org-one',name:'Invented organization'},{id:'org-two',name:'Second organization'}];
export function edrFixtureDevices(count=101){return Array.from({length:count},(_,i)=>({id:'device-'+String(i).padStart(4,'0'),name:'Invented device '+i,hostname:'EXAMPLE-'+i,organizationId:i%2?'org-two':'org-one',locationId:'location-one',ip:'192.0.2.10',os:'Invented OS',version:'1.2.3',status:'Online',heartbeat:'2026-10-26T12:00:00.000Z',authorized:true,secret:'must-not-be-retained'}));}
export function edrFixtureRead(path:string,devices=edrFixtureDevices()){
  const u=new URL(path,edrFixtureConfig.origin);if(u.pathname==='/api/users/me')return {...edrFixtureUser};
  const org=u.pathname.startsWith('/api/organizationDetails'),rows=org?edrFixtureOrganizations:devices;
  if(u.pathname.endsWith('/count'))return {count:rows.length};
  const f=JSON.parse(u.searchParams.get('filter')??'{}');return rows.slice(f.skip,f.skip+f.limit);
}
