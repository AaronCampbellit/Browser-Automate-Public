import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const origin=process.env.RBA_UI_ORIGIN,pin=process.env.RBA_TLS_SPKI;
assert.match(origin,/^https:\/\//);assert.ok(pin);
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:[`--ignore-certificate-errors-spki-list=${pin}`]});
try{
 const context=await browser.newContext({viewport:{width:1440,height:1050},timezoneId:'America/Chicago'});
 await context.route('**/*',route=>{const req=route.request(),url=new URL(req.url());return url.origin===origin&&(req.method()==='GET'||['/api/login','/api/logout'].includes(url.pathname))?route.continue():route.abort();});
 const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.name));
 await page.goto(origin);await page.locator('#token').fill(readFileSync('/credentials/login-token','utf8').trim());await page.getByRole('button',{name:'Open control room'}).click();
 await page.locator('.card').first().waitFor();
 const runtimes=await page.evaluate(async()=>{const r=await fetch('/api/runtimes');if(!r.ok)throw Error('overview_unavailable');return(await r.json()).runtimes.filter(r=>!r.observation&&r.tier==='main');});assert.equal(runtimes.length,6);
 for(const runtime of runtimes){
  await page.locator(`.card[data-runtime="${runtime.id}"]`).click();await page.getByRole('tab',{name:'Collections',exact:true}).click();
  await page.locator('.collection-controls a[download]').first().waitFor();assert.equal(await page.locator('#collection-schedule-form input').inputValue(),String(runtime.health_interval_seconds/60));
  assert.ok(Number.isInteger(runtime.collection_retention_limit)&&runtime.collection_retention_limit>=1&&runtime.collection_retention_limit<=10000);
  assert.equal(await page.locator('#collection-retention-form input').inputValue(),String(runtime.collection_retention_limit));
  const history=await page.evaluate(async id=>{const response=await fetch(`/api/runtimes/${id}/collections`);if(!response.ok)throw Error('collection_history_unavailable');return response.json();},runtime.id);
  assert.equal(history.retentionLimit,runtime.collection_retention_limit);assert.ok(history.retainedCount<=history.retentionLimit);
  const saving=page.waitForEvent('download');await page.locator('.collection-controls a[download]').first().click();const download=await saving,document=JSON.parse(readFileSync(await download.path(),'utf8'));
  assert.equal(document.schemaVersion,'rba.collection.v1');assert.equal(document.runtime.id,runtime.id);assert.equal(document.runtime.source,runtime.site);assert.equal(document.complete,true);assert.match(document.contentHash,/^[a-f0-9]{64}$/);
  for(const key of ['storageState','credentials','blob_id','accountBinding'])assert.equal(Object.hasOwn(document.data,key),false);
 }
 await page.getByRole('button',{name:'Integrations',exact:true}).click();await page.getByRole('heading',{name:'Runtime and session health',exact:true}).waitFor();
 await page.getByRole('heading',{name:'Recent integration events',exact:true}).waitFor();assert.ok((await page.locator('#integrations').innerText()).includes('External failure alerts cover'));
 await page.getByRole('heading',{name:'Session failure alerts',exact:true}).waitFor();await page.getByRole('button',{name:'Configure webhook alerts',exact:true}).click();const alertForm=page.locator('#integration-webhook-form');assert.equal(await alertForm.locator('[name=url]').inputValue(),'');assert.equal(await alertForm.locator('[name=label]').inputValue(),'Session failure alerts');assert.equal(await alertForm.locator('[value="session.renewal_failed"]').isChecked(),true);assert.equal(await alertForm.locator('[value="connection.failed"]').isChecked(),true);assert.equal(await alertForm.locator('[value="collection.changed"]').isChecked(),false);await page.locator('#integration-add-webhook > summary').click();assert.ok(await page.locator('#integrations').innerText().then(text=>text.includes('collection.changed')));
 await page.locator('#integration-add-token > summary').click();const tokenForm=page.locator('#integration-token-form');
 assert.equal(await tokenForm.locator('[value="actions:read"]').isChecked(),false);assert.equal(await tokenForm.locator('[value="actions:write"]').isChecked(),false);
 assert.equal(await page.locator('#integration-action-workflows').isVisible(),false);await tokenForm.locator('[value="actions:read"]').check();
 await page.locator('#integration-action-workflows').waitFor({state:'visible'});assert.equal(await tokenForm.locator('[name="actionWorkflows"]').count(),7);
 assert.equal(await tokenForm.locator('[value="autodesk.create_user@1"]').isChecked(),false);assert.equal(await tokenForm.locator('[value="bluebeam.create_user@1"]').isChecked(),false);
 await tokenForm.locator('[value="actions:read"]').uncheck();await page.locator('#integration-add-token > summary').click();
 for(const runtime of runtimes.filter(r=>['autodesk','bluebeam','lenovo'].includes(r.site))){
  const catalog=await page.evaluate(async id=>{const response=await fetch(`/api/runtimes/${id}/actions`);if(!response.ok)throw Error('action_catalog_unavailable');return response.json();},runtime.id);
  if(runtime.site==='lenovo'){assert.equal(catalog.catalog.length,3);assert.equal(catalog.catalog.find(x=>x.id==='lenovo.prepare_quote_handoff@1')?.confirmationRequired,false);}
  assert.equal(catalog.catalog[0].id,runtime.site==='lenovo'?'lenovo.search_devices@1':`${runtime.site}.create_user@1`);assert.equal(catalog.catalog[0].confirmationRequired,runtime.site!=='lenovo');
 }
 const api=await page.evaluate(async()=>{const status=await fetch('/api/integrations/status'),events=await fetch('/api/integrations/events?limit=100'),incidents=await fetch('/api/integrations/incidents');return {status:status.status,events:events.status,incidents:incidents.status,owners:(await status.json()).owners.length};});assert.deepEqual(api,{status:200,events:200,incidents:200,owners:7});
 await page.screenshot({path:'/evidence/integrations-desktop.png',fullPage:true});await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));await page.screenshot({path:'/evidence/integrations-mobile.png',fullPage:true});
 await page.getByRole('button',{name:'Session Manager',exact:true}).click();await page.locator('.session-owner').first().waitFor();assert.equal(await page.locator('.session-owner').count(),7);
 await page.locator('.session-owner').filter({hasText:'Autodesk Admin'}).click();await page.getByRole('tab',{name:'Observation',exact:true}).click();await page.getByRole('heading',{name:'Observe unattended access',exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'Start seven-day observation',exact:true}).count(),1);assert.ok((await page.locator('#sm-panel-observation').innerText()).includes('15 minutes'));assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));await page.screenshot({path:'/evidence/session-observation-mobile.png',fullPage:true});
 await page.getByRole('button',{name:'Runtimes',exact:true}).click();
 const lenovo=runtimes.find(r=>r.site==='lenovo');await page.locator(`.card[data-runtime="${lenovo.id}"]`).click();await page.getByRole('tab',{name:'Actions',exact:true}).click();
 await page.locator('#action-device-search').waitFor();assert.ok(await page.getByText('Prepare assisted quote',{exact:true}).count()>0);assert.ok(await page.getByRole('link',{name:'Open laptop in Lenovo',exact:true}).count()>0);assert.match(await page.getByLabel('Prepared quote details').first().inputValue(), /^Quote name: [^\r\n]+$/m);assert.equal(await page.getByRole('button',{name:/Confirm add to cart|Confirm save quote/}).count(),0);assert.equal(await page.getByRole('button',{name:'Search devices',exact:true}).count(),1);
 assert.equal(await page.locator('#action-device-search [name="family"]').inputValue(),'business');
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));await page.screenshot({path:'/evidence/lenovo-search-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1050});await page.screenshot({path:'/evidence/lenovo-search-desktop.png',fullPage:true});
 await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.locator('#token').waitFor();assert.deepEqual(errors,[]);
 console.log('PASS: six accepted JSON exports, bounded collection histories and saved limits, preserved collection intervals, action credential defaults and workflow choices, Autodesk/Bluebeam/Lenovo catalogs, integration status/events/incidents, seven session owners, desktop/mobile layout and logout; provider requests and runtime writes blocked');
}finally{await browser.close();}
