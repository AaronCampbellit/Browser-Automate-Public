import type { Page, Request } from 'playwright';
import type { GuardRequest } from '../request-guard.ts';
import { requireThat } from '../errors.ts';
import { CART_PAGE, COMMERCE_API } from './lenovo-commerce-contract.ts';

const assets=new Set(['ap-ss.static.pub','ap-img.static.pub','p1-ofp.static.pub','p2-ofp.static.pub','p3-ofp.static.pub','p4-ofp.static.pub']);
const reads=new Set(['familyhub/v1/status','smbHome/v1/smbHeader','v1/profile','getGroupInfo',
  'dict/pquery','ofp/search/suggest/selector','api/sscmssite/utility/getUtilityListById',
  'v1/home/getMastheadloyalty','lenovoUniverse/getLUStatus','smb/community/checkAgreeToCommunity',
  'select/selectList'].map(path=>COMMERCE_API+'/'+path));
const dictionary=COMMERCE_API+'/dict/getdictinfobykey';
const productReads=new Set(['product/flag','product/modelOrderInfo/get','detail/price/batch/get',
  'get/cart/recommend/price','online/product/getTechSpecs','online/product/getPorts',
  'online/product/getHaloSubseriesFeature','online/product/getPmiService','online/product/getCompareSimilarProduct',
  'online/product/getVenderIcons','api/sscmssite/fragment/getFragmentContentBatch',
  'ofp/search/dlp/cache/maxSave/get/_tsc'].map(path=>COMMERCE_API+'/'+path));
function inventoryRead(body:string|null,sku:string){
  if(!body||Buffer.byteLength(body)>16384)return false;
  try{
    const v=JSON.parse(body);
    return v&&Object.keys(v).every(k=>['zipCode','inventoryMsgTranslateFlag','viewFlag','requestSource','needLeadtimeFlag','checkBestBuyMapping','productParams'].includes(k))&&
      (v.zipCode===undefined||typeof v.zipCode==='string'&&v.zipCode.length<=32)&&v.inventoryMsgTranslateFlag===true&&v.viewFlag===false&&
      v.requestSource===82&&v.needLeadtimeFlag===false&&v.checkBestBuyMapping===false&&Array.isArray(v.productParams)&&v.productParams.length===1&&
      v.productParams[0]?.productCode===sku&&v.productParams[0]?.quantity===1;
  }catch{return false;}
}
function dictionaryRead(body:string|null){
  if(!body||Buffer.byteLength(body)>65536)return false;
  try{
    const value=JSON.parse(body);
    return value&&Object.keys(value).length===1&&value.dictKeys&&typeof value.dictKeys==='object'&&!Array.isArray(value.dictKeys)&&
      Object.entries(value.dictKeys).every(([name,keys])=>name.length>0&&name.length<=160&&Array.isArray(keys)&&keys.length<=1000&&
        keys.every(key=>typeof key==='string'&&key.length>0&&key.length<=300));
  }catch{return false;}
}
// Only a script declared by the authenticated cart document can become a
// browser-check target. The rotating path is not a general same-origin grant.
export function securityScript(url:string) {
  try {
    const u=new URL(url),parts=u.pathname.slice(1).split('/');
    return u.origin==='https://www.lenovo.com'&&!u.username&&!u.password&&!u.search&&!u.hash&&
      parts.length>=4&&parts.length<=12&&parts[0]!.length>=6&&parts[1]!.length>=6&&
      parts.every(p=>/^[A-Za-z0-9_-]{1,160}$/.test(p));
  }catch{return false;}
}
export function storefrontPolicy(productSku?:string) {
  requireThat(productSku===undefined||/^[A-Z0-9-]{5,40}$/.test(productSku),'configuration_invalid');
  let target:string|undefined,checks=0;
  return {
    bind(urls:string[]){
      const candidates=[...new Set(urls.filter(securityScript))];
      requireThat(!target&&candidates.length===1,'source_schema_invalid');target=candidates[0]!;return target;
    },
    allow(q:GuardRequest){
      let u:URL;try{u=new URL(q.url);}catch{return false;}
      if(u.protocol!=='https:'||u.username||u.password||u.hash||u.port&&u.port!=='443')return false;
      if(q.method==='GET'&&assets.has(u.hostname))return ['script','stylesheet','image','font'].includes(q.resourceType)||
        ['xhr','fetch'].includes(q.resourceType)&&u.pathname.startsWith('/s/SystemFragment/')&&u.pathname.endsWith('.html');
      if(q.method==='GET'&&reads.has(u.origin+u.pathname))return true;
      if(productSku&&q.method==='GET'&&productReads.has(u.origin+u.pathname))return true;
      if(productSku&&q.url===COMMERCE_API+'/inventory/front/query')return q.method==='POST'&&['xhr','fetch'].includes(q.resourceType)&&inventoryRead(q.postData,productSku);
      if(q.url===dictionary)return q.method==='OPTIONS'||q.method==='POST'&&['xhr','fetch'].includes(q.resourceType)&&dictionaryRead(q.postData);
      if(q.url!==target)return false;
      if(q.method==='GET')return q.resourceType==='script';
      if(q.method!=='POST'||!['xhr','fetch'].includes(q.resourceType)||!q.postData||Buffer.byteLength(q.postData)>32768)return false;
      try {
        const body=JSON.parse(q.postData);
        // Both browser interceptors check each request. At most eight normal
        // page-generated checks can pass; no data is synthesized or modified.
        return body&&Object.keys(body).length===1&&typeof body.sensor_data==='string'&&body.sensor_data.length>0&&++checks<=16;
      }catch{return false;}
    },
  };
}
export async function bootstrapStorefront(page:Page,policy:ReturnType<typeof storefrontPolicy>,entryPage=CART_PAGE) {
  requireThat(page.url()===entryPage,'source_schema_invalid');
  const target=policy.bind(await page.evaluate(()=>[...document.scripts].map(s=>s.src).filter(Boolean)));
  const response=page.waitForResponse(r=>r.url()===target&&r.request().method()==='POST',{timeout:10000});
  // The initial request was blocked until its declaration could be inspected.
  // Load that same normal Lenovo script, with its own browser-generated data.
  const loaded=page.evaluate(src=>new Promise<boolean>(resolve=>{
    const script=document.createElement('script');script.src=src;script.onload=()=>resolve(true);script.onerror=()=>resolve(false);document.head.append(script);
  }),target);
  const [ok,checked]=await Promise.all([loaded,response]);
  requireThat(ok&&checked.status()>=200&&checked.status()<300,'permission_denied');
  await page.waitForTimeout(1000);
}

export async function prepareCartControl(page:Page){
  const button=page.getByRole('button',{name:'Add To Cart',exact:true});
  await button.waitFor({state:'visible',timeout:8000});
  requireThat(await button.count()===1&&await button.isEnabled(),'source_schema_invalid');
}

// The product page's native request adds one unit. Its exact body is checked by
// both submission guards; changing page behavior cannot expand that permit.
export async function submitCartControl(page:Page){
  let done!:()=>void;
  let target:Request|undefined;
  const finished=new Promise<void>(resolve=>{done=resolve;});
  const begin=(request:Request)=>{if(!target&&request.method()==='POST'&&request.url()===COMMERCE_API+'/api/cart/item')target=request;};
  const end=(request:Request)=>{if(request===target)done();};
  page.on('request',begin);page.on('requestfinished',end);page.on('requestfailed',end);page.once('close',done);
  const timer=setTimeout(()=>void page.close().catch(()=>{}),35000);
  try{await page.getByRole('button',{name:'Add To Cart',exact:true}).click({timeout:5000});await finished;}
  finally{clearTimeout(timer);page.off('request',begin);page.off('requestfinished',end);page.off('requestfailed',end);page.off('close',done);}
}
