// Invented responses only. Runs the production entry point in isolated Chromium.
import {chromium} from 'playwright';import assert from 'node:assert/strict';import {existsSync} from 'node:fs';
import {EncryptedFiles} from '../../src/crypto.ts';
import {COMMERCE_CONTEXT,COMMERCE_RESPONSE,COMMERCE_API,CART_PAGE,LENOVO_NATIVE_CART as LENOVO_CART,LENOVO_NATIVE_QUOTE as LENOVO_QUOTE,mutation} from '../../src/adapters/lenovo-commerce-contract.ts';
import {commerceCart,cartInput,quoteInput,commerceSku} from '../lenovo-commerce-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE,quoting=['quote','wrong-quote','quote-reconcile','missing-receipt'].includes(mode),input=quoting?quoteInput:cartInput;let submissions=0,checks=0,filled=quoting||mode==='changed-cart'||mode==='cart-reconcile';
const security='https://www.lenovo.com/invented-path/browser-check/fixed/script',live=mode!=='preview'&&!mode.includes('reconcile')&&mode!=='missing-receipt';
const headers={'access-control-allow-origin':'https://www.lenovo.com','access-control-allow-credentials':'true'};
const productPage='https://www.lenovo.com/us/lenovopro/en/p/laptops/invented/21test0001';
const control=mode==='missing-control'?'':`<button id="quickAdd">Add To Cart</button><script>
 document.getElementById('quickAdd').onclick=()=>{
  const send=()=>{const x=new XMLHttpRequest();x.open('POST',${JSON.stringify(COMMERCE_API+'/api/cart/item')});x.withCredentials=true;
   x.setRequestHeader('Content-Type','application/x-www-form-urlencoded; charset=UTF-8');
   x.send(${JSON.stringify('productSource=pdp&qty='+(mode==='changed-control'?'2':'1')+'&productCode='+commerceSku+'&coupon=&promotedOptions=')});};
  send();${mode==='duplicate-control'?'send();':''}
 };</script>`;
const response={status:200,data:{id:'900719925474099999',quoteId:'Q-TEST'}},launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{assert.deepEqual(options.args,mode==='preview'||mode.includes('reconcile')||mode==='missing-receipt'?[]:['--disable-http2','--disable-quic']);const browser=await launch(options),newContext=browser.newContext.bind(browser);browser.newContext=async options=>{
 assert.equal(options.javaScriptEnabled,live);const context=await newContext(options),original=context.route.bind(context);
 await original('**/*',async route=>{const q=route.request();if(q.url()===CART_PAGE||q.url()===productPage){assert.equal(q.url(),live&&!quoting?productPage:CART_PAGE);return route.fulfill({contentType:'text/html',body:'<html><script>fetch("/checkout",{method:"POST"}).catch(()=>{})</script>'+control+(mode==='missing-bootstrap'?'':`<script src="${security}"></script>`)+'</html>'});}
 if(q.url()===security){
  if(q.method()==='GET')return route.fulfill({contentType:'application/javascript',body:`fetch(${JSON.stringify(security)},{method:'POST',body:JSON.stringify({sensor_data:'invented-browser-data'})}).catch(()=>{});`});
  assert.equal(q.method(),'POST');assert.equal(q.postData(),'{"sensor_data":"invented-browser-data"}');checks++;
  return route.fulfill({status:mode==='bootstrap-denied'?403:201,body:'{}'});
 }
 if(q.method()==='POST'){
  const m=mutation(quoting?LENOVO_QUOTE:LENOVO_CART,input);assert.equal(q.url(),m.url);assert.equal(q.postData(),m.body);assert.ok(checks>0);assert.equal(q.resourceType(),'xhr');assert.equal(++submissions,1);
  if(mode==='network-after-submit')return route.abort();
  if(mode==='denied')return route.fulfill({status:403,headers,body:'Access Denied'});
  if(mode==='redirect')return route.fulfill({status:307,headers:{...headers,location:m.url},body:''});
  filled=true;
  return route.fulfill({headers:mode==='cors-response-loss'?{}:headers,contentType:'application/json',body:mode==='invalid-response'?'invented invalid JSON':JSON.stringify(response)});
 }
 if(q.url()===COMMERCE_API+'/api/cart')return route.fulfill({json:commerceCart(filled),headers});
 assert.equal(q.url(),COMMERCE_API+'/api/quote/view?id=900719925474099999');return route.fulfill({headers,json:{status:200,data:{id:'900719925474099999',quoteId:'Q-TEST',quoteName:quoteInput.quoteName,details:{quoteDesc:quoteInput.quoteDescription},cartNumber:'invented-cart',currency:'USD',totalPrice:1234,items:[{partNumber:commerceSku,qty:mode==='wrong-quote'?2:1,priceUnit:1234,totalPrice:1234,subItems:[]}]}}});});
 // A return to APIRequestContext transport would fail these production-CLI cases.
 context.route=async(pattern,handler)=>original(pattern,route=>{route.fetch=async()=>{throw Error('API request transport forbidden');};return handler(route);});return context;};return browser;};
process.argv[2]=mode==='preview'||mode.includes('reconcile')||mode==='missing-receipt'?'action-preflight':'native-act';await import('../../src/adapters/lenovo-action-cli.ts');
const enc=new EncryptedFiles('/credentials/key.pem'),failed=['changed-cart','wrong-quote','network-after-submit','expired-grant','missing-receipt','denied','redirect','invalid-response','missing-bootstrap','bootstrap-denied','lost-reconcile','truncated-reconcile','missing-control','changed-control'].includes(mode);
assert.equal(process.exitCode,failed?1:undefined);assert.equal(submissions,['preview','changed-cart','expired-grant','cart-reconcile','quote-reconcile','missing-receipt','missing-bootstrap','bootstrap-denied','rejected-reconcile','lost-reconcile','truncated-reconcile','missing-control','changed-control'].includes(mode)?0:1);
if(failed){assert.equal(existsSync('/data/action-result.enc'),false);process.exitCode=0;}else{const result=enc.read('/data/action-result.enc',COMMERCE_CONTEXT);assert.ok(result.cart||result.quote);if(mode==='rejected-reconcile')assert.equal(result.outcome,'rejected');}
if(submissions&&mode!=='network-after-submit'){
 const receipt=enc.read('/data/action-response.enc',COMMERCE_RESPONSE);assert.equal(receipt.status,mode==='denied'?403:mode==='redirect'?307:200);assert.equal(receipt.bodyComplete,mode!=='redirect');
 if(mode==='denied')assert.equal(receipt.text,'Access Denied');
 if(mode==='invalid-response')assert.equal(receipt.text,'invented invalid JSON');
}
console.log('PASS: Lenovo commerce '+mode+'; Chromium submissions='+submissions);
