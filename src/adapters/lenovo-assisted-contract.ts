import {requireThat,Failure} from '../errors.ts';
import {object} from '../model.ts';
import {device} from './lenovo-search-contract.ts';
import type {Device} from './lenovo-search-contract.ts';
import {COMMERCE_API,CART_PAGE,providerData} from './lenovo-commerce-contract.ts';
export const LENOVO_HANDOFF='lenovo.prepare_quote_handoff@1',LENOVO_VERIFY_QUOTE='lenovo.verify_saved_quote@1';
export const ASSISTED_CONTEXT='browser-automate.lenovo.assisted.v1';
export const assisted=(w:string)=>[LENOVO_HANDOFF,LENOVO_VERIFY_QUOTE].includes(w);
export interface HandoffInput {searchActionId:string;sku:string;quantity:number;quoteName:string;quoteDescription:string}
export interface VerifyInput {handoffActionId:string;quoteReference:string}
const uuid=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
export function quoteReference(value:unknown){
 requireThat(typeof value==='string'&&value.length<=300,'configuration_invalid');const v=value.trim();
 if(/^\d{1,30}$/.test(v))return{id:v,number:null};
 if(/^[A-Z][A-Z0-9-]{4,29}$/.test(v))return{id:null,number:v};
 let u:URL;try{u=new URL(v)}catch{throw new Failure('configuration_invalid')}
 requireThat(u.origin==='https://account.lenovo.com'&&!u.username&&!u.password&&!u.hash&&u.pathname==='/us/lenovopro/en/account/quote/detail.html'&&[...u.searchParams.keys()].join(',')==='id'&&/^\d{1,30}$/.test(u.searchParams.get('id')??''),'configuration_invalid');return{id:u.searchParams.get('id')!,number:null};
}
export function assistedInput(w:string,value:unknown):HandoffInput|VerifyInput{
 const v=object(value);requireThat(assisted(w),'configuration_invalid');
 if(w===LENOVO_VERIFY_QUOTE){requireThat(Object.keys(v).every(k=>['handoffActionId','quoteReference'].includes(k))&&uuid(v.handoffActionId),'configuration_invalid');const ref=quoteReference(v.quoteReference);return{handoffActionId:String(v.handoffActionId),quoteReference:ref.id??ref.number!};}
 requireThat(Object.keys(v).every(k=>['searchActionId','sku','quantity','quoteName','quoteDescription'].includes(k))&&uuid(v.searchActionId)&&typeof v.sku==='string'&&/^[A-Z0-9-]{5,40}$/.test(v.sku)&&Number.isInteger(v.quantity)&&Number(v.quantity)>=1&&Number(v.quantity)<=10,'configuration_invalid');
 requireThat(typeof v.quoteName==='string'&&v.quoteName.trim().length>0&&v.quoteName.length<=50&&typeof v.quoteDescription==='string'&&v.quoteDescription.length<=200&&!/[\x00-\x1f<>]/.test(v.quoteName+v.quoteDescription),'configuration_invalid');
 return{searchActionId:String(v.searchActionId),sku:v.sku,quantity:Number(v.quantity),quoteName:v.quoteName.trim(),quoteDescription:v.quoteDescription.trim()};
}
export function handoffResult(input:HandoffInput,d:Device){
 requireThat(d.sku===input.sku&&d.purchasable===true&&d.price!==null&&d.url.startsWith('https://www.lenovo.com/us/lenovopro/en/p/laptops/'));
 return{workflow:LENOVO_HANDOFF,complete:true,status:'awaiting_manual_save',observedAt:new Date().toISOString(),input,device:d,estimatedTotal:Math.round(d.price*input.quantity*100)/100,currency:'USD',message:'Ready for your Lenovo steps. Open the product, add the specified quantity, review the cart and save the quote yourself. Then paste its link or number here for verification.',copyText:`SKU: ${d.sku}\nQuantity: ${input.quantity}\nQuote name: ${input.quoteName}\nDescription: ${input.quoteDescription}\n${d.memory} | ${d.storage} | ${d.display} | ${d.os}\nObserved unit price: $${d.price} USD`};
}
export type Handoff=ReturnType<typeof handoffResult>;
export const QUOTE_VIEW=COMMERCE_API+'/api/quote/view',QUOTE_LIST=COMMERCE_API+'/router/v2/api/quote/page';
export function quoteReadAllowed(raw:string,method:string){
 if(method!=='GET')return false;let u:URL;try{u=new URL(raw)}catch{return false}if(u.username||u.password||u.hash)return false;
 if(raw===CART_PAGE)return true;
 if(u.origin+u.pathname===QUOTE_VIEW)return [...u.searchParams.keys()].join(',')==='id'&&/^\d{1,30}$/.test(u.searchParams.get('id')??'');
 if(u.origin+u.pathname!==QUOTE_LIST)return false;
 return [...u.searchParams.keys()].sort().join(',')==='creator,pageNum,pageSize,quoteId,quoteStatusType,sortType'&&u.searchParams.get('pageNum')==='1'&&u.searchParams.get('pageSize')==='10'&&u.searchParams.get('sortType')==='1'&&u.searchParams.get('creator')===''&&u.searchParams.get('quoteStatusType')==='0'&&/^[A-Z][A-Z0-9-]{4,29}$/.test(u.searchParams.get('quoteId')??'');
}
export async function resolveQuote(ref:string,read:(url:string)=>Promise<unknown>){const q=quoteReference(ref);if(q.id)return q.id;
 const u=new URL(QUOTE_LIST);u.search=new URLSearchParams({pageNum:'1',pageSize:'10',sortType:'1',creator:'',quoteStatusType:'0',quoteId:q.number!}).toString();
 const d=providerData(await read(u.href));requireThat(d.page===1&&d.pageSize===10&&Number.isSafeInteger(d.count)&&Number(d.count)<=10&&Array.isArray(d.data)&&d.data.length===d.count,'incomplete_scope');const rows=d.data.map(object).filter(x=>x.quoteId===q.number);requireThat(rows.length===1&&/^\d{1,30}$/.test(String(rows[0]!.id)),'incomplete_scope');return String(rows[0]!.id);
}
const money=(v:unknown)=>{requireThat((typeof v==='number'||typeof v==='string')&&/^\d+(\.\d{1,2})?$/.test(String(v))&&Number.isFinite(Number(v)));return Number(v);};
function quotedLine(v:unknown,depth=0):{sku:string;quantity:number;total:number;included:ReturnType<typeof quotedLine>[]} {const x=object(v);requireThat(depth<5&&typeof x.partNumber==='string'&&/^[A-Z0-9-]{5,40}$/.test(x.partNumber)&&Number.isSafeInteger(x.qty)&&Number(x.qty)>0&&Number(x.qty)<=1000&&Array.isArray(x.subItems??[])&&(x.subItems as unknown[]??[]).length<=100);return{sku:x.partNumber,quantity:Number(x.qty),total:money(x.totalPrice),included:(x.subItems as unknown[]??[]).map(y=>quotedLine(y,depth+1))};}
export function verifyQuote(value:unknown,h:Handoff,id:string){
 const d=providerData(value);requireThat(String(d.id)===id&&typeof d.quoteId==='string'&&d.currency==='USD'&&typeof d.quoteName==='string'&&Array.isArray(d.items)&&d.items.length<=100);
 const lines=d.items.map(x=>quotedLine(x)),differences:string[]=[];const selected=d.items.map(object).filter(x=>x.partNumber===h.input.sku);
 if(lines.length!==1||selected.length!==1)differences.push('quote_items_differ');
 if(selected.length===1){const x=selected[0]!;if(x.qty!==h.input.quantity)differences.push('quantity_differs');
  const cv=object(x.cvResult??{}),specs=object(cv.cvList??{});const actual=device({productCode:x.partNumber,url:h.device.url.replace('https://www.lenovo.com/us/lenovopro/en',''),classification:Object.entries(specs).map(([a,b])=>({a,b})),currencyCode:'USD',finalPrice:x.priceUnit,purchaseFlag:true});
  for(const k of ['memoryGB','storageGB','screenInches','touchscreen'] as const)if(actual[k]===null||actual[k]!==h.device[k])differences.push(k+'_differs_or_unknown');
  if(actual.os!==h.device.os)differences.push('operating_system_differs_or_unknown');
  if(x.productInvalid||x.priceInvalid||x.oos||x.notEnough)differences.push('provider_item_unavailable');
 }
 if(lines.some(x=>x.included.length))differences.push('included_items_require_review');
 if(String(object(d.details??{}).quoteDesc??'')!==h.input.quoteDescription)differences.push('quote_description_differs');
 if(d.quoteName!==h.input.quoteName)differences.push('quote_name_differs');
 const total=money(d.totalPrice),priceChanged=total!==h.estimatedTotal;
 return{workflow:LENOVO_VERIFY_QUOTE,complete:true,verified:differences.length===0,differences,priceChanged,observedAt:new Date().toISOString(),message:differences.length?'Quote retrieved; review the reported differences.':'Saved quote matches the selected SKU, quantity, configuration and name. Review its current price and expiry before ordering.',quote:{id,number:d.quoteId,name:d.quoteName,url:'https://account.lenovo.com/us/lenovopro/en/account/quote/detail.html?id='+id,currency:'USD',total,expectedTotal:h.estimatedTotal,lines,status:typeof d.status==='number'?d.status:null,statusLabel:({0:'Approved',1:'Expired',2:'Converted to order',3:'Rejected',4:'Pending',5:'Saved'} as Record<string,string>)[String(d.status)]??'Unknown',expiresAt:typeof d.expireTime==='string'?d.expireTime:null}};
}
