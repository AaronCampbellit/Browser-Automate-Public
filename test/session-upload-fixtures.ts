import { readFileSync } from 'node:fs';
import { adFixtureExport, adFixtureConfig } from './autodesk-fixtures.ts';
import { bbFixtureExport, bbFixtureConfig } from './bluebeam-fixtures.ts';
import { k1FixtureExport, k1FixtureConfig } from './kaseyaone-fixtures.ts';
import { rcFixtureConfig } from './rocketcyber-fixtures.ts';
import { edrFixtureConfig } from './infocyte-fixtures.ts';

export const portable = (origin:string) => ({format:'scrapeyy-session',version:1,createdAt:new Date().toISOString(),
  source:{locale:'en-US',timezone:'UTC'},origins:[origin],
  cookies:[{name:'invented-cookie',value:'invented-cookie-value',domain:new URL(origin).hostname,hostOnly:true,path:'/original',secure:true,httpOnly:true,sameSite:'strict',session:false,expirationDate:1999999999}],
  storage:[{origin,localStorage:[] as {name:string;value:string}[],sessionStorage:[] as {name:string;value:string}[]}]});
export function edrFixtureExport(){const s=portable(edrFixtureConfig.origin);s.storage[0].sessionStorage=[{name:'auth-token',value:'invented-edr-token'},{name:'auth-ttl',value:new Date(Date.now()+3600000).toUTCString()}];return s;}
export const uploadFixtures = {
  lenovo:{config:{schema:1,customerId:'PINNED-CUSTOMER',timezone:'America/Chicago'},raw:()=>{
    const s=JSON.parse(readFileSync(new URL('./fixtures/scrapeyy/plaintext.json',import.meta.url),'utf8'));s.createdAt=new Date().toISOString();for(const c of s.cookies)if(!c.session)c.expirationDate=Math.floor(Date.now()/1000)+7200;return s;
  }},
  threatlocker:{config:{schema:1,organizationId:'11111111-2222-4333-8444-555555555555',organizationName:'Invented company',maxPages:10},raw:()=>portable('https://portal.threatlocker.com')},
  rocketcyber:{config:rcFixtureConfig,raw:()=>portable('https://app.rocketcyber.com')},
  infocyte:{config:edrFixtureConfig,raw:edrFixtureExport},
  autodesk:{config:adFixtureConfig,raw:()=>{const s=adFixtureExport();s.origins.push('https://signin.autodesk.com');return s;}},
  bluebeam:{config:bbFixtureConfig,raw:bbFixtureExport},
  kaseyaone:{config:k1FixtureConfig,raw:k1FixtureExport}
};
export function broadenCapture(input:unknown):any {
  const s=structuredClone(input) as any;
  const extras=['https://other.infocyte.com','https://evil.invalid',...Array.from({length:35},(_,i)=>`https://discovered-${i}.example.invalid`)];
  for(const origin of extras){s.origins.push(origin);s.storage.push({origin,localStorage:[{name:'unrelated-secret',value:'discard-me'}],sessionStorage:[],indexedDB:[{unrelated:'discard-me'}]});
    s.cookies.push({name:'unrelated-secret',value:'discard-me',domain:new URL(origin).hostname,hostOnly:true,partitionKey:{topLevelSite:origin}});}
  for(const domain of ['.infocyte.com','.kaseya.com','.autodesk.com.evil.invalid'])s.cookies.push({name:'unrelated-secret',value:'discard-me',domain,hostOnly:false});
  s.warnings=['discard-me'];return s;
}
