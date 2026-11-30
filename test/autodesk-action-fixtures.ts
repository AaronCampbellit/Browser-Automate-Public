import { AD_API } from '../src/adapters/autodesk-contract.ts';
import { adFixtureConfig,adFixtureRead } from './autodesk-fixtures.ts';

export function adActionFixtureRead(raw:string,defaults=false,external=false):unknown{
 const u=new URL(raw),base=`/api/v1/apigee/teams/${adFixtureConfig.teamId}`;
 if(u.origin===AD_API&&u.pathname===base)return{team:{id:adFixtureConfig.teamId,externalUserClassification:external?'domain_based':'user_management_based'}};
 if(u.origin===AD_API&&u.pathname===base+'/groups')return{groups:[{oxygenId:'invented-everyone',groupType:'everyone'}],pagination:{offset:0,limit:1,totalResults:1}};
 if(u.origin===AD_API&&u.pathname==='/api/v2/assignintent')return{data:defaults?[{pool:{key:'invented-default',type:'EP'},features:[]}]:[]};
 if(u.origin===AD_API&&u.pathname===base+'/user-role-policy/internal-user/domains')return{results:[{name:'internal.example.invalid'}],pagination:{offset:0,limit:100,totalResults:1}};
 const value=adFixtureRead(raw);
 if(u.pathname.endsWith('/seatpools'))for(const pool of (value as {results:Record<string,unknown>[]}).results)pool.intendedUsage='commercial';
 return value;
}
