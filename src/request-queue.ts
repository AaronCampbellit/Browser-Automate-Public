import type { BrowserContext, Page, Request } from 'playwright';

// Scheduling only: the existing route/CDP guards still authorize every request.
// Serial setup reads let an HTTP/1.1 storefront use its one permitted API
// connection without losing parallel requests during page initialization.
export async function serializeRequests(context:BrowserContext,page:Page,origin:string) {
  let active:Request|undefined,closed=false;
  const waiting:{request:Request;resolve:(ready:boolean)=>void}[]=[];
  const release=(request:Request)=>{
    if(active!==request){
      const index=waiting.findIndex(item=>item.request===request);
      if(index>=0)waiting.splice(index,1)[0]!.resolve(false);
      return;
    }
    const next=waiting.shift();active=next?.request;next?.resolve(true);
  };
  const close=()=>{
    closed=true;active=undefined;
    for(const next of waiting.splice(0))next.resolve(false);
    context.off('requestfinished',release);context.off('requestfailed',release);
  };
  page.once('close',close);
  context.on('requestfinished',release);context.on('requestfailed',release);
  await context.route(url=>url.origin===origin,async route=>{
    const request=route.request();
    if(closed)return route.abort('blockedbyclient');
    // A browser-generated preflight must complete before its queued request.
    if(request.method()==='OPTIONS')return route.fallback();
    if(waiting.length>=64){close();await page.close().catch(()=>{});return;}
    if(active){
      const ready=await new Promise<boolean>(resolve=>waiting.push({request,resolve}));
      if(!ready)return route.abort('blockedbyclient').catch(()=>{});
    }else active=request;
    try{await route.fallback();}catch{release(request);}
  });
}
