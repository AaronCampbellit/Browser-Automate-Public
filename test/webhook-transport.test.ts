import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { sendWebhook } from '../src/orchestrator/webhook-transport.ts';

test('production webhook transport validates TLS, permits explicitly configured private receivers and never follows redirects',async()=>{
 const root=mkdtempSync(join(tmpdir(),'rba-webhook-tls-')),key=join(root,'key.pem'),cert=join(root,'cert.pem');
 const issued=spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-subj','/CN=localhost','-days','1','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{stdio:'ignore'});assert.equal(issued.status,0);
 const requests:{path:string;body:string}[]=[];
 const server=createServer({key:readFileSync(key),cert:readFileSync(cert)},async(req,res)=>{const parts=[];for await(const chunk of req)parts.push(Buffer.from(chunk));requests.push({path:req.url!,body:Buffer.concat(parts).toString()});if(req.url==='/redirect')res.writeHead(302,{Location:'https://169.254.169.254/never-follow'});else res.writeHead(204);res.end();});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`https://127.0.0.1:${(server.address() as AddressInfo).port}`;
 try{
  await assert.rejects(sendWebhook(origin+'/untrusted','{}',{},[origin]),/webhook_transport_failed/);assert.equal(requests.length,0);
  const child=spawn(process.execPath,['--input-type=module','-e',`import {sendWebhook} from ${JSON.stringify(new URL('../src/orchestrator/webhook-transport.ts',import.meta.url).href)};const origin=${JSON.stringify(origin)};try{const success=await sendWebhook(origin+'/accepted','{"fixture":true}',{},[origin]);const redirect=await sendWebhook(origin+'/redirect','{}',{},[origin]);console.log(JSON.stringify([success,redirect]));}catch{process.exitCode=1;}`],{env:{...process.env,NODE_EXTRA_CA_CERTS:cert},stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',chunk=>output+=chunk);child.stderr.resume();const code=await new Promise<number>(resolve=>child.once('exit',code=>resolve(code??1)));assert.equal(code,0);assert.deepEqual(JSON.parse(output),[204,302]);assert.deepEqual(requests.map(r=>r.path),['/accepted','/redirect']);assert.equal(requests[0].body,'{"fixture":true}');
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(root,{recursive:true,force:true});}
});
