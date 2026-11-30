import { chromium } from 'playwright';
import type { Browser } from 'playwright';
import { createServer,createConnection } from 'node:net';
import { EncryptedFiles,SESSION_CONTEXT } from '../crypto.ts';
import { readPrivate } from '../private-files.ts';
import { parseConfig } from '../config.ts';
import { validateSession } from '../session.ts';
import { nativeSubmission } from '../native-submission.ts';
import { bootstrapStorefront,storefrontPolicy,prepareCartControl,submitCartControl } from './lenovo-storefront.ts';
import { serializeRequests } from '../request-queue.ts';
import { parseSourceJson } from '../json.ts';
import { object } from '../model.ts';
import { requireThat,safeFailure } from '../errors.ts';
import { COMMERCE_CONTEXT,COMMERCE_RESPONSE,COMMERCE_API,CART_PAGE,productPage,cartWorkflow,nativeCommerce,commerceInput,commerceAllowed,mutation,cartSnapshot,selectedCart,rejectedCart,providerData,quoteReceipt } from './lenovo-commerce-contract.ts';
import type { Cart } from './lenovo-commerce-contract.ts';
const enc=new EncryptedFiles('/credentials/key.pem');let browser:Browser|undefined;
let submission:Awaited<ReturnType<typeof nativeSubmission>>|undefined;
const bridge=createServer(c=>{const u=createConnection('/egress/proxy.sock');c.on('error',()=>u.destroy());u.on('error',()=>c.destroy());c.pipe(u).pipe(c)});
const timer=setTimeout(()=>void browser?.close(),120000);
try{
 const mode=process.argv[2];requireThat(['native-act','action-preflight'].includes(mode??''),'configuration_invalid');
 const config=parseConfig(JSON.parse(readPrivate('/credentials/config.json').toString())),session=validateSession(enc.read('/state/session.enc',SESSION_CONTEXT),config.customerId),grant=object(enc.read('/state/action-input.enc',COMMERCE_CONTEXT)),workflow=String(grant.workflow),input=commerceInput(workflow,grant.input);
 requireThat(mode!=='native-act'||nativeCommerce(workflow),'configuration_invalid');
 await new Promise<void>(r=>bridge.listen(18080,'127.0.0.1',r));browser=await chromium.launch({headless:false,chromiumSandbox:true,args:mode==='native-act'?['--disable-http2','--disable-quic']:[],proxy:{server:'http://127.0.0.1:18080'},timeout:25000});
 const live=mode==='native-act',sku=live&&'sku'in input?input.sku:undefined,storefront=storefrontPolicy(sku),entryPage=sku?productPage(grant.deviceUrl,sku):CART_PAGE;
 const context=await browser.newContext({storageState:session.storageState,locale:session.locale,timezoneId:session.timezone,javaScriptEnabled:live,serviceWorkers:'block',acceptDownloads:false});
 const page=await context.newPage();
 submission=await nativeSubmission(context,page,mutation(workflow,input),mode==='native-act'?grant.until:null,
  q=>commerceAllowed(q.url,q.method,q.postData,workflow,input,false)||live&&(q.method==='GET'&&q.url===entryPage&&q.resourceType==='document'||storefront.allow(q)),
  receipt=>enc.write('/data/action-response.enc',receipt,COMMERCE_RESPONSE));
 if(live)await serializeRequests(context,page,new URL(COMMERCE_API).origin);
 await page.goto(entryPage,{waitUntil:'domcontentloaded',timeout:25000});
 if(live){await bootstrapStorefront(page,storefront,entryPage);if(sku)await prepareCartControl(page);}
 const fetchOwned=async(url:string)=>{const r=await page.evaluate(async url=>{const r=await fetch(url,{method:'GET',credentials:'include',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});const text=await r.text();return{status:r.status,text};},url);requireThat(r.status===200&&r.text.length<=8*1024*1024);return parseSourceJson(r.text);};
 const readCart=async()=>cartSnapshot(await fetchOwned(COMMERCE_API+'/api/cart'));
 let cart=await readCart(),result:unknown={cart};
 if(grant.reconcile===true){
  if(cartWorkflow(workflow)){
   requireThat('sku'in input,'configuration_invalid');
   if(selectedCart(cart,input.sku,input.quantity))result={cart,outcome:'present',message:'Selected device and quantity are present. Attribution to the earlier request remains uncertain.'};
   else{
    await page.waitForTimeout(1000);const confirmationCart=await readCart();
    requireThat(nativeCommerce(workflow)&&rejectedCart(grant.receipt,grant.expectedCart as Cart,cart,confirmationCart),'incomplete_scope');
    result={cart,confirmationCart,outcome:'rejected',message:'Lenovo rejected the request with HTTP 403. Two reads verified the original empty cart. This attempt remains failed; a new attempt requires a fresh preview and confirmation.'};
   }
  }
  else{const receipt=object(grant.receipt);requireThat(receipt.status===200&&typeof receipt.text==='string');const saved=providerData(parseSourceJson(receipt.text)),id=String(saved.id);requireThat(/^\d{1,30}$/.test(id));const quote=quoteReceipt(await fetchOwned(COMMERCE_API+'/api/quote/view?id='+id),input,grant.expectedCart as Cart,id);result={quote,outcome:'verified',message:'Saved quote and exact contents verified from the retained response.'};}
 }else if(mode==='native-act'){
  const expected=grant.expectedCart as Cart;requireThat(expected&&cart.fingerprint===expected.fingerprint,'incomplete_scope');
  if(cartWorkflow(workflow))requireThat('sku'in input&&cart.lines.length===0,'incomplete_scope');
  else requireThat(cart.lines.length===1,'incomplete_scope');
  const receipt=await submission.submit('sku'in input&&input.quantity===1?()=>submitCartControl(page):()=>page.evaluate(({url,body})=>new Promise<void>(resolve=>{
   const xhr=new XMLHttpRequest();xhr.open('POST',url);xhr.withCredentials=true;xhr.timeout=35000;
   xhr.setRequestHeader('Content-Type','application/x-www-form-urlencoded; charset=UTF-8');xhr.onloadend=()=>resolve();xhr.send(body);
  }),mutation(workflow,input))),saved=providerData(parseSourceJson(receipt.text));
  if(cartWorkflow(workflow)){cart=await readCart();requireThat('sku'in input&&selectedCart(cart,input.sku,input.quantity),'incomplete_scope');result={cart,outcome:'added',message:'Selected device and quantity verified in the cart. Review the actual cart price before creating a quote.'};}
  else{const id=String(saved.id);requireThat(/^\d{1,30}$/.test(id));const quote=quoteReceipt(await fetchOwned(COMMERCE_API+'/api/quote/view?id='+id),input,expected,id);result={quote,outcome:'created',message:'Quote saved and its exact contents verified.'};}
 }
 enc.write('/data/action-result.enc',result,COMMERCE_CONTEXT);console.log(JSON.stringify({outcome:'success',submissions:submission.submissions(),transport:'chromium'}));
}catch(e){console.log(JSON.stringify({outcome:'failed',code:safeFailure(e).code,submissions:submission?.submissions()??0,transport:'chromium'}));process.exitCode=1;}
finally{await submission?.drain();clearTimeout(timer);await browser?.close().catch(()=>{});bridge.close();}
