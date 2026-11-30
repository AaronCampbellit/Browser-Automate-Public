import test from 'node:test';
import assert from 'node:assert/strict';
import { constants,createDecipheriv,generateKeyPairSync,privateDecrypt } from 'node:crypto';
import type { Page } from 'playwright';
import { captureSelectedSession } from '../src/attended-capture.ts';
import { k1Session } from '../src/adapters/kaseyaone-contract.ts';
import { rcSession } from '../src/adapters/rocketcyber-contract.ts';
import { tlSession } from '../src/adapters/threatlocker-contract.ts';
import { k1FixtureAuth } from './kaseyaone-fixtures.ts';
import { rcFixtureConfig } from './rocketcyber-fixtures.ts';
const tlFixtureConfig={schema:1 as const,organizationId:'11111111-1111-4111-8111-111111111111',organizationName:'Invented organization',maxPages:4};
const keys=generateKeyPairSync('rsa',{modulusLength:3072}),pub=keys.publicKey.export({type:'spki',format:'der'}).toString('base64');
const context='invented-capture-context';
function source(origin:string,domain:string,login=false){
  return {url:()=>origin+'/dashboard',evaluate:async()=>({origin,login,locale:'en-US',timezone:'America/Chicago',
    localStorage:[{name:'auth_data',value:JSON.stringify(k1FixtureAuth())}],values:{invented:'fixture-storage-secret'}}),
    context:()=>({cookies:async(urls:string[])=>{assert.ok(urls.every(u=>new URL(u).protocol==='https:'));return [
      {name:'fixture-cookie',value:'fixture-cookie-secret',domain,path:'/dashboard',secure:true,httpOnly:true,sameSite:'Lax',expires:1893456000},
      {name:'unrelated',value:'unrelated-secret',domain:'.unrelated.invalid',path:'/',expires:-1}];}})} as unknown as Page;
}
test('attended capture serializes, encrypts at source and preserves scoped state for all maintained providers',async()=>{
  const serialized=new Function('return ('+captureSelectedSession.toString()+')')() as typeof captureSelectedSession;
  for(const [provider,origin,domain,binding]of [
    ['kaseyaone','https://one.kaseya.com','one.kaseya.com',''],
    ['rocketcyber','https://app.rocketcyber.com','.rocketcyber.com',rcFixtureConfig.accountId],
    ['threatlocker','https://portal.threatlocker.com','.threatlocker.com',tlFixtureConfig.organizationId]
  ] as const){
    const result=await serialized(source(origin,domain),provider,binding,pub,context);assert.equal(result.ok,true);assert.ok(result.envelope);
    assert.ok(!JSON.stringify(result).includes('fixture-cookie-secret'));assert.ok(!JSON.stringify(result).includes('fixture-storage-secret'));
    const envelope=result.envelope!,raw=privateDecrypt({key:keys.privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(envelope.wrappedKey,'base64'));
    const bytes=Buffer.from(envelope.ciphertext,'base64'),cipher=createDecipheriv('aes-256-gcm',raw,Buffer.from(envelope.iv,'base64'));
    cipher.setAAD(Buffer.from(context));cipher.setAuthTag(bytes.subarray(-16));
    const value=JSON.parse(Buffer.concat([cipher.update(bytes.subarray(0,-16)),cipher.final()]).toString());raw.fill(0);
    assert.equal(value.storageState.cookies.length,1);assert.equal(value.storageState.cookies[0].domain,domain);assert.equal(value.storageState.cookies[0].path,'/dashboard');assert.equal(value.storageState.cookies[0].expires,1893456000);
    assert.equal(value.storageState.origins.length,1);assert.equal(value.storageState.origins[0].origin,origin);
    if(provider==='kaseyaone')k1Session(value);else if(provider==='rocketcyber')rcSession(value,rcFixtureConfig);else tlSession(value,tlFixtureConfig);
  }
});
test('attended capture rejects wrong tabs, sign-in forms, origin changes and unreviewed partitioned state',async()=>{
  assert.equal((await captureSelectedSession(source('https://unrelated.invalid','unrelated.invalid'),'kaseyaone','',pub,context)).code,'select_provider_tab');
  assert.equal((await captureSelectedSession(source('https://one.kaseya.com','one.kaseya.com',true),'kaseyaone','',pub,context)).code,'attended_sign_in_required');
  const page=source('https://one.kaseya.com','one.kaseya.com');page.evaluate=async()=>({origin:'https://unrelated.invalid'}) as never;
  assert.equal((await captureSelectedSession(page,'kaseyaone','',pub,context)).code,'attended_sign_in_required');
  const partitioned=source('https://one.kaseya.com','one.kaseya.com');partitioned.context=()=>({cookies:async()=>[{domain:'one.kaseya.com',partitionKey:'https://unrelated.invalid'}]}) as never;
  assert.equal((await captureSelectedSession(partitioned,'kaseyaone','',pub,context)).code,'unsupported_storage');
  const broken=source('https://one.kaseya.com','one.kaseya.com');broken.evaluate=async()=>{throw Error('private-exception-secret');};
  assert.deepEqual(await captureSelectedSession(broken,'kaseyaone','',pub,context),{ok:false,code:'source_capture_failed'});
});
