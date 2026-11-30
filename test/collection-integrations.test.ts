import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectionHash, collectionInterval, collectionRetention } from '../src/orchestrator/collections.ts';
import { publicAddress, webhookUrl, privateOrigins, signWebhook, sendWebhook } from '../src/orchestrator/webhook-transport.ts';
import { createHmac } from 'node:crypto';

test('collection changes ignore observation timestamps and unordered records, retaining provider facts and exact values',()=>{
 const a={runId:'observation-one',startedAt:'2026-10-28T01:00:00Z',finishedAt:'2026-10-28T01:01:00Z',scope:{kind:'inventory'},users:[{id:'900719925474099999',runId:'provider-record-id',quantity:'2.125',lastSeen:'2026-10-27T00:00:00Z',unknown:null},{id:'other',quantity:'0'}]};
 const b={...a,runId:'observation-two',startedAt:'2026-10-28T02:00:00Z',finishedAt:'2026-10-28T02:01:00Z',users:[...a.users].reverse()};
 assert.equal(collectionHash(a),collectionHash(b));
 for(const change of [{runId:'changed-provider-record-id'},{quantity:'2.126'},{lastSeen:'2026-10-28T00:00:00Z'},{unknown:false},{id:'900719925474099998'}])assert.notEqual(collectionHash(a),collectionHash({...a,users:[{...a.users[0],...change},a.users[1]]}));
 assert.notEqual(collectionHash(a),collectionHash({...a,scope:{kind:'other'}}));
 assert.equal(a.users[0].id,'900719925474099999');
});
test('collection schedules allow five minutes through one day without fractional or coerced input',()=>{
 for(const seconds of [300,1800,86400])assert.equal(collectionInterval(seconds),seconds);
 for(const invalid of [undefined,null,0,299,86401,300.5,'300',NaN])assert.throws(()=>collectionInterval(invalid),/invalid_collection_interval/);
});
test('collection retention requires a bounded positive integer without coercion',()=>{
 for(const count of [1,100,10000])assert.equal(collectionRetention(count),count);
 for(const invalid of [undefined,null,0,-1,10001,1.5,'100',NaN,Infinity])assert.throws(()=>collectionRetention(invalid),/invalid_collection_retention/);
});
test('webhook URLs require HTTPS and explicit private origins, and signatures bind ID, timestamp and exact body',()=>{
 for(const bad of ['http://example.com/events','https://user:pass@example.com/events','https://example.com/events#secret','not a url'])assert.throws(()=>webhookUrl(bad));
 assert.equal(webhookUrl('https://example.com/events?key=invented').origin,'https://example.com');
 assert.deepEqual(privateOrigins(['https://10.1.2.3:9443']),['https://10.1.2.3:9443']);
 for(const bad of [['https://example.com/path'],['https://*.example.com'],['http://localhost'],null])assert.throws(()=>privateOrigins(bad));
 const key=Buffer.alloc(32,23),secret='whsec_'+key.toString('base64'),body='{"exact":"bytes"}',id='invented-event',timestamp='1793188800';
 const independent=createHmac('sha256',key).update(Buffer.concat([Buffer.from(id),Buffer.from('.'),Buffer.from(timestamp),Buffer.from('.'),Buffer.from(body)])).digest('base64');
 assert.equal(signWebhook(secret,id,timestamp,body),'v1,'+independent);
 for(const values of [[id+'2',timestamp,body],[id,timestamp+'1',body],[id,timestamp,body+' ']])assert.notEqual(signWebhook(secret,values[0],values[1],values[2]),'v1,'+independent);
});
test('webhook destinations reject private, metadata, mapped, multicast, reserved and documentation addresses',async()=>{
 for(const ip of ['0.0.0.0','10.0.0.1','100.100.100.100','127.0.0.1','169.254.169.254','172.16.0.1','192.168.1.1','192.0.0.1','192.0.2.4','198.18.0.1','198.51.100.5','203.0.113.2','224.0.0.1','255.255.255.255','::1','::','::ffff:127.0.0.1','fc00::1','fe80::1','ff02::1','2001:db8::1','2002:7f00:1::','3fff::1'])assert.equal(publicAddress(ip),false,ip);
 for(const ip of ['8.8.8.8','1.1.1.1','2606:4700:4700::1111'])assert.equal(publicAddress(ip),true,ip);
 await assert.rejects(sendWebhook('https://127.1/events','{}',{},[]),/webhook_destination_blocked/);
 await assert.rejects(sendWebhook('https://[::ffff:127.0.0.1]/events','{}',{},[]),/webhook_destination_blocked/);
});

test('ThreatLocker projected inventory ignores generated run IDs while preserving supplier changes',async()=>{
 const {tlConfig,tlInventory}=await import('../src/adapters/threatlocker-contract.ts');
 const c=tlConfig({schema:1,organizationId:'11111111-1111-4111-8111-111111111111',organizationName:'Invented',maxPages:2});
 const value={schema:1,kind:'threatlocker_inventory',runId:'22222222-2222-4222-8222-222222222222',organizationId:c.organizationId,complete:true,startedAt:'2026-10-28T01:00:00Z',finishedAt:'2026-10-28T01:01:00Z',devices:[{id:'33333333-3333-4333-8333-333333333333',organizationId:c.organizationId,hostname:'EXAMPLE',group:'Example',operatingSystem:'Example OS',agentVersion:'1.0',mode:'Secure',lastCheckin:'2026-10-28T00:00:00Z',maintenanceEnd:null}]};
 const a=tlInventory(value,c),b=tlInventory({...value,runId:'44444444-4444-4444-8444-444444444444',finishedAt:'2026-10-28T02:00:00Z'},c);
 assert.equal(collectionHash(a),collectionHash(b));b.devices[0].lastCheckin='2026-10-28T01:00:00Z';assert.notEqual(collectionHash(a),collectionHash(b));
});
