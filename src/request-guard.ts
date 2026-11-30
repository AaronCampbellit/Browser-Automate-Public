import type { BrowserContext, Page } from 'playwright';

export interface GuardRequest { url: string; method: string; resourceType: string; postData: string | null }
export interface GuardResponse { status:number; body:()=>Promise<Buffer>; completed:Promise<'complete'|'cors'|'failed'> }
// Playwright routes skip HTTP redirect hops. Chromium Fetch pauses every hop
// before network access. Keep the outer route to exclude unguarded popup/worker
// targets, and attach the interceptor before navigating the approved page.
export async function guardPage(context: BrowserContext, page: Page,
  allow: (request: GuardRequest, redirected: boolean) => boolean | Promise<boolean>,
  frameOrigins: readonly string[] = [],
  response?: { url:string; observe:(request:GuardRequest,response:GuardResponse)=>Promise<void> }) {
  await context.addInitScript(() => {
    for (const name of ['Worker', 'SharedWorker']) Object.defineProperty(globalThis, name, {
      value: class { constructor() { throw new Error('Workers disabled'); } }, writable: false, configurable: false,
    });
  });
  await context.route('**/*', route => {
    try {
      const request=route.request(),frame=request.frame();
      const approved=frame.page()===page && (!frame.parentFrame() || frameOrigins.includes(new URL(request.isNavigationRequest()?request.url():frame.url()).origin));
      return approved?route.fallback():route.abort('blockedbyclient');
    }
    catch { return route.abort('blockedbyclient'); }
  });
  const cdp = await context.newCDPSession(page);
  const responses=new Map<string,(state:'complete'|'cors'|'failed')=>void>();
  if(response){
    const finish=(id:string,state:'complete'|'cors'|'failed')=>{responses.get(id)?.(state);responses.delete(id);};
    cdp.on('Network.loadingFinished',event=>finish(event.requestId,'complete'));
    cdp.on('Network.loadingFailed',event=>finish(event.requestId,event.corsErrorStatus?'cors':'failed'));
    page.on('close',()=>{for(const done of responses.values())done('failed');responses.clear();});
    await cdp.send('Network.enable');
  }
  const {frameTree}=await cdp.send('Page.getFrameTree'),mainFrame=frameTree.frame.id;
  const approvedFrames=new Set<string>();
  if(frameOrigins.length){
    // Reviewed same-site frames share this page's Fetch interceptor. A frame
    // that moves to another renderer must never run without that interceptor.
    cdp.on('Target.attachedToTarget',()=>{void page.close().catch(()=>{});});
    await cdp.send('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true,filter:[{type:'iframe'},{exclude:true}]});
  }
  cdp.on('Fetch.requestPaused', event => { void (async () => {
    const q = event.request;
    if(event.responseStatusCode!==undefined||event.responseErrorReason!==undefined){
      // Opt-in native response capture happens before CORS/redirect processing
      // can hide a response from the page or Playwright's response events.
      if(!response||event.frameId!==mainFrame||q.url!==response.url||event.responseStatusCode===undefined){
        await cdp.send('Fetch.failRequest',{requestId:event.requestId,errorReason:'BlockedByClient'});return;
      }
      await response.observe({url:q.url,method:q.method,resourceType:event.resourceType.toLowerCase(),postData:q.postData??null},{
        status:event.responseStatusCode,
        completed:new Promise(resolve=>{if(event.networkId)responses.set(event.networkId,resolve);else resolve('failed');}),
        body:async()=>{const result=await cdp.send('Fetch.getResponseBody',{requestId:event.requestId});return Buffer.from(result.body,result.base64Encoded?'base64':'utf8');}
      });
      await cdp.send('Fetch.continueRequest',{requestId:event.requestId});return;
    }
    let frameAllowed=event.frameId===mainFrame;
    if(!frameAllowed && event.resourceType==='Document'){
      frameAllowed=frameOrigins.includes(new URL(q.url).origin);
      if(frameAllowed)approvedFrames.add(event.frameId);else approvedFrames.delete(event.frameId);
    }else if(!frameAllowed)frameAllowed=approvedFrames.has(event.frameId);
    // Missing/truncated bodies cannot authorize a body-scoped request.
    const allowed = frameAllowed && await allow({ url: q.url, method: q.method, resourceType: event.resourceType.toLowerCase(), postData: q.postData ?? null }, !!event.redirectedRequestId);
    await cdp.send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' });
  })().catch(() => { void page.close().catch(() => {}); }); });
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' },
    ...(response?[{urlPattern:response.url,requestStage:'Response' as const}]:[])] });
}
