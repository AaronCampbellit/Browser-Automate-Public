import test from 'node:test';import assert from 'node:assert/strict';
import {assistedInput,LENOVO_HANDOFF,LENOVO_VERIFY_QUOTE,quoteReference,quoteReadAllowed,QUOTE_VIEW,QUOTE_LIST,verifyQuote,resolveQuote} from '../src/adapters/lenovo-assisted-contract.ts';
import {assistedInputFixture,assistedHandoff,assistedQuote} from './lenovo-assisted-fixtures.ts';
test('assisted inputs bind a source and accept only exact Lenovo references',()=>{
 assert.deepEqual(assistedInput(LENOVO_HANDOFF,assistedInputFixture),assistedInputFixture);assert.equal(quoteReference('QTEST12345').number,'QTEST12345');assert.equal(quoteReference('https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=900719925474099999').id,'900719925474099999');
 for(const quoteReference of ['https://evil.invalid/?id=1','https://user:pass@account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=1','https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=1&id=2','http://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id=1','/api/quote/delete'])assert.throws(()=>assistedInput(LENOVO_VERIFY_QUOTE,{handoffActionId:assistedInputFixture.searchActionId,quoteReference}));
 assert.throws(()=>assistedInput(LENOVO_HANDOFF,{...assistedInputFixture,quantity:0}));assert.throws(()=>assistedInput(LENOVO_HANDOFF,{...assistedInputFixture,url:'https://evil.invalid'}));
});
test('quote reader denies every POST and arbitrary path or query',()=>{
 assert.equal(quoteReadAllowed(QUOTE_VIEW+'?id=123','GET'),true);
 for(const url of [QUOTE_VIEW+'?id=123',QUOTE_LIST,QUOTE_VIEW.replace('/view','/save'),QUOTE_VIEW.replace('/view','/sendQuoteEmail')])assert.equal(quoteReadAllowed(url,'POST'),false);
 assert.equal(quoteReadAllowed(QUOTE_VIEW+'?id=123&extra=1','GET'),false);assert.equal(quoteReadAllowed(QUOTE_VIEW.replace('/view','/save'),'GET'),false);
});
test('saved quote verification distinguishes identity, quantities, specs, extras and price changes',()=>{
 const h=assistedHandoff(),q=assistedQuote(),id=q.data.id;assert.equal(verifyQuote(q,h,id).verified,true);q.data.totalPrice=1300;assert.equal(verifyQuote(q,h,id).priceChanged,true);q.data.items[0]!.qty=2;assert.ok(verifyQuote(q,h,id).differences.includes('quantity_differs'));q.data.items[0]!.cvResult.cvList.Display='14" Non-Touch';assert.ok(verifyQuote(q,h,id).differences.includes('touchscreen_differs_or_unknown'));assert.throws(()=>verifyQuote(q,h,'123'));
 const extra=assistedQuote();extra.data.items[0]!.subItems.push({partNumber:'SERVICE01',qty:1,totalPrice:100});assert.ok(verifyQuote(extra,h,id).differences.includes('included_items_require_review'));
});
test('quote number lookup requires one exact match and complete bounded results',async()=>{
 const read=async(url:string)=>{assert.equal(quoteReadAllowed(url,'GET'),true);return{status:200,data:{page:1,pageSize:10,count:1,data:[{id:'900719925474099999',quoteId:'QTEST12345'}]}};};assert.equal(await resolveQuote('QTEST12345',read),'900719925474099999');await assert.rejects(resolveQuote('QOTHER12345',read));await assert.rejects(resolveQuote('QTEST12345',async()=>({status:200,data:{page:1,pageSize:10,count:11,data:[]}})));
});
