import { requireThat } from '../errors.ts';
import { object } from '../model.ts';
export const LENOVO_SEARCH = 'lenovo.search_devices@1';
export const SEARCH_CONTEXT = 'browser-automate.lenovo.search.v1';
export const CATALOG_PATH = '/us/lenovopro/en/ofp/search/dlp/product/query/get/_tsc';
export const CATALOG_PAGE = 'https://www.lenovo.com/us/lenovopro/en/d/touch-screen-laptops/?visibleDatas=698%3AThinkPad%2CThinkBook';
export interface SearchInput { touchscreen: true; family: 'business'|'ThinkPad'|'ThinkBook'; minMemoryGB: number; minStorageGB: number; minScreenInches: number; maxScreenInches: number; minPrice: number; maxPrice: number; windowsPro: boolean }
export function searchInput(value: unknown): SearchInput {
 const v=object(value), defaults:SearchInput={touchscreen:true,family:'business',minMemoryGB:0,minStorageGB:0,minScreenInches:0,maxScreenInches:20,minPrice:0,maxPrice:10000,windowsPro:true};
 requireThat(Object.keys(v).every(k=>Object.hasOwn(defaults,k)),'configuration_invalid');
 const result={...defaults,...v} as SearchInput;
 requireThat(result.touchscreen===true&&['business','ThinkPad','ThinkBook'].includes(result.family)&&typeof result.windowsPro==='boolean','configuration_invalid');
 for(const k of ['minMemoryGB','minStorageGB','minScreenInches','maxScreenInches','minPrice','maxPrice'] as const)requireThat(typeof result[k]==='number'&&Number.isFinite(result[k])&&result[k]>=0&&result[k]<=10000,'configuration_invalid');
 requireThat(result.minPrice<=result.maxPrice&&result.minScreenInches<=result.maxScreenInches&&result.maxScreenInches<=20,'configuration_invalid');return result;
}
export function catalogPage(value:unknown){
 const root=object(value),d=object(root.data);
 for(const k of ['page','pageSize','pageCount','count'])requireThat(Number.isSafeInteger(d[k])&&Number(d[k])>=0);
 requireThat(Number(d.page)>=1&&Number(d.pageSize)>0&&Number(d.pageSize)<=100&&Number(d.pageCount)<=25&&Number(d.count)<=2500&&d.currencyCode==='USD');
 requireThat(Array.isArray(d.data));const products=d.data.flatMap(g=>{const row=object(g);requireThat(Array.isArray(row.products));return row.products;});
 return {page:Number(d.page),pageSize:Number(d.pageSize),pageCount:Number(d.pageCount),count:Number(d.count),products};
}
function text(v:unknown):string|null{return typeof v==='string'&&v.trim()?v.trim():null;}
function capacity(v:string|null){const m=v?.match(/^(\d+(?:\.\d+)?)\s*(GB|TB)\b/i);return m?Number(m[1])*(m[2]!.toUpperCase()==='TB'?1024:1):null;}
export function device(value:unknown){
 const p=object(value);requireThat(typeof p.productCode==='string'&&/^[a-z0-9-]{5,40}$/i.test(p.productCode));
 requireThat(typeof p.url==='string'&&/^\/p\/laptops\/[a-z0-9/-]+$/i.test(p.url));
 const specs=new Map<string,string>();requireThat(Array.isArray(p.classification));for(const raw of p.classification){const s=object(raw);if(typeof s.a==='string'&&typeof s.b==='string'){requireThat(!specs.has(s.a)||specs.get(s.a)===s.b);specs.set(s.a,s.b);}}
 const display=specs.get('Display')??null,memory=specs.get('Memory')??null,storage=specs.get('Storage')??null;
 const price=typeof p.finalPrice==='string'&&/^\d+(\.\d{1,2})?$/.test(p.finalPrice)?Number(p.finalPrice):typeof p.finalPrice==='number'&&Number.isFinite(p.finalPrice)&&p.finalPrice>=0?p.finalPrice:null;
 const family=p.url.includes('/thinkpad/')?'ThinkPad':p.url.includes('/thinkbook/')?'ThinkBook':null;
 return {sku:p.productCode,name:text(p.productName),family,url:'https://www.lenovo.com/us/lenovopro/en'+p.url,price:p.currencyCode==='USD'?price:null,currency:'USD',processor:specs.get('Processor')??null,memory,storage,display,os:specs.get('Operating System')??null,warranty:specs.get('Warranty')??null,shipping:text(p.leadTimeMessage),purchasable:typeof p.purchaseFlag==='boolean'?p.purchaseFlag:null,memoryGB:capacity(memory),storageGB:capacity(storage),screenInches:display?.match(/^(\d+(?:\.\d+)?)\s*["″]/)?Number(display.match(/^(\d+(?:\.\d+)?)/)![1]):null,touchscreen:display?/\bnon[ -]?touch\b/i.test(display)?false:/\btouch\b/i.test(display)?true:null:null};
}
export type Device=ReturnType<typeof device>;
export function matches(d:Device,q:SearchInput){return d.touchscreen===true&&d.family!==null&&(q.family==='business'||q.family===d.family)&&d.purchasable===true&&d.price!==null&&d.price>=q.minPrice&&d.price<=q.maxPrice&&(!q.minMemoryGB||d.memoryGB!==null&&d.memoryGB>=q.minMemoryGB)&&(!q.minStorageGB||d.storageGB!==null&&d.storageGB>=q.minStorageGB)&&(!q.minScreenInches||d.screenInches!==null&&d.screenInches>=q.minScreenInches)&&(d.screenInches!==null&&d.screenInches<=q.maxScreenInches)&&(!q.windowsPro||/Windows\s+11\s+Pro\b/i.test(d.os??''));}
export async function searchCatalog(input:SearchInput,read:(page:number)=>Promise<unknown>,signal:AbortSignal){
 const seen=new Set<string>(),all:Device[]=[];let total=-1,pages=0,size=0;
 for(let n=1;n<=25;n++){
  requireThat(!signal.aborted,'collection_cancelled');const p=catalogPage(await read(n));
  if(n===1){total=p.count;pages=p.pageCount;size=p.pageSize;requireThat(pages===Math.ceil(total/size),'incomplete_scope');}
  requireThat(p.page===n&&p.count===total&&p.pageCount===pages&&p.pageSize===size,'incomplete_scope');
  requireThat(p.products.length===Math.min(size,Math.max(0,total-(n-1)*size)),'incomplete_scope');
  for(const raw of p.products){const d=device(raw);requireThat(!seen.has(d.sku),'incomplete_scope');seen.add(d.sku);all.push(d);}
  if(n>=pages)break;
 }
 requireThat(all.length===total&&!signal.aborted,'incomplete_scope');
 const devices=all.filter(d=>matches(d,input)).sort((a,b)=>a.price!-b.price!||a.sku.localeCompare(b.sku));
 return {workflow:LENOVO_SEARCH,input,observedAt:new Date().toISOString(),source:CATALOG_PAGE,complete:true,coverage:{catalog:'Lenovo Pro US touchscreen ThinkPad/ThinkBook offers',pages,scanned:total,matched:devices.length},message:`Found ${devices.length} matching offers. Prices are observed USD prices before tax; verify price, availability and warranty when quoting.`,devices};
}
