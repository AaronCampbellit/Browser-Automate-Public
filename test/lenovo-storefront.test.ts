import test from 'node:test';import assert from 'node:assert/strict';
import {securityScript,storefrontPolicy} from '../src/adapters/lenovo-storefront.ts';
const url='https://www.lenovo.com/invented-path/browser-check/fixed/script';
const sensor={url,method:'POST',resourceType:'xhr',postData:JSON.stringify({sensor_data:'invented'})};
test('storefront browser checks require one document-declared target and bounded owned body',()=>{
 const policy=storefrontPolicy();assert.equal(policy.allow(sensor),false);assert.equal(policy.bind([url,url,'https://example.invalid/script']),url);
 for(const change of [{url:url+'?other=1'},{url:url+'/other'},{method:'PUT'},{resourceType:'document'},{postData:'sensor_data=invented'},{postData:'{"sensor_data":"invented","qty":1}'},{postData:'{"sensor_data":{}}'},{postData:JSON.stringify({sensor_data:'x'.repeat(32769)})}])assert.equal(policy.allow({...sensor,...change}),false);
 for(let i=0;i<16;i++)assert.equal(policy.allow(sensor),true);assert.equal(policy.allow(sensor),false);
 assert.throws(()=>policy.bind([url]));assert.throws(()=>storefrontPolicy().bind([]));assert.throws(()=>storefrontPolicy().bind([url,url+'/other']));
});
test('storefront assets cannot expand account, renewal, cart or quote access',()=>{
 const policy=storefrontPolicy();policy.bind([url]);
 assert.equal(policy.allow({...sensor,method:'GET',resourceType:'script',postData:null}),true);
 for(const target of ['https://account.lenovo.com/us/lenovopro/en/account/order/list.html','https://openapi.lenovo.com/us/lenovopro/en/api/cart/quickItem','https://openapi.lenovo.com/us/lenovopro/en/v1/refreshToken','https://www.lenovo.com/us/lenovopro/en/checkout'])assert.equal(policy.allow({...sensor,url:target}),false);
 const asset={url:'https://ap-ss.static.pub/invented.js',method:'GET',resourceType:'script',postData:null};assert.equal(policy.allow(asset),true);
 assert.equal(policy.allow({...asset,resourceType:'document'}),false);assert.equal(policy.allow({...asset,method:'POST'}),false);assert.equal(policy.allow({...asset,url:'https://wrong.static.pub/invented.js'}),false);
 for(const target of [url+'?x=1',url+'#x',url.replace('www.','account.'),url.replace('https:','http:'),'https://www.lenovo.com/us/lenovopro/en/checkout'])assert.equal(securityScript(target),false);
});
test('storefront permits its HTML fragments and bounded dictionary reads without granting other POSTs',()=>{
 const policy=storefrontPolicy(),base='https://openapi.lenovo.com/us/lenovopro/en';
 const read={url:base+'/dict/getdictinfobykey',method:'POST',resourceType:'xhr',postData:'{"dictKeys":{"Store":["Invented"]}}'};
 assert.equal(policy.allow(read),true);assert.equal(policy.allow({...read,method:'OPTIONS',postData:null}),true);
 for(const body of ['{}','[]','{"dictKeys":[]}','{"dictKeys":{"Store":[2]}}','{"dictKeys":{},"qty":1}',JSON.stringify({dictKeys:{Store:['x'.repeat(301)]}})])assert.equal(policy.allow({...read,postData:body}),false);
 for(const path of ['/api/cart/quickItem','/api/quote/save','/auth/assign_cookie','/v1/refreshToken'])for(const method of ['GET','POST'])assert.equal(policy.allow({...read,url:base+path,method}),false);
 assert.equal(policy.allow({...read,url:base+'/v1/profile',method:'GET',postData:null}),true);
 assert.equal(policy.allow({...read,url:base+'/v1/profile'}),false);
 const fragment={...read,url:'https://ap-ss.static.pub/s/SystemFragment/cart/cartJs/pc.html',method:'GET',postData:null};
 assert.equal(policy.allow(fragment),true);assert.equal(policy.allow({...fragment,resourceType:'document'}),false);
 assert.equal(policy.allow({...fragment,url:'https://ap-ss.static.pub/arbitrary.html'}),false);
});
test('product inventory reads are bound to the selected SKU and cannot expand cart or quote writes',()=>{
 const policy=storefrontPolicy('21TEST0001'),url='https://openapi.lenovo.com/us/lenovopro/en/inventory/front/query';
 const value={inventoryMsgTranslateFlag:true,viewFlag:false,requestSource:82,needLeadtimeFlag:false,checkBestBuyMapping:false,productParams:[{productCode:'21TEST0001',quantity:1}]};
 const q={url,method:'POST',resourceType:'xhr',postData:JSON.stringify(value)};
 assert.equal(policy.allow(q),true);assert.equal(storefrontPolicy().allow(q),false);
 for(const changed of [{...value,requestSource:86},{...value,viewFlag:true},{...value,unexpected:true},{...value,productParams:[{productCode:'21WRONG01',quantity:1}]},{...value,productParams:[{productCode:'21TEST0001',quantity:2}]},{...value,productParams:[]}])assert.equal(policy.allow({...q,postData:JSON.stringify(changed)}),false);
 for(const path of ['/api/cart/item','/api/cart/quickItem','/api/quote/save','/api/v1/search/assign_cookie'])assert.equal(policy.allow({...q,url:url.replace('/inventory/front/query',path)}),false);
 assert.equal(policy.allow({...q,method:'GET'}),false);
 assert.equal(policy.allow({...q,url:url.replace('/inventory/front/query','/detail/price/batch/get'),method:'GET',postData:null}),true);
});
