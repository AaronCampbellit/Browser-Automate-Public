import { BB_ORIGIN, BB_ISSUER, BB_CLIENT, bbSession } from '../src/adapters/bluebeam-contract.ts';
import type { BBOperation } from '../src/adapters/bluebeam-contract.ts';
export const bbFixtureConfig={schema:1 as const,organizationId:'11111111-2222-4333-8444-555555555555',organizationName:'Example Architecture',maxPages:10};
export const bbFixtureUserId='invented-bluebeam-user';
export const bbFixtureSubject='invented-oidc-user';
const jwt=(claims:unknown)=>['invented',Buffer.from(JSON.stringify(claims)).toString('base64url'),'invented-signature'].join('.');
export function bbFixtureExport(){return{format:'scrapeyy-session',version:1,createdAt:new Date().toISOString(),source:{browser:'invented',locale:'en-US',timezone:'America/Chicago'},origins:[BB_ORIGIN,'https://signin.bluebeam.com'],cookies:[
 {name:'invented-parent',value:'private-fixture-cookie',domain:'.bluebeam.com',path:'/',hostOnly:false,session:true,secure:true,httpOnly:true,sameSite:'no_restriction'},
 {name:'invented-identity',value:'private-fixture-identity',domain:'signin.bluebeam.com',path:'/oauth2',hostOnly:true,session:false,expirationDate:Math.floor(Date.now()/1000)+3600,secure:true,httpOnly:true,sameSite:'lax'}],
 storage:[{origin:BB_ORIGIN,localStorage:[{name:'bbid_issuer',value:BB_ISSUER}],sessionStorage:[{name:'loggedInAccountId',value:bbFixtureConfig.organizationId}]}]};}
export function bbFixtureSession(seconds=3600,refresh='invented-original-refresh-0000000000000000'){const raw=bbSession(bbFixtureExport(),bbFixtureConfig),{bootstrap:_bootstrap,...s}=raw,exp=Math.floor(Date.now()/1000)+seconds;return bbSession({...s,credentials:{
 accessToken:jwt({sub:'invented-access-subject',bbid:bbFixtureUserId,aud:'api://bluebeam',iss:BB_ISSUER,exp,cid:BB_CLIENT,scp:['openid','offline_access','profile','email']}),idToken:jwt({sub:bbFixtureSubject,bbid:bbFixtureUserId,iss:BB_ISSUER,aud:BB_CLIENT,exp,email:'admin@example.invalid'}),refreshToken:refresh}},bbFixtureConfig);}
export const bbFixtureProfile=()=>({sub:bbFixtureSubject,bbid:bbFixtureUserId,email:'admin@example.invalid',private:'not-collected'});
const subscription={serialNumber:'invented-serial-1',productName:'Complete',startDate:'2026-01-01',endDate:'2027-01-01',subsTotal:3,subsAvailable:2,contractStatus:'Active'};
export function bbFixtureRead(operation:BBOperation,after:string|null=null):unknown {
 const id=bbFixtureConfig.organizationId;
 if(operation==='access')return{currentUserAccess:{adminType:'org',orgId:id,orgadmin:[{key:'org_members',value:'ALLOWED'}]}};
 if(operation==='organization')return{organization:{id,name:bbFixtureConfig.organizationName,type:'CUSTOMER',region:'US_EAST_1',activeSubscription:true,parent:null,children:[],subscriptionLicenses:[{...subscription,product:'Revu',productVersion:'21',lastModifiedDate:'2026-01-01T00:00:00Z',subName:'Example subscription',reference:'example-reference',consumingOrganization:{id,name:bbFixtureConfig.organizationName},ownerOrganization:{id,name:bbFixtureConfig.organizationName},purchaseContact:'not-collected'}]}};
 if(operation==='totals')return{organizationSubscriptionTotals:{unpaidCollaboratorsCount:100,totalSeats:3,totalUsedSeats:1,totalRemainingSeats:2,currentPlans:[{name:'Complete',totalSeats:3,usedSeats:1,remainingSeats:2}]}};
 if(operation==='renewals')return{upcomingLicenseRenewals:[{accountId:id,licenses:[{accountName:bbFixtureConfig.organizationName,product:'Revu',serialNumber:subscription.serialNumber,startDate:'2027-01-01',endDate:'2028-01-01',totalSubs:3,availableSubs:null,doNotRenew:false,lastUpdated:'2026-10-01T00:00:00Z'}]}]};
 const offset=after===null?0:after==='cursor-100'?100:NaN;if(!Number.isFinite(offset))throw Error('unexpected fixture cursor');
 return{organizationMembers:{totalCount:101,pageInfo:{hasNextPage:offset===0,endCursor:offset===0?'cursor-100':'cursor-101',startCursor:'cursor-'+offset},users:Array.from({length:offset===0?100:1},(_,j)=>{const n=offset+j;return{bbId:'person-'+String(n).padStart(3,'0'),awsServerRegion:'us-east-1',homeRegion:'us-east-1',emailAddress:`person${n}@example.invalid`,firstName:'Example',lastName:String(n),adminType:'user',createdDate:'2026-01-01T00:00:00Z',lastLoginDate:null,licenseAssignedAtDate:n===0?'2026-01-02':null,isScim:false,status:'Active',serialNumber:n===0?subscription.serialNumber:n===1?'unlisted-serial':null,isUnpaidCollaborator:n!==0,assignedSubscription:n===0?subscription:null,phoneNumber:'not-collected'};})}};
}

export function bbFixtureAuthResponse(refresh='invented-rotated-refresh-0000000000000000',nonce?:string){const s=bbFixtureSession(),id=JSON.parse(Buffer.from(s.credentials!.idToken.split('.')[1],'base64url').toString());if(nonce)id.nonce=nonce;return{status:200,receivedAt:new Date().toISOString(),...(nonce?{nonce}:{}),text:JSON.stringify({token_type:'Bearer',expires_in:3600,access_token:s.credentials!.accessToken,id_token:jwt(id),refresh_token:refresh})};}
