import type { BrowserContext, Page } from 'playwright';
import { guardPage } from './request-guard.ts';
import type { GuardRequest } from './request-guard.ts';
import { requireThat } from './errors.ts';

export interface SubmissionReceipt {
  status: number; text: string; receivedAt: string; bodyComplete: boolean;
}

// Continue the owned request through Chromium. route.fetch() sends a separate
// APIRequestContext request and is intentionally not used here. The caller owns
// durable reservation, the fixed endpoint/body and encrypted receipt archival.
// The caller must also use HTTP/1.1 and a single API tunnel: Chromium can retry
// a reset connection below these request hooks without emitting another route.
export async function nativeSubmission(context: BrowserContext, page: Page,
  expected: { url: string; body: string }, until: unknown,
  readAllowed: (request: GuardRequest) => boolean,
  save: (receipt: SubmissionReceipt) => void) {
  let armed=false, routeCount=0, guardCount=0;
  let receipt:SubmissionReceipt|undefined, pending:Promise<void>|undefined, saveFailed=false;
  let completed:Promise<'complete'|'cors'|'failed'>|undefined;
  const fresh=()=>typeof until==='string'&&Number.isFinite(Date.parse(until))&&Date.now()<Date.parse(until);
  const owned=(q:GuardRequest)=>q.method==='POST'&&q.url===expected.url&&q.postData===expected.body;
  await context.route('**/*', async route=>{
    const request=route.request(),q={url:request.url(),method:request.method(),postData:request.postData(),resourceType:request.resourceType()};
    if(q.method!=='POST'||q.url!==expected.url)return readAllowed(q)?route.fallback():route.abort('blockedbyclient');
    if(!armed||routeCount||!fresh()||!owned(q)||request.redirectedFrom())return route.abort('blockedbyclient');
    routeCount++;
    return route.fallback();
  });
  await guardPage(context,page,(q,redirected)=>{
    if(redirected)return false;
    if(q.method!=='POST'||q.url!==expected.url)return readAllowed(q);
    if(!armed||guardCount||!fresh()||!owned(q))return false;
    guardCount++;return true;
  },[],{url:expected.url,observe:async(q,response)=>{
    requireThat(routeCount===1&&guardCount===1&&owned(q)&&!pending,'network_error');
    completed=response.completed;
    pending=(async()=>{
      let text='',bodyComplete=false;
      const timer=setTimeout(()=>void page.close().catch(()=>{}),25000);
      try {
        if(response.status<300||response.status>=400){
          const body=await response.body();bodyComplete=body.length<=8*1024*1024;
          if(bodyComplete)text=body.toString('utf8');
        }
      }catch{/* Header-only evidence cannot establish a successful submission. */}
      finally{clearTimeout(timer);}
      receipt={status:response.status,text,receivedAt:new Date().toISOString(),bodyComplete};
      save(receipt);
    })().catch(()=>{saveFailed=true;});
    await pending;
  }});
  return {
    submissions:()=>routeCount,
    drain:async()=>{await pending;},
    async submit(send?:()=>Promise<unknown>):Promise<SubmissionReceipt>{
      requireThat(!armed&&!routeCount&&!guardCount&&fresh(),'configuration_invalid');
      armed=true;
      try {
        await (send?send():page.evaluate(async({url,body})=>{
          try {
            const response=await fetch(url,{method:'POST',credentials:'include',redirect:'error',cache:'no-store',
              headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8'},body,signal:AbortSignal.timeout(35000)});
            await response.arrayBuffer();
          }catch{/* The independently retained receipt is authoritative. */}
        },expected)).catch(()=>{});
      }finally{
        armed=false;await pending;
        if(receipt?.bodyComplete){
          let timer:ReturnType<typeof setTimeout>|undefined;
          const state=await Promise.race([completed, new Promise<'failed'>(resolve=>{timer=setTimeout(()=>resolve('failed'),2000);})]);
          clearTimeout(timer);
          if(state!=='complete'&&state!=='cors'){
            receipt={...receipt,bodyComplete:false};
            try{save(receipt);}catch{saveFailed=true;}
          }
        }
      }
      requireThat(routeCount===1&&guardCount===1&&!saveFailed&&receipt,'network_error');
      requireThat(receipt.status!==403,'permission_denied');
      requireThat(receipt.status!==401,'authentication_required');
      requireThat(receipt.status===200&&receipt.bodyComplete,'source_unavailable');
      return receipt;
    }
  };
}
