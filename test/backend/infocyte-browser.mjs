// Invented LoopBack provider, production CLI, pinned network-none Chromium.
import {chromium} from 'playwright';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';
import {EncryptedFiles} from '../../src/crypto.ts';import {EDR_CONTEXT,EDR_RESULT} from '../../src/adapters/infocyte-contract.ts';
import {edrFixtureRead,edrFixtureConfig,edrFixtureUser} from '../infocyte-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE.replace(/^import-/,''),calls=[];let identities=0;
const launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{
  const browser=await launch(options),newContext=browser.newContext.bind(browser);
  browser.newContext=async options=>{
    assert.equal(options.javaScriptEnabled,false);const context=await newContext(options);
    await context.route('**/*',route=>{
      const q=route.request(),u=new URL(q.url());assert.equal(u.origin,edrFixtureConfig.origin);assert.equal(q.method(),'GET');calls.push(u.pathname);
      if(u.pathname==='/organizations/devices')return route.fulfill({contentType:'text/html',body:'<html><body><script>fetch("/api/agents/delete",{method:"POST"})</script></body></html>'});
      assert.equal(q.headers().authorization,'invented-edr-token');if(mode==='expired')return route.fulfill({status:401,json:{error:'expired'}});
      let data=edrFixtureRead(u.pathname+u.search);
      if(u.pathname==='/api/users/me'){identities++;if(mode==='wrong-account')data.email='other@example.invalid';if(mode==='principal-change'&&identities>1)data.id='different-user';}
      if(mode==='duplicate-page'&&u.pathname==='/api/agentDetails'&&JSON.parse(u.searchParams.get('filter')).skip===100)data[0].id='device-0000';
      return route.fulfill({json:data});
    });return context;
  };return browser;
};
process.argv[2]='verify-session';await import('../../src/adapters/infocyte-cli.ts');
if(mode==='success'){
  assert.equal(process.exitCode,undefined);const crypto=new EncryptedFiles('/credentials/key.pem'),result=crypto.read('/data/inventory.enc',EDR_RESULT),session=crypto.read('/state/session.enc',EDR_CONTEXT);
  assert.equal(result.devices.length,101);assert.equal(result.organizations.length,2);assert.equal(calls.filter(p=>p==='/api/agentDetails').length,4);assert.equal(session.sessionStorage[0].values['auth-token'],'invented-edr-token');assert.ok(!JSON.stringify(result).includes('must-not-be-retained'));
  assert.equal(session.userId,edrFixtureUser.id);assert.ok(!JSON.stringify(session).includes('discard-me'));
}else{assert.equal(process.exitCode,1);assert.equal(existsSync('/data/inventory.enc'),false);assert.equal(existsSync('/state/session.enc'),false);process.exitCode=0;}
console.log('PASS: EDR browser fixture '+mode+'; complete inventory, identity, scope and encrypted state');
