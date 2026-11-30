// Invented provider only; exercises the production action entry point.
import{chromium,request}from'playwright';
import{createServer}from'node:http';
import assert from'node:assert/strict';
import{existsSync}from'node:fs';
import{EncryptedFiles}from'../../src/crypto.ts';
import{AD_ORIGIN,AD_API,AD_RESULT}from'../../src/adapters/autodesk-contract.ts';
import{AD_ACTION_CONTEXT,AD_ACTION_RESPONSE,adCreateRequest}from'../../src/adapters/autodesk-action-contract.ts';
import{adFixtureConfig,adFixtureUserId}from'../autodesk-fixtures.ts';
import{adActionFixtureRead}from'../autodesk-action-fixtures.ts';
const mode=process.env.RBA_FIXTURE_MODE,input={email:'example-action@example.invalid',firstName:'Example',lastName:'Person',role:'user',license:null},responses=new Map();
const enc=new EncryptedFiles('/credentials/key.pem'),grant=enc.read('/state/action-input.enc',AD_ACTION_CONTEXT);
let created=mode==='existing',submissions=0;
const server=createServer((req,res)=>{const v=responses.get(req.url);assert.ok(v);res.writeHead(v.status,{'content-type':'application/json','access-control-allow-origin':AD_ORIGIN,'access-control-allow-credentials':'true'});res.end(v.body);});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const transport=await request.newContext(),local='http://127.0.0.1:'+server.address().port,launch=chromium.launch.bind(chromium);
chromium.launch=async options=>{const browser=await launch(options),newContext=browser.newContext.bind(browser);browser.newContext=async options=>{
 assert.equal(options.javaScriptEnabled,false);assert.equal(options.serviceWorkers,'block');
 const context=await newContext(options),original=context.route.bind(context);
 await original('**/*',route=>{const q=route.request(),url=q.url();
  if(url===AD_ORIGIN+'/uma/user-list/users')return route.fulfill({contentType:'text/html',body:'<html><script>fetch("/remove-user",{method:"POST"})</script></html>'});
  if(q.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':AD_ORIGIN,'access-control-allow-methods':'POST,GET','access-control-allow-headers':'authorization,content-type,cache-control','access-control-allow-credentials':'true'}});
  assert.equal(q.method(),'GET');const data=adActionFixtureRead(url,mode==='defaults-blocked',mode==='external'||mode==='policy-changed');
  if(new URL(url).pathname.endsWith('/users')&&created){data.pagination.totalResults=102;if(data.pagination.offset!==0)data.users.push({oxygenId:'invented-added-user',firstName:input.firstName,lastName:input.lastName,email:input.email,role:mode==='wrong-role'?'secondaryadmin':'user',guest:mode==='external',synced:false,assignments:mode==='wrong-assignment'?[{pool:{type:'EP',key:'EXAMPLE-LICENSE'}}]:[],groupAssignments:[]});}
  return route.fulfill({json:data,headers:{'access-control-allow-origin':AD_ORIGIN,'access-control-allow-credentials':'true'}});
 });
 context.route=async(pattern,handler)=>original(pattern,async route=>{route.fetch=async options=>{
  assert.equal(options.maxRedirects,0);const q=route.request();assert.equal(q.url(),AD_API+`/api/v1/apigee/teams/${adFixtureConfig.teamId}/users`);
  assert.deepEqual(q.postDataJSON(),adCreateRequest(adFixtureConfig,input,adFixtureUserId,grant.safety));assert.equal(++submissions,1);created=true;
  if(mode==='network-after-submit')throw Error('invented transport loss');
  responses.set('/response',{status:mode==='duplicate-race'?409:200,body:JSON.stringify(mode==='duplicate-race'?{detail:'User: '+input.email+' already exists'}:{userId:'invented-added-user'})});
  return transport.get(local+'/response',{maxRedirects:0});
 };return handler(route);});return context;
};return browser;};
process.argv[2]=mode==='preflight'?'action-preflight':'act';await import('../../src/adapters/autodesk-action-cli.ts');
const failed=['wrong-role','wrong-assignment','network-after-submit','expired-grant','defaults-blocked','policy-changed'].includes(mode);
if(failed){assert.equal(process.exitCode,1);assert.equal(existsSync('/data/inventory.enc'),false);assert.equal(submissions,['wrong-role','wrong-assignment','network-after-submit'].includes(mode)?1:0);process.exitCode=0;}
else{
 assert.equal(process.exitCode,undefined);assert.equal(enc.read('/data/inventory.enc',AD_RESULT).users.length,mode==='preflight'?101:102);
 if(mode==='preflight'){assert.equal(enc.read('/data/action-safety.enc',AD_ACTION_CONTEXT).defaultAssignmentCount,0);assert.equal(submissions,0);}
 else{assert.equal(enc.read('/data/action-result.enc',AD_ACTION_CONTEXT).outcome,['existing','duplicate-race'].includes(mode)?'already_exists':'created');assert.equal(submissions,mode==='existing'?0:1);}
}
if(submissions&&mode!=='network-after-submit')assert.equal(enc.read('/data/action-response.enc',AD_ACTION_RESPONSE).status,mode==='duplicate-race'?409:200);
await transport.dispose();await new Promise(r=>server.close(r));console.log('PASS: Autodesk create-user browser '+mode+'; submissions='+submissions);
