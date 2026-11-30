// Real HTTP requests inside the network-isolated container, using invented data.
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {nativeSubmission} from '../../src/native-submission.ts';
import {serializeRequests} from '../../src/request-queue.ts';

let mode,posts=0,unexpected=0,connections=0;
const server=createServer(async(req,res)=>{
 if(req.url==='/'){res.end('<html></html>');return;}
 if(req.url!=='/submit'||req.method!=='POST'){unexpected++;res.writeHead(404);res.end();return;}
 posts++;
 let body='';for await(const chunk of req)body+=chunk;
 assert.equal(body,'productCode=21TEST0001&qty=1');
 assert.match(req.headers['user-agent'],/Chrome/);
 if(mode==='network-loss'){req.socket.destroy();return;}
 if(String(mode).startsWith('redirect-')){res.writeHead(Number(mode.split('-')[1]),{location:'/submit'});res.end();return;}
 if(mode==='denied'){res.writeHead(403);res.end('Access Denied');return;}
 if(mode==='body-interruption'){res.writeHead(200);res.write('partial');setTimeout(()=>res.destroy(),30);return;}
 if(mode==='delayed-body'){res.writeHead(200);res.write('{');setTimeout(()=>res.end('"status":200}'),150);return;}
 res.writeHead(200,{'content-type':'application/json'});res.end('{"status":200}');
});
// Model the production proxy's single API tunnel for the reset test.
server.on('connection',socket=>{if(++connections>1&&mode==='network-loss')socket.destroy();});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port,browser=await chromium.launch({headless:true,chromiumSandbox:true,args:['--disable-http2','--disable-quic']});
try{
 for(mode of ['success','xhr-success','double-fetch','delayed-body','denied','redirect-301','redirect-302','redirect-303','redirect-307','redirect-308','network-loss','body-interruption','save-failure','expired-permit']){
  posts=0;unexpected=0;connections=0;let retained;
  const context=await browser.newContext({serviceWorkers:'block'});
  try{
   const page=await context.newPage(),expected={url:origin+'/submit',body:'productCode=21TEST0001&qty=1'};
   if(mode==='double-fetch')await context.addInitScript(()=>{
    const original=globalThis.fetch;
    globalThis.fetch=(...args)=>{const first=original(...args);if(String(args[0]).endsWith('/submit'))void original(...args).catch(()=>{});return first;};
   });
   const submission=await nativeSubmission(context,page,expected,new Date(Date.now()+(mode==='expired-permit'?-1000:20000)).toISOString(),
    q=>q.method==='GET'&&q.url===origin+'/',receipt=>{if(mode==='save-failure')throw Error('invented storage failure');retained=receipt;});
   await serializeRequests(context,page,origin);
   await page.goto(origin+'/');
   // Neither a page fetch nor an altered body can submit before arming.
   await page.evaluate(async url=>{for(const body of ['productCode=21TEST0001&qty=1','productCode=21TEST0001&qty=2'])await fetch(url,{method:'POST',body}).catch(()=>{});},expected.url);
   assert.equal(posts,0);
   const send=['success','double-fetch'].includes(mode)?undefined:()=>page.evaluate(({url,body})=>new Promise(resolve=>{
    const xhr=new XMLHttpRequest();xhr.open('POST',url);xhr.withCredentials=true;xhr.timeout=35000;
    xhr.setRequestHeader('Content-Type','application/x-www-form-urlencoded; charset=UTF-8');xhr.onloadend=resolve;xhr.send(body);
   }),expected);
   if(['success','xhr-success','double-fetch','delayed-body'].includes(mode)){
    const receipt=await submission.submit(send);assert.deepEqual(receipt,retained);assert.equal(receipt.bodyComplete,true);assert.equal(receipt.text,'{"status":200}');
   }else await assert.rejects(submission.submit(send));
   await submission.drain();
   assert.equal(posts,mode==='expired-permit'?0:1);assert.equal(unexpected,0);
   if(mode==='body-interruption'){assert.equal(retained.status,200);assert.equal(retained.bodyComplete,false);}
   if(mode==='denied'){assert.equal(retained.status,403);assert.equal(retained.text,'Access Denied');}
   if(mode.startsWith('redirect-')){assert.equal(retained.status,Number(mode.split('-')[1]));assert.equal(retained.bodyComplete,false);}
   // The same permit and a direct page fetch cannot replay an issued request.
   if(mode!=='expired-permit'){
    await assert.rejects(submission.submit());
    if(!page.isClosed())await page.evaluate(async({url,body})=>{await fetch(url,{method:'POST',body}).catch(()=>{});},expected);
    assert.equal(posts,1);
   }
   console.log('PASS: native Chromium submission '+mode);
  }finally{await context.close();}
 }
}finally{await browser.close();server.closeAllConnections();await new Promise(r=>server.close(r));}
