// Read-only deployed verification. No supplier requests or runtime changes.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const origin=process.env.RBA_UI_ORIGIN,pin=process.env.RBA_TLS_SPKI;
assert.ok(origin?.startsWith('https://'));
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:pin?[`--ignore-certificate-errors-spki-list=${pin}`]:[]});
try {
  const context=await browser.newContext({viewport:{width:1440,height:1050},timezoneId:'America/Chicago'});
  let supplierRequests=0,runtimeWrites=0;const errors=[];
  await context.route('**/*',route=>{
    const q=route.request(),u=new URL(q.url());
    if(u.origin!==origin){supplierRequests++;return route.abort();}
    if(q.method()!=='GET'&&!['/api/login','/api/logout'].includes(u.pathname)){runtimeWrites++;return route.abort();}
    return route.continue();
  });
  const page=await context.newPage();page.on('pageerror',e=>errors.push(e.name));
  await page.goto(origin);await page.locator('#token').fill(readFileSync('/credentials/login-token','utf8').trim());
  await page.getByRole('button',{name:'Open control room'}).click();
  await page.getByRole('button',{name:'Open Lenovo Pro US',exact:true}).click();
  const loaded=page.waitForResponse(r=>r.url().endsWith('/orders'));
  await page.getByRole('tab',{name:'Collections',exact:true}).click();
  const response=await loaded;assert.equal(response.status(),200);const {snapshot}=await response.json();
  assert.equal(snapshot.complete,true);assert.ok(snapshot.orders.length>0);assert.equal(snapshot.accountBinding,undefined);
  await page.locator('#order-results > .tablewrap > table > tbody > tr').first().waitFor();
  assert.equal(await page.locator('#order-results > .tablewrap > table > tbody > tr').count(),Math.min(20,snapshot.orders.length));
  const order=snapshot.orders.find(o=>o.lines.some(l=>l.shipments?.some(s=>s.trackingLink.status==='available')))??snapshot.orders[0];
  const line=order.lines.find(l=>l.shipments?.some(s=>s.trackingLink.status==='available'))??order.lines[0];
  // Search the whole snapshot so the selected order is visible on page one.
  await page.locator('#order-search').fill(order.orderNumber);
  const orderDetails=page.locator(`[data-order-id="${order.orderId}"]`),lineDetails=page.locator(`[data-order-line="${line.key}"]`);
  await orderDetails.locator(':scope > summary').click();await lineDetails.locator(':scope > summary').click();
  assert.ok((await lineDetails.innerText()).includes(line.partNumber));assert.ok((await lineDetails.innerText()).includes(line.quantity));
  for(const link of await lineDetails.getByRole('link').all()){
    assert.equal(new URL(await link.getAttribute('href')).origin,'https://wwwapps.ups.com');assert.equal(await link.getAttribute('rel'),'noopener noreferrer');
  }
  await page.waitForTimeout(5500);assert.equal(await orderDetails.getAttribute('open'),'');assert.equal(await lineDetails.getAttribute('open'),'');
  assert.equal(await page.locator('#order-search').inputValue(),order.orderNumber);
  if(process.env.RBA_UI_EVIDENCE_DIR){await page.locator('#runtime-panel-collections').scrollIntoViewIfNeeded();await page.screenshot({path:process.env.RBA_UI_EVIDENCE_DIR+'/lenovo-desktop.png'});}
  await page.getByRole('tab',{name:'Overview',exact:true}).click();await page.getByRole('tab',{name:'Collections',exact:true}).click();
  await page.locator('#order-search').waitFor();assert.equal(await lineDetails.getAttribute('open'),'');
  await page.locator('#order-search').fill('no-match-invented-query');assert.match(await page.locator('#order-results').innerText(),/No matching orders/);
  await page.locator('#order-search').fill(order.orderNumber);
  await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#order-search').focus();
  await lineDetails.locator(':scope > summary').evaluate(el=>el.scrollIntoView({block:'start'}));const box=await lineDetails.locator(':scope > summary').boundingBox();assert.ok(box.x>=0&&box.x+box.width<=390);
  if(process.env.RBA_UI_EVIDENCE_DIR){await page.screenshot({path:process.env.RBA_UI_EVIDENCE_DIR+'/lenovo-mobile.png'});}
  assert.deepEqual(errors,[]);assert.equal(supplierRequests,0);assert.equal(runtimeWrites,0);
  await page.getByRole('button',{name:'Sign out',exact:true}).click();
  console.log(JSON.stringify({deployedLenovoOrders:'passed',orders:snapshot.orders.length,lines:snapshot.orders.reduce((n,o)=>n+o.lines.length,0),search:'passed',expansion:'passed',pollingPersistence:'passed',trackingLinks:'passed',mobileLayout:'passed',supplierRequests,runtimeWrites}));
}finally{await browser.close();}
