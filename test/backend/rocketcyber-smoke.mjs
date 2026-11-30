// Read-only deployed UI verification. Provider requests and runtime writes are blocked.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const origin = process.env.RBA_UI_ORIGIN, pin = process.env.RBA_TLS_SPKI;
assert.ok(origin?.startsWith('https://'));
const browser = await chromium.launch({ headless: true, chromiumSandbox: true, args: pin ? [`--ignore-certificate-errors-spki-list=${pin}`] : [] });
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, timezoneId: 'America/Chicago' });
  const errors = []; let supplierRequests = 0;
  await context.route('**/*', route => {
    const q = route.request(), u = new URL(q.url());
    if (u.origin !== origin) { supplierRequests++; return route.abort(); }
    if (q.method() !== 'GET' && !['/api/login', '/api/logout'].includes(u.pathname)) return route.abort();
    return route.continue();
  });
  const page = await context.newPage(); page.on('pageerror', e => errors.push(e.name));
  await page.goto(origin); await page.locator('#token').fill(readFileSync('/credentials/login-token', 'utf8').trim());
  await page.getByRole('button', { name: 'Open control room' }).click(); await page.locator('.card').first().waitFor();
  assert.equal(await page.locator('.card').count(), 4); assert.equal(await page.locator('#test-count').innerText(), '(0)');
  await page.getByRole('button', { name: 'Open RocketCyber', exact: true }).click();
  await page.locator('#detail').getByRole('heading',{name:'RocketCyber',exact:true}).waitFor();
  const runtime=await page.evaluate(async()=>{const o=await(await fetch('/api/runtimes')).json();return o.runtimes.find(r=>r.site==='rocketcyber'&&!r.observation);});
  if(!runtime.current_session){assert.match(await page.getByRole('button',{name:'Open RocketCyber',exact:true}).innerText(),/Session not connected/);assert.match(await page.locator('#runtime-panel-overview').innerText(),/Stored collection data is available/);}
  else assert.match(await page.locator('#runtime-panel-overview').innerText(),/Accepted session/);
  const inventoryResponse=page.waitForResponse(r=>r.url()===origin+`/api/runtimes/${runtime.id}/inventory`&&r.request().method()==='GET');
  await page.getByRole('tab',{name:'Collections',exact:true}).click();
  await page.locator('#device-results tbody tr').first().waitFor();
  const count = (await(await inventoryResponse).json()).snapshot.devices.length; assert.equal(await page.locator('#device-results tbody tr').count(), Math.min(25,count));
  assert.match(await page.locator('[data-pagination="devices"]').innerText(),new RegExp(count.toLocaleString('en-US')));
  const detail = await page.locator('#detail').innerText(); assert.equal(/rocketcyber-inventory@0\.1\.0/i.test(detail), true, 'adapter version is displayed');
  assert.equal(/MAC/.test(detail), true, 'MAC column is displayed'); assert.equal(/comments/i.test(detail), true, 'Comments column is displayed');
  assert.equal(await page.getByRole('button', { name: 'Upload session', exact: true }).count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Renew now' }).isDisabled(), true);
  if(!runtime.current_session)assert.equal(await page.getByRole('button', { name: 'Collect now' }).isDisabled(), true);
  const id = await page.locator('#device-results tbody tr').first().locator('td').nth(1).innerText();
  await page.locator('#device-search').fill(id); assert.equal(await page.locator('#device-results tbody tr').count(), 1);
  await page.locator('#device-search').fill('invented-no-such-device-229884'); assert.match(await page.locator('#device-results').innerText(), /No records/);
  await page.locator('#device-search').fill(''); assert.equal(await page.locator('#device-results tbody tr').count(), Math.min(25,count));
  if(count>25){await page.getByRole('button',{name:'Next devices page',exact:true}).click();assert.match(await page.locator('[data-pagination="devices"]').innerText(),/26–/);}
  await page.getByRole('tab',{name:'Logs',exact:true}).click();await page.getByRole('tab',{name:'Audit trail',exact:false}).click();
  await page.waitForTimeout(5500);assert.equal(await page.getByRole('tab',{name:'Logs',exact:true}).getAttribute('aria-selected'),'true');
  await page.getByRole('tab',{name:'Collections',exact:true}).click();await page.locator('#device-search').waitFor();
  if(count>25)assert.match(await page.locator('[data-pagination="devices"]').innerText(),/26–/);
  await page.setViewportSize({ width: 390, height: 844 }); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  for (const name of ['Lenovo Pro US', 'ThreatLocker', 'Datto EDR']) {
    await page.getByRole('button', { name: 'Open ' + name, exact: true }).click();
    await page.locator('#detail').getByRole('heading', { name, exact: true }).waitFor();
    await page.getByRole('button', { name: 'Upload session', exact: true }).waitFor();
  }
  await page.getByRole('button',{name:'Session Manager',exact:true}).click();
  await page.locator('[data-sm-owner]').first().waitFor();
  const manager=await page.evaluate(async()=>await(await fetch('/api/session-manager')).json());
  assert.equal(manager.owners.filter(o=>o.kind==='runtime').length,4);assert.equal(manager.owners.filter(o=>o.kind==='connection').length,1);
  assert.equal(manager.owners.filter(o=>o.maintenance_state==='enabled').length,5);assert.equal(manager.captureAvailable,true);
  await page.getByRole('button',{name:'Manage '+runtime.label,exact:true}).click();
  const managed=page.locator('#session-manager-detail');await managed.getByRole('heading',{name:runtime.label,exact:true}).waitFor();
  await managed.getByRole('tab',{name:'Policy',exact:true}).click();assert.equal(await managed.getByLabel('Maintain this session',{exact:true}).isChecked(),true);
  assert.equal(await managed.getByLabel('Session check interval (minutes)',{exact:true}).inputValue(),'5');
  await managed.getByRole('tab',{name:'Versions',exact:true}).click();assert.ok(await managed.locator('#sm-panel-versions tbody tr').count()<=20);
  await managed.getByRole('tab',{name:'Activity',exact:true}).click();await managed.locator('[data-sm-group=jobs] > summary').click();
  await page.waitForTimeout(5500);assert.equal(await managed.locator('[data-sm-group=jobs]').getAttribute('open'),'');
  await managed.getByRole('tab',{name:'Recovery',exact:true}).click();assert.match(await managed.innerText(),/Shared sign-in/);
  assert.equal(await managed.locator('a[href="/recovery-help.html"]').count(),1);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.locator('#session-filter').selectOption('connection');assert.equal(await page.locator('[data-sm-owner]').count(),1);
  await page.locator('#session-filter').selectOption('all');
  await page.getByRole('button',{name:'Runtimes',exact:true}).click();
  await page.getByRole('button',{name:'Open Datto EDR',exact:true}).click();
  const edrOverview=await page.evaluate(async()=>await(await fetch('/api/runtimes')).json());const edr=edrOverview.runtimes.find(r=>r.site==='infocyte');assert.equal(edr.health,'healthy');assert.equal(edr.maintenance_enabled,true);
  const edrInventory=page.waitForResponse(r=>r.url()===origin+`/api/runtimes/${edr.id}/inventory`);
  await page.getByRole('tab',{name:'Collections',exact:true}).click();const fleet=(await(await edrInventory).json()).snapshot;await page.locator('#device-results tbody tr').first().waitFor();assert.equal(await page.locator('#device-results tbody tr').count(),Math.min(25,fleet.devices.length));assert.ok(fleet.complete);assert.ok(fleet.organizations.length>0);
  await page.getByRole('tab',{name:'Overview',exact:true}).click();assert.match(await page.locator('.product-auth').innerText(),/KaseyaOne/);
  await page.getByRole('button',{name:'Session Manager',exact:true}).click();
  await page.locator('#connection-setup > summary').click();
  const shared=page.getByRole('button',{name:'Open KaseyaOne',exact:true});
  if(await shared.count()){await shared.click();await page.locator('#auth-detail').getByRole('heading',{name:'KaseyaOne',exact:true}).waitFor();await page.locator('#auth-detail').getByRole('tab',{name:'Sessions',exact:true}).click();await page.locator('#auth-detail').getByRole('heading',{name:'Encrypted session versions'}).waitFor();await page.locator('#auth-detail').getByRole('tab',{name:'Logs',exact:true}).click();await page.waitForTimeout(5500);assert.equal(await page.locator('#auth-detail').getByRole('tab',{name:'Logs',exact:true}).getAttribute('aria-selected'),'true');}
  assert.match(await page.locator('#worker').innerText(), /Worker online/); assert.deepEqual(errors, []); assert.equal(supplierRequests, 0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  console.log(JSON.stringify({ deployedRocketCyber: 'passed', deviceCount: count, cards: 4, testCards: 0, sessionStatus: 'explicit', sectionTabs:'passed', pagination:'passed',pollingPersistence:'passed',inventorySearch: 'passed', uploadControls: 'passed', mobileLayout: 'passed',sessionManager:'passed',maintainedOwners:5, supplierRequests, runtimeWrites: 0 }));
} finally { await browser.close(); }
