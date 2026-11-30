import { Failure,requireThat } from '../errors.ts';
import { object } from '../model.ts';
import { actionHash } from './bluebeam-action-contract.ts';
export const LENOVO_CART='lenovo.add_device_to_cart@1',LENOVO_QUOTE='lenovo.create_quote@1';
export const LENOVO_NATIVE_CART='lenovo.add_device_to_cart@2',LENOVO_NATIVE_QUOTE='lenovo.create_quote@2';
export const nativeCommerce=(workflow:string)=>[LENOVO_NATIVE_CART,LENOVO_NATIVE_QUOTE].includes(workflow);
export const cartWorkflow=(workflow:string)=>[LENOVO_CART,LENOVO_NATIVE_CART].includes(workflow);
export const COMMERCE_CONTEXT='browser-automate.lenovo.commerce.v1',COMMERCE_RESPONSE='browser-automate.lenovo.commerce.response.v1';
export const COMMERCE_API='https://openapi.lenovo.com/us/lenovopro/en';
export const CART_PAGE='https://www.lenovo.com/us/lenovopro/en/cart';
export function productPage(value:unknown,sku:string){
 requireThat(typeof value==='string','configuration_invalid');
 let u:URL;try{u=new URL(value);}catch{throw new Failure('configuration_invalid');}
 requireThat(u.origin==='https://www.lenovo.com'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.href===value&&
  /^\/us\/lenovopro\/en\/p\/[a-z0-9/_-]+$/i.test(u.pathname)&&u.pathname.toLowerCase().endsWith('/'+sku.toLowerCase()),'configuration_invalid');
 return value;
}
export type CommerceInput={searchActionId:string;sku:string;quantity:number}|{cartActionId:string;quoteName:string;quoteDescription:string};
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export const commerce=(workflow:string)=>[LENOVO_CART,LENOVO_QUOTE].includes(workflow)||nativeCommerce(workflow);
export function commerceInput(workflow:string,value:unknown):CommerceInput{
 const v=object(value);requireThat(commerce(workflow),'configuration_invalid');
 if(cartWorkflow(workflow)){requireThat(Object.keys(v).every(k=>['searchActionId','sku','quantity'].includes(k))&&uuid(v.searchActionId)&&typeof v.sku==='string'&&/^[A-Z0-9-]{5,40}$/.test(v.sku)&&Number.isSafeInteger(v.quantity)&&Number(v.quantity)>=1&&Number(v.quantity)<=10,'configuration_invalid');return{searchActionId:String(v.searchActionId),sku:String(v.sku),quantity:Number(v.quantity)};}
 requireThat(Object.keys(v).every(k=>['cartActionId','quoteName','quoteDescription'].includes(k))&&uuid(v.cartActionId),'configuration_invalid');
 requireThat(typeof v.quoteName==='string'&&v.quoteName.trim().length>0&&v.quoteName.length<=50&&typeof v.quoteDescription==='string'&&v.quoteDescription.length<=200&&!/[\x00-\x1f<>]/.test(v.quoteName+v.quoteDescription),'configuration_invalid');
 return{cartActionId:String(v.cartActionId),quoteName:v.quoteName.trim(),quoteDescription:v.quoteDescription.trim()};
}
function money(v:unknown){requireThat((typeof v==='number'||typeof v==='string')&&/^\d+(\.\d{1,2})?$/.test(String(v))&&Number.isFinite(Number(v)));return Number(v);}
export function providerData(v:unknown){const r=object(v);requireThat(r.status===200,'source_schema_invalid');return object(r.data);}
function line(v:unknown,quote=false):CartLine{const x=object(v),sku=x[quote?'partNumber':'productCode'];requireThat(typeof sku==='string'&&/^[A-Z0-9-]{5,40}$/.test(sku)&&Number.isSafeInteger(x.qty)&&Number(x.qty)>0&&Number(x.qty)<=1000);requireThat(!x.productInvalid&&!x.priceInvalid&&!x.oos&&!x.notEnough,'source_schema_invalid');const subs=x.subItems??[];requireThat(Array.isArray(subs));return{sku,quantity:Number(x.qty),unitPrice:money(x.priceUnit),total:money(x.totalPrice),subItems:subs.map(s=>line(s,quote))};}
export type CartLine={sku:string;quantity:number;unitPrice:number;total:number;subItems:CartLine[]};
export function cartSnapshot(value:unknown){const d=providerData(value);requireThat(d.currency==='USD'&&Array.isArray(d.items)&&d.items.length<=100&&d.itemsLineCount===d.items.length);requireThat(d.editQuote===false&&d.editSaveCart===false&&d.editPriceLock===false,'source_schema_invalid');
 for(const k of ['unavailableProducts','invalidDcgProducts','invalidCTOProducts','notFoundProducts','lineLimitProducts','inventoryOOSProducts','priceInvalidProducts','invildProducts'])requireThat(Array.isArray(d[k])&&d[k].length===0);
 const lines=d.items.map(x=>line(x)),total=money(d.totalAmount);return{cartNumber:d.cartNumber==null?null:String(d.cartNumber),currency:'USD',lines,total,fingerprint:actionHash([d.cartNumber??null,lines,total,d.appliedCoupons??[]])};
}
export type Cart=ReturnType<typeof cartSnapshot>;
export function rejectedCart(receipt:unknown,expected:Cart,first:Cart,second:Cart){
 const r=object(receipt);
 return r.status===403&&r.bodyComplete===true&&typeof r.text==='string'&&r.text.length>0&&
  expected?.lines.length===0&&first?.lines.length===0&&second?.lines.length===0&&
  expected.fingerprint===first.fingerprint&&first.fingerprint===second.fingerprint;
}
export function selectedCart(cart:Cart,sku:string,quantity:number){return cart.lines.length===1&&cart.lines[0]!.sku===sku&&cart.lines[0]!.quantity===quantity;}
export function mutation(workflow:string,input:CommerceInput){
 if(cartWorkflow(workflow)&&'sku'in input)return nativeCommerce(workflow)?
  {url:COMMERCE_API+'/api/cart/item',body:new URLSearchParams({productSource:'pdp',qty:String(input.quantity),productCode:input.sku,coupon:'',promotedOptions:''}).toString()}:
  {url:COMMERCE_API+'/api/cart/quickItem',body:new URLSearchParams({productCode:input.sku,qty:String(input.quantity)}).toString()};
 requireThat([LENOVO_QUOTE,LENOVO_NATIVE_QUOTE].includes(workflow)&&'quoteName'in input,'configuration_invalid');return{url:COMMERCE_API+'/api/quote/save',body:new URLSearchParams({repId:'',email:'',approvedEmail:'',quoteName:input.quoteName,quoteDesc:input.quoteDescription,enableQuoteFollowUp:'false'}).toString()};
}
export function quoteReceipt(value:unknown,input:CommerceInput,cart:Cart,expectedId:string){const d=providerData(value);requireThat('quoteName'in input&&String(d.id)===expectedId&&typeof d.quoteId==='string'&&d.quoteName===input.quoteName&&d.currency==='USD'&&String(d.cartNumber)===cart.cartNumber&&Array.isArray(d.items));requireThat(String(object(d.details??{}).quoteDesc??'')===input.quoteDescription,'incomplete_scope');const lines=d.items.map(x=>line(x,true));requireThat(actionHash(lines)===actionHash(cart.lines)&&money(d.totalPrice)===cart.total,'incomplete_scope');return{id:expectedId,quoteNumber:d.quoteId,name:d.quoteName,url:'https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id='+encodeURIComponent(expectedId),lines,total:cart.total,currency:'USD'};}
export function commerceAllowed(url:string,method:string,body:string|null,workflow:string,input:CommerceInput,armed:boolean){
 let u:URL;try{u=new URL(url)}catch{return false}if(u.username||u.password||u.hash||u.port&&u.port!=='443')return false;
 if(method==='GET')return url===CART_PAGE||url===COMMERCE_API+'/api/cart'||u.origin+u.pathname===COMMERCE_API+'/api/quote/view'&&[...u.searchParams.keys()].join(',')==='id'&&/^\d{1,30}$/.test(u.searchParams.get('id')??'');
 const expected=mutation(workflow,input);return armed&&method==='POST'&&url===expected.url&&body===expected.body;
}
