import {test} from 'node:test';
import assert from 'node:assert/strict';
import {searchInput,device,matches,searchCatalog,CATALOG_PATH,CATALOG_PAGE} from '../src/adapters/lenovo-search-contract.ts';
import {allowedRequest,allowedCatalogRequest} from '../src/browser.ts';
const product=(sku='TEST0001',display='14" WUXGA, IPS, Touch')=>({productCode:sku,productName:'Invented ThinkPad',url:'/p/laptops/thinkpad/thinkpadt/invented/'+sku.toLowerCase(),finalPrice:'1800.00',currencyCode:'USD',purchaseFlag:true,classification:[{a:'Display',b:display},{a:'Memory',b:'32 GB LPDDR5X'},{a:'Storage',b:'1 TB SSD'},{a:'Operating System',b:'Windows 11 Pro 64'}]});
const page=(n:number,products:unknown[],count=2)=>({data:{page:n,pageSize:1,pageCount:Math.ceil(count),count,currencyCode:'USD',data:[{products}]}});
test('Lenovo search validates fixed typed inputs and detects non-touch/unknown specs',()=>{
 const q=searchInput({minMemoryGB:32,minStorageGB:1024,maxPrice:2000});assert.ok(matches(device(product()),q));
 assert.equal(matches(device(product('TEST0002','14" Non-Touch')),q),false);
 const p=product();p.classification=p.classification.filter(x=>x.a!=='Memory');assert.equal(matches(device(p),q),false);
 for(const input of [{url:'https://evil.invalid'},{touchscreen:false},{maxPrice:-1},{minPrice:200,maxPrice:100},{windowsPro:'true'},{family:'Yoga'},{minMemoryGB:NaN}])assert.throws(()=>searchInput(input));
 assert.throws(()=>device({...product(),url:'//evil.invalid'}));
});
test('Lenovo search reads all pages and preserves exact SKU specs and unknown warranty',async()=>{
 const calls:number[]=[];const result=await searchCatalog(searchInput({}),async n=>{calls.push(n);return page(n,[product('TEST000'+n)]);},new AbortController().signal);
 assert.deepEqual(calls,[1,2]);assert.equal(result.coverage.scanned,2);assert.equal(result.devices[0]!.warranty,null);assert.equal(result.devices[0]!.storageGB,1024);
});
test('Lenovo search rejects repeated pages, duplicate SKUs, changed totals and truncation',async()=>{
 for(const read of [async()=>page(1,[product()]),async(n:number)=>page(n,[product()]),async(n:number)=>page(n,[product('TEST000'+n)],n===1?2:3),async(n:number)=>page(n,[])])await assert.rejects(searchCatalog(searchInput({}),read,new AbortController().signal));
 const abort=new AbortController();abort.abort();await assert.rejects(searchCatalog(searchInput({}),async()=>page(1,[]),abort.signal),/collection_cancelled/);
});
test('Lenovo catalog policy is explicit and cannot reach checkout, renewal or foreign redirects',()=>{
 const api='https://openapi.lenovo.com'+CATALOG_PATH;
 assert.equal(allowedRequest(api,'GET'),false);assert.equal(allowedCatalogRequest(api,'GET'),true);assert.equal(allowedCatalogRequest(CATALOG_PAGE,'GET','document'),true);
 for(const [url,method] of [[api,'POST'],['https://openapi.lenovo.com/us/lenovopro/en/v1/refreshToken','POST'],['https://www.lenovo.com/us/lenovopro/en/addtocart','GET'],['https://evil.invalid'+CATALOG_PATH,'GET'],['https://www.lenovo.com:8443'+new URL(CATALOG_PAGE).pathname,'GET']])assert.equal(allowedCatalogRequest(url!,method!),false);
});
