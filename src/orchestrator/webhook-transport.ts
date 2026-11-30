import { request } from 'node:https';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { createHmac } from 'node:crypto';
import { ensure } from './types.ts';

const blocked=new BlockList();
for(const [address,prefix] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]] as const)blocked.addSubnet(address,prefix,'ipv4');
const globalV6=new BlockList();globalV6.addSubnet('2000::',3,'ipv6');
for(const [address,prefix] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]] as const)blocked.addSubnet(address,prefix,'ipv6');
export function publicAddress(address:string):boolean {
 const family=isIP(address);
 return family===4?!blocked.check(address,'ipv4'):family===6&&globalV6.check(address,'ipv6')&&!blocked.check(address,'ipv6');
}
export function webhookUrl(value:unknown):URL {
 ensure(typeof value==='string'&&value.length<=4096,'invalid_webhook_url',400);
 let url:URL;try{url=new URL(value);}catch{ensure(false,'invalid_webhook_url',400);}
 ensure(url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&!url.hostname.includes('*')&&url.hostname.length>0,'https_webhook_required',400);
 return url;
}
export function privateOrigins(value:unknown):string[]{
 if(value===undefined)return [];
 ensure(Array.isArray(value)&&value.length<=20,'invalid_webhook_private_origins');
 return value.map(v=>{const u=webhookUrl(v);ensure(u.origin===v,'invalid_webhook_private_origins');return u.origin;});
}
export function signWebhook(secret:string,id:string,timestamp:string,body:string):string {
 ensure(/^whsec_[A-Za-z0-9+/]{43}=$/.test(secret),'invalid_webhook_secret');
 return 'v1,'+createHmac('sha256',Buffer.from(secret.slice(6),'base64')).update(`${id}.${timestamp}.${body}`).digest('base64');
}
export type WebhookTransport=(url:string,body:string,headers:Record<string,string>,allowedOrigins:string[],signal?:AbortSignal)=>Promise<number>;
export const sendWebhook:WebhookTransport=async(destination,body,headers,allowedOrigins,signal)=>{
 const url=webhookUrl(destination),hostname=url.hostname.replace(/^\[|\]$/g,''),allowed=allowedOrigins.includes(url.origin);
 const addresses=isIP(hostname)?[{address:hostname,family:isIP(hostname)}]:await Promise.race([
  lookup(hostname,{all:true,verbatim:true}),
  new Promise<never>((_,reject)=>{const timer=setTimeout(()=>reject(new Error('dns_timeout')),3000);timer.unref();})
 ]);
 ensure(addresses.length>0&&addresses.every(a=>allowed||publicAddress(a.address)),'webhook_destination_blocked');
 const address=addresses.find(a=>a.family===4)??addresses[0];
 // Pin this connection to the validated DNS answer, while retaining TLS hostname
 // verification and SNI. Redirects are returned as failures, never followed.
 return new Promise<number>((resolve,reject)=>{
  const req=request(url,{method:'POST',agent:false,rejectUnauthorized:true,maxHeaderSize:16384,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000),
   lookup:(_hostname,options,callback)=>{if(options.all)callback(null,[{address:address.address,family:address.family}]);else callback(null,address.address,address.family);},
   headers:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(body)),'User-Agent':'Browser-Automate/1',...headers}},res=>{resolve(res.statusCode??0);res.destroy();});
  req.once('error',()=>reject(new Error('webhook_transport_failed')));req.end(body);
 });
};
