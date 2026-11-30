// Real HTTP: concurrent storefront reads, including a JSON-read preflight,
// must fit one API connection while both mutation guards remain installed.
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {nativeSubmission} from '../../src/native-submission.ts';
import {serializeRequests} from '../../src/request-queue.ts';
let sockets=0,active=0,maximum=0,reads=0,posts=0,mode;
const pageServer=createServer((req,res)=>res.end('<html></html>'));
await new Promise(r=>pageServer.listen(0,'127.0.0.1',r));
const pageOrigin='http://127.0.0.1:'+pageServer.address().port;
const api=createServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin',pageOrigin);
 res.setHeader('Access-Control-Allow-Credentials','true');
 res.setHeader('Access-Control-Allow-Methods','GET, POST');
 res.setHeader('Access-Control-Allow-Headers','content-type');
 if(req.method==='OPTIONS'){assert.equal(req.url,'/dictionary');res.writeHead(204);res.end();return;}
 maximum=Math.max(maximum,++active);
 if(req.url==='/submit'){assert.equal(req.method,'POST');posts++;}
 else if(req.url==='/dictionary'){
  assert.equal(req.method,'POST');let body='';for await(const chunk of req)body+=chunk;
  assert.deepEqual(JSON.parse(body),{dictKeys:{Store:['Invented']}});reads++;
 }else {assert.match(req.url,/^\/read\/[0-4]$/);assert.equal(req.method,'GET');reads++;}
 if(mode==='close-queued')return;
 setTimeout(()=>{active--;res.end('{"status":200}');},25);
});
api.on('connection',socket=>{if(++sockets>1)socket.destroy();});
await new Promise(r=>api.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+api.address().port;
const browser=await chromium.launch({headless:true,chromiumSandbox:true,args:['--disable-http2','--disable-quic']});
try{
 for(mode of ['parallel-reads','close-queued']){
  sockets=0;active=0;maximum=0;reads=0;posts=0;
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
  try{
   const submission=await nativeSubmission(context,page,{url:origin+'/submit',body:'invented=1'},new Date(Date.now()+20000).toISOString(),q=>
    q.method==='GET'&&(q.url===pageOrigin+'/'||q.url.startsWith(origin+'/read/'))||
    q.url===origin+'/dictionary'&&(q.method==='OPTIONS'||q.method==='POST'&&q.postData==='{"dictKeys":{"Store":["Invented"]}}'),()=>{});
   await serializeRequests(context,page,origin);await page.goto(pageOrigin);
   const run=page.evaluate(async origin=>{
    const requests=[fetch(origin+'/dictionary',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:'{"dictKeys":{"Store":["Invented"]}}'}),
     ...Array.from({length:5},(_,i)=>fetch(origin+'/read/'+i,{credentials:'include'}))];
    const denied=fetch(origin+'/submit',{method:'POST',body:'invented=1'}).then(()=>false,()=>true);
    return {values:await Promise.all(requests.map(async r=>(await r).status)),denied:await denied};
   },origin);
   if(mode==='close-queued'){
    setTimeout(()=>void page.close(),150);await assert.rejects(run);
   }else{
    const result=await run;assert.deepEqual(result.values,[200,200,200,200,200,200]);assert.equal(result.denied,true);
    assert.equal(reads,6);assert.equal(sockets,1);assert.equal(maximum,1);
    await submission.submit();assert.equal(posts,1);
   }
   assert.equal(submission.submissions(),mode==='close-queued'?0:1);
   console.log('PASS: serialized storefront '+mode);
  }finally{await context.close();api.closeAllConnections();}
 }
}finally{await browser.close();api.closeAllConnections();pageServer.closeAllConnections();await Promise.all([new Promise(r=>api.close(r)),new Promise(r=>pageServer.close(r))]);}
