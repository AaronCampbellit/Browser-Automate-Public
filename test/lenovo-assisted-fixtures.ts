import {device} from '../src/adapters/lenovo-search-contract.ts';
import {handoffResult} from '../src/adapters/lenovo-assisted-contract.ts';
export const assistedInputFixture={searchActionId:'10000000-0000-4000-8000-000000000001',sku:'21TEST0001',quantity:1,quoteName:'Invented replacement',quoteDescription:'Invented business laptop'};
export const assistedSpecs={'Memory':'32 GB','Storage':'1 TB SSD','Display':'14" Touch','Operating System':'Windows 11 Pro 64'};
export const assistedDevice=device({productCode:'21TEST0001',url:'/p/laptops/thinkpad/thinkpadt/invented/21test0001',productName:'Invented ThinkPad',finalPrice:'1234.00',currencyCode:'USD',purchaseFlag:true,classification:Object.entries(assistedSpecs).map(([a,b])=>({a,b}))});
export const assistedHandoff=()=>handoffResult(assistedInputFixture,assistedDevice);
export const assistedQuote=()=>({status:200,data:{id:'900719925474099999',quoteId:'QTEST12345',quoteName:assistedInputFixture.quoteName,details:{quoteDesc:assistedInputFixture.quoteDescription},currency:'USD',totalPrice:1234,status:5,expireTime:'2026-11-30',items:[{partNumber:'21TEST0001',qty:1,totalPrice:1234,priceUnit:1234,subItems:[] as any[],cvResult:{cvList:{...assistedSpecs}}}]}});
