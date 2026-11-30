import test from 'node:test';import assert from 'node:assert/strict';
import {LENOVO_CART,LENOVO_QUOTE,LENOVO_NATIVE_CART,LENOVO_NATIVE_QUOTE,productPage,commerceInput,mutation,commerceAllowed,cartSnapshot,quoteReceipt,selectedCart,rejectedCart} from '../src/adapters/lenovo-commerce-contract.ts';
import {cartInput,quoteInput,commerceCart,commerceSku} from './lenovo-commerce-fixtures.ts';
test('native product addition binds SKU and explicit quantity without options or a coupon',()=>{
 assert.equal(mutation(LENOVO_NATIVE_CART,cartInput).url,'https://openapi.lenovo.com/us/lenovopro/en/api/cart/item');
 assert.equal(mutation(LENOVO_NATIVE_CART,cartInput).body,`productSource=pdp&qty=1&productCode=${commerceSku}&coupon=&promotedOptions=`);
 assert.equal(mutation(LENOVO_NATIVE_CART,{...cartInput,quantity:3}).body,`productSource=pdp&qty=3&productCode=${commerceSku}&coupon=&promotedOptions=`);
 assert.equal(mutation(LENOVO_CART,cartInput).body,`productCode=${commerceSku}&qty=1`);
});
test('native product navigation binds the verified Lenovo Pro page to the selected SKU',()=>{
 const url='https://www.lenovo.com/us/lenovopro/en/p/laptops/invented/21test0001';assert.equal(productPage(url,commerceSku),url);
 for(const value of [null,'invalid',url+'?coupon=other',url+'#other',url.replace('www.lenovo.com','evil.invalid'),url.replace('https:','http:'),url.replace('21test0001','21wrong001'),url.replace('/p/laptops/','/checkout/'),url.replace('/p/laptops/','/p/../p/laptops/')])assert.throws(()=>productPage(value,commerceSku));
});
test('commerce accepts exact source selections and rejects arbitrary destinations or extra fields',()=>{
 assert.deepEqual(commerceInput(LENOVO_CART,cartInput),cartInput);assert.deepEqual(commerceInput(LENOVO_QUOTE,quoteInput),quoteInput);
 assert.deepEqual(commerceInput(LENOVO_NATIVE_CART,cartInput),cartInput);assert.deepEqual(commerceInput(LENOVO_NATIVE_QUOTE,quoteInput),quoteInput);
 for(const v of [{...cartInput,url:'https://evil.invalid'}, {...cartInput,quantity:0},{...cartInput,sku:'../wrong'},{...cartInput,searchActionId:'wrong'}])assert.throws(()=>commerceInput(LENOVO_CART,v));
 assert.throws(()=>commerceInput(LENOVO_QUOTE,{...quoteInput,email:'wrong@example.invalid'}));
 const m=mutation(LENOVO_CART,cartInput);assert.equal(commerceAllowed(m.url,'POST',m.body,LENOVO_CART,cartInput,true),true);
 for(const [url,body,armed] of [[m.url,m.body,false],[m.url+'?other=1',m.body,true],[m.url,m.body+'&qty=2',true],[m.url.replace('quickItem','empty'),'',true]])assert.equal(commerceAllowed(String(url),'POST',String(body),LENOVO_CART,cartInput,Boolean(armed)),false);
 assert.equal(commerceAllowed('https://openapi.lenovo.com/us/lenovopro/en/api/quote/sendQuoteEmail','GET',null,LENOVO_CART,cartInput,false),false);
 for(const path of ['/api/cart?id=1','/api/quote/view','/api/quote/view?id=1&id=2','/api/quote/view?id=wrong'])assert.equal(commerceAllowed('https://openapi.lenovo.com/us/lenovopro/en'+path,'GET',null,LENOVO_CART,cartInput,false),false);
 assert.equal(commerceAllowed('https://openapi.lenovo.com/us/lenovopro/en/api/quote/view?id=900719925474099999','GET',null,LENOVO_CART,cartInput,false),true);
});
test('cart fingerprints include exact quantities, prices, coupons and identity',()=>{
 const cart=cartSnapshot(commerceCart(true));assert.equal(selectedCart(cart,commerceSku,1),true);assert.equal(selectedCart(cart,commerceSku,2),false);
 const changed=commerceCart(true);changed.data.items[0]!.qty=2;assert.notEqual(cartSnapshot(changed).fingerprint,cart.fingerprint);
 const bad=commerceCart();bad.data.editQuote=true;assert.throws(()=>cartSnapshot(bad));
});
test('quote receipts require returned identity and exact selected cart contents and price',()=>{
 const cart=cartSnapshot(commerceCart(true)),quote={status:200,data:{id:'900719925474099999',quoteId:'Q-TEST',quoteName:quoteInput.quoteName,details:{quoteDesc:quoteInput.quoteDescription},cartNumber:cart.cartNumber,currency:'USD',totalPrice:cart.total,items:[{partNumber:commerceSku,qty:1,priceUnit:1234,totalPrice:1234}]}};
 assert.equal(quoteReceipt(quote,quoteInput,cart,'900719925474099999').quoteNumber,'Q-TEST');
 assert.throws(()=>quoteReceipt(quote,quoteInput,cart,'1'));quote.data.details.quoteDesc='Changed description';assert.throws(()=>quoteReceipt(quote,quoteInput,cart,'900719925474099999'));quote.data.details.quoteDesc=quoteInput.quoteDescription;quote.data.items[0]!.qty=2;assert.throws(()=>quoteReceipt(quote,quoteInput,cart,'900719925474099999'));
});

test('only a complete 403 plus two unchanged empty-cart snapshots resolves a rejected native cart',()=>{
 const cart=cartSnapshot(commerceCart()),receipt={status:403,bodyComplete:true,text:'Access Denied'};
 assert.equal(rejectedCart(receipt,cart,cart,cart),true);
 for(const r of [{...receipt,status:200},{...receipt,status:502},{...receipt,bodyComplete:false},{...receipt,bodyComplete:undefined},{...receipt,text:''}])assert.equal(rejectedCart(r,cart,cart,cart),false);
 for(const changed of [cartSnapshot(commerceCart(true)),{...cart,fingerprint:'changed'}]){assert.equal(rejectedCart(receipt,cart,changed,cart),false);assert.equal(rejectedCart(receipt,cart,cart,changed),false);}
 assert.throws(()=>rejectedCart(null,cart,cart,cart));
});
