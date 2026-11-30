// Read-only deployment check: sign in to the dashboard and inspect upload controls.
import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const origin=process.env.RBA_UI_ORIGIN??'http://127.0.0.1:8787',pin=process.env.RBA_TLS_SPKI;
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:pin?[`--ignore-certificate-errors-spki-list=${pin}`]:[]});
try {
  const context=await browser.newContext({viewport:{width:1440,height:1000}});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.name));
  await page.goto(origin);
  await page.locator('#token').fill(readFileSync('/credentials/login-token','utf8').trim());
  await page.getByRole('button',{name:'Open control room'}).click();
  await page.locator('.card').first().waitFor();
  const runtimes=await page.evaluate(async()=>(await(await fetch('/api/runtimes')).json()).runtimes.filter(r=>!r.observation));
  const states=[];
  for(const r of runtimes) {
    await page.getByRole('button',{name:'Open '+r.label,exact:true}).click();
    await page.locator('#detail').getByRole('heading',{name:r.label,exact:true}).waitFor();
    const upload=page.getByRole('button',{name:'Upload session',exact:true});
    const enabled=await upload.isEnabled();
    assert.equal(enabled,!!(r.adapter_version&&r.configured&&r.desired_state!=='disabled'&&!r.active_jobs));
    states.push({site:r.site,uploadEnabled:enabled});
  }
  // Confirm the new handler is loaded, with a deliberately invalid, non-mutating request.
  const result=await page.evaluate(async id=>{
    const me=await(await fetch('/api/me')).json();
    const response=await fetch(`/api/runtimes/${id}/session-upload`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':me.csrf},body:'{}'});
    return {status:response.status,code:(await response.json()).error};
  },runtimes[0].id);
  assert.deepEqual(result,{status:400,code:'session_required'});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);
  await page.getByRole('button',{name:'Sign out'}).click();
  console.log(JSON.stringify({deployedUploadGui:'passed',runtimes:states,mobileLayout:'passed',supplierRequests:0}));
} finally {await browser.close();}
