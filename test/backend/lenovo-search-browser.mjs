import assert from 'node:assert/strict';
import {LenovoBrowser} from '../../src/browser.ts';
import {searchCatalog,searchInput,CATALOG_PATH,CATALOG_PAGE} from '../../src/adapters/lenovo-search-contract.ts';
import {lenovoFixtureSession} from '../lenovo-fixtures.ts';
for(const mode of ['success','repeated-page','non-touch']){
 const b=await LenovoBrowser.open(lenovoFixtureSession(),40,true),calls=[];
 try{
  await b.context.route('**/*',async route=>{
   const q=route.request(),u=new URL(q.url());
   if(u.pathname===new URL(CATALOG_PAGE).pathname){const url=new URL(CATALOG_PATH,'https://openapi.lenovo.com');url.searchParams.set('params',encodeURIComponent(JSON.stringify({page:'1',pageSize:1,facets:['invented']})));
    return route.fulfill({contentType:'text/html',body:`<script>fetch(${JSON.stringify(url.href)},{credentials:'include'});</script>`});}
   if(u.pathname===CATALOG_PATH){const p=JSON.parse(decodeURIComponent(u.searchParams.get('params'))),n=Number(p.page);assert.deepEqual(p.facets,['invented']);calls.push(n);
    return route.fulfill({headers:{'access-control-allow-origin':'https://www.lenovo.com','access-control-allow-credentials':'true'},json:{data:{page:mode==='repeated-page'?1:n,pageSize:1,pageCount:2,count:2,currencyCode:'USD',data:[{products:[{productCode:'TEST000'+n,productName:'Invented laptop',url:'/p/laptops/thinkpad/thinkpadt/invented/test000'+n,finalPrice:'1500.00',currencyCode:'USD',purchaseFlag:true,classification:[{a:'Display',b:mode==='non-touch'?'14" Non-Touch':'14" Touch'},{a:'Operating System',b:'Windows 11 Pro 64'}]}]}]}}});}
   return route.abort();
  });
  const run=()=>searchCatalog(searchInput({}),asyncReader,new AbortController().signal),asyncReader=await b.catalogReader();
  if(mode==='repeated-page')await assert.rejects(run(),/incomplete_scope/);else{const result=await run();assert.equal(result.coverage.scanned,2);assert.equal(result.devices.length,mode==='success'?2:0);}
  assert.deepEqual(calls,[1,1,2]);console.log('PASS: Lenovo search browser '+mode);
 }finally{await b.close();}
}

// Exercise the actual Actions form and saved-result presentation with invented data.
const {chromium}=await import('playwright');const {readFileSync}=await import('node:fs');
const browser=await chromium.launch({headless:true,chromiumSandbox:true});
try{
 const page=await browser.newPage();await page.route('**/*',route=>route.fulfill({contentType:route.request().url().endsWith('actions.js')?'text/javascript':'text/html',body:route.request().url().endsWith('actions.js')?readFileSync(new URL('../../web/actions.js',import.meta.url),'utf8'):'<div id="detail"></div>'}));
 await page.goto('https://fixture.invalid/');await page.evaluate(async()=>{
  const {actionsUI}=await import('/actions.js');window.calls=[];
  const ui=actionsUI({request:async(path,body)=>{if(body){window.calls.push(body);return{};}return {catalog:[{id:'lenovo.search_devices@1'}],actions:[],counts:{open:0,closed:0},nextCursor:null};},escape:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),time:v=>v,human:v=>v,notify:()=>{},refresh:async()=>{}});
  await ui.load('invented-runtime');document.getElementById('detail').innerHTML=ui.section({id:'invented-runtime',site:'lenovo',current_session:true,desired_state:'paused'},true);
 });
 await page.getByLabel('Minimum memory (GB)').fill('32');await page.getByRole('button',{name:'Search devices',exact:true}).click();
 const calls=await page.evaluate(()=>window.calls);assert.equal(calls.length,1);assert.equal(calls[0].workflow,'lenovo.search_devices@1');assert.equal(calls[0].input.minMemoryGB,32);assert.equal(calls[0].input.windowsPro,true);assert.equal(await page.getByRole('button',{name:/confirm/i}).count(),0);
 console.log('PASS: Lenovo search Actions form');
}finally{await browser.close();}

const assistedBrowser=await chromium.launch({headless:true,chromiumSandbox:true});
try{
 const page=await assistedBrowser.newPage();await page.route('**/*',route=>route.fulfill({contentType:route.request().url().endsWith('actions.js')?'text/javascript':'text/html',body:route.request().url().endsWith('actions.js')?readFileSync(new URL('../../web/actions.js',import.meta.url),'utf8'):'<div id="detail"></div>'}));await page.goto('https://fixture.invalid/');
 const {assistedHandoff}=await import('../lenovo-assisted-fixtures.ts');
 await page.evaluate(async handoff=>{
  const {actionsUI}=await import('/actions.js');window.calls=[];
  const search={id:'invented-search',workflow:'lenovo.search_devices@1',state:'succeeded',input:{family:'ThinkPad'},result:{message:'Invented result',coverage:{scanned:1,pages:1},devices:[handoff.device]}};
  const prepared={id:'invented-handoff',workflow:'lenovo.prepare_quote_handoff@1',state:'succeeded',input:handoff.input,result:handoff};
  const ui=actionsUI({request:async(path,body)=>{if(body){window.calls.push({path,body});return{};}return {catalog:['lenovo.search_devices@1','lenovo.prepare_quote_handoff@1','lenovo.verify_saved_quote@1'].map(id=>({id})),actions:path.includes('state=open')?[]:[search,prepared],counts:{open:0,closed:2},nextCursor:null};},escape:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),time:v=>v,human:v=>v,notify:()=>{},refresh:async()=>{}});await ui.load('invented-runtime');document.getElementById('detail').innerHTML=ui.section({id:'invented-runtime',site:'lenovo',current_session:true,desired_state:'paused'},true);
 },assistedHandoff());
 await page.getByText('Prepare assisted quote',{exact:true}).click();await page.getByLabel('Quote name',{exact:true}).fill('Ticket replacement');await page.getByRole('button',{name:'Prepare quote details'}).click();await page.getByLabel('Saved quote link or number').fill('QTEST12345');await page.getByRole('button',{name:'Verify saved quote',exact:true}).click();
 const calls=await page.evaluate(()=>window.calls);assert.equal(calls.length,2);assert.equal(calls[0].body.workflow,'lenovo.prepare_quote_handoff@1');assert.deepEqual(calls[0].body.input,{searchActionId:'invented-search',sku:'21TEST0001',quantity:1,quoteName:'Ticket replacement',quoteDescription:''});assert.deepEqual(calls[1].body.input,{handoffActionId:'invented-handoff',quoteReference:'QTEST12345'});assert.equal(await page.getByRole('button',{name:/Confirm|Select for cart/}).count(),0);assert.equal(await page.getByRole('link',{name:'Open laptop in Lenovo'}).getAttribute('target'),'_blank');assert.ok(await page.getByLabel('Prepared quote details').inputValue().then(x=>x.includes('21TEST0001')));
 await page.setViewportSize({width:390,height:844});assert.equal(await page.getByRole('button',{name:'Verify saved quote'}).isVisible(),true);console.log('PASS: assisted quote handoff and verification controls; no provider writes');
}finally{await assistedBrowser.close();}

const commerceBrowser=await chromium.launch({headless:true,chromiumSandbox:true});
try{
 const page=await commerceBrowser.newPage();await page.route('**/*',route=>route.fulfill({contentType:route.request().url().endsWith('actions.js')?'text/javascript':'text/html',body:route.request().url().endsWith('actions.js')?readFileSync(new URL('../../web/actions.js',import.meta.url),'utf8'):'<div id="detail"></div>'}));await page.goto('https://fixture.invalid/');
 const {assistedHandoff}=await import('../lenovo-assisted-fixtures.ts');
 await page.evaluate(async handoff=>{
  const {actionsUI}=await import('/actions.js');window.calls=[];
  const cartWorkflow='lenovo.add_device_to_cart@2',quoteWorkflow='lenovo.create_quote@2',empty={lines:[],total:0},cart={lines:[{sku:handoff.device.sku,quantity:1,total:1234,subItems:[]}],total:1234};
  const search={id:'invented-search',workflow:'lenovo.search_devices@1',state:'succeeded',input:{family:'ThinkPad'},result:{message:'Invented result',coverage:{scanned:1,pages:1},devices:[handoff.device]}};
  const previewExpiresAt=new Date(Date.now()+600000).toISOString(),ready={id:'cart-preview',workflow:cartWorkflow,state:'ready',input:{sku:handoff.device.sku,quantity:1},previewHash:'exact-cart-hash',previewExpiresAt,preview:{canExecute:true,device:handoff.device,cart:empty,message:'Review selected device.'}};
  const done={...ready,id:'cart-done',state:'succeeded',result:{cart,message:'Selected device verified in cart.'}},quote={id:'quote-preview',workflow:quoteWorkflow,state:'ready',input:{quoteName:'Invented quote',quoteDescription:'Invented description'},previewHash:'exact-quote-hash',previewExpiresAt,preview:{canExecute:true,cart,message:'Lenovo may send a normal quote notification. No order is placed.'}};
  const legacy={id:'legacy-uncertain',workflow:'lenovo.add_device_to_cart@1',state:'uncertain',input:{sku:handoff.device.sku}};
  const ui=actionsUI({request:async(path,body)=>{if(body){window.calls.push({path,body});return{};}const open=path.includes('state=open');return {catalog:['lenovo.search_devices@1',cartWorkflow,quoteWorkflow].map(id=>({id})),actions:open?[ready,quote,legacy]:[search,done],counts:{open:3,closed:2},nextCursor:null};},escape:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),time:v=>v,human:v=>v,notify:()=>{},refresh:async()=>{}});
  const runtime={id:'invented-runtime',site:'lenovo',current_session:true,desired_state:'paused'};window.render=async admin=>{await ui.load(runtime.id);document.getElementById('detail').innerHTML=ui.section(runtime,admin);};await window.render(true);
 },assistedHandoff());
 await page.getByLabel('Cart quantity for 21TEST0001').fill('2');await page.evaluate(()=>window.render(true));assert.equal(await page.getByLabel('Cart quantity for 21TEST0001').inputValue(),'2');await page.getByRole('button',{name:'Preview add to cart',exact:true}).click();
 await page.getByRole('button',{name:'Confirm add to cart',exact:true}).click();
 const form=page.locator('[data-quote-cart="cart-done"]');await form.getByLabel('Quote name',{exact:true}).fill('Ticket replacement');await form.getByLabel('Quote description',{exact:true}).fill('Invented request');await page.evaluate(()=>window.render(true));assert.equal(await form.getByLabel('Quote name',{exact:true}).inputValue(),'Ticket replacement');await form.getByRole('button',{name:'Preview quote from this cart',exact:true}).click();
 await page.getByRole('button',{name:'Confirm save quote',exact:true}).click();
 const calls=await page.evaluate(()=>window.calls);assert.equal(calls.length,4);
 assert.equal(calls[0].body.workflow,'lenovo.add_device_to_cart@2');assert.deepEqual(calls[0].body.input,{searchActionId:'invented-search',sku:'21TEST0001',quantity:2});
 assert.equal(calls[1].path,'/api/runtimes/invented-runtime/actions/cart-preview/confirm');assert.deepEqual(calls[1].body,{previewHash:'exact-cart-hash'});
 assert.equal(calls[2].body.workflow,'lenovo.create_quote@2');assert.deepEqual(calls[2].body.input,{cartActionId:'cart-done',quoteName:'Ticket replacement',quoteDescription:'Invented request'});
 assert.equal(calls[3].path,'/api/runtimes/invented-runtime/actions/quote-preview/confirm');assert.deepEqual(calls[3].body,{previewHash:'exact-quote-hash'});
 await page.setViewportSize({width:390,height:844});assert.equal(await page.getByRole('button',{name:'Confirm save quote',exact:true}).isVisible(),true);
 await page.evaluate(()=>window.render(false));assert.equal(await page.getByRole('button',{name:/Confirm|Preview add to cart|Preview quote from this cart/}).count(),0);
 console.log('PASS: native cart and quote preview/confirmation forms, drafts, legacy history and viewer controls');
}finally{await commerceBrowser.close();}
