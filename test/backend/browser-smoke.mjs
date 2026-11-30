import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const origin=process.env.RBA_UI_ORIGIN ?? 'http://127.0.0.1:8787';
const pin=process.env.RBA_TLS_SPKI;
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:pin?[`--ignore-certificate-errors-spki-list=${pin}`]:[]});
try {
  const context=await browser.newContext({viewport:{width:1440,height:1050},timezoneId:'America/Chicago'});
  await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  const page=await context.newPage(), errors=[];page.on('pageerror',error=>errors.push(error.name));
  await page.goto(origin);
  await page.locator('#token').fill(readFileSync('/credentials/login-token','utf8').trim());
  await page.getByRole('button',{name:'Open control room'}).click();
  await page.locator('.card').first().waitFor();
  const tests=Number(process.env.RBA_UI_TEST_COUNT??6);
  assert.equal(await page.locator('.card').count(),3+tests);
  assert.equal(await page.locator('.card .badge').filter({hasText:'main'}).count(),3);
  assert.equal(await page.locator('.card .badge').filter({hasText:'test'}).count(),tests);
  if(tests){
    await page.locator('.card').filter({has:page.locator('.badge',{hasText:'test'})}).first().click();
    await page.getByRole('heading',{name:'Recorded checkpoints'}).waitFor();
    assert.equal(await page.locator('#detail button').count(),0);
    assert.match(await page.locator('#detail').innerText(),/Last authenticated access/);
    await page.locator('#show-tests').uncheck();
    assert.equal(await page.locator('.card').count(),3);
    assert.equal(await page.locator('#detail').isHidden(),true);
    await page.locator('#show-tests').check();
    assert.equal(await page.locator('.card').count(),3+tests);
  }
  await page.getByRole('button',{name:'Open Lenovo Pro US',exact:true}).click();
  await page.getByRole('tab',{name:'Sessions',exact:true}).click();
  await page.getByRole('heading',{name:'Session versions'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Renew now'}).isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'Verify candidate'}).isDisabled(),true);
  assert.match(await page.locator('#worker').innerText(),/Worker online/);
  await page.getByRole('button',{name:'Open ThreatLocker',exact:true}).click();
  await page.getByRole('tab',{name:'Collections',exact:true}).click();
  await page.getByRole('heading',{name:'Devices',exact:true}).waitFor();
  await page.getByRole('tab',{name:'Access tests',exact:true}).click();
  await page.getByRole('heading',{name:'Unattended access tests',exact:true}).waitFor();
  if(process.env.RBA_UI_CONTINUITY==='running'){
    assert.equal(await page.getByRole('button',{name:'Test 24 hours',exact:true}).isDisabled(),true);
    assert.match(await page.getByRole('button',{name:'Open ThreatLocker',exact:true}).innerText(),/running.*24h/);
  }
  assert.equal(await page.getByRole('button',{name:'Renew now'}).isDisabled(),true);
  if(process.env.RBA_UI_DEVICE_COUNT){
    await page.getByRole('tab',{name:'Collections',exact:true}).click();
    const count=Number(process.env.RBA_UI_DEVICE_COUNT);
    await page.locator('#device-results tbody tr').first().waitFor();
    assert.equal(await page.locator('#device-results tbody tr').count(),Math.min(25,count));
    const id=await page.locator('#device-results tbody tr').first().locator('td').nth(1).innerText();
    await page.locator('#device-search').fill(id);
    assert.equal(await page.locator('#device-results tbody tr').count(),1);
    await page.locator('#device-search').fill('no-such-invented-device-983754');
    assert.match(await page.locator('#device-results').innerText(),/No records/);
    await page.locator('#device-search').fill('');
    assert.equal(await page.locator('#device-results tbody tr').count(),Math.min(25,count));
  }
  await page.screenshot({path:'/evidence/control-room.png',fullPage:true});
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await page.screenshot({path:'/evidence/control-room-mobile.png',fullPage:true});
  await page.getByRole('button',{name:'Sign out'}).click();await page.locator('#token').waitFor();
  assert.deepEqual(errors,[]);
  console.log(`PASS: desktop/mobile UI, login, three main and ${tests} test runtimes, test filter/read-only details, device inventory/search, expiry/renewal gates, worker telemetry, logout; no supplier requests`);
} finally {await browser.close();}
