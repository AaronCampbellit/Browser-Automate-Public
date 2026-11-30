import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

// Explicit deployed test: create one temporary credential and revoke it in cleanup.
const origin=process.env.RBA_UI_ORIGIN,pin=process.env.RBA_TLS_SPKI;
assert.match(origin,/^https:\/\//);assert.ok(pin);assert.equal(process.env.RBA_CREDENTIAL_TEST,'1');
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:[`--ignore-certificate-errors-spki-list=${pin}`]});
let page,createdId;
try{
 const context=await browser.newContext({viewport:{width:1280,height:960}});
 await context.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  const allowed=url.origin===origin&&(req.method()==='GET'||['/api/login','/api/logout'].includes(url.pathname)||req.method()==='POST'&&/^\/api\/integrations\/tokens(?:\/[0-9a-f-]+\/revoke)?$/.test(url.pathname));
  return allowed?route.continue():route.abort();
 });
 page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.name));
 await page.goto(origin);await page.locator('#token').fill(readFileSync('/credentials/login-token','utf8').trim());await page.getByRole('button',{name:'Open control room'}).click();
 await page.locator('.card').first().waitFor();
 const owners=await page.evaluate(async()=>{const response=await fetch('/api/integrations/status');if(!response.ok)throw Error('status_unavailable');return(await response.json()).owners;});
 const ad=owners.find(o=>o.source==='autodesk'),bb=owners.find(o=>o.source==='bluebeam');assert.ok(ad&&bb);
 await page.getByRole('button',{name:'Integrations',exact:true}).click();await page.locator('#integration-add-token > summary').click();
 const form=page.locator('#integration-token-form'),creation=form.locator('[value="runtimes:write"]');
 const name='Credential form validation '+Date.now();await form.locator('[name=label]').fill(name);await creation.check();
 await form.locator('[name=ownerIds]').selectOption(['*',ad.id]);assert.equal(await creation.isChecked(),false);assert.equal(await creation.isDisabled(),true);
 assert.deepEqual(await form.locator('[name=ownerIds]').evaluate(el=>[...el.selectedOptions].map(o=>o.value)),[ad.id]);
 await form.locator('[value="actions:read"]').check();await form.locator('[value="actions:write"]').check();
 await form.getByRole('button',{name:'Create credential',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#notice')?.textContent==='Select at least one allowed action for this credential.');
 await page.waitForTimeout(5500);assert.equal(await form.locator('[name=label]').inputValue(),name);assert.equal(await creation.isDisabled(),true);assert.equal(await form.locator('[value="actions:write"]').isChecked(),true);
 await form.locator('[value="autodesk.create_user@1"]').check();
 if(process.env.RBA_UI_EVIDENCE_DIR)await page.screenshot({path:process.env.RBA_UI_EVIDENCE_DIR+'/credential-form-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 if(process.env.RBA_UI_EVIDENCE_DIR)await page.screenshot({path:process.env.RBA_UI_EVIDENCE_DIR+'/credential-form-mobile.png',fullPage:true});
 await page.setViewportSize({width:1280,height:960});
 const saving=page.waitForResponse(r=>r.url().endsWith('/api/integrations/tokens')&&r.request().method()==='POST');await form.getByRole('button',{name:'Create credential',exact:true}).click();
 const response=await saving;assert.equal(response.status(),201);const credential=await response.json();createdId=credential.id;
 assert.deepEqual(credential.ownerIds,[ad.id]);assert.equal(credential.permissions.includes('runtimes:write'),false);assert.ok(credential.permissions.includes('actions:write'));assert.deepEqual(credential.actionWorkflows,['autodesk.create_user@1']);
 const access=await page.evaluate(async({key,id,other})=>{
  const headers={Authorization:'Bearer '+key},yes=await fetch(`/api/runtimes/${id}/actions`,{headers}),no=await fetch(`/api/runtimes/${other}/actions`,{headers});
  return{allowed:yes.status,workflow:(await yes.json()).catalog[0]?.id,denied:no.status};
 },{key:credential.token,id:ad.id,other:bb.id});
 assert.deepEqual(access,{allowed:200,workflow:'autodesk.create_user@1',denied:404});assert.deepEqual(errors,[]);
 console.log('PASS: conflicting runtime-creation grant removed, specific owner scope retained, form survives validation/polling, desktop/mobile layout, scoped Autodesk credential created and API access verified; provider/runtime writes blocked');
}finally{
 if(page&&createdId){
  const revoked=await page.evaluate(async id=>{const me=await fetch('/api/me');if(!me.ok)return false;const csrf=(await me.json()).csrf;return(await fetch(`/api/integrations/tokens/${id}/revoke`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:'{}'})).ok;},createdId).catch(()=>false);
  if(!revoked){console.error('temporary_credential_cleanup_failed');process.exitCode=1;}else console.log('PASS: temporary credential revoked');
 }
 await browser.close();
}
