import test from 'node:test';
import assert from 'node:assert/strict';
import { catalog, validateCandidate } from '../src/adapters/catalog.ts';
import type { Runtime } from '../src/orchestrator/types.ts';
import { scopeScrapeyy } from '../src/scrapeyy-scope.ts';
import { kaseyaoneImportScope, autodeskImportScope, infocyteImportScope } from '../src/adapters/session-import-scopes.ts';
import { k1Session } from '../src/adapters/kaseyaone-contract.ts';
import { edrSession } from '../src/adapters/infocyte-contract.ts';
import { edrFixtureConfig } from './infocyte-fixtures.ts';
import { uploadFixtures, broadenCapture } from './session-upload-fixtures.ts';

for(const [site,fixture] of Object.entries(uploadFixtures))test(`${site}: broad captures preserve only the same scoped candidate`,()=>{
  const raw=fixture.raw(),broad=broadenCapture(raw),original=JSON.stringify(broad);
  const validate=(value:unknown)=>site==='kaseyaone'?k1Session(scopeScrapeyy(value,kaseyaoneImportScope)):
    validateCandidate({site,tier:'main'} as Runtime,fixture.config,value,false).value;
  assert.deepEqual(validate(broad),validate(raw));
  assert.ok(!JSON.stringify(validate(broad)).includes('discard-me'));
  assert.equal(JSON.stringify(broad),original,'projection must not mutate the caller');
});
test('every production adapter declares an upload scope',()=>{
  for(const [site,entry] of Object.entries(catalog))if(site!=='synthetic')assert.equal(typeof entry.uploadScope,'function',site);
});
test('scope projection preserves original cookie attributes and does not invent missing origins',()=>{
  const s=uploadFixtures.autodesk.raw(),broad=broadenCapture(s);
  broad.cookies.push({...s.cookies[0],name:'parent-auth',domain:'.auth.autodesk.com',hostOnly:false});
  const scoped=scopeScrapeyy(broad,autodeskImportScope) as typeof broad;
  assert.deepEqual(scoped.cookies[0],s.cookies[0]);
  assert.deepEqual(scoped.origins,s.origins);
  assert.equal(scoped.cookies.at(-1).domain,'.auth.autodesk.com');
  assert.deepEqual(scopeScrapeyy(scoped,autodeskImportScope),scoped);
});
test('retained malformed/partitioned state, missing required state and limits still fail',()=>{
  const fixture=uploadFixtures.autodesk;
  const invalid=(edit:(s:any)=>void)=>{const s=broadenCapture(fixture.raw());edit(s);assert.throws(()=>validateCandidate({site:'autodesk'} as Runtime,fixture.config,s,false));};
  invalid(s=>s.cookies[0].partitionKey={topLevelSite:'https://autodesk.com'});
  invalid(s=>s.cookies[0].expirationDate='invalid');
  invalid(s=>s.cookies.push(s.cookies[0]));
  invalid(s=>s.storage[0].indexedDB=[]);
  invalid(s=>s.storage.push(s.storage[0]));
  invalid(s=>s.origins.push(s.origins[0]));
  invalid(s=>s.storage[0].sessionStorage.push(s.storage[0].sessionStorage[0]));
  invalid(s=>s.origins=['https://evil.invalid']);
  invalid(s=>s.origins=s.origins.filter((o:string)=>o!=='https://manage.autodesk.com'));
  invalid(s=>s.cookies=Array(5001).fill(s.cookies[0]));
  invalid(s=>s.origins=Array.from({length:513},(_,i)=>`https://host-${i}.invalid`));
  invalid(s=>s.padding='x'.repeat(10*1024*1024));
  invalid(s=>s.version=2);
});
test('normalized sessions retain strict validation and account binding',()=>{
  const fixture=uploadFixtures.autodesk;
  const s=validateCandidate({site:'autodesk'} as Runtime,fixture.config,fixture.raw(),false).value as any;
  s.storageState.cookies.push({...s.storageState.cookies[0],domain:'evil.invalid'});
  assert.throws(()=>validateCandidate({site:'autodesk'} as Runtime,fixture.config,s,false));
  s.storageState.cookies.pop();s.teamId='9999';
  assert.throws(()=>validateCandidate({site:'autodesk'} as Runtime,fixture.config,s,false),/account_mismatch/);
});
test('EDR capture requires live principal verification and cannot become accepted with an unresolved identity',()=>{
  const raw=scopeScrapeyy(broadenCapture(uploadFixtures.infocyte.raw()),infocyteImportScope(edrFixtureConfig));
  const candidate=edrSession(raw,edrFixtureConfig,true);
  assert.equal(candidate.userId,null);
  assert.throws(()=>edrSession(candidate,edrFixtureConfig),/account_mismatch/);
  assert.ok(candidate.storageState.cookies.every(c=>c.domain==='invented-tenant.infocyte.com'));
  assert.throws(()=>validateCandidate({site:'infocyte'} as Runtime,{...edrFixtureConfig,origin:'https://other.infocyte.com'},raw,false));
});
