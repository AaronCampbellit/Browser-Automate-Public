import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { api } from '../src/api/server.ts';
import { validateOrigin } from '../src/orchestrator/config.ts';
import type { Settings } from '../src/orchestrator/config.ts';
import type { Control } from '../src/orchestrator/control.ts';

test('public origin accepts explicit HTTPS while refusing unsafe or noncanonical origins',()=>{
  for(const origin of ['https://192.0.2.10:8443','https://automation.example.invalid','http://127.0.0.1:8787','http://localhost:8787'])validateOrigin(origin,8787);
  for(const origin of ['http://192.0.2.10:8443','http://localhost:64220','https://user:pass@example.invalid','https://example.invalid/','https://example.invalid/path','https://example.invalid?q=1','https://example.invalid#fragment','https://*.example.invalid','https://example.invalid:0','file:///tmp/local','invalid'])assert.throws(()=>validateOrigin(origin,8787));
});

test('HTTP demo requires an explicit matching private IPv4 address and port',()=>{
  for(const address of ['10.1.2.3','172.16.0.1','172.31.255.254','192.168.1.10','127.0.0.1'])validateOrigin(`http://${address}:8787`,8787,{bindAddress:address});
  for(const address of ['0.0.0.0','8.8.8.8','192.0.2.10','172.15.0.1','172.32.0.1','::'])assert.throws(()=>validateOrigin('http://192.168.1.10:8787',8787,{bindAddress:address}));
  for(const origin of ['http://192.168.1.11:8787','http://192.168.1.10:9443','https://192.168.1.10:8787'])assert.throws(()=>validateOrigin(origin,8787,{bindAddress:'192.168.1.10'}));
  assert.throws(()=>validateOrigin('http://192.168.1.10:8787',8787,{bindAddress:'192.168.1.10',extra:true} as Settings['demoHttp']));
});

test('HTTP demo keeps login, Host, Origin and CSRF checks with HttpOnly SameSite cookies',async()=>{
  const token='invented-demo-token',origin='http://192.168.1.10:8787';
  const config={port:8787,origin,demoHttp:{bindAddress:'192.168.1.10'},users:[{id:'fixture',tenant:'fixture',role:'admin',runtimes:'*',tokenHash:createHash('sha256').update(token).digest('hex')}]} as Settings;
  const server=api(config,{} as Control);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as AddressInfo).port;
  const call=(path:string,body?:unknown,headers:Record<string,string>={})=>new Promise<{status:number;cookie:string;body:Record<string,unknown>}>((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{Host:'192.168.1.10:8787',Origin:origin,'Content-Type':'application/json',...headers}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',v=>{text+=v;});res.on('end',()=>resolve({status:res.statusCode!,cookie:res.headers['set-cookie']?.[0]??'',body:JSON.parse(text)}));
    });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
  });
  try{
    assert.equal((await call('/api/me')).status,401);
    assert.equal((await call('/api/me',undefined,{Host:'evil.invalid','X-Forwarded-Host':'192.168.1.10:8787'})).status,403);
    assert.equal((await call('/api/login',{token},{Origin:'http://evil.invalid'})).status,403);
    const login=await call('/api/login',{token});assert.equal(login.status,200);
    assert.match(login.cookie,/HttpOnly/);assert.match(login.cookie,/SameSite=Strict/);assert.doesNotMatch(login.cookie,/; Secure/);
    const cookie=login.cookie.split(';')[0];assert.equal((await call('/api/me',undefined,{Cookie:cookie})).status,200);
    assert.equal((await call('/api/logout',{}, {Cookie:cookie})).status,403);
    assert.equal((await call('/api/logout',{}, {Cookie:cookie,'X-CSRF-Token':String(login.body.csrf)})).status,200);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('TLS proxy host/origin remain exact and login/logout cookies are Secure',async()=>{
  const token='invented-network-test-token';
  const config={origin:'https://192.0.2.10:8443',users:[{id:'fixture',tenant:'fixture',role:'admin',runtimes:'*',tokenHash:createHash('sha256').update(token).digest('hex')}]} as Settings;
  const server=api(config,{} as Control);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const port=(server.address() as AddressInfo).port;
  const call=(path:string,body?:unknown,headers:Record<string,string>={})=>new Promise<{status:number;cookie:string;body:Record<string,unknown>}>((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,path,method:body?'POST':'GET',headers:{Host:'192.0.2.10:8443',Origin:config.origin,'Content-Type':'application/json',...headers}},res=>{
      let text='';res.setEncoding('utf8');res.on('data',v=>{text+=v;});res.on('end',()=>resolve({status:res.statusCode!,cookie:res.headers['set-cookie']?.[0]??'',body:JSON.parse(text)}));
    });req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
  });
  try{
    assert.equal((await call('/api/me')).status,401);
    assert.equal((await call('/api/me',undefined,{Host:'localhost:64220','X-Forwarded-Host':'192.0.2.10:8443'})).status,403);
    assert.equal((await call('/api/login',{token},{Origin:'http://192.0.2.10:8443','X-Forwarded-Proto':'https'})).status,403);
    assert.equal((await call('/api/login',{token},{Origin:'https://evil.invalid'})).status,403);
    const login=await call('/api/login',{token});assert.equal(login.status,200);
    assert.match(login.cookie,/; Secure(?:;|$)/);assert.match(login.cookie,/HttpOnly/);assert.match(login.cookie,/SameSite=Strict/);
    const cookie=login.cookie.split(';')[0];
    assert.equal((await call('/api/me',undefined,{Cookie:cookie})).status,200);
    assert.equal((await call('/api/logout',{}, {Cookie:cookie})).status,403);
    const logout=await call('/api/logout',{}, {Cookie:cookie,'X-CSRF-Token':String(login.body.csrf)});
    assert.equal(logout.status,200);assert.match(logout.cookie,/Max-Age=0; Secure/);
    assert.equal((await call('/api/me',undefined,{Cookie:cookie})).status,401);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
